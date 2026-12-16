// Aba "Esperando você" do painel grande (L-DU3): fila unificada em Master-Detail com tudo o que
// aguarda decisão do dono — perguntas paradas (`perguntar_ao_dono`), aprovações de agentes e de
// ferramentas internas (`mochi_tool`), cartões de ação do piloto, rascunhos de WhatsApp e e-mail e
// propostas de ajudantes.
//
// Invariantes: nenhum envio ou execução automática; cada ação exige clique explícito (com guarda
// de clique em aprovações e cartões de ação) e todo texto externo entra por `textContent`.

import { type ActionCard, projectActionCard } from "../core/action-cards";
import {
  alvoDaProposta,
  podeAbrirPrRascunho,
  podePublicar,
  type Proposta,
  tipoDaProposta,
} from "../core/ajudantes";
import {
  countsEsperando,
  ESPERANDO_FILTROS,
  type EsperandoFiltro,
  type EsperandoItem,
  filterEsperando,
} from "../core/esperando";
import { canApprove, type KanbanCard, shownDraft } from "../core/kanban";
import { alertBanner } from "../core/live-region";
import { ageLabel } from "../core/plan";
import type { ApprovalInfo } from "../core/state";
import { t } from "../i18n/i18n";
import { wireMasterList } from "../views/a11y";
import { h, scrollableRegion } from "../views/dom";
import { itemActionLabel } from "./acessibilidade";

export interface EsperandoTabOptions {
  now: number;
  items: readonly EsperandoItem[];
  filter: EsperandoFiltro;
  selectedId: string | null;
  /** Resposta digitada ou opção escolhida para a pergunta parada atual. */
  questionOption: string | null;
  questionText: string;
  /** Rascunho editável do cartão de WhatsApp selecionado. */
  waDraftText: string;
  /** Recibo recém-gravado de um cartão de ação decidido nesta sessão do painel. */
  lastReceipt: ActionCard | null;
  busy: boolean;
  error: string;
  /** Nome amigável do agente para aprovações de agentes (por pillId). */
  agentNameFor?: (pillId: string) => string | null;
  onFilter: (filter: EsperandoFiltro) => void;
  onSelect: (id: string) => void;
  onQuestionOption: (option: string) => void;
  onQuestionText: (text: string) => void;
  onAnswerQuestion: (answer: string) => void;
  onCancelQuestion: () => void;
  onDecideApproval: (
    req: ApprovalInfo,
    decision: "allow" | "deny" | "always",
  ) => void;
  onShowCardFor: (pillId: string) => void;
  onDecideActionCard: (card: ActionCard, decision: "allow" | "deny") => void;
  onClearReceipt: () => void;
  onWaDraftInput: (text: string) => void;
  onApproveWa: (card: KanbanCard, text: string) => void;
  onOpenWa: (card: KanbanCard) => void;
  onOpenMailDraft: (card: KanbanCard) => void;
  onOpenMail: (card: KanbanCard) => void;
  onPublishProposal: (p: Proposta) => void;
  onOpenProposalPr: (p: Proposta) => void;
  onDiscardProposal: (p: Proposta) => void;
}

function filterLabel(filtro: EsperandoFiltro): string {
  switch (filtro) {
    case "tudo":
      return t("All");
    case "aprovacoes":
      return t("Approvals");
    case "perguntas":
      return t("Questions");
    case "rascunhos":
      return t("Drafts");
    case "ajudantes":
      return t("Helpers");
  }
}

function riskLabel(risk: ApprovalInfo["mochiRisk"]): string {
  switch (risk) {
    case "low":
      return t("Risk: low");
    case "medium":
      return t("Risk: medium");
    default:
      return t("Risk: high");
  }
}

function rowTitle(item: EsperandoItem): string {
  switch (item.kind) {
    case "pergunta":
      return `${t("Lumen question")} · ${item.pergunta.text}`;
    case "aprovacao": {
      const target =
        item.approval.mochiSummary ||
        item.approval.command ||
        item.approval.tool;
      return `${t("Pending approval")} · ${target}`;
    }
    case "action_card":
      return `${item.card.toolLabel} · ${item.card.target}`;
    case "rascunho_email":
      return item.card.mail
        ? `${item.card.mail.sender} · ${item.card.mail.subject}`
        : item.card.title;
    case "rascunho_wa":
      return item.card.summary
        ? `${item.card.title} · ${item.card.summary}`
        : item.card.title;
    case "proposta":
      return `${tipoDaProposta(item.proposta)} · ${alvoDaProposta(item.proposta)}`;
  }
}

