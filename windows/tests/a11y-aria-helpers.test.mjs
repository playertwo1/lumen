import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { calls, internals } from "./tauri.mjs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) {
      return {
        url: new URL(specifier, context.parentURL).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".css"))
      return { format: "module", source: "", shortCircuit: true };
    return nextLoad(url, context);
  },
});

installFakeDom();
const baseCreateElement = document.createElement;
document.createElement = (tag) => {
  const el = baseCreateElement(tag);
  if (tag === "canvas") el.getContext = () => null;
  return el;
};
document.getElementById = () => null;
document.documentElement = { dataset: {}, lang: "en" };
document.visibilityState = "hidden";
document.addEventListener = () => {};
document.removeEventListener = () => {};
window.addEventListener = () => {};
window.removeEventListener = () => {};
window.__TAURI_INTERNALS__ = internals;

const {
  armedActionButton,
  disclosureButton,
  h,
  relabel,
  setExpanded,
  setPressed,
  toggleButton,
} = await import("../src/views/dom.ts");
const { setLanguage, t, tl } = await import("../src/i18n/i18n.ts");
const { buildViews } = await import("../src/views/views.ts");
const { buildPrompt } = await import("../src/views/chat.ts");
const { attachPicker } = await import("../src/views/attach.ts");
const { fazerPorMim } = await import("../src/views/fazer-por-mim.ts");
const { buildTaskCaptureView } = await import("../src/views/tasks.ts");
const { dictateButton } = await import("../src/views/dictate.ts");
const { buildAgendaView } = await import("../src/views/agenda-ilha.ts");
const { buildSpotifyCard } = await import("../src/views/spotify.ts");
const { CompanionActionPopover } = await import(
  "../src/views/companion-popover.ts"
);
const { buildAvisosWindowsCard } = await import(
  "../src/views/avisos-windows.ts"
);
const { createClockPopover } = await import("../src/hub/schedule-picker.ts");
const { avisosPage } = await import("../src/hub/pages/avisos.ts");
const { State, DEFAULT_SETTINGS } = await import("../src/core/state.ts");
const { Spotify } = await import("../src/core/spotify.ts");
const { AvisosWindows } = await import("../src/core/avisos-windows.ts");
const { IlhaInfo } = await import("../src/core/ilha-info.ts");

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  setLanguage("en");
  calls.length = 0;
  State.settings = { ...DEFAULT_SETTINGS };
  State.pendingApproval = null;
  State.view = "prompt";
});

test("toggleButton and setPressed sync aria-pressed, activeClass, type='button', and live Msg relabel()", () => {
  const btn = toggleButton({
    pressed: false,
    label: tl("Dictation"),
    attrs: { class: "dictate-btn" },
  });
  assert.equal(btn.getAttribute("type"), "button");
  assert.equal(btn.getAttribute("aria-pressed"), "false");
  assert.equal(btn.classList.contains("on"), false);
  assert.equal(btn.getAttribute("aria-label"), t("Dictation"));

  setPressed(btn, true);
  assert.equal(btn.getAttribute("aria-pressed"), "true");
  assert.equal(btn.classList.contains("on"), true);

  setLanguage("fr");
  relabel();
  assert.equal(btn.getAttribute("aria-label"), t("Dictation"));

  // Custom activeClass ("sel") and null activeClass
  const day = toggleButton({
    pressed: true,
    activeClass: "sel",
    text: "14",
  });
  assert.equal(day.getAttribute("aria-pressed"), "true");
  assert.equal(day.classList.contains("sel"), true);
  setPressed(day, false, "sel");
  assert.equal(day.getAttribute("aria-pressed"), "false");
  assert.equal(day.classList.contains("sel"), false);

  const plain = toggleButton({
    pressed: true,
    activeClass: null,
    text: tl("Done"),
  });
  assert.equal(plain.getAttribute("aria-pressed"), "true");
  assert.equal(plain.classList.contains("on"), false);
  setLanguage("pt-BR");
  relabel();
  assert.equal(plain.textContent, t("Done"));
});

