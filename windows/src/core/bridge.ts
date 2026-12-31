// Thin wrapper over the Tauri commands/events. Every call is a no-op when the
// page is opened in a plain browser, so the island can be iterated on with
// `npm run dev` alone.

import { invoke } from "@tauri-apps/api/core";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { Settings } from "./state";
import type { RecapHistory, RecapPrefs } from "../recap/summary";
import type { SpotifyState } from "./spotify";
import type { LyricLine, MusicState } from "./music";
import type { UpdateStatus } from "./update";
import type { WaIslandView, WaSettingsView, WaTestResult } from "./whatsapp";
import type { CotasOpenUsage } from "./openusage-cotas";
import type { AvisosIslandView, AvisosSettingsView } from "./avisos-windows";
import type { EstadoSilencio } from "./atencao";
import type { PessoalLink, PessoalQr, PessoalView } from "./whatsapp-pessoal";
import type { ChatProprioView } from "./chat-proprio";
import type { LaunchAgent, LaunchAgentStatus, LaunchResult } from "./launch";
import type {
  BulkRescheduleEntry,
  ConfirmProposalInput,
  TasksSnapshot,
  TodoItem,
  TodoProposal,
  TodoShortcutSettings,
  ToggleDoneOutcome,
  UndoCompleteOutcome,
  UpdateTaskInput,
} from "./tasks";
import { syntheticAgentUsage, type AgentUsageSnapshot } from "./agent-usage";

export interface OpenPromiseSummary {
  id: string;
  channel: "whatsapp" | "email";
  atMs: number;
  date: string | null;
  why: string | null;
  label: string;
}

export const IS_TAURI =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const IS_SYNTHETIC =
  typeof window !== "undefined" &&
  window.location?.protocol === "coucou-synthetic:";

export async function call<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T | null> {
  if (!IS_TAURI) return null;
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    console.error(`[coucou] ${cmd} failed`, err);
    return null;
  }
}

/** Lightweight sidebar badge counts returned by `hub_sidebar_counts` (only positive ints). */
export interface HubSidebarCounts {
  kanban?: number;
  avisos?: number;
  tasks?: number;
  mailOverview?: number;
  agents?: number;
}

export interface BootInfo {
  settings: Settings;
  /** Logical screen rect of the monitor the island lives on. */
  screen: {
    x: number;
    y: number;
    width: number;
    height: number;
    scale: number;
  };
  version: string;
  hookPath: string;
  /** False where the OS has no global cursor (Wayland): see Island.followPageCursor. */
  cursorPoll: boolean;
}

/** ChatGPT account status only; OAuth codes and tokens remain inside Rust. */
export interface ChatGptAccountSummary {
  profileId: string;
  label: string;
  connected: boolean;
  planEnabled: boolean;
  active: boolean;
}

export interface ChatGptAccountStatus {
  accounts: ChatGptAccountSummary[];
  activeProfileId: string | null;
}

export interface ChatGptSignOutResult {
  remoteRevoked: boolean;
  localCleared: boolean;
}

export interface GitFile {
  path: string;
  status: string;
}

export interface GitStatus {
  repository: boolean;
  root: string | null;
  branch: string | null;
  detached: boolean;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  files: GitFile[];
}

export interface GitDiff {
  text: string;
  truncated: boolean;
}

export interface VitalsReading {
  cpu: number | null;
  memoryLoad: number | null;
  battery: { percent: number; onPower: boolean } | null;
  top: string[];
  /** ACPI thermal zones. The hottest one, against a cool baseline, is the heat signal. */
  zones: { celsius: number; passiveLimit: number; throttleReasons: number }[];
  idleSeconds: number | null;
  /** System drive used space, percent (0…100). */
  diskLoad?: number | null;
  /** Physical disk active time share (0…1), when perf counters are available. */
  diskBusy?: number | null;
}

/** The phone link (src-tauri/src/phone_link): how it is, never its secrets. */
export interface PhoneLinkStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  host: string;
  name: string;
  clients: number;
  error: string | null;
  /** The relay connection ("Away from home Wi-Fi"). */
  relayState: PhoneRelayState;
}

export type PhoneRelayState =
  | "off"
  | "connecting"
  | "waiting"
  | "linked"
  | "accessRefused"
  | "unreachable"
  | "roomTaken"
  | "tooMany";

/** The relay switch and address. The access key is write-only: only whether one is stored comes back. */
export interface PhoneRelayStatus {
  enabled: boolean;
  url: string;
  hasAccess: boolean;
  state: PhoneRelayState;
  /** The relay settings are shown: for testers (COUCOU_RELAY_SETTINGS=1), or when a relay is already on. */
  shown: boolean;
}

/** Session details for the phone: the switch (off by default). */
export interface PhoneDetailsStatus {
  enabled: boolean;
}

/** Chat from the phone: the switch and the models the phone may use ("provider/model"). */
export interface PhoneChatStatus {
  enabled: boolean;
  models: string[];
}

/** What the settings window shows to pair a phone. Only the settings window may ask. */
export interface PhoneLinkPairing {
  link: string;
  qrSvg: string;
  host: string;
  port: number;
  name: string;
  /** The relay's host when this link also carries the relay fields. */
  relay: string | null;
}

/** One session as the phone sees it; Rust stamps `updatedAt`. */
export interface PhoneLinkSession {
  pillId: string;
  agent: string;
  state: string;
  statusText: string;
  stepIndex: number;
  stepCount: number;
  /** Details, for a phone that has the capability (the user's switch). */
  steps?: string[];
  finalLine?: string;
  /** A folder name, never a path. */
  project?: string;
  color?: string;
  /** The files this session changed, for a phone that has `diffs` (Rust cuts them to a name and a count). */
  files?: PhoneLinkFile[];
}

export interface PhoneLinkFile {
  id: number;
  /** A file name; Rust keeps only its last segment. */
  name: string;
  added: number;
  removed: number;
  tooLarge?: boolean;
  isNew?: boolean;
}

/** One file's diff for the phone that asked: lines as [kind, text], kind "+", "-", " " or "@" (a hunk's first line). */
export interface PhoneLinkDiff {
  pillId: string;
  fileId: number;
  name: string;
  added: number;
  removed: number;
  tooLarge: boolean;
  gone: boolean;
  lines: [string, string][];
}

/** One plan window for the phone: used percentage (as the island has it) and when it resets (epoch ms). */
export interface PhoneLinkWindow {
  usedPct: number;
  resetsAt: number;
}

export interface PhoneLinkPlan {
  fiveHour?: PhoneLinkWindow;
  sevenDay?: PhoneLinkWindow;
  resetCredits?: number;
  planType?: string;
  updatedAt: number;
}

export interface PhoneLinkUsage {
  claude: PhoneLinkPlan | null;
  codex: PhoneLinkPlan | null;
}

/**
 * Last week's recap as the phone gets it: counts, the week's Monday and the busiest agent's name (cap `recap`). The project is a folder name that
 * Rust sends only to a phone that also may see session details. A week with no session is not sent: all zero clears the phone's card.
 */
export interface PhoneLinkRecap {
  /** The Monday that starts the week, YYYY-MM-DD (local). */
  week: string;
  minutes: number;
  sessions: number;
  files: number;
  linesAdded: number;
  linesRemoved: number;
  commands: number;
  allowed: number;
  denied: number;
  topAgent?: string;
  topProject?: string;
}

/** What one service pill says, for a phone whose user allowed it (Rust cuts every text to size). */
export interface PhoneLinkService {
  id: string;
  title: string;
  headline: string;
  reason?: string;
  items: { label: string; detail: string }[];
}

export interface PhoneServicesStatus {
  /** The services allowed for the phone. */
  services: string[];
}

export interface PhoneUsageStatus {
  enabled: boolean;
}

export interface PhoneRecapStatus {
  enabled: boolean;
}

export interface PhoneDiffsStatus {
  enabled: boolean;
}

export interface PhoneLinkApproval {
  requestId: string;
  sessionId: string;
  pillId: string;
  tool: string;
  command: string;
}

/** The question Claude Code is waiting on, for a phone that may answer it (phone_link/hub.rs). */
export interface PhoneLinkQuestion {
  requestId: string;
  sessionId: string;
  pillId: string;
  questions: {
    question: string;
    options: { label: string; description: string }[];
    multiSelect: boolean;
  }[];
}

export interface PhoneAnswersStatus {
  enabled: boolean;
}

/** "Copiar texto da tela": o que o Rust leu de um recorte (ocr.rs). */
export interface OcrResult {
  ok: boolean;
  text: string;
  /** O que dizer ao dono, em português, quando `ok` é falso. */
  error: string;
}

