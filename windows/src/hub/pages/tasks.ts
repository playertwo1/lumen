// Página Tarefas do Hub (L4 + Redesign Editorial Desktop):
// Lista limpa em Master-Detail responsivo com barra de captura, filtros sem acento,
// painel inspetor dedicado para propostas da IA ("IA propõe, usuário confirma") e
// edição completa de tarefas sem vazar controles comprimidos da Ilha.

import {
  type GoogleAgendaSnapshot,
  GoogleBridge,
  type GoogleCalendarEvent,
  type GoogleStatus,
  IS_TAURI,
  onEvent,
  TasksBridge,
} from "../../core/bridge";
import {
  alertBanner,
  liveBannerSlot,
  resetBannerDedupe,
  statusBanner,
} from "../../core/live-region";
import { scrollIntoViewRespectingMotion } from "../../core/motion";
import { Sound } from "../../core/sound";
import {
  type BulkRescheduleEntry,
  buildRecurrence,
  buildUnambiguousConfirmInput,
  collectTagCounts,
  DATE_SHORTCUT_LABELS,
  DEFAULT_SHORTCUT_SETTINGS,
  dateForShortcut,
  formatCalendarButtonLabel,
  formatClockButtonLabel,
  formatDueLabel,
  formatPreAlertOptionLabel,
  formatPriorityOptionLabel,
  formatTimeMinutes,
  groupTasks,
  isUnambiguousProposal,
  MAX_TODO_TAGS,
  normalizeTags,
  PRE_ALERT_OPTIONS,
  PRIORITY_LABELS,
  PRIORITY_ORDER,
  RECURRENCE_OPTIONS,
  recurrenceLabel,
  runVoiceToggle,
  searchTodos,
  type TaskSyncState,
  type TasksSnapshot,
  type TaskUndoAction,
  type TodoBucket,
  type TodoDateShortcut,
  type TodoItem,
  type TodoPriority,
  type TodoProposal,
  type TodoShortcutSettings,
  timeChipLabel,
  todayIsoLocal,
} from "../../core/tasks";
import { userErrorText } from "../../core/user-error";
import { t } from "../../i18n/runtime";
import {
  createModalHost,
  isBlockedByOpenOverlay,
  trapFocus,
} from "../../views/a11y";
import { clear, h, scrollableRegion } from "../../views/dom";
import { createDraftRecoveryStrip, hubDrafts } from "../drafts";
import { createCalendarPopover, createClockPopover } from "../schedule-picker";
import type { HubContext } from "../shell";
import {
  button,
  emptyState,
  errorState,
  fieldRow,
  icon,
  loadingState,
  segmented,
  select,
} from "../ui";

const TASKS_CAPTURE_DRAFT_KEY = "tasks.capture";
const TASKS_EDIT_DRAFT_PREFIX = "tasks.edit.";

type FilterKind = "all" | TodoBucket;

let activeCleanup: (() => void) | null = null;

