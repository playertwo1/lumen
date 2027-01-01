// Language changes must update the existing sidebar as well as its page.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { settle } from "./helpers.mjs";
import { registerHooks } from "node:module";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

// The shell imports its stylesheet; layout is checked in the browser.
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

const dom = installFakeDom();
// Keep canvas animation asleep: these tests exercise the shell's DOM only.
document.visibilityState = "hidden";
document.addEventListener = () => {};
document.documentElement = { dataset: {} };
const windowListeners = new Map();
window.addEventListener = (type, fn) => {
  windowListeners.set(type, [...(windowListeners.get(type) ?? []), fn]);
};
window.removeEventListener = (type, fn) => {
  const list = windowListeners.get(type);
  if (!list) return;
  windowListeners.set(
    type,
    list.filter((f) => f !== fn),
  );
};
function fireWindow(type, init = {}) {
  const event = {
    type,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {},
    ...init,
  };
  for (const fn of [...(windowListeners.get(type) ?? [])]) fn(event);
  return event;
}

const { h } = await import("../src/views/dom.ts");
const { PRODUCT_NAME, onLanguageChange, setLanguage, t } = await import(
  "../src/i18n/i18n.ts"
);
const {
  ASSISTANT_PAGES,
  FLOW_PAGES,
  MAIL_PAGES,
  NOTCH_PAGES,
  PILOT_PAGES,
  PRIMARY_NAV,
  PRIMARY_NAV_SECTIONS,
  SIDEBAR_GROUPS,
  resolvePhoneSyncIndicator,
  startHub,
} = await import("../src/hub/shell.ts");
const everyPage = [
  ...FLOW_PAGES,
  ...NOTCH_PAGES,
  ...MAIL_PAGES,
  ...ASSISTANT_PAGES,
];
// Pilot pages stay hidden when the pilot flag is off.
const navItems = PRIMARY_NAV.filter((item) => !item.pilotOnly);
const general = navItems.findIndex((item) => item.id === "ajustes");
const dictation = navItems.findIndex((item) => item.id === "ditado");
const email = navItems.findIndex((item) => item.id === "email");
const findNavByPage = (buttons, pageId) =>
  buttons.find((b) => b.getAttribute("data-page") === pageId) ?? null;

beforeEach(() => {
  setLanguage("en");
  calls.length = 0;
});

async function openHub() {
  const root = dom.root();
  const hub = await startHub(root, {
    version: "test",
    flowPages: Object.fromEntries(
      FLOW_PAGES.map((page) => [
        page.id,
        (container) => {
          container.append(h("h1", { text: page.title() }));
        },
      ]),
    ),
    renderNotch: async () => {},
  });
  // The settings entry point wires language changes to this public method.
  const off = onLanguageChange(() => hub.redraw());
  return { root, hub, off, buttons: root.find(".hub-item") };
}

test("language redraw relabels sidebar nodes and preserves selection and navigation", async () => {
  const { root, hub, off, buttons } = await openHub();
  try {
    const logo = root.find(".hub-brand")[0].find("CANVAS")[0];
    const labels = buttons.map((button) => button.find("SPAN")[0]);
    buttons[general].fire("click");
    await settle();
    assert.equal(hub.current(), "general");
    assert.equal(root.find("H1")[0].textContent, "General");
    calls.length = 0;

    for (const language of ["fr", "ar", "en"]) {
      setLanguage(language);
      await settle();
      assert.deepEqual(
        root.find(".hub-item"),
        buttons,
        "keep the existing buttons",
      );
      assert.deepEqual(
        buttons.map((button) => button.find("SPAN")[0]),
        labels,
      );
      assert.deepEqual(
        buttons.map((button) => button.textContent),
        navItems.map((item) => item.label()),
      );
      assert.equal(
        root.find(".hub-status")[0].textContent,
        t("Dictation is off"),
      );
      assert.equal(root.find(".hub-brand")[0].find("CANVAS")[0], logo);
      assert.equal(hub.current(), "general");
      assert.deepEqual(
        buttons.filter((button) => button.classList.contains("on")),
        [buttons[general]],
      );
      assert.equal(root.find("H1")[0].textContent, t("General"));
      assert.equal(
        document.documentElement.dataset.dir,
        language === "ar" ? "rtl" : "ltr",
      );
    }
    assert.deepEqual(
      calls,
      [],
      "redrawing must not save settings or request data",
    );
    buttons[dictation].fire("click");
    await settle();
    assert.equal(
      hub.current(),
      "dictation",
      "existing click listeners still work",
    );
  } finally {
    off();
  }
});

test("language redraw retains the latest dictation state and key in the status line", async () => {
  const { root, off } = await openHub();
  await settle(); // a releitura da partida não conta
  try {
    const status = root.find(".hub-status")[0];
    emit("flow-prefs", { enabled: true, key: "right_ctrl" });
    emit("speech-models", { whisper: { state: "ready" }, whisperMb: 1066 });
    const english = status.textContent;
    assert.match(english, /^Ready · hold /);
    calls.length = 0;
    setLanguage("fr");
    await settle();
    assert.notEqual(status.textContent, english);
    assert.equal(status.textContent, "Prête · maintiens Ctrl de droite");
    setLanguage("en");
    await settle();
    assert.equal(status.textContent, english);
    assert.deepEqual(sent("flow_set_prefs"), []);
    assert.deepEqual(calls, []);
  } finally {
    off();
  }
});

test("the sidebar uses the selected language on its first render", async () => {
  setLanguage("es");
  const { root, off, buttons } = await openHub();
  try {
    assert.deepEqual(
      buttons.map((button) => button.textContent),
      navItems.map((item) => item.label()),
    );
    assert.equal(
      root.find(".hub-status")[0].textContent,
      t("Dictation is off"),
    );
  } finally {
    off();
  }
});

test("every page has exactly one place in search groups, and every primary nav button opens its page", async () => {
  const placed = SIDEBAR_GROUPS.flatMap((group) => group.pages);
  assert.deepEqual(
    [...placed].sort(),
    [...everyPage, ...PILOT_PAGES].map((page) => page.id).sort(),
  );
  const { root, hub, off, buttons } = await openHub();
  try {
    assert.deepEqual(
      buttons.map((b) => b.getAttribute("data-nav-id")),
      navItems.map((item) => item.id),
    );
    for (const [i, item] of navItems.entries()) {
      buttons[i].fire("click");
      await settle();
      assert.equal(hub.current(), item.page);
    }
    // Multi-page sections expose secondary tabs so subpages stay one click away.
    buttons[dictation].fire("click");
    await settle();
    const subtabs = root.find(".hub-subnav-tab");
    assert.ok(subtabs.length >= 5, "dictation subnav exposes subpages");
    const dictTab = subtabs.find(
      (b) => b.getAttribute("data-subpage") === "dictionary",
    );
    assert.ok(dictTab);
    dictTab.fire("click");
    await settle();
    assert.equal(hub.current(), "dictionary");
  } finally {
    off();
  }
});

test("primary nav sections render separators and arrow keys walk all visible items", async () => {
  const { root, hub, off, buttons } = await openHub();
  try {
    const separators = root.find(".hub-nav-gap");
    const visibleSections = PRIMARY_NAV_SECTIONS.filter((sec) =>
      sec.some((item) => !item.pilotOnly),
    );
    assert.equal(separators.length, visibleSections.length - 1);

    let focused = buttons[0];
    for (const el of buttons) {
      el.focus = () => {
        focused = el;
      };
    }
    const prevActiveDesc = Object.getOwnPropertyDescriptor(
      document,
      "activeElement",
    );
    Object.defineProperty(document, "activeElement", {
      configurable: true,
      get: () => focused,
      set: (v) => {
        focused = v;
      },
    });
    const press = (key) =>
      root
        .querySelector("#hub-side")
        .listeners.get("keydown")
        .forEach((listener) => {
          listener({ key, preventDefault() {} });
        });
    try {
      press("ArrowDown");
      assert.equal(focused, buttons[1]);
      press("End");
      assert.equal(focused, buttons.at(-1));
      press("Home");
      assert.equal(focused, buttons[0]);
      press("ArrowUp");
      assert.equal(focused, buttons[0]);
    } finally {
      if (prevActiveDesc) {
        Object.defineProperty(document, "activeElement", prevActiveDesc);
      } else {
        delete document.activeElement;
      }
    }

    buttons[email].fire("click");
    await settle();
    assert.equal(hub.current(), "mailOverview");
  } finally {
    off();
  }
});

test("every hub hero theme renders six distinct characters chosen from the Lumen cast", async () => {
  const { THEMES, randomCastAgents } = await import("../src/hub/hero.ts");
  for (const [page, theme] of Object.entries(THEMES)) {
    assert.equal(theme.cast.length, 6, `${page} should show 6 hero characters`);
  }
  const picks = randomCastAgents(6);
  assert.equal(picks.length, 6);
  assert.equal(new Set(picks).size, 6);
});

test("cartões de ação: com a flag desligada (padrão) o menu não ganha item nem grupo", async () => {
  const { off, buttons } = await openHub();
  try {
    assert.deepEqual(
      sent("action_cards_enabled").length,
      1,
      "uma leitura da flag, nada além disso",
    );
    assert.equal(buttons.length, navItems.length);
    assert.ok(
      !buttons.some((button) => button.textContent === "Cartões de ação"),
    );
    assert.equal(sent("action_cards_ci").length, 0, "nada dispara ao iniciar");
    assert.equal(sent("action_cards_demo_propose").length, 0);
  } finally {
    off();
  }
});

test("cartões de ação: com a flag ligada aparece o item Cartões de ação, sem disparar nada ao iniciar", async () => {
  const invoke = internals.invoke;
  internals.invoke = async (cmd, args) =>
    cmd === "action_cards_enabled" ? true : invoke(cmd, args);
  try {
    const { off, buttons } = await openHub();
    try {
      assert.equal(buttons.length, navItems.length + 1);
      assert.ok(
        buttons.some((button) => button.textContent === "Cartões de ação"),
      );
      assert.equal(
        sent("action_cards_ci").length,
        0,
        "só abrir a página lê a fixture",
      );
    } finally {
      off();
    }
  } finally {
    internals.invoke = invoke;
  }
});

