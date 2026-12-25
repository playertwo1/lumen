// Exercise the real pill entry point through the existing DOM and Tauri fakes.
// Native window positioning and the Windows startup flash need a real desktop.
import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";
import { setReducedMotion } from "../src/core/motion.ts";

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

const idle = {
  phase: "idle",
  edge: "bottom",
  key: "right_ctrl",
  noteStartedAt: null,
  announcement: null,
  enabled: false,
  voice: null,
};
const invoke = internals.invoke;
let root;
let loads = 0;
let docListeners;

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const dom = installFakeDom();
  root = dom.root();
  root.querySelectorAll = (selector) => root.find(selector);
  document.getElementById = (id) => (id === "pill" ? root : null);
  docListeners = new Map();
  document.addEventListener = (type, fn) => {
    const list = docListeners.get(type) ?? [];
    list.push(fn);
    docListeners.set(type, list);
  };
  document.documentElement = { dataset: {} };
  const createElement = document.createElement;
  document.createElement = (tag) => {
    const element = createElement(tag);
    if (tag === "canvas")
      element.getContext = () => ({
        measureText: (text) => ({ width: text.length * 7 }),
      });
    return element;
  };
  // Painting is outside this test: keep animation frames queued, like a webview
  // awaiting its next frame, rather than recursing through the animation loop.
  globalThis.requestAnimationFrame = () => 1;
  window.innerWidth = 320;
  window.innerHeight = 120;
  calls.length = 0;
});

afterEach(() => {
  mock.timers.runAll();
  mock.timers.reset();
});

async function boot(context, state = idle, language = "en") {
  context.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "boot") return { settings: { language } };
    if (cmd === "flow_status") return { platform: "windows" };
    if (cmd === "pill_state") return { ...state };
    return invoke(cmd, args);
  });
  // Each boot gets fresh entry-point state; the shared bridge remains real.
  const url = new URL("../src/pill/main.ts", import.meta.url);
  url.searchParams.set("boot", String(++loads));
  await import(url.href);
  await new Promise((resolve) => setImmediate(resolve));
}

function hidden() {
  assert.equal(root.style.display, "none");
  assert.equal(root.children.length, 0);
  assert.deepEqual(sent("pill_hot").at(-1), { rects: [] });
}

function shown() {
  assert.notEqual(root.style.display, "none");
  assert.equal(root.find(".capsule").length, 1);
  mock.timers.tick(420);
  assert.ok(sent("pill_hot").at(-1).rects.length > 0);
}

test("a disabled idle pill starts without content or clickable areas", async (context) => {
  await boot(context);
  hidden();
  assert.ok(sent("pill_hot").every(({ rects }) => rects.length === 0));
});

test("a pill enabled at startup renders and reports its clickable area", async (context) => {
  await boot(context, { ...idle, enabled: true });
  shown();
});

test("an active dictation is visible at startup even when the preference is off", async (context) => {
  await boot(context, { ...idle, phase: "thinking" });
  shown();
});

test("enabling, disabling and enabling again restores the pill", async (context) => {
  await boot(context);
  emit("pill-state", { ...idle, enabled: true });
  shown();
  emit("pill-state", { ...idle });
  hidden();
  emit("pill-state", { ...idle, enabled: true });
  shown();
});

test("active dictation phases remain visible while the preference is off", async (context) => {
  await boot(context);
  for (const phase of [
    "listening",
    "locked",
    "thinking",
    "copied",
    "failed",
    "clipboardFailed",
    "pastedAgain",
  ]) {
    emit("pill-state", { ...idle, phase });
    shown();
    emit("pill-state", { ...idle });
    hidden();
  }
});

test("a recording, announcement or voice session keeps the disabled pill visible", async (context) => {
  await boot(context);
  for (const activity of [
    { noteStartedAt: Date.now() - 1000 },
    {
      announcement: {
        id: 1,
        icon: "check",
        tint: "green",
        text: "Test announcement",
      },
    },
    { voice: { phase: "listening", heard: "", answer: "" } },
  ]) {
    emit("pill-state", { ...idle, ...activity });
    shown();
    emit("pill-state", { ...idle });
    hidden();
  }
});

test("hiding the pill clears hitboxes even when old reporting timers fire", async (context) => {
  await boot(context, { ...idle, enabled: true });
  emit("pill-visible", false);
  hidden();
  calls.length = 0;
  mock.timers.tick(420);
  assert.ok(sent("pill_hot").length > 0, "the pending reporting timers ran");
  assert.ok(sent("pill_hot").every(({ rects }) => rects.length === 0));
  emit("pill-bands", [0.5, 0.2]);
  hidden();
  emit("settings-changed", { language: "en" });
  hidden();
  emit("pill-visible", true);
  shown();
});

test("the live preview updates inside the real pill without acquiring a hitbox", async (context) => {
  await boot(context, { ...idle, phase: "listening" });
  shown();
  const count = sent("pill_hot").at(-1).rects.length;
  emit("pill-state", {
    ...idle,
    phase: "listening",
    livePreview: { confirmed: "A reunião", provisional: " mudou" },
  });
  assert.equal(root.find(".confirmed")[0].textContent, "A reunião");
  assert.match(root.find(".provisional")[0].textContent, /mudou/);
  shown();
  assert.equal(sent("pill_hot").at(-1).rects.length, count);
  emit("pill-state", { ...idle, phase: "thinking" });
  assert.equal(root.find(".live-preview").length, 0);
  emit("pill-state", { ...idle, phase: "listening" });
  assert.equal(root.find(".live-preview").length, 0);
});

test("each chosen bird shows while dictating even with live text off and without extra hitboxes", async (context) => {
  await boot(context, { ...idle, phase: "listening" });
  shown();
  const count = sent("pill_hot").at(-1).rects.length;
  for (const mascot of ["caninde", "azul", "vermelha", "de_lear", "maracana"]) {
    emit("pill-state", { ...idle, phase: "locked", mascot });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(root.find(".pill-mascot")[0].dataset.mascot, mascot);
    assert.equal(root.find(".live-preview").length, 0);
    mock.timers.tick(420);
    assert.equal(sent("pill_hot").at(-1).rects.length, count);
  }
  emit("pill-state", {
    ...idle,
    phase: "listening",
    mascot: "caninde",
    livePreview: { confirmed: "Olá", provisional: "mundo" },
  });
  assert.equal(root.find(".pill-mascot").length, 1);
  assert.equal(root.find(".live-preview").length, 1);
  emit("pill-state", { ...idle, phase: "thinking", mascot: "caninde" });
  assert.equal(root.find(".pill-mascot").length, 1);
  assert.equal(root.find(".pill-mascot")[0].dataset.frameKind, "flight");
  for (const mascot of ["none", "unknown"]) {
    emit("pill-state", { ...idle, phase: "listening", mascot });
    assert.equal(root.find(".pill-mascot").length, 0);
  }
  emit("pill-state", {
    ...idle,
    phase: "listening",
    mascot: "azul",
    edge: "hidden",
  });
  hidden();
});

function assertAllButtonsAccessible(container, label) {
  const buttons = container.querySelectorAll("button");
  assert.ok(buttons.length > 0, `expected at least one button in ${label}`);
  for (const btn of buttons) {
    assert.equal(
      btn.getAttribute("type"),
      "button",
      `button in ${label} must have type="button"`,
    );
    const name =
      (btn.getAttribute("aria-label") ?? "").trim() ||
      (btn.textContent ?? "").trim();
    assert.ok(
      name.length > 0,
      `button in ${label} must have a non-empty accessible name`,
    );
  }
}

test("every rendered button across resting, toolbar, commands, edge menu, note, hands-free, announcement, and voice states has type='button' and an accessible name", async (context) => {
  const originalInvoke = internals.invoke;
  await boot(context, { ...idle, enabled: true });
  context.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "mochi_buttons") {
      return [
        {
          id: "vol-up",
          icon: "volumeUp",
          label: "Volume up",
          available: true,
          reason: null,
        },
        {
          id: "media-next",
          icon: "next",
          label: "Next track",
          available: false,
          reason: "No media playing",
        },
      ];
    }
    return originalInvoke(cmd, args);
  });

  // Resting pill trigger
  const trigger = root.querySelector("#pill-trigger");
  assert.ok(trigger, "resting pill renders a focusable trigger button");
  assert.equal(trigger.tagName, "BUTTON");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assertAllButtonsAccessible(root, "resting");

  // Expanded toolbar via pill-focus
  emit("pill-focus", true);
  assertAllButtonsAccessible(root, "toolbar");
  const toolbar = root.querySelector('[role="toolbar"]');
  assert.ok(toolbar, "expanded capsule exposes role=toolbar");
  assert.equal(toolbar.getAttribute("aria-orientation"), "horizontal");
  assert.ok((toolbar.getAttribute("aria-label") ?? "").length > 0);

  // Commands submenu (including disabled command with aria-description)
  root.querySelector("#pill-btn-commands").fire("click");
  await new Promise((resolve) => setImmediate(resolve));
  assertAllButtonsAccessible(root, "commands");
  const disabledCmd = root.querySelector("#pill-cmd-media-next");
  assert.ok(disabledCmd);
  assert.equal(disabledCmd.getAttribute("aria-disabled"), "true");
  assert.equal(
    disabledCmd.getAttribute("aria-description"),
    "No media playing",
  );

  // Back to toolbar, then Move pill edge menu
  root.querySelector("#pill-btn-back").fire("click");
  root.querySelector("#pill-btn-move").fire("click");
  assertAllButtonsAccessible(root, "edgeMenu");

  // Hands-free state
  emit("pill-state", { ...idle, enabled: true, phase: "locked" });
  assertAllButtonsAccessible(root, "handsFree");

  // Note recording state
  emit("pill-state", {
    ...idle,
    enabled: true,
    noteStartedAt: Date.now() - 5000,
  });
  assertAllButtonsAccessible(root, "note");

  // Announcement with action + close buttons
  emit("pill-state", {
    ...idle,
    enabled: true,
    announcement: {
      id: 7,
      icon: "check",
      tint: "green",
      text: "Ready",
      action: "Open",
    },
  });
  assertAllButtonsAccessible(root, "announcement");

  // Voice bubble with Stop button
  emit("pill-state", {
    ...idle,
    enabled: true,
    voice: { phase: "listening", heard: "Hi", answer: "" },
  });
  assertAllButtonsAccessible(root, "voice");
});

