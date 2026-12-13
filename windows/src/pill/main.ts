// Flow dictation's pill (pill.html). Port of FlowPillView (FlowPill.swift).
//
// What it shows comes whole from Rust in `pill-state` events; the nine dots
// come in `pill-bands` about 30 times a second while you speak. The page tells
// Rust where the pill and its bubble are (`pill_hot`), so the rest of the
// window lets clicks through; it draws only while something moves.

import "./pill.css";
import { Bridge, onEvent } from "../core/bridge";
import {
  CommandButtons,
  FlowBridge,
  clock,
  type CommandButton,
  type PillState,
} from "../core/flow";
import type { Settings } from "../core/state";
import { BotEngine, hexToRGB } from "../mochi/engine";
import { reducedMotion } from "../core/motion";
import {
  PRODUCT_NAME,
  resolveLanguage,
  setLanguage,
  systemLanguages,
  t,
} from "../i18n/i18n";
import { icon as svgIcon, keyLabel } from "../hub/ui";
import { decorativeCanvas } from "../views/dom";
import { livePreviewCard } from "./live-preview";
import { listeningMascot } from "./mascot";
import { announce } from "../core/live-region";

const RESTING_LENGTH = 44;
const RESTING_THICKNESS = 8;
const OPEN_THICKNESS = 34;
const BANDS = 9;

let state: PillState = {
  phase: "idle",
  edge: "bottom",
  key: "right_ctrl",
  noteStartedAt: null,
  announcement: null,
  enabled: false,
  voice: null,
};
let platform: "windows" | "linux" = navigator.userAgent.includes("Windows")
  ? "windows"
  : "linux";
let hovered = false;
/** The toolbar shows the command buttons instead of the dictation ones (M2b). */
let commandsOpen = false;
let commandButtons: CommandButton[] = [];
let tooltip: string | null = null;
let unhover: number | null = null;
let visible = false;
const levels = new Array<number>(BANDS).fill(0);
const target = new Array<number>(BANDS).fill(0);

const rootEl = document.getElementById("pill");
if (!rootEl) throw new Error("Missing #pill element");
const root: HTMLElement = rootEl;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

// ── Mochi ─────────────────────────────────────────────────────────────────────

const mochi = new BotEngine();
mochi.isMini = true;
mochi.bodyColor = hexToRGB("#F5F6F8");
mochi.setState("idle", true);
const mochiCanvas = decorativeCanvas();

function mochiSlot(): HTMLElement {
  const slot = el("span", "mochi");
  slot.append(mochiCanvas);
  return slot;
}

// ── Looks ─────────────────────────────────────────────────────────────────────

type Look =
  | "resting"
  | "toolbar"
  | "commands"
  | "note"
  | "live"
  | "handsFree"
  | "message"
  | "voice";

function look(): Look {
  switch (state.phase) {
    case "locked":
      return "handsFree";
    case "listening":
    case "thinking":
      return "live";
    case "copied":
    case "failed":
    case "pastedAgain":
      return "message";
    default:
      if (state.voice) return "voice";
      if (state.noteStartedAt) return "note";
      if (!hovered) return "resting";
      return commandsOpen ? "commands" : "toolbar";
  }
}

const vertical = () => state.edge === "left" || state.edge === "right";

function messageText(): string | null {
  switch (state.phase) {
    case "copied":
      return t("Copied · press Ctrl+V to paste");
    case "failed":
      return t("Microphone unavailable");
    case "pastedAgain":
      return t("Last dictation pasted");
    default:
      return null;
  }
}

function measure(text: string): number {
  const c = document.createElement("canvas").getContext("2d");
  if (!c) return text.length * 7;
  c.font = "500 12px system-ui, 'Segoe UI', sans-serif";
  return Math.ceil(c.measureText(text).width);
}