export const Bridge = {
  /** Falas do Lumen: lê a fala em voz alta pela voz do app (voice::voice_say_fala). Devolve se falou. */
  sayFala: (text: string) => call<boolean>("voice_say_fala", { text }),
  /** Checagem com instrução (L-LB3): o Rust lê a instrução salva pelo id e devolve o fim, o texto e uma ação preparada opcional. */
  falaInstrucao: (id: string, contexto: string, dia: string, agora: string) =>
    call<import("./falas").FalaInstrucaoResultado>("falas_instrucao_rodar", {
      id,
      contexto,
      dia,
      agora,
    }),
  /** Síntese cruzada de briefing (manhã, fim do dia ou balanço semanal) sem ferramentas, com até 4 ações preparadas. */
  falaBriefing: (
    modo: import("./falas").BriefingModo,
    contexto: string,
    dia: string,
    agora: string,
  ) =>
    call<import("./falas").BriefingSinteseResultado>(
      "falas_briefing_sintetizar",
      {
        modo,
        contexto,
        dia,
        agora,
      },
    ),
  /** Para só a leitura da fala (voice::voice_stop_fala); não cancela a ferramenta do chat. A fala fechada ou a vista trocada usam isto. */
  pararFala: () => call<boolean>("voice_stop_fala"),
  boot: () => call<BootInfo>("boot"),
  vitalsRead: (top: boolean) => call<VitalsReading>("vitals_read", { top }),
  captureBegin: () => call<void>("capture_begin"),
  captureCancel: (path: string) => call<boolean>("capture_cancel", { path }),
  captureCopy: (path: string) => call<boolean>("capture_copy", { path }),
  capturePaste: (path: string) => call<boolean>("capture_paste", { path }),
  /** "Copiar texto da tela": o recorte do Windows, lido offline; a ilha ouve `ocr-result`. */
  ocrBegin: () => call<void>("ocr_begin"),
  ocrCopy: (text: string) => call<boolean>("ocr_copy", { text }),
  /** The system's languages as the webview sees them, for Rust's own texts (i18n.rs). */
  setSystemLanguages: (languages: string[]) =>
    call<void>("set_system_languages", { languages }),

  saveSettings: async (settings: Settings): Promise<void> => {
    if (!IS_TAURI) return;
    await invoke<void>("save_settings", { settings });
  },
  /** The island follows the pointer from where it was grabbed (window-logical px)… */
  islandDragStart: (grabX: number, grabY: number) =>
    call<void>("island_drag_start", { grabX, grabY }),
  /** …until it is let go: it sticks to the nearest edge (saved in `islandCorner`). */
  islandDragEnd: () => call<void>("island_drag_end"),
  /** The edge the island touches now (then `island-dock` says when it changes). */
  islandDock: () => call<unknown>("island_dock"),

  /** Shrink the window down to the invisible wake strip (hidden) or back to full. */
  /** Folds the window to `width`×`height` (the closed island) or grows it back to the panel. */
  setCollapsed: (collapsed: boolean, width?: number, height?: number) =>
    call<void>("set_collapsed", {
      collapsed,
      width: width ?? null,
      height: height ?? null,
    }),
  setFullscreenPending: (pending: boolean) =>
    call<void>("fullscreen_set_pending", { pending }),

  /**
   * Pushes the island shape in window coordinates. Rust flips click-through from
   * its own cursor poll, so the flag is never a frame behind a click.
   */
  setIslandRect: (x: number, y: number, width: number, height: number) =>
    call<void>("set_island_rect", { x, y, width, height }),
  /** The "⋯" menu opened or closed: the window grows by `room` px under the island (px lógicos, 0 fecha). */
  setIslandMenuRoom: (room: number) =>
    call<void>("set_island_menu_room", { room }),

  /** Give the window keyboard focus (chat field) and take it away again. */
  focusWindow: (focused: boolean) => call<void>("focus_window", { focused }),

  reposition: () => call<void>("reposition"),
  fitZoom: (dpr: number) => call<boolean>("fit_zoom", { dpr }),

  /** Displays the island can be pinned to: `key` is what `settings.screen` stores. */
  listMonitors: () => call<{ key: string; label: string }[]>("list_monitors"),

  gitStatus: (path: string) => call<GitStatus>("git_status", { path }),
  gitDiff: (path: string) => call<GitDiff>("git_diff", { path }),

  openUrl: (url: string) => call<void>("open_url", { url }),
  /** Opens the configured GitLab instance (or gitlab.com) without exposing its URL to the page. */
  openGitLab: () => call<void>("open_gitlab"),
  /** Opens a GitLab link only when it belongs to the configured instance. */
  openGitLabUrl: (url: string) => call<void>("open_gitlab_url", { url }),
  /** Opens the configured Gitea instance without exposing its URL to the page. */
  openGitea: () => call<void>("open_gitea"),
  /** Opens a Gitea link only if it belongs to the configured instance. */
  openGiteaUrl: (url: string) => call<void>("open_gitea_url", { url }),

  /** Which of these sounds have a file of the user's own in the sounds folder. */
  customSounds: (names: readonly string[]) =>
    call<string[]>("custom_sounds", { names }),
  /** The user's file for one sound, as raw bytes. */
  customSound: (name: string) => call<ArrayBuffer>("custom_sound", { name }),
  revealSoundsFolder: () => call<void>("reveal_sounds_folder"),
  /** Tells the island to read the sounds folder again ("sounds-changed"). */
  reloadSounds: () => call<void>("reload_sounds"),

  /** "Open terminal" → opens the folder in VS Code when `code` is on PATH. */
  openInVSCode: (path: string | null) =>
    call<boolean>("open_in_vscode", { path }),

  /**
   * "Open terminal": the window the session runs in when Rust found it
   * (Windows; Linux on X11 and KDE Plasma), else the folder in VS Code.
   */
  openSession: (sessionId: string | null, path: string | null) =>
    call<boolean>("open_session", { sessionId, path }),

  /** Resume the clicked local Codex session; the synthetic app only records the chosen fixture. */
  openCodexSession: async (sessionId: string): Promise<boolean> => {
    if (IS_SYNTHETIC) {
      const synthetic = window as unknown as {
        __synthetic?: { openCodexSession?: (id: string) => void };
      };
      synthetic.__synthetic?.openCodexSession?.(sessionId);
      return true;
    }
    return (await call<boolean>("open_codex_session", { sessionId })) ?? false;
  },

  /** The Claude desktop app, for the Claude Desktop pill (Windows only). */
  openClaudeDesktop: () => call<boolean>("open_claude_desktop"),

  /** The local agents which can start a terminal session. */
  launchAgents: async (): Promise<LaunchAgentStatus[]> => {
    if (IS_SYNTHETIC)
      return (["claude", "codex", "antigravity", "hermes"] as const).map(
        (agent) => ({ agent, available: true }),
      );
    return (await call<LaunchAgentStatus[]>("launch_agents")) ?? [];
  },

  /** Starts the chosen local CLI; the synthetic app records no process launch. */
  launchSession: async (
    folder: string,
    prompt: string,
    agent: LaunchAgent,
    planOnly = false,
  ): Promise<LaunchResult> => {
    if (IS_SYNTHETIC) return { ok: false, error: "synthetic" };
    const args: {
      folder: string;
      prompt: string;
      agent: LaunchAgent;
      planOnly?: boolean;
    } = { folder, prompt, agent };
    if (planOnly) args.planOnly = true;
    return (
      (await call<LaunchResult>("launch_session", args)) ?? {
        ok: false,
        error: "terminalStartFailed",
      }
    );
  },

  /** A copy of the session folders for the code-delegation tool: only these are projects it may open (J11). */
  delegateProjects: async (projects: string[]): Promise<void> => {
    if (IS_SYNTHETIC) return;
    await call<void>("delegar_projetos_sincronizar", { projetos: projects });
  },

  /** The system's folder picker, `start` open in it; null when cancelled. */
  pickFolder: (start: string | null) =>
    call<string | null>("pick_folder", { start }),

  /**
   * A file dropped on a session: its window comes forward and the paths are
   * pasted into it. "pasted", "copied" (on the clipboard only) or "failed".
   */
  dropIntoSession: (sessionId: string, path: string | null, paths: string[]) =>
    call<"pasted" | "copied" | "failed">("drop_into_session", {
      sessionId,
      path,
      paths,
    }),

  /** The diff card's ↗: an existing file, in VS Code; never launched by its type. */
  openFileInVSCode: (path: string) =>
    call<boolean>("open_file_in_vscode", { path }),

  /** Botão ↗ do notch aberto: traz à frente ou abre o app/sessão em foco. */
  openFocusTarget: (
    pillId: string,
    sessionId: string | null,
    path: string | null,
  ) => call<boolean>("open_focus_target", { pillId, sessionId, path }),

  openSettingsWindow: (page?: string) =>
    call<void>("open_settings_window", page ? { page } : undefined),
  takePendingHubPage: () => call<string | null>("take_pending_hub_page"),

  openHubPalette: () => call<void>("open_hub_palette"),

  triggerShortcut: (
    action: "openMeuDia" | "clipboardHistory" | "openPalette" | "openChat",
  ) => call<void>("trigger_shortcut", { action }),

  /** Abre o chat do Lumen com um rascunho pré-preenchido no campo (nunca envia sozinho). */
  openChatWithPrompt: (prompt: string) =>
    callOrThrow<void>("open_chat_with_prompt", { prompt }),

  /** Writes to %LOCALAPPDATA%\Coucou\coucou.log, next to the Rust lines. */
  log: (message: string) => call<void>("log_line", { message }),

  // ── Claude Code hooks ─────────────────────────────────────────────────────
  hooksStatus: () => call<HookStatus>("hooks_status"),
  /** Pill ID → whether that agent's hooks reach Coucou (read-only, Mac #183). */
  agentHooksStatus: () => call<Record<string, boolean>>("agent_hooks_status"),
  /** Diff to show before anything is written. `install: false` previews removal. */
  hooksPreview: (install: boolean) =>
    callOrThrow<HookPreview>("hooks_preview", { install }),
  /**
   * Writes ~/.claude/settings.json — only ever after an explicit click, and only
   * when the file still matches the preview the user looked at.
   */
  hooksApply: (install: boolean, fingerprint: string) =>
    callOrThrow<string>("hooks_apply", { install, fingerprint }),

  // ── Other agents (Gemini CLI, Codex, Cursor…) ─────────────────────────────
  agentHooksList: () => call<AgentHookStatus[]>("agent_hooks_list"),
  /** Diff to show before anything is written. `install: false` previews removal. */
  agentHooksPreview: (agent: string, install: boolean) =>
    callOrThrow<AgentHookPlan>("agent_hooks_preview", { agent, install }),
  /**
   * Writes the agent's config — only ever after an explicit click, and only when
   * it still matches the preview the user looked at. Returns the backups taken.
   */
  agentHooksApply: (agent: string, install: boolean, fingerprint: string) =>
    callOrThrow<string>("agent_hooks_apply", { agent, install, fingerprint }),
  /** Settings → Agents → Antigravity → Approve commands from the notch, and whether its hooks can wait. */
  agyApprovalsStatus: () => call<AgyApprovalsStatus>("agy_approvals_status"),
  /** Off by default; only from the switch in Settings. */
  agyApprovalsSetEnabled: (enabled: boolean) =>
    callOrThrow<AgyApprovalsStatus>("agy_approvals_set_enabled", { enabled }),
  // ── Antigravity accounts run by T3 Code (agy_t3.rs) ───────────────────────────
  /** Read from disk each time the page opens. Never fails: no T3 means no accounts. */
  agyT3Accounts: async () =>
    (await call<AgyT3Account[]>("agy_t3_accounts")) ?? [],
  /** Diff to show before anything is written. `install: false` previews removal. */
  agyT3Preview: (folder: string, install: boolean) =>
    callOrThrow<AgentHookPlan>("agy_t3_preview", { folder, install }),
  /** Only ever after an explicit click, with the fingerprint of the preview shown. Returns the backups taken. */
  agyT3Apply: (folder: string, install: boolean, fingerprint: string) =>
    callOrThrow<string>("agy_t3_apply", { folder, install, fingerprint }),
  // ── Orca: its install, whether it runs, and its terminals (orca.rs) ──────────
  /** Never fails: a missing or closed Orca reports fewer things. */
  orcaState: () => call<OrcaState>("orca_state"),
  /** Moves focus to the terminal's tab in Orca. Nothing is sent to the terminal. */
  orcaFocusTerminal: (handle: string) =>
    callOrThrow<void>("orca_focus_terminal", { handle }),
  // ── Plan usage: the status line relay, installed apart from the hooks ──────
  /** Diff of the status line change. `install: false` previews taking the relay out. */
  statusLinePreview: (install: boolean) =>
    callOrThrow<HookPreview>("status_line_preview", { install }),
  /** Same rules as hooksApply: an explicit click, and only for the diff that was shown. */
  statusLineApply: (install: boolean, fingerprint: string) =>
    callOrThrow<string>("status_line_apply", { install, fingerprint }),
  /**
   * Asks the Codex CLI (`codex app-server`) for its plan limits, as Codex's
   * /status does. The raw `account/rateLimits/read` result, or null when Codex
   * is missing, not signed in or slow (15 s).
   */
  codexPlanUsage: () => call<unknown>("codex_plan_usage"),
  /**
   * Asks the Antigravity CLI (`agy /usage`) for its 5-hour and weekly limits.
   * The groups of buckets, or null when agy is missing, too old, signed out or slow (30 s).
   */
  agyPlanUsage: () => call<unknown>("agy_plan_usage"),
  /** Lightweight sidebar badge counts for the Hub window (only five optional positive ints). */
  hubSidebarCounts: (todayIso?: string) =>
    call<HubSidebarCounts>(
      "hub_sidebar_counts",
      todayIso ? { todayIso } : undefined,
    ),
  /** Local Codex token counts only; no prompt text or estimated cost. */
  agentUsageRead: async (): Promise<AgentUsageSnapshot | null> => {
    if (IS_SYNTHETIC) return syntheticAgentUsage();
    return call<AgentUsageSnapshot>("agent_usage_read");
  },
  /** As cotas do OpenUsage (roteador local, só leitura), lidas quando a aba Agentes abre; sem resposta, "indisponível". */
  openusageCotas: async (): Promise<CotasOpenUsage> => {
    if (IS_SYNTHETIC) return { estado: "ausente", contas: [] };
    return (
      (await call<CotasOpenUsage>("openusage_cotas")) ?? {
        estado: "indisponivel",
        contas: [],
      }
    );
  },

  approvalDecision: (
    requestId: string,
    decision: "allow" | "always" | "deny",
  ) => call<void>("approval_decision", { requestId, decision }),
  /** A generic Windows toast is offered only for an accepted hidden-island permission. */
  permissionToast: (
    requestId: string,
    sessionId: string,
    agentId: string,
    wasHidden: boolean,
  ) =>
    call<boolean>("permission_toast_show", {
      requestId,
      sessionId,
      agentId,
      wasHidden,
    }),
  /** Windows toast for quota threshold alerts (50/40/30/20/10% remaining). */
  planAlertToast: (
    provider: string,
    windowKey: string,
    title: string,
    body: string,
  ) =>
    call<boolean>("plan_alert_toast_show", {
      provider,
      windowKey,
      title,
      body,
    }),
  /** "The card is up" — until this lands the relay only waits a moment. */
  approvalAck: (requestId: string) => call<void>("approval_ack", { requestId }),
  /** Answers a question Claude Code asked: question text → chosen label. */
  approvalAnswer: (
    requestId: string,
    answers: Record<string, string | string[]>,
  ) => call<void>("approval_answer", { requestId, answers }),

  /** "Nobody can act on this" — Claude Code asks in the terminal right away. */
  approvalDecline: (requestId: string) =>
    call<void>("approval_decline", { requestId }),

  // ── Phone link (Coucou for Android) ───────────────────────────────────────
  phoneLinkStatus: () => call<PhoneLinkStatus>("phone_link_status"),
  /** Only ever from the switch in Settings. Throws with the reason if it cannot start. */
  phoneLinkSetEnabled: (enabled: boolean) =>
    callOrThrow<PhoneLinkStatus>("phone_link_set_enabled", { enabled }),
  phoneLinkPairing: () => callOrThrow<PhoneLinkPairing>("phone_link_pairing"),
  /** A new code: the phone that had the old one is disconnected. */
  phoneLinkNewPairing: () =>
    callOrThrow<PhoneLinkPairing>("phone_link_new_pairing"),
  phoneDetailsStatus: () => call<PhoneDetailsStatus>("phone_details_status"),
  /** Off by default; only from the switch in Settings. Phones are reconnected so they learn about it. */
  phoneDetailsSetEnabled: (enabled: boolean) =>
    callOrThrow<PhoneDetailsStatus>("phone_details_set_enabled", { enabled }),
  phoneAnswersStatus: () => call<PhoneAnswersStatus>("phone_answers_status"),
  /** Off by default; only from the switch in Settings. Phones are reconnected so they learn about it. */
  phoneAnswersSetEnabled: (enabled: boolean) =>
    callOrThrow<PhoneAnswersStatus>("phone_answers_set_enabled", { enabled }),
  phoneDiffsStatus: () => call<PhoneDiffsStatus>("phone_diffs_status"),
  /** Off by default; only from the switch in Settings. Phones are reconnected so they learn about it. */
  phoneDiffsSetEnabled: (enabled: boolean) =>
    callOrThrow<PhoneDiffsStatus>("phone_diffs_set_enabled", { enabled }),
  /** The answer to a phone's request for a file's diff (the "phone-link-getdiff" event); `conn` says which phone. */
  phoneLinkSendDiff: (conn: number, diff: PhoneLinkDiff) =>
    call<void>("phone_link_send_diff", { conn, diff }),
  phoneServicesStatus: () => call<PhoneServicesStatus>("phone_services_status"),
  /** None by default; only from the ticks in Settings. Phones are reconnected so they learn about it. */
  phoneServicesSet: (services: string[]) =>
    callOrThrow<PhoneServicesStatus>("phone_services_set", { services }),
  phoneLinkPublishServices: (services: PhoneLinkService[]) =>
    call<void>("phone_link_publish_services", { services }),
  phoneRelayStatus: () => call<PhoneRelayStatus>("phone_relay_status"),
  /** Off by default; needs a valid wss:// address and a stored access key. */
  phoneRelaySet: (enabled: boolean, url: string) =>
    callOrThrow<PhoneRelayStatus>("phone_relay_set", { enabled, url }),
  /** Write-only: stored in the OS keystore, never sent back. An empty value clears it. */
  phoneRelaySetAccess: (access: string) =>
    callOrThrow<PhoneRelayStatus>("phone_relay_set_access", { access }),
  phoneUsageStatus: () => call<PhoneUsageStatus>("phone_usage_status"),
  /** Off by default; only from the switch in Settings. Phones are reconnected so they learn about it. */
  phoneUsageSetEnabled: (enabled: boolean) =>
    callOrThrow<PhoneUsageStatus>("phone_usage_set_enabled", { enabled }),
  phoneLinkPublishUsage: (usage: PhoneLinkUsage) =>
    call<void>("phone_link_publish_usage", { usage }),
  phoneRecapStatus: () => call<PhoneRecapStatus>("phone_recap_status"),
  phoneRecapSetEnabled: (enabled: boolean) =>
    callOrThrow<PhoneRecapStatus>("phone_recap_set_enabled", { enabled }),
  phoneLinkPublishRecap: (recap: PhoneLinkRecap | null) =>
    call<void>("phone_link_publish_recap", { recap: recap ?? {} }),
  phoneChatStatus: () => call<PhoneChatStatus>("phone_chat_status"),
  /** Off by default; only from the switch in Settings. Phones are reconnected so they learn about it. */
  phoneChatSetEnabled: (enabled: boolean) =>
    callOrThrow<PhoneChatStatus>("phone_chat_set_enabled", { enabled }),
  phoneChatSetModels: (models: string[]) =>
    callOrThrow<PhoneChatStatus>("phone_chat_set_models", { models }),
  phoneLinkPublish: (
    sessions: PhoneLinkSession[],
    approval: PhoneLinkApproval | null,
  ) => call<void>("phone_link_publish", { sessions, approval }),
  phoneLinkPublishQuestion: (question: PhoneLinkQuestion | null) =>
    call<void>("phone_link_publish_question", { question }),
  /** What Mochi wears ("auto" or an outfit), for phones that asked for it. */
  phoneLinkPublishPrefs: (outfit: string) =>
    call<void>("phone_link_publish_prefs", { outfit }),

  // ── Chat, files, secrets ──────────────────────────────────────────────────
  /** One chat turn. The API key and any file bytes never leave Rust. */
  chatSend: (
    query: string,
    context: ChatContext | null,
    mail = false,
    anexo: ChatAttachmentRef | null = null,
  ) =>
    callOrThrow<{ text: string; threadId?: string }>("chat_send", {
      query,
      context,
      mail,
      anexo,
    }),
  /** J10.8: as tarefas e notas recentes que podem ir anexadas ao chat. */
  chatAttachables: () => call<ChatAttachable[]>("chat_anexaveis"),
  chatRewind: (keepMessages: number) =>
    call<void>("chat_rewind", { keepMessages }),
  chatThreadsState: () => call<ChatThreadState>("chat_threads_state"),
  chatThreadsList: () => callOrThrow<ChatThreadSummary[]>("chat_threads_list"),
  chatThreadsSearch: (query: string) =>
    callOrThrow<ChatThreadSummary[]>("chat_threads_search", { query }),
  chatThreadLoad: (id: string) =>
    callOrThrow<ChatLoadedThread>("chat_thread_load", { id }),
  chatThreadCreate: () => call<ChatThreadState>("chat_thread_create"),
  chatThreadRename: (id: string, title: string) =>
    callOrThrow<ChatThreadSummary>("chat_thread_rename", { id, title }),
  chatThreadDelete: (id: string) =>
    callOrThrow<ChatDeleteThreadResult>("chat_thread_delete", { id }),
  /**
   * The models a provider offers, for the picker in the chat view. Rust asks
   * the provider only when it has a key (or a server address).
   */
  chatModels: (provider: string) =>
    callOrThrow<ModelInfo[]>("chat_models", { provider }),
  /** Sign in with ChatGPT; the webview receives only account summaries, never credentials. */
  chatGptStatus: () => callOrThrow<ChatGptAccountStatus>("chatgpt_status"),
  chatGptSignIn: (profileId?: string) =>
    callOrThrow<ChatGptAccountStatus>("chatgpt_sign_in", {
      profileId: profileId ?? null,
    }),
  chatGptActivate: (profileId: string) =>
    callOrThrow<ChatGptAccountStatus>("chatgpt_activate", { profileId }),
  chatGptSignOut: (profileId: string) =>
    callOrThrow<ChatGptSignOutResult>("chatgpt_sign_out", { profileId }),
  claudeApiModels: () => callOrThrow<ModelInfo[]>("claude_api_models"),
  /** Settings → Local models → Connect: does the server answer, and with which models? */
  /** The custom server's key, bound to the address it is entered for. */
  localSetKey: (url: string, key: string) =>
    callOrThrow<void>("local_set_key", { url, key }),

  localConnect: (provider: "ollama" | "lmstudio" | "custom", url: string) =>
    callOrThrow<LocalServer>("local_connect", { provider, url }),
  /** Copies a dropped file into the inbox. */
  ingestFile: (path: string) =>
    callOrThrow<DroppedFile>("ingest_file", { path }),
  /** Opens a draft in classic Outlook with a file from Coucou's inbox. */
  mailDraft: (path: string) => callOrThrow<void>("mail_draft", { path }),
  /** Only ever tells you whether a key exists — never its value. */
  secretPresent: (key: string) => call<boolean>("secret_present", { key }),
  /** Whether Claude can answer: the API key, or else the user's own Claude Code. */
  claudeReady: () => call<boolean>("claude_ready"),
  /** Settings → Chat → Your AI subscriptions: each switch and whether its tool is installed. */
  subscriptionStatus: () => call<SubscriptionStatus[]>("subscription_status"),
  /** Moves a switch; returns the rows as they are now. */
  subscriptionSet: (provider: string, on: boolean) =>
    call<SubscriptionStatus[]>("subscription_set", { provider, on }),
  /** Open a terminal running the provider's sign-in command (e.g. `codex login`, `agy`). */
  subscriptionSignIn: (provider: string) =>
    callOrThrow<void>("subscription_sign_in", { provider }),
  /** Diff of switching Gemini / Antigravity between Google OAuth and an API key. */
  geminiAuthPreview: (oauth: boolean) =>
    callOrThrow<AgentHookPlan>("gemini_auth_preview", { oauth }),
  /** Writes it — only after an explicit click on the preview. Returns the backups taken. */
  geminiAuthApply: (oauth: boolean, fingerprint: string) =>
    callOrThrow<string>("gemini_auth_apply", { oauth, fingerprint }),
  /** Whether a provider can answer with this key: Claude Code stands in for a missing Anthropic one. */
  keyReady: (key: string) =>
    key === "anthropic-api-key"
      ? call<boolean>("claude_ready")
      : call<boolean>("secret_present", { key }),
  secretSet: (key: string, value: string) =>
    callOrThrow<void>("secret_set", { key, value }),
  secretClear: (key: string) => callOrThrow<void>("secret_clear", { key }),

  // ── Integrations ──────────────────────────────────────────────────────────
  refreshIntegration: (id: string) => call<void>("refresh_integration", { id }),
  /** The GitHub card is on screen: refetch that part if it is stale. */
  githubRefresh: (section: "pulse" | "activity") =>
    call<void>("github_refresh", { section }),

  /** Tray → Pause. Stops the integration pollers, not just the island. */
  setPaused: (paused: boolean) => call<void>("set_paused", { paused }),

  /** Hub → Ajudantes → "Rodar agora": dispara uma rodada imediata dos ajudantes em segundo plano. */
  ajudantesRodarAgora: () => callOrThrow<void>("ajudantes_rodar_agora"),

  // ── Global shortcuts ──────────────────────────────────────────────────────
  /** How each global shortcut went when Rust last registered them. */
  shortcutsStatus: () => call<ShortcutsReport>("shortcuts_status"),
  /** Lets go of every global shortcut while Settings records a new one. */
  shortcutsSuspend: (suspended: boolean) =>
    call<void>("shortcuts_suspend", { suspended }),

  // ── Weekly recap ──────────────────────────────────────────────────────────
  /** Turns and decisions from `since` (Unix seconds) on, plus the recap prefs. */
  recapHistory: (since: number) =>
    call<RecapHistory>("recap_history", { since: Math.floor(since) }),
  recapPrefs: () => call<RecapPrefs>("recap_prefs"),
  recapSetEnabled: (enabled: boolean) =>
    call<void>("recap_set_enabled", { enabled }),
  recapSetHideProjects: (hide: boolean) =>
    call<void>("recap_set_hide_projects", { hide }),
  /** `week` is the Monday (YYYY-MM-DD) the recap opened on its own for. */
  recapMarkShown: (week: string) => call<void>("recap_mark_shown", { week }),
  recapClear: () => callOrThrow<void>("recap_clear"),
  /** Writes the PNG (a data URL) into Pictures or Downloads; returns its path. */
  recapSavePng: (data: string, week: string) =>
    callOrThrow<string>("recap_save_png", { data, week }),
  /** Opens the folder of the image saved last. */
  recapRevealSaved: () => call<void>("recap_reveal_saved"),

  // ── Mochi on the desktop (src-tauri/src/desktop.rs) ───────────────────────
  desktopInfo: () => call<DesktopInfo>("desktop_mochi_info"),
  /** Dragged out of the island: (x, y) is the pointer in island-window coordinates. */
  desktopPickUp: (x: number, y: number) =>
    call<boolean>("desktop_mochi_pick_up", { x, y }),
  /** Linux: the pointer moved during that drag (Windows carries him from Rust). */
  desktopCarry: (x: number, y: number) =>
    call<void>("desktop_mochi_carry", { x, y }),
  desktopCarryEnd: (x: number, y: number) =>
    call<void>("desktop_mochi_carry_end", { x, y }),
  /** A drag started on the desktop Mochi; resolves to his top-left corner. */
  desktopDragBegin: () =>
    call<[number, number] | null>("desktop_mochi_drag_begin"),
  /** From the island to his spot. False: no spot on any connected display.
   *  `anywhere`: the first-visit corner then, rather than staying home. */
  desktopFlyOut: (anywhere = false) =>
    call<boolean>("desktop_mochi_fly_out", { anywhere }),
  /** To the island, then hidden. `forget`: he lives in the island again. */
  desktopFlyHome: (forget: boolean) =>
    call<boolean>("desktop_mochi_fly_home", { forget }),
  /** Asleep, the cursor poll stops. */
  desktopSetAsleep: (asleep: boolean) =>
    call<void>("desktop_mochi_set_asleep", { asleep }),
  /** Keyboard / single-pointer step or corner move for the desktop companion. */
  desktopMoveStep: (dx: number, dy: number, corner?: string) =>
    call<[number, number] | null>("desktop_mochi_move_step", {
      dx,
      dy,
      corner: corner ?? null,
    }),
  /** Expands or restores the desktop companion window bounds for its action popover. */
  desktopSetPopoverOpen: (open: boolean) =>
    call<{
      companionX: number;
      companionY: number;
      popoverSide: "left" | "right";
    } | null>("desktop_mochi_set_popover_open", { open }),

  // ── Spotify (src-tauri/src/spotify.rs) ────────────────────────────────────
  /** Reads the player again (the card came on screen) and reports it. */
  spotifyRefresh: () => call<SpotifyState | null>("spotify_refresh"),
  /** True when Spotify took it. `value`: seconds for seek, 0/1 for shuffle and repeat, 0…100 for volume. */
  spotifyControl: (action: SpotifyAction, value?: number) =>
    call<boolean>("spotify_control", { action, value: value ?? null }),
  /** Brings Spotify forward or starts it; without it, its download page. */
  spotifyOpen: () => call<boolean>("spotify_open"),
  /** The "Note an idea" shortcut: starts the one-voice note, or stops it. */
  noteIdea: () => call<void>("notes_idea"),
  voiceCommand: () => call<void>("voice_command"),
  /** Whether there is a Spotify to launch (Settings). */
  spotifyInstalled: () => call<boolean>("spotify_installed"),

  // ── Avisos do Windows (src-tauri/src/avisos_windows) ──────────────────────
  /** A lista da ilha, pedida uma vez ao começar (depois vem o evento "avisos-windows"). Só a ilha. */
  avisosWindowsIsland: () => call<AvisosIslandView>("avisos_windows_island"),
  /** As escolhas e os apps, para os Ajustes. */
  avisosWindowsSettings: () =>
    call<AvisosSettingsView>("avisos_windows_settings"),
  /** O botão "Permitir": o Windows pergunta (ou, se já negou, abre a página de privacidade). */
  avisosWindowsRequestAccess: () =>
    callOrThrow<void>("avisos_windows_request_access"),
  avisosWindowsOpenPrivacy: () => call<void>("avisos_windows_open_privacy"),
  avisosWindowsSetOptions: (enabled: boolean, skipCovered: boolean) =>
    callOrThrow<void>("avisos_windows_set_options", { enabled, skipCovered }),
  avisosWindowsSetApp: (app: string, on: boolean) =>
    callOrThrow<void>("avisos_windows_set_app", { app, on }),
  /** O "x" de um aviso; id vazio limpa todos. */
  avisosWindowsDismiss: (id: string) =>
    call<void>("avisos_windows_dismiss", { id }),
  /** "Copiar código": só no clique. */
  avisosWindowsCopy: (text: string) =>
    call<boolean>("avisos_windows_copy", { text }),
  /** Tela bloqueada, apresentação, tela cheia ou "não perturbe", na hora em que se pergunta. */
  quietState: () => call<EstadoSilencio>("avisos_quiet_state"),
  /** O silêncio do dono (J6: 22h às 7h por padrão) vale agora? `null` quando não deu para perguntar. */
  proativoEmSilencio: () => call<boolean>("proativo_em_silencio"),
  /** AP03: situação da observação supervisionada e desde quando. Nunca o que foi lido. */
  proativoObservacao: () =>
    call<{ situacao: "observando" | "pausada" | "encerrada"; desdeMs: number }>(
      "proativo_observacao",
    ),
  /** AP03: o clique do indicador da ilha. Encerra a observação e toda leitura contextual. */
  proativoObservacaoEncerrar: () =>
    call<{ situacao: "observando" | "pausada" | "encerrada"; desdeMs: number }>(
      "proativo_observacao_encerrar",
    ),
  /** AP03: revalida o clique em "Abrir pauta" no backend antes de abrir a agenda do Hub. */
  proativoObservacaoAbrirPauta: async (ofertaId: string): Promise<void> => {
    if (!IS_TAURI) return;
    await invoke<void>("proativo_observacao_abrir_pauta", { ofertaId });
  },
  /** Registra um resultado opaco (nunca texto livre) no registro local do Rust. */
  proativoRegistrar: (
    alertType: string,
    outcome: "mostrou" | "clicou" | "dispensou" | "pulou" | "calou" | "adiou",
    targetHash?: string | null,
    snoozeMs?: number | null,
  ) =>
    call<void>("proativo_registrar", {
      alertType,
      outcome,
      targetHash: targetHash ?? null,
      ...(snoozeMs != null ? { snoozeMs } : {}),
    }),
  /** Lista promessas em aberto (WhatsApp e e-mail) sem trechos de conversa, acessível à ilha e ao Hub. */
  proativoOpenPromisesSummary: (showNames = false) =>
    call<OpenPromiseSummary[]>("proativo_open_promises_summary", {
      showNames,
    }),
  /** Confere a política adaptativa antes de abrir uma fala e se há aviso único de pausa automática. */
  proativoPodeAvisar: (alertType: string, targetHash?: string | null) =>
    call<{ allowed: boolean; resumeNotice: boolean; muted?: boolean }>(
      "proativo_pode_avisar",
      {
        alertType,
        ...(targetHash != null ? { targetHash } : {}),
      },
    ),
  /** Lista regras ativas (manuais e aprendidas) para Ajustes → Ilha. */
  proativoRegras: () =>
    call<
      {
        id: string;
        kind: "mute" | "backoff" | "autoPause" | "snooze";
        alertType?: string;
        untilMs?: number;
        description: string;
      }[]
    >("proativo_regras"),
  /** Resumo local dos últimos 7 dias por tipo de alerta (somente leitura, sem PII). */
  proativoOutcomeSummary7d: () =>
    call<{
      fromDay: string;
      toDay: string;
      totals: {
        mostrou: number;
        clicou: number;
        dispensou: number;
        adiou: number;
        pulou: number;
        calou: number;
      };
      byType: Record<
        string,
        {
          mostrou: number;
          clicou: number;
          dispensou: number;
          adiou: number;
          pulou: number;
          calou: number;
        }
      >;
    }>("proativo_outcome_summary_7d"),
  /** Apaga uma regra ativa em Ajustes e devolve a lista atualizada. */
  proativoApagarRegra: (id: string) =>
    call<
      {
        id: string;
        kind: "mute" | "backoff" | "autoPause" | "snooze";
        alertType?: string;
        untilMs?: number;
        description: string;
      }[]
    >("proativo_apagar_regra", { id }),
  /** Encerra a pausa automática global e restaura os avisos proativos. */
  proativoReligar: () => call<unknown>("proativo_religar"),
  /** O resumo/bom-dia já foi entregue neste dia (`aaaa-mm-dd`) pelo broker Rust? */
  proativoBriefingEntregue: (day: string) =>
    call<boolean>("proativo_briefing_entregue", { day }),
  /** Registra no broker Rust que o bom-dia foi exibido neste dia (`aaaa-mm-dd`). */
  proativoMarcarBriefing: (day: string) =>
    call<void>("proativo_marcar_briefing", { day }),
  /** Confirma ao broker Rust se o aviso `proativo-aviso` foi exibido, silenciado ou suprimido. */
  proativoConfirmarEntrega: (
    deliveryId: string,
    status: "displayed" | "suppressed" | "muted",
  ) => call<void>("proativo_confirmar_entrega", { deliveryId, status }),
  // ── Player de música de qualquer app (src-tauri/src/music.rs) ──────────────
  /** Lê a sessão atual de novo (o cartão apareceu) e avisa. */
  musicRefresh: () => call<MusicState | null>("music_refresh"),
  /** `seek`: segundos. True quando o player aceitou. */
  musicControl: (
    action: "playPause" | "next" | "previous" | "seek",
    value?: number,
  ) => call<boolean>("music_control", { action, value: value ?? null }),
  /** A letra sincronizada (disco ou LRCLIB). Só com "Mostrar letra" ligado; sem isso, nada vai à rede. */
  musicLyrics: (
    artist: string,
    title: string,
    album: string,
    duration: number,
  ) =>
    call<{ lines: LyricLine[] } | null>("music_lyrics", {
      artist,
      title,
      album,
      duration,
    }),

  // ── Perfis por app (src-tauri/src/app_profiles.rs) ─────────────────────────
  /** Os apps com janela aberta e os que passaram pela frente há pouco, para escolher com cliques. */
  appProfilesCandidates: () =>
    call<{ exe: string; name: string }[]>("app_profiles_candidates"),

  // ── WhatsApp (src-tauri/src/whatsapp) ─────────────────────────────────────
  /** The island's copy, asked once at start (then the "whatsapp" event). Island only. */
  whatsappIsland: () => call<WaIslandView>("whatsapp_island"),
  /** A conversation opened in the card: its latest messages, the receipt if Settings says so. */
  whatsappOpen: (chat: string) => call<void>("whatsapp_open", { chat }),
  whatsappMarkAllRead: () => callOrThrow<void>("whatsapp_mark_all_read"),
  whatsappClose: (chat: string) => call<void>("whatsapp_close", { chat }),
  /** The card's ↗: WhatsApp Desktop at the open conversation, or WhatsApp Web without it. */
  whatsappOpenApp: () => call<boolean>("whatsapp_open_app"),
  /** Enter or the send button only. True once the gateway took it. */
  whatsappSend: (chat: string, text: string) =>
    call<boolean>("whatsapp_send", { chat, text }),
  /** A chat id, or (Settings) a phone number. */
  whatsappIgnore: (chat: string) => call<void>("whatsapp_ignore", { chat }),
  whatsappUnignore: (chat: string) => call<void>("whatsapp_unignore", { chat }),
  /** As conversas silenciadas, com o nome para mostrar (só id e nome). */
  whatsappIgnored: () =>
    call<{ id: string; name: string }[]>("whatsapp_ignored"),
  /** Silêncio do WhatsApp inteiro até `until` (ms Unix): 0 desliga; SILENCE_FOREVER é "até reativar". */
  whatsappSetSilence: (until: number) =>
    call<void>("whatsapp_set_silence", { until }),
  /** Settings only, from here down. */
  whatsappSettings: () => call<WaSettingsView>("whatsapp_settings"),
  whatsappSetOptions: (
    enabled: boolean,
    muteGroups: boolean,
    markReadOnOpen: boolean,
  ) =>
    callOrThrow<void>("whatsapp_set_options", {
      enabled,
      muteGroups,
      markReadOnOpen,
    }),
  /** `credential`: null keeps the stored one, "" removes it. */
  whatsappSaveGateway: (g: {
    gateway: "gowa" | "openwa" | "orbit";
    url: string;
    credential: string | null;
    port: number;
    autoStart: boolean;
    gowaPath: string;
  }) => callOrThrow<void>("whatsapp_save_gateway", g),
  whatsappTest: () => callOrThrow<WaTestResult>("whatsapp_test"),
  /** "Install WhatsApp" / "Update": GOWA from its GitHub releases, on this click only. */
  whatsappInstall: () => call<void>("whatsapp_install"),

  // ── WhatsApp pessoal, só leitura (src-tauri/src/whatsapp/pessoal.rs) ──────
  pessoalSettings: () => callOrThrow<PessoalView>("pessoal_settings"),
  pessoalSave: (v: {
    enabled: boolean;
    autoStart: boolean;
    bridgePath: string;
    port: number;
    approvalPort: number;
  }) => callOrThrow<void>("pessoal_save", v),
  /** Liga ou desliga a leitura de um grupo (desligado, a cópia dele é apagada). */
  pessoalSetGroup: (chat: string, on: boolean) =>
    callOrThrow<void>("pessoal_set_group", { chat, on }),
  /** "Não ler esta conversa" (a cópia dela é apagada) e o contrário. */
  pessoalSetNoRead: (chat: string, on: boolean) =>
    callOrThrow<void>("pessoal_set_no_read", { chat, on }),
  pessoalEraseAll: () => callOrThrow<void>("pessoal_erase_all"),
  pessoalTest: () => callOrThrow<PessoalLink>("pessoal_test"),
  /** O QR para vincular o número pessoal, já desenhado; null sem ponte no ar ou com aparelho vinculado. */
  pessoalQr: () => call<PessoalQr | null>("pessoal_qr"),

  // ── Chat "Mensagem para você mesmo" (src-tauri/src/chat_proprio/mod.rs) ──
  chatProprioSettings: () => call<ChatProprioView>("chat_proprio_settings"),
  chatProprioSetEnabled: (enabled: boolean) =>
    callOrThrow<ChatProprioView>("chat_proprio_set_enabled", { enabled }),
  /** O PIN só é criado aqui (PC). Vai ao Rust e nunca volta. */
  chatProprioSetPin: (pinText: string) =>
    callOrThrow<ChatProprioView>("chat_proprio_set_pin", { pinText }),
  chatProprioClearPin: () =>
    callOrThrow<ChatProprioView>("chat_proprio_clear_pin"),
  chatProprioUnlock: () => callOrThrow<ChatProprioView>("chat_proprio_unlock"),

  // ── New versions (src-tauri/src/update.rs) ────────────────────────────────
  updateStatus: () => call<UpdateStatus>("update_status"),
  /** The island's question or Settings' toggle: may Coucou look at GitHub on its own? */
  updateSetConsent: (allowed: boolean) =>
    callOrThrow<void>("update_set_consent", { allowed }),
  /** "Check now": one look at GitHub, the toggle on or off. */
  updateCheck: () => callOrThrow<UpdateStatus>("update_check"),
  /** The island opened the card Rust offered ("ask" or "announce"). */
  updateShown: (kind: "ask" | "announce") =>
    call<void>("update_shown", { kind }),
  /** Settings → Install X: opens the island's update card. */
  updateShow: () => call<void>("update_show"),
  updateLater: () => call<void>("update_later"),
  /** Blue Mochi in the tray while a new version waits (tray.rs). */
  trayUpdateHint: (on: boolean) => call<void>("tray_update_hint", { on }),
  updateDismiss: () => call<void>("update_dismiss"),
  /** "Update now" (Windows): download, check the SHA-256, run the installer, quit. */
  updateInstall: () => call<void>("update_install"),
  /** The release's page on github.com. */
  updateOpenPage: () => call<void>("update_open_page"),
};

