// Views de Tarefas na Ilha e no Chat (L4.2 / L4.3 / L4.4):
// - taskCapture: captura rápida por texto ou microfone
// - taskConfirm: card editável de confirmação (nunca salva data/hora ambígua sem clique)
// - taskReminder: lembrete acionável na Ilha (Adiar 10m / Concluir / Abrir)
// - chatTodoProposalCard: card editável dentro da bolha do chat para ```lumen-todo

import { clear, h, labeledField, setPressed, svg, toggleButton } from "./dom";
import { alertBanner, announce, statusBanner } from "../core/live-region";
import { userErrorText } from "../core/user-error";
import { TasksBridge, onEvent } from "../core/bridge";
import { washRGBA } from "../core/layout";
import { Sound } from "../core/sound";
import {
  DATE_SHORTCUT_LABELS,
  DEFAULT_SHORTCUT_SETTINGS,
  PRE_ALERT_OPTIONS,
  PRIORITY_LABELS,
  PRIORITY_ORDER,
  RECURRENCE_OPTIONS,
  buildRecurrence,
  buildUnambiguousConfirmInput,
  dateForShortcut,
  formatDueLabel,
  formatPreAlertOptionLabel,
  formatPriorityOptionLabel,
  formatTimeMinutes,
  getActiveTaskReminder,
  isAmbiguousProposal,
  isUnambiguousProposal,
  onActiveTaskReminder,
  runVoiceToggle,
  setActiveTaskReminder,
  timeChipLabel,
  type TodoDateShortcut,
  type TodoItem,
  type TodoPriority,
  type TodoProposal,
  type TodoShortcutSettings,
} from "../core/tasks";
import type { ViewActions, ViewHost } from "./views";

export { setActiveTaskReminder };

let pendingProposal: TodoProposal | null = null;
let pendingShortcuts: TodoShortcutSettings = { ...DEFAULT_SHORTCUT_SETTINGS };
let pendingCaptureDraft = "";

const refreshConfirmCallbacks = new Set<() => void>();
const clearCaptureDraftCallbacks = new Set<() => void>();

export function setPendingTaskProposal(
  proposal: TodoProposal,
  shortcuts?: TodoShortcutSettings,
) {
  pendingProposal = proposal;
  if (shortcuts) pendingShortcuts = shortcuts;
  refreshConfirmCallbacks.forEach((fn) => {
    fn();
  });
}

function clearPendingCaptureDraft() {
  pendingCaptureDraft = "";
  for (const fn of clearCaptureDraftCallbacks) fn();
}

const MIC_ICON =
  "M12 3.5a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0v-5a3 3 0 0 1 3-3zM6.5 11.5a5.5 5.5 0 0 0 11 0M12 17v3.5";

function taskCard(
  wash: "amber" | "green" | "cyan",
  body: HTMLElement,
): HTMLElement {
  return h(
    "div",
    { class: "card task-island-card", style: `--wash:${washRGBA(wash)}` },
    body,
  );
}

export interface ProposalEditorOptions {
  proposal: TodoProposal;
  shortcuts?: TodoShortcutSettings;
  compact?: boolean;
  confirmLabel?: string;
  discardLabel?: string;
  onConfirmed: (item: TodoItem) => void;
  onDiscard: () => void;
  onDirty?: (dirty: boolean) => void;
}

/**
 * Editor compartilhado entre `taskConfirm` (Ilha) e `chatTodoProposalCard` (Chat).
 * Datas e horas só seguem preenchidas se estiverem `explicit` — caso contrário ficam nulas
 * até o usuário escolher explicitamente um atalho ou campo.
 */