function openLength(l: Look): number {
  const hours = state.noteStartedAt
    ? Date.now() - state.noteStartedAt >= 3_600_000
    : false;
  switch (l) {
    // Mochi and `n` buttons: 60 + 30 each (the dictation toolbar is Mochi and 5: 210).
    case "toolbar":
      return 210;
    case "commands":
      return 60 + 30 * (commandButtons.length + 1);
    case "note":
      return vertical() ? 128 : hours ? 152 : 136;
    case "handsFree":
      return 158;
    case "message":
      return vertical() ? 76 : measure(messageText() ?? "") + 22 + 9 + 26 + 2;
    case "voice":
      return 118;
    default:
      return 118;
  }
}

function pillButton(
  icon: string,
  tip: string,
  action: () => void,
  opts: { small?: boolean; filled?: boolean } = {},
): HTMLElement {
  const b = el(
    "button",
    ["pbtn", opts.small ? "small" : "", opts.filled ? "filled" : ""]
      .filter(Boolean)
      .join(" "),
  );
  b.setAttribute("aria-label", tip);
  b.append(svgIcon(icon));
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    action();
  });
  b.addEventListener("pointerenter", () => {
    if (tooltip === tip) return;
    tooltip = tip;
    render();
  });
  b.addEventListener("pointerleave", () => {
    if (tooltip === tip) {
      tooltip = null;
      render();
    }
  });
  return b;
}

/** A command button: still hoverable when off, so its tip can say why. */
function commandButton(b: CommandButton): HTMLElement {
  const btn = pillButton(
    b.icon,
    b.available ? t(b.label) : `${t(b.label)} · ${b.reason ?? ""}`,
    () => {
      if (!b.available || btn.classList.contains("busy")) return;
      btn.classList.add("busy");
      void CommandButtons.run(b.id).then((r) => {
        btn.classList.remove("busy");
        flash(r ? r.text : t("Commands"));
      });
    },
  );
  btn.classList.toggle("off", !b.available);
  btn.setAttribute("aria-disabled", String(!b.available));
  btn.setAttribute("aria-label", t(b.label));
  return btn;
}

let flashTimer: number | null = null;
/** The result of a command, in the pill's bubble for a moment. */
function flash(text: string) {
  tooltip = text;
  announce(text, { politeness: "polite" });
  render();
  if (flashTimer !== null) clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => {
    flashTimer = null;
    if (tooltip === text) tooltip = null;
    render();
  }, 2200);
}

function setCommands(on: boolean) {
  commandsOpen = on;
  tooltip = null;
  render();
}

/** Opens the command buttons with the list as Rust sees it now (a tool may be off, or paused). */
async function openCommands() {
  commandButtons = await CommandButtons.list();
  setCommands(true);
}

const barsEl = el("span", "bars");
for (let i = 0; i < BANDS; i++) barsEl.append(el("i"));

function noteClock(): HTMLElement {
  const span = el("span", "clock");
  span.dataset.clock = "1";
  span.textContent = clock(
    (Date.now() - (state.noteStartedAt ?? Date.now())) / 1000,
  );
  return span;
}

