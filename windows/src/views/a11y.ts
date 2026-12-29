// Shared keyboard accessibility helpers for vanilla DOM overlays, modal cards,
// and tablists (WCAG 2.2 SC 2.1.1, SC 2.4.3, SC 4.1.2).

import {
  getFocusable,
  isDisabled,
  isHiddenOrInert,
  resolveElement,
} from "./a11y-focus";
import { type Attrs, type Child, clear, h } from "./dom";
import type { Msg } from "../i18n/runtime";

export {
  getFocusable,
  isBlockedByOpenOverlay,
  setSubtreeActive,
  trapFocus,
  type ReleaseTrapOptions,
  type RestoreFocusTarget,
  type TrapFocusOptions,
} from "./a11y-focus";
export {
  createModalHost,
  type CreateModalHostOptions,
  type ModalHostActivateOptions,
  type ModalHostHandle,
  type ModalLabelOptions,
  type ModalRole,
} from "./a11y-modal";
export {
  wireToolbar,
  type ToolbarHandle,
  type ToolbarOrientation,
  type WireToolbarOptions,
} from "./a11y-toolbar";

const TRANSIENT_DATA_ATTRS = new Set([
  "data-state",
  "data-active",
  "data-open",
  "data-busy",
  "data-expanded",
  "data-selected",
]);

function getDataIdentityAttrs(el: HTMLElement): [string, string][] {
  const out: [string, string][] = [];
  const attrs = el.attributes as unknown;
  if (attrs instanceof Map) {
    for (const [name, value] of attrs.entries()) {
      if (
        typeof name === "string" &&
        name.startsWith("data-") &&
        name !== "data-focus-key" &&
        !TRANSIENT_DATA_ATTRS.has(name) &&
        typeof value === "string" &&
        value !== ""
      ) {
        out.push([name, value]);
      }
    }
  } else if (attrs && typeof (attrs as ArrayLike<Attr>).length === "number") {
    const list = attrs as ArrayLike<Attr>;
    for (let i = 0; i < list.length; i++) {
      const attr = list[i];
      if (
        attr?.name.startsWith("data-") &&
        attr.name !== "data-focus-key" &&
        !TRANSIENT_DATA_ATTRS.has(attr.name) &&
        attr.value !== ""
      ) {
        out.push([attr.name, attr.value]);
      }
    }
  }
  return out;
}

export interface PreserveFocusOptions {
  /** Fallback focus target if `container` has no focusable controls left after redraw. */
  fallback?: HTMLElement | null | (() => HTMLElement | null);
}

/**
 * Preserves keyboard focus across a synchronous DOM redraw of `container`
 * (WCAG 2.2 SC 2.4.3, SC 3.2.2). No-op when `document.activeElement` is
 * outside `container`, so background async refreshes never steal focus.
 */
