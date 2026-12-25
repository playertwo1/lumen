// Flow dictation's pill (pill.html). Port of FlowPillView (FlowPill.swift).
//
// What it shows comes whole from Rust in `pill-state` events; the nine dots
// come in `pill-bands` about 30 times a second while you speak. The page tells
// Rust where the pill and its bubble are (`pill_hot`), so the rest of the
// window lets clicks through; it draws only while something moves.

import "./pill.css";
import "./command-button-labels";
import { Bridge, onEvent } from "../core/bridge";
import {
  CommandButtons,
  FlowBridge,
  clock,
  type Announcement,
  type CommandButton,
  type Edge,
  type PillState,
  type VoiceView,
} from "../core/flow";
import type { Settings } from "../core/state";
import { BotEngine, hexToRGB } from "../lumen/compass-engine";
import {
  isMascotStaticMotion,
  subscribeMascotPreferences,
} from "../lumen/mascots/preferences";
import { onReducedMotionChange, reducedMotion } from "../core/motion";
import scopedI18n from "virtual:i18n-scope/pill";
import {
  LUMEN_WINDOWS,
  PRODUCT_NAME,
  registerCatalog,
  resolveLanguage,
  setLanguage,
  systemLanguages,
  t,
} from "../i18n/runtime";
import { icon as svgIcon, keyLabel } from "../hub/ui-shared";
import { decorativeCanvas } from "../views/dom";
import { resetLivePreviewState, syncLivePreviewCard } from "./live-preview";
import { announce, ensureLiveRegions } from "../core/live-region";
import { wireToolbar, type ToolbarHandle } from "../views/a11y-toolbar";

registerCatalog(scopedI18n.strings);

type MascotModule = typeof import("./mascot");
type MascotController = import("./mascot").MascotController;
let mascotModule: MascotModule | null = null;
let mascotLoad: Promise<MascotModule> | null = null;
let mascotController: MascotController | null = null;

const KNOWN_MASCOT_IDS = new Set([
  "caninde",
  "azul",
  "vermelha",
  "de_lear",
  "maracana",
]);

function needsMascot(s: PillState): boolean {
  return (
    !!s.mascot &&
    KNOWN_MASCOT_IDS.has(s.mascot) &&
    s.edge !== "hidden" &&
    (s.phase === "listening" || s.phase === "locked" || s.phase === "thinking")
  );
}

function isStaleLivePreview(
  prev: PillState["livePreview"],
  next: PillState["livePreview"],
): boolean {
  return Boolean(
    prev &&
      next &&
      prev.sessionId !== undefined &&
      next.sessionId !== undefined &&
      prev.sessionId === next.sessionId &&
      prev.seq !== undefined &&
      next.seq !== undefined &&
      next.seq < prev.seq,
  );
}

function syncMascotElement(
  s: PillState,
  existing: HTMLElement | null,
): HTMLElement | null {
  if (!needsMascot(s)) {
    mascotController?.stop();
    return null;
  }
  if (mascotModule) {
    mascotController ??= mascotModule.createMascotController();
    return mascotController.sync({
      mascot: s.mascot,
      phase: s.phase,
      edge: s.edge,
      visible,
      existing,
    });
  }
  if (!mascotLoad) {
    mascotLoad = import("./mascot")
      .then((mod) => {
        mascotModule = mod;
        mascotController ??= mod.createMascotController();
        if (visible && needsMascot(state)) render();
        return mod;
      })
      .catch((err) => {
        mascotLoad = null;
        throw err;
      });
  }
  return null;
}

const RESTING_LENGTH = 44;
const RESTING_THICKNESS = 8;
const OPEN_THICKNESS = 34;
const BANDS = 9;
const TOOLTIP_ID = "pill-tooltip";

const EDGE_PRESETS: readonly {
  edge: Edge;
  icon: string;
  label: () => string;
}[] = [
  { edge: "bottom", icon: "edgeBottom", label: () => t("Bottom") },
  {
    edge: "bottom-left",
    icon: "edgeBottomLeft",
    label: () => t("Bottom-left"),
  },
  {
    edge: "bottom-right",
    icon: "edgeBottomRight",
    label: () => t("Bottom-right"),
  },
  { edge: "left", icon: "edgeLeft", label: () => t("Left") },
  { edge: "right", icon: "edgeRight", label: () => t("Right") },
  { edge: "top", icon: "edgeTop", label: () => t("Top") },
];

let state: PillState = {
  phase: "idle",
  edge: "bottom",
  key: "right_ctrl",
  noteStartedAt: null,
  announcement: null,
  enabled: false,
  voice: null,
};
let platform: "windows" = "windows";
let hovered = false;
let keyboardActive = false;
/** The toolbar shows the command buttons instead of the dictation ones (M2b). */
let commandsOpen = false;
/** The toolbar shows the edge position presets instead of the dictation buttons. */
let edgeMenuOpen = false;
let commandButtons: CommandButton[] = [];
let tooltip: string | null = null;
let tooltipOwnerId: string | null = null;
let tooltipHideTimer: number | null = null;
let tooltipHovered = false;
let tooltipDismissedForId: string | null = null;
let unhover: number | null = null;
let visible = false;
let toolbarHandle: ToolbarHandle | null = null;
let announceToolbarHandle: ToolbarHandle | null = null;
let voiceToolbarHandle: ToolbarHandle | null = null;
let pendingFocusId: string | null = null;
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
  | "edgeMenu"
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
    case "clipboardFailed":
    case "pastedAgain":
      return "message";
    default:
      if (state.voice) return "voice";
      if (state.noteStartedAt) return "note";
      if (!hovered && !keyboardActive) return "resting";
      if (edgeMenuOpen) return "edgeMenu";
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
    case "clipboardFailed":
      return t("Clipboard unavailable");
    case "pastedAgain":
      return t("Last dictation pasted");
    default:
      return null;
  }
}

const MESSAGE_FONT = "500 12px system-ui, 'Segoe UI', sans-serif";
const BADGE_FONT = "600 12px system-ui, 'Segoe UI', sans-serif";
const MAX_MODE_BADGE_WIDTH = 140;

