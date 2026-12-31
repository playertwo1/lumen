// Página "Agenda" do Hub (J4): o dia e a semana com o Google Agenda e o Cal.com juntos (J4.1), as
// propostas de evento vindas das conversas e dos e-mails da conta pessoal (J4.2) e o plano do dia
// (J4.4). Nada é criado sozinho: o evento só nasce no clique de "Criar", e com convidados o clique
// de "Criar e convidar" vale uma vez por evento (J4.3). O plano é só proposta até o dono aceitar.
// O cartão de proposta (`proposalCard`) é o mesmo que o "Virar evento" do Anotador abre (J4.6).
// Todo texto de conversa, e-mail e evento entra na tela como texto (textContent), nunca como HTML.

import {
  AgendaBridge,
  type AgendaEvent,
  type AgendaView,
  addDays,
  ambiguityNote,
  blockLabel,
  blocksFit,
  cardReady,
  createLabel,
  dateIn,
  dayTitle,
  eventsOfDay,
  OWNER_ZONE,
  originLabel,
  type PlanBlock,
  type PlanView,
  type Proposal,
  parseGuests,
  shiftBlock,
  sourceName,
  sourceNote,
  visibleDays,
  whenLabel,
} from "../../core/agenda";
import { Bridge, onEvent } from "../../core/bridge";
import { FlowBridge } from "../../core/flow";
import {
  alertBanner,
  liveBannerSlot,
  resetBannerDedupe,
  statusBanner,
} from "../../core/live-region";
import { scrollIntoViewRespectingMotion } from "../../core/motion";
import { userErrorText } from "../../core/user-error";
import { t } from "../../i18n/runtime";
import { preserveFocusAroundRedraw } from "../../views/a11y";
import { clear, h } from "../../views/dom";
import { googleWizard } from "../conectar";
import type { HubContext } from "../shell";
import {
  assistantCard,
  button,
  cardHeading,
  contextualButton,
  contextualLabel,
  emptyState,
  errorState,
  loadingState,
  sectionHeading,
  segmented,
  anchor as setAnchor,
  setContextualLabel,
} from "../ui";

/** Os filhos que existem: `append` do DOM não aceita `null`. */
const some = (...nodes: (Node | null)[]): Node[] =>
  nodes.filter((n): n is Node => n !== null);

const DURATIONS = [15, 30, 45, 60, 90, 120];

/**
 * O cartão de uma proposta de evento. Data e hora que o Rust deu como ambíguas vêm vazias, com o
 * motivo ao lado: o dono preenche. "Criar" só liga com título, data e hora; com convidados o botão
 * muda e pede o clique de novo. `onDone` roda quando o evento nasce ou a proposta é dispensada.
 */
