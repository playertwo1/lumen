// Balanço da semana: agregação 100% determinística e sem LLM dos últimos 7 dias
// (tarefas concluídas, tarefas adiadas >= 3 vezes, promessas abertas há > 7 dias e dias pesados).

import { dayKey } from "./calendar";
import type { OpenPromiseSummary } from "./bridge";
import { eventsOnDay, type IslandEvent } from "./ilha-info";
import type { KanbanCard, KanbanColumn } from "./kanban";
import { OPEN_COLUMNS } from "./painel";
import { formatDueLabel, isValidIsoDate, type TodoItem } from "./tasks";
import { analisarAgendaDia, horaDoFecharDia } from "./falas";

const DAY_MS = 86_400_000;
const SEVEN_DAYS_MS = 7 * DAY_MS;

export interface AgingPromiseItem {
  id: string;
  title: string;
  channel?: "whatsapp" | "email";
  atMs?: number;
  date?: string | null;
  why?: string | null;
  column?: KanbanColumn;
}

/** Chave em localStorage da semana cujo cartão "Balanço da semana" foi concluído no Meu dia. */
export const BALANCO_CARD_DISMISSED_KEY =
  "lumen.painel.balancoSemanal.concluidoSemana";

/** Chave em localStorage usada por `bom-dia.ts` para não repetir a bolha do balanço na mesma semana. */
export const LAST_BALANCO_BUBBLE_KEY =
  "lumen.falas.balancoSemanal.ultimaSemana";

const BALANCO_SUGGESTED_DAY_FMT = new Intl.DateTimeFormat("pt-BR", {
  weekday: "short",
  day: "2-digit",
  month: "2-digit",
});

/** Formata `suggestedLightDay` (YYYY-MM-DD) em pt-BR curto (ex.: "seg., 14/12"), com fallback seguro. */
export function formatarDiaSugeridoBalanco(
  isoDate: string | null | undefined,
): string {
  const raw = typeof isoDate === "string" ? isoDate.trim() : "";
  if (!isValidIsoDate(raw)) {
    return raw || "Sem data";
  }
  const [y, m, d] = raw.split("-").map(Number);
  return BALANCO_SUGGESTED_DAY_FMT.format(new Date(y, m - 1, d));
}

/** Formata `original_due_date` (YYYY-MM-DD) em pt-BR via `formatDueLabel`, com fallback "Sem data". */
export function formatarDataOriginalBalanco(
  isoDate: string | null | undefined,
  now = new Date(),
): string {
  return formatDueLabel(
    { due_date: isoDate ?? null, due_time: null, alert_minutes: 0 },
    now,
  );
}

export interface BalancoSemanal {
  /** Chave ISO da semana avaliada (ex.: "2026-W50"). */
  weekKey: string;
  /** Quantas tarefas foram concluídas nos últimos 7 dias. */
  completedCount: number;
  /** Tarefas abertas não recorrentes adiadas 3 ou mais vezes. */
  slippingTasks: TodoItem[];
  /** Promessas em aberto há mais de 7 dias. */
  agingPromises: AgingPromiseItem[];
  /** Quantos dias nos últimos 7 dias tiveram agenda pesada/sobrecarregada. */
  overloadedDays: number;
  /** Sugestão determinística de próximo dia útil mais leve (YYYY-MM-DD) para reagendar tarefas. */
  suggestedLightDay: string;
  /** Verdadeiro quando há ao menos um sinal útil para exibir o cartão. */
  hasSignals: boolean;
}

/** Chave ISO da semana (YYYY-Www) em horário local. */
export function isoWeekKey(date: Date): string {
  const d = new Date(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()),
  );
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(
    ((d.getTime() - yearStart.getTime()) / DAY_MS + 1) / 7,
  );
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

/**
 * Qual semana do balanço está na janela de exibição neste instante, ou `null` fora da janela:
 * - Sexta-feira a partir do horário de fechar o dia até 22h -> semana atual;
 * - Segunda-feira antes do meio-dia -> semana da sexta anterior (catch-up caso sexta tenha sido pulada).
 */
export function semanaDoBalanco(
  now: Date,
  horaFecharDia?: number,
): string | null {
  const dow = now.getDay();
  const h = now.getHours();
  if (dow === 5 && h >= horaDoFecharDia(horaFecharDia) && h < 22) {
    return isoWeekKey(now);
  }
  if (dow === 1 && h < 12) {
    const sextaAnterior = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - 3,
    );
    return isoWeekKey(sextaAnterior);
  }
  return null;
}

