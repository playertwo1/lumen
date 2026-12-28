// Aba Quadro da ilha grande: o mesmo quadro do Hub (conversas, e-mails, tarefas, promessas e sessões
// delegadas), em colunas, para ver tudo o que espera o dono sem abrir outra janela. Clicar num cartão
// de conversa, e-mail ou sessão leva à aba dele (onde estão a resposta, o Aprovar e o Abrir). "Mover
// para…" usa o mesmo token de uso único do Hub. Nada é enviado daqui. Todo texto de conversa e de
// e-mail entra como texto (textContent), nunca como HTML.

import type { AsyncPaneState } from "../core/async-pane";
import { Bridge } from "../core/bridge";
import {
  brainNote,
  canDropTodo,
  columnTitle,
  groupByColumn,
  groupTodosByColumn,
  isMailCard,
  isOrbitCard,
  isSessionCard,
  type KanbanBoard,
  type KanbanCard,
  type KanbanColumn,
  moveTargets,
  openTodosCount,
  shortTime,
  summaryLine,
  todoMoveTargets,
} from "../core/kanban";
import {
  canDropCard,
  isEditableTarget,
  todoTriageId,
} from "../core/kanban-triage";
import { canComplete, dueLabel, type OrbitCard } from "../core/orbit";
import {
  alertBanner,
  bindFieldError,
  resetBannerDedupe,
  statusBanner,
} from "../core/live-region";
import { OPEN_COLUMNS, type PainelArea } from "../core/painel";
import type { ProposalOverrides } from "../core/aba-dia";
import {
  PRIORITY_LABELS,
  formatDueLabel,
  todayIsoLocal,
  type TodoItem,
  type TodoPriority,
  type TodoProposal,
  type TodoShortcutSettings,
  type UpdateTaskInput,
} from "../core/tasks";
import { t } from "../i18n/runtime";
import {
  disclosureButton,
  h,
  labeledField,
  scrollableRegion,
  svg,
} from "../views/dom";
import { ICONS } from "../views/icons";
import { propostaBloco } from "./aba-dia";
import { itemActionLabel } from "./acessibilidade";
import { paneErrorView } from "./pane-error";

/** Teclas dos controles do cartão ficam nele; o Esc segue até o painel, que fecha o que está mais por fora. */
const pararTecla = (e: Event) => {
  if ((e as KeyboardEvent).key !== "Escape") e.stopPropagation();
};

export interface QuadroOpts {
  now?: number;
  todayIso?: string;
  boardState: AsyncPaneState<KanbanBoard>;
  /** Tarefas locais do Lumen integradas às colunas do quadro. */
  tasksState?: AsyncPaneState<TodoItem[]>;
  onRetryTasks?: () => void;
  /** Campo rápido "O que você precisa fazer?" + "Propor" (IA propõe, usuário confirma). */
  taskText?: string;
  taskThinking?: boolean;
  taskProposal?: TodoProposal | null;
  taskShortcuts?: TodoShortcutSettings | null;
  taskEditing?: boolean;
  taskError?: string;
  onTaskTyped?: (text: string) => void;
  onTaskPropose?: () => void;
  onTaskCreate?: (overrides?: ProposalOverrides) => void;
  onTaskEditProposal?: () => void;
  onTaskConfirmed?: (item: TodoItem) => void;
  onTaskDiscardProposal?: () => void;
  onToggleTask?: (item: TodoItem) => void;
  onSnoozeTask?: (item: TodoItem) => void;
  onTomorrowTask?: (item: TodoItem) => void;
  onMoveTask?: (item: TodoItem, to: KanbanColumn) => void;
  editingTaskId?: string | null;
  editingTaskSaving?: boolean;
  editingTaskError?: string;
  onOpenTask?: (item: TodoItem) => void;
  onSaveTask?: (input: UpdateTaskInput) => void;
  onCancelEditTask?: () => void;
  onOpenTaskInHub?: (item: TodoItem) => void;
  /** "Mostrar concluídas": a coluna Feito entra no fim. */
  showDone: boolean;
  /** Uma ação em andamento: os "Mover para…" ficam parados. */
  busy: boolean;
  /** O motivo de um "Mover" ou ação do Orbit que falhou sobre um quadro já carregado. */
  actionError?: string;
  /** Recarrega o quadro após falha inicial ou erro inline. */
  onRetry?: () => void;
  /** Cartão destacado ao abrir a aba a partir de "Abrir no quadro" em Meu dia. */
  highlightCardId?: string | null;
  /** Cartão focado na navegação por teclado da aba Quadro. */
  focusedCardId?: string | null;
  /** Os cartões do Orbit com data, hora e token de uso único (por id do cartão): só com eles há botões. */
  orbit?: Record<string, OrbitCard>;
  /** "Concluir" num cartão do Orbit: grava no Orbit pelo MCP dele. */
  orbitComplete?(card: OrbitCard): void;
  /** "Salvar prazo": data e hora (vazias tiram o prazo). */
  orbitReschedule?(card: OrbitCard, dueOn: string, dueTime: string): void;
  /** "Criar alarme": uma tarefa do Lumen com data e hora que avisa na ilha. */
  orbitRemind?(card: OrbitCard, dueOn: string, dueTime: string): void;
  /** Desenha o quadro de novo (abrir ou fechar o editor de prazo), podendo restaurar um foco específico. */
  redraw?(focusKey?: string): void;
  open(card: KanbanCard, area: PainelArea): void;
  move(card: KanbanCard, to: KanbanColumn): void;
  toggleDone(): void;
  onFocusCard?: (cardId: string) => void;
  onDragStateChange?: (dragging: boolean) => void;
}

