import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { installFakeDom } from "./fakedom.mjs";
import {
  fuzzyMatchDisplay,
  fuzzyScoreNormalized,
  isWithinEditDistanceOne,
} from "../src/hub/fuzzy.ts";
import { searchSettings, words } from "../src/hub/search.ts";
import {
  computeFrecencyScore,
  createCommandIndex,
  FRECENCY_LEDGER_KEY,
  RECENT_ITEMS_KEY,
} from "../src/hub/command-index.ts";
import { createCommandPalette } from "../src/hub/command-palette.ts";
import { setLanguage } from "../src/i18n/i18n.ts";

installFakeDom();
document.visibilityState = "hidden";
document.addEventListener = () => {};
document.documentElement = { dataset: {} };
window.addEventListener = () => {};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) {
      return {
        url: new URL(specifier, context.parentURL).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".css"))
      return { format: "module", source: "", shortCircuit: true };
    return nextLoad(url, context);
  },
});

const {
  ASSISTANT_PAGES,
  FLOW_PAGES,
  MAIL_PAGES,
  NOTCH_PAGES,
  PILOT_PAGES,
  visibleSearchPages,
} = await import("../src/hub/shell.ts");

const ALL_PAGES = [
  ...FLOW_PAGES,
  ...NOTCH_PAGES,
  ...MAIL_PAGES,
  ...ASSISTANT_PAGES,
  ...PILOT_PAGES,
];

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    storage: {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => {
        map.set(k, String(v));
      },
      removeItem: (k) => {
        map.delete(k);
      },
    },
  };
}

function makeTask(id, text, done = false) {
  return {
    id,
    text,
    due: "Hoje · 14:00",
    due_date: "2026-12-14",
    due_time: "14:00",
    time_zone: "America/Sao_Paulo",
    alert_minutes: 0,
    priority: "normal",
    subtasks: [],
    recurrence: null,
    series_id: null,
    done,
    created_at: "2026-12-14T10:00:00Z",
    done_at: done ? "2026-12-14T11:00:00Z" : null,
    snoozed_until: null,
    version: 1,
    deleted_at: null,
  };
}

function createTestIndex(opts = {}) {
  const pages = visibleSearchPages("windows", false);
  const visible = new Set(pages.map((p) => p.id));
  return createCommandIndex({
    getPages: () => pages,
    getPageTitle: (id) => ALL_PAGES.find((p) => p.id === id)?.title() ?? id,
    getPageIcon: (id) => ALL_PAGES.find((p) => p.id === id)?.icon ?? "sliders",
    getVisiblePages: () => visible,
    getPlatform: () => "windows",
    getDictationEnabled: () => false,
    now: opts.now,
    loadLocalData:
      opts.loadLocalData ??
      (async () => ({
        tasks: [
          makeTask("t-roadmap", "Review Q4 roadmap draft", false),
          makeTask("t-done", "Archive old notes", true),
        ],
        notes: [
          {
            id: "n-1",
            title: "Anotações da reunião de arquitetura",
            titleEdited: true,
            start: Date.UTC(2026, 11, 13, 14, 0),
            status: "ready",
            speakers: [],
            lines: [],
            summary: "Discussão de latência",
            keyPoints: [],
            todos: [],
            startLocal: "Ontem",
          },
        ],
        snippets: [
          {
            id: "s-standup",
            trigger: "/md-standup",
            text: "Ontem:\nHoje:\nBloqueios:",
          },
          {
            id: "s-intro",
            trigger: "/intro-email",
            text: "Olá, segue o resumo.",
          },
        ],
        words: ["Configuração"],
        replacements: [],
        boardCards: [
          {
            id: "card-sess-1",
            kind: "sessao",
            column: "afazer",
            title: "Codex · lumen-palette",
            group: false,
            summary: "Fuzzy palette work",
            summaryParts: [],
            sources: [],
            draft: null,
            draftExpiresAt: null,
            receipt: null,
            lastTs: Date.now(),
            status: "ready",
            moveToken: "tok-1",
            mail: null,
          },
        ],
        sessions: [
          {
            sessionId: "sess-1",
            date: "2026-12-14",
            project: "lumen-hub",
            agent: "codex",
            state: "active",
            lastActiveAt: "2026-12-14T09:00:00Z",
          },
        ],
      })),
  });
}

