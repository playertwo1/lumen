// A aba Meu dia do painel grande: duas colunas. À esquerda, a agenda de hoje (o compromisso em andamento
// ou o próximo fica destacado, com Entrar quando tem link) e as pendências do quadro; à direita, as
// tarefas (Atrasadas e Hoje, com Concluir e Adiar 1 h), a Nova tarefa com a proposta e o Pergunte ao Lumen.
// Quem decide o que cada bloco mostra é src/core/aba-dia.ts; aqui só se desenha, com textContent. Nada é
// gravado daqui: cada clique chama o que o painel passa (os comandos de tarefas ficam em painel.ts).

import { h, svg } from "../views/dom";
import { ICONS } from "../views/icons";
import { Bridge } from "../core/bridge";
import { IlhaBridge, eventTime, type IslandEvent } from "../core/ilha-info";
import type { KanbanCard } from "../core/kanban";
import type { TodoItem, TodoProposal } from "../core/tasks";
import {
  destaqueLabel,
  linhaDaPendencia,
  linhaDaTarefa,
  prazoDaProposta,
  propostaAmbigua,
  type AgendaHoje,
  type AgendaState,
} from "../core/aba-dia";
import { t } from "../i18n/i18n";

export interface DiaTabOptions {
  /** O relógio da ilha (ms): a contagem do destaque e as datas das tarefas saem dele. */
  now: number;
  agenda: AgendaHoje;
  agendaState: AgendaState;
  /** As promessas e tarefas do quadro nas colunas abertas. */
  pendencias: KanbanCard[];
  /** As tarefas atrasadas e de hoje (lidas ao abrir o painel); `null` quando ainda não vieram. */
  tarefas: { atrasadas: TodoItem[]; hoje: TodoItem[] } | null;
  /** O texto do campo "Nova tarefa", a proposta na tela e se o modelo ainda pensa nela. */
  texto: string;
  pensando: boolean;
  proposta: TodoProposal | null;
  /** O motivo de uma proposta ou criação que não deu certo, em palavras ("" quando nada falhou). */
  erro: string;
  typed(text: string): void;
  propose(): void;
  create(): void;
  discard(): void;
  done(item: TodoItem): void;
  snooze(item: TodoItem): void;
  /** "Pergunte ao Lumen": o painel encolhe e o chat abre com o foco no campo. */
  openChat(): void;
}

/** Abre uma página do Hub em Ajustes (os ids estão em src/hub/shell.ts). */
function openPage(page: string) {
  void Bridge.openSettingsWindow(page);
}

function empty(text: string): HTMLElement {
  return h("div", { class: "pn-empty", text });
}

function button(label: string, run: () => void, kind: "primary" | "plain" = "plain"): HTMLButtonElement {
  return h("button", { type: "button", class: `pn-btn ${kind}`, onclick: run }, h("span", { text: label })) as HTMLButtonElement;
}

function group(title: string): HTMLElement {
  return h("div", { class: "pn-group" }, h("span", { text: title }));
}

function pane(title: string, icon: string, ...children: (HTMLElement | null)[]): HTMLElement {
  const el = h("div", { class: "pn-pane pn-list" }, h("div", { class: "pn-pane-head" }, svg(icon, 22, { stroke: 1.7 }), h("span", { text: title })));
  for (const c of children) if (c) el.append(c);
  return el;
}

/** Um compromisso: a hora, o título e, no destaque, a contagem; "Entrar" quando tem link de reunião. */
function eventRow(e: IslandEvent, on: boolean, now: number): HTMLElement {
  const link = e.link;
  return h("div", { class: on ? "pn-dia-row on" : "pn-dia-row" },
    h("span", { class: "pn-step-at", text: eventTime(e) }),
    h("div", { class: "pn-row-text" },
      h("div", { class: "pn-row-title", text: e.title }),
      on ? h("div", { class: "pn-row-sub", text: destaqueLabel(e, now) }) : null,
    ),
    link ? button(t("Join"), () => void IlhaBridge.join(link)) : null,
  );
}

/** A agenda de hoje: sem agenda conectada, o botão leva a Ajustes; sem eventos, a frase de sempre. */
function agendaPane(o: DiaTabOptions): HTMLElement {
  if (o.agendaState === "lendo") return pane(t("Today's agenda"), ICONS.calendarLine, empty(t("Loading…")));
  if (o.agendaState === "desligada") {
    return pane(t("Today's agenda"), ICONS.calendarLine,
      h("div", { class: "pn-small", text: t("Connect your calendar to see today's events.") }),
      h("div", { class: "pn-actions" }, button(t("Connect agenda"), () => openPage("agenda"), "primary")),
    );
  }
  if (o.agenda.lista.length === 0) return pane(t("Today's agenda"), ICONS.calendarLine, empty(t("Nothing on the agenda today.")));
  return pane(t("Today's agenda"), ICONS.calendarLine,
    h("div", { class: "pn-rows" }, ...o.agenda.lista.map((e) => eventRow(e, e === o.agenda.destaque, o.now))),
  );
}

/** As pendências do quadro: cada uma com o botão que leva ao quadro. */
function pendenciasPane(o: DiaTabOptions): HTMLElement {
  if (o.pendencias.length === 0) return pane(t("Pending on the board"), ICONS.clipboardList, empty(t("Nothing pending on the board.")));
  return pane(t("Pending on the board"), ICONS.clipboardList,
    h("div", { class: "pn-rows" }, ...o.pendencias.map((c) => {
      const l = linhaDaPendencia(c);
      return h("div", { class: "pn-dia-row" },
        h("div", { class: "pn-row-text" }, h("div", { class: "pn-row-title", text: l.title }), h("div", { class: "pn-row-sub", text: l.sub })),
        button(t("Open on the board"), () => openPage("kanban")),
      );
    })),
  );
}

