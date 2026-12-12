import {
  readBookings,
  dayKey,
  monthDays,
  monthIndex,
  type Booking,
} from "../core/calendar";
import { h, clear, scrollableRegion } from "./dom";
import { language, t } from "../i18n/i18n";

/** Month → day → booking, inside the existing integration detail card. */
export function calendarDetail(
  data: Record<string, unknown>,
  close: () => void,
  open: () => void,
): HTMLElement {
  const root = h("div", { class: "int-card cal-card" });
  const bookings = readBookings(data.bookings);
  const from = new Date(Number(data.rangeStart)),
    until = new Date(Number(data.rangeEnd));
  if (
    !bookings ||
    !Number.isFinite(from.getTime()) ||
    !Number.isFinite(until.getTime())
  ) {
    root.append(
      h("div", { class: "int-status", text: t("Unexpected API response.") }),
      h("button", { class: "link-btn", text: t("Back"), onclick: close }),
    );
    return root;
  }
  const firstDay = dayKey(from),
    lastDay = dayKey(until);
  let month = new Date(from.getFullYear(), from.getMonth(), 1);
  let selectedDay: Date | null = null;
  let selectedBooking: Booking | null = null;
  const dateText = (date: Date) =>
    date.toLocaleDateString(language(), {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  const timeText = (date: Date) =>
    date.toLocaleTimeString(language(), { hour: "2-digit", minute: "2-digit" });
  const onDay = (day: Date) =>
    bookings.filter((b) => dayKey(b.start) === dayKey(day));
  function back() {
    if (selectedBooking) selectedBooking = null;
    else if (selectedDay) selectedDay = null;
    else {
      close();
      return;
    }
    render();
  }
  function render() {
    clear(root);
    const backButton = h("button", {
      class: "link-btn cal-back",
      text: t("Back"),
      onclick: back,
    });
    const title =
      selectedBooking?.title ||
      (selectedDay
        ? dateText(selectedDay)
        : month.toLocaleDateString(language(), {
            month: "long",
            year: "numeric",
          }));
    root.append(
      h(
        "div",
        { class: "int-head" },
        backButton,
        h("b", {
          text: title,
          style: "overflow:hidden;text-overflow:ellipsis;white-space:nowrap",
        }),
      ),
    );
    // The only part that scrolls: the head, the month's navigation and the Open action always fit the card.
    const body = scrollableRegion(
      h("div", { class: "int-detail-body cal-body" }),
      title,
    );
    if (selectedBooking) {
      const booking = selectedBooking;
      body.append(
        h("div", { class: "int-status", text: dateText(booking.start) }),
        h("div", {
          class: "int-status",
          text: `${timeText(booking.start)} – ${dayKey(booking.start) === dayKey(booking.end) ? "" : `${dateText(booking.end)} `}${timeText(booking.end)}`,
        }),
      );
      for (const text of [
        booking.attendeeName,
        booking.attendeeEmail,
        booking.attendeeNotes,
      ]) {
        if (text)
          body.append(
            h("div", {
              class: "int-status",
              style: "white-space:pre-wrap;overflow-wrap:anywhere",
              text,
            }),
          );
      }
    } else if (selectedDay) {
      const dayBookings = onDay(selectedDay);
      if (!dayBookings.length)
        body.append(
          h("div", { class: "int-empty", text: t("No calls scheduled") }),
        );
      for (const booking of dayBookings)
        body.append(
          h(
            "button",
            {
              class: "int-row cal-booking",
              style: "width:100%;text-align:start",
              "data-booking": booking.id,
              onclick: () => {
                selectedBooking = booking;
                render();
              },
            },
            h("span", { class: "int-time", text: timeText(booking.start) }),
            h("span", {
              class: "int-name",
              text: booking.title || t("Meeting"),
            }),
          ),
        );
    } else {
      const previous = h("button", {
        class: "link-btn cal-previous",
        text: t("Previous"),
        onclick: () => {
          month = new Date(month.getFullYear(), month.getMonth() - 1, 1);
          render();
        },
      });
      const next = h("button", {
        class: "link-btn cal-next",
        text: t("Next"),
        onclick: () => {
          month = new Date(month.getFullYear(), month.getMonth() + 1, 1);
          render();
        },
      });
      previous.disabled = monthIndex(month) <= monthIndex(from);
      next.disabled = monthIndex(month) >= monthIndex(until);
      const weekdays = h("div", { class: "cal-weekdays" });
      for (let day = 0; day < 7; day++)
        weekdays.append(
          h("span", {
            text: new Date(2024, 0, 1 + day).toLocaleDateString(language(), {
              weekday: "short",
            }),
          }),
        );
      root.append(
        h(
          "div",
          {
            class: "int-actions cal-nav",
            style: "justify-content:space-between",
          },
          previous,
          h("button", {
            class: "link-btn",
            text: t("Today"),
            onclick: () => {
              month = new Date(from.getFullYear(), from.getMonth(), 1);
              render();
            },
          }),
          next,
        ),
        weekdays,
      );
      const grid = h("div", { class: "cal-grid" });
      for (const date of monthDays(month)) {
        const key = dayKey(date),
          count = onDay(date).length;
        const button = h("button", {
          class: "link-btn cal-day",
          "data-day": key,
          "aria-label": `${dateText(date)} · ${count}`,
          style: count ? "background:#C9956A25;color:#C9956A" : undefined,
          text: `${date.getDate()}${count ? " •" : ""}`,
          onclick: () => {
            selectedDay = date;
            render();
          },
        });
        button.disabled =
          date.getMonth() !== month.getMonth() ||
          key < firstDay ||
          key > lastDay;
        grid.append(button);
      }
      body.append(grid);
    }
    root.append(
      body,
      h(
        "div",
        { class: "int-actions" },
        h("button", {
          class: "link-btn",
          text: t("Open {name}", { name: "Cal.com" }),
          onclick: open,
        }),
      ),
    );
  }
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      back();
    }
  });
  render();
  return root;
}

