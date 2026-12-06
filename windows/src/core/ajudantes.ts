// J12.1: a configuração dos ajudantes de repositório. A parte pura (validação e rótulos) e a ponte
// com os comandos do Rust (src-tauri/src/ajudantes/). Tudo vem desligado; só o dono liga, num clique.
// Sem timer: a página lê quando abre e depois de cada clique.

import { invoke } from "@tauri-apps/api/core";
import { IS_TAURI } from "./bridge";
import { N_, t } from "../i18n/i18n";

export interface RepoConfig {
  repo: string;
  revisor: boolean;
  triagem: boolean;
  consertaCi: boolean;
  autonomo: boolean;
}

export type AjudanteId = "revisor" | "triagem" | "consertaCi";

export type AjudantesResult<T> = { ok: true; value: T } | { ok: false; error: string };

export const AJUDANTES: { id: AjudanteId; nome: string; nota: string }[] = [
  { id: "revisor", nome: N_("PR reviewer"), nota: N_("Reviews each new PR, in the PR's language.") },
  { id: "triagem", nome: N_("Issue triage"), nota: N_("Says what a new issue is missing or whether it is a duplicate.") },
  { id: "consertaCi", nome: N_("CI fixer"), nota: N_("When CI on main fails, leaves a draft PR with the fix.") },
];

export const MAX_REPOS = 30;

/** `dono/repositório`, o mesmo formato que o Rust aceita (o Rust revalida). */
export function repoError(raw: string): string | null {
  const parts = raw.trim().split("/");
  const ok = (p: string) => /^[A-Za-z0-9._-]{1,100}$/.test(p) && !p.startsWith("-") && p !== "." && p !== "..";
  if (parts.length !== 2 || !ok(parts[0]) || !ok(parts[1])) return t("Use the owner/repository format.");
  return null;
}

export function semAjudante(repo: string): RepoConfig {
  return { repo, revisor: false, triagem: false, consertaCi: false, autonomo: false };
}

export function algumLigado(c: RepoConfig): boolean {
  return c.revisor || c.triagem || c.consertaCi;
}

/** Muda um ajudante; o Autônomo cai junto quando o último ajudante é desligado (o Rust faz o mesmo). */
export function comAjudante(c: RepoConfig, id: AjudanteId, on: boolean): RepoConfig {
  const next = { ...c, [id]: on };
  return algumLigado(next) ? next : { ...next, autonomo: false };
}

export function comAutonomo(c: RepoConfig, on: boolean): RepoConfig {
  return { ...c, autonomo: on && algumLigado(c) };
}

// A mensagem que o Rust devolve já é a chave em inglês; N_ a deixa à vista do teste de i18n.
export const ERRO_DO_RUST = N_("Repository limit reached.");

async function ask<T>(cmd: string, args?: Record<string, unknown>): Promise<AjudantesResult<T>> {
  if (!IS_TAURI) return { ok: false, error: t("Available only in the app.") };
  try {
    return { ok: true, value: await invoke<T>(cmd, args) };
  } catch (err) {
    return { ok: false, error: t(typeof err === "string" ? err : N_("Could not reach the app.")) };
  }
}

export const AjudantesBridge = {
  listar: () => ask<RepoConfig[]>("ajudantes_listar"),
  gravar: (config: RepoConfig) => ask<RepoConfig[]>("ajudantes_gravar", { config }),
  remover: (repo: string) => ask<RepoConfig[]>("ajudantes_remover", { repo }),
};
