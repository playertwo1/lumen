// O painel grande (clicar no personagem): a parte pura e a ponte com o Rust. A própria ilha cresce
// e desenha o painel (src/painel/painel.ts); este arquivo guarda o que se projeta dos dados (as
// conversas, os e-mails, a triagem, as sessões dos agentes) e as chamadas aos comandos do Rust
// (src-tauri/src/painel/mod.rs, mail/painel.rs). O texto de conversa e de e-mail só passa por aqui
// para a tela mostrar, sempre como texto, nunca como HTML.

import { ask, type AskResult } from "./ask";
import { isDiffStep, lastTextStep, parseDiffStep } from "./diff";
import type { KanbanBoard, KanbanCard, KanbanColumn } from "./kanban";
import type { ClassifiedMail, MailCardData, MailMessage } from "./mail";
import type { WaConversation, WaIslandView } from "./whatsapp";
import type { AgentTask, ApprovalInfo } from "./state";
import { sessionMood, type SessionMood } from "./session-mood";
import { t } from "../i18n/i18n";

/** As áreas do painel, na ordem das abas. */
export type PainelArea = "whatsapp" | "email" | "agentes";
export const AREAS: PainelArea[] = ["whatsapp", "email", "agentes"];

/** O que o painel mostra do quadro: conversas e e-mails nas colunas abertas (`is_shown_kind` no Rust). */
const OPEN_COLUMNS: KanbanColumn[] = ["precisa", "afazer", "esperando"];

// ── Tamanho ──

/** A fração do monitor que a ilha grande ocupa (o Rust faz a conta, `big_size` em island.rs; aqui o espelho). */
export const BIG_W_SHARE = 0.7;
export const BIG_H_SHARE = 0.63;

/** O que o Rust devolve ao abrir: a forma preta e a janela que a segura (px lógicos). */
export interface BigSize {
  width: number;
  height: number;
  windowWidth: number;
  windowHeight: number;
}

/** O tamanho da forma num monitor de `monitor` px lógicos (o que o navegador de desenvolvimento usa, sem Rust). */
export function bigShape(monitor: { width: number; height: number }): { w: number; h: number } {
  return { w: Math.round(monitor.width * BIG_W_SHARE), h: Math.round(monitor.height * BIG_H_SHARE) };
}

// ── WhatsApp e e-mail ──

export interface PanelMessage {
  id: string;
  fromMe: boolean;
  /** Quem escreveu (vazio quando é o dono). */
  from: string;
  text: string;
  ts: number;
  /** "image", "sticker", "audio" ou "voice" quando há mídia para mostrar; vazio senão. */
  media: string;
}

export interface PanelMessages {
  messages: PanelMessage[];
  /** "e mais N mensagens", ou vazio. */
  more: string;
}

export interface PanelMedia {
  mime: string;
  base64: string;
}

/** Quantas mídias baixam ao mesmo tempo no painel. */
export const MAX_MEDIA_DOWNLOADS = 2;

export interface MediaEntry {
  state: "loading" | "ok" | "fail";
  url: string;
  el: HTMLElement | null;
}

/** Revoga todos os object URLs e esvazia o cache (o painel escondido não guarda mídia). */
export function dropMedia(cache: Map<string, MediaEntry>): void {
  for (const entry of cache.values()) if (entry.url) URL.revokeObjectURL(entry.url);
  cache.clear();
}

export function mediaUrl(media: PanelMedia): string {
  const bin = atob(media.base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: media.mime }));
}

export interface MailBody {
  text: string;
  attachments: string[];
}

export type MailState = "ok" | "semMailCraft" | "semConta" | "semTriagem";

export function whatsappCards(board: KanbanBoard | null): KanbanCard[] {
  return (board?.cards ?? []).filter((c) => c.kind === "conversa" && OPEN_COLUMNS.includes(c.column));
}

export function mailCards(board: KanbanBoard | null): KanbanCard[] {
  return (board?.cards ?? []).filter((c) => c.kind === "email" && c.mail && OPEN_COLUMNS.includes(c.column));
}

/**
 * As conversas que o cartão pequeno do WhatsApp lista (`view.conversations`, na ordem dele, lidas ou
 * não), menos as que já têm cartão no quadro (o cartão traz o rascunho e aparece uma vez só). Vale com
 * ou sem ligação; só some com o WhatsApp desligado, quando o cartão pequeno também não aparece.
 */
