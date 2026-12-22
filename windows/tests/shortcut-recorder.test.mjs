// Behavioral unit tests for Hub shortcutRecorder cancel toggle, disconnect/blur
// guards, AbortSignal teardown, keyboard activation, global shortcut suspension,
// single-active-recorder cleanup, ctx.onLeave wiring, async redraw deferral, and
// active button styling.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush, makeCtxFor } from "./helpers.mjs";
import { internals, resetCalls, sent } from "./tauri.mjs";

const { root } = installFakeDom();
const defaultInvoke = internals.invoke;

const windowListeners = new Map();

function listenerKey(type, capture) {
  return `${type}:${Boolean(capture)}`;
}

function addWindowListener(type, fn, capture = false) {
  const key = listenerKey(type, capture);
  const list = windowListeners.get(key) ?? [];
  if (!list.includes(fn)) windowListeners.set(key, [...list, fn]);
}

function removeWindowListener(type, fn, capture = false) {
  const key = listenerKey(type, capture);
  const list = windowListeners.get(key) ?? [];
  windowListeners.set(
    key,
    list.filter((f) => f !== fn),
  );
}

function listenerCount(type, capture = false) {
  return (windowListeners.get(listenerKey(type, capture)) ?? []).length;
}

function dispatchWindowEvent(type, init = {}, capture = false) {
  let prevented = false;
  let stopped = false;
  const ev = {
    type,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    ...init,
    get prevented() {
      return prevented;
    },
    get stopped() {
      return stopped;
    },
  };
  for (const fn of [
    ...(windowListeners.get(listenerKey(type, capture)) ?? []),
  ]) {
    fn(ev);
  }
  return ev;
}

let unregisteredEvents = 0;

globalThis.window = {
  __TAURI_INTERNALS__: internals,
  __TAURI_EVENT_PLUGIN_INTERNALS__: {
    unregisterListener() {
      unregisteredEvents += 1;
    },
  },
  addEventListener: addWindowListener,
  removeEventListener: removeWindowListener,
  dispatchEvent(ev) {
    dispatchWindowEvent(ev.type, ev, false);
    dispatchWindowEvent(ev.type, ev, true);
    return true;
  },
};

// Derive isConnected from the parent chain to document.body, matching real DOM.
const sampleEl = document.createElement("div");
const FakeElementProto = Object.getPrototypeOf(sampleEl);
if (!Object.getOwnPropertyDescriptor(FakeElementProto, "isConnected")) {
  Object.defineProperty(FakeElementProto, "isConnected", {
    get() {
      let cur = this;
      while (cur) {
        if (cur === document.body) return true;
        cur = cur.parentNode;
      }
      return false;
    },
  });
}

document.addEventListener = () => {};
document.removeEventListener = () => {};
document.documentElement = { lang: "en", dataset: {} };
document.visibilityState = "visible";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ =
  globalThis.window.__TAURI_EVENT_PLUGIN_INTERNALS__;

const { ensureLiveRegions } = await import("../src/core/live-region.ts");
const {
  createShortcutRedrawController,
  isShortcutRecording,
  shortcutRecorder,
  stopActiveShortcutRecorder,
} = await import("../src/hub/shortcut-recorder.ts");
const { row } = await import("../src/hub/ui.ts");
const { flowSettingsPage } = await import("../src/hub/pages/flowsettings.ts");
const { computadorPage } = await import("../src/hub/pages/computador.ts");
const { navegacaoWebPage } = await import("../src/hub/pages/navegacaoweb.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");

const waitForLiveRegion = (ms = 65) =>
  new Promise((resolve) => setTimeout(resolve, ms));

function keyEvent(type, code) {
  return dispatchWindowEvent(type, { code }, true);
}

function blurWindow() {
  return dispatchWindowEvent("blur", {}, false);
}

function mountRecorder(combo, onDone, label, options) {
  const host = root();
  const el = shortcutRecorder(combo, "windows", onDone, label, options);
  host.append(el);
  document.body.append(host);
  const cap = el.querySelector("kbd") ?? el.children[0];
  const btn = el.querySelector("button") ?? el.children[1];
  return { host, el, cap, btn };
}

function assertNoActiveListeners() {
  assert.equal(listenerCount("keydown", true), 0);
  assert.equal(listenerCount("keyup", true), 0);
  assert.equal(listenerCount("blur", false), 0);
  assert.equal(isShortcutRecording(), false);
}

