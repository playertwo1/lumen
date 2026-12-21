// A aba Meu dia do painel grande: central operacional em duas colunas. À esquerda, "Precisa de você"
// (permissão embutida + conversas, e-mails, propostas e pendências do quadro), "Pauta de hoje" (AP01.2:
// cada item com "Abrir" para a fonte) e "Em andamento" (agentes ativos/recém-concluídos + agenda de hoje);
// à direita, o cartão Tarefas com o campo inline de nova tarefa (e a proposta) no topo e a lista de
// tarefas que rola embaixo.
// A proposta de tarefa (`propostaBloco`) é a mesma que as conversas e os e-mails usam.
// Quem decide o que cada bloco mostra é src/core/aba-dia.ts; aqui só se desenha, com textContent. Nada é
// gravado daqui: cada clique chama o que o painel passa (os comandos de tarefas ficam em painel.ts).

import { h, labeledField, scrollableRegion, svg } from "../views/dom";
import { itemActionLabel, paneHead, sectionHeading } from "./acessibilidade";
import {
  alertBanner,
  bindFieldError,
  clearFieldError,
  resetBannerDedupe,
  statusBanner,
} from "../core/live-region";
import { ICONS } from "../views/icons";
import { createProposalEditor } from "../views/tasks";
import { Bridge } from "../core/bridge";
import type { HistorySession } from "../core/agent-usage";
import { IlhaBridge, eventTime, type IslandEvent } from "../core/ilha-info";
import type { KanbanCard } from "../core/kanban";
import type { AgentRow } from "../core/painel";
import {
  PRIORITY_LABELS,
  type TodoItem,
  type TodoPriority,
  type TodoProposal,
  type TodoShortcutSettings,
  type UpdateTaskInput,
} from "../core/tasks";
import {
  LIMITE_PRECISA,
  acaoDaPauta,
  cobrarDaPauta,
  destaqueLabel,
  filtrarPrecisa,
  linhaDaTarefa,
  prazoDaProposta,
  propostaAmbigua,
  validarRespostaPergunta,
  type AgenteEmAndamento,
  type AgendaHoje,
  type AgendaState,
  type CampoPergunta,
  type FiltroPrecisa,
  type FontePauta,
  type ItemPautaDia,
  type ItemPrecisa,
  type PautaDia,
  type PerguntaPendente,
  type ProposalOverrides,
} from "../core/aba-dia";
import { shortClock } from "../core/vigia";
import { t } from "../i18n/i18n";
import type { AsyncPaneState } from "../core/async-pane";
import type { PreparedActionView, SourceFilter } from "../core/esperando-voce";
import { buildEsperandoVoceQueue } from "../views/esperando-voce";
import { paneErrorView } from "./pane-error";

const ICON_ALERT =
  "M12 9v3.5m0 3.5h.01M10.3 4.6 3.2 17a2 2 0 0 0 1.7 3h14.2a2 2 0 0 0 1.7-3L13.7 4.6a2 2 0 0 0-3.4 0z";
const ICON_BOLT = "M13 2 4 14h7l-1 8 9-12h-7l1-8z";

export interface DiaTabOptions {
  /** O relógio da ilha (ms): a contagem do destaque e as datas das tarefas saem dele. */
  now: number;
  agenda: AgendaHoje;
  agendaState: AgendaState;
  /** O cartão de permissão embutido no topo de "Precisa de você", quando há `State.pendingApproval`. */
  permissaoCard: HTMLElement | null;
  /** Os itens acionáveis de "Precisa de você" (conversas, e-mails, propostas, quadro, agentes em espera). */
  precisa: ItemPrecisa[];
  /** Filtro de categoria ativo em "Precisa de você" ("all" = Tudo). */
  needsFilter?: FiltroPrecisa;
  /** Se "Precisa de você" está expandido além do limite inicial de 3 itens. */
  needsExpanded?: boolean;
  onNeedsFilter?: (filter: FiltroPrecisa) => void;
  onNeedsToggleExpand?: () => void;
  /** A pauta de hoje (AP01.2): loading, ready ou error. Sem ela, o bloco não aparece. */
  pauta?: AsyncPaneState<PautaDia>;
  /** Fila unificada "Esperando você" (ações preparadas de e-mail, promessas, vigias e checagens). */
  esperando?: AsyncPaneState<PreparedActionView[]>;
  esperandoFilter?: SourceFilter;
  esperandoFeedback?: string | null;
  esperandoBusy?: ReadonlySet<string>;
  retryEsperando?: () => void;
  onEsperandoFilter?: (filter: SourceFilter) => void;
  onEsperandoExecute?: (
    item: PreparedActionView,
    draftOverride?: string,
  ) => void;
  onEsperandoDismiss?: (item: PreparedActionView) => void;
  onEsperandoSnooze?: (
    item: PreparedActionView,
    durationMs: number,
    feedback: string,
  ) => void;
  onEsperandoReprepare?: (item: PreparedActionView) => void;
  onEsperandoAskLumen?: (item: PreparedActionView) => void;
  onEsperandoConfirmTask?: (
    item: PreparedActionView,
    input: { text: string; due_date: string | null },
  ) => Promise<void>;
  retryPauta?: () => void;
  /** "Abrir" de um item da pauta: leva à tarefa, ao compromisso ou à conversa (ver `acaoDaPauta`). */
  openPauta?: (item: ItemPautaDia) => void;
  /** "Cobrar" de um item aguardando resposta: cria rascunho no WhatsApp ou no e-mail pessoal, sem enviar. */
  cobrarPauta?: (item: ItemPautaDia) => void;
  /** As sessões de agentes em execução ou recém-concluídas, exibidas em "Em andamento". */
  agentes: AgenteEmAndamento[];
  /** As tarefas atrasadas, de hoje e sem data (lidas ao abrir o painel): loading, ready ou error. */
  tarefas: AsyncPaneState<{
    atrasadas: TodoItem[];
    hoje: TodoItem[];
    semData: TodoItem[];
  }>;
  /** Tenta ler as tarefas locais novamente quando a leitura falhou. */
  retryTasks?: () => void;
  /** O texto do campo "Nova tarefa", a proposta na tela e se o modelo ainda pensa nela. */
  texto: string;
  pensando: boolean;
  proposta: TodoProposal | null;
  /** Atalhos de data/hora do usuário para o editor embutido da proposta. */
  shortcuts?: TodoShortcutSettings | null;
  /** Quando o usuário escolhe editar uma proposta não ambígua inline. */
  editing?: boolean;
  /** O motivo de uma proposta ou criação que não deu certo, em palavras ("" quando nada falhou). */
  erro: string;
  typed(text: string): void;
  propose(): void;
  create(overrides?: ProposalOverrides): void;
  onEdit?: () => void;
  onConfirmed?: (item: TodoItem) => void;
  discard(): void;
  done(item: TodoItem): void;
  snooze(item: TodoItem): void;
  tomorrow(item: TodoItem): void;
  openTask(item: TodoItem): void;
  editingTaskId?: string | null;
  editingTaskSaving?: boolean;
  editingTaskError?: string;
  extraEditingTask?: TodoItem | null;
  saveTask?: (input: UpdateTaskInput) => void;
  cancelEditTask?: () => void;
  openTaskInHub?: (item: TodoItem) => void;
  rescheduleOverdue(): void;
  openPrecisa(item: ItemPrecisa): void;
  completePrecisaQuadro?: (item: ItemPrecisa) => void;
  questionBusy?: ReadonlySet<string>;
  questionReply?: { question: string; text: string } | null;
  dismissQuestionReply?: () => void;
  openChat?: () => void;
  answerQuestion?: (
    question: PerguntaPendente,
    answer: Record<string, unknown> | string,
  ) => void;
  cancelQuestion?: (questionId: string) => void;
  openAgente(row: AgentRow): void;
  openRecent?: (session: HistorySession) => void;
  openDelegated?: (card: KanbanCard) => void;
  openAgentsToday?: () => void;
}

