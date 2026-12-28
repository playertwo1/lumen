// A aba Agentes do painel grande, sem sessão escolhida: a lista de sessões (ativas e de hoje), o resumo
// "Hoje nos agentes" e as cotas do OpenUsage (src/core/openusage-cotas.ts). A parte pura, sem DOM. Os
// números vêm do que já existe: `UsoHoje` (tokens e custo de hoje, `core/uso-hoje.ts`), o histórico local
// (`agent_usage_read` → `history`, `core/agent-usage.ts`) e o quadro (cartões `sessao`).

import { N_, t } from "../i18n/runtime";
import type { HistorySession, HistoryState } from "./agent-usage";
import type { KanbanCard } from "./kanban";
import { isSessionCard } from "./kanban";
import { OPEN_COLUMNS } from "./painel";
import { formatTokens, forAgent, formatUsd, type TodayUsage } from "./uso-hoje";

/** Quantas sessões recentes o painel mostra. */
export const RECENT_SESSIONS = 8;

/** Quantos caracteres a última ação ocupa na lista; o resto vira reticências. */
export const RESUMO_MAX = 44;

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
  const ms = s.lastActiveAt ? Date.parse(s.lastActiveAt) : Number.NaN;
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

/** As sessões de hoje que não são ativas (a ilha já as mostra): a mais recente primeiro. */
export function sessoesDeHoje(
  history: readonly HistorySession[],
  ativasIds: ReadonlySet<string>,
  limit = RECENT_SESSIONS,
): HistorySession[] {
  return recentSessions(
    history.filter((s) => !ativasIds.has(s.sessionId)),
    limit,
  );
}

// ── A última ação em palavras ──

/** Os verbos que a ilha grava antes do " · " (o rótulo do `TOOL_LABELS` de hooks.ts), em inglês. */
const VERBOS = [
  N_("Runs"),
  N_("Reads"),
  N_("Writes"),
  N_("Edits"),
  N_("Searches"),
  N_("Searches the web"),
  N_("Fetches"),
  N_("Tasks"),
  N_("Agent"),
  N_("Lists"),
  N_("Notebook"),
  N_("Needs input"),
] as const;

/** Corta um texto no tamanho dado, com reticências, e tira os espaços repetidos. */
export function cortar(texto: string, max = RESUMO_MAX): string {
  const limpo = texto.replace(/\s+/g, " ").trim();
  if (limpo.length <= max) return limpo;
  return `${limpo.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/**
 * Um comando de shell em poucas palavras: sem a atribuição de variável do começo (`F=`), sem a casca
 * `$( … )` e sem pontuação solta. Ex.: `F=$(git ls-files --cached ...` vira `git ls-files --cached`.
 */
export function comandoCurto(cmd: string): string {
  const tokens = cmd
    .replace(/[`$()]/g, " ")
    .split(/\s+/)
    .filter((tk) => /[A-Za-z0-9]/.test(tk));
  while (tokens.length > 0 && /^[A-Za-z_]\w*=/.test(tokens[0])) tokens.shift();
  return cortar(tokens.slice(0, 3).join(" "), 32);
}

/** O verbo de um passo, na língua atual (passos gravados em outra língua caem no texto cortado). */
function verboDe(verbo: string): (typeof VERBOS)[number] | null {
  return VERBOS.find((v) => v === verbo || t(v) === verbo) ?? null;
}

/**
 * Um passo da sessão em frase curta: "Rodou git ls-files", "Leu main.rs", "Pesquisou na web: …". O que a
 * ilha grava é `Rótulo · detalhe`, e o detalhe pode ser um comando inteiro; aqui ele vira uma frase curta.
 * Um passo sem o formato (texto já pronto, como "Editou main.rs") sai só cortado.
 */
export function resumoDoPasso(passo: string): string {
  const corte = passo.indexOf(" · ");
  if (corte < 0) return cortar(passo);
  const verbo = verboDe(passo.slice(0, corte).trim());
  const detalhe = passo.slice(corte + 3).trim();
  const nome = (texto: string) => cortar(texto, 40);
  switch (verbo) {
    case "Runs":
      return detalhe
        ? t("Ran {command}", { command: comandoCurto(detalhe) })
        : t("Ran a command");
    case "Reads":
      return detalhe
        ? t("Read {file}", { file: nome(detalhe) })
        : t("Read a file");
    case "Writes":
      return detalhe
        ? t("Wrote {file}", { file: nome(detalhe) })
        : t("Wrote a file");
    case "Edits":
      return detalhe
        ? t("Edited {file}", { file: nome(detalhe) })
        : t("Edited a file");
    case "Searches":
      return detalhe
        ? t("Searched {query}", { query: nome(detalhe) })
        : t("Searched");
    case "Searches the web":
      return detalhe
        ? t("Searched the web: {query}", { query: nome(detalhe) })
        : t("Searched the web");
    case "Fetches":
      return t("Fetched a page");
    case "Tasks":
      return t("Updated the task list");
    case "Agent":
      return t("Started a sub-agent");
    case "Lists":
      return detalhe
        ? t("Listed {folder}", { folder: nome(detalhe) })
        : t("Listed folders");
    case "Notebook":
      return t("Edited a notebook");
    case "Needs input":
      return detalhe
        ? t("Asked: {question}", { question: nome(detalhe) })
        : t("Asked a question");
    default:
      return cortar(passo);
  }
}

/** As sessões delegadas no quadro (cartões `sessao` nas colunas abertas), na ordem do quadro. */
export function delegatedSessions(cards: readonly KanbanCard[]): KanbanCard[] {
  return cards.filter(
    (c) => isSessionCard(c) && OPEN_COLUMNS.includes(c.column),
  );
}
