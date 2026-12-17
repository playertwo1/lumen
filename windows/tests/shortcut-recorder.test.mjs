import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

const windowListeners = new Map();
const calls = [];

globalThis.window = {
  __TAURI_INTERNALS__: {
    invoke: async (cmd, args) => {
      calls.push({ cmd, args });
      return null;
    },
    transformCallback: () => 0,
  },
  addEventListener(type, fn) {
    windowListeners.set(type, [...(windowListeners.get(type) ?? []), fn]);
  },
  removeEventListener(type, fn) {
    windowListeners.set(
      type,
      (windowListeners.get(type) ?? []).filter((f) => f !== fn),
    );
  },
  dispatchEvent(ev) {
    for (const fn of [...(windowListeners.get(ev.type) ?? [])]) {
      fn(ev);
    }
  },
};

// FakeElement does not define `isConnected`; derive it from the parent chain to `document.body`.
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

const { shortcutRecorder } = await import("../src/hub/shortcut-recorder.ts");
const { t } = await import("../src/i18n/i18n.ts");

function keyEvent(type, code) {
  let prevented = false;
  let stopped = false;
  return {
    type,
    code,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    get prevented() {
      return prevented;
    },
    get stopped() {
      return stopped;
    },
  };
}

function suspendCalls() {
  return calls.filter((c) => c.cmd === "shortcuts_suspend").map((c) => c.args);
}

function mountRecorder(combo = ["ControlLeft", "KeyK"], onDone = () => {}) {
  const el = shortcutRecorder(combo, "windows", onDone, "Change shortcut");
  document.body.append(el);
  const cap = el.querySelector(".hub-keycap");
  const btn = el.querySelector(".hub-btn");
  assert.ok(cap, "expected keycap element");
  assert.ok(btn, "expected button element");
  assert.equal(btn.tagName, "BUTTON");
  return { el, cap, btn };
}

test("clicking Cancel toggles off recording, restores keycap, and unsuspends global shortcuts", () => {
  calls.length = 0;
  const done = [];
  const { el, cap, btn } = mountRecorder(["ControlLeft", "KeyK"], (c) =>
    done.push(c),
  );
  const initialCap = cap.textContent;

  btn.fire("click");
  assert.equal(btn.textContent, t("Cancel"));
  assert.equal(btn.classList.contains("on"), true);
  assert.equal(cap.textContent, t("Press the keys…"));
  assert.deepEqual(suspendCalls(), [{ suspended: true }]);

  btn.fire("click");
  assert.equal(btn.textContent, "Change shortcut");
  assert.equal(btn.classList.contains("on"), false);
  assert.equal(cap.textContent, initialCap);
  assert.deepEqual(suspendCalls(), [{ suspended: true }, { suspended: false }]);
  assert.equal((windowListeners.get("keydown") ?? []).length, 0);
  assert.equal((windowListeners.get("keyup") ?? []).length, 0);
  assert.equal((windowListeners.get("blur") ?? []).length, 0);
  assert.deepEqual(done, []);

  el.remove();
});

test("Enter keyup after keyboard activation does not abort recording and allows chord capture", () => {
  calls.length = 0;
  const done = [];
  const { el, btn } = mountRecorder([], (c) => done.push(c));

  // Browser triggers click on Enter keydown, then Enter keyup fires on window.
  btn.fire("click");
  const enterUp = keyEvent("keyup", "Enter");
  window.dispatchEvent(enterUp);

  assert.equal(btn.classList.contains("on"), true);
  assert.equal(btn.textContent, t("Cancel"));
  assert.equal(enterUp.prevented, false);
  assert.deepEqual(suspendCalls(), [{ suspended: true }]);

  // Now record AltLeft + KeyF.
  window.dispatchEvent(keyEvent("keydown", "AltLeft"));
  window.dispatchEvent(keyEvent("keydown", "KeyF"));
  window.dispatchEvent(keyEvent("keyup", "KeyF"));
  window.dispatchEvent(keyEvent("keyup", "AltLeft"));

  assert.deepEqual(done, [["AltLeft", "KeyF"]]);
  assert.equal(btn.classList.contains("on"), false);
  assert.equal(btn.textContent, "Change shortcut");
  assert.deepEqual(suspendCalls(), [{ suspended: true }, { suspended: false }]);

  el.remove();
});

