// Flow dictation, the voice models and the Notetaker, as the Coucou window and
// the pill see them (src-tauri/src/flow, speech, notes).

import { call, callOrThrow } from "./bridge";

export type FlowKey =
  | "right_ctrl"
  | "right_alt"
  | "right_shift"
  | "left_ctrl_super"
  | "left_ctrl"
  | "left_alt"
  | "left_shift"
  /** A shortcut of one's own: the keys in `keyCombo`. */
  | "custom";

/** A key as the pages write it: a FlowKey, "custom:AltLeft+ShiftLeft+KeyF" for
 *  a shortcut of one's own, or "" unknown. */
export type FlowKeyId = FlowKey | `custom:${string}` | "";

/** The key of `prefs` as the pages write it. */
export function flowKeyId(prefs: {
  key: FlowKey;
  keyCombo?: string[];
}): FlowKeyId {
  return prefs.key === "custom"
    ? `custom:${(prefs.keyCombo ?? []).join("+")}`
    : prefs.key;
}
export type Edge =
  | "bottom"
  | "bottom-left"
  | "bottom-right"
  | "left"
  | "right"
  | "top"
  | "hidden";
export type Style = "verbatim" | "natural" | "polished" | `mode:${string}`;

export interface DictationMode {
  id: string;
  name: string;
  prompt: string;
  translateTo?: string | null;
  shortcut?: string | null;
}
export type SummaryEngine = "claude" | "chatgpt" | "gemini" | "chat" | "off";

export interface SummaryBackends {
  claude: string | null;
  chatgpt: string | null;
  gemini: string | null;
  chat: string | null;
}

export interface FlowPrefs {
  enabled: boolean;
  key: FlowKey;
  /** The keys of a shortcut of one's own (KeyboardEvent.code names), when `key` is "custom". */
  keyCombo: string[];
  edge: Edge;
  /** Where along its edge the pill sits after a drag: 0 = start, 1 = end, 0.5 = middle. */
  pillOffset: number;
  /** Hide the pill until a dictation, a call or a message needs it. */
  hidePill: boolean;
  mic: string;
  keepDays: number;
  /** Keep bounded DPAPI-sealed audio clips for recent dictations (replay and re-transcribe). */
  keepAudio?: boolean;
  cleanup: boolean;
  /** Who cleans the words when `cleanup` is on. */
  cleanupEngine: SummaryEngine;
  defaultStyle: Style;
  summaryEngine: SummaryEngine;
  openAtLaunch: boolean;
  /** « OK Coucou »: listen for it and answer with Claude. */
  voice: boolean;
  voiceOutput: VoiceOutput;
  voiceGender: "female" | "male";
  /** J14: o pedido falado segue o mesmo caminho do chat digitado. */
  voiceViaChat: boolean;
  /** The other apps go quiet while Coucou listens to you (Windows). */
  muteOthers: boolean;
  /** One short press of the key starts hands-free dictation, instead of two. */
  oneTapHandsFree: boolean;
  /** KeyboardEvent.code of the key that cancels a dictation; "Escape" by default. */
  cancelKey?: string;
  /** After pasting, keep the dictated text on the clipboard instead of restoring the previous one. */
  keepDictatedCopied?: boolean;
  /** Automatic selection-aware Command Mode on the Flow hotkey. */
  commandMode?: boolean;
  /** Global toggle for system-wide keyboard snippet auto-expansion. */
  autoExpandSnippets?: boolean;
  /** Process IDs or names where keyboard snippet auto-expansion is paused. */
  excludedExpansionApps?: string[];
  /** The pill's command buttons, by id and in order; null shows them all. */
  commandButtons: string[] | null;
  /** The dictation model. */
  speechModel: SpeechModel;
  livePreview: boolean;
  /** Melhorar gravações baixas: eleva só a voz baixa do ditado. Desligado por padrão. */
  boostQuiet?: boolean;
  pillMascot?: import("../pill/mascot").PillMascot;
}

export type SpeechModelWeights = "whisper";
export type SpeechModel = SpeechModelWeights | "arara_pt_br";

export type ModelState =
  | { state: "missing" }
  | { state: "downloading"; fraction: number }
  | { state: "ready" }
  | { state: "failed"; error: string };

