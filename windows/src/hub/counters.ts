// Agregador compartilhado de pendências da barra lateral do Hub.
// Consulta apenas bridges IPC já existentes (sem timers) e calcula contagens
// discretas por página e por grupo recolhido, seguindo a Quiet Row Rule.

import { delegatedSessions } from "../core/aba-agentes-hoje";
import type { AgentUsageSnapshot } from "../core/agent-usage";
import { AvisosBridge, type AvisosView, openPromises } from "../core/avisos";
import { Bridge, TasksBridge } from "../core/bridge";
import {
  isMailCard,
  type KanbanBoard,
  KanbanBridge,
  type KanbanColumn,
} from "../core/kanban";
import { MailBridge, type TriageView } from "../core/mail";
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

/** Lê os snapshots das bridges IPC existentes sem bloquear nem propagar erros. */
export async function fetchSidebarCounts(
  platform: "windows" | "linux",
): Promise<SidebarCounts> {
  const isWindows = platform === "windows";
  const [boardRes, tasks, avisosRes, mail, agentUsage] = await Promise.all([
    isWindows ? KanbanBridge.board().catch(() => null) : Promise.resolve(null),
    TasksBridge.state().catch(() => null),
    isWindows ? AvisosBridge.view().catch(() => null) : Promise.resolve(null),
    isWindows ? MailBridge.triage().catch(() => null) : Promise.resolve(null),
    Bridge.agentUsageRead().catch(() => null),
  ]);
  return computeSidebarCounts({
    board: boardRes?.ok ? boardRes.value : null,
    tasks,
    avisos: avisosRes?.ok ? avisosRes.value : null,
    mail,
    agentUsage,
  });
}
