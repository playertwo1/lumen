// Rotinas do Lumen (J9.5 a J9.8): a parte pura da página do Hub. Quem valida, aprova e roda é o Rust
// (src-tauri/src/rotinas/); aqui só se rotula e se chama o comando, sem timer. O modelo propõe, o
// clique do dono salva e aprova. Texto de ferramenta e argumento entra na tela como texto.

import { ask, type AskResult } from "./ask";
import { t } from "../i18n/runtime";
import type { VigiaKind } from "./vigia";

export type Risco = "low" | "medium" | "high";

export interface PassoView {
  ferramenta: string;
  descricao: string;
  risco: Risco | null;
  argumentos: Record<string, unknown>;
  previa?: string;
}

export interface Horario {
  hora: number;
  minuto: number;
  ate?: string | null;
  /** Dias da semana (0 = segunda … 6 = domingo); vazio ou ausente = todo dia. */
  dias?: number[];
  /** aaaa-mm-dd: roda uma vez só, neste dia. */
  em?: string | null;
}

export interface UltimaExecucao {
  emMs: number;
  fim: string;
  passo: number | null;
  erroCategoria?: string | null;
}

export interface RotinaView {
  id: string;
  nome: string;
  passos: PassoView[];
  horario: Horario | null;
  vigia: string | null;
  aprovada: boolean;
  impressao: string;
  erro: string | null;
  ultima: UltimaExecucao | null;
}

export interface PropostaView {
  id: string;
  nome: string;
  passos: PassoView[];
  horario: Horario | null;
  erro: string | null;
}

export interface FerramentaView {
  id: string;
  descricao: string;
  risco: Risco;
  esquema: unknown;
}

export interface RotinasView {
  rotinas: RotinaView[];
  propostas: PropostaView[];
  ferramentas: FerramentaView[];
  maxPassos: number;
  maxNome: number;
  vigias: VigiaOpcao[];
  cerebroDisponivel?: boolean;
}

export interface RascunhoFrase {
  nome: string;
  passos: { ferramenta: string; argumentos: Record<string, unknown> }[];
  horario?: Horario | null;
  vigia?: string | null;
}

export type ResultadoFrase =
  | { kind: "ready"; rascunho: RascunhoFrase }
  | { kind: "needsMore"; mensagem: string }
  | { kind: "refused"; motivo: string }
  | { kind: "notRoutine"; mensagem: string };

export interface VigiaOpcao {
  id: string;
  kind: VigiaKind;
  target: string;
}

export interface Entrada {
  id?: string | null;
  nome: string;
  passos: { ferramenta: string; argumentos: Record<string, unknown> }[];
  horario?: Horario | null;
  vigia?: string | null;
}

export type RotinasResult<T> = AskResult<T>;

export const RotinasBridge = {
  view: () => ask<RotinasView>("rotinas_view"),
  readSentence: (frase: string) =>
    ask<ResultadoFrase>("rotinas_ler_frase", { frase }),
  save: (entrada: Entrada) => ask<RotinasView>("rotinas_salvar", { entrada }),
  approve: (id: string, impressao: string) =>
    ask<RotinasView>("rotinas_aprovar", { id, impressao }),
  remove: (id: string) => ask<RotinasView>("rotinas_apagar", { id }),
  approveProposal: (id: string) =>
    ask<RotinasView>("rotinas_proposta_aprovar", { id }),
  dismissProposal: (id: string) =>
    ask<RotinasView>("rotinas_proposta_descartar", { id }),
  run: (id: string) => ask<string>("rotinas_rodar", { id }),
};

export function riscoLabel(risco: Risco | null): string {
  switch (risco) {
    case "low":
      return t("Low risk");
    case "medium":
      return t("Medium risk");
    case "high":
      return t("High risk: asks for a click every time");
    default:
      return t("Unknown tool");
  }
}

const dois = (n: number) => String(n).padStart(2, "0");

