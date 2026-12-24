// Informação útil na ilha: o próximo compromisso de todas as agendas conectadas (Google Agenda,
// Cal.com, Orbit), o aviso de 10 minutos e o clima. A parte pura (próximo evento, rótulos, mescla,
// aviso, dica de chuva) não toca em DOM nem em rede e tem testes; o `IlhaInfo` no fim guarda o que o
// Rust devolveu e agenda os próximos horários.
//
// Sem laço escondido: a leitura roda quando a ilha fica visível e a cada 5 min enquanto ela estiver
// visível (o relógio do rótulo anda a cada 60 s, sem rede); escondida, só um `setTimeout` por vez, no
// próximo limite (10 min antes ou começo de um evento). Nada abre sozinho: "Entrar" é um clique.
// Frases em português puro, escritas direto (sem passar por `t`).

import { ask, type AskResult } from "./ask";
import { dayKey } from "./calendar";

// ── Tipos (o que o Rust devolve) ──

export interface IslandEvent {
  id: string;
  source: string;
  title: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  tz: string | null;
  /** O link de videochamada, quando o evento traz um. */
  link?: string;
}

export interface IslandSource {
  id: string;
  label: string;
  state: "ok" | "not_connected" | "reconnect" | "offline";
}

export interface IslandAgenda {
  fromMs: number;
  toMs: number;
  sources: IslandSource[];
  events: IslandEvent[];
}

export interface Weather {
  city: string;
  unit: "c" | "f";
  temperature: number;
  code: number;
  isDay: boolean;
  label: string;
  icon: string;
  rainAtMs: number | null;
  fetchedMs: number;
  days: WeatherDay[];
}

export interface WeatherDay {
  date: string;
  max: number;
  min: number;
  label: string;
  icon: string;
  rainPct: number | null;
}

export interface WeatherCity {
  name: string;
  region: string;
  latitude: number;
  longitude: number;
}

export interface WeatherConfig {
  city: WeatherCity | null;
  unit: "c" | "f";
}

// ── Pura: eventos ──

const MIN = 60_000;
/** Quanto antes o aviso gentil aparece. */
export const HEADS_UP_MIN = 10;
/** O compacto só mostra o próximo compromisso quando ele começa em até isto. */
export const COMPACT_WINDOW_MIN = 60;
/** Depois de começar, o compromisso segue como "Agora" por este tempo (dá para entrar atrasado). */
export const STARTED_GRACE_MIN = 5;
/**
 * Teto de um único `setTimeout` de fronteira: timers muito longos podem atrasar ou perder o passo
 * após sleep/hibernação no WebView2. Com eventos futuros, reconfere o relógio de parede no máximo
 * a cada 5 min; sem eventos futuros, nenhum timer é agendado (0% CPU).
 */
export const MAX_BOUNDARY_DELAY_MS = 5 * MIN;

/** Calcula o atraso do próximo passo até `targetMs` com teto `maxChunkMs` (resiliente a sleep). */
export function nextBoundaryDelay(
  targetMs: number,
  nowMs: number,
  maxChunkMs = MAX_BOUNDARY_DELAY_MS,
): number {
  return Math.min(maxChunkMs, Math.max(1000, targetMs - nowMs + 500));
}

/** Soma duas leituras do mesmo evento (o Cal.com cria o evento no Google): a que tem link ganha. */
export function dedupeEvents(events: IslandEvent[]): IslandEvent[] {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const kept: IslandEvent[] = [];
  for (const event of events) {
    const twin = kept.findIndex(
      (e) =>
        e.startMs === event.startMs &&
        e.endMs === event.endMs &&
        e.allDay === event.allDay &&
        norm(e.title) === norm(event.title),
    );
    if (twin < 0) kept.push(event);
    else if (!kept[twin].link && event.link) kept[twin] = event;
  }
  return kept.sort(
    (a, b) =>
      a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id),
  );
}

