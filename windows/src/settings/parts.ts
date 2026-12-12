// Small pieces every settings section draws with.

import { h } from "../views/dom";

let nextFieldId = 0;

function uniqueId(prefix: string): string {
  return `${prefix}-${++nextFieldId}`;
}

/** Shows a switch made by toggle() as on or off, without calling its onChange. */
export function setSwitch(el: HTMLElement, on: boolean) {
  el.classList.toggle("on", on);
  el.setAttribute("aria-checked", String(on));
}

function isNativeLabelable(el: HTMLElement): boolean {
  return el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA";
}

export interface LabeledRowOptions {
  /** Optional inline style on the <label> element. */
  labelStyle?: string;
  /** Optional element (e.g. a hint) whose id should be wired via aria-describedby. */
  describedBy?: HTMLElement | null;
  /** Additional controls or text nodes appended after the primary control. */
  extra?: (HTMLElement | null | false)[];
}

/**
 * Builds a `.row` with a `<label>` programmatically associated with `control`:
 * - native `<input>` / `<select>` / `<textarea>` get `<label for="...">`
 * - ARIA controls (`role="switch"`, `role="group"`, etc.) get `aria-labelledby`
 *   pointing to the `<label>`'s id (unless they already carry an explicit name).
 */
export function labeledRow(
  labelText: string,
  control: HTMLElement,
  opts: LabeledRowOptions = {},
): HTMLElement {
  const labelId = uniqueId("settings-label");
  const labelAttrs: Record<string, string | undefined> = { id: labelId, text: labelText };
  if (opts.labelStyle) labelAttrs.style = opts.labelStyle;
  const labelEl = h("label", labelAttrs);

  const wireDescribedBy = (target: HTMLElement) => {
    const desc = opts.describedBy;
    if (!desc) return;
    if (!desc.id) desc.id = uniqueId("settings-desc");
    if (!target.getAttribute("aria-describedby")) {
      target.setAttribute("aria-describedby", desc.id);
    }
  };

  if (isNativeLabelable(control)) {
    if (!control.id) control.id = uniqueId("settings-field");
    labelEl.setAttribute("for", control.id);
    wireDescribedBy(control);
  } else {
    if (!control.getAttribute("aria-label") && !control.getAttribute("aria-labelledby")) {
      control.setAttribute("aria-labelledby", labelId);
    }
    wireDescribedBy(control);
  }

  const row = h("div", { class: "row" }, labelEl, control);
  if (opts.extra) {
    for (const item of opts.extra) {
      if (item) row.append(item);
    }
  }
  return row;
}

export function statusDot(ok: boolean): HTMLElement {
  return h("i", { class: "dot", style: `background:${ok ? "#22c55e" : "#f4505e"}` });
}

export function renderDiff(text: string): HTMLElement {
  const box = h("div", { class: "diff" });
  for (const line of text.split("\n")) {
    const cls = line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "ctx";
    box.append(h("div", { class: cls, text: line }));
  }
  return box;
}
