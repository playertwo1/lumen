import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";
import { tick as flush } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener = () => {};
window.removeEventListener ??= () => {};
document.documentElement = { lang: "en", dataset: {} };
document.visibilityState = "hidden";
globalThis.window.__TAURI_INTERNALS__ = internals;
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const originalInvoke = internals.invoke;
const here = dirname(fileURLToPath(import.meta.url));

const { setLanguage } = await import("../src/i18n/i18n.ts");
const { flowSettingsPage } = await import("../src/hub/pages/flowsettings.ts");
const { isShortcutRecording } = await import("../src/hub/shortcut-recorder.ts");

function makeStatus(overrides = {}) {
  const { prefs: prefOverrides, ...rest } = overrides;
  return {
    platform: "windows",
    keys: "ok",
    mics: [{ name: "USB Mic" }],
    models: {
      whisper: { state: "ready" },
      whisperMb: 1066,
    },
    ...rest,
    prefs: {
      enabled: true,
      key: "right_ctrl",
      keyCombo: [],
      edge: "bottom",
      pillOffset: 0.5,
      hidePill: false,
      oneTapHandsFree: false,
      cancelKey: "Escape",
      keepDictatedCopied: false,
      commandMode: true,
      commandButtons: null,
      mic: "",
      muteOthers: false,
      boostQuiet: false,
      speechModel: "whisper",
      pillMascot: "arara",
      livePreview: false,
      summaryEngine: "claude",
      openAtLaunch: false,
      keepDays: 30,
      keepAudio: true,
      ...(prefOverrides ?? {}),
    },
  };
}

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

const CATALOG = [
  { id: "lock", icon: "lock", label: "Lock", ladoLigado: true },
  { id: "mute", icon: "mute", label: "Mute", ladoLigado: true },
  { id: "next", icon: "next", label: "Next", ladoLigado: true },
];

beforeEach(() => {
  resetCalls();
  internals.invoke = originalInvoke;
  setLanguage("en");
  document.activeElement = document.body;
});

