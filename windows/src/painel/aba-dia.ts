// A aba Meu dia do painel grande: duas colunas. À esquerda, a agenda de hoje (o compromisso em andamento
// ou o próximo fica destacado, com Entrar quando tem link) e as pendências do quadro; à direita, o cartão
// Tarefas com o campo inline de nova tarefa (e a proposta) no topo e a lista de tarefas que rola embaixo.
// A proposta de tarefa (`propostaBloco`) é a mesma que as conversas e os e-mails usam.
// Quem decide o que cada bloco mostra é src/core/aba-dia.ts; aqui só se desenha, com textContent. Nada é
// gravado daqui: cada clique chama o que o painel passa (os comandos de tarefas ficam em painel.ts).

import { h, scrollableRegion, svg } from "../views/dom";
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
  tomorrow(item: TodoItem): void;
  openTask(item: TodoItem): void;
  rescheduleOverdue(): void;
  openBoard(card: KanbanCard): void;
}

/** O que a proposta de tarefa precisa para aparecer: o relógio, o estado do modelo, e os dois botões do cartão. */
export interface PropostaOpts {
  now: number;
  pensando: boolean;
  erro: string;
  proposta: TodoProposal | null;
  create(): void;
  discard(): void;
}

/** Abre uma página do Hub em Ajustes (os ids estão em src/hub/shell.ts). */
function openPage(page: string) {
  void Bridge.openSettingsWindow(page);
}

function empty(text: string): HTMLElement {
  return h("div", { class: "pn-empty", text });
}

function itemActionLabel(action: string, title: string): string {
  const trimmed = title.trim();
  return trimmed ? `${action}: ${trimmed}` : action;
}

function button(
  label: string,
  run: () => void,
  kind: "primary" | "plain" = "plain",
  ariaLabel?: string,
): HTMLButtonElement {
  return h(
    "button",
    {
      type: "button",
      class: `pn-btn ${kind}`,
      "aria-label": ariaLabel,
      onclick: run,
    },
    h("span", { text: label }),
  ) as HTMLButtonElement;
}

function group(title: string, action?: HTMLElement | null): HTMLElement {
  const heading = h("h3", { class: "pn-group", text: title });
  if (!action) return heading;
  return h("div", { class: "pn-dia-group-head" }, heading, action);
}

function pane(
  title: string,
  icon: string,
  ...children: (HTMLElement | null)[]
): HTMLElement {
  const el = h(
    "div",
    { class: "pn-pane pn-list" },
    h(
      "div",
      { class: "pn-pane-head" },
      svg(icon, 22, { stroke: 1.7 }),
      h("h2", { class: "pn-pane-title", text: title }),
    ),
  );
  for (const c of children) if (c) el.append(c);
  return el;
}

/** Um compromisso: a hora, o título e, no destaque, a contagem; "Entrar" quando tem link de reunião. */
function eventRow(e: IslandEvent, on: boolean, now: number): HTMLElement {
  const link = e.link;
  const joinLabel = t("Join");
  return h(
    "div",
    { class: on ? "pn-dia-row on" : "pn-dia-row" },
    h("span", { class: "pn-step-at", text: eventTime(e) }),
    h(
      "div",
      { class: "pn-row-text" },
      h("div", { class: "pn-row-title", text: e.title }),
      on
        ? h("div", { class: "pn-row-sub", text: destaqueLabel(e, now) })
        : null,
    ),
    link
      ? button(
          joinLabel,
          () => void IlhaBridge.join(link),
          "plain",
          itemActionLabel(joinLabel, e.title),
        )
      : null,
  );
}

