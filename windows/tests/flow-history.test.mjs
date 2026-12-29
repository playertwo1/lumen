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
  page.find("button").find((b) => {
    const aria = b.getAttribute("aria-label") ?? "";
    return (
      b.textContent === name || aria === name || aria.startsWith(`${name}: `)
    );
  });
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

test("rows with hasAudio show Play/Stop and Re-transcribe controls and stop cleanly on switch, delete, and leave", async (t) => {
  calls.length = 0;
  const audioInstances = [];
  const origAudio = globalThis.Audio;
  globalThis.Audio = class FakeAudio {
    constructor(src) {
      this.src = src;
      this.paused = true;
      this.onended = null;
      this.onerror = null;
      audioInstances.push(this);
    }
    async play() {
      this.paused = false;
    }
    pause() {
      this.paused = true;
    }
  };
  t.after(() => {
    globalThis.Audio = origAudio;
  });

  const now = Date.now();
  const rows = [
    {
      ...entry("with-a", "Primeiro ditado com áudio"),
      date: now,
      hasAudio: true,
    },
    {
      ...entry("with-b", "Segundo ditado com áudio"),
      date: now - 1000,
      hasAudio: true,
    },
    {
      ...entry("no-audio", "Ditado sem áudio"),
      date: now - 2000,
      hasAudio: false,
    },
  ];
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_history") return rows;
    if (cmd === "flow_entry_audio")
      return "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";
    if (
      cmd === "flow_delete" ||
      cmd === "flow_restore_entry" ||
      cmd === "flow_purge_entry_audio"
    ) {
      return null;
    }
    return fallback;
  });

  const page = root();
  const status = {
    prefs: {
      enabled: true,
      key: "right_ctrl",
      keepDays: 30,
      keepAudio: true,
      speechModel: "whisper",
      defaultStyle: "natural",
      mic: "",
    },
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
  await flush();

  // Only the two rows with hasAudio === true render Play and Re-transcribe controls.
  const playButtons = page
    .find("button")
    .filter((b) => b.getAttribute("aria-label")?.startsWith("Ouvir ditado: "));
  const retranscribeButtons = page
    .find("button")
    .filter((b) =>
      b.getAttribute("aria-label")?.startsWith("Transcrever de novo: "),
    );
  assert.equal(playButtons.length, 2);
  assert.equal(retranscribeButtons.length, 2);

  // Clicking Play fetches audio and switches to Stop.
  playButtons[0].fire("click");
  await flush();
  assert.deepEqual(sent("flow_entry_audio"), [{ id: "with-a" }]);
  assert.equal(audioInstances.length, 1);
  assert.equal(audioInstances[0].paused, false);
  assert.ok(button(page, "Parar áudio"));
  // Um único sinal de estado: o rótulo muda, sem aria-pressed.
  assert.equal(button(page, "Parar áudio").getAttribute("aria-pressed"), null);

  // Starting the second clip pauses the first clip cleanly.
  const secondPlay = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "dictation-play-with-b");
  secondPlay.fire("click");
  await flush();
  assert.equal(audioInstances[0].paused, true);
  assert.equal(audioInstances.length, 2);
  assert.equal(audioInstances[1].paused, false);

  // Leaving the page stops active playback cleanly.
  ctx.onLeave?.();
  assert.equal(audioInstances[1].paused, true);
});