/** O que a proposta de tarefa precisa para aparecer: o relógio, o estado do modelo, e as ações do cartão. */
export interface PropostaOpts {
  now: number;
  pensando: boolean;
  erro: string;
  proposta: TodoProposal | null;
  shortcuts?: TodoShortcutSettings | null;
  editing?: boolean;
  onEdit?: () => void;
  create(overrides?: ProposalOverrides): void;
  onConfirmed?: (item: TodoItem) => void;
  discard(): void;
}

/** Abre uma página do Hub em Ajustes (os ids estão em src/hub/shell.ts). */
function openPage(page: string) {
  void Bridge.openSettingsWindow(page);
}

function empty(text: string): HTMLElement {
  return h("div", { class: "pn-empty", text });
}

function button(
  label: string,
  run: () => void,
  kind: "primary" | "plain" = "plain",
  ariaLabel?: string,
): HTMLButtonElement {
  return h(
    "button",
    {
      type: "button",
      class: `pn-btn ${kind}`,
      "aria-label": ariaLabel,
      onclick: run,
    },
    h("span", { text: label }),
  ) as HTMLButtonElement;
}

function group(title: string, action?: HTMLElement | null): HTMLElement {
  const heading = sectionHeading(title);
  if (!action) return heading;
  return h("div", { class: "pn-dia-group-head" }, heading, action);
}

function pane(
  title: string,
  icon: string,
  ...children: (HTMLElement | null)[]
): HTMLElement {
  const el = h("div", { class: "pn-pane pn-list" }, paneHead(title, icon));
  for (const c of children) if (c) el.append(c);
  return el;
}

/** Um compromisso: a hora, o título e, no destaque, a contagem; "Entrar" quando tem link de reunião. */
function eventRow(e: IslandEvent, on: boolean, now: number): HTMLElement {
  const link = e.link;
  const joinLabel = t("Join");
  return h(
    "div",
    { class: on ? "pn-dia-row on" : "pn-dia-row" },
    h("span", { class: "pn-step-at", text: eventTime(e) }),
    h(
      "div",
      { class: "pn-row-text" },
      h("div", { class: "pn-row-title", text: e.title }),
      on
        ? h("div", { class: "pn-row-sub", text: destaqueLabel(e, now) })
        : null,
    ),
    link
      ? button(
          joinLabel,
          () => void IlhaBridge.join(link),
          "plain",
          itemActionLabel(joinLabel, e.title),
        )
      : null,
  );
}

function filterLabel(id: FiltroPrecisa): string {
  switch (id) {
    case "all":
      return t("All");
    case "pergunta":
      return "Perguntas";
    case "conversa":
      return t("Conversations");
    case "email":
      return t("E-mails");
    case "proposta":
      return t("Helpers");
    case "quadro":
      return t("Board");
    case "agente":
      return t("Agents");
  }
}

interface QuestionFieldControlResult {
  el: HTMLElement;
  ariaTargets: Element[];
  focusTarget: HTMLElement;
}