function rowMeta(
  item: EsperandoItem,
  now: number,
  agentNameFor?: (pillId: string) => string | null,
): string {
  const when = ageLabel(item.atMs, now);
  switch (item.kind) {
    case "pergunta":
      return `${t("Question")} · ${when}`;
    case "aprovacao":
      if (item.isMochiTool) {
        return `${t("Internal tool")} · ${riskLabel(item.approval.mochiRisk)} · ${when}`;
      }
      return `${agentNameFor?.(item.approval.pillId) || item.approval.tool} · ${when}`;
    case "action_card":
      return `${t("Action card")} · ${projectActionCard(item.card, now).badge} · ${when}`;
    case "rascunho_email":
      return `${t("E-mail draft")} · ${when}`;
    case "rascunho_wa":
      return `${t("WhatsApp draft")} · ${when}`;
    case "proposta":
      return `${t("Helpers")} · ${item.proposta.repo} · ${when}`;
  }
}

function btn(
  label: string,
  onclick: () => void,
  kind: "primary" | "plain" = "plain",
  disabled = false,
  ariaLabel?: string,
): HTMLButtonElement {
  return h(
    "button",
    {
      type: "button",
      class: `pn-btn ${kind}`,
      disabled,
      "aria-label": ariaLabel,
      onclick,
    },
    h("span", { text: label }),
  ) as HTMLButtonElement;
}

function renderReceiptInspector(
  card: ActionCard,
  o: EsperandoTabOptions,
): HTMLElement {
  const view = projectActionCard(card, o.now);
  return h(
    "div",
    { class: "pn-esp-card" },
    h(
      "div",
      { class: "pn-esp-card-head" },
      h("span", {
        class: "pn-esp-card-kicker",
        text: `${t("Execution receipt")} · ${view.badge}`,
      }),
      view.receipt
        ? h("span", { class: "pn-esp-card-time", text: view.receipt.atLabel })
        : null,
    ),
    h("h2", { class: "pn-esp-headline", text: view.toolLabel }),
    h("div", { class: "pn-code pn-esp-code", text: view.target }),
    view.receipt
      ? h(
          "div",
          { class: "pn-esp-receipt" },
          h("div", { class: "pn-esp-body", text: view.receipt.message }),
          h("div", {
            class: "pn-esp-sub",
            text: `${view.stateLabel} · ${view.receipt.verification}`,
          }),
        )
      : null,
    h(
      "div",
      { class: "pn-esp-card-actions" },
      btn(t("Next pending item"), o.onClearReceipt, "primary"),
    ),
  );
}

