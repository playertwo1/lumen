// Plan usage gauges — the logic of ClaudePlanGauge.swift and CodexPlanGauge.swift
// on the Mac, with no DOM so it can be tested on its own. The pills and cards
// that show it are in views/usage.ts.
//
// Claude: the numbers come from Claude Code's own status line (`rate_limits` in
// what it hands its status line command), through the relay. Pro and Max only.
// Codex: the numbers come from the Codex CLI itself (`codex app-server`,
// `account/rateLimits/read`, the source of Codex's /status), asked by the app
// when the pill shows. Nothing is read from any credentials, nothing is fetched
// by Coucou itself.
// Antigravity: the numbers come from its CLI (`agy -p /usage`), asked the same way.

export interface PlanWindow {
  /** 0–100, clamped. */
  usedPct: number;
  /** Epoch milliseconds. */
  resetsAt: number;
}

export interface PlanUsage {
  fiveHour?: PlanWindow;
  sevenDay?: PlanWindow;
  /** When the numbers arrived (epoch ms). */
  updatedAt: number;
}

export interface CodexPlanUsage extends PlanUsage {
  /** Free full resets available. */
  resetCredits?: number;
  /** Soonest expiry among the available ones (epoch ms). */
  resetCreditExpiresAt?: number;
  planType?: string;
}

import { dayMonth, t, weekdayShort } from "../i18n/runtime";

const DAY_MS = 86_400_000;

/** Every user-visible string of the gauges, in the current language (src/i18n). */
export const PLAN_TEXT = {
  get claudeTitle() {
    return t("Claude plan");
  },
  get codexTitle() {
    return t("Codex plan");
  },
  get claudePillTitle() {
    return t("Claude plan usage");
  },
  get codexPillTitle() {
    return t("Codex plan usage");
  },
  get agyTitle() {
    return t("Antigravity plan");
  },
  get agyPillTitle() {
    return t("Antigravity plan usage");
  },
  get askingAgy() {
    return t("Asking Antigravity…");
  },
  // Frases novas do fork: só em português (AGENTS.md, regras do fork).
  agyGroup: (n: number) => `Grupo ${n}`,
  agyWaiting: "Aguardando atualização",
  agyDisabled: "Não se aplica",
  agyUnavailable: "Indisponível",
  get waiting() {
    return t("Waiting for a response from Claude Code");
  },
  get askingCodex() {
    return t("Asking Codex…");
  },
  get justNow() {
    return t("just now");
  },
  minAgo: (n: number) => t("{n} min ago", { n }),
  hAgo: (n: number) => t("{n} h ago", { n }),
  get fiveHours() {
    return t("5 hours");
  },
  get week() {
    return t("Week");
  },
  get resets() {
    return t("Resets");
  },
  get resetting() {
    return t("Resetting…");
  },
  inHM: (h: number, m: number) => t("in {h} h {m}", { h, m }),
  inM: (m: number) => t("in {m} min", { m }),
  available: (n: number) => t("{n} available", { n }),
  until: (date: string) => t(" · until {date}", { date }),
  none: "—",
};

const isNum = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const asObj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

// ── Claude ────────────────────────────────────────────────────────────────────

function parseClaudeWindow(raw: unknown, now: number): PlanWindow | undefined {
  const w = asObj(raw);
  const pct = w?.used_percentage;
  const epoch = w?.resets_at;
  if (!isNum(pct) || !isNum(epoch)) return undefined;
  // Anything outside 0–200 is not a percentage; 100–200 is a plan over its limit, shown full.
  if (pct < 0 || pct > 200) return undefined;
  // resets_at is epoch seconds. A date more than 400 days away is milliseconds in disguise.
  if (epoch <= 0 || epoch * 1000 > now + 400 * DAY_MS) return undefined;
  return { usedPct: Math.min(100, pct), resetsAt: epoch * 1000 };
}

/** ClaudePlanGauge.parse: `rate_limits` of a status line call, or null when it holds neither window. */
export function parseClaudePlan(
  rateLimits: unknown,
  now = Date.now(),
): PlanUsage | null {
  const rl = asObj(rateLimits);
  const fiveHour = parseClaudeWindow(rl?.five_hour, now);
  const sevenDay = parseClaudeWindow(rl?.seven_day, now);
  if (!fiveHour && !sevenDay) return null;
  const usage: PlanUsage = { updatedAt: now };
  if (fiveHour) usage.fiveHour = fiveHour;
  if (sevenDay) usage.sevenDay = sevenDay;
  return usage;
}

