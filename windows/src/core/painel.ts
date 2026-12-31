// O painel grande (clicar no personagem): a parte pura e a ponte com o Rust. A própria ilha cresce
// e desenha o painel (src/painel/painel.ts); este arquivo guarda o que se projeta dos dados (as
// conversas, os e-mails, a triagem, as sessões dos agentes) e as chamadas aos comandos do Rust
// (src-tauri/src/painel/mod.rs, mail/painel.rs). O texto de conversa e de e-mail só passa por aqui
// para a tela mostrar, sempre como texto, nunca como HTML.

import type { AsyncPaneState } from "./async-pane";
import { ask, type AskResult } from "./ask";
import { isDiffStep, lastTextStep, parseDiffStep } from "./diff";
import {
  isSessionCard,
  type KanbanBoard,
  type KanbanCard,
  type KanbanColumn,
} from "./kanban";
import type { Proposta } from "./aba-github";
import type { OrbitActionResult, OrbitCard } from "./orbit";
import type { ClassifiedMail, MailCardData, MailMessage } from "./mail";
import type { WaConversation, WaIslandView, WaMessage } from "./whatsapp";
import type { AgentTask, ApprovalInfo } from "./state";
import { sessionMood, type SessionMood } from "./session-mood";
import { t, weekdayShort } from "../i18n/runtime";

/** As áreas do painel, na ordem das abas: Meu dia, Conversas, E-mails, Agentes e GitHub. */
export type PainelArea =
  | "dia"
  | "quadro"
  | "whatsapp"
  | "email"
  | "agentes"
  | "github";
export const AREAS: PainelArea[] = [
  "dia",
  "quadro",
  "whatsapp",
  "email",
  "agentes",
  "github",
];

/** O que o painel mostra do quadro: conversas, e-mails e sessões delegadas nas colunas abertas (`is_shown_kind` no Rust). */
export const OPEN_COLUMNS: KanbanColumn[] = ["precisa", "afazer", "esperando"];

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

/**
 * O tamanho da forma numa área de trabalho de `monitor` px lógicos (o monitor sem a barra de tarefas;
 * no navegador de desenvolvimento, sem Rust, a janela). O app usa `island::big_size`, a mesma conta.
 */
export function bigShape(monitor: { width: number; height: number }): {
  w: number;
  h: number;
} {
  return {
    w: Math.round(monitor.width * BIG_W_SHARE),
    h: Math.round(monitor.height * BIG_H_SHARE),
  };
}

// ── WhatsApp e e-mail ──

export interface PanelMessage {
  id: string;
  fromMe: boolean;
  /** Quem escreveu (vazio quando é o dono). */
  from: string;
  text: string;
  ts: number;
  /** "image", "sticker", "audio", "voice", "video" ou "document" quando há mídia; vazio senão. */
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
  /** Por que falhou, nas palavras do Rust. */
  error?: string;
  /** Se o pedido veio de um clique do usuário (não de carga automática em segundo plano). */
  userInitiated?: boolean;
}

/** Revoga todos os object URLs e esvazia o cache (o painel escondido não guarda mídia). */
export function dropMedia(cache: Map<string, MediaEntry>): void {
  for (const entry of cache.values())
    if (entry.url) URL.revokeObjectURL(entry.url);
  cache.clear();
}

export function mediaUrl(media: PanelMedia): string {
  const bin = atob(media.base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: media.mime }));
}

// ── Conversas ao vivo: a lista com todas, a conversa aberta, o estilo do WhatsApp ──

/** Uma linha da lista de conversas (`ChatRow` em src-tauri/src/whatsapp/mod.rs). */
export interface PanelChatRow {
  id: string;
  name: string;
  isGroup: boolean;
  lastActivity: number;
  unread: number;
  /** A última mensagem conhecida, para a prévia. */
  last: WaMessage | null;
}

/** A conversa aberta (`ConversationView` no Rust): as últimas mensagens, as mais antigas primeiro. */
export interface PanelConversation {
  id: string;
  name: string;
  isGroup: boolean;
  messages: WaMessage[];
}

/** A conversa ao vivo aberta é lida de novo neste intervalo, só com o painel à mostra nela (ms). */
export const LIVE_CHAT_MS = 5_000;
/** Quantas mensagens da conversa aberta aparecem. */
export const LIVE_MESSAGES = 50;

