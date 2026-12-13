// Accessibility tests for native <dialog> photo lightbox, shared trapFocus() and
// wireTablist() helpers, Hub Tasks popovers, What's New dialog, Permission Approval
// alertdialog, and Island header tablist & icon button labels.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installFakeDom } from "./fakedom.mjs";
import { internals } from "./tauri.mjs";
import { flush } from "./helpers.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
const winKeyHandlers = [];
window.addEventListener = (type, fn) => {
  if (type === "keydown") winKeyHandlers.push(fn);
};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { h } = await import("../src/views/dom.ts");
const { getFocusable, trapFocus, wireTablist, wireToolbar } = await import(
  "../src/views/a11y.ts"
);
const { buildPainel } = await import("../src/painel/painel.ts");
const { buildHeader, buildViews } = await import("../src/views/views.ts");
const { buildWhatsNew } = await import("../src/views/whatsnew.ts");
const { State } = await import("../src/core/state.ts");
const { WhatsApp } = await import("../src/core/whatsapp.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const { tasksPage } = await import("../src/hub/pages/tasks.ts");
const { createMiniBot, syncMiniBotStates, pruneMiniBots } = await import(
  "../src/mochi/minibots.ts"
);

setLanguage("pt-BR");
const originalInvoke = internals.invoke;

test("trapFocus: moves initial focus, wraps Tab and Shift+Tab, handles Escape, and releases cleanly", () => {
  const host = root();
  const b1 = h("button", { type: "button", text: "First" });
  const b2 = h("button", { type: "button", text: "Second" });
  const disabled = h("button", {
    type: "button",
    disabled: true,
    text: "Disabled",
  });
  const modal = h("div", { role: "dialog" }, b1, disabled, b2);
  host.append(modal);

  assert.deepEqual(getFocusable(modal), [b1, b2]);

  let escaped = 0;
  const release = trapFocus(modal, { onEscape: () => escaped++ });
  assert.equal(
    document.activeElement,
    b1,
    "initial focus moves to first focusable",
  );

  // Forward Tab on last element wraps to first
  b2.focus();
  const evFwd = b2.fire("keydown", {
    key: "Tab",
    shiftKey: false,
    bubbles: true,
  });
  assert.equal(evFwd.defaultPrevented, true);
  assert.equal(document.activeElement, b1);

  // Backward Shift+Tab on first element wraps to last
  const evBack = b1.fire("keydown", {
    key: "Tab",
    shiftKey: true,
    bubbles: true,
  });
  assert.equal(evBack.defaultPrevented, true);
  assert.equal(document.activeElement, b2);

  // Escape from any child control calls onEscape
  const evEsc = b2.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(evEsc.defaultPrevented, true);
  assert.equal(escaped, 1);

  // Release removes keydown trap
  release();
  const evAfter = b2.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(evAfter.defaultPrevented, false);
  assert.equal(escaped, 1);
});

test("wireToolbar: manages ARIA toolbar role, orientation-aware arrows, Home/End, Escape, and roving tabindex", () => {
  const host = root();
  const b1 = h("button", { type: "button", id: "tb-1", text: "One" });
  const b2 = h("button", { type: "button", id: "tb-2", text: "Two" });
  const b3 = h("button", { type: "button", id: "tb-3", text: "Three" });
  const bar = h("div", {}, b1, b2, b3);
  host.append(bar);

  let escaped = 0;
  const handle = wireToolbar({
    toolbar: bar,
    label: "Demo toolbar",
    orientation: "horizontal",
    onEscape: (e) => {
      e.preventDefault();
      escaped++;
    },
  });

  assert.equal(bar.getAttribute("role"), "toolbar");
  assert.equal(bar.getAttribute("aria-label"), "Demo toolbar");
  assert.equal(bar.getAttribute("aria-orientation"), "horizontal");
  assert.equal(b1.getAttribute("tabindex"), "0");
  assert.equal(b2.getAttribute("tabindex"), "-1");
  assert.equal(b3.getAttribute("tabindex"), "-1");

  b1.focus();
  b1.fire("keydown", { key: "ArrowRight", bubbles: true });
  assert.equal(document.activeElement, b2);
  assert.equal(b2.getAttribute("tabindex"), "0");
  assert.equal(b1.getAttribute("tabindex"), "-1");

  b2.fire("keydown", { key: "End", bubbles: true });
  assert.equal(document.activeElement, b3);
  b3.fire("keydown", { key: "ArrowRight", bubbles: true });
  assert.equal(document.activeElement, b1, "wraps around to first");
  b1.fire("keydown", { key: "ArrowLeft", bubbles: true });
  assert.equal(document.activeElement, b3, "wraps backward to last");
  b3.fire("keydown", { key: "Home", bubbles: true });
  assert.equal(document.activeElement, b1);

  // Switch to vertical orientation
  handle.sync("vertical");
  assert.equal(bar.getAttribute("aria-orientation"), "vertical");
  b1.fire("keydown", { key: "ArrowDown", bubbles: true });
  assert.equal(document.activeElement, b2);
  b2.fire("keydown", { key: "ArrowUp", bubbles: true });
  assert.equal(document.activeElement, b1);

  // Escape calls callback
  const esc = b1.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(esc.defaultPrevented, true);
  assert.equal(escaped, 1);

  // focusById focuses specific control
  assert.equal(handle.focusById("tb-3"), true);
  assert.equal(document.activeElement, b3);
  assert.equal(handle.focusById("missing"), false);

  handle.destroy();
  b3.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(escaped, 1, "destroy detaches keydown listener");
});

test("wireTablist: manages ARIA attributes, roving tabindex, and ArrowLeft/ArrowRight/Home/End", () => {
  const tabA = h("button", { type: "button", text: "A" });
  const tabB = h("button", { type: "button", text: "B" });
  const tabC = h("button", { type: "button", text: "C" });
  const list = h("div", {}, tabA, tabB, tabC);
  const panel = h("div", { id: "demo-panel" });

  let active = "a";
  const handle = wireTablist({
    tablist: list,
    panel,
    tabs: [
      { key: "a", tab: tabA, id: "t-a" },
      { key: "b", tab: tabB, id: "t-b" },
      { key: "c", tab: tabC, id: "t-c" },
    ],
    active,
    onSelect: (k) => {
      active = k;
      handle.sync(k);
    },
  });

  assert.equal(list.getAttribute("role"), "tablist");
  assert.equal(panel.getAttribute("role"), "tabpanel");
  assert.equal(panel.getAttribute("aria-labelledby"), "t-a");
  assert.equal(tabA.getAttribute("role"), "tab");
  assert.equal(tabA.getAttribute("aria-selected"), "true");
  assert.equal(tabA.getAttribute("aria-controls"), "demo-panel");
  assert.equal(tabA.getAttribute("tabindex"), "0");
  assert.equal(tabB.getAttribute("tabindex"), "-1");
  assert.equal(tabC.getAttribute("tabindex"), "-1");

  tabA.fire("keydown", { key: "ArrowRight" });
  assert.equal(active, "b");
  assert.equal(document.activeElement, tabB);
  assert.equal(tabB.getAttribute("aria-selected"), "true");
  assert.equal(tabB.getAttribute("tabindex"), "0");
  assert.equal(tabA.getAttribute("tabindex"), "-1");
  assert.equal(panel.getAttribute("aria-labelledby"), "t-b");

  tabB.fire("keydown", { key: "End" });
  assert.equal(active, "c");
  assert.equal(document.activeElement, tabC);

  tabC.fire("keydown", { key: "ArrowRight" });
  assert.equal(active, "a", "ArrowRight wraps from last to first");
  assert.equal(document.activeElement, tabA);

  tabA.fire("keydown", { key: "ArrowLeft" });
  assert.equal(active, "c", "ArrowLeft wraps from first to last");
  assert.equal(document.activeElement, tabC);

  tabC.fire("keydown", { key: "Home" });
  assert.equal(active, "a");
  assert.equal(document.activeElement, tabA);
});

test("Big Panel: photo lightbox uses native <dialog>, guards Escape, survives draw(), and setShown() manages focus", async (t) => {
  const beforeWa = WhatsApp.view;
  const realCreate = URL.createObjectURL;
  const realRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => "blob:sintetico/photo";
  URL.revokeObjectURL = () => {};
  t.after(() => {
    WhatsApp.view = beforeWa;
    internals.invoke = originalInvoke;
    URL.createObjectURL = realCreate;
    URL.revokeObjectURL = realRevoke;
  });

  WhatsApp.view = {
    on: true,
    link: { state: "connected" },
    conversations: [],
    unread: 0,
    sending: false,
    sendError: null,
    down: false,
  };
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "painel_board") {
      return {
        available: true,
        brain: "ok",
        cards: [
          {
            id: "conv-1",
            kind: "conversa",
            column: "precisa",
            title: "Carla",
            group: false,
            summary: "Foto",
            summaryParts: [{ kind: "text", text: "Foto" }],
            sources: [],
            draft: "",
            draftExpiresAt: 0,
            receipt: null,
            lastTs: 1,
            status: "ready",
            moveToken: "t",
            mail: null,
          },
        ],
      };
    }
    if (cmd === "painel_mail_state") return "ok";
    if (cmd === "painel_messages") {
      return {
        messages: [
          {
            id: "m1",
            fromMe: false,
            from: "Carla",
            text: "[imagem]",
            ts: 1_700_000_000_000,
            media: "image",
          },
        ],
        more: "",
      };
    }
    if (cmd === "painel_wa_media")
      return { mime: "image/png", base64: "iVBORw0KGgo=" };
    return undefined;
  };

  let closedPainel = 0;
  const beforeTrigger = h("button", { type: "button", text: "Prior focus" });
  beforeTrigger.focus();

  const painel = buildPainel({
    closePainel: () => closedPainel++,
    decide: () => {},
    showCardFor: () => {},
  });
  t.after(() => painel.setShown(false));

  painel.setShown(true);
  await flush();
  await flush();

  // Focus entered Big Panel active tab on open
  const activeTab = painel.el.querySelector(".pn-tab.on");
  assert.ok(activeTab);
  assert.equal(
    document.activeElement,
    activeTab,
    "setShown(true) moves focus into Big Panel",
  );

  // Big Panel tabs & body tablist ARIA + Home/End navigation
  const tablist = painel.el.querySelector(".pn-tabs");
  assert.ok(tablist, "Big Panel renders .pn-tabs tablist");
  assert.equal(tablist.getAttribute("role"), "tablist");
  assert.ok(
    (tablist.getAttribute("aria-label") || "").trim().length > 0,
    ".pn-tabs tablist has a non-empty localized aria-label",
  );
  const main = painel.el.querySelector(".pn-main");
  assert.ok(main, 'Big Panel renders <main class="pn-main"> landmark');
  assert.equal(main.tagName, "MAIN");
  assert.notEqual(
    main.getAttribute("role"),
    "tabpanel",
    "<main> landmark must not be overwritten with role=tabpanel",
  );
  const body = painel.el.querySelector(".pn-body");
  assert.ok(main.contains(body), "<main> wraps #pn-body tabpanel");
  assert.equal(body.tagName, "DIV");
  assert.equal(body.getAttribute("role"), "tabpanel");
  assert.equal(body.getAttribute("aria-labelledby"), activeTab.id);
  assert.equal(activeTab.getAttribute("aria-controls"), "pn-body");
  assert.equal(activeTab.getAttribute("tabindex"), "0");
  const allTabs = painel.el.find(".pn-tab");
  assert.equal(
    allTabs.filter((x) => x.getAttribute("tabindex") === "0").length,
    1,
  );
  activeTab.fire("keydown", { key: "End" });
  assert.equal(painel.area(), "github");
  painel.el.querySelector(".pn-tab.on").fire("keydown", { key: "Home" });
  assert.equal(painel.area(), "dia");
  painel.select("whatsapp");
  await flush();

  // Photo thumbnail is wrapped in a keyboard-operable <button>
  const photoBtn = painel.el.querySelector(".pn-photo-btn");
  assert.ok(photoBtn, "photo thumbnail is wrapped in a button");
  assert.equal(photoBtn.tagName, "BUTTON");
  assert.equal(photoBtn.find("img").length, 1);

  // Opening the photo shows a native <dialog> outside body with focused close button
  photoBtn.fire("click");
  const dialog = painel.el.find("dialog")[0];
  assert.ok(dialog, "photo lightbox is a native <dialog>");
  assert.equal(dialog.open, true);
  assert.equal(
    body.contains(dialog),
    false,
    "<dialog> is mounted outside body",
  );
  const closeBtn = dialog.querySelector(".pn-zoom-close");
  assert.ok(closeBtn, "visible focusable close button inside <dialog>");
  assert.equal(
    document.activeElement,
    closeBtn,
    "close button receives focus on open",
  );

  // Guard: window capture Escape listener yields while <dialog open> is active
  const escEv = {
    key: "Escape",
    preventDefault() {},
    stopImmediatePropagation() {},
  };
  for (const fn of winKeyHandlers) fn(escEv);
  assert.equal(
    closedPainel,
    0,
    "Escape does not close Big Panel while photo dialog is open",
  );

  // Closing the <dialog> restores focus to the photo trigger button
  dialog.close();
  assert.equal(dialog.open, false);
  assert.equal(
    document.activeElement,
    photoBtn,
    "focus returns to photo trigger button",
  );

  // Now Escape closes Big Panel
  for (const fn of winKeyHandlers) fn(escEv);
  assert.equal(
    closedPainel,
    1,
    "Escape closes Big Panel when no dialog is open",
  );

  // Closing Big Panel restores focus to prior element
  painel.setShown(false);
  assert.equal(
    document.activeElement,
    beforeTrigger,
    "setShown(false) restores prior focus",
  );
});