export function createProposalEditor(opts: ProposalEditorOptions): {
  el: HTMLElement;
  focus(): void;
} {
  const shortcuts = opts.shortcuts ?? DEFAULT_SHORTCUT_SETTINGS;
  let title = opts.proposal.title;
  let dueDate: string | null =
    opts.proposal.date_state === "explicit" ? opts.proposal.due_date : null;
  let dueTime: string | null =
    opts.proposal.time_state === "explicit" ? opts.proposal.due_time : null;
  let dateResolved = opts.proposal.date_state !== "ambiguous";
  let timeResolved = opts.proposal.time_state !== "ambiguous";
  let priority: TodoPriority = opts.proposal.priority ?? "normal";
  let alertMinutes: number = shortcuts.default_alert_minutes;
  let recurrenceFreq = "";
  let saving = false;

  const titleInput = h("input", {
    type: "text",
    class: "task-edit-input",
    value: title,
    placeholder: "Título da tarefa",
    "aria-label": "Título da tarefa",
    "data-focus-key": "task-proposal-title",
    spellcheck: "false",
  }) as HTMLInputElement;
  titleInput.addEventListener("input", () => {
    title = titleInput.value;
    opts.onDirty?.(true);
    syncButtons();
  });

  const ambHints: string[] = [];
  if (opts.proposal.date_state === "ambiguous") {
    ambHints.push(
      opts.proposal.date_phrase
        ? `Data ambígua ("${opts.proposal.date_phrase}") — confirme o dia`
        : "Data ambígua — escolha o dia",
    );
  }
  if (opts.proposal.time_state === "ambiguous") {
    ambHints.push(
      opts.proposal.time_phrase
        ? `Hora ambígua ("${opts.proposal.time_phrase}") — escolha o horário`
        : "Hora ambígua — escolha o horário",
    );
  }
  const ambBanner =
    ambHints.length > 0
      ? statusBanner({
          class: "task-ambiguous-banner",
          text: ambHints.join(" · "),
        })
      : null;

  const dateInput = h("input", {
    type: "date",
    class: "task-native-picker",
    "aria-label": "Data",
    "data-focus-key": "task-proposal-date",
    value: dueDate ?? "",
  }) as HTMLInputElement;
  const timeInput = h("input", {
    type: "time",
    class: "task-native-picker",
    "aria-label": "Horário",
    "data-focus-key": "task-proposal-time",
    value: dueTime ?? "",
  }) as HTMLInputElement;

  const datePillsRow = h("div", { class: "task-chip-row" });
  const dateButtons = new Map<TodoDateShortcut | "none", HTMLButtonElement>();
  for (const key of shortcuts.enabled_date_shortcuts) {
    const b = h("button", {
      type: "button",
      class: "task-chip",
      text: DATE_SHORTCUT_LABELS[key],
      onclick: () => {
        dueDate = dateForShortcut(key);
        dateResolved = true;
        dateInput.value = dueDate;
        opts.onDirty?.(true);
        syncChips();
        syncButtons();
      },
    }) as HTMLButtonElement;
    dateButtons.set(key, b);
    datePillsRow.append(b);
  }
  const noDateBtn = h("button", {
    type: "button",
    class: "task-chip task-chip-neutral",
    text: "Sem data",
    onclick: () => {
      dueDate = null;
      dueTime = null;
      dateResolved = true;
      timeResolved = true;
      dateInput.value = "";
      timeInput.value = "";
      opts.onDirty?.(true);
      syncChips();
      syncButtons();
    },
  }) as HTMLButtonElement;
  dateButtons.set("none", noDateBtn);
  datePillsRow.append(noDateBtn, dateInput);

  dateInput.addEventListener("change", () => {
    dueDate = dateInput.value || null;
    if (dueDate) {
      dateResolved = true;
    } else {
      dueTime = null;
      timeInput.value = "";
      dateResolved = opts.proposal.date_state !== "ambiguous";
    }
    opts.onDirty?.(true);
    syncChips();
    syncButtons();
  });

  const timePillsRow = h("div", { class: "task-chip-row" });
  const timeButtons = new Map<string, HTMLButtonElement>();
  for (const mins of shortcuts.time_shortcuts_minutes) {
    const hhmm = formatTimeMinutes(mins);
    const b = h("button", {
      type: "button",
      class: "task-chip",
      text: timeChipLabel(mins),
      onclick: () => {
        if (!dueDate && opts.proposal.date_state !== "ambiguous") {
          dueDate = dateForShortcut("today");
          dateResolved = true;
          dateInput.value = dueDate;
        }
        dueTime = hhmm;
        timeResolved = true;
        timeInput.value = hhmm;
        opts.onDirty?.(true);
        syncChips();
        syncButtons();
      },
    }) as HTMLButtonElement;
    timeButtons.set(hhmm, b);
    timePillsRow.append(b);
  }
  const noTimeBtn = h("button", {
    type: "button",
    class: "task-chip task-chip-neutral",
    text: "Sem hora",
    onclick: () => {
      dueTime = null;
      timeResolved = true;
      timeInput.value = "";
      opts.onDirty?.(true);
      syncChips();
      syncButtons();
    },
  }) as HTMLButtonElement;
  timeButtons.set("none", noTimeBtn);
  timePillsRow.append(noTimeBtn, timeInput);

  timeInput.addEventListener("change", () => {
    dueTime = timeInput.value || null;
    if (dueTime) {
      timeResolved = true;
      if (!dueDate && opts.proposal.date_state !== "ambiguous") {
        dueDate = dateForShortcut("today");
        dateResolved = true;
        dateInput.value = dueDate;
      }
    } else {
      timeResolved = opts.proposal.time_state !== "ambiguous";
    }
    opts.onDirty?.(true);
    syncChips();
    syncButtons();
  });

  const prioSelect = h(
    "select",
    {
      class: "task-select",
      "aria-label": "Prioridade",
      "data-focus-key": "task-proposal-priority",
    },
    ...PRIORITY_ORDER.map((p) =>
      h("option", { value: p, text: formatPriorityOptionLabel(p, true) }),
    ),
  ) as HTMLSelectElement;
  prioSelect.value = priority;
  prioSelect.addEventListener("change", () => {
    priority = prioSelect.value as TodoPriority;
  });

  const alertSelect = h(
    "select",
    {
      class: "task-select",
      "aria-label": "Pré-alerta",
      "data-focus-key": "task-proposal-alert",
    },
    ...PRE_ALERT_OPTIONS.map((opt) =>
      h("option", {
        value: opt.value,
        text: formatPreAlertOptionLabel(opt, true),
      }),
    ),
  ) as HTMLSelectElement;
  alertSelect.value = String(alertMinutes);
  alertSelect.addEventListener("change", () => {
    alertMinutes = Number(alertSelect.value) || 0;
  });

  const recSelect = h(
    "select",
    {
      class: "task-select",
      "aria-label": "Repetição",
      "data-focus-key": "task-proposal-recurrence",
    },
    ...RECURRENCE_OPTIONS.map((opt) =>
      h("option", { value: opt.value, text: opt.label }),
    ),
  ) as HTMLSelectElement;
  recSelect.value = recurrenceFreq;
  recSelect.addEventListener("change", () => {
    recurrenceFreq = recSelect.value;
  });

  const metaRow = h(
    "div",
    { class: "task-meta-row" },
    prioSelect,
    alertSelect,
    recSelect,
  );

  const confirmLabel = opts.confirmLabel ?? "Confirmar tarefa";
  const discardLabel = opts.discardLabel ?? "Descartar";
  const errorEl = alertBanner({ class: "task-error", hidden: true });
  const confirmBtn = h("button", {
    type: "button",
    class: "btn primary",
    "data-focus-key": "task-proposal-confirm",
    text: confirmLabel,
    onclick: () => void submit(),
  }) as HTMLButtonElement;
  const discardBtn = h("button", {
    type: "button",
    class: "btn secondary",
    "data-focus-key": "task-proposal-discard",
    text: discardLabel,
    onclick: () => opts.onDiscard(),
  }) as HTMLButtonElement;

  function syncChips() {
    for (const [k, btn] of dateButtons) {
      const active =
        k === "none"
          ? dateResolved && dueDate === null
          : dueDate === dateForShortcut(k);
      btn.classList.toggle("on", active);
      btn.setAttribute("aria-pressed", String(active));
    }
    for (const [k, btn] of timeButtons) {
      const active =
        k === "none" ? timeResolved && dueTime === null : dueTime === k;
      btn.classList.toggle("on", active);
      btn.setAttribute("aria-pressed", String(active));
    }
    alertSelect.disabled = !dueDate || !dueTime;
  }

  function syncButtons() {
    confirmBtn.disabled =
      saving || title.trim().length === 0 || !dateResolved || !timeResolved;
    confirmBtn.textContent = saving ? "Salvando…" : confirmLabel;
  }

  async function submit() {
    const cleanTitle = title.trim();
    if (!cleanTitle || saving || !dateResolved || !timeResolved) return;
    saving = true;
    errorEl.hidden = true;
    syncButtons();
    try {
      const item = await TasksBridge.confirmProposal({
        text: cleanTitle,
        due_date: dueDate,
        due_time: dueDate ? dueTime : null,
        alert_minutes: alertMinutes,
        priority,
        recurrence: buildRecurrence(recurrenceFreq, dueDate),
      });
      Sound.play("approve");
      opts.onConfirmed(item);
    } catch (err) {
      const msg = userErrorText(err, "Não foi possível salvar a tarefa.", {
        context: "views.tasks.confirm",
      });
      errorEl.textContent = msg;
      errorEl.hidden = false;
      announce(msg, { politeness: "assertive" });
      Sound.play("error");
    } finally {
      saving = false;
      syncButtons();
    }
  }

  syncChips();
  syncButtons();

  const el = h(
    "div",
    { class: opts.compact ? "task-editor compact" : "task-editor" },
    ambBanner,
    titleInput,
    datePillsRow,
    timePillsRow,
    metaRow,
    errorEl,
    h("div", { class: "actions" }, discardBtn, confirmBtn),
  );

  el.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      opts.onDiscard();
      return;
    }
    if (e.key === "Enter") {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        void submit();
        return;
      }
      if (e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      const isInput = target?.tagName === "INPUT";
      const isSelectedChip =
        target?.tagName === "BUTTON" &&
        target.classList.contains("task-chip") &&
        target.classList.contains("on");
      if (isInput || isSelectedChip) {
        e.preventDefault();
        e.stopPropagation();
        void submit();
      }
    }
  });

  return {
    el,
    focus() {
      titleInput.focus();
      titleInput.select();
    },
  };
}

