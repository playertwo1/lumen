// Tests for shared companion button primitive (views/dom.ts),
// CompanionActionPopover (views/companion-popover.ts), header Painel grande /
// companion menu controls (views/views.ts), and togglePainel shortcuts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals, resetCalls, sent } from "./tauri.mjs";

installFakeDom();
window.__TAURI_INTERNALS__ = internals;

const { companionButton, h } = await import("../src/views/dom.ts");
const { CompanionActionPopover } = await import(
  "../src/views/companion-popover.ts"
);
const { buildHeader } = await import("../src/views/views.ts");
const { buildWardrobe: buildCompassDetails } = await import(
  "../src/lumen/compass-details.ts"
);
const { DesktopMochi } = await import("../src/desktop/main.ts");
const { DESKTOP_EVENTS } = await import("../src/mochi/desktop-logic.ts");
const { CALM } = await import("../src/mochi/mood.ts");
const { setLanguage, t, tl } = await import("../src/i18n/i18n.ts");
const { islandKeyAction } = await import("../src/core/shortcuts.ts");
const { runGlobalShortcut, runIslandKey } = await import(
  "../src/island/shortcuts.ts"
);
const { State } = await import("../src/core/state.ts");
const { Bridge } = await import("../src/core/bridge.ts");

function hasNestedInteractive(el) {
  const interactive = new Set(["BUTTON", "A", "INPUT", "SELECT", "TEXTAREA"]);
  for (const node of el.walk()) {
    if (!interactive.has(node.tagName)) continue;
    let p = node.parentNode;
    while (p && p !== el.parentNode) {
      if (interactive.has(p.tagName)) return true;
      p = p.parentNode;
    }
  }
  return false;
}

test("companionButton renders a native <button type='button'> wrapping an aria-hidden <canvas>", () => {
  let clicks = 0;
  const { button, canvas } = companionButton({
    id: "bot-btn",
    canvasId: "bot-canvas",
    label: "Abrir painel grande do Lumen",
    onClick: () => clicks++,
  });

  assert.equal(button.tagName, "BUTTON");
  assert.equal(button.getAttribute("type"), "button");
  assert.equal(
    button.getAttribute("aria-label"),
    "Abrir painel grande do Lumen",
  );
  assert.ok(button.classList.contains("companion-btn"));
  assert.ok(button.classList.contains("hit-target"));
  assert.equal(canvas.tagName, "CANVAS");
  assert.equal(canvas.getAttribute("aria-hidden"), "true");
  assert.equal(canvas.getAttribute("role"), null);
  assert.equal(canvas.getAttribute("aria-label"), null);
  assert.equal(button.contains(canvas), true);
  assert.equal(hasNestedInteractive(button), false);

  button.fire("click");
  assert.equal(clicks, 1);
});

test("companionButton strips role='img' when adopting an existing <canvas>", () => {
  const host = h("div", {});
  const existing = h("canvas", {
    id: "compass",
    role: "img",
    "aria-label": "Bússola do Lumen",
  });
  host.append(existing);

  const { button, canvas } = companionButton({
    id: "desktop-companion-btn",
    canvas: existing,
    label: "Lumen na área de trabalho",
  });

  assert.equal(canvas, existing);
  assert.equal(canvas.getAttribute("role"), null);
  assert.equal(canvas.getAttribute("aria-label"), null);
  assert.equal(canvas.getAttribute("aria-hidden"), "true");
  assert.equal(button.contains(existing), true);
  assert.equal(host.contains(button), true);
});

