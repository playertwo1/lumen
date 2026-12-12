// The four states of an agent session as its row shows them (src/core/session-mood.ts),
// and how the hook events feed them (src/island/hooks.ts), driven through the real bridge.

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { emit } from "./tauri.mjs";
import { registerHookHandlers } from "../src/island/hooks.ts";
import { DEFAULT_SETTINGS, State } from "../src/core/state.ts";
import { agentRows } from "../src/core/painel.ts";
import {
  BACKGROUND_STALE_MS,
  MOOD_LABEL,
  cleanTitle,
  hasBackgroundWork,
  isTaskNotification,
  sessionMood,
  startsBackgroundTask,
} from "../src/core/session-mood.ts";
import { setLanguage } from "../src/i18n/i18n.ts";

const CLAUDE = "integration_claude";
const island = { alert() {}, setView() {}, reveal() {}, dropPin() {} };
registerHookHandlers(island);

const hook = (payload) =>
  emit("hook", { session_id: "s1", cwd: "C:\\Users\\me\\lumen", ...payload });
const task = () => State.tasks.find((t) => t.id === CLAUDE);
const mood = () =>
  agentRows(State.tasks, State.pendingApproval, State.approvalQueue).find(
    (r) => r.id === CLAUDE,
  )?.mood ?? null;

beforeEach(() => {
  setLanguage("en");
  mock.timers.enable({ apis: ["setTimeout"] });
  State.tasks = [];
  State.mode = "hidden";
  State.view = "overview";
  State.paused = false;
  State.isPinned = false;
  State.pendingApproval = null;
  State.approvalQueue = [];
  State.focusBeforeApproval = null;
  State.settings = {
    ...DEFAULT_SETTINGS,
    activeIntegrations: [
      "integration_claude",
      ...DEFAULT_SETTINGS.activeIntegrations,
    ],
  };
  State.loadIntegrationTasks();
  State.focusId = CLAUDE;
});

afterEach(() => {
  mock.timers.runAll();
  mock.timers.reset();
});

// ── The rules ─────────────────────────────────────────────────────────────────

test("the four states, in pt-BR", () => {
  assert.deepEqual(MOOD_LABEL, {
    needs: "Precisa de você",
    asked: "Perguntou algo",
    working: "Trabalhando",
    done: "Terminou",
  });
});

test("a card, a question or a plan waiting is red whatever else is going on", () => {
  assert.equal(sessionMood({ state: "working", waiting: true }), "needs");
  assert.equal(sessionMood({ state: "approval" }), "needs");
  assert.equal(sessionMood({ state: "question" }), "needs");
  assert.equal(
    sessionMood({ state: "working", track: { needsTool: "ExitPlanMode" } }),
    "needs",
  );
  assert.equal(
    sessionMood({
      state: "finished",
      track: { needsTool: "AskUserQuestion", turnEnd: "asked" },
    }),
    "needs",
  );
});

test("running, compacting and background work are green", () => {
  for (const state of ["working", "thinking", "searching"])
    assert.equal(sessionMood({ state }), "working", state);
  assert.equal(
    sessionMood({ state: "idle", track: { compacting: true } }),
    "working",
  );
  const now = 1_000_000;
  const track = {
    turnEnd: "done",
    backgroundTasks: 1,
    backgroundAt: now - 60_000,
  };
  assert.equal(sessionMood({ state: "finished", track, now }), "working");
  // One that never reported back stops counting after a while.
  assert.equal(hasBackgroundWork(track, now + BACKGROUND_STALE_MS), false);
  assert.equal(
    sessionMood({ state: "idle", track, now: now + BACKGROUND_STALE_MS }),
    "done",
  );
});

test("a turn that ended asking is orange, one that ended plainly is gray", () => {
  assert.equal(
    sessionMood({ state: "finished", track: { turnEnd: "asked" } }),
    "asked",
  );
  assert.equal(
    sessionMood({ state: "idle", track: { turnEnd: "asked" } }),
    "asked",
  );
  assert.equal(
    sessionMood({ state: "finished", track: { turnEnd: "done" } }),
    "done",
  );
  assert.equal(sessionMood({ state: "finished" }), "done");
});

test("a session with nothing to say shows nothing", () => {
  assert.equal(sessionMood({ state: "idle" }), null);
  assert.equal(
    sessionMood({ state: "error", track: { turnEnd: "done" } }),
    null,
  );
  assert.equal(sessionMood({ state: "ratelimit" }), null);
});

test("background tasks and titles are read from what the agent sends", () => {
  assert.equal(
    startsBackgroundTask("Bash", {
      command: "npm run dev",
      run_in_background: true,
    }),
    true,
  );
  assert.equal(startsBackgroundTask("Bash", { command: "ls" }), false);
  assert.equal(
    startsBackgroundTask("Read", { run_in_background: true }),
    false,
  );
  assert.equal(
    isTaskNotification(
      "<task-notification><status>completed</status></task-notification>",
    ),
    true,
  );
  assert.equal(isTaskNotification("fix the bug"), false);
  assert.equal(cleanTitle("  Ajustar \n a  ilha "), "Ajustar a ilha");
  assert.equal(cleanTitle(""), null);
  assert.equal(cleanTitle(42), null);
  assert.equal([...cleanTitle("ç".repeat(200))].length, 81);
});

