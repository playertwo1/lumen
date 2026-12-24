import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

const calls = [];
let storedModes = [];
let storedStyles = [{ id: "outlook", name: "Outlook", style: "polished" }];

globalThis.window.__TAURI_INTERNALS__ = {
  invoke: async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "flow_styles") return storedStyles;
    if (cmd === "flow_set_styles") {
      storedStyles = args.styles;
      return undefined;
    }
    if (cmd === "flow_modes_list") return storedModes;
    if (cmd === "flow_mode_save") {
      const saved = {
        ...args.mode,
        id: args.mode.id || `mode-${storedModes.length + 1}`,
      };
      const idx = storedModes.findIndex((m) => m.id === saved.id);
      if (idx >= 0) storedModes[idx] = saved;
      else storedModes.push(saved);
      return saved;
    }
    if (cmd === "flow_mode_delete") {
      storedModes = storedModes.filter((m) => m.id !== args.id);
      return undefined;
    }
    if (cmd === "flow_mode_test") {
      return `[Prévia ${args.mode.name}]: ${args.sample}`;
    }
    if (cmd === "flow_running_apps") return [];
    return undefined;
  },
};

const {
  MODE_STARTER_TEMPLATES,
  formatModeShortcutEvent,
  styleOptions,
  stylesPage,
} = await import("../src/hub/pages/styles.ts");

