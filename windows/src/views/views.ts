// Island views — DOM ports of IslandViewContent.swift. Paddings, font sizes,
// colours and wording are copied from the Swift views so both platforms read
// identically.

import {
  h,
  svg,
  clear,
  dot,
  highlightRow,
  listRows,
  openRow,
  scrollableRegion,
  setPressed,
} from "./dom";
import { announce } from "../core/live-region";
import {
  isBlockedByOpenOverlay,
  trapFocus,
  wirePopupMenu,
  wireTablist,
  type ReleaseTrapOptions,
} from "./a11y";
import { ICONS } from "./icons";
import {
  alternarConcentracao,
  assinarConcentracao,
  lerConcentracao,
  rotuloDoItemConcentracao,
} from "../island/concentracao";
import { Ticker } from "./ticker";
import { collectAttentionFromState } from "../core/attention";
import { State, type AgentTask } from "../core/state";
import { isExternalDelegationTool } from "../core/nanobot";
import { washRGBA, type IslandViewName, type Wash } from "../core/layout";
import { pruneMiniBots } from "../mochi/minibots";
import { buildPill } from "./pills";
import type { PainelArea } from "../core/painel";
import type { IntegrationCardHooks } from "./integrations";
import { pillDefinition, sessionSubtitle } from "../core/pills";
import {
  agyPillVisible,
  buildPlanPill,
  claudePillVisible,
  codexPillVisible,
  planCardOpen,
  refreshAgyPlanUsage,
  refreshCodexPlanUsage,
} from "./usage";
import type { PlanCard } from "./plan-card";
import { lastTextStep } from "../core/diff";
import { Bridge, GoogleBridge } from "../core/bridge";
import type { SpotifyPillHost } from "./spotify";
import { MUSIC_IDS } from "../core/spotify";
import { ehAgente } from "../core/meu-dia-ilha";
import { PLAYER_ID } from "../core/music";
import { COUCOUDORO_ID } from "../core/coucoudoro";
import { AVISOS_WINDOWS_ID } from "../core/avisos-windows-id";
import { WHATSAPP_ID } from "../core/whatsapp";
import { MAIL_ID, type MailCardData } from "../core/mail";
import { focusTargetLabel, resolveJumpTarget } from "../core/compact";
import { language, N_, t, tl, type Msg } from "../i18n/runtime";
import type { ViewCommand } from "../island/shortcuts";

export interface ViewActions {
  setView(v: IslandViewName): void;
  /** "Cancel" on a dropped file: forgets it and goes back home. */
  cancelDrop(): void;
  /** Opens a draft with the dropped file in classic Outlook. */
  draftDroppedFile(): Promise<void>;
  collapse(): void;
  /** Folds a waiting card to the compact island without answering it. */
  foldApproval(): void;
  setFocus(id: string): void;
  openTerminal(): void;
  /** The ↗ button: opens whatever the focused pill points at. */
  openTarget(): void;
  openUrl(url: string): void;
  decide(d: "allow" | "deny" | "always"): void;
  /** Answers the question Claude Code asked: question text → chosen label. */
  answer(answers: Record<string, string | string[]>): void;
  /** Hands the pending request back to the terminal. */
  answerInTerminal(): void;
  toggleSound(): void;
  setVolume(v: number): void;
  setAutoClose(seconds: number): void;
  openSettingsWindow(page?: string): void;
  blip(): void;
  /** The island takes the keyboard (a text field in a card) or gives it back. */
  keyboard(on: boolean): void;
  /** Something is being typed in a card: the island stays open until it is sent or cleared. */
  holdOpen(on: boolean): void;
  /** A Claude Code session was started from the launch card: Mochi is pleased, the island folds. */
  launched(): void;
  /** The big panel shrinks back to the island it grew from. */
  closePainel(): void;
  /** Opens or closes the Big Panel from the Island header or companion control. */
  togglePainel?(): void;
  /** The header's "⋯" menu opened or closed: the island makes room for it under the island. */
  menuOpenChanged?(open: boolean): void;
  /** Opens or closes the on-demand companion action popover. */
  toggleCompanionMenu?(trigger: HTMLElement): void;
  /** Brings up the card a session is waiting on (the big panel's "Show the card"). */
  showCardFor(pillId: string): void;
  /** The big panel's "Ask Lumen": it shrinks and the chat opens with the field focused. */
  openChat(): void;
  /** A fala's "Ver meu dia" or "Responder": the island grows into the big panel, on that tab. */
  openPainelAt(area: PainelArea): void;
}

export interface ViewHost {
  el: HTMLElement;
  sync(): void;
  /** Called when the view becomes active, for views with a text field. */
  focus?(): void;
  /** Pre-fills the view's text field without submitting it, keeping the user in control. */
  prefill?(text: string): void;
  /** Called every frame while the view is on screen. True = needs another frame. */
  tick?(nowMs: number): boolean | undefined;
  /** Ctrl+O / Ctrl+E / Y / N while the view is on screen (island/shortcuts.ts). */
  command?(command: ViewCommand): unknown;
  /** Called by the Island when the view enters or leaves active display. */
  setActive?(active: boolean, opts?: { restoreFocus?: boolean }): void;
}

export interface HeaderHost extends ViewHost {
  menuEl: HTMLElement;
  closeMenu(): void;
}

// ── Shared pieces ─────────────────────────────────────────────────────────────

function card(wash: Wash, ...children: (Node | string)[]): HTMLElement {
  const el = h("div", { class: wash ? "card wash" : "card" }, ...children);
  if (wash) el.style.setProperty("--wash", washRGBA(wash));
  return el;
}

function btn(
  label: string | Msg,
  kind: "primary" | "secondary",
  onClick: () => void,
  kbd?: string,
): HTMLButtonElement {
  return h(
    "button",
    { type: "button", class: `btn ${kind}`, onclick: onClick },
    h("span", { text: label }),
    kbd ? h("span", { class: "kbd", text: kbd }) : null,
  );
}

/** AgentWho — coloured dot + task name + grey label. */
function agentWho(task: AgentTask | null, label: string): HTMLElement {
  const row = h("div", { class: "who-row" });
  if (task) {
    row.append(dot(task.color, 8), h("span", { class: "n", text: task.name }));
  }
  row.append(h("span", { text: label }));
  return row;
}

function stack(
  padLeft: number,
  padRight: number,
  ...children: Node[]
): HTMLElement {
  const el = h("div", { class: "stack" }, ...children);
  el.style.padding = `4px ${padRight}px 4px ${padLeft}px`;
  return el;
}

// ── Header ────────────────────────────────────────────────────────────────────