test("buildHeader exposes Mais menu trigger and Painel grande / companion menu items with .hit-target", () => {
  let toggledPainel = 0;
  let menuTrigger = null;
  const header = buildHeader({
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
    togglePainel: () => toggledPainel++,
    toggleCompanionMenu: (trigger) => {
      menuTrigger = trigger;
    },
    showCardFor: () => {},
    openChat: () => {},
    openPainelAt: () => {},
  });

  const maisBtn = header.el.querySelector(".header-mais-btn");
  assert.ok(maisBtn, "Mais trigger button should exist in header");
  assert.equal(maisBtn.tagName, "BUTTON");
  assert.equal(maisBtn.getAttribute("type"), "button");
  assert.equal(maisBtn.getAttribute("aria-haspopup"), "menu");
  assert.equal(maisBtn.getAttribute("aria-expanded"), "false");
  assert.ok(maisBtn.classList.contains("hit-target"));

  const painelBtn = header.menuEl.querySelector(".header-painel-btn");
  assert.ok(painelBtn, "Painel grande item should exist in Mais menu");
  assert.equal(painelBtn.tagName, "BUTTON");
  assert.equal(painelBtn.getAttribute("type"), "button");
  assert.equal(painelBtn.getAttribute("role"), "menuitem");
  assert.ok(painelBtn.classList.contains("hit-target"));
  painelBtn.fire("click");
  assert.equal(toggledPainel, 1);

  const menuBtn = header.menuEl.querySelector(".header-companion-menu-btn");
  assert.ok(menuBtn, "Companion menu item should exist in Mais menu");
  assert.equal(menuBtn.tagName, "BUTTON");
  assert.equal(menuBtn.getAttribute("type"), "button");
  assert.equal(menuBtn.getAttribute("role"), "menuitem");
  assert.ok(menuBtn.classList.contains("hit-target"));
  menuBtn.fire("click");
  assert.equal(menuTrigger, maisBtn);
});

test("CompanionActionPopover in Island mode traps focus, restores on Escape, and saves islandCorner", () => {
  resetCalls();
  State.settings.islandCorner = "top";
  let painelCount = 0;
  let wardrobeCount = 0;
  let desktopCount = 0;
  const openEvents = [];

  const trigger = h("button", {
    type: "button",
    "aria-haspopup": "dialog",
    "aria-expanded": "false",
  });
  const popover = new CompanionActionPopover({
    label: "Ações do Lumen",
    title: "Ações do Lumen",
    variant: "island",
    actions: [
      {
        id: "painel",
        label: "Painel grande",
        icon: "expand",
        onSelect: () => painelCount++,
      },
      {
        id: "wardrobe",
        label: "Guarda-roupa",
        icon: "wardrobe",
        onSelect: () => wardrobeCount++,
      },
      {
        id: "desktop",
        label: "Enviar para área de trabalho",
        icon: "desktop",
        onSelect: () => desktopCount++,
      },
    ],
    islandPosition: {
      getCorner: () => State.settings.islandCorner,
      onSelect: (corner) => {
        State.settings.islandCorner = corner;
        void Bridge.saveSettings(State.settings);
      },
    },
    onOpenChange: (open) => openEvents.push(open),
  });
  document.body.append(trigger, popover.el);

  assert.equal(popover.open, false);
  popover.show(trigger);
  assert.equal(popover.open, true);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.deepEqual(openEvents, [true]);

  const firstItem = popover.el.querySelector('[data-action="painel"]');
  assert.equal(document.activeElement, firstItem);

  // Every button in the popover carries .hit-target for SC 2.5.8
  for (const btn of popover.el.querySelectorAll("button")) {
    assert.ok(
      btn.classList.contains("hit-target"),
      `Button ${btn.getAttribute("aria-label") || btn.textContent} missing .hit-target`,
    );
  }

  // Click "Bottom right" corner preset (visible short text is the accessible name; fullLabel via aria-describedby)
  const bottomRight = popover.el.querySelector('[data-corner="bottomRight"]');
  assert.ok(bottomRight);
  assert.equal(bottomRight.getAttribute("aria-label"), null);
  assert.equal(bottomRight.textContent, t("Bot R"));
  const bottomRightDescId = bottomRight.getAttribute("aria-describedby");
  assert.ok(bottomRightDescId);
  assert.equal(
    popover.el.querySelector(`#${bottomRightDescId}`)?.textContent,
    t("Bottom right"),
  );
  bottomRight.fire("click");
  assert.equal(State.settings.islandCorner, "bottomRight");
  assert.equal(bottomRight.getAttribute("aria-pressed"), "true");
  assert.ok(
    sent("save_settings").length > 0,
    "expected save_settings command to be invoked",
  );
  assert.equal(sent("save_settings")[0].settings.islandCorner, "bottomRight");

  // Escape closes popover and restores focus to trigger
  popover.el.fire("keydown", { key: "Escape" });
  assert.equal(popover.open, false);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement, trigger);
  assert.deepEqual(openEvents, [true, false]);

  // Actions fire cleanly
  popover.show(trigger);
  popover.el.querySelector('[data-action="painel"]').fire("click");
  assert.equal(painelCount, 1);
  assert.equal(popover.open, false);

  popover.show(trigger);
  popover.el.querySelector('[data-action="wardrobe"]').fire("click");
  assert.equal(wardrobeCount, 1);

  popover.show(trigger);
  popover.el.querySelector('[data-action="desktop"]').fire("click");
  assert.equal(desktopCount, 1);
});

