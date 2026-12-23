// Regression tests for shared settings redraw/row helpers and WCAG 2.2
// semantics across parts.ts, page-chat.ts, page-integrations.ts,
// page-agents.ts, and page-shortcuts.ts.

import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { settle } from "./helpers.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

globalThis.__LUMEN_WINDOWS__ = true;

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT", languages: ["en-US"] },
});

installFakeDom();

// Derive `isConnected` from the parent chain to `document.body` so
// `preserveFocusAroundRedraw`, `page-shortcuts.ts`, and `page-agents.ts`
// see accurate connection state in FakeElement.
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

const windowListeners = new Map();
globalThis.window = {
  __TAURI_INTERNALS__: internals,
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
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener() {},
};

document.getElementById = () => null;
document.addEventListener = () => {};
document.removeEventListener = () => {};
document.documentElement = document.createElement("html");

const { setLanguage, t } = await import("../src/i18n/i18n.ts");
const { h } = await import("../src/views/dom.ts");
const {
  diffManagedBlock,
  providerKeyRow,
  redrawSection,
  reviewDiffChange,
  statusDot,
} = await import("../src/settings/parts.ts");
const {
  configureSettingsForTest,
  MAX_ACTIVE,
  resetPageSlots,
  runPageCleanups,
  settingsState,
} = await import("../src/settings/context.ts");
const { buildChatPage, chatProvidersSection } = await import(
  "../src/settings/page-chat.ts"
);
const { buildIntegrationsPage, integrationsSection, ponteOrbitSection } =
  await import("../src/settings/page-integrations.ts");
const { buildAgentsPage, claudeSection } = await import(
  "../src/settings/page-agents.ts"
);
const { buildShortcutsPage } = await import(
  "../src/settings/page-shortcuts.ts"
);

const originalInvoke = internals.invoke;

function politeLiveRegionText() {
  return (
    document.body.querySelector('[data-live-region="polite"]')?.textContent ??
    ""
  );
}

function keydownEvent(key = "a", opts = {}) {
  return {
    type: "keydown",
    key,
    code: opts.code ?? "KeyA",
    ctrlKey: opts.ctrlKey ?? false,
    altKey: opts.altKey ?? false,
    shiftKey: opts.shiftKey ?? false,
    metaKey: opts.metaKey ?? false,
    preventDefault() {},
    stopPropagation() {},
  };
}

function clearTestContainers() {
  for (const child of [...document.body.children]) {
    if (child.getAttribute("data-live-region")) continue;
    child.remove();
  }
}

beforeEach(() => {
  resetCalls();
  internals.invoke = originalInvoke;
  setLanguage("en");
  runPageCleanups();
  resetPageSlots();
  clearTestContainers();
  document.activeElement = document.body;
  const polite = document.body.querySelector('[data-live-region="polite"]');
  if (polite) polite.textContent = "";
});

afterEach(() => {
  runPageCleanups();
  resetPageSlots();
  clearTestContainers();
  internals.invoke = originalInvoke;
  mock.timers.reset();
  setLanguage("en");
});

test("redrawSection preserves focus by data-focus-key, supports fallback, and never steals external focus", () => {
  const container = h("div");
  const outside = h("button", { type: "button", text: "Outside" });
  document.body.append(container, outside);

  let items = ["first", "second"];
  const render = () => {
    redrawSection(container, () => {
      for (const id of items) {
        container.append(
          h("button", {
            type: "button",
            "data-focus-key": `row-${id}`,
            text: id,
          }),
        );
      }
    });
  };
  render();

  const secondBtn = container.querySelector('[data-focus-key="row-second"]');
  assert.ok(secondBtn);
  secondBtn.focus();

  items = ["second", "first"];
  render();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "row-second",
  );

  // Fallback focus when container becomes empty.
  redrawSection(container, () => {}, { fallback: () => outside });
  assert.equal(document.activeElement, outside);

  // Background redraw does not steal focus when activeElement is outside container.
  items = ["first", "second"];
  render();
  assert.equal(document.activeElement, outside);
});

