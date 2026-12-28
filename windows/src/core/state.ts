// App state — mirror of AppState.swift (the parts the island needs).

import type {
  BotEmoteName,
  BotStateName,
  IslandMode,
  IslandViewName,
} from "./layout";
import type { EyeShape } from "../lumen/compass-engine";
import type { ConfirmacaoPassoEvento } from "./missoes";
import {
  DEFAULT_MAIN_PILL,
  HOST_OS,
  availablePills,
  orderPills,
  pillDefinition,
  sanitizeDeclared,
  toggleDeclared,
  type HostOs,
  type PillDefinition,
} from "./pills";
import type { CodexPlanUsage, PlanUsage } from "./plan";
import type { ProviderId } from "./providers";
import type { PreparedActionChatContext } from "./esperando-voce";
import type { FileDiff } from "./diff";
import type { SessionTrack } from "./session-mood";
import type { Bindings } from "./shortcuts";
import { pillColor } from "./pill-colors";
import { Spotify, musicPlaying } from "./spotify";
import { N_ } from "../i18n/runtime";

export type MochiRunPhase =
  | "thinking"
  | "awaiting_click"
  | "executing"
  | "done"
  | "failed";

export interface MochiRunStatePayload {
  state: MochiRunPhase;
  tool?: string | null;
  detail?: string | null;
}

export interface MochiQueuedMessage {
  id: number;
  text: string;
}

export type MochiDeferredOutcomeStatus =
  | "succeeded"
  | "verification_failed"
  | "execution_failed"
  | "denied"
  | "timed_out"
  | "cancelled"
  | "paused";

export interface MochiDeferredOutcomePayload {
  requestId: string;
  toolId: string;
  status: MochiDeferredOutcomeStatus;
  summary: string;
}

export const MOCHI_RUN_THINKING_PHASE: MochiRunPhase = "thinking";
export const MOCHI_RUN_DONE_PHASE: MochiRunPhase = "done";
export const MOCHI_RUN_FAILED_PHASE: MochiRunPhase = "failed";

export const MOCHI_RUN_LABEL_KEY: Record<MochiRunPhase, string> = {
  thinking: N_("Thinking…"),
  awaiting_click: N_("Waiting for click…"),
  executing: N_("Executing…"),
  done: N_("Completed"),
  failed: N_("Failed"),
};

const RUN_OVERRIDE_BY_PHASE: Record<MochiRunPhase, BotStateName | null> = {
  thinking: "thinking",
  awaiting_click: "approval",
  executing: "working",
  done: null,
  failed: null,
};

export type AgentSource = "claudeCode" | "n8n" | "agent";
export type PillBadge = "approval" | "finished" | "error";

export interface AgentTask {
  id: string;
  name: string;
  color: string;
  state: BotStateName;
  stepIndex: number;
  steps: string[];
  /**
   * Position of the newest step in the whole session. `steps` is capped, so
   * `stepIndex` stops moving once it is full; this keeps counting.
   */
  stepSeq?: number;
  /**
   * When the island received each step (ms), parallel to `steps` and capped with it. Only
   * `appendStep` keeps it; code that rewrites `steps` directly leaves the two out of step, and the
   * big island then shows no time rather than a wrong one.
   */
  stepTimes?: number[];
  source: AgentSource;
  isIntegration: boolean;
  emote?: BotEmoteName | null;
  miniEye?: EyeShape | null;
  pillBadge?: PillBadge | null;
  sessionCwd?: string | null;
  /** Claude Code's session, so "Open terminal" can find the window it runs in. */
  sessionId?: string | null;
  /** Claude's final message after Stop, one line; cleared when a new turn starts. */
  finalLine?: string | null;
  /** What the hooks said about the session besides the pill's state: title, how the turn ended… (session-mood.ts). */
  track?: SessionTrack;
}

export interface ApprovalInfo {
  requestId: string;
  sessionId: string;
  /** The pill the request belongs to: VS Code's or Cursor's (Claude Code), or an agent's (Codex…). */
  pillId: string;
  tool: string;
  command: string;
  /** Set when Claude Code is asking a question rather than for a permission. */
  questions?: AskedQuestion[];
  /** Set when an internal Mochi tool or proactive mission step needs confirmation in the island card. */
  coucouKind?: "mochi_tool" | "proativo_passo";
  mochiSummary?: string;
  mochiRisk?: "low" | "medium" | "high";
  allowAlways?: boolean;
  /** Payload emitted by `proativo-missao-confirmacao`, carrying the exact `impressao` displayed to the owner. */
  proativo?: ConfirmacaoPassoEvento;
}

