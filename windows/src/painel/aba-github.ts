// A aba GitHub do painel grande: a lista em seções (Meus PRs, Para revisar, CI da main e as propostas
// dos ajudantes) à esquerda e o detalhe à direita. Sem GitHub conectado, um cartão que leva a Ajustes.
// Quem decide o que cada seção mostra é src/core/aba-github.ts; aqui só se desenha, com textContent.
// Os botões de publicar e de abrir PR são os da proposta (o `proposalDetail` do painel), com as mesmas
// confirmações; nada é publicado daqui por conta própria.

import { clear, h, scrollableRegion, svg } from "../views/dom";
import { wireMasterList } from "../views/a11y";
import { paneHead, sectionHeading } from "./acessibilidade";
import { alertBanner, resetBannerDedupe } from "../core/live-region";
import { ICONS } from "../views/icons";
import { Bridge } from "../core/bridge";
import type { IntegrationInfo } from "../core/state";
import type { Proposta } from "../core/ajudantes";
import {
  CI_COLORS,
  GH_STRINGS,
  activityHeader,
  contributionColor,
  contributionsLabel,
  dayLabel,
  formatCount,
  lastWeeks,
  safeGitHubUrl,
  shortRepo,
  weekColumn,
  type ContributionDay,
  type GitHubActivity,
  type GitHubPR,
  type GitHubPulse,
  type GitHubRepoCI,
  type GitHubStats,
} from "../core/github";
import {
  ciLine,
  filtrarRepos,
  filterGhSections,
  findGhItem,
  githubConnection,
  githubSections,
  ordenarRepos,
  prActionsLink,
  prById,
  prLink,
  profileLink,
  quando,
  repoActionsLink,
  repoByName,
  repoCloneCommand,
  repoInventoryKey,
  repoSubPageLink,
  reviewWord,
  type GhConnection,
  type GhItem,
  type GhSection,
  type GhView,
  type ReposEstado,
} from "../core/aba-github";
import type { InventarioGithub, RepoGithub } from "../core/github-conta";
import {
  FILTROS_PR,
  contagemDe,
  corChecks,
  filtrarPrs,
  prTriagemActionsLink,
  rotuloChecks,
  rotuloConflito,
  rotuloEstadoPr,
  rotuloFiltroPr,
  type FiltroPr,
  type IssueTriagem,
  type PrTriagem,
  type ReleaseTriagem,
  type Triagem,
  type TriagemAberta,
} from "../core/github-triagem";
import { t, tl } from "../i18n/runtime";
import { paneErrorView } from "./pane-error";

const SEARCH_PATH =
  "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 20 20";

export interface GitHubTabOptions {
  /** A integração do GitHub na ilha (`State.integrations["integration_github"]`). */
  info: IntegrationInfo | undefined;
  /** As propostas dos ajudantes (`AjudantesBridge.propostas`, lidas ao abrir o painel). */
  proposals: readonly Proposta[];
  /** O item escolhido ("pr:…", "repo:…", "prop:…"), ou `null` para a atividade. */
  selected: string | null;
  select(key: string | null): void;
  /** Texto atual da busca na lista do GitHub. */
  query?: string;
  onQuery?(query: string): void;
  /** Abre a página do GitHub em Configurações (o token fica lá, nunca na tela). */
  connect(): void;
  /** Tenta atualizar o pulso do GitHub novamente quando a leitura falhou. */
  retry(): void;
  /** O cartão de uma proposta, o mesmo de antes (texto, Publicar, Abrir PR em rascunho, Descartar). */
  proposalDetail(p: Proposta): HTMLElement[];
  /** "Copiar link" de um PR ou comando de clone: vai para a área de transferência e avisa. */
  copyLink(url: string, successMessage?: string): void;
  /** A vista da aba: a atividade (padrão) ou os repositórios da conta do `gh`. */
  view?: GhView;
  onView?(view: GhView): void;
  /** Os repositórios (a painel lê ao abrir a vista) e os favoritos locais. */
  repos?: ReposEstado;
  favoritos?: ReadonlySet<string>;
  onFavorito?(nome: string): void;
  /** Quando verdadeiro na vista Repositórios, mostra apenas os favoritos. */
  onlyFavorites?: boolean;
  onOnlyFavorites?(next: boolean): void;
  /** Lê os repositórios de novo (botão Atualizar da vista e da falha). */
  reloadRepos?(): void;
  /** A triagem aberta do repositório escolhido na vista (o painel lê ao apertar "Triagem"). */
  triagem?: TriagemAberta | null;
  onTriagem?(repo: string): void;
  onTriagemFechar?(): void;
  onTriagemFiltro?(filtro: FiltroPr): void;
  reloadTriagem?(): void;
}

/** Abre um link já checado pelo filtro de github.com; sem link, nada acontece. */
function open(url: string | null) {
  if (url) void Bridge.openUrl(url);
}

function empty(text: string): HTMLElement {
  return h("div", { class: "pn-empty", text });
}

function button(
  label: string,
  run: () => void,
  kind: "primary" | "plain" = "plain",
): HTMLElement {
  return h(
    "button",
    { type: "button", class: `pn-btn ${kind}`, onclick: run },
    h("span", { text: label }),
  );
}

function pane(
  title: string,
  icon: string,
  ...children: (HTMLElement | null)[]
): HTMLElement {
  const el = h("div", { class: "pn-pane pn-list" }, paneHead(title, icon));
  for (const c of children) if (c) el.append(c);
  return el;
}

