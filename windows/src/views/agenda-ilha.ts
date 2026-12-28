// A agenda na ilha: o próximo compromisso (com "Entrar" quando traz link de videochamada), hoje e os
// próximos dias, e o mês de todas as agendas conectadas juntas (Google Agenda, Cal.com, Orbit), com o
// clima da cidade escolhida em Ajustes → Clima. Só leitura. Sem agenda conectada, um botão "Conectar
// agenda" abre o assistente que já existe. O estilo é o da ilha; o cartão do Cal.com não muda.
// Frases em português puro, escritas direto (sem passar por `t`).

import { dayKey, monthDays } from "../core/calendar";
import {
  IlhaBridge,
  IlhaInfo,
  countdown,
  dayHeading,
  eventTime,
  eventsOnDay,
  longDayTitle,
  monthTitle,
  monthWeeks,
  nextEvent,
  nothingConnected,
  weatherLine,
  weekdayLabels,
  type IslandEvent,
} from "../core/ilha-info";
import { State } from "../core/state";
import { washRGBA } from "../core/layout";
import { preserveFocusAroundRedraw } from "./a11y";
import { clear, h, scrollableRegion, toggleButton } from "./dom";
import type { ViewActions, ViewHost } from "./views";

const DAYS_AHEAD = 7;

function joinButton(
  event: IslandEvent,
  scope: "top" | "row",
  compact = false,
): HTMLElement | null {
  const link = event.link;
  if (!link) return null;
  return h("button", {
    type: "button",
    class: compact ? "ag-join small" : "ag-join",
    "data-focus-key": `ag-join-${scope}-${event.id}`,
    title: "Entrar na videochamada",
    "aria-label": `Entrar na videochamada: ${event.title}`,
    // Só o clique abre; o Rust confere o endereço de novo antes de abrir.
    onclick: (e: Event) => {
      e.stopPropagation();
      void IlhaBridge.join(link);
    },
    text: "Entrar",
  });
}

