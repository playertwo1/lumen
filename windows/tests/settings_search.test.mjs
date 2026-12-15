import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { installFakeDom } from "./fakedom.mjs";
import {
  words,
  match,
  searchSettings,
  SETTINGS_ENTRIES,
  PAGE_SEARCH_META,
  buildSettingsEntries,
} from "../src/hub/search.ts";
import {
  createCommandIndex,
  parsePaletteQuery,
  RECENT_ITEMS_KEY,
} from "../src/hub/command-index.ts";
import { createCommandPalette } from "../src/hub/command-palette.ts";
import { setLanguage, t } from "../src/i18n/i18n.ts";

installFakeDom();
document.visibilityState = "hidden";
document.addEventListener = () => {};
document.documentElement = { dataset: {} };
document.getElementById = (id) => document.body.querySelector(`#${id}`);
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
  ONBOARDING_PAGES,
  PILOT_PAGES,
  startHub,
  visibleSearchPages,
} = await import("../src/hub/shell.ts");
const ALL_PAGES = [
  ...FLOW_PAGES,
  ...NOTCH_PAGES,
  ...MAIL_PAGES,
  ...ASSISTANT_PAGES,
  ...PILOT_PAGES,
  ...ONBOARDING_PAGES,
];
const DOTTED_KEY_RE =
  /^(hub|flow|hooks|plugin|chat|phone|voice|shortcut|update|demo|settings|plan|claude-desktop|notes|alerts)\.[a-z0-9.-]+$/i;

function inLanguage(lang, fn) {
  setLanguage(lang);
  try {
    fn();
  } finally {
    setLanguage("en");
  }
}

test("SettingsSearch - words normalization and splitting", () => {
  assert.deepEqual(words("  Réglage   SON "), ["reglage", "son"]);
  assert.deepEqual(words("   "), []);
  assert.deepEqual(words("général"), ["general"]);
  assert.deepEqual(words("Türkçe Ayarlar"), ["turkce", "ayarlar"]);
  assert.deepEqual(words("Häufige Fragen"), ["haufige", "fragen"]);
});

test("SettingsSearch - match against box, title, and labels (Mac contract parity)", () => {
  const sound = {
    title: "Son",
    page: "Général",
    labels: ["Activer les sons", "Volume", "Ouvrir le dossier des sons"],
  };

  const m = (q) => match(words(q), sound.title, sound.page, sound.labels);

  // The box by its title or its page, whatever the accents and the case.
  assert.deepEqual(m("son"), { kind: "box" });
  assert.deepEqual(m("GENERAL"), { kind: "box" });
  assert.deepEqual(m("général son"), { kind: "box" });

  // A setting inside it.
  assert.deepEqual(m("volu"), { kind: "label", label: "Volume" });
  assert.deepEqual(m("dossier"), {
    kind: "label",
    label: "Ouvrir le dossier des sons",
  });

  // Every word somewhere; the label with most of them.
  assert.deepEqual(m("ouvrir dossier son"), {
    kind: "label",
    label: "Ouvrir le dossier des sons",
  });
  assert.deepEqual(m("volume general"), { kind: "label", label: "Volume" });

  // Not there.
  assert.equal(m("micro"), null);
  assert.equal(m("volume micro"), null, "every word must be found");
  assert.equal(m(""), null);
});

test("SettingsSearch - searchSettings searches entries across Flow, Notch and Mail", () => {
  const pageTitles = {
    dictation: "Dictation",
    flowsettings: "Settings",
    general: "General",
    agents: "Agents",
    mailOverview: "Overview",
    mailRules: "Rules",
    mailBanned: "Banned words",
    mailVIP: "VIP",
  };
  const getPageTitle = (p) => pageTitles[p] ?? p;

  // Search by box name
  const resKeys = searchSettings("keys", getPageTitle);
  assert.ok(resKeys.length > 0);
  assert.ok(resKeys.some((h) => h.entry.id === "flow.keys"));

  // Search by term inside box
  const resHandsfree = searchSettings("handsfree", getPageTitle);
  assert.ok(resHandsfree.length > 0);
  assert.ok(resHandsfree.some((h) => h.entry.id === "flow.keys"));

  // Search by sound in general
  const resSound = searchSettings("sound", getPageTitle);
  assert.ok(resSound.some((h) => h.entry.id === "general.sound"));

  // Search Mail entries
  const resMail = searchSettings("rules", getPageTitle);
  assert.ok(resMail.some((h) => h.entry.id === "mail.rules"));

  const resBanned = searchSettings("banned", getPageTitle);
  assert.ok(resBanned.some((h) => h.entry.id === "mail.banned"));

  // Empty query returns empty array
  assert.deepEqual(searchSettings("", getPageTitle), []);
  assert.deepEqual(searchSettings("   ", getPageTitle), []);

  // Unknown query returns empty array
  assert.deepEqual(
    searchSettings("nonexistentgibberishqueryxyz", getPageTitle),
    [],
  );
});

test("SettingsSearch - SETTINGS_ENTRIES integrity and completeness", () => {
  assert.ok(
    SETTINGS_ENTRIES.length >= 30,
    "must include complete set of hub settings",
  );
  const ids = new Set();
  for (const entry of SETTINGS_ENTRIES) {
    assert.ok(entry.id, "every entry must have an id");
    assert.ok(!ids.has(entry.id), `duplicate entry id: ${entry.id}`);
    ids.add(entry.id);
    assert.ok(entry.page, `entry ${entry.id} must define a page`);
    assert.ok(entry.title, `entry ${entry.id} must define a title`);
    assert.ok(
      Array.isArray(entry.terms),
      `entry ${entry.id} must define terms array`,
    );
  }
});

test("SettingsSearch - PAGE_SEARCH_META covers all 31 PageIds with zero raw dotted keys or Mac-only strings", () => {
  const allIds = ALL_PAGES.map((p) => p.id).sort();
  const metaIds = Object.keys(PAGE_SEARCH_META).sort();
  assert.deepEqual(metaIds, allIds, "PAGE_SEARCH_META must cover every PageId");
  assert.equal(allIds.length, 31, "Hub defines 31 pages");

  const forbiddenMacStrings = [
    "Launch at Mac startup",
    "Screen with the notch",
    "Main screen (menu bar)",
    "«\u202FOK Coucou\u202F» — voice wake word",
  ];

  for (const lang of ["en", "pt-BR"]) {
    inLanguage(lang, () => {
      for (const [pageId, meta] of Object.entries(PAGE_SEARCH_META)) {
        assert.ok(
          Array.isArray(meta.synonyms) && meta.synonyms.length > 0,
          `${pageId} must define bilingual synonyms`,
        );
        for (const section of meta.sections) {
          const title = t(section.title);
          assert.ok(
            !DOTTED_KEY_RE.test(section.title),
            `${pageId}/${section.id} raw dotted title key: ${section.title}`,
          );
          assert.ok(
            !DOTTED_KEY_RE.test(title),
            `${lang} ${pageId}/${section.id} rendered dotted title: ${title}`,
          );
          assert.ok(
            !forbiddenMacStrings.includes(section.title),
            `Mac-only title remained: ${section.title}`,
          );
          for (const term of section.terms) {
            const rendered = t(term);
            assert.ok(
              !DOTTED_KEY_RE.test(term),
              `${pageId}/${section.id} raw dotted term key: ${term}`,
            );
            assert.ok(
              !DOTTED_KEY_RE.test(rendered),
              `${lang} ${pageId}/${section.id} rendered dotted term: ${rendered}`,
            );
            assert.ok(
              !forbiddenMacStrings.includes(term),
              `Mac-only term remained: ${term}`,
            );
          }
        }
      }
    });
  }
});

