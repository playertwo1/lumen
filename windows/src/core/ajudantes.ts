// J12.1: a configuração dos ajudantes de repositório. A parte pura (validação e rótulos) e a ponte
// com os comandos do Rust (src-tauri/src/ajudantes/). Tudo vem desligado; só o dono liga, num clique.
// Sem timer: a página lê quando abre e depois de cada clique.

import { askT as ask, type AskResult } from "./ask";
import { N_, t } from "../i18n/runtime";

export interface RepoConfig {
  repo: string;
  revisor: boolean;
  triagem: boolean;
  consertaCi: boolean;
  autonomo: boolean;
}

export type AjudanteId = "revisor" | "triagem" | "consertaCi";

export type AjudantesResult<T> = AskResult<T>;

export const AJUDANTES: { id: AjudanteId; nome: string; nota: string }[] = [
  {
    id: "revisor",
    nome: N_("PR reviewer"),
    nota: N_("Reviews each new PR, in the PR's language."),
  },
  {
    id: "triagem",
    nome: N_("Issue triage"),
    nota: N_("Says what a new issue is missing or whether it is a duplicate."),
  },
  {
    id: "consertaCi",
    nome: N_("CI fixer"),
    nota: N_("When CI on main fails, leaves a draft PR with the fix."),
  },
];

export const MAX_REPOS = 30;

/** `dono/repositório`, o mesmo formato que o Rust aceita (o Rust revalida). */
export function repoError(raw: string): string | null {
  const parts = raw.trim().split("/");
  const ok = (p: string) =>
    /^[A-Za-z0-9._-]{1,100}$/.test(p) &&
    !p.startsWith("-") &&
    p !== "." &&
    p !== "..";
  if (parts.length !== 2 || !ok(parts[0]) || !ok(parts[1]))
    return t("Use the owner/repository format.");
  return null;
}

export function semAjudante(repo: string): RepoConfig {
  return {
    repo,
    revisor: false,
    triagem: false,
    consertaCi: false,
    autonomo: false,
  };
}

export function algumLigado(c: RepoConfig): boolean {
  return c.revisor || c.triagem || c.consertaCi;
}

/** Muda um ajudante; o Autônomo cai junto quando o último ajudante é desligado (o Rust faz o mesmo). */
export function comAjudante(
  c: RepoConfig,
  id: AjudanteId,
  on: boolean,
): RepoConfig {
  const next = { ...c, [id]: on };
  return algumLigado(next) ? next : { ...next, autonomo: false };
}

export function comAutonomo(c: RepoConfig, on: boolean): RepoConfig {
  return { ...c, autonomo: on && algumLigado(c) };
}

// A mensagem que o Rust devolve já é a chave em inglês; N_ a deixa à vista do teste de i18n.
export const ERRO_DO_RUST = N_("Repository limit reached.");

// ── A pasta de cada repositório (J12.3, J12.4) ──

export interface PastasView {
  /** As pastas das sessões, entre as quais o dono escolhe. */
  sessoes: string[];
  associacoes: { repo: string; pasta: string }[];
  /** Repositórios com revisor ou triagem ligados e sem pasta utilizável: esses não rodam. */
  semPasta: string[];
}

export interface AtividadeRepo {
  rodando: boolean;
  pendentes: number;
  recentes: {
    ajudante: string;
    resumo: string;
    estado: string;
    emMs: number;
  }[];
}

// Mensagens que o Rust devolve já como chave em inglês; N_ as deixa à vista do teste de i18n.
export const ERRO_PASTA = N_("Pick a valid local Git repository folder.");

export function pastaDe(v: PastasView, repo: string): string {
  return (
    v.associacoes.find((a) => a.repo.toLowerCase() === repo.toLowerCase())
      ?.pasta ?? ""
  );
}

/** O revisor, a triagem e o conserta CI precisam da cópia local (a worktree nasce dela). */
export function precisaDePasta(c: RepoConfig): boolean {
  return c.revisor || c.triagem || c.consertaCi;
}

/** O nome curto da pasta para o menu (o caminho inteiro fica no título). */
export function nomeDaPasta(pasta: string): string {
  const partes = pasta.replace(/[\\/]+$/, "").split(/[\\/]/);
  return partes[partes.length - 1] || pasta;
}

// ── As propostas dos ajudantes (cartões; o dono publica com um clique) ──

export type EstadoDoCartao =
  | "proposed"
  | "awaiting"
  | "allowed"
  | "denied"
  | "expired"
  | "executing"
  | "confirmed"
  | "failed"
  | "indeterminate";

