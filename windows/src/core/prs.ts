// O quadro de PRs abertas (página Ajudantes de repositório): a parte pura, para testar no Node, e a
// ponte com src-tauri/src/github_prs.rs. Só leitura; o único ato é abrir um agente, sempre com clique.

import { ask } from "./ask";
import type { GitHubPR } from "./github";

export interface PrAberta extends Omit<GitHubPR, "headSha"> {
  conflito: boolean;
  autor: string;
  /** ISO 8601. */
  atualizadaEm: string;
}

export interface PrsAbertas {
  prs: PrAberta[];
  total: number;
  aviso: string | null;
}

export type Situacao = "verde" | "falhando" | "conflito" | "rodando" | "semCi";

/** Na ordem em que a lista mostra: primeiro o que já dá para resolver. */
export const SITUACOES: { id: Situacao; nome: string; selo: string }[] = [
  { id: "verde", nome: "Verdes", selo: "CI passou" },
  { id: "falhando", nome: "Vermelhas", selo: "CI falhou" },
  { id: "conflito", nome: "Com conflito", selo: "Conflito" },
  { id: "rodando", nome: "Rodando", selo: "CI rodando" },
  { id: "semCi", nome: "Sem CI", selo: "Sem CI" },
];

/** O conflito vem antes do CI: com ele a PR não entra nem com o CI verde. */
export function situacao(pr: PrAberta): Situacao {
  if (pr.conflito) return "conflito";
  if (pr.ci === "success") return "verde";
  if (pr.ci === "failure") return "falhando";
  if (pr.ci === "pending") return "rodando";
  return "semCi";
}

export type FiltroPr = Situacao | "todas";

export function filtrarPrs(
  prs: readonly PrAberta[],
  filtro: FiltroPr,
  repo: string,
): PrAberta[] {
  const ordem = SITUACOES.map((s) => s.id);
  return prs
    .filter((p) => !repo || p.repo === repo)
    .filter((p) => filtro === "todas" || situacao(p) === filtro)
    .sort(
      (a, b) =>
        ordem.indexOf(situacao(a)) - ordem.indexOf(situacao(b)) ||
        b.atualizadaEm.localeCompare(a.atualizadaEm),
    );
}

export function contarPrs(
  prs: readonly PrAberta[],
  repo: string,
): Record<FiltroPr, number> {
  const n: Record<FiltroPr, number> = {
    todas: 0,
    verde: 0,
    falhando: 0,
    conflito: 0,
    rodando: 0,
    semCi: 0,
  };
  for (const p of prs) {
    if (repo && p.repo !== repo) continue;
    n.todas++;
    n[situacao(p)]++;
  }
  return n;
}

/** Os repositórios com PR aberta, do que tem mais para o que tem menos. */
export function reposDasPrs(prs: readonly PrAberta[]): [string, number][] {
  const n = new Map<string, number>();
  for (const p of prs) n.set(p.repo, (n.get(p.repo) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// ── O pedido ao agente ──

export type TarefaPr = "ci" | "conflito" | "revisar" | "livre";

export const TAREFAS: [TarefaPr, string][] = [
  ["ci", "Consertar o CI"],
  ["conflito", "Resolver conflitos"],
  ["revisar", "Só revisar"],
  ["livre", "Outra coisa"],
];

/** A tarefa que já vem marcada: a que a situação da PR pede. */
export function tarefaSugerida(pr: PrAberta): TarefaPr {
  const s = situacao(pr);
  return s === "conflito" ? "conflito" : s === "falhando" ? "ci" : "revisar";
}

export type AgentePr = "auto" | "claude" | "codex" | "antigravity";

export const AGENTES_PR: [AgentePr, string][] = [
  ["auto", "Automático (pela cota)"],
  ["claude", "Claude Code"],
  ["codex", "Codex"],
  ["antigravity", "Antigravity"],
];

/** O mesmo limite do Rust (`MAX_EXTRA`). */
export const MAX_EXTRA = 120;

export const PrsBridge = {
  /** `null`: nenhuma conta do GitHub conectada. */
  abertas: () => ask<PrsAbertas | null>("github_prs_abertas"),
  pasta: (repo: string) => ask<string | null>("github_pr_pasta", { repo }),
  agente: (
    pr: PrAberta,
    pedido: { tarefa: TarefaPr; extra: string; agente: AgentePr },
  ) =>
    ask<string>("github_pr_agente", {
      repo: pr.repo,
      numero: pr.number,
      ...pedido,
    }),
};