test("Hub Tasks: calendar and clock popovers have aria-modal, trap Tab, close on Escape, and restore focus", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const snap = {
    items: [],
    shortcuts: {
      enabled_date_shortcuts: [
        "today",
        "tomorrow",
        "inThreeDays",
        "nextMonday",
      ],
      time_shortcuts_minutes: [540, 840, 1200],
      default_alert_minutes: 20,
    },
    windows_notifications_available: true,
    voice_ready: false,
    recording: false,
    quarantined_file: null,
    sync: {
      device_id: "pc-test-1",
      pending_outbox: 0,
      pending_peer: null,
      last_synced_at: null,
      last_error: null,
      quarantined_count: 0,
      poison_count: 0,
      revoked: false,
      conflicts: [],
      unsynced_item_ids: [],
    },
  };
  internals.invoke = async (cmd) => {
    if (cmd === "tasks_state") return snap;
    if (cmd === "tasks_propose_from_text") {
      return {
        id: "prop-a11y-1",
        title: "Consulta",
        date_state: "ambiguous",
        due_date: null,
        date_phrase: "sexta",
        time_state: "unspecified",
        due_time: null,
        time_phrase: null,
        priority: "normal",
      };
    }
    return undefined;
  };

  const page = root();
  const ctx = {};
  await tasksPage(page, ctx);
  t.after(() => ctx.cleanup?.());

  const captureInput = page.querySelector(".tasks-capture-input");
  const proposeBtn = page
    .find("button")
    .find((b) => b.textContent === "Propor");
  captureInput.value = "Consulta";
  proposeBtn.fire("click");
  await flush();

  const inspector = page.querySelector(".tasks-inspector");
  const [calTrigger, clockTrigger] = inspector.find(".tasks-picker-btn");
  assert.ok(calTrigger && clockTrigger);

  // Calendar popover
  calTrigger.fire("click");
  const calPop = inspector.querySelector(".tasks-calendar-popover");
  assert.ok(calPop);
  assert.equal(calPop.getAttribute("role"), "dialog");
  assert.equal(calPop.getAttribute("aria-modal"), "true");
  const calFocusables = getFocusable(calPop);
  assert.equal(
    document.activeElement,
    calFocusables[0],
    "focus moves into calendar popover",
  );

  // Tab wraps inside calendar popover
  const calLast = calFocusables[calFocusables.length - 1];
  calLast.focus();
  calLast.fire("keydown", { key: "Tab", shiftKey: false, bubbles: true });
  assert.equal(document.activeElement, calFocusables[0]);

  // Escape from a child control closes calendar popover and restores focus to trigger
  calFocusables[2].focus();
  calFocusables[2].fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(inspector.querySelector(".tasks-calendar-popover"), null);
  assert.equal(
    document.activeElement,
    calTrigger,
    "focus returns to calendar trigger button",
  );

  // Clock popover
  clockTrigger.fire("click");
  const clkPop = inspector.querySelector(".tasks-clock-popover");
  assert.ok(clkPop);
  assert.equal(clkPop.getAttribute("role"), "dialog");
  assert.equal(clkPop.getAttribute("aria-modal"), "true");
  const clkFocusables = getFocusable(clkPop);
  assert.equal(
    document.activeElement,
    clkFocusables[0],
    "focus moves into clock popover",
  );

  // Escape from child control closes clock popover and restores focus to clock trigger
  clkFocusables[1].focus();
  clkFocusables[1].fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(inspector.querySelector(".tasks-clock-popover"), null);
  assert.equal(
    document.activeElement,
    clockTrigger,
    "focus returns to clock trigger button",
  );
});

