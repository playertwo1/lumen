// O kanban das conversas (J2.3): a parte pura. A página do Hub (hub/pages/kanban.ts) desenha o que
// estas funções projetam. O estado do cartão e o token de uso único são do Rust
// (src-tauri/src/whatsapp/kanban.rs); aqui só se agrupa, se rotula e se chama o comando, sem DOM.
// O texto das conversas só passa por aqui para a tela mostrar, sempre como texto, nunca como HTML.

import { invoke } from "@tauri-apps/api/core";
import { IS_TAURI } from "./bridge";
import { t } from "../i18n/i18n";

export type KanbanColumn = "precisa" | "afazer" | "esperando" | "feito" | "nao";

/** A ordem das colunas na tela. */
export const COLUMN_ORDER: KanbanColumn[] = ["precisa", "afazer", "esperando", "feito", "nao"];

/** Conversa na parte A; tarefa e promessa chegam depois e já têm o seu tipo. */
export type KanbanKind = "conversa" | "tarefa" | "promessa";

export type KanbanStatus = "ready" | "stale" | "expired" | "pending" | "noQuota" | "noBrain";

/** Um pedaço do resumo: texto, citação conferida (`[1]`) ou citação não verificada (J2.7). */
export type SummaryPart =
  | { kind: "text"; text: string }
  | { kind: "cite"; number: number }
  | { kind: "unverified" };

/** A mensagem a que uma citação conferida aponta. */
export interface CardSource {
  number: number;
  messageId: string;
  /** Quem escreveu (vazio quando é o dono). */
  from: string;
  fromMe: boolean;
  text: string;
  ts: number;
}

/** O recibo do "Aprovar": hora e id do rascunho na ponte, nunca texto. */
export interface KanbanReceipt {
  ts: number;
  draftId: string;
}

/** `Card` em src-tauri/src/whatsapp/kanban.rs. */
export interface KanbanCard {
  id: string;
  kind: KanbanKind;
  column: KanbanColumn;
  title: string;
  group: boolean;
  summary: string | null;
  summaryParts: SummaryPart[];
  sources: CardSource[];
  draft: string | null;
  /** Até quando o rascunho do Lumen vale (ms). */
  draftExpiresAt: number | null;
  receipt: KanbanReceipt | null;
  /** Hora (ms) da última mensagem. */
  lastTs: number;
  status: KanbanStatus;
  /** De uso único: o Rust troca por um novo a cada visão do quadro. */
  moveToken: string;
}

/** `Board` em src-tauri/src/whatsapp/kanban.rs. */
export interface KanbanBoard {
  available: boolean;
  brain: "ok" | "semCota" | "semCerebro";
  cards: KanbanCard[];
}

export function columnTitle(column: KanbanColumn): string {
  switch (column) {
    case "precisa": return t("Needs you");
    case "afazer": return t("Up next");
    case "esperando": return t("Waiting on others");
    case "feito": return t("Finished");
    case "nao": return t("Won’t do");
  }
}

/** Os cartões de cada coluna, na ordem que o Rust mandou (mais recentes primeiro). */
export function groupByColumn(cards: KanbanCard[]): Record<KanbanColumn, KanbanCard[]> {
  const out: Record<KanbanColumn, KanbanCard[]> = { precisa: [], afazer: [], esperando: [], feito: [], nao: [] };
  for (const card of cards) out[card.column]?.push(card);
  return out;
}

/** Para onde o cartão pode ir: toda coluna, menos a que ele já está. */
export function moveTargets(card: KanbanCard): KanbanColumn[] {
  return COLUMN_ORDER.filter((c) => c !== card.column);
}

/** O rascunho só aparece quando é da última mensagem (o Rust já o esconde quando não é). */
export function shownDraft(card: KanbanCard): string | null {
  return card.status === "ready" && card.draft ? card.draft : null;
}