/** A aba em que o cartão abre no painel; tarefa abre o editor inline no próprio Quadro e promessa permanece no Quadro. */
export function areaDoCartao(card: KanbanCard): PainelArea | null {
  if (isMailCard(card)) return card.mail ? "email" : null;
  if (isSessionCard(card)) return "agentes";
  if (card.kind === "conversa") return "whatsapp";
  if (card.kind === "tarefa") return "quadro";
  return null;
}

/** As colunas que a aba mostra: as abertas e, com "Mostrar concluídas", a Feito. */
export function colunasDoQuadro(showDone: boolean): KanbanColumn[] {
  return showDone ? [...OPEN_COLUMNS, "feito"] : [...OPEN_COLUMNS];
}

export function kindLabel(card: KanbanCard): string {
  if (isMailCard(card)) return t("E-mail");
  if (isSessionCard(card)) return t("Agent");
  if (isOrbitCard(card)) return "Orbit";
  if (card.kind === "tarefa") return t("Task");
  if (card.kind === "promessa") return t("Promise");
  return card.group ? t("Group chat") : "WhatsApp";
}

function moveMenu(
  card: KanbanCard,
  busy: boolean,
  onMove: (to: KanbanColumn) => void,
): HTMLElement {
  const select = h("select", {
    class: "pn-q-move",
    "aria-label": itemActionLabel(t("Move to…"), card.title),
  }) as HTMLSelectElement;
  select.append(h("option", { value: "", text: t("Move to…") }));
  for (const column of moveTargets(card))
    select.append(h("option", { value: column, text: columnTitle(column) }));
  select.disabled = busy;
  // O clique no menu não abre o cartão.
  select.addEventListener("click", (e) => e.stopPropagation());
  select.addEventListener("keydown", pararTecla);
  select.addEventListener("change", () => {
    const to = select.value as KanbanColumn;
    select.value = "";
    if (to) onMove(to);
  });
  return select;
}

interface CardTriageHooks {
  isFocused: boolean;
  isTabbable: boolean;
  onFocus: () => void;
  onDragStart: (event: Event, el: HTMLElement) => void;
  onDragEnd: () => void;
}

/** O editor de prazo aberto num cartão do Orbit (um por vez). Sobrevive ao redesenho do quadro. */
let orbitEdit: { id: string; dueOn: string; dueTime: string } | null = null;

/** Fecha o editor de prazo (depois de salvar ou quando o cartão some). */
export function fecharEditorOrbit(): void {
  orbitEdit = null;
}