// ── Codex ─────────────────────────────────────────────────────────────────────

/**
 * CodexPlanGauge.parse: the result of `account/rateLimits/read`. `primary` and
 * `secondary` are not tied to a window, so they are sorted by duration: a day or
 * less is the 5-hour window, anything else (or no duration) the week.
 */
export function parseCodexPlan(
  result: unknown,
  now = Date.now(),
): CodexPlanUsage | null {
  const r = asObj(result);
  const limits = asObj(r?.rateLimits);
  if (!limits) return null;
  const usage: CodexPlanUsage = { updatedAt: now };
  if (typeof limits.planType === "string" && limits.planType)
    usage.planType = limits.planType;
  for (const key of ["primary", "secondary"]) {
    const w = asObj(limits[key]);
    if (!w || !isNum(w.usedPercent) || !isNum(w.resetsAt)) continue;
    const window: PlanWindow = {
      usedPct: Math.min(100, Math.max(0, w.usedPercent)),
      resetsAt: w.resetsAt * 1000,
    };
    if (
      Number.isInteger(w.windowDurationMins) &&
      (w.windowDurationMins as number) <= 24 * 60
    ) {
      usage.fiveHour = window;
    } else {
      usage.sevenDay = window;
    }
  }
  const credits = asObj(r?.rateLimitResetCredits);
  if (credits) {
    if (Number.isInteger(credits.availableCount))
      usage.resetCredits = credits.availableCount as number;
    const expiries = (Array.isArray(credits.credits) ? credits.credits : [])
      .map(asObj)
      .flatMap((c) =>
        c?.status === "available" && isNum(c.expiresAt)
          ? [(c.expiresAt as number) * 1000]
          : [],
      );
    if (expiries.length) usage.resetCreditExpiresAt = Math.min(...expiries);
  }
  return usage.fiveHour || usage.sevenDay ? usage : null;
}

// ── Antigravity ───────────────────────────────────────────────────────────────

export type AgyWindowKey = "5h" | "weekly";

/**
 * One bucket of `agy /usage`. `usedPct` and `resetsAt` are there only when the CLI gave a
 * usable reading (a fraction and a reset date); a disabled bucket keeps whatever it carried.
 */
export interface AgyBucket {
  window: AgyWindowKey;
  disabled: boolean;
  usedPct?: number;
  resetsAt?: number;
}

/** A group of models that share one quota; `name` is absent when the CLI did not name it. */
export interface AgyGroup {
  name?: string;
  buckets: AgyBucket[];
}

/**
 * Antigravity's answer with every group kept. `fiveHour` and `sevenDay` are only the
 * compact summary as of `updatedAt`; read them at another time through `agyPlanAt`.
 */
export interface AgyPlanUsage extends PlanUsage {
  groups: AgyGroup[];
}

/** The groups of an Antigravity usage, or null for any other usage (Claude, Codex, a legacy snapshot). */
export const agyGroups = (
  u: PlanUsage | null | undefined,
): AgyGroup[] | null => {
  const groups = (u as Partial<AgyPlanUsage> | null | undefined)?.groups;
  return Array.isArray(groups) ? groups : null;
};

export type AgyBucketState = "ok" | "waiting" | "disabled" | "unavailable";

/**
 * What one bucket is worth at `now`: its window when valid; "waiting" once its reset has
 * passed with no new reading (the next reset is not guessed); "disabled" when the CLI says
 * the limit does not apply; "unavailable" when it is missing or unreadable (never 0 %).
 * A reset at exactly `now` has already happened, like `effectivePct`.
 */
export function agyBucketView(
  b: AgyBucket | undefined,
  now = Date.now(),
): { state: AgyBucketState; window?: PlanWindow } {
  if (!b) return { state: "unavailable" };
  if (b.disabled) return { state: "disabled" };
  if (!isNum(b.usedPct) || !isNum(b.resetsAt)) return { state: "unavailable" };
  if (b.resetsAt <= now) return { state: "waiting" };
  return { state: "ok", window: { usedPct: b.usedPct, resetsAt: b.resetsAt } };
}

/** The bucket of `window` in a group (the first one, should the CLI repeat it). */
export const agyBucketOf = (
  g: AgyGroup,
  window: AgyWindowKey,
): AgyBucket | undefined => g.buckets.find((b) => b.window === window);

/** The group's name, or a neutral "Grupo N": the model is never guessed. */
export const agyGroupLabel = (g: AgyGroup, index: number): string =>
  g.name || PLAN_TEXT.agyGroup(index + 1);

