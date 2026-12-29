// GitHub pulse, alerts and contribution grid (src/core/github.ts and the alert
// handling in src/island/integrations.ts). The Rust half — parsing and alert
// detection — is tested in src-tauri/src/github.rs, like GitHubPulseTests.swift.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { calls, emit, sent } from "./tauri.mjs";
import {
  GRID_WEEKS,
  activityHeader,
  actionsUrl,
  ciWord,
  contributionColor,
  contributionsLabel,
  dayLabel,
  formatCount,
  gitHubAlert,
  lastDays,
  lastWeeks,
  mainCISummary,
  myPRsValue,
  nearestInColumn,
  profileUrl,
  readActivity,
  readPulse,
  readStats,
  safeGitHubUrl,
  shortRepo,
  stepContributionGrid,
  totalLabel,
  weekColumn,
  worstCI,
} from "../src/core/github.ts";
import { registerIntegrationHandlers } from "../src/island/integrations.ts";
import { DEFAULT_SETTINGS, State } from "../src/core/state.ts";

const GITHUB = "integration_github";

// ── Fixtures (GitHubActivityTests.swift) ──────────────────────────────────────

const day = (date, count, level, weekday) => ({ date, count, level, weekday });
const activity = {
  total: 42,
  fetchedAt: 0,
  weeks: [
    [
      day("2026-01-05", 0, 0, 0),
      day("2026-01-06", 1, 1, 1),
      day("2026-01-07", 4, 2, 2),
      day("2026-01-08", 8, 3, 3),
      day("2026-01-09", 12, 4, 4),
      day("2026-01-10", 2, 1, 5),
      day("2026-01-11", 0, 0, 6),
    ],
    [day("2026-01-12", 5, 2, 0), day("2026-01-13", 10, 3, 1)],
  ],
};

const pr = (id, ci) => ({
  id,
  title: "T",
  url: `https://github.com/${id.replace("#", "/pull/")}`,
  repo: id.split("#")[0],
  number: Number(id.split("#")[1]),
  isDraft: false,
  ci,
  review: "unknown",
  headSha: null,
});
const repo = (name, ci) => ({
  repo: name,
  url: `https://github.com/${name}`,
  branch: "main",
  ci,
  headSha: null,
});

// ── Contribution grid ─────────────────────────────────────────────────────────

test("lastWeeks returns the newest weeks, oldest first, clamped", () => {
  assert.equal(lastWeeks(activity, 2).length, 2);
  assert.equal(lastWeeks(activity, 1).length, 1);
  assert.equal(
    lastWeeks(activity, 1)[0].length,
    2,
    "the current week is incomplete",
  );
  assert.equal(lastWeeks(activity, 1)[0][0].date, "2026-01-12");
  assert.equal(lastWeeks(activity, 99).length, 2);
  assert.deepEqual(lastWeeks(activity, 0), []);
});

test("lastDays returns the newest days across weeks, oldest first, clamped", () => {
  assert.deepEqual(
    lastDays(activity, 3).map((d) => d.date),
    ["2026-01-11", "2026-01-12", "2026-01-13"],
  );
  assert.equal(lastDays(activity, 9).length, 9);
  assert.equal(lastDays(activity, 99).length, 9);
  assert.deepEqual(lastDays(activity, 0), []);
});

test("the grid shows 23 weeks, Sunday on top, gaps where a day is missing", () => {
  assert.equal(GRID_WEEKS, 23);
  const column = weekColumn(activity.weeks[1]);
  assert.equal(column.length, 7);
  assert.equal(column[0].date, "2026-01-12");
  assert.equal(column[1].date, "2026-01-13");
  assert.deepEqual(column.slice(2), [null, null, null, null, null]);
  assert.deepEqual(
    weekColumn([day("2026-01-14", 1, 1, 3)]).map((d) => d?.weekday ?? null),
    [null, null, null, 3, null, null, null],
  );
});

test("nearestInColumn finds exact hits, clamps to nearest populated row, and handles empty or out-of-range columns", () => {
  const mkSlot = (col, row, date) => ({
    col,
    row,
    day: day(date, 1, 1, row),
  });
  const col0 = [
    null,
    mkSlot(0, 1, "2026-01-06"),
    null,
    null,
    null,
    mkSlot(0, 5, "2026-01-10"),
    null,
  ];
  const col1 = [null, null, null, null, null, null, null];
  const columns = [col0, col1];

  // Exact match
  assert.equal(nearestInColumn(columns, 0, 1), col0[1]);
  assert.equal(nearestInColumn(columns, 0, 5), col0[5]);

  // Nearest clamping
  assert.equal(nearestInColumn(columns, 0, 0), col0[1]);
  assert.equal(nearestInColumn(columns, 0, 2), col0[1]);
  assert.equal(nearestInColumn(columns, 0, 4), col0[5]);
  assert.equal(nearestInColumn(columns, 0, 6), col0[5]);

  // Equidistant tie (row 3 is distance 2 from both row 1 and row 5): prefers earlier row
  assert.equal(nearestInColumn(columns, 0, 3), col0[1]);

  // Empty column and out-of-bounds indices
  assert.equal(nearestInColumn(columns, 1, 3), null);
  assert.equal(nearestInColumn(columns, -1, 0), null);
  assert.equal(nearestInColumn(columns, 2, 0), null);
});

