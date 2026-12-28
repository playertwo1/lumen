// A aba Agentes sem sessão escolhida: o painel "Hoje nos agentes" (tokens de hoje e sessões delegadas no
// quadro) e, na coluna da esquerda, as cotas do OpenUsage. Quem decide o que cada bloco diz é
// src/core/aba-agentes-hoje.ts e src/core/openusage-cotas.ts; aqui só se desenha, com textContent.

import { h, scrollableRegion } from "../views/dom";
import { paneHead, sectionHeading } from "./acessibilidade";
import { paneErrorView } from "./pane-error";
import { ICONS } from "../views/icons";
import { Bridge } from "../core/bridge";
import { resetBannerDedupe } from "../core/live-region";
import type { HistorySession } from "../core/agent-usage";
import type { KanbanCard } from "../core/kanban";
import { columnTitle, lastLabel } from "../core/kanban";
import type { TodayUsage } from "../core/uso-hoje";
import { messageTime } from "../core/painel";
import { historyStateLabel, tokensDeHoje } from "../core/aba-agentes-hoje";
import type { CotaConta, CotaLinha, CotasView } from "../core/openusage-cotas";
import { t, tl } from "../i18n/runtime";

function block(
  title: string,
  ...children: (HTMLElement | null)[]
): HTMLElement {
  const out = h("div", { class: "pn-hoje-block" }, sectionHeading(title));
  for (const c of children) if (c) out.append(c);
  return out;
}

/** Uma linha de dois lados: o nome (com a sub) à esquerda e o valor à direita. */
function line(main: string, sub: string, side: string): HTMLElement {
  return h(
    "div",
    { class: "pn-hoje-row" },
    h(
      "div",
      { class: "pn-row-text" },
      h("div", { class: "pn-row-title", text: main }),
      sub ? h("div", { class: "pn-row-sub", text: sub }) : null,
    ),
    h("span", { class: "pn-hoje-side", text: side }),
  );
}

/** Uma linha clicável de retomada: botão focável via teclado com rótulo de ação à direita. */
function actionLine(
  main: string,
  sub: string,
  actionLabel: string,
  primary: boolean,
  onclick: () => void,
): HTMLButtonElement {
  return h(
    "button",
    {
      type: "button",
      class: "pn-hoje-row pn-hoje-btn",
      onclick,
    },
    h(
      "div",
      { class: "pn-row-text" },
      h("div", { class: "pn-row-title", text: main }),
      sub ? h("div", { class: "pn-row-sub", text: sub }) : null,
    ),
    h("span", {
      class: primary ? "pn-hoje-act primary" : "pn-hoje-act",
      text: actionLabel,
    }),
  );
}

export function isCodexAgent(name: string): boolean {
  return name.trim().toLocaleLowerCase("pt-BR").includes("codex");
}

export function defaultOpenRecent(s: HistorySession) {
  if (isCodexAgent(s.agent)) void Bridge.openCodexSession(s.sessionId);
  else void Bridge.openSession(s.sessionId || null, s.project ?? null);
}

export function defaultOpenDelegated(c: KanbanCard) {
  const parts = c.title.split(" · ").map((p) => p.trim());
  const agent = parts[0] ?? "";
  const project = parts.length >= 2 ? parts.slice(1).join(" · ") : null;
  if (isCodexAgent(agent)) void Bridge.openCodexSession(c.id);
  else void Bridge.openSession(c.id, project);
}

/** Os tokens e o custo de hoje, por agente (o que o cartão de uso já conta). */
function tokensBlock(today: TodayUsage | null): HTMLElement {
  const rows = tokensDeHoje(today);
  if (rows.length === 0)
    return block(
      t("Tokens today"),
      h("div", { class: "pn-small", text: t("No token count for today yet.") }),
    );
  return block(
    t("Tokens today"),
    ...rows.map((r) => line(r.name, "", r.value)),
  );
}

/** As sessões que o quadro delegou (cartões `sessao` abertos); sem nenhuma, o bloco some. */
function delegatedBlock(
  cards: readonly KanbanCard[],
  onOpenDelegated: (c: KanbanCard) => void,
): HTMLElement | null {
  if (cards.length === 0) return null;
  return block(
    t("Delegated sessions on the board"),
    ...cards.map((c) =>
      actionLine(
        c.title,
        `${columnTitle(c.column)} · ${lastLabel(c.lastTs)}`,
        t("Open"),
        true,
        () => onOpenDelegated(c),
      ),
    ),
  );
}

/** O detalhe da aba Agentes sem sessão escolhida: "Hoje nos agentes" (tokens e as delegadas no quadro). */
export function todayAgentsDetail(input: {
  today: TodayUsage | null;
  delegated: KanbanCard[];
  onOpenDelegated?: (c: KanbanCard) => void;
}): HTMLElement[] {
  const onOpenDelegated = input.onOpenDelegated ?? defaultOpenDelegated;
  return [
    h("h2", { class: "pn-title", text: t("Today in the agents") }),
    tokensBlock(input.today),
    delegatedBlock(input.delegated, onOpenDelegated),
  ].filter((x): x is HTMLElement => x !== null);
}

