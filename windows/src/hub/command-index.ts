// Unified local search & quick-action index for the Hub command palette.
// Combines static Hub pages/settings (searchSettings), pt-BR quick actions,
// recent items in localStorage, and on-demand local records (tasks, notes,
// snippets, dictionary) cached in memory with a short TTL.

import type { HistorySession, HistoryState } from "../core/agent-usage";
import {
  CLIPBOARD_KIND_FILES,
  ClipboardBridge,
  detalhe,
  resumoArquivos,
  umaLinha,
  type ClipboardItem,
} from "../core/area-transferencia";
import { Bridge, TasksBridge } from "../core/bridge";
import {
  FlowBridge,
  type NoteSummary,
  type Replacement,
  type Snippet,
} from "../core/flow";
import {
  ACTIVE_COLUMNS,
  columnTitle,
  isSessionCard,
  KanbanBridge,
  type KanbanCard,
  type KanbanKind,
} from "../core/kanban";
import {
  SHORTCUTS,
  displayKeys,
  effective,
  type Bindings,
  type ShortcutId,
} from "../core/shortcuts";
import { formatDueLabel, type TodoItem } from "../core/tasks";
import { t } from "../i18n/i18n";
import {
  normalize,
  searchSettings,
  words,
  type PageSearchDescriptor,
} from "./search";
import type { PageId } from "./shell";

export type PaletteScope =
  | "all"
  | "actions"
  | "tasks"
  | "notes"
  | "snippets"
  | "clipboard";

export type PaletteItemKind =
  | "action"
  | "task"
  | "note"
  | "snippet"
  | "clipboard"
  | "board-card"
  | "session"
  | "page"
  | "setting"
  | "dictionary";

export type PaletteActionId =
  | "new-task"
  | "start-note"
  | "open-meu-dia"
  | "sync-tasks"
  | "open-clipboard"
  | "open-chat"
  | "open-mail"
  | "open-shortcuts"
  | "toggle-dictation";

export interface PaletteItem {
  id: string;
  kind: PaletteItemKind;
  title: string;
  subtitle: string;
  icon: string;
  mono?: boolean;
  shortcut?: string;
  page?: PageId;
  anchor?: string;
  itemId?: string;
  boardCardKind?: KanbanKind;
  actionId?: PaletteActionId;
  captureText?: string;
  snippetText?: string;
  clipboardId?: number;
  thumb?: string;
  keywords?: string[];
}

export interface PaletteGroup {
  id: string;
  title: string;
  items: PaletteItem[];
}

export interface PaletteLocalData {
  tasks: TodoItem[];
  notes: NoteSummary[];
  snippets: Snippet[];
  words: string[];
  replacements: Replacement[];
  boardCards?: KanbanCard[];
  sessions?: HistorySession[];
  clipboardItems?: ClipboardItem[];
}

export interface ParsedPaletteQuery {
  effectiveScope: PaletteScope;
  prefix: ">" | "#" | "@" | "/" | ":" | null;
  term: string;
}

export interface CommandIndexOptions {
  getPages: () => PageSearchDescriptor[];
  getPageTitle: (page: PageId) => string;
  getPageIcon: (page: PageId) => string;
  getVisiblePages: () => ReadonlySet<PageId>;
  getPlatform: () => "windows";
  getDictationEnabled: () => boolean;
  getShortcutBindings?: () => Bindings | undefined;
  ttlMs?: number;
  now?: () => number;
  loadLocalData?: () => Promise<PaletteLocalData>;
}

export interface CommandIndex {
  query(rawQuery: string, scope: PaletteScope): PaletteGroup[];
  ensureLoaded(): Promise<boolean>;
  invalidate(): void;
  recordRecent(item: PaletteItem): void;
  getRecents(): PaletteItem[];
  isLoaded(): boolean;
}

export const RECENT_ITEMS_KEY = "lumen.palette.recent";
const MAX_RECENTS = 5;
const DEFAULT_TTL_MS = 15_000;
const MAX_PER_GROUP = 6;

const PREFIX_SCOPES: Record<string, PaletteScope> = {
  ">": "actions",
  "#": "tasks",
  "@": "notes",
  "/": "snippets",
  ":": "clipboard",
};

