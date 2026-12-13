// Plan usage gauges (src/core/plan.ts, src/views/usage.ts): a port of the Mac's
// tests/ClaudePlanGaugeTests.swift, the Codex parsing of CodexPlanGauge.swift,
// and the pills' rules (where they show, what a click opens, what closes it).

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  agyBucketView,
  agyGroupLabel,
  agyPlanAt,
  claudeSubtitle,
  codexIsStale,
  codexResetsLabel,
  codexSubtitle,
  dominantPct,
  effectivePct,
  parseAgyPlan,
  parseClaudePlan,
  parseCodexPlan,
  pillLabel,
  planColor,
  resetLabel,
  restorePlanUsage,
} from "../src/core/plan.ts";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals } from "./tauri.mjs";
import { registerHookHandlers } from "../src/island/hooks.ts";
import { PlanCard } from "../src/views/plan-card.ts";
import {
  refreshAgyPlanUsage,
  agyPillVisible,
  claudeCompactPillVisible,
  claudePillVisible,
  codexPillVisible,
  openPlanColor,
  planCardOpen,
} from "../src/views/usage.ts";
import { DEFAULT_SETTINGS, State } from "../src/core/state.ts";

const NOW = Date.UTC(2026, 9, 7, 12, 0, 0);
const future = NOW / 1000 + 7200; // 2 hours from now, epoch seconds
const past = NOW / 1000 - 100;
const claude = (rl) => parseClaudePlan(rl, NOW);
const win = (pct, epochS) => ({ usedPct: pct, resetsAt: epochS * 1000 });

// ── ClaudePlanGauge.parse ─────────────────────────────────────────────────────

test("a full payload gives both windows", () => {
  const u = claude({
    five_hour: { used_percentage: 23.5, resets_at: future },
    seven_day: { used_percentage: 67.0, resets_at: future },
  });
  assert.equal(u.fiveHour.usedPct, 23.5);
  assert.equal(u.sevenDay.usedPct, 67);
  assert.equal(u.fiveHour.resetsAt, future * 1000);
  assert.equal(u.updatedAt, NOW);
});

test("missing or empty rate_limits is nothing", () => {
  assert.equal(claude(undefined), null);
  assert.equal(claude({}), null);
  assert.equal(claude("x"), null);
});

test("percentages: 150 is shown full, above 200 or below 0 is dropped, ints are fine", () => {
  const one = (pct) =>
    claude({ five_hour: { used_percentage: pct, resets_at: future } })
      ?.fiveHour;
  assert.equal(one(250), undefined);
  assert.equal(one(201), undefined);
  assert.equal(one(-5), undefined);
  assert.equal(one(150).usedPct, 100);
  assert.equal(one(42).usedPct, 42);
  assert.equal(one("42"), undefined);
});

test("a reset more than 400 days away is milliseconds in disguise", () => {
  const far = NOW / 1000 + 401 * 86400;
  assert.equal(
    claude({ five_hour: { used_percentage: 50, resets_at: far } }),
    null,
  );
  assert.equal(
    claude({ five_hour: { used_percentage: 50, resets_at: NOW } }),
    null,
  );
  assert.equal(
    claude({ five_hour: { used_percentage: 50, resets_at: 0 } }),
    null,
  );
});

test("one good window is enough", () => {
  const u = claude({
    five_hour: { used_percentage: 250, resets_at: future },
    seven_day: { used_percentage: 10, resets_at: future },
  });
  assert.equal(u.fiveHour, undefined);
  assert.equal(u.sevenDay.usedPct, 10);
});

// ── effectivePct / dominantPct ────────────────────────────────────────────────

test("a window whose reset has passed counts as 0", () => {
  assert.equal(effectivePct(win(80, past), NOW), 0);
  assert.equal(effectivePct(win(80, future), NOW), 80);
});