/** A agenda de hoje: sem agenda conectada, o botão leva a Ajustes; sem eventos, a frase de sempre. */
function agendaPane(o: DiaTabOptions): HTMLElement {
  if (o.agendaState === "lendo")
    return pane(t("Today's agenda"), ICONS.calendarLine, empty(t("Loading…")));
  if (o.agendaState === "desligada") {
    return pane(
      t("Today's agenda"),
      ICONS.calendarLine,
      h("div", {
        class: "pn-small",
        text: t("Connect your calendar to see today's events."),
      }),
      h(
        "div",
        { class: "pn-actions" },
        button(t("Connect agenda"), () => openPage("agenda"), "primary"),
      ),
    );
  }
  if (o.agenda.lista.length === 0)
    return pane(
      t("Today's agenda"),
      ICONS.calendarLine,
      empty(t("Nothing on the agenda today.")),
    );
  return pane(
    t("Today's agenda"),
    ICONS.calendarLine,
    scrollableRegion(
      h(
        "div",
        { class: "pn-rows" },
        ...o.agenda.lista.map((e) =>
          eventRow(e, e === o.agenda.destaque, o.now),
        ),
      ),
      t("Today's agenda"),
    ),
  );
}

/** As pendências do quadro: cada uma com o botão compacto Abrir que leva ao quadro. */
function pendenciasPane(o: DiaTabOptions): HTMLElement {
  if (o.pendencias.length === 0) {
    const out = pane(
      t("Pending on the board"),
      ICONS.clipboardList,
      empty(t("Nothing pending on the board.")),
    );
    out.classList.add("pn-dia-pendencias");
    return out;
  }
  const out = pane(
    t("Pending on the board"),
    ICONS.clipboardList,
    scrollableRegion(
      h(
        "div",
        { class: "pn-rows" },
        ...o.pendencias.map((c) => {
          const l = linhaDaPendencia(c);
          const openLabel = t("Open on the board");
          const openBtn = button(
            t("Open"),
            () => o.openBoard(c),
            "plain",
            itemActionLabel(openLabel, l.title),
          );
          openBtn.title = openLabel;
          return h(
            "div",
            { class: "pn-dia-row" },
            h(
              "div",
              { class: "pn-row-text" },
              h("div", { class: "pn-row-title", text: l.title }),
              h("div", { class: "pn-row-sub", text: l.sub }),
            ),
            openBtn,
          );
        }),
      ),
      t("Pending on the board"),
    ),
  );
  out.classList.add("pn-dia-pendencias");
  return out;
}

/**
 * O círculo de concluir: alvo DOM de 24 px com círculo visual de 20 px, sem texto (o nome está no aria-label e no title).
 * O ✓ verde só aparece ao passar o mouse; o clique é o de sempre (o painel desfaz pelo aviso).
 */
function checkButton(item: TodoItem, o: DiaTabOptions): HTMLButtonElement {
  const label = itemActionLabel(t("Mark done"), item.text);
  return h(
    "button",
    {
      type: "button",
      class: "pn-check",
      "aria-label": label,
      title: label,
      onclick: () => o.done(item),
    },
    svg(ICONS.check, 12, { stroke: 2.6 }),
  ) as HTMLButtonElement;
}

/** Uma tarefa: o círculo de concluir, o título clicável (abre em Tarefas) e as ações discretas. */
function taskRow(item: TodoItem, o: DiaTabOptions): HTMLElement {
  const l = linhaDaTarefa(item, o.now);
  const snoozeText = t("Postpone 1 h");
  return h(
    "div",
    { class: "pn-dia-row" },
    checkButton(item, o),
    h(
      "div",
      { class: "pn-row-text" },
      h(
        "button",
        {
          type: "button",
          class: "pn-row-title pn-dia-task-link",
          onclick: () => o.openTask(item),
        },
        h("span", { text: l.title }),
      ),
      h("div", { class: "pn-row-sub", text: l.sub }),
    ),
    h(
      "div",
      { class: "pn-dia-acts" },
      h(
        "button",
        {
          type: "button",
          class: "pn-btn plain pn-dia-snooze",
          "aria-label": itemActionLabel(snoozeText, l.title),
          onclick: () => o.snooze(item),
        },
        h("span", { text: snoozeText }),
      ),
      h(
        "button",
        {
          type: "button",
          class: "pn-btn plain pn-dia-tomorrow",
          onclick: () => o.tomorrow(item),
        },
        h("span", { text: t("Tomorrow") }),
      ),
    ),
  );
}