/** Verdadeiro quando o balanço da semana deve ser exibido (no máximo uma vez por semana-alvo). */
export function balancoSemanalDevido(
  now: Date,
  ultimaSemana: string,
  horaFecharDia?: number,
): boolean {
  const semana = semanaDoBalanco(now, horaFecharDia);
  return semana !== null && semana !== ultimaSemana;
}

/** Próximo dia útil (seg–sex) nos próximos 5 dias com menos eventos agendados. */
export function escolherDiaMaisLeve(
  events: IslandEvent[] | null,
  now: Date,
): string {
  let melhorDia = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
  );
  let menorCarga = Number.POSITIVE_INFINITY;
  for (let offset = 1; offset <= 7; offset += 1) {
    const candidato = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + offset,
    );
    const dow = candidato.getDay();
    if (dow === 0 || dow === 6) continue;
    const carga = events ? eventsOnDay(events, candidato).length : 0;
    if (carga < menorCarga) {
      menorCarga = carga;
      melhorDia = candidato;
      if (carga === 0) break;
    }
  }
  return dayKey(melhorDia);
}

/** Calcula o resumo determinístico dos últimos 7 dias sem chamadas ao modelo nem timers extras. */
export function calcularBalancoSemanal(opts: {
  tasks: TodoItem[];
  cards: KanbanCard[];
  promises?: readonly OpenPromiseSummary[] | null;
  events?: IslandEvent[] | null;
  now?: Date;
}): BalancoSemanal {
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const cutoffMs = nowMs - SEVEN_DAYS_MS;

  const completedCount = opts.tasks.filter((t) => {
    if (!t.done || t.deleted_at || !t.done_at) return false;
    const ms = Date.parse(t.done_at);
    return Number.isFinite(ms) && ms >= cutoffMs && ms <= nowMs + DAY_MS;
  }).length;

  const slippingTasks = opts.tasks
    .filter(
      (t) =>
        !t.done &&
        !t.deleted_at &&
        !t.recurrence &&
        (t.rollover_count ?? 0) >= 3,
    )
    .sort((a, b) => (b.rollover_count ?? 0) - (a.rollover_count ?? 0));

  const agingPromises: AgingPromiseItem[] =
    opts.promises != null
      ? opts.promises
          .filter(
            (p) =>
              typeof p.atMs === "number" &&
              p.atMs > 0 &&
              nowMs - p.atMs > SEVEN_DAYS_MS,
          )
          .map((p) => ({
            id: p.id,
            title: p.label,
            channel: p.channel,
            atMs: p.atMs,
            date: p.date,
            why: p.why,
          }))
      : opts.cards
          .filter((c) => {
            if (c.kind !== "promessa" || !OPEN_COLUMNS.includes(c.column))
              return false;
            if (typeof c.lastTs === "number" && c.lastTs > 0) {
              return nowMs - c.lastTs > SEVEN_DAYS_MS;
            }
            return false;
          })
          .map((c) => ({
            id: c.id,
            title: c.title,
            atMs: c.lastTs,
            column: c.column,
          }));

  let overloadedDays = 0;
  if (opts.events && opts.events.length > 0) {
    // Segunda de manhã (catch-up): avalia a semana anterior inteira (segunda a domingo, offsets 1..7).
    const isMondayCatchup = now.getDay() === 1 && now.getHours() < 12;
    const startOffset = isMondayCatchup ? 1 : 0;
    const endOffset = startOffset + 7;
    for (let offset = startOffset; offset < endOffset; offset += 1) {
      const dia = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - offset,
      );
      const dayEvents = eventsOnDay(opts.events, dia);
      if (dayEvents.length === 0) continue;
      const dayStr = dayKey(dia);
      const dayTasks = opts.tasks.filter(
        (t) => !t.deleted_at && t.due_date === dayStr,
      ).length;
      if (analisarAgendaDia(dayEvents, dayTasks).sobrecarregado) {
        overloadedDays += 1;
      }
    }
  }

  const weekKey = semanaDoBalanco(now) ?? isoWeekKey(now);

  return {
    weekKey,
    completedCount,
    slippingTasks,
    agingPromises,
    overloadedDays,
    suggestedLightDay: escolherDiaMaisLeve(opts.events ?? null, now),
    hasSignals:
      completedCount > 0 ||
      slippingTasks.length > 0 ||
      agingPromises.length > 0 ||
      overloadedDays > 0,
  };
}
