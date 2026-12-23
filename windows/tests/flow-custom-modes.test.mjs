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
