// Minimal DOM helpers — no framework, as specified.

import { Msg, onLanguageChange } from "../i18n/i18n";

export type Attrs = Record<
  string,
  string | number | boolean | EventListener | Msg | undefined
>;
export type Child = Node | string | Msg | null | undefined | false;

// ── Text that follows the language ────────────────────────────────────────────
//
// A `tl(…)` string given to h() — as `text`, an attribute (title, placeholder,
// aria-label…) or a child — is remembered with the node it went to. When the
// language changes, every such node still showing what it was given is
// redrawn in place: nothing is rebuilt, so no view loses its state. A node
// whose text some code has replaced since is left alone (and forgotten).

interface Binding {
  node: WeakRef<Node>;
  /** "text" (an element's text or a text node's data) or an attribute name. */
  attr: string;
  msg: Msg;
  /** What was last written, to notice when other code has written over it. */
  shown: string;
}

const bindings = new Set<Binding>();
let sincePrune = 0;

function read(node: Node, attr: string): string | null {
  if (attr === "text")
    return node.nodeType === 3 ? (node as Text).data : node.textContent;
  return (node as Element).getAttribute(attr);
}

function write(node: Node, attr: string, value: string) {
  if (attr === "text") {
    if (node.nodeType === 3) (node as Text).data = value;
    else node.textContent = value;
  } else {
    (node as Element).setAttribute(attr, value);
  }
}

function bind(node: Node, attr: string, msg: Msg, shown: string) {
  bindings.add({ node: new WeakRef(node), attr, msg, shown });
  // Views rebuild rows all the time: drop what has been collected now and then.
  if (++sincePrune >= 500) {
    sincePrune = 0;
    for (const b of bindings) if (!b.node.deref()) bindings.delete(b);
  }
}

/** Redraws every live `tl(…)` text in the current language. */
export function relabel() {
  for (const b of bindings) {
    const node = b.node.deref();
    if (!node || read(node, b.attr) !== b.shown) {
      bindings.delete(b);
      continue;
    }
    const next = String(b.msg);
    if (next !== b.shown) {
      write(node, b.attr, next);
      b.shown = next;
    }
  }
}

/** How many texts follow the language (tests). */
export function liveTextCount(): number {
  return bindings.size;
}

onLanguageChange(() => relabel());

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (typeof v === "boolean" && k.startsWith("aria-")) {
      el.setAttribute(k, v ? "true" : "false");
      continue;
    }
    if (v === false) continue;
    if (v instanceof Msg) {
      const text = String(v);
      write(el, k, text);
      bind(el, k, v, text);
      continue;
    }
    if (k === "class") el.className = String(v);
    else if (k === "text") el.textContent = String(v);
    else if (k.startsWith("on") && typeof v === "function") {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (k === "style") el.setAttribute("style", String(v));
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children) {
    if (c == null || c === false) continue;
    if (c instanceof Msg) {
      const node = document.createTextNode(String(c));
      bind(node, "text", c, String(c));
      el.append(node);
      continue;
    }
    el.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return el;
}

export function svg(
  path: string,
  size = 14,
  opts: { fill?: string; stroke?: number; evenOdd?: boolean } = {},
): SVGSVGElement {
  const el = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  el.setAttribute("viewBox", "0 0 24 24");
  el.setAttribute("width", String(size));
  el.setAttribute("height", String(size));
  el.setAttribute("aria-hidden", "true");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p.setAttribute("d", path);
  if (opts.stroke) {
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", "currentColor");
    p.setAttribute("stroke-width", String(opts.stroke));
    p.setAttribute("stroke-linecap", "round");
    p.setAttribute("stroke-linejoin", "round");
  } else {
    p.setAttribute("fill", opts.fill ?? "currentColor");
    // Lets a filled glyph carry a cut-out (checkmark.seal.fill, xmark.octagon.fill).
    if (opts.evenOdd) p.setAttribute("fill-rule", "evenodd");
  }
  el.append(p);
  return el;
}

export function clear(el: Element) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/** Creates an informative <canvas> with role="img" (or caller-supplied role) and a localized aria-label. */
export function informativeCanvas(
  label: string | Msg,
  attrs: Attrs = {},
): HTMLCanvasElement {
  return h("canvas", { role: "img", ...attrs, "aria-label": label });
}

/** Applies role="img" and a localized aria-label to an existing informative <canvas>. */
export function labelCanvas(
  canvas: HTMLCanvasElement,
  label: string | Msg,
): HTMLCanvasElement {
  canvas.setAttribute("role", "img");
  if (label instanceof Msg) {
    const text = String(label);
    write(canvas, "aria-label", text);
    bind(canvas, "aria-label", label, text);
  } else {
    canvas.setAttribute("aria-label", label);
  }
  return canvas;
}