/** "Concluir", "Prazo e alarme" e, aberto, data, hora, "Salvar prazo" e "Criar alarme" de um cartão do Orbit. */
function orbitFoot(
  card: KanbanCard,
  oc: OrbitCard,
  o: QuadroOpts,
): HTMLElement | null {
  if (oc.done) return null;
  const stop = (e: Event) => e.stopPropagation();
  const open = orbitEdit?.id === card.id;
  const due = dueLabel(oc);
  const editLabel = due ? "Prazo e alarme" : "Definir prazo";
  const focusPrefix = `quadro:orbit:${card.id}`;

  let form: HTMLElement | null = null;
  if (open && orbitEdit) {
    const draft = orbitEdit;
    const dateField = labeledField({
      label: t("Date"),
      fieldClass: "pn-field",
      labelClass: "pn-field-label",
      idPrefix: "pn-q-orbit-date",
      attrs: {
        type: "date",
        class: "pn-dia-edit-field",
        "data-focus-key": `${focusPrefix}:date`,
      },
    });
    const dateInput = dateField.control;
    dateInput.value = draft.dueOn;
    const timeField = labeledField({
      label: t("Time"),
      fieldClass: "pn-field",
      labelClass: "pn-field-label",
      idPrefix: "pn-q-orbit-time",
      attrs: {
        type: "time",
        class: "pn-dia-edit-field",
        "data-focus-key": `${focusPrefix}:time`,
      },
    });
    const timeInput = timeField.control;
    timeInput.value = draft.dueTime;
    timeInput.disabled = !dateInput.value;
    const alarmBtn = h("button", {
      type: "button",
      class: "pn-q-edit",
      "data-focus-key": `${focusPrefix}:alarm`,
      text: "Criar alarme",
      title: "Cria uma tarefa no Lumen que avisa na hora marcada",
      onclick: (e: Event) => {
        e.stopPropagation();
        o.orbitRemind?.(oc, dateInput.value, timeInput.value);
      },
      onkeydown: pararTecla,
    }) as HTMLButtonElement;
    const syncDraft = () => {
      draft.dueOn = dateInput.value;
      draft.dueTime = dateInput.value ? timeInput.value : "";
      timeInput.disabled = !dateInput.value;
      alarmBtn.disabled = o.busy || !dateInput.value || !timeInput.value;
    };
    dateInput.addEventListener("input", syncDraft);
    timeInput.addEventListener("input", syncDraft);
    for (const el of [dateInput, timeInput]) {
      el.addEventListener("click", stop);
      el.addEventListener("keydown", pararTecla);
    }
    syncDraft();
    const saveBtn = h("button", {
      type: "button",
      class: "pn-q-done",
      "data-focus-key": `${focusPrefix}:save`,
      text: "Salvar prazo",
      disabled: o.busy,
      onclick: (e: Event) => {
        e.stopPropagation();
        o.orbitReschedule?.(oc, dateInput.value, timeInput.value);
      },
      onkeydown: pararTecla,
    });
    form = h(
      "div",
      { class: "pn-q-orbit-edit" },
      h("div", { class: "pn-q-orbit-fields" }, dateField.el, timeField.el),
      h("div", { class: "pn-q-foot" }, alarmBtn, saveBtn),
      h("div", {
        class: "pn-small",
        text: "Data vazia tira o prazo. O alarme é um lembrete do Lumen; o Orbit só guarda o prazo.",
      }),
    );
  }

  const actions = h(
    "div",
    { class: "pn-q-foot" },
    canComplete(oc)
      ? h("button", {
          type: "button",
          class: "pn-q-done",
          "data-focus-key": `${focusPrefix}:done`,
          "aria-label": itemActionLabel(t("Mark done"), card.title),
          text: t("Mark done"),
          disabled: o.busy,
          onclick: (e: Event) => {
            e.stopPropagation();
            o.orbitComplete?.(oc);
          },
          onkeydown: pararTecla,
        })
      : null,
    disclosureButton({
      expanded: open,
      controls: form,
      controlsIdPrefix: "pn-q-orbit-edit",
      text: editLabel,
      label: itemActionLabel(editLabel, card.title),
      attrs: {
        class: "pn-q-edit",
        "data-focus-key": `${focusPrefix}:edit`,
        disabled: o.busy,
        onkeydown: pararTecla,
      },
      onClick: (e: Event) => {
        e.stopPropagation();
        orbitEdit = open
          ? null
          : { id: card.id, dueOn: oc.dueOn ?? "", dueTime: oc.dueTime ?? "" };
        o.redraw?.(open ? `${focusPrefix}:edit` : `${focusPrefix}:date`);
      },
    }),
  );
  if (!form) return actions;
  return h("div", { class: "pn-q-orbit-wrap" }, actions, form);
}

function cardView(
  card: KanbanCard,
  o: QuadroOpts,
  triage: CardTriageHooks,
): HTMLElement {
  const area = areaDoCartao(card);
  const summary =
    isMailCard(card) && card.mail
      ? `${card.mail.sender} · ${card.mail.subject}`
      : summaryLine(card);
  const body = h(
    "div",
    { class: "pn-q-main" },
    h(
      "div",
      { class: "pn-q-head" },
      h("span", {
        class: "pn-q-tag",
        "data-kind": card.kind,
        text: kindLabel(card),
      }),
      h("span", { class: "pn-q-when", text: shortTime(card.lastTs) }),
    ),
    h("div", { class: "pn-q-title", text: card.title }),
    summary ? h("div", { class: "pn-q-sum", text: summary }) : null,
  );
  // Com aba no painel, o cartão inteiro é um botão; sem aba (tarefa, promessa), só mostra.
  const main = area
    ? h(
        "button",
        {
          type: "button",
          class: "pn-q-open",
          title: t("Open"),
          onclick: () => o.open(card, area),
        },
        body,
      )
    : h("div", { class: "pn-q-open still" }, body);
  const highlighted = !!o.highlightCardId && card.id === o.highlightCardId;
  const orbitCard = isOrbitCard(card) ? (o.orbit?.[card.id] ?? null) : null;
  const readOnly = isOrbitCard(card);
  const done =
    !readOnly && OPEN_COLUMNS.includes(card.column)
      ? h("button", {
          type: "button",
          class: "pn-q-done",
          "aria-label": itemActionLabel(t("Mark done"), card.title),
          text: t("Mark done"),
          disabled: o.busy,
          onclick: (e: Event) => {
            e.stopPropagation();
            o.move(card, "feito");
          },
          onkeydown: pararTecla,
        })
      : null;
  const foot = orbitCard
    ? orbitFoot(card, orbitCard, o)
    : readOnly
      ? null
      : h(
          "div",
          { class: "pn-q-foot" },
          done,
          moveMenu(card, o.busy, (to) => o.move(card, to)),
        );
  const classes = ["pn-q-card"];
  if (highlighted) classes.push("pn-q-card-highlight");
  if (triage.isFocused) classes.push("pn-q-card-focused");
  const el = h(
    "div",
    {
      class: classes.join(" "),
      "data-card-id": card.id,
      "data-status": card.status,
      tabindex: triage.isTabbable ? "0" : "-1",
      draggable: readOnly ? "false" : "true",
    },
    main,
    foot,
  );
  el.addEventListener("focus", () => triage.onFocus());
  el.addEventListener("focusin", () => triage.onFocus());
  el.addEventListener("dragstart", (event) => {
    if (readOnly || o.busy || isEditableTarget(event.target)) {
      event.preventDefault();
      return;
    }
    triage.onDragStart(event, el);
  });
  el.addEventListener("dragend", () => triage.onDragEnd());
  return el;
}

