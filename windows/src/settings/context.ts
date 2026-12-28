// Shared state, save serialization, and lifecycle/IPC slots for the Notch
// settings pages. Kept dependency-free of the page modules so each Notch tab
// loads lazily without circular imports.

import { Bridge, type OrcaState, type ShortcutsReport } from "../core/bridge";
import { alertBanner } from "../core/live-region";
import { userErrorText } from "../core/user-error";
import { MAX_DECLARED } from "../core/pills";
import { DEFAULT_SETTINGS, type Settings } from "../core/state";
import type { PageId } from "../hub/shell";
import {
  resolveLanguage,
  setLanguage,
  systemLanguages,
  t,
} from "../i18n/runtime";
import { h } from "../views/dom";
import { closeColorPalette } from "./colors";
import { setSwitch } from "./parts";

/** Where secrets.rs keeps the keys on this OS. */
export const KEY_STORE = navigator.userAgent.includes("Windows")
  ? "Windows Credential Manager"
  : "Secret Service (GNOME Keyring, KWallet)";

export const MAX_ACTIVE = MAX_DECLARED;

export const windowRoot =
  typeof document !== "undefined" &&
  typeof document.getElementById === "function"
    ? document.getElementById("hub")
    : null;

export interface ShortcutsListener {
  report(fresh: ShortcutsReport): void;
  settingsChanged(): void;
}

export const settingsState = {
  settings: { ...DEFAULT_SETTINGS } as Settings,
  lastSavedSettings: structuredClone(DEFAULT_SETTINGS) as Settings,
  version: "",
  /** Where the Notch page being shown draws its sections. */
  root: (windowRoot ??
    (typeof document !== "undefined" ? document.body : null)) as HTMLElement,
  /** The Notch page being shown. */
  notchPage: "general" as PageId,
  /** Everything that shows the declared pills, redrawn when any of them changes. */
  declaredViews: [] as (() => void)[],
  pageCleanups: [] as (() => void)[],
  localRedraw: null as (() => void) | null,
  generalSync: null as (() => void) | null,
  /** The shortcuts section on screen, told about the events listened to once in main. */
  shortcutsListener: null as ShortcutsListener | null,
  /** Navigates the hosting Hub window to a given page (e.g. onboarding). */
  navigateHub: null as ((page: PageId) => void) | null,
};

let saveSeq = 0;
let saveChain: Promise<void> = Promise.resolve();
let saveErrorText: string | null = null;
let saveErrorBannerEl: HTMLElement | null = null;
let renderCallback: (() => Promise<void>) | null = null;

export function setRenderCallback(fn: () => Promise<void>) {
  renderCallback = fn;
}

export function clearSaveError() {
  saveErrorText = null;
  if (saveErrorBannerEl) {
    saveErrorBannerEl.remove();
    saveErrorBannerEl = null;
  }
}

export function mountSaveErrorBanner(container: HTMLElement) {
  if (saveErrorBannerEl) {
    saveErrorBannerEl.remove();
    saveErrorBannerEl = null;
  }
  if (!saveErrorText) return;
  const dismissBtn = h("button", {
    type: "button",
    text: t("Dismiss"),
    onclick: () => clearSaveError(),
  });
  const banner = alertBanner(
    { class: "notice err save-error-banner" },
    h("span", { text: saveErrorText }),
    dismissBtn,
  );
  saveErrorBannerEl = banner;
  container.prepend(banner);
}

export function runPageCleanups() {
  closeColorPalette();
  for (const cleanup of settingsState.pageCleanups.splice(0)) cleanup();
}

export function resetPageSlots() {
  settingsState.declaredViews.length = 0;
  settingsState.localRedraw = null;
  settingsState.shortcutsListener = null;
  settingsState.generalSync = null;
}

export function declaredChanged() {
  for (const redraw of settingsState.declaredViews) redraw();
  void save();
}

export async function save() {
  const seq = ++saveSeq;
  const snapshot = structuredClone(settingsState.settings);
  clearSaveError();
  const run = saveChain.then(async () => {
    try {
      await Bridge.saveSettings(snapshot);
      settingsState.lastSavedSettings = structuredClone(snapshot);
    } catch (err) {
      if (seq !== saveSeq) return;
      settingsState.settings = structuredClone(settingsState.lastSavedSettings);
      saveErrorText = userErrorText(
        err,
        "Não foi possível salvar as configurações.",
        { context: "settings.save" },
      );
      settingsState.shortcutsListener?.settingsChanged();
      settingsState.generalSync?.();
      for (const redraw of settingsState.declaredViews) redraw();
      settingsState.localRedraw?.();
      if (settingsState.root && renderCallback) {
        await renderCallback();
      }
    }
  });
  saveChain = run.catch(() => {});
  return run;
}

/** Test-only hook to configure settings state and root container in unit tests. */
export function configureSettingsForTest(opts: {
  initial?: Partial<Settings>;
  container?: HTMLElement;
  page?: PageId;
}): { getSettings: () => Settings } {
  clearSaveError();
  saveSeq = 0;
  saveChain = Promise.resolve();
  settingsState.settings = { ...DEFAULT_SETTINGS, ...(opts.initial ?? {}) };
  settingsState.lastSavedSettings = structuredClone(settingsState.settings);
  if (opts.container) settingsState.root = opts.container;
  if (opts.page) settingsState.notchPage = opts.page;
  return { getSettings: () => settingsState.settings };
}

/** A colour was picked for a pill's Mochi (see ./colors.ts): the island follows. */
export function pickColor(next: Record<string, string>) {
  settingsState.settings.pillColors = next;
  void save();
}

export function toggle(
  on: boolean,
  onChange: (v: boolean) => void,
  label?: string,
): HTMLElement {
  const el = h("button", {
    type: "button",
    role: "switch",
    class: on ? "switch on" : "switch",
    "aria-checked": on,
    ...(label ? { "aria-label": label } : {}),
  });
  el.addEventListener("click", () => {
    const next = !el.classList.contains("on");
    setSwitch(el, next);
    onChange(next);
  });
  return el;
}

/**
 * Shows the language Settings asks for. A change redraws the window in place,
 * where it was scrolled to: nothing reloads, nothing is written.
 */
export function applyLanguage() {
  setLanguage(
    resolveLanguage(settingsState.settings.language, systemLanguages()),
  );
}

/**
 * Orca answers through its command line, which takes seconds: the page is drawn
 * with `placeholder` in place, and the answer takes its place when it arrives.
 */
export function whenOrcaAnswers(
  asked: Promise<OrcaState | null>,
  placeholder: HTMLElement,
  sections: (state: OrcaState | null) => HTMLElement[],
): HTMLElement {
  void asked.then((state) => placeholder.replaceWith(...sections(state)));
  return placeholder;
}
