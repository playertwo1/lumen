// When the Coucou window's canvases are drawn (hub/hero.ts), kept apart from
// the DOM so it can be tested. The rule is the island's: nothing on screen,
// nothing drawn, and no frame asked for.

export interface Box {
  top: number;
  left: number;
  bottom: number;
  right: number;
  width: number;
  height: number;
}

/** Whether the loop should ask for another frame: something to draw, the
 *  window shown (Rust says, see `hub-visible`) and the page visible (WebKitGTK
 *  does not always say so for a hidden window, #792). */
export function shouldAnimate(
  live: number,
  pageVisibility: string,
  windowShown: boolean,
): boolean {
  return live > 0 && windowShown && pageVisibility === "visible";
}

/** Frames a second the canvases are drawn at behind other windows. With the
 *  focus and someone using the window there is no limit: every animation frame
 *  is drawn, at the screen's rate (up to 120 Hz; D34). Hidden windows draw
 *  nothing (`shouldAnimate`). */
export const FPS_BACKGROUND = 10;

/** Frames a second with the focus but nobody touching the window: the drift
 *  and the walks are slow, and the companion on the desktop has the same rate. */
export const FPS_RESTING = 30;

/** How long the screen's rate lasts after the last pointer, key or wheel. */
export const ACTIVE_MS = 3000;

/** Milliseconds between two drawn frames: 0 with the focus and in use (every frame). */
export function frameInterval(focused: boolean, active = true): number {
  if (!focused) return 1000 / FPS_BACKGROUND;
  return active ? 0 : 1000 / FPS_RESTING;
}

/** How long to sleep before asking for the next animation frame. Asking for
 *  one makes the webview produce it even when nothing is drawn, so the frames
 *  in between are not asked for at all. Wakes a little early, to land on the
 *  due one. 0: ask right away. */
export function frameDelay(
  now: number,
  lastDrawn: number,
  interval: number,
): number {
  return Math.max(0, lastDrawn + interval - 6 - now);
}

/** Whether the animation frame at `now` is drawn: one `interval` after the
 *  last drawn one, give or take a quarter of a 60 Hz frame, so that a 60 Hz
 *  screen draws one frame in six behind other windows even when they jitter.
 *  With `interval` 0 every frame is due. */
export function frameDue(
  now: number,
  lastDrawn: number,
  interval: number,
): boolean {
  return now - lastDrawn >= interval - 4;
}

/** Whether a canvas at `box` shows at least one pixel of a `width`×`height`
 *  viewport: one scrolled out of the page, or not laid out, is not drawn. */
export function onScreen(box: Box, width: number, height: number): boolean {
  return (
    box.width > 0 &&
    box.height > 0 &&
    box.bottom > 0 &&
    box.right > 0 &&
    box.top < height &&
    box.left < width
  );
}
