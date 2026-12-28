// A triagem de um repositório da conta do `gh` (MC02): as PRs em todos os estados, as issues abertas e a
// última release. O Rust lê tudo numa consulta só (github_triagem.rs), sem cache em disco. Aqui ficam o
// formato, os filtros, os textos de cada estado e a regra de quando uma resposta ainda vale. Só leitura:
// nada daqui escreve no GitHub, e título ou texto de terceiros são mostrados só com textContent.

import { ask, type AskResult } from "./ask";
import { t } from "../i18n/runtime";
import { ciLine } from "./aba-github";
import { safeGitHubUrl, type CIState, type ReviewState } from "./github";

/** O estado da PR, escrito em texto na tela (nunca só pela cor). */
export type EstadoPr = "aberta" | "rascunho" | "fechada" | "integrada";

/** O CI da PR, já conferido contra a cabeça dela pelo Rust. "nenhum" e "desconhecido" nunca são verdes. */
export type ChecksPr =
  | "pendente"
  | "verde"
  | "vermelho"
  | "desconhecido"
  | "nenhum";

/** O filtro da lista de PRs: todas ou um estado. */
export type FiltroPr = "todas" | EstadoPr;

export interface PrTriagem {
  number: number;
  title: string;
  url: string;
  autor: string;
  estado: EstadoPr;
  checks: ChecksPr;
  revisao: ReviewState;
  /** `null` enquanto o GitHub calcula: não é conflito, e também não é "sem conflito". */
  conflito: boolean | null;
  /** ISO 8601, como o GitHub manda. */
  criadaEm: string;
  /** SHA da cabeça da PR (`headRefOid`), quando informado pelo GitHub (MC06). */
  headSha?: string | null;
}

export interface IssueTriagem {
  number: number;
  title: string;
  url: string;
  autor: string;
  criadaEm: string;
}

export interface ReleaseTriagem {
  nome: string;
  url: string;
  publicadaEm: string;
}

export interface Triagem {
  repo: string;
  prs: PrTriagem[];
  /** Quantas PRs o GitHub diz que há, em todos os estados; maior que `prs` quando passa de 50. */
  prsTotal: number;
  issues: IssueTriagem[];
  /** Quantas issues abertas o GitHub diz que há; maior que `issues` quando passa de 50. */
  issuesTotal: number;
  release: ReleaseTriagem | null;
  /** Unix ms da leitura. */
  lidoEm: number;
}

/** O que a aba mostra do repositório escolhido: lendo, falhou (sem dados) ou com a triagem. */
export type TriagemEstado =
  | { kind: "loading" }
  | { kind: "error"; text: string }
  | { kind: "ready"; triagem: Triagem };

/** A triagem aberta na aba: o repositório, o filtro das PRs e o estado da leitura. */
export interface TriagemAberta {
  repo: string;
  filtro: FiltroPr;
  estado: TriagemEstado;
}

/** Os filtros na ordem em que aparecem. */
export const FILTROS_PR: readonly FiltroPr[] = [
  "todas",
  "aberta",
  "rascunho",
  "fechada",
  "integrada",
];

/** O nome do estado da PR, escrito. */
export function rotuloEstadoPr(estado: EstadoPr): string {
  switch (estado) {
    case "aberta":
      return t("Pull request open");
    case "rascunho":
      return t("Draft");
    case "fechada":
      return t("Closed without merge");
    case "integrada":
      return t("Merged");
  }
}

/** O nome do filtro: "Tudo" ou o estado. */
export function rotuloFiltroPr(filtro: FiltroPr): string {
  return filtro === "todas" ? t("All") : rotuloEstadoPr(filtro);
}

/** As PRs do filtro, na ordem que o GitHub deu (as mais recentes primeiro). */
export function filtrarPrs(
  prs: readonly PrTriagem[],
  filtro: FiltroPr,
): PrTriagem[] {
  return filtro === "todas" ? [...prs] : prs.filter((p) => p.estado === filtro);
}

/** O estado do CI escrito: "CI: passing", "CI: failing", "CI: running", "CI: unknown" ou "No checks". */
export function rotuloChecks(checks: ChecksPr): string {
  switch (checks) {
    case "pendente":
      return ciLine("pending");
    case "verde":
      return ciLine("success");
    case "vermelho":
      return ciLine("failure");
    case "desconhecido":
      return ciLine("unknown");
    case "nenhum":
      return t("No checks");
  }
}

/**
 * A classe de cor do chip do CI. Só `verde` ganha o tom de sucesso: "sem checks" e "desconhecido" ficam
 * no cinza neutro ("unknown"), nunca no verde.
 */
export function corChecks(checks: ChecksPr): CIState {
  switch (checks) {
    case "pendente":
      return "pending";
    case "verde":
      return "success";
    case "vermelho":
      return "failure";
    default:
      return "unknown";
  }
}

/** O conflito escrito: o GitHub confirmou, confirmou que não há, ou ainda está calculando. */
export function rotuloConflito(conflito: boolean | null): string {
  if (conflito === true) return t("Conflict");
  if (conflito === false) return t("No conflict");
  return t("Conflict: still checking");
}

/** "50 de 230": quantas foram lidas de quantas existem. */
export function contagemDe(lidas: number, total: number): string {
  return t("{shown} of {total}", {
    shown: String(lidas),
    total: String(total),
  });
}

/**
 * A resposta de uma leitura ainda vale? Só se o repositório aberto na tela é o dela e nenhuma leitura mais
 * nova foi pedida depois dela (a de um repositório anterior, ou de antes de fechar o painel, é descartada).
 */
export function triagemAindaValida(
  abertoAgora: string | null,
  ultimaLeitura: number,
  repoDaLeitura: string,
  leitura: number,
): boolean {
  return (
    abertoAgora === repoDaLeitura &&
    ultimaLeitura === leitura &&
    repoDaLeitura.length > 0
  );
}

/** Link para a aba Checks/Actions de uma PR da triagem, validado contra github.com. */
export function prTriagemActionsLink(p: Pick<PrTriagem, "url">): string | null {
  const base = safeGitHubUrl(p.url);
  if (!base) return null;
  const clean = base.replace(/\/+$/, "");
  return safeGitHubUrl(`${clean}/checks`);
}

export const GithubTriagemBridge = {
  /** A triagem de um repositório `dono/nome` da conta do `gh`. Sem cache: cada leitura vai ao GitHub. */
  ler: (repo: string): Promise<AskResult<Triagem>> =>
    ask<Triagem>("github_triagem_ler", { repo }),
};