function measure(text: string, font = MESSAGE_FONT): number {
  const c = document.createElement("canvas").getContext("2d");
  if (!c) return text.length * 7;
  c.font = font;
  return Math.ceil(c.measureText(text).width);
}

function modeBadgeLabel(name: string): string {
  const trimmed = name.trim();
  const chars = Array.from(trimmed);
  return chars.length > 14 ? `${chars.slice(0, 13).join("")}…` : trimmed;
}

function modeBadgeInitial(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toLocaleUpperCase() : "";
}

function clampHorizontalLength(desired: number): number {
  if (!(window.innerWidth > 0)) return desired;
  const maxWidth = Math.max(0, window.innerWidth - 8);
  return Math.min(desired, maxWidth);
}

function openLength(l: Look): number {
  const hours = state.noteStartedAt
    ? Date.now() - state.noteStartedAt >= 3_600_000
    : false;
  switch (l) {
    // Mochi and `n` buttons: 60 + 30 each (the dictation toolbar is Mochi and 6: 240).
    case "toolbar":
      return 240;
    case "commands":
      return 60 + 30 * (commandButtons.length + 1);
    case "edgeMenu":
      return 60 + 30 * (EDGE_PRESETS.length + 1);
    case "note":
      return vertical() ? 128 : hours ? 152 : 136;
    case "handsFree":
      if (state.commandMode) {
        return vertical() ? 186 : 204;
      }
      if (state.activeModeName) {
        if (vertical()) return 186;
        const badgeWidth = Math.min(
          MAX_MODE_BADGE_WIDTH,
          measure(modeBadgeLabel(state.activeModeName), BADGE_FONT) + 12,
        );
        return clampHorizontalLength(Math.max(204, 168 + badgeWidth));
      }
      return 158;
    case "message":
      return vertical() ? 76 : measure(messageText() ?? "") + 22 + 9 + 26 + 2;
    case "voice":
      return 118;
    default:
      if (state.commandMode) {
        return vertical() ? 146 : 164;
      }
      if (state.activeModeName) {
        if (vertical()) return 146;
        const badgeWidth = Math.min(
          MAX_MODE_BADGE_WIDTH,
          measure(modeBadgeLabel(state.activeModeName), BADGE_FONT) + 12,
        );
        return clampHorizontalLength(Math.max(164, 128 + badgeWidth));
      }
      return 118;
  }
}

function clearTooltipTimer() {
  if (tooltipHideTimer !== null) {
    clearTimeout(tooltipHideTimer);
    tooltipHideTimer = null;
  }
}

function showTooltip(tip: string, ownerId: string) {
  clearTooltipTimer();
  if (tooltip === tip && tooltipOwnerId === ownerId) return;
  tooltip = tip;
  tooltipOwnerId = ownerId;
  render();
}

function scheduleHideTooltip(ownerId: string) {
  clearTooltipTimer();
  tooltipHideTimer = window.setTimeout(() => {
    tooltipHideTimer = null;
    if (tooltipHovered) return;
    const active = document.activeElement as HTMLElement | null;
    if (active?.id === ownerId && tooltipDismissedForId !== ownerId) return;
    if (tooltipOwnerId === ownerId) {
      tooltip = null;
      tooltipOwnerId = null;
      render();
    }
  }, 150);
}

function dismissTooltip() {
  clearTooltipTimer();
  tooltipHovered = false;
  const active = document.activeElement as HTMLElement | null;
  if (active?.id) tooltipDismissedForId = active.id;
  tooltip = null;
  tooltipOwnerId = null;
  render();
}

function pillButton(
  icon: string,
  tip: string,
  action: () => void,
  opts: {
    id?: string;
    label?: string;
    small?: boolean;
    filled?: boolean;
    active?: boolean;
    expanded?: boolean;
    hasPopup?: string;
  } = {},
): HTMLButtonElement {
  const b = el(
    "button",
    [
      "pbtn",
      opts.small ? "small" : "",
      opts.filled ? "filled" : "",
      opts.active ? "active" : "",
    ]
      .filter(Boolean)
      .join(" "),
  );
  b.setAttribute("type", "button");
  b.type = "button";
  if (opts.id) b.id = opts.id;
  b.setAttribute("aria-label", opts.label ?? tip);
  if (opts.active !== undefined) {
    b.setAttribute("aria-pressed", String(opts.active));
  }
  if (opts.expanded !== undefined) {
    b.setAttribute("aria-expanded", String(opts.expanded));
  }
  if (opts.hasPopup) {
    b.setAttribute("aria-haspopup", opts.hasPopup);
  }
  b.append(svgIcon(icon));
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    action();
  });
  b.addEventListener("pointerenter", () => {
    tooltipDismissedForId = null;
    showTooltip(tip, b.id);
  });
  b.addEventListener("pointerleave", () => {
    scheduleHideTooltip(b.id);
  });
  b.addEventListener("focusin", () => {
    if (tooltipDismissedForId !== b.id) {
      showTooltip(tip, b.id);
    }
  });
  b.addEventListener("focusout", () => {
    if (tooltipDismissedForId === b.id) tooltipDismissedForId = null;
    scheduleHideTooltip(b.id);
  });
  return b;
}

/** A command button: still hoverable and focusable when off, so its tip and description say why. */
function commandButton(b: CommandButton): HTMLButtonElement {
  const tip = b.available ? t(b.label) : `${t(b.label)} · ${b.reason ?? ""}`;
  const btn = pillButton(
    b.icon,
    tip,
    () => {
      if (!b.available || btn.classList.contains("busy")) return;
      btn.classList.add("busy");
      void CommandButtons.run(b.id).then((r) => {
        btn.classList.remove("busy");
        // Um botão de voz devolve texto vazio ao ligar ou terminar: a barra já mostra o que acontece.
        const texto = r ? r.text : t("Commands");
        if (texto) flash(texto);
      });
    },
    { id: `pill-cmd-${b.id}`, label: t(b.label) },
  );
  btn.classList.toggle("off", !b.available);
  btn.setAttribute("aria-disabled", String(!b.available));
  if (!b.available && b.reason) {
    btn.setAttribute("aria-description", b.reason);
  }
  return btn;
}