test("CompanionActionPopover in Desktop mode supports poke, home, wardrobe, 4-way nudge, and corners", () => {
  let pokes = 0;
  let homes = 0;
  let wardrobes = 0;
  const nudges = [];
  const corners = [];

  const trigger = h("button", { type: "button" });
  const popover = new CompanionActionPopover({
    label: "Ações do Lumen",
    variant: "desktop",
    actions: [
      {
        id: "poke",
        label: "Cutucar",
        icon: "poke",
        closeOnSelect: false,
        onSelect: () => pokes++,
      },
      {
        id: "home",
        label: "Voltar para a Ilha",
        icon: "returnHome",
        onSelect: () => homes++,
      },
      {
        id: "wardrobe",
        label: "Guarda-roupa",
        icon: "wardrobe",
        onSelect: () => wardrobes++,
      },
    ],
    nudge: { onNudge: (dir) => nudges.push(dir) },
    desktopCorners: { onSelect: (c) => corners.push(c) },
  });
  document.body.append(trigger, popover.el);

  popover.show(trigger);
  popover.el.querySelector('[data-action="poke"]').fire("click");
  assert.equal(pokes, 1);
  assert.equal(
    popover.open,
    true,
    "Cutucar keeps popover open for repeat pokes",
  );

  for (const dir of ["up", "left", "down", "right"]) {
    popover.el.querySelector(`[data-nudge="${dir}"]`).fire("click");
  }
  assert.deepEqual(nudges, ["up", "left", "down", "right"]);

  for (const c of ["topLeft", "topRight", "bottomLeft", "bottomRight"]) {
    popover.el.querySelector(`[data-desktop-corner="${c}"]`).fire("click");
  }
  assert.deepEqual(corners, [
    "topLeft",
    "topRight",
    "bottomLeft",
    "bottomRight",
  ]);

  popover.el.querySelector('[data-action="home"]').fire("click");
  assert.equal(homes, 1);
  assert.equal(popover.open, false);

  popover.show(trigger);
  popover.el.querySelector('[data-action="wardrobe"]').fire("click");
  assert.equal(wardrobes, 1);
});

test("CompanionActionPopover isolates inertTargets, wraps Tab, dismisses via scrim click, and restores inert and focus", () => {
  const stage = h("div", { class: "stage" });
  const bgSibling = h(
    "div",
    { class: "bg-sibling" },
    h("button", { type: "button", text: "Behind" }),
  );
  const trigger = h("button", {
    type: "button",
    "aria-haspopup": "dialog",
    "aria-expanded": "false",
  });
  bgSibling.append(trigger);

  const popover = new CompanionActionPopover({
    label: "Ações do Lumen",
    variant: "desktop",
    actions: [
      { id: "poke", label: "Cutucar", icon: "poke", onSelect: () => {} },
      { id: "home", label: "Voltar", icon: "returnHome", onSelect: () => {} },
    ],
    getInertTargets: () => [bgSibling],
  });
  stage.append(popover.el, bgSibling);
  document.body.append(stage);

  trigger.focus();
  popover.show(trigger);
  assert.equal(popover.open, true);
  assert.equal(bgSibling.hasAttribute("inert"), true);
  assert.equal(bgSibling.getAttribute("aria-hidden"), "true");
  const scrim = stage.querySelector(".companion-popover-scrim");
  assert.ok(scrim, "non-inert backdrop scrim is mounted while open");
  assert.equal(scrim.hasAttribute("inert"), false);

  // Tab wraps inside popover
  const btns = popover.el.querySelectorAll("button");
  const last = btns[btns.length - 1];
  last.focus();
  last.fire("keydown", { key: "Tab", shiftKey: false, bubbles: true });
  assert.equal(document.activeElement, btns[0]);

  // Clicking backdrop scrim dismisses popover and restores inert targets
  scrim.fire("pointerdown");
  assert.equal(popover.open, false);
  assert.equal(stage.querySelector(".companion-popover-scrim"), null);
  assert.equal(bgSibling.hasAttribute("inert"), false);
  assert.equal(bgSibling.getAttribute("aria-hidden"), null);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");

  // Reopen and close via Escape -> restores inert AND restores focus to trigger
  popover.show(trigger);
  assert.equal(bgSibling.hasAttribute("inert"), true);
  popover.el.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(popover.open, false);
  assert.equal(bgSibling.hasAttribute("inert"), false);
  assert.equal(bgSibling.getAttribute("aria-hidden"), null);
  assert.equal(document.activeElement, trigger);
});