/** Parses optional scope prefix (`>`, `#`, `@`, `/`, `:`) from a raw palette query. */
export function parsePaletteQuery(
  rawQuery: string,
  explicitScope: PaletteScope,
): ParsedPaletteQuery {
  const trimmed = rawQuery.trimStart();
  const first = trimmed[0];
  if (first && first in PREFIX_SCOPES) {
    return {
      effectiveScope: PREFIX_SCOPES[first],
      prefix: first as ">" | "#" | "@" | "/" | ":",
      term: trimmed.slice(1).trim(),
    };
  }
  return {
    effectiveScope: explicitScope,
    prefix: null,
    term: trimmed.trim(),
  };
}

interface IndexedTask {
  task: TodoItem;
  norm: string;
}

interface IndexedNote {
  note: NoteSummary;
  norm: string;
}

interface IndexedSnippet {
  snippet: Snippet;
  norm: string;
}

interface IndexedWord {
  word: string;
  norm: string;
}

interface IndexedReplacement {
  rep: Replacement;
  norm: string;
}

interface IndexedBoardCard {
  card: KanbanCard;
  norm: string;
}

interface IndexedSession {
  session: HistorySession;
  norm: string;
}

interface IndexedClipboardItem {
  item: ClipboardItem;
  title: string;
  icon: string;
  norm: string;
}

interface IndexedLocalData {
  tasks: IndexedTask[];
  notes: IndexedNote[];
  snippets: IndexedSnippet[];
  words: IndexedWord[];
  replacements: IndexedReplacement[];
  boardCards: IndexedBoardCard[];
  sessions: IndexedSession[];
  clipboard: IndexedClipboardItem[];
}

const ACTIVE_COLUMN_SET = new Set(ACTIVE_COLUMNS);

function emptyIndexedData(): IndexedLocalData {
  return {
    tasks: [],
    notes: [],
    snippets: [],
    words: [],
    replacements: [],
    boardCards: [],
    sessions: [],
    clipboard: [],
  };
}

function clipboardTitle(item: ClipboardItem): string {
  if (item.kind === "image") {
    const app = item.sourceApp?.trim();
    return app ? `Imagem · ${app}` : "Imagem";
  }
  if (item.kind === CLIPBOARD_KIND_FILES) {
    return resumoArquivos(item.files ?? []);
  }
  return umaLinha(item.snippet || item.preview) || "(só espaços)";
}

