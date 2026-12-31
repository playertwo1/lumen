// Anotador: captura de ideias e pensamentos por voz (microfone) ou texto rápido,
// com resumo pelo provedor ativo e comentários das personas configuradas.

import { AgendaBridge } from "../../core/agenda";
import { IS_TAURI, onDragDrop, onEvent } from "../../core/bridge";
import {
  type CaptureMode,
  type CommentSettings,
  clock,
  FlowBridge,
  foldSearch,
  matchesSearch,
  type Note,
  type NoteLine,
  type NoteLinkRef,
  type NoteSearchHit,
  type NoteSnapshot,
  type NoteSummary,
  type NotesImportSummary,
  type NotesList,
  type NotesOlderSyncStatus,
  type NotesOriginFilter,
  type NotesView,
  noteMatches,
  notesForView,
  type PersonasState,
  type ReviewAction,
  reviewCount,
  type SummaryTemplate,
  speakerColor,
  trashCount,
} from "../../core/flow";
import {
  alertBanner,
  announce,
  liveBannerSlot,
  statusBanner,
} from "../../core/live-region";
import { userErrorText } from "../../core/user-error";
import { LUMEN_WINDOWS, t, tl } from "../../i18n/runtime";
import {
  isBlockedByOpenOverlay,
  redrawPreservingFocus,
  wireListbox,
} from "../../views/a11y";
import {
  disclosureButton,
  h,
  scrollableRegion,
  setExpanded,
} from "../../views/dom";
import { createDraftRecoveryStrip, hubDrafts } from "../drafts";
import { glowCard } from "../hero";
import type { HubContext } from "../shell";
import {
  applyWikilinkCompletion,
  detectWikilinkTrigger,
  measureTextareaCaret,
  normalizeWikilinkKey,
  parseWikilinkSegments,
  type WikilinkTrigger,
} from "../wikilinks";
import {
  button,
  contextualButton,
  createInlineConfirmScope,
  emptyState,
  errorState,
  icon,
  iconButton,
  loadingState,
  segmented,
} from "../ui";
import { proposalCard } from "./agenda";
import { modelsControl } from "./flowsettings";

const NOTES_QUICK_DRAFT_KEY = "notes.quick";

interface QuickNoteDraft {
  title: string;
  text: string;
}

const lang = () =>
  document.documentElement.lang || (LUMEN_WINDOWS ? "pt-BR" : undefined);
const pageAccent = () => (LUMEN_WINDOWS ? "#E99A3D" : "#3B9EFF");

function defaultPersonasState(): PersonasState {
  return {
    personas: [],
    settings: { enableCharacterComment: true, maxCommentCharacters: 15 },
  };
}

const DEFAULT_SUMMARY_TEMPLATES: SummaryTemplate[] = [
  {
    id: "default",
    name: "Padrão",
    description: "Resumo equilibrado com decisões, pontos principais e ações.",
    instructions:
      "Destaque o contexto central, o que foi decidido e por quê. Liste até 6 pontos principais claros e todas as ações com responsável e prazo quando mencionados.",
    builtin: true,
  },
  {
    id: "one_on_one",
    name: "Reunião 1:1",
    description:
      "Alinhamento individual, feedbacks, bloqueios e próximos passos.",
    instructions:
      "Estruture o resumo como uma reunião 1:1: destaque alinhamentos, feedbacks trocados, bloqueios ou riscos levantados e próximos passos acordados.",
    builtin: true,
  },
  {
    id: "standup",
    name: "Standup",
    description: "Progresso recente, foco do dia e impedimentos.",
    instructions:
      "Resuma no estilo daily/standup: o que avançou, foco atual, impedimentos e ações imediatas.",
    builtin: true,
  },
  {
    id: "interview",
    name: "Entrevista",
    description:
      "Síntese de perfil, pontos fortes, sinais de atenção e próximos passos.",
    instructions:
      "Resuma como notas de entrevista: perfil discutido, pontos fortes, sinais de atenção e próximos passos.",
    builtin: true,
  },
  {
    id: "quick_idea",
    name: "Ideia Rápida",
    description: "Tese central, insights-chave e próximos experimentos curtos.",
    instructions:
      "Capture a tese central em 2 a 3 frases diretas, destaque os principais insights e transforme próximos passos em ações.",
    builtin: true,
  },
];

/** Escolhe tinta escura (#0b0c0e) ou clara (#F3EEE6) conforme luminância relativa WCAG. */
function contrastInk(color: string): string {
  const m = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return "#0b0c0e";
  const raw =
    m[1].length === 3
      ? m[1]
          .split("")
          .map((c) => c + c)
          .join("")
      : m[1];
  const r = parseInt(raw.slice(0, 2), 16) / 255;
  const g = parseInt(raw.slice(2, 4), 16) / 255;
  const b = parseInt(raw.slice(4, 6), 16) / 255;
  const lin = (c: number) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return lum > 0.179 ? "#0b0c0e" : "#F3EEE6";
}

/** Converts `asset://characters/<file>` to `/characters/<file>` and keeps safe avatar URLs. */
export function resolvePersonaAvatar(avatar?: string | null): string | null {
  const value = avatar?.trim();
  if (!value) return null;
  if (value.startsWith("asset://characters/")) {
    const file = value
      .slice("asset://characters/".length)
      .replace(/\.png$/i, ".webp");
    return file ? `/characters/${file}` : null;
  }
  if (
    value.startsWith("/characters/") &&
    value.length > "/characters/".length
  ) {
    return value.replace(/\.png$/i, ".webp");
  }
  if (
    value.startsWith("https://") ||
    value.startsWith("http://") ||
    value.startsWith("data:image/")
  ) {
    return value;
  }
  return null;
}

/** Normalizes selected .json/.yaml files for `personas_import`, injecting `id: <basename>` into YAMLs without `id:`. */
export function formatImportedPersonaFiles(
  files: { name: string; content: string }[],
): string {
  return files
    .map(({ name, content }) => {
      const trimmed = content.replace(/^\uFEFF/, "").trim();
      if (!trimmed || !/\.(?:ya?ml)$/i.test(name)) return trimmed;
      const body = trimmed.replace(/^---\r?\n/, "");
      if (/^id\s*:/m.test(body)) return body;
      const baseId = (name.split(/[\\/]/).pop() ?? name)
        .replace(/\.(?:ya?ml)$/i, "")
        .trim();
      return baseId ? `id: ${baseId}\n${body}` : body;
    })
    .filter(Boolean)
    .join("\n---\n");
}

function personaAvatar(
  name: string,
  color: string,
  avatar?: string | null,
  size = 28,
): HTMLElement {
  const initial = (name.trim().slice(0, 1) || "?").toUpperCase();
  const ink = contrastInk(color);
  const circleStyle = `background:${color};width:${size}px;height:${size}px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;font:700 ${Math.max(11, Math.round(size * 0.45))}px var(--font);color:${ink};flex-shrink:0;overflow:hidden`;
  const src = resolvePersonaAvatar(avatar);
  if (!src) {
    return h("span", { class: "av", style: circleStyle, text: initial });
  }
  const wrap = h("span", { class: "av-wrap", style: circleStyle });
  const img = h("img", {
    src,
    alt: name,
    style:
      "width:100%;height:100%;object-fit:cover;display:block;border-radius:999px",
    onerror: () => {
      wrap.replaceChildren(
        h("span", { class: "av", style: circleStyle, text: initial }),
      );
    },
  });
  wrap.append(img);
  return wrap;
}

function isEditableFocusTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    getAttribute?: (name: string) => string | null;
  };
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable === true) return true;
  const ce = el.getAttribute?.("contenteditable");
  return ce === "" || ce === "true";
}

function normalizeNotesList(raw: NotesList): NotesList {
  if (!raw.trashed || raw.trashed.length === 0) return raw;
  const seen = new Set(raw.notes.map((n) => n.id));
  const merged = [...raw.notes];
  for (const item of raw.trashed) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return { ...raw, notes: merged };
}

function formatDeletedMeta(deletedAt: number, origin?: string | null): string {
  const now = new Date();
  const dt = new Date(deletedAt);
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const startOfDeleted = new Date(
    dt.getFullYear(),
    dt.getMonth(),
    dt.getDate(),
  ).getTime();
  const diffDays = Math.max(
    0,
    Math.round((startOfToday - startOfDeleted) / 86_400_000),
  );
  let whenText: string;
  if (diffDays === 0) {
    const time = dt.toLocaleTimeString(lang(), {
      hour: "2-digit",
      minute: "2-digit",
    });
    whenText = `Excluída hoje às ${time}`;
  } else if (diffDays === 1) {
    whenText = "Excluída ontem";
  } else {
    whenText = `Excluída há ${diffDays} dias`;
  }
  const kind =
    origin === "meeting"
      ? "Reunião"
      : origin === "text" || origin === "voice"
        ? "Ideia"
        : "";
  return kind ? `${whenText} · ${kind}` : whenText;
}

