import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { installFakeDom } from "./fakedom.mjs";
import {
  DANGEROUS_DEEPLINK_SCHEMES,
  extractDeeplinkScheme,
  formatQuicklinkSubtitle,
  hasQueryPlaceholder,
  quicklinkHost,
  resolveQuicklinkTarget,
  validateQuicklinkDraft,
} from "../src/core/quicklinks.ts";
import { createCommandIndex } from "../src/hub/command-index.ts";
import { createCommandPalette } from "../src/hub/command-palette.ts";
import {
  QUICKLINKS_CHANGED_EVENT,
  quicklinksPage,
} from "../src/hub/pages/quicklinks.ts";
import { setLanguage } from "../src/i18n/i18n.ts";

installFakeDom();
document.visibilityState = "hidden";
document.addEventListener = () => {};
document.documentElement = { dataset: {} };
const windowListeners = new Map();
window.addEventListener = (type, fn) => {
  const list = windowListeners.get(type) ?? [];
  list.push(fn);
  windowListeners.set(type, list);
};
window.removeEventListener = (type, fn) => {
  const list = windowListeners.get(type);
  if (!list) return;
  const idx = list.indexOf(fn);
  if (idx >= 0) list.splice(idx, 1);
};
window.dispatchEvent = (ev) => {
  const list = windowListeners.get(ev.type) ?? [];
  for (const fn of [...list]) fn(ev);
  return true;
};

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
    if (url.endsWith(".css")) {
      return { format: "module", source: "", shortCircuit: true };
    }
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

const SAMPLE_QUICKLINKS = [
  {
    id: "ql-gh",
    name: "GitHub Issues",
    target: "https://github.com/playertwo1/lumen/issues?q={query}",
    kind: "url",
    alias: "gh",
    icon: "globe",
    createdAt: "2026-12-20T10:00:00Z",
    updatedAt: "2026-12-20T10:00:00Z",
  },
  {
    id: "ql-docs",
    name: "Documentação Rust",
    target: "https://doc.rust-lang.org/std/?search={query}",
    kind: "url",
    alias: "rs",
    icon: "globe",
    createdAt: "2026-12-20T10:05:00Z",
    updatedAt: "2026-12-20T10:05:00Z",
  },
  {
    id: "ql-folder",
    name: "Pasta Projetos",
    target: "C:\\Projects\\lumen",
    kind: "folder",
    alias: "proj",
    icon: "folder",
    createdAt: "2026-12-20T10:10:00Z",
    updatedAt: "2026-12-20T10:10:00Z",
  },
  {
    id: "ql-obsidian",
    name: "Vault Obsidian",
    target: "obsidian://open?vault=Lumen",
    kind: "deeplink",
    alias: "obs",
    icon: "link",
    createdAt: "2026-12-20T10:15:00Z",
    updatedAt: "2026-12-20T10:15:00Z",
  },
];

