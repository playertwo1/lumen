// Minimal DOM helpers — no framework, as specified.

import { Msg, onLanguageChange } from "../i18n/runtime";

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

let fieldSeq = 0;

export type LabeledFieldTag = "input" | "textarea" | "select";

export interface LabeledFieldOptions<T extends LabeledFieldTag = "input"> {
  /** Native form control tag to create (defaults to `"input"`). */
  tag?: T;
  /** Required accessible label text; pass `tl(...)` for live `relabel()` updates. */
  label: string | Msg;
  /** Visually hide `<label>` with `.sr-only` for compact single-field bars. */
  visuallyHiddenLabel?: boolean;
  /** Optional extra CSS class(es) for `<label>`. */
  labelClass?: string;
  /** Optional CSS class(es) for the wrapper `<div>` (defaults to `"labeled-field"`). */
  fieldClass?: string;
  /** Optional prefix for the generated unique control id (defaults to `"field"`). */
  idPrefix?: string;
  /** Attributes forwarded to the `<input>`, `<textarea>`, or `<select>` element. */
  attrs?: Attrs;
  /** Optional child nodes forwarded to the control (e.g. `<option>` elements for `<select>`). */
  children?: Child[];
}

export interface LabeledFieldResult<T extends LabeledFieldTag = "input"> {
  /** Wrapper `<div>` containing `label` and `control` (for stacked forms). */
  el: HTMLDivElement;
  /** Native `<label for="...">` paired with `control`. */
  label: HTMLLabelElement;
  /** Native `<input>`, `<textarea>`, or `<select>` with a unique `id`. */
  control: T extends "textarea"
    ? HTMLTextAreaElement
    : T extends "select"
      ? HTMLSelectElement
      : HTMLInputElement;
}

/**
 * Shared labeled form-control primitive (WCAG 2.2 SC 4.1.2, SC 3.3.2, SC 1.3.1,
 * H44, G131): creates a native `<input>`, `<textarea>`, or `<select>` with a
 * unique `id` paired to a `<label for>` element. Passing `Msg` values from
 * `tl(...)` for `label` or `attrs.placeholder` preserves live language updates
 * via `relabel()`.
 */
