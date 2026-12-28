// Shared per-document live region announcer and accessible banner helpers.
//
// Lumen runs separate WebView2 documents (index.html, pill.html, settings.html).
// Screen readers (NVDA, JAWS, Windows Narrator) often miss live regions that
// are inserted into the DOM with text already populated. Mounting two persistent
// visually-hidden regions per Document on first use — one polite (role="status")
// and one assertive (role="alert") — and routing dynamic announcements through
// them with a clear-then-set cycle ensures reliable speech without stealing focus.

import type { Msg } from "../i18n/runtime";
import { clear, h, type Attrs, type Child } from "../views/dom";

export type Politeness = "polite" | "assertive";
export type BannerTag = "div" | "span" | "p";

export interface AnnounceOptions {
  politeness?: Politeness;
  /** Minimum interval in ms between announcements on this politeness channel. */
  throttleMs?: number;
  /**
   * Optional coalescing key for throttled announcements on this channel.
   * Throttled calls with the same key replace only that key's queued message,
   * while distinct keys are preserved and flushed in order.
   */
  coalesceKey?: string;
  /** Target Document (defaults to globalThis.document). */
  doc?: Document;
}

export interface BannerAttrs extends Attrs {
  /** Suppress speech announcement (useful on full-view redraws when text is unchanged). */
  silent?: boolean;
  /**
   * Optional deduplication key scoped per Document and politeness channel.
   * Consecutive visible banners with the same key and text do not re-announce.
   */
  dedupeKey?: string;
  /** HTML tag for the banner element (defaults to "div"). */
  tag?: BannerTag;
  /** Minimum interval in ms between announcements on this politeness channel. */
  throttleMs?: number;
}

export interface LiveBannerSlotOptions {
  /** Default politeness level (defaults to "polite"). */
  politeness?: Politeness;
  /** Element tag (defaults to "div"). */
  tag?: BannerTag;
  /** Base CSS class name(s) for the container. */
  class?: string;
  /** Additional attributes passed to `h()` on creation. */
  attrs?: Attrs;
  /** When true, hides the element initially and whenever cleared. */
  hideWhenEmpty?: boolean;
  /** CSS class toggled on when non-empty (e.g. "on" for `.pn-flash`). */
  activeClass?: string;
  /** CSS class toggled on when empty (e.g. "is-empty" for `.mail-status-line`). */
  emptyClass?: string;
  /** Target Document (defaults to globalThis.document). */
  doc?: Document;
}

export interface LiveBannerShowOptions {
  /** Override politeness for this message (updates `role` accordingly). */
  politeness?: Politeness;
  /** Keep the slot's default ARIA role even when politeness is overridden. */
  keepRole?: boolean;
  /** Override className for this message. */
  class?: string;
  /** Additional child nodes rendered alongside the text (e.g. Undo button). */
  children?: Child[];
  /**
   * When true and `children` are provided, renders only `children` inside the
   * slot instead of prepending `<span>{text}</span>`, while still using `text`
   * (or `announcement`) for deduplication and `announce()`.
   */
  replaceContent?: boolean;
  /** Custom spoken text when it differs from the displayed text. */
  announcement?: string;
  /** Suppress speech announcement for this update. */
  silent?: boolean;
  /** Force re-announcement even if the text and politeness are unchanged. */
  force?: boolean;
  /** Minimum interval in ms between announcements on this channel. */
  throttleMs?: number;
}

export interface LiveBannerSlot {
  readonly el: HTMLElement;
  show(text: string, options?: LiveBannerShowOptions): void;
  clear(options?: { class?: string }): void;
}

export interface FieldErrorSlotOptions extends LiveBannerSlotOptions {
  /** Stable element `id` used for `aria-describedby` linkage (auto-generated if omitted). */
  id?: string;
  /** Prefix for auto-generated element IDs when `id` is omitted (defaults to `"field-err"`). */
  idPrefix?: string;
}

export interface FieldErrorShowOptions extends LiveBannerShowOptions {
  /** Form control(s) to mark with `aria-invalid="true"` and link via `aria-describedby`. */
  controls?: Element | Iterable<Element | null | undefined>;
  /** When true, moves keyboard focus to the first invalid control. */
  focusFirst?: boolean;
  /** When true, clears each bound control's invalid state on its next `input` event. */
  clearOnInput?: boolean;
}

export interface FieldErrorSlot extends LiveBannerSlot {
  readonly id: string;
  show(text: string, options?: FieldErrorShowOptions): void;
  clear(options?: { class?: string }): void;
  clearControl(
    control: Element,
    options?: { clearSlotIfEmpty?: boolean },
  ): void;
}