const TASK_PRIORITIES: readonly TodoPriority[] = [
  "low",
  "normal",
  "high",
  "urgent",
];

function todoInlineEditor(item: TodoItem, o: QuadroOpts): HTMLElement {
  const titleField = labeledField({
    label: t("Title"),
    fieldClass: "pn-field",
    labelClass: "pn-field-label",
    idPrefix: "pn-q-task-title",
    attrs: {
      type: "text",
      class: "pn-dia-edit-input",
      value: item.text,
      spellcheck: "false",
    },
  });
  const titleInput = titleField.control;
  titleInput.value = item.text;
  const dateField = labeledField({
    label: t("Date"),
    fieldClass: "pn-field",
    labelClass: "pn-field-label",
    idPrefix: "pn-q-task-date",
    attrs: {
      type: "date",
      class: "pn-dia-edit-field",
      value: item.due_date ?? "",
    },
  });
  const dateInput = dateField.control;
  dateInput.value = item.due_date ?? "";
  const timeField = labeledField({
    label: t("Time"),
    fieldClass: "pn-field",
    labelClass: "pn-field-label",
    idPrefix: "pn-q-task-time",
    attrs: {
      type: "time",
      class: "pn-dia-edit-field",
      value: item.due_date ? (item.due_time ?? "") : "",
    },
  });
  const timeInput = timeField.control;
  timeInput.value = item.due_date ? (item.due_time ?? "") : "";
  timeInput.disabled = !dateInput.value;

  const priorityField = labeledField({
    tag: "select",
    label: "Prioridade",
    fieldClass: "pn-field",
    labelClass: "pn-field-label",
    idPrefix: "pn-q-task-priority",
    attrs: { class: "pn-dia-edit-field" },
    children: TASK_PRIORITIES.map((p) => {
      const opt = h("option", {
        value: p,
        text: PRIORITY_LABELS[p],
      }) as HTMLOptionElement;
      if (p === item.priority) opt.selected = true;
      return opt;
    }),
  });
  const prioritySelect = priorityField.control;
  prioritySelect.value = item.priority;

  const saveBtn = h(
    "button",
    {
      type: "button",
      class: "pn-btn primary",
      onclick: () => {
        const text = titleInput.value.trim();
        if (!text || o.editingTaskSaving) return;
        const dueDate = dateInput.value.trim() || null;
        const dueTime =
          dueDate && timeInput.value.trim() ? timeInput.value.trim() : null;
        o.onSaveTask?.({
          id: item.id,
          text,
          due_date: dueDate,
          due_time: dueTime,
          priority: prioritySelect.value as TodoPriority,
        });
      },
    },
    h("span", { text: t("Save") }),
  ) as HTMLButtonElement;
  const syncDisabled = () => {
    saveBtn.disabled = !!o.editingTaskSaving || titleInput.value.trim() === "";
  };
  syncDisabled();
  titleInput.addEventListener("input", syncDisabled);
  dateInput.addEventListener("change", () => {
    timeInput.disabled = !dateInput.value;
    if (!dateInput.value) timeInput.value = "";
  });
  const cancelBtn = h(
    "button",
    {
      type: "button",
      class: "pn-btn plain",
      onclick: () => o.onCancelEditTask?.(),
    },
    h("span", { text: t("Cancel") }),
  );
  const hubBtn = o.onOpenTaskInHub
    ? h(
        "button",
        {
          type: "button",
          class: "pn-btn plain pn-dia-edit-hub",
          onclick: () => o.onOpenTaskInHub?.(item),
        },
        h("span", { text: "Abrir no Hub" }),
      )
    : null;

  return h(
    "div",
    { class: "pn-dia-task-editor pn-q-task-editor", "data-task-id": item.id },
    titleField.el,
    h(
      "div",
      { class: "pn-dia-task-editor-grid" },
      dateField.el,
      timeField.el,
      priorityField.el,
    ),
    o.editingTaskError
      ? bindFieldError(titleInput, o.editingTaskError, {
          class: "pn-error",
          dedupeKey: `painel-quadro-edit-err:${item.id}`,
        })
      : null,
    h("div", { class: "pn-dia-task-editor-acts" }, saveBtn, cancelBtn, hubBtn),
  );
}