test("keyboard navigation, roving tabindex, focus preservation across render(), and on-demand focus handoff work on horizontal and vertical edges", async (context) => {
  await boot(context, { ...idle, enabled: true, edge: "bottom" });

  // Focus shortcut activates pill, expands toolbar, focuses first action button
  emit("pill-focus", true);
  assert.deepEqual(sent("pill_focus").at(-1), {
    focused: true,
    restorePrior: true,
  });
  const dictateBtn = root.querySelector("#pill-btn-dictate");
  assert.equal(document.activeElement, dictateBtn);

  // ArrowRight moves to Record a call
  dictateBtn.fire("keydown", { key: "ArrowRight", bubbles: true });
  const noteBtn = root.querySelector("#pill-btn-note");
  assert.equal(document.activeElement, noteBtn);

  // State update triggering render() preserves focus on the same button ID
  emit("pill-state", { ...idle, enabled: true, edge: "bottom", micOpen: true });
  assert.equal(document.activeElement?.id, "pill-btn-note");

  // Switch to vertical edge: aria-orientation becomes vertical and ArrowDown navigates
  emit("pill-state", { ...idle, enabled: true, edge: "left", micOpen: true });
  const vToolbar = root.querySelector('[role="toolbar"]');
  assert.equal(vToolbar.getAttribute("aria-orientation"), "vertical");
  assert.equal(document.activeElement?.id, "pill-btn-note");
  document.activeElement.fire("keydown", { key: "ArrowDown", bubbles: true });
  assert.equal(document.activeElement?.id, "pill-btn-copy");
  document.activeElement.fire("keydown", { key: "ArrowDown", bubbles: true });
  assert.equal(document.activeElement?.id, "pill-btn-hub");

  // Running dictate releases focus (restoring prior window) and dispatches action
  document.activeElement.fire("keydown", { key: "Home", bubbles: true });
  assert.equal(document.activeElement?.id, "pill-btn-dictate");
  document.activeElement.fire("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent("pill_focus").at(-1), {
    focused: false,
    restorePrior: true,
  });
  assert.deepEqual(sent("pill_action").at(-1), {
    action: "dictate",
    id: null,
  });
});

test("tooltips comply with WCAG 1.4.13: shown on focusin and pointerenter, hoverable on .bubble, linked via aria-describedby, and dismissible on Escape without moving focus", async (context) => {
  await boot(context, { ...idle, enabled: true });
  emit("pill-focus", true);

  const dictateBtn = root.querySelector("#pill-btn-dictate");
  dictateBtn.fire("focusin");
  const tip = root.querySelector("#pill-tooltip");
  assert.ok(tip, "tooltip renders on focusin");
  assert.equal(tip.getAttribute("role"), "tooltip");
  assert.equal(dictateBtn.getAttribute("aria-describedby"), "pill-tooltip");

  // Hovering onto .bubble keeps the tooltip open even after pointerleave on button
  dictateBtn.fire("pointerenter");
  dictateBtn.fire("pointerleave");
  tip.fire("pointerenter");
  mock.timers.tick(200);
  assert.ok(
    root.querySelector("#pill-tooltip"),
    "tooltip stays visible while pointer is over .bubble",
  );

  // First Escape dismisses tooltip without moving focus or collapsing toolbar
  dictateBtn.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(root.querySelector("#pill-tooltip"), null);
  assert.equal(dictateBtn.getAttribute("aria-describedby"), null);
  assert.equal(document.activeElement, dictateBtn);
  assert.ok(root.querySelector('[role="toolbar"]'), "toolbar remains open");

  // Second Escape collapses toolbar and returns OS focus
  dictateBtn.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(root.querySelector('[role="toolbar"]'), null);
  assert.ok(root.querySelector("#pill-trigger"), "returns to resting pill");
  assert.deepEqual(sent("pill_focus").at(-1), {
    focused: false,
    restorePrior: true,
  });
});

test("Move pill edge menu repositions via pill_set_edge without dragging and announces the new edge", async (context) => {
  await boot(context, { ...idle, enabled: true, edge: "bottom" });
  emit("pill-focus", true);

  root.querySelector("#pill-btn-move").fire("click");
  for (const edge of [
    "bottom",
    "bottom-left",
    "bottom-right",
    "left",
    "right",
    "top",
  ]) {
    assert.ok(
      root.querySelector(`#pill-edge-${edge}`),
      `edge preset ${edge} should be rendered`,
    );
  }
  assert.equal(
    root.querySelector("#pill-edge-bottom").getAttribute("aria-pressed"),
    "true",
  );

  root.querySelector("#pill-edge-top").fire("click");
  assert.deepEqual(sent("pill_set_edge").at(-1), { edge: "top" });
  mock.timers.tick(60);
  const polite = document.body.querySelector('[data-live-region="polite"]');
  assert.ok(polite, "polite live region is mounted");
  assert.match(polite.textContent, /Top/i);
});

test("live preview stays visible during thinking with Transcrevendo label", async (context) => {
  await boot(context, {
    ...idle,
    phase: "thinking",
    livePreview: {
      confirmed: "Enviar o relatório atualizado",
      provisional: "",
    },
  });
  shown();
  assert.equal(root.find(".live-preview").length, 1);
  assert.equal(
    root.find(".live-preview-label")[0].textContent,
    "Transcrevendo",
  );
  assert.equal(
    root.find(".confirmed")[0].textContent,
    "Enviar o relatório atualizado",
  );
});