test("re-transcribe popover sends selected profile and style, updates row in place, and supports undo", async (t) => {
  calls.length = 0;
  const now = Date.now();
  const original = {
    ...entry("clip-1", "texto ouvido errado"),
    date: now,
    hasAudio: true,
  };
  const updated = {
    ...original,
    text: "Texto re-transcrito e polido.",
    words: 4,
  };
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_history") return [original];
    if (cmd === "flow_retranscribe_entry") return updated;
    if (cmd === "flow_restore_entry") return null;
    return fallback;
  });

  const page = root();
  const status = {
    prefs: {
      enabled: true,
      key: "right_ctrl",
      keepDays: 30,
      keepAudio: true,
      speechModel: "whisper",
      defaultStyle: "natural",
      mic: "",
    },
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

  button(page, "Transcrever de novo").fire("click");
  await flush();
  const selects = page.find("select");
  const profileSel = selects.find(
    (s) => s.id === "hub-retranscribe-profile-clip-1",
  );
  const styleSel = selects.find(
    (s) => s.id === "hub-retranscribe-style-clip-1",
  );
  assert.ok(profileSel);
  assert.ok(styleSel);
  profileSel.value = "arara_pt_br";
  profileSel.fire("change");
  styleSel.value = "polished";
  styleSel.fire("change");

  const submitBtn = page
    .find("button")
    .find((b) => b.textContent === "Transcrever de novo");
  submitBtn.fire("click");
  await flush();

  assert.deepEqual(sent("flow_retranscribe_entry"), [
    { id: "clip-1", profile: "arara_pt_br", style: "polished" },
  ]);
  assert.match(page.textContent, /Texto re-transcrito e polido\./);

  // Undo restores the previous text via flow_restore_entry.
  const undoBtn = button(page, "Desfazer");
  assert.ok(undoBtn);
  undoBtn.fire("click");
  await flush();
  assert.equal(sent("flow_restore_entry").length, 1);
  assert.equal(sent("flow_restore_entry")[0].entry.text, "texto ouvido errado");
  assert.match(page.textContent, /texto ouvido errado/);
});

test("deleting an entry with audio purges its audio only when undo banner is dismissed, not on restore", async (t) => {
  calls.length = 0;
  const clipEntry = {
    ...entry("clip-del", "Ditado com áudio"),
    hasAudio: true,
  };
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_history") return [clipEntry];
    if (
      cmd === "flow_delete" ||
      cmd === "flow_restore_entry" ||
      cmd === "flow_purge_entry_audio"
    ) {
      return null;
    }
    return fallback;
  });

  const page = root();
  const status = {
    prefs: {
      enabled: true,
      key: "right_ctrl",
      keepDays: 30,
      keepAudio: true,
      mic: "",
    },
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

  // Delete and click Undo -> audio is NOT purged.
  button(page, "Delete").fire("click");
  await flush();
  assert.equal(sent("flow_purge_entry_audio").length, 0);
  button(page, "Desfazer").fire("click");
  await flush();
  assert.equal(sent("flow_purge_entry_audio").length, 0);
  assert.equal(sent("flow_restore_entry").length, 1);

  // Delete again and close the undo banner -> audio IS purged.
  button(page, "Delete").fire("click");
  await flush();
  button(page, "Fechar aviso").fire("click");
  await flush();
  assert.deepEqual(sent("flow_purge_entry_audio"), [{ id: "clip-del" }]);
});

test("privacy settings expose audio retention toggle and say the audio is protected on this computer", async (t) => {
  const f = await fixture(t, flowSettingsPage);
  f.status.prefs.keepAudio = true;
  assert.match(f.page.textContent, /Guardar áudio dos ditados/);
  assert.match(f.page.textContent, /protegido pelo seu usuário do Windows/);
  assert.match(f.page.textContent, /50 clipes ou 50 MB/);

  const allEls = [...f.page.walk()];
  const labelEl = allEls.find(
    (el) => el.textContent === "Guardar áudio dos ditados" && el.id,
  );
  assert.ok(labelEl);
  const audioToggle = allEls.find(
    (el) =>
      el.tagName === "BUTTON" &&
      el.getAttribute("role") === "switch" &&
      el.getAttribute("aria-labelledby") === labelEl.id,
  );
  assert.ok(audioToggle);
  audioToggle.fire("click");
  await flush();
  assert.equal(f.status.prefs.keepAudio, false);
});

