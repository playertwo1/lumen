// Settings and credential save errors: accessible alert banners, statusDot ARIA
// labels, input preservation, save() rollback/concurrency, and avisos-windows.ts.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";
import { flush } from "./helpers.mjs";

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
const wait = (ms = 65) => new Promise((resolve) => setTimeout(resolve, ms));

function setupDom() {
  installFakeDom();
  globalThis.document.getElementById = () => null;
  globalThis.document.addEventListener = () => {};
  globalThis.document.removeEventListener = () => {};
  globalThis.addEventListener ??= () => {};
  globalThis.removeEventListener ??= () => {};
  return globalThis.document;
}

let doc = setupDom();
beforeEach(() => {
  resetCalls();
  internals.invoke = plainInvoke;
  doc = setupDom();
});

const { setLanguage, t } = await import("../src/i18n/i18n.ts");
const { AvisosBridge } = await import("../src/core/avisos.ts");
const { ensureLiveRegions } = await import("../src/core/live-region.ts");
const { setStatusDot, statusDot } = await import("../src/settings/parts.ts");
const { settingsState } = await import("../src/settings/context.ts");
const { configureSettingsForTest, save, toggle } = await import(
  "../src/settings/main.ts"
);
const { memoryAndPreferencesSection } = await import(
  "../src/settings/page-general.ts"
);
const { chatProvidersSection } = await import("../src/settings/page-chat.ts");
const {
  googleSection,
  integrationsSection,
  ponteOrbitSection,
  secretFieldRow,
} = await import("../src/settings/page-integrations.ts");
const { avisosWindowsSection } = await import(
  "../src/settings/avisos-windows.ts"
);

test("statusDot and setStatusDot expose role=img, localized aria-label, and error red (never amber)", () => {
  setLanguage("en");

  const okDot = statusDot(true);
  assert.equal(okDot.getAttribute("role"), "img");
  assert.equal(okDot.getAttribute("aria-label"), "Stored");
  assert.equal(okDot.classList.contains("status-dot"), true);
  assert.equal(okDot.dataset.status, "ok");

  const missingDot = statusDot(false);
  assert.equal(missingDot.getAttribute("role"), "img");
  assert.equal(missingDot.getAttribute("aria-label"), "Not stored");
  assert.equal(missingDot.dataset.status, "missing");

  setStatusDot(missingDot, "error");
  assert.equal(missingDot.getAttribute("role"), "img");
  assert.equal(missingDot.getAttribute("aria-label"), "Save failed");
  assert.equal(missingDot.dataset.status, "error");
});

