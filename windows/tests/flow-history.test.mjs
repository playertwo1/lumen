import { test } from "node:test";
import assert from "node:assert/strict";
import { tick as flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
window.addEventListener = () => {};
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
document.documentElement = { lang: "en" };
document.visibilityState = "hidden";
const proto = Object.getPrototypeOf(root());
proto.disabled = false;
proto.prepend = function (...nodes) {
  const before = [...this.childNodes];
  this.replaceChildren(...nodes, ...before);
};
proto.querySelectorAll = function (selector) {
  const tags = selector.split(",").map((tag) => tag.trim().toUpperCase());
  return [...this.walk()].filter((el) => tags.includes(el.tagName));
};
const querySelector = proto.querySelector;
proto.querySelector = function (selector) {
  return selector.startsWith(".")
    ? querySelector.call(this, selector)
    : (this.find(selector)[0] ?? null);
};
const { dictationPage } = await import("../src/hub/pages/dictation.ts");
const { flowSettingsPage } = await import("../src/hub/pages/flowsettings.ts");
const originalInvoke = internals.invoke;
const button = (page, name) =>
  page
    .find("button")
    .find(
      (b) => b.textContent === name || b.getAttribute("aria-label") === name,
    );
const entry = (id, text) => ({
  id,
  text,
  date: Date.now(),
  app: null,
  words: 2,
  seconds: 1,
});

async function fixture(t, render) {
  calls.length = 0;
  let write = async () => {};
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_history") return [entry("first", "Saved dictation")];
    if (cmd === "flow_delete" || cmd === "flow_clear") return write(cmd, args);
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
    hero: root,
    status,
    refresh: async () => status,
    setPrefs: async (change) => change(status.prefs),
  };
  await render(page, ctx);
  t.after(() => ctx.onLeave?.());
  await flush();
  return {
    page,
    status,
    write: (fn) => {
      write = fn;
    },
  };
}

test("a failed history deletion retains the entry and supports retry", async (t) => {
  const f = await fixture(t, dictationPage);
  f.write(async () => {
    throw new Error("History file is locked");
  });
  button(f.page, "Delete").fire("click");
  await flush();
  assert.match(f.page.textContent, /Saved dictation/);
  assert.match(f.page.querySelector(".hub-warn").textContent, /locked/);
  f.write(async () => {});
  button(f.page, "Delete").fire("click");
  await flush();
  assert.doesNotMatch(f.page.textContent, /Saved dictation/);
  assert.equal(f.page.querySelector(".hub-warn").hidden, true);
});

