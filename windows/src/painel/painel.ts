// O painel grande (painel.html): três áreas (WhatsApp, E-mail, Agentes) numa janela de ~70 % da
// área de trabalho. Cada área é uma lista à esquerda e o detalhe à direita, no estilo do quadro e
// dos avisos do Hub. Só mostra e chama as ações que já existem: "Aprovar" do WhatsApp (cria o
// rascunho e abre o Approval Gate; nada é enviado daqui), "Responder" e "Abrir" do e-mail e
// "Abrir" do agente. Aprovar a permissão de um agente continua sendo o clique no cartão da ilha.
//
// Desempenho: fechado ou escondido, a página não tem timer nenhum nem guarda texto. Ao ficar
// visível ela lê tudo uma vez e liga UM timer de 20 s (WhatsApp e e-mail não têm evento); ao
// esconder, desliga e esquece o conteúdo. Os agentes chegam por evento. Todo texto de conversa e
// de e-mail entra na tela como texto (textContent), nunca como HTML.

import { clear, h } from "../views/dom";
import { onEvent } from "../core/bridge";
import {
  approveHint,
  canApprove,
  columnTitle,
  expiresLabel,
  lastLabel,
  receiptLine,
  receivedLabel,
  shownDraft,
  sourceFor,
  statusNote,
  summaryPieces,
  type KanbanBoard,
  type KanbanCard,
} from "../core/kanban";
import {
  AREAS,
  PainelBridge,
  agentsNote,
  mailAreaNote,
  mailCards,
  messageTime,
  sortRows,
  stateLabel,
  whatsappCards,
  whatsappNote,
  type AgentRow,
  type MailBody,
  type MailState,
  type PainelArea,
  type PanelMessages,
} from "../core/painel";
import { t } from "../i18n/i18n";
import { button } from "../hub/ui";

/** O intervalo de leitura do WhatsApp e do e-mail enquanto o painel está à mostra (ms). */
export const REFRESH_MS = 20_000;

const AREA_NAMES: Record<PainelArea, () => string> = {
  whatsapp: () => "WhatsApp",
  email: () => t("E-mail"),
  agentes: () => t("Agents"),
};

export interface PainelHandle {
  /** O painel ficou à mostra ou foi escondido (o Rust avisa). */
  setShown(shown: boolean): void;
  /** Agentes que chegaram por evento. */
  setAgents(rows: AgentRow[]): void;
  area(): PainelArea;
  select(area: PainelArea): void;
  /** Quantos timers estão ligados agora (um só, enquanto visível). */
  timers(): number;
}

