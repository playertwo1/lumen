import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

const windowListeners = new Map();
const calls = [];

globalThis.window = {
  __TAURI_INTERNALS__: {
    invoke: async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "shortcuts_status") {
        return { actions: [], command: "lumen" };
      }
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

// `document.getElementById` and `addEventListener` are read at module load time by settings/hub modules.
document.getElementById = () => null;
document.addEventListener = () => {};
document.removeEventListener = () => {};
document.documentElement = document.createElement("html");
if (!globalThis.navigator) {
  Object.defineProperty(globalThis, "navigator", {
    value: { userAgent: "Windows" },
    configurable: true,
  });
}

const { configureSettingsForTest, renderNotch } = await import(
  "../src/settings/main.ts"
);
const { buildShortcutsPage } = await import(
  "../src/settings/page-shortcuts.ts"
);
const { settingsState } = await import("../src/settings/context.ts");

function keydownEvent(key = "a") {
  let prevented = false;
  let stopped = false;
  return {
    type: "keydown",
    key,
    code: "KeyA",
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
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

test("sair da aba de atalhos durante gravação remove listener global e restaura shortcutsSuspend(false)", async () => {
  calls.length = 0;
  const container = document.createElement("div");
  document.body.append(container);
  configureSettingsForTest({ container, page: "shortcuts" });

  const cleanup = await renderNotch("shortcuts", container);

  const keycap = container.querySelector(".keycap");
  assert.ok(keycap, "expected at least one shortcut keycap button");

  keycap.fire("click");
  assert.deepEqual(
    calls.filter((c) => c.cmd === "shortcuts_suspend").map((c) => c.args),
    [{ suspended: true }],
  );

  // Simulate switching to another Hub page without window blur.
  cleanup();

  assert.deepEqual(
    calls.filter((c) => c.cmd === "shortcuts_suspend").map((c) => c.args),
    [{ suspended: true }, { suspended: false }],
  );

  // Subsequent global keydown must NOT be intercepted by a leaked listener.
  const ev = keydownEvent("x");
  window.dispatchEvent(ev);
  assert.equal(ev.prevented, false);
  assert.equal(ev.stopped, false);

  container.remove();
});

test("desconexão do DOM sem cleanup explícito encerra gravação e restaura shortcutsSuspend(false) no próximo keydown", async () => {
  calls.length = 0;
  const container = document.createElement("div");
  document.body.append(container);
  settingsState.root = container;
  settingsState.pageCleanups.length = 0;

  const build = await buildShortcutsPage(container);
  assert.ok(build, "expected shortcuts page builder");
  container.append(...build());

  const keycap = container.querySelector(".keycap");
  assert.ok(keycap, "expected at least one shortcut keycap button");

  keycap.fire("click");
  assert.deepEqual(
    calls.filter((c) => c.cmd === "shortcuts_suspend").map((c) => c.args),
    [{ suspended: true }],
  );

  // Remove the container directly from the DOM without invoking pageCleanups.
  container.remove();

  const ev = keydownEvent("x");
  window.dispatchEvent(ev);
  assert.equal(ev.prevented, false);
  assert.deepEqual(
    calls.filter((c) => c.cmd === "shortcuts_suspend").map((c) => c.args),
    [{ suspended: true }, { suspended: false }],
  );
});