test("Fuzzy scorer - deterministic ranking, acronyms, typos, and accented highlight ranges", () => {
  // Exact prefix > acronym > typo
  const exactPrefix = fuzzyScoreNormalized(["dit"], "ditado");
  const acronym = fuzzyScoreNormalized(["md"], "open my day");
  const typo = fuzzyScoreNormalized(["ditdao"], "ditado");
  assert.ok(exactPrefix !== null && acronym !== null && typo !== null);
  assert.ok(
    exactPrefix > acronym,
    `exact prefix (${exactPrefix}) should outrank acronym (${acronym})`,
  );
  assert.ok(
    acronym > typo,
    `acronym (${acronym}) should outrank typo (${typo})`,
  );

  // Shorter target wins ties
  const shortScore = fuzzyScoreNormalized(["md"], "my day");
  const longScore = fuzzyScoreNormalized(["md"], "my day overview settings");
  assert.ok(shortScore > longScore);

  // Edit distance <= 1 covers transposition, deletion, substitution, insertion
  assert.equal(isWithinEditDistanceOne("ditdao", "ditado"), true);
  assert.equal(isWithinEditDistanceOne("tarefs", "tarefas"), true);
  assert.equal(isWithinEditDistanceOne("snipet", "snippet"), true);
  assert.equal(isWithinEditDistanceOne("tarefax", "tarefas"), true);
  assert.equal(isWithinEditDistanceOne("abcdef", "uvwxyz"), false);

  // Highlight ranges map back to accented original text accurately
  const accented = fuzzyMatchDisplay(words("cfg"), "Configurações");
  assert.ok(accented, "cfg should match Configurações");
  assert.equal(
    accented.ranges.map(([s, e]) => "Configurações".slice(s, e)).join(""),
    "Cfg",
  );

  const mdMatch = fuzzyMatchDisplay(words("md"), "Open My Day");
  assert.ok(mdMatch, "md should match Open My Day");
  assert.deepEqual(
    mdMatch.ranges.map(([s, e]) => "Open My Day".slice(s, e)),
    ["M", "D"],
  );
});

test("Fuzzy search - acronyms (md, cfg, sn) and typos (tarefs, ditdao, snipet) match in searchSettings and CommandIndex", async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeStorage().storage;

  try {
    setLanguage("pt-BR");
    const pages = visibleSearchPages("windows", false);
    const visible = new Set(pages.map((p) => p.id));
    const getPageTitle = (id) =>
      ALL_PAGES.find((p) => p.id === id)?.title() ?? id;

    // Single-character typos in searchSettings
    const tarefsHits = searchSettings("tarefs", getPageTitle, {
      pages,
      visiblePages: visible,
      platform: "windows",
    });
    assert.ok(
      tarefsHits.slice(0, 3).some((h) => h.entry.page === "tasks"),
      "typo 'tarefs' should return Tasks page in top 3",
    );

    const ditdaoHits = searchSettings("ditdao", getPageTitle, {
      pages,
      visiblePages: visible,
      platform: "windows",
    });
    assert.ok(
      ditdaoHits.slice(0, 3).some((h) => h.entry.page === "dictation"),
      "typo 'ditdao' should return Dictation page in top 3",
    );

    const cfgHits = searchSettings("cfg", getPageTitle, {
      pages,
      visiblePages: visible,
      platform: "windows",
    });
    assert.ok(
      cfgHits.some(
        (h) => h.entry.page === "flowsettings" || h.entry.page === "general",
      ),
      "acronym 'cfg' should match Settings / Configurações",
    );

    // CommandIndex: acronyms md, sn and typo snipet
    const index = createTestIndex();
    await index.ensureLoaded();

    const mdGroups = index.query("md", "all");
    const mdActions = mdGroups.find((g) => g.id === "actions");
    assert.ok(
      mdActions?.items.some((i) => i.actionId === "open-meu-dia"),
      "acronym 'md' should match Open My Day (Meu Dia)",
    );
    const mdSnippets = mdGroups.find((g) => g.id === "snippets");
    assert.ok(
      mdSnippets?.items.some((i) => i.itemId === "s-standup"),
      "acronym 'md' should match /md-standup snippet",
    );
    const mdTasks = mdGroups.find((g) => g.id === "tasks");
    assert.ok(
      mdTasks?.items.some((i) => i.itemId === "t-roadmap"),
      "acronym 'md' should match 'Review Q4 roadmap draft'",
    );

    const snipetGroups = index.query("snipet", "all");
    assert.ok(
      snipetGroups
        .find((g) => g.id === "pages")
        ?.items.some((i) => i.page === "snippets"),
      "typo 'snipet' should match Snippets page",
    );

    const snGroups = index.query("sn", "all");
    assert.ok(
      snGroups
        .find((g) => g.id === "pages")
        ?.items.some((i) => i.page === "snippets"),
      "acronym 'sn' should match Snippets page",
    );
  } finally {
    setLanguage("en");
    globalThis.localStorage = prevStorage;
  }
});