test("chatProvidersSection surfaces secretSet and secretClear errors with alertBanner and preserves input for retry", async () => {
  setLanguage("en");
  const regions = ensureLiveRegions(doc);
  assert.ok(regions);

  const present = {
    "google-api-key": true,
    "openai-api-key": false,
    "openrouter-api-key": false,
  };
  const changed = [];
  const section = chatProvidersSection(present, (key, on) =>
    changed.push([key, on]),
  );

  // OpenAI is the second provider row (index 1).
  const rows = section.find(".row");
  const openaiRow = rows[1];
  const openaiInput = openaiRow.find("input")[0];
  const openaiSaveBtn = openaiRow.find("button")[0];
  const openaiDot = openaiRow
    .find("i")
    .find((el) => el.getAttribute("role") === "img");
  assert.ok(openaiInput && openaiSaveBtn && openaiDot);

  // 1. Failed secretSet
  internals.invoke = async (cmd, args) => {
    if (cmd === "secret_set")
      throw new Error("Windows Credential Manager is unavailable");
    return plainInvoke(cmd, args);
  };

  openaiInput.value = "sk-proj-test-key";
  openaiSaveBtn.fire("click");
  await flush();
  await wait();

  const alertEl = section.querySelector('[role="alert"]');
  assert.ok(alertEl, "renders role=alert banner on secretSet failure");
  assert.ok(alertEl.classList.contains("notice"));
  assert.ok(alertEl.classList.contains("err"));
  assert.match(
    alertEl.querySelector(".user-error-title")?.textContent ?? "",
    /Não foi possível salvar a chave do provedor\./,
  );
  assert.match(
    alertEl.querySelector(".user-error-hint")?.textContent ?? "",
    /Cofre de Credenciais do Windows/,
  );
  assert.match(
    alertEl.querySelector(".user-error-code")?.textContent ?? "",
    /Windows Credential Manager is unavailable/,
  );
  assert.equal(
    openaiInput.value,
    "sk-proj-test-key",
    "preserves user input value on failure so they can retry",
  );
  assert.equal(present["openai-api-key"], false);
  assert.equal(changed.length, 0);
  assert.notEqual(
    openaiDot.style.background,
    "#f5a524",
    "never turns dot amber on error",
  );
  assert.equal(openaiDot.getAttribute("aria-label"), "Save failed");
  assert.match(
    regions.assertive.textContent,
    /Cofre de Credenciais do Windows/,
  );
  assert.doesNotMatch(
    regions.assertive.textContent,
    /Windows Credential Manager is unavailable/,
  );

  // 2. Retry succeeds: clears prior alert and renders statusBanner
  internals.invoke = plainInvoke;
  openaiSaveBtn.fire("click");
  await flush();
  await wait();

  assert.equal(
    section.querySelectorAll('[role="alert"]').length,
    0,
    "clears stale error banner before successful retry",
  );
  const statusEl = section.querySelector('[role="status"]');
  assert.ok(statusEl, "renders role=status banner on save success");
  assert.ok(statusEl.classList.contains("ok"));
  assert.equal(openaiInput.value, "");
  assert.equal(present["openai-api-key"], true);
  assert.deepEqual(changed, [["openai-api-key", true]]);
  assert.equal(openaiDot.getAttribute("aria-label"), "Stored");

  // 3. Failed secretClear on Google AI (row 0)
  const googleRow = rows[0];
  const googleRemoveBtn = googleRow
    .find("button")
    .find((b) => b.classList.contains("danger"));
  const googleDot = googleRow
    .find("i")
    .find((el) => el.getAttribute("role") === "img");
  assert.ok(googleRemoveBtn && googleDot);

  internals.invoke = async (cmd, args) => {
    if (cmd === "secret_clear") throw new Error("Credential locked");
    return plainInvoke(cmd, args);
  };

  googleRemoveBtn.fire("click");
  const confirmRemove1 = section
    .querySelector(".hub-confirm-banner")
    ?.find("button")
    .find((b) => b.classList.contains("danger"));
  assert.ok(confirmRemove1, "opens inline confirmation before secretClear");
  confirmRemove1.fire("click");
  await flush();
  await wait();

  const removeAlert = section.querySelector('[role="alert"]');
  assert.ok(removeAlert, "renders role=alert banner on secretClear failure");
  assert.match(
    removeAlert.querySelector(".user-error-hint")?.textContent ?? "",
    /Cofre de Credenciais do Windows/,
  );
  assert.match(
    removeAlert.querySelector(".user-error-code")?.textContent ?? "",
    /Credential locked/,
  );
  assert.equal(present["google-api-key"], true);
  assert.notEqual(googleDot.style.background, "#f5a524");
  assert.equal(googleDot.getAttribute("aria-label"), "Save failed");

  // 4. Retry secretClear succeeds
  internals.invoke = plainInvoke;
  googleRemoveBtn.fire("click");
  const confirmRemove2 = section
    .querySelector(".hub-confirm-banner")
    ?.find("button")
    .find((b) => b.classList.contains("danger"));
  assert.ok(confirmRemove2, "opens inline confirmation on retry");
  confirmRemove2.fire("click");
  await flush();
  await wait();

  assert.equal(present["google-api-key"], false);
  assert.equal(googleDot.getAttribute("aria-label"), "Not stored");
});