test("stepContributionGrid handles 6-key navigation, sparse weeks, clamping, bounds, empty grids, and unknown keys", () => {
  const buildGrid = (weeks) => {
    const columns = [];
    const flatDays = [];
    for (let col = 0; col < weeks.length; col++) {
      const days = weekColumn(weeks[col]);
      const slots = [];
      for (let row = 0; row < days.length; row++) {
        const d = days[row];
        if (!d) {
          slots.push(null);
          continue;
        }
        const slot = { col, row, day: d };
        slots.push(slot);
        flatDays.push(slot);
      }
      columns.push(slots);
    }
    return { columns, flatDays };
  };

  // Sparse grid: week 0 has rows 1 & 5; week 1 is completely empty; week 2 has row 4 only
  const grid = buildGrid([
    [day("2026-01-06", 1, 1, 1), day("2026-01-10", 2, 1, 5)],
    [],
    [day("2026-01-23", 5, 2, 4)],
  ]);
  const [d0, d1, d2] = grid.flatDays;

  // ArrowRight skips empty column 1 and clamps to row 4 in column 2
  assert.equal(stepContributionGrid(grid, d0, "ArrowRight"), d2);
  // ArrowRight at rightmost populated column stays on current
  assert.equal(stepContributionGrid(grid, d2, "ArrowRight"), d2);

  // ArrowLeft skips empty column 1 and clamps row 4 to nearest row 5 (distance 1 vs 3)
  assert.equal(stepContributionGrid(grid, d2, "ArrowLeft"), d1);
  // ArrowLeft at leftmost populated column stays on current
  assert.equal(stepContributionGrid(grid, d0, "ArrowLeft"), d0);

  // ArrowDown / ArrowUp step through flatDays and clamp at bounds
  assert.equal(stepContributionGrid(grid, d0, "ArrowDown"), d1);
  assert.equal(stepContributionGrid(grid, d1, "ArrowDown"), d2);
  assert.equal(stepContributionGrid(grid, d2, "ArrowDown"), d2);
  assert.equal(stepContributionGrid(grid, d2, "ArrowUp"), d1);
  assert.equal(stepContributionGrid(grid, d1, "ArrowUp"), d0);
  assert.equal(stepContributionGrid(grid, d0, "ArrowUp"), d0);

  // Home / End jump to first and last populated slots
  assert.equal(stepContributionGrid(grid, d1, "Home"), d0);
  assert.equal(stepContributionGrid(grid, d0, "End"), d2);

  // Non-navigation keys return null so callers keep their own handling
  for (const key of ["Enter", " ", "Escape", "Tab", "a"]) {
    assert.equal(stepContributionGrid(grid, d1, key), null);
  }

  // Empty grid returns null safely without throwing
  const emptyGrid = { columns: [], flatDays: [] };
  for (const key of [
    "ArrowRight",
    "ArrowLeft",
    "ArrowDown",
    "ArrowUp",
    "Home",
    "End",
    "Enter",
  ]) {
    assert.equal(stepContributionGrid(emptyGrid, d0, key), null);
  }
});

test("contribution levels map to GitHub's greens", () => {
  assert.equal(contributionColor(0), "rgba(255,255,255,0.06)");
  assert.equal(contributionColor(1), "#0E4429");
  assert.equal(contributionColor(4), "#39D353");
  assert.equal(contributionColor(9), "rgba(255,255,255,0.06)");
});

test("a picked day shows its date and count, otherwise the year", () => {
  assert.equal(dayLabel("2026-01-05"), "Jan 5");
  assert.equal(dayLabel("2026-12-31"), "Dec 31");
  assert.equal(dayLabel("garbage"), "garbage");
  assert.equal(dayLabel("2026-13-01"), "2026-13-01");
  assert.equal(contributionsLabel(0), "No contributions");
  assert.equal(contributionsLabel(1), "1 contribution");
  assert.equal(contributionsLabel(12), "12 contributions");
  assert.equal(totalLabel(1234), "1,234");
  const stats = { totalRepos: 8, totalStars: 3 };
  assert.equal(
    activityHeader(activity, stats, activity.weeks[0][4]),
    "Jan 9 · 12 contributions",
  );
  assert.equal(activityHeader(activity, stats, null), "42 past year · 8 repos");
  assert.equal(activityHeader(activity, null, null), "42 past year");
  assert.equal(activityHeader(null, stats, null), "");
});

test("totalLabel segue o idioma da interface: ponto em pt-BR, vírgula em inglês", async (t) => {
  const { setLanguage, language } = await import("../src/i18n/i18n.ts");
  const anterior = language();
  t.after(() => setLanguage(anterior));
  setLanguage("pt-BR");
  assert.equal(totalLabel(5414), "5.414");
  setLanguage("en");
  assert.equal(totalLabel(1234), "1,234");
});

// ── Card summaries ────────────────────────────────────────────────────────────

test("the worst CI wins: failure, then pending, then success", () => {
  assert.equal(worstCI([]), "unknown");
  assert.equal(worstCI(["success", "unknown"]), "success");
  assert.equal(worstCI(["success", "pending"]), "pending");
  assert.equal(worstCI(["pending", "failure", "success"]), "failure");
});