test("providerKeyRow associates label/input, hides accent dot, and sets Label-in-Name button labels", () => {
  const input = h("input", { type: "password" });
  const saveBtn = h("button", { text: "Save" });
  const removeBtn = h("button", { class: "danger", text: "Remove" });
  const hint = h("div", { class: "hint", text: "Key from example.com" });
  const row = providerKeyRow({
    name: "Google AI",
    accent: "#4285f4",
    input,
    saveButton: saveBtn,
    removeButton: removeBtn,
    status: statusDot(true),
    describedBy: hint,
  });

  const label = row.find("label")[0];
  assert.ok(label);
  assert.ok(input.id, "input should receive a generated id");
  assert.equal(label.getAttribute("for"), input.id);
  assert.equal(input.getAttribute("aria-describedby"), hint.id);

  const dot = label.querySelector(".dot");
  assert.ok(dot);
  assert.equal(dot.getAttribute("aria-hidden"), "true");

  assert.equal(saveBtn.getAttribute("aria-label"), "Save Google AI");
  assert.equal(removeBtn.getAttribute("aria-label"), "Remove Google AI");
});

test("reviewDiffChange focuses preview/error controls on open and diffManagedBlock restores focus on cancel", async () => {
  const host = h("div");
  document.body.append(host);

  // 1. Preview error focuses the Back button.
  const errBox = h("div");
  host.append(errBox);
  await reviewDiffChange({
    container: errBox,
    preview: async () => {
      throw new Error("invalid json");
    },
    apply: async () => "",
    onCancel: () => {},
    onApplied: () => {},
    backupText: (b) => b,
    confirmLabel: "Write",
    confirmClass: "primary",
  });
  assert.equal(document.activeElement?.tagName, "BUTTON");
  assert.ok(errBox.contains(document.activeElement));

  // 2. diffManagedBlock: opening diff focuses inside preview; Cancel restores focus to trigger.
  const block = diffManagedBlock({
    initial: { name: "Codex", installed: false, path: "/tmp/codex.toml" },
    name: (i) => i.name,
    path: (i) => i.path,
    statusOk: (i) => i.installed,
    statusHint: () => "Ready",
    primaryLabel: (i) => (i.installed ? "Reinstall…" : "Install…"),
    canRemove: (i) => i.installed,
    removeLabel: () => "Uninstall…",
    preview: async () => ({
      diff: "+hook",
      backup: "/tmp/codex.toml.bak",
      fingerprint: "fp-1",
    }),
    apply: async () => "",
    refresh: async (i) => i,
  });
  host.append(block);

  const installBtn = block.querySelector(
    '[data-focus-key="diff-block-primary"]',
  );
  assert.ok(installBtn);
  installBtn.focus();
  installBtn.fire("click");
  await settle();

  assert.ok(
    block.contains(document.activeElement) &&
      document.activeElement !== document.body,
    "opening diff preview must move focus inside the preview panel",
  );
  assert.equal(document.activeElement?.className, "diff");

  const cancelBtn = block
    .find("button")
    .find((b) => b.textContent === t("Cancel"));
  assert.ok(cancelBtn);
  cancelBtn.focus();
  cancelBtn.fire("click");

  assert.notEqual(document.activeElement, document.body);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "diff-block-primary",
  );
});