test("AbortSignal stops active recording and ignores start when already aborted", () => {
  setLanguage("en");
  internals.invoke = defaultInvoke;
  stopActiveShortcutRecorder();
  resetCalls();
  const controller = new AbortController();
  const done = [];
  const { host, cap, btn } = mountRecorder(
    ["ControlLeft", "KeyJ"],
    (combo) => done.push(combo),
    "Record",
    { signal: controller.signal },
  );
  const originalCap = cap.textContent;

  btn.fire("click");
  assert.equal(isShortcutRecording(), true);
  assert.equal(listenerCount("keydown", true), 1);
  assert.equal(listenerCount("keyup", true), 1);
  assert.equal(listenerCount("blur", false), 1);
  assert.deepEqual(sent("shortcuts_suspend"), [{ suspended: true }]);

  controller.abort();
  assert.equal(cap.textContent, originalCap);
  assert.equal(btn.textContent, "Record");
  assert.equal(btn.classList.contains("on"), false);
  assert.deepEqual(done, []);
  assert.deepEqual(sent("shortcuts_suspend"), [
    { suspended: true },
    { suspended: false },
  ]);
  assertNoActiveListeners();

  // Starting after abort must be ignored.
  btn.fire("click");
  assert.equal(btn.textContent, "Record");
  assert.equal(btn.classList.contains("on"), false);
  assert.deepEqual(sent("shortcuts_suspend"), [
    { suspended: true },
    { suspended: false },
  ]);
  assertNoActiveListeners();

  host.remove();
});

test("clicking Cancel during recording restores saved label, resets button, detaches listeners, unsuspends global shortcuts, and does not call onDone", () => {
  setLanguage("en");
  internals.invoke = defaultInvoke;
  stopActiveShortcutRecorder();
  resetCalls();
  const done = [];
  const { host, cap, btn } = mountRecorder(
    ["ControlLeft", "KeyF"],
    (combo) => done.push(combo),
    "Change shortcut",
  );
  const originalCap = cap.textContent;

  btn.fire("click");
  assert.equal(isShortcutRecording(), true);
  assert.equal(btn.textContent, "Cancel");
  assert.equal(btn.classList.contains("on"), true);
  assert.equal(cap.textContent, "Press the keys…");
  assert.equal(listenerCount("keydown", true), 1);
  assert.equal(listenerCount("keyup", true), 1);
  assert.equal(listenerCount("blur", false), 1);
  assert.deepEqual(sent("shortcuts_suspend"), [{ suspended: true }]);

  // Click Cancel.
  btn.fire("click");
  assert.equal(cap.textContent, originalCap);
  assert.equal(btn.textContent, "Change shortcut");
  assert.equal(btn.classList.contains("on"), false);
  assert.deepEqual(done, []);
  assert.deepEqual(sent("shortcuts_suspend"), [
    { suspended: true },
    { suspended: false },
  ]);
  assertNoActiveListeners();

  // Subsequent keys must reach normal Hub inputs without being prevented or stopped.
  const ev = keyEvent("keydown", "KeyA");
  assert.equal(ev.prevented, false);
  assert.equal(ev.stopped, false);

  host.remove();
});

test("Enter keyup after keyboard activation does not abort recording and allows chord capture", () => {
  setLanguage("en");
  internals.invoke = defaultInvoke;
  stopActiveShortcutRecorder();
  resetCalls();
  const done = [];
  const { host, btn } = mountRecorder(
    [],
    (combo) => done.push(combo),
    "Change shortcut",
  );

  // Browser triggers click on Enter keydown, then Enter keyup fires on window.
  btn.fire("click");
  const enterUp = keyEvent("keyup", "Enter");

  assert.equal(isShortcutRecording(), true);
  assert.equal(btn.classList.contains("on"), true);
  assert.equal(btn.textContent, "Cancel");
  assert.equal(enterUp.prevented, false);
  assert.deepEqual(sent("shortcuts_suspend"), [{ suspended: true }]);

  // Now record AltLeft + KeyF.
  keyEvent("keydown", "AltLeft");
  keyEvent("keydown", "KeyF");
  keyEvent("keyup", "KeyF");
  keyEvent("keyup", "AltLeft");

  assert.deepEqual(done, [["AltLeft", "KeyF"]]);
  assert.equal(btn.classList.contains("on"), false);
  assert.equal(btn.textContent, "Change shortcut");
  assert.deepEqual(sent("shortcuts_suspend"), [
    { suspended: true },
    { suspended: false },
  ]);
  assertNoActiveListeners();

  host.remove();
});

