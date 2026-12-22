// The desktop Mochi's own window (lumen.html): draws him, and
// turns clicks, drags, keyboard commands, and the on-demand action popover
// into pokes, flights home, the wardrobe and a new spot. Port of
// DesktopBotView + the mouse half of DesktopMochiController (DesktopMochi.swift).
//
// What he shows comes from the island (DESKTOP_EVENTS.state), where he is from
// Rust. The page draws only while the window is on screen, at 30 fps awake
// like the Mac, and a few frames a second asleep — with no cursor polling at
// all while he sleeps.

import {
  Bridge,
  emitToWindow,
  onEvent,
  type DesktopMode,
} from "../core/bridge";
import { ensureLiveRegions } from "../core/live-region";
import { onReducedMotionChange } from "../core/motion";
import { companionButton, h, svg } from "../views/dom";
import scopedI18n from "virtual:i18n-scope/lumen";
import {
  onLanguageChange,
  registerCatalog,
  resolveLanguage,
  setLanguage,
  systemLanguages,
  t,
  tl,
} from "../i18n/runtime";
import {
  CompanionActionPopover,
  type DesktopCornerId,
  type NudgeDirection,
} from "../views/companion-popover";
import { ICONS } from "../views/icons";
import type { BotEmoteName, BotStateName } from "../core/layout";
import type { Settings } from "../core/state";
import { Sound } from "../core/sound";
import { BotEngine } from "../lumen/compass-engine";
import {
  getMascotPreferences,
  isMascotStaticMotion,
  subscribeMascotPreferences,
} from "../lumen/mascots/preferences";
import { MINI_STATE_LABEL } from "../mochi/minibots";
import { CALM } from "../mochi/mood";
import {
  DESKTOP_EVENTS,
  DOUBLE_CLICK_MS,
  DRAG_THRESHOLD,
  PANEL_SIZE,
  agentActive,
  gaze,
  isOverBody,
  layerDragTopLeft,
  lookOrigin,
  pointerDistance,
  shouldSleep,
  windowDragTopLeft,
  type DesktopSnapshot,
  type Point,
} from "../mochi/desktop-logic";

const ISLAND = "island";

registerCatalog(scopedI18n.strings);

/**
 * Width Mochi is drawn at. The engine's body radius is 0.3 × width, so this
 * gives the 28.8 px body the hit test uses, and leaves room around him for
 * hats, hands and hearts inside the 120 px window.
 */
const DRAW_W = PANEL_SIZE * 0.8;
const SIDE = (PANEL_SIZE - DRAW_W) / 2;
/** Frame pacing: TimelineView(minimumInterval: 1/30) awake; asleep, barely. */
const AWAKE_FRAME_MS = 1000 / 30;
const ASLEEP_FRAME_MS = 250;
/** Logical pixels moved per Arrow key / nudge button press. */
const NUDGE_STEP_PX = 32;
const NUDGE_LARGE_STEP_PX = 64;

export class DesktopMochi {
  private engine = new BotEngine();
  private stage: HTMLElement;
  private slot: HTMLElement;
  private companionBtn: HTMLButtonElement;
  private menuTrigger: HTMLButtonElement;
  private popover: CompanionActionPopover;
  private canvas: HTMLCanvasElement;
  private mode: DesktopMode = "off";

  private snap: DesktopSnapshot = {
    state: "idle",
    soundEnabled: true,
    soundVolume: 0.12,
    moodTarget: CALM,
    paused: false,
    dancing: false,
  };

  private visible = false;
  private asleep = false;
  /** Whether the island has told us anything yet. */
  private informed = false;
  private lastAgentActive = performance.now();
  /** Pointer in window coordinates, and when the page last heard of it. */
  private cursor: Point | null = null;
  private lastPointer = -Infinity;

  private timer: number | null = null;
  private raf: number | null = null;
  private lastDraw = 0;

