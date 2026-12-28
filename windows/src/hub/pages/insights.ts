// Statistics: words, time saved, speed, dictations, the words of each day and
// the apps you dictate in. Port of FlowHubInsights.swift.

import { h, clear } from "../../views/dom";
import { redrawPreservingFocus } from "../../views/a11y";
import { t } from "../../i18n/runtime";
import { FlowBridge, type FlowStats, type Totals } from "../../core/flow";
import { Bridge } from "../../core/bridge";
import { liveBannerSlot } from "../../core/live-region";
import {
  AGENTS_WITHOUT_HISTORY,
  DEFAULT_HISTORY_FILTER,
  HISTORY_STATES,
  filterAgentHistory,
  groupAgentHistoryByProject,
  nextHistoryExpiry,
  type AgentUsageSnapshot,
  type HistoryFilter,
  type HistorySession,
  type HistoryState,
} from "../../core/agent-usage";
import type { HubContext } from "../shell";
import {
  button,
  cardHeading,
  divider,
  emptyState,
  number,
  row,
  sectionHeading,
  segmented,
  select,
  shortCount,
} from "../ui";

type Period = "week" | "month" | "all";

function duration(minutes: number): string {
  const m = Math.round(minutes);
  if (m >= 60)
    return t("{0} h {1}", {
      0: Math.floor(m / 60),
      1: String(m % 60).padStart(2, "0"),
    });
  return t("{0} min", { 0: m });
}

