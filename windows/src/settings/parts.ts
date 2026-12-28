// Small pieces every settings section draws with.

import { onEvent } from "../core/bridge";
import { alertBanner, statusBanner } from "../core/live-region";
import { userErrorBanner, userErrorText } from "../core/user-error";
import {
  anchor,
  createInlineConfirmScope,
  errorState,
  type InlineConfirmScope,
} from "../hub/ui";
import {
  getFocusable,
  type PreserveFocusOptions,
  redrawPreservingFocus,
} from "../views/a11y";
import { clear, h, scrollableRegion, type Attrs } from "../views/dom";
import { type Msg, t } from "../i18n/i18n";
import { settingsState } from "./context";

let nextFieldId = 0;

function uniqueId(prefix: string): string {
  return `${prefix}-${++nextFieldId}`;
}

export interface GuardAsyncButtonOptions {
  busyLabel?: string;
  keepDisabled?: () => boolean;
}

/**
 * Wraps an async click handler on a Settings button with re-entry locking,
 * disabled + aria-busy="true" toggling, and try/finally cleanup.
 */
export function guardAsyncButton(
  btn: HTMLButtonElement,
  run: () => Promise<void>,
  opts: GuardAsyncButtonOptions = {},
): () => Promise<void> {
  let busy = false;
  return async () => {
    if (busy || btn.disabled) return;
    busy = true;
    const prevText = btn.textContent;
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    if (opts.busyLabel) btn.textContent = opts.busyLabel;
    try {
      await run();
    } finally {
      busy = false;
      btn.removeAttribute("aria-busy");
      if (opts.busyLabel && btn.textContent === opts.busyLabel) {
        btn.textContent = prevText;
      }
      btn.disabled = opts.keepDisabled?.() ?? false;
    }
  };
}

export interface DestructiveActionOptions {
  scope?: InlineConfirmScope;
  host: HTMLElement;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  ariaDisabled?: boolean;
  keepDisabled?: () => boolean;
  onConfirm: () => Promise<void>;
}

/**
 * Wires a destructive Settings button to an inline confirmation banner built
 * on createInlineConfirmScope (focus on Cancel, Escape restores focus to trigger),
 * running the guarded async mutation only after explicit confirmation.
 */
export function wireDestructiveAction(
  btn: HTMLButtonElement,
  opts: DestructiveActionOptions,
): void {
  const scope = opts.scope ?? createInlineConfirmScope();
  let busy = false;
  btn.addEventListener("click", () => {
    if (busy || btn.disabled || btn.getAttribute("aria-disabled") === "true") {
      return;
    }
    scope.open({
      trigger: btn,
      host: opts.host,
      message: opts.message,
      confirmLabel: opts.confirmLabel,
      cancelLabel: opts.cancelLabel ?? t("Cancel"),
      onConfirm: async () => {
        if (busy) return;
        busy = true;
        if (opts.ariaDisabled) {
          btn.setAttribute("aria-disabled", "true");
          if (btn.isConnected) btn.focus();
        } else {
          btn.disabled = true;
        }
        btn.setAttribute("aria-busy", "true");
        try {
          await opts.onConfirm();
        } finally {
          busy = false;
          const keep = opts.keepDisabled?.() ?? false;
          if (opts.ariaDisabled) {
            if (!keep) btn.removeAttribute("aria-disabled");
          } else {
            btn.disabled = keep;
          }
          btn.removeAttribute("aria-busy");
        }
      },
    });
  });
}

export function setSwitch(el: HTMLElement, on: boolean) {
  el.classList.toggle("on", on);
  el.setAttribute("aria-checked", String(on));
}

export type SettingsEventUnlisten = () => void | Promise<void>;

export type SettingsEventSubscribe = <T>(
  event: string,
  handler: (payload: T) => void,
) => Promise<SettingsEventUnlisten>;