test("the dominant percentage is the higher window", () => {
  const both = {
    fiveHour: win(30, future),
    sevenDay: win(70, future),
    updatedAt: NOW,
  };
  const fhOnly = { fiveHour: win(55, future), updatedAt: NOW };
  const empty = { updatedAt: NOW };
  assert.equal(dominantPct(both, NOW), 70);
  assert.equal(dominantPct(fhOnly, NOW), 55);
  assert.equal(dominantPct(empty, NOW), null);
  assert.equal(dominantPct(null, NOW), null);
  // An expired week no longer dominates.
  assert.equal(
    dominantPct(
      { fiveHour: win(30, future), sevenDay: win(90, past), updatedAt: NOW },
      NOW,
    ),
    30,
  );
});

// ── color / labels ────────────────────────────────────────────────────────────

test("colours: grey, then green below 50, orange below 80, red", () => {
  assert.equal(planColor(null), "#6B7079");
  assert.equal(planColor(0), "#22C55E");
  assert.equal(planColor(49), "#22C55E");
  assert.equal(planColor(50), "#F59E0B");
  assert.equal(planColor(79), "#F59E0B");
  assert.equal(planColor(80), "#F4505E");
  assert.equal(planColor(100), "#F4505E");
});

test("pill labels read like the Mac's header pill", () => {
  const both = {
    fiveHour: win(30, future),
    sevenDay: win(70, future),
    updatedAt: NOW,
  };
  assert.equal(pillLabel("Claude", null, NOW), "Claude —");
  assert.equal(pillLabel("Claude", { updatedAt: NOW }, NOW), "Claude —");
  assert.equal(pillLabel("Claude", both, NOW), "Claude 70%");
  assert.equal(
    pillLabel("Codex", { sevenDay: win(12.4, future), updatedAt: NOW }, NOW),
    "Codex 12%",
  );
  assert.equal(pillLabel("Codex", null, NOW), "Codex —");
});

test("reset times: a countdown for 5 hours, a weekday for the week", () => {
  assert.equal(resetLabel(win(10, NOW / 1000 + 4800), false, NOW), "in 1 h 20");
  assert.equal(resetLabel(win(10, NOW / 1000 + 300), false, NOW), "in 5 min");
  assert.equal(resetLabel(win(10, past), false, NOW), "Resetting…");
  const at = new Date(2026, 9, 12, 9, 5); // a Monday, local time
  assert.equal(
    resetLabel(
      { usedPct: 1, resetsAt: at.getTime() },
      true,
      at.getTime() - 3600_000,
    ),
    "Mon 9:05",
  );
});

test("subtitles say how old the numbers are", () => {
  assert.equal(
    claudeSubtitle(null, NOW),
    "Waiting for a response from Claude Code",
  );
  assert.equal(claudeSubtitle({ updatedAt: NOW - 30_000 }, NOW), "just now");
  assert.equal(
    claudeSubtitle({ updatedAt: NOW - 12 * 60_000 }, NOW),
    "12 min ago",
  );
  assert.equal(
    claudeSubtitle({ updatedAt: NOW - 3 * 3600_000 }, NOW),
    "3 h ago",
  );
  assert.equal(codexSubtitle(null, NOW), "Asking Codex…");
  assert.equal(
    codexSubtitle({ planType: "plus", updatedAt: NOW - 120_000 }, NOW),
    "plus · 2 min ago",
  );
});

test("the last Claude numbers survive a restart, and junk does not", () => {
  const u = { fiveHour: win(30, future), updatedAt: NOW };
  assert.deepEqual(restorePlanUsage(JSON.stringify(u)), u);
  assert.equal(restorePlanUsage(null), null);
  assert.equal(restorePlanUsage("{"), null);
  assert.equal(
    restorePlanUsage(
      JSON.stringify({
        updatedAt: NOW,
        fiveHour: { usedPct: 900, resetsAt: 1 },
      }),
    ),
    null,
  );
});

// ── CodexPlanGauge.parse ──────────────────────────────────────────────────────

