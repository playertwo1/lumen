import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { tick as flush } from "./helpers.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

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

const { voicePage } = await import("../src/hub/pages/voice.ts");

function makeCtx(status, navigated) {
  return {
    hero: root,
    get status() {
      return status;
    },
    refresh: async () => status,
    setPrefs: async (change) => {
      change(status.prefs);
    },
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

test("OK Lumen with voiceViaChat and Whisper ready shows no missing-key or missing-model warning", async () => {
  const navigated = [];
  const status = {
    prefs: {
      voice: true,
      voiceViaChat: true,
      voiceOutput: "system",
      voiceGender: "female",
    },
    hasClaudeKey: false,
    models: {
      whisper: { state: "ready" },
      whisperMb: 1066,
    },
  };
  const page = root();
  await voicePage(page, makeCtx(status, navigated));
  await flush();

  assert.deepEqual(
    page.find(".hub-warn"),
    [],
    "voiceViaChat + Whisper ready should not warn about Claude key or missing speech model",
  );
});

test("OK Lumen warns about Claude key only when voiceViaChat is off, and redraws in place preserving focus on toggle", async () => {
  const navigated = [];
  const status = {
    prefs: {
      voice: true,
      voiceViaChat: false,
      voiceOutput: "system",
      voiceGender: "female",
    },
    hasClaudeKey: false,
    models: {
      whisper: { state: "ready" },
      whisperMb: 1066,
    },
  };
  const page = root();
  document.body.append(page);
  await voicePage(page, makeCtx(status, navigated));
  await flush();

  const warns = page.find(".hub-warn");
  assert.equal(warns.length, 1);

  const modelsBtnBefore = page.querySelector(
    '[data-focus-key="model-installed-whisper"]',
  );
  assert.ok(modelsBtnBefore, "modelsControl renders inside Listening card");

  // Toggle voiceViaChat on -> should update pref and redraw Listening card in place without ctx.navigate("voice").
  const viaChatToggle = page.querySelector(
    '[data-focus-key="voice-via-chat-toggle"]',
  );
  assert.ok(viaChatToggle);
  viaChatToggle.focus();
  viaChatToggle.fire("click");
  await flush();

  assert.equal(status.prefs.voiceViaChat, true);
  assert.deepEqual(
    navigated,
    [],
    "toggling voiceViaChat must not call ctx.navigate('voice')",
  );
  assert.deepEqual(
    page.find(".hub-warn"),
    [],
    "Claude warning disappears in place after enabling voiceViaChat",
  );
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "voice-via-chat-toggle",
    "focus remains on voiceViaChat toggle after in-place redraw",
  );
  assert.equal(
    page.querySelector('[data-focus-key="model-installed-whisper"]'),
    modelsBtnBefore,
    "modelsControl remains mounted without recreation across toggle redraws",
  );
});

test("OK Lumen with voiceViaChat on still warns when no speech model is downloaded, and clears warning in place when Whisper becomes ready", async () => {
  const navigated = [];
  const status = {
    prefs: {
      voice: true,
      voiceViaChat: true,
      voiceOutput: "system",
      voiceGender: "female",
    },
    hasClaudeKey: false,
    models: {
      whisper: { state: "missing" },
      whisperMb: 1066,
    },
  };
  const page = root();
  document.body.append(page);
  const ctx = makeCtx(status, navigated);
  await voicePage(page, ctx);
  await flush();

  assert.equal(page.find(".hub-warn").length, 1);

  // Toggling wake off clears warning in place and preserves focus
  const wakeToggle = page.querySelector('[data-focus-key="voice-wake-toggle"]');
  assert.ok(wakeToggle);
  wakeToggle.focus();
  wakeToggle.fire("click");
  await flush();
  assert.equal(status.prefs.voice, false);
  assert.deepEqual(navigated, []);
  assert.equal(page.find(".hub-warn").length, 0);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "voice-wake-toggle",
  );

  // Turn wake back on -> warning returns
  page.querySelector('[data-focus-key="voice-wake-toggle"]').fire("click");
  await flush();
  assert.equal(page.find(".hub-warn").length, 1);

  // Whisper finishes downloading -> onReady updates Listening card in place without ctx.navigate
  const modelsEl = page.querySelector(
    '[data-focus-key="model-download-whisper"]',
  )?.parentNode;
  assert.ok(modelsEl);
  modelsEl.isConnected = true;
  emit("speech-models", { whisper: { state: "ready" }, whisperMb: 1066 });
  await flush();
  assert.deepEqual(navigated, []);
  assert.equal(page.find(".hub-warn").length, 0);

  ctx.onLeave?.();
});

