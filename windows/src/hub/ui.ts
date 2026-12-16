// Small pieces the Coucou window's pages are drawn with: icons, rows, cards,
// switches, segmented controls. Same look as the Mac's (FlowHub.swift).

import {
  alertBanner,
  announce,
  resetBannerDedupe,
  statusBanner,
} from "../core/live-region";
import { getFocusable } from "../views/a11y";
import {
  h,
  decorativeCanvas,
  informativeCanvas,
  type Attrs,
} from "../views/dom";
export { decorativeCanvas, informativeCanvas };
import { Msg, t } from "../i18n/i18n";
import type { FlowKeyId } from "../core/flow";

/** Stroke icons on a 24×24 grid, standing in for the Mac's SF Symbols. */
export const HUB_ICONS: Record<string, string> = {
  mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3",
  record:
    "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  chart: "M5 20v-7M10 20V6M15 20v-9M20 20V9",
  book: "M5 4.5h10a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3V4.5zM5 17a3 3 0 0 1 3-3h10",
  bolt: "M13 3 5 13h6l-1 8 8-10h-6l1-8z",
  // Command buttons of the pill (mochi/buttons.rs), drawn like the rest: strokes, no fill.
  prev: "M19 5v14L9 12l10-7zM6 5v14",
  next: "M5 5v14l10-7L5 5zM18 5v14",
  play: "M7 4.5v15l12-7.5-12-7.5z",
  pause: "M8 5v14M16 5v14",
  volumeDown: "M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4zM16 12h5",
  volumeUp: "M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4zM16 12h5M18.5 9.5v5",
  volumeMute: "M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4zM16 9.5l5 5M21 9.5l-5 5",
  sunDim: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  sun: "M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4",
  columns: "M4 5h7v14H4zM13 5h7v14h-7z",
  undo: "M9 6 4 11l5 5M4 11h10a5 5 0 0 1 0 10h-3",
  text: "M3.5 18 8 6l4.5 12M5 14h6M17.5 11a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6zM20.3 10.8V18",
  sliders: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  gear: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7",
  grid: "M4.5 4.5h6v6h-6zM13.5 4.5h6v6h-6zM4.5 13.5h6v6h-6zM13.5 13.5h6v6h-6z",
  terminal: "M3.5 5.5h17v13h-17zM7 10l3 2.5L7 15M12.5 15H17",
  chat: "M4 5.5h16v10H10l-4 3.5v-3.5H4z",
  puzzle:
    "M9 4h4v2a1.8 1.8 0 1 0 3.6 0V4H20v5.5h-2a1.8 1.8 0 1 0 0 3.6h2V20h-5.5v-2a1.8 1.8 0 1 0-3.6 0v2H4v-6.4h2a1.8 1.8 0 1 0 0-3.6H4V4h5z",
  phone:
    "M8 2.8h8a1.6 1.6 0 0 1 1.6 1.6v15.2a1.6 1.6 0 0 1-1.6 1.6H8a1.6 1.6 0 0 1-1.6-1.6V4.4A1.6 1.6 0 0 1 8 2.8zM11 18h2",
  wave: "M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4",
  keyboard: "M3 6.5h18v11H3zM6.5 10h1M10 10h1M13.5 10h1M17 10h.5M7 14h10",
  copy: "M8.5 8.5h11v11.5h-11zM5 15.5V4h11",
  pin: "M9 4h6l-1 5 3 3v1.5H13V20l-1 1-1-1v-6.5H7V12l3-3-1-5z",
  link: "M10 13a4.5 4.5 0 0 0 6.4 0l2.1-2.1a4.5 4.5 0 0 0-6.4-6.4L10.8 5.8M14 11a4.5 4.5 0 0 0-6.4 0l-2.1 2.1a4.5 4.5 0 0 0 6.4 6.4l1.3-1.3",
  folder:
    "M3.5 6.5a1.5 1.5 0 0 1 1.5-1.5h4.2l2 2H19a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5v-11z",
  trash: "M5 7h14M10 4h4M7 7l1 13h8l1-13M10 11v6M14 11v6",
  x: "M6.5 6.5l11 11M17.5 6.5l-11 11",
  warning: "M12 4 3 19.5h18L12 4zM12 10v4.5M12 17.2h.01",
  plus: "M12 5v14M5 12h14",
  pencil: "M4.5 19.5l4-1 10.5-10.5-3-3L5.5 15.5l-1 4z",
  download: "M12 4v11M7 10l5 5 5-5M5 20h14",
  upload: "M12 15V4M7 9l5-5 5 5M5 20h14",
  file: "M6 3.5h8l4 4V20.5H6zM14 3.5v4h4",
  check: "M5 12.5 9.5 17 19 7.5",
  dots: "M6 12h.01M12 12h.01M18 12h.01",
  lock: "M6.5 11h11v9h-11zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  window: "M3.5 5h17v14h-17zM3.5 9h17",
  tray: "M3.5 13.5 6 5h12l2.5 8.5V19h-17zM3.5 13.5h5a3.5 3.5 0 0 0 7 0h5",
  filter: "M4 7h16M7 12h10M10 17h4",
  nosign: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM6 6l12 12",
  star: "M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z",
  search:
    "M10.5 3a7.5 7.5 0 0 1 5.96 12.06l4.24 4.24-1.4 1.4-4.24-4.24A7.5 7.5 0 1 1 10.5 3zm0 2a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z",
  calendar:
    "M4.5 6.5h15a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 19V8a1.5 1.5 0 0 1 1.5-1.5zM8 3.5v4M16 3.5v4M3 10.5h18",
  clock: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5v4.8l3.2 2",
  bell: "M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 20.5h4",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6z",
  branch:
    "M7 8.5v7M7 3.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM7 15.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM17 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM17 10.5c0 4-5 3.5-10 5",
  monitor: "M3.5 4.5h17v11.5h-17zM9 20h6M12 16v4",
  globe:
    "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c-5 5-5 12 0 17M12 3.5c5 5 5 12 0 17",
  chevronLeft: "M14.5 6l-6 6 6 6",
  chevronRight: "M9.5 6l6 6-6 6",
  menu: "M4 6h16M4 12h16M4 18h16",
  move: "M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3",
  edgeBottom:
    "M4 5.5h16a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 17V7A1.5 1.5 0 0 1 4 5.5zM8 15.5h8",
  edgeBottomLeft:
    "M4 5.5h16a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 17V7A1.5 1.5 0 0 1 4 5.5zM5.5 15.5h6",
  edgeBottomRight:
    "M4 5.5h16a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 17V7A1.5 1.5 0 0 1 4 5.5zM12.5 15.5h6",
  edgeLeft:
    "M4 5.5h16a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 17V7A1.5 1.5 0 0 1 4 5.5zM5.5 8.5v7",
  edgeRight:
    "M4 5.5h16a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 17V7A1.5 1.5 0 0 1 4 5.5zM18.5 8.5v7",
  edgeTop:
    "M4 5.5h16a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 17V7A1.5 1.5 0 0 1 4 5.5zM8 8.5h8",
};