// ── Island: Captura rápida (Ctrl+Alt+K) ──────────────────────────────────────

export function buildTaskCaptureView(actions: ViewActions): ViewHost {
  let recording = false;
  let busy = false;
  let statusError = "";

  const captureField = labeledField({
    label: "Nova tarefa",
    visuallyHiddenLabel: true,
    idPrefix: "task-capture",
    attrs: {
      type: "text",
      class: "chat-input task-capture-input",
      placeholder: "Ex.: enviar relatório sexta 14h",
      spellcheck: "false",
    },
  });
  const input = captureField.control;

  const micBtn = toggleButton({
    pressed: false,
    label: "Ditar tarefa",
    attrs: {
      class: "dictate-btn task-capture-mic",
      title: "Ditar tarefa pelo microfone",
    },
    children: [svg(MIC_ICON, 13, { stroke: 1.8 })],
    onClick: () => void toggleVoice(),
  });

  const proposeBtn = h("button", {
    type: "button",
    class: "btn primary task-propose-btn",
    title: "Gerar cartão editável",
    text: "Criar proposta",
    onclick: () => void submitText(),
  }) as HTMLButtonElement;

  const bar = h(
    "div",
    { class: "task-capture-bar" },
    captureField.label,
    input,
    micBtn,
    proposeBtn,
  );
  const errorEl = alertBanner({ class: "task-error", hidden: true });
  let lastAnnouncedError = "";
  let createdFeedback: {
    id: string;
    text: string;
    dueSummary: string | null;
  } | null = null;
  const statusSlot = h("div", {
    class: "task-capture-status-slot",
    hidden: true,
  });

  function renderCreatedStatus() {
    clear(statusSlot);
    if (!createdFeedback) {
      statusSlot.hidden = true;
      return;
    }
    const current = createdFeedback;
    statusSlot.hidden = false;
    const summary = current.dueSummary
      ? `${current.text} · ${current.dueSummary}`
      : current.text;
    const editBtn = h("button", {
      type: "button",
      class: "task-capture-status-btn",
      text: "Editar",
      onclick: () => {
        createdFeedback = null;
        renderCreatedStatus();
        void TasksBridge.openPage(current.id);
        actions.holdOpen(false);
        actions.collapse();
      },
    });
    const undoBtn = h("button", {
      type: "button",
      class: "task-capture-status-btn primary",
      text: "Desfazer",
      onclick: () => {
        void (async () => {
          try {
            await TasksBridge.delete(current.id);
            createdFeedback = null;
            renderCreatedStatus();
            announce("Tarefa desfeita.", { politeness: "polite" });
            sync();
          } catch (err) {
            statusError = userErrorText(
              err,
              "Não foi possível desfazer a tarefa.",
              { context: "views.tasks.undo" },
            );
            Sound.play("error");
            sync();
          }
        })();
      },
    });
    statusSlot.append(
      statusBanner(
        { class: "task-capture-status", dedupeKey: "island-task-created" },
        h(
          "span",
          { class: "task-capture-status-text" },
          `Tarefa criada: ${summary}`,
        ),
        h("div", { class: "task-capture-status-actions" }, editBtn, undoBtn),
      ),
    );
  }

  const openHubBtn = h("button", {
    type: "button",
    class: "btn secondary",
    text: "Abrir Tarefas",
    onclick: () => {
      void TasksBridge.openPage(null);
      actions.collapse();
    },
  });
  const closeBtn = h("button", {
    type: "button",
    class: "btn secondary",
    text: "Fechar",
    onclick: () => {
      if (recording) void TasksBridge.voiceCancel();
      createdFeedback = null;
      renderCreatedStatus();
      actions.holdOpen(false);
      actions.collapse();
    },
  });

  const footer = h(
    "div",
    { class: "task-capture-foot" },
    h("div", { class: "actions" }, openHubBtn, closeBtn),
    h("span", {
      class: "task-capture-hint",
      text: "Datas ambíguas sempre pedem confirmação",
    }),
  );

  const body = h(
    "div",
    { class: "task-island-body task-capture-body" },
    h(
      "div",
      { class: "task-island-head" },
      h("span", { class: "title", text: "Nova tarefa rápida" }),
      h("span", { class: "task-shortcut-badge", text: "Ctrl+Alt+K" }),
    ),
    bar,
    statusSlot,
    errorEl,
    footer,
  );
  const el = h("div", { class: "view" }, taskCard("amber", body));

  function sync() {
    setPressed(micBtn, recording);
    micBtn.disabled = busy;
    proposeBtn.disabled = busy || recording || input.value.trim().length === 0;
    input.disabled = busy || recording;
    input.placeholder = recording
      ? "Ouvindo… clique no microfone para concluir"
      : "Ex.: enviar relatório sexta 14h";
    errorEl.textContent = statusError;
    errorEl.hidden = !statusError;
    if (statusError && statusError !== lastAnnouncedError) {
      lastAnnouncedError = statusError;
      announce(statusError, { politeness: "assertive" });
    } else if (!statusError) {
      lastAnnouncedError = "";
    }
    actions.holdOpen(
      recording ||
        busy ||
        input.value.trim().length > 0 ||
        createdFeedback !== null,
    );
  }

  async function toggleVoice() {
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
      onStarted: () => {
        Sound.play("blip");
      },
      onProposal: async (proposal) => {
        const snap = await TasksBridge.state();
        setPendingTaskProposal(proposal, snap?.shortcuts);
        actions.holdOpen(false);
        actions.setView("taskConfirm");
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
                ? "views.tasks.voiceStart"
                : "views.tasks.voiceStop",
          },
        ),
      onError: (message) => {
        statusError = message;
        Sound.play("error");
      },
      onSync: () => {
        sync();
      },
    });
  }

  async function submitText() {
    const raw = input.value.trim();
    if (!raw || busy || recording) return;
    busy = true;
    statusError = "";
    sync();
    try {
      const [proposal, snap] = await Promise.all([
        TasksBridge.proposeFromText(raw),
        TasksBridge.state(),
      ]);
      if (isUnambiguousProposal(proposal)) {
        const created = await TasksBridge.confirmProposal(
          buildUnambiguousConfirmInput(
            proposal,
            snap?.shortcuts?.default_alert_minutes,
          ),
        );
        Sound.play("approve");
        pendingCaptureDraft = "";
        input.value = "";
        createdFeedback = {
          id: created.id,
          text: created.text,
          dueSummary: created.due_date ? formatDueLabel(created) : null,
        };
        renderCreatedStatus();
        return;
      }
      createdFeedback = null;
      renderCreatedStatus();
      pendingCaptureDraft = input.value;
      setPendingTaskProposal(proposal, snap?.shortcuts);
      actions.holdOpen(false);
      actions.setView("taskConfirm");
    } catch (err) {
      statusError = userErrorText(
        err,
        "Não foi possível interpretar a tarefa digitada.",
        { context: "views.tasks.capture" },
      );
      Sound.play("error");
    } finally {
      busy = false;
      sync();
    }
  }

  clearCaptureDraftCallbacks.add(() => {
    input.value = "";
    sync();
  });

  input.addEventListener("input", () => {
    if (createdFeedback && input.value.trim().length > 0) {
      createdFeedback = null;
      renderCreatedStatus();
    }
    sync();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submitText();
    } else if (e.key === "Escape") {
      e.preventDefault();
      createdFeedback = null;
      renderCreatedStatus();
      actions.holdOpen(false);
      actions.collapse();
    }
  });

  void onEvent<boolean>("tasks-voice-state", (on) => {
    recording = Boolean(on);
    sync();
  });

  return {
    el,
    sync,
    focus() {
      statusError = "";
      if (!input.value && pendingCaptureDraft) {
        input.value = pendingCaptureDraft;
      }
      sync();
      input.focus();
      if (input.value) input.select();
    },
  };
}