test("disclosureButton and setExpanded sync aria-expanded, unique aria-controls, activeClass, and target visibility", () => {
  const regionA = h("div", { class: "region-a" });
  const regionB = h("div", { class: "region-b" });

  const trigA = disclosureButton({
    expanded: false,
    controls: regionA,
    controlsIdPrefix: "test-region",
    activeClass: "open",
    syncTarget: "hidden",
    text: tl("Open"),
  });
  const trigB = disclosureButton({
    expanded: true,
    controls: regionB,
    controlsIdPrefix: "test-region",
    activeClass: "on",
    syncTarget: "display",
    label: tl("More"),
  });

  assert.equal(trigA.getAttribute("type"), "button");
  assert.equal(trigA.getAttribute("aria-expanded"), "false");
  assert.equal(trigA.classList.contains("open"), false);
  assert.equal(regionA.hidden, true);
  assert.ok(regionA.id.startsWith("test-region-"));
  assert.equal(trigA.getAttribute("aria-controls"), regionA.id);

  assert.equal(trigB.getAttribute("aria-expanded"), "true");
  assert.equal(trigB.classList.contains("on"), true);
  assert.equal(regionB.style.display, "");
  assert.notEqual(regionB.id, regionA.id);
  assert.equal(trigB.getAttribute("aria-controls"), regionB.id);

  setExpanded(trigA, true, {
    controls: regionA,
    activeClass: "open",
    syncTarget: "hidden",
  });
  assert.equal(trigA.getAttribute("aria-expanded"), "true");
  assert.equal(trigA.classList.contains("open"), true);
  assert.equal(regionA.hidden, false);

  // Removing controls (unmounted target) strips aria-controls
  setExpanded(trigA, false, { controls: null, activeClass: "open" });
  assert.equal(trigA.getAttribute("aria-expanded"), "false");
  assert.equal(trigA.getAttribute("aria-controls"), null);
  assert.equal(trigA.classList.contains("open"), false);

  setLanguage("pt-BR");
  relabel();
  assert.equal(trigA.textContent, t("Open"));
  assert.equal(trigB.getAttribute("aria-label"), t("More"));
});

test("armedActionButton manages idle/armed/busy, Escape & blur disarm, describeControl, and live Msg relabel()", async () => {
  const host = h("div");
  let resolveConfirm = null;
  let confirmCalls = 0;
  let successCalls = 0;
  let errorCalls = 0;

  const handle = armedActionButton({
    idleText: tl("Delete"),
    armedText: tl("Confirm"),
    description: tl("Notices"),
    descriptionContainer: host,
    idPrefix: "test-armed",
    attrs: { class: "hub-btn danger small" },
    onConfirm: () => {
      confirmCalls++;
      return new Promise((resolve, reject) => {
        resolveConfirm = { resolve, reject };
      });
    },
    onSuccess: () => successCalls++,
    onError: () => errorCalls++,
  });
  host.append(handle.el);

  // Idle state: visible text is accessible name (no overriding aria-label)
  assert.equal(handle.state, "idle");
  assert.equal(handle.el.getAttribute("type"), "button");
  assert.equal(handle.el.getAttribute("aria-label"), null);
  assert.equal(handle.el.textContent, t("Delete"));
  assert.ok(handle.description);
  assert.equal(
    handle.el.getAttribute("aria-describedby"),
    handle.description.id,
  );
  assert.equal(handle.description.textContent, t("Notices"));

  // Language switch while idle updates both button text and .sr-only description
  setLanguage("pt-BR");
  relabel();
  assert.equal(handle.el.textContent, t("Delete"));
  assert.equal(handle.description.textContent, t("Notices"));

  // First click arms the button
  handle.el.fire("click");
  assert.equal(handle.state, "armed");
  assert.equal(handle.el.classList.contains("is-armed"), true);
  assert.equal(handle.el.textContent, t("Confirm"));
  assert.equal(confirmCalls, 0);

  // Language switch while armed updates armed text live
  setLanguage("fr");
  relabel();
  assert.equal(handle.el.textContent, t("Confirm"));

  // Escape disarms and stops propagation
  let parentEscaped = false;
  host.addEventListener("keydown", () => {
    parentEscaped = true;
  });
  handle.el.fire("keydown", { key: "Escape" });
  assert.equal(parentEscaped, false);
  assert.equal(handle.state, "idle");
  assert.equal(handle.el.classList.contains("is-armed"), false);
  assert.equal(handle.el.textContent, t("Delete"));

  // Arm again, then blur disarms
  handle.el.fire("click");
  assert.equal(handle.state, "armed");
  handle.el.fire("blur");
  assert.equal(handle.state, "idle");
  assert.equal(handle.el.classList.contains("is-armed"), false);

  // Arm + second click transitions to busy and invokes onConfirm
  handle.el.fire("click");
  handle.el.fire("click");
  assert.equal(confirmCalls, 1);
  assert.equal(handle.state, "busy");
  assert.equal(handle.el.disabled, true);
  assert.equal(handle.el.getAttribute("aria-busy"), "true");
  assert.equal(handle.el.classList.contains("is-armed"), false);

  // Rejecting resets to idle and fires onError
  resolveConfirm.reject(new Error("boom"));
  await flush();
  assert.equal(errorCalls, 1);
  assert.equal(handle.state, "idle");
  assert.equal(handle.el.disabled, false);
  assert.equal(handle.el.getAttribute("aria-busy"), null);
  assert.equal(handle.el.textContent, t("Delete"));

  // Updating idle text reflects immediately when idle
  handle.setIdleText("Limpar grupo (2)");
  assert.equal(handle.el.textContent, "Limpar grupo (2)");

  // Arm + confirm + resolve fires onSuccess
  handle.el.fire("click");
  handle.el.fire("click");
  resolveConfirm.resolve();
  await flush();
  assert.equal(successCalls, 1);
});