test("integrationsSection surfaces secretSet errors with alertBanner and clears stale alerts on success", async () => {
  setLanguage("en");
  const present = {};
  const section = integrationsSection(present);

  const firstInput = section.find("input")[0];
  assert.ok(firstInput);
  const fieldRow = firstInput.parentElement;
  const saveBtn = fieldRow.find("button")[0];
  const dotEl = fieldRow
    .find("i")
    .find((el) => el.getAttribute("role") === "img");
  assert.ok(saveBtn && dotEl);

  internals.invoke = async (cmd, args) => {
    if (cmd === "secret_set") throw new Error("Keyring busy");
    return plainInvoke(cmd, args);
  };

  firstInput.value = "tok_12345";
  saveBtn.fire("click");
  await flush();

  const alertEl = section.querySelector('[role="alert"]');
  assert.ok(alertEl, "renders role=alert banner on integration save failure");
  assert.match(alertEl.textContent, /Keyring busy/);
  assert.equal(firstInput.value, "tok_12345", "keeps input value for retry");
  assert.notEqual(dotEl.style.background, "#f5a524");
  assert.equal(dotEl.getAttribute("aria-label"), "Save failed");

  // Retry succeeds
  internals.invoke = plainInvoke;
  saveBtn.fire("click");
  await flush();

  assert.equal(section.querySelectorAll('[role="alert"]').length, 0);
  const statusEl = section.querySelector('[role="status"]');
  assert.ok(statusEl?.classList.contains("ok"));
  assert.equal(firstInput.value, "");
  assert.equal(dotEl.getAttribute("aria-label"), "Stored");
});

test("ponteOrbitSection surfaces secretSet errors with alertBanner and keeps input value", async () => {
  setLanguage("pt-BR");
  const present = {};
  const section = ponteOrbitSection(present);

  const firstInput = section.find("input")[0];
  assert.ok(firstInput);
  const fieldRow = firstInput.parentElement;
  const saveBtn = fieldRow.find("button")[0];
  const dotEl = fieldRow
    .find("i")
    .find((el) => el.getAttribute("role") === "img");
  assert.ok(saveBtn && dotEl);

  internals.invoke = async (cmd, args) => {
    if (cmd === "secret_set") throw new Error("Cofre bloqueado");
    return plainInvoke(cmd, args);
  };

  firstInput.value = "https://relay.example/v1/orbit/sala";
  saveBtn.fire("click");
  await flush();

  const alertEl = section.querySelector('[role="alert"]');
  assert.ok(alertEl, "renders role=alert banner on Ponte Orbit save failure");
  assert.match(alertEl.textContent, /Cofre bloqueado/);
  assert.equal(
    firstInput.value,
    "https://relay.example/v1/orbit/sala",
    "preserves input value on failure",
  );
  assert.notEqual(dotEl.style.background, "#f5a524");
  assert.equal(dotEl.getAttribute("role"), "img");
  assert.equal(dotEl.getAttribute("aria-label"), "Falha ao salvar");

  // Retry succeeds
  internals.invoke = plainInvoke;
  saveBtn.fire("click");
  await flush();

  assert.equal(section.querySelectorAll('[role="alert"]').length, 0);
  const statusEl = section.querySelector('[role="status"]');
  assert.ok(statusEl?.classList.contains("ok"));
  assert.equal(firstInput.value, "");
  assert.equal(present["orbit-ponte-relay-url"], true);
});

test("save() rolls back settings, redraws page, and renders dismissible alertBanner at top of #settings-root", async () => {
  setLanguage("en");
  const container = doc.createElement("div");
  container.id = "settings-root";
  doc.body.append(container);

  const { getSettings } = configureSettingsForTest({
    initial: { soundEnabled: true, showClock: false },
    container,
    page: "general",
  });

  internals.invoke = async (cmd, args) => {
    if (cmd === "save_settings") throw new Error("Disk full");
    return plainInvoke(cmd, args);
  };

  getSettings().soundEnabled = false;
  await save();

  assert.equal(
    getSettings().soundEnabled,
    true,
    "restores last saved settings snapshot on failure",
  );
  const banner = container.firstChild;
  assert.ok(banner, "prepends alert banner at top of #settings-root");
  assert.equal(banner.getAttribute("role"), "alert");
  assert.ok(banner.classList.contains("notice"));
  assert.ok(banner.classList.contains("err"));
  assert.match(
    banner.textContent,
    /Não foi possível salvar as configurações\./,
  );
  assert.match(banner.textContent, /espaço suficiente em disco/i);

  // Dismiss button clears the banner.
  const dismissBtn = banner.find("button")[0];
  assert.ok(dismissBtn);
  dismissBtn.fire("click");
  assert.equal(container.querySelector(".notice.err"), null);
  assert.equal(
    container.querySelectorAll('[role="alert"]').filter((el) => !el.hidden)
      .length,
    0,
  );
});