// ── Island: Confirmação editável da tarefa ───────────────────────────────────

export function buildTaskConfirmView(actions: ViewActions): ViewHost {
  const host = h("div", { class: "task-island-body" });
  const el = h("div", { class: "view" }, taskCard("amber", host));
  let editorFocus: (() => void) | null = null;
  let renderedId = "";

  function render() {
    clear(host);
    editorFocus = null;
    if (!pendingProposal) {
      host.append(
        h("div", { class: "title", text: "Nenhuma proposta ativa" }),
        h("div", {
          class: "sub",
          text: "Use Ctrl+Alt+K para capturar uma tarefa.",
        }),
      );
      return;
    }
    const header = h(
      "div",
      { class: "task-island-head" },
      h("span", {
        class: "title",
        text: isAmbiguousProposal(pendingProposal)
          ? "Confirmar detalhes da tarefa"
          : "Confirmar tarefa",
      }),
    );
    const editor = createProposalEditor({
      proposal: pendingProposal,
      shortcuts: pendingShortcuts,
      compact: true,
      onDirty: (dirty) => actions.holdOpen(dirty),
      onConfirmed: (item) => {
        pendingProposal = null;
        clearPendingCaptureDraft();
        actions.holdOpen(false);
        actions.collapse();
        void item;
      },
      onDiscard: () => {
        pendingProposal = null;
        actions.holdOpen(false);
        actions.setView("taskCapture");
      },
    });
    editorFocus = editor.focus;
    renderedId = pendingProposal.id;
    host.append(header, editor.el);
  }

  refreshConfirmCallbacks.add(() => {
    renderedId = "";
    render();
    actions.holdOpen(Boolean(pendingProposal));
  });

  return {
    el,
    sync() {
      if ((pendingProposal?.id ?? "") !== renderedId) render();
    },
    focus() {
      render();
      actions.holdOpen(Boolean(pendingProposal));
      editorFocus?.();
    },
  };
}