export interface ModelsStatus {
  /** Whisper Large v3 Turbo (and speaker diarization for calls). */
  whisper: ModelState;
  whisperMb: number;
}

/** Both Whisper and Arara PT-BR share the local Whisper weights. */
export const dictationModel = (
  s: Pick<FlowStatus, "prefs" | "models"> &
    Partial<Pick<FlowStatus, "platform">>,
): ModelState => s.models.whisper ?? { state: "missing" };

export interface FlowStatus {
  prefs: FlowPrefs;
  models: ModelsStatus;
  /** "ok", or why the key can't be watched. */
  keys: string;
  hasClaudeKey: boolean;
  summaryBackends?: SummaryBackends;
  mics: { name: string; default: boolean }[];
  platform: "windows";
  autostarted: boolean;
  userName?: string | null;
}

export interface FlowEntry {
  id: string;
  date: number;
  text: string;
  app?: string | null;
  words: number;
  seconds: number;
  hasAudio?: boolean;
}

export interface Totals {
  words: number;
  seconds: number;
  dictations: number;
  wordsPerMinute: number;
  minutesSaved: number;
}

export interface FlowStats {
  week: Totals;
  month: Totals;
  all: Totals;
  daily: [string, number][];
  apps: Record<string, number>;
  streak: number;
}

export interface Replacement {
  id: string;
  from: string;
  to: string;
}

/** Quando a frase-atalho dispara; ausente (arquivo antigo) = "inside". */
export type SnippetMode = "inside" | "exact";

export interface Snippet {
  id: string;
  trigger: string;
  text: string;
  mode?: SnippetMode;
  /** Optional keyboard keyword for system-wide auto-expansion (e.g. "!sig"). */
  keyword?: string | null;
  /** When true, typing `keyword` in any desktop app expands the snippet inline. */
  autoExpand?: boolean;
}

export interface ExpandedSnippetResult {
  text: string;
  cursorBack: number;
  delivery: "pasted" | "copied" | "failed";
}

export interface AppStyle {
  id: string;
  name: string;
  style: Style;
}

export type FlowAssetKind = "dictionary" | "snippets" | "styles";
export type ConflictResolution = "skip" | "overwrite";

export interface FlowExportResult {
  fileName: string;
  format: string;
  count: number;
}

export interface FlowImportPreview {
  previewId: string;
  kind: FlowAssetKind;
  fileName: string;
  format: string;
  added: number;
  duplicates: number;
  collisions: number;
  invalid: number;
  issues: string[];
  modesAdded?: number;
  stylesAdded?: number;
}

export interface FlowImportApplied {
  added: number;
  overwritten: number;
  skipped: number;
  invalid: number;
}

export interface Speaker {
  id: string;
  name: string;
  color: number;
  isMe: boolean;
}

export interface NoteLine {
  id: string;
  speaker: string;
  start: number;
  end: number;
  text: string;
}

export interface Todo {
  id: string;
  text: string;
  owner?: string | null;
  due?: string | null;
  done: boolean;
  /** Tarefa criada com "Virar tarefa" a partir deste item. */
  taskId?: string | null;
}

export interface NoteComment {
  id: string;
  characterId: string;
  characterName: string;
  authorKind: "persona" | "user" | string;
  content: string;
  replyToId?: string | null;
  createdAt: number;
}

export interface PersonaProfile {
  id: string;
  name: string;
  role?: string | null;
  avatar?: string | null;
  identity: string;
  userProfile: string;
  rules: string;
  persona: string;
  systemPromptOverride?: string | null;
  postHistoryInstructions?: string | null;
  firstMessage?: string | null;
  mesExample?: string | null;
  tags: string[];
  interestFilter?: string | null;
  isPrimaryCompanion: boolean;
  enabled: boolean;
  color: string;
}

export interface CommentSettings {
  enableCharacterComment: boolean;
  maxCommentCharacters: number;
}

export interface PersonasState {
  personas: PersonaProfile[];
  settings: CommentSettings;
}

export interface SummaryTemplate {
  id: string;
  name: string;
  description: string;
  instructions: string;
  builtin: boolean;
}