const VISUALLY_HIDDEN_STYLE =
  "position:fixed;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;" +
  "clip:rect(0,0,0,0);clip-path:inset(50%);white-space:nowrap;border:0;pointer-events:none";

const DEFAULT_COALESCE_KEY = Symbol("default");
type CoalesceKey = string | symbol;

interface PendingAnnouncement {
  text: string;
  throttleMs: number;
}

interface ChannelState {
  el: HTMLElement;
  lastSentAt: number | null;
  pendingQueue: Map<CoalesceKey, PendingAnnouncement>;
  throttleTimer: ReturnType<typeof setTimeout> | null;
  commitTimer: ReturnType<typeof setTimeout> | null;
}

interface DocumentLiveState {
  polite: ChannelState;
  assertive: ChannelState;
  lastBannerText: Map<string, string>;
}

const REGIONS = new WeakMap<Document, DocumentLiveState>();

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    (timer as { unref(): void }).unref();
  }
}

function createRegion(doc: Document, politeness: Politeness): HTMLElement {
  const el = doc.createElement("div");
  el.setAttribute("role", politeness === "assertive" ? "alert" : "status");
  el.setAttribute("aria-live", politeness);
  el.setAttribute("aria-atomic", "true");
  el.setAttribute("data-live-region", politeness);
  el.setAttribute("style", VISUALLY_HIDDEN_STYLE);
  return el;
}

function createChannel(doc: Document, politeness: Politeness): ChannelState {
  return {
    el: createRegion(doc, politeness),
    lastSentAt: null,
    pendingQueue: new Map<CoalesceKey, PendingAnnouncement>(),
    throttleTimer: null,
    commitTimer: null,
  };
}

function getState(doc: Document | undefined): DocumentLiveState | null {
  const target =
    doc ??
    (typeof globalThis.document !== "undefined"
      ? globalThis.document
      : undefined);
  if (!target?.body) return null;
  let state = REGIONS.get(target);
  if (!state) {
    state = {
      polite: createChannel(target, "polite"),
      assertive: createChannel(target, "assertive"),
      lastBannerText: new Map<string, string>(),
    };
    REGIONS.set(target, state);
  }
  if (state.polite.el.parentNode !== target.body)
    target.body.append(state.polite.el);
  if (state.assertive.el.parentNode !== target.body)
    target.body.append(state.assertive.el);
  return state;
}

/** Ensures the polite and assertive live regions are mounted in `doc.body`. */
export function ensureLiveRegions(
  doc?: Document,
): { polite: HTMLElement; assertive: HTMLElement } | null {
  const state = getState(doc);
  if (!state) return null;
  return { polite: state.polite.el, assertive: state.assertive.el };
}

const COMMIT_SETTLE_MS = 50;

function commitToChannel(channel: ChannelState, text: string): void {
  if (channel.commitTimer !== null) {
    globalThis.clearTimeout(channel.commitTimer);
    channel.commitTimer = null;
  }
  channel.lastSentAt = Date.now();
  // Clear first and wait an AT-safe settle window so screen readers (NVDA,
  // JAWS, Narrator) register both lazily mounted containers and identical
  // consecutive messages.
  channel.el.textContent = "";
  const timer = globalThis.setTimeout(() => {
    channel.commitTimer = null;
    channel.el.textContent = text;
  }, COMMIT_SETTLE_MS);
  unrefTimer(timer);
  channel.commitTimer = timer;
}

function scheduleThrottleFlush(channel: ChannelState, delayMs: number): void {
  if (channel.throttleTimer !== null) return;
  const timer = globalThis.setTimeout(() => {
    channel.throttleTimer = null;
    const first = channel.pendingQueue.entries().next();
    if (first.done) return;
    const [key, entry] = first.value;
    channel.pendingQueue.delete(key);
    commitToChannel(channel, entry.text);
    const next = channel.pendingQueue.values().next();
    if (!next.done) {
      scheduleThrottleFlush(channel, COMMIT_SETTLE_MS + next.value.throttleMs);
    }
  }, delayMs);
  unrefTimer(timer);
  channel.throttleTimer = timer;
}

/**
 * Announces a status message or alert to assistive technology via the document's
 * persistent visually-hidden live regions without moving keyboard focus.
 */