/** Tarefas locais do Lumen (src-tauri/src/tasks). */
export const TasksBridge = {
  state: () => call<TasksSnapshot>("tasks_state"),
  stateOrThrow: () => callOrThrow<TasksSnapshot>("tasks_state"),
  proposeFromText: (text: string) =>
    callOrThrow<TodoProposal>("tasks_propose_from_text", { text }),
  voiceStart: () => callOrThrow<void>("tasks_voice_start"),
  voiceStop: () => callOrThrow<TodoProposal>("tasks_voice_stop"),
  voiceCancel: () => call<void>("tasks_voice_cancel"),
  confirmProposal: (input: ConfirmProposalInput) =>
    callOrThrow<TodoItem>("tasks_confirm_proposal", { input }),
  update: (input: UpdateTaskInput) =>
    callOrThrow<TodoItem>("tasks_update", { input }),
  toggleDone: (id: string, done?: boolean) =>
    callOrThrow<ToggleDoneOutcome>("tasks_toggle_done", {
      id,
      done: done ?? null,
    }),
  snooze: (id: string, minutes?: number) =>
    callOrThrow<TodoItem>("tasks_snooze", { id, minutes: minutes ?? null }),
  delete: (id: string) => callOrThrow<TodoItem>("tasks_delete", { id }),
  restore: (id: string) => callOrThrow<TodoItem>("tasks_restore", { id }),
  bulkReschedule: (entries: BulkRescheduleEntry[]) =>
    callOrThrow<TodoItem[]>("tasks_bulk_reschedule", { entries }),
  bulkDelete: (ids: string[]) =>
    callOrThrow<TodoItem[]>("tasks_bulk_delete", { ids }),
  bulkRestore: (ids: string[]) =>
    callOrThrow<TodoItem[]>("tasks_bulk_restore", { ids }),
  undoComplete: (id: string, spawnedOccurrenceId?: string | null) =>
    callOrThrow<UndoCompleteOutcome>("tasks_undo_complete", {
      id,
      spawnedOccurrenceId: spawnedOccurrenceId ?? null,
    }),
  addSubtask: (taskId: string, text: string) =>
    callOrThrow<TodoItem>("tasks_add_subtask", { taskId, text }),
  toggleSubtask: (taskId: string, subtaskId: string) =>
    callOrThrow<TodoItem>("tasks_toggle_subtask", { taskId, subtaskId }),
  removeSubtask: (taskId: string, subtaskId: string) =>
    callOrThrow<TodoItem>("tasks_remove_subtask", { taskId, subtaskId }),
  saveShortcutSettings: (settings: TodoShortcutSettings) =>
    callOrThrow<TodoShortcutSettings>("tasks_save_shortcut_settings", {
      settings,
    }),
  openPage: (taskId?: string | null) =>
    call<void>("tasks_open_page", { taskId: taskId ?? null }),
  previewReminder: (id: string) =>
    callOrThrow<void>("tasks_preview_reminder", { id }),
  syncNow: () => callOrThrow<TasksSnapshot>("tasks_sync_now"),
  resolveConflict: (conflictId: string, choice: "local" | "remote") =>
    callOrThrow<TasksSnapshot>("tasks_resolve_conflict", {
      conflictId,
      choice,
    }),
};