test("Codex windows are sorted by duration, not by primary/secondary", () => {
  const u = parseCodexPlan(
    {
      rateLimits: {
        planType: "plus",
        primary: {
          usedPercent: 64,
          resetsAt: future + 86400,
          windowDurationMins: 10080,
        },
        secondary: {
          usedPercent: 12.5,
          resetsAt: future,
          windowDurationMins: 300,
        },
      },
    },
    NOW,
  );
  assert.equal(u.planType, "plus");
  assert.equal(u.fiveHour.usedPct, 12.5);
  assert.equal(u.sevenDay.usedPct, 64);
  assert.equal(u.sevenDay.resetsAt, (future + 86400) * 1000);
});

test("a Codex window without a duration is the week; percentages are clamped", () => {
  const u = parseCodexPlan(
    { rateLimits: { primary: { usedPercent: 140, resetsAt: future } } },
    NOW,
  );
  assert.equal(u.fiveHour, undefined);
  assert.equal(u.sevenDay.usedPct, 100);
  const low = parseCodexPlan(
    { rateLimits: { primary: { usedPercent: -3, resetsAt: future } } },
    NOW,
  );
  assert.equal(low.sevenDay.usedPct, 0);
});

test("free resets: the count and the soonest available expiry", () => {
  const u = parseCodexPlan(
    {
      rateLimits: {
        primary: {
          usedPercent: 5,
          resetsAt: future,
          windowDurationMins: 10080,
        },
      },
      rateLimitResetCredits: {
        availableCount: 2,
        credits: [
          { status: "available", expiresAt: Date.UTC(2026, 10, 20, 12) / 1000 },
          { status: "used", expiresAt: Date.UTC(2026, 9, 1, 12) / 1000 },
          { status: "available", expiresAt: Date.UTC(2026, 9, 9, 12) / 1000 },
        ],
      },
    },
    NOW,
  );
  assert.equal(u.resetCredits, 2);
  assert.equal(u.resetCreditExpiresAt, Date.UTC(2026, 9, 9, 12));
  assert.equal(codexResetsLabel(u), "2 available · until Oct 9");
  assert.equal(codexResetsLabel({ ...u, resetCredits: 0 }), "0 available");
  assert.equal(codexResetsLabel({ updatedAt: NOW }), "—");
  assert.equal(codexResetsLabel(null), "—");
});

test("no Codex limits, or only broken ones, is nothing", () => {
  assert.equal(parseCodexPlan(null, NOW), null);
  assert.equal(parseCodexPlan({}, NOW), null);
  assert.equal(
    parseCodexPlan(
      { rateLimits: { primary: { usedPercent: "5", resetsAt: future } } },
      NOW,
    ),
    null,
  );
  assert.equal(
    parseCodexPlan({ rateLimits: { primary: { usedPercent: 5 } } }, NOW),
    null,
  );
});

test("Codex is asked again only once its numbers are a minute old", () => {
  assert.equal(codexIsStale(null, NOW), true);
  assert.equal(codexIsStale({ updatedAt: NOW - 59_000 }, NOW), false);
  assert.equal(codexIsStale({ updatedAt: NOW - 60_000 }, NOW), true);
});

// ── The pills in the island ───────────────────────────────────────────────────

registerHookHandlers({ alert() {}, setView() {}, reveal() {}, dropPin() {} });

beforeEach(() => {
  State.settings = { ...DEFAULT_SETTINGS };
  State.view = "overview";
  State.paused = false;
  State.planUsage = null;
  State.codexPlanUsage = null;
  State.showingPlanDetail = false;
  State.planDetailIsCodex = false;
  State.agyPlanUsage = null;
  State.planDetailIsAgy = false;
});

test("both pills are off by default, so the header is as it shipped", () => {
  assert.equal(claudePillVisible(), false);
  assert.equal(codexPillVisible(), false);
});

test("the Claude pill needs the switch and the relay, and the overview", () => {
  State.settings.showPlanInNotch = true;
  assert.equal(claudePillVisible(), false);
  State.settings.planRelayInstalled = true;
  assert.equal(claudePillVisible(), true);
  State.view = "prompt";
  assert.equal(claudePillVisible(), false);
});