test("voiceOutput switches to ElevenLabs in place preserving focus and elevenKey surfaces empty, secretSet, and secretClear errors", async () => {
  let secretStored = false;
  let failSet = false;
  let failClear = false;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "secret_present") return secretStored;
    if (cmd === "secret_set") {
      if (failSet) throw new Error("keyring unavailable");
      secretStored = true;
      return undefined;
    }
    if (cmd === "secret_clear") {
      if (failClear) throw new Error("Windows Credential Manager error 1312");
      secretStored = false;
      return undefined;
    }
    return originalInvoke(cmd, args);
  };

  const navigated = [];
  const status = {
    prefs: {
      voice: false,
      voiceViaChat: true,
      voiceOutput: "system",
      voiceGender: "female",
    },
    hasClaudeKey: true,
    models: {
      whisper: { state: "ready" },
      whisperMb: 1066,
    },
  };
  const page = root();
  document.body.append(page);
  await voicePage(page, makeCtx(status, navigated));
  await flush();

  const elevenBtn = page.querySelector(
    '[data-focus-key="voice-output-elevenlabs"]',
  );
  assert.ok(elevenBtn);
  elevenBtn.focus();
  elevenBtn.fire("click");
  await flush();
  await flush();

  assert.equal(status.prefs.voiceOutput, "elevenlabs");
  assert.deepEqual(navigated, [], "switching voiceOutput does not navigate");
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "voice-output-elevenlabs",
    "focus stays on ElevenLabs segmented button",
  );

  // 1. Empty submit shows .err, aria-invalid="true", aria-describedby, and assertive error message
  const input = page.querySelector('[data-focus-key="voice-elevenlabs-input"]');
  const saveBtn = page.querySelector(
    '[data-focus-key="voice-elevenlabs-save"]',
  );
  assert.ok(input && saveBtn);
  input.value = "   ";
  saveBtn.fire("click");
  await flush();

  assert.ok(
    input.classList.contains("err"),
    "empty submit adds .err class to input",
  );
  assert.equal(input.getAttribute("aria-invalid"), "true");
  const errId = input.getAttribute("aria-describedby");
  assert.ok(errId, "input has aria-describedby pointing to error slot");
  const errSlot = page.find(".ac-error").find((el) => el.id === errId);
  assert.ok(errSlot, "linked .ac-error notice slot exists");
  assert.equal(errSlot.hidden, false);
  assert.ok(errSlot.textContent.trim().length > 0);

  // 2. Editing input clears .err, aria-invalid, and hides error notice
  input.value = "sk-test-key";
  input.fire("input");
  await flush();
  assert.equal(input.classList.contains("err"), false);
  assert.equal(input.getAttribute("aria-invalid"), null);
  assert.equal(errSlot.hidden, true);

  // 3. Bridge.secretSet rejection shows .err, aria-invalid, and assertive error message
  failSet = true;
  saveBtn.fire("click");
  await flush();
  assert.ok(input.classList.contains("err"));
  assert.equal(input.getAttribute("aria-invalid"), "true");
  assert.equal(errSlot.hidden, false);
  assert.ok(errSlot.textContent.trim().length > 0);

  // 4. Successful save redraws to saved state with Remove button
  failSet = false;
  saveBtn.fire("click");
  await flush();
  await flush();
  const removeBtn = page.querySelector(
    '[data-focus-key="voice-elevenlabs-remove"]',
  );
  assert.ok(removeBtn, "saved state shows Remove button");
  assert.equal(errSlot.hidden, true);

  // 5. Bridge.secretClear rejection shows assertive error message linked to Remove button
  failClear = true;
  removeBtn.fire("click");
  await flush();
  assert.equal(removeBtn.getAttribute("aria-invalid"), "true");
  assert.equal(removeBtn.getAttribute("aria-describedby"), errSlot.id);
  assert.equal(errSlot.hidden, false);
  assert.ok(errSlot.textContent.trim().length > 0);
});