function renderInspector(
  item: EsperandoItem,
  o: EsperandoTabOptions,
): HTMLElement {
  const when = ageLabel(item.atMs, o.now);
  const errEl = o.error
    ? alertBanner({ class: "pn-esp-error", text: o.error })
    : null;

  switch (item.kind) {
    case "pergunta": {
      const p = item.pergunta;
      const effectiveAnswer = (
        o.questionText.trim() ||
        o.questionOption ||
        ""
      ).trim();
      const input = h("input", {
        type: "text",
        class: "pn-esp-input",
        value: o.questionText,
        placeholder: t("Or type another answer…"),
        "aria-label": t("Or type another answer…"),
        disabled: o.busy,
        oninput: (e: Event) =>
          o.onQuestionText((e.target as HTMLInputElement).value),
        onkeydown: (e: Event) => {
          const ke = e as KeyboardEvent;
          if (ke.key === "Enter" && !ke.shiftKey) {
            ke.preventDefault();
            const val = (
              (ke.target as HTMLInputElement).value.trim() ||
              o.questionOption ||
              ""
            ).trim();
            if (val && !o.busy) o.onAnswerQuestion(val);
          }
        },
      }) as HTMLInputElement;

      const optionsRow =
        p.options.length > 0
          ? h(
              "div",
              { class: "pn-esp-options" },
              ...p.options.map((opt) => {
                const selected =
                  !o.questionText.trim() && o.questionOption === opt;
                return h("button", {
                  type: "button",
                  class: selected ? "pn-esp-opt on" : "pn-esp-opt",
                  "aria-pressed": selected ? "true" : "false",
                  disabled: o.busy,
                  text: opt,
                  onclick: () => o.onQuestionOption(opt),
                });
              }),
            )
          : null;

      return h(
        "div",
        { class: "pn-esp-card", "data-esp-kind": "pergunta" },
        h(
          "div",
          { class: "pn-esp-card-head" },
          h("span", {
            class: "pn-esp-card-kicker",
            text: t("Question waiting for your reply"),
          }),
          h("span", { class: "pn-esp-card-time", text: when }),
        ),
        h("h2", { class: "pn-esp-headline", text: p.text }),
        optionsRow,
        input,
        errEl,
        h(
          "div",
          { class: "pn-esp-card-actions" },
          btn(t("Cancel"), o.onCancelQuestion, "plain", o.busy),
          btn(
            o.busy ? t("Sending reply…") : t("Reply"),
            () => {
              if (effectiveAnswer) o.onAnswerQuestion(effectiveAnswer);
            },
            "primary",
            o.busy || !effectiveAnswer,
          ),
        ),
      );
    }

    case "aprovacao": {
      const req = item.approval;
      const isQuestion = Boolean(req.questions && req.questions.length > 0);
      const kicker = item.isMochiTool
        ? `${t("Internal tool")} · ${riskLabel(req.mochiRisk)}`
        : o.agentNameFor?.(req.pillId) || t("Pending approval");
      const headline = item.isMochiTool
        ? req.mochiSummary || req.tool
        : req.tool;
      const targetText = item.isMochiTool
        ? req.tool !== headline
          ? req.tool
          : req.command
        : req.command;

      if (isQuestion) {
        const firstQ = req.questions?.[0];
        return h(
          "div",
          { class: "pn-esp-card", "data-esp-kind": "aprovacao" },
          h(
            "div",
            { class: "pn-esp-card-head" },
            h("span", { class: "pn-esp-card-kicker", text: kicker }),
            h("span", { class: "pn-esp-card-time", text: when }),
          ),
          h("h2", {
            class: "pn-esp-headline",
            text: firstQ?.question || t("Question waiting for your reply"),
          }),
          errEl,
          h(
            "div",
            { class: "pn-esp-card-actions" },
            btn(
              t("Show the card"),
              () => o.onShowCardFor(req.pillId),
              "primary",
              o.busy,
            ),
          ),
        );
      }

      const canAlways =
        item.isMochiTool &&
        req.allowAlways === true &&
        req.mochiRisk !== "high";

      return h(
        "div",
        { class: "pn-esp-card", "data-esp-kind": "aprovacao" },
        h(
          "div",
          { class: "pn-esp-card-head" },
          h("span", { class: "pn-esp-card-kicker", text: kicker }),
          h("span", { class: "pn-esp-card-time", text: when }),
        ),
        h("h2", { class: "pn-esp-headline", text: headline }),
        targetText
          ? h("div", { class: "pn-code pn-esp-code", text: targetText })
          : null,
        errEl,
        h(
          "div",
          { class: "pn-esp-card-actions" },
          btn(
            t("Deny"),
            () => o.onDecideApproval(req, "deny"),
            "plain",
            o.busy,
            itemActionLabel(t("Deny"), headline),
          ),
          canAlways
            ? btn(
                t("Always allow"),
                () => o.onDecideApproval(req, "always"),
                "plain",
                o.busy,
                itemActionLabel(t("Always allow"), headline),
              )
            : null,
          btn(
            t("Approve"),
            () => o.onDecideApproval(req, "allow"),
            "primary",
            o.busy,
            itemActionLabel(t("Approve"), headline),
          ),
        ),
      );
    }

    case "action_card": {
      const view = projectActionCard(item.card, o.now);
      return h(
        "div",
        { class: "pn-esp-card", "data-esp-kind": "action_card" },
        h(
          "div",
          { class: "pn-esp-card-head" },
          h("span", {
            class: "pn-esp-card-kicker",
            text: `${t("Action card")} · ${view.badge}`,
          }),
          h("span", { class: "pn-esp-card-time", text: view.expiresLabel }),
        ),
        h("h2", { class: "pn-esp-headline", text: view.toolLabel }),
        h("div", { class: "pn-code pn-esp-code", text: view.target }),
        h("div", { class: "pn-esp-body", text: view.reason }),
        errEl,
        h(
          "div",
          { class: "pn-esp-card-actions" },
          btn(
            t("Deny"),
            () => o.onDecideActionCard(item.card, "deny"),
            "plain",
            o.busy || !view.canDecide,
            itemActionLabel(t("Deny"), view.toolLabel),
          ),
          btn(
            t("Approve"),
            () => o.onDecideActionCard(item.card, "allow"),
            "primary",
            o.busy || !view.canDecide,
            itemActionLabel(t("Approve"), view.toolLabel),
          ),
        ),
      );
    }

    case "rascunho_wa": {
      const card = item.card;
      const draft = o.waDraftText;
      const approveEnabled = !o.busy && canApprove(card, draft);
      return h(
        "div",
        { class: "pn-esp-card", "data-esp-kind": "rascunho_wa" },
        h(
          "div",
          { class: "pn-esp-card-head" },
          h("span", {
            class: "pn-esp-card-kicker",
            text: t("WhatsApp draft"),
          }),
          h("span", { class: "pn-esp-card-time", text: when }),
        ),
        h("h2", { class: "pn-esp-headline", text: card.title }),
        card.summary
          ? h("div", { class: "pn-esp-sub", text: card.summary })
          : null,
        h("textarea", {
          class: "pn-esp-textarea",
          rows: "4",
          value: draft,
          "aria-label": t("WhatsApp draft"),
          disabled: o.busy,
          oninput: (e: Event) =>
            o.onWaDraftInput((e.target as HTMLTextAreaElement).value),
        }),
        errEl,
        h(
          "div",
          { class: "pn-esp-card-actions" },
          btn(
            t("Open conversation"),
            () => o.onOpenWa(card),
            "plain",
            o.busy,
            itemActionLabel(t("Open conversation"), card.title),
          ),
          btn(
            t("Approve"),
            () => o.onApproveWa(card, draft),
            "primary",
            !approveEnabled || !draft.trim(),
            itemActionLabel(t("Approve"), card.title),
          ),
        ),
      );
    }

    case "rascunho_email": {
      const card = item.card;
      const draft = shownDraft(card) ?? card.draft ?? "";
      const subject = card.mail?.subject || card.title;
      const sender = card.mail?.sender || "";
      return h(
        "div",
        { class: "pn-esp-card", "data-esp-kind": "rascunho_email" },
        h(
          "div",
          { class: "pn-esp-card-head" },
          h("span", { class: "pn-esp-card-kicker", text: t("E-mail draft") }),
          h("span", { class: "pn-esp-card-time", text: when }),
        ),
        h("h2", { class: "pn-esp-headline", text: subject }),
        sender ? h("div", { class: "pn-esp-sub", text: sender }) : null,
        card.summary
          ? h("div", { class: "pn-esp-body", text: card.summary })
          : null,
        draft ? h("div", { class: "pn-esp-preview", text: draft }) : null,
        errEl,
        h(
          "div",
          { class: "pn-esp-card-actions" },
          btn(
            t("Open e-mail"),
            () => o.onOpenMail(card),
            "plain",
            o.busy,
            itemActionLabel(t("Open e-mail"), subject),
          ),
          btn(
            t("Open draft"),
            () => o.onOpenMailDraft(card),
            "primary",
            o.busy,
            itemActionLabel(t("Open draft"), subject),
          ),
        ),
      );
    }

    case "proposta": {
      const p = item.proposta;
      const target = alvoDaProposta(p);
      const canPub = podePublicar(p);
      const canPr = podeAbrirPrRascunho(p);
      return h(
        "div",
        { class: "pn-esp-card", "data-esp-kind": "proposta" },
        h(
          "div",
          { class: "pn-esp-card-head" },
          h("span", {
            class: "pn-esp-card-kicker",
            text: `${tipoDaProposta(p)} · ${target}`,
          }),
          h("span", { class: "pn-esp-card-time", text: when }),
        ),
        h("h2", { class: "pn-esp-headline", text: p.titulo || target }),
        p.corpo ? h("div", { class: "pn-esp-preview", text: p.corpo }) : null,
        p.diff
          ? h("div", { class: "pn-code pn-esp-code", text: p.diff })
          : null,
        errEl,
        h(
          "div",
          { class: "pn-esp-card-actions" },
          btn(
            t("Discard"),
            () => o.onDiscardProposal(p),
            "plain",
            o.busy,
            itemActionLabel(t("Discard"), p.titulo || target),
          ),
          canPub
            ? btn(
                t("Publish"),
                () => o.onPublishProposal(p),
                "primary",
                o.busy,
                itemActionLabel(t("Publish"), p.titulo || target),
              )
            : canPr
              ? btn(
                  t("Open draft PR"),
                  () => o.onOpenProposalPr(p),
                  "primary",
                  o.busy,
                  itemActionLabel(t("Open draft PR"), p.titulo || target),
                )
              : null,
        ),
      );
    }
  }
}

