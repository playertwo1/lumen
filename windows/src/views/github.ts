// The GitHub card once the pulse is in — DOM ports of GitHubPulseCardView,
// GitHubDetailView, GitHubPRRowView, GitHubRepoCIRowView and
// GitHubActivityDetailContent (IslandViewContent.swift). Sizes, colours and
// wording follow the Swift views; the logic lives in core/github.ts.
//
// Without a pulse (no token scope for it yet, or the first poll still to come)
// the card stays the stars + repositories overview in integrations.ts.

import { h, svg, dot } from "./dom";
import { ICONS } from "./icons";
import { Bridge } from "../core/bridge";
import {
  CI_COLORS,
  GH_STRINGS,
  GRID_GAP,
  GRID_SQUARE,
  GRID_WEEKS,
  activityHeader,
  actionsUrl,
  ciWord,
  contributionColor,
  formatCount,
  lastDays,
  lastWeeks,
  mainCISummary,
  myPRsValue,
  profileUrl,
  safeGitHubUrl,
  sectionTitle,
  shortRepo,
  weekColumn,
  worstCI,
  type ContributionDay,
  type GitHubActivity,
  type GitHubPR,
  type GitHubPulse,
  type GitHubRepoCI,
  type GitHubSection,
  type GitHubStats,
} from "../core/github";

const GITHUB_RED = "#F4505E";
export interface ForgeCardOptions {
  title: string;
  color: string;
  provider?: "github" | "gitlab" | "gitea";
  refreshId?: string;
  profileUrl?: string;
}
/** Each provider keeps its selected list across re-renders. */
const openSections = new Map<string, GitHubSection>();

function open(url: string, forge: ForgeCardOptions) {
  if (forge.provider === "gitlab") {
    void Bridge.openGitLabUrl(url);
    return;
  }
  if (forge.provider === "gitea") {
    void Bridge.openGiteaUrl(url);
    return;
  }
  const safe = safeGitHubUrl(url);
  if (safe) void Bridge.openUrl(safe);
}

/** Seven small squares: the last week of contributions. */
function miniRow(activity: GitHubActivity): HTMLElement {
  const row = h("span", { class: "gh-mini" });
  for (const day of lastDays(activity, 7)) {
    row.append(h("i", { style: `background:${contributionColor(day.level)}` }));
  }
  return row;
}

function statButton(
  icon: SVGSVGElement,
  color: string,
  label: string,
  value: string,
  onClick: () => void,
): HTMLElement {
  return h(
    "button",
    { class: "int-stat gh-stat", onclick: onClick },
    h("i", { class: "int-stat-icon", style: `color:${color}` }, icon),
    h("span", { class: "int-stat-label", text: label }),
    h("span", { class: "int-stat-value", text: value }),
  );
}

// ── Card ──────────────────────────────────────────────────────────────────────

export function githubPulseCard(
  pulse: GitHubPulse,
  stats: GitHubStats | null,
  activity: GitHubActivity | null,
  openDetail: () => void,
  options: ForgeCardOptions = { title: "GitHub", color: GITHUB_RED },
): HTMLElement {
  const forge = options;
  const show = (section: GitHubSection) => {
    openSections.set(forge.provider ?? "github", section);
    if (forge.refreshId) void Bridge.refreshIntegration(forge.refreshId);
    else
      void Bridge.githubRefresh(section === "activity" ? "activity" : "pulse");
    openDetail();
  };

  const head = h(
    "div",
    { class: "int-head" },
    dot(forge.color, 7),
    h("b", { text: forge.title }),
  );
  if (stats || activity) {
    const spark = h("button", {
      class: "gh-spark",
      onclick: () => show("activity"),
    });
    if (stats)
      spark.append(h("span", { text: `★ ${formatCount(stats.totalStars)}` }));
    if (activity) spark.append(miniRow(activity));
    head.append(spark);
  } else {
    head.append(h("span", { text: GH_STRINGS.overview }));
  }

  const prColor = CI_COLORS[worstCI(pulse.myPRs.map((p) => p.ci))];
  const reviews = pulse.toReview.length;
  const main = mainCISummary(pulse.mainCI);

  return h(
    "div",
    { class: "int-card" },
    head,
    h(
      "div",
      { class: "int-stats gh-rows" },
      statButton(
        svg(ICONS.pull, 10, { stroke: 2.2 }),
        prColor,
        GH_STRINGS.myPRs,
        myPRsValue(pulse.myPRs),
        () => show("myPRs"),
      ),
      statButton(
        svg(ICONS.eye, 10, { stroke: 2.2 }),
        reviews > 0 ? "#8AB4F8" : "#6B7079",
        GH_STRINGS.toReview,
        String(reviews),
        () => show("toReview"),
      ),
      statButton(
        svg(main.failing ? ICONS.octagonX : ICONS.seal, 10, { evenOdd: true }),
        main.color,
        GH_STRINGS.mainCI,
        main.value,
        () => show("mainCI"),
      ),
    ),
  );
}