function content(l: Look): HTMLElement {
  const c = el("div", "content");
  const key = keyLabel(state.key, platform);
  switch (l) {
    case "toolbar": {
      c.style.gap = "4px";
      const m = mochiSlot();
      m.style.margin = vertical() ? "0 0 5px" : "0 5px 0 0";
      c.append(
        m,
        pillButton(
          "mic",
          t("Dictate · {0}", { 0: key }),
          () => void FlowBridge.pillAction("dictate"),
        ),
        pillButton(
          "record",
          t("Record a call"),
          () => void FlowBridge.pillAction("note"),
        ),
        pillButton(
          "copy",
          "Copiar último ditado",
          () => void FlowBridge.pillAction("copyLast"),
        ),
        pillButton(
          "window",
          t("Open Coucou"),
          () => void FlowBridge.pillAction("hub"),
        ),
        pillButton("bolt", t("Commands"), () => void openCommands()),
      );
      break;
    }
    case "commands": {
      c.style.gap = "4px";
      const m = mochiSlot();
      m.style.margin = vertical() ? "0 0 5px" : "0 5px 0 0";
      c.append(
        m,
        pillButton("chevronLeft", t("Back"), () => setCommands(false)),
      );
      for (const b of commandButtons) c.append(commandButton(b));
      break;
    }
    case "handsFree":
      c.append(
        pillButton(
          "x",
          t("Cancel"),
          () => void FlowBridge.pillAction("cancel"),
          { small: true },
        ),
        barsEl,
        pillButton(
          "check",
          t("Paste · or press {0}", { 0: key }),
          () => void FlowBridge.pillAction("finish"),
          { small: true, filled: true },
        ),
      );
      break;
    case "message":
      if (vertical()) {
        const icon = el("span");
        icon.append(svgIcon(state.phase === "failed" ? "mic" : "copy"));
        icon
          .querySelector("svg")
          ?.setAttribute(
            "style",
            "width:13px;height:13px;fill:none;stroke:#e8e9ec;stroke-width:2",
          );
        c.append(mochiSlot(), icon);
      } else {
        c.append(mochiSlot(), el("span", "message", messageText() ?? ""));
      }
      break;
    case "note": {
      c.style.gap = vertical() ? "6px" : "8px";
      const stop = el("button", "stop");
      stop.title = t("Stop");
      stop.append(el("i"));
      stop.addEventListener("click", (e) => {
        e.stopPropagation();
        void FlowBridge.pillAction("stopNote");
      });
      c.append(mochiSlot(), el("span", "rec"), noteClock(), stop);
      break;
    }
    default:
      c.append(mochiSlot(), barsEl);
  }
  return c;
}

function bubble(): HTMLElement | null {
  const a = state.announcement;
  if (a) {
    const b = el("div", "bubble announce");
    const icon = el("span", "icon");
    const name =
      {
        mic: "mic",
        lock: "lock",
        clipboard: "copy",
        download: "download",
        check: "check",
        error: "warning",
      }[a.icon] ?? "check";
    icon.append(svgIcon(name));
    icon.style.color = a.tint;
    b.append(icon, el("span", "text", a.text));
    if (a.action || a.secondaryAction) {
      const actions = el("div", "bubble-actions");
      if (a.action) {
        const act = el("button", "act", a.action);
        act.addEventListener(
          "click",
          () => void FlowBridge.pillAction("announcement", a.id),
        );
        actions.append(act);
      }
      if (a.secondaryAction) {
        const sec = el("button", "act secondary", a.secondaryAction);
        sec.addEventListener(
          "click",
          () => void FlowBridge.pillAction("announcementSecondary", a.id),
        );
        actions.append(sec);
      }
      b.append(actions);
    }
    const close = el("button", "close");
    close.title = t("Close");
    close.setAttribute("aria-label", t("Close"));
    close.append(svgIcon("x"));
    close.addEventListener(
      "click",
      () => void FlowBridge.pillAction("dismiss", a.id),
    );
    b.append(close);
    return b;
  }
  const v = state.voice;
  if (v && (v.heard || v.answer || v.phase === "listening")) {
    const b = el("div", "bubble voice");
    if (v.heard) b.append(el("span", "heard", v.heard));
    if (v.answer) b.append(el("span", "answer", v.answer));
    else if (!v.heard) b.append(el("span", "heard", t("Listening…")));
    // J14.3: parar a fala e a ferramenta em execução, sem esperar.
    const stop = el("button", "act", t("Stop"));
    stop.addEventListener("click", () => void FlowBridge.voiceStop());
    b.append(stop);
    return b;
  }
  const text = tooltip ?? (vertical() ? messageText() : null);
  return text ? el("div", "bubble", text) : null;
}

// ── Drawing ───────────────────────────────────────────────────────────────────

let capsule: HTMLElement | null = null;
let lastKey = "";
let lastAnnouncedMessage = "";
let lastAnnouncedBanner = "";
let lastAnnouncedVoice = "";