/** Minúsculas e sem acento, para a busca por nome. */
export function foldSearch(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR")
    .trim();
}

/** A mais recente primeiro; empate pelo nome, para a ordem não pular entre leituras. */
export function sortChats(rows: readonly PanelChatRow[]): PanelChatRow[] {
  return [...rows].sort(
    (a, b) =>
      b.lastActivity - a.lastActivity ||
      a.name.localeCompare(b.name, "pt-BR") ||
      a.id.localeCompare(b.id),
  );
}

/** Verifica se o termo de busca aparece em algum campo de texto (sem acento nem maiúsculas) ou nos dígitos de um identificador. */
export function matchesSearch(
  query: string,
  fields: readonly (string | null | undefined)[],
  digitsTarget?: string,
): boolean {
  const q = foldSearch(query);
  if (!q) return true;
  for (const field of fields) {
    if (field && foldSearch(field).includes(q)) return true;
  }
  if (digitsTarget) {
    const digits = q.replace(/\D/g, "");
    if (digits.length >= 3 && digitsTarget.split("@")[0].includes(digits))
      return true;
  }
  return false;
}

/** A busca do topo da lista: filtra pelo nome, pela última mensagem ou pelos dígitos do número. */
export function filterChats(
  rows: readonly PanelChatRow[],
  query: string,
): PanelChatRow[] {
  if (!foldSearch(query)) return [...rows];
  return rows.filter((r) => matchesSearch(query, [r.name, r.last?.text], r.id));
}

/** Filtra cartões de conversa do quadro por título, resumo e rascunho. */
export function filterCards(
  cards: readonly KanbanCard[],
  query: string,
): KanbanCard[] {
  if (!foldSearch(query)) return [...cards];
  return cards.filter((c) =>
    matchesSearch(query, [c.title, c.summary, c.draft]),
  );
}

/** Filtra itens de e-mail por remetente, assunto e etiqueta da triagem. */
export function filterMailItems<
  T extends { sender: string; subject: string; tag: TriageTag | null },
>(
  items: readonly T[],
  query: string,
  tagLabel: (tag: TriageTag) => string,
): T[] {
  if (!foldSearch(query)) return [...items];
  return items.filter((x) =>
    matchesSearch(query, [
      x.sender,
      x.subject,
      x.tag ? tagLabel(x.tag) : null,
      x.tag,
    ]),
  );
}

/** As conversas que o cartão pequeno já tinha (`view.conversations`) no formato da lista, para quando a lista do gateway não vem. */
export function rowsFromView(
  conversations: readonly WaConversation[],
): PanelChatRow[] {
  return conversations.map((c) => ({
    id: c.id,
    name: c.name,
    isGroup: c.isGroup,
    lastActivity: c.lastActivity,
    unread: c.unread,
    last: c.messages[c.messages.length - 1] ?? null,
  }));
}

/**
 * A lista do gateway com o que o cartão pequeno já recebeu pelo webhook: se a conversa dele é mais
 * nova (mensagem que chegou depois da última leitura), vale a dele; conversa que a lista ainda não tem entra.
 */
export function mergeLive(
  rows: readonly PanelChatRow[],
  conversations: readonly WaConversation[],
): PanelChatRow[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const c of conversations) {
    const fresh = rowsFromView([c])[0];
    const old = byId.get(c.id);
    if (!old) byId.set(c.id, fresh);
    else if (fresh.lastActivity >= old.lastActivity)
      byId.set(c.id, {
        ...old,
        unread: fresh.unread,
        lastActivity: fresh.lastActivity,
        last: fresh.last ?? old.last,
      });
    else byId.set(c.id, { ...old, unread: fresh.unread });
  }
  return [...byId.values()];
}

/** As mensagens de duas leituras juntas, sem repetir o id, as mais antigas primeiro, as últimas `keep`. */
export function mergeMessages(
  a: readonly WaMessage[],
  b: readonly WaMessage[],
  keep: number,
): WaMessage[] {
  const byId = new Map<string, WaMessage>();
  for (const m of [...a, ...b]) byId.set(m.id, byId.get(m.id) ?? m);
  return [...byId.values()].sort((x, y) => x.date - y.date).slice(-keep);
}