  /** Companion slot offset inside the window (layer-shell drag or expanded popover). */
  private offset: Point = { x: 0, y: 0 };
  private press: { client: Point; screen: Point } | null = null;
  private dragging = false;
  /** Window's top-left corner when the drag began (mode's space). */
  private dragOrigin: Point | null = null;
  private dragTopLeft: Point | null = null;
  private moveFrame = false;
  private pokeTimer: number | null = null;
  private pointerClickHandled = false;

  constructor(canvas: HTMLCanvasElement) {
    this.stage = h("div", { class: "desktop-stage" });
    this.slot = h("div", { class: "desktop-companion-slot" });

    const companion = companionButton({
      id: "desktop-companion-btn",
      canvas,
      label: tl("Lumen compass"),
      title: tl("Lumen on desktop"),
      onClick: (e) => {
        e.stopPropagation();
        if (this.pointerClickHandled) {
          this.pointerClickHandled = false;
          return;
        }
        Sound.resume();
        this.pokeNow();
      },
      onKeyDown: (e) => this.onCompanionKeyDown(e as KeyboardEvent),
    });
    this.companionBtn = companion.button;
    this.canvas = companion.canvas;
    this.syncCompanionLabel();
    onLanguageChange(() => this.syncCompanionLabel());

    this.menuTrigger = h(
      "button",
      {
        type: "button",
        class: "desktop-menu-trigger hit-target",
        title: tl("Companion actions"),
        "aria-label": tl("Companion actions"),
        "aria-haspopup": "dialog",
        "aria-expanded": "false",
        onclick: (e) => {
          e.stopPropagation();
          Sound.resume();
          this.popover.toggle(this.menuTrigger);
        },
      },
      svg(ICONS.ellipsis, 14),
    );

    this.popover = new CompanionActionPopover({
      label: tl("Lumen actions"),
      variant: "desktop",
      actions: [
        {
          id: "poke",
          label: tl("Poke"),
          icon: "poke",
          accentIcon: true,
          closeOnSelect: false,
          onSelect: () => this.pokeNow(),
        },
        {
          id: "home",
          label: tl("Return to Island"),
          icon: "returnHome",
          onSelect: () => {
            this.cancelPoke();
            void emitToWindow(ISLAND, DESKTOP_EVENTS.home);
          },
        },
        {
          id: "wardrobe",
          label: tl("Wardrobe"),
          icon: "wardrobe",
          onSelect: () => {
            void emitToWindow(ISLAND, DESKTOP_EVENTS.wardrobe);
          },
        },
      ],
      nudge: {
        onNudge: (dir) => this.nudge(dir, NUDGE_STEP_PX),
      },
      desktopCorners: {
        onSelect: (corner) => this.moveToCorner(corner),
      },
      getInertTargets: () => [this.slot],
      onOpenChange: (open) => this.onPopoverOpenChange(open),
    });

    this.slot.append(this.companionBtn, this.menuTrigger);
    this.stage.append(this.popover.el, this.slot);
    document.body.append(this.stage);

    const dpr = this.dpr();
    this.canvas.width = Math.round(PANEL_SIZE * dpr);
    this.canvas.height = Math.round(PANEL_SIZE * dpr);
    this.engine.particleOverhang = 0;
    this.engine.setState("idle", true);
    // Three pokes: dizzy, and the island shows the confused view (as on macOS).
    this.engine.onDizzy = () => void emitToWindow(ISLAND, DESKTOP_EVENTS.dizzy);
    onReducedMotionChange(() => {
      if (isMascotStaticMotion()) {
        this.cancelTimer();
        if (this.visible) {
          this.lastDraw = performance.now();
          this.draw(0, this.lastDraw);
        }
      } else if (this.visible) {
        this.schedule();
      }
    });
    subscribeMascotPreferences(() => {
      if (isMascotStaticMotion()) {
        this.cancelTimer();
      }
      if (!this.visible) return;
      const now = performance.now();
      this.lastDraw = now;
      this.draw(0, now);
      if (!isMascotStaticMotion()) this.schedule();
    });
    this.wireInput();
  }

