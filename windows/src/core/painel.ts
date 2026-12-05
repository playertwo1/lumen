// O painel grande (clicar no personagem): a parte pura e a ponte com o Rust. A janela (src/painel/)
// desenha o que estas funções projetam; o Rust (src-tauri/src/painel/mod.rs) guarda o estado e só
// atende a janela do painel. O texto de conversa e de e-mail só passa por aqui para a tela
// mostrar, sempre como texto, nunca como HTML.

import { invoke } from "@tauri-apps/api/core";
import { IS_TAURI } from "./bridge";
import { isDiffStep, lastTextStep, parseDiffStep } from "./diff";
import type { KanbanBoard, KanbanCard, KanbanColumn } from "./kanban";
import type { AgentTask, ApprovalInfo } from "./state";
import { t } from "../i18n/i18n";

/** As áreas do painel, na ordem das abas. */
export type PainelArea = "whatsapp" | "email" | "agentes";
export const AREAS: PainelArea[] = ["whatsapp", "email", "agentes"];

/** O que o painel mostra do quadro: conversas e e-mails nas colunas abertas (`is_shown_kind` no Rust). */
const OPEN_COLUMNS: KanbanColumn[] = ["precisa", "afazer", "esperando"];

// ── Percentual da área de trabalho (o Rust faz a conta; aqui o espelho que os testes conferem) ──

/** A fração da área de trabalho que o painel ocupa em cada eixo (src-tauri/src/painel/mod.rs). */
export const PANEL_SHARE = 0.7;

/** O tamanho do painel numa área de trabalho de `work`, como o Rust calcula (70 % de cada lado). */
export function panelSize(work: { width: number; height: number }): { width: number; height: number } {
  return { width: Math.floor(work.width * PANEL_SHARE), height: Math.floor(work.height * PANEL_SHARE) };
}

// ── WhatsApp e e-mail ──

export interface PanelMessage {
  id: string;
  fromMe: boolean;
  /** Quem escreveu (vazio quando é o dono). */
  from: string;
  text: string;
  ts: number;
}

export interface PanelMessages {
  messages: PanelMessage[];
  /** "e mais N mensagens", ou vazio. */
  more: string;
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

// ── Agentes ──

/** `AgentRow` em src-tauri/src/painel/mod.rs. */
export interface AgentRow {
  id: string;
  name: string;
  color: string;
  state: string;
  doing: string | null;
  finalLine: string | null;
  waiting: "approval" | "question" | null;
  waitingTool: string | null;
  canOpen: boolean;
  folder: string | null;
  /** Só na ida (a ilha manda; o Rust guarda e não devolve). */
  sessionId?: string | null;
  cwd?: string | null;
}

const CLAUDE_DESKTOP_ID = "agent_claude-desktop";

function folderName(path: string | null | undefined): string | null {
  if (!path) return null;
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || null;
}

/** "Edited {file}" quando o último passo é uma edição; senão o texto do passo. */
function doingOf(task: AgentTask): string | null {
  const last = task.steps[task.steps.length - 1];
  if (last !== undefined && isDiffStep(last)) {
    const diff = parseDiffStep(last);
    return diff ? t("Edited {file}", { file: diff.filename }) : (lastTextStep(task.steps) ?? null);
  }
  return last ?? null;
}

/**
 * O retrato das sessões que a ilha conhece, como o painel as mostra. Integrações (GitHub, Spotify…)
 * ficam de fora; um pill sem sessão e sem atividade também. Quem espera um cartão da ilha vem com
 * `waiting`. Só dados que a ilha já tem; nada novo é lido.
 */
export function agentRows(tasks: readonly AgentTask[], pending: ApprovalInfo | null, queue: readonly ApprovalInfo[]): AgentRow[] {
  const waitingFor = (id: string): ApprovalInfo | undefined =>
    pending && pending.pillId === id ? pending : queue.find((q) => q.pillId === id);
  const rows: AgentRow[] = [];
  for (const task of tasks) {
    if (task.isIntegration) continue;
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
      sessionId: task.sessionId ?? null,
      cwd: task.sessionCwd ?? null,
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

/** Quem espera o dono primeiro, depois quem está trabalhando, depois o resto; a ordem da ilha dentro de cada grupo. */
export function sortRows(rows: readonly AgentRow[]): AgentRow[] {
  const rank = (r: AgentRow) => (r.waiting ? 0 : r.state === "working" || r.state === "thinking" || r.state === "searching" ? 1 : 2);
  return rows.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map((x) => x.r);
}

export function agentsNote(rows: readonly AgentRow[]): string | null {
  return rows.length === 0 ? t("No agent is working right now. Sessions of Claude Code, Codex and the others show up here as soon as they start.") : null;
}

// ── Ponte com o Rust ──

export type PainelResult<T> = { ok: true; value: T } | { ok: false; error: string };

async function ask<T>(cmd: string, args?: Record<string, unknown>): Promise<PainelResult<T>> {
  if (!IS_TAURI) return { ok: false, error: "Disponível só no aplicativo." };
  try {
    return { ok: true, value: await invoke<T>(cmd, args) };
  } catch (err) {
    return { ok: false, error: typeof err === "string" ? err : "Falha ao falar com o aplicativo." };
  }
}

export const PainelBridge = {
  shown: () => ask<boolean>("painel_shown"),
  close: () => ask<void>("painel_close"),
  board: () => ask<KanbanBoard>("painel_board"),
  messages: (card: KanbanCard) => ask<PanelMessages>("painel_messages", { id: card.id }),
  /** O mesmo "Aprovar" do Hub: cria o rascunho na ponte e abre o Approval Gate. Nada é enviado daqui. */
  approve: (card: KanbanCard, text: string) => ask<KanbanBoard>("painel_approve", { id: card.id, token: card.moveToken, text }),
  mailState: () => ask<MailState>("painel_mail_state"),
  mailDetail: (card: KanbanCard) => ask<MailBody>("painel_mail_detail", { id: card.id }),
  mailReply: (card: KanbanCard) => ask<void>("painel_mail_reply", { id: card.id }),
  mailOpen: (card: KanbanCard) => ask<void>("painel_mail_open", { id: card.id }),
  agents: () => ask<AgentRow[]>("painel_agentes"),
  openAgent: (row: AgentRow) => ask<boolean>("painel_agente_abrir", { id: row.id }),
  /** Pede à ilha que abra o cartão que espera o dono; quem aprova é o clique lá. */
  showCard: (row: AgentRow) => ask<void>("painel_agente_cartao", { id: row.id }),
  /** Da ilha: o retrato das sessões, enquanto o painel está à mostra. */
  publish: (rows: AgentRow[]) => ask<void>("painel_agentes_publicar", { rows }),
  /** Do clique no personagem, na ilha. */
  toggle: () => ask<void>("painel_toggle"),
};