test("page-chat: subscriptionsSection, localSection, chatLocationSection, and chatProvidersSection a11y", async () => {
  const container = h("div");
  const outside = h("button", { type: "button", text: "Outside" });
  document.body.append(container, outside);

  configureSettingsForTest({
    container,
    page: "chat",
    initial: {
      ollamaUrl: "http://127.0.0.1:11434",
      chatProvider: "anthropic",
      chatLocation: "Recife, PE",
    },
  });

  let subRows = [
    {
      provider: "anthropic",
      tool: "claude",
      installed: true,
      signedIn: true,
      on: false,
      subscriptionOnly: false,
      signIn: "claude login",
      installUrl: "https://example.com",
    },
  ];

  internals.invoke = async (cmd, args) => {
    if (cmd === "subscription_status") return subRows;
    if (cmd === "subscription_set") {
      subRows = subRows.map((r) =>
        r.provider === args.provider ? { ...r, on: args.on } : r,
      );
      return subRows;
    }
    if (cmd === "secret_present") return false;
    if (cmd === "claude_ready") return false;
    if (cmd === "chatgpt_status") {
      return {
        cliInstalled: false,
        connected: false,
        email: null,
        plan: null,
        authMode: null,
      };
    }
    if (cmd === "claude_models") return [];
    if (cmd === "save_settings") return null;
    return originalInvoke(cmd, args);
  };

  const build = await buildChatPage(container);
  assert.ok(build);
  container.append(...build());
  await settle();

  // 1. subscriptionsSection preserves focus on switch toggle.
  const subSwitch = container.querySelector(
    '[data-focus-key="sub-anthropic-switch"]',
  );
  assert.ok(subSwitch);
  subSwitch.focus();
  subSwitch.fire("click");
  await settle();
  assert.notEqual(document.activeElement, document.body);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "sub-anthropic-switch",
  );

  // 2. chatLocationSection has a programmatic <label for> association.
  const locationInput = container
    .find("input")
    .find((el) => el.getAttribute("placeholder") === "Cidade, UF");
  assert.ok(locationInput);
  assert.ok(locationInput.id, "location input must have an id");
  const locationLabel = container
    .find("label")
    .find((l) => l.getAttribute("for") === locationInput.id);
  assert.ok(locationLabel, "location input must have a matching <label for>");

  // 3. chatProvidersSection: all 3 inputs have <label for> and provider-named buttons.
  const providersSec = chatProvidersSection(
    {
      "google-api-key": true,
      "openai-api-key": true,
      "openrouter-api-key": true,
    },
    () => {},
  );
  for (const name of ["Google AI", "OpenAI", "OpenRouter"]) {
    const label = providersSec
      .find("label")
      .find((l) => l.textContent.includes(name));
    assert.ok(label, `expected label for ${name}`);
    const forId = label.getAttribute("for");
    assert.ok(forId, `label for ${name} must have for attribute`);
    const input = providersSec.querySelector(`#${forId}`);
    assert.ok(input, `expected input #${forId} for ${name}`);
    const dot = label.querySelector(".dot");
    assert.equal(dot?.getAttribute("aria-hidden"), "true");

    const saveBtn = providersSec
      .find("button")
      .find((b) => b.getAttribute("aria-label") === `${t("Save")} ${name}`);
    const removeBtn = providersSec
      .find("button")
      .find((b) => b.getAttribute("aria-label") === `${t("Remove")} ${name}`);
    assert.ok(saveBtn, `expected Save button labeled for ${name}`);
    assert.ok(removeBtn, `expected Remove button labeled for ${name}`);
  }

  // 4. localSection: "Use in chat" keeps focus inside section (not document.body).
  const useBtn = container.querySelector('[data-focus-key="local-ollama-use"]');
  assert.ok(useBtn);
  useBtn.focus();
  useBtn.fire("click");
  await settle();
  assert.notEqual(document.activeElement, document.body);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "local-ollama-connection",
  );

  // 5. localSection: "Disconnect" opens inline confirm and restores focus to "Connect" on same server row.
  const disconnectBtn = container.querySelector(
    '[data-focus-key="local-ollama-connection"]',
  );
  assert.ok(disconnectBtn);
  disconnectBtn.focus();
  disconnectBtn.fire("click");
  const confirmDisconnectBtn = container
    .querySelector(".hub-confirm-banner")
    ?.find("button")
    .find((b) => b.classList.contains("danger"));
  assert.ok(confirmDisconnectBtn);
  confirmDisconnectBtn.fire("click");
  await settle();
  assert.notEqual(document.activeElement, document.body);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "local-ollama-connection",
  );
  assert.equal(document.activeElement?.textContent, t("Connect"));

  // 6. External localRedraw does not steal focus from outside control.
  outside.focus();
  settingsState.localRedraw?.();
  assert.equal(document.activeElement, outside);
});

