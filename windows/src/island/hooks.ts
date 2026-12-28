// Hook events from Claude Code and every other agent → island state.
// Port of HookServer.processEvent / processPermissionRequest from the macOS app.
// Difference from macOS: no terminal filter. On Windows the hook fires from any
// terminal (Windows Terminal, VS Code, PowerShell…) and all of them are handled.
// The relay has already mapped every agent's events and fields onto Claude
// Code's (hook/src/normalize.rs), so one handler serves them all.

import { Bridge, onEvent } from "../core/bridge";
import { isExternalDelegationTool } from "../core/nanobot";
import { buildFileDiff, fileName, makeDiffStep, toOneLine } from "../core/diff";
import { Sound } from "../core/sound";
import { State, type ApprovalInfo, type AskedQuestion } from "../core/state";
import { pillDefinition } from "../core/pills";
import {
  agentColor,
  agentName,
  takesCard,
  validateAccount,
  validateAgent,
} from "./agents";
import type { Island } from "./island";
import { parseClaudePlan, restorePlanUsage } from "../core/plan";
import {
  refreshPlanForAgent,
  setClaudePlanUsage,
  storedClaudePlanUsage,
} from "../views/usage";
import { N_, t } from "../i18n/runtime";
import { Launch } from "../core/launch";
import { recordAgentWork } from "../mochi/work-streak";
import { createLocalRunWatcher } from "./local-runs";
import { VigiaBridge } from "../core/vigia";
import {
  BLOCKING_TOOLS,
  cleanTitle,
  isTaskNotification,
  startsBackgroundTask,
  type SessionTrack,
} from "../core/session-mood";

const CLAUDE_ID = "integration_claude";
const CURSOR_ID = "agent_cursor";
const ORCA_ID = "agent_orca";
/** Main tools that host Claude Code sessions: a session with no pill of its own shows on them. */
const CLAUDE_HOSTS = new Set(["agent_claude-desktop", ORCA_ID]);

/**
 * The pill of a Claude Code session: Cursor's in Cursor's terminal, Orca's in an
 * Orca pane when Orca is on, Claude Code's when it is declared, and otherwise
 * the main tool when it hosts Claude Code — its events used to be dropped there.
 */
function workspacePillId(termEditor: string | undefined): string {
  if (termEditor === "cursor") return CURSOR_ID;
  if (termEditor === "orca" && State.isKept(ORCA_ID)) return ORCA_ID;
  if (State.isKept(CLAUDE_ID)) return CLAUDE_ID;
  return CLAUDE_HOSTS.has(State.mainPillId) ? State.mainPillId : CLAUDE_ID;
}
const localRuns = createLocalRunWatcher();

function recordLocalRun(payload: HookPayload, agentId: string) {
  const run = localRuns.observe(payload);
  if (!run) return null;
  const projectName = aliasProjectName(fileName(run.cwd) || "Session");
  const mark =
    run.status === 0
      ? "✓"
      : run.status === 1
        ? t("Failed")
        : run.status === 2
          ? t("Cancelled")
          : t("Unknown");
  State.appendStep(agentId, `${run.label} · ${mark} · ${projectName}`);
  // J9.9: só o número (0 passou, 1 falhou) vai ao resumo do dia; nada do comando nem da saída.
  void VigiaBridge.noteBuild(run.status);
  return run.status;
}

/** Most requests waiting at once, the one on the card included (Mac ApprovalQueue.maxPending). */
const MAX_PENDING = 5;

/**
 * Each request gives up on its own clock: 110 s after it arrived, whether it
 * is on the card or still in line, it goes (the relay has stopped waiting by
 * then). Checked by id, so it can never take down a request that came later.
 */
function armRequestTimeout(island: Island, requestId: string) {
  window.setTimeout(() => {
    if (State.pendingApproval?.requestId === requestId) dropPendingCard(island);
    else dropQueued((x) => x.requestId === requestId);
  }, 110_000);
}

/** Takes requests out of the line (their relay is released by the caller or gone). */
function dropQueued(match: (x: ApprovalInfo) => boolean): ApprovalInfo[] {
  const gone = State.approvalQueue.filter(match);
  if (gone.length === 0) return gone;
  State.approvalQueue = State.approvalQueue.filter((x) => !match(x));
  for (const pill of new Set(gone.map((x) => x.pillId))) {
    if (!State.approvalQueue.some((x) => x.pillId === pill))
      State.setPillBadge(pill, null);
  }
  State.notify();
  return gone;
}

/** Takes the approval or question card down and gives the island back. */
export function dropPendingCard(island: Island): void {
  if (!State.pendingApproval) return;
  State.endApproval();
  if (State.pendingApproval) {
    if (decididoNoPainel(State.pendingApproval)) {
      cartaoNoPainel = State.pendingApproval.requestId;
      State.notify();
      return;
    }
    // The next request in line takes the card, the way a new one comes up.
    const view = State.pendingApproval.questions ? "question" : "approval";
    Sound.play(view);
    island.alert(view);
    State.notify();
    return;
  }
  island.dropPin();
  if (State.view === "approval" || State.view === "question") {
    island.setView(State.defaultView());
  }
  State.notify();
}

/** The return to idle that Stop arms, per pill, so the next turn can cancel it. */
const stopTimers = new Map<string, number>();