/** "07:30" ou "07:30 até 2026-12-11". */
export function horarioLabel(h: Horario | null): string {
  if (!h) return "";
  const hora = `${dois(h.hora)}:${dois(h.minuto)}`;
  if (h.em)
    return `Uma vez, em ${h.em.split("-").reverse().join("/")} às ${hora}`;
  if (h.dias && h.dias.length > 0) {
    const nomes = [...h.dias]
      .sort((a, b) => a - b)
      .map((i) => ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"][i] ?? "?");
    return `${nomes.join(", ")} às ${hora}${h.ate ? ` até ${h.ate}` : ""}`;
  }
  return h.ate
    ? t("{time} until {date}", { time: hora, date: h.ate })
    : t("Every day at {time}", { time: hora });
}

/** Rótulo legível em pt-BR para a categoria fixa e redigida de erro da última execução. */
export function erroCategoriaLabel(
  categoria: string | null | undefined,
): string | null {
  switch (categoria) {
    case "permissao_negada":
      return "permissão negada";
    case "tempo_esgotado":
      return "tempo limite esgotado";
    case "pre_requisito_ausente":
      return "pré-requisito ausente";
    case "ferramenta_indisponivel":
      return "ferramenta indisponível";
    case "argumentos_invalidos":
      return "argumentos inválidos";
    case "verificacao_falhou":
      return "verificação pós-execução falhou";
    case "passo_repetido":
      return "passo repetido";
    case "nao_aprovada":
      return "aguardando aprovação";
    case "rotina_invalida":
      return "rotina inválida";
    case "erro_execucao":
      return "falha na execução";
    default:
      return null;
  }
}

function formatarHorarioExecucao(emMs: number): string {
  if (!Number.isFinite(emMs) || emMs <= 0) return "";
  const data = new Date(emMs);
  if (Number.isNaN(data.getTime())) return "";
  return data.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Rótulo da última execução com motivo exato, categoria de erro higienizada e horário local. */
export function ultimaLabel(u: UltimaExecucao): string {
  const categoria = erroCategoriaLabel(u.erroCategoria);
  let status: string;
  switch (u.fim) {
    case "concluida":
      status = t("Last run: finished");
      break;
    case "aguardando_aprovacao":
      status =
        u.passo != null
          ? `Última execução: aguardando aprovação no passo ${u.passo}`
          : "Última execução: aguardando aprovação";
      break;
    case "falhou": {
      const base = t("Last run: stopped at step {n}", {
        n: String(u.passo ?? 0),
      });
      status = categoria ? `${base} (${categoria})` : base;
      break;
    }
    case "perdida":
      status = "Última execução: horário perdido hoje";
      break;
    case "pausada":
      status = "Última execução: pausada";
      break;
    case "cancelada":
      status = "Última execução: cancelada";
      break;
    case "prazo":
      status = "Última execução: tempo esgotado";
      break;
    case "iguais":
      status = "Última execução: parou por respostas repetidas";
      break;
    case "teto":
      status = "Última execução: atingiu o limite de rodadas";
      break;
    case "nao_rodou":
      status = categoria
        ? `Última execução: não rodou (${categoria})`
        : "Última execução: não rodou";
      break;
    default:
      status = t("Last run: stopped early");
      break;
  }
  const quando = formatarHorarioExecucao(u.emMs);
  return quando ? `${status} · ${quando}` : status;
}

/** O estado que o dono vê na lista. */
export function estadoLabel(r: RotinaView): string {
  if (r.erro) return t("Invalid routine: it will not run");
  return r.aprovada ? t("Approved") : t("Waiting for your approval");
}

/** Os argumentos como o dono os vê (JSON legível). */
export function argumentosTexto(args: Record<string, unknown>): string {
  return Object.keys(args ?? {}).length === 0 ? "{}" : JSON.stringify(args);
}

/** Lê os passos do formulário (uma linha por passo: `ferramenta {json}`); devolve o texto do erro se não der. */
export function lerPassos(
  texto: string,
): { ok: true; passos: Entrada["passos"] } | { ok: false; error: string } {
  const passos: Entrada["passos"] = [];
  const linhas = texto
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  for (const [i, linha] of linhas.entries()) {
    const corte = linha.search(/\s|\{/);
    const ferramenta = corte < 0 ? linha : linha.slice(0, corte);
    const resto = corte < 0 ? "" : linha.slice(corte).trim();
    let argumentos: Record<string, unknown> = {};
    if (resto !== "") {
      try {
        const v: unknown = JSON.parse(resto);
        if (v === null || typeof v !== "object" || Array.isArray(v))
          throw new Error("not an object");
        argumentos = v as Record<string, unknown>;
      } catch {
        return {
          ok: false,
          error: t("Step {n}: the arguments are not valid JSON", {
            n: String(i + 1),
          }),
        };
      }
    }
    passos.push({ ferramenta, argumentos });
  }
  return { ok: true, passos };
}