function syncAnnouncements() {
  const msg = messageText();
  if (msg) {
    const key = `${state.phase}|${msg}`;
    if (key !== lastAnnouncedMessage) {
      lastAnnouncedMessage = key;
      announce(msg, {
        politeness: state.phase === "failed" ? "assertive" : "polite",
      });
    }
  } else {
    lastAnnouncedMessage = "";
  }

  const a = state.announcement;
  if (a?.text) {
    const key = `${a.id}|${a.text}`;
    if (key !== lastAnnouncedBanner) {
      lastAnnouncedBanner = key;
      announce(a.text, {
        politeness: a.icon === "error" ? "assertive" : "polite",
      });
    }
  } else {
    lastAnnouncedBanner = "";
  }

  const v = state.voice;
  if (v?.answer) {
    const key = `${v.phase}|${v.answer}`;
    if (key !== lastAnnouncedVoice) {
      lastAnnouncedVoice = key;
      announce(v.answer, { politeness: "polite", throttleMs: 500 });
    }
  } else if (!v) {
    lastAnnouncedVoice = "";
  }
}

function render() {
  if (!visible) {
    root.style.display = "none";
    root.replaceChildren();
    lastAnnouncedMessage = "";
    lastAnnouncedBanner = "";
    lastAnnouncedVoice = "";
    void FlowBridge.pillHot([]);
    return;
  }
  syncAnnouncements();
  root.style.display = "flex";
  const l = look();
  const open = l !== "resting";
  const length = open ? openLength(l) : RESTING_LENGTH;
  const thickness = open ? OPEN_THICKNESS : RESTING_THICKNESS;
  root.className = `${state.edge}${vertical() ? " vertical" : ""}`;
  const key = `${l}|${commandButtons.map((b) => b.id + b.available).join(",")}|${state.edge}|${state.phase}|${state.key}|${state.noteStartedAt}|${platform}|${state.voice?.phase ?? ""}|${state.micOpen ? 1 : 0}`;
  if (!capsule || key !== lastKey) {
    lastKey = key;
    const next = el("div", "capsule");
    next.append(content(l));
    if (capsule) {
      // Keep the size it had, so the new one grows from it.
      next.style.width = capsule.style.width;
      next.style.height = capsule.style.height;
    }
    capsule?.remove();
    capsule = next;
  }
  capsule.classList.toggle("open", open);
  capsule.classList.toggle("handsfree", l === "handsFree");
  // J14.3: um ponto vermelho enquanto o microfone da voz está aberto.
  capsule.classList.toggle("mic-open", !!state.micOpen);
  capsule.title = state.micOpen ? t("Microphone on") : "";
  requestAnimationFrame(() => {
    if (!capsule) return;
    capsule.style.width = `${vertical() ? thickness : length}px`;
    capsule.style.height = `${vertical() ? length : thickness}px`;
  });
  // Bubble first in the DOM: the flex direction puts it beside the pill. The
  // capsule itself stays attached: taking it out and back in re-fires
  // pointerenter on the button under the cursor, which renders again, in a
  // loop that also eats every click (the press and the release land on a
  // node that was removed in between).
  for (const old of root.querySelectorAll(".bubble")) old.remove();
  for (const old of root.querySelectorAll(".live-decoration")) old.remove();
  const preview = livePreviewCard(state);
  const bird =
    platform === "windows"
      ? listeningMascot(state.mascot, state.phase, state.edge)
      : null;
  const b = state.announcement || (!preview && !bird) ? bubble() : null;
  if (preview || bird) {
    const decoration = el("div", "live-decoration");
    if (bird) decoration.append(bird);
    if (preview) decoration.append(preview);
    root.prepend(decoration);
  }
  if (b) root.prepend(b);
  const previewLine = preview?.querySelector<HTMLElement>(".live-preview-line");
  if (previewLine) previewLine.scrollTop = previewLine.scrollHeight;
  if (capsule.parentNode !== root) root.append(capsule);
  mochi.setState(
    state.phase === "thinking" || state.voice?.phase === "thinking"
      ? "thinking"
      : "idle",
  );
  wake();
  // Where the mouse is taken, once the sizes have settled.
  setTimeout(reportHot, 60);
  setTimeout(reportHot, 420);
}

