import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { calls } from "./tauri.mjs";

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

const { buildViews } = await import("../src/views/views.ts");
const { State } = await import("../src/core/state.ts");
const { setLanguage, t } = await import("../src/i18n/i18n.ts");

function makeHarness() {
  const events = [];
  const noop = () => {};
  const actions = {
    setView: (view) => events.push(["setView", view]),
    cancelDrop: noop,
    draftDroppedFile: async () => {},
    collapse: noop,
    foldApproval: noop,
    setFocus: noop,
    openTerminal: () => events.push(["openTerminal"]),
    openTarget: () => events.push(["openTarget"]),
    openUrl: (url) => events.push(["openUrl", url]),
    decide: noop,
    answer: noop,
    answerInTerminal: noop,
    toggleSound: noop,
    setVolume: noop,
    setAutoClose: noop,
    openSettingsWindow: noop,
    blip: noop,
    chooseOutfit: noop,
    previewOutfit: noop,
    keyboard: noop,
    holdOpen: noop,
    launched: noop,
    closePainel: noop,
    showCardFor: noop,
    openChat: noop,
    openPainelAt: noop,
  };
  const views = buildViews(actions, noop);
  const errorView = views.get("error");
  assert.ok(errorView, "error view exists");
  const buttons = errorView.el.querySelectorAll("button");
  assert.equal(
    buttons.length,
    2,
    "error view renders primary open and secondary dismiss buttons",
  );
  const [openBtn, dismissBtn] = buttons;
  return { errorView, openBtn, dismissBtn, events };
}

beforeEach(() => {
  calls.length = 0;
  installFakeDom();
  globalThis.addEventListener ??= () => {};
  globalThis.removeEventListener ??= () => {};
  setLanguage("en");
  State.tasks = [];
  State.focusId = null;
});

test("buildError shows Open terminal and Dismiss for a Claude Code task", () => {
  const { errorView, openBtn, dismissBtn, events } = makeHarness();

  State.tasks = [
    {
      id: "claude-1",
      name: "Claude Code",
      color: "#ec6a06",
      source: "claude",
      status: "error",
      steps: ["npm test exited with code 1"],
      finalLine: "",
    },
  ];
  State.focusId = "claude-1";
  errorView.sync();

  assert.ok(openBtn.classList.contains("primary"));
  assert.equal(openBtn.hidden, false);
  assert.equal(openBtn.style.display, "");
  assert.equal(openBtn.textContent, t("Open terminal"));

  assert.ok(dismissBtn.classList.contains("secondary"));
  assert.equal(dismissBtn.textContent, t("Dismiss"));

  openBtn.fire("click");
  dismissBtn.fire("click");

  assert.deepEqual(events, [
    ["openTerminal"],
    ["setView", State.defaultView()],
  ]);
});

test("buildError shows Open Claude for Claude Desktop and calls openTerminal", () => {
  const { errorView, openBtn, events } = makeHarness();

  State.tasks = [
    {
      id: "agent_claude-desktop",
      name: "Claude Desktop",
      color: "#d97757",
      source: "agent",
      status: "error",
      steps: ["Desktop session disconnected"],
      finalLine: "",
    },
  ];
  State.focusId = "agent_claude-desktop";
  errorView.sync();

  assert.equal(openBtn.hidden, false);
  assert.equal(openBtn.style.display, "");
  assert.equal(openBtn.textContent, t("Open Claude"));

  openBtn.fire("click");
  assert.deepEqual(events, [["openTerminal"]]);
});

test("buildError shows Open in n8n for integration_n8n and calls openTarget", () => {
  const { errorView, openBtn, dismissBtn, events } = makeHarness();

  State.tasks = [
    {
      id: "integration_n8n",
      name: "n8n",
      color: "#ea4b71",
      source: "n8n",
      status: "error",
      steps: ["Workflow failed on HTTP Request"],
      finalLine: "",
    },
  ];
  State.focusId = "integration_n8n";
  errorView.sync();

  assert.equal(openBtn.hidden, false);
  assert.equal(openBtn.style.display, "");
  assert.equal(openBtn.textContent, t("Open in n8n"));
  assert.equal(dismissBtn.textContent, t("Dismiss"));

  openBtn.fire("click");
  dismissBtn.fire("click");

  assert.deepEqual(events, [["openTarget"], ["setView", State.defaultView()]]);
});