test("Flow Settings Keys and Privacy controls update in place without ctx.navigate, preserving focus and active mic test", async () => {
  let micTestStarted = false;
  let micTestStopped = false;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "mochi_button_catalog") return CATALOG;
    if (cmd === "flow_mic_test_start") {
      micTestStarted = true;
      return undefined;
    }
    if (cmd === "flow_mic_test_stop") {
      micTestStopped = true;
      return undefined;
    }
    return originalInvoke(cmd, args);
  };

  const navigated = [];
  const status = makeStatus();
  const page = root();
  document.body.append(page);
  const ctx = makeCtx(status, navigated);
  await flowSettingsPage(page, ctx);
  await flush();

  // Start mic test in Microphone card
  const micBtn = page
    .find("button")
    .find((b) => b.textContent.includes("Testar microfone"));
  assert.ok(micBtn, "mic test button is present");
  micBtn.fire("click");
  await flush();
  assert.equal(micTestStarted, true, "mic test started");
  assert.equal(micTestStopped, false);

  // Toggle oneTapHandsFree -> updates in place, keeps focus, does not navigate or stop mic test
  const oneTap = page.querySelector('[data-focus-key="flow-keys-one-tap"]');
  assert.ok(oneTap);
  oneTap.focus();
  oneTap.fire("click");
  await flush();
  assert.equal(status.prefs.oneTapHandsFree, true);
  assert.deepEqual(navigated, []);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "flow-keys-one-tap",
  );
  assert.equal(micTestStopped, false, "mic test continues running");

  // Toggle keepDictatedCopied -> updates in place, keeps focus
  const keepCopied = page.querySelector(
    '[data-focus-key="flow-keys-keep-copied"]',
  );
  assert.ok(keepCopied);
  keepCopied.focus();
  keepCopied.fire("click");
  await flush();
  assert.equal(status.prefs.keepDictatedCopied, true);
  assert.deepEqual(navigated, []);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "flow-keys-keep-copied",
  );

  // Toggle commandMode -> updates in place, keeps focus
  const cmdMode = page.querySelector(
    '[data-focus-key="flow-keys-command-mode"]',
  );
  assert.ok(cmdMode);
  cmdMode.focus();
  cmdMode.fire("click");
  await flush();
  assert.equal(status.prefs.commandMode, false);
  assert.deepEqual(navigated, []);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "flow-keys-command-mode",
  );

  // Change dictation key to custom -> shows shortcut recorder row in place, keeps focus on select
  const keySelect = page.querySelector(
    '[data-focus-key="flow-keys-dictation-key"]',
  );
  assert.ok(keySelect);
  keySelect.focus();
  keySelect.value = "custom";
  keySelect.fire("change");
  await flush();
  assert.equal(status.prefs.key, "custom");
  assert.deepEqual(navigated, []);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "flow-keys-dictation-key",
  );

  // Start recording shortcut, then re-render Keys card -> active recorder is stopped cleanly
  const recordBtn = page.querySelector(
    '[data-focus-key="flow-keys-shortcut-record"]',
  );
  assert.ok(recordBtn, "custom shortcut recorder button appeared in place");
  recordBtn.fire("click");
  assert.equal(isShortcutRecording(), true);
  page.querySelector('[data-focus-key="flow-keys-one-tap"]').fire("click");
  await flush();
  assert.equal(
    isShortcutRecording(),
    false,
    "re-rendering Keys card stops active shortcut recorder",
  );

  // Privacy card: change keepDays to 0 -> disables keepAudioToggle in place, keeps focus on select
  const keepDays = page.querySelector(
    '[data-focus-key="flow-privacy-keep-days"]',
  );
  assert.ok(keepDays);
  keepDays.focus();
  keepDays.value = "0";
  keepDays.fire("change");
  await flush();
  assert.equal(status.prefs.keepDays, 0);
  assert.deepEqual(navigated, []);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "flow-privacy-keep-days",
  );
  assert.equal(
    page.querySelector('[data-focus-key="flow-privacy-keep-audio"]').disabled,
    true,
  );

  // Change keepDays back to 7, then toggle keepAudio -> updates in place, keeps focus
  const keepDays2 = page.querySelector(
    '[data-focus-key="flow-privacy-keep-days"]',
  );
  keepDays2.value = "7";
  keepDays2.fire("change");
  await flush();
  const keepAudio = page.querySelector(
    '[data-focus-key="flow-privacy-keep-audio"]',
  );
  assert.ok(!keepAudio.disabled);
  keepAudio.focus();
  keepAudio.fire("click");
  await flush();
  assert.equal(status.prefs.keepAudio, false);
  assert.deepEqual(navigated, []);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "flow-privacy-keep-audio",
  );
  assert.equal(
    micTestStopped,
    false,
    "mic test remains undisturbed throughout Keys and Privacy updates",
  );

  ctx.onLeave?.();
});