function isMochiApproval(info: ApprovalInfo): boolean {
  return (
    info.coucouKind === "mochi_tool" ||
    info.coucouKind === "proativo_passo" ||
    info.pillId === "mochi"
  );
}

/** One question of an AskUserQuestion call. */
export interface AskedQuestion {
  question: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}

export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
}

export type PromptContext =
  | { kind: "window"; appName: string; title: string; url?: string }
  | { kind: "file"; name: string; path?: string };

export interface ResultItem {
  label: string;
  detail: string;
  url?: string;
}

export interface SearchResult {
  title: string;
  items: ResultItem[];
  note?: string;
}

/** A fresh, idle task for a catalog pill, in the colour the user gave it if any. */
function taskFor(
  def: PillDefinition,
  colors: unknown,
  name = def.name,
): AgentTask {
  return {
    id: def.id,
    name,
    color: pillColor(def.id, def.color, colors),
    state: "idle",
    stepIndex: 0,
    steps: [],
    source: def.source,
    isIntegration: true,
  };
}

/** What an integration poller last reported. */
export interface IntegrationInfo {
  data: Record<string, unknown>;
  error: string | null;
  loaded: boolean;
  configured: boolean;
}

/** Uma checagem com instrução, como fica no settings.json (`falas::Instrucao`). */
export interface InstrucaoFala {
  id: string;
  texto: string;
  hora: number;
  minuto: number;
  diasUteis: boolean;
  ligada: boolean;
}

export const ISLAND_ZOOM_MIN = 1;
export const ISLAND_ZOOM_MAX = 2;
export const ISLAND_ZOOM_STEP = 0.1;

/** Clamps the Island/Big Panel zoom multiplier to `1.0..=2.0`, rounded to 2 decimal places. */
export function clampIslandZoom(value: number): number {
  if (!Number.isFinite(value)) return ISLAND_ZOOM_MIN;
  const clamped = Math.min(ISLAND_ZOOM_MAX, Math.max(ISLAND_ZOOM_MIN, value));
  return Math.round(clamped * 100) / 100;
}

/** Steps the Island/Big Panel zoom multiplier by `deltaSteps * 0.1` within `1.0..=2.0`. */
export function stepIslandZoom(current: number, deltaSteps: number): number {
  const base = clampIslandZoom(current);
  const next = base + deltaSteps * ISLAND_ZOOM_STEP;
  return clampIslandZoom(Math.round(next * 10) / 10);
}