const BLOCKED_ARIA_DISABLED_KEYS = new Set([
  " ",
  "Spacebar",
  "Enter",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

function questionFieldControl(
  questionId: string,
  field: CampoPergunta,
  values: Record<string, unknown>,
  disabled: boolean,
  onEdit: (fieldId: string) => void,
): QuestionFieldControlResult {
  if (field.tipo === "escolha_multipla") {
    const selected = new Set<string>();
    const checkboxes: HTMLInputElement[] = [];
    const opts = h(
      "div",
      { class: "pn-dia-q-checks" },
      ...(field.opcoes ?? []).map((opt, idx) => {
        const input = h("input", {
          type: "checkbox",
          value: opt,
          "data-field-id": field.id,
          "data-focus-key": `dia:question:${questionId}:field:${field.id}:opt:${idx}`,
          ...(disabled ? { "aria-disabled": "true" } : {}),
        }) as HTMLInputElement;
        let lastChecked = Boolean(input.checked);
        checkboxes.push(input);
        input.addEventListener("click", (e) => {
          if (disabled) {
            e.preventDefault();
            input.checked = lastChecked;
          }
        });
        input.addEventListener("keydown", (e) => {
          if (disabled && BLOCKED_ARIA_DISABLED_KEYS.has(e.key)) {
            e.preventDefault();
          }
        });
        input.addEventListener("change", (e) => {
          if (disabled) {
            e.preventDefault();
            input.checked = lastChecked;
            return;
          }
          lastChecked = Boolean(input.checked);
          if (input.checked) selected.add(opt);
          else selected.delete(opt);
          values[field.id] = [...selected];
          onEdit(field.id);
        });
        return h(
          "label",
          { class: "pn-dia-q-check" },
          input,
          h("span", { text: opt }),
        );
      }),
    );
    values[field.id] = [];
    const fieldset = h(
      "fieldset",
      { class: "pn-dia-q-field", "data-field-id": field.id },
      h("legend", { class: "pn-dia-q-label", text: field.rotulo }),
      opts,
    );
    return {
      el: fieldset,
      ariaTargets: checkboxes.length > 0 ? checkboxes : [fieldset],
      focusTarget: checkboxes[0] ?? fieldset,
    };
  }
  if (field.tipo === "escolha_unica") {
    const { el, control: select } = labeledField({
      tag: "select",
      label: field.rotulo,
      labelClass: "pn-dia-q-label",
      fieldClass: "pn-dia-q-field",
      idPrefix: "pn-dia-q",
      attrs: {
        class: "pn-dia-q-input",
        "data-field-id": field.id,
        "data-focus-key": `dia:question:${questionId}:field:${field.id}`,
        ...(disabled ? { "aria-disabled": "true" } : {}),
      },
      children: [
        h("option", { value: "", text: "Selecione" }),
        ...(field.opcoes ?? []).map((opt) =>
          h("option", { value: opt, text: opt }),
        ),
      ],
    });
    let lastValue = select.value;
    el.setAttribute("data-field-id", field.id);
    const blockPointer = (e: Event) => {
      if (disabled) e.preventDefault();
    };
    select.addEventListener("mousedown", blockPointer);
    select.addEventListener("click", blockPointer);
    select.addEventListener("keydown", (e) => {
      if (disabled && BLOCKED_ARIA_DISABLED_KEYS.has(e.key)) {
        e.preventDefault();
      }
    });
    select.addEventListener("change", (e) => {
      if (disabled) {
        e.preventDefault();
        select.value = lastValue;
        return;
      }
      lastValue = select.value;
      values[field.id] = select.value;
      onEdit(field.id);
    });
    values[field.id] = "";
    return { el, ariaTargets: [select], focusTarget: select };
  }
  const attrs: Record<string, string> = {
    class: "pn-dia-q-input",
    "data-field-id": field.id,
    "data-focus-key": `dia:question:${questionId}:field:${field.id}`,
    type:
      field.tipo === "numero"
        ? "number"
        : field.tipo === "data"
          ? "date"
          : "text",
  };
  if (disabled) attrs["aria-disabled"] = "true";
  if (field.tipo === "numero") {
    if (field.min != null) attrs.min = String(field.min);
    if (field.max != null) attrs.max = String(field.max);
  } else if (field.tipo === "data") {
    if (field.minData) attrs.min = field.minData;
    if (field.maxData) attrs.max = field.maxData;
  }
  const { el, control: input } = labeledField({
    tag: "input",
    label: field.rotulo,
    labelClass: "pn-dia-q-label",
    fieldClass: "pn-dia-q-field",
    idPrefix: "pn-dia-q",
    attrs,
  });
  input.readOnly = disabled;
  let lastValue = input.value;
  el.setAttribute("data-field-id", field.id);
  input.addEventListener("keydown", (e) => {
    if (disabled && e.key === "Enter") {
      e.preventDefault();
    }
  });
  input.addEventListener("input", () => {
    if (disabled) {
      input.value = lastValue;
      return;
    }
    lastValue = input.value;
    values[field.id] = input.value;
    onEdit(field.id);
  });
  values[field.id] = "";
  return { el, ariaTargets: [input], focusTarget: input };
}

function questionCard(
  item: ItemPrecisa,
  question: PerguntaPendente,
  o: DiaTabOptions,
): HTMLElement {
  const busy = o.questionBusy?.has(question.id) ?? false;
  const errHost = h("div", { class: "pn-dia-q-err-host", hidden: true });
  const dedupeKey = `dia-question-err:${question.id}`;
  const fieldControls = new Map<string, QuestionFieldControlResult>();
  let textInput: HTMLInputElement | null = null;
  let activeErrorControls: Element[] = [];
  let activeErrorId: string | null = null;
  let activeErrorFieldId: string | null = null;

  const clearError = () => {
    if (activeErrorControls.length > 0) {
      clearFieldError(activeErrorControls, activeErrorId);
    }
    activeErrorControls = [];
    activeErrorId = null;
    activeErrorFieldId = null;
    errHost.textContent = "";
    errHost.hidden = true;
    resetBannerDedupe(dedupeKey, "assertive");
  };

  const showError = (msg: string, fieldId?: string) => {
    clearError();
    if (msg === "") return;

    const entry = fieldId
      ? fieldControls.get(fieldId)
      : fieldControls.values().next().value;
    const targets: Element[] = entry
      ? entry.ariaTargets
      : textInput
        ? [textInput]
        : [];
    const focusTarget: HTMLElement | null = entry
      ? entry.focusTarget
      : textInput;

    const banner =
      targets.length > 0
        ? bindFieldError(targets, msg, {
            class: "pn-dia-q-err",
            idPrefix: "pn-dia-q-err",
            dedupeKey,
          })
        : alertBanner({
            class: "pn-dia-q-err",
            text: msg,
            dedupeKey,
          });

    activeErrorControls = targets;
    activeErrorId = banner.id || null;
    activeErrorFieldId = fieldId ?? null;
    errHost.hidden = false;
    errHost.append(banner);
    focusTarget?.focus();
  };

  const handleFieldEdit = (fieldId: string) => {
    if (
      activeErrorId !== null &&
      (!activeErrorFieldId || activeErrorFieldId === fieldId)
    ) {
      clearError();
    }
  };

  const values: Record<string, unknown> = {};
  const controls = h("div", { class: "pn-dia-q-controls" });

  const submit = () => {
    if (busy) return;
    const raw: Record<string, unknown> | string =
      question.fields.length > 0 ? { ...values } : (textInput?.value ?? "");
    const check = validarRespostaPergunta(question, raw);
    if (!check.ok) {
      showError(check.error, check.fieldId);
      return;
    }
    clearError();
    o.answerQuestion?.(question, check.value);
  };

  if (question.fields.length > 0) {
    for (const field of question.fields) {
      const built = questionFieldControl(
        question.id,
        field,
        values,
        busy,
        handleFieldEdit,
      );
      fieldControls.set(field.id, built);
      controls.append(built.el);
    }
  } else {
    if (question.options.length > 0) {
      const optRow = h(
        "div",
        { class: "pn-dia-q-options" },
        ...question.options.map((opt, idx) => {
          const optBtn = button(
            opt,
            () => {
              if (busy) return;
              clearError();
              o.answerQuestion?.(question, opt);
            },
            "plain",
          );
          optBtn.setAttribute(
            "data-focus-key",
            `dia:question:${question.id}:opt:${idx}`,
          );
          if (busy) optBtn.setAttribute("aria-disabled", "true");
          return optBtn;
        }),
      );
      controls.append(optRow);
    }
    textInput = h("input", {
      type: "text",
      class: "pn-dia-q-input",
      placeholder: "Escreva sua resposta",
      "aria-label": question.text,
      "data-focus-key": `dia:question:${question.id}:input`,
      ...(busy ? { "aria-disabled": "true" } : {}),
    }) as HTMLInputElement;
    textInput.readOnly = busy;
    let lastTextValue = textInput.value;
    textInput.addEventListener("input", () => {
      if (busy) {
        if (textInput) textInput.value = lastTextValue;
        return;
      }
      if (textInput) lastTextValue = textInput.value;
      if (activeErrorId !== null) clearError();
    });
    textInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (!busy) submit();
      }
    });
    controls.append(textInput);
  }

  const submitLabel = busy ? "Enviando…" : "Responder";
  const submitBtn = button(
    submitLabel,
    submit,
    "primary",
    itemActionLabel(submitLabel, question.text),
  );
  submitBtn.setAttribute(
    "data-focus-key",
    `dia:question:${question.id}:submit`,
  );
  if (busy) submitBtn.setAttribute("aria-disabled", "true");

  const cancelBtn = o.cancelQuestion
    ? button(
        "Cancelar",
        () => {
          if (busy) return;
          o.cancelQuestion?.(question.id);
        },
        "plain",
        itemActionLabel("Cancelar", question.text),
      )
    : null;
  if (cancelBtn) {
    cancelBtn.setAttribute(
      "data-focus-key",
      `dia:question:${question.id}:cancel`,
    );
    if (busy) cancelBtn.setAttribute("aria-disabled", "true");
  }

  const acts = h("div", { class: "pn-dia-acts" }, submitBtn, cancelBtn);

  const card = h(
    "div",
    {
      class: "pn-dia-row pn-dia-question",
      "data-kind": item.kind,
      "data-question-id": question.id,
    },
    h(
      "div",
      { class: "pn-row-text" },
      h("div", { class: "pn-row-title", text: item.title }),
      h("div", { class: "pn-row-sub", text: item.sub }),
      controls,
      errHost,
    ),
    acts,
  );
  if (busy) card.setAttribute("aria-busy", "true");
  return card;
}

