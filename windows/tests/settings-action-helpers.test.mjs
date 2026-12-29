import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();
if (typeof window !== "undefined" && !window.addEventListener) {
  window.addEventListener = () => {};
  window.removeEventListener = () => {};
}
if (!document.addEventListener) {
  document.addEventListener = () => {};
  document.removeEventListener = () => {};
}

const internals = {
  invoke: async () => null,
  transformCallback: () => 0,
};
globalThis.window.__TAURI_INTERNALS__ = internals;

const {
  bindSettingsSection,
  createSettingsEventScope,
  guardAsyncButton,
  wireConnectionTest,
  wireDestructiveAction,
} = await import("../src/settings/parts.ts");
const { backupRows } = await import("../src/settings/backup.ts");
const { avisosWindowsSection } = await import(
  "../src/settings/avisos-windows.ts"
);
const { whatsappPessoalSection } = await import(
  "../src/settings/whatsapp-pessoal.ts"
);
const { h } = await import("../src/views/dom.ts");

const flush = () => new Promise((r) => setTimeout(r, 15));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("guardAsyncButton blocks rapid double-clicks and cleans up aria-busy in finally", async () => {
  const btn = h("button", { text: "Salvar" });
  document.body.append(btn);
  const d = deferred();
  let calls = 0;
  const handler = guardAsyncButton(btn, async () => {
    calls += 1;
    await d.promise;
  });

  const p1 = handler();
  const p2 = handler();
  await p2;
  assert.equal(calls, 1, "ignores overlapping second click");
  assert.equal(btn.disabled, true);
  assert.equal(btn.getAttribute("aria-busy"), "true");

  d.reject(new Error("boom"));
  await assert.rejects(p1, /boom/);

  assert.equal(btn.disabled, false, "re-enables button after error");
  assert.equal(btn.getAttribute("aria-busy"), null, "clears aria-busy");
  btn.remove();
});

test("wireDestructiveAction requires inline confirmation, supports Escape cancel, and guards confirm", async () => {
  const host = h("div", {});
  const btn = h("button", { class: "danger", text: "Apagar" });
  document.body.append(btn, host);

  let confirmed = 0;
  const d = deferred();
  wireDestructiveAction(btn, {
    host,
    message: "Apagar definitivamente?",
    confirmLabel: "Apagar",
    onConfirm: async () => {
      confirmed += 1;
      await d.promise;
    },
  });

  // First click opens confirmation without running action
  btn.focus();
  btn.fire("click");
  assert.equal(confirmed, 0);
  const banner = host.querySelector(".hub-confirm-banner");
  assert.ok(banner, "renders inline confirmation banner");

  // Escape cancels and restores focus to trigger
  banner.fire("keydown", { key: "Escape" });
  assert.equal(confirmed, 0);
  assert.equal(host.querySelector(".hub-confirm-banner"), null);
  assert.equal(document.activeElement, btn);

  // Open again and confirm
  btn.fire("click");
  const confirmBtn = host
    .querySelector(".hub-confirm-banner")
    ?.find("button")
    .find((b) => b.classList.contains("danger"));
  assert.ok(confirmBtn);
  confirmBtn.fire("click");
  assert.equal(confirmed, 1);
  assert.equal(btn.disabled, true);
  assert.equal(btn.getAttribute("aria-busy"), "true");

  d.resolve();
  await flush();
  assert.equal(btn.disabled, false);
  assert.equal(btn.getAttribute("aria-busy"), null);
  btn.remove();
  host.remove();
});

