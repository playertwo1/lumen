// AP02 · Interesses do radar no Hub: a parte pura da seção. Quem guarda, cria, aceita, recusa, pausa,
// retoma e remove é o Rust (src-tauri/src/vigia/interesses.rs). Aqui só se rotula cada interesse e se diz
// qual pedido ele manda. A lista não traz texto de página, e cada ação manda só o id opaco do interesse.
// Sem timer: a lista é lida quando a página abre e depois de cada ação.

import { ask } from "./ask";
import { clock, type Watcher } from "./vigia";
import { t } from "../i18n/runtime";

export type EstadoInteresse = "ativo" | "pausado" | "sugerido";
export type FonteInteresse = "dono" | "lumen";
export type AcaoInteresse =
  | "aceitar"
  | "recusar"
  | "pausar"
  | "retomar"
  | "corrigir"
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
  acao: (id: string, acao: AcaoInteresse, novoTema?: string) =>
    ask<ListaInteresses>("vigia_interesse_acao", {
      pedido: {
        id,
        acao,
        ...(novoTema !== undefined ? { novoTema } : {}),
      },
    }),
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

/** Monta o alvo de um vigia `radar` no formato esperado pelo Rust (`<interest_id>|<url>`). */
export function formatRadarTarget(interestId: string, url: string): string {
  return `${interestId.trim()}|${url.trim()}`;
}

export interface RadarTargetParts {
  interestId: string;
  url: string;
  host: string;
}

/** Separa `<interest_id>|<url>` de um vigia `radar`; devolve `null` se inválido. */
export function parseRadarTarget(target: string): RadarTargetParts | null {
  const sep = target.indexOf("|");
  if (sep <= 0) return null;
  const interestId = target.slice(0, sep).trim();
  const url = target.slice(sep + 1).trim();
  if (!/^int-[A-Za-z0-9_-]{1,60}$/.test(interestId)) return null;
  try {
    const parsed = new URL(url);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      !parsed.hostname
    ) {
      return null;
    }
    return { interestId, url, host: parsed.hostname };
  } catch {
    return null;
  }
}

/** Valida a URL informada para vincular a um interesse do radar; `null` quando válida. */
export function validarUrlRadar(raw: string): string | null {
  const v = raw.trim();
  if (!v || /\s/.test(v)) {
    return t("Type the full URL of an allowed site (https://…).");
  }
  try {
    const parsed = new URL(v);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      !parsed.hostname
    ) {
      return t("Type the full URL of an allowed site (https://…).");
    }
    return null;
  } catch {
    return t("Type the full URL of an allowed site (https://…).");
  }
}

/** Encontra o vigia `radar` vinculado a este interesse, se houver. */
export function vigiaDoInteresse(
  item: InteresseRadar,
  watchers: Watcher[],
): Watcher | null {
  for (const w of watchers) {
    if (w.kind !== "radar") continue;
    const parsed = parseRadarTarget(w.targetId || w.target);
    if (parsed && parsed.interestId === item.id) return w;
  }
  return null;
}

/** Estado legível em pt-BR do monitoramento do radar para um interesse. */
export function statusMonitoramentoRadar(
  item: InteresseRadar,
  watcher: Watcher | null,
): string {
  if (item.estado === "sugerido") return "";
  if (!watcher) return t("No allowed source linked");
  const parsed = parseRadarTarget(watcher.targetId || watcher.target);
  const host = parsed?.host || watcher.target;
  if (item.estado === "pausado") {
    return t("Monitoring paused ({host})", { host });
  }
  if (watcher.offByFailures) {
    return t("Monitoring stopped after 10 failures ({host})", { host });
  }
  if (!watcher.enabled) {
    return t("Watcher off ({host})", { host });
  }
  if (watcher.radarStatus) {
    return t("Source {host}: {status}", { host, status: watcher.radarStatus });
  }
  return t("Monitoring {host}", { host });
}
