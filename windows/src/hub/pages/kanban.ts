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

import { clear, h } from "../../views/dom";
import { onEvent } from "../../core/bridge";
import {
  COLUMN_ORDER,
  KanbanBridge,
  approveHint,
  brainNote,
  canApprove,
  checkedIds,
  columnTitle,
  expiresLabel,
  groupByColumn,
  groupTitle,
  isMailCard,
  lastLabel,
  mailNote,
  moveTargets,
  receiptLine,
  receivedLabel,
  shortTime,
  shownDraft,
  sourceFor,
  statusNote,
  summaryPieces,
  type CardSource,
  type CleanupGroup,
  type CleanupView,
  type KanbanBoard,
  type KanbanCard,
  type KanbanColumn,
  type MailAccounts,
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
  /** "Responder" num cartão de e-mail: abre o rascunho do MailCraft. */
  onReply: () => void;
  busy: () => boolean;
}

/** O cartão de e-mail: quem escreveu, o assunto, a linha de resumo da triagem e a hora. */
function mailCardView(card: KanbanCard, actions: CardActions): HTMLElement {
  const box = h("div", { class: "kb-card kb-mail-card", "data-status": card.status, "data-kind": card.kind },
    h("div", { class: "kb-head" }, h("b", { class: "kb-title", text: card.mail?.sender || card.title }), h("span", { class: "hub-tag", text: t("Mail") })),
  );
  if (card.mail?.subject) box.append(h("div", { class: "kb-mail-subject", text: card.mail.subject }));
  if (card.summary) box.append(h("div", { class: "hub-note kb-summary", text: card.summary }));
  const reply = button(t("Reply"), () => {
    if (actions.busy()) return;
    actions.onReply();
  }, "", true);
  reply.title = t("Opens the reply draft in your mail app. Nothing is sent from here.");
  box.append(
    h("div", { class: "kb-foot" }, h("span", { class: "hub-note", text: receivedLabel(card.lastTs) }), h("div", { class: "kb-actions" }, reply, moveMenu(card, actions.onMove))),
  );
  return box;
}