test("page-integrations: googleSection disclosure + focus and integrationsSection MAX_ACTIVE announce", async () => {
  const container = h("div");
  document.body.append(container);
  configureSettingsForTest({ container, page: "integrations" });

  let googleStatus = {
    configured: false,
    connected: false,
    hasClientSecret: false,
    clientIdPreview: null,
    email: null,
    displayName: null,
    weeklyBackupEnabled: false,
    driveFolder: "Segunda Mente/Lumen-PC",
    lastBackupAt: null,
    lastRestoreAt: null,
    lastBackupError: null,
  };

  internals.invoke = async (cmd, args) => {
    if (cmd === "google_status") return googleStatus;
    if (cmd === "google_set_weekly_backup") {
      googleStatus = { ...googleStatus, weeklyBackupEnabled: args.enabled };
      return googleStatus;
    }
    if (cmd === "google_wizard_status") {
      return { step: "intro", configured: false, connected: false };
    }
    if (cmd === "secret_present") return false;
    if (cmd === "spotify_installed") return true;
    if (cmd === "google_wizard_start") {
      return { step: "intro", configured: false, connected: false };
    }
    return originalInvoke(cmd, args);
  };

  const build = await buildIntegrationsPage(container);
  assert.ok(build);
  container.append(...build());
  await settle();

  // 1. toggleWizard exposes aria-expanded="false" when closed, "true" + aria-controls when open, and keeps focus.
  const toggleClosed = container.querySelector(
    '[data-focus-key="google-wizard-toggle"]',
  );
  assert.ok(toggleClosed);
  assert.equal(toggleClosed.getAttribute("aria-expanded"), "false");
  assert.equal(toggleClosed.getAttribute("aria-controls"), null);

  toggleClosed.focus();
  toggleClosed.fire("click");
  await settle();

  const toggleOpen = container.querySelector(
    '[data-focus-key="google-wizard-toggle"]',
  );
  assert.ok(toggleOpen);
  assert.equal(document.activeElement, toggleOpen);
  assert.equal(toggleOpen.getAttribute("aria-expanded"), "true");
  const controlsId = toggleOpen.getAttribute("aria-controls");
  assert.ok(controlsId, "aria-controls must be set when wizard is open");
  assert.ok(
    container.querySelector(`#${controlsId}`),
    "aria-controls must point to mounted wizard element",
  );

  // Closing wizard preserves focus and resets aria-expanded="false".
  toggleOpen.fire("click");
  const toggleReclosed = container.querySelector(
    '[data-focus-key="google-wizard-toggle"]',
  );
  assert.equal(document.activeElement, toggleReclosed);
  assert.equal(toggleReclosed?.getAttribute("aria-expanded"), "false");

  // 2. Toggling weekly backup switch preserves focus across async redraws.
  const backupSwitch = container.querySelector(
    '[data-focus-key="google-weekly-backup"]',
  );
  assert.ok(backupSwitch);
  backupSwitch.focus();
  backupSwitch.fire("click");
  await settle();
  assert.notEqual(document.activeElement, document.body);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "google-weekly-backup",
  );

  // 3. integrationsSection announces politely when attempting to exceed MAX_ACTIVE.
  mock.timers.enable({ apis: ["setTimeout"] });
  const allSwitches = container
    .find("button")
    .filter(
      (b) =>
        b.getAttribute("role") === "switch" &&
        b.getAttribute("aria-labelledby")?.startsWith("settings-int-name-"),
    );
  assert.ok(allSwitches.length > MAX_ACTIVE);

  settingsState.settings.activeIntegrations = Array.from(
    { length: MAX_ACTIVE },
    (_, i) => `fake_pill_${i}`,
  );
  const section = integrationsSection({});
  container.append(section);
  const inactiveSwitch = section
    .find("button")
    .find(
      (b) =>
        b.getAttribute("role") === "switch" &&
        b.getAttribute("aria-checked") === "false",
    );
  assert.ok(inactiveSwitch);
  inactiveSwitch.fire("click");
  mock.timers.tick(60);

  assert.equal(inactiveSwitch.getAttribute("aria-checked"), "false");
  assert.match(
    politeLiveRegionText(),
    new RegExp(`Limite de ${MAX_ACTIVE} pílulas ativas atingido`),
  );
});