test("SettingsSearch - claude and mail queries return localized Pages and Settings with zero dotted keys", () => {
  const getPageTitle = (id) =>
    ALL_PAGES.find((p) => p.id === id)?.title() ?? id;

  for (const lang of ["en", "pt-BR"]) {
    inLanguage(lang, () => {
      const pages = visibleSearchPages("windows", true);
      const visible = new Set(pages.map((p) => p.id));

      const claudeHits = searchSettings("claude", getPageTitle, {
        pages,
        visiblePages: visible,
        platform: "windows",
      });
      const claudePages = claudeHits
        .filter((h) => h.kind === "page")
        .map((h) => h.entry.page);
      const claudeSettingHits = claudeHits.filter((h) => h.kind === "setting");
      const claudeSettings = claudeSettingHits.map((h) => t(h.entry.title));
      assert.ok(
        claudePages.includes("agents"),
        `${lang}: claude should find agents page`,
      );
      assert.ok(
        claudePages.includes("chat"),
        `${lang}: claude should find chat page`,
      );
      assert.ok(claudeSettings.includes("Claude Code"));
      assert.ok(
        claudeSettingHits.some(
          (h) =>
            h.entry.id === "pills.main" &&
            h.entry.page === "pills" &&
            h.label === "Claude Desktop",
        ),
        `${lang}: claude should route Claude Desktop to pills.main`,
      );
      assert.ok(claudeSettings.includes(t("Anthropic API")));
      for (const hit of claudeHits) {
        const title =
          hit.kind === "page" ? hit.entry.title : t(hit.entry.title);
        assert.ok(
          !DOTTED_KEY_RE.test(title),
          `${lang}: dotted key leaked: ${title}`,
        );
        if (hit.label)
          assert.ok(
            !DOTTED_KEY_RE.test(hit.label),
            `${lang}: dotted label leaked: ${hit.label}`,
          );
      }

      for (const mailQuery of ["mail", "e-mail", "email"]) {
        const mailHits = searchSettings(mailQuery, getPageTitle, {
          pages,
          visiblePages: visible,
          platform: "windows",
        });
        const mailPageIds = mailHits
          .filter((h) => h.kind === "page")
          .map((h) => h.entry.page);
        assert.ok(
          mailPageIds.includes("mailOverview"),
          `${lang} (${mailQuery}): should find mailOverview`,
        );
        assert.ok(
          mailPageIds.includes("mailRules"),
          `${lang} (${mailQuery}): should find mailRules`,
        );
        assert.ok(
          mailPageIds.includes("mailBanned"),
          `${lang} (${mailQuery}): should find mailBanned`,
        );
        assert.ok(
          mailPageIds.includes("mailVIP"),
          `${lang} (${mailQuery}): should find mailVIP`,
        );
        for (const hit of mailHits) {
          const title =
            hit.kind === "page" ? hit.entry.title : t(hit.entry.title);
          assert.ok(
            !title.startsWith("hub.mail."),
            `${lang}: raw hub.mail.* leaked: ${title}`,
          );
        }
      }
    });
  }
});

test("SettingsSearch - all 11 previously omitted pages are discoverable in both English and Portuguese", () => {
  const getPageTitle = (id) =>
    ALL_PAGES.find((p) => p.id === id)?.title() ?? id;
  const queries = [
    ["tasks", "tarefas"],
    ["tasks", "tasks"],
    ["kanban", "kanban"],
    ["agenda", "agenda"],
    ["avisos", "avisos"],
    ["vigia", "vigia"],
    ["rotinas", "rotinas"],
    ["ajudantes", "ajudantes"],
    ["computador", "computador"],
    ["navegacaoWeb", "navegacao"],
    ["clima", "clima"],
    ["actionCards", "cartoes de acao"],
    ["shortcuts", "atalhos"],
  ];

  for (const lang of ["en", "pt-BR"]) {
    inLanguage(lang, () => {
      const pages = visibleSearchPages("windows", true);
      const visible = new Set(pages.map((p) => p.id));
      for (const [expectedPage, query] of queries) {
        const hits = searchSettings(query, getPageTitle, {
          pages,
          visiblePages: visible,
          platform: "windows",
        });
        assert.ok(
          hits.some((h) => h.kind === "page" && h.entry.page === expectedPage),
          `${lang}: query "${query}" should return page "${expectedPage}"`,
        );
      }
    });
  }
});

test("SettingsSearch - pilot filtering hides unavailable pages and includes Windows sections", () => {
  const getPageTitle = (id) =>
    ALL_PAGES.find((p) => p.id === id)?.title() ?? id;
  const winNoPilotPages = visibleSearchPages("windows", false);
  const winNoPilot = new Set(winNoPilotPages.map((p) => p.id));

  for (const hidden of PILOT_PAGES) {
    assert.ok(
      !winNoPilot.has(hidden.id),
      `Windows without pilot must hide ${hidden.id}`,
    );
  }

  assert.deepEqual(
    searchSettings("action cards", getPageTitle, {
      pages: winNoPilotPages,
      visiblePages: winNoPilot,
      platform: "windows",
    }),
    [],
  );

  // Windows-only section general.vitals is included on Windows.
  const windowsEntries = buildSettingsEntries("windows");
  assert.ok(windowsEntries.some((e) => e.id === "general.vitals"));

  // Windows without pilot hides actionCards, with pilot includes all 30 pages.
  assert.equal(winNoPilot.size, 29);
  assert.ok(!winNoPilot.has("actionCards"));
  const winPilot = new Set(
    visibleSearchPages("windows", true).map((p) => p.id),
  );
  assert.equal(winPilot.size, 30);
  assert.ok(winPilot.has("actionCards"));
});

test("CommandIndex - parses scope prefixes (>, #, @, /) and preserves explicit scope", () => {
  assert.deepEqual(parsePaletteQuery(">sync", "all"), {
    effectiveScope: "actions",
    prefix: ">",
    term: "sync",
  });
  assert.deepEqual(parsePaletteQuery("#proposta", "all"), {
    effectiveScope: "tasks",
    prefix: "#",
    term: "proposta",
  });
  assert.deepEqual(parsePaletteQuery("@reunião", "all"), {
    effectiveScope: "notes",
    prefix: "@",
    term: "reunião",
  });
  assert.deepEqual(parsePaletteQuery("/assinatura", "all"), {
    effectiveScope: "snippets",
    prefix: "/",
    term: "assinatura",
  });
  assert.deepEqual(parsePaletteQuery("proposta", "tasks"), {
    effectiveScope: "tasks",
    prefix: null,
    term: "proposta",
  });
});

