// Centralized Hub preference save failure rollback, shell error toast with retry/dismiss,
// control-sync helpers, unmount safety, and command palette assertive error announcements.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { tick as flush } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

const dom = installFakeDom();
const { root } = dom;
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
window.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR", dataset: {} };
document.visibilityState = "hidden";
globalThis.window.__TAURI_INTERNALS__ = internals;
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
  clear: () => storage.clear(),
};

const originalInvoke = internals.invoke;

const { setLanguage } = await import("../src/i18n/i18n.ts");
const { h } = await import("../src/views/dom.ts");
const { ensureLiveRegions } = await import("../src/core/live-region.ts");
const { select, segmented, syncSelect, syncSegmented, syncToggle, toggle } =
  await import("../src/hub/ui.ts");
const { startHub } = await import("../src/hub/shell.ts");
const { flowSettingsPage } = await import("../src/hub/pages/flowsettings.ts");
const { voicePage } = await import("../src/hub/pages/voice.ts");
const { stylesPage } = await import("../src/hub/pages/styles.ts");
const { dictationPage } = await import("../src/hub/pages/dictation.ts");
const { onboardingPage } = await import("../src/hub/pages/onboarding.ts");
const { createCommandIndex } = await import("../src/hub/command-index.ts");
const { createCommandPalette } = await import("../src/hub/command-palette.ts");

const CATALOG = [
  { id: "lock", icon: "lock", label: "Lock", ladoLigado: true },
  { id: "mute", icon: "mute", label: "Mute", ladoLigado: true },
  { id: "next", icon: "next", label: "Next", ladoLigado: true },
];

async function settle(ms = 65) {
  await flush();
  await new Promise((r) => setTimeout(r, ms));
  await flush();
}

function makeStatus(prefOverrides = {}) {
  return {
    platform: "windows",
    keys: "ok",
    hasClaudeKey: false,
    mics: [{ name: "USB Mic" }, { name: "Headset USB" }],
    models: {
      whisper: { state: "ready" },
      whisperMb: 1066,
    },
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
      cleanup: false,
      cleanupEngine: "claude",
      defaultStyle: "natural",
      voice: false,
      voiceOutput: "system",
      voiceGender: "female",
      voiceViaChat: false,
      ...prefOverrides,
    },
  };
}

function makeStandaloneCtx(status, setPrefsImpl) {
  const cleanups = [];
  const ctx = {
    hero: root,
    get status() {
      return status;
    },
    refresh: async () => status,
    setPrefs: setPrefsImpl,
    navigate: () => {},
    addCleanup: (fn) => cleanups.push(fn),
    dispose: () => {
      for (const fn of cleanups.splice(0)) fn();
    },
  };
  return ctx;
}

function stubHubIpc(status, handlers = {}) {
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd in handlers) {
      const hdl = handlers[cmd];
      return typeof hdl === "function" ? hdl(args) : hdl;
    }
    if (cmd === "flow_status") return status;
    if (cmd === "mochi_button_catalog") return CATALOG;
    if (cmd === "flow_check_cancel_key") return null;
    if (cmd === "flow_styles") return [];
    if (cmd === "flow_modes_list") return [];
    if (cmd === "flow_history") return [];
    if (cmd === "flow_stats") {
      return {
        todayWords: 0,
        todayDictations: 0,
        totalWords: 0,
        totalDictations: 0,
        streakDays: 0,
        averageWpm: 0,
      };
    }
    if (cmd === "flow_open_apps") return [];
    if (cmd === "take_pending_hub_page") return null;
    if (cmd === "settings_get") return {};
    return undefined;
  };
}

let unhandledRejections = [];
const onUnhandled = (reason) => {
  unhandledRejections.push(reason);
};
process.on("unhandledRejection", onUnhandled);

beforeEach(() => {
  unhandledRejections = [];
  resetCalls();
  internals.invoke = originalInvoke;
  setLanguage("pt-BR");
  document.activeElement = document.body;
  localStorage.clear();
  // Mark onboarding completed so startHub does not auto-route away from requested pages.
  localStorage.setItem(
    "lumen.hub.onboarding.v2",
    JSON.stringify({ status: "completed", step: "workflow" }),
  );
});

