// Aba Quadro da ilha grande: o mesmo quadro do Hub (conversas, e-mails, tarefas, promessas e sessões
// delegadas), em colunas, para ver tudo o que espera o dono sem abrir outra janela. Clicar num cartão
// de conversa, e-mail ou sessão leva à aba dele (onde estão a resposta, o Aprovar e o Abrir). "Mover
// para…" usa o mesmo token de uso único do Hub. Nada é enviado daqui. Todo texto de conversa e de
// e-mail entra como texto (textContent), nunca como HTML.

import { h, scrollableRegion } from "../views/dom";
import { alertBanner, resetBannerDedupe } from "../core/live-region";
import { Bridge } from "../core/bridge";
import {
  brainNote,
  columnTitle,
  groupByColumn,
  isMailCard,
  isOrbitCard,
  isSessionCard,
  shortTime,
  moveTargets,
  summaryLine,
  type KanbanBoard,
  type KanbanCard,
  type KanbanColumn,
} from "../core/kanban";
import { OPEN_COLUMNS, type PainelArea } from "../core/painel";
import { t } from "../i18n/i18n";

export interface QuadroOpts {
  board: KanbanBoard | null;
  /** "Mostrar concluídas": a coluna Feito entra no fim. */
  showDone: boolean;
  /** Uma ação em andamento: os "Mover para…" ficam parados. */
  busy: boolean;
  /** O motivo de um "Mover" que não saiu. */
  error: string;
  /** Cartão destacado ao abrir a aba a partir de "Abrir no quadro" em Meu dia. */
  highlightCardId?: string | null;
  open(card: KanbanCard, area: PainelArea): void;
  move(card: KanbanCard, to: KanbanColumn): void;
  toggleDone(): void;
}

/** A aba em que o cartão abre no painel; tarefa e promessa abrem em Meu dia. */
export function areaDoCartao(card: KanbanCard): PainelArea | null {
  if (isMailCard(card)) return card.mail ? "email" : null;
  if (isSessionCard(card)) return "agentes";
  if (card.kind === "conversa") return "whatsapp";
  if (card.kind === "tarefa" || card.kind === "promessa") return "dia";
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
    "aria-label": t("Move to…"),
  }) as HTMLSelectElement;
  select.append(h("option", { value: "", text: t("Move to…") }));
  for (const column of moveTargets(card))
    select.append(h("option", { value: column, text: columnTitle(column) }));
  select.disabled = busy;
  // O clique no menu não abre o cartão.
  select.addEventListener("click", (e) => e.stopPropagation());
  select.addEventListener("keydown", (e) => e.stopPropagation());
  select.addEventListener("change", () => {
    const to = select.value as KanbanColumn;
    select.value = "";
    if (to) onMove(to);
  });
  return select;
}

function cardView(card: KanbanCard, o: QuadroOpts): HTMLElement {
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
  const readOnly = isOrbitCard(card);
  const done =
    !readOnly && OPEN_COLUMNS.includes(card.column)
      ? h("button", {
          type: "button",
          class: "pn-q-done",
          text: t("Mark done"),
          disabled: o.busy,
          onclick: (e: Event) => {
            e.stopPropagation();
            o.move(card, "feito");
          },
          onkeydown: (e: Event) => e.stopPropagation(),
        })
      : null;
  const foot = readOnly
    ? null
    : h(
        "div",
        { class: "pn-q-foot" },
        done,
        moveMenu(card, o.busy, (to) => o.move(card, to)),
      );
  return h(
    "div",
    {
      class: highlighted ? "pn-q-card pn-q-card-highlight" : "pn-q-card",
      "data-card-id": card.id,
      "data-status": card.status,
    },
    main,
    foot,
  );
}

export function abaQuadro(o: QuadroOpts): HTMLElement {
  const groups = groupByColumn(o.board?.cards ?? []);
  const cols = colunasDoQuadro(o.showDone);
  const note = o.board ? brainNote(o.board) : null;
  const doneCount = groups.feito.length;
  if (!o.error) resetBannerDedupe("painel-quadro-err", "assertive");
  const bar = h(
    "div",
    { class: "pn-q-bar" },
    note ? h("span", { class: "pn-small", text: note }) : null,
    o.error
      ? alertBanner({
          tag: "span",
          class: "pn-small pn-q-error",
          text: o.error,
          dedupeKey: "painel-quadro-err",
        })
      : null,
    h(
      "div",
      { class: "pn-q-bar-actions" },
      h(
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
      ),
      h(
        "button",
        {
          type: "button",
          class: "pn-btn plain",
          onclick: () => void Bridge.openSettingsWindow("kanban"),
        },
        h("span", { text: t("Full board") }),
      ),
    ),
  );
  const columns = h("div", {
    class: "pn-q-cols",
    style: `--cols: ${cols.length}`,
  });
  let highlightedEl: HTMLElement | null = null;
  for (const column of cols) {
    const cards = groups[column];
    const list = scrollableRegion(
      h("div", { class: "pn-q-list" }),
      columnTitle(column),
    );
    if (cards.length === 0)
      list.append(h("div", { class: "pn-empty", text: t("Nothing here") }));
    for (const card of cards) {
      const el = cardView(card, o);
      if (o.highlightCardId && card.id === o.highlightCardId) {
        highlightedEl = el;
      }
      list.append(el);
    }
    columns.append(
      h(
        "section",
        {
          class: "pn-pane pn-q-col",
          "data-column": column,
          "aria-label": columnTitle(column),
        },
        h(
          "div",
          { class: "pn-q-col-head" },
          h("b", { text: columnTitle(column) }),
          h("span", { class: "pn-q-count", text: String(cards.length) }),
        ),
        list,
      ),
    );
  }
  if (highlightedEl) {
    const target = highlightedEl;
    queueMicrotask(() => target.scrollIntoView?.({ block: "nearest" }));
  }
  return h("div", { class: "pn-quadro" }, bar, columns);
}
