// Small pieces the Coucou window's pages are drawn with: icons, rows, cards,
// switches, segmented controls. Same look as the Mac's (FlowHub.swift).

import {
  alertBanner,
  announce,
  type BindFieldErrorOptions,
  bindFieldError,
  clearFieldError,
  type FieldErrorShowOptions,
  type FieldErrorSlot,
  type FieldErrorSlotOptions,
  fieldErrorSlot,
  resetBannerDedupe,
  statusBanner,
} from "../core/live-region";
export { bindFieldError, clearFieldError, type BindFieldErrorOptions };
export {
  fieldErrorSlot,
  type FieldErrorShowOptions,
  type FieldErrorSlot,
  type FieldErrorSlotOptions,
};
export {
  createProgressBar,
  type ProgressBarController,
  type ProgressBarOptions,
  type ProgressIndeterminateOptions,
  type ProgressSetOptions,
} from "../core/progress";
import {
  getFocusable,
  srOnly,
  statusBadge,
  type StatusBadgeOptions,
} from "../views/a11y";
export { srOnly, statusBadge, type StatusBadgeOptions };
import {
  h,
  decorativeCanvas,
  informativeCanvas,
  type Attrs,
} from "../views/dom";
export { decorativeCanvas, informativeCanvas };
import { Msg, t } from "../i18n/runtime";
import type { FlowKeyId } from "../core/flow";
import { codeLabel, HUB_ICONS, icon, keyLabel } from "./ui-shared";
export { codeLabel, HUB_ICONS, icon, keyLabel };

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

export interface CopyIconButtonOptions {
  copiedLabel?: string;
  durationMs?: number;
  focusKey?: string;
  ariaLabel?: string;
}