export interface Settings {
  soundEnabled: boolean;
  soundVolume: number;
  autoCloseInterval: number;
  /** Hovering the island opens it all the way (off: hovering only peeks). */
  openOnHover: boolean;
  /** Open the island for a moment when any pill finishes or hits an error. */
  alertsFromAllPills: boolean;
  /** Date and time in the middle of the compact island. */
  showClock: boolean;
  /** Let Mochi react to Windows vitals while he is visible. */
  mochiReactsToPc: boolean;
  /** A click on an agent's pill brings its terminal or editor forward too. */
  clickOpensWindow: boolean;
  /** What the closed island shows at the top of the screen (see core/closed.ts). */
  closedIsland: string;
  /** Where the island sits: "top" (the notch) or topLeft, topRight, bottomLeft, bottomRight. */
  islandCorner: string;
  /** WebView2 zoom multiplier for the Island and Big Panel (`1.0..=2.0`). */
  islandZoom: number;
  absenceInterval: number;
  /** Declared pills next to the main one (at most MAX_DECLARED), in the order they were added. */
  activeIntegrations: string[];
  /** The always-on workspace pill: VS Code, Cursor, Codex or Antigravity. */
  mainPill: string;
  /** "primary", "cursor", or `at:<x>,<y>` for one display (logical origin). */
  screen: string;
  autostart: boolean;
  hooksInstalled: boolean;
  /** Claude model used by the chat. */
  model: string;
  /** Show the Claude plan pill (5 h and weekly limits) in the island's header. */
  showPlanInNotch: boolean;
  /** Show the Claude plan percentage in the compact island next to the agent dots. */
  showPlanInCompactIsland: boolean;
  /** Coucou's status line relay is installed in Claude Code's settings. */
  planRelayInstalled: boolean;
  /** Show the Codex plan pill in the island's header. */
  showCodexPlanInNotch: boolean;
  /** Show the Antigravity plan pill in the island's header. */
  showAntigravityPlanInNotch: boolean;
  /** Letra sincronizada no cartão do player de música (LRCLIB). Desligado: nada vai à rede por letras. */
  showLyrics: boolean;
  /** Perfis por app: nome do programa (`chrome.exe`) → "hide" ou "alerts". */
  appProfiles: Record<string, string>;
  /** Segurar Ctrl+Alt (esquerdos) deixa o clique atravessar a ilha. */
  clickThroughHold: boolean;
  /** Falas do Lumen: o bom dia na ilha, uma vez por dia (core/bom-dia.ts). Ligado por padrão. */
  falaBomDia: boolean;
  /** A hora (0 a 11) a partir da qual o bom dia sai. */
  falaBomDiaHora: number;
  /** As falas dizem o nome de quem espera resposta; desligado, só quantas conversas. */
  falaNomes: boolean;
  /** Cutucadas (compromisso em 10 min, conversa esperando) abrem uma fala, até 3 por dia. Ligado por padrão. */
  falaCutucadas: boolean;
  /** "Menos disso": até quando (ms) cada tipo de cutucada está calado. */
  falaCaladas: Record<string, number>;
  /** Fechar o dia: em dia útil, a partir da hora escolhida, a fala com o que ficou de hoje. Ligado por padrão. */
  falaFecharDia: boolean;
  /** A hora (15 a 21) a partir da qual o fechar o dia sai. */
  falaFecharDiaHora: number;
  /** Ler as falas em voz alta, pela voz escolhida em Ditado → Voz. Desligado por padrão. */
  falaVoz: boolean;
  /** Checagens com instrução (L-LB3): o texto do dono e o horário (src-tauri/src/falas.rs). */
  falaInstrucoes: InstrucaoFala[];
  /** Notify when 5h or weekly quota reaches 50/40/30/20/10% remaining across Claude, Codex and Antigravity. */
  planThresholdAlerts: boolean;
  /** Who the chat talks to (see core/providers.ts); picked in the chat view. */
  chatProvider: ProviderId;
  /** The model picked for each provider other than Anthropic, by provider id. */
  chatModels: Record<string, string>;
  /** Settings → Chat → Your AI subscriptions: each provider's switch (cli_relay.rs). */
  chatSubscriptions: Record<string, boolean>;
  /** Model server addresses once connected; empty means not connected. */
  ollamaUrl: string;
  lmstudioUrl: string;
  customUrl: string;
  /** The user's city ("Cidade, UF") sent to the chat provider with each question; empty = not sent. */
  chatLocation: string;
  /** Global shortcuts the user changed, by action id (see core/shortcuts.ts). */
  shortcuts: Bindings;
  /**
   * Preserved passthrough preference key for settings/backup/phone-link compatibility
   * ("auto", "none", or an outfit id).
   */
  mochiOutfit: string;
  /**
   * A colour of the user's own for a pill's Mochi, by pill ID ("#RRGGBB").
   * Empty means the catalog's colours; read it through core/pill-colors.ts.
   * Same key and values as the Mac's "pillColors".
   */
  pillColors: Record<string, string>;
  /**
   * Interface language: "" follows the system (when Coucou has its language,
   * else English), or one of src/i18n's ten codes ("fr", "pt-BR", "zh-Hans"…).
   */
  language: string;
  /**
   * The phone link for Coucou for Android is on. Rust owns it (only the switch in
   * Settings → Android phone turns it on): whatever the page sends back is ignored.
   */
  phoneLink?: boolean;
  /** The phone may chat through this computer's API keys. Rust owns it too. */
  phoneChat?: boolean;
  /** The phone may see session details (steps, last line, folder name, colour). Rust owns it too. */
  phoneDetails?: boolean;
  /** Which models the phone may use, "provider/model". Rust owns it too. */
  phoneChatModels?: string[];
  /** Mochi on the desktop. Rust owns it: whatever the page sends back is ignored. */
  desktopMochi?: {
    onDesktop: boolean;
    spot: { x: number; y: number; space: string } | null;
  };
}