test("backupSection disables preview Restaurar/Desistir during restore and ignores Desistir", async () => {
  const restoreDeferred = deferred();
  const calls = [];
  internals.invoke = async (cmd) => {
    calls.push(cmd);
    if (cmd === "backup_abrir") {
      return {
        createdAt: "2026-01-01 12:00",
        version: "0.9.4",
        note: null,
        items: [
          {
            file: "settings.json",
            label: "Preferências",
            state: "changes",
            bytes: 120,
          },
        ],
      };
    }
    if (cmd === "backup_restaurar") {
      return restoreDeferred.promise;
    }
    return null;
  };

  const section = h("section", {}, ...backupRows());
  document.body.append(section);

  const openBtn = section
    .find("button")
    .find((b) => /Restaurar backup/i.test(b.textContent ?? ""));
  assert.ok(openBtn);
  openBtn.fire("click");
  await flush();

  const restoreBtn = section
    .find("button")
    .find((b) => b.textContent === "Restaurar");
  const cancelBtn = section
    .find("button")
    .find((b) => b.textContent === "Desistir");
  assert.ok(restoreBtn && cancelBtn);

  restoreBtn.fire("click");
  assert.equal(restoreBtn.disabled, true, "disables Restaurar while busy");
  assert.equal(cancelBtn.disabled, true, "disables Desistir while busy");

  // Attempting to cancel while restore is in flight must not invoke backup_cancelar
  cancelBtn.fire("click");
  await flush();
  assert.equal(calls.includes("backup_cancelar"), false);

  restoreDeferred.resolve({ ok: true });
  await flush();
  section.remove();
});

test("avisosWindowsSection surfaces request-access errors and rolls back failed app toggles", async () => {
  internals.invoke = async (cmd) => {
    if (cmd === "avisos_windows_settings") {
      return {
        access: "unspecified",
        prefs: { enabled: true, skipCovered: false },
        apps: [{ id: "slack", name: "Slack", on: true, covered: false }],
      };
    }
    if (cmd === "avisos_windows_request_access") {
      throw new Error("Acesso negado pelo sistema");
    }
    if (cmd === "avisos_windows_set_app") {
      throw new Error("Falha ao gravar preferência");
    }
    if (cmd === "plugin:event|listen") return 1;
    return null;
  };

  const section = avisosWindowsSection({
    toggle: (on, onChange) => {
      const el = h("button", {
        class: on ? "switch on" : "switch",
        role: "switch",
        "aria-checked": String(on),
      });
      el.addEventListener("click", () => {
        const next = !el.classList.contains("on");
        el.classList.toggle("on", next);
        el.setAttribute("aria-checked", String(next));
        onChange(next);
      });
      return el;
    },
  });
  document.body.append(section);
  await flush();

  const allowBtn = section
    .find("button")
    .find((b) => /Permitir|Allow/i.test(b.textContent ?? ""));
  assert.ok(allowBtn, "renders allow button when not permitted");
  allowBtn.fire("click");
  await flush();
  assert.ok(
    section.querySelector('[role="alert"]'),
    "shows error alert on requestAccess rejection",
  );
  assert.equal(allowBtn.disabled, false);

  // Now render permitted state with an app toggle and fail avisos_windows_set_app
  internals.invoke = async (cmd) => {
    if (cmd === "avisos_windows_settings") {
      return {
        access: "allowed",
        prefs: { enabled: true, skipCovered: false },
        apps: [{ id: "slack", name: "Slack", on: true, covered: false }],
      };
    }
    if (cmd === "avisos_windows_set_app") {
      throw new Error("Falha ao gravar preferência");
    }
    if (cmd === "plugin:event|listen") return 1;
    return null;
  };
  const section2 = avisosWindowsSection({
    toggle: (on, onChange) => {
      const el = h("button", {
        class: on ? "switch on" : "switch",
        role: "switch",
        "aria-checked": String(on),
      });
      el.addEventListener("click", () => {
        const next = !el.classList.contains("on");
        el.classList.toggle("on", next);
        el.setAttribute("aria-checked", String(next));
        onChange(next);
      });
      return el;
    },
  });
  document.body.append(section2);
  await flush();

  const switches = section2.querySelectorAll('[role="switch"]');
  const appSwitch = switches[switches.length - 1];
  assert.ok(appSwitch);
  assert.equal(appSwitch.getAttribute("aria-checked"), "true");
  appSwitch.fire("click");
  await flush();

  assert.equal(
    appSwitch.getAttribute("aria-checked"),
    "true",
    "rolls back switch state when avisos_windows_set_app rejects",
  );
  assert.ok(
    section2.querySelector('[role="alert"]'),
    "shows error alert on failed app toggle",
  );
  section.remove();
  section2.remove();
});