test("My PRs counts, then says how many fail or that some still run", () => {
  assert.equal(myPRsValue([]), "0");
  assert.equal(
    myPRsValue([pr("a/b#1", "success"), pr("a/b#2", "unknown")]),
    "2",
  );
  assert.equal(
    myPRsValue([pr("a/b#1", "success"), pr("a/b#2", "pending")]),
    "2 · running",
  );
  assert.equal(
    myPRsValue([pr("a/b#1", "failure"), pr("a/b#2", "pending")]),
    "2 · 1 failing",
  );
});

test("default branch CI sums up the recent repos", () => {
  assert.deepEqual(mainCISummary([]), {
    failing: false,
    color: "#9CA1AA",
    value: "no repos",
  });
  assert.deepEqual(mainCISummary([repo("a/b", "unknown")]), {
    failing: false,
    color: "#9CA1AA",
    value: "unknown",
  });
  assert.deepEqual(mainCISummary([repo("a/b", "success")]), {
    failing: false,
    color: "#22C55E",
    value: "all green",
  });
  assert.deepEqual(
    mainCISummary([repo("a/b", "success"), repo("a/c", "pending")]),
    { failing: false, color: "#F5A524", value: "running" },
  );
  assert.deepEqual(
    mainCISummary([
      repo("a/b", "failure"),
      repo("a/c", "failure"),
      repo("a/d", "pending"),
    ]),
    { failing: true, color: "#F4505E", value: "2 failing" },
  );
  assert.equal(ciWord("success"), "passing");
  assert.equal(ciWord("unknown"), null);
});

test("small formatting helpers", () => {
  assert.equal(formatCount(999), "999");
  assert.equal(formatCount(1234), "1.2k");
  assert.equal(shortRepo("owner/repo"), "repo");
  assert.equal(shortRepo("repo"), "repo");
});

// ── Links ─────────────────────────────────────────────────────────────────────

test("only http(s) links to github.com open", () => {
  assert.equal(
    safeGitHubUrl("https://github.com/a/b/pull/1"),
    "https://github.com/a/b/pull/1",
  );
  assert.equal(safeGitHubUrl("http://github.com/a"), "http://github.com/a");
  assert.equal(safeGitHubUrl("javascript:alert(1)"), null);
  assert.equal(safeGitHubUrl("file:///etc/passwd"), null);
  assert.equal(safeGitHubUrl("https://github.com.evil.example/a"), null);
  assert.equal(safeGitHubUrl("https://evil.example/?github.com"), null);
  assert.equal(safeGitHubUrl("not a url"), null);
  assert.equal(
    actionsUrl("https://github.com/a/b"),
    "https://github.com/a/b/actions",
  );
  assert.equal(
    actionsUrl("https://github.com/a/b/"),
    "https://github.com/a/b/actions",
  );
  assert.equal(profileUrl("octo cat"), "https://github.com/octo%20cat");
});

// ── Reading what Rust sends ───────────────────────────────────────────────────

test("card data is read defensively", () => {
  assert.equal(readPulse({}), null);
  assert.equal(readPulse({ pulse: { myPRs: [] } }), null);
  const pulse = {
    login: "me",
    myPRs: [],
    toReview: [],
    mainCI: [],
    fetchedAt: 1,
  };
  assert.equal(readPulse({ pulse }), pulse);
  assert.equal(readActivity({ activity: { weeks: "x", total: 1 } }), null);
  assert.equal(readActivity({ activity }), activity);
  assert.equal(readStats({}), null);
  assert.deepEqual(readStats({ totalRepos: 3, totalStars: 10 }), {
    totalRepos: 3,
    totalStars: 10,
  });
});

// ── Alerts (AppState.handleGitHubEvents) ──────────────────────────────────────

test("the loudest event decides the badge and the sound", () => {
  assert.equal(gitHubAlert([]), null);
  assert.deepEqual(gitHubAlert([{ kind: "ciPassed", prId: "a" }]), {
    badge: "finished",
    sound: "finish",
  });
  assert.deepEqual(
    gitHubAlert([
      { kind: "ciPassed", prId: "a" },
      { kind: "reviewRequested", prId: "b" },
    ]),
    { badge: "finished", sound: "question" },
  );
  assert.deepEqual(
    gitHubAlert([
      { kind: "reviewRequested", prId: "b" },
      { kind: "mainFailed", repo: "r" },
      { kind: "ciPassed", prId: "a" },
    ]),
    { badge: "error", sound: "error" },
  );
  assert.deepEqual(gitHubAlert([{ kind: "ciFailed", prId: "a" }]), {
    badge: "error",
    sound: "error",
  });
});

const island = { reveal: () => {} };
registerIntegrationHandlers(island);

const github = () => State.tasks.find((t) => t.id === GITHUB);

beforeEach(() => {
  calls.length = 0;
  State.tasks = [];
  State.focusId = null;
  State.mode = "hidden";
  State.paused = false;
  // Claude Code is no longer a main-tool choice: declare it so its pill is there, focused.
  State.settings = {
    ...DEFAULT_SETTINGS,
    activeIntegrations: [
      "integration_claude",
      ...DEFAULT_SETTINGS.activeIntegrations,
    ],
  };
  State.loadIntegrationTasks();
  State.focusId = "integration_claude";
});

test("an alert badges the GitHub pill when another pill is on screen", async () => {
  emit("github-alerts", [{ kind: "mainFailed", repo: "a/b" }]);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(github().pillBadge, "error");
  assert.equal(
    github().state,
    "idle",
    "Mochi's state is left alone, as on macOS",
  );
});

