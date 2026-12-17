import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

const windowListeners = new Map();

function captureFlag(options) {
  if (typeof options === "boolean") return options;
  return Boolean(options?.capture);
}

globalThis.window = {
  addEventListener(type, fn, options) {
    const capture = captureFlag(options);
    const list = windowListeners.get(type) ?? [];
    if (!list.some((item) => item.fn === fn && item.capture === capture)) {
      windowListeners.set(type, [...list, { fn, capture }]);
    }
  },
  removeEventListener(type, fn, options) {
    const capture = captureFlag(options);
    windowListeners.set(
      type,
      (windowListeners.get(type) ?? []).filter(
        (item) => !(item.fn === fn && item.capture === capture),
      ),
    );
  },
  dispatchEvent(ev) {
    for (const { fn } of [...(windowListeners.get(ev.type) ?? [])]) {
      fn(ev);
    }
  },
};

function listenerCount(type) {
  return (windowListeners.get(type) ?? []).length;
}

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
const { keyLabel } = await import("../src/hub/ui.ts");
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

function mountRecorder(combo = ["ControlLeft", "KeyK"], options) {
  const done = [];
  const el = shortcutRecorder(
    combo,
    "windows",
    (captured) => done.push(captured),
    t("Record"),
    options,
  );
  document.body.append(el);
  const cap = el.querySelector(".hub-keycap");
  const btn = el.querySelectorAll("button")[0];
  assert.ok(cap, "expected keycap element");
  assert.ok(btn, "expected record button");
  return { el, cap, btn, done };
}

test("clicking Cancel stops recording, restores saved label, and detaches window listeners", () => {
  const saved = ["ControlLeft", "KeyK"];
  const expectedLabel = keyLabel(`custom:${saved.join("+")}`, "windows");
  const { el, cap, btn, done } = mountRecorder(saved);

  assert.equal(cap.textContent, expectedLabel);
  assert.equal(btn.textContent, t("Record"));

  btn.fire("click");
  assert.equal(btn.textContent, t("Cancel"));
  assert.equal(btn.classList.contains("on"), true);
  assert.equal(cap.textContent, t("Press the keys…"));
  assert.equal(listenerCount("keydown"), 1);
  assert.equal(listenerCount("keyup"), 1);
  assert.equal(listenerCount("blur"), 1);

  window.dispatchEvent(keyEvent("keydown", "AltLeft"));
  assert.notEqual(cap.textContent, expectedLabel);

  // Clicking the button again while recording must cancel, not restart.
  btn.fire("click");
  assert.equal(btn.textContent, t("Record"));
  assert.equal(btn.classList.contains("on"), false);
  assert.equal(cap.textContent, expectedLabel);
  assert.equal(listenerCount("keydown"), 0);
  assert.equal(listenerCount("keyup"), 0);
  assert.equal(listenerCount("blur"), 0);
  assert.deepEqual(done, []);

  // Subsequent global keys must not be intercepted.
  const ev = keyEvent("keydown", "KeyA");
  window.dispatchEvent(ev);
  assert.equal(ev.prevented, false);
  assert.equal(ev.stopped, false);

  el.remove();
});

test("Escape cancels recording, restores saved label, and detaches listeners", () => {
  const saved = ["ShiftLeft", "KeyF"];
  const expectedLabel = keyLabel(`custom:${saved.join("+")}`, "windows");
  const { el, cap, btn, done } = mountRecorder(saved);

  btn.fire("click");
  window.dispatchEvent(keyEvent("keydown", "ControlLeft"));

  const esc = keyEvent("keydown", "Escape");
  window.dispatchEvent(esc);
  assert.equal(esc.prevented, true);
  assert.equal(esc.stopped, true);
  assert.equal(btn.textContent, t("Record"));
  assert.equal(btn.classList.contains("on"), false);
  assert.equal(cap.textContent, expectedLabel);
  assert.equal(listenerCount("keydown"), 0);
  assert.equal(listenerCount("keyup"), 0);
  assert.equal(listenerCount("blur"), 0);
  assert.deepEqual(done, []);

  el.remove();
});

test("window blur cancels recording and firing blur after stop is a safe no-op", () => {
  const saved = ["ControlLeft", "KeyM"];
  const expectedLabel = keyLabel(`custom:${saved.join("+")}`, "windows");
  const { el, cap, btn, done } = mountRecorder(saved);

  btn.fire("click");
  window.dispatchEvent(keyEvent("keydown", "AltLeft"));
  window.dispatchEvent({ type: "blur" });

  assert.equal(btn.textContent, t("Record"));
  assert.equal(btn.classList.contains("on"), false);
  assert.equal(cap.textContent, expectedLabel);
  assert.equal(listenerCount("keydown"), 0);
  assert.equal(listenerCount("keyup"), 0);
  assert.equal(listenerCount("blur"), 0);
  assert.deepEqual(done, []);

  // Firing blur again after stop must not throw or alter state.
  window.dispatchEvent({ type: "blur" });
  assert.equal(cap.textContent, expectedLabel);
  assert.equal(btn.textContent, t("Record"));

  el.remove();
});

