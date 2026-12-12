// A aba Agentes sem sessão escolhida: o painel "Hoje nos agentes" (tokens de hoje, sessões recentes e
// sessões delegadas no quadro) e, na coluna da esquerda, as cotas dos planos lidos. Quem decide o que
// cada bloco diz é src/core/aba-agentes-hoje.ts; aqui só se desenha, com textContent.

import { h, svg } from "../views/dom";
import { ICONS } from "../views/icons";
import type { HistorySession } from "../core/agent-usage";
import type { KanbanCard } from "../core/kanban";
import { columnTitle, lastLabel } from "../core/kanban";
import type { TodayUsage } from "../core/uso-hoje";
import { messageTime } from "../core/painel";
import {
  historyStateLabel,
  recentSessions,
  tokensDeHoje,
  type CotaAgente,
  type CotaBarra,
} from "../core/aba-agentes-hoje";
import { t } from "../i18n/i18n";

function block(
  title: string,
  ...children: (HTMLElement | null)[]
): HTMLElement {
  const out = h(
    "div",
    { class: "pn-hoje-block" },
    h("div", { class: "pn-group" }, h("span", { text: title })),
  );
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

/** As últimas sessões do histórico local; sem fonte (ou sem sessão), o bloco some. */
function recentBlock(
  history: readonly HistorySession[] | null,
): HTMLElement | null {
  if (history === null) return null;
  const rows = recentSessions(history);
  if (rows.length === 0) return null;
  return block(
    t("Recent sessions"),
    ...rows.map((s) => {
      const ms = s.lastActiveAt ? Date.parse(s.lastActiveAt) : NaN;
      const when = Number.isFinite(ms) ? messageTime(ms) : t("Unknown time");
      return line(
        `${s.agent} · ${s.project ?? t("Project not identified")}`,
        historyStateLabel(s.state),
        when,
      );
    }),
  );
}

/** As sessões que o quadro delegou (cartões `sessao` abertos); sem nenhuma, o bloco some. */
function delegatedBlock(cards: readonly KanbanCard[]): HTMLElement | null {
  if (cards.length === 0) return null;
  return block(
    t("Delegated sessions on the board"),
    ...cards.map((c) =>
      line(c.title, columnTitle(c.column), lastLabel(c.lastTs)),
    ),
  );
}

/** O detalhe da aba Agentes sem sessão escolhida: "Hoje nos agentes". */
export function todayAgentsDetail(input: {
  today: TodayUsage | null;
  history: HistorySession[] | null;
  delegated: KanbanCard[];
}): HTMLElement[] {
  return [
    h("div", { class: "pn-title", text: t("Today in the agents") }),
    tokensBlock(input.today),
    recentBlock(input.history),
    delegatedBlock(input.delegated),
  ].filter((x): x is HTMLElement => x !== null);
}

/** Uma janela da cota: o rótulo e a porcentagem em cima, a barra no meio e a renovação embaixo (uma célula da grade). */
function bar(b: CotaBarra | null): HTMLElement {
  if (!b) return h("div", { class: "pn-cota-cell" });
  const pct = Math.round(b.pct);
  const fill = h("i", {
    style: `width:${Math.min(100, Math.max(0, b.pct))}%;background:${b.color}`,
  });
  return h(
    "div",
    { class: "pn-cota-cell" },
    h(
      "div",
      { class: "pn-cota-top" },
      h("span", { text: b.label }),
      h("b", { text: `${pct} %` }),
    ),
    h(
      "div",
      { class: "pn-bar", role: "img", "aria-label": `${b.label}: ${pct} %` },
      fill,
    ),
    h("div", { class: "pn-cota-reset", text: b.reset }),
  );
}

/** A coluna de cotas, embaixo das sessões: uma linha por agente com plano lido. Sem nenhum, não aparece. */
export function cotasPane(cotas: readonly CotaAgente[]): HTMLElement | null {
  if (cotas.length === 0) return null;
  const out = h(
    "div",
    { class: "pn-pane pn-cotas" },
    h(
      "div",
      { class: "pn-pane-head" },
      svg(ICONS.timer, 20, { stroke: 1.7 }),
      h("span", { text: t("Plan limits") }),
    ),
  );
  for (const c of cotas) {
    out.append(
      h(
        "div",
        { class: "pn-cota" },
        h("div", { class: "pn-cota-name", text: c.name }),
        h("div", { class: "pn-cota-grid" }, bar(c.five), bar(c.week)),
      ),
    );
  }
  return out;
}
