// Entry point: boot the bridge, wire the island, start the greeting.

import "./style.css";
import { Bridge, IS_TAURI, onEvent } from "./core/bridge";
import { ensureLiveRegions } from "./core/live-region";
import { Sound } from "./core/sound";
import {
  ISLAND_ZOOM_MIN,
  MOCHI_RUN_FAILED_PHASE,
  State,
  clampIslandZoom,
  stepIslandZoom,
  type MochiDeferredOutcomePayload,
  type MochiQueuedMessage,
  type MochiRunStatePayload,
  type Settings,
} from "./core/state";
import { createWheelZoomAccumulator, createZoomChecker } from "./core/zoom";
import { Island } from "./island/island";
import { IlhaInfo } from "./core/ilha-info";
import { registerHookHandlers } from "./island/hooks";
import { registerPhoneLink } from "./island/phone-link";
import {
  registerIntegrationHandlers,
  refreshConfigured,
} from "./island/integrations";
import { registerShortcutHandlers } from "./island/shortcuts";
import { registerVoiceHandlers } from "./island/voice";
import { applySpotify, registerSpotifyHandlers } from "./island/spotify";
import { applyMusic, registerMusicHandlers } from "./island/music";
import { PLAYER_ID } from "./core/music";
import { registerCoucoudoro } from "./island/coucoudoro";
import { registerWhatsAppHandlers } from "./island/whatsapp";
import { registerAtencaoHandlers, silencioAgora } from "./island/atencao";
import { registerAvisosWindowsHandlers } from "./island/avisos-windows";
import { iniciarConfirmacaoProativo } from "./island/proativo-confirmacao";
import { MUSIC_IDS } from "./core/spotify";
import type { TaskReminderPayload } from "./core/tasks";
import type { PlanProvider } from "./core/plan-alerts";
import type { IslandNotice } from "./core/avisos";
import { registerPlanAlertSink, startPlanAlertPolling } from "./views/usage";
import { Updates } from "./island/update";
import {
  PRODUCT_NAME,
  onLanguageChange,
  resolveLanguage,
  setLanguage,
  systemLanguages,
  t,
} from "./i18n/i18n";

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

const loadRecap = cached(() => import("./recap/recap"));
const loadWhatsNew = cached(() => import("./whats-new/controller"));
const loadBomDia = cached(() => import("./core/bom-dia"));
const loadFalas = cached(() => import("./core/falas"));

/** Keeps the Island window title in sync with the active UI language. */
function updateTitle() {
  document.title = `${t("Island")} - ${PRODUCT_NAME}`;
}

/** Shows the language Settings asks for ("" = the system's, when Coucou has it). */
function applyLanguage() {
  setLanguage(resolveLanguage(State.settings.language, systemLanguages()));
}