function todoMoveMenu(
  item: TodoItem,
  todayIso: string,
  busy: boolean,
  onMove: (to: KanbanColumn) => void,
): HTMLElement {
  const select = h("select", {
    class: "pn-q-move",
    "aria-label": itemActionLabel(t("Move to…"), item.text),
  }) as HTMLSelectElement;
  select.append(h("option", { value: "", text: t("Move to…") }));
  for (const column of todoMoveTargets(item, todayIso)) {
    select.append(h("option", { value: column, text: columnTitle(column) }));
  }
  select.disabled = busy;
  select.addEventListener("click", (e) => e.stopPropagation());
  select.addEventListener("keydown", pararTecla);
  select.addEventListener("change", () => {
    const to = select.value as KanbanColumn;
    select.value = "";
    if (to) onMove(to);
  });
  return select;
}

interface TodoDragHooks {
  isFocused: boolean;
  isTabbable: boolean;
  onFocus: () => void;
  onDragStart: (event: Event, el: HTMLElement) => void;
  onDragEnd: () => void;
}

function todoCardView(
  item: TodoItem,
  o: QuadroOpts,
  now: number,
  drag: TodoDragHooks,
): HTMLElement {
  const triageId = todoTriageId(item.id);
  const highlighted = Boolean(
    o.highlightCardId && o.highlightCardId === triageId,
  );
  const isEditing = o.editingTaskId === item.id;
  const dueText = formatDueLabel(item, new Date(now));
  const todayIso = o.todayIso ?? todayIsoLocal(new Date(now));
  const isOverdue = !item.done && !!item.due_date && item.due_date < todayIso;
  const checkLabel = itemActionLabel(
    item.done ? "Reabrir" : t("Mark done"),
    item.text,
  );
  const checkBtn = h(
    "button",
    {
      type: "button",
      class: item.done ? "pn-check checked" : "pn-check",
      "aria-label": checkLabel,
      "aria-pressed": String(item.done),
      title: checkLabel,
      onclick: (e: Event) => {
        e.stopPropagation();
        o.onToggleTask?.(item);
      },
    },
    svg(ICONS.check, 12, { stroke: 2.6 }),
  );
  const classes = ["pn-q-card", "pn-q-task-card"];
  if (item.done) classes.push("is-done");
  if (isEditing) classes.push("is-editing");
  if (highlighted) classes.push("pn-q-card-highlight");
  if (drag.isFocused) classes.push("pn-q-card-focused");
  const showQuickActions = !item.done && (o.onSnoozeTask || o.onTomorrowTask);
  const showFoot = Boolean(showQuickActions || o.onMoveTask);
  const cardEl = h(
    "div",
    {
      class: classes.join(" "),
      "data-card-id": triageId,
      "data-task-id": item.id,
      "data-kind": "tarefa",
      tabindex: drag.isTabbable ? "0" : "-1",
      draggable: isEditing ? "false" : "true",
    },
    h(
      "div",
      { class: "pn-q-task-top" },
      checkBtn,
      h(
        "button",
        {
          type: "button",
          class: "pn-q-task-title",
          "aria-expanded": String(isEditing),
          onclick: () => o.onOpenTask?.(item),
        },
        h("span", { text: item.text }),
      ),
    ),
    h(
      "div",
      { class: "pn-q-task-meta" },
      h("span", {
        class: isOverdue ? "pn-q-due overdue" : "pn-q-due",
        text: dueText,
      }),
      item.priority !== "normal"
        ? h("span", {
            class: `pn-q-prio prio-${item.priority}`,
            text: PRIORITY_LABELS[item.priority],
          })
        : null,
    ),
    showFoot
      ? h(
          "div",
          { class: "pn-q-foot pn-q-task-foot" },
          !item.done && o.onSnoozeTask
            ? h(
                "button",
                {
                  type: "button",
                  class: "pn-btn plain pn-q-task-act",
                  "aria-label": itemActionLabel(t("Postpone 1 h"), item.text),
                  onclick: () => o.onSnoozeTask?.(item),
                },
                h("span", { text: t("Postpone 1 h") }),
              )
            : null,
          !item.done && o.onTomorrowTask
            ? h(
                "button",
                {
                  type: "button",
                  class: "pn-btn plain pn-q-task-act",
                  "aria-label": itemActionLabel(t("Tomorrow"), item.text),
                  onclick: () => o.onTomorrowTask?.(item),
                },
                h("span", { text: t("Tomorrow") }),
              )
            : null,
          o.onMoveTask
            ? todoMoveMenu(item, todayIso, o.busy, (to) =>
                o.onMoveTask?.(item, to),
              )
            : null,
        )
      : null,
    isEditing ? todoInlineEditor(item, o) : null,
  );
  cardEl.addEventListener("focus", () => drag.onFocus());
  cardEl.addEventListener("focusin", () => drag.onFocus());
  cardEl.addEventListener("dragstart", (event) => {
    if (o.busy || isEditing || isEditableTarget(event.target)) {
      event.preventDefault();
      return;
    }
    drag.onDragStart(event, cardEl);
  });
  cardEl.addEventListener("dragend", () => drag.onDragEnd());
  return cardEl;
}