let flashTimer: number | null = null;
/** The result of a command, in the pill's bubble for a moment. */
function flash(text: string) {
  tooltip = text;
  tooltipOwnerId = null;
  announce(text, { politeness: "polite" });
  render();
  if (flashTimer !== null) clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => {
    flashTimer = null;
    if (tooltip === text) tooltip = null;
    render();
  }, 2200);
}

function collapseToolbar(restorePrior = true) {
  clearTooltipTimer();
  if (unhover !== null) {
    clearTimeout(unhover);
    unhover = null;
  }
  const wasFocused = keyboardActive;
  const wasHovered = hovered;
  hovered = false;
  keyboardActive = false;
  commandsOpen = false;
  edgeMenuOpen = false;
  tooltip = null;
  tooltipOwnerId = null;
  tooltipHovered = false;
  tooltipDismissedForId = null;
  pendingFocusId = null;
  if (wasHovered) void FlowBridge.pillHover(false);
  const focusReleased = wasFocused
    ? FlowBridge.pillFocus(false, restorePrior)
    : Promise.resolve();
  render();
  return focusReleased;
}

function firstAnnouncementButtonId(a: Announcement | null): string | null {
  if (!a) return null;
  if (a.action) return "pill-announce-action";
  if (a.secondaryAction) return "pill-announce-secondary";
  return "pill-announce-close";
}

function defaultFocusTargetId(l: Look): string | null {
  const announceId = firstAnnouncementButtonId(state.announcement);
  if (announceId) return announceId;
  switch (l) {
    case "handsFree":
      return "pill-btn-finish";
    case "note":
      return "pill-btn-stop";
    case "voice":
      return "pill-voice-stop";
    case "commands":
      return "pill-btn-back";
    case "edgeMenu":
      return `pill-edge-${state.edge}`;
    case "toolbar":
      return "pill-btn-dictate";
    default:
      return null;
  }
}

function expandFromKeyboard() {
  if (!visible) return;
  const wasOpen = hovered || keyboardActive;
  if (unhover !== null) {
    clearTimeout(unhover);
    unhover = null;
  }
  keyboardActive = true;
  hovered = true;
  commandsOpen = false;
  edgeMenuOpen = false;
  pendingFocusId = defaultFocusTargetId(look());
  void FlowBridge.pillHover(true);
  void FlowBridge.pillFocus(true, true);
  if (!wasOpen) announce(t("Toolbar opened"), { politeness: "polite" });
  render();
}

async function runPillAction(action: string, id?: number) {
  if (keyboardActive) {
    await collapseToolbar(action !== "hub");
  }
  void FlowBridge.pillAction(action, id);
}

function setCommands(on: boolean) {
  commandsOpen = on;
  edgeMenuOpen = false;
  tooltip = null;
  tooltipOwnerId = null;
  pendingFocusId = on ? "pill-btn-back" : "pill-btn-commands";
  if (on) announce(t("Commands opened"), { politeness: "polite" });
  render();
}

function setEdgeMenu(on: boolean) {
  edgeMenuOpen = on;
  commandsOpen = false;
  tooltip = null;
  tooltipOwnerId = null;
  pendingFocusId = on ? `pill-edge-${state.edge}` : "pill-btn-move";
  if (on) announce(t("Move pill menu opened"), { politeness: "polite" });
  render();
}

function selectEdge(edge: Edge, label: string) {
  edgeMenuOpen = false;
  tooltip = null;
  tooltipOwnerId = null;
  pendingFocusId = "pill-btn-move";
  void FlowBridge.pillSetEdge(edge);
  announce(t("Pill moved to {0}", { 0: label }), { politeness: "polite" });
  render();
}

function handleAnnounceEscape(e: KeyboardEvent) {
  e.preventDefault();
  e.stopPropagation();
  if (state.announcement) {
    runPillAction("dismiss", state.announcement.id);
    return;
  }
  collapseToolbar(true);
}

function handleVoiceEscape(e: KeyboardEvent) {
  e.preventDefault();
  e.stopPropagation();
  void FlowBridge.voiceStop();
  collapseToolbar(true);
}

function handleToolbarEscape(e: KeyboardEvent) {
  e.preventDefault();
  e.stopPropagation();
  if (tooltip !== null && flashTimer === null && !state.announcement) {
    dismissTooltip();
    return;
  }
  if (edgeMenuOpen) {
    setEdgeMenu(false);
    return;
  }
  if (commandsOpen) {
    setCommands(false);
    return;
  }
  if (state.announcement) {
    runPillAction("dismiss", state.announcement.id);
    return;
  }
  collapseToolbar(true);
}

/** Opens the command buttons with the list as Rust sees it now (a tool may be off, or paused). */
async function openCommands() {
  commandButtons = await CommandButtons.list();
  setCommands(true);
}

const barsEl = el("span", "bars");
for (let i = 0; i < BANDS; i++) barsEl.append(el("i"));

function resetBarStyles() {
  for (let i = 0; i < BANDS; i++) {
    const bar = barsEl.children[i] as HTMLElement;
    bar.style.width = "";
    bar.style.height = "";
  }
}

function noteClock(): HTMLElement {
  const span = el("span", "clock");
  span.dataset.clock = "1";
  span.textContent = clock(
    (Date.now() - (state.noteStartedAt ?? Date.now())) / 1000,
  );
  return span;
}

/** Quem o botão de voz da pílula atende enquanto ouve, ou null (ditado mãos-livres). */
function agenteLabel(): string | null {
  switch (state.agente) {
    case "pc":
      return t("Talking to the PC agent");
    case "web":
      return t("Talking to web browsing");
    default:
      return null;
  }
}