test("views.ts buildQuestion syncs aria-pressed on multi-select options and native disabled on Done", () => {
  const actions = {
    answer: () => {},
    answerInTerminal: () => {},
    collapse: () => {},
    onHeightChange: () => {},
  };
  const views = buildViews(actions, () => {});
  const qView = views.get("question");
  State.pendingApproval = {
    requestId: "req-1",
    questions: [
      {
        question: "Pick options",
        multiSelect: true,
        options: [
          { label: "Alpha", description: "First" },
          { label: "Beta", description: "Second" },
        ],
      },
    ],
  };
  qView.sync();

  const buttons = qView.el.find("BUTTON");
  const alpha = buttons.find((b) => b.textContent === "Alpha");
  const beta = buttons.find((b) => b.textContent === "Beta");
  const done = buttons.find((b) => b.textContent === t("Done"));

  assert.equal(alpha.getAttribute("aria-pressed"), "false");
  assert.equal(beta.getAttribute("aria-pressed"), "false");
  assert.equal(done.disabled, true);
  assert.equal(done.hasAttribute("disabled"), true);
  assert.equal(done.classList.contains("off"), true);

  alpha.fire("click");
  qView.sync();
  const buttonsAfter = qView.el.find("BUTTON");
  const alphaAfter = buttonsAfter.find((b) => b.textContent === "Alpha");
  const doneAfter = buttonsAfter.find((b) => b.textContent === t("Done"));
  assert.equal(alphaAfter.getAttribute("aria-pressed"), "true");
  assert.equal(doneAfter.disabled, false);
  assert.equal(doneAfter.hasAttribute("disabled"), false);
  assert.equal(doneAfter.classList.contains("off"), false);
});

test("chat.ts modelBtn, attach.ts, and fazer-por-mim.ts sync aria-expanded and aria-controls on open, close, and Escape", () => {
  // 1. chat.ts modelBtn
  const chat = buildPrompt(() => {});
  const modelBtn = chat.el.querySelector(".model-btn");
  const pickerEl = chat.el.querySelector(".picker");
  const chatInput = chat.el.querySelector(".chat-input");
  assert.equal(modelBtn.getAttribute("type"), "button");
  assert.equal(modelBtn.getAttribute("aria-expanded"), "false");
  assert.ok(pickerEl.id);
  assert.equal(modelBtn.getAttribute("aria-controls"), pickerEl.id);

  modelBtn.fire("click");
  assert.equal(modelBtn.getAttribute("aria-expanded"), "true");
  assert.equal(modelBtn.classList.contains("open"), true);

  // Provider chips expose aria-pressed
  const chips = pickerEl.find(".picker-chip");
  assert.ok(chips.length > 0);
  assert.ok(
    chips.some((c) => c.getAttribute("aria-pressed") === "true"),
    "active provider chip has aria-pressed='true'",
  );

  // Escape closes picker and resets aria-expanded
  chatInput.fire("keydown", { key: "Escape" });
  assert.equal(modelBtn.getAttribute("aria-expanded"), "false");
  assert.equal(modelBtn.classList.contains("open"), false);

  // 2. attach.ts
  const attach = attachPicker(() => {});
  assert.equal(attach.button.getAttribute("aria-expanded"), "false");
  assert.ok(attach.menu.id);
  assert.equal(attach.button.getAttribute("aria-controls"), attach.menu.id);
  attach.button.fire("click");
  assert.equal(attach.button.getAttribute("aria-expanded"), "true");
  assert.equal(attach.menu.hidden, false);
  attach.menu.querySelector(".chat-attach-search").fire("keydown", {
    key: "Escape",
  });
  assert.equal(attach.button.getAttribute("aria-expanded"), "false");
  assert.equal(attach.menu.hidden, true);

  // 3. fazer-por-mim.ts
  const fazer = fazerPorMim({
    onChange: () => {},
    enviar: () => {},
    ocupado: () => false,
  });
  assert.equal(fazer.button.getAttribute("aria-expanded"), "false");
  assert.ok(fazer.panel.id);
  assert.equal(fazer.button.getAttribute("aria-controls"), fazer.panel.id);
  fazer.button.fire("click");
  assert.equal(fazer.button.getAttribute("aria-expanded"), "true");
  assert.equal(fazer.panel.hidden, false);
  fazer.close();
  assert.equal(fazer.button.getAttribute("aria-expanded"), "false");
  assert.equal(fazer.panel.hidden, true);
});