export function liveChats(view: WaIslandView | null | undefined, cards: readonly KanbanCard[]): WaConversation[] {
  if (!view?.on) return [];
  const known = new Set(cards.map((c) => c.title.trim().toLocaleLowerCase("pt-BR")));
  return view.conversations.filter((c) => !known.has(c.name.trim().toLocaleLowerCase("pt-BR")));
}

/** O aviso quando a ligação do WhatsApp não está conectada (as conversas e o Enviar ficam por conta dele). */
export function whatsappLinkWarning(view: WaIslandView | null | undefined): string | null {
  if (!view?.on || view.link.state === "connected") return null;
  return "O WhatsApp está desconectado: estas mensagens podem estar desatualizadas.";
}

/**
 * Os e-mails não lidos da caixa (o que a pílula "E-mail · N não lidos" conta) que ainda não têm
 * cartão no quadro, do mais novo ao mais antigo.
 */
export function unreadMails(data: Partial<MailCardData> | null | undefined, cards: readonly KanbanCard[]): MailMessage[] {
  const messages = Array.isArray(data?.messages) ? data.messages : [];
  const key = (sender: string, subject: string) => `${sender.trim().toLocaleLowerCase("pt-BR")}\n${subject.trim().toLocaleLowerCase("pt-BR")}`;
  const known = new Set(cards.filter((c) => c.mail).map((c) => key(c.mail!.sender, c.mail!.subject)));
  return messages
    .filter((m) => m.unread && !known.has(key(m.senderName, m.subject)) && !known.has(key(m.address, m.subject)))
    .sort((a, b) => b.date - a.date);
}

/** O id de lista de uma conversa ou e-mail que vem da ligação ao vivo, e não do quadro. */
export const LIVE_PREFIX = "live:";

/** A frase de "desligado" da área de WhatsApp, ou `null` quando há conversas ou a cópia está aberta. */
export function whatsappNote(board: KanbanBoard | null): string | null {
  if (!board) return null;
  if (!board.available) return t("Turn on “Read my personal WhatsApp” in Settings to see your conversations here.");
  if (whatsappCards(board).length === 0) return t("No conversation is waiting for you.");
  return null;
}

/** A frase da área de e-mail quando não há e-mails, e por quê. `null` quando tudo está certo. */
export function mailAreaNote(state: MailState | null, board: KanbanBoard | null): string | null {
  switch (state) {
    case null:
      return null;
    case "semMailCraft":
      return t("E-mail on the board and cleanups use MailCraft: choose MailCraft as the active provider.");
    case "semConta":
      return t("Choose your personal e-mail account to bring e-mails to the board.");
    case "semTriagem":
      return t("Run the triage on the Mail page so Lumen can bring e-mails and propose cleanups.");
    case "ok":
      return mailCards(board).length === 0 ? t("No e-mail is waiting for you.") : null;
  }
}

