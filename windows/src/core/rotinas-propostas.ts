// Fila unificada de propostas de rotina: normaliza `PropostaView` (RotinasBridge) e
// `FichaProposta` (PropostasBridge) num único modelo de visualização para a página Rotinas.

import type { FichaProposta } from "./propostas";
import type { PropostaView } from "./rotinas";

export type PropostaUnificada =
  | {
      origem: "ficha";
      chave: string;
      titulo: string;
      ficha: FichaProposta;
    }
  | {
      origem: "rotina";
      chave: string;
      titulo: string;
      proposta: PropostaView;
    };

/** Junta as duas origens numa fila ordenada e determinística, sem perder nenhuma ação. */
export function normalizarPropostas(
  fichas: readonly FichaProposta[],
  propostasRotina: readonly PropostaView[],
): PropostaUnificada[] {
  const unificadas: PropostaUnificada[] = [];
  for (const ficha of fichas) {
    unificadas.push({
      origem: "ficha",
      chave: `ficha:${ficha.id}:${ficha.versao}`,
      titulo: ficha.id,
      ficha,
    });
  }
  for (const proposta of propostasRotina) {
    unificadas.push({
      origem: "rotina",
      chave: `rotina:${proposta.id}`,
      titulo: proposta.nome,
      proposta,
    });
  }
  return unificadas;
}