test("page-integrations: semantic fieldsets/legends and unique Label-in-Name Save buttons across integrationsSection and ponteOrbitSection", () => {
  const intSection = integrationsSection({});
  const ponteSection = ponteOrbitSection({});

  const intFieldsets = intSection.find("fieldset");
  assert.ok(
    intFieldsets.length >= 8,
    "integrationsSection renders a <fieldset> per integration",
  );
  for (const fs of intFieldsets) {
    const legend = fs.find("legend")[0];
    assert.ok(legend, "every integration fieldset has a visible <legend>");
    assert.ok(
      legend.textContent.trim().length > 0,
      "integration legend has non-empty service name",
    );
  }

  const ponteFieldsets = ponteSection.find("fieldset");
  assert.equal(ponteFieldsets.length, 1);
  assert.equal(ponteFieldsets[0].find("legend")[0]?.textContent, "Ponte Orbit");

  const intSaveButtons = intSection
    .find("button")
    .filter((b) => b.textContent === t("Save"));
  const ponteSaveButtons = ponteSection
    .find("button")
    .filter((b) => b.textContent === "Salvar");

  assert.equal(
    intSaveButtons.length,
    11,
    "11 credential Save buttons in integrationsSection",
  );
  assert.equal(
    ponteSaveButtons.length,
    4,
    "4 credential Salvar buttons in ponteOrbitSection",
  );

  const seenLabels = new Set();
  for (const btn of [...intSaveButtons, ...ponteSaveButtons]) {
    const visible = btn.textContent.trim();
    const ariaLabel = btn.getAttribute("aria-label") ?? "";
    assert.ok(
      ariaLabel.startsWith(`${visible} `),
      `button "${ariaLabel}" must start with visible label "${visible}" (WCAG 2.5.3)`,
    );
    assert.ok(
      ariaLabel.includes(" — "),
      `button "${ariaLabel}" must include service and field context`,
    );
    assert.ok(
      !seenLabels.has(ariaLabel),
      `duplicate Save button aria-label: "${ariaLabel}"`,
    );
    seenLabels.add(ariaLabel);
  }
  assert.equal(seenLabels.size, 15);
  assert.ok(seenLabels.has(`${t("Save")} GitHub — ${t("Token")}`));
  assert.ok(seenLabels.has(`${t("Save")} GitLab — ${t("Token")}`));
  assert.ok(seenLabels.has("Salvar Ponte Orbit — Chave do Orbit"));
});