/** Os compromissos com hora que ainda não acabaram, do mais próximo ao mais distante. */
export function pendingEvents(
  events: IslandEvent[],
  nowMs: number,
): IslandEvent[] {
  return events
    .filter((e) => !e.allDay && e.endMs > nowMs)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

/** O próximo compromisso (ou o que está acontecendo agora). */
export function nextEvent(
  events: IslandEvent[],
  nowMs: number,
): IslandEvent | null {
  return pendingEvents(events, nowMs)[0] ?? null;
}

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** "Agora", "Em 15 min", "Em 1 h 20" ou o horário. */
export function countdown(startMs: number, nowMs: number): string {
  const diff = startMs - nowMs;
  if (diff <= 0) return "Agora";
  const minutes = Math.ceil(diff / MIN);
  if (minutes < 60) return `Em ${minutes} min`;
  const hours = Math.floor(minutes / 60),
    rest = minutes % 60;
  if (hours < 6) return rest ? `Em ${hours} h ${rest}` : `Em ${hours} h`;
  return `às ${clock(startMs)}`;
}

/** A linha do compacto: "Em 15 min · Reunião X". `null` quando não há nada próximo. */
export function compactEventLine(
  events: IslandEvent[],
  nowMs: number,
): { text: string; soon: boolean; event: IslandEvent } | null {
  const event = nextEvent(events, nowMs);
  if (!event) return null;
  const diff = event.startMs - nowMs;
  if (diff > COMPACT_WINDOW_MIN * MIN) return null;
  if (diff < -STARTED_GRACE_MIN * MIN) return null;
  return {
    text: `${countdown(event.startMs, nowMs)} · ${event.title}`,
    soon: diff <= HEADS_UP_MIN * MIN,
    event,
  };
}

/** O compromisso que entrou na janela de 10 min e ainda não foi avisado. */
export function dueHeadsUp(
  events: IslandEvent[],
  nowMs: number,
  notified: ReadonlySet<string>,
): IslandEvent | null {
  return (
    pendingEvents(events, nowMs).find(
      (e) =>
        e.startMs > nowMs &&
        e.startMs - nowMs <= HEADS_UP_MIN * MIN &&
        !notified.has(e.id),
    ) ?? null
  );
}

/** O próximo instante em que algo muda (10 min antes ou o começo), para um único `setTimeout`. */
export function nextBoundary(
  events: IslandEvent[],
  nowMs: number,
): number | null {
  let best: number | null = null;
  for (const e of events) {
    if (e.allDay) continue;
    for (const at of [e.startMs - HEADS_UP_MIN * MIN, e.startMs]) {
      if (at > nowMs && (best === null || at < best)) best = at;
    }
  }
  return best;
}

/** Nenhuma agenda conectada (todas as fontes "não conectada"): a ilha mostra só "Conectar agenda". */
export function nothingConnected(sources: IslandSource[]): boolean {
  return (
    sources.length === 0 || sources.every((s) => s.state === "not_connected")
  );
}

/** Os compromissos de um dia local, com hora primeiro e dia inteiro depois. */
export function eventsOnDay(events: IslandEvent[], day: Date): IslandEvent[] {
  const key = dayKey(day);
  return events
    .filter((e) => {
      const start = new Date(e.startMs);
      // Dia inteiro: o fim é exclusivo (o dia seguinte). Com hora: o dia em que começa.
      if (!e.allDay) return dayKey(start) === key;
      const last = new Date(Math.max(e.startMs, e.endMs - 1));
      return dayKey(start) <= key && key <= dayKey(last);
    })
    .sort(
      (a, b) => Number(b.allDay) - Number(a.allDay) || a.startMs - b.startMs,
    );
}

/** O horário de um compromisso na lista: "14:30" ou "Dia inteiro". */
export function eventTime(e: IslandEvent): string {
  return e.allDay ? "Dia inteiro" : clock(e.startMs);
}

/** O nome do dia na lista: "Hoje", "Amanhã" ou "ter., 9 de dez.". */
export function dayHeading(day: Date, now: Date): string {
  const key = dayKey(day);
  if (key === dayKey(now)) return "Hoje";
  if (
    key ===
    dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))
  )
    return "Amanhã";
  return capitalizeFirst(
    day.toLocaleDateString("pt-BR", {
      weekday: "short",
      day: "numeric",
      month: "short",
    }),
  );
}

/** Só a primeira letra maiúscula ("dezembro de 2026" → "Dezembro de 2026"); o CSS capitalize punha "De". */
export function capitalizeFirst(text: string): string {
  return text
    ? text.charAt(0).toLocaleUpperCase("pt-BR") + text.slice(1)
    : text;
}

/** O título do mês no calendário da ilha: "Dezembro de 2026". */
export function monthTitle(month: Date): string {
  return capitalizeFirst(
    month.toLocaleDateString("pt-BR", { month: "long", year: "numeric" }),
  );
}

