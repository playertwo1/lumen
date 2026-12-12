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
 *  focus there is no limit: every animation frame is drawn, at the screen's
 *  rate (up to 120 Hz; D34). Hidden windows draw nothing (`shouldAnimate`). */
export const FPS_BACKGROUND = 10;

/** Milliseconds between two drawn frames: 0 with the focus (every frame). */
export function frameInterval(focused: boolean): number {
  return focused ? 0 : 1000 / FPS_BACKGROUND;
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
