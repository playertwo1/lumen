// Narrow modal host helper over `trapFocus` (WCAG 2.2 SC 2.1.1, SC 2.4.3, SC 4.1.2).

import type { Msg } from "../i18n/runtime";
import {
  type ReleaseTrapOptions,
  type RestoreFocusTarget,
  resolveElement,
  trapFocus,
} from "./a11y-focus";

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
