// Tarefas do Lumen (L4): tipos em paridade com todo.json v2, atalhos de agenda,
// busca sem acento e parser de propostas enviadas no chat.

export type TodoPriority = "low" | "normal" | "high" | "urgent";
export type TodoRepeatFrequency = "daily" | "weekly" | "monthly";
export type TodoDateShortcut =
  | "today"
  | "tomorrow"
  | "inThreeDays"
  | "nextMonday";
export type TodoBucket =
  | "overdue"
  | "today"
  | "upcoming"
  | "unscheduled"
  | "done";
export type TodoProposalState = "unspecified" | "explicit" | "ambiguous";

export interface TodoSubtask {
  id: string;
  text: string;
  done: boolean;
}

export interface TodoRecurrence {
  frequency: TodoRepeatFrequency;
  weekdays?: number[];
  day_of_month?: number | null;
}

export interface TodoSource {
  session_id: string;
  item_id: string;
  excerpt: string;
  clock?: string | null;
}

export interface RolloverSnapshot {
  original_due_date: string | null;
  rollover_count: number;
  last_rollover_at: string | null;
}

export const MAX_TODO_TAGS = 8;

export function normalizeTags(raw?: readonly string[] | null): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const cleaned = entry.trim().replace(/^#+/, "").trim().toLowerCase();
    if (!cleaned || /\s/.test(cleaned)) continue;
    if (!out.includes(cleaned)) {
      out.push(cleaned);
      if (out.length >= MAX_TODO_TAGS) break;
    }
  }
  return out;
}

export function extractInlineTags(input: string): {
  text: string;
  tags: string[];
} {
  const kept: string[] = [];
  const rawTags: string[] = [];
  for (const token of input.trim().split(/\s+/).filter(Boolean)) {
    if (token.startsWith("#")) {
      const rest = token.slice(1).replace(/[,.;:!?]+$/, "");
      if (
        rest &&
        /^[\p{L}\p{N}_-]+$/u.test(rest) &&
        /[\p{L}\p{N}]/u.test(rest)
      ) {
        rawTags.push(rest);
        continue;
      }
    }
    kept.push(token);
  }
  const tags = normalizeTags(rawTags);
  const cleaned = kept.join(" ").trim();
  return {
    text: cleaned || input.trim(),
    tags,
  };
}

export function collectTagCounts(
  items: readonly TodoItem[],
): { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.deleted_at) continue;
    for (const tag of normalizeTags(item.tags)) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "pt-BR"));
}

export interface TodoItem {
  id: string;
  text: string;
  due: string;
  due_date: string | null;
  due_time: string | null;
  time_zone: string;
  alert_minutes: number;
  priority: TodoPriority;
  tags?: string[];
  subtasks: TodoSubtask[];
  recurrence: TodoRecurrence | null;
  series_id: string | null;
  done: boolean;
  created_at: string;
  done_at: string | null;
  snoozed_until: string | null;
  source?: TodoSource | null;
  source_stale?: boolean;
  original_due_date?: string | null;
  rollover_count?: number;
  last_rollover_at?: string | null;
  version: number;
  deleted_at: string | null;
}

export interface TodoShortcutSettings {
  enabled_date_shortcuts: TodoDateShortcut[];
  time_shortcuts_minutes: number[];
  default_alert_minutes: number;
}

export interface TodoProposal {
  id: string;
  title: string;
  date_state: TodoProposalState;
  due_date: string | null;
  date_phrase: string | null;
  time_state: TodoProposalState;
  due_time: string | null;
  time_phrase: string | null;
  priority: TodoPriority;
  tags?: string[];
}

export type TaskSyncState =
  | "local_only"
  | "saved_on_pc"
  | "waiting_phone"
  | "synced"
  | "revoked"
  | "error";

export interface TaskTextConflict {
  id: string;
  entity_id: string;
  field: string;
  local_text: string;
  remote_text: string;
  winner_side: "local" | "remote";
  winner_text: string;
  loser_text: string;
  local_updated_at: string;
  remote_updated_at: string;
  conflict_state: "pending_review";
}

export interface TaskSyncStatus {
  state: TaskSyncState;
  paired: boolean;
  device_id: string;
  pending_outbox: number;
  pending_peer: number | null;
  last_synced_at: string | null;
  last_error: string | null;
  quarantined_count: number;
  poison_count: number;
  revoked: boolean;
  conflicts: TaskTextConflict[];
  unsynced_item_ids: string[];
}