export function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", HUB_ICONS[name] ?? "");
  svg.append(path);
  return svg;
}

export function iconButton(
  name: string,
  title: string | Msg,
  onclick: () => void,
): HTMLElement {
  const b = h("button", {
    type: "button",
    class: "hub-icon",
    title,
    "aria-label": title,
    onclick,
  });
  b.append(icon(name));
  return b;
}

/** Copy icon button that swaps to a green check for 1.5s and announces "Copiado" politely. */
export function copyIconButton(
  title: string,
  onCopy: () => void,
  copiedLabel = "Copiado",
  durationMs = 1500,
): HTMLElement {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const badge = h("span", {
    class: "hub-copy-badge",
    "aria-hidden": "true",
    text: copiedLabel,
  });
  badge.hidden = true;
  const btn = h("button", {
    type: "button",
    class: "hub-icon",
    title,
    "aria-label": title,
  });
  btn.append(icon("copy"));

  const reset = () => {
    timer = null;
    btn.classList.remove("copied");
    btn.title = title;
    btn.setAttribute("title", title);
    btn.setAttribute("aria-label", title);
    btn.replaceChildren(icon("copy"));
    badge.hidden = true;
  };

  btn.addEventListener("click", () => {
    onCopy();
    if (timer !== null) clearTimeout(timer);
    btn.classList.add("copied");
    btn.title = copiedLabel;
    btn.setAttribute("title", copiedLabel);
    btn.setAttribute("aria-label", copiedLabel);
    btn.replaceChildren(icon("check"));
    badge.hidden = false;
    announce(copiedLabel, { politeness: "polite" });
    timer = setTimeout(reset, durationMs);
    if (typeof timer === "object" && timer && "unref" in timer) {
      (timer as { unref?: () => void }).unref?.();
    }
  });

  return h("span", { class: "hub-copy-wrap" }, badge, btn);
}

export function label(text: string): HTMLElement {
  return h("h2", { class: "hub-label", text });
}

let nextHeadingId = 0;

/** Semantic section heading (<h2>) with optional extra classes. */
export function sectionHeading(
  text: string,
  className = "",
): HTMLHeadingElement {
  return h("h2", {
    class: ["hub-section-heading", className].filter(Boolean).join(" "),
    text,
  }) as HTMLHeadingElement;
}

/** Semantic card or sub-section heading (<h3>) with optional extra classes. */
export function cardHeading(text: string, className = ""): HTMLHeadingElement {
  return h("h3", {
    class: ["hub-card-heading", className].filter(Boolean).join(" "),
    text,
  }) as HTMLHeadingElement;
}

/** Formats an accessible name that binds an action to its parent item context. */
export function contextualLabel(action: string, context: string): string {
  const act = action.trim();
  const ctx = context.trim();
  if (!ctx) return act;
  if (!act) return ctx;
  return `${act}: ${ctx}`;
}

/** Sets or updates a contextualized aria-label ("{action}: {context}") on a control. */
export function setContextualLabel(
  el: HTMLElement,
  action: string,
  context: string,
): void {
  const full = contextualLabel(action, context);
  if (full) el.setAttribute("aria-label", full);
}