test("unsupported key press restores previous keycap instead of leaving placeholder", () => {
  setLanguage("en");
  internals.invoke = defaultInvoke;
  stopActiveShortcutRecorder();
  resetCalls();
  const done = [];
  const { host, cap, btn } = mountRecorder(
    ["ControlLeft", "KeyK"],
    (combo) => done.push(combo),
    "Change shortcut",
  );
  const originalCap = cap.textContent;

  btn.fire("click");
  keyEvent("keydown", "ArrowUp");
  assert.equal(cap.textContent, "…");
  keyEvent("keyup", "ArrowUp");

  assert.equal(cap.textContent, originalCap);
  assert.equal(btn.classList.contains("on"), false);
  assert.deepEqual(done, []);
  assert.deepEqual(sent("shortcuts_suspend"), [
    { suspended: true },
    { suspended: false },
  ]);
  assertNoActiveListeners();

  host.remove();
});

test("pressing Escape during recording cancels capture and detaches all listeners", () => {
  setLanguage("en");
  internals.invoke = defaultInvoke;
  stopActiveShortcutRecorder();
  resetCalls();
  const done = [];
  const { host, cap, btn } = mountRecorder([], (combo) => done.push(combo));
  assert.equal(cap.textContent, "—");

  btn.fire("click");
  assert.equal(btn.textContent, "Cancel");

  const esc = keyEvent("keydown", "Escape");
  assert.equal(esc.prevented, true);
  assert.equal(esc.stopped, true);
  assert.equal(cap.textContent, "—");
  assert.equal(btn.textContent, "Record");
  assert.equal(btn.classList.contains("on"), false);
  assert.deepEqual(done, []);
  assert.deepEqual(sent("shortcuts_suspend"), [
    { suspended: true },
    { suspended: false },
  ]);
  assertNoActiveListeners();

  const next = keyEvent("keydown", "KeyB");
  assert.equal(next.prevented, false);
  assert.equal(next.stopped, false);

  host.remove();
});

test("window blur during recording cancels capture and detaches all listeners", () => {
  setLanguage("en");
  internals.invoke = defaultInvoke;
  stopActiveShortcutRecorder();
  resetCalls();
  const done = [];
  const { host, cap, btn } = mountRecorder(
    ["ShiftRight"],
    (combo) => done.push(combo),
    "Change shortcut",
  );
  const originalCap = cap.textContent;

  btn.fire("click");
  assert.equal(isShortcutRecording(), true);

  blurWindow();
  assert.equal(cap.textContent, originalCap);
  assert.equal(btn.textContent, "Change shortcut");
  assert.equal(btn.classList.contains("on"), false);
  assert.deepEqual(done, []);
  assert.deepEqual(sent("shortcuts_suspend"), [
    { suspended: true },
    { suspended: false },
  ]);
  assertNoActiveListeners();

  const next = keyEvent("keydown", "KeyC");
  assert.equal(next.prevented, false);
  assert.equal(next.stopped, false);

  host.remove();
});

test("removing a recording element from DOM auto-cleans on next keydown without blocking propagation, calling onDone, or duplicate unsuspend", () => {
  setLanguage("en");
  internals.invoke = defaultInvoke;
  stopActiveShortcutRecorder();
  resetCalls();
  const done = [];
  const { host, btn } = mountRecorder(["F9"], (combo) => done.push(combo));

  btn.fire("click");
  assert.equal(isShortcutRecording(), true);

  host.remove();

  const ev = keyEvent("keydown", "KeyX");
  assert.equal(ev.prevented, false);
  assert.equal(ev.stopped, false);
  assert.deepEqual(done, []);
  assertNoActiveListeners();

  // Subsequent blur after detach teardown must not trigger duplicate unsuspend.
  blurWindow();
  assert.deepEqual(sent("shortcuts_suspend"), [
    { suspended: true },
    { suspended: false },
  ]);
});

