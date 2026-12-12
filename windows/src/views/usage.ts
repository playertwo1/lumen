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
  agyBucketOf,
  agyBucketView,
  agyGroupLabel,
  agyGroups,
  agySubtitle,
  claudeSubtitle,
  codexIsStale,
  codexResetsLabel,
  codexSubtitle,
  dominantPct,
  effectivePct,
  parseAgyPlan,
  parseCodexPlan,
  pillLabel,
  planColor,
  resetLabel,
  type AgyGroup,
  type AgyWindowKey,
  type CodexPlanUsage,
  type PlanUsage,
  type PlanWindow,
} from "../core/plan";
import {
  PlanThresholdTracker,
  quotaThresholdForRemaining,
  quotaThresholdStyle,
  remainingPctForWindow,
  restorePlanAlertState,
  type PlanProvider,
  type PlanThresholdAlert,
} from "../core/plan-alerts";
import { State } from "../core/state";
import { clear, dot, h, scrollableRegion, svg } from "./dom";
import { ICONS } from "./icons";
import { language } from "../i18n/i18n";
import { UsoHoje, forAgent, modelRowText, todayLine } from "../core/uso-hoje";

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

export function evaluateAndDispatchPlanAlerts(
  provider: PlanProvider,
  usage: PlanUsage | null | undefined,
  now = Date.now(),
): PlanThresholdAlert[] {
  if (!State.settings.planThresholdAlerts || State.paused || !usage) return [];
  const tracker = getTracker();
  const alerts = tracker.evaluate(provider, usage, now);
  if (alerts.length === 0) return [];
  writeStoredAlertState(tracker);
  for (const alert of alerts) {
    alertSink?.(alert);
    void Bridge.planAlertToast(
      alert.provider,
      alert.windowKey,
      alert.toastTitle,
      alert.toastBody,
    );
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
  evaluateAndDispatchPlanAlerts("claude", usage);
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
        evaluateAndDispatchPlanAlerts("codex", usage);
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
        evaluateAndDispatchPlanAlerts("agy", usage);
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

// ── Card ──────────────────────────────────────────────────────────────────────

function gaugeRow(
  label: string,
  w: PlanWindow | undefined,
  weekly: boolean,
  now: number,
  noneText = PLAN_TEXT.none,
): HTMLElement {
  const row = h(
    "div",
    { class: "plan-row" },
    h("span", { class: "plan-label", text: label }),
  );
  if (!w) {
    row.append(h("span", { class: "plan-none", text: noneText }));
    return row;
  }
  const pct = effectivePct(w, now);
  const remaining = remainingPctForWindow(w, now);
  const threshold = quotaThresholdForRemaining(remaining);
  const barColor = threshold
    ? quotaThresholdStyle(threshold).color
    : planColor(pct);
  const fill = h("i", { class: "plan-fill" });
  fill.style.width = `${pct}%`;
  fill.style.background = barColor;
  row.title = `Restam ${Math.round(remaining)}% antes de zerar`;
  row.append(
    h("span", { class: "plan-bar" }, fill),
    h("span", { class: "plan-pct", text: `${Math.round(pct)}%` }),
    h(
      "span",
      { class: "plan-reset-icon" },
      svg(ICONS.arrowClockwise, 8, { stroke: 2.6 }),
    ),
    h("span", { class: "plan-reset", text: resetLabel(w, weekly, now) }),
  );
  return row;
}

const AGY_STATE_TEXT = {
  ok: PLAN_TEXT.none,
  waiting: PLAN_TEXT.agyWaiting,
  disabled: PLAN_TEXT.agyDisabled,
  unavailable: PLAN_TEXT.agyUnavailable,
};

/** One Antigravity group: its name (or "Grupo N"), then its 5-hour and weekly buckets as of `now`. */
function agyGroupSection(
  group: AgyGroup,
  index: number,
  now: number,
): HTMLElement {
  const row = (label: string, window: AgyWindowKey) => {
    const view = agyBucketView(agyBucketOf(group, window), now);
    return gaugeRow(
      label,
      view.window,
      window === "weekly",
      now,
      AGY_STATE_TEXT[view.state],
    );
  };
  const name = agyGroupLabel(group, index);
  return h(
    "div",
    { class: "plan-group" },
    h("span", { class: "plan-group-name", text: name, title: name }),
    row(PLAN_TEXT.fiveHours, "5h"),
    row(PLAN_TEXT.week, "weekly"),
  );
}

function head(color: string, title: string, subtitle: string): HTMLElement {
  return h(
    "div",
    { class: "plan-head" },
    dot(color, 7),
    h("span", { class: "plan-title", text: title }),
    h("span", { class: "plan-sub", text: subtitle }),
  );
}

/** The card that stands in for the overview's left card while a pill is open. */
export class PlanCard {
  readonly el = h("div", { class: "plan-card" });
  private key = "";
  /** O detalhe por modelo do gasto de hoje está aberto. */
  private showModels = false;

  /** Re-renders when the numbers change, or every 30 s for the countdowns. */
  sync(now = Date.now()) {
    const agy = State.planDetailIsAgy;
    const codex = State.planDetailIsCodex;
    const u = agy
      ? State.agyPlanUsage
      : codex
        ? State.codexPlanUsage
        : State.planUsage;
    // O gasto de hoje só é lido com o cartão aberto (e no máximo a cada 60 s); a leitura é incremental.
    if (!agy)
      void UsoHoje.load().then((changed) => {
        if (changed) State.notify();
      });
    const key = `${language()}|${agy ? "agy" : codex}|${JSON.stringify(u)}|${Math.floor(now / 30_000)}|${UsoHoje.loadedAt}|${this.showModels}`;
    if (key === this.key) return;
    this.key = key;
    clear(this.el);
    if (agy) this.drawAgy(State.agyPlanUsage, now);
    else if (codex) this.drawCodex(State.codexPlanUsage, now);
    else this.drawClaude(State.planUsage, now);
  }

  private drawClaude(u: PlanUsage | null, now: number) {
    this.el.append(
      head(claudeColor(now), PLAN_TEXT.claudeTitle, claudeSubtitle(u, now)),
      h(
        "div",
        { class: "plan-rows" },
        gaugeRow(PLAN_TEXT.fiveHours, u?.fiveHour, false, now),
        gaugeRow(PLAN_TEXT.week, u?.sevenDay, true, now),
      ),
      this.todayBlock("claude"),
    );
  }

  /** "Hoje: ~US$ X · N tokens", com o detalhe por modelo num clique. Estimativa pela tabela de preços do app. */
  private todayBlock(agent: "claude" | "codex"): HTMLElement {
    const box = h("div", { class: "plan-today" });
    const today = UsoHoje.today;
    if (!today) {
      if (UsoHoje.error)
        box.append(
          h("div", {
            class: "plan-today-note",
            text: "Gasto de hoje indisponível",
          }),
        );
      return box;
    }
    const usage = forAgent(today, agent);
    if (usage.totalTokens === 0) {
      box.append(
        h("div", {
          class: "plan-today-note",
          text: "Hoje: nenhum uso registrado",
        }),
      );
      return box;
    }
    box.append(
      h(
        "button",
        {
          class: "plan-today-line",
          "aria-expanded": String(this.showModels),
          title: `Estimativa pelos preços de lista de ${today.pricesFrom}; assinatura não paga por token`,
          onclick: () => {
            this.showModels = !this.showModels;
            State.notify();
          },
        },
        h("span", { text: todayLine(usage) }),
        h("span", { text: this.showModels ? "▴" : "▾" }),
      ),
    );
    if (this.showModels) {
      const rows = scrollableRegion(
        h("div", { class: "plan-today-models" }),
        "Uso por modelo hoje",
      );
      for (const row of usage.models) {
        const text = modelRowText(row);
        rows.append(
          h(
            "div",
            { class: "plan-today-row" },
            h("span", { text: text.name }),
            h("span", { text: text.value }),
          ),
        );
      }
      box.append(rows);
    }
    return box;
  }

  /** One section per group the CLI returned; the compact summary stays on the pill. */
  private drawAgy(u: PlanUsage | null, now: number) {
    const groups = agyGroups(u);
    this.el.append(
      head(agyColor(now), PLAN_TEXT.agyTitle, agySubtitle(u, now)),
      groups
        ? scrollableRegion(
            h(
              "div",
              { class: "plan-rows plan-groups" },
              ...groups.map((g, i) => agyGroupSection(g, i, now)),
            ),
            "Cotas por grupo",
          )
        : h(
            "div",
            { class: "plan-rows" },
            gaugeRow(PLAN_TEXT.fiveHours, u?.fiveHour, false, now),
            gaugeRow(PLAN_TEXT.week, u?.sevenDay, true, now),
          ),
    );
  }

  private drawCodex(u: CodexPlanUsage | null, now: number) {
    const rows = h("div", { class: "plan-rows" });
    // Codex plans without a 5-hour window show the week alone, as on the Mac.
    if (u?.fiveHour)
      rows.append(gaugeRow(PLAN_TEXT.fiveHours, u.fiveHour, false, now));
    rows.append(
      gaugeRow(PLAN_TEXT.week, u?.sevenDay, true, now),
      h(
        "div",
        { class: "plan-row" },
        h("span", { class: "plan-label", text: PLAN_TEXT.resets }),
        h("span", { class: "plan-credits", text: codexResetsLabel(u) }),
      ),
    );
    this.el.append(
      head(codexColor(now), PLAN_TEXT.codexTitle, codexSubtitle(u, now)),
      rows,
      this.todayBlock("codex"),
    );
  }
}
