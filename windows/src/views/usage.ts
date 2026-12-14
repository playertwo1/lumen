// Plan usage in the island: the Claude and Codex pills in the header and the
// card behind each. Same behaviour as ClaudePlanHeaderPill, ClaudePlanCardView
// and CodexPlanCardView on the Mac; the numbers and labels come from
// core/plan.ts.
//
// The pills sit in the header's right side, before the gear, on the overview
// only, Claude first. Clicking one puts its card in place of the overview's
// left card (clicking it again, or the other pill, closes or swaps it), and
// Mochi wears the plan's colour while it is open. It closes when the view, the
// mode or the focused pill changes.

import { Bridge } from "../core/bridge";
import {
  PLAN_TEXT,
  codexIsStale,
  dominantPct,
  parseAgyPlan,
  parseCodexPlan,
  pillLabel,
  planColor,
  type PlanUsage,
} from "../core/plan";
import {
  PlanThresholdTracker,
  restorePlanAlertState,
  type PlanProvider,
  type PlanThresholdAlert,
} from "../core/plan-alerts";
import { State } from "../core/state";
import { h } from "./dom";

/** The Claude pill is in the header: overview, turned on, relay in. */
export function claudePillVisible(): boolean {
  const s = State.settings;
  return State.view === "overview" && s.showPlanInNotch && s.planRelayInstalled;
}

/** The compact island's Claude plan gauge: compact mode, turned on, relay in. */
export function claudeCompactPillVisible(): boolean {
  const s = State.settings;
  return (
    State.mode === "compact" &&
    s.showPlanInCompactIsland &&
    s.planRelayInstalled
  );
}

/** The Codex pill is in the header: overview, turned on (nothing to install). */
export function codexPillVisible(): boolean {
  return State.view === "overview" && State.settings.showCodexPlanInNotch;
}

/** The Antigravity pill is in the header: overview, turned on (nothing to install). */
export function agyPillVisible(): boolean {
  return State.view === "overview" && State.settings.showAntigravityPlanInNotch;
}

/** A plan card is open and either of its pills (header or compact) is enabled. */
export function planCardOpen(): boolean {
  if (!State.showingPlanDetail) return false;
  if (State.planDetailIsAgy) return agyPillVisible();
  if (State.planDetailIsCodex) return codexPillVisible();
  const s = State.settings;
  return (
    State.view === "overview" &&
    (s.showPlanInNotch || s.showPlanInCompactIsland) &&
    s.planRelayInstalled
  );
}

const claudeColor = (now = Date.now()) =>
  planColor(dominantPct(State.planUsage, now));
const codexColor = (now = Date.now()) =>
  planColor(dominantPct(State.codexPlanUsage, now));
const agyColor = (now = Date.now()) =>
  planColor(dominantPct(State.agyPlanUsage, now));

/** The colour of the open card's plan, which Mochi wears while it is open. */
export function openPlanColor(): string {
  if (State.planDetailIsAgy) return agyColor();
  return State.planDetailIsCodex ? codexColor() : claudeColor();
}

/** Closes the plan card (view, mode or focus changed). */
export function closePlanCard(): void {
  State.showingPlanDetail = false;
}

// ── Avisos progressivos de cota (50%, 40%, 30%, 20%, 10% restantes) ───────────

const ALERT_STORE_KEY = "lumen.planThresholdAlerts.v1";
const BACKGROUND_POLL_MS = 180_000;

let alertTracker: PlanThresholdTracker | null = null;
let alertSink: ((alert: PlanThresholdAlert) => void) | null = null;
let pollTimer: number | null = null;

function readStoredAlertState(): string | null {
  try {
    return typeof window !== "undefined"
      ? (window.localStorage?.getItem(ALERT_STORE_KEY) ?? null)
      : null;
  } catch {
    return null;
  }
}