test("no badge while the GitHub pill is the one on screen", () => {
  State.setFocus(GITHUB);
  emit("github-alerts", [{ kind: "reviewRequested", prId: "a/b#1" }]);
  assert.equal(github().pillBadge, null);
});

test("nothing happens while paused", () => {
  State.paused = true;
  emit("github-alerts", [{ kind: "ciFailed", prId: "a/b#1" }]);
  assert.equal(github().pillBadge ?? null, null);
});

test("showing the GitHub card asks Rust for a refresh, once per showing", () => {
  State.setFocus(GITHUB);
  assert.deepEqual(
    sent("github_refresh"),
    [],
    "not while the island is closed",
  );
  State.mode = "expanded";
  State.notify();
  State.notify();
  assert.deepEqual(sent("github_refresh"), [{ section: "pulse" }]);
  State.setFocus("integration_claude");
  State.setFocus(GITHUB);
  assert.deepEqual(sent("github_refresh"), [
    { section: "pulse" },
    { section: "pulse" },
  ]);
});

test("the shared pulse card renders GitLab branding, stars, activity and safe profile links", async () => {
  const { installFakeDom } = await import("./fakedom.mjs");
  installFakeDom();
  const { githubDetail, githubPulseCard } = await import(
    "../src/views/github.ts"
  );
  const pulse = {
    login: "me",
    fetchedAt: 1,
    myPRs: [],
    toReview: [],
    mainCI: [],
  };
  const options = {
    title: "GitLab",
    color: "#FC6D26",
    provider: "gitlab",
    refreshId: "integration_gitlab",
    profileUrl: "https://gitlab.example/me",
  };

  calls.length = 0;
  const card = githubPulseCard(
    pulse,
    { totalRepos: 2, totalStars: 7 },
    activity,
    () => {},
    options,
  );
  assert.match(card.textContent, /GitLab/);
  assert.match(card.textContent, /★ 7/);
  card.find(".gh-spark")[0].fire("click");
  assert.deepEqual(sent("refresh_integration"), [{ id: "integration_gitlab" }]);

  const detail = githubDetail(
    pulse,
    { totalRepos: 2, totalStars: 7 },
    activity,
    () => {},
    options,
  );
  assert.ok(detail.find(".gh-cell").length > 0);
  detail.find(".gh-head-right")[0].fire("click");
  assert.deepEqual(sent("open_gitlab_url"), [
    { url: "https://gitlab.example/me" },
  ]);
  card.find(".gh-stat")[0].fire("click"); // leave the shared view state on its default section
});

// ── The lists from the keyboard (GitHubDetailView: ⌘↓ ⌘↑ ⌘O) ──────────────────

test("Ctrl+↓ ↑ highlight a list row, Ctrl+O does what its click does", async () => {
  const { installFakeDom } = await import("./fakedom.mjs");
  installFakeDom();
  const { githubDetail, githubPulseCard, highlightRow, listRows, openRow } =
    await import("../src/views/github.ts");
  const pr = (n, url) => ({
    id: `me/app#${n}`,
    title: `PR ${n}`,
    url,
    repo: "me/app",
    number: n,
    isDraft: false,
    ci: "success",
    review: "none",
    headSha: null,
  });
  const pulse = {
    login: "me",
    fetchedAt: 1,
    toReview: [],
    mainCI: [],
    myPRs: [
      pr(1, "https://github.com/me/app/pull/1"),
      pr(2, "https://evil.example/2"),
      pr(3, "https://github.com/me/app/pull/3"),
    ],
  };
  // The summary card has no list to walk.
  assert.deepEqual(listRows(githubPulseCard(pulse, null, null, () => {})), []);

  const rows = listRows(githubDetail(pulse, null, null, () => {}));
  assert.equal(rows.length, 3);
  highlightRow(rows, 1, true);
  assert.deepEqual(
    rows.map((r) => r.classList.contains("selected")),
    [false, true, false],
  );
  highlightRow(rows, null, false);
  assert.ok(rows.every((r) => !r.classList.contains("selected")));

  calls.length = 0;
  openRow(rows[0]);
  assert.deepEqual(sent("open_url"), [
    { url: "https://github.com/me/app/pull/1" },
  ]);
  // The same check as a click: only github.com opens.
  openRow(rows[1]);
  openRow(undefined);
  assert.equal(sent("open_url").length, 1);
});

test("forge callbacks and selected sections survive rendering a different provider", async () => {
  const { installFakeDom } = await import("./fakedom.mjs");
  installFakeDom();
  const { githubDetail, githubPulseCard, listRows, openRow } = await import(
    "../src/views/github.ts"
  );
  const pulse = {
    login: "me",
    fetchedAt: 1,
    myPRs: [pr("me/app#1", "success")],
    toReview: [],
    mainCI: [],
  };
  const options = {
    title: "GitLab",
    color: "#FC6D26",
    provider: "gitlab",
    refreshId: "integration_gitlab",
  };
  const card = githubPulseCard(pulse, null, null, () => {}, options);
  githubPulseCard(pulse, null, null, () => {});
  calls.length = 0;
  card.find(".gh-stat")[0].fire("click");
  assert.deepEqual(sent("refresh_integration"), [{ id: "integration_gitlab" }]);
  assert.deepEqual(sent("github_refresh"), []);
  const rows = listRows(githubDetail(pulse, null, null, () => {}, options));
  const githubCard = githubPulseCard(
    pulse,
    { totalRepos: 1, totalStars: 0 },
    activity,
    () => {},
  );
  githubCard.find(".gh-spark")[0].fire("click");
  githubDetail(pulse, null, activity, () => {});
  openRow(rows[0]);
  assert.deepEqual(sent("open_gitlab_url"), [{ url: pulse.myPRs[0].url }]);
  assert.equal(
    listRows(githubDetail(pulse, null, null, () => {}, options)).length,
    1,
  );
  githubCard.find(".gh-stat")[0].fire("click");
});

