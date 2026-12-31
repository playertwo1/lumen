// Página "Quadro de conversas" do Hub (J2.3): as conversas do WhatsApp pessoal que esperam o dono,
// cada uma com o resumo de uma linha e o rascunho de resposta, em cinco colunas. O estado do cartão
// é do Rust; a página só desenha e pede para mover ou aprovar (cartão, token de uso único).
// "Aprovar" (J2.4) não envia: o Rust cria o rascunho na ponte e abre o Approval Gate, onde o dono
// aprova o envio. O rascunho do Lumen pode ser editado no cartão antes. As citações do resumo
// (J2.7) são `[1]` clicáveis que abrem a mensagem de origem, ou "não verificada". Todo texto de
// conversa e de e-mail entra na tela como texto (textContent), nunca como HTML.
//
// O e-mail (J3) entra no mesmo quadro: o cartão de e-mail (remetente, assunto, resumo, hora e
// "Responder", que abre o rascunho do MailCraft; nada é enviado), a escolha da conta pessoal (sem
// ela nenhum e-mail entra) e a limpeza proposta em grupos, com a lista à vista, caixas para tirar
// itens, "Arquivar N" e o Desfazer do lote. Apagar não existe aqui.
//
// O Orbit (J5) também entra no quadro: as pendências e os prazos do trabalho viram cartões marcados
// "Orbit", cada um com "Concluir no Orbit" (o Rust grava pelo MCP dele, com o clique da M1 na
// primeira vez) e "Responder cliente PJ" (só abre o Orbit; nada PJ é enviado daqui). Se o item mudou
// no Orbit, nada é gravado e a tela mostra o estado atual. Sem o Orbit, o quadro segue sem esses
// cartões e diz "Orbit não conectado".

import { githubConnection } from "../../core/aba-github";
import { Bridge, IS_TAURI, onEvent, TasksBridge } from "../../core/bridge";
import { dictationModel, type FlowStatus, flowKeyId } from "../../core/flow";
import { safeGitHubUrl } from "../../core/github";
import type { OrbitCard } from "../../core/kanban";
import {
  ALL_PROJECTS_FILTER,
  approveHint,
  brainNote,
  buildTechnicalBoardSnapshot,
  type CardSource,
  type CleanupGroup,
  type CleanupView,
  canApprove,
  canDropTodo,
  canMoveTechItem,
  checkedIds,
  clampTechWipLimit,
  cleanupItemCount,
  columnTitle,
  DEFAULT_TECH_WIP_LIMIT,
  defaultTechColumnForCard,
  executeTodoColumnTransition,
  expiresLabel,
  groupByColumn,
  groupTitle,
  groupTodosByColumn,
  isMailCard,
  isOrbitCard,
  isSessionCard,
  type KanbanBoard,
  KanbanBridge,
  type KanbanCard,
  type KanbanColumn,
  type KanbanSourceFilter,
  type KanbanViewMode,
  lastLabel,
  MAX_TECH_WIP_LIMIT,
  type MailAccounts,
  type McAgente,
  McBridge,
  type McCiEvidencia,
  McDelegarBridge,
  McFilaBridge,
  type McModoDelegacao,
  type McPreviaDelegacao,
  type McPreviaTransferencia,
  type McProjetoRegra,
  type McPrRef,
  type McRegistroDelegacao,
  type McRevisaoEstado,
  type McSessaoEstado,
  type McTestesLocaisEstado,
  type McVisao,
  type McVisaoFilaProjeto,
  MIN_TECH_WIP_LIMIT,
  mailNote,
  matchesKanbanCard,
  matchesOrbitCard,
  matchesTodoItem,
  moveTargets,
  openTodosCount,
  parseMcDelegarError,
  planTodoColumnTransition,
  receiptLine,
  receivedLabel,
  reopenTargetForTechItem,
  resolveTechShortcut,
  shortTime,
  shownDraft,
  sourceFor,
  statusNote,
  summaryPieces,
  TECH_COLUMN_ORDER,
  TERMINAL_COLUMNS,
  type TechCardProjection,
  type TechColumn,
  techColumnTitle,
  techMoveTargets,
  todoMoveTargets,
  undoTodoColumnTransition,
  visibleColumns,
} from "../../core/kanban";
import {
  canDropCard,
  canQuickComplete,
  createKanbanTriageController,
  isEditableTarget,
  MOVE_UNDO_TTL_MS,
  movedBannerText,
  type PendingTodoMoveUndo,
  parseTodoTriageId,
  recordMoveUndo,
  recordTodoMoveUndo,
  resolveAfterMoveFocus,
  resolveTriageShortcut,
  resolveUndoMove,
  type TriageColumnList,
  todoTriageId,
  undoneBannerText,
} from "../../core/kanban-triage";
import {
  alertBanner,
  announce,
  liveBannerSlot,
  resetBannerDedupe,
  statusBanner,
} from "../../core/live-region";
import { scrollIntoViewRespectingMotion } from "../../core/motion";
import { State } from "../../core/state";
import {
  formatDueLabel,
  PRIORITY_LABELS,
  PRIORITY_ORDER,
  type TodoItem,
  type TodoPriority,
  type TodoProposal,
  type TodoShortcutSettings,
  todayIsoLocal,
  type UpdateTaskInput,
} from "../../core/tasks";
import { userErrorText } from "../../core/user-error";
import { createProposalEditor } from "../../views/tasks";

type OrbitBoard = {
  state: string;
  root: string;
  cards: OrbitCard[];
  createToken?: string;
  note?: string;
};
type OrbitClient = { id: string; name: string };
type OrbitActionResult = {
  conflict: boolean;
  current: OrbitCard | null;
  board: OrbitBoard;
  duplicates: number;
};
const canComplete = (_c: OrbitCard): boolean => false;
const canCreate = (_b: unknown): boolean => false;
const connected = (_b: OrbitBoard | null): boolean => false;
const dueLabel = (_c: OrbitCard): string => "";
const overdueLabel = (_c: OrbitCard): string => "";
const conflictNote = (_c: OrbitCard | null): string => "";
const orbitNote = (_b: OrbitBoard | null): string => "";
const inColumn = (cards: OrbitCard[], col: string): OrbitCard[] =>
  cards.filter((c) => c.column === col);
const OrbitBridge = {
  board: async (): Promise<
    { ok: false; error: string } | { ok: true; value: OrbitBoard }
  > => ({
    ok: false,
    error: "Orbit removido",
  }),
  complete: async (
    _c: OrbitCard,
  ): Promise<
    { ok: false; error: string } | { ok: true; value: OrbitActionResult }
  > => ({
    ok: false,
    error: "Orbit removido",
  }),
  open: async (): Promise<
    { ok: false; error: string } | { ok: true; value: undefined }
  > => ({
    ok: false,
    error: "Orbit removido",
  }),
  setRoot: async (
    _r: string | null,
  ): Promise<
    { ok: false; error: string } | { ok: true; value: OrbitBoard }
  > => ({
    ok: false,
    error: "Orbit removido",
  }),
  clients: async (
    _q: string,
  ): Promise<
    { ok: false; error: string } | { ok: true; value: OrbitClient[] }
  > => ({
    ok: false,
    error: "Orbit removido",
  }),
  create: async (
    _t: string,
    _f: unknown,
  ): Promise<
    { ok: false; error: string } | { ok: true; value: OrbitActionResult }
  > => ({
    ok: false,
    error: "Orbit removido",
  }),
};
const orbitConnector = (
  _btn: (
    text: string,
    onclick: () => void,
    kind?: "" | "primary" | "danger",
  ) => HTMLElement,
  _onBoard: (b: OrbitBoard) => void,
) => ({
  el: h("div", { class: "gw gw-orbit" }),
  update: async (_b: OrbitBoard | null) => {},
});

import { t, tl } from "../../i18n/runtime";
import { getFocusable, redrawPreservingFocus } from "../../views/a11y";
import { clear, h, labeledField, scrollableRegion } from "../../views/dom";
import {
  isOnboardingDismissed,
  isOnboardingIncomplete,
  ONBOARDING_DISMISSED_KEY,
} from "../onboarding-state";
import type { HubContext } from "../shell";
import {
  anchor,
  assistantCard,
  bindFieldError,
  button,
  cardHeading,
  clearFieldError,
  contextualButton,
  contextualLabel,
  createInlineEditorScope,
  emptyState,
  errorState,
  icon,
  keyLabel,
  loadingState,
  sectionHeading,
  setContextualLabel,
  statusBadge,
} from "../ui";

export { isOnboardingDismissed, ONBOARDING_DISMISSED_KEY };

function withFocusKey<T extends HTMLElement>(el: T, key: string): T {
  el.setAttribute("data-focus-key", key);
  return el;
}

export interface OnboardingChecklistInput {
  status: Partial<FlowStatus> | null | undefined;
  hasMicTest: boolean;
  hasDictations: boolean;
  hasTasksOrNotes: boolean;
  hasConnectedAccount: boolean;
}

export interface OnboardingStepState {
  id: "dictation" | "mic" | "tasks" | "connect";
  title: string;
  detail: string;
  actionLabel: string;
  done: boolean;
}

export function computeOnboardingSteps(
  input: OnboardingChecklistInput,
): OnboardingStepState[] {
  const status = input.status;
  const prefs = status?.prefs;
  const models = status?.models;
  const dictationReady =
    Boolean(prefs?.enabled) &&
    Boolean(models) &&
    prefs !== undefined &&
    models !== undefined &&
    dictationModel({
      prefs,
      models,
      platform: status?.platform,
    }).state === "ready";
  const keyText = prefs
    ? keyLabel(flowKeyId(prefs), status?.platform ?? "windows")
    : "Ctrl direito";

  return [
    {
      id: "dictation",
      title: "Ativar ditado local e modelo offline",
      detail: "Transcreva voz no seu PC sem enviar áudio para a nuvem.",
      actionLabel: dictationReady ? "Abrir ditado" : "Configurar ditado",
      done: dictationReady,
    },
    {
      id: "mic",
      title: "Testar microfone e atalho",
      detail: `Verifique o nível de voz e segure ${keyText} para testar.`,
      actionLabel: "Abrir teste",
      done: dictationReady && (input.hasMicTest || input.hasDictations),
    },
    {
      id: "tasks",
      title: "Organizar Tarefas ou Anotador",
      detail: "Capture tarefas rápidas ou grave uma reunião localmente.",
      actionLabel: "Abrir Tarefas",
      done: input.hasTasksOrNotes,
    },
    {
      id: "connect",
      title: "Conectar E-mail ou Integrações",
      detail: "Opcional: resuma conversas do Outlook clássico ou WhatsApp.",
      actionLabel: "Conectar",
      done: input.hasConnectedAccount,
    },
  ];
}

function onboardingReopenPrompt(handlers: {
  onOpen: () => void;
  onHide: () => void;
}): HTMLElement {
  return h(
    "section",
    {
      class: "kb-onboarding-prompt",
      "aria-label": "Primeiros passos",
    },
    h(
      "div",
      { class: "kb-onboarding-prompt-copy" },
      h("span", {
        class: "kb-onboarding-prompt-title",
        text: "Primeiros passos",
      }),
      h("span", {
        class: "kb-onboarding-prompt-detail",
        text: "Configuração inicial pendente. Continue o ditado local e os fluxos quando quiser.",
      }),
    ),
    h(
      "div",
      { class: "kb-onboarding-prompt-actions" },
      withFocusKey(
        button("Continuar guia", handlers.onOpen, "", true),
        "kb-onboarding-open",
      ),
      withFocusKey(
        button("Ocultar", handlers.onHide, "subtle", true),
        "kb-onboarding-hide",
      ),
    ),
  );
}

function moveMenu(
  card: KanbanCard,
  onMove: (to: KanbanColumn) => void,
): HTMLElement {
  const select = h("select", {
    class: "kb-move",
    "data-focus-key": `kb-card-move-${card.id}`,
    "aria-label": contextualLabel(
      t("Move to…"),
      card.mail?.sender || card.title,
    ),
  }) as HTMLSelectElement;
  select.append(h("option", { value: "", text: t("Move to…") }));
  for (const column of moveTargets(card))
    select.append(h("option", { value: column, text: columnTitle(column) }));
  select.addEventListener("change", () => {
    const to = select.value as KanbanColumn;
    select.value = "";
    if (to) onMove(to);
  });
  return select;
}

/** A mensagem de origem de uma citação: quem escreveu, a hora e o texto, só como texto. */
function sourceBox(source: CardSource): HTMLElement {
  const when = new Date(source.ts).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  return h(
    "div",
    { class: "kb-source", role: "note" },
    h("div", {
      class: "hub-note",
      text: `${t("Cited message")} [${source.number}] · ${source.fromMe ? t("You") : source.from} · ${when}`,
    }),
    h("div", { class: "kb-source-text", text: source.text }),
  );
}

/** O resumo: texto, citações conferidas como `[1]` (abrem a mensagem) e as não verificadas marcadas. */
function summaryView(card: KanbanCard): HTMLElement {
  const box = h("div", {
    class: card.summary ? "kb-summary" : "hub-note kb-summary",
  });
  const open = h("div", { class: "kb-source-slot" });
  let shown = 0;
  for (const part of summaryPieces(card)) {
    if (part.kind === "text") {
      box.append(part.text);
    } else if (part.kind === "unverified") {
      box.append(
        h("span", { class: "hub-tag kb-unverified", text: t("not verified") }),
      );
    } else {
      const source = sourceFor(card, part.number);
      if (!source) {
        box.append(
          h("span", {
            class: "kb-cite gone",
            "aria-disabled": "true",
            text: `[${part.number}]`,
          }),
        );
        continue;
      }
      const cite = h("button", {
        type: "button",
        class: "kb-cite",
        "data-focus-key": `kb-card-cite-${card.id}-${part.number}`,
        "aria-label": contextualLabel(
          t("Open the cited message {number}", {
            number: String(part.number),
          }),
          card.title,
        ),
        text: `[${part.number}]`,
      }) as HTMLButtonElement;
      cite.addEventListener("click", () => {
        // focus-guard: allow (non-interactive citation note slot)
        clear(open);
        if (shown === part.number) {
          shown = 0;
          return;
        }
        shown = part.number;
        open.append(sourceBox(source));
      });
      box.append(cite);
    }
  }
  return h("div", { class: "kb-summary-wrap" }, box, open);
}

interface CardActions {
  onMove: (to: KanbanColumn) => void;
  onCopied: (message: string) => void;
  /** O texto do rascunho como o dono o deixou. */
  onApprove: (text: string) => void;
  /** "Responder" num cartão de e-mail: abre o rascunho do MailCraft. */
  onReply: () => void;
  /** "Retomar sessão" num cartão de sessão delegada: foca o terminal ou abre a pasta. */
  onResume: () => void;
  busy: () => boolean;
  isFocused: boolean;
  isTabbable: boolean;
  onFocus: () => void;
  onDraftBlur?: (event: Event) => void;
  onDragStart: (event: Event, el: HTMLElement) => void;
  onDragEnd: (el: HTMLElement) => void;
}

/** Botão de conclusão rápida ("Concluir") para cartões em colunas abertas. */
function completeButton(
  card: KanbanCard,
  actions: CardActions,
): HTMLElement | null {
  if (!canQuickComplete(card)) return null;
  const done = withFocusKey(
    contextualButton(
      t("Mark done"),
      card.mail?.sender || card.title,
      () => {
        if (actions.busy()) return;
        actions.onMove("feito");
      },
      "subtle",
      true,
    ),
    `kb-card-done-${card.id}`,
  );
  done.classList.add("kb-done-btn");
  return done;
}

/** Liga foco navegável por teclado e arrastar-e-soltar num cartão movível do quadro. */
function attachCardTriage(
  box: HTMLElement,
  card: KanbanCard,
  actions: CardActions,
): HTMLElement {
  box.setAttribute("data-card-id", card.id);
  box.setAttribute("data-focus-key", `kb-card-${card.id}`);
  box.setAttribute("tabindex", actions.isTabbable ? "0" : "-1");
  box.setAttribute("draggable", "true");
  if (actions.isFocused) box.classList.add("kb-card-focused");
  box.addEventListener("focus", () => actions.onFocus());
  box.addEventListener("focusin", () => actions.onFocus());
  box.addEventListener("dragstart", (event) => {
    if (actions.busy() || isEditableTarget(event.target)) {
      event.preventDefault();
      return;
    }
    actions.onDragStart(event, box);
  });
  box.addEventListener("dragend", () => actions.onDragEnd(box));
  return box;
}

/** O cartão de e-mail: quem escreveu, o assunto, a linha de resumo da triagem e a hora. */
function mailCardView(card: KanbanCard, actions: CardActions): HTMLElement {
  const title = card.mail?.sender || card.title;
  const { el: box, heading } = assistantCard(title, {
    className: "kb-card kb-mail-card",
    headingClassName: "kb-title",
    attrs: {
      "data-status": card.status,
      "data-kind": card.kind,
    },
  });
  box.append(
    h(
      "div",
      { class: "kb-head" },
      h(
        "div",
        { class: "kb-head-main" },
        heading,
        h("span", { class: "hub-tag", text: t("Mail") }),
      ),
      h("span", {
        class: "hub-note kb-time",
        text: receivedLabel(card.lastTs),
      }),
    ),
  );
  if (card.mail?.subject)
    box.append(h("div", { class: "kb-mail-subject", text: card.mail.subject }));
  if (card.summary)
    box.append(h("div", { class: "hub-note kb-summary", text: card.summary }));
  const reply = withFocusKey(
    contextualButton(
      t("Reply"),
      title,
      () => {
        if (actions.busy()) return;
        actions.onReply();
      },
      "",
      true,
    ),
    `kb-card-reply-${card.id}`,
  );
  reply.title = t(
    "Opens the reply draft in your mail app. Nothing is sent from here.",
  );
  const done = completeButton(card, actions);
  box.append(
    h(
      "div",
      { class: "kb-foot" },
      h("div", { class: "kb-actions" }, reply, done),
      moveMenu(card, actions.onMove),
    ),
  );
  return attachCardTriage(box, card, actions);
}

/** O cartão de uma sessão delegada (J11.4): agente e projeto, o estado e a retomada direta. */
function sessionCardView(card: KanbanCard, actions: CardActions): HTMLElement {
  const { el: box, heading } = assistantCard(card.title, {
    className: "kb-card kb-session-card",
    headingClassName: "kb-title",
    attrs: { "data-status": card.status, "data-kind": card.kind },
  });
  box.append(
    h(
      "div",
      { class: "kb-head" },
      heading,
      h("span", { class: "hub-tag", text: t("Delegated session") }),
    ),
  );
  const state =
    card.column === "feito"
      ? t("Session completed")
      : card.column === "afazer"
        ? t("Session in progress")
        : "";
  if (state)
    box.append(h("div", { class: "hub-note kb-summary", text: state }));
  const resume = withFocusKey(
    contextualButton(
      t("Resume this session"),
      card.title,
      () => {
        if (actions.busy()) return;
        actions.onResume();
      },
      "primary",
      true,
    ),
    `kb-card-resume-${card.id}`,
  );
  const done = completeButton(card, actions);
  box.append(
    h(
      "div",
      { class: "kb-foot" },
      h("div", { class: "kb-actions" }, resume, done),
      moveMenu(card, actions.onMove),
    ),
  );
  return attachCardTriage(box, card, actions);
}

function cardView(card: KanbanCard, actions: CardActions): HTMLElement {
  if (isMailCard(card)) return mailCardView(card, actions);
  if (isSessionCard(card)) return sessionCardView(card, actions);
  const { el: box, heading } = assistantCard(card.title, {
    className: "kb-card",
    headingClassName: "kb-title",
    attrs: { "data-status": card.status, "data-kind": card.kind },
  });
  const headMain = h("div", { class: "kb-head-main" }, heading);
  if (card.group)
    headMain.append(h("span", { class: "hub-tag", text: t("Group chat") }));
  const head = h(
    "div",
    { class: "kb-head" },
    headMain,
    h("span", { class: "hub-note kb-time", text: lastLabel(card.lastTs) }),
  );
  box.append(head);
  box.append(summaryView(card));
  const draft = shownDraft(card);
  if (draft) {
    const preview = h("div", {
      class: "kb-draft-preview",
      text: `“${draft}”`,
    });
    const field = h("textarea", {
      class: "kb-draft kb-draft-edit",
      rows: "3",
      "data-focus-key": `kb-card-draft-${card.id}`,
      "aria-label": contextualLabel(
        t("Edit the draft before approving"),
        card.title,
      ),
    }) as HTMLTextAreaElement;
    field.value = draft;
    field.addEventListener("blur", (e) => actions.onDraftBlur?.(e));
    const copy = withFocusKey(
      contextualButton(
        t("Copy draft"),
        card.title,
        () => {
          void navigator.clipboard
            ?.writeText(field.value)
            .then(() => actions.onCopied(t("Draft copied")));
        },
        "",
        true,
      ),
      `kb-card-copy-${card.id}`,
    );
    const approve = withFocusKey(
      contextualButton(
        t("Approve"),
        card.title,
        () => {
          if (
            actions.busy() ||
            approve.disabled ||
            !canApprove(card, field.value)
          )
            return;
          approve.disabled = true;
          actions.onApprove(field.value);
        },
        "primary",
        true,
      ),
      `kb-card-approve-${card.id}`,
    );
    approve.title = approveHint();
    const sync = () => {
      approve.disabled = !canApprove(card, field.value);
      approve.setAttribute("aria-disabled", String(approve.disabled));
      preview.textContent = field.value.trim() ? `“${field.value.trim()}”` : "";
    };
    field.addEventListener("input", sync);
    sync();
    const editor = h(
      "div",
      { class: "kb-draft-editor" },
      h("div", { class: "hub-note", text: t("Draft reply") }),
      field,
      h("div", { class: "kb-actions" }, copy),
      h("div", { class: "hub-note", text: approveHint() }),
    );
    if (card.draftExpiresAt)
      editor.append(
        h("div", {
          class: "hub-note kb-time",
          text: expiresLabel(card.draftExpiresAt),
        }),
      );
    editor.hidden = true;
    const toggleEdit = withFocusKey(
      contextualButton(
        t("Edit draft"),
        card.title,
        () => {
          const opening = editor.hidden;
          editor.hidden = !opening;
          preview.hidden = opening;
          const label = opening ? t("Hide draft") : t("Edit draft");
          toggleEdit.textContent = label;
          setContextualLabel(toggleEdit, label, card.title);
          toggleEdit.setAttribute("aria-expanded", String(opening));
          if (opening) field.focus?.();
        },
        "",
        true,
      ),
      `kb-card-edit-${card.id}`,
    );
    toggleEdit.setAttribute("aria-expanded", "false");
    const done = completeButton(card, actions);
    box.append(
      preview,
      editor,
      h(
        "div",
        { class: "kb-foot" },
        h("div", { class: "kb-actions" }, approve, toggleEdit, done),
        moveMenu(card, actions.onMove),
      ),
    );
    return attachCardTriage(box, card, actions);
  } else if (card.receipt) {
    box.append(
      h("div", {
        class: "hub-note kb-receipt",
        text: receiptLine(card.receipt),
      }),
    );
  } else {
    const note = statusNote(card);
    if (note && card.summary)
      box.append(h("div", { class: "hub-note", text: note }));
  }
  const done = completeButton(card, actions);
  box.append(
    h(
      "div",
      { class: "kb-foot" },
      done ? h("div", { class: "kb-actions" }, done) : null,
      moveMenu(card, actions.onMove),
    ),
  );
  return attachCardTriage(box, card, actions);
}

interface OrbitActions {
  onComplete: () => void;
  onOpen: () => void;
  busy: () => boolean;
}

/** O cartão do Orbit: a pendência, o cliente, o prazo e as duas ações. Nada daqui envia mensagem. */
function orbitCardView(card: OrbitCard, actions: OrbitActions): HTMLElement {
  const { el: box, heading } = assistantCard(card.title, {
    className: "kb-card kb-orbit-card",
    headingClassName: "kb-title",
    attrs: {
      "data-kind": "orbit",
      "data-column": card.column,
    },
  });
  box.append(
    h(
      "div",
      { class: "kb-head" },
      heading,
      h("span", { class: "hub-tag", text: "Orbit" }),
    ),
  );
  if (card.clientName)
    box.append(h("div", { class: "kb-mail-subject", text: card.clientName }));
  const meta = [dueLabel(card), overdueLabel(card)].filter(Boolean).join(" · ");
  if (meta)
    box.append(
      h("div", {
        class:
          card.overdue && !card.done
            ? "hub-note kb-due-overdue"
            : "hub-note kb-time",
        text: meta,
      }),
    );
  const foot = h("div", { class: "kb-actions" });
  if (canComplete(card)) {
    foot.append(
      withFocusKey(
        contextualButton(
          t("Complete in Orbit"),
          card.title,
          () => {
            if (!actions.busy()) actions.onComplete();
          },
          "primary",
          true,
        ),
        `kb-orbit-complete-${card.id}`,
      ),
    );
  }
  const reply = withFocusKey(
    contextualButton(
      t("Reply to PJ client"),
      card.title,
      () => {
        if (!actions.busy()) actions.onOpen();
      },
      "",
      true,
    ),
    `kb-orbit-reply-${card.id}`,
  );
  reply.title = t(
    "Opens Orbit. Nothing is sent from here; PJ messages are only sent after your approval in Orbit.",
  );
  foot.append(reply);
  box.append(h("div", { class: "kb-foot" }, foot));
  return box;
}