test("CommandIndex - unified accent-insensitive search across actions, tasks, notes, snippets, pages, settings, and dictionary", async () => {
  const stored = new Map();
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => stored.get(k) ?? null,
    setItem: (k, v) => stored.set(k, v),
  };
  let clock = 1000;
  let loadCalls = 0;

  try {
    setLanguage("pt-BR");
    const winPages = visibleSearchPages("windows", false);
    const visible = new Set(winPages.map((p) => p.id));
    const index = createCommandIndex({
      getPages: () => winPages,
      getPageTitle: (id) => ALL_PAGES.find((p) => p.id === id)?.title() ?? id,
      getPageIcon: (id) =>
        ALL_PAGES.find((p) => p.id === id)?.icon ?? "sliders",
      getVisiblePages: () => visible,
      getPlatform: () => "windows",
      getDictationEnabled: () => false,
      ttlMs: 5000,
      now: () => clock,
      loadLocalData: async () => {
        loadCalls += 1;
        return {
          tasks: [
            {
              id: "t1",
              text: "Enviar proposta do trimestre",
              due: "Hoje · 16:00",
              due_date: "2026-12-13",
              due_time: "16:00",
              time_zone: "America/Sao_Paulo",
              alert_minutes: 0,
              priority: "normal",
              subtasks: [],
              recurrence: null,
              series_id: null,
              done: false,
              created_at: "2026-12-13T10:00:00Z",
              done_at: null,
              snoozed_until: null,
              version: 1,
              deleted_at: null,
            },
          ],
          notes: [
            {
              id: "n1",
              title: "Revisão da proposta comercial",
              titleEdited: true,
              start: Date.UTC(2026, 11, 12, 14, 0),
              status: "ready",
              speakers: [],
              lines: [],
              summary: "Alinhamento de escopo",
              keyPoints: [],
              todos: [],
              startLocal: "Ontem",
            },
          ],
          snippets: [
            {
              id: "s1",
              trigger: "/proposta",
              text: "Segue a proposta comercial atualizada.",
            },
          ],
          words: ["PropostaTecnica"],
          replacements: [{ id: "r1", from: "prop", to: "Proposta" }],
        };
      },
    });

    // First frame before async load still returns static actions & pages.
    const firstFrame = index.query("proposta", "all");
    assert.ok(firstFrame.some((g) => g.id === "actions"));
    assert.equal(index.isLoaded(), false);

    // On-demand local load populates tasks, notes, snippets, and dictionary.
    assert.equal(await index.ensureLoaded(), true);
    assert.equal(loadCalls, 1);

    // Repeated call within TTL reuses cache.
    clock += 1000;
    assert.equal(await index.ensureLoaded(), false);
    assert.equal(loadCalls, 1);

    // Accent-insensitive query ("revisao") finds note "Revisão da proposta comercial".
    const noteGroups = index.query("revisao", "all");
    assert.ok(
      noteGroups.some(
        (g) => g.id === "notes" && g.items.some((i) => i.itemId === "n1"),
      ),
    );

    // Unified query "proposta" returns actions, tasks, notes, snippets, and dictionary.
    const groups = index.query("proposta", "all");
    const ids = groups.map((g) => g.id);
    assert.ok(ids.includes("actions"));
    assert.ok(ids.includes("tasks"));
    assert.ok(ids.includes("notes"));
    assert.ok(ids.includes("snippets"));
    assert.ok(ids.includes("dictionary"));

    // Prefix "#" restricts to tasks only.
    const taskOnly = index.query("#proposta", "all");
    assert.deepEqual(
      taskOnly.map((g) => g.id),
      ["tasks"],
    );

    // Prefix "/" restricts to snippets only.
    const snippetOnly = index.query("/proposta", "all");
    assert.deepEqual(
      snippetOnly.map((g) => g.id),
      ["snippets"],
    );
    assert.equal(snippetOnly[0].items[0].mono, true);

    // Cache invalidation forces reload on next ensureLoaded().
    index.invalidate();
    assert.equal(await index.ensureLoaded(), true);
    assert.equal(loadCalls, 2);

    // Recent items persist to localStorage and appear on empty query.
    index.recordRecent(snippetOnly[0].items[0]);
    assert.equal(JSON.parse(stored.get(RECENT_ITEMS_KEY)).length, 1);
    const emptyGroups = index.query("", "all");
    assert.equal(emptyGroups[0].id, "recents");
    assert.equal(emptyGroups[0].items[0].id, "snippet.s1");
  } finally {
    setLanguage("en");
    globalThis.localStorage = prevStorage;
  }
});

test("CommandIndex - falls back gracefully when Tauri bridges return null in browser mode", async () => {
  const prevTauri = globalThis.__TAURI_INTERNALS__;
  globalThis.__TAURI_INTERNALS__ = undefined;
  try {
    setLanguage("pt-BR");
    const windowsPages = visibleSearchPages("windows", false);
    const visible = new Set(windowsPages.map((p) => p.id));
    const index = createCommandIndex({
      getPages: () => windowsPages,
      getPageTitle: (id) => ALL_PAGES.find((p) => p.id === id)?.title() ?? id,
      getPageIcon: (id) =>
        ALL_PAGES.find((p) => p.id === id)?.icon ?? "sliders",
      getVisiblePages: () => visible,
      getPlatform: () => "windows",
      getDictationEnabled: () => false,
    });

    await index.ensureLoaded();
    assert.equal(index.isLoaded(), true);

    // Static pages and actions remain searchable with zero errors.
    const groups = index.query("ditado", "all");
    assert.ok(groups.some((g) => g.id === "pages"));
    assert.ok(groups.some((g) => g.id === "actions"));
    assert.deepEqual(index.query("#qualquer", "all"), []);
  } finally {
    setLanguage("en");
    globalThis.__TAURI_INTERNALS__ = prevTauri;
  }
});

test("CommandIndex - defaultLoadLocalData invokes notes_list instead of notes_state", async () => {
  const prevTauri = globalThis.__TAURI_INTERNALS__;
  const invoked = [];
  globalThis.__TAURI_INTERNALS__ = {
    invoke: async (cmd) => {
      invoked.push(cmd);
      if (cmd === "tasks_state") return { items: [] };
      if (cmd === "notes_list") {
        return {
          notes: [
            {
              id: "n-sum-1",
              title: "Planejamento trimestral",
              start: Date.UTC(2026, 11, 10, 9, 0),
              startLocal: "10/12 09:00",
              status: "ready",
              summary: "Definir metas do trimestre",
              keyPoints: ["Foco em latência"],
              todos: [],
              review: "kept",
              commentCount: 2,
            },
          ],
          recording: null,
          working: [],
        };
      }
      if (cmd === "flow_snippets") return [];
      if (cmd === "flow_words") return { words: [], replacements: [] };
      return null;
    },
  };
  try {
    setLanguage("pt-BR");
    const pages = visibleSearchPages("windows", true);
    const visible = new Set(pages.map((p) => p.id));
    const index = createCommandIndex({
      getPages: () => pages,
      getPageTitle: (id) => ALL_PAGES.find((p) => p.id === id)?.title() ?? id,
      getPageIcon: (id) =>
        ALL_PAGES.find((p) => p.id === id)?.icon ?? "sliders",
      getVisiblePages: () => visible,
      getPlatform: () => "windows",
      getDictationEnabled: () => true,
    });

    await index.ensureLoaded();
    assert.ok(
      invoked.includes("notes_list"),
      "CommandIndex must invoke notes_list",
    );
    assert.ok(
      !invoked.includes("notes_state"),
      "CommandIndex must not invoke notes_state",
    );

    const hits = index.query("@latencia", "all");
    assert.equal(hits.length, 1);
    assert.equal(hits[0].items[0].itemId, "n-sum-1");
  } finally {
    setLanguage("en");
    globalThis.__TAURI_INTERNALS__ = prevTauri;
  }
});