function cancelStopTimer(id: string): boolean {
  const timer = stopTimers.get(id);
  if (timer == null) return false;
  window.clearTimeout(timer);
  stopTimers.delete(id);
  return true;
}

/**
 * Sessions in the middle of a turn, per pill, with when each last spoke. Orca
 * and the like run several sessions on one pill: one of them ending must not
 * idle a character the others are still working. Keyed by the task, so a pill
 * that goes takes its sessions with it.
 */
const BUSY_STATES = new Set([
  "working",
  "thinking",
  "searching",
  "approval",
  "question",
]);
const busySessions = new WeakMap<object, Map<string, number>>();
const MID_TURN = new Set([
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "StopPending",
  "PreCompact",
  "PostCompact",
]);
// shortcut: a session killed without Stop or SessionEnd counts as busy for 10 min; upgrade to a liveness check if that shows.
const BUSY_STALE_MS = 10 * 60_000;

function markBusy(pill: string, session: string) {
  const t = State.tasks.find((x) => x.id === pill);
  if (!t || !session) return;
  const sessions = busySessions.get(t) ?? new Map<string, number>();
  sessions.set(session, Date.now());
  busySessions.set(t, sessions);
}

/** The session's turn is over; true when another session of the pill is still working. */
function othersBusy(pill: string, session: string): boolean {
  const t = State.tasks.find((x) => x.id === pill);
  const sessions = t && busySessions.get(t);
  if (!sessions) return false;
  sessions.delete(session);
  const now = Date.now();
  for (const [id, at] of sessions)
    if (now - at > BUSY_STALE_MS) sessions.delete(id);
  return sessions.size > 0;
}

/** The pill that was focused before another pill's alert borrowed the front. */
let focusBeforeAlert: string | null = null;
let alertPill: string | null = null;

function showsAlert(pill: string, focused: boolean): boolean {
  if (State.pendingApproval) return false;
  if (focused) return true;
  if (!State.settings.alertsFromAllPills) return false;
  if (
    State.mode === "expanded" &&
    !["overview", "finished", "error", "empty"].includes(State.view)
  ) {
    return false;
  }
  if (focusBeforeAlert == null) focusBeforeAlert = State.focusId;
  alertPill = pill;
  State.setFocus(pill);
  return true;
}

export function restoreAlertFocus(): void {
  if (!focusBeforeAlert) return;
  const prev = focusBeforeAlert;
  const borrowed = alertPill;
  focusBeforeAlert = null;
  alertPill = null;
  if (
    !State.pendingApproval &&
    State.focusId === borrowed &&
    borrowed !== prev &&
    State.tasks.some((t) => t.id === prev)
  ) {
    State.setFocus(prev);
  }
}

/** Events after which a pending permission request of the same session is moot. */
const TURN_OVER = new Set([
  "Stop",
  "StopFailure",
  "UserPromptSubmit",
  "SessionEnd",
  "Interrupt",
]);

/**
 * True when `name` (from `agentId`'s session) shows the pending card was
 * settled somewhere else: the turn is over (interrupted, a new prompt, the
 * session ended), or the very tool call it asked about has run, so it was
 * allowed in the terminal or the Claude app. A tool result of another call (a
 * subagent working alongside) does not count. The relay hanging up is the
 * fastest sign of all; it arrives as `approval-expired`.
 */
export function settledElsewhere(
  pending: ApprovalInfo,
  name: string,
  agentId: string,
  sessionId: string,
  tool: string | undefined,
  input: Record<string, unknown> | undefined,
): boolean {
  if (pending.pillId !== agentId || pending.sessionId !== sessionId)
    return false;
  if (TURN_OVER.has(name)) return true;
  if (name !== "PostToolUse" && name !== "PostToolUseFailure") return false;
  const t = tool ?? "Tool";
  return (
    t === pending.tool && approvalTarget(t, input ?? {}) === pending.command
  );
}

/**
 * A prompt as the session's step line. Claude Code also submits text the
 * user never typed (a background task's `<task-notification>`, system
 * reminders, slash-command echoes): those show as their summary or command,
 * or not at all, never as raw tags.
 */
export function promptStep(raw: string): string | null {
  const tag = (name: string) =>
    raw.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]?.trim();
  if (raw.includes("<task-notification>")) return tag("summary") ?? null;
  const command = tag("command-name");
  if (command) return command;
  const text = raw
    .replace(/<(system-reminder|local-command-\w+)>[\s\S]*?<\/\1>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text ? text.slice(0, 60) : null;
}

