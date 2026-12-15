/** The visitor asked the system for less movement. Cached, and kept current when the setting flips. */
type ReducedMotionListener = (reduced: boolean) => void;
const listeners = new Set<ReducedMotionListener>();

function notifyListeners() {
  for (const fn of listeners) fn(reduced);
}

let reduced = false;
if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
  const q = window.matchMedia("(prefers-reduced-motion: reduce)");
  reduced = q.matches;
  q.addEventListener?.("change", (e) => {
    if (reduced === e.matches) return;
    reduced = e.matches;
    notifyListeners();
  });
}

export function reducedMotion(): boolean {
  return reduced;
}

/** Subscribes to runtime changes in reduced-motion preference. Returns an unsubscribe callback. */
export function onReducedMotionChange(
  listener: ReducedMotionListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** For tests, and for a setting that overrides the system's. */
export function setReducedMotion(on: boolean) {
  if (reduced === on) return;
  reduced = on;
  notifyListeners();
}
