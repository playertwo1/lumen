import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush, makeCtxFor, settle } from "./helpers.mjs";
import { calls, emit, internals, resetCalls } from "./tauri.mjs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) {
      return {
        url: new URL(specifier, context.parentURL).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) {
      return { format: "module", source: "", shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const dom = installFakeDom();
const { root } = dom;
document.visibilityState = "hidden";
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR", dataset: {} };
document.getElementById ??= (id) => document.body.querySelector(`#${id}`);
window.addEventListener = () => {};
window.removeEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const proto = Object.getPrototypeOf(root());
proto.disabled = false;
proto.scrollIntoView = () => {};
Object.defineProperty(proto, "isConnected", {
  get() {
    let cur = this;
    while (cur) {
      if (cur === document.body) return true;
      cur = cur.parentNode ?? cur.parentElement ?? null;
    }
    return false;
  },
  configurable: true,
});
const origQuerySelector = proto.querySelector;
proto.querySelector = function (selector) {
  if (selector.startsWith("[")) {
    const m = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
    if (m) {
      const [, attr, val] = m;
      return (
        [...this.walk()].find((el) =>
          val === undefined
            ? el.getAttribute(attr) !== null
            : el.getAttribute(attr) === val,
        ) ?? null
      );
    }
  }
  if (selector.startsWith(".") || selector.startsWith("#")) {
    return origQuerySelector.call(this, selector);
  }
  return this.find(selector)[0] ?? null;
};

const { setLanguage } = await import("../src/i18n/i18n.ts");
const {
  ONBOARDING_DISMISSED_KEY,
  ONBOARDING_STATE_KEY,
  readOnboardingState,
  shouldAutoRouteToOnboarding,
  skipOnboarding,
} = await import("../src/hub/onboarding-state.ts");
const { onboardingPage } = await import("../src/hub/pages/onboarding.ts");
const { ONBOARDING_MIC_TESTED_KEY } = await import("../src/hub/mic-sandbox.ts");
const { startHub } = await import("../src/hub/shell.ts");
const { createCommandIndex } = await import("../src/hub/command-index.ts");
const { createCommandPalette } = await import("../src/hub/command-palette.ts");
const { generalSection } = await import("../src/settings/page-general.ts");
const { settingsState } = await import("../src/settings/context.ts");
const { ensureLiveRegions } = await import("../src/core/live-region.ts");
const { h } = await import("../src/views/dom.ts");

const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);

function makeMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      store.set(k, String(v));
    },
    removeItem: (k) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
}

function makeStatus(overrides = {}) {
  return {
    prefs: {
      enabled: false,
      key: "right_ctrl",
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
      voiceOutput: "system",
      voiceGender: "female",
      voiceViaChat: false,
      muteOthers: true,
      oneTapHandsFree: false,
      speechModel: "whisper",
      commandButtons: null,
      livePreview: false,
      cancelKey: "Escape",
      keepDictatedCopied: false,
      ...(overrides.prefs ?? {}),
    },
    models: {
      whisper: { state: "missing" },
      whisperMb: 1066,
      ...(overrides.models ?? {}),
    },
    keys: overrides.keys ?? "ok",
    hasClaudeKey: false,
    mics: overrides.mics ?? [{ name: "Headset USB", default: true }],
    platform: overrides.platform ?? "windows",
    autostarted: false,
  };
}

function stubCleanWorkspace(overrides = {}) {
  internals.invoke = async (cmd, args) => {
    if (cmd in overrides) {
      calls.push([cmd, args]);
      const val = overrides[cmd];
      return typeof val === "function" ? val(args) : val;
    }
    if (cmd === "flow_status") return makeStatus();
    if (cmd === "kanban_board") {
      return { available: true, brain: "ok", mailPersonal: false, cards: [] };
    }
    if (cmd === "orbit_board") return { connected: false, cards: [] };
    if (cmd === "tasks_state") return { items: [] };
    if (cmd === "notes_state") return { notes: [] };
    if (cmd === "flow_stats") return { all: { dictations: 0 } };
    if (cmd === "action_cards_enabled") return false;
    return originalInvoke(cmd, args);
  };
}

