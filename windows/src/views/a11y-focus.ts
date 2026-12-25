// Shared focus and inert primitives for vanilla DOM overlays and widgets
// (WCAG 2.2 SC 2.1.1, SC 2.4.3, SC 4.1.2).

export function isHiddenOrInert(el: HTMLElement): boolean {
  if (el.hidden || el.getAttribute("hidden") !== null) return true;
  if (el.getAttribute("aria-hidden") === "true") return true;
  if ((el as { inert?: boolean }).inert || el.getAttribute("inert") !== null)
    return true;
  if (el.style?.display === "none" || el.style?.visibility === "hidden")
    return true;
  return false;
}

function hasHiddenOrInertAncestor(el: HTMLElement | null): boolean {
  let cur: HTMLElement | null = el;
  while (cur) {
    if (isHiddenOrInert(cur)) return true;
    cur = cur.parentElement;
  }
  return false;
}

function isOverlayElement(el: HTMLElement): boolean {
  if (
    el.tagName === "DIALOG" &&
    ((el as HTMLDialogElement).open || el.getAttribute("open") !== null)
  ) {
    return true;
  }
  if (el.getAttribute("aria-modal") === "true") return true;
  if (el.getAttribute("role") === "menu") return true;
  return false;
}

/**
 * Returns true when `viewEl` is blocked by an open overlay — either because
 * `viewEl` (or an ancestor) is inert/hidden, or because `document` contains a
 * visible `dialog[open]`, `[aria-modal="true"]`, or `[role="menu"]`.
 */
export function isBlockedByOpenOverlay(viewEl: HTMLElement): boolean {
  if (hasHiddenOrInertAncestor(viewEl)) return true;
  if (typeof document === "undefined") return false;

  if (typeof document.querySelectorAll === "function") {
    const overlays = document.querySelectorAll<HTMLElement>(
      'dialog[open], [aria-modal="true"], [role="menu"]',
    );
    for (const overlay of Array.from(overlays)) {
      if (overlay !== viewEl && !hasHiddenOrInertAncestor(overlay)) {
        return true;
      }
    }
    return false;
  }

  const body = document.body as HTMLElement | null;
  if (!body) return false;
  const stack: HTMLElement[] = [body];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || isHiddenOrInert(node)) continue;
    if (node !== viewEl && isOverlayElement(node)) return true;
    for (const child of Array.from(node.children)) {
      stack.push(child as HTMLElement);
    }
  }
  return false;
}

/**
 * Synchronizes `inert` and `aria-hidden` on a DOM subtree. When deactivating,
 * moves keyboard focus out of `el` before setting `inert` so focus is never
 * stranded inside an invisible control.
 */
export function setSubtreeActive(
  el: HTMLElement,
  active: boolean,
  fallbackFocus?: HTMLElement | null,
): void {
  const inertEl = el as HTMLElement & { inert?: boolean };
  if (active) {
    try {
      inertEl.inert = false;
    } catch {
      /* read-only inert in minimal DOM mocks */
    }
    el.removeAttribute("inert");
    el.removeAttribute("aria-hidden");
    return;
  }

  const activeEl = document.activeElement as HTMLElement | null;
  if (
    activeEl &&
    activeEl !== document.body &&
    (activeEl === el ||
      (typeof el.contains === "function" && el.contains(activeEl)))
  ) {
    const canUseFallback =
      fallbackFocus &&
      fallbackFocus !== activeEl &&
      fallbackFocus !== el &&
      fallbackFocus.isConnected !== false &&
      !(typeof el.contains === "function" && el.contains(fallbackFocus)) &&
      !isHiddenOrInert(fallbackFocus) &&
      typeof fallbackFocus.focus === "function";
    if (canUseFallback) {
      fallbackFocus.focus();
    } else if (typeof activeEl.blur === "function") {
      activeEl.blur();
    }
    const afterEl = document.activeElement as HTMLElement | null;
    if (
      afterEl &&
      afterEl !== document.body &&
      (afterEl === el ||
        (typeof el.contains === "function" && el.contains(afterEl)))
    ) {
      document.body?.focus?.();
    }
  }

  try {
    inertEl.inert = true;
  } catch {
    /* read-only inert in minimal DOM mocks */
  }
  el.setAttribute("inert", "");
  el.setAttribute("aria-hidden", "true");
}

export function isDisabled(el: HTMLElement): boolean {
  return (
    Boolean((el as HTMLButtonElement).disabled) ||
    el.getAttribute("disabled") !== null
  );
}

function isFocusable(el: HTMLElement): boolean {
  if (isHiddenOrInert(el) || isDisabled(el)) return false;
  const ti = el.getAttribute("tabindex");
  if (ti !== null) {
    const parsed = Number.parseInt(ti, 10);
    return !Number.isNaN(parsed) && parsed >= 0;
  }
  const tag = el.tagName;
  if (tag === "BUTTON" || tag === "SELECT" || tag === "TEXTAREA") return true;
  if (tag === "INPUT") return el.getAttribute("type") !== "hidden";
  if (tag === "A" || tag === "AREA") return el.getAttribute("href") !== null;
  if (tag === "AUDIO" || tag === "VIDEO")
    return el.getAttribute("controls") !== null;
  return false;
}

/** Returns all visible, enabled focusable descendants in DOM order. */
export function getFocusable(container: HTMLElement): HTMLElement[] {
  if (isHiddenOrInert(container)) return [];
  const out: HTMLElement[] = [];
  function walk(node: HTMLElement) {
    for (const child of Array.from(node.children)) {
      const el = child as HTMLElement;
      if (isHiddenOrInert(el)) continue;
      if (isFocusable(el)) out.push(el);
      walk(el);
    }
  }
  walk(container);
  return out;
}