test("dictation history renders h3 day headings, contextual row labels, stable focus keys, and restores contextual copy aria-label", async (t) => {
  calls.length = 0;
  const now = Date.now();
  const rows = [
    {
      ...entry("row-today", "Revisar PR do fluxo de ditado"),
      date: now,
      hasAudio: true,
    },
    {
      ...entry("row-prev", "Anotar resumo da reunião"),
      date: now - 86_400_000,
      hasAudio: false,
    },
  ];
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_history") return rows;
    if (cmd === "flow_copy") return null;
    return fallback;
  });

  const page = root();
  const status = {
    prefs: {
      enabled: true,
      key: "right_ctrl",
      keepDays: 30,
      keepAudio: true,
      mic: "",
    },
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

  const dayHeadings = page.find(".hub-day");
  assert.equal(dayHeadings.length, 2);
  for (const heading of dayHeadings) {
    assert.equal(heading.tagName, "H3");
  }

  const playBtn = page
    .find("button")
    .find(
      (b) => b.getAttribute("data-focus-key") === "dictation-play-row-today",
    );
  const retranscribeBtn = page
    .find("button")
    .find(
      (b) =>
        b.getAttribute("data-focus-key") === "dictation-retranscribe-row-today",
    );
  const correctBtn = page
    .find("button")
    .find(
      (b) => b.getAttribute("data-focus-key") === "dictation-correct-row-today",
    );
  const copyBtn = page
    .find("button")
    .find(
      (b) => b.getAttribute("data-focus-key") === "dictation-copy-row-today",
    );
  const deleteBtn = page
    .find("button")
    .find(
      (b) => b.getAttribute("data-focus-key") === "dictation-delete-row-today",
    );
  assert.ok(playBtn);
  assert.ok(retranscribeBtn);
  assert.ok(correctBtn);
  assert.ok(copyBtn);
  assert.ok(deleteBtn);

  assert.match(
    playBtn.getAttribute("aria-label"),
    /^Ouvir ditado: .*Revisar PR do fluxo de ditado$/,
  );
  assert.match(
    retranscribeBtn.getAttribute("aria-label"),
    /^Transcrever de novo: .*Revisar PR do fluxo de ditado$/,
  );
  assert.match(
    correctBtn.getAttribute("aria-label"),
    /^Corrigir: .*Revisar PR do fluxo de ditado$/,
  );
  assert.match(
    copyBtn.getAttribute("aria-label"),
    /^Copy: .*Revisar PR do fluxo de ditado$/,
  );
  assert.match(
    deleteBtn.getAttribute("aria-label"),
    /^Delete: .*Revisar PR do fluxo de ditado$/,
  );

  // Verify copyIconButton restores its contextual aria-label after timer expires.
  const { copyIconButton } = await import("../src/hub/ui.ts");
  const wrap = copyIconButton("Copy", () => {}, {
    durationMs: 20,
    focusKey: "dictation-copy-test",
    ariaLabel: "Copy: 10:00 — Nota curta",
  });
  const btn = wrap.find("button")[0];
  assert.equal(btn.getAttribute("data-focus-key"), "dictation-copy-test");
  assert.equal(btn.getAttribute("aria-label"), "Copy: 10:00 — Nota curta");
  btn.fire("click");
  assert.equal(btn.getAttribute("aria-label"), "Copiado");
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(btn.getAttribute("aria-label"), "Copy: 10:00 — Nota curta");
});

test("dictation capture error renders in role=alert slot and announces assertively", async (t) => {
  const { ensureLiveRegions } = await import("../src/core/live-region.ts");
  const regions = ensureLiveRegions(document);
  calls.length = 0;
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_history") return [];
    if (cmd === "notes_start") throw new Error("Microfone indisponível");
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
    hero: (_page, _title, _sub, actions = []) => {
      const h = root();
      h.append(...actions);
      return h;
    },
    status,
    navigate: () => {},
    refresh: async () => status,
    setPrefs: async (change) => change(status.prefs),
  };
  await dictationPage(page, ctx);
  t.after(() => ctx.onLeave?.());
  await flush();

  const recordBtn = button(page, "Gravar reunião");
  assert.ok(recordBtn);
  recordBtn.fire("click");
  await flush();

  const notice = page.querySelector(".hub-note.ac-error");
  assert.ok(notice);
  assert.equal(notice.getAttribute("role"), "alert");
  assert.equal(notice.getAttribute("aria-live"), "off");
  assert.equal(notice.hidden, false);
  assert.match(
    notice.textContent,
    /Não foi possível iniciar a gravação da nota\./,
  );
  await new Promise((r) => setTimeout(r, 65));
  assert.match(
    regions.assertive.textContent,
    /Não foi possível iniciar a gravação da nota\./,
  );
});