/** O dia escolhido na lista: "Sábado, 12 de dezembro". */
export function longDayTitle(day: Date): string {
  return capitalizeFirst(
    day.toLocaleDateString("pt-BR", {
      weekday: "long",
      day: "numeric",
      month: "long",
    }),
  );
}

/** Os nomes dos dias da grade, de segunda a domingo: "Seg", "Ter", … (sem o ponto da abreviação). */
export function weekdayLabels(): string[] {
  return Array.from({ length: 7 }, (_, i) =>
    capitalizeFirst(
      new Date(2024, 0, 1 + i)
        .toLocaleDateString("pt-BR", { weekday: "short" })
        .replace(".", "")
        .slice(0, 3),
    ),
  );
}

/** Só as semanas que têm dia do mês (4 a 6), para a grade caber na altura da ilha. */
export function monthWeeks(days: readonly Date[], month: Date): Date[] {
  let weeks = Math.ceil(days.length / 7);
  while (
    weeks > 0 &&
    days
      .slice((weeks - 1) * 7, weeks * 7)
      .every((d) => d.getMonth() !== month.getMonth())
  )
    weeks--;
  return days.slice(0, weeks * 7);
}

// ── Pura: clima ──

const WEATHER_EMOJI: Record<string, string> = {
  sol: "☀️",
  lua: "🌙",
  parcial: "⛅",
  nublado: "☁️",
  neblina: "🌫️",
  garoa: "🌦️",
  chuva: "🌧️",
  neve: "❄️",
  tempestade: "⛈️",
};

export function weatherEmoji(icon: string): string {
  return WEATHER_EMOJI[icon] ?? "☁️";
}

/** Minutos até a chuva (0 = chovendo agora); `null` sem previsão de chuva na próxima hora. */
export function rainMinutes(weather: Weather, nowMs: number): number | null {
  if (weather.rainAtMs == null) return null;
  const minutes = Math.ceil((weather.rainAtMs - nowMs) / MIN);
  if (minutes > 60) return null;
  return Math.max(0, minutes);
}

/** "chuva em ~30 min" (arredonda de 5 em 5), "chovendo agora" ou `null`. */
export function rainHint(weather: Weather, nowMs: number): string | null {
  const minutes = rainMinutes(weather, nowMs);
  if (minutes == null) return null;
  if (minutes <= 2) return "chovendo agora";
  return `chuva em ~${Math.max(5, Math.round(minutes / 5) * 5)} min`;
}

/** "24° · Nublado" e, quando vem chuva, "24° · chuva em ~30 min". */
export function weatherLine(weather: Weather, nowMs: number): string {
  const rain = rainHint(weather, nowMs);
  return `${weatherEmoji(weather.icon)} ${weather.temperature}°${weather.unit === "f" ? "F" : ""} · ${rain ?? weather.label}`;
}

// ── Ponte com o Rust ──

export const IlhaBridge = {
  agenda: (fromMs: number, toMs: number): Promise<AskResult<IslandAgenda>> =>
    ask<IslandAgenda>("agenda_island", { fromMs, toMs }),
  join: (url: string): Promise<AskResult<null>> =>
    ask<null>("agenda_join", { url }),
  weatherConfig: () => ask<WeatherConfig>("clima_estado"),
  weatherSearch: (query: string) =>
    ask<WeatherCity[]>("clima_buscar", { query }),
  weatherChoose: (city: WeatherCity, unit?: "c" | "f") =>
    ask<WeatherConfig>("clima_escolher", { city, unit: unit ?? null }),
  weatherUnit: (unit: "c" | "f") =>
    ask<WeatherConfig>("clima_unidade", { unit }),
  weatherOff: () => ask<WeatherConfig>("clima_desligar"),
  weather: () => ask<Weather | null>("clima_ler"),
  quietNow: () => ask<boolean>("proativo_em_silencio"),
  meetingNotified: (eventId: string) =>
    ask<boolean>("proativo_compromisso_entregue", { eventId }),
  markMeetingNotified: (eventId: string) =>
    ask<void>("proativo_marcar_compromisso", { eventId }),
};

// ── O estado ──

const REFRESH_MS = 5 * MIN;
const TICK_MS = 60_000;
const LOOKAHEAD_DAYS = 8;

type Listener = () => void;

