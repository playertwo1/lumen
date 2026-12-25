// Unit tests for Settings -> Agents UI (src/settings/agents.ts).

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { settle } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, internals, sent } from "./tauri.mjs";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT", languages: ["en-US"] },
});

installFakeDom();
document.documentElement = { dir: "ltr", lang: "en", dataset: {} };
document.getElementById = () => null;

const { setLanguage, t } = await import("../src/i18n/i18n.ts");
const { agentsSection } = await import("../src/settings/agents.ts");
const { configureSettingsForTest } = await import("../src/settings/context.ts");
const { planSection } = await import("../src/settings/page-agents.ts");
const { DIFF_REVIEW_TEXT, statusDot } = await import(
  "../src/settings/parts.ts"
);

const originalInvoke = internals.invoke;

let agentsList = [];
let agyApprovals = { enabled: false, hooksReady: true };
let agySetError = null;
let t3Accounts = [];

function defaultAgents() {
  return [
    {
      id: "codex",
      name: "Codex",
      path: "C:\\Users\\tester\\.codex\\config.toml",
      installed: false,
      approvals: true,
      hookReady: true,
      note: "Restart Codex to pick the hooks up.",
    },
    {
      id: "gemini",
      name: "Gemini CLI",
      path: "C:\\Users\\tester\\.gemini\\settings.json",
      installed: true,
      approvals: false,
      hookReady: false,
      note: "Restart Gemini CLI to pick the hooks up.",
    },
    {
      id: "antigravity",
      name: "Antigravity",
      path: "C:\\Users\\tester\\.gemini\\antigravity\\hooks.json",
      installed: true,
      approvals: false,
      hookReady: true,
      note: "Start a new Antigravity conversation to pick the hooks up.",
    },
  ];
}

function defaultT3Accounts() {
  return [
    {
      folder: "conta-a",
      name: "Work",
      path: "C:\\Users\\tester\\T3\\conta-a\\hooks.json",
      installed: false,
    },
    {
      folder: "conta-b",
      name: "Personal",
      path: "C:\\Users\\tester\\T3\\conta-b\\hooks.json",
      installed: true,
    },
  ];
}

beforeEach(() => {
  setLanguage("en");
  mock.timers.enable({ apis: ["setTimeout"] });
  calls.length = 0;
  agentsList = defaultAgents();
  agyApprovals = { enabled: false, hooksReady: false };
  agySetError = null;
  t3Accounts = defaultT3Accounts();

  internals.invoke = async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "agent_hooks_list") return agentsList;
    if (cmd === "agent_hooks_preview") {
      const target = agentsList.find((a) => a.id === args.agent);
      return {
        diff: args.install ? `+hook:${args.agent}` : `-hook:${args.agent}`,
        backup: target?.installed ? `${target.path}.bak` : "",
        fingerprint: `fp-${args.agent}-${args.install ? "in" : "rm"}`,
      };
    }
    if (cmd === "agent_hooks_apply") {
      const target = agentsList.find((a) => a.id === args.agent);
      if (target) target.installed = args.install;
      return target ? `${target.path}.bak` : "";
    }
    if (cmd === "agy_approvals_status") return agyApprovals;
    if (cmd === "agy_approvals_set_enabled") {
      if (agySetError) throw new Error(agySetError);
      agyApprovals = { ...agyApprovals, enabled: args.enabled };
      return agyApprovals;
    }
    if (cmd === "agy_t3_accounts") return t3Accounts;
    if (cmd === "agy_t3_preview") {
      const target = t3Accounts.find((a) => a.folder === args.folder);
      return {
        diff: args.install ? `+t3:${args.folder}` : `-t3:${args.folder}`,
        backup: target?.installed ? `${target.path}.bak` : "",
        fingerprint: `fp-t3-${args.folder}-${args.install ? "in" : "rm"}`,
      };
    }
    if (cmd === "agy_t3_apply") {
      const target = t3Accounts.find((a) => a.folder === args.folder);
      if (target) target.installed = args.install;
      return target ? `${target.path}.bak` : "";
    }
    if (cmd === "status_line_preview") {
      return {
        diff: args.install ? "+statusLine" : "-statusLine",
        backup: "C:\\Users\\tester\\.claude\\settings.json.bak",
        fingerprint: `fp-sl-${args.install ? "in" : "rm"}`,
      };
    }
    if (cmd === "save_settings") return null;
    return originalInvoke(cmd, args);
  };
});