function questionReplyCard(
  reply: { question: string; text: string },
  o: DiaTabOptions,
): HTMLElement {
  const replyText = h("div", { class: "pn-dia-q-reply-text" });
  replyText.textContent = reply.text;
  const openChatBtn = o.openChat
    ? button(
        "Abrir chat",
        () => o.openChat?.(),
        "primary",
        itemActionLabel("Abrir chat", reply.question),
      )
    : null;
  if (openChatBtn) {
    openChatBtn.setAttribute("data-focus-key", "dia:question-reply:open-chat");
  }
  const dismissBtn = o.dismissQuestionReply
    ? button(
        "Fechar",
        () => o.dismissQuestionReply?.(),
        "plain",
        itemActionLabel("Fechar", "Resposta do assistente"),
      )
    : null;
  if (dismissBtn) {
    dismissBtn.setAttribute("data-focus-key", "dia:question-reply:dismiss");
  }
  const acts = h("div", { class: "pn-dia-acts" }, openChatBtn, dismissBtn);
  return statusBanner(
    {
      class: "pn-dia-row pn-dia-question-reply",
      silent: true,
    },
    h(
      "div",
      { class: "pn-row-text" },
      h("div", { class: "pn-row-title", text: "Resposta do assistente" }),
      h("div", { class: "pn-row-sub", text: reply.question }),
      replyText,
    ),
    acts,
  );
}