  async start() {
    ensureLiveRegions();
    void Sound.preload();
    const boot = await Bridge.boot();
    setLanguage(resolveLanguage(boot?.settings.language, systemLanguages()));
    this.syncCompanionLabel();
    const info = await Bridge.desktopInfo();
    if (info) this.mode = info.mode;

    await onEvent<Settings>("settings-changed", (s) => {
      setLanguage(resolveLanguage(s.language, systemLanguages()));
    });
    await onEvent<DesktopSnapshot>(DESKTOP_EVENTS.state, (s) =>
      this.onSnapshot(s),
    );
    await onEvent<{ emote: BotEmoteName; duration: number }>(
      DESKTOP_EVENTS.emote,
      (e) => {
        this.lastAgentActive = performance.now();
        this.wake();
        this.engine.triggerEmote(e.emote, e.duration);
        this.schedule();
      },
    );
    await onEvent<Point>(DESKTOP_EVENTS.cursor, (p) => this.notePointer(p));
    await onEvent<boolean>(DESKTOP_EVENTS.visible, (on) => this.setVisible(on));
    await onEvent<string>(DESKTOP_EVENTS.flight, (kind) => {
      // He fades in on the way out of the island (alphaValue 0 → 1 on macOS).
      if (kind !== "out") return;
      this.canvas.style.transition = "none";
      this.canvas.style.opacity = "0";
      void this.canvas.offsetWidth;
      this.canvas.style.transition = "";
      this.canvas.style.opacity = "1";
    });
    await emitToWindow(ISLAND, DESKTOP_EVENTS.ready);
  }

  // ── Actions & Popover bounds ────────────────────────────────────────────────

  private pokeNow() {
    this.cancelPoke();
    this.lastAgentActive = performance.now();
    this.wake();
    this.engine.slap();
    this.schedule();
  }

  private nudge(dir: NudgeDirection, step: number) {
    const dx = dir === "left" ? -step : dir === "right" ? step : 0;
    const dy = dir === "up" ? -step : dir === "down" ? step : 0;
    this.lastAgentActive = performance.now();
    this.wake();
    void Bridge.desktopMoveStep(dx, dy);
  }

  private moveToCorner(corner: DesktopCornerId) {
    this.lastAgentActive = performance.now();
    this.wake();
    void Bridge.desktopMoveStep(0, 0, corner);
  }