export interface TodoShortcutsSyncStatus {
  blocked: boolean;
  warning: string | null;
}

export interface TasksSnapshot {
  items: TodoItem[];
  shortcuts: TodoShortcutSettings;
  windows_notifications_available: boolean;
  voice_ready: boolean;
  recording: boolean;
  quarantined_file: string | null;
  sync?: TaskSyncStatus;
  todo_shortcuts_status?: TodoShortcutsSyncStatus;
}

export interface TaskReminderPayload {
  id: string;
  text: string;
  due_date: string | null;
  due_time: string | null;
  priority: TodoPriority;
  alert_minutes: number;
}

export interface ConfirmProposalInput {
  text: string;
  due_date?: string | null;
  due_time?: string | null;
  time_zone?: string;
  alert_minutes?: number;
  priority?: TodoPriority;
  tags?: string[];
  subtasks?: string[];
  recurrence?: TodoRecurrence | null;
}

export interface CreateTaskInput extends ConfirmProposalInput {
  due?: string;
  source?: TodoSource | null;
}

export interface UpdateTaskInput {
  id: string;
  text?: string;
  due?: string;
  due_date?: string | null;
  due_time?: string | null;
  time_zone?: string;
  alert_minutes?: number;
  priority?: TodoPriority;
  tags?: string[];
  recurrence?: TodoRecurrence | null;
  clear_snooze?: boolean;
  restore_rollover?: RolloverSnapshot | null;
}

export interface ToggleDoneOutcome {
  item: TodoItem;
  next_occurrence?: TodoItem | null;
}

export interface BulkRescheduleEntry {
  id: string;
  due_date: string | null;
  due_time?: string | null;
  clear_snooze?: boolean;
}

export interface UndoCompleteOutcome {
  item: TodoItem;
  removed_occurrence?: TodoItem | null;
}

export type TaskUndoAction =
  | {
      kind: "create";
      taskId: string;
      title: string;
      dueSummary?: string | null;
    }
  | {
      kind: "complete";
      taskId: string;
      title: string;
      spawnedOccurrenceId?: string | null;
    }
  | {
      kind: "delete";
      taskId: string;
      title: string;
    }
  | {
      kind: "snooze";
      taskId: string;
      title: string;
    }
  | {
      kind: "bulk_reschedule";
      label: string;
      previous: BulkRescheduleEntry[];
    }
  | {
      kind: "bulk_delete";
      label: string;
      taskIds: string[];
    };

export interface GroupedTasks {
  overdue: TodoItem[];
  today: TodoItem[];
  upcoming: TodoItem[];
  unscheduled: TodoItem[];
  done: TodoItem[];
}

export const DEFAULT_SHORTCUT_SETTINGS: TodoShortcutSettings = {
  enabled_date_shortcuts: ["today", "tomorrow", "inThreeDays", "nextMonday"],
  time_shortcuts_minutes: [540, 840, 1200],
  default_alert_minutes: 20,
};

export const DATE_SHORTCUT_LABELS: Record<TodoDateShortcut, string> = {
  today: "Hoje",
  tomorrow: "Amanhã",
  inThreeDays: "Daqui a 3 dias",
  nextMonday: "Semana que vem",
};

export const PRIORITY_LABELS: Record<TodoPriority, string> = {
  low: "Baixa",
  normal: "Normal",
  high: "Alta",
  urgent: "Urgente",
};

export interface TaskSelectOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
}

export interface PreAlertOption extends TaskSelectOption<string> {
  readonly minutes: number;
  readonly prefixedLabel: string;
}

export const PRIORITY_ORDER: readonly TodoPriority[] = [
  "low",
  "normal",
  "high",
  "urgent",
] as const;

export const PRE_ALERT_OPTIONS: readonly PreAlertOption[] = [
  {
    value: "0",
    minutes: 0,
    label: "Na hora",
    prefixedLabel: "Aviso: na hora",
  },
  {
    value: "5",
    minutes: 5,
    label: "5 min antes",
    prefixedLabel: "Aviso: 5 min antes",
  },
  {
    value: "20",
    minutes: 20,
    label: "20 min antes",
    prefixedLabel: "Aviso: 20 min antes",
  },
  {
    value: "60",
    minutes: 60,
    label: "1 h antes",
    prefixedLabel: "Aviso: 1 h antes",
  },
] as const;