export const DEFAULT_SETTINGS: Settings = {
  soundEnabled: true,
  soundVolume: 0.12,
  autoCloseInterval: 15,
  openOnHover: false,
  alertsFromAllPills: false,
  showClock: false,
  mochiReactsToPc: true,
  clickOpensWindow: false,
  closedIsland: "mochi",
  islandCorner: "top",
  islandZoom: ISLAND_ZOOM_MIN,
  absenceInterval: 180,
  activeIntegrations: [
    "integration_resend",
    "integration_vercel",
    "integration_github",
  ],
  mainPill: DEFAULT_MAIN_PILL,
  screen: "primary",
  autostart: false,
  hooksInstalled: false,
  model: "claude-opus-5",
  showPlanInNotch: false,
  showPlanInCompactIsland: false,
  planRelayInstalled: false,
  showCodexPlanInNotch: false,
  showAntigravityPlanInNotch: false,
  showLyrics: false,
  appProfiles: {},
  clickThroughHold: false,
  falaBomDia: true,
  falaBomDiaHora: 8,
  falaNomes: false,
  falaCutucadas: true,
  falaCaladas: {},
  falaFecharDia: true,
  falaFecharDiaHora: 18,
  falaVoz: false,
  falaInstrucoes: [],
  planThresholdAlerts: true,
  chatProvider: "anthropic",
  chatModels: {},
  chatSubscriptions: {},
  ollamaUrl: "",
  lmstudioUrl: "",
  customUrl: "",
  chatLocation: "",
  shortcuts: {},
  mochiOutfit: "auto",
  pillColors: {},
  language: "",
};

type Listener = () => void;

/** Live diffs kept per pill (oldest dropped first) — same cap as macOS. */
export const MAX_DIFFS_PER_PILL = 50;
/** A pill's diffs are forgotten after an hour without a new one, as on macOS. */
export const DIFF_TTL_MS = 3_600_000;

class AppState {
  mode: IslandMode = "hidden";
  view: IslandViewName = "overview";

  tasks: AgentTask[] = [];
  focusId: string | null = null;

  stateOverride: BotStateName | null = null;
  /** The Notetaker is recording (src-tauri/src/notes): the island keeps quiet. */
  meeting = false;

  /** Cursor in logical screen pixels, origin top-left (like AppState.mousePosition). */
  mouse = { x: 0, y: 0 };
  /** Cursor relative to the island's top-left corner. */
  mouseInIsland = { x: 0, y: 0 };

  isPinned = false;
  paused = false;
  /** O app da frente tem o perfil "só avisos importantes" (Configurações → Perfis por app): nada abre sozinho. */
  quietApp = false;
  mochiRunState: MochiRunStatePayload | null = null;
  mochiQueue: MochiQueuedMessage[] = [];
  /** Último resultado terminal de ferramenta executada após aprovação adiada. */
  mochiDeferredOutcome: MochiDeferredOutcomePayload | null = null;
  /** Verdadeiro enquanto "Enviar agora" interrompe o turno ativo para suprimir alerta genérico de cancelamento. */
  mochiInterrupting = false;

  uploadProgress = 0;
  uploadDuration = 2.4;
  fileDragOver = false;
  /** The session pill a dragged file is over on the drop card (Mac dropSessionTarget). */
  dropSessionTarget: string | null = null;

  promptContext: PromptContext | null = null;
  /** Rascunho pré-preenchido para o campo do chat (ex.: "Analisar no chat" de um cartão do radar). Nunca envia sozinho. */
  pendingChatPrompt: string | null = null;
  droppedFile: { name: string; path: string; capture?: boolean } | null = null;
  /** The snip on the island, until paste, copy, ask, or cancel. */
  captureFile: { name: string; path: string } | null = null;
  /** O texto lido da tela, até fechar o cartão "Copiar texto da tela". */
  ocrResult: { ok: boolean; text: string; error: string } | null = null;
  droppedFileReady = false;
  /** Mochi dropped on another app's window: sent with the next question, once. */
  windowContext: {
    appName: string;
    title: string;
    url?: string | null;
  } | null = null;
  /** Contexto estruturado somente leitura de uma ação preparada para "Perguntar à Lúmen" no chat. */
  preparedActionContext: PreparedActionChatContext | null = null;
  noteMessage: string | null = null;
  searchResult: SearchResult | null = null;
  chatHistory: ChatMessage[] = [];
  /** Identificador da conversa ativa carregada no chat (null = conversa nova ainda sem turnos). */
  activeThreadId: string | null = null;
  /** Incrementado a cada troca, limpeza ou restauração de conversa para garantir redesenho do log. */
  chatThreadRevision = 0;
  /** Aviso não bloqueante quando o cofre do sistema está indisponível e as conversas ficam só em memória. */
  chatStoreNotice: string | null = null;
  pendingApproval: ApprovalInfo | null = null;
  /** Requests waiting in line when another card is already up (Mac ApprovalQueue). */
  approvalQueue: ApprovalInfo[] = [];
  /** The pill that was in front when the card came up; it comes back after. */
  focusBeforeApproval: string | null = null;
  /** True enquanto a conversa com o nanobot na aba Agentes está visível (cartões de delegação inline). */
  private nanobotVisivel = false;
  /** Avisa a ilha, depois do redesenho, que a visibilidade pode ter mudado. */
  aoMudarNanobotVisivel: (() => void) | null = null;
  get painelNanobotVisible(): boolean {
    return this.nanobotVisivel;
  }
  set painelNanobotVisible(visivel: boolean) {
    if (this.nanobotVisivel === visivel) return;
    this.nanobotVisivel = visivel;
    queueMicrotask(() => this.aoMudarNanobotVisivel?.());
  }

