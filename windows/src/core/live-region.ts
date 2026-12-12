// Shared per-document live region announcer and accessible banner helpers.
//
// Lumen runs separate WebView2 documents (index.html, pill.html, settings.html).
// Screen readers (NVDA, JAWS, Windows Narrator) often miss live regions that
// are inserted into the DOM with text already populated. Mounting two persistent
// visually-hidden regions per Document on first use — one polite (role="status")
// and one assertive (role="alert") — and routing dynamic announcements through
// them with a clear-then-set cycle ensures reliable speech without stealing focus.

import { h, type Attrs, type Child } from "../views/dom";

export type Politeness = "polite" | "assertive";

export interface AnnounceOptions {
  politeness?: Politeness;
  /** Minimum interval in ms between announcements on this politeness channel. */
  throttleMs?: number;
  /** Target Document (defaults to globalThis.document). */
  doc?: Document;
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
  if (!target || !target.body) return null;
  let state = REGIONS.get(target);
  if (!state) {
    state = {
      polite: createChannel(target, "polite"),
      assertive: createChannel(target, "assertive"),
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

function commitToChannel(channel: ChannelState, text: string): void {
  if (channel.commitTimer !== null) {
    globalThis.clearTimeout(channel.commitTimer);
    channel.commitTimer = null;
  }
  channel.lastSentAt = Date.now();
  // Clear first so screen readers re-announce identical consecutive messages.
  channel.el.textContent = "";
  const timer = globalThis.setTimeout(() => {
    channel.commitTimer = null;
    channel.el.textContent = text;
  }, 0);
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

function buildBanner(
  politeness: Politeness,
  attrs: Attrs,
  children: Child[],
): HTMLDivElement {
  const role = politeness === "assertive" ? "alert" : "status";
  const merged: Attrs = {
    role,
    "aria-live": politeness,
    ...attrs,
  };
  const el = h("div", merged, ...children);
  if (!isInitiallyHidden(attrs)) {
    const text = (el.textContent ?? "").trim();
    if (text) announce(text, { politeness });
  }
  return el;
}

/**
 * Creates a polite status banner (`role="status"`, `aria-live="polite"`) built on `h()`.
 * When created visibly with text content, also routes the message through `announce()`.
 */
export function statusBanner(
  attrs: Attrs = {},
  ...children: Child[]
): HTMLDivElement {
  return buildBanner("polite", attrs, children);
}

/**
 * Creates an assertive alert banner (`role="alert"`, `aria-live="assertive"`) built on `h()`.
 * When created visibly with text content, also routes the message through `announce()`.
 */
export function alertBanner(
  attrs: Attrs = {},
  ...children: Child[]
): HTMLDivElement {
  return buildBanner("assertive", attrs, children);
}