export const RECURRENCE_OPTIONS: readonly TaskSelectOption<
  "" | TodoRepeatFrequency
>[] = [
  { value: "", label: "Não repetir" },
  { value: "daily", label: "Diária" },
  { value: "weekly", label: "Semanal" },
  { value: "monthly", label: "Mensal" },
] as const;

export function formatPriorityOptionLabel(
  priority: TodoPriority,
  prefixed = false,
): string {
  const label = PRIORITY_LABELS[priority];
  return prefixed ? `Prioridade: ${label}` : label;
}

export function formatPreAlertOptionLabel(
  option: Pick<PreAlertOption, "label" | "prefixedLabel">,
  prefixed = false,
): string {
  return prefixed ? option.prefixedLabel : option.label;
}

const PRIORITY_RANK: Record<TodoPriority, number> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const TODO_FENCE_RE = /```lumen-todo\s*\r?\n([\s\S]*?)```/;

export function isValidIsoDate(
  value: string | null | undefined,
): value is string {
  if (!value || !DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() === m - 1 &&
    check.getUTCDate() === d
  );
}

export function isValidClockTime(
  value: string | null | undefined,
): value is string {
  if (!value || !TIME_RE.test(value)) return false;
  const [hh, mm] = value.split(":").map(Number);
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;
}

export function formatLocalDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function todayIsoLocal(now = new Date()): string {
  return formatLocalDate(now);
}

export function dateForShortcut(
  shortcut: TodoDateShortcut,
  now = new Date(),
): string {
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  switch (shortcut) {
    case "today":
      return formatLocalDate(base);
    case "tomorrow":
      base.setDate(base.getDate() + 1);
      return formatLocalDate(base);
    case "inThreeDays":
      base.setDate(base.getDate() + 3);
      return formatLocalDate(base);
    case "nextMonday": {
      const dow = base.getDay(); // 0=Dom, 1=Seg ... 6=Sáb
      const delta = dow === 1 ? 7 : (8 - dow) % 7;
      base.setDate(base.getDate() + delta);
      return formatLocalDate(base);
    }
  }
}

