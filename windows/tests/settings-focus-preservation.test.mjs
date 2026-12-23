// Focus preservation tests for Active pills (page-pills.ts) and all five
// dynamic lists in General settings (page-general.ts): appProfilesRows,
// instrucoesRows, caladasRow, mochiPermissionsRows, and memoryAndPreferencesSection.

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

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
    if (url.endsWith(".css"))
      return { format: "module", source: "", shortCircuit: true };
    return nextLoad(url, context);
  },
});

const plainInvoke = internals.invoke;

function ensureIsConnected() {
  const sampleEl = document.createElement("div");
  const proto = Object.getPrototypeOf(sampleEl);
  if (!Object.getOwnPropertyDescriptor(proto, "isConnected")) {
    Object.defineProperty(proto, "isConnected", {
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
}

function setupDom() {
  installFakeDom();
  ensureIsConnected();
  globalThis.document.getElementById = () => null;
  globalThis.document.addEventListener = () => {};
  globalThis.document.removeEventListener = () => {};
  globalThis.document.documentElement = document.createElement("html");
  globalThis.addEventListener ??= () => {};
  globalThis.removeEventListener ??= () => {};
  Object.defineProperty(globalThis, "navigator", {
    value: { userAgent: "Windows" },
    configurable: true,
  });
  return globalThis.document;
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

globalThis.__LUMEN_WINDOWS__ = true;

let doc = setupDom();

const { setLanguage, t } = await import("../src/i18n/i18n.ts");
const { configureSettingsForTest, renderNotch } = await import(
  "../src/settings/main.ts"
);
const { settingsState } = await import("../src/settings/context.ts");
const { generalSection, memoryAndPreferencesSection, mochiPermissionsRows } =
  await import("../src/settings/page-general.ts");

beforeEach(() => {
  resetCalls();
  internals.invoke = plainInvoke;
  doc = setupDom();
  setLanguage("en");
  document.activeElement = document.body;
});

test("page-pills.ts: toggling an active pill switch preserves focus across redraw, rollback, and ignores background redraws", async () => {
  let failSave = false;
  internals.invoke = async (cmd, args) => {
    if (cmd === "agent_hooks_status") return {};
    if (cmd === "secret_has") return false;
    if (cmd === "orca_state") return null;
    if (cmd === "save_settings") {
      if (failSave) throw new Error("Disk full");
      return null;
    }
    return plainInvoke(cmd, args);
  };

  const container = doc.createElement("div");
  const outsideBtn = doc.createElement("button");
  outsideBtn.textContent = "Outside";
  doc.body.append(container, outsideBtn);

  configureSettingsForTest({
    initial: { mainPill: "claude", activeIntegrations: [] },
    container,
    page: "pills",
  });

  const cleanup = await renderNotch("pills", container);
  try {
    const switches = container.querySelectorAll('[role="switch"]');
    assert.ok(switches.length > 0, "renders pill switches");
    const firstSwitch = switches[0];
    const focusKey = firstSwitch.getAttribute("data-focus-key");
    assert.match(focusKey ?? "", /^pill-switch-.+$/);

    // Every pill color dot also has a deterministic data-focus-key.
    const colorDots = container.querySelectorAll(".color-dot");
    assert.ok(colorDots.length > 0, "renders pill color dots");
    for (const dot of colorDots) {
      assert.match(dot.getAttribute("data-focus-key") ?? "", /^pill-color-.+$/);
    }

    // 1. Toggle switch on -> focus stays on recreated switch with same data-focus-key
    firstSwitch.focus();
    assert.equal(firstSwitch.getAttribute("aria-checked"), "false");
    firstSwitch.fire("click");
    await flush();

    const afterToggle = container.querySelector(
      `[data-focus-key="${focusKey}"]`,
    );
    assert.ok(afterToggle);
    assert.notEqual(afterToggle, firstSwitch);
    assert.equal(afterToggle.getAttribute("aria-checked"), "true");
    assert.equal(
      document.activeElement,
      afterToggle,
      "focus remains on the toggled pill switch after redraw",
    );

    // 2. Toggle switch off with save failure -> rollback keeps focus on same switch
    failSave = true;
    afterToggle.fire("click");
    await flush();
    await flush();

    const afterRollback = container.querySelector(
      `[data-focus-key="${focusKey}"]`,
    );
    assert.ok(afterRollback);
    assert.equal(
      afterRollback.getAttribute("aria-checked"),
      "true",
      "save failure rolls back aria-checked",
    );
    assert.equal(
      document.activeElement,
      afterRollback,
      "focus stays on the same pill switch after save-failure rollback",
    );

    // 3. Background redraw via declaredViews does not steal focus from outside
    outsideBtn.focus();
    for (const redraw of settingsState.declaredViews) redraw();
    assert.equal(
      document.activeElement,
      outsideBtn,
      "background redraw does not steal focus when activeElement is outside groups",
    );
  } finally {
    cleanup();
    container.remove();
    outsideBtn.remove();
  }
});

test("page-general.ts appProfilesRows: removing a profile moves focus to next profile, then add button when empty", () => {
  const container = doc.createElement("div");
  doc.body.append(container);
  configureSettingsForTest({
    initial: {
      appProfiles: { "alpha.exe": "alerts", "beta.exe": "hide" },
    },
    container,
    page: "general",
  });

  const section = generalSection();
  container.append(section);

  const removeAlpha = section.querySelector(
    '[data-focus-key="app-profile-remove-alpha.exe"]',
  );
  const modeBeta = section.querySelector(
    '[data-focus-key="app-profile-mode-beta.exe"]',
  );
  assert.ok(
    removeAlpha && modeBeta,
    "app profile controls have data-focus-key",
  );

  // Remove first profile -> focus advances to remaining profile's control
  removeAlpha.focus();
  removeAlpha.fire("click");

  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "app-profile-remove-beta.exe",
    "removing first profile moves focus to remaining profile remove button",
  );

  // Remove last profile -> focus falls back to the "Escolher um app" add button
  document.activeElement.fire("click");
  const addBtn = section
    .find("button")
    .find((b) => b.textContent === "Escolher um app");
  assert.ok(addBtn);
  assert.equal(
    document.activeElement,
    addBtn,
    "removing last profile focuses the add button instead of document.body",
  );

  container.remove();
});

test("page-general.ts instrucoesRows: deleting an instruction moves focus to adjacent control, then add button when empty", () => {
  const container = doc.createElement("div");
  doc.body.append(container);
  configureSettingsForTest({
    initial: {
      falaInstrucoes: [
        {
          id: "inst1",
          texto: "Banco",
          hora: 8,
          minuto: 0,
          diasUteis: true,
          ligada: true,
        },
        {
          id: "inst2",
          texto: "Cliente",
          hora: 9,
          minuto: 30,
          diasUteis: false,
          ligada: true,
        },
      ],
    },
    container,
    page: "general",
  });

  const section = generalSection();
  container.append(section);

  // Verify all interactive controls have deterministic data-focus-key
  assert.ok(section.querySelector('[data-focus-key="instrucao-texto-inst1"]'));
  assert.ok(section.querySelector('[data-focus-key="instrucao-hora-inst1"]'));
  assert.ok(section.querySelector('[data-focus-key="instrucao-uteis-inst1"]'));
  assert.ok(section.querySelector('[data-focus-key="instrucao-ligada-inst1"]'));
  const deleteFirst = section.querySelector(
    '[data-focus-key="instrucao-apagar-inst1"]',
  );
  assert.ok(deleteFirst);

  // Delete first instruction -> focus moves to second instruction's delete button
  deleteFirst.focus();
  deleteFirst.fire("click");

  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "instrucao-apagar-inst2",
    "deleting first instruction moves focus to adjacent instruction control",
  );

  // Delete last instruction -> focus falls back to "Adicionar checagem" button
  document.activeElement.fire("click");
  const addBtn = section
    .find("button")
    .find((b) => b.textContent === "Adicionar checagem");
  assert.ok(addBtn);
  assert.equal(
    document.activeElement,
    addBtn,
    "deleting last instruction focuses the add button instead of document.body",
  );

  container.remove();
});

test("page-general.ts caladasRow: async delete uses aria-disabled, preserves focus to next item and fallback, and background load is a no-op", async () => {
  const initialLoad = deferred();
  const deleteCall = deferred();
  let deleteCalls = 0;

  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_regras") return initialLoad.promise;
    if (cmd === "proativo_apagar_regra") {
      deleteCalls += 1;
      return deleteCall.promise;
    }
    return plainInvoke(cmd, args);
  };

  const futureMs = Date.now() + 86_400_000;
  const container = doc.createElement("div");
  const outsideBtn = doc.createElement("button");
  outsideBtn.textContent = "Outside";
  doc.body.append(container, outsideBtn);

  configureSettingsForTest({
    initial: { falaCaladas: { bomDia: futureMs } },
    container,
    page: "general",
  });

  const section = generalSection();
  container.append(section);

  // 1. Background async load of proativoRegras must not steal focus
  outsideBtn.focus();
  initialLoad.resolve([
    {
      id: "r1",
      kind: "autoPause",
      description: "Avisos pausados automaticamente.",
    },
  ]);
  await flush();

  assert.equal(
    document.activeElement,
    outsideBtn,
    "initial proativoRegras load does not steal focus from outside",
  );

  // 2. Activating async regra button sets aria-disabled="true" (not disabled) and guards re-entry
  const regraBtn = section.querySelector('[data-focus-key="calada-regra-r1"]');
  assert.ok(regraBtn);
  regraBtn.focus();
  regraBtn.fire("click");
  assert.equal(regraBtn.getAttribute("aria-disabled"), "true");
  assert.notEqual(
    regraBtn.disabled,
    true,
    "must not set disabled=true before redraw",
  );
  // Second click while pending is ignored
  regraBtn.fire("click");
  assert.equal(deleteCalls, 1, "aria-disabled guards against re-entry");

  deleteCall.resolve([]);
  await flush();

  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "calada-viva-bomDia",
    "deleting regra moves focus to remaining viva button",
  );

  // 3. Reactivating last viva entry hides caladasRow and moves focus to Cutucadas fallback
  document.activeElement.fire("click");
  assert.notEqual(
    document.activeElement,
    document.body,
    "focus does not fall back to document.body when caladasRow becomes empty",
  );
  assert.ok(
    section.contains(document.activeElement),
    "focus falls back inside the general settings section",
  );
  assert.equal(document.activeElement.getAttribute("role"), "switch");

  container.remove();
  outsideBtn.remove();
});