/** O dia local de um instante, "2026-12-09": a chave do separador de data. */
export function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function startOfDay(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Dias inteiros entre `ts` e `now` (0 = hoje, 1 = ontem), pelo calendário local. */
export function daysAgo(ts: number, now: number = Date.now()): number {
  return Math.round((startOfDay(now) - startOfDay(ts)) / 86_400_000);
}

/** "Hoje", "Ontem", o dia da semana (até 6 dias atrás) ou "05/12/2026": o separador de data da conversa. */
export function dayLabel(ts: number, now: number = Date.now()): string {
  const ago = daysAgo(ts, now);
  if (ago <= 0) return t("Today");
  if (ago === 1) return t("Yesterday");
  if (ago < 7) return weekdayShort(new Date(ts).getDay());
  return new Date(ts).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

/** A hora da linha da lista: "14:32" hoje, "Ontem", o dia da semana ou "05/12/26". */
export function chatTime(ts: number, now: number = Date.now()): string {
  if (!ts) return "";
  const ago = daysAgo(ts, now);
  if (ago <= 0) return clock(ts);
  if (ago === 1) return t("Yesterday");
  if (ago < 7) return weekdayShort(new Date(ts).getDay());
  return new Date(ts).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
  });
}

/** "14:32": a hora dentro da bolha. */
export function clock(ts: number): string {
  return new Date(ts).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export interface DayGroup {
  key: string;
  label: string;
  messages: WaMessage[];
}

/** As mensagens (as mais antigas primeiro) agrupadas por dia, cada grupo com o seu separador. */
export function groupByDay(
  messages: readonly WaMessage[],
  now: number = Date.now(),
): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const m of messages) {
    const key = dayKey(m.date);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.messages.push(m);
    else groups.push({ key, label: dayLabel(m.date, now), messages: [m] });
  }
  return groups;
}

/** Em grupo, a mensagem de outra pessoa mostra o nome de quem escreveu, só quando muda o autor em sequência. */
export function showsAuthor(
  messages: readonly WaMessage[],
  index: number,
  isGroup: boolean,
): boolean {
  const m = messages[index];
  if (!isGroup || m.fromMe) return false;
  const before = messages[index - 1];
  return (
    !before ||
    before.fromMe ||
    before.sender !== m.sender ||
    dayKey(before.date) !== dayKey(m.date)
  );
}

/** Uma cor estável para o nome de quem escreve no grupo (a mesma pessoa, a mesma cor). */
export function authorHue(sender: string): number {
  let h = 0;
  for (let i = 0; i < sender.length; i++)
    h = (h * 31 + sender.charCodeAt(i)) >>> 0;
  return h % 360;
}

/** Foto, figurinha, áudio, vídeo e documento aparecem na conversa; o resto fica como rótulo. */
export function liveMediaKind(
  m: WaMessage,
): "image" | "sticker" | "audio" | "voice" | "video" | "document" | null {
  const k = m.media.kind;
  return k === "image" ||
    k === "sticker" ||
    k === "audio" ||
    k === "voice" ||
    k === "video" ||
    k === "document"
    ? k
    : null;
}

/** A conversa ao vivo no formato que o desenho da conversa usa (as de `view.conversations` já têm todos os campos). */
export function asConversation(
  c: PanelConversation | WaConversation,
): PanelConversation {
  return { id: c.id, name: c.name, isGroup: c.isGroup, messages: c.messages };
}

/** Um valor devolvido pelo Rust que é uma lista de conversas de verdade (um comando que não respondeu devolve nada). */
export function isChatList(value: unknown): value is PanelChatRow[] {
  return (
    Array.isArray(value) &&
    value.every(
      (r) => r && typeof r.id === "string" && typeof r.name === "string",
    )
  );
}

export function isConversation(value: unknown): value is PanelConversation {
  const v = value as PanelConversation | null | undefined;
  return !!v && typeof v.id === "string" && Array.isArray(v.messages);
}

export interface MailBody {
  text: string;
  attachments: string[];
}

export type MailState = "ok" | "semMailCraft" | "semConta" | "semTriagem";

export function whatsappCards(board: KanbanBoard | null): KanbanCard[] {
  return (board?.cards ?? []).filter(
    (c) => c.kind === "conversa" && OPEN_COLUMNS.includes(c.column),
  );
}

export function mailCards(board: KanbanBoard | null): KanbanCard[] {
  return (board?.cards ?? []).filter(
    (c) => c.kind === "email" && c.mail && OPEN_COLUMNS.includes(c.column),
  );
}

