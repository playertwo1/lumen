// J15.0b e M5.3: a chave geral "Pode controlar este PC" e a lista de aplicativos autorizados, mais o
// diagnóstico do Agent Desktop (M5.1). A parte pura (validação) e a ponte com os comandos do Rust
// (src-tauri/src/computer_use/). Tudo vem desligado e vazio; o Rust revalida. Sem timer: lê ao abrir
// a página e depois de cada clique.

import { askT as ask, type AskResult } from "./ask";
import { t } from "../i18n/i18n";

/** Quanto o dono aprova antes de o Lumen agir: um cartão por sequência (padrão), o plano uma vez, ou nunca. */
export type Aprovacao = "cadaPasso" | "umaVez" | "nunca";

export interface ComputadorConfig {
  ligado: boolean;
  apps: string[];
  /** Qualquer aplicativo vale, não só os da lista (os bloqueios de segurança continuam). */
  todosApps?: boolean;
  aprovacao?: Aprovacao;
  /** "Segure Shift direito para pedir ao Lumen". */
  shiftDireito?: boolean;
}

/** A configuração com os campos novos preenchidos (um Rust antigo ou um arquivo antigo não os manda). */
export function configCompleta(
  v: Partial<ComputadorConfig> | null | undefined,
): Required<ComputadorConfig> {
  const aprovacao = v?.aprovacao;
  return {
    ligado: v?.ligado === true,
    apps: Array.isArray(v?.apps) ? v.apps : [],
    todosApps: v?.todosApps === true,
    aprovacao:
      aprovacao === "umaVez" || aprovacao === "nunca" ? aprovacao : "cadaPasso",
    shiftDireito: v?.shiftDireito === true,
  };
}

/** As escolhas de aprovação, na ordem da página: do mais seguro (padrão) ao mais livre. */
export function opcoesDeAprovacao(): [Aprovacao, string][] {
  return [
    ["cadaPasso", t("Each step")],
    ["umaVez", t("Approve the plan once")],
    ["nunca", t("Never (runs directly; Esc stops)")],
  ];
}

/** Ligar "Todos os aplicativos" ou escolher "Nunca" pede uma confirmação curta com o risco numa frase. */
export type Mudanca =
  | { tipo: "todos"; valor: boolean }
  | { tipo: "aprovacao"; valor: Aprovacao };

export function riscoDaMudanca(m: Mudanca): string | null {
  if (m.tipo === "todos" && m.valor) {
    // biome-ignore format: keep double quotes for i18n.test.mjs string scanner
    return t("With \"All apps\" Lumen can read and act in any program on this PC, not only the ones on the list.");
  }
  if (m.tipo === "aprovacao" && m.valor === "nunca") {
    // biome-ignore format: keep double quotes for i18n.test.mjs string scanner
    return t("With \"Never\" Lumen clicks and types without asking you first; only Esc (or Stop) interrupts it between steps.");
  }
  return null;
}

export interface AgenteView {
  estado: "pronto" | "ausente" | "incompativel" | "falhou";
  versao: string | null;
}

export type ComputadorResult<T> = AskResult<T>;

export const MAX_APPS = 20;
export const MAX_NOME = 64;

/** O nome como a lista guarda; `null` se o Rust o recusaria (vazio, longo, com controle, começando com `-`). */
export function nomeDeApp(raw: string): string | null {
  const v = raw.trim();
  if (
    !v ||
    [...v].length > MAX_NOME ||
    v.startsWith("-") ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: rejects ASCII control characters to match Rust validation
    /[\u0000-\u001f\u007f]/.test(v)
  )
    return null;
  return v;
}

/** Acrescenta sem repetir (sem diferenciar maiúsculas). Devolve a lista nova ou o motivo da recusa. */
export function comApp(
  apps: string[],
  raw: string,
): { apps: string[] } | { error: string } {
  const nome = nomeDeApp(raw);
  if (!nome) return { error: t("Invalid app name.") };
  if (apps.some((a) => a.toLowerCase() === nome.toLowerCase())) return { apps };
  if (apps.length >= MAX_APPS)
    return { error: t("The app limit was reached.") };
  return { apps: [...apps, nome] };
}

export function semApp(apps: string[], nome: string): string[] {
  return apps.filter((a) => a !== nome);
}

/** A linha de situação do Agent Desktop em Ajustes. */
export function textoDoAgente(a: AgenteView): string {
  switch (a.estado) {
    case "pronto":
      return t("Agent Desktop installed (version {version}).", {
        version: a.versao ?? "?",
      });
    case "ausente":
      return t(
        "Agent Desktop is not installed. Nothing is tried while it is missing.",
      );
    case "incompativel":
      return t(
        "Agent Desktop version {version} is not supported. Nothing is tried.",
        { version: a.versao ?? "?" },
      );
    default:
      return t("Agent Desktop did not answer. Nothing is tried.");
  }
}

export const ComputadorBridge = {
  config: () => ask<ComputadorConfig>("computador_config"),
  /** Só leitura, aceita também da ilha ("Fazer por mim"). */
  estado: () => ask<ComputadorConfig>("computador_estado"),
  ligar: (ligado: boolean) =>
    ask<ComputadorConfig>("computador_ligar", { ligado }),
  apps: (apps: string[]) => ask<ComputadorConfig>("computador_apps", { apps }),
  todosApps: (todos: boolean) =>
    ask<ComputadorConfig>("computador_todos_apps", { todos }),
  aprovacao: (aprovacao: Aprovacao) =>
    ask<ComputadorConfig>("computador_aprovacao", { aprovacao }),
  shiftDireito: (ligado: boolean) =>
    ask<ComputadorConfig>("computador_shift_direito", { ligado }),
  diagnostico: () => ask<AgenteView>("computador_diagnostico"),
};