test("ui.ts syncToggle, syncSegmented, and syncSelect restore visual and ARIA state", () => {
  const sw = toggle(false, () => {}, "Ativar");
  sw.fire("click");
  assert.equal(sw.classList.contains("on"), true);
  assert.equal(sw.getAttribute("aria-checked"), "true");
  syncToggle(sw, false);
  assert.equal(sw.classList.contains("on"), false);
  assert.equal(sw.getAttribute("aria-checked"), "false");

  const seg = segmented(
    [
      ["a", "A"],
      ["b", "B"],
    ],
    "a",
    () => {},
  );
  const buttons = seg.querySelectorAll("button");
  buttons[1].fire("click");
  assert.equal(buttons[1].classList.contains("on"), true);
  assert.equal(buttons[1].getAttribute("aria-pressed"), "true");
  syncSegmented(seg, "a");
  assert.equal(buttons[0].classList.contains("on"), true);
  assert.equal(buttons[0].getAttribute("aria-pressed"), "true");
  assert.equal(buttons[1].classList.contains("on"), false);
  assert.equal(buttons[1].getAttribute("aria-pressed"), "false");

  const sel = select(
    [
      ["x", "X"],
      ["y", "Y"],
    ],
    "x",
    () => {},
    "Escolha",
  );
  sel.value = "y";
  syncSelect(sel, "x");
  assert.equal(sel.value, "x");
});

test("shell.ts setPrefs rolls back, coalesces failures, shows crimson error toast with retry and dismiss, and resyncs on retry success", async () => {
  const status = makeStatus({ enabled: true, hidePill: false });
  let shouldFail = true;
  const savedSnapshots = [];
  stubHubIpc(status, {
    flow_set_prefs: async ({ prefs }) => {
      if (shouldFail) throw new Error("IPC_INTERNAL_DISK_FULL");
      savedSnapshots.push({ ...prefs });
      status.prefs = { ...prefs };
    },
  });

  const hubRoot = root();
  document.body.append(hubRoot);
  const hub = await startHub(hubRoot, {
    version: "test",
    flowPages: {
      flowsettings: flowSettingsPage,
      kanban: (c) => c.append(h("h1", { text: "Kanban" })),
    },
    renderNotch: async () => {},
  });
  hub.navigate("flowsettings");
  await flush();

  const enabledToggle = hubRoot.querySelector(
    '[data-focus-key="flow-keys-enabled"]',
  );
  const hidePillToggle = hubRoot.querySelector(
    '[data-focus-key="flow-keys-hide-pill"]',
  );
  assert.ok(enabledToggle);
  assert.ok(hidePillToggle);
  assert.equal(enabledToggle.getAttribute("aria-checked"), "true");
  assert.equal(hidePillToggle.getAttribute("aria-checked"), "false");

  // Rapid consecutive failures: first enabledToggle, then hidePillToggle
  enabledToggle.fire("click");
  await flush();
  assert.equal(enabledToggle.getAttribute("aria-checked"), "true");

  hidePillToggle.fire("click");
  await flush();
  assert.equal(hidePillToggle.getAttribute("aria-checked"), "false");

  const toast = hubRoot.querySelector(".hub-prefs-toast");
  assert.ok(toast, "floating prefs error toast is mounted in shell");
  assert.equal(toast.hidden, false);
  assert.equal(toast.getAttribute("role"), "alert");
  assert.match(toast.textContent, /Não foi possível salvar/);
  assert.doesNotMatch(
    toast.textContent,
    /IPC_INTERNAL_DISK_FULL/,
    "never leaks raw IPC errors",
  );

  // Retry succeeds -> replays latest failed mutator (hidePill = true) and clears toast
  shouldFail = false;
  const retryBtn = toast.querySelector('[data-prefs-retry="true"]');
  assert.ok(retryBtn);
  retryBtn.fire("click");
  await flush();

  assert.equal(toast.hidden, true, "toast clears after successful retry");
  assert.equal(savedSnapshots.length, 1);
  assert.equal(savedSnapshots[0].hidePill, true);
  assert.equal(
    hidePillToggle.getAttribute("aria-checked"),
    "true",
    "control syncs to retried saved value",
  );

  // Trigger another failure and test dismiss button
  shouldFail = true;
  hidePillToggle.fire("click");
  await flush();
  assert.equal(toast.hidden, false);
  const dismissBtn = toast.querySelector('[data-prefs-dismiss="true"]');
  assert.ok(dismissBtn);
  dismissBtn.fire("click");
  await flush();
  assert.equal(toast.hidden, true, "dismiss button hides toast");

  assert.deepEqual(unhandledRejections, []);
  hubRoot.remove();
});

