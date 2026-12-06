// J15.0b e M5.3: a chave geral "Pode controlar este PC" e a lista de aplicativos autorizados, mais o
// diagnóstico do Agent Desktop (M5.1). A parte pura (validação) e a ponte com os comandos do Rust
// (src-tauri/src/computer_use/). Tudo vem desligado e vazio; o Rust revalida. Sem timer: lê ao abrir
// a página e depois de cada clique.

import { invoke } from "@tauri-apps/api/core";
import { IS_TAURI } from "./bridge";
import { N_, t } from "../i18n/i18n";

export interface ComputadorConfig {
  ligado: boolean;
  apps: string[];
}

export interface AgenteView {
  estado: "pronto" | "ausente" | "incompativel" | "falhou";
  versao: string | null;
}

export type ComputadorResult<T> = { ok: true; value: T } | { ok: false; error: string };

export const MAX_APPS = 20;
export const MAX_NOME = 64;

/** O nome como a lista guarda; `null` se o Rust o recusaria (vazio, longo, com controle, começando com `-`). */
export function nomeDeApp(raw: string): string | null {
  const v = raw.trim();
  if (!v || [...v].length > MAX_NOME || v.startsWith("-") || /[\u0000-\u001f\u007f]/.test(v)) return null;
  return v;
}

/** Acrescenta sem repetir (sem diferenciar maiúsculas). Devolve a lista nova ou o motivo da recusa. */
export function comApp(apps: string[], raw: string): { apps: string[] } | { error: string } {
  const nome = nomeDeApp(raw);
  if (!nome) return { error: t("Invalid app name.") };
  if (apps.some((a) => a.toLowerCase() === nome.toLowerCase())) return { apps };
  if (apps.length >= MAX_APPS) return { error: t("The app limit was reached.") };
  return { apps: [...apps, nome] };
}

export function semApp(apps: string[], nome: string): string[] {
  return apps.filter((a) => a !== nome);
}

/** A linha de situação do Agent Desktop em Ajustes. */
export function textoDoAgente(a: AgenteView): string {
  switch (a.estado) {
    case "pronto":
      return t("Agent Desktop installed (version {version}).", { version: a.versao ?? "?" });
    case "ausente":
      return t("Agent Desktop is not installed. Nothing is tried while it is missing.");
    case "incompativel":
      return t("Agent Desktop version {version} is not supported. Nothing is tried.", { version: a.versao ?? "?" });
    default:
      return t("Agent Desktop did not answer. Nothing is tried.");
  }
}

async function ask<T>(cmd: string, args?: Record<string, unknown>): Promise<ComputadorResult<T>> {
  if (!IS_TAURI) return { ok: false, error: t("Available only in the app.") };
  try {
    return { ok: true, value: await invoke<T>(cmd, args) };
  } catch (err) {
    return { ok: false, error: t(typeof err === "string" ? err : N_("Could not reach the app.")) };
  }
}

export const ComputadorBridge = {
  config: () => ask<ComputadorConfig>("computador_config"),
  ligar: (ligado: boolean) => ask<ComputadorConfig>("computador_ligar", { ligado }),
  apps: (apps: string[]) => ask<ComputadorConfig>("computador_apps", { apps }),
  diagnostico: () => ask<AgenteView>("computador_diagnostico"),
};
