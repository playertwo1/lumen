import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { calls } from "./tauri.mjs";

installFakeDom();
globalThis.addEventListener ??= () => {};
globalThis.removeEventListener ??= () => {};

const { ensureLiveRegions } = await import("../src/core/live-region.ts");
const { State } = await import("../src/core/state.ts");
const { t } = await import("../src/i18n/i18n.ts");
const { buildViews } = await import("../src/views/views.ts");

const wait = (ms = 65) => new Promise((resolve) => setTimeout(resolve, ms));

function makeActions() {
  const events = [];
  const actions = {
    openTerminal: () => events.push("openTerminal"),
    collapse: () => events.push("collapse"),
    openUrl: (url) => events.push(`openUrl:${url}`),
    setView: (view) => events.push(`setView:${view}`),
  };
  return { actions, events };
}

beforeEach(() => {
  calls.length = 0;
  installFakeDom();
  globalThis.addEventListener ??= () => {};
  globalThis.removeEventListener ??= () => {};
  State.tasks = [];
  State.focusId = null;
});

test("error view wires Open terminal and Dismiss for CLI agent tasks", () => {
  const { actions, events } = makeActions();
  const views = buildViews(actions, () => {});
  const errorView = views.get("error");

  State.tasks = [
    {
      id: "session-1",
      name: "Claude Code",
      color: "#D97757",
      source: "claude",
      status: "error",
      steps: ["Command exited with status 1"],
      finalLine: "",
    },
  ];
  State.focusId = "session-1";
  errorView.sync();

  const buttons = errorView.el.find("BUTTON");
  assert.equal(buttons.length, 2);

  const [primary, secondary] = buttons;
  assert.equal(primary.style.display, "");
  assert.equal(primary.textContent, t("Open terminal"));
  assert.equal(secondary.textContent, t("Dismiss"));

  primary.fire("click");
  secondary.fire("click");
  assert.deepEqual(events, ["openTerminal", "collapse"]);
});

test("error view switches primary label to Open Claude for agent_claude-desktop", () => {
  const { actions, events } = makeActions();
  const views = buildViews(actions, () => {});
  const errorView = views.get("error");

  State.tasks = [
    {
      id: "agent_claude-desktop",
      name: "Claude",
      color: "#D97757",
      source: "agent",
      status: "error",
      steps: ["Tool call failed"],
      finalLine: "",
    },
  ];
  State.focusId = "agent_claude-desktop";
  errorView.sync();

  const [primary, secondary] = errorView.el.find("BUTTON");
  assert.equal(primary.style.display, "");
  assert.equal(primary.textContent, t("Open Claude"));
  assert.equal(secondary.textContent, t("Dismiss"));

  primary.fire("click");
  assert.deepEqual(events, ["openTerminal"]);
});

test("error view shows Integration label and generic title for service pills and hides primary button", async () => {
  const regions = ensureLiveRegions(globalThis.document);
  const { actions, events } = makeActions();
  const views = buildViews(actions, () => {});
  const errorView = views.get("error");

  // Active service pill (source: "n8n")
  State.tasks = [
    {
      id: "integration_github",
      name: "GitHub",
      color: "#F4505E",
      source: "n8n",
      status: "error",
      steps: ["Webhook 504"],
      finalLine: "",
    },
  ];
  State.focusId = "integration_github";
  errorView.sync();
  await wait();

  const whoRow = errorView.el.querySelector(".who-row");
  const titleEl = errorView.el.querySelector(".title");
  assert.equal(whoRow?.textContent, `GitHub${t("Integration")}`);
  assert.equal(titleEl?.textContent, t("Stopped on an error."));

  const [primary, secondary] = errorView.el.find("BUTTON");
  assert.equal(primary.style.display, "none");
  assert.notEqual(secondary.style.display, "none");
  assert.equal(secondary.textContent, t("Dismiss"));
  assert.match(regions.assertive.textContent, /GitHub/);
  assert.match(regions.assertive.textContent, new RegExp(t("Integration")));
  assert.match(regions.assertive.textContent, /Webhook 504/);
  assert.doesNotMatch(regions.assertive.textContent, /\bn8n\b/i);

  secondary.fire("click");
  assert.deepEqual(events, ["collapse"]);

  // AI-chat pill (source: "n8n")
  State.tasks = [
    {
      id: "ai_openai",
      name: "OpenAI",
      color: "#10A37F",
      source: "n8n",
      status: "error",
      steps: ["Rate limit exceeded"],
      finalLine: "",
    },
  ];
  State.focusId = "ai_openai";
  errorView.sync();
  await wait();

  assert.equal(
    errorView.el.querySelector(".who-row")?.textContent,
    `OpenAI${t("Chat")}`,
  );
  assert.equal(
    errorView.el.querySelector(".title")?.textContent,
    t("Stopped on an error."),
  );
  assert.equal(primary.style.display, "none");
  assert.match(regions.assertive.textContent, /OpenAI/);
  assert.match(regions.assertive.textContent, new RegExp(t("Chat")));
  assert.match(regions.assertive.textContent, /Rate limit exceeded/);
  assert.doesNotMatch(regions.assertive.textContent, /\bn8n\b/i);

  // Unknown non-agent task ID falls back to Integration label.
  State.tasks = [
    {
      id: "custom_unknown",
      name: "Custom",
      color: "#F4505E",
      source: "n8n",
      status: "error",
      steps: ["Connection reset"],
      finalLine: "",
    },
  ];
  State.focusId = "custom_unknown";
  errorView.sync();
  await wait();
  assert.equal(
    errorView.el.querySelector(".who-row")?.textContent,
    `Custom${t("Integration")}`,
  );
  assert.equal(primary.style.display, "none");
  assert.doesNotMatch(regions.assertive.textContent, /\bn8n\b/i);

  // null task keeps Claude Code fallback label and hides primary button.
  State.tasks = [];
  State.focusId = null;
  errorView.sync();
  assert.equal(
    errorView.el.querySelector(".who-row")?.textContent,
    "Claude Code",
  );
  assert.equal(primary.style.display, "none");
  assert.notEqual(secondary.style.display, "none");

  // Switching back to a CLI task re-shows the primary button with Open terminal.
  State.tasks = [
    {
      id: "session-2",
      name: "Codex",
      color: "#10A37F",
      source: "agent",
      status: "error",
      steps: ["Build failed"],
      finalLine: "",
    },
  ];
  State.focusId = "session-2";
  errorView.sync();
  assert.equal(primary.style.display, "");
  assert.equal(primary.textContent, t("Open terminal"));
});

test("pruned dead views are not registered in buildViews", () => {
  const { actions } = makeActions();
  const views = buildViews(actions, () => {});
  for (const dead of ["settings", "mail", "searching", "result"]) {
    assert.equal(views.get(dead), undefined, `${dead} should not be mounted`);
  }
});