  private onCompanionKeyDown(e: KeyboardEvent) {
    if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu") {
      e.preventDefault();
      e.stopPropagation();
      this.popover.toggle(this.companionBtn);
      return;
    }
    const step = e.shiftKey ? NUDGE_LARGE_STEP_PX : NUDGE_STEP_PX;
    switch (e.key) {
      case "ArrowUp":
        e.preventDefault();
        this.nudge("up", step);
        break;
      case "ArrowDown":
        e.preventDefault();
        this.nudge("down", step);
        break;
      case "ArrowLeft":
        e.preventDefault();
        this.nudge("left", step);
        break;
      case "ArrowRight":
        e.preventDefault();
        this.nudge("right", step);
        break;
    }
  }

  private async onPopoverOpenChange(open: boolean) {
    if (open) {
      this.lastAgentActive = performance.now();
      this.wake();
      const layout = await Bridge.desktopSetPopoverOpen(true);
      if (!this.popover.open) return;
      const cx = layout?.companionX ?? 0;
      const cy = layout?.companionY ?? 0;
      const side = layout?.popoverSide ?? "left";
      this.setOffset({ x: cx, y: cy });
      if (side === "left") {
        this.popover.el.style.left = "8px";
        this.popover.el.style.right = "";
      } else {
        this.popover.el.style.left = `${PANEL_SIZE + 12}px`;
        this.popover.el.style.right = "";
      }
      this.popover.el.style.top = "8px";
    } else {
      this.setOffset({ x: 0, y: 0 });
      await Bridge.desktopSetPopoverOpen(false);
    }
  }

  // ── State ───────────────────────────────────────────────────────────────────

  private syncCompanionLabel() {
    const state: BotStateName = this.asleep ? "sleeping" : this.snap.state;
    this.companionBtn.setAttribute(
      "aria-label",
      `${t("Lumen compass")}: ${t(MINI_STATE_LABEL[state])}`,
    );
  }

  private onSnapshot(s: DesktopSnapshot) {
    this.snap = s;
    this.engine.moodTarget = s.moodTarget;
    this.informed = true;
    Sound.setEnabled(s.soundEnabled);
    Sound.setVolume(s.soundVolume);
    if (agentActive(s.state)) this.lastAgentActive = performance.now();
    if (!this.asleep) this.engine.setState(s.state);
    this.updateSleep(performance.now());
    this.syncCompanionLabel();
    this.schedule();
  }

  private setVisible(on: boolean) {
    this.visible = on;
    if (on) {
      // The two pages may have started in either order: ask again if needed.
      if (!this.informed) void emitToWindow(ISLAND, DESKTOP_EVENTS.ready);
      // Landing counts as something going on: he looks around for a while.
      this.lastAgentActive = performance.now();
      this.asleep = false;
      this.engine.setState(this.snap.state, true);
      this.syncCompanionLabel();
      this.schedule();
      return;
    }
    if (this.popover.open) this.popover.close(false);
    this.cancelPoke();
    this.press = null;
    this.dragging = false;
    this.setOffset({ x: 0, y: 0 });
    this.cancelTimer();
    Sound.idle();
  }

  private updateSleep(now: number) {
    if (!this.visible) return;
    // Dancing keeps him up: asleep he would bounce at a few frames a second.
    if (this.snap.dancing && !this.snap.paused) this.lastAgentActive = now;
    const distance = pointerDistance(
      this.mode === "poll",
      this.cursor,
      now - this.lastPointer,
    );
    const sleep =
      !this.dragging &&
      !this.popover.open &&
      (this.snap.paused ||
        shouldSleep((now - this.lastAgentActive) / 1000, distance));
    if (sleep === this.asleep) return;
    this.asleep = sleep;
    this.engine.setState(sleep ? "sleeping" : this.snap.state);
    this.syncCompanionLabel();
    // Asleep, Rust stops the cursor poll; his whole little window then listens
    // for the pointer, and the first move over it wakes him.
    void Bridge.desktopSetAsleep(sleep);
    if (sleep) Sound.idle();
    this.schedule();
  }

  private wake() {
    if (!this.asleep) return;
    this.updateSleep(performance.now());
  }

  /** Pointer in window coordinates: his eyes, and waking up. */
  private notePointer(p: Point) {
    this.cursor = p;
    this.lastPointer = performance.now();
    if (this.asleep) this.wake();
    if (!isMascotStaticMotion()) this.schedule();
  }

  // ── Frames ──────────────────────────────────────────────────────────────────

  private cancelTimer() {
    if (this.timer != null) window.clearTimeout(this.timer);
    this.timer = null;
    if (this.raf != null) window.cancelAnimationFrame?.(this.raf);
    this.raf = null;
  }

  private schedule() {
    if (!this.visible) return;
    if (isMascotStaticMotion()) {
      this.cancelTimer();
      const now = performance.now();
      this.lastDraw = now;
      this.draw(0, now);
      return;
    }
    if (this.timer != null || this.raf != null) return;
    const wait = this.asleep ? ASLEEP_FRAME_MS : AWAKE_FRAME_MS;
    const due = Math.max(0, this.lastDraw + wait - performance.now());
    this.timer = window.setTimeout(() => {
      this.timer = null;
      if (!this.visible) return;
      // Awake, frames line up with the display; asleep, a timer is enough.
      if (this.asleep) {
        this.frame(performance.now());
      } else {
        let fired = false;
        const id = window.requestAnimationFrame((t) => {
          fired = true;
          this.raf = null;
          this.frame(t);
        });
        if (!fired) this.raf = id;
      }
    }, due);
  }

  private frame(now: number) {
    if (!this.visible) return;
    const dt = Math.min(0.05, Math.max(0, (now - this.lastDraw) / 1000));
    this.lastDraw = now;
    this.updateSleep(now);
    this.draw(dt, now);
    if (!isMascotStaticMotion()) this.schedule();
  }

  private draw(dt: number, now: number) {
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    const engine = this.engine;
    const reduced = isMascotStaticMotion();
    const mouseReactions = getMascotPreferences().mouseReactions;
    if (reduced || !mouseReactions) {
      engine.lookX = 0;
      engine.lookY = 0;
    } else if (!this.asleep) {
      // Windows: the global cursor. Linux: only while the pointer is over him.
      const fresh = this.mode === "poll" || now - this.lastPointer < 1500;
      const g =
        this.cursor && fresh
          ? gaze(lookOrigin(0, 0), this.cursor)
          : { lookX: 0, lookY: 0 };
      engine.lookX = g.lookX;
      engine.lookY = g.lookY;
    }
    // Dances while Spotify plays, by the compact island's rules.
    engine.setDancing(!reduced && this.snap.dancing && !this.asleep);
    engine.update(dt);
    const dpr = this.dpr();
    // Dragged onto a monitor of another scale, the bitmap follows the ratio.
    if (this.canvas.width !== Math.round(PANEL_SIZE * dpr)) {
      this.canvas.width = Math.round(PANEL_SIZE * dpr);
      this.canvas.height = Math.round(PANEL_SIZE * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, SIDE * dpr, 0);
    ctx.clearRect(-SIDE, 0, PANEL_SIZE, PANEL_SIZE);
    ctx.save();
    engine.applyDance(ctx, DRAW_W, PANEL_SIZE);
    engine.draw(ctx, DRAW_W, PANEL_SIZE);
    ctx.restore();
  }

  private dpr(): number {
    return Math.min(2, window.devicePixelRatio || 1);
  }

  // ── Input ───────────────────────────────────────────────────────────────────

  private local(e: MouseEvent): Point {
    return { x: e.clientX - this.offset.x, y: e.clientY - this.offset.y };
  }

  private isPopoverOrTrigger(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el?.closest) return false;
    return Boolean(
      el.closest(
        ".companion-popover, .companion-popover-scrim, .desktop-menu-trigger",
      ),
    );
  }

  private wireInput() {
    document.addEventListener("pointerdown", (e) => {
      Sound.resume();
      if (this.isPopoverOrTrigger(e.target)) return;
      if (e.button !== 0 || !isOverBody(this.local(e))) return;
      this.press = {
        client: this.local(e),
        screen: { x: e.screenX, y: e.screenY },
      };
      this.dragging = false;
      try {
        document.documentElement.setPointerCapture(e.pointerId);
      } catch {
        /* capture is a nicety */
      }
    });

    document.addEventListener("pointermove", (e) => {
      if (!this.dragging) this.notePointer(this.local(e));
      const press = this.press;
      if (!press) return;
      if (!this.dragging) {
        const l = this.local(e);
        if (
          Math.hypot(l.x - press.client.x, l.y - press.client.y) <=
          DRAG_THRESHOLD
        )
          return;
        this.beginDrag();
      }
      this.dragTo(e);
    });

    document.addEventListener("pointerup", (e) => {
      const press = this.press;
      this.press = null;
      if (!press) return;
      if (this.dragging) {
        this.endDrag(e);
        return;
      }
      this.pointerClickHandled = true;
      setTimeout(() => {
        this.pointerClickHandled = false;
      }, 0);
      // Single click → poke, once it is clear it isn't a double click.
      this.cancelPoke();
      if (getMascotPreferences().mouseReactions) {
        this.pokeTimer = window.setTimeout(() => {
          this.pokeTimer = null;
          this.pokeNow();
        }, DOUBLE_CLICK_MS);
      }
    });

    document.addEventListener("dblclick", (e) => {
      if (this.isPopoverOrTrigger(e.target)) return;
      if (!isOverBody(this.local(e))) return;
      this.cancelPoke();
      void emitToWindow(ISLAND, DESKTOP_EVENTS.home);
    });

    document.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (this.isPopoverOrTrigger(e.target)) return;
      if (isOverBody(this.local(e)))
        void emitToWindow(ISLAND, DESKTOP_EVENTS.wardrobe);
    });

    document.addEventListener("pointerleave", () => {
      if (this.mode !== "poll" && !this.dragging) this.cursor = null;
    });

    // Restore 120×120 bounds if the desktop companion window loses focus.
    window.addEventListener("blur", () => {
      if (this.popover.open) this.popover.close(false);
    });

    // A layer-shell drag stretches the window over the display; once it is
    // back to its own size, so is the companion slot.
    window.addEventListener("resize", () => {
      if (
        !this.dragging &&
        !this.popover.open &&
        window.innerWidth <= PANEL_SIZE + 20
      )
        this.setOffset({ x: 0, y: 0 });
    });
  }

  private cancelPoke() {
    if (this.pokeTimer != null) window.clearTimeout(this.pokeTimer);
    this.pokeTimer = null;
  }

  private beginDrag() {
    if (this.popover.open) this.popover.close(false);
    this.dragging = true;
    this.cancelPoke();
    this.dragOrigin = null;
    this.dragTopLeft = null;
    this.updateSleep(performance.now());
    if (isMascotStaticMotion()) this.schedule();
    void Bridge.desktopDragBegin().then((pos) => {
      if (!pos) {
        this.dragging = false;
        this.press = null;
        return;
      }
      this.dragOrigin = { x: pos[0], y: pos[1] };
    });
  }

  /** Linux: the page drives the drag. Windows: the cursor poll carries him. */
  private dragTo(e: PointerEvent) {
    const origin = this.dragOrigin;
    const press = this.press;
    if (!origin || !press || this.mode === "poll") return;
    if (this.mode === "layer") {
      const applied = window.innerWidth > PANEL_SIZE + 20;
      const topLeft = layerDragTopLeft(
        origin,
        { x: e.clientX, y: e.clientY },
        press.client,
        applied,
      );
      this.dragTopLeft = topLeft;
      this.setOffset(
        applied
          ? topLeft
          : { x: topLeft.x - origin.x, y: topLeft.y - origin.y },
      );
      return;
    }
    if (this.mode === "window") {
      const topLeft = windowDragTopLeft(
        origin,
        { x: e.screenX, y: e.screenY },
        press.screen,
        this.dpr(),
      );
      this.dragTopLeft = topLeft;
      if (this.moveFrame) return;
      this.moveFrame = true;
      requestAnimationFrame(() => {
        this.moveFrame = false;
        const p = this.dragTopLeft;
        if (p && this.dragging) void Bridge.desktopDragMove(p.x, p.y);
      });
    }
  }

  private endDrag(e: PointerEvent) {
    this.dragTo(e);
    this.dragging = false;
    const topLeft = this.dragTopLeft;
    this.dragOrigin = null;
    this.dragTopLeft = null;
    this.updateSleep(performance.now());
    if (isMascotStaticMotion()) this.schedule();
    if (this.mode === "poll" || !topLeft) return;
    void Bridge.desktopDragEnd(Math.round(topLeft.x), Math.round(topLeft.y));
  }

  private setOffset(p: Point) {
    this.offset = p;
    this.slot.style.left = `${p.x}px`;
    this.slot.style.top = `${p.y}px`;
  }
}

const canvas = document.querySelector?.("canvas");
if (
  typeof HTMLCanvasElement !== "undefined" &&
  canvas instanceof HTMLCanvasElement
)
  void new DesktopMochi(canvas).start();
