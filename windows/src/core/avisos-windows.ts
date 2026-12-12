// Avisos do Windows (src-tauri/src/avisos_windows) na página: o que o Rust entrega e as regras puras do
// cartão. Rust só manda códigos e textos; as frases são escolhidas aqui, em português. O texto dos avisos
// só vive na memória da página: nada é guardado, e o código de verificação só vai para a área de
// transferência no clique do dono.

import { codigoDoTexto } from "./codigo-verificacao";

export const AVISOS_WINDOWS_ID = "integration_avisos_windows";
export const AVISOS_WINDOWS_COLOR = "#8B93FF";

export type AcessoAvisos = "unspecified" | "allowed" | "denied" | "unavailable";

/** Aviso em src-tauri/src/avisos_windows/mod.rs. */
export interface AvisoWindows {
  id: string;
  appId: string;
  appName: string;
  title: string;
  body: string;
  /** Unix ms. */
  at: number;
}

export interface AvisosIslandView {
  enabled: boolean;
  access: AcessoAvisos;
  /** O mais novo primeiro. */
  notices: AvisoWindows[];
}

export interface AppAvisos {
  id: string;
  name: string;
  on: boolean;
  covered: boolean;
}

export interface AvisosSettingsView {
  enabled: boolean;
  skipCovered: boolean;
  access: AcessoAvisos;
  apps: AppAvisos[];
}

export interface AvisosPillEvent {
  kind: "notice";
  notice: AvisoWindows;
}

export const AVISOS_OCIOSO: AvisosIslandView = {
  enabled: false,
  access: "unspecified",
  notices: [],
};

/** O resumo "Enquanto você estava fora" que a fila deixa para a ilha mostrar. */
export interface ResumoNaIlha {
  total: number;
  linhas: string[];
  /** Cada linha tem o seu aviso: o código do resumo é o do último de cada grupo. */
  aberto: boolean;
}

/** A cópia da página do que o Rust guarda. */
export const AvisosWindows = {
  view: { ...AVISOS_OCIOSO } as AvisosIslandView,
  resumo: null as ResumoNaIlha | null,
};

export function acessoRotulo(a: AcessoAvisos): string {
  switch (a) {
    case "allowed":
      return "Permitido pelo Windows";
    case "denied":
      return "O Windows negou o acesso";
    case "unavailable":
      return "Este computador não oferece a leitura de avisos";
    default:
      return "O Windows ainda não perguntou";
  }
}

/** O botão "Permitir" só faz sentido quando o Windows ainda não perguntou ou o dono negou. */
export function podePermitir(a: AcessoAvisos): boolean {
  return a === "unspecified" || a === "denied";
}

/** O que o cartão mostra de um aviso: o título e o corpo já vêm cortados pelo Rust. */
export function codigoDoAviso(
  n: Pick<AvisoWindows, "title" | "body">,
): string | null {
  return codigoDoTexto(n.title, n.body);
}

/** A conversa de um aviso para agrupar: o título (nome de quem escreveu) dentro do app. */
export function conversaDoAviso(
  n: Pick<AvisoWindows, "title" | "appName">,
): string {
  const titulo = n.title.trim();
  return titulo && titulo !== n.appName ? titulo : n.appName;
}

export function cartaoVazio(v: AvisosIslandView): string {
  if (v.access === "denied")
    return "O Windows negou o acesso. Abra Ajustes → Integrações → Avisos do Windows.";
  if (v.access !== "allowed")
    return "Para ver os avisos do Windows aqui, permita em Ajustes → Integrações → Avisos do Windows.";
  if (!v.enabled)
    return "A leitura está desligada. Ligue em Ajustes → Integrações → Avisos do Windows.";
  return "Nenhum aviso por enquanto.";
}