test("removing a recording element from DOM auto-cleans on next keyup without blocking propagation or calling onDone", () => {
  setLanguage("en");
  internals.invoke = defaultInvoke;
  stopActiveShortcutRecorder();
  resetCalls();
  const done = [];
  const { host, btn } = mountRecorder(["F9"], (combo) => done.push(combo));

  btn.fire("click");
  const down = keyEvent("keydown", "KeyK");
  assert.equal(down.prevented, true);

  // Detach while key is still held.
  host.remove();

  const up = keyEvent("keyup", "KeyK");
  assert.equal(up.prevented, false);
  assert.equal(up.stopped, false);
  assert.deepEqual(done, []);
  assert.deepEqual(sent("shortcuts_suspend"), [
    { suspended: true },
    { suspended: false },
  ]);
  assertNoActiveListeners();
});

test("starting a second recorder cancels the previous active recorder and normal capture still calls onDone", () => {
  setLanguage("en");
  internals.invoke = defaultInvoke;
  stopActiveShortcutRecorder();
  resetCalls();
  const doneA = [];
  const doneB = [];
  const a = mountRecorder(["F8"], (combo) => doneA.push(combo), "Change A");
  const b = mountRecorder(["F9"], (combo) => doneB.push(combo), "Change B");
  const capA = a.cap.textContent;

  a.btn.fire("click");
  assert.equal(a.btn.textContent, "Cancel");
  assert.equal(a.btn.classList.contains("on"), true);

  b.btn.fire("click");
  // Recorder A was canceled and restored.
  assert.equal(a.btn.textContent, "Change A");
  assert.equal(a.btn.classList.contains("on"), false);
  assert.equal(a.cap.textContent, capA);
  // Recorder B is now active with a single set of window listeners.
  assert.equal(b.btn.textContent, "Cancel");
  assert.equal(listenerCount("keydown", true), 1);
  assert.equal(listenerCount("keyup", true), 1);
  assert.equal(listenerCount("blur", false), 1);

  keyEvent("keydown", "ControlLeft");
  keyEvent("keydown", "KeyJ");
  keyEvent("keyup", "KeyJ");
  assert.deepEqual(doneB, []);
  keyEvent("keyup", "ControlLeft");

  assert.deepEqual(doneA, []);
  assert.deepEqual(doneB, [["ControlLeft", "KeyJ"]]);
  assert.equal(b.btn.textContent, "Change B");
  assert.equal(b.btn.classList.contains("on"), false);
  assert.deepEqual(sent("shortcuts_suspend"), [
    { suspended: true },
    { suspended: false },
    { suspended: true },
    { suspended: false },
  ]);
  assertNoActiveListeners();

  a.host.remove();
  b.host.remove();
});

test("hub.css defines active recording styles for button.hub-btn.on", () => {
  const css = readFileSync(
    resolve(import.meta.dirname, "../src/hub/hub.css"),
    "utf8",
  );
  assert.match(css, /button\.hub-btn\.on\s*\{[^}]*--hub-accent-soft/s);
  assert.match(css, /button\.hub-btn\.on\s*\{[^}]*--hub-accent/s);
  assert.match(css, /button\.hub-btn\.on\s*\{[^}]*--hub-text/s);
  assert.match(
    css,
    /button\.hub-btn\.on:hover:not\(:disabled\)\s*\{[^}]*--hub-accent-hover/s,
  );
});