export const IlhaInfo = {
  events: [] as IslandEvent[],
  sources: [] as IslandSource[],
  loadedAt: 0,
  /** Já houve uma leitura (para distinguir "carregando" de "nada conectado"). */
  loaded: false,
  error: null as string | null,
  weather: null as Weather | null,
  weatherOn: false,
  weatherLoadedAt: 0,
  notified: new Set<string>(),
  visible: false,
  listeners: new Set<Listener>(),
  headsUp: null as ((event: IslandEvent) => void) | null,
  tickTimer: null as number | null,
  boundaryTimer: null as number | null,
  boundaryTargetMs: null as number | null,
  loading: false,
  pendingRefresh: false,
  months: new Map<
    string,
    { at: number; events: IslandEvent[]; sources: IslandSource[] }
  >(),

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  },
  emit() {
    for (const fn of this.listeners) fn();
  },

  /** Lê hoje e os próximos dias (e o clima, se ligado). `force` ignora o intervalo de 5 min. */
  async refresh(force = false): Promise<void> {
    const now = Date.now();
    if (this.loading) {
      if (force) this.pendingRefresh = true;
      return;
    }
    if (!force && this.loaded && now - this.loadedAt < REFRESH_MS) return;
    this.loading = true;
    try {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      const result = await IlhaBridge.agenda(
        start.getTime(),
        start.getTime() + LOOKAHEAD_DAYS * 24 * 3_600_000,
      );
      if (result.ok && result.value && Array.isArray(result.value.events)) {
        this.events = dedupeEvents(result.value.events);
        this.sources = result.value.sources;
        this.error = null;
      } else {
        this.error = result.ok ? null : result.error;
      }
      this.loaded = true;
      this.loadedAt = Date.now();
    } finally {
      this.loading = false;
    }
    if (this.pendingRefresh) {
      this.pendingRefresh = false;
      await this.refresh(true);
      return;
    }
    void this.refreshWeather();
    this.schedule();
    this.syncTick();
    this.emit();
  },

  /** Clima mudou ou foi desligado em Ajustes: relê imediatamente (limpa se desligado). */
  async onWeatherChanged(): Promise<void> {
    await this.refreshWeather();
  },

  /** Agenda mudou no Rust (conta conectada/desconectada ou evento criado): limpa cache e relê agora. */
  async onAgendaChanged(): Promise<void> {
    this.months.clear();
    this.pastWeekCache = null;
    await this.refresh(true);
  },

  /** O clima, só quando há cidade escolhida (o Rust não usa rede sem ela). */
  async refreshWeather(): Promise<void> {
    const result = await IlhaBridge.weather();
    if (result.ok) {
      this.weather = result.value;
      this.weatherOn = result.value != null;
      this.weatherLoadedAt = Date.now();
    } else {
      // Sem cidade o Rust devolve `null`; um erro de rede mantém a última leitura.
      this.weatherOn = this.weatherOn || this.weather != null;
    }
    this.syncTick();
    this.emit();
  },

  /** O mês inteiro (a grade): todas as agendas, guardado por 5 min. */
  async month(
    first: Date,
  ): Promise<{ events: IslandEvent[]; sources: IslandSource[] } | null> {
    const key = dayKey(first).slice(0, 7);
    const hit = this.months.get(key);
    if (hit && Date.now() - hit.at < REFRESH_MS) return hit;
    const from = new Date(first.getFullYear(), first.getMonth(), 1).getTime();
    const to = new Date(first.getFullYear(), first.getMonth() + 1, 1).getTime();
    const result = await IlhaBridge.agenda(from, to);
    if (!result.ok || !result.value || !Array.isArray(result.value.events))
      return null;
    const entry = {
      at: Date.now(),
      events: dedupeEvents(result.value.events),
      sources: result.value.sources,
    };
    this.months.set(key, entry);
    return entry;
  },

  pastWeekCache: null as {
    key: string;
    at: number;
    events: IslandEvent[];
  } | null,

  /**
   * Janela sob demanda dos últimos 7 dias até a meia-noite de amanhã, mesclada sem duplicatas com
   * `this.events` para o Balanço da semana. Mantém `IlhaInfo.refresh` estritamente para frente.
   */
  async pastWeekEvents(now: Date = new Date()): Promise<IslandEvent[] | null> {
    const key = dayKey(now);
    const hit = this.pastWeekCache;
    if (hit && hit.key === key && Date.now() - hit.at < REFRESH_MS) {
      return dedupeEvents([...hit.events, ...this.events]);
    }
    const from = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - 7,
    ).getTime();
    const to = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
    ).getTime();
    const result = await IlhaBridge.agenda(from, to);
    if (result.ok && result.value && Array.isArray(result.value.events)) {
      const past = dedupeEvents(result.value.events);
      this.pastWeekCache = { key, at: Date.now(), events: past };
      return dedupeEvents([...past, ...this.events]);
    }
    return this.loaded && this.sources.some((s) => s.state === "ok")
      ? this.events
      : null;
  },

  /** A ilha ficou visível (ou escondida): liga ou desliga o relógio do rótulo. */
  setVisible(on: boolean): void {
    if (on === this.visible) return;
    this.visible = on;
    if (on) void this.refresh();
    this.syncTick();
  },

  /**
   * O relógio de 60 s só existe com a ilha à vista e algo que mude com o tempo (compromisso ou
   * clima): sem agenda conectada nem clima, não há timer nenhum.
   */
  syncTick(): void {
    const need = this.visible && (this.events.length > 0 || this.weatherOn);
    if (!need) {
      if (this.tickTimer != null) {
        window.clearInterval(this.tickTimer);
        this.tickTimer = null;
      }
      return;
    }
    if (this.tickTimer != null) return;
    this.tickTimer = window.setInterval(() => {
      if (!this.visible) return;
      void this.refresh();
      void this.maybeRefreshWeather();
      void this.checkHeadsUp();
      this.emit();
    }, TICK_MS);
  },

  async maybeRefreshWeather(): Promise<void> {
    if (this.weatherOn && Date.now() - this.weatherLoadedAt >= 30 * MIN)
      await this.refreshWeather();
  },

  /**
   * Agenda o próximo limite de compromisso de forma resiliente a sleep/hibernação:
   * nunca depende de um único `setTimeout` longo (limita cada espera a `MAX_BOUNDARY_DELAY_MS`
   * comparando com o relógio de parede `Date.now()`), e também reage a `onSystemWake()`.
   * Sem eventos futuros, nenhum timer é agendado (0% CPU).
   */
  schedule(): void {
    if (this.boundaryTimer != null) {
      window.clearTimeout(this.boundaryTimer);
      this.boundaryTimer = null;
    }
    const now = Date.now();
    const at = nextBoundary(this.events, now);
    this.boundaryTargetMs = at;
    if (at == null) return;
    const delay = nextBoundaryDelay(at, now);
    this.boundaryTimer = window.setTimeout(() => {
      this.boundaryTimer = null;
      if (
        this.boundaryTargetMs != null &&
        Date.now() + 1000 < this.boundaryTargetMs
      ) {
        this.schedule();
        return;
      }
      void this.onBoundary();
    }, delay);
  },

  async onBoundary(): Promise<void> {
    // Hora de avisar: lê de novo (o evento pode ter sido cancelado ou movido) antes de falar.
    await this.refresh(true);
    await this.checkHeadsUp();
    this.schedule();
  },

  /** Retomada pós-sleep/hibernação ou retorno de rede: reconfere compromissos e reagenda agora. */
  async onSystemWake(): Promise<void> {
    if (this.boundaryTimer != null) {
      window.clearTimeout(this.boundaryTimer);
      this.boundaryTimer = null;
    }
    this.boundaryTargetMs = null;
    await this.refresh(true);
    await this.checkHeadsUp();
    this.schedule();
  },

  async checkHeadsUp(): Promise<void> {
    const due = dueHeadsUp(this.events, Date.now(), this.notified);
    if (!due) return;
    // No silêncio (ou se a ponte falhar) não consome o aviso: ele ainda pode sair quando for permitido.
    const silencio = await IlhaBridge.quietNow();
    if (!silencio.ok || silencio.value !== false) return;
    this.notified.add(due.id);
    // Se o vigia (30 min) ou outra volta já entregou este compromisso no broker Rust, não repete.
    const already = await IlhaBridge.meetingNotified(due.id);
    if (already.ok && already.value === true) return;
    await IlhaBridge.markMeetingNotified(due.id);
    this.headsUp?.(due);
  },

  /** O compacto: a linha do próximo compromisso, ou `null`. */
  compactLine(
    nowMs = Date.now(),
  ): { text: string; soon: boolean; event: IslandEvent } | null {
    return compactEventLine(this.events, nowMs);
  },
};
