// Missões do Lumen (AP04.6): a parte pura da ficha no Hub. Quem decide o estado, aprova e retoma é o
// Rust (src-tauri/src/proativo/missao.rs); aqui só se rotula a ficha e se diz qual pedido ela manda.
// A ficha não tem conteúdo de mensagem: objetivo, nomes das ferramentas, progresso, modo, permissões.
// Sem timer: a lista é lida quando a página abre e depois de cada ação.

import { ask } from "./ask";
import { t } from "../i18n/i18n";

export type ModoMissao =
  | "somente_na_sessao"
  | "segundo_plano_local"
  | "navegador_pessoal"
  | "navegador_isolado"
  | "pc_disponivel"
  | "servidor_futuro";

export type EstadoMissao =
  | "ativa"
  | "pausada"
  | "cancelada"
  | "aguardando aprovação";

export type AcaoMissao = "aprovar" | "pausar" | "retomar" | "cancelar";

export interface FichaMissao {
  id: string;
  objetivo: string;
  /** Vazio quando a missão não define um resultado próprio. */
  resultadoEsperado: string;
  /** Nome de cada ferramenta da missão, na ordem dos passos. */
  etapas: string[];
  progressoFeitos: number;
  progressoTotal: number;
  modo: ModoMissao;
  motivoModo: string;
  permissoes: string[];
  proximaExecucaoMs: number | null;
  estado: EstadoMissao;
  revisarUtilidade: boolean;
  /** A impressão do conteúdo que o dono está vendo. Aprovar manda esta mesma impressão. */
  impressao: string;
}

export const MissoesBridge = {
  list: () => ask<FichaMissao[]>("proativo_missoes"),
  acao: (id: string, acao: AcaoMissao, impressao: string | null = null) =>
    ask<FichaMissao[]>("proativo_missao_acao", {
      pedido: { id, acao, impressao },
    }),
};

/** Lista as fichas só se a resposta tem o formato esperado; senão, não há lista para mostrar. */
export function fichasValidas(value: unknown): value is FichaMissao[] {
  return (
    Array.isArray(value) &&
    value.every(
      (f) =>
        f !== null &&
        typeof f === "object" &&
        typeof (f as FichaMissao).id === "string" &&
        typeof (f as FichaMissao).objetivo === "string" &&
        typeof (f as FichaMissao).estado === "string" &&
        Array.isArray((f as FichaMissao).etapas),
    )
  );
}

/** O que a ficha oferece agora. Cancelada não oferece nada: o cancelamento não volta. */
export function acoesDaFicha(f: FichaMissao): AcaoMissao[] {
  switch (f.estado) {
    case "ativa":
      return ["pausar", "cancelar"];
    case "pausada":
      return ["retomar", "cancelar"];
    case "aguardando aprovação":
      return ["aprovar", "cancelar"];
    default:
      return [];
  }
}

export function estadoLabel(estado: EstadoMissao): string {
  switch (estado) {
    case "ativa":
      return t("Active");
    case "pausada":
      return t("Paused");
    case "cancelada":
      return t("Cancelled");
    default:
      return t("Waiting for your approval");
  }
}

export function modoLabel(modo: ModoMissao): string {
  switch (modo) {
    case "somente_na_sessao":
      return t("Only in the session");
    case "segundo_plano_local":
      return t("Local background");
    case "navegador_pessoal":
      return t("Personal browser");
    case "navegador_isolado":
      return t("Isolated browser");
    case "pc_disponivel":
      return t("PC available");
    default:
      return t("Future server");
  }
}

/** "1 de 3 etapas verificadas", a partir do que o núcleo contou. */
export function progressoTexto(f: FichaMissao): string {
  return t("{done} of {total} steps verified", {
    done: String(f.progressoFeitos),
    total: String(f.progressoTotal),
  });
}

/** Dica de cada ação, para o teclado e o leitor de tela. */
export function dicaDaAcao(acao: AcaoMissao): string {
  switch (acao) {
    case "pausar":
      return t("Pauses only this mission. It stops before the next step.");
    case "retomar":
      return t("Resumes only with your approval of this version.");
    case "aprovar":
      return t("Approves the content you are reading now.");
    default:
      return t("Cancels for good. It cannot be resumed or approved again.");
  }
}