function writeStoredAlertState(tracker: PlanThresholdTracker): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage?.setItem(
        ALERT_STORE_KEY,
        JSON.stringify(tracker.snapshot()),
      );
    }
  } catch {
    // Armazenamento indisponível ou cheio: mantém em memória durante a sessão.
  }
}

function getTracker(): PlanThresholdTracker {
  if (!alertTracker) {
    alertTracker = new PlanThresholdTracker(
      restorePlanAlertState(readStoredAlertState()),
    );
  }
  return alertTracker;
}

export function registerPlanAlertSink(
  sink: ((alert: PlanThresholdAlert) => void) | null,
): void {
  alertSink = sink;
}

export function resetPlanAlertTrackerForTests(): void {
  alertTracker = new PlanThresholdTracker();
}

/** Horário de silêncio padrão (22h–7h) usado como fallback quando o broker Rust não responde. */
export function isDefaultQuietHour(nowMs: number): boolean {
  const hour = new Date(nowMs).getHours();
  return hour >= 22 || hour < 7;
}

export async function evaluateAndDispatchPlanAlerts(
  provider: PlanProvider,
  usage: PlanUsage | null | undefined,
  now = Date.now(),
): Promise<PlanThresholdAlert[]> {
  if (!State.settings.planThresholdAlerts || State.paused || !usage) return [];
  let quiet: boolean | null | undefined;
  try {
    quiet = await Bridge.proativoEmSilencio();
  } catch {
    quiet = undefined;
  }
  if (quiet === true || (quiet == null && isDefaultQuietHour(now))) {
    return [];
  }
  if (!State.settings.planThresholdAlerts || State.paused) return [];
  const tracker = getTracker();
  const alerts = tracker.evaluate(provider, usage, now);
  if (alerts.length === 0) return [];
  writeStoredAlertState(tracker);
  for (const alert of alerts) {
    // O broker Rust decide a superfície única: retorna `true` quando exibiu Toast (ex.: ilha
    // escondida ou em tela cheia), evitando disparo duplicado (Ilha + Toast ao mesmo tempo).
    const toastShown = await Bridge.planAlertToast(
      alert.provider,
      alert.windowKey,
      alert.toastTitle,
      alert.toastBody,
    );
    if (toastShown !== true && !State.paused) {
      alertSink?.(alert);
    }
  }
  return alerts;
}

/**
 * Atualiza Codex e Antigravity em segundo plano quando os avisos e os medidores estiverem ativos.
 * Um turno finalizado via hook (`Stop`) também aciona a leitura pelo `refreshPlanForAgent`.
 */
export function startPlanAlertPolling(): void {
  if (typeof window === "undefined" || pollTimer != null) return;
  const tick = () => {
    if (State.paused || !State.settings.planThresholdAlerts) return;
    if (State.settings.showCodexPlanInNotch) refreshCodexPlanUsage();
    if (State.settings.showAntigravityPlanInNotch) refreshAgyPlanUsage();
  };
  window.setTimeout(tick, 5000);
  pollTimer = window.setInterval(tick, BACKGROUND_POLL_MS);
}

export function refreshPlanForAgent(agentId: string): void {
  if (State.paused || !State.settings.planThresholdAlerts) return;
  if (agentId === "agent_codex") refreshCodexPlanUsage();
  else if (agentId === "agent_antigravity") refreshAgyPlanUsage();
}

// ── Claude numbers ────────────────────────────────────────────────────────────

const STORE_KEY = "coucou.claudePlanUsage";

/** New numbers from the status line; kept so they survive a restart, as on the Mac. */
export function setClaudePlanUsage(usage: PlanUsage): void {
  const prev = State.planUsage;
  const same =
    JSON.stringify([prev?.fiveHour, prev?.sevenDay]) ===
    JSON.stringify([usage.fiveHour, usage.sevenDay]);
  State.planUsage = usage;
  if (!same) {
    try {
      window.localStorage?.setItem(STORE_KEY, JSON.stringify(usage));
    } catch {
      // Storage off or full: the numbers just will not outlive this run.
    }
  }
  void evaluateAndDispatchPlanAlerts("claude", usage);
  // The relay calls in with every Claude Code update: a hidden island is only
  // woken when the numbers actually moved.
  if (!same || State.mode === "expanded") State.notify();
}