test("recovery banner renders with both actions even when live preview and mascot are active and registers its hitbox", async (context) => {
  await boot(context, { ...idle, phase: "listening" });
  shown();
  const baseRects = sent("pill_hot").at(-1).rects.length;
  emit("pill-state", {
    ...idle,
    phase: "listening",
    mascot: "caninde",
    livePreview: {
      confirmed: "Enviar o relatório atualizado",
      provisional: "",
    },
    announcement: {
      id: 42,
      icon: "error",
      tint: "#FF6B6B",
      text: "Não foi possível transcrever o áudio.",
      action: "Tentar de novo",
      actionId: "retryLast",
      secondaryAction: "Abrir ajustes",
      secondaryActionId: "openSettings",
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(root.find(".pill-mascot").length, 1);
  assert.equal(root.find(".live-preview").length, 1);
  assert.equal(root.find(".bubble").length, 1);
  mock.timers.tick(420);
  assert.ok(
    sent("pill_hot").at(-1).rects.length > baseRects,
    "banner rectangle is registered for mouse clicks",
  );

  const buttons = root.find(".act");
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].textContent, "Tentar de novo");
  assert.equal(buttons[1].textContent, "Abrir ajustes");

  calls.length = 0;
  buttons[0].fire("click");
  buttons[1].fire("click");
  root.find(".close")[0].fire("click");
  assert.deepEqual(sent("pill_action"), [
    { action: "announcement", id: 42 },
    { action: "announcementSecondary", id: 42 },
    { action: "dismiss", id: 42 },
  ]);
});

test("recovery banner supports pill-focus entry, arrow navigation, focus preservation across pill-state updates, and Escape dismissal", async (context) => {
  const recovery = {
    id: 55,
    icon: "error",
    tint: "#FF6B6B",
    text: "Não foi possível transcrever o áudio.",
    action: "Tentar de novo",
    actionId: "retryLast",
    secondaryAction: "Abrir ajustes",
    secondaryActionId: "openSettings",
  };
  await boot(context, { ...idle, enabled: true, announcement: recovery });

  // pill-focus enters the first active banner button and wires role=toolbar
  emit("pill-focus", true);
  const banner = root.find(".bubble")[0];
  assert.ok(banner, "recovery banner is mounted");
  assert.equal(banner.getAttribute("role"), "toolbar");
  assert.equal(banner.getAttribute("aria-orientation"), "horizontal");
  assert.equal(banner.getAttribute("aria-label"), recovery.text);
  assert.equal(
    root.children[0],
    banner,
    "banner precedes capsule in natural DOM order",
  );

  const actionBtn = root.querySelector("#pill-announce-action");
  const secondaryBtn = root.querySelector("#pill-announce-secondary");
  const closeBtn = root.querySelector("#pill-announce-close");
  assert.ok(actionBtn && secondaryBtn && closeBtn);
  assert.equal(document.activeElement, actionBtn);
  assert.equal(actionBtn.getAttribute("tabindex"), "0");
  assert.equal(secondaryBtn.getAttribute("tabindex"), "-1");
  assert.equal(closeBtn.getAttribute("tabindex"), "-1");

  // Horizontal arrow, End, Home navigation inside banner toolbar
  actionBtn.fire("keydown", { key: "ArrowRight", bubbles: true });
  assert.equal(document.activeElement, secondaryBtn);
  assert.equal(secondaryBtn.getAttribute("tabindex"), "0");
  assert.equal(actionBtn.getAttribute("tabindex"), "-1");

  secondaryBtn.fire("keydown", { key: "End", bubbles: true });
  assert.equal(document.activeElement, closeBtn);
  closeBtn.fire("keydown", { key: "ArrowLeft", bubbles: true });
  assert.equal(document.activeElement, secondaryBtn);

  // Unchanged banner stays mounted and keeps focus across pill-state updates
  emit("pill-state", {
    ...idle,
    enabled: true,
    phase: "listening",
    micOpen: true,
    mascot: "caninde",
    livePreview: { confirmed: "Teste", provisional: " ao vivo" },
    announcement: { ...recovery },
  });
  assert.equal(
    root.find(".bubble")[0],
    banner,
    "unchanged banner DOM node is preserved across renders",
  );
  assert.equal(root.children[0], banner);
  assert.equal(document.activeElement, secondaryBtn);
  assert.equal(document.activeElement?.id, "pill-announce-secondary");

  // Escape from the banner dismisses the announcement and releases focus
  calls.length = 0;
  secondaryBtn.fire("keydown", { key: "Escape", bubbles: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent("pill_action"), [{ action: "dismiss", id: 55 }]);
  assert.deepEqual(sent("pill_focus").at(-1), {
    focused: false,
    restorePrior: true,
  });

  // Escape from the capsule toolbar also dismisses an active announcement
  emit("pill-state", { ...idle, enabled: true, announcement: recovery });
  emit("pill-focus", true);
  const dictateBtn = root.querySelector("#pill-btn-dictate");
  assert.ok(dictateBtn);
  dictateBtn.focus();
  dictateBtn.fire("focusin");
  calls.length = 0;
  dictateBtn.fire("keydown", { key: "Escape", bubbles: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent("pill_action"), [{ action: "dismiss", id: 55 }]);
});

test("recovery banner handles close-only focus, replacement fallback, and clear fallback to capsule toolbar", async (context) => {
  // Close-only announcement: pill-focus lands on #pill-announce-close
  await boot(context, {
    ...idle,
    enabled: true,
    announcement: {
      id: 70,
      icon: "check",
      tint: "#4ADE80",
      text: "Copiado para a área de transferência.",
    },
  });
  emit("pill-focus", true);
  assert.equal(document.activeElement?.id, "pill-announce-close");

  // Upgrade to a two-action banner, move focus to secondary button
  emit("pill-state", {
    ...idle,
    enabled: true,
    announcement: {
      id: 71,
      icon: "error",
      tint: "#FF6B6B",
      text: "Falha temporária.",
      action: "Tentar de novo",
      secondaryAction: "Abrir ajustes",
    },
  });
  const sec = root.querySelector("#pill-announce-secondary");
  assert.ok(sec);
  sec.focus();
  sec.fire("focusin");
  assert.equal(document.activeElement?.id, "pill-announce-secondary");

  // Replacement announcement removes the focused secondary button -> falls back to first banner button
  emit("pill-state", {
    ...idle,
    enabled: true,
    announcement: {
      id: 72,
      icon: "error",
      tint: "#FF6B6B",
      text: "Nova falha.",
      action: "Tentar de novo",
    },
  });
  assert.equal(document.activeElement?.id, "pill-announce-action");

  // Clearing the banner while keyboardActive is true falls back to capsule toolbar first button
  emit("pill-state", {
    ...idle,
    enabled: true,
    announcement: null,
  });
  assert.equal(root.find(".bubble").length, 0);
  assert.equal(document.activeElement?.id, "pill-btn-dictate");
});

test("hovering the resting pill shows Copiar último ditado and dispatches copyLast", async (context) => {
  await boot(context, { ...idle, enabled: true });
  shown();
  const capsule = root.find(".capsule")[0];
  capsule.contains = (node) => node === capsule;
  for (const fn of docListeners.get("pointermove") ?? []) {
    fn({ target: capsule, clientX: 160, clientY: 110 });
  }
  const copyBtn = root
    .find(".pbtn")
    .find((b) => b.getAttribute("aria-label") === "Copiar último ditado");
  assert.ok(copyBtn, "Copiar último ditado button is present in hover toolbar");
  calls.length = 0;
  copyBtn.fire("click", { stopPropagation() {} });
  assert.deepEqual(sent("pill_action"), [{ action: "copyLast", id: null }]);
});

test("pointer clicking #pill-trigger opens the hover toolbar without stealing focus and collapses on pointer leave", async (context) => {
  await boot(context, { ...idle, enabled: true });
  shown();
  calls.length = 0;

  const trigger = root.querySelector("#pill-trigger");
  assert.ok(trigger, "resting pill renders #pill-trigger");
  trigger.fire("click", { detail: 1 });

  assert.ok(
    root.querySelector('[role="toolbar"]'),
    "pointer click opens the hover toolbar",
  );
  assert.deepEqual(sent("pill_hover"), [{ inside: true }]);
  assert.deepEqual(
    sent("pill_focus"),
    [],
    "pointer click must not request native pill focus",
  );

  // Pointer leaving collapses the toolbar back to resting after the grace timer.
  for (const fn of docListeners.get("pointerleave") ?? []) fn({});
  mock.timers.tick(250);
  assert.equal(root.querySelector('[role="toolbar"]'), null);
  assert.ok(root.querySelector("#pill-trigger"), "returns to resting pill");
  assert.deepEqual(sent("pill_hover").at(-1), { inside: false });
  assert.deepEqual(sent("pill_focus"), []);
});

test("keyboard activating #pill-trigger (detail === 0) enters keyboard mode and requests native pill focus", async (context) => {
  await boot(context, { ...idle, enabled: true });
  shown();
  calls.length = 0;

  const trigger = root.querySelector("#pill-trigger");
  assert.ok(trigger, "resting pill renders #pill-trigger");
  trigger.fire("click", { detail: 0 });

  assert.ok(root.querySelector('[role="toolbar"]'));
  assert.deepEqual(sent("pill_hover"), [{ inside: true }]);
  assert.deepEqual(sent("pill_focus"), [{ focused: true, restorePrior: true }]);
  assert.equal(document.activeElement?.id, "pill-btn-dictate");
});

test("runPillAction awaits pill_focus release before dispatching pill_action", async (context) => {
  await boot(context, { ...idle, enabled: true });
  emit("pill-focus", true);
  calls.length = 0;

  let releaseFocus;
  const focusDeferred = new Promise((resolve) => {
    releaseFocus = resolve;
  });
  const baseInvoke = internals.invoke;
  const order = [];
  context.mock.method(internals, "invoke", async (cmd, args) => {
    order.push(cmd);
    if (cmd === "pill_focus") {
      await focusDeferred;
      return;
    }
    return baseInvoke(cmd, args);
  });

  root.querySelector("#pill-btn-dictate").fire("click");
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(
    order,
    ["pill_hover", "pill_focus"],
    "pill_action must wait until pill_focus resolves",
  );
  assert.deepEqual(sent("pill_action"), []);

  releaseFocus();
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(order, ["pill_hover", "pill_focus", "pill_action"]);
  assert.deepEqual(sent("pill_action"), [{ action: "dictate", id: null }]);
});

test("pill-focus targets mode-appropriate controls in handsFree, note, and voice modes", async (context) => {
  await boot(context, { ...idle, enabled: true });

  // handsFree mode -> #pill-btn-finish, arrow keys move to #pill-btn-cancel, Escape releases focus
  emit("pill-state", { ...idle, enabled: true, phase: "locked" });
  emit("pill-focus", true);
  const finishBtn = root.querySelector("#pill-btn-finish");
  const cancelBtn = root.querySelector("#pill-btn-cancel");
  assert.ok(finishBtn && cancelBtn);
  assert.equal(document.activeElement, finishBtn);
  finishBtn.fire("keydown", { key: "ArrowLeft", bubbles: true });
  assert.equal(document.activeElement, cancelBtn);
  calls.length = 0;
  cancelBtn.fire("keydown", { key: "Escape", bubbles: true });
  assert.deepEqual(sent("pill_focus").at(-1), {
    focused: false,
    restorePrior: true,
  });

  // note mode -> #pill-btn-stop
  emit("pill-state", {
    ...idle,
    enabled: true,
    noteStartedAt: Date.now() - 2000,
  });
  emit("pill-focus", true);
  const noteStopBtn = root.querySelector("#pill-btn-stop");
  assert.ok(noteStopBtn);
  assert.equal(document.activeElement, noteStopBtn);
  noteStopBtn.fire("keydown", { key: "Escape", bubbles: true });
  assert.deepEqual(sent("pill_focus").at(-1), {
    focused: false,
    restorePrior: true,
  });

  // voice mode -> #pill-voice-stop
  emit("pill-state", {
    ...idle,
    enabled: true,
    voice: { phase: "listening", heard: "Que horas são?", answer: "" },
  });
  emit("pill-focus", true);
  const voiceStopBtn = root.querySelector("#pill-voice-stop");
  assert.ok(voiceStopBtn);
  assert.equal(document.activeElement, voiceStopBtn);
});

test("streaming voice pill-state updates keep #pill-voice-stop mounted and focused, and Escape stops voice and releases focus", async (context) => {
  await boot(context, {
    ...idle,
    enabled: true,
    voice: { phase: "listening", heard: "", answer: "" },
  });

  emit("pill-focus", true);
  const voiceBubble = root.querySelector(".bubble.voice");
  const stopBtn = root.querySelector("#pill-voice-stop");
  assert.ok(voiceBubble && stopBtn);
  assert.equal(voiceBubble.getAttribute("role"), "toolbar");
  assert.equal(document.activeElement, stopBtn);
  assert.equal(voiceBubble.querySelector(".heard")?.textContent, "Listening…");

  // Stream heard + answer chunks across multiple pill-state events
  emit("pill-state", {
    ...idle,
    enabled: true,
    voice: { phase: "thinking", heard: "Resuma o dia", answer: "" },
  });
  assert.equal(root.querySelector(".bubble.voice"), voiceBubble);
  assert.equal(root.querySelector("#pill-voice-stop"), stopBtn);
  assert.equal(document.activeElement, stopBtn);
  assert.equal(
    voiceBubble.querySelector(".heard")?.textContent,
    "Resuma o dia",
  );
  assert.equal(voiceBubble.querySelector(".answer"), null);

  emit("pill-state", {
    ...idle,
    enabled: true,
    voice: { phase: "speaking", heard: "Resuma o dia", answer: "Você tem" },
  });
  assert.equal(root.querySelector(".bubble.voice"), voiceBubble);
  assert.equal(root.querySelector("#pill-voice-stop"), stopBtn);
  assert.equal(document.activeElement, stopBtn);
  assert.equal(voiceBubble.querySelector(".answer")?.textContent, "Você tem");

  emit("pill-state", {
    ...idle,
    enabled: true,
    voice: {
      phase: "speaking",
      heard: "Resuma o dia",
      answer: "Você tem duas reuniões.",
    },
  });
  assert.equal(root.querySelector(".bubble.voice"), voiceBubble);
  assert.equal(root.querySelector("#pill-voice-stop"), stopBtn);
  assert.equal(document.activeElement, stopBtn);
  assert.equal(
    voiceBubble.querySelector(".answer")?.textContent,
    "Você tem duas reuniões.",
  );

  // Escape on #pill-voice-stop calls FlowBridge.voiceStop() and releases focus
  calls.length = 0;
  stopBtn.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(sent("voice_stop").length, 1);
  assert.deepEqual(sent("pill_focus").at(-1), {
    focused: false,
    restorePrior: true,
  });

  // Announcement takes precedence over voice bubble when both are present
  emit("pill-state", {
    ...idle,
    enabled: true,
    voice: { phase: "speaking", heard: "Oi", answer: "Olá" },
    announcement: {
      id: 99,
      icon: "check",
      tint: "#4ADE80",
      text: "Aviso prioritário",
      action: "Abrir",
    },
  });
  emit("pill-focus", true);
  assert.ok(root.querySelector(".bubble.announce"));
  assert.equal(root.querySelector(".bubble.voice"), null);
  assert.equal(document.activeElement?.id, "pill-announce-action");
});

test("status phase transitions announce politely once per transition without repeating on identical ticks", async (context) => {
  await boot(context, { ...idle, enabled: true });
  mock.timers.tick(10);
  const polite = document.body.querySelector('[data-live-region="polite"]');
  const readPolite = () => {
    mock.timers.tick(60);
    const region =
      polite ?? document.body.querySelector('[data-live-region="polite"]');
    return region?.textContent ?? "";
  };
  const clearPolite = () => {
    const region = document.body.querySelector('[data-live-region="polite"]');
    if (region) region.textContent = "";
  };

  // listening -> announces once, identical tick does not repeat
  emit("pill-state", { ...idle, enabled: true, phase: "listening" });
  const listeningMsg = readPolite();
  assert.ok(listeningMsg.length > 0, "listening transition announces politely");
  clearPolite();
  emit("pill-state", { ...idle, enabled: true, phase: "listening" });
  assert.equal(readPolite(), "", "identical listening tick does not repeat");

  // locked -> announces once, identical tick does not repeat
  emit("pill-state", { ...idle, enabled: true, phase: "locked" });
  const lockedMsg = readPolite();
  assert.ok(lockedMsg.length > 0, "locked transition announces politely");
  assert.notEqual(lockedMsg, listeningMsg);
  clearPolite();
  emit("pill-state", { ...idle, enabled: true, phase: "locked" });
  assert.equal(readPolite(), "", "identical locked tick does not repeat");

  // thinking -> announces once, identical tick does not repeat
  emit("pill-state", { ...idle, enabled: true, phase: "thinking" });
  const thinkingMsg = readPolite();
  assert.ok(thinkingMsg.length > 0, "thinking transition announces politely");
  clearPolite();
  emit("pill-state", { ...idle, enabled: true, phase: "thinking" });
  assert.equal(readPolite(), "", "identical thinking tick does not repeat");

  // noteStartedAt start and end -> announces once each
  const startedAt = Date.now() - 1000;
  emit("pill-state", { ...idle, enabled: true, noteStartedAt: startedAt });
  const noteStartMsg = readPolite();
  assert.ok(noteStartMsg.length > 0, "note start announces politely");
  clearPolite();
  emit("pill-state", { ...idle, enabled: true, noteStartedAt: startedAt });
  assert.equal(readPolite(), "", "identical note tick does not repeat");

  emit("pill-state", { ...idle, enabled: true, noteStartedAt: null });
  const noteEndMsg = readPolite();
  assert.ok(noteEndMsg.length > 0, "note end announces politely");
  clearPolite();
  emit("pill-state", { ...idle, enabled: true, noteStartedAt: null });
  assert.equal(readPolite(), "", "idle tick after note end does not repeat");

  // voice.phase === "listening" and "thinking" -> announces once each
  emit("pill-state", {
    ...idle,
    enabled: true,
    voice: { phase: "listening", heard: "", answer: "" },
  });
  const voiceListenMsg = readPolite();
  assert.ok(voiceListenMsg.length > 0, "voice listening announces politely");
  clearPolite();
  emit("pill-state", {
    ...idle,
    enabled: true,
    voice: { phase: "listening", heard: "Oi", answer: "" },
  });
  assert.equal(
    readPolite(),
    "",
    "identical voice listening phase does not repeat",
  );

  emit("pill-state", {
    ...idle,
    enabled: true,
    voice: { phase: "thinking", heard: "Oi", answer: "" },
  });
  const voiceThinkMsg = readPolite();
  assert.ok(voiceThinkMsg.length > 0, "voice thinking announces politely");
  clearPolite();
  emit("pill-state", {
    ...idle,
    enabled: true,
    voice: { phase: "thinking", heard: "Oi", answer: "" },
  });
  assert.equal(
    readPolite(),
    "",
    "identical voice thinking phase does not repeat",
  );
});

test("resting .capsule in pill.css meets WCAG 1.4.11 3:1 contrast over #ffffff, #808080, and #000000", () => {
  const css = readFileSync(
    new URL("../src/pill/pill.css", import.meta.url),
    "utf8",
  );
  const block = css.match(/^\.capsule\s*\{([^}]*)\}/m)?.[1] ?? "";
  const bgMatch = block.match(
    /background:\s*rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)/,
  );
  const insetMatch = block.match(
    /inset\s+0\s+0\s+0\s+[\d.]+px\s+rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)/,
  );
  assert.ok(bgMatch, "resting .capsule defines an rgba background");
  assert.ok(insetMatch, "resting .capsule defines an inset rgba ring");

  const toLinear = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const lum = ([r, g, b]) =>
    0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  const contrast = (c1, c2) => {
    const [l1, l2] = [lum(c1), lum(c2)].sort((a, b) => b - a);
    return (l1 + 0.05) / (l2 + 0.05);
  };
  const over = ([fr, fg, fb, a], [br, bg, bb]) => [
    fr * a + br * (1 - a),
    fg * a + bg * (1 - a),
    fb * a + bb * (1 - a),
  ];

  const fill = bgMatch.slice(1).map(Number);
  const ring = insetMatch.slice(1).map(Number);
  const white = [255, 255, 255];
  const gray = [128, 128, 128];
  const black = [0, 0, 0];

  assert.ok(
    contrast(over(fill, white), white) >= 3,
    "fill achieves >= 3:1 over #ffffff",
  );
  assert.ok(
    contrast(over(fill, gray), gray) >= 3,
    "fill achieves >= 3:1 over #808080",
  );
  assert.ok(
    contrast(over(ring, over(fill, black)), black) >= 3,
    "inner light ring achieves >= 3:1 over #000000",
  );
});