interface HookPayload {
  hook_event_name?: string;
  request_id?: string;
  session_id?: string;
  cwd?: string;
  message?: string;
  /** UserPromptSubmit carries `prompt`; `message` belongs to Notification/Stop. */
  prompt?: string;
  /** Stop: the turn's final answer (Markdown) — Claude Code's, Hermes's, Codex's. */
  last_assistant_message?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  /** Stable provider call ID and minimal completion status for local test/build watching. */
  tool_use_id?: string;
  coucou_run_status?: 0 | 1 | 2 | 3;
  /** Set by the relay when an edit was too big to forward whole (> 256 KB). */
  coucou_diff_truncated?: boolean;
  /** Stop: the relay saw the last words end in a question (they are cut before they reach us). */
  coucou_asks?: boolean;
  /** The conversation's own title, read by the app from the transcript (Claude Code) or Codex's index. */
  coucou_title?: string;
  /** Optional agent tag: lowercase, digits and hyphens, ≤ 24 chars. */
  coucou_agent?: string;
  /** A T3 Code account of Antigravity (`--account`): the pill reads "Antigravity · <name>". */
  coucou_account?: string;
  /** "agy_pre_tool": an Antigravity command Coucou may show on the card (agents.ts).
   *  "mochi_tool": an internal Lumen tool confirmation (approval_bridge.rs). */
  coucou_kind?: string;
  /** Internal Mochi tool approval fields. */
  mochi_summary?: string;
  mochi_risk?: "low" | "medium" | "high";
  mochi_allow_always?: boolean;
  /** Hermes: where the session runs (telegram, discord…; "cli" in a terminal). */
  platform?: string;
  /** "cursor" when Claude Code runs in Cursor's terminal (set by the relay). */
  term_editor?: string;
  /** StatusLine (the plan usage relay): Claude Code's 5-hour and weekly limits. */
  rate_limits?: unknown;
  /** SubagentStart / SubagentStop: "Explore", "general-purpose"…; "" for Claude Code's own helpers. */
  agent_type?: string;
}

const PROJECT_ALIASES: Record<string, string> = {
  "notch-buddy": "Notch Buddy",
  notchbuddy: "Notch Buddy",
  notch_buddy: "Notch Buddy",
};

function aliasProjectName(name: string): string {
  return PROJECT_ALIASES[name.toLowerCase()] ?? name;
}

/**
 * localizedStep() — same labels as the macOS app, in English and shown in the
 * interface language (src/i18n) when the step is recorded.
 */
const TOOL_LABELS: Record<string, string> = {
  Bash: N_("Runs"),
  Read: N_("Reads"),
  Write: N_("Writes"),
  Edit: N_("Edits"),
  Glob: N_("Searches"),
  Grep: N_("Searches"),
  WebSearch: N_("Searches the web"),
  WebFetch: N_("Fetches"),
  TodoWrite: N_("Tasks"),
  Task: N_("Agent"),
  LS: N_("Lists"),
  MultiEdit: N_("Edits"),
  NotebookEdit: N_("Notebook"),
  PowerShell: N_("Runs"),
  // Antigravity's tools (#298).
  run_command: N_("Runs"),
  view_file: N_("Reads"),
  write_to_file: N_("Writes"),
  replace_file_content: N_("Edits"),
  read_url_content: N_("Fetches"),
  search_web: N_("Searches the web"),
  ask_question: N_("Needs input"),
};

function stepLabel(tool: string, input: Record<string, unknown>): string {
  const labelTool =
    tool === "ask_question" || tool.endsWith(":ask_question")
      ? "ask_question"
      : tool;
  const label = TOOL_LABELS[labelTool] ? t(TOOL_LABELS[labelTool]) : tool;
  const str = (k: string) =>
    typeof input[k] === "string" ? (input[k] as string) : null;
  const cmd = str("command");
  if (cmd) return `${label} · ${cmd.slice(0, 40)}`;
  const path = str("path");
  if (path) return `${label} · ${fileName(path)}`;
  const file = str("file_path");
  if (file) return `${label} · ${fileName(file)}`;
  const query = str("query");
  if (query) return `${label} · ${query.slice(0, 40)}`;
  if (
    (tool === "ask_question" || tool.endsWith(":ask_question")) &&
    Array.isArray(input.questions) &&
    input.questions.length > 0
  ) {
    const firstQ = input.questions[0];
    if (
      typeof firstQ === "object" &&
      firstQ !== null &&
      typeof (firstQ as Record<string, unknown>).question === "string"
    ) {
      const q = ((firstQ as Record<string, unknown>).question as string).trim();
      if (q) return `${label} · ${q.slice(0, 40)}`;
    }
  }
  return label;
}

/**
 * What the Allow button actually authorises. Approving "Write" tells you nothing
 * — approving `Write · C:\…\.env` tells you everything, and the difference is
 * the whole point of approving from the island rather than blind.
 *
 * Ordered by how specific the field is, so an unfamiliar tool still shows
 * whatever identifying string it carries instead of falling back to its name.
 */
const APPROVAL_FIELDS = [
  "command", // Bash, PowerShell
  "file_path", // Write, Edit, MultiEdit, NotebookEdit
  "path", // Read, LS
  "url", // WebFetch
  "query", // WebSearch
  "pattern", // Glob, Grep
  "prompt", // Task
] as const;

function approvalTarget(tool: string, input: Record<string, unknown>): string {
  for (const field of APPROVAL_FIELDS) {
    const value = input[field];
    if (typeof value === "string" && value.trim()) {
      return `${tool} · ${value.trim()}`;
    }
  }
  return tool;
}

/**
 * The questions of an AskUserQuestion call, if the island can show all of them
 * as options to pick from. Anything it cannot is left to the terminal.
 */
