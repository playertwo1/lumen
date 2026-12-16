// Shared keyboard accessibility helpers for vanilla DOM overlays, modal cards,
// and tablists (WCAG 2.2 SC 2.1.1, SC 2.4.3, SC 4.1.2).

import type { Msg } from "../i18n/i18n";
import { clear } from "./dom";

function isHiddenOrInert(el: HTMLElement): boolean {
  if (el.hidden || el.getAttribute("hidden") !== null) return true;
  if (el.getAttribute("aria-hidden") === "true") return true;
  if ((el as { inert?: boolean }).inert || el.getAttribute("inert") !== null)
    return true;
  if (el.style?.display === "none" || el.style?.visibility === "hidden")
    return true;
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

const TRANSIENT_DATA_ATTRS = new Set([
  "data-state",
  "data-active",
  "data-open",
  "data-busy",
  "data-expanded",
  "data-selected",
]);

function getDataIdentityAttrs(el: HTMLElement): [string, string][] {
  const out: [string, string][] = [];
  const attrs = el.attributes as unknown;
  if (attrs instanceof Map) {
    for (const [name, value] of attrs.entries()) {
      if (
        typeof name === "string" &&
        name.startsWith("data-") &&
        name !== "data-focus-key" &&
        !TRANSIENT_DATA_ATTRS.has(name) &&
        typeof value === "string" &&
        value !== ""
      ) {
        out.push([name, value]);
      }
    }
  } else if (attrs && typeof (attrs as ArrayLike<Attr>).length === "number") {
    const list = attrs as ArrayLike<Attr>;
    for (let i = 0; i < list.length; i++) {
      const attr = list[i];
      if (
        attr?.name.startsWith("data-") &&
        attr.name !== "data-focus-key" &&
        !TRANSIENT_DATA_ATTRS.has(attr.name) &&
        attr.value !== ""
      ) {
        out.push([attr.name, attr.value]);
      }
    }
  }
  return out;
}

export interface PreserveFocusOptions {
  /** Fallback focus target if `container` has no focusable controls left after redraw. */
  fallback?: HTMLElement | null | (() => HTMLElement | null);
}

/**
 * Preserves keyboard focus across a synchronous DOM redraw of `container`
 * (WCAG 2.2 SC 2.4.3, SC 3.2.2). No-op when `document.activeElement` is
 * outside `container`, so background async refreshes never steal focus.
 */
export function preserveFocusAroundRedraw<T>(
  container: HTMLElement,
  redraw: () => T,
  opts: PreserveFocusOptions = {},
): T {
  const active = document.activeElement as HTMLElement | null;
  if (
    !active ||
    active === document.body ||
    active === container ||
    !container.contains(active)
  ) {
    return redraw();
  }

  const focusKey = active.getAttribute("data-focus-key");
  const id = active.id || active.getAttribute("id");
  const dataAttrs = getDataIdentityAttrs(active);
  const tagName = active.tagName;
  const ariaLabel = active.getAttribute("aria-label");
  const focusablesBefore = getFocusable(container);
  const prevIndex = focusablesBefore.indexOf(active);

  let selectionStart: number | null = null;
  let selectionEnd: number | null = null;
  let selectionDirection: "forward" | "backward" | "none" | null = null;
  if (tagName === "INPUT" || tagName === "TEXTAREA") {
    try {
      const input = active as HTMLInputElement;
      if (
        typeof input.selectionStart === "number" &&
        typeof input.selectionEnd === "number"
      ) {
        selectionStart = input.selectionStart;
        selectionEnd = input.selectionEnd;
        selectionDirection = input.selectionDirection ?? null;
      }
    } catch {
      /* input types like date/number/checkbox do not support selection */
    }
  }

  const result = redraw();

  const afterActive = document.activeElement as HTMLElement | null;
  if (afterActive === active && container.contains(active)) {
    return result;
  }
  if (
    afterActive &&
    afterActive !== active &&
    afterActive !== document.body &&
    afterActive.isConnected !== false &&
    afterActive.parentNode !== null
  ) {
    return result;
  }

  const focusablesAfter = getFocusable(container);
  let target: HTMLElement | null = null;
  let matchedByIdentity = false;

  if (focusKey) {
    target =
      focusablesAfter.find(
        (el) => el.getAttribute("data-focus-key") === focusKey,
      ) ?? null;
    if (target) matchedByIdentity = true;
  }
  if (!target && id) {
    target =
      focusablesAfter.find((el) => (el.id || el.getAttribute("id")) === id) ??
      null;
    if (target) matchedByIdentity = true;
  }
  if (!target && dataAttrs.length > 0) {
    target =
      focusablesAfter.find(
        (el) =>
          el.tagName === tagName &&
          dataAttrs.every(([k, v]) => el.getAttribute(k) === v),
      ) ?? null;
    if (target) matchedByIdentity = true;
  }
  if (!target && ariaLabel) {
    const labelMatches = focusablesAfter.filter(
      (el) =>
        el.tagName === tagName && el.getAttribute("aria-label") === ariaLabel,
    );
    if (labelMatches.length === 1) {
      target = labelMatches[0];
      matchedByIdentity = true;
    }
  }
  if (!target && prevIndex >= 0 && focusablesAfter.length > 0) {
    target = focusablesAfter[Math.min(prevIndex, focusablesAfter.length - 1)];
  }
  if (!target && opts.fallback) {
    const fb = resolveElement(opts.fallback);
    if (fb && fb !== document.body && fb.isConnected !== false) {
      target = fb;
    }
  }

  if (target && typeof target.focus === "function") {
    target.focus();
    if (
      matchedByIdentity &&
      selectionStart !== null &&
      selectionEnd !== null &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA") &&
      typeof (target as HTMLInputElement).setSelectionRange === "function"
    ) {
      try {
        (target as HTMLInputElement).setSelectionRange(
          selectionStart,
          selectionEnd,
          selectionDirection ?? undefined,
        );
      } catch {
        /* ignore unsupported input types */
      }
    }
  }

  return result;
}

/**
 * Clears `container`, runs `render`, and preserves keyboard focus across the
 * synchronous DOM redraw using `preserveFocusAroundRedraw` (WCAG 2.2 SC 2.4.3).
 * No-op when `document.activeElement` is outside `container`; falls back to
 * `opts.fallback` when no focusable child remains.
 */
export function redrawPreservingFocus<T>(
  container: HTMLElement,
  render: () => T,
  opts: PreserveFocusOptions = {},
): T {
  return preserveFocusAroundRedraw(
    container,
    () => {
      clear(container);
      return render();
    },
    opts,
  );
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

export type ModalRole = "dialog" | "alertdialog";

export type ModalLabelOptions =
  | { labelledBy: string; label?: never }
  | { label: string | Msg; labelledBy?: never };

export type CreateModalHostOptions = ModalLabelOptions & {
  container: HTMLElement;
  /** Dialog ARIA role (default: `"dialog"`). */
  role?: ModalRole;
  /** Optional `aria-describedby` ID reference. */
  describedBy?: string;
  /** Element (or resolver) to focus on activation; defaults to first focusable child or container. */
  initialFocus?: HTMLElement | null | (() => HTMLElement | null);
  /** Whether to move focus immediately on activation (default: true). */
  autoFocus?: boolean;
  /** Called when Escape is pressed inside the active modal. */
  onEscape?: () => void;
  /** Optional guard deciding whether Escape should invoke `onEscape`. */
  shouldHandleEscape?: () => boolean;
  /** Focus restoration target when deactivated. */
  restoreFocus?: RestoreFocusTarget;
  /** Trigger control that opened the modal (synced via `aria-expanded`). */
  trigger?: HTMLElement | null | (() => HTMLElement | null);
  /** Static sibling/background containers to isolate with `inert` and `aria-hidden="true"`. */
  inertTargets?: readonly (HTMLElement | null | undefined)[];
  /** Dynamic resolver for sibling/background containers computed at activation time. */
  getInertTargets?: () => readonly (HTMLElement | null | undefined)[];
  /**
   * When true, applies `role`, `aria-modal="true"`, and label attributes only
   * while active and restores their prior values on deactivation (e.g. responsive drawers).
   */
  semanticsWhileActive?: boolean;
};

export interface ModalHostActivateOptions {
  initialFocus?: HTMLElement | null | (() => HTMLElement | null);
  trigger?: HTMLElement | null | (() => HTMLElement | null);
  restoreFocus?: RestoreFocusTarget;
}

export interface ModalHostHandle {
  activate(overrideOpts?: ModalHostActivateOptions): void;
  deactivate(releaseOpts?: ReleaseTrapOptions): void;
  isActive(): boolean;
}

interface SavedModalSemantics {
  role: string | null;
  ariaModal: string | null;
  ariaLabel: string | null;
  ariaLabelledBy: string | null;
  ariaDescribedBy: string | null;
}

/**
 * Shared modal host helper over `trapFocus`. Enforces valid dialog semantics
 * (`role="dialog" | "alertdialog"`, `aria-modal="true"`, and an accessible name
 * via `aria-labelledby` or `aria-label`), manages sibling `inert` isolation
 * (including dynamic `getInertTargets`), Escape dismissal, and conditional
 * focus restoration (WCAG 2.2 SC 2.1.1, SC 2.4.3, SC 4.1.2).
 */
export function createModalHost(opts: CreateModalHostOptions): ModalHostHandle {
  const { container } = opts;
  const role: ModalRole = opts.role ?? "dialog";
  if (role !== "dialog" && role !== "alertdialog") {
    throw new Error(
      `createModalHost requires role "dialog" or "alertdialog", got "${String(role)}"`,
    );
  }
  // A live `Msg` is resolved when applied, so a language change is never undone.
  const currentLabel = () =>
    opts.label === undefined ? "" : String(opts.label).trim();
  const label = currentLabel();
  const labelledBy =
    typeof opts.labelledBy === "string" ? opts.labelledBy.trim() : "";
  if (!label && !labelledBy) {
    throw new Error(
      "createModalHost requires a non-empty label or labelledBy accessible name",
    );
  }
  const describedBy =
    typeof opts.describedBy === "string" ? opts.describedBy.trim() : "";

  function applySemantics() {
    container.setAttribute("role", role);
    container.setAttribute("aria-modal", "true");
    if (labelledBy) {
      container.setAttribute("aria-labelledby", labelledBy);
    } else if (container.getAttribute("aria-label") !== currentLabel()) {
      container.setAttribute("aria-label", currentLabel());
    }
    if (describedBy) {
      container.setAttribute("aria-describedby", describedBy);
    }
  }

  function captureSemantics(): SavedModalSemantics {
    return {
      role: container.getAttribute("role"),
      ariaModal: container.getAttribute("aria-modal"),
      ariaLabel: container.getAttribute("aria-label"),
      ariaLabelledBy: container.getAttribute("aria-labelledby"),
      ariaDescribedBy: container.getAttribute("aria-describedby"),
    };
  }

  function restoreSemantics(saved: SavedModalSemantics) {
    const restoreAttr = (name: string, prev: string | null) => {
      if (prev === null) container.removeAttribute(name);
      else container.setAttribute(name, prev);
    };
    restoreAttr("role", saved.role);
    restoreAttr("aria-modal", saved.ariaModal);
    restoreAttr("aria-label", saved.ariaLabel);
    restoreAttr("aria-labelledby", saved.ariaLabelledBy);
    restoreAttr("aria-describedby", saved.ariaDescribedBy);
  }

  if (!opts.semanticsWhileActive) {
    applySemantics();
  }

  let releaseTrap: ((releaseOpts?: ReleaseTrapOptions) => void) | null = null;
  let savedSemantics: SavedModalSemantics | null = null;

  return {
    activate(overrideOpts?: ModalHostActivateOptions) {
      if (releaseTrap) return;
      if (opts.semanticsWhileActive) {
        savedSemantics = captureSemantics();
      }
      applySemantics();

      const inertTargets: (HTMLElement | null | undefined)[] = [];
      if (opts.inertTargets) inertTargets.push(...opts.inertTargets);
      if (opts.getInertTargets) inertTargets.push(...opts.getInertTargets());

      const initialFocusRef =
        overrideOpts && "initialFocus" in overrideOpts
          ? overrideOpts.initialFocus
          : opts.initialFocus;
      const trigger =
        overrideOpts && "trigger" in overrideOpts
          ? overrideOpts.trigger
          : opts.trigger;
      const restoreFocus =
        overrideOpts && "restoreFocus" in overrideOpts
          ? overrideOpts.restoreFocus
          : opts.restoreFocus;

      releaseTrap = trapFocus(container, {
        initialFocus: resolveElement(initialFocusRef),
        autoFocus: opts.autoFocus,
        onEscape: opts.onEscape,
        shouldHandleEscape: opts.shouldHandleEscape,
        restoreFocus,
        trigger,
        inertTargets,
      });
    },
    deactivate(releaseOpts?: ReleaseTrapOptions) {
      if (!releaseTrap) return;
      const release = releaseTrap;
      releaseTrap = null;
      const prevSemantics = savedSemantics;
      savedSemantics = null;
      if (opts.semanticsWhileActive && prevSemantics) {
        restoreSemantics(prevSemantics);
      }
      release(releaseOpts);
    },
    isActive() {
      return releaseTrap !== null;
    },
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

  tabs.forEach((item, index) => {
    item.tab.id = item.id;
    item.tab.setAttribute("role", "tab");
    const controls = item.controls ?? panelId;
    if (controls) item.tab.setAttribute("aria-controls", controls);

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

  tablist.removeAttribute("aria-owns");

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

export interface WireMasterListOptions {
  /** Container element holding the list rows (e.g. `.pn-rows`). */
  list: HTMLElement;
  /** CSS class selector for navigable row items. Defaults to `".pn-row"`. */
  itemSelector?: string;
  /** Wrap around from last to first and vice versa. Defaults to `true`. */
  loop?: boolean;
}

export interface MasterListHandle {
  /** Recomputes roving `tabindex` after dynamic list updates (e.g. search filtering). */
  sync(): void;
  /** Removes event listeners from the list container. */
  destroy(): void;
}

/**
 * Wires roving `tabindex` and vertical `ArrowDown` / `ArrowUp` / `Home` / `End`
 * keyboard navigation on master-detail lists (`.pn-rows`).
 */
export function wireMasterList(opts: WireMasterListOptions): MasterListHandle {
  const { list } = opts;
  const selector = opts.itemSelector ?? ".pn-row";
  const loop = opts.loop ?? true;

  function getItems(): HTMLElement[] {
    return Array.from(list.querySelectorAll<HTMLElement>(selector)).filter(
      (el) => !isHiddenOrInert(el) && !isDisabled(el),
    );
  }

  function findItem(node: EventTarget | null, items: HTMLElement[]): number {
    let cur = node as HTMLElement | null;
    while (cur && cur !== list) {
      const idx = items.indexOf(cur);
      if (idx !== -1) return idx;
      cur = cur.parentElement;
    }
    return -1;
  }

  function sync() {
    const items = getItems();
    if (items.length === 0) return;
    const focusedIdx = findItem(document.activeElement, items);
    if (focusedIdx !== -1) {
      setRovingTabindex(items, focusedIdx);
      return;
    }
    const currentIdx = items.findIndex(
      (el) =>
        el.getAttribute("aria-current") === "true" ||
        el.getAttribute("aria-selected") === "true" ||
        el.classList.contains("on"),
    );
    setRovingTabindex(items, currentIdx !== -1 ? currentIdx : 0);
  }

  const onFocusIn = (e: FocusEvent) => {
    const items = getItems();
    if (items.length === 0) return;
    const idx = findItem(e.target, items);
    if (idx !== -1) setRovingTabindex(items, idx);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const items = getItems();
    if (items.length === 0) return;
    const activeIdx = findItem(document.activeElement, items);
    const targetIdx = activeIdx !== -1 ? activeIdx : findItem(e.target, items);
    if (targetIdx === -1) return;

    let nextIdx = -1;
    if (e.key === "ArrowDown") {
      nextIdx = loop
        ? (targetIdx + 1) % items.length
        : Math.min(targetIdx + 1, items.length - 1);
    } else if (e.key === "ArrowUp") {
      nextIdx = loop
        ? (targetIdx - 1 + items.length) % items.length
        : Math.max(targetIdx - 1, 0);
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = items.length - 1;
    }
    if (nextIdx === -1) return;
    e.preventDefault();
    setRovingTabindex(items, nextIdx);
    const target = items[nextIdx];
    target?.focus();
    target?.scrollIntoView?.({ block: "nearest" });
  };

  list.addEventListener("focusin", onFocusIn);
  list.addEventListener("keydown", onKeyDown);
  sync();

  return {
    sync,
    destroy() {
      if (typeof list.removeEventListener === "function") {
        list.removeEventListener("focusin", onFocusIn);
        list.removeEventListener("keydown", onKeyDown);
      }
    },
  };
}

let a11yUid = 0;
function ensureId(el: HTMLElement, prefix: string, explicit?: string): string {
  if (explicit) {
    el.id = explicit;
    return explicit;
  }
  if (el.id) return el.id;
  const generated = `${prefix}-${++a11yUid}`;
  el.id = generated;
  return generated;
}

function setRovingTabindex(items: HTMLElement[], activeIndex: number) {
  items.forEach((item, index) => {
    const active = index === activeIndex;
    item.setAttribute("tabindex", active ? "0" : "-1");
    item.tabIndex = active ? 0 : -1;
  });
}

function defaultPopupItems(
  container: HTMLElement,
  role: "menuitem" | "option",
): HTMLElement[] {
  const out: HTMLElement[] = [];
  function walk(node: HTMLElement) {
    for (const child of Array.from(node.children)) {
      const el = child as HTMLElement;
      if (isHiddenOrInert(el)) continue;
      if (el.tagName === "BUTTON" || el.getAttribute("role") === role) {
        out.push(el);
        continue;
      }
      walk(el);
    }
  }
  walk(container);
  return out;
}

function isEnabledPopupItem(el: HTMLElement): boolean {
  return (
    !isHiddenOrInert(el) &&
    !isDisabled(el) &&
    el.getAttribute("aria-disabled") !== "true"
  );
}

export interface WirePopupMenuOptions {
  trigger: HTMLElement;
  menu: HTMLElement;
  /** Optional stable ID for `menu` (auto-generated when omitted and `menu.id` is empty). */
  id?: string;
  /** Optional accessible label for `menu`. */
  label?: string;
  /** Optional custom item collector (defaults to button/[role="menuitem"] descendants). */
  getItems?: () => HTMLElement[];
  /** Wire trigger click to toggle the menu (default: true). */
  bindTriggerClick?: boolean;
  /** Call stopPropagation() on trigger click (default: false). */
  stopTriggerPropagation?: boolean;
  /** Called before syncing items and focusing when the menu opens. */
  onOpen?: () => void;
  /** Called after removing global listeners when the menu closes. */
  onClose?: () => void;
}

export interface PopupMenuHandle {
  open(opts?: { focus?: boolean }): void;
  close(restoreFocus?: boolean): void;
  toggle(): void;
  isOpen(): boolean;
  syncItems(activeIndex?: number): HTMLElement[];
  destroy(): void;
}

/**
 * Wires a popup menu trigger and `role="menu"` container with ARIA attributes,
 * roving tabindex on `role="menuitem"` children, ArrowDown/ArrowUp/Home/End
 * navigation, Escape focus restoration, Tab dismissal, and outside pointer dismissal
 * (WCAG 2.2 SC 2.1.1, SC 4.1.2).
 */
export function wirePopupMenu(opts: WirePopupMenuOptions): PopupMenuHandle {
  const { trigger, menu } = opts;
  const menuId = ensureId(menu, "a11y-menu", opts.id);
  menu.setAttribute("role", "menu");
  if (opts.label) menu.setAttribute("aria-label", opts.label);

  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", menuId);

  let opened = false;
  let docListenersAttached = false;

  const collectItems = (): HTMLElement[] =>
    opts.getItems ? opts.getItems() : defaultPopupItems(menu, "menuitem");

  function syncItems(activeIndex?: number): HTMLElement[] {
    const all = collectItems();
    const enabled: HTMLElement[] = [];
    for (const item of all) {
      item.setAttribute("role", "menuitem");
      if (isEnabledPopupItem(item)) {
        enabled.push(item);
      } else {
        item.setAttribute("tabindex", "-1");
        item.tabIndex = -1;
      }
    }
    if (enabled.length > 0) {
      const idx =
        activeIndex !== undefined &&
        activeIndex >= 0 &&
        activeIndex < enabled.length
          ? activeIndex
          : 0;
      setRovingTabindex(enabled, idx);
    }
    return enabled;
  }

  function focusAt(items: HTMLElement[], index: number) {
    if (items.length === 0) return;
    const targetIndex = ((index % items.length) + items.length) % items.length;
    setRovingTabindex(items, targetIndex);
    items[targetIndex].focus();
  }

  const onMenuKeyDown = (e: KeyboardEvent) => {
    if (!opened) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    if (e.key === "Tab") {
      close(false);
      return;
    }
    if (
      e.key !== "ArrowDown" &&
      e.key !== "ArrowUp" &&
      e.key !== "Home" &&
      e.key !== "End"
    ) {
      return;
    }
    const items = syncItems();
    if (items.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const active = document.activeElement as HTMLElement | null;
    const current = active ? items.indexOf(active) : -1;
    if (e.key === "Home") {
      focusAt(items, 0);
    } else if (e.key === "End") {
      focusAt(items, items.length - 1);
    } else if (e.key === "ArrowDown") {
      focusAt(items, current === -1 ? 0 : current + 1);
    } else if (e.key === "ArrowUp") {
      focusAt(items, current === -1 ? items.length - 1 : current - 1);
    }
  };

  const onDocPointerDown = (e: Event) => {
    if (!opened) return;
    const target = e.target as Node | null;
    if (target && (menu.contains(target) || trigger.contains(target))) return;
    close(false);
  };

  const onDocKeyDown = (e: KeyboardEvent) => {
    if (!opened) return;
    const target = e.target as Node | null;
    if (target && menu.contains(target)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab") {
      close(false);
    }
  };

  function attachDocListeners() {
    if (docListenersAttached) return;
    docListenersAttached = true;
    document.addEventListener?.("pointerdown", onDocPointerDown, true);
    document.addEventListener?.("keydown", onDocKeyDown, true);
  }

  function detachDocListeners() {
    if (!docListenersAttached) return;
    docListenersAttached = false;
    document.removeEventListener?.("pointerdown", onDocPointerDown, true);
    document.removeEventListener?.("keydown", onDocKeyDown, true);
  }

  function open(openOpts: { focus?: boolean } = {}) {
    if (!opened) {
      opened = true;
      opts.onOpen?.();
    }
    trigger.setAttribute("aria-expanded", "true");
    const items = syncItems(0);
    attachDocListeners();
    if (openOpts.focus !== false && items.length > 0) {
      items[0].focus();
    }
  }

  function close(restoreFocus = false) {
    detachDocListeners();
    if (!opened) {
      trigger.setAttribute("aria-expanded", "false");
      return;
    }
    opened = false;
    trigger.setAttribute("aria-expanded", "false");
    opts.onClose?.();
    if (restoreFocus) trigger.focus();
  }

  function toggle() {
    if (opened) close(false);
    else open();
  }

  const onTriggerClick = (e: Event) => {
    if (opts.stopTriggerPropagation) e.stopPropagation();
    toggle();
  };

  menu.addEventListener("keydown", onMenuKeyDown);
  if (opts.bindTriggerClick !== false) {
    trigger.addEventListener("click", onTriggerClick);
  }

  syncItems(0);

  return {
    open,
    close,
    toggle,
    isOpen: () => opened,
    syncItems,
    destroy() {
      close(false);
      menu.removeEventListener?.("keydown", onMenuKeyDown);
      if (opts.bindTriggerClick !== false) {
        trigger.removeEventListener?.("click", onTriggerClick);
      }
    },
  };
}

export interface WireListboxOptions {
  listbox: HTMLElement;
  /** Optional combobox input element wired via `aria-activedescendant`. */
  input?: HTMLElement;
  /** Value for `aria-autocomplete` when `input` is provided (default: `"list"`). */
  autocomplete?: "list" | "both" | "inline" | "none";
  /** Initial `aria-expanded` state when `input` is provided (default: `true`). */
  expanded?: boolean;
  /** Optional ID prefix for options missing an `id` in combobox mode. */
  optionIdPrefix?: string;
  /** Single trigger or multiple triggers that control the same popup listbox. */
  trigger?: HTMLElement;
  triggers?: HTMLElement[];
  /** Optional stable ID for `listbox` (auto-generated when omitted and `listbox.id` is empty). */
  id?: string;
  /** Optional initial accessible label for `listbox`. */
  label?: string;
  /** Optional custom option collector (defaults to button/[role="option"] descendants). */
  getOptions?: () => HTMLElement[];
  /** Whether clicking outside the listbox and triggers closes it (default: false). */
  closeOnOutsidePointer?: boolean;
  /** Called when the listbox closes (e.g. via Escape, Tab, or close()). */
  onClose?: (restoreFocus: boolean) => void;
}

export interface ListboxOpenOptions {
  trigger?: HTMLElement;
  label?: string;
  focus?: boolean;
}

export interface ListboxHandle {
  open(opts?: ListboxOpenOptions): void;
  close(restoreFocus?: boolean): void;
  isOpen(): boolean;
  setLabel(label: string): void;
  setExpanded(expanded: boolean): void;
  setActiveOption(option: HTMLElement | null): void;
  syncOptions(activeIndex?: number): HTMLElement[];
  destroy(): void;
}

/**
 * Wires a `role="listbox"` either with a combobox `input` (`role="combobox"`,
 * `aria-controls`, `aria-expanded`, `aria-autocomplete`, `aria-activedescendant`)
 * or with one or more popup trigger buttons (`aria-haspopup="listbox"`,
 * `aria-expanded`, `aria-controls`, roving tabindex, Arrow/Home/End/Escape/Tab)
 * per WCAG 2.2 SC 2.1.1 and SC 4.1.2 (Techniques G108 & G135).
 */
export function wireListbox(opts: WireListboxOptions): ListboxHandle {
  const { listbox, input } = opts;
  const triggers: HTMLElement[] = [];
  if (opts.trigger) triggers.push(opts.trigger);
  if (opts.triggers) {
    for (const tr of opts.triggers) {
      if (!triggers.includes(tr)) triggers.push(tr);
    }
  }

  const listboxId = ensureId(listbox, "a11y-listbox", opts.id);
  const optionIdPrefix = opts.optionIdPrefix ?? `${listboxId}-opt`;
  listbox.setAttribute("role", "listbox");
  if (opts.label) listbox.setAttribute("aria-label", opts.label);

  let opened = input ? opts.expanded !== false : false;
  if (input) {
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-controls", listboxId);
    input.setAttribute("aria-expanded", opened ? "true" : "false");
    input.setAttribute("aria-autocomplete", opts.autocomplete ?? "list");
  }

  for (const tr of triggers) {
    tr.setAttribute("aria-haspopup", "listbox");
    tr.setAttribute("aria-expanded", "false");
    tr.setAttribute("aria-controls", listboxId);
  }

  let activeTrigger: HTMLElement | null = triggers[0] ?? null;
  let docListenersAttached = false;

  const collectOptions = (): HTMLElement[] =>
    opts.getOptions ? opts.getOptions() : defaultPopupItems(listbox, "option");

  function setExpanded(expanded: boolean) {
    opened = expanded;
    if (input) {
      input.setAttribute("aria-expanded", expanded ? "true" : "false");
    }
    syncExpanded();
  }

  function setActiveOption(option: HTMLElement | null) {
    const all = collectOptions();
    for (const el of all) {
      el.setAttribute("role", "option");
      el.setAttribute("aria-selected", el === option ? "true" : "false");
    }
    if (option) {
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "true");
      if (input) {
        const optId = ensureId(option, optionIdPrefix);
        input.setAttribute("aria-activedescendant", optId);
      }
    } else if (input) {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function syncOptions(activeIndex?: number): HTMLElement[] {
    const all = collectOptions();
    const enabled: HTMLElement[] = [];
    for (const option of all) {
      option.setAttribute("role", "option");
      if (option.getAttribute("aria-selected") === null) {
        option.setAttribute("aria-selected", "false");
      }
      if (input) {
        ensureId(option, optionIdPrefix);
        if (isEnabledPopupItem(option)) {
          enabled.push(option);
        }
      } else if (isEnabledPopupItem(option)) {
        enabled.push(option);
      } else {
        option.setAttribute("tabindex", "-1");
        option.tabIndex = -1;
      }
    }

    if (input) {
      if (activeIndex !== undefined) {
        const target =
          activeIndex >= 0 && activeIndex < enabled.length
            ? enabled[activeIndex]
            : null;
        setActiveOption(target);
      } else {
        const selected =
          enabled.find((el) => el.getAttribute("aria-selected") === "true") ??
          null;
        if (selected) {
          input.setAttribute(
            "aria-activedescendant",
            ensureId(selected, optionIdPrefix),
          );
        } else {
          input.removeAttribute("aria-activedescendant");
        }
      }
      return enabled;
    }

    if (enabled.length > 0) {
      const selectedIdx = enabled.findIndex(
        (el) => el.getAttribute("aria-selected") === "true",
      );
      const idx =
        activeIndex !== undefined &&
        activeIndex >= 0 &&
        activeIndex < enabled.length
          ? activeIndex
          : Math.max(selectedIdx, 0);
      setRovingTabindex(enabled, idx);
    }
    return enabled;
  }

  function focusAt(options: HTMLElement[], index: number) {
    if (options.length === 0) return;
    const targetIndex =
      ((index % options.length) + options.length) % options.length;
    setRovingTabindex(options, targetIndex);
    options[targetIndex].focus();
  }

  function syncExpanded() {
    for (const tr of triggers) {
      tr.setAttribute(
        "aria-expanded",
        opened && tr === activeTrigger ? "true" : "false",
      );
    }
  }

  const onListboxKeyDown = (e: KeyboardEvent) => {
    if (!opened) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    if (e.key === "Tab") {
      close(false);
      return;
    }
    if (
      e.key !== "ArrowDown" &&
      e.key !== "ArrowUp" &&
      e.key !== "Home" &&
      e.key !== "End"
    ) {
      return;
    }
    const options = syncOptions();
    if (options.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const active = document.activeElement as HTMLElement | null;
    const current = active ? options.indexOf(active) : -1;
    if (e.key === "Home") {
      focusAt(options, 0);
    } else if (e.key === "End") {
      focusAt(options, options.length - 1);
    } else if (e.key === "ArrowDown") {
      focusAt(options, current === -1 ? 0 : current + 1);
    } else if (e.key === "ArrowUp") {
      focusAt(options, current === -1 ? options.length - 1 : current - 1);
    }
  };

  const onDocPointerDown = (e: Event) => {
    if (!opened || !opts.closeOnOutsidePointer) return;
    const target = e.target as Node | null;
    if (
      target &&
      (listbox.contains(target) || triggers.some((tr) => tr.contains(target)))
    ) {
      return;
    }
    close(false);
  };

  const onDocKeyDown = (e: KeyboardEvent) => {
    if (!opened) return;
    const target = e.target as Node | null;
    if (target && listbox.contains(target)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab") {
      close(false);
    }
  };

  function attachDocListeners() {
    if (docListenersAttached) return;
    docListenersAttached = true;
    if (opts.closeOnOutsidePointer) {
      document.addEventListener?.("pointerdown", onDocPointerDown, true);
    }
    document.addEventListener?.("keydown", onDocKeyDown, true);
  }

  function detachDocListeners() {
    if (!docListenersAttached) return;
    docListenersAttached = false;
    if (opts.closeOnOutsidePointer) {
      document.removeEventListener?.("pointerdown", onDocPointerDown, true);
    }
    document.removeEventListener?.("keydown", onDocKeyDown, true);
  }

  function setLabel(label: string) {
    listbox.setAttribute("aria-label", label);
  }

  function open(openOpts: ListboxOpenOptions = {}) {
    if (openOpts.trigger) {
      activeTrigger = openOpts.trigger;
      if (!triggers.includes(openOpts.trigger)) {
        triggers.push(openOpts.trigger);
        openOpts.trigger.setAttribute("aria-haspopup", "listbox");
        openOpts.trigger.setAttribute("aria-controls", listboxId);
      }
    } else if (!activeTrigger && triggers.length > 0) {
      activeTrigger = triggers[0];
    }
    if (openOpts.label) setLabel(openOpts.label);
    opened = true;
    syncExpanded();
    const options = syncOptions();
    attachDocListeners();
    if (openOpts.focus !== false && options.length > 0) {
      const selectedIdx = options.findIndex(
        (el) => el.getAttribute("aria-selected") === "true",
      );
      focusAt(options, Math.max(selectedIdx, 0));
    }
  }

  function close(restoreFocus = false) {
    detachDocListeners();
    const triggerToFocus = restoreFocus ? activeTrigger : null;
    if (!opened) {
      syncExpanded();
      return;
    }
    opened = false;
    syncExpanded();
    opts.onClose?.(restoreFocus);
    triggerToFocus?.focus();
  }

  if (!input) {
    listbox.addEventListener("keydown", onListboxKeyDown);
  }

  return {
    open,
    close,
    isOpen: () => opened,
    setLabel,
    setExpanded,
    setActiveOption,
    syncOptions,
    destroy() {
      close(false);
      if (input) {
        input.removeAttribute("aria-activedescendant");
      } else {
        listbox.removeEventListener?.("keydown", onListboxKeyDown);
      }
    },
  };
}