export interface SettingsEventScopeOptions {
  cleanups?: (() => void)[];
  isDisconnected?: () => boolean;
  onDispose?: () => void;
  subscribe?: SettingsEventSubscribe;
}

export interface SettingsEventScope {
  listen<T = unknown>(event: string, handler: (payload: T) => void): void;
  dispose(): void;
  isDisposed(): boolean;
  isAlive(): boolean;
}

/**
 * Race-safe Tauri event listener scope for settings sections.
 * Registers `dispose` in `opts.cleanups` when provided, tolerates sync/async
 * unlisten errors, and immediately unlistens if disposed before `subscribe`
 * resolves.
 */
export function createSettingsEventScope(
  opts: SettingsEventScopeOptions = {},
): SettingsEventScope {
  let disposed = false;
  const unlisteners: SettingsEventUnlisten[] = [];
  const subscribe: SettingsEventSubscribe = opts.subscribe ?? onEvent;

  const safeUnlisten = (off: SettingsEventUnlisten | null | undefined) => {
    if (!off) return;
    try {
      void Promise.resolve(off()).catch(() => {});
    } catch {
      // Ignore unlisten failures if the event plugin was already torn down.
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    try {
      opts.onDispose?.();
    } finally {
      const pending = unlisteners.splice(0, unlisteners.length);
      for (const off of pending) safeUnlisten(off);
    }
  };

  const isAlive = (): boolean => {
    if (disposed) return false;
    if (opts.isDisconnected?.()) {
      dispose();
      return false;
    }
    return true;
  };

  const listen = <T = unknown>(
    event: string,
    handler: (payload: T) => void,
  ) => {
    if (disposed) return;
    void subscribe<T>(event, (payload) => {
      if (!isAlive()) return;
      handler(payload);
    })
      .then((off) => {
        if (disposed) {
          safeUnlisten(off);
        } else {
          unlisteners.push(off);
        }
      })
      .catch(() => {});
  };

  opts.cleanups?.push(dispose);

  return {
    listen,
    dispose,
    isDisposed: () => disposed,
    isAlive,
  };
}

export interface BindSettingsSectionOptions<T> {
  section: HTMLElement;
  stateBox: HTMLElement;
  enableRow: HTMLElement;
  body: HTMLElement;
  event: string;
  load: () => Promise<T | null>;
  onView: (view: T) => void;
  errorTitle: string;
  errorDetail: string;
  retryLabel?: string;
  onDispose?: () => void;
  subscribe?: (
    event: string,
    handler: (payload: T) => void,
  ) => Promise<() => void>;
}

/**
 * Manages a settings section's initial load, guarded retry/reload, errorState
 * fallback before the first valid view, and deterministic pageCleanups teardown.
 */
export function bindSettingsSection<T>(
  opts: BindSettingsSectionOptions<T>,
): () => Promise<void> {
  let hasView = false;
  let loading = false;
  let disposed = false;
  let unlisten: (() => void) | null = null;

  const safeUnlisten = (off: (() => void) | null) => {
    if (!off) return;
    try {
      void Promise.resolve(off()).catch(() => {});
    } catch {
      // Ignore unlisten failures if the event plugin was already torn down.
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    const off = unlisten;
    unlisten = null;
    safeUnlisten(off);
    opts.onDispose?.();
  };

  settingsState.pageCleanups.push(dispose);

  const isDisconnected = () => opts.section.isConnected === false;

  const showLoadError = () => {
    if (disposed || isDisconnected() || hasView) return;
    opts.enableRow.style.display = "none";
    opts.body.style.display = "none";
    clear(opts.stateBox);
    opts.stateBox.append(
      errorState(
        opts.errorTitle,
        opts.errorDetail,
        () => void reload(),
        opts.retryLabel ?? "Tentar de novo",
      ),
    );
  };

  const apply = (v: T | null) => {
    if (disposed || isDisconnected()) return;
    if (!v) {
      showLoadError();
      return;
    }
    clear(opts.stateBox);
    opts.enableRow.style.display = "";
    hasView = true;
    opts.onView(v);
  };

  const reload = async () => {
    if (loading || disposed || isDisconnected()) return;
    loading = true;
    try {
      const v = await opts.load();
      if (disposed || isDisconnected()) return;
      apply(v);
    } catch {
      if (disposed || isDisconnected()) return;
      showLoadError();
    } finally {
      loading = false;
    }
  };

  void reload();
  const subscribe = opts.subscribe ?? onEvent;
  void subscribe(opts.event, (v) => {
    if (disposed) return;
    if (isDisconnected() || (!opts.section.isConnected && hasView)) {
      dispose();
      return;
    }
    apply(v);
  }).then((off) => {
    if (disposed) {
      safeUnlisten(off);
    } else {
      unlisten = off;
    }
  });

  return reload;
}

export interface WireConnectionTestOptions<T> {
  beforeTest?: () => Promise<boolean>;
  test: () => Promise<T>;
  onTestingChange: (testing: boolean) => void;
  onResult: (result: T) => void;
  onReset?: () => void;
  errorHost: HTMLElement;
  errorFallback: string;
  errorContext: string;
}

/**
 * Wires a connection-test button on top of `guardAsyncButton`, supporting an
 * optional pre-test hook (aborting without clearing `errorHost` if it returns
 * false), testing-state updates, and `userErrorBanner` error output.
 */
export function wireConnectionTest<T>(
  btn: HTMLButtonElement,
  opts: WireConnectionTestOptions<T>,
): void {
  btn.addEventListener(
    "click",
    guardAsyncButton(btn, async () => {
      if (opts.beforeTest && !(await opts.beforeTest())) return;
      clear(opts.errorHost);
      opts.onReset?.();
      opts.onTestingChange(true);
      try {
        const result = await opts.test();
        opts.onResult(result);
      } catch (err) {
        opts.onReset?.();
        clear(opts.errorHost);
        opts.errorHost.append(
          userErrorBanner(err, {
            fallback: opts.errorFallback,
            context: opts.errorContext,
          }),
        );
      } finally {
        opts.onTestingChange(false);
      }
    }),
  );
}

/**
 * Semantic non-control row caption (<span class="row-label">) styled identically
 * to `#settings-root .row > label` without misusing `<label>` for static text.
 */
export function rowLabel(text: string | Msg, extraClass = ""): HTMLElement {
  return h("span", {
    class: extraClass ? `row-label ${extraClass}` : "row-label",
    text,
  });
}

/**
 * Visual spacer (<span class="row-label-spacer" aria-hidden="true">) for indented
 * rows that align beneath a labeled row without emitting an empty `<label>`.
 */
export function rowLabelSpacer(extraClass = ""): HTMLElement {
  return h("span", {
    class: extraClass ? `row-label-spacer ${extraClass}` : "row-label-spacer",
    "aria-hidden": "true",
  });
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
  visuallyHiddenLabel?: boolean;
  rowClass?: string;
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

export interface RedrawSectionOptions extends PreserveFocusOptions {
  /**
   * Optional fallback `data-focus-key` inside `container` to focus when the
   * previously focused control no longer exists and `opts.fallback` is omitted.
   */
  fallbackFocusKey?: string;
}

/**
 * Clears `container`, runs `render`, and preserves keyboard focus across the
 * synchronous DOM redraw using `redrawPreservingFocus` (WCAG 2.2 SC 2.4.3).
 * No-op when `document.activeElement` is outside `container`.
 */
export function redrawSection<T>(
  container: HTMLElement,
  render: () => T,
  opts: RedrawSectionOptions = {},
): T {
  const fallback =
    opts.fallback ??
    (opts.fallbackFocusKey
      ? () =>
          container.querySelector<HTMLElement>(
            `[data-focus-key="${opts.fallbackFocusKey}"]`,
          )
      : undefined);
  return redrawPreservingFocus(container, render, fallback ? { fallback } : {});
}

export interface ProviderKeyRowOptions {
  /** Provider display name used for `<label>` and button accessible names. */
  name: string;
  /** Decorative accent color for the leading provider dot (`aria-hidden="true"`). */
  accent?: string;
  /** Provider key `<input>` element. */
  input: HTMLInputElement;
  /** Save action button. */
  saveButton: HTMLButtonElement;
  /** Optional Remove action button. */
  removeButton?: HTMLButtonElement | null;
  /** Optional status indicator (e.g. `statusDot(...)`). */
  status?: HTMLElement | null;
  /** Optional hint element linked via `aria-describedby`. */
  describedBy?: HTMLElement | null;
}

/**
 * Builds a provider API-key row on top of `labeledRow` with `<label for>`
 * association, decorative `aria-hidden` accent dot, and Label-in-Name
 * compatible button names (WCAG 2.2 SC 1.3.1, SC 2.5.3, SC 3.3.2, SC 4.1.2).
 */
export function providerKeyRow(opts: ProviderKeyRowOptions): HTMLElement {
  const { name, accent, input, saveButton, removeButton, status, describedBy } =
    opts;
  const setActionLabel = (btn: HTMLButtonElement) => {
    if (!btn.getAttribute("aria-label")) {
      const visible = (btn.textContent ?? "").trim();
      btn.setAttribute("aria-label", visible ? `${visible} ${name}` : name);
    }
  };
  setActionLabel(saveButton);
  if (removeButton) setActionLabel(removeButton);

  const row = labeledRow(name, input, {
    describedBy,
    extra: [saveButton, removeButton ?? null, status ?? null],
  });
  const labelEl = row.children[0];
  if (accent && labelEl) {
    labelEl.prepend(
      h("i", {
        class: "dot dot-mr",
        "aria-hidden": "true",
        style: `background:${accent}`,
      }),
    );
  }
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

export function errorText(
  err: unknown,
  fallback = "Não foi possível concluir a operação.",
): string {
  return userErrorText(err, fallback, { context: "settings.parts" });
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
  el.classList.add("status-dot");
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", label ?? defaultStatusDotLabel(resolved));
  el.dataset.status = resolved;
}

export function statusDot(
  ok: boolean | StatusDotState,
  label?: string,
): HTMLElement {
  const el = h("i", { class: "dot status-dot" });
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
      userErrorText(err, "Não foi possível gravar as alterações.", {
        context: "settings.diff.apply",
      }),
    clearBeforePreview = false,
    refreshDelayMs = 2600,
  } = opts;

  const triggerEl = document.activeElement as HTMLElement | null;
  const triggerFocusKey = triggerEl?.getAttribute("data-focus-key") ?? null;

  const focusFirstInContainer = () => {
    const first = getFocusable(container)[0];
    if (first && typeof first.focus === "function") {
      first.focus();
    }
  };

  const tagReturnFocusKey = (el: HTMLElement | null | undefined) => {
    if (el && triggerFocusKey && !el.getAttribute("data-focus-key")) {
      el.setAttribute("data-focus-key", triggerFocusKey);
    }
  };

  const restoreParentFocusIfLost = () => {
    const cur = document.activeElement as HTMLElement | null;
    if (
      cur &&
      cur !== document.body &&
      cur.isConnected !== false &&
      cur.parentNode !== null
    ) {
      return;
    }
    const scope = container.parentElement ?? container;
    let target: HTMLElement | null = null;
    if (triggerFocusKey) {
      target =
        getFocusable(scope).find(
          (el) => el.getAttribute("data-focus-key") === triggerFocusKey,
        ) ?? null;
    }
    if (!target) {
      target = getFocusable(container)[0] ?? getFocusable(scope)[0] ?? null;
    }
    if (target && typeof target.focus === "function") {
      target.focus();
    }
  };

  const handleCancel = () => {
    onCancel();
    restoreParentFocusIfLost();
  };

  if (clearBeforePreview) clear(container);

  let plan: DiffPlan | null;
  try {
    plan = await preview();
  } catch (err) {
    // An unreadable or invalid config stops here rather than being treated as
    // empty and written over.
    clear(container);
    const backBtn = h("button", {
      text: errorButtonLabel,
      onclick: handleCancel,
    });
    tagReturnFocusKey(backBtn);
    container.append(
      userErrorBanner(err, {
        fallback: "Não foi possível carregar a prévia das alterações.",
        context: "settings.diff.preview",
      }),
      h("div", { class: "row" }, backBtn),
    );
    focusFirstInContainer();
    return;
  }
  if (!plan) return;

  clear(container);
  if (hint) container.append(h("div", { class: "hint", text: hint }));
  const diffBox = renderDiff(plan.diff);
  tagReturnFocusKey(diffBox);
  container.append(
    diffBox,
    h(
      "div",
      { class: "row" },
      h("span", { class: "path", text: backupText(plan.backup) }),
    ),
  );

  const confirm = h("button", { class: confirmClass, text: confirmLabel });
  tagReturnFocusKey(confirm);
  const cancelBtn = h("button", { text: t("Cancel"), onclick: handleCancel });
  tagReturnFocusKey(cancelBtn);
  confirm.addEventListener("click", async () => {
    confirm.disabled = true;
    const wasFocusedInContainer = container.contains(
      document.activeElement as Node | null,
    );
    try {
      const backups = await apply(plan.fingerprint);
      if (doneText) {
        clear(container);
        container.append(
          statusBanner({ class: "notice ok", text: doneText(backups ?? "") }),
        );
        globalThis.setTimeout(() => {
          void Promise.resolve(onApplied()).then(() => {
            if (wasFocusedInContainer) restoreParentFocusIfLost();
          });
        }, refreshDelayMs);
      } else {
        await onApplied();
        if (wasFocusedInContainer) restoreParentFocusIfLost();
      }
    } catch (err) {
      confirm.disabled = false;
      container.append(
        alertBanner({ class: "notice err", text: formatApplyError(err) }),
      );
    }
  });
  container.append(h("div", { class: "row" }, confirm, cancelBtn));
  focusFirstInContainer();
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
  const blocks = h("div", { class: "stack-14" });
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
  anchorId?: string;
}

export function diffManagedBlock<T>(
  opts: DiffManagedBlockOptions<T>,
): HTMLElement {
  let item = opts.initial;
  const head = h("div", { class: "row" });
  const body = h("div", { class: "stack-10" });
  const content = h("div", { class: "stack-8" }, head, body);
  const block = h("div", { class: "stack-8" }, content);
  if (opts.anchorId) anchor(opts.anchorId, block);

  async function refresh() {
    const fresh = await opts.refresh(item);
    if (fresh) item = fresh;
    draw();
  }

  function draw() {
    redrawSection(content, () => {
      clear(head);
      clear(body);
      const install = h("button", {
        class: opts.statusOk(item) ? "" : "primary",
        "data-focus-key": "diff-block-primary",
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
          { class: "diff-block-head" },
          statusDot(opts.statusOk(item)),
          h("span", {
            class: "item-label",
            text: opts.name(item),
            title: opts.path(item),
          }),
        ),
        h("span", { class: "hint", text: opts.statusHint(item) }),
        h("span", { class: "spacer" }),
        install,
      );
      if (opts.canRemove(item)) {
        head.append(
          h("button", {
            class: "danger",
            "data-focus-key": "diff-block-remove",
            text: opts.removeLabel(item),
            onclick: () => void review(false),
          }),
        );
      }
      if (opts.extraBody) {
        for (const el of opts.extraBody(item)) {
          if (el) body.append(el);
        }
      }
      content.append(head, body);
    });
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