test("CommandIndex - active tasks sort before done tasks and groups truncate at MAX_PER_GROUP (6)", async () => {
  const makeTask = (id, text, done) => ({
    id,
    text,
    due: null,
    due_date: null,
    due_time: null,
    time_zone: "America/Sao_Paulo",
    alert_minutes: 0,
    priority: "normal",
    subtasks: [],
    recurrence: null,
    series_id: null,
    done,
    created_at: "2026-12-13T10:00:00Z",
    done_at: done ? "2026-12-13T11:00:00Z" : null,
    snoozed_until: null,
    version: 1,
    deleted_at: null,
  });

  try {
    setLanguage("pt-BR");
    const winPages = visibleSearchPages("windows", false);
    const visible = new Set(winPages.map((p) => p.id));
    const index = createCommandIndex({
      getPages: () => winPages,
      getPageTitle: (id) => ALL_PAGES.find((p) => p.id === id)?.title() ?? id,
      getPageIcon: (id) =>
        ALL_PAGES.find((p) => p.id === id)?.icon ?? "sliders",
      getVisiblePages: () => visible,
      getPlatform: () => "windows",
      getDictationEnabled: () => false,
      loadLocalData: async () => ({
        tasks: [
          makeTask("done-1", "Relatório alfa 1", true),
          makeTask("done-2", "Relatório alfa 2", true),
          makeTask("active-1", "Relatório alfa 3", false),
          makeTask("active-2", "Relatório alfa 4", false),
          makeTask("active-3", "Relatório alfa 5", false),
          makeTask("active-4", "Relatório alfa 6", false),
          makeTask("active-5", "Relatório alfa 7", false),
          makeTask("done-3", "Relatório alfa 8", true),
        ],
        notes: Array.from({ length: 10 }, (_, i) => ({
          id: `n-${i}`,
          title: `Relatório nota ${i}`,
          titleEdited: true,
          start: Date.UTC(2026, 11, 12, 14, i),
          status: "ready",
          speakers: [],
          lines: [],
          summary: "Resumo",
          keyPoints: [],
          todos: [],
          startLocal: "Ontem",
        })),
        snippets: Array.from({ length: 10 }, (_, i) => ({
          id: `s-${i}`,
          trigger: `/relatorio${i}`,
          text: `Texto do relatório ${i}`,
        })),
        words: [
          "RelatórioA",
          "RelatórioB",
          "RelatórioC",
          "RelatórioD",
          "RelatórioE",
        ],
        replacements: [
          { id: "r1", from: "rel1", to: "Relatório Um" },
          { id: "r2", from: "rel2", to: "Relatório Dois" },
          { id: "r3", from: "rel3", to: "Relatório Três" },
        ],
      }),
    });

    await index.ensureLoaded();

    // Active tasks come first, then done tasks, truncated to 6.
    const taskGroup = index.query("#relatorio", "all")[0];
    assert.equal(taskGroup.items.length, 6);
    assert.deepEqual(
      taskGroup.items.map((item) => item.itemId),
      ["active-1", "active-2", "active-3", "active-4", "active-5", "done-1"],
    );

    // Empty term in tasks scope also respects active-first order and MAX_PER_GROUP.
    const allTasksGroup = index.query("", "tasks")[0];
    assert.equal(allTasksGroup.items.length, 6);
    assert.deepEqual(
      allTasksGroup.items.map((item) => item.itemId),
      ["active-1", "active-2", "active-3", "active-4", "active-5", "done-1"],
    );

    // Notes, snippets, and dictionary (5 words + 1 replacement) truncate to 6.
    const allGroups = index.query("relatorio", "all");
    const byId = new Map(allGroups.map((g) => [g.id, g.items]));
    assert.equal(byId.get("notes").length, 6);
    assert.equal(byId.get("snippets").length, 6);
    assert.equal(byId.get("dictionary").length, 6);
    assert.equal(byId.get("dictionary")[0].id, "dict.word.relatorioa");
    assert.equal(byId.get("dictionary")[5].id, "dict.rep.r1");
  } finally {
    setLanguage("en");
  }
});

test("CommandIndex - invalidate refreshes indexed snapshot and failed loader resets to empty", async () => {
  let phase = 0;
  try {
    setLanguage("pt-BR");
    const winPages = visibleSearchPages("windows", false);
    const visible = new Set(winPages.map((p) => p.id));
    const index = createCommandIndex({
      getPages: () => winPages,
      getPageTitle: (id) => ALL_PAGES.find((p) => p.id === id)?.title() ?? id,
      getPageIcon: (id) =>
        ALL_PAGES.find((p) => p.id === id)?.icon ?? "sliders",
      getVisiblePages: () => visible,
      getPlatform: () => "windows",
      getDictationEnabled: () => false,
      loadLocalData: async () => {
        phase += 1;
        if (phase === 1) {
          return {
            tasks: [],
            notes: [],
            snippets: [{ id: "s1", trigger: "/antigo", text: "Versão antiga" }],
            words: ["PalavraAntiga"],
            replacements: [],
          };
        }
        if (phase === 2) {
          return {
            tasks: [],
            notes: [],
            snippets: [{ id: "s2", trigger: "/novo", text: "Versão nova" }],
            words: ["PalavraNova"],
            replacements: [],
          };
        }
        throw new Error("bridge offline");
      },
    });

    assert.equal(await index.ensureLoaded(), true);
    assert.equal(index.query("/antigo", "all").length, 1);
    assert.equal(index.query("/novo", "all").length, 0);

    // invalidate() forces reload and rebuilds pre-normalized snapshot.
    index.invalidate();
    assert.equal(await index.ensureLoaded(), true);
    assert.equal(index.query("/antigo", "all").length, 0);
    assert.equal(index.query("/novo", "all")[0].items[0].itemId, "s2");
    assert.equal(
      index.query("palavranova", "all").find((g) => g.id === "dictionary")
        ?.items[0].id,
      "dict.word.palavranova",
    );

    // Failed loader resets indexed snapshot to empty arrays.
    index.invalidate();
    assert.equal(await index.ensureLoaded(), false);
    assert.deepEqual(index.query("/novo", "all"), []);
    assert.equal(
      index.query("palavranova", "all").find((g) => g.id === "dictionary"),
      undefined,
    );
  } finally {
    setLanguage("en");
  }
});

test("SettingsSearch - caches entries and visible pages per language and refreshes after setLanguage", () => {
  const getPageTitle = (id) =>
    ALL_PAGES.find((p) => p.id === id)?.title() ?? id;

  // buildSettingsEntries returns a stable cached array.
  assert.equal(
    buildSettingsEntries("windows"),
    buildSettingsEntries("windows"),
  );

  try {
    setLanguage("en");
    const enPages1 = visibleSearchPages("windows", false);
    const enPages2 = visibleSearchPages("windows", false);
    assert.equal(enPages1, enPages2, "same (platform, pilot, lang) is cached");

    const enHits = searchSettings("Shortcut", getPageTitle, {
      pages: enPages1,
      visiblePages: new Set(enPages1.map((p) => p.id)),
      platform: "windows",
    });
    assert.ok(
      enHits.some((h) => h.kind === "page" && h.entry.title === "Shortcuts"),
    );

    // Switching language invalidates visibleSearchPages and searchSettings caches.
    setLanguage("pt-BR");
    const ptPages = visibleSearchPages("windows", false);
    assert.notEqual(
      ptPages,
      enPages1,
      "language switch returns fresh localized page descriptors",
    );

    const ptHits = searchSettings("Atalhos", getPageTitle, {
      pages: ptPages,
      visiblePages: new Set(ptPages.map((p) => p.id)),
      platform: "windows",
    });
    assert.ok(
      ptHits.some((h) => h.kind === "page" && h.entry.page === "shortcuts"),
    );
  } finally {
    setLanguage("en");
  }
});

test("CommandIndex and SettingsSearch - caches avoid per-keystroke corpus and metadata re-normalization", async () => {
  const origNormalize = String.prototype.normalize;
  let normalizeCalls = 0;

  try {
    setLanguage("pt-BR");
    const pages = visibleSearchPages("windows", false);
    const visible = new Set(pages.map((p) => p.id));

    const index = createCommandIndex({
      getPages: () => visibleSearchPages("windows", false),
      getPageTitle: (id) => ALL_PAGES.find((p) => p.id === id)?.title() ?? id,
      getPageIcon: (id) =>
        ALL_PAGES.find((p) => p.id === id)?.icon ?? "sliders",
      getVisiblePages: () => visible,
      getPlatform: () => "windows",
      getDictationEnabled: () => true,
      loadLocalData: async () => ({
        tasks: Array.from({ length: 500 }, (_, i) => ({
          id: `t-${i}`,
          text: `Tarefa de revisão comercial ${i}`,
          due: null,
          due_date: null,
          due_time: null,
          time_zone: "America/Sao_Paulo",
          alert_minutes: 0,
          priority: "normal",
          subtasks: [],
          recurrence: null,
          series_id: null,
          done: i % 2 === 0,
          created_at: "2026-12-13T10:00:00Z",
          done_at: null,
          snoozed_until: null,
          version: 1,
          deleted_at: null,
        })),
        notes: Array.from({ length: 100 }, (_, i) => ({
          id: `n-${i}`,
          title: `Anotação técnica ${i}`,
          titleEdited: true,
          start: Date.UTC(2026, 11, 12, 14, 0),
          status: "ready",
          speakers: [],
          lines: [],
          summary: "Resumo",
          keyPoints: [],
          todos: [],
          startLocal: "Ontem",
        })),
        snippets: Array.from({ length: 50 }, (_, i) => ({
          id: `s-${i}`,
          trigger: `/modelo${i}`,
          text: `Conteúdo do modelo ${i}`,
        })),
        words: Array.from({ length: 200 }, (_, i) => `TermoEspecifico${i}`),
        replacements: [],
      }),
    });

    await index.ensureLoaded();
    // Warm up the searchSettings WeakMap caches with one query.
    index.query("revisao comercial", "all");

    String.prototype.normalize = function (...args) {
      normalizeCalls += 1;
      return origNormalize.apply(this, args);
    };

    const queries = [
      "revisao comercial",
      "anotacao tecnica",
      "modelo comercial",
      "termo inexistente",
      "ditado atalhos",
    ];
    for (const q of queries) {
      index.query(q, "all");
    }

    // Without pre-normalization and WeakMap caching, 5 queries over 850 records
    // plus pages & settings would invoke String.prototype.normalize > 5,000 times.
    // With caching, only query words, 3 static actions, and per-page titles normalize.
    assert.ok(
      normalizeCalls < 300,
      `expected < 300 normalize() calls across 5 queries, got ${normalizeCalls}`,
    );
  } finally {
    String.prototype.normalize = origNormalize;
    setLanguage("en");
  }
});

