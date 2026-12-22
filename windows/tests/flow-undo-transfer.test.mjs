import { test } from "node:test";
import assert from "node:assert/strict";
import { tick as flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, internals, sent } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
window.addEventListener = () => {};
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
const proto = Object.getPrototypeOf(root());
proto.disabled = false;
proto.querySelectorAll = function (selector) {
  const tags = selector.split(",").map((tag) => tag.trim().toUpperCase());
  return [...this.walk()].filter((el) => tags.includes(el.tagName));
};
const originalQuerySelector = proto.querySelector;
proto.querySelector = function (selector) {
  return selector.startsWith(".") ||
    selector.startsWith("#") ||
    selector.startsWith("[")
    ? originalQuerySelector.call(this, selector)
    : (this.find(selector)[0] ?? null);
};

const { dictionaryPage, snippetsPage } = await import(
  "../src/hub/pages/words.ts"
);
const { stylesPage } = await import("../src/hub/pages/styles.ts");
const { dictationPage } = await import("../src/hub/pages/dictation.ts");
const { createPageSave, undoBanner } = await import("../src/hub/save.ts");

const originalInvoke = internals.invoke;
const findButton = (page, name) =>
  page
    .find("button")
    .find(
      (b) =>
        b.textContent.trim() === name || b.getAttribute("aria-label") === name,
    );

function makeHero() {
  return (_page, _title, _subtitle, actions = []) => {
    const el = root();
    el.append(...actions);
    return el;
  };
}

test("undoBanner auto-dismisses after timeout and supports manual dismiss", async () => {
  const page = root();
  const banner = undoBanner(page, { timeoutMs: 25 });
  let undone = false;
  banner.show("Palavra «Supabase» removida.", () => {
    undone = true;
    return true;
  });
  assert.equal(banner.el.hidden, false);
  assert.equal(banner.el.getAttribute("role"), "status");
  assert.match(banner.el.textContent, /Supabase/);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(banner.el.hidden, true);
  assert.equal(undone, false);

  banner.show("Outro item removido.", () => {
    undone = true;
    return true;
  });
  assert.equal(banner.el.hidden, false);
  findButton(page, "Fechar aviso").fire("click");
  assert.equal(banner.el.hidden, true);
  assert.equal(undone, false);
});

test("deleting a word or replacement shows Undo banner and clicking Desfazer restores in place", async (t) => {
  calls.length = 0;
  const data = {
    words: ["Coucou", "Supabase", "Tauri"],
    replacements: [
      { id: "r1", from: "cloud code", to: "Claude Code" },
      { id: "r2", from: "super base", to: "Supabase" },
    ],
  };
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_words") return structuredClone(data);
    if (cmd === "flow_set_words") {
      data.words = structuredClone(args.words.words);
      data.replacements = structuredClone(args.words.replacements);
      return;
    }
    return fallback;
  });

  const page = root();
  await dictionaryPage(page, {
    hero: makeHero(),
    status: { prefs: { cleanup: true, defaultStyle: "natural" } },
    refresh: async () => ({}),
    setPrefs: async () => {},
  });
  await flush();

  // Delete middle word "Supabase"
  const chipRemoveBtns = page.querySelector(".hub-chips").find("button");
  chipRemoveBtns[1].fire("click");
  await flush();
  assert.deepEqual(data.words, ["Coucou", "Tauri"]);
  const banner = page.querySelector(".hub-undo-banner");
  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /Palavra «Supabase» removida/);

  // Click Desfazer -> restored at index 1
  findButton(page, "Desfazer").fire("click");
  await flush();
  assert.deepEqual(data.words, ["Coucou", "Supabase", "Tauri"]);
  assert.equal(banner.hidden, true);

  // Delete first replacement
  const deleteButtons = page.find("button").filter((b) => {
    const label = b.getAttribute("aria-label") ?? "";
    return (
      label === "Delete" ||
      label === "Excluir" ||
      label.startsWith("Delete: ") ||
      label.startsWith("Excluir: ")
    );
  });
  const replDelete = deleteButtons.at(-2);
  replDelete.fire("click");
  await flush();
  assert.equal(data.replacements.length, 1);
  assert.match(banner.textContent, /Substituição «cloud code» removida/);

  findButton(page, "Desfazer").fire("click");
  await flush();
  assert.equal(data.replacements.length, 2);
  assert.equal(data.replacements[0].from, "cloud code");
});