export function announce(message: string, options: AnnounceOptions = {}): void {
  const text = message.trim();
  if (!text) return;

  const state = getState(options.doc);
  if (!state) return;

  const politeness: Politeness = options.politeness ?? "polite";
  const throttleMs = options.throttleMs ?? 0;
  const channel = state[politeness];

  if (throttleMs > 0) {
    const now = Date.now();
    const elapsed =
      channel.lastSentAt !== null ? now - channel.lastSentAt : Infinity;
    if (
      (channel.lastSentAt !== null && elapsed < throttleMs) ||
      channel.pendingQueue.size > 0
    ) {
      const key: CoalesceKey = options.coalesceKey || DEFAULT_COALESCE_KEY;
      channel.pendingQueue.set(key, { text, throttleMs });
      if (channel.throttleTimer === null) {
        const remaining = Math.max(throttleMs - elapsed, 0);
        const delayMs =
          channel.commitTimer !== null
            ? Math.max(remaining, COMMIT_SETTLE_MS)
            : remaining;
        scheduleThrottleFlush(channel, delayMs);
      }
      return;
    }
  }

  if (channel.throttleTimer !== null) {
    globalThis.clearTimeout(channel.throttleTimer);
    channel.throttleTimer = null;
  }
  channel.pendingQueue.clear();
  commitToChannel(channel, text);
}

function isInitiallyHidden(attrs: Attrs): boolean {
  if (attrs.hidden === true || attrs.hidden === "") return true;
  if (typeof attrs.style === "string") {
    const normalized = attrs.style.replace(/\s+/g, "").toLowerCase();
    if (normalized.includes("display:none")) return true;
  }
  return false;
}

/**
 * Clears the stored deduplication entry for a banner `dedupeKey` so a future
 * banner with the same text will be announced again.
 */
export function resetBannerDedupe(
  dedupeKey: string,
  politeness?: Politeness,
  doc?: Document,
): void {
  const state = getState(doc);
  if (!state) return;
  if (politeness) {
    state.lastBannerText.delete(`${politeness}:${dedupeKey}`);
  } else {
    state.lastBannerText.delete(`polite:${dedupeKey}`);
    state.lastBannerText.delete(`assertive:${dedupeKey}`);
  }
}

function buildBanner(
  politeness: Politeness,
  attrs: BannerAttrs,
  children: Child[],
): HTMLElement {
  const { silent, dedupeKey, tag = "div", throttleMs, ...domAttrs } = attrs;
  const role = politeness === "assertive" ? "alert" : "status";
  const merged: Attrs = {
    role,
    "aria-live": "off",
    ...domAttrs,
  };
  const el = h(tag, merged, ...children);
  if (!silent && !isInitiallyHidden(domAttrs)) {
    const text = (el.textContent ?? "").trim();
    if (text) {
      if (dedupeKey) {
        const state = getState(undefined);
        const key = `${politeness}:${dedupeKey}`;
        if (state && state.lastBannerText.get(key) === text) {
          return el;
        }
        state?.lastBannerText.set(key, text);
      }
      announce(text, { politeness, throttleMs });
    }
  }
  return el;
}

/**
 * Creates a polite status banner (`role="status"`, `aria-live="off"`) built on `h()`.
 * When created visibly with text content, routes speech exclusively through `announce()`,
 * unless `silent: true` or deduplicated via `dedupeKey`.
 */
export function statusBanner(
  attrs: BannerAttrs = {},
  ...children: Child[]
): HTMLElement {
  return buildBanner("polite", attrs, children);
}

/**
 * Creates an assertive alert banner (`role="alert"`, `aria-live="off"`) built on `h()`.
 * When created visibly with text content, routes speech exclusively through `announce()`,
 * unless `silent: true` or deduplicated via `dedupeKey`.
 */
export function alertBanner(
  attrs: BannerAttrs = {},
  ...children: Child[]
): HTMLElement {
  return buildBanner("assertive", attrs, children);
}

/**
 * Creates a persistent banner slot that updates in place and routes speech
 * exclusively through `announce()` (setting `aria-live="off"` on the visible
 * container to prevent double announcements in Chromium/WebView2 + Narrator/NVDA/JAWS).
 */