function cardView(card: KanbanCard, actions: CardActions): HTMLElement {
  if (isMailCard(card)) return mailCardView(card, actions);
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
  const mailBox = h("div", { class: "kb-mail" });
  const columns = h("div", { class: "kb-board" });
  page.append(note, message, mailBox, columns);

  let board: KanbanBoard | null = null;
  let accounts: MailAccounts | null = null;
  let cleanup: CleanupView | null = null;
  /** Os itens que o dono tirou de cada grupo antes do clique. */
  const unchecked = new Map<string, Set<string>>();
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
            onReply: () => void reply(card),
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
    await loadMail();
  }

  async function loadMail() {
    const [a, c] = await Promise.all([KanbanBridge.mailAccounts(), KanbanBridge.cleanup()]);
    accounts = a.ok ? (a.value ?? null) : null;
    cleanup = c.ok ? (c.value ?? null) : null;
    drawMail();
  }

  /** A conta pessoal, a limpeza proposta e o Desfazer do último lote. */
  function drawMail() {
    clear(mailBox);
    if (!accounts && !cleanup) return;
    const personal = accounts?.personal ?? null;
    const head = h("div", { class: "kb-mail-account" }, h("b", { text: t("Personal e-mail account") }));
    if (accounts && (accounts.accounts.length > 0 || personal)) {
      const select = h("select", { class: "kb-account", "aria-label": t("Personal e-mail account") }) as HTMLSelectElement;
      select.append(h("option", { value: "", text: t("No account chosen") }));
      for (const account of accounts.accounts) select.append(h("option", { value: account, text: account }));
      select.value = personal ?? "";
      select.addEventListener("change", () => void choosePersonal(select.value || null));
      head.append(select);
    }
    mailBox.append(head);
    if (accounts && accounts.accounts.length === 0 && !personal) {
      mailBox.append(h("div", { class: "hub-note", text: t("No e-mail account found. Open MailCraft and open the board again.") }));
    } else {
      mailBox.append(h("div", { class: "hub-note", text: t("Only the account you choose shows up here. With none chosen, no e-mail enters the board.") }));
    }
    const why = mailNote(cleanup, board?.mailPersonal ?? personal !== null);
    if (why) mailBox.append(h("div", { class: "hub-note kb-mail-note", text: why }));
    if (cleanup?.undo) {
      const { batch, count } = cleanup.undo;
      mailBox.append(
        h("div", { class: "kb-undo", role: "status" },
          h("span", { text: t("{count} messages archived", { count: String(count) }) }),
          button(t("Undo"), () => void undo(batch), "", true),
        ),
      );
    }
    const groups = cleanup?.state === "ok" ? cleanup.groups : [];
    if (groups.length > 0) {
      mailBox.append(
        h("b", { class: "kb-clean-head", text: t("Proposed cleanup") }),
        h("div", { class: "hub-note", text: t("Nothing leaves your inbox until you click. Uncheck what you want to keep; everything archived can be undone.") }),
      );
      for (const group of groups) mailBox.append(groupView(group));
    }
  }

  /** Um grupo: o título com a contagem, a lista com caixas e o botão "Arquivar N". */
  function groupView(group: CleanupGroup): HTMLElement {
    const off = unchecked.get(group.id) ?? new Set<string>();
    unchecked.set(group.id, off);
    const archive = button("", () => void archiveGroup(group), "primary", true);
    const sync = () => {
      const n = checkedIds(group.items, off).length;
      archive.textContent = t("Archive {count}", { count: String(n) });
      archive.disabled = n === 0;
      archive.setAttribute("aria-disabled", String(n === 0));
    };
    const list = h("div", { class: "kb-clean-rows" });
    for (const item of group.items) {
      const box = h("input", { type: "checkbox", "aria-label": item.subject || item.sender }) as HTMLInputElement;
      box.checked = !off.has(item.id);
      box.addEventListener("change", () => {
        if (box.checked) off.delete(item.id);
        else off.add(item.id);
        sync();
      });
      list.append(
        h("label", { class: "kb-clean-row" }, box,
          h("span", { class: "kb-clean-text" },
            h("b", { text: item.sender }),
            h("span", { text: item.subject }),
          ),
          h("span", { class: "hub-note", text: shortTime(item.date) }),
        ),
      );
    }
    sync();
    return h("div", { class: "kb-clean", "data-group": group.id },
      h("div", { class: "kb-head" }, h("b", { class: "kb-title", text: groupTitle(group.id, group.items.length) }), archive),
      h("details", { class: "kb-clean-list", open: true }, h("summary", { text: t("Show the list") }), list),
    );
  }

  async function choosePersonal(account: string | null) {
    if (busy) return;
    busy = true;
    message.textContent = "";
    const r = await KanbanBridge.setPersonal(account);
    busy = false;
    if (!r.ok) message.textContent = t("Could not save the account: {error}", { error: r.error });
    await load();
  }

  async function reply(card: KanbanCard) {
    if (busy) return;
    busy = true;
    message.textContent = "";
    const r = await KanbanBridge.reply(card);
    busy = false;
    message.textContent = r.ok ? t("Reply draft opened. Nothing was sent.") : t("Could not open the reply: {error}", { error: r.error });
  }

  async function archiveGroup(group: CleanupGroup) {
    if (busy) return;
    const off = unchecked.get(group.id) ?? new Set<string>();
    const ids = checkedIds(group.items, off);
    if (ids.length === 0) return;
    busy = true;
    message.textContent = t("Archiving…");
    const keep = group.items.filter((i) => off.has(i.id)).map((i) => i.id);
    const r = await KanbanBridge.archive(group, ids, keep);
    busy = false;
    if (!r.ok) {
      message.textContent = t("Could not archive: {error}", { error: r.error });
    } else if (r.value?.error) {
      message.textContent = t("{count} archived; stopped: {error}", { count: String(r.value.archived), error: r.value.error });
    } else {
      message.textContent = t("{count} messages archived", { count: String(r.value?.archived ?? 0) });
    }
    unchecked.delete(group.id);
    await load();
  }

  async function undo(batch: string) {
    if (busy) return;
    busy = true;
    message.textContent = "";
    const r = await KanbanBridge.undo(batch);
    busy = false;
    if (!r.ok) {
      message.textContent = t("Could not undo: {error}", { error: r.error });
    } else {
      const back = t("{count} messages back in the inbox", { count: String(r.value?.restored ?? 0) });
      message.textContent = r.value && r.value.failed > 0 ? `${back}. ${t("{count} could not be returned; try again.", { count: String(r.value.failed) })}` : back;
    }
    await load();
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