test("page-general.ts mochiPermissionsRows: revoke/reset use aria-disabled, preserve focus to neighbor and section anchor, and background load is a no-op", async () => {
  const initialStatus = deferred();
  const revokePending = deferred();
  let revokeCalls = 0;
  let currentStatus = {
    healthy: true,
    alwaysAllow: ["tool.alpha", "tool.beta"],
  };

  internals.invoke = async (cmd, args) => {
    if (cmd === "mochi_permissions_status") {
      return initialStatus.settled ? currentStatus : initialStatus.promise;
    }
    if (cmd === "mochi_permissions_revoke") {
      revokeCalls += 1;
      await revokePending.promise;
      currentStatus = {
        healthy: true,
        alwaysAllow: currentStatus.alwaysAllow.filter((t) => t !== args.toolId),
      };
      return true;
    }
    if (cmd === "mochi_permissions_reset_default") {
      currentStatus = { healthy: true, alwaysAllow: [] };
      return null;
    }
    return plainInvoke(cmd, args);
  };

  const container = doc.createElement("div");
  const outsideBtn = doc.createElement("button");
  outsideBtn.textContent = "Outside";
  doc.body.append(container, outsideBtn);

  const [box] = mochiPermissionsRows();
  container.append(box);

  // 1. Background initial load does not steal focus
  outsideBtn.focus();
  initialStatus.settled = true;
  initialStatus.resolve(currentStatus);
  await flush();
  assert.equal(
    document.activeElement,
    outsideBtn,
    "initial permissionsStatus load does not steal focus",
  );

  // 2. Revoking first permission uses aria-disabled (not disabled) and moves focus to second
  const revokeAlpha = box.querySelector(
    '[data-focus-key="mochi-permission-revoke-tool.alpha"]',
  );
  assert.ok(revokeAlpha);
  revokeAlpha.focus();
  revokeAlpha.fire("click");

  assert.equal(revokeAlpha.getAttribute("aria-disabled"), "true");
  assert.notEqual(
    revokeAlpha.disabled,
    true,
    "must not set disabled=true before async refresh",
  );
  revokeAlpha.fire("click");
  assert.equal(revokeCalls, 1, "aria-disabled prevents duplicate revoke calls");

  revokePending.resolve();
  await flush();
  await flush();

  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "mochi-permission-revoke-tool.beta",
    "revoking first permission moves focus to next permission revoke button",
  );

  // 3. Revoking last permission moves focus to the section anchor (not document.body)
  document.activeElement.fire("click");
  await flush();
  await flush();

  assert.equal(
    document.activeElement,
    box,
    "revoking last permission moves focus to focusable section anchor",
  );
  assert.equal(box.getAttribute("tabindex"), "-1");

  // 4. Fail-closed reset also uses aria-disabled and restores focus to box anchor
  currentStatus = {
    healthy: false,
    failClosedReason: "Corrupt file",
    alwaysAllow: [],
  };
  const [unhealthyBox] = mochiPermissionsRows();
  container.append(unhealthyBox);
  await flush();

  const resetBtn = unhealthyBox.querySelector(
    '[data-focus-key="mochi-permissions-reset"]',
  );
  assert.ok(resetBtn);
  resetBtn.focus();
  resetBtn.fire("click");
  const resetConfirmBtn = unhealthyBox
    .find("button")
    .find((b) => b !== resetBtn && b.classList.contains("danger"));
  assert.ok(resetConfirmBtn, "opens inline confirmation banner for reset");
  resetConfirmBtn.fire("click");
  assert.equal(resetBtn.getAttribute("aria-disabled"), "true");
  assert.notEqual(resetBtn.disabled, true);
  await flush();
  await flush();

  assert.equal(
    document.activeElement,
    unhealthyBox,
    "resetting fail-closed permissions keeps focus on section anchor",
  );

  container.remove();
  outsideBtn.remove();
});