function clipboardIcon(item: ClipboardItem, title: string): string {
  if (item.pinned) return "pin";
  if (item.kind === CLIPBOARD_KIND_FILES) return "folder";
  if (item.kind === "text" && /^https?:\/\//i.test(title)) return "link";
  return "copy";
}

function buildIndexedData(data: PaletteLocalData): IndexedLocalData {
  const sortedSessions = [...(data.sessions ?? [])].sort((a, b) => {
    const ta = a.lastActiveAt ? Date.parse(a.lastActiveAt) : 0;
    const tb = b.lastActiveAt ? Date.parse(b.lastActiveAt) : 0;
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });
  const sortedTasks = [...data.tasks].sort(
    (a, b) => Number(a.done) - Number(b.done),
  );
  return {
    tasks: sortedTasks.map((task) => ({
      task,
      norm: normalize(
        [task.text, task.due ?? "", ...task.subtasks.map((s) => s.text)].join(
          " ",
        ),
      ),
    })),
    notes: data.notes.map((note) => ({
      note,
      norm: normalize(
        [
          note.title,
          note.summary ?? "",
          ...note.keyPoints,
          ...note.todos.map((x) => x.text),
        ].join(" "),
      ),
    })),
    snippets: data.snippets.map((snippet) => ({
      snippet,
      norm: normalize(
        `${snippet.trigger} ${snippet.trigger.replace(/^\/+/, "")} ${snippet.text}`,
      ),
    })),
    words: data.words.map((word) => ({
      word,
      norm: normalize(word),
    })),
    replacements: data.replacements.map((rep) => ({
      rep,
      norm: normalize(`${rep.from} ${rep.to}`),
    })),
    boardCards: (data.boardCards ?? [])
      .filter((card) => ACTIVE_COLUMN_SET.has(card.column))
      .map((card) => ({
        card,
        norm: normalize(
          [
            card.title,
            card.summary ?? "",
            card.mail?.sender ?? "",
            card.mail?.subject ?? "",
            columnTitle(card.column),
            "quadro",
            "kanban",
            "cartao",
            isSessionCard(card) ? "sessao" : "",
          ].join(" "),
        ),
      })),
    sessions: sortedSessions.map((session) => ({
      session,
      norm: normalize(
        [
          session.project ?? "",
          session.agent,
          session.date,
          session.state,
          sessionStateLabel(session.state),
          "sessao sessoes session sessions agente agentes agent",
        ].join(" "),
      ),
    })),
    clipboard: (data.clipboardItems ?? []).map((item) => {
      const title = clipboardTitle(item);
      return {
        item,
        title,
        icon: clipboardIcon(item, title),
        norm: normalize(
          [
            title,
            item.preview,
            item.snippet ?? "",
            item.sourceApp ?? "",
            item.sourceAppId ?? "",
            ...(item.files ?? []),
            item.kind === "image" ? `imagem ${item.width}x${item.height}` : "",
          ].join(" "),
        ),
      };
    }),
  };
}

async function defaultLoadLocalData(): Promise<PaletteLocalData> {
  const [
    tasksRes,
    notesRes,
    snippetsRes,
    wordsRes,
    boardRes,
    usageRes,
    clipboardRes,
  ] = await Promise.allSettled([
    TasksBridge.state(),
    FlowBridge.notesList(),
    FlowBridge.snippets(),
    FlowBridge.words(),
    KanbanBridge.board(),
    Bridge.agentUsageRead(),
    ClipboardBridge.search({ query: "", kind: "all", pinnedOnly: false }),
  ]);

  const tasksSnap = tasksRes.status === "fulfilled" ? tasksRes.value : null;
  const notesState = notesRes.status === "fulfilled" ? notesRes.value : null;
  const snippetsList =
    snippetsRes.status === "fulfilled" ? snippetsRes.value : null;
  const wordsData = wordsRes.status === "fulfilled" ? wordsRes.value : null;
  const boardSnap =
    boardRes.status === "fulfilled" && boardRes.value.ok
      ? boardRes.value.value
      : null;
  const usageSnap = usageRes.status === "fulfilled" ? usageRes.value : null;
  const clipboardSnap =
    clipboardRes.status === "fulfilled" ? clipboardRes.value : null;

  return {
    tasks: Array.isArray(tasksSnap?.items)
      ? tasksSnap.items.filter((item) => !item.deleted_at)
      : [],
    notes: Array.isArray(notesState?.notes) ? notesState.notes : [],
    snippets: Array.isArray(snippetsList) ? snippetsList : [],
    words: Array.isArray(wordsData?.words) ? wordsData.words : [],
    replacements: Array.isArray(wordsData?.replacements)
      ? wordsData.replacements
      : [],
    boardCards: Array.isArray(boardSnap?.cards)
      ? boardSnap.cards.filter((card) => ACTIVE_COLUMN_SET.has(card.column))
      : [],
    sessions: Array.isArray(usageSnap?.history) ? usageSnap.history : [],
    clipboardItems: Array.isArray(clipboardSnap?.items)
      ? clipboardSnap.items
      : [],
  };
}

function readRecentsFromStorage(): PaletteItem[] {
  try {
    const raw = globalThis.localStorage?.getItem(RECENT_ITEMS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is PaletteItem =>
          Boolean(entry) &&
          typeof entry === "object" &&
          typeof (entry as PaletteItem).id === "string" &&
          typeof (entry as PaletteItem).kind === "string" &&
          (entry as PaletteItem).kind !== "clipboard" &&
          typeof (entry as PaletteItem).title === "string",
      )
      .slice(0, MAX_RECENTS);
  } catch {
    return [];
  }
}

function saveRecentsToStorage(items: PaletteItem[]) {
  try {
    const safe = items
      .filter((entry) => entry.kind !== "clipboard")
      .slice(0, MAX_RECENTS);
    globalThis.localStorage?.setItem(RECENT_ITEMS_KEY, JSON.stringify(safe));
  } catch {
    // Blocked or unavailable storage: recents stay in memory for this session.
  }
}

function formatNoteSubtitle(note: NoteSummary): string {
  const pageLabel = t("Notes");
  if (note.startLocal && note.startLocal.trim().length > 0) {
    return `${note.startLocal.trim()} · ${pageLabel}`;
  }
  if (typeof note.start === "number" && Number.isFinite(note.start)) {
    try {
      const dt = new Date(note.start);
      const formatted = dt.toLocaleDateString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
      });
      return `${formatted} · ${pageLabel}`;
    } catch {
      return pageLabel;
    }
  }
  return pageLabel;
}

