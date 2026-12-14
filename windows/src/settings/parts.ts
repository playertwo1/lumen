// Small pieces every settings section draws with.

import { alertBanner, statusBanner } from "../core/live-region";
import { clear, h, scrollableRegion, type Attrs } from "../views/dom";
import { type Msg, t } from "../i18n/i18n";

let nextFieldId = 0;

function uniqueId(prefix: string): string {
  return `${prefix}-${++nextFieldId}`;
}

export function setSwitch(el: HTMLElement, on: boolean) {
  el.classList.toggle("on", on);
  el.setAttribute("aria-checked", String(on));
}

function isNativeLabelable(el: HTMLElement): boolean {
  return (
    el.tagName === "INPUT" ||
    el.tagName === "SELECT" ||
    el.tagName === "TEXTAREA"
  );
}

export interface LabeledRowOptions {
  labelClass?: string;
  labelStyle?: string;
  visuallyHiddenLabel?: boolean;
  rowClass?: string;
  rowStyle?: string;
  controlRowClass?: string;
  describedBy?: HTMLElement | null;
  extra?: (HTMLElement | null | false)[];
}

export function labeledRow(
  labelText: string | Msg,
  control: HTMLElement,
  opts: LabeledRowOptions = {},
): HTMLElement {
  const labelId = uniqueId("settings-label");
  const labelClasses = [
    opts.labelClass ?? "",
    opts.visuallyHiddenLabel ? "sr-only" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const labelAttrs: Attrs = {
    id: labelId,
    text: labelText,
  };
  if (labelClasses) labelAttrs.class = labelClasses;
  if (opts.labelStyle) labelAttrs.style = opts.labelStyle;
  const labelEl = h("label", labelAttrs);

  const wireDescribedBy = (target: HTMLElement) => {
    const desc = opts.describedBy;
    if (!desc) return;
    if (!desc.id) desc.id = uniqueId("settings-desc");
    if (!target.getAttribute("aria-describedby"))
      target.setAttribute("aria-describedby", desc.id);
  };

  if (isNativeLabelable(control)) {
    if (!control.id) control.id = uniqueId("settings-field");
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

  const rowAttrs: Attrs = { class: opts.rowClass ?? "row" };
  if (opts.rowStyle) rowAttrs.style = opts.rowStyle;
  const extras = (opts.extra ?? []).filter((item): item is HTMLElement =>
    Boolean(item),
  );
  if (opts.controlRowClass) {
    const controlRow = h(
      "div",
      { class: opts.controlRowClass },
      control,
      ...extras,
    );
    return h("div", rowAttrs, labelEl, controlRow);
  }
  const row = h("div", rowAttrs, labelEl, control);
  for (const item of extras) row.append(item);
  return row;
}

export interface SelectFieldOptions<T extends string>
  extends LabeledRowOptions {
  selectClass?: string;
  selectStyle?: string;
  onChange?: (value: T) => void;
}

export interface SelectField {
  row: HTMLElement;
  label: HTMLLabelElement;
  select: HTMLSelectElement;
}

export function selectField<T extends string>(
  labelText: string | Msg,
  options: [T, string][],
  value: T,
  opts: SelectFieldOptions<T> = {},
): SelectField {
  const selectAttrs: Attrs = {};
  if (opts.selectClass) selectAttrs.class = opts.selectClass;
  if (opts.selectStyle) selectAttrs.style = opts.selectStyle;
  const selectEl = h("select", selectAttrs) as HTMLSelectElement;
  for (const [id, text] of options) {
    selectEl.append(h("option", { value: id, text }));
  }
  selectEl.value = value;
  if (opts.onChange) {
    selectEl.addEventListener("change", () =>
      opts.onChange?.(selectEl.value as T),
    );
  }
  const row = labeledRow(labelText, selectEl, opts);
  const label = row.children[0] as HTMLLabelElement;
  return { row, label, select: selectEl };
}

export interface TextFieldOptions extends LabeledRowOptions {
  type?: string;
  placeholder?: string | Msg;
  value?: string;
  autocomplete?: string;
  spellcheck?: boolean;
  min?: string | number;
  max?: string | number;
  inputClass?: string;
  inputStyle?: string;
  onEnter?: () => void;
  onInput?: (value: string) => void;
}

export interface TextField {
  row: HTMLElement;
  label: HTMLLabelElement;
  input: HTMLInputElement;
}

export function textField(
  labelText: string | Msg,
  opts: TextFieldOptions = {},
): TextField {
  const inputAttrs: Attrs = {
    type: opts.type ?? "text",
  };
  if (opts.placeholder !== undefined) inputAttrs.placeholder = opts.placeholder;
  if (opts.value !== undefined) inputAttrs.value = opts.value;
  if (opts.autocomplete !== undefined)
    inputAttrs.autocomplete = opts.autocomplete;
  if (opts.spellcheck !== undefined)
    inputAttrs.spellcheck = String(opts.spellcheck);
  if (opts.min !== undefined) inputAttrs.min = String(opts.min);
  if (opts.max !== undefined) inputAttrs.max = String(opts.max);
  if (opts.inputClass) inputAttrs.class = opts.inputClass;
  if (opts.inputStyle) inputAttrs.style = opts.inputStyle;

  const inputEl = h("input", inputAttrs) as HTMLInputElement;
  if (opts.onEnter) {
    inputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") opts.onEnter?.();
    });
  }
  if (opts.onInput) {
    inputEl.addEventListener("input", () => opts.onInput?.(inputEl.value));
  }
  const row = labeledRow(labelText, inputEl, opts);
  const label = row.children[0] as HTMLLabelElement;
  return { row, label, input: inputEl };
}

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
  apply: (fingerprint: string) => Promise<string | null> | Promise<void>;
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