/** Button with visible text and contextualized aria-label ("{action}: {context}"). */
export function contextualButton(
  text: string,
  context: string,
  onclick: () => void,
  kind: "" | "primary" | "danger" | "subtle" = "",
  small = false,
): HTMLButtonElement {
  const b = button(text, onclick, kind, small);
  setContextualLabel(b, text, context);
  return b;
}

/** Select with contextualized aria-label ("{action}: {context}"). */
export function contextualSelect<T extends string>(
  options: [T, string][],
  value: T,
  onChange: (v: T) => void,
  actionLabel: string,
  context: string,
  className = "hub-select",
): HTMLSelectElement {
  const el = select(
    options,
    value,
    onChange,
    contextualLabel(actionLabel, context),
  );
  if (className !== "hub-select") el.className = className;
  return el;
}

export interface AssistantCardOptions {
  className?: string;
  headingClassName?: string;
  attrs?: Record<string, string>;
}

/**
 * Assistant card container with a linked <h3> heading via aria-labelledby.
 * Returns the container element and its heading so callers can append badges or body nodes.
 */
export function assistantCard(
  title: string,
  opts: AssistantCardOptions = {},
): { el: HTMLElement; heading: HTMLHeadingElement; titleId: string } {
  const titleId = `hub-card-title-${++nextHeadingId}`;
  const heading = cardHeading(title, opts.headingClassName ?? "");
  heading.id = titleId;
  const el = h("div", {
    class: opts.className ?? "av-card",
    role: "group",
    "aria-labelledby": titleId,
    ...(opts.attrs ?? {}),
  });
  return { el, heading, titleId };
}

export function card(...children: (HTMLElement | null | false)[]): HTMLElement {
  const el = h("div", { class: "hub-card" });
  for (const c of children) if (c) el.append(c);
  return el;
}

/** Sets a data-anchor on an element so settings search can scroll to it and glow. */
export function anchor<T extends HTMLElement>(id: string, el: T): T {
  el.dataset.anchor = id;
  return el;
}

export function divider(): HTMLElement {
  return h("div", { class: "hub-divider" });
}

let nextRowId = 0;

function isRowTargetControl(el: Element): boolean {
  const tag = el.tagName;
  if (tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA") return true;
  const role = el.getAttribute("role");
  return role === "switch" || role === "group";
}

function findFirstUnlabeledControl(node: HTMLElement): HTMLElement | null {
  if (isRowTargetControl(node)) {
    return node.getAttribute("aria-label") ||
      node.getAttribute("aria-labelledby")
      ? null
      : node;
  }
  for (const child of node.children) {
    const found = findFirstUnlabeledControl(child as HTMLElement);
    if (found) return found;
  }
  return null;
}

export function row(
  title: string,
  detail: string | null,
  ...trailing: (HTMLElement | null)[]
): HTMLElement {
  const rowId = ++nextRowId;
  const titleId = `hub-row-title-${rowId}`;
  const detailId = detail ? `hub-row-detail-${rowId}` : null;
  const text = h(
    "div",
    { class: "text" },
    h("div", { class: "title", id: titleId, text: title }),
  );
  if (detail && detailId)
    text.append(h("div", { class: "detail", id: detailId, text: detail }));
  const el = h("div", { class: "hub-row" }, text);
  let labeled = false;
  for (const item of trailing) {
    if (!item) continue;
    if (!labeled) {
      const target = findFirstUnlabeledControl(item);
      if (target) {
        target.setAttribute("aria-labelledby", titleId);
        if (detailId && !target.getAttribute("aria-describedby")) {
          target.setAttribute("aria-describedby", detailId);
        }
        labeled = true;
      }
    }
    el.append(item);
  }
  return el;
}

export function keycap(text: string): HTMLElement {
  return h("span", { class: "hub-keycap", text });
}

export function button(
  text: string,
  onclick: () => void,
  kind: "" | "primary" | "danger" | "subtle" = "",
  small = false,
): HTMLButtonElement {
  return h("button", {
    type: "button",
    class: ["hub-btn", kind, small ? "small" : ""].filter(Boolean).join(" "),
    text,
    onclick,
  }) as HTMLButtonElement;
}

export interface InlineConfirmOptions {
  /** Item-specific warning text shown in the banner and announced to screen readers. */
  message: string;
  /** Element that triggered the confirmation; receives focus again on Cancel or Escape. */
  trigger: HTMLElement;
  /** Container where the inline banner is appended before focusing Cancel. */
  host: HTMLElement;
  /** Action invoked when the user clicks the coral confirmation button. */
  onConfirm: () => void | Promise<void>;
  /** Label for the destructive confirmation button (defaults to localized "Confirm deletion"). */
  confirmLabel?: string;
  /** Label for the safe cancel button (defaults to localized "Cancel"). */
  cancelLabel?: string;
  /** Optional extra CSS class(es) appended to the `.hub-warn.hub-confirm-banner` root. */
  className?: string;
  /** Optional callback invoked whenever the banner is closed. */
  onClose?: () => void;
}

export interface InlineConfirmScope {
  /** Opens a new inline confirmation banner, closing any previously open one in this scope. */
  open(opts: InlineConfirmOptions): HTMLElement;
  /** Closes the currently open banner, optionally restoring focus to its trigger button. */
  close(restoreFocus?: boolean): void;
  /** Currently open banner element, or null if none is open. */
  readonly active: HTMLElement | null;
}

/**
 * Shared inline confirmation controller for destructive Hub actions.
 * Keeps at most one confirmation banner open per scope, places initial focus on
 * Cancel, dismisses on Escape with focus restoration, and announces the prompt
 * with role="alert".
 */
export function createInlineConfirmScope(): InlineConfirmScope {
  let activeBanner: HTMLElement | null = null;
  let activeTrigger: HTMLElement | null = null;
  let activeOnClose: (() => void) | null = null;

  const close = (restoreFocus = false) => {
    if (!activeBanner) return;
    const banner = activeBanner;
    const trigger = activeTrigger;
    const onClose = activeOnClose;
    activeBanner = null;
    activeTrigger = null;
    activeOnClose = null;
    banner.remove();
    onClose?.();
    if (restoreFocus) trigger?.focus?.();
  };

  const open = (opts: InlineConfirmOptions): HTMLElement => {
    close(false);

    const confirmBtn = button(
      opts.confirmLabel ?? t("Confirm deletion"),
      () => {
        close(false);
        void opts.onConfirm();
      },
      "danger",
      true,
    );
    const cancelBtn = button(
      opts.cancelLabel ?? t("Cancel"),
      () => close(true),
      "",
      true,
    );
    const bannerClass = ["hub-warn", "hub-confirm-banner", opts.className ?? ""]
      .filter(Boolean)
      .join(" ");
    const banner = alertBanner(
      { class: bannerClass, silent: true },
      h("span", { class: "hub-confirm-text", text: opts.message }),
      h("div", { class: "hub-confirm-actions" }, confirmBtn, cancelBtn),
    );
    banner.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }
    });

    activeBanner = banner;
    activeTrigger = opts.trigger;
    activeOnClose = opts.onClose ?? null;
    opts.host.append(banner);
    cancelBtn.focus();
    announce(opts.message, { politeness: "assertive" });
    return banner;
  };

  return {
    open,
    close,
    get active() {
      return activeBanner;
    },
  };
}

