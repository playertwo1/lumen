// J12.1: a configuração dos ajudantes de repositório. A parte pura (validação e rótulos) e a ponte
// com os comandos do Rust (src-tauri/src/ajudantes/). Tudo vem desligado; só o dono liga, num clique.
// Sem timer: a página lê quando abre e depois de cada clique.

import { invoke } from "@tauri-apps/api/core";
import { IS_TAURI } from "./bridge";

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
  { id: "revisor", nome: "Revisor de PR", nota: "Revisa cada PR novo, no idioma do PR." },
  { id: "triagem", nome: "Triagem de issue", nota: "Diz o que falta numa issue nova ou se ela é duplicada." },
  { id: "consertaCi", nome: "Conserta CI", nota: "Quando o CI da main falha, deixa uma PR em rascunho com a correção." },
];

export const MAX_REPOS = 30;

/** `dono/repositório`, o mesmo formato que o Rust aceita (o Rust revalida). */
export function repoError(raw: string): string | null {
  const parts = raw.trim().split("/");
  const ok = (p: string) => /^[A-Za-z0-9._-]{1,100}$/.test(p) && !p.startsWith("-") && p !== "." && p !== "..";
  if (parts.length !== 2 || !ok(parts[0]) || !ok(parts[1])) return "Use o formato dono/repositório.";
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

async function ask<T>(cmd: string, args?: Record<string, unknown>): Promise<AjudantesResult<T>> {
  if (!IS_TAURI) return { ok: false, error: "Disponível só no aplicativo." };
  try {
    return { ok: true, value: await invoke<T>(cmd, args) };
  } catch (err) {
    return { ok: false, error: typeof err === "string" ? err : "Falha ao falar com o aplicativo." };
  }
}

export const AjudantesBridge = {
  listar: () => ask<RepoConfig[]>("ajudantes_listar"),
  gravar: (config: RepoConfig) => ask<RepoConfig[]>("ajudantes_gravar", { config }),
  remover: (repo: string) => ask<RepoConfig[]>("ajudantes_remover", { repo }),
};