function emptyTasksState(onCreate: () => void): HTMLElement {
  return h(
    "div",
    { class: "pn-q-empty-state" },
    h(
      "span",
      { class: "pn-q-empty-icon", "aria-hidden": true },
      svg(ICONS.clipboardList, 28, { stroke: 1.6 }),
    ),
    h("div", { class: "pn-q-empty-title", text: "Nenhuma tarefa pendente" }),
    h("div", {
      class: "pn-q-empty-sub",
      text: "Tudo pronto por aqui! Que tal criar algo novo?",
    }),
    h(
      "button",
      {
        type: "button",
        class: "pn-btn pn-q-empty-cta",
        onclick: onCreate,
      },
      h("span", { text: "+ Criar tarefa" }),
    ),
  );
}

function tasksCaptureBar(
  o: QuadroOpts,
  openCount: number,
  inputRef: { current: HTMLInputElement | null },
  now: number,
): HTMLElement | null {
  if (!o.tasksState && !o.onTaskPropose) return null;
  const text = o.taskText ?? "";
  const input = h("input", {
    type: "text",
    class: "pn-dia-input pn-q-task-input",
    value: text,
    placeholder: t("What do you need to do?"),
    "aria-label": t("New task"),
    spellcheck: "false",
  }) as HTMLInputElement;
  inputRef.current = input;
  const proposeBtn = h(
    "button",
    {
      type: "button",
      class: "pn-btn primary pn-q-propose",
      onclick: () => o.onTaskPropose?.(),
    },
    h("span", { text: t("Propose") }),
  ) as HTMLButtonElement;
  proposeBtn.disabled = !!o.taskThinking || text.trim() === "";
  input.addEventListener("input", () => {
    const val = input.value;
    o.onTaskTyped?.(val);
    proposeBtn.disabled = !!o.taskThinking || val.trim() === "";
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!proposeBtn.disabled) o.onTaskPropose?.();
    }
  });

  const head = h(
    "div",
    { class: "pn-q-tasks-head" },
    h("h2", { class: "pn-q-tasks-title", text: t("Tasks") }),
    openCount > 0
      ? h("span", { class: "pn-q-count", text: String(openCount) })
      : null,
    h(
      "button",
      {
        type: "button",
        class: "pn-btn plain pn-q-tasks-all",
        onclick: () => void Bridge.openSettingsWindow("tasks"),
      },
      h("span", { text: t("See all") }),
    ),
  );
  const errorRow =
    o.tasksState?.status === "error"
      ? h(
          "div",
          { class: "pn-q-error-inline" },
          alertBanner({
            tag: "span",
            class: "pn-small pn-q-error",
            text: o.tasksState.message,
            dedupeKey: "painel-quadro-tasks-err",
          }),
          o.onRetryTasks
            ? h(
                "button",
                {
                  type: "button",
                  class: "pn-btn plain pn-q-retry",
                  onclick: () => o.onRetryTasks?.(),
                },
                h("span", { text: t("Retry") }),
              )
            : null,
        )
      : null;

  const proposalEls = o.onTaskCreate
    ? propostaBloco({
        now,
        pensando: !!o.taskThinking,
        erro: o.taskError ?? "",
        proposta: o.taskProposal ?? null,
        shortcuts: o.taskShortcuts ?? null,
        editing: o.taskEditing,
        onEdit: o.onTaskEditProposal,
        create: (overrides) => o.onTaskCreate?.(overrides),
        onConfirmed: o.onTaskConfirmed,
        discard: () => o.onTaskDiscardProposal?.(),
      })
    : [];

  return h(
    "section",
    { class: "pn-q-tasks", "aria-label": t("Tasks") },
    head,
    h("div", { class: "pn-q-task-bar" }, input, proposeBtn),
    errorRow,
    ...proposalEls,
  );
}