export function labeledField<T extends LabeledFieldTag = "input">(
  opts: LabeledFieldOptions<T>,
): LabeledFieldResult<T> {
  const tag = (opts.tag ?? "input") as T;
  const existingId =
    typeof opts.attrs?.id === "string" && opts.attrs.id.length > 0
      ? opts.attrs.id
      : null;
  const id = existingId ?? `${opts.idPrefix ?? "field"}-${++fieldSeq}`;

  const labelClasses = [
    opts.labelClass ?? "",
    opts.visuallyHiddenLabel ? "sr-only" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const labelAttrs: Attrs = {
    for: id,
    text: opts.label,
  };
  if (labelClasses) labelAttrs.class = labelClasses;
  const label = h("label", labelAttrs) as HTMLLabelElement;

  const control = h(
    tag,
    {
      ...opts.attrs,
      id,
    },
    ...(opts.children ?? []),
  ) as LabeledFieldResult<T>["control"];

  const el = h(
    "div",
    { class: opts.fieldClass ?? "labeled-field" },
    label,
    control,
  ) as HTMLDivElement;

  return { el, label, control };
}

function setText(el: Element, value: string | Msg) {
  if (value instanceof Msg) {
    const text = String(value);
    write(el, "text", text);
    bind(el, "text", value, text);
  } else {
    el.textContent = value;
  }
}

/**
 * Synchronizes a toggle button's `aria-pressed` attribute and optional active CSS class
 * (WCAG 2.2 SC 4.1.2, G108).
 */
export function setPressed(
  el: Element,
  pressed: boolean,
  activeClass: string | null = "on",
): void {
  el.setAttribute("aria-pressed", pressed ? "true" : "false");
  if (activeClass) el.classList.toggle(activeClass, pressed);
}

export interface ToggleButtonOptions {
  pressed: boolean;
  /** CSS class toggled alongside `aria-pressed` (defaults to `"on"`). Pass `null` to skip class toggling. */
  activeClass?: string | null;
  /** Additional attributes for the `<button type="button">`. */
  attrs?: Attrs;
  /** Visible button text or localized `Msg` (live via `relabel()`). */
  text?: string | Msg;
  /** Localized `aria-label` for icon-only toggle buttons (ARIA14). */
  label?: string | Msg;
  /** Child nodes (e.g. icons or spans). */
  children?: Child[];
  /** Optional click handler. */
  onClick?: EventListener;
}

/**
 * Creates a `<button type="button">` toggle control with synchronized `aria-pressed`
 * and active CSS class (WCAG 2.2 SC 4.1.2, G108, ARIA14).
 */
export function toggleButton(opts: ToggleButtonOptions): HTMLButtonElement {
  const attrs: Attrs = {
    ...opts.attrs,
    type: "button",
  };
  if (opts.label !== undefined) attrs["aria-label"] = opts.label;
  if (opts.text !== undefined) attrs.text = opts.text;
  if (opts.onClick) attrs.onclick = opts.onClick;
  const el = h("button", attrs, ...(opts.children ?? []));
  setPressed(
    el,
    opts.pressed,
    opts.activeClass === undefined ? "on" : opts.activeClass,
  );
  return el;
}

let controlsSeq = 0;

function ensureElementId(el: Element, prefix: string): string {
  const existing = el.getAttribute("id") || (el as HTMLElement).id;
  if (existing) return existing;
  const id = `${prefix}-${++controlsSeq}`;
  el.setAttribute("id", id);
  return id;
}

export interface SetExpandedOptions {
  /**
   * Controlled element. When an `Element` is passed, assigns a unique `id` if missing
   * and sets `aria-controls`. Pass `null` to remove `aria-controls` when unmounted.
   */
  controls?: Element | null;
  /** Prefix used when generating an `id` for `controls`. Defaults to `"a11y-region"`. */
  controlsIdPrefix?: string;
  /** Optional CSS class toggled on the trigger (e.g. `"open"` or `"on"`). */
  activeClass?: string | null;
  /** Optional visibility sync on `controls`: `"hidden"` toggles `el.hidden`, `"display"` toggles `style.display`. */
  syncTarget?: "hidden" | "display" | null;
}

/**
 * Synchronizes a disclosure trigger's `aria-expanded`, optional `aria-controls`,
 * optional active CSS class, and optional controlled target visibility (WCAG 2.2 SC 4.1.2).
 */
export function setExpanded(
  trigger: Element,
  expanded: boolean,
  opts: SetExpandedOptions = {},
): void {
  trigger.setAttribute("aria-expanded", expanded ? "true" : "false");
  if (opts.activeClass) trigger.classList.toggle(opts.activeClass, expanded);
  if (opts.controls === null) {
    trigger.removeAttribute("aria-controls");
  } else if (opts.controls) {
    const id = ensureElementId(
      opts.controls,
      opts.controlsIdPrefix ?? "a11y-region",
    );
    trigger.setAttribute("aria-controls", id);
    if (opts.syncTarget === "hidden") {
      (opts.controls as HTMLElement).hidden = !expanded;
    } else if (opts.syncTarget === "display") {
      (opts.controls as HTMLElement).style.display = expanded ? "" : "none";
    }
  }
}

export interface DisclosureButtonOptions extends SetExpandedOptions {
  expanded: boolean;
  /** Additional attributes for the `<button type="button">`. */
  attrs?: Attrs;
  /** Visible button text or localized `Msg` (live via `relabel()`). */
  text?: string | Msg;
  /** Localized `aria-label` for icon-only disclosure buttons. */
  label?: string | Msg;
  /** Child nodes. */
  children?: Child[];
  /** Optional click handler. */
  onClick?: EventListener;
}

/**
 * Creates a `<button type="button">` disclosure trigger with synchronized `aria-expanded`
 * and `aria-controls` (WCAG 2.2 SC 4.1.2).
 */
export function disclosureButton(
  opts: DisclosureButtonOptions,
): HTMLButtonElement {
  const attrs: Attrs = {
    ...opts.attrs,
    type: "button",
  };
  if (opts.label !== undefined) attrs["aria-label"] = opts.label;
  if (opts.text !== undefined) attrs.text = opts.text;
  if (opts.onClick) attrs.onclick = opts.onClick;
  const el = h("button", attrs, ...(opts.children ?? []));
  setExpanded(el, opts.expanded, opts);
  return el;
}

export type ArmedButtonState = "idle" | "armed" | "busy";

export interface ArmedActionButtonOptions {
  /** Visible text while idle (live `Msg` supported via `relabel()`). */
  idleText: string | Msg;
  /** Visible text while armed; if omitted, the first click executes immediately. */
  armedText?: string | Msg;
  /** Optional visible text while busy. */
  busyText?: string | Msg;
  /** Supplemental context attached via `describeControl` so visible text stays the accessible name (SC 2.5.3). */
  description?: string | Msg | null;
  /** Optional container where the `.sr-only` description span is appended. */
  descriptionContainer?: Element | null;
  /** Optional id prefix for `describeControl`. Defaults to `"armed-desc"`. */
  idPrefix?: string;
  /** Additional attributes for `<button type="button">`. */
  attrs?: Attrs;
  /** Optional external busy guard (e.g. shared bulk operation flag). */
  isBusy?: () => boolean;
  /** Executed on confirmation click. */
  onConfirm: (el: HTMLButtonElement) => void | Promise<void>;
  /** Called if `onConfirm` rejects. */
  onError?: (err: unknown, el: HTMLButtonElement) => void;
  /** Called after `onConfirm` resolves. */
  onSuccess?: (el: HTMLButtonElement) => void;
  /**
   * When `true` (default), sets busy state while `onConfirm` is pending and resets to idle on error.
   * Set `false` when the caller manages busy/progress text manually.
   */
  manageBusy?: boolean;
}

export interface ArmedActionButtonHandle {
  el: HTMLButtonElement;
  description: HTMLSpanElement | null;
  readonly state: ArmedButtonState;
  arm(): void;
  disarm(): void;
  setBusy(busy: boolean, text?: string | Msg): void;
  setIdleText(text: string | Msg): void;
}

/**
 * Creates a two-click confirmation `<button type="button">` managing idle, armed (`.is-armed`),
 * busy (`disabled` + `aria-busy="true"`), and blur/Escape disarming, while keeping visible text
 * as the accessible name and attaching supplemental context via `describeControl` (SC 4.1.2, SC 2.5.3).
 */
export function armedActionButton(
  opts: ArmedActionButtonOptions,
): ArmedActionButtonHandle {
  let currentIdleText: string | Msg = opts.idleText;
  let state: ArmedButtonState = "idle";
  const manageBusy = opts.manageBusy ?? true;

  const el = h("button", {
    ...opts.attrs,
    type: "button",
    text: currentIdleText,
  });

  let description: HTMLSpanElement | null = null;
  if (opts.description != null && String(opts.description) !== "") {
    description = describeControl(
      el,
      opts.description,
      opts.descriptionContainer,
      opts.idPrefix ?? "armed-desc",
    );
  }

  const isCurrentlyBusy = () => state === "busy" || Boolean(opts.isBusy?.());

  const arm = () => {
    if (isCurrentlyBusy() || opts.armedText == null) return;
    state = "armed";
    el.classList.add("is-armed");
    setText(el, opts.armedText);
  };

  const disarm = () => {
    if (isCurrentlyBusy() || state !== "armed") return;
    state = "idle";
    el.classList.remove("is-armed");
    setText(el, currentIdleText);
  };

  const setBusy = (busy: boolean, text?: string | Msg) => {
    if (busy) {
      state = "busy";
      el.classList.remove("is-armed");
      el.disabled = true;
      el.setAttribute("disabled", "");
      el.setAttribute("aria-busy", "true");
      if (text !== undefined) setText(el, text);
      else if (opts.busyText !== undefined) setText(el, opts.busyText);
    } else {
      state = "idle";
      el.disabled = false;
      el.removeAttribute("disabled");
      el.removeAttribute("aria-busy");
      setText(el, text ?? currentIdleText);
    }
  };

  const setIdleText = (text: string | Msg) => {
    currentIdleText = text;
    if (state === "idle") setText(el, currentIdleText);
  };

  el.addEventListener("blur", () => disarm());
  el.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Escape" && state === "armed") {
      e.stopPropagation();
      disarm();
    }
  });
  el.addEventListener("click", () => {
    if (isCurrentlyBusy()) return;
    if (opts.armedText != null && state !== "armed") {
      arm();
      return;
    }
    if (!manageBusy) {
      state = "idle";
      el.classList.remove("is-armed");
      void opts.onConfirm(el);
      return;
    }
    setBusy(true);
    let result: void | Promise<void>;
    try {
      result = opts.onConfirm(el);
    } catch (err) {
      setBusy(false);
      opts.onError?.(err, el);
      return;
    }
    void Promise.resolve(result)
      .then(() => {
        opts.onSuccess?.(el);
      })
      .catch((err) => {
        setBusy(false);
        opts.onError?.(err, el);
      });
  });

  return {
    el,
    description,
    get state() {
      return state;
    },
    arm,
    disarm,
    setBusy,
    setIdleText,
  };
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
