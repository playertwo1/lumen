// O painel grande, desenhado DENTRO da ilha: quando o dono clica no personagem, a própria ilha cresce
// (até 70 % da largura e 63 % da altura do monitor, presa ao topo) e esta tela ocupa o corpo dela.
// Três abas (Conversas, E-mails, Agentes), cada uma com a lista à esquerda e o detalhe à direita, no
// estilo dos cartões e das pílulas da ilha. O personagem fica no canto de cima, à esquerda (quem o
// desenha é a ilha); Esc ou o clique nele encolhem tudo de volta.
//
// Só mostra e chama o que já existe: "Aprovar" da conversa (cria o rascunho e abre o Approval Gate,
// nada é enviado daqui), "Responder em rascunho", "Abrir", "Excluir" (vai para Excluídos, dá para
// desfazer), "Resumir caixa" e "Fazer triagem" do e-mail. A permissão de um agente só é dada pelo
// clique em "Aprovar", pelo mesmo caminho do cartão da ilha (`decide`), e nunca pelo painel sozinho.
//
// Desempenho: com o painel fechado, ou a ilha escondida, esta página não tem timer nem guarda texto.
// Ao abrir, lê tudo uma vez e liga UM timer de 20 s (WhatsApp e e-mail não têm evento); ao fechar,
// desliga e esquece o conteúdo. As sessões dos agentes vêm do estado da ilha, sem timer. Todo texto
// de conversa e de e-mail entra na tela como texto (textContent), nunca como HTML.

import { clear, h, svg } from "../views/dom";
import { buildPill } from "../views/pills";
import { pruneMiniBots } from "../mochi/minibots";
import { renderMarkdown } from "../views/markdown";
import { ICONS } from "../views/icons";
import { Bridge } from "../core/bridge";
import { State, type AgentTask, type ApprovalInfo } from "../core/state";
import { MAIL_ID, MailBridge, messageId, type ClassifiedMail, type ClassifyResult, type InboxSummaryResult, type MailCardData, type MailMessage } from "../core/mail";
import { WHATSAPP_ID, WhatsApp, canSend, lastMessages, preview, previewParts, sendErrorLabel, type WaConversation } from "../core/whatsapp";
import {
  approveHint,
  canApprove,
  expiresLabel,
  lastLabel,
  receiptLine,
  shownDraft,
  statusNote,
  type KanbanBoard,
  type KanbanCard,
} from "../core/kanban";
import {
  AREAS,
  PainelBridge,
  agentRows,
  agentsNote,
  initials,
  liveChats,
  LIVE_PREFIX,
  mailAreaNote,
  mailCards,
  mailDate,
  messageTime,
  senderName,
  sessionStatus,
  sortRows,
  stateLabel,
  statusLabel,
  summarySections,
  triageRows,
  triageTag,
  unreadMails,
  whatsappCards,
  whatsappLinkWarning,
  whatsappNote,
  TRIAGE_FILTERS,
  type AgentRow,
  type MailBody,
  type MailState,
  type PainelArea,
  type PanelMessages,
  type TriageFilter,
  type TriageTag,
} from "../core/painel";
import { AjudantesBridge, alvoDaProposta, podeAbrirPrRascunho, podePublicar, situacaoDaProposta, tipoDaProposta, type Proposta } from "../core/ajudantes";
import { t, tl } from "../i18n/i18n";

/** O intervalo de leitura do WhatsApp e do e-mail enquanto o painel está à mostra (ms). */
export const REFRESH_MS = 20_000;
/** Cliques nos botões de um cartão de permissão recém-aberto são ignorados por este tempo (o mesmo do cartão da ilha). */
export const CLICK_GUARD_MS = 600;
/** Quantas mensagens a triagem e o resumo leem. */
const INBOX_LIMIT = 50;

const AREA_NAMES: Record<PainelArea, () => string> = {
  whatsapp: () => t("Conversations"),
  email: () => t("E-mails"),
  agentes: () => t("Agents"),
};

// Ícones de traço do painel (24×24), no mesmo desenho dos da ilha.
const PATHS = {
  list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  funnel: "M3 5h18l-7 8v6l-4-2v-4L3 5z",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  flag: "M5 21V4M5 5h12l-2 4 2 4H5",
  bell: "M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15L6 16zM10 20a2 2 0 0 0 4 0",
  sparkle: "M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2 2-6z",
  bolt: "M13 2 4 14h7l-1 8 9-12h-7l1-8z",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 20 20",
};

/** O que o painel pede à ilha. */
export interface PainelActions {
  /** Esc: o painel encolhe de volta ao tamanho de antes. */
  closePainel(): void;
  /** A permissão em espera: o mesmo caminho do cartão da ilha. */
  decide(d: "allow" | "deny"): void;
  /** Traz o cartão que espera o dono (a pergunta, a fila); quem responde é o clique nele. */
  showCardFor(pillId: string): void;
}

export interface PainelHandle {
  el: HTMLElement;
  sync(): void;
  /** O painel ficou à mostra ou foi escondido. */
  setShown(shown: boolean): void;
  area(): PainelArea;
  select(area: PainelArea): void;
  /** Quantos timers estão ligados agora (um só, enquanto visível). */
  timers(): number;
  /** O teclado vai para a aba atual (a ilha chama ao abrir, depois de pegar o foco da janela). */
  focus(): void;
}