test("Gitea callbacks and selected sections survive rendering a different provider", async () => {
  const { installFakeDom } = await import("./fakedom.mjs");
  installFakeDom();
  const { githubDetail, githubPulseCard, listRows, openRow } = await import(
    "../src/views/github.ts"
  );
  const pulse = {
    login: "me",
    fetchedAt: 1,
    myPRs: [pr("me/app#1", "success")],
    toReview: [],
    mainCI: [],
  };
  const options = {
    title: "Gitea",
    color: "#609926",
    provider: "gitea",
    refreshId: "integration_gitea",
  };
  const card = githubPulseCard(pulse, null, null, () => {}, options);
  githubPulseCard(pulse, null, null, () => {});
  calls.length = 0;
  card.find(".gh-stat")[0].fire("click");
  assert.deepEqual(sent("refresh_integration"), [{ id: "integration_gitea" }]);
  assert.deepEqual(sent("github_refresh"), []);
  const rows = listRows(githubDetail(pulse, null, null, () => {}, options));
  const githubCard = githubPulseCard(
    pulse,
    { totalRepos: 1, totalStars: 0 },
    activity,
    () => {},
  );
  githubCard.find(".gh-spark")[0].fire("click");
  githubDetail(pulse, null, activity, () => {});
  openRow(rows[0]);
  assert.deepEqual(sent("open_gitea_url"), [{ url: pulse.myPRs[0].url }]);
  assert.equal(
    listRows(githubDetail(pulse, null, null, () => {}, options)).length,
    1,
  );
  githubCard.find(".gh-stat")[0].fire("click");
});

test("GitHub, GitLab and Gitea cards coexist and keep their own navigation", async () => {
  const { installFakeDom } = await import("./fakedom.mjs");
  installFakeDom();
  const { renderIntegrationCard } = await import(
    "../src/views/integrations.ts"
  );
  const { listRows, openRow } = await import("../src/views/github.ts");
  const providers = ["github", "gitlab", "gitea"];
  const oldIntegrations = State.integrations;
  State.integrations = {};
  try {
    const hooks = {
      detailOpen: false,
      openDetail: () => {},
      closeDetail: () => {},
      openSettings: () => {},
    };
    for (const provider of providers) {
      const id = `integration_${provider}`;
      const pulse = {
        login: "me",
        fetchedAt: 1,
        myPRs: [
          {
            ...pr("me/app#1", "success"),
            url: `https://${provider}.com/me/app/pull/1`,
          },
        ],
        toReview: [],
        mainCI: [],
      };
      State.integrations[id] = {
        configured: true,
        loaded: true,
        error: null,
        data: { projects: 1, totalRepos: 1, totalStars: 2, pulse },
      };
    }
    const cards = providers.map((provider) =>
      renderIntegrationCard({ id: `integration_${provider}` }, hooks),
    );
    assert.deepEqual(
      cards.map((card) => card.find(".gh-new-draft").length),
      [1, 0, 0],
    );
    calls.length = 0;
    const details = cards.map((card, index) => {
      card.find(".gh-stat")[0].fire("click");
      return renderIntegrationCard(
        { id: `integration_${providers[index]}` },
        { ...hooks, detailOpen: true },
      );
    });
    assert.deepEqual(sent("github_refresh"), [{ section: "pulse" }]);
    assert.deepEqual(sent("refresh_integration"), [
      { id: "integration_gitlab" },
      { id: "integration_gitea" },
    ]);
    for (const detail of details) openRow(listRows(detail)[0]);
    assert.deepEqual(sent("open_url"), [
      { url: "https://github.com/me/app/pull/1" },
    ]);
    assert.deepEqual(sent("open_gitlab_url"), [
      { url: "https://gitlab.com/me/app/pull/1" },
    ]);
    assert.deepEqual(sent("open_gitea_url"), [
      { url: "https://gitea.com/me/app/pull/1" },
    ]);
  } finally {
    State.integrations = oldIntegrations;
  }
});

