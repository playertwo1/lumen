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
import { Bridge, QuicklinksBridge, TasksBridge } from "../core/bridge";
import {
  defaultQuicklinkIcon,
  formatQuicklinkSubtitle,
  hasQueryPlaceholder,
  quicklinkHost,
  type Quicklink,
  type QuicklinkKind,
} from "../core/quicklinks";
import {
  FlowBridge,
  type NoteSummary,
  type Replacement,
  type Snippet,
} from "../core/flow";
import { safeGitHubUrl } from "../core/github";
import { GithubContaBridge, type RepoGithub } from "../core/github-conta";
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
import { t } from "../i18n/runtime";
import { evaluateCalculatorExpression } from "./command-calculator";
import { previewSnippetText } from "./pages/words";
import {
  fuzzyMatchDisplay,
  fuzzyScoreNormalized,
  type MatchRange,
} from "./fuzzy";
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
  | "clipboard"
  | "quicklinks";

export type PaletteItemKind =
  | "action"
  | "calculator"
  | "task"
  | "note"
  | "snippet"
  | "clipboard"
  | "quicklink"
  | "board-card"
  | "session"
  | "github-repo"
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
  | "toggle-dictation"
  | "open-onboarding"
  | "create-quicklink";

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
  taskDone?: boolean;
  actionId?: PaletteActionId;
  captureText?: string;
  snippetText?: string;
  snippetKeyword?: string;
  copyValue?: string;
  expression?: string;
  clipboardId?: number;
  quicklinkId?: string;
  quicklinkKind?: QuicklinkKind;
  quicklinkTarget?: string;
  quicklinkAlias?: string;
  hasQueryPlaceholder?: boolean;
  url?: string;
  thumb?: string;
  keywords?: string[];
  score?: number;
  titleHighlights?: MatchRange[];
  subtitleHighlights?: MatchRange[];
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
  githubRepos?: RepoGithub[];
  quicklinks?: Quicklink[];
}

