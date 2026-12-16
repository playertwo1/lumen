// Projeção pura da aba "Esperando você" (L-DU3): une o retrato somente leitura do Rust
// (`painel_esperando_listar`) com as aprovações vivas em memória (`State.pendingApproval` e
// `State.approvalQueue`, incluindo `mochi_tool` com `pillId: "mochi"`). Sem DOM e sem rede na
// lógica pura; só projeta, deduplica, filtra e ordena para testar no Node.

import type { ActionCard } from "./action-cards";
import type { Proposta } from "./ajudantes";
import { ask, type AskResult } from "./ask";
import {
  isMailCard,
  type KanbanBoard,
  type KanbanCard,
  shownDraft,
} from "./kanban";
import { OPEN_COLUMNS } from "./painel";
import type { ApprovalInfo } from "./state";

/** A pergunta parada de `perguntar_ao_dono` devolvida por `painel_esperando_listar`. */
export interface PerguntaPendente {
  text: string;
  options: string[];
  atMs: number;
}

/** Retrato somente leitura devolvido por `painel_esperando_listar`. */
export interface EsperandoSnapshot {
  pergunta: PerguntaPendente | null;
  actionCards: ActionCard[];
  rascunhos: KanbanCard[];
  propostas: Proposta[];
}

export type EsperandoCategoria =
  | "aprovacoes"
  | "perguntas"
  | "rascunhos"
  | "ajudantes";

export type EsperandoFiltro = "tudo" | EsperandoCategoria;

export const ESPERANDO_FILTROS: readonly EsperandoFiltro[] = [
  "tudo",
  "aprovacoes",
  "perguntas",
  "rascunhos",
  "ajudantes",
];

export type EsperandoItem =
  | {
      id: string;
      kind: "pergunta";
      category: "perguntas";
      atMs: number;
      pergunta: PerguntaPendente;
    }
  | {
      id: string;
      kind: "aprovacao";
      category: "aprovacoes" | "perguntas";
      atMs: number;
      approval: ApprovalInfo;
      isActive: boolean;
      isMochiTool: boolean;
    }
  | {
      id: string;
      kind: "action_card";
      category: "aprovacoes";
      atMs: number;
      card: ActionCard;
    }
  | {
      id: string;
      kind: "rascunho_wa";
      category: "rascunhos";
      atMs: number;
      card: KanbanCard;
    }
  | {
      id: string;
      kind: "rascunho_email";
      category: "rascunhos";
      atMs: number;
      card: KanbanCard;
    }
  | {
      id: string;
      kind: "proposta";
      category: "ajudantes";
      atMs: number;
      proposta: Proposta;
    };

export interface EsperandoInput {
  snapshot: EsperandoSnapshot | null;
  pendingApproval: ApprovalInfo | null;
  approvalQueue: readonly ApprovalInfo[];
  /** Fallback quando `snapshot` ainda não chegou do Rust. */
  board?: KanbanBoard | null;
  /** Fallback quando `snapshot` ainda não chegou do Rust. */
  proposals?: readonly Proposta[];
  now?: number;
}

function isMochiToolApproval(info: ApprovalInfo): boolean {
  return info.coucouKind === "mochi_tool" || info.pillId === "mochi";
}

function isWaitingDraftCard(card: KanbanCard): boolean {
  if (!OPEN_COLUMNS.includes(card.column)) return false;
  const isWa = card.kind === "conversa";
  const isMail = isMailCard(card) && Boolean(card.mail);
  if (!isWa && !isMail) return false;
  return (
    card.column === "precisa" || Boolean(shownDraft(card) || card.draft?.trim())
  );
}

/**
 * Une todas as pendências que aguardam decisão do dono, sem duplicatas e em ordem determinística:
 * 1. Pergunta parada de `perguntar_ao_dono` (topo da fila)
 * 2. Aprovações vivas (`pendingApproval` e `approvalQueue`, incluindo `mochi_tool`)
 * 3. Rascunhos prontos / cartões `precisa` de E-mail e WhatsApp (mais recentes primeiro)
 * 4. Cartões de ação do piloto (`ActionCardStore` em `awaiting`)
 * 5. Propostas de ajudantes (`estado === "awaiting"`, mais recentes primeiro)
 */