afterEach(() => {
  internals.invoke = originalInvoke;
  mock.timers.runAll();
  mock.timers.reset();
  setLanguage("en");
});

test("agentsSection renders empty fallback, agent rows, and disabled relay state", () => {
  const empty = agentsSection(null);
  assert.match(empty.textContent, /Agents/);
  assert.match(empty.textContent, /Coucou could not list the agents\./);

  const section = agentsSection(agentsList.slice(0, 2));
  assert.match(section.textContent, /Codex/);
  assert.match(
    section.textContent,
    /Sessions, and Allow \/ Deny from the island/,
  );
  assert.match(section.textContent, /Gemini CLI/);
  assert.match(section.textContent, /Sessions — approvals stay in the agent/);

  const dots = section.find(".dot");
  assert.equal(dots.length, 2);
  assert.equal(dots[0].className, statusDot(false).className);
  assert.equal(dots[1].className, statusDot(true).className);

  const buttons = section.find("button");
  const codexInstall = buttons.find((b) => b.textContent === "Install…");
  const geminiReinstall = buttons.find((b) => b.textContent === "Reinstall…");
  const geminiUninstall = buttons.find((b) => b.textContent === "Uninstall…");
  assert.ok(codexInstall);
  assert.ok(geminiReinstall);
  assert.ok(geminiUninstall);
  assert.ok(!codexInstall.disabled);
  assert.equal(geminiReinstall.disabled, true);
  assert.equal(geminiReinstall.title, DIFF_REVIEW_TEXT.relayMissing);
});

test("agentsSection install and uninstall diff review updates agent state", async () => {
  const section = agentsSection([agentsList[0]]);
  const installBtn = section
    .find("button")
    .find((b) => b.textContent === "Install…");
  assert.ok(installBtn);

  await installBtn.fire("click");
  await settle();
  assert.deepEqual(sent("agent_hooks_preview"), [
    { agent: "codex", install: true },
  ]);
  assert.equal(sent("agent_hooks_apply").length, 0);

  const confirmBtn = section
    .find("button")
    .find((b) => b.textContent === "Back up and write");
  assert.ok(confirmBtn);
  await confirmBtn.fire("click");
  await settle();

  assert.deepEqual(sent("agent_hooks_apply"), [
    { agent: "codex", install: true, fingerprint: "fp-codex-in" },
  ]);
  assert.match(
    section.querySelector(".notice.ok")?.textContent ?? "",
    /Done\. Previous version saved as .* Restart Codex to pick the hooks up\./,
  );

  mock.timers.tick(2600);
  await settle();
  assert.ok(section.find("button").find((b) => b.textContent === "Reinstall…"));
  const uninstallBtn = section
    .find("button")
    .find((b) => b.textContent === "Uninstall…");
  assert.ok(uninstallBtn);

  await uninstallBtn.fire("click");
  await settle();
  const confirmRemove = section
    .find("button")
    .find((b) => b.textContent === "Back up and remove");
  assert.ok(confirmRemove);
  await confirmRemove.fire("click");
  await settle();

  // Removal has no note, so done text must not carry a trailing space.
  const doneNotice = section.querySelector(".notice.ok")?.textContent ?? "";
  assert.ok(doneNotice.endsWith("."));
  assert.ok(!doneNotice.endsWith(" "));
});

