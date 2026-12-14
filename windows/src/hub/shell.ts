// The Coucou window: a sidebar with the pages grouped by what the owner does
// with them (SIDEBAR_GROUPS), and the page on the right, under its coloured
// band. Port of FlowHub.swift.

import "./hub.css";
import { h, clear, describeControl, scrollableRegion } from "../views/dom";
import { trapFocus } from "../views/a11y";
import { announce, statusBanner } from "../core/live-region";
import {
  language,
  LUMEN_WINDOWS,
  PRODUCT_NAME,
  t,
  tl,
  onLanguageChange,
} from "../i18n/i18n";
import { onEvent } from "../core/bridge";
import {
  FlowBridge,
  type FlowPrefs,
  type FlowStatus,
  type ModelsStatus,
  dictationModel,
  flowKeyId,
} from "../core/flow";
import { hero, liveMochi, setVoiceLevel, setWindowShown } from "./hero";
import { focusDictationTestBox } from "./mic-sandbox";
import { errorState, decorativeCanvas, icon, iconButton, keyLabel } from "./ui";
import {
  searchSettings,
  type PageSearchDescriptor,
  type SettingsSearchHit,
} from "./search";
import { createCommandIndex } from "./command-index";
import { createCommandPalette } from "./command-palette";
import { ActionCardsBridge } from "../core/action-cards";

export type PageId =
  | "dictation"
  | "notes"
  | "tasks"
  | "insights"
  | "dictionary"
  | "snippets"
  | "styles"
  | "flowsettings"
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
  | "vigia"
  | "rotinas"
  | "ajudantes"
  | "computador"
  | "navegacaoWeb";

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
  { id: "voice", icon: "wave", title: () => `OK ${PRODUCT_NAME}` },
  {
    id: "integrations",
    icon: "puzzle",
    title: () => t("Integrations"),
    subtitle: () => t("Stripe, GitHub, Vercel, n8n, Notion and the rest."),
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
  { id: "vigia", icon: "eye", title: () => t("Summary and watchers") },
  { id: "rotinas", icon: "clock", title: () => t("Routines") },
  { id: "ajudantes", icon: "branch", title: () => t("Repository helpers") },
  { id: "computador", icon: "monitor", title: () => t("PC control") },
  { id: "navegacaoWeb", icon: "globe", title: () => t("Web browsing") },
];

const ALL = [
  ...FLOW_PAGES,
  ...NOTCH_PAGES,
  ...MAIL_PAGES,
  ...ASSISTANT_PAGES,
  ...PILOT_PAGES,
];

const ALL_BY_ID = new Map<PageId, PageDef>(ALL.map((p) => [p.id, p]));
const PILOT_PAGE_IDS = new Set<PageId>(PILOT_PAGES.map((p) => p.id));

/**
 * The sidebar: groups by function, each with its main page first and its settings last.
 * The lists above say what a page is; this one says only where its button goes.
 * Spec: docs/superpowers/specs/2026-12-09-barra-lateral.md.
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
    id: "automation",
    title: () => t("Automation"),
    pages: ["rotinas", "vigia", "ajudantes", "computador", "navegacaoWeb"],
  },
  {
    id: "connections",
    title: () => t("Agents and connections"),
    pages: ["agents", "chat", "integrations", "phone"],
  },
  {
    id: "island",
    title: () => t("Island"),
    pages: ["general", "pills", "shortcuts", "clima"],
  },
  // Only with the pilot's flag on.
  { id: "pilot", title: () => "Piloto", pages: ["actionCards"] },
];

/** Which groups the owner left open. A convenience of this window: losing it only closes them. */
const OPEN_GROUPS_KEY = "lumen.sidebar.open";

function readOpenGroups(): Set<string> {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem(OPEN_GROUPS_KEY) ?? "[]",
    );
    return new Set(
      Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [],
    );
  } catch {
    return new Set();
  }
}

function saveOpenGroups(open: Set<string>) {
  try {
    localStorage.setItem(OPEN_GROUPS_KEY, JSON.stringify([...open]));
  } catch {
    // Blocked storage: the groups still open and close until the window is reloaded.
  }
}

/** Pages that need Windows (classic Outlook, the assistant): no button elsewhere. */
const WINDOWS_ONLY = new Set<PageId>(
  [...MAIL_PAGES, ...ASSISTANT_PAGES].map((p) => p.id),
);