test("clipboardFailed renders clipboard-specific message in en while failed keeps microphone message", async (context) => {
  await boot(context, { ...idle, phase: "clipboardFailed" }, "en");
  shown();
  assert.equal(root.find(".message")[0].textContent, "Clipboard unavailable");

  emit("pill-state", { ...idle, phase: "failed" });
  assert.equal(root.find(".message")[0].textContent, "Microphone unavailable");
});

test("clipboardFailed renders pt-BR clipboard message while failed keeps pt-BR microphone message", async (context) => {
  await boot(context, { ...idle, phase: "clipboardFailed" }, "pt-BR");
  shown();
  assert.equal(
    root.find(".message")[0].textContent,
    "Área de transferência indisponível",
  );

  emit("pill-state", { ...idle, phase: "failed" });
  assert.equal(root.find(".message")[0].textContent, "Microfone indisponível");
});

test("vertical mode renders copy icon for clipboardFailed and mic icon only for failed", async (context) => {
  const svgSignature = () => {
    const svg = root.find("svg")[0];
    assert.ok(svg, "vertical message pill renders an SVG icon");
    return JSON.stringify(
      svg.children.map((child) => [
        child.tagName,
        child.getAttribute("d"),
        child.getAttribute("x"),
        child.getAttribute("y"),
        child.getAttribute("width"),
        child.getAttribute("height"),
        child.getAttribute("x1"),
        child.getAttribute("y1"),
        child.getAttribute("x2"),
        child.getAttribute("y2"),
      ]),
    );
  };

  await boot(context, { ...idle, edge: "left", phase: "copied" });
  shown();
  const copySvg = svgSignature();

  emit("pill-state", { ...idle, edge: "left", phase: "clipboardFailed" });
  const clipboardFailedSvg = svgSignature();
  assert.equal(
    clipboardFailedSvg,
    copySvg,
    "clipboardFailed uses the copy icon in vertical mode",
  );

  emit("pill-state", { ...idle, edge: "left", phase: "failed" });
  const micSvg = svgSignature();
  assert.notEqual(
    micSvg,
    copySvg,
    "failed keeps the mic icon distinct from copy in vertical mode",
  );
});