/** Copy icon button that swaps to a green check for 1.5s and announces "Copiado" politely. */
export function copyIconButton(
  title: string,
  onCopy: () => void,
  copiedLabelOrOptions: string | CopyIconButtonOptions = "Copiado",
  durationMs = 1500,
): HTMLElement {
  const opts: CopyIconButtonOptions =
    typeof copiedLabelOrOptions === "string"
      ? { copiedLabel: copiedLabelOrOptions, durationMs }
      : copiedLabelOrOptions;
  const copiedLabel = opts.copiedLabel ?? "Copiado";
  const timeoutMs = opts.durationMs ?? durationMs;
  const baseAriaLabel = opts.ariaLabel?.trim() || title;
  let restoreAriaLabel = baseAriaLabel;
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
    "aria-label": baseAriaLabel,
    ...(opts.focusKey ? { "data-focus-key": opts.focusKey } : {}),
  });
  btn.append(icon("copy"));

  const reset = () => {
    timer = null;
    btn.classList.remove("copied");
    btn.title = title;
    btn.setAttribute("title", title);
    btn.setAttribute("aria-label", restoreAriaLabel);
    btn.replaceChildren(icon("copy"));
    badge.hidden = true;
  };

  btn.addEventListener("click", () => {
    onCopy();
    if (timer === null) {
      restoreAriaLabel =
        btn.getAttribute("aria-label")?.trim() || baseAriaLabel;
    } else {
      clearTimeout(timer);
    }
    btn.classList.add("copied");
    btn.title = copiedLabel;
    btn.setAttribute("title", copiedLabel);
    btn.setAttribute("aria-label", copiedLabel);
    btn.replaceChildren(icon("check"));
    badge.hidden = false;
    announce(copiedLabel, { politeness: "polite" });
    timer = setTimeout(reset, timeoutMs);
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
  const el = h("button", {
    type: "button",
    class: ["hub-btn", kind, small ? "small" : ""].filter(Boolean).join(" "),
    text,
  }) as HTMLButtonElement;
  el.addEventListener("click", () => {
    if (
      el.disabled ||
      el.getAttribute("aria-disabled") === "true" ||
      el.getAttribute("aria-busy") === "true"
    ) {
      return;
    }
    onclick();
  });
  return el;
}

export type AsyncActionControl =
  | HTMLButtonElement
  | HTMLInputElement
  | HTMLSelectElement
  | HTMLTextAreaElement;

export interface AsyncActionRunOptions {
  /** Botão ativo que disparou a ação (recebe aria-busy, aria-disabled e texto pendente opcional). */
  button?: HTMLButtonElement | null;
  /** Controles extras que ficam desabilitados junto com o botão ativo enquanto a ação roda. */
  controls?: readonly (AsyncActionControl | null | undefined)[];
  /** Texto temporário exibido no botão ativo sem remover nós filhos não-texto (ex.: ícones/pontos). */
  pendingText?: string;
}

export interface AsyncActionGuard {
  /** Verdadeiro enquanto uma ação assíncrona neste grupo está em andamento. */
  readonly busy: boolean;
  /**
   * Executa `task` com bloqueio de execução única (single-flight).
   * Restaura todos os controles no bloco `finally` antes de propagar qualquer erro.
   */
  run<T>(
    task: () => Promise<T>,
    opts?: AsyncActionRunOptions,
  ): Promise<{ ran: false } | { ran: true; value: T }>;
}

function replaceButtonTextPreservingChildren(
  btn: HTMLButtonElement,
  pendingText: string,
): () => void {
  const directTextNodes = Array.from(btn.childNodes).filter(
    (node): node is Text => node.nodeType === 3,
  );
  if (directTextNodes.length === 0) {
    const added = document.createTextNode(pendingText);
    btn.append(added);
    return () => {
      if (added.parentNode === btn) btn.removeChild(added);
    };
  }
  const snapshots = directTextNodes.map((node) => ({
    node,
    data: node.data,
  }));
  const primary =
    snapshots.find((entry) => entry.data.trim().length > 0) ?? snapshots[0];
  for (const entry of snapshots) {
    entry.node.data = entry === primary ? pendingText : "";
  }
  return () => {
    for (const entry of snapshots) {
      entry.node.data = entry.data;
    }
  };
}

/**
 * Garante execução única para ações assíncronas em um ou mais controles do Hub.
 * Desabilita os controles agrupados, marca `aria-disabled` e `aria-busy` no botão ativo
 * e restaura tudo no `finally` antes de qualquer tratamento de erro do chamador.
 */
export function createAsyncActionGuard(
  defaultControls?:
    | readonly (AsyncActionControl | null | undefined)[]
    | (() => readonly (AsyncActionControl | null | undefined)[]),
): AsyncActionGuard {
  let active = false;

  const resolveDefaultControls = (): readonly (
    | AsyncActionControl
    | null
    | undefined
  )[] =>
    typeof defaultControls === "function"
      ? defaultControls()
      : (defaultControls ?? []);

  return {
    get busy() {
      return active;
    },
    async run<T>(
      task: () => Promise<T>,
      opts: AsyncActionRunOptions = {},
    ): Promise<{ ran: false } | { ran: true; value: T }> {
      if (active) return { ran: false };
      active = true;

      const activeButton = opts.button ?? null;
      const controlSet = new Set<AsyncActionControl>();
      for (const el of resolveDefaultControls()) {
        if (el) controlSet.add(el);
      }
      for (const el of opts.controls ?? []) {
        if (el) controlSet.add(el);
      }
      if (activeButton) controlSet.add(activeButton);

      const snapshots = [...controlSet].map((el) => ({
        el,
        disabled: Boolean(el.disabled),
      }));
      for (const { el } of snapshots) {
        el.disabled = true;
      }

      let prevAriaDisabled: string | null = null;
      let prevAriaBusy: string | null = null;
      let restoreText: (() => void) | null = null;
      if (activeButton) {
        prevAriaDisabled = activeButton.getAttribute("aria-disabled");
        prevAriaBusy = activeButton.getAttribute("aria-busy");
        activeButton.setAttribute("aria-disabled", "true");
        activeButton.setAttribute("aria-busy", "true");
        if (opts.pendingText !== undefined) {
          restoreText = replaceButtonTextPreservingChildren(
            activeButton,
            opts.pendingText,
          );
        }
      }

      try {
        const value = await task();
        return { ran: true, value };
      } finally {
        for (const { el, disabled } of snapshots) {
          el.disabled = disabled;
        }
        if (activeButton) {
          if (prevAriaDisabled === null) {
            activeButton.removeAttribute("aria-disabled");
          } else {
            activeButton.setAttribute("aria-disabled", prevAriaDisabled);
          }
          if (prevAriaBusy === null) {
            activeButton.removeAttribute("aria-busy");
          } else {
            activeButton.setAttribute("aria-busy", prevAriaBusy);
          }
          restoreText?.();
        }
        active = false;
      }
    },
  };
}

/**
 * Faixa "Avisos pausados" com "Religar": a mesma nas páginas Avisos e Resumo e vigias. Quem decide
 * a pausa é o Rust; aqui só se mostra e se chama o religar.
 */
export function autoPausedCard(onResume: () => void): HTMLElement {
  const resumeBtn = button(t("Turn back on"), onResume, "primary", true);
  resumeBtn.setAttribute("data-focus-key", "aviso-auto-resume");
  return h(
    "div",
    { class: "av-card", "data-kind": "autoPaused" },
    sectionHeading(t("Proactive notices paused"), "av-title"),
    h("div", {
      class: "hub-note",
      text: t(
        "I stopped notifying because nothing was opened for 5 days. Turn back on?",
      ),
    }),
    h("div", { class: "av-actions" }, resumeBtn),
  );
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
  /** Moves the currently open banner into a new host slot and updates its focus-restore trigger. */
  reanchor(opts: { host: HTMLElement; trigger: HTMLElement }): void;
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

  const reanchor = (opts: { host: HTMLElement; trigger: HTMLElement }) => {
    if (!activeBanner) return;
    activeTrigger = opts.trigger;
    opts.host.append(activeBanner);
  };

  return {
    open,
    close,
    reanchor,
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

/**
 * Standard Hub section notice slot wrapping `fieldErrorSlot`.
 * Defaults to a hidden-when-empty assertive `<p class="hub-note ac-error">`
 * so errors, blocked-state warnings, and invalid form fields announce and link
 * reliably (WCAG 4.1.3, 3.3.1, ARIA1/ARIA19/ARIA21/ARIA22).
 */
export function sectionNoticeSlot(
  options: FieldErrorSlotOptions = {},
): FieldErrorSlot {
  return fieldErrorSlot({
    tag: "p",
    class: "hub-note ac-error",
    hideWhenEmpty: true,
    politeness: "assertive",
    idPrefix: "hub-err",
    ...options,
  });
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

export type ToggleLabel =
  | string
  | Msg
  | { label: string | Msg }
  | { labelledByRow: true };

/** The settings window's switch, so both windows look alike. */
export function toggle(
  on: boolean,
  onChange: (v: boolean) => void,
  label: ToggleLabel,
): HTMLElement {
  const ariaLabel =
    typeof label === "string" || label instanceof Msg
      ? label
      : "label" in label
        ? label.label
        : undefined;
  const el = h("button", {
    type: "button",
    role: "switch",
    class: on ? "switch on" : "switch",
    "aria-checked": on,
    ...(ariaLabel !== undefined ? { "aria-label": ariaLabel } : {}),
  });
  el.addEventListener("click", () => {
    if (
      (el as HTMLButtonElement).disabled ||
      el.getAttribute("aria-disabled") === "true" ||
      el.getAttribute("aria-busy") === "true"
    ) {
      return;
    }
    const next = !el.classList.contains("on");
    el.classList.toggle("on", next);
    el.setAttribute("aria-checked", String(next));
    onChange(next);
  });
  return el;
}

/** Restores visual and ARIA checked state on a `toggle()` switch element. */
export function syncToggle(el: HTMLElement, on: boolean): void {
  el.classList.toggle("on", on);
  el.setAttribute("aria-checked", String(on));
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
  const sw = toggle(
    opts.on,
    (next) => {
      if (next) opts.onAsk();
      else opts.onTurnOff();
    },
    { labelledByRow: true },
  );
  sw.setAttribute("data-master-switch", "true");
  sw.setAttribute("data-focus-key", "master-switch");
  return card(row(opts.title, opts.detail, sw));
}

export interface ConfirmSelectRowOptions<T extends string> {
  title: string;
  detail: string | null;
  options: [T, string][];
  value: T;
  onChange: (value: T) => void;
  /** Stable focus key prefix for the select and confirmation buttons. */
  focusKey: string;
  confirming: boolean;
  confirmText: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Optional deduplication key for the assertive confirmation alert banner. */
  dedupeKey?: string;
}

/**
 * Setting row with a `<select>` and an adjacent inline risk confirmation group
 * (`role="group"`, `aria-labelledby`, contextual button labels, `Escape` dismissal,
 * and stable `data-focus-key` attributes for redraw focus preservation).
 */
export function confirmSelectRow<T extends string>(
  opts: ConfirmSelectRowOptions<T>,
): HTMLElement[] {
  const sel = select<T>(opts.options, opts.value, opts.onChange, {
    labelledByRow: true,
  });
  sel.setAttribute("data-focus-key", opts.focusKey);
  const settingRow = row(opts.title, opts.detail, sel);

  if (opts.confirming && opts.confirmText) {
    const msgId = uniqueControlId("hub-confirm-msg");
    const banner = alertBanner({
      id: msgId,
      class: "hub-note",
      text: opts.confirmText,
      ...(opts.dedupeKey ? { dedupeKey: opts.dedupeKey } : {}),
    });
    const confirmBtn = contextualButton(
      opts.confirmLabel ?? t("Yes, allow"),
      opts.title,
      opts.onConfirm,
      "primary",
      true,
    );
    confirmBtn.setAttribute("data-focus-key", `${opts.focusKey}-confirm`);
    const cancelBtn = contextualButton(
      opts.cancelLabel ?? t("Cancel"),
      opts.title,
      opts.onCancel,
      "",
      true,
    );
    cancelBtn.setAttribute("data-confirm-cancel", "true");
    cancelBtn.setAttribute("data-focus-key", `${opts.focusKey}-cancel`);

    const group = h(
      "div",
      {
        class: "hub-confirm-group",
        role: "group",
        "aria-labelledby": msgId,
      },
      banner,
      h("div", { class: "av-actions" }, confirmBtn, cancelBtn),
    );
    group.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        opts.onCancel();
      }
    });
    return [settingRow, group];
  }

  if (opts.dedupeKey) {
    resetBannerDedupe(opts.dedupeKey, "assertive");
  }
  return [settingRow];
}

export interface MasterSwitchControllerOptions {
  title: string;
  detail: string;
  confirmText: string;
  /** Optional deduplication key for the assertive confirmation alert banner. */
  dedupeKey?: string;
  /** Invoked to redraw the page when confirmation state changes (ask / cancel). */
  onDraw: () => void;
  /** Invoked when the user confirms turning the master switch on. */
  onConfirm: () => void;
  /** Invoked when the user turns the master switch off. */
  onTurnOff: () => void;
}

export interface MasterSwitchController {
  /** Renders the master switch or confirmation card via confirmSwitchCard. */
  render(on: boolean): HTMLElement;
  /** Clears confirmation state (e.g. after a successful bridge response). */
  resetAsking(): void;
  /** Applies and clears any pending post-redraw focus transition inside container. */
  restoreFocus(container: HTMLElement): void;
}

/**
 * Shared stateful controller for two-step security-gate master switches.
 * Encapsulates confirmation state, confirmSwitchCard callback wiring, and
 * post-redraw focus restoration between the switch and Cancel button.
 */
export function createMasterSwitchController(
  opts: MasterSwitchControllerOptions,
): MasterSwitchController {
  let asking = false;
  let pendingMasterFocus: "cancel" | "switch" | null = null;

  return {
    render(on: boolean): HTMLElement {
      return confirmSwitchCard({
        title: opts.title,
        detail: opts.detail,
        confirmText: opts.confirmText,
        on,
        asking,
        ...(opts.dedupeKey ? { dedupeKey: opts.dedupeKey } : {}),
        onAsk: () => {
          asking = true;
          pendingMasterFocus = "cancel";
          opts.onDraw();
        },
        onConfirm: () => {
          pendingMasterFocus = "switch";
          opts.onConfirm();
        },
        onCancel: () => {
          asking = false;
          pendingMasterFocus = "switch";
          opts.onDraw();
        },
        onTurnOff: opts.onTurnOff,
      });
    },
    resetAsking(): void {
      asking = false;
    },
    restoreFocus(container: HTMLElement): void {
      if (pendingMasterFocus === "cancel") {
        pendingMasterFocus = null;
        (
          container.querySelector(
            '[data-confirm-cancel="true"]',
          ) as HTMLElement | null
        )?.focus?.();
      } else if (pendingMasterFocus === "switch") {
        pendingMasterFocus = null;
        (
          container.querySelector(
            '[data-master-switch="true"]',
          ) as HTMLElement | null
        )?.focus?.();
      }
    },
  };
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

/** Restores active visual and ARIA pressed state on a `segmented()` control. */
export function syncSegmented<T extends string>(
  el: HTMLElement,
  value: T,
): void {
  for (const btn of el.querySelectorAll("button")) {
    const isTarget = btn.getAttribute("data-value") === value;
    btn.classList.toggle("on", isTarget);
    btn.setAttribute("aria-pressed", String(isTarget));
  }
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

/** Restores the selected value on a `select()` element. */
export function syncSelect<T extends string>(
  el: HTMLSelectElement,
  value: T,
): void {
  el.value = value;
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