export function formatTimeMinutes(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.floor(totalMinutes)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, "0");
  const mm = String(clamped % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function timeChipLabel(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.floor(totalMinutes)));
  const hh = Math.floor(clamped / 60);
  const mm = clamped % 60;
  return mm === 0
    ? `${hh}h`
    : `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

const WEEKDAY_SHORT_PT = [
  "Dom",
  "Seg",
  "Ter",
  "Qua",
  "Qui",
  "Sex",
  "Sáb",
] as const;
const MONTH_NAMES_PT = [
  "Janeiro",
  "Fevereiro",
  "Março",
  "Abril",
  "Maio",
  "Junho",
  "Julho",
  "Agosto",
  "Setembro",
  "Outubro",
  "Novembro",
  "Dezembro",
] as const;

export function monthYearTitle(year: number, monthIndex0: number): string {
  const name = MONTH_NAMES_PT[((monthIndex0 % 12) + 12) % 12] ?? "";
  return `${name} ${year}`;
}

export interface CalendarCell {
  iso: string;
  day: number;
  inMonth: boolean;
}

/** Grade semanal (Dom..Sáb) de 42 dias para renderizar um mês de calendário sem digitação. */
export function buildMonthGrid(
  year: number,
  monthIndex0: number,
): CalendarCell[] {
  const firstDay = new Date(year, monthIndex0, 1);
  const startOffset = firstDay.getDay(); // 0=Dom..6=Sab
  const start = new Date(year, monthIndex0, 1 - startOffset);
  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i++) {
    const cur = new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate() + i,
    );
    cells.push({
      iso: formatLocalDate(cur),
      day: cur.getDate(),
      inMonth: cur.getMonth() === monthIndex0 && cur.getFullYear() === year,
    });
  }
  return cells;
}

export function formatCalendarButtonLabel(
  isoDate: string | null,
  now = new Date(),
): string {
  if (!isValidIsoDate(isoDate)) return "Abrir calendário";
  const today = todayIsoLocal(now);
  const tomorrow = dateForShortcut("tomorrow", now);
  const [y, m, d] = isoDate.split("-").map(Number);
  const ddmm = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
  if (isoDate === today) return `Hoje · ${ddmm}`;
  if (isoDate === tomorrow) return `Amanhã · ${ddmm}`;
  const dow = WEEKDAY_SHORT_PT[new Date(y, m - 1, d).getDay()] ?? "";
  return `${dow}, ${ddmm}`;
}

export function formatClockButtonLabel(hhmm: string | null): string {
  return isValidClockTime(hhmm) ? hhmm : "Abrir relógio";
}

/** Normaliza texto para busca em português ignorando maiúsculas e acentos. */
export function foldPt(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function bucketFor(
  item: Pick<TodoItem, "done" | "due_date">,
  todayIso = todayIsoLocal(),
): TodoBucket {
  if (item.done) return "done";
  if (!isValidIsoDate(item.due_date)) return "unscheduled";
  if (item.due_date < todayIso) return "overdue";
  if (item.due_date === todayIso) return "today";
  return "upcoming";
}

function comparePending(a: TodoItem, b: TodoItem): number {
  const da = a.due_date ?? "9999-99-99";
  const db = b.due_date ?? "9999-99-99";
  if (da !== db) return da < db ? -1 : 1;
  const ta = a.due_time ?? "99:99";
  const tb = b.due_time ?? "99:99";
  if (ta !== tb) return ta < tb ? -1 : 1;
  const pa = PRIORITY_RANK[a.priority] ?? 2;
  const pb = PRIORITY_RANK[b.priority] ?? 2;
  if (pa !== pb) return pa - pb;
  return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;
}

export function groupTasks(
  items: TodoItem[],
  todayIso = todayIsoLocal(),
): GroupedTasks {
  const groups: GroupedTasks = {
    overdue: [],
    today: [],
    upcoming: [],
    unscheduled: [],
    done: [],
  };
  for (const item of items) {
    if (item.deleted_at) continue;
    groups[bucketFor(item, todayIso)].push(item);
  }
  groups.overdue.sort(comparePending);
  groups.today.sort(comparePending);
  groups.upcoming.sort(comparePending);
  groups.unscheduled.sort(comparePending);
  groups.done.sort((a, b) => {
    const ka = a.done_at ?? a.created_at;
    const kb = b.done_at ?? b.created_at;
    return ka > kb ? -1 : ka < kb ? 1 : 0;
  });
  return groups;
}

export function searchTodos(items: TodoItem[], query: string): TodoItem[] {
  const tokens = foldPt(query).split(/\s+/).filter(Boolean);
  const visible = items.filter((item) => !item.deleted_at);
  if (tokens.length === 0) return visible;
  return visible.filter((item) => {
    const haystack = foldPt(
      [
        item.text,
        item.due,
        item.due_date ?? "",
        item.due_time ?? "",
        PRIORITY_LABELS[item.priority] ?? item.priority,
        ...(item.tags ?? []).flatMap((tag) => [tag, `#${tag}`]),
        ...item.subtasks.map((s) => s.text),
      ].join(" "),
    );
    return tokens.every((tok) => haystack.includes(tok));
  });
}

export function formatDueLabel(
  item: Pick<TodoItem, "due_date" | "due_time" | "alert_minutes">,
  now = new Date(),
): string {
  if (!isValidIsoDate(item.due_date)) return "Sem data";
  const today = formatLocalDate(now);
  const tomorrow = dateForShortcut("tomorrow", now);
  let dateLabel: string;
  if (item.due_date === today) {
    dateLabel = "Hoje";
  } else if (item.due_date === tomorrow) {
    dateLabel = "Amanhã";
  } else {
    const [y, m, d] = item.due_date.split("-");
    dateLabel = `${d}/${m}/${y}`;
  }
  if (!isValidClockTime(item.due_time)) return dateLabel;
  const alert =
    item.alert_minutes > 0
      ? ` · aviso ${item.alert_minutes}m`
      : " · no horário";
  return `${dateLabel} · ${item.due_time}${alert}`;
}

export function recurrenceLabel(
  rec: TodoRecurrence | null | undefined,
): string {
  if (!rec) return "";
  switch (rec.frequency) {
    case "daily":
      return "Todos os dias";
    case "weekly":
      return "Semanal";
    case "monthly":
      return rec.day_of_month ? `Todo dia ${rec.day_of_month}` : "Mensal";
  }
}

