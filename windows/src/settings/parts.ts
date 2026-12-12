// Small pieces every settings section draws with.

import { clear, h } from "../views/dom";
import { t } from "../i18n/i18n";

export interface DiffPlan {
  diff: string;
  backup: string;
  fingerprint: string;
}

export function errorText(err: unknown): string {
  return String(err).replace(/^Error:\s*/, "");
}

export interface ReviewDiffOptions {
  container: HTMLElement;
  preview: () => Promise<DiffPlan | null>;
  apply: (fingerprint: string) => Promise<string | null | void>;
  onCancel: () => void;
  onApplied: () => void | Promise<void>;
  backupText: (backup: string) => string;
  confirmLabel: string;
  confirmClass: "primary" | "danger";
  hint?: string;
  errorButtonLabel?: string;
  doneText?: (backups: string) => string;
  formatApplyError?: (err: unknown) => string;
  clearBeforePreview?: boolean;
  refreshDelayMs?: number;
}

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

/**
 * Fetches a diff preview, displays the diff and backup path, and applies the
 * change only after an explicit click using the previewed fingerprint.
 */
export async function reviewDiffChange(opts: ReviewDiffOptions): Promise<void> {
  const {
    container,
    preview,
    apply,
    onCancel,
    onApplied,
    backupText,
    confirmLabel,
    confirmClass,
    hint,
    errorButtonLabel = t("Back"),
    doneText,
    formatApplyError = (err: unknown) => t("Could not write: {error}", { error: errorText(err) }),
    clearBeforePreview = false,
    refreshDelayMs = 2600,
  } = opts;

  if (clearBeforePreview) clear(container);

  let plan: DiffPlan | null;
  try {
    plan = await preview();
  } catch (err) {
    // An unreadable or invalid config stops here rather than being treated as
    // empty and written over.
    clear(container);
    container.append(
      h("div", { class: "notice err", text: errorText(err) }),
      h("div", { class: "row" }, h("button", { text: errorButtonLabel, onclick: onCancel })),
    );
    return;
  }
  if (!plan) return;

  clear(container);
  if (hint) container.append(h("div", { class: "hint", text: hint }));
  container.append(
    renderDiff(plan.diff),
    h("div", { class: "row" }, h("span", { class: "path", text: backupText(plan.backup) })),
  );

  const confirm = h("button", { class: confirmClass, text: confirmLabel });
  confirm.addEventListener("click", async () => {
    confirm.disabled = true;
    try {
      const backups = await apply(plan.fingerprint);
      if (doneText) {
        clear(container);
        container.append(h("div", { class: "notice ok", text: doneText(backups ?? "") }));
        globalThis.setTimeout(() => void onApplied(), refreshDelayMs);
      } else {
        await onApplied();
      }
    } catch (err) {
      confirm.disabled = false;
      container.append(h("div", { class: "notice err", text: formatApplyError(err) }));
    }
  });
  container.append(h("div", { class: "row" }, confirm, h("button", { text: t("Cancel"), onclick: onCancel })));
}
