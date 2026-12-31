/** What the island's frame loop does after a frame. Pure, so it can be tested without a DOM. */
export type FramePlan =
  | { kind: "frame" }
  | { kind: "pace"; ms: number }
  | { kind: "wait"; ms: number }
  | { kind: "stop" };

/**
 * Sleep between two frames when only the characters' loops move. The next
 * animation frame lands about 20 to 24 a second on 60 and 120 Hz screens.
 * Do not go higher: island.ts clamps dt to 0.05 s, so slower frames would play
 * in slow motion.
 */
export const PACE_MS = 40;

export interface FramePlanInput {
  hidden: boolean;
  /** The Windows session is locked: nobody sees the island. */
  locked?: boolean;
  /** The hidden island still has geometry or the closed Mochi to finish. */
  hiddenBusy: boolean;
  /** Anything animating that needs frames (geometry, views, engine.busy...). */
  awake: boolean;
  /** Awake only for the characters' loops: no geometry, view or pointer to follow. */
  loopOnly?: boolean;
  /** The visible character is in a calm state, so idle actions may come. */
  idlePending: boolean;
  /** Seconds until the next idle action (engine.nextIdleActionIn()). */
  nextIdleIn: number;
}

/**
 * Between idle actions nothing moves, so the loop stops and one timer wakes it
 * for the next action. During an action `awake` is true and frames keep coming:
 * at the screen's rate while something moves, paced for the characters' loops.
 * With the screen locked those loops stop; the unlock starts them again.
 */
export function framePlan(i: FramePlanInput): FramePlan {
  if (i.hidden) return i.hiddenBusy ? { kind: "frame" } : { kind: "stop" };
  if (i.awake) {
    if (i.locked && i.loopOnly) return { kind: "stop" };
    return i.loopOnly ? { kind: "pace", ms: PACE_MS } : { kind: "frame" };
  }
  if (i.idlePending && Number.isFinite(i.nextIdleIn)) {
    return { kind: "wait", ms: Math.max(0, Math.ceil(i.nextIdleIn * 1000)) };
  }
  return { kind: "stop" };
}