/** O cartão do GitHub sem dados: conectar (leva a Ajustes), o erro dele, ou a primeira leitura. */
function connectionPane(conn: GhConnection, o: GitHubTabOptions): HTMLElement {
  const out = h(
    "div",
    { class: "pn-pane pn-detail pn-gh-detail" },
    h("h2", { class: "pn-title", text: "GitHub" }),
  );
  if (conn.kind === "connect") {
    out.append(
      h("div", {
        class: "pn-summary",
        text: t("Connect GitHub to see your PRs and CI"),
      }),
      h(
        "div",
        { class: "pn-actions" },
        button(t("Connect GitHub"), o.connect, "primary"),
      ),
    );
  } else if (conn.kind === "error") {
    out.append(
      paneErrorView({
        message: conn.text,
        onRetry: o.retry,
        dedupeKey: "painel-github-conn-err",
        secondary: {
          label: t("Settings"),
          onClick: o.connect,
        },
      }),
    );
  } else if (conn.kind === "loading") {
    resetBannerDedupe("painel-github-conn-err", "assertive");
    out.append(empty(GH_STRINGS.loading));
  }
  if (conn.kind === "connect") {
    resetBannerDedupe("painel-github-conn-err", "assertive");
  }
  return out;
}

/** Uma palavra do CI ou da revisão: a classe do estado do CI (com contraste AA), ou o tom neutro da revisão e do rascunho. */
function chip(
  text: string,
  tone: "ci" | "review" | "draft",
  ci?: GitHubPR["ci"],
): HTMLElement {
  const cls =
    tone === "ci" && ci ? `pn-gh-chip ci ci-${ci}` : `pn-gh-chip ${tone}`;
  return h("span", { class: cls, text });
}

/** Uma linha da lista: a bolinha da cor do CI, o título, a referência e os chips. */
function itemRow(
  item: GhItem,
  on: boolean,
  select: (key: string) => void,
): HTMLElement {
  const ciChip = item.chips.find((c) => c.tone === "ci");
  const dot = h("span", { class: "pn-dot" });
  if (ciChip?.ci) dot.style.background = CI_COLORS[ciChip.ci];
  const chips =
    item.chips.length > 0
      ? h(
          "div",
          { class: "pn-gh-chips" },
          ...item.chips.map((c) => chip(String(c.text), c.tone, c.ci)),
        )
      : null;
  return h(
    "button",
    {
      type: "button",
      class: on ? "pn-row on" : "pn-row",
      "aria-current": on ? "true" : undefined,
      "data-focus-key": `gh:row:${item.key}`,
      onclick: () => select(item.key),
    },
    dot,
    h(
      "div",
      { class: "pn-row-text" },
      h("div", { class: "pn-row-title", text: item.title }),
      h("div", { class: "pn-row-sub", text: item.sub }),
      chips,
    ),
  );
}

/** O título de uma seção com a contagem; sem itens, "Nada aqui" embaixo. */
function sectionBlock(
  section: GhSection,
  selected: string | null,
  select: (key: string) => void,
): HTMLElement[] {
  const head = sectionHeading(section.title, section.items.length);
  if (section.items.length === 0)
    return [
      head,
      h("div", {
        class: "pn-small pn-group-empty",
        text: GH_STRINGS.nothingHere,
      }),
    ];
  return [
    head,
    ...section.items.map((item) =>
      itemRow(item, item.key === selected, select),
    ),
  ];
}

/** Um ano de semanas: a grade ocupa a largura do painel (a API devolve no máximo esse tanto). */
const YEAR_WEEKS = 53;

/** O nome curto do mês de um dia "2026-01-05" (só no primeiro dia do mês, para o rótulo da coluna). */
function monthLabel(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m || Number(m[3]) > 7) return "";
  return new Date(Number(m[1]), Number(m[2]) - 1, 1)
    .toLocaleDateString("pt-BR", { month: "short" })
    .replace(".", "");
}

/**
 * A grade de contribuições do último ano, uma coluna por semana, esticada na largura do painel. Os
 * quadrados dividem a largura disponível e param em 14 px; o mês aparece em cima da semana em que começa.
 * Usa tabindex itinerante (roving tabindex) para manter um único ponto de Tab com navegação por setas,
 * Home, End, Enter, Espaço e Escape.
 */