test("CommandIndex - indexes Open My Day, open Board cards (ACTIVE_COLUMNS only), and recent agent sessions", async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  try {
    setLanguage("pt-BR");
    const winPages = visibleSearchPages("windows", false);
    const visible = new Set(winPages.map((p) => p.id));
    const index = createCommandIndex({
      getPages: () => winPages,
      getPageTitle: (id) => ALL_PAGES.find((p) => p.id === id)?.title() ?? id,
      getPageIcon: (id) =>
        ALL_PAGES.find((p) => p.id === id)?.icon ?? "sliders",
      getVisiblePages: () => visible,
      getPlatform: () => "windows",
      getDictationEnabled: () => false,
      loadLocalData: async () => ({
        tasks: [],
        notes: [],
        snippets: [],
        words: [],
        replacements: [],
        boardCards: [
          {
            id: "card-open-1",
            kind: "conversa",
            column: "precisa",
            title: "Aprovar cronograma com Marina",
            group: false,
            summary: "Aguardando retorno sobre prazos",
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
          {
            id: "card-session-1",
            kind: "sessao",
            column: "afazer",
            title: "Codex · lumen-palette",
            group: false,
            summary: "Ajuste de acessibilidade na paleta",
            summaryParts: [],
            sources: [],
            draft: null,
            draftExpiresAt: null,
            receipt: null,
            lastTs: Date.now(),
            status: "ready",
            moveToken: "tok-2",
            mail: null,
          },
          {
            id: "card-done-1",
            kind: "conversa",
            column: "feito",
            title: "Aprovar cronograma arquivado",
            group: false,
            summary: "Ja finalizado",
            summaryParts: [],
            sources: [],
            draft: null,
            draftExpiresAt: null,
            receipt: null,
            lastTs: Date.now(),
            status: "ready",
            moveToken: "tok-3",
            mail: null,
          },
        ],
        sessions: [
          {
            sessionId: "sess-older",
            date: "2026-12-12",
            project: "lumen-docs",
            agent: "codex",
            state: "done",
            lastActiveAt: "2026-12-12T10:00:00Z",
          },
          {
            sessionId: "sess-newer",
            date: "2026-12-13",
            project: "lumen-hub",
            agent: "codex",
            state: "active",
            lastActiveAt: "2026-12-13T11:30:00Z",
          },
        ],
      }),
    });

    await index.ensureLoaded();

    // "meu dia" surfaces the Open My Day action.
    const myDayGroups = index.query("meu dia", "all");
    const actionsGroup = myDayGroups.find((g) => g.id === "actions");
    assert.ok(actionsGroup, 'query "meu dia" should return actions group');
    assert.ok(
      actionsGroup.items.some((i) => i.actionId === "open-meu-dia"),
      'query "meu dia" should include open-meu-dia action',
    );

    // Open board cards match; terminal "feito" cards are excluded.
    const boardGroups = index.query("cronograma", "all");
    const boardGroup = boardGroups.find((g) => g.id === "board");
    assert.ok(boardGroup, 'query "cronograma" should return board group');
    assert.deepEqual(
      boardGroup.items.map((i) => i.itemId),
      ["card-open-1"],
    );

    // "quadro" matches both open board cards (and not the finished one).
    const allBoard = index.query("quadro", "all").find((g) => g.id === "board");
    assert.ok(allBoard);
    assert.deepEqual(
      allBoard.items.map((i) => i.itemId),
      ["card-open-1", "card-session-1"],
    );

    // Recent sessions match "sessao" / project name and sort most recent first.
    const sessionGroups = index.query("sessao", "all");
    const sessionsGroup = sessionGroups.find((g) => g.id === "sessions");
    assert.ok(sessionsGroup, 'query "sessao" should return sessions group');
    assert.deepEqual(
      sessionsGroup.items.map((i) => i.itemId),
      ["sess-newer", "sess-older"],
    );
  } finally {
    setLanguage("en");
    globalThis.localStorage = prevStorage;
  }
});