test("syncAnnouncements avoids duplicate alerts when clipboardFailed arrives with a banner and uses assertive when alone", async (context) => {
  await boot(context, { ...idle, enabled: true }, "en");
  mock.timers.tick(10);
  const readRegion = (politeness) => {
    mock.timers.tick(60);
    return (
      document.body.querySelector(`[data-live-region="${politeness}"]`)
        ?.textContent ?? ""
    );
  };
  const clearRegions = () => {
    for (const politeness of ["polite", "assertive"]) {
      const region = document.body.querySelector(
        `[data-live-region="${politeness}"]`,
      );
      if (region) region.textContent = "";
    }
  };

  // Dictation clipboard failure: fixed error banner + clipboardFailed phase -> announces only banner text once
  clearRegions();
  const fixedBannerText =
    "Não foi possível copiar para a área de transferência. O texto foi salvo no histórico.";
  emit("pill-state", {
    ...idle,
    enabled: true,
    phase: "clipboardFailed",
    announcement: {
      id: 101,
      icon: "error",
      tint: "#FF6B6B",
      text: fixedBannerText,
      action: "Copiar de novo",
      actionId: "copyLast",
      secondaryAction: "Ver histórico",
      secondaryActionId: "openHistory",
    },
  });
  assert.equal(readRegion("assertive"), fixedBannerText);
  assert.equal(readRegion("polite"), "");

  // Dismissing the banner while phase is still clipboardFailed does not emit a belated duplicate alert
  clearRegions();
  emit("pill-state", {
    ...idle,
    enabled: true,
    phase: "clipboardFailed",
    announcement: null,
  });
  assert.equal(readRegion("assertive"), "");
  assert.equal(readRegion("polite"), "");

  // Reset to idle, then paste-again clipboard failure with clipboard-icon banner -> only banner announced
  emit("pill-state", { ...idle, enabled: true, phase: "idle" });
  clearRegions();
  const pasteAgainText =
    "Could not access the clipboard: another app is using it. Try dictating again.";
  emit("pill-state", {
    ...idle,
    enabled: true,
    phase: "clipboardFailed",
    announcement: {
      id: 102,
      icon: "clipboard",
      tint: "#FF6B6B",
      text: pasteAgainText,
    },
  });
  assert.equal(readRegion("polite"), pasteAgainText);
  assert.equal(readRegion("assertive"), "");

  // Reset to idle, then clipboardFailed alone (no announcement) -> assertive alert with pill message
  emit("pill-state", { ...idle, enabled: true, phase: "idle" });
  clearRegions();
  emit("pill-state", {
    ...idle,
    enabled: true,
    phase: "clipboardFailed",
    announcement: null,
  });
  assert.equal(readRegion("assertive"), "Clipboard unavailable");
  assert.equal(readRegion("polite"), "");

  // Microphone failure continues to announce assertively
  emit("pill-state", { ...idle, enabled: true, phase: "idle" });
  clearRegions();
  emit("pill-state", {
    ...idle,
    enabled: true,
    phase: "failed",
    announcement: null,
  });
  assert.equal(readRegion("assertive"), "Microphone unavailable");
});

function setupManualRaf(startNow = 1000) {
  let nextId = 1;
  let queued = [];
  let now = startNow;
  const createElement = document.createElement;
  document.createElement = (tag) => {
    const element = createElement(tag);
    if (tag === "canvas") element.getContext = () => null;
    return element;
  };
  globalThis.requestAnimationFrame = (cb) => {
    const id = nextId++;
    queued.push(cb);
    return id;
  };
  return function flushRaf(stepMs = 50) {
    now += stepMs;
    const batch = queued;
    queued = [];
    for (const cb of batch) cb(now);
  };
}

function getWaveformBars() {
  const container = root.querySelector(".bars");
  assert.ok(container, "waveform .bars container is rendered");
  assert.equal(container.children.length, 9, "waveform has 9 bar elements");
  return container.children;
}

function assertClearedBarStyles(bars, label) {
  for (let i = 0; i < bars.length; i++) {
    assert.equal(
      bars[i].style.width,
      "",
      `${label}: bar ${i} inline width should be cleared`,
    );
    assert.equal(
      bars[i].style.height,
      "",
      `${label}: bar ${i} inline height should be cleared`,
    );
  }
}

function assertActiveBarAxis(bars, axis, label) {
  const inactive = axis === "width" ? "height" : "width";
  for (let i = 0; i < bars.length; i++) {
    assert.match(
      bars[i].style[axis],
      /^\d+(?:\.\d+)?px$/,
      `${label}: bar ${i} inline ${axis} should be set in px`,
    );
    assert.equal(
      bars[i].style[inactive],
      "",
      `${label}: bar ${i} orthogonal inline ${inactive} should be ""`,
    );
  }
}

test("waveform bars clear orthogonal inline styles across horizontal and vertical edge switches and ticks", async (context) => {
  const flushRaf = setupManualRaf(1000);

  await boot(context, { ...idle, edge: "bottom", phase: "listening" });
  emit("pill-bands", [0.8, 0.6, 0.9, 0.5, 0.7, 0.4, 0.85, 0.3, 0.65]);
  flushRaf(50);
  assertActiveBarAxis(getWaveformBars(), "height", "bottom listening tick");

  // Horizontal -> vertical (left): render() clears stale inline styles before tick() runs
  emit("pill-state", { ...idle, edge: "left", phase: "listening" });
  assertClearedBarStyles(getWaveformBars(), "bottom -> left before next frame");
  flushRaf(50);
  assertActiveBarAxis(getWaveformBars(), "width", "left listening tick");

  // Vertical -> horizontal (top, locked / handsFree): render() clears before tick()
  emit("pill-state", { ...idle, edge: "top", phase: "locked" });
  assertClearedBarStyles(getWaveformBars(), "left -> top before next frame");
  flushRaf(50);
  assertActiveBarAxis(getWaveformBars(), "height", "top locked tick");

  // Horizontal -> vertical (right, voice): render() clears before tick()
  emit("pill-state", {
    ...idle,
    edge: "right",
    phase: "idle",
    voice: { phase: "listening", heard: "Oi", answer: "" },
  });
  assertClearedBarStyles(getWaveformBars(), "top -> right before next frame");
  flushRaf(50);
  assertActiveBarAxis(getWaveformBars(), "width", "right voice tick");

  // Vertical -> horizontal (bottom, thinking): render() clears before tick()
  emit("pill-state", { ...idle, edge: "bottom", phase: "thinking" });
  assertClearedBarStyles(
    getWaveformBars(),
    "right -> bottom before next frame",
  );
  flushRaf(50);
  assertActiveBarAxis(getWaveformBars(), "height", "bottom thinking tick");
});