function isInteractiveRowTarget(
  target: EventTarget | null,
  stopAt: HTMLElement,
): boolean {
  let cur = target as HTMLElement | null;
  while (cur && cur !== stopAt) {
    const tag = (cur.tagName ?? "").toUpperCase();
    if (
      tag === "BUTTON" ||
      tag === "INPUT" ||
      tag === "LABEL" ||
      tag === "SELECT" ||
      tag === "TEXTAREA" ||
      tag === "A" ||
      cur.classList?.contains("tasks-subtasks") ||
      cur.classList?.contains("tasks-conflict-card")
    ) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function isEditableFocusTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = (el.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (el.isContentEditable || el.getAttribute?.("contenteditable") === "true") {
    return true;
  }
  return false;
}

function isOverlayOrPopoverOpen(
  fieldsHandle: ScheduleFieldsHandle | null,
  inspectorModalActive = false,
  blockedViewEl?: HTMLElement | null,
): boolean {
  if (inspectorModalActive) return true;
  if (fieldsHandle?.hasOpenPopover()) return true;
  if (blockedViewEl && isBlockedByOpenOverlay(blockedViewEl)) return true;
  if (typeof document === "undefined") return false;
  const paletteScrim = document.querySelector?.(
    ".hub-palette-scrim",
  ) as HTMLElement | null;
  if (paletteScrim && !paletteScrim.hidden) return true;
  const openPopover = document.querySelector?.(
    ".tasks-calendar-popover, .tasks-clock-popover",
  ) as HTMLElement | null;
  if (openPopover && !openPopover.hidden) return true;
  return false;
}

function isInsideInspector(target: EventTarget | null): boolean {
  let cur = target as HTMLElement | null;
  while (cur) {
    if (cur.classList?.contains("tasks-inspector")) return true;
    cur = cur.parentElement;
  }
  return false;
}

function isInteractiveControlTarget(target: EventTarget | null): boolean {
  let cur = target as HTMLElement | null;
  while (cur) {
    const tag = (cur.tagName ?? "").toUpperCase();
    if (
      tag === "BUTTON" ||
      tag === "INPUT" ||
      tag === "A" ||
      tag === "SELECT" ||
      tag === "TEXTAREA"
    ) {
      return true;
    }
    if (cur.classList?.contains("tasks-item")) return false;
    cur = cur.parentElement;
  }
  return false;
}

function undoMessage(action: TaskUndoAction): string {
  switch (action.kind) {
    case "create":
      return action.dueSummary
        ? `Tarefa criada: ${action.title} · ${action.dueSummary}`
        : `Tarefa criada: ${action.title}`;
    case "complete":
      return `Tarefa concluída: "${action.title}"`;
    case "delete":
      return `Tarefa removida: "${action.title}"`;
    case "snooze":
      return `Tarefa adiada: "${action.title}"`;
    case "bulk_reschedule":
    case "bulk_delete":
      return action.label;
  }
}

function formatSyncTimestamp(iso: string | null | undefined): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function safeSyncError(raw: string | null | undefined): string {
  if (!raw) return "";
  return userErrorText(raw, "Não foi possível sincronizar as tarefas agora.", {
    context: "hub.tasks.sync",
  });
}

function emptySnapshot(): TasksSnapshot {
  return {
    items: [],
    shortcuts: { ...DEFAULT_SHORTCUT_SETTINGS },
    shortcuts_sync: { blocked: false, warning: null },
    windows_notifications_available: false,
    voice_ready: false,
    recording: false,
    quarantined_file: null,
    sync: {
      state: "local_only",
      paired: false,
      device_id: "",
      pending_outbox: 0,
      pending_peer: null,
      last_synced_at: null,
      last_error: null,
      quarantined_count: 0,
      poison_count: 0,
      revoked: false,
      conflicts: [],
      unsynced_item_ids: [],
    },
  };
}

/** Resposta nula ou incompleta vira uma lista vazia, em vez de derrubar a página. */
function completeSnapshot(
  loaded: TasksSnapshot | null | undefined,
): TasksSnapshot {
  const empty = emptySnapshot();
  if (!loaded || !Array.isArray(loaded.items)) return empty;
  return {
    ...empty,
    ...loaded,
    shortcuts: loaded.shortcuts ?? empty.shortcuts,
    shortcuts_sync: loaded.shortcuts_sync ?? empty.shortcuts_sync,
  };
}

function setElementHidden(el: HTMLElement, hidden: boolean) {
  el.hidden = hidden;
  if (hidden) el.setAttribute("hidden", "");
  else el.removeAttribute("hidden");
}

interface ScheduleFieldValues {
  title: string;
  dueDate: string | null;
  dueTime: string | null;
  priority: TodoPriority;
  alertMinutes: number;
  recurrenceFreq: string;
  tags: string[];
}

function baselineForItem(item: TodoItem): ScheduleFieldValues {
  return {
    title: item.text,
    dueDate: item.due_date ?? null,
    dueTime: item.due_time ?? null,
    priority: item.priority,
    alertMinutes: item.alert_minutes,
    recurrenceFreq: item.recurrence?.frequency ?? "",
    tags: normalizeTags(item.tags),
  };
}

function isScheduleDirty(
  a: ScheduleFieldValues,
  b: ScheduleFieldValues,
): boolean {
  const aTags = normalizeTags(a.tags);
  const bTags = normalizeTags(b.tags);
  const tagsChanged =
    aTags.length !== bTags.length || aTags.some((t, i) => t !== bTags[i]);
  return (
    a.title !== b.title ||
    a.dueDate !== b.dueDate ||
    a.dueTime !== b.dueTime ||
    a.priority !== b.priority ||
    a.alertMinutes !== b.alertMinutes ||
    a.recurrenceFreq !== b.recurrenceFreq ||
    tagsChanged
  );
}

function isValidScheduleDraft(value: unknown): value is ScheduleFieldValues {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<ScheduleFieldValues>;
  return (
    typeof v.title === "string" &&
    (v.dueDate === null || typeof v.dueDate === "string") &&
    (v.dueTime === null || typeof v.dueTime === "string") &&
    typeof v.priority === "string" &&
    typeof v.alertMinutes === "number" &&
    typeof v.recurrenceFreq === "string"
  );
}

interface ScheduleFieldsHandle {
  el: HTMLElement;
  titleInput: HTMLInputElement;
  getValues(): ScheduleFieldValues;
  setShortcuts(next: TodoShortcutSettings): void;
  hasOpenPopover(): boolean;
  closePopover(restoreFocus?: boolean): void;
  focusTitle(): void;
}

function createScheduleFields(
  initial: ScheduleFieldValues,
  initialShortcuts: TodoShortcutSettings,
  opts: {
    onSubmitShortcut: () => void;
    onCancelShortcut: () => void;
    onTitleChange?: (title: string) => void;
    onChange?: (values: ScheduleFieldValues) => void;
    onSavePreset?: (minutes: number) => Promise<TodoShortcutSettings>;
    onRemovePreset?: (minutes: number) => Promise<TodoShortcutSettings>;
    getSuggestedTags?: () => string[];
  },
): ScheduleFieldsHandle {
  let shortcuts = initialShortcuts;
  let title = initial.title;
  let dueDate = initial.dueDate;
  let dueTime = initial.dueTime;
  let priority = initial.priority;
  let alertMinutes = initial.alertMinutes;
  let recurrenceFreq = initial.recurrenceFreq;
  let tags = normalizeTags(initial.tags);
  let activePicker: "calendar" | "time" | "preset" | null = null;
  let lastTriggerBtn: HTMLButtonElement | null = null;

  const titleInput = h("input", {
    type: "text",
    class: "hub-input",
    value: title,
    placeholder: "Título da tarefa",
    "aria-label": "Título da tarefa",
    spellcheck: "false",
  }) as HTMLInputElement;
  titleInput.value = title;

  const calendarBtnLabel = h("span", { class: "tasks-picker-btn-label" });
  const calendarBtn = h(
    "button",
    {
      type: "button",
      class: "hub-btn tasks-picker-btn",
      "aria-expanded": "false",
      onclick: () => togglePicker("calendar", calendarBtn),
    },
    icon("calendar"),
    calendarBtnLabel,
  ) as HTMLButtonElement;

  const clockBtnLabel = h("span", { class: "tasks-picker-btn-label" });
  const clockBtn = h(
    "button",
    {
      type: "button",
      class: "hub-btn tasks-picker-btn",
      "aria-expanded": "false",
      onclick: () => togglePicker("time", clockBtn),
    },
    icon("clock"),
    clockBtnLabel,
  ) as HTMLButtonElement;

  const addPresetBtn = h(
    "button",
    {
      type: "button",
      class: "hub-btn sm tasks-preset-add",
      "aria-label": "Criar horário predefinido",
      "aria-expanded": "false",
      onclick: () => togglePicker("preset", addPresetBtn),
    },
    icon("plus"),
    h("span", { text: "Predefinido" }),
  ) as HTMLButtonElement;

  const prioSelect = h(
    "select",
    { class: "hub-select", "aria-label": "Prioridade" },
    ...PRIORITY_ORDER.map((p) =>
      h("option", { value: p, text: formatPriorityOptionLabel(p) }),
    ),
  ) as HTMLSelectElement;
  prioSelect.value = priority;

  const alertSelect = h(
    "select",
    { class: "hub-select", "aria-label": "Pré-alerta" },
    ...PRE_ALERT_OPTIONS.map((opt) =>
      h("option", {
        value: opt.value,
        text: formatPreAlertOptionLabel(opt),
      }),
    ),
  ) as HTMLSelectElement;
  alertSelect.value = String(alertMinutes);

  const alertHint = h("span", {
    class: "tasks-field-hint",
    text: "Defina dia e horário para ativar o lembrete",
    hidden: true,
  });

  const recSelect = h(
    "select",
    { class: "hub-select", "aria-label": "Repetição" },
    ...RECURRENCE_OPTIONS.map((opt) =>
      h("option", { value: opt.value, text: opt.label }),
    ),
  ) as HTMLSelectElement;
  recSelect.value = recurrenceFreq;

  const dateChipsRow = h("div", { class: "tasks-chip-row" });
  const dateButtons = new Map<TodoDateShortcut | "none", HTMLButtonElement>();
  const timeChipsRow = h("div", { class: "tasks-chip-row" });
  const timeButtons = new Map<string, HTMLButtonElement>();

  const datePopoverSlot = h("div", {
    class: "tasks-picker-slot",
    hidden: true,
  });
  setElementHidden(datePopoverSlot, true);
  const timePopoverSlot = h("div", {
    class: "tasks-picker-slot",
    hidden: true,
  });
  setElementHidden(timePopoverSlot, true);

  function snapshotValues(): ScheduleFieldValues {
    return {
      title: titleInput.value.trim(),
      dueDate,
      dueTime: dueDate ? dueTime : null,
      priority,
      alertMinutes,
      recurrenceFreq,
      tags: [...tags],
    };
  }

  function emitChange() {
    opts.onChange?.(snapshotValues());
  }

  function rebuildDateChips() {
    clear(dateChipsRow);
    dateButtons.clear();
    for (const key of shortcuts.enabled_date_shortcuts) {
      const btn = h("button", {
        type: "button",
        class: "tasks-chip",
        text: DATE_SHORTCUT_LABELS[key],
        "aria-pressed": "false",
        onclick: () => {
          dueDate = dateForShortcut(key);
          syncUI();
          emitChange();
        },
      }) as HTMLButtonElement;
      dateButtons.set(key, btn);
      dateChipsRow.append(btn);
    }
    const noDateBtn = h("button", {
      type: "button",
      class: "tasks-chip tasks-chip-neutral",
      text: "Sem data",
      "aria-pressed": "false",
      onclick: () => {
        dueDate = null;
        dueTime = null;
        syncUI();
        emitChange();
      },
    }) as HTMLButtonElement;
    dateButtons.set("none", noDateBtn);
    dateChipsRow.append(noDateBtn);
  }

  function rebuildTimeChips() {
    clear(timeChipsRow);
    timeButtons.clear();
    for (const mins of shortcuts.time_shortcuts_minutes) {
      const hhmm = formatTimeMinutes(mins);
      const btn = h("button", {
        type: "button",
        class: "tasks-chip",
        text: timeChipLabel(mins),
        "aria-pressed": "false",
        onclick: () => {
          if (!dueDate) {
            dueDate = dateForShortcut("today");
          }
          dueTime = hhmm;
          syncUI();
          emitChange();
        },
      }) as HTMLButtonElement;
      timeButtons.set(hhmm, btn);
      timeChipsRow.append(btn);
    }
    const noTimeBtn = h("button", {
      type: "button",
      class: "tasks-chip tasks-chip-neutral",
      text: "Sem hora",
      "aria-pressed": "false",
      onclick: () => {
        dueTime = null;
        syncUI();
        emitChange();
      },
    }) as HTMLButtonElement;
    timeButtons.set("none", noTimeBtn);
    timeChipsRow.append(noTimeBtn, addPresetBtn);
  }

  let releasePopoverTrap: (() => void) | null = null;

  function closePopover(restoreFocus = false) {
    releasePopoverTrap?.();
    releasePopoverTrap = null;
    activePicker = null;
    clear(datePopoverSlot);
    clear(timePopoverSlot);
    setElementHidden(datePopoverSlot, true);
    setElementHidden(timePopoverSlot, true);
    calendarBtn.setAttribute("aria-expanded", "false");
    clockBtn.setAttribute("aria-expanded", "false");
    addPresetBtn.setAttribute("aria-expanded", "false");
    if (
      restoreFocus &&
      lastTriggerBtn &&
      lastTriggerBtn.isConnected !== false
    ) {
      lastTriggerBtn.focus();
    }
    lastTriggerBtn = null;
  }

  function openCalendar() {
    const pop = createCalendarPopover({
      initialDate: dueDate,
      onSelect: (iso) => {
        dueDate = iso;
        if (!dueDate) dueTime = null;
        syncUI();
        emitChange();
      },
      onClose: () => closePopover(true),
    });
    clear(datePopoverSlot);
    datePopoverSlot.append(pop);
    setElementHidden(datePopoverSlot, false);
    calendarBtn.setAttribute("aria-expanded", "true");
    releasePopoverTrap = trapFocus(pop, { onEscape: () => closePopover(true) });
    scrollSlotInsideInspector(datePopoverSlot);
  }

  function scrollSlotInsideInspector(slot: HTMLElement) {
    const body =
      typeof el.closest === "function"
        ? (el.closest(".tasks-inspector-body") as HTMLElement | null)
        : null;
    if (!body) return;
    requestAnimationFrame(() => {
      const slotBottom = slot.offsetTop + slot.offsetHeight;
      if (slotBottom > body.scrollTop + body.clientHeight) {
        body.scrollTop = Math.max(0, slot.offsetTop - 12);
      }
    });
  }

  function openClock(mode: "time" | "preset") {
    const pop = createClockPopover({
      mode,
      initialTime: dueTime,
      presets: shortcuts.time_shortcuts_minutes,
      onApplyTime: (hhmm) => {
        dueTime = hhmm;
        if (dueTime && !dueDate) dueDate = dateForShortcut("today");
        syncUI();
        emitChange();
      },
      onSavePreset: async (minutes) => {
        if (!opts.onSavePreset) return;
        const next = await opts.onSavePreset(minutes);
        shortcuts = next;
        rebuildTimeChips();
        if (mode === "preset") {
          dueTime = formatTimeMinutes(minutes);
          if (!dueDate) dueDate = dateForShortcut("today");
        }
        syncUI();
        emitChange();
      },
      onRemovePreset: async (minutes) => {
        if (!opts.onRemovePreset) return;
        const next = await opts.onRemovePreset(minutes);
        shortcuts = next;
        rebuildTimeChips();
        syncUI();
      },
      onClose: () => closePopover(true),
    });
    clear(timePopoverSlot);
    timePopoverSlot.append(pop);
    setElementHidden(timePopoverSlot, false);
    if (mode === "time") clockBtn.setAttribute("aria-expanded", "true");
    else addPresetBtn.setAttribute("aria-expanded", "true");
    releasePopoverTrap = trapFocus(pop, { onEscape: () => closePopover(true) });
    scrollSlotInsideInspector(timePopoverSlot);
  }

  function togglePicker(
    kind: "calendar" | "time" | "preset",
    trigger: HTMLButtonElement,
  ) {
    if (activePicker === kind) {
      closePopover(false);
      return;
    }
    closePopover(false);
    activePicker = kind;
    lastTriggerBtn = trigger;
    if (kind === "calendar") openCalendar();
    else openClock(kind);
  }

  function syncUI() {
    for (const [k, btn] of dateButtons) {
      const active =
        k === "none" ? dueDate === null : dueDate === dateForShortcut(k);
      btn.classList.toggle("on", active);
      btn.setAttribute("aria-pressed", String(active));
    }
    for (const [k, btn] of timeButtons) {
      const active = k === "none" ? dueTime === null : dueTime === k;
      btn.classList.toggle("on", active);
      btn.setAttribute("aria-pressed", String(active));
    }

    const calLabel = formatCalendarButtonLabel(dueDate);
    calendarBtnLabel.textContent = calLabel;
    calendarBtn.classList.toggle("on", dueDate !== null);
    calendarBtn.setAttribute(
      "aria-label",
      dueDate ? `Abrir calendário (${calLabel})` : "Abrir calendário",
    );

    const clkLabel = formatClockButtonLabel(dueTime);
    clockBtnLabel.textContent = clkLabel;
    clockBtn.classList.toggle("on", dueTime !== null);
    clockBtn.setAttribute(
      "aria-label",
      dueTime ? `Abrir relógio (${clkLabel})` : "Abrir relógio",
    );

    const alertDisabled = !dueDate || !dueTime;
    alertSelect.disabled = alertDisabled;
    setElementHidden(alertHint, !alertDisabled);
  }

  titleInput.addEventListener("input", () => {
    title = titleInput.value;
    opts.onTitleChange?.(title);
    emitChange();
  });
  titleInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      opts.onSubmitShortcut();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (activePicker) closePopover(true);
      else opts.onCancelShortcut();
    }
  });
  prioSelect.addEventListener("change", () => {
    priority = prioSelect.value as TodoPriority;
    emitChange();
  });
  alertSelect.addEventListener("change", () => {
    alertMinutes = Number(alertSelect.value) || 0;
    emitChange();
  });
  recSelect.addEventListener("change", () => {
    recurrenceFreq = recSelect.value;
    emitChange();
  });

  const tagChipsRow = h("div", { class: "tasks-tag-chips" });
  const tagListId = `tasks-tag-suggestions-${Math.random().toString(36).slice(2, 8)}`;
  const tagDatalist = h("datalist", { id: tagListId });
  const tagInput = h("input", {
    type: "text",
    class: "hub-input tasks-tag-input",
    placeholder: "Adicionar #tag (Enter)",
    "aria-label": "Adicionar tag",
    list: tagListId,
    spellcheck: "false",
    autocomplete: "off",
  }) as HTMLInputElement;

  function renderTagChips() {
    clear(tagChipsRow);
    for (const tag of tags) {
      const chipBtn = h(
        "button",
        {
          type: "button",
          class: "tasks-tag-removable",
          "aria-label": `Remover tag #${tag}`,
          onclick: () => {
            tags = tags.filter((t) => t !== tag);
            renderTagChips();
            emitChange();
          },
        },
        h("span", { text: `#${tag}` }),
        h("span", {
          class: "tasks-tag-remove-x",
          "aria-hidden": "true",
          text: "×",
        }),
      );
      tagChipsRow.append(chipBtn);
    }
    clear(tagDatalist);
    for (const sug of opts.getSuggestedTags?.() ?? []) {
      if (!tags.includes(sug)) {
        tagDatalist.append(h("option", { value: `#${sug}` }));
      }
    }
    tagInput.disabled = tags.length >= MAX_TODO_TAGS;
  }

  function addRawTags(raw: string) {
    const parts = raw.split(/[\s,]+/).filter(Boolean);
    if (parts.length === 0) return;
    const next = normalizeTags([...tags, ...parts]);
    if (next.length !== tags.length || next.some((t, i) => t !== tags[i])) {
      tags = next;
      renderTagChips();
      emitChange();
    }
  }

  tagInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === ",") {
      const raw = tagInput.value.trim();
      if (raw) {
        e.preventDefault();
        addRawTags(raw);
        tagInput.value = "";
      }
    } else if (e.key === "Backspace" && !tagInput.value && tags.length > 0) {
      tags = tags.slice(0, -1);
      renderTagChips();
      emitChange();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      opts.onCancelShortcut();
    }
  });
  tagInput.addEventListener("blur", () => {
    const raw = tagInput.value.trim();
    if (raw) {
      addRawTags(raw);
      tagInput.value = "";
    }
  });

  rebuildDateChips();
  rebuildTimeChips();
  renderTagChips();
  syncUI();

  const el = h(
    "div",
    { class: "tasks-inspector-section" },
    h(
      "div",
      { class: "tasks-field-stack" },
      h("span", { class: "tasks-field-label", text: "Título" }),
      titleInput,
    ),
    h(
      "div",
      { class: "tasks-field-stack" },
      h(
        "div",
        { class: "tasks-schedule-head" },
        h("span", { class: "tasks-field-label", text: "Dia" }),
        calendarBtn,
      ),
      dateChipsRow,
      datePopoverSlot,
    ),
    h(
      "div",
      { class: "tasks-field-stack" },
      h(
        "div",
        { class: "tasks-schedule-head" },
        h("span", { class: "tasks-field-label", text: "Horário" }),
        clockBtn,
      ),
      timeChipsRow,
      timePopoverSlot,
    ),
    h(
      "div",
      { class: "tasks-inspector-grid" },
      h(
        "label",
        { class: "tasks-field-stack" },
        h("span", { class: "tasks-field-label", text: "Prioridade" }),
        prioSelect,
      ),
      h(
        "label",
        { class: "tasks-field-stack" },
        h("span", { class: "tasks-field-label", text: "Pré-alerta" }),
        alertSelect,
        alertHint,
      ),
    ),
    h(
      "label",
      { class: "tasks-field-stack" },
      h("span", { class: "tasks-field-label", text: "Repetição" }),
      recSelect,
    ),
    h(
      "div",
      { class: "tasks-field-stack tasks-tag-editor" },
      h("span", { class: "tasks-field-label", text: "Tags" }),
      tagChipsRow,
      tagInput,
      tagDatalist,
    ),
  );

  return {
    el,
    titleInput,
    getValues: snapshotValues,
    setShortcuts(next) {
      shortcuts = next;
      rebuildTimeChips();
      syncUI();
    },
    hasOpenPopover: () => activePicker !== null,
    closePopover,
    focusTitle() {
      titleInput.focus();
      titleInput.select();
    },
  };
}