test("AbortSignal stops active recording and ignores start when already aborted", () => {
  const controller = new AbortController();
  const saved = ["ControlLeft", "KeyJ"];
  const expectedLabel = keyLabel(`custom:${saved.join("+")}`, "windows");
  const { el, cap, btn, done } = mountRecorder(saved, {
    signal: controller.signal,
  });

  btn.fire("click");
  assert.equal(listenerCount("keydown"), 1);
  assert.equal(listenerCount("keyup"), 1);
  assert.equal(listenerCount("blur"), 1);

  controller.abort();
  assert.equal(btn.textContent, t("Record"));
  assert.equal(btn.classList.contains("on"), false);
  assert.equal(cap.textContent, expectedLabel);
  assert.equal(listenerCount("keydown"), 0);
  assert.equal(listenerCount("keyup"), 0);
  assert.equal(listenerCount("blur"), 0);
  assert.deepEqual(done, []);

  // Starting after abort must be ignored.
  btn.fire("click");
  assert.equal(btn.textContent, t("Record"));
  assert.equal(btn.classList.contains("on"), false);
  assert.equal(listenerCount("keydown"), 0);
  assert.equal(listenerCount("keyup"), 0);
  assert.equal(listenerCount("blur"), 0);

  el.remove();
});

test("detached el.isConnected guard cleans up on keydown without blocking keys", () => {
  const { el, btn, done } = mountRecorder(["ControlLeft", "KeyK"]);

  btn.fire("click");
  assert.equal(listenerCount("keydown"), 1);
  assert.equal(listenerCount("keyup"), 1);
  assert.equal(listenerCount("blur"), 1);

  // Detach element without firing abort.
  el.remove();
  assert.equal(el.isConnected, false);

  const downEv = keyEvent("keydown", "KeyA");
  window.dispatchEvent(downEv);
  assert.equal(downEv.prevented, false);
  assert.equal(downEv.stopped, false);
  assert.equal(listenerCount("keydown"), 0);
  assert.equal(listenerCount("keyup"), 0);
  assert.equal(listenerCount("blur"), 0);
  assert.deepEqual(done, []);
});

test("detached el.isConnected guard cleans up on keyup without blocking keys or calling onDone", () => {
  const { el, btn, done } = mountRecorder(["ControlLeft", "KeyK"]);

  btn.fire("click");
  window.dispatchEvent(keyEvent("keydown", "ControlLeft"));
  window.dispatchEvent(keyEvent("keydown", "KeyP"));

  el.remove();
  assert.equal(el.isConnected, false);

  const upEv = keyEvent("keyup", "KeyP");
  window.dispatchEvent(upEv);
  assert.equal(upEv.prevented, false);
  assert.equal(listenerCount("keydown"), 0);
  assert.equal(listenerCount("keyup"), 0);
  assert.equal(listenerCount("blur"), 0);
  assert.deepEqual(done, []);
});

test("normal shortcut capture calls onDone when all keys are released and detaches listeners", () => {
  const { el, cap, btn, done } = mountRecorder([]);
  assert.equal(cap.textContent, "—");

  btn.fire("click");
  const d1 = keyEvent("keydown", "ControlLeft");
  const d2 = keyEvent("keydown", "KeyK");
  window.dispatchEvent(d1);
  window.dispatchEvent(d2);
  assert.equal(d1.prevented, true);
  assert.equal(d1.stopped, true);
  assert.equal(d2.prevented, true);
  assert.equal(d2.stopped, true);

  // Releasing only one key does not finish recording yet.
  const u1 = keyEvent("keyup", "KeyK");
  window.dispatchEvent(u1);
  assert.equal(u1.prevented, true);
  assert.deepEqual(done, []);
  assert.equal(listenerCount("keydown"), 1);

  // Releasing the last held key finishes capture and detaches listeners.
  const u2 = keyEvent("keyup", "ControlLeft");
  window.dispatchEvent(u2);
  assert.equal(u2.prevented, true);
  assert.deepEqual(done, [["ControlLeft", "KeyK"]]);
  assert.equal(btn.textContent, t("Record"));
  assert.equal(btn.classList.contains("on"), false);
  assert.equal(listenerCount("keydown"), 0);
  assert.equal(listenerCount("keyup"), 0);
  assert.equal(listenerCount("blur"), 0);

  // Subsequent global keys must not be intercepted.
  const after = keyEvent("keydown", "KeyZ");
  window.dispatchEvent(after);
  assert.equal(after.prevented, false);
  assert.equal(after.stopped, false);

  el.remove();
});