async function main() {
  const root = document.getElementById("root");
  if (!root) return;
  ensureLiveRegions();

  void Sound.preload();

  // Before the island exists: its canvases size their bitmaps from the pixel
  // ratio once, so the zoom correction has to land first. If zoom was adjusted,
  // wait until the ratio updates (or up to 500ms) so nothing is sized against
  // the stale value.
  const dprBefore = window.devicePixelRatio || 1;
  const zoomChanged = await Bridge.fitZoom(dprBefore);
  if (zoomChanged) {
    for (let i = 0; i < 20 && window.devicePixelRatio === dprBefore; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  const island = new Island(root);
  // The dev previews (dev/*.html) drive the island from the console.
  if (import.meta.env.DEV)
    Object.assign(window, { __island: island, __state: State });

  const boot = await Bridge.boot();
  if (boot) {
    State.settings = { ...State.settings, ...boot.settings };
  }
  // Restaura a última conversa salva no armazenamento cifrado local (ou aviso de modo efêmero).
  const threadState = await Bridge.chatThreadsState();
  if (threadState) {
    State.setChatThread(
      threadState.activeThreadId ?? null,
      (threadState.turns ?? []).map((turn, idx) => ({
        id: idx + 1,
        role: turn.role === "user" ? "user" : "assistant",
        content: turn.content,
      })),
      threadState.notice ?? null,
    );
  }
  // A language change redraws the island in place: the texts given as tl(…)
  // relabel themselves (views/dom.ts) and the views redraw the rest on this
  // sync. Nothing is rebuilt, so tasks, steps and the chat stay as they are.
  onLanguageChange(() => {
    updateTitle();
    State.notify();
  });
  applyLanguage();
  updateTitle();
  // Rust shows the tray and its errors in the same language as the webview.
  void Bridge.setSystemLanguages(systemLanguages());
  island.applySettings();
  State.loadIntegrationTasks();
  if (boot && !boot.cursorPoll) island.followPageCursor();
  await island.desktop.init();

  await onEvent<{ x: number; y: number }>("cursor", ({ x, y }) =>
    island.onCursor(x, y),
  );
  await onEvent<boolean>("pointer-inside", (inside) =>
    island.setPointerInside(inside),
  );
  await onEvent<null>("closed-hover", () => island.wakeFromClosed());
  await onEvent<unknown>("island-dock", (dock) => island.setDock(dock));
  island.setDock(await Bridge.islandDock());

  /** Pause has to reach Rust too, or the pollers keep calling out. */
  const setPaused = (on: boolean) => {
    if (State.paused === on) return;
    State.paused = on;
    void Bridge.setPaused(on);
  };

  await onEvent<string>("tray", (what) => {
    switch (what) {
      case "settings":
        setPaused(false);
        void Bridge.openSettingsWindow();
        break;
      case "open":
        setPaused(false);
        island.alert(State.defaultView());
        break;
      case "meu-dia":
        setPaused(false);
        void island.openPainelAt("dia");
        island.takeKeyboard();
        break;
      case "recap":
        setPaused(false);
        void loadRecap().then(({ Recap }) => Recap.open(island));
        break;
      case "wardrobe":
        setPaused(false);
        island.alert("wardrobe");
        break;
      // "Update Coucou to X…", only in the menu while a new version is out.
      case "update":
        setPaused(false);
        Updates.show();
        break;
      case "pause":
        setPaused(!State.paused);
        if (State.paused) island.fsm.forceHidden();
        else island.reveal(true);
        break;
    }
  });

  const checkZoom = createZoomChecker({
    getDpr: () => window.devicePixelRatio || 1,
    fitZoom: (dpr) => Bridge.fitZoom(dpr),
    onSettled: () => island.syncZoom(),
  });

  const applyIslandZoom = (nextZoom: number) => {
    const clamped = clampIslandZoom(nextZoom);
    if (Math.abs(clampIslandZoom(State.settings.islandZoom) - clamped) < 1e-6) {
      return;
    }
    State.settings.islandZoom = clamped;
    void Bridge.saveSettings(State.settings).then(() => {
      void checkZoom();
      island.syncZoom();
      void island.refreshPainelSize();
    });
  };

  await onEvent<null>("screen-changed", async () => {
    await checkZoom();
    void Bridge.reposition();
    void island.refreshPainelSize();
    island.ensureRunning();
  });

  await onEvent<number>("system-wake", () => {
    void IlhaInfo.onSystemWake();
  });

  await onEvent<null>("network-online", () => {
    void IlhaInfo.onSystemWake();
  });

  await onEvent<null>("clima-changed", () => {
    void IlhaInfo.onWeatherChanged();
  });

  await onEvent<null>("agenda-changed", () => {
    void IlhaInfo.onAgendaChanged();
  });

  // A query only matches the ratio it was made for: once it changes, watch the
  // new one, or the next monitor's scale goes unnoticed and the zoom stays wrong.
  // One frame redraws Mochi at the new ratio, even while the loop is idle.
  const watchRatio = () => {
    window
      .matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
      .addEventListener?.(
        "change",
        () => {
          watchRatio();
          void checkZoom();
          island.syncZoom();
          island.ensureRunning();
        },
        { once: true },
      );
  };
  watchRatio();

  const consumeWheelZoom = createWheelZoomAccumulator();
  window.addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const step = consumeWheelZoom(e.deltaY);
      if (step === 0) return;
      applyIslandZoom(stepIslandZoom(State.settings.islandZoom, step));
    },
    { passive: false },
  );
  window.addEventListener("keydown", (e) => {
    if (!e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") {
      e.preventDefault();
      applyIslandZoom(stepIslandZoom(State.settings.islandZoom, 1));
    } else if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract") {
      e.preventDefault();
      applyIslandZoom(stepIslandZoom(State.settings.islandZoom, -1));
    } else if (e.key === "0" || e.code === "Numpad0") {
      e.preventDefault();
      applyIslandZoom(ISLAND_ZOOM_MIN);
    }
  });

  // Settings → Reload sounds: read the sounds folder again, and let them hear it.
  await onEvent<null>("sounds-changed", () => {
    void Sound.reload().then(() => Sound.play("pop"));
  });

  // The settings window writes preferences; apply them here without a restart.
  await onEvent<Settings>("settings-changed", (s) => {
    const previousMain = State.mainPillId;
    const previousZoom = clampIslandZoom(State.settings.islandZoom);
    State.settings = { ...State.settings, ...s };
    const nextZoom = clampIslandZoom(State.settings.islandZoom);
    State.settings.islandZoom = nextZoom;
    applyLanguage();
    island.applySettings();
    if (Math.abs(nextZoom - previousZoom) > 1e-6) {
      void checkZoom();
      island.syncZoom();
      void island.refreshPainelSize();
    }
    State.loadIntegrationTasks();
    // A new main tool comes to the front, as on macOS.
    if (State.mainPillId !== previousMain) State.setFocus(State.mainPillId);
    void refreshConfigured();
    void loadBomDia().then(({ Falas }) => void Falas.runChecks(island));
  });

  registerHookHandlers(island);
  let lastFullscreenPending: boolean | undefined;
  const syncFullscreenPending = () => {
    const pending = State.pendingApproval != null;
    if (pending === lastFullscreenPending) return;
    lastFullscreenPending = pending;
    void Bridge.setFullscreenPending(pending);
  };
  State.subscribe(syncFullscreenPending);
  syncFullscreenPending();
  registerPhoneLink(island);
  registerIntegrationHandlers(island);
  registerShortcutHandlers(island, () => setPaused(false));
  registerVoiceHandlers();
  registerSpotifyHandlers(island);
  registerMusicHandlers();
  registerCoucoudoro(island);
  void onEvent<boolean>("meeting", (on) => {
    State.meeting = on;
    Sound.quiet = on;
    State.notify();
  });
  registerWhatsAppHandlers(island);
  // Monday recap: app start (greeting over), an agent starting work, waking up, or leaving OS quiet.
  const checkRecap = () =>
    void loadRecap().then(({ Recap }) => Recap.check(island));
  // Bom dia, fechar o dia e checagens com IA: em série nos eventos da ilha, ao sair do silêncio e no heartbeat "falas-tick" do vigia.
  const runFalas = () =>
    void loadBomDia().then(({ Falas }) => Falas.runChecks(island));
  registerAtencaoHandlers(island, () => {
    checkRecap();
    runFalas();
  });
  registerAvisosWindowsHandlers(island);
  // New versions: Rust offers the card, the island opens it when nothing else waits.
  await Updates.register(island);
  // Rust may have read Spotify before this page listened: ask once.
  if (MUSIC_IDS.some((id) => State.settings.activeIntegrations.includes(id))) {
    void Bridge.spotifyRefresh().then((s) => s && applySpotify(island, s));
  }

  if (State.settings.activeIntegrations.includes(PLAYER_ID)) {
    void Bridge.musicRefresh().then((s) => s && applyMusic(s));
  }

  // What's new, once after an update: when the greeting is over, or a few
  // seconds in when there is no greeting (the card waits for a quiet island).
  const whatsNew = () =>
    void loadWhatsNew().then(({ WhatsNew }) => WhatsNew.launch(island));
  island.onGreetingDone = () => {
    checkRecap();
    whatsNew();
    runFalas();
  };
  window.setTimeout(whatsNew, 8000);
  window.setTimeout(runFalas, 8000);
  island.onWake = () => {
    checkRecap();
    runFalas();
  };
  await onEvent<null>("falas-tick", runFalas);
  await onEvent<null>("recap-check", checkRecap);
  await onEvent<string>("note-created", () => island.noteCreated());
  await onEvent("tasks-changed", () => void island.refreshTasks());
  // Agenda e clima na ilha: lê ao ficar visível, avisa 10 min antes, redesenha o compacto.
  // A agenda mudou: o bom dia que não coube na hora (ilha ocupada) tenta de novo.
  IlhaInfo.onChange(() => {
    island.infoChanged();
    runFalas();
  });
  IlhaInfo.headsUp = (event) => {
    void island.eventHeadsUp(event);
  };
  window.setTimeout(() => void IlhaInfo.refresh(), 3000);
  void island.refreshTasks();
  await onEvent<TaskReminderPayload>("task-reminder", (payload) =>
    island.taskReminder(payload),
  );
  await onEvent<string>("task-snoozed", () => island.taskSnoozed());
  await onEvent<string>("task-completed", () => island.taskCompleted());
  await onEvent<string>("task-dismiss", (taskId) => island.taskDismiss(taskId));
  await onEvent<"saved" | "synced" | { state?: string }>(
    "task-sync-state",
    (payload) => {
      const rawState = typeof payload === "string" ? payload : payload?.state;
      const state = rawState === "synced" ? "synced" : "saved";
      island.taskSyncState(state);
    },
  );
  await onEvent("google-backup-completed", () => island.cloudBackup());
  await onEvent<string>("google-backup-failed", (err) =>
    island.cloudBackupFailed(err),
  );
  await onEvent<{ count?: number; unread?: number }>(
    "mail-inbox-summarized",
    () => island.mailInboxSummarized(),
  );
  await onEvent<MochiRunStatePayload>("mochi-run-state", (payload) => {
    if (State.mochiInterrupting && payload.state === MOCHI_RUN_FAILED_PHASE)
      return;
    State.applyMochiRunState(payload);
  });
  await onEvent<MochiQueuedMessage[]>("mochi-queue", (items) =>
    State.applyMochiQueue(items),
  );
  await onEvent<boolean>("mochi-paused", (on) =>
    State.applyPaused(Boolean(on)),
  );
  await onEvent<MochiDeferredOutcomePayload>(
    "mochi-deferred-outcome",
    (payload) => State.applyMochiDeferredOutcome(payload),
  );
  registerPlanAlertSink((alert) => island.pushPlanAlert(alert));
  startPlanAlertPolling();
  await onEvent<PlanProvider>("plan-toast-open", (provider) => {
    if (!State.paused) island.openPlan(provider);
  });
  // J6: o aviso pró-ativo chega só como contagem; nome e texto de conversa ficam no Hub.
  await onEvent<IslandNotice>("proativo-aviso", async (notice) => {
    const { handleProativoAviso } = await loadBomDia();
    await handleProativoAviso(island, notice);
  });

  await onEvent("proativo-pausa", async () => {
    if (State.paused) return;
    const [{ Falas }, { falaAutoPausa }] = await Promise.all([
      loadBomDia(),
      loadFalas(),
    ]);
    if (!State.paused && (await silencioAgora()) === null) {
      Falas.show(island, falaAutoPausa());
    }
  });

  const unlistenConfirmacao = await iniciarConfirmacaoProativo(island);
  window.addEventListener("beforeunload", () => {
    unlistenConfirmacao();
  });

  island.launch();

  // In a plain browser there is no wake strip behind the cursor: make the whole
  // page wake the island so the visuals can be checked with `npm run dev`.
  if (!IS_TAURI) {
    document.addEventListener("click", () => Sound.resume(), { once: true });
  }
}

void main();
