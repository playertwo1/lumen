// Language changes must update the existing sidebar as well as its page.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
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
  SIDEBAR_GROUPS,
  SUB_PAGE_PARENTS,
  startHub,
} = await import("../src/hub/shell.ts");
const everyPage = [
  ...FLOW_PAGES,
  ...NOTCH_PAGES,
  ...MAIL_PAGES,
  ...ASSISTANT_PAGES,
];
// The fake status has no Windows (no user agent): the buttons a Linux build draws, in the sidebar's order.
const windowsOnly = new Set(
  [...MAIL_PAGES, ...ASSISTANT_PAGES, ...PILOT_PAGES].map((page) => page.id),
);
const pages = SIDEBAR_GROUPS.flatMap((group) => group.pages)
  .filter((id) => !windowsOnly.has(id))
  .map((id) => everyPage.find((page) => page.id === id));
const general = pages.findIndex((page) => page.id === "general");
const dictation = pages.findIndex((page) => page.id === "dictation");
// Linux has no "E-mail" group: these are the headings it draws.
const headings = SIDEBAR_GROUPS.filter((group) =>
  group.pages.some((id) => !windowsOnly.has(id)),
);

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
    const groups = root.find(".hub-group");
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
        pages.map((page) => page.title()),
      );
      assert.deepEqual(
        groups.map((group) => group.textContent),
        headings.map((group) => group.title()),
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
  try {
    const status = root.find(".hub-status")[0];
    emit("flow-prefs", { enabled: true, key: "right_ctrl" });
    emit("speech-models", { parakeet: { state: "ready" } });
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
      pages.map((page) => page.title()),
    );
    assert.deepEqual(
      root.find(".hub-group").map((group) => group.textContent),
      headings.map((group) => group.title()),
    );
    assert.equal(
      root.find(".hub-status")[0].textContent,
      t("Dictation is off"),
    );
  } finally {
    off();
  }
});

test("every page has either a sidebar slot or a consolidated parent tab, and Windows defaults to 23 sidebar pages", async () => {
  const placed = SIDEBAR_GROUPS.flatMap((group) => group.pages);
  const consolidated = Object.keys(SUB_PAGE_PARENTS);
  assert.deepEqual(
    [...placed, ...consolidated].sort(),
    [...everyPage, ...PILOT_PAGES].map((page) => page.id).sort(),
  );
  // Default Windows sidebar (without pilot): 23 pages across 6 groups; 24 with pilot.
  const defaultWindowsSidebar = SIDEBAR_GROUPS.filter(
    (group) => group.id !== "pilot",
  ).flatMap((group) => group.pages);
  assert.equal(defaultWindowsSidebar.length, 23);
  assert.equal(placed.length, 24);
  const { hub, off, buttons } = await openHub();
  try {
    for (const [i, page] of pages.entries()) {
      buttons[i].fire("click");
      await settle();
      assert.equal(hub.current(), page.id);
    }
  } finally {
    off();
  }
});