test("CommandPalette - wires wireTablist with roving tabindex, aria-controls, arrow navigation, and executes new items", async () => {
  const prevStorage = globalThis.localStorage;
  const prevTauri = globalThis.__TAURI_INTERNALS__;
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  globalThis.__TAURI_INTERNALS__ = undefined;

  const navigations = [];
  const mount = document.createElement("div");
  document.body.append(mount);

  setLanguage("pt-BR");
  const winPages = visibleSearchPages("windows", false);
  const visible = new Set(winPages.map((p) => p.id));
  const index = createCommandIndex({
    getPages: () => winPages,
    getPageTitle: (id) => ALL_PAGES.find((p) => p.id === id)?.title() ?? id,
    getPageIcon: (id) => ALL_PAGES.find((p) => p.id === id)?.icon ?? "sliders",
    getVisiblePages: () => visible,
    getPlatform: () => "windows",
    getDictationEnabled: () => false,
    loadLocalData: async () => ({
      tasks: [],
      notes: [],
      snippets: [],
      words: [],
      replacements: [],
      boardCards: [
        {
          id: "card-42",
          kind: "conversa",
          column: "precisa",
          title: "Responder cliente Beta",
          group: false,
          summary: "Resumo",
          summaryParts: [],
          sources: [],
          draft: null,
          draftExpiresAt: null,
          receipt: null,
          lastTs: Date.now(),
          status: "ready",
          moveToken: "tok",
          mail: null,
        },
      ],
      sessions: [
        {
          sessionId: "sess-99",
          date: "2026-12-13",
          project: "orbit-sync",
          agent: "codex",
          state: "active",
          lastActiveAt: "2026-12-13T12:00:00Z",
        },
      ],
    }),
  });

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

    const tablist = mount.querySelector('[role="tablist"]');
    assert.ok(tablist, "palette must render role=tablist");

    const results = mount.querySelector("#hub-palette-results");
    assert.ok(results, "palette must render #hub-palette-results");
    assert.equal(
      results.getAttribute("role"),
      "listbox",
      "#hub-palette-results must preserve role=listbox",
    );

    const panel = mount.querySelector("#hub-palette-panel");
    assert.ok(panel, "palette must render #hub-palette-panel");
    assert.equal(
      panel.getAttribute("role"),
      "tabpanel",
      "#hub-palette-panel must expose role=tabpanel",
    );

    const tabs = mount.querySelectorAll('[role="tab"]');
    assert.equal(tabs.length, 6);
    assert.equal(tabs[0].id, "hub-palette-tab-all");
    assert.equal(tabs[1].id, "hub-palette-tab-actions");
    assert.equal(tabs[5].id, "hub-palette-tab-clipboard");
    for (const tab of tabs) {
      assert.equal(tab.getAttribute("aria-controls"), "hub-palette-panel");
    }
    assert.equal(tabs[0].getAttribute("tabindex"), "0");
    assert.equal(tabs[0].getAttribute("aria-selected"), "true");
    assert.equal(tabs[1].getAttribute("tabindex"), "-1");
    assert.equal(tabs[1].getAttribute("aria-selected"), "false");

    // ArrowRight moves selection & roving tabindex from "all" to "actions".
    tabs[0].fire("keydown", { key: "ArrowRight" });
    assert.equal(tabs[0].getAttribute("tabindex"), "-1");
    assert.equal(tabs[0].getAttribute("aria-selected"), "false");
    assert.equal(tabs[1].getAttribute("tabindex"), "0");
    assert.equal(tabs[1].getAttribute("aria-selected"), "true");

    // End jumps to the last tab ("clipboard"); Home jumps back to "all".
    tabs[1].fire("keydown", { key: "End" });
    assert.equal(tabs[5].getAttribute("tabindex"), "0");
    assert.equal(tabs[5].getAttribute("aria-selected"), "true");

    tabs[5].fire("keydown", { key: "Home" });
    assert.equal(tabs[0].getAttribute("tabindex"), "0");
    assert.equal(tabs[0].getAttribute("aria-selected"), "true");

    // Pressing Enter on a focused scope tab (or a child span inside it) must not intercept or execute a result.
    tabs[1].focus();
    const tabEnterEv = tabs[1].fire("keydown", { key: "Enter" });
    assert.equal(
      tabEnterEv.defaultPrevented,
      false,
      "Enter on a scope tab must not be prevented by the palette modal",
    );
    const tabChildEnterEv = tabs[1].children[0].fire("keydown", {
      key: "Enter",
    });
    assert.equal(
      tabChildEnterEv.defaultPrevented,
      false,
      "Enter on a child element inside a scope tab must not be prevented",
    );
    assert.equal(
      palette.isOpen(),
      true,
      "Enter on a scope tab must not execute a search result and close the palette",
    );
    assert.equal(navigations.length, 0);

    // Native button activation (click) on the scope tab selects that scope.
    tabs[1].fire("click");
    assert.equal(tabs[1].getAttribute("aria-selected"), "true");

    // Pressing Enter inside the search input still executes the active result.
    tabs[0].fire("click");
    const inputForEnter = mount.querySelector(".hub-palette-input");
    inputForEnter.value = "Responder cliente Beta";
    inputForEnter.fire("input");
    const inputEnterEv = inputForEnter.fire("keydown", { key: "Enter" });
    assert.equal(inputEnterEv.defaultPrevented, true);
    assert.equal(palette.isOpen(), false);
    assert.equal(navigations.length, 1);
    navigations.pop();

    // Reopen for the remaining execution checks.
    palette.open();
    await index.ensureLoaded();

    // Typing ">" syncs tablist to "actions".
    const tabsReopened = mount.querySelectorAll('[role="tab"]');
    const input = mount.querySelector(".hub-palette-input");
    input.value = ">meu dia";
    input.fire("input");
    assert.equal(tabsReopened[1].getAttribute("tabindex"), "0");
    assert.equal(tabsReopened[1].getAttribute("aria-selected"), "true");

    // Executing "open-meu-dia" closes palette without throwing outside Tauri.
    const rows = mount.querySelectorAll(".hub-palette-row");
    const myDayRow = rows.find((r) => r.textContent.includes(t("Open My Day")));
    assert.ok(myDayRow, "Open My Day row should be rendered");
    myDayRow.fire("click");
    assert.equal(palette.isOpen(), false);

    // Reopen and click board-card -> navigates to kanban with { cardId }.
    palette.open();
    await index.ensureLoaded();
    const input2 = mount.querySelector(".hub-palette-input");
    input2.value = "Responder cliente Beta";
    input2.fire("input");
    const cardRow = mount
      .querySelectorAll(".hub-palette-row")
      .find(
        (r) =>
          r.querySelector(".hub-palette-row-title")?.textContent ===
          "Responder cliente Beta",
      );
    assert.ok(cardRow, "board card row should be rendered");
    cardRow.fire("click");
    assert.deepEqual(navigations[0], {
      page: "kanban",
      anchor: undefined,
      target: { cardId: "card-42" },
    });

    // Reopen and click recent session -> navigates to insights.
    palette.open();
    await index.ensureLoaded();
    const input3 = mount.querySelector(".hub-palette-input");
    input3.value = "orbit-sync";
    input3.fire("input");
    const sessRow = mount
      .querySelectorAll(".hub-palette-row")
      .find(
        (r) =>
          r.querySelector(".hub-palette-row-title")?.textContent ===
          "orbit-sync",
      );
    assert.ok(sessRow, "recent session row should be rendered");
    sessRow.fire("click");
    assert.deepEqual(navigations[1], {
      page: "insights",
      anchor: undefined,
      target: undefined,
    });
  } finally {
    palette.destroy();
    mount.remove();
    setLanguage("en");
    globalThis.localStorage = prevStorage;
    globalThis.__TAURI_INTERNALS__ = prevTauri;
  }
});

test("CommandPalette - clipboard scope searches, copies via ClipboardBridge.copy, and never persists to localStorage", async () => {
  const prevStorage = globalThis.localStorage;
  const prevTauri = globalThis.__TAURI_INTERNALS__;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  const invoked = [];
  let clipboardSnapshot = [
    {
      id: 101,
      kind: "image",
      preview: "",
      snippet: "",
      chars: 0,
      lines: 0,
      thumb: "data:image/png;base64,AA==",
      width: 1280,
      height: 720,
      pinned: false,
      atMs: Date.now() - 120_000,
      sourceApp: "Figma",
      sourceAppId: "figma",
      files: [],
      persisted: false,
    },
    {
      id: 102,
      kind: "text",
      preview: "SELECT id, status FROM invoices WHERE paid = true",
      snippet: "SELECT id, status FROM invoices WHERE paid = true",
      chars: 49,
      lines: 1,
      thumb: "",
      width: 0,
      height: 0,
      pinned: true,
      atMs: Date.now() - 300_000,
      sourceApp: "VS Code",
      sourceAppId: "code",
      files: [],
      persisted: true,
    },
  ];

  globalThis.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args) => {
      invoked.push([cmd, args]);
      if (cmd === "clipboard_search") {
        return {
          enabled: true,
          items: [...clipboardSnapshot],
          totalMatches: clipboardSnapshot.length,
          totalItems: clipboardSnapshot.length,
          pinnedCount: 1,
          maxItems: 50,
        };
      }
      if (cmd === "clipboard_copy") {
        return true;
      }
      return null;
    },
  };

  setLanguage("pt-BR");
  assert.deepEqual(parsePaletteQuery(":invoices", "all"), {
    effectiveScope: "clipboard",
    prefix: ":",
    term: "invoices",
  });

  const mount = document.createElement("div");
  document.body.append(mount);
  const index = createCommandIndex({
    getPages: () => [
      {
        id: "tasks",
        title: "Tarefas",
        groupTitle: "Trabalho",
        keywords: [],
      },
    ],
    getPageTitle: (id) => id,
    getPageIcon: () => "sliders",
    getVisiblePages: () => new Set(["tasks"]),
    getPlatform: () => "windows",
    getDictationEnabled: () => true,
  });

  const palette = createCommandPalette({
    index,
    navigate: () => {},
    setPrefs: async () => {},
    getDictationEnabled: () => true,
    mountTarget: mount,
  });

  try {
    palette.open();
    await index.ensureLoaded();
    await new Promise((r) => setTimeout(r, 0));

    // Switch to clipboard scope tab.
    const clipboardTab = mount.querySelector("#hub-palette-tab-clipboard");
    assert.ok(clipboardTab, "clipboard scope tab must exist");
    clipboardTab.fire("click");

    const rows = mount.querySelectorAll(".hub-palette-row");
    assert.equal(rows.length, 2);
    assert.equal(
      rows[0].querySelector(".hub-palette-row-title")?.textContent,
      "Imagem · Figma",
    );
    assert.ok(
      rows[0].querySelector(".hub-palette-row-thumb"),
      "image clipboard item should render thumbnail",
    );
    assert.equal(
      rows[0].querySelector(".hub-palette-enter")?.textContent,
      "Enter · Copiar",
    );

    // Live invalidation while open reloads newly copied items.
    clipboardSnapshot = [
      {
        id: 103,
        kind: "text",
        preview: "https://docs.lumen.app/clipboard",
        snippet: "https://docs.lumen.app/clipboard",
        chars: 32,
        lines: 1,
        thumb: "",
        width: 0,
        height: 0,
        pinned: false,
        atMs: Date.now() - 5_000,
        sourceApp: "Chrome",
        sourceAppId: "chrome",
        files: [],
        persisted: true,
      },
      ...clipboardSnapshot,
    ];
    palette.invalidate();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(mount.querySelectorAll(".hub-palette-row").length, 3);

    // Pressing Enter copies the selected clipboard item and never writes it to localStorage.
    const scrim = mount.querySelector(".hub-palette-scrim");
    scrim.fire("keydown", { key: "Enter" });
    await new Promise((r) => setTimeout(r, 0));

    assert.ok(
      invoked.some(
        ([cmd, args]) => cmd === "clipboard_copy" && args.id === 103,
      ),
      "Enter on clipboard row must invoke clipboard_copy",
    );
    const savedRecents = store.get("lumen.palette.recent");
    assert.equal(
      savedRecents,
      undefined,
      "localStorage lumen.palette.recent must never store clipboard items",
    );
    assert.equal(
      index.getRecents().filter((r) => r.kind === "clipboard").length,
      0,
    );
  } finally {
    palette.destroy();
    mount.remove();
    setLanguage("en");
    globalThis.localStorage = prevStorage;
    globalThis.__TAURI_INTERNALS__ = prevTauri;
  }
});

