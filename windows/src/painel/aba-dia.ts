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
import {
  DEFAULT_SHORTCUT_SETTINGS,
  dateForShortcut,
  formatTimeMinutes,
  isValidClockTime,
  isValidIsoDate,
  timeChipLabel,
  type TodoDateShortcut,
  type TodoItem,
  type TodoProposal,
  type TodoShortcutSettings,
} from "../core/tasks";
import {
  destaqueLabel,
  linhaDaPendencia,
  linhaDaTarefa,
  prazoDaProposta,
  propostaAmbigua,
  propostaPronta,
  type AgendaHoje,
  type AgendaState,
  type ProposalOverrides,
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
  shortcuts?: TodoShortcutSettings | null;
  typed(text: string): void;
  propose(): void;
  create(overrides?: ProposalOverrides): void;
  discard(): void;
  done(item: TodoItem): void;
  snooze(item: TodoItem): void;
  openBoard(card: KanbanCard): void;
}

/** O que a proposta de tarefa precisa para aparecer: o relógio, o estado do modelo, e os dois botões do cartão. */
export interface PropostaOpts {
  now: number;
  pensando: boolean;
  erro: string;
  proposta: TodoProposal | null;
  shortcuts?: TodoShortcutSettings | null;
  create(overrides?: ProposalOverrides): void;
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

function group(title: string): HTMLElement {
  return h("h3", { class: "pn-group", text: title });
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

/** Uma tarefa: o círculo de concluir, o texto com o prazo e a prioridade, e o "Adiar 1 h" discreto. */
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
      h("div", { class: "pn-row-title", text: l.title }),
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
      lista.append(
        group(t("Overdue tasks")),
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
      shortcuts: o.shortcuts,
      create: o.create,
      discard: o.discard,
    }),
    lista,
  );
  return out;
}

const PAINEL_DATE_CHIP_LABELS: Record<TodoDateShortcut, string> = {
  today: "Hoje",
  tomorrow: "Amanhã",
  inThreeDays: "Em 3 dias",
  nextMonday: "Próx. segunda",
};

/**
 * A proposta de uma tarefa: quando a data e a hora são claras, mostra o resumo com "Criar" e "Cancelar".
 * Quando a data ou a hora é ambígua, abre o formulário inline para o usuário escolher e confirmar aqui
 * mesmo — nunca grava nada sem seleção explícita e clique em "Confirmar" (ou Ctrl+Enter).
 */