test("navigating away while setPrefs is in flight rolls back status.prefs without stale toast or detached DOM updates", async () => {
  const status = makeStatus({ enabled: true });
  let rejectSave;
  stubHubIpc(status, {
    flow_set_prefs: () =>
      new Promise((_, reject) => {
        rejectSave = reject;
      }),
  });

  const hubRoot = root();
  document.body.append(hubRoot);
  const hub = await startHub(hubRoot, {
    version: "test",
    flowPages: {
      flowsettings: flowSettingsPage,
      kanban: (c) => c.append(h("h1", { text: "Kanban" })),
    },
    renderNotch: async () => {},
  });
  hub.navigate("flowsettings");
  await flush();

  const enabledToggle = hubRoot.querySelector(
    '[data-focus-key="flow-keys-enabled"]',
  );
  enabledToggle.fire("click");
  await flush();

  // Navigate away before flow_set_prefs rejects
  hub.navigate("kanban");
  await flush();

  rejectSave(new Error("late failure"));
  await settle();

  const toast = hubRoot.querySelector(".hub-prefs-toast");
  assert.equal(
    toast.hidden,
    true,
    "no stale toast appears on the new page after navigating away",
  );
  assert.equal(
    enabledToggle.getAttribute("aria-checked"),
    "false",
    "unmounted page skips stale DOM rollback callback",
  );
  assert.deepEqual(unhandledRejections, []);
  hubRoot.remove();
});

test("flowsettings.ts rolls back controls and eager derived UI (edge notice, mascot, summary, selectedMic) on failure", async () => {
  const status = makeStatus({
    edge: "bottom",
    mic: "",
    pillMascot: "arara",
    summaryEngine: "claude",
    oneTapHandsFree: false,
    keepDays: 30,
  });
  let micRestartCalls = 0;
  stubHubIpc(status, {
    flow_set_prefs: async () => {
      throw new Error("save failed");
    },
    flow_mic_test_start: async () => {
      micRestartCalls += 1;
    },
  });

  const page = root();
  document.body.append(page);
  const ctx = makeStandaloneCtx(status, async () => {
    throw new Error("save failed");
  });
  await flowSettingsPage(page, ctx);
  await flush();

  // Edge segmented control + pillAppearanceNoticeEl
  const hiddenEdgeBtn = page.querySelector(
    '[data-focus-key="flow-keys-edge-hidden"]',
  );
  const bottomEdgeBtn = page.querySelector(
    '[data-focus-key="flow-keys-edge-bottom"]',
  );
  assert.ok(hiddenEdgeBtn && bottomEdgeBtn);
  hiddenEdgeBtn.fire("click");
  await flush();
  assert.equal(bottomEdgeBtn.getAttribute("aria-pressed"), "true");
  assert.equal(hiddenEdgeBtn.getAttribute("aria-pressed"), "false");
  assert.equal(
    page.querySelector(".hub-warn")?.textContent.includes("borda Escondida") ??
      false,
    false,
    "pillAppearanceNoticeEl reverts from hidden warning",
  );

  // Fallback inline assertive error banner is visible on standalone failure
  const inlineErr = page.querySelector(".hub-prefs-error");
  assert.ok(inlineErr);
  assert.equal(inlineErr.hidden, false);
  assert.equal(inlineErr.getAttribute("role"), "alert");

  // Mic select + selectedMic (must not restart mic test on failure)
  const selects = page.find("select");
  const micSelect = selects.find((s) =>
    s.find("option").some((o) => o.getAttribute("value") === "USB Mic"),
  );
  assert.ok(micSelect);
  micSelect.value = "USB Mic";
  micSelect.fire("change");
  await flush();
  assert.equal(micSelect.value, "");
  assert.equal(micRestartCalls, 0);

  // Summary engine select + summaryNote
  const summarySelect = selects.find((s) =>
    s.find("option").some((o) => o.getAttribute("value") === "chatgpt"),
  );
  assert.ok(summarySelect);
  summarySelect.value = "chatgpt";
  summarySelect.fire("change");
  await flush();
  assert.equal(summarySelect.value, "claude");
  assert.match(page.textContent, /Com o Claude/);

  // Keep days select in privacy card
  const keepDaysSelect = page.querySelector(
    '[data-focus-key="flow-privacy-keep-days"]',
  );
  assert.ok(keepDaysSelect);
  keepDaysSelect.value = "0";
  keepDaysSelect.fire("change");
  await flush();
  assert.equal(
    page.querySelector('[data-focus-key="flow-privacy-keep-days"]').value,
    "30",
  );

  assert.deepEqual(unhandledRejections, []);
  ctx.dispose();
  page.remove();
});