test("the Hub opens on the conversation board", async () => {
  const invoke = internals.invoke;
  const status = (platform) => ({
    prefs: {
      enabled: false,
      key: "right_ctrl",
      keyCombo: [],
      edge: "bottom",
      pillOffset: 0.5,
      hidePill: false,
      mic: "",
      keepDays: 30,
      cleanup: false,
      cleanupEngine: "claude",
      defaultStyle: "natural",
      summaryEngine: "claude",
      openAtLaunch: true,
      voice: false,
      voiceOutput: "system",
      voiceGender: "female",
      voiceViaChat: false,
      muteOthers: true,
      oneTapHandsFree: false,
      speechModel: "whisper",
      commandButtons: null,
      livePreview: false,
    },
    models: {
      whisper: { state: "missing" },
      whisperMb: 1066,
    },
    keys: "ok",
    hasClaudeKey: false,
    mics: [],
    platform,
    autostarted: false,
  });
  try {
    internals.invoke = async (cmd, args) =>
      cmd === "flow_status" ? status("windows") : invoke(cmd, args);
    const windows = await openHub();
    try {
      assert.equal(windows.hub.current(), "kanban");
      assert.deepEqual(
        windows.buttons
          .filter((button) => button.classList.contains("on"))
          .map((button) => button.textContent),
        ["Hoje"],
      );
    } finally {
      windows.off();
    }
  } finally {
    internals.invoke = invoke;
  }
});

test("document.title updates on Hub initial load, sidebar navigation, and language changes", async () => {
  const { off, buttons } = await openHub();
  try {
    assert.equal(
      document.title,
      `${t("Conversation board")} - ${PRODUCT_NAME}`,
    );

    buttons[general].fire("click");
    await settle();
    assert.equal(document.title, `${t("General")} - ${PRODUCT_NAME}`);

    for (const lang of ["fr", "ar", "en"]) {
      setLanguage(lang);
      await settle();
      assert.equal(document.title, `${t("General")} - ${PRODUCT_NAME}`);
      assert.equal(document.documentElement.lang, lang);
    }

    buttons[dictation].fire("click");
    await settle();
    assert.equal(document.title, `${t("Dictation")} - ${PRODUCT_NAME}`);
  } finally {
    off();
  }
});

test("sidebar exposes a single command palette trigger and palette searches Pages and Settings with arrow-key navigation and live language switching", async () => {
  const { root, hub, off } = await openHub();
  try {
    // Duplicate inline sidebar search input and result list are replaced by the unified palette trigger.
    assert.equal(root.find(".hub-search-input").length, 0);
    assert.equal(root.find(".hub-search-results").length, 0);
    const trigger = root.find(".hub-palette-trigger")[0];
    assert.ok(trigger, "sidebar must expose unified command palette trigger");

    trigger.fire("click");
    await settle();

    const dialog = document.body.find(".hub-palette-scrim")[0];
    assert.ok(dialog, "clicking sidebar trigger opens command palette");
    const input = dialog.find(".hub-palette-input")[0];
    const type = (value) => {
      input.value = value;
      input.fire("input");
    };

    type("claude");
    const groupTitles = dialog
      .find(".hub-palette-group-title")
      .map((el) => el.textContent);
    assert.ok(groupTitles.includes("Pages"));
    assert.ok(groupTitles.includes("Settings"));

    const rows = dialog.find(".hub-palette-row");
    const titles = rows.map(
      (r) => r.find(".hub-palette-row-title")[0].textContent,
    );
    const subtitles = rows.map(
      (r) => r.find(".hub-palette-row-subtitle")[0].textContent,
    );

    assert.ok(titles.includes("Agents"));
    assert.ok(titles.includes("Chat"));
    assert.ok(titles.includes("Claude Code"));
    assert.ok(titles.includes("Main tool"));
    assert.ok(titles.includes("Anthropic API"));
    assert.ok(subtitles.includes("Agents and connections"));
    assert.ok(subtitles.includes("Active pills › Claude Desktop"));
    assert.ok(subtitles.includes("Chat › Claude"));
    assert.ok(
      !titles.some(
        (txt) =>
          txt.includes("hooks.") ||
          txt.includes("chat.") ||
          txt.includes("claude-desktop."),
      ),
    );

    // Top row is highlighted by default; ArrowDown moves highlight to next row, Enter activates it.
    const chatRowIdx = titles.indexOf("Chat");
    assert.ok(chatRowIdx >= 0);
    assert.equal(rows[0].getAttribute("aria-selected"), "true");
    for (let i = 0; i < chatRowIdx; i++) {
      input.fire("keydown", { key: "ArrowDown" });
    }
    assert.equal(rows[chatRowIdx].getAttribute("aria-selected"), "true");
    input.fire("keydown", { key: "Enter" });
    await settle();
    assert.equal(hub.current(), "chat");

    // Live language switch updates sidebar trigger and palette headings/labels in place.
    setLanguage("pt-BR");
    await settle();
    assert.equal(
      trigger.find(".hub-palette-trigger-label")[0].textContent,
      "Buscar ou abrir…",
    );
    trigger.fire("click");
    await settle();
    const ptDialog = document.body.find(".hub-palette-scrim")[0];
    const ptInput = ptDialog.find(".hub-palette-input")[0];
    ptInput.value = "claude";
    ptInput.fire("input");
    const ptGroupTitles = ptDialog
      .find(".hub-palette-group-title")
      .map((el) => el.textContent);
    assert.ok(ptGroupTitles.includes("Páginas"));
    assert.ok(ptGroupTitles.includes("Ajustes"));
    const ptTitles = ptDialog
      .find(".hub-palette-row-title")
      .map((el) => el.textContent);
    assert.ok(ptTitles.includes("API da Anthropic"));

    // Pilot disabled omits actionCards.
    ptInput.value = "cartoes de acao";
    ptInput.fire("input");
    assert.equal(
      ptDialog
        .find(".hub-palette-row-title")
        .some((el) => el.textContent === "Cartões de ação"),
      false,
    );
    ptInput.fire("keydown", { key: "Escape" });
  } finally {
    off();
  }
});

test("shell error boundary catches page renderer failures, supports Try again, and keeps sidebar responsive", async () => {
  let failKanban = true;
  const root = dom.root();
  const hub = await startHub(root, {
    version: "test",
    flowPages: {
      kanban: async (container) => {
        if (failKanban) throw new Error("TypeError: internal_tauri_cmd boom");
        container.append(h("h1", { text: "Kanban recovered" }));
      },
      styles: (container) => {
        container.append(h("h1", { text: "Styles ok" }));
      },
    },
    renderNotch: async (page, container) => {
      if (page === "general") throw new Error("notch_secret_cmd failure");
      container.append(h("p", { text: `notch:${page}` }));
    },
  });
  const buttons = root.find(".hub-item");
  const dictationBtn = findNavByPage(buttons, "dictation");
  const generalBtn = buttons[general];

  // Initial kanban page threw: fallback error card is shown without raw stack/error leak.
  const alertBox = root.find(".hub-state-error")[0];
  assert.ok(alertBox, "error card renders when initial page renderer throws");
  assert.equal(alertBox.getAttribute("role"), "alert");
  assert.match(alertBox.textContent, /Could not open this page/);
  assert.ok(
    !alertBox.textContent.includes("internal_tauri_cmd"),
    "never exposes raw error message",
  );

  // Retry succeeds once the failure clears.
  failKanban = false;
  const retryBtn = alertBox
    .find("button")
    .find((b) => b.textContent === "Try again");
  assert.ok(retryBtn);
  retryBtn.fire("click");
  await settle();
  assert.equal(root.find(".hub-state-error").length, 0);
  assert.equal(root.find("H1")[0].textContent, "Kanban recovered");

  // renderNotch throwing also renders the error boundary and sidebar navigation still works.
  generalBtn.fire("click");
  await settle();
  assert.equal(hub.current(), "general");
  const notchAlert = root.find(".hub-state-error")[0];
  assert.ok(notchAlert);
  assert.ok(!notchAlert.textContent.includes("notch_secret_cmd"));

  dictationBtn.fire("click");
  await settle();
  assert.equal(hub.current(), "dictation");
  const stylesTab = root
    .find(".hub-subnav-tab")
    .find((b) => b.getAttribute("data-subpage") === "styles");
  assert.ok(stylesTab);
  stylesTab.fire("click");
  await settle();
  assert.equal(hub.current(), "styles");
  assert.equal(root.find(".hub-state-error").length, 0);
  assert.equal(root.find("H1")[0].textContent, "Styles ok");
});

test("a page that reads its data slowly replaces the one left behind with a loading card", async () => {
  let finishSlow;
  const root = dom.root();
  await startHub(root, {
    version: "test",
    flowPages: {
      kanban: (container) => {
        container.append(h("h1", { text: "Kanban ok" }));
      },
      styles: (container) =>
        new Promise((resolve) => {
          finishSlow = () => {
            container.append(h("h1", { text: "Styles ok" }));
            resolve();
          };
        }),
    },
    renderNotch: async () => {},
  });
  const buttons = root.find(".hub-item");
  assert.equal(root.find("H1")[0].textContent, "Kanban ok");

  findNavByPage(buttons, "dictation").fire("click");
  await settle();
  const stylesTab = root
    .find(".hub-subnav-tab")
    .find((b) => b.getAttribute("data-subpage") === "styles");
  stylesTab.fire("click");
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(root.find(".hub-state-loading").length, 1);
  assert.ok(
    !root.find("H1").some((el) => el.textContent === "Kanban ok"),
    "the page left behind is no longer on screen",
  );

  finishSlow();
  await settle();
  assert.equal(root.find(".hub-state-loading").length, 0);
  assert.equal(root.find("H1")[0].textContent, "Styles ok");
});

test("shell error boundary ignores stale renderer errors after rapid sidebar navigation", async () => {
  let rejectSlow;
  const root = dom.root();
  await startHub(root, {
    version: "test",
    flowPages: {
      dictation: (container) => {
        container.append(h("h1", { text: "Dictation ok" }));
      },
      styles: () =>
        new Promise((_, reject) => {
          rejectSlow = reject;
        }),
      dictionary: (container) => {
        container.append(h("h1", { text: "Dictionary ok" }));
      },
    },
    renderNotch: async () => {},
  });
  const buttons = root.find(".hub-item");
  findNavByPage(buttons, "dictation").fire("click");
  await settle();
  const stylesTab = root
    .find(".hub-subnav-tab")
    .find((b) => b.getAttribute("data-subpage") === "styles");
  const dictionaryTab = root
    .find(".hub-subnav-tab")
    .find((b) => b.getAttribute("data-subpage") === "dictionary");

  stylesTab.fire("click");
  dictionaryTab.fire("click");
  await settle();
  assert.equal(root.find("H1")[0].textContent, "Dictionary ok");

  rejectSlow(new Error("stale failure"));
  await settle();
  assert.equal(
    root.find(".hub-state-error").length,
    0,
    "stale error must not overwrite newer page",
  );
  assert.equal(root.find("H1")[0].textContent, "Dictionary ok");
});