export async function insightsPage(page: HTMLElement, ctx: HubContext) {
  const [stats, agentUsage]: [FlowStats | null, AgentUsageSnapshot | null] =
    await Promise.all([FlowBridge.stats(), Bridge.agentUsageRead()] as const);
  let period: Period = "month";
  const body = h("div", { class: "hub-insights-body" });
  body.dataset.anchor = "flow.insights";
  const statsSection = h("div", { class: "hub-insights-stats" });
  const registerCleanup = (fn: () => void) => {
    if (ctx.addCleanup) {
      ctx.addCleanup(fn);
    } else {
      const prevLeave = ctx.onLeave;
      ctx.onLeave = () => {
        fn();
        prevLeave?.();
      };
    }
  };
  const picker = segmented<Period>(
    [
      ["week", t("Week")],
      ["month", t("Month")],
      ["all", t("All")],
    ],
    period,
    (p) => {
      period = p;
      draw();
    },
  );
  page.append(
    ctx.hero(
      "insights",
      t("Statistics"),
      t("What you dictated, how fast, and where."),
      [picker],
    ),
    body,
  );

  function stat(labelText: string, value: string, sub: string | null) {
    const el = h(
      "div",
      { class: "hub-stat" },
      h("div", { class: "label", text: labelText }),
      h("b", { text: value }),
    );
    if (sub) el.append(h("div", { class: "sub", text: sub }));
    return el;
  }

  function draw() {
    clear(statsSection);
    const totals: Totals = stats?.[period] ?? {
      words: 0,
      seconds: 0,
      dictations: 0,
      wordsPerMinute: 0,
      minutesSaved: 0,
    };
    statsSection.append(
      h(
        "div",
        { class: "hub-stat-row" },
        stat(t("Words dictated"), shortCount(totals.words), null),
        stat(
          t("Time saved"),
          duration(totals.minutesSaved),
          t("vs typing at 45 words/min"),
        ),
        stat(t("Speed"), number(totals.wordsPerMinute), t("words/min")),
        stat(t("Dictations"), number(totals.dictations), null),
      ),
    );

    // Words per day, the last 30 days (or 7).
    const days = (stats?.daily ?? []).slice(period === "week" ? -7 : -30);
    const max = Math.max(1, ...days.map(([, w]) => w));
    const totalWords = days.reduce(
      (sum, [, w]) => sum + (Number.isFinite(w) && w > 0 ? w : 0),
      0,
    );
    const peakWords = days.reduce(
      (best, [, w]) => (Number.isFinite(w) && w > best ? w : best),
      0,
    );
    const periodLabel =
      period === "week"
        ? t("Week")
        : period === "month"
          ? t("Month")
          : t("All");
    const chartLabel =
      days.length === 0 || totalWords === 0
        ? t("Words per day ({period}): no dictations recorded.", {
            period: periodLabel,
          })
        : t(
            "Words per day ({period}): {total} total words, peak {peak} in a day.",
            {
              period: periodLabel,
              total: number(totalWords),
              peak: number(peakWords),
            },
          );
    const isEmptyChart = days.length === 0 || totalWords === 0;
    const bars = h("div", {
      class: isEmptyChart ? "hub-bars is-empty" : "hub-bars",
      role: "img",
      "aria-label": chartLabel,
    });
    if (isEmptyChart) {
      bars.append(
        h(
          "div",
          { class: "hub-bars-empty", "aria-hidden": "true" },
          h("div", {
            class: "hub-bars-empty-title",
            text: t("No dictations in this period"),
          }),
          h("div", {
            class: "hub-bars-empty-detail",
            text: t("Dictate in an app and it shows here."),
          }),
        ),
      );
    } else {
      for (const [key, words] of days) {
        const bar = h("i", {
          class: words === 0 ? "zero" : "",
          title: `${key} · ${number(words)}`,
          "aria-hidden": "true",
        });
        bar.style.height = `${Math.max(words === 0 ? 0 : 3, (words / max) * 100)}%`;
        bars.append(bar);
      }
    }
    const axis = h("div", { class: "hub-axis", "aria-hidden": "true" });
    days.forEach(([key], i) => {
      if (i % (period === "week" ? 1 : 5) === 0 || i === days.length - 1)
        axis.append(h("span", { text: String(Number(key.split("-")[2])) }));
    });
    const chart = h(
      "div",
      { class: "hub-card" },
      sectionHeading(t("Words per day")),
      bars,
      ...(isEmptyChart ? [] : [axis]),
    );

    const apps = Object.entries(stats?.apps ?? {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
    const total = apps.reduce((s, [, w]) => s + w, 0);
    const appsCard = h(
      "div",
      { class: "hub-card" },
      sectionHeading(t("Where you dictate")),
    );
    if (apps.length === 0) {
      const emptyCard = emptyState(
        "Nenhum app registrado ainda",
        t("Dictate in an app and it shows here."),
        [
          button(
            "Abrir Ditado",
            () => ctx.navigate("dictation"),
            "primary",
            true,
          ),
        ],
      );
      emptyCard.classList.add("hub-state-compact");
      appsCard.append(emptyCard);
    } else {
      for (const [name, words] of apps) {
        const share = total > 0 ? words / total : 0;
        appsCard.append(
          h(
            "div",
            { class: "hub-app-bar" },
            h(
              "div",
              { class: "top" },
              h("b", { text: name }),
              h("span", { text: `${Math.round(share * 100)} %` }),
            ),
            h(
              "div",
              { class: "track" },
              h("i", { style: `width:${Math.max(2, share * 100)}%` }),
            ),
          ),
        );
      }
    }
    statsSection.append(h("div", { class: "hub-chart-row" }, chart, appsCard));
  }
  body.append(
    statsSection,
    agentUsageCard(agentUsage, () => ctx.navigate("agents"), registerCleanup),
    h("div", {
      class: "hub-note",
      text: t("Counted on this computer, never sent anywhere."),
    }),
  );
  draw();
}

export function agentUsageCard(
  usage: AgentUsageSnapshot | null,
  onOpenAgents?: () => void,
  registerCleanup?: (fn: () => void) => void,
): HTMLElement {
  const card = h(
    "div",
    { class: "hub-card hub-agent-usage-card" },
    sectionHeading(t("Agent usage")),
    h("div", { class: "hub-note", text: t("Cost unavailable") }),
  );
  if (usage?.partial)
    card.append(
      h("div", {
        class: "hub-note",
        text: t("Incomplete local history; totals may be missing."),
      }),
    );
  if (!usage?.sourceAvailable || usage.sessions.length === 0) {
    const emptyCard = emptyState(
      "Sem registros de uso",
      t("No Codex usage records found."),
      onOpenAgents
        ? [button("Configurar agentes", onOpenAgents, "primary", true)]
        : [],
    );
    emptyCard.classList.add("hub-state-compact");
    card.append(emptyCard);
  } else {
    const row = (label: string, value: string) =>
      h(
        "div",
        { class: "hub-app-bar" },
        h(
          "div",
          { class: "top" },
          h("b", { text: label }),
          h("span", { text: value }),
        ),
      );
    const daily = h(
      "div",
      { class: "hub-chart-row" },
      h(
        "div",
        { class: "hub-insights-sub" },
        cardHeading(t("By day")),
        ...usage.daily
          .slice(-7)
          .map((day) => row(day.date, number(day.tokens) + " " + t("Tokens"))),
      ),
      h(
        "div",
        { class: "hub-insights-sub" },
        cardHeading(t("By project")),
        ...usage.projects
          .slice(0, 8)
          .map((project) =>
            row(project.project, number(project.tokens) + " " + t("Tokens")),
          ),
      ),
    );
    const sessions = h(
      "div",
      { class: "hub-insights-sub" },
      cardHeading(t("Recent sessions")),
      ...usage.sessions
        .slice(0, 8)
        .map((session) =>
          row(
            session.date + " · " + (session.project ?? t("Unknown project")),
            number(session.tokens) +
              " " +
              t("Tokens") +
              " · " +
              t("Cost unavailable"),
          ),
        ),
    );
    card.append(
      divider(),
      daily,
      divider(),
      sessions,
      divider(),
      sessionHistoryCard(
        usage.history,
        (sessionId) => Bridge.openCodexSession(sessionId),
        undefined,
        undefined,
        registerCleanup,
      ),
    );
  }
  for (const agent of ["Claude", "Antigravity", "Hermes"]) {
    card.append(
      h(
        "div",
        { class: "hub-app-bar" },
        h(
          "div",
          { class: "top" },
          h("b", { text: agent }),
          h("span", { text: t("Unavailable") }),
        ),
      ),
    );
  }
  return card;
}

const STATE_LABELS: Record<HistoryState, () => string> = {
  active: () => t("Session in progress"),
  done: () => t("Session completed"),
  error: () => t("Ended with an error"),
  interrupted: () => t("Interrupted"),
  unknown: () => t("Unknown state"),
};

const AGENT_NAMES: Record<string, string> = { codex: "Codex" };

function sessionTime(session: HistorySession): string {
  const ms = session.lastActiveAt ? Date.parse(session.lastActiveAt) : NaN;
  if (!Number.isFinite(ms)) return t("Unknown time");
  return new Date(ms).toLocaleString([], {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function sessionHistoryCard(
  sessions: HistorySession[],
  onOpen: (sessionId: string) => Promise<boolean>,
  now: () => number = Date.now,
  timers: {
    set: (fn: () => void, ms: number) => unknown;
    clear: (id: unknown) => void;
  } = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  },
  registerCleanup?: (fn: () => void) => void,
): HTMLElement {
  const filter: HistoryFilter = { ...DEFAULT_HISTORY_FILTER };
  const search = h("input", {
    class: "hub-input",
    type: "search",
    placeholder: t("Search"),
    "aria-label": t("Search"),
  }) as HTMLInputElement;
  const controls = h("div", { class: "hub-session-history-controls" });
  const results = h("div", { class: "hub-session-history-results" });
  const status = liveBannerSlot({
    class: "hub-note",
    politeness: "assertive",
    hideWhenEmpty: true,
  });
  const card = h(
    "div",
    { class: "hub-card" },
    cardHeading(t("History")),
    search,
    controls,
    status.el,
    results,
  );

  function drawControls() {
    clear(controls);
    const agentOptions: [string, string][] = [
      ["all", t("All agents")],
      ...Object.entries(AGENT_NAMES),
      ...AGENTS_WITHOUT_HISTORY.map((name): [string, string] => [
        name.toLocaleLowerCase(),
        t("{agent} · no local history", { agent: name }),
      ]),
    ];
    const agent = select<string>(
      agentOptions,
      filter.agent,
      (value) => {
        filter.agent = value;
        draw();
      },
      t("Filter by agent"),
    );
    const stateOptions: [string, string][] = [
      ["all", t("All states")],
      ...HISTORY_STATES.map((state): [string, string] => [
        state,
        STATE_LABELS[state](),
      ]),
    ];
    const state = select<string>(
      stateOptions,
      filter.state,
      (value) => {
        filter.state = value as HistoryFilter["state"];
        draw();
      },
      t("Filter by state"),
    );
    const windowPicker = segmented<HistoryFilter["window"]>(
      [
        ["day", t("Last 24 h")],
        ["all", t("All time")],
      ],
      filter.window,
      (value) => {
        filter.window = value;
        draw();
      },
      t("Recent sessions"),
    );
    controls.append(
      agent,
      state,
      windowPicker,
      button(
        t("Clear filters"),
        () => {
          Object.assign(filter, DEFAULT_HISTORY_FILTER);
          search.value = "";
          drawControls();
          draw();
          search.focus();
        },
        "",
        true,
      ),
    );
  }

  let expiry: unknown = null;
  let disposed = false;
  let statusEpoch = 0;

  /** The 24 h window keeps moving while the card stays open: redraw when the next visible session expires. */
  function scheduleExpiry(visible: HistorySession[]) {
    if (disposed || filter.window !== "day") return;
    const wait = nextHistoryExpiry(visible, now());
    if (wait === null) return;
    expiry = timers.set(
      () => {
        expiry = null;
        if (
          disposed ||
          (card as { isConnected?: boolean }).isConnected === false
        )
          return;
        draw();
      },
      Math.min(wait, 2_147_483_647),
    );
  }

  function draw() {
    if (expiry !== null) timers.clear(expiry);
    expiry = null;
    if (disposed) return;
    statusEpoch += 1;
    status.clear();
    filter.query = search.value;
    const { sessions: matches, hidden } = filterAgentHistory(
      sessions,
      filter,
      now(),
    );
    redrawPreservingFocus(
      results,
      () => {
        if (matches.length === 0) {
          const noHistory = AGENTS_WITHOUT_HISTORY.find(
            (name) => name.toLocaleLowerCase() === filter.agent,
          );
          results.append(
            h("div", {
              class: "hub-note",
              text: noHistory
                ? t("{agent} has no local history on this computer.", {
                    agent: noHistory,
                  })
                : t("No sessions found."),
            }),
          );
        }
        for (const group of groupAgentHistoryByProject(matches)) {
          const project = group.project ?? t("Project not identified");
          const list = h(
            "div",
            {
              class: "hub-session-history-group",
              role: "group",
              "aria-label": project,
            },
            h("h4", {
              class: "hub-sub-heading",
              text: `${project} · ${group.sessions.length}`,
            }),
          );
          for (const session of group.sessions) {
            const openLabel = t("Open {name}", { name: project });
            const summary = `${sessionTime(session)} · ${STATE_LABELS[session.state]?.() ?? t("Unknown state")} · ${AGENT_NAMES[session.agent] ?? session.agent}`;
            const open = button(
              openLabel,
              () => {
                const epoch = ++statusEpoch;
                status.clear();
                open.disabled = true;
                void onOpen(session.sessionId)
                  .then((ok) => {
                    if (disposed || epoch !== statusEpoch) return;
                    if (ok) {
                      status.clear();
                    } else {
                      status.show(t("Could not open session."), {
                        force: true,
                      });
                    }
                  })
                  .catch(() => {
                    if (disposed || epoch !== statusEpoch) return;
                    status.show(t("Could not open session."), { force: true });
                  })
                  .finally(() => {
                    open.disabled = false;
                  });
              },
              "",
              true,
            );
            open.setAttribute(
              "data-focus-key",
              `session-open-${session.sessionId}`,
            );
            open.setAttribute("aria-label", `${openLabel} · ${summary}`);
            list.append(row(summary, null, open));
          }
          results.append(list);
        }
        if (hidden > 0) {
          results.append(
            h("div", {
              class: "hub-note",
              text: t(
                "Hidden sessions (older than 24 h or without a time): {count}. Choose All time to see them.",
                { count: hidden },
              ),
            }),
          );
        }
      },
      { fallback: search },
    );
    scheduleExpiry(matches);
  }
  search.addEventListener("input", draw);
  drawControls();
  draw();
  registerCleanup?.(() => {
    disposed = true;
    statusEpoch += 1;
    if (expiry !== null) {
      timers.clear(expiry);
      expiry = null;
    }
    search.removeEventListener("input", draw);
  });
  return card;
}