test("voice.ts rolls back wake, voiceViaChat, voiceOutput, and voiceGender on failure", async () => {
  const status = makeStatus({
    voice: false,
    voiceViaChat: false,
    voiceOutput: "elevenlabs",
    voiceGender: "female",
  });
  const page = root();
  document.body.append(page);
  const ctx = makeStandaloneCtx(status, async () => {
    throw new Error("save failed");
  });
  await voicePage(page, ctx);
  await flush();

  const wake = page.querySelector('[data-focus-key="voice-wake-toggle"]');
  wake.fire("click");
  await flush();
  assert.equal(
    page
      .querySelector('[data-focus-key="voice-wake-toggle"]')
      .getAttribute("aria-checked"),
    "false",
  );

  const maleBtn = page.querySelector('[data-focus-key="voice-gender-male"]');
  const femaleBtn = page.querySelector(
    '[data-focus-key="voice-gender-female"]',
  );
  assert.ok(maleBtn && femaleBtn);
  maleBtn.fire("click");
  await flush();
  assert.equal(femaleBtn.getAttribute("aria-pressed"), "true");
  assert.equal(maleBtn.getAttribute("aria-pressed"), "false");

  const offOutputBtn = page.querySelector(
    '[data-focus-key="voice-output-off"]',
  );
  offOutputBtn.fire("click");
  await flush();
  assert.equal(
    page
      .querySelector('[data-focus-key="voice-output-elevenlabs"]')
      .getAttribute("aria-pressed"),
    "true",
  );

  assert.deepEqual(unhandledRejections, []);
  ctx.dispose();
  page.remove();
});

test("styles.ts rolls back cleanup toggle, .dimmed, .is-passive, cleanupEngine, and defaultStyle on failure", async () => {
  const status = makeStatus({
    cleanup: false,
    cleanupEngine: "claude",
    defaultStyle: "natural",
  });
  stubHubIpc(status);
  const page = root();
  document.body.append(page);
  const ctx = makeStandaloneCtx(status, async () => {
    throw new Error("save failed");
  });
  await stylesPage(page, ctx);
  await flush();

  const cleanupToggle = page.querySelector('[role="switch"]');
  assert.ok(cleanupToggle);
  assert.equal(cleanupToggle.getAttribute("aria-checked"), "false");
  const keyNote = page.querySelector(".hub-warn-action");
  assert.ok(keyNote);
  assert.equal(keyNote.classList.contains("is-passive"), true);

  cleanupToggle.fire("click");
  await flush();
  assert.equal(cleanupToggle.getAttribute("aria-checked"), "false");
  assert.equal(cleanupToggle.classList.contains("on"), false);
  assert.equal(
    keyNote.classList.contains("is-passive"),
    true,
    "keyNote restores .is-passive on failure",
  );

  const selects = page.find("select");
  const engineSelect = selects.find((s) =>
    s.find("option").some((o) => o.getAttribute("value") === "chatgpt"),
  );
  assert.ok(engineSelect);
  engineSelect.value = "chatgpt";
  engineSelect.fire("change");
  await flush();
  assert.equal(engineSelect.value, "claude");

  const defaultSelect = selects.find((s) =>
    s.find("option").some((o) => o.getAttribute("value") === "polished"),
  );
  assert.ok(defaultSelect);
  defaultSelect.value = "polished";
  defaultSelect.fire("change");
  await flush();
  assert.equal(defaultSelect.value, "natural");

  assert.deepEqual(unhandledRejections, []);
  ctx.dispose();
  page.remove();
});