test("off-canvas navigation drawer opens, traps focus, sets panel inert, and dismisses via Escape, scrim, close button, and page selection", async () => {
  const { root, off, buttons } = await openHub();
  try {
    const side = root.querySelector("#hub-side");
    const drawerDialog = root.querySelector(".hub-drawer-dialog");
    const skipLink = root.querySelector(".hub-skip-link");
    const panel = root.find(".hub-panel")[0];
    const toggle = root.find(".hub-nav-toggle")[0];
    const close = root.find(".hub-nav-close")[0];
    const scrim = root.find(".hub-drawer-scrim")[0];
    const topbarTitle = root.find(".hub-topbar-title")[0];
    const paletteTrigger = root.find(".hub-palette-trigger")[0];

    assert.ok(side, "sidebar has id=hub-side");
    assert.ok(drawerDialog, "sidebar is wrapped in .hub-drawer-dialog");
    assert.equal(drawerDialog.contains(side), true);
    assert.equal(drawerDialog.getAttribute("role"), null);
    assert.equal(drawerDialog.getAttribute("aria-modal"), null);
    assert.equal(side.getAttribute("aria-modal"), null);
    assert.ok(paletteTrigger, "sidebar has unified command palette trigger");
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(toggle.getAttribute("aria-controls"), "hub-side");
    assert.equal(toggle.getAttribute("aria-label"), t("Open navigation"));
    assert.equal(close.getAttribute("aria-label"), t("Close navigation"));
    assert.equal(topbarTitle.textContent, t("Conversation board"));
    assert.equal(skipLink.hasAttribute("inert"), false);
    assert.equal(panel.hasAttribute("inert"), false);
    assert.equal(drawerDialog.hasAttribute("inert"), false);
    assert.equal(drawerDialog.getAttribute("aria-hidden"), null);

    // Open drawer
    toggle.fire("click");
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    assert.equal(side.classList.contains("drawer-open"), true);
    assert.equal(
      side.getAttribute("aria-modal"),
      null,
      "<nav id='hub-side'> must never receive aria-modal",
    );
    assert.equal(drawerDialog.getAttribute("role"), "dialog");
    assert.equal(drawerDialog.getAttribute("aria-modal"), "true");
    assert.ok((drawerDialog.getAttribute("aria-label") || "").length > 0);
    assert.equal(scrim.classList.contains("drawer-open"), true);
    assert.equal(skipLink.hasAttribute("inert"), true);
    assert.equal(skipLink.getAttribute("aria-hidden"), "true");
    assert.equal(panel.hasAttribute("inert"), true);
    assert.equal(panel.getAttribute("aria-hidden"), "true");
    assert.equal(
      document.activeElement,
      close,
      "initial focus moves to drawer close button",
    );

    // Escape closes drawer, removes dialog semantics & inert, and restores focus to toggle
    side.fire("keydown", { key: "Escape" });
    assert.equal(side.classList.contains("drawer-open"), false);
    assert.equal(drawerDialog.getAttribute("role"), null);
    assert.equal(drawerDialog.getAttribute("aria-modal"), null);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(skipLink.hasAttribute("inert"), false);
    assert.equal(skipLink.getAttribute("aria-hidden"), null);
    assert.equal(panel.hasAttribute("inert"), false);
    assert.equal(panel.getAttribute("aria-hidden"), null);
    assert.equal(document.activeElement, toggle);

    // Close via scrim click
    toggle.fire("click");
    assert.equal(side.classList.contains("drawer-open"), true);
    scrim.fire("click");
    assert.equal(side.classList.contains("drawer-open"), false);
    assert.equal(skipLink.hasAttribute("inert"), false);
    assert.equal(panel.hasAttribute("inert"), false);
    assert.equal(document.activeElement, toggle);

    // Close via close button click
    toggle.fire("click");
    assert.equal(side.classList.contains("drawer-open"), true);
    close.fire("click");
    assert.equal(side.classList.contains("drawer-open"), false);
    assert.equal(document.activeElement, toggle);

    // Close via page selection, update topbar title, and move focus to main#hub-main
    toggle.fire("click");
    assert.equal(side.classList.contains("drawer-open"), true);
    buttons[general].fire("click");
    await settle();
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(side.classList.contains("drawer-open"), false);
    assert.equal(drawerDialog.getAttribute("role"), null);
    assert.equal(drawerDialog.getAttribute("aria-modal"), null);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(skipLink.hasAttribute("inert"), false);
    assert.equal(panel.hasAttribute("inert"), false);
    assert.equal(panel.id, "hub-main");
    assert.equal(
      document.activeElement,
      panel,
      "selecting a page from the narrow drawer moves focus to main#hub-main",
    );
    assert.equal(topbarTitle.textContent, t("General"));
    const politeRegion = document.body.querySelector(
      '[data-live-region="polite"]',
    );
    assert.ok(politeRegion, "polite live region announces destination page");
    assert.equal(politeRegion.textContent, t("General"));

    // Language change updates drawer toggle and close button labels
    setLanguage("pt-BR");
    await settle();
    assert.equal(toggle.getAttribute("aria-label"), "Abrir navegação");
    assert.equal(close.getAttribute("aria-label"), "Fechar navegação");
    assert.equal(topbarTitle.textContent, t("General"));
  } finally {
    off();
  }
});

test("command palette opens via Ctrl+P, Ctrl+K, hub-open-palette event, and sidebar Ctrl+K trigger, traps focus, and restores focus on Escape", async () => {
  setLanguage("pt-BR");
  const { root, off, buttons } = await openHub();
  try {
    // Sidebar shows visible Ctrl+K hint badge on the unified trigger button with accessible shortcut and live description.
    const trigger = root.find(".hub-palette-trigger")[0];
    const kbdBadge = root.find(".hub-search-kbd")[0];
    assert.ok(trigger, "sidebar must display command palette trigger button");
    assert.ok(kbdBadge, "sidebar trigger must display Ctrl+K badge");
    assert.equal(kbdBadge.textContent, "Ctrl+K");
    assert.equal(trigger.getAttribute("aria-label"), null);
    assert.equal(trigger.getAttribute("aria-keyshortcuts"), "Control+K");
    const triggerDescId = trigger.getAttribute("aria-describedby");
    assert.ok(
      triggerDescId,
      "Ctrl+K trigger must reference description via aria-describedby",
    );
    const triggerDesc = root.querySelector(`#${triggerDescId}`);
    assert.equal(triggerDesc?.textContent, "Abrir paleta de comandos (Ctrl+K)");
    setLanguage("en");
    assert.equal(triggerDesc?.textContent, "Open command palette (Ctrl+K)");
    setLanguage("pt-BR");
    assert.equal(triggerDesc?.textContent, "Abrir paleta de comandos (Ctrl+K)");

    // Focus a page/sidebar element before opening so we can verify restoration.
    const priorBtn = buttons[0];
    priorBtn.focus();
    assert.equal(document.activeElement, priorBtn);

    // Ctrl+P opens modal dialog and focuses the combobox input.
    const openEvt = fireWindow("keydown", { key: "p", ctrlKey: true });
    assert.equal(openEvt.defaultPrevented, true);
    const dialog = document.body.find(".hub-palette-scrim")[0];
    assert.ok(dialog, "command palette dialog must mount on Ctrl+P");
    assert.equal(dialog.getAttribute("role"), "dialog");
    assert.equal(dialog.getAttribute("aria-modal"), "true");

    const paletteInput = dialog.find(".hub-palette-input")[0];
    assert.equal(
      document.activeElement,
      paletteInput,
      "search input must receive focus on open",
    );

    // Tab wraps within the dialog (trapFocus) using the roving active scope tab.
    const tabs = dialog.find(".hub-palette-tab");
    const activeTab = tabs.find((tab) => tab.getAttribute("tabindex") === "0");
    assert.ok(activeTab, "selected scope tab must have tabindex=0");
    assert.equal(activeTab, tabs[0]);
    assert.equal(tabs[tabs.length - 1].getAttribute("tabindex"), "-1");
    activeTab.focus();
    const tabEvt = dialog.fire("keydown", { key: "Tab" });
    assert.equal(tabEvt.defaultPrevented, true);
    assert.equal(
      document.activeElement,
      paletteInput,
      "Tab from last focusable control wraps to first focusable control",
    );

    // Escape closes the dialog and restores prior focus.
    paletteInput.fire("keydown", { key: "Escape" });
    assert.equal(
      document.body.find(".hub-palette-scrim").length,
      0,
      "Escape must close the palette",
    );
    assert.equal(
      document.activeElement,
      priorBtn,
      "closing the palette must restore focus to prior element",
    );

    // Ctrl+K toggles open and closed.
    fireWindow("keydown", { key: "k", ctrlKey: true });
    assert.equal(document.body.find(".hub-palette-scrim").length, 1);
    fireWindow("keydown", { key: "k", ctrlKey: true });
    assert.equal(document.body.find(".hub-palette-scrim").length, 0);

    // Global shortcut IPC event "hub-open-palette" opens the palette.
    emit("hub-open-palette", null);
    assert.equal(document.body.find(".hub-palette-scrim").length, 1);
    document.body
      .find(".hub-palette-scrim")[0]
      .fire("keydown", { key: "Escape" });
    assert.equal(document.body.find(".hub-palette-scrim").length, 0);

    // Clicking the sidebar trigger opens the palette; clicking backdrop closes it.
    trigger.fire("click");
    const scrim = document.body.find(".hub-palette-scrim")[0];
    assert.ok(scrim);
    scrim.fire("click");
    assert.equal(document.body.find(".hub-palette-scrim").length, 0);
  } finally {
    off();
  }
});