function contributionGrid(
  activity: GitHubActivity,
  onSelectDay: (day: ContributionDay | null) => void,
): HTMLElement {
  interface GridSlot {
    col: number;
    row: number;
    day: ContributionDay;
    el: HTMLButtonElement;
  }

  const weeks = lastWeeks(activity, YEAR_WEEKS);
  const style = `--weeks:${weeks.length}`;
  const months = h("div", {
    class: "pn-grid-months",
    style,
    "aria-hidden": "true",
  });
  const grid = h("div", {
    class: "pn-grid",
    style,
    role: "group",
    "aria-label": `${GH_STRINGS.activity}. Use arrow keys, Home, or End to inspect days.`,
  });

  const columns: (GridSlot | null)[][] = [];
  const flatDays: GridSlot[] = [];

  for (let col = 0; col < weeks.length; col++) {
    const days = weekColumn(weeks[col]);
    const first = days.find((d) => d !== null);
    months.append(h("span", { text: first ? monthLabel(first.date) : "" }));
    const column = h("div", { class: "pn-grid-week" });
    const slots: (GridSlot | null)[] = [];
    for (let row = 0; row < days.length; row++) {
      const day = days[row];
      if (!day) {
        column.append(
          h("i", { class: "pn-grid-cell empty", "aria-hidden": "true" }),
        );
        slots.push(null);
        continue;
      }
      const label = `${dayLabel(day.date)} · ${contributionsLabel(day.count)}`;
      const cell = h("button", {
        type: "button",
        class: "pn-grid-cell",
        tabindex: "-1",
        style: `background:${contributionColor(day.level)}`,
        title: label,
        "aria-label": label,
        "aria-pressed": "false",
        "data-level": String(day.level),
        "data-focus-key": `gh:grid:${day.date}`,
      });
      const slot: GridSlot = { col, row, day, el: cell };
      slots.push(slot);
      flatDays.push(slot);
      column.append(cell);
    }
    columns.push(slots);
    grid.append(column);
  }

  let tabStop: GridSlot | null =
    flatDays.length > 0 ? flatDays[flatDays.length - 1] : null;
  if (tabStop) {
    tabStop.el.setAttribute("tabindex", "0");
  }

  let active: GridSlot | null = null;
  let pinned: GridSlot | null = null;

  const moveTabStop = (slot: GridSlot) => {
    if (tabStop && tabStop !== slot) {
      tabStop.el.setAttribute("tabindex", "-1");
    }
    tabStop = slot;
    slot.el.setAttribute("tabindex", "0");
  };

  const setPinned = (slot: GridSlot | null) => {
    if (pinned && pinned !== slot) {
      pinned.el.setAttribute("aria-pressed", "false");
    }
    pinned = slot;
    if (slot) {
      slot.el.setAttribute("aria-pressed", "true");
    }
  };

  const setActive = (slot: GridSlot | null) => {
    if (active && active !== slot) {
      active.el.classList.remove("active");
    }
    active = slot;
    if (slot) {
      slot.el.classList.add("active");
      onSelectDay(slot.day);
    } else {
      onSelectDay(null);
    }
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

  for (const slot of flatDays) {
    slot.el.addEventListener("pointerenter", () => {
      setActive(slot);
    });
    slot.el.addEventListener("click", () => {
      moveTabStop(slot);
      if (pinned && pinned.day.date === slot.day.date) {
        setPinned(null);
        setActive(null);
      } else {
        setPinned(slot);
        setActive(slot);
      }
    });
    slot.el.addEventListener("focus", () => {
      moveTabStop(slot);
      setActive(slot);
    });
    slot.el.addEventListener("blur", () => {
      setActive(pinned);
    });
  }

  grid.addEventListener("pointerleave", () => {
    setActive(pinned);
  });

  grid.addEventListener("keydown", (e) => {
    if (flatDays.length === 0) return;
    const cur =
      flatDays.find((s) => s.el === e.target) ??
      active ??
      pinned ??
      tabStop ??
      flatDays[flatDays.length - 1];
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
        moveTabStop(cur);
        if (pinned && pinned.day.date === cur.day.date) {
          setPinned(null);
          setActive(cur);
        } else {
          setPinned(cur);
          setActive(cur);
        }
        return;
      }
      case "Escape": {
        if (!pinned && !active) return;
        e.preventDefault();
        e.stopPropagation();
        setPinned(null);
        setActive(null);
        return;
      }
      default:
        return;
    }

    e.preventDefault();
    moveTabStop(next);
    setActive(next);
    next.el.focus();
  });

  return h("div", { class: "pn-grid-wrap" }, months, grid);
}

/** O painel "Sua atividade": a grade, os números e o login com o link para o perfil. Sem item escolhido. */
function activityDetail(
  pulse: GitHubPulse,
  stats: GitHubStats | null,
  activity: GitHubActivity | null,
): HTMLElement[] {
  const out: HTMLElement[] = [
    h("h2", { class: "pn-title", text: t("Your activity") }),
  ];
  const numbers = h("div", { class: "pn-gh-numbers" });
  if (stats) {
    numbers.append(
      h(
        "div",
        { class: "pn-gh-number" },
        h("span", { class: "pn-small", text: GH_STRINGS.totalStars }),
        h("b", { text: formatCount(stats.totalStars) }),
      ),
      h(
        "div",
        { class: "pn-gh-number" },
        h("span", { class: "pn-small", text: GH_STRINGS.repositories }),
        h("b", { text: String(stats.totalRepos) }),
      ),
    );
  }
  out.push(numbers);
  // O perfil fica logo abaixo dos números (não no fim do painel), para não cair fora da tela em 150 % de escala.
  const link = profileLink(pulse.login);
  const profileLabel = pulse.login
    ? `${pulse.login} · ${t("Profile on GitHub")}`
    : t("Profile on GitHub");
  out.push(
    h(
      "div",
      { class: "pn-gh-profile" },
      button(profileLabel, () => open(link)),
    ),
  );
  if (activity) {
    const readout = h("div", {
      class: "pn-small pn-grid-readout",
      "aria-live": "polite",
      "aria-atomic": "true",
      text: activityHeader(activity, stats, null),
    });
    out.push(
      readout,
      contributionGrid(activity, (day) => {
        readout.textContent = activityHeader(activity, stats, day);
      }),
    );
  } else {
    out.push(empty(GH_STRINGS.loading));
  }
  return out;
}

/** O detalhe de um PR: título, repositório, CI e revisão em palavras, e os botões de abrir, de Actions e de copiar o link. */
function prDetail(
  pr: GitHubPR,
  copyLink: (url: string) => void,
  showActivity: () => void,
): HTMLElement[] {
  const out: HTMLElement[] = [
    h(
      "div",
      { class: "pn-gh-detail-head" },
      h("h2", { class: "pn-title", text: pr.title }),
      button(t("See activity"), showActivity),
    ),
    h("div", { class: "pn-sub", text: `${shortRepo(pr.repo)}#${pr.number}` }),
    h("div", { class: "pn-small", text: ciLine(pr.ci) }),
  ];
  const review = reviewWord(pr.review);
  if (review) out.push(h("div", { class: "pn-small", text: review }));
  if (pr.isDraft)
    out.push(h("div", { class: "pn-small", text: GH_STRINGS.draft }));
  const buttons = [
    button(t("Open on GitHub"), () => open(prLink(pr)), "primary"),
  ];
  // Um CI vermelho explica-se nas Actions do repositório.
  if (pr.ci === "failure")
    buttons.push(button(t("See Actions"), () => open(prActionsLink(pr))));
  // O quadro do Hub tem todas as PRs (também as de bots) e o pedido ao agente.
  buttons.push(
    button(
      t("Ask an agent"),
      () => void Bridge.openSettingsWindow("ajudantes"),
    ),
    button(t("Copy link"), () => {
      const link = prLink(pr);
      if (link) copyLink(link);
    }),
  );
  out.push(h("div", { class: "pn-actions" }, ...buttons));
  return out;
}