/** O bloco "Precisa de você": cartão de permissão embutido no topo, filtro por categoria e até 3 itens prioritários. */
function precisaPane(o: DiaTabOptions): HTMLElement {
  const out = pane(t("Needs you"), ICON_ALERT);
  out.classList.add("pn-dia-needs");
  const head = out.querySelector(".pn-pane-head");
  const view = filtrarPrecisa(
    o.precisa,
    o.needsFilter ?? "all",
    o.needsExpanded ?? false,
    LIMITE_PRECISA,
  );
  if (view.total > 0 && head) {
    head.append(
      h("span", {
        class: "pn-dia-count",
        text: String(view.total),
      }),
    );
  }
  const showExpand =
    view.hiddenCount > 0 ||
    ((o.needsExpanded ?? false) && view.total > LIMITE_PRECISA);
  if (showExpand && head) {
    const expandLabel =
      view.hiddenCount > 0
        ? t("See {n} more", { n: view.hiddenCount })
        : t("Show less");
    const moreBtn = button(
      expandLabel,
      () => o.onNeedsToggleExpand?.(),
      "plain",
    );
    moreBtn.classList.add("pn-pane-head-act");
    moreBtn.classList.add("pn-dia-needs-more");
    moreBtn.setAttribute(
      "aria-expanded",
      view.hiddenCount > 0 ? "false" : "true",
    );
    head.append(moreBtn);
  }
  if (o.permissaoCard) out.append(o.permissaoCard);
  if (o.questionReply) out.append(questionReplyCard(o.questionReply, o));
  if (o.precisa.length === 0) {
    if (!o.permissaoCard && !o.questionReply) {
      out.append(empty(t("Nothing needs you right now.")));
    }
    return out;
  }
  if (view.categories.length > 0) {
    const ids = view.categories.map((c) => c.id);
    const filters = h(
      "div",
      {
        class: "pn-chips pn-dia-filters",
        role: "toolbar",
        "aria-label": t("Filter by category"),
      },
      ...view.categories.map((cat, idx) => {
        const active = cat.id === view.effectiveFilter;
        const chip = h("button", {
          type: "button",
          class: active
            ? "pn-chip pn-dia-filter hit-target on"
            : "pn-chip pn-dia-filter hit-target",
          "data-dia-filter": cat.id,
          "aria-pressed": active ? "true" : "false",
          tabindex: active ? "0" : "-1",
          text: filterLabel(cat.id),
          onclick: () => o.onNeedsFilter?.(cat.id),
        }) as HTMLButtonElement;
        chip.addEventListener("keydown", (e) => {
          let nextIdx: number | null = null;
          if (e.key === "ArrowRight") nextIdx = (idx + 1) % ids.length;
          else if (e.key === "ArrowLeft")
            nextIdx = (idx - 1 + ids.length) % ids.length;
          else if (e.key === "Home") nextIdx = 0;
          else if (e.key === "End") nextIdx = ids.length - 1;
          if (nextIdx === null) return;
          e.preventDefault();
          o.onNeedsFilter?.(ids[nextIdx]);
        });
        return chip;
      }),
    );
    out.append(filters);
  }
  out.append(
    h(
      "div",
      { class: "pn-rows pn-dia-needs-list" },
      ...view.visible.map((item) => {
        if (item.kind === "pergunta" && item.question) {
          return questionCard(item, item.question, o);
        }
        const actionAria =
          item.kind === "quadro" ? t("Open on the board") : item.actionLabel;
        const btn = button(
          item.actionLabel,
          () => o.openPrecisa(item),
          "plain",
          itemActionLabel(actionAria, item.title, item.sub),
        );
        if (item.kind === "quadro") btn.title = t("Open on the board");
        const actions =
          item.kind === "quadro" && o.completePrecisaQuadro
            ? h(
                "div",
                { class: "pn-dia-acts" },
                button(
                  t("Mark done"),
                  () => o.completePrecisaQuadro?.(item),
                  "plain",
                  itemActionLabel(t("Mark done"), item.title),
                ),
                btn,
              )
            : btn;
        return h(
          "div",
          { class: "pn-dia-row", "data-kind": item.kind },
          h(
            "div",
            { class: "pn-row-text" },
            h("div", { class: "pn-row-title", text: item.title }),
            h("div", { class: "pn-row-sub", text: item.sub }),
          ),
          actions,
        );
      }),
    ),
  );
  return out;
}

/** O rótulo de uma fonte, em palavras (a da pauta e a da leitura que falhou). */
function fonteLabel(fonte: FontePauta): string {
  switch (fonte) {
    case "tarefa":
      return t("Tasks");
    case "conversa":
      return t("Conversations");
    case "agenda":
      return t("Agenda");
    case "email":
      return t("E-mails");
    case "nota":
      return "Notas";
    case "orbit":
      return "Orbit";
    case "promessa":
      return "Promessas";
  }
}

/** O papel do item em palavras. Origem ambígua não é compromisso: diz que a origem ainda está em dúvida. */
function papelPautaLabel(item: ItemPautaDia): string {
  if (item.ambigua) return t("Origin to confirm");
  switch (item.papel) {
    case "devo_responder":
      return t("I need to reply");
    case "aguardo_resposta":
      return t("I'm waiting for a reply");
    case "compromisso":
      return t("Commitment");
    case "prazo":
      return t("Deadline");
    case "promessa":
      return t("Promise");
  }
}

/** A dica do "Abrir" (o `title` do botão): diz para onde ele leva, antes de clicar. */
function dicaPauta(item: ItemPautaDia): string {
  const acao = acaoDaPauta(item);
  if (!acao) return "";
  if (acao.area === "tarefa") return t("Opens the task in Tasks");
  if (acao.area === "agenda") return t("Opens the agenda");
  if (acao.area === "email") {
    return "Salva um rascunho de cobrança na conta pessoal, sem enviar";
  }
  if (acao.area === "promessa") {
    return "Abre a promessa no quadro";
  }
  return acao.ambigua
    ? t(
        "Origin to confirm: opens the conversation without creating a commitment",
      )
    : t("Opens the conversation in Conversations");
}

/** Uma linha da pauta: o título, o papel com a hora (quando há) e as ações ("Abrir" e "Cobrar"). */
function pautaRow(item: ItemPautaDia, o: DiaTabOptions): HTMLElement {
  const papel = papelPautaLabel(item);
  const sub =
    item.venceMs === null ? papel : `${papel} · ${shortClock(item.venceMs)}`;
  const row = h(
    "div",
    { class: "pn-dia-row", "data-fonte": item.fonte },
    h(
      "div",
      { class: "pn-row-text" },
      h("div", { class: "pn-row-title", text: item.titulo }),
      h("div", { class: "pn-row-sub", text: sub }),
    ),
  );
  const acao = acaoDaPauta(item);
  const cobrar = cobrarDaPauta(item);
  const buttons: HTMLElement[] = [];
  if (acao !== null && acao.area !== "email") {
    const label = t("Open");
    const btn = button(
      label,
      () => o.openPauta?.(item),
      "plain",
      itemActionLabel(label, item.titulo, sub),
    );
    btn.title = dicaPauta(item);
    buttons.push(btn);
  }
  if (cobrar !== null) {
    const label = "Cobrar";
    const btn = button(
      label,
      () => o.cobrarPauta?.(item),
      "plain",
      itemActionLabel(label, item.titulo, sub),
    );
    btn.title =
      cobrar.fonte === "email"
        ? "Salva um rascunho de cobrança na conta pessoal, sem enviar"
        : "Cria um rascunho de cobrança na conversa, sem enviar";
    btn.setAttribute("data-pauta-cobrar", cobrar.fonte);
    buttons.push(btn);
  }
  if (buttons.length === 1) {
    row.append(buttons[0]);
  } else if (buttons.length > 1) {
    row.append(h("div", { class: "pn-dia-acts" }, ...buttons));
  }
  return row;
}