test("togglePainel global and in-island shortcuts invoke host.togglePainel", () => {
  const action = islandKeyAction(
    {
      key: "b",
      code: "KeyB",
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
      metaKey: false,
    },
    { view: "overview", inTextField: false },
  );
  assert.deepEqual(action, { kind: "togglePainel" });

  let toggled = 0;
  let alerted = 0;
  const host = {
    alert: () => {
      alerted++;
      State.mode = "expanded";
    },
    setView: () => {},
    collapse: () => {},
    emote: () => {},
    setPinned: () => {},
    takeKeyboard: () => {},
    wardrobeAnywhere: () => {},
    canLeaveIsland: () => true,
    flyOutOrHome: () => {},
    togglePainel: () => toggled++,
    viewCommand: () => {},
  };

  State.mode = "compact";
  runGlobalShortcut(host, "togglePainel", () => {});
  assert.equal(alerted, 1);
  assert.equal(toggled, 1);

  runIslandKey(host, { kind: "togglePainel" });
  assert.equal(toggled, 2);
});

test("buildWardrobe (compass-details) renders <canvas role='img'> with localized aria-label", (ctx) => {
  ctx.after(() => setLanguage("en"));
  setLanguage("en");

  const proto = Object.getPrototypeOf(h("canvas"));
  const hadGetContext = "getContext" in proto;
  if (!hadGetContext) proto.getContext = () => null;
  ctx.after(() => {
    if (!hadGetContext) delete proto.getContext;
  });

  const view = buildCompassDetails({});
  const canvas = view.el.find("CANVAS")[0];
  assert.ok(canvas, "compass details view should render a canvas");
  assert.equal(canvas.getAttribute("role"), "img");
  assert.equal(canvas.getAttribute("aria-label"), "Lumen compass");

  const heading = view.el.find("STRONG")[0];
  const desc = view.el.find("SPAN")[0];
  assert.equal(heading.textContent, "Paper compass");
  assert.equal(
    desc.textContent,
    "Indigo, sand, and terracotta guide Lumen sessions.",
  );

  setLanguage("pt-BR");
  assert.equal(canvas.getAttribute("aria-label"), "Bússola do Lumen");
  assert.equal(heading.textContent, "Bússola de papel");
  assert.equal(
    desc.textContent,
    "Índigo, areia e terracota orientam as sessões do Lumen.",
  );

  setLanguage("es");
  assert.equal(canvas.getAttribute("aria-label"), "Brújula de Lumen");
  assert.equal(heading.textContent, "Brújula de papel");
  assert.equal(
    desc.textContent,
    "Índigo, arena y terracota guían las sesiones de Lumen.",
  );
});

test("buildWardrobe (compass-details) clears the 160x160 canvas before every drawCompass call", (ctx) => {
  const ops = [];
  const fakeCtx = {
    clearRect: (...args) => ops.push(["clearRect", ...args]),
    save: () => ops.push(["save"]),
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    beginPath: () => {},
    closePath: () => {},
    arc: () => {},
    moveTo: () => {},
    lineTo: () => {},
    fill: () => {},
    stroke: () => {},
    globalAlpha: 1,
    shadowColor: "",
    shadowBlur: 0,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
  };

  const proto = Object.getPrototypeOf(h("canvas"));
  const hadGetContext = "getContext" in proto;
  const origGetContext = proto.getContext;
  proto.getContext = () => fakeCtx;
  ctx.after(() => {
    if (hadGetContext) proto.getContext = origGetContext;
    else delete proto.getContext;
  });

  const view = buildCompassDetails({});
  const canvas = view.el.find("CANVAS")[0];
  canvas.width = 160;
  canvas.height = 160;

  view.sync();
  view.sync();
  view.sync();

  const clears = ops.filter(([op]) => op === "clearRect");
  const saves = ops.filter(([op]) => op === "save");
  assert.equal(clears.length, 3, "clearRect called on every sync()");
  assert.equal(saves.length, 3, "drawCompass called on every sync()");
  assert.deepEqual(ops, [
    ["clearRect", 0, 0, 160, 160],
    ["save"],
    ["clearRect", 0, 0, 160, 160],
    ["save"],
    ["clearRect", 0, 0, 160, 160],
    ["save"],
  ]);
});