beforeEach(() => {
  setLanguage("pt-BR");
  resetCalls();
  internals.invoke = originalInvoke;
  globalThis.localStorage = makeMemoryStorage();
  settingsState.navigateHub = null;
  ensureLiveRegions();
});

test("legacy lumen.hub.onboarding.dismissed migrates to lumen.hub.onboarding.v2 skipped state", () => {
  globalThis.localStorage.setItem(ONBOARDING_DISMISSED_KEY, "1");
  const state = readOnboardingState();
  assert.equal(state.status, "skipped");
  assert.ok(state.dismissedAt, "migrated state records dismissedAt");
  const persisted = JSON.parse(
    globalThis.localStorage.getItem(ONBOARDING_STATE_KEY),
  );
  assert.equal(persisted.status, "skipped");
});

test("startHub auto-routes clean profile to onboarding and returning profiles to kanban", async () => {
  // 1. Clean profile -> onboarding
  stubCleanWorkspace();
  const cleanRoot = dom.root();
  const cleanHub = await startHub(cleanRoot, {
    version: "test",
    flowPages: {
      onboarding: onboardingPage,
      kanban: (c) => c.append(h("h1", { text: "Kanban" })),
    },
    renderNotch: async () => {},
  });
  assert.equal(cleanHub.current(), "onboarding");

  // 2. Legacy dismissed key -> kanban
  globalThis.localStorage = makeMemoryStorage();
  globalThis.localStorage.setItem(ONBOARDING_DISMISSED_KEY, "1");
  const dismissedRoot = dom.root();
  const dismissedHub = await startHub(dismissedRoot, {
    version: "test",
    flowPages: {
      onboarding: onboardingPage,
      kanban: (c) => c.append(h("h1", { text: "Kanban" })),
    },
    renderNotch: async () => {},
  });
  assert.equal(dismissedHub.current(), "kanban");

  // 3. Existing tasks -> kanban
  globalThis.localStorage = makeMemoryStorage();
  stubCleanWorkspace({
    tasks_state: {
      items: [{ id: "t1", title: "Revisar PR", deleted_at: null }],
    },
  });
  assert.equal(await shouldAutoRouteToOnboarding(), false);

  // 4. Existing dictations -> kanban
  stubCleanWorkspace({
    flow_stats: { all: { dictations: 3 } },
  });
  assert.equal(await shouldAutoRouteToOnboarding(), false);

  // 5. Existing board cards -> kanban
  stubCleanWorkspace({
    kanban_board: {
      available: true,
      brain: "ok",
      mailPersonal: false,
      cards: [{ id: "c1", title: "Card" }],
    },
  });
  assert.equal(await shouldAutoRouteToOnboarding(), false);
});