test("page-integrations: googleSection labels, aria-busy focus preservation, fallbackFocusKey, and restore confirm keyboard lifecycle", async () => {
  const container = h("div");
  document.body.append(container);
  configureSettingsForTest({ container, page: "integrations" });

  let googleStatus = {
    configured: true,
    connected: true,
    hasClientSecret: false,
    clientIdPreview: "123456...apps.googleusercontent.com",
    email: "user@example.test",
    displayName: "Test User",
    weeklyBackupEnabled: false,
    driveFolder: "Segunda Mente/Lumen-PC",
    lastBackupAt: null,
    lastRestoreAt: null,
    lastBackupError: null,
  };

  let resolveSaveCfg;
  let saveCfgCalls = 0;
  internals.invoke = async (cmd, args) => {
    if (cmd === "google_status") return googleStatus;
    if (cmd === "google_save_client_config") {
      saveCfgCalls += 1;
      return new Promise((resolve) => {
        resolveSaveCfg = () => resolve(googleStatus);
      });
    }
    if (cmd === "google_clear_client_config") {
      googleStatus = {
        ...googleStatus,
        configured: false,
        connected: false,
        clientIdPreview: null,
      };
      return googleStatus;
    }
    if (cmd === "secret_present") return false;
    if (cmd === "spotify_installed") return true;
    return originalInvoke(cmd, args);
  };

  const build = await buildIntegrationsPage(container);
  assert.ok(build);
  container.append(...build());
  await settle();

  // 1. Both clientInput and secretInput have persistent visible <label for>.
  const clientInput = container.querySelector(
    '[data-focus-key="google-client-id"]',
  );
  const secretInput = container.querySelector(
    '[data-focus-key="google-client-secret"]',
  );
  assert.ok(clientInput && secretInput);
  assert.ok(clientInput.id && secretInput.id);
  const clientLabel = container
    .find("label")
    .find((l) => l.getAttribute("for") === clientInput.id);
  const secretLabel = container
    .find("label")
    .find((l) => l.getAttribute("for") === secretInput.id);
  assert.ok(clientLabel && clientLabel.textContent.trim().length > 0);
  assert.ok(secretLabel && secretLabel.textContent.trim().length > 0);

  // 2. Async save uses aria-busy="true" (never disabled), ignores duplicate clicks, and preserves focus.
  clientInput.value = "12345.apps.googleusercontent.com";
  const saveCfgBtn = container.querySelector(
    '[data-focus-key="google-save-cfg"]',
  );
  assert.ok(saveCfgBtn);
  saveCfgBtn.focus();
  saveCfgBtn.fire("click");

  const busySaveBtn = container.querySelector(
    '[data-focus-key="google-save-cfg"]',
  );
  assert.ok(busySaveBtn);
  assert.equal(busySaveBtn.getAttribute("aria-busy"), "true");
  assert.notEqual(busySaveBtn.disabled, true);
  assert.equal(document.activeElement, busySaveBtn);

  // Duplicate click while busy is ignored.
  busySaveBtn.fire("click");
  assert.equal(saveCfgCalls, 1);

  resolveSaveCfg();
  await settle();
  const doneSaveBtn = container.querySelector(
    '[data-focus-key="google-save-cfg"]',
  );
  assert.ok(doneSaveBtn);
  assert.equal(doneSaveBtn.getAttribute("aria-busy"), null);
  assert.equal(document.activeElement, doneSaveBtn);

  // 3. Restore confirmation focuses Cancel, Escape and Cancel both restore focus to restoreBtn.
  const restoreBtn = container.querySelector(
    '[data-focus-key="google-restore"]',
  );
  assert.ok(restoreBtn);
  restoreBtn.focus();
  restoreBtn.fire("click");

  const confirmBanner = container.querySelector(".hub-confirm-banner");
  assert.ok(confirmBanner, "opens inline confirmation banner");
  assert.equal(
    document.activeElement?.textContent,
    "Cancelar",
    "focuses Cancel button on open",
  );

  // Escape dismisses and returns focus to restoreBtn.
  confirmBanner.fire("keydown", keydownEvent("Escape", { code: "Escape" }));
  assert.equal(container.querySelector(".hub-confirm-banner"), null);
  assert.equal(document.activeElement, restoreBtn);

  // Reopen and click Cancel -> returns focus to restoreBtn.
  restoreBtn.fire("click");
  const cancelBtn = container
    .querySelector(".hub-confirm-banner")
    ?.find("button")
    .find((b) => b.textContent === "Cancelar");
  assert.ok(cancelBtn);
  assert.equal(document.activeElement, cancelBtn);
  cancelBtn.fire("click");
  assert.equal(container.querySelector(".hub-confirm-banner"), null);
  assert.equal(document.activeElement, restoreBtn);

  // 4. Unmounting clearCfgBtn keeps focus inside section (never drops to document.body).
  const clearCfgBtn = container.querySelector(
    '[data-focus-key="google-clear-cfg"]',
  );
  assert.ok(clearCfgBtn);
  clearCfgBtn.focus();
  clearCfgBtn.fire("click");
  const confirmClearCfgBtn = container
    .querySelector(".hub-confirm-banner")
    ?.find("button")
    .find((b) => b.classList.contains("danger"));
  assert.ok(confirmClearCfgBtn);
  confirmClearCfgBtn.fire("click");
  await settle();
  assert.equal(
    container.querySelector('[data-focus-key="google-clear-cfg"]'),
    null,
  );
  assert.notEqual(document.activeElement, document.body);
  assert.ok(container.contains(document.activeElement));
});

