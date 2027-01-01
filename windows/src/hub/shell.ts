// The Coucou window: a sidebar with the pages grouped by what the owner does
// with them (SIDEBAR_GROUPS), and the page on the right, under its coloured
// band. Port of FlowHub.swift.

import "./hub.css";
import { h, clear, describeControl, scrollableRegion } from "../views/dom";
import {
  createModalHost,
  isBlockedByOpenOverlay,
  setSubtreeActive,
} from "../views/a11y";
import {
  announce,
  ensureLiveRegions,
  liveBannerSlot,
} from "../core/live-region";
import { scrollIntoViewRespectingMotion } from "../core/motion";
import {
  LUMEN_WINDOWS,
  PRODUCT_NAME,
  language,
  t,
  tl,
  onLanguageChange,
} from "../i18n/runtime";
import { Bridge, onEvent, type PhoneLinkStatus } from "../core/bridge";
import type { Bindings } from "../core/shortcuts";
import {
  FlowBridge,
  type FlowPrefs,
  type FlowStatus,
  type ModelsStatus,
  dictationModel,
  flowKeyId,
} from "../core/flow";
import {
  hero,
  liveMochi,
  setScreenLocked,
  setVoiceLevel,
  setWindowShown,
} from "./hero";
import { focusDictationTestBox } from "./mic-sandbox";
import {
  button,
  errorState,
  decorativeCanvas,
  icon,
  keyLabel,
  loadingState,
} from "./ui";
import type { PageSearchDescriptor } from "./search";
import {
  fetchSidebarCounts,
  groupCounterTotal,
  type SidebarCounts,
} from "./counters";
import { ActionCardsBridge } from "../core/action-cards";
import { shouldAutoRouteToOnboarding } from "./onboarding-state";

type PaletteModules = {
  createCommandIndex: typeof import("./command-index").createCommandIndex;
  createCommandPalette: typeof import("./command-palette").createCommandPalette;
};
type CommandPaletteHandle = ReturnType<PaletteModules["createCommandPalette"]>;

let paletteModsLoaded: PaletteModules | null = null;
let paletteModsPending: Promise<PaletteModules> | null = null;

function loadPaletteModules(): Promise<PaletteModules> {
  if (paletteModsLoaded) return Promise.resolve(paletteModsLoaded);
  if (!paletteModsPending) {
    paletteModsPending = Promise.all([
      import("./command-index"),
      import("./command-palette"),
    ])
      .then(([indexMod, paletteMod]) => {
        paletteModsLoaded = {
          createCommandIndex: indexMod.createCommandIndex,
          createCommandPalette: paletteMod.createCommandPalette,
        };
        return paletteModsLoaded;
      })
      .catch((err) => {
        paletteModsPending = null;
        throw err;
      });
  }
  return paletteModsPending;
}

/** How long a page may take before the one left behind gives way to a loading card. */
const PAGE_LOADING_DELAY_MS = 150;

export type PageId =
  | "dictation"
  | "notes"
  | "tasks"
  | "insights"
  | "dictionary"
  | "snippets"
  | "styles"
  | "flowsettings"
  | "personagens"
  | "general"
  | "pills"
  | "agents"
  | "chat"
  | "voice"
  | "integrations"
  | "phone"
  | "shortcuts"
  | "clima"
  | "mailOverview"
  | "mailRules"
  | "mailBanned"
  | "mailVIP"
  | "actionCards"
  | "kanban"
  | "agenda"
  | "avisos"
  | "onboarding";

interface PageDef {
  id: PageId;
  icon: string;
  title: () => string;
  /** The band's line; none for pages that draw their own band. */
  subtitle?: () => string;
}

export const FLOW_PAGES: PageDef[] = [
  { id: "dictation", icon: "mic", title: () => t("Dictation") },
  {
    id: "notes",
    icon: "record",
    title: () => (LUMEN_WINDOWS ? "Anotador" : t("Notetaker")),
  },
  { id: "tasks", icon: "check", title: () => "Tarefas" },
  { id: "insights", icon: "chart", title: () => t("Statistics") },
  { id: "dictionary", icon: "book", title: () => t("Dictionary") },
  { id: "snippets", icon: "bolt", title: () => t("Snippets") },
  { id: "styles", icon: "text", title: () => t("Styles") },
  { id: "flowsettings", icon: "sliders", title: () => t("Dictation settings") },
  { id: "personagens", icon: "sparkle", title: () => "Personagens" },
];

export const NOTCH_PAGES: PageDef[] = [
  {
    id: "general",
    icon: "gear",
    title: () => t("General"),
    subtitle: () => t("Mochi, his sounds and how the island behaves."),
  },
  {
    id: "pills",
    icon: "grid",
    title: () => t("Active pills"),
    subtitle: () =>
      t("The pills shown in the island, their order and their colours."),
  },
  {
    id: "agents",
    icon: "terminal",
    title: () => t("Agents"),
    subtitle: () => t("Claude Code, Codex and the other agents Mochi follows."),
  },
  {
    id: "chat",
    icon: "chat",
    title: () => t("Chat"),
    subtitle: () => t("The AI of the island's chat, with your own keys."),
  },
  { id: "voice", icon: "wave", title: () => t("Voice") },
  {
    id: "integrations",
    icon: "puzzle",
    title: () => t("Integrations"),
    subtitle: () => t("Stripe, GitHub, Vercel, Notion and the rest."),
  },
  {
    id: "phone",
    icon: "phone",
    title: () => t("Android phone"),
    subtitle: () =>
      t(
        "Your agents and their approvals on your Android phone, over your Wi-Fi.",
      ),
  },
  {
    id: "shortcuts",
    icon: "keyboard",
    title: () => t("Shortcuts"),
    subtitle: () => t("The keys that open the island and its actions."),
  },
  { id: "clima", icon: "sun", title: () => "Clima" },
];

/** Mail (classic Outlook): Windows only, Linux has no Outlook. */
export const MAIL_PAGES: PageDef[] = [
  { id: "mailOverview", icon: "tray", title: () => t("Overview") },
  { id: "mailRules", icon: "filter", title: () => t("Rules") },
  { id: "mailBanned", icon: "nosign", title: () => t("Banned words") },
  { id: "mailVIP", icon: "star", title: () => t("VIP") },
];

/** Piloto dos cartões de ação (OpenBot 01): só entra no menu com a flag ligada no Rust (padrão: desligada). */
export const PILOT_PAGES: PageDef[] = [
  { id: "actionCards", icon: "bolt", title: () => "Cartões de ação" },
];

/** O ajudante de mensagens (etapa J): o quadro das conversas que esperam o dono. Só Windows, como o Mail. */
export const ASSISTANT_PAGES: PageDef[] = [
  { id: "kanban", icon: "columns", title: () => t("Conversation board") },
  { id: "agenda", icon: "calendar", title: () => t("Agenda") },
  { id: "avisos", icon: "bell", title: () => t("Notices") },
];

/** Dedicated first-run onboarding guide (routed on clean profiles and reopenable anytime). */
export const ONBOARDING_PAGES: PageDef[] = [
  { id: "onboarding", icon: "star", title: () => "Primeiros passos" },
];

const ALL = [
  ...FLOW_PAGES,
  ...NOTCH_PAGES,
  ...MAIL_PAGES,
  ...ASSISTANT_PAGES,
  ...PILOT_PAGES,
  ...ONBOARDING_PAGES,
];

export type PrimaryNavId =
  | "hoje"
  | "whatsapp"
  | "email"
  | "personas"
  | "lembretes"
  | "agenda"
  | "tempo"
  | "ditado"
  | "agentes"
  | "github"
  | "actionCards"
  | "ajustes";

export interface PrimaryNavItem {
  id: PrimaryNavId;
  icon: string;
  label: () => string;
  /** Default PageId opened when this sidebar entry is clicked. */
  page: PageId;
  /** PageIds that keep this sidebar entry highlighted (and display its subnav tabs). */
  matches: PageId[];
  /** PageIds whose pending counters roll up into this nav entry badge. */
  counterPages?: PageId[];
  /** Secondary tabs shown inside the panel header when navigating this section. */
  subpages?: { id: PageId; label: () => string }[];
  /** True when this entry only appears with the pilot flag enabled. */
  pilotOnly?: boolean;
}

