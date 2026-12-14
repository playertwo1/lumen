// Tests for shared companion button primitive (views/dom.ts),
// CompanionActionPopover (views/companion-popover.ts), header Painel grande /
// companion menu controls (views/views.ts), and togglePainel shortcuts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls, sent } from "./tauri.mjs";

installFakeDom();
window.__TAURI_INTERNALS__ = internals;

const { companionButton, h } = await import("../src/views/dom.ts");
const { CompanionActionPopover } = await import(
  "../src/views/companion-popover.ts"
);
const { buildHeader } = await import("../src/views/views.ts");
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

test("buildHeader exposes Painel grande and companion menu buttons with .hit-target", () => {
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

  const painelBtn = header.el.querySelector(".header-painel-btn");
  assert.ok(painelBtn, "Painel grande button should exist in header");
  assert.equal(painelBtn.tagName, "BUTTON");
  assert.equal(painelBtn.getAttribute("type"), "button");
  assert.equal(painelBtn.getAttribute("aria-label"), "Painel grande");
  assert.ok(painelBtn.classList.contains("hit-target"));
  painelBtn.fire("click");
  assert.equal(toggledPainel, 1);

  const menuBtn = header.el.querySelector(".header-companion-menu-btn");
  assert.ok(menuBtn, "Companion menu trigger button should exist in header");
  assert.equal(menuBtn.tagName, "BUTTON");
  assert.equal(menuBtn.getAttribute("type"), "button");
  assert.equal(menuBtn.getAttribute("aria-haspopup"), "dialog");
  assert.equal(menuBtn.getAttribute("aria-expanded"), "false");
  assert.ok(menuBtn.classList.contains("hit-target"));
  menuBtn.fire("click");
  assert.equal(menuTrigger, menuBtn);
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

  // Click "Inferior direito" corner preset
  const bottomRight = popover.el.querySelector('[data-corner="bottomRight"]');
  assert.ok(bottomRight);
  assert.equal(bottomRight.getAttribute("aria-label"), "Inferior direito");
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
