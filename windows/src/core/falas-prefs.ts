// Zero-dependency preference helpers and constants for Falas do Lumen so
// settings pages do not pull in core/aba-dia.ts or core/painel.ts.

/** Depois desta hora o bom dia daquele dia é pulado (não vira "boa tarde"). */
export const BOM_DIA_ATE = 12;
/** O horário padrão a partir do qual o bom dia sai (o mesmo do resumo do dia, J9.1). */
export const BOM_DIA_HORA_PADRAO = 8;

/** Uma hora válida de 0 a 11 (o bom dia não começa depois do meio-dia); qualquer outra volta ao padrão. */
export function horaDoBomDia(raw: unknown): number {
  return typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw >= 0 &&
    raw < BOM_DIA_ATE
    ? raw
    : BOM_DIA_HORA_PADRAO;
}

/** O horário padrão do fechar o dia, e a janela em que ele pode sair (antes do silêncio da noite). */
export const FECHAR_DIA_HORA_PADRAO = 18;
export const FECHAR_DIA_ATE = 22;

/** Uma hora válida de 15 a 21; qualquer outra volta ao padrão. */
export function horaDoFecharDia(raw: unknown): number {
  return typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw >= 15 &&
    raw < FECHAR_DIA_ATE
    ? raw
    : FECHAR_DIA_HORA_PADRAO;
}

/** A chave de uma checagem com instrução em `falaCaladas`. */
export function chaveCaladaInstrucao(id: string): string {
  return `instrucao:${id}`;
}

/** Quantas checagens o dono pode guardar, e o tamanho de cada instrução (os mesmos de falas.rs). */
export const MAX_INSTRUCOES = 5;
export const MAX_TEXTO_INSTRUCAO = 300;