function askedQuestions(
  tool: string,
  input: Record<string, unknown>,
): AskedQuestion[] | null {
  if (tool !== "AskUserQuestion" || !Array.isArray(input.questions))
    return null;
  const out: AskedQuestion[] = [];
  for (const raw of input.questions as Record<string, unknown>[]) {
    const question = typeof raw?.question === "string" ? raw.question : "";
    const options = (
      Array.isArray(raw?.options)
        ? (raw.options as Record<string, unknown>[])
        : []
    )
      .filter((o) => typeof o?.label === "string" && o.label)
      .map((o) => ({
        label: o.label as string,
        description: typeof o.description === "string" ? o.description : "",
      }));
    // A question cut short by the relay would be answered under the wrong text.
    if (!question || question.endsWith("…") || options.length < 2) return null;
    out.push({ question, options, multiSelect: raw.multiSelect === true });
  }
  return out.length > 0 ? out : null;
}

/** The Claude Code session's pill, named after its project for the session. */
function upsert(
  id: string,
  projectName: string,
  cwd: string,
  sessionId: string,
) {
  const t = State.upsertWorkspacePill(id, projectName, cwd);
  if (t && sessionId) t.sessionId = sessionId;
}

/** The session is over: the pill goes back as it was, or away if it was only there for it. */
function clearSession(id: string) {
  const t = State.tasks.find((x) => x.id === id);
  if (!t) return;
  if (!State.isKept(id)) {
    State.removeTask(id);
    return;
  }
  t.state = "idle";
  t.steps = [];
  t.stepIndex = 0;
  delete t.stepSeq;
  delete t.stepTimes;
  t.name = pillDefinition(id)?.name ?? t.name;
  t.pillBadge = null;
  t.sessionId = null;
  t.finalLine = null;
  delete t.track;
}

/** What the hooks know about the pill's session (title, how the turn ended…), made on first use. */
function trackOf(id: string): SessionTrack | null {
  const t = State.tasks.find((x) => x.id === id);
  if (!t) return null;
  if (!t.track) t.track = {};
  return t.track;
}

/** A turn starts or goes on: how the last one ended is no longer true. */
function resetTurnEnd(id: string) {
  const track = trackOf(id);
  if (track) {
    track.turnEnd = null;
    track.turnEndAt = null;
  }
}

/** The final message stays on the card until the next turn starts. */
function clearFinalLine(id: string) {
  const t = State.tasks.find((x) => x.id === id);
  if (t) t.finalLine = null;
}

/**
 * PostToolUse of Edit / MultiEdit / Write → a diff stored for the pill and a
 * ticker step with its +N −M counts. Nothing is kept for a pill that does not
 * exist, so a stray event cannot grow memory. An edit the relay had to cut
 * would give wrong counts: the PreToolUse step ("Edits · file") stands alone.
 */
function recordDiff(agentId: string, payload: HookPayload) {
  if (payload.coucou_diff_truncated) return;
  if (!State.tasks.some((t) => t.id === agentId)) return;
  const diff = buildFileDiff(payload.tool_name ?? "", payload.tool_input ?? {});
  if (!diff) return;
  const id = State.appendSessionDiff(agentId, diff);
  State.appendStep(
    agentId,
    makeDiffStep(fileName(diff.path), diff.added, diff.removed, id),
  );
}

export function registerHookHandlers(island: Island) {
  State.aoMudarNanobotVisivel = () => mostrarPedidoQueSaiuDoPainel(island);
  // The last plan numbers seen survive a restart, as on the Mac.
  State.planUsage ??= restorePlanUsage(storedClaudePlanUsage());
  // The delegation tool (J11) only opens projects from this list: Rust keeps a copy.
  Launch.onProjects = (list) => void Bridge.delegateProjects(list);
  void Bridge.delegateProjects(Launch.projects);
  void onEvent<HookPayload>("hook", (payload) => handleHook(island, payload));
  // The relay stopped waiting without a decision and the terminal has taken
  // over: a card still up for that request would be lying (#857).
  void onEvent<string>("approval-expired", (requestId) => {
    dropQueued((x) => x.requestId === requestId);
    if (State.pendingApproval?.requestId !== requestId) return;
    dropPendingCard(island);
  });
  // Refused or interrupted in the terminal: no hook says so, the transcript did. The relay sends
  // this just before approval-expired (which takes the card down), so the card is still found.
  void onEvent<string>("approval-answered-in-terminal", (requestId) => {
    const waiting =
      State.pendingApproval?.requestId === requestId
        ? State.pendingApproval
        : State.approvalQueue.find((x) => x.requestId === requestId);
    if (waiting) State.clearNeedsYou(waiting.pillId);
    State.notify();
  });
  void onEvent<string>("approval-decided", (requestId) => {
    dropQueued((x) => x.requestId === requestId);
    if (State.pendingApproval?.requestId === requestId) dropPendingCard(island);
  });
  void onEvent<string>("permission-toast-open", (requestId) => {
    if (State.paused) return;
    if (State.pendingApproval?.requestId === requestId) {
      island.alert(State.pendingApproval.questions ? "question" : "approval");
      return;
    }
    const index = State.approvalQueue.findIndex(
      (x) => x.requestId === requestId,
    );
    if (index < 0) return;
    const [target] = State.approvalQueue.splice(index, 1);
    const current = State.pendingApproval;
    if (current) {
      State.approvalQueue.unshift(current);
      if (
        current.coucouKind !== "mochi_tool" &&
        current.coucouKind !== "proativo_passo"
      )
        State.setPillBadge(current.pillId, "approval");
    }
    State.beginApproval(target);
    const view = target.questions ? "question" : "approval";
    if (
      target.coucouKind !== "mochi_tool" &&
      target.coucouKind !== "proativo_passo"
    )
      State.updateTask(target.pillId, view);
    island.alert(view);
    State.notify();
  });
}