/** Quando o cartão não está pronto, a frase que explica por quê. `null` quando está. */
export function statusNote(card: KanbanCard): string | null {
  switch (card.status) {
    case "ready": return null;
    case "expired": return t("The draft expired (a newer message arrived or 24 hours passed)");
    case "pending": return t("Summary on the way");
    case "stale": return t("A newer message arrived; the draft stays hidden until the summary is redone");
    case "noQuota": return t("No quota: both subscriptions are under 10%");
    case "noBrain": return t("No brain: sign in to Claude or ChatGPT/Codex");
  }
}

/** O que a primeira linha do cartão diz quando ainda não há resumo. */
export function summaryLine(card: KanbanCard): string {
  return card.summary?.trim() || statusNote(card) || "";
}

export function lastLabel(ts: number, now: number = Date.now()): string {
  if (!ts) return "";
  const date = new Date(ts);
  const sameDay = new Date(now).toDateString() === date.toDateString();
  const time = sameDay
    ? date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  return t("last message {time}", { time });
}

/** O que "Aprovar" faz de verdade: cria o rascunho na ponte e abre o Approval Gate; não envia. */
export function approveHint(): string {
  return t("Approve creates a draft on the bridge and opens the Approval Gate; nothing is sent until you approve there");
}

/** O tamanho máximo de uma resposta enviada daqui (o Rust confere de novo). */
export const MAX_SEND_CHARS = 2000;

/** "Aprovar" só vale com um rascunho à mostra e um texto que o Rust aceita. */
export function canApprove(card: KanbanCard, text: string): boolean {
  const body = text.trim();
  return shownDraft(card) !== null && body.length > 0 && body.length <= MAX_SEND_CHARS;
}

/** O resumo em pedaços; um resumo sem pedaços (de antes das citações) vira um pedaço de texto. */
export function summaryPieces(card: KanbanCard): SummaryPart[] {
  if (card.summaryParts?.length) return card.summaryParts;
  const text = summaryLine(card);
  return text ? [{ kind: "text", text }] : [];
}

/** A mensagem de origem de uma citação conferida, quando ainda está na cópia. */
export function sourceFor(card: KanbanCard, number: number): CardSource | null {
  return card.sources?.find((s) => s.number === number) ?? null;
}

export function receiptLine(receipt: KanbanReceipt): string {
  const time = new Date(receipt.ts).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  return t("Draft created on the bridge at {time} (id {id}). Waiting for your approval in the Approval Gate.", { time, id: receipt.draftId });
}

export function expiresLabel(ts: number): string {
  const time = new Date(ts).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  return t("draft valid until {time}", { time });
}

export function brainNote(board: KanbanBoard): string | null {
  if (!board.available) return t("Turn on “Read my personal WhatsApp” in Settings to see your conversations here.");
  if (board.brain === "semCota") return t("No quota: both subscriptions are under 10%");
  if (board.brain === "semCerebro") return t("No brain: sign in to Claude or ChatGPT/Codex");
  return null;
}

// ── Ponte com o Rust ──

export type KanbanResult<T> = { ok: true; value: T } | { ok: false; error: string };

async function ask<T>(cmd: string, args?: Record<string, unknown>): Promise<KanbanResult<T>> {
  if (!IS_TAURI) return { ok: false, error: "Disponível só no aplicativo." };
  try {
    return { ok: true, value: await invoke<T>(cmd, args) };
  } catch (err) {
    return { ok: false, error: typeof err === "string" ? err : "Falha ao falar com o aplicativo." };
  }
}

export const KanbanBridge = {
  board: () => ask<KanbanBoard>("kanban_board"),
  /** Devolve o quadro já com os tokens novos; em erro a página lê o quadro de novo. */
  move: (card: KanbanCard, to: KanbanColumn) => ask<KanbanBoard>("kanban_move", { id: card.id, token: card.moveToken, to }),
  /** O clique em "Aprovar": o Rust cria o rascunho na ponte e abre o Approval Gate. Nada é enviado daqui. */
  approve: (card: KanbanCard, text: string) => ask<KanbanBoard>("kanban_approve", { id: card.id, token: card.moveToken, text }),
};