test("pending deletion waits for disk, prevents duplicates and preserves incoming dictations", async (t) => {
  const f = await fixture(t, dictationPage);
  let finish;
  f.write(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const remove = button(f.page, "Delete");
  remove.fire("click");
  await flush();
  assert.equal(remove.disabled, true);
  assert.match(f.page.textContent, /Saved dictation/);
  remove.fire("click");
  emit("flow-history", entry("second", "New dictation"));
  button(f.page, "Delete").fire("click");
  await flush();
  assert.equal(sent("flow_delete").length, 1);
  finish();
  await flush();
  assert.doesNotMatch(f.page.textContent, /Saved dictation/);
  assert.match(f.page.textContent, /New dictation/);
});

test("erasing history asks for inline confirmation, reports disk failures, and blocks duplicate requests until retry", async (t) => {
  const f = await fixture(t, flowSettingsPage);
  let fail;
  f.write(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  // First click shows inline confirmation without erasing yet.
  button(f.page, "Erase the history").fire("click");
  assert.equal(sent("flow_clear").length, 0);
  assert.match(f.page.textContent, /Apagar todo o histórico de ditados\?/);

  // Cancel returns to the default action row without erasing.
  button(f.page, "Cancel").fire("click");
  assert.equal(sent("flow_clear").length, 0);
  assert.doesNotMatch(
    f.page.textContent,
    /Apagar todo o histórico de ditados\?/,
  );

  // Open confirmation again and confirm.
  button(f.page, "Erase the history").fire("click");
  const confirmErase = button(f.page, "Erase the history");
  confirmErase.fire("click");
  await flush();
  assert.equal(confirmErase.disabled, true);
  confirmErase.fire("click");
  assert.equal(sent("flow_clear").length, 1);
  assert.deepEqual(sent("flow_clear"), [{ everything: false }]);
  fail(new Error("History file is locked"));
  await flush();
  assert.equal(confirmErase.disabled, false);
  assert.match(f.page.textContent, /Apagar todo o histórico de ditados\?/);
  assert.match(f.page.querySelector(".hub-warn").textContent, /locked/);
  f.write(async () => {});
  confirmErase.fire("click");
  await flush();
  assert.doesNotMatch(
    f.page.textContent,
    /Apagar todo o histórico de ditados\?/,
  );
  assert.equal(f.page.querySelector(".hub-warn").hidden, true);
});

test("Erase everything retains confirmation on failure and resets it only after success", async (t) => {
  const f = await fixture(t, flowSettingsPage);
  f.write(async () => {
    throw new Error("Could not erase statistics");
  });
  button(f.page, "Erase everything").fire("click");
  assert.equal(sent("flow_clear").length, 0);
  button(f.page, "Erase everything").fire("click");
  await flush();
  assert.match(f.page.textContent, /Erase the history and the statistics\?/);
  assert.match(f.page.querySelector(".hub-warn").textContent, /statistics/);
  f.write(async () => {});
  button(f.page, "Erase everything").fire("click");
  await flush();
  assert.doesNotMatch(
    f.page.textContent,
    /Erase the history and the statistics\?/,
  );
  assert.equal(f.page.querySelector(".hub-warn").hidden, true);
  assert.deepEqual(sent("flow_clear"), [
    { everything: true },
    { everything: true },
  ]);
});

test("summaries selector offers Claude, ChatGPT/Codex OAuth/CLI, Antigravity/Gemini CLI, Chat and Off", async (t) => {
  const page = root();
  const status = {
    prefs: {
      enabled: true,
      key: "right_ctrl",
      keepDays: 30,
      mic: "",
      summaryEngine: "claude",
    },
    models: { whisper: { state: "ready" }, whisperMb: 1066 },
    mics: [],
    keys: "ok",
    platform: "windows",
    summaryBackends: {
      claude: null,
      chatgpt: "ChatGPT OAuth",
      gemini: "Antigravity CLI",
      chat: "ChatGPT OAuth",
    },
  };
  const ctx = {
    hero: root,
    status,
    refresh: async () => status,
    setPrefs: async (change) => change(status.prefs),
  };
  await flowSettingsPage(page, ctx);
  t.after(() => ctx.onLeave?.());

  const selects = page.find("select");
  const summarySelect = selects.find((s) =>
    s.find("option").some((o) => o.getAttribute("value") === "chatgpt"),
  );
  assert.ok(summarySelect);
  assert.deepEqual(
    summarySelect.find("option").map((o) => o.getAttribute("value")),
    ["claude", "chatgpt", "gemini", "chat", "off"],
  );
  assert.match(page.textContent, /Não configurado: adicione a chave Anthropic/);

  summarySelect.value = "chatgpt";
  summarySelect.fire("change");
  assert.equal(status.prefs.summaryEngine, "chatgpt");
  assert.match(page.textContent, /Pronto via ChatGPT OAuth/);

  summarySelect.value = "gemini";
  summarySelect.fire("change");
  assert.equal(status.prefs.summaryEngine, "gemini");
  assert.match(page.textContent, /Pronto via Antigravity CLI/);
});

test("the Windows settings preview a chosen bird and save the independent preference", async (t) => {
  const f = await fixture(t, flowSettingsPage);
  const select = f.page
    .find("select")
    .find((el) => el.getAttribute("aria-label") === "Mascote da pílula");
  assert.ok(select);
  assert.match(
    select.textContent,
    /Sem mascote.*Canindé.*Azul.*Vermelha.*De-lear.*Maracanã/,
  );
  assert.equal(f.page.find(".pill-mascot").length, 0);
  select.value = "maracana";
  select.fire("change");
  await flush();
  assert.equal(f.status?.prefs?.pillMascot, "maracana");
  assert.equal(f.page.find(".pill-mascot")[0].dataset.mascot, "maracana");
  select.value = "none";
  select.fire("change");
  await flush();
  assert.equal(f.status?.prefs?.pillMascot, "none");
  assert.equal(f.page.find(".pill-mascot").length, 0);
});

test("Windows recognition settings show and save the Arara PT-BR choice", async (t) => {
  const { page, status } = await fixture(t, flowSettingsPage);
  const select = page
    .find("select")
    .find((el) => el.textContent.includes("Arara PT-BR"));
  assert.ok(select, "the Arara choice is exposed in the existing selector");
  assert.equal(select.find("option").length, 2);
  assert.match(select.textContent, /Whisper/);
  select.value = "arara_pt_br";
  select.fire("change");
  await flush();
  assert.equal(status.prefs.speechModel, "arara_pt_br");
});

test("inline history correction promotes tokens to Dictionary or Replacements without leaving the page", async (t) => {
  calls.length = 0;
  let storedWords = { words: ["Supabase"], replacements: [] };
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_history") {
      return [
        {
          id: "h1",
          text: "Vamos migrar o serviço de node js e cloud code ainda hoje.",
          date: Date.now(),
          app: "VS Code",
          words: 11,
          seconds: 4,
        },
      ];
    }
    if (cmd === "flow_words") return structuredClone(storedWords);
    if (cmd === "flow_set_words") {
      storedWords = structuredClone(args.words);
      return;
    }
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
    hero: root,
    status,
    refresh: async () => status,
    setPrefs: async (change) => change(status.prefs),
  };
  await dictationPage(page, ctx);
  t.after(() => ctx.onLeave?.());
  await flush();

  button(page, "Corrigir").fire("click");
  await flush();
  const panel = page.querySelector(".hub-correct-panel");
  assert.ok(panel, "inline correction panel opens under the row");
  assert.ok(
    panel.find(".hub-correct-chip").some((c) => c.textContent === "cloud"),
    "extracts clickable word tokens",
  );

  // Save a Replacement rule
  const [heard, written] = panel.find("input");
  heard.value = "cloud code";
  written.value = "Claude Code";
  button(panel, "Salvar").fire("click");
  await flush();
  assert.equal(storedWords.replacements.length, 1);
  assert.equal(storedWords.replacements[0].from, "cloud code");
  assert.equal(storedWords.replacements[0].to, "Claude Code");
  assert.equal(
    page.querySelector(".hub-correct-panel"),
    null,
    "panel closes after save",
  );
  assert.match(
    page.querySelector(".hub-status-ok").textContent,
    /Substituição salva: cloud code → Claude Code/,
  );

  // Re-open, switch to Dictionary, click a token and save
  button(page, "Corrigir").fire("click");
  await flush();
  const panel2 = page.querySelector(".hub-correct-panel");
  button(panel2, "Dicionário").fire("click");
  const nodeChip = panel2
    .find(".hub-correct-chip")
    .find((c) => c.textContent === "node");
  nodeChip.fire("click");
  const wordInput = panel2.find("input").at(-1);
  assert.equal(wordInput.value, "node");
  wordInput.value = "Node.js";
  button(panel2, "Salvar").fire("click");
  await flush();
  assert.deepEqual(storedWords.words, ["Supabase", "Node.js"]);
  assert.match(
    page.querySelector(".hub-status-ok").textContent,
    /Adicionado ao dicionário: Node\.js/,
  );
});