/** Constrói o layout Master-Detail da aba "Esperando você". */
export function esperandoTab(o: EsperandoTabOptions): HTMLElement {
  const counts = countsEsperando(o.items);
  const visible = filterEsperando(o.items, o.filter);
  const selected =
    visible.find((item) => item.id === o.selectedId) ?? visible[0] ?? null;

  const chips = h(
    "div",
    {
      class: "pn-chips pn-esp-filters",
      role: "toolbar",
      "aria-label": t("Filter by category"),
    },
    ...ESPERANDO_FILTROS.map((filtro, idx) => {
      const active = filtro === o.filter;
      const n = counts[filtro];
      const chip = h(
        "button",
        {
          type: "button",
          class: active ? "pn-chip pn-esp-filter on" : "pn-chip pn-esp-filter",
          "data-esp-filter": filtro,
          "aria-pressed": active ? "true" : "false",
          tabindex: active ? "0" : "-1",
          onclick: () => o.onFilter(filtro),
        },
        h("span", { text: filterLabel(filtro) }),
        n > 0 && filtro !== "tudo"
          ? h("span", { class: "pn-esp-chip-count", text: String(n) })
          : null,
      ) as HTMLButtonElement;
      chip.addEventListener("keydown", (e) => {
        let nextIdx: number | null = null;
        if (e.key === "ArrowRight")
          nextIdx = (idx + 1) % ESPERANDO_FILTROS.length;
        else if (e.key === "ArrowLeft")
          nextIdx =
            (idx - 1 + ESPERANDO_FILTROS.length) % ESPERANDO_FILTROS.length;
        else if (e.key === "Home") nextIdx = 0;
        else if (e.key === "End") nextIdx = ESPERANDO_FILTROS.length - 1;
        if (nextIdx === null) return;
        e.preventDefault();
        o.onFilter(ESPERANDO_FILTROS[nextIdx]);
      });
      return chip;
    }),
  );

  const list = h("div", { class: "pn-esp-list" });
  if (visible.length === 0) {
    list.append(
      h("div", {
        class: "pn-empty pn-esp-empty",
        text:
          o.items.length === 0
            ? t("All caught up. Nothing is waiting for you right now.")
            : t("No item in this category."),
      }),
    );
  } else {
    for (const item of visible) {
      const isSelected = selected?.id === item.id;
      const row = h(
        "button",
        {
          type: "button",
          class: isSelected ? "pn-esp-row on" : "pn-esp-row",
          "data-esp-id": item.id,
          "data-esp-kind": item.kind,
          "aria-current": isSelected ? "true" : undefined,
          onclick: () => o.onSelect(item.id),
        },
        h("div", { class: "pn-esp-row-title", text: rowTitle(item) }),
        h("div", {
          class: "pn-esp-row-meta",
          text: rowMeta(item, o.now, o.agentNameFor),
        }),
      );
      list.append(row);
    }
    wireMasterList({
      list,
      itemSelector: ".pn-esp-row",
    });
  }

  const leftPane = h(
    "div",
    { class: "pn-pane pn-esp-left" },
    h(
      "div",
      { class: "pn-esp-head" },
      h(
        "div",
        { class: "pn-esp-head-top" },
        h("h2", { class: "pn-esp-title", text: t("Waiting for you") }),
        h("span", { class: "pn-esp-total", text: String(counts.tudo) }),
      ),
      chips,
    ),
    scrollableRegion(list, t("Waiting for you")),
  );

  const rightContent = o.lastReceipt
    ? renderReceiptInspector(o.lastReceipt, o)
    : selected
      ? renderInspector(selected, o)
      : h("div", {
          class: "pn-empty pn-esp-empty-detail",
          text: t("All caught up. Nothing is waiting for you right now."),
        });

  const rightPane = h(
    "div",
    { class: "pn-pane pn-esp-right" },
    scrollableRegion(rightContent, t("Waiting for you")),
  );

  return h("div", { class: "pn-split pn-esp-split" }, leftPane, rightPane);
}