test("GitHub activity heatmap supports spatial pointer mapping, click toggle, and arrow-key navigation", async () => {
  const { installFakeDom } = await import("./fakedom.mjs");
  installFakeDom();
  const { githubDetail, githubPulseCard } = await import(
    "../src/views/github.ts"
  );
  const pulse = {
    login: "me",
    fetchedAt: 1,
    myPRs: [],
    toReview: [],
    mainCI: [],
  };
  const stats = { totalRepos: 8, totalStars: 3 };
  const card = githubPulseCard(pulse, stats, activity, () => {});
  card.find(".gh-spark")[0].fire("click");

  const detail = githubDetail(pulse, stats, activity, () => {});
  const grid = detail.find(".gh-grid")[0];
  const header = detail.find(".gh-head-right")[0];
  const buttonCells = detail
    .find("BUTTON")
    .filter((b) => b.classList.contains("gh-cell"));
  assert.equal(buttonCells.length, 0);
  assert.equal(grid.getAttribute("tabindex"), "0");
  assert.equal(header.getAttribute("aria-live"), "polite");
  assert.equal(header.textContent, "42 past year · 8 repos");

  // Mock layout geometry: 2 columns * 8.5px - 1.5px = 15.5px wide, 58px tall
  grid.getBoundingClientRect = () => ({
    left: 10,
    top: 20,
    width: 194,
    height: 58,
    right: 204,
    bottom: 78,
  });

  const activeCount = () =>
    detail.find(".gh-cell").filter((c) => c.classList.contains("active"))
      .length;

  // Hover over column 0, row 4 (Jan 9 · 12 contributions): x = 10 + 2, y = 20 + 4*8.5 + 2
  grid.fire("pointermove", { clientX: 12, clientY: 56 });
  assert.equal(header.textContent, "Jan 9 · 12 contributions");
  assert.equal(activeCount(), 1);

  // Leaving unpinned grid restores yearly summary
  grid.fire("pointerleave");
  assert.equal(header.textContent, "42 past year · 8 repos");
  assert.equal(activeCount(), 0);

  // Click pins column 1, row 1 (Jan 13 · 10 contributions)
  grid.fire("click", { clientX: 10 + 8.5 + 2, clientY: 20 + 8.5 + 2 });
  assert.equal(header.textContent, "Jan 13 · 10 contributions");
  grid.fire("pointerleave");
  assert.equal(header.textContent, "Jan 13 · 10 contributions");

  // Clicking the same pinned day toggles it off
  grid.fire("click", { clientX: 10 + 8.5 + 2, clientY: 20 + 8.5 + 2 });
  assert.equal(header.textContent, "42 past year · 8 repos");

  // Keyboard navigation: focus starts at newest day (Jan 13)
  grid.fire("focus");
  assert.equal(header.textContent, "Jan 13 · 10 contributions");

  // ArrowLeft moves to previous week, same weekday (Jan 6 · 1 contribution)
  grid.fire("keydown", { key: "ArrowLeft" });
  assert.equal(header.textContent, "Jan 6 · 1 contribution");

  // ArrowDown moves to next day (Jan 7 · 4 contributions)
  grid.fire("keydown", { key: "ArrowDown" });
  assert.equal(header.textContent, "Jan 7 · 4 contributions");

  // ArrowUp moves back (Jan 6 · 1 contribution)
  grid.fire("keydown", { key: "ArrowUp" });
  assert.equal(header.textContent, "Jan 6 · 1 contribution");

  // ArrowRight moves to next week, same weekday (Jan 13 · 10 contributions)
  grid.fire("keydown", { key: "ArrowRight" });
  assert.equal(header.textContent, "Jan 13 · 10 contributions");

  // Home jumps to first day (Jan 5 · No contributions)
  grid.fire("keydown", { key: "Home" });
  assert.equal(header.textContent, "Jan 5 · No contributions");

  // End jumps to last day (Jan 13 · 10 contributions)
  grid.fire("keydown", { key: "End" });
  assert.equal(header.textContent, "Jan 13 · 10 contributions");

  // Blur clears unpinned active day
  grid.fire("blur");
  assert.equal(header.textContent, "42 past year · 8 repos");
  assert.equal(activeCount(), 0);

  // Restore default section
  card.find(".gh-stat")[0].fire("click");
});

test("refreshConfigured recognizes gh CLI account from the island", async () => {
  const { internals } = await import("./tauri.mjs");
  const { refreshConfigured } = await import("../src/island/integrations.ts");
  const prevInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "agent_hooks_status") return {};
    if (cmd === "key_ready") return false;
    if (cmd === "github_conta_estado")
      return { fonte: "gh", gh: "logado", login: "octocat", erro: null };
    return prevInvoke(cmd, args);
  };
  try {
    await refreshConfigured();
    assert.equal(State.integrations[GITHUB]?.configured, true);
  } finally {
    internals.invoke = prevInvoke;
  }
});

test("githubTab asks to connect only without an account, and shows the error banner otherwise", async (t) => {
  const { installFakeDom } = await import("./fakedom.mjs");
  installFakeDom();
  const { setLanguage } = await import("../src/i18n/i18n.ts");
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const { githubTab } = await import("../src/painel/aba-github.ts");

  let openedSettings = 0;
  // Sem conta (gh escolhido ou token), a aba diz como conectar e leva a Ajustes; a flag da ilha não entra.
  const semConta = githubTab({
    info: { configured: false, error: null, loaded: false, data: {} },
    proposals: [],
    selected: null,
    select: () => {},
    connect: () => {
      openedSettings++;
    },
    proposalDetail: () => [],
    copyLink: () => {},
  });
  assert.match(semConta.textContent, /Conecte o GitHub para ver seus PRs/);
  assert.doesNotMatch(semConta.textContent, /desativada/);
  semConta.find("button")[0].fire("click");
  assert.equal(openedSettings, 1);

  const errorView = githubTab({
    info: {
      configured: false,
      error: "O GitHub exige autorização SSO para uma organização.",
      loaded: false,
      data: {},
    },
    proposals: [],
    selected: null,
    select: () => {},
    connect: () => {
      openedSettings++;
    },
    proposalDetail: () => [],
    copyLink: () => {},
  });
  assert.match(errorView.textContent, /autorização SSO/);
  assert.doesNotMatch(errorView.textContent, /Conecte o GitHub para ver/);
});