export function mountPainel(root: HTMLElement): PainelHandle {
  let area: PainelArea = "whatsapp";
  let shown = false;
  let timer: number | null = null;

  let board: KanbanBoard | null = null;
  let mailState: MailState | null = null;
  let agents: AgentRow[] = [];
  let loadedOnce = false;

  let waSelected: string | null = null;
  let waMessages: PanelMessages | null = null;
  let waCite: number | null = null;
  let waDraft = "";
  let mailSelected: string | null = null;
  let mailBody: MailBody | null = null;
  let mailError: string | null = null;
  let agentSelected: string | null = null;
  let message = "";
  let busy = false;

  const tabs = h("div", { class: "pn-tabs", role: "tablist" });
  const note = h("div", { class: "hub-note ac-error pn-message", role: "alert" });
  const body = h("div", { class: "pn-body" });
  const bar = h("div", { class: "pn-bar" },
    h("div", { class: "pn-title", text: t("Big panel") }),
    tabs,
    h("div", { class: "pn-bar-actions" },
      button(t("Refresh"), () => void refresh(), "", true),
      button(t("Close"), () => void PainelBridge.close(), "", true),
    ),
  );
  root.append(bar, note, body);

  // ── Leitura ──

  async function refresh() {
    if (!shown) return;
    const [b, ms, ag] = await Promise.all([PainelBridge.board(), PainelBridge.mailState(), PainelBridge.agents()]);
    if (!shown) return;
    if (b.ok) board = b.value;
    mailState = ms.ok ? ms.value : null;
    if (ag.ok) agents = ag.value;
    loadedOnce = true;
    keepSelection();
    // Quem está digitando o rascunho não perde o cursor com a leitura de fundo.
    if (!typing()) draw();
    await Promise.all([loadMessages(), loadMailBody()]);
  }

  /** O que estava escolhido continua escolhido se ainda existe; senão vai para o primeiro. */
  function keepSelection() {
    const wa = whatsappCards(board);
    if (!wa.some((c) => c.id === waSelected)) {
      waSelected = wa[0]?.id ?? null;
      waMessages = null;
      waCite = null;
      waDraft = "";
    }
    const mail = mailCards(board);
    if (!mail.some((c) => c.id === mailSelected)) {
      mailSelected = mail[0]?.id ?? null;
      mailBody = null;
      mailError = null;
    }
    if (!agents.some((r) => r.id === agentSelected)) agentSelected = sortRows(agents)[0]?.id ?? null;
  }

  function typing(): boolean {
    const active = document.activeElement as HTMLElement | null;
    return !!active && active.tagName === "TEXTAREA" && body.contains(active);
  }

  async function loadMessages() {
    const card = whatsappCards(board).find((c) => c.id === waSelected);
    if (!card) return;
    const r = await PainelBridge.messages(card);
    if (!shown || waSelected !== card.id) return;
    waMessages = r.ok ? r.value : null;
    if (!r.ok) message = r.error;
    if (!typing()) draw();
  }

  async function loadMailBody() {
    const card = mailCards(board).find((c) => c.id === mailSelected);
    if (!card || mailBody) return;
    const r = await PainelBridge.mailDetail(card);
    if (!shown || mailSelected !== card.id) return;
    if (r.ok) {
      mailBody = r.value;
      mailError = null;
    } else {
      mailBody = null;
      mailError = r.error;
    }
    draw();
  }

  function startTimer() {
    if (timer === null) timer = window.setInterval(() => void refresh(), REFRESH_MS);
  }

  function stopTimer() {
    if (timer !== null) window.clearInterval(timer);
    timer = null;
  }

  // ── Desenho ──

  function drawTabs() {
    clear(tabs);
    for (const a of AREAS) {
      const count = a === "whatsapp" ? whatsappCards(board).length : a === "email" ? mailCards(board).length : agents.length;
      const tab = h("button", {
        type: "button",
        role: "tab",
        class: a === area ? "pn-tab on" : "pn-tab",
        "aria-selected": a === area ? "true" : "false",
        text: count > 0 ? `${AREA_NAMES[a]()} · ${count}` : AREA_NAMES[a](),
        onclick: () => select(a),
      });
      tabs.append(tab);
    }
  }

  function empty(text: string): HTMLElement {
    return h("div", { class: "hub-note pn-empty", text });
  }

  function listRow(selected: boolean, onclick: () => void, ...children: (HTMLElement | null)[]): HTMLElement {
    const row = h("button", { type: "button", class: selected ? "pn-row on" : "pn-row", onclick });
    for (const c of children) if (c) row.append(c);
    return row;
  }

  function split(list: HTMLElement[], detail: HTMLElement | null, emptyText: string): HTMLElement {
    return h("div", { class: "pn-split" },
      h("div", { class: "pn-list" }, ...list),
      h("div", { class: "pn-detail" }, detail ?? empty(emptyText)),
    );
  }

  // WhatsApp

  function summaryView(card: KanbanCard): HTMLElement {
    const box = h("div", { class: card.summary ? "kb-summary" : "hub-note kb-summary" });
    const open = h("div", { class: "kb-source-slot" });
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
        box.append(h("button", {
          type: "button",
          class: "kb-cite",
          "aria-label": t("Open the cited message {number}", { number: String(part.number) }),
          text: `[${part.number}]`,
          onclick: () => {
            waCite = waCite === part.number ? null : part.number;
            draw();
          },
        }));
        if (waCite === part.number) {
          clear(open);
          open.append(h("div", { class: "kb-source", role: "note" },
            h("div", { class: "hub-note", text: `${t("Cited message")} [${part.number}] · ${source.fromMe ? t("You") : source.from} · ${messageTime(source.ts)}` }),
            h("div", { class: "kb-source-text", text: source.text }),
          ));
        }
      }
    }
    return h("div", { class: "kb-summary-wrap" }, box, open);
  }

  function messagesView(): HTMLElement {
    const list = h("div", { class: "pn-messages", "aria-live": "polite" });
    if (!waMessages) {
      list.append(empty(t("Loading…")));
      return list;
    }
    if (waMessages.more) list.append(h("div", { class: "hub-note pn-more", text: waMessages.more }));
    for (const m of waMessages.messages) {
      list.append(h("div", { class: m.fromMe ? "pn-msg me" : "pn-msg" },
        h("div", { class: "pn-msg-head hub-note", text: `${m.fromMe ? t("You") : m.from || "?"} · ${messageTime(m.ts)}` }),
        h("div", { class: "pn-msg-text", text: m.text }),
      ));
    }
    return list;
  }

  function draftView(card: KanbanCard): HTMLElement | null {
    const draft = shownDraft(card);
    if (draft === null) {
      const why = statusNote(card);
      return why ? h("div", { class: "hub-note", text: why }) : null;
    }
    if (!waDraft) waDraft = draft;
    const field = h("textarea", { class: "hub-input kb-draft-edit", rows: 4, "aria-label": t("Draft") }) as HTMLTextAreaElement;
    field.value = waDraft;
    const approve = button(t("Approve"), () => void approveCard(card, waDraft), "primary", true);
    const sync = () => {
      waDraft = field.value;
      approve.disabled = !canApprove(card, waDraft) || busy;
    };
    field.addEventListener("input", sync);
    approve.disabled = !canApprove(card, waDraft) || busy;
    return h("div", { class: "pn-draft" },
      h("div", { class: "hub-label", text: t("Draft") }),
      field,
      h("div", { class: "kb-actions" },
        approve,
        card.draftExpiresAt ? h("span", { class: "hub-note", text: expiresLabel(card.draftExpiresAt) }) : null,
      ),
      h("div", { class: "hub-note", text: approveHint() }),
    );
  }

  function drawWhatsapp(): HTMLElement {
    const cards = whatsappCards(board);
    const note = whatsappNote(board);
    if (!loadedOnce) return empty(t("Loading…"));
    if (!board?.available || cards.length === 0) return empty(note ?? "");
    const rows = cards.map((c) =>
      listRow(c.id === waSelected, () => {
        waSelected = c.id;
        waMessages = null;
        waCite = null;
        waDraft = "";
        draw();
        void loadMessages();
      },
      h("div", { class: "pn-row-title", text: c.title }),
      h("div", { class: "pn-row-sub hub-note", text: c.summary ? c.summary : lastLabel(c.lastTs) }),
      h("div", { class: "pn-row-meta hub-note", text: columnTitle(c.column) }),
      ));
    const card = cards.find((c) => c.id === waSelected) ?? null;
    let detail: HTMLElement | null = null;
    if (card) {
      detail = h("div", { class: "pn-card" },
        h("div", { class: "pn-card-head" }, h("div", { class: "pn-card-title", text: card.title }), h("div", { class: "hub-note", text: lastLabel(card.lastTs) })),
        summaryView(card),
        messagesView(),
        card.receipt ? h("div", { class: "hub-note kb-receipt", text: receiptLine(card.receipt) }) : null,
        draftView(card),
      );
    }
    return split(rows, detail, t("Choose a conversation."));
  }

  // E-mail

  function drawMail(): HTMLElement {
    const cards = mailCards(board);
    if (!loadedOnce) return empty(t("Loading…"));
    const why = mailAreaNote(mailState, board);
    if (why !== null || cards.length === 0) return empty(why ?? t("No e-mail is waiting for you."));
    const rows = cards.map((c) =>
      listRow(c.id === mailSelected, () => {
        mailSelected = c.id;
        mailBody = null;
        mailError = null;
        draw();
        void loadMailBody();
      },
      h("div", { class: "pn-row-title", text: c.mail?.subject || c.title }),
      h("div", { class: "pn-row-sub hub-note", text: c.mail?.sender ?? c.title }),
      h("div", { class: "pn-row-meta hub-note", text: receivedLabel(c.lastTs) }),
      ));
    const card = cards.find((c) => c.id === mailSelected) ?? null;
    let detail: HTMLElement | null = null;
    if (card) {
      detail = h("div", { class: "pn-card" },
        h("div", { class: "pn-card-head" },
          h("div", { class: "pn-card-title", text: card.mail?.subject || card.title }),
          h("div", { class: "hub-note", text: `${card.mail?.sender ?? card.title} · ${receivedLabel(card.lastTs)}` }),
        ),
        card.summary ? h("div", { class: "kb-summary", text: card.summary }) : null,
        mailError ? h("div", { class: "hub-note ac-error", role: "alert", text: mailError }) : null,
        mailBody
          ? h("div", { class: "pn-mail-body", text: mailBody.text })
          : mailError ? null : empty(t("Loading…")),
        mailBody && mailBody.attachments.length > 0
          ? h("div", { class: "hub-note", text: `${t("Attachments")}: ${mailBody.attachments.join(", ")}` })
          : null,
        h("div", { class: "kb-actions" },
          button(t("Reply"), () => void mailAction(card, "reply"), "primary", true),
          button(t("Open"), () => void mailAction(card, "open"), "", true),
        ),
      );
    }
    return split(rows, detail, t("Choose an e-mail."));
  }

  // Agentes

  function drawAgents(): HTMLElement {
    const rows = sortRows(agents);
    const why = agentsNote(rows);
    if (why) return empty(why);
    const list = rows.map((r) =>
      listRow(r.id === agentSelected, () => {
        agentSelected = r.id;
        draw();
      },
      h("div", { class: "pn-row-title" },
        h("span", { class: "pn-dot", style: `background:${r.color}` }),
        r.name,
      ),
      h("div", { class: "pn-row-sub hub-note", text: r.waiting ? stateLabel(r.waiting) : r.doing || stateLabel(r.state) }),
      r.folder ? h("div", { class: "pn-row-meta hub-note", text: r.folder }) : null,
      ));
    const row = rows.find((r) => r.id === agentSelected) ?? null;
    let detail: HTMLElement | null = null;
    if (row) {
      const actions = h("div", { class: "kb-actions" });
      if (row.waiting) actions.append(button(t("Show the card"), () => void showCard(row), "primary", true));
      if (row.canOpen) actions.append(button(t("Open"), () => void openAgent(row), "", true));
      detail = h("div", { class: "pn-card" },
        h("div", { class: "pn-card-head" },
          h("div", { class: "pn-card-title" }, h("span", { class: "pn-dot", style: `background:${row.color}` }), row.name),
          h("div", { class: "hub-note", text: [stateLabel(row.state), row.folder].filter(Boolean).join(" · ") }),
        ),
        row.waiting
          ? h("div", { class: "pn-waiting", role: "status", text: row.waitingTool ? t("Waiting for you: {tool}. Approve on the island card.", { tool: row.waitingTool }) : t("Waiting for your answer. Reply on the island card.") })
          : null,
        row.doing ? h("div", { class: "pn-now" }, h("div", { class: "hub-label", text: t("Doing now") }), h("div", { class: "pn-now-text", text: row.doing })) : null,
        row.finalLine ? h("div", { class: "pn-now" }, h("div", { class: "hub-label", text: t("Last message") }), h("div", { class: "pn-now-text", text: row.finalLine })) : null,
        actions,
      );
    }
    return split(list, detail, t("Choose a session."));
  }

  function draw() {
    drawTabs();
    note.textContent = message;
    clear(body);
    body.append(area === "whatsapp" ? drawWhatsapp() : area === "email" ? drawMail() : drawAgents());
  }

  // ── Ações ──

  function select(next: PainelArea) {
    area = next;
    message = "";
    draw();
    if (next === "email") void loadMailBody();
    if (next === "whatsapp") void loadMessages();
  }

  async function approveCard(card: KanbanCard, text: string) {
    if (busy) return;
    busy = true;
    message = t("Approving…");
    draw();
    const r = await PainelBridge.approve(card, text);
    busy = false;
    if (r.ok) {
      board = r.value;
      message = t("Approval Gate opened. Approve the sending there.");
      waDraft = "";
      keepSelection();
      draw();
    } else {
      message = t("Could not approve: {error}", { error: r.error });
      draw();
      await refresh();
    }
  }

  async function mailAction(card: KanbanCard, what: "reply" | "open") {
    const r = what === "reply" ? await PainelBridge.mailReply(card) : await PainelBridge.mailOpen(card);
    message = r.ok ? "" : r.error;
    draw();
  }

  async function openAgent(row: AgentRow) {
    const r = await PainelBridge.openAgent(row);
    message = r.ok && r.value ? "" : r.ok ? t("Could not find the window of this session.") : r.error;
    draw();
  }

  async function showCard(row: AgentRow) {
    const r = await PainelBridge.showCard(row);
    message = r.ok ? "" : r.error;
    draw();
  }

  // ── Visível ou escondido ──

  function setShown(next: boolean) {
    if (shown === next) return;
    shown = next;
    if (next) {
      startTimer();
      void refresh();
      return;
    }
    // Escondido: nenhum timer e nenhum texto de conversa ou e-mail guardado na página.
    stopTimer();
    board = null;
    mailState = null;
    agents = [];
    loadedOnce = false;
    waMessages = null;
    waDraft = "";
    waCite = null;
    mailBody = null;
    mailError = null;
    message = "";
    clear(body);
    draw();
  }

  draw();
  return {
    setShown,
    setAgents(rows) {
      if (!shown) return;
      agents = rows;
      keepSelection();
      if (area === "agentes" || loadedOnce) draw();
    },
    area: () => area,
    select,
    timers: () => (timer === null ? 0 : 1),
  };
}

/** Liga o painel ao Rust: visível/escondido, agentes e Esc. */
export async function bootPainel(root: HTMLElement): Promise<PainelHandle> {
  const panel = mountPainel(root);
  await onEvent<boolean>("painel-visible", (on) => panel.setShown(on));
  await onEvent<AgentRow[]>("painel-agentes", (rows) => panel.setAgents(rows));
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") void PainelBridge.close();
  });
  const first = await PainelBridge.shown();
  if (first.ok && first.value) panel.setShown(true);
  return panel;
}
