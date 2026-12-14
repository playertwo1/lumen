import test from "node:test";
import assert from "node:assert/strict";
import {
  capitalizeFirst,
  compactEventLine,
  countdown,
  dayHeading,
  dedupeEvents,
  longDayTitle,
  monthTitle,
  monthWeeks,
  weekdayLabels,
  dueHeadsUp,
  eventsOnDay,
  MAX_BOUNDARY_DELAY_MS,
  nextBoundary,
  nextBoundaryDelay,
  nextEvent,
  nothingConnected,
  rainHint,
  weatherLine,
} from "../src/core/ilha-info.ts";
import { monthDays } from "../src/core/calendar.ts";
import { compactCenter } from "../src/core/compact.ts";
import {
  forAgent,
  formatTokens,
  formatUsd,
  modelLabel,
  todayLine,
} from "../src/core/uso-hoje.ts";

const MIN = 60_000;
const NOW = new Date(2026, 11, 8, 14, 0, 0).getTime();
const ev = (id, title, startMin, lenMin = 30, extra = {}) => ({
  id,
  source: "google",
  title,
  startMs: NOW + startMin * MIN,
  endMs: NOW + (startMin + lenMin) * MIN,
  allDay: false,
  tz: null,
  ...extra,
});

test("the next event merges every calendar by start and skips all-day and finished ones", () => {
  const events = dedupeEvents([
    ev("orbit:1", "Tarefa", 90, 30, { source: "orbit" }),
    ev("g:1", "Reunião X", 15),
    ev("c:1", "Call", 40, 30, { source: "calcom" }),
    ev("g:0", "Já acabou", -60, 30),
    ev("g:day", "Feriado", -300, 1440, { allDay: true }),
  ]);
  assert.equal(nextEvent(events, NOW).id, "g:1");
  assert.equal(
    nextEvent(
      events.filter((e) => e.id !== "g:1"),
      NOW,
    ).id,
    "c:1",
  );
  assert.equal(nextEvent([ev("g:0", "Já acabou", -60)], NOW), null);
  // O evento em andamento ainda é o "próximo".
  assert.equal(nextEvent([ev("g:now", "Agora", -5, 30)], NOW).id, "g:now");
});

test("the same meeting read from two calendars becomes one, keeping the one with a link", () => {
  const list = dedupeEvents([
    ev("calcom:9", "Call com Cliente", 30, 30, { source: "calcom" }),
    ev("google:9", " call com  cliente ", 30, 30, {
      link: "https://meet.google.com/abc-defg-hij",
    }),
  ]);
  assert.equal(list.length, 1);
  assert.equal(list[0].link, "https://meet.google.com/abc-defg-hij");
  assert.equal(dedupeEvents([ev("a", "A", 30), ev("b", "B", 30)]).length, 2);
});

test("the compact line reads 'Em 15 min · Reunião X' and only shows inside the next hour", () => {
  assert.equal(
    compactEventLine([ev("g:1", "Reunião X", 15)], NOW).text,
    "Em 15 min · Reunião X",
  );
  assert.equal(compactEventLine([ev("g:1", "Reunião X", 15)], NOW).soon, false);
  assert.equal(compactEventLine([ev("g:1", "Reunião X", 8)], NOW).soon, true);
  assert.equal(compactEventLine([ev("g:1", "Longe", 120)], NOW), null);
  assert.equal(
    compactEventLine([ev("g:1", "Começou", -3, 30)], NOW).text,
    "Agora · Começou",
  );
  assert.equal(
    compactEventLine([ev("g:1", "Já vai longe", -20, 60)], NOW),
    null,
  );
  assert.equal(countdown(NOW + 90 * MIN, NOW), "Em 1 h 30");
  assert.equal(countdown(NOW + 8 * 60 * MIN, NOW), "às 22:00");
});

test("the 10-minute heads-up fires once per event and never for the past or the far future", () => {
  const events = [
    ev("g:1", "Reunião X", 9),
    ev("g:2", "Depois", 25),
    ev("g:3", "Passou", -2, 30),
  ];
  const notified = new Set();
  assert.equal(dueHeadsUp(events, NOW, notified).id, "g:1");
  notified.add("g:1");
  assert.equal(dueHeadsUp(events, NOW, notified), null);
  assert.equal(dueHeadsUp(events, NOW + 16 * MIN, notified).id, "g:2");
  assert.equal(
    dueHeadsUp([ev("all", "Dia", 5, 600, { allDay: true })], NOW, new Set()),
    null,
  );
});