/** The last numbers seen, if any were kept. */
export function storedClaudePlanUsage(): string | null {
  try {
    return window.localStorage?.getItem(STORE_KEY) ?? null;
  } catch {
    return null;
  }
}

// ── Codex numbers ─────────────────────────────────────────────────────────────

let codexInFlight = false;

/**
 * Asks Codex again when the numbers are missing or older than a minute.
 * Called from the pill, the background quota monitor, or Codex turn completion,
 * and never while paused: `codex app-server` talks to Codex's own service.
 */
export function refreshCodexPlanUsage(): void {
  if (codexInFlight || State.paused || !codexIsStale(State.codexPlanUsage))
    return;
  codexInFlight = true;
  void Bridge.codexPlanUsage()
    .then((result) => {
      const usage = parseCodexPlan(result);
      if (usage) {
        State.codexPlanUsage = usage;
        void evaluateAndDispatchPlanAlerts("codex", usage);
        State.notify();
      }
    })
    .finally(() => {
      codexInFlight = false;
    });
}

// ── Antigravity numbers ───────────────────────────────────────────────────────

let agyInFlight = false;

/** Same rules as Codex's: stale answers only, never while paused. */
export function refreshAgyPlanUsage(): void {
  if (agyInFlight || State.paused || !codexIsStale(State.agyPlanUsage)) return;
  agyInFlight = true;
  void Bridge.agyPlanUsage()
    .then((result) => {
      const usage = parseAgyPlan(result);
      if (usage) {
        State.agyPlanUsage = usage;
        void evaluateAndDispatchPlanAlerts("agy", usage);
        State.notify();
      }
    })
    .finally(() => {
      agyInFlight = false;
    });
}

// ── Pill ──────────────────────────────────────────────────────────────────────

export interface PlanPill {
  el: HTMLElement;
  sync(): void;
}

export type PlanKind = "claude" | "codex" | "agy";

/** One pill: colour dot and label, lit while hovered or while its card is open. */
export function buildPlanPill(kind: PlanKind): PlanPill {
  const label = h("span", { class: "plan-pill-label" });
  const dotEl = h("i", { class: "plan-pill-dot" });
  const openKind = (): PlanKind =>
    State.planDetailIsAgy
      ? "agy"
      : State.planDetailIsCodex
        ? "codex"
        : "claude";
  const isOpen = () => State.showingPlanDetail && openKind() === kind;
  const el = h(
    "button",
    {
      class: "plan-pill",
      title:
        kind === "agy"
          ? PLAN_TEXT.agyPillTitle
          : kind === "codex"
            ? PLAN_TEXT.codexPillTitle
            : PLAN_TEXT.claudePillTitle,
      onclick: () => {
        const open = isOpen();
        State.planDetailIsCodex = kind === "codex";
        State.planDetailIsAgy = kind === "agy";
        State.showingPlanDetail = !open;
        if (kind === "codex") refreshCodexPlanUsage();
        if (kind === "agy") refreshAgyPlanUsage();
        State.notify();
      },
    },
    dotEl,
    label,
  );
  return {
    el,
    sync() {
      const color =
        kind === "agy"
          ? agyColor()
          : kind === "codex"
            ? codexColor()
            : claudeColor();
      el.style.setProperty("--plan", color);
      el.classList.toggle("active", isOpen());
      dotEl.style.background = color;
      label.textContent =
        kind === "agy"
          ? pillLabel("Antigravity", State.agyPlanUsage)
          : kind === "codex"
            ? pillLabel("Codex", State.codexPlanUsage)
            : pillLabel("Claude", State.planUsage);
    },
  };
}
