// A agenda unificada e o plano do dia (J4): a parte pura. A página do Hub (hub/pages/agenda.ts) e o
// botão "Virar evento" do Anotador desenham o que estas funções projetam. A extração de data, o
// plano e a criação do evento são do Rust (src-tauri/src/agenda/); aqui só se agrupa, se rotula e se
// chama o comando, sem DOM. Nada daqui cria evento: o Rust só cria depois do clique, com o token de
// uso único da proposta. Texto de conversa, e-mail e evento só entra na tela como texto.

import { ask, type AskResult } from "./ask";
import { t } from "../i18n/runtime";

/** O fuso do dono: o mesmo das tarefas (`TODO_TIME_ZONE` no Rust). */
export const OWNER_ZONE = "America/Sao_Paulo";

export type SourceState = "ok" | "not_connected" | "reconnect" | "offline";

export interface AgendaEvent {
  id: string;
  /** "google", "calcom" (e "orbit" a partir da J5). */
  source: string;
  title: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  /** O fuso do próprio evento (IANA ou deslocamento); `null` quando a fonte não diz. */
  tz: string | null;
  /** O link de videochamada (Meet, Zoom, Teams), quando o evento traz um. */
  link?: string;
}

export interface SourceStatus {
  id: string;
  label: string;
  state: SourceState;
}

export interface AgendaView {
  fromMs: number;
  toMs: number;
  sources: SourceStatus[];
  events: AgendaEvent[];
}

export interface Proposal {
  id: string;
  token: string;
  origin: "whatsapp" | "email" | "nota";
  from: string;
  excerpt: string;
  title: string;
  date: string | null;
  time: string | null;
  dateNote: string | null;
  timeNote: string | null;
  durationMin: number;
  zone: { name: string; label: string } | null;
  startMs: number | null;
  complete: boolean;
  ts: number;
}

export interface CreatedEvent {
  id: string;
  link: string | null;
}

export interface CreateOutcome {
  created: CreatedEvent | null;
  error: string | null;
  /** O token novo, quando a proposta continua de pé. */
  token: string | null;
}

export interface PlanBlock {
  taskId: string;
  title: string;
  startMs: number;
  endMs: number;
}

export interface PlanView {
  date: string;
  token: string;
  windowStartMs: number;
  windowEndMs: number;
  blocks: PlanBlock[];
  leftOut: { id: string; title: string }[];
  todoCount: number;
  sources: SourceStatus[];
  complete: boolean;
  quiet: { startHour: number; endHour: number };
}

export interface PlanOutcome {
  created: number;
  error: string | null;
}

// ── Ponte com o Rust ──

export type AgendaResult<T> = AskResult<T>;

export interface CreateInput {
  id: string;
  token: string;
  title: string;
  date: string;
  time: string;
  durationMin: number;
  zone: string | null;
  guests: string[];
  /** O clique em "Criar no Google Agenda". */
  confirmed: boolean;
  /** O clique em "Enviar convites": toda vez que há convidados. */
  guestsConfirmed: boolean;
}

export const AgendaBridge = {
  view: (view: "day" | "week", date: string | null) =>
    ask<AgendaView>("agenda_view", { view, date }),
  join: (url: string) => ask<void>("agenda_join", { url }),
  proposals: () => ask<Proposal[]>("agenda_proposals"),
  /** J4.6: uma frase do Anotador vira um cartão já preenchido. Nada é criado. */
  proposeText: (text: string) => ask<Proposal>("agenda_propose_text", { text }),
  /** Quais frases têm data ou hora (para o botão "Virar evento"). Só leitura. */
  detect: (texts: string[]) => ask<boolean[]>("agenda_detect", { texts }),
  dismiss: (p: Proposal) =>
    ask<void>("agenda_dismiss", { id: p.id, token: p.token }),
  create: (input: CreateInput) =>
    ask<CreateOutcome>("agenda_create", { input }),
  plan: (date: string | null) => ask<PlanView>("agenda_plan", { date }),
  acceptPlan: (plan: PlanView, blocks: PlanBlock[]) =>
    ask<PlanOutcome>("agenda_plan_accept", {
      input: {
        date: plan.date,
        token: plan.token,
        blocks: blocks.map((b) => ({
          title: b.title,
          startMs: b.startMs,
          endMs: b.endMs,
        })),
        confirmed: true,
      },
    }),
};

// ── Horas, dias e fusos ──