/**
 * Navegação lateral enxuta do Lumen reduzido (espelha `docs/referencia-app/telas.js` NAV).
 * Cada grupo é separado por um respiro (`hub-nav-gap`). As subpáginas continuam
 * acessíveis pelas abas secundárias (`.hub-subnav`), pela busca (`Ctrl+K`) e por deep link.
 */
export const PRIMARY_NAV_SECTIONS: PrimaryNavItem[][] = [
  [
    {
      id: "hoje",
      icon: "home",
      label: () => "Hoje",
      page: "kanban",
      matches: ["kanban", "avisos"],
      counterPages: ["avisos"],
      subpages: [
        { id: "kanban", label: () => "Hoje" },
        { id: "avisos", label: () => t("Notices") },
      ],
    },
  ],
  [
    {
      id: "whatsapp",
      icon: "chat",
      label: () => "WhatsApp",
      page: "kanban",
      matches: [],
      counterPages: ["kanban"],
    },
    {
      id: "email",
      icon: "tray",
      label: () => t("E-mail"),
      page: "mailOverview",
      matches: ["mailOverview", "mailRules", "mailBanned", "mailVIP"],
      counterPages: ["mailOverview"],
      subpages: [
        { id: "mailOverview", label: () => t("Overview") },
        { id: "mailRules", label: () => t("Rules") },
        { id: "mailBanned", label: () => t("Banned words") },
        { id: "mailVIP", label: () => t("VIP") },
      ],
    },
    {
      id: "personas",
      icon: "people",
      label: () => "Personas",
      page: "notes",
      matches: ["notes", "personagens"],
      subpages: [
        {
          id: "notes",
          label: () => (LUMEN_WINDOWS ? "Notas" : t("Notetaker")),
        },
        { id: "personagens", label: () => "Elenco" },
      ],
    },
  ],
  [
    {
      id: "lembretes",
      icon: "checkCircle",
      label: () => "Lembretes",
      page: "tasks",
      matches: ["tasks"],
      counterPages: ["tasks"],
    },
    {
      id: "agenda",
      icon: "calendar",
      label: () => t("Agenda"),
      page: "agenda",
      matches: ["agenda"],
    },
    {
      id: "tempo",
      icon: "sun",
      label: () => "Tempo",
      page: "clima",
      matches: ["clima"],
    },
  ],
  [
    {
      id: "ditado",
      icon: "mic",
      label: () => t("Dictation"),
      page: "dictation",
      matches: [
        "dictation",
        "voice",
        "dictionary",
        "snippets",
        "styles",
        "insights",
        "flowsettings",
      ],
      subpages: [
        { id: "dictation", label: () => t("Dictation") },
        { id: "dictionary", label: () => t("Dictionary") },
        { id: "snippets", label: () => t("Snippets") },
        { id: "styles", label: () => t("Styles") },
        { id: "insights", label: () => t("Statistics") },
        { id: "voice", label: () => t("Voice") },
        { id: "flowsettings", label: () => t("Dictation settings") },
      ],
    },
    {
      id: "agentes",
      icon: "bot",
      label: () => t("Agents"),
      page: "agents",
      matches: ["agents", "chat"],
      counterPages: ["agents"],
      subpages: [
        { id: "agents", label: () => t("Agents") },
        { id: "chat", label: () => t("Chat") },
      ],
    },
    {
      id: "github",
      icon: "branch",
      label: () => "GitHub",
      page: "integrations",
      matches: ["integrations"],
    },
  ],
  [
    {
      id: "actionCards",
      icon: "bolt",
      label: () => "Cartões de ação",
      page: "actionCards",
      matches: ["actionCards"],
      pilotOnly: true,
    },
  ],
];

export const FOOTER_NAV_ITEM: PrimaryNavItem = {
  id: "ajustes",
  icon: "gear",
  label: () => "Ajustes",
  page: "general",
  matches: ["general", "pills", "shortcuts", "phone", "onboarding"],
  subpages: [
    { id: "general", label: () => t("General") },
    { id: "pills", label: () => t("Active pills") },
    { id: "shortcuts", label: () => t("Shortcuts") },
    { id: "phone", label: () => t("Android phone") },
    { id: "onboarding", label: () => "Primeiros passos" },
  ],
};

export const PRIMARY_NAV: PrimaryNavItem[] = [
  ...PRIMARY_NAV_SECTIONS.flat(),
  FOOTER_NAV_ITEM,
];

const PHONE_SYNC_POLL_MS = 5000;

export interface PhoneSyncIndicatorState {
  dotClass: string;
  label: string;
}

const RELAY_ERROR_STATES = new Set([
  "accessRefused",
  "unreachable",
  "roomTaken",
  "tooMany",
]);

/** Maps live `Bridge.phoneLinkStatus()` state to the sidebar dot class and short label. */
export function resolvePhoneSyncIndicator(
  status: PhoneLinkStatus | null | undefined,
): PhoneSyncIndicatorState {
  if (!status) {
    return {
      dotClass: "hub-sync-dot is-error",
      label: "Celular indisponível",
    };
  }
  if (typeof status.error === "string" && status.error.trim() !== "") {
    return {
      dotClass: "hub-sync-dot is-error",
      label: "Erro no celular",
    };
  }
  if (!status.enabled && !status.running) {
    return {
      dotClass: "hub-sync-dot is-off",
      label: "Celular desligado",
    };
  }
  if (status.clients > 0 || status.relayState === "linked") {
    return {
      dotClass: "hub-sync-dot",
      label: "Celular sincronizado",
    };
  }
  if (RELAY_ERROR_STATES.has(status.relayState)) {
    return {
      dotClass: "hub-sync-dot is-error",
      label: "Erro no celular",
    };
  }
  if (
    status.running ||
    status.enabled ||
    status.relayState === "connecting" ||
    status.relayState === "waiting"
  ) {
    return {
      dotClass: "hub-sync-dot is-syncing",
      label: "Aguardando celular",
    };
  }
  return {
    dotClass: "hub-sync-dot is-off",
    label: "Celular desligado",
  };
}

function navItemForPage(
  page: PageId,
  preferredNavId?: PrimaryNavId,
): PrimaryNavItem | undefined {
  if (preferredNavId) {
    const preferred = PRIMARY_NAV.find(
      (item) =>
        item.id === preferredNavId &&
        (item.page === page || item.matches.includes(page)),
    );
    if (preferred) return preferred;
  }
  return PRIMARY_NAV.find((item) => item.matches.includes(page));
}

/**
 * Compatibilidade de busca e deep links: mantém todas as páginas agrupadas
 * para `visibleSearchPages`, command palette e testes de cobertura de rotas.
 */
export const SIDEBAR_GROUPS: {
  id: string;
  title: () => string;
  pages: PageId[];
}[] = [
  {
    id: "day",
    title: () => t("My day"),
    pages: ["kanban", "avisos", "agenda", "tasks", "notes"],
  },
  {
    id: "mail",
    title: () => t("E-mail"),
    pages: ["mailOverview", "mailRules", "mailBanned", "mailVIP"],
  },
  {
    id: "voice",
    title: () => t("Voice and dictation"),
    pages: [
      "dictation",
      "voice",
      "dictionary",
      "snippets",
      "styles",
      "insights",
      "flowsettings",
    ],
  },
  {
    id: "connections",
    title: () => t("Agents and connections"),
    pages: ["agents", "chat", "integrations", "phone"],
  },
  {
    id: "island",
    title: () => t("Island"),
    pages: ["general", "personagens", "pills", "shortcuts", "clima"],
  },
  // Only with the pilot's flag on.
  { id: "pilot", title: () => "Piloto", pages: ["actionCards"] },
];

const ALL_BY_ID = new Map<PageId, PageDef>(ALL.map((p) => [p.id, p]));
const PILOT_PAGE_IDS = new Set<PageId>(PILOT_PAGES.map((p) => p.id));

/**
 * Derives live top-level page descriptors for sidebar search directly from ALL and SIDEBAR_GROUPS,
 * filtered to the pages available on the current pilot configuration.
 */
const visibleSearchPagesCache = new Map<string, PageSearchDescriptor[]>();