test("agentsSection refreshes Antigravity approvals on mount and handles toggles + errors", async () => {
  const section = agentsSection([agentsList[2]]);
  await settle();

  assert.equal(sent("agy_approvals_status").length, 1);
  assert.match(section.textContent, /Approve commands from the notch/);
  assert.match(
    section.textContent,
    /Antigravity asks for permission in its terminal, as usual\./,
  );

  const checkbox = section
    .find("input")
    .find((el) => el.getAttribute("type") === "checkbox");
  assert.ok(checkbox);
  assert.equal(checkbox.checked, false);

  const warnNotice = section.querySelector(".notice.warn");
  assert.ok(warnNotice);
  assert.equal(warnNotice.style.display, "none");

  // Enable approvals: hooksReady is false, so update warning becomes visible.
  checkbox.checked = true;
  await checkbox.fire("change");
  await settle();

  assert.deepEqual(sent("agy_approvals_set_enabled"), [{ enabled: true }]);
  assert.equal(warnNotice.style.display, "");
  assert.match(section.textContent, /Before Antigravity runs a shell command/);

  // Error on toggle rolls checkbox back and shows error text.
  agySetError = "cannot save approvals";
  checkbox.checked = false;
  await checkbox.fire("change");
  await settle();

  assert.equal(checkbox.checked, true);
  assert.match(
    section.textContent,
    /Não foi possível alterar as aprovações do agente\./,
  );
});

test("agentsSection mounts T3 account blocks and wires T3 diff-review install/remove", async () => {
  const section = agentsSection([agentsList[2]]);
  await settle();

  assert.equal(sent("agy_t3_accounts").length, 1);
  assert.match(section.textContent, /T3 accounts/);
  assert.match(section.textContent, /Work/);
  assert.match(section.textContent, /Personal/);
  assert.match(section.textContent, /Not installed/);
  assert.match(section.textContent, /Installed/);

  const t3InstallButtons = section
    .find("button")
    .filter((b) => b.textContent === "Install the account's hooks");
  assert.equal(t3InstallButtons.length, 1, "a conta já instalada reinstala");

  await t3InstallButtons[0].fire("click");
  await settle();
  assert.deepEqual(sent("agy_t3_preview"), [
    { folder: "conta-a", install: true },
  ]);

  const confirmBtn = section
    .find("button")
    .find((b) => b.textContent === "Back up and write");
  assert.ok(confirmBtn);
  await confirmBtn.fire("click");
  await settle();

  assert.deepEqual(sent("agy_t3_apply"), [
    { folder: "conta-a", install: true, fingerprint: "fp-t3-conta-a-in" },
  ]);
  assert.match(
    section.querySelector(".notice.ok")?.textContent ?? "",
    /Start a new Antigravity conversation to pick the hooks up\./,
  );

  mock.timers.tick(2600);
  await settle();
  assert.equal(sent("agy_t3_accounts").length, 2);
  const removeButtons = section
    .find("button")
    .filter((b) => b.textContent === "Remove");
  assert.equal(removeButtons.length, 2);
});

test("agentsSection disables T3 account install/reinstall when hookReady is false but keeps remove enabled", async () => {
  agentsList[2].hookReady = false;
  const section = agentsSection([agentsList[2]]);
  await settle();

  const buttons = section.find("button");
  const t3Install = buttons.find(
    (b) => b.textContent === "Install the account's hooks",
  );
  const reinstallButtons = buttons.filter(
    (b) => b.textContent === "Reinstall…",
  );
  const t3Remove = buttons.find((b) => b.textContent === "Remove");

  assert.ok(t3Install);
  assert.equal(t3Install.disabled, true);
  assert.equal(t3Install.title, DIFF_REVIEW_TEXT.relayMissing);

  // Both Antigravity itself and the installed T3 account have Reinstall… disabled.
  assert.equal(reinstallButtons.length, 2);
  for (const btn of reinstallButtons) {
    assert.equal(btn.disabled, true);
    assert.equal(btn.title, DIFF_REVIEW_TEXT.relayMissing);
  }

  assert.ok(t3Remove);
  assert.ok(!t3Remove.disabled);
  await t3Remove.fire("click");
  await settle();
  assert.deepEqual(sent("agy_t3_preview"), [
    { folder: "conta-b", install: false },
  ]);
});