export type SpotifyAction =
  | "playPause"
  | "next"
  | "previous"
  | "seek"
  | "shuffle"
  | "repeat"
  | "volume";

export type ShortcutStatus =
  | "active"
  | "off"
  | "inUse"
  | "duplicate"
  | "invalid"
  | "typesCharacter"
  | "unsupported"
  | "notPorted";

export interface ShortcutsReport {
  actions: {
    id: string;
    status: ShortcutStatus;
    typed?: string;
  }[];
  /** Reason no global shortcuts could be registered, when blocked. */
  blocked: string | null;
}

/** How the desktop Mochi's window works here (platform::DesktopMode). */
export type DesktopMode = "poll" | "window" | "layer" | "off";

export interface DesktopInfo {
  mode: DesktopMode;
  /** He was on the desktop when the app last quit. */
  onDesktop: boolean;
}

/** Broadcasts an event to all open windows. Never throws. */
export async function emitEvent(event: string, payload?: unknown) {
  if (!IS_TAURI) return;
  try {
    await emit(event, payload);
  } catch (err) {
    console.error(`[coucou] emit ${event} failed`, err);
  }
}

/** An event for one window only (island ⇄ desktop Mochi). Never throws. */
export async function emitToWindow(
  label: string,
  event: string,
  payload?: unknown,
) {
  if (!IS_TAURI) return;
  try {
    await emitTo(label, event, payload);
  } catch (err) {
    console.error(`[coucou] emit ${event} failed`, err);
  }
}