test("waveform bars clear stale inline styles immediately on orientation switch under reduced motion", async (context) => {
  const flushRaf = setupManualRaf(2000);

  setReducedMotion(true);
  try {
    await boot(context, { ...idle, edge: "bottom", phase: "thinking" });
    flushRaf(50);
    assertActiveBarAxis(
      getWaveformBars(),
      "height",
      "reduced motion bottom thinking tick",
    );

    // Under reduced motion during non-listening phases, tick() is throttled to 1000ms.
    // Switching edges must clear stale inline styles immediately in render().
    emit("pill-state", { ...idle, edge: "left", phase: "thinking" });
    assertClearedBarStyles(
      getWaveformBars(),
      "reduced motion bottom -> left before throttled tick",
    );

    // Advance past the 1000ms throttle so wake() schedules the next tick.
    mock.timers.tick(1000);
    flushRaf(1000);
    assertActiveBarAxis(
      getWaveformBars(),
      "width",
      "reduced motion left thinking throttled tick",
    );

    // Rapid switch during reduced-motion voice phase also clears immediately.
    emit("pill-state", {
      ...idle,
      edge: "top",
      phase: "idle",
      voice: { phase: "thinking", heard: "Resuma", answer: "" },
    });
    assertClearedBarStyles(
      getWaveformBars(),
      "reduced motion left -> top voice before throttled tick",
    );

    mock.timers.tick(1000);
    flushRaf(1000);
    assertActiveBarAxis(
      getWaveformBars(),
      "height",
      "reduced motion top voice throttled tick",
    );
  } finally {
    setReducedMotion(false);
  }
});

test("while a voice button listens, the pill names the agent and the check says Send; without it, the dictation texts", async (context) => {
  await boot(context, { ...idle, enabled: true });

  emit("pill-state", { ...idle, enabled: true, phase: "locked", agente: "pc" });
  assert.equal(
    root.querySelector('[role="toolbar"]').getAttribute("aria-label"),
    "Talking to the PC agent",
  );
  assert.equal(
    root.querySelector("#pill-btn-finish").getAttribute("aria-label"),
    "Send",
  );

  emit("pill-state", {
    ...idle,
    enabled: true,
    phase: "locked",
    agente: "web",
  });
  assert.equal(
    root.querySelector('[role="toolbar"]').getAttribute("aria-label"),
    "Talking to web browsing",
  );
  assert.equal(
    root.querySelector("#pill-btn-finish").getAttribute("aria-label"),
    "Send",
  );

  // Sem o campo (ditado mãos-livres), os textos de antes.
  emit("pill-state", { ...idle, enabled: true, phase: "locked" });
  assert.equal(
    root.querySelector('[role="toolbar"]').getAttribute("aria-label"),
    "Hands-free dictation",
  );
  assert.equal(
    root.querySelector("#pill-btn-finish").getAttribute("aria-label"),
    "Paste",
  );
});

test("a voice command button asks Rust to start or stop listening, and shows a reply only when there is text", async (context) => {
  const baseInvoke = internals.invoke;
  await boot(context, { ...idle, enabled: true });
  const runs = [];
  let reply = "";
  context.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "mochi_buttons") {
      return [
        {
          id: "agente_pc",
          icon: "mic",
          label: "Talk to the PC agent",
          available: true,
          reason: null,
        },
      ];
    }
    if (cmd === "mochi_button_run") {
      runs.push(args.id);
      return { ok: true, text: reply };
    }
    return baseInvoke(cmd, args);
  });

  emit("pill-focus", true);
  root.querySelector("#pill-btn-commands").fire("click");
  await new Promise((resolve) => setImmediate(resolve));
  const voz = root.querySelector("#pill-cmd-agente_pc");
  assert.ok(voz, "o botão de voz aparece na barra de comandos");

  // Clique que começa a ouvir: Rust devolve texto vazio, e nenhum balão aparece.
  voz.fire("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(runs, ["agente_pc"]);
  assert.equal(root.querySelector("#pill-tooltip"), null);

  // Com texto (um motivo de recusa, por exemplo), a resposta aparece no balão.
  reply = "Escuta recusada";
  root.querySelector("#pill-cmd-agente_pc").fire("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(runs, ["agente_pc", "agente_pc"]);
  assert.ok(root.querySelector("#pill-tooltip"), "o texto não vazio aparece");
});

test("command buttons render Brazilian Portuguese aria-label and tooltip in pt-BR", async (context) => {
  const baseInvoke = internals.invoke;
  await boot(context, { ...idle, enabled: true }, "pt-BR");
  context.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "mochi_buttons") {
      return [
        {
          id: "volume_up",
          icon: "volumeUp",
          label: "Volume up",
          available: true,
          reason: null,
        },
        {
          id: "media_next",
          icon: "next",
          label: "Next track",
          available: false,
          reason: "Pausado",
        },
        {
          id: "agente_pc",
          icon: "mic",
          label: "Talk to the PC agent",
          available: true,
          reason: null,
        },
      ];
    }
    return baseInvoke(cmd, args);
  });

  emit("pill-focus", true);
  root.querySelector("#pill-btn-commands").fire("click");
  await new Promise((resolve) => setImmediate(resolve));

  const volUp = root.querySelector("#pill-cmd-volume_up");
  assert.ok(volUp);
  assert.notEqual(volUp.getAttribute("aria-label"), "Volume up");
  assert.ok((volUp.getAttribute("aria-label") ?? "").length > 0);

  volUp.fire("pointerenter");
  const tipVol = root.querySelector("#pill-tooltip");
  assert.ok(tipVol);
  assert.equal(tipVol.textContent, volUp.getAttribute("aria-label"));

  const nextTrack = root.querySelector("#pill-cmd-media_next");
  assert.ok(nextTrack);
  assert.notEqual(nextTrack.getAttribute("aria-label"), "Next track");
  assert.equal(nextTrack.getAttribute("aria-disabled"), "true");
  assert.equal(nextTrack.getAttribute("aria-description"), "Pausado");

  nextTrack.fire("pointerenter");
  const tipNext = root.querySelector("#pill-tooltip");
  assert.ok(tipNext);
  assert.equal(
    tipNext.textContent,
    `${nextTrack.getAttribute("aria-label")} · Pausado`,
  );

  const pcAgent = root.querySelector("#pill-cmd-agente_pc");
  assert.ok(pcAgent);
  assert.notEqual(pcAgent.getAttribute("aria-label"), "Talk to the PC agent");
});

test("command mode renders localized text badge on horizontal edges, compact pencil badge on vertical edges, and expands capsule length in both orientations", async (context) => {
  const flushRaf = setupManualRaf(3000);
  await boot(context, { ...idle, edge: "bottom", phase: "listening" }, "en");
  flushRaf(16);

  const capsule = () => root.find(".capsule")[0];
  assert.equal(capsule().style.width, "118px");
  assert.equal(root.find(".command-badge").length, 0);

  // Horizontal live (default look) in command mode: localized "Edit" + width 164px
  emit("pill-state", {
    ...idle,
    edge: "bottom",
    phase: "listening",
    commandMode: true,
  });
  flushRaf(16);
  assert.ok(capsule().classList.contains("command-mode"));
  assert.equal(capsule().style.width, "164px");
  const horizBadge = root.find(".command-badge")[0];
  assert.ok(horizBadge, "horizontal command mode renders .command-badge");
  assert.equal(horizBadge.classList.contains("compact"), false);
  assert.equal(horizBadge.textContent, "Edit");

  // Horizontal hands-free (locked): 158px normal vs 204px command mode
  emit("pill-state", {
    ...idle,
    edge: "bottom",
    phase: "locked",
    commandMode: false,
  });
  flushRaf(16);
  assert.equal(capsule().style.width, "158px");
  assert.equal(root.find(".command-badge").length, 0);

  emit("pill-state", {
    ...idle,
    edge: "bottom",
    phase: "locked",
    commandMode: true,
  });
  flushRaf(16);
  assert.equal(capsule().style.width, "204px");
  assert.equal(root.find(".command-badge")[0].textContent, "Edit");

  // Vertical edges (left & right): compact pencil icon badge + expanded height
  for (const edge of ["left", "right"]) {
    emit("pill-state", {
      ...idle,
      edge,
      phase: "listening",
      commandMode: false,
    });
    flushRaf(16);
    assert.equal(capsule().style.height, "118px");
    assert.equal(root.find(".command-badge").length, 0);

    emit("pill-state", {
      ...idle,
      edge,
      phase: "listening",
      commandMode: true,
    });
    flushRaf(16);
    assert.equal(capsule().style.height, "146px");
    const vBadge = root.find(".command-badge")[0];
    assert.ok(vBadge, `${edge} listening command mode renders .command-badge`);
    assert.equal(vBadge.classList.contains("compact"), true);
    assert.equal(vBadge.getAttribute("aria-hidden"), "true");
    const svg = vBadge.find("svg")[0];
    assert.ok(svg, `${edge} compact badge renders a pencil SVG`);
    assert.ok(
      svg.find("path")[0].getAttribute("d")?.startsWith("M4.5 19.5"),
      `${edge} compact badge uses the pencil icon path`,
    );

    emit("pill-state", {
      ...idle,
      edge,
      phase: "locked",
      commandMode: false,
    });
    flushRaf(16);
    assert.equal(capsule().style.height, "158px");

    emit("pill-state", {
      ...idle,
      edge,
      phase: "locked",
      commandMode: true,
    });
    flushRaf(16);
    assert.equal(capsule().style.height, "186px");
    const vLockedBadge = root.find(".command-badge")[0];
    assert.ok(vLockedBadge);
    assert.equal(vLockedBadge.classList.contains("compact"), true);
    assert.equal(vLockedBadge.find("svg").length, 1);
  }
});