test("flowSettingsPage ctx.onLeave cancels active shortcut recording and preserves speech-models cleanup", async () => {
  setLanguage("en");
  stopActiveShortcutRecorder();
  resetCalls();
  unregisteredEvents = 0;

  let prevLeaveCalled = 0;
  const status = {
    platform: "windows",
    keys: "ok",
    mics: [],
    models: { whisper: { state: "missing" }, whisperMb: 1066 },
    prefs: {
      enabled: true,
      key: "custom",
      keyCombo: ["ControlLeft", "KeyD"],
      edge: "bottom",
      pillOffset: 0.5,
      hidePill: false,
      oneTapHandsFree: false,
      cancelKey: "Escape",
      keepDictatedCopied: false,
      mic: "",
      muteOthers: false,
      boostQuiet: false,
      pillMascot: "none",
      livePreview: false,
      speechModel: "whisper",
      summaryEngine: "off",
      openAtLaunch: false,
      keepDays: 30,
      commandButtons: null,
    },
  };

  internals.invoke = async (cmd) => {
    if (cmd === "plugin:event|listen") return 1;
    if (cmd === "command_buttons_catalog") return [];
    return null;
  };

  try {
    const ctx = {
      ...makeCtxFor(root)(),
      status,
      async refresh() {
        return status;
      },
      async setPrefs() {},
      onLeave() {
        prevLeaveCalled += 1;
      },
    };

    const page = root();
    document.body.append(page);
    await flowSettingsPage(page, ctx);
    await flush();

    const recordBtn = page
      .querySelectorAll("button")
      .find((b) => b.textContent === "Record");
    assert.ok(recordBtn, "expected Record button on Dictation settings page");

    recordBtn.fire("click");
    assert.equal(isShortcutRecording(), true);
    assert.equal(recordBtn.textContent, "Cancel");

    // Simulate Hub navigation calling ctx.onLeave.
    ctx.onLeave?.();
    assertNoActiveListeners();
    assert.equal(recordBtn.textContent, "Record");
    assert.equal(recordBtn.classList.contains("on"), false);
    assert.equal(prevLeaveCalled, 1);
    assert.equal(
      unregisteredEvents >= 1,
      true,
      "expected speech-models listener to be unregistered on leave",
    );

    page.remove();
  } finally {
    internals.invoke = defaultInvoke;
  }
});

test("computadorPage defers diagnostico() redraw while recording and cleans up on ctx.onLeave", async () => {
  setLanguage("en");
  stopActiveShortcutRecorder();
  resetCalls();

  let resolveDiagnostico;
  const diagnosticoPromise = new Promise((resolve) => {
    resolveDiagnostico = resolve;
  });

  const cfg = {
    ligado: true,
    apps: [],
    todosApps: false,
    aprovacao: "cadaPasso",
    shiftDireito: false,
    atalhoAgente: ["ShiftRight"],
    modoAgente: "segurar",
  };

  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "computador_config") return cfg;
    if (cmd === "computador_diagnostico") return diagnosticoPromise;
    return undefined;
  };

  try {
    let prevLeaveCalled = 0;
    const ctx = {
      ...makeCtxFor(root)(),
      onLeave() {
        prevLeaveCalled += 1;
      },
    };

    const page = root();
    document.body.append(page);
    await computadorPage(page, ctx);

    const changeBtn = page
      .querySelectorAll("button")
      .find((b) => b.textContent === "Change shortcut");
    assert.ok(changeBtn, "expected Change shortcut button on PC control page");
    assert.ok(page.textContent.includes("Checking Agent Desktop…"));

    // Start recording before diagnostico() resolves.
    changeBtn.fire("click");
    assert.equal(isShortcutRecording(), true);
    assert.equal(changeBtn.textContent, "Cancel");

    // Resolve diagnostico() while recording: redraw must be deferred.
    resolveDiagnostico({ estado: "pronto", versao: "1.4.1" });
    await flush();

    assert.equal(
      changeBtn.isConnected,
      true,
      "recorder must remain connected during deferred redraw",
    );
    assert.equal(isShortcutRecording(), true);
    assert.ok(
      page.textContent.includes("Checking Agent Desktop…"),
      "diagnostic redraw should be deferred while recording",
    );

    // Cancel recording: deferred redraw should now run.
    changeBtn.fire("click");
    assertNoActiveListeners();
    assert.ok(
      page.textContent.includes("1.4.1"),
      "deferred diagnostic redraw should apply once recording ends",
    );

    // Start recording again, then leave the page via ctx.onLeave.
    const changeBtnAfter = page
      .querySelectorAll("button")
      .find((b) => b.textContent === "Change shortcut");
    assert.ok(changeBtnAfter);
    changeBtnAfter.fire("click");
    assert.equal(isShortcutRecording(), true);

    ctx.onLeave?.();
    assertNoActiveListeners();
    assert.equal(prevLeaveCalled, 1);

    page.remove();
  } finally {
    internals.invoke = defaultInvoke;
  }
});