/** O detalhe de um repositório do CI da main: o estado do CI, "Abrir Actions" e o vigia de CI (página Vigia do Hub). */
function repoDetail(
  repo: GitHubRepoCI,
  showActivity: () => void,
): HTMLElement[] {
  return [
    h(
      "div",
      { class: "pn-gh-detail-head" },
      h("h2", { class: "pn-title", text: shortRepo(repo.repo) }),
      button(t("See activity"), showActivity),
    ),
    h("div", { class: "pn-sub", text: repo.branch }),
    h("div", { class: "pn-small", text: ciLine(repo.ci) }),
    h(
      "div",
      { class: "pn-actions" },
      button(t("Open Actions"), () => open(repoActionsLink(repo)), "primary"),
      button(
        t("Alert when CI fails"),
        () => void Bridge.openSettingsWindow("vigia"),
      ),
    ),
  ];
}

/** As duas vistas da aba como botões de apertar (aria-pressed). Sem `onView`, a aba não tem o seletor. */
function viewToggle(o: GitHubTabOptions): HTMLElement | null {
  if (!o.onView) return null;
  const atual = o.view ?? "atividade";
  const opcao = (view: GhView, label: string) =>
    h("button", {
      type: "button",
      class: view === atual ? "pn-btn primary" : "pn-btn plain",
      "aria-pressed": String(view === atual),
      "data-focus-key": `gh:view:${view}`,
      text: label,
      onclick: () => o.onView?.(view),
    });
  return h(
    "div",
    { class: "pn-gh-toolbar pn-gh-views" },
    opcao("atividade", t("Activity")),
    opcao("repositorios", t("Repositories")),
  );
}

/** Uma linha de repositório: selecionável, com estrela de favorito, nome, atualização e ações compactas. */
function repoRow(
  r: RepoGithub,
  fav: boolean,
  o: GitHubTabOptions,
): HTMLElement {
  const link = safeGitHubUrl(r.url);
  const key = repoInventoryKey(r.nameWithOwner);
  const active = o.triagem
    ? o.triagem.repo === r.nameWithOwner
    : o.selected === key;
  const starBtn = h("button", {
    type: "button",
    class: "pn-btn plain",
    "aria-pressed": String(fav),
    "aria-label": `${fav ? t("Unfavorite") : t("Favorite")}: ${r.nameWithOwner}`,
    "data-focus-key": `gh:fav:${r.nameWithOwner}`,
    text: fav ? "★" : "☆",
    onclick: () => o.onFavorito?.(r.nameWithOwner),
  });
  const actions = h("div", { class: "pn-repo-actions" }, starBtn);
  if (o.onTriagem)
    actions.append(
      h("button", {
        type: "button",
        class: "pn-btn plain",
        "aria-label": `${t("Triage")}: ${r.nameWithOwner}`,
        "data-focus-key": `gh:triage:${r.nameWithOwner}`,
        text: t("Triage"),
        onclick: () => o.onTriagem?.(r.nameWithOwner),
      }),
    );
  if (link)
    actions.append(
      h("button", {
        type: "button",
        class: "pn-btn plain",
        "aria-label": `${t("Open on GitHub")}: ${r.nameWithOwner}`,
        "data-focus-key": `gh:open:${r.nameWithOwner}`,
        text: t("Open on GitHub"),
        onclick: () => open(link),
      }),
    );
  const selectBtn = h(
    "button",
    {
      type: "button",
      class: "pn-repo-select pn-row-text",
      "data-focus-key": `gh:repo:${r.nameWithOwner}`,
      ...(active ? { "aria-current": "true" } : {}),
      onclick: () => o.select(key),
    },
    h("span", {
      class: "pn-row-title",
      title: r.nameWithOwner,
      text: r.nameWithOwner,
    }),
    h("span", {
      class: "pn-row-sub",
      text: t("Updated {when}", { when: quando(r.updatedAt) }),
    }),
  );
  return h(
    "div",
    {
      class: active ? "pn-row pn-repo-row on" : "pn-row pn-repo-row",
    },
    selectBtn,
    actions,
  );
}