function isWindowActiveForInlineApproval(): boolean {
  if (typeof document === "undefined") return true;
  const visible =
    typeof document.visibilityState !== "string" ||
    document.visibilityState === "visible";
  const focused =
    typeof document.hasFocus !== "function" || document.hasFocus();
  return visible && focused;
}

/** Pedido que só aparece no cartão da aba Agentes; a ilha não o mostra enquanto a aba estiver visível. */
let cartaoNoPainel: string | null = null;

function decididoNoPainel(info: ApprovalInfo): boolean {
  return (
    isExternalDelegationTool(info.tool) &&
    State.painelNanobotVisible &&
    isWindowActiveForInlineApproval()
  );
}

/** A aba Agentes sumiu com um pedido em aberto: a ilha o mostra, para ele não ficar invisível. */
function mostrarPedidoQueSaiuDoPainel(island: Island) {
  const pendente = State.pendingApproval;
  if (!pendente || pendente.requestId !== cartaoNoPainel) {
    cartaoNoPainel = null;
    return;
  }
  if (State.painelNanobotVisible) return;
  cartaoNoPainel = null;
  island.alert("approval");
  State.notify();
}

function handleMochiPermissionRequest(island: Island, payload: HookPayload) {
  const requestId = payload.request_id ?? "";
  if (
    State.pendingApproval?.requestId === requestId ||
    State.approvalQueue.some((x) => x.requestId === requestId)
  ) {
    if (requestId) void Bridge.approvalAck(requestId);
    return;
  }

  const totalPending =
    (State.pendingApproval ? 1 : 0) + State.approvalQueue.length;
  if (totalPending >= MAX_PENDING) {
    if (requestId) void Bridge.approvalDecline(requestId);
    return;
  }

  const tool = payload.tool_name ?? "Tool";
  const summary =
    typeof payload.mochi_summary === "string" && payload.mochi_summary.trim()
      ? payload.mochi_summary.trim()
      : typeof payload.tool_input?.command === "string" &&
          payload.tool_input.command.trim()
        ? payload.tool_input.command.trim()
        : tool;
  const risk: "low" | "medium" | "high" =
    payload.mochi_risk === "low" ||
    payload.mochi_risk === "medium" ||
    payload.mochi_risk === "high"
      ? payload.mochi_risk
      : "high";
  const allowAlways = payload.mochi_allow_always === true && risk === "medium";

  const info: ApprovalInfo = {
    requestId,
    sessionId: payload.session_id ?? "mochi",
    pillId: "mochi",
    tool,
    command: summary,
    coucouKind: "mochi_tool",
    mochiSummary: summary,
    mochiRisk: risk,
    allowAlways,
  };

  const wasHidden = State.mode === "hidden";
  const offerToast = () => {
    if (wasHidden && requestId) {
      void Bridge.permissionToast(
        requestId,
        info.sessionId,
        info.pillId,
        wasHidden,
      );
    }
  };

  const inlineInNanobot = decididoNoPainel(info);

  armRequestTimeout(island, requestId);
  Sound.play("approval");
  if (State.pendingApproval) {
    State.approvalQueue.push(info);
    if (requestId) void Bridge.approvalAck(requestId);
    if (!inlineInNanobot) offerToast();
    State.notify();
    return;
  }

  State.beginApproval(info);
  if (requestId) void Bridge.approvalAck(requestId);
  if (inlineInNanobot) {
    cartaoNoPainel = requestId;
  } else {
    offerToast();
    island.alert("approval");
  }
  State.notify();
}

