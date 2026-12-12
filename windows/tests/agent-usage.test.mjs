import test from "node:test";
import assert from "node:assert/strict";
import {
  searchAgentHistory,
  syntheticAgentUsage,
} from "../src/core/agent-usage.ts";

test("synthetic agent usage is invented, grouped, and never turns unknown cost into zero", () => {
  const usage = syntheticAgentUsage();
  assert.deepEqual(
    usage.daily.map((item) => item.tokens),
    [80, 150],
  );
  assert.deepEqual(
    usage.projects.map((item) => item.tokens),
    [150, 80],
  );
  assert.equal(
    usage.sessions.reduce((total, item) => total + item.tokens, 0),
    230,
  );
  assert.equal(usage.costUsd, null);
  assert.ok(usage.sessions.every((session) => session.costUsd === null));
  assert.deepEqual(
    usage.projects.map((item) => item.project),
    ["Jardim", "Oficina"],
  );
  assert.deepEqual(
    usage.history.map((item) => item.sessionId),
    ["synthetic-session-garden", "synthetic-session-workshop"],
  );
  assert.equal(JSON.stringify(usage).includes("prompt"), false);
  assert.equal(JSON.stringify(usage).includes("C:\\Users"), false);
});

test("session history search matches only project, Codex and UTC date metadata", () => {
  const history = syntheticAgentUsage().history;
  assert.deepEqual(
    searchAgentHistory(history, "Jardim").map((item) => item.project),
    ["Jardim"],
  );
  assert.deepEqual(
    searchAgentHistory(history, "2026-11-12").map((item) => item.project),
    ["Oficina"],
  );
  assert.equal(searchAgentHistory(history, "Codex").length, 2);
  assert.deepEqual(searchAgentHistory(history, "private synthetic prompt"), []);
  assert.equal(searchAgentHistory(history, "  ").length, 2);
});

// ── Grouping and filters over the local history ──────────────────────────────

const {
  DEFAULT_HISTORY_FILTER,
  HISTORY_WINDOW_MS,
  filterAgentHistory,
  groupAgentHistoryByProject,
  nextHistoryExpiry,
} = await import("../src/core/agent-usage.ts");

const NOW = Date.parse("2026-11-29T12:00:00Z");
const hoursAgo = (hours) => new Date(NOW - hours * 3_600_000).toISOString();
const row = (sessionId, project, agent, state, lastActiveAt) => ({
  sessionId,
  date: (lastActiveAt ?? "2026-11-01T00:00:00Z").slice(0, 10),
  project,
  agent,
  state,
  lastActiveAt,
});

/** Invented rows: two projects, two agents, one session without a project. */
const FIXTURE = [
  row("orbit-old", "Orbit", "codex", "done", hoursAgo(5)),
  row("orbit-new", "Orbit", "codex", "interrupted", hoursAgo(1)),
  row("orbit-claude", "Orbit", "claude", "done", hoursAgo(2)),
  row("garden-codex", "Garden", "codex", "error", hoursAgo(3)),
  row("garden-claude", "Garden", "claude", "unknown", hoursAgo(0.5)),
  row("loose", null, "codex", "unknown", hoursAgo(4)),
];
const ids = (result) => result.sessions.map((session) => session.sessionId);

test("history groups by project, newest group and session first, sessions without a project together", () => {
  const groups = groupAgentHistoryByProject(FIXTURE);
  assert.deepEqual(
    groups.map((group) => group.project),
    ["Garden", "Orbit", null],
  );
  assert.deepEqual(
    groups.map((group) => group.sessions.map((s) => s.sessionId)),
    [
      ["garden-claude", "garden-codex"],
      ["orbit-new", "orbit-claude", "orbit-old"],
      ["loose"],
    ],
  );
});