test("Island: What's New dialog and Permission Approval alertdialog roles and safe focus entry", () => {
  // What's New
  const wn = buildWhatsNew();
  const wnCard = wn.el.querySelector(".card");
  assert.equal(wnCard.getAttribute("role"), "dialog");
  assert.equal(wnCard.getAttribute("aria-modal"), "true");
  assert.equal(wnCard.getAttribute("aria-labelledby"), "whatsnew-title");
  assert.equal(wnCard.getAttribute("tabindex"), "-1");
  wn.sync();
  assert.equal(
    document.activeElement,
    wnCard,
    "What's New moves focus into card on activation",
  );

  // Permission Approval
  let decided = null;
  const views = buildViews(
    {
      setView: () => {},
      cancelDrop: () => {},
      draftDroppedFile: async () => {},
      collapse: () => {},
      foldApproval: () => {},
      setFocus: () => {},
      openTerminal: () => {},
      openTarget: () => {},
      openUrl: () => {},
      decide: (d) => {
        decided = d;
      },
      answer: () => {},
      answerInTerminal: () => {},
      toggleSound: () => {},
      setVolume: () => {},
      setAutoClose: () => {},
      openSettingsWindow: () => {},
      blip: () => {},
      chooseOutfit: () => {},
      previewOutfit: () => {},
      keyboard: () => {},
      holdOpen: () => {},
      launched: () => {},
      closePainel: () => {},
      showCardFor: () => {},
      openChat: () => {},
      openPainelAt: () => {},
    },
    () => {},
  );
  const approval = views.get("approval");
  const card = approval.el.querySelector(".card");
  assert.equal(card.getAttribute("role"), "alertdialog");
  assert.equal(card.getAttribute("aria-modal"), "true");
  assert.equal(card.getAttribute("aria-labelledby"), "approval-title");
  assert.equal(card.getAttribute("aria-describedby"), "approval-desc");
  assert.equal(card.getAttribute("tabindex"), "-1");

  const prevPending = State.pendingApproval;
  State.pendingApproval = {
    requestId: "req-a11y-1",
    sessionId: "s1",
    pillId: "agent_claude",
    tool: "Bash",
    command: "echo ok",
  };
  try {
    approval.sync();
    assert.equal(
      document.activeElement,
      card,
      "Approval focuses container, NOT Allow button",
    );
    const allowBtn = card
      .find("button")
      .find((b) => b.classList.contains("primary"));
    assert.notEqual(
      document.activeElement,
      allowBtn,
      "Allow button is never auto-focused",
    );
    // CLICK_GUARD_MS still protects immediate clicks
    allowBtn.fire("click");
    assert.equal(decided, null, "CLICK_GUARD_MS blocks immediate click");
  } finally {
    State.pendingApproval = prevPending;
  }
});