test("the compact Claude pill needs compact mode, the switch and the relay", () => {
  assert.equal(claudeCompactPillVisible(), false);
  State.mode = "compact";
  State.settings.showPlanInCompactIsland = true;
  assert.equal(claudeCompactPillVisible(), false);
  State.settings.planRelayInstalled = true;
  assert.equal(claudeCompactPillVisible(), true);
  State.mode = "expanded";
  assert.equal(claudeCompactPillVisible(), false);
});

test("the Codex pill needs only its switch, on the overview", () => {
  State.settings.showCodexPlanInNotch = true;
  assert.equal(codexPillVisible(), true);
  State.view = "settings";
  assert.equal(codexPillVisible(), false);
});

test("an open card follows its pill, and Mochi wears that plan's colour", () => {
  State.settings.showPlanInNotch = true;
  State.settings.planRelayInstalled = true;
  State.showingPlanDetail = true;
  assert.equal(planCardOpen(), true);
  assert.equal(openPlanColor(), "#6B7079");
  // The Codex card cannot be open without its pill.
  State.planDetailIsCodex = true;
  assert.equal(planCardOpen(), false);
  State.settings.showCodexPlanInNotch = true;
  assert.equal(planCardOpen(), true);
  State.codexPlanUsage = {
    sevenDay: win(85, Date.now() / 1000 + 3600),
    updatedAt: Date.now(),
  };
  assert.equal(openPlanColor(), "#F4505E");
});

test("the plan card opens via compact island setting on the overview", () => {
  State.view = "overview";
  State.settings.showPlanInNotch = false;
  State.settings.showPlanInCompactIsland = true;
  State.settings.planRelayInstalled = true;
  State.showingPlanDetail = true;
  assert.equal(planCardOpen(), true);
});

test("focusing another pill closes the plan card", () => {
  State.loadIntegrationTasks();
  State.showingPlanDetail = true;
  State.setFocus(State.tasks[0].id);
  assert.equal(State.showingPlanDetail, false);
});

test("a status line call updates the numbers and nothing else, even when paused", () => {
  State.paused = true;
  const tasks = JSON.stringify(State.tasks);
  emit("hook", {
    hook_event_name: "StatusLine",
    session_id: "s1",
    rate_limits: {
      five_hour: { used_percentage: 42, resets_at: Date.now() / 1000 + 3600 },
    },
  });
  assert.equal(State.planUsage.fiveHour.usedPct, 42);
  assert.equal(JSON.stringify(State.tasks), tasks);
  // Without limits (API-key users) the last numbers stay.
  emit("hook", { hook_event_name: "StatusLine", session_id: "s1" });
  assert.equal(State.planUsage.fiveHour.usedPct, 42);
});

// ── Antigravity (`agy /usage`) ────────────────────────────────────────────────

const agyBucket = (
  window,
  remaining,
  reset = "2026-10-08T12:00:00Z",
  extra = {},
) => ({ window, remaining_fraction: remaining, reset_time: reset, ...extra });

test("each Antigravity window shows the group closest to its limit", () => {
  const u = parseAgyPlan(
    {
      groups: [
        {
          buckets: [
            agyBucket("weekly", 0.4),
            agyBucket("5h", 0.9, "2026-10-07T15:00:00Z"),
          ],
        },
        {
          buckets: [
            agyBucket("weekly", 0.1, "2026-10-09T00:00:00Z"),
            agyBucket("5h", 1, "2026-10-07T14:00:00Z"),
          ],
        },
      ],
    },
    NOW,
  );
  assert.equal(u.sevenDay.usedPct, 90);
  assert.equal(u.sevenDay.resetsAt, Date.parse("2026-10-09T00:00:00Z"));
  assert.equal(u.fiveHour.usedPct, 10);
  assert.equal(u.updatedAt, NOW);
});

