// Shared pill alert helper for island notification handlers (Windows notices,
// WhatsApp, and attention-gate summaries): lights a pill with a single step,
// triggers Mochi's emote/sound/reveal independently, and manages the 60-second
// idle reset timer.

import type { BotEmoteName } from "../core/layout";
import { Sound } from "../core/sound";
import { type AgentTask, State } from "../core/state";

export const RESET_AFTER_MS = 60_000;

export interface PillAlertHost {
  /** The compact island, so the badge is seen. */
  reveal(): void;
  emote(name: BotEmoteName): void;
}

export interface LightPillOptions {
  announce: boolean;
  reveal: boolean;
}

export interface PillAlert {
  task(): AgentTask | undefined;
  light(
    island: PillAlertHost | null,
    step: string,
    options: LightPillOptions,
  ): boolean;
  reset(options?: { onlyIfFinished?: boolean }): void;
  clearTimer(): void;
}

/** Lights a pill task without scheduling an idle reset timer. */
export function lightPillTask(
  task: AgentTask,
  step: string,
  island: PillAlertHost | null,
  options: LightPillOptions,
): void {
  task.state = "finished";
  task.steps = [step];
  task.stepIndex = 0;
  if (State.focusId !== task.id) task.pillBadge = "finished";
  if (options.announce) {
    island?.emote("happy");
    Sound.play("pop");
  }
  if (options.reveal) {
    island?.reveal();
  }
}

/** Manages task lookup, pill lighting, and the 60-second idle reset timer for one pill. */
export function createPillAlert(taskId: string): PillAlert {
  let resetTimer: number | null = null;

  function task() {
    return State.tasks.find((x) => x.id === taskId);
  }

  function clearTimer() {
    if (resetTimer != null) {
      window.clearTimeout(resetTimer);
      resetTimer = null;
    }
  }

  function light(
    island: PillAlertHost | null,
    step: string,
    options: LightPillOptions,
  ): boolean {
    const t = task();
    if (!t) return false;
    lightPillTask(t, step, island, options);
    clearTimer();
    resetTimer = window.setTimeout(() => {
      resetTimer = null;
      const current = task();
      if (current?.state !== "finished") return;
      current.state = "idle";
      current.steps = [];
      current.stepIndex = 0;
      if (current.pillBadge === "finished") current.pillBadge = null;
      State.notify();
    }, RESET_AFTER_MS);
    return true;
  }

  function reset(options?: { onlyIfFinished?: boolean }) {
    clearTimer();
    const t = task();
    if (!t) return;
    if (options?.onlyIfFinished && t.state !== "finished") return;
    t.state = "idle";
    t.steps = [];
    t.stepIndex = 0;
    t.pillBadge = null;
  }

  return { task, light, reset, clearTimer };
}
