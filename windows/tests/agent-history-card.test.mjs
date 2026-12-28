// The Statistics history card: grouping by project, combinable filters, reset, the
// 24 h note, the empty state and the explicit open click. Keyboard access comes from native
// inputs, selects and buttons: the test drives their own events (input, change, click).
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { installFakeDom } from "./fakedom.mjs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css"))
      return {
        url: new URL(specifier, context.parentURL).href,
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".css"))
      return { format: "module", source: "", shortCircuit: true };
    return nextLoad(url, context);
  },
});

installFakeDom();
// A real input starts with an empty value; the fake one keeps none.
const createElement = document.createElement;
document.createElement = (tag) => {
  const el = createElement(tag);
  if (tag === "input") el.value = "";
  el.querySelectorAll = (selector) => el.find(selector); // the segmented control restyles its buttons
  return el;
};
document.visibilityState = "hidden";
document.addEventListener = () => {};
document.documentElement = { dataset: {} };
globalThis.window ??= globalThis;
window.addEventListener = () => {};
const { setLanguage } = await import("../src/i18n/i18n.ts");
const { insightsPage, sessionHistoryCard } = await import(
  "../src/hub/pages/insights.ts"
);

const NOW = Date.parse("2026-11-29T12:00:00Z");
const hoursAgo = (hours) => new Date(NOW - hours * 3_600_000).toISOString();
const row = (sessionId, project, agent, state, lastActiveAt) => ({
  sessionId,
  date: "2026-11-29",
  project,
  agent,
  state,
  lastActiveAt,
});
// Timers never fire on their own here: a real 24 h timeout would keep Node alive.
const inertTimers = { set: () => 0, clear: () => {} };
const HISTORY = [
  row("orbit-codex", "Orbit", "codex", "done", hoursAgo(1)),
  row("orbit-claude", "Orbit", "claude", "error", hoursAgo(2)),
  row("garden-codex", "Garden", "codex", "unknown", hoursAgo(3)),
  row("loose-codex", null, "codex", "interrupted", hoursAgo(4)),
  row("ancient", "Orbit", "codex", "done", hoursAgo(72)),
];

function draw(opened = []) {
  setLanguage("en");
  const card = sessionHistoryCard(
    HISTORY,
    async (id) => {
      opened.push(id);
      return id !== "garden-codex";
    },
    () => NOW,
    inertTimers,
  );
  const [search] = card.find("INPUT");
  const [agent, state] = card.find("SELECT");
  const pick = (select, value) => {
    select.value = value;
    select.fire("change");
  };
  const groups = () =>
    card
      .find("DIV")
      .filter(
        (el) =>
          el.getAttribute("role") === "group" &&
          !el.classList.contains("hub-segmented"),
      )
      .map((el) => el.getAttribute("aria-label"));
  const buttons = () => card.find("BUTTON");
  const byText = (text) => buttons().find((b) => b.textContent === text);
  return { card, search, agent, state, pick, groups, buttons, byText };
}

test("opens on the last 24 h grouped by project, newest group first, with the hidden count", () => {
  const { card, groups } = draw();
  assert.deepEqual(groups(), ["Orbit", "Garden", "Project not identified"]);
  assert.equal(
    card.find("BUTTON").filter((b) => b.textContent.startsWith("Open ")).length,
    4,
  );
  assert.match(
    card.textContent,
    /Hidden sessions \(older than 24 h or without a time\): 1\. Choose All time to see them\./,
  );
});