test("whatsappPessoalSection shows errorState on initial load failure and retries", async () => {
  let attempts = 0;
  internals.invoke = async (cmd) => {
    if (cmd === "pessoal_settings") {
      attempts += 1;
      throw new Error("ponte indisponível");
    }
    if (cmd === "plugin:event|listen") return 1;
    return null;
  };

  const section = whatsappPessoalSection({
    toggle: (on) => h("button", { role: "switch", "aria-checked": String(on) }),
  });
  document.body.append(section);
  await flush();

  assert.equal(attempts, 1);
  const retryBtn = section
    .find("button")
    .find((b) => /Tentar de novo/i.test(b.textContent ?? ""));
  assert.ok(retryBtn, "renders errorState with retry button");

  retryBtn.fire("click");
  await flush();
  assert.equal(attempts, 2, "retry button re-invokes pessoal_settings");
  section.remove();
});

test("bindSettingsSection retries failed initial load, applies views, and guards reload", async () => {
  const stateBox = h("div", {});
  const enableRow = h("div", {});
  const body = h("div", {});
  const section = h("section", {}, stateBox, enableRow, body);
  document.body.append(section);

  let loadCalls = 0;
  const views = [];
  const pending = deferred();
  const reload = bindSettingsSection({
    section,
    stateBox,
    enableRow,
    body,
    event: "test-settings",
    subscribe: async () => () => {},
    load: async () => {
      loadCalls += 1;
      if (loadCalls === 1) throw new Error("offline");
      if (loadCalls === 2) return null;
      if (loadCalls === 3) return { ok: true, rev: 1 };
      return pending.promise;
    },
    onView: (v) => views.push(v),
    errorTitle: "Falha ao carregar",
    errorDetail: "Tente novamente.",
  });

  await flush();
  assert.equal(loadCalls, 1);
  assert.equal(enableRow.style.display, "none");
  assert.equal(body.style.display, "none");
  const retryBtn1 = stateBox
    .find("button")
    .find((b) => b.textContent === "Tentar de novo");
  assert.ok(retryBtn1, "renders retry button on rejected load");

  // Retry returns null -> stays in errorState
  retryBtn1.fire("click");
  await flush();
  assert.equal(loadCalls, 2);
  const retryBtn2 = stateBox
    .find("button")
    .find((b) => b.textContent === "Tentar de novo");
  assert.ok(retryBtn2, "keeps errorState on null payload");

  // Retry succeeds -> clears errorState, shows enableRow, calls onView
  retryBtn2.fire("click");
  await flush();
  assert.equal(loadCalls, 3);
  assert.equal(stateBox.children.length, 0);
  assert.equal(enableRow.style.display, "");
  assert.deepEqual(views, [{ ok: true, rev: 1 }]);

  // Overlapping reload calls are guarded
  const p1 = reload();
  const p2 = reload();
  await p2;
  assert.equal(loadCalls, 4, "ignores overlapping reload");
  pending.resolve({ ok: true, rev: 2 });
  await p1;
  assert.deepEqual(views, [
    { ok: true, rev: 1 },
    { ok: true, rev: 2 },
  ]);
  section.remove();
});

test("bindSettingsSection keeps listener before first view and unlistens when disconnected after view", async () => {
  const stateBox = h("div", {});
  const enableRow = h("div", {});
  const body = h("div", {});
  const section = h("section", {}, stateBox, enableRow, body);
  // Intentionally NOT mounted yet (section.isConnected === false)

  let emitEvent = null;
  let unlistened = 0;
  const views = [];
  bindSettingsSection({
    section,
    stateBox,
    enableRow,
    body,
    event: "test-disconnect",
    subscribe: async (_event, handler) => {
      emitEvent = handler;
      return () => {
        unlistened += 1;
      };
    },
    load: async () => null,
    onView: (v) => views.push(v),
    errorTitle: "Erro",
    errorDetail: "Detalhe",
  });

  await flush();
  assert.equal(unlistened, 0);
  assert.ok(emitEvent);

  // First valid view arrives while section is still unmounted -> must NOT unlisten
  emitEvent({ rev: 1 });
  assert.equal(unlistened, 0, "does not unlisten before first valid view");
  assert.deepEqual(views, [{ rev: 1 }]);

  // Next event while still disconnected after a valid view -> unlistens and ignores payload
  emitEvent({ rev: 2 });
  assert.equal(unlistened, 1, "unlistens once disconnected after first view");
  assert.deepEqual(views, [{ rev: 1 }]);
});