export interface Proposta {
  id: string;
  ajudante: "revisor" | "triagem" | "consertaCi";
  acaoId: "comentar_pr" | "comentar_issue" | "pr_rascunho";
  repo: string;
  numero: number;
  titulo: string;
  corpo: string;
  /** A correção do conserta CI, em diff; vazio nos outros ajudantes. */
  diff: string;
  /** O cartão pode abrir o PR em rascunho (só o do conserta CI com mudanças que o Lumen consegue enviar). */
  podeAbrirPr: boolean;
  /** Uma nota do Lumen sobre o cartão (por exemplo, o limite do dia do Autônomo). */
  aviso: string;
  terminou: boolean;
  agente: string;
  estado: EstadoDoCartao;
  criadoMs: number;
  prazoMs: number;
  recibo: {
    desfecho: EstadoDoCartao;
    mensagem: string;
    emMs: number;
    publicado: boolean;
    link: string | null;
  } | null;
}

/** O rótulo do cartão: `dono/repo #7`; o conserta CI não tem número. Texto, nunca HTML. */
export function alvoDaProposta(p: Proposta): string {
  return p.numero > 0 ? `${p.repo} #${p.numero}` : p.repo;
}

export function tipoDaProposta(p: Proposta): string {
  if (p.ajudante === "consertaCi") return t("CI fix");
  return p.acaoId === "comentar_issue" ? t("Issue reply") : t("PR review");
}

/** O cartão pode ser publicado com um clique? Só comentário que espera o dono; o PR em rascunho do conserta CI tem o botão próprio (`podeAbrirPrRascunho`). */
export function podePublicar(p: Proposta): boolean {
  return (
    p.estado === "awaiting" &&
    p.acaoId !== "pr_rascunho" &&
    p.corpo.trim() !== ""
  );
}

/** O botão "Abrir PR em rascunho": só no cartão do conserta CI que espera o dono e tem mudanças enviáveis. O clique de risco alto vem na ilha, toda vez. */
export function podeAbrirPrRascunho(p: Proposta): boolean {
  return p.estado === "awaiting" && p.acaoId === "pr_rascunho" && p.podeAbrirPr;
}

/** O que o cartão diz sobre onde ele está. */
export function situacaoDaProposta(p: Proposta): string {
  if (p.estado === "awaiting")
    return t("Waiting for you. Nothing was published.");
  if (p.estado === "executing") return t("Publishing...");
  if (p.recibo) return p.recibo.mensagem;
  return t("Nothing was published.");
}

// Mensagens que o Rust devolve já como chave em inglês; N_ as deixa à vista do teste de i18n.
export const ERROS_DE_PUBLICACAO = [
  N_("This kind of proposal cannot be published from here yet."),
  N_("This proposal has no text to publish."),
  N_("This proposal was already decided."),
  N_("Proposal not found."),
  N_("Daily limit reached for this repository: publish it with your click."),
  // O PR em rascunho do conserta CI (J12.5).
  N_("This proposal cannot open a draft PR."),
  N_("Open the Lumen island and turn off the pause to open a draft PR."),
  N_("A draft PR is already being opened."),
  N_(
    "The repository, the commit or the token changed or cannot be used; nothing was created.",
  ),
  N_(
    "The branch already exists on GitHub; nothing was created or overwritten.",
  ),
  N_("Could not read GitHub; nothing was created."),
  N_(
    "Draft PR not opened: confirmation missing or declined; nothing was created.",
  ),
  N_("Review the repository, the branch and the title; nothing was created."),
];

export const AjudantesBridge = {
  listar: () => ask<RepoConfig[]>("ajudantes_listar"),
  gravar: (config: RepoConfig) =>
    ask<RepoConfig[]>("ajudantes_gravar", { config }),
  remover: (repo: string) => ask<RepoConfig[]>("ajudantes_remover", { repo }),
  pastas: () => ask<PastasView>("ajudantes_pastas"),
  associar: (repo: string, pasta: string | null) =>
    ask<PastasView>("ajudantes_associar", { repo, pasta }),
  escolherPasta: () => ask<string | null>("ajudantes_escolher_pasta"),
  atividade: (repo: string) =>
    ask<AtividadeRepo>("ajudantes_atividade", { repo }),
  propostas: () => ask<Proposta[]>("ajudantes_propostas"),
  descartar: (id: string) => ask<Proposta[]>("ajudantes_descartar", { id }),
  publicar: (id: string) => ask<Proposta[]>("ajudantes_publicar", { id }),
  abrirPr: (id: string) => ask<Proposta[]>("ajudantes_abrir_pr", { id }),
};