export function buildRecurrence(
  freq: string,
  dueDate: string | null,
): TodoRecurrence | null {
  if (freq !== "daily" && freq !== "weekly" && freq !== "monthly") return null;
  if (freq === "daily") return { frequency: "daily" };
  const ref = dueDate ? new Date(`${dueDate}T12:00:00`) : new Date();
  if (freq === "weekly") {
    const jsDay = ref.getDay(); // 0=Dom..6=Sab -> 1=Seg..7=Dom
    const weekday = jsDay === 0 ? 7 : jsDay;
    return { frequency: "weekly", weekdays: [weekday] };
  }
  return { frequency: "monthly", day_of_month: ref.getDate() };
}

export function isAmbiguousProposal(
  proposal: Pick<TodoProposal, "date_state" | "time_state">,
): boolean {
  return (
    proposal.date_state === "ambiguous" || proposal.time_state === "ambiguous"
  );
}

export function isUnambiguousProposal(
  proposal: Pick<TodoProposal, "date_state" | "time_state">,
): boolean {
  return !isAmbiguousProposal(proposal);
}

export function buildUnambiguousConfirmInput(
  proposal: Pick<
    TodoProposal,
    | "title"
    | "date_state"
    | "due_date"
    | "time_state"
    | "due_time"
    | "priority"
    | "tags"
  >,
  defaultAlertMinutes = DEFAULT_SHORTCUT_SETTINGS.default_alert_minutes,
): ConfirmProposalInput {
  const tags = normalizeTags(proposal.tags);
  return {
    text: proposal.title,
    due_date: proposal.date_state === "explicit" ? proposal.due_date : null,
    due_time: proposal.time_state === "explicit" ? proposal.due_time : null,
    alert_minutes:
      defaultAlertMinutes ?? DEFAULT_SHORTCUT_SETTINGS.default_alert_minutes,
    priority: proposal.priority ?? "normal",
    ...(tags.length > 0 ? { tags } : {}),
    recurrence: null,
  };
}

export function normalizeTaskError(err: unknown): string {
  return String(err).replace(/^Error:\s*/, "");
}

export interface RunVoiceToggleParams {
  busy: boolean;
  recording: boolean;
  voiceStart: () => Promise<unknown>;
  voiceStop: () => Promise<TodoProposal>;
  onRecordingChange: (recording: boolean) => void;
  onBusyChange: (busy: boolean) => void;
  onClearError?: () => void;
  onStarted?: () => void;
  onProposal: (proposal: TodoProposal) => void | Promise<void>;
  onError: (message: string) => void;
  formatError?: (err: unknown, phase: "start" | "stop") => string;
  onSync?: () => void;
}

export async function runVoiceToggle(
  params: RunVoiceToggleParams,
): Promise<void> {
  if (params.busy) return;
  const formatError =
    params.formatError ?? ((err: unknown) => normalizeTaskError(err));
  params.onClearError?.();
  if (!params.recording) {
    try {
      await params.voiceStart();
      params.onRecordingChange(true);
      params.onStarted?.();
    } catch (err) {
      params.onError(formatError(err, "start"));
    }
    params.onSync?.();
    return;
  }

  params.onBusyChange(true);
  params.onSync?.();
  try {
    const proposal = await params.voiceStop();
    params.onRecordingChange(false);
    await params.onProposal(proposal);
  } catch (err) {
    params.onRecordingChange(false);
    params.onError(formatError(err, "stop"));
  } finally {
    params.onBusyChange(false);
    params.onSync?.();
  }
}

function asProposalState(value: unknown): TodoProposalState {
  if (value === "explicit" || value === "ambiguous") return value;
  return "unspecified";
}

function asPriority(value: unknown): TodoPriority {
  if (
    value === "low" ||
    value === "normal" ||
    value === "high" ||
    value === "urgent"
  )
    return value;
  return "normal";
}

/** Um item de proposta normalizado; `null` sem título. Datas só ficam se forem `explicit` e válidas. */
function parseProposalObject(
  raw: Record<string, unknown>,
  fallbackId: string,
): TodoProposal | null {
  const title =
    typeof raw.title === "string"
      ? raw.title.trim()
      : typeof raw.text === "string"
        ? raw.text.trim()
        : "";
  if (!title) return null;
  let date_state = asProposalState(raw.date_state);
  let due_date =
    typeof raw.due_date === "string" && isValidIsoDate(raw.due_date)
      ? raw.due_date
      : null;
  if (date_state !== "explicit" || !due_date) {
    due_date = null;
    if (date_state === "explicit") date_state = "unspecified";
  }
  let time_state = asProposalState(raw.time_state);
  let due_time =
    typeof raw.due_time === "string" && isValidClockTime(raw.due_time)
      ? raw.due_time
      : null;
  if (time_state !== "explicit" || !due_time) {
    due_time = null;
    if (time_state === "explicit") time_state = "unspecified";
  }
  return {
    id:
      typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : fallbackId,
    title,
    date_state,
    due_date,
    date_phrase:
      date_state === "ambiguous" && typeof raw.date_phrase === "string"
        ? raw.date_phrase
        : null,
    time_state,
    due_time,
    time_phrase:
      time_state === "ambiguous" && typeof raw.time_phrase === "string"
        ? raw.time_phrase
        : null,
    priority: asPriority(raw.priority),
  };
}