test("filters combine, All time shows the old session, and Clear filters restores the defaults", () => {
  const { card, search, agent, state, pick, groups, byText } = draw();
  pick(agent, "codex");
  assert.deepEqual(groups(), ["Orbit", "Garden", "Project not identified"]);
  pick(state, "done");
  assert.deepEqual(groups(), ["Orbit"]);
  search.value = "garden";
  search.fire("input");
  assert.deepEqual(groups(), []);
  assert.match(card.textContent, /No sessions found\./);
  byText("All time").fire("click");
  assert.match(
    card.textContent,
    /No sessions found\./,
    "the old Orbit session does not match 'garden'",
  );
  search.value = "orbit";
  search.fire("input");
  assert.deepEqual(groups(), ["Orbit"]);
  assert.match(card.textContent, /Orbit · 2/);

  byText("Clear filters").fire("click");
  assert.equal(search.value, "");
  const [freshAgent, freshState] = card.find("SELECT");
  assert.equal(freshAgent.value, "all");
  assert.equal(freshState.value, "all");
  assert.deepEqual(groups(), ["Orbit", "Garden", "Project not identified"]);
  assert.match(
    card.textContent,
    /Hidden sessions \(older than 24 h or without a time\): 1/,
  );
});

test("an agent with no local history says so instead of showing an empty zero", () => {
  const { card, agent, pick, groups } = draw();
  assert.ok(
    agent
      .find("OPTION")
      .some((o) => o.textContent === "Claude · no local history"),
  );
  pick(agent, "antigravity");
  assert.deepEqual(groups(), []);
  assert.match(
    card.textContent,
    /Antigravity has no local history on this computer\./,
  );
});

test("unknown state and time are labelled, never filled in", () => {
  const { card, state, pick, byText } = draw();
  pick(state, "unknown");
  assert.match(card.textContent, /Unknown state · Codex/);
  const bare = sessionHistoryCard(
    [row("bare", null, "codex", "unknown", null)],
    async () => true,
    () => NOW,
    inertTimers,
  );
  assert.match(bare.textContent, /No sessions found\./);
  assert.match(
    bare.textContent,
    /Hidden sessions \(older than 24 h or without a time\): 1/,
  );
  bare
    .find("BUTTON")
    .find((b) => b.textContent === "All time")
    .fire("click");
  assert.match(bare.textContent, /Unknown time · Unknown state · Codex/);
  assert.match(bare.textContent, /Project not identified · 1/);
  assert.ok(byText("Clear filters"));
});