/** Creates a purely decorative <canvas> hidden from assistive technology. */
export function decorativeCanvas(attrs: Attrs = {}): HTMLCanvasElement {
  return h("canvas", { ...attrs, "aria-hidden": "true" });
}

export interface CompanionButtonOptions {
  /** Localized accessible name for the native companion button (G108, ARIA14). */
  label: string | Msg;
  /** Optional tooltip text (defaults to `label`). */
  title?: string | Msg;
  /** Optional button id. */
  id?: string;
  /** Optional extra CSS classes appended to `companion-btn hit-target`. */
  className?: string;
  /** Existing `<canvas>` to adopt (e.g. desktop companion HTML); creates a new one if omitted. */
  canvas?: HTMLCanvasElement;
  /** Optional id for a newly created `<canvas>`. */
  canvasId?: string;
  /** Optional click handler. */
  onClick?: EventListener;
  /** Optional keydown handler. */
  onKeyDown?: EventListener;
}

export interface CompanionButtonHandle {
  button: HTMLButtonElement;
  canvas: HTMLCanvasElement;
}

/**
 * Shared interactive companion control primitive (WCAG 2.2 SC 2.1.1, SC 4.1.2,
 * SC 2.4.7, SC 2.5.8): wraps an animated `<canvas aria-hidden="true">` inside
 * a native `<button type="button">` with a localized accessible name.
 */
export function companionButton(
  opts: CompanionButtonOptions,
): CompanionButtonHandle {
  const canvas =
    opts.canvas ?? decorativeCanvas(opts.canvasId ? { id: opts.canvasId } : {});
  canvas.removeAttribute("role");
  canvas.removeAttribute("aria-label");
  canvas.setAttribute("aria-hidden", "true");

  const classes = opts.className
    ? `companion-btn hit-target ${opts.className}`
    : "companion-btn hit-target";

  const button = h("button", {
    type: "button",
    id: opts.id,
    class: classes,
    "aria-label": opts.label,
    title: opts.title ?? opts.label,
    onclick: opts.onClick,
    onkeydown: opts.onKeyDown,
  });

  if (canvas.parentNode && canvas.parentNode !== button) {
    canvas.parentNode.insertBefore(button, canvas);
  }
  button.append(canvas);

  return { button, canvas };
}

/**
 * Creates an icon-only `<button type="button">` with a required localized `aria-label`
 * (WCAG 2.2 SC 4.1.2, ARIA14). Passing a `Msg` from `tl(...)` preserves live language updates.
 */