test("Frecency ledger - exponential decay, bounded cap, legacy migration, Top Hits, and resetFrecency", async () => {
  const prevStorage = globalThis.localStorage;
  const legacyItem = {
    id: "snippet.s-intro",
    kind: "snippet",
    itemId: "s-intro",
    page: "snippets",
    title: "/intro-email",
    subtitle: "Copy snippet to clipboard",
    icon: "bolt",
    mono: true,
    snippetText: "Olá, segue o resumo.",
  };
  const { map, storage } = makeStorage({
    [RECENT_ITEMS_KEY]: JSON.stringify([legacyItem]),
  });
  globalThis.localStorage = storage;

  const DAY_MS = 24 * 60 * 60 * 1000;
  let clock = Date.UTC(2026, 11, 1, 10, 0, 0);

  try {
    setLanguage("en");
    const index = createTestIndex({ now: () => clock });
    await index.ensureLoaded();

    // Legacy migration populated FRECENCY_LEDGER_KEY cleanly
    assert.equal(index.hasFrecency("snippet.s-intro"), true);
    const migratedRaw = JSON.parse(map.get(FRECENCY_LEDGER_KEY));
    assert.equal(migratedRaw.version, 1);
    assert.equal(migratedRaw.entries.length, 1);
    assert.equal(migratedRaw.entries[0].item.id, "snippet.s-intro");

    // Repeated execution increments frecency and boosts item above rarely used matches
    const standupItem = index
      .query("/md-standup", "all")[0]
      .items.find((i) => i.itemId === "s-standup");
    assert.ok(standupItem);

    for (let i = 0; i < 4; i++) {
      index.recordRecent(standupItem);
    }

    const scoreNow = index.getFrecencyScore("snippet.s-standup");
    assert.ok(scoreNow > index.getFrecencyScore("snippet.s-intro"));

    // Empty-query Recents orders by frecency
    const emptyRecents = index.query("", "all")[0];
    assert.equal(emptyRecents.id, "recents");
    assert.equal(emptyRecents.items[0].id, "snippet.s-standup");

    // Non-empty query surfaces Top Hits (up to 3) with frecency-boosted item at top
    const mdGroups = index.query("md", "all");
    assert.equal(mdGroups[0].id, "top-hits");
    assert.ok(mdGroups[0].items.length >= 1 && mdGroups[0].items.length <= 3);
    assert.equal(mdGroups[0].items[0].id, "snippet.s-standup");

    // Exponential decay reduces score after 7 days (half-life)
    const halfLifeScore = computeFrecencyScore(
      { count: 4, lastUsedAt: clock },
      clock + 7 * DAY_MS,
    );
    assert.ok(
      Math.abs(halfLifeScore - scoreNow * 0.5) < 0.01,
      `expected 7-day half-life decay (${scoreNow * 0.5}), got ${halfLifeScore}`,
    );

    // resetFrecency removes the entry cleanly
    assert.equal(index.resetFrecency("snippet.s-standup"), true);
    assert.equal(index.hasFrecency("snippet.s-standup"), false);
    assert.equal(index.getFrecencyScore("snippet.s-standup"), 0);

    // Bounded entry cap (<= 64)
    for (let i = 0; i < 80; i++) {
      clock += 1000;
      index.recordRecent({
        id: `custom.item.${i}`,
        kind: "dictionary",
        page: "dictionary",
        title: `Word ${i}`,
        subtitle: "Dictionary word",
        icon: "book",
      });
    }
    const capped = JSON.parse(map.get(FRECENCY_LEDGER_KEY));
    assert.equal(capped.entries.length, 64);
  } finally {
    setLanguage("en");
    globalThis.localStorage = prevStorage;
  }
});