export function preserveFocusAroundRedraw<T>(
  container: HTMLElement,
  redraw: () => T,
  opts: PreserveFocusOptions = {},
): T {
  const active = document.activeElement as HTMLElement | null;
  if (
    !active ||
    active === document.body ||
    active === container ||
    !container.contains(active)
  ) {
    return redraw();
  }

  const focusKey = active.getAttribute("data-focus-key");
  const id = active.id || active.getAttribute("id");
  const dataAttrs = getDataIdentityAttrs(active);
  const tagName = active.tagName;
  const ariaLabel = active.getAttribute("aria-label");
  const focusablesBefore = getFocusable(container);
  const prevIndex = focusablesBefore.indexOf(active);

  let selectionStart: number | null = null;
  let selectionEnd: number | null = null;
  let selectionDirection: "forward" | "backward" | "none" | null = null;
  if (tagName === "INPUT" || tagName === "TEXTAREA") {
    try {
      const input = active as HTMLInputElement;
      if (
        typeof input.selectionStart === "number" &&
        typeof input.selectionEnd === "number"
      ) {
        selectionStart = input.selectionStart;
        selectionEnd = input.selectionEnd;
        selectionDirection = input.selectionDirection ?? null;
      }
    } catch {
      /* input types like date/number/checkbox do not support selection */
    }
  }

  const result = redraw();

  const afterActive = document.activeElement as HTMLElement | null;
  if (afterActive === active && container.contains(active)) {
    return result;
  }
  if (
    afterActive &&
    afterActive !== active &&
    afterActive !== document.body &&
    afterActive.isConnected !== false &&
    afterActive.parentNode !== null
  ) {
    return result;
  }

  const focusablesAfter = getFocusable(container);
  let target: HTMLElement | null = null;
  let matchedByIdentity = false;

  if (focusKey) {
    target =
      focusablesAfter.find(
        (el) => el.getAttribute("data-focus-key") === focusKey,
      ) ?? null;
    if (target) matchedByIdentity = true;
  }
  if (!target && id) {
    target =
      focusablesAfter.find((el) => (el.id || el.getAttribute("id")) === id) ??
      null;
    if (target) matchedByIdentity = true;
  }
  if (!target && dataAttrs.length > 0) {
    target =
      focusablesAfter.find(
        (el) =>
          el.tagName === tagName &&
          dataAttrs.every(([k, v]) => el.getAttribute(k) === v),
      ) ?? null;
    if (target) matchedByIdentity = true;
  }
  if (!target && ariaLabel) {
    const labelMatches = focusablesAfter.filter(
      (el) =>
        el.tagName === tagName && el.getAttribute("aria-label") === ariaLabel,
    );
    if (labelMatches.length === 1) {
      target = labelMatches[0];
      matchedByIdentity = true;
    }
  }
  if (!target && prevIndex >= 0 && focusablesAfter.length > 0) {
    target = focusablesAfter[Math.min(prevIndex, focusablesAfter.length - 1)];
  }
  if (!target && opts.fallback) {
    const fb = resolveElement(opts.fallback);
    if (fb && fb !== document.body && fb.isConnected !== false) {
      target = fb;
    }
  }

  if (target && typeof target.focus === "function") {
    target.focus();
    if (
      matchedByIdentity &&
      selectionStart !== null &&
      selectionEnd !== null &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA") &&
      typeof (target as HTMLInputElement).setSelectionRange === "function"
    ) {
      try {
        (target as HTMLInputElement).setSelectionRange(
          selectionStart,
          selectionEnd,
          selectionDirection ?? undefined,
        );
      } catch {
        /* ignore unsupported input types */
      }
    }
  }

  return result;
}

/**
 * Clears `container`, runs `render`, and preserves keyboard focus across the
 * synchronous DOM redraw using `preserveFocusAroundRedraw` (WCAG 2.2 SC 2.4.3).
 * No-op when `document.activeElement` is outside `container`; falls back to
 * `opts.fallback` when no focusable child remains.
 */
export function redrawPreservingFocus<T>(
  container: HTMLElement,
  render: () => T,
  opts: PreserveFocusOptions = {},
): T {
  return preserveFocusAroundRedraw(
    container,
    () => {
      clear(container);
      return render();
    },
    opts,
  );
}
export interface TabItem<K extends string = string> {
  key: K;
  tab: HTMLElement;
  id: string;
  controls?: string;
}

export interface WireTablistOptions<K extends string = string> {
  tablist: HTMLElement;
  tabs: TabItem<K>[];
  panel?: HTMLElement | null;
  panelId?: string;
  label?: string;
  active: K | null;
  onSelect: (key: K) => void;
  /** Optional focus hook when `onSelect` rebuilds the tab DOM. */
  focusAfterSelect?: () => void;
}

export interface TablistHandle<K extends string = string> {
  sync(active: K | null): void;
  focusActive(): void;
}

/**
 * Wires ARIA tablist/tab/tabpanel attributes, roving tabindex, and
 * ArrowLeft / ArrowRight / Home / End keyboard navigation.
 */