function propostaCard(o: PropostaOpts, p: TodoProposal): HTMLElement {
  const ambiguous = propostaAmbigua(p);
  if (!ambiguous) {
    return h(
      "div",
      { class: "pn-dia-prop" },
      h("div", { class: "pn-row-title", text: p.title }),
      h("div", { class: "pn-small", text: prazoDaProposta(p, o.now) }),
      h(
        "div",
        { class: "pn-actions" },
        button(t("Create"), () => o.create(), "primary"),
        button(t("Cancel"), () => o.discard()),
      ),
    );
  }

  const shortcuts = o.shortcuts ?? DEFAULT_SHORTCUT_SETTINGS;
  const nowDate = new Date(o.now);

  let title = p.title;
  let dueDate: string | null =
    p.date_state === "explicit" && isValidIsoDate(p.due_date)
      ? p.due_date
      : null;
  let dueTime: string | null =
    dueDate && p.time_state === "explicit" && isValidClockTime(p.due_time)
      ? p.due_time
      : null;
  let dateResolved = p.date_state !== "ambiguous";
  let timeResolved = p.time_state !== "ambiguous";

  const ambHints: string[] = [];
  if (p.date_state === "ambiguous") {
    ambHints.push(
      p.date_phrase
        ? `Data ambígua ("${p.date_phrase}") — confirme o dia`
        : "Data ambígua — confirme o dia",
    );
  }
  if (p.time_state === "ambiguous") {
    ambHints.push(
      p.time_phrase
        ? `Hora ambígua ("${p.time_phrase}") — confirme o horário`
        : "Hora ambígua — confirme o horário",
    );
  }

  const banner = h(
    "div",
    { class: "pn-dia-prop-banner", role: "status" },
    svg(ICONS.timer, 15, { stroke: 1.8 }),
    h("span", { text: ambHints.join(" · ") }),
  );

  const titleInput = h("input", {
    type: "text",
    class: "pn-dia-prop-title",
    value: title,
    placeholder: "Título da tarefa",
    "aria-label": "Título da tarefa",
    spellcheck: "false",
  }) as HTMLInputElement;

  const dateInput = h("input", {
    type: "date",
    class: "pn-dia-prop-picker",
    "aria-label": "Data",
    value: dueDate ?? "",
  }) as HTMLInputElement;

  const timeInput = h("input", {
    type: "time",
    class: "pn-dia-prop-picker",
    "aria-label": "Horário",
    value: dueTime ?? "",
  }) as HTMLInputElement;

  const currentOverrides = (): ProposalOverrides => ({
    title,
    due_date: dueDate,
    due_time: dueDate ? dueTime : null,
    dateResolved,
    timeResolved,
  });

  const canConfirm = () => !o.pensando && propostaPronta(p, currentOverrides());

  const submit = () => {
    if (!canConfirm()) return;
    o.create(currentOverrides());
  };

  const confirmBtn = h(
    "button",
    {
      type: "button",
      class: "pn-btn primary pn-dia-prop-confirm",
      onclick: submit,
    },
    h("span", { text: "Confirmar" }),
  ) as HTMLButtonElement;

  const cancelBtn = button(t("Cancel"), () => o.discard());

  const dateButtons = new Map<TodoDateShortcut | "none", HTMLButtonElement>();
  const dateRow = h("div", { class: "pn-dia-prop-row" });

  for (const key of shortcuts.enabled_date_shortcuts) {
    const btn = h("button", {
      type: "button",
      class: "pn-dia-chip",
      text: PAINEL_DATE_CHIP_LABELS[key],
      onclick: () => {
        dueDate = dateForShortcut(key, nowDate);
        dateResolved = true;
        dateInput.value = dueDate;
        sync();
      },
    }) as HTMLButtonElement;
    dateButtons.set(key, btn);
    dateRow.append(btn);
  }

  const noDateBtn = h("button", {
    type: "button",
    class: "pn-dia-chip pn-dia-chip-neutral",
    text: "Sem data",
    onclick: () => {
      dueDate = null;
      dueTime = null;
      dateResolved = true;
      timeResolved = true;
      dateInput.value = "";
      timeInput.value = "";
      sync();
    },
  }) as HTMLButtonElement;
  dateButtons.set("none", noDateBtn);
  dateRow.append(noDateBtn, dateInput);

  dateInput.addEventListener("change", () => {
    const val = dateInput.value || null;
    dueDate = val;
    if (val) {
      dateResolved = true;
    } else {
      dueTime = null;
      timeInput.value = "";
      dateResolved = p.date_state !== "ambiguous";
    }
    sync();
  });

  const timeButtons = new Map<string, HTMLButtonElement>();
  const timeRow = h("div", { class: "pn-dia-prop-row" });

  for (const mins of shortcuts.time_shortcuts_minutes) {
    const hhmm = formatTimeMinutes(mins);
    const btn = h("button", {
      type: "button",
      class: "pn-dia-chip",
      text: timeChipLabel(mins),
      onclick: () => {
        if (!dueDate && p.date_state !== "ambiguous") {
          dueDate = dateForShortcut("today", nowDate);
          dateResolved = true;
          dateInput.value = dueDate;
        }
        dueTime = hhmm;
        timeResolved = true;
        timeInput.value = hhmm;
        sync();
      },
    }) as HTMLButtonElement;
    timeButtons.set(hhmm, btn);
    timeRow.append(btn);
  }

  const noTimeBtn = h("button", {
    type: "button",
    class: "pn-dia-chip pn-dia-chip-neutral",
    text: "Sem hora",
    onclick: () => {
      dueTime = null;
      timeResolved = true;
      timeInput.value = "";
      sync();
    },
  }) as HTMLButtonElement;
  timeButtons.set("none", noTimeBtn);
  timeRow.append(noTimeBtn, timeInput);

  timeInput.addEventListener("change", () => {
    const val = timeInput.value || null;
    dueTime = val;
    if (val) {
      timeResolved = true;
      if (!dueDate && p.date_state !== "ambiguous") {
        dueDate = dateForShortcut("today", nowDate);
        dateResolved = true;
        dateInput.value = dueDate;
      }
    } else {
      timeResolved = p.time_state !== "ambiguous";
    }
    sync();
  });

  titleInput.addEventListener("input", () => {
    title = titleInput.value;
    sync();
  });

  function sync() {
    for (const [key, btn] of dateButtons) {
      const active =
        key === "none"
          ? dateResolved && dueDate === null
          : dueDate === dateForShortcut(key, nowDate);
      btn.classList.toggle("on", active);
      btn.setAttribute("aria-pressed", String(active));
    }
    for (const [key, btn] of timeButtons) {
      const active =
        key === "none" ? timeResolved && dueTime === null : dueTime === key;
      btn.classList.toggle("on", active);
      btn.setAttribute("aria-pressed", String(active));
    }
    confirmBtn.disabled = !canConfirm();
  }

  sync();

  const card = h(
    "div",
    { class: "pn-dia-prop pn-dia-prop-ambiguous" },
    banner,
    h(
      "div",
      { class: "pn-dia-prop-field" },
      h("span", { class: "pn-dia-prop-label", text: "Título da tarefa" }),
      titleInput,
    ),
    dateRow,
    timeRow,
    h(
      "div",
      { class: "pn-dia-prop-foot" },
      h("span", {
        class: "pn-dia-prop-hint",
        text: "Ctrl+Enter confirma · Esc volta ao rascunho",
      }),
      h("div", { class: "pn-actions" }, cancelBtn, confirmBtn),
    ),
  );

  card.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      submit();
      return;
    }
    if (e.shiftKey) return;
    const target = e.target as HTMLElement | null;
    const isInput = target?.tagName === "INPUT";
    const isSelectedChip =
      target?.tagName === "BUTTON" &&
      target.classList.contains("pn-dia-chip") &&
      target.classList.contains("on");
    if (isInput || isSelectedChip) {
      e.preventDefault();
      e.stopPropagation();
      submit();
    }
  });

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
