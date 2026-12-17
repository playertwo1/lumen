// Narrow ARIA toolbar keyboard navigation helper (WCAG 2.2 SC 2.1.1, Techniques G202 & G90).

import { getFocusable } from "./a11y-focus";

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
