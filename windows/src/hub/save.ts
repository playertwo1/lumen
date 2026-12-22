import {
  announce,
  fieldErrorSlot,
  liveBannerSlot,
  type FieldErrorShowOptions,
} from "../core/live-region";
import { h } from "../views/dom";
import { icon } from "./ui";

export const UNDO_TIMEOUT_MS = 8000;

export interface UndoBannerOptions {
  /** Auto-dismiss delay in ms (defaults to 8000 ms). */
  timeoutMs?: number;
  /** When false, caller mounts `el` manually instead of appending to `page`. */
  append?: boolean;
}

export interface UndoBanner {
  readonly el: HTMLElement;
  show(
    message: string,
    onUndo: () => Promise<boolean | undefined> | boolean | undefined,
    restoredAnnouncement?: string,
    onDismiss?: () => void,
  ): void;
  clear(): void;
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
}

/**
 * Shared accessible Undo banner built on `liveBannerSlot`.
 * Announces deletions politely without stealing keyboard focus and auto-dismisses after 8 seconds.
 */
export function undoBanner(
  page: HTMLElement,
  options: UndoBannerOptions = {},
): UndoBanner {
  const timeoutMs = options.timeoutMs ?? UNDO_TIMEOUT_MS;
  const slot = liveBannerSlot({
    class: "hub-undo-banner",
    politeness: "polite",
    hideWhenEmpty: true,
  });
  if (options.append !== false) {
    page.append(slot.el);
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let undoing = false;
  let pendingDismiss: (() => void) | null = null;

  const stopTimer = () => {
    if (timer !== null) {
      globalThis.clearTimeout(timer);
      timer = null;
    }
  };

  const flushDismiss = () => {
    const fn = pendingDismiss;
    pendingDismiss = null;
    fn?.();
  };

  const clear = () => {
    stopTimer();
    undoing = false;
    flushDismiss();
    slot.clear();
  };

  const show: UndoBanner["show"] = (
    message,
    onUndo,
    restoredAnnouncement = "Item restaurado.",
    onDismiss,
  ) => {
    stopTimer();
    flushDismiss();
    undoing = false;
    pendingDismiss = onDismiss ?? null;

    const undoBtn = h("button", {
      type: "button",
      class: "hub-btn small hub-undo-btn",
      text: "Desfazer",
    }) as HTMLButtonElement;

    const dismissBtn = h("button", {
      type: "button",
      class: "hub-icon hub-undo-dismiss",
      title: "Fechar aviso",
      "aria-label": "Fechar aviso",
    }) as HTMLButtonElement;
    dismissBtn.append(icon("x"));

    dismissBtn.addEventListener("click", () => {
      clear();
    });

    undoBtn.addEventListener("click", async () => {
      if (undoing) return;
      undoing = true;
      stopTimer();
      const savedDismiss = pendingDismiss;
      pendingDismiss = null;
      undoBtn.disabled = true;
      dismissBtn.disabled = true;
      try {
        const res = await onUndo();
        if (res === false) {
          pendingDismiss = savedDismiss;
        }
        clear();
        if (res !== false && restoredAnnouncement) {
          announce(restoredAnnouncement, { politeness: "polite" });
        }
      } catch {
        pendingDismiss = savedDismiss;
        clear();
      }
    });

    const actions = h(
      "div",
      { class: "hub-undo-actions" },
      undoBtn,
      dismissBtn,
    );
    slot.show(message, {
      force: true,
      children: [actions],
    });

    if (timeoutMs > 0) {
      timer = globalThis.setTimeout(() => {
        timer = null;
        clear();
      }, timeoutMs);
      unrefTimer(timer);
    }
  };

  return { el: slot.el, show, clear };
}

export type PageSaveResult = "saved" | "failed" | "pending";
export type PageSaveWriter = (
  write: () => Promise<void>,
) => Promise<PageSaveResult>;

export interface PageSaveHandle {
  readonly el: HTMLElement;
  readonly write: PageSaveWriter;
  readonly showError: (
    message: string,
    options?: FieldErrorShowOptions,
  ) => void;
  readonly clearError: () => void;
}

/**
 * One write at a time; keep the form intact until the native store confirms it.
 * Returns `{ write, el, showError, clearError }` without appending `el` so
 * callers can mount it in place and bind validation errors to form controls.
 */
export function createPageSave(page: HTMLElement): PageSaveHandle {
  const error = fieldErrorSlot({
    class: "hub-warn",
    politeness: "assertive",
    hideWhenEmpty: true,
    idPrefix: "hub-save-err",
  });
  let pending = false;
  const showError = (message: string, options: FieldErrorShowOptions = {}) => {
    error.show(message, { force: true, ...options });
  };
  const clearError = () => {
    error.clear();
  };
  const write: PageSaveWriter = async (fn) => {
    if (pending) return "pending";
    pending = true;
    error.clear();
    const activeBefore = document.activeElement as HTMLElement | null;
    const controls = [
      ...page.querySelectorAll<
        | HTMLInputElement
        | HTMLSelectElement
        | HTMLTextAreaElement
        | HTMLButtonElement
      >("input, select, textarea, button"),
    ].map((el) => ({ el, disabled: el.disabled }));
    const disabledActive =
      activeBefore !== null &&
      controls.some(({ el, disabled }) => el === activeBefore && !disabled);
    for (const { el } of controls) el.disabled = true;
    try {
      await fn();
      return "saved";
    } catch (cause) {
      error.show(cause instanceof Error ? cause.message : String(cause), {
        force: true,
      });
      return "failed";
    } finally {
      for (const { el, disabled } of controls) el.disabled = disabled;
      if (
        disabledActive &&
        activeBefore &&
        activeBefore.isConnected !== false &&
        activeBefore.parentNode !== null &&
        !(activeBefore as HTMLButtonElement).disabled &&
        (!document.activeElement || document.activeElement === document.body)
      ) {
        activeBefore.focus?.();
      }
      pending = false;
    }
  };
  return { write, el: error.el, showError, clearError };
}

/** One write at a time; keep the form intact until the native store confirms it. */
export function pageSave(page: HTMLElement): PageSaveWriter {
  const { write, el } = createPageSave(page);
  page.append(el);
  return write;
}
