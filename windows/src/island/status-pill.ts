// Shared controller for Island status pills (#observacao-indicator, #concentracao-indicator, ...).
// Enforces WCAG 2.2 SC 2.4.3 (focus recovery on hide), SC 2.5.3 (label-in-name aria-label),
// SC 4.1.3 (polite live announcements on semantic state transitions), and hit-test updates.

import { announce } from "../core/live-region";
import { getFocusable, setSubtreeActive } from "../views/a11y";
import { type Child, h } from "../views/dom";

export interface StatusPillMountOptions {
  /** Resolves where keyboard focus should move when this pill hides while focused. */
  resolveFallbackFocus?: () => HTMLElement | null;
  /** Called whenever the pill transitions between hidden and visible. */
  onVisibilityChange?: (visible: boolean) => void;
}

export interface StatusPillOptions<S extends string = string>
  extends StatusPillMountOptions {
  id: string;
  initialState: S;
  className?: string;
  /** Optional custom label children; defaults to a single `<span class="rotulo">`. */
  children?: Child[];
  onActivate: () => void;
}

export interface StatusPillVisibleState<S extends string = string> {
  visible: true;
  state: S;
  visibleLabel: string;
  actionLabel: string;
  title?: string;
  announcement?: string;
}

export interface StatusPillHiddenState<S extends string = string> {
  visible: false;
  state: S;
  announcement?: string;
}

export type StatusPillState<S extends string = string> =
  | StatusPillVisibleState<S>
  | StatusPillHiddenState<S>;

export interface StatusPillUpdateOptions {
  /** Suppress live announcement (e.g. during initial startup hydration). */
  silent?: boolean;
}

export interface StatusPillController<S extends string = string> {
  readonly el: HTMLButtonElement;
  isVisible(): boolean;
  update(next: StatusPillState<S>, opts?: StatusPillUpdateOptions): void;
}

/** Builds a WCAG 2.2 SC 2.5.3 (Technique G208) accessible name starting with the visible text. */
export function buildStatusPillAriaLabel(
  visibleLabel: string,
  actionLabel: string,
): string {
  const visible = visibleLabel.trim();
  const action = actionLabel.trim();
  if (!visible) return action;
  if (!action) return visible;
  return `${visible}. ${action}`;
}

function isElementInteractive(el: HTMLElement | null | undefined): boolean {
  if (!el) return false;
  if (el.hidden || el.hasAttribute("hidden")) return false;
  if (el.getAttribute("aria-hidden") === "true") return false;
  if (
    (el as HTMLElement & { inert?: boolean }).inert ||
    el.hasAttribute("inert")
  )
    return false;
  if (el.style?.display === "none" || el.style?.visibility === "hidden")
    return false;
  if ((el as HTMLButtonElement).disabled || el.hasAttribute("disabled"))
    return false;
  return true;
}

export interface ResolveStatusPillFallbackOptions {
  pills: readonly HTMLElement[];
  excluding: HTMLElement;
  expanded: boolean;
  headerEl?: HTMLElement | null;
  botButton?: HTMLElement | null;
}

/**
 * Resolves the focus recovery target when a status pill hides while focused:
 * 1. Next visible status pill
 * 2. Active/first focusable header control when expanded
 * 3. The Island companion button (`botButton`) when compact (or as last resort)
 */
export function resolveStatusPillFallback(
  opts: ResolveStatusPillFallbackOptions,
): HTMLElement | null {
  for (const pill of opts.pills) {
    if (pill !== opts.excluding && isElementInteractive(pill)) {
      return pill;
    }
  }
  if (opts.expanded && opts.headerEl) {
    const headerControls = getFocusable(opts.headerEl);
    if (headerControls.length > 0) {
      return headerControls[0];
    }
  }
  if (opts.botButton && isElementInteractive(opts.botButton)) {
    return opts.botButton;
  }
  return null;
}

/**
 * Creates a shared Island status-pill button controller.
 * Starts hidden and inert; enforces label-in-name, focus recovery, and polite announcements.
 */
export function createStatusPill<S extends string = string>(
  options: StatusPillOptions<S>,
): StatusPillController<S> {
  const dot = h("span", { class: "dot", "aria-hidden": "true" });
  const defaultLabel = options.children ? null : h("span", { class: "rotulo" });
  const classes = ["island-status-pill", options.className]
    .filter(Boolean)
    .join(" ");

  const el = h(
    "button",
    {
      id: options.id,
      class: classes,
      type: "button",
      hidden: true,
      onmousedown: (e) => {
        (e as MouseEvent).stopPropagation();
      },
      onclick: (e) => {
        (e as MouseEvent).stopPropagation();
        options.onActivate();
      },
    },
    dot,
    ...(options.children ?? (defaultLabel ? [defaultLabel] : [])),
  );

  setSubtreeActive(el, false);

  let visible = false;
  let currentState: S = options.initialState;

  return {
    el,
    isVisible() {
      return visible;
    },
    update(next, opts) {
      const prevState = currentState;
      const wasVisible = visible;
      currentState = next.state;

      if (next.visible) {
        if (defaultLabel) {
          defaultLabel.textContent = next.visibleLabel;
        }
        setSubtreeActive(el, true);
        el.removeAttribute("hidden");
        el.setAttribute(
          "aria-label",
          buildStatusPillAriaLabel(next.visibleLabel, next.actionLabel),
        );
        if (next.title) {
          el.setAttribute("title", next.title);
        } else {
          el.removeAttribute("title");
        }
        visible = true;
      } else {
        const activeEl =
          typeof document !== "undefined"
            ? (document.activeElement as HTMLElement | null)
            : null;
        const hasFocus =
          activeEl !== null &&
          activeEl !== document.body &&
          (activeEl === el ||
            (typeof el.contains === "function" && el.contains(activeEl)));
        const fallback = hasFocus
          ? (options.resolveFallbackFocus?.() ?? null)
          : null;
        setSubtreeActive(el, false, fallback);
        el.setAttribute("hidden", "");
        el.removeAttribute("title");
        el.removeAttribute("aria-label");
        visible = false;
      }

      if (
        !opts?.silent &&
        next.state !== prevState &&
        next.announcement &&
        next.announcement.trim() !== ""
      ) {
        announce(next.announcement, { politeness: "polite" });
      }

      if (visible !== wasVisible) {
        options.onVisibilityChange?.(visible);
      }
    },
  };
}