export function buildHeader(
  actions: ViewActions,
  panel?: HTMLElement,
): HeaderHost {
  const tabHome = h(
    "button",
    {
      type: "button",
      class: "tab",
      title: tl("Overview"),
      "aria-label": tl("Overview"),
      onclick: () => go("overview"),
    },
    svg(ICONS.house, 17),
  );
  const tabChat = h(
    "button",
    {
      type: "button",
      class: "tab",
      title: tl("Ask"),
      "aria-label": tl("Ask"),
      onclick: () => go("prompt"),
    },
    svg(ICONS.bubbleRound, 19),
  );
  // Captura rápida de tarefas direto pela barra superior (apenas ícone no padrão .tab).
  const tabTasks = h(
    "button",
    {
      type: "button",
      class: "tab",
      title: "Nova tarefa",
      "aria-label": "Nova tarefa",
      onclick: () => go("taskCapture"),
    },
    svg(ICONS.taskCheck, 16, { stroke: 1.75 }),
  );
  // A agenda das agendas conectadas (e o clima, se ligado): próximo compromisso, lista e mês.
  const tabAgenda = h(
    "button",
    {
      type: "button",
      class: "tab",
      title: tl("Agenda"),
      "aria-label": tl("Agenda"),
      onclick: () => go("agenda"),
    },
    svg(ICONS.calendarLine, 16, { stroke: 1.7 }),
  );

  const meuDiaBadge = h("span", {
    class: "header-meu-dia-badge",
    "aria-hidden": "true",
  });
  const meuDiaBtn = h(
    "button",
    {
      type: "button",
      class: "header-meu-dia",
      title: tl("Open My Day · Ctrl+Alt+B"),
      "aria-label": "Abrir Meu Dia",
      onclick: () => {
        maisPopup.close(false);
        actions.blip();
        actions.openPainelAt("dia");
      },
    },
    svg(ICONS.sun, 13, { stroke: 2.1 }),
    h("span", { class: "header-meu-dia-label", text: tl("My Day") }),
    meuDiaBadge,
  );

  const maisBtn = h(
    "button",
    {
      type: "button",
      class: "hit-target header-mais-btn",
      id: "header-mais-btn",
      title: "Mais",
      "aria-label": "Mais opções",
    },
    svg(ICONS.ellipsis, 16),
  );

  // Folds back to the compact island now, without waiting for the timer (the
  // Mac's ✕). A card waiting for an answer keeps the island open: no ✕ then.
  const closeBtn = h(
    "button",
    {
      type: "button",
      class: "close hit-target",
      title: tl("Close"),
      "aria-label": tl("Close"),
      onclick: () => {
        maisPopup.close(false);
        actions.collapse();
      },
    },
    svg(ICONS.xmark, 17),
  );

  // Secondary utilities and Hub shortcuts live in the "Mais" popover so the
  // expanded header stays uncluttered within EXPANDED_W = 640.
  function makeMenuItem(opts: {
    action: string;
    label: string | Msg;
    icon: keyof typeof ICONS;
    stroke?: number;
    extraClass?: string;
    onSelect: () => void;
  }): { btn: HTMLElement; iconSlot: HTMLElement; labelEl: HTMLElement } {
    const iconSlot = h(
      "span",
      { class: "header-mais-icon", "aria-hidden": "true" },
      svg(
        ICONS[opts.icon],
        15,
        opts.stroke ? { stroke: opts.stroke } : undefined,
      ),
    );
    const labelEl = h("span", {
      class: "header-mais-label",
      text: opts.label,
    });
    const cls = opts.extraClass
      ? `header-mais-item hit-target ${opts.extraClass}`
      : "header-mais-item hit-target";
    const btn = h(
      "button",
      {
        type: "button",
        class: cls,
        "data-mais-action": opts.action,
        onclick: (e) => {
          e.stopPropagation();
          maisPopup.close(false);
          opts.onSelect();
        },
      },
      iconSlot,
      labelEl,
    );
    return { btn, iconSlot, labelEl };
  }

  const itemNotes = makeMenuItem({
    action: "notes",
    label: "Anotador (Hub)",
    icon: "notepad",
    stroke: 1.7,
    onSelect: () => openHub("notes"),
  });
  const itemMail = makeMenuItem({
    action: "mail",
    label: "E-mail (Hub)",
    icon: "envelope",
    stroke: 1.7,
    onSelect: () => openHub("mailOverview"),
  });
  const itemOcr = makeMenuItem({
    action: "ocr",
    label: "Copiar texto da tela",
    icon: "textScan",
    stroke: 1.7,
    onSelect: () => {
      actions.blip();
      actions.collapse();
      void Bridge.ocrBegin();
    },
  });
  const itemClipboard = makeMenuItem({
    action: "clipboard",
    label: "Área de transferência",
    icon: "clipboardList",
    stroke: 1.7,
    onSelect: () => go("clipboard"),
  });
  const itemDrop = makeMenuItem({
    action: "upload",
    label: tl("Drop"),
    icon: "plus",
    onSelect: () => go("upload"),
  });
  const itemLaunch = makeMenuItem({
    action: "launch",
    label: "Nova sessão Claude Code",
    icon: "terminal",
    stroke: 1.7,
    onSelect: () => go("launch"),
  });
  const itemPainel = makeMenuItem({
    action: "painel",
    label: "Painel grande",
    icon: "expand",
    stroke: 1.7,
    extraClass: "header-painel-btn",
    onSelect: () => {
      actions.blip();
      actions.togglePainel?.();
    },
  });
  const itemCompanion = makeMenuItem({
    action: "companion",
    label: "Ações do companheiro",
    icon: "ellipsis",
    extraClass: "header-companion-menu-btn",
    onSelect: () => {
      actions.blip();
      actions.toggleCompanionMenu?.(maisBtn);
    },
  });
  const itemSound = makeMenuItem({
    action: "sound",
    label: "Silenciar",
    icon: "speakerLine",
    stroke: 1.6,
    onSelect: () => actions.toggleSound(),
  });
  // AP05: liga a concentração por uma hora ou encerra a que está em curso (o rótulo mostra até quando).
  const itemFoco = makeMenuItem({
    action: "concentracao",
    label: tl("Focus for 1 h"),
    icon: "bellSlash",
    stroke: 1.6,
    onSelect: () => {
      actions.blip();
      void alternarConcentracao();
    },
  });
  assinarConcentracao((estado) => {
    itemFoco.labelEl.textContent = rotuloDoItemConcentracao(estado, Date.now());
  });
  const itemSettings = makeMenuItem({
    action: "settings",
    label: "Ajustes",
    icon: "gearLine",
    stroke: 1.6,
    extraClass: "header-mais-item--muted",
    onSelect: () => openHub("general"),
  });

  const maisMenu = h(
    "div",
    {
      id: "header-mais-menu",
      class: "header-mais-menu",
      hidden: true,
    },
    itemNotes.btn,
    itemMail.btn,
    itemOcr.btn,
    itemClipboard.btn,
    itemDrop.btn,
    itemLaunch.btn,
    itemPainel.btn,
    itemCompanion.btn,
    h("div", { class: "header-mais-sep", role: "separator" }),
    itemSound.btn,
    itemFoco.btn,
    itemSettings.btn,
  );
  maisMenu.hidden = true;
  const stopBubble = (e: Event) => e.stopPropagation();
  maisMenu.addEventListener("mousedown", stopBubble);
  maisMenu.addEventListener("pointerdown", stopBubble);

  const maisPopup = wirePopupMenu({
    trigger: maisBtn,
    menu: maisMenu,
    id: "header-mais-menu",
    label: "Mais opções",
    stopTriggerPropagation: true,
    onOpen: () => {
      actions.blip();
      maisMenu.hidden = false;
      maisMenu.removeAttribute("hidden");
      maisBtn.classList.add("on");
      actions.holdOpen(true);
      actions.menuOpenChanged?.(true);
      // AP05: o rótulo da concentração mostra o prazo real, então lê o Rust ao abrir.
      void lerConcentracao();
    },
    onClose: () => {
      maisMenu.hidden = true;
      maisMenu.setAttribute("hidden", "");
      maisBtn.classList.remove("on");
      actions.holdOpen(false);
      actions.menuOpenChanged?.(false);
    },
  });

  // Plan usage pills (off by default): before Meu Dia, Claude first, as on the Mac.
  const claudePill = buildPlanPill("claude");
  const codexPill = buildPlanPill("codex");
  const agyPill = buildPlanPill("agy");
  const planPills = h(
    "div",
    { class: "plan-pills" },
    claudePill.el,
    codexPill.el,
    agyPill.el,
  );
  let codexShown = false;
  let agyShown = false;

  function go(v: IslandViewName) {
    maisPopup.close(false);
    actions.blip();
    actions.setView(v);
  }

  function openHub(page: "notes" | "mailOverview" | "general") {
    maisPopup.close(false);
    actions.blip();
    actions.openSettingsWindow(page);
  }

  type HeaderTabKey = "overview" | "prompt" | "taskCapture" | "agenda";
  function activeTabKey(v: IslandViewName): HeaderTabKey | null {
    if (v === "overview" || v === "empty") return "overview";
    if (v === "prompt") return "prompt";
    if (v === "taskCapture" || v === "taskConfirm") return "taskCapture";
    if (v === "agenda") return "agenda";
    return null;
  }

  const tabListEl = h(
    "div",
    { class: "tabs-list" },
    tabHome,
    tabChat,
    tabTasks,
    tabAgenda,
  );
  const headerActions = h(
    "div",
    { class: "header-actions" },
    planPills,
    meuDiaBtn,
    maisBtn,
    closeBtn,
  );
  const el = h(
    "header",
    { id: "header" },
    h(
      "nav",
      { class: "tabs", "aria-label": tl("Island navigation") },
      tabListEl,
    ),
    headerActions,
    maisMenu,
  );

  const tablist = wireTablist<HeaderTabKey>({
    tablist: tabListEl,
    panel,
    panelId: panel?.id || "views",
    tabs: [
      { key: "overview", tab: tabHome, id: "island-tab-overview" },
      { key: "prompt", tab: tabChat, id: "island-tab-prompt" },
      { key: "taskCapture", tab: tabTasks, id: "island-tab-tasks" },
      { key: "agenda", tab: tabAgenda, id: "island-tab-agenda" },
    ],
    active: activeTabKey(State.view),
    onSelect: (key) => go(key),
  });

  return {
    el,
    menuEl: maisMenu,
    closeMenu() {
      maisPopup.close(false);
    },
    sync() {
      const v = State.view;
      tabHome.classList.toggle("on", v === "overview" || v === "empty");
      tabChat.classList.toggle("on", v === "prompt");
      tabTasks.classList.toggle(
        "on",
        v === "taskCapture" || v === "taskConfirm",
      );
      tabAgenda.classList.toggle("on", v === "agenda");
      tablist.sync(activeTabKey(v));

      itemDrop.btn.classList.toggle("on", v === "upload");
      itemLaunch.btn.classList.toggle("on", v === "launch");
      itemClipboard.btn.classList.toggle("on", v === "clipboard");
      itemOcr.btn.classList.toggle("on", v === "ocr");
      itemPainel.btn.classList.toggle("on", v === "painel");
      clear(itemSound.iconSlot);
      itemSound.iconSlot.append(
        svg(
          State.settings.soundEnabled
            ? ICONS.speakerLine
            : ICONS.speakerSlashLine,
          15,
          { stroke: 1.6 },
        ),
      );
      itemSound.labelEl.textContent = State.settings.soundEnabled
        ? "Silenciar"
        : "Ativar som";

      closeBtn.style.display = State.pendingApproval ? "none" : "";
      const attention = collectAttentionFromState();
      meuDiaBadge.textContent =
        attention.total > 0 ? String(attention.total) : "";
      meuDiaBadge.style.display = attention.total > 0 ? "" : "none";
      meuDiaBtn.setAttribute("aria-label", attention.ariaSummary);
      syncPlanPills();
      if (v === "painel" || State.mode !== "expanded") {
        maisPopup.close(false);
      }
      el.style.opacity = v === "confused" ? "0" : "";
      // The big panel has its own top: the character, the tabs and the pills.
      el.style.display = v === "painel" ? "none" : "";
    },
  };

  function syncPlanPills() {
    const claudeOn = claudePillVisible();
    const codexOn = codexPillVisible();
    const agyOn = agyPillVisible();
    claudePill.el.style.display = claudeOn ? "" : "none";
    codexPill.el.style.display = codexOn ? "" : "none";
    agyPill.el.style.display = agyOn ? "" : "none";
    planPills.classList.toggle("on", claudeOn || codexOn || agyOn);
    // Two or more pills: the right side tightens so it still clears the screen edge.
    headerActions.classList.toggle(
      "both-plans",
      [claudeOn, codexOn, agyOn].filter(Boolean).length > 1,
    );
    if (claudeOn) claudePill.sync();
    if (codexOn) codexPill.sync();
    if (agyOn) agyPill.sync();
    // Codex is asked when its pill comes into view (stale answers only).
    const shown = codexOn && State.mode === "expanded";
    if (shown && !codexShown) refreshCodexPlanUsage();
    codexShown = shown;
    // Antigravity too, on its own.
    const agyShownNow = agyOn && State.mode === "expanded";
    if (agyShownNow && !agyShown) refreshAgyPlanUsage();
    agyShown = agyShownNow;
  }
}