test("CompassEngine has no dead outfit state or animation methods", async () => {
  const { BotEngine } = await import("../src/lumen/compass-engine.ts");
  const engine = new BotEngine();
  assert.equal("setOutfit" in engine, false);
  assert.equal("outfit" in engine, false);
  assert.equal("outfitTarget" in engine, false);
  assert.equal("outfitPresence" in engine, false);
  engine.setState("idle", true);
  assert.equal(engine.busy, false);
});

test("CompanionActionPopover relabels controls live on setLanguage()", (ctx) => {
  ctx.after(() => setLanguage("en"));
  setLanguage("en");

  const popover = new CompanionActionPopover({
    title: tl("Lumen actions"),
    variant: "island",
    actions: [
      {
        id: "desktop",
        label: tl("Send to desktop"),
        icon: "desktop",
        onSelect: () => {},
      },
    ],
    islandPosition: {
      getCorner: () => "top",
      onSelect: () => {},
    },
    nudge: { onNudge: () => {} },
    desktopCorners: { onSelect: () => {} },
  });
  document.body.append(popover.el);
  ctx.after(() => popover.el.remove());

  const desktopLabel = () =>
    popover.el
      .querySelector('[data-action="desktop"]')
      .querySelector(".companion-popover-label").textContent;

  assert.equal(popover.el.getAttribute("aria-label"), "Lumen actions");
  assert.equal(
    popover.el.querySelector(".companion-popover-title").textContent,
    "Lumen actions",
  );
  assert.equal(desktopLabel(), "Send to desktop");
  assert.equal(
    popover.el
      .querySelector('[data-corner="bottomRight"]')
      .getAttribute("title"),
    "Bottom right",
  );
  assert.equal(
    popover.el.querySelector('[data-nudge="left"]').getAttribute("aria-label"),
    "Move left",
  );
  assert.equal(
    popover.el.querySelector('[data-desktop-corner="topLeft"]').textContent,
    "Top L",
  );

  // Update action label with a live Msg and switch locale
  popover.updateAction("desktop", { label: tl("Return to Island") });
  assert.equal(desktopLabel(), "Return to Island");

  setLanguage("pt-BR");
  assert.equal(popover.el.getAttribute("aria-label"), "Ações do Lumen");
  assert.equal(
    popover.el.querySelector(".companion-popover-title").textContent,
    "Ações do Lumen",
  );
  assert.equal(desktopLabel(), "Voltar para a Ilha");
  assert.equal(
    popover.el
      .querySelector('[data-corner="bottomRight"]')
      .getAttribute("title"),
    "Inferior direito",
  );
  assert.equal(
    popover.el.querySelector('[data-nudge="left"]').getAttribute("aria-label"),
    "Mover para esquerda",
  );
  assert.equal(
    popover.el.querySelector('[data-desktop-corner="topLeft"]').textContent,
    "Sup. esq.",
  );
});