function createTestIndex(quicklinks = SAMPLE_QUICKLINKS, opts = {}) {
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
    loadLocalData: async () => ({
      tasks: [],
      notes: [],
      snippets: [],
      words: [],
      replacements: [],
      quicklinks: [...quicklinks],
    }),
  });
}

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function keyEvent(key, extra = {}) {
  let prevented = false;
  return {
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...extra,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {},
    stopImmediatePropagation() {},
    get defaultPrevented() {
      return prevented;
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Core pure helpers
// ---------------------------------------------------------------------------

test("quicklinks core - resolves {query} with URL encoding and formats subtitles", () => {
  assert.equal(
    hasQueryPlaceholder("https://github.com/search?q={query}"),
    true,
  );
  assert.equal(hasQueryPlaceholder("C:\\Projects\\lumen"), false);

  assert.equal(
    resolveQuicklinkTarget(
      "https://github.com/playertwo1/lumen/issues?q={query}",
      "memory leak & crash",
    ),
    "https://github.com/playertwo1/lumen/issues?q=memory%20leak%20%26%20crash",
  );
  assert.equal(
    resolveQuicklinkTarget("C:\\Projects\\lumen", "ignored"),
    "C:\\Projects\\lumen",
  );

  assert.equal(
    quicklinkHost(
      "https://github.com/playertwo1/lumen/issues?q={query}",
      "url",
    ),
    "github.com",
  );
  assert.equal(
    quicklinkHost("obsidian://open?vault=Lumen", "deeplink"),
    "obsidian://",
  );
  assert.equal(
    formatQuicklinkSubtitle(SAMPLE_QUICKLINKS[0]),
    "github.com · {query}",
  );
  assert.equal(
    formatQuicklinkSubtitle(SAMPLE_QUICKLINKS[2]),
    "C:\\Projects\\lumen · Pasta",
  );
});

test("quicklinks core - validates URLs, folders, aliases, and blocks dangerous deeplink schemes", () => {
  assert.equal(
    validateQuicklinkDraft({
      name: "GitHub Issues",
      target: "https://github.com/playertwo1/lumen/issues?q={query}",
      kind: "url",
      alias: "gh",
    }).valid,
    true,
  );

  assert.equal(
    validateQuicklinkDraft({
      name: "Pasta",
      target: "C:\\Projects\\lumen",
      kind: "folder",
      alias: "proj",
    }).valid,
    true,
  );

  // Relative or shell-injection folder paths are rejected
  assert.equal(
    validateQuicklinkDraft({
      name: "Pasta inválida",
      target: "relative\\path",
      kind: "folder",
    }).valid,
    false,
  );
  assert.equal(
    validateQuicklinkDraft({
      name: "Pasta com pipe",
      target: "C:\\Projects\\lumen | calc",
      kind: "folder",
    }).valid,
    false,
  );

  // Dangerous deeplink schemes are blocked
  for (const scheme of [
    "file",
    "ms-msdt",
    "search-ms",
    "javascript",
    "cmd",
    "powershell",
  ]) {
    assert.ok(DANGEROUS_DEEPLINK_SCHEMES.has(scheme));
    const res = validateQuicklinkDraft({
      name: "Perigoso",
      target: `${scheme}://payload`,
      kind: "deeplink",
    });
    assert.equal(res.valid, false, `scheme ${scheme} must be rejected`);
    assert.equal(res.field, "target");
  }

  // Safe custom deeplink is allowed
  assert.equal(
    extractDeeplinkScheme("obsidian://open?vault=Lumen"),
    "obsidian",
  );
  assert.equal(
    validateQuicklinkDraft({
      name: "Obsidian",
      target: "obsidian://open?vault=Lumen",
      kind: "deeplink",
    }).valid,
    true,
  );

  // Alias with spaces is rejected
  const aliasRes = validateQuicklinkDraft({
    name: "Teste",
    target: "https://example.com",
    kind: "url",
    alias: "meu atalho",
  });
  assert.equal(aliasRes.valid, false);
  assert.equal(aliasRes.field, "alias");
});

// ---------------------------------------------------------------------------
// 2. CommandIndex quicklinks scope, alias boost, and frecency
// ---------------------------------------------------------------------------

test("CommandIndex - supports '!' quicklinks scope, exact alias boost, host match, and frecency Top Hits", async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeStorage().storage;
  try {
    setLanguage("pt-BR");
    const now = Date.UTC(2026, 11, 20, 12, 0);
    const index = createTestIndex(SAMPLE_QUICKLINKS, { now: () => now });
    await index.ensureLoaded();

    // `!` prefix activates quicklinks scope
    const scoped = index.query("!", "all");
    const scopedItems = scoped.flatMap((g) => g.items);
    assert.ok(
      scopedItems.some((i) => i.id === "quicklink.ql-gh"),
      "quicklinks scope should list saved quicklinks",
    );
    assert.ok(
      scopedItems.some((i) => i.id === "action.create-quicklink"),
      "quicklinks scope should include Criar quicklink action",
    );

    // Exact alias 'gh' ranks GitHub Issues first
    const aliasGroups = index.query("gh", "all");
    const aliasItems = aliasGroups.flatMap((g) => g.items);
    assert.equal(aliasItems[0]?.id, "quicklink.ql-gh");

    // Host match ('rust-lang') finds Documentação Rust
    const hostItems = index.query("rust-lang", "all").flatMap((g) => g.items);
    assert.ok(hostItems.some((i) => i.id === "quicklink.ql-docs"));

    // Recording repeated usage promotes quicklink into Top Hits
    const ghItem = aliasItems[0];
    index.recordRecent(ghItem);
    index.recordRecent(ghItem);
    index.recordRecent(ghItem);
    const topGroups = index.query("github", "all");
    assert.equal(topGroups[0]?.id, "top-hits");
    assert.equal(topGroups[0]?.items[0]?.id, "quicklink.ql-gh");
  } finally {
    setLanguage("en");
    globalThis.localStorage = prevStorage;
  }
});

// ---------------------------------------------------------------------------
// 3. CommandPalette inline {query} prompt & Alt+Enter actions
// ---------------------------------------------------------------------------

test("CommandPalette - inline {query} prompt validates, previews, supports Escape, and launches open_quicklink", async () => {
  const prevStorage = globalThis.localStorage;
  const prevTauri = globalThis.__TAURI_INTERNALS__;
  globalThis.localStorage = makeStorage().storage;

  const invoked = [];
  globalThis.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args) => {
      invoked.push({ cmd, args });
      if (cmd === "open_quicklink") {
        return {
          id: args.id,
          kind: "url",
          resolvedTarget: `https://github.com/playertwo1/lumen/issues?q=${encodeURIComponent(args.query ?? "")}`,
        };
      }
      return true;
    },
  };

  const mount = document.createElement("div");
  document.body.append(mount);
  setLanguage("pt-BR");

  try {
    const index = createTestIndex();
    await index.ensureLoaded();
    const palette = createCommandPalette({
      index,
      navigate: () => {},
      setPrefs: async () => {},
      getDictationEnabled: () => false,
      mountTarget: mount,
    });

    palette.open();
    await flushMicrotasks();

    const searchInput = mount.querySelector(".hub-palette-input");
    assert.ok(searchInput, "search input should render");
    searchInput.value = "!gh";
    searchInput.fire("input");

    // Press Enter on GitHub Issues ({query}) -> enters inline argument prompt without calling IPC
    searchInput.fire("keydown", keyEvent("Enter"));
    await flushMicrotasks();

    assert.equal(
      invoked.filter((x) => x.cmd === "open_quicklink").length,
      0,
      "should not launch before query is provided",
    );

    const argBadge = mount.querySelector(".hub-palette-arg-badge");
    const argPreview = mount.querySelector(".hub-palette-arg-preview");
    const argPreviewText = mount.querySelector(".hub-palette-arg-preview-text");
    assert.ok(
      argBadge && argBadge.hidden === false,
      "arg badge should be visible",
    );
    assert.ok(
      argPreview && argPreview.hidden === false,
      "live URL preview should be visible",
    );

    // Submitting empty query triggers inline validation error and stays open
    searchInput.value = "   ";
    searchInput.fire("keydown", keyEvent("Enter"));
    await flushMicrotasks();
    const argError = mount.querySelector(".hub-palette-arg-error");
    assert.ok(
      argError && argError.textContent.trim().length > 0,
      "empty query should show inline error",
    );
    assert.equal(invoked.filter((x) => x.cmd === "open_quicklink").length, 0);

    // Typing updates live resolved preview
    searchInput.value = "memory leak";
    searchInput.fire("input");
    assert.ok(
      argPreviewText.textContent.includes(
        "https://github.com/playertwo1/lumen/issues?q=memory%20leak",
      ),
      `preview should show encoded URL, got: ${argPreviewText.textContent}`,
    );

    // Escape returns to search mode without closing palette
    searchInput.fire("keydown", keyEvent("Escape"));
    await flushMicrotasks();
    assert.equal(
      palette.isOpen(),
      true,
      "Escape from arg prompt should keep palette open",
    );
    assert.equal(
      argPreview.hidden,
      true,
      "arg preview should be hidden after Escape",
    );

    // Tab also enters inline argument prompt
    searchInput.fire("keydown", keyEvent("Tab"));
    await flushMicrotasks();
    assert.equal(
      argPreview.hidden,
      false,
      "Tab should enter inline arg prompt for {query} quicklink",
    );

    // Enter with valid query invokes open_quicklink and closes palette
    searchInput.value = "memory leak";
    searchInput.fire("input");
    searchInput.fire("keydown", keyEvent("Enter"));
    await flushMicrotasks();

    const openCalls = invoked.filter((x) => x.cmd === "open_quicklink");
    assert.equal(openCalls.length, 1);
    assert.deepEqual(openCalls[0].args, { id: "ql-gh", query: "memory leak" });
    assert.equal(
      palette.isOpen(),
      false,
      "palette should close after successful launch",
    );
  } finally {
    mount.remove();
    setLanguage("en");
    globalThis.localStorage = prevStorage;
    globalThis.__TAURI_INTERNALS__ = prevTauri;
  }
});

