// Página "Quadro de conversas" do Hub (J2.3): as conversas do WhatsApp pessoal que esperam o dono,
// cada uma com o resumo de uma linha e o rascunho de resposta, em cinco colunas. O estado do cartão
// é do Rust; a página só desenha e pede para mover ou aprovar (cartão, token de uso único).
// "Aprovar" (J2.4) não envia: o Rust cria o rascunho na ponte e abre o Approval Gate, onde o dono
// aprova o envio. O rascunho do Lumen pode ser editado no cartão antes. As citações do resumo
// (J2.7) são `[1]` clicáveis que abrem a mensagem de origem, ou "não verificada". Todo texto de
// conversa entra na tela como texto (textContent), nunca como HTML.

import { clear, h } from "../../views/dom";
import { onEvent } from "../../core/bridge";
import {
  COLUMN_ORDER,
  KanbanBridge,
  approveHint,
  brainNote,
  canApprove,
  columnTitle,
  expiresLabel,
  groupByColumn,
  lastLabel,
  moveTargets,
  receiptLine,
  shownDraft,
  sourceFor,
  statusNote,
  summaryPieces,
  type CardSource,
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

/** A mensagem de origem de uma citação: quem escreveu, a hora e o texto, só como texto. */
function sourceBox(source: CardSource): HTMLElement {
  const when = new Date(source.ts).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  return h("div", { class: "kb-source", role: "note" },
    h("div", { class: "hub-note", text: `${t("Cited message")} [${source.number}] · ${source.fromMe ? t("You") : source.from} · ${when}` }),
    h("div", { class: "kb-source-text", text: source.text }),
  );
}

/** O resumo: texto, citações conferidas como `[1]` (abrem a mensagem) e as não verificadas marcadas. */
function summaryView(card: KanbanCard): HTMLElement {
  const box = h("div", { class: card.summary ? "kb-summary" : "hub-note kb-summary" });
  const open = h("div", { class: "kb-source-slot" });
  let shown = 0;
  for (const part of summaryPieces(card)) {
    if (part.kind === "text") {
      box.append(part.text);
    } else if (part.kind === "unverified") {
      box.append(h("span", { class: "hub-tag kb-unverified", text: t("not verified") }));
    } else {
      const source = sourceFor(card, part.number);
      if (!source) {
        box.append(h("span", { class: "kb-cite gone", "aria-disabled": "true", text: `[${part.number}]` }));
        continue;
      }
      const cite = h("button", {
        type: "button",
        class: "kb-cite",
        "aria-label": t("Open the cited message {number}", { number: String(part.number) }),
        text: `[${part.number}]`,
      }) as HTMLButtonElement;
      cite.addEventListener("click", () => {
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
  busy: () => boolean;
}

function cardView(card: KanbanCard, actions: CardActions): HTMLElement {
  const head = h("div", { class: "kb-head" }, h("b", { class: "kb-title", text: card.title }));
  if (card.group) head.append(h("span", { class: "hub-tag", text: t("Group chat") }));
  const box = h("div", { class: "kb-card", "data-status": card.status, "data-kind": card.kind }, head);
  box.append(summaryView(card));
  const draft = shownDraft(card);
  if (draft) {
    const field = h("textarea", { class: "kb-draft kb-draft-edit", rows: "4", "aria-label": t("Edit the draft before approving") }) as HTMLTextAreaElement;
    field.value = draft;
    const copy = button(t("Copy draft"), () => {
      void navigator.clipboard?.writeText(field.value).then(() => actions.onCopied(t("Draft copied")));
    }, "", true);
    const approve = button(t("Approve"), () => {
      if (actions.busy() || approve.disabled || !canApprove(card, field.value)) return;
      approve.disabled = true;
      actions.onApprove(field.value);
    }, "primary", true);
    approve.title = approveHint();
    const sync = () => {
      approve.disabled = !canApprove(card, field.value);
      approve.setAttribute("aria-disabled", String(approve.disabled));
    };
    field.addEventListener("input", sync);
    sync();
    box.append(
      h("div", { class: "hub-note", text: t("Draft reply") }),
      field,
      h("div", { class: "kb-actions" }, copy, approve),
      h("div", { class: "hub-note", text: approveHint() }),
    );
    if (card.draftExpiresAt) box.append(h("div", { class: "hub-note", text: expiresLabel(card.draftExpiresAt) }));
  } else if (card.receipt) {
    box.append(h("div", { class: "hub-note kb-receipt", text: receiptLine(card.receipt) }));
  } else {
    const note = statusNote(card);
    if (note && card.summary) box.append(h("div", { class: "hub-note", text: note }));
  }
  box.append(h("div", { class: "kb-foot" }, h("span", { class: "hub-note", text: lastLabel(card.lastTs) }), moveMenu(card, actions.onMove)));
  return box;
}

export async function kanbanPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "kanban",
      t("Conversation board"),
      t("Conversations waiting on you, with a one-line summary and a draft reply. Nothing leaves without your approval in the Approval Gate."),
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
      for (const card of cards) {
        body.append(
          cardView(card, {
            onMove: (to) => void move(card, to),
            onCopied: (text) => (message.textContent = text),
            onApprove: (text) => void approve(card, text),
            busy: () => busy,
          }),
        );
      }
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

  async function approve(card: KanbanCard, text: string) {
    if (busy) return;
    busy = true;
    message.textContent = t("Approving…");
    const r = await KanbanBridge.approve(card, text);
    busy = false;
    if (r.ok) {
      board = r.value;
      message.textContent = t("Approval Gate opened. Approve the sending there.");
      draw();
    } else {
      message.textContent = t("Could not approve: {error}", { error: r.error });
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
