// Shared Hub preference-save helper with unmount-safe rollback and assertive error feedback.

import type { FlowPrefs } from "../core/flow";
import { liveBannerSlot, type LiveBannerSlot } from "../core/live-region";
import type { HubContext } from "./shell";

export const DEFAULT_PREFS_SAVE_ERROR =
  "Não foi possível salvar a preferência. Tente novamente.";

export interface PrefsSaverOptions {
  /**
   * Optional custom inline error banner slot (e.g. onboarding.ts).
   * When provided, suppresses the Hub shell's shared error toast so only one
   * error surface is shown and announced.
   */
  errorSlot?: LiveBannerSlot;
  /** Default plain-language error message when a save fails. */
  defaultError?: string;
  /** Optional external unmount predicate (combined with page cleanup tracking). */
  isDisposed?: () => boolean;
}

export interface PrefsSaveSpec {
  /** Mutates the cloned preferences object to persist. */
  change: (p: FlowPrefs) => void;
  /**
   * Syncs controls and derived UI state from `ctx.status.prefs`.
   * Called on failure (after shell rollback) and on shell-toast retry success.
   */
  rollback?: (prefs: FlowPrefs) => void;
  /** Optional post-save work that runs only after confirmed persistence. */
  onSuccess?: (prefs: FlowPrefs) => void | Promise<void>;
  /** Optional plain-language error message for this specific setting. */
  errorMessage?: string;
}

export interface PrefsSaver {
  /** Saves a preference change with automatic rollback and error handling. Never rejects. */
  save(spec: PrefsSaveSpec): Promise<boolean>;
  /** Error banner element (the custom slot's element or a hidden-when-empty fallback slot). */
  readonly errorEl: HTMLElement;
  /** Clears any active inline error banner. */
  clearError(): void;
}

/**
 * Creates a page-scoped preference-save helper around `ctx.setPrefs`.
 *
 * - Clears any active inline error banner before each save.
 * - Guards all async rollback/post-save callbacks against page unmount.
 * - Coordinates with `shell.ts`: when the Hub shell handles the error toast and
 *   returns `false`, runs in-place rollback without showing a duplicate banner;
 *   when a custom `errorSlot` is supplied (such as onboarding), suppresses the
 *   shell toast and renders into `errorSlot`; when running against a standalone
 *   test mock whose `setPrefs` rejects, catches the rejection and displays the
 *   assertive fallback `liveBannerSlot`.
 */
export function createPrefsSaver(
  ctx: HubContext,
  options: PrefsSaverOptions = {},
): PrefsSaver {
  let cleanedUp = false;
  const markCleanedUp = () => {
    cleanedUp = true;
  };
  if (typeof ctx.addCleanup === "function") {
    ctx.addCleanup(markCleanedUp);
  } else {
    const prevLeave = ctx.onLeave;
    ctx.onLeave = () => {
      markCleanedUp();
      prevLeave?.();
    };
  }

  const isUnmounted = () => cleanedUp || Boolean(options.isDisposed?.());
  const hasCustomSlot = Boolean(options.errorSlot);
  const errorSlot =
    options.errorSlot ??
    liveBannerSlot({
      class: "hub-note ac-error hub-prefs-error",
      politeness: "assertive",
      hideWhenEmpty: true,
    });
  const defaultError = options.defaultError ?? DEFAULT_PREFS_SAVE_ERROR;

  const clearError = () => {
    errorSlot.clear();
  };

  const save = async (spec: PrefsSaveSpec): Promise<boolean> => {
    errorSlot.clear();
    const message = spec.errorMessage ?? defaultError;
    try {
      const result = await ctx.setPrefs(spec.change, {
        silentToast: hasCustomSlot,
        ...(spec.errorMessage ? { errorMessage: spec.errorMessage } : {}),
        handledRollback: Boolean(spec.rollback),
        onRetrySuccess: () => {
          if (isUnmounted()) return;
          errorSlot.clear();
          spec.rollback?.(ctx.status.prefs);
          if (spec.onSuccess) {
            void Promise.resolve(spec.onSuccess(ctx.status.prefs)).catch(
              () => {},
            );
          }
        },
      });
      if (result === false) {
        if (!isUnmounted()) {
          spec.rollback?.(ctx.status.prefs);
          if (hasCustomSlot) {
            errorSlot.show(message, { force: true });
          }
        }
        return false;
      }
      if (!isUnmounted() && spec.onSuccess) {
        await spec.onSuccess(ctx.status.prefs);
      }
      return true;
    } catch {
      if (!isUnmounted()) {
        spec.rollback?.(ctx.status.prefs);
        errorSlot.show(message, { force: true });
      }
      return false;
    }
  };

  return {
    save,
    errorEl: errorSlot.el,
    clearError,
  };
}