export function liveBannerSlot(
  options: LiveBannerSlotOptions = {},
): LiveBannerSlot {
  const defaultPoliteness: Politeness = options.politeness ?? "polite";
  const tag: BannerTag = options.tag ?? "div";
  const defaultRole = defaultPoliteness === "assertive" ? "alert" : "status";
  const baseClass = options.class;
  const initialClass = [baseClass, options.emptyClass]
    .filter(Boolean)
    .join(" ");

  const el = h(tag, {
    ...options.attrs,
    ...(initialClass ? { class: initialClass } : {}),
    role: defaultRole,
    "aria-live": "off",
    ...(options.hideWhenEmpty ? { hidden: true } : {}),
  });
  if (options.hideWhenEmpty) {
    el.hidden = true;
    el.style.display = "none";
  }

  let lastSpoken = "";
  let lastPoliteness: Politeness | null = null;

  const clearSlot = (clearOpts?: { class?: string }) => {
    clear(el);
    if (clearOpts?.class !== undefined) {
      el.className = clearOpts.class;
    } else if (baseClass !== undefined) {
      el.className = baseClass;
    }
    if (options.activeClass) el.classList.remove(options.activeClass);
    if (options.emptyClass) el.classList.add(options.emptyClass);
    if (options.hideWhenEmpty) {
      el.hidden = true;
      el.style.display = "none";
    }
    el.setAttribute("role", defaultRole);
    lastSpoken = "";
    lastPoliteness = null;
  };

  const show = (text: string, showOpts: LiveBannerShowOptions = {}) => {
    const trimmed = text.trim();
    if (!trimmed) {
      clearSlot(
        showOpts.class !== undefined ? { class: showOpts.class } : undefined,
      );
      return;
    }
    const politeness: Politeness = showOpts.politeness ?? defaultPoliteness;
    el.setAttribute(
      "role",
      showOpts.keepRole
        ? defaultRole
        : politeness === "assertive"
          ? "alert"
          : "status",
    );
    if (showOpts.class !== undefined) {
      el.className = showOpts.class;
    }
    if (options.activeClass) el.classList.add(options.activeClass);
    if (options.emptyClass) el.classList.remove(options.emptyClass);
    if (options.hideWhenEmpty) {
      el.hidden = false;
      el.style.display = "";
    }
    const extraChildren = showOpts.children?.filter(
      (c): c is Exclude<Child, null | undefined | false> =>
        c !== null && c !== undefined && c !== false,
    );
    if (extraChildren && extraChildren.length > 0) {
      clear(el);
      const nodes = extraChildren.map((c) =>
        typeof c === "string"
          ? c
          : typeof c === "object" && c !== null && "nodeType" in c
            ? (c as Node)
            : String(c),
      );
      if (showOpts.replaceContent) {
        el.append(...nodes);
      } else {
        el.append(h("span", { text }), ...nodes);
      }
    } else {
      el.textContent = text;
    }

    const spoken = (showOpts.announcement ?? text).trim();
    if (!showOpts.silent && spoken) {
      if (
        showOpts.force ||
        spoken !== lastSpoken ||
        politeness !== lastPoliteness
      ) {
        lastSpoken = spoken;
        lastPoliteness = politeness;
        announce(spoken, {
          politeness,
          throttleMs: showOpts.throttleMs,
          doc: options.doc,
        });
      }
    }
  };

  return { el, show, clear: clearSlot };
}

export interface BindFieldErrorOptions extends BannerAttrs {
  /** Prefix for the generated error element ID when `id` is not provided. */
  idPrefix?: string;
}

let nextFieldErrorId = 0;

function normalizeControls(
  controls?: Element | Iterable<Element | null | undefined>,
): Element[] {
  if (!controls) return [];
  if (typeof (controls as Element).getAttribute === "function") {
    return [controls as Element];
  }
  return [...(controls as Iterable<Element | null | undefined>)].filter(
    (c): c is Element => c != null,
  );
}

function addDescribedByToken(control: Element, token: string): void {
  const existing = control.getAttribute("aria-describedby")?.trim();
  const ids = existing ? existing.split(/\s+/) : [];
  if (!ids.includes(token)) {
    ids.push(token);
    control.setAttribute("aria-describedby", ids.join(" "));
  }
}

function removeDescribedByToken(control: Element, token: string): void {
  const existing = control.getAttribute("aria-describedby")?.trim();
  if (!existing) return;
  const remaining = existing.split(/\s+/).filter((id) => id !== token);
  if (remaining.length > 0) {
    control.setAttribute("aria-describedby", remaining.join(" "));
  } else {
    control.removeAttribute("aria-describedby");
  }
}

/**
 * Creates an `alertBanner` error node and links it to one or more form controls
 * via `aria-describedby` (merging without overwriting existing IDs) and
 * `aria-invalid="true"` (WCAG 2.2 SC 3.3.1, ARIA1, ARIA21).
 */