/** O detalhe de uma sessão de hoje do histórico: o agente, o projeto, o estado, a hora e o botão de retomar. */
export function historyDetail(
  s: HistorySession,
  onOpen: (s: HistorySession) => void = defaultOpenRecent,
): HTMLElement[] {
  const ms = s.lastActiveAt ? Date.parse(s.lastActiveAt) : Number.NaN;
  const when = Number.isFinite(ms) ? messageTime(ms) : t("Unknown time");
  return [
    h("h2", {
      class: "pn-title",
      text: `${s.agent} · ${s.project ?? t("Project not identified")}`,
    }),
    h("div", { class: "pn-sub", text: historyStateLabel(s.state) }),
    h(
      "div",
      { class: "pn-chips pn-meta" },
      h("span", { class: "pn-chip", text: when }),
    ),
    h(
      "div",
      { class: "pn-actions" },
      h("button", {
        type: "button",
        class: "pn-btn primary",
        text: t("Resume session"),
        onclick: () => onOpen(s),
      }),
    ),
  ];
}

/** Uma barra de uma janela: o rótulo e o % livre em cima, a barra (o que sobra) no meio e a renovação embaixo. */
function celula(linha: CotaLinha): HTMLElement {
  const livre = Math.round(linha.livrePct);
  const texto = t("{pct} % free", { pct: livre });
  return h(
    "div",
    { class: "pn-cota-cell" },
    h(
      "div",
      { class: "pn-cota-top" },
      h("span", { text: linha.rotulo }),
      h("b", { text: texto }),
    ),
    h(
      "div",
      {
        class: "pn-bar",
        role: "img",
        "aria-label": `${linha.rotulo}: ${texto}`,
      },
      h("i", {
        style: `width:${linha.livrePct}%;background:${linha.cor}`,
      }),
    ),
    h("div", { class: "pn-cota-reset", text: linha.renova }),
    linha.velha
      ? h("div", { class: "pn-cota-reset", text: linha.velha })
      : null,
  );
}

function contaBloco(c: CotaConta): HTMLElement {
  return h(
    "div",
    { class: "pn-cota" },
    h("div", { class: "pn-cota-name", text: `${c.nome} · ${c.instancia}` }),
    h("div", { class: "pn-cota-grid" }, ...c.linhas.map(celula)),
  );
}

export interface CotasPaneOpts {
  /** Recarrega apenas as cotas do OpenUsage (usado em `indisponivel` e `ausente`). */
  onRetry?: () => void;
  /** Quando o OpenUsage está `ausente`, permite recolher o aviso para dar espaço às sessões. */
  collapsed?: boolean;
  /** Alterna o estado recolhido/expandido do aviso de OpenUsage ausente. */
  onToggleCollapse?: () => void;
}

/** A coluna de cotas, embaixo das sessões: o que o OpenUsage diz de cada conta, ou o motivo de não haver. */
export function cotasPane(
  view: CotasView,
  opts: CotasPaneOpts = {},
): HTMLElement {
  const out = scrollableRegion(
    h(
      "div",
      { class: "pn-pane pn-cotas" },
      paneHead(t("Plan limits"), ICONS.timer, 20),
    ),
    tl("Plan limits"),
  );
  const aviso = (text: string) =>
    out.append(h("div", { class: "pn-small pn-cotas-aviso", text }));
  switch (view.estado) {
    case "lendo":
      resetBannerDedupe("painel-cotas-err", "assertive");
      aviso(t("Reading the OpenUsage…"));
      break;
    case "ausente": {
      resetBannerDedupe("painel-cotas-err", "assertive");
      const collapsed = Boolean(opts.collapsed);
      if (collapsed) out.classList.add("pn-cotas-collapsed");
      const toggleBtn = h(
        "button",
        {
          type: "button",
          class: "pn-cotas-toggle",
          "data-focus-key": "agent:cotas:toggle",
          "aria-expanded": String(!collapsed),
          onclick: () => opts.onToggleCollapse?.(),
        },
        h("span", { text: collapsed ? t("Expand") : t("Collapse") }),
      );
      out.querySelector(".pn-pane-head")?.append(toggleBtn);
      if (!collapsed) {
        aviso(
          t(
            "OpenUsage is not installed, so the plan limits do not show here. Nothing is shown as zero.",
          ),
        );
        out.append(
          h(
            "div",
            { class: "pn-cotas-actions" },
            h(
              "button",
              {
                type: "button",
                class: "pn-error-btn secondary pn-cotas-check",
                "data-focus-key": "agent:cotas:check",
                onclick: () => opts.onRetry?.(),
              },
              h("span", { text: t("Check again") }),
            ),
          ),
        );
      }
      break;
    }
    case "indisponivel":
      out.append(
        paneErrorView({
          message: t(
            "OpenUsage did not answer, so the plan limits do not show right now.",
          ),
          onRetry: () => opts.onRetry?.(),
          dedupeKey: "painel-cotas-err",
        }),
      );
      break;
    case "vazio":
      resetBannerDedupe("painel-cotas-err", "assertive");
      aviso(t("OpenUsage has no account to show yet."));
      break;
    case "ok":
      resetBannerDedupe("painel-cotas-err", "assertive");
      for (const c of view.contas) out.append(contaBloco(c));
      break;
  }
  return out;
}