function formatTaskSubtitle(task: TodoItem): string {
  const tasksLabel = t("Tasks");
  if (task.done) {
    return `${t("Task completed")} · ${tasksLabel}`;
  }
  const dueLabel = formatDueLabel(task);
  return dueLabel ? `${dueLabel} · ${tasksLabel}` : tasksLabel;
}

function matchesNormalized(qWords: string[], norm: string): boolean {
  for (let i = 0; i < qWords.length; i++) {
    if (!norm.includes(qWords[i])) return false;
  }
  return true;
}

function formatBoardCardSubtitle(card: KanbanCard): string {
  const col = columnTitle(card.column);
  const board = t("Board");
  return isSessionCard(card)
    ? `${t("Resume session")} · ${col} · ${board}`
    : `${col} · ${board}`;
}

function sessionStateLabel(state: HistoryState): string {
  switch (state) {
    case "active":
      return t("Session in progress");
    case "done":
      return t("Session completed");
    case "error":
      return t("Ended with an error");
    case "interrupted":
      return t("Interrupted");
    default:
      return t("Unknown state");
  }
}

function formatSessionSubtitle(session: HistorySession): string {
  return [session.agent, sessionStateLabel(session.state), session.date]
    .filter((part) => typeof part === "string" && part.trim().length > 0)
    .join(" · ");
}

function matchesAllWords(qWords: string[], haystack: string): boolean {
  if (qWords.length === 0) return true;
  return matchesNormalized(qWords, normalize(haystack));
}