test("deleting a snippet or style shows Undo banner and restores on Desfazer", async (t) => {
  calls.length = 0;
  let snippets = [
    { id: "s1", trigger: "sig", text: "Abraços", mode: "inside" },
    { id: "s2", trigger: "cal", text: "https://cal.example", mode: "exact" },
  ];
  let styles = [
    { id: "slack", name: "Slack", style: "natural" },
    { id: "code", name: "VS Code", style: "verbatim" },
  ];
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_snippets") return structuredClone(snippets);
    if (cmd === "flow_set_snippets") {
      snippets = structuredClone(args.snippets);
      return;
    }
    if (cmd === "flow_styles") return structuredClone(styles);
    if (cmd === "flow_set_styles") {
      styles = structuredClone(args.styles);
      return;
    }
    if (cmd === "flow_running_apps") return [];
    return fallback;
  });

  const sPage = root();
  await snippetsPage(sPage, {
    hero: makeHero(),
    status: { prefs: {} },
    refresh: async () => ({}),
    setPrefs: async () => {},
  });
  await flush();
  const sDel = sPage.find("button").find((b) => {
    const label = b.getAttribute("aria-label") ?? "";
    return (
      label === "Delete" ||
      label === "Excluir" ||
      label.startsWith("Delete: ") ||
      label.startsWith("Excluir: ")
    );
  });
  sDel.fire("click");
  await flush();
  assert.equal(snippets.length, 1);
  assert.match(sPage.querySelector(".hub-undo-banner").textContent, /sig/);
  findButton(sPage, "Desfazer").fire("click");
  await flush();
  assert.equal(snippets.length, 2);
  assert.equal(snippets[0].id, "s1");

  const stPage = root();
  const stStatus = { prefs: { cleanup: true, defaultStyle: "natural" } };
  await stylesPage(stPage, {
    hero: makeHero(),
    status: stStatus,
    refresh: async () => stStatus,
    setPrefs: async () => {},
  });
  await flush();
  const stDel = stPage
    .find("button")
    .find(
      (b) =>
        b.getAttribute("aria-label") === "Delete" ||
        b.getAttribute("aria-label") === "Excluir",
    );
  stDel.fire("click");
  await flush();
  assert.equal(styles.length, 1);
  assert.match(stPage.querySelector(".hub-undo-banner").textContent, /Slack/);
  findButton(stPage, "Desfazer").fire("click");
  await flush();
  assert.equal(styles.length, 2);
  assert.equal(styles[0].id, "slack");
});

test("deleting a dictation history entry shows Undo banner and calls flow_restore_entry on Desfazer", async (t) => {
  calls.length = 0;
  const e1 = {
    id: "e1",
    date: 2000,
    text: "Mais recente",
    app: "Slack",
    words: 2,
    seconds: 1,
  };
  const e2 = {
    id: "e2",
    date: 1000,
    text: "Mais antigo",
    app: "Mail",
    words: 2,
    seconds: 1,
  };
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_history") return [e1, e2];
    if (cmd === "flow_delete" || cmd === "flow_restore_entry") return;
    return fallback;
  });

  const page = root();
  const status = {
    prefs: { enabled: true, key: "right_ctrl", keepDays: 30, mic: "" },
    models: { whisper: { state: "ready" }, whisperMb: 1066 },
    mics: [],
    keys: "ok",
    platform: "windows",
  };
  const ctx = {
    hero: makeHero(),
    status,
    refresh: async () => status,
    setPrefs: async () => {},
  };
  await dictationPage(page, ctx);
  t.after(() => ctx.onLeave?.());
  await flush();

  const delBtn = page.find("button").find((b) => {
    const label = b.getAttribute("aria-label") ?? "";
    return (
      label === "Delete" ||
      label.startsWith("Delete: ") ||
      label === "Excluir" ||
      label.startsWith("Excluir: ")
    );
  });
  delBtn.fire("click");
  await flush();
  assert.deepEqual(sent("flow_delete"), [{ id: "e1" }]);
  assert.doesNotMatch(page.textContent, /Mais recente/);
  assert.match(
    page.querySelector(".hub-undo-banner").textContent,
    /Ditado removido do histórico/,
  );

  findButton(page, "Desfazer").fire("click");
  await flush();
  assert.equal(sent("flow_restore_entry").length, 1);
  assert.equal(sent("flow_restore_entry")[0].entry.id, "e1");
  assert.match(page.textContent, /Mais recente/);
});