test("the next boundary is 10 minutes before or the start, so a hidden island sleeps until then", () => {
  assert.equal(nextBoundary([ev("g:1", "A", 30)], NOW), NOW + 20 * MIN);
  assert.equal(nextBoundary([ev("g:1", "A", 5)], NOW), NOW + 5 * MIN);
  assert.equal(nextBoundary([ev("g:1", "A", -30)], NOW), null);
  assert.equal(nextBoundary([], NOW), null);
});

test("nextBoundaryDelay caps long sleeps to MAX_BOUNDARY_DELAY_MS and keeps a 1s floor", () => {
  assert.equal(nextBoundaryDelay(NOW + 120 * MIN, NOW), MAX_BOUNDARY_DELAY_MS);
  assert.equal(nextBoundaryDelay(NOW + 2 * MIN, NOW), 2 * MIN + 500);
  assert.equal(nextBoundaryDelay(NOW + 200, NOW), 1000);
  assert.equal(nextBoundaryDelay(NOW - 10_000, NOW), 1000);
});

test("nothing connected is told apart from connected-but-empty", () => {
  assert.equal(nothingConnected([]), true);
  assert.equal(
    nothingConnected([
      { id: "google", label: "G", state: "not_connected" },
      { id: "calcom", label: "C", state: "not_connected" },
    ]),
    true,
  );
  assert.equal(
    nothingConnected([
      { id: "google", label: "G", state: "ok" },
      { id: "calcom", label: "C", state: "not_connected" },
    ]),
    false,
  );
  assert.equal(
    nothingConnected([{ id: "google", label: "G", state: "reconnect" }]),
    false,
  );
});

test("a day lists timed events by hour and an all-day one spans its days", () => {
  const holiday = ev("h", "Feriado", 0, 0, {
    allDay: true,
    startMs: new Date(2026, 11, 8).getTime(),
    endMs: new Date(2026, 11, 10).getTime(),
  });
  const list = eventsOnDay(
    [ev("b", "B", 60), ev("a", "A", 30), holiday],
    new Date(2026, 11, 8),
  );
  assert.deepEqual(
    list.map((e) => e.id),
    ["h", "a", "b"],
  );
  assert.equal(eventsOnDay([holiday], new Date(2026, 11, 9)).length, 1);
  assert.equal(eventsOnDay([holiday], new Date(2026, 11, 10)).length, 0);
  assert.equal(dayHeading(new Date(2026, 11, 8), new Date(NOW)), "Hoje");
  assert.equal(dayHeading(new Date(2026, 11, 9), new Date(NOW)), "Amanhã");
});

test("rain hint says 'chuva em ~30 min' from the instant Rust computed, and only inside the hour", () => {
  const weather = (rainAtMs) => ({
    city: "X",
    unit: "c",
    temperature: 24,
    code: 3,
    isDay: true,
    label: "Nublado",
    icon: "nublado",
    rainAtMs,
    fetchedMs: NOW,
  });
  assert.equal(rainHint(weather(NOW + 30 * MIN), NOW), "chuva em ~30 min");
  assert.equal(rainHint(weather(NOW + 28 * MIN), NOW), "chuva em ~30 min");
  assert.equal(rainHint(weather(NOW + 3 * MIN), NOW), "chuva em ~5 min");
  assert.equal(rainHint(weather(NOW), NOW), "chovendo agora");
  assert.equal(rainHint(weather(NOW - 10 * MIN), NOW), "chovendo agora");
  assert.equal(rainHint(weather(NOW + 90 * MIN), NOW), null);
  assert.equal(rainHint(weather(null), NOW), null);
  assert.equal(weatherLine(weather(null), NOW), "☁️ 24° · Nublado");
  assert.equal(
    weatherLine(weather(NOW + 30 * MIN), NOW),
    "☁️ 24° · chuva em ~30 min",
  );
  assert.equal(
    weatherLine({ ...weather(null), unit: "f" }, NOW),
    "☁️ 24°F · Nublado",
  );
});

