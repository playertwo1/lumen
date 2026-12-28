// Plan usage detail card (Claude, Codex, Antigravity) — lazy-loaded when a plan
// pill in the header or compact island is opened.

import {
  PLAN_TEXT,
  agyBucketOf,
  agyBucketView,
  agyGroupLabel,
  agyGroups,
  agySubtitle,
  claudeSubtitle,
  codexResetsLabel,
  codexSubtitle,
  dominantPct,
  effectivePct,
  planColor,
  resetLabel,
  type AgyGroup,
  type AgyWindowKey,
  type CodexPlanUsage,
  type PlanUsage,
  type PlanWindow,
} from "../core/plan";
import {
  quotaThresholdForRemaining,
  quotaThresholdStyle,
  remainingPctForWindow,
} from "../core/plan-alerts";
import { State } from "../core/state";
import { clear, dot, h, scrollableRegion, svg } from "./dom";
import { ICONS } from "./icons";
import { language } from "../i18n/runtime";
import { UsoHoje, forAgent, modelRowText, todayLine } from "../core/uso-hoje";

const claudeColor = (now = Date.now()) =>
  planColor(dominantPct(State.planUsage, now));
const codexColor = (now = Date.now()) =>
  planColor(dominantPct(State.codexPlanUsage, now));
const agyColor = (now = Date.now()) =>
  planColor(dominantPct(State.agyPlanUsage, now));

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