test("agent, state and search filters combine, and reset restores the whole window", () => {
  const filter = (patch) => ({ ...DEFAULT_HISTORY_FILTER, ...patch });
  assert.equal(filterAgentHistory(FIXTURE, filter({}), NOW).sessions.length, 6);
  assert.deepEqual(
    ids(filterAgentHistory(FIXTURE, filter({ agent: "codex" }), NOW)).sort(),
    ["garden-codex", "loose", "orbit-new", "orbit-old"],
  );
  assert.deepEqual(
    ids(
      filterAgentHistory(
        FIXTURE,
        filter({ agent: "codex", state: "done" }),
        NOW,
      ),
    ),
    ["orbit-old"],
  );
  assert.deepEqual(
    ids(
      filterAgentHistory(
        FIXTURE,
        filter({ agent: "codex", state: "done", query: "orbit" }),
        NOW,
      ),
    ),
    ["orbit-old"],
  );
  assert.deepEqual(
    ids(
      filterAgentHistory(
        FIXTURE,
        filter({ agent: "claude", query: "garden" }),
        NOW,
      ),
    ),
    ["garden-claude"],
  );
  assert.deepEqual(
    ids(
      filterAgentHistory(
        FIXTURE,
        filter({ agent: "codex", state: "done", query: "garden" }),
        NOW,
      ),
    ),
    [],
  );
  assert.deepEqual(
    ids(filterAgentHistory(FIXTURE, filter({ state: "unknown" }), NOW)).sort(),
    ["garden-claude", "loose"],
  );
  assert.equal(
    filterAgentHistory(FIXTURE, { ...DEFAULT_HISTORY_FILTER }, NOW).sessions
      .length,
    FIXTURE.length,
  );
});

test("sessions leave the 24 h window exactly after 24 h and a missing time is never recent", () => {
  const edge = [
    row(
      "inside",
      "Orbit",
      "codex",
      "done",
      new Date(NOW - HISTORY_WINDOW_MS).toISOString(),
    ),
    row(
      "outside",
      "Orbit",
      "codex",
      "done",
      new Date(NOW - HISTORY_WINDOW_MS - 1000).toISOString(),
    ),
    row("no-time", "Orbit", "codex", "done", null),
    row("bad-time", "Orbit", "codex", "done", "not a date"),
  ];
  const day = filterAgentHistory(edge, DEFAULT_HISTORY_FILTER, NOW);
  assert.deepEqual(ids(day), ["inside"]);
  assert.equal(day.hidden, 3);
  const all = filterAgentHistory(
    edge,
    { ...DEFAULT_HISTORY_FILTER, window: "all" },
    NOW,
  );
  assert.equal(all.sessions.length, 4);
  assert.equal(all.hidden, 0);
  assert.deepEqual(
    groupAgentHistoryByProject(all.sessions)[0]
      .sessions.map((s) => s.sessionId)
      .slice(-2),
    ["no-time", "bad-time"],
  );
});

test("a provider without history yields no rows instead of an invented zero or conclusion", () => {
  const result = filterAgentHistory(
    FIXTURE.filter((s) => s.agent === "codex"),
    { ...DEFAULT_HISTORY_FILTER, agent: "antigravity" },
    NOW,
  );
  assert.deepEqual(result, { sessions: [], hidden: 0 });
  assert.deepEqual(filterAgentHistory([], DEFAULT_HISTORY_FILTER, NOW), {
    sessions: [],
    hidden: 0,
  });
});

test("the synthetic history carries the new fields with invented, relative times only", () => {
  const usage = syntheticAgentUsage(NOW);
  assert.deepEqual(
    usage.history.map((item) => [item.agent, item.state]),
    [
      ["codex", "done"],
      ["codex", "unknown"],
    ],
  );
  const day = filterAgentHistory(usage.history, DEFAULT_HISTORY_FILTER, NOW);
  assert.deepEqual(ids(day), ["synthetic-session-garden"]);
  assert.equal(day.hidden, 1);
});

test("the next expiry is the earliest visible session's 24 h mark, ignoring unreadable times", () => {
  const rows = [
    row("a", "Orbit", "codex", "done", hoursAgo(1)),
    row("b", "Orbit", "codex", "done", hoursAgo(20)),
    row("c", null, "codex", "unknown", null),
  ];
  assert.equal(nextHistoryExpiry(rows, NOW), 4 * 3_600_000 + 1);
  assert.equal(nextHistoryExpiry([rows[2]], NOW), null);
  assert.equal(nextHistoryExpiry([], NOW), null);
  // An already-expired row would redraw at once instead of waiting.
  assert.equal(
    nextHistoryExpiry(
      [row("old", "Orbit", "codex", "done", hoursAgo(30))],
      NOW,
    ),
    1,
  );
});

test("active is a distinct state and the filter keeps it apart from done", () => {
  const rows = [
    row("open", "Orbit", "codex", "active", hoursAgo(1)),
    row("closed", "Orbit", "codex", "done", hoursAgo(1)),
  ];
  assert.deepEqual(
    ids(
      filterAgentHistory(
        rows,
        { ...DEFAULT_HISTORY_FILTER, state: "active" },
        NOW,
      ),
    ),
    ["open"],
  );
  assert.deepEqual(
    ids(
      filterAgentHistory(
        rows,
        { ...DEFAULT_HISTORY_FILTER, state: "done" },
        NOW,
      ),
    ),
    ["closed"],
  );
});