/** As tarefas: campo inline de nova tarefa (e a proposta), depois Atrasadas e Hoje. A lista rola; "Ver todas" fica no cabeçalho. */
function tarefasPane(o: DiaTabOptions): HTMLElement {
  const out = pane(t("Tasks"), ICONS.taskCheck);
  out.classList.add("pn-dia-tarefas");
  const lista = scrollableRegion(
    h("div", { class: "pn-rows pn-dia-lista" }),
    t("Tasks"),
  );
  if (o.tarefas === null) {
    lista.append(empty(t("No tasks to show right now.")));
  } else if (o.tarefas.atrasadas.length + o.tarefas.hoje.length === 0) {
    lista.append(empty(t("Nothing late or due today.")));
  } else {
    if (o.tarefas.atrasadas.length > 0) {
      const rescheduleBtn = button(t("Reschedule to today"), () =>
        o.rescheduleOverdue(),
      );
      rescheduleBtn.classList.add("pn-dia-group-act");
      lista.append(
        group(t("Overdue tasks"), rescheduleBtn),
        ...o.tarefas.atrasadas.map((item) => taskRow(item, o)),
      );
    }
    if (o.tarefas.hoje.length > 0) {
      lista.append(
        group(t("Today")),
        ...o.tarefas.hoje.map((item) => taskRow(item, o)),
      );
    }
  }
  // "Ver todas" no cabeçalho, para a lista ganhar a altura toda.
  const ver = button(t("See all"), () => openPage("tasks"));
  ver.classList.add("pn-pane-head-act");
  out.querySelector(".pn-pane-head")?.append(ver);
  out.append(
    novaTarefaBar(o),
    ...propostaBloco({
      now: o.now,
      pensando: o.pensando,
      erro: o.erro,
      proposta: o.proposta,
      create: o.create,
      discard: o.discard,
    }),
    lista,
  );
  return out;
}

/**
 * A proposta de uma tarefa: o título e o prazo, e o "Criar" só com o segundo clique (confirmProposal).
 * Proposta ambígua não tem "Criar": explica e leva à página Tarefas, onde a data se escolhe.
 */
function propostaCard(o: PropostaOpts, p: TodoProposal): HTMLElement {
  const ambiguous = propostaAmbigua(p);
  const card = h(
    "div",
    { class: "pn-dia-prop" },
    h("div", { class: "pn-row-title", text: p.title }),
    h("div", { class: "pn-small", text: prazoDaProposta(p, o.now) }),
  );
  if (ambiguous) {
    card.append(
      h("div", {
        class: "pn-small",
        text: t(
          "The date or time is unclear, so nothing was saved. Set it in Tasks.",
        ),
      }),
    );
    card.append(
      h(
        "div",
        { class: "pn-actions" },
        button(t("Open in Tasks"), () => openPage("tasks"), "primary"),
        button(t("Cancel"), () => o.discard()),
      ),
    );
  } else {
    card.append(
      h(
        "div",
        { class: "pn-actions" },
        button(t("Create"), () => o.create(), "primary"),
        button(t("Cancel"), () => o.discard()),
      ),
    );
  }
  return card;
}

/**
 * A proposta de tarefa para qualquer tela (Meu dia, uma conversa, um e-mail): o "Pensando…", a falha em
 * palavras e o cartão com "Criar" e "Cancelar". Quem chama decide onde ela aparece.
 */
export function propostaBloco(o: PropostaOpts): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (o.pensando)
    out.push(h("div", { class: "pn-small", text: t("Thinking…") }));
  if (o.erro)
    out.push(h("div", { class: "pn-error", role: "alert", text: o.erro }));
  if (o.proposta) out.push(propostaCard(o, o.proposta));
  return out;
}

/**
 * Barra inline de nova tarefa dentro do cartão Tarefas: campo de uma linha e botão Criar, que só propõe (proposeFromText).
 */
function novaTarefaBar(o: DiaTabOptions): HTMLElement {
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
  return h("div", { class: "pn-dia-new" }, field, propose);
}

/** O detalhe da aba Meu dia: a coluna da esquerda (agenda e pendências) e a da direita (tarefas com campo inline). */
export function diaTab(o: DiaTabOptions): HTMLElement {
  return h(
    "div",
    { class: "pn-split pn-dia" },
    h("div", { class: "pn-col" }, agendaPane(o), pendenciasPane(o)),
    h("div", { class: "pn-col" }, tarefasPane(o)),
  );
}