test("Island header: inline tabs wired as tablist, external shortcuts outside tablist, and all 7 icon buttons labeled", () => {
  const prevView = State.view;
  State.view = "overview";
  try {
    const viewsEl = h("div", { id: "views" });
    const selected = [];
    const header = buildHeader(
      {
        setView: (v) => {
          selected.push(v);
          State.view = v;
          header.sync();
        },
        cancelDrop: () => {},
        draftDroppedFile: async () => {},
        collapse: () => {},
        foldApproval: () => {},
        setFocus: () => {},
        openTerminal: () => {},
        openTarget: () => {},
        openUrl: () => {},
        decide: () => {},
        answer: () => {},
        answerInTerminal: () => {},
        toggleSound: () => {},
        setVolume: () => {},
        setAutoClose: () => {},
        openSettingsWindow: () => {},
        blip: () => {},
        chooseOutfit: () => {},
        previewOutfit: () => {},
        keyboard: () => {},
        holdOpen: () => {},
        launched: () => {},
        closePainel: () => {},
        showCardFor: () => {},
        openChat: () => {},
        openPainelAt: () => {},
      },
      viewsEl,
    );

    const tablist = header.el.querySelector(".tabs-list");
    assert.equal(tablist.getAttribute("role"), "tablist");
    assert.equal(viewsEl.getAttribute("role"), "tabpanel");
    assert.equal(
      viewsEl.getAttribute("aria-labelledby"),
      "island-tab-overview",
    );

    // 7 inline tabs have role="tab" and live inside role="tablist" without aria-owns
    const allTabButtons = header.el.find(".tab");
    const roleTabs = allTabButtons.filter(
      (b) => b.getAttribute("role") === "tab",
    );
    assert.equal(roleTabs.length, 7);
    assert.equal(tablist.getAttribute("aria-owns"), null);
    for (const tab of roleTabs) {
      assert.equal(
        tablist.contains(tab),
        true,
        `${tab.id} must be inside .tabs-list`,
      );
    }
    const clipboardTab = allTabButtons[6];
    assert.equal(clipboardTab.id, "island-tab-clipboard");
    assert.equal(tablist.contains(clipboardTab), true);

    // External shortcuts (tabNotes, tabMail, tabOcr) are outside role="tablist" and are standard buttons
    const notesBtn = allTabButtons[7];
    const mailBtn = allTabButtons[8];
    const ocrBtn = allTabButtons[9];
    for (const ext of [notesBtn, mailBtn, ocrBtn]) {
      assert.equal(
        ext.getAttribute("role"),
        null,
        "external shortcut is a standard button",
      );
      assert.equal(
        tablist.contains(ext),
        false,
        "external shortcut is outside tablist",
      );
    }

    // All 7 previously unlabeled icon buttons have localized aria-label
    const [tabHome, tabChat, tabDrop, tabLaunch] = allTabButtons;
    const actionBtns = header.el
      .querySelector(".header-actions")
      .children.filter((c) => c.tagName === "BUTTON");
    const [gearBtn, soundBtn, closeBtn] = actionBtns;
    for (const btn of [
      tabHome,
      tabChat,
      tabDrop,
      tabLaunch,
      gearBtn,
      soundBtn,
      closeBtn,
    ]) {
      assert.ok(
        btn.getAttribute("aria-label")?.trim(),
        `missing aria-label on button with title=${btn.getAttribute("title")}`,
      );
    }

    // Keyboard navigation across inline tabs: ArrowRight, End, Home, ArrowLeft
    tabHome.fire("keydown", { key: "ArrowRight" });
    assert.equal(State.view, "prompt");
    assert.equal(tabChat.getAttribute("aria-selected"), "true");
    assert.equal(tabChat.getAttribute("tabindex"), "0");
    assert.equal(tabHome.getAttribute("tabindex"), "-1");
    assert.equal(viewsEl.getAttribute("aria-labelledby"), "island-tab-prompt");

    tabChat.fire("keydown", { key: "End" });
    assert.equal(State.view, "clipboard");
    assert.equal(clipboardTab.getAttribute("aria-selected"), "true");

    clipboardTab.fire("keydown", { key: "Home" });
    assert.equal(State.view, "overview");
    assert.equal(tabHome.getAttribute("aria-selected"), "true");
  } finally {
    State.view = prevView;
  }
});