test("page-agents: claudeSection preserves focus on pipe-error, ignores background pipe-error, and restores focus on diff cancel", async () => {
  const container = h("div");
  const outside = h("button", { type: "button", text: "Outside" });
  document.body.append(container, outside);

  configureSettingsForTest({ container, page: "agents" });

  internals.invoke = async (cmd, args) => {
    if (cmd === "hooks_preview") {
      return {
        diff: "+hook",
        backup: "/tmp/settings.json.bak",
        fingerprint: "fp-claude",
      };
    }
    if (cmd === "hooks_status") {
      return {
        installed: false,
        planRelayInstalled: false,
        settingsPath: "/tmp/settings.json",
        hookPath: "/tmp/coucou-hook.exe",
        hookReady: true,
        relayError: null,
      };
    }
    if (cmd === "agent_hooks_list") return [];
    if (cmd === "mcp_status") return [];
    return originalInvoke(cmd, args);
  };

  const section = claudeSection({
    installed: false,
    planRelayInstalled: false,
    settingsPath: "/tmp/settings.json",
    hookPath: "/tmp/coucou-hook.exe",
    hookReady: true,
    relayError: null,
  });
  container.append(section);
  await settle();

  // 1. pipe-error while focus is inside claudeSection preserves focus.
  const installBtn = section.querySelector(
    '[data-focus-key="claude-hooks-install"]',
  );
  assert.ok(installBtn);
  installBtn.focus();
  emit("pipe-error", "pipe ocupado");
  assert.notEqual(document.activeElement, document.body);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "claude-hooks-install",
  );

  // 2. pipe-error while focus is outside claudeSection does not steal focus.
  outside.focus();
  emit("pipe-error", null);
  assert.equal(document.activeElement, outside);

  // 3. Opening diff preview moves focus into preview, and Cancel restores focus to trigger.
  const freshInstall = section.querySelector(
    '[data-focus-key="claude-hooks-install"]',
  );
  assert.ok(freshInstall);
  freshInstall.focus();
  freshInstall.fire("click");
  await settle();
  assert.ok(
    section.contains(document.activeElement) &&
      document.activeElement !== document.body,
  );
  const cancelBtn = section
    .find("button")
    .find((b) => b.textContent === t("Cancel"));
  assert.ok(cancelBtn);
  cancelBtn.focus();
  cancelBtn.fire("click");
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "claude-hooks-install",
  );

  // 4. planSection diff preview + Cancel restores focus inside planSection.
  const pageContainer = h("div");
  document.body.append(pageContainer);
  configureSettingsForTest({ container: pageContainer, page: "agents" });
  const build = await buildAgentsPage(pageContainer);
  assert.ok(build);
  pageContainer.append(...build());
  await settle();

  const planRelayBtn = pageContainer.querySelector(
    '[data-focus-key="plan-relay-toggle"]',
  );
  assert.ok(planRelayBtn);
  internals.invoke = async (cmd, args) => {
    if (cmd === "status_line_preview") {
      return {
        diff: "+statusLine",
        backup: "/tmp/settings.json.bak",
        fingerprint: "fp-plan",
      };
    }
    return originalInvoke(cmd, args);
  };
  planRelayBtn.focus();
  planRelayBtn.fire("click");
  await settle();
  const planCancel = pageContainer
    .find("button")
    .find((b) => b.textContent === t("Cancel"));
  assert.ok(planCancel);
  planCancel.focus();
  planCancel.fire("click");
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "plan-relay-toggle",
  );
});