// ── Detail: lists ─────────────────────────────────────────────────────────────

function backButton(title: string, onBack: () => void): HTMLElement {
  return h(
    "button",
    { class: "gh-back", onclick: onBack },
    svg(ICONS.chevronLeft, 9, { stroke: 2.6 }),
    h("span", { text: title }),
  );
}

function ciDot(ci: GitHubPR["ci"]): HTMLElement {
  const el = dot(CI_COLORS[ci], 5);
  if (ci === "unknown") el.style.opacity = "0";
  return el;
}

/** What each list row opens: its click, and Ctrl+O when it is highlighted. */
const rowOpens = new WeakMap<Element, () => void>();

function row(
  onOpen: () => void,
  ...children: (HTMLElement | null)[]
): HTMLElement {
  const el = h("button", { class: "gh-row", onclick: onOpen }, ...children);
  rowOpens.set(el, onOpen);
  return el;
}

function prRow(
  pr: GitHubPR,
  showCI: boolean,
  forge: ForgeCardOptions,
): HTMLElement {
  return row(
    () => open(pr.url, forge),
    showCI ? ciDot(pr.ci) : h("i", { class: "gh-gap" }),
    h("span", { class: "gh-ref", text: `${shortRepo(pr.repo)}#${pr.number}` }),
    h("span", { class: "gh-title", text: pr.title }),
    pr.isDraft
      ? h("span", { class: "gh-draft", text: GH_STRINGS.draft })
      : null,
  );
}

function repoRow(repo: GitHubRepoCI, forge: ForgeCardOptions): HTMLElement {
  const word = ciWord(repo.ci);
  return row(
    () =>
      open(
        forge.provider && forge.provider !== "github"
          ? repo.url
          : actionsUrl(repo.url),
        forge,
      ),
    ciDot(repo.ci),
    h("span", { class: "gh-ref", text: shortRepo(repo.repo) }),
    h("span", { class: "gh-title", text: repo.branch }),
    word
      ? h("span", {
          class: "gh-word",
          style: `color:${CI_COLORS[repo.ci]}`,
          text: word,
        })
      : null,
  );
}

// ── Keyboard: Ctrl+↓ Ctrl+↑ Ctrl+O (the Mac's cardSelection) ──────────────────

/** The rows of the GitHub list shown in `root`, top to bottom; none without one. */
export function listRows(root: HTMLElement): HTMLElement[] {
  const list = root.querySelector(".gh-list");
  return list ? (Array.from(list.children) as HTMLElement[]) : [];
}

/**
 * Highlights row `selection` and no other (GitHubPRRowView's `selected`).
 * `reveal`: the highlight just moved, so its row scrolls into the three the
 * list shows.
 */
export function highlightRow(
  rows: readonly HTMLElement[],
  selection: number | null,
  reveal: boolean,
) {
  rows.forEach((el, i) => {
    el.classList.toggle("selected", i === selection);
  });
  if (reveal && selection != null)
    rows[selection]?.scrollIntoView({ block: "nearest" });
}

/** Ctrl+O: does what a click on the row does. */
export function openRow(el: HTMLElement | undefined) {
  if (el) rowOpens.get(el)?.();
}