test("tasks.ts, dictate.ts, agenda-ilha.ts, spotify.ts, avisos-windows.ts, companion-popover.ts, and schedule-picker.ts expose ARIA state and Label in Name", async () => {
  // 1. tasks.ts: micBtn aria-pressed + proposeBtn Label in Name
  const taskView = buildTaskCaptureView({
    collapse: () => {},
    holdOpen: () => {},
    setView: () => {},
  });
  const micBtn = taskView.el.querySelector(".task-capture-mic");
  const proposeBtn = taskView.el.querySelector(".task-propose-btn");
  assert.equal(micBtn.getAttribute("type"), "button");
  assert.equal(micBtn.getAttribute("aria-pressed"), "false");
  assert.equal(proposeBtn.getAttribute("aria-label"), null);
  assert.equal(proposeBtn.textContent, "Criar proposta");

  // 2. dictate.ts: type="button", localized aria-label, aria-pressed
  const field = h("input", { type: "text" });
  const dictBtn = dictateButton(field);
  assert.equal(dictBtn.getAttribute("type"), "button");
  assert.equal(dictBtn.getAttribute("aria-label"), t("Dictation"));
  assert.equal(dictBtn.getAttribute("aria-pressed"), "false");

  // 3. agenda-ilha.ts: ag-day-btn aria-pressed synced with .sel
  State.view = "agenda";
  IlhaInfo.loaded = true;
  IlhaInfo.sources = [{ id: "google", name: "Google", state: "ok" }];
  IlhaInfo.events = [];
  const agView = buildAgendaView({
    openSettingsWindow: () => {},
  });
  agView.sync();
  const dayBtns = agView.el.find(".ag-day-btn");
  assert.ok(dayBtns.length > 0);
  assert.equal(dayBtns[0].getAttribute("aria-pressed"), "false");
  dayBtns[0].fire("click");
  agView.sync();
  const dayBtnsAfter = agView.el.find(".ag-day-btn");
  assert.equal(dayBtnsAfter[0].getAttribute("aria-pressed"), "true");
  assert.equal(dayBtnsAfter[0].classList.contains("sel"), true);

  // 4. spotify.ts: shuffle & repeat have type="button", localized aria-label without on/off, aria-pressed synced
  const spotCard = buildSpotifyCard();
  Spotify.state = {
    installed: true,
    running: true,
    playing: true,
    shuffle: true,
    repeat: false,
    volume: 60,
    position: 10,
    positionAt: Date.now(),
    track: {
      id: "spotify:track:1",
      title: "Track",
      artist: "Artist",
      album: "Album",
      duration: 180,
      artworkUrl: null,
    },
  };
  spotCard.sync();
  const [shuffle, , , , repeat] =
    spotCard.el.querySelector(".np-buttons").children;
  assert.equal(shuffle.getAttribute("type"), "button");
  assert.equal(shuffle.getAttribute("aria-label"), t("Shuffle"));
  assert.equal(shuffle.getAttribute("aria-pressed"), "true");
  assert.equal(repeat.getAttribute("type"), "button");
  assert.equal(repeat.getAttribute("aria-label"), t("Repeat"));
  assert.equal(repeat.getAttribute("aria-pressed"), "false");

  // 5. avisos-windows.ts: .av-copy keeps visible label as accessible name in both states
  const avCard = buildAvisosWindowsCard({
    openSettingsWindow: () => {},
  });
  AvisosWindows.view = {
    enabled: true,
    access: "allowed",
    notices: [
      {
        id: "n1",
        appName: "Banco Exemplo",
        appId: "Banco",
        title: "Código",
        body: "Seu código de verificação é 123456",
        at: Date.now(),
      },
    ],
  };
  avCard.sync();
  const copyBtn = avCard.el.querySelector(".av-copy");
  assert.ok(copyBtn);
  assert.equal(copyBtn.getAttribute("aria-label"), null);
  assert.equal(copyBtn.textContent, "Copiar código");
  const copyDescId = copyBtn.getAttribute("aria-describedby");
  assert.ok(copyDescId);
  assert.match(
    avCard.el.querySelector(`#${copyDescId}`)?.textContent ?? "",
    /Banco Exemplo/,
  );

  // 6. companion-popover.ts: desktop corners use describeControl instead of overriding aria-label
  const deskPop = new CompanionActionPopover({
    actions: [],
    desktopCorners: { onSelect: () => {} },
  });
  const topLeft = deskPop.el.querySelector('[data-desktop-corner="topLeft"]');
  assert.equal(topLeft.getAttribute("aria-label"), null);
  assert.equal(topLeft.textContent, t("Top L"));
  const tlDescId = topLeft.getAttribute("aria-describedby");
  assert.ok(tlDescId);
  assert.equal(
    deskPop.el.querySelector(`#${tlDescId}`)?.textContent,
    t("Top left"),
  );

  // 7. hub/schedule-picker.ts: hourReadoutBtn & minuteReadoutBtn sync aria-pressed
  const clock = createClockPopover({
    mode: "time",
    initialTime: "09:30",
    onApplyTime: () => {},
    onClose: () => {},
  });
  const digits = clock.find(".tasks-clock-digit");
  assert.equal(digits.length, 2);
  assert.equal(digits[0].getAttribute("aria-pressed"), "true");
  assert.equal(digits[1].getAttribute("aria-pressed"), "false");
  digits[1].fire("click");
  assert.equal(digits[0].getAttribute("aria-pressed"), "false");
  assert.equal(digits[1].getAttribute("aria-pressed"), "true");
});