export interface ParsedPaletteQuery {
  effectiveScope: PaletteScope;
  prefix: ">" | "#" | "@" | "/" | ":" | "!" | null;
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

export interface FrecencyEntry {
  item: PaletteItem;
  count: number;
  lastUsedAt: number;
}

export interface CommandIndex {
  query(rawQuery: string, scope: PaletteScope): PaletteGroup[];
  ensureLoaded(): Promise<boolean>;
  invalidate(): void;
  recordRecent(item: PaletteItem): void;
  resetFrecency(itemId: string): boolean;
  hasFrecency(itemId: string): boolean;
  getFrecencyScore(itemId: string): number;
  getRecents(): PaletteItem[];
  isLoaded(): boolean;
}

export const RECENT_ITEMS_KEY = "lumen.palette.recent";
export const FRECENCY_LEDGER_KEY = "lumen.palette.frecency";
const MAX_RECENTS = 5;
const MAX_FRECENCY_ENTRIES = 64;
const MAX_TOP_HITS = 3;
const FRECENCY_HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000;
const TOP_HIT_MIN_MATCH_SCORE = 68;
const TOP_HIT_MIN_TOTAL_SCORE = 82;
const DEFAULT_TTL_MS = 15_000;
const MAX_PER_GROUP = 6;

const PREFIX_SCOPES: Record<string, PaletteScope> = {
  ">": "actions",
  "#": "tasks",
  "@": "notes",
  "/": "snippets",
  ":": "clipboard",
  "!": "quicklinks",
};

/** Parses optional scope prefix (`>`, `#`, `@`, `/`, `:`, `!`) from a raw palette query. */
export function parsePaletteQuery(
  rawQuery: string,
  explicitScope: PaletteScope,
): ParsedPaletteQuery {
  const trimmed = rawQuery.trimStart();
  const first = trimmed[0];
  if (first && first in PREFIX_SCOPES) {
    return {
      effectiveScope: PREFIX_SCOPES[first],
      prefix: first as ">" | "#" | "@" | "/" | ":" | "!",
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
  titleNorm: string;
  norm: string;
}

interface IndexedClipboardItem {
  item: ClipboardItem;
  title: string;
  icon: string;
  norm: string;
}

interface IndexedGithubRepo {
  repo: RepoGithub;
  url: string;
  norm: string;
}

interface IndexedQuicklink {
  quicklink: Quicklink;
  titleNorm: string;
  aliasNorm: string;
  hostNorm: string;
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
  githubRepos: IndexedGithubRepo[];
  quicklinks: IndexedQuicklink[];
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
    githubRepos: [],
    quicklinks: [],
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
        [
          task.text,
          task.due ?? "",
          ...(task.tags ?? []).flatMap((tag) => [tag, `#${tag}`]),
          ...task.subtasks.map((s) => s.text),
        ].join(" "),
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
    snippets: data.snippets.map((snippet) => {
      const kw = snippet.keyword?.trim() ?? "";
      const kwBare = kw.replace(/^[^a-zA-Z0-9]+/, "");
      return {
        snippet,
        norm: normalize(
          `${snippet.trigger} ${snippet.trigger.replace(/^\/+/, "")} ${kw} ${kwBare} ${snippet.text}`,
        ),
      };
    }),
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
      titleNorm: normalize([session.project ?? "", session.agent].join(" ")),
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
    githubRepos: (data.githubRepos ?? []).flatMap((repo) => {
      const url = safeGitHubUrl(repo.url);
      if (!url) return [];
      return [
        {
          repo,
          url,
          norm: normalize(
            [
              repo.nameWithOwner,
              "github",
              "repositorio",
              "repositorios",
              "repository",
              "repo",
            ].join(" "),
          ),
        },
      ];
    }),
    quicklinks: (data.quicklinks ?? []).map((quicklink) => {
      const host = quicklinkHost(quicklink.target, quicklink.kind);
      const alias = quicklink.alias?.trim() ?? "";
      return {
        quicklink,
        titleNorm: normalize(quicklink.name),
        aliasNorm: normalize(alias),
        hostNorm: normalize(host),
        norm: normalize(
          [
            quicklink.name,
            alias,
            host,
            quicklink.target,
            quicklink.kind,
            quicklink.kind === "folder" ? "pasta folder explorer" : "",
            "quicklink atalho link",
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
    githubReposRes,
    quicklinksRes,
  ] = await Promise.allSettled([
    TasksBridge.state(),
    FlowBridge.notesList(),
    FlowBridge.snippets(),
    FlowBridge.words(),
    KanbanBridge.board(),
    Bridge.agentUsageRead(),
    ClipboardBridge.search({ query: "", kind: "all", pinnedOnly: false }),
    GithubContaBridge.inventario(),
    QuicklinksBridge.list(),
  ]);

  const tasksSnap = tasksRes.status === "fulfilled" ? tasksRes.value : null;
  const notesState = notesRes.status === "fulfilled" ? notesRes.value : null;
  const snippetsList =
    snippetsRes.status === "fulfilled" ? snippetsRes.value : null;
  const wordsData = wordsRes.status === "fulfilled" ? wordsRes.value : null;
  const boardSnap =
    boardRes.status === "fulfilled" && boardRes.value?.ok
      ? boardRes.value.value
      : null;
  const usageSnap = usageRes.status === "fulfilled" ? usageRes.value : null;
  const clipboardSnap =
    clipboardRes.status === "fulfilled" ? clipboardRes.value : null;
  const githubInv =
    githubReposRes.status === "fulfilled" &&
    githubReposRes.value?.ok &&
    githubReposRes.value.value?.login
      ? githubReposRes.value.value
      : null;
  const quicklinksList =
    quicklinksRes.status === "fulfilled" ? quicklinksRes.value : null;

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
    githubRepos: Array.isArray(githubInv?.repos) ? githubInv.repos : [],
    quicklinks: Array.isArray(quicklinksList) ? quicklinksList : [],
  };
}

function isValidPaletteItem(entry: unknown): entry is PaletteItem {
  return (
    Boolean(entry) &&
    typeof entry === "object" &&
    typeof (entry as PaletteItem).id === "string" &&
    typeof (entry as PaletteItem).kind === "string" &&
    (entry as PaletteItem).kind !== "clipboard" &&
    typeof (entry as PaletteItem).title === "string"
  );
}

function sanitizeStoredItem(item: PaletteItem): PaletteItem {
  return {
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
    taskDone: item.taskDone,
    actionId: item.actionId,
    snippetText: item.snippetText,
    snippetKeyword: item.snippetKeyword,
    quicklinkId: item.quicklinkId,
    quicklinkKind: item.quicklinkKind,
    quicklinkTarget: item.quicklinkTarget,
    quicklinkAlias: item.quicklinkAlias,
    hasQueryPlaceholder: item.hasQueryPlaceholder,
    url: item.url,
  };
}

export function computeFrecencyScore(
  entry: Pick<FrecencyEntry, "count" | "lastUsedAt">,
  nowMs: number,
): number {
  const count = Math.max(0, Number.isFinite(entry.count) ? entry.count : 0);
  if (count === 0) return 0;
  const ageMs = Math.max(0, nowMs - entry.lastUsedAt);
  const decay = Math.pow(0.5, ageMs / FRECENCY_HALF_LIFE_MS);
  return Math.log2(count + 1) * 24 * decay;
}

function readLegacyRecentsFromStorage(): PaletteItem[] {
  try {
    const raw = globalThis.localStorage?.getItem(RECENT_ITEMS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidPaletteItem).slice(0, MAX_RECENTS);
  } catch {
    return [];
  }
}

function readFrecencyFromStorage(nowMs: number): Map<string, FrecencyEntry> {
  const ledger = new Map<string, FrecencyEntry>();
  try {
    const raw = globalThis.localStorage?.getItem(FRECENCY_LEDGER_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      const rawEntries = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === "object" &&
            Array.isArray((parsed as { entries?: unknown[] }).entries)
          ? (parsed as { entries: unknown[] }).entries
          : [];
      for (const entry of rawEntries) {
        if (
          entry &&
          typeof entry === "object" &&
          isValidPaletteItem((entry as FrecencyEntry).item) &&
          typeof (entry as FrecencyEntry).count === "number" &&
          Number.isFinite((entry as FrecencyEntry).count) &&
          (entry as FrecencyEntry).count > 0 &&
          typeof (entry as FrecencyEntry).lastUsedAt === "number" &&
          Number.isFinite((entry as FrecencyEntry).lastUsedAt)
        ) {
          const item = sanitizeStoredItem((entry as FrecencyEntry).item);
          ledger.set(item.id, {
            item,
            count: (entry as FrecencyEntry).count,
            lastUsedAt: (entry as FrecencyEntry).lastUsedAt,
          });
        }
      }
      if (ledger.size > 0) return ledger;
    }
  } catch {
    // Fall through to legacy migration if frecency storage is unreadable.
  }

  // Safe migration from legacy flat `lumen.palette.recent` array.
  const legacy = readLegacyRecentsFromStorage();
  if (legacy.length > 0) {
    legacy.forEach((item, idx) => {
      const sanitized = sanitizeStoredItem(item);
      ledger.set(sanitized.id, {
        item: sanitized,
        count: 1,
        // Preserve legacy MRU ordering with 1-minute descending offsets.
        lastUsedAt: Math.max(0, nowMs - idx * 60_000),
      });
    });
    saveFrecencyToStorage(ledger, nowMs);
  }
  return ledger;
}

function sortedFrecencyEntries(
  ledger: Map<string, FrecencyEntry>,
  nowMs: number,
): FrecencyEntry[] {
  return [...ledger.values()].sort((a, b) => {
    const diff =
      computeFrecencyScore(b, nowMs) - computeFrecencyScore(a, nowMs);
    if (Math.abs(diff) > 1e-6) return diff;
    return b.lastUsedAt - a.lastUsedAt;
  });
}

function saveFrecencyToStorage(
  ledger: Map<string, FrecencyEntry>,
  nowMs: number,
) {
  const ordered = sortedFrecencyEntries(ledger, nowMs).slice(
    0,
    MAX_FRECENCY_ENTRIES,
  );
  if (ledger.size > MAX_FRECENCY_ENTRIES) {
    ledger.clear();
    for (const entry of ordered) {
      ledger.set(entry.item.id, entry);
    }
  }
  try {
    globalThis.localStorage?.setItem(
      FRECENCY_LEDGER_KEY,
      JSON.stringify({ version: 1, entries: ordered }),
    );
    // Keep legacy `lumen.palette.recent` key in sync with the top 5 items.
    globalThis.localStorage?.setItem(
      RECENT_ITEMS_KEY,
      JSON.stringify(ordered.slice(0, MAX_RECENTS).map((e) => e.item)),
    );
  } catch {
    // Blocked or unavailable storage: ledger stays in memory for this session.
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
  const tagsSuffix =
    task.tags && task.tags.length > 0
      ? ` · ${task.tags.map((tag) => `#${tag}`).join(" ")}`
      : "";
  if (task.done) {
    return `${t("Task completed")} · ${tasksLabel}${tagsSuffix}`;
  }
  const dueLabel = formatDueLabel(task);
  return dueLabel
    ? `${dueLabel} · ${tasksLabel}${tagsSuffix}`
    : `${tasksLabel}${tagsSuffix}`;
}

function scoreNormalized(qWords: string[], norm: string): number | null {
  return fuzzyScoreNormalized(qWords, norm);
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

function attachHighlights(item: PaletteItem, qWords: string[]): PaletteItem {
  if (qWords.length === 0) return item;
  const titleMatch = fuzzyMatchDisplay(qWords, item.title);
  const subtitleMatch = fuzzyMatchDisplay(qWords, item.subtitle);
  if (titleMatch?.ranges.length) {
    item.titleHighlights = titleMatch.ranges;
  }
  if (subtitleMatch?.ranges.length) {
    item.subtitleHighlights = subtitleMatch.ranges;
  }
  return item;
}

export function createCommandIndex(opts: CommandIndexOptions): CommandIndex {
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const now = opts.now ?? (() => Date.now());
  const loader = opts.loadLocalData ?? defaultLoadLocalData;

  let indexedData: IndexedLocalData = emptyIndexedData();
  let loadedAt = 0;
  let hasLoaded = false;
  let inFlight: Promise<boolean> | null = null;
  const frecency = readFrecencyFromStorage(now());

  function frecencyBoost(itemId: string, nowMs = now()): number {
    const entry = frecency.get(itemId);
    if (!entry) return 0;
    return computeFrecencyScore(entry, nowMs);
  }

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
        subtitle: t("Chat with the assistant in the Island"),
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
      {
        id: "action.open-onboarding",
        kind: "action",
        actionId: "open-onboarding",
        title: "Primeiros passos",
        subtitle: "Abrir guia de configuração inicial do Lumen",
        icon: "star",
        keywords: [
          "primeiros passos",
          "guia",
          "onboarding",
          "setup",
          "inicio",
          "configurar",
        ],
      },
      {
        id: "action.create-quicklink",
        kind: "action",
        actionId: "create-quicklink",
        title: "Criar quicklink",
        subtitle: "Salvar URL, pasta do Windows ou atalho de busca",
        icon: "plus",
        keywords: [
          "criar quicklink",
          "novo quicklink",
          "create quicklink",
          "quicklink",
          "atalho",
          "link",
          "url",
          "pasta",
          "folder",
        ],
      },
    );

    return actions;
  }

  interface ScoredItem {
    item: PaletteItem;
    matchScore: number;
    totalScore: number;
    tieBreak?: number;
  }

  function rankScored(
    scored: ScoredItem[],
    qWords: string[],
    limit = MAX_PER_GROUP,
  ): PaletteItem[] {
    scored.sort((a, b) => {
      const diff = b.totalScore - a.totalScore;
      if (Math.abs(diff) > 1e-6) return diff;
      return (a.tieBreak ?? 0) - (b.tieBreak ?? 0);
    });
    return scored.slice(0, limit).map((s) => {
      s.item.score = s.totalScore;
      return attachHighlights(s.item, qWords);
    });
  }

  const staticNormCache = new Map<string, string>();
  function cachedNormalize(text: string): string {
    let hit = staticNormCache.get(text);
    if (hit === undefined) {
      hit = normalize(text);
      if (staticNormCache.size > 128) staticNormCache.clear();
      staticNormCache.set(text, hit);
    }
    return hit;
  }

  function matchActions(
    qWords: string[],
    term: string,
    nowMs: number,
    pinNewTaskQuery = false,
  ): ScoredItem[] {
    const allActions = buildStaticActions(term);
    if (qWords.length === 0) {
      return allActions.map((action, idx) => {
        const boost = frecencyBoost(action.id, nowMs);
        return {
          item: action,
          matchScore: 0,
          totalScore: boost,
          tieBreak: idx,
        };
      });
    }
    const scored: ScoredItem[] = [];
    for (let idx = 0; idx < allActions.length; idx++) {
      const action = allActions[idx];
      // Contextual "New task: <query>" is pinned first in explicit `>` Actions scope,
      // and kept below matched items in `all` scope.
      if (action.id === "action.new-task-query") {
        scored.push({
          item: action,
          matchScore: 10,
          totalScore: pinNewTaskQuery ? 10_000 : 10,
          tieBreak: pinNewTaskQuery ? -1 : 1000 + idx,
        });
        continue;
      }
      const titleScore = scoreNormalized(qWords, cachedNormalize(action.title));
      const haystack = [
        action.title,
        action.subtitle,
        ...(action.keywords ?? []),
      ].join(" ");
      const hayScore =
        titleScore !== null
          ? titleScore + 16
          : scoreNormalized(qWords, cachedNormalize(haystack));
      if (hayScore === null) continue;
      const boost = frecencyBoost(action.id, nowMs);
      scored.push({
        item: action,
        matchScore: hayScore,
        totalScore: hayScore + boost,
        tieBreak: idx,
      });
    }
    return scored;
  }

  function matchTasks(qWords: string[], nowMs: number): ScoredItem[] {
    const scored: ScoredItem[] = [];
    for (let idx = 0; idx < indexedData.tasks.length; idx++) {
      const entry = indexedData.tasks[idx];
      const { task } = entry;
      const id = `task.${task.id}`;
      const boost = frecencyBoost(id, nowMs);
      if (qWords.length === 0) {
        scored.push({
          item: {
            id,
            kind: "task",
            itemId: task.id,
            taskDone: task.done,
            page: "tasks",
            title: task.text,
            subtitle: formatTaskSubtitle(task),
            icon: "check",
          },
          matchScore: 0,
          totalScore: boost,
          tieBreak: idx,
        });
        continue;
      }
      const mScore = scoreNormalized(qWords, entry.norm);
      if (mScore === null) continue;
      scored.push({
        item: {
          id,
          kind: "task",
          itemId: task.id,
          taskDone: task.done,
          page: "tasks",
          title: task.text,
          subtitle: formatTaskSubtitle(task),
          icon: "check",
        },
        matchScore: mScore,
        totalScore: mScore + boost + (task.done ? -2 : 0),
        tieBreak: idx,
      });
    }
    return scored;
  }

  function matchNotes(qWords: string[], nowMs: number): ScoredItem[] {
    const scored: ScoredItem[] = [];
    for (let idx = 0; idx < indexedData.notes.length; idx++) {
      const entry = indexedData.notes[idx];
      const { note } = entry;
      const id = `note.${note.id}`;
      const boost = frecencyBoost(id, nowMs);
      if (qWords.length === 0) {
        scored.push({
          item: {
            id,
            kind: "note",
            itemId: note.id,
            page: "notes",
            title: note.title || t("Notes"),
            subtitle: formatNoteSubtitle(note),
            icon: "record",
          },
          matchScore: 0,
          totalScore: boost,
          tieBreak: idx,
        });
        continue;
      }
      const mScore = scoreNormalized(qWords, entry.norm);
      if (mScore === null) continue;
      scored.push({
        item: {
          id,
          kind: "note",
          itemId: note.id,
          page: "notes",
          title: note.title || t("Notes"),
          subtitle: formatNoteSubtitle(note),
          icon: "record",
        },
        matchScore: mScore,
        totalScore: mScore + boost,
        tieBreak: idx,
      });
    }
    return scored;
  }

  function formatSnippetPreview(text: string): string {
    const preview = previewSnippetText(text);
    const expanded = `${preview.before}${preview.after ?? ""}`
      .replace(/\s+/g, " ")
      .trim();
    if (!expanded) return t("Paste expanded snippet");
    return expanded.length > 96 ? `${expanded.slice(0, 95)}…` : expanded;
  }

  function matchSnippets(qWords: string[], nowMs: number): ScoredItem[] {
    const scored: ScoredItem[] = [];
    for (let idx = 0; idx < indexedData.snippets.length; idx++) {
      const entry = indexedData.snippets[idx];
      const { snippet } = entry;
      const id = `snippet.${snippet.id}`;
      const boost = frecencyBoost(id, nowMs);
      const kw = snippet.keyword?.trim() || undefined;
      const subtitle = formatSnippetPreview(snippet.text);
      if (qWords.length === 0) {
        scored.push({
          item: {
            id,
            kind: "snippet",
            itemId: snippet.id,
            page: "snippets",
            title: snippet.trigger,
            subtitle,
            icon: "bolt",
            mono: true,
            shortcut: kw,
            snippetText: snippet.text,
            snippetKeyword: kw,
          },
          matchScore: 0,
          totalScore: boost,
          tieBreak: idx,
        });
        continue;
      }
      const mScore = scoreNormalized(qWords, entry.norm);
      if (mScore === null) continue;
      scored.push({
        item: {
          id,
          kind: "snippet",
          itemId: snippet.id,
          page: "snippets",
          title: snippet.trigger,
          subtitle,
          icon: "bolt",
          mono: true,
          shortcut: kw,
          snippetText: snippet.text,
          snippetKeyword: kw,
        },
        matchScore: mScore,
        totalScore: mScore + boost,
        tieBreak: idx,
      });
    }
    return scored;
  }

  function matchClipboard(qWords: string[]): PaletteItem[] {
    const results: PaletteItem[] = [];
    const ts = now();
    for (const entry of indexedData.clipboard) {
      if (qWords.length === 0 || scoreNormalized(qWords, entry.norm) !== null) {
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

  function matchBoardCards(qWords: string[], nowMs: number): ScoredItem[] {
    if (qWords.length === 0) return [];
    if (!opts.getVisiblePages().has("kanban")) return [];
    const scored: ScoredItem[] = [];
    for (let idx = 0; idx < indexedData.boardCards.length; idx++) {
      const entry = indexedData.boardCards[idx];
      const mScore = scoreNormalized(qWords, entry.norm);
      if (mScore === null) continue;
      const { card } = entry;
      const id = `board.${card.id}`;
      const boost = frecencyBoost(id, nowMs);
      scored.push({
        item: {
          id,
          kind: "board-card",
          itemId: card.id,
          boardCardKind: card.kind,
          page: "kanban",
          title: card.title,
          subtitle: formatBoardCardSubtitle(card),
          icon: isSessionCard(card) ? "terminal" : "columns",
        },
        matchScore: mScore,
        totalScore: mScore + boost,
        tieBreak: idx,
      });
    }
    return scored;
  }

  function matchSessions(qWords: string[], nowMs: number): ScoredItem[] {
    if (qWords.length === 0) return [];
    const scored: ScoredItem[] = [];
    for (let idx = 0; idx < indexedData.sessions.length; idx++) {
      const entry = indexedData.sessions[idx];
      const titleScore = scoreNormalized(qWords, entry.titleNorm);
      const mScore =
        titleScore !== null
          ? titleScore + 12
          : scoreNormalized(qWords, entry.norm) !== null
            ? 60
            : null;
      if (mScore === null) continue;
      const { session } = entry;
      const id = `session.${session.sessionId}`;
      const boost = frecencyBoost(id, nowMs);
      scored.push({
        item: {
          id,
          kind: "session",
          itemId: session.sessionId,
          page: "insights",
          title:
            session.project && session.project.trim().length > 0
              ? session.project.trim()
              : `${session.agent} · ${t("Project not identified")}`,
          subtitle: formatSessionSubtitle(session),
          icon: "terminal",
        },
        matchScore: mScore,
        totalScore: mScore + boost,
        tieBreak: idx,
      });
    }
    return scored;
  }

  function toQuicklinkItem(quicklink: Quicklink): PaletteItem {
    return {
      id: `quicklink.${quicklink.id}`,
      kind: "quicklink",
      itemId: quicklink.id,
      quicklinkId: quicklink.id,
      quicklinkKind: quicklink.kind,
      quicklinkTarget: quicklink.target,
      quicklinkAlias: quicklink.alias?.trim() || undefined,
      hasQueryPlaceholder: hasQueryPlaceholder(quicklink.target),
      title: quicklink.name,
      subtitle: formatQuicklinkSubtitle(quicklink),
      icon: quicklink.icon?.trim() || defaultQuicklinkIcon(quicklink.kind),
    };
  }

  function matchQuicklinks(qWords: string[], nowMs: number): ScoredItem[] {
    if (indexedData.quicklinks.length === 0) return [];
    const scored: ScoredItem[] = [];
    const normTerm = qWords.join(" ");
    for (let idx = 0; idx < indexedData.quicklinks.length; idx++) {
      const entry = indexedData.quicklinks[idx];
      const item = toQuicklinkItem(entry.quicklink);
      const boost = frecencyBoost(item.id, nowMs);
      if (qWords.length === 0) {
        scored.push({
          item,
          matchScore: 0,
          totalScore: boost,
          tieBreak: idx,
        });
        continue;
      }

      let bestMatch: number | null = null;
      if (entry.aliasNorm && normTerm === entry.aliasNorm) {
        bestMatch = 130;
      } else if (
        entry.aliasNorm &&
        qWords.length === 1 &&
        entry.aliasNorm.startsWith(normTerm)
      ) {
        bestMatch = 105;
      }

      const titleScore = scoreNormalized(qWords, entry.titleNorm);
      if (titleScore !== null) {
        const boostedTitle = titleScore + 14;
        bestMatch =
          bestMatch === null ? boostedTitle : Math.max(bestMatch, boostedTitle);
      }

      const hostScore = scoreNormalized(qWords, entry.hostNorm);
      if (hostScore !== null) {
        const boostedHost = hostScore + 6;
        bestMatch =
          bestMatch === null ? boostedHost : Math.max(bestMatch, boostedHost);
      }

      if (bestMatch === null) {
        const fullScore = scoreNormalized(qWords, entry.norm);
        if (fullScore !== null) {
          bestMatch = fullScore;
        }
      }

      if (bestMatch === null) continue;

      scored.push({
        item,
        matchScore: bestMatch,
        totalScore: bestMatch + boost,
        tieBreak: idx,
      });
    }
    return scored;
  }

  function matchGithubRepos(qWords: string[], nowMs: number): ScoredItem[] {
    if (qWords.length === 0) return [];
    const scored: ScoredItem[] = [];
    for (let idx = 0; idx < indexedData.githubRepos.length; idx++) {
      const entry = indexedData.githubRepos[idx];
      const mScore = scoreNormalized(qWords, entry.norm);
      if (mScore === null) continue;
      const { repo, url } = entry;
      const id = `github-repo.${repo.nameWithOwner}`;
      const boost = frecencyBoost(id, nowMs);
      scored.push({
        item: {
          id,
          kind: "github-repo",
          itemId: repo.id,
          title: repo.nameWithOwner,
          subtitle: t("Open on GitHub"),
          icon: "link",
          url,
        },
        matchScore: mScore,
        totalScore: mScore + boost,
        tieBreak: idx,
      });
    }
    return scored;
  }

  function matchDictionary(qWords: string[], nowMs: number): ScoredItem[] {
    if (qWords.length === 0) return [];
    const scored: ScoredItem[] = [];
    for (let idx = 0; idx < indexedData.words.length; idx++) {
      const entry = indexedData.words[idx];
      const mScore = scoreNormalized(qWords, entry.norm);
      if (mScore === null) continue;
      const id = `dict.word.${entry.norm}`;
      const boost = frecencyBoost(id, nowMs);
      scored.push({
        item: {
          id,
          kind: "dictionary",
          page: "dictionary",
          title: entry.word,
          subtitle: t("Dictionary word"),
          icon: "book",
        },
        matchScore: mScore,
        totalScore: mScore + boost,
        tieBreak: idx,
      });
    }
    const baseTie = indexedData.words.length;
    for (let idx = 0; idx < indexedData.replacements.length; idx++) {
      const entry = indexedData.replacements[idx];
      const mScore = scoreNormalized(qWords, entry.norm);
      if (mScore === null) continue;
      const { rep } = entry;
      const id = `dict.rep.${rep.id}`;
      const boost = frecencyBoost(id, nowMs);
      scored.push({
        item: {
          id,
          kind: "dictionary",
          page: "dictionary",
          title: `${rep.from} → ${rep.to}`,
          subtitle: t("Replacement for {0}", { 0: rep.from }),
          icon: "book",
        },
        matchScore: mScore,
        totalScore: mScore + boost,
        tieBreak: baseTie + idx,
      });
    }
    return scored;
  }

  function queryPagesAndSettings(
    term: string,
    qWords: string[],
    nowMs: number,
  ): {
    pages: ScoredItem[];
    settings: ScoredItem[];
  } {
    const pageDescriptors = opts.getPages();
    const visiblePages = opts.getVisiblePages();
    const platform = opts.getPlatform();

    if (!term) {
      return {
        pages: pageDescriptors.map((page, idx) => {
          const id = `page.${page.id}`;
          return {
            item: {
              id,
              kind: "page",
              page: page.id,
              title: page.title,
              subtitle: page.groupTitle,
              icon: opts.getPageIcon(page.id),
            },
            matchScore: 0,
            totalScore: frecencyBoost(id, nowMs),
            tieBreak: idx,
          };
        }),
        settings: [],
      };
    }

    const hits = searchSettings(term, opts.getPageTitle, {
      pages: pageDescriptors,
      visiblePages,
      platform,
    });

    const pages: ScoredItem[] = [];
    const settings: ScoredItem[] = [];

    for (let idx = 0; idx < hits.length; idx++) {
      const hit = hits[idx];
      const mScore = hit.score ?? 60;
      if (hit.kind === "page") {
        const boost = frecencyBoost(hit.id, nowMs);
        pages.push({
          item: {
            id: hit.id,
            kind: "page",
            page: hit.entry.page,
            title: hit.entry.title,
            subtitle: hit.groupTitle ?? "",
            icon: opts.getPageIcon(hit.entry.page),
          },
          matchScore: mScore,
          totalScore: mScore + boost,
          tieBreak: idx,
        });
      } else {
        const id = `setting.${hit.id}`;
        const boost = frecencyBoost(id, nowMs);
        const pageTitle = opts.getPageTitle(hit.entry.page);
        settings.push({
          item: {
            id,
            kind: "setting",
            page: hit.entry.page,
            anchor: hit.entry.id,
            title: t(hit.entry.title),
            subtitle: hit.label ? `${pageTitle} › ${hit.label}` : pageTitle,
            icon: opts.getPageIcon(hit.entry.page),
          },
          matchScore: mScore,
          totalScore: mScore + boost,
          tieBreak: idx,
        });
      }
    }

    // Ensure qWords is used cleanly (highlights attached in rankScored)
    void qWords;
    return { pages, settings };
  }

  return {
    query(rawQuery: string, scope: PaletteScope): PaletteGroup[] {
      const nowMs = now();
      const { effectiveScope, term } = parsePaletteQuery(rawQuery, scope);
      const qWords = words(term);
      const groups: PaletteGroup[] = [];

      const pushGroup = (id: string, title: string, items: PaletteItem[]) => {
        if (items.length > 0) groups.push({ id, title, items });
      };

      if (effectiveScope === "actions") {
        pushGroup(
          "actions",
          t("Actions"),
          rankScored(matchActions(qWords, term, nowMs, true), qWords, 20),
        );
        return groups;
      }
      if (effectiveScope === "tasks") {
        pushGroup(
          "tasks",
          t("Tasks"),
          rankScored(matchTasks(qWords, nowMs), qWords),
        );
        return groups;
      }
      if (effectiveScope === "notes") {
        pushGroup(
          "notes",
          t("Annotations"),
          rankScored(matchNotes(qWords, nowMs), qWords),
        );
        return groups;
      }
      if (effectiveScope === "snippets") {
        pushGroup(
          "snippets",
          t("Snippets"),
          rankScored(matchSnippets(qWords, nowMs), qWords),
        );
        return groups;
      }
      if (effectiveScope === "clipboard") {
        pushGroup("clipboard", t("Clipboard"), matchClipboard(qWords));
        return groups;
      }
      if (effectiveScope === "quicklinks") {
        const matched = rankScored(matchQuicklinks(qWords, nowMs), qWords, 20);
        const createAction = buildStaticActions("").find(
          (a) => a.actionId === "create-quicklink",
        );
        const items = createAction ? [...matched, createAction] : matched;
        pushGroup("quicklinks", "Quicklinks", items);
        return groups;
      }

      // Scope: "all"
      const calcResult =
        term.length > 0 ? evaluateCalculatorExpression(term) : null;
      if (calcResult) {
        pushGroup("calculator", t("Calculator"), [
          {
            id: `calculator:${calcResult.expression}`,
            kind: "calculator",
            title: calcResult.formattedValue,
            subtitle: calcResult.subtitle,
            icon: "calculator",
            copyValue: calcResult.copyValue,
            expression: calcResult.expression,
          },
        ]);
      }

      if (qWords.length === 0) {
        if (calcResult) return groups;
        const visible = opts.getVisiblePages();
        const validRecents = sortedFrecencyEntries(frecency, nowMs)
          .map((e) => e.item)
          .filter((item) => !item.page || visible.has(item.page))
          .slice(0, MAX_RECENTS);
        pushGroup("recents", t("Recents"), validRecents);
        pushGroup(
          "actions",
          t("Actions"),
          rankScored(matchActions([], "", nowMs), [], 20),
        );
        const { pages } = queryPagesAndSettings("", [], nowMs);
        pushGroup("pages", t("Pages"), rankScored(pages, []));
        return groups;
      }

      const actionsScored = matchActions(qWords, term, nowMs);
      const quicklinksScored = matchQuicklinks(qWords, nowMs);
      const boardScored = matchBoardCards(qWords, nowMs);
      const sessionsScored = matchSessions(qWords, nowMs);
      const githubReposScored = matchGithubRepos(qWords, nowMs);
      const tasksScored = matchTasks(qWords, nowMs);
      const notesScored = matchNotes(qWords, nowMs);
      const snippetsScored = matchSnippets(qWords, nowMs);
      const { pages: pagesScored, settings: settingsScored } =
        queryPagesAndSettings(term, qWords, nowMs);
      const dictScored = matchDictionary(qWords, nowMs);

      // Surface up to MAX_TOP_HITS high-confidence matches in a dedicated Top Hits group.
      const topCandidates: ScoredItem[] = [];
      const collectTop = (list: ScoredItem[]) => {
        for (const s of list) {
          if (s.item.id === "action.new-task-query") continue;
          if (
            s.matchScore >= TOP_HIT_MIN_MATCH_SCORE &&
            s.totalScore >= TOP_HIT_MIN_TOTAL_SCORE
          ) {
            topCandidates.push(s);
          }
        }
      };
      collectTop(quicklinksScored);
      collectTop(actionsScored);
      collectTop(boardScored);
      collectTop(sessionsScored);
      collectTop(githubReposScored);
      collectTop(tasksScored);
      collectTop(notesScored);
      collectTop(snippetsScored);
      collectTop(pagesScored);
      collectTop(settingsScored);
      collectTop(dictScored);

      if (topCandidates.length > 0) {
        topCandidates.sort((a, b) => b.totalScore - a.totalScore);
        const seenTop = new Set<string>();
        const kindCounts = new Map<PaletteItemKind, number>();
        const topHits: PaletteItem[] = [];
        for (const cand of topCandidates) {
          if (seenTop.has(cand.item.id)) continue;
          const hasFrec = cand.totalScore - cand.matchScore > 0.01;
          const kCount = kindCounts.get(cand.item.kind) ?? 0;
          // Without frecency, cap at 2 promoted hits per kind so a single category isn't swallowed whole.
          if (!hasFrec && kCount >= 2) continue;
          seenTop.add(cand.item.id);
          kindCounts.set(cand.item.kind, kCount + 1);
          const clone: PaletteItem = { ...cand.item, score: cand.totalScore };
          topHits.push(attachHighlights(clone, qWords));
          if (topHits.length >= MAX_TOP_HITS) break;
        }
        pushGroup("top-hits", t("Top Hits"), topHits);
      }

      pushGroup(
        "quicklinks",
        "Quicklinks",
        rankScored(quicklinksScored, qWords),
      );
      pushGroup("actions", t("Actions"), rankScored(actionsScored, qWords, 20));
      pushGroup("clipboard", t("Clipboard"), matchClipboard(qWords));
      pushGroup("board", t("Board"), rankScored(boardScored, qWords));
      pushGroup(
        "sessions",
        t("Recent sessions"),
        rankScored(sessionsScored, qWords),
      );
      pushGroup(
        "github-repos",
        t("Repositories"),
        rankScored(githubReposScored, qWords),
      );
      pushGroup("tasks", t("Tasks"), rankScored(tasksScored, qWords));
      pushGroup("notes", t("Annotations"), rankScored(notesScored, qWords));
      pushGroup("snippets", t("Snippets"), rankScored(snippetsScored, qWords));
      pushGroup("pages", t("Pages"), rankScored(pagesScored, qWords));
      pushGroup("settings", t("Settings"), rankScored(settingsScored, qWords));
      pushGroup("dictionary", t("Dictionary"), rankScored(dictScored, qWords));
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
      // Transient calculator answers also stay out of frecency storage.
      if (item.kind === "clipboard" || item.kind === "calculator") return;
      const nowMs = now();
      // Normalize dynamic new-task-query to the canonical new-task action for frecency.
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
          : sanitizeStoredItem(item);
      const prev = frecency.get(stored.id);
      frecency.set(stored.id, {
        item: stored,
        count: (prev?.count ?? 0) + 1,
        lastUsedAt: nowMs,
      });
      saveFrecencyToStorage(frecency, nowMs);
    },

    resetFrecency(itemId: string): boolean {
      const existed = frecency.delete(itemId);
      if (existed) {
        saveFrecencyToStorage(frecency, now());
      }
      return existed;
    },

    hasFrecency(itemId: string): boolean {
      return frecency.has(itemId);
    },

    getFrecencyScore(itemId: string): number {
      return frecencyBoost(itemId, now());
    },

    getRecents(): PaletteItem[] {
      return sortedFrecencyEntries(frecency, now())
        .slice(0, MAX_RECENTS)
        .map((e) => e.item);
    },

    isLoaded(): boolean {
      return hasLoaded;
    },
  };
}