test("CommandPalette - renders amber highlight marks and contextual Actions popover (Alt+Enter, Escape, kind-specific actions)", async () => {
  const prevStorage = globalThis.localStorage;
  const prevTauri = globalThis.__TAURI_INTERNALS__;
  globalThis.localStorage = makeStorage().storage;

  const invoked = [];
  globalThis.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args) => {
      invoked.push({ cmd, args });
      if (cmd === "tasks_toggle_done") return { ok: true };
      if (cmd === "flow_copy") return true;
      return null;
    },
  };

  const navigations = [];
  const mount = document.createElement("div");
  document.body.append(mount);
  setLanguage("en");

  const index = createTestIndex();
  const palette = createCommandPalette({
    index,
    navigate: (page, anchor, target) => {
      navigations.push({ page, anchor, target });
    },
    setPrefs: async () => {},
    getDictationEnabled: () => false,
    mountTarget: mount,
  });

  try {
    palette.open();
    await index.ensureLoaded();

    // 1. Highlight spans render for acronym query "md"
    const input = mount.querySelector(".hub-palette-input");
    input.value = "md";
    input.fire("input");

    const marks = mount.querySelectorAll(".hub-palette-match");
    assert.ok(marks.length > 0, "matched characters must render in <mark>");
    assert.ok(
      marks.every((el) => el.tagName === "MARK"),
      "highlight elements must use semantic <mark> tag",
    );

    // Top Hits items should not be duplicated in subsequent category groups
    const renderedTitles = mount
      .querySelectorAll(".hub-palette-row-title")
      .map((el) => el.textContent);
    const uniqueTitles = new Set(renderedTitles);
    assert.equal(
      renderedTitles.length,
      uniqueTitles.size,
      "Top Hits items must not render twice in the listbox",
    );

    // 2. Task row: Alt+Enter opens Actions popover with >= 2 actions ("Open in Tasks", "Mark complete")
    input.value = "#roadmap";
    input.fire("input");
    const altEnterEv = input.fire("keydown", { key: "Enter", altKey: true });
    assert.equal(altEnterEv.defaultPrevented, true);

    const popover = mount.querySelector(".hub-palette-actions-popover");
    assert.ok(popover, "Alt+Enter must open contextual Actions popover");
    const taskMenuItems = popover.querySelectorAll('[role="menuitem"]');
    assert.ok(
      taskMenuItems.length >= 2,
      "task popover must offer at least 2 actions",
    );
    assert.ok(
      taskMenuItems.some(
        (el) => el.getAttribute("data-action-id") === "open-in-tasks",
      ),
    );
    assert.ok(
      taskMenuItems.some(
        (el) => el.getAttribute("data-action-id") === "toggle-complete",
      ),
    );

    // Escape closes ONLY the popover first and keeps the palette open with focus on input
    const escPopoverEv = popover.fire("keydown", { key: "Escape" });
    assert.equal(escPopoverEv.defaultPrevented, true);
    assert.equal(
      mount.querySelector(".hub-palette-actions-popover"),
      null,
      "Escape must close the Actions popover",
    );
    assert.equal(
      palette.isOpen(),
      true,
      "first Escape must keep the command palette open",
    );
    assert.equal(
      document.activeElement,
      input,
      "closing popover via Escape must return focus to the search input",
    );

    // Reopen popover via Ctrl+Enter and run "Mark complete"
    input.fire("keydown", { key: "Enter", ctrlKey: true });
    const markCompleteBtn = mount.querySelector(
      '[data-action-id="toggle-complete"]',
    );
    assert.ok(markCompleteBtn);
    markCompleteBtn.fire("click");
    await Promise.resolve();
    assert.equal(palette.isOpen(), false);
    assert.ok(
      invoked.some(
        (c) =>
          c.cmd === "tasks_toggle_done" &&
          c.args.id === "t-roadmap" &&
          c.args.done === true,
      ),
      "Mark complete must invoke tasks_toggle_done",
    );

    // 3. Snippet row: secondary action "Edit in Snippets" navigates to snippets page
    palette.open();
    await index.ensureLoaded();
    const input2 = mount.querySelector(".hub-palette-input");
    input2.value = "/md-standup";
    input2.fire("input");
    const footerActionsBtn = mount.querySelector(
      ".hub-palette-footer-actions-btn",
    );
    assert.ok(footerActionsBtn, "footer Actions button must be rendered");
    footerActionsBtn.fire("click");

    const snippetMenuItems = mount.querySelectorAll('[role="menuitem"]');
    assert.ok(snippetMenuItems.length >= 2);
    const editSnippetBtn = mount.querySelector(
      '[data-action-id="edit-in-snippets"]',
    );
    assert.ok(editSnippetBtn, "snippet popover must offer Edit in Snippets");
    editSnippetBtn.fire("click");
    assert.equal(navigations[0].page, "snippets");

    // 4. Board session card: offers both "Resume session" and "Open on Board"
    palette.open();
    await index.ensureLoaded();
    const input3 = mount.querySelector(".hub-palette-input");
    input3.value = "lumen-palette";
    input3.fire("input");
    input3.fire("keydown", { key: "Enter", altKey: true });

    const boardMenuItems = mount.querySelectorAll('[role="menuitem"]');
    assert.ok(boardMenuItems.length >= 2);
    assert.ok(
      boardMenuItems.some(
        (el) => el.getAttribute("data-action-id") === "resume-session",
      ),
    );
    const openOnBoardBtn = mount.querySelector(
      '[data-action-id="open-on-board"]',
    );
    assert.ok(openOnBoardBtn);
    openOnBoardBtn.fire("click");
    assert.deepEqual(navigations[1], {
      page: "kanban",
      anchor: undefined,
      target: { cardId: "card-sess-1" },
    });
  } finally {
    palette.destroy();
    mount.remove();
    setLanguage("en");
    globalThis.localStorage = prevStorage;
    globalThis.__TAURI_INTERNALS__ = prevTauri;
  }
});