export function buildPainel(actions: PainelActions): PainelHandle {
  let area: PainelArea = "whatsapp";
  let shown = false;
  let timer: number | null = null;

  let board: KanbanBoard | null = null;
  let mailState: MailState | null = null;
  let loadedOnce = false;

  let waSelected: string | null = null;
  let waMessages: PanelMessages | null = null;
  let waDraft = "";
  /** O texto da resposta que o dono escreve a uma conversa da ligação (nada vai sem o clique em Enviar). */
  let waReply = "";
  /** A conversa da ligação aberta no painel (marcada como lida, como no cartão da ilha). */
  let waOpened: string | null = null;
  let mailSelected: string | null = null;
  let mailBody: MailBody | null = null;
  let mailError: string | null = null;
  /** O e-mail cujo corpo falhou ao carregar: não se tenta de novo a cada leitura de fundo. */
  let mailFailed: string | null = null;
  /** Os e-mails da caixa que o dono excluiu daqui: saem da lista até a próxima leitura da ilha. */
  const deletedLive = new Set<string>();
  /** O que o painel de e-mail mostra à direita: a mensagem, o resumo da caixa ou a triagem. */
  let mailMode: "message" | "summary" | "triage" = "message";
  let summary: InboxSummaryResult | null = null;
  let triage: ClassifyResult | null = null;
  let triageFilter: TriageFilter = "todas";
  let mailBusy: "summary" | "triage" | null = null;
  let agentSelected: string | null = null;
  /** As propostas dos ajudantes de repositório (J12.3, J12.4): só texto para o dono ler; nada é publicado daqui. */
  let proposals: Proposta[] = [];
  /** O motivo de uma publicação que não saiu, no cartão em que o dono clicou. */
  let proposalError: { id: string; text: string } | null = null;
  let flashText = "";
  let flashUndo: (() => void) | null = null;
  let busy = false;
  /** O pedido de permissão que está à mostra e desde quando (o guarda de cliques). */
  let shownFor: string | null = null;
  let shownAt = 0;
  let agentsKey = "";
  let pillsKey = "";
  /** O que a aba Conversas mostra da ligação do WhatsApp, e se há uma mudança esperando o campo de resposta largar o foco. */
  let waKey = "";
  let waDirty = false;
  /** O envio de uma resposta da ligação em andamento (o segundo clique rápido não envia de novo). */
  let sendingLive = false;
  let liveSendBtn: HTMLButtonElement | null = null;
  /** A leitura de fundo mais recente: respostas de leituras antigas são descartadas. */
  let refreshSeq = 0;
  let refreshKey = "";
  /** A chave das mensagens da conversa aberta: só redesenha (e rola) quando chega mensagem nova. */
  let messagesKey = "";
  /** A próxima desenhada leva a conversa ao fim (ao abrir a conversa ou quando chega mensagem). */
  let scrollEnd = true;
  /** As sessões calculadas uma vez por rodada (sync, abertura e leitura de fundo). */
  let roundRows: AgentRow[] | null = null;

  const hint = h("div", { class: "pn-hint", text: tl("Esc or click the character to close") });
  const tabs = h("div", { class: "pn-tabs", role: "tablist" });
  const pills = h("div", { class: "pn-pills" });
  const flash = h("div", { class: "pn-flash", role: "status", "aria-live": "polite" });
  const body = h("div", { class: "pn-body" });
  const el = h("div", { class: "view painel" },
    h("div", { class: "pn", role: "region", "aria-label": tl("Big panel") },
      h("div", { class: "pn-top" },
        h("div", { class: "pn-bot" }),
        h("div", { class: "pn-center" }, hint, tabs),
        pills,
      ),
      flash,
      body,
    ),
  );

  // ── Leitura ──

  async function refresh() {
    if (!shown) return;
    const seq = ++refreshSeq;
    const [b, ms, pr] = await Promise.all([PainelBridge.board(), PainelBridge.mailState(), AjudantesBridge.propostas()]);
    if (!shown || seq !== refreshSeq) return;
    if (b.ok) board = b.value;
    proposals = pr.ok && Array.isArray(pr.value) ? pr.value : [];
    mailState = ms.ok ? ms.value : null;
    const first = !loadedOnce;
    loadedOnce = true;
    withRows(keepSelection);
    // Só redesenha se os dados mudaram; quem está digitando a resposta não perde o cursor com a leitura de fundo.
    const key = JSON.stringify([board, mailState, proposals]);
    const changed = first || key !== refreshKey;
    refreshKey = key;
    if (changed && !typing()) draw();
    await Promise.all([loadMessages(), loadMailBody()]);
  }

  /** O que estava escolhido continua escolhido se ainda existe; senão vai para o primeiro. */
  function withRows(fn: () => void) {
    roundRows = currentRows();
    try {
      fn();
    } finally {
      roundRows = null;
    }
  }

  function keepSelection() {
    const wa = [...whatsappCards(board).map((c) => c.id), ...liveWa().map(waLiveId)];
    if (!wa.some((id) => id === waSelected)) {
      waSelected = wa[0] ?? null;
      scrollEnd = true;
      messagesKey = "";
      waMessages = null;
      waDraft = "";
      waReply = "";
    }
    if (waOpened && LIVE_PREFIX + waOpened !== waSelected) markOpen(null);
    const mail = [...mailCards(board).map((c) => c.id), ...liveMail().map(mailLiveId)];
    if (!mail.some((id) => id === mailSelected)) {
      mailSelected = mail[0] ?? null;
      mailBody = null;
      mailError = null;
    }
    const rows = roundRows ?? currentRows();
    if (!rows.some((r) => r.id === agentSelected) && !proposals.some((p) => p.id === agentSelected)) agentSelected = rows[0]?.id ?? proposals[0]?.id ?? null;
  }

  /** Uma chave barata das sessões: muda quando qualquer coisa que a aba mostra muda. */
  function rowsKey(rows: AgentRow[]): string {
    return rows
      .map((r) => [r.id, r.name, r.color, r.state, r.doing, r.finalLine, r.waiting, r.waitingTool, r.canOpen, r.folder, r.activity.join("\u0001")].join("\u0002"))
      .join("\u0004");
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
    const key = r.ok ? JSON.stringify(r.value) : "";
    const same = waMessages !== null && r.ok && key === messagesKey;
    waMessages = r.ok ? r.value : null;
    messagesKey = key;
    if (!r.ok) setFlash(r.error);
    if (same) return;
    // A conversa só rola para o fim quando chega mensagem nova.
    scrollEnd = true;
    if (!typing()) draw();
  }

  async function loadMailBody() {
    if (mailBody) return;
    const card = mailCards(board).find((c) => c.id === mailSelected);
    if (!card) return loadLiveMailBody();
    if (mailFailed === card.id) return;
    const r = await PainelBridge.mailDetail(card);
    if (!shown || mailSelected !== card.id) return;
    if (r.ok) {
      mailBody = r.value;
      mailError = null;
      mailFailed = null;
    } else {
      mailBody = null;
      mailError = r.error;
      mailFailed = card.id;
    }
    if (area === "email" && !typing()) draw();
  }

  /** O corpo de um e-mail não lido que ainda não está no quadro (vem direto da caixa). */
  async function loadLiveMailBody() {
    const m = liveMail().find((x) => mailLiveId(x) === mailSelected);
    if (!m) return;
    if (mailFailed === mailLiveId(m)) return;
    const r = await MailBridge.detail(m);
    if (!shown || mailSelected !== mailLiveId(m)) return;
    mailBody = r;
    mailError = r ? null : "Não foi possível ler este e-mail.";
    mailFailed = r ? null : mailLiveId(m);
    if (area === "email" && !typing()) draw();
  }

  // ── O que a pílula conta e o quadro ainda não tem ──

  function liveWa(): WaConversation[] {
    return liveChats(WhatsApp.view, whatsappCards(board));
  }

  function liveMail(): MailMessage[] {
    return unreadMails(State.integrations[MAIL_ID]?.data as Partial<MailCardData> | undefined, mailCards(board))
      .filter((m) => !deletedLive.has(mailLiveId(m)));
  }

  function waLiveId(c: WaConversation): string {
    return LIVE_PREFIX + c.id;
  }

  function mailLiveId(m: MailMessage): string {
    return LIVE_PREFIX + messageId(m);
  }

  function startTimer() {
    if (timer === null) timer = window.setInterval(() => void refresh(), REFRESH_MS);
  }

  function stopTimer() {
    if (timer !== null) window.clearInterval(timer);
    timer = null;
  }

  // ── As sessões dos agentes (vêm do estado da ilha, sem timer) ──

  function currentRows(): AgentRow[] {
    return sortRows(agentRows(State.tasks, State.pendingApproval, State.approvalQueue));
  }

  /** O pedido de permissão da sessão, se for o que está à mostra na ilha agora. */
  function currentRequest(row: AgentRow): ApprovalInfo | null {
    const req = State.pendingApproval;
    return req && req.pillId === row.id ? req : null;
  }

  function task(id: string): AgentTask | undefined {
    return State.tasks.find((x) => x.id === id);
  }

  // ── Desenho ──

  function setFlash(text: string, undo: (() => void) | null = null) {
    flashText = text;
    flashUndo = undo;
    drawFlash();
  }

  function drawFlash() {
    clear(flash);
    flash.classList.toggle("on", flashText !== "");
    if (!flashText) return;
    flash.append(flashText);
    if (flashUndo) {
      const undo = flashUndo;
      flash.append(h("button", { type: "button", class: "pn-link", text: t("Undo"), onclick: () => undo() }));
    }
  }

  function drawTabs() {
    clear(tabs);
    for (const a of AREAS) {
      const tab = h("button", {
        type: "button",
        role: "tab",
        class: a === area ? "pn-tab on" : "pn-tab",
        "aria-selected": a === area ? "true" : "false",
        text: AREA_NAMES[a](),
        onclick: () => select(a),
      });
      // Setas trocam de aba (o padrão de uma lista de abas); o foco acompanha.
      tab.addEventListener("keydown", (e) => {
        const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (step === 0) return;
        e.preventDefault();
        select(AREAS[(AREAS.indexOf(a) + step + AREAS.length) % AREAS.length]);
        focusTab();
      });
      tabs.append(tab);
    }
  }

  function focusTab() {
    (tabs.querySelector(".pn-tab.on") as HTMLElement | null)?.focus();
  }

  /** As pílulas do canto: as mesmas da ilha, e o clique leva para a aba delas. */
  function drawPills() {
    const tasks = State.otherTasks.slice(0, 4);
    const key = tasks.map((x) => `${x.id}:${x.color}:${x.pillBadge ?? ""}`).join("|");
    if (key === pillsKey) return;
    pillsKey = key;
    clear(pills);
    for (const x of tasks) {
      const pill = buildPill(x, () => pickPill(x));
      // A pílula da ilha é um div com clique: aqui também se alcança e se aciona pelo teclado.
      pill.tabIndex = 0;
      pill.setAttribute("role", "button");
      pill.setAttribute("aria-label", x.name);
      pill.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        pickPill(x);
      });
      pills.append(pill);
    }
    pruneMiniBots();
  }

  function pickPill(x: AgentTask) {
    if (x.id === MAIL_ID) return select("email");
    if (x.id === WHATSAPP_ID) return select("whatsapp");
    const rows = currentRows();
    if (rows.some((r) => r.id === x.id)) {
      agentSelected = x.id;
      select("agentes");
    }
  }

  function empty(text: string): HTMLElement {
    return h("div", { class: "pn-empty", text });
  }

  function listRow(selected: boolean, onclick: () => void, ...children: (HTMLElement | null)[]): HTMLElement {
    const text = h("div", { class: "pn-row-text" });
    for (const c of children) if (c) text.append(c);
    return h("button", { type: "button", class: selected ? "pn-row on" : "pn-row", onclick },
      h("span", { class: "pn-dot" }),
      text,
    );
  }

  function pane(title: string, iconPath: string | null, ...children: (HTMLElement | null)[]): HTMLElement {
    const head = h("div", { class: "pn-pane-head" }, iconPath ? svg(iconPath, 22, { stroke: 1.7 }) : null, h("span", { text: title }));
    const el = h("div", { class: "pn-pane pn-list" }, head);
    for (const c of children) if (c) el.append(c);
    return el;
  }

  function split(list: HTMLElement, detail: HTMLElement): HTMLElement {
    return h("div", { class: "pn-split" }, list, detail);
  }

  function actionButton(label: string, run: () => void, kind: "primary" | "plain" | "danger" = "plain", icon?: string, disabled = false): HTMLButtonElement {
    const b = h("button", { type: "button", class: `pn-btn ${kind}`, onclick: run }, icon ? svg(icon, 16, { stroke: 1.8 }) : null, h("span", { text: label }));
    b.disabled = disabled;
    return b;
  }

  /**
   * "Excluir" pede o segundo clique, como o do Hub: o primeiro arma o botão ("Excluir?"), o segundo
   * move a mensagem para Excluídos (dá para desfazer). Sair do botão desarma.
   */
  function deleteButton(run: () => void): HTMLButtonElement {
    const label = h("span", { text: t("Delete e-mail") });
    const b = h("button", { type: "button", class: "pn-btn danger" }, svg(PATHS.trash, 16, { stroke: 1.8 }), label);
    b.addEventListener("click", () => {
      if (!b.classList.contains("armed")) {
        b.classList.add("armed");
        label.textContent = t("Delete e-mail?");
        return;
      }
      b.classList.remove("armed");
      label.textContent = t("Delete e-mail");
      run();
    });
    b.addEventListener("blur", () => {
      b.classList.remove("armed");
      label.textContent = t("Delete e-mail");
    });
    return b as HTMLButtonElement;
  }

  // ── Conversas ──

  function messagesView(): HTMLElement {
    const list = h("div", { class: "pn-messages", "aria-live": "polite" });
    if (!waMessages) {
      list.append(empty(t("Loading…")));
      return list;
    }
    if (waMessages.more) list.append(h("div", { class: "pn-more", text: waMessages.more }));
    for (const m of waMessages.messages) {
      const who = m.fromMe ? t("You") : m.from || "?";
      list.append(h("div", { class: m.fromMe ? "pn-msg me" : "pn-msg", title: who },
        h("div", { class: "pn-bubble", text: m.text }),
        h("div", { class: "pn-time", text: messageTime(m.ts) }),
      ));
    }
    return list;
  }

  /** As mensagens que a ligação do WhatsApp já trouxe (as mais recentes), sempre como texto. */
  function liveMessagesView(conv: WaConversation): HTMLElement {
    const list = h("div", { class: "pn-messages", "aria-live": "polite" });
    for (const m of lastMessages(conv, 50)) {
      const who = m.fromMe ? t("You") : m.senderName || conv.name;
      const { label, value } = previewParts(m);
      const text = label === null ? value : value ? `${t(label)} · ${value}` : t(label);
      list.append(h("div", { class: m.fromMe ? "pn-msg me" : "pn-msg", title: who },
        h("div", { class: "pn-bubble", text }),
        h("div", { class: "pn-time", text: messageTime(m.date) }),
      ));
    }
    return list;
  }

  function draftView(card: KanbanCard): HTMLElement | null {
    const draft = shownDraft(card);
    if (draft === null) {
      const why = statusNote(card);
      return why ? h("div", { class: "pn-suggest note", text: why }) : null;
    }
    if (!waDraft) waDraft = draft;
    const field = h("textarea", { class: "pn-draft", rows: 2, "aria-label": t("Suggested reply"), spellcheck: false }) as HTMLTextAreaElement;
    field.value = waDraft;
    const approve = actionButton(t("Approve"), () => void approveCard(card, waDraft), "primary");
    const sync = () => {
      waDraft = field.value;
      approve.disabled = !canApprove(card, waDraft) || busy;
    };
    field.addEventListener("input", sync);
    approve.disabled = !canApprove(card, waDraft) || busy;
    return h("div", { class: "pn-suggest" },
      h("div", { class: "pn-suggest-main" },
        h("div", { class: "pn-suggest-title" }, svg(PATHS.sparkle, 18, { fill: "currentColor" }), h("span", { text: t("Suggested reply") })),
        field,
      ),
      h("div", { class: "pn-suggest-side" },
        approve,
        card.draftExpiresAt ? h("span", { class: "pn-small", text: expiresLabel(card.draftExpiresAt) }) : null,
      ),
      h("div", { class: "pn-small pn-suggest-hint", text: approveHint() }),
    );
  }

  /** Abre (marca como lida) a conversa da ligação, ou fecha a que estava aberta. */
  function markOpen(chat: string | null) {
    if (waOpened === chat) return;
    if (waOpened) void Bridge.whatsappClose(waOpened);
    waOpened = chat;
    if (chat) void Bridge.whatsappOpen(chat);
  }

  /** "Enviar": o mesmo caminho do cartão da ilha; só com a ligação conectada e só pelo clique. */
  async function sendLive(conv: WaConversation) {
    const text = waReply;
    if (sendingLive || WhatsApp.view.link.state !== "connected" || !canSend(text, WhatsApp.view.sending)) return;
    sendingLive = true;
    if (liveSendBtn) liveSendBtn.disabled = true;
    let sent: boolean | null;
    try {
      sent = await Bridge.whatsappSend(conv.id, text);
    } finally {
      sendingLive = false;
    }
    if (!shown) return;
    if (sent) {
      if (waReply === text) waReply = "";
      setFlash("");
    } else if (!WhatsApp.view.sendError) {
      setFlash("Não foi possível enviar a mensagem.");
    }
    draw();
  }

  function liveReplyView(conv: WaConversation): HTMLElement {
    const connected = WhatsApp.view.link.state === "connected";
    const field = h("textarea", { class: "pn-draft", rows: 2, "aria-label": "Responder no WhatsApp", spellcheck: true }) as HTMLTextAreaElement;
    field.value = waReply;
    const send = actionButton("Enviar", () => void sendLive(conv), "primary", undefined, true);
    liveSendBtn = send;
    const sync = () => {
      waReply = field.value;
      send.disabled = sendingLive || !connected || !canSend(waReply, WhatsApp.view.sending);
    };
    field.addEventListener("input", sync);
    // A mudança que chegou enquanto o dono digitava aparece quando ele sai do campo (a não ser que vá para outro controle do painel, que já redesenha).
    field.addEventListener("blur", (e) => {
      const next = (e as FocusEvent).relatedTarget as Node | null;
      if (waDirty && shown && !(next && body.contains(next))) {
        keepSelection();
        draw();
      }
    });
    sync();
    const box = h("div", { class: "pn-suggest" },
      h("div", { class: "pn-suggest-main" }, field),
      h("div", { class: "pn-suggest-side" }, send),
    );
    const err = WhatsApp.view.sendError;
    const note = connected ? (err ? sendErrorLabel(err) : null) : whatsappLinkWarning(WhatsApp.view);
    return h("div", {}, box, note ? h("div", { class: connected ? "pn-error" : "pn-small", role: connected ? "alert" : "status", text: note }) : null);
  }

  function drawWhatsapp(): HTMLElement {
    const cards = whatsappCards(board);
    const live = liveWa();
    const why = whatsappNote(board);
    if (!loadedOnce) return empty(t("Loading…"));
    if (cards.length === 0 && live.length === 0) return empty(why ?? t("No conversation is waiting for you."));
    const rows = cards.map((c) =>
      listRow(c.id === waSelected, () => {
        waSelected = c.id;
        waMessages = null;
        waDraft = "";
        waReply = "";
        markOpen(null);
        draw();
        void loadMessages();
      },
      h("div", { class: "pn-row-title", text: c.title }),
      h("div", { class: "pn-row-sub", text: c.summary ? c.summary : lastLabel(c.lastTs) }),
      ));
    for (const c of live) {
      const last = c.messages[c.messages.length - 1];
      const news = c.unread > 0 ? `${c.unread} ${c.unread === 1 ? "nova" : "novas"}` : "";
      const line = last ? (news ? `${news} · ${preview(last, c.isGroup)}` : preview(last, c.isGroup)) : news;
      rows.push(listRow(waLiveId(c) === waSelected, () => {
        waSelected = waLiveId(c);
        waMessages = null;
        waDraft = "";
        waReply = "";
        markOpen(c.id);
        draw();
      },
      h("div", { class: "pn-row-title", text: c.name }),
      h("div", { class: "pn-row-sub", text: line }),
      ));
    }
    const card = cards.find((c) => c.id === waSelected) ?? null;
    const conv = card ? null : live.find((c) => waLiveId(c) === waSelected) ?? null;
    const warning = whatsappLinkWarning(WhatsApp.view);
    const list = pane("WhatsApp", ICONS.bubbleRound, warning ? h("div", { class: "pn-small", role: "status", text: warning }) : null, h("div", { class: "pn-rows" }, ...rows));
    const detail = h("div", { class: "pn-pane pn-detail" });
    if (card) {
      detail.append(h("div", { class: "pn-title", text: card.title }), messagesView());
      if (card.receipt) detail.append(h("div", { class: "pn-small", text: receiptLine(card.receipt) }));
      const draft = draftView(card);
      if (draft) detail.append(draft);
    } else if (conv) {
      detail.append(h("div", { class: "pn-title", text: conv.name }), liveMessagesView(conv), liveReplyView(conv));
    } else {
      detail.append(empty(t("Choose a conversation.")));
    }
    return split(list, detail);
  }

  // ── E-mails ──

  function drawMail(): HTMLElement {
    const cards = mailCards(board);
    const live = liveMail();
    if (!loadedOnce) return empty(t("Loading…"));
    const why = mailAreaNote(mailState, board);
    if ((why !== null || cards.length === 0) && live.length === 0) return empty(why ?? t("No e-mail is waiting for you."));
    const rows = cards.map((c) =>
      listRow(c.id === mailSelected && mailMode === "message", () => {
        mailSelected = c.id;
        mailBody = null;
        mailError = null;
        mailMode = "message";
        draw();
        void loadMailBody();
      },
      h("div", { class: "pn-row-title", text: c.mail?.sender ?? c.title }),
      h("div", { class: "pn-row-sub", text: c.mail?.subject || c.title }),
      ));
    for (const m of live) {
      rows.push(listRow(mailLiveId(m) === mailSelected && mailMode === "message", () => {
        mailSelected = mailLiveId(m);
        mailBody = null;
        mailError = null;
        mailMode = "message";
        draw();
        void loadMailBody();
      },
      h("div", { class: "pn-row-title", text: senderName(m) }),
      h("div", { class: "pn-row-sub", text: m.subject }),
      ));
    }
    const summaryBtn = actionButton(t("Summarize inbox"), () => void summarizeInbox(), "plain", PATHS.list, mailBusy !== null);
    const triageBtn = actionButton(t("Run triage"), () => void runTriage(), "plain", PATHS.funnel, mailBusy !== null);
    summaryBtn.classList.toggle("on", mailMode === "summary");
    triageBtn.classList.toggle("on", mailMode === "triage");
    const tools = h("div", { class: "pn-tools" }, summaryBtn, triageBtn);
    const list = pane(t("Inbox"), ICONS.envelope, tools, h("div", { class: "pn-rows" }, ...rows));
    const detail = h("div", { class: "pn-pane pn-detail" });
    if (mailMode === "summary") detail.append(...summaryView());
    else if (mailMode === "triage") detail.append(...triageView());
    else {
      const card = cards.find((c) => c.id === mailSelected) ?? null;
      const message = card ? null : live.find((m) => mailLiveId(m) === mailSelected) ?? null;
      if (card) detail.append(...messageView(card));
      else if (message) detail.append(...liveMailView(message));
      else detail.append(empty(t("Choose an e-mail.")));
    }
    return split(list, detail);
  }

  function messageView(card: KanbanCard): HTMLElement[] {
    const sender = card.mail?.sender ?? card.title;
    const out: HTMLElement[] = [
      h("div", { class: "pn-title", text: card.mail?.subject || card.title }),
      h("div", { class: "pn-from" },
        h("span", { class: "pn-avatar", text: initials(sender) }),
        h("div", {},
          h("div", { class: "pn-from-name", text: sender }),
          h("div", { class: "pn-small", text: mailDate(card.lastTs) }),
        ),
      ),
    ];
    if (card.summary) out.push(h("div", { class: "pn-summary", text: card.summary }));
    if (mailError) out.push(h("div", { class: "pn-error", role: "alert", text: mailError }));
    else if (mailBody) out.push(h("div", { class: "pn-mail-body", text: mailBody.text }));
    else out.push(empty(t("Loading…")));
    if (mailBody && mailBody.attachments.length > 0) {
      out.push(h("div", { class: "pn-small", text: `${t("Attachments")}: ${mailBody.attachments.join(", ")}` }));
    }
    out.push(h("div", { class: "pn-actions" },
      deleteButton(() => void deleteMail(card)),
      actionButton(t("Open"), () => void mailAction(card, "open")),
      actionButton(t("Reply as draft"), () => void mailAction(card, "reply"), "primary"),
    ));
    return out;
  }

  /** Um e-mail não lido que ainda não está no quadro: lido direto da caixa, com Abrir e Responder. */
  function liveMailView(m: MailMessage): HTMLElement[] {
    const sender = senderName(m);
    const out: HTMLElement[] = [
      h("div", { class: "pn-title", text: m.subject || sender }),
      h("div", { class: "pn-from" },
        h("span", { class: "pn-avatar", text: initials(sender) }),
        h("div", {},
          h("div", { class: "pn-from-name", text: sender }),
          h("div", { class: "pn-small", text: mailDate(m.date) }),
        ),
      ),
    ];
    if (mailError) out.push(h("div", { class: "pn-error", role: "alert", text: mailError }));
    else if (mailBody) out.push(h("div", { class: "pn-mail-body", text: mailBody.text }));
    else out.push(empty(t("Loading…")));
    if (mailBody && mailBody.attachments.length > 0) {
      out.push(h("div", { class: "pn-small", text: `${t("Attachments")}: ${mailBody.attachments.join(", ")}` }));
    }
    out.push(h("div", { class: "pn-actions" },
      deleteButton(() => void deleteLiveMail(m)),
      actionButton(t("Open"), () => void openLiveMail(m)),
      actionButton(t("Reply as draft"), () => void replyLiveMail(m), "primary"),
    ));
    return out;
  }

  function summaryView(): HTMLElement[] {
    if (mailBusy === "summary") return [h("div", { class: "pn-title", text: t("Inbox summary") }), empty(t("Summarizing the inbox…"))];
    if (!summary) return [h("div", { class: "pn-title", text: t("Inbox summary") }), empty(t("Summarize inbox"))];
    const icons = [PATHS.flag, ICONS.taskCheck, PATHS.bell];
    const out: HTMLElement[] = [
      h("div", { class: "pn-title", text: t("Inbox summary") }),
      h("div", { class: "pn-small", text: t("Messages analyzed: {n}", { n: String(summary.count) }) }),
    ];
    const sections = h("div", { class: "pn-sections" });
    summarySections(summary.summary).forEach((s, i) => {
      const card = h("div", { class: "pn-section" }, svg(icons[i % icons.length], 22, { stroke: 1.7 }));
      const text = h("div", { class: "pn-section-text md" });
      if (s.title) text.append(h("div", { class: "pn-section-title", text: s.title }));
      const md = h("div", { class: "pn-section-body" });
      renderMarkdown(md, s.body);
      text.append(md);
      card.append(text);
      sections.append(card);
    });
    out.push(sections);
    for (const w of summary.warnings) out.push(h("div", { class: "pn-small", text: w }));
    return out;
  }

  const TAG_NAMES: Record<TriageTag, () => string> = {
    importante: () => t("Important"),
    revisar: () => t("Review"),
    manter: () => t("Keep"),
    apagar: () => t("Delete"),
  };
  const FILTER_NAMES: Record<TriageFilter, () => string> = {
    todas: () => t("All messages"),
    importantes: () => t("Important ones"),
    revisar: () => t("Review"),
  };

  function triageView(): HTMLElement[] {
    const head = h("div", { class: "pn-title", text: t("MailCraft triage") });
    if (mailBusy === "triage") return [head, empty(t("Running the triage…"))];
    if (!triage) return [head, empty(t("Run triage"))];
    const out: HTMLElement[] = [head, h("div", { class: "pn-small", text: t("Messages analyzed: {n}", { n: String(triage.items.length) }) })];
    if (triage.note) out.push(h("div", { class: "pn-small", text: triage.note }));
    out.push(h("div", { class: "pn-chips" }, ...TRIAGE_FILTERS.map((f) =>
      h("button", { type: "button", class: f === triageFilter ? "pn-chip on" : "pn-chip", text: FILTER_NAMES[f](), onclick: () => { triageFilter = f; draw(); } }))));
    const list = h("div", { class: "pn-triage" });
    for (const item of triageRows(triage.items, triageFilter)) {
      const tag = triageTag(item);
      const m = item.message;
      list.append(h("div", { class: "pn-triage-row" },
        h("span", { class: "pn-avatar sm", text: initials(senderName(m)) }),
        h("div", { class: "pn-triage-who" }, h("span", { class: "pn-from-name", text: senderName(m) }), h("span", { class: "pn-small", text: m.subject })),
        h("span", { class: `pn-tag ${tag}`, text: TAG_NAMES[tag]() }),
        h("span", { class: "pn-triage-why pn-small", text: item.reason, title: item.reason }),
        actionButton(t("Open"), () => void openTriage(item), "plain"),
        deleteButton(() => void deleteTriage(item)),
      ));
    }
    out.push(list);
    return out;
  }

  // ── Agentes ──

  function drawAgents(): HTMLElement {
    const rows = roundRows ?? currentRows();
    const why = agentsNote(rows);
    if (why && proposals.length === 0) return empty(why);
    const list = rows.map((r) => {
      const status = sessionStatus(r);
      const li = listRow(r.id === agentSelected, () => {
        agentSelected = r.id;
        draw();
      },
      h("div", { class: "pn-row-title", text: r.name }),
      h("div", { class: "pn-row-sub", text: r.folder ?? r.doing ?? stateLabel(r.state) }),
      );
      li.classList.add(`st-${status}`);
      li.append(h("span", { class: `pn-chip-status ${status}`, text: statusLabel(status) }));
      return li;
    });
    const row = rows.find((r) => r.id === agentSelected) ?? null;
    const proposal = proposals.find((p) => p.id === agentSelected) ?? null;
    const detail = h("div", { class: "pn-pane pn-detail" });
    if (row) detail.append(...agentDetail(row));
    else if (proposal) detail.append(...proposalDetail(proposal));
    else detail.append(empty(t("Choose a session.")));
    if (proposals.length > 0) {
      list.push(h("div", { class: "pn-row-sub", text: t("Helper proposals") }));
      for (const p of proposals) {
        list.push(listRow(p.id === agentSelected, () => {
          agentSelected = p.id;
          draw();
        },
        h("div", { class: "pn-row-title", text: `${tipoDaProposta(p)} · ${alvoDaProposta(p)}` }),
        h("div", { class: "pn-row-sub", text: p.titulo }),
        ));
      }
    }
    return split(pane(t("Sessions"), null, h("div", { class: "pn-rows" }, ...list)), detail);
  }

  /** O cartão de uma proposta: o texto congelado, onde ela está e, se o dono quiser, publicar (um clique) ou descartar. */
  function proposalDetail(p: Proposta): HTMLElement[] {
    const out: HTMLElement[] = [
      h("div", { class: "pn-title", text: `${tipoDaProposta(p)} · ${alvoDaProposta(p)}` }),
      h("div", { class: "pn-sub", text: p.titulo }),
      h("div", { class: "pn-small", text: situacaoDaProposta(p) }),
    ];
    if (p.recibo?.link) out.push(h("div", { class: "pn-small", text: t("Link: {link}", { link: p.recibo.link }) }));
    if (p.aviso) out.push(h("div", { class: "pn-small", text: t(p.aviso) }));
    if (proposalError?.id === p.id) out.push(h("div", { class: "pn-small", text: proposalError.text }));
    if (!p.terminou && p.corpo) out.push(h("div", { class: "pn-small", text: t("The helper did not finish; this is what it had.") }));
    if (p.corpo) out.push(h("div", { class: "pn-code", text: p.corpo }));
    if (p.diff) {
      out.push(h("div", { class: "pn-small", text: t("Proposed change") }));
      out.push(h("div", { class: "pn-code", text: p.diff }));
    }
    if (p.estado === "awaiting") {
      const refresh = (r: { ok: boolean; value?: unknown }) => {
        if (r.ok && Array.isArray(r.value)) proposals = r.value as Proposta[];
        draw();
      };
      const buttons: HTMLElement[] = [];
      if (podePublicar(p)) {
        buttons.push(actionButton(t("Publish"), () => {
          proposalError = null;
          void AjudantesBridge.publicar(p.id).then((r) => {
            if (!r.ok) proposalError = { id: p.id, text: r.error };
            refresh(r);
            // A lista pode ter mudado por baixo (outro clique ou o Autônomo): relê para o cartão mostrar o recibo.
            void AjudantesBridge.propostas().then(refresh);
          });
        }));
      }
      if (podeAbrirPrRascunho(p)) {
        // O clique de risco alto vem na ilha, toda vez; este botão só pede a prévia.
        buttons.push(actionButton(t("Open draft PR"), () => {
          proposalError = null;
          void AjudantesBridge.abrirPr(p.id).then((r) => {
            if (!r.ok) proposalError = { id: p.id, text: r.error };
            refresh(r);
            void AjudantesBridge.propostas().then(refresh);
          });
        }));
      }
      buttons.push(actionButton(t("Discard"), () => {
        void AjudantesBridge.descartar(p.id).then(refresh);
      }));
      out.push(h("div", { class: "pn-actions" }, ...buttons));
    }
    return out;
  }

  function permissionCard(row: AgentRow): HTMLElement {
    const req = currentRequest(row);
    const card = h("div", { class: "pn-perm" });
    const askedQuestion = row.waiting === "question";
    // O cartão só tem os botões quando é a permissão que está à mostra na ilha agora: uma pergunta, a
    // fila e as ferramentas do Lumen continuam sendo respondidas no cartão da ilha.
    const inline = req !== null && !askedQuestion && req.coucouKind !== "mochi_tool";
    if (req && req.requestId !== shownFor) {
      shownFor = req.requestId;
      shownAt = performance.now();
    }
    card.append(h("div", { class: "pn-perm-head" }, svg(PATHS.bolt, 20, { fill: "currentColor" }), h("span", { text: askedQuestion ? stateLabel("question") : t("Permission requested") })));
    if (inline && req) {
      card.append(h("div", { class: "pn-perm-tool", text: req.tool }));
      if (req.command) card.append(h("div", { class: "pn-code", text: req.command }));
      const guarded = (d: "allow" | "deny") => () => {
        if (State.pendingApproval?.requestId !== req.requestId) return;
        if (performance.now() - shownAt < CLICK_GUARD_MS) return;
        actions.decide(d);
      };
      card.append(h("div", { class: "pn-actions" },
        actionButton(t("Deny"), guarded("deny")),
        actionButton(t("Approve"), guarded("allow"), "primary"),
      ));
    } else {
      card.append(h("div", { class: "pn-perm-tool", text: askedQuestion || !row.waitingTool
        ? t("Waiting for your answer. Reply on the island card.")
        : t("Waiting for you: {tool}. Approve on the island card.", { tool: row.waitingTool }) }));
      card.append(h("div", { class: "pn-actions" }, actionButton(t("Show the card"), () => actions.showCardFor(row.id), "primary")));
    }
    return card;
  }

  function agentDetail(row: AgentRow): HTMLElement[] {
    const out: HTMLElement[] = [
      h("div", { class: "pn-title", text: row.name }),
      h("div", { class: "pn-sub", text: row.folder || row.doing || stateLabel(row.state) }),
    ];
    if (row.waiting) out.push(permissionCard(row));
    if (!row.waiting && sessionStatus(row) === "ended") {
      out.push(h("div", { class: "pn-done" },
        h("div", { class: "pn-done-head" }, svg(ICONS.check, 22, { stroke: 2.6 }), h("span", { text: t("Session completed") })),
        row.finalLine ? h("div", { class: "pn-done-text", text: row.finalLine }) : null,
      ));
    }
    const steps = row.activity;
    const activity = h("div", { class: "pn-activity" },
      h("div", { class: "pn-activity-head" }, h("span", { class: "pn-dot-c", style: `background:${row.color}` }), h("span", { text: t("Session activity") })),
    );
    if (steps.length === 0) activity.append(h("div", { class: "pn-small", text: t("No activity recorded yet.") }));
    else {
      const list = h("div", { class: "pn-steps" });
      steps.forEach((s, i) => list.append(h("div", { class: i === steps.length - 1 && sessionStatus(row) === "working" ? "pn-step now" : "pn-step", text: s })));
      activity.append(list);
    }
    out.push(activity);
    if (row.canOpen) out.push(h("div", { class: "pn-actions" }, actionButton(t("Open"), () => openAgent(row))));
    return out;
  }

  function draw() {
    waDirty = false;
    const before = (body.querySelector(".pn-messages") as HTMLElement | null)?.scrollTop ?? 0;
    drawTabs();
    drawPills();
    drawFlash();
    clear(body);
    body.append(area === "whatsapp" ? drawWhatsapp() : area === "email" ? drawMail() : drawAgents());
    // A conversa abre na mensagem mais recente; depois só rola quando chega mensagem nova.
    const thread = body.querySelector(".pn-messages") as HTMLElement | null;
    if (thread) {
      thread.scrollTop = scrollEnd ? thread.scrollHeight : before;
      scrollEnd = false;
    }
  }

  // ── Ações ──

  function select(next: PainelArea) {
    area = next;
    if (next !== "whatsapp") markOpen(null);
    setFlash("");
    mailFailed = null;
    scrollEnd = true;
    draw();
    if (next === "email") void loadMailBody();
    if (next === "whatsapp") void loadMessages();
  }

  async function approveCard(card: KanbanCard, text: string) {
    if (busy) return;
    busy = true;
    setFlash(t("Approving…"));
    draw();
    const r = await PainelBridge.approve(card, text);
    busy = false;
    if (!shown) return;
    if (r.ok) {
      board = r.value;
      setFlash(t("Approval Gate opened. Approve the sending there."));
      waDraft = "";
      keepSelection();
      draw();
    } else {
      setFlash(t("Could not approve: {error}", { error: r.error }));
      draw();
      await refresh();
    }
  }

  async function mailAction(card: KanbanCard, what: "reply" | "open") {
    const r = what === "reply" ? await PainelBridge.mailReply(card) : await PainelBridge.mailOpen(card);
    setFlash(r.ok ? (what === "reply" ? t("Reply draft opened. Nothing was sent.") : "") : r.error);
  }

  async function openLiveMail(m: MailMessage) {
    try {
      await MailBridge.openChecked(m);
      setFlash("");
    } catch (err) {
      setFlash(String(err instanceof Error ? err.message : err));
    }
  }

  async function replyLiveMail(m: MailMessage) {
    await MailBridge.open(m, true);
    if (shown) setFlash(t("Reply draft opened. Nothing was sent."));
  }

  async function deleteMail(card: KanbanCard) {
    const r = await PainelBridge.mailDelete(card);
    if (!shown) return;
    if (!r.ok) return setFlash(r.error);
    mailSelected = null;
    mailBody = null;
    setFlash(t("Moved to Deleted items."), () => void undeleteMail());
    await refresh();
  }

  /** Excluir um e-mail não lido da caixa: vai para Excluídos (dá para desfazer) e sai da lista. */
  async function deleteLiveMail(m: MailMessage) {
    try {
      await MailBridge.actChecked(m, "delete");
    } catch (err) {
      return setFlash(String(err instanceof Error ? err.message : err));
    }
    if (!shown) return;
    const id = mailLiveId(m);
    deletedLive.add(id);
    mailSelected = null;
    mailBody = null;
    keepSelection();
    setFlash(t("Moved to Deleted items."), () => void undeleteLiveMail(m));
    draw();
    void loadMailBody();
  }

  async function undeleteLiveMail(m: MailMessage) {
    try {
      await MailBridge.actChecked(m, "undelete");
    } catch (err) {
      return setFlash(String(err instanceof Error ? err.message : err));
    }
    if (!shown) return;
    deletedLive.delete(mailLiveId(m));
    setFlash(t("Back in the inbox."));
    keepSelection();
    draw();
  }

  async function undeleteMail() {
    const r = await PainelBridge.mailUndelete();
    if (!shown) return;
    setFlash(r.ok ? t("Back in the inbox.") : r.error);
    if (r.ok) await refresh();
  }

  async function summarizeInbox() {
    if (mailBusy) return;
    mailMode = "summary";
    mailBusy = "summary";
    setFlash("");
    draw();
    let result: InboxSummaryResult | null = null;
    let failure = "";
    try {
      result = await MailBridge.summarizeInbox(INBOX_LIMIT);
    } catch (err) {
      failure = String(err instanceof Error ? err.message : err);
    }
    mailBusy = null;
    // Escondido: nada é guardado (o painel esqueceu o conteúdo por privacidade).
    if (!shown) return;
    summary = result;
    if (failure) setFlash(failure);
    draw();
  }

  async function runTriage() {
    if (mailBusy) return;
    mailMode = "triage";
    mailBusy = "triage";
    setFlash("");
    draw();
    let result: ClassifyResult | null = null;
    let failure = "";
    try {
      result = await MailBridge.classify(INBOX_LIMIT);
    } catch (err) {
      failure = String(err instanceof Error ? err.message : err);
    }
    mailBusy = null;
    if (!shown) return;
    triage = result;
    if (failure) setFlash(failure);
    draw();
  }

  async function openTriage(item: ClassifiedMail) {
    try {
      await MailBridge.openChecked(item.message);
      setFlash("");
    } catch (err) {
      setFlash(String(err instanceof Error ? err.message : err));
    }
  }

  async function deleteTriage(item: ClassifiedMail) {
    if (!triage) return;
    try {
      await MailBridge.actChecked(item.message, "delete");
    } catch (err) {
      return setFlash(String(err instanceof Error ? err.message : err));
    }
    if (!shown || !triage) return;
    const at = triage.items.findIndex((x) => messageId(x.message) === messageId(item.message));
    if (at >= 0) triage = { ...triage, items: triage.items.filter((_, i) => i !== at) };
    setFlash(t("Moved to Deleted items."), () => void undeleteTriage(item, at));
    draw();
  }

  async function undeleteTriage(item: ClassifiedMail, at: number) {
    try {
      await MailBridge.actChecked(item.message, "undelete");
    } catch (err) {
      return setFlash(String(err instanceof Error ? err.message : err));
    }
    if (!shown || !triage) return;
    const items = [...triage.items];
    items.splice(Math.max(0, at), 0, item);
    triage = { ...triage, items };
    setFlash(t("Back in the inbox."));
    draw();
  }

  function openAgent(row: AgentRow) {
    const x = task(row.id);
    if (!x) return;
    if (x.id === "agent_claude-desktop") void Bridge.openClaudeDesktop();
    else void Bridge.openSession(x.sessionId ?? null, x.sessionCwd ?? null);
  }

  // ── Visível ou escondido ──

  /**
   * As outras telas da ilha só ficam transparentes quando não estão à mostra, e o Tab ainda passaria
   * por elas. Com o painel aberto, tudo o que não é dele fica fora do teclado (e volta ao fechar).
   */
  let isolated: HTMLElement[] = [];

  function isolate(on: boolean) {
    for (const node of isolated) node.inert = false;
    isolated = [];
    if (!on) return;
    let node: HTMLElement | null = el;
    while (node?.parentElement && node.id !== "root") {
      for (const sibling of Array.from(node.parentElement.children)) {
        if (sibling !== node && sibling instanceof HTMLElement && !sibling.inert) {
          sibling.inert = true;
          isolated.push(sibling);
        }
      }
      node = node.parentElement;
    }
  }

  function setShown(next: boolean) {
    if (shown === next) return;
    shown = next;
    isolate(next);
    if (next) {
      withRows(() => {
        area = area === "agentes" && (roundRows ?? []).length === 0 ? "whatsapp" : area;
        scrollEnd = true;
        draw();
      });
      startTimer();
      void refresh();
      return;
    }
    // Escondido: nenhum timer e nenhum texto de conversa ou e-mail guardado na página.
    stopTimer();
    board = null;
    mailState = null;
    loadedOnce = false;
    waMessages = null;
    waSelected = null;
    waDraft = "";
    waReply = "";
    markOpen(null);
    deletedLive.clear();
    mailSelected = null;
    mailBody = null;
    mailError = null;
    mailFailed = null;
    messagesKey = "";
    refreshKey = "";
    scrollEnd = true;
    sendingLive = false;
    liveSendBtn = null;
    mailMode = "message";
    summary = null;
    triage = null;
    triageFilter = "todas";
    mailBusy = null;
    agentSelected = null;
    proposals = [];
    flashText = "";
    flashUndo = null;
    shownFor = null;
    agentsKey = "";
    pillsKey = "";
    waKey = "";
    waDirty = false;
    clear(body);
    clear(pills);
    clear(tabs);
    clear(flash);
  }

  // Esc fecha o painel. Em captura, antes de a ilha tratar o Esc (que a recolheria toda).
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !shown) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    actions.closePainel();
  }, true);

  // A ilha avisa o que mudou; o painel só se desenha de novo quando o que ele mostra mudou.
  State.subscribe(() => {
    setShown(State.mode === "expanded" && State.view === "painel");
  });

  return {
    el,
    setShown,
    sync() {
      if (!shown) return;
      drawPills();
      // As sessões (aba Agentes) acompanham o estado da ilha, sem timer: só redesenha se mudou.
      const rows = currentRows();
      const key = rowsKey(rows) + "\u0003" + (State.pendingApproval?.requestId ?? "") + "\u0003" + (agentSelected ?? "");
      if (key !== agentsKey) {
        agentsKey = key;
        roundRows = rows;
        try {
          keepSelection();
          if (area === "agentes") draw();
          else drawTabs();
        } finally {
          roundRows = null;
        }
      }
      // As conversas da ligação (aba Conversas) também: a mensagem nova, a resposta enviada e o envio em curso.
      const wa = WhatsApp.view;
      const waNow = JSON.stringify([
        wa.link.state, wa.sending, wa.sendError,
        wa.conversations.map((c) => {
          const last = c.messages[c.messages.length - 1];
          return [c.id, c.unread, c.messages.length, last?.id ?? null, last?.date ?? null];
        }),
      ]);
      if (waNow !== waKey) {
        waKey = waNow;
        if (area === "whatsapp") {
          // Quem está digitando a resposta não perde o cursor: redesenha quando o campo largar o foco.
          if (typing()) waDirty = true;
          else {
            keepSelection();
            draw();
          }
        }
      }
    },
    area: () => area,
    select,
    timers: () => (timer === null ? 0 : 1),
    focus: focusTab,
  };
}