test("hub/pages/avisos.ts wires aria-expanded and aria-controls on 'Não foi útil' and 'Make it a task'", async () => {
  const prevInvoke = internals.invoke;
  internals.invoke = async (cmd) => {
    if (cmd === "proativo_view") {
      return {
        avisos: [
          {
            id: "av-1",
            kind: "waiting",
            chat: "Ana",
            text: "Oi, tudo bem?",
            at: Date.now() - 3600_000,
          },
        ],
        held: [],
        promises: [
          {
            id: "pr-1",
            name: "Ana",
            said: "Envio amanhã",
            date: "2026-12-15",
            state: "open",
            context: [],
          },
        ],
        chats: [],
        rules: [],
        quietStart: 22,
        quietEnd: 8,
        isQuiet: false,
        autoPaused: false,
        defaultHours: 4,
        groupHours: 12,
        followupDays: 3,
        defaultFollowupDays: 3,
        brain: "ok",
      };
    }
    return { ok: true, value: null };
  };
  try {
    const page = h("div");
    await avisosPage(page, {
      hero: (_id, title) => h("header", { text: title }),
      navigate: () => {},
      refresh: async () => ({}),
      setPrefs: async () => {},
      status: { platform: "windows", prefs: {} },
    });
    await flush();

    const notUseful = page
      .find("BUTTON")
      .find((b) => b.textContent === "Não foi útil");
    assert.ok(notUseful);
    assert.equal(notUseful.getAttribute("aria-expanded"), "false");
    const fbId = notUseful.getAttribute("aria-controls");
    assert.ok(fbId);
    const fbSlot = page.querySelector(`#${fbId}`);
    assert.ok(fbSlot);

    notUseful.fire("click");
    assert.equal(notUseful.getAttribute("aria-expanded"), "true");
    fbSlot.fire("keydown", { key: "Escape" });
    assert.equal(notUseful.getAttribute("aria-expanded"), "false");

    const makeTask = page
      .find("BUTTON")
      .find((b) => b.textContent === t("Make it a task"));
    assert.ok(makeTask);
    assert.equal(makeTask.getAttribute("aria-expanded"), "false");
    const draftId = makeTask.getAttribute("aria-controls");
    assert.ok(draftId);
    const draftSlot = page.querySelector(`#${draftId}`);
    assert.ok(draftSlot);

    makeTask.fire("click");
    assert.equal(makeTask.getAttribute("aria-expanded"), "true");
    draftSlot.fire("keydown", { key: "Escape" });
    assert.equal(makeTask.getAttribute("aria-expanded"), "false");
  } finally {
    internals.invoke = prevInvoke;
  }
});