/** Ações rápidas de um repositório (Abrir, subpáginas, copiar link/clone) para o painel de detalhe. */
function repoQuickActions(
  r: RepoGithub,
  o: GitHubTabOptions,
): HTMLElement | null {
  const link = safeGitHubUrl(r.url);
  if (!link) return null;
  const cloneCmd = repoCloneCommand(r.url);
  const subPages: readonly [
    "pulls" | "issues" | "actions" | "releases",
    string,
  ][] = [
    ["pulls", "Pull Requests"],
    ["issues", "Issues"],
    ["actions", "Actions"],
    ["releases", "Releases"],
  ];
  const bar = h(
    "div",
    { class: "pn-gh-quick-actions" },
    keyedButton(
      t("Open on GitHub"),
      `gh:detail:open:${r.nameWithOwner}`,
      () => open(link),
      "primary",
    ),
  );
  const openBtn = bar.children[0] as HTMLElement | undefined;
  openBtn?.setAttribute(
    "aria-label",
    `${t("Open on GitHub")}: ${r.nameWithOwner}`,
  );
  bar.append(
    keyedButton(t("Copy link"), `gh:detail:copy-link:${r.nameWithOwner}`, () =>
      o.copyLink(link),
    ),
  );
  if (cloneCmd) {
    bar.append(
      keyedButton(
        t("Copy clone command"),
        `gh:detail:copy-clone:${r.nameWithOwner}`,
        () => o.copyLink(cloneCmd, t("Clone command copied")),
      ),
    );
  }
  for (const [section, label] of subPages) {
    const subLink = repoSubPageLink(r.url, section);
    if (!subLink) continue;
    const btn = keyedButton(
      label,
      `gh:detail:${section}:${r.nameWithOwner}`,
      () => open(subLink),
    );
    btn.setAttribute("aria-label", `${label}: ${r.nameWithOwner}`);
    bar.append(btn);
  }
  return bar;
}

/** Um botão com chave de foco: a tela o acha de novo depois de desenhar, e o foco fica onde estava. */
function keyedButton(
  label: string,
  key: string,
  run: () => void,
  kind: "primary" | "plain" = "plain",
): HTMLButtonElement {
  const el = button(label, run, kind) as HTMLButtonElement;
  el.setAttribute("data-focus-key", key);
  return el;
}

/** Uma PR da triagem: título, número e autor, o estado escrito, o CI, a revisão, o conflito e a data. */
function prTriagemRow(
  p: PrTriagem,
  copyLink: (url: string) => void,
): HTMLElement {
  const link = safeGitHubUrl(p.url);
  const actionsLink = p.checks === "vermelho" ? prTriagemActionsLink(p) : null;
  const chips: HTMLElement[] = [
    chip(rotuloEstadoPr(p.estado), "draft"),
    chip(rotuloChecks(p.checks), "ci", corChecks(p.checks)),
    chip(reviewWord(p.revisao) ?? t("No review yet"), "review"),
  ];
  if (p.estado === "aberta" || p.estado === "rascunho")
    chips.push(chip(rotuloConflito(p.conflito), "review"));
  chips.push(chip(t("Created {when}", { when: quando(p.criadaEm) }), "draft"));
  const row = h(
    "div",
    { class: "pn-row pn-gh-triage-row" },
    h(
      "div",
      { class: "pn-row-text" },
      h("div", { class: "pn-row-title", title: p.title, text: p.title }),
      h("div", {
        class: "pn-row-sub",
        text: [`#${p.number}`, p.autor].filter(Boolean).join(" · "),
      }),
      h("div", { class: "pn-gh-chips" }, ...chips),
    ),
  );
  if (link) {
    const openBtn = keyedButton(
      t("Open on GitHub"),
      `gh:triage:pr:${p.number}`,
      () => open(link),
    );
    openBtn.setAttribute(
      "aria-label",
      `${t("Open on GitHub")}: PR #${p.number}`,
    );
    row.append(openBtn);
  }
  if (actionsLink)
    row.append(
      keyedButton(t("See Actions"), `gh:triage:pr:${p.number}:actions`, () =>
        open(actionsLink),
      ),
    );
  row.append(
    keyedButton(
      t("Ask an agent"),
      `gh:triage:pr:${p.number}:agent`,
      () => void Bridge.openSettingsWindow("ajudantes"),
    ),
  );
  if (link)
    row.append(
      keyedButton(t("Copy link"), `gh:triage:pr:${p.number}:copy`, () =>
        copyLink(link),
      ),
    );
  return row;
}

/** Uma issue aberta da triagem: título, número, autor e a data de criação. */
function issueTriagemRow(
  i: IssueTriagem,
  copyLink: (url: string) => void,
): HTMLElement {
  const link = safeGitHubUrl(i.url);
  const row = h(
    "div",
    { class: "pn-row pn-gh-triage-row" },
    h(
      "div",
      { class: "pn-row-text" },
      h("div", { class: "pn-row-title", title: i.title, text: i.title }),
      h("div", {
        class: "pn-row-sub",
        text: [`#${i.number}`, i.autor].filter(Boolean).join(" · "),
      }),
      h(
        "div",
        { class: "pn-gh-chips" },
        chip(t("Created {when}", { when: quando(i.criadaEm) }), "draft"),
      ),
    ),
  );
  if (link) {
    const openBtn = keyedButton(
      t("Open on GitHub"),
      `gh:triage:issue:${i.number}`,
      () => open(link),
    );
    openBtn.setAttribute(
      "aria-label",
      `${t("Open on GitHub")}: Issue #${i.number}`,
    );
    row.append(
      openBtn,
      keyedButton(t("Copy link"), `gh:triage:issue:${i.number}:copy`, () =>
        copyLink(link),
      ),
    );
  }
  return row;
}

/** A última release do repositório, ou "Sem release". */
function releaseTriagem(r: ReleaseTriagem | null): HTMLElement[] {
  if (!r) return [empty(t("No release"))];
  const link = safeGitHubUrl(r.url);
  const row = h(
    "div",
    { class: "pn-row pn-gh-triage-row" },
    h(
      "div",
      { class: "pn-row-text" },
      h("div", { class: "pn-row-title", title: r.nome, text: r.nome }),
      h("div", {
        class: "pn-row-sub",
        text: t("Published {when}", { when: quando(r.publicadaEm) }),
      }),
    ),
  );
  if (link) {
    const openBtn = keyedButton(t("Open on GitHub"), "gh:triage:release", () =>
      open(link),
    );
    openBtn.setAttribute("aria-label", `${t("Open on GitHub")}: ${r.nome}`);
    row.append(openBtn);
  }
  return [row];
}