const OFFSET = /^([+-])(\d{2}):(\d{2})$/;

/** Os pedaços de data e hora de um instante num fuso (IANA ou "+hh:mm"). */
export function partsIn(
  ms: number,
  zone: string,
): { y: number; m: number; d: number; h: number; mi: number; wd: number } {
  const off = OFFSET.exec(zone);
  if (off) {
    const shift =
      (off[1] === "-" ? -1 : 1) *
      (Number(off[2]) * 60 + Number(off[3])) *
      60000;
    const x = new Date(ms + shift);
    return {
      y: x.getUTCFullYear(),
      m: x.getUTCMonth() + 1,
      d: x.getUTCDate(),
      h: x.getUTCHours(),
      mi: x.getUTCMinutes(),
      wd: x.getUTCDay(),
    };
  }
  let tz = zone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = OWNER_ZONE;
  }
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    weekday: "short",
  });
  const get: Record<string, string> = {};
  for (const p of f.formatToParts(new Date(ms))) get[p.type] = p.value;
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
    get.weekday,
  );
  return {
    y: Number(get.year),
    m: Number(get.month),
    d: Number(get.day),
    h: Number(get.hour) % 24,
    mi: Number(get.minute),
    wd,
  };
}

const two = (n: number) => String(n).padStart(2, "0");

/** `hh:mm` de um instante num fuso. */
export function clockIn(ms: number, zone: string): string {
  const p = partsIn(ms, zone);
  return `${two(p.h)}:${two(p.mi)}`;
}

/** `aaaa-mm-dd` de um instante num fuso. */
export function dateIn(ms: number, zone: string): string {
  const p = partsIn(ms, zone);
  return `${String(p.y).padStart(4, "0")}-${two(p.m)}-${two(p.d)}`;
}

const WEEKDAYS = [
  "domingo",
  "segunda",
  "terça",
  "quarta",
  "quinta",
  "sexta",
  "sábado",
];