  integrations: Record<string, IntegrationInfo> = {};

  /** Claude's 5 h / weekly limits, from the status line (null until the first call). */
  planUsage: PlanUsage | null = null;
  /** Codex's limits, from `codex app-server` (null until it has answered). */
  codexPlanUsage: CodexPlanUsage | null = null;
  /** Antigravity's limits, from `agy /usage` (null until it has answered). */
  agyPlanUsage: PlanUsage | null = null;
  /** A plan card is open in place of the overview's left card. */
  showingPlanDetail = false;
  /** Which one: the Codex card rather than Claude's. */
  planDetailIsCodex = false;
  /** Or the Antigravity card (takes precedence over the Codex flag). */
  planDetailIsAgy = false;
  /** Per-pill file diffs, in order of reception. Steps carry their ids. */
  sessionDiffs = new Map<string, FileDiff[]>();
  private sessionDiffTimers = new Map<string, number>();
  /** Never reset, so an id can never point at a newer diff than the one tapped. */
  private nextDiffId = 0;
  /** Ctrl+↑ / Ctrl+↓: the highlighted row of the card's list (AppState.cardSelection). */
  cardSelection: number | null = null;
  /** Rows in the list on screen, 0 when there is none (AppState.cardItemCount). */
  cardItemCount = 0;
  /**
   * Mochi is out of the island — on the desktop, flying, or being dragged
   * there — so the island's own Mochi is hidden (AppState.mochiOnDesktop).
   */
  mochiOnDesktop = false;

  lastActivity = performance.now();

  settings: Settings = { ...DEFAULT_SETTINGS };

  /** Last project of a focused workspace session; never persisted. */
  lastWorkspaceSessionCwd: string | null = null;

  /** Contagem de e-mails não lidos silenciada pelo usuário para limpar avisos do notch. */
  mailUnreadDismissedAt: number | null = (() => {
    try {
      const raw =
        typeof localStorage !== "undefined"
          ? localStorage.getItem("lumen.mailUnreadDismissedAt")
          : null;
      if (raw == null) return null;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 0 ? n : null;
    } catch {
      return null;
    }
  })();

  /** Quantidade de tarefas atrasadas exibida no selo discreto do botão Meu Dia. */
  overdueTaskCount = 0;

