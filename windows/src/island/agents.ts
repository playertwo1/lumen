// Agents other than Claude Code, as the island shows them. Ids, names and colours
// are PillCatalog.swift's (pill `agent_<id>`), so a pill looks the same on every
// platform.

export interface KnownAgent {
  name: string;
  color: string;
}

export const KNOWN_AGENTS: Record<string, KnownAgent> = {
  cursor: { name: "Cursor", color: "#C0C4CC" },
  antigravity: { name: "Antigravity", color: "#E879F9" },
  codex: { name: "Codex", color: "#2DD4BF" },
  gemini: { name: "Gemini CLI", color: "#8AB4F8" },
  copilot: { name: "Copilot CLI", color: "#818CF8" },
  muse: { name: "Muse Code", color: "#38BDF8" },
  opencode: { name: "OpenCode", color: "#4ADE80" },
  amp: { name: "Amp", color: "#F59E0B" },
  hermes: { name: "Hermes", color: "#C084FC" },
  "hermes-desktop": { name: "Hermes Desktop", color: "#C084FC" },
  grok: { name: "Grok", color: "#B8C5D6" },
  "grok-desktop": { name: "Grok", color: "#B8C5D6" },
  orca: { name: "Orca", color: "#FB923C" },
  "claude-desktop": { name: "Claude Desktop", color: "#D97757" },
};

/**
 * Agents whose permission requests get an Allow / Deny card, as on the Mac.
 * Must match `takes_decisions` in the relay (hook/src/reply.rs): any other
 * agent's request is handed straight back to its terminal.
 */
export const APPROVAL_AGENTS = new Set([
  "codex",
  "copilot",
  "muse",
  "claude-desktop",
  "opencode",
]);

/**
 * Antigravity has no permission request: Coucou itself turns a command it is about
 * to run into one, tagged with this kind, when Settings → Agents → Antigravity →
 * Approve commands from the notch is on (src-tauri/src/agy_approvals.rs). Its card
 * has Deny, Allow and Reply in terminal, as on the Mac.
 */
export const AGY_CARD_KIND = "agy_pre_tool";

/** Whether the island shows a card for this agent's permission request. */
export function takesCard(agent: string | null, kind: unknown): boolean {
  if (agent === null) return true; // Claude Code
  if (APPROVAL_AGENTS.has(agent)) return true;
  return agent === "antigravity" && kind === AGY_CARD_KIND;
}

/** Same rule as HookServer.validateAgent on macOS. "claude" is reserved. */
export function validateAgent(raw: string | undefined): string | null {
  if (!raw || raw.length > 24 || raw === "claude") return null;
  if (!/^[a-z0-9-]+$/.test(raw)) return null;
  return raw;
}

const FALLBACK_COLORS = ["#22C55E", "#EAB308", "#60A5FA", "#E879F9"];

export function agentColor(id: string): string {
  const known = KNOWN_AGENTS[id];
  if (known) return known.color;
  let h = 0;
  for (let i = 0; i < id.length; i++) {
    h = (Math.imul(31, h) + id.charCodeAt(i)) | 0;
  }
  return FALLBACK_COLORS[Math.abs(h) % FALLBACK_COLORS.length];
}

/** The `--account` tag of a T3 Code account (agy_t3.rs): letters, digits, `-` and `_`, up to 32. */
export function validateAccount(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 32)
    return null;
  return /^[A-Za-z0-9_-]+$/.test(raw) ? raw : null;
}

/** The pill label: the agent's own name when Coucou knows it, else its id. With an account: "Antigravity · conta-a". */
export function agentName(id: string, account?: string | null): string {
  const name = KNOWN_AGENTS[id]?.name ?? id;
  return account ? `${name} · ${account}` : name;
}