test("dictionary header Importar/Exportar shows inline preview counts, conflict toggle, and applies import", async (t) => {
  calls.length = 0;
  let wordsState = { words: ["Coucou"], replacements: [] };
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_words") return structuredClone(wordsState);
    if (cmd === "flow_export_assets") {
      return { fileName: "lumen-dicionario.csv", format: "csv", count: 1 };
    }
    if (cmd === "flow_preview_import") {
      return {
        previewId: "pv-1",
        kind: "dictionary",
        fileName: "wispr-dictionary.csv",
        format: "csv",
        added: 18,
        duplicates: 3,
        collisions: 2,
        invalid: 1,
        issues: ["Linha 9: campos incompletos."],
      };
    }
    if (cmd === "flow_apply_import") {
      wordsState = {
        words: ["Coucou", "Supabase"],
        replacements: [{ id: "r1", from: "super base", to: "Supabase" }],
      };
      return {
        added: 18,
        overwritten: args.resolution === "overwrite" ? 2 : 0,
        skipped: 3,
        invalid: 1,
      };
    }
    return fallback;
  });

  const page = root();
  await dictionaryPage(page, {
    hero: makeHero(),
    status: { prefs: {} },
    refresh: async () => ({}),
    setPrefs: async () => {},
  });
  await flush();

  // Export button
  findButton(page, "Exportar").fire("click");
  await flush();
  assert.equal(sent("flow_export_assets").length, 1);
  assert.equal(sent("flow_export_assets")[0].kind, "dictionary");
  assert.match(
    page.querySelector(".hub-status-ok").textContent,
    /lumen-dicionario\.csv/,
  );

  // Import preview
  findButton(page, "Importar").fire("click");
  await flush();
  const preview = page.querySelector(".hub-import-preview");
  assert.equal(preview.hidden, false);
  assert.match(preview.textContent, /wispr-dictionary\.csv/);
  assert.match(preview.textContent, /18 novos/);
  assert.match(preview.textContent, /3 duplicados/);
  assert.match(preview.textContent, /2 conflitos/);
  assert.match(preview.textContent, /1 inválido/);

  // Toggle conflict resolution to Substituir and apply
  findButton(page, "Substituir").fire("click");
  findButton(page, "Aplicar importação").fire("click");
  await flush();
  assert.deepEqual(sent("flow_apply_import"), [
    { kind: "dictionary", resolution: "overwrite", previewId: "pv-1" },
  ]);
  assert.equal(preview.hidden, true);
  assert.match(page.querySelector(".hub-chips").textContent, /Supabase/);
  assert.match(
    page.querySelector(".hub-status-ok").textContent,
    /18 adicionados, 2 substituídos/,
  );
});

test("createPageSave defers mounting el while still surfacing errors and serializing writes", async () => {
  const page = root();
  const btn = document.createElement("button");
  page.append(btn);

  const save = createPageSave(page);
  assert.equal(
    page.children.includes(save.el),
    false,
    "createPageSave must not append el automatically",
  );
  assert.equal(save.el.className, "hub-warn");
  assert.equal(save.el.hidden, true);

  page.append(save.el);
  const failed = await save.write(async () => {
    assert.equal(btn.disabled, true);
    throw new Error("Falha ao gravar");
  });
  assert.equal(failed, "failed");
  assert.equal(btn.disabled, false);
  assert.equal(save.el.hidden, false);
  assert.equal(save.el.textContent, "Falha ao gravar");

  const saved = await save.write(async () => {});
  assert.equal(saved, "saved");
  assert.equal(save.el.hidden, true);
});

test("Flow asset pages mount hero, save error, undo, notice, and import preview in exact DOM order", async (t) => {
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_words") return { words: [], replacements: [] };
    if (cmd === "flow_snippets") return [];
    if (cmd === "flow_styles") return [];
    if (cmd === "flow_running_apps") return [];
    return fallback;
  });

  const makeTrackedHero =
    () =>
    (kind, _title, _subtitle, actions = []) => {
      const el = root();
      el.className = `test-hero-${kind}`;
      el.append(...actions);
      return el;
    };

  // stylesPage: hero -> save (.hub-warn) -> undo (.hub-undo-banner) -> notice (.hub-status-ok) -> preview (.hub-import-preview)
  const stPage = root();
  const stStatus = { prefs: { cleanup: true, defaultStyle: "natural" } };
  await stylesPage(stPage, {
    hero: makeTrackedHero(),
    status: stStatus,
    refresh: async () => stStatus,
    setPrefs: async () => {},
  });
  await flush();
  assert.deepEqual(
    stPage.children.slice(0, 5).map((el) => el.className),
    [
      "test-hero-styles",
      "hub-warn",
      "hub-undo-banner",
      "hub-status-ok",
      "hub-import-preview",
    ],
  );

  // snippetsPage: hero -> save -> undo -> notice -> preview
  const snPage = root();
  await snippetsPage(snPage, {
    hero: makeTrackedHero(),
    status: { prefs: {} },
    refresh: async () => ({}),
    setPrefs: async () => {},
  });
  await flush();
  assert.deepEqual(
    snPage.children.slice(0, 5).map((el) => el.className),
    [
      "test-hero-snippets",
      "hub-warn",
      "hub-undo-banner",
      "hub-status-ok",
      "hub-import-preview",
    ],
  );

  // dictionaryPage: hero -> save -> undo -> notice -> wordsCard (with preview inside wordsCard, not direct child of page)
  const dictPage = root();
  await dictionaryPage(dictPage, {
    hero: makeTrackedHero(),
    status: { prefs: {} },
    refresh: async () => ({}),
    setPrefs: async () => {},
  });
  await flush();
  assert.deepEqual(
    dictPage.children.slice(0, 4).map((el) => el.className),
    ["test-hero-dictionary", "hub-warn", "hub-undo-banner", "hub-status-ok"],
  );
  assert.equal(
    dictPage.children.some((el) => el.className === "hub-import-preview"),
    false,
    "dictionaryPage must not append previewEl directly to page",
  );
  const wordsCard = dictPage.children[4];
  assert.equal(wordsCard.dataset.anchor, "flow.dictionary");
  assert.equal(
    wordsCard.children[1].className,
    "hub-import-preview",
    "dictionaryPage must mount previewEl inside wordsCard after the add-word row",
  );
});