test("narrow viewport marks closed drawer inert on mount, toggles on open/close, and syncs on wide/narrow resize", async () => {
  const listeners = [];
  let matches = true;
  const prevMatchMedia = window.matchMedia;
  window.matchMedia = (query) => ({
    get matches() {
      return query === "(max-width: 720px)" ? matches : false;
    },
    media: query,
    addEventListener: (_type, fn) => listeners.push(fn),
    removeEventListener: () => {},
  });
  try {
    const { root, off, buttons } = await openHub();
    try {
      const side = root.querySelector("#hub-side");
      const drawerDialog = root.querySelector(".hub-drawer-dialog");
      const panel = root.find(".hub-panel")[0];
      const toggle = root.find(".hub-nav-toggle")[0];
      const close = root.find(".hub-nav-close")[0];

      // Initial narrow mount: closed drawer is inert and aria-hidden
      assert.equal(side.classList.contains("drawer-open"), false);
      assert.equal(drawerDialog.hasAttribute("inert"), true);
      assert.equal(drawerDialog.inert, true);
      assert.equal(drawerDialog.getAttribute("aria-hidden"), "true");
      assert.equal(panel.hasAttribute("inert"), false);

      // Opening drawer removes inert/aria-hidden before focus moves to close button
      toggle.fire("click");
      assert.equal(side.classList.contains("drawer-open"), true);
      assert.equal(drawerDialog.hasAttribute("inert"), false);
      assert.equal(drawerDialog.inert, false);
      assert.equal(drawerDialog.getAttribute("aria-hidden"), null);
      assert.equal(panel.hasAttribute("inert"), true);
      assert.equal(document.activeElement, close);

      // Closing drawer restores focus to toggle and marks drawerDialog inert again
      close.fire("click");
      assert.equal(side.classList.contains("drawer-open"), false);
      assert.equal(drawerDialog.hasAttribute("inert"), true);
      assert.equal(drawerDialog.inert, true);
      assert.equal(drawerDialog.getAttribute("aria-hidden"), "true");
      assert.equal(panel.hasAttribute("inert"), false);
      assert.equal(document.activeElement, toggle);

      // Narrow -> wide while drawer is open: closes drawer and clears inert on both panel and drawerDialog
      toggle.fire("click");
      assert.equal(side.classList.contains("drawer-open"), true);
      assert.equal(panel.hasAttribute("inert"), true);
      matches = false;
      for (const fn of listeners) fn({ matches: false });
      assert.equal(side.classList.contains("drawer-open"), false);
      assert.equal(toggle.getAttribute("aria-expanded"), "false");
      assert.equal(panel.hasAttribute("inert"), false);
      assert.equal(drawerDialog.hasAttribute("inert"), false);
      assert.equal(drawerDialog.inert, false);
      assert.equal(drawerDialog.getAttribute("aria-hidden"), null);

      // Wide -> narrow while focus is inside #hub-side: moves focus to toggle and marks drawerDialog inert
      buttons[0].focus();
      assert.equal(document.activeElement, buttons[0]);
      matches = true;
      for (const fn of listeners) fn({ matches: true });
      assert.equal(drawerDialog.hasAttribute("inert"), true);
      assert.equal(drawerDialog.inert, true);
      assert.equal(drawerDialog.getAttribute("aria-hidden"), "true");
      assert.equal(
        document.activeElement,
        toggle,
        "resizing wide -> narrow moves focus out of inert sidebar to navToggle",
      );

      // Narrow -> wide while drawer is closed: clears inert so desktop sidebar is interactive again
      matches = false;
      for (const fn of listeners) fn({ matches: false });
      assert.equal(drawerDialog.hasAttribute("inert"), false);
      assert.equal(drawerDialog.inert, false);
      assert.equal(drawerDialog.getAttribute("aria-hidden"), null);
    } finally {
      off();
    }
  } finally {
    window.matchMedia = prevMatchMedia;
  }
});

test("hub.css inherits visibility on .hub-section.open .hub-section-body", () => {
  const css = readFileSync(
    new URL("../src/hub/hub.css", import.meta.url),
    "utf8",
  );
  const match = css.match(
    /\.hub-section\.open\s+\.hub-section-body\s*\{([^}]*)\}/,
  );
  assert.ok(
    match,
    "expected .hub-section.open .hub-section-body rule in hub.css",
  );
  assert.match(match[1], /\bvisibility\s*:\s*inherit\s*;/);
  assert.doesNotMatch(match[1], /\bvisibility\s*:\s*visible\s*;/);
});