// ── Island: Lembrete acionável ───────────────────────────────────────────────

export function buildTaskReminderView(actions: ViewActions): ViewHost {
  const heading = h("div", { class: "task-island-head" });
  const titleEl = h("div", { class: "title task-reminder-title" });
  const subEl = h("div", { class: "sub" });

  const snoozeBtn = h("button", {
    type: "button",
    class: "btn secondary",
    text: "Adiar 10m",
    onclick: () => {
      const reminder = getActiveTaskReminder();
      if (!reminder) return;
      const id = reminder.id;
      void TasksBridge.snooze(id, 10);
      actions.collapse();
    },
  });
  const doneBtn = h("button", {
    type: "button",
    class: "btn primary",
    text: "Concluir",
    onclick: () => {
      const reminder = getActiveTaskReminder();
      if (!reminder) return;
      const id = reminder.id;
      void TasksBridge.toggleDone(id, true);
      actions.collapse();
    },
  });
  const openBtn = h("button", {
    type: "button",
    class: "btn secondary",
    text: "Abrir",
    onclick: () => {
      const id = getActiveTaskReminder()?.id ?? null;
      void TasksBridge.openPage(id);
      actions.collapse();
    },
  });

  const body = h(
    "div",
    { class: "task-island-body" },
    heading,
    titleEl,
    subEl,
    h("div", { class: "actions" }, doneBtn, snoozeBtn, openBtn),
  );
  const el = h("div", { class: "view" }, taskCard("amber", body));

  function sync() {
    const reminder = getActiveTaskReminder();
    clear(heading);
    heading.append(
      h("span", { class: "task-reminder-badge", text: "Lembrete" }),
    );
    if (reminder) {
      heading.append(
        h("span", {
          class: "task-prio-tag",
          text: PRIORITY_LABELS[reminder.priority],
        }),
      );
    }
    if (!reminder) {
      titleEl.textContent = "Nenhum lembrete ativo";
      subEl.textContent = "";
      return;
    }
    titleEl.textContent = reminder.text;
    subEl.textContent = formatDueLabel(reminder);
  }

  onActiveTaskReminder(sync);

  return { el, sync };
}