test("a disabled Antigravity bucket is left out, and junk is nothing", () => {
  const u = parseAgyPlan(
    {
      groups: [
        {
          buckets: [
            agyBucket("5h", 1, undefined, { disabled: true }),
            agyBucket("weekly", 0.25),
          ],
        },
      ],
    },
    NOW,
  );
  assert.equal(u.fiveHour, undefined);
  assert.equal(u.sevenDay.usedPct, 75);
  assert.equal(parseAgyPlan(null, NOW), null);
  // No recognised window at all is not an answer; a 5 h bucket nobody can read is one (see below).
  assert.equal(
    parseAgyPlan({ groups: [{ buckets: [agyBucket("monthly", 0.5)] }] }, NOW),
    null,
  );
  assert.equal(parseAgyPlan({ groups: "x" }, NOW), null);
});

test("uma fração finita fora de 0..1 é indisponível: nem 0 % nem 100 %", () => {
  const u = parseAgyPlan(
    {
      groups: [
        {
          buckets: [
            agyBucket("5h", -0.5),
            agyBucket("weekly", 2),
            agyBucket("weekly", 0.75, "2026-10-09T00:00:00Z"),
          ],
        },
      ],
    },
    NOW,
  );
  assert.equal(u.fiveHour, undefined);
  assert.equal(u.sevenDay.usedPct, 25); // só a leitura válida entra no resumo
  const [low, high] = u.groups[0].buckets;
  assert.equal(agyBucketView(low, NOW).state, "unavailable");
  assert.equal(agyBucketView(high, NOW).state, "unavailable");
  // Os extremos válidos continuam valendo.
  const edge = parseAgyPlan(
    { groups: [{ buckets: [agyBucket("5h", 0), agyBucket("weekly", 1)] }] },
    NOW,
  );
  assert.equal(edge.fiveHour.usedPct, 100);
  assert.equal(edge.sevenDay.usedPct, 0);
  // Uma única fração fora da faixa não vira 100 %/0 % no resumo nem na pílula.
  const only = parseAgyPlan(
    { groups: [{ buckets: [agyBucket("5h", 7)] }] },
    NOW,
  );
  assert.equal(dominantPct(only, NOW), null);
  assert.equal(pillLabel("Antigravity", only, NOW), "Antigravity —");
});

test("snapshot válido sem bucket utilizável é uma leitura nova e mostra os estados", () => {
  installFakeDom();
  const u = parseAgyPlan(
    {
      groups: [
        {
          name: "Gemini",
          buckets: [
            agyBucket("5h", 1, undefined, { disabled: true }),
            agyBucket("weekly", "x"),
          ],
        },
        { buckets: [agyBucket("5h", 0.5, "sem data")] },
      ],
    },
    NOW,
  );
  assert.ok(u, "uma resposta bem formada não é falha");
  assert.equal(u.updatedAt, NOW);
  assert.equal(u.fiveHour, undefined);
  assert.equal(u.sevenDay, undefined);
  assert.equal(dominantPct(u, NOW), null);
  assert.equal(planColor(dominantPct(u, NOW)), "#6B7079"); // neutro, sem cor de saldo cheio
  State.planDetailIsAgy = true;
  State.agyPlanUsage = u;
  const card = new PlanCard();
  card.sync(NOW);
  const text = card.el.textContent;
  assert.ok(text.includes("Não se aplica") && text.includes("Indisponível"));
  assert.ok(!/(?:^|\D)\d+%/.test(text), "nenhum percentual inventado");
});

// ── Antigravity por grupo: a janela vencida de um grupo não zera os outros ─────

const T0 = Date.parse("2026-11-29T00:00:00Z");
const MIN = 60_000;
/** A fixture da spec: duas janelas de 5 h, a do primeiro grupo vence às 00:01. */
const twoGroups = () => ({
  groups: [
    { buckets: [agyBucket("5h", 0.1, "2026-11-29T00:01:00Z")] },
    { buckets: [agyBucket("5h", 0.4, "2026-11-29T00:30:00Z")] },
  ],
});

test("regressão: a janela vencida de um grupo não zera o indicador enquanto outro grupo ainda consome", () => {
  const u = parseAgyPlan(twoGroups(), T0); // um único snapshot, sem nova leitura
  assert.equal(dominantPct(u, T0), 90);
  assert.equal(dominantPct(u, T0 + 2 * MIN), 60); // antes do patch: 0
  assert.equal(pillLabel("Antigravity", u, T0 + 2 * MIN), "Antigravity 60%");
});