test("command palette keyboard navigation executes actions, copies snippets with announcement, and deep-links tasks/notes", async () => {
  setLanguage("pt-BR");
  const originalInvoke = internals.invoke;
  let lastTaskTarget = null;
  let lastNoteTarget = null;

  internals.invoke = async (cmd, args) => {
    if (cmd === "tasks_state") {
      calls.push([cmd, args]);
      return {
        items: [
          {
            id: "task-42",
            text: "Enviar proposta do trimestre",
            due: "Hoje · 16:00",
            due_date: "2026-12-13",
            due_time: "16:00",
            time_zone: "America/Sao_Paulo",
            alert_minutes: 0,
            priority: "normal",
            subtasks: [],
            recurrence: null,
            series_id: null,
            done: false,
            created_at: "2026-12-13T10:00:00Z",
            done_at: null,
            snoozed_until: null,
            version: 1,
            deleted_at: null,
          },
        ],
        shortcuts: {
          enabled_date_shortcuts: ["today"],
          time_shortcuts_minutes: [540],
          default_alert_minutes: 0,
        },
        windows_notifications_available: false,
        voice_ready: false,
        recording: false,
        quarantined_file: null,
        sync: {
          state: "local_only",
          paired: false,
          device_id: "",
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
    }
    if (cmd === "notes_list") {
      calls.push([cmd, args]);
      return {
        notes: [
          {
            id: "note-99",
            title: "Revisão da proposta comercial",
            start: Date.UTC(2026, 11, 12, 14, 0),
            status: "ready",
            summary: "",
            keyPoints: [],
            todos: [],
            startLocal: "Ontem",
            commentCount: 0,
          },
        ],
        recording: null,
        working: [],
      };
    }
    if (cmd === "flow_snippets") {
      calls.push([cmd, args]);
      return [
        {
          id: "snip-1",
          trigger: "/proposta",
          text: "Olá, segue a proposta comercial.",
        },
      ];
    }
    if (cmd === "flow_words") {
      calls.push([cmd, args]);
      return { words: ["LumenHub"], replacements: [] };
    }
    if (cmd === "flow_copy") {
      calls.push([cmd, args]);
      return true;
    }
    if (cmd === "tasks_sync_now") {
      calls.push([cmd, args]);
      return { items: [] };
    }
    return originalInvoke(cmd, args);
  };

  try {
    const root = dom.root();
    const hub = await startHub(root, {
      version: "test",
      flowPages: {
        ...Object.fromEntries(
          FLOW_PAGES.map((page) => [
            page.id,
            (container, ctx) => {
              if (page.id === "tasks") {
                lastTaskTarget = ctx.consumeNavigationTarget?.() ?? null;
              }
              if (page.id === "notes") {
                lastNoteTarget = ctx.consumeNavigationTarget?.() ?? null;
              }
              container.append(h("h1", { text: page.title() }));
            },
          ]),
        ),
      },
      renderNotch: async () => {},
    });

    // 1. Open palette, wait for local records, filter snippets with "/", execute via Enter.
    fireWindow("keydown", { key: "p", ctrlKey: true });
    await settle();
    const dialog = document.body.find(".hub-palette-scrim")[0];
    const input = dialog.find(".hub-palette-input")[0];
    input.value = "/proposta";
    input.fire("input");

    const rows = dialog.find(".hub-palette-row");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].getAttribute("aria-selected"), "true");
    input.fire("keydown", { key: "Enter" });
    await settle();

    assert.deepEqual(sent("flow_copy"), [
      { text: "Olá, segue a proposta comercial." },
    ]);
    const liveRegion = document.body.querySelector(
      '[data-live-region="polite"]',
    );
    assert.ok(liveRegion, "live region must exist after snippet copy");

    // 2. Navigate to a task via # prefix and ArrowDown/Home/End/Enter.
    fireWindow("keydown", { key: "p", ctrlKey: true });
    await settle();
    const taskDialog = document.body.find(".hub-palette-scrim")[0];
    const taskInput = taskDialog.find(".hub-palette-input")[0];
    taskInput.value = "#proposta";
    taskInput.fire("input");
    taskInput.fire("keydown", { key: "End" });
    taskInput.fire("keydown", { key: "Home" });
    taskInput.fire("keydown", { key: "Enter" });
    await settle();

    assert.equal(hub.current(), "tasks");
    assert.deepEqual(lastTaskTarget, { taskId: "task-42" });

    // 3. Navigate to a note via @ prefix.
    fireWindow("keydown", { key: "k", ctrlKey: true });
    await settle();
    const noteDialog = document.body.find(".hub-palette-scrim")[0];
    const noteInput = noteDialog.find(".hub-palette-input")[0];
    noteInput.value = "@revisao";
    noteInput.fire("input");
    noteInput.fire("keydown", { key: "Enter" });
    await settle();

    assert.equal(hub.current(), "notes");
    assert.deepEqual(lastNoteTarget, { noteId: "note-99" });

    // 4. Execute quick action ">sincronizar" -> TasksBridge.syncNow().
    fireWindow("keydown", { key: "p", ctrlKey: true });
    await settle();
    const actDialog = document.body.find(".hub-palette-scrim")[0];
    const actInput = actDialog.find(".hub-palette-input")[0];
    actInput.value = ">sincronizar";
    actInput.fire("input");
    // Row 0 is contextual "Nova tarefa: sincronizar", Row 1 is "Sincronizar tarefas".
    actInput.fire("keydown", { key: "ArrowDown" });
    actInput.fire("keydown", { key: "Enter" });
    await settle();

    assert.equal(sent("tasks_sync_now").length, 1);

    // 5. Execute quick action ">ativar ditado" -> ctx.setPrefs({ enabled: true }).
    fireWindow("keydown", { key: "p", ctrlKey: true });
    await settle();
    const dictDialog = document.body.find(".hub-palette-scrim")[0];
    const dictInput = dictDialog.find(".hub-palette-input")[0];
    dictInput.value = ">ativar ditado";
    dictInput.fire("input");
    dictInput.fire("keydown", { key: "ArrowDown" });
    dictInput.fire("keydown", { key: "Enter" });
    await settle();

    const prefCalls = sent("flow_set_prefs");
    assert.equal(prefCalls.length, 1);
    assert.equal(prefCalls[0].prefs.enabled, true);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("command palette wires combobox-listbox, grouped ARIA labels, wireTablist roving tabindex, sibling empty status, and native Home/End caret", async () => {
  setLanguage("pt-BR");
  const { off } = await openHub();
  try {
    fireWindow("keydown", { key: "p", ctrlKey: true });
    await settle();

    const dialog = document.body.find(".hub-palette-scrim")[0];
    const input = dialog.find(".hub-palette-input")[0];
    const tablist = dialog.find(".hub-palette-tabs")[0];
    const tabs = dialog.find(".hub-palette-tab");
    const panel = dialog.find(".hub-palette-panel")[0];
    const listbox = dialog.find(".hub-palette-results")[0];
    const emptyNotice = dialog.find(".hub-palette-empty")[0];

    // Combobox-listbox attributes wired via wireListbox
    assert.equal(input.getAttribute("role"), "combobox");
    assert.equal(input.getAttribute("aria-controls"), "hub-palette-results");
    assert.equal(input.getAttribute("aria-autocomplete"), "list");
    assert.equal(input.getAttribute("aria-expanded"), "true");
    assert.equal(
      input.getAttribute("aria-activedescendant"),
      "hub-palette-opt-0",
    );

    // Tabpanel wraps listbox and sibling empty status without overwriting role="listbox"
    assert.equal(panel.getAttribute("role"), "tabpanel");
    assert.equal(panel.getAttribute("aria-labelledby"), tabs[0].id);
    assert.equal(listbox.getAttribute("role"), "listbox");
    assert.equal(panel.contains(listbox), true);
    assert.equal(panel.contains(emptyNotice), true);
    assert.equal(listbox.contains(emptyNotice), false);

    // Groups inside listbox expose role="group" and aria-labelledby -> group title id
    const groups = listbox.find(".hub-palette-group");
    assert.ok(groups.length > 0, "palette must render grouped results");
    for (const grp of groups) {
      assert.equal(grp.getAttribute("role"), "group");
      const titleEl = grp.find(".hub-palette-group-title")[0];
      assert.ok(titleEl?.id, "group title must have an id");
      assert.equal(grp.getAttribute("aria-labelledby"), titleEl.id);
    }

    // wireTablist roving tabindex and ArrowRight/ArrowLeft/Home/End navigation
    assert.equal(tablist.getAttribute("role"), "tablist");
    assert.equal(tabs[0].getAttribute("aria-controls"), "hub-palette-panel");
    assert.equal(tabs[0].getAttribute("tabindex"), "0");
    assert.equal(tabs[1].getAttribute("tabindex"), "-1");

    tabs[0].focus();
    tabs[0].fire("keydown", { key: "ArrowRight" });
    assert.equal(document.activeElement, tabs[1]);
    assert.equal(tabs[1].getAttribute("aria-selected"), "true");
    assert.equal(tabs[1].getAttribute("tabindex"), "0");
    assert.equal(tabs[0].getAttribute("tabindex"), "-1");
    assert.equal(panel.getAttribute("aria-labelledby"), tabs[1].id);

    tabs[1].fire("keydown", { key: "End" });
    assert.equal(document.activeElement, tabs[tabs.length - 1]);
    assert.equal(
      panel.getAttribute("aria-labelledby"),
      tabs[tabs.length - 1].id,
    );

    tabs[tabs.length - 1].fire("keydown", { key: "Home" });
    assert.equal(document.activeElement, tabs[0]);
    assert.equal(panel.getAttribute("aria-labelledby"), tabs[0].id);

    // Home and End inside search input do NOT call preventDefault() (native caret movement)
    input.focus();
    input.value = "tarefas";
    const homeEvt = input.fire("keydown", { key: "Home" });
    const endEvt = input.fire("keydown", { key: "End" });
    assert.equal(homeEvt.defaultPrevented, false);
    assert.equal(endEvt.defaultPrevented, false);

    // Empty state hides listbox, shows sibling role="status", clears aria-activedescendant
    input.value = "/zzz_nenhum_resultado_inexistente_zzz";
    input.fire("input");
    assert.equal(listbox.hidden, true);
    assert.equal(emptyNotice.hidden, false);
    assert.equal(emptyNotice.getAttribute("role"), "status");
    assert.equal(listbox.contains(emptyNotice), false);
    assert.equal(input.getAttribute("aria-expanded"), "false");
    assert.equal(input.getAttribute("aria-activedescendant"), null);

    input.fire("keydown", { key: "Escape" });
  } finally {
    off();
  }
});

test("command palette supports modal-wide keyboard navigation, wireTablist scope tabs, prefix/footer hints, shortcut badges, and core Hub actions", async () => {
  setLanguage("pt-BR");
  const root = dom.root();
  const customShortcuts = {
    openMeuDia: { keys: "Ctrl+Alt+U", enabled: true },
    openPalette: { keys: "Ctrl+Alt+J", enabled: true },
  };
  const hub = await startHub(root, {
    version: "test",
    flowPages: Object.fromEntries(
      FLOW_PAGES.map((page) => [
        page.id,
        (container) => {
          container.append(h("h1", { text: page.title() }));
        },
      ]),
    ),
    renderNotch: async () => {},
    getShortcutBindings: () => customShortcuts,
  });

  fireWindow("keydown", { key: "k", ctrlKey: true });
  await settle();
  const dialog = document.body.find(".hub-palette-scrim")[0];
  const input = dialog.find(".hub-palette-input")[0];
  const tabs = dialog.find(".hub-palette-tab");

  // Scope tabs display visible prefix badges on the four non-all scopes.
  const prefixes = tabs.map(
    (tab) => tab.find(".hub-palette-tab-prefix")[0]?.textContent ?? "",
  );
  assert.deepEqual(prefixes, ["", ">", "#", "@", "/"]);

  // Roving tabindex via wireTablist: only the selected tab has tabindex="0".
  assert.deepEqual(
    tabs.map((tab) => tab.getAttribute("tabindex")),
    ["0", "-1", "-1", "-1", "-1"],
  );

  // ArrowRight on the active scope tab moves selection and focus to "> Ações".
  tabs[0].focus();
  tabs[0].fire("keydown", { key: "ArrowRight" });
  assert.equal(document.activeElement, tabs[1]);
  assert.equal(tabs[1].getAttribute("aria-selected"), "true");
  assert.equal(tabs[1].getAttribute("tabindex"), "0");
  assert.equal(tabs[0].getAttribute("tabindex"), "-1");

  // Modal-wide ArrowDown works while focus is on a scope tab and updates aria-activedescendant on input.
  const rowsBefore = dialog.find(".hub-palette-row");
  assert.ok(rowsBefore.length >= 4);
  assert.equal(input.getAttribute("aria-activedescendant"), rowsBefore[0].id);
  tabs[1].fire("keydown", { key: "ArrowDown" });
  assert.equal(input.getAttribute("aria-activedescendant"), rowsBefore[1].id);
  assert.equal(rowsBefore[1].getAttribute("aria-selected"), "true");

  // Typing a printable character while focused on a scope tab returns focus to input.
  tabs[1].fire("keydown", { key: "m" });
  assert.equal(document.activeElement, input);

  // Footer includes concise prefix hint and global shortcut hint.
  const footerText = dialog.find(".hub-palette-footer")[0].textContent;
  assert.match(footerText, /> # @ \//);
  assert.match(footerText, /Ctrl\+Alt\+J/);

  // Matching action rows render monospace shortcut badges using effective user bindings.
  const meuDiaRow = rowsBefore.find((row) =>
    row.textContent.includes("Abrir Meu Dia"),
  );
  assert.ok(meuDiaRow, "Abrir Meu Dia action must appear in Ações");
  assert.equal(
    meuDiaRow.find(".hub-palette-shortcut")[0]?.textContent,
    "Ctrl+Alt+U",
  );

  // Executing "Abrir Meu Dia" dispatches trigger_shortcut("openMeuDia").
  input.value = ">meu dia";
  input.fire("input");
  const filteredRows = dialog.find(".hub-palette-row");
  const targetIdx = filteredRows.findIndex((row) =>
    row.textContent.includes("Abrir Meu Dia"),
  );
  assert.ok(targetIdx >= 0);
  for (let i = 0; i < targetIdx; i++) {
    dialog.fire("keydown", { key: "ArrowDown" });
  }
  dialog.fire("keydown", { key: "Enter" });
  await settle();
  assert.deepEqual(sent("trigger_shortcut"), [{ action: "openMeuDia" }]);

  // Executing "Abrir Atalhos" navigates to the shortcuts page.
  fireWindow("keydown", { key: "k", ctrlKey: true });
  await settle();
  const sDialog = document.body.find(".hub-palette-scrim")[0];
  const sInput = sDialog.find(".hub-palette-input")[0];
  sInput.value = ">atalhos";
  sInput.fire("input");
  const sRows = sDialog.find(".hub-palette-row");
  const sIdx = sRows.findIndex((row) =>
    row.textContent.includes("Abrir Atalhos"),
  );
  assert.ok(sIdx >= 0);
  for (let i = 0; i < sIdx; i++) {
    sDialog.fire("keydown", { key: "ArrowDown" });
  }
  sDialog.fire("keydown", { key: "Enter" });
  await settle();
  assert.equal(hub.current(), "shortcuts");
});

test.skip("voicePage and stylesPage Claude key banners link to chat in one click", async () => {
  const { voicePage } = await import("../src/hub/pages/voice.ts");
  const { stylesPage, cleanupDestination } = await import(
    "../src/hub/pages/styles.ts"
  );
  setLanguage("pt-BR");
  try {
    assert.match(cleanupDestination("chat"), /Agentes e conexões → Chat/);
    assert.doesNotMatch(cleanupDestination("chat"), /Ajustes → Chat/);

    const navigated = [];
    const baseStatus = {
      prefs: {
        voice: true,
        voiceViaChat: false,
        voiceOutput: "system",
        voiceGender: "female",
        cleanup: true,
        cleanupEngine: "claude",
        defaultStyle: "natural",
      },
      hasClaudeKey: false,
      models: { whisper: { state: "ready" } },
      summaryBackends: {},
    };
    const makeCtx = () => ({
      status: baseStatus,
      refresh: async () => baseStatus,
      setPrefs: async () => {},
      navigate: async (id) => {
        navigated.push(id);
      },
      hero: (_id, title, sub) => {
        const el = document.createElement("div");
        el.textContent = `${title} ${sub}`;
        return el;
      },
    });

    const vPage = document.createElement("div");
    await voicePage(vPage, makeCtx());
    const vWarn = vPage.find(".hub-warn")[0];
    assert.ok(vWarn, "voice warning banner rendered");
    assert.match(vWarn.textContent, /Agentes e conexões → Chat/);
    const vBtn = vWarn
      .find("button")
      .find((b) => b.textContent === "Abrir Chat");
    assert.ok(vBtn, "voice banner has Abrir Chat button");
    vBtn.fire("click");
    assert.deepEqual(navigated, ["chat"]);

    navigated.length = 0;
    const sPage = document.createElement("div");
    await stylesPage(sPage, makeCtx());
    const sWarn = sPage.find(".hub-warn-action")[0];
    assert.ok(sWarn, "styles warning banner rendered");
    assert.match(sWarn.textContent, /Agentes e conexões → Chat/);
    const sBtn = sWarn
      .find("button")
      .find((b) => b.textContent === "Abrir Chat");
    assert.ok(sBtn, "styles banner has Abrir Chat button");
    sBtn.fire("click");
    assert.deepEqual(navigated, ["chat"]);
  } finally {
    setLanguage("en");
  }
});

test("anchor navigation expands closed ancestor details before scrolling, glows, focuses, and leaves sibling details closed", async () => {
  const root = dom.root();
  let silenceDrawer = null;
  let siblingDrawer = null;
  let silenceBox = null;
  let toggleBtn = null;
  let toggleCount = 0;
  const scrollCalls = [];

  const hub = await startHub(root, {
    version: "test",
    flowPages: {
      ...Object.fromEntries(
        FLOW_PAGES.map((page) => [
          page.id,
          (container) => {
            container.append(h("h1", { text: page.title() }));
          },
        ]),
      ),
      avisos: (container) => {
        toggleBtn = h("button", {
          type: "button",
          "aria-expanded": "false",
          text: "Silence and preview",
        });
        silenceBox = h("div", {
          "data-anchor": "avisos.silencio",
          text: "Silence controls",
        });
        silenceDrawer = h(
          "details",
          { id: "av-silencio-drawer" },
          h("summary", { text: "Silence and preview" }),
          h("div", {}, silenceBox),
        );
        silenceDrawer.addEventListener("toggle", () => {
          toggleCount += 1;
          toggleBtn.setAttribute("aria-expanded", String(silenceDrawer.open));
        });
        silenceBox.scrollIntoView = () => {
          scrollCalls.push({ openAtScroll: silenceDrawer.open });
        };
        siblingDrawer = h(
          "details",
          { id: "av-sibling-drawer" },
          h("summary", { text: "Other drawer" }),
          h("div", { text: "Sibling content" }),
        );
        container.append(toggleBtn, silenceDrawer, siblingDrawer);
      },
    },
    renderNotch: async () => {},
  });

  fireWindow("keydown", { key: "k", ctrlKey: true });
  await settle();
  const dialog = document.body.find(".hub-palette-scrim")[0];
  const input = dialog.find(".hub-palette-input")[0];
  input.value = "Silence";
  input.fire("input");
  const rows = dialog.find(".hub-palette-row");
  const targetIdx = rows.findIndex(
    (row) =>
      row.textContent.includes(t("Silence")) &&
      row.textContent.includes(t("Notices")),
  );
  assert.ok(targetIdx >= 0, "Silence anchor result must appear in palette");
  for (let i = 0; i < targetIdx; i++) {
    dialog.fire("keydown", { key: "ArrowDown" });
  }
  dialog.fire("keydown", { key: "Enter" });
  await settle();

  assert.equal(hub.current(), "avisos");
  assert.equal(silenceDrawer.open, true);
  assert.equal(toggleCount, 1);
  assert.equal(toggleBtn.getAttribute("aria-expanded"), "true");
  assert.deepEqual(scrollCalls, [{ openAtScroll: true }]);
  assert.equal(silenceBox.classList.contains("hub-card-glowing"), true);
  assert.equal(document.activeElement, silenceBox);
  assert.equal(siblingDrawer.open, false);
});

test("anchor navigation expands nested closed details from inner to outer and keeps a details target itself closed", async () => {
  const root = dom.root();
  let outerDrawer = null;
  let innerDrawer = null;
  let siblingOuter = null;
  let siblingInner = null;
  let quietTarget = null;
  let enclosingDrawer = null;
  let selfDetailsAnchor = null;
  let toggled = [];
  let scrollCalls = [];

  const hub = await startHub(root, {
    version: "test",
    flowPages: {
      ...Object.fromEntries(
        FLOW_PAGES.map((page) => [
          page.id,
          (container) => {
            container.append(h("h1", { text: page.title() }));
          },
        ]),
      ),
      avisos: (container) => {
        toggled = [];
        scrollCalls = [];
        quietTarget = h("div", {
          "data-anchor": "avisos.quiet",
          text: "Quiet schedule",
        });
        innerDrawer = h(
          "details",
          { id: "av-inner-drawer" },
          h("summary", { text: "Inner" }),
          quietTarget,
        );
        siblingInner = h(
          "details",
          { id: "av-sibling-inner" },
          h("summary", { text: "Sibling inner" }),
        );
        outerDrawer = h(
          "details",
          { id: "av-outer-drawer" },
          h("summary", { text: "Outer" }),
          innerDrawer,
          siblingInner,
        );
        siblingOuter = h(
          "details",
          { id: "av-sibling-outer" },
          h("summary", { text: "Sibling outer" }),
        );
        innerDrawer.addEventListener("toggle", () => toggled.push("inner"));
        outerDrawer.addEventListener("toggle", () => toggled.push("outer"));
        quietTarget.scrollIntoView = () => {
          scrollCalls.push({
            innerOpen: innerDrawer.open,
            outerOpen: outerDrawer.open,
          });
        };

        selfDetailsAnchor = h(
          "details",
          { "data-anchor": "avisos.silencio" },
          h("summary", { text: "Self details" }),
        );
        enclosingDrawer = h(
          "details",
          { id: "av-enclosing-drawer" },
          h("summary", { text: "Enclosing" }),
          selfDetailsAnchor,
        );
        container.append(outerDrawer, siblingOuter, enclosingDrawer);
      },
    },
    renderNotch: async () => {},
  });

  // 1. Anchor inside nested closed <details> opens inner then outer before scrolling.
  fireWindow("keydown", { key: "k", ctrlKey: true });
  await settle();
  let dialog = document.body.find(".hub-palette-scrim")[0];
  let input = dialog.find(".hub-palette-input")[0];
  input.value = "Quiet schedule";
  input.fire("input");
  let rows = dialog.find(".hub-palette-row");
  let targetIdx = rows.findIndex((row) =>
    row.textContent.includes(t("Quiet schedule")),
  );
  assert.ok(targetIdx >= 0, "Quiet schedule anchor result must appear");
  for (let i = 0; i < targetIdx; i++) {
    dialog.fire("keydown", { key: "ArrowDown" });
  }
  dialog.fire("keydown", { key: "Enter" });
  await settle();

  assert.equal(hub.current(), "avisos");
  assert.equal(innerDrawer.open, true);
  assert.equal(outerDrawer.open, true);
  assert.deepEqual(toggled, ["inner", "outer"]);
  assert.deepEqual(scrollCalls, [{ innerOpen: true, outerOpen: true }]);
  assert.equal(quietTarget.classList.contains("hub-card-glowing"), true);
  assert.equal(document.activeElement, quietTarget);
  assert.equal(siblingInner.open, false);
  assert.equal(siblingOuter.open, false);

  // 2. Anchor on a <details> element opens only enclosing <details>, not the target itself.
  fireWindow("keydown", { key: "k", ctrlKey: true });
  await settle();
  dialog = document.body.find(".hub-palette-scrim")[0];
  input = dialog.find(".hub-palette-input")[0];
  input.value = "Silence";
  input.fire("input");
  rows = dialog.find(".hub-palette-row");
  targetIdx = rows.findIndex(
    (row) =>
      row.textContent.includes(t("Silence")) &&
      row.textContent.includes(t("Notices")),
  );
  assert.ok(targetIdx >= 0, "Silence anchor result must appear");
  for (let i = 0; i < targetIdx; i++) {
    dialog.fire("keydown", { key: "ArrowDown" });
  }
  dialog.fire("keydown", { key: "Enter" });
  await settle();

  assert.equal(hub.current(), "avisos");
  assert.equal(enclosingDrawer.open, true);
  assert.equal(selfDetailsAnchor.open, false);
  assert.equal(selfDetailsAnchor.classList.contains("hub-card-glowing"), true);
  assert.equal(document.activeElement, selfDetailsAnchor);
  assert.equal(outerDrawer.open, false);
  assert.equal(siblingOuter.open, false);
});

test("overlapping async Flow renders run late onLeave immediately without clobbering the active page", async () => {
  const root = dom.root();
  const events = [];
  let releaseAgenda = null;
  let capturedAgendaCtx = null;
  let capturedNotesCtx = null;

  const hub = await startHub(root, {
    version: "test",
    flowPages: {
      ...Object.fromEntries(
        FLOW_PAGES.map((page) => [
          page.id,
          (container) => {
            container.append(h("h1", { text: page.title() }));
          },
        ]),
      ),
      agenda: async (container, ctx) => {
        capturedAgendaCtx = ctx;
        await new Promise((resolve) => {
          releaseAgenda = resolve;
        });
        ctx.onLeave = () => {
          events.push("agenda:leave");
        };
        container.append(h("h1", { text: "Agenda" }));
      },
      notes: (container, ctx) => {
        capturedNotesCtx = ctx;
        ctx.onLeave = () => {
          events.push("notes:leave");
          throw new Error("notes cleanup boom");
        };
        container.append(h("h1", { text: "Notes" }));
      },
      avisos: (container) => {
        container.append(h("h1", { text: "Vigia" }));
      },
    },
    renderNotch: async () => {},
  });

  hub.navigate("agenda");
  await settle();
  assert.equal(hub.current(), "agenda");
  assert.ok(releaseAgenda, "agenda renderer must be awaiting");

  hub.navigate("notes");
  await settle();
  assert.equal(hub.current(), "notes");
  assert.notEqual(capturedAgendaCtx, capturedNotesCtx);
  assert.deepEqual(events, []);

  // Late completion of superseded agenda render must run its cleanup immediately
  // without touching notes's active cleanup.
  releaseAgenda();
  await settle();
  assert.deepEqual(events, ["agenda:leave"]);
  assert.equal(hub.current(), "notes");
  assert.equal(root.find("H1")[0].textContent, "Notes");

  // Leaving notes runs notes's cleanup (and swallows any cleanup error).
  hub.navigate("avisos");
  await settle();
  assert.deepEqual(events, ["agenda:leave", "notes:leave"]);
  assert.equal(hub.current(), "avisos");
  assert.equal(root.find("H1")[0].textContent, "Vigia");
});

test("chained ctx.onLeave helpers isolate disposed navigations from active pages and avoid double cleanup", async () => {
  const root = dom.root();
  const events = [];
  let releaseHelper = null;
  let staleReadBeforeAssign = "not-checked";

  const hub = await startHub(root, {
    version: "test",
    flowPages: {
      ...Object.fromEntries(
        FLOW_PAGES.map((page) => [
          page.id,
          (container) => {
            container.append(h("h1", { text: page.title() }));
          },
        ]),
      ),
      agenda: async (container, ctx) => {
        ctx.onLeave = () => {
          events.push("rotinas:initial");
        };
        await new Promise((resolve) => {
          releaseHelper = resolve;
        });
        const anterior = ctx.onLeave;
        staleReadBeforeAssign = anterior;
        ctx.onLeave = () => {
          anterior?.();
          events.push("rotinas:observacao");
        };
        container.append(h("h1", { text: "Rotinas" }));
      },
      notes: (container, ctx) => {
        ctx.onLeave = () => {
          events.push("notes:leave");
        };
        container.append(h("h1", { text: "Notes" }));
      },
      avisos: (container) => {
        container.append(h("h1", { text: "Vigia" }));
      },
    },
    renderNotch: async () => {},
  });

  // 1. Superseded before chained helper finishes:
  // initial cleanup runs once on switch; late getter returns undefined;
  // late setter runs only the helper cleanup without touching notes.
  hub.navigate("agenda");
  await settle();
  hub.navigate("notes");
  await settle();
  assert.deepEqual(events, ["rotinas:initial"]);

  releaseHelper();
  await settle();
  assert.equal(staleReadBeforeAssign, undefined);
  assert.deepEqual(events, ["rotinas:initial", "rotinas:observacao"]);

  // Notes cleanup is still intact and runs when leaving notes.
  hub.navigate("avisos");
  await settle();
  assert.deepEqual(events, [
    "rotinas:initial",
    "rotinas:observacao",
    "notes:leave",
  ]);

  // 2. Non-overlapping navigation still chains both cleanups normally.
  events.length = 0;
  releaseHelper = null;
  staleReadBeforeAssign = "not-checked";
  hub.navigate("agenda");
  await settle();
  releaseHelper();
  await settle();
  assert.equal(typeof staleReadBeforeAssign, "function");
  assert.deepEqual(events, []);

  hub.navigate("avisos");
  await settle();
  assert.deepEqual(events, ["rotinas:initial", "rotinas:observacao"]);
});

test("stale renderNotch cleanup runs immediately upon resolution without overwriting active page cleanup", async () => {
  const root = dom.root();
  const events = [];
  let releaseNotch = null;

  const hub = await startHub(root, {
    version: "test",
    flowPages: {
      ...Object.fromEntries(
        FLOW_PAGES.map((page) => [
          page.id,
          (container) => {
            container.append(h("h1", { text: page.title() }));
          },
        ]),
      ),
      avisos: (container, ctx) => {
        ctx.onLeave = () => {
          events.push("vigia:leave");
        };
        container.append(h("h1", { text: "Vigia" }));
      },
      notes: (container) => {
        container.append(h("h1", { text: "Notes" }));
      },
    },
    renderNotch: async (pageId) => {
      if (pageId === "general") {
        await new Promise((resolve) => {
          releaseNotch = resolve;
        });
        return () => {
          events.push("general:notch-leave");
          throw new Error("stale notch cleanup error");
        };
      }
      return undefined;
    },
  });

  hub.navigate("general");
  await settle();
  assert.equal(hub.current(), "general");
  assert.ok(releaseNotch, "renderNotch must be awaiting");

  hub.navigate("avisos");
  await settle();
  assert.equal(hub.current(), "avisos");
  assert.deepEqual(events, []);

  // Resolving the stale Notch render runs its cleanup immediately and defensively.
  releaseNotch();
  await settle();
  assert.deepEqual(events, ["general:notch-leave"]);
  assert.equal(hub.current(), "avisos");

  // Leaving vigia still invokes vigia's own cleanup.
  hub.navigate("notes");
  await settle();
  assert.deepEqual(events, ["general:notch-leave", "vigia:leave"]);
});

test("failed async render disposes only its own cleanup and never affects a newer navigation", async () => {
  const root = dom.root();
  const events = [];
  let rejectStale = null;

  const hub = await startHub(root, {
    version: "test",
    flowPages: {
      ...Object.fromEntries(
        FLOW_PAGES.map((page) => [
          page.id,
          (container) => {
            container.append(h("h1", { text: page.title() }));
          },
        ]),
      ),
      agenda: async (_container, ctx) => {
        ctx.onLeave = () => {
          events.push("agenda:failed-leave");
        };
        throw new Error("agenda fetch failed");
      },
      clima: async (_container, ctx) => {
        ctx.onLeave = () => {
          events.push("clima:stale-leave");
        };
        await new Promise((_resolve, reject) => {
          rejectStale = reject;
        });
      },
      notes: (container, ctx) => {
        ctx.onLeave = () => {
          events.push("notes:leave");
        };
        container.append(h("h1", { text: "Notes" }));
      },
      avisos: (container) => {
        container.append(h("h1", { text: "Vigia" }));
      },
    },
    renderNotch: async () => {},
  });

  // 1. Active failing render disposes its own registered cleanup once and shows error state.
  hub.navigate("agenda");
  await settle();
  assert.deepEqual(events, ["agenda:failed-leave"]);
  assert.ok(
    root.textContent.includes(t("Could not open this page")),
    "error card should be displayed for failed active render",
  );

  // Navigating away does not re-run the failed render's cleanup.
  hub.navigate("avisos");
  await settle();
  assert.deepEqual(events, ["agenda:failed-leave"]);

  // 2. Superseded render that later throws must not disturb the newer navigation.
  events.length = 0;
  hub.navigate("clima");
  await settle();
  hub.navigate("notes");
  await settle();
  assert.deepEqual(events, ["clima:stale-leave"]);
  assert.equal(hub.current(), "notes");

  rejectStale(new Error("clima late failure"));
  await settle();
  assert.deepEqual(events, ["clima:stale-leave"]);
  assert.equal(hub.current(), "notes");
  assert.equal(root.find("H1")[0].textContent, "Notes");

  hub.navigate("avisos");
  await settle();
  assert.deepEqual(events, ["clima:stale-leave", "notes:leave"]);
});

test("HubContext additive cleanup runs in reverse order, isolates errors, ignores stale navigate, and runs onMount after append", async () => {
  const root = dom.root();
  const events = [];
  let staleCtx = null;

  const hub = await startHub(root, {
    version: "test",
    flowPages: {
      ...Object.fromEntries(
        FLOW_PAGES.map((page) => [
          page.id,
          (container) => {
            container.append(h("h1", { text: page.title() }));
          },
        ]),
      ),
      notes: (container, ctx) => {
        staleCtx = ctx;
        const marker = h("h1", { text: "Notes" });
        container.append(marker);
        ctx.onLeave = () => {
          events.push("notes:first-leave");
        };
        ctx.onLeave = () => {
          events.push("notes:throwing-leave");
          throw new Error("boom");
        };
        ctx.addCleanup?.(() => {
          events.push("notes:last-leave");
        });
        ctx.onMount = () => {
          events.push(`notes:mount:inRoot=${root.find("H1").includes(marker)}`);
        };
      },
      avisos: (container) => {
        container.append(h("h1", { text: "Vigia" }));
      },
    },
    renderNotch: async () => {},
  });

  hub.navigate("notes");
  await settle();
  assert.deepEqual(events, ["notes:mount:inRoot=true"]);

  hub.navigate("avisos");
  await settle();
  assert.deepEqual(events, [
    "notes:mount:inRoot=true",
    "notes:last-leave",
    "notes:throwing-leave",
    "notes:first-leave",
  ]);
  assert.equal(hub.current(), "avisos");

  // Stale navigate from disposed context must be a safe no-op.
  staleCtx.navigate("notes");
  await settle();
  assert.equal(hub.current(), "avisos");

  // Late cleanup registered on disposed context runs immediately.
  staleCtx.addCleanup?.(() => {
    events.push("notes:late-cleanup");
  });
  assert.equal(events.at(-1), "notes:late-cleanup");
});

test("resolvePhoneSyncIndicator maps disabled, waiting, connected, relay, and error states", () => {
  const base = {
    enabled: false,
    running: false,
    port: 7474,
    host: "127.0.0.1",
    name: "Lumen",
    clients: 0,
    error: null,
    relayState: "off",
  };
  assert.deepEqual(resolvePhoneSyncIndicator(base), {
    dotClass: "hub-sync-dot is-off",
    label: "Celular desligado",
  });
  assert.deepEqual(
    resolvePhoneSyncIndicator({ ...base, enabled: true, running: true }),
    {
      dotClass: "hub-sync-dot is-syncing",
      label: "Aguardando celular",
    },
  );
  assert.deepEqual(
    resolvePhoneSyncIndicator({
      ...base,
      enabled: true,
      running: true,
      clients: 1,
    }),
    {
      dotClass: "hub-sync-dot",
      label: "Celular sincronizado",
    },
  );
  assert.deepEqual(
    resolvePhoneSyncIndicator({
      ...base,
      enabled: true,
      running: true,
      clients: 0,
      relayState: "linked",
    }),
    {
      dotClass: "hub-sync-dot",
      label: "Celular sincronizado",
    },
  );
  assert.deepEqual(
    resolvePhoneSyncIndicator({
      ...base,
      enabled: true,
      running: true,
      clients: 0,
      relayState: "unreachable",
    }),
    {
      dotClass: "hub-sync-dot is-error",
      label: "Erro no celular",
    },
  );
  assert.deepEqual(
    resolvePhoneSyncIndicator({
      ...base,
      enabled: true,
      running: false,
      error: "Porta ocupada",
    }),
    {
      dotClass: "hub-sync-dot is-error",
      label: "Erro no celular",
    },
  );
  assert.deepEqual(resolvePhoneSyncIndicator(null), {
    dotClass: "hub-sync-dot is-error",
    label: "Celular indisponível",
  });
});

test("sidebar phone sync indicator polls on 5s interval only while visible and handles errors", async () => {
  const originalInvoke = internals.invoke;
  const originalSetInterval = window.setInterval;
  const originalClearInterval = window.clearInterval;
  const originalRaf = globalThis.requestAnimationFrame;
  const prevVisibility = document.visibilityState;

  globalThis.requestAnimationFrame = () => 0;
  const timers = new Map();
  let nextTimerId = 1;
  window.setInterval = (fn, ms) => {
    const id = nextTimerId++;
    timers.set(id, { fn, ms });
    return id;
  };
  window.clearInterval = (id) => {
    timers.delete(id);
  };

  let phoneResponse = {
    enabled: false,
    running: false,
    port: 7474,
    host: "127.0.0.1",
    name: "Lumen",
    clients: 0,
    error: null,
    relayState: "off",
  };
  let shouldReject = false;
  let phoneCalls = 0;

  internals.invoke = async (cmd, args) => {
    if (cmd === "phone_link_status") {
      phoneCalls++;
      if (shouldReject) throw new Error("ipc down");
      return phoneResponse;
    }
    return originalInvoke(cmd, args);
  };

  try {
    document.visibilityState = "visible";
    const { root, hub, off } = await openHub();
    try {
      await settle();
      const dot = root.find(".hub-sync-dot")[0];
      const text = root.find(".hub-sync-text")[0];
      const indicator = root.find(".hub-sync-indicator")[0];
      assert.equal(phoneCalls, 1, "queries phone status on Hub mount");
      assert.equal(dot.className, "hub-sync-dot is-off");
      assert.equal(text.textContent, "Celular desligado");

      // 5s interval should be registered while visible.
      const pollTimers = [...timers.values()].filter((t) => t.ms === 5000);
      assert.equal(pollTimers.length, 1);

      // Next poll: running with 0 clients -> .is-syncing
      phoneResponse = { ...phoneResponse, enabled: true, running: true };
      pollTimers[0].fn();
      await settle();
      assert.equal(phoneCalls, 2);
      assert.equal(dot.className, "hub-sync-dot is-syncing");
      assert.equal(text.textContent, "Aguardando celular");

      // Next poll: 1 client connected -> default green
      phoneResponse = { ...phoneResponse, clients: 1 };
      pollTimers[0].fn();
      await settle();
      assert.equal(phoneCalls, 3);
      assert.equal(dot.className, "hub-sync-dot");
      assert.equal(text.textContent, "Celular sincronizado");

      // Document hidden -> interval tick must not call Bridge.phoneLinkStatus().
      document.visibilityState = "hidden";
      pollTimers[0].fn();
      await settle();
      assert.equal(
        phoneCalls,
        3,
        "must skip polling when document.visibilityState is hidden",
      );

      // Hub hidden -> clears polling timer completely.
      document.visibilityState = "visible";
      emit("hub-visible", false);
      await settle();
      assert.equal(
        [...timers.values()].filter((t) => t.ms === 5000).length,
        0,
        "clears 5s polling timer when hub window is hidden",
      );

      // Hub visible again -> refreshes immediately and restarts 5s timer; rejection -> .is-error.
      shouldReject = true;
      emit("hub-visible", true);
      await settle();
      assert.equal(
        phoneCalls,
        4,
        "refreshes phone status on visibility resume",
      );
      assert.equal(dot.className, "hub-sync-dot is-error");
      assert.equal(text.textContent, "Celular indisponível");
      assert.equal(
        [...timers.values()].filter((t) => t.ms === 5000).length,
        1,
        "restarts 5s polling timer when hub becomes visible again",
      );

      // Null response also maps to .is-error.
      shouldReject = false;
      phoneResponse = null;
      const resumedTimer = [...timers.values()].find((t) => t.ms === 5000);
      resumedTimer.fn();
      await settle();
      assert.equal(dot.className, "hub-sync-dot is-error");
      assert.equal(text.textContent, "Celular indisponível");

      // Clicking indicator still opens phone settings view.
      indicator.fire("click");
      await settle();
      assert.equal(hub.current(), "phone");
    } finally {
      off();
    }
  } finally {
    internals.invoke = originalInvoke;
    window.setInterval = originalSetInterval;
    window.clearInterval = originalClearInterval;
    globalThis.requestAnimationFrame = originalRaf;
    document.visibilityState = prevVisibility;
  }
});

test("WhatsApp and Hoje stay isolated across resyncActivePage() and deep links", async () => {
  const originalInvoke = internals.invoke;
  let failSetPrefs = true;
  internals.invoke = async (cmd, args) => {
    if (cmd === "flow_set_prefs") {
      if (failSetPrefs) throw new Error("save failed");
      return {};
    }
    return originalInvoke(cmd, args);
  };

  let kanbanCtx = null;
  const root = dom.root();
  try {
    const hub = await startHub(root, {
      version: "test",
      flowPages: {
        kanban: (container, ctx) => {
          kanbanCtx = ctx;
          container.append(h("h1", { text: "Quadro" }));
        },
        avisos: (container) => {
          container.append(h("h1", { text: "Avisos" }));
        },
      },
      renderNotch: async () => {},
    });
    await settle();

    const buttons = root.find(".hub-item");
    const hojeBtn = buttons.find(
      (b) => b.getAttribute("data-nav-id") === "hoje",
    );
    const waBtn = buttons.find(
      (b) => b.getAttribute("data-nav-id") === "whatsapp",
    );
    const subnav = root.find(".hub-subnav")[0];
    assert.ok(hojeBtn && waBtn && subnav);

    // Initial state: Hoje active, subnav visible with Hoje & Avisos.
    assert.equal(hojeBtn.classList.contains("on"), true);
    assert.equal(waBtn.classList.contains("on"), false);
    assert.equal(subnav.hidden, false);
    assert.deepEqual(
      root.find(".hub-subnav-tab").map((b) => b.getAttribute("data-subpage")),
      ["kanban", "avisos"],
    );

    // Click WhatsApp -> highlights WhatsApp and hides subnav.
    waBtn.fire("click");
    await settle();
    assert.equal(hub.current(), "kanban");
    assert.equal(waBtn.classList.contains("on"), true);
    assert.equal(hojeBtn.classList.contains("on"), false);
    assert.equal(subnav.hidden, true);

    // Trigger resyncActivePage() via failed setPrefs + retry button click.
    failSetPrefs = true;
    await kanbanCtx.setPrefs((p) => {
      p.cleanup = true;
    });
    await settle();
    failSetPrefs = false;
    const retryBtn = root.find(".hub-prefs-toast-retry")[0];
    assert.ok(retryBtn, "prefs error toast offers retry button");
    retryBtn.fire("click");
    await settle();

    assert.equal(
      waBtn.classList.contains("on"),
      true,
      "resyncActivePage() must keep WhatsApp highlighted",
    );
    assert.equal(hojeBtn.classList.contains("on"), false);
    assert.equal(
      subnav.hidden,
      true,
      "resyncActivePage() must keep .hub-subnav hidden on WhatsApp",
    );

    // Deep link to kanban while on WhatsApp keeps WhatsApp active without flashing subnav.
    emit("hub-page", "kanban");
    await settle();
    assert.equal(waBtn.classList.contains("on"), true);
    assert.equal(subnav.hidden, true);

    // Click Hoje -> highlights Hoje and shows Hoje + Avisos subnav consistently across resync.
    hojeBtn.fire("click");
    await settle();
    assert.equal(hojeBtn.classList.contains("on"), true);
    assert.equal(waBtn.classList.contains("on"), false);
    assert.equal(subnav.hidden, false);

    failSetPrefs = true;
    await kanbanCtx.setPrefs((p) => {
      p.cleanup = false;
    });
    await settle();
    failSetPrefs = false;
    const retryBtn2 = root.find(".hub-prefs-toast-retry")[0];
    assert.ok(retryBtn2);
    retryBtn2.fire("click");
    await settle();

    assert.equal(hojeBtn.classList.contains("on"), true);
    assert.equal(subnav.hidden, false);
    assert.deepEqual(
      root.find(".hub-subnav-tab").map((b) => b.getAttribute("data-subpage")),
      ["kanban", "avisos"],
    );

    // Deep link "whatsapp" activates WhatsApp directly.
    emit("hub-page", "whatsapp");
    await settle();
    assert.equal(waBtn.classList.contains("on"), true);
    assert.equal(subnav.hidden, true);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test(".hub-subnav preserves native <nav> landmark without tabindex=0 and hub.css aligns narrow padding with overflow cue", async () => {
  const { root, off, buttons } = await openHub();
  try {
    buttons[dictation].fire("click");
    await settle();
    const subnav = root.find(".hub-subnav")[0];
    const scroll = root.find(".hub-scroll")[0];
    assert.ok(subnav, "subnav exists");
    assert.equal(subnav.tagName, "NAV");
    assert.equal(
      subnav.getAttribute("role"),
      null,
      ".hub-subnav must keep native <nav> landmark semantics without role='region'",
    );
    assert.equal(
      subnav.getAttribute("tabindex"),
      null,
      ".hub-subnav must not add a redundant container tab stop",
    );
    assert.ok(
      subnav.getAttribute("aria-label"),
      ".hub-subnav exposes an accessible navigation landmark name",
    );

    // .hub-scroll must still keep scrollableRegion() semantics.
    assert.equal(scroll.getAttribute("role"), "region");
    assert.equal(scroll.getAttribute("tabindex"), "0");

    // Overflow cue classes update on scroll measurements.
    subnav.scrollWidth = 620;
    subnav.clientWidth = 360;
    subnav.scrollLeft = 0;
    subnav.fire("scroll");
    assert.equal(subnav.classList.contains("has-overflow-start"), false);
    assert.equal(subnav.classList.contains("has-overflow-end"), true);

    subnav.scrollLeft = 120;
    subnav.fire("scroll");
    assert.equal(subnav.classList.contains("has-overflow-start"), true);
    assert.equal(subnav.classList.contains("has-overflow-end"), true);

    subnav.scrollLeft = 260;
    subnav.fire("scroll");
    assert.equal(subnav.classList.contains("has-overflow-start"), true);
    assert.equal(subnav.classList.contains("has-overflow-end"), false);

    // Verify @media (max-width: 720px) in hub.css sets 12px horizontal padding and overflow cue.
    const css = readFileSync(
      new URL("../src/hub/hub.css", import.meta.url),
      "utf8",
    ).replace(/\r\n/g, "\n");
    const mediaStart = css.indexOf(
      "@media (max-width: 720px) {\n  .hub-topbar",
    );
    assert.ok(mediaStart !== -1, "hub.css defines @media (max-width: 720px)");
    const narrowBlock = css.slice(mediaStart, mediaStart + 2500);
    assert.match(
      narrowBlock,
      /\.hub-subnav\s*\{[^}]*padding:\s*10px\s+12px;/s,
      "@media (max-width: 720px) aligns .hub-subnav horizontal padding to 12px",
    );
    assert.match(
      narrowBlock,
      /background-attachment:\s*local,\s*local,\s*scroll,\s*scroll;/,
      "@media (max-width: 720px) provides horizontal scroll-shadow overflow cue",
    );
    assert.match(
      narrowBlock,
      /\.hub-subnav\.has-overflow-end/,
      "@media (max-width: 720px) styles overflowing subnav fade cue",
    );
  } finally {
    off();
  }
});