test("a click opens only that session, and a failed open is reported", async () => {
  const opened = [];
  const { card, buttons } = draw(opened);
  const open = buttons().filter((b) => b.textContent.startsWith("Open "));
  assert.deepEqual(opened, [], "nothing opens before a click");
  open[0].fire("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(opened, ["orbit-codex"]);
  assert.doesNotMatch(card.textContent, /Could not open session/);
  const garden = open.find((b) => b.textContent === "Open Garden");
  garden.fire("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(opened, ["orbit-codex", "garden-codex"]);
  assert.match(card.textContent, /Could not open session\./);
});

test("the card drops a session when its 24 h end passes while it stays open", () => {
  setLanguage("en");
  let now = NOW;
  const pending = [];
  const timers = {
    set: (fn, ms) => {
      const timer = { fn, ms, cleared: false };
      pending.push(timer);
      return timer;
    },
    clear: (timer) => {
      timer.cleared = true;
    },
  };
  const history = [
    row("fresh", "Orbit", "codex", "active", hoursAgo(3)),
    row("older", "Garden", "codex", "done", hoursAgo(10)),
  ];
  const card = sessionHistoryCard(
    history,
    async () => true,
    () => now,
    timers,
  );
  const groups = () =>
    card
      .find("DIV")
      .filter(
        (el) =>
          el.getAttribute("role") === "group" &&
          !el.classList.contains("hub-segmented"),
      )
      .map((el) => el.getAttribute("aria-label"));
  assert.deepEqual(groups(), ["Orbit", "Garden"]);
  assert.match(card.textContent, /Session in progress · Codex/);
  const first = pending.at(-1);
  assert.equal(
    first.ms,
    14 * 3_600_000 + 1,
    "armed for the earliest visible expiry",
  );
  now += first.ms; // the Garden session is now just past 24 h
  first.fn();
  assert.deepEqual(groups(), ["Orbit"]);
  assert.match(
    card.textContent,
    /Hidden sessions \(older than 24 h or without a time\): 1/,
  );
  const second = pending.at(-1);
  assert.notEqual(second, first);
  assert.equal(second.ms, 7 * 3_600_000);
  // A redraw (a filter change) cancels the pending timer, and All time needs none.
  card
    .find("BUTTON")
    .find((b) => b.textContent === "All time")
    .fire("click");
  assert.equal(second.cleared, true);
  assert.deepEqual(groups(), ["Orbit", "Garden"]);
  assert.equal(pending.at(-1), second);
});

test("registered cleanup cancels the pending expiry timer and detaches the search listener", () => {
  setLanguage("en");
  let now = NOW;
  const pending = [];
  const timers = {
    set: (fn, ms) => {
      const timer = { fn, ms, cleared: false };
      pending.push(timer);
      return timer;
    },
    clear: (timer) => {
      timer.cleared = true;
    },
  };
  const cleanups = [];
  const history = [
    row("fresh", "Orbit", "codex", "active", hoursAgo(3)),
    row("older", "Garden", "codex", "done", hoursAgo(10)),
  ];
  const card = sessionHistoryCard(
    history,
    async () => true,
    () => now,
    timers,
    (fn) => cleanups.push(fn),
  );
  assert.equal(cleanups.length, 1);
  const first = pending.at(-1);
  assert.equal(first.cleared, false);

  cleanups[0]();
  assert.equal(first.cleared, true, "cleanup cancels active expiry timer");

  // Even if a stale timer callback fires after cleanup, it must not redraw or schedule another timer.
  now += first.ms;
  first.fn();
  assert.equal(pending.length, 1);
  assert.match(card.textContent, /Garden/);

  // Typing in search after cleanup must not trigger a redraw or schedule a new timer.
  const [search] = card.find("INPUT");
  search.value = "orbit";
  search.fire("input");
  assert.equal(pending.length, 1);
  assert.match(card.textContent, /Garden/);
});

test("toggling Week, Month, and All updates stats without resetting sessionHistoryCard state and cleans up timers on leave", async () => {
  setLanguage("en");
  const prevTauri = window.__TAURI_INTERNALS__;
  const prevSetTimeout = globalThis.setTimeout;
  const prevClearTimeout = globalThis.clearTimeout;
  const scheduled = [];
  let nextTimerId = 1;
  globalThis.setTimeout = (fn, ms) => {
    const entry = { id: nextTimerId++, fn, ms, cleared: false };
    scheduled.push(entry);
    return entry.id;
  };
  globalThis.clearTimeout = (id) => {
    const entry = scheduled.find((item) => item.id === id);
    if (entry) entry.cleared = true;
  };

  const recentAt = new Date(Date.now() - 3_600_000).toISOString();
  const ancientAt = new Date(Date.now() - 72 * 3_600_000).toISOString();
  window.__TAURI_INTERNALS__ = {
    invoke: async (cmd) => {
      if (cmd === "flow_stats") {
        return {
          week: {
            words: 111,
            seconds: 60,
            dictations: 3,
            wordsPerMinute: 70,
            minutesSaved: 2,
          },
          month: {
            words: 222,
            seconds: 120,
            dictations: 6,
            wordsPerMinute: 80,
            minutesSaved: 4,
          },
          all: {
            words: 333,
            seconds: 180,
            dictations: 9,
            wordsPerMinute: 90,
            minutesSaved: 6,
          },
          daily: [
            ["2026-11-22", 10],
            ["2026-11-23", 20],
            ["2026-11-24", 30],
            ["2026-11-25", 40],
            ["2026-11-26", 50],
            ["2026-11-27", 60],
            ["2026-11-28", 70],
            ["2026-11-29", 80],
          ],
          apps: { Code: 250, Browser: 83 },
        };
      }
      if (cmd === "agent_usage_read") {
        return {
          sourceAvailable: true,
          partial: false,
          daily: [{ date: "2026-11-29", tokens: 1500 }],
          projects: [{ project: "Orbit", tokens: 1500 }],
          sessions: [
            {
              sessionId: "orbit-recent",
              date: "2026-11-29",
              project: "Orbit",
              tokens: 1500,
            },
          ],
          history: [
            {
              sessionId: "orbit-recent",
              agent: "codex",
              project: "Orbit",
              state: "done",
              lastActiveAt: recentAt,
            },
            {
              sessionId: "orbit-ancient",
              agent: "codex",
              project: "Orbit",
              state: "done",
              lastActiveAt: ancientAt,
            },
          ],
        };
      }
      if (cmd === "agent_open_codex_session") {
        return false;
      }
      return null;
    },
  };

  try {
    const cleanups = [];
    const ctx = {
      status: { prefs: {} },
      navigate: () => {},
      refresh: async () => ({ prefs: {} }),
      setPrefs: async () => {},
      hero: (_page, title, _subtitle, actions = []) => {
        const hero = document.createElement("header");
        const h1 = document.createElement("h1");
        h1.textContent = title;
        hero.append(h1, ...actions);
        return hero;
      },
      addCleanup: (fn) => cleanups.push(fn),
    };
    const page = document.createElement("div");
    await insightsPage(page, ctx);

    // Verify distinct H3 headings and no static inline styles.
    const h3s = page.find("H3").map((el) => el.textContent);
    assert.deepEqual(h3s, [
      "By day",
      "By project",
      "Recent sessions",
      "History",
    ]);
    const styled = [...page.walk()].filter((el) => el.getAttribute("style"));
    assert.ok(
      styled.every(
        (el) =>
          el.tagName === "I" &&
          /^width:[\d.]+%$/.test(el.getAttribute("style")),
      ),
      "only dynamic app-bar track fills may use inline style attributes",
    );

    // An expiry timer was scheduled for the recent 24 h session.
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].cleared, false);

    // Mutate search, agent filter, state filter, time window, and trigger error status banner.
    const [search] = page.find("INPUT");
    const [agentSelect, stateSelect] = page.find("SELECT");
    search.value = "orbit";
    search.fire("input");
    agentSelect.value = "codex";
    agentSelect.fire("change");
    stateSelect.value = "done";
    stateSelect.fire("change");
    const openBtn = page
      .find("BUTTON")
      .find((b) => b.textContent === "Open Orbit");
    assert.ok(openBtn);
    openBtn.fire("click");
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(page.textContent, /Could not open session\./);

    // Toggle period Week -> All -> Month; stats update while sessionHistoryCard state stays intact.
    const weekBtn = page.find("BUTTON").find((b) => b.textContent === "Week");
    const allBtn = page.find("BUTTON").find((b) => b.textContent === "All");
    const monthBtn = page.find("BUTTON").find((b) => b.textContent === "Month");
    assert.match(page.find(".hub-stat-row")[0].textContent, /222/);

    weekBtn.fire("click");
    assert.match(page.find(".hub-stat-row")[0].textContent, /111/);
    assert.equal(page.find("INPUT")[0], search);
    assert.equal(search.value, "orbit");
    assert.equal(agentSelect.value, "codex");
    assert.equal(stateSelect.value, "done");
    assert.match(page.textContent, /Could not open session\./);

    allBtn.fire("click");
    assert.match(page.find(".hub-stat-row")[0].textContent, /333/);
    assert.equal(page.find("INPUT")[0], search);
    assert.equal(search.value, "orbit");
    assert.match(page.textContent, /Could not open session\./);

    monthBtn.fire("click");
    assert.match(page.find(".hub-stat-row")[0].textContent, /222/);
    assert.equal(page.find("INPUT")[0], search);

    // Calling the registered ctx.addCleanup callback cancels the active expiry timer.
    assert.equal(cleanups.length, 1);
    const activeTimer = scheduled.filter((entry) => entry.ms > 1000).at(-1);
    assert.ok(activeTimer);
    assert.equal(activeTimer.cleared, false);
    cleanups[0]();
    assert.equal(activeTimer.cleared, true);

    // Also verify ctx.onLeave fallback when ctx.addCleanup is absent.
    const fallbackCtx = {
      ...ctx,
      addCleanup: undefined,
      onLeave: undefined,
    };
    const fallbackPage = document.createElement("div");
    await insightsPage(fallbackPage, fallbackCtx);
    assert.equal(typeof fallbackCtx.onLeave, "function");
    const fallbackTimer = scheduled.filter((entry) => entry.ms > 1000).at(-1);
    assert.ok(fallbackTimer);
    assert.equal(fallbackTimer.cleared, false);
    fallbackCtx.onLeave();
    assert.equal(fallbackTimer.cleared, true);
  } finally {
    window.__TAURI_INTERNALS__ = prevTauri;
    globalThis.setTimeout = prevSetTimeout;
    globalThis.clearTimeout = prevClearTimeout;
  }
});