test("concurrent save() calls do not let a delayed failure overwrite a newer successful save", async () => {
  setLanguage("en");
  const container = doc.createElement("div");
  container.id = "settings-root";
  doc.body.append(container);

  const { getSettings } = configureSettingsForTest({
    initial: { soundEnabled: true, showClock: false },
    container,
    page: "general",
  });

  let callCount = 0;
  let rejectFirst;
  internals.invoke = async (cmd, args) => {
    if (cmd === "save_settings") {
      callCount++;
      if (callCount === 1) {
        return new Promise((_, reject) => {
          rejectFirst = () => reject(new Error("Transient failure"));
        });
      }
      return null;
    }
    return plainInvoke(cmd, args);
  };

  // Start save #1 (will fail), then queue save #2 (will succeed).
  getSettings().soundEnabled = false;
  const p1 = save();
  getSettings().showClock = true;
  const p2 = save();

  await flush();
  rejectFirst();
  await Promise.all([p1, p2]);

  assert.equal(
    getSettings().soundEnabled,
    false,
    "newer successful save is preserved",
  );
  assert.equal(getSettings().showClock, true);
  assert.equal(
    container.querySelector('[role="alert"]'),
    null,
    "stale failure does not render an error banner after newer save succeeded",
  );
});

test("avisosWindowsSection rolls back switches, skips host.setPill, and renders alertBanner on failure", async () => {
  const pillCalls = [];
  const section = avisosWindowsSection({
    toggle,
    pillActive: () => false,
    setPill: (on) => pillCalls.push(on),
  });
  doc.body.append(section);
  await flush();

  emit("avisos-windows-settings", {
    access: "allowed",
    enabled: false,
    skipCovered: true,
    apps: [],
  });

  const switches = section.find(".switch");
  assert.equal(switches.length, 2);
  const [enableSwitch, skipSwitch] = switches;
  assert.equal(enableSwitch.getAttribute("aria-checked"), "false");
  assert.equal(skipSwitch.getAttribute("aria-checked"), "true");

  // 1. Fail Bridge.avisosWindowsSetOptions
  internals.invoke = async (cmd, args) => {
    if (cmd === "avisos_windows_set_options")
      throw new Error("Permission denied");
    return plainInvoke(cmd, args);
  };

  enableSwitch.fire("click");
  await flush();

  assert.deepEqual(
    pillCalls,
    [],
    "must not call host.setPill when avisosWindowsSetOptions fails",
  );
  assert.equal(
    enableSwitch.getAttribute("aria-checked"),
    "false",
    "restores enableSwitch to persisted value",
  );
  assert.equal(
    skipSwitch.getAttribute("aria-checked"),
    "true",
    "preserves skipSwitch persisted value",
  );
  const alertEl = section.querySelector('[role="alert"]');
  assert.ok(alertEl, "renders role=alert banner on failure");
  assert.ok(alertEl.classList.contains("notice"));
  assert.ok(alertEl.classList.contains("err"));
  assert.match(alertEl.textContent, /Permission denied/);

  // 2. Subsequent success clears alert and calls host.setPill(true)
  internals.invoke = plainInvoke;
  enableSwitch.fire("click");
  await flush();

  assert.deepEqual(pillCalls, [true]);
  assert.equal(enableSwitch.getAttribute("aria-checked"), "true");
  assert.equal(section.querySelectorAll('[role="alert"]').length, 0);
});