test("wireConnectionTest handles success, error banner, and beforeTest abort preserving errorHost", async () => {
  const btn = h("button", { text: "Testar" });
  const errorHost = h("div", {});
  document.body.append(btn, errorHost);

  const states = [];
  let result = "";
  let shouldProceed = true;
  let shouldFail = false;
  let testCalls = 0;

  wireConnectionTest(btn, {
    beforeTest: async () => {
      if (!shouldProceed) {
        errorHost.replaceChildren(
          h("div", { class: "save-err", text: "Erro ao salvar" }),
        );
        return false;
      }
      return true;
    },
    test: async () => {
      testCalls += 1;
      if (shouldFail) throw new Error("sem resposta");
      return "conectado";
    },
    errorHost,
    errorFallback: "Não foi possível testar.",
    errorContext: "test.connection",
    onReset: () => {
      result = "";
    },
    onResult: (value) => {
      result = value;
    },
    onTestingChange: (active) => {
      states.push(active);
    },
  });

  // 1. beforeTest returning false aborts and preserves errorHost content
  shouldProceed = false;
  btn.fire("click");
  await flush();
  assert.equal(
    testCalls,
    0,
    "does not invoke test when beforeTest returns false",
  );
  assert.deepEqual(
    states,
    [],
    "does not toggle testing state on beforeTest abort",
  );
  assert.match(errorHost.textContent, /Erro ao salvar/);
  assert.equal(btn.disabled, false);

  // 2. test rejection clears previous errorHost, renders userErrorBanner, resets result
  shouldProceed = true;
  shouldFail = true;
  result = "stale";
  btn.fire("click");
  await flush();
  assert.equal(testCalls, 1);
  assert.deepEqual(states, [true, false]);
  assert.equal(result, "");
  assert.ok(
    errorHost.querySelector('[role="alert"]'),
    "renders userErrorBanner on error",
  );
  assert.equal(btn.disabled, false);

  // 3. subsequent success clears errorHost and delivers result
  shouldFail = false;
  btn.fire("click");
  await flush();
  assert.equal(testCalls, 2);
  assert.deepEqual(states, [true, false, true, false]);
  assert.equal(result, "conectado");
  assert.equal(errorHost.children.length, 0, "clears errorHost on next test");
  assert.equal(btn.disabled, false);

  btn.remove();
  errorHost.remove();
});

test("bindSettingsSection disposes via pageCleanups including late subscribe resolution and guards pre-view events", async () => {
  const { runPageCleanups } = await import("../src/settings/context.ts");
  runPageCleanups();

  const stateBox = h("div", {});
  const enableRow = h("div", {});
  const body = h("div", {});
  const section = h("section", {}, stateBox, enableRow, body);
  section.isConnected = true;
  document.body.append(section);

  const subDeferred = deferred();
  const loadDeferred = deferred();
  let emitEvent = null;
  let unlistened = 0;
  let extraDisposed = 0;
  const views = [];

  bindSettingsSection({
    section,
    stateBox,
    enableRow,
    body,
    event: "test-dispose",
    subscribe: async (_event, handler) => {
      emitEvent = handler;
      await subDeferred.promise;
      return () => {
        unlistened += 1;
      };
    },
    load: () => loadDeferred.promise,
    onView: (v) => views.push(v),
    onDispose: () => {
      extraDisposed += 1;
    },
    errorTitle: "Erro",
    errorDetail: "Detalhe",
  });

  // Unmount before subscribe or initial load resolve
  runPageCleanups();
  assert.equal(extraDisposed, 1, "invokes onDispose immediately");

  // Late subscribe resolution immediately calls unlisten
  subDeferred.resolve();
  await flush();
  assert.equal(
    unlistened,
    1,
    "calls unlisten even when subscribe resolves late",
  );

  // Late initial load and late events never invoke onView
  loadDeferred.resolve({ rev: 1 });
  emitEvent?.({ rev: 2 });
  await flush();
  assert.deepEqual(views, [], "detached/disposed section never calls onView");

  section.remove();
});

