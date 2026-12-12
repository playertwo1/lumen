// A aba Agentes do painel grande, sem sessão escolhida: "Hoje nos agentes" e as cotas dos planos. A parte
// pura, sem DOM. Os números vêm do que já existe: `UsoHoje` (tokens e custo de hoje, `core/uso-hoje.ts`),
// o histórico local (`agent_usage_read` → `history`, `core/agent-usage.ts`), o quadro (cartões `sessao`) e
// os planos que a ilha já tem (`State.planUsage`, `State.codexPlanUsage`, `State.agyPlanUsage`).

import { t } from "../i18n/i18n";
import type { HistorySession, HistoryState } from "./agent-usage";
import type { KanbanCard } from "./kanban";
import { isSessionCard } from "./kanban";
import { OPEN_COLUMNS } from "./painel";
import {
  PLAN_TEXT,
  agyPlanAt,
  effectivePct,
  planColor,
  resetLabel,
  type PlanUsage,
  type PlanWindow,
} from "./plan";
import { formatTokens, forAgent, formatUsd, type TodayUsage } from "./uso-hoje";

/** Quantas sessões recentes o painel mostra. */
export const RECENT_SESSIONS = 8;

/** Uma linha de tokens de hoje: o agente e o que ele gastou (tokens e custo estimado). */
export interface HojeLinha {
  name: string;
  value: string;
}

/** Os tokens e o custo de hoje por agente que o `UsoHoje` conhece (Claude Code e Codex). */
export function tokensDeHoje(today: TodayUsage | null): HojeLinha[] {
  const agents: { agent: "claude" | "codex"; name: string }[] = [
    { agent: "claude", name: "Claude Code" },
    { agent: "codex", name: "Codex" },
  ];
  if (!today) return [];
  return agents.map(({ agent, name }) => {
    const a = forAgent(today, agent);
    const cost = `${a.partial ? "≥ " : "~"}${formatUsd(a.costUsd)}`;
    return { name, value: `${formatTokens(a.totalTokens)} tokens · ${cost}` };
  });
}

/** "Concluída", "Em andamento"… o estado do histórico em palavras (o mesmo texto da lista de sessões). */
export function historyStateLabel(state: HistoryState): string {
  switch (state) {
    case "active":
      return t("Session in progress");
    case "done":
      return t("Session done");
    case "error":
      return t("Ended with an error");
    case "interrupted":
      return t("Interrupted");
    default:
      return t("Unknown state");
  }
}

/** Instante de uma sessão do histórico, ou `null` quando não é legível. */
function instantOf(s: HistorySession): number | null {
  const ms = s.lastActiveAt ? Date.parse(s.lastActiveAt) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

/** As últimas sessões, a mais recente primeiro; as sem hora vão para o fim. */
export function recentSessions(
  history: readonly HistorySession[],
  limit = RECENT_SESSIONS,
): HistorySession[] {
  return [...history]
    .sort((a, b) => {
      const x = instantOf(a);
      const y = instantOf(b);
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      return y - x;
    })
    .slice(0, limit);
}

/** Uma barra de cota: quanto já foi usado (0 depois do reset) e a cor, o rótulo da janela e a renovação. */
export interface CotaBarra {
  pct: number;
  color: string;
  label: string;
  reset: string;
}

/** Um agente com plano lido: a barra de 5 h e a da semana (cada uma só se o plano trouxe a janela). */
export interface CotaAgente {
  name: string;
  five: CotaBarra | null;
  week: CotaBarra | null;
}

function barra(w: PlanWindow, weekly: boolean, now: number): CotaBarra {
  const pct = effectivePct(w, now);
  const when = resetLabel(w, weekly, now);
  // "Renova em 1 h 20"; quando o reset já passou, só "Reiniciando…" (o Rust ainda não leu o novo).
  const reset = w.resetsAt <= now ? when : t("Renews {when}", { when });
  return {
    pct,
    color: planColor(pct),
    label: weekly ? PLAN_TEXT.week : PLAN_TEXT.fiveHours,
    reset,
  };
}

/** As cotas dos planos lidos, na ordem dada; quem não tem janela nenhuma some. */
export function cotasDosAgentes(
  plans: readonly { name: string; usage: PlanUsage | null }[],
  now = Date.now(),
): CotaAgente[] {
  const out: CotaAgente[] = [];
  for (const { name, usage } of plans) {
    // O Antigravity guarda um grupo por modelo: a leitura de agora (o pior que está gastando) é o que vale.
    const at = agyPlanAt(usage, now);
    if (!at) continue;
    const five = at.fiveHour ? barra(at.fiveHour, false, now) : null;
    const week = at.sevenDay ? barra(at.sevenDay, true, now) : null;
    if (five || week) out.push({ name, five, week });
  }
  return out;
}

/** As sessões delegadas no quadro (cartões `sessao` nas colunas abertas), na ordem do quadro. */
export function delegatedSessions(cards: readonly KanbanCard[]): KanbanCard[] {
  return cards.filter(
    (c) => isSessionCard(c) && OPEN_COLUMNS.includes(c.column),
  );
}