// ── Overview ──────────────────────────────────────────────────────────────────

let meuDiaMod: Promise<typeof import("./meu-dia")> | null = null;
const loadMeuDia = () =>
  (meuDiaMod ??= import("./meu-dia").catch((err) => {
    meuDiaMod = null;
    throw err;
  }));

let planCardMod: Promise<typeof import("./plan-card")> | null = null;
const loadPlanCard = () =>
  (planCardMod ??= import("./plan-card").catch((err) => {
    planCardMod = null;
    throw err;
  }));

let diffMod: Promise<typeof import("./diff")> | null = null;
const loadDiff = () =>
  (diffMod ??= import("./diff").catch((err) => {
    diffMod = null;
    throw err;
  }));

let integrationsMod: Promise<typeof import("./integrations")> | null = null;
const loadIntegrations = () =>
  (integrationsMod ??= import("./integrations").catch((err) => {
    integrationsMod = null;
    throw err;
  }));

let calendarMod: Promise<typeof import("./calendar")> | null = null;
const loadCalendar = () =>
  (calendarMod ??= import("./calendar").catch((err) => {
    calendarMod = null;
    throw err;
  }));

let spotifyMod: Promise<typeof import("./spotify")> | null = null;
const loadSpotify = () =>
  (spotifyMod ??= import("./spotify").catch((err) => {
    spotifyMod = null;
    throw err;
  }));

let musicMod: Promise<typeof import("./music")> | null = null;
const loadMusic = () =>
  (musicMod ??= import("./music").catch((err) => {
    musicMod = null;
    throw err;
  }));

let coucoudoroMod: Promise<typeof import("./coucoudoro")> | null = null;
const loadCoucoudoro = () =>
  (coucoudoroMod ??= import("./coucoudoro").catch((err) => {
    coucoudoroMod = null;
    throw err;
  }));

let mailMod: Promise<typeof import("./mail")> | null = null;
const loadMail = () =>
  (mailMod ??= import("./mail").catch((err) => {
    mailMod = null;
    throw err;
  }));

let whatsappMod: Promise<typeof import("./whatsapp")> | null = null;
const loadWhatsApp = () =>
  (whatsappMod ??= import("./whatsapp").catch((err) => {
    whatsappMod = null;
    throw err;
  }));

let avisosMod: Promise<typeof import("./avisos-windows")> | null = null;
const loadAvisos = () =>
  (avisosMod ??= import("./avisos-windows").catch((err) => {
    avisosMod = null;
    throw err;
  }));

async function paintGoogleAgenda(slot: HTMLElement): Promise<void> {
  clear(slot);
  slot.append(h("div", { class: "int-status", text: "Google Agenda" }));
  let cal: typeof import("./calendar");
  try {
    cal = await loadCalendar();
  } catch {
    return;
  }
  try {
    const snap = await GoogleBridge.agendaSnapshot();
    clear(slot);
    slot.append(
      cal.googleAgendaCard({
        state: snap.state,
        accountEmail: snap.accountEmail,
        calendarName: snap.calendarName,
        stale: snap.stale,
        events: snap.events,
      }),
    );
  } catch {
    clear(slot);
    slot.append(
      cal.googleAgendaCard({
        state: "offline",
        accountEmail: null,
        calendarName: "principal",
        stale: false,
        events: [],
      }),
    );
  }
}

interface CardHost {
  el: HTMLElement;
  sync(): void;
}

type MeuDiaCardHost = CardHost & { refresh(): void };

