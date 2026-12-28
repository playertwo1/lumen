// The Coucou window (settings.html): Flow dictation, the Notetaker and, under
// Notch, every setting of the island — the place where anything that writes to
// disk is confirmed. The window's frame and the Flow pages live in ../hub; the
// island's settings are drawn here, one lazily loaded Notch page at a time.

import "./settings.css";
import { Bridge, onEvent, type ShortcutsReport } from "../core/bridge";
import { ensureLiveRegions } from "../core/live-region";
import { sanitizeDeclared } from "../core/pills";
import type { Settings } from "../core/state";
import type { UpdateStatus } from "../core/update";
import { FLOW_PAGE_RENDERERS } from "../hub/pages";
import { type PageId, startHub } from "../hub/shell";
import scopedI18n from "virtual:i18n-scope/settings";
import {
  isRtl,
  onLanguageChange,
  PRODUCT_NAME,
  registerCatalog,
  t,
} from "../i18n/runtime";
import { redrawPreservingFocus } from "../views/a11y";
import { h } from "../views/dom";
import {
  applyLanguage,
  clearSaveError,
  configureSettingsForTest,
  mountSaveErrorBanner,
  resetPageSlots,
  runPageCleanups,
  save,
  setRenderCallback,
  settingsState,
  toggle,
  windowRoot,
} from "./context";
import { labeledRow, setSwitch } from "./parts";
import { notifyUpdatesListener } from "./update-slot";

registerCatalog(scopedI18n.strings);

export { configureSettingsForTest, labeledRow, save, setSwitch, toggle };

function cached<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    if (!pending) {
      pending = load().catch((err) => {
        pending = null;
        throw err;
      });
    }
    return pending;
  };
}

type NotchPageBuilder = (
  container: HTMLElement,
) => Promise<(() => HTMLElement[]) | null>;

function lazyNotch<T>(
  load: () => Promise<T>,
  pick: (mod: T) => NotchPageBuilder,
): NotchPageBuilder {
  const getMod = cached(load);
  return async (container) => {
    const mod = await getMod();
    if (settingsState.root !== container) return null;
    return await pick(mod)(container);
  };
}

const NOTCH_PAGE_BUILDERS: Partial<Record<PageId, NotchPageBuilder>> = {
  general: lazyNotch(
    () => import("./page-general"),
    (m) => m.buildGeneralPage,
  ),
  pills: lazyNotch(
    () => import("./page-pills"),
    (m) => m.buildPillsPage,
  ),
  agents: lazyNotch(
    () => import("./page-agents"),
    (m) => m.buildAgentsPage,
  ),
  chat: lazyNotch(
    () => import("./page-chat"),
    (m) => m.buildChatPage,
  ),
  integrations: lazyNotch(
    () => import("./page-integrations"),
    (m) => m.buildIntegrationsPage,
  ),
  phone: lazyNotch(
    () => import("./phone"),
    (m) => async (container) => {
      if (settingsState.root !== container) return null;
      return () => [
        m.phoneSection(
          settingsState.settings.phoneLink ?? false,
          toggle,
          settingsState.settings,
        ),
      ];
    },
  ),
  shortcuts: lazyNotch(
    () => import("./page-shortcuts"),
    (m) => m.buildShortcutsPage,
  ),
};

let hub: {
  redraw(): void;
  current(): PageId;
  navigate(page: PageId): void;
} | null = null;

function applyDirection() {
  document.documentElement.dir = isRtl() ? "rtl" : "ltr";
  if (!hub) document.title = PRODUCT_NAME;
}

// ── Boot ──────────────────────────────────────────────────────────────────────

async function main() {
  if (!windowRoot) return;
  ensureLiveRegions();
  const boot = await Bridge.boot();
  if (boot) {
    settingsState.settings = { ...settingsState.settings, ...boot.settings };
    settingsState.lastSavedSettings = structuredClone(settingsState.settings);
    settingsState.version = boot.version;
  }
  applyLanguage();
  applyDirection();
  hub = await startHub(windowRoot, {
    version: settingsState.version,
    flowPages: FLOW_PAGE_RENDERERS,
    renderNotch,
    getShortcutBindings: () => settingsState.settings.shortcuts,
  });
  settingsState.navigateHub = (page) => hub?.navigate(page);
  onLanguageChange(() => {
    applyDirection();
    hub?.redraw();
  });

  void onEvent<ShortcutsReport>("shortcuts-status", (fresh) =>
    settingsState.shortcutsListener?.report(fresh),
  );
  void onEvent<UpdateStatus>("update-status", (fresh) =>
    notifyUpdatesListener(fresh),
  );
  void onEvent<Settings>("settings-changed", (s) => {
    const before = `${settingsState.settings.chatProvider}|${settingsState.settings.ollamaUrl}|${settingsState.settings.lmstudioUrl}|${settingsState.settings.customUrl}`;
    settingsState.settings = { ...settingsState.settings, ...s };
    settingsState.lastSavedSettings = structuredClone(settingsState.settings);
    settingsState.shortcutsListener?.settingsChanged();
    settingsState.generalSync?.();
    for (const redraw of settingsState.declaredViews) redraw();
    const after = `${settingsState.settings.chatProvider}|${settingsState.settings.ollamaUrl}|${settingsState.settings.lmstudioUrl}|${settingsState.settings.customUrl}`;
    if (before !== after) settingsState.localRedraw?.();
    applyLanguage();
  });
}

/** Renders a Notch settings page into `container`. Exported for unit tests. */
export async function renderNotch(
  page: PageId,
  container: HTMLElement,
): Promise<() => void> {
  if (page !== settingsState.notchPage) clearSaveError();
  settingsState.notchPage = page;
  settingsState.root = container;
  await render();
  return () => {
    if (settingsState.root === container) runPageCleanups();
  };
}

/** Reads what the sections of the Notch page show and draws them. */
async function render() {
  const page = settingsState.notchPage;
  const container = settingsState.root;

  // A main pill this build can run, and no pill declared twice.
  settingsState.settings = {
    ...settingsState.settings,
    ...sanitizeDeclared(settingsState.settings),
  };
  settingsState.lastSavedSettings = structuredClone(settingsState.settings);

  let buildSections: () => HTMLElement[] = () => [];
  const builder = NOTCH_PAGE_BUILDERS[page];
  if (builder) {
    const built = await builder(container);
    if (!built || settingsState.root !== container) return;
    buildSections = built;
  }

  runPageCleanups();
  resetPageSlots();
  redrawPreservingFocus(settingsState.root, () => {
    settingsState.root.append(...buildSections());
    if (page === "general") {
      settingsState.root.append(
        h("div", {
          class: "hint",
          text: t(
            "No telemetry. Network requests only go to the services you configure yourself.",
          ),
        }),
      );
    }
    mountSaveErrorBanner(settingsState.root);
  });
}

setRenderCallback(render);

if (windowRoot) void main();