/**
 * The window the pill shows: states first (as of `now`), then the highest usage among the
 * valid buckets, so a window that rolled over cannot hide a group that is still spending.
 * On a tie the later reset wins (that bucket stays constrained longer), then the first group.
 */
function agyWindowAt(
  groups: AgyGroup[],
  window: AgyWindowKey,
  now: number,
): PlanWindow | undefined {
  let best: PlanWindow | undefined;
  for (const g of groups) {
    for (const b of g.buckets) {
      if (b.window !== window) continue;
      const w = agyBucketView(b, now).window;
      if (
        w &&
        (!best ||
          w.usedPct > best.usedPct ||
          (w.usedPct === best.usedPct && w.resetsAt > best.resetsAt))
      )
        best = w;
    }
  }
  return best;
}

/**
 * The compact summary of an Antigravity usage as of `now`, with the used percentage and the
 * reset of the same bucket. Anything that is not a per-group Antigravity usage comes back as is.
 */
export function agyPlanAt<T extends PlanUsage>(
  u: T | null | undefined,
  now = Date.now(),
): PlanUsage | null {
  if (!u) return null;
  const groups = agyGroups(u);
  if (!groups) return u;
  const summary: PlanUsage = { updatedAt: u.updatedAt };
  const fiveHour = agyWindowAt(groups, "5h", now);
  const sevenDay = agyWindowAt(groups, "weekly", now);
  if (fiveHour) summary.fiveHour = fiveHour;
  if (sevenDay) summary.sevenDay = sevenDay;
  return summary;
}

/**
 * The result of `agy /usage` (see agy_plan.rs): groups of models, each with 5-hour and weekly
 * buckets. Every group stays in the state so the summary can be worked out again at any time;
 * `null` when the answer is not structurally valid (the last numbers and their age then stay).
 */
export function parseAgyPlan(
  result: unknown,
  now = Date.now(),
): AgyPlanUsage | null {
  const raw = asObj(result)?.groups;
  if (!Array.isArray(raw)) return null;
  const groups: AgyGroup[] = [];
  for (const g of raw) {
    const obj = asObj(g);
    const buckets: AgyBucket[] = [];
    for (const rb of Array.isArray(obj?.buckets) ? obj.buckets : []) {
      const b = asObj(rb);
      const window =
        b?.window === "5h" ? "5h" : b?.window === "weekly" ? "weekly" : null;
      if (!b || !window) continue;
      const bucket: AgyBucket = { window, disabled: b.disabled === true };
      const resetsAt =
        typeof b.reset_time === "string" ? Date.parse(b.reset_time) : NaN;
      // A fraction outside 0..1 is not a reading: it stays unavailable instead of becoming 0 % or 100 %.
      if (
        isNum(b.remaining_fraction) &&
        b.remaining_fraction >= 0 &&
        b.remaining_fraction <= 1 &&
        Number.isFinite(resetsAt)
      ) {
        bucket.usedPct = Math.round((1 - b.remaining_fraction) * 100);
        bucket.resetsAt = resetsAt;
      }
      buckets.push(bucket);
    }
    if (!buckets.length) continue;
    const name = typeof obj?.name === "string" ? obj.name.trim() : "";
    groups.push(name ? { name, buckets } : { buckets });
  }
  // No group with a recognised 5 h or weekly bucket is not an answer (transport failure or
  // invalid response): null, so the last reading and its age stay. A well-formed answer whose
  // buckets are all disabled or unreadable is a fresh reading and shows those states.
  if (!groups.length) return null;
  const usage: AgyPlanUsage = { updatedAt: now, groups };
  const summary = agyPlanAt(usage, now);
  if (summary?.fiveHour) usage.fiveHour = summary.fiveHour;
  if (summary?.sevenDay) usage.sevenDay = summary.sevenDay;
  return usage;
}

// ── Shared ────────────────────────────────────────────────────────────────────

/** What to show for a window: 0 once its reset time has passed. */
export const effectivePct = (w: PlanWindow, now = Date.now()): number =>
  w.resetsAt <= now ? 0 : w.usedPct;

/**
 * The higher of the two effective percentages; null when there are no windows. An Antigravity
 * usage is first summarised as of `now` (agyPlanAt), so a group whose window rolled over
 * does not zero the groups still spending.
 */
export function dominantPct(
  u: PlanUsage | null | undefined,
  now = Date.now(),
): number | null {
  const at = agyPlanAt(u, now);
  const pcts = [at?.fiveHour, at?.sevenDay]
    .filter((w): w is PlanWindow => !!w)
    .map((w) => effectivePct(w, now));
  return pcts.length ? Math.max(...pcts) : null;
}