test("command mode localizes Edit badge, hands-free toolbar aria-label, and live preview in en and pt-BR while preserving agente precedence", async (context) => {
  await boot(
    context,
    {
      ...idle,
      edge: "bottom",
      phase: "locked",
      commandMode: true,
      livePreview: { confirmed: "Deixe mais formal", provisional: "" },
    },
    "en",
  );
  shown();
  assert.equal(root.find(".command-badge")[0].textContent, "Edit");
  assert.equal(
    root.querySelector('[role="toolbar"]').getAttribute("aria-label"),
    "Hands-free command mode",
  );
  const enPreview = root.find(".live-preview")[0];
  assert.ok(enPreview.classList.contains("command-mode"));
  assert.equal(enPreview.getAttribute("aria-label"), "Command mode preview");
  assert.equal(
    enPreview.find(".live-preview-label")[0].textContent,
    "Command mode",
  );

  // Voice agent takes precedence over commandMode in hands-free toolbar label
  emit("pill-state", {
    ...idle,
    edge: "bottom",
    phase: "locked",
    commandMode: true,
    agente: "pc",
  });
  assert.equal(
    root.querySelector('[role="toolbar"]').getAttribute("aria-label"),
    "Talking to the PC agent",
  );

  emit("pill-state", {
    ...idle,
    edge: "bottom",
    phase: "locked",
    commandMode: true,
    agente: "web",
  });
  assert.equal(
    root.querySelector('[role="toolbar"]').getAttribute("aria-label"),
    "Talking to web browsing",
  );
});

test("command mode localizes Edit badge, hands-free toolbar aria-label, and live preview in pt-BR across phases", async (context) => {
  await boot(
    context,
    {
      ...idle,
      edge: "bottom",
      phase: "locked",
      commandMode: true,
      livePreview: { confirmed: "Corrija a pontuação", provisional: "" },
    },
    "pt-BR",
  );
  shown();
  assert.equal(root.find(".command-badge")[0].textContent, "Editar");
  assert.equal(
    root.querySelector('[role="toolbar"]').getAttribute("aria-label"),
    "Modo Comando (mãos livres)",
  );
  const ptLockedPreview = root.find(".live-preview")[0];
  assert.equal(
    ptLockedPreview.getAttribute("aria-label"),
    "Prévia do Modo Comando",
  );
  assert.equal(
    ptLockedPreview.find(".live-preview-label")[0].textContent,
    "Modo Comando",
  );

  emit("pill-state", {
    ...idle,
    edge: "bottom",
    phase: "thinking",
    commandMode: true,
    livePreview: { confirmed: "Corrija a pontuação", provisional: "" },
  });
  const ptThinkingPreview = root.find(".live-preview")[0];
  assert.equal(
    ptThinkingPreview.getAttribute("aria-label"),
    "Prévia do Modo Comando",
  );
  assert.equal(
    ptThinkingPreview.find(".live-preview-label")[0].textContent,
    "Transformando…",
  );
});

test(".capsule.command-mode e .live-preview.command-mode usam --pill-command-ring: ciano no escuro, cinza-ardósia nos dois claros", () => {
  const css = readFileSync(
    new URL("../src/pill/pill.css", import.meta.url),
    "utf8",
  );
  const handsFree = css.match(/^\.capsule\.handsfree\s*\{([^}]*)\}/m)?.[1];
  const commandMode = css.match(/^\.capsule\.command-mode\s*\{([^}]*)\}/m)?.[1];
  const preview = css.match(
    /^\.live-preview\.command-mode\s*\{([^}]*)\}/m,
  )?.[1];
  assert.ok(handsFree, "pill.css defines .capsule.handsfree");
  assert.ok(commandMode, "pill.css defines .capsule.command-mode");
  assert.ok(preview, "pill.css defines .live-preview.command-mode");
  assert.match(handsFree, /inset\s+0\s+0\s+0\s+1\.5px\s+var\(--hub-accent\)/);
  assert.match(
    commandMode,
    /inset\s+0\s+0\s+0\s+2px\s+var\(--pill-command-ring\)/,
  );
  assert.match(preview, /border-color:\s*var\(--pill-command-ring\)/);

  // A variável existe no escuro/padrão (#pill), no claro explícito e no sistema claro.
  const bodies = (re) => [...css.matchAll(re)].map((m) => m[1]);
  assert.ok(
    bodies(/^#pill\s*\{([^}]*)\}/gm).some((b) =>
      /--pill-command-ring:\s*var\(--cyan\)/.test(b),
    ),
    "#pill define --pill-command-ring como var(--cyan)",
  );
  const systemLight = css.match(
    /@media \(prefers-color-scheme: light\)\s*\{\s*#pill\[data-pill-theme="system"\]\s*\{([^}]*)\}/,
  )?.[1];
  assert.match(
    systemLight ?? "",
    /--pill-command-ring:\s*var\(--pill-light-label\)/,
    '@media claro com [data-pill-theme="system"] define --pill-command-ring como var(--pill-light-label)',
  );

  // Nenhuma regra de comando usa o tema do Windows por fora da variável.
  assert.doesNotMatch(css, /inset 0 0 0 2px var\(--pill-light-label\)/);
  assert.doesNotMatch(css, /border-color:\s*var\(--pill-light-label\)/);
});

test("light-theme pill bubbles consume theme tokens and vertical message icons omit hardcoded #e8e9ec stroke", async (context) => {
  const css = readFileSync(
    new URL("../src/pill/pill.css", import.meta.url),
    "utf8",
  );
  const bubbleRule = css.match(/^\.bubble\s*\{([^}]*)\}/m)?.[1] ?? "";
  assert.match(bubbleRule, /background:\s*var\(--pill-bubble-bg\)/);
  assert.match(bubbleRule, /color:\s*var\(--pill-bubble-fg\)/);

  const systemLightBlock =
    css.match(
      /@media \(prefers-color-scheme: light\)\s*\{\s*#pill\[data-pill-theme="system"\]\s*\{([^}]*)\}/,
    )?.[1] ?? "";
  assert.match(
    systemLightBlock,
    /--pill-bubble-bg:\s*var\(--pill-light-bubble-bg\)/,
  );
  assert.match(
    systemLightBlock,
    /--pill-bubble-fg:\s*var\(--pill-light-confirmed\)/,
  );

  assert.match(
    css,
    /\.pill-msg-icon\s+svg\s*\{[^}]*stroke:\s*var\(--pill-confirmed\)/s,
  );

  await boot(context, {
    ...idle,
    edge: "left",
    phase: "failed",
  });
  const msgIcon = root.querySelector(".pill-msg-icon");
  assert.ok(msgIcon, "vertical message state renders .pill-msg-icon");
  const svg = msgIcon.find("svg")[0];
  assert.ok(svg);
  assert.doesNotMatch(
    svg.getAttribute("style") ?? "",
    /#e8e9ec/i,
    "vertical message SVG must not hardcode stroke:#e8e9ec",
  );
});