/** "terça, 08/12" para um `aaaa-mm-dd`. */
export function dayTitle(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${WEEKDAYS[wd]}, ${two(d)}/${two(m)}`;
}

/** Soma dias a um `aaaa-mm-dd`. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const x = new Date(Date.UTC(y, m - 1, d + days));
  return `${String(x.getUTCFullYear()).padStart(4, "0")}-${two(x.getUTCMonth() + 1)}-${two(x.getUTCDate())}`;
}

/** A segunda-feira da semana de um `aaaa-mm-dd`. */
export function mondayOf(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(date, -((wd + 6) % 7));
}

/** Os dias que a tela mostra: um, ou os sete da semana (segunda a domingo). */
export function visibleDays(view: "day" | "week", date: string): string[] {
  if (view === "day") return [date];
  const monday = mondayOf(date);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** Um dia (`aaaa-mm-dd` no fuso do dono) e os eventos que o tocam, em ordem de início. Dia inteiro vem primeiro. */
export function eventsOfDay(
  events: AgendaEvent[],
  date: string,
  zone = OWNER_ZONE,
): AgendaEvent[] {
  return events
    .filter((e) => {
      const first = dateIn(e.startMs, zone);
      if (e.allDay) {
        // O fim do dia inteiro é exclusivo (o dia seguinte).
        const last = e.endMs > e.startMs ? dateIn(e.endMs - 1, zone) : first;
        return first <= date && date <= last;
      }
      const last = e.endMs > e.startMs ? dateIn(e.endMs - 1, zone) : first;
      return first <= date && date <= last;
    })
    .sort(
      (a, b) => Number(b.allDay) - Number(a.allDay) || a.startMs - b.startMs,
    );
}

/** O nome de uma fonte na tela. */
export function sourceName(source: string): string {
  if (source === "google") return "Google Agenda";
  if (source === "calcom") return "Cal.com";
  if (source === "orbit") return "Orbit";
  return source;
}

/** Quando o evento acontece, no horário do dono; se o fuso do evento é outro, diz também a hora lá. */
export function whenLabel(e: AgendaEvent, zone = OWNER_ZONE): string {
  if (e.allDay) return t("All day");
  const mine = `${clockIn(e.startMs, zone)}–${clockIn(e.endMs, zone)}`;
  if (!e.tz || sameZone(e.startMs, e.tz, zone)) return mine;
  return `${mine} (${clockIn(e.startMs, e.tz)} ${t("in")} ${zoneShort(e.tz)})`;
}

function sameZone(ms: number, a: string, b: string): boolean {
  return (
    a === b ||
    (partsIn(ms, a).h === partsIn(ms, b).h &&
      partsIn(ms, a).mi === partsIn(ms, b).mi &&
      partsIn(ms, a).d === partsIn(ms, b).d)
  );
}

/** "New_York" de "America/New_York"; um deslocamento fica como está. */
export function zoneShort(zone: string): string {
  if (OFFSET.test(zone)) return `UTC${zone}`;
  const last = zone.split("/").pop() ?? zone;
  return last.replace(/_/g, " ");
}

/** O estado de uma fonte, em palavras. `null` quando está tudo certo. */
export function sourceNote(s: SourceStatus): string | null {
  if (s.state === "not_connected") return t("not connected");
  if (s.state === "reconnect") return t("sign in again");
  if (s.state === "offline") return t("unavailable");
  return null;
}

/** Por que a data ou a hora ficou para o dono preencher (o código vem do Rust). */
export function ambiguityNote(
  code: string | null,
  what: "date" | "time",
): string | null {
  if (!code) return null;
  const notes: Record<string, string> = {
    semana: t("Which week? Fill in the date."),
    mesmo_dia_da_semana: t("Today is that weekday. Fill in the date."),
    varias_datas: t("More than one date in the text. Fill in the date."),
    data_passada: t("That date has passed. Fill in the date."),
    data_invalida: t("That date does not exist. Fill in the date."),
    dia_do_mes: t("Which month? Fill in the date."),
    periodo: t("Only the period of the day. Fill in the time."),
    manha_ou_tarde: t("Morning or afternoon? Fill in the time."),
    varias_horas: t("More than one time in the text. Fill in the time."),
    horario_passou: t("That time has passed. Fill in the time."),
    hora_invalida: t("That time does not exist. Fill in the time."),
    hora_periodo: t("The time does not fit the period. Fill in the time."),
  };
  return (
    notes[code] ??
    (what === "date" ? t("Fill in the date.") : t("Fill in the time."))
  );
}

/** Os e-mails de um campo "a@x.com, b@y.com" (vírgula, ponto e vírgula ou espaço). */
export function parseGuests(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .map((g) => g.trim())
    .filter(Boolean);
}

/** O cartão está pronto para o clique? Título, data e hora preenchidos. */
export function cardReady(title: string, date: string, time: string): boolean {
  return (
    title.trim() !== "" &&
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    /^\d{2}:\d{2}$/.test(time)
  );
}

/** O que cada botão diz: com convidados o clique é outro, e vale toda vez. */
export function createLabel(guests: string[]): string {
  return guests.length > 0
    ? t("Create and invite {count}", { count: String(guests.length) })
    : t("Create in Google Calendar");
}

/** De onde veio a proposta, para o rótulo do cartão. */
export function originLabel(origin: Proposal["origin"]): string {
  if (origin === "whatsapp") return "WhatsApp";
  if (origin === "email") return t("E-mail");
  return t("Notes");
}

/** "terça, 08/12, 14:00–14:30" de um bloco do plano. */
export function blockLabel(
  b: { startMs: number; endMs: number },
  zone = OWNER_ZONE,
): string {
  return `${clockIn(b.startMs, zone)}–${clockIn(b.endMs, zone)}`;
}

/** Move um bloco do plano em passos de 15 minutos, mantendo a duração. */
export function shiftBlock(b: PlanBlock, steps: number): PlanBlock {
  const delta = steps * 15 * 60000;
  return { ...b, startMs: b.startMs + delta, endMs: b.endMs + delta };
}

/** Um bloco cabe no dia útil e não encosta em outro bloco nem em evento? (O Rust confere de novo.) */
export function blocksFit(
  plan: PlanView,
  blocks: PlanBlock[],
  events: AgendaEvent[],
): boolean {
  const sorted = [...blocks].sort((a, b) => a.startMs - b.startMs);
  for (let i = 0; i < sorted.length; i++) {
    const b = sorted[i];
    if (
      b.startMs < plan.windowStartMs ||
      b.endMs > plan.windowEndMs ||
      b.endMs <= b.startMs
    )
      return false;
    if (i > 0 && sorted[i - 1].endMs > b.startMs) return false;
    if (
      events.some(
        (e) => !e.allDay && e.startMs < b.endMs && e.endMs > b.startMs,
      )
    )
      return false;
  }
  return true;
}