async function flush() {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

function makeCtx() {
  const status = {
    prefs: {
      enabled: true,
      key: "right_ctrl",
      keyCombo: [],
      edge: "bottom",
      pillOffset: 0.5,
      hidePill: false,
      mic: "",
      keepDays: 30,
      cleanup: true,
      cleanupEngine: "claude",
      defaultStyle: "natural",
      summaryEngine: "claude",
      openAtLaunch: true,
      voice: false,
      voiceOutput: "system",
      voiceGender: "female",
      voiceViaChat: false,
      muteOthers: true,
      oneTapHandsFree: false,
      commandButtons: null,
      speechModel: "whisper",
      livePreview: false,
    },
    models: { whisper: { state: "ready" }, whisperMb: 800 },
    keys: "ok",
    hasClaudeKey: true,
    mics: [],
    platform: "windows",
    autostarted: false,
  };
  return {
    status,
    refresh: async () => status,
    setPrefs: async (fn) => {
      fn(status.prefs);
    },
    navigate: () => {},
    hero: (_id, title, sub) => {
      const el = document.createElement("div");
      el.textContent = `${title} ${sub}`;
      return el;
    },
  };
}

test("Spec 20: styleOptions includes custom modes and formatModeShortcutEvent formats combos", () => {
  const opts = styleOptions([
    {
      id: "m1",
      name: "Email formal",
      prompt: "Formal",
      translateTo: null,
      shortcut: "Ctrl+Shift+M",
    },
  ]);
  assert.ok(
    opts.some(([v, l]) => v === "mode:m1" && l.includes("Email formal")),
  );
  assert.equal(
    formatModeShortcutEvent({
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
      metaKey: false,
      key: "m",
    }),
    "Ctrl+Shift+M",
  );
  assert.equal(
    formatModeShortcutEvent({
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      key: "m",
    }),
    null,
  );
  assert.equal(
    formatModeShortcutEvent({
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      key: "Escape",
    }),
    null,
  );
});

test("Spec 20: stylesPage creates, tests, exposes in dropdowns, and deletes custom modes", async () => {
  calls.length = 0;
  storedModes = [];
  const host = document.createElement("div");
  document.body.append(host);
  await stylesPage(host, makeCtx());
  await flush();

  // Starter templates should be rendered
  assert.ok(MODE_STARTER_TEMPLATES.length >= 3);
  const tplBtn = host
    .querySelectorAll("button")
    .find((b) => b.textContent.includes("Email formal"));
  assert.ok(tplBtn, "Email formal starter template button exists");
  tplBtn.fire("click");

  // Record a shortcut
  const recordBtn = host
    .querySelectorAll("button")
    .find((b) => b.textContent === "Gravar atalho");
  assert.ok(recordBtn);
  recordBtn.fire("click");
  recordBtn.fire("keydown", {
    ctrlKey: true,
    shiftKey: true,
    altKey: false,
    metaKey: false,
    key: "m",
    preventDefault() {},
    stopPropagation() {},
  });
  assert.match(host.textContent, /Ctrl\+Shift\+M/);

  // Test the prompt live
  const sampleInput = host
    .querySelectorAll("input")
    .find((i) => i.getAttribute("placeholder")?.includes("reunião"));
  assert.ok(sampleInput);
  sampleInput.value = "oi pessoal, vamos remarcar?";
  const testBtn = host
    .querySelectorAll("button")
    .find((b) => b.textContent === "Testar prompt");
  assert.ok(testBtn);
  testBtn.fire("click");
  await flush();
  assert.ok(calls.some((c) => c.cmd === "flow_mode_test"));
  assert.match(host.textContent, /\[Prévia Email formal\]: oi pessoal/);

  // Save the mode
  const saveBtn = host
    .querySelectorAll("button")
    .find((b) => b.textContent === "Salvar modo");
  assert.ok(saveBtn);
  saveBtn.fire("click");
  await flush();
  assert.ok(
    calls.some(
      (c) =>
        c.cmd === "flow_mode_save" &&
        c.args.mode.name === "Email formal" &&
        c.args.mode.shortcut === "Ctrl+Shift+M",
    ),
  );

  // Verify the saved mode appears in per-app & default style dropdowns
  const options = host.querySelectorAll("option");
  assert.ok(
    options.some((o) => (o.getAttribute("value") || o.value) === "mode:mode-1"),
    "custom mode appears in style dropdowns",
  );

  // Delete the mode using inline confirmation
  const removeBtn = host
    .querySelectorAll("button")
    .find(
      (b) =>
        b.textContent === "Remover" &&
        b.getAttribute("aria-label")?.includes("Email formal"),
    );
  assert.ok(removeBtn);
  removeBtn.fire("click");
  const confirmBtn = host
    .querySelectorAll("button")
    .find((b) => b.textContent === "Confirmar");
  assert.ok(confirmBtn, "inline confirmation button rendered");
  confirmBtn.fire("click");
  await flush();
  assert.ok(
    calls.some((c) => c.cmd === "flow_mode_delete" && c.args.id === "mode-1"),
  );

  host.remove();
});

test("deleting active default custom mode refreshes prefs to natural and preserves it on subsequent toggles", async () => {
  calls.length = 0;
  storedModes = [
    {
      id: "m-default",
      name: "Email formal",
      prompt: "Reescreva formalmente.",
      translateTo: null,
      shortcut: null,
    },
  ];
  storedStyles = [];
  let backendDefaultStyle = "mode:m-default";
  const prevInvoke = globalThis.window.__TAURI_INTERNALS__.invoke;
  globalThis.window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === "flow_mode_delete") {
      calls.push({ cmd, args });
      storedModes = storedModes.filter((m) => m.id !== args.id);
      if (backendDefaultStyle === `mode:${args.id}`) {
        backendDefaultStyle = "natural";
      }
      return undefined;
    }
    if (cmd === "flow_running_apps") {
      calls.push({ cmd, args });
      return [{ id: "notion", name: "Notion" }];
    }
    return prevInvoke(cmd, args);
  };

  try {
    const ctx = makeCtx();
    ctx.status.prefs.defaultStyle = backendDefaultStyle;
    let refreshCount = 0;
    ctx.refresh = async () => {
      refreshCount += 1;
      ctx.status.prefs.defaultStyle = backendDefaultStyle;
      return ctx.status;
    };
    const savedPrefs = [];
    ctx.setPrefs = async (fn) => {
      fn(ctx.status.prefs);
      savedPrefs.push(structuredClone(ctx.status.prefs));
    };

    const host = document.createElement("div");
    document.body.append(host);
    await stylesPage(host, ctx);
    await flush();

    // Delete the active default mode
    const removeBtn = host
      .querySelectorAll("button")
      .find(
        (b) =>
          b.textContent === "Remover" &&
          b.getAttribute("aria-label")?.includes("Email formal"),
      );
    assert.ok(removeBtn);
    removeBtn.fire("click");
    const confirmBtn = host
      .querySelectorAll("button")
      .find((b) => b.textContent === "Confirmar");
    assert.ok(confirmBtn);
    confirmBtn.fire("click");
    await flush();

    assert.ok(refreshCount >= 2, "ctx.refresh() called after modeDelete");
    assert.equal(ctx.status.prefs.defaultStyle, "natural");
    const defaultSelect = host
      .querySelector(".styles-default-select-wrap")
      .querySelectorAll("select")[0];
    assert.ok(defaultSelect);
    assert.equal(defaultSelect.value, "natural");
    assert.match(host.textContent, /Modo padrão restaurado para Natural/);

    // Subsequent toggle of "Limpar o texto ditado" must keep defaultStyle === "natural"
    const cleanupToggle = host
      .querySelectorAll("button")
      .find((b) => b.getAttribute("role") === "switch");
    assert.ok(cleanupToggle);
    cleanupToggle.fire("click");
    await flush();
    assert.equal(savedPrefs.at(-1).defaultStyle, "natural");

    // Adding a new app must assign "natural" (never the deleted mode:<id>)
    const addSelect = host
      .querySelectorAll("select")
      .find(
        (s) =>
          s.getAttribute("aria-label") === "Add an app" ||
          s.getAttribute("aria-label") === "Adicionar app",
      );
    assert.ok(addSelect);
    addSelect.value = "notion\nNotion";
    addSelect.fire("change");
    await flush();
    assert.equal(storedStyles.length, 1);
    assert.equal(storedStyles[0].style, "natural");

    host.remove();
  } finally {
    globalThis.window.__TAURI_INTERNALS__.invoke = prevInvoke;
  }
});