test("onboardingPage supports 4-step navigation, aria-current, live events, opt-in download, and mic cleanup on leave", async () => {
  stubCleanWorkspace({
    flow_mic_test_start: undefined,
    flow_mic_test_stop: undefined,
  });

  const navigated = [];
  const status = makeStatus();
  const ctx = {
    ...makeCtx(),
    status,
    setPrefs: async (fn) => {
      fn(status.prefs);
    },
    navigate: (pageId) => navigated.push(pageId),
  };

  const page = root();
  document.body.append(page);
  await onboardingPage(page, ctx);
  await flush();

  // Never auto-downloads Whisper model on render
  assert.equal(
    calls.some(([cmd]) => cmd === "flow_models_download"),
    false,
    "Whisper model is never downloaded automatically",
  );

  // Step 1 active with aria-current="step"
  const step1Btn = page.querySelector('[data-onboarding-step="welcome"]');
  assert.equal(step1Btn.getAttribute("aria-current"), "step");

  // Click Começar -> advances to Step 2 (dictation)
  const startBtn = page.find("button").find((b) => b.textContent === "Começar");
  assert.ok(startBtn);
  startBtn.fire("click");
  await flush();

  const step2Btn = page.querySelector('[data-onboarding-step="dictation"]');
  assert.equal(step2Btn.getAttribute("aria-current"), "step");
  assert.equal(
    page
      .querySelector('[data-onboarding-step="welcome"]')
      .getAttribute("data-done"),
    "true",
  );

  // Step 2 embeds Whisper model row (1066 MB) and live mic meter
  assert.match(page.textContent, /Whisper Large v3 Turbo/);
  assert.match(page.textContent, /1066 MB/);

  // One Voice Rule: Step 2 has exactly one primary CTA ("Continuar")
  const step2Primary = page
    .find("button")
    .filter((b) => b.classList.contains("primary"));
  assert.equal(step2Primary.length, 1);
  assert.equal(step2Primary[0].textContent, "Continuar");

  // Real-time flow-prefs + speech-models events mark dictation step complete
  status.prefs.enabled = true;
  emit("flow-prefs", status.prefs);
  emit("speech-models", { whisper: { state: "ready" }, whisperMb: 1066 });
  await settle();
  assert.equal(
    page
      .querySelector('[data-onboarding-step="dictation"]')
      .getAttribute("data-done"),
    "true",
  );

  // Start mic test on Step 2, then advance to Step 3 -> stops previous mic test cleanly
  const micBtn = page
    .find("button")
    .find((b) => b.textContent === "Testar microfone");
  assert.ok(micBtn);
  micBtn.fire("click");
  await settle();
  assert.ok(calls.some(([cmd]) => cmd === "flow_mic_test_start"));

  const continueBtn = page
    .find("button")
    .find((b) => b.textContent === "Continuar");
  assert.ok(continueBtn);
  continueBtn.fire("click");
  await settle();
  assert.ok(calls.some(([cmd]) => cmd === "flow_mic_test_stop"));

  // Step 3 (voice) embeds dictation test box
  assert.equal(
    page
      .querySelector('[data-onboarding-step="voice"]')
      .getAttribute("aria-current"),
    "step",
  );
  const testBox = page.querySelector("[data-dictation-test-box]");
  assert.ok(testBox, "Step 3 embeds createDictationTestBox");

  // Backward navigation works
  const backBtn = page.find("button").find((b) => b.textContent === "Voltar");
  assert.ok(backBtn);
  backBtn.fire("click");
  await flush();
  assert.equal(
    page
      .querySelector('[data-onboarding-step="dictation"]')
      .getAttribute("aria-current"),
    "step",
  );

  // Jump directly to Step 4 (workflow) and click Ir para o Hub
  const step4Btn = page.querySelector('[data-onboarding-step="workflow"]');
  step4Btn.fire("click");
  await flush();
  assert.equal(
    page
      .querySelector('[data-onboarding-step="workflow"]')
      .getAttribute("aria-current"),
    "step",
  );
  assert.match(page.textContent, /Abrir Tarefas/);
  assert.match(page.textContent, /Abrir Anotador/);
  assert.match(page.textContent, /Abrir Integrações/);

  const hubBtn = page
    .find("button")
    .find((b) => b.textContent === "Ir para o Hub");
  assert.ok(hubBtn);
  hubBtn.fire("click");
  await flush();

  assert.deepEqual(navigated, ["kanban"]);
  assert.equal(readOnboardingState().status, "completed");
  ctx.onLeave?.();
});