export type InlineEditorTrigger =
  | HTMLElement
  | null
  | (() => HTMLElement | null);

export interface InlineEditorOpenOptions {
  /** Container element for the inline editor (receives container-level Escape listener). */
  container: HTMLElement;
  /** Trigger element or resolver to restore focus to on close. */
  trigger?: InlineEditorTrigger;
  /** Optional `data-focus-key` to resolve inside `focusRoot` (defaults to `document.body`) on close. */
  triggerFocusKey?: string;
  /** Root element to query `triggerFocusKey` within (defaults to `document.body`). */
  focusRoot?: HTMLElement | null;
  /** Optional explicit initial focus target inside the editor; defaults to first focusable control. */
  initialFocus?: HTMLElement | null | (() => HTMLElement | null);
  /** Whether to move focus into the editor immediately on open (default: true). */
  autoFocus?: boolean;
  /** Called when Escape is pressed inside `container`. Defaults to closing and restoring focus. */
  onEscape?: () => void;
  /** Optional guard deciding whether Escape should be handled. */
  shouldHandleEscape?: () => boolean;
  /** Optional callback invoked when closed. */
  onClose?: () => void;
}

export interface InlineEditorScope {
  /** Opens (or re-attaches) the inline editor focus lifecycle. */
  open(opts: InlineEditorOpenOptions): void;
  /** Re-binds the Escape listener to a re-rendered container without losing the captured trigger. */
  rebind(container: HTMLElement): void;
  /** Closes the inline editor lifecycle, optionally restoring focus to the captured trigger. */
  close(restoreFocus?: boolean): void;
  /** Currently active editor container, or null if closed. */
  readonly active: HTMLElement | null;
}

function resolveInlineTarget(
  ref: HTMLElement | null | undefined | (() => HTMLElement | null),
): HTMLElement | null {
  if (typeof ref === "function") return ref();
  return ref ?? null;
}

/**
 * Shared inline-editor focus lifecycle controller for Hub pages (WCAG 2.2 SC 2.1.1, SC 2.4.3).
 * Captures the opening trigger (element, resolver, or `data-focus-key`), moves focus into the
 * first editor control on open, binds container-level Escape cancellation, and restores focus
 * to the trigger on close.
 */