test("CommandPalette - Alt+Enter exposes quicklink secondary actions (copy, edit, delete) and surfaces launch errors inline", async () => {
  const prevStorage = globalThis.localStorage;
  const prevTauri = globalThis.__TAURI_INTERNALS__;
  globalThis.localStorage = makeStorage().storage;

  const invoked = [];
  const navigated = [];
  globalThis.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args) => {
      invoked.push({ cmd, args });
      if (cmd === "open_quicklink") {
        throw new Error("A pasta configurada não existe.");
      }
      return true;
    },
  };

  const mount = document.createElement("div");
  document.body.append(mount);
  setLanguage("pt-BR");

  try {
    const index = createTestIndex();
    await index.ensureLoaded();
    const palette = createCommandPalette({
      index,
      navigate: (page, anchor, target) =>
        navigated.push({ page, anchor, target }),
      setPrefs: async () => {},
      getDictationEnabled: () => false,
      mountTarget: mount,
    });

    palette.open();
    await flushMicrotasks();

    const searchInput = mount.querySelector(".hub-palette-input");
    searchInput.value = "!proj";
    searchInput.fire("input");

    // Launch folder quicklink that fails -> palette stays open and shows inline error
    searchInput.fire("keydown", keyEvent("Enter"));
    await flushMicrotasks();
    assert.equal(
      palette.isOpen(),
      true,
      "palette must stay open when launch fails",
    );
    const statusBanner = mount.querySelector(".hub-palette-arg-error");
    assert.ok(
      statusBanner?.textContent.includes("A pasta configurada não existe."),
      "inline error banner should surface backend error message",
    );

    // Alt+Enter opens secondary actions for the quicklink
    searchInput.fire("keydown", keyEvent("Enter", { altKey: true }));
    await flushMicrotasks();
    const actionButtons = Array.from(
      mount.querySelectorAll(".hub-palette-action-item"),
    );
    const labels = actionButtons.map((b) => b.textContent.trim());
    assert.ok(labels.some((l) => l.includes("Abrir")));
    assert.ok(labels.some((l) => l.includes("Copiar destino")));
    assert.ok(labels.some((l) => l.includes("Editar quicklink")));
    assert.ok(labels.some((l) => l.includes("Excluir quicklink")));

    // Clicking "Editar quicklink" navigates to quicklinks page with editQuicklinkId
    const editBtn = actionButtons.find((b) =>
      b.textContent.includes("Editar quicklink"),
    );
    editBtn.fire("click");
    await flushMicrotasks();
    assert.equal(navigated.length, 1);
    assert.equal(navigated[0].page, "quicklinks");
    assert.deepEqual(navigated[0].target, {
      quicklinkId: "ql-folder",
      quicklinkMode: "edit",
    });

    // Reopen and trigger "Excluir quicklink"
    palette.open();
    await flushMicrotasks();
    const searchInput2 = mount.querySelector(".hub-palette-input");
    searchInput2.value = "!proj";
    searchInput2.fire("input");
    searchInput2.fire("keydown", keyEvent("Enter", { altKey: true }));
    await flushMicrotasks();
    const deleteBtn = Array.from(
      mount.querySelectorAll(".hub-palette-action-item"),
    ).find((b) => b.textContent.includes("Excluir quicklink"));
    deleteBtn.fire("click");
    await flushMicrotasks();

    const deleteCalls = invoked.filter((x) => x.cmd === "delete_quicklink");
    assert.equal(deleteCalls.length, 1);
    assert.deepEqual(deleteCalls[0].args, { id: "ql-folder" });
  } finally {
    mount.remove();
    setLanguage("en");
    globalThis.localStorage = prevStorage;
    globalThis.__TAURI_INTERNALS__ = prevTauri;
  }
});