test("Island: #views preserves role=tabpanel outside painel and #mini-grid labels compact agent indicators", () => {
  const islandSrc = readFileSync(
    new URL("../src/island/island.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    islandSrc,
    /if \(State\.view === "painel"\) this\.viewsEl\.setAttribute\("role", "none"\);\s*else this\.viewsEl\.setAttribute\("role", "tabpanel"\);/,
    "#views must restore role=tabpanel when view !== painel",
  );
  assert.match(
    islandSrc,
    /id:\s*"mini-grid"[\s\S]*?role:\s*"group"[\s\S]*?"aria-label":\s*tl\("Active agents"\)[\s\S]*?"aria-live":\s*"polite"/,
    "#mini-grid must be a labeled polite group",
  );
  assert.match(
    islandSrc,
    /this\.miniGrid\.setAttribute\("aria-hidden", showGrid \? "false" : "true"\);/,
    "#mini-grid must toggle aria-hidden when hidden in expanded mode",
  );

  const task = {
    id: "agent_test_a11y",
    name: "Claude Code",
    color: "#d97757",
    state: "working",
    stepIndex: 0,
    steps: [],
    source: "agent",
    isIntegration: false,
  };

  // Decorative mini-bot (pills/spotify) stays hidden from assistive tech
  const decorative = createMiniBot(task, 24);
  assert.equal(decorative.getAttribute("role"), null);
  assert.equal(decorative.getAttribute("aria-label"), null);
  assert.equal(decorative.getAttribute("aria-hidden"), "true");
  assert.equal(
    decorative.find("canvas")[0].getAttribute("aria-hidden"),
    "true",
  );

  // Accessible mini-bot (#mini-grid) carries role="img", localized aria-label, and title
  const host = root();
  const accessible = createMiniBot(task, 13, undefined, { accessible: true });
  host.append(accessible);
  assert.equal(accessible.getAttribute("role"), "img");
  assert.equal(accessible.getAttribute("aria-hidden"), null);
  assert.equal(
    accessible.getAttribute("aria-label"),
    "Claude Code: Trabalhando",
  );
  assert.equal(accessible.title, "Claude Code: Trabalhando");
  assert.equal(
    accessible.find("canvas")[0].getAttribute("aria-hidden"),
    "true",
  );

  // syncMiniBotStates updates aria-label and title when state changes
  task.state = "finished";
  syncMiniBotStates([task]);
  assert.equal(accessible.getAttribute("aria-label"), "Claude Code: Feito");
  assert.equal(accessible.title, "Claude Code: Feito");

  host.replaceChildren();
  pruneMiniBots();
});
