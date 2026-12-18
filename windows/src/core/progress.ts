// Shared accessible progressbar controller for Hub (settings.html) and Island
// (index.html) asynchronous transfers (WCAG 2.2 SC 4.1.2, SC 4.1.3).
//
// Attaches ARIA progressbar semantics to an existing visual track element
// without changing its CSS classes or layout, and routes start, throttled
// milestone progress, indeterminate status, completion, and error announcements
// through the per-document live regions in `core/live-region.ts`.

import { announce } from "./live-region";

export interface ProgressBarOptions {
  /** Existing progress track element (e.g. `.hub-progress`, `.update-bar`, `.up-track`). */
  track: HTMLElement;
  /** Accessible label for the progressbar (`aria-label`). */
  label?: string;
  /** Element ID(s) that label the progressbar (`aria-labelledby`). */
  labelledBy?: string;
  /** Minimum numeric value (default: 0). */
  min?: number;
  /** Maximum numeric value (default: 100). */
  max?: number;
  /** Percentage step between polite milestone announcements (default: 25). */
  milestoneStep?: number;
  /** Minimum interval in ms between polite milestone announcements (default: 3000). */
  minIntervalMs?: number;
  /** Target Document for live-region announcements (defaults to `track.ownerDocument` or `globalThis.document`). */
  doc?: Document;
  /** Optional clock override for deterministic tests (defaults to `Date.now`). */
  now?: () => number;
  /** Optional formatter for default determinate `aria-valuetext` (defaults to `${value}%`). */
  formatValueText?: (value: number) => string;
  /** Optional formatter for milestone speech announcements. */
  formatMilestone?: (value: number, valueText: string) => string;
}

export interface ProgressSetOptions {
  /** Custom `aria-valuetext` (defaults to `formatValueText(value)` or `${value}%`). */
  valueText?: string;
  /** Custom spoken announcement for milestone updates. */
  announcement?: string;
  /** Suppress live-region speech while still updating ARIA attributes. */
  silent?: boolean;
}

export interface ProgressIndeterminateOptions {
  /** Custom spoken announcement (defaults to `valueText`). */
  announcement?: string;
  /** Suppress live-region speech while still updating ARIA attributes. */
  silent?: boolean;
  /** Force re-announcement even if the spoken text is unchanged. */
  force?: boolean;
}

export interface ProgressBarController {
  readonly el: HTMLElement;
  /** Sets or updates `aria-label` (clears `aria-labelledby`). */
  setLabel(label: string): void;
  /** Sets or updates `aria-labelledby` (clears `aria-label`). */
  setLabelledBy(id: string): void;
  /** Announces transfer start politely (idempotent while active until reset/complete/error). */
  start(message?: string, opts?: { silent?: boolean }): void;
  /**
   * Updates determinate progress (`aria-valuenow` and `aria-valuetext`) and
   * politely announces milestone steps gated by `milestoneStep` and `minIntervalMs`.
   */
  setValue(value: number, opts?: ProgressSetOptions): void;
  /**
   * Switches to indeterminate mode by removing `aria-valuenow` while keeping
   * `aria-valuetext`, and politely announces status changes (deduplicated).
   */
  setIndeterminate(
    valueText: string,
    opts?: ProgressIndeterminateOptions,
  ): void;
  /**
   * Marks transfer complete (`aria-valuenow = max`, `aria-valuetext` updated)
   * and politely announces completion once per cycle.
   */
  complete(
    message?: string,
    opts?: { valueText?: string; silent?: boolean },
  ): void;
  /**
   * Announces a transfer error assertively (`politeness: "assertive"`),
   * deduplicated by `dedupeKey` (scoped per Document) or last message.
   */
  error(message: string, opts?: { dedupeKey?: string; silent?: boolean }): void;
  /** Resets cycle tracking (start, milestones, indeterminate, completion, error dedupe). */
  reset(): void;
}

const ERROR_DEDUPE = new WeakMap<Document, Map<string, string>>();

function getErrorMap(doc: Document | undefined): Map<string, string> | null {
  const target =
    doc ??
    (typeof globalThis.document !== "undefined"
      ? globalThis.document
      : undefined);
  if (!target) return null;
  let map = ERROR_DEDUPE.get(target);
  if (!map) {
    map = new Map<string, string>();
    ERROR_DEDUPE.set(target, map);
  }
  return map;
}

/**
 * Attaches ARIA progressbar semantics (`role="progressbar"`, `aria-valuemin`,
 * `aria-valuemax`, `aria-valuenow`, `aria-valuetext`, `aria-label`/`aria-labelledby`)
 * to `options.track` and coordinates throttled polite progress announcements and
 * assertive error alerts through `core/live-region.ts`.
 */
