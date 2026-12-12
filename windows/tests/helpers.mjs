// Small pieces the island tests used to copy into each file. Imported by name,
// so a test says what it takes.

import { installFakeDom } from "./fakedom.mjs";

/** Lets pending promises and a short timer settle (10 ms). */
export const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

/** One macrotask: enough for chained promises, no real waiting. */
export const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** After the current I/O phase (setImmediate). */
export const settle = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Waits until `condition()` is true, polling every 5 ms, and fails with the
 * condition's text after `timeout` ms. Use it instead of sleeping a guessed time.
 */
export async function waitFor(condition, timeout = 3000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout)
      throw new Error(`waitFor timed out: ${condition}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** The context a hub page gets, over the fake DOM's `root`. */
export const makeCtxFor = (root) => () => ({
  hero: () => root(),
  status: {},
  navigate() {},
});

/**
 * The fake DOM with a canvas whose context is absent (the mascot draws nothing).
 * With `browser` (the default) it also fills in the window and document members
 * the island touches.
 */
export function setupDom(browser = true) {
  const dom = installFakeDom();
  const baseCreate = document.createElement;
  document.createElement = (tag) => {
    const el = baseCreate(tag);
    if (tag === "canvas") el.getContext = () => null;
    return el;
  };
  if (browser) {
    globalThis.window ??= globalThis;
    globalThis.window.addEventListener ??= () => {};
    globalThis.window.removeEventListener ??= () => {};
    globalThis.window.dispatchEvent ??= () => true;
    globalThis.window.innerWidth ??= 720;
    globalThis.window.devicePixelRatio ??= 1;
    globalThis.document.addEventListener ??= () => {};
    globalThis.document.removeEventListener ??= () => {};
  }
  return dom;
}