test("a fronteira exata do reset já é vencida (00:01), e o reset exibido é o do mesmo grupo", () => {
  const u = parseAgyPlan(twoGroups(), T0);
  assert.equal(dominantPct(u, T0 + MIN - 1), 90);
  assert.equal(dominantPct(u, T0 + MIN), 60);
  assert.equal(
    agyPlanAt(u, T0).fiveHour.resetsAt,
    Date.parse("2026-11-29T00:01:00Z"),
  );
  assert.equal(agyPlanAt(u, T0 + 2 * MIN).fiveHour.usedPct, 60);
  assert.equal(
    agyPlanAt(u, T0 + 2 * MIN).fiveHour.resetsAt,
    Date.parse("2026-11-29T00:30:00Z"),
  );
});

test("5 h e semanal com vencimentos distintos: a semana não é zerada pela janela curta", () => {
  const u = parseAgyPlan(
    {
      groups: [
        {
          name: "Gemini",
          buckets: [
            agyBucket("5h", 0.2, "2026-11-29T00:01:00Z"),
            agyBucket("weekly", 0.5, "2026-12-02T00:00:00Z"),
          ],
        },
      ],
    },
    T0,
  );
  const later = agyPlanAt(u, T0 + 5 * MIN);
  assert.equal(later.fiveHour, undefined); // vencida: aguarda leitura, não vira 0 %
  assert.equal(later.sevenDay.usedPct, 50);
  assert.equal(dominantPct(u, T0 + 5 * MIN), 50);
});

test("todas as janelas vencidas: estado neutro, sem cor de saldo cheio", () => {
  const u = parseAgyPlan(twoGroups(), T0);
  const late = T0 + 31 * MIN;
  assert.equal(dominantPct(u, late), null);
  assert.equal(pillLabel("Antigravity", u, late), "Antigravity —");
  assert.equal(planColor(dominantPct(u, late)), "#6B7079");
  assert.deepEqual(agyBucketView(u.groups[0].buckets[0], late), {
    state: "waiting",
  });
});

test("estados do bucket: ausente, desabilitado, ilegível e aguardando nunca viram 0 %", () => {
  const u = parseAgyPlan(
    {
      groups: [
        {
          buckets: [
            agyBucket("5h", 1, undefined, { disabled: true }),
            agyBucket("weekly", "x"),
            agyBucket("weekly", 0.5, "sem data"),
            agyBucket("weekly", 0.3, "2026-11-29T00:10:00Z"),
          ],
        },
      ],
    },
    T0,
  );
  const [fiveHour, , , weekly] = u.groups[0].buckets;
  assert.equal(agyBucketView(fiveHour, T0).state, "disabled");
  assert.equal(agyBucketView(u.groups[0].buckets[1], T0).state, "unavailable"); // fração inválida
  assert.equal(agyBucketView(u.groups[0].buckets[2], T0).state, "unavailable"); // reset inválido
  assert.equal(agyBucketView(undefined, T0).state, "unavailable"); // janela ausente no grupo
  assert.equal(agyBucketView(weekly, T0).state, "ok");
  assert.equal(agyBucketView(weekly, T0 + 10 * MIN).state, "waiting");
  assert.equal(agyPlanAt(u, T0).fiveHour, undefined); // desabilitada fica fora do máximo
  assert.equal(agyPlanAt(u, T0).sevenDay.usedPct, 70);
});

test("um 0 % confirmado pela CLI continua sendo 0 %, e não 'sem dados'", () => {
  const u = parseAgyPlan(
    { groups: [{ buckets: [agyBucket("5h", 1, "2026-11-29T05:00:00Z")] }] },
    T0,
  );
  assert.equal(dominantPct(u, T0), 0);
  assert.equal(pillLabel("Antigravity", u, T0), "Antigravity 0%");
  assert.equal(agyBucketView(u.groups[0].buckets[0], T0).state, "ok");
});