export interface IntegrationUpdate {
  id: string;
  data: Record<string, unknown>;
  error: string | null;
  event: { success: boolean; label: string; detail: string | null } | null;
}

/** J10.8: o que vai ao Rust é só o tipo e o id; o conteúdo é lido lá. */
export interface ChatAttachmentRef {
  tipo: "tarefa" | "nota";
  id: string;
}

export interface ChatPlainTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ChatThreadSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  lastProvider: string;
  preview: string;
  messageCount: number;
}

export interface ChatThreadState {
  activeThreadId: string | null;
  turns: ChatPlainTurn[];
  ephemeral: boolean;
  notice: string | null;
}

export interface ChatLoadedThread {
  id: string;
  title: string;
  lastProvider: string;
  turns: ChatPlainTurn[];
}

export interface ChatDeleteThreadResult {
  deleted: boolean;
  clearedActive: boolean;
}

export interface ChatAttachable extends ChatAttachmentRef {
  titulo: string;
  /** Passa do limite de 4.000 caracteres e será cortado. */
  cortado: boolean;
}

export type ChatContext =
  | { kind: "file"; name: string; path: string }
  | { kind: "capture"; name: string; path: string }
  | { kind: "window"; appName: string; title: string; url?: string };

export interface ModelInfo {
  id: string;
  label: string;
}

