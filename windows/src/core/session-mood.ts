// The four states of an agent session as its row shows them, with a small
// coloured dot and a label: who needs whom right now.
//
//   needs   (red)    a permission card, a question or a plan waits for you
//   asked   (orange) the turn ended and the agent's last words are a question
//   working (green)  a turn is running, a conversation is being compacted, or
//                    a background task the agent started is still going
//   done    (gray)   the turn ended and nothing is pending
//
// Pure rules, no DOM and no bridge: hooks.ts keeps the facts (SessionTrack) and
// this turns them into one of the four.

/** What the hooks have told us about a session, besides the pill's own state. */
export interface SessionTrack {
  /** The conversation's own title: Claude Code's (summary / ai-title) or Codex's thread_name. */
  title?: string | null;
  /** How the last turn ended: with a question to you, or plainly. Cleared when work starts again. */
  turnEnd?: "asked" | "done" | null;
  /** When the island saw that turn end (ms); cleared with `turnEnd`. */
  turnEndAt?: number | null;
  /** The tool a request for you is open on (permission, AskUserQuestion, ExitPlanMode). */
  needsTool?: string | null;
  /** The conversation is being compacted (PreCompact … PostCompact). */
  compacting?: boolean;
  /** Background tasks the agent started and has not heard back from. */
  backgroundTasks?: number;
  /** When the last of them started, so a task that never reports back does not hold the row for ever. */
  backgroundAt?: number;
}

export type SessionMood = "needs" | "asked" | "working" | "done";

export const MOOD_LABEL: Record<SessionMood, string> = {
  needs: "Precisa de você",
  asked: "Perguntou algo",
  working: "Trabalhando",
  done: "Terminou",
};

/** Tools that stop the turn until you answer, whether or not a permission asks for them. */
export const BLOCKING_TOOLS: ReadonlySet<string> = new Set([
  "AskUserQuestion",
  "ExitPlanMode",
]);

/** A background task that has not reported back in this long no longer counts as running. */
export const BACKGROUND_STALE_MS = 30 * 60_000;

const WORKING_STATES = new Set(["working", "thinking", "searching"]);

export interface MoodInput {
  /** The pill's state: working, thinking, approval, question, finished, idle, error… */
  state: string;
  /** A card of the island waits for you (permission or question). */
  waiting?: boolean;
  track?: SessionTrack | null;
  now?: number;
}

/** True while a background task the agent started is believed to be running. */
export function hasBackgroundWork(
  track: SessionTrack | null | undefined,
  now: number,
): boolean {
  return (
    !!track &&
    (track.backgroundTasks ?? 0) > 0 &&
    now - (track.backgroundAt ?? 0) < BACKGROUND_STALE_MS
  );
}

/** The session's state for its row; null when it has nothing to say (idle, error, rate limit). */
export function sessionMood(input: MoodInput): SessionMood | null {
  const { state, track } = input;
  const now = input.now ?? Date.now();
  if (
    input.waiting ||
    state === "approval" ||
    state === "question" ||
    track?.needsTool
  )
    return "needs";
  if (WORKING_STATES.has(state) || track?.compacting) return "working";
  if (state === "error" || state === "ratelimit") return null;
  if (state === "finished" || track?.turnEnd) {
    // The turn is over but the agent is still waiting on its own background task.
    if (hasBackgroundWork(track, now)) return "working";
    return track?.turnEnd === "asked" ? "asked" : "done";
  }
  if (hasBackgroundWork(track, now)) return "working";
  return null;
}

/** A Bash call that left a command running in the background. */
export function startsBackgroundTask(
  tool: string | undefined,
  input: Record<string, unknown> | undefined,
): boolean {
  return tool === "Bash" && input?.run_in_background === true;
}

/** The prompt Claude Code submits by itself when a background task reports back. */
export function isTaskNotification(prompt: string | undefined): boolean {
  return !!prompt && prompt.includes("<task-notification>");
}

/** A title as the row shows it: one line, trimmed, never absurdly long. */
export function cleanTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const one = raw.replace(/\s+/g, " ").trim();
  if (!one) return null;
  const chars = [...one];
  return chars.length > 80 ? `${chars.slice(0, 80).join("").trimEnd()}…` : one;
}