test("navegacaoWebPage defers navegador() and diagnostico() redraws while recording and cleans up on ctx.onLeave", async () => {
  setLanguage("en");
  stopActiveShortcutRecorder();
  resetCalls();

  let resolveNavegador;
  let resolveDiagnostico;
  const navegadorPromise = new Promise((resolve) => {
    resolveNavegador = resolve;
  });
  const diagnosticoPromise = new Promise((resolve) => {
    resolveDiagnostico = resolve;
  });

  const cfg = {
    ligado: true,
    dominios: [],
    todosSites: false,
    navegador: "edge",
    atalhoWeb: ["F9"],
    modoWeb: "segurar",
  };

  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "web_config") return cfg;
    if (cmd === "web_navegador") return navegadorPromise;
    if (cmd === "web_diagnostico") return diagnosticoPromise;
    return undefined;
  };

  try {
    let prevLeaveCalled = 0;
    const ctx = {
      ...makeCtxFor(root)(),
      onLeave() {
        prevLeaveCalled += 1;
      },
    };

    const page = root();
    document.body.append(page);
    await navegacaoWebPage(page, ctx);

    const changeBtn = page
      .querySelectorAll("button")
      .find((b) => b.textContent === "Change shortcut");
    assert.ok(
      changeBtn,
      "expected Change shortcut button on Web browsing page",
    );
    assert.ok(page.textContent.includes("Checking Agent Browser…"));

    // Start recording before async checks resolve.
    changeBtn.fire("click");
    assert.equal(isShortcutRecording(), true);
    assert.equal(changeBtn.textContent, "Cancel");

    // Resolve both async checks while recording.
    resolveNavegador({
      escolhido: "edge",
      instalados: ["edge"],
      depuracao: true,
    });
    resolveDiagnostico({ estado: "pronto", versao: "0.42.0", aberto: false });
    await flush();

    assert.equal(
      changeBtn.isConnected,
      true,
      "recorder must remain connected during deferred redraws",
    );
    assert.equal(isShortcutRecording(), true);
    assert.ok(page.textContent.includes("Checking Agent Browser…"));
    assert.ok(!page.textContent.includes("Debugging is on"));

    // Cancel recording via Escape: deferred redraw applies both updates.
    keyEvent("keydown", "Escape");
    assertNoActiveListeners();
    assert.ok(page.textContent.includes("0.42.0"));
    assert.ok(page.textContent.includes("Debugging is on"));

    // Start recording again, then leave the page via ctx.onLeave.
    const changeBtnAfter = page
      .querySelectorAll("button")
      .find((b) => b.textContent === "Change shortcut");
    assert.ok(changeBtnAfter);
    changeBtnAfter.fire("click");
    assert.equal(isShortcutRecording(), true);

    ctx.onLeave?.();
    assertNoActiveListeners();
    assert.equal(prevLeaveCalled, 1);

    page.remove();
  } finally {
    internals.invoke = defaultInvoke;
  }
});

test("Enter activation keyup does not abort capture, and releasing a recorded combo completes it", () => {
  setLanguage("en");
  stopActiveShortcutRecorder();
  const done = [];
  const { host, cap, btn } = mountRecorder(
    ["F8"],
    (combo) => done.push(combo),
    "Record",
  );

  // Pressing Enter on a button fires click during keydown, followed by Enter keyup.
  btn.fire("click");
  assert.equal(isShortcutRecording(), true);
  assert.equal(btn.getAttribute("aria-pressed"), "true");

  const enterUp = keyEvent("keyup", "Enter");
  assert.equal(enterUp.prevented, false);
  assert.equal(enterUp.stopped, false);
  assert.equal(isShortcutRecording(), true);
  assert.equal(btn.textContent, "Cancel");
  assert.equal(cap.textContent, "Press the keys…");
  assert.deepEqual(done, []);

  // Now record a valid combo.
  keyEvent("keydown", "AltLeft");
  keyEvent("keydown", "ShiftLeft");
  keyEvent("keydown", "KeyF");
  keyEvent("keyup", "KeyF");
  keyEvent("keyup", "ShiftLeft");
  assert.deepEqual(done, []);
  keyEvent("keyup", "AltLeft");

  assert.deepEqual(done, [["AltLeft", "ShiftLeft", "KeyF"]]);
  assert.equal(btn.textContent, "Record");
  assert.equal(btn.getAttribute("aria-pressed"), "false");
  assert.equal(btn.classList.contains("on"), false);
  assertNoActiveListeners();

  host.remove();
});