test("page-general.ts memoryAndPreferencesSection: confirming learned rule deletion moves focus to neighbor then rulesContainer anchor, and background load is a no-op", async () => {
  const initialView = deferred();
  let rules = [
    {
      id: "rule-1",
      kind: "muteChat",
      name: "Newsletter",
    },
    {
      id: "rule-2",
      kind: "muteSuggestionAgenda",
    },
  ];

  internals.invoke = async (cmd, args) => {
    if (cmd === "memoria_listar") {
      return { bloqueada: false, itens: [] };
    }
    if (cmd === "proativo_view") {
      return initialView.settled
        ? { rules, chats: [], items: [] }
        : initialView.promise;
    }
    if (cmd === "proativo_apagar_regra") {
      rules = rules.filter((r) => r.id !== args.id);
      return [];
    }
    return plainInvoke(cmd, args);
  };

  const container = doc.createElement("div");
  const outsideBtn = doc.createElement("button");
  outsideBtn.textContent = "Outside";
  doc.body.append(container, outsideBtn);

  configureSettingsForTest({ container, page: "general" });
  const section = memoryAndPreferencesSection();
  container.append(section);

  // 1. Background AvisosBridge.view() load does not steal focus
  outsideBtn.focus();
  initialView.settled = true;
  initialView.resolve({ rules, chats: [], items: [] });
  await flush();

  assert.equal(
    document.activeElement,
    outsideBtn,
    "initial AvisosBridge.view() load does not steal focus",
  );

  // 2. Open inline confirm for rule-1, confirm deletion -> focus moves to rule-2 delete button
  const deleteRule1 = section.querySelector(
    '[data-focus-key="learned-rule-delete-rule-1"]',
  );
  assert.ok(deleteRule1);
  deleteRule1.focus();
  deleteRule1.fire("click");

  const confirmBtn1 = section
    .find("button")
    .find((b) => b.textContent === t("Confirm deletion"));
  assert.ok(confirmBtn1, "inline confirmation banner renders confirm button");
  confirmBtn1.focus();
  confirmBtn1.fire("click");
  await flush();
  await flush();

  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "learned-rule-delete-rule-2",
    "confirming deletion of first learned rule moves focus to remaining rule delete button",
  );

  // 3. Confirm deletion of last learned rule -> focus moves to rulesContainer anchor (not document.body)
  document.activeElement.fire("click");
  const confirmBtn2 = section
    .find("button")
    .find((b) => b.textContent === t("Confirm deletion"));
  assert.ok(confirmBtn2);
  confirmBtn2.focus();
  confirmBtn2.fire("click");
  await flush();
  await flush();

  const rulesContainer = section.querySelectorAll(".av-list").at(-1);
  assert.ok(rulesContainer);
  assert.equal(
    document.activeElement,
    rulesContainer,
    "confirming deletion of last learned rule moves focus to rulesContainer anchor",
  );
  assert.equal(rulesContainer.getAttribute("tabindex"), "-1");
  assert.notEqual(document.activeElement, document.body);

  container.remove();
  outsideBtn.remove();
});