  dismissMailUnread(rawUnread: number) {
    const mark =
      Number.isFinite(rawUnread) && rawUnread > 0 ? Math.floor(rawUnread) : 0;
    this.mailUnreadDismissedAt = mark;
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("lumen.mailUnreadDismissedAt", String(mark));
      }
    } catch {
      // ignora em ambiente sem storage
    }
    this.notify();
  }

  /** Which pills this build offers depends on it (Claude Desktop is Windows only). */
  os: HostOs = HOST_OS;

  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Define ou limpa o contexto somente leitura de uma ação preparada no compositor do chat. */
  setPreparedActionContext(ctx: PreparedActionChatContext | null) {
    this.preparedActionContext = ctx;
    this.notify();
  }

  /** Substitui a conversa ativa em memória e incrementa a revisão para redesenhar mesmo com mesmo número de turnos. */
  setChatThread(
    threadId: string | null,
    messages: ChatMessage[],
    notice?: string | null,
  ) {
    this.activeThreadId = threadId;
    this.chatHistory = messages;
    this.chatThreadRevision += 1;
    // O cartão preparado anexado ao compositor não atravessa para outra conversa.
    this.preparedActionContext = null;
    if (notice !== undefined) {
      this.chatStoreNotice = notice;
    }
    this.notify();
  }

  /** Marks the UI dirty; the island re-renders on the next frame. */
  notify() {
    for (const fn of this.listeners) {
      // One listener that throws must not keep the next ones from running.
      try {
        fn();
      } catch (err) {
        console.error("State listener failed", err);
      }
    }
  }

  applyMochiRunState(payload: MochiRunStatePayload | null) {
    const same =
      this.mochiRunState?.state === payload?.state &&
      (this.mochiRunState?.tool ?? null) === (payload?.tool ?? null) &&
      (this.mochiRunState?.detail ?? null) === (payload?.detail ?? null);
    const nextOverride = payload ? RUN_OVERRIDE_BY_PHASE[payload.state] : null;
    if (
      same &&
      (this.stateOverride === "dizzy" || this.stateOverride === nextOverride)
    )
      return;
    this.mochiRunState = payload;
    if (this.stateOverride !== "dizzy") {
      this.stateOverride = nextOverride;
    }
    this.notify();
  }

  applyMochiQueue(items: MochiQueuedMessage[]) {
    const normalized = Array.isArray(items)
      ? items.filter(
          (item): item is MochiQueuedMessage =>
            Boolean(item) &&
            typeof item.id === "number" &&
            typeof item.text === "string" &&
            item.text.trim().length > 0,
        )
      : [];
    const same =
      this.mochiQueue.length === normalized.length &&
      this.mochiQueue.every(
        (cur, i) =>
          cur.id === normalized[i].id && cur.text === normalized[i].text,
      );
    if (same) return;
    this.mochiQueue = normalized.map((item) => ({ ...item }));
    this.notify();
  }

  applyMochiDeferredOutcome(payload: MochiDeferredOutcomePayload | null) {
    if (!payload) {
      if (this.mochiDeferredOutcome === null) return;
      this.mochiDeferredOutcome = null;
      this.notify();
      return;
    }
    const normalized: MochiDeferredOutcomePayload = {
      requestId: String(payload.requestId ?? ""),
      toolId: String(payload.toolId ?? ""),
      status: payload.status,
      summary: String(payload.summary ?? "").trim(),
    };
    const cur = this.mochiDeferredOutcome;
    if (
      cur &&
      cur.requestId === normalized.requestId &&
      cur.toolId === normalized.toolId &&
      cur.status === normalized.status &&
      cur.summary === normalized.summary
    ) {
      return;
    }
    this.mochiDeferredOutcome = normalized;
    this.notify();
  }

  applyPaused(paused: boolean) {
    if (this.paused === paused) return;
    this.paused = paused;
    this.notify();
  }

  get focusTask(): AgentTask | null {
    return (
      this.tasks.find((t) => t.id === this.focusId) ?? this.tasks[0] ?? null
    );
  }

  get effectiveState(): BotStateName {
    const own = this.stateOverride ?? this.focusTask?.state ?? "idle";
    // Meeting mode: Mochi listens along while the Notetaker records, unless something needs you.
    return this.meeting && own === "idle" ? "thinking" : own;
  }

  /** Spotify plays on a declared pill: Mochi dances (Linux; never on Windows yet). */
  get spotifyPlaying(): boolean {
    return musicPlaying(
      Spotify.state,
      sanitizeDeclared(this.settings, this.os).activeIntegrations,
    );
  }

  get otherTasks(): AgentTask[] {
    return this.tasks.filter((t) => t.id !== this.focusId);
  }

  setFocus(id: string) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return;
    this.focusId = id;
    if (t.source !== "n8n" && t.sessionCwd)
      this.lastWorkspaceSessionCwd = t.sessionCwd;
    this.showingPlanDetail = false;
    t.pillBadge = null;
    this.notify();
  }

  /**
   * A permission card or a question comes up: its pill comes to the front, and
   * the pill that was there is remembered (HookServer.focusBeforeApproval).
   */
  beginApproval(info: ApprovalInfo) {
    this.pendingApproval = info;
    this.isPinned = true;
    if (isMochiApproval(info)) return;
    if (this.focusBeforeApproval == null)
      this.focusBeforeApproval = this.focusId;
    this.setFocus(info.pillId);
  }

  /** Nothing waits for you on this pill any more (answered on the island, or in the terminal). */
  clearNeedsYou(pillId: string) {
    const t = this.tasks.find((x) => x.id === pillId);
    if (t?.track?.needsTool) t.track.needsTool = null;
  }

  /**
   * The card has its answer, or is withdrawn: the session carries on, and the
   * pill you were on comes back — unless you moved to another one meanwhile.
   */
  endApproval() {
    const req = this.pendingApproval;
    if (!req) return;
    this.pendingApproval = null;
    this.isPinned = false;
    const reqIsMochi = isMochiApproval(req);
    if (!reqIsMochi) {
      this.updateTask(req.pillId, "working");
      this.setPillBadge(req.pillId, null);
    }

    // If another request is waiting in line, promote it next
    const next = this.approvalQueue.shift();
    if (next) {
      if (!reqIsMochi && isMochiApproval(next)) {
        const previous = this.focusBeforeApproval;
        this.focusBeforeApproval = null;
        if (
          previous &&
          this.focusId === req.pillId &&
          this.tasks.some((t) => t.id === previous)
        ) {
          this.focusId = previous;
        }
      }
      this.beginApproval(next);
      if (!isMochiApproval(next)) {
        this.updateTask(next.pillId, next.questions ? "question" : "approval");
      }
      this.notify();
      return;
    }

    const previous = this.focusBeforeApproval;
    this.focusBeforeApproval = null;
    if (
      !reqIsMochi &&
      previous &&
      this.focusId === req.pillId &&
      this.tasks.some((t) => t.id === previous)
    ) {
      this.focusId = previous;
    }
    this.notify();
  }

  updateTask(id: string, state: BotStateName) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return;
    t.state = state;
    this.notify();
  }

  appendStep(id: string, step: string) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return;
    const newest = t.stepSeq ?? t.steps.length - 1;
    // Times only stay meaningful while they line up with the steps.
    const times =
      t.stepTimes && t.stepTimes.length === t.steps.length ? t.stepTimes : [];
    t.steps.push(step);
    times.push(Date.now());
    if (t.steps.length > 20) t.steps.shift();
    while (times.length > t.steps.length) times.shift();
    t.stepTimes = times;
    t.stepIndex = t.steps.length - 1;
    t.stepSeq = newest + 1;
    this.notify();
  }

  setPillBadge(id: string, badge: PillBadge | null) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return;
    t.pillBadge = badge;
    this.notify();
  }

  /** Stores a diff for a pill and returns its id (for the ticker step). */
  appendSessionDiff(pillId: string, diff: FileDiff): number {
    const id = this.nextDiffId++;
    const list = this.sessionDiffs.get(pillId) ?? [];
    list.push({ ...diff, id });
    while (list.length > MAX_DIFFS_PER_PILL) list.shift();
    this.sessionDiffs.set(pillId, list);
    // One timer per pill, re-armed on every diff — nothing polls.
    const prev = this.sessionDiffTimers.get(pillId);
    if (prev != null) window.clearTimeout(prev);
    this.sessionDiffTimers.set(
      pillId,
      window.setTimeout(() => this.clearSessionDiffs(pillId), DIFF_TTL_MS),
    );
    return id;
  }

  findDiff(pillId: string, id: number): FileDiff | null {
    return this.sessionDiffs.get(pillId)?.find((d) => d.id === id) ?? null;
  }

  clearSessionDiffs(pillId: string) {
    const timer = this.sessionDiffTimers.get(pillId);
    if (timer != null) window.clearTimeout(timer);
    this.sessionDiffTimers.delete(pillId);
    this.sessionDiffs.delete(pillId);
  }

  /** The always-on workspace pill, once the setting has been checked. */
  get mainPillId(): string {
    return sanitizeDeclared(this.settings, this.os).mainPill;
  }

  /**
   * True for a pill that stays when its session ends: the main pill and the
   * declared ones go back to idle instead of going away.
   */
  isKept(id: string): boolean {
    const d = sanitizeDeclared(this.settings, this.os);
    return id === d.mainPill || d.activeIntegrations.includes(id);
  }

  /**
   * Loads the catalog pills: the main pill always, the declared ones, and none
   * of the others — a pill that is mid-session stays until its session ends.
   * Safe to call any number of times. AppState.loadIntegrationTasks on macOS.
   */
  loadIntegrationTasks() {
    const d = sanitizeDeclared(this.settings, this.os);
    this.settings.mainPill = d.mainPill;
    this.settings.activeIntegrations = d.activeIntegrations;
    for (const def of availablePills(this.os)) {
      const shouldLoad =
        def.id === d.mainPill || d.activeIntegrations.includes(def.id);
      const idx = this.tasks.findIndex((t) => t.id === def.id);
      if (shouldLoad && idx < 0)
        this.tasks.push(taskFor(def, this.settings.pillColors));
      const busy =
        idx >= 0 &&
        (this.tasks[idx].state !== "idle" || this.tasks[idx].steps.length > 0);
      if (!shouldLoad && idx >= 0 && !busy) this.tasks.splice(idx, 1);
    }
    // A colour picked in Settings reaches the pills that are already up.
    for (const t of this.tasks) {
      const def = pillDefinition(t.id);
      if (def) t.color = pillColor(def.id, def.color, this.settings.pillColors);
    }
    this.tasks = orderPills(this.tasks, d.mainPill);
    if (!this.focusId || !this.tasks.some((t) => t.id === this.focusId))
      this.focusId = d.mainPill;
    this.notify();
  }

  /**
   * A session is over. The main and declared pills are put back as they were;
   * any other pill goes away (AppState.removeTask on macOS).
   */
  removeTask(id: string) {
    const idx = this.tasks.findIndex((t) => t.id === id);
    if (idx < 0) return;
    if (this.isKept(id)) {
      const t = this.tasks[idx];
      t.state = "idle";
      t.steps = [];
      t.stepIndex = 0;
      delete t.stepSeq;
      delete t.stepTimes;
      t.pillBadge = null;
      t.finalLine = null;
      delete t.track;
      const def = pillDefinition(id);
      if (def) t.name = def.name;
      this.clearSessionDiffs(id);
      this.notify();
      return;
    }
    this.tasks.splice(idx, 1);
    this.clearSessionDiffs(id);
    if (this.focusId === id)
      this.focusId = this.tasks[0]?.id ?? this.mainPillId;
    this.notify();
  }

  /**
   * Creates the pill of a tagged agent on its first event; no-op if it exists.
   * Inserted right after the main pill so it is in the visible slice(0,4). A
   * catalog agent wears its catalog colour, as on macOS.
   */
  upsertExternalAgent(id: string, name: string, color: string) {
    if (this.tasks.some((t) => t.id === id)) return;
    const def = pillDefinition(id);
    this.insertAfterMain({
      id,
      name,
      color: def
        ? pillColor(def.id, def.color, this.settings.pillColors)
        : color,
      state: "idle",
      stepIndex: 0,
      steps: [],
      source: "agent",
      isIntegration: false,
    });
  }

  /**
   * The pill a Claude Code session belongs to (VS Code or Cursor). It is made
   * for the session when it is neither the main pill nor declared, as
   * upsertWorkspaceTask does on macOS.
   */
  upsertWorkspacePill(id: string, name: string, cwd: string): AgentTask | null {
    let t = this.tasks.find((x) => x.id === id);
    if (!t) {
      const def = pillDefinition(id);
      if (!def) return null;
      // A pill the user did not declare stays off, even while its hooks fire.
      if (id === "integration_claude" && !this.isKept(id)) return null;
      t = taskFor(def, this.settings.pillColors, name);
      this.insertAfterMain(t);
    }
    t.name = name;
    if (cwd) {
      t.sessionCwd = cwd;
      if (this.focusId === id && this.lastWorkspaceSessionCwd !== cwd) {
        this.lastWorkspaceSessionCwd = cwd;
        this.notify();
      }
    }
    return t;
  }

  private insertAfterMain(t: AgentTask) {
    const at = this.tasks.findIndex((x) => x.id === this.mainPillId) + 1;
    this.tasks.splice(at, 0, t);
    if (!this.focusId) this.focusId = t.id;
    this.notify();
  }

  /** Declares or undeclares a pill (max 4 next to the main one). */
  toggleIntegration(id: string) {
    const next = toggleDeclared(
      sanitizeDeclared(this.settings, this.os),
      id,
      this.os,
    );
    if (!next) return;
    this.settings.activeIntegrations = next;
    if (!next.includes(id) && this.focusId === id)
      this.focusId = this.mainPillId;
    this.loadIntegrationTasks();
  }

  /**
   * What the island opens on. A card waiting for an answer comes first, so
   * reopening a folded island shows it again (Mac #117, #290).
   */
  defaultView(): IslandViewName {
    if (this.pendingApproval)
      return this.pendingApproval.questions ? "question" : "approval";
    return this.tasks.length === 0 ? "empty" : "overview";
  }
}

export const State = new AppState();
