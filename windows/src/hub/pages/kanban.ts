// Página "Quadro de conversas" do Hub (J2.3): as conversas do WhatsApp pessoal que esperam o dono,
// cada uma com o resumo de uma linha e o rascunho de resposta, em cinco colunas. O estado do cartão
// é do Rust; a página só desenha e pede para mover (cartão, token de uso único, coluna de destino).
// Nesta parte nada é enviado: o rascunho tem "Copiar" e "Aprovar" fica desabilitado, com a dica à
// vista. Todo texto de conversa entra na tela como texto (textContent), nunca como HTML.

import { clear, h } from "../../views/dom";
import { onEvent } from "../../core/bridge";
import {
  COLUMN_ORDER,
  KanbanBridge,
  approveHint,
  brainNote,
  columnTitle,
  groupByColumn,
  lastLabel,
  moveTargets,
  shownDraft,
  statusNote,
  summaryLine,
  type KanbanBoard,
  type KanbanCard,
  type KanbanColumn,
} from "../../core/kanban";
import { t } from "../../i18n/i18n";
import type { HubContext } from "../shell";
import { button } from "../ui";

function moveMenu(card: KanbanCard, onMove: (to: KanbanColumn) => void): HTMLElement {
  const select = h("select", { class: "kb-move", "aria-label": t("Move to…") }) as HTMLSelectElement;
  select.append(h("option", { value: "", text: t("Move to…") }));
  for (const column of moveTargets(card)) select.append(h("option", { value: column, text: columnTitle(column) }));
  select.addEventListener("change", () => {
    const to = select.value as KanbanColumn;
    select.value = "";
    if (to) onMove(to);
  });
  return select;
}

function cardView(card: KanbanCard, onMove: (to: KanbanColumn) => void, onCopied: (message: string) => void): HTMLElement {
  const head = h("div", { class: "kb-head" }, h("b", { class: "kb-title", text: card.title }));
  if (card.group) head.append(h("span", { class: "hub-tag", text: t("Group chat") }));
  const box = h("div", { class: "kb-card", "data-status": card.status, "data-kind": card.kind }, head);
  box.append(h("div", { class: card.summary ? "kb-summary" : "hub-note kb-summary", text: summaryLine(card) }));
  const draft = shownDraft(card);
  if (draft) {
    const copy = button(t("Copy draft"), () => {
      void navigator.clipboard?.writeText(draft).then(() => onCopied(t("Draft copied")));
    }, "", true);
    const approve = button(t("Approve"), () => undefined, "primary", true);
    approve.disabled = true;
    approve.setAttribute("aria-disabled", "true");
    approve.title = approveHint();
    box.append(
      h("div", { class: "hub-note", text: t("Draft reply") }),
      h("div", { class: "kb-draft", text: draft }),
      h("div", { class: "kb-actions" }, copy, approve, h("span", { class: "hub-note", text: approveHint() })),
    );
  } else {
    const note = statusNote(card);
    if (note && card.summary) box.append(h("div", { class: "hub-note", text: note }));
  }
  box.append(h("div", { class: "kb-foot" }, h("span", { class: "hub-note", text: lastLabel(card.lastTs) }), moveMenu(card, onMove)));
  return box;
}

export async function kanbanPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "kanban",
      t("Conversation board"),
      t("Conversations waiting on you, with a one-line summary and a draft reply. Nothing is sent from here."),
      [],
      true,
    ),
  );
  const note = h("div", { class: "hub-note kb-note", role: "status" });
  const message = h("div", { class: "hub-note ac-error", role: "alert" });
  const columns = h("div", { class: "kb-board" });
  page.append(note, message, columns);

  let board: KanbanBoard | null = null;
  let busy = false;

  function draw() {
    clear(columns);
    note.textContent = board ? (brainNote(board) ?? "") : "";
    const groups = groupByColumn(board?.cards ?? []);
    for (const column of COLUMN_ORDER) {
      const cards = groups[column];
      const body = h("div", { class: "kb-cards" });
      if (cards.length === 0) body.append(h("div", { class: "hub-note kb-empty", text: t("Nothing here") }));
      for (const card of cards) body.append(cardView(card, (to) => void move(card, to), (text) => (message.textContent = text)));
      columns.append(
        h("section", { class: "kb-column", "data-column": column, "aria-label": columnTitle(column) },
          h("div", { class: "kb-column-head" }, h("b", { text: columnTitle(column) }), h("span", { class: "hub-tag", text: String(cards.length) })),
          body,
        ),
      );
    }
  }

  async function load() {
    const r = await KanbanBridge.board();
    if (r.ok) board = r.value;
    else message.textContent = r.error;
    draw();
  }

  async function move(card: KanbanCard, to: KanbanColumn) {
    if (busy) return;
    busy = true;
    message.textContent = "";
    const r = await KanbanBridge.move(card, to);
    busy = false;
    if (r.ok) {
      board = r.value;
      draw();
    } else {
      message.textContent = t("Could not move the card: {error}", { error: r.error });
      await load();
    }
  }

  // O Rust avisa o Hub a cada ciclo de leitura e a cada resumo novo; o quadro se refaz sozinho.
  let left = false;
  const unlisten = await onEvent<unknown>("whatsapp-pessoal", () => {
    if (!busy && !left) void load();
  });
  ctx.onLeave = () => {
    left = true;
    unlisten();
  };

  draw();
  await load();
}