/** Dia e hora curtos de uma mensagem. */
export function messageTime(ts: number, now: number = Date.now()): string {
  const date = new Date(ts);
  return new Date(now).toDateString() === date.toDateString()
    ? date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/** "Hoje, 09:24" ou "05/12, 09:24": a data de um e-mail. */
export function mailDate(ts: number, now: number = Date.now()): string {
  const date = new Date(ts);
  const time = date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  if (new Date(now).toDateString() === date.toDateString()) return `Hoje, ${time}`;
  return `${date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}, ${time}`;
}

/** As iniciais de um nome para o círculo do remetente: "Clara Fontes" → "CF". */
export function initials(name: string): string {
  const words = name.replace(/<[^>]*>/g, " ").split(/[\s@._-]+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = words[0][0] ?? "";
  const last = words.length > 1 ? (words[words.length - 1][0] ?? "") : (words[0][1] ?? "");
  return (first + last).toLocaleUpperCase("pt-BR");
}

// ── Resumo e triagem da caixa ──

/** Uma seção do resumo (`## Título` e o que vem abaixo); o texto antes do primeiro título vem com `title: null`. */
export interface SummarySection {
  title: string | null;
  body: string;
}

/** Divide o Markdown do resumo da caixa nas seções dos títulos `##`. */
export function summarySections(markdown: string): SummarySection[] {
  const sections: SummarySection[] = [];
  let current: { title: string | null; lines: string[] } = { title: null, lines: [] };
  const flush = () => {
    const body = current.lines.join("\n").trim();
    if (current.title !== null || body) sections.push({ title: current.title, body });
  };
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const heading = /^#{1,6}\s+(.*\S)\s*$/.exec(line);
    if (heading) {
      flush();
      current = { title: heading[1], lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  flush();
  return sections;
}

/** O rótulo de cada linha da triagem: a categoria "importante" vence; senão, o que o MailCraft recomenda. */
export type TriageTag = "importante" | "revisar" | "manter" | "apagar";

export function triageTag(item: ClassifiedMail): TriageTag {
  if (item.category === "importante") return "importante";
  if (item.recommend === "apagar") return "apagar";
  if (item.recommend === "ler") return "revisar";
  return "manter";
}

export type TriageFilter = "todas" | "importantes" | "revisar";
export const TRIAGE_FILTERS: TriageFilter[] = ["todas", "importantes", "revisar"];

export function triageRows(items: readonly ClassifiedMail[], filter: TriageFilter): ClassifiedMail[] {
  if (filter === "todas") return [...items];
  const want: TriageTag = filter === "importantes" ? "importante" : "revisar";
  return items.filter((i) => triageTag(i) === want);
}

/** O nome de quem mandou: o nome, ou o endereço antes do `@`. */
export function senderName(m: { senderName: string; address: string }): string {
  return m.senderName.trim() || m.address.split("@")[0] || "?";
}

// ── Agentes ──

/** O estado de uma sessão como o painel a mostra: trabalhando, aguardando você, terminou… */
export type SessionStatus = "working" | "waiting" | "ended" | "error" | "idle";

/** Uma sessão de agente como a ilha a conhece, no que o painel precisa para mostrá-la. */
export interface AgentRow {
  /** O id do pill (`integration_claude`, `agent_codex`…). */
  id: string;
  name: string;
  color: string;
  /** O estado do personagem para ela: working, thinking, approval, question, finished, error… */
  state: string;
  /** O último passo que a ilha guardou ("Lê · main.rs"), o que está fazendo agora. */
  doing: string | null;
  /** A última mensagem do agente quando terminou. */
  finalLine: string | null;
  /** "approval" ou "question" quando um cartão da ilha espera o dono. */
  waiting: "approval" | "question" | null;
  /** A ferramenta do cartão que espera (nome, nunca o comando). */
  waitingTool: string | null;
  /** Há uma sessão ou janela que o "Abrir" sabe encontrar. */
  canOpen: boolean;
  /** Nome da pasta do projeto, para o título. */
  folder: string | null;
  /** Os últimos passos da sessão, do mais antigo ao mais novo. */
  activity: string[];
  /** O título da conversa (do Claude Code ou do Codex); sem ele, a pasta. */
  title: string | null;
  /** Precisa de você, perguntou algo, trabalhando ou terminou (session-mood.ts). */
  mood: SessionMood | null;
}

const CLAUDE_DESKTOP_ID = "agent_claude-desktop";
/** Quantos passos a atividade da sessão mostra. */
export const ACTIVITY_STEPS = 6;

function folderName(path: string | null | undefined): string | null {
  if (!path) return null;
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || null;
}

/** O passo em palavras: "Edited {file}" quando é uma edição; senão o texto do passo. */
function stepText(step: string, steps: readonly string[]): string | null {
  if (!isDiffStep(step)) return step;
  const diff = parseDiffStep(step);
  return diff ? t("Edited {file}", { file: diff.filename }) : (lastTextStep(steps) ?? null);
}

function doingOf(task: AgentTask): string | null {
  const last = task.steps[task.steps.length - 1];
  return last === undefined ? null : stepText(last, task.steps);
}

/**
 * O retrato das sessões que a ilha conhece, como o painel as mostra. Serviços e IAs (GitHub, Spotify…)
 * ficam de fora; um pill sem sessão e sem atividade também. Quem espera um cartão da ilha vem com
 * `waiting`. Só dados que a ilha já tem; nada novo é lido.
 */
export function agentRows(tasks: readonly AgentTask[], pending: ApprovalInfo | null, queue: readonly ApprovalInfo[]): AgentRow[] {
  const waitingFor = (id: string): ApprovalInfo | undefined =>
    pending && pending.pillId === id ? pending : queue.find((q) => q.pillId === id);
  const rows: AgentRow[] = [];
  for (const task of tasks) {
    // Serviços e IAs do chat (GitHub, Spotify, Mail…) têm a fonte "n8n"; só os agentes de código têm sessão.
    if (task.source === "n8n") continue;
    const ask = waitingFor(task.id);
    const active = task.state !== "idle" || task.steps.length > 0 || !!task.sessionId || !!ask || !!task.finalLine;
    if (!active) continue;
    rows.push({
      id: task.id,
      name: task.name,
      color: task.color,
      state: ask ? (ask.questions ? "question" : "approval") : task.state,
      doing: doingOf(task),
      finalLine: task.finalLine ?? null,
      waiting: ask ? (ask.questions ? "question" : "approval") : null,
      waitingTool: ask && !ask.questions ? ask.tool || null : null,
      canOpen: !!task.sessionId || task.id === CLAUDE_DESKTOP_ID,
      folder: folderName(task.sessionCwd),
      activity: task.steps.slice(-ACTIVITY_STEPS).map((s) => stepText(s, task.steps)).filter((s): s is string => !!s),
      title: task.track?.title ?? null,
      mood: sessionMood({ state: ask ? (ask.questions ? "question" : "approval") : task.state, waiting: !!ask, track: task.track }),
    });
  }
  return rows;
}

/** O estado do agente em palavras. */
export function stateLabel(state: string): string {
  switch (state) {
    case "working": return t("Working…");
    case "thinking": return t("Thinking…");
    case "searching": return t("Searching…");
    case "approval": return t("Waiting for your approval");
    case "question": return t("Asking you a question");
    case "error": return t("Error");
    case "finished": return t("Finished running");
    case "ratelimit": return t("Rate limit reached");
    case "sleeping": return t("Sleeping");
    default: return t("Idle");
  }
}

/** Trabalhando, aguardando você, terminou, erro ou parado. */
export function sessionStatus(row: Pick<AgentRow, "state" | "waiting">): SessionStatus {
  if (row.waiting) return "waiting";
  switch (row.state) {
    case "working":
    case "thinking":
    case "searching":
      return "working";
    case "approval":
    case "question":
      return "waiting";
    case "finished":
      return "ended";
    case "error":
    case "ratelimit":
      return "error";
    default:
      return "idle";
  }
}

/** A palavra curta do estado, a da lista de sessões. */
export function statusLabel(status: SessionStatus): string {
  switch (status) {
    case "working": return t("Working");
    case "waiting": return t("Waiting");
    case "ended": return t("Ended");
    case "error": return t("Error");
    case "idle": return t("Idle");
  }
}

/** Quem espera o dono primeiro, depois quem está trabalhando, depois o resto; a ordem da ilha dentro de cada grupo. */
export function sortRows(rows: readonly AgentRow[]): AgentRow[] {
  const rank = (r: AgentRow) => (r.waiting ? 0 : r.state === "working" || r.state === "thinking" || r.state === "searching" ? 1 : 2);
  return rows.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map((x) => x.r);
}

export function agentsNote(rows: readonly AgentRow[]): string | null {
  return rows.length === 0 ? t("No agent is working right now. Sessions of Claude Code, Codex and the others show up here as soon as they start.") : null;
}

// ── Ponte com o Rust ──

export type PainelResult<T> = AskResult<T>;

export const PainelBridge = {
  /** A janela da ilha vira a do painel, presa ao topo do monitor; devolve o tamanho da forma. */
  expand: () => ask<BigSize>("painel_expandir"),
  /** O tamanho de novo (o monitor mudou com o painel aberto). */
  size: () => ask<BigSize>("painel_tamanho"),
  /** A ilha já encolheu: a janela volta ao tamanho de sempre. */
  collapse: () => ask<void>("painel_recolher"),
  board: () => ask<KanbanBoard>("painel_board"),
  messages: (card: KanbanCard) => ask<PanelMessages>("painel_messages", { id: card.id }),
  /** A foto ou o áudio de uma mensagem da cópia (só leitura, só com a ponte pessoal); nada é gravado em disco. */
  waMedia: (card: KanbanCard, messageId: string) => ask<PanelMedia>("painel_wa_media", { id: card.id, messageId }),
  /** O mesmo "Aprovar" do Hub: cria o rascunho na ponte e abre o Approval Gate. Nada é enviado daqui. */
  approve: (card: KanbanCard, text: string) => ask<KanbanBoard>("painel_approve", { id: card.id, token: card.moveToken, text }),
  mailState: () => ask<MailState>("painel_mail_state"),
  mailDetail: (card: KanbanCard) => ask<MailBody>("painel_mail_detail", { id: card.id }),
  /** Abre o rascunho de resposta no MailCraft (ou no Outlook). Nada é enviado. */
  mailReply: (card: KanbanCard) => ask<void>("painel_mail_reply", { id: card.id }),
  mailOpen: (card: KanbanCard) => ask<void>("painel_mail_open", { id: card.id }),
  /** Move o e-mail para Excluídos do MailCraft (reversível). */
  mailDelete: (card: KanbanCard) => ask<void>("painel_mail_delete", { id: card.id }),
  mailUndelete: () => ask<void>("painel_mail_desfazer"),
};
