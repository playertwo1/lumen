import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { tick as flush } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener = () => {};
window.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR", dataset: {} };
document.visibilityState = "hidden";
globalThis.window.__TAURI_INTERNALS__ = internals;
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const originalInvoke = internals.invoke;
const { dictationPage } = await import("../src/hub/pages/dictation.ts");

function makeCtx(navigated) {
  const status = {
    prefs: { enabled: true, key: "right_ctrl", keepDays: 30, mic: "" },
    models: { whisper: { state: "ready" }, whisperMb: 1066 },
    mics: [],
    keys: "ok",
    platform: "windows",
  };
  return {
    hero: (_id, _title, _sub, actions = []) => {
      const box = root();
      for (const a of actions) box.append(a);
      return box;
    },
    status,
    refresh: async () => status,
    setPrefs: async (change) => change(status.prefs),
    navigate: (id) => {
      navigated.push(id);
    },
  };
}

beforeEach(() => {
  resetCalls();
  internals.invoke = originalInvoke;
  document.activeElement = document.body;
});

test("startCapture locks both recordMeeting and recordIdea on double-click or cross-click, preserves recording dot, and navigates on resolve", async () => {
  const startedModes = [];
  let pendingStart = null;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "flow_history") return [];
    if (cmd === "flow_stats") return { words: 0, seconds: 0, count: 0 };
    if (cmd === "notes_start") {
      startedModes.push(args?.mode);
      return await new Promise((resolve, reject) => {
        pendingStart = { resolve, reject };
      });
    }
    return originalInvoke(cmd, args);
  };

  const navigated = [];
  const page = root();
  const ctx = makeCtx(navigated);
  await dictationPage(page, ctx);
  await flush();

  const buttons = page.find("button");
  const recordMeeting = buttons.find((b) => b.textContent === "Gravar reunião");
  const recordIdea = buttons.find((b) => b.textContent === "Ditar ideia");
  assert.ok(recordMeeting && recordIdea, "both hero recording buttons render");

  const recDotBefore = recordMeeting.querySelector(".hub-rec");
  assert.ok(recDotBefore, "recordMeeting has leading .hub-rec dot span");

  // Double-click recordMeeting and cross-click recordIdea while pending
  recordMeeting.fire("click");
  recordMeeting.fire("click");
  recordIdea.fire("click");
  await flush();

  assert.deepEqual(
    startedModes,
    ["meeting"],
    "FlowBridge.startNote must be called only once while pending",
  );
  assert.equal(recordMeeting.disabled, true);
  assert.equal(recordIdea.disabled, true);
  assert.equal(recordMeeting.getAttribute("aria-busy"), "true");
  assert.equal(recordMeeting.getAttribute("aria-disabled"), "true");
  assert.equal(recordIdea.getAttribute("aria-busy"), null);
  assert.equal(recordMeeting.textContent, "Iniciando…");
  assert.equal(
    recordMeeting.querySelector(".hub-rec"),
    recDotBefore,
    "pending text update must preserve the .hub-rec child span",
  );

  pendingStart.resolve({ id: "note-1" });
  await flush();
  await flush();

  assert.deepEqual(navigated, ["notes"]);
  assert.equal(recordMeeting.disabled, false);
  assert.equal(recordIdea.disabled, false);
  assert.equal(recordMeeting.getAttribute("aria-busy"), null);
  assert.equal(recordMeeting.getAttribute("aria-disabled"), null);
  assert.equal(recordMeeting.textContent, "Gravar reunião");
  assert.equal(recordMeeting.querySelector(".hub-rec"), recDotBefore);
  ctx.onLeave?.();
});

test("startCapture restores both buttons and displays captureNotice when FlowBridge.startNote rejects", async () => {
  let startCalls = 0;
  let pendingStart = null;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "flow_history") return [];
    if (cmd === "flow_stats") return { words: 0, seconds: 0, count: 0 };
    if (cmd === "notes_start") {
      startCalls += 1;
      return await new Promise((resolve, reject) => {
        pendingStart = { resolve, reject };
      });
    }
    return originalInvoke(cmd, args);
  };

  const navigated = [];
  const page = root();
  const ctx = makeCtx(navigated);
  await dictationPage(page, ctx);
  await flush();

  const buttons = page.find("button");
  const recordMeeting = buttons.find((b) => b.textContent === "Gravar reunião");
  const recordIdea = buttons.find((b) => b.textContent === "Ditar ideia");
  assert.ok(recordMeeting && recordIdea);

  recordIdea.fire("click");
  recordMeeting.fire("click");
  await flush();

  assert.equal(startCalls, 1);
  assert.equal(recordIdea.disabled, true);
  assert.equal(recordMeeting.disabled, true);
  assert.equal(recordIdea.getAttribute("aria-busy"), "true");
  assert.equal(recordIdea.getAttribute("aria-disabled"), "true");
  assert.equal(recordIdea.textContent, "Iniciando…");

  pendingStart.reject(new Error("microphone busy"));
  await flush();
  await flush();

  assert.deepEqual(navigated, []);
  assert.equal(recordIdea.disabled, false);
  assert.equal(recordMeeting.disabled, false);
  assert.equal(recordIdea.getAttribute("aria-busy"), null);
  assert.equal(recordIdea.getAttribute("aria-disabled"), null);
  assert.equal(recordIdea.textContent, "Ditar ideia");

  const notice = page.querySelector(".ac-error");
  assert.ok(notice, "captureNotice slot exists");
  assert.equal(notice.hidden, false);
  assert.ok(notice.textContent.trim().length > 0);
  ctx.onLeave?.();
});