test("DesktopMochi syncs document lang via Bridge.boot()/settings-changed and updates #desktop-companion-btn aria-label on state and sleep changes", async (ctx) => {
  ctx.after(() => setLanguage("en"));
  setLanguage("en");
  resetCalls();

  const origDocEl = document.documentElement;
  const origDocAdd = document.addEventListener;
  const origWinAdd = window.addEventListener;
  const origSetTimeout = window.setTimeout;
  const origClearTimeout = window.clearTimeout;
  document.documentElement = { lang: "pt-BR", dataset: {} };
  document.addEventListener = () => {};
  window.addEventListener = () => {};
  window.setTimeout = setTimeout;
  window.clearTimeout = clearTimeout;
  ctx.after(() => {
    document.documentElement = origDocEl;
    document.addEventListener = origDocAdd;
    window.addEventListener = origWinAdd;
    window.setTimeout = origSetTimeout;
    window.clearTimeout = origClearTimeout;
  });

  const origInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "boot") return { settings: { language: "fr" } };
    if (cmd === "desktop_info") return { mode: "window" };
    return origInvoke(cmd, args);
  };
  ctx.after(() => {
    internals.invoke = origInvoke;
  });

  const canvas = h("canvas", { id: "compass" });
  const mochi = new DesktopMochi(canvas);
  const stage = document.body.children[document.body.children.length - 1];
  ctx.after(() => {
    emit(DESKTOP_EVENTS.visible, false);
    stage?.remove?.();
  });

  const btn = stage.querySelector("#desktop-companion-btn");
  assert.ok(btn, "#desktop-companion-btn should exist");
  assert.equal(btn.getAttribute("aria-label"), "Lumen compass: Idle");
  assert.equal(btn.getAttribute("title"), "Lumen on desktop");

  await mochi.start();
  assert.equal(document.documentElement.lang, "fr");
  assert.equal(
    btn.getAttribute("aria-label"),
    `${t("Lumen compass")}: ${t("Idle")}`,
  );

  emit("settings-changed", { language: "pt-BR" });
  assert.equal(document.documentElement.lang, "pt-BR");
  assert.equal(btn.getAttribute("aria-label"), "Bússola do Lumen: Parado");
  assert.equal(btn.getAttribute("title"), "Lumen na área de trabalho");

  emit(DESKTOP_EVENTS.visible, true);
  emit(DESKTOP_EVENTS.state, {
    state: "working",
    outfit: "none",
    soundEnabled: false,
    soundVolume: 0,
    moodTarget: CALM,
    paused: false,
    dancing: false,
  });
  assert.equal(btn.getAttribute("aria-label"), "Bússola do Lumen: Trabalhando");

  emit(DESKTOP_EVENTS.state, {
    state: "idle",
    outfit: "none",
    soundEnabled: false,
    soundVolume: 0,
    moodTarget: CALM,
    paused: true,
    dancing: false,
  });
  assert.equal(btn.getAttribute("aria-label"), "Bússola do Lumen: Dormindo");

  emit(DESKTOP_EVENTS.state, {
    state: "approval",
    outfit: "none",
    soundEnabled: false,
    soundVolume: 0,
    moodTarget: CALM,
    paused: false,
    dancing: false,
  });
  assert.equal(
    btn.getAttribute("aria-label"),
    "Bússola do Lumen: Esperando sua aprovação",
  );

  setLanguage("en");
  assert.equal(
    btn.getAttribute("aria-label"),
    "Lumen compass: Waiting for your approval",
  );
});

