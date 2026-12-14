// Helpers for WebView2 zoom synchronization and trackpad-friendly wheel zooming.

export const WHEEL_ZOOM_THRESHOLD = 40;

export interface ZoomCheckerDeps {
  getDpr: () => number;
  fitZoom: (dpr: number) => Promise<boolean | null>;
  onSettled: () => void;
  waitTick?: () => Promise<void>;
  maxTicks?: number;
}

/**
 * Serializes `fitZoom` calls so WebView2's asynchronous `devicePixelRatio`
 * update settles before another correction is computed. Concurrent callers
 * share the active promise and trigger a single follow-up recheck once done.
 */
export function createZoomChecker({
  getDpr,
  fitZoom,
  onSettled,
  waitTick = () => new Promise<void>((r) => setTimeout(r, 25)),
  maxTicks = 20,
}: ZoomCheckerDeps): () => Promise<void> {
  let inFlight: Promise<void> | null = null;
  let recheck = false;

  return () => {
    if (inFlight) {
      recheck = true;
      return inFlight;
    }
    inFlight = (async () => {
      try {
        do {
          recheck = false;
          const dpr = getDpr() || 1;
          const changed = await fitZoom(dpr);
          if (changed) {
            for (let i = 0; i < maxTicks && getDpr() === dpr; i++) {
              await waitTick();
            }
            onSettled();
          }
        } while (recheck);
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  };
}

/**
 * Accumulates `wheel` `deltaY` until `threshold` px is reached before emitting
 * a zoom step (`1` for zoom in / negative delta, `-1` for zoom out / positive
 * delta) and resetting the accumulator. Reversing direction resets immediately.
 */
export function createWheelZoomAccumulator(
  threshold = WHEEL_ZOOM_THRESHOLD,
): (deltaY: number) => -1 | 0 | 1 {
  let acc = 0;
  return (deltaY: number): -1 | 0 | 1 => {
    if (!Number.isFinite(deltaY) || deltaY === 0) return 0;
    if ((acc > 0 && deltaY < 0) || (acc < 0 && deltaY > 0)) {
      acc = 0;
    }
    acc += deltaY;
    if (Math.abs(acc) < threshold) return 0;
    const step: -1 | 1 = acc < 0 ? 1 : -1;
    acc = 0;
    return step;
  };
}