export function createInlineEditorScope(): InlineEditorScope {
  let activeContainer: HTMLElement | null = null;
  let activeTrigger: InlineEditorTrigger | undefined;
  let activeTriggerFocusKey: string | undefined;
  let activeFocusRoot: HTMLElement | null | undefined;
  let activeOnEscape: (() => void) | undefined;
  let activeShouldHandleEscape: (() => boolean) | undefined;
  let activeOnClose: (() => void) | undefined;

  const onKeyDown = (e: Event) => {
    const ke = e as KeyboardEvent;
    if (ke.key !== "Escape") return;
    if (activeShouldHandleEscape && !activeShouldHandleEscape()) return;
    ke.preventDefault();
    ke.stopPropagation();
    if (activeOnEscape) {
      activeOnEscape();
    } else {
      close(true);
    }
  };

  const resolveTrigger = (
    trigger: InlineEditorTrigger | undefined,
    triggerFocusKey: string | undefined,
    focusRoot: HTMLElement | null | undefined,
  ): HTMLElement | null => {
    if (triggerFocusKey) {
      const root = focusRoot ?? document.body;
      const found = root?.querySelector?.(
        `[data-focus-key="${triggerFocusKey}"]`,
      ) as HTMLElement | null;
      if (found) return found;
    }
    return resolveInlineTarget(trigger);
  };

  const close = (restoreFocus = true) => {
    if (!activeContainer) return;
    const container = activeContainer;
    const trigger = activeTrigger;
    const triggerFocusKey = activeTriggerFocusKey;
    const focusRoot = activeFocusRoot;
    const onClose = activeOnClose;

    activeContainer = null;
    activeTrigger = undefined;
    activeTriggerFocusKey = undefined;
    activeFocusRoot = undefined;
    activeOnEscape = undefined;
    activeShouldHandleEscape = undefined;
    activeOnClose = undefined;

    if (typeof container.removeEventListener === "function") {
      container.removeEventListener("keydown", onKeyDown);
    }
    onClose?.();

    if (restoreFocus) {
      const target = resolveTrigger(trigger, triggerFocusKey, focusRoot);
      if (
        target &&
        target !== document.body &&
        target.isConnected !== false &&
        target.parentNode !== null &&
        typeof target.focus === "function"
      ) {
        target.focus();
      }
    }
  };

  const open = (opts: InlineEditorOpenOptions) => {
    if (
      activeContainer &&
      typeof activeContainer.removeEventListener === "function"
    ) {
      activeContainer.removeEventListener("keydown", onKeyDown);
    }
    activeContainer = opts.container;
    activeTrigger = opts.trigger;
    activeTriggerFocusKey = opts.triggerFocusKey;
    activeFocusRoot = opts.focusRoot;
    activeOnEscape = opts.onEscape;
    activeShouldHandleEscape = opts.shouldHandleEscape;
    activeOnClose = opts.onClose;

    activeContainer.addEventListener("keydown", onKeyDown);

    if (opts.autoFocus !== false) {
      const target =
        resolveInlineTarget(opts.initialFocus) ??
        getFocusable(activeContainer)[0] ??
        null;
      if (target && typeof target.focus === "function") {
        target.focus();
      }
    }
  };

  const rebind = (container: HTMLElement) => {
    if (!activeContainer || container === activeContainer) return;
    if (typeof activeContainer.removeEventListener === "function") {
      activeContainer.removeEventListener("keydown", onKeyDown);
    }
    activeContainer = container;
    activeContainer.addEventListener("keydown", onKeyDown);
  };

  return {
    open,
    rebind,
    close,
    get active() {
      return activeContainer;
    },
  };
}

/** Centered loading card with polite status live region. */
export function loadingState(message = t("Loading…")): HTMLElement {
  return statusBanner(
    {
      class: "hub-state hub-state-loading",
    },
    h("span", { class: "hub-state-spinner", "aria-hidden": "true" }),
    h("p", { class: "hub-state-detail", text: message }),
  );
}

/** Centered recoverable error card with alert live region and optional retry button. */
export function errorState(
  title: string,
  detail: string | null = null,
  onRetry?: () => void,
  retryLabel = t("Try again"),
): HTMLElement {
  const el = alertBanner(
    { class: "hub-state hub-state-error" },
    h("h2", { class: "hub-state-title", text: title }),
    detail ? h("p", { class: "hub-state-detail", text: detail }) : null,
  );
  if (onRetry) {
    el.append(
      h(
        "div",
        { class: "hub-state-actions" },
        button(retryLabel, onRetry, "primary"),
      ),
    );
  }
  return el;
}

/** Centered empty/onboarding card with title, explanation, and action buttons. */
export function emptyState(
  title: string,
  detail: string | null = null,
  actions: HTMLElement[] = [],
): HTMLElement {
  const el = h(
    "div",
    { class: "hub-state hub-state-empty" },
    h("h2", { class: "hub-state-title", text: title }),
  );
  if (detail) el.append(h("p", { class: "hub-state-detail", text: detail }));
  if (actions.length > 0) {
    el.append(h("div", { class: "hub-state-actions" }, ...actions));
  }
  return el;
}

/** The settings window's switch, so both windows look alike. */
export function toggle(
  on: boolean,
  onChange: (v: boolean) => void,
  label?: string | Msg,
): HTMLElement {
  const el = h("button", {
    type: "button",
    role: "switch",
    class: on ? "switch on" : "switch",
    "aria-checked": on,
    ...(label ? { "aria-label": label } : {}),
  });
  el.addEventListener("click", () => {
    const next = !el.classList.contains("on");
    el.classList.toggle("on", next);
    el.setAttribute("aria-checked", String(next));
    onChange(next);
  });
  return el;
}