test("empate: o percentual e o reset exibidos são do mesmo bucket, com regra fixa", () => {
  const groups = [
    { buckets: [agyBucket("5h", 0.5, "2026-11-29T01:00:00Z")] },
    { buckets: [agyBucket("5h", 0.5, "2026-11-29T03:00:00Z")] },
    { buckets: [agyBucket("5h", 0.5, "2026-11-29T03:00:00Z")] },
  ];
  const forward = agyPlanAt(parseAgyPlan({ groups }, T0), T0).fiveHour;
  assert.equal(forward.usedPct, 50);
  assert.equal(forward.resetsAt, Date.parse("2026-11-29T03:00:00Z")); // vence o reset mais tardio
  const reversed = agyPlanAt(
    parseAgyPlan({ groups: [...groups].reverse() }, T0),
    T0,
  ).fiveHour;
  assert.deepEqual(reversed, forward); // a ordem dos grupos não muda o resultado
});

test("nomes: o da CLI é mantido; sem nome (ou vazio) o rótulo é neutro; nomes iguais não se fundem", () => {
  const u = parseAgyPlan(
    {
      groups: [
        { name: "  Gemini ", buckets: [agyBucket("5h", 0.5)] },
        { buckets: [agyBucket("5h", 0.5)] },
        { name: "   ", buckets: [agyBucket("5h", 0.5)] },
        { name: "Gemini", buckets: [agyBucket("weekly", 0.5)] },
        { name: 7, buckets: [] }, // sem bucket reconhecido: não vira seção
      ],
    },
    T0,
  );
  assert.deepEqual(
    u.groups.map((g, i) => agyGroupLabel(g, i)),
    ["Gemini", "Grupo 2", "Grupo 3", "Gemini"],
  );
});

test("uma leitura nova atualiza os grupos; uma falha não renova nada", () => {
  const first = parseAgyPlan(twoGroups(), T0);
  const second = parseAgyPlan(
    { groups: [{ buckets: [agyBucket("5h", 0.9, "2026-11-29T05:00:00Z")] }] },
    T0 + 40 * MIN,
  );
  assert.equal(second.updatedAt, T0 + 40 * MIN);
  assert.equal(second.groups.length, 1);
  assert.equal(dominantPct(second, T0 + 41 * MIN), 10);
  assert.equal(dominantPct(first, T0 + 41 * MIN), null); // o antigo segue vencido, com a idade antiga
  assert.equal(first.updatedAt, T0);
  // Falha de transporte ou resposta inválida (sem grupos, sem janela reconhecida): nada para guardar.
  assert.equal(parseAgyPlan(null, T0 + 40 * MIN), null);
  assert.equal(parseAgyPlan({}, T0), null);
  assert.equal(parseAgyPlan({ groups: [] }, T0), null);
  assert.equal(
    parseAgyPlan(
      { groups: [{ buckets: [{ window: "monthly" }] }, { buckets: [] }] },
      T0,
    ),
    null,
  );
});

test("refresh: resposta bem formada renova a idade; falha ou resposta inválida preserva a anterior", async () => {
  const wait = () => new Promise((r) => setTimeout(r, 5));
  const original = internals.invoke;
  let answer;
  internals.invoke = async (cmd, args) =>
    cmd === "agy_plan_usage" ? answer : original(cmd, args);
  try {
    State.paused = false;
    // 1. Bem formada, mas só com buckets desabilitados: vira o estado, com idade nova.
    answer = {
      groups: [
        { buckets: [agyBucket("5h", 1, undefined, { disabled: true })] },
      ],
    };
    refreshAgyPlanUsage();
    await wait();
    const first = State.agyPlanUsage;
    assert.ok(first && first.groups[0].buckets[0].disabled);
    // 2. Fica velha; falha de transporte (null) e resposta inválida não a renovam nem a apagam.
    first.updatedAt = Date.now() - 10 * 60_000;
    const oldAge = first.updatedAt;
    for (answer of [null, { groups: "x" }, { groups: [] }]) {
      refreshAgyPlanUsage();
      await wait();
      assert.equal(State.agyPlanUsage, first);
      assert.equal(State.agyPlanUsage.updatedAt, oldAge);
    }
    // 3. Uma leitura nova substitui os grupos e a idade.
    answer = {
      groups: [
        {
          name: "Novo",
          buckets: [
            agyBucket("5h", 0.5, new Date(Date.now() + 3600_000).toISOString()),
          ],
        },
      ],
    };
    refreshAgyPlanUsage();
    await wait();
    assert.equal(State.agyPlanUsage.groups[0].name, "Novo");
    assert.ok(State.agyPlanUsage.updatedAt > oldAge);
  } finally {
    internals.invoke = original;
  }
});