export function iconButton(
  label: string | Msg,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLButtonElement {
  return h(
    "button",
    {
      ...attrs,
      type: "button",
      "aria-label": label,
    },
    ...children,
  );
}

/** Card dot used in every "who" row. */
export function dot(color: string, size = 7): HTMLElement {
  return h("i", {
    class: "dot",
    style: `width:${size}px;height:${size}px;background:${color}`,
  });
}

/**
 * Marks a read-only scrollable container as keyboard-focusable with an accessible
 * region name (WCAG 2.1.1 Keyboard, ARIA14, axe scrollable-region-focusable).
 */
export function scrollableRegion<T extends HTMLElement>(
  el: T,
  label: string | Msg,
): T {
  el.setAttribute("tabindex", "0");
  if (el.getAttribute("role") == null) el.setAttribute("role", "region");
  if (label instanceof Msg) {
    const text = String(label);
    write(el, "aria-label", text);
    bind(el, "aria-label", label, text);
  } else {
    el.setAttribute("aria-label", label);
  }
  return el;
}

let descSeq = 0;

/**
 * Attaches supplemental accessible context to a control using a visually hidden
 * `.sr-only` description node and `aria-describedby` without setting an overriding
 * `aria-label` (WCAG 2.2 SC 2.5.3 Label in Name, ARIA1).
 * Passing a `Msg` from `tl(...)` preserves live language updates via `relabel()`.
 */
export function describeControl(
  control: Element,
  description: string | Msg,
  container?: Element | null,
  idPrefix = "a11y-desc",
): HTMLSpanElement {
  const id = `${idPrefix}-${++descSeq}`;
  const desc = h("span", { id, class: "sr-only", text: description });
  const existing = control.getAttribute("aria-describedby")?.trim();
  const ids = existing ? existing.split(/\s+/) : [];
  if (!ids.includes(id)) ids.push(id);
  control.setAttribute("aria-describedby", ids.join(" "));
  if (container) container.append(desc);
  return desc;
}

export interface BadgedControlOptions {
  attrs?: Attrs;
  label: string | Msg | HTMLElement;
  badge?: string | number | HTMLElement | null;
  badgeClass?: string;
  description?: string | Msg | null;
  descriptionContainer?: Element | null;
  idPrefix?: string;
}

export interface BadgedControlResult {
  el: HTMLButtonElement;
  badge: HTMLElement | null;
  description: HTMLSpanElement | null;
}

/**
 * Creates a `<button type="button">` whose accessible name comes from its visible
 * label rather than an overriding `aria-label` (WCAG 2.2 SC 2.5.3, G211).
 * When `description` is provided, it is linked via `aria-describedby` and the
 * numeric badge is marked `aria-hidden="true"` so counts do not concatenate onto
 * the visible label. Without `description`, an explicit space separates label and badge.
 */
export function badgedControl(opts: BadgedControlOptions): BadgedControlResult {
  const el = h("button", { type: "button", ...opts.attrs });
  const labelEl =
    typeof opts.label === "string" || opts.label instanceof Msg
      ? h("span", { text: opts.label })
      : opts.label;

  let badgeEl: HTMLElement | null = null;
  if (opts.badge != null && opts.badge !== "") {
    badgeEl =
      typeof opts.badge === "string" || typeof opts.badge === "number"
        ? h("span", {
            class: opts.badgeClass ?? "badge",
            text: String(opts.badge),
          })
        : opts.badge;
  }

  let descEl: HTMLSpanElement | null = null;
  if (opts.description != null && String(opts.description) !== "") {
    descEl = describeControl(
      el,
      opts.description,
      opts.descriptionContainer,
      opts.idPrefix,
    );
    if (badgeEl) badgeEl.setAttribute("aria-hidden", "true");
  }

  el.append(labelEl);
  if (badgeEl) {
    if (!descEl) el.append(document.createTextNode(" "));
    el.append(badgeEl);
  }

  return { el, badge: badgeEl, description: descEl };
}

export interface AccessibleSliderOptions {
  accent: string;
  label: string | Msg;
  min?: number;
  max?: number;
  /** Fraction step for Arrow keys (default 0.05 = 5%). */
  step?: number;
  /** Fraction step for PageUp / PageDown keys (default 0.1 = 10%). */
  largeStep?: number;
  /** Optional custom formatter for aria-valuetext. */
  formatValue?: (fraction: number, value: number) => string;
  onChange: (fraction: number) => void;
  onCommit: (fraction: number) => void;
}

/**
 * Shared accessible slider bar (Spotify progress, Spotify volume, Music progress):
 * pointer hover/click/drag plus full keyboard control (Arrow, PageUp/Down, Home, End)
 * and ARIA slider semantics (WCAG 2.1.1, 4.1.2, G90, ARIA14).
 */
export class AccessibleSlider {
  readonly el: HTMLElement;
  private fill: HTMLElement;
  private knob: HTMLElement;
  private hovering = false;
  private dragging = false;
  private focused = false;
  private fraction = 0;
  private _enabled = true;
  private min: number;
  private max: number;
  private step: number;
  private largeStep: number;
  private accent: string;
  private formatValue?: (fraction: number, value: number) => string;
  private onChange: (fraction: number) => void;
  private onCommit: (fraction: number) => void;

  constructor(opts: AccessibleSliderOptions) {
    this.accent = opts.accent;
    this.min = opts.min ?? 0;
    this.max = opts.max ?? 100;
    this.step = opts.step ?? 0.05;
    this.largeStep = opts.largeStep ?? 0.1;
    this.formatValue = opts.formatValue;
    this.onChange = opts.onChange;
    this.onCommit = opts.onCommit;

    this.fill = h("i", { class: "np-fill" });
    this.knob = h("i", { class: "np-knob" });
    this.fill.style.background = "#C5C8CD";
    this.el = h(
      "div",
      {
        class: "np-bar",
        role: "slider",
        tabindex: "0",
        "aria-label": opts.label,
        "aria-valuemin": String(this.min),
        "aria-valuemax": String(this.max),
        "aria-valuenow": String(this.min),
      },
      h("i", { class: "np-track" }),
      this.fill,
      this.knob,
    );

    this.el.addEventListener("mouseenter", () => {
      this.hovering = true;
      this.paint();
    });
    this.el.addEventListener("mouseleave", () => {
      this.hovering = false;
      this.paint();
    });
    this.el.addEventListener("focus", () => {
      this.focused = true;
      this.paint();
    });
    this.el.addEventListener("blur", () => {
      this.focused = false;
      this.paint();
    });
    this.el.addEventListener("pointerdown", (e) => {
      if (!this._enabled || e.button !== 0) return;
      e.stopPropagation();
      this.dragging = true;
      try {
        this.el.setPointerCapture(e.pointerId);
      } catch {
        /* capture is a nicety */
      }
      const next = this.at(e.clientX);
      this.set(next);
      this.onChange(next);
    });
    this.el.addEventListener("pointermove", (e) => {
      if (!this.dragging) return;
      const next = this.at(e.clientX);
      this.set(next);
      this.onChange(next);
    });
    const end = (e: PointerEvent) => {
      if (!this.dragging) return;
      this.dragging = false;
      const next = this.at(e.clientX);
      this.set(next);
      this.onCommit(next);
    };
    this.el.addEventListener("pointerup", end);
    this.el.addEventListener("pointercancel", end);

    this.el.addEventListener("keydown", (e) => {
      if (!this._enabled) return;
      let next: number | null = null;
      switch (e.key) {
        case "ArrowRight":
        case "ArrowUp":
          next = this.fraction + this.step;
          break;
        case "ArrowLeft":
        case "ArrowDown":
          next = this.fraction - this.step;
          break;
        case "PageUp":
          next = this.fraction + this.largeStep;
          break;
        case "PageDown":
          next = this.fraction - this.largeStep;
          break;
        case "Home":
          next = 0;
          break;
        case "End":
          next = 1;
          break;
        default:
          return;
      }
      e.preventDefault();
      e.stopPropagation();
      const clamped = Math.min(1, Math.max(0, next));
      this.set(clamped);
      this.onChange(clamped);
      this.onCommit(clamped);
    });
  }

  get enabled(): boolean {
    return this._enabled;
  }

  set enabled(on: boolean) {
    if (this._enabled === on) return;
    this._enabled = on;
    this.el.setAttribute("tabindex", on ? "0" : "-1");
    if (on) this.el.removeAttribute("aria-disabled");
    else this.el.setAttribute("aria-disabled", "true");
    this.paint();
  }

  get active(): boolean {
    return this._enabled && (this.hovering || this.dragging || this.focused);
  }

  setRange(min: number, max: number) {
    this.min = min;
    this.max = max;
    this.el.setAttribute("aria-valuemin", String(min));
    this.el.setAttribute("aria-valuemax", String(max));
    this.syncAria();
  }

  setSteps(step: number, largeStep: number) {
    this.step = step;
    this.largeStep = largeStep;
  }

  private at(clientX: number): number {
    const r = this.el.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - r.left) / Math.max(1, r.width)));
  }

  set(fraction: number) {
    this.fraction = Math.min(1, Math.max(0, fraction));
    this.syncAria();
    this.paint();
  }

  private syncAria() {
    const value = Math.round(this.min + this.fraction * (this.max - this.min));
    this.el.setAttribute("aria-valuenow", String(value));
    if (this.formatValue) {
      this.el.setAttribute(
        "aria-valuetext",
        this.formatValue(this.fraction, value),
      );
    }
  }

  private paint() {
    const active = this.active;
    this.el.classList.toggle("active", active);
    const pct = `${this.fraction * 100}%`;
    this.fill.style.width = pct;
    this.fill.style.background = active ? this.accent : "#C5C8CD";
    this.knob.style.left = `clamp(0px, calc(${pct} - 4.5px), calc(100% - 9px))`;
  }
}

// ── Keyboard list rows (Ctrl+↓ Ctrl+↑ Ctrl+O) ─────────────────────────────────

const rowOpens = new WeakMap<Element, () => void>();

/** Associates a list row element with its Ctrl+O activation callback. */
export function registerRowOpen(el: Element, onOpen: () => void) {
  rowOpens.set(el, onOpen);
}

/** The rows of the GitHub list shown in `root`, top to bottom; none without one. */
export function listRows(root: HTMLElement): HTMLElement[] {
  const list = root.querySelector(".gh-list");
  return list ? (Array.from(list.children) as HTMLElement[]) : [];
}

/**
 * Highlights row `selection` and no other (GitHubPRRowView's `selected`).
 * `reveal`: the highlight just moved, so its row scrolls into the three the
 * list shows.
 */
export function highlightRow(
  rows: readonly HTMLElement[],
  selection: number | null,
  reveal: boolean,
) {
  rows.forEach((el, i) => {
    el.classList.toggle("selected", i === selection);
  });
  if (reveal && selection != null)
    rows[selection]?.scrollIntoView({ block: "nearest" });
}

/** Ctrl+O: does what a click on the row does. */
export function openRow(el: HTMLElement | undefined) {
  if (el) rowOpens.get(el)?.();
}