test("Command Palette registers open-onboarding with pt-BR and English keywords and navigates to onboarding", async () => {
  const index = createCommandIndex({
    getPages: () => [],
    getPageTitle: (id) => id,
    getPageIcon: () => "star",
    getVisiblePages: () => new Set(["kanban", "general"]),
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

  for (const query of ["primeiros passos", "guia", "onboarding", "setup"]) {
    const groups = index.query(query, "actions");
    const items = groups.flatMap((g) => g.items);
    assert.ok(
      items.some((item) => item.actionId === "open-onboarding"),
      `query "${query}" finds open-onboarding action`,
    );
  }

  const navigated = [];
  const mount = root();
  const palette = createCommandPalette({
    index,
    navigate: (page) => navigated.push(page),
    setPrefs: async () => {},
    getDictationEnabled: () => false,
    mountTarget: mount,
  });

  palette.open();
  await flush();
  const input = mount.find("input")[0];
  input.value = "primeiros passos";
  input.fire("input");
  await flush();

  const row = mount
    .find(".hub-palette-row")
    .find((el) => el.textContent.includes("Primeiros passos"));
  assert.ok(row, "Primeiros passos action row rendered in palette");
  row.fire("click");
  await flush();
  assert.deepEqual(navigated, ["onboarding"]);
  palette.destroy();
});

test("General settings Primeiros passos row reopens guide and resets all onboarding storage keys with announcement", async () => {
  skipOnboarding();
  globalThis.localStorage.setItem(ONBOARDING_MIC_TESTED_KEY, "1");

  const navigated = [];
  settingsState.navigateHub = (page) => navigated.push(page);

  const section = generalSection();
  const openBtn = section
    .find("button")
    .find((b) => b.textContent === "Abrir guia de início");
  const resetBtn = section
    .find("button")
    .find((b) => b.textContent === "Redefinir guia");

  assert.ok(openBtn, "Abrir guia de início button exists in General settings");
  assert.ok(resetBtn, "Redefinir guia button exists in General settings");

  openBtn.fire("click");
  assert.deepEqual(navigated, ["onboarding"]);

  resetBtn.fire("click");
  await flush();
  assert.equal(globalThis.localStorage.getItem(ONBOARDING_STATE_KEY), null);
  assert.equal(globalThis.localStorage.getItem(ONBOARDING_DISMISSED_KEY), null);
  assert.equal(
    globalThis.localStorage.getItem(ONBOARDING_MIC_TESTED_KEY),
    null,
  );

  // Live region received polite confirmation announcement
  await new Promise((r) => setTimeout(r, 40));
  const { polite } = ensureLiveRegions();
  assert.ok(polite);
  assert.match(polite.textContent, /redefinido/i);
});

test("onboarding Step 3 completes via mic callback even when startMicTest takes >150ms", async () => {
  let resolveStart;
  stubCleanWorkspace({
    flow_mic_test_start: () =>
      new Promise((resolve) => {
        resolveStart = resolve;
      }),
    flow_mic_test_stop: undefined,
  });

  const status = makeStatus({
    prefs: { enabled: true },
    models: { whisper: { state: "ready" }, whisperMb: 1066 },
  });
  const ctx = {
    ...makeCtx(),
    status,
    setPrefs: async (fn) => {
      fn(status.prefs);
    },
    navigate: () => {},
  };

  const page = root();
  document.body.append(page);
  await onboardingPage(page, ctx);
  await flush();

  // Navigate to Step 3 (voice)
  page.querySelector('[data-onboarding-step="voice"]').fire("click");
  await flush();

  const micBtn = page
    .find("button")
    .find((b) => b.textContent === "Testar microfone");
  assert.ok(micBtn);
  micBtn.fire("click");
  await flush();

  // Wait >150ms while startMicTest is still pending: step must not complete early
  await new Promise((r) => setTimeout(r, 180));
  assert.equal(
    page
      .querySelector('[data-onboarding-step="voice"]')
      .getAttribute("data-done"),
    "false",
  );
  assert.doesNotMatch(
    page.querySelector(".ob-test-status").textContent,
    /Microfone testado localmente/,
  );

  // Now resolve startMicTest -> callback completes Step 3
  resolveStart();
  await settle();
  assert.equal(
    page
      .querySelector('[data-onboarding-step="voice"]')
      .getAttribute("data-done"),
    "true",
  );
  assert.match(
    page.querySelector(".ob-test-status").textContent,
    /Microfone testado localmente/,
  );

  ctx.onLeave?.();
  page.remove();
});

test("onboarding live events preserve stepper focus and hide Step 3 readinessHint in place", async () => {
  stubCleanWorkspace({
    flow_mic_test_start: undefined,
    flow_mic_test_stop: undefined,
  });

  const status = makeStatus({
    prefs: { enabled: false },
    models: { whisper: { state: "missing" }, whisperMb: 1066 },
  });
  const ctx = {
    ...makeCtx(),
    status,
    setPrefs: async (fn) => {
      fn(status.prefs);
    },
    navigate: () => {},
  };

  const page = root();
  document.body.append(page);
  await onboardingPage(page, ctx);
  await flush();

  // Go to Step 3 where readinessHint is visible
  page.querySelector('[data-onboarding-step="voice"]').fire("click");
  await flush();

  const hintBefore = page.querySelector(".ob-inline-hint");
  assert.ok(hintBefore, "readinessHint is present");
  assert.ok(!hintBefore.hidden);
  const testBoxBefore = page.querySelector("[data-dictation-test-box]");
  assert.ok(testBoxBefore);

  // Focus a stepper button and emit live status updates
  const step2Btn = page.querySelector('[data-onboarding-step="dictation"]');
  assert.equal(
    step2Btn.getAttribute("data-focus-key"),
    "onboarding-step-dictation",
  );
  step2Btn.focus();
  assert.equal(document.activeElement, step2Btn);

  status.prefs.enabled = true;
  emit("flow-prefs", status.prefs);
  await settle();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "onboarding-step-dictation",
    "stepper focus is preserved across flow-prefs redraw",
  );

  // Move focus onto the readinessHint back button, then finish model download
  const hintBackBtn = hintBefore.find("button")[0];
  assert.ok(hintBackBtn);
  hintBackBtn.focus();
  assert.equal(document.activeElement, hintBackBtn);

  status.models = { whisper: { state: "ready" }, whisperMb: 1066 };
  emit("speech-models", status.models);
  await settle();

  // readinessHint hides in place without recreating testBox, and focus moves off hidden button
  assert.equal(hintBefore.hidden, true);
  assert.equal(
    page.querySelector("[data-dictation-test-box]"),
    testBoxBefore,
    "Step 3 sandbox is preserved in place",
  );
  assert.notEqual(
    document.activeElement,
    hintBackBtn,
    "focus moves out of hidden readinessHint",
  );
  assert.equal(document.activeElement?.tagName, "H2");

  ctx.onLeave?.();
  page.remove();
});

test("onboarding dictation controls roll back and show inline error when flow_set_prefs fails", async () => {
  stubCleanWorkspace({
    flow_set_prefs: async () => {
      throw new Error("disk full");
    },
    flow_mic_test_start: undefined,
    flow_mic_test_stop: undefined,
  });

  const hubRoot = dom.root();
  document.body.append(hubRoot);
  const hub = await startHub(hubRoot, {
    version: "test",
    flowPages: {
      onboarding: onboardingPage,
      kanban: (c) => c.append(h("h1", { text: "Kanban" })),
    },
    renderNotch: async () => {},
  });
  await flush();

  // Advance to Step 2 (dictation)
  hubRoot.querySelector('[data-onboarding-step="dictation"]').fire("click");
  await flush();

  const enableSwitch = hubRoot.querySelector('[role="switch"]');
  assert.ok(enableSwitch);
  assert.equal(enableSwitch.getAttribute("aria-checked"), "false");

  enableSwitch.fire("click");
  await settle();

  assert.equal(
    enableSwitch.getAttribute("aria-checked"),
    "false",
    "enableSwitch rolls back when flow_set_prefs rejects",
  );
  assert.equal(enableSwitch.classList.contains("on"), false);

  const errorBanner = hubRoot.querySelector(".ob-prefs-error");
  assert.ok(errorBanner);
  assert.equal(errorBanner.hidden, false);
  assert.match(errorBanner.textContent, /Não foi possível salvar/);

  // Test micSelect rollback as well
  const micSelect = hubRoot.querySelector(".ob-mic-select");
  assert.ok(micSelect);
  assert.equal(micSelect.value, "");
  micSelect.value = "Headset USB";
  micSelect.fire("change");
  await settle();

  assert.equal(
    micSelect.value,
    "",
    "micSelect rolls back when flow_set_prefs rejects",
  );
  assert.equal(errorBanner.hidden, false);
  assert.match(errorBanner.textContent, /microfone/);

  hub.destroy?.();
  hubRoot.remove();
});