test("a partial GitHub error keeps the data that arrived with it", () => {
  const pulse = { myPRs: [], toReview: [], mainCI: [], fetchedAt: 0 };
  emit("integration", {
    id: GITHUB,
    data: { pulse },
    error: "GitHub requires SSO authorization for an organization.",
  });
  const info = State.integrations[GITHUB];
  assert.deepEqual(info.data.pulse, pulse);
  assert.equal(info.loaded, true);
  assert.equal(info.configured, true);
  assert.equal(
    info.error,
    "GitHub requires SSO authorization for an organization.",
  );
});

test("a GitHub error without data still replaces the view with the error", () => {
  delete State.integrations[GITHUB];
  emit("integration", {
    id: GITHUB,
    data: {},
    error: "GitHub returned an invalid response.",
  });
  const info = State.integrations[GITHUB];
  assert.equal(info.data.pulse, undefined);
  assert.equal(info.error, "GitHub returned an invalid response.");
});

test("Big Panel githubTab contribution grid supports roving tabindex, keyboard navigation, live readout, and pointer sync", async () => {
  const { installFakeDom } = await import("./fakedom.mjs");
  installFakeDom();
  const { setLanguage } = await import("../src/i18n/i18n.ts");
  setLanguage("en");
  const { githubTab } = await import("../src/painel/aba-github.ts");

  const view = githubTab({
    info: {
      configured: true,
      error: null,
      loaded: true,
      data: {
        pulse: {
          login: "me",
          fetchedAt: 1,
          myPRs: [],
          toReview: [],
          mainCI: [],
        },
        totalRepos: 8,
        totalStars: 3,
        activity,
      },
    },
    proposals: [],
    selected: null,
    select: () => {},
    connect: () => {},
    retry: () => {},
    proposalDetail: () => [],
    copyLink: () => {},
  });

  const grid = view.find(".pn-grid")[0];
  assert.ok(grid, "renders .pn-grid container");
  assert.equal(grid.getAttribute("role"), "group");
  assert.match(grid.getAttribute("aria-label") ?? "", /arrow keys/i);

  const readout = view.find(".pn-grid-readout")[0];
  assert.ok(readout, "renders live readout header");
  assert.equal(readout.getAttribute("aria-live"), "polite");
  assert.equal(readout.getAttribute("aria-atomic"), "true");
  assert.equal(readout.textContent, "42 past year · 8 repos");

  const emptyCells = view
    .find(".pn-grid-cell")
    .filter((c) => c.classList.contains("empty"));
  assert.equal(
    emptyCells.length,
    5,
    "incomplete second week has 5 empty slots",
  );
  for (const emptyCell of emptyCells) {
    assert.equal(emptyCell.getAttribute("aria-hidden"), "true");
    assert.equal(emptyCell.getAttribute("tabindex"), null);
  }

  const dayCells = view
    .find("BUTTON")
    .filter((b) => b.classList.contains("pn-grid-cell"));
  assert.equal(dayCells.length, 9, "9 populated days render as native buttons");
  for (const cell of dayCells) {
    assert.equal(cell.getAttribute("type"), "button");
    assert.ok(cell.getAttribute("aria-label"));
    assert.notEqual(cell.getAttribute("data-level"), null);
  }

  const tabbable = () =>
    dayCells.filter((c) => c.getAttribute("tabindex") === "0");
  assert.equal(tabbable().length, 1, "grid exposes a single Tab stop");
  assert.equal(
    tabbable()[0].getAttribute("aria-label"),
    "Jan 13 · 10 contributions",
    "initial Tab stop is the newest populated day",
  );
  assert.equal(dayCells[4].getAttribute("data-level"), "4");

  const activeCells = () =>
    dayCells.filter((c) => c.classList.contains("active"));

  // Focus starts on newest day (Jan 13) and updates live readout
  const newest = tabbable()[0];
  newest.fire("focus");
  assert.equal(readout.textContent, "Jan 13 · 10 contributions");
  assert.equal(activeCells().length, 1);

  // ArrowLeft moves to previous week, same weekday (Jan 6 · 1 contribution)
  newest.fire("keydown", { key: "ArrowLeft" });
  assert.equal(readout.textContent, "Jan 6 · 1 contribution");
  assert.equal(document.activeElement, dayCells[1]);
  assert.equal(tabbable().length, 1);
  assert.equal(tabbable()[0], dayCells[1]);

  // ArrowDown moves to next day (Jan 7 · 4 contributions)
  dayCells[1].fire("keydown", { key: "ArrowDown" });
  assert.equal(readout.textContent, "Jan 7 · 4 contributions");
  assert.equal(document.activeElement, dayCells[2]);

  // ArrowUp moves back (Jan 6 · 1 contribution)
  dayCells[2].fire("keydown", { key: "ArrowUp" });
  assert.equal(readout.textContent, "Jan 6 · 1 contribution");
  assert.equal(document.activeElement, dayCells[1]);

  // ArrowRight from weekday 4 (Jan 9) clamps to nearest populated weekday in incomplete week 1 (Jan 13)
  dayCells[4].fire("focus");
  assert.equal(readout.textContent, "Jan 9 · 12 contributions");
  dayCells[4].fire("keydown", { key: "ArrowRight" });
  assert.equal(readout.textContent, "Jan 13 · 10 contributions");
  assert.equal(document.activeElement, dayCells[8]);

  // Home jumps to first day (Jan 5 · No contributions)
  dayCells[8].fire("keydown", { key: "Home" });
  assert.equal(readout.textContent, "Jan 5 · No contributions");
  assert.equal(document.activeElement, dayCells[0]);

  // End jumps to last day (Jan 13 · 10 contributions)
  dayCells[0].fire("keydown", { key: "End" });
  assert.equal(readout.textContent, "Jan 13 · 10 contributions");
  assert.equal(document.activeElement, dayCells[8]);

  // Enter pins the active day so blur preserves the readout
  dayCells[8].fire("keydown", { key: "Enter" });
  assert.equal(dayCells[8].getAttribute("aria-pressed"), "true");
  dayCells[8].fire("blur");
  assert.equal(readout.textContent, "Jan 13 · 10 contributions");

  // Space unpins the pinned day; blur then restores yearly summary
  dayCells[8].fire("focus");
  dayCells[8].fire("keydown", { key: " " });
  assert.equal(dayCells[8].getAttribute("aria-pressed"), "false");
  dayCells[8].fire("blur");
  assert.equal(readout.textContent, "42 past year · 8 repos");
  assert.equal(activeCells().length, 0);

  // Pointer hover previews a day and pointerleave restores yearly summary when unpinned
  dayCells[4].fire("pointerenter");
  assert.equal(readout.textContent, "Jan 9 · 12 contributions");
  assert.equal(activeCells().length, 1);
  grid.fire("pointerleave");
  assert.equal(readout.textContent, "42 past year · 8 repos");
  assert.equal(activeCells().length, 0);

  // Click pins a day and updates roving tabindex; Escape clears it back to yearly summary
  dayCells[3].fire("click");
  assert.equal(dayCells[3].getAttribute("aria-pressed"), "true");
  assert.equal(tabbable()[0], dayCells[3]);
  assert.equal(readout.textContent, "Jan 8 · 8 contributions");
  grid.fire("pointerleave");
  assert.equal(readout.textContent, "Jan 8 · 8 contributions");

  dayCells[3].fire("keydown", { key: "Escape" });
  assert.equal(dayCells[3].getAttribute("aria-pressed"), "false");
  assert.equal(readout.textContent, "42 past year · 8 repos");
  assert.equal(activeCells().length, 0);

  // Clicking a pinned day a second time toggles it off
  dayCells[2].fire("click");
  assert.equal(readout.textContent, "Jan 7 · 4 contributions");
  dayCells[2].fire("click");
  assert.equal(readout.textContent, "42 past year · 8 repos");
});

