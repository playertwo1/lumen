// Shared per-document live region announcer and accessible banner helpers.
//
// Lumen runs separate WebView2 documents (index.html, pill.html, settings.html).
// Screen readers (NVDA, JAWS, Windows Narrator) often miss live regions that
// are inserted into the DOM with text already populated. Mounting two persistent
// visually-hidden regions per Document on first use — one polite (role="status")
// and one assertive (role="alert") — and routing dynamic announcements through
// them with a clear-then-set cycle ensures reliable speech without stealing focus.

import type { Msg } from "../i18n/i18n";
import { clear, h, type Attrs, type Child } from "../views/dom";

export type Politeness = "polite" | "assertive";
export type BannerTag = "div" | "span" | "p";

export interface AnnounceOptions {
  politeness?: Politeness;
  /** Minimum interval in ms between announcements on this politeness channel. */
  throttleMs?: number;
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

const VISUALLY_HIDDEN_STYLE =
  "position:fixed;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;" +
  "clip:rect(0,0,0,0);clip-path:inset(50%);white-space:nowrap;border:0;pointer-events:none";

interface ChannelState {
  el: HTMLElement;
  lastSentAt: number;
  pendingText: string | null;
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
    lastSentAt: 0,
    pendingText: null,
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
    const elapsed = now - channel.lastSentAt;
    if (channel.lastSentAt > 0 && elapsed < throttleMs) {
      channel.pendingText = text;
      if (channel.throttleTimer === null) {
        const timer = globalThis.setTimeout(() => {
          channel.throttleTimer = null;
          const next = channel.pendingText;
          channel.pendingText = null;
          if (next) commitToChannel(channel, next);
        }, throttleMs - elapsed);
        unrefTimer(timer);
        channel.throttleTimer = timer;
      }
      return;
    }
  }

  if (channel.throttleTimer !== null) {
    globalThis.clearTimeout(channel.throttleTimer);
    channel.throttleTimer = null;
  }
  channel.pendingText = null;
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
      el.append(
        h("span", { text }),
        ...extraChildren.map((c) =>
          typeof c === "string"
            ? c
            : typeof c === "object" && c !== null && "nodeType" in c
              ? (c as Node)
              : String(c),
        ),
      );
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

function normalizeErrorControls(
  controls: Element | Iterable<Element | null | undefined>,
): Element[] {
  return typeof (controls as Element)?.getAttribute === "function"
    ? [controls as Element]
    : [...(controls as Iterable<Element | null | undefined>)].filter(
        (c): c is Element => c != null,
      );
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
  for (const control of normalizeErrorControls(controls)) {
    const existing = control.getAttribute("aria-describedby")?.trim();
    const ids = existing ? existing.split(/\s+/) : [];
    if (!ids.includes(id)) ids.push(id);
    control.setAttribute("aria-describedby", ids.join(" "));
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
  for (const control of normalizeErrorControls(controls)) {
    control.removeAttribute("aria-invalid");
    if (trimmedId) {
      const existing = control.getAttribute("aria-describedby")?.trim();
      if (existing) {
        const remaining = existing
          .split(/\s+/)
          .filter((id) => id && id !== trimmedId);
        if (remaining.length > 0) {
          control.setAttribute("aria-describedby", remaining.join(" "));
        } else {
          control.removeAttribute("aria-describedby");
        }
      }
    }
  }
}