test("memoryAndPreferencesSection surfaces AvisosBridge.view() !res.ok and rejection errors with heading and Try again recovery", async () => {
  setLanguage("en");
  const regions = ensureLiveRegions(doc);
  assert.ok(regions);

  const container = doc.createElement("div");
  doc.body.append(container);
  configureSettingsForTest({ container, page: "general" });

  let viewAttempt = 0;
  const sampleRules = [{ id: "rule-1", kind: "muteChat", name: "Newsletter" }];
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_memoria") {
      return { bloqueada: false, itens: [] };
    }
    if (cmd === "proativo_view") {
      viewAttempt++;
      if (viewAttempt === 1) throw "Permission denied";
      return { rules: sampleRules, chats: [], items: [] };
    }
    return plainInvoke(cmd, args);
  };

  // 1. Initial load returns !res.ok (ask() catches string rejection from invoke)
  const section = memoryAndPreferencesSection();
  container.append(section);
  await flush();
  await wait();

  const rulesContainer = section.querySelectorAll(".av-list").at(-1);
  assert.ok(rulesContainer, "renders rulesContainer");
  assert.equal(
    rulesContainer.querySelector(".av-title")?.textContent,
    t("Learned rules"),
    "keeps Learned rules heading visible when initial load fails",
  );
  const notice = rulesContainer.querySelector(".ac-error");
  assert.ok(notice, "renders sectionNoticeSlot inside rulesContainer");
  assert.ok(notice.classList.contains("hub-note"));
  assert.equal(notice.hidden, false, "shows error notice on !res.ok");
  assert.match(
    notice.textContent,
    /Não foi possível carregar as regras aprendidas\./,
  );
  assert.match(notice.textContent, /permissões/i);
  assert.match(
    regions.assertive.textContent,
    /Não foi possível carregar as regras aprendidas\./,
    "announces load error in assertive live region",
  );

  const retryBtn = rulesContainer
    .find("button")
    .find((b) => b.textContent === t("Try again"));
  assert.ok(retryBtn, "renders Try again recovery button");

  // 2. Retry succeeds: clears notice and renders learned rules
  retryBtn.fire("click");
  await flush();
  await wait();

  assert.equal(
    rulesContainer.querySelectorAll(".av-rule").length,
    1,
    "renders learned rules after successful retry",
  );
  const noticeAfterRetry = rulesContainer.querySelector(".ac-error");
  assert.ok(noticeAfterRetry);
  assert.equal(
    noticeAfterRetry.hidden,
    true,
    "hides stale error notice after successful retry",
  );
  assert.equal(
    rulesContainer.find("button").find((b) => b.textContent === t("Try again")),
    undefined,
    "removes Try again button after successful retry",
  );

  // 3. Initial load rejects (uncaught promise rejection from AvisosBridge.view)
  const origView = AvisosBridge.view;
  let rejectAttempt = 0;
  AvisosBridge.view = () => {
    rejectAttempt++;
    if (rejectAttempt === 1) return Promise.reject(new Error("Disk full"));
    return Promise.resolve({
      ok: true,
      value: { rules: sampleRules, chats: [], items: [] },
    });
  };
  try {
    const section2 = memoryAndPreferencesSection();
    container.append(section2);
    await flush();
    await wait();

    const rulesContainer2 = section2.querySelectorAll(".av-list").at(-1);
    assert.ok(rulesContainer2);
    assert.equal(
      rulesContainer2.querySelector(".av-title")?.textContent,
      t("Learned rules"),
      "keeps Learned rules heading visible when AvisosBridge.view rejects",
    );
    const notice2 = rulesContainer2.querySelector(".ac-error");
    assert.ok(notice2);
    assert.equal(notice2.hidden, false);
    assert.match(
      notice2.textContent,
      /Não foi possível carregar as regras aprendidas\./,
    );
    assert.match(notice2.textContent, /espaço suficiente em disco/i);

    const retryBtn2 = rulesContainer2
      .find("button")
      .find((b) => b.textContent === t("Try again"));
    assert.ok(retryBtn2);
    retryBtn2.fire("click");
    await flush();
    await wait();

    assert.equal(rulesContainer2.querySelectorAll(".av-rule").length, 1);
    assert.equal(rulesContainer2.querySelector(".ac-error")?.hidden, true);
  } finally {
    AvisosBridge.view = origView;
  }
});

