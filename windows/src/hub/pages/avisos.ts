// Página "Avisos" do Hub (J6): o que o Lumen avisou por conta própria (conversa esperando, promessa
// do dia, sugestões), as promessas tiradas das suas conversas com a data, o limite de cada conversa
// e o horário de silêncio. O Lumen só propõe: aqui o dono dispensa, marca como feita ou preenche
// uma data; nada é enviado nem gravado fora do Lumen. Não há timer: a página lê quando abre e
// quando o Rust avisa que mudou. Todo texto de conversa entra na tela como texto (textContent).

import {
  type Aviso,
  AvisosBridge,
  type AvisosResult,
  type AvisosView,
  avisoNote,
  avisoTitle,
  clampFollowupDays,
  clampHours,
  DEFAULT_FOLLOWUP_DAYS,
  daysLabel,
  hourLabel,
  hoursLabel,
  MAX_FOLLOWUP_DAYS,
  MAX_HOURS,
  MIN_FOLLOWUP_DAYS,
  MIN_HOURS,
  openPromises,
  type PromiseCard,
  promiseTaskDraft,
  promiseWhen,
  ruleSentence,
} from "../../core/avisos";
import { Bridge, onEvent, TasksBridge } from "../../core/bridge";
import { liveBannerSlot, statusBanner } from "../../core/live-region";
import { t } from "../../i18n/i18n";
import { clear, h, setExpanded } from "../../views/dom";
import type { HubContext } from "../shell";
import {
  anchor,
  assistantCard,
  button,
  contextualButton,
  contextualLabel,
  createInlineConfirmScope,
  emptyState,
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
  const message = liveBannerSlot({
    class: "hub-note ac-error",
    politeness: "assertive",
  });
  const brain = h("div", { class: "hub-note" });
  const pausedBox = h("div", { class: "av-list" });
  const ruleDeleteConfirm = createInlineConfirmScope();
  const noticesBox = h("div", { class: "av-list" });
  const heldBox = h("div", { class: "av-list" });
  const promisesBox = h("div", { class: "av-list" });
  const settingsBox = anchor(
    "avisos.quiet",
    h("div", { class: "av-settings" }),
  );
  page.append(
    message.el,
    brain,
    pausedBox,
    noticesBox,
    heldBox,
    promisesBox,
    settingsBox,
  );

  let view: AvisosView | null = null;
  let left = false;

  function show(result: AvisosResult<AvisosView>) {
    message.clear();
    if (!result.ok) {
      message.show(result.error, { force: true });
      return;
    }
    view = result.value;
    draw();
  }

  function noticeCard(a: Aviso): HTMLElement {
    const title = avisoTitle(a);
    const context = a.text ? `${title} — ${a.text}` : title;
    const actions = h("div", { class: "av-actions" });
    const feedbackSlot = h("div", { class: "av-feedback" });
    if (a.kind === "waiting")
      actions.append(
        contextualButton(
          t("Open the board"),
          context,
          () => {
            void Bridge.proativoRegistrar("waiting", "clicou");
            ctx.navigate("kanban");
          },
          "primary",
          true,
        ),
      );
    if (a.kind === "followUp")
      actions.append(
        button(
          t("Follow up"),
          () =>
            void AvisosBridge.followUpDraft(a.id).then((res) => {
              show(res);
              if (res.ok) ctx.navigate("kanban");
            }),
          "primary",
          true,
        ),
      );
    if (a.kind === "suggestion" && a.sub === "agenda")
      actions.append(
        contextualButton(
          t("Open the Agenda"),
          context,
          () => {
            void Bridge.proativoRegistrar("suggestion", "clicou");
            ctx.navigate("agenda");
          },
          "primary",
          true,
        ),
      );
    if (a.kind === "suggestion" && a.sub === "rotina")
      actions.append(
        button(
          t("Create routine"),
          () =>
            void AvisosBridge.proposeRoutine(a.id).then((res) => {
              show(res);
              if (res.ok) ctx.navigate("rotinas");
            }),
          "primary",
          true,
        ),
      );
    const hasFeedbackDisclosure =
      a.kind === "waiting" ||
      a.kind === "followUp" ||
      a.kind === "suggestion" ||
      a.kind === "promise";
    const focusFirstFeedback = () =>
      (
        feedbackSlot.querySelectorAll("button")[0] as HTMLElement | undefined
      )?.focus?.();
    const closeFeedback = (restoreFocus = true) => {
      if (feedbackSlot.childNodes.length === 0) return;
      clear(feedbackSlot);
      if (hasFeedbackDisclosure) {
        setExpanded(notUsefulBtn, false, { controls: feedbackSlot });
      }
      if (restoreFocus) notUsefulBtn.focus?.();
    };
    const notUsefulBtn = contextualButton(
      "Não foi útil",
      context,
      () => {
        if (feedbackSlot.childNodes.length > 0) {
          closeFeedback();
          return;
        }
        if (a.kind === "waiting") {
          feedbackSlot.append(
            h(
              "div",
              { class: "av-actions" },
              contextualButton(
                "Não avisar mais sobre esta conversa",
                context,
                () => void AvisosBridge.feedback(a.id, "muteChat").then(show),
                "",
                true,
              ),
              contextualButton(
                "Esperar mais antes de avisar",
                context,
                () => void AvisosBridge.feedback(a.id, "waitMore").then(show),
                "",
                true,
              ),
              contextualButton(
                t("Cancel"),
                context,
                () => closeFeedback(),
                "",
                true,
              ),
            ),
          );
          setExpanded(notUsefulBtn, true, { controls: feedbackSlot });
          focusFirstFeedback();
          return;
        }
        if (a.kind === "followUp") {
          feedbackSlot.append(
            h(
              "div",
              { class: "av-actions" },
              button(
                "Não avisar mais sobre esta conversa",
                () => void AvisosBridge.feedback(a.id, "muteChat").then(show),
                "",
                true,
              ),
              button(
                "Apenas este aviso",
                () => void AvisosBridge.feedback(a.id, "notUseful").then(show),
                "",
                true,
              ),
              button(t("Cancel"), () => closeFeedback(), "", true),
            ),
          );
          setExpanded(notUsefulBtn, true, { controls: feedbackSlot });
          focusFirstFeedback();
          return;
        }
        if (a.kind === "suggestion") {
          const label =
            a.sub === "agenda"
              ? "Não avisar mais sobre sugestões de agenda"
              : "Não avisar mais sobre sugestões de rotina";
          feedbackSlot.append(
            h(
              "div",
              { class: "av-actions" },
              contextualButton(
                label,
                context,
                () =>
                  void AvisosBridge.feedback(a.id, "muteSuggestion").then(show),
                "",
                true,
              ),
              contextualButton(
                t("Cancel"),
                context,
                () => closeFeedback(),
                "",
                true,
              ),
            ),
          );
          setExpanded(notUsefulBtn, true, { controls: feedbackSlot });
          focusFirstFeedback();
          return;
        }
        if (a.kind === "promise") {
          feedbackSlot.append(
            h(
              "div",
              { class: "av-actions" },
              contextualButton(
                "Não avisar mais sobre esta conversa",
                context,
                () => void AvisosBridge.feedback(a.id, "muteChat").then(show),
                "",
                true,
              ),
              contextualButton(
                t("Cancel"),
                context,
                () => closeFeedback(),
                "",
                true,
              ),
            ),
          );
          setExpanded(notUsefulBtn, true, { controls: feedbackSlot });
          focusFirstFeedback();
          return;
        }
        void AvisosBridge.feedback(a.id, "notUseful").then(show);
      },
      "",
      true,
    );
    if (hasFeedbackDisclosure) {
      setExpanded(notUsefulBtn, false, {
        controls: feedbackSlot,
        controlsIdPrefix: "av-feedback",
      });
      feedbackSlot.addEventListener("keydown", (e) => {
        if ((e as KeyboardEvent).key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeFeedback(true);
        }
      });
    }
    actions.append(
      contextualButton(
        "Útil",
        context,
        () => void AvisosBridge.feedback(a.id, "useful").then(show),
        "",
        true,
      ),
      notUsefulBtn,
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
    card.append(
      h("div", { class: "hub-note", text: avisoNote(a) }),
      actions,
      feedbackSlot,
    );
    return card;
  }

  function heldCard(a: Aviso): HTMLElement {
    const title = avisoTitle(a);
    const context = a.text ? `${title} — ${a.text}` : title;
    const actions = h(
      "div",
      { class: "av-actions" },
      contextualButton(
        t("Notify now"),
        context,
        () => void AvisosBridge.releaseHeld(a.id).then(show),
        "primary",
        true,
      ),
    );
    const { el: card, heading } = assistantCard(title, {
      className: "av-card",
      headingClassName: "av-title",
      attrs: { "data-kind": a.kind, "data-held": "true" },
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
    const draftSlot = h("div");
    const makeTaskBtn = contextualButton(
      t("Make it a task"),
      context,
      () => openDraft(),
      "",
      true,
    );
    setExpanded(makeTaskBtn, false, {
      controls: draftSlot,
      controlsIdPrefix: "av-draft",
    });
    const closeDraft = (restoreFocus = false) => {
      clear(draftSlot);
      setExpanded(makeTaskBtn, false, { controls: draftSlot });
      if (restoreFocus) makeTaskBtn.focus?.();
    };
    draftSlot.addEventListener("keydown", (e) => {
      if ((e as KeyboardEvent).key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeDraft(true);
      }
    });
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
      makeTaskBtn,
    );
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
      makeTaskBtn.setAttribute("aria-expanded", "true");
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
      const status = liveBannerSlot({
        class: "hub-note",
        politeness: "assertive",
      });
      const confirm = contextualButton(
        t("Confirm task"),
        context,
        () => {
          const text = title.value.trim();
          if (!text) {
            status.show(t("Write the task title first."), { force: true });
            return;
          }
          confirm.disabled = true;
          TasksBridge.confirmProposal({ text, due_date: day.value || null })
            .then(() => {
              closeDraft();
              draftSlot.append(
                statusBanner({ class: "hub-note", text: t("Task saved.") }),
              );
            })
            .catch(() => {
              confirm.disabled = false;
              status.show(t("The task was not saved."), { force: true });
            });
        },
        "primary",
        true,
      );
      const cancel = contextualButton(
        t("Cancel"),
        context,
        () => closeDraft(true),
        "",
        true,
      );
      draftSlot.append(
        h("h4", {
          class: "hub-sub-heading av-title",
          text: t("Task proposal"),
        }),
        h("div", { class: "av-actions" }, title, day),
        status.el,
        h("div", { class: "av-actions" }, confirm, cancel),
      );
      setExpanded(makeTaskBtn, true, { controls: draftSlot });
      title.focus();
    }
    return card;
  }

  function drawSettings(v: AvisosView) {
    ruleDeleteConfirm.close(false);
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
    const followupInput = h("input", {
      type: "number",
      class: "hub-input",
      min: String(MIN_FOLLOWUP_DAYS),
      max: String(MAX_FOLLOWUP_DAYS),
      value: String(v.followupDays ?? DEFAULT_FOLLOWUP_DAYS),
      "aria-label": t("Follow-up limit (days)"),
    }) as HTMLInputElement;
    followupInput.addEventListener(
      "change",
      () =>
        void AvisosBridge.setFollowupDays(
          clampFollowupDays(Number(followupInput.value)),
        ).then(show),
    );
    settingsBox.append(
      sectionHeading(t("Follow-up limit (days)"), "av-title"),
      h("div", {
        class: "hub-note",
        text: t(
          "Conversations where you sent the last message become a follow-up notice after this many days. The default is {days}.",
          { days: daysLabel(v.defaultFollowupDays ?? DEFAULT_FOLLOWUP_DAYS) },
        ),
      }),
      h("div", { class: "av-actions" }, followupInput),
    );
    const rules = v.rules ?? [];
    settingsBox.append(sectionHeading("O que o Lumen aprendeu", "av-title"));
    if (rules.length === 0) {
      const emptyCard = emptyState(
        "Nenhuma regra aprendida ainda.",
        "Quando você marcar um aviso como útil ou silenciar um tipo de assunto, o Lumen registra sua preferência aqui.",
        [
          button(
            "Abrir Quadro de conversas",
            () => ctx.navigate("kanban"),
            "",
            true,
          ),
        ],
      );
      emptyCard.classList.add("hub-state-compact");
      settingsBox.append(emptyCard);
    } else {
      const rulesBox = h("div", { class: "av-rules" });
      for (const r of rules) {
        const sentence = ruleSentence(r);
        const confirmSlot = h("div", { class: "hub-confirm-slot" });
        const deleteBtn = contextualButton(
          "Apagar",
          sentence,
          () => {
            ruleDeleteConfirm.open({
              message: t("Delete learned rule “{name}”?", { name: sentence }),
              trigger: deleteBtn,
              host: confirmSlot,
              onConfirm: () => void AvisosBridge.deleteRule(r.id).then(show),
            });
          },
          "",
          true,
        );
        rulesBox.append(
          h(
            "div",
            { class: "av-rule" },
            h("span", { class: "av-rule-text", text: sentence }),
            deleteBtn,
            confirmSlot,
          ),
        );
      }
      settingsBox.append(rulesBox);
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
    clear(pausedBox);
    pausedBox.hidden = !view.autoPaused;
    if (view.autoPaused) {
      pausedBox.append(
        h(
          "div",
          { class: "av-card", "data-kind": "autoPaused" },
          sectionHeading(t("Proactive notices paused"), "av-title"),
          h("div", {
            class: "hub-note",
            text: t(
              "I stopped notifying because nothing was opened for 5 days. Turn back on?",
            ),
          }),
          h(
            "div",
            { class: "av-actions" },
            button(
              t("Turn back on"),
              () => void AvisosBridge.resume().then(show),
              "primary",
              true,
            ),
          ),
        ),
      );
    }
    clear(noticesBox);
    noticesBox.append(sectionHeading(t("Notices"), "av-title"));
    if (view.avisos.length === 0) {
      const emptyCard = emptyState(
        t("No notices right now."),
        "Quando surgir uma conversa pendente ou um lembrete importante, o aviso aparece aqui.",
        [
          button(
            "Abrir Quadro de conversas",
            () => ctx.navigate("kanban"),
            "primary",
            true,
          ),
        ],
      );
      emptyCard.classList.add("hub-state-compact");
      noticesBox.append(emptyCard);
    }
    for (const a of view.avisos) noticesBox.append(noticeCard(a));
    clear(heldBox);
    heldBox.hidden = view.held.length === 0;
    if (view.held.length > 0) {
      heldBox.append(sectionHeading(t("Held notices"), "av-title"));
      for (const a of view.held) heldBox.append(heldCard(a));
    }
    clear(promisesBox);
    const promises = openPromises(view.promises);
    promisesBox.append(sectionHeading(t("Your promises"), "av-title"));
    if (promises.length === 0) {
      // With conversations already coming in, "connect your accounts" sent the owner to set up
      // what was already set up: the empty card only asks for a connection when there is none.
      const hasChats = view.chats.length > 0;
      const emptyCard = emptyState(
        t("No promises found in your conversations."),
        hasChats
          ? "O Lumen procura promessas nas mensagens novas das suas conversas; quando achar uma, ela aparece aqui com a data."
          : "Conecte suas contas para que o Lumen identifique compromissos assumidos em conversas.",
        hasChats
          ? []
          : [
              button(
                "Abrir Integrações",
                () => ctx.navigate("integrations"),
                "",
                true,
              ),
            ],
      );
      emptyCard.classList.add("hub-state-compact");
      promisesBox.append(emptyCard);
    }
    for (const p of promises) promisesBox.append(promiseCard(p));
    drawSettings(view);
  }

  const reload = (): Promise<void> => {
    if (left) return Promise.resolve();
    return AvisosBridge.view().then((result) => {
      if (!left) show(result);
    });
  };
  const unlisten = await onEvent("proativo-changed", () => {
    void reload();
  });
  ctx.onLeave = () => {
    left = true;
    unlisten();
  };
  await reload();
}
