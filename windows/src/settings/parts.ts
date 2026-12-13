// Small pieces every settings section draws with.

import { clear, h, scrollableRegion } from "../views/dom";
import { t } from "../i18n/i18n";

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
  labelStyle?: string;
  describedBy?: HTMLElement | null;
  extra?: (HTMLElement | null | false)[];
}

export function labeledRow(
  labelText: string,
  control: HTMLElement,
  opts: LabeledRowOptions = {},
): HTMLElement {
  const labelId = uniqueId("settings-label");
  const labelAttrs: Record<string, string | undefined> = {
    id: labelId,
    text: labelText,
  };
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

  const row = h("div", { class: "row" }, labelEl, control);
  if (opts.extra) for (const item of opts.extra) if (item) row.append(item);
  return row;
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
      h("div", { class: "notice err", text: errorText(err) }),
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
          h("div", { class: "notice ok", text: doneText(backups ?? "") }),
        );
        globalThis.setTimeout(() => void onApplied(), refreshDelayMs);
      } else {
        await onApplied();
      }
    } catch (err) {
      confirm.disabled = false;
      container.append(
        h("div", { class: "notice err", text: formatApplyError(err) }),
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