/** O corpo da triagem com a leitura pronta: a origem e a hora, as PRs (filtradas) com "N de M", as issues e a release. */
function triagemCorpo(
  tr: Triagem,
  filtro: FiltroPr,
  copyLink: (url: string) => void,
): HTMLElement[] {
  const out: HTMLElement[] = [
    h("div", {
      class: "pn-small",
      text: t("Read from GitHub with the GitHub CLI at {when}", {
        when: quando(tr.lidoEm),
      }),
    }),
    sectionHeading(
      `${t("Pull requests")} · ${contagemDe(tr.prs.length, tr.prsTotal)}`,
    ),
  ];
  const prs = filtrarPrs(tr.prs, filtro);
  if (tr.prs.length === 0)
    out.push(
      h("div", {
        class: "pn-small pn-group-empty",
        text: t("No pull request yet."),
      }),
    );
  else if (prs.length === 0)
    out.push(
      h("div", {
        class: "pn-small pn-group-empty",
        text: t("No pull request matches this filter."),
      }),
    );
  else out.push(...prs.map((p) => prTriagemRow(p, copyLink)));
  out.push(
    sectionHeading(
      `${t("Open issues")} · ${contagemDe(tr.issues.length, tr.issuesTotal)}`,
    ),
  );
  if (tr.issues.length === 0)
    out.push(
      h("div", { class: "pn-small pn-group-empty", text: t("No open issue.") }),
    );
  else out.push(...tr.issues.map((i) => issueTriagemRow(i, copyLink)));
  out.push(sectionHeading(t("Latest release")), ...releaseTriagem(tr.release));
  return out;
}

/**
 * O detalhe da triagem de um repositório. Cabeçalho, Atualizar e o filtro ficam sempre na tela, com as chaves
 * de foco, para o foco não se perder ao atualizar; só o corpo muda: carregando, erro, ou a triagem.
 */
function triagemDetail(a: TriagemAberta, o: GitHubTabOptions): HTMLElement[] {
  const isLoading = a.estado.kind === "loading";
  if (a.estado.kind !== "error") {
    resetBannerDedupe("painel-github-triagem-err", "assertive");
  }
  const updateBtn = keyedButton(
    t("Update"),
    "gh:triage:atualizar",
    () => o.reloadTriagem?.(),
    "primary",
  );
  if (isLoading) {
    updateBtn.disabled = true;
    updateBtn.setAttribute("aria-disabled", "true");
    updateBtn.setAttribute("aria-busy", "true");
  }
  const out: HTMLElement[] = [
    h(
      "div",
      { class: "pn-gh-detail-head" },
      h("h2", { class: "pn-title", text: t("Triage") }),
      keyedButton(t("Close triage"), "gh:triage:fechar", () =>
        o.onTriagemFechar?.(),
      ),
    ),
    h("div", { class: "pn-sub", text: a.repo }),
    h("div", { class: "pn-gh-toolbar" }, updateBtn),
    h(
      "div",
      {
        class: "pn-gh-toolbar pn-gh-views",
        role: "group",
        "aria-label": t("Filter pull requests by state"),
      },
      ...FILTROS_PR.map((f) =>
        h("button", {
          type: "button",
          class: f === a.filtro ? "pn-btn primary" : "pn-btn plain",
          "aria-pressed": String(f === a.filtro),
          "data-focus-key": `gh:triage:filtro:${f}`,
          text: rotuloFiltroPr(f),
          onclick: () => o.onTriagemFiltro?.(f),
        }),
      ),
    ),
  ];
  const e = a.estado;
  if (e.kind === "loading") {
    out.push(empty(GH_STRINGS.loading));
  } else if (e.kind === "error") {
    out.push(
      paneErrorView({
        message: e.text,
        onRetry: () => o.reloadTriagem?.(),
        dedupeKey: "painel-github-triagem-err",
        focusKeyPrefix: "gh:triage:erro",
      }),
    );
  } else {
    out.push(...triagemCorpo(e.triagem, a.filtro, o.copyLink));
  }
  return out;
}

/**
 * A vista "Repositórios": a lista da conta do `gh` com busca, filtro de favoritos, atalho Ctrl+F,
 * navegação por teclado e ações rápidas no painel de detalhe.
 */