/**
 * "Pauta de hoje" (AP01.2): o que o dono trata hoje, com "Abrir" em cada item. Fonte que não respondeu
 * aparece como "Sem leitura"; nunca como lista vazia. Sem `pauta` no DiaTabOptions, o bloco não existe.
 */
function pautaPane(o: DiaTabOptions): HTMLElement | null {
  if (!o.pauta) return null;
  const out = pane(t("Today's list"), ICONS.clipboardList);
  out.classList.add("pn-dia-pauta");
  const pauta = o.pauta;
  if (pauta.status === "loading") {
    out.append(empty(t("Loading…")));
  } else if (pauta.status === "error") {
    out.append(
      paneErrorView({
        message: pauta.message,
        onRetry: () => o.retryPauta?.(),
        dedupeKey: "painel-dia-pauta-err",
      }),
    );
  } else {
    const { itens, indisponiveis } = pauta.data;
    const avisos = pauta.data.avisos ?? [];
    const omitidos = pauta.data.omitidosComPrazo ?? 0;
    for (const aviso of avisos) {
      out.append(
        h("div", {
          class: "pn-small",
          "data-pauta-aviso": "1",
          text: aviso,
        }),
      );
    }
    for (const fonte of indisponiveis) {
      out.append(
        h("div", {
          class: "pn-small",
          "data-pauta-sem-leitura": fonte,
          text: t("No reading: {source}", { source: fonteLabel(fonte) }),
        }),
      );
    }
    if (itens.length === 0 && indisponiveis.length === 0) {
      out.append(empty(t("Nothing pending today.")));
    }
    if (itens.length > 0) {
      out.append(
        h(
          "div",
          { class: "pn-rows pn-dia-pauta-list" },
          ...itens.map((item) => pautaRow(item, o)),
        ),
      );
    }
    if (omitidos > 0) {
      out.append(
        h("div", {
          class: "pn-small",
          "data-pauta-omitidos": String(omitidos),
          text:
            omitidos === 1
              ? "Mais 1 item com horário hoje."
              : `Mais ${omitidos} itens com horário hoje.`,
        }),
      );
    }
  }
  return out;
}

/** A agenda de hoje dentro de "Em andamento": sem agenda conectada, leva a Ajustes; sem eventos, a frase de sempre. */
function agendaSection(o: DiaTabOptions): HTMLElement {
  const section = h(
    "div",
    { class: "pn-dia-agenda-block" },
    h("h3", { class: "pn-dia-subhead", text: t("Today's agenda") }),
  );
  if (o.agendaState === "lendo") {
    section.append(empty(t("Loading…")));
    return section;
  }
  if (o.agendaState === "desligada") {
    section.append(
      h("div", {
        class: "pn-small",
        text: t("Connect your calendar to see today's events."),
      }),
      h(
        "div",
        { class: "pn-actions" },
        button(t("Connect agenda"), () => openPage("agenda"), "primary"),
      ),
    );
    return section;
  }
  if (o.agenda.lista.length === 0) {
    section.append(empty(t("Nothing on the agenda today.")));
    return section;
  }
  for (const aviso of o.agenda.avisos ?? []) {
    section.append(
      h("div", {
        class: "pn-small",
        "data-agenda-aviso": "1",
        text: aviso,
      }),
    );
  }
  const ordered = o.agenda.destaque
    ? [
        o.agenda.destaque,
        ...o.agenda.lista.filter((e) => e !== o.agenda.destaque),
      ]
    : o.agenda.lista;
  section.append(
    h(
      "div",
      { class: "pn-rows pn-dia-agenda-list" },
      ...ordered.map((e) => eventRow(e, e === o.agenda.destaque, o.now)),
    ),
  );
  return section;
}

/** O bloco "Em andamento": agentes vivos, até 4 sessões recentes/delegadas e a agenda de hoje logo abaixo. */
function emAndamentoPane(o: DiaTabOptions): HTMLElement {
  const out = pane(t("In progress"), ICON_BOLT);
  out.classList.add("pn-dia-progress");
  if (o.openAgentsToday) {
    const todayBtn = button(
      t("Today in the agents"),
      () => o.openAgentsToday?.(),
      "plain",
    );
    todayBtn.classList.add("pn-pane-head-act");
    out.querySelector(".pn-pane-head")?.append(todayBtn);
  }
  if (o.agentes.length > 0) {
    out.append(
      h(
        "div",
        { class: "pn-rows pn-dia-agents-list" },
        ...o.agentes.map((a) => {
          const actionLabel =
            a.kind === "recent" ? t("Resume session") : t("Open");
          const onRun = () => {
            if (a.kind === "recent" && a.session) o.openRecent?.(a.session);
            else if (a.kind === "delegated" && a.card)
              o.openDelegated?.(a.card);
            else if (a.row) o.openAgente(a.row);
          };
          return h(
            "div",
            {
              class: a.active
                ? "pn-dia-row pn-dia-agent active"
                : "pn-dia-row pn-dia-agent",
              "data-kind": a.kind,
            },
            h(
              "div",
              { class: "pn-row-text" },
              h("div", { class: "pn-row-title", text: a.title }),
              a.sub ? h("div", { class: "pn-row-sub", text: a.sub }) : null,
            ),
            button(
              actionLabel,
              onRun,
              "plain",
              itemActionLabel(actionLabel, a.title),
            ),
          );
        }),
      ),
    );
  }
  out.append(agendaSection(o));
  return out;
}

/**
 * O círculo de concluir: alvo DOM de 24 px com círculo visual de 20 px, sem texto (o nome está no aria-label e no title).
 * O ✓ verde só aparece ao passar o mouse; o clique é o de sempre (o painel desfaz pelo aviso).
 */
function checkButton(item: TodoItem, o: DiaTabOptions): HTMLButtonElement {
  const label = itemActionLabel(t("Mark done"), item.text);
  return h(
    "button",
    {
      type: "button",
      class: "pn-check",
      "aria-label": label,
      title: label,
      onclick: () => o.done(item),
    },
    svg(ICONS.check, 12, { stroke: 2.6 }),
  ) as HTMLButtonElement;
}