/** Green below 50 %, orange up to 80 %, red above, grey without data. */
export function planColor(pct: number | null): string {
  if (pct == null) return "#6B7079";
  if (pct < 50) return "#22C55E";
  if (pct < 80) return "#F59E0B";
  return "#F4505E";
}

/** "Claude 73%" / "Codex 12%" on the pill; "Claude —" while there are no numbers. */
export function pillLabel(
  name: "Claude" | "Codex" | "Antigravity",
  u: PlanUsage | null | undefined,
  now = Date.now(),
): string {
  const pct = dominantPct(u, now);
  return pct == null
    ? `${name} ${PLAN_TEXT.none}`
    : `${name} ${Math.round(pct)}%`;
}

/** "just now", "12 min ago", "3 h ago". */
export function ageLabel(updatedAt: number, now = Date.now()): string {
  const secs = (now - updatedAt) / 1000;
  if (secs < 60) return PLAN_TEXT.justNow;
  const mins = Math.floor(secs / 60);
  return mins < 60
    ? PLAN_TEXT.minAgo(mins)
    : PLAN_TEXT.hAgo(Math.floor(mins / 60));
}

/** "in 1 h 20" / "in 5 min" for the 5-hour window, "Mon 9:00" for the week. */
export function resetLabel(
  w: PlanWindow,
  weekly: boolean,
  now = Date.now(),
): string {
  const secs = (w.resetsAt - now) / 1000;
  if (secs <= 0) return PLAN_TEXT.resetting;
  if (weekly) {
    const d = new Date(w.resetsAt);
    return `${weekdayShort(d.getDay())} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  const hours = Math.floor(secs / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  return hours > 0 ? PLAN_TEXT.inHM(hours, mins) : PLAN_TEXT.inM(mins);
}

/** The Claude card's subtitle. */
export function claudeSubtitle(u: PlanUsage | null, now = Date.now()): string {
  return u ? ageLabel(u.updatedAt, now) : PLAN_TEXT.waiting;
}

/** The Codex card's subtitle: "plus · 3 min ago". */
export function codexSubtitle(
  u: CodexPlanUsage | null,
  now = Date.now(),
): string {
  if (!u) return PLAN_TEXT.askingCodex;
  return (u.planType ? `${u.planType} · ` : "") + ageLabel(u.updatedAt, now);
}

/** The Antigravity card's subtitle. */
export function agySubtitle(u: PlanUsage | null, now = Date.now()): string {
  return u ? ageLabel(u.updatedAt, now) : PLAN_TEXT.askingAgy;
}

/** "2 available · until Oct 9", or "—" when Codex said nothing about resets. */
export function codexResetsLabel(u: CodexPlanUsage | null): string {
  if (u?.resetCredits == null) return PLAN_TEXT.none;
  let text = PLAN_TEXT.available(u.resetCredits);
  if (u.resetCredits > 0 && u.resetCreditExpiresAt != null) {
    const d = new Date(u.resetCreditExpiresAt);
    text += PLAN_TEXT.until(dayMonth(d.getMonth(), d.getDate()));
  }
  return text;
}

/** How long a Codex answer stays good before the pill asks again (as on the Mac). */
export const CODEX_STALE_MS = 60_000;

/** True when the Codex numbers are missing or older than a minute. */
export const codexIsStale = (u: PlanUsage | null, now = Date.now()): boolean =>
  !u || now - u.updatedAt >= CODEX_STALE_MS;

/** A stored Claude usage, if it still looks like one (the last numbers survive a restart). */
export function restorePlanUsage(raw: string | null): PlanUsage | null {
  if (!raw) return null;
  try {
    const v = asObj(JSON.parse(raw));
    if (!v || !isNum(v.updatedAt)) return null;
    const win = (w: unknown): PlanWindow | undefined => {
      const o = asObj(w);
      return o &&
        isNum(o.usedPct) &&
        isNum(o.resetsAt) &&
        o.usedPct >= 0 &&
        o.usedPct <= 100
        ? { usedPct: o.usedPct, resetsAt: o.resetsAt }
        : undefined;
    };
    const usage: PlanUsage = { updatedAt: v.updatedAt };
    const fh = win(v.fiveHour);
    const sd = win(v.sevenDay);
    if (fh) usage.fiveHour = fh;
    if (sd) usage.sevenDay = sd;
    return fh || sd ? usage : null;
  } catch {
    return null;
  }
}