test("the compact island puts the next event before tasks and the weather last", () => {
  const base = {
    now: new Date(NOW),
    pendingApproval: null,
    notice: null,
    whatsapp: null,
    mailUnread: 0,
    todos: [],
    music: null,
  };
  assert.equal(compactCenter(base), null);
  assert.equal(
    compactCenter({ ...base, weather: "☁️ 24° · Nublado" }).kind,
    "weather",
  );
  const withEvent = compactCenter({
    ...base,
    weather: "☁️ 24°",
    event: { text: "Em 15 min · Reunião X", soon: false },
  });
  assert.deepEqual(
    [withEvent.kind, withEvent.text, withEvent.action],
    ["event", "Em 15 min · Reunião X", { kind: "view", view: "agenda" }],
  );
  assert.equal(
    compactCenter({
      ...base,
      mailUnread: 2,
      event: { text: "Em 15 min · X", soon: false },
    }).kind,
    "mail",
  );
});

test("usage: tokens, dollars and model names read the way the card shows them", () => {
  assert.equal(formatUsd(3.4), "US$ 3,40");
  assert.equal(formatUsd(0.004), "< US$ 0,01");
  assert.equal(formatUsd(0), "US$ 0,00");
  assert.equal(formatTokens(950), "950");
  assert.equal(formatTokens(12_400), "12 mil");
  assert.equal(formatTokens(1_250_000), "1,3 mi");
  assert.equal(modelLabel("claude-sonnet-4-5-20250929"), "Sonnet 4.5");
  assert.equal(modelLabel("claude-opus-4-1"), "Opus 4.1");
  assert.equal(modelLabel("gpt-5-codex"), "GPT-5 Codex");
  assert.equal(modelLabel("algo-novo"), "algo-novo");
  const today = {
    day: "2026-12-08",
    totalTokens: 0,
    costUsd: 0,
    partial: false,
    pricesFrom: "2026-12-08",
    models: [
      {
        agent: "claude",
        model: "claude-sonnet-4-5",
        totalTokens: 1_200_000,
        costUsd: 3.4,
      },
      {
        agent: "claude",
        model: "modelo-novo",
        totalTokens: 50_000,
        costUsd: null,
      },
      {
        agent: "codex",
        model: "gpt-5-codex",
        totalTokens: 300_000,
        costUsd: 1.1,
      },
    ],
  };
  const claude = forAgent(today, "claude");
  assert.equal(claude.totalTokens, 1_250_000);
  assert.equal(claude.partial, true);
  assert.equal(todayLine(claude), "Hoje: ≥ US$ 3,40 · 1,3 mi tokens");
  assert.equal(
    todayLine(forAgent(today, "codex")),
    "Hoje: ~US$ 1,10 · 300 mil tokens",
  );
});

test("the island calendar titles capitalize only the first letter", () => {
  assert.equal(capitalizeFirst(""), "");
  assert.equal(monthTitle(new Date(2026, 11, 1)), "Dezembro de 2026");
  assert.equal(longDayTitle(new Date(2026, 11, 12)), "Sábado, 12 de dezembro");
  assert.match(
    dayHeading(new Date(2026, 11, 12), new Date(NOW)),
    /^S\S+ 12 de dez/,
  );
});

test("the island calendar weekdays are short names from Monday, never repeated letters", () => {
  const labels = weekdayLabels();
  assert.equal(labels.length, 7);
  assert.equal(labels[0], "Seg");
  assert.equal(labels[6], "Dom");
  assert.equal(new Set(labels).size, 7);
});

test("the island calendar keeps only the weeks that have a day of the month", () => {
  const dec = new Date(2026, 11, 1);
  assert.equal(monthWeeks(monthDays(dec), dec).length, 35); // 30 nov … 3 jan
  const feb = new Date(2021, 1, 1); // starts on a Monday, 28 days
  assert.equal(monthWeeks(monthDays(feb), feb).length, 28);
  const aug = new Date(2026, 7, 1); // starts on a Saturday, 31 days
  assert.equal(monthWeeks(monthDays(aug), aug).length, 42);
});