export function wireTablist<K extends string>(
  opts: WireTablistOptions<K>,
): TablistHandle<K> {
  const { tablist, tabs, panel } = opts;
  tablist.setAttribute("role", "tablist");
  if (opts.label) tablist.setAttribute("aria-label", opts.label);

  const panelId = opts.panelId ?? (panel?.id || "");
  if (panel) {
    panel.setAttribute("role", "tabpanel");
    if (panelId && !panel.id) panel.id = panelId;
  }

  tabs.forEach((item, index) => {
    item.tab.id = item.id;
    item.tab.setAttribute("role", "tab");
    const controls = item.controls ?? panelId;
    if (controls) item.tab.setAttribute("aria-controls", controls);

    item.tab.addEventListener("keydown", (e: KeyboardEvent) => {
      let nextIndex = -1;
      if (e.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
      else if (e.key === "ArrowLeft")
        nextIndex = (index - 1 + tabs.length) % tabs.length;
      else if (e.key === "Home") nextIndex = 0;
      else if (e.key === "End") nextIndex = tabs.length - 1;
      if (nextIndex === -1) return;
      e.preventDefault();
      const target = tabs[nextIndex];
      opts.onSelect(target.key);
      if (opts.focusAfterSelect) opts.focusAfterSelect();
      else target.tab.focus();
    });
  });

  tablist.removeAttribute("aria-owns");

  let currentActive: K | null = opts.active;

  function sync(active: K | null) {
    currentActive = active;
    const hasMatch =
      active !== null && tabs.some((item) => item.key === active);
    let activeId: string | null = null;

    tabs.forEach((item, index) => {
      const selected = hasMatch && item.key === active;
      const tabbable = selected || (!hasMatch && index === 0);
      item.tab.setAttribute("aria-selected", selected ? "true" : "false");
      item.tab.setAttribute("tabindex", tabbable ? "0" : "-1");
      item.tab.tabIndex = tabbable ? 0 : -1;
      if (selected) activeId = item.id;
    });

    if (panel) {
      if (activeId) panel.setAttribute("aria-labelledby", activeId);
      else panel.removeAttribute("aria-labelledby");
    }
  }

  function focusActive() {
    const target = tabs.find((item) => item.key === currentActive) ?? tabs[0];
    target?.tab.focus();
  }

  sync(opts.active);

  return { sync, focusActive };
}

export interface WireMasterListOptions {
  /** Container element holding the list rows (e.g. `.pn-rows`). */
  list: HTMLElement;
  /** CSS class selector for navigable row items. Defaults to `".pn-row"`. */
  itemSelector?: string;
  /** Wrap around from last to first and vice versa. Defaults to `true`. */
  loop?: boolean;
}

export interface MasterListHandle {
  /** Recomputes roving `tabindex` after dynamic list updates (e.g. search filtering). */
  sync(): void;
  /** Removes event listeners from the list container. */
  destroy(): void;
}

/**
 * Wires roving `tabindex` and vertical `ArrowDown` / `ArrowUp` / `Home` / `End`
 * keyboard navigation on master-detail lists (`.pn-rows`).
 */
export function wireMasterList(opts: WireMasterListOptions): MasterListHandle {
  const { list } = opts;
  const selector = opts.itemSelector ?? ".pn-row";
  const loop = opts.loop ?? true;

  function getItems(): HTMLElement[] {
    return Array.from(list.querySelectorAll<HTMLElement>(selector)).filter(
      (el) => !isHiddenOrInert(el) && !isDisabled(el),
    );
  }

  function findItem(node: EventTarget | null, items: HTMLElement[]): number {
    let cur = node as HTMLElement | null;
    while (cur && cur !== list) {
      const idx = items.indexOf(cur);
      if (idx !== -1) return idx;
      cur = cur.parentElement;
    }
    return -1;
  }

  function sync() {
    const items = getItems();
    if (items.length === 0) return;
    const focusedIdx = findItem(document.activeElement, items);
    if (focusedIdx !== -1) {
      setRovingTabindex(items, focusedIdx);
      return;
    }
    const currentIdx = items.findIndex(
      (el) =>
        el.getAttribute("aria-current") === "true" ||
        el.getAttribute("aria-selected") === "true" ||
        el.classList.contains("on"),
    );
    setRovingTabindex(items, currentIdx !== -1 ? currentIdx : 0);
  }

  const onFocusIn = (e: FocusEvent) => {
    const items = getItems();
    if (items.length === 0) return;
    const idx = findItem(e.target, items);
    if (idx !== -1) setRovingTabindex(items, idx);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const items = getItems();
    if (items.length === 0) return;
    const activeIdx = findItem(document.activeElement, items);
    const targetIdx = activeIdx !== -1 ? activeIdx : findItem(e.target, items);
    if (targetIdx === -1) return;

    let nextIdx = -1;
    if (e.key === "ArrowDown") {
      nextIdx = loop
        ? (targetIdx + 1) % items.length
        : Math.min(targetIdx + 1, items.length - 1);
    } else if (e.key === "ArrowUp") {
      nextIdx = loop
        ? (targetIdx - 1 + items.length) % items.length
        : Math.max(targetIdx - 1, 0);
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = items.length - 1;
    }
    if (nextIdx === -1) return;
    e.preventDefault();
    setRovingTabindex(items, nextIdx);
    const target = items[nextIdx];
    target?.focus();
    target?.scrollIntoView?.({ block: "nearest" });
  };

  list.addEventListener("focusin", onFocusIn);
  list.addEventListener("keydown", onKeyDown);
  sync();

  return {
    sync,
    destroy() {
      if (typeof list.removeEventListener === "function") {
        list.removeEventListener("focusin", onFocusIn);
        list.removeEventListener("keydown", onKeyDown);
      }
    },
  };
}

let a11yUid = 0;
function ensureId(el: HTMLElement, prefix: string, explicit?: string): string {
  if (explicit) {
    el.id = explicit;
    return explicit;
  }
  if (el.id) return el.id;
  const generated = `${prefix}-${++a11yUid}`;
  el.id = generated;
  return generated;
}

function setRovingTabindex(items: HTMLElement[], activeIndex: number) {
  items.forEach((item, index) => {
    const active = index === activeIndex;
    item.setAttribute("tabindex", active ? "0" : "-1");
    item.tabIndex = active ? 0 : -1;
  });
}

function defaultPopupItems(
  container: HTMLElement,
  role: "menuitem" | "option",
): HTMLElement[] {
  const out: HTMLElement[] = [];
  function walk(node: HTMLElement) {
    for (const child of Array.from(node.children)) {
      const el = child as HTMLElement;
      if (isHiddenOrInert(el)) continue;
      if (el.tagName === "BUTTON" || el.getAttribute("role") === role) {
        out.push(el);
        continue;
      }
      walk(el);
    }
  }
  walk(container);
  return out;
}

function isEnabledPopupItem(el: HTMLElement): boolean {
  return (
    !isHiddenOrInert(el) &&
    !isDisabled(el) &&
    el.getAttribute("aria-disabled") !== "true"
  );
}

export interface WirePopupMenuOptions {
  trigger: HTMLElement;
  menu: HTMLElement;
  /** Optional stable ID for `menu` (auto-generated when omitted and `menu.id` is empty). */
  id?: string;
  /** Optional accessible label for `menu`. */
  label?: string;
  /** Optional custom item collector (defaults to button/[role="menuitem"] descendants). */
  getItems?: () => HTMLElement[];
  /** Wire trigger click to toggle the menu (default: true). */
  bindTriggerClick?: boolean;
  /** Call stopPropagation() on trigger click (default: false). */
  stopTriggerPropagation?: boolean;
  /** Called before syncing items and focusing when the menu opens. */
  onOpen?: () => void;
  /** Called after removing global listeners when the menu closes. */
  onClose?: () => void;
}

export interface PopupMenuHandle {
  open(opts?: { focus?: boolean }): void;
  close(restoreFocus?: boolean): void;
  toggle(): void;
  isOpen(): boolean;
  syncItems(activeIndex?: number): HTMLElement[];
  destroy(): void;
}

/**
 * Wires a popup menu trigger and `role="menu"` container with ARIA attributes,
 * roving tabindex on `role="menuitem"` children, ArrowDown/ArrowUp/Home/End
 * navigation, Escape focus restoration, Tab dismissal, and outside pointer dismissal
 * (WCAG 2.2 SC 2.1.1, SC 4.1.2).
 */
export function wirePopupMenu(opts: WirePopupMenuOptions): PopupMenuHandle {
  const { trigger, menu } = opts;
  const menuId = ensureId(menu, "a11y-menu", opts.id);
  menu.setAttribute("role", "menu");
  if (opts.label) menu.setAttribute("aria-label", opts.label);

  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", menuId);

  let opened = false;
  let docListenersAttached = false;

  const collectItems = (): HTMLElement[] =>
    opts.getItems ? opts.getItems() : defaultPopupItems(menu, "menuitem");

  function syncItems(activeIndex?: number): HTMLElement[] {
    const all = collectItems();
    const enabled: HTMLElement[] = [];
    for (const item of all) {
      item.setAttribute("role", "menuitem");
      if (isEnabledPopupItem(item)) {
        enabled.push(item);
      } else {
        item.setAttribute("tabindex", "-1");
        item.tabIndex = -1;
      }
    }
    if (enabled.length > 0) {
      const idx =
        activeIndex !== undefined &&
        activeIndex >= 0 &&
        activeIndex < enabled.length
          ? activeIndex
          : 0;
      setRovingTabindex(enabled, idx);
    }
    return enabled;
  }

  function focusAt(items: HTMLElement[], index: number) {
    if (items.length === 0) return;
    const targetIndex = ((index % items.length) + items.length) % items.length;
    setRovingTabindex(items, targetIndex);
    items[targetIndex].focus();
  }

  const onMenuKeyDown = (e: KeyboardEvent) => {
    if (!opened) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    if (e.key === "Tab") {
      close(false);
      return;
    }
    if (
      e.key !== "ArrowDown" &&
      e.key !== "ArrowUp" &&
      e.key !== "Home" &&
      e.key !== "End"
    ) {
      return;
    }
    const items = syncItems();
    if (items.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const active = document.activeElement as HTMLElement | null;
    const current = active ? items.indexOf(active) : -1;
    if (e.key === "Home") {
      focusAt(items, 0);
    } else if (e.key === "End") {
      focusAt(items, items.length - 1);
    } else if (e.key === "ArrowDown") {
      focusAt(items, current === -1 ? 0 : current + 1);
    } else if (e.key === "ArrowUp") {
      focusAt(items, current === -1 ? items.length - 1 : current - 1);
    }
  };

  const onDocPointerDown = (e: Event) => {
    if (!opened) return;
    const target = e.target as Node | null;
    if (target && (menu.contains(target) || trigger.contains(target))) return;
    close(false);
  };

  const onDocKeyDown = (e: KeyboardEvent) => {
    if (!opened) return;
    const target = e.target as Node | null;
    if (target && menu.contains(target)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab") {
      close(false);
    }
  };

  function attachDocListeners() {
    if (docListenersAttached) return;
    docListenersAttached = true;
    document.addEventListener?.("pointerdown", onDocPointerDown, true);
    document.addEventListener?.("keydown", onDocKeyDown, true);
  }

  function detachDocListeners() {
    if (!docListenersAttached) return;
    docListenersAttached = false;
    document.removeEventListener?.("pointerdown", onDocPointerDown, true);
    document.removeEventListener?.("keydown", onDocKeyDown, true);
  }

  function open(openOpts: { focus?: boolean } = {}) {
    if (!opened) {
      opened = true;
      opts.onOpen?.();
    }
    trigger.setAttribute("aria-expanded", "true");
    const items = syncItems(0);
    attachDocListeners();
    if (openOpts.focus !== false && items.length > 0) {
      items[0].focus();
    }
  }

  function close(restoreFocus = false) {
    detachDocListeners();
    if (!opened) {
      trigger.setAttribute("aria-expanded", "false");
      return;
    }
    opened = false;
    trigger.setAttribute("aria-expanded", "false");
    opts.onClose?.();
    if (restoreFocus) trigger.focus();
  }

  function toggle() {
    if (opened) close(false);
    else open();
  }

  const onTriggerClick = (e: Event) => {
    if (opts.stopTriggerPropagation) e.stopPropagation();
    toggle();
  };

  menu.addEventListener("keydown", onMenuKeyDown);
  if (opts.bindTriggerClick !== false) {
    trigger.addEventListener("click", onTriggerClick);
  }

  syncItems(0);

  return {
    open,
    close,
    toggle,
    isOpen: () => opened,
    syncItems,
    destroy() {
      close(false);
      menu.removeEventListener?.("keydown", onMenuKeyDown);
      if (opts.bindTriggerClick !== false) {
        trigger.removeEventListener?.("click", onTriggerClick);
      }
    },
  };
}

export interface WireListboxOptions {
  listbox: HTMLElement;
  /** Optional combobox input element wired via `aria-activedescendant`. */
  input?: HTMLElement;
  /** Value for `aria-autocomplete` when `input` is provided (default: `"list"`). */
  autocomplete?: "list" | "both" | "inline" | "none";
  /** Initial `aria-expanded` state when `input` is provided (default: `true`). */
  expanded?: boolean;
  /** Optional ID prefix for options missing an `id` in combobox mode. */
  optionIdPrefix?: string;
  /** Single trigger or multiple triggers that control the same popup listbox. */
  trigger?: HTMLElement;
  triggers?: HTMLElement[];
  /** Optional stable ID for `listbox` (auto-generated when omitted and `listbox.id` is empty). */
  id?: string;
  /** Optional initial accessible label for `listbox`. */
  label?: string;
  /** Optional custom option collector (defaults to button/[role="option"] descendants). */
  getOptions?: () => HTMLElement[];
  /** Whether clicking outside the listbox and triggers closes it (default: false). */
  closeOnOutsidePointer?: boolean;
  /** Called when the listbox closes (e.g. via Escape, Tab, or close()). */
  onClose?: (restoreFocus: boolean) => void;
}

export interface ListboxOpenOptions {
  trigger?: HTMLElement;
  label?: string;
  focus?: boolean;
}

export interface ListboxHandle {
  open(opts?: ListboxOpenOptions): void;
  close(restoreFocus?: boolean): void;
  isOpen(): boolean;
  setLabel(label: string): void;
  setExpanded(expanded: boolean): void;
  setActiveOption(option: HTMLElement | null): void;
  syncOptions(activeIndex?: number): HTMLElement[];
  destroy(): void;
}

/**
 * Wires a `role="listbox"` either with a combobox `input` (`role="combobox"`,
 * `aria-controls`, `aria-expanded`, `aria-autocomplete`, `aria-activedescendant`)
 * or with one or more popup trigger buttons (`aria-haspopup="listbox"`,
 * `aria-expanded`, `aria-controls`, roving tabindex, Arrow/Home/End/Escape/Tab)
 * per WCAG 2.2 SC 2.1.1 and SC 4.1.2 (Techniques G108 & G135).
 */
export function wireListbox(opts: WireListboxOptions): ListboxHandle {
  const { listbox, input } = opts;
  const triggers: HTMLElement[] = [];
  if (opts.trigger) triggers.push(opts.trigger);
  if (opts.triggers) {
    for (const tr of opts.triggers) {
      if (!triggers.includes(tr)) triggers.push(tr);
    }
  }

  const listboxId = ensureId(listbox, "a11y-listbox", opts.id);
  const optionIdPrefix = opts.optionIdPrefix ?? `${listboxId}-opt`;
  listbox.setAttribute("role", "listbox");
  if (opts.label) listbox.setAttribute("aria-label", opts.label);

  let opened = input ? opts.expanded !== false : false;
  if (input) {
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-controls", listboxId);
    input.setAttribute("aria-expanded", opened ? "true" : "false");
    input.setAttribute("aria-autocomplete", opts.autocomplete ?? "list");
  }

  for (const tr of triggers) {
    tr.setAttribute("aria-haspopup", "listbox");
    tr.setAttribute("aria-expanded", "false");
    tr.setAttribute("aria-controls", listboxId);
  }

  let activeTrigger: HTMLElement | null = triggers[0] ?? null;
  let docListenersAttached = false;

  const collectOptions = (): HTMLElement[] =>
    opts.getOptions ? opts.getOptions() : defaultPopupItems(listbox, "option");

  function setExpanded(expanded: boolean) {
    opened = expanded;
    if (input) {
      input.setAttribute("aria-expanded", expanded ? "true" : "false");
    }
    syncExpanded();
  }

  function setActiveOption(option: HTMLElement | null) {
    const all = collectOptions();
    for (const el of all) {
      el.setAttribute("role", "option");
      el.setAttribute("aria-selected", el === option ? "true" : "false");
    }
    if (option) {
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "true");
      if (input) {
        const optId = ensureId(option, optionIdPrefix);
        input.setAttribute("aria-activedescendant", optId);
      }
    } else if (input) {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function syncOptions(activeIndex?: number): HTMLElement[] {
    const all = collectOptions();
    const enabled: HTMLElement[] = [];
    for (const option of all) {
      option.setAttribute("role", "option");
      if (option.getAttribute("aria-selected") === null) {
        option.setAttribute("aria-selected", "false");
      }
      if (input) {
        ensureId(option, optionIdPrefix);
        if (isEnabledPopupItem(option)) {
          enabled.push(option);
        }
      } else if (isEnabledPopupItem(option)) {
        enabled.push(option);
      } else {
        option.setAttribute("tabindex", "-1");
        option.tabIndex = -1;
      }
    }

    if (input) {
      if (activeIndex !== undefined) {
        const target =
          activeIndex >= 0 && activeIndex < enabled.length
            ? enabled[activeIndex]
            : null;
        setActiveOption(target);
      } else {
        const selected =
          enabled.find((el) => el.getAttribute("aria-selected") === "true") ??
          null;
        if (selected) {
          input.setAttribute(
            "aria-activedescendant",
            ensureId(selected, optionIdPrefix),
          );
        } else {
          input.removeAttribute("aria-activedescendant");
        }
      }
      return enabled;
    }

    if (enabled.length > 0) {
      const selectedIdx = enabled.findIndex(
        (el) => el.getAttribute("aria-selected") === "true",
      );
      const idx =
        activeIndex !== undefined &&
        activeIndex >= 0 &&
        activeIndex < enabled.length
          ? activeIndex
          : Math.max(selectedIdx, 0);
      setRovingTabindex(enabled, idx);
    }
    return enabled;
  }

  function focusAt(options: HTMLElement[], index: number) {
    if (options.length === 0) return;
    const targetIndex =
      ((index % options.length) + options.length) % options.length;
    setRovingTabindex(options, targetIndex);
    options[targetIndex].focus();
  }

  function syncExpanded() {
    for (const tr of triggers) {
      tr.setAttribute(
        "aria-expanded",
        opened && tr === activeTrigger ? "true" : "false",
      );
    }
  }

  const onListboxKeyDown = (e: KeyboardEvent) => {
    if (!opened) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    if (e.key === "Tab") {
      close(false);
      return;
    }
    if (
      e.key !== "ArrowDown" &&
      e.key !== "ArrowUp" &&
      e.key !== "Home" &&
      e.key !== "End"
    ) {
      return;
    }
    const options = syncOptions();
    if (options.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const active = document.activeElement as HTMLElement | null;
    const current = active ? options.indexOf(active) : -1;
    if (e.key === "Home") {
      focusAt(options, 0);
    } else if (e.key === "End") {
      focusAt(options, options.length - 1);
    } else if (e.key === "ArrowDown") {
      focusAt(options, current === -1 ? 0 : current + 1);
    } else if (e.key === "ArrowUp") {
      focusAt(options, current === -1 ? options.length - 1 : current - 1);
    }
  };

  const onDocPointerDown = (e: Event) => {
    if (!opened || !opts.closeOnOutsidePointer) return;
    const target = e.target as Node | null;
    if (
      target &&
      (listbox.contains(target) || triggers.some((tr) => tr.contains(target)))
    ) {
      return;
    }
    close(false);
  };

  const onDocKeyDown = (e: KeyboardEvent) => {
    if (!opened) return;
    const target = e.target as Node | null;
    if (target && listbox.contains(target)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab") {
      close(false);
    }
  };

  function attachDocListeners() {
    if (docListenersAttached) return;
    docListenersAttached = true;
    if (opts.closeOnOutsidePointer) {
      document.addEventListener?.("pointerdown", onDocPointerDown, true);
    }
    document.addEventListener?.("keydown", onDocKeyDown, true);
  }

  function detachDocListeners() {
    if (!docListenersAttached) return;
    docListenersAttached = false;
    if (opts.closeOnOutsidePointer) {
      document.removeEventListener?.("pointerdown", onDocPointerDown, true);
    }
    document.removeEventListener?.("keydown", onDocKeyDown, true);
  }

  function setLabel(label: string) {
    listbox.setAttribute("aria-label", label);
  }

  function open(openOpts: ListboxOpenOptions = {}) {
    if (openOpts.trigger) {
      activeTrigger = openOpts.trigger;
      if (!triggers.includes(openOpts.trigger)) {
        triggers.push(openOpts.trigger);
        openOpts.trigger.setAttribute("aria-haspopup", "listbox");
        openOpts.trigger.setAttribute("aria-controls", listboxId);
      }
    } else if (!activeTrigger && triggers.length > 0) {
      activeTrigger = triggers[0];
    }
    if (openOpts.label) setLabel(openOpts.label);
    opened = true;
    syncExpanded();
    const options = syncOptions();
    attachDocListeners();
    if (openOpts.focus !== false && options.length > 0) {
      const selectedIdx = options.findIndex(
        (el) => el.getAttribute("aria-selected") === "true",
      );
      focusAt(options, Math.max(selectedIdx, 0));
    }
  }

  function close(restoreFocus = false) {
    detachDocListeners();
    const triggerToFocus = restoreFocus ? activeTrigger : null;
    if (!opened) {
      syncExpanded();
      return;
    }
    opened = false;
    syncExpanded();
    opts.onClose?.(restoreFocus);
    triggerToFocus?.focus();
  }

  if (!input) {
    listbox.addEventListener("keydown", onListboxKeyDown);
  }

  return {
    open,
    close,
    isOpen: () => opened,
    setLabel,
    setExpanded,
    setActiveOption,
    syncOptions,
    destroy() {
      close(false);
      if (input) {
        input.removeAttribute("aria-activedescendant");
      } else {
        listbox.removeEventListener?.("keydown", onListboxKeyDown);
      }
    },
  };
}

/**
 * Renders visually hidden text for assistive technology (`<span class="sr-only">`).
 * Uses `h()` so live `Msg` translations update automatically on language switch.
 */
export function srOnly(text: string | Msg): HTMLSpanElement {
  return h("span", { class: "sr-only", text });
}

export interface StatusBadgeOptions {
  /** Accessible label announced by screen readers via `.sr-only`. */
  label: string | Msg;
  /** Optional CSS class(es) applied to the outer `<span>`. */
  class?: string;
  /** Optional visible glyph or abbreviated value, wrapped in `aria-hidden="true"`. */
  visual?: string | Msg;
  /** Optional native tooltip (`title` attribute) for pointer hover. */
  title?: string | Msg;
}

/**
 * Renders a non-interactive inline status indicator without prohibited
 * `aria-label` on a roleless `<span>` (WCAG 2.2 SC 4.1.2, G108; avoids F59).
 */
export function statusBadge(opts: StatusBadgeOptions): HTMLSpanElement {
  const attrs: Attrs = {};
  if (opts.class) attrs.class = opts.class;
  if (opts.title !== undefined) attrs.title = opts.title;
  const children: Child[] = [];
  if (opts.visual !== undefined && opts.visual !== "") {
    children.push(h("span", { "aria-hidden": "true", text: opts.visual }));
  }
  children.push(srOnly(opts.label));
  return h("span", attrs, ...children);
}

/**
 * Marks an interactive button or switch control as busy without setting native
 * `.disabled`, so keyboard focus remains on the control across synchronous
 * redraws and screen readers announce the busy/unavailable state
 * (WCAG 2.2 SC 2.4.3, SC 3.2.2).
 */
export function setBusyButtonState(el: HTMLElement, busy: boolean): void {
  if (busy) {
    el.setAttribute("aria-busy", "true");
    el.setAttribute("aria-disabled", "true");
  } else {
    el.removeAttribute("aria-busy");
    el.removeAttribute("aria-disabled");
  }
}