export interface SummaryTemplateInput {
  id?: string | null;
  name: string;
  description?: string;
  instructions: string;
}

export type CaptureMode = "idea" | "meeting";

export interface Note {
  id: string;
  title: string;
  titleEdited: boolean;
  start: number;
  end?: number | null;
  app?: string | null;
  status: "recording" | "processing" | "ready" | "failed";
  speakers: Speaker[];
  lines: NoteLine[];
  summary?: string | null;
  keyPoints: string[];
  todos: Todo[];
  error?: string | null;
  startLocal: string;
  comments?: NoteComment[];
  commentHash?: string | null;
  /** Revisar / Manter / Arquivar. Ausente em notas de versões antigas (= "none"). */
  review?: NoteReview;
  /** "text", "voice", "meeting" ou "import"; ausente em notas antigas (origem desconhecida). */
  origin?: string | null;
  /** Tags extraídas de frontmatter YAML ou atribuídas à nota. Ausente em notas antigas. */
  tags?: string[];
  /** Tarefa criada a partir da nota inteira. */
  taskId?: string | null;
  /** True quando o usuário editou manualmente resumo, pontos principais ou ações. */
  summaryEdited?: boolean;
  /** ID do último modelo de resumo usado nesta nota. */
  templateId?: string | null;
  /** Aviso não-bloqueante de captura (ex.: fallback de áudio do sistema). */
  audioNotice?: string | null;
  /** IDs das notas vinculadas manualmente. Ausente em notas antigas. */
  linkedNoteIds?: string[];
  /** Timestamp (ms desde 1970) em que a nota foi movida para a Lixeira. */
  deletedAt?: number | null;
}

export type NoteReview = "none" | "pending" | "kept" | "archived";
export type NotesView = "review" | "all" | "archived" | "trash";
export type NotesOriginFilter = "all" | "idea" | "meeting" | "unknown";
export type ReviewAction = "send" | "keep" | "archive" | "restore";

export interface NotesSearchQuery {
  query: string;
  view: NotesView;
  origin: NotesOriginFilter;
  date?: string | null;
  limit?: number | null;
}

export interface NoteSearchHit {
  id: string;
  title: string;
  start: number;
  startLocal: string;
  status: Note["status"];
  review?: NoteReview;
  origin?: string | null;
  matchedField: string;
  lineId?: string | null;
  snippet: string;
  highlights: [number, number][];
  score: number;
}

/** Notas esperando revisão (em Revisar), excluindo itens na Lixeira. */
export function reviewCount(
  notes: readonly { review?: NoteReview; deletedAt?: number | null }[],
): number {
  return notes.filter((n) => n.deletedAt == null && n.review === "pending")
    .length;
}

/** Notas na Lixeira aguardando restauração ou limpeza automática em 30 dias. */
export function trashCount(
  notes: readonly { deletedAt?: number | null }[],
): number {
  return notes.filter((n) => n.deletedAt != null).length;
}

/** O que cada aba mostra: Revisar = pendentes; Todas = tudo menos arquivadas/lixeira; Arquivadas = só elas; Lixeira = só excluídas. */
export function notesForView<
  T extends { review?: NoteReview; deletedAt?: number | null },
>(notes: readonly T[], view: NotesView): T[] {
  switch (view) {
    case "trash":
      return notes.filter((n) => n.deletedAt != null);
    case "review":
      return notes.filter((n) => n.deletedAt == null && n.review === "pending");
    case "archived":
      return notes.filter(
        (n) => n.deletedAt == null && n.review === "archived",
      );
    default:
      return notes.filter(
        (n) => n.deletedAt == null && n.review !== "archived",
      );
  }
}