test("createPageSave binds validation errors via fieldErrorSlot and clears on input", () => {
  const page = root();
  const input = document.createElement("input");
  page.append(input);

  const save = createPageSave(page);
  page.append(save.el);

  assert.ok(save.el.id, "save error banner must have a stable id");
  assert.equal(save.el.getAttribute("role"), "alert");
  assert.equal(save.el.getAttribute("aria-live"), "off");

  save.showError("Campo obrigatório.", {
    controls: input,
    focusFirst: true,
    clearOnInput: true,
  });
  assert.equal(save.el.hidden, false);
  assert.equal(save.el.textContent, "Campo obrigatório.");
  assert.equal(input.getAttribute("aria-invalid"), "true");
  assert.equal(input.getAttribute("aria-describedby"), save.el.id);
  assert.equal(document.activeElement, input);

  input.fire("input");
  assert.equal(input.getAttribute("aria-invalid"), null);
  assert.equal(input.getAttribute("aria-describedby"), null);
  assert.equal(save.el.hidden, true);

  save.showError("Outro erro.", { controls: input });
  assert.equal(save.el.hidden, false);
  save.clearError();
  assert.equal(save.el.hidden, true);
  assert.equal(input.getAttribute("aria-invalid"), null);
});

test("import preview preserves focus on conflict toggles and returns focus to Importar on Cancel", async (t) => {
  calls.length = 0;
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_words") return { words: ["Coucou"], replacements: [] };
    if (cmd === "flow_preview_import") {
      return {
        previewId: "pv-focus",
        kind: "dictionary",
        fileName: "dict.csv",
        format: "csv",
        added: 2,
        duplicates: 0,
        collisions: 1,
        invalid: 0,
        issues: [],
      };
    }
    if (cmd === "flow_cancel_import") return;
    return fallback;
  });

  const page = root();
  await dictionaryPage(page, {
    hero: makeHero(),
    status: { prefs: {} },
    refresh: async () => ({}),
    setPrefs: async () => {},
  });
  await flush();

  const importBtn = findButton(page, "Importar");
  importBtn.focus();
  importBtn.fire("click");
  await flush();

  const preview = page.querySelector(".hub-import-preview");
  assert.equal(preview.hidden, false);

  // Focusing and clicking Substituir keeps focus on the rebuilt Substituir button
  const overwriteBtn = findButton(preview, "Substituir");
  assert.equal(
    overwriteBtn.getAttribute("data-focus-key"),
    "import-conflict-overwrite",
  );
  overwriteBtn.focus();
  overwriteBtn.fire("click");
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "import-conflict-overwrite",
  );
  assert.equal(document.activeElement?.getAttribute("aria-pressed"), "true");

  // Focusing and clicking Pular conflitos keeps focus on the rebuilt Pular conflitos button
  const skipBtn = findButton(preview, "Pular conflitos");
  assert.equal(skipBtn.getAttribute("data-focus-key"), "import-conflict-skip");
  skipBtn.focus();
  skipBtn.fire("click");
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "import-conflict-skip",
  );
  assert.equal(document.activeElement?.getAttribute("aria-pressed"), "true");

  // Clicking Cancel hides preview and restores focus to Importar
  const cancelBtn = preview.querySelector(
    '[data-focus-key="import-preview-cancel"]',
  );
  assert.ok(cancelBtn);
  cancelBtn.focus();
  cancelBtn.fire("click");
  await flush();
  assert.equal(preview.hidden, true);
  assert.equal(document.activeElement, importBtn);
});