export function bindFieldError(
  controls: Element | Iterable<Element | null | undefined>,
  message: string | Msg,
  options: BindFieldErrorOptions = {},
): HTMLElement {
  const {
    idPrefix = "field-err",
    id: explicitId,
    class: className,
    ...bannerAttrs
  } = options;
  const id =
    typeof explicitId === "string" && explicitId.trim()
      ? explicitId.trim()
      : `${idPrefix}-${++nextFieldErrorId}`;
  const banner = alertBanner({
    ...bannerAttrs,
    id,
    class: className ?? "hub-note ac-error",
    text: message,
  });
  for (const control of normalizeControls(controls)) {
    addDescribedByToken(control, id);
    control.setAttribute("aria-invalid", "true");
  }
  return banner;
}

/**
 * Removes `aria-invalid` and the given `errorId` (when provided) from
 * `aria-describedby` on one or more form controls, preserving unrelated
 * description IDs and removing `aria-describedby` when empty.
 */
export function clearFieldError(
  controls: Element | Iterable<Element | null | undefined>,
  errorId?: string | null,
): void {
  const trimmedId = errorId?.trim() || null;
  for (const control of normalizeControls(controls)) {
    control.removeAttribute("aria-invalid");
    if (trimmedId) {
      removeDescribedByToken(control, trimmedId);
    }
  }
}

/**
 * Stateful field-error slot wrapping `liveBannerSlot` with a stable element `id`.
 * Marks invalid controls with `aria-invalid="true"`, merges `aria-describedby`
 * without overwriting existing IDs, cleans up attributes when cleared or edited,
 * and optionally moves focus to the first invalid control (WCAG 2.2 SC 3.3.1,
 * SC 4.1.3, ARIA1, ARIA19, ARIA21).
 */
export function fieldErrorSlot(
  options: FieldErrorSlotOptions = {},
): FieldErrorSlot {
  const {
    id: explicitId,
    idPrefix = "field-err",
    attrs,
    politeness = "assertive",
    hideWhenEmpty = true,
    ...rest
  } = options;

  const attrId = typeof attrs?.id === "string" ? attrs.id.trim() : "";
  const id =
    typeof explicitId === "string" && explicitId.trim()
      ? explicitId.trim()
      : attrId || `${idPrefix}-${++nextFieldErrorId}`;

  const slot = liveBannerSlot({
    ...rest,
    politeness,
    hideWhenEmpty,
    attrs: {
      ...attrs,
      id,
    },
  });

  const boundControls = new Set<Element>();
  const inputCleanups = new Map<Element, () => void>();

  const detachCleanup = (control: Element) => {
    const off = inputCleanups.get(control);
    if (off) {
      off();
      inputCleanups.delete(control);
    }
  };

  const unbindControl = (control: Element) => {
    detachCleanup(control);
    removeDescribedByToken(control, id);
    control.removeAttribute("aria-invalid");
    boundControls.delete(control);
  };

  const clearControl = (
    control: Element,
    clearOpts?: { clearSlotIfEmpty?: boolean },
  ) => {
    unbindControl(control);
    if (clearOpts?.clearSlotIfEmpty && boundControls.size === 0) {
      slot.clear();
    }
  };

  const clearAll = (clearOpts?: { class?: string }) => {
    for (const control of [...boundControls]) {
      unbindControl(control);
    }
    slot.clear(clearOpts);
  };

  const show = (text: string, showOpts: FieldErrorShowOptions = {}) => {
    const trimmed = text.trim();
    if (!trimmed) {
      clearAll(
        showOpts.class !== undefined ? { class: showOpts.class } : undefined,
      );
      return;
    }

    const { controls, focusFirst, clearOnInput, ...bannerOpts } = showOpts;
    const nextControls = normalizeControls(controls);
    const nextSet = new Set(nextControls);

    for (const prev of [...boundControls]) {
      if (!nextSet.has(prev)) {
        unbindControl(prev);
      }
    }

    for (const control of nextControls) {
      addDescribedByToken(control, id);
      control.setAttribute("aria-invalid", "true");
      boundControls.add(control);
      if (clearOnInput && !inputCleanups.has(control)) {
        const onInput = () => {
          clearControl(control, { clearSlotIfEmpty: true });
        };
        control.addEventListener("input", onInput);
        inputCleanups.set(control, () => {
          control.removeEventListener("input", onInput);
        });
      }
    }

    slot.show(text, bannerOpts);

    if (focusFirst && nextControls.length > 0) {
      (nextControls[0] as HTMLElement).focus?.();
    }
  };

  return {
    el: slot.el,
    id,
    show,
    clear: clearAll,
    clearControl,
  };
}