export function proposalCard(
  initial: Proposal,
  onDone: (created: boolean) => void,
): HTMLElement {
  let proposal = initial;
  let busy = false;
  const cardTitle =
    proposal.title || proposal.from || originLabel(proposal.origin);
  const { el: box, heading } = assistantCard(cardTitle, {
    className: "ag-card",
    headingClassName: "ag-card-title",
    attrs: { "data-origin": proposal.origin, "data-proposal-id": proposal.id },
  });
  box.tabIndex = -1;
  const title = h("input", {
    type: "text",
    class: "hub-input",
    value: proposal.title,
    maxlength: "200",
    "aria-label": contextualLabel(t("Title"), cardTitle),
  }) as HTMLInputElement;
  const date = h("input", {
    type: "date",
    class: "hub-input",
    value: proposal.date ?? "",
    "aria-label": contextualLabel(t("Date"), cardTitle),
  }) as HTMLInputElement;
  const time = h("input", {
    type: "time",
    class: "hub-input",
    value: proposal.time ?? "",
    "aria-label": contextualLabel(t("Time"), cardTitle),
  }) as HTMLInputElement;
  const duration = h("select", {
    class: "hub-input",
    "aria-label": contextualLabel(t("Duration"), cardTitle),
  }) as HTMLSelectElement;
  const lengths = DURATIONS.includes(proposal.durationMin)
    ? DURATIONS
    : [...DURATIONS, proposal.durationMin].sort((a, b) => a - b);
  for (const m of lengths)
    duration.append(
      h("option", {
        value: String(m),
        text: t("{count} min", { count: String(m) }),
      }),
    );
  duration.value = String(proposal.durationMin);
  const guests = h("input", {
    type: "text",
    class: "hub-input",
    value: "",
    placeholder: t("Guests (e-mails, optional)"),
    "aria-label": t("Guests (e-mails, optional)"),
  }) as HTMLInputElement;
  // As propriedades, não só os atributos: o campo vazio é "" e o do dono vale o que ele digitou.
  title.value = proposal.title;
  date.value = proposal.date ?? "";
  time.value = proposal.time ?? "";
  guests.value = "";
  const message = liveBannerSlot({
    class: "hub-note ac-error",
    politeness: "assertive",
  });
  const invite = h("label", { class: "ag-invite" });
  const inviteBox = h("input", { type: "checkbox" }) as HTMLInputElement;
  invite.append(
    inviteBox,
    h("span", {
      text: t("I confirm: these people will receive an invitation."),
    }),
  );
  const create = button("", () => void submit(), "primary", true);
  const dismiss = contextualButton(
    t("Dismiss"),
    cardTitle,
    () => void drop(),
    "",
    true,
  );

  const dateNote = ambiguityNote(proposal.dateNote, "date");
  const timeNote = ambiguityNote(proposal.timeNote, "time");
  const zoneNote = proposal.zone
    ? t("The text says {zone}: date and time count there.", {
        zone: proposal.zone.label,
      })
    : null;

  function sync() {
    const list = parseGuests(guests.value);
    invite.hidden = list.length === 0;
    if (list.length === 0) inviteBox.checked = false;
    const label = createLabel(list);
    create.textContent = label;
    setContextualLabel(create, label, title.value.trim() || cardTitle);
    const ready =
      cardReady(title.value, date.value, time.value) &&
      (list.length === 0 || inviteBox.checked) &&
      !busy;
    create.disabled = !ready;
    create.setAttribute("aria-disabled", String(!ready));
  }
  for (const el of [title, date, time]) el.addEventListener("input", sync);
  guests.addEventListener("input", sync);
  inviteBox.addEventListener("change", sync);

  async function submit() {
    if (busy) return;
    const list = parseGuests(guests.value);
    // O botão desligado já barra o clique; aqui se confere de novo.
    if (
      !cardReady(title.value, date.value, time.value) ||
      (list.length > 0 && !inviteBox.checked)
    )
      return;
    busy = true;
    sync();
    message.show(t("Creating…"), { politeness: "polite", force: true });
    const r = await AgendaBridge.create({
      id: proposal.id,
      token: proposal.token,
      title: title.value,
      date: date.value,
      time: time.value,
      durationMin: Number(duration.value),
      zone: proposal.zone?.name ?? null,
      guests: list,
      confirmed: true,
      guestsConfirmed: list.length > 0 && inviteBox.checked,
    });
    busy = false;
    if (!r.ok) {
      message.show(r.error, { politeness: "assertive", force: true });
    } else if (r.value.created) {
      clear(box);
      const createdActions = h("div", { class: "ag-actions" });
      if (r.value.created.link) {
        const link = r.value.created.link;
        createdActions.append(
          button(
            t("Open the event"),
            () => void Bridge.openUrl(link),
            "primary",
            true,
          ),
        );
      }
      createdActions.append(button(t("Close"), () => box.remove(), "", true));
      box.append(
        statusBanner({
          class: "hub-note",
          text: t("Event created in Google Calendar."),
        }),
        createdActions,
      );
      onDone(true);
      return;
    } else {
      message.show(r.value.error ?? t("Could not create the event."), {
        politeness: "assertive",
        force: true,
      });
      // O token foi gasto numa tentativa que falhou: o Rust devolve um novo.
      if (r.value.token) proposal = { ...proposal, token: r.value.token };
    }
    sync();
  }

  async function drop() {
    if (busy) return;
    busy = true;
    const r = await AgendaBridge.dismiss(proposal);
    busy = false;
    if (!r.ok) {
      message.show(r.error, { politeness: "assertive", force: true });
      sync();
      return;
    }
    onDone(false);
  }

  box.append(
    ...some(
      heading,
      h("div", {
        class: "hub-note",
        text: proposal.from
          ? `${originLabel(proposal.origin)} · ${proposal.from}`
          : originLabel(proposal.origin),
      }),
      proposal.excerpt
        ? h("div", { class: "ag-excerpt", text: proposal.excerpt })
        : null,
      h("div", { class: "ag-fields" }, title, date, time, duration),
      dateNote ? h("div", { class: "hub-note ag-why", text: dateNote }) : null,
      timeNote ? h("div", { class: "hub-note ag-why", text: timeNote }) : null,
      zoneNote ? h("div", { class: "hub-note", text: zoneNote }) : null,
      guests,
      invite,
      message.el,
      h("div", { class: "ag-actions" }, create, dismiss),
      h("div", {
        class: "hub-note",
        text: t("Nothing is created until you click."),
      }),
    ),
  );
  sync();
  return box;
}