test("agenda-ilha.ts preserves focus across redraws and renders native away-month reset button", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 5, 15, 15, 0) });
  const now = Date.now();
  const prevRefresh = IlhaInfo.refresh;
  const prevRefreshWeather = IlhaInfo.refreshWeather;
  const prevMonth = IlhaInfo.month;
  const prevLoaded = IlhaInfo.loaded;
  const prevSources = IlhaInfo.sources;
  const prevEvents = IlhaInfo.events;
  const prevMonths = new Map(IlhaInfo.months);

  let pendingMonthResolve = null;
  IlhaInfo.refresh = async () => {};
  IlhaInfo.refreshWeather = async () => {};
  IlhaInfo.month = () =>
    new Promise((resolve) => {
      pendingMonthResolve = resolve;
    });

  const sharedEvent = {
    id: "evt-1",
    source: "google",
    title: "Reunião de alinhamento",
    startMs: now + 20 * 60_000,
    endMs: now + 50 * 60_000,
    allDay: false,
    tz: null,
    link: "https://meet.example.com/abc",
  };
  IlhaInfo.loaded = true;
  IlhaInfo.sources = [{ id: "google", label: "Google", state: "ok" }];
  IlhaInfo.events = [sharedEvent];
  IlhaInfo.months.clear();

  const agView = buildAgendaView({
    openSettingsWindow: () => {},
  });
  const card = agView.el.querySelector(".ag-card");
  assert.ok(card);
  const unsub = State.subscribe(() => agView.sync());

  try {
    State.view = "agenda";
    agView.sync();

    // Current month renders <b> (not a button)
    const currentTitle = card.querySelector(".ag-month-title");
    assert.equal(currentTitle.tagName, "B");
    assert.equal(currentTitle.getAttribute("role"), null);

    // 1. Shift month via next button: focus stays on new ag-nav-next inside card
    const nextBtn = card.querySelector('[data-focus-key="ag-nav-next"]');
    assert.ok(nextBtn);
    assert.equal(nextBtn.getAttribute("type"), "button");
    nextBtn.focus();
    nextBtn.fire("click");
    const activeAfterShift = document.activeElement;
    assert.notEqual(activeAfterShift, nextBtn);
    assert.ok(card.contains(activeAfterShift));
    assert.equal(
      activeAfterShift.getAttribute("data-focus-key"),
      "ag-nav-next",
    );

    // 2. Away month title is a native <button type="button"> with accessible name
    const resetBtn = card.querySelector(".ag-month-title.away");
    assert.ok(resetBtn);
    assert.equal(resetBtn.tagName, "BUTTON");
    assert.equal(resetBtn.getAttribute("type"), "button");
    assert.equal(resetBtn.getAttribute("data-focus-key"), "ag-month-reset");
    assert.equal(resetBtn.getAttribute("role"), null);
    assert.equal(resetBtn.getAttribute("tabindex"), null);
    assert.equal(resetBtn.getAttribute("title"), "Voltar para hoje");
    assert.ok(
      resetBtn.getAttribute("aria-label")?.includes("Voltar para hoje"),
    );

    // 3. Async loadMonth() resolution preserves focus inside card
    const prevBtn = card.querySelector('[data-focus-key="ag-nav-prev"]');
    assert.ok(prevBtn);
    prevBtn.focus();
    assert.ok(pendingMonthResolve);
    const resolveAwayMonth = pendingMonthResolve;
    pendingMonthResolve = null;
    resolveAwayMonth({ events: [] });
    await flush();
    assert.ok(card.contains(document.activeElement));
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "ag-nav-prev",
    );

    // 4. Activating away-month reset unmounts it and keeps focus inside card
    const resetBtnLive = card.querySelector(
      '[data-focus-key="ag-month-reset"]',
    );
    assert.ok(resetBtnLive);
    resetBtnLive.focus();
    resetBtnLive.fire("click");
    assert.equal(card.querySelector(".ag-month-title").tagName, "B");
    assert.ok(card.contains(document.activeElement));
    assert.notEqual(document.activeElement, document.body);

    // 5. Day toggle preserves focus on the toggled day button
    const dayBtn = card.find(".ag-day-btn")[0];
    const dayFocusKey = dayBtn.getAttribute("data-focus-key");
    assert.ok(dayFocusKey?.startsWith("ag-day-"));
    dayBtn.focus();
    dayBtn.fire("click");
    assert.ok(card.contains(document.activeElement));
    assert.notEqual(document.activeElement, dayBtn);
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      dayFocusKey,
    );
    assert.equal(document.activeElement.getAttribute("aria-pressed"), "true");

    // 6. Activating "Próximos dias" unmounts ag-clear and keeps focus inside card
    const clearBtn = card.querySelector('[data-focus-key="ag-clear"]');
    assert.ok(clearBtn);
    assert.equal(clearBtn.getAttribute("type"), "button");
    clearBtn.focus();
    clearBtn.fire("click");
    assert.equal(card.querySelector('[data-focus-key="ag-clear"]'), null);
    assert.ok(card.contains(document.activeElement));
    assert.notEqual(document.activeElement, document.body);

    // 7. 60-second tick preserves exact focus on top vs row "Entrar" buttons
    const topJoin = card.querySelector('[data-focus-key="ag-join-top-evt-1"]');
    const rowJoin = card.querySelector('[data-focus-key="ag-join-row-evt-1"]');
    assert.ok(topJoin);
    assert.ok(rowJoin);
    assert.equal(topJoin.getAttribute("type"), "button");
    assert.equal(rowJoin.getAttribute("type"), "button");

    topJoin.focus();
    t.mock.timers.tick(60_000);
    agView.sync();
    assert.notEqual(document.activeElement, topJoin);
    assert.ok(card.contains(document.activeElement));
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "ag-join-top-evt-1",
    );

    const rowJoinAfter = card.querySelector(
      '[data-focus-key="ag-join-row-evt-1"]',
    );
    rowJoinAfter.focus();
    t.mock.timers.tick(60_000);
    agView.sync();
    assert.notEqual(document.activeElement, rowJoinAfter);
    assert.ok(card.contains(document.activeElement));
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "ag-join-row-evt-1",
    );

    // 8. External focus is never stolen by 60-second tick or async loadMonth()
    const outsideBtn = h("button", { type: "button", text: "Fora" });
    outsideBtn.focus();
    t.mock.timers.tick(60_000);
    agView.sync();
    assert.equal(document.activeElement, outsideBtn);

    if (pendingMonthResolve) {
      const resolveBg = pendingMonthResolve;
      pendingMonthResolve = null;
      resolveBg({ events: [sharedEvent] });
      await flush();
    }
    assert.equal(document.activeElement, outsideBtn);

    // 9. Empty state "Conectar agenda" has type="button" and preserves focus on tick
    IlhaInfo.sources = [
      { id: "google", label: "Google", state: "not_connected" },
    ];
    t.mock.timers.tick(60_000);
    agView.sync();
    const connectBtn = card.querySelector('[data-focus-key="ag-connect"]');
    assert.ok(connectBtn);
    assert.equal(connectBtn.getAttribute("type"), "button");
    connectBtn.focus();
    t.mock.timers.tick(60_000);
    agView.sync();
    assert.notEqual(document.activeElement, connectBtn);
    assert.ok(card.contains(document.activeElement));
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "ag-connect",
    );
  } finally {
    unsub();
    IlhaInfo.refresh = prevRefresh;
    IlhaInfo.refreshWeather = prevRefreshWeather;
    IlhaInfo.month = prevMonth;
    IlhaInfo.loaded = prevLoaded;
    IlhaInfo.sources = prevSources;
    IlhaInfo.events = prevEvents;
    IlhaInfo.months.clear();
    for (const [k, v] of prevMonths.entries()) IlhaInfo.months.set(k, v);
  }
});