const visibleSearchPagesCache = new Map<string, PageSearchDescriptor[]>();

/**
 * Derives live top-level page descriptors for sidebar search directly from ALL and SIDEBAR_GROUPS,
 * filtered to the pages available on the current platform and pilot configuration.
 */
export function visibleSearchPages(
  platform: "windows" | "linux",
  pilotOn: boolean,
): PageSearchDescriptor[] {
  const cacheKey = `${platform}:${pilotOn}:${language()}`;
  const cached = visibleSearchPagesCache.get(cacheKey);
  if (cached) return cached;

  const out: PageSearchDescriptor[] = [];
  for (const group of SIDEBAR_GROUPS) {
    const pages = group.pages.filter(
      (id) =>
        (platform === "windows" || !WINDOWS_ONLY.has(id)) &&
        (pilotOn || !PILOT_PAGE_IDS.has(id)),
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

/** One group of the sidebar as drawn: only the pages this system has. */
interface SidebarGroup {
  id: string;
  title: () => string;
  pages: PageId[];
  section: HTMLElement;
  heading: HTMLElement;
  label: HTMLElement;
}

/** Optional record/action target passed when deep-linking to a Hub page. */
export interface HubNavigationTarget {
  taskId?: string;
  captureText?: string;
  noteId?: string;
}

/** What a page gets to draw itself and reach the rest of the window. */
export interface HubContext {
  status: FlowStatus;
  navigate(page: PageId, target?: HubNavigationTarget): void;
  /** Consumes any one-shot deep-link target supplied when opening this page. */
  consumeNavigationTarget?: () => HubNavigationTarget | null;
  /** Reads the status again (prefs, models) and redraws the sidebar's line. */
  refresh(): Promise<FlowStatus>;
  /** Saves new preferences and keeps them as the window's. */
  setPrefs(change: (p: FlowPrefs) => void): Promise<void>;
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
}

export type FlowPageRenderer = (
  container: HTMLElement,
  ctx: HubContext,
) => void | Promise<void>;

export interface HubOptions {
  version: string;
  flowPages: Partial<Record<PageId, FlowPageRenderer>>;
  /** Draws the island's settings for one of the Notch pages into `container`. */
  renderNotch(page: PageId, container: HTMLElement): Promise<void>;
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
    speechModel: "parakeet",
    commandButtons: null,
    livePreview: false,
    cancelKey: "Escape",
    keepDictatedCopied: false,
  },
  models: {
    parakeet: { state: "missing" },
    downloadMb: 700,
    whisper: { state: "missing" },
    whisperMb: 1036,
  },
  keys: "ok",
  hasClaudeKey: false,
  mics: [],
  platform: navigator.userAgent.includes("Windows") ? "windows" : "linux",
  autostarted: false,
};

let activeHubPaletteCleanup: (() => void) | null = null;

export async function startHub(root: HTMLElement, opts: HubOptions) {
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
  await onEvent<boolean>("hub-visible", (shown) => {
    setWindowShown(shown);
    if (shown) playLumenIntro();
  });
  // While you dictate: the loudest of the pill's bands.
  await onEvent<number[]>("flow-bands", (bands) =>
    setVoiceLevel(Math.max(0, ...bands)),
  );
  const shown = await FlowBridge.hubShown();
  if (shown !== null) {
    setWindowShown(shown);
    if (shown) playLumenIntro();
  }
  let searchHits: SettingsSearchHit[] = [];
  let status: FlowStatus = (await FlowBridge.status()) ?? DEFAULT_STATUS;
  // On Windows the Hub opens on the conversation board; elsewhere on Dictation.
  let current: PageId = status.platform === "windows" ? "kanban" : "dictation";
  const pilotOn = await ActionCardsBridge.enabled();
  const items = new Map<PageId, HTMLElement>();
  const groups: SidebarGroup[] = [];
  const openGroups = readOpenGroups();
  const labels = new Map<PageId, HTMLElement>();
  const searchRows = new Map<string, HTMLElement>();
  let renderedSearchRows: { hit: SettingsSearchHit; el: HTMLElement }[] = [];
  let selectedSearchIndex = -1;
  const visiblePages = new Set<PageId>();
  const statusLine = statusBanner({
    tag: "button",
    type: "button",
    class: "hub-status",
  }) as HTMLButtonElement;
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
  let searchAnnounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingTarget: HubNavigationTarget | null = null;

  const prefersReducedMotion = (): boolean =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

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

  const ctx: HubContext = {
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
    setPrefs: async (change) => {
      const next = { ...status.prefs };
      change(next);
      status = { ...status, prefs: next };
      drawStatus();
      await FlowBridge.setPrefs(next);
    },
    hero: (page, title, subtitle, actions = [], compact = false) =>
      hero(page, title, subtitle, actions, compact),
  };

  async function activateStatus() {
    const models = dictationModel(status).state;
    if (!status.prefs.enabled || models !== "ready") {
      closeDrawer(true);
      await show("dictation");
      return;
    }
    const missingSelectedMic =
      status.mics.length > 0 &&
      Boolean(status.prefs.mic) &&
      !status.mics.some((m) => m.name === status.prefs.mic);
    if (
      (status.keys !== "ok" && status.keys !== "wayland") ||
      missingSelectedMic
    ) {
      closeDrawer(true);
      await show("flowsettings", "flow.permission");
      return;
    }
    closeDrawer(false);
    if (current !== "dictation") {
      await show("dictation");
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
    let color = "#6b7079";
    let text: string;
    let title: string;
    if (!status.prefs.enabled) {
      text = t("Dictation is off");
      title = "Abrir configuração de ditado";
    } else if (models !== "ready") {
      color = "#f7b32b";
      text =
        models === "downloading"
          ? t("Downloading the voice model…")
          : t("Download the voice model to dictate");
      title = "Abrir configuração de ditado";
    } else if (status.keys !== "ok" && status.keys !== "wayland") {
      color = "#f7b32b";
      text = t("Use the pill's microphone to dictate");
      title = "Abrir ajustes de microfone e atalho";
    } else {
      color = "#34d399";
      text = t("Ready · hold {0}", {
        0: keyLabel(
          status.keys === "wayland" ? "wayland" : flowKeyId(status.prefs),
          status.platform,
        ),
      });
      title = "Testar ditado agora";
    }
    statusLine.title = title;
    const chevron = icon("chevronRight");
    chevron.classList.add("hub-status-chevron");
    statusLine.append(
      h("i", {
        class: "dot",
        style: `background:${color}`,
        "aria-hidden": "true",
      }),
      h("span", {
        class: "hub-status-text",
        "aria-live": "polite",
        text,
      }),
      chevron,
    );
  }

  function setOpen(group: SidebarGroup, open: boolean, animate: boolean) {
    group.section.classList.toggle("animate", animate);
    group.section.classList.toggle("open", open);
    group.heading.setAttribute("aria-expanded", String(open));
  }

  function updateSearchRowHighlights() {
    let activeId: string | null = null;
    for (let i = 0; i < renderedSearchRows.length; i++) {
      const active = i === selectedSearchIndex;
      const row = renderedSearchRows[i].el;
      row.classList.toggle("on", active);
      row.setAttribute("aria-selected", String(active));
      if (active && row.id) activeId = row.id;
    }
    if (activeId) {
      searchInput.setAttribute("aria-activedescendant", activeId);
    } else {
      searchInput.removeAttribute("aria-activedescendant");
    }
  }

  function activateSearchHit(hit: SettingsSearchHit) {
    const fromDrawer = drawerOpen;
    closeDrawer(true);
    const nav = { userInitiated: !fromDrawer };
    if (hit.kind === "page") {
      void show(hit.entry.page, undefined, nav);
    } else {
      void show(hit.entry.page, hit.entry.id, nav);
    }
  }

  async function show(
    page: PageId,
    targetAnchor?: string,
    options: { userInitiated?: boolean; target?: HubNavigationTarget } = {},
  ) {
    const def = ALL_BY_ID.get(page) ?? FLOW_PAGES[0];
    ctx.onLeave?.();
    ctx.onLeave = undefined;
    pendingTarget = options.target ?? null;
    current = def.id;
    topbarTitle.textContent = def.title();
    if (typeof document !== "undefined")
      document.title = `${def.title()} - ${PRODUCT_NAME}`;
    // The group of the shown page opens, without moving: it may have been reached from the search.
    for (const group of groups) {
      const holds = group.pages.includes(current);
      group.heading.classList.toggle("has-current", holds);
      if (holds) setOpen(group, true, false);
    }
    for (const [id, el] of items) {
      el.classList.toggle("on", id === current);
      if (id === current) {
        el.setAttribute("aria-current", "page");
        // Opened from the search or from outside the window: its button may be scrolled away.
        el.scrollIntoView?.({ block: "nearest" });
      } else {
        el.removeAttribute("aria-current");
      }
    }
    updateSearchRowHighlights();
    const token = ++rendering;
    const page_ = h("div", { class: "hub-page" });
    const renderer = opts.flowPages[def.id];
    let failed = false;
    try {
      if (renderer) {
        await renderer(page_, ctx);
      } else {
        page_.append(hero(def.id, def.title(), def.subtitle?.() ?? null));
        const container = h("div", { id: "settings-root" });
        page_.append(container);
        await opts.renderNotch(def.id, container);
      }
    } catch {
      failed = true;
    }
    if (token !== rendering) return;
    if (failed) {
      const leave = ctx.onLeave as (() => void) | undefined;
      try {
        leave?.();
      } catch {
        // Ignore cleanup failures from a broken page render.
      }
      ctx.onLeave = undefined;
      clear(page_);
      page_.append(
        hero(def.id, def.title(), def.subtitle?.() ?? null, [], true),
        errorState(
          t("Could not open this page"),
          t(
            "Something went wrong while loading this section. You can try again or switch to another page.",
          ),
          () => void show(def.id, targetAnchor),
          t("Try again"),
        ),
      );
    }
    clear(scroll);
    scroll.append(page_);
    let focusTarget: HTMLElement = mainPanel;
    if (targetAnchor) {
      const el = page_.querySelector(
        `[data-anchor="${targetAnchor}"]`,
      ) as HTMLElement | null;
      if (el) {
        el.scrollIntoView({
          behavior: prefersReducedMotion() ? "auto" : "smooth",
          block: "center",
        });
        el.classList.remove("hub-card-glowing");
        void el.offsetWidth;
        el.classList.add("hub-card-glowing");
        focusTarget = el;
      } else {
        scroll.scrollTop = 0;
      }
    } else {
      scroll.scrollTop = 0;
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
  mainPanel.append(topbar, scroll);

  let drawerOpen = false;
  let releaseDrawerTrap: (() => void) | null = null;

  function setPanelInert(inert: boolean) {
    (mainPanel as HTMLElement & { inert?: boolean }).inert = inert;
    if (inert) mainPanel.setAttribute("inert", "");
    else mainPanel.removeAttribute("inert");
  }

  function closeDrawer(restoreFocus = true) {
    if (!drawerOpen) return;
    drawerOpen = false;
    side.classList.remove("drawer-open");
    scrim.classList.remove("drawer-open");
    side.removeAttribute("aria-modal");
    navToggle.setAttribute("aria-expanded", "false");
    setPanelInert(false);
    releaseDrawerTrap?.();
    releaseDrawerTrap = null;
    if (restoreFocus) navToggle.focus();
  }

  function openDrawer() {
    if (drawerOpen) return;
    drawerOpen = true;
    side.classList.add("drawer-open");
    scrim.classList.add("drawer-open");
    side.setAttribute("aria-modal", "true");
    navToggle.setAttribute("aria-expanded", "true");
    setPanelInert(true);
    void side.offsetWidth;
    releaseDrawerTrap = trapFocus(side, {
      initialFocus: navClose,
      onEscape: () => closeDrawer(true),
    });
  }

  navToggle.addEventListener("click", () => {
    if (drawerOpen) closeDrawer(true);
    else openDrawer();
  });
  navClose.addEventListener("click", () => closeDrawer(true));
  scrim.addEventListener("click", () => closeDrawer(true));

  const narrowQuery =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 720px)")
      : null;
  narrowQuery?.addEventListener?.("change", (e: MediaQueryListEvent) => {
    if (!e.matches && drawerOpen) closeDrawer(false);
  });

  // Settings search field
  const searchInput = h("input", {
    class: "hub-search-input",
    type: "text",
    role: "combobox",
    "aria-autocomplete": "list",
    "aria-expanded": "false",
    "aria-controls": "hub-search-results",
    placeholder: t("Search settings"),
    "aria-label": t("Search settings"),
    spellcheck: "false",
  }) as HTMLInputElement;

  const searchClear = iconButton("x", tl("Clear search"), () => {
    searchInput.value = "";
    renderSearchResults();
    searchInput.focus();
  });
  searchClear.className = "hub-search-clear";
  searchClear.style.display = "none";

  const searchKbd = h("button", {
    type: "button",
    class: "hub-search-kbd",
    title: t("Open command palette (Ctrl+P)"),
    "aria-keyshortcuts": "Control+P",
    text: "Ctrl+P",
  });
  const searchKbdDesc = describeControl(
    searchKbd,
    tl("Open command palette (Ctrl+P)"),
    null,
    "hub-kbd-desc",
  );

  const searchBox = h(
    "div",
    { class: "hub-search" },
    icon("search"),
    searchInput,
    searchClear,
    searchKbd,
    searchKbdDesc,
  );
  searchBox.querySelector("svg")?.classList.add("hub-search-icon");
  side.append(searchBox);

  const groupsContainer = h("div", { class: "hub-groups" });
  const resultsContainer = h("div", {
    id: "hub-search-results",
    class: "hub-search-results",
    role: "listbox",
    "aria-label": t("Search results"),
    style: "display:none",
  });
  side.append(groupsContainer, resultsContainer);

  for (const group of SIDEBAR_GROUPS) {
    const pages = group.pages.filter(
      (id) =>
        (status.platform === "windows" || !WINDOWS_ONLY.has(id)) &&
        (pilotOn || !PILOT_PAGE_IDS.has(id)),
    );
    if (pages.length === 0) continue;
    for (const id of pages) visiblePages.add(id);
    const label = h("span", { text: group.title() });
    const heading = h(
      "button",
      {
        class: "hub-group",
        "aria-expanded": "false",
        "aria-controls": `hub-group-${group.id}`,
      },
      label,
      icon("chevronRight"),
    );
    const list = h("div", { class: "hub-section-list" });
    const body = h(
      "div",
      { class: "hub-section-body", id: `hub-group-${group.id}` },
      list,
    );
    const section = h(
      "div",
      { class: "hub-section", role: "group", "aria-label": group.title() },
      heading,
      body,
    );
    const entry: SidebarGroup = {
      id: group.id,
      title: group.title,
      pages,
      section,
      heading,
      label,
    };
    groups.push(entry);
    groupsContainer.append(section);
    for (const id of pages) {
      const p = ALL_BY_ID.get(id);
      if (!p) continue;
      const b = h("button", {
        type: "button",
        class: "hub-item",
        onclick: () => {
          const fromDrawer = drawerOpen;
          closeDrawer(true);
          void show(p.id, undefined, { userInitiated: !fromDrawer });
        },
      });
      const itemLabel = h("span", { text: p.title() });
      b.append(icon(p.icon), itemLabel);
      items.set(p.id, b);
      labels.set(p.id, itemLabel);
      list.append(b);
    }
    heading.addEventListener("click", () => {
      const open = !section.classList.contains("open");
      setOpen(entry, open, true);
      if (open) openGroups.add(group.id);
      else openGroups.delete(group.id);
      saveOpenGroups(openGroups);
    });
    setOpen(entry, openGroups.has(group.id), false);
  }

  // Up and Down walk what is on screen (headings and the open groups' pages), Home and End jump
  // to its ends; Tab still works.
  groupsContainer.addEventListener("keydown", (e) => {
    const list = groups.flatMap((group) => [
      group.heading,
      ...(group.section.classList.contains("open")
        ? group.pages.flatMap((id) => {
            const item = items.get(id);
            return item ? [item] : [];
          })
        : []),
    ]);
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
  });

  function scheduleSearchAnnouncement(message: string) {
    if (searchAnnounceTimer !== null) {
      globalThis.clearTimeout(searchAnnounceTimer);
      searchAnnounceTimer = null;
    }
    const timer = globalThis.setTimeout(() => {
      searchAnnounceTimer = null;
      announce(message, { politeness: "polite" });
    }, 250);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as { unref(): void }).unref();
    }
    searchAnnounceTimer = timer;
  }

  function renderSearchResults() {
    clear(resultsContainer);
    searchRows.clear();
    renderedSearchRows = [];
    selectedSearchIndex = -1;
    if (searchAnnounceTimer !== null) {
      globalThis.clearTimeout(searchAnnounceTimer);
      searchAnnounceTimer = null;
    }
    const query = searchInput.value.trim();
    if (!query) {
      searchClear.style.display = "none";
      searchKbd.style.display = "";
      resultsContainer.style.display = "none";
      groupsContainer.style.display = "";
      searchInput.setAttribute("aria-expanded", "false");
      searchInput.removeAttribute("aria-activedescendant");
      searchHits = [];
      return;
    }
    searchClear.style.display = "";
    searchKbd.style.display = "none";
    groupsContainer.style.display = "none";
    resultsContainer.style.display = "";
    searchInput.setAttribute("aria-expanded", "true");
    searchInput.removeAttribute("aria-activedescendant");
    const pageDescriptors = visibleSearchPages(status.platform, pilotOn);
    searchHits = searchSettings(
      query,
      (pageId) => ALL_BY_ID.get(pageId)?.title() ?? pageId,
      {
        pages: pageDescriptors,
        visiblePages,
        platform: status.platform,
      },
    );
    if (searchHits.length === 0) {
      const emptyMsg = t("No setting found");
      resultsContainer.append(
        statusBanner({
          class: "hub-search-empty",
          text: emptyMsg,
          silent: true,
        }),
      );
      scheduleSearchAnnouncement(emptyMsg);
      return;
    }

    const pageHits = searchHits.filter((hit) => hit.kind === "page");
    const settingHits = searchHits.filter((hit) => hit.kind === "setting");

    const appendGroup = (headingText: string, hits: SettingsSearchHit[]) => {
      if (hits.length === 0) return;
      const groupEl = h(
        "div",
        { class: "hub-search-group" },
        h("div", { class: "hub-search-group-title", text: headingText }),
      );
      for (const hit of hits) {
        const pageDef = ALL_BY_ID.get(hit.entry.page);
        const rowIndex = renderedSearchRows.length;
        const row = h("button", {
          type: "button",
          class: "hub-search-row",
          id: `hub-search-option-${rowIndex}`,
          role: "option",
          "aria-selected": "false",
        });
        row.append(icon(pageDef?.icon ?? "sliders"));
        const textContainer = h("div", { class: "hub-search-row-text" });
        const titleText =
          hit.kind === "page" ? hit.entry.title : t(hit.entry.title);
        const pageTitle = pageDef?.title() ?? "";
        const subtitleText =
          hit.kind === "page"
            ? (hit.groupTitle ?? "")
            : hit.label
              ? `${pageTitle} › ${hit.label}`
              : pageTitle;
        const rowTitle = h("div", {
          class: "hub-search-row-title",
          text: titleText,
        });
        const rowSubtitle = h("div", {
          class: "hub-search-row-subtitle",
          text: subtitleText,
        });
        textContainer.append(rowTitle, rowSubtitle);
        row.append(textContainer);
        row.addEventListener("click", () => {
          selectedSearchIndex = rowIndex;
          updateSearchRowHighlights();
          activateSearchHit(hit);
        });
        renderedSearchRows.push({ hit, el: row });
        groupEl.append(row);
      }
      resultsContainer.append(groupEl);
    };

    appendGroup(t("Pages"), pageHits);
    appendGroup(t("Settings"), settingHits);
    scheduleSearchAnnouncement(
      searchHits.length === 1
        ? "1 resultado encontrado"
        : `${searchHits.length} resultados encontrados`,
    );

    if (renderedSearchRows.length > 0) {
      selectedSearchIndex = 0;
      updateSearchRowHighlights();
    }
  }

  function moveSearchSelection(nextIndex: number, focusRow: boolean) {
    if (renderedSearchRows.length === 0) return;
    selectedSearchIndex = Math.min(
      renderedSearchRows.length - 1,
      Math.max(0, nextIndex),
    );
    updateSearchRowHighlights();
    const target = renderedSearchRows[selectedSearchIndex].el;
    target.scrollIntoView?.({ block: "nearest" });
    if (focusRow) target.focus?.();
  }

  searchInput.addEventListener("input", renderSearchResults);
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (searchInput.value) {
        e.stopPropagation?.();
        searchInput.value = "";
        renderSearchResults();
      }
    } else if (e.key === "ArrowDown") {
      if (renderedSearchRows.length > 0) {
        e.preventDefault();
        moveSearchSelection(selectedSearchIndex + 1, false);
      }
    } else if (e.key === "ArrowUp") {
      if (renderedSearchRows.length > 0) {
        e.preventDefault();
        moveSearchSelection(selectedSearchIndex - 1, false);
      }
    } else if (e.key === "Enter") {
      const target = renderedSearchRows[Math.max(selectedSearchIndex, 0)];
      if (target) {
        e.preventDefault();
        activateSearchHit(target.hit);
      }
    }
  });

  resultsContainer.addEventListener("keydown", (e) => {
    if (renderedSearchRows.length === 0) return;
    const currentIdx = renderedSearchRows.findIndex(
      (r) => r.el === document.activeElement,
    );
    const base = currentIdx >= 0 ? currentIdx : selectedSearchIndex;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      moveSearchSelection(base + 1, true);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moveSearchSelection(base - 1, true);
    } else if (e.key === "Home") {
      e.preventDefault();
      moveSearchSelection(0, true);
    } else if (e.key === "End") {
      e.preventDefault();
      moveSearchSelection(renderedSearchRows.length - 1, true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation?.();
      searchInput.value = "";
      renderSearchResults();
      searchInput.focus?.();
    }
  });

  onLanguageChange(() => {
    skipLink.textContent = t("Skip to main content");
    searchInput.placeholder = t("Search settings");
    searchInput.setAttribute("aria-label", t("Search settings"));
    navToggle.setAttribute("aria-label", t("Open navigation"));
    navToggle.title = t("Open navigation");
    navClose.setAttribute("aria-label", t("Close navigation"));
    navClose.title = t("Close navigation");
    searchClear.title = t("Clear search");
    searchClear.setAttribute("aria-label", t("Clear search"));
    resultsContainer.setAttribute("aria-label", t("Search results"));
    searchKbd.title = t("Open command palette (Ctrl+P)");
    if ((searchInput.value ?? "").trim()) renderSearchResults();
  });

  const commandIndex = createCommandIndex({
    getPages: () => visibleSearchPages(status.platform, pilotOn),
    getPageTitle: (pageId) => ALL_BY_ID.get(pageId)?.title() ?? pageId,
    getPageIcon: (pageId) => ALL_BY_ID.get(pageId)?.icon ?? "sliders",
    getVisiblePages: () => visiblePages,
    getPlatform: () => status.platform,
    getDictationEnabled: () => status.prefs.enabled,
  });

  const palette = createCommandPalette({
    index: commandIndex,
    navigate: (page, anchor, target) =>
      void show(page, anchor, { userInitiated: true, target }),
    setPrefs: (change) => ctx.setPrefs(change),
    getDictationEnabled: () => status.prefs.enabled,
  });

  searchKbd.addEventListener("click", () => {
    palette.open();
  });

  const onWindowKeyDown = (e: KeyboardEvent) => {
    if (
      (e.ctrlKey || e.metaKey) &&
      !e.altKey &&
      !e.shiftKey &&
      (e.key === "p" || e.key === "P" || e.key === "k" || e.key === "K")
    ) {
      e.preventDefault();
      e.stopPropagation();
      palette.toggle();
    }
  };
  window.addEventListener("keydown", onWindowKeyDown);
  activeHubPaletteCleanup = () => {
    palette.destroy();
    if (typeof window.removeEventListener === "function") {
      window.removeEventListener("keydown", onWindowKeyDown);
    }
  };

  side.append(
    h("div", { class: "spacer" }),
    statusLine,
    h("div", { class: "hub-version", text: `${PRODUCT_NAME} ${opts.version}` }),
  );

  clear(root);
  root.append(skipLink, scrim, side, mainPanel);
  drawStatus();
  await show(current);

  void onEvent<boolean>("hub-visible", (visible) => {
    if (visible) palette.invalidate();
  });
  void onEvent("tasks-changed", () => {
    palette.invalidate();
  });
  void onEvent<string>("hub-page", (page) => {
    const id = (page === "settings" ? "flowsettings" : page) as PageId;
    if (ALL_BY_ID.has(id)) void show(id);
  });
  void onEvent<FlowPrefs>("flow-prefs", (prefs) => {
    status = { ...status, prefs };
    drawStatus();
  });
  void onEvent<ModelsStatus>("speech-models", (models) => {
    status = { ...status, models };
    drawStatus();
  });
  return {
    redraw: () => {
      for (const p of ALL) {
        const label = labels.get(p.id);
        if (label) label.textContent = p.title();
      }
      for (const group of groups) {
        group.label.textContent = group.title();
        group.section.setAttribute("aria-label", group.title());
      }
      drawStatus();
      void show(current);
    },
    current: () => current,
    openPalette: () => palette.open(),
    closePalette: () => palette.close(),
  };
}