export async function agendaPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "agenda",
      t("Agenda"),
      t(
        "Your day and week with Google Calendar and Cal.com together. Nothing is created without your click.",
      ),
      [],
      true,
    ),
  );
  const message = liveBannerSlot({
    class: "hub-note ac-error",
    politeness: "assertive",
  });
  const sourcesBox = h("div", { class: "ag-sources" });
  const connectBox = h("div", { class: "ag-connect" });
  const bar = setAnchor("agenda.plan", h("div", { class: "ag-bar" }));
  const days = h("div", { class: "ag-days" });
  const proposalsBox = h("div", { class: "ag-proposals" });
  const planBox = h("div", { class: "ag-plan" });
  planBox.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && plan) {
      e.preventDefault();
      e.stopPropagation();
      plan = null;
      drawPlan();
    }
  });
  page.append(
    message.el,
    bar,
    sourcesBox,
    connectBox,
    days,
    proposalsBox,
    planBox,
  );

  let mode: "day" | "week" = "day";
  let anchor = dateIn(Date.now(), OWNER_ZONE);
  let view: AgendaView | null = null;
  /** O app respondeu, mas sem nenhuma fonte de agenda (diferente de falhar). */
  let noSources = false;
  let loadError: string | null = null;
  let isLoading = true;
  let plan: PlanView | null = null;
  let blocks: PlanBlock[] = [];
  let busy = false;
  let recording = false;
  let left = false;
  let pendingProposalFocusId: string | null =
    ctx.consumeNavigationTarget?.()?.proposalId ?? null;

  function drawBar() {
    preserveFocusAroundRedraw(bar, () => {
      clear(bar);
      const step = mode === "day" ? 1 : 7;
      const seg = segmented<"day" | "week">(
        [
          ["day", t("Day")],
          ["week", t("Week")],
        ],
        mode,
        (id) => {
          mode = id;
          void load();
        },
        t("View"),
      );
      for (const b of seg.querySelectorAll("button")) {
        b.setAttribute(
          "data-focus-key",
          `agenda-mode-${b.getAttribute("data-value")}`,
        );
      }
      const prevBtn = button(
        t("Previous"),
        () => {
          anchor = addDays(anchor, -step);
          void load();
        },
        "",
        true,
      );
      prevBtn.setAttribute("data-focus-key", "agenda-prev");
      const todayBtn = button(
        t("Today"),
        () => {
          anchor = dateIn(Date.now(), OWNER_ZONE);
          void load();
        },
        "",
        true,
      );
      todayBtn.setAttribute("data-focus-key", "agenda-today");
      const nextBtn = button(
        t("Next"),
        () => {
          anchor = addDays(anchor, step);
          void load();
        },
        "",
        true,
      );
      nextBtn.setAttribute("data-focus-key", "agenda-next");
      const planBtn = button(
        t("Plan the day"),
        () => void loadPlan(),
        "primary",
        true,
      );
      planBtn.setAttribute("data-focus-key", "agenda-plan");
      bar.append(seg, prevBtn, todayBtn, nextBtn, planBtn);
    });
  }

  /** O chip de uma fonte desconectada vira botão que leva ao "Conectar" dela. */
  function chipAction(s: {
    id: string;
    state: string;
  }): { label: string; run: () => Promise<void> } | null {
    if (
      s.id === "google" &&
      (s.state === "not_connected" || s.state === "reconnect")
    ) {
      return { label: "Conectar Google Agenda", run: openGoogleWizard };
    }
    return null;
  }

  const plainButton = (
    text: string,
    onclick: () => void,
    kind: "" | "primary" | "danger" = "",
  ) => button(text, onclick, kind, true);

  async function openGoogleWizard() {
    clear(connectBox);
    const wizard = googleWizard(plainButton, (status) => {
      if (status.connected) void load();
    });
    connectBox.append(wizard.el);
    await wizard.start();
  }

  // Cada faixa refaz o próprio conteúdo preservando o foco: uma releitura não tira o foco do teclado.
  function drawDays() {
    preserveFocusAroundRedraw(sourcesBox, () => drawSources());
    preserveFocusAroundRedraw(days, () => drawEvents());
  }

  function drawSources() {
    clear(sourcesBox);
    if (!view) return;
    for (const s of view.sources) {
      const note = sourceNote(s);
      const action = chipAction(s);
      if (action) {
        sourcesBox.append(
          h("button", {
            type: "button",
            class: "hub-tag ag-source ag-source-action",
            "data-state": s.state,
            "data-source": s.id,
            text: action.label,
            onclick: () => void action.run(),
          }),
        );
        continue;
      }
      sourcesBox.append(
        h("span", {
          class: "hub-tag ag-source",
          "data-state": s.state,
          text: note ? `${sourceName(s.id)}: ${note}` : sourceName(s.id),
        }),
      );
    }
  }

  async function joinEvent(url: string, btn: HTMLButtonElement) {
    if (btn.disabled) return;
    btn.disabled = true;
    btn.setAttribute("aria-disabled", "true");
    message.clear();
    const r = await AgendaBridge.join(url);
    if (left) return;
    btn.disabled = false;
    btn.removeAttribute("aria-disabled");
    if (!r.ok) {
      message.show(r.error, { politeness: "assertive", force: true });
    }
  }

  async function recordMeeting(event: AgendaEvent, btn: HTMLButtonElement) {
    if (recording || btn.disabled) return;
    recording = true;
    btn.disabled = true;
    btn.setAttribute("aria-disabled", "true");
    message.clear();
    try {
      const id = await FlowBridge.startNote("meeting");
      if (left) return;
      const title = event.title.trim();
      if (id && title) {
        try {
          await FlowBridge.renameNote(id, title);
        } catch {
          // A gravação já começou; seguimos para as notas mesmo se renomear falhar.
        }
      }
      if (left) return;
      ctx.navigate("notes");
    } catch (err) {
      if (!left) {
        const text =
          typeof err === "string" && err.trim()
            ? err.trim()
            : err instanceof Error && err.message.trim()
              ? err.message.trim()
              : userErrorText(
                  err,
                  "Não foi possível iniciar a gravação da nota.",
                  { context: "hub.agenda.recordMeeting" },
                );
        message.show(text, { politeness: "assertive", force: true });
      }
    } finally {
      recording = false;
      btn.disabled = false;
      btn.removeAttribute("aria-disabled");
    }
  }

  function drawEvents() {
    clear(days);
    if (!view) {
      if (isLoading) {
        const loadingCard = loadingState(t("Loading…"));
        loadingCard.append(
          h(
            "div",
            {
              "aria-hidden": "true",
              style:
                "width:100%;max-width:480px;display:flex;flex-direction:column;gap:8px;margin-top:8px",
            },
            h("div", { class: "hub-sk", style: "height:14px;width:62%" }),
            h("div", { class: "hub-sk", style: "height:12px;width:44%" }),
            h("div", { class: "hub-sk", style: "height:14px;width:54%" }),
          ),
        );
        days.append(loadingCard);
        return;
      }
      if (loadError) {
        days.append(
          errorState(
            t("Could not reach the app."),
            loadError,
            () => void load(),
            t("Try again"),
          ),
        );
        return;
      }
      if (!noSources) return;
      days.append(
        emptyState(
          t("Agenda"),
          t(
            "Your day and week with Google Calendar and Cal.com together. Nothing is created without your click.",
          ),
          [
            button(
              "Conectar Google Agenda",
              () => void openGoogleWizard(),
              "primary",
              true,
            ),
          ],
        ),
      );
      return;
    }
    let hasPrimaryJoin = false;
    for (const date of visibleDays(mode, anchor)) {
      const list = eventsOfDay(view.events, date);
      const body = h("div", { class: "ag-events" });
      if (list.length === 0) {
        const empty = emptyState(t("Nothing scheduled"));
        empty.classList.add("hub-state-compact");
        body.append(empty);
      }
      for (const e of list) {
        const title = e.title || t("(no title)");
        const link = e.link?.trim();
        const actions = h("div", { class: "ag-event-actions" });
        if (link) {
          const isNextPrimary = !hasPrimaryJoin && e.endMs > Date.now();
          if (isNextPrimary) hasPrimaryJoin = true;
          const joinBtn = contextualButton(
            t("Join"),
            title,
            () => void joinEvent(link, joinBtn),
            isNextPrimary ? "primary" : "",
            true,
          );
          joinBtn.setAttribute("data-focus-key", `agenda-join-${e.id}`);
          actions.append(joinBtn);
        }
        const recordBtn = contextualButton(
          t("Record meeting"),
          title,
          () => void recordMeeting(e, recordBtn),
          "",
          true,
        );
        recordBtn.setAttribute("data-focus-key", `agenda-record-${e.id}`);
        actions.append(recordBtn);
        body.append(
          h(
            "div",
            { class: "ag-event", "data-source": e.source },
            h(
              "div",
              { class: "ag-event-info" },
              cardHeading(title, "ag-event-title"),
              h("span", {
                class: "hub-note",
                text: `${whenLabel(e)} · ${sourceName(e.source)}`,
              }),
            ),
            actions,
          ),
        );
      }
      days.append(
        h(
          "section",
          { class: "ag-day", "aria-label": dayTitle(date) },
          sectionHeading(dayTitle(date), "ag-day-title"),
          body,
        ),
      );
    }
  }

  // Uma fonte "indisponível" (o Orbit ainda subindo, por exemplo) recebe UMA releitura em 60 s. O
  // Rust também avisa quando a fonte volta; esta é a rede de segurança. Não há releitura em cadeia:
  // se a volta não chegar, a próxima leitura da página (ou o aviso) é que a retoma.
  const RELEITURA_OFFLINE_MS = 60_000;
  let releitura: ReturnType<typeof setTimeout> | null = null;

  function cancelarReleitura() {
    if (releitura !== null) {
      clearTimeout(releitura);
      releitura = null;
    }
  }

  function atualizarReleitura(v: AgendaView, porTimer: boolean) {
    if (!v.sources.some((s) => s.state === "offline")) {
      cancelarReleitura();
      return;
    }
    if (porTimer || releitura !== null || left) return;
    releitura = setTimeout(() => {
      releitura = null;
      if (!left) void load(true);
    }, RELEITURA_OFFLINE_MS);
  }

  async function load(porTimer = false) {
    drawBar();
    if (!view && !porTimer) {
      isLoading = true;
      loadError = null;
      drawEvents();
    }
    const r = await AgendaBridge.view(mode, anchor);
    if (left) return;
    isLoading = false;
    if (r.ok && r.value && Array.isArray(r.value.sources)) {
      view = r.value;
      noSources = false;
      loadError = null;
      message.clear();
      atualizarReleitura(r.value, porTimer);
    } else if (!r.ok) {
      loadError = view ? null : r.error;
      message.show(r.error, { politeness: "assertive", force: true });
    } else {
      view = null;
      noSources = true;
      loadError = null;
      message.clear();
    }
    drawDays();
  }

  async function loadProposals() {
    const r = await AgendaBridge.proposals();
    if (left) return;
    clear(proposalsBox);
    if (!r.ok || !Array.isArray(r.value) || r.value.length === 0) return;
    proposalsBox.append(
      sectionHeading(t("Proposed events")),
      h("div", {
        class: "hub-note",
        text: t(
          "Commitments found in your personal WhatsApp conversations and e-mails. Each one waits for your click.",
        ),
      }),
    );
    for (const p of r.value) {
      const card = proposalCard(p, (created) => {
        if (created) {
          void load();
        } else {
          card.remove();
        }
      });
      proposalsBox.append(card);
    }
    if (pendingProposalFocusId) {
      const targetId = pendingProposalFocusId;
      pendingProposalFocusId = null;
      for (const el of proposalsBox.querySelectorAll("[data-proposal-id]")) {
        if (el.getAttribute("data-proposal-id") === targetId) {
          const card = el as HTMLElement;
          scrollIntoViewRespectingMotion(card, { block: "center" });
          card.focus?.();
          break;
        }
      }
    }
  }

  // ── O plano do dia (J4.4): proposta até o clique em "Aceitar plano" ──

  async function loadPlan() {
    if (busy) return;
    busy = true;
    message.show(t("Planning…"), { politeness: "polite", force: true });
    const r = await AgendaBridge.plan(null);
    busy = false;
    if (left) return;
    if (!r.ok || !r.value) {
      message.show(!r.ok ? r.error : t("Could not reach the app."), {
        politeness: "assertive",
        force: true,
      });
      return;
    }
    message.clear();
    plan = r.value;
    blocks = r.value.blocks.map((b) => ({ ...b }));
    drawPlan();
  }

  function drawPlan(outcome = "") {
    preserveFocusAroundRedraw(
      planBox,
      () => {
        clear(planBox);
        if (!plan) return;
        const p = plan;
        planBox.append(
          sectionHeading(`${t("Plan for")} ${dayTitle(p.date)}`),
          h("div", {
            class: "hub-note",
            text: t(
              "A proposal only. Nothing goes to your calendar until you accept. Quiet hours: {from}h to {to}h.",
              { from: String(p.quiet.startHour), to: String(p.quiet.endHour) },
            ),
          }),
        );
        if (p.todoCount === 0) {
          planBox.append(
            h("div", {
              class: "hub-note",
              text: t("No cards in “To do” on the board. Nothing to plan."),
            }),
          );
        }
        if (!p.complete) {
          planBox.append(
            alertBanner({
              class: "hub-warn",
              text: t(
                "A calendar did not answer, so the free times may be wrong. The plan cannot be accepted now.",
              ),
              dedupeKey: "agenda-plan-incomplete",
            }),
          );
        } else {
          resetBannerDedupe("agenda-plan-incomplete", "assertive");
        }
        const list = h("div", { class: "ag-blocks" });
        blocks.forEach((b, i) => {
          const minusBtn = contextualButton(
            "−15",
            b.title,
            () => move(i, -1),
            "",
            true,
          );
          minusBtn.setAttribute("data-focus-key", `plan-block-${i}-minus`);
          const plusBtn = contextualButton(
            "+15",
            b.title,
            () => move(i, 1),
            "",
            true,
          );
          plusBtn.setAttribute("data-focus-key", `plan-block-${i}-plus`);
          const removeBtn = contextualButton(
            t("Remove"),
            b.title,
            () => {
              blocks.splice(i, 1);
              drawPlan();
            },
            "",
            true,
          );
          removeBtn.setAttribute("data-focus-key", `plan-block-${i}-remove`);
          list.append(
            h(
              "div",
              { class: "ag-block" },
              h("span", { class: "ag-block-time", text: blockLabel(b) }),
              h("span", { class: "ag-block-title", text: b.title }),
              minusBtn,
              plusBtn,
              removeBtn,
            ),
          );
        });
        planBox.append(list);
        if (p.leftOut.length > 0) {
          planBox.append(
            h("div", {
              class: "hub-note",
              text: t("Did not fit today: {titles}", {
                titles: p.leftOut.map((l) => l.title).join(", "),
              }),
            }),
          );
        }
        const fits = blocksFit(p, blocks, []);
        if (blocks.length > 0 && !fits) {
          planBox.append(
            alertBanner({
              class: "hub-warn",
              text: t(
                "Blocks must stay inside the working hours and not overlap.",
              ),
              dedupeKey: "agenda-plan-fits",
            }),
          );
        } else {
          resetBannerDedupe("agenda-plan-fits", "assertive");
        }
        const accept = button(
          t("Accept plan"),
          () => void acceptPlan(),
          "primary",
          true,
        );
        accept.setAttribute("data-focus-key", "plan-accept");
        const ok = blocks.length > 0 && fits && p.complete && !busy;
        accept.disabled = !ok;
        accept.setAttribute("aria-disabled", String(!ok));
        const closeBtn = button(
          t("Close"),
          () => {
            plan = null;
            drawPlan();
          },
          "",
          true,
        );
        closeBtn.setAttribute("data-focus-key", "plan-close");
        planBox.append(h("div", { class: "ag-actions" }, accept, closeBtn));
        if (outcome) {
          planBox.append(
            statusBanner({
              class: "hub-note",
              text: outcome,
              dedupeKey: "agenda-plan-outcome",
            }),
          );
        } else {
          resetBannerDedupe("agenda-plan-outcome", "polite");
        }
      },
      {
        fallback: () =>
          bar.querySelector(
            '[data-focus-key="agenda-plan"]',
          ) as HTMLElement | null,
      },
    );
  }

  function move(i: number, steps: number) {
    blocks[i] = shiftBlock(blocks[i], steps);
    drawPlan();
  }

  async function acceptPlan() {
    if (busy || !plan) return;
    busy = true;
    drawPlan(t("Creating…"));
    const r = await AgendaBridge.acceptPlan(plan, blocks);
    busy = false;
    if (left) return;
    if (!r.ok) {
      drawPlan(r.error);
    } else if (r.value.error) {
      drawPlan(
        t("{count} created; stopped: {error}", {
          count: String(r.value.created),
          error: r.value.error,
        }),
      );
    } else {
      plan = null;
      drawPlan();
      message.show(
        t("{count} blocks added to your calendar", {
          count: String(r.value.created),
        }),
        { politeness: "polite", force: true },
      );
      await load();
      return;
    }
    // O token do plano foi gasto: lê o plano de novo para o próximo clique.
    await loadPlan();
  }

  void (await load());
  await loadProposals();
  // Quando o Orbit volta depois de uma falha ele avisa "agenda-changed": a página relê a agenda
  // sem o dono precisar sair e voltar.
  const unlisten = await onEvent<null>("agenda-changed", () => void load());
  ctx.onLeave = () => {
    left = true;
    cancelarReleitura();
    unlisten();
  };
}