/** Uma tarefa: o texto, o prazo e a prioridade, e os botões Concluir e Adiar 1 h. */
function taskRow(item: TodoItem, o: DiaTabOptions): HTMLElement {
  const l = linhaDaTarefa(item, o.now);
  return h("div", { class: "pn-dia-row" },
    h("div", { class: "pn-row-text" }, h("div", { class: "pn-row-title", text: l.title }), h("div", { class: "pn-row-sub", text: l.sub })),
    h("div", { class: "pn-dia-acts" },
      button(t("Mark done"), () => o.done(item), "primary"),
      button(t("Postpone 1 h"), () => o.snooze(item)),
    ),
  );
}

/** As tarefas: Atrasadas e Hoje (o resto fica de fora), e o "Ver todas" que leva à página Tarefas. */
function tarefasPane(o: DiaTabOptions): HTMLElement {
  const out = pane(t("Tasks"), ICONS.taskCheck);
  if (o.tarefas === null) {
    out.append(empty(t("No tasks to show right now.")));
  } else if (o.tarefas.atrasadas.length + o.tarefas.hoje.length === 0) {
    out.append(empty(t("Nothing late or due today.")));
  } else {
    if (o.tarefas.atrasadas.length > 0) {
      out.append(group(t("Overdue tasks")), ...o.tarefas.atrasadas.map((item) => taskRow(item, o)));
    }
    if (o.tarefas.hoje.length > 0) {
      out.append(group(t("Today")), ...o.tarefas.hoje.map((item) => taskRow(item, o)));
    }
  }
  out.append(h("div", { class: "pn-actions" }, button(t("See all"), () => openPage("tasks"))));
  return out;
}

/**
 * A proposta de uma tarefa: o título e o prazo, e o "Criar" só com o segundo clique (confirmProposal).
 * Proposta ambígua não tem "Criar": explica e leva à página Tarefas, onde a data se escolhe.
 */
function propostaCard(o: DiaTabOptions, p: TodoProposal): HTMLElement {
  const ambiguous = propostaAmbigua(p);
  const card = h("div", { class: "pn-dia-prop" },
    h("div", { class: "pn-row-title", text: p.title }),
    h("div", { class: "pn-small", text: prazoDaProposta(p, o.now) }),
  );
  if (ambiguous) {
    card.append(h("div", { class: "pn-small", text: t("The date or time is unclear, so nothing was saved. Set it in Tasks.") }));
    card.append(h("div", { class: "pn-actions" },
      button(t("Open in Tasks"), () => openPage("tasks"), "primary"),
      button(t("Cancel"), () => o.discard()),
    ));
  } else {
    card.append(h("div", { class: "pn-actions" },
      button(t("Create"), () => o.create(), "primary"),
      button(t("Cancel"), () => o.discard()),
    ));
  }
  return card;
}

/** "Nova tarefa": um campo de uma linha e o Criar, que só propõe (proposeFromText); a criação é o cartão. */
function novaTarefaPane(o: DiaTabOptions): HTMLElement {
  const field = h("input", {
    type: "text",
    class: "pn-dia-input",
    value: o.texto,
    placeholder: t("What do you need to do?"),
    "aria-label": t("New task"),
    spellcheck: "false",
  }) as HTMLInputElement;
  const propose = button(t("Create"), () => o.propose(), "primary");
  propose.disabled = o.pensando || o.texto.trim() === "";
  field.addEventListener("input", () => {
    const text = field.value;
    o.typed(text);
    propose.disabled = o.pensando || text.trim() === "";
  });
  field.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!propose.disabled) o.propose();
    }
  });
  const out = pane(t("New task"), ICONS.plus,
    h("div", { class: "pn-dia-new" }, field, propose),
  );
  if (o.pensando) out.append(h("div", { class: "pn-small", text: t("Thinking…") }));
  if (o.erro) out.append(h("div", { class: "pn-error", role: "alert", text: o.erro }));
  if (o.proposta) out.append(propostaCard(o, o.proposta));
  return out;
}

/**
 * O Pergunte ao Lumen, grande, e os dois atalhos do Hub (o resumo e os vigias, e as rotinas). Sem cabeçalho:
 * é o rodapé da coluna, e a altura da ilha não sobra para mais uma faixa de título.
 */
function lumenPane(o: DiaTabOptions): HTMLElement {
  return h("div", { class: "pn-pane pn-dia-foot" },
    button(t("Ask Lumen"), o.openChat, "primary"),
    h("div", { class: "pn-dia-shortcuts" },
      button(t("Summary and watchers"), () => openPage("vigia")),
      button(t("Routines"), () => openPage("rotinas")),
    ),
  );
}

/** O detalhe da aba Meu dia: a coluna da esquerda (agenda e pendências) e a da direita (tarefas e Lumen). */
export function diaTab(o: DiaTabOptions): HTMLElement {
  return h("div", { class: "pn-split pn-dia" },
    h("div", { class: "pn-col" }, agendaPane(o), pendenciasPane(o)),
    h("div", { class: "pn-col" }, tarefasPane(o), novaTarefaPane(o), lumenPane(o)),
  );
}
