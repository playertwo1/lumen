// Página "Avisos" do Hub (J6): o que o Lumen avisou por conta própria (conversa esperando, promessa
// do dia, sugestões), as promessas tiradas das suas conversas com a data, o limite de cada conversa
// e o horário de silêncio. O Lumen só propõe: aqui o dono dispensa, marca como feita ou preenche
// uma data; nada é enviado nem gravado fora do Lumen. Não há timer: a página lê quando abre e
// quando o Rust avisa que mudou. Todo texto de conversa entra na tela como texto (textContent).

import { clear, h } from "../../views/dom";
import { TasksBridge, onEvent } from "../../core/bridge";
import {
  AvisosBridge,
  MAX_HOURS,
  MIN_HOURS,
  avisoNote,
  avisoTitle,
  clampHours,
  hourLabel,
  hoursLabel,
  openPromises,
  promiseTaskDraft,
  promiseWhen,
  type Aviso,
  type AvisosResult,
  type AvisosView,
  type PromiseCard,
} from "../../core/avisos";
import { t } from "../../i18n/i18n";
import type { HubContext } from "../shell";
import {
  assistantCard,
  contextualButton,
  contextualLabel,
  sectionHeading,
} from "../ui";

export async function avisosPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "avisos",
      t("Notices"),
      t(
        "What Lumen noticed on its own: conversations waiting, promises and suggestions. It only proposes; nothing is sent or saved without your click.",
      ),
      [],
      true,
    ),
  );
  const message = h("div", { class: "hub-note ac-error", role: "alert" });
  const brain = h("div", { class: "hub-note" });
  const noticesBox = h("div", { class: "av-list" });
  const promisesBox = h("div", { class: "av-list" });
  const settingsBox = h("div", { class: "av-settings" });
  page.append(message, brain, noticesBox, promisesBox, settingsBox);

  let view: AvisosView | null = null;
  let left = false;

  function show(result: AvisosResult<AvisosView>) {
    message.textContent = "";
    if (!result.ok) {
      message.textContent = result.error;
      return;
    }
    view = result.value;
    draw();
  }

  function noticeCard(a: Aviso): HTMLElement {
    const title = avisoTitle(a);
    const context = a.text ? `${title} — ${a.text}` : title;
    const actions = h("div", { class: "av-actions" });
    if (a.kind === "waiting")
      actions.append(
        contextualButton(
          t("Open the board"),
          context,
          () => ctx.navigate("kanban"),
          "primary",
          true,
        ),
      );
    if (a.kind === "suggestion" && a.sub === "agenda")
      actions.append(
        contextualButton(
          t("Open the Agenda"),
          context,
          () => ctx.navigate("agenda"),
          "primary",
          true,
        ),
      );
    actions.append(
      contextualButton(
        t("Dismiss"),
        context,
        () => void AvisosBridge.dismiss(a.id).then(show),
        "",
        true,
      ),
    );
    const { el: card, heading } = assistantCard(title, {
      className: "av-card",
      headingClassName: "av-title",
      attrs: { "data-kind": a.kind },
    });
    card.append(heading);
    if (a.text) card.append(h("div", { class: "av-quote", text: a.text }));
    card.append(h("div", { class: "hub-note", text: avisoNote(a) }), actions);
    return card;
  }

  function promiseCard(p: PromiseCard): HTMLElement {
    const titleText = p.name
      ? t("You promised {name}", { name: p.name })
      : t("You made a promise");
    const context = p.name ? `${p.name} — ${p.said}` : p.said || titleText;
    const date = h("input", {
      type: "date",
      class: "hub-input",
      value: p.date ?? "",
      "aria-label": contextualLabel(t("Date"), context),
    }) as HTMLInputElement;
    const actions = h("div", { class: "av-actions" });
    actions.append(
      date,
      contextualButton(
        t("Save date"),
        context,
        () => {
          if (date.value)
            void AvisosBridge.setPromiseDate(p.id, date.value).then(show);
        },
        "",
        true,
      ),
      contextualButton(
        t("Done"),
        context,
        () => void AvisosBridge.closePromise(p.id, true).then(show),
        "primary",
        true,
      ),
      contextualButton(
        t("Dismiss"),
        context,
        () => void AvisosBridge.closePromise(p.id, false).then(show),
        "",
        true,
      ),
      contextualButton(
        t("Make it a task"),
        context,
        () => openDraft(),
        "",
        true,
      ),
    );
    const draftSlot = h("div");
    const { el: card, heading } = assistantCard(titleText, {
      className: "av-card",
      headingClassName: "av-title",
      attrs: { "data-state": p.state },
    });
    card.append(heading, h("div", { class: "hub-note", text: promiseWhen(p) }));
    for (const m of p.context)
      card.append(h("div", { class: "av-context", text: m.text }));
    card.append(
      h("div", { class: "av-quote", text: p.said }),
      actions,
      draftSlot,
    );

    // J10.4: o cartão de proposta, ali mesmo. Só o clique em "Confirm task" grava.
    function openDraft() {
      if (draftSlot.childNodes.length > 0) return;
      const draft = promiseTaskDraft(p);
      const title = h("input", {
        type: "text",
        class: "hub-input",
        value: draft.title,
        "aria-label": t("Task title"),
      }) as HTMLInputElement;
      const day = h("input", {
        type: "date",
        class: "hub-input",
        value: draft.date ?? "",
        "aria-label": contextualLabel(t("Date"), context),
      }) as HTMLInputElement;
      title.value = draft.title;
      day.value = draft.date ?? "";
      const status = h("div", { class: "hub-note" });
      const confirm = contextualButton(
        t("Confirm task"),
        context,
        () => {
          const text = title.value.trim();
          if (!text) {
            status.textContent = t("Write the task title first.");
            return;
          }
          confirm.disabled = true;
          TasksBridge.confirmProposal({ text, due_date: day.value || null })
            .then(() => {
              clear(draftSlot);
              draftSlot.append(
                h("div", { class: "hub-note", text: t("Task saved.") }),
              );
            })
            .catch(() => {
              confirm.disabled = false;
              status.textContent = t("The task was not saved.");
            });
        },
        "primary",
        true,
      );
      const cancel = contextualButton(
        t("Cancel"),
        context,
        () => clear(draftSlot),
        "",
        true,
      );
      draftSlot.append(
        h("h4", {
          class: "hub-sub-heading av-title",
          text: t("Task proposal"),
        }),
        h("div", { class: "av-actions" }, title, day),
        status,
        h("div", { class: "av-actions" }, confirm, cancel),
      );
      title.focus();
    }
    return card;
  }

  function drawSettings(v: AvisosView) {
    clear(settingsBox);
    const quiet = (id: "start" | "end") => {
      const select = h("select", {
        class: "hub-input",
        "aria-label": id === "start" ? t("Quiet from") : t("Quiet until"),
      }) as HTMLSelectElement;
      const range =
        id === "start"
          ? Array.from({ length: 24 }, (_, i) => i + 1)
          : Array.from({ length: 24 }, (_, i) => i);
      for (const hour of range)
        select.append(
          h("option", { value: String(hour), text: hourLabel(hour) }),
        );
      select.value = String(id === "start" ? v.quietStart : v.quietEnd);
      return select;
    };
    const start = quiet("start");
    const end = quiet("end");
    const apply = () =>
      void AvisosBridge.setQuiet(Number(start.value), Number(end.value)).then(
        show,
      );
    start.addEventListener("change", apply);
    end.addEventListener("change", apply);
    settingsBox.append(
      sectionHeading(t("Quiet hours"), "av-title"),
      h("div", {
        class: "hub-note",
        text: t(
          "Nothing is announced in this window. Only a conversation waiting goes out at once; the rest is grouped every {count} h.",
          { count: String(v.groupHours) },
        ),
      }),
      h("div", { class: "av-actions" }, start, end),
    );
    const limits = h("div", { class: "av-limits" });
    for (const c of v.chats) {
      const input = h("input", {
        type: "number",
        class: "hub-input",
        min: String(MIN_HOURS),
        max: String(MAX_HOURS),
        value: String(c.hours),
        "aria-label": c.name,
      }) as HTMLInputElement;
      input.addEventListener(
        "change",
        () =>
          void AvisosBridge.setLimit(
            c.chatId,
            clampHours(Number(input.value)),
          ).then(show),
      );
      limits.append(
        h("label", { class: "av-limit" }, h("span", { text: c.name }), input),
      );
    }
    if (v.chats.length > 0) {
      settingsBox.append(
        sectionHeading(t("Waiting limit per conversation"), "av-title"),
        h("div", {
          class: "hub-note",
          text: t(
            "A conversation without your reply becomes a notice after this many hours. The default is {hours}.",
            { hours: hoursLabel(v.defaultHours) },
          ),
        }),
        limits,
      );
    }
  }

  function draw() {
    if (!view) return;
    brain.textContent =
      view.brain === "noQuota"
        ? t("Both subscriptions are under 10%: Lumen stopped analysing.")
        : view.isQuiet
          ? t("Quiet hours now: notices wait.")
          : "";
    brain.hidden = brain.textContent === "";
    clear(noticesBox);
    noticesBox.append(sectionHeading(t("Notices"), "av-title"));
    if (view.avisos.length === 0)
      noticesBox.append(
        h("div", { class: "hub-note", text: t("No notices right now.") }),
      );
    for (const a of view.avisos) noticesBox.append(noticeCard(a));
    clear(promisesBox);
    const promises = openPromises(view.promises);
    promisesBox.append(sectionHeading(t("Your promises"), "av-title"));
    if (promises.length === 0)
      promisesBox.append(
        h("div", {
          class: "hub-note",
          text: t("No promises found in your conversations."),
        }),
      );
    for (const p of promises) promisesBox.append(promiseCard(p));
    drawSettings(view);
  }

  const reload = () => {
    if (!left) void AvisosBridge.view().then(show);
  };
  const unlisten = await onEvent("proativo-changed", reload);
  reload();
  ctx.onLeave = () => {
    left = true;
    unlisten();
  };
}