function handleHook(island: Island, payload: HookPayload) {
  // Account-wide numbers from the status line relay, not part of any session:
  // keep the latest, nothing else (no reveal, no sound), paused or not.
  if (payload.hook_event_name === "StatusLine") {
    const usage = parseClaudePlan(payload.rate_limits);
    if (usage) setClaudePlanUsage(usage);
    return;
  }

  // Hours with the agents count even while the island is paused. The pause
  // still hides the event and still declines a waiting permission.
  recordAgentWork(payload.hook_event_name ?? "");

  if (State.paused) {
    // Silence here used to cost Claude Code nearly two minutes: the relay waited
    // for a decision from an island that had already decided not to look. Say so,
    // and the terminal takes the question immediately.
    if (payload.request_id) void Bridge.approvalDecline(payload.request_id);
    return;
  }

  if (payload.coucou_kind === "mochi_tool") {
    if (payload.hook_event_name === "PermissionRequest") {
      handleMochiPermissionRequest(island, payload);
    }
    return;
  }

  const name = payload.hook_event_name ?? "";
  const cwd = payload.cwd ?? "";
  const raw = fileName(cwd);
  const projectName = aliasProjectName(raw || "Session");

  // Route to the right pill. Valid coucou_agent → dynamic "agent_<name>" pill.
  // "claude" is reserved; absent or invalid → Claude Code's own pill: Cursor's
  // when it runs in Cursor's terminal (Mac #120), VS Code's otherwise.
  const validAgent = validateAgent(payload.coucou_agent);
  const workspaceId = workspacePillId(payload.term_editor);
  const agentId = validAgent ? `agent_${validAgent}` : workspaceId;
  const isExternalAgent = validAgent !== null;
  const sessionId = payload.session_id ?? "";

  /** Alerts force the island open; work events only reveal the compact island. */
  const surface = (view: Parameters<Island["alert"]>[0], isAlert: boolean) => {
    if (State.mode === "expanded") {
      if (isAlert) island.setView(view);
    } else if (isAlert) {
      island.alert(view);
    } else if (State.mode === "hidden") {
      island.reveal();
    }
  };

  /** Ensure the agent pill exists (no-op for Claude Code). */
  const ensurePill = () => {
    if (validAgent !== null) {
      State.upsertExternalAgent(
        agentId,
        agentName(validAgent),
        agentColor(validAgent),
      );
      const t = State.tasks.find((x) => x.id === agentId);
      // The session says whose account it runs on; one without an account is the plain agent again.
      const label = agentName(
        validAgent,
        validAgent === "antigravity"
          ? validateAccount(payload.coucou_account)
          : null,
      );
      if (t && t.name !== label) {
        t.name = label;
        State.notify();
      }
      if (t && cwd) t.sessionCwd = cwd;
      if (t && sessionId) t.sessionId = sessionId;
    } else {
      upsert(agentId, projectName, cwd, sessionId);
    }
  };

  /**
   * The start of a turn (SessionStart, UserPromptSubmit) brings the island to the
   * agent. Tool events do not: the user may be looking at another pill while the
   * agent works. It never moves the front while the island is open, while a card
   * (or the focus a card borrowed) is on screen, nor from another busy pill
   * (working, thinking, searching, approval, question) that is not n8n.
   */
  const takeFront = () => {
    if (State.mode === "expanded") return;
    if (State.pendingApproval || State.focusBeforeApproval != null) return;
    if (State.focusId === agentId) return;
    const current = State.tasks.find((x) => x.id === State.focusId);
    if (current && current.source !== "n8n" && BUSY_STATES.has(current.state))
      return;
    State.setFocus(agentId);
  };

  /**
   * Called where a handler is about to replace `finished` with a newer state:
   * the timer Stop armed would otherwise put the pill back to idle over it. The
   * badge that timer was going to clear goes now.
   */
  const supersedeStop = () => {
    if (cancelStopTimer(agentId)) State.setPillBadge(agentId, null);
  };

  // Requests of a turn that is over still in line are moot: released at once,
  // before the card below goes, so none of them can take its place.
  if (TURN_OVER.has(name)) {
    const moot = dropQueued(
      (x) => x.pillId === agentId && x.sessionId === (payload.session_id ?? ""),
    );
    for (const x of moot)
      if (x.requestId) void Bridge.approvalDecline(x.requestId);
  }

  // The turn that asked for a permission is over — answered in the terminal,
  // interrupted, or a new prompt — so the card would be lying. It goes, and the
  // relay is released without a decision. Same rule as the Mac.
  const pending = State.pendingApproval;
  if (
    pending &&
    settledElsewhere(
      pending,
      name,
      agentId,
      sessionId,
      payload.tool_name,
      payload.tool_input,
    )
  ) {
    if (pending.requestId) void Bridge.approvalDecline(pending.requestId);
    dropPendingCard(island);
  }

  // A turn that is over leaves nothing waiting for you.
  if (TURN_OVER.has(name)) {
    const track = trackOf(agentId);
    if (track) {
      track.needsTool = null;
      track.compacting = false;
    }
  }

  // Read after the card above is dropped: its pill may have handed the front
  // back to the pill you were on.
  const focused = State.focusId === agentId;

  // Each Claude Code session teaches the launch card a project (Mac: SessionLauncher.remember).
  if (
    (name === "SessionStart" || name === "UserPromptSubmit") &&
    !payload.coucou_agent &&
    cwd
  )
    Launch.remember(cwd);

  switch (name) {
    case "SessionStart":
      ensurePill();
      takeFront();
      clearFinalLine(agentId);
      resetTurnEnd(agentId);
      // Hermes through its gateway says where the session comes from.
      if (
        validAgent === "hermes" &&
        payload.platform &&
        payload.platform !== "cli"
      ) {
        State.appendStep(
          agentId,
          payload.platform.charAt(0).toUpperCase() + payload.platform.slice(1),
        );
      }
      surface("overview", false);
      Sound.play("work");
      break;

    case "UserPromptSubmit": {
      ensurePill();
      supersedeStop();
      clearFinalLine(agentId);
      resetTurnEnd(agentId);
      // A background task reporting back is the agent's own prompt, not yours.
      if (isTaskNotification(payload.prompt ?? payload.message)) {
        const track = trackOf(agentId);
        if (track)
          track.backgroundTasks = Math.max(0, (track.backgroundTasks ?? 0) - 1);
      }
      State.updateTask(agentId, "thinking");
      takeFront();
      // The field is `prompt`; reading `message` meant this step was always blank.
      const asked = promptStep(payload.prompt ?? payload.message ?? "");
      if (asked) State.appendStep(agentId, asked);
      // A new turn: the finished card would show the prompt as if it were the answer.
      if (
        State.mode === "expanded" &&
        State.view === "finished" &&
        State.focusId === agentId
      )
        island.setView("overview");
      surface("overview", false);
      break;
    }

    case "PreToolUse": {
      ensurePill();
      localRuns.observe(payload);
      supersedeStop();
      clearFinalLine(agentId);
      resetTurnEnd(agentId);
      const tool = payload.tool_name ?? "Tool";
      // A question or a plan waits for you, whether or not a permission card comes with it.
      if (BLOCKING_TOOLS.has(tool)) {
        const track = trackOf(agentId);
        if (track) track.needsTool = tool;
      }
      const isQuestion =
        tool === "ask_question" || tool.endsWith(":ask_question");
      if (isQuestion) {
        State.updateTask(agentId, "question");
        State.appendStep(agentId, stepLabel(tool, payload.tool_input ?? {}));
        Sound.play("question");
        surface("overview", true);
      } else {
        State.updateTask(agentId, "working");
        State.appendStep(agentId, stepLabel(tool, payload.tool_input ?? {}));
        surface("overview", false);
      }
      break;
    }

    case "PostToolUse":
      supersedeStop();
      resetTurnEnd(agentId);
      settleNeed(agentId, payload.tool_name);
      if (startsBackgroundTask(payload.tool_name, payload.tool_input)) {
        const track = trackOf(agentId);
        if (track) {
          track.backgroundTasks = (track.backgroundTasks ?? 0) + 1;
          track.backgroundAt = Date.now();
        }
      }
      // The question was answered in the terminal: the card would be lying.
      if (
        payload.tool_name === "AskUserQuestion" &&
        State.pendingApproval?.questions &&
        State.pendingApproval.sessionId === (payload.session_id ?? "")
      ) {
        dropPendingCard(island);
      }
      State.updateTask(agentId, "working");
      recordLocalRun(payload, agentId);
      recordDiff(agentId, payload);
      break;

    case "PostToolUseFailure":
      supersedeStop();
      resetTurnEnd(agentId);
      settleNeed(agentId, payload.tool_name);
      State.updateTask(agentId, "working");
      if (recordLocalRun(payload, agentId) === null)
        State.appendStep(agentId, t("⚠ failed"));
      break;

    case "Notification": {
      const message = payload.message ?? "";
      const lower = message.toLowerCase();
      if (lower.includes("rate limit") || lower.includes("limite d")) {
        supersedeStop();
        State.updateTask(agentId, "ratelimit");
        Sound.play("rate");
      } else if (message.endsWith("?")) {
        supersedeStop();
        State.updateTask(agentId, "question");
        State.appendStep(agentId, message);
      }
      break;
    }

    case "Stop": {
      // Claude Code puts the turn's answer in the Stop payload itself, so there is
      // no transcript to read (the relay does not even forward its path). Other
      // agents report their last words the same way (Hermes, Codex) or as
      // `message`.
      const finalText = toOneLine(
        payload.last_assistant_message ?? payload.message ?? "",
      );
      refreshPlanForAgent(agentId);
      if (othersBusy(agentId, sessionId)) {
        // Another session still works on this pill: its words show, the character keeps working.
        if (finalText) State.appendStep(agentId, finalText);
        break;
      }
      State.updateTask(agentId, "finished");
      const stopTrack = trackOf(agentId);
      if (stopTrack) {
        stopTrack.turnEnd = payload.coucou_asks ? "asked" : "done";
        stopTrack.turnEndAt = Date.now();
        stopTrack.needsTool = null;
        stopTrack.compacting = false;
      }
      if (finalText) {
        State.appendStep(agentId, finalText);
        const t = State.tasks.find((x) => x.id === agentId);
        if (t) t.finalLine = finalText;
      }
      Sound.play("finish");
      // A card waiting for an answer is never covered by another alert.
      if (showsAlert(agentId, focused)) surface("finished", true);
      else State.setPillBadge(agentId, "finished");
      cancelStopTimer(agentId);
      stopTimers.set(
        agentId,
        window.setTimeout(() => {
          stopTimers.delete(agentId);
          // While the island is open the alert's card stays on its own pill, and the
          // pill you had comes back when it closes (island.ts), as on the Mac. An agent
          // pill about to go hands the front back now.
          if (isExternalAgent || State.mode !== "expanded") restoreAlertFocus();
          if (isExternalAgent) {
            State.removeTask(agentId);
          } else {
            State.updateTask(agentId, "idle");
            State.setPillBadge(agentId, null);
          }
        }, 5200),
      );
      break;
    }

    case "StopPending":
      // Background work is still running (e.g. Antigravity fullyIdle: false): stay working, never celebrate.
      ensurePill();
      supersedeStop();
      State.updateTask(agentId, "working");
      break;

    case "StopInconclusive":
      // Unknown or incomplete stop signal: return to idle quietly without celebrating or erroring.
      supersedeStop();
      if (othersBusy(agentId, sessionId)) break;
      State.updateTask(agentId, "idle");
      State.setPillBadge(agentId, null);
      break;

    case "Interrupt":
      // Codex: the user stopped the turn. Back to idle, nothing to celebrate.
      supersedeStop();
      if (othersBusy(agentId, sessionId)) break;
      State.updateTask(agentId, "idle");
      State.setPillBadge(agentId, null);
      break;

    case "StopFailure":
      supersedeStop();
      othersBusy(agentId, sessionId);
      State.updateTask(agentId, "error");
      Sound.play("error");
      if (showsAlert(agentId, focused)) surface("error", true);
      else State.setPillBadge(agentId, "error");
      break;

    case "SessionEnd":
      // The pill stays as it is while another of its sessions works.
      if (othersBusy(agentId, sessionId)) break;
      // Nothing left for the timer to do, and it must not outlive the session: a
      // pill recreated within 5.2 s would be removed by it.
      cancelStopTimer(agentId);
      State.clearSessionDiffs(agentId);
      if (isExternalAgent) {
        State.removeTask(agentId);
      } else {
        State.updateTask(agentId, "idle");
        clearSession(agentId);
      }
      break;

    case "PreCompact": {
      // The conversation is being shortened: still working, not stuck.
      ensurePill();
      supersedeStop();
      resetTurnEnd(agentId);
      const track = trackOf(agentId);
      if (track) track.compacting = true;
      State.updateTask(agentId, "working");
      break;
    }

    case "PostCompact": {
      const track = trackOf(agentId);
      if (track) track.compacting = false;
      break;
    }

    case "SubagentStart":
      State.appendStep(agentId, t("+ subagent"));
      break;

    case "SubagentStop":
      // Claude Code's own helpers (the prompt suggestion after each turn) end
      // with a SubagentStop of empty agent_type and never start one. Shown, it
      // pushed the turn's last edit off the ticker a few seconds after Stop.
      if (payload.agent_type === "") break;
      State.appendStep(agentId, t("• subagent done"));
      break;

    case "PermissionRequest": {
      // Whatever becomes of the card, the agent is waiting for you (here or in its terminal).
      {
        const track = trackOf(agentId);
        if (track) track.needsTool = payload.tool_name ?? "Tool";
      }
      // Only Claude Code and the agents the relay can answer for (Codex, Copilot
      // CLI, Muse Code, and Antigravity's commands when that is turned on — same
      // as the Mac) get a card. Anyone else's request is declined at once, so the
      // agent asks in its own terminal.
      if (isExternalAgent && !takesCard(validAgent, payload.coucou_kind)) {
        if (payload.request_id) void Bridge.approvalDecline(payload.request_id);
        break;
      }

      const requestId = payload.request_id ?? "";
      // If this exact request is already showing or queued, ack again idempotently and leave it alone
      if (
        requestId &&
        (State.pendingApproval?.requestId === requestId ||
          State.approvalQueue.some((x) => x.requestId === requestId))
      ) {
        void Bridge.approvalAck(requestId);
        break;
      }

      // Several requests can wait at once (several sessions or agents): they
      // queue and the card shows the oldest. Past the cap, the newest goes back
      // to its own terminal.
      const totalPending =
        (State.pendingApproval ? 1 : 0) + State.approvalQueue.length;
      if (totalPending >= MAX_PENDING) {
        if (requestId) void Bridge.approvalDecline(requestId);
        break;
      }

      ensurePill();
      supersedeStop();
      const tool = payload.tool_name ?? "Tool";
      const input = payload.tool_input ?? {};
      // Claude Code (including Claude Desktop) asking a question is not a permission to grant: the island
      // shows the options and sends back the one that was picked.
      const isClaude = !isExternalAgent || validAgent === "claude-desktop";
      const questions = isClaude ? askedQuestions(tool, input) : null;
      const view = questions ? "question" : "approval";

      const info: ApprovalInfo = {
        requestId,
        sessionId,
        pillId: agentId,
        tool,
        command: approvalTarget(tool, input),
        ...(questions ? { questions } : {}),
      };
      const wasHidden = State.mode === "hidden";
      const offerToast = () => {
        if (
          wasHidden &&
          !questions &&
          tool !== "AskUserQuestion" &&
          requestId
        ) {
          void Bridge.permissionToast(requestId, sessionId, agentId, wasHidden);
        }
      };

      // Coucou answers within 108 s or not at all; after that the terminal has
      // taken over and the card would be lying.
      armRequestTimeout(island, requestId);
      Sound.play(view);
      if (State.pendingApproval) {
        // Another card is up: this one waits in line, its pill badged, and the
        // card on screen stays as it is.
        State.approvalQueue.push(info);
        State.setPillBadge(agentId, "approval");
        if (requestId) void Bridge.approvalAck(requestId);
        offerToast();
        break;
      }
      // The card always comes up, even over another pill or an island that is
      // already open: its pill comes to the front, and the one you were on
      // comes back once you answer (Mac #117, #120).
      State.beginApproval(info);
      // The relay's short ack window closes in 800 ms; everything below this
      // line is synchronous, so the card really is up by the time it lands.
      if (requestId) void Bridge.approvalAck(requestId);
      offerToast();
      State.updateTask(agentId, view);
      // Any agent's card (Claude Code, Codex, Copilot CLI, Muse Code) comes up
      // the same way: beginApproval brought its pill to the front.
      island.alert(view);
      break;
    }

    default:
      break;
  }
  if (MID_TURN.has(name)) markBusy(agentId, sessionId);
  // The conversation's own title, read by the app from the transcript; the folder stays until there is one.
  const title = cleanTitle(payload.coucou_title);
  if (title) {
    const track = trackOf(agentId);
    if (track) track.title = title;
  }
  State.notify();
}

/** The tool a request for you was open on has run or failed: it no longer waits. */
function settleNeed(agentId: string, tool: string | undefined) {
  const track = trackOf(agentId);
  if (track && (!tool || track.needsTool === tool)) track.needsTool = null;
}