test("Space activation keyup and unrelated keyup during capture do not abort recording", () => {
  setLanguage("en");
  stopActiveShortcutRecorder();
  const done = [];
  const { host, btn } = mountRecorder(
    ["F9"],
    (combo) => done.push(combo),
    "Change shortcut",
  );

  btn.fire("click");
  assert.equal(isShortcutRecording(), true);

  // Releasing Space (activation key) before any recorded keydown is ignored.
  const spaceUp = keyEvent("keyup", "Space");
  assert.equal(spaceUp.prevented, false);
  assert.equal(isShortcutRecording(), true);

  // Start holding a real key, then release an unrelated key not in held.
  keyEvent("keydown", "ControlLeft");
  const strayUp = keyEvent("keyup", "ShiftRight");
  assert.equal(strayUp.prevented, false);
  assert.equal(isShortcutRecording(), true);
  assert.deepEqual(done, []);

  keyEvent("keydown", "KeyK");
  keyEvent("keyup", "KeyK");
  keyEvent("keyup", "ControlLeft");

  assert.deepEqual(done, [["ControlLeft", "KeyK"]]);
  assert.equal(btn.getAttribute("aria-pressed"), "false");
  assertNoActiveListeners();

  host.remove();
});

test("shortcutRecorder exposes role=group for row() auto-labeling, unique keycap status ID, and aria-pressed toggle state", () => {
  setLanguage("en");
  stopActiveShortcutRecorder();
  const first = shortcutRecorder(["ControlLeft", "KeyD"], "windows", () => {});
  const second = shortcutRecorder(["F9"], "windows", () => {});

  const wrapped = row(
    "Dictation shortcut",
    "Press the keys together to start dictating.",
    first,
  );
  document.body.append(wrapped);

  const titleEl = wrapped.querySelector(".title");
  const detailEl = wrapped.querySelector(".detail");
  assert.ok(titleEl?.id, "expected row title ID");
  assert.ok(detailEl?.id, "expected row detail ID");

  assert.equal(first.getAttribute("role"), "group");
  assert.equal(first.getAttribute("aria-labelledby"), titleEl.id);
  assert.equal(first.getAttribute("aria-describedby"), detailEl.id);

  const cap1 = first.children[0];
  const btn1 = first.children[1];
  const cap2 = second.children[0];
  const btn2 = second.children[1];

  assert.ok(cap1.id, "expected unique ID on keycap");
  assert.ok(cap2.id, "expected unique ID on second keycap");
  assert.notEqual(cap1.id, cap2.id);

  assert.equal(cap1.getAttribute("role"), "status");
  assert.equal(cap1.getAttribute("aria-live"), "off");
  assert.equal(btn1.getAttribute("aria-describedby"), cap1.id);
  assert.equal(btn2.getAttribute("aria-describedby"), cap2.id);
  assert.equal(btn1.getAttribute("aria-pressed"), "false");

  // Start -> aria-pressed="true", Cancel -> aria-pressed="false".
  btn1.fire("click");
  assert.equal(btn1.getAttribute("aria-pressed"), "true");
  btn1.fire("click");
  assert.equal(btn1.getAttribute("aria-pressed"), "false");

  // Escape also resets aria-pressed="false".
  btn1.fire("click");
  assert.equal(btn1.getAttribute("aria-pressed"), "true");
  keyEvent("keydown", "Escape");
  assert.equal(btn1.getAttribute("aria-pressed"), "false");

  // Detached DOM cleanup also resets aria-pressed="false".
  btn1.fire("click");
  assert.equal(btn1.getAttribute("aria-pressed"), "true");
  wrapped.remove();
  keyEvent("keydown", "KeyZ");
  assert.equal(btn1.getAttribute("aria-pressed"), "false");
  assertNoActiveListeners();
});

