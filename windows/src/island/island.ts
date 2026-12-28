// The island: DOM shell, sizing animation, Mochi placement, mouse handling.
// Mirrors IslandRootView.swift + IslandWindowController.swift.

import { Tracked, Spring, clamp } from "../core/anim";
import { collectAttentionFromState } from "../core/attention";
import type { PreparedActionChatContext } from "../core/esperando-voce";
import { announce } from "../core/live-region";
import { isExternalDelegationTool } from "../core/nanobot";
import { MissoesBridge, respostaProativoValida } from "../core/missoes";
import { userErrorText } from "../core/user-error";
import {
  fitOverlay,
  type Rect,
  shouldPinIsland,
  shouldReleaseOverlayFocus,
  unionClickBoxes,
} from "./menu-fit";
import {
  type Dock,
  TOP_DOCK,
  dockOffset,
  dockRadius,
  readDock,
  touchedSides,
} from "./dock";
import {
  Bridge,
  IS_TAURI,
  TasksBridge,
  onDragDrop,
  onEvent,
  type DragDropPayload,
  type VitalsReading,
} from "../core/bridge";
import {
  compactCenter,
  countOverdueTodos,
  effectiveMailUnread,
  resolveJumpTarget,
  type CompactCenterAction,
  type CompactCenterItem,
  type CompactNotice,
} from "../core/compact";
import {
  CompactNoticeQueue,
  type CompactNoticePriority,
  type QueuedCompactNotice,
} from "../core/compact-queue";
import {
  CLOSED_BOT_D,
  CLOSED_H,
  closedContent,
  closedIsland,
  closedWidth,
  type ClosedContent,
} from "../core/closed";
import {
  COMPACT_W,
  EXPANDED_CORNER,
  EXPANDED_W,
  NOTCH_H,
  NOTCH_W,
  PANEL_H,
  PANEL_W,
  ROUNDED_CORNER,
  VIEW_LAYOUTS,
  botGlowColor,
  botGlowOpacity,
  botPosition,
  chatPromptHeight,
  compactWidth,
  islandSize,
  EXTERNAL_DELEGATION_APPROVAL_H,
  QUESTION_PICKER_H,
  type BotEmoteName,
  type IslandMode,
  type IslandViewName,
} from "../core/layout";
import { Sound } from "../core/sound";
import { State, clampIslandZoom, type AgentTask } from "../core/state";
import { MUSIC_IDS, Spotify, islandDances } from "../core/spotify";
import { popAllowed } from "../core/music";
import { NOMES_FONTE } from "../core/atencao";
import { emSilencioProativo, estaBloqueada, portao } from "./atencao";
import {
  type IndicadorObservacao,
  type OfertaPautaObservacao,
  type VisaoObservacao,
  abrirOfertaPauta,
  montarIndicadorObservacao,
  textoOfertaPauta,
} from "./observacao";
import {
  iniciarConcentracao,
  montarIndicadorConcentracao,
} from "./concentracao";
import { resolveStatusPillFallback } from "./status-pill";
import { MAIL_ID, type MailCardData } from "../core/mail";
import { IlhaInfo, weatherLine, type IslandEvent } from "../core/ilha-info";
import { WHATSAPP_ID, WhatsApp } from "../core/whatsapp";
import {
  BotEngine,
  hexToRGB,
  keepsCharacterPalette,
} from "../lumen/compass-engine";
import {
  getMascotPreferences,
  isMascotStaticMotion,
  sharedMascotCache,
  subscribeMascotPreferences,
} from "../lumen/mascots/index";
import { CALM, type MochiMood } from "../mochi/mood";
import {
  describeVitals,
  isVitalsHover,
  moodFromVitals,
  pluggedInWhileLow,
  shouldReadVitals,
} from "../mochi/vitals";
import { currentWorkTired, rememberIdle } from "../mochi/work-streak";
import { Greeting } from "../lumen/greeting";
import {
  createMiniBot,
  pruneMiniBots,
  syncMiniBotStates,
  tickMiniBots,
} from "../mochi/minibots";
import type { UploadCanvas } from "../upload/canvas";
import { dominantPct, planColor } from "../core/plan";
import type { PlanProvider, PlanThresholdAlert } from "../core/plan-alerts";
import { language, N_, t, tl } from "../i18n/runtime";
import {
  claudeCompactPillVisible,
  closePlanCard,
  openPlanColor,
  planCardOpen,
  refreshAgyPlanUsage,
  refreshCodexPlanUsage,
} from "../views/usage";
import { setSubtreeActive } from "../views/a11y";
import {
  buildHeader,
  buildViews,
  type HeaderHost,
  type ViewActions,
  type ViewHost,
  type ViewRegistry,
} from "../views/views";
import { companionButton, h, informativeCanvas, svg } from "../views/dom";
import { CompanionActionPopover } from "../views/companion-popover";
import { ICONS } from "../views/icons";
import {
  buildSessionDropList,
  type SessionDropList,
} from "../views/session-drop";
import {
  DROP_TEXT_RIGHT_WITH_LIST,
  dropTargetAt,
  dropTargets,
} from "../core/launch";
import { IslandStateMachine } from "./fsm";
import {
  setActiveTaskReminder,
  type TaskReminderPayload,
  type TodoItem,
} from "../core/tasks";
import { refreshHookPills } from "./integrations";
import { restoreAlertFocus } from "./hooks";
import { DesktopLink } from "./desktop";
import type { ViewCommand } from "./shortcuts";
import type { PainelArea } from "../core/painel";
import type { PainelHandle } from "../painel/painel";
import { notifyFalaLeave } from "../core/bom-dia-slot";
import { DRAG_THRESHOLD } from "../mochi/desktop-logic";
import { onReducedMotionChange, reducedMotion } from "../core/motion";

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

let cachedBigShape: typeof import("../core/painel").bigShape | null = null;
const loadPainelCore = cached(() =>
  import("../core/painel").then((mod) => {
    cachedBigShape = mod.bigShape;
    return mod;
  }),
);
const loadBomDia = cached(() => import("../core/bom-dia"));
const loadFalas = cached(() => import("../core/falas"));

/** Past this many px a press on the island drags it: more than Mochi's 3 px, so clicks stay clicks. */
const ISLAND_DRAG_THRESHOLD = 8;
import { Updates } from "./update";
import { framePlan } from "./frame-plan";
import { UPDATE_BLUE, showsUpdateHint } from "../whats-new/whats-new";

const BOT_OVERHANG = 40;
/** The big panel's bottom corners (the open island's are 22). */
const PAINEL_CORNER = 40;
/** How long the island takes to shrink out of the big panel before the window gets its size back (ms). */
const PAINEL_SHRINK_MS = 600;
/** The big panel opens fast and without overshoot (the grown island must not leave its window). */
const PAINEL_SPRING = { response: 0.36, damping: 0.95 };
const UPDATE_BLUE_RGB = hexToRGB(UPDATE_BLUE);
const CLAUDE_DESKTOP_ID = "agent_claude-desktop";

/** The window a session runs in; sessions from the Claude desktop app live there, not in a terminal. */
function openSessionWindow(task: AgentTask | null | undefined) {
  if (task?.id === CLAUDE_DESKTOP_ID) void Bridge.openClaudeDesktop();
  else
    void Bridge.openSession(task?.sessionId ?? null, task?.sessionCwd ?? null);
}

/** Extra canvas on each side of Mochi, for the witch hat's brim and the Santa hat's tip. */
const BOT_SIDE = 24;
/** Same margin as the Rust hit test (src-tauri/src/island.rs). */
const HIT_MARGIN = 14;

/** The views with a text field: the island takes the keyboard while one is on. */
const TYPING_VIEWS: ReadonlySet<IslandViewName> = new Set([
  "prompt",
  "launch",
  "taskCapture",
  "taskConfirm",
  "clipboard",
  "githubDraft",
  // The big panel takes the keyboard too: Escape closes it, and a suggested reply can be edited.
  "painel",
]);

/** The three views the drop sequence owns; leaving them stops the engine. */
const UPLOAD_VIEWS: ReadonlySet<IslandViewName> = new Set([
  "upload",
  "uploading",
  "choose",
]);

const modeOrder = (m: IslandMode) =>
  m === "hidden" ? 0 : m === "compact" ? 1 : 2;

const ISLAND_VIEW_TITLES: Record<IslandViewName, string> = {
  overview: N_("Overview"),
  empty: N_("Overview"),
  approval: N_("Permission request"),
  question: N_("Question"),
  error: N_("Error"),
  finished: N_("Completed"),
  confused: N_("Island"),
  upload: N_("Drop your files here"),
  uploading: N_("Drop your files here"),
  choose: N_("Drop your files here"),
  prompt: N_("Ask Lumen"),
  note: N_("Notes"),
  taskCapture: N_("Tasks"),
  taskConfirm: N_("Tasks"),
  taskReminder: N_("Tasks"),
  fala: N_("Lumen notice"),
  capture: N_("Capture part of the screen"),
  greeting: N_("Island"),
  recap: N_("Weekly recap"),
  wardrobe: N_("Wardrobe"),
  update: N_("Update"),
  whatsNew: N_("What’s new"),
  launch: N_("New Claude Code session"),
  clipboard: N_("Clipboard history"),
  ocr: N_("Copy text from the screen"),
  agenda: N_("Agenda"),
  githubDraft: N_("New draft PR"),
  painel: N_("Big panel"),
};

export class Island {
  readonly fsm = new IslandStateMachine();
  /** Mochi on the desktop: his life cycle and the drag out of the island. */
  readonly desktop: DesktopLink;

  private root: HTMLElement;
  private islandEl!: HTMLElement;
  private clipEl!: HTMLElement;
  private contentEl!: HTMLElement;
  private viewsEl!: HTMLElement;
  private viewHeading!: HTMLHeadingElement;
  private botButton!: HTMLButtonElement;
  private botCanvas!: HTMLCanvasElement;
  private botGlow!: HTMLElement;
  private companionPopover!: CompanionActionPopover;
  private botMouseClickHandled = false;
  private botBtnSize = 0;
  private greetingCanvas!: HTMLCanvasElement;
  private miniGrid!: HTMLElement;
  private clockEl!: HTMLElement;
  private clockTimer?: number;
  /** The timer that closes the note on screen, and which note it belongs to. */
  private noteTimer?: number;
  private noteSeq = 0;
  /** The closed island's one line (core/closed.ts), and what it last showed. */
  private closedEl!: HTMLElement;
  private closedDot!: HTMLElement;
  private closedText!: HTMLElement;
  private closedKey = "";
  /** Width of the closed island for what it shows now. */
  private closedW = 120;
  /** Mochi's little life in the closed island: where he looks, and until when
   *  the loop runs for what he is doing (a blink, a glance). */
  private closedLook = { x: 0, y: 0 };
  private closedAwakeUntil = 0;
  private closedLife: number | null = null;
  /** The size the window was last folded to, so a new one is only sent on a change. */
  private collapsedTo = { w: 0, h: 0 };
  private countdown!: HTMLElement;
  private vitalsLine!: HTMLElement;
  /** AP03: o indicador da observação supervisionada (só situação e desde quando). */
  private observacao!: IndicadorObservacao;
  /** AP05: o indicador da concentração (aparece só com ela em curso). */
  private concentracaoEl!: HTMLButtonElement;
  /** Mounted Island status pills participating in hit-testing and focus recovery. */
  private statusPills: HTMLElement[] = [];
  private vitalsDot!: HTMLElement;
  private vitalsText!: HTMLElement;
  private vitalsTimer: number | null = null;
  private busySamples = 0;
  private heatBaseline: number | null = null;
  private previousBattery: VitalsReading["battery"] = null;
  private vitalsMood: MochiMood = CALM;
  private vitalsSummary: string | null = null;
  private compactPlan!: HTMLElement;
  private compactPlanDot!: HTMLElement;
  private compactPlanLabel!: HTMLElement;
  private compactCenterEl!: HTMLElement;
  private compactCenterDot!: HTMLElement;
  private compactCenterNote!: HTMLElement;
  private compactCenterText!: HTMLElement;
  private compactCenterExtra!: HTMLElement;
  private compactCenterChevron!: SVGElement;
  private compactCenterAction: CompactCenterAction | null = null;
  private compactTodos: TodoItem[] = [];
  private compactNotice: CompactNotice | null = null;
  private compactNoticeTimer: number | null = null;
  private compactNoticeQueue = new CompactNoticeQueue();
  private activeCompactNotice: QueuedCompactNotice | null = null;
  private revealedForCompactNotice = false;
  private lastCompactW = COMPACT_W;
  private wakeStrip!: HTMLElement;

  private header!: HeaderHost;
  private views!: ViewRegistry;
  private mountedViews = new WeakSet<ViewHost>();
  private viewRequestToken = 0;
  private pendingView: IslandViewName | null = null;
  private uploadCanvas: UploadCanvas | null = null;
  private uploadSeqMod: typeof import("../upload/sequence") | null = null;
  private uploadLoadPromise: Promise<{
    canvas: UploadCanvas;
    seq: typeof import("../upload/sequence");
  }> | null = null;
  /** The sessions listed on the drop card while a file is over it. */
  private sessionDrop!: SessionDropList;

  private width = new Tracked(NOTCH_W);
  private height = new Tracked(0);
  private radius = new Tracked(ROUNDED_CORNER);
  /** The edge the island hangs from (Rust's `island-dock`). */
  private dock: Dock = TOP_DOCK;
  private botCx = new Spring(46);
  private botCy = new Spring(16);
  private botSize = new Spring(10);

  private engine = new BotEngine();
  private greeting = new Greeting();
  private greetingShown = false;

  private running = false;
  private lastFrame = 0;
  private dirty = true;
  private canvasPx = 0;
  /** The pixel ratio Mochi's bitmap was sized for: it changes with the monitor. */
  private canvasDpr = 0;

  // Rust starts the window at full size so the launch greeting has room.
  private collapsed = false;
  private collapseTimer: number | null = null;
  private wasInIsland = false;
  /** A reply is being typed in a card (WhatsApp): the island stays open. */
  private holdingOpen = false;
  private activeTaskReminderId: string | null = null;
  /** The big panel: the black shape's size (from Rust, the display's 70 % × 60 %), and whether the window is the big one. */
  private painelSize: { w: number; h: number } | null = null;
  private windowBig = false;
  private painelRestoreTimer: number | null = null;
  /** openPainel is waiting for Rust: nothing may shrink the window until it answers. */
  private painelOpening = false;
  private painelPinned = false;
  /** An approval took the big panel off the screen: once answered, the panel comes back (see `closeApproval`). */
  private painelAntesDaAprovacao = false;
  /** Last shape handed to Rust for the click-through test. */
  private pushedRect = { x: -1, y: -1, w: -1, h: -1 };
  private lastRectPushMs = 0;
  /** The "⋯" menu is open: the window makes room for it and the click area takes it in. */
  private menuOpen = false;
  /** The room the window has been asked for while the menu is open (px lógicos). */
  private menuRoom = 0;
  /** The overlay currently carrying the inline place and cap that clickBox sets while open. */
  private styledOverlay: HTMLElement | null = null;

  // Bot hover → love (IslandWindowController.botHoverIn)
  private botHovering = false;
  private vitalsHovering = false;
  private botHoverTimer: number | null = null;
  private lastLoveTime = 0;
  private botHoverStart = { x: 0, y: 0 };

  private confusedRecovery: number | null = null;
  private prevViewBeforeConfused: IslandViewName = "overview";
  private lastSyncedView: IslandViewName | null = null;

  /** The launch greeting ended, or the island came out of hidden — two of the
   *  moments the Monday recap may open (see src/recap/recap.ts). */
  onGreetingDone: (() => void) | null = null;
  onWake: (() => void) | null = null;

  /** Where a press on Mochi started: moving past DRAG_THRESHOLD drags him out. */
  private botPress: { x: number; y: number } | null = null;
  /** The press on Mochi started on the open island: a click without a drag opens the big panel. */
  private botPressOnOpenIsland = false;
  /** Where a press on the island (not Mochi, not a control) started: moving it drags the island. */
  private islandPress: { x: number; y: number } | null = null;
  private islandDragging = false;

  /** The next reveal from hidden makes no sound: no peek (music starting, as on macOS) nor open. */
  private silentReveal = false;