export function mergeEsperando(input: EsperandoInput): EsperandoItem[] {
  const now = input.now ?? Date.now();
  const out: EsperandoItem[] = [];
  const seen = new Set<string>();
  const push = (item: EsperandoItem) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    out.push(item);
  };

  // 1. Pergunta parada de perguntar_ao_dono no topo da fila.
  if (input.snapshot?.pergunta?.text.trim()) {
    const p = input.snapshot.pergunta;
    push({
      id: `pergunta:${p.atMs}`,
      kind: "pergunta",
      category: "perguntas",
      atMs: p.atMs,
      pergunta: p,
    });
  }

  // 2. Aprovações vivas em memória (agente + mochi_tool com pillId: "mochi").
  const liveApprovals: { info: ApprovalInfo; active: boolean }[] = [];
  if (input.pendingApproval) {
    liveApprovals.push({ info: input.pendingApproval, active: true });
  }
  for (const queued of input.approvalQueue) {
    liveApprovals.push({ info: queued, active: false });
  }
  for (const { info, active } of liveApprovals) {
    const isQuestion = Boolean(info.questions && info.questions.length > 0);
    push({
      id: `aprovacao:${info.requestId}`,
      kind: "aprovacao",
      category: isQuestion ? "perguntas" : "aprovacoes",
      atMs: now,
      approval: info,
      isActive: active,
      isMochiTool: isMochiToolApproval(info),
    });
  }

  // 3. Rascunhos prontos ou cartões na coluna `precisa` (WhatsApp e E-mail).
  const rawDrafts = Array.isArray(input.snapshot?.rascunhos)
    ? input.snapshot.rascunhos
    : (input.board?.cards ?? []).filter(isWaitingDraftCard);
  const drafts = [...rawDrafts]
    .filter(isWaitingDraftCard)
    .sort(
      (a, b) => (b.lastTs ?? 0) - (a.lastTs ?? 0) || a.id.localeCompare(b.id),
    );
  for (const card of drafts) {
    if (isMailCard(card) && card.mail) {
      push({
        id: `rascunho_email:${card.id}`,
        kind: "rascunho_email",
        category: "rascunhos",
        atMs: card.lastTs || now,
        card,
      });
    } else if (card.kind === "conversa") {
      push({
        id: `rascunho_wa:${card.id}`,
        kind: "rascunho_wa",
        category: "rascunhos",
        atMs: card.lastTs || now,
        card,
      });
    }
  }

  // 4. Cartões de ação do piloto (`ActionCardStore` em `awaiting`).
  const rawActionCards = Array.isArray(input.snapshot?.actionCards)
    ? input.snapshot.actionCards
    : [];
  for (const card of rawActionCards) {
    if (card.state !== "awaiting") continue;
    push({
      id: `action_card:${card.id}`,
      kind: "action_card",
      category: "aprovacoes",
      atMs: card.deadlineMs,
      card,
    });
  }

  // 5. Propostas de ajudantes aguardando decisão (`estado === "awaiting"`).
  const rawProposals = Array.isArray(input.snapshot?.propostas)
    ? input.snapshot.propostas
    : (input.proposals ?? []);
  const awaitingProposals = [...rawProposals]
    .filter((p) => p.estado === "awaiting")
    .sort((a, b) => b.criadoMs - a.criadoMs || a.id.localeCompare(b.id));
  for (const proposta of awaitingProposals) {
    push({
      id: `proposta:${proposta.id}`,
      kind: "proposta",
      category: "ajudantes",
      atMs: proposta.criadoMs,
      proposta,
    });
  }

  return out;
}

export function filterEsperando(
  items: readonly EsperandoItem[],
  filtro: EsperandoFiltro,
): EsperandoItem[] {
  if (filtro === "tudo") return [...items];
  return items.filter((item) => item.category === filtro);
}

export function countsEsperando(
  items: readonly EsperandoItem[],
): Record<EsperandoFiltro, number> {
  const counts: Record<EsperandoFiltro, number> = {
    tudo: items.length,
    aprovacoes: 0,
    perguntas: 0,
    rascunhos: 0,
    ajudantes: 0,
  };
  for (const item of items) {
    counts[item.category] += 1;
  }
  return counts;
}

/**
 * Depois que um item é resolvido, escolhe o próximo item pendente na mesma posição (ou o anterior
 * se era o último) para o dono continuar a triagem sem perder o ritmo.
 */
export function nextSelectionAfterResolve(
  items: readonly EsperandoItem[],
  resolvedId: string,
): string | null {
  const idx = items.findIndex((item) => item.id === resolvedId);
  if (idx === -1) return items[0]?.id ?? null;
  const remaining = items.filter((item) => item.id !== resolvedId);
  if (remaining.length === 0) return null;
  return remaining[Math.min(idx, remaining.length - 1)]?.id ?? null;
}

export type EsperandoResult<T> = AskResult<T>;

export const EsperandoBridge = {
  listar: () => ask<EsperandoSnapshot>("painel_esperando_listar"),
  responderPergunta: (answer: string) =>
    ask<{ text: string }>("painel_responder_pergunta", { answer }),
  cancelarPergunta: () => ask<void>("painel_cancelar_pergunta"),
};