test("failed retranscribe persists error in mounted fieldErrorSlot after draw, announces assertively, and clears on control change", async (t) => {
  const { ensureLiveRegions } = await import("../src/core/live-region.ts");
  const regions = ensureLiveRegions(document);
  calls.length = 0;
  const clip = {
    ...entry("clip-err", "Ditado com erro"),
    hasAudio: true,
  };
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_history") return [clip];
    if (cmd === "flow_retranscribe_entry") {
      throw new Error("Modelo local não carregou");
    }
    return fallback;
  });

  const page = root();
  const status = {
    prefs: {
      enabled: true,
      key: "right_ctrl",
      keepDays: 30,
      keepAudio: true,
      speechModel: "whisper",
      defaultStyle: "natural",
      mic: "",
    },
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

  button(page, "Transcrever de novo").fire("click");
  await flush();

  const runBtn = page
    .find("button")
    .find(
      (b) =>
        b.getAttribute("data-focus-key") ===
        "dictation-retranscribe-run-clip-err",
    );
  assert.ok(runBtn);
  runBtn.fire("click");
  await flush();

  const panel = page.querySelector(".hub-retranscribe-panel");
  assert.ok(panel);
  const errEl = panel.querySelector(".hub-warn");
  assert.ok(errEl);
  assert.equal(errEl.getAttribute("role"), "alert");
  assert.equal(errEl.getAttribute("aria-live"), "off");
  assert.equal(errEl.hidden, false);
  assert.match(
    errEl.textContent,
    /Não foi possível transcrever de novo este ditado\./,
  );
  await new Promise((r) => setTimeout(r, 65));
  assert.match(
    regions.assertive.textContent,
    /Não foi possível transcrever de novo este ditado\./,
  );

  // Changing the style select clears the error
  const styleSel = panel
    .find("select")
    .find((s) => s.id === "hub-retranscribe-style-clip-err");
  assert.ok(styleSel);
  styleSel.value = "polished";
  styleSel.fire("change");
  assert.equal(errEl.hidden, true);
  assert.equal(errEl.textContent, "");
});

test("inline correction validation binds aria-invalid and aria-describedby on empty inputs, focuses first invalid, and clears on input", async (t) => {
  calls.length = 0;
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_history") {
      return [entry("c1", "Texto para corrigir")];
    }
    return fallback;
  });

  const page = root();
  document.body.append(page);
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
  assert.ok(panel);

  const [heardInput, writtenInput] = panel.find("input");
  const saveBtn = button(panel, "Salvar");
  assert.ok(saveBtn);
  saveBtn.fire("click");
  await flush();

  const errEl = panel.querySelector(".hub-warn");
  assert.ok(errEl);
  assert.equal(errEl.hidden, false);
  assert.equal(errEl.getAttribute("role"), "alert");
  assert.equal(heardInput.getAttribute("aria-invalid"), "true");
  assert.equal(writtenInput.getAttribute("aria-invalid"), "true");
  assert.equal(heardInput.getAttribute("aria-describedby"), errEl.id);
  assert.equal(writtenInput.getAttribute("aria-describedby"), errEl.id);
  assert.equal(document.activeElement, heardInput);

  // Typing in heardInput clears invalid state on heardInput; writtenInput stays invalid until edited
  heardInput.value = "cloud";
  heardInput.fire("input");
  assert.equal(heardInput.getAttribute("aria-invalid"), null);
  assert.equal(heardInput.getAttribute("aria-describedby"), null);
  assert.equal(writtenInput.getAttribute("aria-invalid"), "true");

  writtenInput.value = "Claude";
  writtenInput.fire("input");
  assert.equal(writtenInput.getAttribute("aria-invalid"), null);
  assert.equal(writtenInput.getAttribute("aria-describedby"), null);
  assert.equal(errEl.hidden, true);

  // Switch to dictionary mode and submit empty wordInput
  button(panel, "Dicionário").fire("click");
  const wordInput = panel.find("input").at(-1);
  wordInput.value = "";
  saveBtn.fire("click");
  await flush();
  assert.equal(wordInput.getAttribute("aria-invalid"), "true");
  assert.equal(wordInput.getAttribute("aria-describedby"), errEl.id);
  assert.equal(document.activeElement, wordInput);

  wordInput.value = "Lumen";
  wordInput.fire("input");
  assert.equal(wordInput.getAttribute("aria-invalid"), null);
  assert.equal(wordInput.getAttribute("aria-describedby"), null);
  assert.equal(errEl.hidden, true);
});