  /** Drop sequence bookkeeping: last tick played, and whether the ✓ has fired. */
  private uploadTens = 0;
  private uploadDone = false;
  private dragLeaveTimer: number | null = null;
  /** The view an alert() is opening on, while its forceHome() runs. */
  private alertView: IslandViewName | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.desktop = new DesktopLink({
      reveal: () => this.reveal(),
      wardrobeFromDesktop: () => this.wardrobeFromDesktop(),
      dizzyFromDesktop: () => this.handleDizzy(),
      askAboutWindow: () => {
        if (!State.paused) this.alert("prompt");
      },
    });
    this.build();
    this.wireFsm();
    this.wireInput();
    this.engine.onDizzy = () => this.handleDizzy();
    this.greeting.onComplete = () => {
      this.fsm.greetComplete();
      this.onGreetingDone?.();
    };
    State.subscribe(() => {
      this.dirty = true;
      this.ensureRunning();
      this.refreshVitalsSampling();
      this.syncVitalsLine();
    });
    sharedMascotCache.onReady(() => {
      this.dirty = true;
      this.ensureRunning();
    });
    subscribeMascotPreferences(() => {
      if (isMascotStaticMotion()) {
        this.botCx.set(this.botCx.target);
        this.botCy.set(this.botCy.target);
        this.botSize.set(this.botSize.target);
      }
      this.dirty = true;
      this.ensureRunning();
    });
    this.refreshVitalsSampling();
    void this.iniciarObservacao();
    void iniciarConcentracao();
    void onEvent<PreparedActionChatContext>(
      "prepared-action-chat-handoff",
      (payload) => {
        if (payload && typeof payload.title === "string") {
          State.setPreparedActionContext(payload);
        }
      },
    );
  }

  /**
   * AP03: lê a situação da observação ao abrir a ilha e acompanha as mudanças. Sem Tauri ou sem
   * resposta, o indicador fica escondido. Só a situação chega aqui, nunca o que foi lido.
   */
  private async iniciarObservacao() {
    const visao = await Bridge.proativoObservacao();
    this.observacao.atualizar(visao, { silent: true });
    await onEvent<VisaoObservacao>("proativo-observacao-changed", (v) =>
      this.observacao.atualizar(v),
    );
    await onEvent<OfertaPautaObservacao>("proativo-oferta-pauta", (oferta) => {
      if (State.paused || State.pendingApproval) return;
      if (State.mode === "hidden") this.revealSilently();
      this.pushCompactNotice(
        textoOfertaPauta(oferta),
        "var(--hub-accent)",
        { kind: "ofertaPauta", ofertaId: oferta.ofertaId },
        12_000,
        false,
        "alert",
      );
      this.ensureRunning();
    });
  }

  /**
   * O clique do indicador: encerra a observação. Se o comando falhar, o indicador continua como
   * estava, porque a sessão pode seguir aberta.
   */
  private async encerrarObservacao() {
    const visao = await Bridge.proativoObservacaoEncerrar();
    if (visao) {
      this.observacao.atualizar(visao);
      this.applyGeometry();
    }
  }

  /** The request has its answer: the card goes and the session carries on. */
  private closeApproval() {
    // Answered from the big panel: it stays open, unless another request takes the island over.
    const inPainel = State.mode === "expanded" && State.view === "painel";
    State.endApproval();
    // A approval that took the big panel off the screen (the Board's "Concluir" on an Orbit card):
    // once the last one is answered, the panel comes back on the tab it was on.
    if (!State.pendingApproval && this.painelAntesDaAprovacao) {
      this.painelAntesDaAprovacao = false;
      if (!inPainel) {
        void this.voltarAoPainel();
        return;
      }
    }
    if (inPainel && !State.pendingApproval) {
      State.notify();
      return;
    }
    if (State.pendingApproval) {
      const view = State.pendingApproval.questions ? "question" : "approval";
      this.setView(view);
      Sound.play(view);
      return;
    }
    this.recomputePinning();
    this.setView(State.defaultView());
  }

  /**
   * Tira da tela as confirmações pró-ativas que `sai` escolher (respondidas por outro lugar ou
   * vencidas), sem enviar aprovação nem recusa.
   */
  dismissProativoConfirmacao(sai: (ocorrenciaId: string) => boolean) {
    const match = (item: { coucouKind?: string; requestId: string }) =>
      item.coucouKind === "proativo_passo" &&
      sai(item.requestId.slice("proativo:".length));

    const beforeLen = State.approvalQueue.length;
    if (beforeLen > 0) {
      State.approvalQueue = State.approvalQueue.filter((item) => !match(item));
    }
    const queueChanged = State.approvalQueue.length !== beforeLen;

    const current = State.pendingApproval;
    if (!current || !match(current)) {
      if (queueChanged) State.notify();
      return;
    }

    const wasExpanded = State.mode === "expanded";
    const wasApprovalView = State.view === "approval";
    const inPainel = wasExpanded && State.view === "painel";
    State.endApproval();

    if (!State.pendingApproval && this.painelAntesDaAprovacao) {
      this.painelAntesDaAprovacao = false;
      if (!inPainel && wasExpanded) {
        void this.voltarAoPainel();
        return;
      }
    }
    if (inPainel && !State.pendingApproval) {
      State.notify();
      return;
    }
    if (State.pendingApproval) {
      if (wasExpanded) {
        const view = State.pendingApproval.questions ? "question" : "approval";
        this.setView(view);
        Sound.play(view);
      } else {
        State.notify();
        this.dirty = true;
        this.ensureRunning();
      }
      return;
    }

    this.recomputePinning(true);
    if (wasExpanded && wasApprovalView) {
      this.setView(State.defaultView());
    } else {
      if (wasApprovalView) State.view = State.defaultView();
      State.notify();
      this.dirty = true;
      this.ensureRunning();
    }
  }

  /**
   * Folds a card that is waiting for an answer down to the compact island,
   * without answering it (Mac #290). Nothing is decided: the request keeps
   * waiting, the island stays on screen, and opening it shows the card again.
   */
  foldApproval() {
    if (!State.pendingApproval || State.mode !== "expanded") return;
    // Folded by the owner: there is no panel to hand back when it is answered.
    this.painelAntesDaAprovacao = false;
    State.isPinned = true;
    this.recomputePinning();
    this.fsm.forcePetit();
  }

  // ── DOM ─────────────────────────────────────────────────────────────────────

  private build() {
    const actions = this.viewActions();
    this.buildCompactParts();
    this.buildContent(actions);
    this.assembleIsland();
  }

  /** O que as views e o cabeçalho pedem à ilha. */
  private viewActions(): ViewActions {
    return {
      setView: (v) => this.setView(v),
      cancelDrop: () => this.discardDrop(),
      draftDroppedFile: () => this.draftDroppedFile(),
      collapse: () => this.collapse(),
      foldApproval: () => this.foldApproval(),
      setFocus: (id) => {
        State.setFocus(id);
        Sound.play("blip");
        // A pill with a waiting request opens on its card: going back to it
        // after looking at another pill brings the card up again.
        const req = State.pendingApproval;
        const task = State.focusTask;
        if (req?.pillId === id)
          this.setView(req.questions ? "question" : "approval");
        // Settings → General → Clicking an agent opens its window.
        else if (
          State.settings.clickOpensWindow &&
          task &&
          (task.sessionId || task.id === CLAUDE_DESKTOP_ID)
        ) {
          openSessionWindow(task);
        }
      },
      openTerminal: () => openSessionWindow(State.focusTask),
      // Botão ↗ — foca ou abre o app/sessão em foco (Mail, Codex, Claude, Antigravity e demais integrações).
      openTarget: () => {
        const target = resolveJumpTarget(
          State.focusTask,
          State.lastWorkspaceSessionCwd,
          {
            giteaConfigured: Boolean(
              State.integrations.integration_gitea?.configured,
            ),
          },
        );
        if (!target) return;
        switch (target.kind) {
          case "focusTarget":
            void Bridge.openFocusTarget(
              target.pillId,
              target.sessionId,
              target.cwd,
            );
            break;
          case "whatsapp":
            // WhatsApp Desktop at the open conversation; WhatsApp Web when it isn't installed.
            void Bridge.whatsappOpenApp();
            break;
          case "gitlab":
            void Bridge.openGitLab();
            break;
          case "gitea":
            void Bridge.openGitea();
            break;
          case "spotify":
            void Bridge.spotifyOpen();
            break;
          case "vscode":
            void Bridge.openInVSCode(target.path);
            break;
          case "url":
            void Bridge.openUrl(target.url);
            break;
        }
      },
      openUrl: (url) => {
        if (url) void Bridge.openUrl(url);
      },
      decide: (d) => {
        const req = State.pendingApproval;
        void Bridge.log(`decide ${d} req=${req?.requestId ?? "none"}`);
        if (!req) return;
        if (req.coucouKind === "proativo_passo" && req.proativo) {
          if (req.proativo.discreto) return;
          const decisao = d === "deny" ? "recusar" : "aprovar";
          const p = req.proativo;
          Sound.play(decisao === "recusar" ? "blip" : "approve");
          State.clearNeedsYou(req.pillId);
          this.closeApproval();
          void MissoesBridge.responder(
            p.ocorrenciaId,
            p.versaoPedido,
            decisao,
            p.impressao,
          ).then((res) => {
            if (!res.ok) {
              announce(res.error, { politeness: "assertive" });
              this.pushCompactNotice(
                res.error,
                "#EF4444",
                undefined,
                8_000,
                false,
                "alert",
              );
              return;
            }
            if (
              respostaProativoValida(res.value) &&
              res.value.resultado !== "efeito" &&
              res.value.mensagem
            ) {
              announce(res.value.mensagem, { politeness: "assertive" });
              this.pushCompactNotice(
                res.value.mensagem,
                "#F5A524",
                undefined,
                8_000,
                false,
                "alert",
              );
            }
          });
          return;
        }
        const effective =
          d === "always" &&
          !(
            req.coucouKind === "mochi_tool" &&
            req.allowAlways === true &&
            req.mochiRisk !== "high"
          )
            ? "allow"
            : d;
        Sound.play(effective === "deny" ? "blip" : "approve");
        void Bridge.approvalDecision(req.requestId, effective);
        State.clearNeedsYou(req.pillId);
        this.closeApproval();
      },
      answer: (answers) => {
        const req = State.pendingApproval;
        if (!req) return;
        Sound.play("approve");
        void Bridge.approvalAnswer(req.requestId, answers);
        State.clearNeedsYou(req.pillId);
        this.closeApproval();
      },
      answerInTerminal: () => {
        const req = State.pendingApproval;
        if (!req) return;
        Sound.play("blip");
        if (req.coucouKind === "proativo_passo") {
          this.foldApproval();
          return;
        }
        if (req.coucouKind === "mochi_tool") {
          void Bridge.approvalDecision(req.requestId, "deny");
        } else {
          void Bridge.approvalDecline(req.requestId);
        }
        this.closeApproval();
      },
      toggleSound: () => {
        State.settings.soundEnabled = !State.settings.soundEnabled;
        Sound.setEnabled(State.settings.soundEnabled);
        void Bridge.saveSettings(State.settings);
        State.notify();
      },
      setVolume: (v) => {
        State.settings.soundVolume = v;
        Sound.setVolume(v);
        void Bridge.saveSettings(State.settings);
        State.notify();
      },
      setAutoClose: (s) => {
        State.settings.autoCloseInterval = s;
        this.fsm.homeToPetitDelay = s;
        void Bridge.saveSettings(State.settings);
        State.notify();
      },
      openSettingsWindow: (page) => void Bridge.openSettingsWindow(page),
      blip: () => Sound.play("blip"),
      keyboard: (on) => {
        // The chat and launch views manage the keyboard on their own.
        if (on) void Bridge.focusWindow(true);
        else if (!TYPING_VIEWS.has(State.view) && State.mode === "expanded")
          void Bridge.focusWindow(false);
      },
      launched: () => {
        Sound.play("send");
        this.engine.triggerEmote("happy");
        this.collapse();
      },
      closePainel: () => this.closePainel(),
      togglePainel: () => void this.togglePainel(),
      toggleCompanionMenu: (trigger) => this.toggleCompanionMenu(trigger),
      showCardFor: (pillId) => this.showCardFor(pillId),
      openChat: () => this.openChatFromPainel(),
      openPainelAt: (area) => void this.openPainelAt(area),
      menuOpenChanged: (open) => this.setMenuOpen(open),
      holdOpen: (on) => {
        if (this.holdingOpen === on) return;
        this.holdingOpen = on;
        this.recomputePinning(!on);
      },
    };
  }

  /** As peças do modo compacto, fechado e escondido (faixa, ponto, relógio, plano, centro). */
  private buildCompactParts() {
    this.wakeStrip = h("div", { id: "wake-strip" });
    this.closedDot = h("span", { class: "dot" });
    this.closedText = h("span", { class: "text" });
    this.closedEl = h(
      "div",
      { id: "island-closed" },
      this.closedDot,
      this.closedText,
    );
    this.botGlow = h("div", { id: "bot-glow" });
    const companion = companionButton({
      id: "bot-btn",
      canvasId: "bot-canvas",
      label: tl("Lumen companion"),
      title: "Painel grande do Lumen",
      onClick: (e) => {
        e.stopPropagation();
        if (this.botMouseClickHandled) {
          this.botMouseClickHandled = false;
          return;
        }
        Sound.resume();
        this.fsm.userInteracted();
        if (State.mode !== "expanded") {
          this.fsm.click();
          return;
        }
        void this.togglePainel();
      },
      onKeyDown: (e) => {
        const ke = e as KeyboardEvent;
        if ((ke.shiftKey && ke.key === "F10") || ke.key === "ContextMenu") {
          ke.preventDefault();
          ke.stopPropagation();
          this.toggleCompanionMenu(this.botButton);
        }
      },
    });
    this.botButton = companion.button;
    this.botCanvas = companion.canvas;
    this.companionPopover = new CompanionActionPopover({
      label: tl("Lumen actions"),
      title: tl("Lumen actions"),
      variant: "island",
      actions: [
        {
          id: "painel",
          label: tl("Big panel"),
          icon: "expand",
          onSelect: () => void this.togglePainel(),
        },
        {
          id: "wardrobe",
          label: tl("Wardrobe"),
          icon: "wardrobe",
          onSelect: () => this.toggleWardrobe(),
        },
        {
          id: "desktop",
          label: tl("Send to desktop"),
          icon: "desktop",
          onSelect: () => this.flyOutOrHome(),
        },
      ],
      islandPosition: {
        getCorner: () => State.settings.islandCorner || "top",
        onSelect: (corner) => {
          State.settings.islandCorner = corner;
          void Bridge.saveSettings(State.settings);
          State.notify();
          this.applyGeometry();
        },
      },
      getInertTargets: () => [
        this.clipEl,
        this.botButton,
        this.miniGrid,
        this.compactCenterEl,
        this.compactPlan,
        this.clockEl,
        this.closedEl,
        this.countdown,
        this.vitalsLine,
      ],
      onOpenChange: (open) => {
        if (open) {
          if (this.menuOpen) this.header?.closeMenu?.();
          this.recomputePinning();
          void Bridge.focusWindow(true);
          this.applyGeometry();
        } else {
          this.onOverlayClosed();
        }
      },
    });
    this.greetingCanvas = informativeCanvas(tl("Lumen greeting animation"), {
      id: "greeting-canvas",
    });
    this.miniGrid = h("div", {
      id: "mini-grid",
      role: "group",
      "aria-label": tl("Active agents"),
      "aria-live": "polite",
      "aria-hidden": "true",
    });
    this.clockEl = h("div", { id: "island-clock" });
    this.countdown = h("div", { id: "countdown" });
    this.vitalsDot = h("span", { class: "dot" });
    this.vitalsText = h("span", {});
    this.vitalsLine = h(
      "div",
      { id: "vitals-line" },
      this.vitalsDot,
      this.vitalsText,
    );
    this.observacao = montarIndicadorObservacao(
      () => {
        void this.encerrarObservacao();
      },
      {
        resolveFallbackFocus: () =>
          this.resolveStatusPillFallbackTarget(this.observacao.el),
        onVisibilityChange: () => this.applyGeometry(),
      },
    );
    this.concentracaoEl = montarIndicadorConcentracao({
      resolveFallbackFocus: () =>
        this.resolveStatusPillFallbackTarget(this.concentracaoEl),
      onVisibilityChange: () => this.applyGeometry(),
    });
    this.statusPills = [this.observacao.el, this.concentracaoEl];
    this.compactPlanDot = h("i", { class: "compact-plan-dot" });
    this.compactPlanLabel = h("span", { class: "compact-plan-label" });
    this.compactPlan = h(
      "button",
      {
        id: "compact-plan",
        title: tl("Claude plan usage"),
        onmousedown: (e) => {
          e.stopPropagation();
        },
        onclick: (e) => {
          e.stopPropagation();
          const me = e as MouseEvent;
          if (me.button === 0) this.openClaudePlan();
        },
      },
      this.compactPlanDot,
      this.compactPlanLabel,
    );
    this.compactCenterDot = h("span", { class: "compact-center-dot" });
    this.compactCenterNote = h("span", {
      class: "compact-center-note",
      text: "♪",
    });
    this.compactCenterText = h("span", { class: "compact-center-text" });
    this.compactCenterExtra = h("span", {
      class: "compact-center-extra",
      "aria-hidden": "true",
    });
    this.compactCenterChevron = svg(ICONS.chevronRight, 9, { stroke: 2.4 });
    this.compactCenterChevron.classList.add("compact-center-chevron");
    this.compactCenterChevron.setAttribute("aria-hidden", "true");
    this.compactCenterEl = h(
      "button",
      {
        type: "button",
        id: "compact-center",
        onmousedown: (e) => {
          e.stopPropagation();
        },
        onclick: (e) => {
          e.stopPropagation();
          this.activateCompactCenter();
        },
      },
      this.compactCenterDot,
      this.compactCenterNote,
      this.compactCenterText,
      this.compactCenterExtra,
      this.compactCenterChevron,
    );
  }

  /** O cabeçalho, as views e a área do arrastar-e-soltar. */
  private buildContent(actions: ViewActions) {
    this.viewsEl = h("main", { id: "views" });
    this.header = buildHeader(actions, this.viewsEl);
    this.views = buildViews(actions, () => this.animateGeometry(false), {
      headerEl: this.header.el,
    });
    this.viewHeading = h("h1", {
      class: "sr-only",
      text: t(ISLAND_VIEW_TITLES[State.view]),
    });
    this.viewsEl.append(this.viewHeading);
    this.contentEl = h("div", { id: "content" }, this.header.el, this.viewsEl);
    setSubtreeActive(this.contentEl, false);

    this.sessionDrop = buildSessionDropList();
  }

  /** Lazily loads UploadCanvas and UploadSeq on the first file drag or drop. */
  private ensureUploadCanvas(): Promise<{
    canvas: UploadCanvas;
    seq: typeof import("../upload/sequence");
  }> {
    if (this.uploadCanvas && this.uploadSeqMod) {
      return Promise.resolve({
        canvas: this.uploadCanvas,
        seq: this.uploadSeqMod,
      });
    }
    if (this.uploadLoadPromise) return this.uploadLoadPromise;
    this.uploadLoadPromise = Promise.all([
      import("../upload/canvas"),
      import("../upload/sequence"),
    ])
      .then(([canvasMod, seqMod]) => {
        this.uploadSeqMod = seqMod;
        if (!this.uploadCanvas) {
          // The drop sequence draws the card, the bar and its own Mochi. It sits under
          // the header, which stays visible on top of it exactly as on macOS.
          const canvas = new canvasMod.UploadCanvas({
            ask: () => {
              if (!State.droppedFileReady) return;
              State.promptContext = State.droppedFile
                ? {
                    kind: "file",
                    name: State.droppedFile.name,
                    path: State.droppedFile.path,
                  }
                : null;
              this.setView("prompt");
            },
            cancel: () => this.discardDrop(),
            draft: () => this.draftDroppedFile(),
          });
          canvas.el.append(this.sessionDrop.el);
          canvas.el.style.left = `${(this.width.value - EXPANDED_W) / 2}px`;
          this.clipEl.insertBefore(canvas.el, this.contentEl);
          this.uploadCanvas = canvas;
        }
        return { canvas: this.uploadCanvas, seq: seqMod };
      })
      .catch((err) => {
        this.uploadLoadPromise = null;
        throw err;
      });
    return this.uploadLoadPromise;
  }

  /** Monta a ilha com as peças prontas e põe na raiz. */
  private assembleIsland() {
    this.clipEl = h(
      "div",
      { id: "island-clip" },
      this.greetingCanvas,
      this.contentEl,
    );
    this.islandEl = h(
      "div",
      { id: "island" },
      this.clipEl,
      this.botGlow,
      this.botButton,
      this.companionPopover.el,
      this.header.menuEl,
      this.miniGrid,
      this.compactCenterEl,
      this.compactPlan,
      this.clockEl,
      this.closedEl,
      this.countdown,
      this.vitalsLine,
      this.observacao.el,
      this.concentracaoEl,
    );

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.greetingCanvas.width = Math.round(EXPANDED_W * dpr);
    this.greetingCanvas.height = Math.round(150 * dpr);
    this.greetingCanvas.style.width = `${EXPANDED_W}px`;
    this.greetingCanvas.style.height = "150px";

    this.root.append(this.wakeStrip, this.islandEl);
    this.applyGeometry();
    window.addEventListener("resize", () => this.applyGeometry());
  }

  // ── FSM ─────────────────────────────────────────────────────────────────────

  private wireFsm() {
    this.fsm.homeToPetitDelay = State.settings.autoCloseInterval;
    this.fsm.openOnHover = State.settings.openOnHover;
    // Keep inbox shortcuts under the pointer until the user can click them.
    this.fsm.canOpenOnHover = () => {
      const kind = this.getCompactCenterItem()?.kind;
      return kind !== "whatsapp" && kind !== "mail";
    };
    this.fsm.onTransition = (from, to) => {
      // The greeting is over, however it ended: back to his desktop spot.
      if (from === "coucou" && to !== "coucou") this.desktop.launch();
      switch (to) {
        case "hidden":
          this.setMode("hidden");
          break;
        case "petit":
          if (from === "coucou") this.greeting.interrupt();
          else if (from === "hidden" && !this.silentReveal) Sound.play("peek");
          this.setMode("compact");
          if (from === "coucou") State.view = State.defaultView();
          if (!this.wasInIsland) this.fsm.mouseLeft();
          break;
        case "home":
          this.expand(this.openingView());
          if (!this.wasInIsland) this.fsm.mouseLeft();
          // Hooks may have been installed in a terminal since: the idle cards
          // say so on the next open, without polling while the island is shut.
          void refreshHookPills();
          break;
        case "coucou":
          this.expand("greeting");
          this.greeting.start();
          break;
      }
      State.notify();
      if (from === "hidden") this.onWake?.();
    };
    onReducedMotionChange((reduced) => {
      if (reduced) {
        this.width.step(0);
        this.height.step(0);
        this.radius.step(0);
        this.botCx.set(this.botCx.target);
        this.botCy.set(this.botCy.target);
        this.botSize.set(this.botSize.target);
        this.applyGeometry();
      }
      if (State.mode !== "hidden" || this.running) {
        this.ensureRunning();
      }
    });
  }

  launch() {
    this.fsm.launch();
  }

  // ── Mode / view ─────────────────────────────────────────────────────────────

  private setMode(mode: IslandMode) {
    const prev = State.mode;
    if (mode === prev) return;
    State.mode = mode;
    if (mode === "expanded" && !this.silentReveal) Sound.play("open");
    if (prev === "expanded") {
      Sound.play("close");
      // A folded card is still waiting: it keeps the island pinned.
      if (!State.pendingApproval) State.isPinned = false;
      void Bridge.focusWindow(false);
      // Another pill's alert borrowed the front: the pill you had comes back (Mac).
      restoreAlertFocus();
    }
    if (mode !== "expanded") {
      for (const [, v] of this.views.mounted()) {
        v.setActive?.(false, { restoreFocus: false });
      }
      closePlanCard();
      this.engine.resetMorph();
      // Nothing can be seen of the sequence once the island is shut, and leaving
      // it running would keep the frame loop awake — the island must cost
      // nothing while hidden.
      this.uploadSeqMod?.UploadSeq.deactivate();
    }
    // Folding all the way: the closed island's width for what it will show.
    if (mode === "hidden") this.updateClosed();
    else this.closedEl.classList.remove("on");
    if (mode !== "compact") {
      this.revealedForCompactNotice = false;
      if (this.compactNoticeTimer != null) {
        window.clearTimeout(this.compactNoticeTimer);
        this.compactNoticeTimer = null;
      }
      if (mode === "hidden") {
        this.compactNotice = null;
        this.activeCompactNotice = null;
      }
    }
    if (mode === "compact") {
      this.lastCompactW = this.targetSize().w;
      if (
        this.activeCompactNotice == null &&
        this.compactNoticeQueue.size > 0
      ) {
        this.pumpCompactNoticeQueue();
      }
    }
    this.syncClockTimer();
    // Agenda e clima só leem e só andam com a ilha à vista; escondida, fica só o próximo limite.
    IlhaInfo.setVisible(mode !== "hidden");
    this.scheduleClosedLife();
    this.updateWindowCollapsed();
    this.animateGeometry(modeOrder(mode) < modeOrder(prev));
    State.notify();
  }

  /** True while the drop sequence owns the island body. */
  private get uploadActive(): boolean {
    return (
      State.mode === "expanded" &&
      this.uploadCanvas != null &&
      this.uploadSeqMod?.UploadSeq.isActive === true &&
      UPLOAD_VIEWS.has(State.view)
    );
  }

  /** Navigating out of the drop flow ends the sequence, as on macOS. */
  private stopSequenceIfLeaving(view: IslandViewName) {
    if (this.uploadSeqMod?.UploadSeq.isActive && !UPLOAD_VIEWS.has(view))
      this.uploadSeqMod.UploadSeq.deactivate();
  }

  /** Click on compact plan gauge: opens the Claude plan card on the overview. */
  openClaudePlan() {
    Sound.resume();
    State.lastActivity = performance.now();
    this.fsm.userInteracted();
    State.planDetailIsCodex = false;
    State.planDetailIsAgy = false;
    State.showingPlanDetail = true;
    this.fsm.forceHome();
    this.expand("overview");
    State.notify();
  }

  /** Abre o card de uso do provedor (ou foca a pílula correspondente se o medidor estiver desligado). */
  openPlan(provider: PlanProvider) {
    Sound.resume();
    State.lastActivity = performance.now();
    this.fsm.userInteracted();
    const s = State.settings;
    const pillEnabled =
      provider === "agy"
        ? s.showAntigravityPlanInNotch
        : provider === "codex"
          ? s.showCodexPlanInNotch
          : s.planRelayInstalled &&
            (s.showPlanInNotch || s.showPlanInCompactIsland);

    if (pillEnabled) {
      State.planDetailIsCodex = provider === "codex";
      State.planDetailIsAgy = provider === "agy";
      State.showingPlanDetail = true;
      if (provider === "codex") refreshCodexPlanUsage();
      else if (provider === "agy") refreshAgyPlanUsage();
      this.fsm.forceHome();
      this.expand("overview");
      State.notify();
      return;
    }

    const fallbackPill =
      provider === "codex"
        ? "agent_codex"
        : provider === "agy"
          ? "agent_antigravity"
          : "integration_claude";
    if (State.tasks.some((task) => task.id === fallbackPill)) {
      State.setFocus(fallbackPill);
    }
    this.fsm.forceHome();
    this.expand("overview");
  }

  expand(view: IslandViewName) {
    this.stopSequenceIfLeaving(view);
    if (view !== "overview") closePlanCard();
    State.view = view;
    if (State.mode !== "expanded") this.setMode("expanded");
    else this.animateGeometry(false);
    State.lastActivity = performance.now();
    State.notify();
  }

  setView(view: IslandViewName) {
    this.stopSequenceIfLeaving(view);
    if (view !== "overview") closePlanCard();
    if (State.mode !== "expanded") {
      this.fsm.forceHome();
      State.view = view;
      this.animateGeometry(false);
      State.notify();
      return;
    }
    const grew = VIEW_LAYOUTS[view].height >= VIEW_LAYOUTS[State.view].height;
    State.view = view;
    State.lastActivity = performance.now();
    this.animateGeometry(!grew);
    State.notify();
  }

  collapse() {
    if (this.companionPopover?.open) this.companionPopover.close(false);
    this.header?.closeMenu?.();
    // A waiting card is only ever folded, never dropped by a close.
    if (State.pendingApproval) {
      this.foldApproval();
      return;
    }
    State.isPinned = false;
    this.holdingOpen = false;
    this.painelPinned = false;
    this.recomputePinning();
    // Drive the state machine rather than the mode: setting the mode behind its
    // back left it thinking the island was still open, and a click on the compact
    // island then did nothing — the island could never be reopened.
    this.fsm.forcePetit();
  }

  /** Alert from the hook server: open on this view. Pinned alerts never auto-close. */
  alert(view: IslandViewName): boolean {
    // "Só avisos importantes" (Perfis por app): permissões e perguntas passam; o resto do que é automático espera.
    if (!popAllowed(State.quietApp, view)) return false;
    this.painelAntesDaAprovacao =
      view === "approval" &&
      State.mode === "expanded" &&
      State.view === "painel";
    this.recomputePinning();
    // Going home opens on openingView(): make that the alert's view, or the detour
    // through the default view ends a drop sequence that has just started.
    this.alertView = view;
    try {
      this.fsm.forceHome();
    } finally {
      this.alertView = null;
    }
    this.expand(view);
    return true;
  }

  /** A new Coucou waits and Mochi has nothing else to say (he is blue). */
  private updateHintOn(): boolean {
    return (
      !State.paused &&
      showsUpdateHint(
        Updates.waiting(),
        State.effectiveState,
        State.pendingApproval != null,
      )
    );
  }

  /**
   * What a click or a hover opens on: while Mochi is blue, the new version
   * ("Coucou X is out", Update now); otherwise the usual view. A waiting
   * permission or question always comes first.
   */
  private openingView(): IslandViewName {
    if (this.alertView) return this.alertView;
    return this.updateHintOn() ? "update" : State.defaultView();
  }

  /** `user`: a click or a menu asked for it. Otherwise it is the island's own doing, which "só avisos importantes" holds back. */
  reveal(user = false) {
    if (!user && !popAllowed(State.quietApp, null)) return;
    this.fsm.reveal();
  }

  /** Reveals the compact island without sound or focus stealing (subject to quietApp and paused). */
  revealSilently(): boolean {
    if (State.paused || !popAllowed(State.quietApp, null)) return false;
    const wasHidden = State.mode === "hidden";
    this.silentReveal = true;
    this.fsm.reveal();
    this.silentReveal = false;
    if (wasHidden && State.mode === "compact") {
      this.revealedForCompactNotice = true;
    }
    return State.mode === "compact";
  }

  /** Right-click on Mochi: wardrobe open ↔ back to the usual view. */
  toggleWardrobe() {
    if (State.paused || State.mode === "hidden") return;
    // The greeting and the drop sequence draw a Mochi of their own.
    if (
      State.mode === "expanded" &&
      (State.view === "greeting" || this.uploadActive)
    )
      return;
    if (State.mode === "expanded" && State.view === "wardrobe")
      this.setView(State.defaultView());
    else this.setView("wardrobe");
  }

  /**
   * Right-click on the desktop Mochi (macOS openWardrobeFromDesktop): opens the
   * wardrobe from any state, or goes back if it is already open.
   */
  wardrobeFromDesktop() {
    this.wardrobeAnywhere();
  }

  /**
   * The wardrobe from any state — compact or hidden island included — or back
   * to the usual view if it is already open. The desktop Mochi's right-click
   * and the wardrobe shortcut (`open-wardrobe`) both land here.
   */
  wardrobeAnywhere() {
    if (State.mode === "expanded" && State.view === "wardrobe") {
      this.setView(State.defaultView());
      return;
    }
    if (State.paused) return;
    this.alert("wardrobe");
  }

  /** An alert stopped waiting for an answer: let the island auto-close again. */
  dropPin() {
    this.recomputePinning();
    // The countdown the pin held back starts now, if the mouse is elsewhere.
    if (!this.fsm.pinned && !this.wasInIsland) this.fsm.mouseLeft();
  }

  // ── Keyboard shortcuts (island/shortcuts.ts) ────────────────────────────────

  emote(name: BotEmoteName) {
    this.engine.triggerEmote(name);
    this.ensureRunning();
  }

  noteCreated() {
    const compass = this.engine as BotEngine & {
      triggerNoteWrite?: (duration?: number) => void;
    };
    if (compass.triggerNoteWrite) compass.triggerNoteWrite();
    else this.engine.triggerEmote("happy", 1.2);
    this.pushCompactNotice("Nota salva", "#34D399");
    this.ensureRunning();
  }

  taskReminder(payload: TaskReminderPayload) {
    this.activeTaskReminderId = payload.id;
    setActiveTaskReminder(payload);
    this.alert("taskReminder");
    const compass = this.engine as BotEngine & {
      triggerTaskReminder?: (duration?: number) => void;
    };
    if (compass.triggerTaskReminder) compass.triggerTaskReminder();
    else this.engine.triggerEmote("happy", 1.5);
    this.ensureRunning();
  }

  taskDismiss(taskId: string) {
    if (this.activeTaskReminderId !== taskId) return;
    this.activeTaskReminderId = null;
    if (State.view !== "taskReminder") return;
    if (State.mode === "expanded") this.collapse();
    if (State.view === "taskReminder") {
      State.view = State.defaultView();
      State.notify();
    }
  }

  taskSnoozed() {
    const compass = this.engine as BotEngine & {
      triggerTaskSnooze?: (duration?: number) => void;
    };
    if (compass.triggerTaskSnooze) compass.triggerTaskSnooze();
    else this.engine.triggerEmote("happy", 1.1);
    this.pushCompactNotice("Lembrete adiado 10m", "#F5A524");
    this.ensureRunning();
  }

  taskCompleted() {
    const compass = this.engine as BotEngine & {
      triggerTaskCheck?: (duration?: number) => void;
    };
    if (compass.triggerTaskCheck) compass.triggerTaskCheck();
    else this.engine.triggerEmote("happy", 1.2);
    Sound.play("approve");
    this.pushCompactNotice("Tarefa concluída", "#34D399");
    this.ensureRunning();
  }

  mailInboxSummarized() {
    const compass = this.engine as BotEngine & {
      triggerMailInboxSummary?: (duration?: number) => void;
    };
    if (compass.triggerMailInboxSummary) compass.triggerMailInboxSummary();
    else this.engine.triggerEmote("happy", 1.4);
    this.pushCompactNotice("Resumo de e-mails pronto", "var(--hub-accent)", {
      kind: "focus",
      pillId: "integration_mail",
    });
    this.ensureRunning();
  }

  taskSyncState(state: "saved" | "synced") {
    const compass = this.engine as BotEngine & {
      triggerTaskSync?: (state: "saved" | "synced", duration?: number) => void;
    };
    if (compass.triggerTaskSync) compass.triggerTaskSync(state);
    else this.engine.triggerEmote(state === "synced" ? "happy" : "wink", 1.2);
    this.ensureRunning();
  }

  cloudBackup() {
    const compass = this.engine as BotEngine & {
      triggerCloudBackup?: (duration?: number) => void;
    };
    if (compass.triggerCloudBackup) compass.triggerCloudBackup();
    else this.engine.triggerEmote("happy", 1.4);
    this.pushCompactNotice("Backup concluído", "var(--hub-green)");
    this.ensureRunning();
  }

  cloudBackupFailed(rawError?: string) {
    const notice = userErrorText(
      rawError,
      "Falha no backup automático do Google Drive.",
      { context: "island.googleBackupFailed" },
    );
    this.engine.triggerEmote("surprised", 1.4);
    this.pushCompactNotice(
      notice,
      "var(--hub-red)",
      null,
      10_000,
      true,
      "alert",
      "google-backup-failed",
    );
    this.ensureRunning();
  }

  async refreshTasks() {
    const snap = await TasksBridge.state();
    if (!snap) return;
    this.setCompactTodos(snap.items ?? []);
  }

  /** Agenda ou clima mudaram: redesenha o compacto. */
  infoChanged() {
    this.dirty = true;
    this.ensureRunning();
  }

  /**
   * O aviso gentil de 10 minutos: uma linha no compacto, sem som e sem notificação (o aviso de
   * 30 min dos vigias, se ligado, é outro canal). Só avisa uma vez por compromisso.
   */
  async eventHeadsUp(event: IslandEvent) {
    if (State.paused || State.pendingApproval) return;
    if (await emSilencioProativo({ failClosedOnNull: true })) return;
    const entregar = async () => {
      if (State.paused || State.pendingApproval) return;
      // Cutucada (falas do Lumen): abre a fala com Entrar, sem som (como o aviso de 10 min, que é silencioso).
      // Se "compromisso" foi calado com "Menos disso", fica em silêncio e a ilha escondida continua dormindo.
      // Passado o teto do dia ou com a ilha ocupada, cai no aviso curto de sempre.
      this.silentReveal = true;
      let outcome: "shown" | "muted" | "fallback" = "fallback";
      try {
        const [{ Falas }, { cutucadaCompromisso }] = await Promise.all([
          loadBomDia(),
          loadFalas(),
        ]);
        outcome = await Falas.cutucarResultado(
          this,
          cutucadaCompromisso(event, Date.now()),
        );
      } finally {
        this.silentReveal = false;
      }
      if (outcome === "shown" || outcome === "muted") return;
      if (State.paused || State.pendingApproval) return;
      const minutes = Math.max(
        1,
        Math.ceil((event.startMs - Date.now()) / 60_000),
      );
      if (State.mode === "hidden") this.revealSilently();
      this.pushCompactNotice(
        `Em ${minutes} min · ${event.title}`,
        "#F5A524",
        { kind: "view", view: "agenda" },
        12_000,
        false,
        "alert",
      );
      this.ensureRunning();
    };
    const decisao = await portao(
      {
        fonte: "proativo",
        app: NOMES_FONTE.proativo,
        conversa: event.title || "Compromisso",
      },
      () => {
        void entregar();
      },
      false,
    );
    if (decisao === "fila") return;
    await entregar();
  }

  setCompactTodos(items: TodoItem[]) {
    this.compactTodos = items;
    const overdue = countOverdueTodos(items, new Date());
    const changed = State.overdueTaskCount !== overdue;
    State.overdueTaskCount = overdue;
    this.dirty = true;
    if (changed) State.notify();
    this.ensureRunning();
  }

  pushPlanAlert(alert: PlanThresholdAlert) {
    if (State.paused) return;
    if (State.mode === "hidden") this.revealSilently();
    this.pushCompactNotice(
      alert.islandText,
      alert.style.color,
      { kind: "plan", provider: alert.provider },
      alert.style.ttlMs,
      alert.style.urgent,
      "alert",
      `plan:${alert.provider}:${alert.windowKey}`,
      () => {
        Sound.play(alert.style.sound);
        if (alert.style.urgent) this.engine.triggerEmote("surprised", 1.3);
      },
    );
  }

  pushCompactNotice(
    text: string,
    color: string,
    action: CompactCenterAction | null = null,
    ttlMs = 7000,
    urgent = false,
    priority: CompactNoticePriority = "routine",
    dedupeKey?: string,
    onShow?: () => void,
  ): boolean {
    const item: QueuedCompactNotice = {
      text,
      color,
      action,
      ttlMs,
      urgent,
      priority,
      dedupeKey,
      onShow,
    };
    if (State.mode !== "compact") {
      this.compactNoticeQueue.enqueue(item);
      return false;
    }
    if (this.activeCompactNotice != null) {
      this.compactNoticeQueue.enqueue(item);
      return true;
    }
    this.displayCompactNotice(item);
    return true;
  }

  private displayCompactNotice(item: QueuedCompactNotice) {
    if (this.compactNoticeTimer != null) {
      window.clearTimeout(this.compactNoticeTimer);
      this.compactNoticeTimer = null;
    }
    this.activeCompactNotice = item;
    this.compactNotice = {
      text: item.text,
      color: item.color,
      expiresAt: Date.now() + item.ttlMs,
      urgent: item.urgent,
      action: item.action,
    };
    item.onShow?.();
    this.compactNoticeTimer = window.setTimeout(() => {
      this.compactNoticeTimer = null;
      this.compactNotice = null;
      this.activeCompactNotice = null;
      if (State.paused) {
        this.compactNoticeQueue.clear();
      } else if (State.mode === "compact" && this.pumpCompactNoticeQueue()) {
        return;
      }
      this.dirty = true;
      if (State.mode === "compact") {
        if (
          this.revealedForCompactNotice &&
          !this.wasInIsland &&
          !this.fsm.pinned
        ) {
          this.revealedForCompactNotice = false;
          this.fsm.forceHidden();
          return;
        }
        this.animateGeometry(true);
      }
      this.ensureRunning();
    }, item.ttlMs + 50);
    this.dirty = true;
    this.animateGeometry(false);
    this.ensureRunning();
  }

  private pumpCompactNoticeQueue(): boolean {
    if (State.mode !== "compact" || State.paused) return false;
    if (this.activeCompactNotice != null) return false;
    const next = this.compactNoticeQueue.dequeue();
    if (!next) return false;
    this.displayCompactNotice(next);
    return true;
  }

  /** Ctrl+P: keep the open island from folding away, or let it fold again. */
  setPinned(on: boolean) {
    State.isPinned = on;
    this.recomputePinning(!on);
    State.notify();
  }

  /** The island takes the keyboard, so its own shortcuts work (Mac: makeKey).
   *  It gives it back when it closes, or when the chat is left. */
  takeKeyboard() {
    void Bridge.focusWindow(true);
  }

  /** The desktop shortcut needs a desktop Mochi: none on GNOME's Wayland. */
  canLeaveIsland(): boolean {
    return this.desktop.supported;
  }

  /** The desktop shortcut (macOS DesktopMochiController.flyOutOrHome). */
  flyOutOrHome() {
    // The greeting and the drop sequence draw a Mochi of their own: he stays
    // for them, as he does for a drag (canDragOut).
    const busy =
      State.mode === "expanded" &&
      (State.view === "greeting" || this.uploadActive);
    if (busy && !State.mochiOnDesktop) return;
    this.desktop.flyOutOrHome();
  }

  /** Ctrl+O / Ctrl+E go to the view on screen. */
  viewCommand(command: ViewCommand): boolean {
    return Boolean(this.views.get(State.view)?.command?.(command));
  }

  // ── File drop ───────────────────────────────────────────────────────────────

  private onDragDrop(e: DragDropPayload) {
    if (e.type !== "over")
      void Bridge.log(`drag ${e.type} ${e.paths?.length ?? 0} file(s)`);
    if (State.paused) return;
    if (this.dragLeaveTimer != null && e.type !== "leave") {
      window.clearTimeout(this.dragLeaveTimer);
      this.dragLeaveTimer = null;
    }
    // Tauri's own drag events say where the pointer is (Linux, where the page
    // hears no mouse during a drag); Windows has the cursor poll (onCursor).
    if (e.position && e.type !== "leave") {
      const dpr = window.devicePixelRatio || 1;
      const rect = this.islandRect();
      this.updateDropTarget(
        e.position.x / dpr - rect.x,
        e.position.y / dpr - rect.y,
      );
    }
    switch (e.type) {
      case "enter":
      case "over": {
        if (State.fileDragOver) return;
        State.fileDragOver = true;
        this.engine.animateMorph(1);
        if (this.uploadSeqMod) {
          // enterZone must run before the island expands, so the sequence is
          // already active by the time the view becomes `upload`.
          this.uploadSeqMod.UploadSeq.enterZone(
            State.mouseInIsland.x,
            State.mouseInIsland.y,
          );
          this.alert("upload");
        } else {
          this.alert("upload");
          void this.ensureUploadCanvas()
            .then(({ seq }) => {
              if (
                State.fileDragOver &&
                State.view === "upload" &&
                !seq.UploadSeq.dropped
              ) {
                seq.UploadSeq.enterZone(
                  State.mouseInIsland.x,
                  State.mouseInIsland.y,
                );
                this.ensureRunning();
              }
            })
            .catch(() => {});
        }
        break;
      }
      case "leave": {
        State.dropSessionTarget = null;
        if (!State.fileDragOver) return;
        State.fileDragOver = false;
        this.engine.animateMorph(0);
        // The island stays open briefly for recovery, but auto-exits upload mode
        // if the drop occurred outside or the drag was aborted.
        this.uploadSeqMod?.UploadSeq.exitZone();
        State.notify();
        if (this.dragLeaveTimer != null)
          window.clearTimeout(this.dragLeaveTimer);
        this.dragLeaveTimer = window.setTimeout(() => {
          this.dragLeaveTimer = null;
          if (!State.fileDragOver && State.view === "upload") {
            this.engine.animateMorph(0);
            this.setView(State.defaultView());
            if (!this.wasInIsland) {
              this.fsm.mouseLeft();
            }
          }
        }, 800);
        break;
      }
      case "drop": {
        State.fileDragOver = false;
        // Let go over one of the sessions on the drop card: into its prompt.
        const target = State.dropSessionTarget;
        State.dropSessionTarget = null;
        if (target && e.paths?.length) {
          this.dropIntoSession(target, e.paths);
          return;
        }
        const path = e.paths?.[0];
        if (!path) {
          this.engine.animateMorph(0);
          this.setView(State.defaultView());
          return;
        }
        this.swallow(path);
        break;
      }
    }
  }

  /** The session pill under the pointer on the drop card (island points), if any. */
  private updateDropTarget(x: number, y: number) {
    const targets =
      State.view === "upload" &&
      State.fileDragOver &&
      !this.uploadSeqMod?.UploadSeq.dropped
        ? dropTargets(State.tasks)
        : [];
    const i = targets.length > 0 ? dropTargetAt(x, y, targets.length) : null;
    State.dropSessionTarget = i == null ? null : targets[i].id;
  }

  /**
   * A file let go over a session on the drop card (SessionDrop.send): the
   * island folds, Rust brings the session's window forward and pastes the
   * paths there. When it can only copy them, a note says so.
   */
  private dropIntoSession(taskId: string, paths: string[]) {
    const task = State.tasks.find((x) => x.id === taskId);
    this.uploadSeqMod?.UploadSeq.deactivate();
    this.engine.animateMorph(0);
    this.setView(State.defaultView());
    this.collapse();
    if (!task?.sessionId) return;
    void Bridge.log(`drop: ${paths.length} file(s) into ${task.name}`);
    void Bridge.dropIntoSession(
      task.sessionId,
      task.sessionCwd ?? null,
      paths,
    ).then((outcome) => {
      if (outcome === "pasted") {
        Sound.play("send");
        this.engine.triggerEmote("happy");
        return;
      }
      Sound.play("error");
      if (outcome !== "copied") return;
      this.showNote(
        t("Copied: paste it into the session's terminal."),
        4000,
        "alert",
        () => this.collapse(),
      );
    });
  }

  /**
   * Mochi eats the file. Nothing here waits on the file system: the copy into
   * the inbox runs in the background and swaps the path in when it lands, so a
   * slow disk can never stall the animation — same as FileDropHandler on macOS.
   */
  private swallow(path: string) {
    const name = path.split(/[\\/]/).pop() || "file";
    State.droppedFile = { name, path };
    State.droppedFileReady = false;
    State.promptContext = { kind: "file", name, path };
    State.setChatThread(null, []);
    void Bridge.chatThreadCreate();

    if (this.uploadSeqMod) {
      this.uploadSeqMod.UploadSeq.performDrop(State.uploadDuration);
    } else {
      void this.ensureUploadCanvas()
        .then(({ seq }) => {
          if (State.droppedFile?.path !== path || State.view !== "uploading")
            return;
          if (!seq.UploadSeq.isActive) {
            seq.UploadSeq.enterZone(
              State.mouseInIsland.x,
              State.mouseInIsland.y,
            );
          }
          seq.UploadSeq.performDrop(State.uploadDuration);
          this.ensureRunning();
        })
        .catch(() => {});
    }
    this.uploadTens = 0;
    this.uploadDone = false;

    this.engine.gulp();
    Sound.play("approve");
    this.engine.triggerEmote("happy");
    this.engine.animateMorph(0);

    State.uploadProgress = 0;
    this.setView("uploading");
    this.ensureRunning();

    void Bridge.ingestFile(path)
      .then((file) => {
        // Cancelled (or replaced by another drop) while the copy was running.
        if (State.droppedFile?.path !== path) return;
        State.droppedFile = { name: file.name, path: file.path };
        State.droppedFileReady = true;
        State.promptContext = {
          kind: "file",
          name: file.name,
          path: file.path,
        };
        State.notify();
      })
      .catch((err) => {
        if (State.droppedFile?.path !== path) return;
        State.droppedFileReady = false;
        this.uploadSeqMod?.UploadSeq.deactivate();
        this.engine.animateMorph(0);
        this.showNote(
          userErrorText(err, "Não foi possível preparar o arquivo.", {
            context: "island.drop",
          }),
          2400,
          "view",
          () => this.setView(State.defaultView()),
        );
        Sound.play("error");
      });
  }

  /** "Cancel" on the dropped file: forget it, so the chat does not pick it up. */
  private discardDrop() {
    State.droppedFile = null;
    State.droppedFileReady = false;
    State.promptContext = null;
    this.setView(State.defaultView());
  }

  private async draftDroppedFile() {
    const file = State.droppedFile;
    if (!file || !State.droppedFileReady) return;
    try {
      await Bridge.mailDraft(file.path);
      if (State.droppedFile?.path !== file.path) return;
      State.droppedFile = null;
      State.droppedFileReady = false;
      State.promptContext = null;
      State.noteMessage = t("Draft opened in Outlook.");
    } catch (err) {
      if (State.droppedFile?.path !== file.path) return;
      State.noteMessage = userErrorText(
        err,
        "Não foi possível criar o rascunho de e-mail.",
        { context: "island.mailDraft" },
      );
      Sound.play("error");
    }
    this.showNote(State.noteMessage, 2400, "view", () =>
      this.setView(State.defaultView()),
    );
  }

  /**
   * Shows a note and closes it after `ms`. The timer is remembered: a newer note
   * cancels the older one, and a note replaced by another view is left alone
   * (closing it would reopen a folded island or replace a view opened since).
   */
  private showNote(
    message: string,
    ms: number,
    how: "alert" | "view",
    close: () => void,
  ) {
    State.noteMessage = message;
    if (how === "alert") this.alert("note");
    else this.setView("note");
    window.clearTimeout(this.noteTimer);
    const seq = ++this.noteSeq;
    this.noteTimer = window.setTimeout(() => {
      if (seq !== this.noteSeq) return;
      if (State.mode === "expanded" && State.view === "note") close();
    }, ms);
  }

  /**
   * Sounds and view changes hung off the canvas timeline: a `tick` every 10 %,
   * the ✓ chime when the bar completes, then `choose` once Mochi has grown back.
   */
  private stepSequence() {
    const seqMod = this.uploadSeqMod;
    if (!seqMod) return;
    const since = seqMod.UploadSeq.sinceDrop();
    if (since == null) return;
    const preProgress = seqMod.USC.T_PROG_START - seqMod.USC.T_DROP;
    const dur = State.uploadDuration;
    const p = Math.max(0, Math.min(1, (since - preProgress) / dur));

    // The bar and the percentage follow the same eased curve as Mochi.
    State.uploadProgress = seqMod.uploadProgressCurve(p);
    if (State.view === "uploading") this.views.get("uploading")?.sync();

    const tens = Math.floor(p * 10);
    if (tens > this.uploadTens && tens < 10) {
      this.uploadTens = tens;
      Sound.play("tick");
    }

    if (!this.uploadDone && since >= preProgress + dur) {
      this.uploadDone = true;
      Sound.play("approve");
      this.engine.triggerEmote("happy");
    }
    // The extra second is the grow-back, after which the choose card is up.
    if (since >= preProgress + dur + 1 && State.view === "uploading") {
      this.setView("choose");
    }
  }

  // ── Geometry ────────────────────────────────────────────────────────────────

  /** The closed island stays on screen (anything but "hidden"). */
  private get closedShows(): boolean {
    return closedIsland(State.settings.closedIsland) !== "hidden";
  }

  private getCompactCenterItem(now = new Date()): CompactCenterItem | null {
    const track = Spotify.state.track;
    const mail =
      State.tasks.some((t) => t.id === MAIL_ID) && State.isKept(MAIL_ID)
        ? (State.integrations[MAIL_ID]?.data as
            | Partial<MailCardData>
            | undefined)
        : undefined;
    const rawMailUnread = typeof mail?.unread === "number" ? mail.unread : 0;
    const mailUnread = effectiveMailUnread(
      rawMailUnread,
      State.mailUnreadDismissedAt,
    );
    const pending = State.pendingApproval
      ? {
          pillName:
            State.pendingApproval.coucouKind === "mochi_tool" ||
            State.pendingApproval.coucouKind === "proativo_passo"
              ? "Lumen"
              : State.tasks.find((t) => t.id === State.pendingApproval?.pillId)
                  ?.name,
          questions: State.pendingApproval.questions,
        }
      : null;
    const wa =
      WhatsApp.view.on &&
      WhatsApp.view.link.state === "connected" &&
      State.settings.activeIntegrations.includes(WHATSAPP_ID) &&
      State.tasks.some((t) => t.id === WHATSAPP_ID)
        ? WhatsApp.view
        : null;
    const attention = collectAttentionFromState();
    return compactCenter({
      now,
      pendingApproval: pending,
      approvalQueueCount: State.approvalQueue.length,
      notice: this.compactNotice,
      mochiRunState: State.mochiRunState,
      whatsapp: wa,
      mailUnread,
      github: attention.github,
      workingAgents: attention.workingAgentList,
      todos: this.compactTodos,
      music:
        State.spotifyPlaying && track
          ? { title: track.title, artist: track.artist }
          : null,
      event: IlhaInfo.compactLine(now.getTime()),
      weather:
        IlhaInfo.weatherOn && IlhaInfo.weather
          ? weatherLine(IlhaInfo.weather, now.getTime())
          : null,
    });
  }

  /**
   * The big panel asks for the card a session is waiting on. It only brings the card up: the
   * permission is still given (or refused) by the click on the card itself.
   */
  showCardFor(pillId: string) {
    Sound.resume();
    State.lastActivity = performance.now();
    this.fsm.userInteracted();
    const req = State.pendingApproval;
    this.fsm.forceHome();
    if (req && req.pillId === pillId) {
      if (
        req.coucouKind !== "mochi_tool" &&
        req.coucouKind !== "proativo_passo"
      )
        State.setFocus(req.pillId);
      this.expand(req.questions ? "question" : "approval");
    } else {
      State.setFocus(pillId);
      this.expand("overview");
    }
  }

  private activateCompactCenter() {
    const action = this.compactCenterAction;
    if (!action) {
      this.fsm.click();
      return;
    }
    Sound.resume();
    State.lastActivity = performance.now();
    this.fsm.userInteracted();
    switch (action.kind) {
      case "approval": {
        const req = State.pendingApproval;
        this.fsm.forceHome();
        if (req) {
          if (
            req.coucouKind !== "mochi_tool" &&
            req.coucouKind !== "proativo_passo"
          )
            State.setFocus(req.pillId);
          this.expand(req.questions ? "question" : "approval");
        } else {
          this.expand(State.defaultView());
        }
        break;
      }
      case "focus":
        State.setFocus(action.pillId);
        this.fsm.forceHome();
        this.expand("overview");
        break;
      case "plan":
        this.openPlan(action.provider);
        break;
      case "music": {
        const musicTask = State.tasks.find((t) => MUSIC_IDS.includes(t.id));
        if (musicTask) State.setFocus(musicTask.id);
        this.fsm.forceHome();
        this.expand("overview");
        break;
      }
      case "task":
        void this.openPainelAt("dia");
        break;
      case "painel":
        void this.openPainelAt(action.area);
        break;
      case "hubPage":
        if (action.page === "vigia") {
          void Bridge.proativoRegistrar("vigia", "clicou");
        }
        void Bridge.openSettingsWindow(action.page);
        this.collapse();
        break;
      case "ofertaPauta":
        void abrirOfertaPauta(action.ofertaId, {
          revalidar: (id) => Bridge.proativoObservacaoAbrirPauta(id),
          abrirAgenda: () => {
            void Bridge.openSettingsWindow("agenda");
            this.collapse();
          },
          mostrarErro: (mensagem) => {
            this.pushCompactNotice(
              mensagem,
              "var(--hub-red)",
              null,
              8_000,
              false,
              "alert",
            );
            this.ensureRunning();
          },
        });
        break;
      case "view":
        this.fsm.forceHome();
        this.expand(action.view);
        break;
    }
  }

  // ── The big panel: the island itself grows (src-tauri/src/painel/mod.rs) ────────

  /** Without Rust (a browser on a dev server) there is no display to ask: the viewport stands in. */
  private fallbackPainelSize(): { w: number; h: number } {
    if (cachedBigShape) {
      return cachedBigShape({
        width: window.innerWidth || PANEL_W,
        height: window.innerHeight || PANEL_H,
      });
    }
    void loadPainelCore().then(() => {
      if (State.mode === "expanded" && State.view === "painel") {
        this.animateGeometry(false);
      }
    });
    return { w: PANEL_W, h: PANEL_H };
  }

  /** Click on the character of an open island: grow into the big panel, or shrink back. */
  async togglePainel() {
    if (State.mode === "expanded" && State.view === "painel")
      this.closePainel();
    else await this.openPainel();
  }

  toggleCompanionMenu(trigger: HTMLElement) {
    this.companionPopover.updateAction("desktop", {
      label: State.mochiOnDesktop
        ? tl("Return to Island")
        : tl("Send to desktop"),
      disabled: !this.canLeaveIsland(),
    });
    this.companionPopover.toggle(trigger);
  }

  /**
   * Rust first makes the window the big panel's (hung from the top of the display, centred), then
   * the island's own shape springs open inside it. Only from the open island: the greeting and the
   * drop sequence draw a Mochi of their own.
   */
  async openPainel() {
    if (
      (State.mode === "expanded" &&
        (State.view === "greeting" || State.view === "painel")) ||
      this.uploadActive
    )
      return;
    if (State.mode !== "expanded") {
      this.fsm.forceHome();
      this.expand(State.defaultView());
    }
    Sound.resume();
    // Reopening within PAINEL_SHRINK_MS of a close: the shrink timer must not fire while Rust grows the window.
    if (this.painelRestoreTimer != null) {
      window.clearTimeout(this.painelRestoreTimer);
      this.painelRestoreTimer = null;
    }
    this.painelOpening = true;
    let PainelBridge: typeof import("../core/painel").PainelBridge;
    let grown: Awaited<
      ReturnType<typeof import("../core/painel").PainelBridge.expand>
    >;
    try {
      ({ PainelBridge } = await loadPainelCore());
      grown = await PainelBridge.expand();
    } finally {
      this.painelOpening = false;
    }
    if (State.mode !== "expanded") {
      // The island folded while Rust was answering: the window goes back to its size.
      if (grown.ok) void PainelBridge.collapse();
      return;
    }
    this.windowBig = grown.ok;
    this.painelSize = grown.ok
      ? { w: grown.value.width, h: grown.value.height }
      : this.fallbackPainelSize();
    if (this.painelRestoreTimer != null) {
      window.clearTimeout(this.painelRestoreTimer);
      this.painelRestoreTimer = null;
    }
    this.setView("painel");
  }

  /** After an answered approval, the big panel comes back on the tab it was on. */
  private async voltarAoPainel() {
    const painel = await this.views.ensure("painel");
    const area = (painel as unknown as PainelHandle | undefined)?.area?.();
    await this.openPainelAt(area ?? "quadro");
  }

  /** A fala's buttons: the big panel, on the tab they name. */
  async openPainelAt(area: PainelArea) {
    await this.openPainel();
    if (State.view !== "painel") return;
    const painel = await this.views.ensure("painel");
    if (State.view !== "painel") return;
    (painel as unknown as PainelHandle | undefined)?.select(area);
  }

  /** Esc or a click on the character: back to the island it grew from, then the window follows. */
  closePainel() {
    if (State.mode !== "expanded" || State.view !== "painel") return;
    // Como na referência de movimento: o corpo encolhe direto até o notch (a janela volta ao tamanho
    // depois da animação, ver syncPainelWindow). Um cartão à espera só é dobrado, nunca descartado.
    this.painelPinned = false;
    this.recomputePinning();
    this.collapse();
    State.view = State.defaultView();
  }

  /**
   * "Pergunte ao Lumen" no painel: o painel encolhe como o Esc faz (a janela volta depois da animação,
   * ver syncPainelWindow) e a ilha abre a vista do chat pelo mesmo caminho do atalho "Abrir o chat"
   * (forceHome e expand). A vista `prompt` põe o foco no campo ao abrir.
   */
  openChatFromPainel() {
    if (State.mode !== "expanded" || State.view !== "painel") return;
    State.lastActivity = performance.now();
    this.painelPinned = false;
    this.recomputePinning();
    this.fsm.forceHome();
    this.expand("prompt");
  }

  /** The display changed under an open panel (another scale, another place): the same panel, resized. */
  async refreshPainelSize() {
    if (!this.windowBig || State.view !== "painel") return;
    const { PainelBridge } = await loadPainelCore();
    const grown = await PainelBridge.size();
    if (!grown.ok || State.view !== "painel") return;
    this.painelSize = { w: grown.value.width, h: grown.value.height };
    this.animateGeometry(false);
  }

  /**
   * Called on every change of mode or view. While the panel is open the island stays open (no
   * auto-close). Once it is left, the island shrinks first and the window goes back to its size a
   * moment after the animation: nothing is cut while it folds.
   */
  private syncPainelWindow() {
    const want = State.mode === "expanded" && State.view === "painel";
    if (want) {
      if (this.painelRestoreTimer != null) {
        window.clearTimeout(this.painelRestoreTimer);
        this.painelRestoreTimer = null;
      }
      if (!this.painelPinned) {
        this.painelPinned = true;
        this.recomputePinning();
      }
      return;
    }
    if (this.painelPinned) {
      this.painelPinned = false;
      this.recomputePinning(true);
    }
    if (
      this.windowBig &&
      this.painelRestoreTimer == null &&
      !this.painelOpening
    ) {
      this.painelRestoreTimer = window.setTimeout(() => {
        this.painelRestoreTimer = null;
        if (
          this.painelOpening ||
          (State.mode === "expanded" && State.view === "painel")
        )
          return;
        this.windowBig = false;
        void loadPainelCore().then(({ PainelBridge }) =>
          PainelBridge.collapse(),
        );
      }, PAINEL_SHRINK_MS);
    }
  }

  private targetSize(): { w: number; h: number; r: number } {
    if (State.mode === "hidden" && this.closedShows) {
      return { w: this.closedW, h: CLOSED_H, r: 10 };
    }
    if (State.mode === "compact") {
      const hasCenter =
        this.getCompactCenterItem() != null || State.settings.showClock;
      const otherCount = State.otherTasks.slice(0, 4).length;
      const hasPlanGauge = claudeCompactPillVisible();
      return {
        w: compactWidth(hasCenter, otherCount, hasPlanGauge),
        h: NOTCH_H,
        r: ROUNDED_CORNER,
      };
    }
    if (State.mode === "expanded" && State.view === "painel") {
      const big = this.painelSize ?? this.fallbackPainelSize();
      return { w: big.w, h: big.h, r: PAINEL_CORNER };
    }
    let { w, h } = islandSize(State.mode, State.view, State.chatHistory.length);
    if (
      State.mode === "expanded" &&
      State.view === "approval" &&
      State.pendingApproval?.coucouKind === "mochi_tool" &&
      isExternalDelegationTool(State.pendingApproval?.tool)
    ) {
      h = EXTERNAL_DELEGATION_APPROVAL_H;
    }
    if (
      State.mode === "expanded" &&
      State.view === "question" &&
      State.pendingApproval?.questions
    ) {
      h = QUESTION_PICKER_H;
    }
    if (
      State.mode === "expanded" &&
      State.view === "overview" &&
      State.focusTask?.id === MAIL_ID &&
      !planCardOpen()
    ) {
      h = 260;
    }
    const r = State.mode === "expanded" ? EXPANDED_CORNER : ROUNDED_CORNER;
    return { w, h, r };
  }

  private animateGeometry(shrinking: boolean) {
    this.syncPainelWindow();
    const { w, h, r } = this.targetSize();
    const inBig = State.mode === "expanded" && State.view === "painel";
    if (reducedMotion()) {
      // Preferência do sistema por menos movimento: toda transição de geometria salta direto ao destino.
      this.width.jump(w);
      this.height.jump(h);
      this.radius.jump(r);
    } else if (shrinking) {
      this.width.curveTowards(w);
      this.height.curveTowards(h);
      this.radius.curveTowards(r);
    } else if (inBig) {
      // Abertura curta e sem salto: a ilha cresce presa ao topo e o conteúdo aparece perto do fim (CSS).
      this.width.springTo(w, PAINEL_SPRING.response, PAINEL_SPRING.damping);
      this.height.springTo(h, PAINEL_SPRING.response, PAINEL_SPRING.damping);
      this.radius.springTo(r, PAINEL_SPRING.response, PAINEL_SPRING.damping);
    } else {
      this.width.springTo(w);
      this.height.springTo(h);
      this.radius.springTo(r);
    }
    this.ensureRunning();
  }

  private positionCompactCenter(hh = this.height.value) {
    const isChip =
      this.compactCenterEl.classList.contains("notice-tint") ||
      this.compactCenterEl.classList.contains("lumen-run");
    if (isChip && hh >= 28) {
      this.compactCenterEl.style.height = "24px";
      this.compactCenterEl.style.top = `${Math.round((hh - 24) / 2)}px`;
    } else {
      this.compactCenterEl.style.height = `${hh}px`;
      this.compactCenterEl.style.top = "0px";
    }
  }

  private applyGeometry() {
    const w = this.width.value;
    const hh = this.height.value;
    const r = this.radius.value;
    this.islandEl.style.width = `${w}px`;
    this.islandEl.style.height = `${hh}px`;
    this.islandEl.style.borderRadius = dockRadius(this.dock, r);
    this.islandEl.classList.toggle("is-visible", hh > 1);
    this.islandEl.classList.toggle("is-expanded", State.mode === "expanded");
    // These follow the island as it resizes, so they belong here rather than in
    // the state-driven DOM sync.
    this.miniGrid.style.left = `${w - 40 - 14.5}px`;
    this.miniGrid.style.top = `${hh / 2 - 14.5}px`;
    this.clockEl.style.height = `${hh}px`;
    this.positionCompactCenter(hh);
    this.greetingCanvas.style.left = `${(w - EXPANDED_W) / 2}px`;
    if (this.uploadCanvas) {
      this.uploadCanvas.el.style.left = `${(w - EXPANDED_W) / 2}px`;
    }

    const zoom = clampIslandZoom(State.settings.islandZoom);
    const at = this.islandRect();
    const box = this.clickBox(at, w, hh);
    const rect = {
      x: box.x * zoom,
      y: box.y * zoom,
      w: box.w * zoom,
      h: box.h * zoom,
    };
    const p = this.pushedRect;
    const changed =
      Math.abs(p.x - rect.x) > 0.5 ||
      Math.abs(p.y - rect.y) > 0.5 ||
      Math.abs(p.w - rect.w) > 0.5 ||
      Math.abs(p.h - rect.h) > 0.5;
    if (changed) {
      const animating =
        this.width.animating || this.height.animating || this.radius.animating;
      const now = performance.now();
      // Throttle Win32 IPC rect updates to ~30 Hz while animating, flush immediately when settled.
      if (!animating || now - this.lastRectPushMs >= 32) {
        this.lastRectPushMs = now;
        this.pushedRect = rect;
        void Bridge.setIslandRect(rect.x, rect.y, rect.w, rect.h);
      }
    }
  }

  /** Reconciles every source that pins the island open into a single `fsm.pinned` flag. */
  private recomputePinning(triggerMouseLeave = false) {
    const pinned = shouldPinIsland({
      holdingOpen: this.holdingOpen,
      painelPinned: this.painelPinned,
      companionPopoverOpen: Boolean(this.companionPopover?.open),
      userPinned: State.isPinned,
      hasPendingApproval: State.pendingApproval != null,
    });
    this.fsm.pinned = pinned;
    if (pinned) {
      this.fsm.cancelTimers();
    } else if (
      triggerMouseLeave &&
      !this.wasInIsland &&
      this.fsm.state === "home"
    ) {
      this.fsm.mouseLeft();
    }
  }

  /** Shared cleanup when either the header menu or companion popover closes. */
  private onOverlayClosed() {
    this.recomputePinning(true);
    const hasOpenOverlay =
      this.menuOpen || Boolean(this.companionPopover?.open);
    if (
      shouldReleaseOverlayFocus(
        State.mode,
        TYPING_VIEWS.has(State.view),
        hasOpenOverlay,
      )
    ) {
      void Bridge.focusWindow(false);
    }
    this.applyGeometry();
  }

  /** Resolves focus recovery when a visible status pill hides while focused. */
  private resolveStatusPillFallbackTarget(
    excluding: HTMLElement,
  ): HTMLElement | null {
    return resolveStatusPillFallback({
      pills: this.statusPills,
      excluding,
      expanded: State.mode === "expanded",
      headerEl: this.header?.el ?? null,
      botButton: this.botButton ?? null,
    });
  }

  /** Resolves the single active island overlay (header menu or companion popover). */
  private activeOverlayEl(): HTMLElement | null {
    if (this.collapsed) return null;
    if (State.mode === "expanded" && this.menuOpen) return this.header.menuEl;
    if (this.companionPopover?.open) return this.companionPopover.el;
    return null;
  }

  /** Clears inline fit styles previously applied to an overlay element. */
  private clearOverlayStyle(el: HTMLElement) {
    el.style.top = "";
    el.style.maxHeight = "";
    el.style.overflowY = "";
  }

  /** The "⋯" menu opened or closed (views.ts). Open: mutual exclusion + room; closed: cleanup. */
  private setMenuOpen(open: boolean) {
    this.menuOpen = open;
    if (open) {
      if (this.companionPopover?.open) this.companionPopover.close(false);
      this.applyGeometry();
    } else {
      this.onOverlayClosed();
    }
  }

  /** Base rect unioned with every visible status pill in window px. */
  private withStatusPills(base: Rect, at: { x: number; y: number }): Rect {
    if (this.collapsed || base.h <= 1 || this.statusPills.length === 0) {
      return base;
    }
    const islandBounds = this.islandEl.getBoundingClientRect?.();
    const hasIslandBounds =
      !!islandBounds && islandBounds.width > 0 && islandBounds.height > 0;
    const pillRects: Rect[] = [];
    for (const pill of this.statusPills) {
      if (pill.hasAttribute("hidden")) continue;
      const r = pill.getBoundingClientRect?.();
      if (!r || r.width <= 0 || r.height <= 0) continue;
      pillRects.push({
        x: hasIslandBounds ? at.x + (r.left - islandBounds.left) : r.left,
        y: hasIslandBounds ? at.y + (r.top - islandBounds.top) : r.top,
        w: r.width,
        h: r.height,
      });
    }
    return unionClickBoxes(base, pillRects);
  }

  /**
   * The area that takes clicks, in window px: the island, the active overlay
   * ("⋯" menu or companion popover) while open, and any visible status pills.
   * Outside Big Panel mode the window makes room for the overlay (Rust, set_island_menu_room)
   * and menuFit places it.
   */
  private clickBox(at: { x: number; y: number }, w: number, hh: number): Rect {
    const island: Rect = { x: at.x, y: at.y, w, h: hh };
    let box: Rect = island;
    const overlayEl = this.activeOverlayEl();
    if (this.styledOverlay && this.styledOverlay !== overlayEl) {
      this.clearOverlayStyle(this.styledOverlay);
      this.styledOverlay = null;
    }
    if (!overlayEl) {
      this.setMenuRoom(0);
    } else {
      // Its natural height, measured with no cap from an earlier fit.
      overlayEl.style.maxHeight = "";
      const naturalW = overlayEl.offsetWidth;
      const naturalH = overlayEl.offsetHeight;
      const result = fitOverlay({
        dock: this.dock,
        island,
        baseH: PANEL_H,
        windowBig: this.windowBig,
        viewportH: window.innerHeight,
        overlay: {
          offsetLeft: overlayEl.offsetLeft,
          w: naturalW,
          h: naturalH,
        },
      });
      overlayEl.style.top = `${result.fit.top}px`;
      overlayEl.style.maxHeight = `${result.fit.maxHeight}px`;
      overlayEl.style.overflowY = "auto";
      this.styledOverlay = overlayEl;
      this.setMenuRoom(result.room);
      box = result.box;
    }
    return this.withStatusPills(box, at);
  }

  /** Asks Rust for `room` px more window (only when it changes). */
  private setMenuRoom(room: number) {
    if (room === this.menuRoom) return;
    this.menuRoom = room;
    void Bridge.setIslandMenuRoom(room);
  }

  /** Re-syncs hit-testing bounds and canvas sharpness after a WebView2 zoom change. */
  syncZoom() {
    this.applyGeometry();
    if (this.collapsed) this.sendCollapsedSize(true);
    this.ensureRunning();
  }

  /** Island rect in window coordinates (origin top-left of the 720×320 window). */
  private islandRect(): { x: number; y: number; w: number; h: number } {
    const w = this.width.value;
    const hh = this.height.value;
    const viewportW = window.innerWidth > 0 ? window.innerWidth : PANEL_W;
    const viewportH = window.innerHeight > 0 ? window.innerHeight : PANEL_H;
    const { x, y } = dockOffset(this.dock, viewportW, viewportH, w, hh);
    return { x, y, w, h: hh };
  }

  /**
   * Rust placed the window against another edge: the island is drawn as a tab
   * coming out of it (flat against the screen, rounded inside, growing inwards).
   */
  setDock(raw: unknown) {
    const dock = readDock(raw);
    if (dock.edge === this.dock.edge && dock.along === this.dock.along) return;
    this.dock = dock;
    this.islandEl.dataset.edge = dock.edge;
    this.islandEl.dataset.along = dock.along;
    const sides = touchedSides(dock);
    for (const side of ["top", "bottom", "left", "right"] as const) {
      this.islandEl.classList.toggle(`touch-${side}`, sides.has(side));
    }
    this.applyGeometry();
  }

  // ── Window collapse (hidden → tiny wake strip, zero polling) ────────────────

  private updateWindowCollapsed() {
    if (this.collapseTimer != null) {
      window.clearTimeout(this.collapseTimer);
      this.collapseTimer = null;
    }
    if (State.mode === "hidden") {
      // Let the island finish folding, then shrink the window to it — to the
      // closed island, or to the wake strip when that shows nothing: from
      // there nothing polls the cursor at all.
      this.collapseTimer = window.setTimeout(() => {
        this.collapseTimer = null;
        if (State.mode !== "hidden") return;
        this.collapsed = true;
        // Rust takes the big window back when the island folds.
        this.windowBig = false;
        this.sendCollapsedSize(true);
      }, 420);
    } else if (this.collapsed) {
      // Grow the window back before the island animates open.
      this.collapsed = false;
      this.collapsedTo = { w: 0, h: 0 };
      void Bridge.setCollapsed(false);
    }
  }

  /**
   * Mochi in the closed island now and then blinks or glances around, as he
   * does on a Mac without a notch: a few frames every few seconds, the loop
   * asleep in between. Nothing runs for the other closed islands.
   */
  private scheduleClosedLife() {
    if (this.closedLife != null) window.clearTimeout(this.closedLife);
    this.closedLife = null;
    if (
      State.mode !== "hidden" ||
      closedIsland(State.settings.closedIsland) !== "mochi"
    ) {
      this.closedLook = { x: 0, y: 0 };
      return;
    }
    this.closedLife = window.setTimeout(
      () => {
        this.closedLife = null;
        if (State.mode !== "hidden" || State.paused)
          return this.scheduleClosedLife();
        if (Math.random() < 0.55) {
          this.engine.blink();
        } else {
          this.closedLook = {
            x: (Math.random() * 2 - 1) * 0.8,
            y: (Math.random() * 2 - 1) * 0.3,
          };
        }
        this.closedAwakeUntil = performance.now() + 700;
        this.ensureRunning();
        this.scheduleClosedLife();
      },
      2500 + Math.random() * 3500,
    );
  }

  /** The pointer is on the folded window (Rust's `closed-hover`): the island wakes. */
  wakeFromClosed() {
    if (State.mode !== "hidden") return;
    Sound.resume();
    this.fsm.mouseEntered();
  }

  /** Tells Rust the folded window's size: the closed island's, or none (the strip). */
  private sendCollapsedSize(force = false) {
    const size = this.closedShows
      ? { w: this.closedW, h: CLOSED_H }
      : { w: 0, h: 0 };
    if (
      !force &&
      size.w === this.collapsedTo.w &&
      size.h === this.collapsedTo.h
    )
      return;
    this.collapsedTo = size;
    if (size.w > 0) void Bridge.setCollapsed(true, size.w, size.h);
    else void Bridge.setCollapsed(true);
  }

  /**
   * What the closed island shows, redrawn when it changes (the minute, the
   * song, the plan): a new width animates the island and, once folded,
   * resizes the window to it.
   */
  private updateClosed() {
    const style = closedIsland(State.settings.closedIsland);
    const track = Spotify.state.track;
    const content: ClosedContent | null =
      State.mode === "hidden" || this.collapsed
        ? closedContent(style, {
            now: new Date(),
            locale: language(),
            planUsage: State.planUsage,
            music:
              State.spotifyPlaying && track
                ? { title: track.title, artist: track.artist }
                : null,
          })
        : null;
    const key = content
      ? `${style}|${content.text}|${content.dot ?? ""}|${content.note}`
      : style;
    const shown = State.mode === "hidden" && this.closedShows;
    this.closedEl.classList.toggle("on", shown && content != null);
    if (key === this.closedKey) return;
    this.closedKey = key;
    this.closedText.textContent = content?.text ?? "";
    this.closedEl.classList.toggle("note", content?.note === true);
    this.closedDot.style.display = content?.dot ? "" : "none";
    if (content?.dot) this.closedDot.style.background = content.dot;
    // Measured as drawn: the font and the language decide the width.
    const extras = (content?.dot ? 12 : 0) + (content?.note ? 16 : 0);
    const w = closedWidth(content ? this.closedText.scrollWidth : 0, extras);
    if (w !== this.closedW) {
      this.closedW = w;
      if (State.mode === "hidden") {
        this.animateGeometry(w < this.width.value);
        if (this.collapsed) this.sendCollapsedSize();
      }
    }
  }

  // ── Input ───────────────────────────────────────────────────────────────────

  private wireInput() {
    this.wireMouse();
    this.wireKeyboard();
    this.wireCursor();
  }

  /** O ponteiro sobre a ilha: acordar, clicar, arrastar a ilha e o Mochi. */
  private wireMouse() {
    // Folded, the window is only the closed island (or the wake strip): the
    // pointer coming onto it is all there is to hear, and it wakes the island.
    const wake = () => {
      Sound.resume();
      if (State.mode === "hidden") this.fsm.mouseEntered();
    };
    this.wakeStrip.addEventListener("mouseenter", wake);
    this.root.addEventListener("mouseover", () => {
      if (this.collapsed) wake();
    });

    this.islandEl.addEventListener("mousedown", (e) => {
      Sound.resume();
      State.lastActivity = performance.now();
      // A click makes a hover-opened island an ordinary open one.
      this.fsm.userInteracted();
      // A press on Mochi may become a drag out to the desktop.
      if (e.button === 0 && this.isBotHit(e.clientX, e.clientY)) {
        this.botPress = { x: e.clientX, y: e.clientY };
        // Only on the island that was already open: a click that opens it is just that.
        this.botPressOnOpenIsland =
          State.mode === "expanded" &&
          State.view !== "greeting" &&
          !this.uploadActive;
      } else if (
        e.button === 0 &&
        State.view !== "painel" &&
        !(e.target as HTMLElement).closest?.(
          "button, input, textarea, select, a, [contenteditable]",
        )
      ) {
        // Anywhere else on the island may become a drag of the island itself.
        this.islandPress = { x: e.clientX, y: e.clientY };
      }
      // Right-click on Mochi opens the wardrobe, and closes it again.
      if (e.button === 2 && this.isBotHit(e.clientX, e.clientY)) {
        this.cancelBotHover();
        this.toggleWardrobe();
        return;
      }
      if (State.mode !== "expanded") {
        this.fsm.click();
        return;
      }
      if (this.isBotHit(e.clientX, e.clientY)) {
        this.cancelBotHover();
        if (getMascotPreferences().mouseReactions) {
          this.engine.slap();
        }
      }
    });

    // No browser menu over Mochi: his right-click is the wardrobe. Everywhere
    // else (the chat field) the webview keeps its own menu.
    this.islandEl.addEventListener("contextmenu", (e) => {
      if (this.isBotHit(e.clientX, e.clientY)) e.preventDefault();
    });

    // Dragging Mochi out of the island puts him on the desktop.
    window.addEventListener("mousemove", (e) => {
      if (this.desktop.carrying) {
        this.desktop.carry(e.clientX, e.clientY);
        return;
      }
      const grab = this.islandPress;
      if (grab && !this.islandDragging) {
        if (!(e.buttons & 1)) {
          this.islandPress = null;
        } else if (
          Math.hypot(e.clientX - grab.x, e.clientY - grab.y) >
          ISLAND_DRAG_THRESHOLD
        ) {
          this.islandDragging = true;
          // Where the pointer is now: a press on the compact island opened it, so the window moved.
          void Bridge.islandDragStart(e.clientX, e.clientY);
        }
        return;
      }
      const press = this.botPress;
      if (!press) return;
      if (!(e.buttons & 1)) {
        this.botPress = null;
        return;
      }
      if (
        Math.hypot(e.clientX - press.x, e.clientY - press.y) <= DRAG_THRESHOLD
      )
        return;
      this.botPress = null;
      if (!this.canDragOut()) return;
      this.cancelBotHover();
      this.desktop.pickUp(e.clientX, e.clientY);
    });
    window.addEventListener("mouseup", (e) => {
      // A click on Mochi that never became a drag: the big panel (src-tauri/src/painel/mod.rs).
      const clickedBot =
        this.botPress !== null &&
        this.botPressOnOpenIsland &&
        e.button === 0 &&
        !this.desktop.carrying;
      this.botPressOnOpenIsland = false;
      this.botPress = null;
      if (clickedBot) {
        this.botMouseClickHandled = true;
        setTimeout(() => {
          this.botMouseClickHandled = false;
        }, 0);
        void this.togglePainel();
      }
      this.islandPress = null;
      if (this.islandDragging) {
        this.islandDragging = false;
        // The click that follows this release must not press anything on the island.
        const swallow = (c: MouseEvent) => {
          c.stopPropagation();
          c.preventDefault();
        };
        window.addEventListener("click", swallow, {
          capture: true,
          once: true,
        });
        setTimeout(
          () => window.removeEventListener("click", swallow, { capture: true }),
          0,
        );
        void Bridge.islandDragEnd();
      }
      if (this.desktop.carrying) this.desktop.carryEnd(e.clientX, e.clientY);
    });
  }

  private wireKeyboard() {
    // Only keys typed into the island itself land here, never Escape typed in
    // a terminal — so it may fold a waiting card away, as Escape in the notch
    // does on macOS.
    window.addEventListener("keydown", (e) => {
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        State.mode === "expanded"
      ) {
        if (State.view === "painel") {
          // O painel grande trata Esc na própria fase de bolha: um Esc, uma ação só.
        } else if (this.companionPopover.open) {
          this.companionPopover.close(true);
        } else if (State.pendingApproval) this.foldApproval();
        else if (
          State.view === "prompt" &&
          this.viewCommand("dismissOverlay")
        ) {
          e.preventDefault();
        } else if (!State.isPinned) this.collapse();
      }
      State.lastActivity = performance.now();
    });
  }

  /** Arquivos soltos e, fora do Tauri, o cursor vindo dos eventos da página. */
  private wireCursor() {
    void onDragDrop((e) => this.onDragDrop(e));

    // Outside Tauri (plain browser) drive the cursor from DOM events so the
    // island can be inspected with `npm run dev`.
    if (!IS_TAURI) this.followPageCursor();
  }

  /**
   * Takes the cursor from the page's own mouse events instead of Rust's poll.
   * Used where the OS has no global cursor position (Wayland): the events only
   * fire while the pointer is over the island, so leaving the window is
   * reported as a cursor far away, which is what the poll would have said.
   */
  followPageCursor() {
    window.addEventListener("mousemove", (e) =>
      this.onCursor(e.clientX, e.clientY),
    );
    window.addEventListener("mouseout", (e) => {
      if (e.relatedTarget == null) this.onCursor(-10_000, -10_000);
    });
  }

  /** Cursor in window-logical coordinates. */
  onCursor(x: number, y: number) {
    State.mouse = { x, y };
    const rect = this.islandRect();
    State.mouseInIsland = { x: x - rect.x, y: y - rect.y };
    this.islandEl.classList.toggle(
      "bot-hover",
      State.mode === "expanded" &&
        State.view !== "greeting" &&
        !this.uploadActive &&
        this.isBotHit(x, y),
    );

    // Windows sends no cursor position with an OLE drag, so the drop sequence is
    // fed from the Win32 cursor poll instead — it runs throughout the drag.
    if (
      this.uploadSeqMod?.UploadSeq.isActive &&
      !this.uploadSeqMod.UploadSeq.dropped
    ) {
      this.uploadSeqMod.UploadSeq.updateCursor(
        State.mouseInIsland.x,
        State.mouseInIsland.y,
      );
      this.updateDropTarget(State.mouseInIsland.x, State.mouseInIsland.y);
    }

    const hit = this.withStatusPills(rect, rect);
    const inIsland =
      x >= hit.x - HIT_MARGIN &&
      x <= hit.x + hit.w + HIT_MARGIN &&
      y >= hit.y - HIT_MARGIN &&
      y <= hit.y + hit.h + HIT_MARGIN;

    // Recorded before the state machine hears of it: a transition it makes
    // right away (open on hover) reads where the pointer is, and must not see
    // the pointer as still outside.
    const wasIn = this.wasInIsland;
    this.wasInIsland = inIsland;
    if (inIsland && !wasIn) {
      this.revealedForCompactNotice = false;
      if (this.fsm.state === "coucou") this.greeting.hover();
      this.fsm.mouseEntered();
    }
    if (!inIsland && wasIn) {
      this.fsm.mouseLeft();
    }

    // Bot hover → love
    const overBot =
      State.mode === "expanded" &&
      State.stateOverride == null &&
      this.isBotHit(x, y);
    if (overBot && !this.botHovering) this.botHoverIn(x, y);
    if (!overBot && this.botHovering) this.cancelBotHover();
    this.botHovering = overBot;
    this.vitalsHovering = isVitalsHover(State.mode, inIsland, overBot);
    this.syncVitalsLine();
    if (this.botHovering) {
      const d = Math.hypot(x - this.botHoverStart.x, y - this.botHoverStart.y);
      if (d > 40) {
        this.botHoverStart = { x, y };
        this.scheduleLove();
      }
    }

    // Away from the island, the pointer is only something to look at: the
    // paced loop reads it at its next frame.
    if (inIsland || wasIn || !this.running) this.ensureRunning();
  }

  /** The greeting and the drop sequence draw a Mochi of their own: not that one. */
  private canDragOut(): boolean {
    if (State.mode === "hidden" || !this.desktop.canPickUp()) return false;
    // In the big panel the character is the way back: a click closes it, he is not picked up.
    if (State.mode === "expanded" && State.view === "painel") return false;
    return !(
      State.mode === "expanded" &&
      (State.view === "greeting" || this.uploadActive)
    );
  }

  private isBotHit(x: number, y: number): boolean {
    // Out on the desktop, the island's Mochi is invisible: nothing to hit.
    if (State.mochiOnDesktop) return false;
    const rect = this.islandRect();
    const cx = rect.x + this.botCx.value;
    const cy = rect.y + this.botCy.value;
    const radius = this.botSize.value / 2;
    return (x - cx) ** 2 + (y - cy) ** 2 <= radius * radius;
  }

  private botHoverIn(x: number, y: number) {
    if (performance.now() / 1000 - this.lastLoveTime < 6) return;
    this.botHoverStart = { x, y };
    this.engine.blink();
    this.engine.tgEs = 1.08;
    Sound.play("hover");
    this.scheduleLove();
  }

  private scheduleLove() {
    if (this.botHoverTimer != null) window.clearTimeout(this.botHoverTimer);
    this.botHoverTimer = window.setTimeout(() => {
      this.botHoverTimer = null;
      if (!this.botHovering || State.stateOverride != null) return;
      if (performance.now() / 1000 - this.lastLoveTime < 6) return;
      this.lastLoveTime = performance.now() / 1000;
      this.engine.triggerEmote("love");
      Sound.play("love");
    }, 1900);
  }

  private cancelBotHover() {
    if (this.botHoverTimer != null) window.clearTimeout(this.botHoverTimer);
    this.botHoverTimer = null;
    this.engine.tgEs = 1;
  }

  private shouldSampleVitals() {
    return (
      State.os === "windows" &&
      shouldReadVitals(
        State.settings.mochiReactsToPc,
        State.mode,
        State.mochiOnDesktop,
      )
    );
  }

  private refreshVitalsSampling() {
    if (!this.shouldSampleVitals()) {
      if (this.vitalsTimer != null) window.clearTimeout(this.vitalsTimer);
      this.vitalsTimer = null;
      this.busySamples = 0;
      this.previousBattery = null;
      this.vitalsSummary = null;
      this.setVitalsMood(CALM);
      this.syncVitalsLine();
      return;
    }
    if (this.vitalsTimer == null) {
      this.vitalsTimer = window.setTimeout(
        () => void this.sampleVitals(),
        3000,
      );
    }
  }

  private async sampleVitals() {
    this.vitalsTimer = null;
    if (!this.shouldSampleVitals()) return;
    const reading = await Bridge.vitalsRead(this.busySamples > 0);
    if (!this.shouldSampleVitals()) return;
    if (!reading) {
      this.busySamples = 0;
      this.previousBattery = null;
      this.vitalsSummary = null;
      this.setVitalsMood(CALM);
    } else {
      if (pluggedInWhileLow(this.previousBattery, reading.battery)) {
        if (State.mochiOnDesktop) this.desktop.emote("happy");
        else this.engine.triggerEmote("happy", 0.6);
        Sound.play("pop");
      }
      this.previousBattery = reading.battery;
      rememberIdle(reading.idleSeconds);
      const result = moodFromVitals(
        reading,
        this.busySamples,
        this.heatBaseline,
        currentWorkTired(Date.now(), reading.idleSeconds),
      );
      this.busySamples = result.busySamples;
      this.heatBaseline = result.baseline;
      this.setVitalsMood(result.mood);
      this.vitalsSummary = describeVitals(reading, result.mood);
    }
    this.syncVitalsLine();
    if (this.shouldSampleVitals()) {
      this.vitalsTimer = window.setTimeout(
        () => void this.sampleVitals(),
        3000,
      );
    }
  }

  private setVitalsMood(mood: MochiMood) {
    const old = this.vitalsMood;
    if (
      old.busy === mood.busy &&
      old.hot === mood.hot &&
      old.full === mood.full &&
      (old.disk ?? 0) === (mood.disk ?? 0) &&
      old.tired === mood.tired &&
      old.asleep === mood.asleep
    )
      return;
    this.vitalsMood = mood;
    this.engine.moodTarget = mood;
    this.desktop.setMoodTarget(mood);
    this.ensureRunning();
  }

  private syncVitalsLine() {
    const show =
      this.vitalsHovering &&
      State.mode !== "hidden" &&
      this.vitalsSummary != null;
    const text = show ? (this.vitalsSummary ?? "") : "";
    if (this.vitalsText.textContent !== text)
      this.vitalsText.textContent = text;
    const changed = this.vitalsLine.classList.contains("on") !== show;
    this.vitalsLine.classList.toggle("on", show);
    this.vitalsDot.style.backgroundColor =
      this.vitalsMood.hot > 0
        ? "var(--hub-red)"
        : this.vitalsMood.busy > 0
          ? "var(--hub-accent)"
          : this.vitalsMood.full > 0 || (this.vitalsMood.disk ?? 0) > 0
            ? "var(--amber)"
            : "var(--hub-green)";
    if (changed && !this.observacao.el.hasAttribute("hidden")) {
      this.applyGeometry();
    }
  }

  /** Three slaps → dizzy + confused view for 3.3 s, then back. */
  handleDizzy() {
    this.prevViewBeforeConfused = State.view;
    State.stateOverride = "dizzy";
    this.engine.setState("dizzy");
    Sound.play("dizzy");
    this.alert("confused");
    if (this.confusedRecovery != null)
      window.clearTimeout(this.confusedRecovery);
    this.confusedRecovery = window.setTimeout(() => {
      this.confusedRecovery = null;
      State.stateOverride = null;
      this.engine.setState(State.effectiveState);
      if (State.view === "confused") {
        const fallback = State.defaultView();
        this.setView(
          this.prevViewBeforeConfused === "confused"
            ? fallback
            : this.prevViewBeforeConfused,
        );
      }
      this.engine.triggerEmote("happy");
    }, 3300);
  }

  // ── Frame loop ──────────────────────────────────────────────────────────────

  ensureRunning() {
    if (this.running) {
      // Between two paced frames: something changed, so the next comes now.
      if (this.paceWake !== null) {
        clearTimeout(this.paceWake);
        this.paceWake = null;
        requestAnimationFrame(this.frame);
      }
      return;
    }
    this.running = true;
    this.clearIdleWake();
    this.lastFrame = performance.now();
    requestAnimationFrame(this.frame);
  }

  private paceWake: ReturnType<typeof setTimeout> | null = null;
  private idleWake: ReturnType<typeof setTimeout> | null = null;
  private clearIdleWake() {
    if (this.idleWake !== null) {
      clearTimeout(this.idleWake);
      this.idleWake = null;
    }
  }

  private frame = (nowMs: number) => {
    this.clearIdleWake();
    const dt = Math.min(0.05, (nowMs - this.lastFrame) / 1000);
    this.lastFrame = nowMs;

    this.width.step(dt, nowMs);
    this.height.step(dt, nowMs);
    this.radius.step(dt, nowMs);
    this.applyGeometry();

    if (this.dirty) {
      this.dirty = false;
      this.syncDom();
    }

    this.updateBotTargets();
    this.botCx.step(dt);
    this.botCy.step(dt);
    this.botSize.step(dt);

    const greetingActive =
      State.mode === "expanded" && State.view === "greeting";
    if (greetingActive) {
      const gctx = this.greetingCanvas.getContext("2d");
      if (gctx) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        if (this.greetingCanvas.width !== Math.round(EXPANDED_W * dpr)) {
          this.greetingCanvas.width = Math.round(EXPANDED_W * dpr);
          this.greetingCanvas.height = Math.round(150 * dpr);
        }
        gctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.greeting.draw(gctx);
      }
    } else {
      // Kept running even while the drop canvas is up, so the island's own Mochi
      // is already in the right place the moment the canvas fades out.
      this.drawBot(dt);
    }

    const uploadSeq = this.uploadSeqMod?.UploadSeq ?? null;
    const uploadActive = this.uploadActive;
    // A file over the drop card: the sessions it could go to, on the right.
    const listing =
      uploadActive &&
      State.view === "upload" &&
      State.fileDragOver &&
      !uploadSeq?.dropped;
    if (this.uploadCanvas) {
      this.sessionDrop.sync(listing);
      this.uploadCanvas.textRight =
        listing && dropTargets(State.tasks).length > 0
          ? DROP_TEXT_RIGHT_WITH_LIST
          : this.uploadCanvas.defaultTextRight;
      if (uploadActive && uploadSeq)
        this.uploadCanvas.draw(uploadSeq.frame(), nowMs / 1000);
      this.uploadCanvas.el.classList.toggle("on", uploadActive);
    }
    this.viewsEl.classList.toggle("hidden-by-upload", uploadActive);

    tickMiniBots(dt);
    // A ticker scroll that loses its frames freezes mid-way, rows overlapping.
    const viewAnimating = this.views.get(State.view)?.tick?.(nowMs) === true;
    if (uploadSeq?.isActive) this.stepSequence();
    this.updateCountdown(nowMs);

    // Nothing is drawn while the island is hidden, so nothing may keep the loop
    // alive either. This used to read `... || this.engine.busy || State.mode !==
    // "hidden"`, and engine.busy is permanently true for any state with a
    // looping animation — breathing, ratelimit sweat, sleeping z's, the search
    // sweep — so a hidden island went on burning frames in exactly the states it
    // spends most of its life in. Geometry still has to finish retracting.
    const settling =
      this.width.animating || this.height.animating || this.radius.animating;
    const botMoving =
      !this.botCx.settled || !this.botCy.settled || !this.botSize.settled;
    // Closed, only the folding — and Mochi reaching his place in the closed island.
    const moving =
      settling ||
      botMoving ||
      greetingActive ||
      uploadSeq?.isActive === true ||
      viewAnimating;
    const awake = State.mode !== "hidden" && (moving || this.engine.busy);
    const idlePending =
      State.mode !== "hidden" &&
      this.engine.idleAnimationPending &&
      this.botCanvas.style.opacity === "1";
    const plan = framePlan({
      hidden: State.mode === "hidden",
      hiddenBusy:
        settling ||
        (closedIsland(State.settings.closedIsland) === "mochi" &&
          (botMoving || nowMs < this.closedAwakeUntil)),
      awake,
      loopOnly: !moving && !this.wasInIsland,
      locked: estaBloqueada(),
      idlePending,
      nextIdleIn: this.engine.nextIdleActionIn(),
    });

    if (plan.kind === "frame") {
      requestAnimationFrame(this.frame);
    } else if (plan.kind === "pace") {
      this.paceWake = setTimeout(() => {
        this.paceWake = null;
        requestAnimationFrame(this.frame);
      }, plan.ms);
    } else {
      this.running = false;
      if (plan.kind === "wait") {
        // Resting between idle actions: no frames, one timer for the next action.
        this.idleWake = setTimeout(() => {
          this.idleWake = null;
          this.engine.wakeIdleAction();
          this.ensureRunning();
        }, plan.ms);
      }
      Sound.idle();
    }
  };

  private updateBotTargets() {
    let p = botPosition(
      State.mode,
      State.view,
      this.height.value,
      State.uploadProgress,
    );
    // The closed island with Mochi in it, as on a Mac without a notch.
    if (
      State.mode === "hidden" &&
      closedIsland(State.settings.closedIsland) === "mochi"
    ) {
      p = {
        cx: this.width.value / 2,
        cy: this.height.value / 2,
        diameter: CLOSED_BOT_D,
        opacity: 1,
      };
    }
    if (isMascotStaticMotion()) {
      this.botCx.set(p.cx);
      this.botCy.set(p.cy);
      this.botSize.set(p.diameter / 0.6);
    } else {
      this.botCx.target = p.cx;
      this.botCy.target = p.cy;
      this.botSize.target = p.diameter / 0.6;
    }

    const greetingActive =
      State.mode === "expanded" && State.view === "greeting";
    // The drop canvas draws its own Mochi; two of them would overlap. Out on the
    // desktop, he isn't here at all.
    const away = State.mochiOnDesktop;
    const visible =
      p.opacity > 0 && !greetingActive && !this.uploadActive && !away;
    this.botCanvas.style.opacity = visible ? "1" : "0";
    this.botButton.style.opacity = visible ? "1" : "0";
    const interactive = visible && State.mode !== "hidden";
    this.botButton.tabIndex = interactive ? 0 : -1;
    this.botButton.setAttribute("aria-hidden", interactive ? "false" : "true");

    if (
      State.mode === "expanded" &&
      State.view !== "uploading" &&
      !greetingActive &&
      !this.uploadActive &&
      !away
    ) {
      const d = p.diameter;
      const color = botGlowColor(State.effectiveState);
      this.botGlow.style.display = "block";
      this.botGlow.style.width = `${d * 2.2}px`;
      this.botGlow.style.height = `${d * 2.2}px`;
      this.botGlow.style.left = `${this.botCx.value - d * 1.1}px`;
      this.botGlow.style.top = `${this.botCy.value - d * 1.1}px`;
      this.botGlow.style.background = `radial-gradient(circle, ${color} 0%, transparent 62%)`;
      this.botGlow.style.opacity = String(botGlowOpacity(State.effectiveState));
    } else {
      this.botGlow.style.display = "none";
    }
  }

  private drawBot(dt: number) {
    const size = this.botSize.value;
    const w = Math.max(1, Math.round(size));
    const hCss = w + BOT_OVERHANG;
    const wCss = w + BOT_SIDE * 2;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    // Drawn at the current ratio, so a bitmap sized for another monitor's
    // would show Mochi too big and cut, or too small.
    if (this.canvasPx !== w || this.canvasDpr !== dpr) {
      this.canvasPx = w;
      this.canvasDpr = dpr;
      this.botCanvas.width = Math.round(wCss * dpr);
      this.botCanvas.height = Math.round(hCss * dpr);
      this.botCanvas.style.width = `${wCss}px`;
      this.botCanvas.style.height = `${hCss}px`;
    }
    const btnSize = Math.max(24, Math.round(size * 0.68));
    if (this.botBtnSize !== btnSize) {
      this.botBtnSize = btnSize;
      this.botButton.style.width = `${btnSize}px`;
      this.botButton.style.height = `${btnSize}px`;
    }
    this.botButton.style.left = `${this.botCx.value - btnSize / 2}px`;
    this.botButton.style.top = `${this.botCy.value - btnSize / 2}px`;
    this.botCanvas.style.left = `${(btnSize - wCss) / 2}px`;
    this.botCanvas.style.top = `${(btnSize - BOT_OVERHANG - hCss) / 2}px`;

    const ctx = this.botCanvas.getContext("2d");
    if (!ctx) return;

    const focus = State.focusTask;
    const character = this.engine.setAgent(focus?.id ?? State.mainPillId);
    // A new Lumen version waits; only the still-used Mochi fallback needs its old colour override.
    this.engine.setUpdateHint(this.updateHintOn() ? UPDATE_BLUE_RGB : null);
    this.engine.bodyColor = planCardOpen()
      ? hexToRGB(openPlanColor())
      : this.engine.showsUpdateHint
        ? UPDATE_BLUE_RGB
        : character === "generic" || keepsCharacterPalette(character)
          ? null
          : focus?.isIntegration
            ? hexToRGB(focus.color)
            : null;
    this.engine.particleOverhang = BOT_OVERHANG;
    this.engine.lookX = this.lookX();
    this.engine.lookY = this.lookY();
    if (this.engine.morph > 0.3) {
      this.engine.slotHTarget = State.fileDragOver ? 0.2 : 0;
    } else {
      this.engine.slotHTarget = 0;
      if (this.engine.morph < 0.05) {
        this.engine.slotH = 0;
        this.engine.slotHVel = 0;
      }
    }
    // Dances while music plays: always in the compact island, expanded only on
    // the music pill's card (BotCanvasView, macOS). Asked every frame.
    this.engine.setDancing(
      !isMascotStaticMotion() &&
        islandDances({
          music: State.spotifyPlaying,
          state: State.effectiveState,
          mode: State.mode,
          view: State.view,
          focusId: State.focusTask?.id,
        }),
    );

    this.engine.update(dt);
    // Cleared in device pixels, the whole canvas. At a fractional scale (150 %)
    // the canvas is a whole number of pixels but `hCss * dpr` is not: clearing
    // in CSS units left the last row half-cleared, and whatever once passed
    // through it (a hat in a roll) piled up there into a coloured bar.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.botCanvas.width, this.botCanvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, BOT_SIDE * dpr, 0);
    ctx.save();
    this.engine.applyDance(ctx, w, hCss);
    this.engine.draw(ctx, w, hCss);
    ctx.restore();
  }

  /** BotCanvasView.lookX / lookY — tanh of the distance to the bot. */
  private lookX(): number {
    if (isMascotStaticMotion()) return 0;
    // In the closed island the cursor isn't followed: he looks around by himself.
    if (State.mode === "hidden") return this.closedLook.x;
    if (!getMascotPreferences().mouseReactions) return 0;
    const rect = this.islandRect();
    const botScreenX = rect.x + this.botCx.value;
    return Math.tanh((State.mouse.x - botScreenX) / 260);
  }

  private lookY(): number {
    if (isMascotStaticMotion()) return 0;
    if (State.mode === "hidden") return this.closedLook.y;
    if (!getMascotPreferences().mouseReactions) return 0;
    return -Math.tanh((State.mouse.y - this.botCy.value) / 200);
  }

  private updateCountdown(nowMs: number) {
    // The state machine's own deadline, so the bar follows an auto-close delay
    // edited while the countdown runs.
    const dueAt = this.fsm.homeCollapseDueAt;
    if (State.mode !== "expanded" || State.isPinned || dueAt == null) {
      this.countdown.style.width = "0px";
      return;
    }
    const autoClose = this.fsm.homeToPetitDelay;
    const windowS = Math.min(10, autoClose * 0.6);
    const remaining = (dueAt - nowMs) / 1000;
    this.countdown.style.width =
      remaining < windowS
        ? `${Math.max(0, clamp(remaining / windowS, 0, 1) * 160)}px`
        : "0px";
  }

  // ── DOM sync ────────────────────────────────────────────────────────────────

  private mountView(view: ViewHost) {
    if (this.mountedViews.has(view)) return;
    this.mountedViews.add(view);
    setSubtreeActive(view.el, false);
    this.viewsEl.append(view.el);
  }

  private showMountedView(
    target: IslandViewName,
    view: ViewHost,
    live: boolean,
  ) {
    this.mountView(view);
    if (live) {
      for (const [name, v] of this.views.mounted()) {
        if (name !== target) v.setActive?.(false);
      }
      // Make the target subtree interactive before sync so dialog focus calls succeed.
      setSubtreeActive(view.el, true);
    } else {
      for (const [, v] of this.views.mounted()) {
        v.setActive?.(false, { restoreFocus: false });
      }
    }
    // Sync before toggling `.on` so the newly mounted view has up-to-date DOM with zero flicker.
    view.sync();
    for (const [name, v] of this.views.mounted()) {
      const on = name === target;
      v.el.classList.toggle("on", on);
      setSubtreeActive(v.el, on);
    }
    if (live) view.setActive?.(true);
  }

  private scheduleTypingFocus(target: IslandViewName) {
    if (!TYPING_VIEWS.has(target)) return;
    window.setTimeout(() => {
      if (State.view === target) this.views.get(target)?.focus?.();
    }, 120);
  }

  private syncActiveView(live: boolean) {
    const target = State.view;
    const viewChanged = this.lastSyncedView !== target;
    if (viewChanged) {
      const wasChat =
        this.lastSyncedView != null && TYPING_VIEWS.has(this.lastSyncedView);
      this.lastSyncedView = target;
      if (TYPING_VIEWS.has(target)) {
        void Bridge.focusWindow(true);
      } else if (wasChat) {
        void Bridge.focusWindow(false);
      }
    }

    if (target === "greeting") {
      this.viewRequestToken++;
      this.pendingView = null;
      for (const [, v] of this.views.mounted()) {
        v.setActive?.(false, { restoreFocus: false });
        v.el.classList.toggle("on", false);
        setSubtreeActive(v.el, false);
      }
      return;
    }

    const existing = this.views.get(target);
    if (existing) {
      this.viewRequestToken++;
      this.pendingView = null;
      this.showMountedView(target, existing, live);
      if (viewChanged && live) this.scheduleTypingFocus(target);
      return;
    }

    if (this.pendingView === target) return;
    const token = ++this.viewRequestToken;
    this.pendingView = target;
    void this.views
      .ensure(target)
      .then((loaded) => {
        if (token !== this.viewRequestToken || State.view !== target) return;
        this.pendingView = null;
        if (!loaded) return;
        const stillLive = State.mode === "expanded";
        this.showMountedView(target, loaded, stillLive);
        if (stillLive) this.scheduleTypingFocus(target);
        this.ensureRunning();
      })
      .catch((err) => {
        if (token === this.viewRequestToken) this.pendingView = null;
        void Bridge.log(`view load failed (${target}): ${String(err)}`);
      });
  }

  private syncDom() {
    const expanded = State.mode === "expanded";
    // Ao sair da vista fala (fechada, trocada ou recolhida), para a voz e registra dispensa se pendente.
    if (!expanded || State.view !== "fala") notifyFalaLeave();
    const greetingActive = expanded && State.view === "greeting";

    const live = expanded && !greetingActive;
    if (!live) {
      for (const [, v] of this.views.mounted()) {
        v.setActive?.(false, { restoreFocus: false });
      }
    }
    this.contentEl.style.opacity = live ? "1" : "0";
    // While the drop sequence owns the body its buttons are painted on the canvas
    // underneath, so only the header may keep taking clicks up here.
    this.contentEl.style.pointerEvents =
      live && !this.uploadActive ? "auto" : "none";
    this.header.el.style.pointerEvents = live ? "auto" : "none";
    setSubtreeActive(
      this.contentEl,
      live,
      live ? undefined : State.mode === "compact" ? this.botButton : null,
    );
    this.greetingCanvas.style.display = greetingActive ? "block" : "none";

    // Leaving the greeting, however it ends, lets its sound fade out.
    if (this.greetingShown && !greetingActive) this.greeting.leave();
    this.greetingShown = greetingActive;

    this.header.sync();
    this.viewHeading.textContent = t(ISLAND_VIEW_TITLES[State.view]);
    if (State.view === "painel") this.viewsEl.setAttribute("role", "none");
    else this.viewsEl.setAttribute("role", "tabpanel");
    this.syncActiveView(live);

    // Compact mini grid
    const showGrid = State.mode === "compact";
    this.miniGrid.style.opacity = showGrid ? "1" : "0";
    this.miniGrid.setAttribute("aria-hidden", showGrid ? "false" : "true");
    if (showGrid) {
      const others = State.otherTasks.slice(0, 4);
      const key = others.map((t) => t.id).join("|");
      if (this.miniGrid.dataset.key !== key) {
        this.miniGrid.dataset.key = key;
        this.miniGrid.replaceChildren();
        for (const t of others) {
          this.miniGrid.append(
            createMiniBot(t, 13, undefined, { accessible: true }),
          );
        }
        pruneMiniBots();
      }
    }

    // Compact Claude plan indicator
    const showPlan = claudeCompactPillVisible();
    this.compactPlan.style.opacity = showPlan ? "1" : "0";
    this.compactPlan.style.pointerEvents = showPlan ? "auto" : "none";
    setSubtreeActive(this.compactPlan, showPlan);
    const compactOthers = State.otherTasks.slice(0, 4);
    if (showPlan) {
      this.compactPlan.style.right = compactOthers.length > 0 ? "58px" : "20px";
      const pct = dominantPct(State.planUsage);
      const color = planColor(pct);
      this.compactPlan.style.setProperty("--plan", color);
      this.compactPlanLabel.textContent =
        pct != null ? `${Math.round(pct)}%` : "—";
    }

    // Compact contextual center (Modo 2A ocioso vs centro vivo sob demanda)
    const centerItem = this.syncCompactCenter(compactOthers.length, showPlan);

    this.updateClock(centerItem != null);

    syncMiniBotStates(State.tasks);
    this.engine.setState(State.effectiveState);
  }

  private syncCompactCenter(
    otherCount = State.otherTasks.slice(0, 4).length,
    hasPlanGauge = claudeCompactPillVisible(),
    now = new Date(),
  ): CompactCenterItem | null {
    const centerItem =
      State.mode === "compact" ? this.getCompactCenterItem(now) : null;
    this.compactCenterAction = centerItem?.action ?? null;
    const isPlanNotice =
      centerItem?.kind === "notice" &&
      centerItem.action?.kind === "plan" &&
      centerItem.dot != null;
    const isLumenRun = centerItem?.kind === "lumen";
    this.compactCenterEl.classList.toggle("on", centerItem != null);
    this.compactCenterEl.classList.toggle(
      "urgent",
      Boolean(centerItem?.urgent),
    );
    this.compactCenterEl.classList.toggle("notice-tint", isPlanNotice);
    this.compactCenterEl.classList.toggle("lumen-run", isLumenRun);
    if (isPlanNotice && centerItem?.dot) {
      this.compactCenterEl.style.setProperty?.(
        "--notice-color",
        centerItem.dot,
      );
    } else if (
      typeof this.compactCenterEl.style.removeProperty === "function"
    ) {
      this.compactCenterEl.style.removeProperty("--notice-color");
    }
    this.positionCompactCenter();
    this.compactCenterEl.style.pointerEvents = centerItem ? "auto" : "none";
    this.compactCenterEl.tabIndex = centerItem ? 0 : -1;
    setSubtreeActive(this.compactCenterEl, centerItem != null);
    const opensInbox =
      centerItem?.kind === "whatsapp" ||
      centerItem?.kind === "mail" ||
      centerItem?.kind === "github" ||
      centerItem?.kind === "agent";
    this.compactCenterChevron.style.display =
      opensInbox || isLumenRun ? "" : "none";
    this.compactCenterEl.classList.toggle("opens-inbox", opensInbox);
    if (centerItem) {
      this.compactCenterEl.style.right =
        otherCount > 0
          ? hasPlanGauge
            ? "112px"
            : "62px"
          : hasPlanGauge
            ? "74px"
            : "20px";
      this.compactCenterText.textContent = centerItem.text;
      const extra = centerItem.extraCount ?? 0;
      this.compactCenterExtra.textContent = extra > 0 ? `+${extra}` : "";
      this.compactCenterExtra.style.display = extra > 0 ? "" : "none";
      const inbox =
        centerItem.kind === "whatsapp"
          ? "Abrir conversas"
          : centerItem.kind === "mail"
            ? "Abrir caixa de entrada"
            : centerItem.kind === "github"
              ? "Abrir GitHub"
              : "Abrir agentes";
      const extraSuffix =
        extra > 0
          ? ` (+${extra} ${extra === 1 ? "pendência" : "pendências"})`
          : "";
      const lumenPrefix =
        centerItem.action?.kind === "approval"
          ? "Abrir aprovação"
          : "Abrir chat";
      this.compactCenterEl.title = opensInbox
        ? `${inbox} · ${centerItem.text}${extraSuffix}`
        : isLumenRun
          ? `${lumenPrefix} · ${centerItem.text}${extraSuffix}`
          : isPlanNotice
            ? `Abrir detalhes de uso · ${centerItem.text}${extraSuffix}`
            : `${centerItem.text}${extraSuffix}`;
      this.compactCenterEl.setAttribute(
        "aria-label",
        this.compactCenterEl.title,
      );
      this.compactCenterDot.style.display = centerItem.dot ? "" : "none";
      if (centerItem.dot)
        this.compactCenterDot.style.background = centerItem.dot;
      this.compactCenterNote.style.display = centerItem.note ? "" : "none";
    } else {
      this.compactCenterText.textContent = "";
      this.compactCenterExtra.textContent = "";
      this.compactCenterExtra.style.display = "none";
      this.compactCenterEl.removeAttribute("title");
      this.compactCenterEl.removeAttribute("aria-label");
    }

    if (State.mode === "compact") {
      const hasCenter = centerItem != null || State.settings.showClock;
      const targetCompactW = compactWidth(hasCenter, otherCount, hasPlanGauge);
      if (targetCompactW !== this.lastCompactW) {
        this.lastCompactW = targetCompactW;
        this.animateGeometry(targetCompactW < this.width.value);
      }
    }
    return centerItem;
  }

  /** The clock sits in the middle of the compact island, where the notch is on a Mac. */
  private updateClock(hasContextualCenter?: boolean) {
    this.syncClockTimer();
    this.updateClosed();
    const resolvedCenter =
      hasContextualCenter ?? this.syncCompactCenter() != null;
    const on =
      State.mode === "compact" && State.settings.showClock && !resolvedCenter;
    this.clockEl.style.opacity = on ? "1" : "0";
    if (!on) return;
    const now = new Date();
    const date = now.toLocaleDateString([], {
      weekday: "short",
      day: "numeric",
      month: "short",
    });
    const time = now.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    const text = `${date}  ${time}`;
    if (this.clockEl.textContent !== text) this.clockEl.textContent = text;
  }

  /** Applies settings coming from Rust at boot. */
  applySettings() {
    // The closed island may have changed: what it shows, or whether it shows.
    this.closedKey = "";
    this.updateClosed();
    if (State.mode === "hidden") {
      this.animateGeometry(true);
      if (this.collapsed) this.sendCollapsedSize();
    }
    this.scheduleClosedLife();
    Sound.setEnabled(State.settings.soundEnabled);
    Sound.setVolume(State.settings.soundVolume);
    this.fsm.homeToPetitDelay = State.settings.autoCloseInterval;
    this.fsm.openOnHover = State.settings.openOnHover;
    State.notify();
    this.syncClockTimer();
  }

  /**
   * The clock ticks only while the compact island shows it (0 % CPU when hidden):
   * the interval exists in that mode alone and is cleared everywhere else.
   */
  private syncClockTimer() {
    const need = State.mode === "compact" && State.settings.showClock;
    if (need && this.clockTimer === undefined) {
      this.clockTimer = window.setInterval(() => this.updateClock(), 10_000);
    } else if (!need && this.clockTimer !== undefined) {
      window.clearInterval(this.clockTimer);
      this.clockTimer = undefined;
    }
  }

  get panelSize() {
    return { w: PANEL_W, h: PANEL_H };
  }

  get chatHeight() {
    return chatPromptHeight(State.chatHistory.length);
  }
}