test("SettingsSearch - every PAGE_SEARCH_META section has a matching DOM anchor and dead entries are removed", () => {
  const removedDeadIds = [
    "flow.ai",
    "general.demo",
    "general.hotkey",
    "agents.claude-desktop",
    "voice.language",
    "voice.history",
  ];
  const allSectionIds = Object.values(PAGE_SEARCH_META).flatMap((m) =>
    m.sections.map((s) => s.id),
  );
  for (const deadId of removedDeadIds) {
    assert.ok(
      !allSectionIds.includes(deadId),
      `stale section "${deadId}" must not exist in PAGE_SEARCH_META`,
    );
  }

  // Hotkey and Claude Desktop queries still resolve to valid relocated sections.
  const getPageTitle = (id) =>
    ALL_PAGES.find((p) => p.id === id)?.title() ?? id;
  const pages = visibleSearchPages("windows", true);
  const visible = new Set(pages.map((p) => p.id));

  for (const query of ["hotkey", "Show island with shortcut"]) {
    const hits = searchSettings(query, getPageTitle, {
      pages,
      visiblePages: visible,
      platform: "windows",
    });
    assert.ok(
      hits.some(
        (h) =>
          h.kind === "setting" &&
          h.entry.page === "shortcuts" &&
          h.entry.id === "shortcuts.global",
      ),
      `query "${query}" must resolve to shortcuts.global`,
    );
  }
  const claudeDesktopHits = searchSettings("Claude Desktop", getPageTitle, {
    pages,
    visiblePages: visible,
    platform: "windows",
  });
  assert.ok(
    claudeDesktopHits.some(
      (h) =>
        h.kind === "setting" &&
        h.entry.page === "pills" &&
        h.entry.id === "pills.main",
    ),
    'query "Claude Desktop" must resolve to pills.main',
  );

  // Map every PageId to the renderer source file(s) responsible for its DOM anchors.
  const PAGE_RENDERER_FILES = {
    dictation: ["../src/hub/pages/dictation.ts"],
    notes: ["../src/hub/pages/notes.ts"],
    tasks: ["../src/hub/pages/tasks.ts"],
    insights: ["../src/hub/pages/insights.ts"],
    dictionary: ["../src/hub/pages/words.ts"],
    snippets: ["../src/hub/pages/words.ts"],
    styles: ["../src/hub/pages/styles.ts"],
    flowsettings: ["../src/hub/pages/flowsettings.ts"],
    general: ["../src/settings/page-general.ts"],
    pills: ["../src/settings/page-pills.ts"],
    agents: ["../src/settings/page-agents.ts", "../src/settings/agents.ts"],
    chat: ["../src/settings/page-chat.ts"],
    integrations: ["../src/settings/page-integrations.ts"],
    phone: ["../src/settings/phone.ts"],
    voice: ["../src/hub/pages/voice.ts"],
    shortcuts: ["../src/settings/page-shortcuts.ts"],
    clima: ["../src/hub/pages/clima.ts"],
    mailOverview: ["../src/hub/pages/mail.ts"],
    mailRules: ["../src/hub/pages/mail.ts"],
    mailBanned: ["../src/hub/pages/mail.ts"],
    mailVIP: ["../src/hub/pages/mail.ts"],
    kanban: ["../src/hub/pages/kanban.ts"],
    agenda: ["../src/hub/pages/agenda.ts"],
    avisos: ["../src/hub/pages/avisos.ts"],
    vigia: ["../src/hub/pages/vigia.ts"],
    rotinas: ["../src/hub/pages/rotinas.ts"],
    ajudantes: ["../src/hub/pages/ajudantes.ts"],
    computador: ["../src/hub/pages/computador.ts"],
    navegacaoWeb: ["../src/hub/pages/navegacaoweb.ts"],
    actionCards: ["../src/hub/pages/actioncards.ts"],
    onboarding: ["../src/hub/pages/onboarding.ts"],
  };

  const DYNAMIC_AGENT_IDS = new Set([
    "agents.gemini",
    "agents.antigravity",
    "agents.codex",
    "agents.copilot",
    "agents.muse",
    "agents.opencode",
    "agents.amp",
    "agents.hermes",
  ]);

  const missing = [];
  for (const [pageId, meta] of Object.entries(PAGE_SEARCH_META)) {
    const files = PAGE_RENDERER_FILES[pageId];
    assert.ok(files, `PAGE_RENDERER_FILES must declare renderer for ${pageId}`);
    const combinedSource = files
      .map((rel) => readFileSync(new URL(rel, import.meta.url), "utf8"))
      .join("\n");

    for (const section of meta.sections) {
      if (DYNAMIC_AGENT_IDS.has(section.id)) {
        const hasDynamicPattern =
          /anchor:\s*`agents\.\$\{initial\.id\}`/.test(combinedSource) ||
          combinedSource.includes(`"${section.id}"`);
        if (!hasDynamicPattern) missing.push(`${pageId}:${section.id}`);
        continue;
      }
      const escaped = section.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const anchorPattern = new RegExp(
        `(?:anchor|anchorGroup|setAnchor)\\(\\s*"${escaped}"|\\.dataset\\.anchor\\s*=[^\\n]*"${escaped}"|"data-anchor"\\s*:\\s*"${escaped}"`,
      );
      if (!anchorPattern.test(combinedSource)) {
        missing.push(`${pageId}:${section.id}`);
      }
    }
  }
  assert.deepEqual(
    missing,
    [],
    `PAGE_SEARCH_META sections missing matching DOM anchors: ${missing.join(", ")}`,
  );
});