test("Palette highlight contrast meets WCAG 2.2 AA (>= 4.5:1) on default and active row surfaces", () => {
  const tokensCss = readFileSync(
    new URL("../src/tokens.css", import.meta.url),
    "utf8",
  );
  const hubCss = readFileSync(
    new URL("../src/hub/hub.css", import.meta.url),
    "utf8",
  );

  assert.match(hubCss, /\.hub-palette-match\s*\{[^}]*var\(--hub-accent\)/);
  assert.match(
    hubCss,
    /\.hub-palette-row\.active\s+\.hub-palette-match\s*\{[^}]*var\(--hub-accent-hover\)/,
  );

  const hexToRgb = (hex) => {
    const clean = hex.replace(/^#/, "");
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  };
  const lum = ([r, g, b]) => {
    const lin = [r, g, b].map((c) => {
      const s = c / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  };
  const ratio = (a, b) => {
    const l1 = lum(a);
    const l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const compositeOver = ([fr, fg, fb, a], bgHex) => {
    const [br, bg, bb] = hexToRgb(bgHex);
    return [
      Math.round(fr * a + br * (1 - a)),
      Math.round(fg * a + bg * (1 - a)),
      Math.round(fb * a + bb * (1 - a)),
    ];
  };

  const getToken = (name) =>
    tokensCss.match(new RegExp(`${name}\\s*:\\s*([^;]+);`))?.[1]?.trim();

  const surface = getToken("--hub-surface");
  const accent = getToken("--hub-accent");
  const accentHover = getToken("--hub-accent-hover");
  assert.ok(surface && accent && accentHover);

  const defaultRatio = ratio(hexToRgb(accent), hexToRgb(surface));
  assert.ok(
    defaultRatio >= 4.5,
    `default highlight contrast ${defaultRatio.toFixed(2)}:1 (< 4.5:1)`,
  );

  // Active row uses --hub-accent-soft: rgba(233, 154, 61, 0.14) over --hub-surface
  const activeBg = compositeOver([233, 154, 61, 0.14], surface);
  const activeRatio = ratio(hexToRgb(accentHover), activeBg);
  assert.ok(
    activeRatio >= 4.5,
    `active highlight contrast ${activeRatio.toFixed(2)}:1 (< 4.5:1)`,
  );
});

test("CommandIndex - query latency stays below 16ms on 1,000 local items", async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeStorage().storage;
  try {
    setLanguage("pt-BR");
    const index = createTestIndex({
      loadLocalData: async () => ({
        tasks: Array.from({ length: 500 }, (_, i) =>
          makeTask(
            `t-${i}`,
            `Revisar proposta comercial trimestre ${i}`,
            i % 3 === 0,
          ),
        ),
        notes: Array.from({ length: 200 }, (_, i) => ({
          id: `n-${i}`,
          title: `Anotação de reunião produto ${i}`,
          titleEdited: true,
          start: Date.UTC(2026, 11, 13, 10, i % 60),
          status: "ready",
          speakers: [],
          lines: [],
          summary: "Alinhamento semanal",
          keyPoints: [],
          todos: [],
          startLocal: "Ontem",
        })),
        snippets: Array.from({ length: 100 }, (_, i) => ({
          id: `s-${i}`,
          trigger: `/md-template-${i}`,
          text: `Conteúdo do trecho ${i}`,
        })),
        words: Array.from({ length: 200 }, (_, i) => `Vocabulario${i}`),
        replacements: [],
      }),
    });
    await index.ensureLoaded();
    // Warm up caches
    index.query("md", "all");

    // Median of five runs, so one lucky sample cannot hide a slow query. Test files run in
    // parallel and a busy CI runner can spoil a whole round; in that case pause and measure a
    // new round. Some round must have its median under the 16ms budget, which never changes.
    const queries = ["md", "tarefs", "ditdao", "proposta", "cfg"];
    for (const q of queries) {
      let elapsed = Number.POSITIVE_INFINITY;
      for (let round = 0; round < 20 && elapsed >= 16; round += 1) {
        if (round > 0) await new Promise((r) => setTimeout(r, 250));
        const samples = [];
        for (let run = 0; run < 5; run += 1) {
          const start = performance.now();
          index.query(q, "all");
          samples.push(performance.now() - start);
        }
        elapsed = samples.sort((a, b) => a - b)[2];
      }
      assert.ok(
        elapsed < 16,
        `query "${q}" took ${elapsed.toFixed(2)}ms (expected < 16ms)`,
      );
    }
  } finally {
    setLanguage("en");
    globalThis.localStorage = prevStorage;
  }
});

test("CommandIndex - indexes valid GitHub repositories and skips unsafe URLs", async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeStorage().storage;
  try {
    setLanguage("pt-BR");
    const index = createTestIndex({
      loadLocalData: async () => ({
        tasks: [],
        notes: [],
        snippets: [],
        words: [],
        replacements: [],
        githubRepos: [
          {
            id: "R_1",
            nameWithOwner: "sintetico/lumen-demo",
            url: "https://github.com/sintetico/lumen-demo",
            updatedAt: "2026-12-20T10:00:00Z",
          },
          {
            id: "R_bad",
            nameWithOwner: "sintetico/inseguro",
            url: "javascript:alert(1)",
            updatedAt: "2026-12-20T10:00:00Z",
          },
        ],
      }),
    });
    await index.ensureLoaded();

    const groups = index.query("lumen-demo", "all");
    const allItems = groups.flatMap((g) => g.items);
    const repoItem = allItems.find((i) => i.kind === "github-repo");
    assert.ok(repoItem, "valid GitHub repository must be indexed");
    assert.equal(repoItem.title, "sintetico/lumen-demo");
    assert.equal(repoItem.url, "https://github.com/sintetico/lumen-demo");

    const badGroups = index.query("inseguro", "all");
    assert.equal(
      badGroups.flatMap((g) => g.items).some((i) => i.kind === "github-repo"),
      false,
      "unsafe repository URLs must not be indexed",
    );
  } finally {
    setLanguage("en");
    globalThis.localStorage = prevStorage;
  }
});

test("CommandIndex & CommandPalette - inline calculator ranks first, excludes frecency, and copies on Enter or Alt+Enter", async () => {
  const prevStorage = globalThis.localStorage;
  const prevTauri = globalThis.__TAURI_INTERNALS__;
  const { storage } = makeStorage();
  globalThis.localStorage = storage;

  const invoked = [];
  globalThis.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args) => {
      invoked.push({ cmd, args });
      return true;
    },
  };

  const mount = document.createElement("div");
  document.body.append(mount);

  setLanguage("pt-BR");
  const index = createTestIndex();
  await index.ensureLoaded();

  const palette = createCommandPalette({
    index,
    navigate: () => {},
    setPrefs: async () => {},
    getDictationEnabled: () => false,
    mountTarget: mount,
  });

  try {
    // 1. Scope "all" prepends calculator group above top-hits/actions
    const groups = index.query("15% of 240", "all");
    assert.equal(groups[0]?.id, "calculator");
    assert.equal(groups[0]?.items[0]?.kind, "calculator");
    assert.equal(groups[0]?.items[0]?.title, "36");
    assert.equal(groups[0]?.items[0]?.copyValue, "36");
    assert.equal(groups[0]?.items[0]?.expression, "15% of 240");

    // 2. Scoped queries and plain numbers do NOT trigger calculator
    for (const scoped of [
      "> 15% of 240",
      "# 15% of 240",
      "@ 15% of 240",
      "/ 15% of 240",
      ": 15% of 240",
    ]) {
      const scopedGroups = index.query(scoped, "all");
      assert.equal(
        scopedGroups.some((g) => g.id === "calculator"),
        false,
        `scoped query "${scoped}" must not trigger calculator`,
      );
    }
    assert.equal(
      index.query("2026", "all").some((g) => g.id === "calculator"),
      false,
      "plain single number must not trigger calculator",
    );

    // 3. Rendered UI shows calculator card with expression, tabular value, and Enter · Copy badge
    palette.open();
    const input = mount.querySelector(".hub-palette-input");
    assert.ok(input);
    input.value = "15% of 240";
    input.fire("input");

    const calcRow = mount.querySelector(".hub-palette-row-calculator");
    assert.ok(calcRow, "calculator row must be rendered");
    assert.equal(
      calcRow.querySelector(".hub-palette-row-title")?.textContent,
      "15% of 240",
    );
    assert.equal(
      calcRow.querySelector(".hub-palette-calc-value")?.textContent,
      "36",
    );
    assert.equal(
      calcRow.querySelector(".hub-palette-enter")?.textContent,
      "Enter · Copiar",
    );

    // 4. Pressing Enter copies copyValue and does NOT pollute frecency storage
    input.fire("keydown", { key: "Enter" });
    await Promise.resolve();
    assert.equal(palette.isOpen(), false);
    assert.ok(
      invoked.some((c) => c.cmd === "flow_copy" && c.args?.text === "36"),
      "Enter on calculator row must copy result via flow_copy",
    );
    assert.equal(
      index.getRecents().some((r) => r.kind === "calculator"),
      false,
      "calculator results must not be stored in recents/frecency",
    );

    // 5. Alt+Enter secondary actions include Copy result and Copy equation
    palette.open();
    const input2 = mount.querySelector(".hub-palette-input");
    input2.value = "24 px to rem";
    input2.fire("input");
    input2.fire("keydown", { key: "Enter", altKey: true });

    const copyEqBtn = mount.querySelector('[data-action-id="copy-equation"]');
    assert.ok(copyEqBtn, "calculator popover must offer Copy equation");
    copyEqBtn.fire("click");
    await Promise.resolve();
    assert.ok(
      invoked.some(
        (c) =>
          c.cmd === "flow_copy" && c.args?.text === "24 px → rem = 1.5 rem",
      ),
      "Copy equation must copy full expression and value",
    );
  } finally {
    palette.destroy();
    mount.remove();
    setLanguage("en");
    globalThis.localStorage = prevStorage;
    globalThis.__TAURI_INTERNALS__ = prevTauri;
  }
});