function toolbarLabel(l: Look): string | null {
  switch (l) {
    case "toolbar":
      return t("Dictation toolbar");
    case "commands":
      return t("Commands");
    case "edgeMenu":
      return t("Move pill");
    case "handsFree":
      return (
        agenteLabel() ??
        (state.commandMode
          ? t("Hands-free command mode")
          : t("Hands-free dictation"))
      );
    case "note":
      return LUMEN_WINDOWS
        ? state.noteMode === "idea"
          ? "Ditando ideia (microfone)"
          : "Gravando reunião (microfone e áudio do sistema)"
        : t("Call recording");
    default:
      return null;
  }
}

function modeBadge(name: string): HTMLElement {
  const badge = el(
    "span",
    vertical() ? "command-badge compact" : "command-badge",
  );
  const fullLabel = `Modo: ${name}`;
  badge.dataset.modeBadge = "true";
  badge.title = fullLabel;
  badge.setAttribute("aria-label", fullLabel);
  badge.textContent = vertical()
    ? modeBadgeInitial(name)
    : modeBadgeLabel(name);
  return badge;
}

function commandBadge(): HTMLElement {
  if (vertical()) {
    const badge = el("span", "command-badge compact");
    badge.setAttribute("aria-hidden", "true");
    badge.append(svgIcon("pencil"));
    return badge;
  }
  return el("span", "command-badge", t("Edit"));
}

function content(l: Look): HTMLElement {
  const c = el("div", "content");
  const key = keyLabel(state.key, platform);
  switch (l) {
    case "resting": {
      const trigger = el("button", "pill-trigger");
      trigger.setAttribute("type", "button");
      trigger.type = "button";
      trigger.id = "pill-trigger";
      trigger.setAttribute("aria-label", t("Dictation toolbar"));
      trigger.setAttribute("aria-expanded", "false");
      trigger.addEventListener("click", (e) => {
        e.stopPropagation();
        if (e.detail > 0) {
          setHovered(true);
        } else {
          expandFromKeyboard();
        }
      });
      return trigger;
    }
    case "toolbar": {
      c.style.gap = "4px";
      const m = mochiSlot();
      m.style.margin = vertical() ? "0 0 5px" : "0 5px 0 0";
      c.append(
        m,
        pillButton(
          "mic",
          t("Dictate · {0}", { 0: key }),
          () => runPillAction("dictate"),
          { id: "pill-btn-dictate", label: t("Dictate") },
        ),
        pillButton(
          "record",
          LUMEN_WINDOWS
            ? "Gravar reunião (microfone e áudio do sistema)"
            : t("Record a call"),
          () => runPillAction("note"),
          {
            id: "pill-btn-note",
            label: LUMEN_WINDOWS ? "Gravar reunião" : t("Record a call"),
          },
        ),
        pillButton(
          "copy",
          "Copiar último ditado",
          () => runPillAction("copyLast"),
          {
            id: "pill-btn-copy",
            label: "Copiar último ditado",
          },
        ),
        pillButton("window", t("Open Coucou"), () => runPillAction("hub"), {
          id: "pill-btn-hub",
          label: t("Open Coucou"),
        }),
        pillButton("bolt", t("Commands"), () => void openCommands(), {
          id: "pill-btn-commands",
          label: t("Commands"),
          expanded: false,
          hasPopup: "true",
        }),
        pillButton("move", t("Move pill"), () => setEdgeMenu(true), {
          id: "pill-btn-move",
          label: t("Move pill"),
          expanded: false,
          hasPopup: "menu",
        }),
      );
      break;
    }
    case "commands": {
      c.style.gap = "4px";
      const m = mochiSlot();
      m.style.margin = vertical() ? "0 0 5px" : "0 5px 0 0";
      c.append(
        m,
        pillButton("chevronLeft", t("Back"), () => setCommands(false), {
          id: "pill-btn-back",
          label: t("Back"),
        }),
      );
      for (const b of commandButtons) c.append(commandButton(b));
      break;
    }
    case "edgeMenu": {
      c.style.gap = "4px";
      const m = mochiSlot();
      m.style.margin = vertical() ? "0 0 5px" : "0 5px 0 0";
      c.append(
        m,
        pillButton("chevronLeft", t("Back"), () => setEdgeMenu(false), {
          id: "pill-edge-back",
          label: t("Back"),
        }),
      );
      for (const preset of EDGE_PRESETS) {
        const edgeLabel = preset.label();
        c.append(
          pillButton(
            preset.icon,
            edgeLabel,
            () => selectEdge(preset.edge, edgeLabel),
            {
              id: `pill-edge-${preset.edge}`,
              label: edgeLabel,
              active: state.edge === preset.edge,
            },
          ),
        );
      }
      break;
    }
    case "handsFree":
      c.append(
        pillButton("x", t("Cancel"), () => runPillAction("cancel"), {
          id: "pill-btn-cancel",
          label: t("Cancel"),
          small: true,
        }),
        ...(state.commandMode
          ? [commandBadge()]
          : state.activeModeName
            ? [modeBadge(state.activeModeName)]
            : []),
        barsEl,
        pillButton(
          "check",
          state.agente ? t("Send") : t("Paste · or press {0}", { 0: key }),
          () => runPillAction("finish"),
          {
            id: "pill-btn-finish",
            label: state.agente ? t("Send") : t("Paste"),
            small: true,
            filled: true,
          },
        ),
      );
      break;
    case "message":
      if (vertical()) {
        const icon = el("span", "pill-msg-icon");
        icon.append(svgIcon(state.phase === "failed" ? "mic" : "copy"));
        c.append(mochiSlot(), icon);
      } else {
        c.append(mochiSlot(), el("span", "message", messageText() ?? ""));
      }
      break;
    case "note": {
      c.style.gap = vertical() ? "6px" : "8px";
      const stop = el("button", "stop");
      stop.setAttribute("type", "button");
      stop.type = "button";
      stop.id = "pill-btn-stop";
      stop.title = t("Stop");
      stop.setAttribute("aria-label", t("Stop"));
      stop.append(el("i"));
      stop.addEventListener("click", (e) => {
        e.stopPropagation();
        runPillAction("stopNote");
      });
      c.append(mochiSlot(), el("span", "rec"), noteClock(), stop);
      break;
    }
    default:
      if (state.commandMode) {
        c.append(mochiSlot(), commandBadge(), barsEl);
      } else if (state.activeModeName) {
        c.append(mochiSlot(), modeBadge(state.activeModeName), barsEl);
      } else {
        c.append(mochiSlot(), barsEl);
      }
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
    icon.dataset.icon = a.icon;
    icon.style.setProperty("--pill-announce-tint", a.tint);
    b.append(icon, el("span", "text", a.text));
    if (a.action || a.secondaryAction) {
      const actions = el("div", "bubble-actions");
      if (a.action) {
        const act = el("button", "act", a.action);
        act.id = "pill-announce-action";
        act.setAttribute("type", "button");
        act.type = "button";
        act.setAttribute("aria-label", a.action);
        act.addEventListener("click", () =>
          runPillAction("announcement", a.id),
        );
        actions.append(act);
      }
      if (a.secondaryAction) {
        const sec = el("button", "act secondary", a.secondaryAction);
        sec.id = "pill-announce-secondary";
        sec.setAttribute("type", "button");
        sec.type = "button";
        sec.setAttribute("aria-label", a.secondaryAction);
        sec.addEventListener("click", () =>
          runPillAction("announcementSecondary", a.id),
        );
        actions.append(sec);
      }
      b.append(actions);
    }
    const close = el("button", "close");
    close.id = "pill-announce-close";
    close.setAttribute("type", "button");
    close.type = "button";
    close.title = t("Close");
    close.setAttribute("aria-label", t("Close"));
    close.append(svgIcon("x"));
    close.addEventListener("click", () => runPillAction("dismiss", a.id));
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
    stop.id = "pill-voice-stop";
    stop.setAttribute("type", "button");
    stop.type = "button";
    stop.setAttribute("aria-label", t("Stop"));
    stop.addEventListener("click", () => void FlowBridge.voiceStop());
    b.append(stop);
    return b;
  }
  const text = tooltip ?? (vertical() ? messageText() : null);
  if (!text) return null;
  const tipEl = el("div", "bubble", text);
  if (tooltip !== null) {
    tipEl.id = TOOLTIP_ID;
    tipEl.setAttribute("role", "tooltip");
    tipEl.addEventListener("pointerenter", () => {
      tooltipHovered = true;
      clearTooltipTimer();
      setHovered(true);
    });
    tipEl.addEventListener("pointerleave", () => {
      tooltipHovered = false;
      if (tooltipOwnerId) scheduleHideTooltip(tooltipOwnerId);
    });
  }
  return tipEl;
}