export function abaQuadro(o: QuadroOpts): HTMLElement {
  const now = o.now ?? Date.now();
  const todayIso = o.todayIso ?? todayIsoLocal(new Date(now));
  const board = o.boardState.status === "ready" ? o.boardState.data : null;
  const groups = groupByColumn(board?.cards ?? []);
  const taskItems = o.tasksState?.status === "ready" ? o.tasksState.data : [];
  const todoGroups = groupTodosByColumn(taskItems, todayIso);
  const openTasks = openTodosCount(taskItems);
  const cols = colunasDoQuadro(o.showDone);
  const note = board ? brainNote(board) : null;
  const doneCount = groups.feito.length + todoGroups.feito.length;
  const actionError = o.actionError ?? "";
  const taskInputRef: { current: HTMLInputElement | null } = { current: null };
  let draggingCard: KanbanCard | null = null;
  let draggingTodo: TodoItem | null = null;
  let draggingEl: HTMLElement | null = null;
  const dropZones: Array<{ el: HTMLElement; col: KanbanColumn }> = [];
  const cardEls = new Map<string, HTMLElement>();

  const canDropCurrent = (col: KanbanColumn): boolean => {
    if (draggingCard) return canDropCard(draggingCard, col);
    if (draggingTodo) return canDropTodo(draggingTodo, col, todayIso);
    return false;
  };

  const clearDrag = (notifyEnd: boolean) => {
    if (draggingEl) {
      draggingEl.classList.remove("pn-q-card-dragging");
      draggingEl = null;
    }
    for (const zone of dropZones) {
      zone.el.classList.remove("pn-q-drop-valid");
      zone.el.classList.remove("pn-q-drop-over");
    }
    const wasDragging = draggingCard !== null || draggingTodo !== null;
    draggingCard = null;
    draggingTodo = null;
    if (notifyEnd && wasDragging) o.onDragStateChange?.(false);
  };

  const wireDrop = (el: HTMLElement, col: KanbanColumn) => {
    dropZones.push({ el, col });
    el.addEventListener("dragover", (event) => {
      const dt = (event as DragEvent).dataTransfer;
      if (!canDropCurrent(col)) {
        if (dt) dt.dropEffect = "none";
        el.classList.remove("pn-q-drop-over");
        return;
      }
      event.preventDefault();
      if (dt) dt.dropEffect = "move";
      el.classList.add("pn-q-drop-over");
    });
    el.addEventListener("dragleave", (event) => {
      const related = (event as DragEvent).relatedTarget as Node | null;
      if (related && el.contains?.(related)) return;
      el.classList.remove("pn-q-drop-over");
    });
    el.addEventListener("drop", (event) => {
      event.preventDefault();
      const card = draggingCard;
      const todo = draggingTodo;
      clearDrag(true);
      if (card && canDropCard(card, col)) {
        o.move(card, col);
      } else if (todo && canDropTodo(todo, col, todayIso)) {
        o.onMoveTask?.(todo, col);
      }
    });
  };

  const showDoneBtn = h(
    "button",
    {
      type: "button",
      class: o.showDone ? "pn-chip on" : "pn-chip",
      "aria-pressed": o.showDone ? "true" : "false",
      onclick: o.toggleDone,
    },
    h("span", {
      text:
        doneCount > 0
          ? `${t("Show finished")} · ${doneCount}`
          : t("Show finished"),
    }),
  );
  wireDrop(showDoneBtn, "feito");

  const fullBoardBtn = h(
    "button",
    {
      type: "button",
      class: "pn-btn plain",
      onclick: () => void Bridge.openSettingsWindow("kanban"),
    },
    h("span", { text: t("Full board") }),
  );

  const captureSection = tasksCaptureBar(o, openTasks, taskInputRef, now);

  if (o.boardState.status === "loading") {
    resetBannerDedupe("painel-quadro-err", "assertive");
    resetBannerDedupe("painel-quadro-action-err", "assertive");
    const bar = h(
      "div",
      { class: "pn-q-bar" },
      h("div", { class: "pn-q-bar-actions" }, showDoneBtn, fullBoardBtn),
    );
    return h(
      "div",
      { class: "pn-quadro" },
      captureSection,
      bar,
      h(
        "div",
        { class: "pn-q-state" },
        statusBanner({
          class: "pn-empty",
          text: t("Loading…"),
          dedupeKey: "painel-quadro-loading",
        }),
      ),
    );
  }

  if (o.boardState.status === "error") {
    resetBannerDedupe("painel-quadro-action-err", "assertive");
    const bar = h(
      "div",
      { class: "pn-q-bar" },
      h("div", { class: "pn-q-bar-actions" }, showDoneBtn, fullBoardBtn),
    );
    return h(
      "div",
      { class: "pn-quadro" },
      captureSection,
      bar,
      h(
        "div",
        { class: "pn-q-state" },
        paneErrorView({
          message: o.boardState.message,
          onRetry: () => o.onRetry?.(),
          secondary: {
            label: t("Full board"),
            onClick: () => void Bridge.openSettingsWindow("kanban"),
          },
          dedupeKey: "painel-quadro-err",
        }),
      ),
    );
  }

  resetBannerDedupe("painel-quadro-err", "assertive");
  if (!actionError) resetBannerDedupe("painel-quadro-action-err", "assertive");
  const bar = h(
    "div",
    { class: "pn-q-bar" },
    note ? h("span", { class: "pn-small", text: note }) : null,
    actionError
      ? h(
          "div",
          { class: "pn-q-error-inline" },
          alertBanner({
            tag: "span",
            class: "pn-small pn-q-error",
            text: actionError,
            dedupeKey: "painel-quadro-action-err",
          }),
          o.onRetry
            ? h(
                "button",
                {
                  type: "button",
                  class: "pn-btn plain pn-q-retry",
                  onclick: () => o.onRetry?.(),
                },
                h("span", { text: t("Retry") }),
              )
            : null,
        )
      : null,
    h("div", { class: "pn-q-bar-actions" }, showDoneBtn, fullBoardBtn),
  );
  const columns = scrollableRegion(
    h("div", {
      class: "pn-q-cols",
      style: `--cols: ${cols.length}`,
    }),
    t("Board"),
  );

  const visibleIds: string[] = [];
  for (const column of cols) {
    for (const item of todoGroups[column]) {
      visibleIds.push(todoTriageId(item.id));
    }
    for (const card of groups[column]) visibleIds.push(card.id);
  }
  const activeFocusId =
    o.focusedCardId && visibleIds.includes(o.focusedCardId)
      ? o.focusedCardId
      : null;
  const tabbableId = activeFocusId ?? visibleIds[0] ?? null;

  const markFocused = (cardId: string) => {
    for (const [id, el] of cardEls) {
      el.classList.toggle("pn-q-card-focused", id === cardId);
      el.setAttribute("tabindex", id === cardId ? "0" : "-1");
    }
    o.onFocusCard?.(cardId);
  };

  let highlightedEl: HTMLElement | null = null;
  let totalVisibleItems = 0;
  for (const column of cols) {
    const cards = groups[column];
    const todos = todoGroups[column];
    const colCount = cards.length + todos.length;
    totalVisibleItems += colCount;
    const list = scrollableRegion(
      h("div", { class: "pn-q-list" }),
      columnTitle(column),
    );
    if (colCount === 0)
      list.append(h("div", { class: "pn-empty", text: t("Nothing here") }));
    for (const item of todos) {
      const triageId = todoTriageId(item.id);
      const el = todoCardView(item, o, now, {
        isFocused: triageId === activeFocusId,
        isTabbable: triageId === tabbableId,
        onFocus: () => markFocused(triageId),
        onDragStart: (event, cardEl) => {
          draggingCard = null;
          draggingTodo = item;
          draggingEl = cardEl;
          cardEl.classList.add("pn-q-card-dragging");
          const dt = (event as DragEvent).dataTransfer;
          if (dt) {
            dt.effectAllowed = "move";
            dt.setData?.("text/plain", triageId);
          }
          for (const zone of dropZones) {
            zone.el.classList.toggle(
              "pn-q-drop-valid",
              canDropTodo(item, zone.col, todayIso),
            );
            zone.el.classList.remove("pn-q-drop-over");
          }
          o.onDragStateChange?.(true);
        },
        onDragEnd: () => clearDrag(true),
      });
      cardEls.set(triageId, el);
      if (o.highlightCardId && triageId === o.highlightCardId) {
        highlightedEl = el;
      }
      list.append(el);
    }
    for (const card of cards) {
      const el = cardView(card, o, {
        isFocused: card.id === activeFocusId,
        isTabbable: card.id === tabbableId,
        onFocus: () => markFocused(card.id),
        onDragStart: (event, cardEl) => {
          draggingCard = card;
          draggingEl = cardEl;
          cardEl.classList.add("pn-q-card-dragging");
          const dt = (event as DragEvent).dataTransfer;
          if (dt) {
            dt.effectAllowed = "move";
            dt.setData?.("text/plain", card.id);
          }
          for (const zone of dropZones) {
            zone.el.classList.toggle(
              "pn-q-drop-valid",
              canDropCard(card, zone.col),
            );
            zone.el.classList.remove("pn-q-drop-over");
          }
          o.onDragStateChange?.(true);
        },
        onDragEnd: () => clearDrag(true),
      });
      cardEls.set(card.id, el);
      if (o.highlightCardId && card.id === o.highlightCardId) {
        highlightedEl = el;
      }
      list.append(el);
    }
    const section = h(
      "section",
      {
        class: "pn-pane pn-q-col",
        "data-column": column,
        "aria-label": columnTitle(column),
      },
      h(
        "div",
        { class: "pn-q-col-head" },
        h("h2", { tabindex: "-1", text: columnTitle(column) }),
        h("span", { class: "pn-q-count", text: String(colCount) }),
      ),
      list,
    );
    wireDrop(section, column);
    columns.append(section);
  }
  if (highlightedEl) {
    const target = highlightedEl;
    queueMicrotask(() => target.scrollIntoView?.({ block: "nearest" }));
  }
  const boardBody =
    o.tasksState?.status === "ready" &&
    openTasks === 0 &&
    totalVisibleItems === 0
      ? emptyTasksState(() => taskInputRef.current?.focus())
      : columns;
  return h("div", { class: "pn-quadro" }, captureSection, bar, boardBody);
}