// ── Chat: Card editável embutido em respostas com ```lumen-todo ──────────────

export function chatTodoProposalCard(
  initialProposal: TodoProposal,
  shortcuts: TodoShortcutSettings = DEFAULT_SHORTCUT_SETTINGS,
): HTMLElement {
  const wrap = h("div", { class: "chat-todo-card" });
  const head = h(
    "div",
    { class: "chat-todo-head" },
    h("span", { class: "chat-todo-title", text: "Proposta de tarefa" }),
  );
  const slot = h("div");
  wrap.append(head, slot);

  function renderSaved(item: TodoItem) {
    clear(slot);
    slot.append(
      statusBanner(
        { class: "chat-todo-done" },
        h("span", { text: `Salva: ${item.text} (${formatDueLabel(item)})` }),
        h("button", {
          type: "button",
          class: "btn secondary",
          text: "Abrir em Tarefas",
          onclick: () => void TasksBridge.openPage(item.id),
        }),
      ),
    );
  }

  const editor = createProposalEditor({
    proposal: initialProposal,
    shortcuts,
    compact: true,
    onConfirmed: (item) => renderSaved(item),
    onDiscard: () => {
      clear(slot);
      slot.append(
        statusBanner({
          class: "chat-todo-discarded",
          text: "Proposta descartada.",
        }),
      );
    },
  });
  slot.append(editor.el);

  return wrap;
}