test("session open failures render an assertive alert above results and re-announce on repeated failures", async () => {
  setLanguage("en");
  const card = sessionHistoryCard(
    HISTORY,
    async (id) => {
      if (id === "garden-codex") return false;
      if (id === "loose-codex") throw new Error("boom");
      return true;
    },
    () => NOW,
    inertTimers,
  );
  const children = card.children;
  const alertEl = children.find((el) => el.getAttribute("role") === "alert");
  const resultsEl = children.find((el) =>
    el.classList.contains("hub-session-history-results"),
  );
  assert.ok(alertEl, "expected assertive alert slot");
  assert.ok(resultsEl, "expected results container");
  assert.equal(
    children.indexOf(alertEl) + 1,
    children.indexOf(resultsEl),
    "alert slot sits directly above results",
  );
  assert.equal(alertEl.getAttribute("aria-live"), "off");
  assert.equal(alertEl.hidden, true);
  assert.equal(alertEl.textContent, "");

  const openButtons = card
    .find("BUTTON")
    .filter((b) => b.textContent.startsWith("Open "));
  const gardenBtn = openButtons.find(
    (b) => b.getAttribute("data-focus-key") === "session-open-garden-codex",
  );
  const looseBtn = openButtons.find(
    (b) => b.getAttribute("data-focus-key") === "session-open-loose-codex",
  );
  assert.ok(gardenBtn);
  assert.ok(looseBtn);

  gardenBtn.fire("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(alertEl.hidden, false);
  assert.equal(alertEl.textContent, "Could not open session.");

  const assertiveRegion = document.body.querySelector(
    '[data-live-region="assertive"]',
  );
  assert.ok(assertiveRegion, "expected persistent assertive live region");
  await new Promise((resolve) => setTimeout(resolve, 65));
  assert.equal(assertiveRegion.textContent, "Could not open session.");

  // A second failure on a different session re-clears and re-announces (force: true).
  looseBtn.fire("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(alertEl.hidden, false);
  assert.equal(alertEl.textContent, "Could not open session.");
  assert.equal(
    assertiveRegion.textContent,
    "",
    "assertive region cleared before re-announcing repeated failure",
  );
  await new Promise((resolve) => setTimeout(resolve, 65));
  assert.equal(assertiveRegion.textContent, "Could not open session.");
});

test("stale open errors clear on filter changes, Clear filters, new open attempts, and ignore late rejections after redraw or cleanup", async () => {
  setLanguage("en");
  const pendingOpens = [];
  const cleanups = [];
  const card = sessionHistoryCard(
    HISTORY,
    (id) =>
      new Promise((resolve, reject) => {
        pendingOpens.push({ id, resolve, reject });
      }),
    () => NOW,
    inertTimers,
    (fn) => cleanups.push(fn),
  );
  const [search] = card.find("INPUT");
  const alertEl = card.children.find(
    (el) => el.getAttribute("role") === "alert",
  );
  const openBtn = (id) =>
    card
      .find("BUTTON")
      .find((b) => b.getAttribute("data-focus-key") === `session-open-${id}`);

  // Trigger an open failure.
  openBtn("garden-codex").fire("click");
  pendingOpens.shift().resolve(false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(alertEl.hidden, false);
  assert.equal(alertEl.textContent, "Could not open session.");

  // Typing in search clears the stale error.
  search.value = "orbit";
  search.fire("input");
  assert.equal(alertEl.hidden, true);
  assert.equal(alertEl.textContent, "");

  // Trigger another failure, then Clear filters clears it.
  openBtn("orbit-codex").fire("click");
  pendingOpens.shift().reject(new Error("failed"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(alertEl.hidden, false);

  card
    .find("BUTTON")
    .find((b) => b.textContent === "Clear filters")
    .fire("click");
  assert.equal(alertEl.hidden, true);
  assert.equal(alertEl.textContent, "");

  // Trigger another failure, then starting a new open clears immediately and success keeps it cleared.
  openBtn("garden-codex").fire("click");
  pendingOpens.shift().resolve(false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(alertEl.hidden, false);

  openBtn("orbit-codex").fire("click");
  assert.equal(alertEl.hidden, true);
  assert.equal(alertEl.textContent, "");
  pendingOpens.shift().resolve(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(alertEl.hidden, true);
  assert.equal(alertEl.textContent, "");

  // A late rejection after a filter redraw must not show a stale error.
  openBtn("orbit-codex").fire("click");
  const staleRedrawOpen = pendingOpens.shift();
  const [agentSelect] = card.find("SELECT");
  agentSelect.value = "codex";
  agentSelect.fire("change");
  staleRedrawOpen.reject(new Error("late failure"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(alertEl.hidden, true);
  assert.equal(alertEl.textContent, "");

  // A late rejection after cleanup disposal must not show a stale error.
  openBtn("orbit-codex").fire("click");
  const staleDisposedOpen = pendingOpens.shift();
  cleanups[0]();
  staleDisposedOpen.reject(new Error("after cleanup"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(alertEl.hidden, true);
  assert.equal(alertEl.textContent, "");
});

test("24 h expiry redraws preserve focus on surviving Open button and fall back to search when the last session expires", () => {
  setLanguage("en");
  let now = NOW;
  const pending = [];
  const timers = {
    set: (fn, ms) => {
      const timer = { fn, ms, cleared: false };
      pending.push(timer);
      return timer;
    },
    clear: (timer) => {
      timer.cleared = true;
    },
  };
  const history = [
    row("fresh", "Orbit", "codex", "active", hoursAgo(3)),
    row("older", "Garden", "codex", "done", hoursAgo(10)),
  ];
  const card = sessionHistoryCard(
    history,
    async () => true,
    () => now,
    timers,
  );
  const [search] = card.find("INPUT");
  const openBtn = (id) =>
    card
      .find("BUTTON")
      .find((b) => b.getAttribute("data-focus-key") === `session-open-${id}`);

  // Focus the surviving session's Open button before the older session expires.
  const freshBefore = openBtn("fresh");
  assert.ok(freshBefore);
  freshBefore.focus();
  assert.equal(document.activeElement, freshBefore);

  const firstExpiry = pending.at(-1);
  now += firstExpiry.ms;
  firstExpiry.fn();

  const freshAfter = openBtn("fresh");
  assert.ok(freshAfter);
  assert.notEqual(freshAfter, freshBefore, "DOM was redrawn");
  assert.equal(
    document.activeElement,
    freshAfter,
    "focus stays on the surviving session's Open button via data-focus-key",
  );

  // When the last remaining session expires, focus falls back to the search input.
  const secondExpiry = pending.at(-1);
  now += secondExpiry.ms;
  secondExpiry.fn();
  assert.equal(
    document.activeElement,
    search,
    "focus falls back to search when no session buttons remain",
  );
});

test("Open buttons keep visible project text while providing unique per-session aria-label and data-focus-key", () => {
  const { card } = draw();
  const orbitButtons = card
    .find("BUTTON")
    .filter((b) => b.textContent === "Open Orbit");
  assert.equal(orbitButtons.length, 2);

  const keys = orbitButtons.map((b) => b.getAttribute("data-focus-key"));
  const labels = orbitButtons.map((b) => b.getAttribute("aria-label"));
  assert.deepEqual(keys, [
    "session-open-orbit-codex",
    "session-open-orbit-claude",
  ]);
  assert.notEqual(
    labels[0],
    labels[1],
    "each Orbit session button has a distinct aria-label",
  );
  assert.match(labels[0], /^Open Orbit · .+ · Session completed · Codex$/);
  assert.match(labels[1], /^Open Orbit · .+ · Ended with an error · claude$/);
});