/**
 * As conversas que o cartão pequeno do WhatsApp lista (`view.conversations`, na ordem dele, lidas ou
 * não), menos as que já têm cartão no quadro (o cartão traz o rascunho e aparece uma vez só). Vale com
 * ou sem ligação; só some com o WhatsApp desligado, quando o cartão pequeno também não aparece.
 */
export function liveChats(
  view: WaIslandView | null | undefined,
  cards: readonly KanbanCard[],
): WaConversation[] {
  if (!view?.on) return [];
  const known = new Set(
    cards.map((c) => c.title.trim().toLocaleLowerCase("pt-BR")),
  );
  return view.conversations.filter(
    (c) => !known.has(c.name.trim().toLocaleLowerCase("pt-BR")),
  );
}

/** O aviso quando a ligação do WhatsApp não está conectada (as conversas e o Enviar ficam por conta dele). */
export function whatsappLinkWarning(
  view: WaIslandView | null | undefined,
): string | null {
  if (!view?.on || view.link.state === "connected") return null;
  return "O WhatsApp está desconectado: estas mensagens podem estar desatualizadas.";
}

/**
 * Os e-mails não lidos da caixa (o que a pílula "E-mail · N não lidos" conta) que ainda não têm
 * cartão no quadro, do mais novo ao mais antigo.
 */
export function unreadMails(
  data: Partial<MailCardData> | null | undefined,
  cards: readonly KanbanCard[],
): MailMessage[] {
  const messages = Array.isArray(data?.messages) ? data.messages : [];
  const key = (sender: string, subject: string) =>
    `${sender.trim().toLocaleLowerCase("pt-BR")}\n${subject.trim().toLocaleLowerCase("pt-BR")}`;
  const known = new Set(
    cards.flatMap((c) => (c.mail ? [key(c.mail.sender, c.mail.subject)] : [])),
  );
  return messages
    .filter(
      (m) =>
        m.unread &&
        !known.has(key(m.senderName, m.subject)) &&
        !known.has(key(m.address, m.subject)),
    )
    .sort((a, b) => b.date - a.date);
}

/** O id de lista de uma conversa ou e-mail que vem da ligação ao vivo, e não do quadro. */
export const LIVE_PREFIX = "live:";

/** A frase de "desligado" da área de WhatsApp, ou `null` quando há conversas ou a cópia está aberta. */
export function whatsappNote(board: KanbanBoard | null): string | null {
  if (!board) return null;
  if (!board.available)
    return t(
      "Turn on “Read my personal WhatsApp” in Settings to see your conversations here.",
    );
  if (whatsappCards(board).length === 0)
    return t("No conversation is waiting for you.");
  return null;
}

/** A frase da área de e-mail quando não há e-mails, e por quê. `null` quando tudo está certo. */
export function mailAreaNote(
  state: MailState | null,
  board: KanbanBoard | null,
): string | null {
  switch (state) {
    case null:
      return null;
    case "semMailCraft":
      return t(
        "E-mail on the board and cleanups use connected accounts (Outlook/Gmail) or MailCraft: choose one of them as the active provider.",
      );
    case "semConta":
      return t(
        "Choose your personal e-mail account to bring e-mails to the board.",
      );
    case "semTriagem":
      return t(
        "Run the triage on the Mail page so Lumen can bring e-mails and propose cleanups.",
      );
    case "ok":
      return mailCards(board).length === 0
        ? t("No e-mail is waiting for you.")
        : null;
  }
}

/** Dia e hora curtos de uma mensagem. */
export function messageTime(ts: number, now: number = Date.now()): string {
  const date = new Date(ts);
  return new Date(now).toDateString() === date.toDateString()
    ? date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
}

/** "Hoje, 09:24" ou "05/12, 09:24": a data de um e-mail. */
export function mailDate(ts: number, now: number = Date.now()): string {
  const date = new Date(ts);
  const time = date.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (new Date(now).toDateString() === date.toDateString())
    return `Hoje, ${time}`;
  return `${date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}, ${time}`;
}

