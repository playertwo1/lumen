/** The visitor asked the system for less movement. Cached, and kept current when the setting flips. */
type ReducedMotionListener = (reduced: boolean) => void;
const listeners = new Set<ReducedMotionListener>();

let reduced = false;

function notify() {
  for (const fn of [...listeners]) fn(reduced);
}

if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
  const q = window.matchMedia("(prefers-reduced-motion: reduce)");
  reduced = q.matches;
  q.addEventListener?.("change", (e) => {
    if (reduced === e.matches) return;
    reduced = e.matches;
    notify();
  });
}

export function reducedMotion(): boolean {
  return reduced;
}

/** Subscribe to runtime changes in the reduced-motion preference. */
export function onReducedMotionChange(fn: ReducedMotionListener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** For tests, and for a setting that overrides the system's. */
export function setReducedMotion(on: boolean) {
  if (reduced === on) return;
  reduced = on;
  notify();
}

export interface ScrollIntoViewTarget {
  scrollIntoView?: (options?: ScrollIntoViewOptions) => void;
}

/** Scrolls an element into view, using instant scrolling when reduced motion is active. */
export function scrollIntoViewRespectingMotion(
  el: ScrollIntoViewTarget | null | undefined,
  options: Omit<ScrollIntoViewOptions, "behavior"> = {},
): void {
  if (!el || typeof el.scrollIntoView !== "function") return;
  el.scrollIntoView({
    ...options,
    behavior: reducedMotion() ? "auto" : "smooth",
  });
}