test("unsupported key press restores previous keycap instead of leaving placeholder", () => {
  calls.length = 0;
  const done = [];
  const { el, cap, btn } = mountRecorder(["ControlLeft", "KeyK"], (c) =>
    done.push(c),
  );
  const initialCap = cap.textContent;

  btn.fire("click");
  window.dispatchEvent(keyEvent("keydown", "ArrowUp"));
  assert.equal(cap.textContent, "…");
  window.dispatchEvent(keyEvent("keyup", "ArrowUp"));

  assert.equal(cap.textContent, initialCap);
  assert.equal(btn.classList.contains("on"), false);
  assert.deepEqual(done, []);
  assert.deepEqual(suspendCalls(), [{ suspended: true }, { suspended: false }]);

  el.remove();
});

test("Escape cancels recording and restores keycap", () => {
  calls.length = 0;
  const done = [];
  const { el, cap, btn } = mountRecorder(["AltLeft", "KeyD"], (c) =>
    done.push(c),
  );
  const initialCap = cap.textContent;

  btn.fire("click");
  const esc = keyEvent("keydown", "Escape");
  window.dispatchEvent(esc);

  assert.equal(esc.prevented, true);
  assert.equal(esc.stopped, true);
  assert.equal(cap.textContent, initialCap);
  assert.equal(btn.classList.contains("on"), false);
  assert.equal(btn.textContent, "Change shortcut");
  assert.deepEqual(done, []);
  assert.deepEqual(suspendCalls(), [{ suspended: true }, { suspended: false }]);

  el.remove();
});

test("window blur cancels recording and cleans up listeners", () => {
  calls.length = 0;
  const { el, cap, btn } = mountRecorder([]);

  btn.fire("click");
  window.dispatchEvent({ type: "blur" });

  assert.equal(cap.textContent, "—");
  assert.equal(btn.classList.contains("on"), false);
  assert.equal(btn.textContent, "Change shortcut");
  assert.equal((windowListeners.get("keydown") ?? []).length, 0);
  assert.equal((windowListeners.get("keyup") ?? []).length, 0);
  assert.equal((windowListeners.get("blur") ?? []).length, 0);
  assert.deepEqual(suspendCalls(), [{ suspended: true }, { suspended: false }]);

  el.remove();
});

test("detached recorder cleans up on next key event without swallowing it and avoids duplicate unsuspend", () => {
  calls.length = 0;
  const { el, btn } = mountRecorder(["ControlLeft", "KeyK"]);

  btn.fire("click");
  el.remove();

  const ev = keyEvent("keydown", "KeyA");
  window.dispatchEvent(ev);

  assert.equal(ev.prevented, false);
  assert.equal(ev.stopped, false);
  assert.equal(btn.classList.contains("on"), false);
  assert.equal((windowListeners.get("keydown") ?? []).length, 0);
  assert.equal((windowListeners.get("keyup") ?? []).length, 0);
  assert.equal((windowListeners.get("blur") ?? []).length, 0);

  // Subsequent blur after detach teardown must not trigger duplicate unsuspend.
  window.dispatchEvent({ type: "blur" });
  assert.deepEqual(suspendCalls(), [{ suspended: true }, { suspended: false }]);
});

test("starting a second recorder cancels the previously active recorder", () => {
  calls.length = 0;
  const first = mountRecorder(["ControlLeft", "KeyK"]);
  const second = mountRecorder(["AltLeft", "KeyD"]);
  const firstInitialCap = first.cap.textContent;

  first.btn.fire("click");
  assert.equal(first.btn.classList.contains("on"), true);

  second.btn.fire("click");
  assert.equal(first.btn.classList.contains("on"), false);
  assert.equal(first.btn.textContent, "Change shortcut");
  assert.equal(first.cap.textContent, firstInitialCap);
  assert.equal(second.btn.classList.contains("on"), true);
  assert.equal(second.btn.textContent, t("Cancel"));
  assert.deepEqual(suspendCalls(), [
    { suspended: true },
    { suspended: false },
    { suspended: true },
  ]);

  // Clean up second recorder.
  second.btn.fire("click");
  first.el.remove();
  second.el.remove();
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