/** As iniciais de um nome para o círculo do remetente: "Clara Fontes" → "CF". */
export function initials(name: string): string {
  const words = name
    .replace(/<[^>]*>/g, " ")
    .split(/[\s@._-]+/)
    .filter(Boolean);
  if (words.length === 0) return "?";
  const first = words[0][0] ?? "";
  const last =
    words.length > 1 ? (words[words.length - 1][0] ?? "") : (words[0][1] ?? "");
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
  let current: { title: string | null; lines: string[] } = {
    title: null,
    lines: [],
  };
  const flush = () => {
    const body = current.lines.join("\n").trim();
    if (current.title !== null || body)
      sections.push({ title: current.title, body });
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
export const TRIAGE_FILTERS: TriageFilter[] = [
  "todas",
  "importantes",
  "revisar",
];

export function triageRows(
  items: readonly ClassifiedMail[],
  filter: TriageFilter,
): ClassifiedMail[] {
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
  /** A hora (ms) em que a ilha recebeu cada passo de `activity`; null quando ela não sabe. */
  activityTimes: (number | null)[];
  /** A hora (ms) em que a ilha viu o turno terminar, se terminou. */
  endedAt: number | null;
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
  return diff
    ? t("Edited {file}", { file: diff.filename })
    : (lastTextStep(steps) ?? null);
}

/** Os últimos passos em palavras, cada um com a hora em que a ilha o recebeu (null sem hora alinhada). */
function activityOf(task: AgentTask): { text: string; at: number | null }[] {
  const times =
    task.stepTimes && task.stepTimes.length === task.steps.length
      ? task.stepTimes
      : null;
  const from = Math.max(0, task.steps.length - ACTIVITY_STEPS);
  const out: { text: string; at: number | null }[] = [];
  for (let i = from; i < task.steps.length; i++) {
    const text = stepText(task.steps[i], task.steps);
    if (text) out.push({ text, at: times ? times[i] : null });
  }
  return out;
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
export function agentRows(
  tasks: readonly AgentTask[],
  pending: ApprovalInfo | null,
  queue: readonly ApprovalInfo[],
): AgentRow[] {
  const waitingFor = (id: string): ApprovalInfo | undefined =>
    pending && pending.pillId === id
      ? pending
      : queue.find((q) => q.pillId === id);
  const rows: AgentRow[] = [];
  for (const task of tasks) {
    // Serviços e IAs do chat (GitHub, Spotify, Mail…) têm a fonte "n8n"; só os agentes de código têm sessão.
    if (task.source === "n8n") continue;
    const ask = waitingFor(task.id);
    const active =
      task.state !== "idle" ||
      task.steps.length > 0 ||
      !!task.sessionId ||
      !!ask ||
      !!task.finalLine;
    if (!active) continue;
    const activity = activityOf(task);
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
      activity: activity.map((a) => a.text),
      activityTimes: activity.map((a) => a.at),
      endedAt: task.track?.turnEndAt ?? null,
      title: task.track?.title ?? null,
      mood: sessionMood({
        state: ask ? (ask.questions ? "question" : "approval") : task.state,
        waiting: !!ask,
        track: task.track,
      }),
    });
  }
  return rows;
}

/** O estado do agente em palavras. */
export function stateLabel(state: string): string {
  switch (state) {
    case "working":
      return t("Working…");
    case "thinking":
      return t("Thinking…");
    case "searching":
      return t("Searching…");
    case "approval":
      return t("Waiting for your approval");
    case "question":
      return t("Asking you a question");
    case "error":
      return t("Error");
    case "finished":
      return t("Finished running");
    case "ratelimit":
      return t("Rate limit reached");
    case "sleeping":
      return t("Sleeping");
    default:
      return t("Idle");
  }
}

/** Trabalhando, aguardando você, terminou, erro ou parado. */
export function sessionStatus(
  row: Pick<AgentRow, "state" | "waiting">,
): SessionStatus {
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
    case "working":
      return t("Working");
    case "waiting":
      return t("Waiting");
    case "ended":
      return t("Ended");
    case "error":
      return t("Error");
    case "idle":
      return t("Idle");
  }
}

/** Quem espera o dono primeiro, depois quem está trabalhando, depois o resto; a ordem da ilha dentro de cada grupo. */
export function sortRows(rows: readonly AgentRow[]): AgentRow[] {
  const rank = (r: AgentRow) =>
    r.waiting
      ? 0
      : r.state === "working" ||
          r.state === "thinking" ||
          r.state === "searching"
        ? 1
        : 2;
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i)
    .map((x) => x.r);
}