// ── Drawing ───────────────────────────────────────────────────────────────────

let capsule: HTMLElement | null = null;
let liveDecoration: HTMLElement | null = null;
let livePreviewEl: HTMLElement | null = null;
let mascotEl: HTMLElement | null = null;
let announceBubble: HTMLElement | null = null;
let voiceBubble: HTMLElement | null = null;
let lastKey = "";
let lastVertical: boolean | null = null;
let lastAnnounceKey = "";
let lastAnnouncedMessage = "";
let lastAnnouncedBanner = "";
let lastAnnouncedVoice = "";
let lastAnnouncedActivity = "";
let wasRecordingNote = false;

function hasVoiceBubble(v: VoiceView | null): v is VoiceView {
  return Boolean(v && (v.heard || v.answer || v.phase === "listening"));
}

function updateVoiceBubble(b: HTMLElement, v: VoiceView) {
  const stop = b.querySelector<HTMLButtonElement>("#pill-voice-stop");
  const heardText = v.heard || (!v.answer ? t("Listening…") : "");
  let heardEl = b.querySelector<HTMLElement>(".heard");
  if (heardText) {
    if (!heardEl) {
      heardEl = el("span", "heard");
      const answerEl = b.querySelector<HTMLElement>(".answer");
      b.insertBefore(heardEl, answerEl ?? stop);
    }
    if (heardEl.textContent !== heardText) {
      heardEl.textContent = heardText;
    }
  } else if (heardEl) {
    heardEl.remove();
  }

  let answerEl = b.querySelector<HTMLElement>(".answer");
  if (v.answer) {
    if (!answerEl) {
      answerEl = el("span", "answer");
      b.insertBefore(answerEl, stop);
    }
    if (answerEl.textContent !== v.answer) {
      answerEl.textContent = v.answer;
    }
  } else if (answerEl) {
    answerEl.remove();
  }

  if (stop) {
    const stopLabel = t("Stop");
    if (stop.textContent !== stopLabel) stop.textContent = stopLabel;
    stop.setAttribute("aria-label", stopLabel);
  }
  b.setAttribute("aria-label", t("Voice command"));
}

function announcementKey(a: Announcement | null): string {
  if (!a) return "";
  return `${a.id}|${a.icon}|${a.tint}|${a.text}|${a.action ?? ""}|${a.actionId ?? ""}|${a.secondaryAction ?? ""}|${a.secondaryActionId ?? ""}|${t("Close")}`;
}

function destroyAnnounceBanner() {
  announceToolbarHandle?.destroy();
  announceToolbarHandle = null;
  announceBubble?.remove();
  announceBubble = null;
  lastAnnounceKey = "";
}

function destroyVoiceBubble() {
  voiceToolbarHandle?.destroy();
  voiceToolbarHandle = null;
  voiceBubble?.remove();
  voiceBubble = null;
}

function activityAnnouncement(): { key: string; text: string } | null {
  switch (state.phase) {
    case "listening":
      return state.commandMode
        ? { key: "phase:listening:command", text: "Modo Comando: ouvindo" }
        : { key: "phase:listening", text: t("Listening") };
    case "locked":
      return {
        key: state.agente
          ? `phase:locked:${state.agente}`
          : state.commandMode
            ? "phase:locked:command"
            : "phase:locked",
        text:
          agenteLabel() ??
          (state.commandMode
            ? "Modo Comando: mãos livres"
            : t("Hands-free dictation")),
      };
    case "thinking":
      return state.commandMode
        ? {
            key: "phase:thinking:command",
            text: "Modo Comando: transformando…",
          }
        : { key: "phase:thinking", text: t("Thinking…") };
    default:
      break;
  }
  if (state.voice?.phase === "listening") {
    return { key: "voice:listening", text: t("Listening") };
  }
  if (state.voice?.phase === "thinking") {
    return { key: "voice:thinking", text: t("Thinking…") };
  }
  return null;
}