test("Hub navigation - show(page, targetAnchor) scrolls, glows, focuses, awaits Assistant reloads, and survives diagnostic redraws", async () => {
  const prevTauri = globalThis.__TAURI_INTERNALS__;
  const prevEventInternals = globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__;
  let releaseCompDiag;
  let releaseWebDiag;

  globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: () => {},
  };
  globalThis.__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    unregisterCallback: () => {},
    invoke: async (cmd) => {
      if (cmd.startsWith("plugin:event|")) return 1;
      if (cmd === "proativo_view") {
        await new Promise((r) => setTimeout(r, 5));
        return {
          avisos: [],
          held: [],
          promises: [],
          chats: [],
          rules: [],
          quietStart: 22,
          quietEnd: 8,
          isQuiet: false,
          autoPaused: false,
          defaultHours: 4,
          groupHours: 12,
          brain: "ok",
        };
      }
      if (cmd === "vigia_view") {
        await new Promise((r) => setTimeout(r, 5));
        return {
          summaryOn: false,
          summaryHour: 8,
          summaryMinute: 0,
          summaryDay: "",
          beforeOn: false,
          ownChat: false,
          vigias: [],
          chats: [],
          recent: [],
          latestSummary: null,
          recentAlerts: [],
          recentBefores: [],
          maxVigias: 12,
          minInterval: 1,
          maxInterval: 1440,
          defaults: { message: 5, mail: 5, ci: 10, taskToday: 30, quota: 15 },
          running: false,
        };
      }
      if (cmd === "rotinas_view") {
        await new Promise((r) => setTimeout(r, 5));
        return {
          rotinas: [],
          propostas: [],
          ferramentas: [],
          maxPassos: 20,
          maxNome: 40,
        };
      }
      if (cmd === "computador_config") {
        return {
          ligado: false,
          escopo: "lista",
          aprovacao: "cada",
          apps: [],
          shift_direito: false,
        };
      }
      if (cmd === "computador_diagnostico") {
        await new Promise((resolve) => (releaseCompDiag = resolve));
        return { estado: "pronto", versao: "1.0.0" };
      }
      if (cmd === "web_config") {
        return { ligado: false, dominios: [] };
      }
      if (cmd === "web_diagnostico") {
        await new Promise((resolve) => (releaseWebDiag = resolve));
        return { estado: "pronto", versao: "1.0.0", aberto: false };
      }
      if (cmd === "flow_status") {
        return {
          enabled: false,
          models: { whisper: { state: "missing" } },
          hasClaudeKey: false,
          prefs: { voice: false, voiceViaChat: false, voiceOutput: "system" },
        };
      }
      if (cmd === "flow_prefs") {
        return {
          voice: false,
          voiceViaChat: false,
          voiceOutput: "system",
          voiceGender: "female",
        };
      }
      return null;
    },
  };

  const { avisosPage } = await import("../src/hub/pages/avisos.ts");
  const { vigiaPage } = await import("../src/hub/pages/vigia.ts");
  const { rotinasPage } = await import("../src/hub/pages/rotinas.ts");
  const { computadorPage } = await import("../src/hub/pages/computador.ts");
  const { navegacaoWebPage } = await import("../src/hub/pages/navegacaoweb.ts");
  const { voicePage } = await import("../src/hub/pages/voice.ts");
  const { generalSection } = await import("../src/settings/page-general.ts");
  const { buildPillsPage } = await import("../src/settings/page-pills.ts");
  const { settingsState } = await import("../src/settings/context.ts");
  const { claudeSection } = await import("../src/settings/page-agents.ts");
  const { agentsSection } = await import("../src/settings/agents.ts");
  const { buildShortcutsPage } = await import(
    "../src/settings/page-shortcuts.ts"
  );

  const root = document.createElement("div");
  document.body.append(root);
  const scrolled = [];

  // Spy on scrollIntoView across created fake elements by patching prototype.
  const proto = Object.getPrototypeOf(root);
  const origScrollIntoView = proto.scrollIntoView;
  proto.scrollIntoView = function (opts) {
    scrolled.push({ anchor: this.dataset.anchor, opts });
  };

  try {
    const hub = await startHub(root, {
      version: "test",
      flowPages: {
        avisos: avisosPage,
        vigia: vigiaPage,
        rotinas: rotinasPage,
        computador: computadorPage,
        navegacaoWeb: navegacaoWebPage,
        voice: voicePage,
      },
      renderNotch: async (page, target) => {
        settingsState.root = target;
        if (page === "general") {
          target.append(generalSection([document.createElement("div")], []));
        } else if (page === "pills") {
          const build = await buildPillsPage(target);
          if (build) target.append(...build());
        } else if (page === "agents") {
          target.append(
            claudeSection({
              installed: false,
              planRelayInstalled: false,
              settingsPath: "",
              hookPath: "",
              hookReady: false,
            }),
            agentsSection([
              {
                id: "codex",
                name: "Codex",
                path: "/tmp/codex",
                installed: false,
                hookReady: true,
                approvals: false,
                note: "",
              },
            ]),
          );
        } else if (page === "shortcuts") {
          const build = await buildShortcutsPage(target);
          if (build) target.append(...build());
        }
      },
    });

    const cases = [
      ["general", "general.sound"],
      ["general", "general.vitals"],
      ["general", "general.language"],
      ["pills", "pills.main"],
      ["agents", "agents.claude"],
      ["agents", "agents.codex"],
      ["shortcuts", "shortcuts.global"],
      ["shortcuts", "shortcuts.island"],
      ["voice", "voice.wake"],
      ["voice", "voice.tts"],
      ["avisos", "avisos.quiet"],
      ["vigia", "vigia.summary"],
      ["rotinas", "rotinas.list"],
    ];

    for (const [page, anchorId] of cases) {
      scrolled.length = 0;
      await hub.navigate(page, undefined, anchorId);
      const targetEl = root.querySelector(`[data-anchor="${anchorId}"]`);
      assert.ok(targetEl, `${page}: must render [data-anchor="${anchorId}"]`);
      assert.equal(
        scrolled.at(-1)?.anchor,
        anchorId,
        `${page}: scrollIntoView must target ${anchorId}`,
      );
      assert.ok(
        targetEl.classList.contains("hub-card-glowing"),
        `${page}: ${anchorId} must receive .hub-card-glowing`,
      );
      assert.equal(
        document.activeElement,
        targetEl,
        `${page}: keyboard focus must move to ${anchorId}`,
      );
      if (
        anchorId === "avisos.quiet" ||
        anchorId === "vigia.summary" ||
        anchorId === "rotinas.list"
      ) {
        assert.ok(
          targetEl.childNodes.length > 0,
          `${page}: ${anchorId} must be populated before show() finishes`,
        );
      }
    }

    // Diagnostic redraws on computador and navegacaoWeb must preserve glow and focus on persistent box.
    scrolled.length = 0;
    await hub.navigate("computador", undefined, "computador.control");
    const compBox = root.querySelector('[data-anchor="computador.control"]');
    assert.ok(compBox?.classList.contains("hub-card-glowing"));
    assert.equal(document.activeElement, compBox);
    releaseCompDiag?.();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(
      compBox.classList.contains("hub-card-glowing"),
      "computador.control must keep .hub-card-glowing after diagnostico() redraw",
    );
    assert.equal(
      document.activeElement,
      compBox,
      "computador.control must keep focus after diagnostico() redraw",
    );

    scrolled.length = 0;
    await hub.navigate("navegacaoWeb", undefined, "navegacaoWeb.browser");
    const webBox = root.querySelector('[data-anchor="navegacaoWeb.browser"]');
    assert.ok(webBox?.classList.contains("hub-card-glowing"));
    assert.equal(document.activeElement, webBox);
    releaseWebDiag?.();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(
      webBox.classList.contains("hub-card-glowing"),
      "navegacaoWeb.browser must keep .hub-card-glowing after diagnostico() redraw",
    );
    assert.equal(
      document.activeElement,
      webBox,
      "navegacaoWeb.browser must keep focus after diagnostico() redraw",
    );
  } finally {
    proto.scrollIntoView = origScrollIntoView;
    root.remove();
    globalThis.__TAURI_INTERNALS__ = prevTauri;
    globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = prevEventInternals;
  }
});