export function visibleSearchPages(
  _platform: "windows" = "windows",
  pilotOn = false,
): PageSearchDescriptor[] {
  const cacheKey = `${pilotOn}:${language()}`;
  const cached = visibleSearchPagesCache.get(cacheKey);
  if (cached) return cached;

  const out: PageSearchDescriptor[] = [];
  for (const group of SIDEBAR_GROUPS) {
    const pages = group.pages.filter(
      (id) => pilotOn || !PILOT_PAGE_IDS.has(id),
    );
    if (pages.length === 0) continue;
    const groupTitle = group.title();
    for (const id of pages) {
      const def = ALL_BY_ID.get(id);
      if (!def) continue;
      out.push({
        id: def.id,
        title: def.title(),
        subtitle: def.subtitle?.(),
        groupTitle,
      });
    }
  }
  visibleSearchPagesCache.set(cacheKey, out);
  return out;
}

/** Optional record/action target passed when deep-linking to a Hub page. */
export interface HubNavigationTarget {
  taskId?: string;
  captureText?: string;
  noteId?: string;
  cardId?: string;
  promiseId?: string;
  proposalId?: string;
  expandSetup?: boolean;
  focusTestBox?: boolean;
}

/** Options for `HubContext.setPrefs`. */
export interface SetPrefsOptions {
  /** Suppress the shared shell error toast (for callers with custom inline error surfaces). */
  silentToast?: boolean;
  /** Optional plain-language error message override for the shell toast. */
  errorMessage?: string;
  /**
   * When true, the caller rolls back its own controls in place so the shell
   * does not need to force a full-page resync on failure.
   */
  handledRollback?: boolean;
  /**
   * Optional callback invoked when the user retries a failed save from the
   * shell toast and the retried write succeeds while still on the same page.
   */
  onRetrySuccess?: () => void;
}

/** What a page gets to draw itself and reach the rest of the window. */
export interface HubContext {
  status: FlowStatus;
  navigate(page: PageId, target?: HubNavigationTarget): void;
  /** Consumes any one-shot deep-link target supplied when opening this page. */
  consumeNavigationTarget?: () => HubNavigationTarget | null;
  /** Reads the status again (prefs, models) and redraws the sidebar's line. */
  refresh(): Promise<FlowStatus>;
  /** Saves new preferences and keeps them as the window's. Resolves false on failure. */
  setPrefs(
    change: (p: FlowPrefs) => void,
    options?: SetPrefsOptions,
  ): Promise<boolean> | Promise<void>;
  /** The band of a page, its Mochis walking. */
  hero(
    page: PageId,
    title: string,
    subtitle: string | null,
    actions?: HTMLElement[],
    compact?: boolean,
  ): HTMLElement;
  /** Set by a page: called when the page is left. */
  onLeave?: () => void;
  /** Registers an additive cleanup callback for the current page render. */
  addCleanup?: (fn: () => void) => void;
  /** Set by a page: called right after the page container is mounted into the live DOM. */
  onMount?: () => void;
  /** Reads transient in-memory view state saved for a Hub page during this window's lifetime. */
  getPageState?<T>(page: PageId): T | undefined;
  /** Saves transient in-memory view state for a Hub page during this window's lifetime. */
  setPageState?<T>(page: PageId, state: T): void;
  /** Re-queries sidebar pending counters after a user resolves or updates an item. */
  refreshCounters?(): Promise<void>;
}

export type FlowPageRenderer = (
  container: HTMLElement,
  ctx: HubContext,
) => void | Promise<void>;

export interface HubOptions {
  version: string;
  flowPages: Partial<Record<PageId, FlowPageRenderer>>;
  /** Draws the island's settings for one of the Notch pages into `container`. */
  renderNotch(
    page: PageId,
    container: HTMLElement,
  ): Promise<void> | Promise<() => void>;
  /** Returns user-configured global shortcut bindings for displaying badges in the command palette. */
  getShortcutBindings?: () => Bindings | undefined;
}

const DEFAULT_STATUS: FlowStatus = {
  prefs: {
    enabled: false,
    key: "right_ctrl",
    keyCombo: [],
    edge: "bottom",
    pillOffset: 0.5,
    hidePill: false,
    mic: "",
    keepDays: 30,
    keepAudio: true,
    cleanup: false,
    cleanupEngine: "claude",
    defaultStyle: "natural",
    summaryEngine: "claude",
    openAtLaunch: true,
    voice: false,
    voiceOutput: "system",
    voiceGender: "female",
    voiceViaChat: false,
    muteOthers: true,
    oneTapHandsFree: false,
    speechModel: "whisper",
    commandButtons: null,
    livePreview: false,
    cancelKey: "Escape",
    keepDictatedCopied: false,
    commandMode: true,
  },
  models: {
    whisper: { state: "missing" },
    whisperMb: 1066,
  },
  keys: "ok",
  hasClaudeKey: false,
  mics: [],
  platform: "windows",
  autostarted: false,
};

let activeHubPaletteCleanup: (() => void) | null = null;