export async function tasksPage(
  container: HTMLElement,
  _ctx: HubContext,
): Promise<void> {
  activeCleanup?.();
  activeCleanup = null;

  interface TasksPageState {
    filter: FilterKind;
    query: string;
    editingId: string | null;
    tagFilter?: string[];
    untaggedOnly?: boolean;
  }

  const navTarget = _ctx?.consumeNavigationTarget?.() ?? null;
  const savedState = _ctx?.getPageState?.<TasksPageState>("tasks");
  let initialLoadError: string | null = null;
  let hasLoaded = !IS_TAURI;
  let snap: TasksSnapshot = emptySnapshot();
  if (IS_TAURI) {
    const loadingCard = loadingState("Carregando lembretes…");
    loadingCard.append(
      h(
        "div",
        {
          class: "hub-sk-list",
          "aria-hidden": "true",
          style:
            "width:100%;max-width:520px;display:flex;flex-direction:column;gap:8px;margin-top:8px",
        },
        h("div", { class: "hub-sk", style: "height:14px;width:68%" }),
        h("div", { class: "hub-sk", style: "height:12px;width:48%" }),
        h("div", { class: "hub-sk", style: "height:14px;width:58%" }),
      ),
    );
    clear(container);
    container.append(loadingCard);
    try {
      snap = completeSnapshot(await TasksBridge.stateOrThrow());
      hasLoaded = true;
    } catch (err) {
      initialLoadError = userErrorText(
        err,
        "Não foi possível carregar as tarefas.",
        { context: "hub.tasks.load" },
      );
    }
  } else {
    snap = completeSnapshot(await TasksBridge.state());
  }
  let filter: FilterKind = savedState?.filter ?? "all";
  let query = savedState?.query ?? "";
  let tagFilter: string[] = normalizeTags(savedState?.tagFilter);
  let untaggedOnly =
    Boolean(savedState?.untaggedOnly) && tagFilter.length === 0;
  let draftProposal: TodoProposal | null = null;
  let editingId: string | null =
    !navTarget?.taskId &&
    savedState?.editingId &&
    snap.items.some((item) => item.id === savedState.editingId)
      ? savedState.editingId
      : null;

  function persistState() {
    _ctx?.setPageState?.<TasksPageState>("tasks", {
      filter,
      query,
      editingId,
      tagFilter,
      untaggedOnly,
    });
  }

  function allKnownTags(): string[] {
    return collectTagCounts(snap.items).map((entry) => entry.tag);
  }
  let focusTaskId: string | null = navTarget?.taskId ?? null;
  let activeTaskId: string | null = navTarget?.taskId ?? null;
  const selectedIds = new Set<string>();
  let selectionAnchorId: string | null = null;
  let visibleOrder: TodoItem[] = [];
  // Concluídas ficam recolhidas na visão "Todas" até o usuário pedir.
  let showDone = false;
  let draftTargetKey: string | null = null;
  let activeDraft: ScheduleFieldValues | null = null;
  let activeFieldsHandle: ScheduleFieldsHandle | null = null;
  let activeSubmit: (() => void) | null = null;
  let pendingCaptureText = "";
  let restoredEditId: string | null = null;
  let lastInvokerKey:
    | { kind: "capture" }
    | { kind: "edit"; taskId: string }
    | null = null;
  let undoAction: TaskUndoAction | null = null;
  let statusError = "";
  let busy = false;
  let syncing = false;
  let recording = snap.recording;

  const captureInput = h("input", {
    type: "text",
    class: "hub-input tasks-capture-input",
    placeholder: "Nova tarefa… ex.: ligar pro contador amanhã 9h",
    "aria-label": "Nova tarefa",
    spellcheck: "false",
  }) as HTMLInputElement;
  captureInput.value = "";

  const searchInput = h("input", {
    type: "search",
    class: "hub-input tasks-search-input",
    placeholder: "Buscar tarefas…",
    "aria-label": "Buscar tarefas",
    value: query,
    spellcheck: "false",
  }) as HTMLInputElement;
  searchInput.value = query;

  const proposeBtn = button(
    "Propor",
    () => void handleProposeText(),
    "primary",
  );
  const micBtn = button(
    recording ? "Concluir voz" : "Ditar",
    () => void handleToggleVoice(),
  );

  const syncBar = statusBanner({
    class: "tasks-sync-bar",
  });
  const errorBanner = liveBannerSlot({
    class: "tasks-banner warn",
    politeness: "assertive",
    hideWhenEmpty: true,
  });
  const pageStatusBanner = liveBannerSlot({
    class: "tasks-banner info",
    hideWhenEmpty: true,
  });
  const captureConfirmSlot = h("div", { class: "tasks-capture-confirm-slot" });
  const undoSlot = h("div");
  const bulkSlot = h("div", { class: "tasks-bulk-slot", hidden: true });
  const filterSlot = h("div");
  const tagSlot = h("div", { class: "tasks-tag-slot" });
  const listSlot = h("div", { class: "tasks-sections" });
  const inspectorSlot = h("aside", {
    class: "tasks-inspector",
    "aria-label": t("Task details"),
    hidden: true,
    tabindex: "-1",
  });
  const googleSlot = h("section", {
    class: "tasks-google-panel",
    hidden: true,
  });
  const workspaceEl = h("div", { class: "tasks-workspace" });
  let syncNowBtn: HTMLButtonElement | null = null;
  let googleStatus: GoogleStatus | null = null;
  let googleAgenda: GoogleAgendaSnapshot | null = null;
  let googleEvents: GoogleCalendarEvent[] = [];
  let googleBusy = false;
  let googleNotice = "";
  let googleErr = "";
  let googleConfirmRestore = false;

  function formatCalendarTime(ev: GoogleCalendarEvent): string {
    const zone = ev.timeZone ? ` · ${ev.timeZone}` : "";
    if (ev.allDay) {
      const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(ev.start);
      return day
        ? `${day[3]}/${day[2]} · Dia inteiro${zone}`
        : `${ev.start} · Dia inteiro${zone}`;
    }
    const clock = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(ev.start);
    if (!clock) return `${ev.start}${zone}`;
    return `${clock[3]}/${clock[2]} · ${clock[4]}:${clock[5]}${zone}`;
  }

  function renderGooglePanel() {
    clear(googleSlot);
    if (!googleStatus) {
      setElementHidden(googleSlot, true);
      return;
    }
    setElementHidden(googleSlot, false);

    const headBadge = googleStatus.connected
      ? h("span", {
          class: "tasks-sync-pill synced",
          text: googleStatus.email ?? "Google conectado",
        })
      : h("span", {
          class: "tasks-sync-pill local",
          text: "Google desconectado",
        });
    const head = h(
      "div",
      { class: "tasks-google-head" },
      h(
        "div",
        { class: "tasks-google-title-wrap" },
        h("h2", { text: "Google Calendar e Backup" }),
        headBadge,
      ),
    );

    if (!googleStatus.connected) {
      googleSlot.append(
        head,
        h("p", {
          class: "tasks-privacy-caption",
          text: googleStatus.configured
            ? "Projeto OAuth configurado. Entre com sua conta Google em Ajustes → Integrações para ver sua agenda e ativar backup."
            : "Configure sua conta Google em Ajustes → Integrações para ver eventos do Calendar e fazer backup em Segunda Mente/Lumen-PC.",
        }),
      );
      return;
    }

    const actions = h("div", { class: "tasks-google-actions" });
    const refreshEventsBtn = button(
      "Atualizar agenda",
      () => void refreshGoogleState(),
    );
    refreshEventsBtn.disabled = googleBusy;
    const backupBtn = button(
      googleBusy ? "Sincronizando…" : "Fazer backup agora",
      () => {
        void (async () => {
          googleBusy = true;
          googleErr = "";
          googleNotice = "";
          googleConfirmRestore = false;
          renderGooglePanel();
          try {
            const res = await GoogleBridge.backupNow();
            googleStatus = await GoogleBridge.status();
            googleNotice = `Backup salvo em ${res.driveFolder} (${res.notesCount} notas).`;
          } catch (err) {
            googleErr = userErrorText(
              err,
              "Não foi possível fazer o backup no Google Drive.",
              { context: "hub.tasks.googleBackup" },
            );
          } finally {
            googleBusy = false;
            renderGooglePanel();
          }
        })();
      },
    );
    backupBtn.disabled = googleBusy;

    const restoreBtn = button("Restaurar backup", () => {
      googleConfirmRestore = true;
      googleNotice = "";
      googleErr = "";
      renderGooglePanel();
    });
    restoreBtn.disabled = googleBusy;
    actions.append(refreshEventsBtn, backupBtn, restoreBtn);
    head.append(actions);

    const lastBakLabel = googleStatus.lastBackupAt
      ? new Date(googleStatus.lastBackupAt).toLocaleString("pt-BR")
      : "Ainda não realizado";
    const metaRow = h("div", {
      class: "tasks-privacy-caption",
      text: `Drive: ${googleStatus.driveFolder} · Backup semanal: ${googleStatus.weeklyBackupEnabled ? "ativado" : "desativado"} · Último backup: ${lastBakLabel}`,
    });

    const eventsWrap = h("div", { class: "tasks-google-events" });
    const agendaState = googleAgenda?.state ?? "offline";
    const calendarLabel = `Agenda ${googleAgenda?.calendarName || "principal"}`;
    eventsWrap.append(
      h("div", { class: "tasks-privacy-caption", text: calendarLabel }),
    );
    if (agendaState === "reconnect") {
      eventsWrap.append(
        h("div", {
          class: "tasks-privacy-caption",
          text: "Reconecte o Google Agenda.",
        }),
      );
    } else if (agendaState === "offline" && googleEvents.length === 0) {
      eventsWrap.append(
        h("div", {
          class: "tasks-privacy-caption",
          text: "Sem conexão com o Google Agenda.",
        }),
      );
    } else if (googleEvents.length === 0) {
      eventsWrap.append(
        h("div", {
          class: "tasks-privacy-caption",
          text: "Sem eventos no calendário principal.",
        }),
      );
    } else {
      if (agendaState === "offline") {
        eventsWrap.append(
          h("div", {
            class: "tasks-privacy-caption",
            text: "Sem conexão. Mostrando a última agenda salva neste computador.",
          }),
        );
      }
      for (const ev of googleEvents) {
        eventsWrap.append(
          h(
            "div",
            { class: "tasks-google-event-row" },
            h("span", {
              class: "tasks-google-event-time",
              text: formatCalendarTime(ev),
            }),
            h("span", { class: "tasks-google-event-name", text: ev.summary }),
          ),
        );
      }
    }

    let confirmRestoreBox: HTMLElement | null = null;
    if (googleConfirmRestore) {
      const confirmBtn = button(
        "Confirmar restauração",
        () => {
          void (async () => {
            googleBusy = true;
            googleErr = "";
            googleNotice = "";
            renderGooglePanel();
            try {
              const res = await GoogleBridge.restoreBackup();
              googleConfirmRestore = false;
              await reload();
              googleStatus = await GoogleBridge.status();
              googleNotice = `Backup restaurado (${res.notesRestored} notas). Snapshot local salvo antes.`;
            } catch (err) {
              googleErr = userErrorText(
                err,
                "Não foi possível restaurar o backup do Google Drive.",
                { context: "hub.tasks.googleRestore" },
              );
            } finally {
              googleBusy = false;
              renderGooglePanel();
            }
          })();
        },
        "primary",
      );
      confirmBtn.disabled = googleBusy;
      const cancelBtn = button("Cancelar", () => {
        googleConfirmRestore = false;
        renderGooglePanel();
      });
      cancelBtn.disabled = googleBusy;
      confirmRestoreBox = h(
        "div",
        { class: "tasks-google-confirm" },
        h("span", {
          class: "tasks-privacy-caption",
          text: "Restaurar sobrescreve tarefas, notas (.json) e personas com a cópia da nuvem (um snapshot de segurança será gravado antes).",
        }),
        h("div", { class: "tasks-google-actions" }, confirmBtn, cancelBtn),
      );
    }

    const noticeEl = googleNotice
      ? statusBanner({
          class: "tasks-banner info",
          text: googleNotice,
          dedupeKey: "tasks-google-notice",
        })
      : null;
    if (!googleNotice) resetBannerDedupe("tasks-google-notice", "polite");
    const persistedBackupErr = googleStatus.lastBackupError
      ? userErrorText(
          googleStatus.lastBackupError,
          "Falha no último backup automático do Google Drive.",
          { context: "hub.tasks.googleBackupPersisted", silent: true },
        )
      : "";
    const effectiveGoogleErr = googleErr || persistedBackupErr;
    const errEl = effectiveGoogleErr
      ? alertBanner({
          class: "tasks-banner warn",
          text: effectiveGoogleErr,
          dedupeKey: "tasks-google-err",
        })
      : null;
    if (!effectiveGoogleErr) resetBannerDedupe("tasks-google-err", "assertive");
    googleSlot.append(head, metaRow, eventsWrap);
    if (confirmRestoreBox) googleSlot.append(confirmRestoreBox);
    if (noticeEl) googleSlot.append(noticeEl);
    if (errEl) googleSlot.append(errEl);
  }

  let disposed = false;

  async function refreshGoogleState() {
    try {
      const st = await GoogleBridge.status();
      if (disposed) return;
      googleStatus = st;
      if (st.connected) {
        try {
          const agenda = await GoogleBridge.agendaSnapshot();
          if (disposed) return;
          googleAgenda = agenda;
          googleEvents =
            googleAgenda.state === "reconnect" ||
            googleAgenda.state === "not_connected"
              ? []
              : googleAgenda.events;
        } catch {
          if (disposed) return;
          googleAgenda = {
            state: "offline",
            accountEmail: st.email,
            calendarId: "primary",
            calendarName: "principal",
            stale: false,
            events: [],
            message: "Sem conexão com o Google Agenda.",
          };
          googleEvents = [];
        }
      } else {
        googleAgenda = null;
        googleEvents = [];
      }
      renderGooglePanel();
      if (editingId) renderInspector();
    } catch {
      // Sem backend Google no ambiente de teste isolado ou falha transitória.
    }
  }

  function updateCaptureButtons() {
    proposeBtn.disabled =
      busy || recording || (captureInput.value ?? "").trim().length === 0;
    micBtn.textContent = recording ? "Concluir voz" : "Ditar";
    micBtn.classList.toggle("primary", recording);
    micBtn.disabled = busy;
    captureInput.disabled = busy || recording;
    if (syncNowBtn) syncNowBtn.disabled = syncing || busy;
    if (statusError) errorBanner.show(statusError);
    else errorBanner.clear();
  }

  function renderSyncBar() {
    clear(syncBar);
    syncNowBtn = null;
    const sync = snap.sync;
    const state: TaskSyncState = sync?.state ?? "local_only";
    const isSynced = state === "synced";
    const pillClass =
      state === "synced"
        ? "tasks-sync-pill synced"
        : state === "error" || state === "revoked"
          ? "tasks-sync-pill warn"
          : state === "waiting_phone" || state === "saved_on_pc"
            ? "tasks-sync-pill pending"
            : "tasks-sync-pill local";

    let detailText = " · celular não pareado";
    if (state === "synced") {
      const formattedAt = formatSyncTimestamp(sync?.last_synced_at);
      detailText = formattedAt ? ` · última confirmação ${formattedAt}` : "";
    } else if (state === "saved_on_pc") {
      const n = sync?.pending_outbox ?? 0;
      detailText = ` · ${n} ${n === 1 ? "alteração pendente" : "alterações pendentes"} para enviar`;
    } else if (state === "waiting_phone") {
      detailText = " · aguardando o celular abrir a caixa";
    } else if (state === "revoked") {
      detailText = " · pareamento revogado (pareie novamente em Configurações)";
    } else if (state === "error") {
      const safeErr = safeSyncError(sync?.last_error);
      detailText = safeErr
        ? ` · falha na última sincronização (${safeErr})`
        : " · falha na última sincronização";
    }

    if (sync?.paired) {
      syncNowBtn = button(
        syncing ? "Sincronizando…" : "Sincronizar agora",
        () => void handleSyncNow(),
        "",
        true,
      );
      syncNowBtn.classList.add("tasks-sync-now-btn");
      syncNowBtn.setAttribute("data-testid", "tasks-sync-now");
      syncNowBtn.disabled = syncing || busy;
    }

    syncBar.append(
      h(
        "div",
        { class: "tasks-sync-row" },
        h(
          "div",
          { class: "tasks-sync-status" },
          h("span", {
            class: pillClass,
            text: isSynced ? "Sincronizado" : "Salvo neste PC",
          }),
          detailText
            ? h("span", { class: "tasks-sync-detail", text: detailText })
            : null,
        ),
        syncNowBtn,
      ),
    );

    const notices: string[] = [];
    if (sync && sync.quarantined_count > 0) {
      notices.push(
        sync.quarantined_count === 1
          ? "1 atualização em quarentena (versão mais nova)"
          : `${sync.quarantined_count} atualizações em quarentena (versão mais nova)`,
      );
    }
    if (sync && sync.poison_count > 0) {
      notices.push(
        sync.poison_count === 1
          ? "1 mensagem inválida ignorada"
          : `${sync.poison_count} mensagens inválidas ignoradas`,
      );
    }
    if (sync?.paired && snap.shortcuts_sync?.blocked) {
      notices.push(
        snap.shortcuts_sync.warning ||
          "Para sincronizar os atalhos do Todo, configure exatamente 3 horários distintos (00:00–23:59).",
      );
    }
    if (notices.length > 0) {
      syncBar.append(
        statusBanner({
          class: "tasks-sync-notice",
          text: notices.join(" · "),
          dedupeKey: "tasks:sync-notice",
        }),
      );
    }
  }

  function renderBanners() {
    renderSyncBar();
    const notes: string[] = [];
    if (snap.quarantined_file) {
      notes.push(
        `Arquivo todo.json corrompido movido para quarentena: ${snap.quarantined_file}.`,
      );
    }
    if (!snap.windows_notifications_available) {
      notes.push(
        "Notificações nativas do Windows indisponíveis nesta sessão — lembretes abrem direto na Ilha.",
      );
    }
    if (notes.length > 0) pageStatusBanner.show(notes.join(" "));
    else pageStatusBanner.clear();
  }

  function renderUndo() {
    clear(undoSlot);
    clear(captureConfirmSlot);
    if (!undoAction) {
      resetBannerDedupe("tasks-undo", "polite");
      return;
    }
    const current = undoAction;
    if (current.kind === "create") {
      const highlightText = current.dueSummary
        ? `${current.title} · ${current.dueSummary}`
        : current.title;
      captureConfirmSlot.append(
        statusBanner(
          { class: "tasks-capture-confirm-strip", dedupeKey: "tasks-undo" },
          h(
            "div",
            { class: "tasks-capture-confirm-copy" },
            h("span", {
              class: "tasks-undo-dot",
              "aria-hidden": "true",
            }),
            h(
              "span",
              { class: "tasks-undo-text" },
              "Tarefa criada: ",
              h("span", {
                class: "tasks-capture-confirm-highlight",
                text: highlightText,
              }),
            ),
          ),
          h(
            "div",
            { class: "tasks-capture-confirm-actions" },
            button("Editar", () => openTaskInspector(current.taskId), "", true),
            h("span", {
              class: "tasks-capture-confirm-sep",
              "aria-hidden": "true",
              text: "•",
            }),
            button("Desfazer (Ctrl+Z)", () => void executeUndo(), "", true),
          ),
        ),
      );
      return;
    }
    undoSlot.append(
      statusBanner(
        { class: "tasks-undo-bar", dedupeKey: "tasks-undo" },
        h(
          "div",
          { class: "tasks-undo-copy" },
          h("span", {
            class: "tasks-undo-dot",
            "aria-hidden": "true",
          }),
          h("span", {
            class: "tasks-undo-text",
            text: undoMessage(current),
          }),
        ),
        h(
          "div",
          { class: "tasks-undo-actions" },
          h("kbd", { class: "tasks-undo-kbd", text: "Ctrl+Z" }),
          button("Desfazer", () => void executeUndo(), "primary", true),
          button(
            "Fechar",
            () => {
              undoAction = null;
              renderUndo();
            },
            "",
            true,
          ),
        ),
      ),
    );
  }

  function renderBulkBar() {
    clear(bulkSlot);
    const selectedItems = snap.items.filter(
      (it) => !it.deleted_at && selectedIds.has(it.id),
    );
    if (selectedItems.length === 0) {
      setElementHidden(bulkSlot, true);
      listSlot.classList.remove("has-selection");
      return;
    }
    setElementHidden(bulkSlot, false);
    listSlot.classList.add("has-selection");
    const count = selectedItems.length;
    const countLabel = count === 1 ? "1 selecionada" : `${count} selecionadas`;

    bulkSlot.append(
      h(
        "div",
        {
          class: "tasks-bulk-bar",
          role: "region",
          "aria-label": "Ações em lote",
        },
        h(
          "div",
          { class: "tasks-bulk-left" },
          h("span", { class: "tasks-bulk-count", text: countLabel }),
          h("span", { class: "tasks-bulk-divider", "aria-hidden": "true" }),
          h(
            "div",
            { class: "tasks-bulk-actions" },
            button(
              "Hoje",
              () =>
                void handleBulkReschedule(
                  selectedItems,
                  todayIsoLocal(),
                  "hoje",
                  true,
                ),
              "",
              true,
            ),
            button(
              "Amanhã",
              () =>
                void handleBulkReschedule(
                  selectedItems,
                  dateForShortcut("tomorrow"),
                  "amanhã",
                  true,
                ),
              "",
              true,
            ),
            button(
              "Próx. segunda",
              () =>
                void handleBulkReschedule(
                  selectedItems,
                  dateForShortcut("nextMonday"),
                  "próxima segunda",
                  true,
                ),
              "",
              true,
            ),
            button(
              "Excluir",
              () => void handleBulkDeleteSelected(selectedItems),
              "danger",
              true,
            ),
          ),
        ),
        h("button", {
          type: "button",
          class: "tasks-bulk-deselect",
          text: "Desmarcar",
          title: "Desmarcar seleção (Esc)",
          onclick: () => clearSelection(),
        }),
      ),
    );
  }

  function syncRowSelectionClasses() {
    renderBulkBar();
    const rows = listSlot.querySelectorAll?.(".tasks-item") ?? [];
    for (const el of Array.from(rows) as HTMLElement[]) {
      const id = el.getAttribute("data-task-id") ?? "";
      const isSelected = selectedIds.has(id);
      el.classList.toggle("selected", isSelected);
      const cb = el.querySelector?.(
        ".tasks-select-checkbox",
      ) as HTMLInputElement | null;
      if (cb) cb.checked = isSelected;
    }
  }

  function clearSelection() {
    selectedIds.clear();
    selectionAnchorId = null;
    syncRowSelectionClasses();
  }

  function toggleTaskSelection(id: string, shiftKey = false) {
    if (shiftKey && selectionAnchorId) {
      const fromIdx = visibleOrder.findIndex(
        (it) => it.id === selectionAnchorId,
      );
      const toIdx = visibleOrder.findIndex((it) => it.id === id);
      if (fromIdx >= 0 && toIdx >= 0) {
        const start = Math.min(fromIdx, toIdx);
        const end = Math.max(fromIdx, toIdx);
        for (let i = start; i <= end; i++) {
          selectedIds.add(visibleOrder[i].id);
        }
        syncRowSelectionClasses();
        return;
      }
    }
    if (selectedIds.has(id)) {
      selectedIds.delete(id);
    } else {
      selectedIds.add(id);
    }
    selectionAnchorId = id;
    syncRowSelectionClasses();
  }

  function setActiveTask(
    id: string | null,
    opts: { focus?: boolean; scroll?: boolean } = {},
  ) {
    activeTaskId = id;
    const rovingId =
      id && visibleOrder.some((it) => it.id === id)
        ? id
        : (visibleOrder[0]?.id ?? null);
    const rows = listSlot.querySelectorAll?.(".tasks-item") ?? [];
    let activeRow: HTMLElement | null = null;
    for (const el of Array.from(rows) as HTMLElement[]) {
      const rowId = el.getAttribute("data-task-id") ?? "";
      const isRoving = rowId === rovingId;
      const isActive = id !== null && rowId === id;
      el.setAttribute("tabindex", isRoving ? "0" : "-1");
      el.classList.toggle("kb-active", isActive);
      if (isActive) activeRow = el;
    }
    if (activeRow) {
      if (opts.focus && typeof activeRow.focus === "function") {
        activeRow.focus();
      }
      if (opts.scroll && typeof activeRow.scrollIntoView === "function") {
        activeRow.scrollIntoView({ block: "nearest" });
      }
    }
  }

  function moveActiveRow(delta: 1 | -1, extendSelection = false) {
    if (visibleOrder.length === 0) return;
    const curIdx = activeTaskId
      ? visibleOrder.findIndex((it) => it.id === activeTaskId)
      : -1;
    const nextIdx =
      curIdx === -1
        ? delta > 0
          ? 0
          : visibleOrder.length - 1
        : Math.max(0, Math.min(visibleOrder.length - 1, curIdx + delta));
    if (extendSelection) {
      const anchorIdx = curIdx >= 0 ? curIdx : nextIdx;
      selectedIds.add(visibleOrder[anchorIdx].id);
      selectedIds.add(visibleOrder[nextIdx].id);
      if (!selectionAnchorId) {
        selectionAnchorId = visibleOrder[anchorIdx].id;
      }
      syncRowSelectionClasses();
    }
    setActiveTask(visibleOrder[nextIdx].id, { focus: true, scroll: true });
  }

  function getActiveTask(): TodoItem | null {
    if (visibleOrder.length === 0) return null;
    if (activeTaskId) {
      const found = visibleOrder.find((it) => it.id === activeTaskId);
      if (found) return found;
    }
    return visibleOrder[0] ?? null;
  }

  async function saveTimePreset(
    minutes: number,
  ): Promise<TodoShortcutSettings> {
    const base = snap.shortcuts ?? { ...DEFAULT_SHORTCUT_SETTINGS };
    const existing = base.time_shortcuts_minutes ?? [];
    if (existing.includes(minutes)) return base;
    const nextList = [...existing, minutes].sort((a, b) => a - b);
    const saved = await TasksBridge.saveShortcutSettings({
      ...base,
      time_shortcuts_minutes: nextList,
    });
    snap = { ...snap, shortcuts: saved };
    void reload();
    return saved;
  }

  async function removeTimePreset(
    minutes: number,
  ): Promise<TodoShortcutSettings> {
    const base = snap.shortcuts ?? { ...DEFAULT_SHORTCUT_SETTINGS };
    const nextList = (base.time_shortcuts_minutes ?? []).filter(
      (m) => m !== minutes,
    );
    const saved = await TasksBridge.saveShortcutSettings({
      ...base,
      time_shortcuts_minutes: nextList,
    });
    snap = { ...snap, shortcuts: saved };
    void reload();
    return saved;
  }

  function pruneStaleEditDrafts(items: TodoItem[]) {
    const activeIds = new Set(
      items.filter((it) => !it.deleted_at).map((it) => it.id),
    );
    hubDrafts.prune(TASKS_EDIT_DRAFT_PREFIX, activeIds);
  }

  function captureDraftValue(): string | null {
    const value = captureInput.value || pendingCaptureText;
    return value.trim() ? value : null;
  }

  function flushActiveEditDraft() {
    if (!editingId) return;
    const key = `${TASKS_EDIT_DRAFT_PREFIX}${editingId}`;
    const item = snap.items.find((it) => it.id === editingId && !it.deleted_at);
    if (!item || !activeDraft) {
      hubDrafts.flush(key);
      return;
    }
    if (isScheduleDirty(activeDraft, baselineForItem(item))) {
      hubDrafts.save(key, activeDraft);
    } else {
      hubDrafts.clear(key);
    }
  }

  function closeInspector(restoreFocus = false) {
    const returnKey = restoreFocus ? lastInvokerKey : null;
    const hadProposal = draftProposal !== null;
    flushActiveEditDraft();
    draftProposal = null;
    editingId = null;
    draftTargetKey = null;
    activeDraft = null;
    activeFieldsHandle?.closePopover(false);
    activeFieldsHandle = null;
    activeSubmit = null;
    lastInvokerKey = null;
    restoredEditId = null;
    if (hadProposal && pendingCaptureText) {
      captureInput.value = pendingCaptureText;
      pendingCaptureText = "";
      updateCaptureButtons();
    }
    inspectorModalHost.deactivate({ restoreFocus: false });
    renderInspector();
    renderList();
    if (returnKey?.kind === "capture" || (hadProposal && restoreFocus)) {
      captureInput.focus();
    } else if (returnKey?.kind === "edit") {
      const row = Array.from(
        (listSlot.querySelectorAll?.(".tasks-item") ??
          []) as Iterable<HTMLElement>,
      ).find((el) => el.getAttribute("data-task-id") === returnKey.taskId);
      const btn =
        (row?.querySelector?.(".tasks-edit-btn") as HTMLElement | null) ??
        row ??
        null;
      btn?.focus();
    }
  }

  function buildProposalInspector(
    proposal: TodoProposal,
    key: string,
  ): HTMLElement[] {
    let saving = false;
    const ambHints: string[] = [];
    if (proposal.date_state === "ambiguous") {
      ambHints.push(
        proposal.date_phrase
          ? `Data ambígua ("${proposal.date_phrase}") — confirme o dia`
          : "Data ambígua — escolha o dia",
      );
    }
    if (proposal.time_state === "ambiguous") {
      ambHints.push(
        proposal.time_phrase
          ? `Hora ambígua ("${proposal.time_phrase}") — escolha o horário`
          : "Hora ambígua — escolha o horário",
      );
    }

    const errBox = liveBannerSlot({
      class: "tasks-banner warn",
      politeness: "assertive",
      hideWhenEmpty: true,
    });

    const confirmBtn = button(
      "Confirmar tarefa",
      () => void submitProposal(),
      "primary",
    );
    const discardBtn = button("Descartar", () => closeInspector(true));

    function syncSubmitState(titleValue: string) {
      confirmBtn.disabled = saving || titleValue.trim().length === 0;
      confirmBtn.textContent = saving ? "Salvando…" : "Confirmar tarefa";
    }

    const initialValues: ScheduleFieldValues =
      draftTargetKey === key && activeDraft
        ? activeDraft
        : {
            title: proposal.title,
            dueDate:
              proposal.date_state === "explicit" ? proposal.due_date : null,
            dueTime:
              proposal.time_state === "explicit" ? proposal.due_time : null,
            priority: proposal.priority ?? "normal",
            alertMinutes: snap.shortcuts.default_alert_minutes,
            recurrenceFreq: "",
            tags: normalizeTags(proposal.tags),
          };
    draftTargetKey = key;
    activeDraft = { ...initialValues };

    const fields = createScheduleFields(initialValues, snap.shortcuts, {
      onSubmitShortcut: () => void submitProposal(),
      onCancelShortcut: () => closeInspector(true),
      onTitleChange: (val) => syncSubmitState(val),
      onChange: (vals) => {
        draftTargetKey = key;
        activeDraft = vals;
      },
      onSavePreset: saveTimePreset,
      onRemovePreset: removeTimePreset,
      getSuggestedTags: allKnownTags,
    });
    activeFieldsHandle = fields;
    activeSubmit = () => void submitProposal();

    async function submitProposal() {
      const vals = fields.getValues();
      if (!vals.title || saving) return;
      saving = true;
      errBox.clear();
      syncSubmitState(vals.title);
      try {
        const item = await TasksBridge.confirmProposal({
          text: vals.title,
          due_date: vals.dueDate,
          due_time: vals.dueTime,
          alert_minutes: vals.alertMinutes,
          priority: vals.priority,
          tags: vals.tags,
          recurrence: buildRecurrence(vals.recurrenceFreq, vals.dueDate),
        });
        Sound.play("approve");
        draftProposal = null;
        draftTargetKey = null;
        activeDraft = null;
        activeFieldsHandle = null;
        activeSubmit = null;
        lastInvokerKey = null;
        pendingCaptureText = "";
        captureInput.value = "";
        hubDrafts.clear(TASKS_CAPTURE_DRAFT_KEY);
        updateCaptureButtons();
        focusTaskId = item.id;
        await reload();
      } catch (err) {
        errBox.show(
          userErrorText(err, "Não foi possível salvar a tarefa.", {
            context: "hub.tasks.create",
          }),
          { force: true },
        );
        Sound.play("error");
      } finally {
        saving = false;
        syncSubmitState(fields.titleInput.value);
      }
    }

    syncSubmitState(initialValues.title);

    const closeBtn = h(
      "button",
      {
        type: "button",
        class: "hub-icon",
        title: "Descartar proposta",
        "aria-label": "Descartar proposta",
        onclick: () => closeInspector(true),
      },
      icon("x"),
    );

    const body = scrollableRegion(
      h(
        "div",
        { class: "tasks-inspector-body" },
        ambHints.length > 0
          ? h("div", {
              class: "tasks-inspector-alert",
              text: ambHints.join(" · "),
            })
          : h("div", {
              class: "tasks-privacy-caption",
              text: "Revise dia, horário e prioridade antes de gravar.",
            }),
        fields.el,
        errBox.el,
      ),
      "Detalhes da proposta",
    );

    return [
      h(
        "div",
        { class: "tasks-inspector-head" },
        h("h2", { text: "Confirmar proposta" }),
        closeBtn,
      ),
      body,
      h("div", { class: "tasks-inspector-actions" }, discardBtn, confirmBtn),
    ];
  }

  function buildEditInspector(item: TodoItem, key: string): HTMLElement[] {
    let saving = false;
    const errBox = liveBannerSlot({
      class: "tasks-banner warn",
      politeness: "assertive",
      hideWhenEmpty: true,
    });

    const saveBtn = button(
      "Salvar alterações",
      () => void submitEdit(),
      "primary",
    );
    const cancelBtn = button("Cancelar", () => closeInspector(true));
    const deleteBtn = button(
      "Excluir",
      () => void handleDelete(item.id),
      "danger",
    );
    deleteBtn.classList.add("tasks-inspector-delete");
    const previewBtn = item.due_date
      ? button(
          "Testar lembrete",
          () => void runMutation(() => TasksBridge.previewReminder(item.id)),
          "",
          true,
        )
      : null;

    function syncSaveState(titleValue: string) {
      saveBtn.disabled = saving || titleValue.trim().length === 0;
      saveBtn.textContent = saving ? "Salvando…" : "Salvar alterações";
    }

    const baseline = baselineForItem(item);
    const draftKey = `${TASKS_EDIT_DRAFT_PREFIX}${item.id}`;
    let initialValues: ScheduleFieldValues;
    if (draftTargetKey === key && activeDraft) {
      initialValues = activeDraft;
    } else {
      const savedDraft = hubDrafts.load<unknown>(draftKey);
      if (
        isValidScheduleDraft(savedDraft) &&
        isScheduleDirty(savedDraft, baseline)
      ) {
        initialValues = { ...savedDraft };
        restoredEditId = item.id;
      } else {
        initialValues = { ...baseline };
        if (restoredEditId === item.id) restoredEditId = null;
      }
    }
    draftTargetKey = key;
    activeDraft = { ...initialValues };

    const fields = createScheduleFields(initialValues, snap.shortcuts, {
      onSubmitShortcut: () => void submitEdit(),
      onCancelShortcut: () => closeInspector(true),
      onTitleChange: (val) => syncSaveState(val),
      onChange: (vals) => {
        draftTargetKey = key;
        activeDraft = vals;
        if (isScheduleDirty(vals, baseline)) {
          hubDrafts.schedule(draftKey, () =>
            activeDraft && isScheduleDirty(activeDraft, baseline)
              ? activeDraft
              : null,
          );
        } else {
          hubDrafts.clear(draftKey);
        }
      },
      onSavePreset: saveTimePreset,
      onRemovePreset: removeTimePreset,
      getSuggestedTags: allKnownTags,
    });
    activeFieldsHandle = fields;
    activeSubmit = () => void submitEdit();

    async function submitEdit() {
      const vals = fields.getValues();
      if (!vals.title || saving) return;
      saving = true;
      errBox.clear();
      syncSaveState(vals.title);
      try {
        await TasksBridge.update({
          id: item.id,
          text: vals.title,
          due_date: vals.dueDate,
          due_time: vals.dueTime,
          alert_minutes: vals.alertMinutes,
          priority: vals.priority,
          tags: vals.tags,
          recurrence: buildRecurrence(vals.recurrenceFreq, vals.dueDate),
          clear_snooze: true,
        });
        hubDrafts.clear(draftKey);
        restoredEditId = null;
        editingId = null;
        draftTargetKey = null;
        activeDraft = null;
        activeFieldsHandle = null;
        activeSubmit = null;
        lastInvokerKey = null;
        focusTaskId = item.id;
        await reload();
      } catch (err) {
        errBox.show(
          userErrorText(err, "Não foi possível atualizar a tarefa.", {
            context: "hub.tasks.edit",
          }),
          { force: true },
        );
      } finally {
        saving = false;
        syncSaveState(fields.titleInput.value);
      }
    }

    syncSaveState(initialValues.title);

    const subInput = h("input", {
      type: "text",
      class: "hub-input",
      placeholder: "Nova subtarefa…",
      "aria-label": "Nova subtarefa",
      spellcheck: "false",
    }) as HTMLInputElement;
    const addSubBtn = button(
      "+ Subtarefa",
      () => {
        const txt = subInput.value.trim();
        if (!txt) return;
        subInput.value = "";
        void runMutation(() => TasksBridge.addSubtask(item.id, txt));
      },
      "",
      true,
    );
    subInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        addSubBtn.click();
      }
    });

    const subtasksList =
      item.subtasks.length > 0
        ? h(
            "div",
            { class: "tasks-inspector-subtasks" },
            ...item.subtasks.map((sub) => {
              const subCb = h("input", {
                type: "checkbox",
                "aria-label": `Subtarefa ${sub.text}`,
                onchange: () =>
                  void runMutation(() =>
                    TasksBridge.toggleSubtask(item.id, sub.id),
                  ),
              }) as HTMLInputElement;
              subCb.checked = sub.done;
              const removeBtn = button(
                "×",
                () =>
                  void runMutation(() =>
                    TasksBridge.removeSubtask(item.id, sub.id),
                  ),
                "",
                true,
              );
              removeBtn.setAttribute(
                "aria-label",
                `Remover subtarefa ${sub.text}`,
              );
              return h(
                "div",
                { class: sub.done ? "tasks-subtask done" : "tasks-subtask" },
                h(
                  "label",
                  { class: "tasks-subtask-label" },
                  subCb,
                  h("span", { text: sub.text }),
                ),
                removeBtn,
              );
            }),
          )
        : null;

    const closeBtn = h(
      "button",
      {
        type: "button",
        class: "hub-icon",
        title: "Fechar editor",
        "aria-label": "Fechar editor",
        onclick: () => closeInspector(true),
      },
      icon("x"),
    );

    const calStatusMsg = liveBannerSlot({
      class: "tasks-privacy-caption",
      politeness: "polite",
      hideWhenEmpty: true,
    });
    const calConfirmHost = h("div", {
      class: "tasks-calendar-confirm-host",
      hidden: true,
    });
    setElementHidden(calConfirmHost, true);

    const openCalPreviewBtn = googleStatus?.connected
      ? button("Agendar no Google Calendar", () => {
          clear(calConfirmHost);
          errBox.clear();
          const live = fields.getValues();
          if (!live.dueDate) {
            errBox.show(
              "Defina uma data acima antes de enviar ao Google Calendar.",
              { force: true },
            );
            return;
          }
          const durationSelect = select(
            [15, 30, 60, 90].map((mins): [string, string] => [
              String(mins),
              `${mins} min`,
            ]),
            "30",
            () => {},
            { labelledByRow: true },
          );
          durationSelect.className = "hub-input tasks-cal-duration";

          const titlePreview = fields.titleInput.value.trim() || item.text;
          const timeLabel = live.dueTime ? `${live.dueTime}` : "Dia inteiro";
          const confirmBtn = button(
            "Confirmar evento no Calendar",
            () => {
              void (async () => {
                confirmBtn.disabled = true;
                cancelBtn.disabled = true;
                errBox.clear();
                try {
                  const ev = await GoogleBridge.createEventFromTask({
                    taskId: item.id,
                    confirmed: true,
                    overrideDate: live.dueDate,
                    overrideTime: live.dueTime || null,
                    durationMinutes: Number(durationSelect.value) || 30,
                  });
                  calConfirmHost.hidden = true;
                  clear(calConfirmHost);
                  calStatusMsg.show(
                    `Evento criado no Calendar: ${ev.summary}.`,
                    { force: true },
                  );
                  void refreshGoogleState();
                } catch (err) {
                  errBox.show(
                    userErrorText(
                      err,
                      "Não foi possível criar o evento no Google Calendar.",
                      { context: "hub.tasks.calendarEvent" },
                    ),
                    { force: true },
                  );
                  confirmBtn.disabled = false;
                  cancelBtn.disabled = false;
                }
              })();
            },
            "primary",
          );
          const cancelBtn = button("Cancelar", () => {
            calConfirmHost.hidden = true;
            clear(calConfirmHost);
          });

          calConfirmHost.append(
            h("div", {
              class: "tasks-calendar-preview",
              text: `${titlePreview} · ${live.dueDate} (${timeLabel})`,
            }),
          );
          if (live.dueTime) {
            calConfirmHost.append(
              fieldRow("Duração", durationSelect, {
                rowClass: "tasks-google-actions",
                labelClass: "tasks-field-label",
              }),
            );
          }
          calConfirmHost.append(
            h("div", {
              class: "tasks-privacy-caption",
              text: "Sem convidados · Criado somente com esta confirmação explícita.",
            }),
            h("div", { class: "tasks-google-actions" }, cancelBtn, confirmBtn),
          );
          setElementHidden(calConfirmHost, false);
        })
      : null;

    const calendarSection = googleStatus
      ? h(
          "div",
          { class: "tasks-inspector-section" },
          h("span", { class: "tasks-field-label", text: "Google Calendar" }),
          openCalPreviewBtn
            ? openCalPreviewBtn
            : h("span", {
                class: "tasks-privacy-caption",
                text: "Conecte sua conta Google em Ajustes → Integrações para enviar tarefas ao Calendar.",
              }),
          calConfirmHost,
          calStatusMsg.el,
        )
      : null;

    const recoveryStrip =
      restoredEditId === item.id
        ? createDraftRecoveryStrip(
            "Rascunho local restaurado",
            "Descartar alterações",
            () => {
              hubDrafts.clear(draftKey);
              restoredEditId = null;
              activeDraft = { ...baseline };
              draftTargetKey = key;
              renderInspector(true);
            },
          )
        : null;

    const body = scrollableRegion(
      h(
        "div",
        { class: "tasks-inspector-body" },
        recoveryStrip,
        fields.el,
        previewBtn
          ? h(
              "div",
              { class: "tasks-inspector-test-row" },
              h("span", {
                class: "tasks-privacy-caption",
                text: "Testar como o lembrete aparece na Ilha.",
              }),
              previewBtn,
            )
          : null,
        h(
          "div",
          { class: "tasks-inspector-section" },
          h("span", { class: "tasks-field-label", text: "Subtarefas" }),
          subtasksList,
          h("div", { class: "tasks-subtask-add" }, subInput, addSubBtn),
        ),
        calendarSection,
        errBox.el,
      ),
      "Detalhes da tarefa",
    );

    return [
      h(
        "div",
        { class: "tasks-inspector-head" },
        h("h2", { text: "Editar tarefa" }),
        closeBtn,
      ),
      body,
      h(
        "div",
        { class: "tasks-inspector-actions" },
        deleteBtn,
        cancelBtn,
        saveBtn,
      ),
    ];
  }

  function renderInspector(focusField = false) {
    clear(inspectorSlot);
    activeFieldsHandle = null;
    activeSubmit = null;
    const editingItem =
      !draftProposal && editingId
        ? (snap.items.find((it) => it.id === editingId && !it.deleted_at) ??
          null)
        : null;
    if (editingId && !editingItem && !draftProposal) {
      editingId = null;
    }

    const open = Boolean(draftProposal || editingItem);
    workspaceEl.classList.toggle("has-inspector", open);
    setElementHidden(inspectorSlot, !open);
    if (!open) {
      draftTargetKey = null;
      activeDraft = null;
      inspectorModalHost.deactivate({ restoreFocus: false });
      return;
    }

    const children = draftProposal
      ? buildProposalInspector(draftProposal, `proposal:${draftProposal.id}`)
      : editingItem
        ? buildEditInspector(editingItem, `edit:${editingItem.id}`)
        : [];
    inspectorSlot.append(...children);

    syncInspectorModal(focusField);
  }

  function openTaskInspector(taskId: string) {
    flushActiveEditDraft();
    if (draftProposal && pendingCaptureText && !captureInput.value) {
      captureInput.value = pendingCaptureText;
      pendingCaptureText = "";
      updateCaptureButtons();
    }
    draftProposal = null;
    restoredEditId = null;
    editingId = taskId;
    lastInvokerKey = { kind: "edit", taskId };
    renderInspector(true);
    renderList();
  }

  function renderTaskCard(
    item: TodoItem,
    isRovingTabTarget: boolean,
  ): HTMLElement {
    const isEditing = !draftProposal && editingId === item.id;
    const isSelected = selectedIds.has(item.id);
    const isKbActive = activeTaskId === item.id;

    const selectCheck = h("input", {
      type: "checkbox",
      class: "tasks-select-checkbox hit-target",
      "aria-label": `Selecionar ${item.text}`,
      title: "Selecionar tarefa (x ou Shift+Clique)",
      onclick: (e: Event) => {
        e.stopPropagation();
        activeTaskId = item.id;
        toggleTaskSelection(item.id, Boolean((e as MouseEvent).shiftKey));
      },
    }) as HTMLInputElement;
    selectCheck.checked = isSelected;

    const check = h("input", {
      type: "checkbox",
      class: "tasks-checkbox",
      "aria-label": `Concluir ${item.text}`,
      onchange: () => void handleToggleDone(item),
    }) as HTMLInputElement;
    check.checked = item.done;

    const dueText = item.due_date ? formatDueLabel(item) : "";
    const recText = recurrenceLabel(item.recurrence);
    const showPriority = item.priority === "urgent" || item.priority === "high";
    const prioBadge = showPriority
      ? h("span", {
          class: `tasks-prio ${item.priority}`,
          text: PRIORITY_LABELS[item.priority],
        })
      : null;

    // Quiet Row Rule + L6.3: só sinaliza na linha itens efetivamente pendentes de envio/sincronia.
    const showPendingSync = Boolean(
      snap.sync?.paired &&
        (snap.sync.unsynced_item_ids ?? []).includes(item.id),
    );
    const syncPill = showPendingSync
      ? h("span", {
          class: "tasks-chip-pill tasks-item-sync local",
          text: "Salvo neste PC",
        })
      : null;

    const subCount = item.subtasks.length;
    const subDone = item.subtasks.filter((s) => s.done).length;
    const subSummary = subCount > 0 ? `${subDone}/${subCount} subtarefas` : "";

    const tagPills = normalizeTags(item.tags).map((tag) =>
      h("span", {
        class: "tasks-chip-pill tasks-tag-chip",
        text: `#${tag}`,
      }),
    );

    const metaParts: (HTMLElement | null)[] = [
      dueText ? h("span", { text: dueText }) : null,
      subSummary ? h("span", { text: subSummary }) : null,
      ...tagPills,
      recText ? h("span", { class: "tasks-chip-pill", text: recText }) : null,
      item.snoozed_until
        ? h("span", { class: "tasks-chip-pill snoozed", text: "Adiada" })
        : null,
      prioBadge,
      syncPill,
    ].filter(Boolean);

    const meta =
      metaParts.length > 0
        ? h("div", { class: "tasks-item-meta" }, ...metaParts)
        : null;

    const editBtn = button(
      isEditing ? "Fechar" : "Editar",
      () => {
        draftProposal = null;
        if (isEditing) {
          closeInspector(true);
          return;
        }
        openTaskInspector(item.id);
      },
      "",
      true,
    );
    editBtn.classList.add("tasks-edit-btn");

    const actionsRow = h(
      "div",
      { class: "tasks-item-actions" },
      !item.done && item.due_date
        ? button("+10m", () => void handleSnooze(item), "", true)
        : null,
      editBtn,
      button("Excluir", () => void handleDelete(item.id), "danger", true),
    );

    const subtaskRows = h("div", { class: "tasks-subtasks" });
    for (const sub of item.subtasks) {
      const subCb = h("input", {
        type: "checkbox",
        "aria-label": `Subtarefa ${sub.text}`,
        onchange: () =>
          void runMutation(() => TasksBridge.toggleSubtask(item.id, sub.id)),
      }) as HTMLInputElement;
      subCb.checked = sub.done;
      const removeSubBtn = button(
        "×",
        () =>
          void runMutation(() => TasksBridge.removeSubtask(item.id, sub.id)),
        "",
        true,
      );
      removeSubBtn.setAttribute("aria-label", `Remover subtarefa ${sub.text}`);
      subtaskRows.append(
        h(
          "div",
          { class: sub.done ? "tasks-subtask done" : "tasks-subtask" },
          h(
            "label",
            { class: "tasks-subtask-label" },
            subCb,
            h("span", { text: sub.text }),
          ),
          removeSubBtn,
        ),
      );
    }

    const conflicts = (snap.sync?.conflicts ?? []).filter(
      (c) =>
        c.entity_id === item.id &&
        (!c.conflict_state || c.conflict_state === "pending_review"),
    );
    const conflictNodes = conflicts.map((c) => {
      let resolving = false;
      const resolve = (choice: "local" | "remote") => {
        if (resolving) return;
        resolving = true;
        keepLocalBtn.disabled = true;
        useRemoteBtn.disabled = true;
        void runMutation(
          () => TasksBridge.resolveConflict(c.id, choice),
          true,
        ).finally(() => {
          resolving = false;
          keepLocalBtn.disabled = false;
          useRemoteBtn.disabled = false;
        });
      };
      const keepLocalBtn = button(
        "Manter texto deste PC",
        () => resolve("local"),
        "",
        true,
      );
      const useRemoteBtn = button(
        "Usar texto do celular",
        () => resolve("remote"),
        "primary",
        true,
      );
      return h(
        "div",
        { class: "tasks-conflict-card", "data-conflict-id": c.id },
        h("div", {
          class: "tasks-conflict-title",
          text: `Conflito de edição (${c.field === "text" ? "Título" : "Subtarefa"})`,
        }),
        h(
          "div",
          { class: "tasks-conflict-options" },
          h("div", {
            class: "tasks-conflict-line",
            text: `Neste PC: ${c.local_text}`,
          }),
          h("div", {
            class: "tasks-conflict-line",
            text: `No celular: ${c.remote_text}`,
          }),
        ),
        h(
          "div",
          { class: "tasks-conflict-actions" },
          keepLocalBtn,
          useRemoteBtn,
        ),
      );
    });

    const row = h(
      "div",
      {
        class: [
          "tasks-item",
          item.done ? "done" : "",
          isEditing ? "editing" : "",
          focusTaskId === item.id ? "focused" : "",
          isKbActive ? "kb-active" : "",
          isSelected ? "selected" : "",
        ]
          .filter(Boolean)
          .join(" "),
        "data-task-id": item.id,
        tabindex: isRovingTabTarget ? "0" : "-1",
        onfocus: () => {
          if (activeTaskId !== item.id) {
            setActiveTask(item.id, { focus: false, scroll: false });
          }
        },
        onclick: (e: Event) => {
          if (isInteractiveRowTarget(e.target, row)) return;
          activeTaskId = item.id;
          openTaskInspector(item.id);
        },
      },
      h(
        "div",
        { class: "tasks-item-top" },
        selectCheck,
        check,
        h(
          "div",
          { class: "tasks-item-main" },
          h("div", { class: "tasks-item-title", text: item.text }),
          meta,
        ),
        actionsRow,
      ),
      item.subtasks.length > 0 ? subtaskRows : null,
      ...conflictNodes,
    );
    return row;
  }

  function applyTagFilter(items: TodoItem[]): TodoItem[] {
    if (untaggedOnly) {
      return items.filter((item) => normalizeTags(item.tags).length === 0);
    }
    if (tagFilter.length === 0) return items;
    return items.filter((item) => {
      const itemTags = normalizeTags(item.tags);
      return tagFilter.every((t) => itemTags.includes(t));
    });
  }

  function renderList() {
    clear(listSlot);
    const filtered = applyTagFilter(searchTodos(snap.items, query));
    const grouped = groupTasks(filtered);

    const sections: { key: TodoBucket; title: string; items: TodoItem[] }[] = [
      { key: "overdue", title: "Atrasadas", items: grouped.overdue },
      { key: "today", title: "Hoje", items: grouped.today },
      { key: "upcoming", title: "Próximas", items: grouped.upcoming },
      { key: "unscheduled", title: "Sem data", items: grouped.unscheduled },
      { key: "done", title: "Concluídas", items: grouped.done },
    ];

    const visibleSections = sections.filter((s) =>
      filter === "all" ? s.items.length > 0 : s.key === filter,
    );
    const doneCollapsed = (items: TodoItem[]) =>
      filter === "all" &&
      !query.trim() &&
      !showDone &&
      !(focusTaskId && items.some((i) => i.id === focusTaskId));
    visibleOrder = visibleSections.flatMap((s) =>
      s.key === "done" && doneCollapsed(s.items) ? [] : s.items,
    );
    if (activeTaskId && !visibleOrder.some((it) => it.id === activeTaskId)) {
      activeTaskId = visibleOrder[0]?.id ?? null;
    }
    const rovingId = activeTaskId ?? visibleOrder[0]?.id ?? null;

    if (
      visibleSections.length === 0 ||
      visibleSections.every((s) => s.items.length === 0)
    ) {
      const trimmed = query.trim();
      if (trimmed) {
        const actions: HTMLElement[] = [
          button(
            "Limpar busca",
            () => {
              searchInput.value = "";
              query = "";
              renderList();
            },
            "primary",
            true,
          ),
        ];
        if (filter !== "all") {
          actions.push(
            button(
              "Ver todas as tarefas",
              () => {
                filter = "all";
                renderFilters();
                renderList();
              },
              "",
              true,
            ),
          );
        }
        listSlot.append(
          emptyState(
            "Nenhuma tarefa encontrada",
            `Nenhuma tarefa corresponde à busca “${trimmed}”.`,
            actions,
          ),
        );
      } else if (filter !== "all") {
        const bucketCopy: Record<
          TodoBucket,
          { title: string; detail: string }
        > = {
          overdue: {
            title: "Nenhuma tarefa atrasada",
            detail: "Você está em dia. Nenhuma tarefa passou do prazo.",
          },
          today: {
            title: "Nenhuma tarefa para hoje",
            detail: "Seu dia está livre ou tudo de hoje já foi concluído.",
          },
          upcoming: {
            title: "Nenhuma tarefa próxima",
            detail: "Não há tarefas agendadas para os próximos dias.",
          },
          unscheduled: {
            title: "Nenhuma tarefa sem data",
            detail: "Todas as suas tarefas já têm prazo definido.",
          },
          done: {
            title: "Nenhuma tarefa concluída",
            detail:
              "As tarefas que você marcar como concluídas aparecerão aqui.",
          },
        };
        const copy = bucketCopy[filter];
        listSlot.append(
          emptyState(copy.title, copy.detail, [
            button(
              "Ver todas as tarefas",
              () => {
                filter = "all";
                renderFilters();
                renderList();
              },
              "primary",
              true,
            ),
            button(
              "Nova tarefa",
              () => {
                captureInput.focus?.();
              },
              "",
              true,
            ),
          ]),
        );
      } else if (initialLoadError && !hasLoaded) {
        listSlot.append(
          errorState(
            "Não foi possível carregar as tarefas",
            initialLoadError,
            () => {
              void reload();
            },
          ),
        );
      } else {
        listSlot.append(
          emptyState(
            "Nenhuma tarefa por aqui ainda",
            "Digite acima ou pressione Ctrl+Alt+K para capturar uma tarefa rapidamente.",
            [
              button(
                "Criar primeira tarefa",
                () => {
                  captureInput.focus?.();
                },
                "primary",
                true,
              ),
            ],
          ),
        );
      }
      return;
    }

    if (
      filter === "all" &&
      !query.trim() &&
      visibleSections.every(
        (sec) => sec.key === "done" || sec.items.length === 0,
      )
    ) {
      listSlot.append(
        h("p", {
          class: "hub-note",
          text: "Tudo em dia: nenhuma tarefa em aberto.",
        }),
      );
    }

    for (const sec of visibleSections) {
      if (sec.items.length === 0) continue;
      const collapsed = sec.key === "done" && doneCollapsed(sec.items);
      let secActions: HTMLElement | null = null;
      if (sec.key === "overdue") {
        secActions = h(
          "div",
          { class: "tasks-section-actions" },
          h("button", {
            type: "button",
            class: "tasks-sec-action",
            text: "Reagendar para hoje",
            onclick: () =>
              void handleBulkReschedule(sec.items, todayIsoLocal(), "hoje"),
          }),
          h("button", {
            type: "button",
            class: "tasks-sec-action",
            text: "Reagendar para amanhã",
            onclick: () =>
              void handleBulkReschedule(
                sec.items,
                dateForShortcut("tomorrow"),
                "amanhã",
              ),
          }),
        );
      } else if (sec.key === "done") {
        const toggle =
          filter === "all" && !query.trim()
            ? h("button", {
                type: "button",
                class: "tasks-sec-action",
                text: collapsed ? "Mostrar" : "Ocultar",
                "aria-expanded": collapsed ? "false" : "true",
                onclick: () => {
                  showDone = collapsed;
                  renderList();
                },
              })
            : null;
        secActions = h(
          "div",
          { class: "tasks-section-actions" },
          toggle,
          collapsed
            ? null
            : h("button", {
                type: "button",
                class: "tasks-sec-action",
                text: "Limpar concluídas",
                onclick: () => void handleBulkClearDone(sec.items),
              }),
        );
      }
      listSlot.append(
        h(
          "section",
          { class: "tasks-section" },
          h(
            "div",
            { class: "tasks-section-head" },
            h("h2", {
              class: `hub-label tasks-sec-title ${sec.key}`,
              text: `${sec.title} (${sec.items.length})`,
            }),
            secActions,
          ),
          collapsed
            ? null
            : h(
                "div",
                { class: "hub-card tasks-group-card" },
                ...sec.items.map((it) =>
                  renderTaskCard(it, it.id === rovingId),
                ),
              ),
        ),
      );
    }

    if (focusTaskId) {
      const target = listSlot.querySelector(`[data-task-id="${focusTaskId}"]`);
      scrollIntoViewRespectingMotion(target, { block: "nearest" });
    }
  }

  function renderFilters() {
    clear(filterSlot);
    clear(tagSlot);
    filterSlot.append(
      segmented<FilterKind>(
        [
          ["all", "Todas"],
          ["today", "Hoje"],
          ["upcoming", "Próximas"],
          ["overdue", "Atrasadas"],
          ["unscheduled", "Sem data"],
          ["done", "Concluídas"],
        ],
        filter,
        (next) => {
          filter = next;
          persistState();
          renderList();
        },
      ),
    );

    const tagCounts = collectTagCounts(snap.items);
    const hasTagFilter = tagFilter.length > 0 || untaggedOnly;
    if (tagCounts.length > 0 || hasTagFilter) {
      const bar = h("div", {
        class: "tasks-tag-bar",
        role: "group",
        "aria-label": "Filtrar por tag",
      });
      for (const { tag, count } of tagCounts) {
        const active = tagFilter.includes(tag);
        bar.append(
          h(
            "button",
            {
              type: "button",
              class: active ? "tasks-tag-filter on" : "tasks-tag-filter",
              "aria-pressed": String(active),
              onclick: () => {
                untaggedOnly = false;
                tagFilter = active
                  ? tagFilter.filter((t) => t !== tag)
                  : [...tagFilter, tag];
                persistState();
                renderFilters();
                renderList();
              },
            },
            h("span", { text: `#${tag}` }),
            h("span", { class: "tasks-tag-count", text: String(count) }),
          ),
        );
      }
      bar.append(
        h("button", {
          type: "button",
          class: untaggedOnly ? "tasks-tag-filter on" : "tasks-tag-filter",
          "aria-pressed": String(untaggedOnly),
          text: "Sem tag",
          onclick: () => {
            untaggedOnly = !untaggedOnly;
            if (untaggedOnly) tagFilter = [];
            persistState();
            renderFilters();
            renderList();
          },
        }),
      );
      if (hasTagFilter) {
        bar.append(
          h("button", {
            type: "button",
            class: "tasks-tag-clear",
            text: "Limpar",
            onclick: () => {
              tagFilter = [];
              untaggedOnly = false;
              persistState();
              renderFilters();
              renderList();
            },
          }),
        );
      }
      tagSlot.append(bar);
    }
  }

  function applySnapshot(fresh: TasksSnapshot | null | undefined) {
    if (fresh && Array.isArray(fresh.items)) {
      snap = completeSnapshot(fresh);
      recording = Boolean(fresh.recording);
    }
    const liveIds = new Set(
      snap.items.filter((it) => !it.deleted_at).map((it) => it.id),
    );
    for (const id of Array.from(selectedIds)) {
      if (!liveIds.has(id)) selectedIds.delete(id);
    }
    if (selectionAnchorId && !liveIds.has(selectionAnchorId)) {
      selectionAnchorId = null;
    }
    pruneStaleEditDrafts(snap.items);
    renderBanners();
    updateCaptureButtons();
    renderInspector();
    renderFilters();
    renderUndo();
    renderBulkBar();
    renderList();
    void _ctx?.refreshCounters?.();
  }

  async function reload() {
    if (!IS_TAURI) {
      applySnapshot(await TasksBridge.state());
      return;
    }
    try {
      const next = await TasksBridge.stateOrThrow();
      initialLoadError = null;
      hasLoaded = true;
      statusError = "";
      applySnapshot(next);
    } catch (err) {
      const msg = userErrorText(
        err,
        "Não foi possível atualizar a lista de tarefas.",
        { context: "hub.tasks.reload" },
      );
      if (!hasLoaded) {
        initialLoadError = msg;
      } else {
        statusError = msg;
      }
      updateCaptureButtons();
      renderList();
    }
  }

  async function runMutation(
    op: () => Promise<unknown>,
    appliesSnapshot = false,
  ) {
    statusError = "";
    try {
      const result = await op();
      if (appliesSnapshot && result) {
        applySnapshot(result as TasksSnapshot);
      } else {
        await reload();
      }
    } catch (err) {
      statusError = userErrorText(
        err,
        "Não foi possível atualizar a lista de tarefas.",
        { context: "hub.tasks.action" },
      );
      updateCaptureButtons();
      renderList();
      renderInspector();
    }
  }

  async function handleToggleDone(item: TodoItem) {
    const nextDone = !item.done;
    await runMutation(async () => {
      const outcome = await TasksBridge.toggleDone(item.id, nextDone);
      if (nextDone) {
        undoAction = {
          kind: "complete",
          taskId: item.id,
          title: item.text,
          spawnedOccurrenceId: outcome?.next_occurrence?.id ?? null,
        };
      }
    });
  }

  async function handleSnooze(item: TodoItem) {
    await runMutation(async () => {
      await TasksBridge.snooze(item.id, 10);
      undoAction = {
        kind: "snooze",
        taskId: item.id,
        title: item.text,
      };
    });
  }

  async function handleBulkReschedule(
    items: TodoItem[],
    targetDate: string,
    targetLabel: string,
    clearSel = false,
  ) {
    if (items.length === 0) return;
    const previous: BulkRescheduleEntry[] = items.map((item) => ({
      id: item.id,
      due_date: item.due_date,
      due_time: item.due_time,
      clear_snooze: false,
    }));
    const entries: BulkRescheduleEntry[] = items.map((item) => ({
      id: item.id,
      due_date: targetDate,
      clear_snooze: true,
    }));
    await runMutation(async () => {
      await TasksBridge.bulkReschedule(entries);
      if (clearSel) {
        selectedIds.clear();
        selectionAnchorId = null;
      }
      const count = items.length;
      undoAction = {
        kind: "bulk_reschedule",
        label:
          count === 1
            ? `1 tarefa reagendada para ${targetLabel}`
            : `${count} tarefas reagendadas para ${targetLabel}`,
        previous,
      };
    });
  }

  async function handleBulkDeleteSelected(items: TodoItem[]) {
    if (items.length === 0) return;
    const ids = items.map((item) => item.id);
    await runMutation(async () => {
      await TasksBridge.bulkDelete(ids);
      selectedIds.clear();
      selectionAnchorId = null;
      if (editingId && ids.includes(editingId)) editingId = null;
      const count = ids.length;
      undoAction = {
        kind: "bulk_delete",
        label: count === 1 ? "1 tarefa removida" : `${count} tarefas removidas`,
        taskIds: ids,
      };
    });
  }

  async function handleBulkClearDone(items: TodoItem[]) {
    if (items.length === 0) return;
    const ids = items.map((item) => item.id);
    await runMutation(async () => {
      await TasksBridge.bulkDelete(ids);
      if (editingId && ids.includes(editingId)) editingId = null;
      const count = ids.length;
      undoAction = {
        kind: "bulk_delete",
        label:
          count === 1
            ? "1 tarefa concluída removida"
            : `${count} tarefas concluídas removidas`,
        taskIds: ids,
      };
    });
  }

  async function handleSyncNow() {
    if (syncing) return;
    syncing = true;
    renderBanners();
    updateCaptureButtons();
    try {
      await runMutation(() => TasksBridge.syncNow(), true);
    } finally {
      syncing = false;
      renderBanners();
      updateCaptureButtons();
    }
  }

  async function handleDelete(id: string) {
    await runMutation(async () => {
      const removed = await TasksBridge.delete(id);
      if (editingId === id) editingId = null;
      undoAction = {
        kind: "delete",
        taskId: removed.id,
        title: removed.text,
      };
    });
  }

  async function executeUndo() {
    const action = undoAction;
    if (!action) return;
    undoAction = null;
    renderUndo();
    await runMutation(async () => {
      switch (action.kind) {
        case "create":
          await TasksBridge.delete(action.taskId);
          if (editingId === action.taskId) editingId = null;
          break;
        case "complete":
          await TasksBridge.undoComplete(
            action.taskId,
            action.spawnedOccurrenceId ?? null,
          );
          break;
        case "delete":
          await TasksBridge.restore(action.taskId);
          break;
        case "snooze":
          await TasksBridge.update({
            id: action.taskId,
            clear_snooze: true,
          });
          break;
        case "bulk_reschedule":
          await TasksBridge.bulkReschedule(action.previous);
          break;
        case "bulk_delete":
          await TasksBridge.bulkRestore(action.taskIds);
          break;
      }
    });
  }

  async function handleProposeText() {
    const rawInput = captureInput.value;
    const raw = rawInput.trim();
    if (!raw || busy || recording) return;
    busy = true;
    statusError = "";
    updateCaptureButtons();
    try {
      flushActiveEditDraft();
      const proposal = await TasksBridge.proposeFromText(raw);
      if (isUnambiguousProposal(proposal)) {
        const created = await TasksBridge.confirmProposal(
          buildUnambiguousConfirmInput(
            proposal,
            snap.shortcuts.default_alert_minutes,
          ),
        );
        Sound.play("approve");
        draftProposal = null;
        editingId = null;
        restoredEditId = null;
        pendingCaptureText = "";
        captureInput.value = "";
        hubDrafts.clear(TASKS_CAPTURE_DRAFT_KEY);
        focusTaskId = created.id;
        activeTaskId = created.id;
        undoAction = {
          kind: "create",
          taskId: created.id,
          title: created.text,
          dueSummary: created.due_date ? formatDueLabel(created) : null,
        };
        await reload();
        return;
      }
      draftProposal = proposal;
      editingId = null;
      restoredEditId = null;
      lastInvokerKey = { kind: "capture" };
      pendingCaptureText = rawInput;
      hubDrafts.save(TASKS_CAPTURE_DRAFT_KEY, rawInput);
      captureInput.value = "";
      renderInspector(true);
      renderList();
    } catch (err) {
      statusError = userErrorText(
        err,
        "Não foi possível interpretar a tarefa digitada.",
        { context: "hub.tasks.capture" },
      );
    } finally {
      busy = false;
      updateCaptureButtons();
    }
  }

  async function handleToggleVoice() {
    await runVoiceToggle({
      busy,
      recording,
      voiceStart: () => TasksBridge.voiceStart(),
      voiceStop: () => TasksBridge.voiceStop(),
      onRecordingChange: (next) => {
        recording = next;
      },
      onBusyChange: (next) => {
        busy = next;
      },
      onClearError: () => {
        statusError = "";
      },
      onProposal: (proposal) => {
        draftProposal = proposal;
        editingId = null;
        lastInvokerKey = { kind: "capture" };
        renderInspector(true);
        renderList();
      },
      formatError: (err, phase) =>
        userErrorText(
          err,
          phase === "start"
            ? "Não foi possível iniciar a gravação de voz."
            : "Não foi possível concluir a captura por voz.",
          {
            context:
              phase === "start"
                ? "hub.tasks.voiceStart"
                : "hub.tasks.voiceStop",
          },
        ),
      onError: (message) => {
        statusError = message;
      },
      onSync: () => {
        updateCaptureButtons();
      },
    });
  }

  captureInput.addEventListener("input", () => {
    pendingCaptureText = "";
    updateCaptureButtons();
    if (captureInput.value.trim()) {
      hubDrafts.schedule(TASKS_CAPTURE_DRAFT_KEY, captureDraftValue);
    } else {
      hubDrafts.clear(TASKS_CAPTURE_DRAFT_KEY);
    }
  });
  captureInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleProposeText();
    } else if (e.key === "Escape") {
      e.preventDefault();
      captureInput.blur?.();
    }
  });
  inspectorSlot.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (activeFieldsHandle?.hasOpenPopover()) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        activeFieldsHandle.closePopover(true);
      } else if (!inspectorModalHost.isActive()) {
        e.preventDefault();
        closeInspector(true);
      }
    } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      activeSubmit?.();
    }
  });
  searchInput.addEventListener("input", () => {
    query = searchInput.value ?? "";
    persistState();
    renderList();
  });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      searchInput.blur?.();
    }
  });

  const searchWrap = h(
    "div",
    { class: "tasks-search-wrap" },
    icon("search"),
    searchInput,
    h("kbd", { class: "tasks-search-kbd", "aria-hidden": "true", text: "/" }),
  );
  const mainCol = h(
    "div",
    { class: "tasks-main" },
    undoSlot,
    h("div", { class: "tasks-toolbar" }, filterSlot, searchWrap),
    tagSlot,
    bulkSlot,
    listSlot,
    googleSlot,
  );
  const inspectorScrim = h("div", {
    class: "tasks-inspector-scrim",
    "aria-hidden": "true",
  });
  inspectorScrim.addEventListener("click", () => closeInspector(true));
  workspaceEl.append(mainCol, inspectorScrim, inspectorSlot);

  const shortcutHintsBar = h("div", {
    class: "tasks-shortcut-hints",
    "aria-hidden": "true",
    text: "j/k navegar · x selecionar · d concluir · s adiar · Ctrl+F buscar · Ctrl+N capturar",
  });

  const pageHeader =
    typeof _ctx?.hero === "function"
      ? _ctx.hero(
          "tasks",
          "Tarefas",
          "Captura rápida, prazos claros e sincronia com a Segunda Mente.",
          [],
          true,
        )
      : h("header", { class: "tasks-page-head" }, h("h1", { text: "Tarefas" }));

  const captureCard = h(
    "div",
    { class: "hub-card tasks-capture-card" },
    h("div", { class: "tasks-capture-row" }, captureInput, micBtn, proposeBtn),
    captureConfirmSlot,
    h(
      "div",
      { class: "tasks-capture-meta" },
      h("div", {
        class: "tasks-privacy-caption",
        text: "Salvo localmente neste PC · Ctrl+Alt+K para captura rápida · Datas ambíguas sempre pedem confirmação",
      }),
      syncBar,
    ),
    errorBanner.el,
    pageStatusBanner.el,
  );

  const tasksPageEl = h(
    "div",
    { class: "tasks-page" },
    pageHeader,
    captureCard,
    workspaceEl,
    shortcutHintsBar,
  );

  const getInertTargets = (): HTMLElement[] => {
    const targets: HTMLElement[] = [
      mainCol,
      pageHeader,
      captureCard,
      shortcutHintsBar,
    ];
    let current: HTMLElement | null = tasksPageEl;
    while (current?.parentElement) {
      const parent: HTMLElement = current.parentElement;
      for (const child of Array.from(parent.children)) {
        if (child !== current && !child.hasAttribute("data-live-region")) {
          targets.push(child as HTMLElement);
        }
      }
      if (typeof document !== "undefined" && parent === document.body) break;
      current = parent;
    }
    return targets;
  };

  const inspectorModalHost = createModalHost({
    container: inspectorSlot,
    role: "dialog",
    label: t("Task details"),
    semanticsWhileActive: true,
    getInertTargets,
    shouldHandleEscape: () => !activeFieldsHandle?.hasOpenPopover(),
    onEscape: () => closeInspector(true),
  });

  const narrowQuery =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 980px)")
      : null;
  let isNarrow = Boolean(narrowQuery?.matches);

  function syncInspectorModal(focusField: boolean) {
    const open = !inspectorSlot.hidden && Boolean(draftProposal || editingId);
    const firstInput = open
      ? (inspectorSlot.querySelector(".hub-input") as HTMLInputElement | null)
      : null;

    if (open && isNarrow) {
      if (!inspectorModalHost.isActive()) {
        const activeEl =
          typeof document !== "undefined"
            ? (document.activeElement as HTMLElement | null)
            : null;
        const initialFocus = focusField
          ? firstInput
          : isInsideInspector(activeEl)
            ? activeEl
            : firstInput;
        inspectorModalHost.activate({ initialFocus });
      } else if (focusField) {
        firstInput?.focus();
      }
      return;
    }

    if (inspectorModalHost.isActive()) {
      inspectorModalHost.deactivate({ restoreFocus: false });
    }
    if (open && focusField) {
      firstInput?.focus();
    }
  }

  const onNarrowChange = (e: MediaQueryListEvent) => {
    isNarrow = Boolean(e.matches);
    syncInspectorModal(false);
  };
  narrowQuery?.addEventListener?.("change", onNarrowChange);

  clear(container);
  container.append(tasksPageEl);

  pruneStaleEditDrafts(snap.items);
  if (navTarget?.captureText !== undefined) {
    captureInput.value = navTarget.captureText;
    if (navTarget.captureText.trim()) {
      hubDrafts.save(TASKS_CAPTURE_DRAFT_KEY, navTarget.captureText);
    }
  } else {
    const savedCapture = hubDrafts.load<unknown>(TASKS_CAPTURE_DRAFT_KEY);
    if (typeof savedCapture === "string" && savedCapture.trim()) {
      captureInput.value = savedCapture;
    }
  }

  renderBanners();
  updateCaptureButtons();
  renderInspector();
  renderFilters();
  renderList();

  if (navTarget?.captureText !== undefined) {
    captureInput.focus();
  }

  const onDocumentKeydown = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    const activeEl =
      typeof document !== "undefined" ? document.activeElement : null;
    const inEditable =
      isEditableFocusTarget(e.target) || isEditableFocusTarget(activeEl);

    const overlayOpen = isOverlayOrPopoverOpen(
      activeFieldsHandle,
      inspectorModalHost.isActive(),
      mainCol,
    );

    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      const lowerMod = e.key.toLowerCase();
      if (lowerMod === "z") {
        if (!undoAction || inEditable || overlayOpen) return;
        e.preventDefault();
        void executeUndo();
        return;
      }
      if (!inEditable && !overlayOpen) {
        if (lowerMod === "f" || e.code === "KeyF") {
          e.preventDefault();
          searchInput.focus();
          searchInput.select?.();
          return;
        }
        if (lowerMod === "n" || e.code === "KeyN") {
          e.preventDefault();
          captureInput.focus();
          return;
        }
      }
      return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (inEditable) return;
    if (overlayOpen) {
      if (e.key === "Escape" && activeFieldsHandle?.hasOpenPopover()) {
        e.preventDefault();
        activeFieldsHandle.closePopover(true);
      }
      return;
    }

    if (e.key === "Escape") {
      if (selectedIds.size > 0) {
        e.preventDefault();
        clearSelection();
        return;
      }
      if (draftProposal || editingId) {
        e.preventDefault();
        closeInspector(true);
      }
      return;
    }

    if (isInsideInspector(e.target) || isInsideInspector(activeEl)) return;

    const focusNode = (e.target ?? activeEl) as Node | null;
    if (!focusNode || !listSlot.contains(focusNode)) return;

    const lower = e.key.toLowerCase();
    if (lower === "j" || e.key === "ArrowDown") {
      e.preventDefault();
      moveActiveRow(1, Boolean(e.shiftKey));
      return;
    }
    if (lower === "k" || e.key === "ArrowUp") {
      e.preventDefault();
      moveActiveRow(-1, Boolean(e.shiftKey));
      return;
    }

    const interactiveControl = isInteractiveControlTarget(e.target);
    if (
      (lower === "x" && !e.shiftKey) ||
      (e.key === " " && !interactiveControl)
    ) {
      const target = getActiveTask();
      if (!target) return;
      e.preventDefault();
      if (activeTaskId !== target.id) {
        setActiveTask(target.id, { focus: true, scroll: true });
      }
      toggleTaskSelection(target.id, Boolean(e.shiftKey));
      return;
    }

    if (
      (lower === "e" && !e.shiftKey) ||
      (e.key === "Enter" && !interactiveControl)
    ) {
      const target = getActiveTask();
      if (!target) return;
      e.preventDefault();
      activeTaskId = target.id;
      openTaskInspector(target.id);
      return;
    }

    if (lower === "d" && !e.shiftKey) {
      const target = getActiveTask();
      if (!target) return;
      e.preventDefault();
      void handleToggleDone(target);
      return;
    }

    if (lower === "s" && !e.shiftKey) {
      const target = getActiveTask();
      if (!target || target.done) return;
      e.preventDefault();
      void handleSnooze(target);
      return;
    }

    if (e.key === "Delete" || e.key === "Backspace") {
      const target = getActiveTask();
      if (!target) return;
      e.preventDefault();
      const idx = visibleOrder.findIndex((it) => it.id === target.id);
      const nextFallback =
        visibleOrder[idx + 1]?.id ?? visibleOrder[idx - 1]?.id ?? null;
      activeTaskId = nextFallback;
      void handleDelete(target.id);
    }
  };
  const keyTarget =
    typeof window !== "undefined" &&
    typeof window.addEventListener === "function"
      ? window
      : typeof document !== "undefined" &&
          typeof document.addEventListener === "function"
        ? document
        : null;
  keyTarget?.addEventListener("keydown", onDocumentKeydown as EventListener);

  const offChanged = await onEvent("tasks-changed", () => void reload());
  const offVoice = await onEvent<boolean>("tasks-voice-state", (on) => {
    recording = Boolean(on);
    updateCaptureButtons();
  });
  const offFocus = await onEvent<string>("task-focus", (id) => {
    focusTaskId = id;
    if (snap.items.some((item) => item.id === id)) {
      renderList();
    } else {
      void reload();
    }
  });
  const offDismiss = await onEvent<string>("task-dismiss", () => void reload());
  const offGoogleBackup = await onEvent("google-backup-completed", () => {
    if (disposed) return;
    googleErr = "";
    void refreshGoogleState();
  });
  const offGoogleBackupFailed = await onEvent<string>(
    "google-backup-failed",
    (err) => {
      if (disposed) return;
      googleNotice = "";
      googleErr = userErrorText(
        err,
        "Não foi possível concluir o backup automático do Google Drive.",
        { context: "hub.tasks.googleBackupFailed" },
      );
      renderGooglePanel();
      void refreshGoogleState();
    },
  );
  void refreshGoogleState();
  activeCleanup = () => {
    disposed = true;
    persistState();
    const captureDraft = captureDraftValue();
    if (captureDraft) {
      hubDrafts.save(TASKS_CAPTURE_DRAFT_KEY, captureDraft);
    } else {
      hubDrafts.clear(TASKS_CAPTURE_DRAFT_KEY);
    }
    flushActiveEditDraft();
    narrowQuery?.removeEventListener?.("change", onNarrowChange);
    inspectorModalHost.deactivate({ restoreFocus: false });
    keyTarget?.removeEventListener?.(
      "keydown",
      onDocumentKeydown as EventListener,
    );
    offChanged();
    offVoice();
    offFocus();
    offDismiss();
    offGoogleBackup();
    offGoogleBackupFailed();
  };
  if (_ctx)
    _ctx.onLeave = () => {
      activeCleanup?.();
      activeCleanup = null;
    };
}