export async function kanbanPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "kanban",
      t("Conversation board"),
      t(
        "Conversations waiting on you, with a one-line summary and a draft reply. Nothing leaves without your explicit approval.",
      ),
      [],
      true,
    ),
  );
  const tasksBar = h("section", {
    class: "kb-tasks-bar",
    "aria-label": t("Tasks"),
  });
  const toolbar = h("div", { class: "kb-toolbar" });
  const techBar = h("section", {
    class: "kb-tech-bar",
    "aria-label": t("Technical"),
  });
  techBar.hidden = true;
  const undoSlot = h("div", { class: "kb-undo-slot" });
  const note = liveBannerSlot({ class: "hub-note kb-note" });
  const message = liveBannerSlot({
    class: "hub-note ac-error kb-message",
    politeness: "assertive",
  });
  const mailBox = h("div", {
    id: "kb-drawer-mail",
    class: "kb-mail kb-drawer",
    role: "region",
    "aria-label": t("Personal e-mail account"),
  });
  mailBox.hidden = true;
  const orbitBox = h("div", {
    id: "kb-drawer-orbit",
    class: "kb-mail kb-orbit kb-drawer",
    role: "region",
    "aria-label": t("Orbit (work)"),
  });
  orbitBox.hidden = true;
  const onboardingPromptSlot = h("div", { class: "kb-onboarding-slot" });
  const stateBox = h("div", { class: "hub-state-slot" });
  const columns = anchor("kanban.board", h("div", { class: "kb-board" }));
  page.append(
    tasksBar,
    toolbar,
    techBar,
    undoSlot,
    note.el,
    message.el,
    mailBox,
    orbitBox,
    onboardingPromptSlot,
    stateBox,
    columns,
  );

  interface KanbanPageState {
    sourceFilter: KanbanSourceFilter;
    searchQuery: string;
    openDrawer: "mail" | "orbit" | null;
    terminalOverrides?: Array<[KanbanColumn, boolean]>;
    viewMode?: KanbanViewMode;
    techProjectFilter?: string;
    techWipLimit?: number;
  }

  const navTarget = ctx.consumeNavigationTarget?.() ?? null;
  let pendingTargetCardId: string | null = navTarget?.cardId ?? null;
  const savedState = ctx.getPageState?.<KanbanPageState>("kanban");
  let board: KanbanBoard | null = null;
  let tasks: TodoItem[] = [];
  let tasksShortcuts: TodoShortcutSettings | null = null;
  let tasksError = "";
  let taskText = "";
  let taskThinking = false;
  let taskProposal: TodoProposal | null = null;
  let taskInputEl: HTMLInputElement | null = null;
  let editingTaskId: string | null = null;
  let editingTaskDraft: {
    id: string;
    text: string;
    due_date: string;
    due_time: string;
    priority: TodoPriority;
  } | null = null;
  let editingTaskSaving = false;
  let editingTaskError = "";
  let taskEditorEl: HTMLElement | null = null;

  function seedTaskEditDraft(item: TodoItem) {
    editingTaskDraft = {
      id: item.id,
      text: item.text,
      due_date: item.due_date ?? "",
      due_time: item.due_date ? (item.due_time ?? "") : "",
      priority: item.priority,
    };
  }
  let lastDrawTodayIso = todayIsoLocal();
  let accounts: MailAccounts | null = null;
  let cleanup: CleanupView | null = null;
  let orbit: OrbitBoard | null = null;
  let orbitClients: OrbitClient[] = [];
  let orbitMessage = "";
  let sourceFilter: KanbanSourceFilter = savedState?.sourceFilter ?? "all";
  let searchQuery = savedState?.searchQuery ?? "";
  let lastFilterEmptyKey = "";
  let openDrawer: "mail" | "orbit" | null = savedState?.openDrawer ?? null;
  let viewMode: KanbanViewMode = savedState?.viewMode ?? "pessoal";
  let techProjectFilter: string =
    savedState?.techProjectFilter ?? ALL_PROJECTS_FILTER;
  let techWipLimit: number = clampTechWipLimit(
    savedState?.techWipLimit ?? DEFAULT_TECH_WIP_LIMIT,
  );
  /** Staging efêmero só em memória (MC03: sem segundo quadro persistente). Reverter ou concluir limpa. */
  const techColumnOverrides = new Map<string, TechColumn>();
  /** Cartões técnicos com resumo somente leitura expandido em memória. */
  const expandedTechSummaryIds = new Set<string>();
  let visibleTechColumns: Array<{ column: TechColumn; cardIds: string[] }> = [];
  const visibleTechByTriageId = new Map<string, TechCardProjection>();
  let focusedTechTriageId: string | null = null;
  let lastTechExecutingCount = 0;
  let mcVisao: McVisao | null = null;
  let mcDelegacoes: McRegistroDelegacao[] = [];
  let mcRecordFormItem: TechCardProjection | null = null;
  let mcRecordBusy = false;
  let mcRecordError: string | null = null;
  let mcRecordErrorKind: "repo" | "panel" | null = null;
  let mcRecordDraft: {
    repo: string;
    pasta: string;
    branch: string;
    mcpHabilitado: boolean;
  } | null = null;
  let mcDelegarItem: TechCardProjection | null = null;
  let mcDelegarAgente: McAgente = "claude";
  let mcDelegarModo: McModoDelegacao = "planejar";
  let mcDelegarPrompt = "";
  let mcPrevia: McPreviaDelegacao | null = null;
  let mcDelegarBusy = false;
  let mcDelegarError: string | null = null;
  let mcDelegarErrorKind: "prompt" | "panel" | null = null;
  let mcDelegarCanPlanFallback = false;
  let mcDelegarNeedsReserve = false;
  let mcTransfItem: TechCardProjection | null = null;
  let mcTransfOrigem: McRegistroDelegacao | null = null;
  let mcTransfAgente: McAgente = "codex";
  let mcTransfPrompt = "";
  let mcTransfPendencias = "";
  let mcPreviaTransf: McPreviaTransferencia | null = null;
  let mcTransfError: string | null = null;
  let mcFilaVisao: McVisaoFilaProjeto | null = null;
  let mcFilaLoading = false;
  let mcFilaSaving = false;
  let mcFilaSeq = 0;
  let techCards: TechCardProjection[] = [];
  let mcFilaError: string | null = null;
  let mcTransfErrorKind: "prompt" | "panel" | null = null;
  const mcPanelScope = createInlineEditorScope();
  let mcPanelEl: HTMLElement | null = null;
  let pendingMcPanelFocusKey: string | null = null;
  const terminalOverrides = new Map<KanbanColumn, boolean>(
    savedState?.terminalOverrides ?? [],
  );

  function persistState() {
    ctx.setPageState?.<KanbanPageState>("kanban", {
      sourceFilter,
      searchQuery,
      openDrawer,
      terminalOverrides: [...terminalOverrides.entries()],
      viewMode,
      techProjectFilter,
      techWipLimit,
    });
  }
  /** Os itens que o dono tirou de cada grupo antes do clique. */
  const unchecked = new Map<string, Set<string>>();
  let busy = false;
  let loaded = false;
  let loadError: string | null = null;
  let left = false;
  let onboardingPromptHidden = false;
  let orbitFormEl: HTMLElement | null = null;
  let pendingBoardRefresh = false;
  let pendingTasksRefresh = false;

  const triage = createKanbanTriageController();
  let visibleTriageColumns: TriageColumnList = [];
  const visibleCardsById = new Map<string, KanbanCard>();
  const visibleTodosById = new Map<string, TodoItem>();
  const cardElements = new Map<string, HTMLElement>();
  let dropZones: Array<{ el: HTMLElement; col: KanbanColumn }> = [];
  let draggingEl: HTMLElement | null = null;
  let moveUndoTimer: ReturnType<typeof setTimeout> | null = null;
  let undoNoticeTimer: ReturnType<typeof setTimeout> | null = null;
  let targetFocusTimer: ReturnType<typeof setTimeout> | null = null;
  let undoAnnouncement = "";
  const handledKeyEvents = new WeakSet<Event>();

  function clearMoveUndoTimer() {
    if (moveUndoTimer !== null) {
      clearTimeout(moveUndoTimer);
      moveUndoTimer = null;
    }
  }

  function clearUndoNoticeTimer() {
    if (undoNoticeTimer !== null) {
      clearTimeout(undoNoticeTimer);
      undoNoticeTimer = null;
    }
  }

  function clearTargetFocusTimer() {
    if (targetFocusTimer !== null) {
      clearTimeout(targetFocusTimer);
      targetFocusTimer = null;
    }
  }

  function focusTargetCard(cardId: string) {
    if (left) return;
    const el = cardElements.get(cardId);
    if (!el) return;
    syncFocusedCard(cardId, true);
    scrollIntoViewRespectingMotion(el, { block: "center" });
  }

  function draggingCard(): KanbanCard | null {
    const id = triage.draggingCardId;
    if (!id || parseTodoTriageId(id) !== null) return null;
    return (
      visibleCardsById.get(id) ?? board?.cards.find((c) => c.id === id) ?? null
    );
  }

  function draggingTodo(): TodoItem | null {
    const id = triage.draggingCardId;
    const taskId = parseTodoTriageId(id);
    if (!taskId) return null;
    return (
      (id ? visibleTodosById.get(id) : null) ??
      tasks.find((item) => item.id === taskId && !item.deleted_at) ??
      null
    );
  }

  function canDropDraggingItem(col: KanbanColumn): boolean {
    const card = draggingCard();
    if (card) return canDropCard(card, col);
    const todo = draggingTodo();
    if (todo) return canDropTodo(todo, col, lastDrawTodayIso);
    return false;
  }

  function clearDropVisuals() {
    if (draggingEl) {
      draggingEl.classList.remove("kb-card-dragging");
      draggingEl = null;
    }
    for (const zone of dropZones) {
      zone.el.classList.remove("kb-drop-valid");
      zone.el.classList.remove("kb-drop-over");
    }
  }

  function startCardDrag(card: KanbanCard, event: Event, el: HTMLElement) {
    triage.startDrag(card.id);
    draggingEl = el;
    el.classList.add("kb-card-dragging");
    const dt = (event as DragEvent).dataTransfer;
    if (dt) {
      dt.effectAllowed = "move";
      dt.setData?.("text/plain", card.id);
    }
    for (const zone of dropZones) {
      zone.el.classList.toggle("kb-drop-valid", canDropCard(card, zone.col));
      zone.el.classList.remove("kb-drop-over");
    }
  }

  function startTodoDrag(item: TodoItem, event: Event, el: HTMLElement) {
    const dragId = todoTriageId(item.id);
    triage.startDrag(dragId);
    draggingEl = el;
    el.classList.add("kb-card-dragging");
    const dt = (event as DragEvent).dataTransfer;
    if (dt) {
      dt.effectAllowed = "move";
      dt.setData?.("text/plain", dragId);
    }
    for (const zone of dropZones) {
      zone.el.classList.toggle(
        "kb-drop-valid",
        canDropTodo(item, zone.col, lastDrawTodayIso),
      );
      zone.el.classList.remove("kb-drop-over");
    }
  }

  function finishCardDrag(flushPending: boolean) {
    clearDropVisuals();
    const { shouldFlushRefresh } = triage.endDrag();
    if (flushPending && shouldFlushRefresh && !busy && !left) {
      void load();
      void loadTasks();
    }
  }

  function wireDropZone(el: HTMLElement, col: KanbanColumn) {
    dropZones.push({ el, col });
    el.addEventListener("dragover", (event) => {
      const dt = (event as DragEvent).dataTransfer;
      if (!canDropDraggingItem(col)) {
        if (dt) dt.dropEffect = "none";
        el.classList.remove("kb-drop-over");
        return;
      }
      event.preventDefault();
      if (dt) dt.dropEffect = "move";
      triage.setOverColumn(col);
      el.classList.add("kb-drop-over");
    });
    el.addEventListener("dragleave", (event) => {
      const related = (event as DragEvent).relatedTarget as Node | null;
      if (related && el.contains?.(related)) return;
      el.classList.remove("kb-drop-over");
      if (triage.overColumn === col) triage.setOverColumn(null);
    });
    el.addEventListener("drop", (event) => {
      event.preventDefault();
      const card = draggingCard();
      const todo = draggingTodo();
      finishCardDrag(false);
      if (card && canDropCard(card, col)) {
        void move(card, col);
      } else if (todo && canDropTodo(todo, col, lastDrawTodayIso)) {
        void moveTodo(todo, col);
      }
    });
  }

  function syncFocusedCard(cardId: string | null, shouldFocusDom = false) {
    triage.setFocused(cardId);
    const firstId = visibleTriageColumns.find((c) => c.cardIds.length > 0)
      ?.cardIds[0];
    const tabbableId =
      cardId && cardElements.has(cardId) ? cardId : (firstId ?? null);
    for (const [id, el] of cardElements) {
      const focused = id === cardId;
      el.classList.toggle("kb-card-focused", focused);
      el.setAttribute("tabindex", id === tabbableId ? "0" : "-1");
    }
    if (shouldFocusDom && cardId) {
      cardElements.get(cardId)?.focus?.();
    }
  }

  const searchInput = h("input", {
    type: "search",
    class: "kb-search",
    "aria-label": t("Search conversations…"),
    placeholder: t("Search conversations…"),
    value: searchQuery,
  }) as HTMLInputElement;
  searchInput.value = searchQuery;
  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value ?? "";
    persistState();
    draw();
  });

  const filterButtons = new Map<KanbanSourceFilter, HTMLButtonElement>();
  const filterGroup = h("div", {
    class: "kb-filter-group",
    role: "group",
    "aria-label": t("Filter by source"),
  });
  const sourceFilters: [KanbanSourceFilter, string][] = [
    ["all", t("All items")],
    ["tarefas", t("Tasks")],
    ["whatsapp", "WhatsApp"],
    ["email", t("E-mail")],
    ["orbit", "Orbit"],
    ["sessao", t("Sessions")],
    ["github", "GitHub"],
  ];
  for (const [key, label] of sourceFilters) {
    const pill = h("button", {
      type: "button",
      class: "kb-filter-pill",
      "data-filter": key,
      text: label,
    }) as HTMLButtonElement;
    pill.addEventListener("click", () => {
      sourceFilter = key;
      persistState();
      syncFilterPills();
      draw();
    });
    filterButtons.set(key, pill);
    filterGroup.append(pill);
  }

  function syncFilterPills() {
    for (const [key, pill] of filterButtons) {
      const active = key === sourceFilter;
      pill.classList.toggle("is-active", active);
      pill.setAttribute("aria-pressed", String(active));
    }
  }
  syncFilterPills();

  const mailTrigger = h("button", {
    type: "button",
    class: "kb-tool-btn",
    "data-drawer": "mail",
    "aria-controls": "kb-drawer-mail",
    "aria-expanded": "false",
    text: t("E-mail"),
  }) as HTMLButtonElement;
  mailTrigger.addEventListener("click", () => {
    if (openDrawer === "mail") {
      setOpenDrawer(null, { restoreFocus: true });
    } else {
      setOpenDrawer("mail", { focusDrawer: true });
    }
  });

  const orbitTrigger = h("button", {
    type: "button",
    class: "kb-tool-btn",
    "data-drawer": "orbit",
    "aria-controls": "kb-drawer-orbit",
    "aria-expanded": "false",
    text: "Orbit",
  }) as HTMLButtonElement;
  orbitTrigger.addEventListener("click", () => {
    if (openDrawer === "orbit") {
      setOpenDrawer(null, { restoreFocus: true });
    } else {
      setOpenDrawer("orbit", { focusDrawer: true });
    }
  });

  const viewButtons = new Map<KanbanViewMode, HTMLButtonElement>();
  const viewSwitch = h("div", {
    class: "kb-view-switch",
    role: "group",
    "aria-label": t("Board view"),
  });
  for (const [mode, label] of [
    ["pessoal", t("Personal")],
    ["tecnico", t("Technical")],
  ] as const) {
    const pill = h("button", {
      type: "button",
      class: "kb-view-pill",
      "data-view-mode": mode,
      "data-focus-key": `kb-view-${mode}`,
      text: label,
    }) as HTMLButtonElement;
    pill.addEventListener("click", () => {
      if (viewMode === mode) return;
      if (mode !== "tecnico") {
        closeMcPanels({ restoreFocus: false, redraw: false });
      }
      viewMode = mode;
      persistState();
      syncViewPills();
      if (viewMode === "tecnico") {
        void loadFila(activeFilaRepo());
      }
      draw();
    });
    viewButtons.set(mode, pill);
    viewSwitch.append(pill);
  }
  function syncViewPills() {
    for (const [mode, pill] of viewButtons) {
      const active = mode === viewMode;
      pill.classList.toggle("is-active", active);
      pill.setAttribute("aria-pressed", String(active));
    }
  }
  syncViewPills();

  const terminalToggles = h("div", { class: "kb-terminal-toggles" });

  toolbar.append(
    h(
      "div",
      { class: "kb-toolbar-filters" },
      viewSwitch,
      h("div", { class: "kb-search-wrap" }, icon("search"), searchInput),
      filterGroup,
    ),
    h(
      "div",
      { class: "kb-toolbar-tools" },
      mailTrigger,
      orbitTrigger,
      terminalToggles,
    ),
  );

  function syncDrawers() {
    const inTech = viewMode === "tecnico";
    const hasMail = !inTech && Boolean(accounts || cleanup);
    mailTrigger.hidden = !hasMail;
    if (hasMail) {
      const n = cleanupItemCount(cleanup);
      const personal = accounts?.personal ?? null;
      mailTrigger.textContent =
        n > 0
          ? t("Cleanup ({count})", { count: String(n) })
          : personal
            ? t("E-mail")
            : t("Mail · setup");
    }
    const mailOpen = openDrawer === "mail" && hasMail;
    mailBox.hidden = !mailOpen;
    mailTrigger.classList.toggle("is-active", mailOpen);
    mailTrigger.setAttribute("aria-expanded", String(mailOpen));

    const hasOrbit = !inTech && Boolean(orbit || orbitMessage);
    orbitTrigger.hidden = !hasOrbit;
    if (hasOrbit) {
      orbitTrigger.textContent = connected(orbit)
        ? t("Orbit · New pendency")
        : t("Orbit · Disconnected");
    }
    const orbitOpen = openDrawer === "orbit" && hasOrbit;
    orbitBox.hidden = !orbitOpen;
    orbitTrigger.classList.toggle("is-active", orbitOpen);
    orbitTrigger.setAttribute("aria-expanded", String(orbitOpen));
  }

  function focusDrawer(drawer: "mail" | "orbit") {
    const box = drawer === "mail" ? mailBox : orbitBox;
    if (box.hidden) return;
    const target = getFocusable(box)[0] ?? box;
    if (target === box && box.getAttribute("tabindex") === null) {
      box.setAttribute("tabindex", "-1");
    }
    target.focus?.();
  }

  function activeCardOrSearch(): HTMLElement {
    const activeEl = triage.focusedCardId
      ? cardElements.get(triage.focusedCardId)
      : null;
    if (activeEl && columns.contains(activeEl)) return activeEl;
    return searchInput;
  }

  function isNodeInProtectedEditor(node: Node | null): boolean {
    if (!node || node === document.body) return false;
    const el = node as HTMLElement;
    if (
      columns.contains(el) &&
      ((el.tagName === "TEXTAREA" && el.classList.contains("kb-draft-edit")) ||
        (el.tagName === "INPUT" && el.classList.contains("kb-gate-input")))
    ) {
      return true;
    }
    if (taskEditorEl?.contains(el)) {
      return true;
    }
    if (!orbitBox.hidden && orbitFormEl && orbitFormEl.contains(el)) {
      return true;
    }
    return false;
  }

  function isEditingDraftOrOrbitForm(): boolean {
    return isNodeInProtectedEditor(document.activeElement);
  }

  function flushDeferredRefreshes(nextTarget?: Node | null) {
    if (left) return;
    const stillEditing =
      nextTarget !== undefined
        ? isNodeInProtectedEditor(nextTarget)
        : isEditingDraftOrOrbitForm();
    if (stillEditing) return;
    const runBoard = pendingBoardRefresh;
    const runTasks = pendingTasksRefresh;
    pendingBoardRefresh = false;
    pendingTasksRefresh = false;
    if (runBoard && !busy && triage.requestRefresh()) {
      void load();
    }
    if (runTasks) {
      void loadTasks();
    }
  }

  function setOpenDrawer(
    next: "mail" | "orbit" | null,
    opts?: { focusDrawer?: boolean; restoreFocus?: boolean },
  ) {
    const previous = openDrawer;
    openDrawer = next;
    persistState();
    syncDrawers();
    if (next !== null && opts?.focusDrawer) {
      focusDrawer(next);
    } else if (next === null && previous !== null && opts?.restoreFocus) {
      const trigger = previous === "mail" ? mailTrigger : orbitTrigger;
      if (!trigger.hidden) trigger.focus?.();
    }
    if (previous === "orbit" && next !== "orbit") {
      flushDeferredRefreshes(null);
    }
  }

  function drawUndoBanner() {
    redrawPreservingFocus(
      undoSlot,
      () => {
        const moveUndo = triage.pendingUndo;
        if (moveUndo) {
          const undoBtn = h(
            "button",
            {
              type: "button",
              class: "hub-btn sm kb-undo-btn",
              "data-undo-move": "true",
              "data-focus-key": "kb-undo-move",
              "aria-label": `${t("Undo")} (Ctrl+Z)`,
              onclick: () => void undoMove(),
            },
            h("span", { text: t("Undo") }),
            h("kbd", { class: "kb-kbd", text: "Ctrl+Z" }),
          );
          undoSlot.append(
            statusBanner(
              { class: "kb-undo kb-undo-move", dedupeKey: "kanban-move-undo" },
              h("span", {
                class: "kb-undo-text",
                text: movedBannerText(moveUndo.title, moveUndo.to),
              }),
              undoBtn,
            ),
          );
        } else if (undoAnnouncement) {
          undoSlot.append(
            statusBanner(
              { class: "kb-undo kb-undo-done", dedupeKey: "kanban-move-undo" },
              h("span", { class: "kb-undo-text", text: undoAnnouncement }),
            ),
          );
        } else {
          resetBannerDedupe("kanban-move-undo", "polite");
        }
        if (!cleanup?.undo) {
          resetBannerDedupe("kanban-mail-undo", "polite");
          return;
        }
        const { batch, count } = cleanup.undo;
        undoSlot.append(
          statusBanner(
            { class: "kb-undo", dedupeKey: "kanban-mail-undo" },
            h("span", {
              class: "kb-time",
              text: t("{count} messages archived", { count: String(count) }),
            }),
            withFocusKey(
              button(t("Undo"), () => void undo(batch), "", true),
              "kb-undo-mail",
            ),
          ),
        );
      },
      { fallback: activeCardOrSearch },
    );
  }

  function drawTerminalToggles(
    counts: Record<KanbanColumn, number>,
    shown: KanbanColumn[],
  ) {
    redrawPreservingFocus(
      terminalToggles,
      () => {
        for (const col of TERMINAL_COLUMNS) {
          const active = shown.includes(col);
          const btn = h("button", {
            type: "button",
            class: active
              ? "kb-tool-btn kb-col-toggle is-active"
              : "kb-tool-btn kb-col-toggle",
            "data-toggle-column": col,
            "data-focus-key": `kb-toggle-col-${col}`,
            "aria-pressed": String(active),
            text: `${columnTitle(col)} (${counts[col]})`,
          }) as HTMLButtonElement;
          btn.addEventListener("click", () => {
            terminalOverrides.set(col, !active);
            persistState();
            draw();
          });
          wireDropZone(btn, col);
          terminalToggles.append(btn);
        }
      },
      { fallback: () => searchInput },
    );
  }

  function drawOnboardingPrompt() {
    redrawPreservingFocus(
      onboardingPromptSlot,
      () => {
        if (!loaded || onboardingPromptHidden || !isOnboardingIncomplete())
          return;
        onboardingPromptSlot.append(
          onboardingReopenPrompt({
            onOpen: () => ctx.navigate("onboarding"),
            onHide: () => {
              onboardingPromptHidden = true;
              drawOnboardingPrompt();
            },
          }),
        );
      },
      { fallback: activeCardOrSearch },
    );
  }

  function drawTasksBar() {
    redrawPreservingFocus(
      tasksBar,
      () => {
        const openCount = openTodosCount(tasks);
        const input = h("input", {
          type: "text",
          class: "kb-task-input",
          "data-focus-key": "kb-task-input",
          value: taskText,
          placeholder: t("What do you need to do?"),
          "aria-label": t("New task"),
          spellcheck: "false",
        }) as HTMLInputElement;
        taskInputEl = input;
        const proposeBtn = withFocusKey(
          button(
            taskThinking ? t("Thinking…") : t("Propose"),
            () => void proposeHubTask(),
            "primary",
            true,
          ),
          "kb-task-propose",
        ) as HTMLButtonElement;
        proposeBtn.disabled = taskThinking || taskText.trim() === "";
        input.addEventListener("input", () => {
          taskText = input.value;
          proposeBtn.disabled = taskThinking || taskText.trim() === "";
        });
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (!proposeBtn.disabled) void proposeHubTask();
          }
        });
        tasksBar.append(
          h(
            "div",
            { class: "kb-tasks-bar-head" },
            sectionHeading(t("Tasks"), "kb-col-title"),
            openCount > 0
              ? h("span", {
                  class: "hub-tag kb-count kb-count-accent",
                  text: String(openCount),
                })
              : null,
            withFocusKey(
              button(t("See all"), () => ctx.navigate("tasks"), "subtle", true),
              "kb-tasks-see-all",
            ),
          ),
          h("div", { class: "kb-task-input-row" }, input, proposeBtn),
        );
        if (tasksError) {
          tasksBar.append(
            h(
              "div",
              { class: "kb-task-err-row" },
              alertBanner({
                class: "hub-note ac-error",
                dedupeKey: "kanban-tasks-error",
                text: tasksError,
              }),
              withFocusKey(
                button(t("Retry"), () => void loadTasks(), "subtle", true),
                "kb-tasks-retry",
              ),
            ),
          );
        }
        if (taskProposal) {
          const editor = createProposalEditor({
            proposal: taskProposal,
            shortcuts: tasksShortcuts ?? undefined,
            confirmLabel: t("Confirm task"),
            discardLabel: t("Discard"),
            onConfirmed: () => {
              taskProposal = null;
              taskText = "";
              drawTasksBar();
              taskInputEl?.focus?.();
              void loadTasks();
              void ctx.refreshCounters?.();
            },
            onDiscard: () => {
              taskProposal = null;
              drawTasksBar();
              taskInputEl?.focus?.();
            },
          });
          tasksBar.append(h("div", { class: "kb-task-proposal" }, editor.el));
        }
      },
      { fallback: () => taskInputEl ?? searchInput },
    );
  }

  async function proposeHubTask() {
    const clean = taskText.trim();
    if (!clean || taskThinking) return;
    taskThinking = true;
    tasksError = "";
    drawTasksBar();
    try {
      taskProposal = await TasksBridge.proposeFromText(clean);
    } catch (err) {
      tasksError = userErrorText(err, "Não foi possível propor a tarefa.", {
        context: "hub.kanban.proposeTask",
      });
    } finally {
      taskThinking = false;
      if (!left) drawTasksBar();
    }
  }

  async function loadTasks() {
    if (!IS_TAURI) {
      tasks = [];
      tasksShortcuts = null;
      if (!left) draw();
      return;
    }
    try {
      const snap = await TasksBridge.stateOrThrow();
      if (left) return;
      tasks = Array.isArray(snap?.items) ? snap.items : [];
      tasksShortcuts = snap?.shortcuts ?? null;
      tasksError = "";
    } catch (err) {
      if (left) return;
      tasksError = userErrorText(err, "Não foi possível carregar as tarefas.", {
        context: "hub.kanban.loadTasks",
      });
    }
    draw();
  }

  function closeTaskEditor(restoreTaskId?: string) {
    if (editingTaskId === null) return;
    editingTaskId = null;
    editingTaskDraft = null;
    editingTaskSaving = false;
    editingTaskError = "";
    draw();
    if (restoreTaskId) {
      const triageKey = todoTriageId(restoreTaskId);
      const cardEl = cardElements.get(triageKey);
      const titleBtn = cardEl?.querySelector?.(
        ".kb-task-title",
      ) as HTMLElement | null;
      if (titleBtn) {
        titleBtn.focus?.();
      } else {
        syncFocusedCard(triageKey, true);
      }
    }
    flushDeferredRefreshes(null);
  }

  async function saveEditedHubTask(input: UpdateTaskInput) {
    if (editingTaskSaving) return;
    const trimmed = input.text?.trim() ?? "";
    if (!trimmed) {
      editingTaskError = "Informe um título para a tarefa.";
      draw();
      return;
    }
    editingTaskSaving = true;
    editingTaskError = "";
    draw();
    try {
      const updated = await TasksBridge.update({ ...input, text: trimmed });
      if (left) return;
      if (updated?.id) {
        tasks = tasks.map((it) => (it.id === updated.id ? updated : it));
      }
      editingTaskSaving = false;
      editingTaskId = null;
      editingTaskDraft = null;
      editingTaskError = "";
      await loadTasks();
      if (left) return;
      void ctx.refreshCounters?.();
      syncFocusedCard(todoTriageId(input.id), true);
      flushDeferredRefreshes(null);
    } catch (err) {
      if (left) return;
      editingTaskSaving = false;
      editingTaskError = userErrorText(
        err,
        "Não foi possível atualizar a tarefa.",
        { context: "hub.kanban.saveTask" },
      );
      draw();
    }
  }

  function hubTodoMoveMenu(
    item: TodoItem,
    todayIso: string,
    onMove: (to: KanbanColumn) => void,
  ): HTMLElement {
    const select = h("select", {
      class: "kb-move",
      "data-focus-key": `kb-task-move-${item.id}`,
      "aria-label": contextualLabel(t("Move to…"), item.text),
    }) as HTMLSelectElement;
    select.append(h("option", { value: "", text: t("Move to…") }));
    for (const column of todoMoveTargets(item, todayIso)) {
      select.append(h("option", { value: column, text: columnTitle(column) }));
    }
    select.addEventListener("change", () => {
      const to = select.value as KanbanColumn;
      select.value = "";
      if (to) onMove(to);
    });
    return select;
  }

  function hubTodoInlineEditor(item: TodoItem): HTMLElement {
    if (!editingTaskDraft || editingTaskDraft.id !== item.id) {
      seedTaskEditDraft(item);
    }
    const draft = editingTaskDraft;
    if (!draft) return h("div");

    const titleField = labeledField({
      label: t("Title"),
      fieldClass: "kb-task-edit-group",
      labelClass: "kb-task-edit-label",
      idPrefix: "kb-task-title",
      attrs: {
        type: "text",
        class: "kb-task-edit-input",
        "data-focus-key": `kb-task-edit-title-${item.id}`,
        value: draft.text,
        spellcheck: "false",
      },
    });
    const titleInput = titleField.control;
    titleInput.value = draft.text;

    const dateField = labeledField({
      label: t("Date"),
      fieldClass: "kb-task-edit-group",
      labelClass: "kb-task-edit-label",
      idPrefix: "kb-task-date",
      attrs: {
        type: "date",
        class: "kb-task-edit-field",
        "data-focus-key": `kb-task-edit-date-${item.id}`,
        value: draft.due_date,
      },
    });
    const dateInput = dateField.control;
    dateInput.value = draft.due_date;

    const timeField = labeledField({
      label: t("Time"),
      fieldClass: "kb-task-edit-group",
      labelClass: "kb-task-edit-label",
      idPrefix: "kb-task-time",
      attrs: {
        type: "time",
        class: "kb-task-edit-field",
        "data-focus-key": `kb-task-edit-time-${item.id}`,
        value: draft.due_date ? draft.due_time : "",
      },
    });
    const timeInput = timeField.control;
    timeInput.value = draft.due_date ? draft.due_time : "";
    timeInput.disabled = !dateInput.value;

    const priorityField = labeledField({
      tag: "select",
      label: "Prioridade",
      fieldClass: "kb-task-edit-group",
      labelClass: "kb-task-edit-label",
      idPrefix: "kb-task-priority",
      attrs: {
        class: "kb-task-edit-field",
        "data-focus-key": `kb-task-edit-priority-${item.id}`,
      },
      children: PRIORITY_ORDER.map((p) => {
        const opt = h("option", {
          value: p,
          text: PRIORITY_LABELS[p],
        }) as HTMLOptionElement;
        if (p === draft.priority) opt.selected = true;
        return opt;
      }),
    });
    const prioritySelect = priorityField.control;
    prioritySelect.value = draft.priority;

    const submit = () => {
      const text = titleInput.value.trim();
      if (!text || editingTaskSaving) return;
      const dueDate = dateInput.value.trim() || null;
      const dueTime =
        dueDate && timeInput.value.trim() ? timeInput.value.trim() : null;
      void saveEditedHubTask({
        id: item.id,
        text,
        due_date: dueDate,
        due_time: dueTime,
        priority: prioritySelect.value as TodoPriority,
      });
    };

    const saveBtn = withFocusKey(
      button(t("Save"), submit, "primary", true),
      `kb-task-edit-save-${item.id}`,
    ) as HTMLButtonElement;
    const cancelBtn = withFocusKey(
      button(t("Cancel"), () => closeTaskEditor(item.id), "subtle", true),
      `kb-task-edit-cancel-${item.id}`,
    );

    const syncDisabled = () => {
      saveBtn.disabled = editingTaskSaving || titleInput.value.trim() === "";
      saveBtn.setAttribute("aria-disabled", String(saveBtn.disabled));
    };
    syncDisabled();
    titleInput.addEventListener("input", () => {
      draft.text = titleInput.value;
      syncDisabled();
    });
    const syncDateDraft = () => {
      draft.due_date = dateInput.value;
      timeInput.disabled = !dateInput.value;
      if (!dateInput.value) {
        draft.due_time = "";
        timeInput.value = "";
      }
    };
    dateInput.addEventListener("input", syncDateDraft);
    dateInput.addEventListener("change", syncDateDraft);
    const syncTimeDraft = () => {
      draft.due_time = dateInput.value ? timeInput.value : "";
    };
    timeInput.addEventListener("input", syncTimeDraft);
    timeInput.addEventListener("change", syncTimeDraft);
    prioritySelect.addEventListener("change", () => {
      draft.priority = prioritySelect.value as TodoPriority;
    });

    const editor = h(
      "div",
      {
        class: "kb-task-editor",
        "data-task-editor": item.id,
      },
      titleField.el,
      h("div", { class: "kb-task-edit-grid" }, dateField.el, timeField.el),
      priorityField.el,
      editingTaskError
        ? alertBanner({
            class: "hub-note ac-error",
            dedupeKey: "kanban-task-edit-error",
            text: editingTaskError,
          })
        : null,
      h("div", { class: "kb-task-edit-actions" }, cancelBtn, saveBtn),
    );
    editor.addEventListener("keydown", (event) => {
      const e = event as KeyboardEvent;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeTaskEditor(item.id);
        return;
      }
      if (
        e.key === "Enter" &&
        !e.shiftKey &&
        (e.target === titleInput ||
          e.target === dateInput ||
          e.target === timeInput)
      ) {
        e.preventDefault();
        submit();
      }
    });
    for (const control of [
      titleInput,
      dateInput,
      timeInput,
      prioritySelect,
      saveBtn,
      cancelBtn,
    ]) {
      control.addEventListener("blur", (e) =>
        flushDeferredRefreshes(
          ((e as FocusEvent).relatedTarget as Node | null) ?? null,
        ),
      );
    }
    taskEditorEl = editor;
    return editor;
  }

  function hubTodoCardView(
    item: TodoItem,
    now: number,
    opts: {
      isFocused: boolean;
      isTabbable: boolean;
      onFocus: () => void;
    },
  ): HTMLElement {
    const triageKey = todoTriageId(item.id);
    const todayIso = todayIsoLocal(new Date(now));
    const due = formatDueLabel(item, new Date(now));
    const overdue = !item.done && !!item.due_date && item.due_date < todayIso;
    const isEditing = editingTaskId === item.id;
    const toggle = h("input", {
      type: "checkbox",
      class: "kb-task-check control-checkbox",
      "data-focus-key": `kb-task-check-${item.id}`,
      "aria-label": contextualLabel(
        item.done ? "Reabrir" : t("Mark done"),
        item.text,
      ),
    }) as HTMLInputElement;
    toggle.checked = item.done;
    toggle.addEventListener("change", () => {
      if (editingTaskId === item.id) {
        editingTaskId = null;
        editingTaskDraft = null;
        editingTaskError = "";
      }
      void TasksBridge.toggleDone(item.id, !item.done).then(
        () => {
          void loadTasks();
          void ctx.refreshCounters?.();
        },
        (err) => {
          toggle.checked = item.done;
          tasksError = userErrorText(
            err,
            "Não foi possível atualizar a tarefa.",
            { context: "hub.kanban.toggleTask" },
          );
          drawTasksBar();
        },
      );
    });

    const titleBtn = h("button", {
      type: "button",
      class: "kb-title kb-task-title",
      "data-focus-key": `kb-task-title-${item.id}`,
      "aria-expanded": String(isEditing),
      text: item.text,
      onclick: () => {
        if (editingTaskId === item.id) {
          closeTaskEditor(item.id);
        } else {
          editingTaskId = item.id;
          seedTaskEditDraft(item);
          editingTaskError = "";
          draw();
          const input = columns.querySelector?.(
            `[data-focus-key="kb-task-edit-title-${item.id}"]`,
          ) as HTMLInputElement | null;
          input?.focus?.();
        }
      },
    });

    const classes = ["kb-card", "kb-task-card"];
    if (item.done) classes.push("is-done");
    if (isEditing) classes.push("is-editing");
    if (opts.isFocused) classes.push("kb-card-focused");

    const el = h(
      "div",
      {
        class: classes.join(" "),
        "data-task-id": item.id,
        "data-card-id": triageKey,
        "data-focus-key": `kb-task-${item.id}`,
        "data-kind": "tarefa",
        tabindex: opts.isTabbable ? "0" : "-1",
        draggable: isEditing ? "false" : "true",
      },
      h("div", { class: "kb-task-head" }, toggle, titleBtn),
      h(
        "div",
        { class: "kb-task-meta" },
        h("span", {
          class: overdue ? "hub-note kb-due-overdue" : "hub-note kb-time",
          text: due,
        }),
        item.priority !== "normal"
          ? h("span", {
              class: "hub-tag",
              text: PRIORITY_LABELS[item.priority],
            })
          : null,
      ),
      isEditing ? hubTodoInlineEditor(item) : null,
      h(
        "div",
        { class: "kb-foot kb-task-foot" },
        h("span", { class: "hub-note kb-task-source", text: t("Tasks") }),
        hubTodoMoveMenu(item, todayIso, (to) => {
          void moveTodo(item, to, { restoreFocus: true });
        }),
      ),
    );
    el.addEventListener("focus", () => opts.onFocus());
    el.addEventListener("focusin", () => opts.onFocus());
    el.addEventListener("dragstart", (event) => {
      if (busy || isEditing || isEditableTarget(event.target)) {
        event.preventDefault();
        return;
      }
      startTodoDrag(item, event, el);
    });
    el.addEventListener("dragend", () => finishCardDrag(true));
    return el;
  }

  function syncFocusedTechCard(
    triageId: string | null,
    shouldFocusDom = false,
  ) {
    focusedTechTriageId = triageId;
    const firstId = visibleTechColumns.find((c) => c.cardIds.length > 0)
      ?.cardIds[0];
    const tabbableId =
      triageId && cardElements.has(triageId) ? triageId : (firstId ?? null);
    for (const [id, el] of cardElements) {
      const focused = id === triageId;
      el.classList.toggle("kb-card-focused", focused);
      el.setAttribute("tabindex", id === tabbableId ? "0" : "-1");
    }
    if (shouldFocusDom && triageId) {
      cardElements.get(triageId)?.focus?.();
    }
  }

  function pruneStaleTechOverrides(
    boardCards: readonly KanbanCard[],
    todoItems: readonly TodoItem[],
  ) {
    if (techColumnOverrides.size === 0) return;
    const todoById = new Map(todoItems.map((item) => [item.id, item]));
    const cardById = new Map(boardCards.map((card) => [card.id, card]));
    for (const id of [...techColumnOverrides.keys()]) {
      const todo = todoById.get(id);
      if (todo) {
        if (todo.done || todo.snoozed_until) {
          techColumnOverrides.delete(id);
        }
        continue;
      }
      const card = cardById.get(id);
      if (card && (card.column === "feito" || card.column === "nao")) {
        techColumnOverrides.delete(id);
      }
    }
  }

  async function applyTechMove(
    item: TechCardProjection,
    to: TechColumn,
    opts?: { isReopen?: boolean; restoreFocus?: boolean },
  ) {
    const check = canMoveTechItem(
      item,
      to,
      lastTechExecutingCount,
      techWipLimit,
    );
    if (!check.ok) {
      message.show(check.reason, { politeness: "assertive", force: true });
      return;
    }
    // Com registro técnico, concluir e reabrir gravam nele antes de mudar a coluna.
    let mcRecordSaved = false;
    if (
      item.mcVersion != null &&
      (to === "concluido" || item.techColumn === "concluido")
    ) {
      if (mcRecordBusy) return;
      mcRecordBusy = true;
      try {
        const res =
          to === "concluido"
            ? await McBridge.concluir(item.id, item.mcVersion)
            : await McBridge.reabrirAceite(item.id, item.mcVersion);
        if (!res.ok) {
          message.show(res.error, { politeness: "assertive", force: true });
          return;
        }
        mcRecordSaved = true;
        await loadMc();
      } finally {
        mcRecordBusy = false;
        draw();
      }
    }

    if (item.origin === "todo" && item.todo) {
      const todo = item.todo;
      const leavingCanonical =
        Boolean(opts?.isReopen) || todo.done || Boolean(todo.snoozed_until);
      if (to === "concluido") {
        if (!todo.done) {
          try {
            await TasksBridge.toggleDone(todo.id, true);
          } catch (err) {
            const errText = userErrorText(
              err,
              "Não foi possível atualizar a tarefa.",
              { context: "hub.kanban.techMoveTask" },
            );
            if (mcRecordSaved) {
              message.show(
                t(
                  "Technical record saved, but the personal board could not be updated: {error}",
                  { error: errText },
                ),
                { politeness: "assertive", force: true },
              );
              await Promise.all([loadMc(), loadTasks()]);
            } else {
              message.show(errText, { politeness: "assertive", force: true });
            }
            return;
          }
          techColumnOverrides.delete(item.id);
          await loadTasks();
          void ctx.refreshCounters?.();
        } else {
          techColumnOverrides.delete(item.id);
        }
      } else if (to === "adiado") {
        let reopened = false;
        try {
          if (todo.done) {
            await TasksBridge.toggleDone(todo.id, false);
            reopened = true;
          }
          if (!todo.snoozed_until) await TasksBridge.snooze(todo.id);
        } catch (err) {
          const errText = userErrorText(
            err,
            "Não foi possível atualizar a tarefa.",
            { context: "hub.kanban.techMoveTask" },
          );
          if (mcRecordSaved) {
            message.show(
              t(
                "Technical record saved, but the personal board could not be updated: {error}",
                { error: errText },
              ),
              { politeness: "assertive", force: true },
            );
            await Promise.all([loadMc(), loadTasks()]);
          } else {
            message.show(errText, { politeness: "assertive", force: true });
            if (reopened) await loadTasks();
          }
          return;
        }
        techColumnOverrides.delete(item.id);
        await loadTasks();
        void ctx.refreshCounters?.();
      } else if (leavingCanonical) {
        let reopened = false;
        try {
          if (todo.done) {
            await TasksBridge.toggleDone(todo.id, false);
            reopened = true;
          }
          if (todo.snoozed_until) {
            await TasksBridge.update({ id: todo.id, clear_snooze: true });
          }
        } catch (err) {
          const errText = userErrorText(
            err,
            "Não foi possível atualizar a tarefa.",
            { context: "hub.kanban.techMoveTask" },
          );
          if (mcRecordSaved) {
            message.show(
              t(
                "Technical record saved, but the personal board could not be updated: {error}",
                { error: errText },
              ),
              { politeness: "assertive", force: true },
            );
            await Promise.all([loadMc(), loadTasks()]);
          } else {
            message.show(errText, { politeness: "assertive", force: true });
            if (reopened) await loadTasks();
          }
          return;
        }
        techColumnOverrides.set(item.id, to);
        await loadTasks();
        void ctx.refreshCounters?.();
      } else {
        techColumnOverrides.set(item.id, to);
      }
    } else if (item.origin === "card" && item.card && !isOrbitCard(item.card)) {
      const card = item.card;
      const leavingCanonical =
        Boolean(opts?.isReopen) ||
        card.column === "feito" ||
        card.column === "nao";
      if (to === "concluido") {
        if (card.column !== "feito") {
          const r = await KanbanBridge.move(card, "feito");
          if (!r.ok) {
            if (mcRecordSaved) {
              message.show(
                t(
                  "Technical record saved, but the personal board could not be updated: {error}",
                  { error: r.error },
                ),
                { politeness: "assertive", force: true },
              );
              await Promise.all([loadMc(), load()]);
            } else {
              message.show(
                t("Could not move the card: {error}", { error: r.error }),
                { politeness: "assertive", force: true },
              );
            }
            return;
          }
          techColumnOverrides.delete(item.id);
          if (r.value && Array.isArray(r.value.cards)) board = r.value;
          void ctx.refreshCounters?.();
        } else {
          techColumnOverrides.delete(item.id);
        }
      } else if (to === "adiado") {
        if (card.column !== "nao") {
          const r = await KanbanBridge.move(card, "nao");
          if (!r.ok) {
            if (mcRecordSaved) {
              message.show(
                t(
                  "Technical record saved, but the personal board could not be updated: {error}",
                  { error: r.error },
                ),
                { politeness: "assertive", force: true },
              );
              await Promise.all([loadMc(), load()]);
            } else {
              message.show(
                t("Could not move the card: {error}", { error: r.error }),
                { politeness: "assertive", force: true },
              );
            }
            return;
          }
          techColumnOverrides.delete(item.id);
          if (r.value && Array.isArray(r.value.cards)) board = r.value;
          void ctx.refreshCounters?.();
        } else {
          techColumnOverrides.delete(item.id);
        }
      } else if (leavingCanonical) {
        const targetPersonalCol: KanbanColumn =
          to === "pronto" ? "precisa" : "afazer";
        const r = await KanbanBridge.move(card, targetPersonalCol);
        if (!r.ok) {
          if (mcRecordSaved) {
            message.show(
              t(
                "Technical record saved, but the personal board could not be updated: {error}",
                { error: r.error },
              ),
              { politeness: "assertive", force: true },
            );
            await Promise.all([loadMc(), load()]);
          } else {
            message.show(
              t("Could not move the card: {error}", { error: r.error }),
              { politeness: "assertive", force: true },
            );
          }
          return;
        }
        if (r.value && Array.isArray(r.value.cards)) board = r.value;
        const updatedCard = board?.cards.find((c) => c.id === card.id) ?? {
          ...card,
          column: targetPersonalCol,
        };
        if (defaultTechColumnForCard(updatedCard) === to) {
          techColumnOverrides.delete(item.id);
        } else {
          techColumnOverrides.set(item.id, to);
        }
        void ctx.refreshCounters?.();
      } else {
        techColumnOverrides.set(item.id, to);
      }
    } else {
      techColumnOverrides.set(item.id, to);
    }

    const notice = opts?.isReopen
      ? t('Reopened "{title}" in {column}', {
          title: item.title,
          column: techColumnTitle(to),
        })
      : t('Moved "{title}" to {column}', {
          title: item.title,
          column: techColumnTitle(to),
        });
    message.show(notice, { politeness: "polite", force: true });
    draw();
    if (opts?.restoreFocus) {
      syncFocusedTechCard(item.triageId, true);
    }
  }

  function revertTechProjection() {
    closeMcPanels({ restoreFocus: false, redraw: false });
    techColumnOverrides.clear();
    expandedTechSummaryIds.clear();
    techProjectFilter = ALL_PROJECTS_FILTER;
    focusedTechTriageId = null;
    viewMode = "pessoal";
    persistState();
    syncViewPills();
    message.show(
      t(
        "Projection reverted. Only projection positions were undone; saved changes stay saved.",
      ),
      {
        politeness: "polite",
        force: true,
      },
    );
    draw();
  }

  function latestDelegacaoFor(taskId: string): McRegistroDelegacao | null {
    let found: McRegistroDelegacao | null = null;
    for (const reg of mcDelegacoes) {
      if (reg.task_id !== taskId) continue;
      if (!found || reg.atualizado_em >= found.atualizado_em) found = reg;
    }
    return found;
  }

  // Só conta quem pode ter escrito: plano e disparo recusado não escondem a cópia isolada.
  function latestWriterFor(taskId: string): McRegistroDelegacao | null {
    let found: McRegistroDelegacao | null = null;
    for (const reg of mcDelegacoes) {
      if (
        reg.task_id !== taskId ||
        reg.modo !== "escrever" ||
        reg.estado === "recusada"
      )
        continue;
      if (!found || reg.atualizado_em >= found.atualizado_em) found = reg;
    }
    return found;
  }

  function hasIncertaDelegacao(taskId: string): McRegistroDelegacao | null {
    return (
      mcDelegacoes.find(
        (r) => r.task_id === taskId && r.estado === "incerta",
      ) ?? null
    );
  }

  function reconcilableDelegacao(taskId: string): McRegistroDelegacao | null {
    const incerta = hasIncertaDelegacao(taskId);
    if (incerta) return incerta;
    let found: McRegistroDelegacao | null = null;
    for (const reg of mcDelegacoes) {
      if (reg.task_id !== taskId) continue;
      if (
        reg.estado === "aberta" ||
        reg.estado === "preparando" ||
        reg.estado === "lancando"
      ) {
        if (!found || reg.atualizado_em >= found.atualizado_em) found = reg;
      }
    }
    return found;
  }

  function hasActiveWriter(taskId: string): boolean {
    return mcDelegacoes.some(
      (r) =>
        r.task_id === taskId &&
        r.modo === "escrever" &&
        (r.estado === "preparando" ||
          r.estado === "lancando" ||
          r.estado === "aberta" ||
          r.estado === "incerta"),
    );
  }

  function hasOpenMcPanel(): boolean {
    return Boolean(
      mcRecordFormItem || mcDelegarItem || (mcTransfItem && mcTransfOrigem),
    );
  }

  function resolveMcPanelFallbackTrigger(
    itemId: string,
    triageId: string,
  ): HTMLElement | null {
    const candidateKeys = [
      `kb-mc-edit-${itemId}`,
      `kb-mc-delegate-${itemId}`,
      `kb-mc-create-${itemId}`,
      `kb-mc-transfer-${itemId}`,
    ];
    for (const key of candidateKeys) {
      const btn = columns.querySelector(
        `[data-focus-key="${key}"]`,
      ) as HTMLButtonElement | null;
      if (btn && !btn.disabled) return btn;
    }
    return (
      cardElements.get(triageId) ??
      (columns.querySelector(
        `[data-card-id="${triageId}"]`,
      ) as HTMLElement | null)
    );
  }

  function closeMcPanels(opts?: { restoreFocus?: boolean; redraw?: boolean }) {
    const restoreFocus = opts?.restoreFocus ?? false;
    const shouldRedraw = opts?.redraw ?? true;
    mcRecordFormItem = null;
    mcRecordError = null;
    mcRecordErrorKind = null;
    mcRecordDraft = null;
    mcDelegarItem = null;
    mcPrevia = null;
    mcDelegarError = null;
    mcDelegarErrorKind = null;
    mcDelegarCanPlanFallback = false;
    mcDelegarNeedsReserve = false;
    mcTransfItem = null;
    mcTransfOrigem = null;
    mcPreviaTransf = null;
    mcTransfError = null;
    mcTransfErrorKind = null;
    pendingMcPanelFocusKey = null;
    if (shouldRedraw) {
      draw();
    } else {
      mcPanelEl = null;
    }
    mcPanelScope.close(restoreFocus);
  }

  function openMcPanelScope(item: TechCardProjection, triggerFocusKey: string) {
    if (!mcPanelEl) return;
    mcPanelScope.open({
      container: mcPanelEl,
      triggerFocusKey,
      focusRoot: page,
      trigger: () => resolveMcPanelFallbackTrigger(item.id, item.triageId),
      shouldHandleEscape: () => !mcRecordBusy && !mcDelegarBusy,
      onEscape: () => closeMcPanels({ restoreFocus: true }),
    });
  }

  function seedMcRecordDraft(item: TechCardProjection) {
    const tarefaExistente = mcVisao?.tarefas.find((t) => t.task_id === item.id);
    const defaultRepo =
      tarefaExistente?.project_repo ||
      (item.project.includes("/") ? item.project : "");
    const projetoExistente = mcVisao?.projetos.find(
      (p) => p.repo.toLowerCase() === defaultRepo.toLowerCase(),
    );
    return {
      repo: defaultRepo,
      pasta: projetoExistente?.pasta_local ?? "",
      branch: projetoExistente?.base_branch ?? "",
      mcpHabilitado: Boolean(projetoExistente?.mcp_habilitado),
    };
  }

  function openRecordForm(item: TechCardProjection, triggerFocusKey?: string) {
    mcDelegarItem = null;
    mcPrevia = null;
    mcDelegarError = null;
    mcDelegarErrorKind = null;
    mcDelegarCanPlanFallback = false;
    mcDelegarNeedsReserve = false;
    mcTransfItem = null;
    mcTransfOrigem = null;
    mcPreviaTransf = null;
    mcTransfError = null;
    mcTransfErrorKind = null;
    mcRecordFormItem = item;
    mcRecordError = null;
    mcRecordErrorKind = null;
    mcRecordDraft = seedMcRecordDraft(item);
    pendingMcPanelFocusKey = null;
    draw();
    openMcPanelScope(
      item,
      triggerFocusKey ??
        (item.mcVersion == null
          ? `kb-mc-create-${item.id}`
          : `kb-mc-edit-${item.id}`),
    );
  }

  function openDelegarForm(
    item: TechCardProjection,
    triggerFocusKey?: string,
    suggestedAgent?: McAgente,
  ) {
    mcRecordFormItem = null;
    mcRecordError = null;
    mcRecordErrorKind = null;
    mcRecordDraft = null;
    mcTransfItem = null;
    mcTransfOrigem = null;
    mcPreviaTransf = null;
    mcTransfError = null;
    mcTransfErrorKind = null;
    mcDelegarItem = item;
    if (suggestedAgent) {
      mcDelegarAgente = suggestedAgent;
    }
    mcPrevia = null;
    mcDelegarError = null;
    mcDelegarErrorKind = null;
    mcDelegarCanPlanFallback = false;
    mcDelegarNeedsReserve = false;
    pendingMcPanelFocusKey = null;
    draw();
    openMcPanelScope(item, triggerFocusKey ?? `kb-mc-delegate-${item.id}`);
  }

  function activeFilaRepo(projects: readonly string[] = []): string | null {
    if (techProjectFilter !== ALL_PROJECTS_FILTER) {
      return techProjectFilter.includes("/") ? techProjectFilter : null;
    }
    const fromMc = mcVisao?.projetos.find((p) => p.repo.includes("/"))?.repo;
    if (fromMc) return fromMc;
    return projects.find((p) => p.includes("/")) ?? null;
  }

  async function loadFila(repo: string | null) {
    // Uma leitura mais nova (ou uma mudança de configuração) descarta a anterior.
    const seq = ++mcFilaSeq;
    mcFilaLoading = false;
    mcFilaError = null;
    const projeto = filaProjeto(repo);
    // Com a fila desligada, pausada ou em pausa global não consultamos leitura de cota.
    if (
      !repo ||
      !projeto?.fila_habilitada ||
      projeto.fila_pausada ||
      mcVisao?.pausa_global
    ) {
      mcFilaVisao = null;
      return;
    }
    mcFilaLoading = true;
    const res = await McFilaBridge.ler(repo);
    if (left || seq !== mcFilaSeq) return;
    mcFilaLoading = false;
    mcFilaVisao = res.ok ? res.value : null;
    mcFilaError = res.ok ? null : res.error;
    if (viewMode === "tecnico") draw();
  }

  function filaProjeto(repo: string | null): McProjetoRegra | null {
    if (!repo) return null;
    return (
      mcVisao?.projetos.find(
        (p) => p.repo.toLowerCase() === repo.toLowerCase(),
      ) ?? null
    );
  }

  async function saveFilaConfig(
    repo: string,
    patch: Partial<
      Pick<
        McProjetoRegra,
        "fila_habilitada" | "fila_pausada" | "fila_limite" | "agente_preferido"
      >
    >,
  ) {
    if (mcFilaSaving) return;
    mcFilaSaving = true;
    // Descarta leitura em andamento: pausar ou desligar vale na hora.
    mcFilaSeq += 1;
    mcFilaLoading = false;
    mcFilaError = null;
    const anterior = filaProjeto(repo);
    const novo = { ...anterior, ...patch };
    const trocar = (regra: McProjetoRegra) => {
      if (!mcVisao) return;
      const idx = mcVisao.projetos.findIndex(
        (p) => p.repo.toLowerCase() === repo.toLowerCase(),
      );
      if (idx >= 0) mcVisao.projetos[idx] = regra;
      else mcVisao.projetos.push(regra);
    };
    if (anterior) trocar({ ...anterior, ...patch });
    if (!novo.fila_habilitada || novo.fila_pausada) mcFilaVisao = null;
    draw();
    const res = await McFilaBridge.salvarConfig(
      repo,
      Boolean(novo.fila_habilitada),
      Boolean(novo.fila_pausada),
      novo.fila_limite ?? null,
      novo.agente_preferido ?? null,
    );
    mcFilaSaving = false;
    if (left) return;
    if (res.ok) {
      trocar(res.value);
      void loadFila(activeFilaRepo());
    } else {
      // Não gravou: volta a mostrar o que está valendo.
      if (anterior) trocar(anterior);
      mcFilaError = res.error;
    }
    if (viewMode === "tecnico") draw();
  }

  function renderFilaPanel(projects: readonly string[]): HTMLElement | null {
    const repo = activeFilaRepo(projects);
    if (!repo) return null;
    const projeto = filaProjeto(repo);
    const habilitada = Boolean(projeto?.fila_habilitada);
    const pausada = Boolean(projeto?.fila_pausada);
    const limiteAtual = clampTechWipLimit(
      projeto?.fila_limite ?? projeto?.wip_limit ?? techWipLimit,
    );

    const enableInput = h("input", {
      type: "checkbox",
      "data-focus-key": "kb-mc-fila-enable",
      "aria-label": t("Enable recommendation queue"),
    }) as HTMLInputElement;
    enableInput.checked = habilitada;
    enableInput.addEventListener("change", () => {
      void saveFilaConfig(repo, { fila_habilitada: enableInput.checked });
    });

    const pauseBtn = withFocusKey(
      button(
        pausada ? t("Resume queue") : t("Pause queue now"),
        () => {
          void saveFilaConfig(repo, { fila_pausada: !pausada });
        },
        pausada ? "primary" : "subtle",
        true,
      ),
      "kb-mc-fila-pause",
    );
    pauseBtn.disabled = !habilitada || mcFilaSaving;
    enableInput.disabled = mcFilaSaving;

    const limitInput = h("input", {
      type: "number",
      class: "kb-tech-wip-input",
      "data-focus-key": "kb-mc-fila-limit",
      min: String(MIN_TECH_WIP_LIMIT),
      max: String(MAX_TECH_WIP_LIMIT),
      value: String(limiteAtual),
      "aria-label": t("Queue limit"),
    }) as HTMLInputElement;
    limitInput.value = String(limiteAtual);
    limitInput.addEventListener("change", () => {
      const parsed = clampTechWipLimit(Number.parseInt(limitInput.value, 10));
      limitInput.value = String(parsed);
      void saveFilaConfig(repo, { fila_limite: parsed });
    });

    limitInput.disabled = mcFilaSaving;

    const preferSelect = h("select", {
      class: "kb-account",
      "data-focus-key": "kb-mc-fila-prefer",
      "aria-label": t("Preferred agent"),
    }) as HTMLSelectElement;
    preferSelect.append(h("option", { value: "", text: t("No preference") }));
    for (const ag of ["claude", "codex", "antigravity"] as McAgente[]) {
      preferSelect.append(h("option", { value: ag, text: ag }));
    }
    preferSelect.value = projeto?.agente_preferido ?? "";
    preferSelect.disabled = mcFilaSaving;
    preferSelect.addEventListener("change", () => {
      void saveFilaConfig(repo, {
        agente_preferido: (preferSelect.value || null) as McAgente | null,
      });
    });

    const visaoHeader =
      mcFilaVisao?.repo.toLowerCase() === repo.toLowerCase()
        ? mcFilaVisao
        : null;
    const headerCount = visaoHeader?.itens?.length ?? 0;
    const headerFirstSuggested =
      visaoHeader?.itens?.find((it) => it.recomendacao.recomendado)
        ?.recomendacao.recomendado?.agente ?? null;
    const filaSummaryMeta = !habilitada
      ? t("Off")
      : mcVisao?.pausa_global
        ? t("Global pause")
        : pausada
          ? t("Paused")
          : mcFilaError
            ? t("Queue error")
            : mcFilaLoading && !visaoHeader
              ? t("Checking queue…")
              : headerCount > 0
                ? headerFirstSuggested
                  ? t("{count} in queue · Suggested: {agent}", {
                      count: String(headerCount),
                      agent: headerFirstSuggested,
                    })
                  : t("{count} in queue", { count: String(headerCount) })
                : t("No eligible tasks");

    const panelBody = h(
      "div",
      { class: "kb-tech-fila-body" },
      h(
        "div",
        { class: "kb-tech-controls" },
        h(
          "label",
          { class: "kb-tech-label" },
          enableInput,
          h("span", { text: t("Enable recommendation queue") }),
        ),
        pauseBtn,
        h(
          "label",
          { class: "kb-tech-label" },
          h("span", { text: t("Queue limit") }),
          limitInput,
        ),
        h(
          "label",
          { class: "kb-tech-label" },
          h("span", { text: t("Preferred agent") }),
          preferSelect,
        ),
      ),
    );
    const panel = h(
      "details",
      { class: "kb-tech-mc-fila kb-tech-fila-drawer", "data-fila-repo": repo },
      h(
        "summary",
        { class: "kb-tech-fila-summary" },
        h("strong", {
          class: "kb-tech-fila-title",
          text: t("Queue for {repo}", { repo }),
        }),
        h("span", {
          class: "hub-tag kb-tech-fila-meta",
          text: filaSummaryMeta,
        }),
      ),
      panelBody,
    ) as HTMLDetailsElement;
    keepDrawerOpen(panel, `fila:${repo}`);

    if (mcFilaError) {
      panelBody.append(
        alertBanner(
          { class: "kb-tech-panel-alert" },
          h("span", { text: mcFilaError }),
        ),
      );
    }

    if (!habilitada) {
      panelBody.append(
        h("p", {
          class: "kb-tech-hint",
          text: t("Queue is off for this project. Quota is not checked."),
        }),
      );
      return panel;
    }

    if (mcVisao?.pausa_global) {
      panelBody.append(
        statusBanner(
          { class: "kb-filter-empty", silent: true },
          h("span", {
            text: t("Global pause active. Queue recommendations paused."),
          }),
        ),
      );
      return panel;
    }

    if (pausada) {
      panelBody.append(
        statusBanner(
          { class: "kb-filter-empty", silent: true },
          h("span", { text: t("Queue paused.") }),
        ),
      );
      return panel;
    }

    // A visão guardada pode ser de outro projeto enquanto a nova carrega.
    const visao = visaoHeader;
    if (mcFilaError) return panel;
    if (mcFilaLoading && !visao) {
      panelBody.append(
        h("p", { class: "kb-tech-hint", text: t("Checking queue…") }),
      );
      return panel;
    }

    const itens = visao?.itens ?? [];
    if (itens.length === 0) {
      panelBody.append(
        h("p", {
          class: "kb-tech-hint",
          text: t("No eligible tasks in the queue right now."),
        }),
      );
      return panel;
    }

    const list = h("div", { class: "kb-tech-fila-list" });
    for (const item of itens) {
      const rec = item.recomendacao;
      const suggested = rec.recomendado;
      const targetCard = techCards.find((c) => c.id === item.task_id);
      const row = h("div", {
        class: "kb-tech-fila-item",
        "data-fila-task": item.task_id,
      });
      const header = h(
        "div",
        { class: "kb-tech-fila-head" },
        h("span", { class: "hub-tag", text: `#${item.posicao}` }),
        h("strong", { text: targetCard?.title ?? item.titulo }),
        !item.pronto_para_previa
          ? h("span", {
              class: "hub-tag kb-tech-holder",
              text: t("Unclaimed"),
            })
          : null,
        suggested
          ? h("span", {
              class: "hub-tag",
              text: `${t("Suggested agent")}: ${suggested.agente}`,
            })
          : h("span", {
              class: "hub-tag is-exceeded",
              text: rec.recusados.some((r) => r.codigo.startsWith("cota_"))
                ? t("No reliable quota")
                : t("No agent available"),
            }),
      );
      row.append(header);
      row.append(
        h("p", {
          class: "kb-tech-hint",
          text: suggested
            ? `${t("Why this agent")}: ${rec.resumo_motivo}`
            : rec.resumo_motivo,
        }),
      );
      if (rec.alternativas.length > 0 || rec.recusados.length > 0) {
        const details = h("details", { class: "kb-tech-fila-details" });
        details.append(
          h("summary", { text: t("Alternatives and skipped agents") }),
        );
        for (const alt of rec.alternativas) {
          details.append(
            h("p", {
              class: "kb-tech-hint",
              text: `${t("Alternative")}: ${alt.agente} — ${alt.motivo}`,
            }),
          );
        }
        for (const rej of rec.recusados) {
          details.append(
            h("p", {
              class: "kb-tech-hint",
              text: `${t("Skipped")}: ${rej.agente} — ${rej.motivo}`,
            }),
          );
        }
        row.append(details);
      }

      const reviewBtn = withFocusKey(
        button(
          t("Review and launch"),
          () => {
            if (!targetCard) return;
            openDelegarForm(targetCard, undefined, suggested?.agente);
          },
          "subtle",
          true,
        ),
        `kb-mc-fila-launch-${item.task_id}`,
      );
      reviewBtn.disabled = !targetCard;
      row.append(h("div", { class: "kb-actions" }, reviewBtn));
      list.append(row);
    }
    panelBody.append(list);
    return panel;
  }

  function openTransfForm(
    item: TechCardProjection,
    origem: McRegistroDelegacao,
    triggerFocusKey?: string,
  ) {
    mcRecordFormItem = null;
    mcRecordError = null;
    mcRecordErrorKind = null;
    mcRecordDraft = null;
    mcDelegarItem = null;
    mcPrevia = null;
    mcDelegarError = null;
    mcDelegarErrorKind = null;
    mcDelegarCanPlanFallback = false;
    mcDelegarNeedsReserve = false;
    mcTransfItem = item;
    mcTransfOrigem = origem;
    mcTransfAgente = origem.agente === "claude" ? "codex" : "claude";
    mcTransfPrompt = "";
    mcTransfPendencias = (origem.checkpoint?.pendencias ?? []).join("\n");
    mcPreviaTransf = null;
    mcTransfError = null;
    mcTransfErrorKind = null;
    pendingMcPanelFocusKey = null;
    draw();
    openMcPanelScope(item, triggerFocusKey ?? `kb-mc-transfer-${item.id}`);
  }

  function parsePendenciasText(raw: string): string[] {
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }

  async function submitRecordForm(
    item: TechCardProjection,
    repoRaw: string,
    pastaLocalRaw: string,
    baseBranchRaw: string,
    mcpHabilitado: boolean,
    alsoReserve: boolean,
  ) {
    if (mcRecordBusy) return;
    mcRecordDraft = {
      repo: repoRaw,
      pasta: pastaLocalRaw,
      branch: baseBranchRaw,
      mcpHabilitado,
    };
    const repo = repoRaw.trim();
    if (!repo?.includes("/")) {
      mcRecordError = t("Enter the repository in owner/repo format.");
      mcRecordErrorKind = "repo";
      pendingMcPanelFocusKey = "kb-mc-repo";
      draw();
      return;
    }
    mcRecordBusy = true;
    mcRecordError = null;
    mcRecordErrorKind = null;
    draw();
    let savedOk = false;
    try {
      const pastaLocal = pastaLocalRaw.trim() || null;
      const baseBranch = baseBranchRaw.trim() || null;
      const projetoExistente = mcVisao?.projetos.find(
        (p) => p.repo.toLowerCase() === repo.toLowerCase(),
      );
      const prevPastaLocal = projetoExistente?.pasta_local ?? null;
      const prevBaseBranch = projetoExistente?.base_branch ?? null;
      const prevMcpHabilitado = Boolean(projetoExistente?.mcp_habilitado);
      if (
        pastaLocal !== prevPastaLocal ||
        baseBranch !== prevBaseBranch ||
        mcpHabilitado !== prevMcpHabilitado
      ) {
        const projRes = await McBridge.salvarProjeto({
          repo,
          pasta_local: pastaLocal,
          base_branch: baseBranch,
          agentes_permitidos: projetoExistente?.agentes_permitidos?.length
            ? projetoExistente.agentes_permitidos
            : ["claude", "codex", "antigravity"],
          wip_limit: projetoExistente?.wip_limit ?? techWipLimit,
          restricoes: projetoExistente?.restricoes ?? [],
          mcp_habilitado: mcpHabilitado,
        });
        if (!projRes.ok) {
          mcRecordError = projRes.error;
          mcRecordErrorKind = "panel";
          return;
        }
      }
      const agora = Date.now();
      const tarefaExistente = mcVisao?.tarefas.find(
        (t) => t.task_id === item.id,
      );
      const saveRes = await McBridge.salvarTarefa(
        {
          task_id: item.id,
          project_repo: repo,
          tipo: tarefaExistente?.tipo ?? "feature",
          estado:
            tarefaExistente?.estado ??
            (item.techColumn === "concluido"
              ? "revisao" // concluir exige o gate técnico
              : item.techColumn === "adiado"
                ? "adiado"
                : "pronto"),
          human_only: tarefaExistente?.human_only ?? item.humanOnly,
          objective: tarefaExistente?.objective || item.title,
          scope_in: tarefaExistente?.scope_in ?? [],
          scope_out: tarefaExistente?.scope_out ?? [],
          versao_criterio: tarefaExistente?.versao_criterio ?? 1,
          criterios_aceite: tarefaExistente?.criterios_aceite ?? [],
          dependencias: tarefaExistente?.dependencias ?? [],
          reserva: tarefaExistente?.reserva ?? null,
          geracao_reserva_atual: tarefaExistente?.geracao_reserva_atual ?? 0,
          motivo_bloqueio: tarefaExistente?.motivo_bloqueio ?? null,
          nota_progresso_mcp: tarefaExistente?.nota_progresso_mcp ?? null,
          version: tarefaExistente?.version ?? item.mcVersion ?? 1,
          created_at: tarefaExistente?.created_at ?? agora,
          updated_at: agora,
        },
        tarefaExistente?.version ?? item.mcVersion ?? null,
      );
      if (!saveRes.ok) {
        mcRecordError = saveRes.error;
        mcRecordErrorKind = "panel";
        return;
      }
      if (alsoReserve) {
        const resRes = await McBridge.reservar(
          item.id,
          "hub-dono",
          "manual",
          saveRes.value.version,
        );
        if (!resRes.ok) {
          mcRecordError = resRes.error;
          mcRecordErrorKind = "panel";
          await loadMc();
          return;
        }
      }
      savedOk = true;
      announce(
        alsoReserve
          ? t("Reservation updated.")
          : t("Technical record created."),
      );
      await loadMc();
    } finally {
      mcRecordBusy = false;
      if (savedOk) {
        closeMcPanels({ restoreFocus: true });
      } else {
        draw();
      }
    }
  }

  async function toggleReserve(item: TechCardProjection) {
    if (mcRecordBusy || item.mcVersion == null) return;
    mcRecordBusy = true;
    try {
      const res = item.holderId
        ? await McBridge.liberar(item.id, item.holderId, item.mcVersion)
        : await McBridge.reservar(
            item.id,
            "hub-dono",
            "manual",
            item.mcVersion,
          );
      if (res.ok) {
        announce(t("Reservation updated."));
        await loadMc();
      } else {
        note.show(res.error);
      }
    } finally {
      mcRecordBusy = false;
      draw();
    }
  }

  async function unblockTask(item: TechCardProjection) {
    const tarefa = mcVisao?.tarefas.find((x) => x.task_id === item.id);
    if (!tarefa) return;
    await runMcGateAction(
      () =>
        McBridge.salvarTarefa(
          { ...tarefa, estado: "pronto", motivo_bloqueio: "" },
          tarefa.version,
        ),
      t("Task unblocked."),
    );
  }

  async function reserveDelegarTask(item: TechCardProjection) {
    const liveTarefa = mcVisao?.tarefas.find((x) => x.task_id === item.id);
    if (!liveTarefa || mcDelegarBusy || mcRecordBusy) return;
    mcRecordBusy = true;
    draw();
    let reservedOk = false;
    try {
      const res = await McBridge.reservar(
        item.id,
        "hub-dono",
        "manual",
        liveTarefa.version,
      );
      if (res.ok) {
        reservedOk = true;
        mcDelegarError = null;
        mcDelegarErrorKind = null;
        mcDelegarCanPlanFallback = false;
        mcDelegarNeedsReserve = false;
        announce(t("Reservation updated."));
        await loadMc();
      } else {
        mcDelegarError = res.error;
        mcDelegarErrorKind = "panel";
        mcDelegarCanPlanFallback = false;
        await loadMc();
      }
    } finally {
      mcRecordBusy = false;
      if (reservedOk) {
        pendingMcPanelFocusKey = "kb-mc-delegar-preview";
      }
      draw();
    }
  }

  async function requestDelegarPreview() {
    if (!mcDelegarItem || mcDelegarBusy || mcRecordBusy) return;
    if (!mcDelegarPrompt.trim()) {
      mcDelegarError = t("Enter a prompt before previewing.");
      mcDelegarErrorKind = "prompt";
      mcDelegarCanPlanFallback = false;
      pendingMcPanelFocusKey = "kb-mc-delegar-prompt";
      draw();
      return;
    }
    mcDelegarBusy = true;
    mcDelegarError = null;
    mcDelegarErrorKind = null;
    mcDelegarCanPlanFallback = false;
    mcDelegarNeedsReserve = false;
    draw();
    try {
      const res = await McDelegarBridge.preparar({
        task_id: mcDelegarItem.id,
        agente: mcDelegarAgente,
        modo: mcDelegarModo,
        prompt: mcDelegarPrompt,
      });
      if (!res.ok) {
        const parsed = parseMcDelegarError(res.error);
        const needsReserve = parsed.codigo === "sem_reserva";
        const hasLiveTarefa = Boolean(
          mcVisao?.tarefas.some((x) => x.task_id === mcDelegarItem?.id),
        );
        mcDelegarError = parsed.motivo;
        mcDelegarErrorKind = "panel";
        mcDelegarCanPlanFallback = parsed.pode_planejar;
        mcDelegarNeedsReserve = needsReserve;
        mcPrevia = null;
        pendingMcPanelFocusKey = parsed.pode_planejar
          ? "kb-mc-delegar-fallback-plan"
          : needsReserve && hasLiveTarefa
            ? "kb-mc-delegar-reserve"
            : "kb-mc-delegar-preview";
      } else {
        mcPrevia = res.value;
        mcDelegarNeedsReserve = false;
        pendingMcPanelFocusKey = "kb-mc-delegar-confirm";
      }
    } finally {
      mcDelegarBusy = false;
      draw();
    }
  }

  async function confirmDelegarLaunch() {
    if (!mcPrevia || mcDelegarBusy) return;
    const previa = mcPrevia;
    mcDelegarBusy = true;
    mcDelegarError = null;
    mcDelegarErrorKind = null;
    draw();
    let confirmedOk = false;
    try {
      const res = await McDelegarBridge.confirmar(
        previa.task_id,
        previa.token,
        previa.idempotency_key,
      );
      if (!res.ok) {
        const parsed = parseMcDelegarError(res.error);
        mcDelegarError = parsed.motivo;
        mcDelegarErrorKind = "panel";
        mcDelegarCanPlanFallback = parsed.pode_planejar;
        mcPrevia = null;
        pendingMcPanelFocusKey = parsed.pode_planejar
          ? "kb-mc-delegar-fallback-plan"
          : "kb-mc-delegar-preview";
      } else {
        confirmedOk = true;
        mcDelegarPrompt = "";
        announce(t("Delegation launched in isolated mode."));
        await loadMc();
      }
    } finally {
      mcDelegarBusy = false;
      if (confirmedOk) {
        closeMcPanels({ restoreFocus: true });
      } else {
        draw();
      }
    }
  }

  async function reconcileDelegacao(delegacaoId: string) {
    if (mcDelegarBusy) return;
    mcDelegarBusy = true;
    try {
      const res = await McDelegarBridge.reconciliar(delegacaoId);
      if (res.ok) {
        announce(t("Uncertain delegation reconciled manually."));
        await loadMc();
      } else {
        const parsed = parseMcDelegarError(res.error);
        note.show(parsed.motivo);
      }
    } finally {
      mcDelegarBusy = false;
      draw();
    }
  }

  async function requestTransfPreview() {
    if (!mcTransfItem || !mcTransfOrigem || mcDelegarBusy) return;
    if (!mcTransfPrompt.trim()) {
      mcTransfError = t("Enter a prompt before previewing.");
      mcTransfErrorKind = "prompt";
      pendingMcPanelFocusKey = "kb-mc-transf-prompt";
      draw();
      return;
    }
    mcDelegarBusy = true;
    mcTransfError = null;
    mcTransfErrorKind = null;
    draw();
    try {
      const res = await McDelegarBridge.prepararTransferencia({
        task_id: mcTransfItem.id,
        delegacao_origem_id: mcTransfOrigem.id,
        novo_agente: mcTransfAgente,
        prompt: mcTransfPrompt,
        pendencias: parsePendenciasText(mcTransfPendencias),
      });
      if (!res.ok) {
        const parsed = parseMcDelegarError(res.error);
        mcTransfError = parsed.motivo;
        mcTransfErrorKind = "panel";
        mcPreviaTransf = null;
        pendingMcPanelFocusKey = "kb-mc-transf-preview";
      } else {
        mcPreviaTransf = res.value;
        pendingMcPanelFocusKey = "kb-mc-transf-confirm";
      }
    } finally {
      mcDelegarBusy = false;
      draw();
    }
  }

  async function confirmTransfLaunch() {
    if (!mcPreviaTransf || mcDelegarBusy) return;
    const previa = mcPreviaTransf;
    mcDelegarBusy = true;
    mcTransfError = null;
    mcTransfErrorKind = null;
    draw();
    let confirmedOk = false;
    try {
      const res = await McDelegarBridge.confirmarTransferencia(
        previa.task_id,
        previa.token,
        previa.idempotency_key,
      );
      if (!res.ok) {
        const parsed = parseMcDelegarError(res.error);
        mcTransfError = parsed.motivo;
        mcTransfErrorKind = "panel";
        mcPreviaTransf = null;
        pendingMcPanelFocusKey = "kb-mc-transf-preview";
      } else {
        confirmedOk = true;
        mcTransfPrompt = "";
        mcTransfPendencias = "";
        announce(t("Supervised transfer launched in the same isolated copy."));
        await loadMc();
      }
    } finally {
      mcDelegarBusy = false;
      if (confirmedOk) {
        closeMcPanels({ restoreFocus: true });
      } else {
        draw();
      }
    }
  }

  async function freezeDelegacao(
    item: TechCardProjection,
    delegacaoId: string,
  ) {
    if (mcDelegarBusy) return;
    mcDelegarBusy = true;
    try {
      const res = await McDelegarBridge.congelar(item.id, delegacaoId, []);
      if (res.ok) {
        announce(t("Task frozen with its latest checkpoint."));
        await loadMc();
      } else {
        const parsed = parseMcDelegarError(res.error);
        note.show(parsed.motivo);
      }
    } finally {
      mcDelegarBusy = false;
      draw();
    }
  }

  async function unfreezeDelegacao(delegacaoId: string) {
    if (mcDelegarBusy) return;
    mcDelegarBusy = true;
    try {
      const res = await McDelegarBridge.descongelar(delegacaoId);
      if (res.ok) {
        announce(t("Task unfrozen."));
        await loadMc();
      } else {
        const parsed = parseMcDelegarError(res.error);
        note.show(parsed.motivo);
      }
    } finally {
      mcDelegarBusy = false;
      draw();
    }
  }

  function renderMcPanels(): HTMLElement | null {
    if (mcRecordFormItem) {
      const item = mcRecordFormItem;
      const draft = mcRecordDraft ?? seedMcRecordDraft(item);
      mcRecordDraft = draft;
      const repoInput = h("input", {
        type: "text",
        class: "kb-tech-input",
        "data-focus-key": "kb-mc-repo",
        placeholder: "dono/repo",
        value: draft.repo,
      }) as HTMLInputElement;
      repoInput.value = draft.repo;
      repoInput.addEventListener("input", () => {
        draft.repo = repoInput.value;
      });
      const pastaInput = h("input", {
        type: "text",
        class: "kb-tech-input",
        "data-focus-key": "kb-mc-pasta",
        placeholder: "C:\\projetos\\repo",
        value: draft.pasta,
      }) as HTMLInputElement;
      pastaInput.value = draft.pasta;
      pastaInput.addEventListener("input", () => {
        draft.pasta = pastaInput.value;
      });
      const branchInput = h("input", {
        type: "text",
        class: "kb-tech-input",
        "data-focus-key": "kb-mc-branch",
        placeholder: "main",
        value: draft.branch,
      }) as HTMLInputElement;
      branchInput.value = draft.branch;
      branchInput.addEventListener("input", () => {
        draft.branch = branchInput.value;
      });
      const mcpToggle = h("input", {
        type: "checkbox",
        "data-focus-key": "kb-mc-mcp-enabled",
      }) as HTMLInputElement;
      mcpToggle.checked = draft.mcpHabilitado;
      mcpToggle.addEventListener("change", () => {
        draft.mcpHabilitado = mcpToggle.checked;
      });

      const saveBtn = withFocusKey(
        button(
          t("Save technical record"),
          () =>
            void submitRecordForm(
              item,
              repoInput.value,
              pastaInput.value,
              branchInput.value,
              mcpToggle.checked,
              false,
            ),
          "",
          true,
        ),
        "kb-mc-save",
      );
      const reserveBtn = withFocusKey(
        button(
          t("Save and reserve"),
          () =>
            void submitRecordForm(
              item,
              repoInput.value,
              pastaInput.value,
              branchInput.value,
              mcpToggle.checked,
              true,
            ),
          "primary",
          true,
        ),
        "kb-mc-save-reserve",
      );
      const cancelBtn = withFocusKey(
        button(
          t("Cancel"),
          () => closeMcPanels({ restoreFocus: true }),
          "subtle",
          true,
        ),
        "kb-mc-cancel",
      );
      saveBtn.disabled = mcRecordBusy;
      reserveBtn.disabled = mcRecordBusy;

      const headingId = "kb-mc-record-heading";
      const heading = cardHeading(
        t("Technical record: {title}", { title: item.title }),
        "kb-title",
      );
      heading.id = headingId;
      const errorBanner = mcRecordError
        ? mcRecordErrorKind === "repo"
          ? bindFieldError(repoInput, mcRecordError, {
              id: "kb-mc-repo-error",
              class: "kb-tech-panel-alert",
            })
          : alertBanner(
              { class: "kb-tech-panel-alert" },
              h("span", { text: mcRecordError }),
            )
        : null;

      return h(
        "div",
        {
          class: "kb-tech-panel",
          role: "region",
          "aria-labelledby": headingId,
        },
        heading,
        errorBanner,
        h(
          "div",
          { class: "kb-tech-form-grid" },
          h(
            "label",
            { class: "kb-tech-label kb-tech-field" },
            h("span", { text: t("Repository (owner/repo)") }),
            repoInput,
          ),
          h(
            "label",
            { class: "kb-tech-label kb-tech-field" },
            h("span", { text: t("Local folder (optional)") }),
            pastaInput,
          ),
          h(
            "label",
            { class: "kb-tech-label kb-tech-field" },
            h("span", { text: t("Base branch (optional)") }),
            branchInput,
          ),
          h(
            "label",
            { class: "kb-tech-label kb-tech-field" },
            mcpToggle,
            h("span", { text: t("Allow external agents") }),
          ),
        ),
        h("div", { class: "kb-actions" }, reserveBtn, saveBtn, cancelBtn),
      );
    }

    if (mcDelegarItem) {
      const item = mcDelegarItem;
      if (mcPrevia) {
        const previa = mcPrevia;
        const confirmBtn = withFocusKey(
          button(
            t("Confirm and launch"),
            () => void confirmDelegarLaunch(),
            "primary",
            true,
          ),
          "kb-mc-delegar-confirm",
        );
        confirmBtn.disabled = mcDelegarBusy;
        const cancelPreviewBtn = withFocusKey(
          button(
            t("Cancel preview"),
            () => {
              mcPrevia = null;
              mcDelegarError = null;
              mcDelegarErrorKind = null;
              pendingMcPanelFocusKey = "kb-mc-delegar-prompt";
              draw();
            },
            "subtle",
            true,
          ),
          "kb-mc-delegar-cancel-preview",
        );
        const headingId = "kb-mc-delegar-preview-heading";
        const heading = cardHeading(t("Confirm delegation"), "kb-title");
        heading.id = headingId;
        return h(
          "div",
          {
            class: "kb-tech-panel",
            role: "region",
            "aria-labelledby": headingId,
          },
          heading,
          h(
            "div",
            { class: "kb-tech-preview-meta" },
            h("div", { text: `${t("Project")}: ${previa.project_repo}` }),
            h("div", { text: `${t("Base folder")}: ${previa.base_path}` }),
            h("div", { text: `${t("Base branch")}: ${previa.base_branch}` }),
            previa.worktree_preview
              ? h("div", {
                  text: `${t("Target worktree")}: ${previa.worktree_preview}`,
                })
              : null,
            h("div", { text: `${t("Agent")}: ${previa.agente}` }),
            h("div", {
              text: `${t("Mode")}: ${previa.modo === "planejar" ? t("Plan only (read-only)") : t("Write (isolated worktree)")}`,
            }),
            h("div", { text: `${t("Permissions")}: ${previa.permissoes}` }),
            h("div", {
              class: "hub-note",
              text: `${t("Idempotency key")}: ${previa.idempotency_key}`,
            }),
          ),
          previa.aviso_conta
            ? statusBanner(
                { class: "kb-tech-panel-alert", silent: true },
                h("span", { text: previa.aviso_conta }),
              )
            : null,
          previa.aviso_base_suja
            ? previa.modo === "planejar"
              ? statusBanner(
                  { class: "kb-tech-panel-alert", silent: true },
                  h("span", {
                    text: t(
                      "Base folder has uncommitted changes. Plan-only mode is ready to launch; write mode stays blocked until the folder is clean.",
                    ),
                  }),
                )
              : alertBanner(
                  { class: "kb-tech-panel-alert" },
                  h("span", {
                    text: t(
                      "Dirty base detected. Writing was refused; switch to plan only.",
                    ),
                  }),
                )
            : null,
          mcDelegarError
            ? alertBanner(
                { class: "kb-tech-panel-alert" },
                h("span", { text: mcDelegarError }),
              )
            : null,
          h("div", { class: "kb-actions" }, confirmBtn, cancelPreviewBtn),
        );
      }

      const agentSelect = h("select", {
        class: "kb-account",
        "data-focus-key": "kb-mc-delegar-agent",
        "aria-label": t("Agent"),
      }) as HTMLSelectElement;
      for (const ag of ["claude", "codex", "antigravity"] as McAgente[]) {
        agentSelect.append(h("option", { value: ag, text: ag }));
      }
      agentSelect.value = mcDelegarAgente;
      agentSelect.addEventListener("change", () => {
        mcDelegarAgente = agentSelect.value as McAgente;
      });

      const modeSelect = h("select", {
        class: "kb-account",
        "data-focus-key": "kb-mc-delegar-mode",
        "aria-label": t("Mode"),
      }) as HTMLSelectElement;
      modeSelect.append(
        h("option", { value: "planejar", text: t("Plan only (read-only)") }),
        h("option", {
          value: "escrever",
          text: t("Write (isolated worktree)"),
        }),
      );
      modeSelect.value = mcDelegarModo;
      modeSelect.addEventListener("change", () => {
        mcDelegarModo = modeSelect.value as McModoDelegacao;
      });

      const promptInput = h("textarea", {
        class: "kb-draft kb-tech-prompt",
        rows: "3",
        "data-focus-key": "kb-mc-delegar-prompt",
        "aria-label": t("Prompt (literal, no flags)"),
      }) as HTMLTextAreaElement;
      promptInput.value = mcDelegarPrompt;
      promptInput.addEventListener("input", () => {
        mcDelegarPrompt = promptInput.value;
      });

      const liveTarefa =
        mcVisao?.tarefas.find((x) => x.task_id === item.id) ?? null;
      const canReserveInPanel = Boolean(
        liveTarefa && (!liveTarefa.reserva || mcDelegarNeedsReserve),
      );
      const reserveBtn = canReserveInPanel
        ? withFocusKey(
            button(t("Reserve"), () => void reserveDelegarTask(item), "", true),
            "kb-mc-delegar-reserve",
          )
        : null;
      if (reserveBtn) {
        reserveBtn.disabled = mcDelegarBusy || mcRecordBusy;
      }

      const previewBtn = withFocusKey(
        button(
          t("Preview delegation"),
          () => void requestDelegarPreview(),
          "primary",
          true,
        ),
        "kb-mc-delegar-preview",
      );
      previewBtn.disabled = mcDelegarBusy || mcRecordBusy;

      const fallbackBtn = mcDelegarCanPlanFallback
        ? withFocusKey(
            button(
              t("Switch to plan only"),
              () => {
                mcDelegarModo = "planejar";
                mcDelegarCanPlanFallback = false;
                mcDelegarError = null;
                mcDelegarErrorKind = null;
                pendingMcPanelFocusKey = "kb-mc-delegar-preview";
                draw();
              },
              "",
              true,
            ),
            "kb-mc-delegar-fallback-plan",
          )
        : null;

      const closeBtn = withFocusKey(
        button(
          t("Cancel"),
          () => closeMcPanels({ restoreFocus: true }),
          "subtle",
          true,
        ),
        "kb-mc-delegar-close",
      );

      const headingId = "kb-mc-delegar-heading";
      const heading = cardHeading(
        t("Isolated delegation: {title}", { title: item.title }),
        "kb-title",
      );
      heading.id = headingId;
      const errorBanner = mcDelegarError
        ? mcDelegarErrorKind === "prompt"
          ? bindFieldError(promptInput, mcDelegarError, {
              id: "kb-mc-delegar-prompt-error",
              class: "kb-tech-panel-alert",
            })
          : alertBanner(
              { class: "kb-tech-panel-alert" },
              h("span", { text: mcDelegarError }),
            )
        : null;

      return h(
        "div",
        {
          class: "kb-tech-panel",
          role: "region",
          "aria-labelledby": headingId,
        },
        heading,
        errorBanner,
        h(
          "div",
          { class: "kb-tech-form-grid" },
          h(
            "label",
            { class: "kb-tech-label kb-tech-field" },
            h("span", { text: t("Agent") }),
            agentSelect,
          ),
          h(
            "label",
            { class: "kb-tech-label kb-tech-field" },
            h("span", { text: t("Mode") }),
            modeSelect,
          ),
        ),
        h(
          "label",
          { class: "kb-tech-label kb-tech-field" },
          h("span", { text: t("Prompt (literal, no flags)") }),
          promptInput,
        ),
        h(
          "div",
          { class: "kb-actions" },
          reserveBtn,
          previewBtn,
          fallbackBtn,
          closeBtn,
        ),
      );
    }

    if (mcTransfItem && mcTransfOrigem) {
      const item = mcTransfItem;
      const origem = mcTransfOrigem;
      if (mcPreviaTransf) {
        const previa = mcPreviaTransf;
        const cp = previa.checkpoint;
        const dr = cp.diff_resumo;
        const confirmBtn = withFocusKey(
          button(
            t("Confirm transfer"),
            () => void confirmTransfLaunch(),
            "primary",
            true,
          ),
          "kb-mc-transf-confirm",
        );
        confirmBtn.disabled = mcDelegarBusy;
        const cancelPreviewBtn = withFocusKey(
          button(
            t("Cancel preview"),
            () => {
              mcPreviaTransf = null;
              mcTransfError = null;
              mcTransfErrorKind = null;
              pendingMcPanelFocusKey = "kb-mc-transf-prompt";
              draw();
            },
            "subtle",
            true,
          ),
          "kb-mc-transf-cancel-preview",
        );
        const testLabel =
          cp.estado_testes === "passou"
            ? t("Passed")
            : cp.estado_testes === "falhou"
              ? t("Failed")
              : t("Pending");
        const headingId = "kb-mc-transf-preview-heading";
        const heading = cardHeading(
          t("Confirm supervised transfer"),
          "kb-title",
        );
        heading.id = headingId;
        return h(
          "div",
          {
            class: "kb-tech-panel",
            role: "region",
            "aria-labelledby": headingId,
          },
          heading,
          h(
            "div",
            { class: "kb-tech-preview-meta" },
            h("div", {
              text: `${t("Agents")}: ${previa.agente_origem} → ${previa.novo_agente}`,
            }),
            h("div", {
              text: `${t("Base branch")}: ${cp.base_branch} (${cp.base_sha.slice(0, 8)})`,
            }),
            h("div", {
              text: `${t("Current point")}: ${cp.head_sha.slice(0, 8)}`,
            }),
            h("div", {
              text: `${t("Isolated copy")}: ${previa.worktree_path}`,
            }),
            h("div", {
              text: `${t("Changed files")}: ${dr.total_arquivos} (+${dr.total_insercoes} / -${dr.total_remocoes})`,
            }),
            h("div", {
              text: `${t("Change fingerprint")}: ${cp.diff_hash.slice(0, 12)}`,
            }),
            h("div", {
              text: `${t("Tests")}: ${testLabel}`,
            }),
            cp.pendencias.length > 0
              ? h("div", {
                  text: `${t("Pending notes")}: ${cp.pendencias.join("; ")}`,
                })
              : null,
          ),
          dr.arquivos.length > 0
            ? h(
                "div",
                { class: "hub-note" },
                ...dr.arquivos.map((f) =>
                  h("div", {
                    text: `${f.arquivo} (+${f.insercoes} / -${f.remocoes})${f.nao_rastreado ? ` · ${t("new")}` : ""}`,
                  }),
                ),
              )
            : null,
          previa.aviso_conta
            ? statusBanner(
                { class: "kb-tech-panel-alert", silent: true },
                h("span", { text: previa.aviso_conta }),
              )
            : null,
          mcTransfError
            ? alertBanner(
                { class: "kb-tech-panel-alert" },
                h("span", { text: mcTransfError }),
              )
            : null,
          h("div", { class: "kb-actions" }, confirmBtn, cancelPreviewBtn),
        );
      }

      const agentSelect = h("select", {
        class: "kb-account",
        "data-focus-key": "kb-mc-transf-agent",
        "aria-label": t("New agent"),
      }) as HTMLSelectElement;
      for (const ag of ["claude", "codex", "antigravity"] as McAgente[]) {
        agentSelect.append(h("option", { value: ag, text: ag }));
      }
      agentSelect.value = mcTransfAgente;
      agentSelect.addEventListener("change", () => {
        mcTransfAgente = agentSelect.value as McAgente;
      });

      const promptInput = h("textarea", {
        class: "kb-draft kb-tech-prompt",
        rows: "3",
        "data-focus-key": "kb-mc-transf-prompt",
        "aria-label": t("Prompt (literal, no flags)"),
      }) as HTMLTextAreaElement;
      promptInput.value = mcTransfPrompt;
      promptInput.addEventListener("input", () => {
        mcTransfPrompt = promptInput.value;
      });

      const pendInput = h("textarea", {
        class: "kb-draft kb-tech-prompt",
        rows: "2",
        "data-focus-key": "kb-mc-transf-pendencias",
        "aria-label": t("Pending notes (one per line)"),
      }) as HTMLTextAreaElement;
      pendInput.value = mcTransfPendencias;
      pendInput.addEventListener("input", () => {
        mcTransfPendencias = pendInput.value;
      });

      const previewBtn = withFocusKey(
        button(
          t("Preview transfer"),
          () => void requestTransfPreview(),
          "primary",
          true,
        ),
        "kb-mc-transf-preview",
      );
      previewBtn.disabled = mcDelegarBusy;

      const closeBtn = withFocusKey(
        button(
          t("Cancel"),
          () => closeMcPanels({ restoreFocus: true }),
          "subtle",
          true,
        ),
        "kb-mc-transf-close",
      );

      const headingId = "kb-mc-transf-heading";
      const heading = cardHeading(
        t("Transfer task: {title}", { title: item.title }),
        "kb-title",
      );
      heading.id = headingId;
      const errorBanner = mcTransfError
        ? mcTransfErrorKind === "prompt"
          ? bindFieldError(promptInput, mcTransfError, {
              id: "kb-mc-transf-prompt-error",
              class: "kb-tech-panel-alert",
            })
          : alertBanner(
              { class: "kb-tech-panel-alert" },
              h("span", { text: mcTransfError }),
            )
        : null;

      return h(
        "div",
        {
          class: "kb-tech-panel",
          role: "region",
          "aria-labelledby": headingId,
        },
        heading,
        h("div", {
          class: "hub-note",
          text: `${t("Current agent")}: ${origem.agente}`,
        }),
        errorBanner,
        h(
          "label",
          { class: "kb-tech-label kb-tech-field" },
          h("span", { text: t("New agent") }),
          agentSelect,
        ),
        h(
          "label",
          { class: "kb-tech-label kb-tech-field" },
          h("span", { text: t("Prompt (literal, no flags)") }),
          promptInput,
        ),
        h(
          "label",
          { class: "kb-tech-label kb-tech-field" },
          h("span", { text: t("Pending notes (one per line)") }),
          pendInput,
        ),
        h("div", { class: "kb-actions" }, previewBtn, closeBtn),
      );
    }

    return null;
  }

  function drawTechBar(
    projects: readonly string[],
    wip: { count: number; limit: number; exceeded: boolean },
  ) {
    techBar.hidden = false;
    const wasFocusedInMcPanel = Boolean(
      mcPanelEl &&
        document.activeElement &&
        mcPanelEl.contains(document.activeElement),
    );
    redrawPreservingFocus(
      techBar,
      () => {
        const projectSelect = h("select", {
          class: "kb-account",
          "data-focus-key": "kb-tech-project",
          "aria-label": t("Project"),
        }) as HTMLSelectElement;
        projectSelect.append(
          h("option", { value: ALL_PROJECTS_FILTER, text: t("All projects") }),
        );
        for (const proj of projects) {
          projectSelect.append(h("option", { value: proj, text: proj }));
        }
        projectSelect.value =
          techProjectFilter === ALL_PROJECTS_FILTER ||
          projects.includes(techProjectFilter)
            ? techProjectFilter
            : ALL_PROJECTS_FILTER;
        projectSelect.addEventListener("change", () => {
          techProjectFilter = projectSelect.value || ALL_PROJECTS_FILTER;
          persistState();
          void loadFila(activeFilaRepo(projects));
          draw();
        });

        const wipInput = h("input", {
          type: "number",
          class: "kb-tech-wip-input",
          "data-focus-key": "kb-tech-wip",
          min: String(MIN_TECH_WIP_LIMIT),
          max: String(MAX_TECH_WIP_LIMIT),
          value: String(techWipLimit),
          "aria-label": t("WIP limit"),
        }) as HTMLInputElement;
        wipInput.value = String(techWipLimit);
        wipInput.addEventListener("change", () => {
          const parsed = Number.parseInt(wipInput.value, 10);
          techWipLimit = clampTechWipLimit(parsed);
          wipInput.value = String(techWipLimit);
          persistState();
          draw();
        });

        const wipBadge = h("span", {
          class: wip.exceeded
            ? "hub-tag kb-tech-wip-badge is-exceeded"
            : "hub-tag kb-tech-wip-badge",
          "data-wip-exceeded": String(wip.exceeded),
          text: wip.exceeded
            ? `${t("Executing: {count}/{limit}", { count: String(wip.count), limit: String(wip.limit) })} · ${t("WIP limit exceeded")}`
            : t("Executing: {count}/{limit}", {
                count: String(wip.count),
                limit: String(wip.limit),
              }),
        });

        const revertBtn = withFocusKey(
          button(t("Revert projection"), revertTechProjection, "subtle", true),
          "kb-tech-revert",
        );

        techBar.append(
          h(
            "div",
            { class: "kb-tech-controls" },
            h(
              "label",
              { class: "kb-tech-label" },
              h("span", { text: t("Project") }),
              projectSelect,
            ),
            h(
              "label",
              { class: "kb-tech-label" },
              h("span", { text: t("WIP limit") }),
              wipInput,
            ),
            wipBadge,
            revertBtn,
          ),
          h("p", {
            class: "kb-tech-hint",
            text: t(
              "Projection only (no execution and no second persistent board). Keys: 1–5 move · R reopen · D done",
            ),
          }),
        );
        const filaPanel = renderFilaPanel(projects);
        if (filaPanel) techBar.append(filaPanel);
        mcPanelEl = renderMcPanels();
        if (mcPanelEl) {
          techBar.append(mcPanelEl);
          if (mcPanelScope.active) {
            mcPanelScope.rebind(mcPanelEl);
          }
        }
      },
      { fallback: () => searchInput },
    );
    if (mcPanelEl) {
      const requestedFocusKey = pendingMcPanelFocusKey;
      pendingMcPanelFocusKey = null;
      if (requestedFocusKey) {
        const target = mcPanelEl.querySelector(
          `[data-focus-key="${requestedFocusKey}"]`,
        ) as HTMLElement | null;
        if (
          target &&
          !(target as HTMLButtonElement).disabled &&
          typeof target.focus === "function"
        ) {
          target.focus();
          return;
        }
      }
      if (wasFocusedInMcPanel) {
        const active = document.activeElement as HTMLElement | null;
        const stillInPanel = Boolean(
          active &&
            mcPanelEl.contains(active) &&
            !(active as HTMLButtonElement).disabled,
        );
        if (!stillInPanel) {
          const firstFocusable = getFocusable(mcPanelEl)[0] ?? null;
          if (firstFocusable && typeof firstFocusable.focus === "function") {
            firstFocusable.focus();
          } else {
            mcPanelEl.setAttribute("tabindex", "-1");
            mcPanelEl.focus();
          }
        }
      }
    }
  }

  /** Gavetas que o dono abriu: o redesenho recria os cartões e não pode fechá-las. */
  const openDrawers = new Set<string>();
  interface GateDraftState {
    prNumber?: string;
    reason?: string;
  }
  const gateDrafts = new Map<string, GateDraftState>();
  const getGateDraft = (id: string): GateDraftState => {
    let draft = gateDrafts.get(id);
    if (!draft) {
      draft = {};
      gateDrafts.set(id, draft);
    }
    return draft;
  };
  const clearGateDraftField = (id: string, field: keyof GateDraftState) => {
    const draft = gateDrafts.get(id);
    if (!draft) return;
    delete draft[field];
    if (draft.prNumber === undefined && draft.reason === undefined) {
      gateDrafts.delete(id);
    }
  };
  interface GateFieldErrorState {
    pr?: string;
    reason?: string;
  }
  const gateFieldErrors = new Map<string, GateFieldErrorState>();
  const setGateFieldError = (
    id: string,
    field: keyof GateFieldErrorState,
    msg: string,
  ) => {
    let errs = gateFieldErrors.get(id);
    if (!errs) {
      errs = {};
      gateFieldErrors.set(id, errs);
    }
    errs[field] = msg;
  };
  const clearGateFieldError = (
    id: string,
    field: keyof GateFieldErrorState,
  ) => {
    const errs = gateFieldErrors.get(id);
    if (!errs || !(field in errs)) return;
    delete errs[field];
    if (errs.pr === undefined && errs.reason === undefined) {
      gateFieldErrors.delete(id);
    }
  };
  let pendingGateFocusKey: string | null = null;
  function keepDrawerOpen(drawer: HTMLDetailsElement, key: string) {
    drawer.open = openDrawers.has(key);
    drawer.addEventListener("toggle", () => {
      if (drawer.open) openDrawers.add(key);
      else openDrawers.delete(key);
    });
  }

  async function runMcGateAction(
    fn: () => Promise<
      { ok: true; value: unknown } | { ok: false; error: string }
    >,
    doneMsg: string,
    onSuccess?: () => void,
  ) {
    if (mcRecordBusy) return;
    mcRecordBusy = true;
    try {
      const res = await fn();
      if (res.ok) {
        onSuccess?.();
        announce(doneMsg);
        await loadMc();
      } else {
        note.show(res.error);
      }
    } finally {
      mcRecordBusy = false;
      draw();
    }
  }

  function formatMcSessionState(state: McSessaoEstado): string {
    switch (state) {
      case "nenhuma":
        return t("None");
      case "aberta":
        return t("Running");
      case "encerrada":
        return t("Ended");
      case "incerta":
        return t("Uncertain");
    }
  }

  function formatMcPrState(state: McPrRef["estado"]): string {
    switch (state) {
      case "aberta":
        return t("Pull request open");
      case "rascunho":
        return t("Draft");
      case "fechada":
        return t("Closed");
      case "integrada":
        return t("Merged");
    }
  }

  function formatMcCiState(state: McCiEvidencia["estado"]): string {
    switch (state) {
      case "pendente":
        return t("Pending");
      case "verde":
        return t("Green");
      case "vermelho":
        return t("Red");
      case "desconhecido":
        return t("Unknown");
      case "nenhum":
        return t("None");
    }
  }

  function formatMcReviewState(state: McRevisaoEstado): string {
    switch (state) {
      case "pendente":
        return t("Pending");
      case "revisado":
        return t("Reviewed");
    }
  }

  function formatMcLocalTestsState(state: McTestesLocaisEstado): string {
    switch (state) {
      case "pendente":
        return t("Pending");
      case "passou":
        return t("Passed");
      case "falhou":
        return t("Failed");
    }
  }

  function shortSha(sha?: string | null): string {
    const clean = sha?.trim() ?? "";
    return clean ? clean.slice(0, 7) : "—";
  }

  function renderMcGatePanel(item: TechCardProjection): HTMLElement | null {
    if (item.mcVersion == null) return null;
    const version = item.mcVersion;
    const ev = item.mcEvidencias ?? {
      sessao_estado: "nenhuma",
      revisao_estado: "pendente",
      testes_locais: "pendente",
      release_validada: false,
      teste_real_validado: false,
    };
    const gate = item.mcGate;

    const prText = ev.pr_ref
      ? `${ev.pr_ref.repo}#${ev.pr_ref.number} · ${formatMcPrState(ev.pr_ref.estado)} · ${shortSha(ev.pr_ref.head_sha)}`
      : t("Pending");
    const ciText = ev.ci_estado
      ? `${formatMcCiState(ev.ci_estado.estado)} · ${shortSha(ev.ci_estado.head_sha)}`
      : t("Pending");
    const aceiteText = ev.aceite_humano
      ? `${shortTime(ev.aceite_humano.aprovado_em)} · ${ev.aceite_humano.motivo}`
      : t("Pending");

    const signals = h(
      "ul",
      { class: "kb-gate-signals", "aria-label": t("Technical gate") },
      h("li", {
        text: t("Session: {state}", {
          state: formatMcSessionState(ev.sessao_estado),
        }),
      }),
      h("li", { text: t("PR: {state}", { state: prText }) }),
      h("li", { text: t("CI: {state}", { state: ciText }) }),
      h("li", {
        text: t("Review: {state}", {
          state: formatMcReviewState(ev.revisao_estado),
        }),
      }),
      h("li", {
        text: t("Local tests: {state}", {
          state: formatMcLocalTestsState(ev.testes_locais),
        }),
      }),
      h("li", { text: t("Human acceptance: {state}", { state: aceiteText }) }),
      h("li", {
        text: t("Release validated: {state}", {
          state: ev.release_validada ? t("Yes") : t("No"),
        }),
      }),
      h("li", {
        text: t("Real test validated: {state}", {
          state: ev.teste_real_validado ? t("Yes") : t("No"),
        }),
      }),
    );

    const pendenciasEl =
      gate && gate.pendencias.length > 0
        ? h(
            "div",
            {
              class: "kb-gate-pending",
              role: "region",
              "aria-label": t("Missing evidence"),
            },
            h("div", {
              class: "kb-gate-subtitle",
              text: t("Missing evidence"),
            }),
            h(
              "ul",
              { class: "kb-gate-list" },
              ...gate.pendencias.map((p) =>
                h(
                  "li",
                  {},
                  h("span", { class: "kb-gate-reason", text: p.motivo }),
                  h("span", {
                    class: "hub-note",
                    text: ` ${t("Next action: {action}", { action: p.proxima_acao })}`,
                  }),
                ),
              ),
            ),
          )
        : gate?.pode_concluir
          ? statusBanner(
              { class: "hub-note kb-gate-ready", silent: true },
              h("span", { text: t("Gate ready to complete.") }),
            )
          : null;

    const nonBlockingEl =
      gate && gate.nao_bloqueantes.length > 0
        ? h(
            "div",
            {
              class: "kb-gate-nonblocking",
              role: "note",
              "aria-label": t("Non-blocking"),
            },
            h("div", { class: "kb-gate-subtitle", text: t("Non-blocking") }),
            h(
              "ul",
              { class: "kb-gate-list" },
              ...gate.nao_bloqueantes.map((p) =>
                h("li", {
                  text: `${p.motivo} ${t("Next action: {action}", { action: p.proxima_acao })}`,
                }),
              ),
            ),
          )
        : null;

    const draft = gateDrafts.get(item.id);
    const fieldErrors = gateFieldErrors.get(item.id);
    const prDraftValue =
      draft?.prNumber !== undefined
        ? draft.prNumber
        : ev.pr_ref
          ? String(ev.pr_ref.number)
          : "";
    const prErrorId = `kb-mc-pr-error-${item.id}`;
    const prInput = h("input", {
      type: "number",
      min: "1",
      class: "kb-tech-input kb-gate-input",
      "data-focus-key": `kb-mc-pr-input-${item.id}`,
      "aria-label": t("Link PR number"),
      placeholder: "#",
      value: prDraftValue,
    }) as HTMLInputElement;
    prInput.value = prDraftValue;
    const prErrorBanner = fieldErrors?.pr
      ? bindFieldError(prInput, fieldErrors.pr, {
          id: prErrorId,
          class: "kb-tech-panel-alert",
        })
      : null;
    prInput.addEventListener("input", () => {
      getGateDraft(item.id).prNumber = prInput.value;
      if (gateFieldErrors.get(item.id)?.pr) {
        clearGateFieldError(item.id, "pr");
        clearFieldError(prInput, prErrorId);
        prErrorBanner?.remove();
      }
    });

    const linkPrBtn = withFocusKey(
      contextualButton(
        ev.pr_ref ? t("Refresh PR") : t("Link PR"),
        item.title,
        () => {
          const num = Number.parseInt(prInput.value, 10);
          if (!Number.isFinite(num) || num <= 0) {
            getGateDraft(item.id).prNumber = prInput.value;
            setGateFieldError(item.id, "pr", t("Enter a valid PR number."));
            openDrawers.add(`aceite:${item.id}`);
            pendingGateFocusKey = `kb-mc-pr-input-${item.id}`;
            draw();
            return;
          }
          clearGateFieldError(item.id, "pr");
          void runMcGateAction(
            () => McBridge.vincularPr(item.id, num, version),
            t("Technical evidence updated."),
            () => {
              clearGateDraftField(item.id, "prNumber");
              clearGateFieldError(item.id, "pr");
            },
          );
        },
        "subtle",
        true,
      ),
      `kb-mc-pr-link-${item.id}`,
    );
    linkPrBtn.disabled = mcRecordBusy;

    const testsPassBtn = withFocusKey(
      contextualButton(
        t("Tests passed"),
        item.title,
        () =>
          void runMcGateAction(
            () => McBridge.marcarTestesLocais(item.id, "passou", version),
            t("Technical evidence updated."),
          ),
        "subtle",
        true,
      ),
      `kb-mc-tests-pass-${item.id}`,
    );
    testsPassBtn.disabled = mcRecordBusy;

    const testsFailBtn = withFocusKey(
      contextualButton(
        t("Tests failed"),
        item.title,
        () =>
          void runMcGateAction(
            () => McBridge.marcarTestesLocais(item.id, "falhou", version),
            t("Technical evidence updated."),
          ),
        "subtle",
        true,
      ),
      `kb-mc-tests-fail-${item.id}`,
    );
    testsFailBtn.disabled = mcRecordBusy;

    const reviewBtn = withFocusKey(
      contextualButton(
        ev.revisao_estado === "revisado"
          ? t("Undo review")
          : t("Mark reviewed"),
        item.title,
        () =>
          void runMcGateAction(
            () =>
              McBridge.marcarRevisao(
                item.id,
                ev.revisao_estado === "revisado" ? "pendente" : "revisado",
                version,
              ),
            t("Technical evidence updated."),
          ),
        "subtle",
        true,
      ),
      `kb-mc-review-${item.id}`,
    );
    reviewBtn.disabled = mcRecordBusy;

    const reasonDraftValue = draft?.reason ?? "";
    const reasonErrorId = `kb-mc-accept-reason-error-${item.id}`;
    const reasonInput = h("input", {
      type: "text",
      class: "kb-tech-input kb-gate-input",
      "data-focus-key": `kb-mc-accept-reason-${item.id}`,
      "aria-label": t("Acceptance reason"),
      placeholder: t("Acceptance reason"),
      value: reasonDraftValue,
    }) as HTMLInputElement;
    reasonInput.value = reasonDraftValue;
    const reasonErrorBanner = fieldErrors?.reason
      ? bindFieldError(reasonInput, fieldErrors.reason, {
          id: reasonErrorId,
          class: "kb-tech-panel-alert",
        })
      : null;
    reasonInput.addEventListener("input", () => {
      getGateDraft(item.id).reason = reasonInput.value;
      if (gateFieldErrors.get(item.id)?.reason) {
        clearGateFieldError(item.id, "reason");
        clearFieldError(reasonInput, reasonErrorId);
        reasonErrorBanner?.remove();
      }
    });

    const approveBtn = withFocusKey(
      contextualButton(
        t("Approve acceptance"),
        item.title,
        () => {
          const reason = reasonInput.value.trim();
          if (!reason) {
            getGateDraft(item.id).reason = reasonInput.value;
            setGateFieldError(
              item.id,
              "reason",
              t("Enter an acceptance reason."),
            );
            openDrawers.add(`aceite:${item.id}`);
            pendingGateFocusKey = `kb-mc-accept-reason-${item.id}`;
            draw();
            return;
          }
          clearGateFieldError(item.id, "reason");
          void runMcGateAction(
            () => McBridge.aprovarAceite(item.id, reason, version),
            t("Technical evidence updated."),
            () => {
              clearGateDraftField(item.id, "reason");
              clearGateFieldError(item.id, "reason");
            },
          );
        },
        "subtle",
        true,
      ),
      `kb-mc-approve-${item.id}`,
    );
    approveBtn.disabled = mcRecordBusy;

    const reopenAcceptBtn = ev.aceite_humano
      ? withFocusKey(
          contextualButton(
            t("Reopen acceptance"),
            item.title,
            () =>
              void runMcGateAction(
                () => McBridge.reabrirAceite(item.id, version),
                t("Technical evidence updated."),
              ),
            "subtle",
            true,
          ),
          `kb-mc-reopen-accept-${item.id}`,
        )
      : null;
    if (reopenAcceptBtn) reopenAcceptBtn.disabled = mcRecordBusy;

    const releaseBtn = withFocusKey(
      contextualButton(
        t("Validate release"),
        item.title,
        () =>
          void runMcGateAction(
            () =>
              McBridge.marcarRelease(item.id, !ev.release_validada, version),
            t("Technical evidence updated."),
          ),
        "subtle",
        true,
      ),
      `kb-mc-release-${item.id}`,
    );
    releaseBtn.disabled = mcRecordBusy;
    releaseBtn.setAttribute("aria-pressed", String(ev.release_validada));

    const realTestBtn = withFocusKey(
      contextualButton(
        t("Validate real test"),
        item.title,
        () =>
          void runMcGateAction(
            () =>
              McBridge.marcarTesteReal(
                item.id,
                !ev.teste_real_validado,
                version,
              ),
            t("Technical evidence updated."),
          ),
        "subtle",
        true,
      ),
      `kb-mc-real-test-${item.id}`,
    );
    realTestBtn.disabled = mcRecordBusy;
    realTestBtn.setAttribute("aria-pressed", String(ev.teste_real_validado));

    const canConclude = Boolean(gate?.pode_concluir);
    const concludeBtn = withFocusKey(
      contextualButton(
        t("Complete task"),
        item.title,
        () => {
          if (!canConclude) return;
          void runMcGateAction(
            () => McBridge.concluir(item.id, version),
            t("Task completed."),
          );
        },
        "primary",
        true,
      ),
      `kb-mc-conclude-${item.id}`,
    );
    concludeBtn.disabled = mcRecordBusy || !canConclude;
    concludeBtn.setAttribute("aria-disabled", String(concludeBtn.disabled));

    const gateCount = gate?.pendencias.length ?? 0;
    const gateSummaryText = canConclude
      ? t("Gate ready to complete.")
      : gateCount > 0
        ? `${t("Technical gate")} · ${gateCount}`
        : t("Technical gate");
    const gatePanel = h(
      "details",
      {
        class: "kb-gate-panel kb-gate-drawer",
        role: "region",
        "aria-label": t("Technical gate"),
      },
      h(
        "summary",
        { class: "kb-gate-summary" },
        h("span", { class: "kb-gate-title", text: gateSummaryText }),
      ),
      signals,
      pendenciasEl,
      nonBlockingEl,
      h("div", { class: "kb-gate-row" }, prInput, linkPrBtn),
      prErrorBanner,
      h("div", { class: "kb-gate-row" }, testsPassBtn, testsFailBtn, reviewBtn),
      h(
        "div",
        { class: "kb-gate-row" },
        reasonInput,
        approveBtn,
        reopenAcceptBtn,
      ),
      reasonErrorBanner,
      h("div", { class: "kb-gate-row" }, releaseBtn, realTestBtn, concludeBtn),
    ) as HTMLDetailsElement;
    keepDrawerOpen(gatePanel, `aceite:${item.id}`);
    return gatePanel;
  }

  function techCardSummaryText(item: TechCardProjection): string {
    if (item.origin === "card" && item.card) {
      const parts: string[] = [];
      if (item.card.summary?.trim()) parts.push(item.card.summary.trim());
      else if (isSessionCard(item.card)) {
        parts.push(
          item.card.column === "feito"
            ? t("Session completed")
            : t("Session in progress"),
        );
      } else {
        parts.push(t("No summary yet."));
      }
      return parts.join(" · ");
    }
    if (item.origin === "todo" && item.todo) {
      const parts: string[] = [];
      const due = formatDueLabel(item.todo);
      if (due) parts.push(due);
      if (item.todo.priority !== "normal") {
        parts.push(PRIORITY_LABELS[item.todo.priority]);
      }
      if (item.todo.tags && item.todo.tags.length > 0) {
        parts.push(item.todo.tags.join(", "));
      }
      if (item.todo.subtasks && item.todo.subtasks.length > 0) {
        const doneCount = item.todo.subtasks.filter((s) => s.done).length;
        parts.push(`${doneCount}/${item.todo.subtasks.length}`);
      }
      return parts.length > 0 ? parts.join(" · ") : t("No extra details.");
    }
    return item.summaryText ?? t("No extra details.");
  }

  function techCardView(
    item: TechCardProjection,
    opts: { isFocused: boolean; isTabbable: boolean; onFocus: () => void },
  ): HTMLElement {
    const sourceLabel =
      item.source === "tarefas"
        ? t("Tasks")
        : item.source === "email"
          ? t("E-mail")
          : item.source === "orbit"
            ? "Orbit"
            : item.source === "sessao"
              ? t("Sessions")
              : item.source === "github"
                ? "GitHub"
                : "WhatsApp";
    const moveTargetsList = techMoveTargets(item);
    const select =
      item.readOnly || moveTargetsList.length === 0
        ? null
        : (h("select", {
            class: "kb-move",
            "data-focus-key": `kb-tech-move-${item.id}`,
            "aria-label": contextualLabel(t("Move to…"), item.title),
          }) as HTMLSelectElement);
    if (select) {
      select.append(h("option", { value: "", text: t("Move to…") }));
      for (const col of moveTargetsList) {
        select.append(h("option", { value: col, text: techColumnTitle(col) }));
      }
      select.addEventListener("change", () => {
        const to = select.value as TechColumn;
        select.value = "";
        if (to) void applyTechMove(item, to, { restoreFocus: true });
      });
    }

    const openSessionBtn =
      item.origin === "card" && item.card && isSessionCard(item.card)
        ? withFocusKey(
            contextualButton(
              t("Open session"),
              item.title,
              () => ctx.navigate("agents"),
              "subtle",
              true,
            ),
            `kb-tech-open-session-${item.id}`,
          )
        : null;
    openSessionBtn?.setAttribute("data-tech-action", "open-session");

    const summaryExpanded = expandedTechSummaryIds.has(item.id);
    const inspectSummaryBtn =
      item.origin === "todo" || item.origin === "card"
        ? withFocusKey(
            contextualButton(
              summaryExpanded ? t("Hide summary") : t("Inspect summary"),
              item.title,
              () => {
                if (expandedTechSummaryIds.has(item.id)) {
                  expandedTechSummaryIds.delete(item.id);
                } else {
                  expandedTechSummaryIds.add(item.id);
                }
                draw();
              },
              "subtle",
              true,
            ),
            `kb-tech-summary-${item.id}`,
          )
        : null;
    if (inspectSummaryBtn) {
      inspectSummaryBtn.setAttribute("data-tech-action", "inspect-summary");
      inspectSummaryBtn.setAttribute("aria-expanded", String(summaryExpanded));
    }

    const validatedGitHubUrl =
      item.origin === "github" && item.externalUrl
        ? safeGitHubUrl(item.externalUrl)
        : null;
    const openGitHubBtn = validatedGitHubUrl
      ? withFocusKey(
          contextualButton(
            t("Open on GitHub"),
            item.title,
            () => {
              const safe = safeGitHubUrl(validatedGitHubUrl);
              if (safe) void Bridge.openUrl(safe);
            },
            "subtle",
            true,
          ),
          `kb-tech-github-${item.id}`,
        )
      : null;
    openGitHubBtn?.setAttribute("data-tech-action", "open-github");

    const summaryBox =
      item.origin === "github" && item.summaryText
        ? h("div", {
            class: "hub-note kb-tech-summary",
            role: "note",
            text: item.summaryText,
          })
        : summaryExpanded && (item.origin === "todo" || item.origin === "card")
          ? h("div", {
              class: "hub-note kb-tech-summary",
              role: "region",
              "aria-label": contextualLabel(t("Inspect summary"), item.title),
              text: techCardSummaryText(item),
            })
          : null;

    const reopenBtn =
      !item.readOnly && item.canReopen
        ? withFocusKey(
            contextualButton(
              t("Reopen"),
              item.title,
              () =>
                void applyTechMove(item, reopenTargetForTechItem(item), {
                  isReopen: true,
                  restoreFocus: true,
                }),
              "subtle",
              true,
            ),
            `kb-tech-reopen-${item.id}`,
          )
        : null;
    reopenBtn?.classList.add("kb-tech-reopen");

    const blockBadge = item.executionBlocked
      ? h("span", {
          class: "hub-tag kb-tech-block-tag",
          title: item.blockReason ?? "",
          text: item.deferred
            ? t("Deferred · blocked")
            : item.humanOnly
              ? t("Human only · blocked")
              : t("Blocked"),
        })
      : null;

    const isMcpHolder =
      Boolean(item.holderId) && item.holderOrigin?.toLowerCase() === "mcp";
    const mcpExpired =
      isMcpHolder &&
      typeof item.holderExpiresAt === "number" &&
      Date.now() >= item.holderExpiresAt;
    const holderText = isMcpHolder
      ? mcpExpired
        ? t("External agent · expired")
        : t("External agent · expires {time}", {
            time:
              typeof item.holderExpiresAt === "number"
                ? new Date(item.holderExpiresAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : "--:--",
          })
      : item.holderId
        ? t("Holder: {holder}", { holder: item.holderId })
        : item.mcVersion !== undefined && item.mcVersion !== null
          ? t("Unclaimed")
          : null;
    const holderTag = holderText
      ? h("span", {
          class: mcpExpired
            ? "hub-tag kb-tech-block-tag"
            : item.holderId
              ? "hub-tag kb-tech-holder is-claimed"
              : "hub-tag kb-tech-holder",
          text: holderText,
        })
      : null;

    const incerta = hasIncertaDelegacao(item.id);
    const reconciliavel = reconcilableDelegacao(item.id);
    const activeWriter = hasActiveWriter(item.id);
    const latestDel = latestDelegacaoFor(item.id);
    const lastWriter = latestWriterFor(item.id);
    const frozenDel =
      mcDelegacoes.find((r) => r.task_id === item.id && r.congelada) ?? null;
    const canTransfer =
      item.mcVersion != null &&
      !incerta &&
      !activeWriter &&
      !frozenDel &&
      lastWriter != null &&
      (lastWriter.estado === "encerrada" ||
        lastWriter.estado === "reconciliada") &&
      Boolean(lastWriter.worktree_path);
    const canFreeze =
      item.mcVersion != null &&
      !incerta &&
      !activeWriter &&
      !frozenDel &&
      lastWriter != null &&
      (lastWriter.estado === "encerrada" ||
        lastWriter.estado === "reconciliada");
    const incertaTag = incerta
      ? h("span", {
          class: "hub-tag kb-tech-block-tag",
          text: t("Uncertain launch"),
        })
      : frozenDel
        ? h("span", {
            class: "hub-tag kb-tech-block-tag",
            text: t("Frozen"),
          })
        : activeWriter
          ? h("span", {
              class: "hub-tag kb-tech-holder is-claimed",
              text: t("Active writer"),
            })
          : null;

    const createRecordBtn =
      !item.readOnly && item.mcVersion == null
        ? withFocusKey(
            contextualButton(
              t("Create technical record"),
              item.title,
              () => openRecordForm(item, `kb-mc-create-${item.id}`),
              "subtle",
              true,
            ),
            `kb-mc-create-${item.id}`,
          )
        : null;

    const editRecordBtn =
      item.mcVersion != null
        ? withFocusKey(
            contextualButton(
              t("Edit local folder"),
              item.title,
              () => openRecordForm(item, `kb-mc-edit-${item.id}`),
              "subtle",
              true,
            ),
            `kb-mc-edit-${item.id}`,
          )
        : null;

    const reserveBtn =
      item.mcVersion != null
        ? withFocusKey(
            contextualButton(
              item.holderId ? t("Release") : t("Reserve"),
              item.title,
              () => void toggleReserve(item),
              "subtle",
              true,
            ),
            `kb-mc-reserve-${item.id}`,
          )
        : null;
    // Liberar vale mesmo com a tarefa bloqueada; reservar não.
    if (reserveBtn)
      reserveBtn.disabled =
        mcRecordBusy || (item.executionBlocked && !item.holderId);

    const unblockBtn =
      item.mcState === "bloqueado"
        ? withFocusKey(
            contextualButton(
              t("Unblock"),
              item.title,
              () => void unblockTask(item),
              "subtle",
              true,
            ),
            `kb-mc-unblock-${item.id}`,
          )
        : null;
    if (unblockBtn) unblockBtn.disabled = mcRecordBusy;
    const agentNote = item.agentNote
      ? h("div", {
          class: "hub-note",
          text: t("Agent note: {note}", { note: item.agentNote }),
        })
      : null;

    const reconcileNote = reconciliavel
      ? h("div", {
          class: "hub-note",
          role: "note",
          text: t("Confirm the session has ended before reconciling."),
        })
      : null;

    const reconcileBtn = reconciliavel
      ? withFocusKey(
          contextualButton(
            t("Reconcile"),
            item.title,
            () => void reconcileDelegacao(reconciliavel.id),
            incerta ? "primary" : "subtle",
            true,
          ),
          `kb-mc-reconcile-${item.id}`,
        )
      : null;
    if (reconcileBtn) {
      reconcileBtn.title = t(
        "Confirm the session has ended before reconciling.",
      );
    }

    const transferBtn =
      canTransfer && lastWriter
        ? withFocusKey(
            contextualButton(
              t("Transfer"),
              item.title,
              () =>
                openTransfForm(item, lastWriter, `kb-mc-transfer-${item.id}`),
              "subtle",
              true,
            ),
            `kb-mc-transfer-${item.id}`,
          )
        : null;
    if (transferBtn) {
      transferBtn.disabled = mcDelegarBusy || item.executionBlocked;
    }

    const freezeBtn =
      canFreeze && lastWriter
        ? withFocusKey(
            contextualButton(
              t("Freeze"),
              item.title,
              () => void freezeDelegacao(item, lastWriter.id),
              "subtle",
              true,
            ),
            `kb-mc-freeze-${item.id}`,
          )
        : null;
    if (freezeBtn) freezeBtn.disabled = mcDelegarBusy;

    const unfreezeBtn = frozenDel
      ? withFocusKey(
          contextualButton(
            t("Unfreeze"),
            item.title,
            () => void unfreezeDelegacao(frozenDel.id),
            "subtle",
            true,
          ),
          `kb-mc-unfreeze-${item.id}`,
        )
      : null;
    if (unfreezeBtn) unfreezeBtn.disabled = mcDelegarBusy;

    const delegateBtn =
      item.mcVersion != null && !incerta
        ? withFocusKey(
            contextualButton(
              t("Delegate"),
              item.title,
              () => openDelegarForm(item, `kb-mc-delegate-${item.id}`),
              "primary",
              true,
            ),
            `kb-mc-delegate-${item.id}`,
          )
        : null;
    if (delegateBtn) {
      delegateBtn.disabled =
        item.executionBlocked || Boolean(latestDel?.estado === "incerta");
    }

    const redundantBlockReason =
      item.blockReason === t("Human only: blocked from automatic execution") ||
      item.blockReason === t("Deferred: blocked from automatic execution");
    const blockReasonEl =
      item.executionBlocked && item.blockReason && !redundantBlockReason
        ? h("div", {
            class: "hub-note kb-tech-block-reason",
            role: "note",
            text: t("Blocked: {reason}", { reason: item.blockReason }),
          })
        : null;

    const classes = ["kb-card", "kb-tech-card"];
    if (opts.isFocused) classes.push("kb-card-focused");

    const el = h(
      "div",
      {
        class: classes.join(" "),
        "data-tech-card": "true",
        "data-card-id": item.triageId,
        "data-origin-id": item.id,
        "data-tech-column": item.techColumn,
        "data-execution-blocked": String(item.executionBlocked),
        "data-focus-key": `kb-tech-card-${item.id}`,
        tabindex: opts.isTabbable ? "0" : "-1",
      },
      h(
        "div",
        { class: "kb-head" },
        h("div", { class: "kb-title", text: item.title }),
      ),
      h(
        "div",
        { class: "kb-tech-meta" },
        h("span", { class: "hub-tag", text: item.project }),
        h("span", { class: "hub-tag", text: sourceLabel }),
        blockBadge,
        holderTag,
        incertaTag,
        h("span", {
          class: "kb-tech-origin",
          text: t("Origin: {column}", {
            column: columnTitle(item.originalColumn),
          }),
        }),
      ),
      blockReasonEl,
      summaryBox,
      agentNote,
      reconcileNote,
      renderMcGatePanel(item),
      h(
        "div",
        { class: "kb-foot" },
        h(
          "div",
          { class: "kb-actions" },
          openSessionBtn,
          inspectSummaryBtn,
          openGitHubBtn,
          createRecordBtn,
          editRecordBtn,
          reserveBtn,
          unblockBtn,
          reconcileBtn,
          transferBtn,
          freezeBtn,
          unfreezeBtn,
          delegateBtn,
          reopenBtn,
        ),
        select,
      ),
    );
    el.addEventListener("focus", () => opts.onFocus());
    el.addEventListener("focusin", () => opts.onFocus());
    return el;
  }

  function drawTechnicalBoard(
    boardCards: readonly KanbanCard[],
    orbitCards: readonly OrbitCard[],
    todayIso: string,
  ) {
    pruneStaleTechOverrides(boardCards, tasks);
    const ghConn = githubConnection(State.integrations.integration_github);
    const githubPulse = ghConn.kind === "ready" ? ghConn.pulse : null;
    const snapshot = buildTechnicalBoardSnapshot({
      cards: boardCards,
      orbitCards,
      todos: tasks,
      todayIso,
      overrides: techColumnOverrides,
      sourceFilter,
      searchQuery,
      projectFilter: techProjectFilter,
      githubPulse,
      wipLimit: techWipLimit,
      mcVisao,
    });
    techCards = snapshot.allItems;
    const { projects, items: projected, groups, globalWip: wip } = snapshot;
    lastTechExecutingCount = snapshot.globalExecutingCount;

    redrawPreservingFocus(terminalToggles, () => {}, {
      fallback: () => searchInput,
    });
    drawTechBar(projects, wip);
    redrawPreservingFocus(
      stateBox,
      () => {
        if (mcVisao?.corrompido) {
          stateBox.append(
            alertBanner(
              { class: "kb-tech-corrupt" },
              h("span", {
                text: t(
                  "Technical contract file is corrupted; nothing was deleted or overwritten.",
                ),
              }),
            ),
          );
        }
        if (mcVisao?.delegacoes_corrompidas) {
          stateBox.append(
            alertBanner(
              { class: "kb-tech-corrupt" },
              h("span", {
                text: t(
                  "Delegations file is corrupted; nothing was deleted or overwritten.",
                ),
              }),
            ),
          );
        }
        if (projected.length === 0) {
          stateBox.append(
            statusBanner(
              { class: "kb-filter-empty", silent: true },
              h("span", {
                class: "kb-filter-empty-text",
                text: `${t("No items in this project projection.")} Crie uma tarefa acima, conecte o GitHub ou volte para Pessoal para projetar itens aqui.`,
              }),
            ),
          );
        }
      },
      { fallback: () => searchInput },
    );

    const nextCols: Array<{ column: TechColumn; cardIds: string[] }> =
      TECH_COLUMN_ORDER.map((column) => ({
        column,
        cardIds: groups[column].map((item) => item.triageId),
      }));

    redrawPreservingFocus(
      columns,
      () => {
        columns.setAttribute("data-view", "tecnico");
        cardElements.clear();
        visibleCardsById.clear();
        visibleTodosById.clear();
        visibleTechByTriageId.clear();
        taskEditorEl = null;
        visibleTriageColumns = [];
        visibleTechColumns = nextCols;
        for (const item of projected) {
          visibleTechByTriageId.set(item.triageId, item);
        }
        const firstId =
          nextCols.find((c) => c.cardIds.length > 0)?.cardIds[0] ?? null;
        const activeId =
          focusedTechTriageId && visibleTechByTriageId.has(focusedTechTriageId)
            ? focusedTechTriageId
            : null;
        const tabbableId = activeId ?? firstId;

        for (const column of TECH_COLUMN_ORDER) {
          const items = groups[column];
          const body = h("div", { class: "kb-cards" });
          if (items.length === 0) {
            body.append(
              h("div", { class: "hub-note kb-empty", text: t("Nothing here") }),
            );
          }
          for (const item of items) {
            const el = techCardView(item, {
              isFocused: item.triageId === activeId,
              isTabbable: item.triageId === tabbableId,
              onFocus: () => syncFocusedTechCard(item.triageId, false),
            });
            cardElements.set(item.triageId, el);
            body.append(el);
          }
          const isExec = column === "executando";
          const countText = isExec
            ? snapshot.hasActiveFilter
              ? `${items.length} (${wip.count}/${wip.limit})`
              : `${wip.count}/${wip.limit}`
            : String(items.length);
          const countExplanation =
            isExec && snapshot.hasActiveFilter
              ? t(
                  "{visible} shown here · {global}/{limit} executing globally (WIP limit is global)",
                  {
                    visible: String(items.length),
                    global: String(wip.count),
                    limit: String(wip.limit),
                  },
                )
              : undefined;
          const countClass =
            isExec && wip.exceeded
              ? "hub-tag kb-count kb-tech-wip-badge is-exceeded"
              : column === "pronto" && items.length > 0
                ? "hub-tag kb-count kb-count-accent"
                : "hub-tag kb-count";
          columns.append(
            h(
              "section",
              {
                class: "kb-column",
                "data-tech-column": column,
                "aria-label": techColumnTitle(column),
              },
              h(
                "div",
                { class: "kb-column-head" },
                sectionHeading(techColumnTitle(column), "kb-col-title"),
                countExplanation
                  ? statusBadge({
                      class: countClass,
                      visual: countText,
                      label: countExplanation,
                      title: countExplanation,
                    })
                  : h("span", {
                      class: countClass,
                      text: countText,
                    }),
              ),
              body,
            ),
          );
        }
      },
      { fallback: () => searchInput },
    );
    if (pendingGateFocusKey) {
      const targetKey = pendingGateFocusKey;
      pendingGateFocusKey = null;
      const target = columns.querySelector(
        `[data-focus-key="${targetKey}"]`,
      ) as HTMLElement | null;
      target?.focus?.();
    }
  }

  function draw() {
    syncDrawers();
    syncViewPills();
    drawUndoBanner();
    drawOnboardingPrompt();
    drawTasksBar();
    const brain = board ? (brainNote(board) ?? "") : "";
    const noteText =
      brain || (openDrawer !== "orbit" && orbitMessage ? orbitMessage : "");
    if (noteText) note.show(noteText);
    else note.clear();
    const boardCards = Array.isArray(board?.cards) ? board.cards : [];
    const orbitCardsAll = Array.isArray(orbit?.cards) ? orbit.cards : [];
    const now = Date.now();
    const todayIso = todayIsoLocal(new Date(now));
    lastDrawTodayIso = todayIso;
    if (viewMode === "tecnico" && loaded) {
      drawTechnicalBoard(boardCards, orbitCardsAll, todayIso);
      return;
    }
    techBar.hidden = true;
    columns.removeAttribute("data-view");
    visibleTechColumns = [];
    visibleTechByTriageId.clear();
    const filteredTodos = tasks.filter((item) =>
      matchesTodoItem(item, sourceFilter, searchQuery),
    );
    const todoGroups = groupTodosByColumn(filteredTodos, todayIso);
    const hasAnyTasks = tasks.some((item) => !item.deleted_at);
    if (!loaded) {
      dropZones = [];
      cardElements.clear();
      visibleCardsById.clear();
      visibleTodosById.clear();
      taskEditorEl = null;
      visibleTriageColumns = [];
      redrawPreservingFocus(columns, () => {}, { fallback: () => searchInput });
      redrawPreservingFocus(terminalToggles, () => {}, {
        fallback: () => searchInput,
      });
      redrawPreservingFocus(
        stateBox,
        () => {
          if (loadError) {
            stateBox.append(
              errorState(
                "Não foi possível carregar o quadro",
                loadError,
                () => {
                  loadError = null;
                  void load(true);
                },
              ),
            );
          } else {
            stateBox.append(loadingState(t("Loading conversations…")));
          }
        },
        { fallback: () => searchInput },
      );
      return;
    }
    if (boardCards.length === 0 && orbitCardsAll.length === 0 && !hasAnyTasks) {
      dropZones = [];
      cardElements.clear();
      visibleCardsById.clear();
      visibleTodosById.clear();
      taskEditorEl = null;
      visibleTriageColumns = [];
      redrawPreservingFocus(
        stateBox,
        () => {
          stateBox.append(
            emptyState(
              "Nenhuma tarefa pendente",
              "Tudo pronto por aqui! Que tal criar algo novo?",
              [
                withFocusKey(
                  button(
                    "+ Criar tarefa",
                    () => taskInputEl?.focus(),
                    "primary",
                  ),
                  "kb-empty-create-task",
                ),
                withFocusKey(
                  button(
                    t("Connect E-mail"),
                    () => ctx.navigate("mailOverview"),
                    "subtle",
                  ),
                  "kb-empty-connect-mail",
                ),
                withFocusKey(
                  button(
                    t("Open Integrations"),
                    () => ctx.navigate("integrations"),
                    "",
                  ),
                  "kb-empty-integrations",
                ),
                withFocusKey(
                  button(t("Check again"), () => void load(true), "subtle"),
                  "kb-empty-reload",
                ),
              ],
            ),
          );
        },
        { fallback: () => taskInputEl ?? searchInput },
      );
      redrawPreservingFocus(columns, () => {}, {
        fallback: () =>
          (stateBox.querySelector("button") as HTMLElement | null) ??
          taskInputEl ??
          searchInput,
      });
      redrawPreservingFocus(terminalToggles, () => {}, {
        fallback: () => searchInput,
      });
      return;
    }
    const filteredBoard = boardCards.filter((c) =>
      matchesKanbanCard(c, sourceFilter, searchQuery),
    );
    const filteredOrbit = orbitCardsAll.filter((c: OrbitCard) =>
      matchesOrbitCard(c, sourceFilter, searchQuery),
    );
    redrawPreservingFocus(
      stateBox,
      () => {
        if (
          filteredBoard.length === 0 &&
          filteredOrbit.length === 0 &&
          filteredTodos.length === 0
        ) {
          const emptyText = t("No items match the current filter.");
          const clearBtn = withFocusKey(
            button(
              t("Clear filters"),
              () => {
                sourceFilter = "all";
                searchQuery = "";
                searchInput.value = "";
                syncFilterPills();
                draw();
                announce(t("Filters cleared."), { politeness: "polite" });
                searchInput.focus?.();
              },
              "subtle",
              true,
            ),
            "kb-clear-filters",
          );
          stateBox.append(
            statusBanner(
              { class: "kb-filter-empty", silent: true },
              h("span", { class: "kb-filter-empty-text", text: emptyText }),
              clearBtn,
            ),
          );
          const filterKey = `${sourceFilter}|${searchQuery.trim()}`;
          if (filterKey !== lastFilterEmptyKey) {
            lastFilterEmptyKey = filterKey;
            announce(emptyText, { politeness: "polite" });
          }
        } else {
          lastFilterEmptyKey = "";
        }
      },
      { fallback: activeCardOrSearch },
    );
    const groups = groupByColumn(filteredBoard);
    const counts: Record<KanbanColumn, number> = {
      precisa:
        groups.precisa.length +
        inColumn(filteredOrbit, "precisa").length +
        todoGroups.precisa.length,
      afazer:
        groups.afazer.length +
        inColumn(filteredOrbit, "afazer").length +
        todoGroups.afazer.length,
      esperando:
        groups.esperando.length +
        inColumn(filteredOrbit, "esperando").length +
        todoGroups.esperando.length,
      feito:
        groups.feito.length +
        inColumn(filteredOrbit, "feito").length +
        todoGroups.feito.length,
      nao:
        groups.nao.length +
        inColumn(filteredOrbit, "nao").length +
        todoGroups.nao.length,
    };
    const shownColumns = visibleColumns(counts, terminalOverrides);
    dropZones = [];
    drawTerminalToggles(counts, shownColumns);
    const nextTriageColumns: Array<{
      column: KanbanColumn;
      cardIds: string[];
    }> = [];
    for (const column of shownColumns) {
      const colTodos = todoGroups[column];
      const colCards = groups[column];
      nextTriageColumns.push({
        column,
        cardIds: [
          ...colTodos.map((item) => todoTriageId(item.id)),
          ...colCards.map((c) => c.id),
        ],
      });
    }
    redrawPreservingFocus(
      columns,
      () => {
        columns.setAttribute("data-view", "tecnico");
        cardElements.clear();
        visibleCardsById.clear();
        visibleTodosById.clear();
        taskEditorEl = null;
        for (const column of shownColumns) {
          for (const item of todoGroups[column]) {
            visibleTodosById.set(todoTriageId(item.id), item);
          }
          for (const c of groups[column]) visibleCardsById.set(c.id, c);
        }
        visibleTriageColumns = nextTriageColumns;
        const firstVisibleId =
          nextTriageColumns.find((c) => c.cardIds.length > 0)?.cardIds[0] ??
          null;
        const activeFocusId =
          triage.focusedCardId &&
          (visibleCardsById.has(triage.focusedCardId) ||
            visibleTodosById.has(triage.focusedCardId))
            ? triage.focusedCardId
            : null;
        const tabbableId = activeFocusId ?? firstVisibleId;

        for (const column of shownColumns) {
          const cards = groups[column];
          const orbitCards = inColumn(filteredOrbit, column);
          const todos = todoGroups[column];
          const body = h("div", { class: "kb-cards" });
          if (cards.length + orbitCards.length + todos.length === 0)
            body.append(
              h("div", { class: "hub-note kb-empty", text: t("Nothing here") }),
            );
          for (const item of todos) {
            const triageKey = todoTriageId(item.id);
            const el = hubTodoCardView(item, now, {
              isFocused: triageKey === activeFocusId,
              isTabbable: triageKey === tabbableId,
              onFocus: () => syncFocusedCard(triageKey, false),
            });
            cardElements.set(triageKey, el);
            body.append(el);
          }
          for (const card of cards) {
            const el = cardView(card, {
              onMove: (to) => void move(card, to, { restoreFocus: true }),
              onCopied: (text) =>
                message.show(text, { politeness: "polite", force: true }),
              onApprove: (text) => void approve(card, text),
              onReply: () => void reply(card),
              onResume: () => void resumeSession(card),
              busy: () => busy,
              isFocused: card.id === activeFocusId,
              isTabbable: card.id === tabbableId,
              onFocus: () => syncFocusedCard(card.id, false),
              onDraftBlur: (event) =>
                flushDeferredRefreshes(
                  ((event as FocusEvent).relatedTarget as Node | null) ?? null,
                ),
              onDragStart: (event, cardEl) =>
                startCardDrag(card, event, cardEl),
              onDragEnd: () => finishCardDrag(true),
            });
            cardElements.set(card.id, el);
            body.append(el);
          }
          for (const oc of orbitCards) {
            body.append(
              orbitCardView(oc, {
                onComplete: () => void completeOrbit(oc),
                onOpen: () => void openOrbit(),
                busy: () => busy,
              }),
            );
          }
          const section = h(
            "section",
            {
              class: "kb-column",
              "data-column": column,
              "aria-label": columnTitle(column),
            },
            h(
              "div",
              { class: "kb-column-head" },
              sectionHeading(columnTitle(column), "kb-col-title"),
              h("span", {
                class:
                  column === "precisa" && counts[column] > 0
                    ? "hub-tag kb-count kb-count-accent"
                    : "hub-tag kb-count",
                text: String(counts[column]),
              }),
            ),
            body,
          );
          wireDropZone(section, column);
          columns.append(section);
        }
      },
      {
        fallback: () =>
          (stateBox.querySelector("button") as HTMLElement | null) ??
          searchInput,
      },
    );
  }

  async function load(showLoading = false) {
    if (showLoading) {
      message.clear();
      const hasCards =
        (board?.cards?.length ?? 0) + (orbit?.cards?.length ?? 0) > 0;
      if (!hasCards) {
        loaded = false;
        draw();
      }
    }
    const r = await KanbanBridge.board();
    if (left) return;
    if (r.ok) {
      board = r.value;
      loadError = null;
    } else {
      if (!loaded) {
        loadError = r.error;
        draw();
        return;
      }
      message.show(r.error, { politeness: "assertive", force: true });
    }
    let targetCard: KanbanCard | null = null;
    if (pendingTargetCardId) {
      const requestedCardId = pendingTargetCardId;
      pendingTargetCardId = null;
      const boardCards = Array.isArray(board?.cards) ? board.cards : [];
      targetCard = boardCards.find((c) => c.id === requestedCardId) ?? null;
      if (targetCard) {
        let stateChanged = false;
        if (!matchesKanbanCard(targetCard, sourceFilter, searchQuery)) {
          sourceFilter = "all";
          searchQuery = "";
          searchInput.value = "";
          syncFilterPills();
          stateChanged = true;
        }
        if (
          TERMINAL_COLUMNS.includes(targetCard.column) &&
          terminalOverrides.get(targetCard.column) === false
        ) {
          terminalOverrides.set(targetCard.column, true);
          stateChanged = true;
        }
        if (stateChanged) persistState();
        triage.setFocused(targetCard.id);
      }
    }
    loaded = true;
    draw();
    await Promise.all([loadMail(), loadOrbit()]);
    if (left) return;
    if (targetCard && cardElements.has(targetCard.id)) {
      const targetCardId = targetCard.id;
      focusTargetCard(targetCardId);
      clearTargetFocusTimer();
      targetFocusTimer = setTimeout(() => {
        targetFocusTimer = null;
        focusTargetCard(targetCardId);
      }, 0);
    }
  }

  async function loadOrbit() {
    const r = await OrbitBridge.board();
    orbit = r.ok ? (r.value ?? null) : null;
    if (!r.ok) orbitMessage = r.error;
    drawOrbit();
    draw();
  }

  /** Ações que gravam no Orbit: o Rust pede o clique da M1 e devolve o quadro e, no conflito, o estado atual. */
  function afterOrbitWrite(
    r: { ok: true; value: OrbitActionResult } | { ok: false; error: string },
    done: string,
    failed: (error: string) => string,
  ) {
    if (!r.ok) {
      orbitMessage = failed(r.error);
      return;
    }
    orbit = r.value.board;
    if (r.value.conflict) orbitMessage = conflictNote(r.value.current);
    else if (r.value.duplicates > 0)
      orbitMessage = t("Created. Orbit warned of {count} similar pendencies.", {
        count: String(r.value.duplicates),
      });
    else orbitMessage = done;
  }

  async function completeOrbit(card: OrbitCard) {
    if (busy) return;
    busy = true;
    orbitMessage = t("Completing…");
    drawOrbit();
    const r = await OrbitBridge.complete(card);
    busy = false;
    afterOrbitWrite(r, t("Pendency completed in Orbit."), (error) =>
      t("Could not complete: {error}", { error }),
    );
    drawOrbit();
    draw();
    if (!r.ok) await loadOrbit();
  }

  async function openOrbit() {
    if (busy) return;
    const r = await OrbitBridge.open();
    orbitMessage = r.ok ? t("Orbit opened. Nothing was sent.") : r.error;
    drawOrbit();
    draw();
  }

  async function chooseRoot(root: string | null) {
    if (busy) return;
    busy = true;
    const r = await OrbitBridge.setRoot(root);
    busy = false;
    orbitMessage = r.ok ? "" : r.error;
    if (r.ok) orbit = r.value;
    drawOrbit();
    draw();
  }

  /** "Conectar o Orbit" só com cliques: acha a pasta sozinho ou abre o seletor de pasta. */
  const orbitConnect = orbitConnector(
    (text, onclick, kind = "") => button(text, onclick, kind, true),
    (board) => {
      orbit = board;
      orbitMessage = "";
      drawOrbit();
      draw();
    },
  );

  /** A área "Orbit (trabalho)": o estado, a pasta, "Responder cliente PJ" e o formulário de nova pendência. */
  function drawOrbit() {
    syncDrawers();
    redrawPreservingFocus(
      orbitBox,
      () => {
        orbitFormEl = null;
        // Sem resposta do Rust (fora do aplicativo) a área nem aparece; só o erro, se houver.
        if (!orbit) {
          if (orbitMessage) {
            orbitBox.append(
              statusBanner({
                class: "hub-note",
                text: orbitMessage,
                dedupeKey: "kanban-orbit-msg",
              }),
            );
          } else {
            resetBannerDedupe("kanban-orbit-msg", "polite");
          }
          return;
        }
        const head = h(
          "div",
          { class: "kb-mail-account kb-drawer-head" },
          sectionHeading(t("Orbit (work)")),
        );
        const headActions = h("div", { class: "kb-actions" });
        if (orbit && orbit.state !== "notConfigured")
          headActions.append(
            withFocusKey(
              button(
                t("Turn off Orbit"),
                () => void chooseRoot(null),
                "",
                true,
              ),
              "kb-orbit-turn-off",
            ),
          );
        headActions.append(
          withFocusKey(
            contextualButton(
              t("Close"),
              t("Orbit (work)"),
              () => setOpenDrawer(null, { restoreFocus: true }),
              "subtle",
              true,
            ),
            "kb-orbit-close",
          ),
        );
        head.append(headActions);
        orbitBox.append(head, orbitConnect.el);
        void orbitConnect.update(orbit);
        const why = orbitNote(orbit);
        if (why) {
          orbitBox.append(
            statusBanner({
              class: "hub-note kb-orbit-note",
              text: why,
              dedupeKey: "kanban-orbit-note",
            }),
          );
        } else {
          resetBannerDedupe("kanban-orbit-note", "polite");
        }
        if (orbitMessage) {
          orbitBox.append(
            statusBanner({
              class: "hub-note",
              text: orbitMessage,
              dedupeKey: "kanban-orbit-msg",
            }),
          );
        } else {
          resetBannerDedupe("kanban-orbit-msg", "polite");
        }
        if (!connected(orbit)) return;
        orbitFormEl = orbitForm();
        orbitBox.append(orbitFormEl);
      },
      { fallback: () => (!orbitTrigger.hidden ? orbitTrigger : searchInput) },
    );
  }

  function orbitForm(): HTMLElement {
    const form = { clientId: "", action: "", dueOn: "", dueTime: "" };
    const search = h("input", {
      type: "text",
      class: "kb-account",
      "data-focus-key": "kb-orbit-client-search",
      "aria-label": t("Client name"),
      placeholder: t("Client name"),
    }) as HTMLInputElement;
    const pick = h("select", {
      class: "kb-account",
      "data-focus-key": "kb-orbit-client-pick",
      "aria-label": t("Choose the client"),
    }) as HTMLSelectElement;
    const action = h("input", {
      type: "text",
      class: "kb-account",
      maxlength: "500",
      "data-focus-key": "kb-orbit-action",
      "aria-label": t("What to do"),
      placeholder: t("What to do"),
    }) as HTMLInputElement;
    const date = h("input", {
      type: "date",
      class: "kb-account",
      "data-focus-key": "kb-orbit-date",
      "aria-label": t("Date (optional)"),
    }) as HTMLInputElement;
    const time = h("input", {
      type: "time",
      class: "kb-account",
      "data-focus-key": "kb-orbit-time",
      "aria-label": t("Time (optional)"),
    }) as HTMLInputElement;
    const searchBtn = withFocusKey(
      button(t("Search"), () => void find(), "", true),
      "kb-orbit-client-search-btn",
    );
    const create = withFocusKey(
      button(t("Create in Orbit"), () => void submit(), "primary", true),
      "kb-orbit-create",
    );
    const sync = () => {
      form.clientId = pick.value ?? "";
      form.action = action.value ?? "";
      form.dueOn = date.value ?? "";
      form.dueTime = time.value ?? "";
      const ok = canCreate(form);
      create.disabled = !ok;
      create.setAttribute("aria-disabled", String(!ok));
    };
    const fill = () => {
      // focus-guard: allow (select options only; select element stays mounted)
      clear(pick);
      pick.append(h("option", { value: "", text: t("Choose the client") }));
      for (const c of orbitClients)
        pick.append(h("option", { value: c.id, text: c.name }));
      sync();
    };
    for (const el of [pick, action, date, time]) {
      el.addEventListener("input", sync);
      el.addEventListener("change", sync);
    }
    for (const el of [search, searchBtn, pick, action, date, time, create]) {
      el.addEventListener("blur", (e) =>
        flushDeferredRefreshes(
          ((e as FocusEvent).relatedTarget as Node | null) ?? null,
        ),
      );
    }
    async function find() {
      const r = await OrbitBridge.clients(search.value);
      orbitClients = r.ok ? r.value : [];
      if (!r.ok)
        orbitMessage = t("Could not search: {error}", { error: r.error });
      else if (orbitClients.length === 0) orbitMessage = t("No client found.");
      fill();
    }
    async function submit() {
      if (busy || create.disabled) return;
      busy = true;
      orbitMessage = t("Creating…");
      const r = await OrbitBridge.create(orbit?.createToken ?? "", form);
      busy = false;
      afterOrbitWrite(r, t("Pendency created in Orbit."), (error) =>
        t("Could not create: {error}", { error }),
      );
      if (r.ok) orbitClients = [];
      drawOrbit();
      draw();
      if (!r.ok) await loadOrbit();
      flushDeferredRefreshes(null);
    }
    fill();
    return h(
      "div",
      { class: "kb-clean" },
      cardHeading(t("New pendency in Orbit"), "kb-title"),
      h("div", { class: "kb-actions" }, search, searchBtn, pick),
      h("div", { class: "kb-actions" }, action, date, time, create),
      h("div", {
        class: "hub-note",
        text: t(
          "Created directly in Orbit, which logs it in its history. With a date, Orbit also adds it to its own Google Calendar. Asks for your OK the first time.",
        ),
      }),
    );
  }

  async function loadMail() {
    const [a, c] = await Promise.all([
      KanbanBridge.mailAccounts(),
      KanbanBridge.cleanup(),
    ]);
    accounts = a.ok ? (a.value ?? null) : null;
    cleanup = c.ok ? (c.value ?? null) : null;
    drawMail();
  }

  /** A conta pessoal, a limpeza proposta e o Desfazer do último lote. */
  function drawMail() {
    drawUndoBanner();
    syncDrawers();
    redrawPreservingFocus(
      mailBox,
      () => {
        if (!accounts && !cleanup) return;
        const personal = accounts?.personal ?? null;
        const head = h(
          "div",
          { class: "kb-mail-account kb-drawer-head" },
          sectionHeading(t("Personal e-mail account")),
        );
        const headControls = h("div", { class: "kb-actions" });
        if (accounts && (accounts.accounts.length > 0 || personal)) {
          const select = h("select", {
            class: "kb-account",
            "data-focus-key": "kb-mail-account",
            "aria-label": t("Personal e-mail account"),
          }) as HTMLSelectElement;
          select.append(
            h("option", { value: "", text: t("No account chosen") }),
          );
          for (const account of accounts.accounts)
            select.append(h("option", { value: account, text: account }));
          select.value = personal ?? "";
          select.addEventListener(
            "change",
            () => void choosePersonal(select.value || null),
          );
          headControls.append(select);
        }
        headControls.append(
          withFocusKey(
            contextualButton(
              t("Close"),
              t("Personal e-mail account"),
              () => setOpenDrawer(null, { restoreFocus: true }),
              "subtle",
              true,
            ),
            "kb-mail-close",
          ),
        );
        head.append(headControls);
        mailBox.append(head);
        if (accounts && accounts.accounts.length === 0 && !personal) {
          mailBox.append(
            h("div", {
              class: "hub-note",
              text: t(
                "No e-mail account found. Open MailCraft and open the board again.",
              ),
            }),
          );
        } else {
          mailBox.append(
            h("div", {
              class: "hub-note",
              text: t(
                "Only the account you choose shows up here. With none chosen, no e-mail enters the board.",
              ),
            }),
          );
        }
        const why = mailNote(cleanup, board?.mailPersonal ?? personal !== null);
        if (why)
          mailBox.append(
            h("div", { class: "hub-note kb-mail-note", text: why }),
          );
        const groups = cleanup?.state === "ok" ? cleanup.groups : [];
        if (groups.length > 0) {
          mailBox.append(
            sectionHeading(t("Proposed cleanup"), "kb-clean-head"),
            h("div", {
              class: "hub-note",
              text: t(
                "Nothing leaves your inbox until you click. Uncheck what you want to keep; everything archived can be undone.",
              ),
            }),
          );
          for (const group of groups) mailBox.append(groupView(group));
        }
      },
      { fallback: () => (!mailTrigger.hidden ? mailTrigger : searchInput) },
    );
  }

  /** Um grupo: o título com a contagem, a lista com caixas e o botão "Arquivar N". */
  function groupView(group: CleanupGroup): HTMLElement {
    const title = groupTitle(group.id, group.items.length);
    const off = unchecked.get(group.id) ?? new Set<string>();
    unchecked.set(group.id, off);
    const archive = withFocusKey(
      button("", () => void archiveGroup(group), "primary", true),
      `kb-mail-archive-${group.id}`,
    );
    const sync = () => {
      const n = checkedIds(group.items, off).length;
      const label = t("Archive {count}", { count: String(n) });
      archive.textContent = label;
      setContextualLabel(archive, label, title);
      archive.disabled = n === 0;
      archive.setAttribute("aria-disabled", String(n === 0));
    };
    const list = scrollableRegion(
      h("div", { class: "kb-clean-rows" }),
      tl("Proposed cleanup"),
    );
    for (const item of group.items) {
      const box = h("input", {
        type: "checkbox",
        "data-focus-key": `kb-mail-item-${group.id}-${item.id}`,
        "aria-label": item.subject || item.sender,
      }) as HTMLInputElement;
      box.checked = !off.has(item.id);
      box.addEventListener("change", () => {
        if (box.checked) off.delete(item.id);
        else off.add(item.id);
        sync();
      });
      list.append(
        h(
          "label",
          { class: "kb-clean-row" },
          box,
          h(
            "span",
            { class: "kb-clean-text" },
            h("span", { class: "kb-clean-sender", text: item.sender }),
            h("span", { text: item.subject }),
          ),
          h("span", { class: "hub-note", text: shortTime(item.date) }),
        ),
      );
    }
    sync();
    const { el: cardEl, heading } = assistantCard(title, {
      className: "kb-clean",
      headingClassName: "kb-title",
      attrs: { "data-group": group.id },
    });
    cardEl.append(
      h("div", { class: "kb-head" }, heading, archive),
      h(
        "details",
        { class: "kb-clean-list", open: true },
        h("summary", {
          "data-focus-key": `kb-mail-summary-${group.id}`,
          text: t("Show the list"),
        }),
        list,
      ),
    );
    return cardEl;
  }

  async function choosePersonal(account: string | null) {
    if (busy) return;
    busy = true;
    message.clear();
    const r = await KanbanBridge.setPersonal(account);
    busy = false;
    if (!r.ok)
      message.show(
        t("Could not save the account: {error}", {
          error: r.error,
        }),
        { politeness: "assertive", force: true },
      );
    await load();
  }

  async function reply(card: KanbanCard) {
    if (busy) return;
    busy = true;
    message.clear();
    const r = await KanbanBridge.reply(card);
    busy = false;
    message.show(
      r.ok
        ? t("Reply draft opened. Nothing was sent.")
        : t("Could not open the reply: {error}", { error: r.error }),
      { politeness: r.ok ? "polite" : "assertive", force: true },
    );
  }

  async function resumeSession(card: KanbanCard) {
    if (busy) return;
    busy = true;
    message.clear();
    const r = await KanbanBridge.openSession(card);
    busy = false;
    if (r.ok) {
      note.show(t("Session window opened."), { force: true });
    } else {
      message.show(
        t("Could not resume the session: {error}", {
          error: r.error,
        }),
        { politeness: "assertive", force: true },
      );
    }
  }

  async function archiveGroup(group: CleanupGroup) {
    if (busy) return;
    const off = unchecked.get(group.id) ?? new Set<string>();
    const ids = checkedIds(group.items, off);
    if (ids.length === 0) return;
    busy = true;
    message.show(t("Archiving…"), { politeness: "polite", force: true });
    const keep = group.items.filter((i) => off.has(i.id)).map((i) => i.id);
    const r = await KanbanBridge.archive(group, ids, keep);
    busy = false;
    if (!r.ok) {
      message.show(t("Could not archive: {error}", { error: r.error }), {
        politeness: "assertive",
        force: true,
      });
    } else if (r.value?.error) {
      message.show(
        t("{count} archived; stopped: {error}", {
          count: String(r.value.archived),
          error: r.value.error,
        }),
        { politeness: "assertive", force: true },
      );
    } else {
      message.show(
        t("{count} messages archived", {
          count: String(r.value?.archived ?? 0),
        }),
        { politeness: "polite", force: true },
      );
    }
    unchecked.delete(group.id);
    await load();
  }

  async function undo(batch: string) {
    if (busy) return;
    busy = true;
    message.clear();
    const r = await KanbanBridge.undo(batch);
    busy = false;
    if (!r.ok) {
      message.show(t("Could not undo: {error}", { error: r.error }), {
        politeness: "assertive",
        force: true,
      });
    } else {
      const back = t("{count} messages back in the inbox", {
        count: String(r.value?.restored ?? 0),
      });
      const failed = Boolean(r.value && r.value.failed > 0);
      message.show(
        failed
          ? `${back}. ${t("{count} could not be returned; try again.", { count: String(r.value?.failed ?? 0) })}`
          : back,
        { politeness: failed ? "assertive" : "polite", force: true },
      );
    }
    await load();
  }

  async function move(
    card: KanbanCard,
    to: KanbanColumn,
    opts?: { isUndo?: boolean; restoreFocus?: boolean },
  ) {
    if (busy) return;
    if (!canDropCard(card, to)) return;
    const previousColumns = visibleTriageColumns;
    busy = true;
    message.clear();
    const r = await KanbanBridge.move(card, to);
    busy = false;
    if (left) return;
    if (r.ok) {
      board = r.value;
      clearMoveUndoTimer();
      clearUndoNoticeTimer();
      if (opts?.isUndo) {
        triage.clearUndo();
        undoAnnouncement = undoneBannerText(card.title, to);
        undoNoticeTimer = setTimeout(() => {
          undoNoticeTimer = null;
          undoAnnouncement = "";
          if (!left) drawUndoBanner();
        }, 4000);
      } else {
        undoAnnouncement = "";
        triage.setUndo(recordMoveUndo(card, to));
        moveUndoTimer = setTimeout(() => {
          moveUndoTimer = null;
          triage.clearUndo();
          if (!left) drawUndoBanner();
        }, MOVE_UNDO_TTL_MS);
      }
      draw();
      void ctx.refreshCounters?.();
      if (opts?.restoreFocus) {
        const nextFocus = opts.isUndo
          ? card.id
          : resolveAfterMoveFocus(
              previousColumns,
              visibleTriageColumns,
              card.id,
            );
        if (nextFocus) syncFocusedCard(nextFocus, true);
      }
    } else {
      message.show(
        t("Could not move the card: {error}", {
          error: r.error,
        }),
        { politeness: "assertive", force: true },
      );
      await load();
    }
  }

  async function moveTodo(
    item: TodoItem,
    to: KanbanColumn,
    opts?: { restoreFocus?: boolean },
  ) {
    if (busy) return;
    const transition = planTodoColumnTransition(item, to, new Date());
    if (!transition) return;
    if (editingTaskId === item.id) {
      editingTaskId = null;
      editingTaskError = "";
    }
    const previousColumns = visibleTriageColumns;
    const triageKey = todoTriageId(item.id);
    busy = true;
    message.clear();
    let spawnedOccurrenceId: string | null = null;
    try {
      ({ spawnedOccurrenceId } = await executeTodoColumnTransition(transition));
    } catch (err) {
      busy = false;
      if (left) return;
      message.show(
        userErrorText(err, "Não foi possível mover a tarefa.", {
          context: "hub.kanban.moveTask",
        }),
        { politeness: "assertive", force: true },
      );
      await loadTasks();
      return;
    }
    busy = false;
    if (left) return;
    clearMoveUndoTimer();
    clearUndoNoticeTimer();
    undoAnnouncement = "";
    triage.setUndo(recordTodoMoveUndo(item, transition, spawnedOccurrenceId));
    moveUndoTimer = setTimeout(() => {
      moveUndoTimer = null;
      triage.clearUndo();
      if (!left) drawUndoBanner();
    }, MOVE_UNDO_TTL_MS);
    await loadTasks();
    if (left) return;
    void ctx.refreshCounters?.();
    if (opts?.restoreFocus) {
      const nextFocus = resolveAfterMoveFocus(
        previousColumns,
        visibleTriageColumns,
        triageKey,
      );
      if (nextFocus) syncFocusedCard(nextFocus, true);
    }
  }

  async function undoTodoMove(entry: PendingTodoMoveUndo) {
    if (busy) return;
    busy = true;
    message.clear();
    try {
      await undoTodoColumnTransition(entry);
    } catch (err) {
      busy = false;
      if (left) return;
      message.show(
        userErrorText(err, "Não foi possível desfazer o movimento da tarefa.", {
          context: "hub.kanban.undoMoveTask",
        }),
        { politeness: "assertive", force: true },
      );
      await loadTasks();
      return;
    }
    busy = false;
    if (left) return;
    clearMoveUndoTimer();
    clearUndoNoticeTimer();
    triage.clearUndo();
    undoAnnouncement = undoneBannerText(entry.title, entry.from);
    undoNoticeTimer = setTimeout(() => {
      undoNoticeTimer = null;
      undoAnnouncement = "";
      if (!left) drawUndoBanner();
    }, 4000);
    await loadTasks();
    if (left) return;
    void ctx.refreshCounters?.();
    const triageKey = todoTriageId(entry.taskId);
    if (cardElements.has(triageKey)) {
      syncFocusedCard(triageKey, true);
    }
  }

  async function undoMove() {
    if (busy) return;
    if (triage.pendingUndo?.kind === "todo") {
      await undoTodoMove(triage.pendingUndo);
      return;
    }
    const resolved = resolveUndoMove(triage.pendingUndo, board);
    if (!resolved) {
      clearMoveUndoTimer();
      triage.clearUndo();
      drawUndoBanner();
      return;
    }
    await move(resolved.card, resolved.to, {
      isUndo: true,
      restoreFocus: true,
    });
  }

  function handleKeydown(event: Event) {
    if (left || handledKeyEvents.has(event)) return;
    handledKeyEvents.add(event);
    const e = event as KeyboardEvent;
    if (e.key === "Escape" && openDrawer !== null && !e.defaultPrevented) {
      e.preventDefault();
      e.stopPropagation();
      setOpenDrawer(null, { restoreFocus: true });
      return;
    }
    if (
      e.key === "Escape" &&
      hasOpenMcPanel() &&
      !mcRecordBusy &&
      !mcDelegarBusy &&
      !e.defaultPrevented
    ) {
      e.preventDefault();
      e.stopPropagation();
      closeMcPanels({ restoreFocus: true });
      return;
    }
    if (busy) return;
    if (viewMode === "tecnico") {
      const focusedItem = focusedTechTriageId
        ? (visibleTechByTriageId.get(focusedTechTriageId) ?? null)
        : null;
      const techAction = resolveTechShortcut({
        key: e.key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        editable: isEditableTarget(e.target),
        inBoardFocus: Boolean(e.target && columns.contains(e.target as Node)),
        columns: visibleTechColumns,
        focusedItem,
      });
      if (!techAction) return;
      e.preventDefault();
      if (techAction.kind === "focus") {
        syncFocusedTechCard(techAction.cardId, true);
      } else {
        const target = visibleTechByTriageId.get(techAction.cardId);
        if (target) {
          void applyTechMove(target, techAction.to, {
            isReopen: techAction.kind === "reopen",
            restoreFocus: true,
          });
        }
      }
      return;
    }
    const focusedCard = triage.focusedCardId
      ? (visibleCardsById.get(triage.focusedCardId) ?? null)
      : null;
    const focusedTodoItem =
      !focusedCard && triage.focusedCardId
        ? (visibleTodosById.get(triage.focusedCardId) ?? null)
        : null;
    const focusedTodo =
      focusedTodoItem && triage.focusedCardId
        ? {
            id: triage.focusedCardId,
            item: focusedTodoItem,
            todayIso: lastDrawTodayIso,
          }
        : null;
    const action = resolveTriageShortcut({
      key: e.key,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      editable: isEditableTarget(e.target),
      inBoardFocus: Boolean(e.target && columns.contains(e.target as Node)),
      columns: visibleTriageColumns,
      focusedCard,
      focusedTodo,
      hasUndo: triage.pendingUndo !== null,
    });
    if (!action) return;
    e.preventDefault();
    if (action.kind === "focus") {
      syncFocusedCard(action.cardId, true);
    } else if (action.kind === "move") {
      const targetCard = visibleCardsById.get(action.cardId);
      if (targetCard) {
        void move(targetCard, action.to, { restoreFocus: true });
      } else {
        const targetTodo = visibleTodosById.get(action.cardId);
        if (targetTodo) {
          void moveTodo(targetTodo, action.to, { restoreFocus: true });
        }
      }
    } else if (action.kind === "undo") {
      void undoMove();
    }
  }

  function handleBoardFocusout(event: Event) {
    const e = event as FocusEvent;
    const nextTarget = (e.relatedTarget as Node | null) ?? null;
    flushDeferredRefreshes(nextTarget);
    if (nextTarget && columns.contains(nextTarget)) return;
    if (triage.focusedCardId !== null) {
      syncFocusedCard(null, false);
    }
  }

  function handleOrbitFocusout(event: Event) {
    const e = event as FocusEvent;
    const nextTarget = (e.relatedTarget as Node | null) ?? null;
    flushDeferredRefreshes(nextTarget);
  }

  page.addEventListener("keydown", handleKeydown);
  columns.addEventListener("focusout", handleBoardFocusout);
  orbitBox.addEventListener("focusout", handleOrbitFocusout);

  async function approve(card: KanbanCard, text: string) {
    if (busy) return;
    busy = true;
    message.show(t("Approving…"), { politeness: "polite", force: true });
    const r = await KanbanBridge.approve(card, text);
    busy = false;
    if (r.ok) {
      board = r.value;
      message.show(
        t("Confirmation window opened. Confirm the sending there."),
        { politeness: "polite", force: true },
      );
      draw();
      void ctx.refreshCounters?.();
    } else {
      message.show(t("Could not approve: {error}", { error: r.error }), {
        politeness: "assertive",
        force: true,
      });
      await load();
    }
    flushDeferredRefreshes(null);
  }

  // O Rust avisa o Hub a cada ciclo de leitura e a cada resumo novo; o quadro se refaz sozinho.
  // Enquanto um arraste ou edição de rascunho/formulário do Orbit estiver ativo, adiamos o redesenho.
  const unlisten = await onEvent<unknown>("whatsapp-pessoal", () => {
    if (left) return;
    if (isEditingDraftOrOrbitForm()) {
      pendingBoardRefresh = true;
      return;
    }
    if (!busy && triage.requestRefresh()) void load();
  });
  const unlistenTasks = await onEvent<unknown>("tasks-changed", () => {
    if (left) return;
    if (isEditingDraftOrOrbitForm()) {
      pendingTasksRefresh = true;
      return;
    }
    void loadTasks();
  });
  ctx.onLeave = () => {
    persistState();
    left = true;
    pendingBoardRefresh = false;
    pendingTasksRefresh = false;
    clearMoveUndoTimer();
    clearUndoNoticeTimer();
    clearTargetFocusTimer();
    page.removeEventListener("keydown", handleKeydown);
    columns.removeEventListener("focusout", handleBoardFocusout);
    orbitBox.removeEventListener("focusout", handleOrbitFocusout);
    mcPanelScope.close(false);
    triage.reset();
    unlisten();
    unlistenTasks();
  };

  async function loadMc() {
    const [r, d] = await Promise.all([
      McBridge.ler(),
      McDelegarBridge.listar(),
    ]);
    if (left) return;
    let changed = false;
    if (r.ok && r.value && Array.isArray(r.value.tarefas)) {
      mcVisao = r.value;
      changed = true;
    }
    if (d.ok && Array.isArray(d.value)) {
      mcDelegacoes = d.value;
      changed = true;
    }
    if (changed && viewMode === "tecnico") {
      void loadFila(activeFilaRepo());
      draw();
    }
  }

  draw();
  await Promise.all([load(), loadTasks(), loadMc()]);
}