test("avisosWindowsSection renders retryable errorState on null or rejected initial load", async () => {
  let attempts = 0;
  internals.invoke = async (cmd) => {
    if (cmd === "avisos_windows_settings") {
      attempts += 1;
      if (attempts === 1) return null;
      if (attempts === 2) throw new Error("bridge offline");
      return {
        access: "allowed",
        enabled: true,
        skipCovered: false,
        apps: [],
      };
    }
    if (cmd === "plugin:event|listen") return 1;
    return null;
  };

  const section = avisosWindowsSection({
    toggle: (on) => h("button", { role: "switch", "aria-checked": String(on) }),
    pillActive: () => false,
    setPill: () => {},
  });
  document.body.append(section);
  await flush();

  assert.equal(attempts, 1);
  let retryBtn = section
    .find("button")
    .find((b) => b.textContent === "Tentar de novo");
  assert.ok(
    retryBtn,
    "shows retry button when avisos_windows_settings returns null",
  );

  // Retry rejects -> stays in error state
  retryBtn.fire("click");
  await flush();
  assert.equal(attempts, 2);
  retryBtn = section
    .find("button")
    .find((b) => b.textContent === "Tentar de novo");
  assert.ok(
    retryBtn,
    "keeps retry button when avisos_windows_settings rejects",
  );

  // Retry succeeds -> clears error state and reveals controls
  retryBtn.fire("click");
  await flush();
  assert.equal(attempts, 3);
  assert.equal(section.find(".hub-state-error").length, 0);
  section.remove();
});

test("createSettingsEventScope unlistens immediately when disposed before subscribe resolves", async () => {
  const pending = deferred();
  const cleanups = [];
  let subscribed = 0;
  let unlistened = 0;
  let emitEvent = null;
  const received = [];

  const scope = createSettingsEventScope({
    cleanups,
    subscribe: async (_event, handler) => {
      subscribed += 1;
      emitEvent = handler;
      return pending.promise;
    },
  });

  assert.equal(cleanups.length, 1, "registers dispose in cleanups");
  assert.equal(scope.isDisposed(), false);
  assert.equal(scope.isAlive(), true);

  scope.listen("pipe-error", (payload) => received.push(payload));
  assert.equal(subscribed, 1);

  // Dispose before subscribe resolves
  cleanups[0]();
  assert.equal(scope.isDisposed(), true);
  assert.equal(scope.isAlive(), false);

  // New listen calls after dispose must not subscribe
  scope.listen("late-event", (payload) => received.push(payload));
  assert.equal(subscribed, 1);

  // Resolving subscribe after dispose immediately invokes unlisten
  pending.resolve(() => {
    unlistened += 1;
  });
  await flush();
  assert.equal(unlistened, 1, "unlistens immediately upon late resolve");

  // Events fired after dispose are ignored
  emitEvent("ignored");
  assert.deepEqual(received, []);
});

test("createSettingsEventScope makes dispose idempotent and runs onDispose once", async () => {
  let onDisposeCalls = 0;
  let unlistenCalls = 0;

  const scope = createSettingsEventScope({
    onDispose: () => {
      onDisposeCalls += 1;
    },
    subscribe: async () => () => {
      unlistenCalls += 1;
    },
  });

  scope.listen("a", () => {});
  scope.listen("b", () => {});
  await flush();

  scope.dispose();
  scope.dispose();
  assert.equal(onDisposeCalls, 1, "onDispose runs at most once");
  assert.equal(unlistenCalls, 2, "each listener unlistens once");
});