/** One row of Settings → Chat → Your AI subscriptions (cli_relay.rs `Status`). */
export interface SubscriptionStatus {
  provider: string;
  /** The terminal tool that answers, or would once installed. */
  tool: string;
  installed: boolean;
  on: boolean;
  /** What to type once in a terminal to sign in. */
  signIn: string;
  installUrl: string;
  subscriptionOnly: boolean;
  signedIn: boolean;
  authMode: string | null;
}

export interface LocalServer {
  /** The address as it is stored. */
  url: string;
  models: string[];
  /** The address is this machine. */
  loopback: boolean;
}

export interface DroppedFile {
  name: string;
  path: string;
  size: number;
}

export interface HookStatus {
  installed: boolean;
  /** Coucou's status line relay (plan usage) is the status line in settings.json. */
  planRelayInstalled: boolean;
  settingsPath: string;
  hookPath: string;
  hookReady: boolean;
  relayError?: string | null;
}

/** One agent other than Claude Code, as agents.rs reports it. */
export interface AgyApprovalsStatus {
  enabled: boolean;
  /** Coucou's PreToolUse hook can wait for a click (120 s); older hooks (10 s) must be installed again. */
  hooksReady: boolean;
}

/** A live Orca terminal, as orca.rs reads it from `orca terminal list`. */
export interface OrcaTerminal {
  handle: string;
  title: string;
  connected: boolean;
}