test("shortcutRecorder announces polite status updates on start, cancel, and save via shared live region", async () => {
  setLanguage("en");
  stopActiveShortcutRecorder();
  const regions = ensureLiveRegions(document);
  assert.ok(regions, "expected shared live regions in document.body");

  const done = [];
  const { host, cap, btn } = mountRecorder(
    ["F8"],
    (combo) => done.push(combo),
    "Record",
  );

  // Start recording -> announces prompt.
  btn.fire("click");
  await waitForLiveRegion();
  assert.equal(regions.polite.textContent, "Press the keys…");

  // Cancel via button -> announces cancellation.
  btn.fire("click");
  await waitForLiveRegion();
  assert.equal(regions.polite.textContent, "Cancelled");

  // Start again and cancel via Escape -> announces cancellation.
  btn.fire("click");
  await waitForLiveRegion();
  assert.equal(regions.polite.textContent, "Press the keys…");
  keyEvent("keydown", "Escape");
  await waitForLiveRegion();
  assert.equal(regions.polite.textContent, "Cancelled");

  // Start again and save a valid combo -> announces saved shortcut.
  btn.fire("click");
  await waitForLiveRegion();
  assert.equal(regions.polite.textContent, "Press the keys…");
  keyEvent("keydown", "ControlLeft");
  keyEvent("keydown", "KeyG");
  keyEvent("keyup", "KeyG");
  keyEvent("keyup", "ControlLeft");
  await waitForLiveRegion();
  assert.deepEqual(done, [["ControlLeft", "KeyG"]]);
  assert.equal(regions.polite.textContent, `Shortcut: ${cap.textContent}`);

  host.remove();
});

test("createShortcutRedrawController defers drawWhenIdle during recording, restores pendingFocusKey after afterDraw, and chains ctx.onLeave", () => {
  setLanguage("en");
  internals.invoke = defaultInvoke;
  stopActiveShortcutRecorder();
  resetCalls();

  const container = root();
  document.body.append(container);

  let prevLeaveCalled = 0;
  const ctx = {
    onLeave() {
      prevLeaveCalled += 1;
    },
  };

  let renders = 0;
  const signals = [];
  const order = [];
  let labelText = "initial";

  const controller = createShortcutRedrawController({
    container,
    ctx,
    render(signal) {
      renders += 1;
      signals.push(signal);
      order.push(`render:${renders}`);

      const status = document.createElement("span");
      status.textContent = labelText;

      const targetBtn = document.createElement("button");
      targetBtn.textContent = "Target";
      targetBtn.setAttribute("data-focus-key", "focus-target");
      const origFocus = targetBtn.focus.bind(targetBtn);
      targetBtn.focus = () => {
        order.push("focus-target");
        origFocus();
      };

      const recorder = shortcutRecorder(["F8"], "windows", () => {}, "Record", {
        signal,
      });
      container.append(status, targetBtn, recorder);
    },
    afterDraw() {
      order.push(`afterDraw:${renders}`);
    },
  });

  // Initial draw + setPendingFocusKey runs afterDraw before focusing data-focus-key.
  controller.setPendingFocusKey("focus-target");
  controller.draw();
  assert.equal(renders, 1);
  assert.equal(signals[0].aborted, false);
  assert.deepEqual(order, ["render:1", "afterDraw:1", "focus-target"]);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "focus-target",
  );

  // Subsequent draw aborts prior signal and does not re-focus cleared pendingFocusKey.
  order.length = 0;
  document.activeElement = null;
  controller.draw();
  assert.equal(renders, 2);
  assert.equal(signals[0].aborted, true);
  assert.equal(signals[1].aborted, false);
  assert.deepEqual(order, ["render:2", "afterDraw:2"]);
  assert.equal(document.activeElement, null);

  // Start recording; drawWhenIdle() must defer until recording ends.
  const recordBtn = container
    .querySelectorAll("button")
    .find((b) => b.textContent === "Record");
  assert.ok(recordBtn);
  recordBtn.fire("click");
  assert.equal(isShortcutRecording(), true);

  labelText = "updated-while-recording";
  controller.drawWhenIdle();
  assert.equal(renders, 2, "drawWhenIdle should defer while recording");
  assert.ok(container.textContent.includes("initial"));

  // Ending recording flushes the deferred redraw.
  keyEvent("keydown", "Escape");
  assertNoActiveListeners();
  assert.equal(renders, 3, "deferred redraw should flush when recording ends");
  assert.ok(container.textContent.includes("updated-while-recording"));

  // Start recording again, then leave via ctx.onLeave.
  const recordBtnAfter = container
    .querySelectorAll("button")
    .find((b) => b.textContent === "Record");
  assert.ok(recordBtnAfter);
  recordBtnAfter.fire("click");
  assert.equal(isShortcutRecording(), true);

  ctx.onLeave?.();
  assertNoActiveListeners();
  assert.equal(signals[2].aborted, true);
  assert.equal(prevLeaveCalled, 1);

  // Post-leave draw() and drawWhenIdle() are no-ops.
  controller.draw();
  controller.drawWhenIdle();
  assert.equal(renders, 3);

  container.remove();
});
