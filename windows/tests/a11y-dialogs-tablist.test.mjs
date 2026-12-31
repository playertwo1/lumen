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
const docMouseHandlers = [];
const docKeyHandlers = [];
document.addEventListener = (type, fn, opts) => {
  const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
  if (type === "mousedown") docMouseHandlers.push(fn);
  if (type === "keydown") docKeyHandlers.push({ fn, capture });
};
document.removeEventListener = (type, fn) => {
  if (type === "mousedown") {
    const idx = docMouseHandlers.indexOf(fn);
    if (idx !== -1) docMouseHandlers.splice(idx, 1);
  }
  if (type === "keydown") {
    const idx = docKeyHandlers.findIndex((entry) => entry.fn === fn);
    if (idx !== -1) docKeyHandlers.splice(idx, 1);
  }
};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
const winKeyHandlers = [];
const winKeyEntries = [];
const winResizeHandlers = [];
const winScrollHandlers = [];
window.addEventListener = (type, fn, opts) => {
  const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
  if (type === "keydown") {
    winKeyHandlers.push(fn);
    winKeyEntries.push({ fn, capture });
  }
  if (type === "resize") winResizeHandlers.push(fn);
  if (type === "scroll") winScrollHandlers.push({ fn, capture });
};
window.removeEventListener = (type, fn, opts) => {
  const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
  if (type === "keydown") {
    const idx = winKeyHandlers.indexOf(fn);
    if (idx !== -1) winKeyHandlers.splice(idx, 1);
    const entryIdx = winKeyEntries.findIndex((entry) => entry.fn === fn);
    if (entryIdx !== -1) winKeyEntries.splice(entryIdx, 1);
  }
  if (type === "resize") {
    const idx = winResizeHandlers.indexOf(fn);
    if (idx !== -1) winResizeHandlers.splice(idx, 1);
  }
  if (type === "scroll") {
    const idx = winScrollHandlers.findIndex(
      (entry) => entry.fn === fn && entry.capture === capture,
    );
    if (idx !== -1) winScrollHandlers.splice(idx, 1);
  }
};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { h } = await import("../src/views/dom.ts");
const {
  createModalHost,
  getFocusable,
  isBlockedByOpenOverlay,
  setSubtreeActive,
  trapFocus,
  wireListbox,
  wireTablist,
  wireToolbar,
} = await import("../src/views/a11y.ts");
const { CompanionActionPopover } = await import(
  "../src/views/companion-popover.ts"
);
const { fromEdit, makeDiffStep } = await import("../src/core/diff.ts");
const { WhatsNew } = await import("../src/whats-new/controller.ts");
const { buildPainel } = await import("../src/painel/painel.ts");
const { buildHeader, buildViews } = await import("../src/views/views.ts");
const { buildWhatsNew } = await import("../src/views/whatsnew.ts");
const { State } = await import("../src/core/state.ts");
const { WhatsApp } = await import("../src/core/whatsapp.ts");
const { IlhaInfo } = await import("../src/core/ilha-info.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const { tasksPage } = await import("../src/hub/pages/tasks.ts");
const { createMiniBot, syncMiniBotStates, pruneMiniBots } = await import(
  "../src/mochi/minibots.ts"
);
const { colorDot } = await import("../src/settings/colors.ts");
const { PILL_PALETTE, pillColorName } = await import(
  "../src/core/pill-colors.ts"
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

test("wireListbox: combobox mode wires ARIA attributes, aria-activedescendant, and aria-selected without roving tabindex on options", () => {
  const host = root();
  const input = h("input", { type: "text" });
  const opt1 = h("div", { id: "cbx-1", text: "Alpha" });
  const opt2 = h("div", { id: "cbx-2", text: "Beta" });
  const group = h(
    "div",
    { role: "group", "aria-labelledby": "cbx-grp" },
    h("div", { id: "cbx-grp", text: "Group" }),
    opt1,
    opt2,
  );
  const listbox = h("div", {}, group);
  host.append(input, listbox);

  const handle = wireListbox({
    input,
    listbox,
    id: "cbx-list",
    label: "Demo results",
    autocomplete: "list",
    expanded: true,
  });

  assert.equal(input.getAttribute("role"), "combobox");
  assert.equal(input.getAttribute("aria-controls"), "cbx-list");
  assert.equal(input.getAttribute("aria-expanded"), "true");
  assert.equal(input.getAttribute("aria-autocomplete"), "list");
  assert.equal(listbox.id, "cbx-list");
  assert.equal(listbox.getAttribute("role"), "listbox");
  assert.equal(listbox.getAttribute("aria-label"), "Demo results");

  // Options need role="option" to be collected by defaultPopupItems
  opt1.setAttribute("role", "option");
  opt2.setAttribute("role", "option");
  const synced = handle.syncOptions(0);
  assert.equal(synced.length, 2);
  assert.equal(opt1.getAttribute("aria-selected"), "true");
  assert.equal(opt2.getAttribute("aria-selected"), "false");
  assert.equal(input.getAttribute("aria-activedescendant"), "cbx-1");
  assert.equal(
    opt1.getAttribute("tabindex"),
    null,
    "combobox options stay out of Tab order",
  );

  handle.setActiveOption(opt2);
  assert.equal(opt1.getAttribute("aria-selected"), "false");
  assert.equal(opt2.getAttribute("aria-selected"), "true");
  assert.equal(input.getAttribute("aria-activedescendant"), "cbx-2");

  handle.setActiveOption(null);
  assert.equal(opt2.getAttribute("aria-selected"), "false");
  assert.equal(input.getAttribute("aria-activedescendant"), null);

  handle.setExpanded(false);
  assert.equal(input.getAttribute("aria-expanded"), "false");

  handle.setActiveOption(opt1);
  handle.destroy();
  assert.equal(input.getAttribute("aria-activedescendant"), null);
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

test("Hub Tasks: narrow viewport (<=980px) isolates inspector as modal dialog, traps Tab, isolates nested popover Escape, and restores aside above 980px", async (t) => {
  const prevMatchMedia = window.matchMedia;
  const mediaListeners = [];
  let narrowMatches = true;
  let removedListeners = 0;
  window.matchMedia = (query) => {
    const isNarrowQuery = query === "(max-width: 980px)";
    return {
      get matches() {
        return isNarrowQuery ? narrowMatches : false;
      },
      media: query,
      addEventListener: (type, fn) => {
        if (isNarrowQuery && type === "change") mediaListeners.push(fn);
      },
      removeEventListener: (type, fn) => {
        if (isNarrowQuery && type === "change") {
          const idx = mediaListeners.indexOf(fn);
          if (idx !== -1) {
            mediaListeners.splice(idx, 1);
            removedListeners++;
          }
        }
      },
    };
  };

  t.after(() => {
    window.matchMedia = prevMatchMedia;
    internals.invoke = originalInvoke;
  });

  const snap = {
    items: [
      {
        id: "t-narrow-1",
        text: "Enviar relatório",
        due: "",
        due_date: "2026-11-14",
        due_time: "14:00",
        time_zone: "America/Sao_Paulo",
        alert_minutes: 20,
        priority: "normal",
        subtasks: [],
        recurrence: null,
        series_id: null,
        done: false,
        created_at: "2026-11-14T10:00:00Z",
        done_at: null,
        snoozed_until: null,
        source: null,
        source_stale: false,
        version: 1,
        deleted_at: null,
      },
    ],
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
        id: "prop-narrow-1",
        title: "Consulta médica",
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
  t.after(() => ctx.onLeave?.());

  const inspector = page.querySelector(".tasks-inspector");
  const mainCol = page.querySelector(".tasks-main");
  const pageHeader = page.querySelector(".tasks-page-head");
  const captureCard = page.querySelector(".tasks-capture-card");
  const captureInput = page.querySelector(".tasks-capture-input");
  const proposeBtn = page
    .find("button")
    .find((b) => b.textContent === "Propor");

  // Closed inspector has no dialog semantics or background inert
  assert.equal(inspector.getAttribute("role"), null);
  assert.equal(inspector.getAttribute("aria-modal"), null);
  assert.equal(mainCol.hasAttribute("inert"), false);

  // Open proposal inspector in narrow viewport
  captureInput.value = "Consulta médica sexta";
  proposeBtn.fire("click");
  await flush();

  assert.equal(inspector.hidden, false);
  assert.equal(inspector.getAttribute("role"), "dialog");
  assert.equal(inspector.getAttribute("aria-modal"), "true");
  assert.ok(inspector.getAttribute("aria-label"));
  assert.equal(mainCol.hasAttribute("inert"), true);
  assert.equal(mainCol.getAttribute("aria-hidden"), "true");
  assert.equal(pageHeader.hasAttribute("inert"), true);
  assert.equal(pageHeader.getAttribute("aria-hidden"), "true");
  assert.equal(captureCard.hasAttribute("inert"), true);
  assert.equal(captureCard.getAttribute("aria-hidden"), "true");

  // Tab and Shift+Tab wrap inside inspectorSlot
  const focusables = getFocusable(inspector);
  assert.ok(focusables.length >= 2);
  const first = focusables[0];
  const last = focusables[focusables.length - 1];

  last.focus();
  const evFwd = last.fire("keydown", {
    key: "Tab",
    shiftKey: false,
    bubbles: true,
  });
  assert.equal(evFwd.defaultPrevented, true);
  assert.equal(document.activeElement, first);

  const evBack = first.fire("keydown", {
    key: "Tab",
    shiftKey: true,
    bubbles: true,
  });
  assert.equal(evBack.defaultPrevented, true);
  assert.equal(document.activeElement, last);

  // Nested calendar popover Escape closes only popover, not inspector
  const [calTrigger, clockTrigger] = inspector.find(".tasks-picker-btn");
  calTrigger.fire("click");
  const calPop = inspector.querySelector(".tasks-calendar-popover");
  assert.ok(calPop);
  const calFocusables = getFocusable(calPop);
  calFocusables[0].fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(inspector.querySelector(".tasks-calendar-popover"), null);
  assert.equal(
    inspector.hidden,
    false,
    "inspector stays open after popover Escape",
  );
  assert.equal(inspector.getAttribute("role"), "dialog");
  assert.equal(document.activeElement, calTrigger);

  // Escape dispatched directly on inspectorSlot while clock popover is open also closes only the popover
  clockTrigger.fire("click");
  assert.ok(inspector.querySelector(".tasks-clock-popover"));
  inspector.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(inspector.querySelector(".tasks-clock-popover"), null);
  assert.equal(
    inspector.hidden,
    false,
    "inspector stays open after direct Escape with popover open",
  );
  assert.equal(document.activeElement, clockTrigger);

  // Next Escape closes the narrow inspector, clears inert, and restores focus to captureInput
  inspector.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(inspector.hidden, true);
  assert.equal(inspector.getAttribute("role"), null);
  assert.equal(inspector.getAttribute("aria-modal"), null);
  assert.equal(mainCol.hasAttribute("inert"), false);
  assert.equal(pageHeader.hasAttribute("inert"), false);
  assert.equal(captureCard.hasAttribute("inert"), false);
  assert.equal(document.activeElement, captureInput);

  // Open edit inspector in narrow mode, then widen viewport above 980px
  const editBtn = page.querySelector(".tasks-edit-btn");
  editBtn.fire("click");
  assert.equal(inspector.hidden, false);
  assert.equal(inspector.getAttribute("role"), "dialog");
  assert.equal(inspector.getAttribute("aria-modal"), "true");
  assert.equal(mainCol.hasAttribute("inert"), true);

  narrowMatches = false;
  for (const fn of [...mediaListeners]) fn({ matches: false });
  assert.equal(inspector.hidden, false, "widening keeps inspector open");
  assert.equal(inspector.getAttribute("role"), null);
  assert.equal(inspector.getAttribute("aria-modal"), null);
  assert.equal(mainCol.hasAttribute("inert"), false);
  assert.equal(pageHeader.hasAttribute("inert"), false);
  assert.equal(captureCard.hasAttribute("inert"), false);

  // Narrowing back below 980px re-activates modal isolation
  narrowMatches = true;
  for (const fn of [...mediaListeners]) fn({ matches: true });
  assert.equal(inspector.getAttribute("role"), "dialog");
  assert.equal(inspector.getAttribute("aria-modal"), "true");
  assert.equal(mainCol.hasAttribute("inert"), true);

  // Escape closes edit inspector and restores focus to .tasks-edit-btn after inert is cleared
  inspector.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(inspector.hidden, true);
  assert.equal(mainCol.hasAttribute("inert"), false);
  const restoredEditBtn = page.querySelector(".tasks-edit-btn");
  assert.equal(document.activeElement, restoredEditBtn);

  // Leaving the page cleans up the matchMedia listener and any active modal state
  restoredEditBtn.fire("click");
  assert.equal(mainCol.hasAttribute("inert"), true);
  ctx.onLeave();
  assert.equal(removedListeners, 1);
  assert.equal(mainCol.hasAttribute("inert"), false);
  assert.equal(inspector.getAttribute("role"), null);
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

test("Approval dialog: propor_delegacao binds aria-describedby to visible #approval-desc-full and restores #approval-desc", () => {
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
    () => {},
  );
  const approval = views.get("approval");
  const card = approval.el.querySelector(".card");
  const code = card.querySelector("#approval-desc");
  const fullText = card.querySelector("#approval-desc-full");
  assert.ok(code, "#approval-desc must exist");
  assert.ok(fullText, "#approval-desc-full must exist");

  const prevPending = State.pendingApproval;
  try {
    State.pendingApproval = {
      requestId: "req-deleg-1",
      sessionId: "mochi",
      pillId: "mochi",
      coucouKind: "mochi_tool",
      tool: "propor_delegacao",
      mochiSummary: "Linha 1 do pedido externo\nLinha 2 com contexto detalhado",
      mochiRisk: "high",
      allowAlways: false,
    };
    approval.sync();
    assert.equal(card.getAttribute("aria-describedby"), "approval-desc-full");
    assert.equal(code.hidden, true);
    assert.equal(fullText.hidden, false);
    assert.equal(
      fullText.textContent,
      "Linha 1 do pedido externo\nLinha 2 com contexto detalhado",
    );

    // Empty mochiSummary still keeps #approval-desc-full non-empty via fallback.
    State.pendingApproval = {
      requestId: "req-deleg-empty",
      sessionId: "mochi",
      pillId: "mochi",
      coucouKind: "mochi_tool",
      tool: "propor_delegacao",
      mochiSummary: "",
      command: "",
      mochiRisk: "high",
      allowAlways: false,
    };
    approval.sync();
    assert.equal(card.getAttribute("aria-describedby"), "approval-desc-full");
    assert.equal(fullText.hidden, false);
    assert.equal(fullText.textContent, "propor_delegacao");

    // Switching back to a standard approval restores #approval-desc.
    State.pendingApproval = {
      requestId: "req-std-1",
      sessionId: "s1",
      pillId: "agent_claude",
      tool: "Bash",
      command: "echo ok",
    };
    approval.sync();
    assert.equal(card.getAttribute("aria-describedby"), "approval-desc");
    assert.equal(code.hidden, false);
    assert.equal(fullText.hidden, true);
    assert.equal(code.textContent, "echo ok");
  } finally {
    State.pendingApproval = prevPending;
  }
});

test("Island header: 4 primary tabs wired as tablist, Mais popup menu wired as role=menu, and all icon buttons labeled", () => {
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

    // 4 primary tabs have role="tab" and live inside role="tablist" without aria-owns
    const allTabButtons = header.el.find(".tab");
    const roleTabs = allTabButtons.filter(
      (b) => b.getAttribute("role") === "tab",
    );
    assert.equal(roleTabs.length, 4);
    assert.equal(tablist.getAttribute("aria-owns"), null);
    for (const tab of roleTabs) {
      assert.equal(
        tablist.contains(tab),
        true,
        `${tab.id} must be inside .tabs-list`,
      );
    }
    const agendaTab = allTabButtons[3];
    assert.equal(agendaTab.id, "island-tab-agenda");
    assert.equal(tablist.contains(agendaTab), true);

    // Secondary actions live inside the Mais popup menu (role="menu")
    const maisMenu = header.menuEl;
    assert.equal(maisMenu.getAttribute("role"), "menu");
    assert.equal(maisMenu.hidden, true);
    assert.equal(tablist.contains(maisMenu), false);

    // All primary tabs and header action buttons have aria-label
    const [tabHome, tabChat, tabTasks, tabAgenda] = allTabButtons;
    const actionBtns = header.el
      .querySelector(".header-actions")
      .children.filter((c) => c.tagName === "BUTTON");
    assert.equal(actionBtns.length, 3);
    for (const btn of [tabHome, tabChat, tabTasks, tabAgenda, ...actionBtns]) {
      assert.ok(
        btn.getAttribute("aria-label")?.trim(),
        `missing aria-label on button with title=${btn.getAttribute("title")}`,
      );
    }

    // Keyboard navigation across primary inline tabs: ArrowRight, End, Home
    tabHome.fire("keydown", { key: "ArrowRight" });
    assert.equal(State.view, "prompt");
    assert.equal(tabChat.getAttribute("aria-selected"), "true");
    assert.equal(tabChat.getAttribute("tabindex"), "0");
    assert.equal(tabHome.getAttribute("tabindex"), "-1");
    assert.equal(viewsEl.getAttribute("aria-labelledby"), "island-tab-prompt");

    tabChat.fire("keydown", { key: "End" });
    assert.equal(State.view, "agenda");
    assert.equal(agendaTab.getAttribute("aria-selected"), "true");

    agendaTab.fire("keydown", { key: "Home" });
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

test("trapFocus: supports restoreFocus, trigger aria-expanded, shouldHandleEscape, and inertTargets", () => {
  const host = root();
  const trigger = h("button", {
    type: "button",
    "aria-expanded": "false",
    text: "Open",
  });
  const bgMain = h("main", {}, trigger);
  const bgAlreadyHidden = h("aside", { "aria-hidden": "false" });
  const bgAlreadyInert = h("section", { inert: "" });
  const b1 = h("button", { type: "button", text: "Inside 1" });
  const b2 = h("button", { type: "button", text: "Inside 2" });
  const overlay = h("div", { role: "dialog", "aria-modal": "true" }, b1, b2);
  host.append(bgMain, bgAlreadyHidden, bgAlreadyInert, overlay);

  trigger.focus();
  let allowEscape = false;
  let escaped = 0;
  const release = trapFocus(overlay, {
    trigger,
    restoreFocus: true,
    onEscape: () => escaped++,
    shouldHandleEscape: () => allowEscape,
    inertTargets: [bgMain, bgAlreadyHidden, bgAlreadyInert, host, overlay],
  });

  // Activation updates trigger, moves focus, and isolates siblings (not self or ancestor)
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.equal(document.activeElement, b1);
  assert.equal(bgMain.hasAttribute("inert"), true);
  assert.equal(bgMain.getAttribute("aria-hidden"), "true");
  assert.equal(bgAlreadyHidden.getAttribute("aria-hidden"), "true");
  assert.equal(host.hasAttribute("inert"), false, "ancestor is never inerted");
  assert.equal(
    overlay.hasAttribute("inert"),
    false,
    "overlay itself is never inerted",
  );

  // shouldHandleEscape=false yields Escape to nested widgets
  const evBlocked = b1.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(evBlocked.defaultPrevented, false);
  assert.equal(escaped, 0);

  // shouldHandleEscape=true invokes onEscape
  allowEscape = true;
  const evAllowed = b2.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(evAllowed.defaultPrevented, true);
  assert.equal(escaped, 1);

  // Release restores inert/aria-hidden, resets aria-expanded, and restores prior focus
  release();
  assert.equal(bgMain.hasAttribute("inert"), false);
  assert.equal(bgMain.getAttribute("aria-hidden"), null);
  assert.equal(
    bgAlreadyHidden.getAttribute("aria-hidden"),
    "false",
    "prior aria-hidden value is restored",
  );
  assert.equal(
    bgAlreadyInert.hasAttribute("inert"),
    true,
    "prior inert attribute is preserved",
  );
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement, trigger);

  // Release with restoreFocus: false suppresses focus restoration and supports resolver
  const fallback = h("button", { type: "button", text: "Fallback" });
  host.append(fallback);
  const release2 = trapFocus(overlay, {
    restoreFocus: () => fallback,
    trigger,
    inertTargets: [bgMain],
  });
  assert.equal(document.activeElement, b1);
  release2({ restoreFocus: false });
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(bgMain.hasAttribute("inert"), false);
  assert.equal(
    document.activeElement,
    b1,
    "restoreFocus: false does not steal focus",
  );
});

test.skip("Big Panel: chatDrawer has aria-modal, traps focus, isolates background inert, guards picking Escape, survives drawToday(), and cleans up on setShown(false)", async (t) => {
  const beforeWa = WhatsApp.view;
  const beforeWeatherOn = IlhaInfo.weatherOn;
  t.after(() => {
    WhatsApp.view = beforeWa;
    IlhaInfo.weatherOn = beforeWeatherOn;
    internals.invoke = originalInvoke;
  });

  WhatsApp.view = {
    on: false,
    link: { state: "idle" },
    conversations: [],
    unread: 0,
    sending: false,
    sendError: null,
    down: false,
  };
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "painel_board") {
      return { available: true, brain: "ok", cards: [] };
    }
    if (cmd === "painel_mail_state") return "ok";
    return undefined;
  };

  const beforeTrigger = h("button", { type: "button", text: "Island trigger" });
  beforeTrigger.focus();

  const painel = buildPainel({
    closePainel: () => {},
    decide: () => {},
    showCardFor: () => {},
  });
  t.after(() => painel.setShown(false));

  painel.setShown(true);
  await flush();
  await flush();

  const chatDrawer = painel.el.querySelector(".pn-chat-drawer");
  const body = painel.el.querySelector(".pn-body");
  const header = painel.el.querySelector(".pn-top");
  const askBtn = painel.el.querySelector(".pn-ask");
  assert.ok(chatDrawer && body && header && askBtn);
  assert.equal(chatDrawer.getAttribute("role"), "dialog");
  assert.equal(chatDrawer.getAttribute("aria-modal"), "true");
  assert.ok(chatDrawer.getAttribute("aria-label")?.trim());
  assert.equal(askBtn.getAttribute("aria-haspopup"), "dialog");
  assert.equal(askBtn.getAttribute("aria-expanded"), "false");

  // Open chatDrawer from .pn-ask
  askBtn.focus();
  askBtn.fire("click");
  assert.equal(chatDrawer.classList.contains("on"), true);
  assert.equal(askBtn.getAttribute("aria-expanded"), "true");
  assert.equal(body.hasAttribute("inert"), true);
  assert.equal(body.getAttribute("aria-hidden"), "true");
  assert.equal(header.hasAttribute("inert"), true);
  assert.equal(header.getAttribute("aria-hidden"), "true");

  const focusables = getFocusable(chatDrawer);
  assert.ok(focusables.length >= 2, "chatDrawer has focusable controls");
  const chatInput = chatDrawer.querySelector(".chat-input");
  assert.ok(chatInput);
  assert.equal(
    document.activeElement,
    chatInput,
    "chat input receives focus on open",
  );

  // Tab wraps from last focusable to first, Shift+Tab wraps from first to last
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  last.focus();
  const evFwd = last.fire("keydown", {
    key: "Tab",
    shiftKey: false,
    bubbles: true,
  });
  assert.equal(evFwd.defaultPrevented, true);
  assert.equal(document.activeElement, first);

  first.focus();
  const evBack = first.fire("keydown", {
    key: "Tab",
    shiftKey: true,
    bubbles: true,
  });
  assert.equal(evBack.defaultPrevented, true);
  assert.equal(document.activeElement, last);

  // While .chat-body.picking is open, Escape closes only the model picker
  const chatBody = chatDrawer.querySelector(".chat-body");
  assert.ok(chatBody);
  chatBody.classList.add("picking");
  chatInput.focus();
  const evPickEsc = chatInput.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(
    chatDrawer.classList.contains("on"),
    true,
    "Escape does not close chatDrawer while .chat-body.picking is active",
  );
  assert.equal(evPickEsc.defaultPrevented, false);

  // Background drawToday() rebuilds .pn-ask while chatDrawer is open
  chatBody.classList.remove("picking");
  IlhaInfo.emit();
  const currentAsk = painel.el.querySelector(".pn-ask");
  assert.ok(currentAsk);
  assert.notEqual(
    currentAsk,
    askBtn,
    "drawToday() rebuilt .pn-ask in the header",
  );
  assert.equal(currentAsk.getAttribute("aria-expanded"), "true");

  // Pressing Escape again closes chatDrawer, clears inert, and restores focus to current .pn-ask
  chatInput.focus();
  const evCloseEsc = chatInput.fire("keydown", {
    key: "Escape",
    bubbles: true,
  });
  assert.equal(evCloseEsc.defaultPrevented, true);
  assert.equal(chatDrawer.classList.contains("on"), false);
  assert.equal(body.hasAttribute("inert"), false);
  assert.equal(body.getAttribute("aria-hidden"), null);
  assert.equal(header.hasAttribute("inert"), false);
  assert.equal(header.getAttribute("aria-hidden"), null);
  assert.equal(currentAsk.getAttribute("aria-expanded"), "false");
  assert.equal(
    document.activeElement,
    currentAsk,
    "focus returns to current .pn-ask after drawToday()",
  );

  // Reopen chatDrawer, then hide Painel via setShown(false): clears inert and restores beforeTrigger (not .pn-ask)
  currentAsk.fire("click");
  assert.equal(chatDrawer.classList.contains("on"), true);
  assert.equal(body.hasAttribute("inert"), true);
  painel.setShown(false);
  assert.equal(chatDrawer.classList.contains("on"), false);
  assert.equal(body.hasAttribute("inert"), false);
  assert.equal(header.hasAttribute("inert"), false);
  assert.equal(
    document.activeElement,
    beforeTrigger,
    "setShown(false) does not steal focus back to .pn-ask",
  );
});

test("Settings color palette: dialog semantics, aria-expanded, Tab trap, localized swatch names, and all close paths", (t) => {
  t.after(() => {
    setLanguage("pt-BR");
    for (const child of [...document.body.children]) child.remove();
  });

  const appShell = h("div", { id: "settings-shell" });
  let stored = {};
  const dot = colorDot(
    { id: "agent_claude", name: "Claude", color: "#F29B38" },
    "width:10px;height:10px",
    () => stored,
    (next) => {
      stored = next;
    },
  );
  appShell.append(dot);
  document.body.append(appShell);

  assert.equal(dot.getAttribute("aria-haspopup"), "dialog");
  assert.equal(dot.getAttribute("aria-expanded"), "false");

  // Open via Enter key
  dot.focus();
  const enterEv = dot.fire("keydown", { key: "Enter" });
  assert.equal(enterEv.defaultPrevented, true);
  assert.equal(dot.getAttribute("aria-expanded"), "true");

  const palette = document.body.querySelector(".palette");
  assert.ok(palette, "palette appended to document.body");
  assert.equal(palette.getAttribute("role"), "dialog");
  assert.equal(palette.getAttribute("aria-modal"), "true");
  assert.ok(palette.getAttribute("aria-label")?.trim());
  assert.equal(appShell.hasAttribute("inert"), true);
  assert.equal(appShell.getAttribute("aria-hidden"), "true");

  // Swatches have localized human-readable names (not raw hex) and synced aria-pressed
  const swatches = palette.find(".swatch");
  assert.equal(swatches.length, PILL_PALETTE.length);
  const activeSwatch = palette.querySelector(".swatch.on");
  assert.ok(activeSwatch);
  assert.equal(
    document.activeElement,
    activeSwatch,
    "active swatch receives initial focus",
  );
  for (let i = 0; i < PILL_PALETTE.length; i++) {
    const hex = PILL_PALETTE[i];
    const label = swatches[i].getAttribute("aria-label");
    assert.ok(label && !label.startsWith("#"), `expected name, got ${label}`);
    assert.equal(label, pillColorName(hex));
    assert.equal(swatches[i].getAttribute("title"), label);
    assert.equal(
      swatches[i].getAttribute("aria-pressed"),
      hex === "#F29B38" ? "true" : "false",
    );
  }

  // Tab and Shift+Tab wrap inside .palette
  const lastSwatch = swatches[swatches.length - 1];
  lastSwatch.focus();
  const tabFwd = lastSwatch.fire("keydown", {
    key: "Tab",
    shiftKey: false,
    bubbles: true,
  });
  assert.equal(tabFwd.defaultPrevented, true);
  assert.equal(document.activeElement, swatches[0]);

  const tabBack = swatches[0].fire("keydown", {
    key: "Tab",
    shiftKey: true,
    bubbles: true,
  });
  assert.equal(tabBack.defaultPrevented, true);
  assert.equal(document.activeElement, lastSwatch);

  // Escape closes palette, releases inert, resets aria-expanded, and restores focus to .color-dot
  const escEv = lastSwatch.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(escEv.defaultPrevented, true);
  assert.equal(document.body.querySelector(".palette"), null);
  assert.equal(dot.getAttribute("aria-expanded"), "false");
  assert.equal(appShell.hasAttribute("inert"), false);
  assert.equal(appShell.getAttribute("aria-hidden"), null);
  assert.equal(document.activeElement, dot);

  // Open via Space key and select a new swatch -> updates color, closes, restores focus to dot
  const spaceEv = dot.fire("keydown", { key: " " });
  assert.equal(spaceEv.defaultPrevented, true);
  const palette2 = document.body.querySelector(".palette");
  assert.ok(palette2);
  const tealSwatch = palette2.find(".swatch")[5]; // #2DD4BF
  tealSwatch.fire("click");
  assert.equal(stored.agent_claude, "#2DD4BF");
  assert.equal(document.body.querySelector(".palette"), null);
  assert.equal(dot.getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement, dot);

  // Open via click, then click outside -> closes without stealing focus
  dot.fire("click");
  assert.ok(document.body.querySelector(".palette"));
  const otherEl = h("button", { type: "button", text: "Other" });
  appShell.append(otherEl);
  otherEl.focus();
  for (const fn of [...docMouseHandlers]) fn({ target: otherEl });
  assert.equal(document.body.querySelector(".palette"), null);
  assert.equal(dot.getAttribute("aria-expanded"), "false");
  assert.equal(appShell.hasAttribute("inert"), false);
  assert.equal(document.activeElement, otherEl);

  // Open via click, then window resize -> closes cleanly
  dot.fire("click");
  assert.ok(document.body.querySelector(".palette"));
  for (const fn of [...winResizeHandlers]) fn({});
  assert.equal(document.body.querySelector(".palette"), null);
  assert.equal(dot.getAttribute("aria-expanded"), "false");
  assert.equal(appShell.hasAttribute("inert"), false);
});

test("Settings color palette: flips above near bottom edge, clamps in short viewports, and closes on capture-phase scroll", (t) => {
  const prevInnerWidth = window.innerWidth;
  const prevInnerHeight = window.innerHeight;
  const origAppend = document.body.append.bind(document.body);
  let mockPaletteHeight = 40;
  const mockPaletteWidth = 180;

  document.body.append = (...nodes) => {
    for (const node of nodes) {
      if (node?.classList?.contains?.("palette")) {
        node.offsetHeight = mockPaletteHeight;
        node.offsetWidth = mockPaletteWidth;
      }
    }
    return origAppend(...nodes);
  };

  t.after(() => {
    window.innerWidth = prevInnerWidth;
    window.innerHeight = prevInnerHeight;
    document.body.append = origAppend;
    winScrollHandlers.length = 0;
    for (const child of [...document.body.children]) child.remove();
  });

  window.innerWidth = 600;
  window.innerHeight = 500;

  const appShell = h("div", { id: "settings-shell" });
  const dot = colorDot(
    { id: "agent_claude", name: "Claude", color: "#F29B38" },
    "width:10px;height:10px",
    () => ({}),
    () => {},
  );
  appShell.append(dot);
  document.body.append(appShell);

  // 1. Fits below the dot when space below is sufficient
  dot.getBoundingClientRect = () => ({
    left: 100,
    top: 120,
    right: 110,
    bottom: 130,
    width: 10,
    height: 10,
  });
  dot.fire("click");
  let palette = document.body.querySelector(".palette");
  assert.ok(palette);
  assert.equal(palette.style.top, "138px", "places below dot at at.bottom + 8");
  assert.equal(winScrollHandlers.length, 1);
  assert.equal(
    winScrollHandlers[0].capture,
    true,
    "registers scroll listener in capture phase",
  );

  // Scroll dismisses palette without stealing focus and cleans up capture-phase scroll listener
  const otherEl = h("button", { type: "button", text: "Other" });
  appShell.append(otherEl);
  otherEl.focus();
  for (const entry of [...winScrollHandlers]) entry.fn({});
  assert.equal(document.body.querySelector(".palette"), null);
  assert.equal(dot.getAttribute("aria-expanded"), "false");
  assert.equal(appShell.hasAttribute("inert"), false);
  assert.equal(
    document.activeElement,
    otherEl,
    "scroll dismissal does not steal focus back to dot",
  );
  assert.equal(
    winScrollHandlers.length,
    0,
    "scroll listener is removed with matching capture flag on close",
  );

  // 2. Near bottom edge -> flips above dot at at.top - palette.offsetHeight - 8
  dot.getBoundingClientRect = () => ({
    left: 100,
    top: 465,
    right: 110,
    bottom: 475,
    width: 10,
    height: 10,
  });
  dot.fire("click");
  palette = document.body.querySelector(".palette");
  assert.ok(palette);
  assert.equal(
    palette.style.top,
    "417px",
    "flips above dot (465 - 40 - 8) when space below overflows viewport",
  );
  // Close via Escape and confirm scroll listener is also cleaned up
  palette
    .querySelector(".swatch")
    .fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(document.body.querySelector(".palette"), null);
  assert.equal(winScrollHandlers.length, 0);

  // 3. Short viewport (< palette.offsetHeight + 16) -> clamps top to 8px
  window.innerHeight = 48;
  mockPaletteHeight = 40;
  dot.getBoundingClientRect = () => ({
    left: 100,
    top: 20,
    right: 110,
    bottom: 30,
    width: 10,
    height: 10,
  });
  dot.fire("click");
  palette = document.body.querySelector(".palette");
  assert.ok(palette);
  assert.equal(
    palette.style.top,
    "8px",
    "clamps top to 8px when viewport is shorter than palette + margins",
  );
  for (const entry of [...winScrollHandlers]) entry.fn({});
  assert.equal(document.body.querySelector(".palette"), null);
  assert.equal(winScrollHandlers.length, 0);
});

test("createModalHost: enforces ARIA dialog semantics, manages static/dynamic inertTargets, handles Escape, and supports conditional restoreFocus", () => {
  const host = root();
  const trigger = h("button", { type: "button", text: "Open" });
  const bgStatic = h("div", {}, h("button", { type: "button", text: "Bg 1" }));
  const bgDynamic = h("div", {}, h("button", { type: "button", text: "Bg 2" }));
  const b1 = h("button", { type: "button", text: "Inside 1" });
  const b2 = h("button", { type: "button", text: "Inside 2" });
  const modal = h("div", {}, b1, b2);
  host.append(trigger, bgStatic, bgDynamic, modal);

  // Runtime validation rejects missing accessible name or invalid role
  assert.throws(
    () => createModalHost({ container: modal, label: "   " }),
    /accessible name/,
  );
  assert.throws(
    () =>
      createModalHost({
        container: modal,
        role: "navigation",
        label: "Invalid",
      }),
    /dialog.*alertdialog/,
  );

  let dynamicTargets = [bgDynamic];
  let escaped = 0;
  const modalHost = createModalHost({
    container: modal,
    role: "alertdialog",
    labelledBy: "modal-title-id",
    describedBy: "modal-desc-id",
    trigger,
    restoreFocus: trigger,
    inertTargets: [bgStatic],
    getInertTargets: () => dynamicTargets,
    onEscape: () => escaped++,
  });

  // Static modal semantics are applied immediately
  assert.equal(modal.getAttribute("role"), "alertdialog");
  assert.equal(modal.getAttribute("aria-modal"), "true");
  assert.equal(modal.getAttribute("aria-labelledby"), "modal-title-id");
  assert.equal(modal.getAttribute("aria-describedby"), "modal-desc-id");
  assert.equal(modalHost.isActive(), false);

  // Activate is idempotent and isolates both static and dynamic inert targets
  trigger.focus();
  modalHost.activate();
  modalHost.activate();
  assert.equal(modalHost.isActive(), true);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.equal(bgStatic.hasAttribute("inert"), true);
  assert.equal(bgStatic.getAttribute("aria-hidden"), "true");
  assert.equal(bgDynamic.hasAttribute("inert"), true);
  assert.equal(bgDynamic.getAttribute("aria-hidden"), "true");
  assert.equal(document.activeElement, b1);

  // Tab wraps inside modal
  b2.focus();
  b2.fire("keydown", { key: "Tab", shiftKey: false, bubbles: true });
  assert.equal(document.activeElement, b1);

  // Escape invokes callback
  const escEv = b1.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(escEv.defaultPrevented, true);
  assert.equal(escaped, 1);

  // Deactivate restores inert targets, aria-expanded, and focus
  modalHost.deactivate();
  modalHost.deactivate();
  assert.equal(modalHost.isActive(), false);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(bgStatic.hasAttribute("inert"), false);
  assert.equal(bgStatic.getAttribute("aria-hidden"), null);
  assert.equal(bgDynamic.hasAttribute("inert"), false);
  assert.equal(bgDynamic.getAttribute("aria-hidden"), null);
  assert.equal(document.activeElement, trigger);

  // Dynamic getInertTargets re-evaluates on next activation and deactivate({ restoreFocus: false }) skips focus restoration
  const bgLate = h("div", {});
  host.append(bgLate);
  dynamicTargets = [bgLate];
  modalHost.activate();
  assert.equal(bgLate.hasAttribute("inert"), true);
  assert.equal(bgDynamic.hasAttribute("inert"), false);
  b2.focus();
  modalHost.deactivate({ restoreFocus: false });
  assert.equal(bgLate.hasAttribute("inert"), false);
  assert.equal(document.activeElement, b2);

  // semanticsWhileActive applies and restores ARIA attributes cleanly
  const drawer = h("div", {}, h("button", { type: "button", text: "Close" }));
  host.append(drawer);
  const drawerHost = createModalHost({
    container: drawer,
    role: "dialog",
    label: "Navigation",
    semanticsWhileActive: true,
    inertTargets: [bgStatic],
  });
  assert.equal(drawer.getAttribute("role"), null);
  assert.equal(drawer.getAttribute("aria-modal"), null);
  assert.equal(drawer.getAttribute("aria-label"), null);

  drawerHost.activate();
  assert.equal(drawer.getAttribute("role"), "dialog");
  assert.equal(drawer.getAttribute("aria-modal"), "true");
  assert.equal(drawer.getAttribute("aria-label"), "Navigation");
  assert.equal(bgStatic.hasAttribute("inert"), true);

  drawerHost.deactivate({ restoreFocus: false });
  assert.equal(drawer.getAttribute("role"), null);
  assert.equal(drawer.getAttribute("aria-modal"), null);
  assert.equal(drawer.getAttribute("aria-label"), null);
  assert.equal(bgStatic.hasAttribute("inert"), false);
});

test("setSubtreeActive: toggles inert/aria-hidden and moves or blurs focus before inerting", () => {
  const host = root();
  const fallback = h("button", { type: "button", text: "Compact bot" });
  const innerBtn = h("button", { type: "button", text: "Inside" });
  const panel = h("div", { id: "panel" }, innerBtn);
  host.append(fallback, panel);

  // Deactivating with fallback moves focus out before setting inert
  innerBtn.focus();
  assert.equal(document.activeElement, innerBtn);
  setSubtreeActive(panel, false, fallback);
  assert.equal(document.activeElement, fallback);
  assert.equal(panel.hasAttribute("inert"), true);
  assert.equal(panel.getAttribute("aria-hidden"), "true");
  assert.deepEqual(getFocusable(panel), []);

  // Re-activating removes inert and aria-hidden
  setSubtreeActive(panel, true);
  assert.equal(panel.hasAttribute("inert"), false);
  assert.equal(panel.getAttribute("aria-hidden"), null);
  assert.deepEqual(getFocusable(panel), [innerBtn]);

  // Deactivating without fallback blurs active element out to document.body
  innerBtn.focus();
  setSubtreeActive(panel, false);
  assert.equal(document.activeElement, document.body);
  assert.equal(panel.hasAttribute("inert"), true);
  assert.equal(panel.getAttribute("aria-hidden"), "true");
});

test("Island blocking dialogs (approval + question): shared alertdialog trapFocus, inert header isolation, Escape fold, focus restoration, and Y/N CLICK_GUARD_MS", () => {
  const host = root();
  const headerBtn = h("button", { type: "button", text: "Tab" });
  const headerEl = h("header", { id: "header" }, headerBtn);
  const viewsEl = h("main", { id: "views" });
  host.append(headerEl, viewsEl);

  const decisions = [];
  let folded = 0;
  const views = buildViews(
    {
      setView: () => {},
      cancelDrop: () => {},
      draftDroppedFile: async () => {},
      collapse: () => {},
      foldApproval: () => {
        folded++;
      },
      setFocus: () => {},
      openTerminal: () => {},
      openTarget: () => {},
      openUrl: () => {},
      decide: (d) => decisions.push(d),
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
    { headerEl },
  );

  const approval = views.get("approval");
  const question = views.get("question");
  viewsEl.append(approval.el, question.el);

  const prevPending = State.pendingApproval;
  const origNow = performance.now.bind(performance);
  let fakeNow = 10_000;
  performance.now = () => fakeNow;
  try {
    // 1. Approval isolates header, focuses card container, wraps Tab, respects CLICK_GUARD_MS for Y/N, and restores focus on deactivate
    headerBtn.focus();
    State.pendingApproval = {
      requestId: "req-shared-1",
      sessionId: "s1",
      pillId: "agent_claude",
      tool: "Bash",
      command: "git status",
    };
    approval.sync();
    approval.setActive(true);

    const approvalCard = approval.el.querySelector(".card");
    assert.equal(document.activeElement, approvalCard);
    assert.equal(headerEl.hasAttribute("inert"), true);
    assert.equal(headerEl.getAttribute("aria-hidden"), "true");
    const approvalKbds = approval.el.find(".kbd").map((el) => el.textContent);
    assert.deepEqual(approvalKbds, ["Ctrl+N", "Ctrl+Y"]);

    // Y/N before CLICK_GUARD_MS (500ms) is ignored
    fakeNow = 10_200;
    approval.command("approveAllow");
    approval.command("approveDeny");
    assert.deepEqual(decisions, []);

    // Y/N after CLICK_GUARD_MS triggers allow / deny
    fakeNow = 10_600;
    approval.command("approveAllow");
    approval.command("approveDeny");
    assert.deepEqual(decisions, ["allow", "deny"]);

    // Escape folds approval
    const escApproval = approvalCard.fire("keydown", {
      key: "Escape",
      bubbles: true,
    });
    assert.equal(escApproval.defaultPrevented, true);
    assert.equal(folded, 1);

    // Deactivating approval restores header and focus
    approval.setActive(false);
    assert.equal(headerEl.hasAttribute("inert"), false);
    assert.equal(headerEl.getAttribute("aria-hidden"), null);
    assert.equal(document.activeElement, headerBtn);

    // 2. Question uses the same alertdialog semantics, focuses card, isolates header, wraps Tab, handles Escape, and restores focus
    State.pendingApproval = {
      requestId: "req-q-1",
      sessionId: "s1",
      pillId: "agent_claude",
      tool: "AskUserQuestion",
      command: "",
      questions: [
        {
          question: "Qual ambiente?",
          options: [{ label: "Staging" }, { label: "Produção" }],
          multiSelect: false,
        },
      ],
    };
    question.sync();
    question.setActive(true);

    const qCard = question.el.querySelector(".card");
    assert.equal(qCard.getAttribute("role"), "alertdialog");
    assert.equal(qCard.getAttribute("aria-modal"), "true");
    assert.equal(qCard.getAttribute("aria-labelledby"), "question-title");
    assert.equal(qCard.getAttribute("aria-describedby"), "question-desc");
    assert.equal(qCard.getAttribute("tabindex"), "-1");
    assert.equal(document.activeElement, qCard);
    assert.equal(headerEl.hasAttribute("inert"), true);
    assert.equal(headerEl.getAttribute("aria-hidden"), "true");

    const qFocusables = getFocusable(qCard);
    assert.ok(
      qFocusables.length >= 3,
      "question card has option + link + fold buttons",
    );
    qFocusables[qFocusables.length - 1].focus();
    const tabWrap = qFocusables[qFocusables.length - 1].fire("keydown", {
      key: "Tab",
      shiftKey: false,
      bubbles: true,
    });
    assert.equal(tabWrap.defaultPrevented, true);
    assert.equal(document.activeElement, qFocusables[0]);

    const escQuestion = qFocusables[0].fire("keydown", {
      key: "Escape",
      bubbles: true,
    });
    assert.equal(escQuestion.defaultPrevented, true);
    assert.equal(folded, 2);

    question.setActive(false);
    assert.equal(headerEl.hasAttribute("inert"), false);
    assert.equal(headerEl.getAttribute("aria-hidden"), null);
    assert.equal(document.activeElement, headerBtn);
  } finally {
    performance.now = origNow;
    State.pendingApproval = prevPending;
  }
});

test("Island: island.ts uses setSubtreeActive for #content, #compact-plan, and views, and announces 'Aviso do Lumen' for fala", () => {
  const islandSrc = readFileSync(
    new URL("../src/island/island.ts", import.meta.url),
    "utf8",
  );
  assert.match(islandSrc, /fala:\s*N_\("Lumen notice"\)/);
  assert.match(islandSrc, /setSubtreeActive\(\s*this\.contentEl,/);
  assert.match(islandSrc, /setSubtreeActive\(this\.compactPlan,\s*showPlan\)/);
  assert.match(islandSrc, /setSubtreeActive\(v\.el,\s*on\)/);
});

test("Island whatsNew view: setActive isolates siblings through createModalHost and Escape finishes the card", () => {
  const host = root();
  const headerEl = h(
    "header",
    {},
    h("button", { type: "button", text: "Tab" }),
  );
  const botBtn = h("button", { type: "button", text: "Bot" });
  const otherView = h(
    "div",
    { class: "view" },
    h("button", { type: "button", text: "Other" }),
  );
  host.append(headerEl, botBtn, otherView);

  const wn = buildWhatsNew({
    getInertTargets: () => [headerEl, botBtn, otherView],
  });
  host.append(wn.el);
  const origDone = WhatsNew.done;
  let doneCount = 0;
  WhatsNew.done = () => {
    doneCount++;
  };
  try {
    wn.sync();
    wn.setActive?.(true);
    assert.equal(headerEl.hasAttribute("inert"), true);
    assert.equal(botBtn.hasAttribute("inert"), true);
    assert.equal(otherView.hasAttribute("inert"), true);

    const wnCard = wn.el.querySelector(".card");
    const wnEsc = wnCard.fire("keydown", { key: "Escape", bubbles: true });
    assert.equal(wnEsc.defaultPrevented, true);
    assert.equal(doneCount, 1);

    wn.setActive?.(false);
    assert.equal(headerEl.hasAttribute("inert"), false);
    assert.equal(botBtn.hasAttribute("inert"), false);
    assert.equal(otherView.hasAttribute("inert"), false);
  } finally {
    WhatsNew.done = origDone;
  }
});

test("isBlockedByOpenOverlay detects inert/hidden ancestors and visible dialog[open], aria-modal, and role=menu", () => {
  const prevChildren = [...document.body.childNodes];
  document.body.replaceChildren();
  try {
    const clip = h("div", { id: "clip" });
    const viewEl = h("div", { class: "view" });
    clip.append(viewEl);
    document.body.append(clip);

    assert.equal(isBlockedByOpenOverlay(viewEl), false);

    // Inert or hidden ancestor blocks the view.
    clip.setAttribute("inert", "");
    assert.equal(isBlockedByOpenOverlay(viewEl), true);
    clip.removeAttribute("inert");
    assert.equal(isBlockedByOpenOverlay(viewEl), false);

    // Inactive modal view inside an inert/hidden container does NOT block.
    const inactiveView = h(
      "div",
      { class: "view" },
      h("div", { role: "alertdialog", "aria-modal": "true" }),
    );
    setSubtreeActive(inactiveView, false);
    document.body.append(inactiveView);
    assert.equal(isBlockedByOpenOverlay(viewEl), false);

    // Closed <dialog> does NOT block; open <dialog> DOES block.
    const dlg = h("dialog", {});
    document.body.append(dlg);
    assert.equal(isBlockedByOpenOverlay(viewEl), false);
    dlg.showModal();
    assert.equal(isBlockedByOpenOverlay(viewEl), true);
    dlg.close();
    assert.equal(isBlockedByOpenOverlay(viewEl), false);

    // Hidden menu does NOT block; visible [role="menu"] DOES block.
    const menu = h("div", { role: "menu", hidden: true });
    menu.hidden = true;
    document.body.append(menu);
    assert.equal(isBlockedByOpenOverlay(viewEl), false);
    menu.hidden = false;
    menu.removeAttribute("hidden");
    assert.equal(isBlockedByOpenOverlay(viewEl), true);
    menu.hidden = true;
    menu.setAttribute("hidden", "");
    assert.equal(isBlockedByOpenOverlay(viewEl), false);

    // Visible [aria-modal="true"] DOES block.
    const modal = h("div", { role: "dialog", "aria-modal": "true" });
    document.body.append(modal);
    assert.equal(isBlockedByOpenOverlay(viewEl), true);
    modal.remove();
    assert.equal(isBlockedByOpenOverlay(viewEl), false);
  } finally {
    document.body.replaceChildren(...prevChildren);
  }
});

test("Island overview diff Escape runs in bubble phase, yields to open header menu and CompanionActionPopover, and closes on second Escape", async () => {
  const prevChildren = [...document.body.childNodes];
  const prevCreateFrag = document.createDocumentFragment;
  const prevMode = State.mode;
  const prevView = State.view;
  const prevTasks = State.tasks;
  const prevFocus = State.focusId;
  const prevEntriesLen = winKeyEntries.length;
  const prevDocEntriesLen = docKeyHandlers.length;
  const taskId = "integration_claude";
  document.body.replaceChildren();
  document.createDocumentFragment = () => document.createElement("div");

  try {
    // Simulate Island.wireKeyboard() registered on window (bubble) BEFORE
    // overview is lazily constructed via views.get("overview").
    let islandCollapsed = 0;
    let activePopover = null;
    window.addEventListener("keydown", (e) => {
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        State.mode === "expanded"
      ) {
        if (activePopover?.open) {
          activePopover.close(true);
        } else {
          islandCollapsed += 1;
        }
      }
    });

    const actions = {
      setView: () => {},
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
    };

    const panel = h("div", { id: "panel" });
    const header = buildHeader(actions, panel);
    const views = buildViews(actions, () => {}, { headerEl: header.el });
    const overview = views.get("overview");
    const clipEl = h("div", { id: "clip" }, header.el, overview.el);

    const popover = new CompanionActionPopover({
      actions: [
        { id: "painel", label: "Painel", icon: "expand", onSelect() {} },
      ],
      getInertTargets: () => [clipEl],
    });
    activePopover = popover;
    panel.append(clipEl, popover.el);
    document.body.append(panel);

    // Overview diff Escape listener must be registered on document in bubble phase.
    const addedDocEntries = docKeyHandlers.slice(prevDocEntriesLen);
    assert.ok(addedDocEntries.length >= 1);
    for (const entry of addedDocEntries) {
      assert.equal(entry.capture, false);
    }

    // Create a workspace session task with a diff step so overview renders the ticker.
    const diff = fromEdit("const a = 1;\n", "const a = 2;\n", "src/demo.ts");
    const diffId = State.appendSessionDiff(taskId, diff);
    State.tasks = [
      {
        id: taskId,
        name: "Claude Code",
        color: "#ffffff",
        source: "claudeCode",
        isIntegration: false,
        state: "running",
        steps: [makeDiffStep("demo.ts", diff.added, diff.removed, diffId)],
        stepIndex: 0,
      },
    ];
    State.focusId = taskId;
    State.mode = "expanded";
    State.view = "overview";

    const openDiffFromTicker = async () => {
      overview.sync();
      const rows = overview.el.find(".ticker-row");
      const diffRow = rows.find((r) => !r.disabled);
      assert.ok(diffRow, "expected interactive diff row in overview ticker");
      diffRow.fire("click");
      overview.sync();
      await flush();
      overview.sync();
      assert.ok(
        overview.el.querySelector(".diff-card"),
        "expected overview diff card to be rendered",
      );
    };

    const dispatchEscape = (target) => {
      let defaultPrevented = false;
      let stopped = false;
      let immediateStopped = false;
      const ev = {
        key: "Escape",
        target,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        stopImmediatePropagation() {
          stopped = true;
          immediateStopped = true;
        },
      };
      // 1. Document capture listeners (e.g. wirePopupMenu)
      for (const entry of [...docKeyHandlers]) {
        if (entry.capture && !stopped) entry.fn(ev);
      }
      // 2. Element bubble listeners (e.g. trapFocus on popover)
      if (!stopped && target && typeof target.listeners?.get === "function") {
        let cur = target;
        while (cur && !stopped) {
          for (const fn of cur.listeners?.get("keydown") ?? []) {
            fn(ev);
            if (immediateStopped) break;
          }
          cur = cur.parentNode;
        }
      }
      // 3. Document bubble listeners (overview diff)
      if (!stopped) {
        for (const entry of [...docKeyHandlers]) {
          if (!entry.capture) {
            entry.fn(ev);
            if (immediateStopped) break;
          }
        }
      }
      // 4. Window bubble listeners (Island.wireKeyboard)
      if (!stopped) {
        for (const entry of [...winKeyEntries]) {
          if (!entry.capture) {
            entry.fn(ev);
            if (immediateStopped) break;
          }
        }
      }
      return ev;
    };

    // 1. Header menu open over overview diff: first Escape closes menu, keeps diff open;
    //    second Escape closes diff and prevents Island collapse.
    await openDiffFromTicker();
    const maisBtn = header.el.querySelector("#header-mais-btn");
    const maisMenu = panel.querySelector("#header-mais-menu");
    maisBtn.fire("click");
    assert.equal(maisMenu.hidden, false);

    const firstItem = maisMenu.find("BUTTON")[0];
    const escMenu = dispatchEscape(firstItem);
    assert.equal(escMenu.defaultPrevented, true);
    assert.equal(maisMenu.hidden, true);
    assert.equal(islandCollapsed, 0);
    overview.sync();
    assert.ok(
      overview.el.querySelector(".diff-card"),
      "diff should stay open after Escape closes header menu",
    );

    const escDiff1 = dispatchEscape(overview.el);
    assert.equal(escDiff1.defaultPrevented, true);
    assert.equal(islandCollapsed, 0);
    overview.sync();
    assert.equal(
      overview.el.querySelector(".diff-card"),
      null,
      "second Escape should close the overview diff",
    );

    // 2. CompanionActionPopover open over overview diff: first Escape closes popover,
    //    keeps diff open; second Escape closes diff and prevents Island collapse.
    await openDiffFromTicker();
    popover.show(maisBtn);
    assert.equal(popover.open, true);
    assert.equal(clipEl.hasAttribute("inert"), true);

    // Focus on document.body while popover is open: overview diff yields to wireKeyboard.
    const escBody = dispatchEscape(document.body);
    assert.equal(escBody.defaultPrevented, false);
    assert.equal(popover.open, false);
    assert.equal(clipEl.hasAttribute("inert"), false);
    assert.equal(islandCollapsed, 0);
    overview.sync();
    assert.ok(overview.el.querySelector(".diff-card"));

    // Escape inside popover closes popover only.
    popover.show(maisBtn);
    assert.equal(popover.open, true);
    const popBtn = popover.el.find("BUTTON")[0];
    const escPop = dispatchEscape(popBtn);
    assert.equal(escPop.defaultPrevented, true);
    assert.equal(popover.open, false);
    assert.equal(clipEl.hasAttribute("inert"), false);
    assert.equal(islandCollapsed, 0);
    overview.sync();
    assert.ok(
      overview.el.querySelector(".diff-card"),
      "diff should stay open after Escape closes CompanionActionPopover",
    );

    // Second Escape closes the diff BEFORE window wireKeyboard can collapse the Island.
    const escDiff2 = dispatchEscape(overview.el);
    assert.equal(escDiff2.defaultPrevented, true);
    assert.equal(islandCollapsed, 0);
    overview.sync();
    assert.equal(overview.el.querySelector(".diff-card"), null);
  } finally {
    State.clearSessionDiffs(taskId);
    State.mode = prevMode;
    State.view = prevView;
    State.tasks = prevTasks;
    State.focusId = prevFocus;
    document.createDocumentFragment = prevCreateFrag;
    document.body.replaceChildren(...prevChildren);
    docKeyHandlers.length = prevDocEntriesLen;
    winKeyEntries.length = prevEntriesLen;
    winKeyHandlers.length = prevEntriesLen;
  }
});
