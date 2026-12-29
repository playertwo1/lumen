// Dictation telemetry diagnostic copy button in flowsettings.ts:
// reuses copyDiagnosticButton to copy numeric-only aggregate stats from flow_dictation_diagnostic.

import { test } from "node:test";
import assert from "node:assert/strict";
import { settle } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, internals, sent } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
window.addEventListener = () => {};
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
document.documentElement = { lang: "pt-BR" };

const copied = [];
let failClipboard = false;
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    clipboard: {
      writeText: async (text) => {
        if (failClipboard) throw new Error("clipboard denied");
        copied.push(text);
      },
    },
  },
});

const { flowSettingsPage } = await import("../src/hub/pages/flowsettings.ts");

const DICTATION_DIAGNOSTIC =
  "Lumen 0.8.6 · Ditado (telemetria local)\nTentativas: 30 | Enviadas: 28 (93.3%) | Canceladas: 0\nFalhas: foco=1, transcricao=1, colagem=0";

async function mountSettings(t, { diagnostic = DICTATION_DIAGNOSTIC } = {}) {
  calls.length = 0;
  copied.length = 0;
  failClipboard = false;
  const original = internals.invoke;
  t.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "flow_dictation_diagnostic") {
      calls.push([cmd, args]);
      return diagnostic;
    }
    return original(cmd, args);
  });
  const page = root();
  const status = {
    prefs: {
      enabled: true,
      key: "right_alt",
      keyCombo: [],
      edge: "bottom",
      pillOffset: 0.5,
      hidePill: false,
      mic: "",
      keepDays: 30,
      cleanup: false,
      cleanupEngine: "claude",
      defaultStyle: "natural",
      summaryEngine: "claude",
      openAtLaunch: true,
      voice: false,
      muteOthers: true,
      voiceOutput: "system",
      voiceGender: "female",
      voiceViaChat: false,
      oneTapHandsFree: false,
      speechModel: "arara_pt_br",
      livePreview: false,
      boostQuiet: false,
      pillMascot: "none",
      commandButtons: null,
      cancelKey: "Escape",
      keepDictatedCopied: false,
    },
    models: {
      whisper: { state: "ready" },
      whisperMb: 1066,
    },
    mics: [],
    keys: "ok",
    platform: "windows",
    hasClaudeKey: false,
    autostarted: false,
    userName: null,
    summaryBackends: { claude: null, chatgpt: null, gemini: null, chat: null },
  };
  const pageCleanups = [];
  const ctx = {
    hero: root,
    status,
    refresh: async () => status,
    setPrefs: async (change) => change(status.prefs),
    addCleanup: (fn) => pageCleanups.push(fn),
  };
  await flowSettingsPage(page, ctx);
  t.after(() => {
    ctx.onLeave?.();
    for (const fn of pageCleanups.splice(0)) fn();
  });
  return {
    page,
    ctx,
    leavePage: () => {
      for (const fn of pageCleanups.splice(0)) fn();
    },
  };
}

const findButton = (el, text) =>
  el.find("button").find((b) => b.textContent === text) ?? null;

test("dictation diagnostic button invokes flow_dictation_diagnostic and copies numeric summary", async (t) => {
  const { page } = await mountSettings(t);
  const copy = findButton(page, "Copiar diagnóstico");
  assert.ok(copy, "Privacy card exposes the Copy Diagnostic button");
  assert.equal(sent("flow_dictation_diagnostic").length, 0);

  copy.fire("click");
  await settle();

  assert.equal(sent("flow_dictation_diagnostic").length, 1);
  assert.deepEqual(copied, [DICTATION_DIAGNOSTIC]);
  assert.equal(copy.textContent, "Diagnóstico copiado");
});

test("dictation diagnostic button reports failure when clipboard write rejects", async (t) => {
  const { page } = await mountSettings(t);
  failClipboard = true;
  const copy = findButton(page, "Copiar diagnóstico");
  assert.ok(copy);

  copy.fire("click");
  await settle();

  assert.equal(sent("flow_dictation_diagnostic").length, 1);
  assert.deepEqual(copied, []);
  assert.equal(copy.textContent, "Não foi possível copiar. Tente de novo.");
});

test("dictation diagnostic button treats a missing clipboard API as a failed copy", async (t) => {
  const { page } = await mountSettings(t);
  const saved = navigator.clipboard;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {},
  });
  t.after(() =>
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: saved },
    }),
  );
  const copy = findButton(page, "Copiar diagnóstico");
  copy.fire("click");
  await settle();

  assert.equal(copy.textContent, "Não foi possível copiar. Tente de novo.");
  // announce() escreve na região viva com um pequeno atraso.
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.match(
    document.body.querySelector('[data-live-region="polite"]')?.textContent ??
      "",
    /Não foi possível copiar\. Tente de novo\./,
  );
});

test("dictation diagnostic button goes back to its label about 2 s after copying", async (t) => {
  const { page } = await mountSettings(t);
  const copy = findButton(page, "Copiar diagnóstico");
  copy.fire("click");
  await settle();
  assert.equal(copy.textContent, "Diagnóstico copiado");

  await new Promise((resolve) => setTimeout(resolve, 2300));
  assert.equal(copy.textContent, "Copiar diagnóstico");
});

test("leaving the page clears the copy button's reset timer", async (t) => {
  const { page, leavePage } = await mountSettings(t);
  const copy = findButton(page, "Copiar diagnóstico");
  copy.fire("click");
  await settle();
  assert.equal(copy.textContent, "Diagnóstico copiado");

  leavePage();
  await new Promise((resolve) => setTimeout(resolve, 2300));
  assert.equal(copy.textContent, "Diagnóstico copiado");
});