export interface ConfirmSwitchCardOptions {
  title: string;
  detail: string;
  confirmText: string;
  on: boolean;
  asking: boolean;
  onAsk: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  onTurnOff: () => void;
  /** Optional deduplication key for the assertive confirmation alert banner. */
  dedupeKey?: string;
}

/** Master switch card with a two-step confirmation before turning on. */
export function confirmSwitchCard(opts: ConfirmSwitchCardOptions): HTMLElement {
  if (opts.asking && !opts.on) {
    const confirmBtn = button(
      t("Yes, turn on"),
      opts.onConfirm,
      "primary",
      true,
    );
    confirmBtn.setAttribute("data-focus-key", "master-confirm");
    const cancelBtn = button(t("Cancel"), opts.onCancel, "", true);
    cancelBtn.setAttribute("data-confirm-cancel", "true");
    cancelBtn.setAttribute("data-focus-key", "master-cancel");
    const c = card(
      alertBanner({
        class: "hub-note",
        text: opts.confirmText,
        ...(opts.dedupeKey ? { dedupeKey: opts.dedupeKey } : {}),
      }),
      h("div", { class: "av-actions" }, confirmBtn, cancelBtn),
    );
    c.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        opts.onCancel();
      }
    });
    return c;
  }
  if (opts.dedupeKey) {
    resetBannerDedupe(opts.dedupeKey, "assertive");
  }
  const sw = toggle(opts.on, (next) => {
    if (next) opts.onAsk();
    else opts.onTurnOff();
  });
  sw.setAttribute("data-master-switch", "true");
  sw.setAttribute("data-focus-key", "master-switch");
  return card(row(opts.title, opts.detail, sw));
}

export interface AllowListCardOptions {
  title: string;
  intro: string;
  emptyText: string;
  emptyDetail?: string;
  emptyActionLabel?: string;
  items: readonly string[];
  placeholder: string;
  value: string;
  onInput: (value: string) => void;
  onAdd: () => void;
  onRemove: (item: string) => void;
  footer: string;
}

/** Editable allow-list card with empty state, remove rows, input + Add, and footer note. */
export function allowListCard(opts: AllowListCardOptions): HTMLElement {
  const c = card(
    h("div", { class: "av-title", text: opts.title }),
    h("div", { class: "hub-note", text: opts.intro }),
  );
  const input = h("input", {
    type: "text",
    class: "hub-input",
    placeholder: opts.placeholder,
    "aria-label": opts.placeholder,
    value: opts.value,
  }) as HTMLInputElement;
  input.addEventListener("input", () => {
    opts.onInput(input.value);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") opts.onAdd();
  });
  if (opts.items.length === 0) {
    if (opts.emptyDetail || opts.emptyActionLabel) {
      const actions = opts.emptyActionLabel
        ? [
            button(
              opts.emptyActionLabel,
              () => {
                input.focus?.();
              },
              "",
              true,
            ),
          ]
        : [];
      const emptyCard = emptyState(
        opts.emptyText,
        opts.emptyDetail ?? null,
        actions,
      );
      emptyCard.classList.add("hub-state-compact");
      c.append(emptyCard);
    } else {
      c.append(h("div", { class: "hub-note", text: opts.emptyText }));
    }
  }
  for (const item of opts.items) {
    c.append(
      divider(),
      row(
        item,
        null,
        button(t("Remove"), () => opts.onRemove(item), "danger", true),
      ),
    );
  }
  c.append(
    divider(),
    h(
      "div",
      { class: "av-actions" },
      input,
      button(t("Add"), opts.onAdd, "primary", true),
    ),
  );
  c.append(divider(), h("div", { class: "hub-note", text: opts.footer }));
  return c;
}

export function segmented<T extends string>(
  options: [T, string][],
  value: T,
  onChange: (v: T) => void,
  label?: string | Msg,
): HTMLElement {
  const el = h("div", {
    class: "hub-segmented",
    role: "group",
    ...(label ? { "aria-label": label } : {}),
  });
  for (const [id, text] of options) {
    const active = id === value;
    const b = h("button", {
      type: "button",
      class: active ? "on" : "",
      "data-value": id,
      "aria-pressed": active,
      text,
    });
    b.addEventListener("click", () => {
      for (const other of el.querySelectorAll("button")) {
        const isTarget = other === b;
        other.classList.toggle("on", isTarget);
        other.setAttribute("aria-pressed", String(isTarget));
      }
      onChange(id);
    });
    el.append(b);
  }
  return el;
}

export type SelectLabel =
  | string
  | Msg
  | { label: string | Msg }
  | { labelledByRow: true };

let nextControlId = 0;

function uniqueControlId(prefix: string): string {
  return `${prefix}-${++nextControlId}`;
}

function isNativeLabelable(el: Element): boolean {
  return (
    el.tagName === "INPUT" ||
    el.tagName === "SELECT" ||
    el.tagName === "TEXTAREA"
  );
}