test("buildError hides the open button when focusTask is null or has source n8n with a non-n8n id", () => {
  const { errorView, openBtn, dismissBtn, events } = makeHarness();

  // Null focusTask
  State.tasks = [];
  State.focusId = null;
  errorView.sync();

  assert.equal(openBtn.hidden, true);
  assert.equal(openBtn.style.display, "none");
  openBtn.fire("click");
  assert.deepEqual(events, [], "clicking hidden open button is a no-op");

  dismissBtn.fire("click");
  assert.deepEqual(events, [["setView", State.defaultView()]]);

  // Unknown n8n-source task (e.g., fixture with id "t2")
  events.length = 0;
  State.tasks = [
    {
      id: "t2",
      name: "n8n",
      color: "#f00",
      source: "n8n",
      status: "error",
      steps: ["Timeout 504"],
      finalLine: "",
    },
  ];
  State.focusId = "t2";
  errorView.sync();

  assert.equal(openBtn.hidden, true);
  assert.equal(openBtn.style.display, "none");
  openBtn.fire("click");
  assert.deepEqual(events, [], "unknown n8n task does not invoke openTarget");

  dismissBtn.fire("click");
  assert.deepEqual(events, [["setView", State.defaultView()]]);
});

test("buildError updates open label and click handler without stale listeners when focus switches", () => {
  const { errorView, openBtn, events } = makeHarness();

  const tasks = [
    {
      id: "claude-1",
      name: "Claude Code",
      color: "#ec6a06",
      source: "claude",
      status: "error",
      steps: ["Build failed"],
      finalLine: "",
    },
    {
      id: "integration_n8n",
      name: "n8n",
      color: "#ea4b71",
      source: "n8n",
      status: "error",
      steps: ["Webhook 500"],
      finalLine: "",
    },
    {
      id: "agent_claude-desktop",
      name: "Claude Desktop",
      color: "#d97757",
      source: "agent",
      status: "error",
      steps: ["Connection lost"],
      finalLine: "",
    },
  ];
  State.tasks = tasks;

  // 1. Coding agent -> Open terminal -> openTerminal()
  State.focusId = "claude-1";
  errorView.sync();
  assert.equal(openBtn.hidden, false);
  assert.equal(openBtn.textContent, t("Open terminal"));
  openBtn.fire("click");

  // 2. Switch to n8n -> Open in n8n -> openTarget()
  State.focusId = "integration_n8n";
  errorView.sync();
  assert.equal(openBtn.hidden, false);
  assert.equal(openBtn.textContent, t("Open in n8n"));
  openBtn.fire("click");

  // 3. Switch to Claude Desktop -> Open Claude -> openTerminal()
  State.focusId = "agent_claude-desktop";
  errorView.sync();
  assert.equal(openBtn.hidden, false);
  assert.equal(openBtn.textContent, t("Open Claude"));
  openBtn.fire("click");

  // 4. Switch to null (no tasks) -> hidden, click is no-op
  State.tasks = [];
  State.focusId = null;
  errorView.sync();
  assert.equal(openBtn.hidden, true);
  assert.equal(openBtn.style.display, "none");
  openBtn.fire("click");

  // 5. Switch back to Claude Code -> visible again, calls openTerminal() once
  State.tasks = tasks;
  State.focusId = "claude-1";
  errorView.sync();
  assert.equal(openBtn.hidden, false);
  assert.equal(openBtn.style.display, "");
  assert.equal(openBtn.textContent, t("Open terminal"));
  openBtn.fire("click");

  assert.deepEqual(events, [
    ["openTerminal"],
    ["openTarget"],
    ["openTerminal"],
    ["openTerminal"],
  ]);
});