export function createCommandIndex(opts: CommandIndexOptions): CommandIndex {
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const now = opts.now ?? (() => Date.now());
  const loader = opts.loadLocalData ?? defaultLoadLocalData;

  let indexedData: IndexedLocalData = emptyIndexedData();
  let loadedAt = 0;
  let hasLoaded = false;
  let inFlight: Promise<boolean> | null = null;
  let recents: PaletteItem[] = readRecentsFromStorage();

  function resolveShortcut(id: ShortcutId): string | undefined {
    const def = SHORTCUTS.find((d) => d.id === id);
    if (!def) return undefined;
    const binding = effective(def, opts.getShortcutBindings?.());
    if (!binding.enabled || !binding.keys.trim()) return undefined;
    return displayKeys(binding.keys);
  }

  function buildStaticActions(term: string): PaletteItem[] {
    const dictationOn = opts.getDictationEnabled();
    const visiblePages = opts.getVisiblePages();
    const actions: PaletteItem[] = [];
    const newTaskShortcut = resolveShortcut("captureTask");

    if (term.length > 0) {
      actions.push({
        id: `action.new-task-query`,
        kind: "action",
        actionId: "new-task",
        title: t("New task: {0}", { 0: term }),
        subtitle: t("Open capture in Tasks"),
        icon: "plus",
        shortcut: newTaskShortcut,
        captureText: term,
        keywords: ["nova tarefa", "criar tarefa", "new task", "add task"],
      });
    } else {
      actions.push({
        id: "action.new-task",
        kind: "action",
        actionId: "new-task",
        title: t("New task"),
        subtitle: t("Open capture in Tasks"),
        icon: "plus",
        shortcut: newTaskShortcut,
        captureText: "",
        keywords: ["nova tarefa", "criar tarefa", "captura", "new task"],
      });
    }

    actions.push(
      {
        id: "action.start-note",
        kind: "action",
        actionId: "start-note",
        title: t("Start voice note"),
        subtitle: t("Open Notetaker and start recording"),
        icon: "record",
        shortcut: resolveShortcut("noteIdea"),
        keywords: [
          "iniciar anotacao",
          "gravar nota",
          "anotador",
          "voz",
          "start voice note",
          "record",
        ],
      },
      {
        id: "action.open-meu-dia",
        kind: "action",
        actionId: "open-meu-dia",
        title: t("Open My Day"),
        subtitle: t("Go to daily summary"),
        icon: "calendar",
        shortcut: resolveShortcut("openMeuDia"),
        keywords: [
          "meu dia",
          "resumo diario",
          "hoje",
          "my day",
          "daily summary",
        ],
      },
      {
        id: "action.sync-tasks",
        kind: "action",
        actionId: "sync-tasks",
        title: t("Sync tasks"),
        subtitle: t("Sync tasks now"),
        icon: "check",
        keywords: ["sincronizar", "tarefas", "sync", "tasks"],
      },
      {
        id: "action.open-clipboard",
        kind: "action",
        actionId: "open-clipboard",
        title: t("Open clipboard history"),
        subtitle: t("View recently copied items"),
        icon: "copy",
        shortcut: resolveShortcut("clipboardHistory"),
        keywords: [
          "historico",
          "transferencia",
          "copiados",
          "clipboard",
          "paste",
        ],
      },
      {
        id: "action.open-chat",
        kind: "action",
        actionId: "open-chat",
        title: t("Open Chat"),
        subtitle: t("Chat with the assistant in the Hub"),
        icon: "chat",
        shortcut: resolveShortcut("openChat"),
        keywords: ["chat", "conversa", "assistente", "ia", "claude"],
      },
    );

    if (visiblePages.has("mailOverview")) {
      actions.push({
        id: "action.open-mail",
        kind: "action",
        actionId: "open-mail",
        title: t("Open Mail"),
        subtitle: t("Open email overview"),
        icon: "tray",
        keywords: ["email", "e-mail", "mail", "outlook", "caixa de entrada"],
      });
    }

    actions.push(
      {
        id: "action.open-shortcuts",
        kind: "action",
        actionId: "open-shortcuts",
        title: t("Open Shortcuts"),
        subtitle: t("View and configure keyboard shortcuts"),
        icon: "keyboard",
        keywords: ["atalhos", "teclado", "hotkeys", "shortcuts", "keys"],
      },
      {
        id: "action.toggle-dictation",
        kind: "action",
        actionId: "toggle-dictation",
        title: dictationOn ? t("Disable dictation") : t("Enable dictation"),
        subtitle: t("Toggle voice dictation in the Hub"),
        icon: "mic",
        keywords: [
          "ditado",
          "microfone",
          "ativar",
          "desativar",
          "dictation",
          "toggle",
        ],
      },
    );

    return actions;
  }

  function matchActions(qWords: string[], term: string): PaletteItem[] {
    const allActions = buildStaticActions(term);
    if (qWords.length === 0) return allActions;
    return allActions.filter((action) => {
      // Contextual "New task: <query>" is always surfaced when typing in All or Actions scope.
      if (action.id === "action.new-task-query") return true;
      const haystack = [
        action.title,
        action.subtitle,
        ...(action.keywords ?? []),
      ].join(" ");
      return matchesAllWords(qWords, haystack);
    });
  }

  function matchTasks(qWords: string[]): PaletteItem[] {
    const results: PaletteItem[] = [];
    for (const entry of indexedData.tasks) {
      if (qWords.length === 0 || matchesNormalized(qWords, entry.norm)) {
        const { task } = entry;
        results.push({
          id: `task.${task.id}`,
          kind: "task",
          itemId: task.id,
          page: "tasks",
          title: task.text,
          subtitle: formatTaskSubtitle(task),
          icon: "check",
        });
        if (results.length >= MAX_PER_GROUP) break;
      }
    }
    return results;
  }

  function matchNotes(qWords: string[]): PaletteItem[] {
    const results: PaletteItem[] = [];
    for (const entry of indexedData.notes) {
      if (qWords.length === 0 || matchesNormalized(qWords, entry.norm)) {
        const { note } = entry;
        results.push({
          id: `note.${note.id}`,
          kind: "note",
          itemId: note.id,
          page: "notes",
          title: note.title || t("Notes"),
          subtitle: formatNoteSubtitle(note),
          icon: "record",
        });
        if (results.length >= MAX_PER_GROUP) break;
      }
    }
    return results;
  }

  function matchSnippets(qWords: string[]): PaletteItem[] {
    const results: PaletteItem[] = [];
    for (const entry of indexedData.snippets) {
      if (qWords.length === 0 || matchesNormalized(qWords, entry.norm)) {
        const { snippet } = entry;
        results.push({
          id: `snippet.${snippet.id}`,
          kind: "snippet",
          itemId: snippet.id,
          page: "snippets",
          title: snippet.trigger,
          subtitle: t("Copy snippet to clipboard"),
          icon: "bolt",
          mono: true,
          snippetText: snippet.text,
        });
        if (results.length >= MAX_PER_GROUP) break;
      }
    }
    return results;
  }

  function matchClipboard(qWords: string[]): PaletteItem[] {
    const results: PaletteItem[] = [];
    const ts = now();
    for (const entry of indexedData.clipboard) {
      if (qWords.length === 0 || matchesNormalized(qWords, entry.norm)) {
        const { item } = entry;
        results.push({
          id: `clipboard.${item.id}`,
          kind: "clipboard",
          clipboardId: item.id,
          title: entry.title,
          subtitle: detalhe(item, ts),
          icon: entry.icon,
          thumb: item.kind === "image" && item.thumb ? item.thumb : undefined,
        });
        if (results.length >= MAX_PER_GROUP) break;
      }
    }
    return results;
  }

  function matchBoardCards(qWords: string[]): PaletteItem[] {
    if (qWords.length === 0) return [];
    if (!opts.getVisiblePages().has("kanban")) return [];
    const matched = indexedData.boardCards
      .filter((entry) => matchesNormalized(qWords, entry.norm))
      .map((entry) => entry.card);
    return matched.slice(0, MAX_PER_GROUP).map((card) => ({
      id: `board.${card.id}`,
      kind: "board-card",
      itemId: card.id,
      boardCardKind: card.kind,
      page: "kanban",
      title: card.title,
      subtitle: formatBoardCardSubtitle(card),
      icon: isSessionCard(card) ? "terminal" : "columns",
    }));
  }

  function matchSessions(qWords: string[]): PaletteItem[] {
    if (qWords.length === 0) return [];
    const matched = indexedData.sessions
      .filter((entry) => matchesNormalized(qWords, entry.norm))
      .map((entry) => entry.session);
    return matched.slice(0, MAX_PER_GROUP).map((session) => ({
      id: `session.${session.sessionId}`,
      kind: "session",
      itemId: session.sessionId,
      page: "insights",
      title:
        session.project && session.project.trim().length > 0
          ? session.project.trim()
          : `${session.agent} · ${t("Project not identified")}`,
      subtitle: formatSessionSubtitle(session),
      icon: "terminal",
    }));
  }

  function matchDictionary(qWords: string[]): PaletteItem[] {
    if (qWords.length === 0) return [];
    const results: PaletteItem[] = [];
    for (const entry of indexedData.words) {
      if (matchesNormalized(qWords, entry.norm)) {
        results.push({
          id: `dict.word.${entry.norm}`,
          kind: "dictionary",
          page: "dictionary",
          title: entry.word,
          subtitle: t("Dictionary word"),
          icon: "book",
        });
        if (results.length >= MAX_PER_GROUP) return results;
      }
    }
    for (const entry of indexedData.replacements) {
      if (matchesNormalized(qWords, entry.norm)) {
        const { rep } = entry;
        results.push({
          id: `dict.rep.${rep.id}`,
          kind: "dictionary",
          page: "dictionary",
          title: `${rep.from} → ${rep.to}`,
          subtitle: t("Replacement for {0}", { 0: rep.from }),
          icon: "book",
        });
        if (results.length >= MAX_PER_GROUP) return results;
      }
    }
    return results;
  }

  function queryPagesAndSettings(term: string): {
    pages: PaletteItem[];
    settings: PaletteItem[];
  } {
    const pageDescriptors = opts.getPages();
    const visiblePages = opts.getVisiblePages();
    const platform = opts.getPlatform();

    if (!term) {
      return {
        pages: pageDescriptors.slice(0, MAX_PER_GROUP).map((page) => ({
          id: `page.${page.id}`,
          kind: "page",
          page: page.id,
          title: page.title,
          subtitle: page.groupTitle,
          icon: opts.getPageIcon(page.id),
        })),
        settings: [],
      };
    }

    const hits = searchSettings(term, opts.getPageTitle, {
      pages: pageDescriptors,
      visiblePages,
      platform,
    });

    const pages: PaletteItem[] = [];
    const settings: PaletteItem[] = [];

    for (const hit of hits) {
      if (hit.kind === "page") {
        if (pages.length < MAX_PER_GROUP) {
          pages.push({
            id: hit.id,
            kind: "page",
            page: hit.entry.page,
            title: hit.entry.title,
            subtitle: hit.groupTitle ?? "",
            icon: opts.getPageIcon(hit.entry.page),
          });
        }
      } else if (settings.length < MAX_PER_GROUP) {
        const pageTitle = opts.getPageTitle(hit.entry.page);
        settings.push({
          id: `setting.${hit.id}`,
          kind: "setting",
          page: hit.entry.page,
          anchor: hit.entry.id,
          title: t(hit.entry.title),
          subtitle: hit.label ? `${pageTitle} › ${hit.label}` : pageTitle,
          icon: opts.getPageIcon(hit.entry.page),
        });
      }
    }

    return { pages, settings };
  }

  return {
    query(rawQuery: string, scope: PaletteScope): PaletteGroup[] {
      const { effectiveScope, term } = parsePaletteQuery(rawQuery, scope);
      const qWords = words(term);
      const groups: PaletteGroup[] = [];

      const pushGroup = (id: string, title: string, items: PaletteItem[]) => {
        if (items.length > 0) groups.push({ id, title, items });
      };

      if (effectiveScope === "actions") {
        pushGroup("actions", t("Actions"), matchActions(qWords, term));
        return groups;
      }
      if (effectiveScope === "tasks") {
        pushGroup("tasks", t("Tasks"), matchTasks(qWords));
        return groups;
      }
      if (effectiveScope === "notes") {
        pushGroup("notes", t("Annotations"), matchNotes(qWords));
        return groups;
      }
      if (effectiveScope === "snippets") {
        pushGroup("snippets", t("Snippets"), matchSnippets(qWords));
        return groups;
      }
      if (effectiveScope === "clipboard") {
        pushGroup("clipboard", t("Clipboard"), matchClipboard(qWords));
        return groups;
      }

      // Scope: "all"
      if (qWords.length === 0) {
        const visible = opts.getVisiblePages();
        const validRecents = recents.filter(
          (item) => !item.page || visible.has(item.page),
        );
        pushGroup("recents", t("Recents"), validRecents);
        pushGroup("actions", t("Actions"), buildStaticActions(""));
        const { pages } = queryPagesAndSettings("");
        pushGroup("pages", t("Pages"), pages);
        return groups;
      }

      pushGroup("actions", t("Actions"), matchActions(qWords, term));
      pushGroup("clipboard", t("Clipboard"), matchClipboard(qWords));
      pushGroup("board", t("Board"), matchBoardCards(qWords));
      pushGroup("sessions", t("Recent sessions"), matchSessions(qWords));
      pushGroup("tasks", t("Tasks"), matchTasks(qWords));
      pushGroup("notes", t("Annotations"), matchNotes(qWords));
      pushGroup("snippets", t("Snippets"), matchSnippets(qWords));
      const { pages, settings } = queryPagesAndSettings(term);
      pushGroup("pages", t("Pages"), pages);
      pushGroup("settings", t("Settings"), settings);
      pushGroup("dictionary", t("Dictionary"), matchDictionary(qWords));
      return groups;
    },

    async ensureLoaded(): Promise<boolean> {
      const ts = now();
      if (hasLoaded && ts - loadedAt < ttlMs) return false;
      if (inFlight) return inFlight;

      inFlight = (async () => {
        try {
          indexedData = buildIndexedData(await loader());
          loadedAt = now();
          hasLoaded = true;
          return true;
        } catch {
          indexedData = emptyIndexedData();
          loadedAt = now();
          hasLoaded = true;
          return false;
        } finally {
          inFlight = null;
        }
      })();
      return inFlight;
    },

    invalidate() {
      hasLoaded = false;
      loadedAt = 0;
    },

    recordRecent(item: PaletteItem) {
      // DPAPI privacy guardrail: never persist clipboard history to localStorage.
      if (item.kind === "clipboard") return;
      // Normalize dynamic new-task-query to the canonical new-task action for recents.
      const stored: PaletteItem =
        item.id === "action.new-task-query"
          ? {
              id: "action.new-task",
              kind: "action",
              actionId: "new-task",
              title: t("New task"),
              subtitle: t("Open capture in Tasks"),
              icon: "plus",
              shortcut: resolveShortcut("captureTask"),
              captureText: "",
            }
          : {
              id: item.id,
              kind: item.kind,
              title: item.title,
              subtitle: item.subtitle,
              icon: item.icon,
              mono: item.mono,
              shortcut: item.shortcut,
              page: item.page,
              anchor: item.anchor,
              itemId: item.itemId,
              boardCardKind: item.boardCardKind,
              actionId: item.actionId,
              snippetText: item.snippetText,
            };
      recents = [stored, ...recents.filter((r) => r.id !== stored.id)].slice(
        0,
        MAX_RECENTS,
      );
      saveRecentsToStorage(recents);
    },

    getRecents(): PaletteItem[] {
      return [...recents];
    },

    isLoaded(): boolean {
      return hasLoaded;
    },
  };
}