export function select<T extends string>(
  options: [T, string][],
  value: T,
  onChange: (v: T) => void,
  label: SelectLabel,
): HTMLSelectElement {
  const ariaLabel =
    typeof label === "string" || label instanceof Msg
      ? label
      : "label" in label
        ? label.label
        : undefined;
  const el = h("select", {
    class: "hub-select",
    ...(ariaLabel !== undefined ? { "aria-label": ariaLabel } : {}),
  }) as HTMLSelectElement;
  for (const [id, text] of options) el.append(h("option", { value: id, text }));
  el.value = value;
  el.addEventListener("change", () => onChange(el.value as T));
  return el;
}

export interface FieldRowOptions {
  labelClass?: string;
  labelStyle?: string;
  visuallyHiddenLabel?: boolean;
  rowClass?: string;
  rowStyle?: string;
  describedBy?: HTMLElement | null;
  extra?: (HTMLElement | null | false)[];
}

export function fieldRow(
  labelText: string | Msg,
  control: HTMLElement,
  opts: FieldRowOptions = {},
): HTMLElement {
  const labelId = uniqueControlId("hub-label");
  const labelClasses = [
    opts.labelClass ?? "hub-field-label",
    opts.visuallyHiddenLabel ? "sr-only" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const labelAttrs: Attrs = {
    id: labelId,
    class: labelClasses,
    text: labelText,
  };
  if (opts.labelStyle) labelAttrs.style = opts.labelStyle;
  const labelEl = h("label", labelAttrs);

  const wireDescribedBy = (target: HTMLElement) => {
    const desc = opts.describedBy;
    if (!desc) return;
    if (!desc.id) desc.id = uniqueControlId("hub-desc");
    if (!target.getAttribute("aria-describedby")) {
      target.setAttribute("aria-describedby", desc.id);
    }
  };

  if (isNativeLabelable(control)) {
    if (!control.id) control.id = uniqueControlId("hub-field");
    labelEl.setAttribute("for", control.id);
    wireDescribedBy(control);
  } else {
    if (
      !control.getAttribute("aria-label") &&
      !control.getAttribute("aria-labelledby")
    ) {
      control.setAttribute("aria-labelledby", labelId);
    }
    wireDescribedBy(control);
  }

  const rowAttrs: Attrs = { class: opts.rowClass ?? "hub-row" };
  if (opts.rowStyle) rowAttrs.style = opts.rowStyle;
  const el = h("div", rowAttrs, labelEl, control);
  if (opts.extra) for (const item of opts.extra) if (item) el.append(item);
  return el;
}

export interface TextInputOptions {
  type?: string;
  placeholder?: string | Msg;
  value?: string;
  autocomplete?: string;
  spellcheck?: boolean;
  inputClass?: string;
  inputStyle?: string;
  fieldClass?: string;
  fieldStyle?: string;
  labelClass?: string;
  labelStyle?: string;
  visuallyHiddenLabel?: boolean;
  onEnter?: () => void;
  onInput?: (value: string) => void;
}

export interface TextInputField {
  el: HTMLElement;
  label: HTMLLabelElement;
  input: HTMLInputElement;
}

export function textInput(
  labelText: string | Msg,
  opts: TextInputOptions = {},
): TextInputField {
  const id = uniqueControlId("hub-input");
  const inputAttrs: Attrs = {
    id,
    class: opts.inputClass ? `hub-input ${opts.inputClass}` : "hub-input",
    type: opts.type ?? "text",
  };
  if (opts.placeholder !== undefined) inputAttrs.placeholder = opts.placeholder;
  if (opts.value !== undefined) inputAttrs.value = opts.value;
  if (opts.autocomplete !== undefined)
    inputAttrs.autocomplete = opts.autocomplete;
  if (opts.spellcheck !== undefined)
    inputAttrs.spellcheck = String(opts.spellcheck);
  if (opts.inputStyle) inputAttrs.style = opts.inputStyle;

  const input = h("input", inputAttrs) as HTMLInputElement;
  if (opts.value !== undefined) input.value = opts.value;
  if (opts.onEnter) {
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") opts.onEnter?.();
    });
  }
  if (opts.onInput) {
    input.addEventListener("input", () => opts.onInput?.(input.value));
  }

  const labelClasses = [
    opts.labelClass ?? "hub-field-label",
    opts.visuallyHiddenLabel ? "sr-only" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const labelAttrs: Attrs = {
    for: id,
    class: labelClasses,
    text: labelText,
  };
  if (opts.labelStyle) labelAttrs.style = opts.labelStyle;
  const labelEl = h("label", labelAttrs) as HTMLLabelElement;

  const fieldAttrs: Attrs = { class: opts.fieldClass ?? "hub-field" };
  if (opts.fieldStyle) fieldAttrs.style = opts.fieldStyle;
  const el = h("div", fieldAttrs, labelEl, input);
  return { el, label: labelEl, input };
}