test("dictation.ts rolls back micSelect and enableToggle without navigating or restarting mic test on failure", async () => {
  const status = makeStatus({ enabled: false, mic: "" });
  stubHubIpc(status);
  let navigated = 0;
  const page = root();
  document.body.append(page);
  const ctx = {
    ...makeStandaloneCtx(status, async () => {
      throw new Error("save failed");
    }),
    navigate: () => {
      navigated += 1;
    },
  };
  await dictationPage(page, ctx);
  await flush();

  const enableToggle = page.querySelector('[role="switch"]');
  assert.ok(enableToggle);
  enableToggle.fire("click");
  await flush();
  assert.equal(enableToggle.getAttribute("aria-checked"), "false");
  assert.equal(navigated, 0, "does not navigate on failed save");

  const micSelect = page
    .find("select")
    .find((s) =>
      s.find("option").some((o) => o.getAttribute("value") === "USB Mic"),
    );
  assert.ok(micSelect);
  micSelect.value = "USB Mic";
  micSelect.fire("change");
  await flush();
  assert.equal(micSelect.value, "");

  assert.deepEqual(unhandledRejections, []);
  ctx.dispose();
  page.remove();
});

test("onboarding.ts suppresses duplicate shell toast when flow_set_prefs fails", async () => {
  const status = makeStatus({ enabled: false, mic: "" });
  stubHubIpc(status, {
    flow_set_prefs: async () => {
      throw new Error("disk full");
    },
  });

  const hubRoot = root();
  document.body.append(hubRoot);
  const hub = await startHub(hubRoot, {
    version: "test",
    flowPages: {
      onboarding: onboardingPage,
      kanban: (c) => c.append(h("h1", { text: "Kanban" })),
    },
    renderNotch: async () => {},
  });
  hub.navigate("onboarding");
  await flush();

  hubRoot.querySelector('[data-onboarding-step="dictation"]').fire("click");
  await flush();

  const enableSwitch = hubRoot.querySelector('[role="switch"]');
  enableSwitch.fire("click");
  await settle();

  const inlineBanner = hubRoot.querySelector(".ob-prefs-error");
  const shellToast = hubRoot.querySelector(".hub-prefs-toast");
  assert.equal(inlineBanner.hidden, false, "onboarding inline banner is shown");
  assert.equal(
    shellToast.hidden,
    true,
    "shell toast is suppressed so onboarding does not show duplicate error banners",
  );
  assert.deepEqual(unhandledRejections, []);
  hubRoot.remove();
});

test("command-palette toggle-dictation catches rejections and false returns with assertive announcement", async () => {
  const regions = ensureLiveRegions(document);
  const makePalette = (setPrefsImpl) => {
    const index = createCommandIndex({
      getPages: () => [],
      getPageTitle: (id) => id,
      getPageIcon: () => "mic",
      getVisiblePages: () => new Set(["dictation"]),
      getPlatform: () => "windows",
      getDictationEnabled: () => false,
      loadLocalData: async () => ({
        tasks: [],
        notes: [],
        snippets: [],
        words: [],
        replacements: [],
        boardCards: [],
        sessions: [],
      }),
    });
    const mount = root();
    document.body.append(mount);
    const palette = createCommandPalette({
      index,
      navigate: () => {},
      setPrefs: setPrefsImpl,
      getDictationEnabled: () => false,
      mountTarget: mount,
    });
    return { mount, palette };
  };

  for (const mode of ["false-return", "reject"]) {
    const { mount, palette } = makePalette(async () => {
      if (mode === "false-return") return false;
      throw new Error("ipc down");
    });
    palette.open();
    await flush();
    const input = mount.find("input")[0];
    input.value = ">ativar ditado";
    input.fire("input");
    await flush();
    input.fire("keydown", { key: "ArrowDown" });
    input.fire("keydown", { key: "Enter" });
    await settle(80);
    assert.match(
      regions.assertive.textContent,
      /Não foi possível alterar o ditado/,
      `assertive error announced (${mode})`,
    );
    palette.destroy();
    mount.remove();
  }

  assert.deepEqual(unhandledRejections, []);
});