const TASK_PRIORITIES: readonly TodoPriority[] = [
  "low",
  "normal",
  "high",
  "urgent",
];

/** Editor inline compacto de tarefa: ajusta título, data, hora e prioridade no próprio Meu dia. */
function taskInlineEditor(item: TodoItem, o: DiaTabOptions): HTMLElement {
  const titleField = labeledField({
    label: t("Title"),
    fieldClass: "pn-field",
    labelClass: "pn-field-label",
    idPrefix: "pn-dia-edit-title",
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
    idPrefix: "pn-dia-edit-date",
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
    idPrefix: "pn-dia-edit-time",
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
    idPrefix: "pn-dia-edit-priority",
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

  const saveBtn = button(
    t("Save"),
    () => {
      const text = titleInput.value.trim();
      if (!text || o.editingTaskSaving) return;
      const dueDate = dateInput.value.trim() || null;
      const dueTime =
        dueDate && timeInput.value.trim() ? timeInput.value.trim() : null;
      o.saveTask?.({
        id: item.id,
        text,
        due_date: dueDate,
        due_time: dueTime,
        priority: prioritySelect.value as TodoPriority,
      });
    },
    "primary",
  );
  const syncDisabled = () => {
    saveBtn.disabled = !!o.editingTaskSaving || titleInput.value.trim() === "";
  };
  syncDisabled();

  titleInput.addEventListener("input", syncDisabled);
  dateInput.addEventListener("change", () => {
    if (!dateInput.value) {
      timeInput.value = "";
      timeInput.disabled = true;
    } else {
      timeInput.disabled = false;
    }
  });
  dateInput.addEventListener("input", () => {
    if (!dateInput.value) {
      timeInput.value = "";
      timeInput.disabled = true;
    } else {
      timeInput.disabled = false;
    }
  });

  const cancelBtn = button(t("Cancel"), () => o.cancelEditTask?.());
  const hubBtn = o.openTaskInHub
    ? button("Abrir no Hub", () => o.openTaskInHub?.(item))
    : null;
  if (hubBtn) hubBtn.classList.add("pn-dia-edit-hub");

  return h(
    "div",
    { class: "pn-dia-task-editor", "data-task-id": item.id },
    titleField.el,
    h(
      "div",
      { class: "pn-dia-task-editor-grid" },
      dateField.el,
      timeField.el,
      priorityField.el,
    ),
    o.editingTaskError
      ? h("div", { class: "pn-error", text: o.editingTaskError })
      : null,
    h("div", { class: "pn-dia-task-editor-acts" }, saveBtn, cancelBtn, hubBtn),
  );
}

/** Uma tarefa: o círculo de concluir, o título clicável (expande editor inline) e as ações discretas. */
function taskRow(item: TodoItem, o: DiaTabOptions): HTMLElement {
  const l = linhaDaTarefa(item, o.now);
  const snoozeText = t("Postpone 1 h");
  const isEditing = o.editingTaskId === item.id;
  const row = h(
    "div",
    {
      class: isEditing ? "pn-dia-row editing" : "pn-dia-row",
      "data-task-id": item.id,
    },
    checkButton(item, o),
    h(
      "div",
      { class: "pn-row-text" },
      h(
        "button",
        {
          type: "button",
          class: "pn-row-title pn-dia-task-link",
          "aria-expanded": isEditing ? "true" : "false",
          onclick: () => o.openTask(item),
        },
        h("span", { text: l.title }),
      ),
      h("div", { class: "pn-row-sub", text: l.sub }),
    ),
    h(
      "div",
      { class: "pn-dia-acts" },
      h(
        "button",
        {
          type: "button",
          class: "pn-btn plain pn-dia-snooze",
          "aria-label": itemActionLabel(snoozeText, l.title),
          onclick: () => o.snooze(item),
        },
        h("span", { text: snoozeText }),
      ),
      h(
        "button",
        {
          type: "button",
          class: "pn-btn plain pn-dia-tomorrow",
          "aria-label": itemActionLabel(t("Tomorrow"), l.title),
          onclick: () => o.tomorrow(item),
        },
        h("span", { text: t("Tomorrow") }),
      ),
    ),
  );
  if (!isEditing) return row;
  return h(
    "div",
    { class: "pn-dia-task-item editing" },
    row,
    taskInlineEditor(item, o),
  );
}

/** As tarefas: campo inline de nova tarefa (e a proposta), depois Atrasadas e Hoje. A lista rola; "Ver todas" fica no cabeçalho. */
function tarefasPane(o: DiaTabOptions): HTMLElement {
  const out = pane(t("Tasks"), ICONS.taskCheck);
  out.classList.add("pn-dia-tarefas");
  const lista = scrollableRegion(
    h("div", { class: "pn-rows pn-dia-lista" }),
    t("Tasks"),
  );
  if (o.tarefas.status === "loading") {
    resetBannerDedupe("painel-dia-tasks-err", "assertive");
    lista.append(empty(t("Loading…")));
  } else if (o.tarefas.status === "error") {
    lista.append(
      paneErrorView({
        message: o.tarefas.message,
        onRetry: () => o.retryTasks?.(),
        dedupeKey: "painel-dia-tasks-err",
      }),
    );
  } else if (
    o.tarefas.data.atrasadas.length +
      o.tarefas.data.hoje.length +
      o.tarefas.data.semData.length ===
      0 &&
    !o.extraEditingTask
  ) {
    resetBannerDedupe("painel-dia-tasks-err", "assertive");
    lista.append(empty(t("Nothing late or due today.")));
  } else {
    resetBannerDedupe("painel-dia-tasks-err", "assertive");
    if (o.extraEditingTask) {
      lista.append(taskRow(o.extraEditingTask, o));
    }
    if (o.tarefas.data.atrasadas.length > 0) {
      const rescheduleBtn = button(t("Reschedule to today"), () =>
        o.rescheduleOverdue(),
      );
      rescheduleBtn.classList.add("pn-dia-group-act");
      lista.append(
        group(t("Overdue tasks"), rescheduleBtn),
        ...o.tarefas.data.atrasadas.map((item) => taskRow(item, o)),
      );
    }
    if (o.tarefas.data.hoje.length > 0) {
      lista.append(
        group(t("Today")),
        ...o.tarefas.data.hoje.map((item) => taskRow(item, o)),
      );
    }
    if (o.tarefas.data.semData.length > 0) {
      lista.append(
        group(t("Tasks without a date")),
        ...o.tarefas.data.semData.map((item) => taskRow(item, o)),
      );
    }
  }
  // "Ver todas" no cabeçalho, para a lista ganhar a altura toda.
  const ver = button(t("See all"), () => openPage("tasks"));
  ver.classList.add("pn-pane-head-act");
  out.querySelector(".pn-pane-head")?.append(ver);
  out.append(
    novaTarefaBar(o),
    ...propostaBloco({
      now: o.now,
      pensando: o.pensando,
      erro: o.erro,
      proposta: o.proposta,
      shortcuts: o.shortcuts,
      editing: o.editing,
      onEdit: o.onEdit,
      create: o.create,
      onConfirmed: o.onConfirmed,
      discard: o.discard,
    }),
    lista,
  );
  return out;
}

/**
 * A proposta de uma tarefa: quando a data/hora é ambígua (ou o usuário escolhe editar), abre o editor
 * embutido (`createProposalEditor`) dentro do painel, sem mandar para outra janela. Quando já está clara,
 * mostra o resumo com "Confirmar tarefa", "Editar" e "Descartar".
 */
function propostaEditorCard(o: PropostaOpts, p: TodoProposal): HTMLElement {
  const editor = createProposalEditor({
    proposal: p,
    shortcuts: o.shortcuts ?? undefined,
    confirmLabel: t("Confirm task"),
    discardLabel: t("Discard"),
    onConfirmed: (item) => o.onConfirmed?.(item),
    onDiscard: () => o.discard(),
  });
  return h("div", { class: "pn-dia-prop pn-dia-prop-editor" }, editor.el);
}

function propostaCard(o: PropostaOpts, p: TodoProposal): HTMLElement {
  if (propostaAmbigua(p) || o.editing) {
    return propostaEditorCard(o, p);
  }
  const card = h(
    "div",
    { class: "pn-dia-prop" },
    h("div", { class: "pn-row-title", text: p.title }),
    h("div", { class: "pn-small", text: prazoDaProposta(p, o.now) }),
    h(
      "div",
      { class: "pn-actions" },
      button(t("Confirm task"), () => o.create(), "primary"),
      button(t("Edit"), () => {
        if (o.onEdit) o.onEdit();
        else card.replaceWith(propostaEditorCard(o, p));
      }),
      button(t("Discard"), () => o.discard()),
    ),
  );
  return card;
}

/**
 * A proposta de tarefa para qualquer tela (Meu dia, uma conversa, um e-mail): o "Pensando…", a falha em
 * palavras e o cartão com "Criar" e "Cancelar". Quem chama decide onde ela aparece.
 */
export function propostaBloco(o: PropostaOpts): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (o.pensando)
    out.push(h("div", { class: "pn-small", text: t("Thinking…") }));
  if (o.erro) {
    out.push(
      alertBanner({
        class: "pn-error",
        text: o.erro,
        dedupeKey: "painel-proposta-err",
      }),
    );
  } else {
    resetBannerDedupe("painel-proposta-err", "assertive");
  }
  if (o.proposta) out.push(propostaCard(o, o.proposta));
  return out;
}

/**
 * Barra inline de nova tarefa dentro do cartão Tarefas: campo de uma linha e botão Criar, que só propõe (proposeFromText).
 */
function novaTarefaBar(o: DiaTabOptions): HTMLElement {
  const field = h("input", {
    type: "text",
    class: "pn-dia-input",
    value: o.texto,
    placeholder: t("What do you need to do?"),
    "aria-label": t("New task"),
    spellcheck: "false",
  }) as HTMLInputElement;
  const propose = button(t("Propose"), () => o.propose(), "primary");
  propose.disabled = o.pensando || o.texto.trim() === "";
  field.addEventListener("input", () => {
    const text = field.value;
    o.typed(text);
    propose.disabled = o.pensando || text.trim() === "";
  });
  field.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!propose.disabled) o.propose();
    }
  });
  return h("div", { class: "pn-dia-new" }, field, propose);
}