export interface TextAreaOptions {
  placeholder?: string | Msg;
  value?: string;
  rows?: number;
  textareaClass?: string;
  textareaStyle?: string;
  fieldClass?: string;
  fieldStyle?: string;
  labelClass?: string;
  labelStyle?: string;
  visuallyHiddenLabel?: boolean;
  onInput?: (value: string) => void;
}

export interface TextAreaField {
  el: HTMLElement;
  label: HTMLLabelElement;
  textarea: HTMLTextAreaElement;
}

export function textArea(
  labelText: string | Msg,
  opts: TextAreaOptions = {},
): TextAreaField {
  const id = uniqueControlId("hub-textarea");
  const areaAttrs: Attrs = {
    id,
    class: opts.textareaClass
      ? `hub-textarea ${opts.textareaClass}`
      : "hub-textarea",
  };
  if (opts.placeholder !== undefined) areaAttrs.placeholder = opts.placeholder;
  if (opts.rows !== undefined) areaAttrs.rows = String(opts.rows);
  if (opts.textareaStyle) areaAttrs.style = opts.textareaStyle;

  const textarea = h("textarea", areaAttrs) as HTMLTextAreaElement;
  if (opts.value !== undefined) textarea.value = opts.value;
  if (opts.onInput) {
    textarea.addEventListener("input", () => opts.onInput?.(textarea.value));
  }

  const labelClasses = [
    opts.labelClass ?? "hub-field-label",
    opts.visuallyHiddenLabel ? "sr-only" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const labelAttrs: Attrs = {
    for: id,
    class: labelClasses,
    text: labelText,
  };
  if (opts.labelStyle) labelAttrs.style = opts.labelStyle;
  const labelEl = h("label", labelAttrs) as HTMLLabelElement;

  const fieldAttrs: Attrs = { class: opts.fieldClass ?? "hub-field" };
  if (opts.fieldStyle) fieldAttrs.style = opts.fieldStyle;
  const el = h("div", fieldAttrs, labelEl, textarea);
  return { el, label: labelEl, textarea };
}

/** One key of a shortcut, as it is printed on the keyboard. */
export function codeLabel(
  code: string,
  _platform: "windows" = "windows",
): string {
  if (code.startsWith("Control")) return "Ctrl";
  if (code.startsWith("Alt")) return "Alt";
  if (code.startsWith("Shift")) return "Shift";
  if (code.startsWith("Meta")) return "Win";
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  const named: Record<string, string> = {
    Space: t("Space"),
    Backquote: "`",
    Insert: "Inser",
    Pause: "Pause",
    ScrollLock: "Scroll Lock",
    CapsLock: "Caps Lock",
    ContextMenu: "Menu",
  };
  return named[code] ?? code;
}

/** "Right Ctrl", "Ctrl + Win", "Alt + Shift + F"… */
export function keyLabel(
  key: FlowKeyId,
  platform: "windows" = "windows",
): string {
  if (key.startsWith("custom:")) {
    const codes = key.slice(7).split("+").filter(Boolean);
    if (codes.length === 0) return t("Right {0}", { 0: "Ctrl" });
    // One modifier alone keeps its side, as the other choices do.
    if (codes.length === 1 && /(Left|Right)$/.test(codes[0])) {
      const side = codes[0].endsWith("Left")
        ? t("Left {0}", { 0: codeLabel(codes[0], platform) })
        : t("Right {0}", { 0: codeLabel(codes[0], platform) });
      return side;
    }
    return codes.map((c) => codeLabel(c, platform)).join(" + ");
  }
  switch (key) {
    case "right_alt":
      return t("Right {0}", { 0: "Alt" });
    case "right_shift":
      return t("Right {0}", { 0: "Shift" });
    case "left_ctrl":
      return t("Left {0}", { 0: "Ctrl" });
    case "left_alt":
      return t("Left {0}", { 0: "Alt" });
    case "left_shift":
      return t("Left {0}", { 0: "Shift" });
    case "left_ctrl_super":
      return "Ctrl + Win";
    case "wayland":
      // Held by the desktop (GlobalShortcuts portal): the keys Coucou suggests.
      return "Ctrl+Alt+V";
    default:
      return t("Right {0}", { 0: "Ctrl" });
  }
}

/** The key written as keycaps: "Right Ctrl" twice for hands-free. */
export function keyKeycap(
  key: FlowKeyId,
  platform: "windows" = "windows",
  twice = false,
): HTMLElement {
  const label = keyLabel(key, platform);
  // A shortcut of several keys twice in a row reads better as "×2".
  return keycap(
    twice
      ? label.includes(" + ")
        ? `${label} ×2`
        : `${label} ${label}`
      : label,
  );
}

/** A number written the way the language writes it. */
export function number(n: number, digits = 0): string {
  try {
    return new Intl.NumberFormat(document.documentElement.lang || undefined, {
      maximumFractionDigits: digits,
    }).format(n);
  } catch {
    return String(Math.round(n));
  }
}

/** 36 800 → "36.8 k": short numbers for the stat cards. */
export function shortCount(n: number): string {
  if (n < 10_000) return number(n);
  const k = n / 1000;
  return `${number(k >= 100 ? Math.round(k) : Math.round(k * 10) / 10, 1)} k`;
}