export interface GoogleAgendaCardModel {
  state: "not_connected" | "reconnect" | "offline" | "empty" | "ready";
  accountEmail: string | null;
  calendarName: string;
  stale: boolean;
  events: Array<{
    id: string;
    summary: string;
    start: string;
    allDay: boolean;
    timeZone?: string | null;
  }>;
}

const AGENDA_STATE_TEXT = {
  not_connected: "Não conectado",
  reconnect: "Reconectar",
  offline: "Sem conexão",
  empty: "Sem eventos",
  ready: "",
} as const;

function agendaWhen(event: GoogleAgendaCardModel["events"][number]): string {
  const zone = event.timeZone ? ` · ${event.timeZone}` : "";
  if (event.allDay) {
    const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(event.start);
    return day
      ? `${day[3]}/${day[2]} · Dia inteiro${zone}`
      : `${event.start} · Dia inteiro${zone}`;
  }
  const clock = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(event.start);
  if (!clock) return `${event.start}${zone}`;
  return `${clock[3]}/${clock[2]} ${clock[4]}:${clock[5]}${zone}`;
}

/** Cartão só de leitura. Não cria, edita nem convida. */
export function googleAgendaCard(model: GoogleAgendaCardModel): HTMLElement {
  const root = h("div", {
    class: "int-card google-agenda-card",
    "data-state": model.state,
  });
  root.append(
    h("div", { class: "int-head" }, h("b", { text: "Google Agenda" })),
  );
  if (model.state !== "not_connected") {
    const who = [model.accountEmail, model.calendarName || "principal"]
      .filter((part) => part && part.length > 0)
      .join(" · ");
    if (who)
      root.append(
        h("div", { class: "int-status google-agenda-account", text: who }),
      );
  }
  const label = AGENDA_STATE_TEXT[model.state];
  if (label)
    root.append(
      h("div", { class: "int-empty google-agenda-state", text: label }),
    );
  const showEvents =
    model.state === "ready" ||
    (model.state === "offline" && model.stale && model.events.length > 0);
  if (showEvents) {
    const rows = h("div", { class: "int-rows tight google-agenda-events" });
    for (const event of model.events.slice(0, 4)) {
      rows.append(
        h(
          "div",
          { class: "int-row", "data-event-id": event.id },
          h("span", { class: "int-time", text: agendaWhen(event) }),
          h("span", { class: "int-name", text: event.summary }),
        ),
      );
    }
    root.append(rows);
  }
  return root;
}
