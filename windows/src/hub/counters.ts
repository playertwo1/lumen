// Agregador compartilhado de pendências da barra lateral do Hub.
// Consulta apenas bridges IPC já existentes (sem timers) e calcula contagens
// discretas por página e por grupo recolhido, seguindo a Quiet Row Rule.

import { delegatedSessions } from "../core/aba-agentes-hoje";
import type { AgentUsageSnapshot } from "../core/agent-usage";
import { type AvisosView, openPromises } from "../core/avisos";
import { Bridge, type HubSidebarCounts } from "../core/bridge";
import {
  isMailCard,
  type KanbanBoard,
  type KanbanColumn,
} from "../core/kanban";
import type { TriageView } from "../core/mail";
import { groupTasks, type TasksSnapshot, todayIsoLocal } from "../core/tasks";
import type { PageId } from "./shell";

const OPEN_KANBAN_COLUMNS: ReadonlySet<KanbanColumn> = new Set([
  "precisa",
  "afazer",
  "esperando",
]);

export type SidebarCounts = Partial<Record<PageId, number>>;

export interface SidebarCountsInput {
  board?: KanbanBoard | null;
  tasks?: TasksSnapshot | null;
  avisos?: AvisosView | null;
  mail?: TriageView | null;
  agentUsage?: AgentUsageSnapshot | null;
  todayIso?: string;
}

/** Calcula os contadores de pendências por página a partir dos snapshots atuais. */
export function computeSidebarCounts(input: SidebarCountsInput): SidebarCounts {
  const counts: SidebarCounts = {};
  const boardCards = Array.isArray(input.board?.cards) ? input.board.cards : [];

  // Quadro de conversas: cartões abertos aguardando ação.
  const openBoard = boardCards.filter((card) =>
    OPEN_KANBAN_COLUMNS.has(card.column),
  );
  if (openBoard.length > 0) {
    counts.kanban = openBoard.length;
  }

  // Avisos: avisos ativos + promessas ainda abertas.
  if (input.avisos) {
    const activeNotices = Array.isArray(input.avisos.avisos)
      ? input.avisos.avisos.length
      : 0;
    const pendingPromises = Array.isArray(input.avisos.promises)
      ? openPromises(input.avisos.promises).length
      : 0;
    const totalAvisos = activeNotices + pendingPromises;
    if (totalAvisos > 0) {
      counts.avisos = totalAvisos;
    }
  }

  // Tarefas: atrasadas, de hoje e urgentes ainda não concluídas.
  if (input.tasks && Array.isArray(input.tasks.items)) {
    const todayIso = input.todayIso ?? todayIsoLocal();
    const grouped = groupTasks(input.tasks.items, todayIso);
    const pendingIds = new Set<string>();
    for (const item of grouped.overdue) pendingIds.add(item.id);
    for (const item of grouped.today) pendingIds.add(item.id);
    for (const item of input.tasks.items) {
      if (!item.done && item.priority === "urgent") {
        pendingIds.add(item.id);
      }
    }
    if (pendingIds.size > 0) {
      counts.tasks = pendingIds.size;
    }
  }

  // E-mail: mensagens não lidas ou recomendadas para leitura na triagem; fallback para cartões de e-mail abertos.
  const classified = Array.isArray(input.mail?.classified)
    ? input.mail.classified
    : [];
  const mailFromTriage = classified.filter(
    (entry) => entry.message?.unread || entry.recommend === "ler",
  ).length;
  const mailFromBoard = openBoard.filter((card) => isMailCard(card)).length;
  const totalMail = mailFromTriage > 0 ? mailFromTriage : mailFromBoard;
  if (totalMail > 0) {
    counts.mailOverview = totalMail;
  }

  // Agentes: sessões delegadas ativas + sessões ativas no histórico local (quando não há delegadas duplicadas).
  const activeDelegated = delegatedSessions(boardCards);
  const activeHistory = Array.isArray(input.agentUsage?.history)
    ? input.agentUsage.history.filter((session) => session.state === "active")
    : [];
  const totalAgents =
    activeDelegated.length > 0 ? activeDelegated.length : activeHistory.length;
  if (totalAgents > 0) {
    counts.agents = totalAgents;
  }

  return counts;
}

/** Soma as pendências visíveis de um grupo recolhido da barra lateral. */
export function groupCounterTotal(
  pages: readonly PageId[],
  counts: SidebarCounts,
): number {
  let total = 0;
  for (const id of pages) {
    const value = counts[id];
    if (typeof value === "number" && value > 0) {
      total += value;
    }
  }
  return total;
}

function normalizeSidebarCounts(raw: HubSidebarCounts): SidebarCounts {
  const counts: SidebarCounts = {};
  if (typeof raw.kanban === "number" && raw.kanban > 0) {
    counts.kanban = Math.floor(raw.kanban);
  }
  if (typeof raw.avisos === "number" && raw.avisos > 0) {
    counts.avisos = Math.floor(raw.avisos);
  }
  if (typeof raw.tasks === "number" && raw.tasks > 0) {
    counts.tasks = Math.floor(raw.tasks);
  }
  if (typeof raw.mailOverview === "number" && raw.mailOverview > 0) {
    counts.mailOverview = Math.floor(raw.mailOverview);
  }
  if (typeof raw.agents === "number" && raw.agents > 0) {
    counts.agents = Math.floor(raw.agents);
  }
  return counts;
}

/** Lê os contadores leves da barra lateral via `hub_sidebar_counts` (uma única chamada IPC). */
export async function fetchSidebarCounts(
  _platform?: "windows" | "linux",
): Promise<SidebarCounts> {
  const backendCounts = await Bridge.hubSidebarCounts(todayIsoLocal()).catch(
    () => null,
  );
  if (!backendCounts) return {};
  return normalizeSidebarCounts(backendCounts);
}