function listDetail(
  section: Exclude<GitHubSection, "activity">,
  pulse: GitHubPulse,
  onBack: () => void,
  forge: ForgeCardOptions,
): HTMLElement {
  const rows: HTMLElement[] =
    section === "mainCI"
      ? pulse.mainCI.map((repo) => repoRow(repo, forge))
      : (section === "myPRs" ? pulse.myPRs : pulse.toReview).map((pr) =>
          prRow(pr, section === "myPRs", forge),
        );
  const body =
    rows.length === 0
      ? h("div", { class: "gh-empty", text: GH_STRINGS.nothingHere })
      : h(
          "div",
          { class: rows.length > 3 ? "gh-list fade" : "gh-list" },
          ...rows,
        );

  return h(
    "div",
    { class: "int-card" },
    h(
      "div",
      { class: "gh-detail-head" },
      backButton(sectionTitle(section), onBack),
    ),
    body,
  );
}

// ── Detail: contribution grid ─────────────────────────────────────────────────

function activityDetail(
  activity: GitHubActivity | null,
  stats: GitHubStats | null,
  login: string,
  onBack: () => void,
  forge: ForgeCardOptions,
): HTMLElement {
  const right = h("button", {
    type: "button",
    class: "gh-head-right",
    "aria-live": "polite",
    "aria-atomic": "true",
    text: activityHeader(activity, stats, null),
    onclick: () => open(forge.profileUrl ?? profileUrl(login), forge),
  });

  const head = h(
    "div",
    { class: "gh-detail-head" },
    backButton(GH_STRINGS.activity, onBack),
  );
  if (activity) head.append(right);

  if (!activity) {
    return h(
      "div",
      { class: "int-card" },
      head,
      h("div", { class: "gh-empty", text: GH_STRINGS.loading }),
    );
  }

  interface GridSlot {
    col: number;
    row: number;
    day: ContributionDay;
    el: HTMLElement;
  }

  const columns: (GridSlot | null)[][] = [];
  const flatDays: GridSlot[] = [];

  const grid = h("div", {
    class: "gh-grid",
    tabindex: "0",
    role: "application",
    "aria-label": `${GH_STRINGS.activity}. Use arrow keys, Home, or End to inspect days.`,
  });

  const weeks = lastWeeks(activity, GRID_WEEKS);
  for (let col = 0; col < weeks.length; col++) {
    const column = h("div", { class: "gh-week" });
    const slots: (GridSlot | null)[] = [];
    const days = weekColumn(weeks[col]);
    for (let row = 0; row < days.length; row++) {
      const day = days[row];
      if (!day) {
        column.append(
          h("i", { class: "gh-cell empty", "aria-hidden": "true" }),
        );
        slots.push(null);
        continue;
      }
      const cell = h("span", {
        class: "gh-cell",
        "aria-hidden": "true",
        "data-col": String(col),
        "data-row": String(row),
        style: `background:${contributionColor(day.level)}`,
      });
      const slot: GridSlot = { col, row, day, el: cell };
      slots.push(slot);
      flatDays.push(slot);
      column.append(cell);
    }
    columns.push(slots);
    grid.append(column);
  }

  let active: GridSlot | null = null;
  let pinned: GridSlot | null = null;

  const setActive = (slot: GridSlot | null) => {
    if (active && active !== slot) {
      active.el.classList.remove("active");
    }
    active = slot;
    if (slot) {
      slot.el.classList.add("active");
      right.textContent = activityHeader(activity, stats, slot.day);
    } else {
      right.textContent = activityHeader(activity, stats, null);
    }
  };

  const stride = GRID_SQUARE + GRID_GAP;

  const slotAtPointer = (e: MouseEvent | PointerEvent): GridSlot | null => {
    const rect = grid.getBoundingClientRect();
    if (
      rect.width > 0 &&
      rect.height > 0 &&
      typeof e.clientX === "number" &&
      typeof e.clientY === "number"
    ) {
      const style =
        typeof getComputedStyle === "function" ? getComputedStyle(grid) : null;
      const padLeft = style ? parseFloat(style.paddingLeft) || 0 : 0;
      const padTop = style ? parseFloat(style.paddingTop) || 0 : 0;
      const x = e.clientX - rect.left - padLeft;
      const y = e.clientY - rect.top - padTop;
      if (x < 0 || y < 0) return null;
      const col = Math.floor(x / stride);
      const row = Math.floor(y / stride);
      if (col < 0 || col >= columns.length || row < 0 || row >= 7) return null;
      return columns[col][row] ?? null;
    }
    const target = e.target as HTMLElement | null;
    const rawCol = target?.getAttribute?.("data-col");
    const rawRow = target?.getAttribute?.("data-row");
    if (rawCol != null && rawRow != null) {
      const col = Number(rawCol);
      const row = Number(rawRow);
      if (
        Number.isInteger(col) &&
        Number.isInteger(row) &&
        col >= 0 &&
        col < columns.length &&
        row >= 0 &&
        row < 7
      ) {
        return columns[col][row] ?? null;
      }
    }
    return null;
  };

  const nearestInColumn = (col: number, targetRow: number): GridSlot | null => {
    const slots = columns[col];
    if (!slots) return null;
    if (slots[targetRow]) return slots[targetRow];
    let best: GridSlot | null = null;
    let bestDist = Infinity;
    for (const s of slots) {
      if (!s) continue;
      const d = Math.abs(s.row - targetRow);
      if (d < bestDist) {
        best = s;
        bestDist = d;
      }
    }
    return best;
  };

  grid.addEventListener("pointermove", (e) => {
    const slot = slotAtPointer(e);
    setActive(slot ?? pinned);
  });

  grid.addEventListener("pointerleave", () => {
    setActive(pinned);
  });

  grid.addEventListener("click", (e) => {
    const slot = slotAtPointer(e);
    if (!slot) return;
    if (pinned && pinned.day.date === slot.day.date) {
      pinned = null;
      setActive(null);
    } else {
      pinned = slot;
      setActive(slot);
    }
  });

  grid.addEventListener("focus", () => {
    if (flatDays.length === 0) return;
    setActive(active ?? pinned ?? flatDays[flatDays.length - 1]);
  });

  grid.addEventListener("blur", () => {
    setActive(pinned);
  });

  grid.addEventListener("keydown", (e) => {
    if (flatDays.length === 0) return;
    const cur = active ?? pinned ?? flatDays[flatDays.length - 1];
    let next: GridSlot | null = null;

    switch (e.key) {
      case "ArrowRight": {
        for (let c = cur.col + 1; c < columns.length; c++) {
          const candidate = nearestInColumn(c, cur.row);
          if (candidate) {
            next = candidate;
            break;
          }
        }
        next = next ?? cur;
        break;
      }
      case "ArrowLeft": {
        for (let c = cur.col - 1; c >= 0; c--) {
          const candidate = nearestInColumn(c, cur.row);
          if (candidate) {
            next = candidate;
            break;
          }
        }
        next = next ?? cur;
        break;
      }
      case "ArrowDown": {
        const idx = flatDays.indexOf(cur);
        next = flatDays[Math.min(flatDays.length - 1, idx + 1)];
        break;
      }
      case "ArrowUp": {
        const idx = flatDays.indexOf(cur);
        next = flatDays[Math.max(0, idx - 1)];
        break;
      }
      case "Home": {
        next = flatDays[0];
        break;
      }
      case "End": {
        next = flatDays[flatDays.length - 1];
        break;
      }
      case "Enter":
      case " ": {
        e.preventDefault();
        if (pinned && pinned.day.date === cur.day.date) {
          pinned = null;
          setActive(cur);
        } else {
          pinned = cur;
          setActive(cur);
        }
        return;
      }
      case "Escape": {
        e.preventDefault();
        pinned = null;
        setActive(null);
        return;
      }
      default:
        return;
    }

    e.preventDefault();
    setActive(next);
  });

  return h("div", { class: "int-card" }, head, grid);
}

export function githubDetail(
  pulse: GitHubPulse,
  stats: GitHubStats | null,
  activity: GitHubActivity | null,
  onBack: () => void,
  options: ForgeCardOptions = { title: "GitHub", color: GITHUB_RED },
): HTMLElement {
  const forge = options;
  const openSection = openSections.get(forge.provider ?? "github") ?? "myPRs";
  return openSection === "activity"
    ? activityDetail(activity, stats, pulse.login, onBack, forge)
    : listDetail(openSection, pulse, onBack, forge);
}