test("sem grupos no estado (snapshot legado, Claude, Codex) nada muda no cálculo compartilhado", () => {
  const legacy = {
    fiveHour: win(80, past),
    sevenDay: win(30, future),
    updatedAt: NOW,
  };
  assert.equal(agyPlanAt(legacy, NOW), legacy);
  assert.equal(agyPlanAt(null, NOW), null);
  assert.equal(dominantPct(legacy, NOW), 30);
  assert.equal(effectivePct(legacy.fiveHour, NOW), 0);
});

test("o cartão do Antigravity mostra uma seção por grupo, com o estado de cada bucket", () => {
  installFakeDom();
  State.planDetailIsAgy = true;
  State.agyPlanUsage = parseAgyPlan(
    {
      groups: [
        {
          name: "Gemini",
          buckets: [
            agyBucket("5h", 0.1, "2026-11-29T00:01:00Z"),
            agyBucket("weekly", 0.5, "2026-12-02T00:00:00Z"),
          ],
        },
        { buckets: [agyBucket("5h", 1, undefined, { disabled: true })] },
      ],
    },
    T0,
  );
  const card = new PlanCard();
  card.sync(T0);
  assert.equal(card.el.find(".plan-group").length, 2);
  assert.deepEqual(
    card.el.find(".plan-group-name").map((e) => e.textContent),
    ["Gemini", "Grupo 2"],
  );
  let text = card.el.textContent;
  assert.ok(text.includes("90%") && text.includes("50%"));
  assert.ok(text.includes("Não se aplica")); // 5 h desabilitada do grupo 2
  assert.ok(text.includes("Indisponível")); // semanal ausente do grupo 2: nunca 0 %
  // Depois do reset, sem leitura nova: aguardando, sem inventar o próximo reset nem zerar.
  card.sync(T0 + 2 * MIN);
  text = card.el.textContent;
  assert.ok(text.includes("Aguardando atualização"));
  assert.ok(!text.includes("90%") && !/(?:^|\D)0%/.test(text)); // nem 90 % velho, nem um 0 % inventado
  assert.ok(text.includes("50%")); // a semana segue valendo
});

test("the Antigravity pill needs only its switch, on the overview, and reads like the others", () => {
  assert.equal(agyPillVisible(), false);
  State.settings.showAntigravityPlanInNotch = true;
  assert.equal(agyPillVisible(), true);
  State.view = "settings";
  assert.equal(agyPillVisible(), false);
  assert.equal(pillLabel("Antigravity", null, NOW), "Antigravity —");
  assert.equal(
    pillLabel(
      "Antigravity",
      { updatedAt: NOW, sevenDay: { usedPct: 43, resetsAt: NOW + 1e6 } },
      NOW,
    ),
    "Antigravity 43%",
  );
});

test("the Antigravity card follows its pill, and Mochi wears its colour", () => {
  State.showingPlanDetail = true;
  State.planDetailIsAgy = true;
  assert.equal(planCardOpen(), false);
  State.settings.showAntigravityPlanInNotch = true;
  assert.equal(planCardOpen(), true);
  State.agyPlanUsage = {
    sevenDay: { usedPct: 85, resetsAt: Date.now() + 3600_000 },
    updatedAt: Date.now(),
  };
  assert.equal(openPlanColor(), "#F4505E");
});
