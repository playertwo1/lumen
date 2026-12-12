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
const { sessionHistoryCard } = await import("../src/hub/pages/insights.ts");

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
