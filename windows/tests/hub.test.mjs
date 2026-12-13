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
window.addEventListener = () => {};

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
  // The fake DOM keeps no input value: the settings search field starts empty.
  for (const input of root.find(".hub-search-input")) input.value = "";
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

test("every page has exactly one place in the sidebar, and its button opens it", async () => {
  const placed = SIDEBAR_GROUPS.flatMap((group) => group.pages);
  assert.deepEqual(
    [...placed].sort(),
    [...everyPage, ...PILOT_PAGES].map((page) => page.id).sort(),
  );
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

test("sidebar search renders grouped Pages and Settings with arrow-key navigation and live language switching", async () => {
  const { root, hub, off } = await openHub();
  try {
    const input = root.find(".hub-search-input")[0];
    const results = root.find(".hub-search-results")[0];
    const type = (value) => {
      input.value = value;
      input.fire("input");
    };
    const keydown = (el, key) => {
      let prevented = false;
      el.listeners.get("keydown")?.forEach((fn) => {
        fn({
          key,
          preventDefault() {
            prevented = true;
          },
        });
      });
      return prevented;
    };

    type("claude");
    const groupTitles = results
      .find(".hub-search-group-title")
      .map((el) => el.textContent);
    assert.deepEqual(groupTitles, ["Pages", "Settings"]);

    const rows = results.find(".hub-search-row");
    const titles = rows.map(
      (r) => r.find(".hub-search-row-title")[0].textContent,
    );
    const subtitles = rows.map(
      (r) => r.find(".hub-search-row-subtitle")[0].textContent,
    );

    assert.ok(titles.includes("Agents"));
    assert.ok(titles.includes("Chat"));
    assert.ok(titles.includes("Claude Code"));
    assert.ok(titles.includes("Claude Desktop"));
    assert.ok(titles.includes("Anthropic API"));
    assert.ok(subtitles.includes("Agents and connections"));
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
    assert.equal(rows[0].classList.contains("on"), true);
    assert.equal(keydown(input, "ArrowDown"), true);
    assert.equal(rows[0].classList.contains("on"), false);
    assert.equal(rows[1].classList.contains("on"), true);
    assert.equal(keydown(input, "Enter"), true);
    await settle();
    assert.equal(hub.current(), "chat");

    // Live language switch updates search headings and labels in place.
    setLanguage("pt-BR");
    await settle();
    const ptGroupTitles = results
      .find(".hub-search-group-title")
      .map((el) => el.textContent);
    assert.deepEqual(ptGroupTitles, ["Páginas", "Ajustes"]);
    const ptTitles = results
      .find(".hub-search-row-title")
      .map((el) => el.textContent);
    assert.ok(ptTitles.includes("API da Anthropic"));

    // Linux build omits Windows-only pages (mail, kanban) and pilot disabled omits actionCards.
    type("mail");
    assert.equal(results.find(".hub-search-row").length, 0);
    type("cartoes de acao");
    assert.equal(results.find(".hub-search-row").length, 0);
  } finally {
    off();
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
  const stylesBtn = buttons[pages.findIndex((page) => page.id === "styles")];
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

  stylesBtn.fire("click");
  await settle();
  assert.equal(hub.current(), "styles");
  assert.equal(root.find(".hub-state-error").length, 0);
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
  const stylesBtn = buttons[pages.findIndex((page) => page.id === "styles")];
  const dictionaryBtn =
    buttons[pages.findIndex((page) => page.id === "dictionary")];

  stylesBtn.fire("click");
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
    const searchInput = root.find(".hub-search-input")[0];

    assert.ok(side, "sidebar has id=hub-side");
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

    // Escape inside non-empty search clears search without closing drawer
    searchInput.value = "General";
    searchInput.fire("input");
    searchInput.fire("keydown", { key: "Escape" });
    assert.equal(searchInput.value, "");
    assert.equal(
      side.classList.contains("drawer-open"),
      true,
      "first Escape clears search without closing drawer",
    );

    // Escape when search is empty closes drawer and restores focus to toggle
    searchInput.fire("keydown", { key: "Escape" });
    assert.equal(side.classList.contains("drawer-open"), false);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(panel.hasAttribute("inert"), false);
    assert.equal(document.activeElement, toggle);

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