function syncAnnouncements() {
  const msg = messageText();
  const a = state.announcement;
  if (msg) {
    const key = `${state.phase}|${msg}`;
    if (key !== lastAnnouncedMessage) {
      lastAnnouncedMessage = key;
      const suppressDuplicate =
        state.phase === "clipboardFailed" && Boolean(a?.text);
      if (!suppressDuplicate) {
        announce(msg, {
          politeness:
            state.phase === "failed" || state.phase === "clipboardFailed"
              ? "assertive"
              : "polite",
        });
      }
    }
  } else {
    lastAnnouncedMessage = "";
  }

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

  const activity = activityAnnouncement();
  if (activity) {
    if (activity.key !== lastAnnouncedActivity) {
      lastAnnouncedActivity = activity.key;
      announce(activity.text, { politeness: "polite" });
    }
  } else {
    lastAnnouncedActivity = "";
  }

  const isRecordingNote = state.noteStartedAt !== null;
  if (isRecordingNote !== wasRecordingNote) {
    wasRecordingNote = isRecordingNote;
    if (isRecordingNote) {
      const noteMsg = LUMEN_WINDOWS
        ? state.noteMode === "idea"
          ? "Ditando ideia (microfone)"
          : "Gravando reunião (microfone e áudio do sistema)"
        : t("Call recording");
      announce(noteMsg, { politeness: "polite" });
    } else {
      announce(t("Stopped."), { politeness: "polite" });
    }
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

function syncTooltipDescribedBy() {
  if (!capsule) return;
  const hasTip = Boolean(
    tooltip !== null && root.querySelector(`#${TOOLTIP_ID}`),
  );
  for (const btn of capsule.querySelectorAll("button")) {
    if (hasTip && tooltipOwnerId && btn.id === tooltipOwnerId) {
      btn.setAttribute("aria-describedby", TOOLTIP_ID);
    } else if (btn.getAttribute("aria-describedby") === TOOLTIP_ID) {
      btn.removeAttribute("aria-describedby");
    }
  }
}

function render() {
  if (!visible) {
    if (wasRecordingNote && state.noteStartedAt === null) {
      announce(t("Stopped."), { politeness: "polite" });
    }
    if (frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
    if (noteWakeTimer !== null) {
      clearTimeout(noteWakeTimer);
      noteWakeTimer = null;
    }
    mascotController?.stop();
    mascotEl = null;
    livePreviewEl = null;
    liveDecoration?.remove();
    liveDecoration = null;
    resetLivePreviewState();
    root.style.display = "none";
    toolbarHandle?.destroy();
    toolbarHandle = null;
    destroyAnnounceBanner();
    destroyVoiceBubble();
    capsule = null;
    lastKey = "";
    delete root.dataset.pillLayout;
    delete root.dataset.pillPhase;
    delete root.dataset.mascot;
    setExpandedWidth(null);
    root.replaceChildren();
    lastAnnouncedMessage = "";
    lastAnnouncedBanner = "";
    lastAnnouncedVoice = "";
    lastAnnouncedActivity = "";
    wasRecordingNote = false;
    void FlowBridge.pillHot([]);
    return;
  }
  syncAnnouncements();
  root.style.display = "flex";
  const l = look();
  const open = l !== "resting";
  const preview = syncLivePreviewCard(livePreviewEl, state);
  livePreviewEl = preview;
  const bird = syncMascotElement(state, mascotEl);
  mascotEl = bird;
  const hasPreview = Boolean(preview);
  const expanded =
    (state.phase === "listening" ||
      state.phase === "locked" ||
      state.phase === "thinking") &&
    Boolean(preview || bird);
  const layout = expanded
    ? "expanded"
    : l === "resting"
      ? "resting"
      : l === "live" || l === "handsFree"
        ? "compact"
        : l;
  const baseLength = open ? openLength(l) : RESTING_LENGTH;
  const length =
    expanded && hasPreview && !vertical()
      ? Math.min(420, Math.max(baseLength, (window.innerWidth || 420) - 8))
      : baseLength;
  const thickness = open ? OPEN_THICKNESS : RESTING_THICKNESS;
  const isVertical = vertical();
  root.className = `${state.edge}${isVertical ? " vertical" : ""}`;
  root.dataset.pillLayout = layout;
  root.dataset.pillPhase = state.phase;
  if (!root.dataset.pillTheme) root.dataset.pillTheme = "system";
  setExpandedWidth(expanded && !isVertical ? length : null);
  if (bird?.dataset.mascot) {
    root.dataset.mascot = bird.dataset.mascot;
  } else {
    delete root.dataset.mascot;
  }
  if (lastVertical !== null && lastVertical !== isVertical) {
    resetBarStyles();
  }
  lastVertical = isVertical;
  const key = `${l}|${commandButtons.map((b) => b.id + b.available).join(",")}|${state.edge}|${state.phase}|${state.agente ?? ""}|${state.commandMode ? 1 : 0}|${state.activeModeName ?? ""}|${state.key}|${state.noteStartedAt}|${platform}|${state.voice?.phase ?? ""}|${state.micOpen ? 1 : 0}`;
  const active = document.activeElement as HTMLElement | null;
  const hadFocusInAnnounce = Boolean(
    active && announceBubble?.contains(active),
  );
  const hadFocusInVoice = Boolean(active && voiceBubble?.contains(active));
  const hadFocusInCapsule = Boolean(active && capsule?.contains(active));
  const hadFocusInRoot = Boolean(active && root.contains(active));
  const focusRestoreId = hadFocusInRoot && active?.id ? active.id : null;
  if (!capsule || key !== lastKey) {
    lastKey = key;
    toolbarHandle?.destroy();
    toolbarHandle = null;
    if (!capsule) {
      capsule = el("div", "capsule");
    }
    const nextContent = content(l);
    capsule.replaceChildren(nextContent);
    const label = toolbarLabel(l);
    if (label) {
      toolbarHandle = wireToolbar({
        toolbar: nextContent,
        label,
        orientation: vertical() ? "vertical" : "horizontal",
        onEscape: handleToolbarEscape,
      });
    }
  }
  capsule.classList.toggle("open", open);
  capsule.classList.toggle("handsfree", l === "handsFree");
  capsule.classList.toggle("command-mode", Boolean(state.commandMode));
  capsule.classList.toggle("expanded", expanded);
  capsule.dataset.pillLayout = layout;
  capsule.dataset.pillPhase = state.phase;
  if (bird?.dataset.mascot) {
    capsule.dataset.mascot = bird.dataset.mascot;
  } else {
    delete capsule.dataset.mascot;
  }
  // J14.3: um ponto vermelho enquanto o microfone da voz está aberto.
  capsule.classList.toggle("mic-open", !!state.micOpen);
  capsule.title = state.micOpen ? t("Microphone on") : "";
  requestAnimationFrame(() => {
    if (!capsule) return;
    capsule.style.width = `${vertical() ? thickness : length}px`;
    capsule.style.height = `${vertical() ? length : thickness}px`;
  });
  if (capsule.parentNode !== root) root.append(capsule);
  // Bubble first in the DOM: the flex direction puts it beside the pill. The
  // capsule itself stays attached: taking it out and back in re-fires
  // pointerenter on the button under the cursor, which renders again, in a
  // loop that also eats every click (the press and the release land on a
  // node that was removed in between).
  const nextAnnounceKey = announcementKey(state.announcement);
  if (state.announcement) {
    destroyVoiceBubble();
    for (const old of root.querySelectorAll(".bubble")) {
      if (old !== announceBubble) old.remove();
    }
    if (!announceBubble || nextAnnounceKey !== lastAnnounceKey) {
      destroyAnnounceBanner();
      const nextBubble = bubble();
      if (nextBubble) {
        announceBubble = nextBubble;
        lastAnnounceKey = nextAnnounceKey;
        root.prepend(nextBubble);
        announceToolbarHandle = wireToolbar({
          toolbar: nextBubble,
          label: state.announcement.text,
          orientation: "horizontal",
          onEscape: handleAnnounceEscape,
        });
      }
    } else if (announceBubble.parentNode !== root) {
      root.prepend(announceBubble);
    }
  } else if (!preview && !bird && hasVoiceBubble(state.voice)) {
    destroyAnnounceBanner();
    for (const old of root.querySelectorAll(".bubble")) {
      if (old !== voiceBubble) old.remove();
    }
    if (!voiceBubble) {
      const nextBubble = bubble();
      if (nextBubble) {
        voiceBubble = nextBubble;
        root.prepend(nextBubble);
        voiceToolbarHandle = wireToolbar({
          toolbar: nextBubble,
          label: t("Voice command"),
          orientation: "horizontal",
          onEscape: handleVoiceEscape,
        });
      }
    } else {
      updateVoiceBubble(voiceBubble, state.voice);
      if (voiceBubble.parentNode !== root) {
        root.prepend(voiceBubble);
      }
    }
  } else {
    destroyAnnounceBanner();
    destroyVoiceBubble();
    for (const old of root.querySelectorAll(".bubble")) old.remove();
    const b = !preview && !bird ? bubble() : null;
    if (b) root.prepend(b);
  }
  if (preview || bird) {
    if (!liveDecoration) {
      liveDecoration = el("div", "live-decoration");
    }
    liveDecoration.dataset.pillLayout = layout;
    liveDecoration.dataset.pillPhase = state.phase;
    if (bird?.dataset.mascot) {
      liveDecoration.dataset.mascot = bird.dataset.mascot;
    } else {
      delete liveDecoration.dataset.mascot;
    }
    const wanted: HTMLElement[] = [];
    if (bird) wanted.push(bird);
    if (preview) wanted.push(preview);
    const deco: HTMLElement = liveDecoration;
    const sameChildren =
      deco.children.length === wanted.length &&
      wanted.every((node, idx) => deco.children[idx] === node);
    if (!sameChildren) {
      liveDecoration.replaceChildren(...wanted);
    }
    if (
      liveDecoration.parentNode !== root ||
      liveDecoration.nextSibling !== capsule
    ) {
      root.insertBefore(liveDecoration, capsule);
    }
  } else if (liveDecoration) {
    liveDecoration.remove();
    liveDecoration = null;
  }
  const previewLine = preview?.querySelector<HTMLElement>(".live-preview-line");
  if (previewLine) previewLine.scrollTop = previewLine.scrollHeight;
  const desiredFocus = pendingFocusId ?? focusRestoreId;
  pendingFocusId = null;
  if (desiredFocus) {
    const restored =
      (announceToolbarHandle?.focusById(desiredFocus) ?? false) ||
      (voiceToolbarHandle?.focusById(desiredFocus) ?? false) ||
      (toolbarHandle?.focusById(desiredFocus) ?? false);
    if (!restored) {
      const fallback = root.querySelector<HTMLElement>(`#${desiredFocus}`);
      if (fallback) {
        fallback.focus();
      } else if (
        (hadFocusInAnnounce || keyboardActive) &&
        announceToolbarHandle
      ) {
        announceToolbarHandle.focusFirst();
      } else if ((hadFocusInVoice || keyboardActive) && voiceToolbarHandle) {
        voiceToolbarHandle.focusFirst();
      } else if ((hadFocusInCapsule || keyboardActive) && toolbarHandle) {
        toolbarHandle.focusFirst();
      }
    }
  } else if ((hadFocusInAnnounce || keyboardActive) && announceToolbarHandle) {
    announceToolbarHandle.focusFirst();
  } else if ((hadFocusInVoice || keyboardActive) && voiceToolbarHandle) {
    voiceToolbarHandle.focusFirst();
  } else if ((hadFocusInCapsule || keyboardActive) && toolbarHandle) {
    toolbarHandle.focusFirst();
  }
  syncTooltipDescribedBy();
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

function setExpandedWidth(widthPx: number | null) {
  if (widthPx !== null) {
    root.style.setProperty("--pill-expanded-width", `${widthPx}px`);
  } else if (typeof root.style.removeProperty === "function") {
    root.style.removeProperty("--pill-expanded-width");
  } else {
    root.style.setProperty("--pill-expanded-width", "");
  }
}

function reportHot() {
  if (!visible) {
    void FlowBridge.pillHot([]);
    return;
  }
  const rects: [number, number, number, number][] = [];
  const W = window.innerWidth;
  const H = window.innerHeight;
  const l = look();
  const open = l !== "resting";
  const expandedWithPreview =
    (state.phase === "listening" ||
      state.phase === "locked" ||
      state.phase === "thinking") &&
    Boolean(livePreviewEl);
  const openSpan =
    expandedWithPreview && !vertical()
      ? Math.min(420, Math.max(200, (window.innerWidth || 420) - 8))
      : vertical()
        ? Math.max(200, openLength(l) + 20)
        : W > 0
          ? Math.min(W, Math.max(200, openLength(l) + 20))
          : Math.max(200, openLength(l) + 20);
  // The pill: a generous zone around the small resting one, the capsule once open.
  if (state.edge === "bottom" || state.edge === "top") {
    const w = open ? openSpan : 96;
    const h = open ? 46 : 26;
    rects.push([(W - w) / 2, state.edge === "top" ? 0 : H - h, w, h]);
  } else if (state.edge === "bottom-left") {
    const w = open ? openSpan : 96;
    const h = open ? 46 : 26;
    rects.push([0, H - h, w, h]);
  } else if (state.edge === "bottom-right") {
    const w = open ? openSpan : 96;
    const h = open ? 46 : 26;
    rects.push([W - w, H - h, w, h]);
  } else {
    const w = open ? 46 : 26;
    const h = open ? openSpan : 96;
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
  } else if (hovered && !keyboardActive && unhover === null) {
    // A short grace, to move from the pill to its bubble.
    unhover = window.setTimeout(() => {
      unhover = null;
      if (keyboardActive || tooltipHovered) return;
      hovered = false;
      commandsOpen = false;
      edgeMenuOpen = false;
      tooltip = null;
      tooltipOwnerId = null;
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
let noteWakeTimer: number | null = null;
let last = performance.now();

function animating(): boolean {
  return visible && look() !== "resting";
}

/** Where dot `i` goes: the voice, a slow wave while thinking, a lively one while Coucou speaks. */
function dotGoal(now: number, i: number): number {
  // Reduced motion or Static: the dots hold a level while Coucou thinks or speaks; only your own voice moves them.
  if (
    isMascotStaticMotion() &&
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
  const isVertical = vertical();
  for (let i = 0; i < BANDS; i++) {
    const goal = dotGoal(now, i);
    levels[i] += (goal - levels[i]) * Math.min(1, dt * 14);
    const bar = barsEl.children[i] as HTMLElement;
    const size = 3.4 + 16 * Math.max(0, levels[i]);
    if (isVertical) {
      bar.style.width = `${size}px`;
      bar.style.height = "";
    } else {
      bar.style.height = `${size}px`;
      bar.style.width = "";
    }
  }
  // Mochi: his eyes wander while you speak; still while only a call shows.
  if (l !== "note" || hovered) {
    const staticMotion = isMascotStaticMotion();
    mochi.lookX = staticMotion ? 0 : Math.sin(now / 900) * 0.6;
    mochi.lookY = staticMotion ? 0 : Math.cos(now / 1300) * 0.3;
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
  mascotController?.tick(now);
  const c = root.querySelector<HTMLElement>("[data-clock]");
  if (c && state.noteStartedAt)
    c.textContent = clock((Date.now() - state.noteStartedAt) / 1000);
  if (animating()) {
    // A call alone: one frame a second is enough for its clock.
    const still =
      isMascotStaticMotion() &&
      state.phase !== "listening" &&
      state.phase !== "locked";
    if ((l === "note" && !hovered) || still) {
      if (noteWakeTimer !== null) clearTimeout(noteWakeTimer);
      noteWakeTimer = window.setTimeout(() => {
        noteWakeTimer = null;
        wake();
      }, 1000);
    } else {
      frame = requestAnimationFrame(tick);
    }
  }
}

function wake() {
  if (frame === null && visible) {
    if (noteWakeTimer !== null) {
      clearTimeout(noteWakeTimer);
      noteWakeTimer = null;
    }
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
  ensureLiveRegions();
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
    const nextState = isStaleLivePreview(state.livePreview, s.livePreview)
      ? { ...s, livePreview: state.livePreview }
      : s;
    state = nextState;
    visible = shows(nextState);
    if (
      nextState.phase === "listening" ||
      (nextState.voice?.phase === "listening" && !wasHearing)
    )
      target.fill(0);
    render();
  });
  void onEvent<number[]>("pill-bands", (bands) => {
    for (let i = 0; i < BANDS; i++) target[i] = bands[i] ?? 0;
    mascotController?.updateEnergy(bands, performance.now());
    wake();
  });
  onReducedMotionChange((reduced) => {
    mascotController?.setReducedMotion(reduced);
    if (visible) render();
  });
  subscribeMascotPreferences(() => {
    mascotController?.setReducedMotion(reducedMotion());
    if (visible) render();
  });
  void onEvent<boolean>("pill-visible", (v) => {
    visible = v;
    if (!v) {
      clearTooltipTimer();
      hovered = false;
      keyboardActive = false;
      commandsOpen = false;
      edgeMenuOpen = false;
      tooltip = null;
      tooltipOwnerId = null;
      tooltipHovered = false;
      tooltipDismissedForId = null;
      pendingFocusId = null;
    }
    render();
  });
  void onEvent<boolean>("pill-focus", (focused) => {
    if (focused) expandFromKeyboard();
    else collapseToolbar(true);
  });
  window.addEventListener?.("blur", () => {
    if (keyboardActive) collapseToolbar(false);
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