function reportHot() {
  if (!visible) {
    void FlowBridge.pillHot([]);
    return;
  }
  const rects: [number, number, number, number][] = [];
  const W = window.innerWidth;
  const H = window.innerHeight;
  const open = look() !== "resting";
  // The pill: a generous zone around the small resting one, the capsule once open.
  if (state.edge === "bottom" || state.edge === "top") {
    const w = open ? 220 : 96;
    const h = open ? 46 : 26;
    rects.push([(W - w) / 2, state.edge === "top" ? 0 : H - h, w, h]);
  } else if (state.edge === "bottom-left") {
    const w = open ? 220 : 96;
    const h = open ? 46 : 26;
    rects.push([0, H - h, w, h]);
  } else if (state.edge === "bottom-right") {
    const w = open ? 220 : 96;
    const h = open ? 46 : 26;
    rects.push([W - w, H - h, w, h]);
  } else {
    const w = open ? 46 : 26;
    const h = open ? 220 : 96;
    rects.push([state.edge === "left" ? 0 : W - w, (H - h) / 2, w, h]);
  }
  const b = root.querySelector<HTMLElement>(".bubble");
  if (b) {
    const r = b.getBoundingClientRect();
    rects.push([r.left - 6, r.top - 6, r.width + 12, r.height + 12]);
  }
  void FlowBridge.pillHot(rects);
}

// ── Hover ─────────────────────────────────────────────────────────────────────

function setHovered(inside: boolean) {
  if (inside) {
    if (unhover !== null) {
      clearTimeout(unhover);
      unhover = null;
    }
    if (!hovered) {
      hovered = true;
      void FlowBridge.pillHover(true);
      render();
    }
  } else if (hovered && unhover === null) {
    // A short grace, to move from the pill to its bubble.
    unhover = window.setTimeout(() => {
      unhover = null;
      hovered = false;
      commandsOpen = false;
      tooltip = null;
      void FlowBridge.pillHover(false);
      render();
    }, 250);
  }
}

document.addEventListener("pointermove", (e) => {
  const overPill =
    capsule?.contains(e.target as Node) ||
    (e.target as HTMLElement)?.closest?.(".bubble");
  const near = capsule ? distanceTo(capsule, e.clientX, e.clientY) < 14 : false;
  setHovered(Boolean(overPill || near));
});
document.addEventListener("pointerleave", () => setHovered(false));

function distanceTo(elm: HTMLElement, x: number, y: number): number {
  const r = elm.getBoundingClientRect();
  const dx = Math.max(r.left - x, 0, x - r.right);
  const dy = Math.max(r.top - y, 0, y - r.bottom);
  return Math.hypot(dx, dy);
}

// ── Drag: hold the pill and move it; let go and it sticks to the nearest edge ──

let press: { x: number; y: number; id: number } | null = null;
let dragging = false;
let justDragged = false;

root.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || !capsule?.contains(e.target as Node)) return;
  press = { x: e.clientX, y: e.clientY, id: e.pointerId };
});
document.addEventListener("pointermove", (e) => {
  if (
    !press ||
    dragging ||
    Math.hypot(e.clientX - press.x, e.clientY - press.y) < 6
  )
    return;
  dragging = true;
  try {
    root.setPointerCapture(press.id);
  } catch {
    // The pointer is already gone: the drag ends on the next pointerup anyway.
  }
  void FlowBridge.pillDragStart(press.x, press.y);
});
function release() {
  press = null;
  if (!dragging) return;
  dragging = false;
  // The click that follows this pointerup must not press a button of the pill.
  justDragged = true;
  setTimeout(() => (justDragged = false), 0);
  void FlowBridge.pillDragEnd();
}
document.addEventListener("pointerup", release);
document.addEventListener("pointercancel", release);
document.addEventListener(
  "click",
  (e) => {
    if (!justDragged) return;
    e.stopPropagation();
    e.preventDefault();
  },
  true,
);

// ── The animation loop (only while something moves) ───────────────────────────

let frame: number | null = null;
let last = performance.now();

function animating(): boolean {
  return visible && look() !== "resting";
}