/** O detalhe da aba Meu dia: à esquerda "Precisa de você", "Esperando você" e "Em andamento"; à direita "Tarefas" com campo inline. */
export function diaTab(o: DiaTabOptions): HTMLElement {
  const esperandoEl =
    o.esperando &&
    o.onEsperandoFilter &&
    o.onEsperandoExecute &&
    o.onEsperandoDismiss &&
    o.onEsperandoConfirmTask
      ? buildEsperandoVoceQueue({
          items: o.esperando.status === "ready" ? o.esperando.data : [],
          nowMs: o.now,
          filter: o.esperandoFilter ?? "all",
          compact: true,
          subtitle: "Prontos para um clique",
          loading: o.esperando.status === "loading",
          loadError:
            o.esperando.status === "error" ? o.esperando.message : null,
          onRetry: o.retryEsperando,
          busyIds: o.esperandoBusy,
          feedback: o.esperandoFeedback ?? null,
          onFilter: o.onEsperandoFilter,
          onExecute: o.onEsperandoExecute,
          onDismiss: o.onEsperandoDismiss,
          onSnooze: o.onEsperandoSnooze,
          onReprepare: o.onEsperandoReprepare,
          onAskLumen: o.onEsperandoAskLumen,
          onConfirmTask: o.onEsperandoConfirmTask,
        })
      : null;
  return h(
    "div",
    { class: "pn-split pn-dia" },
    scrollableRegion(
      h(
        "div",
        { class: "pn-col pn-dia-left" },
        precisaPane(o),
        esperandoEl,
        pautaPane(o),
        emAndamentoPane(o),
      ),
      t("My day"),
    ),
    h("div", { class: "pn-col pn-dia-right" }, tarefasPane(o)),
  );
}