test("DesktopMochi cancels pending animation frames on hide and avoids duplicate render loops", async (ctx) => {
  ctx.after(() => setLanguage("en"));
  setLanguage("en");
  resetCalls();

  const origDocEl = document.documentElement;
  const origDocAdd = document.addEventListener;
  const origWinAdd = window.addEventListener;
  const origSetTimeout = window.setTimeout;
  const origClearTimeout = window.clearTimeout;
  const origRaf = window.requestAnimationFrame;
  const origCancelRaf = window.cancelAnimationFrame;

  let nextTimerId = 1;
  const timers = new Map();
  let nextRafId = 1;
  const rafs = new Map();
  const canceledRafs = [];

  document.documentElement = { lang: "en", dataset: {} };
  document.addEventListener = () => {};
  window.addEventListener = () => {};
  window.setTimeout = (fn) => {
    const id = nextTimerId++;
    timers.set(id, fn);
    return id;
  };
  window.clearTimeout = (id) => {
    timers.delete(id);
  };
  window.requestAnimationFrame = (fn) => {
    const id = nextRafId++;
    rafs.set(id, fn);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    canceledRafs.push(id);
    rafs.delete(id);
  };

  ctx.after(() => {
    document.documentElement = origDocEl;
    document.addEventListener = origDocAdd;
    window.addEventListener = origWinAdd;
    window.setTimeout = origSetTimeout;
    window.clearTimeout = origClearTimeout;
    window.requestAnimationFrame = origRaf;
    window.cancelAnimationFrame = origCancelRaf;
  });

  const origInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "boot") return { settings: { language: "en" } };
    if (cmd === "desktop_info") return { mode: "window" };
    return origInvoke(cmd, args);
  };
  ctx.after(() => {
    internals.invoke = origInvoke;
  });

  const canvas = h("canvas", { id: "compass" });
  canvas.getContext = () => null;
  const mochi = new DesktopMochi(canvas);
  const stage = document.body.children[document.body.children.length - 1];
  ctx.after(() => {
    emit(DESKTOP_EVENTS.visible, false);
    stage?.remove?.();
  });

  await mochi.start();

  // Showing the desktop companion schedules one timeout.
  emit(DESKTOP_EVENTS.visible, true);
  assert.equal(timers.size, 1);
  assert.equal(rafs.size, 0);

  // Firing the timeout while awake queues one requestAnimationFrame.
  const [[firstTimerId, firstTimerFn]] = [...timers.entries()];
  timers.delete(firstTimerId);
  firstTimerFn();
  assert.equal(timers.size, 0);
  assert.equal(rafs.size, 1);

  // Additional schedule triggers while a frame is pending must not queue another timer or frame.
  emit(DESKTOP_EVENTS.cursor, { x: 60, y: 60 });
  assert.equal(timers.size, 0);
  assert.equal(rafs.size, 1);

  // Hiding cancels the pending animation frame.
  const [[pendingRafId]] = [...rafs.entries()];
  emit(DESKTOP_EVENTS.visible, false);
  assert.deepEqual(canceledRafs, [pendingRafId]);
  assert.equal(rafs.size, 0);
  assert.equal(timers.size, 0);

  // Showing again starts a single render loop rather than duplicating callbacks.
  emit(DESKTOP_EVENTS.visible, true);
  assert.equal(timers.size, 1);
  assert.equal(rafs.size, 0);

  const [[secondTimerId, secondTimerFn]] = [...timers.entries()];
  timers.delete(secondTimerId);
  secondTimerFn();
  assert.equal(timers.size, 0);
  assert.equal(rafs.size, 1);

  // Running the active frame clears the RAF handle and schedules exactly one next timeout.
  const [[activeRafId, activeRafFn]] = [...rafs.entries()];
  rafs.delete(activeRafId);
  activeRafFn(performance.now() + 34);
  assert.equal(rafs.size, 0);
  assert.equal(timers.size, 1);
});

test("companion-popover.css leaves island vertical placement to menuFit and keeps desktop variant untouched", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const cssPath = fileURLToPath(
    new URL("../src/views/companion-popover.css", import.meta.url),
  );
  const css = readFileSync(cssPath, "utf8");

  assert.match(
    css,
    /\.companion-popover--island\s*\{[^}]*top:\s*40px;[^}]*right:\s*12px;[^}]*width:\s*256px;/,
    ".companion-popover--island should keep default top/right/width",
  );
  assert.doesNotMatch(
    css,
    /#island\[data-edge=/,
    "static #island[data-edge=...] overrides must not fight menuFit vertical placement",
  );
  assert.match(
    css,
    /\.companion-popover--desktop\s*\{[^}]*width:\s*214px;/,
    ".companion-popover--desktop variant must remain unchanged",
  );
});

test("CompanionActionPopover 3x3 island position grid selects all eight dock corners while staying open", () => {
  let currentCorner = "top";
  const selected = [];
  const trigger = h("button", { type: "button" });
  const popover = new CompanionActionPopover({
    label: "Ações do Lumen",
    title: "Ações do Lumen",
    variant: "island",
    actions: [
      {
        id: "painel",
        label: "Painel grande",
        icon: "expand",
        onSelect: () => {},
      },
    ],
    islandPosition: {
      getCorner: () => currentCorner,
      onSelect: (corner) => {
        currentCorner = corner;
        selected.push(corner);
      },
    },
  });
  document.body.append(trigger, popover.el);

  popover.show(trigger);
  const expectedCorners = [
    "topLeft",
    "top",
    "topRight",
    "left@0.5",
    "right@0.5",
    "bottomLeft",
    "bottom@0.5",
    "bottomRight",
  ];
  for (const corner of expectedCorners) {
    const btn = popover.el.querySelector(`[data-corner="${corner}"]`);
    assert.ok(btn, `expected button for corner ${corner}`);
    btn.fire("click");
    assert.equal(
      popover.open,
      true,
      `popover stays open after selecting ${corner}`,
    );
    assert.equal(btn.getAttribute("aria-pressed"), "true");
  }
  assert.deepEqual(selected, expectedCorners);
  popover.close(false);
  trigger.remove();
  popover.el.remove();
});