test("copy action shows green check confirmation, Copiado badge, and polite live-region announcement", async (t) => {
  const { ensureLiveRegions } = await import("../src/core/live-region.ts");
  const regions = ensureLiveRegions(document);
  const f = await fixture(t, dictationPage);
  const copyBtn = button(f.page, "Copy");
  assert.ok(copyBtn);
  copyBtn.fire("click");
  await flush();
  assert.equal(copyBtn.classList.contains("copied"), true);
  assert.equal(copyBtn.getAttribute("aria-label"), "Copiado");
  const badge = f.page.querySelector(".hub-copy-badge");
  assert.ok(badge);
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, "Copiado");
  assert.deepEqual(sent("flow_copy"), [{ text: "Saved dictation" }]);
  await new Promise((r) => setTimeout(r, 65));
  assert.equal(regions.polite.textContent, "Copiado");
});

test("history search folds accents across text and app, and paginates 100 rows at a time", async (t) => {
  calls.length = 0;
  const many = Array.from({ length: 142 }, (_, i) => ({
    id: `e-${i}`,
    text:
      i === 120
        ? "A revisão do módulo em C++ ficou pronta"
        : `Ditado número ${i + 1}`,
    date: Date.now() - i * 60_000,
    app: i === 120 ? "Slack" : "VS Code",
    words: 5,
    seconds: 2,
  }));
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_history") return many;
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
    hero: root,
    status,
    refresh: async () => status,
    setPrefs: async (change) => change(status.prefs),
  };
  await dictationPage(page, ctx);
  t.after(() => ctx.onLeave?.());
  await flush();

  assert.equal(page.find(".hub-entry").length, 100);
  assert.equal(
    page.querySelector(".hub-history-count").textContent,
    "Mostrando 100 de 142",
  );
  const more = button(page, "Mostrar mais");
  assert.ok(more);
  more.fire("click");
  await flush();
  assert.equal(page.find(".hub-entry").length, 142);
  assert.equal(
    page.querySelector(".hub-history-count").textContent,
    "Mostrando 142 de 142",
  );
  assert.equal(button(page, "Mostrar mais"), undefined);

  // Accent-insensitive search across text and app
  const searchInput = page.find("input")[0];
  searchInput.value = "revisao slack";
  searchInput.fire("input");
  await flush();
  assert.equal(page.find(".hub-entry").length, 1);
  assert.match(page.textContent, /revisão do módulo em C\+\+/);
  assert.equal(
    page.querySelector(".hub-history-count").textContent,
    "Mostrando 1 de 1",
  );
});