/** Where dot `i` goes: the voice, a slow wave while thinking, a lively one while Coucou speaks. */
function dotGoal(now: number, i: number): number {
  // Reduced motion: the dots hold a level while Coucou thinks or speaks; only your own voice moves them.
  if (
    reducedMotion() &&
    state.phase !== "listening" &&
    state.phase !== "locked"
  ) {
    const v = state.voice?.phase;
    if (state.phase === "thinking" || v === "thinking") return 0.3;
    if (v === "speaking") return speaking ? 0.3 : 0.05;
    if (v === "listening") return 0.1;
  }
  if (state.phase === "thinking")
    return 0.25 + 0.25 * Math.sin(now / 160 - i * 0.7);
  if (state.phase === "listening" || state.phase === "locked") return target[i];
  switch (state.voice?.phase) {
    case "thinking":
      return 0.25 + 0.25 * Math.sin(now / 160 - i * 0.7);
    case "speaking":
      return speaking
        ? 0.2 +
            0.35 *
              Math.abs(
                Math.sin(now / 110 + i * 1.3) * Math.sin(now / 270 - i * 0.6),
              )
        : 0.05;
    case "listening":
      // The voice command sends the microphone's bands: the dots follow the voice over a slow wave.
      return Math.max(target[i], 0.08 + 0.08 * Math.sin(now / 400 - i * 0.5));
    default:
      return 0;
  }
}

function tick(now: number) {
  frame = null;
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  const l = look();
  // The dots: follow the voice, or a slow wave while thinking.
  for (let i = 0; i < BANDS; i++) {
    const goal = dotGoal(now, i);
    levels[i] += (goal - levels[i]) * Math.min(1, dt * 14);
    const bar = barsEl.children[i] as HTMLElement;
    const size = 3.4 + 16 * Math.max(0, levels[i]);
    if (vertical()) bar.style.width = `${size}px`;
    else bar.style.height = `${size}px`;
  }
  // Mochi: his eyes wander while you speak; still while only a call shows.
  if (l !== "note" || hovered) {
    mochi.lookX = reducedMotion() ? 0 : Math.sin(now / 900) * 0.6;
    mochi.lookY = reducedMotion() ? 0 : Math.cos(now / 1300) * 0.3;
    mochi.update(dt);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const size = 22 / 0.6;
    if (mochiCanvas.width !== Math.round(size * dpr)) {
      mochiCanvas.width = Math.round(size * dpr);
      mochiCanvas.height = Math.round(size * dpr);
    }
    const ctx = mochiCanvas.getContext("2d");
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      mochi.draw(ctx, size, size);
    }
  }
  const c = root.querySelector<HTMLElement>("[data-clock]");
  if (c && state.noteStartedAt)
    c.textContent = clock((Date.now() - state.noteStartedAt) / 1000);
  if (animating()) {
    // A call alone: one frame a second is enough for its clock.
    const still =
      reducedMotion() &&
      state.phase !== "listening" &&
      state.phase !== "locked";
    if ((l === "note" && !hovered) || still) setTimeout(() => wake(), 1000);
    else frame = requestAnimationFrame(tick);
  }
}

function wake() {
  if (frame === null && visible) {
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }
}

// ── « OK Coucou » speaks ──────────────────────────────────────────────────────

interface Say {
  id: number;
  text: string;
  lang: string | null;
  /** ElevenLabs' MP3, base64. */
  audio: string | null;
  gender: "female" | "male";
}

let speaking = false;

/** The system's voice in the answer's language, a woman's or a man's when the system says. */
function systemVoice(
  lang: string | null,
  gender: string,
): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis?.getVoices() ?? [];
  const want = (lang ?? navigator.language).toLowerCase();
  const short = want.split("-")[0];
  const inLang = voices
    .filter((v) => v.lang.toLowerCase() === want)
    .concat(
      voices.filter(
        (v) =>
          v.lang.toLowerCase().split(/[-_]/)[0] === short &&
          v.lang.toLowerCase() !== want,
      ),
    );
  const female =
    /(female|woman|zira|hortense|julie|denise|aria|jenny|samantha|amelie|eloise)/i;
  const male = /(male|man\b|david|paul|guy|henri|claude|mark|thomas)/i;
  const pick = inLang.find((v) =>
    gender === "male"
      ? male.test(v.name) && !female.test(v.name)
      : female.test(v.name),
  );
  return pick ?? inLang[0] ?? null;
}