// ── J10.2: cartão de várias tarefas (lista da ferramenta `tarefas_propor`) ────

/**
 * Uma caixa por item. Os de data ambígua começam desmarcados, com um campo de data: a data
 * nunca é adivinhada, e um item marcado sem data é criado sem data. Nada é gravado sem o clique
 * em "Criar selecionadas".
 */
export function chatTodoListCard(proposals: TodoProposal[]): HTMLElement {
  const wrap = h("div", { class: "chat-todo-card chat-todo-list" });
  wrap.append(
    h(
      "div",
      { class: "chat-todo-head" },
      h("span", { class: "chat-todo-title", text: "Proposta de tarefas" }),
    ),
  );
  const slot = h("div");
  wrap.append(slot);

  interface Row {
    proposal: TodoProposal;
    check: HTMLInputElement;
    date: string | null;
  }
  const rows: Row[] = [];
  const list = h("div", { class: "chat-todo-items" });
  const error = alertBanner({ class: "task-error", hidden: true });
  error.hidden = true;

  for (const proposal of proposals) {
    const ambiguous = proposal.date_state === "ambiguous";
    const check = h("input", {
      type: "checkbox",
      class: "chat-todo-check",
      "aria-label": proposal.title,
    }) as HTMLInputElement;
    check.checked = !ambiguous;
    const row: Row = {
      proposal,
      check,
      date: proposal.date_state === "explicit" ? proposal.due_date : null,
    };
    rows.push(row);
    const info = h(
      "div",
      { class: "chat-todo-item-info" },
      h("span", { class: "chat-todo-item-title", text: proposal.title }),
    );
    if (row.date) {
      const time =
        proposal.time_state === "explicit" ? proposal.due_time : null;
      info.append(
        h("span", {
          class: "chat-todo-item-due",
          text: formatDueLabel({
            due_date: row.date,
            due_time: time,
            alert_minutes: 0,
          }),
        }),
      );
    }
    if (ambiguous) {
      info.append(
        statusBanner({
          class: "task-ambiguous-banner",
          text: proposal.date_phrase
            ? `Data ambígua ("${proposal.date_phrase}"), confirme o dia`
            : "Data ambígua, confirme o dia",
        }),
      );
      const picker = h("input", {
        type: "date",
        class: "task-native-picker",
        "aria-label": `Data de ${proposal.title}`,
      }) as HTMLInputElement;
      picker.addEventListener("change", () => {
        row.date = picker.value || null;
        if (row.date) check.checked = true;
        sync();
      });
      info.append(picker);
    }
    check.addEventListener("change", sync);
    list.append(h("label", { class: "chat-todo-item" }, check, info));
  }

  const createBtn = h("button", {
    type: "button",
    class: "btn primary",
    text: "Criar selecionadas",
  }) as HTMLButtonElement;
  const discardBtn = h("button", {
    type: "button",
    class: "btn secondary",
    text: "Descartar",
  }) as HTMLButtonElement;
  const actions = h("div", { class: "actions" }, discardBtn, createBtn);
  slot.append(list, error, actions);

  function sync() {
    createBtn.disabled = !rows.some((r) => r.check.checked);
  }
  sync();

  discardBtn.addEventListener("click", () => {
    clear(slot);
    slot.append(
      statusBanner({
        class: "chat-todo-discarded",
        text: "Proposta descartada.",
      }),
    );
  });

  createBtn.addEventListener("click", async () => {
    const chosen = rows.filter((r) => r.check.checked);
    if (chosen.length === 0) return;
    createBtn.disabled = true;
    discardBtn.disabled = true;
    const saved: TodoItem[] = [];
    let failed = 0;
    for (const r of chosen) {
      const explicitTime =
        r.proposal.time_state === "explicit" && r.date === r.proposal.due_date
          ? r.proposal.due_time
          : null;
      try {
        saved.push(
          await TasksBridge.confirmProposal({
            text: r.proposal.title,
            due_date: r.date,
            due_time: r.date ? explicitTime : null,
            priority: r.proposal.priority,
          }),
        );
      } catch {
        failed += 1;
      }
    }
    if (saved.length > 0) Sound.play("finish");
    clear(slot);
    const savedText =
      saved.length === 1
        ? "1 tarefa salva."
        : `${saved.length} tarefas salvas.`;
    const failedText =
      failed === 1 ? "1 não foi salva." : `${failed} não foram salvas.`;
    const done = statusBanner(
      { class: "chat-todo-done" },
      h("span", { text: savedText }),
      failed > 0
        ? alertBanner({
            tag: "span",
            class: "task-error",
            text: failedText,
            silent: true,
          })
        : null,
      h("button", {
        type: "button",
        class: "btn secondary",
        text: "Abrir em Tarefas",
        onclick: () => void TasksBridge.openPage(saved[0]?.id ?? null),
      }),
    );
    if (failed > 0) announce(failedText, { politeness: "assertive" });
    slot.append(done);
  });

  return wrap;
}