function buildOverview(
  actions: ViewActions,
  onHeightChange: () => void,
): ViewHost {
  /** The diff open in the left card (a FileDiff id), as activeDiffId on macOS. */
  let activeDiffId: number | null = null;
  const closeDiff = () => {
    if (activeDiffId == null) return;
    activeDiffId = null;
    State.notify();
  };
  const ticker = new Ticker((diffId) => {
    actions.blip();
    activeDiffId = diffId;
    State.notify();
  });
  const who = h("div", { class: "who" });
  const tickerBody = h("div", { class: "card-body" }, who, ticker.el);
  const leftBody = h("div", { class: "left-body" });
  const jump = h(
    "button",
    {
      class: "icon-btn jump",
      title: tl("Open"),
      onclick: () => actions.openTarget(),
    },
    svg(ICONS.arrowUpRight, 12),
  );
  const left = card(null, leftBody, jump);
  const pills = h("div", { class: "pills" });
  const right = card(null, pills);
  // Opened from a plan pill in the header: stands in for the left card.
  let plan: PlanCard | null = null;
  let planTimer: number | null = null;
  // Stateful overview cards are lazily imported and constructed on first focus,
  // then cached in place so sliders, timers, drafts, and search fields keep state.
  let spotifyCard: CardHost | null = null;
  let musicCard: CardHost | null = null;
  let spotifyPill: SpotifyPillHost | null = null;
  let coucoudoroCard: CardHost | null = null;
  let coucoudoroPill: { sync(): void } | null = null;
  let mailCard: CardHost | null = null;
  let whatsappCard: CardHost | null = null;
  let avisosCard: CardHost | null = null;
  // Meu dia: mensagens, agenda e tarefas. Fica no lugar dos agentes na aba inicial.
  let meuDiaCard: MeuDiaCardHost | null = null;

  // Resolved module caches for stateless renderers and pills.
  let diffModLoaded: typeof import("./diff") | null = null;
  let integrationsModLoaded: typeof import("./integrations") | null = null;
  let spotifyModLoaded: typeof import("./spotify") | null = null;
  let coucoudoroModLoaded: typeof import("./coucoudoro") | null = null;

  let leftLoadSeq = 0;
  let loadingCardKey: string | null = null;
  let pillLoadSeq = 0;

  const el = h(
    "div",
    { class: "view overview" },
    h("div", { class: "left" }, left),
    h("div", { class: "right" }, right),
  );

  let pillIds = "";
  let detailOpen = false;
  let lastFocus: string | null = null;
  let mode:
    | "ticker"
    | "card"
    | "plan"
    | "diff"
    | "spotify"
    | "music"
    | "whatsapp"
    | "avisos"
    | "mail"
    | "coucoudoro"
    | "dia"
    | null = null;
  let cardKey = "";
  /** The list row highlighted at the last sync, to scroll only when it moves. */
  let shownSelection: number | null = null;

  // Leaving the overview or folding the island closes the diff, as on macOS.
  State.subscribe(() => {
    if (
      activeDiffId != null &&
      (State.view !== "overview" || State.mode !== "expanded")
    ) {
      activeDiffId = null;
    }
  });
  // Escape steps back out of the diff before it closes the island. Listen on
  // `document` (bubble) so open overlays handle Escape first while this still
  // runs before `window` (`Island.wireKeyboard`) despite lazy view creation.
  document.addEventListener("keydown", (e) => {
    if (
      e.defaultPrevented ||
      e.key !== "Escape" ||
      activeDiffId == null ||
      State.view !== "overview" ||
      State.mode !== "expanded" ||
      isBlockedByOpenOverlay(el)
    ) {
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    closeDiff();
  });

  const hooks: IntegrationCardHooks = {
    get detailOpen() {
      return detailOpen;
    },
    openDetail() {
      detailOpen = true;
      cardKey = "";
      State.notify();
    },
    closeDetail() {
      detailOpen = false;
      cardKey = "";
      State.notify();
    },
    openSettings: () => actions.openSettingsWindow(),
    openGithubDraft: () => actions.setView("githubDraft"),
  };

  /** The countdowns move every 30 s while a card is open, and only then. */
  function syncPlanTimer(open: boolean) {
    const stop = () => {
      if (planTimer != null) window.clearInterval(planTimer);
      planTimer = null;
    };
    if (!open) return stop();
    if (planTimer != null) return;
    planTimer = window.setInterval(() => {
      if (planCardOpen() && State.mode === "expanded") State.notify();
      else stop();
    }, 30_000);
  }

  return {
    el,
    tick(nowMs: number) {
      if (mode !== "ticker") return false;
      ticker.tick(nowMs);
      return ticker.animating;
    },
    command(command) {
      if (command === "openSelection") {
        // Ctrl+O: what a click on the highlighted row does.
        if (mode !== "card" || State.cardSelection == null) return;
        openRow(listRows(leftBody)[State.cardSelection]);
        return;
      }
      // Ctrl+E (⌘E, islandToggleDiff): closes the diff that is open, else
      // opens the focused pill's latest edit.
      if (activeDiffId != null) {
        closeDiff();
        return;
      }
      const task = State.focusTask;
      const diffs = task ? State.sessionDiffs.get(task.id) : undefined;
      const last = diffs?.[diffs.length - 1];
      if (last?.id == null) return;
      activeDiffId = last.id;
      State.notify();
    },
    setActive(active) {
      // Opening the tab asks for the day's tasks again (nothing polls while it is closed).
      if (active) meuDiaCard?.refresh();
    },
    sync() {
      const task = State.focusTask;
      if (task?.id !== lastFocus) {
        lastFocus = task?.id ?? null;
        detailOpen = false;
        activeDiffId = null;
        cardKey = "";
        mode = null;
        leftLoadSeq++;
        loadingCardKey = null;
      }

      const cancelPendingLoad = () => {
        if (loadingCardKey != null) {
          leftLoadSeq++;
          loadingCardKey = null;
        }
      };

      const startLazyLoad = (
        key: string,
        loader: (seq: number) => Promise<void>,
      ) => {
        clear(leftBody);
        mode = null;
        cardKey = "";
        if (loadingCardKey === key) return;
        loadingCardKey = key;
        const seq = ++leftLoadSeq;
        void loader(seq)
          .then(() => {
            if (loadingCardKey === key) loadingCardKey = null;
          })
          .catch(() => {
            if (loadingCardKey === key) loadingCardKey = null;
          });
      };

      // A workspace or agent pill with a live session keeps the ticker; every
      // other pill shows its own card, exactly like IntegrationCardView.
      const sessionActive = task != null && hasSessionTicker(task);

      const planOpen = planCardOpen();
      if (mode === "plan" && !planOpen) {
        mode = null;
        cardKey = "";
      }
      syncPlanTimer(planOpen);

      // A diff that has since been dropped (cap, expiry, session end) just closes.
      const diff =
        task && activeDiffId != null
          ? State.findDiff(task.id, activeDiffId)
          : null;
      if (!diff) activeDiffId = null;

      if (planOpen) {
        if (plan) {
          cancelPendingLoad();
          if (mode !== "plan") {
            clear(leftBody);
            leftBody.append(plan.el);
            mode = "plan";
          }
          plan.sync();
        } else {
          startLazyLoad("plan", async (seq) => {
            const m = await loadPlanCard();
            if (seq !== leftLoadSeq || !planCardOpen()) return;
            plan ??= new m.PlanCard();
            State.notify();
          });
        }
      } else if (task && diff) {
        const key = `diff~${task.id}~${diff.id}`;
        if (diffModLoaded) {
          cancelPendingLoad();
          if (key !== cardKey) {
            cardKey = key;
            mode = "diff";
            clear(leftBody);
            leftBody.append(
              diffModLoaded.buildDiffCard(diff, {
                dismiss: () => {
                  actions.blip();
                  closeDiff();
                },
                open: (path) => void Bridge.openFileInVSCode(path),
              }),
            );
          }
        } else {
          startLazyLoad(key, async (seq) => {
            const m = await loadDiff();
            diffModLoaded = m;
            if (seq !== leftLoadSeq) return;
            State.notify();
          });
        }
      } else if (!task || ehAgente(task)) {
        // Meu dia: the day's messages, agenda and tasks. Agents live in their own tabs.
        if (meuDiaCard) {
          cancelPendingLoad();
          if (mode !== "dia") {
            clear(leftBody);
            leftBody.append(meuDiaCard.el);
            mode = "dia";
            cardKey = "";
          }
          meuDiaCard.sync();
        } else {
          startLazyLoad("dia", async (seq) => {
            const m = await loadMeuDia();
            if (seq !== leftLoadSeq || planCardOpen() || activeDiffId != null)
              return;
            if (State.focusTask && !ehAgente(State.focusTask)) return;
            meuDiaCard ??= m.buildMeuDia(actions);
            State.notify();
          });
        }
      } else if (task && sessionActive) {
        cancelPendingLoad();
        if (mode !== "ticker") {
          clear(leftBody);
          leftBody.append(tickerBody);
          mode = "ticker";
          cardKey = "";
        }
        clear(who);
        // The agent's name is already the pill's: the label says what kind of
        // pill it is, as on the Mac (PillDefinition.sessionSubtitle).
        who.append(
          dot(task.color, 7),
          h("span", { class: "name", text: task.name }),
          h("span", { class: "tool", text: t(sessionSubtitle(task.id)) }),
        );
        if (task.steps.length > 1) {
          who.append(
            h("span", {
              class: "count",
              text: `${Math.min(task.stepIndex + 1, task.steps.length)}/${task.steps.length}`,
            }),
          );
        }
        ticker.sync(task);
      } else if (task && MUSIC_IDS.includes(task.id)) {
        // Its own card for every state: playing, idle, not installed.
        if (spotifyCard) {
          cancelPendingLoad();
          if (mode !== "spotify") {
            clear(leftBody);
            leftBody.append(spotifyCard.el);
            mode = "spotify";
            cardKey = "";
          }
          spotifyCard.sync();
        } else {
          startLazyLoad("spotify", async (seq) => {
            const m = await loadSpotify();
            spotifyModLoaded = m;
            if (
              seq !== leftLoadSeq ||
              planCardOpen() ||
              activeDiffId != null ||
              !State.focusTask ||
              !MUSIC_IDS.includes(State.focusTask.id)
            )
              return;
            spotifyCard ??= m.buildSpotifyCard();
            State.notify();
          });
        }
      } else if (task && task.id === PLAYER_ID) {
        // Any player's card: playing, or the idle one.
        if (musicCard) {
          cancelPendingLoad();
          if (mode !== "music") {
            clear(leftBody);
            leftBody.append(musicCard.el);
            mode = "music";
            cardKey = "";
          }
          musicCard.sync();
        } else {
          startLazyLoad("music", async (seq) => {
            const m = await loadMusic();
            if (
              seq !== leftLoadSeq ||
              planCardOpen() ||
              activeDiffId != null ||
              State.focusTask?.id !== PLAYER_ID
            )
              return;
            musicCard ??= m.buildMusicCard();
            State.notify();
          });
        }
      } else if (task && task.id === COUCOUDORO_ID) {
        // Its own card for every state: ready, work, rest, paused.
        if (coucoudoroCard) {
          cancelPendingLoad();
          if (mode !== "coucoudoro") {
            clear(leftBody);
            leftBody.append(coucoudoroCard.el);
            mode = "coucoudoro";
            cardKey = "";
          }
          coucoudoroCard.sync();
        } else {
          startLazyLoad("coucoudoro", async (seq) => {
            const m = await loadCoucoudoro();
            coucoudoroModLoaded = m;
            if (
              seq !== leftLoadSeq ||
              planCardOpen() ||
              activeDiffId != null ||
              State.focusTask?.id !== COUCOUDORO_ID
            )
              return;
            coucoudoroCard ??= m.buildCoucoudoroCard({
              keyboard: (on) => actions.keyboard(on),
            });
            State.notify();
          });
        }
      } else if (task && task.id === MAIL_ID) {
        if (mailCard) {
          cancelPendingLoad();
          if (mode !== "mail") {
            clear(leftBody);
            leftBody.append(mailCard.el);
            mode = "mail";
            cardKey = "";
          }
          mailCard.sync();
        } else {
          startLazyLoad("mail", async (seq) => {
            const m = await loadMail();
            if (
              seq !== leftLoadSeq ||
              planCardOpen() ||
              activeDiffId != null ||
              State.focusTask?.id !== MAIL_ID
            )
              return;
            mailCard ??= m.buildMailCard({
              keyboard: (on) => actions.keyboard(on),
            });
            State.notify();
          });
        }
      } else if (task && task.id === WHATSAPP_ID) {
        // Its own card in every state: not linked, no message, conversations, one open.
        if (whatsappCard) {
          cancelPendingLoad();
          if (mode !== "whatsapp") {
            clear(leftBody);
            leftBody.append(whatsappCard.el);
            mode = "whatsapp";
            cardKey = "";
          }
          whatsappCard.sync();
        } else {
          startLazyLoad("whatsapp", async (seq) => {
            const m = await loadWhatsApp();
            if (
              seq !== leftLoadSeq ||
              planCardOpen() ||
              activeDiffId != null ||
              State.focusTask?.id !== WHATSAPP_ID
            )
              return;
            whatsappCard ??= m.buildWhatsAppCard({
              openSettings: () => actions.openSettingsWindow(),
              keyboard: (on) => actions.keyboard(on),
              holdOpen: (on) => actions.holdOpen(on),
            });
            State.notify();
          });
        }
      } else if (task && task.id === AVISOS_WINDOWS_ID) {
        // Its own card in every state: not allowed yet, empty, the list, the summary.
        if (avisosCard) {
          cancelPendingLoad();
          if (mode !== "avisos") {
            clear(leftBody);
            leftBody.append(avisosCard.el);
            mode = "avisos";
            cardKey = "";
          }
          avisosCard.sync();
        } else {
          startLazyLoad("avisos", async (seq) => {
            const m = await loadAvisos();
            if (
              seq !== leftLoadSeq ||
              planCardOpen() ||
              activeDiffId != null ||
              State.focusTask?.id !== AVISOS_WINDOWS_ID
            )
              return;
            avisosCard ??= m.buildAvisosWindowsCard({
              openSettings: () => actions.openSettingsWindow(),
            });
            State.notify();
          });
        }
      } else if (task) {
        const info = State.integrations[task.id];
        const key = [
          language(),
          task.id,
          task.color,
          detailOpen,
          task.state,
          task.steps.join("|"),
          State.lastWorkspaceSessionCwd,
          info?.loaded,
          info?.error,
          info?.configured,
          JSON.stringify(info?.data ?? {}),
        ].join("~");
        if (integrationsModLoaded) {
          cancelPendingLoad();
          if (key !== cardKey) {
            cardKey = key;
            mode = "card";
            clear(leftBody);
            leftBody.append(
              integrationsModLoaded.renderIntegrationCard(task, hooks),
            );
            if (task.id === "integration_calcom") {
              const slot = h("div", { class: "google-agenda-slot" });
              leftBody.append(slot);
              void paintGoogleAgenda(slot);
            }
          }
        } else {
          startLazyLoad(`int~${task.id}`, async (seq) => {
            const m = await loadIntegrations();
            integrationsModLoaded = m;
            if (seq !== leftLoadSeq) return;
            State.notify();
          });
        }
      }

      const mailFocused = mode === "mail";
      if (el.classList.contains("mail-focused") !== mailFocused) {
        el.classList.toggle("mail-focused", mailFocused);
        onHeightChange();
      }
      const jumpTarget = resolveJumpTarget(
        task,
        State.lastWorkspaceSessionCwd,
        {
          giteaConfigured: Boolean(
            State.integrations.integration_gitea?.configured,
          ),
        },
      );
      jump.style.display =
        detailOpen ||
        mode === "plan" ||
        mode === "diff" ||
        mode === "avisos" ||
        mode === "dia" ||
        !jumpTarget
          ? "none"
          : "";
      const mailBackend =
        (State.integrations[MAIL_ID]?.data as Partial<MailCardData> | undefined)
          ?.backend ?? null;
      const jumpTitle = focusTargetLabel(task?.id, task?.name, mailBackend);
      if (jump.getAttribute("title") !== jumpTitle) {
        jump.setAttribute("title", jumpTitle);
        jump.setAttribute("aria-label", jumpTitle);
      }

      // Ctrl+↓ Ctrl+↑ walk the open GitHub list (cardItemCount / cardSelection).
      const rows = mode === "card" ? listRows(leftBody) : [];
      State.cardItemCount = rows.length;
      if (State.cardSelection != null && State.cardSelection >= rows.length)
        State.cardSelection = null;
      highlightRow(
        rows,
        State.cardSelection,
        State.cardSelection !== shownSelection,
      );
      shownSelection = State.cardSelection;

      // Meu dia has no agents: their pills live in their own tabs.
      const others = State.otherTasks.filter((t) => !ehAgente(t)).slice(0, 4);
      const pillKey = others
        .map((t) => `${t.id}:${t.color}:${t.pillBadge ?? ""}`)
        .join("|");
      if (pillKey !== pillIds) {
        pillIds = pillKey;
        const seq = ++pillLoadSeq;
        clear(pills);
        spotifyPill = null;
        coucoudoroPill = null;
        for (const t of others) {
          if (MUSIC_IDS.includes(t.id)) {
            if (spotifyModLoaded) {
              spotifyPill = spotifyModLoaded.buildSpotifyPill(t, () =>
                actions.setFocus(t.id),
              );
              pills.append(spotifyPill.el);
            } else {
              pills.append(buildPill(t, () => actions.setFocus(t.id)));
              void loadSpotify()
                .then((m) => {
                  spotifyModLoaded = m;
                  if (seq !== pillLoadSeq) return;
                  pillIds = "";
                  State.notify();
                })
                .catch(() => {});
            }
          } else if (t.id === COUCOUDORO_ID) {
            const pill = buildPill(t, () => actions.setFocus(t.id));
            pills.append(pill);
            if (coucoudoroModLoaded) {
              coucoudoroPill = coucoudoroModLoaded.bindCoucoudoroPill(pill);
            } else {
              void loadCoucoudoro()
                .then((m) => {
                  coucoudoroModLoaded = m;
                  if (seq !== pillLoadSeq) return;
                  coucoudoroPill = m.bindCoucoudoroPill(pill);
                  coucoudoroPill.sync();
                })
                .catch(() => {});
            }
          } else {
            pills.append(buildPill(t, () => actions.setFocus(t.id)));
          }
        }
        pruneMiniBots();
      }
      spotifyPill?.sync();
      coucoudoroPill?.sync();
    },
  };
}

/**
 * IntegrationCardView.agentSessionActive: a workspace tool or an agent — or
 * any other tagged agent — with something going on.
 */
export function hasSessionTicker(task: AgentTask): boolean {
  // A pill made for an agent's session (Gemini CLI, Codex… not declared) only
  // exists while that session does: it keeps the ticker from the first event.
  if (task.source === "agent" && !task.isIntegration) return true;
  const category = pillDefinition(task.id)?.category;
  const isSession =
    category === "workspace" ||
    category === "agent" ||
    (category == null && task.id.startsWith("agent_"));
  return isSession && (task.state !== "idle" || task.steps.length > 0);
}

// ── Empty ─────────────────────────────────────────────────────────────────────

function buildEmpty(actions: ViewActions): ViewHost {
  const body = h(
    "div",
    {
      class: "stack",
      style:
        "padding:0 18px 0 118px;flex-direction:row;align-items:center;gap:16px",
    },
    h(
      "div",
      { style: "display:flex;flex-direction:column;gap:5px" },
      h("div", { class: "title", text: tl("Nothing running right now.") }),
      h("div", {
        class: "sub",
        text: tl("Drop a file or window, or ask me anything."),
      }),
    ),
    h("div", { class: "grow" }),
    btn(tl("Ask Claude"), "primary", () => actions.setView("prompt")),
  );
  return { el: h("div", { class: "view" }, card(null, body)), sync() {} };
}

// ── Approval ──────────────────────────────────────────────────────────────────

/** How long a fresh permission card ignores clicks on its buttons. */
const CLICK_GUARD_MS = 600;

/**
 * The ⌃ in the corner of a waiting card: folds the island to its compact size
 * and leaves the request waiting — nothing is answered (Mac #290). Opening the
 * island again brings the card back.
 */
function foldButton(actions: ViewActions): HTMLElement {
  return h(
    "button",
    {
      type: "button",
      class: "icon-btn fold",
      title: tl("Later — keep it waiting"),
      "aria-label": tl("Later — keep it waiting"),
      onclick: () => actions.foldApproval(),
    },
    svg(ICONS.chevronUp, 8, { stroke: 2.4 }),
  );
}

const MOCHI_RISK_LABELS: Record<"low" | "medium" | "high", string> = {
  low: N_("Risk: Low"),
  medium: N_("Risk: Medium"),
  high: N_("Risk: High"),
};

function isAncestorInert(el: HTMLElement): boolean {
  let cur: HTMLElement | null = el.parentElement;
  while (cur) {
    if (
      (cur as HTMLElement & { inert?: boolean }).inert ||
      cur.getAttribute("inert") !== null ||
      cur.getAttribute("aria-hidden") === "true"
    ) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

interface BlockingDialogOptions {
  card: HTMLElement;
  titleId: string;
  descId: string;
  onEscape: () => void;
  getInertTargets?: () => (HTMLElement | null | undefined)[];
}

function wireBlockingDialog(opts: BlockingDialogOptions) {
  const { card: dialogCard, titleId, descId, onEscape, getInertTargets } = opts;
  dialogCard.setAttribute("role", "alertdialog");
  dialogCard.setAttribute("aria-modal", "true");
  dialogCard.setAttribute("aria-labelledby", titleId);
  dialogCard.setAttribute("aria-describedby", descId);
  dialogCard.setAttribute("tabindex", "-1");

  let releaseTrap: ((releaseOpts?: ReleaseTrapOptions) => void) | null = null;

  function activate() {
    if (releaseTrap) {
      dialogCard.focus();
      return;
    }
    releaseTrap = trapFocus(dialogCard, {
      initialFocus: dialogCard,
      autoFocus: true,
      restoreFocus: true,
      onEscape,
      inertTargets: getInertTargets?.() ?? [],
    });
  }

  function deactivate(restoreFocus = true) {
    if (!releaseTrap) return;
    const rel = releaseTrap;
    releaseTrap = null;
    rel({ restoreFocus });
  }

  function focus() {
    dialogCard.focus();
  }

  return { activate, deactivate, focus };
}

function buildApproval(
  actions: ViewActions,
  headerEl?: HTMLElement | null,
): ViewHost {
  const who = h("div", { id: "approval-title" });
  const missionTitle = h("div", {
    id: "approval-mission-title",
    class: "title one-line",
  });
  missionTitle.hidden = true;
  const code = h("div", { id: "approval-desc", class: "code" });
  const missionDesc = h("div", {
    id: "approval-mission-desc",
    class: "sub",
  });
  missionDesc.hidden = true;
  // Pedido de um programa externo: o dono precisa ler o texto inteiro antes do clique.
  const fullText = scrollableRegion(
    h("div", { id: "approval-desc-full", class: "code full" }),
    t("needs permission"),
  );
  fullText.hidden = true;
  const row = h("div", { class: "actions" });
  const approvalCard = card(
    "amber",
    stack(116, 16, who, missionTitle, code, missionDesc, fullText, row),
    foldButton(actions),
  );
  const dialog = wireBlockingDialog({
    card: approvalCard,
    titleId: "approval-title",
    descId: "approval-desc",
    onEscape: () => {
      if (State.pendingApproval) actions.foldApproval();
      else actions.collapse();
    },
    getInertTargets: () => [headerEl],
  });
  const el = h("div", { class: "view" }, approvalCard);
  let rowKey = "";
  // The card pops up under a cursor that was busy with something else: a click
  // meant for the window underneath must not land on Allow. Clicks in the first
  // moments after a new request appears are ignored.
  let shownFor: string | null = null;
  let shownAt = 0;
  let lastAnnounced = "";
  const guarded = (d: "allow" | "deny" | "always") => () => {
    const pending = State.pendingApproval;
    const currentReq = pending?.requestId ?? null;
    if (currentReq !== shownFor) {
      shownFor = currentReq;
      shownAt = performance.now();
      return;
    }
    if (performance.now() - shownAt < CLICK_GUARD_MS) return;
    if (
      pending?.coucouKind === "proativo_passo" &&
      pending.proativo?.discreto
    ) {
      return;
    }
    if (
      d === "always" &&
      !(
        pending?.coucouKind === "mochi_tool" &&
        pending.allowAlways === true &&
        pending.mochiRisk !== "high"
      )
    ) {
      return;
    }
    actions.decide(d);
  };
  const inTerminal = () => {
    const currentReq = State.pendingApproval?.requestId ?? null;
    if (currentReq !== shownFor) {
      shownFor = currentReq;
      shownAt = performance.now();
      return;
    }
    if (performance.now() - shownAt < CLICK_GUARD_MS) return;
    actions.answerInTerminal();
  };
  const openDetails = () => {
    actions.openSettingsWindow("rotinas");
    if (State.pendingApproval) actions.foldApproval();
    else actions.collapse();
  };
  const closeDiscreto = () => {
    if (State.pendingApproval) actions.foldApproval();
    else actions.collapse();
  };
  function focusCard() {
    // Move initial focus to the alertdialog container (tabindex=-1), never Allow,
    // so an active Enter keypress cannot accidentally approve a tool call.
    dialog.focus();
  }
  return {
    el,
    focus: focusCard,
    setActive(active, opts) {
      if (active) dialog.activate();
      else dialog.deactivate(opts?.restoreFocus !== false);
    },
    command(cmd) {
      if (cmd === "approveAllow") guarded("allow")();
      else if (cmd === "approveDeny") guarded("deny")();
    },
    sync() {
      const pending = State.pendingApproval;
      const req = pending?.requestId ?? null;
      const changed = req !== shownFor;
      if (changed) {
        shownFor = req;
        shownAt = performance.now();
      }
      const isMochi = pending?.coucouKind === "mochi_tool";
      const externo = isMochi && isExternalDelegationTool(pending?.tool);
      const isProativo =
        pending?.coucouKind === "proativo_passo" && pending.proativo != null;
      const proativoTipo = pending?.proativo?.tipo ?? "passo";
      const proativoDiscreto = pending?.proativo?.discreto === true;
      const isProativoMissionLayout =
        isProativo && (proativoDiscreto || proativoTipo === "missao");

      code.hidden = externo || isProativoMissionLayout;
      fullText.hidden = !externo;
      missionTitle.hidden = !isProativoMissionLayout;
      missionDesc.hidden = !isProativoMissionLayout;
      if (!isProativoMissionLayout) {
        missionTitle.textContent = "";
        missionDesc.textContent = "";
        missionDesc.removeAttribute("title");
      }
      if (code.hidden) code.textContent = "";
      if (!externo) fullText.textContent = "";
      approvalCard.setAttribute(
        "aria-labelledby",
        isProativoMissionLayout ? "approval-mission-title" : "approval-title",
      );
      approvalCard.setAttribute(
        "aria-describedby",
        isProativoMissionLayout
          ? "approval-mission-desc"
          : externo
            ? "approval-desc-full"
            : "approval-desc",
      );
      if (externo) {
        fullText.textContent =
          pending.mochiSummary || pending.command || pending.tool || "…";
      }
      clear(who);
      if (isProativo && pending?.proativo) {
        const p = pending.proativo;
        if (proativoDiscreto) {
          who.append(
            h(
              "div",
              { class: "who-row" },
              dot("#E99A3D", 8),
              h("span", { class: "n", text: "Lumen" }),
            ),
          );
          const titulo = t("Lumen needs your decision");
          const descricao = t(
            "Details stay hidden while screen sharing. Open Routines in the Hub to review once sharing ends.",
          );
          missionTitle.textContent = titulo;
          missionDesc.textContent = descricao;
          const msg = `${titulo}. ${descricao}`;
          const announceKey = `${req ?? ""}|${msg}`;
          if (announceKey !== lastAnnounced) {
            lastAnnounced = announceKey;
            announce(msg, { politeness: "assertive" });
          }
        } else if (proativoTipo === "missao") {
          who.append(
            h(
              "div",
              { class: "who-row" },
              dot(p.riscoAlto ? "#EF4444" : "#F5A524", 8),
              h("span", { class: "n", text: "Lumen" }),
              h("span", {
                text: p.riscoAlto
                  ? t(MOCHI_RISK_LABELS.high)
                  : t("Waiting for your approval"),
              }),
            ),
          );
          const titulo = t("Mission awaiting approval");
          const objetivo = p.motivo || t("Waiting for your approval");
          missionTitle.textContent = titulo;
          missionDesc.textContent = objetivo;
          missionDesc.title = objetivo;
          const msg = `${titulo}: ${objetivo}`;
          const announceKey = `${req ?? ""}|${msg}`;
          if (announceKey !== lastAnnounced) {
            lastAnnounced = announceKey;
            announce(msg, { politeness: "assertive" });
          }
        } else {
          const riskKey = p.riscoAlto
            ? MOCHI_RISK_LABELS.high
            : MOCHI_RISK_LABELS.medium;
          who.append(
            h(
              "div",
              { class: "who-row" },
              dot(p.riscoAlto ? "#EF4444" : "#F5A524", 8),
              h("span", { class: "n", text: "Lumen" }),
              h("span", { text: `${p.ferramenta} · ${t(riskKey)}` }),
            ),
          );
          code.textContent = p.motivo || p.ferramenta || "…";
          const msg = `Lumen ${p.ferramenta} · ${t(riskKey)}: ${code.textContent}`;
          const announceKey = `${req ?? ""}|${msg}`;
          if (announceKey !== lastAnnounced) {
            lastAnnounced = announceKey;
            announce(msg, { politeness: "assertive" });
          }
        }
      } else if (isMochi && pending) {
        const riskKey = MOCHI_RISK_LABELS[pending.mochiRisk ?? "high"];
        who.append(
          h(
            "div",
            { class: "who-row" },
            dot("#F5A524", 8),
            h("span", { class: "n", text: "Lumen" }),
            h("span", { text: `${pending.tool} · ${t(riskKey)}` }),
          ),
        );
        code.textContent =
          pending.mochiSummary || pending.command || pending.tool || "…";
        const msg = `Lumen ${pending.tool} · ${t(riskKey)}: ${code.textContent}`;
        const announceKey = `${req ?? ""}|${msg}`;
        if (announceKey !== lastAnnounced) {
          lastAnnounced = announceKey;
          announce(msg, { politeness: "assertive" });
        }
      } else {
        who.append(agentWho(State.focusTask, t("needs permission")));
        // The whole point of approving here rather than in the terminal: this line
        // is the command, the file path or the URL being authorised, not just the
        // name of the tool asking.
        code.textContent = pending?.command || pending?.tool || "…";
        const actor = State.focusTask?.name ? `${State.focusTask.name} ` : "";
        const msg = `${actor}${t("needs permission")}: ${code.textContent}`;
        const announceKey = `${req ?? ""}|${msg}`;
        if (announceKey !== lastAnnounced) {
          lastAnnounced = announceKey;
          announce(msg, { politeness: "assertive" });
        }
      }
      // Two buttons, built once per kind of card. Rebuilding them between a
      // mouse-down and a mouse-up would swallow the click. "Always" is gone until
      // the remembered-rules list exists to back it (except Mochi medium tools).
      // Antigravity waits on the card: a third button hands the command back to its
      // own prompt in the terminal, where its "Always allow" lives (as on the Mac).
      const agy = pending?.pillId === "agent_antigravity";
      const allowAlways =
        isMochi &&
        pending?.allowAlways === true &&
        pending?.mochiRisk !== "high";
      const key = isProativo
        ? proativoDiscreto
          ? "proativo-discreto"
          : proativoTipo === "missao"
            ? "proativo-missao"
            : "proativo-passo"
        : isMochi
          ? allowAlways
            ? "mochi-medium"
            : "mochi-high"
          : agy
            ? "agy"
            : "built";
      if (rowKey !== key) {
        rowKey = key;
        clear(row);
        if (key === "proativo-discreto") {
          row.append(
            btn(tl("See details"), "secondary", openDetails),
            btn(tl("Close"), "secondary", closeDiscreto),
          );
        } else if (key === "proativo-missao") {
          row.append(
            btn(tl("Reject"), "secondary", guarded("deny"), "Ctrl+N"),
            btn(tl("Approve"), "primary", guarded("allow"), "Ctrl+Y"),
            btn(tl("See details"), "secondary", openDetails),
          );
        } else {
          row.append(
            btn(tl("Deny"), "secondary", guarded("deny"), "Ctrl+N"),
            btn(tl("Allow"), "primary", guarded("allow"), "Ctrl+Y"),
          );
          if (allowAlways)
            row.append(btn(tl("Always allow"), "secondary", guarded("always")));
          if (agy)
            row.append(btn(tl("Reply in terminal"), "secondary", inTerminal));
        }
      }
      if (changed && req !== null && !isAncestorInert(el)) dialog.activate();
    },
  };
}

// ── Question ──────────────────────────────────────────────────────────────────

function buildQuestion(
  actions: ViewActions,
  headerEl?: HTMLElement | null,
): ViewHost {
  const who = h("div", { id: "question-title" });
  const title = h("div", {
    id: "question-desc",
    class: "title question-text",
  });
  const row = h("div", { class: "actions options" });
  const fold = foldButton(actions);
  const questionCard = card("cyan", stack(116, 16, who, title, row), fold);
  const dialog = wireBlockingDialog({
    card: questionCard,
    titleId: "question-title",
    descId: "question-desc",
    onEscape: () => {
      if (State.pendingApproval) actions.foldApproval();
      else actions.collapse();
    },
    getInertTargets: () => [headerEl],
  });
  const el = h("div", { class: "view" }, questionCard);

  // Where we are in the request on screen: which question, what is answered so
  // far, and what is ticked in a pick-several question.
  let requestId = "";
  let index = 0;
  let answers: Record<string, string | string[]> = {};
  let picked = new Set<string>();
  // The buttons are only rebuilt when what they show changes: rebuilding them
  // between a mouse-down and a mouse-up would swallow the click.
  let rowKey = "";
  let lastAnnounced = "";
  let lastFocusedKey = "";

  const next = (question: string, answer: string | string[], total: number) => {
    answers[question] = answer;
    picked = new Set();
    index += 1;
    if (index >= total) actions.answer(answers);
    else State.notify();
  };

  return {
    el,
    focus: dialog.focus,
    setActive(active, opts) {
      if (active) dialog.activate();
      else dialog.deactivate(opts?.restoreFocus !== false);
    },
    sync() {
      const questions = State.pendingApproval?.questions;
      clear(who);
      // Only a request that is waiting can be folded away and come back.
      fold.style.display = State.pendingApproval ? "" : "none";

      // A question that arrived as a notification has nothing to pick from.
      if (!questions) {
        who.append(agentWho(State.focusTask, t("is asking a question")));
        const task = State.focusTask;
        title.textContent =
          (task && lastTextStep(task.steps)) ?? t("Claude needs an answer.");
        const actor = task?.name ? `${task.name} ` : "";
        const msg = `${actor}${t("is asking a question")}: ${title.textContent}`;
        const announceKey = `notif|${task?.id ?? ""}|${msg}`;
        if (announceKey !== lastAnnounced) {
          lastAnnounced = announceKey;
          announce(msg, { politeness: "assertive" });
        }
        if (rowKey !== "terminal") {
          rowKey = "terminal";
          clear(row);
          row.append(
            h("div", { class: "sub", text: tl("Answer it in your terminal.") }),
          );
        }
        const focusKey = `notif|${task?.id ?? ""}`;
        if (focusKey !== lastFocusedKey) {
          lastFocusedKey = focusKey;
          if (!isAncestorInert(el)) dialog.activate();
        }
        return;
      }

      const pending = State.pendingApproval;
      if (pending && pending.requestId !== requestId) {
        requestId = pending.requestId;
        index = 0;
        answers = {};
        picked = new Set();
      }
      const q = questions[Math.min(index, questions.length - 1)];
      const asking =
        questions.length > 1
          ? t("is asking ({index} of {total})", {
              index: index + 1,
              total: questions.length,
            })
          : t("is asking");
      who.append(agentWho(State.focusTask, asking));
      title.textContent = q.question;
      title.title = q.question;
      const actor = State.focusTask?.name ? `${State.focusTask.name} ` : "";
      const msg = `${actor}${asking}: ${q.question}`;
      const announceKey = `${requestId}|${index}|${msg}`;
      if (announceKey !== lastAnnounced) {
        lastAnnounced = announceKey;
        announce(msg, { politeness: "assertive" });
      }

      const key = `${requestId}:${index}:${[...picked].join("|")}`;
      if (rowKey !== key) {
        rowKey = key;
        clear(row);
        for (const option of q.options) {
          const on = picked.has(option.label);
          const button = btn(option.label, on ? "primary" : "secondary", () => {
            if (!q.multiSelect) {
              next(q.question, option.label, questions.length);
              return;
            }
            if (on) picked.delete(option.label);
            else picked.add(option.label);
            State.notify();
          });
          if (q.multiSelect) setPressed(button, on, null);
          if (option.description) button.title = option.description;
          row.append(button);
        }
        if (q.multiSelect) {
          const done = btn(tl("Done"), "primary", () => {
            if (picked.size > 0)
              next(q.question, [...picked], questions.length);
          });
          const empty = picked.size === 0;
          done.disabled = empty;
          if (empty) {
            done.setAttribute("disabled", "");
            done.classList.add("off");
          }
          row.append(done);
        }
        row.append(
          h("button", {
            class: "link-btn muted",
            text: tl("Answer in terminal"),
            onclick: () => actions.answerInTerminal(),
          }),
        );
      }

      const focusKey = `${requestId}|${index}`;
      if (focusKey !== lastFocusedKey) {
        lastFocusedKey = focusKey;
        if (!isAncestorInert(el)) dialog.activate();
      }
    },
  };
}

// ── Error ─────────────────────────────────────────────────────────────────────

function buildError(actions: ViewActions): ViewHost {
  const who = h("div");
  const title = h("div", { class: "title" });
  const detail = h("div", { class: "detail" });
  const open = btn(tl("Open terminal"), "primary", () =>
    actions.openTerminal(),
  );
  const row = h(
    "div",
    { class: "actions" },
    open,
    btn(tl("Dismiss"), "secondary", () => actions.collapse()),
  );
  const el = h(
    "div",
    { class: "view" },
    card("red", stack(116, 16, who, title, detail, row)),
  );
  let lastAnnounced = "";
  return {
    el,
    sync() {
      const task = State.focusTask;
      clear(who);
      // agentWho already shows an agent's name: its label is just the kind.
      const whoLabel =
        task?.source === "n8n"
          ? t(pillDefinition(task.id)?.subtitle ?? N_("Integration"))
          : task?.source === "agent"
            ? t("Agent")
            : "Claude Code";
      who.append(agentWho(task, whoLabel));
      title.textContent =
        task?.source === "n8n"
          ? t("Stopped on an error.")
          : t("Session stopped on an error.");
      detail.textContent =
        (task && lastTextStep(task.steps)) ?? t("No detail available.");
      const actor = task?.name ? `${task.name} ` : "";
      const msg =
        `${actor}${whoLabel}: ${title.textContent} ${detail.textContent}`.trim();
      const announceKey = `${task?.id ?? ""}|${msg}`;
      if (announceKey !== lastAnnounced) {
        lastAnnounced = announceKey;
        announce(msg, { politeness: "assertive" });
      }
      const showOpen = Boolean(task && task.source !== "n8n");
      open.style.display = showOpen ? "" : "none";
      // Sessions from the Claude desktop app live there, not in a terminal.
      const label =
        task?.id === "agent_claude-desktop"
          ? t("Open Claude")
          : t("Open terminal");
      const span = open.firstElementChild as HTMLElement | null;
      if (span && span.textContent !== label) span.textContent = label;
    },
  };
}

// ── Finished ──────────────────────────────────────────────────────────────────

function buildFinished(actions: ViewActions): ViewHost {
  const who = h("div");
  const title = h("div", { class: "title one-line" });
  const open = btn(tl("Open terminal"), "primary", () =>
    actions.openTerminal(),
  );
  const row = h(
    "div",
    { class: "actions" },
    open,
    btn(tl("OK"), "secondary", () => actions.collapse()),
  );
  const el = h(
    "div",
    { class: "view" },
    card("green", stack(116, 16, who, title, row)),
  );
  let lastAnnounced = "";
  return {
    el,
    sync() {
      clear(who);
      const agent = State.focusTask?.source === "agent";
      const statusLabel = agent ? t("finished") : t("Claude Code finished");
      who.append(agentWho(State.focusTask, statusLabel));
      // The final message, else the last step that is not a diff (FinishedView).
      const task = State.focusTask;
      title.textContent =
        task?.finalLine ||
        (task && lastTextStep(task.steps)) ||
        t("Session finished");
      const actor = task?.name ? `${task.name} ` : "";
      const msg = `${actor}${statusLabel}: ${title.textContent}`.trim();
      const announceKey = `${task?.id ?? ""}|${msg}`;
      if (announceKey !== lastAnnounced) {
        lastAnnounced = announceKey;
        announce(msg, { politeness: "polite" });
      }
      // Sessions from the Claude desktop app live there, not in a terminal.
      const label =
        task?.id === "agent_claude-desktop"
          ? t("Open Claude")
          : t("Open terminal");
      const span = open.firstElementChild as HTMLElement | null;
      if (span && span.textContent !== label) span.textContent = label;
    },
  };
}

// ── Confused ──────────────────────────────────────────────────────────────────

function buildConfused(): ViewHost {
  const body = h(
    "div",
    { class: "stack", style: "padding:0 18px 0 128px" },
    h("div", { class: "title", text: tl("Too many hits at once.") }),
    h("div", {
      class: "sub",
      text: tl("Give me a sec — back to work in three seconds."),
    }),
  );
  return { el: h("div", { class: "view" }, card("pink", body)), sync() {} };
}

// ── Note ──────────────────────────────────────────────────────────────────────

function buildCapture(actions: ViewActions): ViewHost {
  const title = h("div", { class: "title" });
  const sub = h("div", {
    class: "sub",
    text: tl("What do you want to do with it?"),
  });
  const file = () => State.captureFile;
  const done = () => {
    State.captureFile = null;
    actions.setView("overview");
  };
  const paste = h("button", {
    class: "btn primary",
    text: tl("Paste"),
    onclick: () => {
      const current = file();
      if (!current) return;
      void Bridge.capturePaste(current.path);
      done();
    },
  });
  const copy = h("button", {
    class: "btn secondary",
    text: tl("Copy"),
    onclick: () => {
      const current = file();
      if (!current) return;
      void Bridge.captureCopy(current.path);
      done();
    },
  });
  const ask = h("button", {
    class: "btn secondary",
    text: tl("Ask a question"),
    onclick: () => {
      const current = file();
      if (!current) return;
      State.droppedFile = {
        name: current.name,
        path: current.path,
        capture: true,
      };
      State.droppedFileReady = true;
      State.captureFile = null;
      actions.setView("prompt");
    },
  });
  const cancel = h("button", {
    class: "btn secondary",
    text: tl("Cancel"),
    onclick: () => {
      const current = file();
      if (current) void Bridge.captureCancel(current.path);
      done();
    },
  });
  const el = h(
    "div",
    { class: "view" },
    h(
      "div",
      { class: "card" },
      h(
        "div",
        { class: "stack", style: "padding:0 18px 0 98px" },
        title,
        sub,
        h("div", { class: "actions" }, paste, copy, ask, cancel),
      ),
    ),
  );
  return {
    el,
    sync() {
      title.textContent = State.captureFile?.name ?? "";
    },
  };
}

function buildNote(): ViewHost {
  const title = h("div", { class: "title" });
  const el = h(
    "div",
    { class: "view" },
    card(
      null,
      h("div", { class: "stack", style: "padding:0 18px 0 98px" }, title),
    ),
  );
  let lastAnnounced = "";
  return {
    el,
    sync() {
      const msg = (State.noteMessage ?? "").trim();
      title.textContent = State.noteMessage ?? "";
      if (msg && msg !== lastAnnounced) {
        lastAnnounced = msg;
        announce(msg, { politeness: "polite" });
      } else if (!msg) {
        lastAnnounced = "";
      }
    },
  };
}

// ── Registry ──────────────────────────────────────────────────────────────────

export interface ViewRegistry {
  /** Returns a cached view, or synchronously instantiates a core inline view on demand. */
  get(name: IslandViewName): ViewHost | undefined;
  /** Returns the view if cached or core inline, otherwise loads and caches its async chunk. */
  ensure(name: IslandViewName): Promise<ViewHost | undefined>;
  /** Iterates only views that have already been instantiated. */
  mounted(): IterableIterator<[IslandViewName, ViewHost]>;
  /** True when the view has already been instantiated. */
  has(name: IslandViewName): boolean;
}

export function buildViews(
  actions: ViewActions,
  onHeightChange: () => void,
  opts?: { headerEl?: HTMLElement | null },
): ViewRegistry {
  const cache = new Map<IslandViewName, ViewHost>();
  const inflight = new Map<IslandViewName, Promise<ViewHost | undefined>>();
  const headerEl = opts?.headerEl ?? null;

  const syncFactories: Partial<Record<IslandViewName, () => ViewHost>> = {
    overview: () => buildOverview(actions, onHeightChange),
    empty: () => buildEmpty(actions),
    approval: () => buildApproval(actions, headerEl),
    question: () => buildQuestion(actions, headerEl),
    error: () => buildError(actions),
    finished: () => buildFinished(actions),
    confused: () => buildConfused(),
    note: () => buildNote(),
    capture: () => buildCapture(actions),
  };

  let uploadMod: Promise<typeof import("./upload")> | null = null;
  const loadUpload = () =>
    (uploadMod ??= import("./upload").catch((err) => {
      uploadMod = null;
      throw err;
    }));
  let clipboardMod: Promise<typeof import("./area-transferencia")> | null =
    null;
  const loadClipboard = () =>
    (clipboardMod ??= import("./area-transferencia").catch((err) => {
      clipboardMod = null;
      throw err;
    }));
  let tasksMod: Promise<typeof import("./tasks")> | null = null;
  const loadTasks = () =>
    (tasksMod ??= import("./tasks").catch((err) => {
      tasksMod = null;
      throw err;
    }));

  const asyncFactories: Partial<
    Record<IslandViewName, () => Promise<ViewHost>>
  > = {
    fala: async () => (await import("./fala")).buildFalaView(actions),
    painel: async () => (await import("../painel/painel")).buildPainel(actions),
    prompt: async () => (await import("./chat")).buildPrompt(onHeightChange),
    upload: async () => (await loadUpload()).buildUpload(),
    uploading: async () => (await loadUpload()).buildUploading(),
    choose: async () => (await loadUpload()).buildChoose(actions),
    recap: async () => (await import("./recap")).buildRecap(actions),
    wardrobe: async () =>
      (await import("../lumen/compass-details")).buildWardrobe(actions),
    update: async () => (await import("./update")).buildUpdate(),
    whatsNew: async () =>
      (await import("./whatsnew")).buildWhatsNew({
        getInertTargets: () => [headerEl],
      }),
    launch: async () => (await import("./launch")).buildLaunch(actions),
    clipboard: async () => (await loadClipboard()).buildClipboardView(actions),
    ocr: async () => (await loadClipboard()).buildOcrView(actions),
    agenda: async () =>
      (await import("./agenda-ilha")).buildAgendaView(actions),
    githubDraft: async () =>
      (await import("./github-draft")).buildGithubDraftView(actions),
    taskCapture: async () => (await loadTasks()).buildTaskCaptureView(actions),
    taskConfirm: async () => (await loadTasks()).buildTaskConfirmView(actions),
    taskReminder: async () =>
      (await loadTasks()).buildTaskReminderView(actions),
  };

  function get(name: IslandViewName): ViewHost | undefined {
    const existing = cache.get(name);
    if (existing) return existing;
    const factory = syncFactories[name];
    if (!factory) return undefined;
    const view = factory();
    cache.set(name, view);
    return view;
  }

  function ensure(name: IslandViewName): Promise<ViewHost | undefined> {
    const existing = get(name);
    if (existing) return Promise.resolve(existing);
    const pending = inflight.get(name);
    if (pending) return pending;
    const loader = asyncFactories[name];
    if (!loader) return Promise.resolve(undefined);
    const promise = loader()
      .then((view) => {
        cache.set(name, view);
        inflight.delete(name);
        return view;
      })
      .catch((err) => {
        inflight.delete(name);
        throw err;
      });
    inflight.set(name, promise);
    return promise;
  }

  return {
    get,
    ensure,
    mounted: () => cache.entries(),
    has: (name) => cache.has(name),
  };
}