export function agentsNote(rows: readonly AgentRow[]): string | null {
  return rows.length === 0
    ? t(
        "No agent is working right now. Sessions of Claude Code, Codex and the others show up here as soon as they start.",
      )
    : null;
}

// ── Ponte com o Rust ──

// ── A ilha grande: a faixa Hoje, e as listas de conversas e e-mails ──

/** Os grupos de data da caixa de entrada: hoje, ontem, esta semana (até 6 dias atrás) e o resto. */
export type MailGroupId = "hoje" | "ontem" | "semana" | "antigas";
const MAIL_GROUP_ORDER: MailGroupId[] = ["hoje", "ontem", "semana", "antigas"];

export function mailGroup(ts: number, now: number = Date.now()): MailGroupId {
  const ago = daysAgo(ts, now);
  if (ago <= 0) return "hoje";
  if (ago === 1) return "ontem";
  return ago < 7 ? "semana" : "antigas";
}

/** O nome do grupo de e-mails na lista. */
export function mailGroupLabel(id: MailGroupId): string {
  switch (id) {
    case "hoje":
      return t("Today");
    case "ontem":
      return t("Yesterday");
    case "semana":
      return t("This week");
    case "antigas":
      return t("Older");
  }
}

export interface MailGroup<T> {
  id: MailGroupId;
  items: T[];
}

/** Os itens do mais novo ao mais antigo, agrupados pelo grupo de data; só saem os grupos que têm algum item. */
export function groupMails<T>(
  items: readonly T[],
  at: (item: T) => number,
  now: number = Date.now(),
): MailGroup<T>[] {
  const groups: MailGroup<T>[] = MAIL_GROUP_ORDER.map((id) => ({
    id,
    items: [],
  }));
  for (const item of [...items].sort((a, b) => at(b) - at(a))) {
    groups[MAIL_GROUP_ORDER.indexOf(mailGroup(at(item), now))].items.push(item);
  }
  return groups.filter((g) => g.items.length > 0);
}

/** Os itens (na ordem dada) com o separador do dia de cada um: o mesmo corte de `groupByDay`, para qualquer item com hora. */
export function groupByDayAt<T>(
  items: readonly T[],
  at: (item: T) => number,
  now: number = Date.now(),
): { key: string; label: string; items: T[] }[] {
  const groups: { key: string; label: string; items: T[] }[] = [];
  for (const item of items) {
    const key = dayKey(at(item));
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, label: dayLabel(at(item), now), items: [item] });
  }
  return groups;
}

/** O filtro da lista de e-mails: todos, só os não lidos, ou as etiquetas da triagem (importantes e revisar). */
export type MailFilter = "todas" | "naoLidas" | "importantes" | "revisar";
export const MAIL_FILTERS: MailFilter[] = [
  "todas",
  "naoLidas",
  "importantes",
  "revisar",
];

/** Se um e-mail passa pelo filtro: `unread` é a leitura da caixa, `tag` a etiqueta da triagem (ou null). */
export function keepMail(
  filter: MailFilter,
  unread: boolean,
  tag: TriageTag | null,
): boolean {
  switch (filter) {
    case "todas":
      return true;
    case "naoLidas":
      return unread;
    case "importantes":
      return tag === "importante";
    case "revisar":
      return tag === "revisar";
  }
}

/** A chave que liga um e-mail do quadro ou da caixa à linha da triagem (remetente e assunto, sem maiúsculas). */
export function mailKey(sender: string, subject: string): string {
  return `${sender.trim().toLocaleLowerCase("pt-BR")}\n${subject.trim().toLocaleLowerCase("pt-BR")}`;
}

/** A etiqueta da triagem de cada e-mail, pela chave de `mailKey`. */
export function tagsByMail(
  items: readonly ClassifiedMail[],
): Map<string, TriageTag> {
  return new Map(
    items.map((item) => [
      mailKey(senderName(item.message), item.message.subject),
      triageTag(item),
    ]),
  );
}

/** Os contadores da faixa Hoje: conversas esperando você (cartões que pedem resposta e não lidas da ligação), e-mails não lidos, agentes que precisam de você e tarefas de hoje (atrasadas e de hoje). */
export interface HojeCounts {
  conversas: number;
  emails: number;
  agentes: number;
  tarefas: number;
}