test("page-shortcuts: keycaps expose action name via aria-labelledby and record() announces start, save, clear, and cancel", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const container = h("div");
  document.body.append(container);
  configureSettingsForTest({ container, page: "shortcuts" });

  internals.invoke = async (cmd, args) => {
    if (cmd === "shortcuts_status") return { actions: [], command: "lumen" };
    return originalInvoke(cmd, args);
  };

  const build = await buildShortcutsPage(container);
  assert.ok(build);
  container.append(...build());

  // Every keycap exposes its action name and own label via aria-labelledby.
  const keycaps = container
    .find("button")
    .filter((b) => b.classList.contains("keycap"));
  assert.ok(keycaps.length > 0);
  for (const keycap of keycaps) {
    const labelledBy = keycap.getAttribute("aria-labelledby") ?? "";
    const ids = labelledBy.split(/\s+/).filter(Boolean);
    assert.equal(
      ids.length,
      2,
      "keycap aria-labelledby must reference action name and keycap",
    );
    const nameEl = container.querySelector(`#${ids[0]}`);
    const selfEl = container.querySelector(`#${ids[1]}`);
    assert.ok(nameEl && nameEl.textContent.trim().length > 0);
    assert.equal(selfEl, keycap);
  }

  // 1. Start recording announces politely.
  const openChatName = t("Open the chat");
  const openChatKeycap = container.querySelector(
    '[data-focus-key="shortcut-openChat-keycap"]',
  );
  assert.ok(openChatKeycap);
  openChatKeycap.fire("click");
  mock.timers.tick(60);
  assert.match(
    politeLiveRegionText(),
    new RegExp(`Gravando atalho para ${openChatName}`),
  );

  // 2. Saving a binding announces politely.
  window.dispatchEvent(
    keydownEvent("k", { code: "KeyK", ctrlKey: true, shiftKey: true }),
  );
  mock.timers.tick(60);
  assert.match(
    politeLiveRegionText(),
    new RegExp(`Atalho ${openChatName} salvo:`),
  );

  // 3. Clearing a binding (Backspace) announces politely.
  const afterSaveKeycap = container.querySelector(
    '[data-focus-key="shortcut-openChat-keycap"]',
  );
  afterSaveKeycap.fire("click");
  mock.timers.tick(60);
  window.dispatchEvent(keydownEvent("Backspace", { code: "Backspace" }));
  mock.timers.tick(60);
  assert.match(
    politeLiveRegionText(),
    new RegExp(`Atalho ${openChatName} removido\\.`),
  );

  // 4. Cancelling via Escape announces politely.
  const afterClearKeycap = container.querySelector(
    '[data-focus-key="shortcut-openChat-keycap"]',
  );
  afterClearKeycap.fire("click");
  mock.timers.tick(60);
  window.dispatchEvent(keydownEvent("Escape", { code: "Escape" }));
  mock.timers.tick(60);
  assert.match(
    politeLiveRegionText(),
    new RegExp(`Gravação do atalho ${openChatName} cancelada\\.`),
  );
});