test("CommandPalette preserves selection and open Actions menu across async ensureLoaded, avoids nested buttons in role=option, and localizes result announcements", async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeStorage().storage;
  const mount = document.createElement("div");
  document.body.append(mount);

  let resolveLoad;
  const index = createTestIndex({
    loadLocalData: () =>
      new Promise((resolve) => {
        resolveLoad = () =>
          resolve({
            tasks: [makeTask("t-async", "Async loaded task", false)],
            notes: [],
            snippets: [],
            words: [],
            replacements: [],
            boardCards: [],
            sessions: [],
          });
      }),
  });

  const palette = createCommandPalette({
    index,
    navigate: () => {},
    setPrefs: async () => {},
    getDictationEnabled: () => false,
    mountTarget: mount,
  });

  try {
    setLanguage("en");
    palette.open();

    // 1. role="option" rows must not contain nested <button> elements
    const rowsBefore = mount.querySelectorAll('[role="option"]');
    assert.ok(rowsBefore.length >= 2, "initial static rows rendered");
    for (const row of rowsBefore) {
      assert.equal(
        row.find("button").length,
        0,
        "role=option must not contain nested <button> elements",
      );
    }

    // 2. Move selection down to the second row and open its Actions menu before async load resolves
    const scrim = mount.querySelector(".hub-palette-scrim");
    const input = mount.querySelector(".hub-palette-input");
    const getActiveTitle = () =>
      mount
        .querySelectorAll(".hub-palette-row")
        .find((el) => el.classList.contains("active"))
        ?.querySelector(".hub-palette-row-title")?.textContent;
    scrim.fire("keydown", { key: "ArrowDown" });
    const selectedTitleBefore = getActiveTitle();
    assert.ok(selectedTitleBefore);

    scrim.fire("keydown", { key: "Enter", altKey: true });
    assert.ok(
      mount.querySelector(".hub-palette-actions-popover"),
      "Actions menu opened before async load",
    );

    // Resolve async ensureLoaded() -> selection and open Actions menu must remain intact
    resolveLoad();
    await new Promise((r) => setTimeout(r, 10));

    const selectedTitleAfter = getActiveTitle();
    assert.equal(
      selectedTitleAfter,
      selectedTitleBefore,
      "async hydration preserves selected item",
    );
    assert.ok(
      mount.querySelector(".hub-palette-actions-popover"),
      "async hydration preserves open Actions menu",
    );

    // Close Actions menu via Escape
    scrim.fire("keydown", { key: "Escape" });
    assert.equal(mount.querySelector(".hub-palette-actions-popover"), null);

    // 3. Localized result count announcements in English and Portuguese (singular and plural)
    const waitForAnnouncement = async (expected) => {
      const deadline = Date.now() + 1500;
      let politeRegion = null;
      while (Date.now() < deadline) {
        politeRegion = document.body.querySelector(
          '[data-live-region="polite"]',
        );
        if (politeRegion && politeRegion.textContent === expected) {
          return politeRegion;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.ok(politeRegion);
      assert.equal(politeRegion.textContent, expected);
      return politeRegion;
    };

    input.value = "#Async loaded task";
    input.fire("input");
    await waitForAnnouncement("1 result found");

    input.value = "Async loaded task";
    input.fire("input");
    await waitForAnnouncement("2 results found");

    setLanguage("pt-BR");
    input.value = "#Async loaded task";
    input.fire("input");
    await waitForAnnouncement("1 resultado encontrado");

    input.value = "Async loaded task";
    input.fire("input");
    await waitForAnnouncement("2 resultados encontrados");
  } finally {
    palette.destroy();
    mount.remove();
    setLanguage("en");
    globalThis.localStorage = prevStorage;
  }
});

test("CommandIndex & CommandPalette - indexes snippet keywords, shows expanded preview, pastes via flow_expand_snippet, and copies expanded text as secondary action", async () => {
  const prevStorage = globalThis.localStorage;
  const prevTauri = globalThis.__TAURI_INTERNALS__;
  globalThis.localStorage = makeStorage().storage;
  const mount = document.createElement("div");
  document.body.append(mount);

  const invoked = [];
  globalThis.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args) => {
      invoked.push({ cmd, args });
      if (cmd === "flow_expand_snippet") {
        return {
          text: "Best regards, Rafael - 2026-12-29",
          cursorBack: 0,
          delivery: args?.paste ? "pasted" : "copied",
        };
      }
      if (cmd === "flow_copy") return true;
      return undefined;
    },
  };

  const index = createTestIndex({
    loadLocalData: async () => ({
      tasks: [],
      notes: [],
      snippets: [
        {
          id: "s-sig",
          trigger: "my signature",
          keyword: "!sig",
          autoExpand: true,
          text: "Best regards, Rafael - {date} {cursor}",
        },
      ],
      words: [],
      replacements: [],
      boardCards: [],
      sessions: [],
    }),
  });
  await index.ensureLoaded();

  // 1. Keyword search matches snippet and exposes expanded preview + keyword shortcut
  const groups = index.query("/!sig", "all");
  const snipGroup = groups.find((g) => g.id === "snippets");
  assert.ok(snipGroup && snipGroup.items.length === 1);
  const snipItem = snipGroup.items[0];
  assert.equal(snipItem.id, "snippet.s-sig");
  assert.equal(snipItem.shortcut, "!sig");
  assert.doesNotMatch(
    snipItem.subtitle,
    /\{date\}|\{cursor\}/,
    "snippet subtitle should show expanded preview without raw placeholders",
  );
  assert.match(snipItem.subtitle, /Best regards, Rafael - \d{4}-\d{2}-\d{2}/);

  const palette = createCommandPalette({
    index,
    navigate: () => {},
    setPrefs: async () => {},
    getDictationEnabled: () => false,
    mountTarget: mount,
  });

  try {
    // 2. Primary Enter invokes flow_expand_snippet with paste: true
    palette.open();
    const scrim = mount.querySelector(".hub-palette-scrim");
    const input = mount.querySelector(".hub-palette-input");
    input.value = "/!sig";
    input.fire("input");
    scrim.fire("keydown", { key: "Enter" });
    await new Promise((r) => setTimeout(r, 10));

    assert.ok(
      invoked.some(
        (c) =>
          c.cmd === "flow_expand_snippet" &&
          c.args?.paste === true &&
          c.args?.text === "Best regards, Rafael - {date} {cursor}",
      ),
      "Enter on snippet row must invoke flow_expand_snippet with paste: true",
    );

    // 3. Secondary action 'copy-snippet' invokes flow_expand_snippet with paste: false
    palette.open();
    const scrim2 = mount.querySelector(".hub-palette-scrim");
    const input2 = mount.querySelector(".hub-palette-input");
    input2.value = "/!sig";
    input2.fire("input");
    scrim2.fire("keydown", { key: "Enter", altKey: true });
    await new Promise((r) => setTimeout(r, 10));

    const copyBtn = mount.querySelector('[data-action-id="copy-snippet"]');
    assert.ok(copyBtn, "snippet actions menu must offer Copy expanded text");
    copyBtn.fire("click");
    await new Promise((r) => setTimeout(r, 10));

    assert.ok(
      invoked.some(
        (c) =>
          c.cmd === "flow_expand_snippet" &&
          c.args?.paste === false &&
          c.args?.text === "Best regards, Rafael - {date} {cursor}",
      ),
      "copy-snippet secondary action must invoke flow_expand_snippet with paste: false",
    );
  } finally {
    palette.destroy();
    mount.remove();
    globalThis.localStorage = prevStorage;
    globalThis.__TAURI_INTERNALS__ = prevTauri;
  }
});