test("Command Button arrows expose accessible names with direction and command name, and keep focus predictably at boundaries", async () => {
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "mochi_button_catalog") return CATALOG;
    return originalInvoke(cmd, args);
  };

  const navigated = [];
  const status = makeStatus();
  const page = root();
  document.body.append(page);
  const ctx = makeCtx(status, navigated);
  await flowSettingsPage(page, ctx);
  await flush();

  const muteUp = page.querySelector('[data-focus-key="cmd-up-mute"]');
  const muteDown = page.querySelector('[data-focus-key="cmd-down-mute"]');
  assert.ok(muteUp && muteDown);
  assert.equal(muteUp.getAttribute("aria-label"), "Move up: Mute");
  assert.equal(muteDown.getAttribute("aria-label"), "Move down: Mute");

  // Move Mute up from index 1 to index 0 (top boundary -> cmd-up-mute becomes disabled -> focus moves to cmd-down-mute)
  muteUp.focus();
  muteUp.fire("click");
  await flush();
  assert.deepEqual(navigated, []);
  assert.deepEqual(status.prefs.commandButtons, ["mute", "lock", "next"]);
  assert.equal(
    page.querySelector('[data-focus-key="cmd-up-mute"]').disabled,
    true,
  );
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "cmd-down-mute",
    "focus shifts to opposite arrow when top boundary disables up arrow",
  );

  // Move Lock down from index 1 to index 2 (bottom boundary -> cmd-down-lock becomes disabled -> focus moves to cmd-up-lock)
  const lockDown = page.querySelector('[data-focus-key="cmd-down-lock"]');
  assert.ok(lockDown);
  lockDown.focus();
  lockDown.fire("click");
  await flush();
  assert.deepEqual(navigated, []);
  assert.deepEqual(status.prefs.commandButtons, ["mute", "next", "lock"]);
  assert.equal(
    page.querySelector('[data-focus-key="cmd-down-lock"]').disabled,
    true,
  );
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "cmd-up-lock",
    "focus shifts to opposite arrow when bottom boundary disables down arrow",
  );

  ctx.onLeave?.();
});

test("cancelKeyPicker updates tracked current key on valid save, reverts later conflicts to the new key, and binds ARIA error state", async () => {
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "mochi_button_catalog") return [];
    if (cmd === "flow_check_cancel_key") {
      if (args?.code === "F9") return "F9 já está em uso por outro atalho.";
      return null;
    }
    return originalInvoke(cmd, args);
  };

  const navigated = [];
  const status = makeStatus({ prefs: { cancelKey: "Escape" } });
  const page = root();
  document.body.append(page);
  const ctx = makeCtx(status, navigated);
  await flowSettingsPage(page, ctx);
  await flush();

  const pick = page.querySelector('[data-focus-key="flow-keys-cancel-key"]');
  assert.ok(pick);
  assert.equal(pick.value, "Escape");

  // 1. Valid change from Escape to F8
  pick.value = "F8";
  pick.fire("change");
  await flush();
  assert.equal(status.prefs.cancelKey, "F8");
  assert.equal(pick.getAttribute("aria-invalid"), null);

  // 2. Conflicting change to F9 -> reverts to F8 (not Escape!), sets aria-invalid & aria-describedby, shows message
  pick.value = "F9";
  pick.fire("change");
  await flush();
  assert.equal(
    pick.value,
    "F8",
    "conflict reverts to most recently saved key F8 instead of stale Escape",
  );
  assert.equal(pick.getAttribute("aria-invalid"), "true");
  const errId = pick.getAttribute("aria-describedby");
  assert.ok(errId, "cancelKey select has aria-describedby");
  const errEl = page.find(".ac-error").find((el) => el.id === errId);
  assert.ok(errEl, "linked sectionNoticeSlot exists");
  assert.equal(errEl.hidden, false);
  assert.equal(errEl.textContent, "F9 já está em uso por outro atalho.");

  // 3. Subsequent valid choice clears aria-invalid and error message
  pick.value = "F10";
  pick.fire("change");
  await flush();
  assert.equal(status.prefs.cancelKey, "F10");
  assert.equal(pick.getAttribute("aria-invalid"), null);
  assert.equal(errEl.hidden, true);

  ctx.onLeave?.();
});

test("hub.css defines shared invalid-control styles for .hub-input.err, .hub-input[aria-invalid='true'], and .hub-select[aria-invalid='true'] using --hub-red", () => {
  const css = readFileSync(join(here, "../src/hub/hub.css"), "utf8");
  assert.match(css, /\.hub-input\.err/);
  assert.match(css, /\.hub-input\[aria-invalid="true"\]/);
  assert.match(css, /\.hub-select\[aria-invalid="true"\]/);
  assert.match(css, /border-color:\s*var\(--hub-red\)/);
});