export interface OrcaState {
  installed: boolean;
  running: boolean;
  terminals: OrcaTerminal[];
}

/** An Antigravity account T3 Code runs, as agy_t3.rs finds it. */
export interface AgyT3Account {
  /** The account's folder under T3 (a hash); what the other calls take. */
  folder: string;
  name: string;
  installed: boolean;
  /** The hooks.json Coucou writes. */
  path: string;
}

export interface AgentHookStatus {
  /** The `--agent` name; its pill is `agent_<id>`. */
  id: string;
  name: string;
  installed: boolean;
  /** The file (or files, one per line) Coucou writes. */
  path: string;
  hookReady: boolean;
  /** The island can allow or deny this agent's permission requests. */
  approvals: boolean;
  /** What to do once it is written. */
  note: string;
}

export interface AgentHookPlan {
  diff: string;
  /** Where each existing file is copied first, one per line; "" when none. */
  backup: string;
  path: string;
  fingerprint: string;
}

export interface McpAgentStatus {
  id: string;
  name: string;
  path: string;
  cliFound: boolean;
  registered: boolean;
  commandMatches: boolean;
}

export interface HookPreview {
  diff: string;
  backup: string;
  settingsPath: string;
  /** Hand back to hooksApply so only the reviewed diff is ever written. */
  fingerprint: string;
}

/** Same as `call`, but surfaces the error so the UI can show what went wrong. */
export async function callOrThrow<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (!IS_TAURI) throw new Error("not running inside Coucou");
  return invoke<T>(cmd, args);
}

export type BridgeEvent =
  | { name: "cursor"; payload: { x: number; y: number } }
  | { name: "tray"; payload: string }
  | { name: "hook"; payload: Record<string, unknown> }
  | { name: "screen-changed"; payload: null }
  | { name: "system-wake"; payload: number }
  | { name: "network-online"; payload: null }
  | { name: "clima-changed"; payload: null }
  | { name: "agenda-changed"; payload: null };

export interface DragDropPayload {
  type: "enter" | "over" | "drop" | "leave";
  paths?: string[];
  /** Where the pointer is, in physical pixels of the webview (Tauri's own drag events, Linux). */
  position?: { x: number; y: number };
}

interface WebView2Bridge {
  postMessageWithAdditionalObjects(
    message: unknown,
    objects: ArrayLike<unknown>,
  ): void;
}

/**
 * Files dragged onto the island. Only reaches us when the window takes the mouse.
 *
 * On Windows WebView2 takes the drop itself, as in Edge — Tauri's drop handling
 * never sees drags from the classic Explorer folder view (see
 * src-tauri/src/webview_drop.rs). Enter/over/leave come straight from the page;
 * the drop hands the File objects to Rust, which answers with their real paths
 * as a `file-drag` event. Elsewhere (Linux) Tauri's own drag events still do it.
 */
export async function onDragDrop(handler: (e: DragDropPayload) => void) {
  if (!IS_TAURI) return () => {};
  const webview = (
    window as unknown as { chrome?: { webview?: WebView2Bridge } }
  ).chrome?.webview;
  if (!webview) {
    return getCurrentWebview().onDragDropEvent((event) => {
      handler(event.payload as DragDropPayload);
    });
  }
  const hasFiles = (e: DragEvent) =>
    e.dataTransfer?.types.includes("Files") ?? false;
  // dragenter/dragleave fire for every element crossed; only the outermost pair counts.
  let depth = 0;

  const onEnter = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (depth++ === 0) handler({ type: "enter" });
  };
  const onOver = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    // Without this WebView2 refuses the drop — or navigates to the file.
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    handler({ type: "over" });
  };
  const onLeave = (e: DragEvent) => {
    if (!hasFiles(e) || depth === 0) return;
    if (--depth === 0) handler({ type: "leave" });
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    depth = 0;
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) {
      handler({ type: "drop", paths: [] });
      return;
    }
    webview.postMessageWithAdditionalObjects("coucou-file-drop", files);
  };

  window.addEventListener("dragenter", onEnter);
  window.addEventListener("dragover", onOver);
  window.addEventListener("dragleave", onLeave);
  window.addEventListener("drop", onDrop);
  const unlisten = await listen<DragDropPayload>("file-drag", (e) =>
    handler(e.payload),
  );
  return () => {
    window.removeEventListener("dragenter", onEnter);
    window.removeEventListener("dragover", onOver);
    window.removeEventListener("dragleave", onLeave);
    window.removeEventListener("drop", onDrop);
    unlisten();
  };
}

export async function onEvent<T>(name: string, handler: (payload: T) => void) {
  if (!IS_TAURI) return () => {};
  return listen<T>(name, (e) => handler(e.payload));
}

export interface GoogleStatus {
  configured: boolean;
  clientIdPreview: string | null;
  hasClientSecret: boolean;
  connected: boolean;
  email: string | null;
  displayName: string | null;
  scopes: string[];
  driveFolder: string;
  weeklyBackupEnabled: boolean;
  lastBackupAt: string | null;
  lastBackupAtMs: number | null;
  lastRestoreAt: string | null;
  lastBackupError: string | null;
}

export interface GoogleBackupStatus {
  driveFolder: string;
  fileId: string;
  createdAt: string;
  createdAtMs: number;
  sha256: string;
  notesCount: number;
  tasksIncluded: boolean;
}

export interface GoogleRestoreSummary {
  backupCreatedAt: string;
  sha256: string;
  tasksRestored: boolean;
  notesRestored: number;
  personasRestored: boolean;
  settingsRestored: boolean;
  safetySnapshot: string;
}

export interface GoogleCalendarEvent {
  id: string;
  summary: string;
  description: string | null;
  location: string | null;
  start: string;
  end: string;
  allDay: boolean;
  htmlLink: string | null;
  status: string | null;
  timeZone?: string | null;
}

export type GoogleAgendaState =
  | "not_connected"
  | "reconnect"
  | "offline"
  | "empty"
  | "ready";