function reposTab(o: GitHubTabOptions): HTMLElement {
  const estado: ReposEstado = o.repos ?? { kind: "loading" };
  const favoritos = o.favoritos ?? new Set<string>();
  if (estado.kind !== "error") {
    resetBannerDedupe("painel-github-repos-err", "assertive");
  }
  let onlyFavorites = Boolean(o.onlyFavorites);
  const rows = scrollableRegion(
    h("div", { class: "pn-rows" }),
    tl("Repositories"),
  );
  const masterList = wireMasterList({
    list: rows,
    itemSelector: ".pn-repo-select",
  });
  const search = h("input", {
    type: "search",
    class: "pn-search",
    placeholder: t("Search repositories"),
    "aria-label": t("Search repositories"),
    spellcheck: false,
    autocomplete: "off",
  }) as HTMLInputElement;
  search.value = o.query ?? "";
  const searchBox = h(
    "div",
    { class: "pn-search-wrap" },
    svg(SEARCH_PATH, 16, { stroke: 1.8 }),
    search,
    h("kbd", {
      class: "pn-search-kbd",
      "aria-hidden": "true",
      text: "Ctrl+F",
    }),
  );
  const favToggleBtn = h("button", {
    type: "button",
    class: onlyFavorites ? "pn-btn primary" : "pn-btn plain",
    "aria-pressed": String(onlyFavorites),
    "data-focus-key": "gh:repos:only-favs",
    text: t("Favorites only"),
  }) as HTMLButtonElement;
  const clearBtn = h("button", {
    type: "button",
    class: "pn-clear-filters",
    "data-focus-key": "gh:repos:clear-filters",
    text: t("Clear filters"),
  }) as HTMLButtonElement;
  const filtersBar = h(
    "div",
    { class: "pn-filters-bar pn-filters-bar-end" },
    favToggleBtn,
    clearBtn,
  );
  const syncFilters = () => {
    favToggleBtn.className = onlyFavorites ? "pn-btn primary" : "pn-btn plain";
    favToggleBtn.setAttribute("aria-pressed", String(onlyFavorites));
    const hasActive = search.value.trim().length > 0 || onlyFavorites;
    clearBtn.hidden = !hasActive;
    clearBtn.style.display = hasActive ? "" : "none";
  };
  let visiveisAtual: RepoGithub[] = [];
  const pintar = (inv: InventarioGithub) => {
    clear(rows);
    visiveisAtual = ordenarRepos(
      filtrarRepos(inv.repos, search.value, { onlyFavorites, favoritos }),
      favoritos,
    );
    if (inv.repos.length === 0) rows.append(empty(t("No repository found.")));
    else if (visiveisAtual.length === 0)
      rows.append(
        h("div", {
          class: "pn-small pn-nomatch",
          text: t("No repository matches your search."),
        }),
      );
    else
      rows.append(
        ...visiveisAtual.map((r) =>
          repoRow(r, favoritos.has(r.nameWithOwner), o),
        ),
      );
    masterList.sync();
  };
  favToggleBtn.addEventListener("click", () => {
    onlyFavorites = !onlyFavorites;
    o.onOnlyFavorites?.(onlyFavorites);
    syncFilters();
    if (estado.kind === "ready") pintar(estado.inv);
  });
  clearBtn.addEventListener("click", () => {
    search.value = "";
    onlyFavorites = false;
    o.onQuery?.("");
    o.onOnlyFavorites?.(false);
    syncFilters();
    if (estado.kind === "ready") pintar(estado.inv);
    search.focus();
  });
  search.addEventListener("input", () => {
    o.onQuery?.(search.value);
    syncFilters();
    if (estado.kind === "ready") pintar(estado.inv);
  });
  syncFilters();
  if (estado.kind === "ready") pintar(estado.inv);

  const semConta = estado.kind === "ready" && !estado.inv.login;
  const prontoComConta = estado.kind === "ready" && !semConta;
  const antigo = estado.kind === "ready" && estado.inv.antigo;
  if (!antigo) resetBannerDedupe("painel-github-repos-antigo", "assertive");
  const lista = pane(
    "GitHub",
    ICONS.pull,
    viewToggle(o),
    antigo && estado.kind === "ready"
      ? alertBanner({
          class: "pn-small pn-stale",
          text: t("Showing saved data from {when}. Could not update: {error}", {
            when: quando(estado.inv.lidoEm ?? 0),
            error: estado.inv.erro ?? "",
          }),
          dedupeKey: "painel-github-repos-antigo",
        })
      : null,
    estado.kind === "loading"
      ? empty(GH_STRINGS.loading)
      : estado.kind === "error"
        ? h("div", { class: "pn-small pn-nomatch", text: estado.text })
        : null,
    prontoComConta ? searchBox : null,
    prontoComConta ? filtersBar : null,
    prontoComConta ? rows : null,
  );

  const updateListBtn = keyedButton(t("Update list"), "gh:repos:reload", () =>
    o.reloadRepos?.(),
  );
  if (estado.kind === "loading") {
    updateListBtn.disabled = true;
    updateListBtn.setAttribute("aria-disabled", "true");
    updateListBtn.setAttribute("aria-busy", "true");
  }

  const out: HTMLElement[] = [
    h("h2", { class: "pn-title", text: t("Repositories") }),
  ];
  if (estado.kind === "loading") {
    out.push(
      empty(GH_STRINGS.loading),
      h("div", { class: "pn-actions" }, updateListBtn),
    );
  } else if (estado.kind === "error") {
    out.push(
      paneErrorView({
        message: estado.text,
        onRetry: () => o.reloadRepos?.(),
        dedupeKey: "painel-github-repos-err",
      }),
    );
  } else if (semConta) {
    out.push(
      h("div", {
        class: "pn-summary",
        text: t("Connect GitHub to see your repositories"),
      }),
      h(
        "div",
        { class: "pn-actions" },
        button(t("Connect GitHub"), o.connect, "primary"),
      ),
    );
  } else if (estado.kind === "ready") {
    const selectedRepo = o.selected
      ? (visiveisAtual.find(
          (r) => repoInventoryKey(r.nameWithOwner) === o.selected,
        ) ?? null)
      : null;
    if (selectedRepo) {
      const isFav = favoritos.has(selectedRepo.nameWithOwner);
      const favBtn = h("button", {
        type: "button",
        class: isFav ? "pn-btn primary" : "pn-btn plain",
        "aria-pressed": String(isFav),
        "aria-label": `${isFav ? t("Unfavorite") : t("Favorite")}: ${selectedRepo.nameWithOwner}`,
        "data-focus-key": `gh:detail:fav:${selectedRepo.nameWithOwner}`,
        text: isFav ? `★ ${t("Unfavorite")}` : `☆ ${t("Favorite")}`,
        onclick: () => o.onFavorito?.(selectedRepo.nameWithOwner),
      });
      const quick = repoQuickActions(selectedRepo, o);
      out.push(
        h("div", { class: "pn-sub", text: selectedRepo.nameWithOwner }),
        h("div", {
          class: "pn-small",
          text: t("Updated {when}", { when: quando(selectedRepo.updatedAt) }),
        }),
        h(
          "div",
          { class: "pn-gh-toolbar" },
          favBtn,
          o.onTriagem
            ? keyedButton(
                t("Triage"),
                `gh:detail:triage:${selectedRepo.nameWithOwner}`,
                () => o.onTriagem?.(selectedRepo.nameWithOwner),
              )
            : null,
        ),
      );
      if (quick) out.push(quick);
      out.push(h("div", { class: "pn-actions pn-gh-views" }, updateListBtn));
    } else {
      out.push(
        h("div", {
          class: "pn-summary",
          text: t("Repositories found: {count}", {
            count: String(estado.inv.repos.length),
          }),
        }),
        h("div", { class: "pn-actions pn-gh-views" }, updateListBtn),
      );
    }
  }
  const detail = scrollableRegion(
    h(
      "div",
      { class: "pn-pane pn-detail pn-detail-scroll pn-gh-detail" },
      ...(o.triagem ? triagemDetail(o.triagem, o) : out),
    ),
    o.triagem ? tl("Triage") : tl("Repositories"),
  );
  return h("div", { class: "pn-split" }, lista, detail);
}