export type RestoreFocusTarget =
  | boolean
  | HTMLElement
  | null
  | (() => HTMLElement | null);

export interface TrapFocusOptions {
  /** Element to focus when the trap activates (defaults to first focusable child, or container). */
  initialFocus?: HTMLElement | null;
  /** Called when Escape is pressed inside the trapped container. */
  onEscape?: () => void;
  /** Optional guard deciding whether Escape should invoke `onEscape`. */
  shouldHandleEscape?: () => boolean;
  /** Whether to move focus immediately on activation (default: true). */
  autoFocus?: boolean;
  /**
   * Focus restoration target when the trap releases:
   * - `true`: restores `document.activeElement` captured on activation
   * - `HTMLElement`: restores focus to the given element
   * - `() => HTMLElement | null`: resolves the element to restore focus to on release
   */
  restoreFocus?: RestoreFocusTarget;
  /**
   * Trigger control that opened the overlay (or a resolver if it may be re-rendered).
   * Sets `aria-expanded="true"` on activation and `aria-expanded="false"` on release.
   */
  trigger?: HTMLElement | null | (() => HTMLElement | null);
  /**
   * Sibling/background containers to isolate with `inert` and `aria-hidden="true"`
   * while the overlay is open, restoring their prior state on release.
   */
  inertTargets?: readonly (HTMLElement | null | undefined)[];
}

export interface ReleaseTrapOptions {
  /** Set to false to suppress focus restoration when releasing (e.g. parent view closing). */
  restoreFocus?: boolean;
}

interface SavedInertState {
  el: HTMLElement;
  hadInertAttr: boolean;
  prevInertProp: boolean | undefined;
  prevAriaHidden: string | null;
}

export function resolveElement(
  ref: HTMLElement | null | undefined | (() => HTMLElement | null),
): HTMLElement | null {
  if (typeof ref === "function") return ref();
  return ref ?? null;
}

/**
 * Traps Tab/Shift+Tab keyboard focus inside `container` and optionally handles Escape,
 * trigger `aria-expanded` synchronization, background `inert` isolation, and focus restoration.
 * Returns an idempotent cleanup function that removes the listener and restores state.
 */
export function trapFocus(
  container: HTMLElement,
  opts: TrapFocusOptions = {},
): (releaseOpts?: ReleaseTrapOptions) => void {
  const capturedFocus = document.activeElement as HTMLElement | null;

  const initialTrigger = resolveElement(opts.trigger);
  if (initialTrigger) initialTrigger.setAttribute("aria-expanded", "true");

  const savedInert: SavedInertState[] = [];
  const seen = new Set<HTMLElement>();
  for (const target of opts.inertTargets ?? []) {
    if (
      !target ||
      seen.has(target) ||
      target === container ||
      (typeof target.contains === "function" && target.contains(container))
    ) {
      continue;
    }
    seen.add(target);
    const inertEl = target as HTMLElement & { inert?: boolean };
    const hadInertAttr =
      typeof target.hasAttribute === "function"
        ? target.hasAttribute("inert")
        : target.getAttribute("inert") !== null;
    const prevInertProp = inertEl.inert;
    const prevAriaHidden = target.getAttribute("aria-hidden");
    savedInert.push({
      el: target,
      hadInertAttr,
      prevInertProp,
      prevAriaHidden,
    });
    try {
      inertEl.inert = true;
    } catch {
      /* read-only inert in minimal DOM mocks */
    }
    target.setAttribute("inert", "");
    target.setAttribute("aria-hidden", "true");
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && opts.onEscape) {
      if (e.defaultPrevented) return;
      if (opts.shouldHandleEscape && !opts.shouldHandleEscape()) return;
      e.preventDefault();
      e.stopPropagation();
      opts.onEscape();
      return;
    }
    if (e.key !== "Tab") return;
    const focusables = getFocusable(container);
    if (focusables.length === 0) {
      e.preventDefault();
      if (container.getAttribute("tabindex") === null)
        container.setAttribute("tabindex", "-1");
      container.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (e.shiftKey) {
      if (!active || active === first || !container.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !container.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  };

  container.addEventListener("keydown", onKeyDown);

  if (opts.autoFocus !== false) {
    const target = opts.initialFocus ?? getFocusable(container)[0] ?? container;
    if (target === container && container.getAttribute("tabindex") === null) {
      container.setAttribute("tabindex", "-1");
    }
    target.focus();
  }

  let released = false;
  return (releaseOpts?: ReleaseTrapOptions) => {
    if (released) return;
    released = true;

    if (typeof container.removeEventListener === "function") {
      container.removeEventListener("keydown", onKeyDown);
    }

    for (const saved of savedInert) {
      const inertEl = saved.el as unknown as { inert?: boolean };
      try {
        if (saved.prevInertProp === undefined) {
          delete inertEl.inert;
        } else {
          inertEl.inert = saved.prevInertProp;
        }
      } catch {
        /* ignore in minimal DOM mocks */
      }
      if (saved.hadInertAttr) saved.el.setAttribute("inert", "");
      else saved.el.removeAttribute("inert");

      if (saved.prevAriaHidden === null)
        saved.el.removeAttribute("aria-hidden");
      else saved.el.setAttribute("aria-hidden", saved.prevAriaHidden);
    }

    const releaseTrigger = resolveElement(opts.trigger);
    if (releaseTrigger) releaseTrigger.setAttribute("aria-expanded", "false");

    if (releaseOpts?.restoreFocus !== false && opts.restoreFocus) {
      const target =
        opts.restoreFocus === true
          ? capturedFocus
          : resolveElement(opts.restoreFocus);
      if (
        target &&
        target !== document.body &&
        target.isConnected !== false &&
        typeof target.focus === "function"
      ) {
        target.focus();
      }
    }
  };
}