test("groups open and close, remember it, and the arrow keys walk only what is on screen", async () => {
  const stored = new Map();
  globalThis.localStorage = {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
  };
  try {
    const { root, hub, off, buttons } = await openHub();
    try {
      const sections = root.find(".hub-section");
      const toggles = root.find(".hub-group");
      const open = () =>
        sections.map((section) => section.classList.contains("open"));
      const voice = headings.findIndex((group) => group.id === "voice");
      assert.deepEqual(
        sections.map((section) => section.getAttribute("aria-label")),
        headings.map((group) => group.title()),
      );
      assert.deepEqual(
        open(),
        headings.map((group) => group.id === "voice"),
        "only the shown page's group",
      );
      assert.equal(toggles[voice].getAttribute("aria-expanded"), "true");

      toggles[0].fire("click");
      assert.equal(open()[0], true);
      assert.equal(toggles[0].getAttribute("aria-expanded"), "true");
      assert.deepEqual(JSON.parse(stored.get("lumen.sidebar.open")), [
        headings[0].id,
      ]);

      buttons[general].fire("click");
      await settle();
      assert.equal(hub.current(), "general");
      assert.equal(
        open()[headings.findIndex((group) => group.id === "island")],
        true,
        "navigation opens the group",
      );

      let focused = toggles[0];
      for (const el of [...toggles, ...buttons])
        el.focus = () => {
          focused = el;
        };
      Object.defineProperty(document, "activeElement", {
        configurable: true,
        get: () => focused,
      });
      const press = (key) =>
        root
          .find(".hub-groups")[0]
          .listeners.get("keydown")
          .forEach((listener) => {
            listener({ key, preventDefault() {} });
          });
      press("ArrowDown");
      assert.equal(focused, buttons[0], "first page of the open group");
      press("End");
      assert.equal(focused, buttons.at(-1));
      press("Home");
      assert.equal(focused, toggles[0]);
      toggles[0].fire("click");
      press("ArrowDown");
      assert.equal(focused, toggles[1], "a closed group's pages are skipped");
    } finally {
      delete document.activeElement;
      off();
    }

    const again = await openHub();
    try {
      assert.equal(
        again.root.find(".hub-section")[0].classList.contains("open"),
        false,
        "closed stays closed",
      );
    } finally {
      again.off();
    }
  } finally {
    delete globalThis.localStorage;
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
  const { root, off, buttons } = await openHub();
  try {
    assert.deepEqual(
      sent("action_cards_enabled").length,
      1,
      "uma leitura da flag, nada além disso",
    );
    assert.equal(buttons.length, pages.length);
    assert.ok(
      !buttons.some((button) => button.textContent === "Cartões de ação"),
    );
    assert.ok(
      !root.find(".hub-group").some((group) => group.textContent === "Piloto"),
    );
    assert.equal(sent("action_cards_ci").length, 0, "nada dispara ao iniciar");
    assert.equal(sent("action_cards_demo_propose").length, 0);
  } finally {
    off();
  }
});

test("cartões de ação: com a flag ligada aparece o grupo Piloto, sem disparar nada ao iniciar", async () => {
  const invoke = internals.invoke;
  internals.invoke = async (cmd, args) =>
    cmd === "action_cards_enabled" ? true : invoke(cmd, args);
  try {
    const { root, off, buttons } = await openHub();
    try {
      assert.equal(buttons.length, pages.length + 1);
      assert.ok(
        buttons.some((button) => button.textContent === "Cartões de ação"),
      );
      assert.ok(
        root.find(".hub-group").some((group) => group.textContent === "Piloto"),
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

test("the Hub opens on the conversation board on Windows, on Dictation elsewhere", async () => {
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
      speechModel: "parakeet",
      commandButtons: null,
      livePreview: false,
    },
    models: {
      parakeet: { state: "missing" },
      downloadMb: 700,
      whisper: { state: "missing" },
      whisperMb: 1036,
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
        [t("Conversation board")],
      );
    } finally {
      windows.off();
    }

    internals.invoke = async (cmd, args) =>
      cmd === "flow_status" ? status("linux") : invoke(cmd, args);
    const linux = await openHub();
    try {
      assert.equal(linux.hub.current(), "dictation");
    } finally {
      linux.off();
    }
  } finally {
    internals.invoke = invoke;
  }
});

test("document.title updates on Hub initial load, sidebar navigation, and language changes", async () => {
  const { off, buttons } = await openHub();
  try {
    assert.equal(document.title, `${t("Dictation")} - ${PRODUCT_NAME}`);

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

test("unified sidebar search trigger opens Command Palette while keeping navigation groups visible", async () => {
  const { root, hub, off } = await openHub();
  try {
    assert.equal(
      root.find(".hub-search-input").length,
      0,
      "inline sidebar text input must not exist",
    );
    assert.equal(
      root.find(".hub-search-clear").length,
      0,
      "inline sidebar clear button must not exist",
    );
    assert.equal(
      root.find(".hub-search-results").length,
      0,
      "inline sidebar results container must not exist",
    );

    const trigger = root.find(".hub-search-trigger")[0];
    assert.ok(trigger, "unified .hub-search-trigger button must exist");
    assert.equal(trigger.find(".hub-search-kbd")[0].textContent, "Ctrl+P");

    // Clicking the trigger opens the Command Palette modal and leaves sidebar groups visible.
    trigger.fire("click");
    await settle();
    const dialog = document.body.find(".hub-palette-scrim")[0];
    assert.ok(dialog, "clicking .hub-search-trigger must open Command Palette");
    assert.notEqual(
      root.find(".hub-groups")[0].style.display,
      "none",
      "sidebar navigation groups must stay visible behind the palette",
    );

    const paletteInput = dialog.find(".hub-palette-input")[0];
    paletteInput.value = "claude";
    paletteInput.fire("input");
    const titles = dialog
      .find(".hub-palette-row-title")
      .map((el) => el.textContent);
    assert.ok(titles.includes("Agents"));
    assert.ok(titles.includes("Chat"));

    paletteInput.fire("keydown", { key: "ArrowDown" });
    paletteInput.fire("keydown", { key: "Enter" });
    await settle();
    assert.equal(hub.current(), "agents");

    // Live language switch updates trigger title and live aria-describedby text.
    setLanguage("pt-BR");
    await settle();
    assert.equal(trigger.getAttribute("aria-label"), null);
    assert.equal(trigger.title, t("Open command palette (Ctrl+P)"));
    const triggerDescId = trigger.getAttribute("aria-describedby");
    assert.ok(triggerDescId);
    assert.equal(
      root.querySelector(`#${triggerDescId}`)?.textContent,
      t("Open command palette (Ctrl+P)"),
    );
  } finally {
    off();
  }
});

test("consolidated sub-pages highlight their parent sidebar item, support IPC hub-page, and run ctx.onLeave on tab switch", async () => {
  const originalInvoke = internals.invoke;
  internals.invoke = async (cmd, args) =>
    cmd === "flow_status"
      ? {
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
            speechModel: "parakeet",
            commandButtons: null,
            livePreview: false,
          },
          models: {
            parakeet: { state: "missing" },
            downloadMb: 700,
            whisper: { state: "missing" },
            whisperMb: 1036,
          },
          keys: "ok",
          hasClaudeKey: false,
          mics: [],
          platform: "windows",
          autostarted: false,
        }
      : originalInvoke(cmd, args);

  let climaLeft = 0;
  try {
    const root = dom.root();
    const hub = await startHub(root, {
      version: "test",
      flowPages: {
        ...Object.fromEntries(
          everyPage.map((page) => [
            page.id,
            (container, ctx) => {
              if (page.id === "clima") {
                ctx.onLeave = () => {
                  climaLeft += 1;
                };
              }
              container.append(h("h1", { text: page.title() }));
            },
          ]),
        ),
      },
      renderNotch: async () => {},
    });

    const activeSidebarLabel = () =>
      root
        .find(".hub-item")
        .filter((b) => b.classList.contains("on"))
        .map((b) => b.textContent);

    // IPC "hub-page" deep-link to mailVIP highlights mailOverview in sidebar.
    emit("hub-page", "mailVIP");
    await settle();
    assert.equal(hub.current(), "mailVIP");
    assert.deepEqual(activeSidebarLabel(), [t("Overview")]);

    // IPC "hub-page" deep-link to styles and voice highlights flowsettings in sidebar.
    emit("hub-page", "styles");
    await settle();
    assert.equal(hub.current(), "styles");
    assert.deepEqual(activeSidebarLabel(), [t("Dictation settings")]);

    emit("hub-page", "voice");
    await settle();
    assert.equal(hub.current(), "voice");
    assert.deepEqual(activeSidebarLabel(), [t("Dictation settings")]);

    // IPC "hub-page" deep-link to clima highlights general in sidebar and shows Weather tab.
    emit("hub-page", "clima");
    await settle();
    assert.equal(hub.current(), "clima");
    assert.deepEqual(activeSidebarLabel(), [t("General")]);
    const islandTabs = root.find(".hub-tab");
    assert.equal(islandTabs.length, 2);
    assert.equal(islandTabs[1].getAttribute("aria-selected"), "true");

    // Switching from clima tab back to general tab invokes ctx.onLeave cleanup.
    islandTabs[0].fire("click");
    await settle();
    assert.equal(hub.current(), "general");
    assert.equal(
      climaLeft,
      1,
      "switching away from clima tab must run ctx.onLeave",
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("shell error boundary catches page renderer failures, supports Try again, and keeps sidebar responsive", async () => {
  let failDictation = true;
  const root = dom.root();
  const hub = await startHub(root, {
    version: "test",
    flowPages: {
      dictation: async (container) => {
        if (failDictation)
          throw new Error("TypeError: internal_tauri_cmd boom");
        container.append(h("h1", { text: "Dictation recovered" }));
      },
      flowsettings: (container) => {
        container.append(h("h1", { text: "Flow settings ok" }));
      },
    },
    renderNotch: async (page, container) => {
      if (page === "general") throw new Error("notch_secret_cmd failure");
      container.append(h("p", { text: `notch:${page}` }));
    },
  });
  const buttons = root.find(".hub-item");
  const flowSettingsBtn =
    buttons[pages.findIndex((page) => page.id === "flowsettings")];
  const generalBtn = buttons[general];

  // Initial dictation page threw: fallback error card is shown without raw stack/error leak.
  const alertBox = root.find(".hub-state-error")[0];
  assert.ok(alertBox, "error card renders when initial page renderer throws");
  assert.equal(alertBox.getAttribute("role"), "alert");
  assert.match(alertBox.textContent, /Could not open this page/);
  assert.ok(
    !alertBox.textContent.includes("internal_tauri_cmd"),
    "never exposes raw error message",
  );

  // Retry succeeds once the failure clears.
  failDictation = false;
  const retryBtn = alertBox
    .find("button")
    .find((b) => b.textContent === "Try again");
  assert.ok(retryBtn);
  retryBtn.fire("click");
  await settle();
  assert.equal(root.find(".hub-state-error").length, 0);
  assert.equal(root.find("H1")[0].textContent, "Dictation recovered");

  // renderNotch throwing also renders the error boundary and sidebar navigation still works.
  generalBtn.fire("click");
  await settle();
  assert.equal(hub.current(), "general");
  const notchAlert = root.find(".hub-state-error")[0];
  assert.ok(notchAlert);
  assert.ok(!notchAlert.textContent.includes("notch_secret_cmd"));

  flowSettingsBtn.fire("click");
  await settle();
  assert.equal(hub.current(), "flowsettings");
  assert.equal(root.find(".hub-state-error").length, 0);
  assert.equal(root.find("H1")[0].textContent, "Flow settings ok");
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
      flowsettings: () =>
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
  const flowSettingsBtn =
    buttons[pages.findIndex((page) => page.id === "flowsettings")];
  const dictionaryBtn =
    buttons[pages.findIndex((page) => page.id === "dictionary")];

  flowSettingsBtn.fire("click");
  dictionaryBtn.fire("click");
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
    const panel = root.find(".hub-panel")[0];
    const toggle = root.find(".hub-nav-toggle")[0];
    const close = root.find(".hub-nav-close")[0];
    const scrim = root.find(".hub-drawer-scrim")[0];
    const topbarTitle = root.find(".hub-topbar-title")[0];
    const searchTrigger = root.find(".hub-search-trigger")[0];

    assert.ok(side, "sidebar has id=hub-side");
    assert.ok(searchTrigger, "sidebar has unified search trigger button");
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(toggle.getAttribute("aria-controls"), "hub-side");
    assert.equal(toggle.getAttribute("aria-label"), t("Open navigation"));
    assert.equal(close.getAttribute("aria-label"), t("Close navigation"));
    assert.equal(topbarTitle.textContent, t("Dictation"));
    assert.equal(panel.hasAttribute("inert"), false);

    // Open drawer
    toggle.fire("click");
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    assert.equal(side.classList.contains("drawer-open"), true);
    assert.equal(side.getAttribute("aria-modal"), "true");
    assert.equal(scrim.classList.contains("drawer-open"), true);
    assert.equal(panel.hasAttribute("inert"), true);
    assert.equal(
      document.activeElement,
      close,
      "initial focus moves to drawer close button",
    );

    // Escape closes drawer and restores focus to toggle
    close.fire("keydown", { key: "Escape" });
    assert.equal(side.classList.contains("drawer-open"), false);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(panel.hasAttribute("inert"), false);
    assert.equal(document.activeElement, toggle);

    // Opening Command Palette from inside drawer closes drawer and clears inert
    toggle.fire("click");
    assert.equal(side.classList.contains("drawer-open"), true);
    searchTrigger.fire("click");
    assert.equal(side.classList.contains("drawer-open"), false);
    assert.equal(panel.hasAttribute("inert"), false);
    const paletteDialog = document.body.find(".hub-palette-scrim")[0];
    assert.ok(paletteDialog, "command palette opens from drawer trigger");
    paletteDialog.find(".hub-palette-input")[0]?.fire("keydown", {
      key: "Escape",
    });
    assert.equal(document.body.find(".hub-palette-scrim").length, 0);

    // Close via scrim click
    toggle.fire("click");
    assert.equal(side.classList.contains("drawer-open"), true);
    scrim.fire("click");
    assert.equal(side.classList.contains("drawer-open"), false);
    assert.equal(panel.hasAttribute("inert"), false);
    assert.equal(document.activeElement, toggle);

    // Close via close button click
    toggle.fire("click");
    assert.equal(side.classList.contains("drawer-open"), true);
    close.fire("click");
    assert.equal(side.classList.contains("drawer-open"), false);
    assert.equal(document.activeElement, toggle);

    // Close via page selection and update topbar title
    toggle.fire("click");
    assert.equal(side.classList.contains("drawer-open"), true);
    buttons[general].fire("click");
    await settle();
    assert.equal(side.classList.contains("drawer-open"), false);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(panel.hasAttribute("inert"), false);
    assert.equal(document.activeElement, toggle);
    assert.equal(topbarTitle.textContent, t("General"));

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

test("command palette opens via Ctrl+P, Ctrl+K, and sidebar Ctrl+P badge, traps focus, and restores focus on Escape", async () => {
  setLanguage("pt-BR");
  const { root, off, buttons } = await openHub();
  try {
    // Sidebar shows unified trigger button with visible Ctrl+P hint badge, accessible shortcut, and live description.
    const searchTrigger = root.find(".hub-search-trigger")[0];
    const kbdBadge = root.find(".hub-search-kbd")[0];
    assert.ok(searchTrigger, "sidebar must display unified search trigger");
    assert.ok(kbdBadge, "sidebar search trigger must display Ctrl+P badge");
    assert.equal(kbdBadge.textContent, "Ctrl+P");
    assert.equal(searchTrigger.getAttribute("aria-label"), null);
    assert.equal(searchTrigger.getAttribute("aria-keyshortcuts"), "Control+P");
    const triggerDescId = searchTrigger.getAttribute("aria-describedby");
    assert.ok(
      triggerDescId,
      "search trigger must reference description via aria-describedby",
    );
    const triggerDesc = root.querySelector(`#${triggerDescId}`);
    assert.equal(triggerDesc?.textContent, "Abrir paleta de comandos (Ctrl+P)");
    setLanguage("en");
    assert.equal(triggerDesc?.textContent, "Open command palette (Ctrl+P)");
    setLanguage("pt-BR");
    assert.equal(triggerDesc?.textContent, "Abrir paleta de comandos (Ctrl+P)");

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

    // Tab wraps within the dialog (trapFocus).
    const tabs = dialog.find(".hub-palette-tab");
    const lastTab = tabs[tabs.length - 1];
    lastTab.focus();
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

    // Clicking the sidebar search trigger opens the palette; clicking backdrop closes it.
    searchTrigger.fire("click");
    const scrim = document.body.find(".hub-palette-scrim")[0];
    assert.ok(scrim);
    scrim.fire("click");
    assert.equal(document.body.find(".hub-palette-scrim").length, 0);
  } finally {
    off();
  }
});

test("resizing above 720px via matchMedia automatically closes drawer and clears inert", async () => {
  const listeners = [];
  const prevMatchMedia = window.matchMedia;
  window.matchMedia = (query) => ({
    matches: query === "(max-width: 720px)",
    media: query,
    addEventListener: (_type, fn) => listeners.push(fn),
    removeEventListener: () => {},
  });
  try {
    const { root, off } = await openHub();
    try {
      const side = root.querySelector("#hub-side");
      const panel = root.find(".hub-panel")[0];
      const toggle = root.find(".hub-nav-toggle")[0];

      toggle.fire("click");
      assert.equal(side.classList.contains("drawer-open"), true);
      assert.equal(panel.hasAttribute("inert"), true);

      // Simulate widening viewport above 720px
      for (const fn of listeners) fn({ matches: false });
      assert.equal(side.classList.contains("drawer-open"), false);
      assert.equal(toggle.getAttribute("aria-expanded"), "false");
      assert.equal(panel.hasAttribute("inert"), false);
    } finally {
      off();
    }
  } finally {
    window.matchMedia = prevMatchMedia;
  }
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
    if (cmd === "notes_state") {
      calls.push([cmd, args]);
      return {
        notes: [
          {
            id: "note-99",
            title: "Revisão da proposta comercial",
            titleEdited: true,
            start: Date.UTC(2026, 11, 12, 14, 0),
            status: "ready",
            speakers: [],
            lines: [],
            summary: "",
            keyPoints: [],
            todos: [],
            startLocal: "Ontem",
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

test("voicePage and stylesPage Claude key banners link to chat in one click", async () => {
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
      models: { parakeet: { state: "ready" } },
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