test("planSection disables install controls when hookReady is false and relay is not installed", async () => {
  configureSettingsForTest({
    initial: {
      planRelayInstalled: false,
      showPlanInNotch: false,
      showPlanInCompactIsland: false,
    },
  });

  const section = planSection({
    installed: false,
    planRelayInstalled: false,
    settingsPath: "C:\\Users\\tester\\.claude\\settings.json",
    hookPath: "C:\\Users\\tester\\bin\\coucou-hook.exe",
    hookReady: false,
    relayError: null,
  });

  const expectedTitle = t("The relay isn't installed yet.");
  const swNotch = section.querySelector('[data-focus-key="plan-show-notch"]');
  const swCompact = section.querySelector(
    '[data-focus-key="plan-show-compact"]',
  );
  const installBtn = section.querySelector(
    '[data-focus-key="plan-relay-toggle"]',
  );
  const swCodex = section.querySelector('[data-focus-key="plan-show-codex"]');
  const swAgy = section.querySelector('[data-focus-key="plan-show-agy"]');

  assert.ok(swNotch);
  assert.ok(swCompact);
  assert.ok(installBtn);
  assert.ok(swCodex);
  assert.ok(swAgy);

  assert.equal(swNotch.disabled, true);
  assert.equal(swNotch.title, expectedTitle);
  assert.equal(swCompact.disabled, true);
  assert.equal(swCompact.title, expectedTitle);
  assert.equal(installBtn.textContent, "Install relay…");
  assert.equal(installBtn.disabled, true);
  assert.equal(installBtn.title, expectedTitle);
  assert.ok(!swCodex.disabled);
  assert.ok(!swAgy.disabled);

  await swNotch.fire("click");
  await swCompact.fire("click");
  await installBtn.fire("click");
  await settle();
  assert.equal(sent("status_line_preview").length, 0);
});

test("planSection keeps switches and uninstall enabled when hookReady is false but relay is installed", async () => {
  const { getSettings } = configureSettingsForTest({
    initial: {
      planRelayInstalled: true,
      showPlanInNotch: true,
      showPlanInCompactIsland: true,
    },
  });

  const section = planSection({
    installed: true,
    planRelayInstalled: true,
    settingsPath: "C:\\Users\\tester\\.claude\\settings.json",
    hookPath: "C:\\Users\\tester\\bin\\coucou-hook.exe",
    hookReady: false,
    relayError: null,
  });

  const swNotch = section.querySelector('[data-focus-key="plan-show-notch"]');
  const swCompact = section.querySelector(
    '[data-focus-key="plan-show-compact"]',
  );
  const uninstallBtn = section.querySelector(
    '[data-focus-key="plan-relay-toggle"]',
  );

  assert.ok(swNotch);
  assert.ok(swCompact);
  assert.ok(uninstallBtn);

  assert.ok(!swNotch.disabled);
  assert.equal(swNotch.title, "");
  assert.ok(!swCompact.disabled);
  assert.equal(swCompact.title, "");
  assert.equal(uninstallBtn.textContent, "Uninstall relay…");
  assert.ok(!uninstallBtn.disabled);

  await swNotch.fire("click");
  await swCompact.fire("click");
  await settle();
  assert.equal(getSettings().showPlanInNotch, false);
  assert.equal(getSettings().showPlanInCompactIsland, false);

  await uninstallBtn.fire("click");
  await settle();
  assert.deepEqual(sent("status_line_preview"), [{ install: false }]);
});

test("agentsSection translates UI strings in pt-BR", () => {
  setLanguage("pt-BR");
  const section = agentsSection([agentsList[0]]);
  assert.match(section.textContent, /Agentes/);
  assert.ok(section.find("button").find((b) => b.textContent === "Instalar…"));
});