export async function notesPage(page: HTMLElement, ctx: HubContext) {
  const navTarget = ctx.consumeNavigationTarget?.() ?? null;
  let listLoadError: string | null = null;
  let listLoaded = !IS_TAURI;
  let state: NotesList = {
    notes: [],
    recording: null,
    working: [],
  };
  let left = false,
    exporting = false,
    savingText = false;
  if (IS_TAURI) {
    try {
      const loaded = await FlowBridge.notesListOrThrow();
      if (loaded) state = normalizeNotesList(loaded);
      listLoaded = true;
    } catch (err) {
      listLoadError = userErrorText(
        err,
        "Não foi possível carregar as anotações.",
        { context: "hub.notes.list" },
      );
    }
  } else {
    const loaded = await FlowBridge.notesList();
    if (loaded) state = normalizeNotesList(loaded);
  }
  const noteLoadErrors = new Map<string, string>();
  let personasState: PersonasState =
    (await FlowBridge.personasState()) ?? defaultPersonasState();
  const fullNotes = new Map<string, Note>();
  const noteRelations = new Map<
    string,
    { linkedNotes: NoteLinkRef[]; backlinks: NoteLinkRef[] }
  >();
  let allNotesHydrated = false;
  let searchHydratePromise: Promise<void> | null = null;
  let selectionToken = 0;
  let templates: SummaryTemplate[] = DEFAULT_SUMMARY_TEMPLATES;
  const loadTemplates = async () => {
    const loaded = await FlowBridge.listNoteTemplates().catch(() => null);
    if (left) return;
    if (Array.isArray(loaded) && loaded.length > 0) {
      templates = loaded;
      drawDetail();
    }
  };
  void loadTemplates();
  interface NotesPageState {
    view: NotesView;
    query: string;
    origin?: NotesOriginFilter;
    date?: string;
    selected: string | null;
    tab: "summary" | "transcript";
  }

  const savedState = ctx.getPageState?.<NotesPageState>("notes");
  const targetNote = navTarget?.noteId
    ? (state.notes.find((n) => n.id === navTarget.noteId) ?? null)
    : null;
  const restoredSelected =
    !targetNote &&
    savedState?.selected &&
    state.notes.some((n) => n.id === savedState.selected)
      ? savedState.selected
      : null;
  // Revisar abre primeiro só se houver pendências; notas antigas ficam em Todas.
  let view: NotesView = targetNote
    ? targetNote.deletedAt != null
      ? "trash"
      : targetNote.review === "archived"
        ? "archived"
        : "all"
    : (savedState?.view ?? (reviewCount(state.notes) > 0 ? "review" : "all"));
  // O fallback só escolhe nota da aba atual: sem isso, uma nota da Lixeira abriria em Todas.
  let selected: string | null =
    targetNote?.id ??
    restoredSelected ??
    state.recording ??
    notesForView(state.notes, view)[0]?.id ??
    null;
  let tab: "summary" | "transcript" = savedState?.tab ?? "summary";
  let taskDraft: {
    id: string;
    title: string;
    busy: boolean;
    error: string;
  } | null = null;
  let reviewBusy = false;
  let showPersonas = false;
  let personaAdvancedOpen = false;
  const personaDeleteConfirm = createInlineConfirmScope();
  const personaResetConfirm = createInlineConfirmScope();
  const noteDeleteConfirm = createInlineConfirmScope();
  const trashEmptyConfirm = createInlineConfirmScope();
  const olderNotesConfirm = createInlineConfirmScope();
  const commentDeleteConfirm = createInlineConfirmScope();
  let noteUndo: {
    id: string;
    title: string;
    prevView: NotesView;
  } | null = null;
  let undoBusy = false;
  let olderSyncStatus: NotesOlderSyncStatus | null = null;
  let olderSyncBusy = false;
  let olderSyncFeedback = "";
  let olderSyncError = "";
  let startError = "";
  let quickError = "";
  let commentError = "";
  let personaFeedback = "";
  let personaError = "";
  let personaBusy: "" | "import" | "adb" | "reset" = "";
  let personaDraft = "";
  let replyToId: string | null = null;
  let exportResult: { id: string; path?: string; error?: string } | null = null;
  let editingSummaryNoteId: string | null = null;
  let summaryDraft = "";
  let editingPoint: { noteId: string; index: number; draft: string } | null =
    null;
  let addingPointNoteId: string | null = null;
  let newPointDraft = "";
  let editingTodo: {
    noteId: string;
    todoId: string;
    text: string;
    owner: string;
    due: string;
  } | null = null;
  let addingTodoNoteId: string | null = null;
  let newTodoText = "";
  let newTodoOwner = "";
  let newTodoDue = "";
  let editingLine: { noteId: string; lineId: string; draft: string } | null =
    null;
  let inlineEditError = "";
  let savingEdit = false;
  const selectedTemplateByNote = new Map<string, string>();
  const customInstructionByNote = new Map<string, string>();
  let confirmRegenerateNoteId: string | null = null;
  let showTemplatesManager = false;
  let templateForm: {
    id: string | null;
    name: string;
    description: string;
    instructions: string;
  } = { id: null, name: "", description: "", instructions: "" };
  let templateError = "";
  let templateBusy = false;
  let linkPickerOpen = false;
  let linkPickerQuery = "";
  let linkBusy = false;
  interface LineTarget {
    noteId: string;
    lineId: string;
  }
  let highlightedLine: LineTarget | null = null;
  let pendingScrollLine: LineTarget | null = null;

  const clearLineHighlight = () => {
    highlightedLine = null;
    pendingScrollLine = null;
  };

  const resetInlineEditors = (clearLineHighlightFlag = true) => {
    editingSummaryNoteId = null;
    summaryDraft = "";
    editingPoint = null;
    addingPointNoteId = null;
    newPointDraft = "";
    editingTodo = null;
    addingTodoNoteId = null;
    newTodoText = "";
    newTodoOwner = "";
    newTodoDue = "";
    editingLine = null;
    inlineEditError = "";
    confirmRegenerateNoteId = null;
    linkPickerOpen = false;
    linkPickerQuery = "";
    if (clearLineHighlightFlag) {
      clearLineHighlight();
    }
  };

  const applyUpdatedNote = (updated: Note) => {
    const prevLinked = fullNotes.get(updated.id)?.linkedNoteIds ?? [];
    const nextLinked = updated.linkedNoteIds ?? [];
    const linksChanged =
      prevLinked.length !== nextLinked.length ||
      prevLinked.some((id, idx) => nextLinked[idx] !== id);
    mergeNoteIntoState(updated.id, updated);
    if (linksChanged) {
      noteRelations.delete(updated.id);
      for (const targetId of new Set([...prevLinked, ...nextLinked])) {
        noteRelations.delete(targetId);
      }
      if (!left && selected === updated.id) {
        void loadSelectedNote(updated.id);
      }
    }
    if (!left) {
      drawList(false, [updated.id]);
      drawDetail();
    }
  };

  const heroTitle = LUMEN_WINDOWS ? "Anotador" : t("Notetaker");
  const heroSubtitle =
    "Dite ideias no microfone ou salve pensamentos em texto, com resumo e comentários das suas personas.";
  page.append(ctx.hero("notes", heroTitle, heroSubtitle, [], true));

  if (ctx.status.models.whisper?.state !== "ready") {
    page.append(
      glowCard(
        pageAccent(),
        h("div", {
          class: "notes-import-title",
          text: "Modelo de voz opcional para ditado",
        }),
        h("div", {
          class: "hub-note",
          text: LUMEN_WINDOWS
            ? `Notas em texto já funcionam agora. Para ditar ideias por voz offline, baixe o Whisper (${ctx.status.models.whisperMb ?? 1066} MB).`
            : t(
                "Coucou writes your calls on this computer with Whisper, and tells the voices apart with a second small model. Both are downloaded once (about {0} MB), then everything works offline.",
                { 0: ctx.status.models.whisperMb ?? 1066 },
              ),
        }),
        modelsControl(ctx, () => ctx.navigate("notes"), "whisper"),
      ),
    );
  }

  const SEARCH_DEBOUNCE_MS = 150;
  const SEARCH_LIMIT = 50;
  const SEARCH_STATUS_THROTTLE_MS = 250;
  const SEARCH_STATUS_COALESCE_KEY = "notes-search-status";
  type SearchLifecycleState =
    | "idle"
    | "pending"
    | "loading"
    | "ready"
    | "fallback";
  let query = targetNote ? "" : (savedState?.query ?? "");
  let originFilter: NotesOriginFilter = targetNote
    ? "all"
    : savedState?.origin === "idea" ||
        savedState?.origin === "meeting" ||
        savedState?.origin === "unknown"
      ? savedState.origin
      : "all";
  let dateFilter = targetNote ? "" : (savedState?.date ?? "");
  let searchSeq = 0;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let searchState: SearchLifecycleState = "idle";
  let searchHits: NoteSearchHit[] = [];
  let searchError: string | null = null;
  let lastAnnouncedSearchStatus: string | null = null;

  const isSearchActive = () =>
    Boolean(query.trim() || originFilter !== "all" || dateFilter.trim());

  function formatSearchResultCount(count: number): string {
    if (count === 0) return "Nenhuma anotação encontrada.";
    if (count === 1) return "1 anotação encontrada.";
    if (searchState === "ready" && count >= SEARCH_LIMIT) {
      return `Mostrando os ${SEARCH_LIMIT} primeiros resultados. Refine a busca para ver mais.`;
    }
    return `${count} anotações encontradas.`;
  }

  function announceSearchStatus(message: string, signature: string): void {
    if (left || lastAnnouncedSearchStatus === signature) return;
    lastAnnouncedSearchStatus = signature;
    announce(message, {
      politeness: "polite",
      throttleMs: SEARCH_STATUS_THROTTLE_MS,
      coalesceKey: SEARCH_STATUS_COALESCE_KEY,
    });
  }

  function cancelSearchTimer() {
    if (searchTimer !== null) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
  }

  function persistState() {
    ctx.setPageState?.<NotesPageState>("notes", {
      view,
      query,
      origin: originFilter,
      date: dateFilter,
      selected,
      tab,
    });
  }

  function originLabel(origin?: string | null): string {
    if (origin === "meeting") return "Reunião";
    if (origin === "voice") return "Ideia · voz";
    if (origin === "text") return "Ideia · texto";
    if (origin === "import") return "Importada";
    return "Origem desconhecida";
  }

  function matchesOriginFilter(
    origin: string | null | undefined,
    filter: NotesOriginFilter,
  ): boolean {
    if (filter === "idea") return origin === "text" || origin === "voice";
    if (filter === "meeting") return origin === "meeting";
    if (filter === "unknown") return !origin?.trim();
    return true;
  }

  function localDatePrefix(note: {
    start: number;
    startLocal?: string;
  }): string {
    const m = /^(\d{4}-\d{2}-\d{2})/.exec((note.startLocal ?? "").trim());
    if (m) return m[1];
    const dt = new Date(note.start);
    if (Number.isNaN(dt.getTime())) return "";
    const y = dt.getFullYear();
    const mo = String(dt.getMonth() + 1).padStart(2, "0");
    const d = String(dt.getDate()).padStart(2, "0");
    return `${y}-${mo}-${d}`;
  }

  function matchesDateFilter(
    note: { start: number; startLocal?: string },
    filter: string,
  ): boolean {
    const target = filter.trim();
    if (!target) return true;
    return localDatePrefix(note) === target;
  }

  function renderHighlightedSnippet(
    text: string,
    highlights: readonly [number, number][],
  ): HTMLElement {
    const el = h("span", { class: "notes-search-snippet" });
    if (!text) return el;
    const chars = Array.from(text);
    const valid = (highlights ?? [])
      .filter(
        ([s, e]) =>
          Number.isInteger(s) &&
          Number.isInteger(e) &&
          s >= 0 &&
          e > s &&
          s < chars.length,
      )
      .map(([s, e]) => [s, Math.min(e, chars.length)] as [number, number])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let cursor = 0;
    for (const [start, end] of valid) {
      if (start < cursor) continue;
      if (start > cursor) {
        el.append(document.createTextNode(chars.slice(cursor, start).join("")));
      }
      el.append(
        h("mark", {
          class: "notes-search-mark",
          text: chars.slice(start, end).join(""),
        }),
      );
      cursor = end;
    }
    if (cursor < chars.length) {
      el.append(document.createTextNode(chars.slice(cursor).join("")));
    }
    return el;
  }

  function scrollToHighlightedLine(): void {
    if (!pendingScrollLine || tab !== "transcript") return;
    if (selected !== pendingScrollLine.noteId) {
      clearLineHighlight();
      return;
    }
    const targetNoteId = pendingScrollLine.noteId;
    const targetLineId = pendingScrollLine.lineId;
    const lines = detail.querySelectorAll(".hub-line");
    const target = Array.from(lines).find(
      (el) => el.getAttribute("data-line-id") === targetLineId,
    ) as HTMLElement | undefined;
    if (!target) {
      if (fullNotes.has(targetNoteId)) {
        clearLineHighlight();
      }
      return;
    }
    pendingScrollLine = null;
    target.scrollIntoView?.({ block: "center" });
    target.focus?.({ preventScroll: true });
  }

  function runSearch(immediate = false): void {
    cancelSearchTimer();
    if (!isSearchActive()) {
      searchSeq++;
      searchState = "idle";
      searchHits = [];
      searchError = null;
      drawList();
      return;
    }
    if (typeof FlowBridge.searchNotes !== "function") {
      searchSeq++;
      searchState = "fallback";
      searchHits = [];
      searchError = null;
      if (query.trim() && !allNotesHydrated) {
        void hydrateAllNotesForSearch();
      }
      drawList();
      return;
    }
    const seq = ++searchSeq;
    searchError = null;
    const dispatch = async (fromTimer: boolean) => {
      if (left || seq !== searchSeq) return;
      searchState = "loading";
      if (fromTimer) drawList();
      const req = {
        query,
        view,
        origin: originFilter,
        date: dateFilter.trim() || null,
        limit: SEARCH_LIMIT,
      };
      let hits: NoteSearchHit[] | null = null;
      try {
        const result = await FlowBridge.searchNotes(req);
        if (Array.isArray(result)) {
          hits = result;
        }
      } catch {
        hits = null;
      }
      if (left || seq !== searchSeq) return;
      if (hits !== null) {
        searchHits = hits;
        searchState = "ready";
        searchError = null;
      } else {
        searchHits = [];
        searchState = "fallback";
        searchError =
          "Não foi possível concluir a busca completa. Os resultados abaixo são apenas locais e podem estar incompletos.";
        announce(searchError, {
          politeness: "assertive",
          coalesceKey: "notes-search-error",
        });
        if (query.trim() && !allNotesHydrated) {
          void hydrateAllNotesForSearch();
        }
      }
      drawList();
    };
    if (immediate) {
      searchState = "loading";
      void dispatch(false);
    } else {
      searchState = "pending";
      searchTimer = setTimeout(() => {
        searchTimer = null;
        void dispatch(true);
      }, SEARCH_DEBOUNCE_MS);
    }
  }

  const search = h("input", {
    class: "hub-input notes-search-input",
    placeholder: t("Search"),
    "aria-label": t("Search"),
    type: "search",
    value: query,
  }) as HTMLInputElement;
  search.value = query;
  search.addEventListener("input", () => {
    query = search.value;
    persistState();
    runSearch(false);
    if (isSearchActive()) drawList(true);
  });

  const originSelect = h(
    "select",
    {
      class: "hub-input notes-filter-origin",
      "aria-label": "Filtrar por origem",
    },
    h("option", { value: "all", text: "Todas origens" }),
    h("option", { value: "idea", text: "Ideias" }),
    h("option", { value: "meeting", text: "Reuniões" }),
    h("option", { value: "unknown", text: "Origem desconhecida" }),
  ) as HTMLSelectElement;
  originSelect.value = originFilter;
  originSelect.addEventListener("change", () => {
    const val = originSelect.value;
    originFilter =
      val === "idea" || val === "meeting" || val === "unknown" ? val : "all";
    persistState();
    runSearch(true);
    if (isSearchActive()) drawList();
  });

  const dateInput = h("input", {
    class: "hub-input notes-filter-date",
    type: "date",
    "aria-label": "Filtrar por data",
    value: dateFilter,
  }) as HTMLInputElement;
  dateInput.value = dateFilter;
  const onDateFilterChange = () => {
    const nextDate = dateInput.value;
    if (nextDate === dateFilter) return;
    dateFilter = nextDate;
    persistState();
    runSearch(true);
    if (isSearchActive()) drawList();
  };
  dateInput.addEventListener("input", onDateFilterChange);
  dateInput.addEventListener("change", onDateFilterChange);

  function clearAllFilters(focusSearch = true, resetView = false): void {
    const hadActiveFilters = isSearchActive() || (resetView && view !== "all");
    cancelSearchTimer();
    searchSeq++;
    searchState = "idle";
    searchHits = [];
    searchError = null;
    query = "";
    search.value = "";
    originFilter = "all";
    originSelect.value = "all";
    dateFilter = "";
    dateInput.value = "";
    if (resetView) view = "all";
    persistState();
    drawList(focusSearch);
    if (resetView) drawDetail();
    if (hadActiveFilters) {
      announceSearchStatus("Filtros limpos.", "cleared");
    }
  }

  const quickTitle = h("input", {
    class: "hub-input notes-quick-title",
    placeholder: "Título opcional",
    "aria-label": "Título opcional da nota rápida",
  }) as HTMLInputElement;
  const quickText = h("textarea", {
    class: "hub-input notes-quick-text",
    rows: "2",
    placeholder: "Escreva uma ideia ou pensamento rápido…",
    "aria-label": "Texto da nova nota rápida",
  }) as HTMLTextAreaElement;

  let draftRestored = false;
  const savedQuickDraft = hubDrafts.load<Partial<QuickNoteDraft>>(
    NOTES_QUICK_DRAFT_KEY,
  );
  if (savedQuickDraft && typeof savedQuickDraft === "object") {
    const savedTitle =
      typeof savedQuickDraft.title === "string" ? savedQuickDraft.title : "";
    const savedText =
      typeof savedQuickDraft.text === "string" ? savedQuickDraft.text : "";
    if (savedTitle.trim() || savedText.trim()) {
      quickTitle.value = savedTitle;
      quickText.value = savedText;
      draftRestored = true;
    }
  }

  function getQuickDraft(): QuickNoteDraft | null {
    const title = quickTitle.value ?? "";
    const text = quickText.value ?? "";
    return title.trim() || text.trim() ? { title, text } : null;
  }

  let draftStripEl: HTMLElement | null = null;
  function syncDraftStrip() {
    if (!draftStripEl) return;
    draftStripEl.hidden = !draftRestored;
    if (draftRestored) draftStripEl.removeAttribute("hidden");
    else draftStripEl.setAttribute("hidden", "");
  }

  function onQuickInput() {
    const current = getQuickDraft();
    if (current) {
      hubDrafts.schedule(NOTES_QUICK_DRAFT_KEY, getQuickDraft);
    } else {
      hubDrafts.clear(NOTES_QUICK_DRAFT_KEY);
      if (draftRestored) {
        draftRestored = false;
        syncDraftStrip();
      }
    }
  }

  quickTitle.addEventListener("input", onQuickInput);
  quickText.addEventListener("input", onQuickInput);

  const listEl = h("div", { class: "hub-notes-list" });
  const detail = h("div", { class: "hub-note-detail" });
  const notesContainer = h("div", { class: "hub-notes" }, listEl, detail);
  notesContainer.dataset.anchor = "flow.notes";
  page.append(notesContainer);

  let fullReloadGen = 0;
  let personasGen = 0;
  const inFlightNotes = new Map<string, { pending: boolean }>();
  const eventDetectCache = new Map<
    string,
    Map<string, { text: string; detected: boolean }>
  >();

  interface LiveLineEntry {
    el: HTMLElement;
    tsEl: HTMLElement;
    whoEl: HTMLElement;
    saidEl: HTMLElement;
    slot: HTMLElement;
    text: string;
    speakerKey: string;
    start: number;
  }

  let liveDetail: {
    noteId: string;
    transcriptEl: HTMLElement;
    emptyEl: HTMLElement | null;
    emptyText: string;
    lineNodes: Map<string, LiveLineEntry>;
    speakersKey: string;
    title: string;
    titleEl: HTMLElement;
  } | null = null;

  function toNoteSummary(note: Note): NoteSummary {
    return {
      id: note.id,
      title: note.title,
      start: note.start,
      startLocal: note.startLocal ?? "",
      status: note.status,
      summary: note.summary ?? null,
      keyPoints: note.keyPoints ?? [],
      todos: note.todos ?? [],
      review: note.review,
      origin: note.origin ?? null,
      tags: note.tags ?? [],
      commentCount: note.comments?.length ?? 0,
      deletedAt: note.deletedAt ?? null,
    };
  }

  function noteSummaryMatches(note: NoteSummary, q: string): boolean {
    const full = fullNotes.get(note.id);
    if (full) return noteMatches(full, q);
    return matchesSearch(
      [
        note.title,
        ...(note.tags ?? []),
        note.summary ?? "",
        ...note.keyPoints,
        ...note.todos.map((x) => x.text),
      ].join("\n"),
      q,
    );
  }

  function hydrateAllNotesForSearch(): Promise<void> {
    if (allNotesHydrated) return Promise.resolve();
    if (searchHydratePromise) return searchHydratePromise;
    const startGen = fullReloadGen;
    const req = (async () => {
      const fullState = await FlowBridge.notes();
      if (left || startGen !== fullReloadGen) return;
      if (fullState?.notes) {
        for (const fullNote of fullState.notes) {
          fullNotes.set(fullNote.id, fullNote);
        }
        allNotesHydrated = true;
        if (query.trim() && (searchState === "fallback" || searchError)) {
          drawList();
        }
      }
    })().finally(() => {
      if (searchHydratePromise === req) searchHydratePromise = null;
    });
    searchHydratePromise = req;
    return req;
  }

  function mergeNoteIntoState(id: string, note: Note | null): void {
    if (note === null) {
      state.notes = state.notes.filter((n) => n.id !== id);
      fullNotes.delete(id);
      noteRelations.delete(id);
      eventDetectCache.delete(id);
      if (highlightedLine?.noteId === id || pendingScrollLine?.noteId === id) {
        clearLineHighlight();
      }
      return;
    }
    if (
      (highlightedLine?.noteId === note.id &&
        !note.lines.some((l) => l.id === highlightedLine?.lineId)) ||
      (pendingScrollLine?.noteId === note.id &&
        !note.lines.some((l) => l.id === pendingScrollLine?.lineId))
    ) {
      clearLineHighlight();
    }
    fullNotes.set(note.id, note);
    const summaryNote = toNoteSummary(note);
    const idx = state.notes.findIndex((n) => n.id === note.id);
    if (idx !== -1 && state.notes[idx].start === note.start) {
      state.notes[idx] = summaryNote;
      return;
    }
    if (idx !== -1) state.notes.splice(idx, 1);
    const ins = state.notes.findIndex((n) => n.start < note.start);
    if (ins === -1) state.notes.push(summaryNote);
    else state.notes.splice(ins, 0, summaryNote);
  }

  function patchRelationsForChangedNote(
    changedId: string,
    changedNote: Note | null,
  ): boolean {
    let selectedAffected = false;
    for (const [ownerId, rel] of noteRelations.entries()) {
      let touched = false;
      for (let i = 0; i < rel.linkedNotes.length; i++) {
        if (rel.linkedNotes[i].id !== changedId) continue;
        touched = true;
        if (changedNote && changedNote.deletedAt == null) {
          rel.linkedNotes[i] = {
            id: changedNote.id,
            title: changedNote.title,
            startLocal: changedNote.startLocal ?? "",
            review: changedNote.review,
            origin: changedNote.origin ?? null,
            missing: false,
          };
        } else {
          rel.linkedNotes[i] = {
            id: changedId,
            title: "",
            startLocal: "",
            review: "none",
            origin: null,
            missing: true,
          };
        }
      }
      const nextBacklinks: NoteLinkRef[] = [];
      for (const b of rel.backlinks) {
        if (b.id !== changedId) {
          nextBacklinks.push(b);
          continue;
        }
        touched = true;
        if (changedNote && changedNote.deletedAt == null) {
          nextBacklinks.push({
            id: changedNote.id,
            title: changedNote.title,
            startLocal: changedNote.startLocal ?? "",
            review: changedNote.review,
            origin: changedNote.origin ?? null,
            missing: false,
          });
        }
      }
      rel.backlinks = nextBacklinks;
      if (touched && ownerId === selected) {
        selectedAffected = true;
      }
    }
    return selectedAffected;
  }

  async function loadSelectedNote(
    id: string | null,
    render = true,
  ): Promise<void> {
    let targetId = id;
    while (targetId) {
      if (fullNotes.has(targetId) && noteRelations.has(targetId)) return;
      const token = ++selectionToken;
      const startGen = fullReloadGen;
      noteLoadErrors.delete(targetId);
      let snap: NoteSnapshot | null = null;
      try {
        snap = IS_TAURI
          ? await FlowBridge.noteOrThrow(targetId)
          : await FlowBridge.note(targetId);
      } catch (err) {
        if (
          left ||
          startGen !== fullReloadGen ||
          token !== selectionToken ||
          selected !== targetId
        ) {
          return;
        }
        noteLoadErrors.set(
          targetId,
          userErrorText(err, "Não foi possível carregar esta anotação.", {
            context: "hub.notes.detail",
          }),
        );
        if (render) drawDetail();
        return;
      }
      if (
        left ||
        startGen !== fullReloadGen ||
        token !== selectionToken ||
        selected !== targetId
      ) {
        return;
      }
      if (!snap) return;
      state.recording = snap.recording;
      state.working = snap.working;
      if (snap.note === null) {
        mergeNoteIntoState(targetId, null);
        selected = state.notes[0]?.id ?? null;
        if (render) drawList();
        targetId = selected;
        if (!targetId) {
          if (render) drawDetail();
          return;
        }
        continue;
      }
      mergeNoteIntoState(targetId, snap.note);
      noteRelations.set(snap.note.id, {
        linkedNotes: snap.linkedNotes ?? [],
        backlinks: snap.backlinks ?? [],
      });
      if (render) {
        drawList(false, [targetId]);
        drawDetail();
      }
      return;
    }
  }

  const reloadAll = async () => {
    const gen = ++fullReloadGen;
    selectionToken++;
    let next: NotesList | null = null;
    try {
      next = IS_TAURI
        ? await FlowBridge.notesListOrThrow()
        : await FlowBridge.notesList();
    } catch (err) {
      if (left || gen !== fullReloadGen) return;
      const msg = userErrorText(
        err,
        "Não foi possível atualizar as anotações.",
        { context: "hub.notes.reload" },
      );
      if (!listLoaded) {
        listLoadError = msg;
        drawList();
        drawDetail();
      } else {
        listReloadErrorBanner.show(msg);
      }
      return;
    }
    if (left || gen !== fullReloadGen) return;
    listLoadError = null;
    listLoaded = true;
    listReloadErrorBanner.clear();
    noteLoadErrors.clear();
    fullNotes.clear();
    noteRelations.clear();
    allNotesHydrated = false;
    searchHydratePromise = null;
    if (next) state = normalizeNotesList(next);
    const keepIds = new Set(state.notes.map((n) => n.id));
    for (const cachedId of eventDetectCache.keys()) {
      if (!keepIds.has(cachedId)) eventDetectCache.delete(cachedId);
    }
    const visibleAfterReload = notesForView(state.notes, view);
    if (selected && !state.notes.some((n) => n.id === selected)) {
      selected = visibleAfterReload[0]?.id ?? null;
    } else if (!selected && visibleAfterReload.length > 0) {
      selected = state.recording ?? visibleAfterReload[0]?.id ?? null;
    }
    if (
      (highlightedLine && !keepIds.has(highlightedLine.noteId)) ||
      (pendingScrollLine && !keepIds.has(pendingScrollLine.noteId))
    ) {
      clearLineHighlight();
    }
    if (selected) {
      await loadSelectedNote(selected, false);
      if (left || gen !== fullReloadGen) return;
    }
    if (isSearchActive()) {
      runSearch(true);
    }
    drawList();
    drawDetail();
  };

  const reloadPersonas = async () => {
    const gen = ++personasGen;
    const next = await FlowBridge.personasState();
    if (left || gen !== personasGen) return;
    if (next) personasState = next;
    syncSidebarControls();
    drawDetail();
  };

  const reloadNote = async (id: string) => {
    if (!id) return reloadAll();
    const existing = inFlightNotes.get(id);
    if (existing) {
      existing.pending = true;
      return;
    }
    const entry = { pending: false };
    inFlightNotes.set(id, entry);
    try {
      while (true) {
        entry.pending = false;
        const startGen = fullReloadGen;
        const snap = await FlowBridge.note(id);
        if (left || startGen !== fullReloadGen) return;
        if (!snap) {
          const prevSel = selected;
          if (selected && !state.notes.some((n) => n.id === selected)) {
            selected = state.notes[0]?.id ?? null;
          }
          drawList();
          if (selected !== prevSel) {
            clearLineHighlight();
            drawDetail();
            if (selected && !fullNotes.has(selected)) {
              void loadSelectedNote(selected);
            }
          }
        } else {
          const wasSelected = selected === id;
          state.recording = snap.recording;
          state.working = snap.working;
          mergeNoteIntoState(id, snap.note);
          if (snap.note !== null) {
            noteRelations.set(snap.note.id, {
              linkedNotes: snap.linkedNotes ?? [],
              backlinks: snap.backlinks ?? [],
            });
          }
          const selectedRelationsChanged =
            selected !== id
              ? patchRelationsForChangedNote(id, snap.note)
              : false;
          let selectedChanged = false;
          const visibleNow = notesForView(state.notes, view);
          if (snap.note === null && wasSelected) {
            selected = visibleNow[0]?.id ?? null;
            selectedChanged = true;
          } else if (
            snap.note !== null &&
            wasSelected &&
            ((view !== "trash" && snap.note.deletedAt != null) ||
              (view === "trash" && snap.note.deletedAt == null))
          ) {
            selected = visibleNow[0]?.id ?? null;
            selectedChanged = true;
          } else if (
            snap.note !== null &&
            selected === null &&
            (view === "trash") === (snap.note.deletedAt != null)
          ) {
            selected = snap.note.id;
            selectedChanged = true;
          }
          drawList(false, [id]);
          if (isSearchActive()) {
            runSearch(true);
          }
          if (
            !showPersonas &&
            (selected === id ||
              (wasSelected && snap.note === null) ||
              selectedChanged ||
              selectedRelationsChanged)
          ) {
            const activeNote = selected
              ? (fullNotes.get(selected) ?? null)
              : null;
            if (!(activeNote && patchLiveTranscript(activeNote))) {
              drawDetail();
              if (
                selected &&
                !(fullNotes.has(selected) && noteRelations.has(selected))
              ) {
                void loadSelectedNote(selected);
              }
            }
          }
        }
        if (!entry.pending || left) break;
      }
    } finally {
      if (inFlightNotes.get(id) === entry) inFlightNotes.delete(id);
    }
  };

  async function saveQuickIdea() {
    if (savingText) return;
    const text = (quickText.value ?? "").trim();
    if (!text) {
      quickError = "Escreva uma ideia antes de salvar.";
      drawList();
      return;
    }
    savingText = true;
    quickError = "";
    syncSidebarControls();
    try {
      const created = await FlowBridge.createTextNote(
        (quickTitle.value ?? "").trim() || null,
        text,
      );
      quickTitle.value = "";
      quickText.value = "";
      hubDrafts.clear(NOTES_QUICK_DRAFT_KEY);
      draftRestored = false;
      syncDraftStrip();
      if (created?.id) selected = created.id;
      showPersonas = false;
      await reloadNote(created?.id ?? "");
    } catch (err) {
      quickError = userErrorText(
        err,
        "Não foi possível salvar a anotação rápida.",
        {
          context: "hub.notes.quickIdea",
        },
      );
      drawList();
    } finally {
      savingText = false;
      syncSidebarControls();
    }
  }

  const quickTextField = h("div", { class: "notes-wikilink-field" }, quickText);
  const quickWikilinkAc = attachWikilinkAutocomplete({
    textarea: quickText,
    host: quickTextField,
    onValueChange: () => {
      onQuickInput();
    },
  });

  quickText.addEventListener("keydown", (e) => {
    if (quickWikilinkAc.handleKeydown(e)) return;
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void saveQuickIdea();
    }
  });

  function startCapture(mode: CaptureMode) {
    startError = "";
    FlowBridge.startNote(mode).then(
      (id) => {
        selected = id;
        showPersonas = false;
        resetInlineEditors();
        void reloadNote(id);
      },
      (err) => {
        startError = userErrorText(
          err,
          "Não foi possível iniciar a gravação da nota.",
          {
            context: "hub.notes.startCapture",
          },
        );
        drawList();
      },
    );
  }

  function captureControls(): HTMLElement {
    if (state.recording) {
      const rec = state.notes.find((n) => n.id === state.recording);
      const isMeeting = rec?.origin === "meeting";
      const b = button(
        `■  ${t("Stop")} · ${clock((Date.now() - (rec?.start ?? Date.now())) / 1000)}`,
        () => void FlowBridge.stopNote(),
        "danger",
      );
      b.classList.add("notes-rail-primary");
      b.dataset.ticking = "1";
      b.title = isMeeting
        ? "Gravando reunião (microfone e áudio do sistema)"
        : "Ditando ideia (apenas microfone)";
      return h("div", { class: "notes-capture-group" }, b);
    }
    const meetingBtn = h(
      "button",
      {
        type: "button",
        class: "hub-btn primary notes-rail-primary notes-capture-meeting",
        onclick: () => startCapture("meeting"),
      },
      h("span", { class: "hub-rec on-accent" }),
      h(
        "span",
        { class: "notes-capture-copy" },
        h("span", { class: "notes-capture-title", text: "Gravar reunião" }),
        h("span", {
          class: "notes-capture-sub",
          text: "Microfone + áudio do sistema",
        }),
      ),
    );
    const ideaBtn = button("Ditar ideia", () => startCapture("idea"), "", true);
    ideaBtn.classList.add("notes-rail-secondary");
    ideaBtn.title = "Apenas microfone";
    return h("div", { class: "notes-capture-group" }, meetingBtn, ideaBtn);
  }

  let importing = false;
  let importSummary: NotesImportSummary | null = null;
  let importError = "";
  let dropActive = false;

  function setDropActive(next: boolean) {
    if (dropActive === next) return;
    dropActive = next;
    listEl.classList.toggle("notes-drop-active", dropActive);
  }

  function openImportedNote(noteId: string) {
    if (!noteId) return;
    selected = noteId;
    showPersonas = false;
    if (view !== "all") view = "all";
    replyToId = null;
    commentError = "";
    resetInlineEditors();
    persistState();
    drawList();
    if (fullNotes.has(noteId) && noteRelations.has(noteId)) {
      selectionToken++;
      drawDetail();
    } else {
      drawDetail();
      void loadSelectedNote(noteId);
    }
  }

  async function runImportNotes(paths?: string[] | null) {
    if (importing || left) return;
    importing = true;
    importError = "";
    syncSidebarControls();
    try {
      const result = await FlowBridge.importNotes(paths ?? null);
      if (left || !result) return;
      importSummary = result;
      if (result.imported.length > 0) {
        const firstId = result.imported[0].id;
        if (view !== "all") view = "all";
        showPersonas = false;
        selected = firstId;
        persistState();
        await reloadAll();
        if (left) return;
        selected = firstId;
        if (!fullNotes.has(firstId)) {
          await loadSelectedNote(firstId, false);
          if (left) return;
        }
        drawList();
        drawDetail();
      } else {
        drawDetail();
      }
    } catch (error) {
      if (left) return;
      importError = userErrorText(
        error,
        "Não foi possível importar os arquivos Markdown.",
        { context: "hub.notes.import" },
      );
      drawDetail();
    } finally {
      importing = false;
      if (!left) syncSidebarControls();
    }
  }

  // Static sidebar controls stay mounted across updates so inputs keep focus and cursor state.
  let currentRecordBtn = captureControls();
  let renderedRecordState: string | null = state.recording;
  const importMdBtn = button(
    "Importar Markdown",
    () => void runImportNotes(null),
    "",
    true,
  );
  importMdBtn.classList.add("notes-import-btn");
  const personasBtn = button(
    "",
    () => {
      showPersonas = !showPersonas;
      drawList();
      drawDetail();
    },
    "",
    true,
  );
  personasBtn.classList.add("notes-personas-nav");
  const actionsRow = h(
    "div",
    { class: "notes-rail-actions" },
    currentRecordBtn,
    importMdBtn,
    personasBtn,
  );

  const saveBtn = button(
    "Salvar ideia em texto",
    () => void saveQuickIdea(),
    "",
    true,
  );
  saveBtn.classList.add("notes-save-btn");
  let quickErrorEl: HTMLElement | null = null;
  draftStripEl = createDraftRecoveryStrip(
    "Rascunho restaurado",
    "Descartar",
    () => {
      quickTitle.value = "";
      quickText.value = "";
      quickError = "";
      draftRestored = false;
      hubDrafts.clear(NOTES_QUICK_DRAFT_KEY);
      syncDraftStrip();
      syncSidebarControls();
      quickText.focus();
    },
  );
  syncDraftStrip();
  const composerEl = h(
    "div",
    { class: "notes-composer" },
    h(
      "div",
      { class: "notes-composer-head" },
      h("div", { class: "hub-group", text: "Nova nota rápida" }),
      h("span", { class: "notes-kbd-hint", text: "Ctrl+Enter" }),
    ),
    draftStripEl,
    quickTitle,
    quickTextField,
    saveBtn,
  );

  const viewOptions: NotesView[] = ["review", "all", "archived", "trash"];
  const initialTrashCount = trashCount(state.notes);
  const viewSeg = segmented<NotesView>(
    [
      ["review", `Revisar (${reviewCount(state.notes)})`],
      ["all", "Todas"],
      ["archived", "Arquivadas"],
      [
        "trash",
        initialTrashCount > 0 ? `Lixeira (${initialTrashCount})` : "Lixeira",
      ],
    ],
    view,
    (v) => {
      view = v;
      trashEmptyConfirm.close(false);
      persistState();
      if (isSearchActive()) runSearch(true);
      const visible = notesForView(state.notes, view);
      if (!selected || !visible.some((n) => n.id === selected)) {
        selected = visible[0]?.id ?? null;
        if (
          selected &&
          !(fullNotes.has(selected) && noteRelations.has(selected))
        ) {
          void loadSelectedNote(selected);
        }
      }
      drawList();
      drawDetail();
    },
  );
  const viewButtons = Array.from(viewSeg.children) as HTMLButtonElement[];
  const viewSwitchEl = h(
    "div",
    {
      class: "notes-view-switch",
      role: "group",
      "aria-label": "Filtro de notas",
    },
    viewSeg,
  );
  const searchWrapEl = h(
    "div",
    { class: "notes-search-wrap" },
    icon("search"),
    search,
  );
  const clearFiltersBtn = button(
    t("Clear"),
    () => clearAllFilters(true, false),
    "",
    true,
  );
  clearFiltersBtn.classList.add("notes-filter-clear");
  clearFiltersBtn.setAttribute("aria-label", t("Clear filters"));
  clearFiltersBtn.hidden = !isSearchActive();
  if (!isSearchActive()) clearFiltersBtn.setAttribute("hidden", "");
  const filterRowEl = h(
    "div",
    {
      class: isSearchActive()
        ? "notes-filter-row has-clear"
        : "notes-filter-row",
      role: "group",
      "aria-label": "Filtros de origem e data",
    },
    originSelect,
    dateInput,
    clearFiltersBtn,
  );
  const trashCountLabel = h("span", { class: "notes-trash-count" });
  const trashEmptyConfirmSlot = h("div", { class: "hub-confirm-slot" });
  const emptyTrashBtn = button(
    "Esvaziar lixeira",
    () => {
      trashEmptyConfirm.open({
        message:
          "Excluir permanentemente todas as notas da Lixeira? Esta ação não pode ser desfeita.",
        confirmLabel: "Esvaziar lixeira",
        trigger: emptyTrashBtn,
        host: trashEmptyConfirmSlot,
        onConfirm: () => {
          void reportActionError(
            FlowBridge.emptyNoteTrash().then(() => {
              if (left) return;
              const shouldRestore = shouldRestoreTrashFocus(trashUtilityEl);
              state.notes = state.notes.filter((n) => n.deletedAt == null);
              for (const [id, cached] of fullNotes.entries()) {
                if (cached.deletedAt != null) fullNotes.delete(id);
              }
              if (noteUndo) noteUndo = null;
              if (view === "trash") selected = null;
              drawList();
              drawDetail();
              restoreFocusAfterTrashAction(shouldRestore);
              announce("Lixeira esvaziada.", { politeness: "polite" });
            }),
          );
        },
      });
    },
    "danger",
    true,
  );
  emptyTrashBtn.classList.add("notes-empty-trash-btn");
  const trashUtilityEl = h(
    "div",
    { class: "notes-trash-utility" },
    h("div", { class: "notes-trash-bar" }, trashCountLabel, emptyTrashBtn),
    trashEmptyConfirmSlot,
  );
  let trashUtilityMounted = false;
  let filterControlsMounted = false;
  let startErrorEl: HTMLElement | null = null;
  const listReloadErrorBanner = liveBannerSlot({
    class: "hub-note ac-error",
    hideWhenEmpty: true,
    politeness: "assertive",
  });
  const itemsWrap = scrollableRegion(
    h("div", { class: "notes-items" }),
    tl("Notes"),
  );
  const olderSyncWrap = h("div", {
    class: "notes-older-sync",
    hidden: true,
  });
  const olderSyncConfirmSlot = h("div", { class: "hub-confirm-slot" });
  const olderSyncFeedbackEl = h("div", {
    class: "hub-hint",
    hidden: true,
  });
  const olderSyncErrorBanner = liveBannerSlot({
    class: "hub-warn",
    politeness: "assertive",
    hideWhenEmpty: true,
  });
  const olderSyncBtn = button(
    "",
    () => {
      if (!olderSyncStatus || olderSyncStatus.olderCount <= 0 || olderSyncBusy)
        return;
      const count = olderSyncStatus.olderCount;
      olderSyncFeedback = "";
      olderSyncError = "";
      olderNotesConfirm.open({
        trigger: olderSyncBtn,
        message:
          count === 1
            ? "Enviar 1 nota anterior ao celular?"
            : `Enviar ${count} notas anteriores ao celular?`,
        confirmLabel: "Enviar",
        cancelLabel: "Cancelar",
        host: olderSyncConfirmSlot,
        onConfirm: async () => {
          olderSyncBusy = true;
          syncOlderSyncControls();
          try {
            const sent = await FlowBridge.enqueueOlderNotes();
            olderSyncFeedback =
              sent === 1
                ? "1 nota anterior colocada na fila de envio."
                : `${sent} notas anteriores colocadas na fila de envio.`;
            olderSyncError = "";
          } catch (err) {
            olderSyncError = userErrorText(
              err,
              "Não foi possível enviar as notas anteriores.",
              { context: "hub.notes.olderSync" },
            );
          } finally {
            olderSyncBusy = false;
            await refreshOlderSyncStatus();
          }
        },
      });
    },
    "",
    true,
  );
  olderSyncBtn.setAttribute("data-testid", "notes-send-older");
  olderSyncWrap.append(
    olderSyncBtn,
    olderSyncConfirmSlot,
    olderSyncFeedbackEl,
    olderSyncErrorBanner.el,
  );

  function syncOlderSyncControls() {
    const show = Boolean(
      olderSyncStatus?.peerSupportsNote &&
        (olderSyncStatus.olderCount > 0 || olderSyncFeedback || olderSyncError),
    );
    olderSyncWrap.hidden = !show;
    if (!show) {
      olderNotesConfirm.close(false);
      olderSyncErrorBanner.clear();
      return;
    }
    const count = olderSyncStatus?.olderCount ?? 0;
    olderSyncBtn.hidden = count <= 0;
    olderSyncBtn.disabled = olderSyncBusy || count <= 0;
    olderSyncBtn.textContent = olderSyncBusy
      ? "Enviando…"
      : `Enviar notas anteriores ao celular (${count})`;
    olderSyncFeedbackEl.hidden = !olderSyncFeedback;
    olderSyncFeedbackEl.textContent = olderSyncFeedback;
    if (olderSyncError) olderSyncErrorBanner.show(olderSyncError);
    else olderSyncErrorBanner.clear();
  }

  async function refreshOlderSyncStatus() {
    if (!IS_TAURI) return;
    try {
      const next = await FlowBridge.notesOlderSyncStatus();
      if (left) return;
      olderSyncStatus = next;
      syncOlderSyncControls();
    } catch {
      if (left) return;
      olderSyncStatus = null;
      syncOlderSyncControls();
    }
  }

  const dropHintEl = h(
    "div",
    { class: "notes-drop-hint" },
    h("span", {
      class: "notes-drop-hint-text",
      text: "Solte arquivos .md ou .txt aqui para importar",
    }),
  );
  const railFootEl = h("div", {
    class: "notes-rail-foot",
    text: "Tudo fica salvo localmente. Reuniões gravam microfone e áudio do sistema; ideias usam só o microfone.",
  });
  listEl.append(
    actionsRow,
    composerEl,
    listReloadErrorBanner.el,
    itemsWrap,
    olderSyncWrap,
    dropHintEl,
    railFootEl,
  );

  function syncSidebarControls() {
    if (state.recording !== renderedRecordState) {
      const next = captureControls();
      currentRecordBtn.replaceWith(next);
      currentRecordBtn = next;
      renderedRecordState = state.recording;
    }

    importMdBtn.disabled = importing;
    importMdBtn.textContent = importing ? "Importando…" : "Importar Markdown";

    const activePersonasCount = personasState.personas.filter(
      (p) => p.enabled,
    ).length;
    personasBtn.textContent = showPersonas
      ? "← Voltar às notas"
      : `Personas (${activePersonasCount} ativa${activePersonasCount === 1 ? "" : "s"})`;
    personasBtn.classList.toggle("on", showPersonas);
    personasBtn.setAttribute("aria-pressed", String(showPersonas));

    saveBtn.textContent = savingText ? "Salvando…" : "Salvar ideia em texto";

    if (quickError) {
      if (!quickErrorEl) {
        quickErrorEl = alertBanner({
          class: "hub-warn",
          text: quickError,
          dedupeKey: "notes:quick-error",
        });
        composerEl.insertBefore(quickErrorEl, saveBtn);
      } else if (quickErrorEl.textContent !== quickError) {
        quickErrorEl.textContent = quickError;
        announce(quickError, { politeness: "assertive" });
      }
    } else if (quickErrorEl) {
      quickErrorEl.remove();
      quickErrorEl = null;
    }

    const wantFilters = state.notes.length > 0 || isSearchActive();
    const activeSearch = isSearchActive();
    clearFiltersBtn.hidden = !activeSearch;
    if (activeSearch) clearFiltersBtn.removeAttribute("hidden");
    else clearFiltersBtn.setAttribute("hidden", "");
    filterRowEl.classList.toggle("has-clear", activeSearch);
    if (wantFilters && !filterControlsMounted) {
      const anchorNode = startErrorEl ?? itemsWrap;
      listEl.insertBefore(viewSwitchEl, anchorNode);
      listEl.insertBefore(searchWrapEl, anchorNode);
      listEl.insertBefore(filterRowEl, anchorNode);
      filterControlsMounted = true;
    } else if (!wantFilters && filterControlsMounted) {
      viewSwitchEl.remove();
      searchWrapEl.remove();
      filterRowEl.remove();
      filterControlsMounted = false;
    }

    if (wantFilters) {
      const reviewLabel = `Revisar (${reviewCount(state.notes)})`;
      if (viewButtons[0] && viewButtons[0].textContent !== reviewLabel) {
        viewButtons[0].textContent = reviewLabel;
      }
      const tc = trashCount(state.notes);
      const trashLabel = tc > 0 ? `Lixeira (${tc})` : "Lixeira";
      if (viewButtons[3] && viewButtons[3].textContent !== trashLabel) {
        viewButtons[3].textContent = trashLabel;
      }
      viewOptions.forEach((opt, i) => {
        const b = viewButtons[i];
        if (!b) return;
        const active = opt === view;
        b.classList.toggle("on", active);
        b.setAttribute("aria-pressed", String(active));
      });
    }

    const tc = trashCount(state.notes);
    const wantTrashUtility = view === "trash" && tc > 0;
    if (wantTrashUtility) {
      trashCountLabel.textContent =
        tc === 1 ? "1 nota na lixeira" : `${tc} notas na lixeira`;
      if (!trashUtilityMounted) {
        listEl.insertBefore(trashUtilityEl, startErrorEl ?? itemsWrap);
        trashUtilityMounted = true;
      }
    } else if (trashUtilityMounted) {
      trashEmptyConfirm.close(false);
      trashUtilityEl.remove();
      trashUtilityMounted = false;
    }

    if (startError) {
      if (!startErrorEl) {
        startErrorEl = alertBanner({
          class: "hub-warn",
          text: startError,
          dedupeKey: "notes:start-error",
        });
        listEl.insertBefore(startErrorEl, itemsWrap);
      } else if (startErrorEl.textContent !== startError) {
        startErrorEl.textContent = startError;
        announce(startError, { politeness: "assertive" });
      }
    } else if (startErrorEl) {
      startErrorEl.remove();
      startErrorEl = null;
    }
  }

  let renderedItemIds: string[] = [];
  let renderedItemDays: string[] = [];
  const renderedItemNodes = new Map<string, HTMLButtonElement>();
  let renderedSelectedId: string | null = null;
  let renderedWorking = new Set<string>(state.working);
  let renderedRecordingForItems: string | null = state.recording;

  function noteItemMeta(n: NoteSummary): string {
    if (n.deletedAt != null) {
      return formatDeletedMeta(n.deletedAt, n.origin);
    }
    const commentCount = n.commentCount ?? 0;
    const meta =
      n.status === "recording"
        ? t("Recording…")
        : state.working.includes(n.id) || n.status === "processing"
          ? t("writing…")
          : n.status === "failed"
            ? t("failed")
            : `${new Date(n.start).toLocaleTimeString(lang(), { hour: "2-digit", minute: "2-digit" })} · ${commentCount} coment.`;
    const reviewText =
      n.review === "pending"
        ? "Para revisar · "
        : n.review === "archived"
          ? "Arquivada · "
          : "";
    return reviewText + meta;
  }

  function renderTagChips(
    tags: readonly string[] | undefined,
  ): HTMLElement | null {
    const clean = (tags ?? []).filter((tag) => tag.trim().length > 0);
    if (clean.length === 0) return null;
    return h(
      "span",
      { class: "notes-tags" },
      ...clean.map((tag, idx) =>
        h("span", {
          class: idx === 0 ? "notes-tag-chip accent" : "notes-tag-chip",
          text: tag,
        }),
      ),
    );
  }

  function updateNoteItem(item: HTMLButtonElement, n: NoteSummary): void {
    const isCurrent = n.id === selected && !showPersonas;
    item.className = isCurrent ? "hub-note-item on" : "hub-note-item";
    if (isCurrent) item.setAttribute("aria-current", "true");
    else item.removeAttribute("aria-current");
    const labelEl = item.querySelector(".t-label");
    if (labelEl && labelEl.textContent !== n.title)
      labelEl.textContent = n.title;
    const metaEl = item.querySelector(".m");
    if (metaEl) {
      const metaText = noteItemMeta(n);
      if (n.status === "recording") {
        metaEl.replaceChildren(
          h("span", { class: "hub-rec inline" }),
          metaText,
        );
      } else {
        metaEl.textContent = metaText;
      }
    }
    const existingTags = item.querySelector(".notes-tags");
    const nextTags = renderTagChips(n.tags);
    if (existingTags && nextTags) {
      existingTags.replaceWith(nextTags);
    } else if (existingTags && !nextTags) {
      existingTags.remove();
    } else if (!existingTags && nextTags) {
      item.append(nextTags);
    }
  }

  function createNoteItem(n: NoteSummary): HTMLButtonElement {
    const noteId = n.id;
    const item = h(
      "button",
      {
        type: "button",
        class: "hub-note-item",
        "data-note-id": noteId,
        onclick: () => {
          selected = noteId;
          showPersonas = false;
          replyToId = null;
          commentError = "";
          resetInlineEditors();
          drawList();
          if (fullNotes.has(noteId) && noteRelations.has(noteId)) {
            selectionToken++;
            drawDetail();
          } else {
            drawDetail();
            void loadSelectedNote(noteId);
          }
        },
      },
      h("span", { class: "t" }, h("span", { class: "t-label", text: n.title })),
      h("span", { class: "m" }),
    ) as HTMLButtonElement;
    updateNoteItem(item, n);
    return item;
  }

  function formatSearchHitDateTime(hit: { start: number }): string {
    const dt = new Date(hit.start);
    if (Number.isNaN(dt.getTime())) return "";
    const now = new Date();
    const locale = lang();
    const timeText = dt.toLocaleTimeString(locale, {
      hour: "2-digit",
      minute: "2-digit",
    });
    const isToday =
      dt.getFullYear() === now.getFullYear() &&
      dt.getMonth() === now.getMonth() &&
      dt.getDate() === now.getDate();
    if (isToday) {
      const todayLabel = locale?.toLowerCase().startsWith("pt")
        ? "Hoje"
        : t("Today");
      return `${todayLabel} · ${timeText}`;
    }
    const sameYear = dt.getFullYear() === now.getFullYear();
    const dateText = dt
      .toLocaleDateString(
        locale,
        sameYear
          ? { day: "numeric", month: "short" }
          : { day: "numeric", month: "short", year: "numeric" },
      )
      .replace(/\bde\s+/gi, "")
      .replace(/\.$/, "")
      .replace(/\.\s+/g, " ")
      .trim();
    return `${dateText} · ${timeText}`;
  }

  function createSearchHitItem(
    hit: NoteSearchHit,
    stale = false,
  ): HTMLButtonElement {
    const isCurrent = hit.id === selected && !showPersonas;
    const reviewPrefix =
      hit.review === "pending"
        ? "Para revisar · "
        : hit.review === "archived"
          ? "Arquivada · "
          : "";
    const dateTimeText = formatSearchHitDateTime(hit);
    const metaText = dateTimeText
      ? `${reviewPrefix}${originLabel(hit.origin)} · ${dateTimeText}`
      : `${reviewPrefix}${originLabel(hit.origin)}`;
    const classes = ["hub-note-item", "notes-search-hit"];
    if (isCurrent) classes.push("on");
    if (stale) classes.push("is-stale");
    const attrs: Parameters<typeof h>[1] = {
      type: "button",
      class: classes.join(" "),
      "data-note-id": hit.id,
      onclick: () => {
        selected = hit.id;
        showPersonas = false;
        replyToId = null;
        commentError = "";
        resetInlineEditors(true);
        if (hit.lineId) {
          tab = "transcript";
          highlightedLine = { noteId: hit.id, lineId: hit.lineId };
          pendingScrollLine = { noteId: hit.id, lineId: hit.lineId };
        } else {
          tab = "summary";
          clearLineHighlight();
        }
        persistState();
        drawList();
        if (fullNotes.has(hit.id) && noteRelations.has(hit.id)) {
          selectionToken++;
          drawDetail();
          scrollToHighlightedLine();
        } else {
          drawDetail();
          void loadSelectedNote(hit.id).then(() => {
            if (!left && selected === hit.id && tab === "transcript") {
              scrollToHighlightedLine();
            }
          });
        }
      },
    };
    if (isCurrent) attrs["aria-current"] = "true";
    if (hit.lineId) attrs["data-line-id"] = hit.lineId;
    const children: (HTMLElement | null)[] = [
      h(
        "span",
        { class: "t" },
        h("span", { class: "t-label", text: hit.title }),
      ),
      h("span", { class: "m", text: metaText }),
    ];
    if (hit.snippet) {
      children.push(renderHighlightedSnippet(hit.snippet, hit.highlights));
    }
    return h("button", attrs, ...children) as HTMLButtonElement;
  }

  function drawList(typing = false, changedIds?: Iterable<string>) {
    syncSidebarControls();
    if (typing) search.focus();

    if (isSearchActive() && searchState !== "fallback") {
      const isSearching =
        searchState === "pending" || searchState === "loading";
      if (isSearching) {
        itemsWrap.setAttribute("aria-busy", "true");
      } else {
        itemsWrap.removeAttribute("aria-busy");
      }
      const hits = searchHits;
      redrawPreservingFocus(itemsWrap, () => renderSearchHits(hits));
      renderedItemNodes.clear();
      renderedItemIds = [];
      renderedItemDays = [];
      renderedSelectedId = showPersonas ? null : selected;
      renderedWorking = new Set(state.working);
      renderedRecordingForItems = state.recording;
      if (searchState === "ready") {
        const sig = `hits:${view}:${originFilter}:${dateFilter.trim()}:${query.trim()}:${hits.length}`;
        announceSearchStatus(formatSearchResultCount(hits.length), sig);
      }
      return;
    }

    itemsWrap.removeAttribute("aria-busy");

    if (!isSearchActive()) {
      lastAnnouncedSearchStatus = null;
    }

    if (searchState === "fallback" && query.trim() && !allNotesHydrated) {
      void hydrateAllNotesForSearch();
    }
    const inView =
      state.notes.length > 0 ? notesForView(state.notes, view) : [];
    const filtered = inView.filter(
      (x) =>
        matchesOriginFilter(x.origin, originFilter) &&
        matchesDateFilter(x, dateFilter) &&
        noteSummaryMatches(x, query),
    );
    if (
      isSearchActive() &&
      searchState === "fallback" &&
      (listLoaded || !listLoadError)
    ) {
      const sig = `fallback:${view}:${originFilter}:${dateFilter.trim()}:${query.trim()}:${filtered.length}`;
      announceSearchStatus(formatSearchResultCount(filtered.length), sig);
    }
    const nextIds = filtered.map((n) => n.id);
    const nextDays = filtered.map((n) => new Date(n.start).toDateString());
    const nextSelectedId = showPersonas ? null : selected;

    const sameStructure =
      !(isSearchActive() && (searchError || searchState === "fallback")) &&
      nextIds.length > 0 &&
      nextIds.length === renderedItemIds.length &&
      nextIds.every(
        (id, i) =>
          id === renderedItemIds[i] && nextDays[i] === renderedItemDays[i],
      );

    if (sameStructure) {
      const toPatch = new Set<string>();
      if (changedIds) {
        for (const id of changedIds) toPatch.add(id);
        if (renderedSelectedId !== nextSelectedId) {
          if (renderedSelectedId) toPatch.add(renderedSelectedId);
          if (nextSelectedId) toPatch.add(nextSelectedId);
        }
        const nextWorking = new Set(state.working);
        for (const id of renderedWorking)
          if (!nextWorking.has(id)) toPatch.add(id);
        for (const id of nextWorking)
          if (!renderedWorking.has(id)) toPatch.add(id);
        if (renderedRecordingForItems !== state.recording) {
          if (renderedRecordingForItems) toPatch.add(renderedRecordingForItems);
          if (state.recording) toPatch.add(state.recording);
        }
      } else {
        for (const id of nextIds) toPatch.add(id);
      }

      if (toPatch.size > 0) {
        const byId = new Map(filtered.map((n) => [n.id, n]));
        for (const id of toPatch) {
          const node = renderedItemNodes.get(id);
          const note = byId.get(id);
          if (node && note) updateNoteItem(node, note);
        }
      }
      renderedSelectedId = nextSelectedId;
      renderedWorking = new Set(state.working);
      renderedRecordingForItems = state.recording;
      return;
    }

    redrawPreservingFocus(itemsWrap, () =>
      renderListItems(filtered, nextIds, nextDays),
    );

    renderedSelectedId = nextSelectedId;
    renderedWorking = new Set(state.working);
    renderedRecordingForItems = state.recording;
  }

  function searchStatusText(hits: NoteSearchHit[]): string {
    if (searchState === "pending" || searchState === "loading") {
      return "Buscando…";
    }
    if (hits.length >= SEARCH_LIMIT) {
      return `Mostrando ${hits.length} resultados. Refine a busca para ver mais.`;
    }
    if (hits.length === 1) return "1 resultado";
    return `${hits.length} resultados`;
  }

  function renderSearchHits(hits: NoteSearchHit[]) {
    const isSearching = searchState === "pending" || searchState === "loading";
    const isAtLimit = !isSearching && hits.length >= SEARCH_LIMIT;
    const statusClasses = ["notes-search-status"];
    if (isSearching) statusClasses.push("is-loading");
    if (isAtLimit) statusClasses.push("notes-search-limit-note");
    const statusAttrs: Parameters<typeof statusBanner>[0] = {
      class: statusClasses.join(" "),
      "data-search-state": searchState,
      text: searchStatusText(hits),
      silent: true,
    };
    if (isSearching) statusAttrs["aria-busy"] = "true";
    itemsWrap.append(statusBanner(statusAttrs));

    if (!isSearching && hits.length === 0) {
      const emptyCard = emptyState(
        "Nenhuma anotação encontrada",
        "Nenhuma anotação corresponde à busca ou aos filtros selecionados.",
        [
          button(
            "Limpar filtros",
            () => clearAllFilters(true, false),
            "primary",
            true,
          ),
        ],
      );
      emptyCard.classList.add("hub-state-compact");
      itemsWrap.append(emptyCard);
      return;
    }

    if (hits.length === 0) return;

    const resultsAttrs: Parameters<typeof h>[1] = {
      class: isSearching
        ? "notes-search-results is-updating"
        : "notes-search-results",
    };
    if (isSearching) resultsAttrs["aria-busy"] = "true";
    const resultsWrap = h("div", resultsAttrs);
    for (const hit of hits) {
      resultsWrap.append(createSearchHitItem(hit, isSearching));
    }
    itemsWrap.append(resultsWrap);
  }

  function renderListItems(
    filtered: typeof state.notes,
    nextIds: string[],
    nextDays: string[],
  ) {
    renderedItemNodes.clear();
    renderedItemIds = [];
    renderedItemDays = [];

    if (isSearchActive() && searchError) {
      itemsWrap.append(
        h(
          "div",
          { class: "hub-warn notes-search-error" },
          h("span", { text: searchError }),
          button(
            "Tentar novamente",
            () => {
              runSearch(true);
              drawList();
            },
            "",
            true,
          ),
        ),
      );
    }

    if (!listLoaded && listLoadError) {
      itemsWrap.append(
        h("p", {
          class: "hub-note notes-list-status",
          text: "Lista indisponível.",
        }),
        button("Tentar novamente", () => void reloadAll(), "", true),
      );
    } else if (
      state.notes.length === 0 &&
      !isSearchActive() &&
      view !== "trash"
    ) {
      itemsWrap.append(
        h("p", {
          class: "hub-note notes-list-status",
          text: "Nenhuma nota salva ainda. Use os botões acima para começar.",
        }),
      );
    } else if (filtered.length === 0) {
      let emptyCard: HTMLElement;
      if (isSearchActive() && searchError) {
        emptyCard = emptyState(
          "Nenhum resultado local encontrado",
          "A busca completa falhou, então este resultado pode estar incompleto.",
          [
            button(
              "Limpar filtros",
              () => clearAllFilters(true, false),
              "primary",
              true,
            ),
          ],
        );
      } else if (isSearchActive()) {
        emptyCard = emptyState(
          "Nenhuma anotação encontrada",
          "Nenhuma anotação corresponde à busca ou aos filtros selecionados.",
          [
            button(
              "Limpar filtros",
              () => clearAllFilters(true, false),
              "primary",
              true,
            ),
          ],
        );
      } else if (view === "review") {
        emptyCard = emptyState(
          "Nada para revisar",
          "Novas capturas rápidas aparecem aqui; notas antigas ficam em Todas.",
          [
            button(
              "Ver todas as notas",
              () => {
                view = "all";
                drawList(true);
                drawDetail();
              },
              "primary",
              true,
            ),
          ],
        );
      } else if (view === "archived") {
        emptyCard = emptyState(
          "Nenhuma nota arquivada",
          "Notas que você arquivar aparecerão aqui.",
          [
            button(
              "Ver todas as notas",
              () => {
                view = "all";
                drawList(true);
                drawDetail();
              },
              "primary",
              true,
            ),
          ],
        );
      } else if (view === "trash") {
        emptyCard = emptyState(
          "Lixeira vazia",
          "Notas excluídas ficam aqui por 30 dias antes de serem removidas permanentemente.",
          [
            button(
              "Ver todas as notas",
              () => {
                view = "all";
                const visible = notesForView(state.notes, view);
                selected = visible[0]?.id ?? null;
                drawList(true);
                drawDetail();
              },
              "primary",
              true,
            ),
          ],
        );
      } else {
        emptyCard = emptyState(
          "Nenhuma anotação",
          "Crie uma nota em texto, importe arquivos Markdown ou comece uma gravação.",
          [
            button(
              "Nova nota em texto",
              () => quickText.focus?.(),
              "primary",
              true,
            ),
            button(
              "Importar Markdown",
              () => void runImportNotes(null),
              "",
              true,
            ),
          ],
        );
      }
      emptyCard.classList.add("hub-state-compact");
      itemsWrap.append(emptyCard);
    } else {
      let day = "";
      for (const n of filtered) {
        const d = new Date(n.start).toDateString();
        if (d !== day) {
          day = d;
          const isToday = d === new Date().toDateString();
          itemsWrap.append(
            h("div", {
              class: "hub-group notes-day-label",
              text: isToday
                ? t("Today")
                : new Date(n.start).toLocaleDateString(lang(), {
                    day: "numeric",
                    month: "long",
                  }),
            }),
          );
        }
        const item = createNoteItem(n);
        renderedItemNodes.set(n.id, item);
        itemsWrap.append(item);
      }
      renderedItemIds = nextIds;
      renderedItemDays = nextDays;
    }
  }

  function renderPersonasManagerContent() {
    const settings: CommentSettings = personasState.settings;
    const enableBox = h("input", {
      type: "checkbox",
      class: "notes-checkbox",
    }) as HTMLInputElement;
    enableBox.checked = settings.enableCharacterComment;
    const maxInput = h("input", {
      class: "hub-input notes-max-input",
      type: "number",
      min: "1",
      max: "15",
      value: String(settings.maxCommentCharacters),
      "aria-label": "Máximo de personas por nota",
    }) as HTMLInputElement;

    const updateSettings = async () => {
      personaError = "";
      personaFeedback = "";
      const maxChars = Math.min(15, Math.max(1, Number(maxInput.value) || 15));
      try {
        personasState = await FlowBridge.setCommentSettings(
          enableBox.checked,
          maxChars,
        );
        personaFeedback = "Regras de comentário atualizadas.";
        drawList();
        renderPersonasManager();
      } catch (err) {
        personaError = userErrorText(
          err,
          "Não foi possível salvar as regras de comentário.",
          { context: "hub.notes.commentSettings" },
        );
        renderPersonasManager();
      }
    };
    enableBox.addEventListener("change", () => void updateSettings());
    maxInput.addEventListener("change", () => void updateSettings());

    const jsonBox = h("textarea", {
      class: "hub-input notes-import-textarea",
      rows: "6",
      placeholder: "Cole aqui o texto das personas",
      "aria-label": "Texto das personas",
    }) as HTMLTextAreaElement;
    jsonBox.value = personaDraft;
    jsonBox.addEventListener("input", () => {
      personaDraft = jsonBox.value;
    });

    let advancedDetailsEl: HTMLDetailsElement | null = null;
    const fileInput = h("input", {
      type: "file",
      accept: ".json,.yaml,.yml,application/json,text/yaml",
      multiple: true,
      class: "notes-file-input",
    }) as HTMLInputElement;
    fileInput.addEventListener("change", () => {
      const files = Array.from(fileInput.files ?? []);
      if (files.length === 0) return;
      void Promise.all(
        files.map(async (file) => ({
          name: file.name,
          content: await file.text(),
        })),
      )
        .then((loaded) => {
          personaDraft = formatImportedPersonaFiles(loaded);
          jsonBox.value = personaDraft;
          fileInput.value = "";
          personaAdvancedOpen = true;
          advancedDetailsEl?.setAttribute("open", "");
        })
        .catch((err) => {
          personaError = userErrorText(
            err,
            "Não foi possível ler os arquivos de persona selecionados.",
            { context: "hub.notes.readPersonaFiles" },
          );
          renderPersonasManager();
        });
    });

    async function runPersonaAction(
      kind: "import" | "adb" | "reset",
      task: () => Promise<PersonasState>,
      onSuccess: (next: PersonasState) => string,
    ) {
      if (personaBusy) return;
      personaBusy = kind;
      personaError = "";
      personaFeedback = "";
      renderPersonasManager();
      try {
        personasState = await task();
        personaFeedback = onSuccess(personasState);
        drawList();
      } catch (err) {
        personaError = userErrorText(
          err,
          kind === "adb"
            ? "Não foi possível sincronizar personas pelo celular."
            : kind === "reset"
              ? "Não foi possível restaurar as personas padrão."
              : "Não foi possível importar as personas.",
          { context: `hub.notes.persona.${kind}` },
        );
      } finally {
        personaBusy = "";
        if (!left) renderPersonasManager();
      }
    }

    const importAction = () => {
      const raw = jsonBox.value;
      personaDraft = raw;
      return runPersonaAction(
        "import",
        () => FlowBridge.importPersonas(raw),
        (next) => {
          personaDraft = "";
          return `Personas salvas (${next.personas.length} no total).`;
        },
      );
    };
    const syncAdbAction = () =>
      runPersonaAction(
        "adb",
        () => FlowBridge.syncPersonasAdb(),
        (next) =>
          `Personas sincronizadas do celular (${next.personas.length} no total).`,
      );
    const resetDefaultsAction = () =>
      runPersonaAction(
        "reset",
        () => FlowBridge.resetDefaultPersonas(),
        (next) => `${next.personas.length} personas padrão restauradas.`,
      );

    const busy = personaBusy !== "";
    const importBtn = button(
      personaBusy === "import" ? "Importando…" : "Importar personas",
      () => void importAction(),
      "primary",
      true,
    );
    const importFileBtn = button(
      "Importar arquivo",
      () => fileInput.click(),
      "",
      true,
    );
    const syncAdbBtn = button(
      personaBusy === "adb"
        ? "Sincronizando…"
        : "Sincronizar do celular por cabo",
      () => void syncAdbAction(),
      "",
      true,
    );
    const resetConfirmSlot = h("div", { class: "hub-confirm-slot" });
    const resetBtn = button(
      personaBusy === "reset" ? "Restaurando…" : "Restaurar 15 padrões",
      () => {
        personaResetConfirm.open({
          message:
            "Restaurar as 15 personas padrão? Suas edições nas personas padrão serão substituídas; personas criadas por você continuam salvas.",
          confirmLabel: "Confirmar restauração",
          cancelLabel: "Cancelar",
          trigger: resetBtn,
          host: resetConfirmSlot,
          onConfirm: async () => {
            await resetDefaultsAction();
          },
        });
      },
      "danger",
      true,
    );
    for (const b of [importBtn, importFileBtn, syncAdbBtn, resetBtn])
      b.disabled = busy;

    const backBtn = button(
      "← Voltar à nota",
      () => {
        personaResetConfirm.close(false);
        personaDeleteConfirm.close(false);
        personaAdvancedOpen = false;
        showPersonas = false;
        drawList();
        drawDetail();
      },
      "",
      true,
    );
    backBtn.classList.add("notes-personas-back");

    detail.append(
      h(
        "div",
        { class: "notes-personas-head" },
        h("h2", { text: "Personas e regras de comentário" }),
        h(
          "div",
          { class: "notes-personas-head-actions" },
          importFileBtn,
          backBtn,
        ),
      ),
      fileInput,
      h(
        "div",
        { class: "hub-card notes-rules-card" },
        h(
          "label",
          { class: "notes-check-row" },
          enableBox,
          h("span", {
            text: "Permitir comentários automáticos após criar ou ditar uma nota",
          }),
        ),
        h(
          "div",
          { class: "notes-rules-limit" },
          h("span", {
            class: "hub-note",
            text: "Máximo de personas por nota (até 15 no chat em grupo, se pertinente):",
          }),
          maxInput,
          h("span", {
            class: "notes-rules-hint",
            text: "Dica: @nome sempre responde mesmo se o automático estiver desligado.",
          }),
        ),
      ),
    );
    if (personaFeedback) {
      detail.append(
        statusBanner({
          class: "hub-note notes-personas-feedback",
          text: personaFeedback,
          dedupeKey: "notes:persona-feedback",
        }),
      );
    }
    if (personaError) {
      detail.append(
        alertBanner({
          class: "hub-warn",
          text: personaError,
          dedupeKey: "notes:persona-error",
        }),
      );
    }

    if (personasState.personas.length === 0) {
      const emptyCard = emptyState(
        "Nenhuma persona importada ainda.",
        "Importe um arquivo de personas ou conecte o celular para receber comentários nas suas notas.",
      );
      emptyCard.classList.add("hub-state-compact");
      detail.append(emptyCard);
    } else {
      const grid = h("div", { class: "notes-personas-grid" });
      for (const p of personasState.personas) {
        const confirmSlot = h("div", { class: "hub-confirm-slot" });
        const deletePersonaBtn = contextualButton(
          t("Delete"),
          p.name,
          () => {
            personaDeleteConfirm.open({
              message: t("Delete persona “{name}”? This cannot be undone.", {
                name: p.name,
              }),
              trigger: deletePersonaBtn,
              host: confirmSlot,
              onConfirm: async () => {
                personaError = "";
                try {
                  personasState = await FlowBridge.deletePersona(p.id);
                  drawList();
                } catch (err) {
                  personaError = userErrorText(
                    err,
                    "Não foi possível excluir a persona.",
                    { context: "hub.notes.deletePersona" },
                  );
                }
                renderPersonasManager();
              },
            });
          },
          "danger",
          true,
        );
        const cardEl = h(
          "div",
          {
            class: p.enabled
              ? "hub-card notes-persona-card"
              : "hub-card notes-persona-card is-off",
          },
          h(
            "div",
            { class: "notes-persona-top" },
            h(
              "div",
              { class: "notes-persona-ident" },
              personaAvatar(p.name, p.color, p.avatar, 36),
              h(
                "div",
                { class: "notes-persona-titles" },
                h(
                  "div",
                  { class: "notes-persona-name-row" },
                  h("strong", { text: `${p.name} (@${p.id})` }),
                  p.isPrimaryCompanion
                    ? h("span", {
                        class: "notes-persona-primary",
                        text: "Principal",
                      })
                    : null,
                  !p.enabled
                    ? h("span", {
                        class: "notes-persona-inactive",
                        text: "Desativada",
                      })
                    : null,
                ),
                p.role ? h("div", { class: "hub-note", text: p.role }) : null,
              ),
            ),
          ),
          p.tags.length
            ? h(
                "div",
                { class: "notes-persona-tags" },
                ...p.tags.map((tag) =>
                  h("span", { class: "notes-tag-chip", text: tag }),
                ),
              )
            : null,
          p.interestFilter || p.identity || p.rules
            ? h(
                "div",
                { class: "notes-persona-fields" },
                p.interestFilter
                  ? h("div", {
                      class: "hub-note",
                      text: `Foco: ${p.interestFilter}`,
                    })
                  : null,
                p.identity
                  ? h("div", {
                      class: "hub-note",
                      text: `Identidade: ${p.identity}`,
                    })
                  : null,
                p.rules
                  ? h("div", {
                      class: "hub-note",
                      text: `Regras: ${p.rules}`,
                    })
                  : null,
              )
            : null,
          p.firstMessage?.trim()
            ? h("div", {
                class: "notes-persona-quote",
                text: `Primeira fala: ${p.firstMessage.trim()}`,
              })
            : null,
          p.mesExample?.trim()
            ? h(
                "details",
                { class: "hub-note notes-persona-example" },
                h("summary", { text: "Exemplo de diálogo" }),
                h("div", {
                  class: "notes-persona-example-body",
                  text: p.mesExample.trim(),
                }),
              )
            : null,
          h(
            "div",
            { class: "notes-persona-actions" },
            button(
              p.enabled ? "Desativar" : "Ativar",
              async () => {
                personaError = "";
                try {
                  personasState = await FlowBridge.togglePersona(
                    p.id,
                    !p.enabled,
                  );
                  drawList();
                } catch (err) {
                  personaError = userErrorText(
                    err,
                    "Não foi possível alterar o estado da persona.",
                    { context: "hub.notes.togglePersona" },
                  );
                }
                renderPersonasManager();
              },
              "",
              true,
            ),
            !p.isPrimaryCompanion
              ? button(
                  "Definir principal",
                  async () => {
                    personaError = "";
                    try {
                      personasState = await FlowBridge.setPrimaryPersona(p.id);
                    } catch (err) {
                      personaError = userErrorText(
                        err,
                        "Não foi possível definir a persona principal.",
                        { context: "hub.notes.setPrimaryPersona" },
                      );
                    }
                    renderPersonasManager();
                  },
                  "",
                  true,
                )
              : null,
            deletePersonaBtn,
          ),
          confirmSlot,
        );
        grid.append(cardEl);
      }
      detail.append(grid);
    }

    const advancedDetails = h(
      "details",
      {
        class: "hub-card notes-advanced-drawer",
        open: personaAdvancedOpen,
      },
      h("summary", {
        class: "notes-advanced-summary",
        text: "Ferramentas avançadas",
      }),
      h(
        "div",
        { class: "notes-advanced-body" },
        h(
          "div",
          { class: "notes-advanced-section" },
          h("div", {
            class: "notes-advanced-label",
            text: "Colar texto das personas",
          }),
          jsonBox,
          h("div", { class: "notes-advanced-actions" }, importBtn),
        ),
        h(
          "div",
          { class: "notes-advanced-section notes-advanced-row" },
          h(
            "div",
            { class: "notes-advanced-copy" },
            h("div", {
              class: "notes-advanced-label",
              text: "Sincronização por cabo",
            }),
            h("div", {
              class: "hub-note",
              text: "Copia as personas do celular Android conectado por USB.",
            }),
          ),
          syncAdbBtn,
        ),
        h(
          "div",
          { class: "notes-advanced-section" },
          h(
            "div",
            { class: "notes-advanced-row" },
            h(
              "div",
              { class: "notes-advanced-copy" },
              h("div", {
                class: "notes-advanced-label",
                text: "Restaurar personas padrão",
              }),
              h("div", {
                class: "hub-note",
                text: "Sobrescreve edições feitas nas 15 personas padrão; personas criadas por você permanecem salvas.",
              }),
            ),
            resetBtn,
          ),
          resetConfirmSlot,
        ),
      ),
    ) as HTMLDetailsElement;
    advancedDetails.addEventListener("toggle", () => {
      personaAdvancedOpen = advancedDetails.open;
    });
    advancedDetailsEl = advancedDetails;
    detail.append(advancedDetails);
  }

  function renderPersonasManager() {
    personaDeleteConfirm.close(false);
    personaResetConfirm.close(false);
    redrawPreservingFocus(detail, renderPersonasManagerContent);
  }

  function renderComments(note: Note, isTrashed = false): HTMLElement {
    const section = h("div", { class: "hub-card notes-comments-sheet" });
    const comments = note.comments ?? [];
    const busy = state.working.includes(note.id);
    const activeCount = personasState.personas.filter((p) => p.enabled).length;

    const header = h(
      "div",
      { class: "notes-comments-head" },
      h("div", {
        class: "notes-comments-title",
        text: `Comentários das personas (${comments.length})`,
      }),
      isTrashed
        ? null
        : h(
            "div",
            { class: "notes-comments-actions" },
            button(
              busy ? "Gerando…" : "Gerar comentários",
              async () => {
                commentError = "";
                try {
                  await FlowBridge.generateNoteComments(note.id);
                  await reloadNote(note.id);
                } catch (err) {
                  commentError = userErrorText(
                    err,
                    "Não foi possível gerar os comentários desta nota.",
                    { context: "hub.notes.generateComments" },
                  );
                  drawDetail();
                }
              },
              "",
              true,
            ),
            button(
              "Gerenciar personas",
              () => {
                showPersonas = true;
                drawList();
                drawDetail();
              },
              "",
              true,
            ),
          ),
    );
    section.append(header);

    if (!isTrashed && commentError) {
      section.append(
        alertBanner({
          class: "hub-warn",
          text: commentError,
          dedupeKey: `notes:comment-error:${note.id}`,
        }),
      );
    }

    if (comments.length === 0) {
      const hint = isTrashed
        ? "Nenhum comentário nesta nota."
        : activeCount === 0
          ? "Importe e ative uma persona para receber comentários automáticos nas suas notas."
          : "Nenhum comentário ainda. Clique em Gerar comentários ou mencione @persona abaixo.";
      section.append(h("div", { class: "hub-note", text: hint }));
    } else {
      const byId = new Map(comments.map((c) => [c.id, c]));
      const thread = h("div", { class: "notes-thread" });
      for (const c of comments) {
        const persona = personasState.personas.find(
          (p) => p.id === c.characterId,
        );
        const color =
          c.authorKind === "user"
            ? pageAccent()
            : (persona?.color ?? pageAccent());
        const parent = c.replyToId ? byId.get(c.replyToId) : undefined;
        let deleteSlot: HTMLElement | null = null;
        let deleteBtn: HTMLElement | null = null;
        if (!isTrashed) {
          deleteSlot = h("div", { class: "hub-confirm-slot" });
          const btn = iconButton("trash", "Apagar comentário", () => {
            commentDeleteConfirm.open({
              message: "Apagar este comentário aqui e no celular?",
              trigger: btn,
              host: deleteSlot as HTMLElement,
              onConfirm: async () => {
                commentError = "";
                try {
                  await FlowBridge.deleteNoteComment(note.id, c.id);
                } catch (err) {
                  commentError = userErrorText(
                    err,
                    "Não foi possível apagar o comentário.",
                    { context: "hub.notes.commentDelete" },
                  );
                  drawDetail();
                }
              },
            });
          });
          deleteBtn = btn;
        }
        thread.append(
          h(
            "div",
            { class: parent ? "notes-comment is-reply" : "notes-comment" },
            h(
              "div",
              { class: "notes-comment-top" },
              h(
                "div",
                { class: "notes-comment-author-wrap" },
                personaAvatar(
                  c.characterName,
                  color,
                  c.authorKind === "user" ? null : persona?.avatar,
                  24,
                ),
                h("strong", {
                  class: "notes-comment-author",
                  text: c.characterName,
                }),
                parent
                  ? h("span", {
                      class: "notes-comment-reply-tag",
                      text: `↳ em resposta a ${parent.characterName}`,
                    })
                  : null,
              ),
              !isTrashed && c.authorKind !== "user"
                ? button(
                    "Responder",
                    () => {
                      replyToId = c.id;
                      drawDetail();
                    },
                    "",
                    true,
                  )
                : null,
              deleteBtn,
            ),
            h("div", { class: "notes-comment-body", text: c.content }),
            deleteSlot,
          ),
        );
      }
      section.append(thread);
    }

    if (isTrashed) return section;

    const replyTarget = replyToId
      ? comments.find((c) => c.id === replyToId)
      : undefined;
    if (replyTarget) {
      section.append(
        h(
          "div",
          { class: "notes-replying-bar" },
          h("span", { text: `Respondendo a ${replyTarget.characterName}` }),
          button(
            "Cancelar resposta",
            () => {
              replyToId = null;
              drawDetail();
            },
            "",
            true,
          ),
        ),
      );
    }

    const replyInput = h("input", {
      class: "hub-input notes-comment-input",
      placeholder:
        activeCount > 0
          ? "Comentar ou mencionar @persona…"
          : "Adicionar observação nesta nota…",
      "aria-label": "Comentar ou mencionar persona",
    }) as HTMLInputElement;
    const sendReply = async () => {
      const content = (replyInput.value ?? "").trim();
      if (!content) return;
      commentError = "";
      try {
        await FlowBridge.addNoteComment(note.id, content, replyToId);
        replyInput.value = "";
        replyToId = null;
        await reloadNote(note.id);
      } catch (err) {
        commentError = userErrorText(
          err,
          "Não foi possível enviar o comentário.",
          { context: "hub.notes.addComment" },
        );
        drawDetail();
      }
    };
    replyInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void sendReply();
      }
    });
    section.append(
      h(
        "div",
        { class: "notes-comment-bar" },
        replyInput,
        button("Enviar", () => void sendReply(), "primary", true),
      ),
    );
    return section;
  }

  /** Erro de uma ação sobre a nota (salvar/excluir recusado pelo disco): fica visível até a próxima ação. */
  let actionError = "";

  function reportActionError(action: Promise<unknown>): void {
    actionError = "";
    action.catch((err) => {
      actionError = userErrorText(
        err,
        "Não foi possível concluir a ação na nota.",
        { context: "hub.notes.action" },
      );
      drawDetail();
    });
  }

  function focusDetailHeading(): void {
    const target =
      (detail.querySelector(".notes-doc-title") as HTMLElement | null) ??
      (detail.querySelector(
        ".notes-doc-sheet[tabindex='-1']",
      ) as HTMLElement | null) ??
      (detail.querySelector("button") as HTMLElement | null);
    target?.focus?.();
  }

  function isConnectedToPageOrBody(el: Element): boolean {
    let cur: Node | null = el;
    while (cur) {
      if (cur === page || cur === document.body) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  function shouldRestoreTrashFocus(container: HTMLElement): boolean {
    if (typeof document === "undefined") return false;
    const active = document.activeElement;
    if (!active || active === document.body) return true;
    if (container.contains(active)) return true;
    return !isConnectedToPageOrBody(active);
  }

  function restoreFocusAfterTrashAction(shouldRestore: boolean): void {
    if (left || !shouldRestore) return;
    if (selected) {
      focusDetailHeading();
      return;
    }
    const emptyStateBtn =
      (itemsWrap.querySelector(".hub-btn") as HTMLElement | null) ??
      (itemsWrap.querySelectorAll("button")[0] as HTMLElement | undefined) ??
      null;
    if (emptyStateBtn && typeof emptyStateBtn.focus === "function") {
      emptyStateBtn.focus();
      return;
    }
    if (filterControlsMounted) {
      const tabTarget =
        (view === "trash" ? viewButtons[3] : viewButtons[1]) ??
        viewButtons[3] ??
        viewButtons[1];
      if (tabTarget && typeof tabTarget.focus === "function") {
        tabTarget.focus();
        return;
      }
    }
    quickText.focus?.();
  }

  function focusLinkTriggerOrHeading(): void {
    const trigger = detail.querySelector(
      '[data-focus-key="notes-link-trigger"]',
    ) as HTMLElement | null;
    if (trigger && typeof trigger.focus === "function") {
      trigger.focus();
      return;
    }
    focusDetailHeading();
  }

  async function restoreTrashedNote(
    id: string,
    fromUndo: boolean,
    prevView?: NotesView,
  ): Promise<void> {
    if (undoBusy) return;
    undoBusy = true;
    actionError = "";
    try {
      const restored = await FlowBridge.restoreNote(id);
      if (left) return;
      if (noteUndo?.id === id) noteUndo = null;
      if (restored) {
        mergeNoteIntoState(restored.id, restored);
        patchRelationsForChangedNote(restored.id, restored);
      } else {
        const idx = state.notes.findIndex((n) => n.id === id);
        if (idx !== -1)
          state.notes[idx] = { ...state.notes[idx], deletedAt: null };
        const cached = fullNotes.get(id);
        if (cached) fullNotes.set(id, { ...cached, deletedAt: null });
      }
      if (fromUndo) {
        view = prevView && prevView !== "trash" ? prevView : "all";
        selected = id;
      } else if (view === "trash") {
        const remaining = notesForView(state.notes, "trash");
        selected = remaining[0]?.id ?? null;
      }
      drawList();
      drawDetail();
      if (
        selected &&
        !(fullNotes.has(selected) && noteRelations.has(selected))
      ) {
        void loadSelectedNote(selected).finally(() => {
          if (!left) announce("Nota restaurada.", { politeness: "polite" });
        });
      } else {
        announce("Nota restaurada.", { politeness: "polite" });
      }
    } catch (err) {
      if (left) return;
      actionError = userErrorText(
        err,
        "Não foi possível restaurar a anotação.",
        { context: "hub.notes.restore" },
      );
      drawDetail();
    } finally {
      undoBusy = false;
    }
  }

  function buildUndoBar(): HTMLElement | null {
    if (!noteUndo) return null;
    const current = noteUndo;
    const undoBtn = button(
      "Desfazer",
      () => void restoreTrashedNote(current.id, true, current.prevView),
      "primary",
      true,
    );
    const closeBtn = button(
      "Fechar",
      () => {
        noteUndo = null;
        drawDetail();
      },
      "",
      true,
    );
    return statusBanner(
      {
        class: "tasks-undo-bar notes-undo-bar",
        dedupeKey: `notes:undo:${current.id}`,
      },
      h(
        "div",
        { class: "tasks-undo-copy" },
        h("span", { class: "tasks-undo-dot", "aria-hidden": "true" }),
        h("span", {
          class: "tasks-undo-text",
          text: `Nota "${current.title}" movida para a Lixeira.`,
        }),
        h("kbd", { class: "tasks-undo-kbd", text: "Ctrl+Z" }),
      ),
      h("div", { class: "tasks-undo-actions" }, undoBtn, closeBtn),
    );
  }

  function buildImportSummaryBanner(): HTMLElement | null {
    if (importError) {
      return alertBanner(
        {
          class: "notes-import-banner notes-import-banner-error",
          dedupeKey: `notes:import-error:${importError}`,
        },
        h("span", { class: "notes-import-error-text", text: importError }),
        h("button", {
          type: "button",
          class: "hub-btn sm notes-import-close",
          "aria-label": "Fechar aviso",
          text: "×",
          onclick: () => {
            importError = "";
            drawDetail();
          },
        }),
      );
    }
    if (!importSummary) return null;
    const { imported, skipped } = importSummary;
    const importedCount = imported.length;
    const skippedCount = skipped.length;
    const countParts: string[] = [];
    if (importedCount > 0) {
      countParts.push(
        importedCount === 1
          ? "1 nota importada"
          : `${importedCount} notas importadas`,
      );
    } else {
      countParts.push("Nenhuma nota importada");
    }
    if (skippedCount > 0) {
      countParts.push(
        skippedCount === 1
          ? "1 arquivo ignorado"
          : `${skippedCount} arquivos ignorados`,
      );
    }

    const chips = h(
      "div",
      { class: "notes-import-chips" },
      h("span", {
        class:
          importedCount > 0
            ? "notes-import-chip notes-import-chip-ok"
            : "notes-import-chip notes-import-chip-warn",
        text: countParts.join(" · "),
      }),
      ...skipped.map((item) =>
        h(
          "span",
          { class: "notes-import-chip notes-import-chip-warn" },
          h("strong", { text: item.fileName }),
          ` — ${item.reason}`,
        ),
      ),
    );

    const actions = h("div", { class: "notes-import-banner-actions" });
    if (importedCount > 0) {
      const firstId = imported[0].id;
      actions.append(
        button(
          "Abrir primeira nota",
          () => openImportedNote(firstId),
          "",
          true,
        ),
      );
    }
    actions.append(
      h("button", {
        type: "button",
        class: "hub-btn sm notes-import-close",
        "aria-label": "Fechar aviso",
        text: "×",
        onclick: () => {
          importSummary = null;
          drawDetail();
        },
      }),
    );

    return statusBanner(
      {
        class: "notes-import-banner",
        dedupeKey: `notes:import-summary:${importedCount}:${skippedCount}:${imported[0]?.id ?? ""}`,
      },
      chips,
      actions,
    );
  }

  function renderDetailContent() {
    const undoBanner = buildUndoBar();
    if (undoBanner) detail.append(undoBanner);
    const note = selected ? (fullNotes.get(selected) ?? null) : null;
    if (!note && selected && state.notes.some((n) => n.id === selected)) {
      const detailErr = noteLoadErrors.get(selected);
      if (detailErr) {
        const retryId = selected;
        detail.append(
          h(
            "div",
            { class: "hub-card notes-doc-sheet", tabindex: "-1" },
            errorState(
              "Não foi possível carregar a anotação",
              detailErr,
              () => {
                noteLoadErrors.delete(retryId);
                drawDetail();
                void loadSelectedNote(retryId, true);
              },
            ),
          ),
        );
        return;
      }
      detail.append(
        h(
          "div",
          { class: "hub-card notes-doc-sheet", tabindex: "-1" },
          loadingState("Carregando anotação…"),
        ),
      );
      return;
    }
    if (!note && !listLoaded && listLoadError) {
      detail.append(
        h(
          "div",
          { class: "hub-card notes-doc-sheet", tabindex: "-1" },
          errorState(
            "Não foi possível carregar as anotações",
            listLoadError,
            () => {
              void reloadAll();
            },
          ),
        ),
      );
      return;
    }
    if (!note) {
      const banner = buildImportSummaryBanner();
      if (banner) detail.append(banner);
      const actions: HTMLElement[] = [
        button("Gravar reunião", () => startCapture("meeting"), "", true),
        button("Ditar ideia", () => startCapture("idea"), "", true),
        button("Nova nota em texto", () => quickText.focus?.(), "", true),
        button("Importar Markdown", () => void runImportNotes(null), "", true),
      ];
      if (isSearchActive() || view !== "all") {
        actions.push(
          button("Limpar filtros", () => clearAllFilters(true, true), "", true),
        );
      }
      detail.append(
        h(
          "div",
          { class: "hub-card notes-doc-sheet" },
          emptyState(
            "Suas ideias e pensamentos",
            "Suas ideias e pensamentos aparecerão aqui. Dite pelo microfone ou registre em texto.",
            actions,
          ),
        ),
      );
      return;
    }

    const importBanner = buildImportSummaryBanner();
    if (importBanner) detail.append(importBanner);
    if (actionError)
      detail.append(
        alertBanner({
          class: "hub-warn",
          text: actionError,
          dedupeKey: `notes:action-error:${note.id}`,
        }),
      );
    const docSheet = h("div", { class: "hub-card notes-doc-sheet" });
    detail.append(docSheet);

    const isTrashed = note.deletedAt != null;
    const title = h("h2", {
      class: isTrashed
        ? "notes-doc-title notes-doc-title-readonly"
        : "notes-doc-title",
      tabindex: "-1",
      text: note.title,
      ...(isTrashed ? {} : { title: t("Edit") }),
    });
    const startRename = () => {
      if (isTrashed) return;
      const input = h("input", {
        class: "hub-input notes-doc-title-input",
        "aria-label": t("Edit"),
      }) as HTMLInputElement;
      input.value = note.title;
      const done = () =>
        reportActionError(FlowBridge.renameNote(note.id, input.value));
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") done();
        if (e.key === "Escape") drawDetail();
      });
      input.addEventListener("blur", done);
      titleRow.replaceWith(input);
      input.focus();
      input.select();
    };
    const titleRow = h("div", { class: "notes-doc-title-row" }, title);
    if (!isTrashed) {
      title.addEventListener("click", startRename);
      const renameBtn = iconButton("pencil", t("Edit"), startRename);
      renameBtn.classList.add("notes-rename-btn");
      titleRow.append(renameBtn);
    }

    const when = new Date(note.start).toLocaleString(lang(), {
      weekday: "long",
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
    });
    const copied = liveBannerSlot({
      tag: "span",
      class: "notes-copy-status",
      politeness: "polite",
    });
    const tools = h("div", { class: "notes-doc-actions" });
    const deleteConfirmSlot = h("div", { class: "hub-confirm-slot" });
    const confirm = h("div", {}, deleteConfirmSlot);
    if (isTrashed) {
      const noteId = note.id;
      const noteTitle = note.title?.trim() || t("(no title)");
      tools.append(
        button(
          "Restaurar",
          () => void restoreTrashedNote(noteId, false),
          "primary",
          true,
        ),
      );
      const purgeBtn = button(
        "Excluir permanentemente",
        () => {
          noteDeleteConfirm.open({
            message: `Excluir permanentemente a nota “${noteTitle}”? Esta ação não pode ser desfeita.`,
            confirmLabel: "Excluir permanentemente",
            trigger: purgeBtn,
            host: deleteConfirmSlot,
            onConfirm: () => {
              reportActionError(
                FlowBridge.purgeNote(noteId).then(() => {
                  if (left) return;
                  const shouldRestore = shouldRestoreTrashFocus(detail);
                  if (noteUndo?.id === noteId) noteUndo = null;
                  mergeNoteIntoState(noteId, null);
                  if (selected === noteId) {
                    const remaining = notesForView(state.notes, view);
                    selected = remaining[0]?.id ?? null;
                  }
                  const nextSelected = selected;
                  drawList();
                  drawDetail();
                  restoreFocusAfterTrashAction(shouldRestore);
                  if (
                    nextSelected &&
                    !(
                      fullNotes.has(nextSelected) &&
                      noteRelations.has(nextSelected)
                    )
                  ) {
                    void loadSelectedNote(nextSelected).finally(() => {
                      if (left) return;
                      if (
                        shouldRestore &&
                        selected === nextSelected &&
                        shouldRestoreTrashFocus(detail)
                      ) {
                        focusDetailHeading();
                      }
                      announce("Nota excluída permanentemente.", {
                        politeness: "polite",
                      });
                    });
                  } else {
                    announce("Nota excluída permanentemente.", {
                      politeness: "polite",
                    });
                  }
                }),
              );
            },
          });
        },
        "danger",
        true,
      );
      tools.append(purgeBtn);
      confirm.append(
        statusBanner({
          class: "hub-note notes-trash-notice",
          text: "Esta nota está na Lixeira. Restaure para editar, vincular ou comentar. Será excluída permanentemente após 30 dias.",
          dedupeKey: `notes:trash:${note.id}`,
        }),
      );
    } else {
      if (note.status === "ready") {
        const noteId = note.id;
        tools.append(
          button(
            t("Copy as Markdown"),
            async () => {
              const md = await FlowBridge.markdown(note.id);
              if (md && (await FlowBridge.copy(md))) {
                copied.show(t("Copied"), { force: true });
                setTimeout(() => copied.clear(), 1500);
              }
            },
            "",
            true,
          ),
        );
        const exportControl = button(
          t("Export as Markdown…"),
          () => void exportNote(),
          "",
          true,
        );
        exportControl.disabled = exporting;
        tools.append(exportControl);
        async function exportNote() {
          if (exporting || left) return;
          exporting = true;
          exportResult = null;
          exportControl.disabled = true;
          try {
            const path = await FlowBridge.exportNote(noteId);
            if (path) exportResult = { id: noteId, path };
          } catch (error) {
            exportResult = {
              id: noteId,
              error: userErrorText(error, "Não foi possível exportar a nota.", {
                context: "hub.notes.export",
              }),
            };
          } finally {
            exporting = false;
            if (!left) drawDetail();
          }
        }
      }
      if (note.status === "ready" || note.status === "failed") {
        const noteId = note.id;
        const act = (action: ReviewAction) => () =>
          void runReview(noteId, action);
        const review = note.review ?? "none";
        if (review === "pending") {
          tools.append(button("Manter", act("keep"), "", true));
        } else if (review !== "archived") {
          tools.append(button("Enviar para revisão", act("send"), "", true));
        }
        if (review === "archived") {
          tools.append(button("Restaurar", act("restore"), "", true));
        } else {
          tools.append(button("Arquivar", act("archive"), "", true));
        }
        if (note.status === "ready" && !note.taskId) {
          tools.append(
            button(
              "Virar tarefa…",
              () => {
                taskDraft = {
                  id: noteId,
                  title: note.title,
                  busy: false,
                  error: "",
                };
                drawDetail();
              },
              "",
              true,
            ),
          );
        }
      }
      if (note.status !== "recording" && note.status !== "processing") {
        const deleteNoteBtn = iconButton("trash", t("Delete"), () => {
          const noteTitle = note.title?.trim() || t("(no title)");
          const noteId = note.id;
          const prevView = view;
          deleteNoteBtn.disabled = true;
          reportActionError(
            FlowBridge.deleteNote(noteId).then(() => {
              const deletedAt = Date.now();
              const existingFull = fullNotes.get(noteId);
              if (existingFull) {
                const trashedCopy = { ...existingFull, deletedAt };
                mergeNoteIntoState(noteId, trashedCopy);
                patchRelationsForChangedNote(noteId, trashedCopy);
              } else {
                const idx = state.notes.findIndex((n) => n.id === noteId);
                if (idx !== -1) {
                  state.notes[idx] = { ...state.notes[idx], deletedAt };
                }
              }
              noteUndo = { id: noteId, title: noteTitle, prevView };
              if (selected === noteId && view !== "trash") {
                const remaining = notesForView(state.notes, view);
                selected = remaining[0]?.id ?? null;
              }
              drawList();
              drawDetail();
              if (
                selected &&
                !(fullNotes.has(selected) && noteRelations.has(selected))
              ) {
                void loadSelectedNote(selected);
              }
            }),
          );
        }) as HTMLButtonElement;
        tools.append(deleteNoteBtn);
      }
      tools.append(copied.el);

      const reviewStatus =
        note.review === "pending"
          ? "Esta nota está em Revisar."
          : note.review === "archived"
            ? "Esta nota está arquivada: fora da lista padrão, com texto e exportação preservados."
            : "";
      if (reviewStatus)
        confirm.append(
          statusBanner({
            class: "hub-note",
            text: reviewStatus,
            dedupeKey: `notes:review:${note.id}`,
          }),
        );
      if (note.taskId) {
        confirm.append(
          statusBanner(
            { class: "hub-note", dedupeKey: `notes:task:${note.id}` },
            "Tarefa criada a partir desta nota. ",
            button("Abrir Tarefas", () => ctx.navigate("tasks"), "", true),
          ),
        );
      }
      if (taskDraft && taskDraft.id === note.id && !note.taskId) {
        const draft = taskDraft;
        const input = h("input", {
          class: "hub-input",
          type: "text",
          maxlength: "200",
          "aria-label": "Título da tarefa",
        }) as HTMLInputElement;
        input.value = draft.title;
        input.addEventListener("input", () => (draft.title = input.value));
        const ok = button(
          draft.busy ? "Criando…" : "Criar tarefa",
          () => void confirmTask(draft),
          "",
          true,
        );
        ok.disabled = draft.busy;
        confirm.append(
          h(
            "div",
            {
              class: "hub-note notes-confirm-banner",
              role: "group",
              "aria-label": "Confirmar tarefa",
            },
            h("span", {
              class: "notes-confirm-text",
              text: "Criar uma tarefa com este título?",
            }),
            input,
            ok,
            button(
              "Cancelar",
              () => {
                taskDraft = null;
                drawDetail();
              },
              "",
              true,
            ),
          ),
        );
        if (draft.error)
          confirm.append(
            alertBanner({
              class: "hub-warn",
              text: draft.error,
              dedupeKey: `notes:draft-error:${note.id}`,
            }),
          );
      }
    }

    const detailTags = renderTagChips(note.tags);
    docSheet.append(
      h(
        "div",
        { class: "notes-doc-header" },
        h(
          "div",
          { class: "notes-doc-title-col" },
          detailTags,
          titleRow,
          h("div", {
            class: "notes-doc-meta",
            text: note.app ? `${when} · ${note.app}` : when,
          }),
        ),
        tools,
      ),
      confirm,
    );
    if (exportResult?.id === note.id) {
      docSheet.append(
        h("div", {
          class: exportResult.error
            ? "hub-warn notes-export-status"
            : "hub-note notes-export-status notes-export-ok",
          role: exportResult.error ? "alert" : "status",
          text:
            exportResult.error ??
            t("Saved as {name}", { name: exportResult.path ?? "" }),
        }),
      );
    }

    if (note.speakers.length) {
      const people = h("div", { class: "hub-speakers" });
      for (const s of note.speakers) {
        if (isTrashed) {
          people.append(
            h(
              "span",
              { class: "hub-speaker hub-speaker-readonly" },
              h("span", {
                class: "av",
                style: `background:${speakerColor(s.color)}`,
                text: s.name.slice(0, 1).toUpperCase(),
              }),
              h("span", { text: s.name }),
            ),
          );
          continue;
        }
        const chip = h(
          "button",
          { type: "button", class: "hub-speaker", title: t("Who is it?") },
          h("span", {
            class: "av",
            style: `background:${speakerColor(s.color)}`,
            text: s.name.slice(0, 1).toUpperCase(),
          }),
          h("span", { text: s.name }),
        );
        chip.addEventListener("click", () => {
          const input = h("input", {
            class: "hub-input notes-speaker-input",
            placeholder: t("Name"),
            "aria-label": t("Who is it?"),
          }) as HTMLInputElement;
          input.value = s.name;
          const done = () =>
            reportActionError(
              FlowBridge.renameSpeaker(note.id, s.id, input.value),
            );
          input.addEventListener("keydown", (e) => {
            if (e.key === "Enter") done();
            if (e.key === "Escape") drawDetail();
          });
          input.addEventListener("blur", done);
          chip.replaceWith(input);
          input.focus();
          input.select();
        });
        people.append(chip);
      }
      docSheet.append(people);
    }

    if (note.status === "recording") {
      const isMeeting = note.origin === "meeting";
      const captureDetail = isMeeting
        ? note.audioNotice
          ? "Gravando reunião · Apenas microfone"
          : "Gravando reunião · Microfone + áudio do sistema"
        : "Ditando ideia · Apenas microfone";
      docSheet.append(
        statusBanner(
          {
            class: "notes-recording-banner",
            dedupeKey: `notes:recording:${note.id}`,
          },
          h("span", { class: "hub-rec" }),
          h("b", { text: t("Live") }),
          h("span", { class: "notes-recording-mode", text: captureDetail }),
        ),
      );
      if (note.audioNotice) {
        docSheet.append(
          alertBanner({
            class: "hub-warn",
            text: note.audioNotice,
            dedupeKey: `notes:audio-notice:${note.id}`,
          }),
        );
      }
      const emptyText = t("The words show up here as people speak.");
      const built = buildTranscript(note, emptyText);
      docSheet.append(built.el);
      liveDetail = {
        noteId: note.id,
        transcriptEl: built.el,
        emptyEl: built.emptyEl,
        emptyText,
        lineNodes: built.lineNodes,
        speakersKey: speakersKey(note),
        title: note.title,
        titleEl: title,
      };
      return;
    }
    if (note.audioNotice) {
      docSheet.append(
        statusBanner({
          class: "hub-warn",
          text: note.audioNotice,
          dedupeKey: `notes:audio-notice-done:${note.id}`,
        }),
      );
    }
    if (
      note.status === "processing" ||
      (state.working.includes(note.id) && note.lines.length === 0)
    ) {
      docSheet.append(loadingState("Transcrevendo e organizando sua ideia…"));
      return;
    }
    if (note.status === "failed") {
      docSheet.append(
        alertBanner({
          class: "hub-warn",
          text: `Não foi possível processar esta gravação. ${note.error ?? ""}`,
          dedupeKey: `notes:failed:${note.id}`,
        }),
      );
      if (!isTrashed) {
        docSheet.append(
          button(t("Retry"), () => void FlowBridge.retryNote(note.id)),
        );
      }
      return;
    }
    if (note.lines.length === 0) {
      docSheet.append(
        emptyState(
          "Nenhuma fala foi captada nesta gravação.",
          isTrashed
            ? "Restaure esta nota para tentar processar novamente."
            : "Confira o microfone selecionado ou tente gravar novamente.",
          isTrashed
            ? []
            : [
                button(
                  t("Retry"),
                  () => void FlowBridge.retryNote(note.id),
                  "primary",
                  true,
                ),
                button(
                  "Ajustes de voz",
                  () => ctx.navigate("flowsettings"),
                  "",
                  true,
                ),
              ],
        ),
      );
      return;
    }

    const tabs = segmented<"summary" | "transcript">(
      [
        ["summary", "Resumo & Personas"],
        ["transcript", "Texto / Transcrição"],
      ],
      tab,
      (next) => {
        tab = next;
        drawDetail();
      },
    );
    docSheet.append(h("div", { class: "notes-doc-tabs" }, tabs));
    if (tab === "summary") {
      docSheet.append(summary(note, isTrashed));
    } else {
      docSheet.append(transcript(note, "", isTrashed));
    }
    docSheet.append(renderConnections(note, isTrashed));
    detail.append(renderComments(note, isTrashed));
  }

  function drawDetail() {
    noteDeleteConfirm.close(false);
    commentDeleteConfirm.close(false);
    liveDetail = null;
    if (showPersonas) {
      renderPersonasManager();
      return;
    }
    personaDeleteConfirm.close(false);
    personaResetConfirm.close(false);
    personaAdvancedOpen = false;
    redrawPreservingFocus(detail, renderDetailContent);
  }

  function formatShortLinkDate(
    startLocal: string,
    fallbackStart?: number,
  ): string {
    let dt: Date | null = null;
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(startLocal.trim());
    if (m) {
      dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    } else if (
      typeof fallbackStart === "number" &&
      Number.isFinite(fallbackStart)
    ) {
      dt = new Date(fallbackStart);
    }
    if (!dt || Number.isNaN(dt.getTime())) return "";
    return dt
      .toLocaleDateString(lang(), { day: "2-digit", month: "short" })
      .replace(/\s+de\s+/i, " ")
      .replace(/\.$/, "");
  }

  let wikilinkCreateBusy = false;

  function findNoteByWikilinkTarget(target: string): NoteSummary | null {
    const key = normalizeWikilinkKey(target);
    if (!key) return null;
    for (const candidate of state.notes) {
      if (candidate.deletedAt != null) continue;
      if (normalizeWikilinkKey(candidate.title || "") === key) {
        return candidate;
      }
    }
    return null;
  }

  async function openOrCreateWikilinkNote(
    sourceNoteId: string,
    targetTitle: string,
  ): Promise<void> {
    const cleanTitle = targetTitle.trim();
    if (!cleanTitle) return;
    const existing = findNoteByWikilinkTarget(cleanTitle);
    if (existing) {
      openLinkedNote(existing.id);
      return;
    }
    if (wikilinkCreateBusy) return;
    wikilinkCreateBusy = true;
    actionError = "";
    try {
      const created = await FlowBridge.createTextNote(cleanTitle, cleanTitle);
      if (left || !created?.id) return;
      mergeNoteIntoState(created.id, created);
      if (sourceNoteId && sourceNoteId !== created.id) {
        try {
          const updatedSource = await FlowBridge.linkNote(
            sourceNoteId,
            created.id,
          );
          if (!left) {
            mergeNoteIntoState(sourceNoteId, updatedSource);
            noteRelations.delete(sourceNoteId);
            noteRelations.delete(created.id);
          }
        } catch {
          // A nota foi criada; se o vínculo automático falhar, ainda abrimos a nota.
        }
      }
      openLinkedNote(created.id);
      announce(`Nota "${created.title}" criada e vinculada.`, {
        politeness: "polite",
      });
    } catch (err) {
      if (!left) {
        actionError = userErrorText(
          err,
          "Não foi possível criar a nota vinculada.",
          { context: "hub.notes.wikilinkCreate" },
        );
        drawDetail();
      }
    } finally {
      wikilinkCreateBusy = false;
    }
  }

  function renderTextWithWikilinks(
    text: string,
    currentNote: Note,
    readOnly = false,
  ): (Node | string)[] {
    const segments = parseWikilinkSegments(text);
    if (!segments.some((s) => s.kind === "wikilink")) {
      return [text];
    }
    return segments.map((seg) => {
      if (seg.kind === "text") return seg.text;
      const resolved = findNoteByWikilinkTarget(seg.target);
      const label = seg.alias ?? seg.target;
      if (readOnly && !resolved) {
        return h(
          "span",
          {
            class: "notes-wikilink-pill unresolved",
            "data-wikilink-target": seg.target,
            "data-wikilink-resolved": "false",
          },
          h("span", { text: label }),
        );
      }
      const pill = h(
        "button",
        {
          type: "button",
          class: resolved
            ? "notes-wikilink-pill resolved"
            : "notes-wikilink-pill unresolved",
          "data-wikilink-target": seg.target,
          "data-wikilink-resolved": resolved ? "true" : "false",
          "aria-label": resolved
            ? `Abrir nota ${resolved.title || seg.target}`
            : `Criar e abrir nota ${seg.target}`,
          title: resolved
            ? `Abrir "${resolved.title || seg.target}"`
            : `Criar nota "${seg.target}"`,
        },
        ...(resolved
          ? [icon("link"), h("span", { text: label })]
          : [h("span", { text: label })]),
      ) as HTMLButtonElement;
      pill.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (resolved) {
          openLinkedNote(resolved.id);
        } else {
          void openOrCreateWikilinkNote(currentNote.id, seg.target);
        }
      });
      return pill;
    });
  }

  interface WikilinkAutocompleteHandle {
    handleKeydown: (e: KeyboardEvent) => boolean;
    close: () => void;
    destroy: () => void;
  }

  function attachWikilinkAutocomplete(opts: {
    textarea: HTMLTextAreaElement;
    host: HTMLElement;
    excludeNoteId?: string | null;
    onValueChange: (nextValue: string) => void;
  }): WikilinkAutocompleteHandle {
    const { textarea, host, excludeNoteId = null, onValueChange } = opts;
    const popover = h("div", {
      class: "notes-wikilink-popover",
    });
    popover.hidden = true;
    popover.setAttribute("hidden", "");

    const listEl = h("div", {
      class: "notes-wikilink-list",
    });
    popover.append(listEl);
    host.append(popover);

    const listbox = wireListbox({
      listbox: listEl,
      input: textarea,
      label: "Sugestões de notas",
      expanded: false,
      autocomplete: "list",
      optionIdPrefix: "notes-wikilink-opt",
    });

    type AcAction =
      | { kind: "existing"; note: NoteSummary }
      | { kind: "create"; title: string };

    let open = false;
    let currentTrigger: WikilinkTrigger | null = null;
    let activeIdx = 0;
    let optionButtons: HTMLButtonElement[] = [];
    let optionActions: AcAction[] = [];

    const close = () => {
      if (!open) return;
      open = false;
      currentTrigger = null;
      activeIdx = 0;
      optionButtons = [];
      optionActions = [];
      popover.hidden = true;
      popover.setAttribute("hidden", "");
      listbox.setExpanded(false);
      listbox.setActiveOption(null);
    };

    const selectAction = (action: AcAction) => {
      if (!currentTrigger) return;
      const title =
        action.kind === "existing"
          ? action.note.title?.trim() || t("(no title)")
          : action.title;
      const completed = applyWikilinkCompletion(
        textarea.value,
        currentTrigger,
        title,
      );
      textarea.value = completed.value;
      if (typeof textarea.setSelectionRange === "function") {
        textarea.setSelectionRange(completed.caret, completed.caret);
      } else {
        textarea.selectionStart = completed.caret;
        textarea.selectionEnd = completed.caret;
      }
      onValueChange(completed.value);
      close();
      textarea.focus?.();

      if (action.kind === "create" && !findNoteByWikilinkTarget(title)) {
        void FlowBridge.createTextNote(title, title)
          .then((created) => {
            if (!left && created?.id) {
              mergeNoteIntoState(created.id, created);
              drawList(false, [created.id]);
            }
          })
          .catch(() => {
            // Mantém [[title]] no texto; ao salvar, o pill pontilhado permite criar depois.
          });
      }
    };

    const refresh = () => {
      const caret =
        typeof textarea.selectionStart === "number"
          ? textarea.selectionStart
          : textarea.value.length;
      const trigger = detectWikilinkTrigger(textarea.value, caret);
      if (!trigger) {
        close();
        return;
      }
      currentTrigger = trigger;
      const rawQuery = trigger.query.trim();
      const words = foldSearch(rawQuery).split(/\s+/).filter(Boolean);
      const foldedExact = normalizeWikilinkKey(rawQuery);

      const matches = state.notes
        .filter((candidate) => {
          if (candidate.deletedAt != null) return false;
          if (excludeNoteId && candidate.id === excludeNoteId) return false;
          if (words.length === 0) return true;
          const foldedTitle = foldSearch(candidate.title || "");
          return words.every((w) => foldedTitle.includes(w));
        })
        .slice(0, 6);

      const hasExactMatch =
        foldedExact.length > 0 &&
        state.notes.some(
          (n) =>
            n.deletedAt == null &&
            normalizeWikilinkKey(n.title || "") === foldedExact,
        );
      const showCreate = rawQuery.length > 0 && !hasExactMatch;

      if (matches.length === 0 && !showCreate) {
        close();
        return;
      }

      listEl.replaceChildren();
      optionButtons = [];
      optionActions = [];

      const itemsWrap = h("div", { class: "notes-wikilink-items" });
      for (const candidate of matches) {
        const idx = optionButtons.length;
        const dateText = formatShortLinkDate(
          candidate.startLocal ?? "",
          candidate.start,
        );
        const opt = h(
          "button",
          {
            type: "button",
            role: "option",
            tabindex: "-1",
            class: "notes-wikilink-option",
            "data-wikilink-option-id": candidate.id,
          },
          h("span", {
            class: "notes-wikilink-option-title",
            text: candidate.title?.trim() || t("(no title)"),
          }),
          dateText
            ? h("span", {
                class: "notes-wikilink-option-date",
                text: dateText,
              })
            : "",
        ) as HTMLButtonElement;
        const action: AcAction = { kind: "existing", note: candidate };
        opt.addEventListener("mousedown", (e) => {
          e.preventDefault();
        });
        opt.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          selectAction(action);
        });
        opt.addEventListener("mouseenter", () => {
          activeIdx = idx;
          listbox.setActiveOption(opt);
        });
        optionButtons.push(opt);
        optionActions.push(action);
        itemsWrap.append(opt);
      }
      if (matches.length > 0) {
        listEl.append(itemsWrap);
      }

      if (showCreate) {
        const idx = optionButtons.length;
        const createOpt = h(
          "button",
          {
            type: "button",
            role: "option",
            tabindex: "-1",
            class: "notes-wikilink-option notes-wikilink-create",
            "data-wikilink-create": rawQuery,
          },
          h("span", { text: `+ Criar nota "${rawQuery}"` }),
        ) as HTMLButtonElement;
        const action: AcAction = { kind: "create", title: rawQuery };
        createOpt.addEventListener("mousedown", (e) => {
          e.preventDefault();
        });
        createOpt.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          selectAction(action);
        });
        createOpt.addEventListener("mouseenter", () => {
          activeIdx = idx;
          listbox.setActiveOption(createOpt);
        });
        optionButtons.push(createOpt);
        optionActions.push(action);
        listEl.append(
          h(
            "div",
            {
              class:
                matches.length > 0
                  ? "notes-wikilink-footer has-divider"
                  : "notes-wikilink-footer",
            },
            createOpt,
          ),
        );
      }

      const coords = measureTextareaCaret(textarea, caret);
      popover.style.top = `${Math.max(24, coords.top)}px`;
      popover.style.left = `${Math.max(0, Math.min(coords.left, 260))}px`;

      open = true;
      popover.hidden = false;
      popover.removeAttribute("hidden");
      activeIdx = 0;
      listbox.setExpanded(true);
      listbox.syncOptions(0);
    };

    const onInput = () => refresh();
    const onClick = () => refresh();
    const onKeyup = (e: KeyboardEvent) => {
      if (
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight" ||
        e.key === "Home" ||
        e.key === "End"
      ) {
        refresh();
      }
    };

    textarea.addEventListener("input", onInput);
    textarea.addEventListener("click", onClick);
    textarea.addEventListener("keyup", onKeyup);

    const handleKeydown = (e: KeyboardEvent): boolean => {
      if (!open || optionButtons.length === 0) return false;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        activeIdx = (activeIdx + 1) % optionButtons.length;
        listbox.setActiveOption(optionButtons[activeIdx]);
        return true;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        activeIdx =
          (activeIdx - 1 + optionButtons.length) % optionButtons.length;
        listbox.setActiveOption(optionButtons[activeIdx]);
        return true;
      }
      if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
        const chosen = optionActions[activeIdx];
        if (chosen) {
          e.preventDefault();
          selectAction(chosen);
          return true;
        }
      }
      if (e.key === "Escape") {
        e.preventDefault();
        close();
        return true;
      }
      return false;
    };

    const destroy = () => {
      close();
      listbox.destroy();
      textarea.removeEventListener?.("input", onInput);
      textarea.removeEventListener?.("click", onClick);
      textarea.removeEventListener?.("keyup", onKeyup);
      popover.remove?.();
    };

    return { handleKeydown, close, destroy };
  }

  function openLinkedNote(targetId: string): void {
    selected = targetId;
    showPersonas = false;
    replyToId = null;
    commentError = "";
    resetInlineEditors();
    drawList();
    if (fullNotes.has(targetId) && noteRelations.has(targetId)) {
      selectionToken++;
      drawDetail();
      focusDetailHeading();
    } else {
      drawDetail();
      focusDetailHeading();
      void loadSelectedNote(targetId).then(() => {
        if (!left && selected === targetId) {
          focusDetailHeading();
        }
      });
    }
  }

  async function runLinkNote(
    sourceId: string,
    targetId: string,
  ): Promise<void> {
    if (linkBusy) return;
    const wasInDetail = detail.contains(document.activeElement as Node | null);
    linkBusy = true;
    actionError = "";
    try {
      const updated = await FlowBridge.linkNote(sourceId, targetId);
      if (left) return;
      linkPickerOpen = false;
      linkPickerQuery = "";
      mergeNoteIntoState(sourceId, updated);
      noteRelations.delete(sourceId);
      noteRelations.delete(targetId);
      await loadSelectedNote(sourceId);
      if (wasInDetail || document.activeElement === document.body) {
        focusLinkTriggerOrHeading();
      }
      announce("Nota vinculada.", { politeness: "polite" });
    } catch (err) {
      if (!left) {
        actionError = userErrorText(err, "Não foi possível vincular a nota.", {
          context: "hub.notes.link",
        });
        drawDetail();
      }
    } finally {
      linkBusy = false;
    }
  }

  async function runUnlinkNote(
    sourceId: string,
    targetId: string,
  ): Promise<void> {
    if (linkBusy) return;
    const wasInDetail = detail.contains(document.activeElement as Node | null);
    linkBusy = true;
    actionError = "";
    try {
      const updated = await FlowBridge.unlinkNote(sourceId, targetId);
      if (left) return;
      mergeNoteIntoState(sourceId, updated);
      noteRelations.delete(sourceId);
      noteRelations.delete(targetId);
      await loadSelectedNote(sourceId);
      if (wasInDetail || document.activeElement === document.body) {
        focusLinkTriggerOrHeading();
      }
      announce("Vínculo removido.", { politeness: "polite" });
    } catch (err) {
      if (!left) {
        actionError = userErrorText(
          err,
          "Não foi possível remover o vínculo.",
          {
            context: "hub.notes.unlink",
          },
        );
        drawDetail();
      }
    } finally {
      linkBusy = false;
    }
  }

  function renderConnections(note: Note, isTrashed = false): HTMLElement {
    const rel = noteRelations.get(note.id);
    const linkedNotes: NoteLinkRef[] = rel?.linkedNotes ?? [];
    const backlinks: NoteLinkRef[] = rel?.backlinks ?? [];
    const linkedIds = new Set<string>([
      ...(note.linkedNoteIds ?? []),
      ...linkedNotes.map((r) => r.id),
    ]);
    const summaryById = new Map(state.notes.map((n) => [n.id, n]));

    const section = h("section", {
      class: "notes-connections",
      "aria-label": "Conexões",
    });
    section.append(
      h("h3", { class: "notes-connections-title", text: "Conexões" }),
    );

    const grid = h("div", { class: "notes-connections-grid" });

    // Left column: Relacionadas (outgoing)
    const outgoingCol = h("div", { class: "notes-connections-col" });
    let trigger: HTMLButtonElement | null = null;
    if (!isTrashed) {
      trigger = disclosureButton({
        expanded: linkPickerOpen,
        controls: null,
        attrs: {
          class: "hub-btn notes-link-trigger",
          "data-focus-key": "notes-link-trigger",
        },
        children: [icon("link"), h("span", { text: "Vincular nota" })],
      });
      trigger.disabled = linkBusy;
      trigger.addEventListener("click", () => {
        linkPickerOpen = !linkPickerOpen;
        if (!linkPickerOpen) linkPickerQuery = "";
        drawDetail();
        if (linkPickerOpen) {
          const searchEl = detail.querySelector(
            ".notes-link-search",
          ) as HTMLInputElement | null;
          searchEl?.focus?.();
        }
      });
    }

    outgoingCol.append(
      h(
        "div",
        { class: "notes-connections-head" },
        h("h4", {
          class: "notes-connections-heading",
          text: `Relacionadas (${linkedNotes.length})`,
        }),
        trigger,
      ),
    );

    if (!isTrashed && linkPickerOpen && trigger) {
      const pickerTrigger = trigger;
      const picker = h("div", {
        class: "notes-link-picker",
        role: "region",
        "aria-label": "Vincular nota",
      });
      setExpanded(pickerTrigger, true, {
        controls: picker,
        controlsIdPrefix: "notes-link-picker",
      });
      const searchInput = h("input", {
        type: "search",
        class: "hub-input notes-link-search",
        placeholder: "Buscar nota pelo título…",
        "aria-label": "Buscar nota pelo título",
      }) as HTMLInputElement;
      searchInput.value = linkPickerQuery;

      const candidatesEl = h("div", {
        class: "notes-link-candidates",
      });
      const emptyEl = h("p", {
        class: "notes-link-empty",
      });
      emptyEl.hidden = true;

      const listbox = wireListbox({
        listbox: candidatesEl,
        input: searchInput,
        label: "Notas disponíveis para vincular",
        expanded: true,
        autocomplete: "list",
        optionIdPrefix: "notes-link-opt",
      });

      const getMatches = () => {
        const words = foldSearch(linkPickerQuery).split(/\s+/).filter(Boolean);
        return state.notes.filter((candidate) => {
          if (
            candidate.deletedAt != null ||
            candidate.id === note.id ||
            linkedIds.has(candidate.id)
          ) {
            return false;
          }
          if (words.length === 0) return true;
          const foldedTitle = foldSearch(candidate.title || "");
          return words.every((w) => foldedTitle.includes(w));
        });
      };

      let activeIdx = -1;
      let renderedOptions: HTMLButtonElement[] = [];
      let renderedMatches: ReturnType<typeof getMatches> = [];

      const closePicker = (restoreFocus: boolean) => {
        listbox.destroy();
        setExpanded(pickerTrigger, false, { controls: null });
        linkPickerOpen = false;
        linkPickerQuery = "";
        drawDetail();
        if (restoreFocus) {
          focusLinkTriggerOrHeading();
        }
      };

      const renderCandidatesContent = () => {
        renderedOptions = [];
        const matches = getMatches();
        renderedMatches = matches.slice(0, 8);
        if (renderedMatches.length === 0) {
          activeIdx = -1;
          candidatesEl.hidden = true;
          emptyEl.hidden = false;
          emptyEl.textContent = linkPickerQuery.trim()
            ? "Nenhuma nota encontrada."
            : "Nenhuma nota disponível para vincular.";
          listbox.syncOptions(-1);
          return;
        }
        emptyEl.hidden = true;
        emptyEl.textContent = "";
        candidatesEl.hidden = false;
        for (const [idx, candidate] of renderedMatches.entries()) {
          const titleWrap = h(
            "span",
            { class: "notes-link-name-wrap" },
            h("span", {
              class: "notes-link-name",
              text: candidate.title?.trim() || t("(no title)"),
            }),
          );
          if (candidate.review === "archived") {
            titleWrap.append(
              h("span", { class: "notes-link-badge", text: "Arquivada" }),
            );
          }
          const dateText = formatShortLinkDate(
            candidate.startLocal ?? "",
            candidate.start,
          );
          const opt = h(
            "button",
            {
              type: "button",
              role: "option",
              tabindex: "-1",
              class: "notes-link-candidate",
              "data-link-candidate-id": candidate.id,
            },
            titleWrap,
            dateText
              ? h("span", { class: "notes-link-date", text: dateText })
              : "",
          ) as HTMLButtonElement;
          opt.disabled = linkBusy;
          opt.addEventListener("click", () => {
            void runLinkNote(note.id, candidate.id);
          });
          opt.addEventListener("mouseenter", () => {
            activeIdx = idx;
            listbox.setActiveOption(opt);
          });
          renderedOptions.push(opt);
          candidatesEl.append(opt);
        }
        activeIdx = 0;
        listbox.syncOptions(0);
      };
      const renderCandidates = () =>
        redrawPreservingFocus(candidatesEl, renderCandidatesContent, {
          fallback: () => searchInput,
        });

      searchInput.addEventListener("input", () => {
        linkPickerQuery = searchInput.value;
        renderCandidates();
      });
      searchInput.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          closePicker(true);
        } else if (e.key === "ArrowDown") {
          if (renderedOptions.length === 0) return;
          e.preventDefault();
          activeIdx = (activeIdx + 1) % renderedOptions.length;
          listbox.setActiveOption(renderedOptions[activeIdx]);
        } else if (e.key === "ArrowUp") {
          if (renderedOptions.length === 0) return;
          e.preventDefault();
          activeIdx =
            (activeIdx - 1 + renderedOptions.length) % renderedOptions.length;
          listbox.setActiveOption(renderedOptions[activeIdx]);
        } else if (e.key === "Home") {
          if (renderedOptions.length === 0) return;
          e.preventDefault();
          activeIdx = 0;
          listbox.setActiveOption(renderedOptions[0]);
        } else if (e.key === "End") {
          if (renderedOptions.length === 0) return;
          e.preventDefault();
          activeIdx = renderedOptions.length - 1;
          listbox.setActiveOption(renderedOptions[activeIdx]);
        } else if (e.key === "Enter") {
          const chosen = renderedMatches[Math.max(activeIdx, 0)];
          if (chosen) {
            e.preventDefault();
            void runLinkNote(note.id, chosen.id);
          }
        }
      });

      renderCandidates();
      picker.append(searchInput, candidatesEl, emptyEl);
      outgoingCol.append(picker);
    }

    const outgoingList = h("div", { class: "notes-link-list" });
    if (linkedNotes.length === 0) {
      outgoingList.append(
        h("p", {
          class: "notes-link-empty",
          text: "Nenhuma nota vinculada.",
        }),
      );
    } else {
      for (const ref of linkedNotes) {
        const row = h("div", {
          class: "notes-link-row",
          "data-linked-id": ref.id,
        });
        if (ref.missing) {
          row.append(
            h(
              "div",
              { class: "notes-link-open notes-link-missing" },
              h("span", {
                class: "notes-link-name",
                text: "Nota removida",
              }),
            ),
          );
        } else {
          const displayTitle = ref.title?.trim() || t("(no title)");
          const titleWrap = h(
            "span",
            { class: "notes-link-name-wrap" },
            h("span", { class: "notes-link-name", text: displayTitle }),
          );
          if (ref.review === "archived") {
            titleWrap.append(
              h("span", { class: "notes-link-badge", text: "Arquivada" }),
            );
          }
          const dateText = formatShortLinkDate(
            ref.startLocal,
            summaryById.get(ref.id)?.start,
          );
          const openBtn = h(
            "button",
            {
              type: "button",
              class: "notes-link-open",
              "data-focus-key": `notes-link-open-${ref.id}`,
              onclick: () => openLinkedNote(ref.id),
            },
            titleWrap,
            dateText
              ? h("span", { class: "notes-link-date", text: dateText })
              : "",
          );
          row.append(openBtn);
        }

        if (!isTrashed) {
          const unlinkLabel = ref.missing
            ? "Desvincular nota removida"
            : `Desvincular ${ref.title?.trim() || "nota"}`;
          const unlinkBtn = h("button", {
            type: "button",
            class: "hub-icon notes-unlink-btn",
            "data-focus-key": `notes-unlink-${ref.id}`,
            title: "Desvincular",
            "aria-label": unlinkLabel,
            onclick: () => void runUnlinkNote(note.id, ref.id),
          }) as HTMLButtonElement;
          unlinkBtn.disabled = linkBusy;
          unlinkBtn.append(icon("linkOff"));
          row.append(unlinkBtn);
        }
        outgoingList.append(row);
      }
    }
    outgoingCol.append(outgoingList);

    // Right column: Referenciada em (incoming backlinks)
    const backlinksCol = h("div", { class: "notes-connections-col" });
    backlinksCol.append(
      h(
        "div",
        { class: "notes-connections-head" },
        h("h4", {
          class: "notes-connections-heading",
          text: `Referenciada em (${backlinks.length})`,
        }),
      ),
    );
    const backlinksList = h("div", { class: "notes-link-list" });
    if (backlinks.length === 0) {
      backlinksList.append(
        h("p", {
          class: "notes-link-empty",
          text: "Nenhuma referência recebida.",
        }),
      );
    } else {
      for (const ref of backlinks) {
        const displayTitle = ref.title?.trim() || t("(no title)");
        const titleWrap = h(
          "span",
          { class: "notes-link-name-wrap" },
          h("span", { class: "notes-link-name", text: displayTitle }),
        );
        if (ref.review === "archived") {
          titleWrap.append(
            h("span", { class: "notes-link-badge", text: "Arquivada" }),
          );
        }
        const dateText = formatShortLinkDate(
          ref.startLocal,
          summaryById.get(ref.id)?.start,
        );
        const btn = h(
          "button",
          {
            type: "button",
            class: "notes-link-row notes-backlink-btn",
            "data-backlink-id": ref.id,
            onclick: () => openLinkedNote(ref.id),
          },
          h(
            "span",
            { class: "notes-link-open" },
            titleWrap,
            dateText
              ? h("span", { class: "notes-link-date", text: dateText })
              : "",
          ),
          h("span", { class: "notes-backlink-arrow" }, icon("arrowRight")),
        );
        backlinksList.append(btn);
      }
    }
    backlinksCol.append(backlinksList);

    grid.append(outgoingCol, backlinksCol);
    section.append(grid);
    return section;
  }

  let todoTaskError = "";

  /** Manter / Arquivar / Restaurar / Enviar: só atualiza a tela com o que o disco confirmou. */
  async function runReview(id: string, action: ReviewAction): Promise<void> {
    if (reviewBusy) return;
    reviewBusy = true;
    actionError = "";
    try {
      const next = await FlowBridge.setNoteReview(id, action);
      mergeNoteIntoState(id, next);
    } catch (err) {
      actionError = userErrorText(
        err,
        "Não foi possível atualizar a revisão da nota.",
        { context: "hub.notes.review" },
      );
    } finally {
      reviewBusy = false;
      if (!left) {
        drawList();
        drawDetail();
      }
    }
  }

  /** Cria a tarefa uma única vez: o botão fica travado até a resposta; erro mantém a nota pendente. */
  async function confirmTask(draft: {
    id: string;
    title: string;
    busy: boolean;
    error: string;
  }): Promise<void> {
    if (draft.busy) return;
    draft.busy = true;
    draft.error = "";
    drawDetail();
    try {
      const next = await FlowBridge.noteToTask(draft.id, draft.title);
      mergeNoteIntoState(draft.id, next);
      taskDraft = null;
    } catch (err) {
      draft.busy = false;
      draft.error = userErrorText(
        err,
        "Não foi possível criar a tarefa a partir da nota.",
        { context: "hub.notes.noteToTask" },
      );
    }
    if (!left) {
      drawList();
      drawDetail();
    }
  }

  function convertTodo(noteId: string, todoId: string): void {
    todoTaskError = "";
    FlowBridge.convertTodoToTask(noteId, todoId).catch((err) => {
      todoTaskError = userErrorText(
        err,
        "Não foi possível transformar o item em tarefa.",
        { context: "hub.notes.convertTodo" },
      );
      drawDetail();
    });
  }

  async function runInlineEdit(
    action: () => Promise<Note>,
    onSuccess: () => void,
  ): Promise<void> {
    if (savingEdit) return;
    savingEdit = true;
    inlineEditError = "";
    try {
      const updated = await action();
      onSuccess();
      applyUpdatedNote(updated);
    } catch (err) {
      inlineEditError = userErrorText(
        err,
        "Não foi possível salvar a edição da nota.",
        { context: "hub.notes.inlineEdit" },
      );
      if (!left) drawDetail();
    } finally {
      savingEdit = false;
    }
  }

  function resolveNoteTemplateId(note: Note): string {
    const picked =
      selectedTemplateByNote.get(note.id) ?? note.templateId ?? "default";
    return templates.some((tpl) => tpl.id === picked)
      ? picked
      : (templates[0]?.id ?? "default");
  }

  function triggerSummarize(note: Note, confirmed = false): void {
    if (note.summaryEdited && !confirmed) {
      confirmRegenerateNoteId = note.id;
      drawDetail();
      return;
    }
    confirmRegenerateNoteId = null;
    const tplId = resolveNoteTemplateId(note);
    const extra = (customInstructionByNote.get(note.id) ?? "").trim();
    void FlowBridge.summarize(note.id, tplId, extra || null);
    drawDetail();
  }

  function buildTemplateManager(): HTMLElement {
    const panel = h("div", {
      class: "notes-templates-panel",
      role: "region",
      "aria-label": "Modelos de resumo",
    });
    const list = h("div", { class: "notes-templates-list" });
    for (const tpl of templates) {
      const rowActions = h("div", { class: "notes-template-row-actions" });
      if (!tpl.builtin) {
        rowActions.append(
          button(
            "Editar",
            () => {
              templateForm = {
                id: tpl.id,
                name: tpl.name,
                description: tpl.description,
                instructions: tpl.instructions,
              };
              templateError = "";
              drawDetail();
            },
            "",
            true,
          ),
          button(
            "Excluir",
            async () => {
              if (templateBusy) return;
              templateBusy = true;
              templateError = "";
              try {
                templates = await FlowBridge.deleteNoteTemplate(tpl.id);
                if (templateForm.id === tpl.id) {
                  templateForm = {
                    id: null,
                    name: "",
                    description: "",
                    instructions: "",
                  };
                }
              } catch (err) {
                templateError = userErrorText(
                  err,
                  "Não foi possível remover o modelo de resumo.",
                  { context: "hub.notes.deleteTemplate" },
                );
              } finally {
                templateBusy = false;
                if (!left) drawDetail();
              }
            },
            "danger",
            true,
          ),
        );
      } else {
        rowActions.append(
          h("span", { class: "notes-template-tag", text: "Padrão" }),
        );
      }
      list.append(
        h(
          "div",
          { class: "notes-template-row" },
          h(
            "div",
            { class: "notes-template-meta" },
            h("strong", { text: tpl.name }),
            tpl.description
              ? h("span", {
                  class: "notes-template-desc",
                  text: tpl.description,
                })
              : null,
          ),
          rowActions,
        ),
      );
    }

    const nameInput = h("input", {
      class: "hub-input",
      type: "text",
      placeholder: "Nome do modelo (ex.: Discovery Cliente)",
      "aria-label": "Nome do modelo",
    }) as HTMLInputElement;
    nameInput.value = templateForm.name;
    nameInput.addEventListener("input", () => {
      templateForm.name = nameInput.value;
    });

    const descInput = h("input", {
      class: "hub-input",
      type: "text",
      placeholder: "Descrição curta opcional",
      "aria-label": "Descrição do modelo",
    }) as HTMLInputElement;
    descInput.value = templateForm.description;
    descInput.addEventListener("input", () => {
      templateForm.description = descInput.value;
    });

    const instrInput = h("textarea", {
      class: "hub-input notes-template-textarea",
      rows: "3",
      placeholder:
        "Instruções para a IA (ex.: Foque em dores relatadas, riscos e próximos passos).",
      "aria-label": "Instruções do modelo",
    }) as HTMLTextAreaElement;
    instrInput.value = templateForm.instructions;
    instrInput.addEventListener("input", () => {
      templateForm.instructions = instrInput.value;
    });

    const saveTplBtn = button(
      templateBusy
        ? "Salvando…"
        : templateForm.id
          ? "Atualizar modelo"
          : "Criar modelo",
      async () => {
        if (templateBusy) return;
        templateBusy = true;
        templateError = "";
        drawDetail();
        try {
          templates = await FlowBridge.saveNoteTemplate({
            id: templateForm.id,
            name: templateForm.name,
            description: templateForm.description,
            instructions: templateForm.instructions,
          });
          templateForm = {
            id: null,
            name: "",
            description: "",
            instructions: "",
          };
        } catch (err) {
          templateError = userErrorText(
            err,
            "Não foi possível salvar o modelo de resumo.",
            { context: "hub.notes.saveTemplate" },
          );
        } finally {
          templateBusy = false;
          if (!left) drawDetail();
        }
      },
      "primary",
      true,
    );
    saveTplBtn.disabled = templateBusy;

    const formActions = h("div", { class: "notes-inline-actions" });
    if (templateForm.id) {
      formActions.append(
        button(
          "Cancelar edição",
          () => {
            templateForm = {
              id: null,
              name: "",
              description: "",
              instructions: "",
            };
            templateError = "";
            drawDetail();
          },
          "",
          true,
        ),
      );
    }
    formActions.append(saveTplBtn);

    panel.append(
      h(
        "div",
        { class: "notes-templates-head" },
        h("span", { class: "hub-label", text: "Modelos de resumo" }),
        button(
          "Fechar",
          () => {
            showTemplatesManager = false;
            templateError = "";
            drawDetail();
          },
          "",
          true,
        ),
      ),
      list,
      h(
        "div",
        { class: "notes-template-form" },
        h("div", {
          class: "hub-label",
          text: templateForm.id
            ? "Editar modelo personalizado"
            : "Novo modelo personalizado",
        }),
        nameInput,
        descInput,
        instrInput,
        templateError
          ? alertBanner({
              class: "hub-warn",
              text: templateError,
              dedupeKey: "notes:template-error",
            })
          : null,
        formActions,
      ),
    );
    return panel;
  }

  function buildSummaryFooter(
    note: Note,
    busy: boolean,
    empty: boolean,
  ): HTMLElement {
    const wrap = h("div", { class: "notes-summary-foot-wrap" });

    if (confirmRegenerateNoteId === note.id) {
      const confirmText =
        "Você editou este resumo manualmente. Regerar vai substituir suas alterações.";
      wrap.append(
        alertBanner(
          { class: "hub-warn notes-confirm-banner", silent: true },
          h("span", {
            class: "notes-confirm-text",
            text: confirmText,
          }),
          button(
            "Substituir resumo",
            () => triggerSummarize(note, true),
            "primary",
            true,
          ),
          button(
            "Cancelar",
            () => {
              confirmRegenerateNoteId = null;
              drawDetail();
            },
            "",
            true,
          ),
        ),
      );
      announce(confirmText, { politeness: "assertive" });
    }

    const activeTemplateId = resolveNoteTemplateId(note);
    const tplSelect = h("select", {
      class: "hub-input notes-template-select",
      "aria-label": "Modelo de resumo",
    }) as HTMLSelectElement;
    for (const tpl of templates) {
      const opt = h("option", {
        value: tpl.id,
        text: tpl.name,
      }) as HTMLOptionElement;
      if (tpl.id === activeTemplateId) opt.selected = true;
      tplSelect.append(opt);
    }
    tplSelect.value = activeTemplateId;
    tplSelect.addEventListener("change", () => {
      selectedTemplateByNote.set(note.id, tplSelect.value);
    });

    const extraInput = h("input", {
      class: "hub-input notes-custom-instruction",
      type: "text",
      placeholder: "Instrução extra opcional…",
      "aria-label": "Instrução extra opcional",
    }) as HTMLInputElement;
    extraInput.value = customInstructionByNote.get(note.id) ?? "";
    extraInput.addEventListener("input", () => {
      customInstructionByNote.set(note.id, extraInput.value);
    });
    extraInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !busy) {
        e.preventDefault();
        triggerSummarize(note);
      }
    });

    const regenBtn = button(
      busy ? "Gerando resumo…" : empty ? "Gerar resumo" : "Regerar resumo",
      () => triggerSummarize(note),
      empty ? "primary" : "",
      true,
    );
    regenBtn.disabled = busy;

    const manageBtn = button(
      "Modelos",
      () => {
        showTemplatesManager = !showTemplatesManager;
        templateError = "";
        drawDetail();
      },
      "",
      true,
    );
    manageBtn.classList.add("notes-templates-toggle");
    manageBtn.setAttribute("aria-expanded", String(showTemplatesManager));

    wrap.append(
      h(
        "div",
        { class: "notes-summary-foot" },
        tplSelect,
        extraInput,
        regenBtn,
        manageBtn,
      ),
    );
    if (showTemplatesManager) {
      wrap.append(buildTemplateManager());
    }
    return wrap;
  }

  function summary(note: Note, isTrashed = false): HTMLElement {
    const el = h("div", { class: "notes-summary" });
    const busy = state.working.includes(note.id);
    const hasStructured =
      Boolean(note.summary) ||
      note.keyPoints.length > 0 ||
      note.todos.length > 0;

    if (!isTrashed && inlineEditError) {
      el.append(
        alertBanner({
          class: "hub-warn",
          text: inlineEditError,
          dedupeKey: `notes:inline-edit-error:${note.id}`,
        }),
      );
    }

    // ── Resumo paragraph (inline editable when active, read-only when trashed) ──
    const summaryBlock = h(
      "div",
      { class: "notes-section-block" },
      h("h2", { class: "hub-label", text: "Resumo" }),
    );
    if (!isTrashed && editingSummaryNoteId === note.id) {
      const textarea = h("textarea", {
        class: "notes-inline-textarea",
        rows: "4",
        "aria-label": "Editar resumo",
      }) as HTMLTextAreaElement;
      textarea.value = summaryDraft;
      const textareaField = h(
        "div",
        { class: "notes-wikilink-field" },
        textarea,
      );
      const summaryWikilinkAc = attachWikilinkAutocomplete({
        textarea,
        host: textareaField,
        excludeNoteId: note.id,
        onValueChange: (val) => {
          summaryDraft = val;
        },
      });
      textarea.addEventListener("input", () => {
        summaryDraft = textarea.value;
      });
      const commitSummary = () => {
        summaryWikilinkAc.close();
        void runInlineEdit(
          () => FlowBridge.updateNoteSummary(note.id, summaryDraft),
          () => {
            editingSummaryNoteId = null;
            summaryDraft = "";
          },
        );
      };
      const cancelSummary = () => {
        summaryWikilinkAc.close();
        editingSummaryNoteId = null;
        summaryDraft = "";
        inlineEditError = "";
        drawDetail();
      };
      textarea.addEventListener("keydown", (e) => {
        if (summaryWikilinkAc.handleKeydown(e)) return;
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          commitSummary();
        } else if (e.key === "Escape") {
          e.preventDefault();
          cancelSummary();
        }
      });
      summaryBlock.append(
        h(
          "div",
          { class: "notes-inline-editor" },
          textareaField,
          h(
            "div",
            { class: "notes-inline-actions" },
            button("Cancelar", cancelSummary, "", true),
            button("Salvar", commitSummary, "primary", true),
          ),
        ),
      );
      queueMicrotask(() => textarea.focus?.());
    } else {
      const openSummaryEditor = () => {
        editingSummaryNoteId = note.id;
        summaryDraft =
          note.summary ??
          (hasStructured ? "" : note.lines.map((l) => l.text).join("\n"));
        inlineEditError = "";
        drawDetail();
      };
      const displayText =
        note.summary ||
        (!hasStructured ? note.lines.map((l) => l.text).join("\n") : "");
      if (isTrashed) {
        const prose = displayText
          ? h(
              "p",
              {
                class: "notes-summary-prose notes-readonly-prose",
              },
              ...renderTextWithWikilinks(displayText, note, true),
            )
          : h("div", {
              class: "hub-note",
              text: "Sem resumo disponível.",
            });
        summaryBlock.append(h("div", { class: "notes-summary-view" }, prose));
      } else {
        const prose = displayText
          ? h(
              "p",
              {
                class: "notes-summary-prose",
                title: "Clique para editar o resumo",
              },
              ...renderTextWithWikilinks(displayText, note),
            )
          : h("div", {
              class: "hub-note",
              text: busy
                ? "Gerando resumo…"
                : "Ainda sem resumo automático. Clique para escrever ou gere com um modelo abaixo.",
            });
        prose.addEventListener("click", openSummaryEditor);
        const editBtn = iconButton(
          "pencil",
          "Editar resumo",
          openSummaryEditor,
        );
        editBtn.classList.add("notes-row-edit-btn");
        summaryBlock.append(
          h("div", { class: "notes-summary-view" }, prose, editBtn),
        );
      }
    }
    el.append(summaryBlock);

    // ── Pontos principais (inline editable + add/remove when active) ───────
    if (!isTrashed || note.keyPoints.length > 0) {
      const pointsBlock = h(
        "div",
        { class: "notes-section-block" },
        h("h2", { class: "hub-label", text: "Pontos principais" }),
      );
      if (note.keyPoints.length > 0) {
        const ul = h("ul", { class: "notes-points" });
        note.keyPoints.forEach((p, idx) => {
          if (
            !isTrashed &&
            editingPoint &&
            editingPoint.noteId === note.id &&
            editingPoint.index === idx
          ) {
            const input = h("input", {
              class: "hub-input notes-point-input",
              type: "text",
              "aria-label": "Editar ponto principal",
            }) as HTMLInputElement;
            input.value = editingPoint.draft;
            input.addEventListener("input", () => {
              if (editingPoint) editingPoint.draft = input.value;
            });
            const commitPoint = () => {
              const next = [...note.keyPoints];
              const val = (editingPoint?.draft ?? "").trim();
              if (val) next[idx] = val;
              else next.splice(idx, 1);
              void runInlineEdit(
                () => FlowBridge.updateNoteKeyPoints(note.id, next),
                () => {
                  editingPoint = null;
                },
              );
            };
            const removePoint = () => {
              const next = note.keyPoints.filter((_, i) => i !== idx);
              void runInlineEdit(
                () => FlowBridge.updateNoteKeyPoints(note.id, next),
                () => {
                  editingPoint = null;
                },
              );
            };
            const cancelPoint = () => {
              editingPoint = null;
              inlineEditError = "";
              drawDetail();
            };
            input.addEventListener("keydown", (e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitPoint();
              } else if (e.key === "Escape") {
                e.preventDefault();
                cancelPoint();
              }
            });
            ul.append(
              h(
                "li",
                { class: "notes-point-row editing" },
                input,
                h(
                  "div",
                  { class: "notes-inline-actions" },
                  button("Remover", removePoint, "danger", true),
                  button("Cancelar", cancelPoint, "", true),
                  button("Salvar", commitPoint, "primary", true),
                ),
              ),
            );
            queueMicrotask(() => input.focus?.());
          } else if (isTrashed) {
            ul.append(
              h(
                "li",
                { class: "notes-point-row" },
                h("span", { class: "notes-point-dot" }),
                h(
                  "span",
                  { class: "notes-point-text" },
                  ...renderTextWithWikilinks(p, note, true),
                ),
              ),
            );
          } else {
            const openPoint = () => {
              editingPoint = { noteId: note.id, index: idx, draft: p };
              inlineEditError = "";
              drawDetail();
            };
            const textEl = h(
              "span",
              {
                class: "notes-point-text",
                title: "Clique para editar",
              },
              ...renderTextWithWikilinks(p, note),
            );
            textEl.addEventListener("click", openPoint);
            const editBtn = iconButton("pencil", "Editar ponto", openPoint);
            editBtn.classList.add("notes-row-edit-btn");
            ul.append(
              h(
                "li",
                { class: "notes-point-row" },
                h("span", { class: "notes-point-dot" }),
                textEl,
                editBtn,
              ),
            );
          }
        });
        pointsBlock.append(ul);
      }
      if (!isTrashed && addingPointNoteId === note.id) {
        const addInput = h("input", {
          class: "hub-input notes-point-input",
          type: "text",
          placeholder: "Escreva um ponto principal…",
          "aria-label": "Novo ponto principal",
        }) as HTMLInputElement;
        addInput.value = newPointDraft;
        addInput.addEventListener("input", () => {
          newPointDraft = addInput.value;
        });
        const commitNewPoint = () => {
          const val = newPointDraft.trim();
          if (!val) {
            addingPointNoteId = null;
            drawDetail();
            return;
          }
          void runInlineEdit(
            () =>
              FlowBridge.updateNoteKeyPoints(note.id, [...note.keyPoints, val]),
            () => {
              addingPointNoteId = null;
              newPointDraft = "";
            },
          );
        };
        const cancelNewPoint = () => {
          addingPointNoteId = null;
          newPointDraft = "";
          drawDetail();
        };
        addInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitNewPoint();
          } else if (e.key === "Escape") {
            e.preventDefault();
            cancelNewPoint();
          }
        });
        pointsBlock.append(
          h(
            "div",
            { class: "notes-inline-editor compact" },
            addInput,
            h(
              "div",
              { class: "notes-inline-actions" },
              button("Cancelar", cancelNewPoint, "", true),
              button("Adicionar", commitNewPoint, "primary", true),
            ),
          ),
        );
        queueMicrotask(() => addInput.focus?.());
      } else if (!isTrashed) {
        const addPointBtn = h("button", {
          type: "button",
          class: "notes-inline-add-btn",
          text: "+ Adicionar ponto",
          onclick: () => {
            addingPointNoteId = note.id;
            newPointDraft = "";
            inlineEditError = "";
            drawDetail();
          },
        });
        pointsBlock.append(addPointBtn);
      }
      el.append(pointsBlock);
    }

    // ── Ações / To-do (inline edit, add, delete, Virar tarefa when active) ──
    if (!isTrashed || note.todos.length > 0) {
      const todosBlock = h(
        "div",
        { class: "notes-section-block" },
        h("h2", { class: "hub-label", text: "Ações / To-do" }),
      );
      if (note.todos.length > 0) {
        const todosWrap = h("div", { class: "notes-todos" });
        for (const todo of note.todos) {
          if (
            !isTrashed &&
            editingTodo &&
            editingTodo.noteId === note.id &&
            editingTodo.todoId === todo.id
          ) {
            const textInput = h("input", {
              class: "hub-input",
              type: "text",
              placeholder: "Descrição da ação",
              "aria-label": "Editar texto da ação",
            }) as HTMLInputElement;
            textInput.value = editingTodo.text;
            textInput.addEventListener("input", () => {
              if (editingTodo) editingTodo.text = textInput.value;
            });
            const ownerInput = h("input", {
              class: "hub-input notes-todo-meta-input",
              type: "text",
              placeholder: "Responsável",
              "aria-label": "Responsável da ação",
            }) as HTMLInputElement;
            ownerInput.value = editingTodo.owner;
            ownerInput.addEventListener("input", () => {
              if (editingTodo) editingTodo.owner = ownerInput.value;
            });
            const dueInput = h("input", {
              class: "hub-input notes-todo-meta-input",
              type: "text",
              placeholder: "Prazo",
              "aria-label": "Prazo da ação",
            }) as HTMLInputElement;
            dueInput.value = editingTodo.due;
            dueInput.addEventListener("input", () => {
              if (editingTodo) editingTodo.due = dueInput.value;
            });

            const commitTodo = () => {
              if (!editingTodo) return;
              const { text, owner, due } = editingTodo;
              void runInlineEdit(
                () =>
                  FlowBridge.updateNoteTodo(
                    note.id,
                    todo.id,
                    text,
                    owner || null,
                    due || null,
                  ),
                () => {
                  editingTodo = null;
                },
              );
            };
            const removeTodo = () => {
              void runInlineEdit(
                () => FlowBridge.deleteNoteTodo(note.id, todo.id),
                () => {
                  editingTodo = null;
                },
              );
            };
            const cancelTodo = () => {
              editingTodo = null;
              inlineEditError = "";
              drawDetail();
            };
            for (const inp of [textInput, ownerInput, dueInput]) {
              inp.addEventListener("keydown", (e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitTodo();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelTodo();
                }
              });
            }
            todosWrap.append(
              h(
                "div",
                { class: "notes-inline-editor compact" },
                textInput,
                h(
                  "div",
                  { class: "notes-todo-meta-row" },
                  ownerInput,
                  dueInput,
                ),
                h(
                  "div",
                  { class: "notes-inline-actions" },
                  button("Excluir", removeTodo, "danger", true),
                  button("Cancelar", cancelTodo, "", true),
                  button("Salvar", commitTodo, "primary", true),
                ),
              ),
            );
            queueMicrotask(() => textInput.focus?.());
          } else if (isTrashed) {
            const extra = [todo.owner, todo.due].filter(Boolean).join(" · ");
            const bodySpan = h(
              "span",
              { class: "notes-todo-body" },
              h("span", {
                class: todo.done ? "notes-todo-text done" : "notes-todo-text",
                text: todo.text,
              }),
              extra ? h("div", { class: "who", text: extra }) : null,
            );
            todosWrap.append(
              h(
                "div",
                { class: "hub-todo notes-todo-row notes-todo-row-readonly" },
                h("span", {
                  class: todo.done
                    ? "notes-todo-readonly-dot done"
                    : "notes-todo-readonly-dot",
                  "aria-hidden": "true",
                }),
                bodySpan,
              ),
            );
          } else {
            const box = h("input", {
              type: "checkbox",
              "aria-label": `Concluir ${todo.text}`,
            }) as HTMLInputElement;
            box.checked = todo.done;
            box.addEventListener("change", () =>
              reportActionError(FlowBridge.toggleTodo(note.id, todo.id)),
            );
            const openTodo = () => {
              editingTodo = {
                noteId: note.id,
                todoId: todo.id,
                text: todo.text,
                owner: todo.owner ?? "",
                due: todo.due ?? "",
              };
              inlineEditError = "";
              drawDetail();
            };
            const extra = [todo.owner, todo.due].filter(Boolean).join(" · ");
            const linked = Boolean(todo.taskId);
            const virar = button(
              linked ? "Virou tarefa" : "Virar tarefa",
              () => convertTodo(note.id, todo.id),
              "",
              true,
            );
            virar.classList.add("notes-todo-task");
            virar.disabled = linked;
            const editBtn = iconButton("pencil", "Editar ação", openTodo);
            editBtn.classList.add("notes-row-edit-btn");
            const bodySpan = h(
              "span",
              {
                class: "notes-todo-body",
                title: "Clique para editar a ação",
              },
              h("span", {
                class: todo.done ? "notes-todo-text done" : "notes-todo-text",
                text: todo.text,
              }),
              extra ? h("div", { class: "who", text: extra }) : null,
            );
            bodySpan.addEventListener("click", openTodo);
            todosWrap.append(
              h(
                "div",
                { class: "hub-todo notes-todo-row" },
                box,
                bodySpan,
                editBtn,
                virar,
              ),
            );
          }
        }
        todosBlock.append(todosWrap);
        if (!isTrashed && todoTaskError)
          todosBlock.append(
            alertBanner({
              class: "hub-warn",
              text: todoTaskError,
              dedupeKey: `notes:todo-error:${note.id}`,
            }),
          );
      }

      if (!isTrashed && addingTodoNoteId === note.id) {
        const textInput = h("input", {
          class: "hub-input",
          type: "text",
          placeholder: "Nova ação…",
          "aria-label": "Texto da nova ação",
        }) as HTMLInputElement;
        textInput.value = newTodoText;
        textInput.addEventListener("input", () => {
          newTodoText = textInput.value;
        });
        const ownerInput = h("input", {
          class: "hub-input notes-todo-meta-input",
          type: "text",
          placeholder: "Responsável (opcional)",
          "aria-label": "Responsável da nova ação",
        }) as HTMLInputElement;
        ownerInput.value = newTodoOwner;
        ownerInput.addEventListener("input", () => {
          newTodoOwner = ownerInput.value;
        });
        const dueInput = h("input", {
          class: "hub-input notes-todo-meta-input",
          type: "text",
          placeholder: "Prazo (opcional)",
          "aria-label": "Prazo da nova ação",
        }) as HTMLInputElement;
        dueInput.value = newTodoDue;
        dueInput.addEventListener("input", () => {
          newTodoDue = dueInput.value;
        });
        const commitNewTodo = () => {
          const text = newTodoText.trim();
          if (!text) {
            addingTodoNoteId = null;
            drawDetail();
            return;
          }
          void runInlineEdit(
            () =>
              FlowBridge.addNoteTodo(
                note.id,
                text,
                newTodoOwner.trim() || null,
                newTodoDue.trim() || null,
              ),
            () => {
              addingTodoNoteId = null;
              newTodoText = "";
              newTodoOwner = "";
              newTodoDue = "";
            },
          );
        };
        const cancelNewTodo = () => {
          addingTodoNoteId = null;
          newTodoText = "";
          newTodoOwner = "";
          newTodoDue = "";
          drawDetail();
        };
        for (const inp of [textInput, ownerInput, dueInput]) {
          inp.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commitNewTodo();
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancelNewTodo();
            }
          });
        }
        todosBlock.append(
          h(
            "div",
            { class: "notes-inline-editor compact" },
            textInput,
            h("div", { class: "notes-todo-meta-row" }, ownerInput, dueInput),
            h(
              "div",
              { class: "notes-inline-actions" },
              button("Cancelar", cancelNewTodo, "", true),
              button("Adicionar", commitNewTodo, "primary", true),
            ),
          ),
        );
        queueMicrotask(() => textInput.focus?.());
      } else if (!isTrashed) {
        todosBlock.append(
          h("button", {
            type: "button",
            class: "notes-inline-add-btn",
            text: "+ Adicionar ação",
            onclick: () => {
              addingTodoNoteId = note.id;
              newTodoText = "";
              newTodoOwner = "";
              newTodoDue = "";
              inlineEditError = "";
              drawDetail();
            },
          }),
        );
      }
      el.append(todosBlock);
    }

    if (note.error) {
      el.append(
        alertBanner({
          class: "hub-warn",
          text: note.error,
          dedupeKey: `notes:body-error:${note.id}`,
        }),
      );
    }
    if (!isTrashed) {
      el.append(buildSummaryFooter(note, busy, !hasStructured));
    }
    return el;
  }

  function lineKey(line: NoteLine, index: number): string {
    return line.id || `idx:${index}`;
  }

  function speakersKey(note: Note): string {
    return note.speakers.map((s) => `${s.id}:${s.name}:${s.color}`).join("|");
  }

  function resolveSpeaker(
    note: Note,
    speakerId: string,
  ): { name: string; color: string; key: string } {
    const s = note.speakers.find((x) => x.id === speakerId);
    const name = s?.name ?? (speakerId === "me" ? t("Me") : t("Others"));
    const color = s
      ? speakerColor(s.color)
      : speakerId === "me"
        ? speakerColor(0)
        : speakerColor(1);
    return { name, color, key: `${name}|${color}` };
  }

  function isSlotConnected(slot: HTMLElement): boolean {
    return (
      (slot as { isConnected?: boolean }).isConnected ?? detail.contains(slot)
    );
  }

  function attachEventButton(slot: HTMLElement, lineText: string): void {
    if (slot.childNodes.length > 0) return;
    const open = button(
      "Virar evento",
      async () => {
        open.disabled = true;
        const p = await AgendaBridge.proposeText(lineText);
        open.disabled = false;
        if (left) return;
        if (!p.ok) {
          slot.append(alertBanner({ class: "hub-warn", text: p.error }));
          return;
        }
        redrawPreservingFocus(slot, () => {
          slot.append(
            proposalCard(p.value, (created) => {
              if (!created) {
                redrawPreservingFocus(
                  slot,
                  () => {
                    /* limpa proposta cancelada */
                  },
                  {
                    fallback: () =>
                      detail.querySelector(
                        ".notes-doc-title",
                      ) as HTMLElement | null,
                  },
                );
              }
            }),
          );
        });
      },
      "",
      true,
    );
    slot.append(open);
  }

  /**
   * J4.6: a frase com data ou hora ganha "Virar evento", que abre o mesmo cartão da agenda já
   * preenchido. O que for ambíguo fica vazio para o dono. Nada é criado sem o clique do cartão.
   */
  function markEventLines(
    note: Note,
    entries: { key: string; line: NoteLine; slot: HTMLElement }[],
  ): void {
    if (note.lines.length === 0 || note.lines.length > 300) return;
    let noteCache = eventDetectCache.get(note.id);
    if (!noteCache) {
      noteCache = new Map();
      eventDetectCache.set(note.id, noteCache);
    }
    const pending: {
      key: string;
      line: NoteLine;
      clipped: string;
      slot: HTMLElement;
    }[] = [];
    for (const entry of entries) {
      const clipped = entry.line.text.slice(0, 600);
      const cached = noteCache.get(entry.key);
      if (cached && cached.text === clipped) {
        if (cached.detected && isSlotConnected(entry.slot)) {
          attachEventButton(entry.slot, entry.line.text);
        }
      } else {
        pending.push({
          key: entry.key,
          line: entry.line,
          clipped,
          slot: entry.slot,
        });
      }
    }
    if (pending.length === 0) return;
    const targetCache = noteCache;
    void AgendaBridge.detect(pending.map((p) => p.clipped)).then((r) => {
      if (left || !r.ok) return;
      pending.forEach((p, i) => {
        const detected = Boolean(r.value[i]);
        targetCache.set(p.key, { text: p.clipped, detected });
        if (!detected || !isSlotConnected(p.slot)) return;
        attachEventButton(p.slot, p.line.text);
      });
    });
  }

  function buildLineEntry(
    note: Note,
    line: NoteLine,
    readOnly = false,
  ): LiveLineEntry {
    const sp = resolveSpeaker(note, line.speaker);
    const tsEl = h("span", { class: "ts", text: clock(line.start) });
    const whoEl = h("div", {
      class: "who",
      style: `color:${sp.color}`,
      text: sp.name,
    });
    const editable = !readOnly && note.status !== "recording";
    const isEditing =
      editable &&
      editingLine?.noteId === note.id &&
      editingLine.lineId === line.id;
    let saidEl: HTMLElement;
    let lineEditBtn: HTMLElement | null = null;
    if (isEditing && editingLine) {
      const textarea = h("textarea", {
        class: "notes-inline-textarea notes-line-textarea",
        rows: "2",
        "aria-label": "Editar trecho da transcrição",
      }) as HTMLTextAreaElement;
      textarea.value = editingLine.draft;
      const lineTextareaField = h(
        "div",
        { class: "notes-wikilink-field" },
        textarea,
      );
      const lineWikilinkAc = attachWikilinkAutocomplete({
        textarea,
        host: lineTextareaField,
        excludeNoteId: note.id,
        onValueChange: (val) => {
          if (editingLine) editingLine.draft = val;
        },
      });
      textarea.addEventListener("input", () => {
        if (editingLine) editingLine.draft = textarea.value;
      });
      const commitLine = () => {
        lineWikilinkAc.close();
        if (!editingLine) return;
        const nextText = editingLine.draft;
        void runInlineEdit(
          () => FlowBridge.updateNoteLine(note.id, line.id, nextText),
          () => {
            editingLine = null;
          },
        );
      };
      const cancelLine = () => {
        lineWikilinkAc.close();
        editingLine = null;
        inlineEditError = "";
        drawDetail();
      };
      textarea.addEventListener("keydown", (e) => {
        if (lineWikilinkAc.handleKeydown(e)) return;
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          commitLine();
        } else if (e.key === "Escape") {
          e.preventDefault();
          cancelLine();
        }
      });
      saidEl = h(
        "div",
        { class: "notes-inline-editor compact" },
        lineTextareaField,
        h(
          "div",
          { class: "notes-inline-actions" },
          button("Cancelar", cancelLine, "", true),
          button("Salvar", commitLine, "primary", true),
        ),
      );
      queueMicrotask(() => textarea.focus?.());
    } else {
      saidEl = h(
        "div",
        {
          class: editable ? "said notes-line-editable" : "said",
          title: editable ? "Clique para editar o trecho" : "",
        },
        ...renderTextWithWikilinks(line.text, note, readOnly),
      );
      if (editable && line.id) {
        const openLineEditor = () => {
          editingLine = { noteId: note.id, lineId: line.id, draft: line.text };
          inlineEditError = "";
          drawDetail();
        };
        saidEl.addEventListener("click", openLineEditor);
        lineEditBtn = iconButton(
          "pencil",
          "Editar trecho da transcrição",
          openLineEditor,
        );
        lineEditBtn.classList.add("notes-row-edit-btn");
      }
    }
    const slot = h("div", { class: "notes-event-slot" });
    const saidNode = lineEditBtn
      ? h("div", { class: "notes-line-said-row" }, saidEl, lineEditBtn)
      : saidEl;
    const bodyChildren: (HTMLElement | null)[] = [whoEl, saidNode, slot];
    const isSearchMatch = Boolean(
      highlightedLine &&
        highlightedLine.noteId === note.id &&
        highlightedLine.lineId === line.id,
    );
    const lineAttrs: Parameters<typeof h>[1] = {
      class: isSearchMatch ? "hub-line is-search-match" : "hub-line",
    };
    if (isSearchMatch) {
      lineAttrs.tabindex = "-1";
      lineAttrs["aria-current"] = "location";
    }
    if (line.id) lineAttrs["data-line-id"] = line.id;
    if (isSearchMatch) {
      lineAttrs.tabindex = "-1";
      lineAttrs["aria-current"] = "location";
    }
    const el = h(
      "div",
      lineAttrs,
      tsEl,
      h("div", { class: "notes-line-content" }, ...bodyChildren),
    );
    return {
      el,
      tsEl,
      whoEl,
      saidEl,
      slot,
      text: line.text,
      speakerKey: sp.key,
      start: line.start,
    };
  }

  function buildTranscript(
    note: Note,
    empty: string,
    readOnly = false,
  ): {
    el: HTMLElement;
    emptyEl: HTMLElement | null;
    lineNodes: Map<string, LiveLineEntry>;
  } {
    const el = h("div", { class: "notes-transcript" });
    let emptyEl: HTMLElement | null = null;
    if (note.lines.length === 0 && empty) {
      emptyEl = h("div", { class: "hub-note", text: empty });
      el.append(emptyEl);
    }
    const lineNodes = new Map<string, LiveLineEntry>();
    const detectEntries: { key: string; line: NoteLine; slot: HTMLElement }[] =
      [];
    note.lines.forEach((line, i) => {
      const key = lineKey(line, i);
      const entry = buildLineEntry(note, line, readOnly);
      lineNodes.set(key, entry);
      detectEntries.push({ key, line, slot: entry.slot });
      el.append(entry.el);
    });
    if (!readOnly) {
      markEventLines(note, detectEntries);
    }
    return { el, emptyEl, lineNodes };
  }

  function transcript(
    note: Note,
    empty: string,
    readOnly = false,
  ): HTMLElement {
    return buildTranscript(note, empty, readOnly).el;
  }

  function patchLiveTranscript(note: Note): boolean {
    if (
      !liveDetail ||
      liveDetail.noteId !== note.id ||
      note.status !== "recording"
    )
      return false;
    if (speakersKey(note) !== liveDetail.speakersKey) return false;

    if (note.title !== liveDetail.title) {
      if (detail.contains(liveDetail.titleEl))
        liveDetail.titleEl.textContent = note.title;
      liveDetail.title = note.title;
    }

    const { transcriptEl, lineNodes } = liveDetail;
    const nextKeys = new Set<string>();
    note.lines.forEach((line, i) => {
      nextKeys.add(lineKey(line, i));
    });

    for (const [key, entry] of lineNodes) {
      if (!nextKeys.has(key)) {
        entry.el.remove();
        lineNodes.delete(key);
      }
    }

    if (note.lines.length > 0 && liveDetail.emptyEl) {
      liveDetail.emptyEl.remove();
      liveDetail.emptyEl = null;
    } else if (
      note.lines.length === 0 &&
      !liveDetail.emptyEl &&
      liveDetail.emptyText
    ) {
      liveDetail.emptyEl = h("div", {
        class: "hub-note",
        text: liveDetail.emptyText,
      });
      transcriptEl.append(liveDetail.emptyEl);
    }

    const detectEntries: { key: string; line: NoteLine; slot: HTMLElement }[] =
      [];
    note.lines.forEach((line, i) => {
      const key = lineKey(line, i);
      let entry = lineNodes.get(key);
      if (!entry) {
        entry = buildLineEntry(note, line);
        lineNodes.set(key, entry);
      } else {
        if (entry.start !== line.start) {
          entry.tsEl.textContent = clock(line.start);
          entry.start = line.start;
        }
        const sp = resolveSpeaker(note, line.speaker);
        if (entry.speakerKey !== sp.key) {
          entry.whoEl.setAttribute("style", `color:${sp.color}`);
          entry.whoEl.textContent = sp.name;
          entry.speakerKey = sp.key;
        }
        if (entry.text !== line.text) {
          entry.saidEl.textContent = line.text;
          entry.text = line.text;
          redrawPreservingFocus(entry.slot, () => {
            /* limpa botão de evento desatualizado quando a fala muda */
          });
        }
      }

      const currentChild = transcriptEl.children[i];
      if (currentChild !== entry.el) {
        if (currentChild) transcriptEl.insertBefore(entry.el, currentChild);
        else transcriptEl.append(entry.el);
      }

      detectEntries.push({ key, line, slot: entry.slot });
    });

    markEventLines(note, detectEntries);
    return true;
  }

  if (isSearchActive()) {
    runSearch(true);
  }
  if (selected) {
    await loadSelectedNote(selected, false);
  }
  drawList();
  drawDetail();
  if (targetNote) {
    const targetBtn = listEl.querySelector(
      `[data-note-id="${targetNote.id}"]`,
    ) as HTMLElement | null;
    targetBtn?.scrollIntoView?.({ block: "nearest" });
    targetBtn?.focus?.();
  }
  void refreshOlderSyncStatus();
  const unlistenNotes = await onEvent<string>("notes-changed", (id) => {
    const noteId = typeof id === "string" ? id : "";
    void reloadNote(noteId);
    // Atualização incremental de uma nota preserva o contrato de chamar apenas `notes_get(id)`.
    if (!noteId) void refreshOlderSyncStatus();
  });
  const unlistenDragDrop = await onDragDrop((event) => {
    if (left) return;
    if (event.type === "enter" || event.type === "over") {
      setDropActive(true);
      return;
    }
    if (event.type === "leave") {
      setDropActive(false);
      return;
    }
    if (event.type === "drop") {
      setDropActive(false);
      if (event.paths && event.paths.length > 0) {
        void runImportNotes(event.paths);
      }
    }
  }).catch(() => () => {});
  const unlistenPersonas = await onEvent<unknown>("personas-changed", () => {
    void reloadPersonas();
  });
  const unlistenTemplates = await onEvent<unknown>(
    "notes-templates-changed",
    () => {
      void loadTemplates();
    },
  );
  const unlistenTaskSync = await onEvent<unknown>("task-sync-state", () => {
    void refreshOlderSyncStatus();
  });
  const onDocumentKeydown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !noteUndo || undoBusy) return;
    if (isBlockedByOpenOverlay(page)) return;
    const activeEl =
      typeof document !== "undefined" ? document.activeElement : null;
    if (isEditableFocusTarget(e.target) || isEditableFocusTarget(activeEl)) {
      return;
    }
    if (
      (e.ctrlKey || e.metaKey) &&
      !e.shiftKey &&
      !e.altKey &&
      e.key.toLowerCase() === "z"
    ) {
      e.preventDefault();
      void restoreTrashedNote(noteUndo.id, true, noteUndo.prevView);
    }
  };
  document.addEventListener?.("keydown", onDocumentKeydown);
  const timer = window.setInterval(() => {
    if (!state.recording) return;
    const next = captureControls();
    currentRecordBtn.replaceWith(next);
    currentRecordBtn = next;
  }, 1000);
  const prevLeave = ctx.onLeave;
  const leaveNotes = () => {
    persistState();
    left = true;
    cancelSearchTimer();
    searchSeq++;
    personaDeleteConfirm.close(false);
    personaResetConfirm.close(false);
    noteDeleteConfirm.close(false);
    trashEmptyConfirm.close(false);
    olderNotesConfirm.close(false);
    commentDeleteConfirm.close(false);
    document.removeEventListener?.("keydown", onDocumentKeydown);
    quickWikilinkAc.destroy();
    const quickDraft = getQuickDraft();
    if (quickDraft) {
      hubDrafts.save(NOTES_QUICK_DRAFT_KEY, quickDraft);
    } else {
      hubDrafts.clear(NOTES_QUICK_DRAFT_KEY);
    }
    unlistenNotes();
    unlistenDragDrop();
    unlistenPersonas();
    unlistenTemplates();
    unlistenTaskSync();
    window.clearInterval(timer);
    prevLeave?.();
  };
  if (ctx.addCleanup) {
    ctx.addCleanup(leaveNotes);
  } else {
    ctx.onLeave = leaveNotes;
  }
}