/** J10.2: no máximo tantos itens num cartão de várias tarefas. */
export const MAX_CHAT_PROPOSALS = 10;

/**
 * Extrai um bloco ```lumen-todo { ... } ``` da resposta do chat sem inventar datas/horas
 * quando o estado estiver `ambiguous` ou `unspecified`. Um objeto só é o cartão de uma tarefa
 * (formato de antes da J10); `{"itens":[…]}` é a lista da ferramenta `tarefas_propor` (J10.2).
 */
export function splitTodoProposal(markdown: string): {
  text: string;
  proposal: TodoProposal | null;
  proposals: TodoProposal[];
  isAmbiguous: boolean;
} {
  const none = {
    text: markdown,
    proposal: null,
    proposals: [],
    isAmbiguous: false,
  };
  const match = markdown.match(TODO_FENCE_RE);
  if (!match) return none;
  const stripped = markdown
    .replace(match[0], "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  try {
    const raw = JSON.parse(match[1].trim()) as Record<string, unknown>;
    if (Array.isArray(raw.itens)) {
      const stamp = Date.now();
      const proposals = raw.itens
        .slice(0, MAX_CHAT_PROPOSALS)
        .map((item, i) =>
          item && typeof item === "object"
            ? parseProposalObject(
                item as Record<string, unknown>,
                `chat-${stamp}-${i}`,
              )
            : null,
        )
        .filter((p): p is TodoProposal => p !== null);
      if (proposals.length === 0) return none;
      return {
        text: stripped,
        proposal: null,
        proposals,
        isAmbiguous: proposals.some(isAmbiguousProposal),
      };
    }
    const proposal = parseProposalObject(raw, `chat-${Date.now()}`);
    if (!proposal) return none;
    return {
      text: stripped,
      proposal,
      proposals: [],
      isAmbiguous: isAmbiguousProposal(proposal),
    };
  } catch {
    return none;
  }
}

/** J10.5: uma linha do resultado real, montada pelo Rust a partir do `verify`. */
export interface ReceiptLine {
  ok: boolean;
  texto: string;
}

const RECEIPT_FENCE_RE = /```lumen-recibo\s*\r?\n([\s\S]*?)```/g;

/** Separa da resposta os blocos ```lumen-recibo``` (o Rust tira os do modelo antes de pôr o dele). */
export function splitReceipt(markdown: string): {
  text: string;
  lines: ReceiptLine[];
} {
  const lines: ReceiptLine[] = [];
  const text = markdown
    .replace(RECEIPT_FENCE_RE, (_all, body: string) => {
      try {
        const raw = JSON.parse(body.trim()) as { linhas?: unknown };
        if (Array.isArray(raw.linhas)) {
          for (const l of raw.linhas) {
            if (
              l &&
              typeof l === "object" &&
              typeof (l as ReceiptLine).texto === "string"
            ) {
              lines.push({
                ok: (l as ReceiptLine).ok === true,
                texto: (l as ReceiptLine).texto,
              });
            }
          }
        }
      } catch {
        // Bloco ilegível: não vira linha, e sai do texto do mesmo jeito.
      }
      return "";
    })
    .replace(/```lumen-recibo[\s\S]*$/, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, lines };
}

let activeTaskReminder: TaskReminderPayload | null = null;
const taskReminderListeners = new Set<() => void>();

export function setActiveTaskReminder(payload: TaskReminderPayload) {
  activeTaskReminder = payload;
  taskReminderListeners.forEach((fn) => {
    fn();
  });
}

export function getActiveTaskReminder(): TaskReminderPayload | null {
  return activeTaskReminder;
}

export function onActiveTaskReminder(fn: () => void): () => void {
  taskReminderListeners.add(fn);
  return () => taskReminderListeners.delete(fn);
}
