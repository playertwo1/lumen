// Missões do Lumen (AP04.6): a parte pura da ficha no Hub. Quem decide o estado, aprova e retoma é o
// Rust (src-tauri/src/proativo/missao.rs); aqui só se rotula a ficha e se diz qual pedido ela manda.
// A ficha não tem conteúdo de mensagem: objetivo, nomes das ferramentas, progresso, modo, permissões.
// Sem timer: a lista é lida quando a página abre e depois de cada ação.

import { ask } from "./ask";
import { t } from "../i18n/runtime";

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

export type DecisaoProativo = "aprovar" | "recusar";

export type TipoConfirmacaoProativo = "passo" | "missao";

/** Carga do evento `proativo-missao-confirmacao` emitido pelo broker quando um passo ou missão pede confirmação. */
export interface ConfirmacaoPassoEvento {
  ocorrenciaId: string;
  missaoId: string;
  versaoPedido: number;
  passoId: string;
  ferramenta: string;
  impressao: string;
  motivo: string;
  riscoAlto: boolean;
  tipo?: TipoConfirmacaoProativo;
  discreto?: boolean;
}

export type ConfirmacaoPassoNormalizada = ConfirmacaoPassoEvento & {
  tipo: TipoConfirmacaoProativo;
  discreto: boolean;
};

export function normalizarConfirmacaoProativo(
  evento: ConfirmacaoPassoEvento,
): ConfirmacaoPassoNormalizada {
  return {
    ...evento,
    tipo: evento.tipo ?? "passo",
    discreto: evento.discreto ?? false,
  };
}

export type ResultadoRespostaProativo =
  | "efeito"
  | "ignorada"
  | "encaminhada"
  | "recusada";

export interface RespostaProativo {
  resultado: ResultadoRespostaProativo;
  mensagem: string;
}

export const MissoesBridge = {
  list: () => ask<FichaMissao[]>("proativo_missoes"),
  acao: (id: string, acao: AcaoMissao, impressao: string | null = null) =>
    ask<FichaMissao[]>("proativo_missao_acao", {
      pedido: { id, acao, impressao },
    }),
  /** Rotina aprovada vira missão, que nasce esperando a aprovação do dono. */
  deRotina: (id: string, impressao: string) =>
    ask<FichaMissao[]>("proativo_missao_de_rotina", { id, impressao }),
  /** Passos que já esperavam o dono quando a página abriu. */
  confirmacoes: () => ask<ConfirmacaoPassoEvento[]>("proativo_confirmacoes"),
  responder: (
    ocorrenciaId: string,
    versaoPedido: number,
    decisao: DecisaoProativo,
    impressao: string | null,
  ) =>
    ask<RespostaProativo>("proativo_responder", {
      ocorrenciaId,
      versaoPedido,
      decisao,
      impressao,
    }),
};

const RESULTADOS_RESPOSTA = new Set<string>([
  "efeito",
  "ignorada",
  "encaminhada",
  "recusada",
]);

export function confirmacaoPassoValida(
  value: unknown,
): value is ConfirmacaoPassoEvento {
  if (value === null || typeof value !== "object") return false;
  const v = value as ConfirmacaoPassoEvento;
  return (
    typeof v.ocorrenciaId === "string" &&
    v.ocorrenciaId.trim().length > 0 &&
    typeof v.missaoId === "string" &&
    typeof v.versaoPedido === "number" &&
    Number.isFinite(v.versaoPedido) &&
    typeof v.passoId === "string" &&
    typeof v.ferramenta === "string" &&
    typeof v.impressao === "string" &&
    typeof v.motivo === "string" &&
    typeof v.riscoAlto === "boolean" &&
    (v.tipo === undefined || v.tipo === "passo" || v.tipo === "missao") &&
    (v.discreto === undefined || typeof v.discreto === "boolean")
  );
}

export function respostaProativoValida(
  value: unknown,
): value is RespostaProativo {
  if (value === null || typeof value !== "object") return false;
  const v = value as RespostaProativo;
  return (
    typeof v.resultado === "string" &&
    RESULTADOS_RESPOSTA.has(v.resultado) &&
    typeof v.mensagem === "string"
  );
}

export function riscoPassoLabel(riscoAlto: boolean): string {
  return riscoAlto
    ? t("High risk: asks for a click every time")
    : t("Needs your confirmation before running");
}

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
