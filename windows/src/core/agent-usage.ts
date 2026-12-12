export interface AgentUsageSession {
  date: string;
  project: string | null;
  model: string | null;
  tokens: number;
  costUsd: number | null;
}

/** Only explicit turn markers set a state ("active" while a started turn has no end); everything else stays "unknown". */
export type HistoryState =
  | "active"
  | "done"
  | "error"
  | "interrupted"
  | "unknown";

export interface HistorySession {
  sessionId: string;
  date: string;
  project: string | null;
  agent: string;
  state: HistoryState;
  /** Latest valid UTC instant read for the session, or null when none was readable. */
  lastActiveAt: string | null;
}

export interface AgentUsageSnapshot {
  sourceAvailable: boolean;
  partial: boolean;
  sessions: AgentUsageSession[];
  history: HistorySession[];
  daily: { date: string; tokens: number }[];
  projects: { project: string; tokens: number }[];
  costUsd: number | null;
}

export const HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const HISTORY_STATES: readonly HistoryState[] = [
  "active",
  "done",
  "error",
  "interrupted",
  "unknown",
];
/** Agents that have no durable local history yet; they are never listed as sessions or as zero. */
export const AGENTS_WITHOUT_HISTORY: readonly string[] = [
  "Claude",
  "Antigravity",
  "Hermes",
];

export function searchAgentHistory(
  sessions: HistorySession[],
  query: string,
): HistorySession[] {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return sessions;
  return sessions.filter((session) => {
    const fields = [session.agent, session.date, session.project ?? ""]
      .join(" ")
      .toLocaleLowerCase();
    return terms.every((term) => fields.includes(term));
  });
}

export interface HistoryFilter {
  query: string;
  /** "all" or an agent id such as "codex". */
  agent: string;
  state: HistoryState | "all";
  window: "day" | "all";
}

export const DEFAULT_HISTORY_FILTER: HistoryFilter = {
  query: "",
  agent: "all",
  state: "all",
  window: "day",
};

export interface HistoryResult {
  sessions: HistorySession[];
  /** Matching sessions kept out of the 24 h window: older than 24 h, or with no readable time. */
  hidden: number;
}

function instant(session: HistorySession): number | null {
  const ms = session.lastActiveAt ? Date.parse(session.lastActiveAt) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

/** Search, agent and state narrow the list together; the 24 h window never counts a missing time as recent. */
export function filterAgentHistory(
  sessions: HistorySession[],
  filter: HistoryFilter,
  now: number,
): HistoryResult {
  const narrowed = searchAgentHistory(sessions, filter.query).filter(
    (session) =>
      (filter.agent === "all" || session.agent === filter.agent) &&
      (filter.state === "all" || session.state === filter.state),
  );
  if (filter.window === "all") return { sessions: narrowed, hidden: 0 };
  const kept = narrowed.filter((session) => {
    const ms = instant(session);
    return ms !== null && now - ms <= HISTORY_WINDOW_MS;
  });
  return { sessions: kept, hidden: narrowed.length - kept.length };
}

/** Milliseconds until the first of these sessions leaves the 24 h window, or null when none has a readable time. */
export function nextHistoryExpiry(
  sessions: HistorySession[],
  now: number,
): number | null {
  let next: number | null = null;
  for (const session of sessions) {
    const ms = instant(session);
    if (ms === null) continue;
    const wait = Math.max(1, ms + HISTORY_WINDOW_MS - now + 1);
    next = next === null ? wait : Math.min(next, wait);
  }
  return next;
}

export interface HistoryGroup {
  /** The project folder name, or null for sessions whose project is not known. */
  project: string | null;
  sessions: HistorySession[];
}

function newestFirst(a: HistorySession, b: HistorySession): number {
  const x = instant(a);
  const y = instant(b);
  if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
  return y - x;
}

/** Groups by project, newest group first; inside a group the newest session first, undated last. */
export function groupAgentHistoryByProject(
  sessions: HistorySession[],
): HistoryGroup[] {
  const groups = new Map<string | null, HistorySession[]>();
  for (const session of sessions) {
    const list = groups.get(session.project) ?? [];
    list.push(session);
    groups.set(session.project, list);
  }
  return [...groups.entries()]
    .map(([project, list]) => ({
      project,
      sessions: [...list].sort(newestFirst),
    }))
    .sort(
      (a, b) =>
        newestFirst(a.sessions[0], b.sessions[0]) ||
        (a.project === null
          ? 1
          : b.project === null
            ? -1
            : a.project.localeCompare(b.project)),
    );
}

/** Invented rows displayed only in the isolated synthetic desktop. */
export function syntheticAgentUsage(now = Date.now()): AgentUsageSnapshot {
  return {
    sourceAvailable: true,
    partial: false,
    history: [
      {
        sessionId: "synthetic-session-garden",
        date: "2026-11-13",
        project: "Jardim",
        agent: "codex",
        state: "done",
        lastActiveAt: new Date(now - 2 * 3_600_000).toISOString(),
      },
      {
        sessionId: "synthetic-session-workshop",
        date: "2026-11-12",
        project: "Oficina",
        agent: "codex",
        state: "unknown",
        lastActiveAt: new Date(now - 30 * 3_600_000).toISOString(),
      },
    ],
    sessions: [
      {
        date: "2026-11-13",
        project: "Jardim",
        model: "synthetic-no-price",
        tokens: 150,
        costUsd: null,
      },
      {
        date: "2026-11-12",
        project: "Oficina",
        model: null,
        tokens: 80,
        costUsd: null,
      },
    ],
    daily: [
      { date: "2026-11-12", tokens: 80 },
      { date: "2026-11-13", tokens: 150 },
    ],
    projects: [
      { project: "Jardim", tokens: 150 },
      { project: "Oficina", tokens: 80 },
    ],
    costUsd: null,
  };
}