test("shortcutRecordBtn cancels recording and resets aria-pressed on blur", async () => {
  calls.length = 0;
  storedModes = [];
  const host = document.createElement("div");
  document.body.append(host);
  await stylesPage(host, makeCtx());
  await flush();

  const recordBtn = host
    .querySelectorAll("button")
    .find((b) => b.textContent === "Gravar atalho");
  assert.ok(recordBtn);

  recordBtn.fire("click");
  assert.equal(recordBtn.getAttribute("aria-pressed"), "true");
  assert.match(recordBtn.textContent, /Pressione o atalho/);

  // Blurring cancels recording immediately
  recordBtn.fire("blur");
  assert.equal(recordBtn.getAttribute("aria-pressed"), "false");
  assert.equal(recordBtn.textContent, "Gravar atalho");

  host.remove();
});

test("stylesPage onImported reloads modes, refreshes prefs, and updates Modos personalizados and default selector", async () => {
  calls.length = 0;
  storedModes = [];
  storedStyles = [];
  const prevInvoke = globalThis.window.__TAURI_INTERNALS__.invoke;
  globalThis.window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === "flow_preview_import") {
      calls.push({ cmd, args });
      return {
        previewId: "pv-styles-1",
        kind: "styles",
        fileName: "estilos-lumen.json",
        format: "json",
        added: 3,
        duplicates: 0,
        collisions: 0,
        invalid: 0,
        issues: [],
        modesAdded: 1,
        stylesAdded: 2,
      };
    }
    if (cmd === "flow_apply_import") {
      calls.push({ cmd, args });
      storedModes = [
        {
          id: "m-imported",
          name: "Modo Importado",
          prompt: "Tom executivo.",
          translateTo: null,
          shortcut: "Ctrl+Shift+I",
        },
      ];
      storedStyles = [
        { id: "outlook", name: "Outlook", style: "mode:m-imported" },
      ];
      return { added: 3, overwritten: 0, skipped: 0, invalid: 0 };
    }
    return prevInvoke(cmd, args);
  };

  try {
    const ctx = makeCtx();
    let refreshCount = 0;
    ctx.refresh = async () => {
      refreshCount += 1;
      return ctx.status;
    };
    ctx.hero = (_id, _title, _sub, actions = []) => {
      const el = document.createElement("div");
      el.append(...actions);
      return el;
    };

    const host = document.createElement("div");
    document.body.append(host);
    await stylesPage(host, ctx);
    await flush();

    const importBtn = host
      .querySelectorAll("button")
      .find((b) => b.textContent.includes("Importar"));
    assert.ok(importBtn);
    importBtn.fire("click");
    await flush();

    const preview = host.querySelector(".hub-import-preview");
    assert.equal(preview.hidden, false);
    assert.match(preview.textContent, /1 modo novo/);
    assert.match(preview.textContent, /2 estilos novos/);
    assert.match(
      preview.textContent,
      /modos personalizados incluídos serão importados antes/,
    );

    const applyBtn = host
      .querySelectorAll("button")
      .find((b) => b.textContent === "Aplicar importação");
    assert.ok(applyBtn);
    applyBtn.fire("click");
    await flush();

    assert.ok(refreshCount >= 2, "ctx.refresh() called on import");
    assert.match(host.textContent, /Modo Importado/);
    const defaultOptions = host
      .querySelector(".styles-default-select-wrap")
      .querySelectorAll("option");
    assert.ok(
      defaultOptions.some(
        (o) => (o.getAttribute("value") || o.value) === "mode:m-imported",
      ),
      "imported mode immediately available in Other apps selector",
    );

    host.remove();
  } finally {
    globalThis.window.__TAURI_INTERNALS__.invoke = prevInvoke;
  }
});
