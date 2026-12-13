// Página "Resumo e vigias" do Hub (J9): o resumo do dia, o aviso antes do compromisso e os vigias.
// Tudo vem desligado e só o dono liga. Os vigias nunca chamam um modelo. Não há timer: a página lê
// quando abre e quando o Rust avisa que mudou. O nome de uma conversa entra na tela como texto
// (textContent), nunca como HTML.

import { clear, h } from "../../views/dom";
import { onEvent } from "../../core/bridge";
import {
  KINDS,
  VigiaBridge,
  ciDetail,
  ciLabel,
  clampInterval,
  clock,
  failureNote,
  kindLabel,
  kindNote,
  needsTarget,
  nextLabel,
  resultLabel,
  targetError,
  timeLabel,
  type HistEntry,
  type VigiaKind,
  type VigiaResult,
  type VigiaView,
  type Watcher,
} from "../../core/vigia";
import { t } from "../../i18n/i18n";
import type { HubContext } from "../shell";
import { button, emptyState, errorState, select, toggle } from "../ui";

export async function vigiaPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "vigia",
      t("Summary and watchers"),
      t(
        "A daily summary, watchers that only warn you when something changes and a notice 30 minutes before an appointment. Everything is off until you turn it on; watchers never call a model.",
      ),
      [],
      true,
    ),
  );
  const message = h("div", { class: "hub-note ac-error", role: "alert" });
  const stateBox = h("div", { class: "hub-state-slot" });
  const summaryBox = h("div", { class: "av-settings" });
  const beforeBox = h("div", { class: "av-settings" });
  const listBox = h("div", { class: "av-list" });
  const addBox = h("div", { class: "av-settings" });
  page.append(message, stateBox, summaryBox, beforeBox, listBox, addBox);

  let view: VigiaView | null = null;
  let left = false;
  let loading = false;
  // O que o dono está escrevendo no formulário de novo vigia; não se perde ao redesenhar.
  let draft: { kind: VigiaKind; target: string; interval: number } = {
    kind: "message",
    target: "",
    interval: 5,
  };

  function show(result: VigiaResult<VigiaView>) {
    if (left) return;
    message.textContent = "";
    if (!result.ok) {
      if (!view) {
        clear(summaryBox);
        clear(beforeBox);
        clear(listBox);
        clear(addBox);
        clear(stateBox);
        stateBox.append(
          errorState(
            "Não foi possível carregar os vigias",
            result.error ||
              "Não foi possível carregar o resumo e os vigias agora. Tente novamente em instantes.",
            () => reload(),
            "Tentar de novo",
          ),
        );
      } else {
        message.textContent = result.error;
      }
      return;
    }
    clear(stateBox);
    view = result.value;
    draw();
  }

  function numberInput(
    value: number,
    min: number,
    max: number,
    label: string,
    onChange: (n: number) => void,
  ): HTMLInputElement {
    const input = h("input", {
      type: "number",
      class: "hub-input",
      min: String(min),
      max: String(max),
      value: String(value),
      "aria-label": label,
    }) as HTMLInputElement;
    input.addEventListener("change", () => onChange(Number(input.value)));
    return input;
  }

  function drawSummary(v: VigiaView) {
    clear(summaryBox);
    let hour = v.summaryHour;
    let minute = v.summaryMin;
    const save = (on: boolean) =>
      void VigiaBridge.setSummary(on, hour, minute).then(show);
    const hourInput = numberInput(hour, 0, 23, t("Summary hour"), (n) => {
      hour = Math.min(23, Math.max(0, Math.round(n) || 0));
      if (v.summaryOn) save(true);
    });
    const minuteInput = numberInput(minute, 0, 59, t("Summary minute"), (n) => {
      minute = Math.min(59, Math.max(0, Math.round(n) || 0));
      if (v.summaryOn) save(true);
    });
    summaryBox.append(
      h("div", { class: "av-title", text: t("Daily summary") }),
      h("div", {
        class: "hub-note",
        text: t(
          "Counts of what needs you: conversations, tasks, appointments, e-mails, Orbit, quota, CI and local builds. If the computer was off, it goes out the first time Lumen opens after the chosen time.",
        ),
      }),
      h(
        "div",
        { class: "av-actions" },
        toggle(v.summaryOn, (on) => save(on), t("Daily summary")),
        h("span", { text: t("Send the summary every day at") }),
        hourInput,
        h("span", { text: ":" }),
        minuteInput,
        h("span", { class: "hub-note", text: timeLabel(hour, minute) }),
      ),
      h(
        "div",
        { class: "av-actions" },
        button(
          t("Send the summary now"),
          () => void VigiaBridge.summaryNow().then(show),
          "",
          true,
        ),
      ),
      h("div", {
        class: "hub-note",
        text: v.ownChat
          ? t("It goes to the island and to the “Message yourself” chat.")
          : t(
              "The “Message yourself” chat is off: the summary only goes to the island and the notification.",
            ),
      }),
      h("div", {
        class: "hub-note",
        text: t(
          "Quiet hours and the grouping of notices are the ones on the Notices page.",
        ),
      }),
    );
    for (const entry of v.recent) summaryBox.append(historyLine(entry));
  }

  function drawBefore(v: VigiaView) {
    clear(beforeBox);
    beforeBox.append(
      h("div", { class: "av-title", text: t("Notice before an appointment") }),
      h("div", {
        class: "hub-note",
        text: t(
          "30 minutes before an event on your agenda, Lumen sends the latest messages with the person, the linked tasks and the open promises. It is the one notice that goes out at once, outside the quiet hours.",
        ),
      }),
      h(
        "div",
        { class: "av-actions" },
        toggle(
          v.beforeOn,
          (on) => void VigiaBridge.setBefore(on).then(show),
          t("Notice before an appointment"),
        ),
      ),
    );
  }

  function historyLine(entry: HistEntry): HTMLElement {
    return h("div", {
      class: "hub-note",
      text: `${clock(entry.atMs)} · ${resultLabel(entry.result)}`,
    });
  }

  function watcherCard(w: Watcher): HTMLElement {
    const interval = numberInput(
      w.intervalMin,
      view?.minInterval ?? 1,
      view?.maxInterval ?? 1440,
      t("Interval in minutes"),
      (n) => {
        void VigiaBridge.setInterval(
          w.id,
          clampInterval(n, view?.minInterval, view?.maxInterval),
        ).then(show);
      },
    );
    const card = h("div", {
      class: "av-card",
      "data-kind": w.kind,
      "data-state": w.enabled ? "on" : "off",
    });
    card.append(h("div", { class: "av-title", text: kindLabel(w.kind) }));
    if (w.target) card.append(h("div", { class: "av-quote", text: w.target }));
    if (w.ci) {
      card.append(h("div", { class: "hub-note", text: ciLabel(w.ci) }));
      const detail = ciDetail(w.ci);
      if (detail) card.append(h("div", { class: "hub-note", text: detail }));
    }
    card.append(
      h(
        "div",
        { class: "av-actions" },
        toggle(
          w.enabled,
          (on) => void VigiaBridge.setEnabled(w.id, on).then(show),
          kindLabel(w.kind),
        ),
        h("span", { text: t("Every {count} min", { count: "" }).trim() }),
        interval,
      ),
    );
    const next = nextLabel(w);
    if (next) card.append(h("div", { class: "hub-note", text: next }));
    const failures = failureNote(w);
    if (failures)
      card.append(h("div", { class: "hub-note ac-error", text: failures }));
    if (w.history.length > 0) {
      card.append(h("div", { class: "hub-note", text: t("Last runs") }));
      for (const entry of w.history) card.append(historyLine(entry));
    }
    const actions = h("div", { class: "av-actions" });
    if (w.offByFailures) {
      actions.append(
        button(
          "Reativar vigia",
          () => void VigiaBridge.setEnabled(w.id, true).then(show),
          "primary",
          true,
        ),
      );
    }
    actions.append(
      button(
        t("Remove watcher"),
        () => void VigiaBridge.remove(w.id).then(show),
        "danger",
        true,
      ),
    );
    card.append(actions);
    return card;
  }

  function drawList(v: VigiaView) {
    clear(listBox);
    listBox.append(
      h("div", { class: "av-title", text: t("Watchers") }),
      h("div", {
        class: "hub-note",
        text: t(
          "A check missed while the computer was off is skipped, not made up, and 10 failures in a row turn a watcher off.",
        ),
      }),
    );
    if (v.vigias.length === 0) {
      const emptyCard = emptyState(
        t("No watchers yet."),
        "Crie um vigia para acompanhar conversas, e-mails, CI ou tarefas sem usar nenhum modelo de IA.",
        [
          button(
            t("Add a watcher"),
            () => {
              addBox.scrollIntoView?.({ behavior: "smooth", block: "center" });
              const firstControl = addBox.querySelector?.(
                "select, input",
              ) as HTMLElement | null;
              firstControl?.focus?.();
            },
            "primary",
            true,
          ),
        ],
      );
      emptyCard.classList.add("hub-state-compact");
      listBox.append(emptyCard);
    }
    for (const w of v.vigias) listBox.append(watcherCard(w));
  }

  function drawAdd(v: VigiaView) {
    clear(addBox);
    addBox.append(h("div", { class: "av-title", text: t("Add a watcher") }));
    const kinds = select(
      KINDS.map((k): [VigiaKind, string] => [k, kindLabel(k)]),
      draft.kind,
      (k) => {
        draft = { kind: k, target: "", interval: v.defaults[k] };
        draw();
      },
    );
    kinds.setAttribute("aria-label", t("Watcher type"));
    addBox.append(
      kinds,
      h("div", { class: "hub-note", text: kindNote(draft.kind) }),
    );
    if (needsTarget(draft.kind)) {
      if (draft.kind === "message") {
        const chats = select(
          [
            ["", t("Choose the conversation")] as [string, string],
            ...v.chats.map((c): [string, string] => [c.chatId, c.name]),
          ],
          draft.target,
          (id) => {
            draft.target = id;
          },
        );
        chats.setAttribute("aria-label", t("Conversation"));
        addBox.append(chats);
      } else {
        const placeholder =
          draft.kind === "ci"
            ? t("Repository (owner/name)")
            : t("Sender address (part of it)");
        const input = h("input", {
          type: "text",
          class: "hub-input",
          placeholder,
          "aria-label": placeholder,
          value: draft.target,
        }) as HTMLInputElement;
        input.addEventListener("input", () => {
          draft.target = input.value;
        });
        addBox.append(input);
      }
    }
    const every = numberInput(
      draft.interval,
      v.minInterval,
      v.maxInterval,
      t("Interval in minutes"),
      (n) => {
        draft.interval = clampInterval(n, v.minInterval, v.maxInterval);
      },
    );
    addBox.append(
      h(
        "div",
        { class: "av-actions" },
        h("span", { text: t("Every {count} min", { count: "" }).trim() }),
        every,
      ),
      h(
        "div",
        { class: "av-actions" },
        button(t("Add watcher"), add, "primary", true),
      ),
    );
  }

  function add() {
    if (!view) return;
    if (view.vigias.length >= view.maxVigias) {
      message.textContent = t("The limit of watchers was reached.");
      return;
    }
    const problem = needsTarget(draft.kind)
      ? targetError(draft.kind, draft.target)
      : null;
    if (problem) {
      message.textContent = problem;
      return;
    }
    void VigiaBridge.add(
      draft.kind,
      draft.target.trim(),
      clampInterval(draft.interval, view.minInterval, view.maxInterval),
    ).then((r) => {
      if (r.ok)
        draft = {
          kind: draft.kind,
          target: "",
          interval: view?.defaults[draft.kind] ?? draft.interval,
        };
      show(r);
    });
  }

  function draw() {
    if (!view) return;
    drawSummary(view);
    drawBefore(view);
    drawList(view);
    drawAdd(view);
  }

  const reload = () => {
    if (left || loading) return;
    loading = true;
    void VigiaBridge.view()
      .then((r) => {
        // Uma leitura nova não apaga o que o dono estava escrevendo no formulário.
        if (r.ok && !view)
          draft = { ...draft, interval: r.value.defaults[draft.kind] };
        show(r);
      })
      .finally(() => {
        loading = false;
      });
  };
  const unlisten = await onEvent("vigia-changed", reload);
  reload();
  ctx.onLeave = () => {
    left = true;
    unlisten();
  };
}