test("named mode badges size horizontal capsules to measured label width, clamp to narrow windows, and keep commandMode precedence", async (context) => {
  const flushRaf = setupManualRaf(3000);
  const recordedFonts = [];
  const createElement = document.createElement;
  document.createElement = (tag) => {
    const element = createElement(tag);
    if (tag === "canvas") {
      element.getContext = () => {
        if (element.width) return null;
        const ctx = {
          font: "",
          measureText(text) {
            recordedFonts.push({ text, font: ctx.font });
            return { width: text.length * 7 };
          },
        };
        return ctx;
      };
    }
    return element;
  };

  await boot(
    context,
    {
      ...idle,
      edge: "bottom",
      phase: "listening",
      activeModeName: "AI",
    },
    "en",
  );
  flushRaf(16);

  const capsule = () => root.find(".capsule")[0];
  const modeBadges = () =>
    root.find(".command-badge").filter((el) => el.dataset.modeBadge === "true");
  const badge = () => modeBadges()[0];

  // Very short mode ("AI": 2 * 7 + 12 = 26) floors at 164px live / 204px handsFree.
  assert.equal(capsule().style.width, "164px");
  assert.equal(badge().textContent, "AI");
  assert.equal(badge().title, "Modo: AI");
  assert.equal(badge().getAttribute("aria-label"), "Modo: AI");
  assert.ok(
    recordedFonts.some(
      (entry) => entry.text === "AI" && entry.font.startsWith("600 12px "),
    ),
    "mode badge measurement uses the 600 12px badge font",
  );

  emit("pill-state", {
    ...idle,
    edge: "bottom",
    phase: "locked",
    activeModeName: "AI",
  });
  flushRaf(16);
  assert.equal(capsule().style.width, "204px");

  // 14-character mode ("AtendimentoVIP": 14 * 7 + 12 = 110) expands to 238px live / 278px handsFree.
  emit("pill-state", {
    ...idle,
    edge: "bottom",
    phase: "listening",
    activeModeName: "AtendimentoVIP",
  });
  flushRaf(16);
  assert.equal(capsule().style.width, "238px");
  assert.equal(badge().textContent, "AtendimentoVIP");
  assert.equal(badge().title, "Modo: AtendimentoVIP");
  assert.equal(badge().getAttribute("aria-label"), "Modo: AtendimentoVIP");

  emit("pill-state", {
    ...idle,
    edge: "bottom",
    phase: "locked",
    activeModeName: "AtendimentoVIP",
  });
  flushRaf(16);
  assert.equal(capsule().style.width, "278px");

  // Longer mode truncates to 13 chars + ellipsis (14 chars total) while keeping full title and aria-label.
  emit("pill-state", {
    ...idle,
    edge: "bottom",
    phase: "listening",
    activeModeName: "Atendimento VIP Pro",
  });
  flushRaf(16);
  assert.equal(capsule().style.width, "238px");
  assert.equal(badge().textContent, "Atendimento V…");
  assert.equal(badge().title, "Modo: Atendimento VIP Pro");
  assert.equal(badge().getAttribute("aria-label"), "Modo: Atendimento VIP Pro");

  // Narrow window clamps both capsule width and pill_hot hit-test rect inside window.innerWidth.
  window.innerWidth = 220;
  emit("pill-state", {
    ...idle,
    edge: "bottom",
    phase: "locked",
    activeModeName: "AtendimentoVIP",
  });
  flushRaf(16);
  assert.equal(capsule().style.width, "212px");
  mock.timers.tick(420);
  const hotRects = sent("pill_hot").at(-1).rects;
  assert.ok(hotRects.length > 0);
  const [hx, , hw] = hotRects[0];
  assert.ok(hx >= 0, `hot rect x (${hx}) must stay >= 0`);
  assert.ok(
    hx + hw <= window.innerWidth,
    `hot rect right edge (${hx + hw}) must stay <= window.innerWidth (${window.innerWidth})`,
  );

  // commandMode takes precedence over activeModeName and keeps fixed 164px / 204px geometry.
  window.innerWidth = 320;
  emit("pill-state", {
    ...idle,
    edge: "bottom",
    phase: "listening",
    commandMode: true,
    activeModeName: "AtendimentoVIP",
  });
  flushRaf(16);
  assert.equal(capsule().style.width, "164px");
  assert.equal(modeBadges().length, 0);
  assert.equal(root.find(".command-badge")[0].textContent, "Edit");

  emit("pill-state", {
    ...idle,
    edge: "bottom",
    phase: "locked",
    commandMode: true,
    activeModeName: "AtendimentoVIP",
  });
  flushRaf(16);
  assert.equal(capsule().style.width, "204px");
  assert.equal(modeBadges().length, 0);
  assert.equal(root.find(".command-badge")[0].textContent, "Edit");
});

test("openLength clamps mode badge width to .command-badge max-width (140px)", async (context) => {
  const flushRaf = setupManualRaf(3000);
  const createElement = document.createElement;
  document.createElement = (tag) => {
    const element = createElement(tag);
    if (tag === "canvas") {
      element.getContext = () => {
        if (element.width) return null;
        return {
          font: "",
          measureText: () => ({ width: 220 }),
        };
      };
    }
    return element;
  };
  window.innerWidth = 400;

  await boot(
    context,
    {
      ...idle,
      edge: "bottom",
      phase: "listening",
      activeModeName: "WWWWWWWWWWWWWW",
    },
    "en",
  );
  flushRaf(16);
  const capsule = () => root.find(".capsule")[0];
  assert.equal(capsule().style.width, "268px");

  emit("pill-state", {
    ...idle,
    edge: "bottom",
    phase: "locked",
    activeModeName: "WWWWWWWWWWWWWW",
  });
  flushRaf(16);
  assert.equal(capsule().style.width, "308px");
});

test("vertical mode badges render a single uppercase initial with full title/aria-label and handle emoji or whitespace safely", async (context) => {
  const flushRaf = setupManualRaf(3000);
  await boot(
    context,
    {
      ...idle,
      edge: "left",
      phase: "listening",
      activeModeName: "  código  ",
    },
    "en",
  );
  flushRaf(16);

  const capsule = () => root.find(".capsule")[0];
  const modeBadges = () =>
    root.find(".command-badge").filter((el) => el.dataset.modeBadge === "true");
  const badge = () => modeBadges()[0];

  for (const edge of ["left", "right"]) {
    emit("pill-state", {
      ...idle,
      edge,
      phase: "listening",
      activeModeName: "  código  ",
    });
    flushRaf(16);
    assert.equal(capsule().style.height, "146px");
    assert.equal(badge().classList.contains("compact"), true);
    assert.equal(badge().textContent, "C");
    assert.equal(badge().title, "Modo:   código  ");
    assert.equal(badge().getAttribute("aria-label"), "Modo:   código  ");

    emit("pill-state", {
      ...idle,
      edge,
      phase: "locked",
      activeModeName: "🚀 Rocket",
    });
    flushRaf(16);
    assert.equal(capsule().style.height, "186px");
    assert.equal(badge().textContent, "🚀");
    assert.equal(badge().title, "Modo: 🚀 Rocket");
    assert.equal(badge().getAttribute("aria-label"), "Modo: 🚀 Rocket");

    emit("pill-state", {
      ...idle,
      edge,
      phase: "listening",
      activeModeName: "   ",
    });
    flushRaf(16);
    assert.equal(capsule().style.height, "146px");
    assert.equal(badge().textContent, "");

    // commandMode takes precedence in vertical docking as well.
    emit("pill-state", {
      ...idle,
      edge,
      phase: "locked",
      commandMode: true,
      activeModeName: "AtendimentoVIP",
    });
    flushRaf(16);
    assert.equal(capsule().style.height, "186px");
    assert.equal(modeBadges().length, 0);
    const cmdBadge = root.find(".command-badge")[0];
    assert.ok(cmdBadge);
    assert.equal(cmdBadge.classList.contains("compact"), true);
    assert.equal(cmdBadge.find("svg").length, 1);
  }
});

test("pill CSS clips badge overflow, keeps open capsule focus rings unclipped, and enforces minimum 11px typography", () => {
  const css = readFileSync(
    new URL("../src/pill/pill.css", import.meta.url),
    "utf8",
  );

  const openCapsuleRule =
    css.match(/^\.capsule\.open\s*\{([^}]*)\}/m)?.[1] ?? "";
  assert.match(openCapsuleRule, /overflow:\s*visible/);

  const badgeRule = css.match(/^\.command-badge\s*\{([^}]*)\}/m)?.[1] ?? "";
  assert.match(badgeRule, /font-size:\s*12px/);
  assert.match(badgeRule, /max-width:\s*\d+px/);
  assert.match(badgeRule, /overflow:\s*hidden/);
  assert.match(badgeRule, /text-overflow:\s*ellipsis/);

  const compactBadgeRule =
    css.match(/^\.command-badge\.compact\s*\{([^}]*)\}/m)?.[1] ?? "";
  assert.match(compactBadgeRule, /overflow:\s*hidden/);
  assert.match(compactBadgeRule, /text-overflow:\s*ellipsis/);

  const verticalClockRule =
    css.match(/^\.vertical\s+\.clock\s*\{([^}]*)\}/m)?.[1] ?? "";
  assert.match(verticalClockRule, /font-size:\s*11px/);

  const previewStatusRule =
    css.match(/^\.live-preview-status\s*\{([^}]*)\}/m)?.[1] ?? "";
  assert.match(previewStatusRule, /font-size:\s*11px/);

  // Every explicit font-size or shorthand font px declaration in pill.css must be >= 11px.
  const sizes = [];
  for (const match of css.matchAll(/font-size:\s*([0-9.]+)px/g)) {
    sizes.push(Number(match[1]));
  }
  for (const match of css.matchAll(/font:\s*[^;]*?([0-9.]+)px/g)) {
    sizes.push(Number(match[1]));
  }
  assert.ok(sizes.length > 0, "pill.css declares font sizes");
  for (const size of sizes) {
    assert.ok(size >= 11, `expected pill font size >= 11px, got ${size}px`);
  }
});