export function buildAgendaView(actions: ViewActions): ViewHost {
  const top = h("div", { class: "ag-top" });
  const list = scrollableRegion(
    h("div", { class: "ag-list" }),
    "Compromissos da agenda",
  );
  const monthHead = h("div", { class: "ag-month-head" });
  const weekdays = h("div", { class: "cal-weekdays ag-weekdays" });
  const grid = h("div", { class: "cal-grid ag-grid" });
  const side = h("div", { class: "ag-side" }, monthHead, weekdays, grid);
  // A linha do próximo compromisso e do clima fica em cima da lista; o mês usa a altura toda (antes a
  // última semana saía cortada).
  const main = h("div", { class: "ag-main" }, top, list);
  const body = h("div", { class: "ag-body" }, main, side);
  const empty = h("div", { class: "ag-empty" });
  const card = h(
    "div",
    { class: "card wash ag-card" },
    h("div", { class: "stack ag-stack" }, body, empty),
  );
  card.style.setProperty("--wash", washRGBA("indigo"));
  const el = h("div", { class: "view" }, card);

  let month = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  let selected: Date | null = null;
  let monthEvents: IslandEvent[] | null = null;
  let monthKey = "";
  let wasOn = false;
  let drawn = "";

  // "Seg Ter Qua…" em vez de "S T Q Q S S D", que repetia letras.
  for (const label of weekdayLabels())
    weekdays.append(h("span", { text: label }));

  async function loadMonth() {
    const key = dayKey(month).slice(0, 7);
    monthKey = key;
    const data = await IlhaInfo.month(month);
    if (monthKey !== key) return;
    monthEvents = data?.events ?? null;
    drawn = "";
    State.notify();
  }

  function shiftMonth(delta: number) {
    month = new Date(month.getFullYear(), month.getMonth() + delta, 1);
    selected = null;
    monthEvents = null;
    drawn = "";
    void loadMonth();
    State.notify();
  }

  function eventRow(event: IslandEvent, now: number): HTMLElement {
    const row = h(
      "div",
      { class: "ag-row", "data-event-id": event.id },
      h("span", { class: "int-time", text: eventTime(event) }),
      h("span", {
        class: "int-name ag-title",
        title: event.title,
        text: event.title,
      }),
    );
    if (
      !event.allDay &&
      event.startMs > now &&
      event.startMs - now <= 60 * 60_000
    )
      row.append(
        h("span", { class: "ag-when", text: countdown(event.startMs, now) }),
      );
    const join = joinButton(event, "row", true);
    if (join) row.append(join);
    return row;
  }

  function drawTop(now: number) {
    clear(top);
    const next = nextEvent(IlhaInfo.events, now);
    const left = h("div", { class: "ag-next" });
    if (next) {
      const soon = next.startMs - now <= 10 * 60_000;
      left.append(
        h("span", {
          class: soon ? "ag-count soon" : "ag-count",
          text: countdown(next.startMs, now),
        }),
        h("span", {
          class: "ag-next-title",
          title: next.title,
          text: next.title,
        }),
      );
      const join = joinButton(next, "top");
      if (join) left.append(join);
    } else {
      // Sem próximo compromisso, a linha diz que dia é hoje; o "nada marcado" fica só na lista.
      left.append(
        h("span", {
          class: "ag-next-title dim",
          text: longDayTitle(new Date(now)),
        }),
      );
    }
    top.append(left);
    if (IlhaInfo.weatherOn && IlhaInfo.weather)
      top.append(
        h("span", {
          class: "ag-weather",
          text: weatherLine(IlhaInfo.weather, now),
        }),
      );
  }

  function drawList(now: number) {
    clear(list);
    const today = new Date(now);
    if (selected) {
      const day = selected;
      list.append(
        h(
          "div",
          { class: "ag-day" },
          h("span", { text: longDayTitle(day) }),
          h("button", {
            type: "button",
            class: "link-btn ag-clear",
            "data-focus-key": "ag-clear",
            text: "Próximos dias",
            onclick: () => {
              selected = null;
              drawn = "";
              State.notify();
            },
          }),
        ),
      );
      const source =
        dayKey(day).slice(0, 7) === dayKey(month).slice(0, 7)
          ? (monthEvents ?? IlhaInfo.events)
          : IlhaInfo.events;
      const items = eventsOnDay(source, day);
      if (!items.length)
        list.append(
          h("div", { class: "ag-none", text: "Nada marcado neste dia" }),
        );
      for (const event of items) list.append(eventRow(event, now));
      return;
    }
    let shown = 0;
    for (let offset = 0; offset < DAYS_AHEAD; offset++) {
      const day = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate() + offset,
      );
      const items = eventsOnDay(IlhaInfo.events, day).filter(
        (e) => e.allDay || e.endMs > now,
      );
      if (!items.length) continue;
      list.append(h("div", { class: "ag-day", text: dayHeading(day, today) }));
      for (const event of items) {
        list.append(eventRow(event, now));
        shown++;
      }
    }
    if (!shown)
      list.append(
        h("div", {
          class: "ag-none",
          text: IlhaInfo.loaded
            ? "Sem compromissos nos próximos dias"
            : "Lendo as agendas…",
        }),
      );
  }

  function drawMonth(now: number) {
    clear(monthHead);
    clear(grid);
    const current = new Date(now);
    const away =
      month.getFullYear() !== current.getFullYear() ||
      month.getMonth() !== current.getMonth();
    const label = monthTitle(month);
    // Fora do mês atual, um clique no título volta para hoje.
    const title = away
      ? h("button", {
          type: "button",
          class: "link-btn ag-month-title away",
          "data-focus-key": "ag-month-reset",
          title: "Voltar para hoje",
          "aria-label": `${label}: Voltar para hoje`,
          text: label,
          onclick: () =>
            shiftMonth(
              (current.getFullYear() - month.getFullYear()) * 12 +
                current.getMonth() -
                month.getMonth(),
            ),
        })
      : h("b", { class: "ag-month-title", text: label });
    monthHead.append(
      h("button", {
        type: "button",
        class: "link-btn ag-nav",
        "data-focus-key": "ag-nav-prev",
        text: "‹",
        "aria-label": "Mês anterior",
        title: "Mês anterior",
        onclick: () => shiftMonth(-1),
      }),
      title,
      h("button", {
        type: "button",
        class: "link-btn ag-nav",
        "data-focus-key": "ag-nav-next",
        text: "›",
        "aria-label": "Próximo mês",
        title: "Próximo mês",
        onclick: () => shiftMonth(1),
      }),
    );
    const todayKey = dayKey(current);
    const source = monthEvents ?? IlhaInfo.events;
    const days = monthWeeks(monthDays(month), month);
    grid.style.setProperty("--weeks", String(days.length / 7));
    for (const date of days) {
      const key = dayKey(date);
      const count = eventsOnDay(source, date).length;
      const inMonth = date.getMonth() === month.getMonth();
      const isSelected = Boolean(selected && key === dayKey(selected));
      const classes = ["link-btn", "cal-day", "ag-day-btn"];
      if (key === todayKey) classes.push("today");
      if (count && inMonth) classes.push("has");
      const button = toggleButton({
        pressed: isSelected,
        activeClass: "sel",
        attrs: {
          class: classes.join(" "),
          "data-day": key,
          "data-focus-key": `ag-day-${key}`,
          "aria-label": `${date.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" })} · ${count === 1 ? "1 compromisso" : `${count} compromissos`}`,
        },
        // Um segundo clique no dia escolhido volta aos próximos dias.
        text: String(date.getDate()),
        onClick: () => {
          selected = selected && dayKey(selected) === key ? null : date;
          drawn = "";
          State.notify();
        },
      });
      if (!inMonth) button.classList.add("out");
      grid.append(button);
    }
  }

  function draw() {
    preserveFocusAroundRedraw(card, () => {
      const now = Date.now();
      const none = IlhaInfo.loaded && nothingConnected(IlhaInfo.sources);
      body.style.display = none ? "none" : "";
      clear(empty);
      empty.style.display = none ? "" : "none";
      if (none) {
        empty.append(
          h("div", {
            class: "ag-empty-title",
            text: "Nenhuma agenda conectada",
          }),
          h("div", {
            class: "ag-none",
            text: "Conecte o Google Agenda, o Orbit ou o Cal.com para ver os compromissos aqui.",
          }),
          h(
            "button",
            {
              type: "button",
              class: "btn primary ag-connect",
              "data-focus-key": "ag-connect",
              onclick: () => actions.openSettingsWindow("agenda"),
            },
            h("span", { text: "Conectar agenda" }),
          ),
        );
        return;
      }
      drawTop(now);
      drawList(now);
      drawMonth(now);
    });
  }

  return {
    el,
    sync() {
      if (State.view !== "agenda") {
        wasOn = false;
        return;
      }
      if (!wasOn) {
        wasOn = true;
        drawn = "";
        selected = null;
        month = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
        monthEvents = null;
        void IlhaInfo.refresh(true);
        void IlhaInfo.refreshWeather();
        void loadMonth();
      } else if (
        monthKey &&
        monthEvents !== null &&
        !IlhaInfo.months.has(monthKey)
      ) {
        monthEvents = null;
        void loadMonth();
      }
      // Redesenha quando algo mudou ou a cada minuto (os rótulos "Em 15 min").
      const key = [
        IlhaInfo.loadedAt,
        IlhaInfo.weatherLoadedAt,
        monthEvents?.length ?? -1,
        Math.floor(Date.now() / 60_000),
        String(selected),
        dayKey(month),
      ].join("|");
      if (key === drawn) return;
      drawn = key;
      draw();
    },
  };
}