test("createSettingsEventScope auto-disposes when isDisconnected returns true", async () => {
  let disconnected = false;
  let onDisposeCalls = 0;
  let unlistenCalls = 0;
  let emitEvent = null;
  const received = [];

  const scope = createSettingsEventScope({
    isDisconnected: () => disconnected,
    onDispose: () => {
      onDisposeCalls += 1;
    },
    subscribe: async (_event, handler) => {
      emitEvent = handler;
      return () => {
        unlistenCalls += 1;
      };
    },
  });

  scope.listen("proativo-changed", (payload) => received.push(payload));
  await flush();

  emitEvent("first");
  assert.deepEqual(received, ["first"]);
  assert.equal(scope.isAlive(), true);
  assert.equal(unlistenCalls, 0);

  disconnected = true;
  emitEvent("second");
  assert.deepEqual(received, ["first"], "skips handler once disconnected");
  assert.equal(scope.isDisposed(), true);
  assert.equal(scope.isAlive(), false);
  assert.equal(onDisposeCalls, 1);
  assert.equal(unlistenCalls, 1);
});

test("createSettingsEventScope swallows sync throws and rejected promises from unlisten", async () => {
  let unlistenCount = 0;
  let callIndex = 0;

  const scope = createSettingsEventScope({
    subscribe: async () => {
      const idx = callIndex++;
      if (idx === 0) {
        return () => {
          unlistenCount += 1;
          throw new Error("sync unlisten boom");
        };
      }
      if (idx === 1) {
        return async () => {
          unlistenCount += 1;
          throw new Error("async unlisten boom");
        };
      }
      return () => {
        unlistenCount += 1;
      };
    },
  });

  scope.listen("ev-sync", () => {});
  scope.listen("ev-async", () => {});
  scope.listen("ev-ok", () => {});
  await flush();

  assert.doesNotThrow(() => scope.dispose());
  await flush();
  assert.equal(
    unlistenCount,
    3,
    "runs all unlisten callbacks despite earlier sync/async failures",
  );
});

test("Sair da conta ChatGPT pede confirmação e, sem conta ativa, volta o chat para Anthropic com o aviso", async () => {
  const { chatGptAccountSection } = await import("../src/settings/chatgpt.ts");
  const { DEFAULT_SETTINGS } = await import("../src/core/state.ts");
  const chamadas = [];
  let statusDepois = null;
  const plainInvoke = internals.invoke;
  internals.invoke = async (cmd) => {
    chamadas.push(cmd);
    if (cmd === "chatgpt_sign_out")
      return { localCleared: true, remoteRevoked: false };
    if (cmd === "chatgpt_status") return statusDepois;
    return null;
  };
  try {
    const conta = {
      profileId: "p-1",
      label: "Conta Pessoal (Plus)",
      connected: true,
      planEnabled: true,
      active: true,
    };
    const inicial = { activeProfileId: "p-1", accounts: [conta] };
    statusDepois = {
      activeProfileId: null,
      accounts: [{ ...conta, connected: false, active: false }],
    };
    const settings = { ...DEFAULT_SETTINGS, chatProvider: "chatgpt" };
    let salvo = 0;
    const el = chatGptAccountSection(inicial, null, {
      settings,
      save: async () => {
        salvo += 1;
      },
    });

    el.find("button")
      .find((b) => b.textContent === "Sair")
      .fire("click");
    await flush();
    assert.equal(
      chamadas.includes("chatgpt_sign_out"),
      false,
      "não sai antes de confirmar",
    );
    assert.ok(
      el.find(".hub-confirm-banner").length > 0,
      "mostra a confirmação inline",
    );

    el.find("button")
      .find((b) => b.textContent === "Sair da conta")
      .fire("click");
    await flush();
    await flush();

    assert.equal(chamadas.filter((c) => c === "chatgpt_sign_out").length, 1);
    assert.equal(settings.chatProvider, "anthropic");
    assert.equal(salvo, 1);
    assert.equal(
      el.querySelector(".notice.ok").textContent,
      "Conta desconectada deste computador. O ChatGPT não confirmou a desconexão; para garantir, remova o Lumen nas configurações da sua conta ChatGPT. O chat voltou para o Claude (Anthropic), porque não há conta ChatGPT ativa.",
    );
  } finally {
    internals.invoke = plainInvoke;
  }
});
