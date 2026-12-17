// AP02 · Interesses do radar no Hub: a parte pura da seção. Quem guarda, cria, aceita, recusa, pausa,
// retoma e remove é o Rust (src-tauri/src/vigia/interesses.rs). Aqui só se rotula cada interesse e se diz
// qual pedido ele manda. A lista não traz texto de página, e cada ação manda só o id opaco do interesse.
// Sem timer: a lista é lida quando a página abre e depois de cada ação.

import { ask } from "./ask";
import { clock } from "./vigia";
import { t } from "../i18n/i18n";

export type EstadoInteresse = "ativo" | "pausado" | "sugerido";
export type FonteInteresse = "dono" | "lumen";
export type AcaoInteresse =
  | "aceitar"
  | "recusar"
  | "pausar"
  | "retomar"
  | "remover";

export interface InteresseRadar {
  id: string;
  /** O tema que o dono escreveu (ou que o Lumen sugeriu). Nunca texto de página. */
  tema: string;
  fonte: FonteInteresse;
  estado: EstadoInteresse;
  /** Desde quando o estado atual vale, em ms UTC. */
  desdeMs: number;
}

export interface ListaInteresses {
  /** Ativos e pausados. */
  ativos: InteresseRadar[];
  /** Sugeridos pelo Lumen que ainda esperam o aceite do dono. */
  sugeridos: InteresseRadar[];
}

export const InteressesBridge = {
  lista: () => ask<ListaInteresses>("vigia_interesses"),
  /** Cria um interesse escrito pelo dono. O Rust valida o tema e devolve o erro curto. */
  criar: (tema: string) =>
    ask<ListaInteresses>("vigia_interesse_criar", { tema }),
  acao: (id: string, acao: AcaoInteresse) =>
    ask<ListaInteresses>("vigia_interesse_acao", { pedido: { id, acao } }),
};

/** Aceita só a lista no formato do Rust; a resposta de outras pontes não passa. */
export function listaInteressesValida(
  value: unknown,
): value is ListaInteresses {
  if (value === null || typeof value !== "object") return false;
  const v = value as ListaInteresses;
  if (!Array.isArray(v.ativos) || !Array.isArray(v.sugeridos)) return false;
  return [...v.ativos, ...v.sugeridos].every(
    (i: InteresseRadar) =>
      i !== null &&
      typeof i === "object" &&
      typeof i.id === "string" &&
      typeof i.tema === "string" &&
      typeof i.desdeMs === "number",
  );
}

/** Quem escreveu ou sugeriu o interesse. */
export function fonteLabel(fonte: FonteInteresse): string {
  return fonte === "lumen" ? t("Suggested by Lumen") : t("Written by you");
}

/** "Desde 05/12 14:30", na hora local do computador. */
export function desdeLabel(desdeMs: number): string {
  return t("Since {when}", { when: clock(desdeMs) });
}

/**
 * As ações que a linha de um interesse oferece, na ordem em que aparecem. Sugerido aceita ou recusa
 * (recusar tem ação própria e guarda só o id); ativo pausa ou continua, e sempre remove. Nada além disso.
 */
export function acoesDoInteresse(item: InteresseRadar): AcaoInteresse[] {
  if (item.estado === "sugerido") return ["aceitar", "recusar"];
  return [item.estado === "pausado" ? "retomar" : "pausar", "remover"];
}