export interface GoogleAgendaSnapshot {
  state: GoogleAgendaState;
  accountEmail: string | null;
  calendarId: string;
  calendarName: string;
  stale: boolean;
  events: GoogleCalendarEvent[];
  message: string | null;
}

export interface GoogleCreateEventInput {
  taskId: string;
  confirmed: boolean;
  overrideDate?: string | null;
  overrideTime?: string | null;
  durationMinutes?: number | null;
  description?: string | null;
}

export const GoogleBridge = {
  status: () => callOrThrow<GoogleStatus>("google_status"),
  saveClientConfig: (rawInput: string, clientSecret?: string | null) =>
    callOrThrow<GoogleStatus>("google_save_client_config", {
      rawInput,
      clientSecret: clientSecret ?? null,
    }),
  clearClientConfig: () =>
    callOrThrow<GoogleStatus>("google_clear_client_config"),
  signIn: () => callOrThrow<GoogleStatus>("google_sign_in"),
  signOut: () => callOrThrow<GoogleStatus>("google_sign_out"),
  setWeeklyBackup: (enabled: boolean) =>
    callOrThrow<GoogleStatus>("google_set_weekly_backup", { enabled }),
  backupNow: () => callOrThrow<GoogleBackupStatus>("google_backup_now"),
  restoreBackup: () =>
    callOrThrow<GoogleRestoreSummary>("google_restore_backup"),
  agendaSnapshot: (opts?: { timeMin?: string; timeMax?: string }) =>
    callOrThrow<GoogleAgendaSnapshot>("google_agenda_snapshot", {
      timeMin: opts?.timeMin ?? null,
      timeMax: opts?.timeMax ?? null,
    }),
  createEventFromTask: (input: GoogleCreateEventInput) => {
    if (!input.confirmed) {
      return Promise.reject(
        new Error(
          "A criação de evento no Google Calendar exige confirmação explícita.",
        ),
      );
    }
    return callOrThrow<GoogleCalendarEvent>(
      "google_calendar_create_from_task",
      { input },
    );
  },
};

export type MochiRiskLevel = "low" | "medium" | "high";

export type MochiAuditDecision =
  | "autoLow"
  | "allowedOnce"
  | "allowedAlways"
  | "alreadyAlwaysAllowed"
  | "semAprovacao"
  | "denied"
  | "timedOut"
  | "blockedPaused"
  | "blockedFailClosed"
  | "cancelled"
  | "rejected";

export type MochiAuditResult = "success" | "failed" | "blocked" | "cancelled";

export interface MochiAuditEntry {
  timestampMs: number;
  isoTime: string;
  toolId: string;
  risk: MochiRiskLevel;
  decision: MochiAuditDecision;
  result: MochiAuditResult;
  summary: string;
}

export interface MochiPermissionStatus {
  healthy: boolean;
  failClosedReason: string | null;
  alwaysAllow: string[];
}

export interface MochiPendingQuestion {
  id: string;
  text: string;
  options: string[];
  fields: {
    id: string;
    rotulo: string;
    tipo: "escolha_unica" | "escolha_multipla" | "numero" | "data" | "texto";
    obrigatorio?: boolean;
    opcoes?: string[];
    min?: number | null;
    max?: number | null;
    minData?: string | null;
    maxData?: string | null;
  }[];
  askedAtMs: number;
}

export interface MochiQueuedMessage {
  id: number;
  text: string;
}

/** Núcleo local do assistente Mochi (src-tauri/src/mochi). */
export const MochiBridge = {
  auditList: (limit?: number) =>
    call<MochiAuditEntry[]>("mochi_audit_list", { limit: limit ?? null }),
  auditClear: () => callOrThrow<void>("mochi_audit_clear"),
  permissionsStatus: () =>
    call<MochiPermissionStatus>("mochi_permissions_status"),
  permissionsRevoke: (toolId: string) =>
    callOrThrow<boolean>("mochi_permissions_revoke", { toolId }),
  permissionsResetDefault: () =>
    callOrThrow<void>("mochi_permissions_reset_default"),
  cancelExecution: () => call<boolean>("mochi_cancel_execution"),
  pendingQuestions: () =>
    call<MochiPendingQuestion[]>("mochi_pending_questions"),
  answerQuestion: (
    questionId: string,
    answer: string | Record<string, unknown>,
  ) =>
    callOrThrow<{ text: string }>("mochi_answer_question", {
      questionId,
      answer,
    }),
  cancelQuestion: (questionId: string) =>
    call<boolean>("mochi_cancel_question", { questionId }),
  enqueueMessage: (text: string) =>
    call<MochiQueuedMessage | null>("mochi_enqueue_message", { text }),
  removeQueuedMessage: (id: number) =>
    call<boolean>("mochi_remove_queued_message", { id }),
  interruptRun: (id?: number | null) =>
    call<MochiQueuedMessage | null>("mochi_interrupt_run", { id: id ?? null }),
  mcpStatus: () => call<McpAgentStatus[]>("mochi_mcp_status"),
  mcpPreview: (agent: string, install: boolean) =>
    callOrThrow<AgentHookPlan>("mochi_mcp_preview", { agent, install }),
  mcpApply: (agent: string, install: boolean, fingerprint: string) =>
    callOrThrow<string>("mochi_mcp_apply", { agent, install, fingerprint }),
};

export interface NanobotMessage {
  id: string;
  role: "user" | "assistant" | string;
  content: string;
  ts: number;
}

export interface NanobotProviderStatus {
  id: string;
  cliName: string;
  label: string;
  kind: "oauth" | "api_key" | "local";
  defaultModel: string;
  defaultApiBase: string;
  apiBase: string;
  requiresApiBase: boolean;
  configured: boolean;
}

export interface NanobotStatus {
  nanobotInstalled: boolean;
  ollamaReachable: boolean;
  usesLocalOllama: boolean;
  provider: string;
  model: string;
  apiBase: string;
  configPath: string;
  running: boolean;
  busy: boolean;
  ephemeral: boolean;
  error: string | null;
  providers: NanobotProviderStatus[];
}

export interface NanobotStatePayload {
  status: NanobotStatus;
  messages: NanobotMessage[];
  delegations?: NanobotDelegationEvent[];
}

export interface NanobotSendAck {
  userMessage: NanobotMessage;
  assistantMessageId: string;
}

export interface NanobotToolCallEvent {
  toolCallId: string;
  title: string | null;
  status: string | null;
  kind: string | null;
}

export type NanobotDelegationStatus =
  | "pending"
  | "working"
  | "started"
  | "failed"
  | "denied"
  | "timed_out"
  | "cancelled"
  | "paused";

export type NanobotDelegationAction = "abrir" | "instrucao" | "encerrar";

export interface NanobotDelegationEvent {
  propostaId: string;
  requestId: string;
  agente: string;
  rotulo: string;
  pasta: string;
  tarefa: string;
  status: NanobotDelegationStatus;
  error: string | null;
  sessaoId?: string;
  acao?: NanobotDelegationAction;
  permissoes?: string | null;
}

export interface NanobotStreamEvent {
  kind:
    | "start"
    | "delta"
    | "done"
    | "error"
    | "note"
    | "tool_call"
    | "tool_call_update"
    | "delegation_status";
  messageId: string | null;
  text: string | null;
  stopReason: string | null;
  error: string | null;
  toolCall?: NanobotToolCallEvent | null;
  delegation?: NanobotDelegationEvent | null;
}

export const NanobotBridge = {
  state: () => callOrThrow<NanobotStatePayload>("nanobot_state"),
  send: (text: string) => callOrThrow<NanobotSendAck>("nanobot_send", { text }),
  stop: () => callOrThrow<void>("nanobot_stop"),
  clear: () => callOrThrow<void>("nanobot_clear"),
  setModel: (
    provider: string,
    model: string,
    apiBase: string | null,
    apiKey: string | null = null,
  ) =>
    callOrThrow<NanobotStatus>("nanobot_set_model", {
      provider,
      model,
      apiBase,
      apiKey,
    }),
  saveKey: (provider: string, apiKey: string) =>
    callOrThrow<NanobotStatus>("nanobot_save_key", { provider, apiKey }),
  deleteKey: (provider: string) =>
    callOrThrow<NanobotStatus>("nanobot_delete_key", { provider }),
  login: (provider: string, model: string | null) =>
    callOrThrow<NanobotStatus>("nanobot_login", { provider, model }),
  approvalDecision: (requestId: string, decision: "allow" | "deny") =>
    callOrThrow<boolean>("approval_decision", { requestId, decision }),
};

export type {
  OpenQuicklinkResult,
  Quicklink,
  QuicklinkKind,
  SaveQuicklinkInput,
} from "./quicklinks";

export const QuicklinksBridge = {
  list: async (): Promise<import("./quicklinks").Quicklink[]> =>
    (await call<import("./quicklinks").Quicklink[]>("list_quicklinks")) ?? [],
  save: (input: import("./quicklinks").SaveQuicklinkInput) =>
    callOrThrow<import("./quicklinks").Quicklink>("save_quicklink", { input }),
  delete: (id: string) => callOrThrow<boolean>("delete_quicklink", { id }),
  open: (id: string, query?: string | null) =>
    callOrThrow<import("./quicklinks").OpenQuicklinkResult>("open_quicklink", {
      id,
      query: query ?? null,
    }),
};