// ── From the hook events ──────────────────────────────────────────────────────

test("a turn goes green, then gray when it ends plainly", () => {
  hook({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
  assert.equal(mood(), "working");
  hook({ hook_event_name: "Stop", last_assistant_message: "Pronto." });
  assert.equal(mood(), "done");
  // The pill goes back to idle five seconds later; the row still says it ended.
  mock.timers.tick(6000);
  assert.equal(task().state, "idle");
  assert.equal(mood(), "done");
  hook({ hook_event_name: "UserPromptSubmit", prompt: "again" });
  assert.equal(mood(), "working");
});

test("a turn that ends with a question is orange until you answer", () => {
  hook({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
  hook({
    hook_event_name: "Stop",
    last_assistant_message: "Quer que eu continue?",
    coucou_asks: true,
  });
  assert.equal(mood(), "asked");
  hook({ hook_event_name: "UserPromptSubmit", prompt: "sim" });
  assert.equal(mood(), "working");
});

test("a permission request is red until the tool has run, or you answer on the island", () => {
  hook({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
  hook({
    hook_event_name: "PermissionRequest",
    request_id: "r1",
    tool_name: "Bash",
    tool_input: { command: "ls" },
  });
  assert.equal(mood(), "needs");
  hook({
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_input: { command: "ls" },
  });
  assert.equal(mood(), "working");

  hook({
    hook_event_name: "PermissionRequest",
    request_id: "r2",
    tool_name: "Bash",
    tool_input: { command: "rm x" },
  });
  assert.equal(mood(), "needs");
  // Another tool finishing alongside does not settle it.
  hook({ hook_event_name: "PostToolUse", tool_name: "Read", tool_input: {} });
  assert.equal(mood(), "needs");
  State.clearNeedsYou(CLAUDE);
  State.endApproval();
  assert.equal(mood(), "working");
});

test("a question or a plan is red even before any card", () => {
  hook({
    hook_event_name: "PreToolUse",
    tool_name: "ExitPlanMode",
    tool_input: { plan: "x" },
  });
  assert.equal(mood(), "needs");
  hook({
    hook_event_name: "PostToolUse",
    tool_name: "ExitPlanMode",
    tool_input: {},
  });
  assert.equal(mood(), "working");
});

test("a refusal in the terminal takes the red away, and the card with it", () => {
  hook({
    hook_event_name: "PermissionRequest",
    request_id: "r9",
    tool_name: "Bash",
    tool_input: { command: "rm x" },
  });
  assert.equal(State.pendingApproval?.requestId, "r9");
  assert.equal(mood(), "needs");
  // The relay says so before it takes the card down.
  emit("approval-answered-in-terminal", "r9");
  emit("approval-expired", "r9");
  assert.equal(State.pendingApproval, null);
  assert.equal(mood(), "working");
});

test("compacting the conversation counts as working", () => {
  hook({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
  hook({ hook_event_name: "Stop", last_assistant_message: "ok" });
  mock.timers.tick(6000);
  assert.equal(mood(), "done");
  hook({ hook_event_name: "PreCompact" });
  assert.equal(mood(), "working");
  hook({ hook_event_name: "PostCompact" });
  hook({ hook_event_name: "Stop", last_assistant_message: "ok" });
  assert.equal(mood(), "done");
});

test("a turn that ended with a background task running stays green until it reports back", () => {
  hook({ hook_event_name: "UserPromptSubmit", prompt: "start the server" });
  hook({
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_input: { command: "npm run dev", run_in_background: true },
  });
  hook({ hook_event_name: "Stop", last_assistant_message: "Rodando." });
  assert.equal(mood(), "working");
  hook({
    hook_event_name: "UserPromptSubmit",
    prompt: "<task-notification><status>completed</status></task-notification>",
  });
  hook({
    hook_event_name: "Stop",
    last_assistant_message: "O servidor terminou.",
  });
  assert.equal(mood(), "done");
});

test("the conversation's title reaches the row, and the folder stays until there is one", () => {
  hook({ hook_event_name: "SessionStart" });
  let row = agentRows(State.tasks, null, []).find((r) => r.id === CLAUDE);
  assert.equal(row.title, null);
  assert.equal(row.folder, "lumen");
  hook({
    hook_event_name: "Stop",
    last_assistant_message: "ok",
    coucou_title: "  Ajustar a ilha ",
  });
  row = agentRows(State.tasks, null, []).find((r) => r.id === CLAUDE);
  assert.equal(row.title, "Ajustar a ilha");
  // A new session on the pill brings its own.
  hook({ hook_event_name: "SessionEnd" });
  assert.equal(task().track, undefined);
});