export async function startHub(root: HTMLElement, opts: HubOptions) {
  ensureLiveRegions();
  activeHubPaletteCleanup?.();
  activeHubPaletteCleanup = null;
  document.body.classList.add("hub-window");
  let introPlayed = false;
  const playLumenIntro = () => {
    if (!LUMEN_WINDOWS || introPlayed) return;
    introPlayed = true;
    const intro = document.createElement("div");
    intro.className = "lumen-intro";
    intro.setAttribute("aria-hidden", "true");
    const picture = document.createElement("picture");
    const still = document.createElement("source");
    still.media = "(prefers-reduced-motion: reduce)";
    still.srcset = "/lumen-crystal.png";
    const image = document.createElement("img");
    image.src = "/lumen-crystal.gif";
    image.alt = "";
    picture.append(still, image);
    intro.append(picture);
    document.body.append(intro);
    window.setTimeout(() => intro.remove(), 950);
  };
  // The window is created hidden and only shown and hidden afterwards: its
  // canvases animate only while it is on screen (#792).
  // Treat `null` from `FlowBridge.hubShown()` as visible so unit tests and
  // plain-browser previews continue to work.
  let hubVisible = true;
  let countersDirty = false;
  let countersInFlight: Promise<void> | null = null;
  let countersPendingTrailing = false;
  let onHubVisibleRefresh: (() => void) | null = null;
  let onHubHidden: (() => void) | null = null;
  await onEvent<boolean>("hub-visible", (shown) => {
    hubVisible = shown;
    setWindowShown(shown);
    if (shown) {
      playLumenIntro();
      onHubVisibleRefresh?.();
    } else {
      onHubHidden?.();
      if (countersPendingTrailing) {
        countersDirty = true;
        countersPendingTrailing = false;
      }
    }
  });
  await onEvent<boolean>("quiet-lock", setScreenLocked);
  // While you dictate: the loudest of the pill's bands.
  await onEvent<number[]>("flow-bands", (bands) =>
    setVoiceLevel(Math.max(0, ...bands)),
  );
  const shown = await FlowBridge.hubShown();
  if (shown !== null) {
    hubVisible = shown;
    setWindowShown(shown);
    if (shown) playLumenIntro();
  }
  let status: FlowStatus = (await FlowBridge.status()) ?? DEFAULT_STATUS;
  let current: PageId =
    opts.flowPages.onboarding && (await shouldAutoRouteToOnboarding())
      ? "onboarding"
      : "kanban";
  const pilotOn = await ActionCardsBridge.enabled();
  const items = new Map<PrimaryNavId, HTMLElement>();
  const itemCounts = new Map<PrimaryNavId, HTMLElement>();
  const labels = new Map<PrimaryNavId, HTMLElement>();
  const navOrder: PrimaryNavItem[] = [];
  const visiblePages = new Set<PageId>();
  const pageStates = new Map<PageId, unknown>();
  const pageScrollTop = new Map<PageId, number>();
  let hasMountedPage = false;
  let sidebarCounts: SidebarCounts = {};
  let countersRefreshToken = 0;
  let activeNavId: PrimaryNavId = "hoje";
  const subnavBar = h("nav", {
    class: "hub-subnav",
    "aria-label": "Subseções",
    hidden: true,
  });
  const syncDot = h("span", {
    class: "hub-sync-dot is-off",
    "aria-hidden": "true",
  });
  const syncLabel = h("span", {
    class: "hub-sync-text",
    text: "Celular desligado",
  });
  const syncIndicator = h(
    "button",
    {
      type: "button",
      class: "hub-sync-indicator",
      title: "Abrir ligação com o celular",
      onclick: () => {
        closeDrawer(false);
        void show("phone", undefined, { userInitiated: true });
      },
    },
    syncDot,
    syncLabel,
  );
  const statusLine = h("button", {
    type: "button",
    class: "hub-status",
  }) as HTMLButtonElement;
  let lastStatusText: string | null = null;
  const scroll = scrollableRegion(
    h("div", { class: "hub-scroll" }),
    "Conteúdo do Hub",
  );
  const mainPanel = h("main", {
    class: "hub-panel",
    id: "hub-main",
    tabindex: "-1",
  });
  let rendering = 0;
  let pendingTarget: HubNavigationTarget | null = null;

  const focusElement = (el: HTMLElement) => {
    if (
      el !== mainPanel &&
      !el.hasAttribute("tabindex") &&
      !/^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(el.tagName)
    ) {
      el.setAttribute("tabindex", "-1");
    }
    el.focus?.({ preventScroll: true });
  };

  function applySidebarCounts(counts: SidebarCounts) {
    sidebarCounts = counts;
    for (const nav of navOrder) {
      const countEl = itemCounts.get(nav.id);
      const itemEl = items.get(nav.id);
      if (!countEl || !itemEl) continue;
      const value = nav.counterPages
        ? groupCounterTotal(nav.counterPages, counts)
        : 0;
      if (value > 0) {
        countEl.textContent = String(value);
        countEl.hidden = false;
        countEl.removeAttribute("hidden");
        itemEl.setAttribute("aria-label", `${nav.label()} (${value})`);
      } else {
        countEl.textContent = "";
        countEl.hidden = true;
        countEl.setAttribute("hidden", "");
        itemEl.removeAttribute("aria-label");
      }
    }
  }

  async function runCountersRefresh(): Promise<void> {
    if (!hubVisible) {
      countersDirty = true;
      return;
    }
    countersDirty = false;
    const token = ++countersRefreshToken;
    const next = await fetchSidebarCounts(status.platform);
    if (token !== countersRefreshToken) return;
    applySidebarCounts(next);
  }

  function refreshCounters(): Promise<void> {
    if (!hubVisible) {
      countersDirty = true;
      return Promise.resolve();
    }
    if (countersInFlight) {
      countersPendingTrailing = true;
      return countersInFlight;
    }
    countersInFlight = (async () => {
      try {
        do {
          countersPendingTrailing = false;
          await runCountersRefresh();
        } while (countersPendingTrailing && hubVisible);
      } finally {
        if (countersPendingTrailing && !hubVisible) {
          countersDirty = true;
          countersPendingTrailing = false;
        }
        countersInFlight = null;
      }
    })();
    return countersInFlight;
  }

  interface NavigationScope {
    ctx: HubContext;
    mount(): void;
    dispose(): void;
  }

  let activeNavigation: NavigationScope | null = null;

  const DEFAULT_PREFS_TOAST_MESSAGE = "Não foi possível salvar a preferência.";
  const prefsToast = liveBannerSlot({
    class: "hub-prefs-toast",
    politeness: "assertive",
    hideWhenEmpty: true,
  });

  interface FailedPrefSave {
    change: (p: FlowPrefs) => void;
    options?: SetPrefsOptions;
    navigation: NavigationScope | null;
  }

  interface PrefsToastReturnFocus {
    el: HTMLElement | null;
    focusKey: string | null;
  }

  interface ClearPrefsToastOptions {
    restoreFocus?: boolean;
    preserveTrigger?: boolean;
  }

  let latestFailedPref: FailedPrefSave | null = null;
  let retryingFailedPref = false;
  let prefsToastReturnFocus: PrefsToastReturnFocus | null = null;

  const isElementConnected = (el: HTMLElement): boolean => {
    if (typeof el.isConnected === "boolean") return el.isConnected;
    return Boolean(
      typeof document !== "undefined" &&
        document.body &&
        document.body.contains(el),
    );
  };

  const isElementHiddenOrInert = (el: HTMLElement): boolean => {
    let cur: HTMLElement | null = el;
    while (cur) {
      if (
        cur.hidden ||
        cur.getAttribute("hidden") !== null ||
        cur.getAttribute("aria-hidden") === "true" ||
        (cur as { inert?: boolean }).inert ||
        cur.getAttribute("inert") !== null ||
        cur.style?.display === "none" ||
        cur.style?.visibility === "hidden"
      ) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  };

  const isRestorableFocusTarget = (
    el: HTMLElement | null | undefined,
  ): el is HTMLElement => {
    if (!el || (typeof document !== "undefined" && el === document.body)) {
      return false;
    }
    if (prefsToast.el.contains(el)) return false;
    if (!isElementConnected(el)) return false;
    if (
      Boolean((el as HTMLButtonElement).disabled) ||
      el.getAttribute("disabled") !== null
    ) {
      return false;
    }
    if (isElementHiddenOrInert(el)) return false;
    return typeof el.focus === "function";
  };

  const isFocusInsidePrefsToast = (): boolean => {
    const activeEl =
      typeof document !== "undefined"
        ? (document.activeElement as HTMLElement | null)
        : null;
    return Boolean(activeEl && prefsToast.el.contains(activeEl));
  };

  const capturePrefsToastTrigger = (): void => {
    if (prefsToastReturnFocus) return;
    const activeEl =
      typeof document !== "undefined"
        ? (document.activeElement as HTMLElement | null)
        : null;
    if (
      !activeEl ||
      activeEl === document.body ||
      prefsToast.el.contains(activeEl)
    ) {
      return;
    }
    prefsToastReturnFocus = {
      el: activeEl,
      focusKey: activeEl.getAttribute("data-focus-key"),
    };
  };

  const findHeadingFocusTarget = (): HTMLElement | null => {
    const headings = scroll.querySelectorAll("h1");
    for (const heading of Array.from(headings)) {
      const el = heading as HTMLElement;
      if (isRestorableFocusTarget(el)) return el;
    }
    return null;
  };

  const resolvePrefsToastFocusTarget = (
    trigger: PrefsToastReturnFocus | null,
  ): HTMLElement => {
    if (isRestorableFocusTarget(trigger?.el)) {
      return trigger.el;
    }
    if (trigger?.focusKey) {
      const byKey = scroll.querySelector(
        `[data-focus-key="${trigger.focusKey}"]`,
      ) as HTMLElement | null;
      if (isRestorableFocusTarget(byKey)) {
        return byKey;
      }
    }
    const heading = findHeadingFocusTarget();
    if (heading) {
      return heading;
    }
    return mainPanel;
  };

  const restorePrefsToastFocus = (
    trigger: PrefsToastReturnFocus | null,
  ): void => {
    focusElement(resolvePrefsToastFocusTarget(trigger));
  };

  const clearPrefsToast = (options: ClearPrefsToastOptions = {}) => {
    const activeEl =
      typeof document !== "undefined"
        ? (document.activeElement as HTMLElement | null)
        : null;
    const activeInsideToast = Boolean(
      activeEl && prefsToast.el.contains(activeEl),
    );
    const triggerToRestore = prefsToastReturnFocus;
    latestFailedPref = null;
    prefsToast.clear();
    prefsToast.el.setAttribute("hidden", "");
    scroll.classList.remove("has-prefs-toast");
    if (!options.preserveTrigger) {
      prefsToastReturnFocus = null;
    }
    const shouldRestore =
      options.restoreFocus !== false &&
      (activeInsideToast ||
        (options.restoreFocus === true && !isRestorableFocusTarget(activeEl)));
    if (shouldRestore) {
      restorePrefsToastFocus(triggerToRestore);
    }
  };

  async function resyncActivePage(
    fallbackFocusKey?: string | null,
  ): Promise<void> {
    if (!hasMountedPage) return;
    const savedScrollTop = scroll.scrollTop ?? 0;
    const activeEl =
      typeof document !== "undefined"
        ? (document.activeElement as HTMLElement | null)
        : null;
    const focusKey =
      (activeEl && scroll.contains(activeEl)
        ? activeEl.getAttribute("data-focus-key")
        : null) ??
      fallbackFocusKey ??
      null;
    await show(current, undefined, {
      preserveToast: true,
      navId: activeNavId,
    });
    scroll.scrollTop = savedScrollTop;
    if (focusKey) {
      const target = scroll.querySelector(
        `[data-focus-key="${focusKey}"]`,
      ) as HTMLElement | null;
      if (isRestorableFocusTarget(target)) focusElement(target);
    }
  }

  async function retryFailedPref(): Promise<void> {
    const entry = latestFailedPref;
    if (!entry || retryingFailedPref) return;
    const savedTrigger = prefsToastReturnFocus;
    const hadFocusInToast = isFocusInsidePrefsToast();
    retryingFailedPref = true;
    try {
      const ok = await sharedCtx.setPrefs(entry.change, {
        ...entry.options,
        silentToast: false,
      });
      if (ok) {
        const stillOnOrigin =
          !entry.navigation || entry.navigation === activeNavigation;
        if (entry.navigation && entry.navigation === activeNavigation) {
          if (entry.options?.onRetrySuccess) {
            entry.options.onRetrySuccess();
          } else {
            await resyncActivePage(savedTrigger?.focusKey ?? null);
          }
        } else if (!entry.navigation) {
          await resyncActivePage(savedTrigger?.focusKey ?? null);
        }
        prefsToastReturnFocus = null;
        if (stillOnOrigin) {
          const activeAfter =
            typeof document !== "undefined"
              ? (document.activeElement as HTMLElement | null)
              : null;
          if (hadFocusInToast || !isRestorableFocusTarget(activeAfter)) {
            restorePrefsToastFocus(savedTrigger);
          }
        }
      }
    } finally {
      retryingFailedPref = false;
    }
  }

  function showPrefsErrorToast(
    message: string,
    change: (p: FlowPrefs) => void,
    options: SetPrefsOptions | undefined,
    navigation: NavigationScope | null,
  ): void {
    capturePrefsToastTrigger();
    latestFailedPref = { change, options, navigation };
    const retryBtn = button(
      "Tentar novamente",
      () => void retryFailedPref(),
      "",
      true,
    );
    retryBtn.classList.add("hub-prefs-toast-retry");
    retryBtn.setAttribute("data-prefs-retry", "true");
    const dismissBtn = h(
      "button",
      {
        type: "button",
        class: "hub-prefs-toast-dismiss hit-target",
        "aria-label": t("Close"),
        title: t("Close"),
        "data-prefs-dismiss": "true",
        onclick: () => clearPrefsToast({ restoreFocus: true }),
      },
      icon("x"),
    );
    const actions = h(
      "div",
      { class: "hub-prefs-toast-actions" },
      retryBtn,
      dismissBtn,
    );
    prefsToast.show(message, {
      force: true,
      replaceContent: true,
      children: [
        h("span", { class: "hub-prefs-toast-msg", text: message }),
        actions,
      ],
    });
    prefsToast.el.removeAttribute("hidden");
    scroll.classList.add("has-prefs-toast");
  }

  const sharedCtx: Omit<HubContext, "onLeave" | "addCleanup" | "onMount"> = {
    get status() {
      return status;
    },
    navigate: (page, target) =>
      void show(page, undefined, { userInitiated: true, target }),
    consumeNavigationTarget: () => {
      const next = pendingTarget;
      pendingTarget = null;
      return next;
    },
    refresh: async () => {
      status = (await FlowBridge.status()) ?? status;
      drawStatus();
      return status;
    },
    setPrefs: async (change, setOpts) => {
      const originNavigation = activeNavigation;
      clearPrefsToast({ restoreFocus: false, preserveTrigger: true });
      const prevPrefs = status.prefs;
      const next = { ...prevPrefs };
      change(next);
      status = { ...status, prefs: next };
      drawStatus();
      try {
        await FlowBridge.setPrefs(next);
        clearPrefsToast({
          restoreFocus: false,
          preserveTrigger: retryingFailedPref,
        });
        return true;
      } catch {
        status = { ...status, prefs: prevPrefs };
        drawStatus();
        const stillOnOrigin =
          originNavigation === null || activeNavigation === originNavigation;
        if (stillOnOrigin) {
          if (!setOpts?.silentToast) {
            showPrefsErrorToast(
              setOpts?.errorMessage ?? DEFAULT_PREFS_TOAST_MESSAGE,
              change,
              setOpts,
              originNavigation,
            );
          } else {
            prefsToastReturnFocus = null;
          }
          if (!setOpts?.handledRollback) {
            void resyncActivePage();
          }
        } else {
          prefsToastReturnFocus = null;
        }
        return false;
      }
    },
    hero: (page, title, subtitle, actions = [], compact = false) =>
      hero(page, title, subtitle, actions, compact),
    getPageState: <T>(page: PageId) => pageStates.get(page) as T | undefined,
    setPageState: <T>(page: PageId, state: T) => {
      pageStates.set(page, state);
    },
    refreshCounters,
  };

  function createNavigationScope(): NavigationScope {
    let disposed = false;
    let mounted = false;
    const cleanups: (() => void)[] = [];
    const mounts: (() => void)[] = [];

    const runSafely = (fn: (() => void) | undefined) => {
      if (typeof fn !== "function") return;
      try {
        fn();
      } catch {
        // Ignora falhas de ciclo de vida para não travar a próxima navegação.
      }
    };

    const wrapOnce = (fn: () => void) => {
      let ran = false;
      return () => {
        if (ran) return;
        ran = true;
        runSafely(fn);
      };
    };

    const addCleanup = (fn: (() => void) | undefined) => {
      if (typeof fn !== "function") return;
      const safeFn = wrapOnce(fn);
      if (disposed) {
        safeFn();
        return;
      }
      cleanups.push(safeFn);
    };

    const addMount = (fn: (() => void) | undefined) => {
      if (typeof fn !== "function" || disposed) return;
      const safeFn = wrapOnce(fn);
      if (mounted) {
        safeFn();
        return;
      }
      mounts.push(safeFn);
    };

    const navCtx: HubContext = {
      get status() {
        return sharedCtx.status;
      },
      navigate: (page, target) => {
        if (disposed) return;
        sharedCtx.navigate(page, target);
      },
      consumeNavigationTarget: sharedCtx.consumeNavigationTarget,
      refresh: sharedCtx.refresh,
      setPrefs: sharedCtx.setPrefs,
      hero: sharedCtx.hero,
      getPageState: sharedCtx.getPageState,
      setPageState: sharedCtx.setPageState,
      refreshCounters: sharedCtx.refreshCounters,
      addCleanup,
      get onLeave() {
        return disposed || cleanups.length === 0
          ? undefined
          : cleanups[cleanups.length - 1];
      },
      set onLeave(fn: (() => void) | undefined) {
        addCleanup(fn);
      },
      get onMount() {
        return disposed || mounts.length === 0
          ? undefined
          : mounts[mounts.length - 1];
      },
      set onMount(fn: (() => void) | undefined) {
        addMount(fn);
      },
    };

    const mount = () => {
      if (disposed || mounted) return;
      mounted = true;
      const pending = mounts.splice(0, mounts.length);
      for (const fn of pending) {
        fn();
      }
    };

    const dispose = () => {
      if (disposed) return;
      disposed = true;
      mounts.length = 0;
      const pending = cleanups.splice(0, cleanups.length);
      for (let i = pending.length - 1; i >= 0; i--) {
        pending[i]();
      }
    };

    return { ctx: navCtx, mount, dispose };
  }

  async function activateStatus() {
    const models = dictationModel(status).state;
    if (!status.prefs.enabled || models !== "ready") {
      closeDrawer(false);
      await show("dictation", undefined, { userInitiated: true });
      return;
    }
    const missingSelectedMic =
      status.mics.length > 0 &&
      Boolean(status.prefs.mic) &&
      !status.mics.some((m) => m.name === status.prefs.mic);
    if (status.keys !== "ok" || missingSelectedMic) {
      closeDrawer(false);
      await show("flowsettings", "flow.permission", { userInitiated: true });
      return;
    }
    closeDrawer(false);
    if (current !== "dictation") {
      await show("dictation", undefined, {
        userInitiated: true,
        target: {
          expandSetup: true,
          focusTestBox: true,
        },
      });
    }
    focusDictationTestBox(scroll);
  }

  statusLine.addEventListener("click", () => {
    void activateStatus();
  });
  statusLine.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      void activateStatus();
    }
  });

  function drawStatus() {
    clear(statusLine);
    const models = dictationModel(status).state;
    let tone: "is-off" | "is-warn" | "is-ready" = "is-off";
    let text: string;
    let title: string;
    if (!status.prefs.enabled) {
      text = t("Dictation is off");
      title = "Abrir configuração de ditado";
    } else if (models !== "ready") {
      tone = "is-warn";
      text =
        models === "downloading"
          ? t("Downloading the voice model…")
          : t("Download the voice model to dictate");
      title = "Abrir configuração de ditado";
    } else if (status.keys !== "ok") {
      tone = "is-warn";
      text = t("Use the pill's microphone to dictate");
      title = "Abrir ajustes de microfone e atalho";
    } else {
      tone = "is-ready";
      text = t("Ready · hold {0}", {
        0: keyLabel(flowKeyId(status.prefs), status.platform),
      });
      title = "Testar ditado agora";
    }
    statusLine.title = title;
    const chevron = icon("chevronRight");
    chevron.classList.add("hub-status-chevron");
    statusLine.append(
      h("i", {
        class: `dot ${tone}`,
        "aria-hidden": "true",
      }),
      h("span", {
        class: "hub-status-text",
        text,
      }),
      chevron,
    );
    if (lastStatusText !== null && text !== lastStatusText) {
      announce(text, { politeness: "polite" });
    }
    lastStatusText = text;
  }

  function syncSubnavOverflow() {
    if (subnavBar.hidden) {
      subnavBar.classList.remove("has-overflow-start", "has-overflow-end");
      return;
    }
    const scrollWidth = subnavBar.scrollWidth ?? 0;
    const clientWidth = subnavBar.clientWidth ?? 0;
    const scrollLeft = subnavBar.scrollLeft ?? 0;
    const hasStart = scrollLeft > 1;
    const hasEnd = scrollWidth - clientWidth - scrollLeft > 1;
    subnavBar.classList.toggle("has-overflow-start", hasStart);
    subnavBar.classList.toggle("has-overflow-end", hasEnd);
  }
  subnavBar.addEventListener("scroll", syncSubnavOverflow);

  function renderSubnav(activeItem: PrimaryNavItem | undefined, page: PageId) {
    clear(subnavBar);
    const tabs = activeItem?.subpages;
    if (!tabs || tabs.length <= 1) {
      subnavBar.hidden = true;
      subnavBar.setAttribute("hidden", "");
      syncSubnavOverflow();
      return;
    }
    subnavBar.hidden = false;
    subnavBar.removeAttribute("hidden");
    subnavBar.setAttribute("aria-label", activeItem.label());
    for (const tab of tabs) {
      const isActive = tab.id === page;
      const btn = h("button", {
        type: "button",
        class: isActive ? "hub-subnav-tab on" : "hub-subnav-tab",
        text: tab.label(),
        "data-subpage": tab.id,
        onclick: () => {
          void show(tab.id, undefined, {
            userInitiated: true,
            navId: activeItem.id,
          });
        },
      });
      if (isActive) btn.setAttribute("aria-current", "page");
      subnavBar.append(btn);
    }
    syncSubnavOverflow();
  }

  /** Abre todos os elementos `<details>` ancestrais fechados dentro da página ativa. */
  function expandAncestorDetails(el: HTMLElement, boundary: HTMLElement): void {
    let cur: HTMLElement | null = el.parentElement;
    while (cur && cur !== boundary) {
      if (cur.tagName === "DETAILS") {
        const details = cur as HTMLDetailsElement;
        if (!details.open) {
          details.open = true;
        }
      }
      cur = cur.parentElement;
    }
  }

  async function show(
    page: PageId,
    targetAnchor?: string,
    options: {
      userInitiated?: boolean;
      target?: HubNavigationTarget;
      preserveToast?: boolean;
      navId?: PrimaryNavId;
    } = {},
  ) {
    const def = ALL.find((p) => p.id === page) ?? FLOW_PAGES[0];
    if (!options.preserveToast && def.id !== current) {
      clearPrefsToast({ restoreFocus: false });
    }
    if (hasMountedPage) {
      pageScrollTop.set(current, scroll.scrollTop ?? 0);
    }
    const previousNavigation = activeNavigation;
    activeNavigation = null;
    previousNavigation?.dispose();
    const navigation = createNavigationScope();
    activeNavigation = navigation;
    pendingTarget = options.target ?? null;
    current = def.id;
    const matchedNav =
      (options.navId
        ? PRIMARY_NAV.find((n) => n.id === options.navId)
        : undefined) ??
      navItemForPage(def.id, hasMountedPage ? activeNavId : undefined) ??
      PRIMARY_NAV[0];
    activeNavId = matchedNav?.id ?? "hoje";
    topbarTitle.textContent = def.title();
    if (typeof document !== "undefined")
      document.title = `${def.title()} - ${PRODUCT_NAME}`;
    for (const [id, el] of items) {
      const isActive = id === activeNavId;
      el.classList.toggle("on", isActive);
      if (isActive) {
        el.setAttribute("aria-current", "page");
        // Opened from the search or from outside the window: its button may be scrolled away.
        el.scrollIntoView?.({ block: "nearest" });
      } else {
        el.removeAttribute("aria-current");
      }
    }
    renderSubnav(matchedNav, def.id);
    const token = ++rendering;
    const page_ = h("div", { class: "hub-page" });
    const renderer = opts.flowPages[def.id];
    // Pages that read their data first (Agenda, Clima, helpers…) take seconds: without this the page
    // left behind stayed on screen, already switched off by onLeave, as if the click had failed.
    const loading = setTimeout(() => {
      if (token !== rendering) return;
      clear(scroll);
      scroll.append(h("div", { class: "hub-page" }, loadingState()));
    }, PAGE_LOADING_DELAY_MS);
    let failed = false;
    try {
      if (renderer) {
        await renderer(page_, navigation.ctx);
      } else {
        page_.append(hero(def.id, def.title(), def.subtitle?.() ?? null));
        const container = h("div", { id: "settings-root" });
        page_.append(container);
        const cleanup = await opts.renderNotch(def.id, container);
        if (typeof cleanup === "function") {
          if (token !== rendering) {
            navigation.dispose();
          }
          navigation.ctx.onLeave = cleanup;
        }
      }
    } catch {
      failed = true;
    } finally {
      clearTimeout(loading);
    }
    if (token !== rendering) {
      navigation.dispose();
      return;
    }
    if (failed) {
      navigation.dispose();
      if (activeNavigation === navigation) {
        activeNavigation = null;
      }
      clear(page_);
      page_.append(
        hero(def.id, def.title(), def.subtitle?.() ?? null, [], true),
        errorState(
          t("Could not open this page"),
          t(
            "Something went wrong while loading this section. You can try again or switch to another page.",
          ),
          () => void show(def.id, targetAnchor, { navId: activeNavId }),
          t("Try again"),
        ),
      );
    }
    clear(scroll);
    scroll.append(page_);
    hasMountedPage = true;
    if (!failed) {
      navigation.mount();
    }
    let focusTarget: HTMLElement = mainPanel;
    if (targetAnchor) {
      const el = page_.querySelector(
        `[data-anchor="${targetAnchor}"]`,
      ) as HTMLElement | null;
      if (el) {
        expandAncestorDetails(el, page_);
        scrollIntoViewRespectingMotion(el, { block: "center" });
        el.classList.remove("hub-card-glowing");
        void el.offsetWidth;
        el.classList.add("hub-card-glowing");
        focusTarget = el;
      } else {
        scroll.scrollTop = pageScrollTop.get(def.id) ?? 0;
      }
    } else {
      scroll.scrollTop = pageScrollTop.get(def.id) ?? 0;
    }
    if (options.userInitiated) {
      announce(def.title(), { politeness: "polite" });
      focusElement(focusTarget);
    }
  }

  const skipLink = h("a", {
    class: "hub-skip-link",
    href: "#hub-main",
    text: t("Skip to main content"),
  }) as HTMLAnchorElement;
  skipLink.addEventListener("click", (e) => {
    e.preventDefault();
    focusElement(mainPanel);
  });

  // ── The sidebar ──
  const side = h("nav", {
    id: "hub-side",
    class: "hub-side",
    "aria-label": PRODUCT_NAME,
  });
  const drawerDialog = h("div", { class: "hub-drawer-dialog" }, side);
  const logo = decorativeCanvas();
  const navClose = h(
    "button",
    {
      type: "button",
      class: "hub-nav-close hit-target",
      "aria-label": t("Close navigation"),
      title: t("Close navigation"),
    },
    icon("x"),
  );
  side.append(
    h(
      "div",
      { class: "hub-brand" },
      logo,
      h("span", { text: PRODUCT_NAME }),
      navClose,
    ),
  );
  liveMochi(logo as HTMLCanvasElement);

  const navToggle = h(
    "button",
    {
      type: "button",
      class: "hub-nav-toggle hit-target",
      "aria-expanded": "false",
      "aria-controls": "hub-side",
      "aria-label": t("Open navigation"),
      title: t("Open navigation"),
    },
    icon("menu"),
  );
  const topbarLogo = decorativeCanvas();
  liveMochi(topbarLogo as HTMLCanvasElement);
  const topbarTitle = h("span", { class: "hub-topbar-title" });
  const topbar = h(
    "header",
    { class: "hub-topbar" },
    navToggle,
    h("div", { class: "hub-topbar-brand" }, topbarLogo, topbarTitle),
  );
  const scrim = h("div", {
    class: "hub-drawer-scrim",
    "aria-hidden": "true",
  });
  mainPanel.append(topbar, subnavBar, scroll);

  let drawerOpen = false;
  const narrowQuery =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 720px)")
      : null;
  let isNarrow = Boolean(narrowQuery?.matches);
  const drawerModalHost = createModalHost({
    container: drawerDialog,
    role: "dialog",
    label: PRODUCT_NAME,
    semanticsWhileActive: true,
    initialFocus: navClose,
    trigger: navToggle,
    restoreFocus: navToggle,
    onEscape: () => closeDrawer(true),
    inertTargets: [skipLink, mainPanel],
  });

  function syncDrawerInert() {
    setSubtreeActive(drawerDialog, !isNarrow || drawerOpen, navToggle);
  }

  function closeDrawer(restoreFocus = true) {
    if (!drawerOpen) return;
    drawerOpen = false;
    drawerDialog.classList.remove("drawer-open");
    side.classList.remove("drawer-open");
    scrim.classList.remove("drawer-open");
    drawerModalHost.deactivate({ restoreFocus });
    syncDrawerInert();
  }

  function openDrawer() {
    if (drawerOpen) return;
    drawerOpen = true;
    drawerDialog.classList.add("drawer-open");
    side.classList.add("drawer-open");
    scrim.classList.add("drawer-open");
    syncDrawerInert();
    void side.offsetWidth;
    drawerModalHost.activate();
  }

  syncDrawerInert();

  navToggle.addEventListener("click", () => {
    if (drawerOpen) closeDrawer(true);
    else openDrawer();
  });
  navClose.addEventListener("click", () => closeDrawer(true));
  scrim.addEventListener("click", () => closeDrawer(true));

  narrowQuery?.addEventListener?.("change", (e: MediaQueryListEvent) => {
    isNarrow = e.matches;
    if (!isNarrow && drawerOpen) closeDrawer(false);
    syncDrawerInert();
  });

  // Unified command palette trigger button
  const triggerLabel = h("span", {
    class: "hub-palette-trigger-label",
    text: t("Search or run…"),
  });
  const triggerKbd = h("kbd", {
    class: "hub-search-kbd",
    text: "Ctrl+K",
  });
  const paletteTrigger = h(
    "button",
    {
      type: "button",
      class: "hub-search hub-palette-trigger",
      title: t("Open command palette (Ctrl+K)"),
      "aria-keyshortcuts": "Control+K",
    },
    icon("search"),
    triggerLabel,
    triggerKbd,
  ) as HTMLButtonElement;
  const triggerDesc = describeControl(
    paletteTrigger,
    tl("Open command palette (Ctrl+K)"),
    null,
    "hub-kbd-desc",
  );
  paletteTrigger.querySelector("svg")?.classList.add("hub-search-icon");
  side.append(paletteTrigger, triggerDesc);

  // Register every available page for command palette & search compatibility.
  for (const group of SIDEBAR_GROUPS) {
    for (const id of group.pages) {
      if (pilotOn || !PILOT_PAGE_IDS.has(id)) {
        visiblePages.add(id);
      }
    }
  }

  const createNavButton = (nav: PrimaryNavItem): HTMLElement => {
    const itemLabel = h("span", { text: nav.label() });
    const itemCount = h("b", {
      class: "hub-count",
      "aria-hidden": "true",
      hidden: true,
    });
    const btn = h(
      "button",
      {
        type: "button",
        class: "hub-item",
        "data-nav-id": nav.id,
        "data-page": nav.page,
        onclick: () => {
          closeDrawer(false);
          void show(nav.page, undefined, {
            userInitiated: true,
            navId: nav.id,
          });
        },
      },
      icon(nav.icon),
      itemLabel,
      itemCount,
    );
    items.set(nav.id, btn);
    itemCounts.set(nav.id, itemCount);
    labels.set(nav.id, itemLabel);
    navOrder.push(nav);
    return btn;
  };

  const groupsContainer = h("div", { class: "hub-groups" });
  side.append(groupsContainer);

  let renderedSections = 0;
  for (const sectionItems of PRIMARY_NAV_SECTIONS) {
    const activeItems = sectionItems.filter(
      (item) => pilotOn || !item.pilotOnly,
    );
    if (activeItems.length === 0) continue;
    if (renderedSections > 0) {
      groupsContainer.append(
        h("div", {
          class: "hub-nav-gap",
          role: "separator",
          "aria-hidden": "true",
        }),
      );
    }
    const list = h("div", { class: "hub-nav-section" });
    for (const nav of activeItems) {
      list.append(createNavButton(nav));
    }
    groupsContainer.append(list);
    renderedSections++;
  }

  const footerNavBtn = createNavButton(FOOTER_NAV_ITEM);
  footerNavBtn.classList.add("hub-nav-settings");

  // Up and Down walk every visible navigation item; Home and End jump to the ends.
  const walkNavKeyDown = (e: KeyboardEvent) => {
    const list = navOrder.flatMap((nav) => {
      const el = items.get(nav.id);
      return el ? [el] : [];
    });
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    const to =
      e.key === "ArrowDown"
        ? at + 1
        : e.key === "ArrowUp"
          ? at - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? list.length - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    list[Math.min(list.length - 1, Math.max(0, to))].focus();
  };
  side.addEventListener("keydown", walkNavKeyDown);

  onLanguageChange(() => {
    skipLink.textContent = t("Skip to main content");
    triggerLabel.textContent = t("Search or run…");
    paletteTrigger.title = t("Open command palette (Ctrl+K)");
    navToggle.setAttribute("aria-label", t("Open navigation"));
    navToggle.title = t("Open navigation");
    navClose.setAttribute("aria-label", t("Close navigation"));
    navClose.title = t("Close navigation");
  });

  let palette: CommandPaletteHandle | null = null;
  let palettePending: Promise<CommandPaletteHandle | null> | null = null;
  let paletteDisposed = false;

  const buildPalette = (mods: PaletteModules): CommandPaletteHandle => {
    const commandIndex = mods.createCommandIndex({
      getPages: () => visibleSearchPages(status.platform, pilotOn),
      getPageTitle: (pageId) =>
        ALL.find((p) => p.id === pageId)?.title() ?? pageId,
      getPageIcon: (pageId) =>
        ALL.find((p) => p.id === pageId)?.icon ?? "sliders",
      getVisiblePages: () => visiblePages,
      getPlatform: () => status.platform,
      getDictationEnabled: () => status.prefs.enabled,
      getShortcutBindings: opts.getShortcutBindings,
    });
    return mods.createCommandPalette({
      index: commandIndex,
      navigate: (page, anchor, target) => {
        closeDrawer(false);
        void show(page, anchor, { userInitiated: true, target });
      },
      setPrefs: (change) => sharedCtx.setPrefs(change),
      getDictationEnabled: () => status.prefs.enabled,
      getShortcutBindings: opts.getShortcutBindings,
    });
  };

  const ensurePalette = (): Promise<CommandPaletteHandle | null> => {
    if (paletteDisposed) return Promise.resolve(null);
    if (palette) return Promise.resolve(palette);
    if (paletteModsLoaded) {
      palette = buildPalette(paletteModsLoaded);
      return Promise.resolve(palette);
    }
    if (!palettePending) {
      palettePending = loadPaletteModules()
        .then((mods) => {
          if (paletteDisposed) return null;
          palette ??= buildPalette(mods);
          return palette;
        })
        .catch((err) => {
          palettePending = null;
          throw err;
        });
    }
    return palettePending;
  };

  const openPalette = () => {
    if (paletteDisposed) return;
    if (palette) {
      palette.open();
      return;
    }
    if (paletteModsLoaded) {
      palette = buildPalette(paletteModsLoaded);
      palette.open();
      return;
    }
    void ensurePalette().then((p) => p?.open());
  };

  const togglePalette = () => {
    if (paletteDisposed) return;
    if (palette) {
      palette.toggle();
      return;
    }
    if (paletteModsLoaded) {
      palette = buildPalette(paletteModsLoaded);
      palette.toggle();
      return;
    }
    void ensurePalette().then((p) => p?.toggle());
  };

  paletteTrigger.addEventListener("click", () => {
    if (drawerOpen) closeDrawer(true);
    openPalette();
  });

  const onWindowKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !prefsToast.el.hidden) {
      if (
        e.defaultPrevented ||
        drawerOpen ||
        palette?.isOpen() ||
        isBlockedByOpenOverlay(prefsToast.el)
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      clearPrefsToast({ restoreFocus: true });
      return;
    }
    if (
      (e.ctrlKey || e.metaKey) &&
      !e.altKey &&
      !e.shiftKey &&
      (e.key === "p" || e.key === "P" || e.key === "k" || e.key === "K")
    ) {
      e.preventDefault();
      e.stopPropagation();
      if (drawerOpen) closeDrawer(true);
      togglePalette();
    }
  };
  let phoneSyncTimer: ReturnType<typeof window.setInterval> | null = null;
  let phoneSyncInFlight: Promise<void> | null = null;

  const isPhoneSyncVisible = () =>
    hubVisible &&
    (typeof document === "undefined" || document.visibilityState === "visible");

  const applyPhoneSyncStatus = (phoneStatus: PhoneLinkStatus | null) => {
    const next = resolvePhoneSyncIndicator(phoneStatus);
    syncDot.className = next.dotClass;
    syncLabel.textContent = next.label;
  };

  const refreshPhoneSyncStatus = (): Promise<void> => {
    if (paletteDisposed) return Promise.resolve();
    if (phoneSyncInFlight) return phoneSyncInFlight;
    phoneSyncInFlight = (async () => {
      try {
        const phoneStatus = await Bridge.phoneLinkStatus();
        if (paletteDisposed) return;
        applyPhoneSyncStatus(phoneStatus ?? null);
      } catch {
        if (paletteDisposed) return;
        applyPhoneSyncStatus(null);
      } finally {
        phoneSyncInFlight = null;
      }
    })();
    return phoneSyncInFlight;
  };

  const stopPhoneSyncPoll = () => {
    if (phoneSyncTimer !== null) {
      window.clearInterval(phoneSyncTimer);
      phoneSyncTimer = null;
    }
  };

  const startPhoneSyncPoll = () => {
    if (paletteDisposed || !hubVisible || phoneSyncTimer !== null) return;
    const timer = window.setInterval(() => {
      if (paletteDisposed) {
        stopPhoneSyncPoll();
        return;
      }
      if (!isPhoneSyncVisible()) return;
      void refreshPhoneSyncStatus();
    }, PHONE_SYNC_POLL_MS);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as { unref?: () => void }).unref?.();
    }
    phoneSyncTimer = timer;
  };

  const onDocumentVisibilityChange = () => {
    if (paletteDisposed) return;
    if (isPhoneSyncVisible()) {
      void refreshPhoneSyncStatus();
      startPhoneSyncPoll();
    }
  };
  if (
    typeof document !== "undefined" &&
    typeof document.addEventListener === "function"
  ) {
    document.addEventListener("visibilitychange", onDocumentVisibilityChange);
  }
  window.addEventListener("resize", syncSubnavOverflow);
  window.addEventListener("keydown", onWindowKeyDown);
  activeHubPaletteCleanup = () => {
    paletteDisposed = true;
    stopPhoneSyncPoll();
    palette?.destroy();
    palette = null;
    palettePending = null;
    if (
      typeof document !== "undefined" &&
      typeof document.removeEventListener === "function"
    ) {
      document.removeEventListener(
        "visibilitychange",
        onDocumentVisibilityChange,
      );
    }
    if (typeof window.removeEventListener === "function") {
      window.removeEventListener("keydown", onWindowKeyDown);
      window.removeEventListener("resize", syncSubnavOverflow);
    }
  };

  const sideFoot = h(
    "div",
    { class: "hub-side-foot" },
    syncIndicator,
    footerNavBtn,
    statusLine,
    h("div", { class: "hub-version", text: `${PRODUCT_NAME} ${opts.version}` }),
  );
  side.append(sideFoot);

  clear(root);
  root.append(skipLink, scrim, drawerDialog, mainPanel, prefsToast.el);
  drawStatus();
  let initialNavId: PrimaryNavId | undefined;
  const pendingPage = await Bridge.takePendingHubPage().catch(() => null);
  if (typeof pendingPage === "string" && pendingPage.trim() !== "") {
    if (pendingPage === "whatsapp") {
      current = "kanban";
      initialNavId = "whatsapp";
    } else {
      const mapped = (
        pendingPage === "settings" ? "flowsettings" : pendingPage
      ) as PageId;
      if (ALL.some((p) => p.id === mapped)) {
        current = mapped;
      }
    }
  }
  await show(current, undefined, { navId: initialNavId });
  onHubHidden = () => {
    stopPhoneSyncPoll();
  };
  onHubVisibleRefresh = () => {
    palette?.invalidate();
    if (countersDirty || hubVisible) {
      countersDirty = false;
      void refreshCounters();
    }
    void refreshPhoneSyncStatus();
    startPhoneSyncPoll();
  };
  void refreshCounters();
  void refreshPhoneSyncStatus();
  if (hubVisible) {
    startPhoneSyncPoll();
  }

  void onEvent("hub-open-palette", () => {
    openPalette();
  });
  void onEvent("tasks-changed", () => {
    palette?.invalidate();
    void refreshCounters();
  });
  void onEvent("clipboard-changed", () => {
    palette?.invalidate();
  });
  void onEvent("whatsapp-pessoal", () => {
    void refreshCounters();
  });
  void onEvent("proativo-changed", () => {
    void refreshCounters();
  });
  void onEvent<string>("hub-page", (page) => {
    if (page === "whatsapp") {
      void show("kanban", undefined, { navId: "whatsapp" });
      return;
    }
    const id = (page === "settings" ? "flowsettings" : page) as PageId;
    if (ALL.some((p) => p.id === id)) void show(id);
  });
  void onEvent<string>("promise-focus", (id) => {
    if (typeof id === "string" && id.trim() !== "") {
      pendingTarget = { promiseId: id };
    }
  });
  // Relido ao começar a escutar: as opções podem ter terminado de carregar entre a primeira leitura e aqui.
  void onEvent<FlowPrefs>("flow-prefs", (prefs) => {
    status = { ...status, prefs };
    drawStatus();
  }).then(() => sharedCtx.refresh());
  void onEvent<ModelsStatus>("speech-models", (models) => {
    status = { ...status, models };
    drawStatus();
  });
  return {
    redraw: () => {
      for (const nav of navOrder) {
        const label = labels.get(nav.id);
        if (label) label.textContent = nav.label();
      }
      renderSubnav(
        PRIMARY_NAV.find((item) => item.id === activeNavId),
        current,
      );
      applySidebarCounts(sidebarCounts);
      drawStatus();
      void show(current, undefined, { navId: activeNavId });
    },
    current: () => current,
    navigate: (page: PageId, target?: HubNavigationTarget) =>
      void show(page, undefined, { userInitiated: true, target }),
    openPalette: () => openPalette(),
    closePalette: () => palette?.close(),
    refreshCounters,
  };
}