test("memoryAndPreferencesSection surfaces AvisosBridge.deleteRule() !res.ok and rejection errors inline and re-enables deleteBtn", async () => {
  setLanguage("en");
  const regions = ensureLiveRegions(doc);
  assert.ok(regions);

  const container = doc.createElement("div");
  doc.body.append(container);
  configureSettingsForTest({ container, page: "general" });

  let rules = [{ id: "rule-1", kind: "muteChat", name: "Newsletter" }];
  let deleteMode = "fail-result";

  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_memoria") {
      return { bloqueada: false, itens: [] };
    }
    if (cmd === "proativo_view") {
      return { rules, chats: [], items: [] };
    }
    if (cmd === "proativo_apagar_regra") {
      if (deleteMode === "fail-result") throw "Permission denied";
      rules = rules.filter((r) => r.id !== args.id);
      return [];
    }
    return plainInvoke(cmd, args);
  };

  const section = memoryAndPreferencesSection();
  container.append(section);
  await flush();

  const rulesContainer = section.querySelectorAll(".av-list").at(-1);
  assert.ok(rulesContainer);

  const triggerDeleteConfirm = () => {
    const deleteBtn = rulesContainer.querySelector(
      '[data-focus-key="learned-rule-delete-rule-1"]',
    );
    assert.ok(deleteBtn);
    deleteBtn.fire("click");
    const confirmBtn = rulesContainer
      .find("button")
      .find((b) => b.textContent === t("Confirm deletion"));
    assert.ok(confirmBtn);
    confirmBtn.fire("click");
    return deleteBtn;
  };

  // 1. deleteRule returns !res.ok
  const deleteBtn1 = triggerDeleteConfirm();
  await flush();
  await wait();

  assert.equal(
    deleteBtn1.getAttribute("aria-disabled"),
    null,
    "re-enables deleteBtn when deleteRule returns !res.ok",
  );
  assert.equal(
    rulesContainer.querySelectorAll(".av-rule").length,
    1,
    "keeps rule in list when delete fails",
  );
  const notice = rulesContainer.querySelector(".ac-error");
  assert.ok(notice);
  assert.ok(notice.classList.contains("hub-note"));
  assert.equal(notice.hidden, false);
  assert.match(
    notice.textContent,
    /Não foi possível apagar a regra aprendida\./,
  );
  assert.match(notice.textContent, /permissões/i);
  assert.match(
    regions.assertive.textContent,
    /Não foi possível apagar a regra aprendida\./,
    "announces delete error in assertive live region",
  );

  // 2. deleteRule rejects
  const origDeleteRule = AvisosBridge.deleteRule;
  AvisosBridge.deleteRule = () => Promise.reject(new Error("Disk full"));
  try {
    const deleteBtn2 = triggerDeleteConfirm();
    await flush();
    await wait();

    assert.equal(
      deleteBtn2.getAttribute("aria-disabled"),
      null,
      "re-enables deleteBtn when deleteRule rejects",
    );
    assert.equal(notice.hidden, false);
    assert.match(
      notice.textContent,
      /Não foi possível apagar a regra aprendida\./,
    );
    assert.match(notice.textContent, /espaço suficiente em disco/i);
  } finally {
    AvisosBridge.deleteRule = origDeleteRule;
  }

  // 3. Subsequent successful delete clears error notice and removes rule
  deleteMode = "ok";
  triggerDeleteConfirm();
  await flush();
  await flush();

  assert.equal(rulesContainer.querySelectorAll(".av-rule").length, 0);
  assert.equal(
    rulesContainer.querySelector(".ac-error")?.hidden,
    true,
    "clears stale delete error notice after successful deletion",
  );
});

test("memoryAndPreferencesSection ignores late AvisosBridge.view() errors after cleanup", async () => {
  setLanguage("en");
  const container = doc.createElement("div");
  doc.body.append(container);
  configureSettingsForTest({ container, page: "general" });

  let rejectView;
  const origView = AvisosBridge.view;
  AvisosBridge.view = () =>
    new Promise((_, reject) => {
      rejectView = reject;
    });
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_memoria") return { bloqueada: false, itens: [] };
    return plainInvoke(cmd, args);
  };

  try {
    const section = memoryAndPreferencesSection();
    container.append(section);
    const rulesContainer = section.querySelectorAll(".av-list").at(-1);
    assert.ok(rulesContainer);

    // Navigate away before view settles
    for (const cleanup of settingsState.pageCleanups.splice(0)) cleanup();

    rejectView(new Error("Late failure"));
    await flush();
    await wait();

    assert.equal(
      rulesContainer.children.length,
      0,
      "does not mutate detached rulesContainer after cleanup",
    );
  } finally {
    AvisosBridge.view = origView;
  }
});

