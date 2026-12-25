// Mini Mochis (pills + compact grid) — port of MiniBotCanvasView.
// Each canvas owns a BotEngine; the island's frame loop ticks every live one.

import {
  BotEngine,
  hexToRGB,
  keepsCharacterPalette,
} from "../lumen/compass-engine";
import type { BotStateName } from "../core/layout";
import type { AgentTask } from "../core/state";
import { N_, t } from "../i18n/runtime";

export const MINI_STATE_LABEL: Record<BotStateName, string> = {
  idle: N_("Idle"),
  working: N_("Working"),
  thinking: N_("Thinking…"),
  searching: N_("Searching"),
  approval: N_("Waiting for your approval"),
  question: N_("Question"),
  error: N_("Error"),
  finished: N_("Finished"),
  ratelimit: N_("Rate limited"),
  sleeping: N_("Sleeping"),
  dizzy: N_("Dizzy"),
};

function miniBotLabel(task: AgentTask): string {
  return `${task.name}: ${t(MINI_STATE_LABEL[task.state])}`;
}

export interface MiniBotOptions {
  accessible?: boolean;
}

interface MiniBot {
  slot: HTMLElement;
  canvas: HTMLCanvasElement;
  engine: BotEngine;
  cssSize: number;
  taskId: string;
  accessible: boolean;
  /** Its current state is on the canvas: out of sight, it needs no other frame. */
  drawn?: boolean;
  /** Asked every frame: whether this one dances (the music pill's, MiniBotCanvasView). */
  dancing?: () => boolean;
}

const live = new Map<HTMLCanvasElement, MiniBot>();

function setMiniAgent(engine: BotEngine, task: AgentTask) {
  const character = engine.setAgent(task.id);
  engine.bodyColor =
    character === "generic" || keepsCharacterPalette(character)
      ? null
      : hexToRGB(task.color);
}

/**
 * Creates a mini Mochi whose **body** is `bodySize` CSS pixels across.
 *
 * The engine draws the body at 60 % of its canvas, so the canvas is
 * `bodySize / 0.6` and is centred in a `bodySize` slot, overflowing it — the
 * same thing SwiftUI does with a `.frame(width: 22/0.6)` inside a
 * `.frame(width: 22)`. Sizing the canvas itself to `bodySize` would shrink the
 * whole drawing to 60 %, which is what used to happen.
 */
export function createMiniBot(
  task: AgentTask,
  bodySize: number,
  dancing?: () => boolean,
  options?: MiniBotOptions,
): HTMLElement {
  const accessible = options?.accessible === true;
  const slot = document.createElement("span");
  slot.className = "mini";
  slot.style.width = `${bodySize}px`;
  slot.style.height = `${bodySize}px`;
  if (accessible) {
    const label = miniBotLabel(task);
    slot.setAttribute("role", "img");
    slot.setAttribute("aria-label", label);
    slot.title = label;
  } else {
    slot.setAttribute("aria-hidden", "true");
  }

  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  const engineSize = bodySize / 0.6;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(engineSize * dpr);
  canvas.height = Math.round(engineSize * dpr);
  canvas.style.width = `${engineSize}px`;
  canvas.style.height = `${engineSize}px`;
  slot.append(canvas);

  const engine = new BotEngine();
  engine.isMini = true;
  setMiniAgent(engine, task);
  engine.setState(task.state, true);
  if (task.emote) engine.setPermanentEmote(task.emote);
  if (task.miniEye) {
    engine.permanentEye = task.miniEye;
    engine.eyeOverride = task.miniEye;
    engine.eyeOverrideUntil = Number.POSITIVE_INFINITY;
  }

  live.set(canvas, {
    slot,
    canvas,
    engine,
    cssSize: engineSize,
    taskId: task.id,
    accessible,
    dancing,
  });
  return slot;
}

/** Drops every canvas no longer in the document (views are rebuilt wholesale). */
export function pruneMiniBots() {
  for (const [canvas] of live) {
    if (!canvas.isConnected) live.delete(canvas);
  }
}

export function syncMiniBotStates(tasks: AgentTask[]) {
  for (const mb of live.values()) {
    const task = tasks.find((t) => t.id === mb.taskId);
    if (!task) continue;
    mb.engine.setState(task.state);
    mb.drawn = false;
    setMiniAgent(mb.engine, task);
    if (mb.accessible) {
      const label = miniBotLabel(task);
      if (mb.slot.getAttribute("aria-label") !== label) {
        mb.slot.setAttribute("aria-label", label);
        mb.slot.title = label;
      }
    }
  }
}

export function tickMiniBots(dt: number) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  for (const mb of live.values()) {
    // The views that are not on stay laid out, only transparent.
    if (
      mb.drawn &&
      mb.canvas.checkVisibility?.({ opacityProperty: true }) === false
    )
      continue;
    mb.drawn = true;
    const ctx = mb.canvas.getContext("2d");
    if (!ctx) continue;
    mb.engine.setDancing(mb.dancing?.() ?? false);
    mb.engine.update(dt);
    // Sized at creation: the island may have moved to a monitor of another scale.
    const px = Math.round(mb.cssSize * dpr);
    if (mb.canvas.width !== px) {
      mb.canvas.width = px;
      mb.canvas.height = px;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, mb.cssSize, mb.cssSize);
    ctx.save();
    mb.engine.applyDance(ctx, mb.cssSize, mb.cssSize);
    mb.engine.draw(ctx, mb.cssSize, mb.cssSize);
    ctx.restore();
  }
}
