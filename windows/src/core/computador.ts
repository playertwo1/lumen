// J15.0b e M5.3: a chave geral "Pode controlar este PC" e a lista de aplicativos autorizados, mais o
// diagnóstico do Agent Desktop (M5.1). A parte pura (validação) e a ponte com os comandos do Rust
// (src-tauri/src/computer_use/). Tudo vem desligado e vazio; o Rust revalida. Sem timer: lê ao abrir
// a página e depois de cada clique.

import { askT as ask, type AskResult } from "./ask";
import { t } from "../i18n/runtime";

/** Quanto o dono aprova antes de o Lumen agir: um cartão por sequência (padrão), o plano uma vez, ou nunca. */
export type Aprovacao = "cadaPasso" | "umaVez" | "nunca";

/** Como a tecla do agente funciona: segurar para falar (padrão) ou tocar para começar e tocar para parar. */
export type ModoAgente = "segurar" | "alternar";

/** O atalho do agente quando nada foi gravado: o Shift direito, como antes desta opção. */
export const ATALHO_PADRAO: string[] = ["ShiftRight"];

export interface ComputadorConfig {
  ligado: boolean;
  apps: string[];
  /** Qualquer aplicativo vale, não só os da lista (os bloqueios de segurança continuam). */
  todosApps?: boolean;
  aprovacao?: Aprovacao;
  /** Liga ou desliga pedir ao Lumen pela tecla do agente. */
  shiftDireito?: boolean;
  /** As teclas do agente (KeyboardEvent.code). */
  atalhoAgente?: string[];
  modoAgente?: ModoAgente;
}

/** A configuração com os campos novos preenchidos (um Rust antigo ou um arquivo antigo não os manda). */
export function configCompleta(
  v: Partial<ComputadorConfig> | null | undefined,
): Required<ComputadorConfig> {
  const aprovacao = v?.aprovacao;
  const atalho = v?.atalhoAgente;
  return {
    ligado: v?.ligado === true,
    apps: Array.isArray(v?.apps) ? v.apps : [],
    todosApps: v?.todosApps === true,
    aprovacao:
      aprovacao === "umaVez" || aprovacao === "nunca" ? aprovacao : "cadaPasso",
    shiftDireito: v?.shiftDireito === true,
    atalhoAgente:
      Array.isArray(atalho) && atalho.length > 0
        ? [...atalho]
        : [...ATALHO_PADRAO],
    modoAgente: v?.modoAgente === "alternar" ? "alternar" : "segurar",
  };
}

/** As escolhas do modo do agente, na ordem da página. */
export function opcoesDeModo(): [ModoAgente, string][] {
  return [
    ["segurar", t("Hold to talk")],
    ["alternar", t("Tap to start and tap to stop")],
  ];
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

export function riscoDaMudanca(
  m: Mudanca,
  aprovacao: Aprovacao = "cadaPasso",
): string | null {
  if (m.tipo === "todos" && m.valor) {
    const risco = t(
      "Lumen will be able to read, click and type in any app on this PC. Passwords, credential dialogs, Windows elevation prompts, administrator windows and the secrets vault stay blocked.",
    );
    return aprovacao === "nunca"
      ? `${risco} A sua Aprovação está em "Nunca": ele vai agir sem perguntar, e só Esc interrompe.`
      : risco;
  }
  if (m.tipo === "aprovacao" && m.valor === "nunca") {
    return t(
      'With "Never" Lumen clicks and types without asking you first; only Esc (or Stop) interrupts it between steps.',
    );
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

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c <= 0x1f || c === 0x7f) return true;
  }
  return false;
}

/** O nome como a lista guarda; `null` se o Rust o recusaria (vazio, longo, com controle, começando com `-`). */
export function nomeDeApp(raw: string): string | null {
  const v = raw.trim();
  if (!v || [...v].length > MAX_NOME || v.startsWith("-") || hasControlChar(v))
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
  /** O atalho do agente gravado; o Rust recusa conflito com o ditado, o cancelar e outros atalhos. */
  atalhoAgente: (atalho: string[]) =>
    ask<ComputadorConfig>("computador_atalho_agente", { atalho }),
  modoAgente: (modo: ModoAgente) =>
    ask<ComputadorConfig>("computador_modo_agente", { modo }),
  diagnostico: () => ask<AgenteView>("computador_diagnostico"),
};