/** Fold accents and case for local search (NFD normalization). */
export function foldSearch(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** True when every whitespace-separated word of `query` appears in `haystack` (accent- and case-insensitive). */
export function matchesSearch(haystack: string, query: string): boolean {
  const words = foldSearch(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = foldSearch(haystack);
  return words.every((w) => text.includes(w));
}

/** Mirrors Rust `flow::text::is_plain_word`: at least 2 alphanumerics, only letters/digits/spaces/hyphens/apostrophes. */
export function isPlainWord(word: string): boolean {
  const chars = [...word];
  let alnum = 0;
  for (const c of chars) {
    if (/[\p{L}\p{N}]/u.test(c)) {
      alnum++;
    } else if (!/^[ \-'’]$/.test(c)) {
      return false;
    }
  }
  return alnum >= 2;
}

/** Mirrors Rust `flow::text::is_symbol_word`: non-plain entry with at least 1 alphanumeric and 1 symbol (e.g. C++, Node.js, C#). */
export function isSymbolWord(word: string): boolean {
  const trimmed = word.trim();
  if (!trimmed || isPlainWord(trimmed)) return false;
  let hasAlnum = false;
  let hasSymbol = false;
  for (const c of trimmed) {
    if (/[\p{L}\p{N}]/u.test(c)) {
      hasAlnum = true;
    } else if (!/^\s$/.test(c) && !/^[-'’]$/.test(c)) {
      hasSymbol = true;
    }
  }
  return hasAlnum && hasSymbol;
}

/** True when a dictionary word can be applied safely offline by `flow::text::prepare`. */
export function canMatchOffline(word: string): boolean {
  const trimmed = word.trim();
  return isPlainWord(trimmed) || isSymbolWord(trimmed);
}

/** Every word of `query` (case and accents ignored) is in the note: its title, summary, key points,
 *  to-dos, speakers' names, comments or what was said. An empty query matches every note. */
export function noteMatches(note: Note, query: string): boolean {
  return matchesSearch(
    [
      note.title,
      ...(note.tags ?? []),
      note.summary ?? "",
      ...note.keyPoints,
      ...note.todos.map((x) => x.text),
      ...note.speakers.map((s) => s.name),
      ...note.lines.map((l) => l.text),
      ...(note.comments ?? []).map((c) => `${c.characterName} ${c.content}`),
    ].join("\n"),
    query,
  );
}

export interface NoteSummary {
  id: string;
  title: string;
  start: number;
  startLocal: string;
  status: Note["status"];
  summary?: string | null;
  keyPoints: string[];
  todos: Todo[];
  review?: NoteReview;
  origin?: string | null;
  tags?: string[];
  commentCount: number;
  deletedAt?: number | null;
}

export interface ImportedNoteInfo {
  id: string;
  title: string;
  fileName: string;
  tags?: string[];
}

export interface SkippedImportFile {
  fileName: string;
  reason: string;
}

export interface NotesImportSummary {
  imported: ImportedNoteInfo[];
  skipped: SkippedImportFile[];
}

export interface NotesState {
  notes: Note[];
  recording: string | null;
  working: string[];
}

export interface NotesList {
  notes: NoteSummary[];
  trashed?: NoteSummary[];
  recording: string | null;
  working: string[];
}

export interface NotesOlderSyncStatus {
  peerSupportsNote: boolean;
  olderCount: number;
}

export interface NoteLinkRef {
  id: string;
  title: string;
  startLocal: string;
  review?: NoteReview;
  origin?: string | null;
  missing: boolean;
}

export interface NoteSnapshot {
  note: Note | null;
  recording: string | null;
  working: string[];
  linkedNotes?: NoteLinkRef[];
  backlinks?: NoteLinkRef[];
}

export interface Announcement {
  id: number;
  icon: string;
  tint: string;
  text: string;
  action?: string | null;
  actionId?: string | null;
  secondaryAction?: string | null;
  secondaryActionId?: string | null;
}

export type LivePreviewStatus = "active" | "delayed" | "unavailable";

export interface LivePreview {
  confirmed: string;
  provisional: string;
  sessionId?: number;
  seq?: number;
  status?: LivePreviewStatus;
  confirmedOffset?: number;
}

export interface PillState {
  phase:
    | "idle"
    | "listening"
    | "thinking"
    | "locked"
    | "copied"
    | "failed"
    | "clipboardFailed"
    | "pastedAgain";
  edge: Edge;
  key: FlowKeyId;
  noteStartedAt: number | null;
  noteMode?: CaptureMode | null;
  livePreview?: LivePreview | null;
  mascot?: import("../pill/mascot").PillMascot;
  announcement: Announcement | null;
  enabled: boolean;
  /** « OK Coucou » is talking with you. */
  voice: VoiceView | null;
  /** J14.3: o microfone da voz está aberto. */
  micOpen?: boolean;
  /** O botão de voz da pílula que está ouvindo ("pc" ou "web"); só enquanto a fase é "locked". */
  agente?: "pc" | "web" | null;
  /** Modo Comando automático ativo: editando texto selecionado por voz. */
  commandMode?: boolean;
  /** Nome do modo de ditado personalizado ativo nesta sessão. */
  activeModeName?: string | null;
}

export interface VoiceView {
  phase: "listening" | "thinking" | "speaking";
  heard: string;
  answer: string;
}

export type VoiceOutput = "system" | "elevenlabs" | "off";

/** A command button of the pill (mochi/buttons.rs): the page only names it; Rust owns the tool and its arguments. */
export interface CommandButton {
  id: string;
  icon: string;
  label: string;
  available: boolean;
  reason: string | null;
}

export interface CommandCatalogEntry {
  id: string;
  icon: string;
  label: string;
  /** Falso só para um botão de voz cujo lado está desligado: a lista de Ajustes não o mostra. */
  ladoLigado: boolean;
}

/// Põe a nova ordem dos botões visíveis nos lugares que eles ocupavam na ordem gravada. Os que a lista não mostra
/// (um botão de voz de lado desligado, ou um id que a versão não conhece) ficam onde estavam, para a ordem voltar
/// igual quando o lado for religado. Botão novo na lista vai para o fim.
export function encaixarBotoes(
  gravada: string[],
  visiveis: string[],
  nova: string[],
): string[] {
  const mostrados = new Set(visiveis);
  const fila = [...nova];
  const out: string[] = [];
  for (const id of gravada) {
    if (!mostrados.has(id)) {
      out.push(id);
    } else {
      const proximo = fila.shift();
      if (proximo !== undefined) out.push(proximo);
    }
  }
  out.push(...fila);
  return out;
}

/// Ids que a lista de Ajustes mostra: só os de lado ligado, na ordem gravada (ou na padrão, sem ordem gravada).
export function botoesMostrados(
  gravada: string[] | null,
  catalogo: CommandCatalogEntry[],
): string[] {
  const ligados = catalogo.filter((c) => c.ladoLigado).map((c) => c.id);
  return (gravada ?? ligados).filter((id) => ligados.includes(id));
}

/// Ordem a gravar depois de salvar a lista `nova` (ids mostrados). Usa o catálogo inteiro como referência: sem
/// ordem gravada, a padrão é o catálogo todo, então um botão de voz de lado desligado fica no seu lugar e volta
/// igual quando o lado religa. `null` (restaurar o padrão) grava `null`.
export function gravarBotoes(
  gravada: string[] | null,
  catalogo: CommandCatalogEntry[],
  nova: string[] | null,
): string[] | null {
  if (nova === null) return null;
  const ligados = catalogo.filter((c) => c.ladoLigado).map((c) => c.id);
  return encaixarBotoes(gravada ?? catalogo.map((c) => c.id), ligados, nova);
}

export const CommandButtons = {
  catalog: async () =>
    (await call<CommandCatalogEntry[]>("mochi_button_catalog")) ?? [],
  list: async () => (await call<CommandButton[]>("mochi_buttons")) ?? [],
  run: (id: string) =>
    call<{ ok: boolean; text: string }>("mochi_button_run", { id }),
};

const flowCall = <T>(cmd: string, args?: Record<string, unknown>) =>
  call<T>(`flow_${cmd}`, args);
const flowCallOrThrow = <T>(cmd: string, args?: Record<string, unknown>) =>
  callOrThrow<T>(`flow_${cmd}`, args);
const notesCall = <T>(cmd: string, args?: Record<string, unknown>) =>
  call<T>(`notes_${cmd}`, args);
const notesCallOrThrow = <T>(cmd: string, args?: Record<string, unknown>) =>
  callOrThrow<T>(`notes_${cmd}`, args);

export const FlowBridge = {
  status: () => flowCall<FlowStatus>("status"),
  /** The Coucou window is on screen (shown, not minimised); `hub-visible` tells when it changes. */
  hubShown: () => call<boolean>("hub_shown"),
  setPrefs: (prefs: FlowPrefs) => flowCallOrThrow<void>("set_prefs", { prefs }),
  history: () => flowCall<FlowEntry[]>("history"),
  deleteEntry: (id: string) => flowCallOrThrow<void>("delete", { id }),
  restoreEntry: (entry: FlowEntry) =>
    flowCallOrThrow<void>("restore_entry", { entry }),
  purgeEntryAudio: (id: string) => flowCall<void>("purge_entry_audio", { id }),
  entryAudio: (id: string) => flowCallOrThrow<string>("entry_audio", { id }),
  retranscribeEntry: (
    id: string,
    opts?: { profile?: SpeechModel; style?: Style },
  ) =>
    flowCallOrThrow<FlowEntry>("retranscribe_entry", {
      id,
      profile: opts?.profile ?? null,
      style: opts?.style ?? null,
    }),
  clear: (everything: boolean) =>
    flowCallOrThrow<void>("clear", { everything }),
  stats: () => flowCall<FlowStats>("stats"),
  words: () =>
    flowCall<{ words: string[]; replacements: Replacement[] }>("words"),
  setWords: (words: { words: string[]; replacements: Replacement[] }) =>
    flowCallOrThrow<void>("set_words", { words }),
  snippets: () => flowCall<Snippet[]>("snippets"),
  setSnippets: (snippets: Snippet[]) =>
    flowCallOrThrow<void>("set_snippets", { snippets }),
  styles: () => flowCall<AppStyle[]>("styles"),
  setStyles: (styles: AppStyle[]) =>
    flowCallOrThrow<void>("set_styles", { styles }),
  modesList: () => flowCall<DictationMode[]>("modes_list"),
  modeSave: (mode: DictationMode) =>
    flowCallOrThrow<DictationMode>("mode_save", { mode }),
  modeDelete: (id: string) => flowCallOrThrow<void>("mode_delete", { id }),
  modeTest: (sample: string, mode: DictationMode) =>
    flowCallOrThrow<string>("mode_test", { sample, mode }),
  exportAssets: (kind: FlowAssetKind, format?: "csv" | "json") =>
    flowCallOrThrow<FlowExportResult | null>("export_assets", {
      kind,
      format: format ?? null,
    }),
  previewImport: (kind: FlowAssetKind) =>
    flowCallOrThrow<FlowImportPreview | null>("preview_import", { kind }),
  applyImport: (
    kind: FlowAssetKind,
    resolution: ConflictResolution,
    previewId?: string | null,
  ) =>
    flowCallOrThrow<FlowImportApplied>("apply_import", {
      kind,
      resolution,
      previewId: previewId ?? null,
    }),
  cancelImport: () => flowCallOrThrow<void>("cancel_import"),
  runningApps: () => flowCall<{ id: string; name: string }[]>("running_apps"),
  copy: (text: string) => flowCall<boolean>("copy", { text }),
  expandSnippet: (text: string, paste = true) =>
    flowCall<ExpandedSnippetResult>("expand_snippet", { text, paste }),
  pasteAgain: () => flowCall<void>("paste_again"),
  /** The message to show when this cancel key clashes with another shortcut; null when it is fine. */
  checkCancelKey: (code: string) =>
    flowCall<string | null>("check_cancel_key", { code }),
  /** Starts a local-only microphone level test streaming `flow-bands` to the Hub. */
  startMicTest: (mic?: string | null) =>
    flowCallOrThrow<void>("mic_test_start", { mic: mic ?? null }),
  /** Stops any active microphone level test. */
  stopMicTest: () => flowCall<void>("mic_test_stop"),
  download: (model: SpeechModelWeights = "whisper") =>
    flowCall<void>("models_download", { model }),
  removeModels: (model: SpeechModelWeights = "whisper") =>
    flowCall<void>("models_remove", { model }),
  /** Stops the download under way; its partial file stays, to resume later. */
  cancelDownload: () => flowCall<void>("models_cancel"),
  /** Copyable text about the last failed download (no secrets, no paths); null when there is none. */
  modelsDiagnostic: () => flowCall<string | null>("models_diagnostic"),
  /** Privacy-safe numeric dictation telemetry summary for clipboard sharing. */
  dictationDiagnostic: () => flowCall<string | null>("dictation_diagnostic"),

  notes: () => notesCall<NotesState>("state"),
  notesList: () => notesCall<NotesList>("list"),
  notesListOrThrow: () => notesCallOrThrow<NotesList>("list"),
  note: (id: string) => notesCall<NoteSnapshot>("get", { id }),
  noteOrThrow: (id: string) => notesCallOrThrow<NoteSnapshot>("get", { id }),
  searchNotes: (input: NotesSearchQuery) =>
    notesCall<NoteSearchHit[]>("search", { input }),
  startNote: (mode: CaptureMode = "idea") =>
    notesCallOrThrow<string>("start", { mode }),
  stopNote: () => notesCall<void>("stop"),
  createTextNote: (title: string | null, text: string) =>
    notesCallOrThrow<Note>("create_text", { title, text }),
  addNoteComment: (id: string, content: string, replyToId?: string | null) =>
    notesCallOrThrow<Note>("add_comment", {
      id,
      content,
      replyToId: replyToId ?? null,
    }),
  generateNoteComments: (id: string) =>
    notesCallOrThrow<void>("generate_comments", { id }),
  personasState: () => call<PersonasState>("personas_state"),
  importPersonas: (raw: string) =>
    callOrThrow<PersonasState>("personas_import", { raw }),
  resetDefaultPersonas: () =>
    callOrThrow<PersonasState>("personas_reset_defaults"),
  syncPersonasAdb: () => callOrThrow<PersonasState>("personas_sync_adb"),
  togglePersona: (id: string, enabled: boolean) =>
    callOrThrow<PersonasState>("personas_toggle", { id, enabled }),
  deletePersona: (id: string) =>
    callOrThrow<PersonasState>("personas_delete", { id }),
  setPrimaryPersona: (id: string) =>
    callOrThrow<PersonasState>("personas_set_primary", { id }),
  setCommentSettings: (
    enableCharacterComment: boolean,
    maxCommentCharacters: number,
  ) =>
    callOrThrow<PersonasState>("personas_set_comment_settings", {
      enableCharacterComment,
      maxCommentCharacters,
    }),
  renameNote: (id: string, title: string) =>
    notesCallOrThrow<void>("rename", { id, title }),
  linkNote: (sourceId: string, targetId: string) =>
    notesCallOrThrow<Note>("link", { sourceId, targetId }),
  unlinkNote: (sourceId: string, targetId: string) =>
    notesCallOrThrow<Note>("unlink", { sourceId, targetId }),
  renameSpeaker: (id: string, speaker: string, name: string) =>
    notesCallOrThrow<void>("rename_speaker", { id, speaker, name }),
  updateNoteSummary: (id: string, summary: string) =>
    notesCallOrThrow<Note>("update_summary", { id, summary }),
  updateNoteKeyPoints: (id: string, keyPoints: string[]) =>
    notesCallOrThrow<Note>("update_key_points", { id, keyPoints }),
  addNoteTodo: (
    id: string,
    text: string,
    owner?: string | null,
    due?: string | null,
  ) =>
    notesCallOrThrow<Note>("add_todo", {
      id,
      text,
      owner: owner ?? null,
      due: due ?? null,
    }),
  updateNoteTodo: (
    id: string,
    todoId: string,
    text: string,
    owner?: string | null,
    due?: string | null,
  ) =>
    notesCallOrThrow<Note>("update_todo", {
      id,
      todoId,
      text,
      owner: owner ?? null,
      due: due ?? null,
    }),
  deleteNoteTodo: (id: string, todoId: string) =>
    notesCallOrThrow<Note>("delete_todo", { id, todoId }),
  updateNoteLine: (id: string, lineId: string, text: string) =>
    notesCallOrThrow<Note>("update_line", { id, lineId, text }),
  listNoteTemplates: () => notesCall<SummaryTemplate[]>("templates_list"),
  saveNoteTemplate: (template: SummaryTemplateInput) =>
    notesCallOrThrow<SummaryTemplate[]>("templates_save", { template }),
  deleteNoteTemplate: (id: string) =>
    notesCallOrThrow<SummaryTemplate[]>("templates_delete", { id }),
  toggleTodo: (id: string, todo: string) =>
    notesCallOrThrow<void>("toggle_todo", { id, todo }),
  convertTodoToTask: (id: string, todo: string) =>
    notesCallOrThrow<Note>("virar_tarefa", { id, todo }),
  setNoteReview: (id: string, action: ReviewAction) =>
    notesCallOrThrow<Note>("set_review", { id, action }),
  noteToTask: (id: string, title: string) =>
    notesCallOrThrow<Note>("to_task", { id, title }),
  deleteNote: (id: string) => notesCallOrThrow<void>("delete", { id }),
  restoreNote: (id: string) => notesCallOrThrow<Note>("restore", { id }),
  purgeNote: (id: string) => notesCallOrThrow<void>("purge", { id }),
  emptyNoteTrash: () => notesCallOrThrow<number>("empty_trash"),
  deleteNoteComment: (id: string, commentId: string) =>
    notesCallOrThrow<Note>("delete_comment", { id, commentId }),
  notesOlderSyncStatus: () =>
    notesCall<NotesOlderSyncStatus>("sync_older_status"),
  enqueueOlderNotes: () => notesCallOrThrow<number>("enqueue_older_notes"),
  summarize: (
    id: string,
    templateId?: string | null,
    customInstruction?: string | null,
  ) =>
    notesCall<void>("summarize", {
      id,
      templateId: templateId ?? null,
      customInstruction: customInstruction ?? null,
    }),
  retryNote: (id: string) => notesCall<void>("retry", { id }),
  markdown: (id: string) => notesCall<string>("markdown", { id }),
  exportNote: (id: string) => notesCallOrThrow<string | null>("export", { id }),
  importNotes: (paths?: string[] | null) =>
    notesCallOrThrow<NotesImportSummary | null>("import_files", {
      paths: paths ?? null,
    }),

  pillState: () => call<PillState>("pill_state"),
  pillHot: (rects: [number, number, number, number][]) =>
    call<void>("pill_hot", { rects }),
  pillHover: (inside: boolean) => call<void>("pill_hover", { inside }),
  /** The pill follows the pointer from where it was grabbed (window-logical px)… */
  pillDragStart: (grabX: number, grabY: number) =>
    call<void>("pill_drag_start", { grabX, grabY }),
  /** …until it is let go: then it sticks to the nearest edge of the screen. */
  pillDragEnd: () => call<void>("pill_drag_end"),
  /** Moves the pill to a preset screen edge without dragging (WCAG 2.2 SC 2.5.7). */
  pillSetEdge: (edge: Edge) => call<void>("pill_set_edge", { edge }),
  /** Toggles on-demand keyboard activation on the pill window. */
  pillFocus: (focused: boolean, restorePrior = true) =>
    call<void>("pill_focus", { focused, restorePrior }),
  pillAction: (action: string, id?: number) =>
    call<void>("pill_action", { action, id: id ?? null }),
  /** The pill has said what « OK Coucou » answered. */
  /** J14.3: para a fala e cancela a ferramenta em execução. */
  voiceStop: () => call<boolean>("voice_stop"),
  voiceDone: (id: number) => call<void>("voice_done", { id, text: null }),
  /** speech-dispatcher or espeak-ng, where the webview has no voice. */
  sayNative: (text: string, lang: string | null) =>
    call<boolean>("voice_say_native", { text, lang }),
};

/** One colour per person in a call: you first, then the others. */
export const SPEAKER_COLORS = [
  "#3B9EFF",
  "#34D399",
  "#A78BFA",
  "#F7B32B",
  "#F472B6",
  "#22D3EE",
];

export function speakerColor(index: number): string {
  return SPEAKER_COLORS[Math.max(0, index) % SPEAKER_COLORS.length];
}

/** 75 → "1:15", 3725 → "1:02:05". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, "0");
  if (s >= 3600)
    return `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`;
  return `${Math.floor(s / 60)}:${two(s % 60)}`;
}
