// O Orbit no quadro (J5): a parte pura. A página do Hub (hub/pages/kanban.ts) desenha o que estas
// funções projetam. O estado, as versões dos itens e os tokens de uso único são do Rust
// (src-tauri/src/orbit/); a página nunca manda uma versão: só o id do cartão e o token.
// Texto de pendência e nome de cliente só passam por aqui para a tela mostrar, sempre como texto.

import { invoke } from "@tauri-apps/api/core";
import { IS_TAURI } from "./bridge";
import { t } from "../i18n/i18n";
import type { KanbanColumn } from "./kanban";

/** "ok", "notConfigured" ou "offline"; os dois últimos aparecem como "Orbit não conectado". */
export type OrbitState = "ok" | "notConfigured" | "offline";

/** `Card` em src-tauri/src/orbit/dados.rs. */
export interface OrbitCard {
  /** `orbit-<número>`. */
  id: string;
  orbitId: number;
  column: KanbanColumn;
  title: string;
  clientId: string | null;
  clientName: string;
  dueOn: string | null;
  dueTime: string | null;
  priority: string | null;
  overdue: boolean;
  daysOverdue: number;
  done: boolean;
  canComplete: boolean;
  /** De uso único: vale para um clique em "Concluir". */
  moveToken: string;
}

/** `Board` em src-tauri/src/orbit/estado.rs. */
export interface OrbitBoard {
  state: OrbitState;
  cards: OrbitCard[];
  /** O token do formulário "Nova pendência" (vazio sem Orbit). */
  createToken: string;
  /** A pasta configurada (só para esta janela). */
  root: string;
}

/** `ActionResult` em src-tauri/src/orbit/mod.rs. */
export interface OrbitActionResult {
  board: OrbitBoard;
  /** O item mudou no Orbit: nada foi gravado. */
  conflict: boolean;
  /** O estado atual do item em conflito, quando ele ainda está no quadro. */
  current: OrbitCard | null;
  duplicates: number;
}

export interface OrbitClient {
  id: string;
  name: string;
}

/** O Orbit está respondendo? Sem ele o quadro segue só com o resto. */
export function connected(board: OrbitBoard | null): boolean {
  return board?.state === "ok";
}

/** A frase sobre o estado do Orbit, ou `null` quando está tudo bem. */
export function orbitNote(board: OrbitBoard | null): string | null {
  if (!board || board.state === "ok") return null;
  if (board.state === "notConfigured") return t("Orbit not connected. Choose the Orbit folder to see your work pendencies here.");
  return t("Orbit not connected: it could not be opened or did not answer. The rest of the board keeps working.");
}

/** A data `aaaa-mm-dd` como `dd/mm`. */
export function shortDate(iso: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${m[3]}/${m[2]}` : "";
}

/** "Prazo 08/12 14:00", "Prazo 08/12" ou vazio. */
export function dueLabel(card: OrbitCard): string {
  const date = shortDate(card.dueOn);
  if (!date) return "";
  return t("Due {date}", { date: card.dueTime ? `${date} ${card.dueTime}` : date });
}

/** "Atrasada" quando o prazo passou. */
export function overdueLabel(card: OrbitCard): string {
  return card.overdue && !card.done ? t("Overdue") : "";
}

/** O cartão em uma linha, para dizer como o item ficou no Orbit depois de um conflito. */
export function stateLine(card: OrbitCard): string {
  if (card.done) return t("{title}, already done", { title: card.title });
  const date = shortDate(card.dueOn);
  return date ? t("{title}, due {date}", { title: card.title, date }) : t("{title}, no due date", { title: card.title });
}

/** A frase de um conflito (J5.4): nada foi gravado e o dono vê o estado atual. */
export function conflictNote(current: OrbitCard | null): string {
  return current
    ? t("This item changed in Orbit. Nothing was written. It is now: {state}", { state: stateLine(current) })
    : t("This item changed in Orbit and is no longer on the board. Nothing was written.");
}

/** Os cartões do Orbit de uma coluna. */
export function inColumn(cards: OrbitCard[], column: KanbanColumn): OrbitCard[] {
  return cards.filter((c) => c.column === column);
}

/** Só "Concluir" quando o Rust diz que dá (aberta e com versão) e há token. */
export function canComplete(card: OrbitCard): boolean {
  return card.canComplete && !card.done && card.moveToken.length > 0;
}

/** O formulário de nova pendência está pronto para enviar? A conferência de verdade é do Rust. */
export function canCreate(form: { clientId: string; action: string; dueOn: string; dueTime: string }): boolean {
  if (!form.clientId.trim() || !form.action.trim() || form.action.trim().length > 500) return false;
  if (form.dueTime && !form.dueOn) return false;
  return true;
}

// ── Ponte com o Rust ──

export type OrbitResult<T> = { ok: true; value: T } | { ok: false; error: string };

async function ask<T>(cmd: string, args?: Record<string, unknown>): Promise<OrbitResult<T>> {
  if (!IS_TAURI) return { ok: false, error: "Disponível só no aplicativo." };
  try {
    return { ok: true, value: await invoke<T>(cmd, args) };
  } catch (err) {
    return { ok: false, error: typeof err === "string" ? err : "Falha ao falar com o aplicativo." };
  }
}

export const OrbitBridge = {
  /** Só leitura. */
  board: () => ask<OrbitBoard>("orbit_board"),
  /** A pasta do Orbit; `null` desliga. */
  setRoot: (root: string | null) => ask<OrbitBoard>("orbit_set_root", { root }),
  /** Clientes pelo nome, para o formulário. Só leitura. */
  clients: (query: string) => ask<OrbitClient[]>("orbit_clients", { query }),
  /** "Concluir": o Rust pede o clique da M1 (primeira vez, com "sempre permitir") e grava pelo MCP. */
  complete: (card: OrbitCard) => ask<OrbitActionResult>("orbit_complete", { id: card.id, token: card.moveToken }),
  /** "Criar no Orbit": o mesmo clique da M1. */
  create: (token: string, form: { clientId: string; action: string; dueOn: string; dueTime: string }) =>
    ask<OrbitActionResult>("orbit_create", {
      token,
      clientId: form.clientId,
      action: form.action,
      dueOn: form.dueOn || null,
      dueTime: form.dueTime || null,
    }),
  /** "Responder cliente PJ": abre o painel do Orbit. Nada é enviado daqui. */
  open: () => ask<void>("orbit_open"),
};
