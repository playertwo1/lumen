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

export type KanbanStatus = "ready" | "stale" | "pending" | "noQuota" | "noBrain";

/** `Card` em src-tauri/src/whatsapp/kanban.rs. */
export interface KanbanCard {
  id: string;
  kind: KanbanKind;
  column: KanbanColumn;
  title: string;
  group: boolean;
  summary: string | null;
  draft: string | null;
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

/** Nesta parte não há envio: "Aprovar" fica desabilitado, com esta dica visível. */
export function approveHint(): string {
  return t("Sending arrives in the next version");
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
};
