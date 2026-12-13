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

export function statusDot(ok: boolean): HTMLElement {
  return h("i", {
    class: "dot",
    style: `background:${ok ? "#22c55e" : "#f4505e"}`,
  });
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

/** Shared copy for settings sections that preview a diff before writing. */
export const DIFF_REVIEW_TEXT = {
  get install() {
    return t("Install…");
  },
  get reinstall() {
    return t("Reinstall…");
  },
  get relayMissing() {
    return t("The relay isn't installed yet. Restart Coucou.");
  },
  previewInstall: (name: string) =>
    t("This is exactly what changes for {name}. Nothing else is touched.", {
      name,
    }),
  get previewRemove() {
    return t("This removes Coucou's entries only. Everything else stays.");
  },
  backup: (to: string) =>
    to
      ? t("Backup → {path}", { path: to })
      : t("No existing file — nothing to back up."),
  get confirmInstall() {
    return t("Back up and write");
  },
  get confirmRemove() {
    return t("Back up and remove");
  },
  done: (backups: string, note?: string) => {
    const saved = backups
      ? t("Done. Previous version saved as {paths}.", {
          paths: backups.split("\n").join(", "),
        })
      : t("Done.");
    return note ? `${saved} ${note}` : saved;
  },
};

export interface DiffItemSectionOptions<T> {
  title: string;
  intro: string;
  emptyText: string;
  items: T[] | null | undefined;
  renderItem: (item: T) => HTMLElement;
}

export function diffItemSection<T>(
  opts: DiffItemSectionOptions<T>,
): HTMLElement {
  const blocks = h("div", {
    style: "display:flex;flex-direction:column;gap:14px",
  });
  if (!opts.items || opts.items.length === 0) {
    blocks.append(h("div", { class: "hint", text: opts.emptyText }));
  }
  for (const item of opts.items ?? []) blocks.append(opts.renderItem(item));
  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: opts.title })),
    h("div", { class: "hint", text: opts.intro }),
    blocks,
  );
}

export interface DiffManagedBlockOptions<T> {
  initial: T;
  name: (item: T) => string;
  path: (item: T) => string;
  statusOk: (item: T) => boolean;
  statusHint: (item: T) => string;
  primaryLabel: (item: T) => string;
  primaryDisabled?: (item: T) => boolean;
  primaryDisabledTitle?: (item: T) => string;
  canRemove: (item: T) => boolean;
  removeLabel: (item: T) => string;
  preview: (item: T, install: boolean) => Promise<DiffPlan | null>;
  apply: (
    item: T,
    install: boolean,
    fingerprint: string,
  ) => Promise<string | null> | Promise<void>;
  refresh: (item: T) => Promise<T | null | undefined>;
  doneNote?: (item: T, install: boolean) => string;
  extraBody?: (item: T) => (HTMLElement | null | false)[];
  refreshOnMount?: boolean;
}

export function diffManagedBlock<T>(
  opts: DiffManagedBlockOptions<T>,
): HTMLElement {
  let item = opts.initial;
  const head = h("div", { class: "row" });
  const body = h("div", {
    style: "display:flex;flex-direction:column;gap:10px",
  });
  const block = h(
    "div",
    { style: "display:flex;flex-direction:column;gap:8px" },
    head,
    body,
  );

  async function refresh() {
    const fresh = await opts.refresh(item);
    if (fresh) item = fresh;
    draw();
  }

  function draw() {
    clear(head);
    clear(body);
    const install = h("button", {
      class: "primary",
      text: opts.primaryLabel(item),
      onclick: () => void review(true),
    });
    if (opts.primaryDisabled?.(item)) {
      install.disabled = true;
      install.title =
        opts.primaryDisabledTitle?.(item) ?? DIFF_REVIEW_TEXT.relayMissing;
    }
    head.append(
      h(
        "div",
        { style: "display:flex;align-items:center;gap:8px;min-width:132px" },
        statusDot(opts.statusOk(item)),
        h("span", { style: "font-size:12.5px", text: opts.name(item) }),
      ),
      h("span", { class: "hint", text: opts.statusHint(item) }),
      h("span", { class: "spacer" }),
      install,
    );
    if (opts.canRemove(item)) {
      head.append(
        h("button", {
          class: "danger",
          text: opts.removeLabel(item),
          onclick: () => void review(false),
        }),
      );
    }
    body.append(h("span", { class: "path", text: opts.path(item) }));
    if (opts.extraBody) {
      for (const el of opts.extraBody(item)) {
        if (el) body.append(el);
      }
    }
  }

  function review(install: boolean) {
    return reviewDiffChange({
      container: body,
      preview: () => opts.preview(item, install),
      apply: (fingerprint) => opts.apply(item, install, fingerprint),
      onCancel: draw,
      onApplied: () => void refresh(),
      hint: install
        ? DIFF_REVIEW_TEXT.previewInstall(opts.name(item))
        : DIFF_REVIEW_TEXT.previewRemove,
      backupText: DIFF_REVIEW_TEXT.backup,
      confirmLabel: install
        ? DIFF_REVIEW_TEXT.confirmInstall
        : DIFF_REVIEW_TEXT.confirmRemove,
      confirmClass: install ? "primary" : "danger",
      doneText: (backups) =>
        DIFF_REVIEW_TEXT.done(backups, opts.doneNote?.(item, install)),
    });
  }

  draw();
  if (opts.refreshOnMount) void refresh();
  return block;
}