export function hojeCounts(
  waiting: number,
  unreadChats: number,
  unreadMails: number,
  needing: number,
  tasks = 0,
  working = 0,
): HojeCounts {
  return {
    conversas: waiting + unreadChats,
    emails: unreadMails,
    agentes: needing + working,
    tarefas: tasks,
  };
}

/** Os dados lidos em fundo pelo painel, usados para calcular a assinatura de cada aba. */
export interface TabSignatureData {
  board: KanbanBoard | null;
  boardStatus?: AsyncPaneState<KanbanBoard>["status"];
  boardError?: string;
  mailState: MailState | null;
  proposals: readonly Proposta[];
  quadroError?: string;
}

/**
 * Assinatura do que a aba ativa desenha a partir da leitura de fundo (`refresh`).
 * Mudanças que só afetam outra aba não alteram esta assinatura e não reconstroem o corpo da aba ativa.
 */
export function tabRenderSignature(
  area: PainelArea,
  data: TabSignatureData,
): string {
  switch (area) {
    case "dia":
      return JSON.stringify(["dia", data.board, data.proposals]);
    case "quadro":
      return JSON.stringify([
        "quadro",
        data.boardStatus ?? (data.board ? "ready" : "loading"),
        data.boardError ?? "",
        data.board,
        data.quadroError ?? "",
      ]);
    case "whatsapp":
      return JSON.stringify([
        "whatsapp",
        data.board
          ? {
              available: data.board.available,
              cards: whatsappCards(data.board),
            }
          : null,
      ]);
    case "email":
      return JSON.stringify(["email", data.mailState, mailCards(data.board)]);
    case "agentes":
      return JSON.stringify([
        "agentes",
        (data.board?.cards ?? []).filter(
          (c) => isSessionCard(c) && OPEN_COLUMNS.includes(c.column),
        ),
      ]);
    case "github":
      return JSON.stringify(["github", data.proposals]);
  }
}

/** Assinatura dos contadores das abas no cabeçalho: quando só ela muda, basta redesenhar as abas. */
export function headerBadgeSignature(counts: HojeCounts, github = 0): string {
  return `${counts.tarefas}|${counts.conversas}|${counts.emails}|${counts.agentes}|${github}`;
}

/** Rótulo acessível do contador da aba Agentes: informa quantos aguardam e quantos trabalham. */
export function agentsTabLabel(needing: number, working: number): string {
  if (needing > 0 && working > 0)
    return t("{waiting} waiting, {working} working", {
      waiting: String(needing),
      working: String(working),
    });
  if (needing > 0) return `${needing} ${t("Agents waiting")}`;
  if (working > 0) return `${working} ${t("Agents working")}`;
  return "";
}

function normAgentText(value: string | null | undefined): string {
  return (value ?? "").trim().toLocaleLowerCase("pt-BR");
}

function sameAgentName(rowName: string, cardAgent: string): boolean {
  const a = normAgentText(rowName);
  const b = normAgentText(cardAgent);
  if (!a || !b) return false;
  return a === b || a.startsWith(b) || b.startsWith(a);
}

/** Encontra a sessão ativa correspondente a um cartão `sessao` do quadro, ou `null` se não estiver em execução. */
export function matchSessionCard(
  card: KanbanCard,
  rows: readonly AgentRow[],
): AgentRow | null {
  const byId = rows.find((r) => r.id === card.id);
  if (byId) return byId;
  const parts = card.title.split(" · ").map((s) => s.trim());
  const full = normAgentText(card.title);
  if (parts.length >= 2) {
    const [agentPart, ...rest] = parts;
    const projectPart = normAgentText(rest.join(" · "));
    const exact = rows.find(
      (r) =>
        sameAgentName(r.name, agentPart) &&
        normAgentText(r.folder) === projectPart,
    );
    if (exact) return exact;
    return (
      rows.find(
        (r) =>
          (projectPart && normAgentText(r.folder) === projectPart) ||
          normAgentText(r.title) === full,
      ) ?? null
    );
  }
  return (
    rows.find(
      (r) =>
        normAgentText(r.title) === full ||
        normAgentText(r.folder) === full ||
        sameAgentName(r.name, card.title),
    ) ?? null
  );
}

export type PainelResult<T> = AskResult<T>;

