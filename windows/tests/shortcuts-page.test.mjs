import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

const windowListeners = new Map();
const calls = [];
let saveSettingsHandler = null;

globalThis.window = {
  __TAURI_INTERNALS__: {
    invoke: async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "shortcuts_status") {
        return { actions: [], command: "lumen" };
      }
      if (cmd === "save_settings" && saveSettingsHandler) {
        return await saveSettingsHandler(args);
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

function keydownEvent(key = "a", opts = {}) {
  let prevented = false;
  let stopped = false;
  return {
    type: "keydown",
    key,
    code: opts.code ?? "KeyA",
    ctrlKey: opts.ctrlKey ?? false,
    altKey: opts.altKey ?? false,
    shiftKey: opts.shiftKey ?? false,
    metaKey: opts.metaKey ?? false,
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

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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

test("trocar de um atalho em gravação para outro atualiza o botão ativo no DOM sem desuspender no meio", async () => {
  calls.length = 0;
  saveSettingsHandler = null;
  const container = document.createElement("div");
  document.body.append(container);
  configureSettingsForTest({ container, page: "shortcuts" });

  const cleanup = await renderNotch("shortcuts", container);
  try {
    const first = container.querySelector(
      '[data-focus-key="shortcut-openMeuDia-keycap"]',
    );
    const second = container.querySelector(
      '[data-focus-key="shortcut-goToAlert-keycap"]',
    );
    assert.ok(first && second, "expected openMeuDia and goToAlert keycaps");

    first.fire("click");
    const firstRecording = container.querySelector(
      '[data-focus-key="shortcut-openMeuDia-keycap"]',
    );
    assert.ok(firstRecording.classList.contains("recording"));
    assert.deepEqual(
      calls.filter((c) => c.cmd === "shortcuts_suspend").map((c) => c.args),
      [{ suspended: true }],
    );

    const secondBeforeSwitch = container.querySelector(
      '[data-focus-key="shortcut-goToAlert-keycap"]',
    );
    secondBeforeSwitch.fire("click");

    const firstAfterSwitch = container.querySelector(
      '[data-focus-key="shortcut-openMeuDia-keycap"]',
    );
    const secondAfterSwitch = container.querySelector(
      '[data-focus-key="shortcut-goToAlert-keycap"]',
    );
    assert.equal(firstAfterSwitch.classList.contains("recording"), false);
    assert.equal(secondAfterSwitch.classList.contains("recording"), true);
    // Switching directly must not unsuspend between recordings.
    assert.deepEqual(
      calls.filter((c) => c.cmd === "shortcuts_suspend").map((c) => c.args),
      [{ suspended: true }],
    );

    // Pressing a valid shortcut updates goToAlert, not openMeuDia.
    window.dispatchEvent(
      keydownEvent("b", { code: "KeyB", ctrlKey: true, shiftKey: true }),
    );
    await flushMicrotasks();

    assert.equal(settingsState.settings.shortcuts.openMeuDia, undefined);
    assert.deepEqual(settingsState.settings.shortcuts.goToAlert, {
      keys: "Ctrl+Shift+B",
      enabled: true,
    });
    assert.deepEqual(
      calls.filter((c) => c.cmd === "shortcuts_suspend").map((c) => c.args),
      [{ suspended: true }, { suspended: false }],
    );
  } finally {
    cleanup();
    container.remove();
  }
});

test("salvar e limpar atalho aguardam save_settings concluir antes de shortcuts_suspend(false)", async () => {
  calls.length = 0;
  const save1 = deferred();
  const save2 = deferred();
  let saveIdx = 0;
  saveSettingsHandler = () => (saveIdx++ === 0 ? save1.promise : save2.promise);

  const container = document.createElement("div");
  document.body.append(container);
  configureSettingsForTest({ container, page: "shortcuts" });

  const cleanup = await renderNotch("shortcuts", container);
  try {
    // 1. Save new keys
    container
      .querySelector('[data-focus-key="shortcut-openMeuDia-keycap"]')
      .fire("click");
    window.dispatchEvent(
      keydownEvent("b", { code: "KeyB", ctrlKey: true, shiftKey: true }),
    );
    await flushMicrotasks();

    // State and UI updated immediately, save_settings sent, but unsuspend waits for save.
    assert.deepEqual(settingsState.settings.shortcuts.openMeuDia, {
      keys: "Ctrl+Shift+B",
      enabled: true,
    });
    const savedKeycap = container.querySelector(
      '[data-focus-key="shortcut-openMeuDia-keycap"]',
    );
    assert.equal(savedKeycap.classList.contains("recording"), false);
    assert.match(savedKeycap.textContent, /B/);
    assert.deepEqual(
      calls
        .filter(
          (c) => c.cmd === "shortcuts_suspend" || c.cmd === "save_settings",
        )
        .map((c) => ({ cmd: c.cmd, suspended: c.args?.suspended })),
      [
        { cmd: "shortcuts_suspend", suspended: true },
        { cmd: "save_settings", suspended: undefined },
      ],
    );

    save1.resolve(null);
    await flushMicrotasks();

    assert.deepEqual(
      calls
        .filter(
          (c) => c.cmd === "shortcuts_suspend" || c.cmd === "save_settings",
        )
        .map((c) => ({ cmd: c.cmd, suspended: c.args?.suspended })),
      [
        { cmd: "shortcuts_suspend", suspended: true },
        { cmd: "save_settings", suspended: undefined },
        { cmd: "shortcuts_suspend", suspended: false },
      ],
    );

    // 2. Clear shortcut with Backspace
    calls.length = 0;
    container
      .querySelector('[data-focus-key="shortcut-openMeuDia-keycap"]')
      .fire("click");
    window.dispatchEvent(keydownEvent("Backspace", { code: "Backspace" }));
    await flushMicrotasks();

    assert.deepEqual(settingsState.settings.shortcuts.openMeuDia, {
      keys: "",
      enabled: true,
    });
    const clearedKeycap = container.querySelector(
      '[data-focus-key="shortcut-openMeuDia-keycap"]',
    );
    assert.equal(clearedKeycap.classList.contains("recording"), false);
    assert.deepEqual(
      calls
        .filter(
          (c) => c.cmd === "shortcuts_suspend" || c.cmd === "save_settings",
        )
        .map((c) => ({ cmd: c.cmd, suspended: c.args?.suspended })),
      [
        { cmd: "shortcuts_suspend", suspended: true },
        { cmd: "save_settings", suspended: undefined },
      ],
    );

    save2.resolve(null);
    await flushMicrotasks();

    assert.deepEqual(
      calls
        .filter(
          (c) => c.cmd === "shortcuts_suspend" || c.cmd === "save_settings",
        )
        .map((c) => ({ cmd: c.cmd, suspended: c.args?.suspended })),
      [
        { cmd: "shortcuts_suspend", suspended: true },
        { cmd: "save_settings", suspended: undefined },
        { cmd: "shortcuts_suspend", suspended: false },
      ],
    );
  } finally {
    saveSettingsHandler = null;
    cleanup();
    container.remove();
  }
});

test("iniciar nova gravação antes do save anterior concluir ignora shortcuts_suspend(false) obsoleto", async () => {
  calls.length = 0;
  const pendingSave = deferred();
  saveSettingsHandler = () => pendingSave.promise;

  const container = document.createElement("div");
  document.body.append(container);
  configureSettingsForTest({ container, page: "shortcuts" });

  const cleanup = await renderNotch("shortcuts", container);
  try {
    container
      .querySelector('[data-focus-key="shortcut-openMeuDia-keycap"]')
      .fire("click");
    window.dispatchEvent(
      keydownEvent("b", { code: "KeyB", ctrlKey: true, shiftKey: true }),
    );

    // Start recording another shortcut before the first save settles.
    container
      .querySelector('[data-focus-key="shortcut-goToAlert-keycap"]')
      .fire("click");

    pendingSave.resolve(null);
    await flushMicrotasks();

    // Global shortcuts must remain suspended while goToAlert is recording.
    assert.equal(
      calls.some(
        (c) => c.cmd === "shortcuts_suspend" && c.args?.suspended === false,
      ),
      false,
    );
    assert.equal(
      container
        .querySelector('[data-focus-key="shortcut-goToAlert-keycap"]')
        .classList.contains("recording"),
      true,
    );

    // Cancelling the active recording restores global shortcuts.
    window.dispatchEvent(keydownEvent("Escape", { code: "Escape" }));
    assert.equal(
      calls.filter(
        (c) => c.cmd === "shortcuts_suspend" && c.args?.suspended === false,
      ).length,
      1,
    );
  } finally {
    saveSettingsHandler = null;
    cleanup();
    container.remove();
  }
});

test("falha ao salvar reverte estado e ainda chama shortcuts_suspend(false)", async () => {
  calls.length = 0;
  saveSettingsHandler = () => Promise.reject(new Error("disk full"));

  const container = document.createElement("div");
  document.body.append(container);
  configureSettingsForTest({ container, page: "shortcuts" });

  const cleanup = await renderNotch("shortcuts", container);
  try {
    container
      .querySelector('[data-focus-key="shortcut-openMeuDia-keycap"]')
      .fire("click");
    window.dispatchEvent(
      keydownEvent("b", { code: "KeyB", ctrlKey: true, shiftKey: true }),
    );
    await flushMicrotasks();

    assert.equal(settingsState.settings.shortcuts.openMeuDia, undefined);
    assert.deepEqual(
      calls.filter((c) => c.cmd === "shortcuts_suspend").map((c) => c.args),
      [{ suspended: true }, { suspended: false }],
    );
  } finally {
    saveSettingsHandler = null;
    cleanup();
    container.remove();
  }
});

test("clicar novamente no atalho em gravação cancela e restaura o botão", async () => {
  calls.length = 0;
  saveSettingsHandler = null;
  const container = document.createElement("div");
  document.body.append(container);
  configureSettingsForTest({ container, page: "shortcuts" });

  const cleanup = await renderNotch("shortcuts", container);
  try {
    const initialText = container.querySelector(
      '[data-focus-key="shortcut-openMeuDia-keycap"]',
    ).textContent;

    container
      .querySelector('[data-focus-key="shortcut-openMeuDia-keycap"]')
      .fire("click");
    const active = container.querySelector(
      '[data-focus-key="shortcut-openMeuDia-keycap"]',
    );
    assert.equal(active.classList.contains("recording"), true);

    active.fire("click");
    const afterCancel = container.querySelector(
      '[data-focus-key="shortcut-openMeuDia-keycap"]',
    );
    assert.equal(afterCancel.classList.contains("recording"), false);
    assert.equal(afterCancel.textContent, initialText);
    assert.deepEqual(
      calls.filter((c) => c.cmd === "shortcuts_suspend").map((c) => c.args),
      [{ suspended: true }, { suspended: false }],
    );

    const ev = keydownEvent("x");
    window.dispatchEvent(ev);
    assert.equal(ev.prevented, false);
    assert.equal(ev.stopped, false);
  } finally {
    cleanup();
    container.remove();
  }
});

test("redesenho da lista preserva foco no keycap e no switch ativos", async () => {
  calls.length = 0;
  saveSettingsHandler = null;
  const container = document.createElement("div");
  document.body.append(container);
  configureSettingsForTest({ container, page: "shortcuts" });

  const cleanup = await renderNotch("shortcuts", container);
  try {
    // 1. Focus preserved on keycap across start recording -> save -> cancel
    const keycap = container.querySelector(
      '[data-focus-key="shortcut-openMeuDia-keycap"]',
    );
    keycap.focus();
    keycap.fire("click");

    const recordingKeycap = container.querySelector(
      '[data-focus-key="shortcut-openMeuDia-keycap"]',
    );
    assert.notEqual(recordingKeycap, keycap);
    assert.equal(document.activeElement, recordingKeycap);

    window.dispatchEvent(
      keydownEvent("b", { code: "KeyB", ctrlKey: true, shiftKey: true }),
    );
    await flushMicrotasks();

    const savedKeycap = container.querySelector(
      '[data-focus-key="shortcut-openMeuDia-keycap"]',
    );
    assert.notEqual(savedKeycap, recordingKeycap);
    assert.equal(document.activeElement, savedKeycap);

    // 2. Focus preserved on switch across list redraw (e.g. settingsChanged)
    const sw = container.querySelector(
      '[data-focus-key="shortcut-openMeuDia-switch"]',
    );
    sw.focus();
    sw.fire("click");
    settingsState.shortcutsListener?.settingsChanged();

    const redrawnSw = container.querySelector(
      '[data-focus-key="shortcut-openMeuDia-switch"]',
    );
    assert.notEqual(redrawnSw, sw);
    assert.equal(document.activeElement, redrawnSw);
  } finally {
    cleanup();
    container.remove();
  }
});