test("Big Panel githubTab contribution grid handles empty activity weeks safely", async () => {
  const { installFakeDom } = await import("./fakedom.mjs");
  installFakeDom();
  const { setLanguage } = await import("../src/i18n/i18n.ts");
  setLanguage("en");
  const { githubTab } = await import("../src/painel/aba-github.ts");

  const view = githubTab({
    info: {
      configured: true,
      error: null,
      loaded: true,
      data: {
        pulse: {
          login: "me",
          fetchedAt: 1,
          myPRs: [],
          toReview: [],
          mainCI: [],
        },
        totalRepos: 0,
        totalStars: 0,
        activity: { total: 0, weeks: [], fetchedAt: 1 },
      },
    },
    proposals: [],
    selected: null,
    select: () => {},
    connect: () => {},
    retry: () => {},
    proposalDetail: () => [],
    copyLink: () => {},
  });

  const grid = view.find(".pn-grid")[0];
  assert.ok(grid);
  assert.equal(grid.find(".pn-grid-cell").length, 0);
  assert.equal(grid.getAttribute("tabindex"), null);
  assert.doesNotThrow(() => {
    grid.fire("keydown", { key: "ArrowRight" });
    grid.fire("keydown", { key: "Home" });
    grid.fire("keydown", { key: "Escape" });
  });
});

test("linha de PR com CI traz o estado em texto para leitor de tela, sem texto quando o CI é desconhecido", async () => {
  const { installFakeDom } = await import("./fakedom.mjs");
  installFakeDom();
  const { githubDetail, listRows } = await import("../src/views/github.ts");
  const pr = (n, ci) => ({
    id: `me/app#${n}`,
    title: `PR ${n}`,
    url: `https://github.com/me/app/pull/${n}`,
    repo: "me/app",
    number: n,
    isDraft: false,
    ci,
    review: "none",
    headSha: null,
  });
  const pulse = {
    login: "me",
    fetchedAt: 1,
    toReview: [],
    mainCI: [],
    myPRs: [pr(1, "success"), pr(2, "failure"), pr(3, "unknown")],
  };
  const rows = listRows(githubDetail(pulse, null, null, () => {}));
  const words = rows.map((row) => row.find(".sr-only")[0]?.textContent ?? null);
  assert.deepEqual(words, [ciWord("success"), ciWord("failure"), null]);
  assert.ok(ciWord("success"));
});