/** A aba GitHub inteira: a lista à esquerda e o detalhe do item escolhido (ou a atividade) à direita. */
export function githubTab(o: GitHubTabOptions): HTMLElement {
  if (o.view === "repositorios") return reposTab(o);
  const conn = githubConnection(o.info);
  if (conn.kind !== "ready") {
    const out = connectionPane(conn, o);
    const toggle = viewToggle(o);
    if (toggle) out.insertBefore(toggle, out.firstChild);
    return out;
  }

  resetBannerDedupe("painel-github-conn-err", "assertive");
  const sections = githubSections(conn.pulse, o.proposals);
  if (!conn.error) resetBannerDedupe("painel-github-list-err", "assertive");
  let query = o.query ?? "";
  const search = h("input", {
    type: "search",
    class: "pn-search",
    placeholder: t("Search GitHub"),
    "aria-label": t("Search GitHub"),
    spellcheck: false,
    autocomplete: "off",
  }) as HTMLInputElement;
  search.value = query;
  const searchBox = h(
    "div",
    { class: "pn-search-wrap" },
    svg(SEARCH_PATH, 16, { stroke: 1.8 }),
    search,
    h("kbd", {
      class: "pn-search-kbd",
      "aria-hidden": "true",
      text: "Ctrl+F",
    }),
  );
  const clearBtn = h("button", {
    type: "button",
    class: "pn-clear-filters",
    "data-focus-key": "gh:clear-filters",
    text: "Limpar filtros",
    onclick: () => {
      query = "";
      search.value = "";
      o.onQuery?.("");
      syncClear();
      fill();
      search.focus();
    },
  });
  const clearBar = h(
    "div",
    { class: "pn-filters-bar pn-filters-bar-end" },
    clearBtn,
  );
  const syncClear = () => {
    const active = query.trim().length > 0;
    clearBar.hidden = !active;
    clearBar.style.display = active ? "" : "none";
  };
  syncClear();
  const rows = scrollableRegion(
    h("div", { class: "pn-rows" }),
    "Itens do GitHub",
  );
  const masterList = wireMasterList({ list: rows });
  const fill = () => {
    clear(rows);
    const filtered = filterGhSections(sections, query);
    if (query.trim() && filtered.length === 0) {
      rows.append(
        h("div", {
          class: "pn-small pn-nomatch",
          text: t("No GitHub item matches your search."),
        }),
      );
      masterList.sync();
      return;
    }
    rows.append(
      ...filtered.flatMap((s) => sectionBlock(s, o.selected, o.select)),
    );
    masterList.sync();
  };
  fill();
  search.addEventListener("input", () => {
    query = search.value;
    o.onQuery?.(query);
    syncClear();
    fill();
  });
  const list = pane(
    "GitHub",
    ICONS.pull,
    viewToggle(o),
    conn.error
      ? alertBanner({
          class: "pn-small pn-error",
          text: conn.error,
          dedupeKey: "painel-github-list-err",
        })
      : null,
    searchBox,
    clearBar,
    rows,
  );

  const detail = scrollableRegion(
    h("div", { class: "pn-pane pn-detail pn-detail-scroll pn-gh-detail" }),
    "Detalhes do GitHub",
  );
  const key = o.selected ?? "";
  const picked = findGhItem(sections, o.selected);
  const showActivity = () => o.select(null);
  if (picked && key.startsWith("pr:")) {
    const pr = prById(conn.pulse, key.slice(3));
    detail.append(
      ...(pr
        ? prDetail(pr, o.copyLink, showActivity)
        : activityDetail(conn.pulse, conn.stats, conn.activity)),
    );
  } else if (picked && key.startsWith("repo:")) {
    const repo = repoByName(conn.pulse, key.slice(5));
    detail.append(
      ...(repo
        ? repoDetail(repo, showActivity)
        : activityDetail(conn.pulse, conn.stats, conn.activity)),
    );
  } else if (picked && key.startsWith("prop:")) {
    const p = o.proposals.find((x) => `prop:${x.id}` === key);
    detail.append(
      ...(p
        ? o.proposalDetail(p)
        : activityDetail(conn.pulse, conn.stats, conn.activity)),
    );
  } else {
    detail.append(...activityDetail(conn.pulse, conn.stats, conn.activity));
  }
  return h("div", { class: "pn-split" }, list, detail);
}
