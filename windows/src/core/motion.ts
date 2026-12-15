/** The visitor asked the system for less movement. Cached, and kept current when the setting flips. */
let reduced = false;
if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
  const q = window.matchMedia("(prefers-reduced-motion: reduce)");
  reduced = q.matches;
  q.addEventListener?.("change", (e) => (reduced = e.matches));
}

export function reducedMotion(): boolean {
  return reduced;
}

/** For tests, and for a setting that overrides the system's. */
export function setReducedMotion(on: boolean) {
  reduced = on;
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
