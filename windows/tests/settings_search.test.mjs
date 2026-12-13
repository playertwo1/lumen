import test from "node:test";
import assert from "node:assert/strict";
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
import { setLanguage, t } from "../src/i18n/i18n.ts";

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

test("SettingsSearch - PAGE_SEARCH_META covers all 30 PageIds with zero raw dotted keys or Mac-only strings", () => {
  const allIds = ALL_PAGES.map((p) => p.id).sort();
  const metaIds = Object.keys(PAGE_SEARCH_META).sort();
  assert.deepEqual(metaIds, allIds, "PAGE_SEARCH_META must cover every PageId");
  assert.equal(allIds.length, 30, "Hub defines 30 pages");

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
      const claudeSettings = claudeHits
        .filter((h) => h.kind === "setting")
        .map((h) => t(h.entry.title));
      assert.ok(
        claudePages.includes("agents"),
        `${lang}: claude should find agents page`,
      );
      assert.ok(
        claudePages.includes("chat"),
        `${lang}: claude should find chat page`,
      );
      assert.ok(claudeSettings.includes("Claude Code"));
      assert.ok(claudeSettings.includes("Claude Desktop"));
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

test("SettingsSearch - platform and pilot filtering hides unavailable pages and sections", () => {
  const getPageTitle = (id) =>
    ALL_PAGES.find((p) => p.id === id)?.title() ?? id;
  const linuxPages = visibleSearchPages("linux", false);
  const linuxVisible = new Set(linuxPages.map((p) => p.id));

  for (const hidden of [...MAIL_PAGES, ...ASSISTANT_PAGES, ...PILOT_PAGES]) {
    assert.ok(
      !linuxVisible.has(hidden.id),
      `Linux without pilot must hide ${hidden.id}`,
    );
  }

  assert.deepEqual(
    searchSettings("mail", getPageTitle, {
      pages: linuxPages,
      visiblePages: linuxVisible,
      platform: "linux",
    }),
    [],
  );
  assert.deepEqual(
    searchSettings("kanban", getPageTitle, {
      pages: linuxPages,
      visiblePages: linuxVisible,
      platform: "linux",
    }),
    [],
  );
  assert.deepEqual(
    searchSettings("action cards", getPageTitle, {
      pages: linuxPages,
      visiblePages: linuxVisible,
      platform: "linux",
    }),
    [],
  );

  // Windows-only section general.vitals is excluded on Linux, included on Windows.
  const linuxEntries = buildSettingsEntries("linux");
  const windowsEntries = buildSettingsEntries("windows");
  assert.ok(!linuxEntries.some((e) => e.id === "general.vitals"));
  assert.ok(windowsEntries.some((e) => e.id === "general.vitals"));

  // Windows without pilot hides actionCards, with pilot includes all 30 pages.
  const winNoPilot = new Set(
    visibleSearchPages("windows", false).map((p) => p.id),
  );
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
    const linuxPages = visibleSearchPages("linux", false);
    const visible = new Set(linuxPages.map((p) => p.id));
    const index = createCommandIndex({
      getPages: () => linuxPages,
      getPageTitle: (id) => ALL_PAGES.find((p) => p.id === id)?.title() ?? id,
      getPageIcon: (id) =>
        ALL_PAGES.find((p) => p.id === id)?.icon ?? "sliders",
      getVisiblePages: () => visible,
      getPlatform: () => "linux",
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
