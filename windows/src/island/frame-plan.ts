/** What the island's frame loop does after a frame. Pure, so it can be tested without a DOM. */
export type FramePlan =
  | { kind: "frame" }
  | { kind: "wait"; ms: number }
  | { kind: "stop" };

export interface FramePlanInput {
  hidden: boolean;
  /** The hidden island still has geometry or the closed Mochi to finish. */
  hiddenBusy: boolean;
  /** Anything animating that needs frames (geometry, views, engine.busy...). */
  awake: boolean;
  /** The visible character is in a calm state, so idle actions may come. */
  idlePending: boolean;
  /** Seconds until the next idle action (engine.nextIdleActionIn()). */
  nextIdleIn: number;
}

/**
 * Between idle actions nothing moves, so the loop stops and one timer wakes it
 * for the next action. During an action `awake` is true and frames keep coming.
 */
export function framePlan(i: FramePlanInput): FramePlan {
  if (i.hidden) return i.hiddenBusy ? { kind: "frame" } : { kind: "stop" };
  if (i.awake) return { kind: "frame" };
  if (i.idlePending && Number.isFinite(i.nextIdleIn)) {
    return { kind: "wait", ms: Math.max(0, Math.ceil(i.nextIdleIn * 1000)) };
  }
  return { kind: "stop" };
}