export function createProgressBar(
  options: ProgressBarOptions,
): ProgressBarController {
  const { track } = options;
  const min = options.min ?? 0;
  const max = options.max ?? 100;
  const milestoneStep = options.milestoneStep ?? 25;
  const minIntervalMs = options.minIntervalMs ?? 3000;
  const clock = options.now ?? (() => Date.now());
  const formatValueText =
    options.formatValueText ?? ((value: number) => `${value}%`);

  const resolveDoc = (): Document | undefined =>
    options.doc ?? (track.ownerDocument || undefined);

  track.setAttribute("role", "progressbar");
  track.setAttribute("aria-valuemin", String(min));
  track.setAttribute("aria-valuemax", String(max));
  track.setAttribute("aria-valuenow", String(min));

  let currentLabel = options.label?.trim() ?? "";

  const setLabel = (label: string) => {
    const trimmed = label.trim();
    currentLabel = trimmed;
    if (trimmed) {
      track.removeAttribute("aria-labelledby");
      track.setAttribute("aria-label", trimmed);
    } else {
      track.removeAttribute("aria-label");
    }
  };

  const setLabelledBy = (id: string) => {
    const trimmed = id.trim();
    if (trimmed) {
      track.removeAttribute("aria-label");
      track.setAttribute("aria-labelledby", trimmed);
    } else {
      track.removeAttribute("aria-labelledby");
    }
  };

  if (options.labelledBy) {
    setLabelledBy(options.labelledBy);
  } else if (options.label) {
    setLabel(options.label);
  }

  let started = false;
  let completed = false;
  let lastMilestoneBucket = 0;
  let lastAnnouncedAt = 0;
  let lastIndeterminateText: string | null = null;
  let lastErrorText: string | null = null;
  let lastErrorDedupeKey: string | null = null;

  const clearRecordedErrorDedupe = () => {
    if (lastErrorDedupeKey) {
      getErrorMap(resolveDoc())?.delete(lastErrorDedupeKey);
      lastErrorDedupeKey = null;
    }
    lastErrorText = null;
  };

  const defaultMilestoneText = (value: number, valueText: string): string => {
    if (options.formatMilestone) {
      return options.formatMilestone(value, valueText);
    }
    return currentLabel ? `${currentLabel}: ${valueText}` : valueText;
  };

  const start = (message?: string, opts?: { silent?: boolean }) => {
    if (started) return;
    started = true;
    completed = false;
    lastMilestoneBucket = 0;
    lastIndeterminateText = null;
    clearRecordedErrorDedupe();
    const text = message?.trim();
    if (!opts?.silent && text) {
      lastAnnouncedAt = clock();
      announce(text, { politeness: "polite", doc: resolveDoc() });
    }
  };

  const setValue = (value: number, opts?: ProgressSetOptions) => {
    const clamped = Number.isFinite(value)
      ? Math.round(Math.max(min, Math.min(max, value)))
      : min;
    const valueText = opts?.valueText ?? formatValueText(clamped);
    track.setAttribute("aria-valuenow", String(clamped));
    track.setAttribute("aria-valuetext", valueText);
    lastIndeterminateText = null;

    if (opts?.silent) return;
    if (clamped <= min || clamped >= max || milestoneStep <= 0) return;

    const bucket = Math.floor((clamped - min) / milestoneStep);
    if (bucket <= lastMilestoneBucket) return;

    const nowMs = clock();
    if (lastAnnouncedAt > 0 && nowMs - lastAnnouncedAt < minIntervalMs) {
      return;
    }

    lastMilestoneBucket = bucket;
    lastAnnouncedAt = nowMs;
    const spoken = (
      opts?.announcement ?? defaultMilestoneText(clamped, valueText)
    ).trim();
    if (spoken) {
      announce(spoken, { politeness: "polite", doc: resolveDoc() });
    }
  };

  const setIndeterminate = (
    valueText: string,
    opts?: ProgressIndeterminateOptions,
  ) => {
    const trimmedValue = valueText.trim();
    track.removeAttribute("aria-valuenow");
    if (trimmedValue) {
      track.setAttribute("aria-valuetext", trimmedValue);
    } else {
      track.removeAttribute("aria-valuetext");
    }

    if (opts?.silent) return;
    const spoken = (opts?.announcement ?? trimmedValue).trim();
    if (!spoken) return;
    if (!opts?.force && spoken === lastIndeterminateText) return;
    lastIndeterminateText = spoken;
    lastAnnouncedAt = clock();
    announce(spoken, { politeness: "polite", doc: resolveDoc() });
  };

  const complete = (
    message?: string,
    opts?: { valueText?: string; silent?: boolean },
  ) => {
    const valueText = opts?.valueText ?? formatValueText(max);
    track.setAttribute("aria-valuenow", String(max));
    track.setAttribute("aria-valuetext", valueText);
    lastIndeterminateText = null;

    if (completed) return;
    completed = true;
    started = false;
    lastMilestoneBucket =
      milestoneStep > 0 ? Math.floor((max - min) / milestoneStep) : 0;
    clearRecordedErrorDedupe();

    const text = message?.trim();
    if (!opts?.silent && text) {
      lastAnnouncedAt = clock();
      announce(text, { politeness: "polite", doc: resolveDoc() });
    }
  };

  const error = (
    message: string,
    opts?: { dedupeKey?: string; silent?: boolean },
  ) => {
    const text = message.trim();
    started = false;
    completed = false;
    lastIndeterminateText = null;
    if (opts?.silent || !text) return;

    if (opts?.dedupeKey) {
      const map = getErrorMap(resolveDoc());
      if (map?.get(opts.dedupeKey) === text) {
        return;
      }
      map?.set(opts.dedupeKey, text);
      lastErrorDedupeKey = opts.dedupeKey;
    } else if (lastErrorText === text) {
      return;
    }

    lastErrorText = text;
    announce(text, { politeness: "assertive", doc: resolveDoc() });
  };

  const reset = () => {
    started = false;
    completed = false;
    lastMilestoneBucket = 0;
    lastAnnouncedAt = 0;
    lastIndeterminateText = null;
    clearRecordedErrorDedupe();
  };

  return {
    el: track,
    setLabel,
    setLabelledBy,
    start,
    setValue,
    setIndeterminate,
    complete,
    error,
    reset,
  };
}