export type StatusDotState = "ok" | "missing" | "error";

const STATUS_DOT_COLOR: Record<StatusDotState, string> = {
  ok: "#22c55e",
  missing: "#f4505e",
  error: "var(--hub-red, #f4505e)",
};

function defaultStatusDotLabel(state: StatusDotState): string {
  if (state === "ok") return t("Stored");
  if (state === "error") return t("Save failed");
  return t("Not stored");
}

export function setStatusDot(
  el: HTMLElement,
  state: boolean | StatusDotState,
  label?: string,
): void {
  const resolved: StatusDotState =
    typeof state === "boolean" ? (state ? "ok" : "missing") : state;
  el.style.background = STATUS_DOT_COLOR[resolved];
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", label ?? defaultStatusDotLabel(resolved));
  el.dataset.status = resolved;
}

export function statusDot(
  ok: boolean | StatusDotState,
  label?: string,
): HTMLElement {
  const el = h("i", { class: "dot" });
  setStatusDot(el, ok, label);
  return el;
}

export function renderDiff(text: string): HTMLElement {
  const box = scrollableRegion(h("div", { class: "diff" }), "Prévia do diff");
  for (const line of text.split("\n")) {
    const cls = line.startsWith("+")
      ? "add"
      : line.startsWith("-")
        ? "del"
        : "ctx";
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
    formatApplyError = (err: unknown) =>
      t("Could not write: {error}", { error: errorText(err) }),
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
      alertBanner({ class: "notice err", text: errorText(err) }),
      h(
        "div",
        { class: "row" },
        h("button", { text: errorButtonLabel, onclick: onCancel }),
      ),
    );
    return;
  }
  if (!plan) return;

  clear(container);
  if (hint) container.append(h("div", { class: "hint", text: hint }));
  container.append(
    renderDiff(plan.diff),
    h(
      "div",
      { class: "row" },
      h("span", { class: "path", text: backupText(plan.backup) }),
    ),
  );

  const confirm = h("button", { class: confirmClass, text: confirmLabel });
  confirm.addEventListener("click", async () => {
    confirm.disabled = true;
    try {
      const backups = await apply(plan.fingerprint);
      if (doneText) {
        clear(container);
        container.append(
          statusBanner({ class: "notice ok", text: doneText(backups ?? "") }),
        );
        globalThis.setTimeout(() => void onApplied(), refreshDelayMs);
      } else {
        await onApplied();
      }
    } catch (err) {
      confirm.disabled = false;
      container.append(
        alertBanner({ class: "notice err", text: formatApplyError(err) }),
      );
    }
  });
  container.append(
    h(
      "div",
      { class: "row" },
      confirm,
      h("button", { text: t("Cancel"), onclick: onCancel }),
    ),
  );
}
