// Shared keyboard accessibility helpers for vanilla DOM overlays, modal cards,
// and tablists (WCAG 2.2 SC 2.1.1, SC 2.4.3, SC 4.1.2).

function isHiddenOrInert(el: HTMLElement): boolean {
  if (el.hidden || el.getAttribute("hidden") !== null) return true;
  if (el.getAttribute("aria-hidden") === "true") return true;
  if ((el as { inert?: boolean }).inert || el.getAttribute("inert") !== null)
    return true;
  if (el.style?.display === "none" || el.style?.visibility === "hidden")
    return true;
  return false;
}

function isDisabled(el: HTMLElement): boolean {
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
  return false;
}

/** Returns all visible, enabled focusable descendants in DOM order. */
export function getFocusable(container: HTMLElement): HTMLElement[] {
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

function resolveElement(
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

export interface TabItem<K extends string = string> {
  key: K;
  tab: HTMLElement;
  id: string;
  controls?: string;
}

export interface WireTablistOptions<K extends string = string> {
  tablist: HTMLElement;
  tabs: TabItem<K>[];
  panel?: HTMLElement | null;
  panelId?: string;
  label?: string;
  active: K | null;
  onSelect: (key: K) => void;
  /** Optional focus hook when `onSelect` rebuilds the tab DOM. */
  focusAfterSelect?: () => void;
}

export interface TablistHandle<K extends string = string> {
  sync(active: K | null): void;
  focusActive(): void;
}

/**
 * Wires ARIA tablist/tab/tabpanel attributes, roving tabindex, and
 * ArrowLeft / ArrowRight / Home / End keyboard navigation.
 */
export function wireTablist<K extends string>(
  opts: WireTablistOptions<K>,
): TablistHandle<K> {
  const { tablist, tabs, panel } = opts;
  tablist.setAttribute("role", "tablist");
  if (opts.label) tablist.setAttribute("aria-label", opts.label);

  const panelId = opts.panelId ?? (panel?.id || "");
  if (panel) {
    panel.setAttribute("role", "tabpanel");
    if (panelId && !panel.id) panel.id = panelId;
  }

  const ownedOutside: string[] = [];
  tabs.forEach((item, index) => {
    item.tab.id = item.id;
    item.tab.setAttribute("role", "tab");
    const controls = item.controls ?? panelId;
    if (controls) item.tab.setAttribute("aria-controls", controls);
    if (!tablist.contains(item.tab)) ownedOutside.push(item.id);

    item.tab.addEventListener("keydown", (e: KeyboardEvent) => {
      let nextIndex = -1;
      if (e.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
      else if (e.key === "ArrowLeft")
        nextIndex = (index - 1 + tabs.length) % tabs.length;
      else if (e.key === "Home") nextIndex = 0;
      else if (e.key === "End") nextIndex = tabs.length - 1;
      if (nextIndex === -1) return;
      e.preventDefault();
      const target = tabs[nextIndex];
      opts.onSelect(target.key);
      if (opts.focusAfterSelect) opts.focusAfterSelect();
      else target.tab.focus();
    });
  });

  if (ownedOutside.length > 0) {
    tablist.setAttribute("aria-owns", ownedOutside.join(" "));
  } else {
    tablist.removeAttribute("aria-owns");
  }

  let currentActive: K | null = opts.active;

  function sync(active: K | null) {
    currentActive = active;
    const hasMatch =
      active !== null && tabs.some((item) => item.key === active);
    let activeId: string | null = null;

    tabs.forEach((item, index) => {
      const selected = hasMatch && item.key === active;
      const tabbable = selected || (!hasMatch && index === 0);
      item.tab.setAttribute("aria-selected", selected ? "true" : "false");
      item.tab.setAttribute("tabindex", tabbable ? "0" : "-1");
      item.tab.tabIndex = tabbable ? 0 : -1;
      if (selected) activeId = item.id;
    });

    if (panel) {
      if (activeId) panel.setAttribute("aria-labelledby", activeId);
      else panel.removeAttribute("aria-labelledby");
    }
  }

  function focusActive() {
    const target = tabs.find((item) => item.key === currentActive) ?? tabs[0];
    target?.tab.focus();
  }

  sync(opts.active);

  return { sync, focusActive };
}

export type ToolbarOrientation = "horizontal" | "vertical";

export interface WireToolbarOptions {
  toolbar: HTMLElement;
  label?: string;
  orientation?: ToolbarOrientation;
  /** Optional explicit control list; defaults to `getFocusable(toolbar)`. */
  items?: HTMLElement[];
  /** Called when Escape is pressed inside the toolbar. */
  onEscape?: (e: KeyboardEvent) => void;
}

export interface ToolbarHandle {
  sync(orientation?: ToolbarOrientation): void;
  focusFirst(): void;
  focusById(id: string): boolean;
  destroy(): void;
}

/**
 * Wires ARIA toolbar attributes, roving tabindex, and orientation-aware
 * arrow / Home / End / Escape keyboard navigation (WCAG 2.2 SC 2.1.1, Techniques G202 & G90).
 */
export function wireToolbar(opts: WireToolbarOptions): ToolbarHandle {
  const { toolbar } = opts;
  let orientation: ToolbarOrientation = opts.orientation ?? "horizontal";
  const controls = opts.items ? [...opts.items] : getFocusable(toolbar);

  toolbar.setAttribute("role", "toolbar");
  if (opts.label) toolbar.setAttribute("aria-label", opts.label);
  toolbar.setAttribute("aria-orientation", orientation);

  let activeIndex = 0;

  function applyTabIndex(index: number) {
    if (controls.length === 0) return;
    activeIndex =
      ((index % controls.length) + controls.length) % controls.length;
    controls.forEach((ctrl, i) => {
      const tabbable = i === activeIndex;
      ctrl.setAttribute("tabindex", tabbable ? "0" : "-1");
      ctrl.tabIndex = tabbable ? 0 : -1;
    });
  }

  function focusIndex(index: number) {
    if (controls.length === 0) return;
    applyTabIndex(index);
    controls[activeIndex]?.focus();
  }

  const onFocusIn = (e: FocusEvent) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const idx = controls.indexOf(target);
    if (idx !== -1) applyTabIndex(idx);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      if (opts.onEscape) {
        opts.onEscape(e);
      }
      return;
    }
    if (controls.length === 0) return;
    const current = controls.indexOf(document.activeElement as HTMLElement);
    const idx = current !== -1 ? current : activeIndex;
    const nextKey = orientation === "vertical" ? "ArrowDown" : "ArrowRight";
    const prevKey = orientation === "vertical" ? "ArrowUp" : "ArrowLeft";
    let nextIndex = -1;
    if (e.key === nextKey) nextIndex = (idx + 1) % controls.length;
    else if (e.key === prevKey)
      nextIndex = (idx - 1 + controls.length) % controls.length;
    else if (e.key === "Home") nextIndex = 0;
    else if (e.key === "End") nextIndex = controls.length - 1;
    if (nextIndex === -1) return;
    e.preventDefault();
    focusIndex(nextIndex);
  };

  toolbar.addEventListener("focusin", onFocusIn);
  toolbar.addEventListener("keydown", onKeyDown);

  const initialFocused = controls.indexOf(
    document.activeElement as HTMLElement,
  );
  applyTabIndex(initialFocused !== -1 ? initialFocused : 0);

  return {
    sync(nextOrientation?: ToolbarOrientation) {
      if (nextOrientation) {
        orientation = nextOrientation;
        toolbar.setAttribute("aria-orientation", orientation);
      }
      applyTabIndex(activeIndex);
    },
    focusFirst() {
      focusIndex(0);
    },
    focusById(id: string) {
      const idx = controls.findIndex((c) => c.id === id);
      if (idx === -1) return false;
      focusIndex(idx);
      return true;
    },
    destroy() {
      if (typeof toolbar.removeEventListener === "function") {
        toolbar.removeEventListener("focusin", onFocusIn);
        toolbar.removeEventListener("keydown", onKeyDown);
      }
    },
  };
}