// ---------------------------------------------------------------------------
// 4. Hub Quicklinks manager page
// ---------------------------------------------------------------------------

test("Hub quicklinksPage - creates, previews {query}, validates, filters, edits, and deletes quicklinks", async () => {
  const prevTauri = globalThis.__TAURI_INTERNALS__;
  let store = SAMPLE_QUICKLINKS.map((q) => ({ ...q }));
  let changedEvents = 0;
  const onChanged = () => {
    changedEvents += 1;
  };
  window.addEventListener(QUICKLINKS_CHANGED_EVENT, onChanged);

  globalThis.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args) => {
      if (cmd === "list_quicklinks") return store.map((q) => ({ ...q }));
      if (cmd === "save_quicklink") {
        const input = args.input;
        const id = input.id || `ql-new-${store.length + 1}`;
        const saved = {
          id,
          name: input.name,
          target: input.target,
          kind: input.kind,
          alias: input.alias ?? null,
          icon: input.icon ?? null,
          createdAt: "2026-12-20T12:00:00Z",
          updatedAt: "2026-12-20T12:00:00Z",
        };
        const idx = store.findIndex((q) => q.id === id);
        if (idx >= 0) store[idx] = saved;
        else store.push(saved);
        return saved;
      }
      if (cmd === "delete_quicklink") {
        const before = store.length;
        store = store.filter((q) => q.id !== args.id);
        return store.length < before;
      }
      return true;
    },
  };

  const page = document.createElement("div");
  document.body.append(page);
  setLanguage("pt-BR");

  try {
    await quicklinksPage(page, {
      prefs: {},
      setPrefs: async () => {},
      navigate: () => {},
      hero: () => document.createElement("div"),
      consumeNavigationTarget: () => null,
    });

    // Initial list renders all 4 sample quicklinks
    assert.equal(page.querySelectorAll(".hub-ql-row").length, 4);

    // Filter by kind = folder -> 1 item
    const kindFilter = page.querySelector("#hub-ql-filter-kind");
    kindFilter.value = "folder";
    kindFilter.fire("change");
    assert.equal(page.querySelectorAll(".hub-ql-row").length, 1);

    // Reset filter
    kindFilter.value = "all";
    kindFilter.fire("change");
    assert.equal(page.querySelectorAll(".hub-ql-row").length, 4);

    // Live {query} preview updates when target contains {query}
    const nameInput = page.querySelector("#hub-ql-name");
    const targetInput = page.querySelector("#hub-ql-target");
    const aliasInput = page.querySelector("#hub-ql-alias");
    const previewBox = page.querySelector(".hub-ql-preview");
    const previewCode = page.querySelector(".hub-ql-preview-code");

    targetInput.value = "https://crates.io/search?q={query}";
    targetInput.fire("input");
    assert.equal(previewBox.hidden, false);
    assert.ok(
      previewCode.textContent.includes(
        "https://crates.io/search?q=memory%20leak",
      ),
    );

    // Invalid submission (missing name) shows inline error and does not save
    const saveBtn = Array.from(page.querySelectorAll("button")).find((b) =>
      b.textContent.includes("Salvar quicklink"),
    );
    nameInput.value = "";
    saveBtn.fire("click");
    await flushMicrotasks();
    assert.equal(store.length, 4, "invalid draft must not be persisted");

    // Valid submission saves quicklink and fires lumen:quicklinks-changed
    nameInput.value = "Crates.io";
    aliasInput.value = "crates";
    saveBtn.fire("click");
    await flushMicrotasks();

    assert.equal(store.length, 5);
    assert.equal(changedEvents, 1);
    assert.equal(page.querySelectorAll(".hub-ql-row").length, 5);

    // Delete button removes quicklink and fires lumen:quicklinks-changed
    const deleteButtons = Array.from(page.querySelectorAll("button")).filter(
      (b) => b.textContent.trim() === "Excluir",
    );
    deleteButtons[0].fire("click");
    await flushMicrotasks();

    assert.equal(store.length, 4);
    assert.equal(changedEvents, 2);
  } finally {
    window.removeEventListener(QUICKLINKS_CHANGED_EVENT, onChanged);
    page.remove();
    setLanguage("en");
    globalThis.__TAURI_INTERNALS__ = prevTauri;
  }
});