test("googleSection guarda a credencial num bloco fechado quando a conta já está conectada", () => {
  const status = {
    configured: true,
    connected: true,
    hasClientSecret: true,
    clientIdPreview: "0000…test",
    email: "teste@example.com",
    displayName: null,
    weeklyBackupEnabled: false,
    driveFolder: "Segunda Mente/Lumen-PC",
    lastBackupAt: null,
    lastRestoreAt: null,
    lastBackupError: null,
  };
  const box = googleSection(status, null).find("DETAILS")[0];
  assert.ok(box.querySelector('[data-focus-key="google-client-id"]'));
  assert.equal(Boolean(box.open), false);
  assert.equal(
    googleSection({ ...status, connected: false }, null).find("DETAILS").length,
    0,
  );
});

test("googleSection empty Client ID validation preserves secretInput, links aria-invalid/aria-describedby, announces alert, and moves focus", async () => {
  setLanguage("pt-BR");
  const regions = ensureLiveRegions(doc);
  assert.ok(regions);

  const section = googleSection(
    {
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
    },
    null,
  );
  doc.body.append(section);

  const clientInput = section.querySelector(
    '[data-focus-key="google-client-id"]',
  );
  const secretInput = section.querySelector(
    '[data-focus-key="google-client-secret"]',
  );
  const saveCfgBtn = section.querySelector(
    '[data-focus-key="google-save-cfg"]',
  );
  assert.ok(clientInput && secretInput && saveCfgBtn);

  secretInput.value = "unsaved-secret-value";
  saveCfgBtn.focus();
  saveCfgBtn.fire("click");
  await wait();

  assert.equal(
    secretInput.value,
    "unsaved-secret-value",
    "preserves unsaved Client Secret when Client ID is empty",
  );
  assert.equal(clientInput.getAttribute("aria-invalid"), "true");
  const errId = clientInput.getAttribute("aria-describedby");
  assert.ok(errId, "links clientInput to error slot via aria-describedby");
  const errEl = section.querySelector(`#${errId}`);
  assert.ok(errEl, "renders linked error element");
  assert.equal(errEl.hidden, false);
  assert.equal(errEl.getAttribute("role"), "alert");
  assert.match(
    errEl.textContent,
    /Informe o Client ID ou cole o JSON OAuth do Google Cloud/,
  );
  assert.match(
    regions.assertive.textContent,
    /Informe o Client ID ou cole o JSON OAuth do Google Cloud/,
  );
  assert.equal(
    doc.activeElement,
    clientInput,
    "moves keyboard focus to invalid clientInput",
  );

  // Typing in clientInput clears error state automatically.
  clientInput.value = "12345.apps.googleusercontent.com";
  clientInput.fire("input");
  assert.equal(clientInput.getAttribute("aria-invalid"), null);
  assert.equal(clientInput.getAttribute("aria-describedby"), null);
  assert.equal(errEl.hidden, true);
});

test("secretFieldRow uses aria-busy instead of disabled, ignores duplicate clicks, and preserves keyboard focus", async () => {
  setLanguage("en");
  let resolveSecret;
  let secretSetCalls = 0;
  internals.invoke = async (cmd, args) => {
    if (cmd === "secret_set") {
      secretSetCalls += 1;
      return new Promise((resolve) => {
        resolveSecret = () => resolve(null);
      });
    }
    return plainInvoke(cmd, args);
  };

  const present = {};
  const row = secretFieldRow(
    {
      key: "github-token",
      label: "Token",
      placeholder: "ghp_…",
      secret: true,
    },
    present,
    "Save",
    "GitHub",
  );
  doc.body.append(row);

  const input = row.find("input")[0];
  const saveBtn = row.find("button")[0];
  assert.ok(input && saveBtn);
  assert.equal(saveBtn.getAttribute("aria-label"), "Save GitHub — Token");

  input.value = "ghp_test_token";
  saveBtn.focus();
  saveBtn.fire("click");

  assert.equal(saveBtn.getAttribute("aria-busy"), "true");
  assert.notEqual(saveBtn.disabled, true);
  assert.equal(doc.activeElement, saveBtn);

  // Duplicate click while in flight is ignored.
  saveBtn.fire("click");
  assert.equal(secretSetCalls, 1);

  resolveSecret();
  await flush();

  assert.equal(saveBtn.getAttribute("aria-busy"), null);
  assert.equal(doc.activeElement, saveBtn);
  assert.equal(present["github-token"], true);
});