export const PainelBridge = {
  /** A janela da ilha vira a do painel, presa ao topo do monitor; devolve o tamanho da forma. */
  expand: () => ask<BigSize>("painel_expandir"),
  /** O tamanho de novo (o monitor mudou com o painel aberto). */
  size: () => ask<BigSize>("painel_tamanho"),
  /** A ilha já encolheu: a janela volta ao tamanho de sempre. */
  collapse: () => ask<void>("painel_recolher"),
  board: () => ask<KanbanBoard>("painel_board"),
  messages: (card: KanbanCard) =>
    ask<PanelMessages>("painel_messages", { id: card.id }),
  /** A foto ou o áudio de uma mensagem da cópia (só leitura, só com a ponte pessoal); nada é gravado em disco. */
  waMedia: (card: KanbanCard, messageId: string) =>
    ask<PanelMedia>("painel_wa_media", { id: card.id, messageId }),
  /** Todas as conversas do WhatsApp (até 100), da ligação ao vivo. */
  waChats: () => ask<PanelChatRow[]>("painel_wa_chats"),
  /** A conversa ao vivo, lida de novo do gateway (as últimas 50 mensagens). */
  waConversation: (chat: string) =>
    ask<PanelConversation>("painel_wa_conversation", { chat }),
  /** A foto ou o áudio de uma mensagem da conversa ao vivo (só leitura); o chat e o tipo vêm da caixa do Rust. */
  waLiveMedia: (chat: string, messageId: string) =>
    ask<PanelMedia>("painel_wa_live_media", { chat, messageId }),
  /** A foto de perfil de uma conversa da lista, ou null. */
  waAvatar: (chat: string) =>
    ask<PanelMedia | null>("painel_wa_avatar", { chat }),
  /** "Salvar como" de um documento (só no clique): false quando o dono cancela. */
  waSaveDocument: (from: { chat?: string; card?: string }, messageId: string) =>
    ask<boolean>("painel_wa_save_document", { ...from, messageId }),
  /** "Gerar resposta": só o texto sugerido; nada é enviado. */
  waGenerate: (chat: string) => ask<string>("painel_wa_generate", { chat }),
  /** O mesmo "Aprovar" do Hub: cria o rascunho na ponte e abre o Approval Gate. Nada é enviado daqui. */
  approve: (card: KanbanCard, text: string) =>
    ask<KanbanBoard>("painel_approve", {
      id: card.id,
      token: card.moveToken,
      text,
    }),
  /** "Mover para…" na aba Quadro: o mesmo token de uso único do Hub; devolve o quadro com os tokens novos. */
  move: (card: KanbanCard, to: KanbanColumn) =>
    ask<KanbanBoard>("painel_move", { id: card.id, token: card.moveToken, to }),
  /** As pendências do Orbit com data, hora e token de uso único (só a ilha pede). */
  orbitCards: () => ask<OrbitCard[]>("painel_orbit_cards"),
  /** "Concluir" um cartão do Orbit: o clique de aprovação da M1 e a gravação pelo MCP dele. */
  orbitComplete: (card: OrbitCard) =>
    ask<OrbitActionResult>("painel_orbit_complete", {
      id: card.id,
      token: card.moveToken,
    }),
  /** "Salvar prazo" de um cartão do Orbit; data vazia tira o prazo. */
  orbitReschedule: (card: OrbitCard, dueOn: string, dueTime: string) =>
    ask<OrbitActionResult>("painel_orbit_reschedule", {
      id: card.id,
      token: card.moveToken,
      dueOn: dueOn || null,
      dueTime: dueOn ? dueTime || null : null,
    }),
  mailState: () => ask<MailState>("painel_mail_state"),
  mailDetail: (card: KanbanCard) =>
    ask<MailBody>("painel_mail_detail", { id: card.id }),
  /** Abre o rascunho de resposta no MailCraft (ou no Outlook). Nada é enviado. */
  mailReply: (card: KanbanCard) =>
    ask<void>("painel_mail_reply", { id: card.id }),
  mailOpen: (card: KanbanCard) =>
    ask<void>("painel_mail_open", { id: card.id }),
  /** Move o e-mail para Excluídos do MailCraft (reversível). */
  mailDelete: (card: KanbanCard) =>
    ask<void>("painel_mail_delete", { id: card.id }),
  mailUndelete: () => ask<void>("painel_mail_desfazer"),
};