async function sayWithSystem(
  text: string,
  lang: string | null,
  gender: string,
): Promise<void> {
  const synth = window.speechSynthesis;
  if (synth && synth.getVoices().length === 0) {
    await new Promise<void>((r) => {
      synth.addEventListener("voiceschanged", () => r(), { once: true });
      setTimeout(r, 600);
    });
  }
  if (synth && synth.getVoices().length > 0) {
    await new Promise<void>((resolve) => {
      const u = new SpeechSynthesisUtterance(text);
      const voice = systemVoice(lang, gender);
      if (voice) u.voice = voice;
      u.lang = voice?.lang ?? lang ?? navigator.language;
      u.onend = () => resolve();
      u.onerror = () => resolve();
      synth.cancel();
      synth.speak(u);
    });
    return;
  }
  await FlowBridge.sayNative(text, lang);
}

let currentAudio: HTMLAudioElement | null = null;

/** J14.3: corta a fala em curso (a do sistema e a da ElevenLabs). */
function stopSpeaking() {
  window.speechSynthesis?.cancel();
  currentAudio?.pause();
  currentAudio = null;
}

async function sayMp3(base64: string): Promise<boolean> {
  try {
    const audio = new Audio(`data:audio/mpeg;base64,${base64}`);
    currentAudio = audio;
    await audio.play();
    await new Promise<void>((resolve) => {
      audio.onended = () => resolve();
      audio.onerror = () => resolve();
      // J14.3: o Parar pausa o áudio, e pausa não dispara "ended".
      audio.onpause = () => resolve();
    });
    return true;
  } catch {
    return false;
  }
}

async function say(s: Say) {
  speaking = true;
  wake();
  try {
    if (!(s.audio && (await sayMp3(s.audio))))
      await sayWithSystem(s.text, s.lang, s.gender);
  } finally {
    speaking = false;
    void FlowBridge.voiceDone(s.id);
  }
}

// ── Boot ──────────────────────────────────────────────────────────────────────

function updateTitle() {
  document.title = `${t("Dictation")} - ${PRODUCT_NAME}`;
}

async function main() {
  const boot = await Bridge.boot();
  setLanguage(resolveLanguage(boot?.settings.language, systemLanguages()));
  updateTitle();
  const status = await FlowBridge.status();
  if (status) platform = status.platform;
  state = (await FlowBridge.pillState()) ?? state;
  // Escondida: dictation still works, the pill never shows (Rust keeps the window hidden too).
  const shows = (s: PillState) =>
    s.edge !== "hidden" &&
    (s.enabled ||
      s.noteStartedAt !== null ||
      s.announcement !== null ||
      s.voice !== null ||
      !!s.micOpen ||
      s.phase !== "idle");
  visible = shows(state);
  render();
  void onEvent<PillState>("pill-state", (s) => {
    const wasHearing = state.voice?.phase === "listening";
    state = s;
    visible = shows(s);
    if (
      s.phase === "listening" ||
      (s.voice?.phase === "listening" && !wasHearing)
    )
      target.fill(0);
    render();
  });
  void onEvent<number[]>("pill-bands", (bands) => {
    for (let i = 0; i < BANDS; i++) target[i] = bands[i] ?? 0;
    wake();
  });
  void onEvent<boolean>("pill-visible", (v) => {
    visible = v;
    if (!v) {
      hovered = false;
      commandsOpen = false;
      tooltip = null;
    }
    render();
  });
  // Windows: the cursor poll tells when the pointer is over the pill.
  void onEvent<boolean>("pill-pointer", (inside) => {
    if (!inside) setHovered(false);
  });
  void onEvent<Say>("voice-say", (s) => void say(s));
  void onEvent<null>("voice-stop", () => stopSpeaking());
  void onEvent<Settings>("settings-changed", (s) => {
    setLanguage(resolveLanguage(s.language, systemLanguages()));
    updateTitle();
    render();
  });
}

void main();
