import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";
import { settle, waitFor } from "./helpers.mjs";

globalThis.__LUMEN_WINDOWS__ = true;

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT", languages: ["pt-BR"] },
});
const unregisteredListeners = [];
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener(event, eventId) {
    unregisteredListeners.push({ event, eventId });
  },
};

const initialDom = installFakeDom();
document.getElementById ??= () => null;
document.addEventListener ??= () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
window.removeEventListener ??= () => {};
const sampleEl = document.createElement("div");
const FakeElementProto = Object.getPrototypeOf(sampleEl);
if (!Object.getOwnPropertyDescriptor(FakeElementProto, "isConnected")) {
  Object.defineProperty(FakeElementProto, "isConnected", {
    get() {
      let cur = this;
      while (cur) {
        if (cur === document.body) return true;
        cur = cur.parentNode;
      }
      return false;
    },
  });
}
const defaultInvoke = internals.invoke;
let responder = null;
let pageCtx = null;

internals.invoke = async (cmd, args) => {
  const res = await defaultInvoke(cmd, args);
  if (cmd !== "plugin:event|listen" && responder) {
    return responder(cmd, args);
  }
  return res;
};

beforeEach(() => {
  calls.length = 0;
  unregisteredListeners.length = 0;
  responder = null;
  pageCtx = null;
});

afterEach(() => {
  pageCtx?.onLeave?.();
  pageCtx = null;
  runPageCleanups();
  responder = null;
  calls.length = 0;
  unregisteredListeners.length = 0;
});

const { GoogleBridge } = await import("../src/core/bridge.ts");
const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");
const { Island } = await import("../src/island/island.ts");
const { tasksPage } = await import("../src/hub/pages/tasks.ts");
const { runPageCleanups, settingsState } = await import(
  "../src/settings/context.ts"
);
const { buildIntegrationsPage } = await import(
  "../src/settings/page-integrations.ts"
);

function connectedGoogleStatus(overrides = {}) {
  return {
    configured: true,
    clientIdPreview: "12345678...usercontent.com",
    hasClientSecret: false,
    connected: true,
    email: "usuario@exemplo.test",
    displayName: "Usuário Teste",
    scopes: [
      "openid",
      "email",
      "https://www.googleapis.com/auth/drive.file",
      "https://www.googleapis.com/auth/calendar.events",
    ],
    driveFolder: "Pasta Exemplo/Lumen-PC",
    weeklyBackupEnabled: true,
    lastBackupAt: "2026-11-15T10:00:00Z",
    lastBackupAtMs: 1763200800000,
    lastRestoreAt: null,
    lastBackupError: null,
    ...overrides,
  };
}

function makeSnapshot(items) {
  return {
    items,
    shortcuts: {
      enabled_date_shortcuts: [
        "today",
        "tomorrow",
        "inThreeDays",
        "nextMonday",
      ],
      time_shortcuts_minutes: [540, 840, 1200],
      default_alert_minutes: 20,
    },
    windows_notifications_available: true,
    voice_ready: false,
    recording: false,
    quarantined_file: null,
    sync: {
      state: "synced",
      paired: true,
      device_id: "pc-test-1",
      pending_outbox: 0,
      pending_peer: null,
      last_synced_at: null,
      last_error: null,
      quarantined_count: 0,
      poison_count: 0,
      revoked: false,
      conflicts: [],
      unsynced_item_ids: [],
    },
  };
}

test("L7.3: GoogleBridge.createEventFromTask recusa enviar sem confirmed=true e só invoca quando confirmado", async () => {
  responder = async (cmd, args) => {
    if (cmd === "google_calendar_create_from_task") {
      return {
        id: "ev-1",
        summary: "Enviar proposta",
        description: null,
        location: null,
        start: "2026-11-20T14:00:00-03:00",
        end: "2026-11-20T14:30:00-03:00",
        allDay: false,
        htmlLink: null,
        status: "confirmed",
      };
    }
    return args ?? null;
  };

  await assert.rejects(
    GoogleBridge.createEventFromTask({
      taskId: "t-1",
      confirmed: false,
      overrideDate: "2026-11-20",
      overrideTime: "14:00",
    }),
    /confirmação/i,
  );
  assert.equal(sent("google_calendar_create_from_task").length, 0);

  const created = await GoogleBridge.createEventFromTask({
    taskId: "t-1",
    confirmed: true,
    overrideDate: "2026-11-20",
    overrideTime: "14:00",
    durationMinutes: 30,
  });
  assert.equal(created.id, "ev-1");
  const invoked = sent("google_calendar_create_from_task");
  assert.equal(invoked.length, 1);
  assert.equal(invoked[0].input.confirmed, true);
});

test("L7.2 e L7.3 na página Tarefas exigem confirmação dupla para restaurar backup e confirmar evento no Calendar", async () => {
  const sampleItem = {
    id: "t-cal-1",
    text: "Revisar orçamento Q4",
    due: "2026-11-20 15:00",
    due_date: "2026-11-20",
    due_time: "15:00",
    time_zone: "America/Sao_Paulo",
    alert_minutes: 15,
    priority: "high",
    subtasks: [],
    recurrence: null,
    series_id: null,
    done: false,
    created_at: "2026-11-15T09:00:00Z",
    done_at: null,
    snoozed_until: null,
    source: null,
    source_stale: false,
    version: 1,
    deleted_at: null,
  };

  responder = async (cmd) => {
    if (cmd === "tasks_state") return makeSnapshot([sampleItem]);
    if (cmd === "google_status") return connectedGoogleStatus();
    if (cmd === "google_agenda_snapshot") {
      return {
        state: "ready",
        accountEmail: "usuario@exemplo.test",
        calendarId: "primary",
        calendarName: "principal",
        stale: false,
        message: null,
        events: [
          {
            id: "ev-upcoming",
            summary: "Alinhamento semanal",
            description: null,
            location: null,
            start: "2026-11-18T10:00:00-03:00",
            end: "2026-11-18T11:00:00-03:00",
            allDay: false,
            htmlLink: null,
            status: "confirmed",
            timeZone: "America/Sao_Paulo",
          },
        ],
      };
    }
    if (cmd === "google_restore_backup") {
      return {
        backupCreatedAt: "2026-11-15T10:00:00Z",
        sha256: "abc",
        tasksRestored: true,
        notesRestored: 2,
        personasRestored: true,
        settingsRestored: true,
        safetySnapshot: "BackupRestoreSafety/pre-restore.json",
      };
    }
    if (cmd === "google_calendar_create_from_task") {
      return {
        id: "ev-created",
        summary: "Revisar orçamento Q4",
        description: null,
        location: null,
        start: "2026-11-20T15:00:00-03:00",
        end: "2026-11-20T15:30:00-03:00",
        allDay: false,
        htmlLink: null,
        status: "confirmed",
      };
    }
    return null;
  };

  const host = initialDom.root();
  pageCtx = {};
  await tasksPage(host, pageCtx);
  await waitFor(() => host.textContent.includes("Alinhamento semanal"));

  assert.ok(host.textContent.includes("Google Calendar e Backup"));
  assert.ok(host.textContent.includes("Alinhamento semanal"));
  assert.ok(host.textContent.includes("Pasta Exemplo/Lumen-PC"));

  // Restauração exige dois cliques (Restaurar backup -> Confirmar restauração)
  const restoreBtn = host
    .find("BUTTON")
    .find((b) => b.textContent === "Restaurar backup");
  assert.ok(restoreBtn);
  restoreBtn.fire("click");
  assert.equal(sent("google_restore_backup").length, 0);

  const confirmRestoreBtn = host
    .find("BUTTON")
    .find((b) => b.textContent === "Confirmar restauração");
  assert.ok(confirmRestoreBtn);
  confirmRestoreBtn.fire("click");
  await waitFor(() => sent("google_restore_backup").length === 1);
  assert.equal(sent("google_restore_backup").length, 1);

  // Abrir inspetor da tarefa e agendar no Calendar exige preview + confirmação
  const editBtn = host.querySelector(".tasks-edit-btn");
  assert.ok(editBtn);
  editBtn.fire("click");
  await waitFor(() =>
    host
      .find("BUTTON")
      .some((b) => b.textContent === "Agendar no Google Calendar"),
  );

  const scheduleCalBtn = host
    .find("BUTTON")
    .find((b) => b.textContent === "Agendar no Google Calendar");
  assert.ok(scheduleCalBtn);
  scheduleCalBtn.fire("click");
  assert.equal(sent("google_calendar_create_from_task").length, 0);
  assert.ok(host.textContent.includes("Sem convidados"));

  const confirmCalBtn = host
    .find("BUTTON")
    .find((b) => b.textContent === "Confirmar evento no Calendar");
  assert.ok(confirmCalBtn);
  confirmCalBtn.fire("click");
  await waitFor(() => sent("google_calendar_create_from_task").length === 1);

  const createdCalls = sent("google_calendar_create_from_task");
  assert.equal(createdCalls.length, 1);
  assert.equal(createdCalls[0].input.taskId, "t-cal-1");
  assert.equal(createdCalls[0].input.confirmed, true);
});

test("Island.cloudBackupFailed exibe aviso pt-BR de alerta com deduplicação e emote não-feliz", () => {
  const realRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  internals.metadata = {
    currentWindow: { label: "island" },
    currentWebview: { label: "island" },
  };
  State.settings = {
    ...DEFAULT_SETTINGS,
    mochiReactsToPc: false,
    closedIsland: "hidden",
  };
  State.mode = "hidden";

  const root = initialDom.root();
  const island = new Island(root);
  globalThis.requestAnimationFrame = realRaf;

  const emotes = [];
  let ensureCount = 0;
  island.engine.triggerEmote = (name, duration) => {
    emotes.push({ name, duration });
  };
  island.ensureRunning = () => {
    ensureCount += 1;
  };

  island.cloudBackupFailed("OAuth HTTP 401 unauthorized");
  assert.equal(emotes.length, 1);
  assert.notEqual(emotes[0].name, "happy");
  assert.equal(ensureCount, 1);
  assert.equal(island.compactNoticeQueue.alertCount, 1);

  // Segunda falha com erro bruto técnico enquanto oculta deve deduplicar na fila
  island.cloudBackupFailed("panic at google.rs:439 internal error");
  assert.equal(island.compactNoticeQueue.alertCount, 1);
  assert.equal(ensureCount, 2);

  const queued = island.compactNoticeQueue.dequeue();
  assert.ok(queued);
  assert.equal(queued.priority, "alert");
  assert.equal(queued.dedupeKey, "google-backup-failed");
  assert.equal(queued.urgent, true);
  assert.ok(
    queued.text.includes("Falha no backup automático do Google Drive."),
  );
  assert.ok(!queued.text.includes("panic at google.rs"));

  // Erro vazio usa fallback claro em pt-BR
  island.cloudBackupFailed("");
  const emptyQueued = island.compactNoticeQueue.dequeue();
  assert.ok(emptyQueued);
  assert.equal(emptyQueued.text, "Falha no backup automático do Google Drive.");
});

test("Hub Tasks reage a google-backup-failed, limpa no google-backup-completed e desinscreve no onLeave", async () => {
  let currentStatus = connectedGoogleStatus({
    lastBackupError: "HTTP 503 service unavailable",
  });
  let statusCalls = 0;

  responder = async (cmd) => {
    if (cmd === "tasks_state") return makeSnapshot([]);
    if (cmd === "google_status") {
      statusCalls += 1;
      return currentStatus;
    }
    if (cmd === "google_agenda_snapshot") {
      return {
        state: "ready",
        accountEmail: "usuario@exemplo.test",
        calendarId: "primary",
        calendarName: "principal",
        stale: false,
        message: null,
        events: [],
      };
    }
    return null;
  };

  const host = initialDom.root();
  pageCtx = {};
  await tasksPage(host, pageCtx);
  await waitFor(() =>
    host.textContent.includes(
      "Falha no último backup automático do Google Drive.",
    ),
  );
  assert.ok(!host.textContent.includes("HTTP 503"));

  // Evento google-backup-failed atualiza o banner imediatamente e recarrega status
  const beforeEventStatusCalls = statusCalls;
  currentStatus = connectedGoogleStatus({
    lastBackupError: "OAuth HTTP 401 unauthorized",
  });
  emit("google-backup-failed", "OAuth HTTP 401 unauthorized");

  await waitFor(() =>
    host.textContent.includes(
      "Não foi possível concluir o backup automático do Google Drive.",
    ),
  );
  assert.ok(host.textContent.includes("autenticação expirou"));
  assert.ok(!host.textContent.includes("OAuth HTTP 401"));
  await waitFor(() => statusCalls > beforeEventStatusCalls);

  // Evento google-backup-completed limpa erro anterior após atualizar status
  currentStatus = connectedGoogleStatus({ lastBackupError: null });
  emit("google-backup-completed", {
    driveFolder: "Pasta Exemplo/Lumen-PC",
    fileId: "file-1",
    createdAt: "2026-11-20T10:00:00Z",
    createdAtMs: 1763632800000,
    sha256: "abc",
    notesCount: 1,
    tasksIncluded: true,
    personasIncluded: true,
    settingsIncluded: true,
  });
  await waitFor(
    () =>
      !host.textContent.includes(
        "Não foi possível concluir o backup automático do Google Drive.",
      ),
  );

  // Ao sair da página, desinscreve e ignora eventos futuros
  pageCtx.onLeave();
  pageCtx = null;
  assert.ok(
    unregisteredListeners.some((l) => l.event === "google-backup-failed"),
  );
  const callsAfterLeave = statusCalls;
  const htmlAfterLeave = host.textContent;
  emit("google-backup-failed", "network offline");
  await settle();
  assert.equal(statusCalls, callsAfterLeave);
  assert.equal(host.textContent, htmlAfterLeave);
});

test.skip("Settings Integrations atualiza ao vivo em google-backup-failed/completed e limpa em pageCleanups", async () => {
  let currentStatus = connectedGoogleStatus({ lastBackupError: null });
  let statusCalls = 0;

  responder = async (cmd) => {
    if (cmd === "google_status") {
      statusCalls += 1;
      return currentStatus;
    }
    if (cmd === "google_set_weekly_backup") {
      currentStatus = { ...currentStatus, weeklyBackupEnabled: true };
      return currentStatus;
    }
    if (cmd === "secret_present") return false;
    if (cmd === "spotify_installed") return false;
    return null;
  };

  const container = initialDom.root();
  document.body.append(container);
  settingsState.root = container;
  settingsState.notchPage = "integrations";

  const build = await buildIntegrationsPage(container);
  assert.ok(build);
  container.append(...build());
  await settle();

  assert.ok(container.textContent.includes("Google (Drive e Calendar)"));
  assert.ok(!container.textContent.includes("Último erro de backup:"));

  // Simula falha de backup semanal ao vivo
  const beforeFailCalls = statusCalls;
  currentStatus = connectedGoogleStatus({
    lastBackupError: "HTTP 503 service unavailable",
  });
  emit("google-backup-failed", "HTTP 503 service unavailable");
  await waitFor(() => container.textContent.includes("Último erro de backup:"));
  assert.ok(container.textContent.includes("Verifique sua conexão"));
  assert.ok(!container.textContent.includes("HTTP 503"));
  await waitFor(() => statusCalls > beforeFailCalls);

  // Simula backup concluído ao vivo limpando o banner de erro
  currentStatus = connectedGoogleStatus({ lastBackupError: null });
  emit("google-backup-completed", {
    driveFolder: "Pasta Exemplo/Lumen-PC",
    fileId: "file-2",
    createdAt: "2026-11-21T10:00:00Z",
    createdAtMs: 1763719200000,
    sha256: "def",
    notesCount: 2,
    tasksIncluded: true,
    personasIncluded: true,
    settingsIncluded: true,
  });
  await waitFor(
    () => !container.textContent.includes("Último erro de backup:"),
  );

  // pageCleanups desinscreve os listeners e impede mutação após sair da aba
  assert.ok(settingsState.pageCleanups.length > 0);
  runPageCleanups();
  assert.ok(
    unregisteredListeners.some((l) => l.event === "google-backup-failed"),
  );
  assert.ok(
    unregisteredListeners.some((l) => l.event === "google-backup-completed"),
  );

  const callsAfterCleanup = statusCalls;
  const textAfterCleanup = container.textContent;
  emit("google-backup-failed", "OAuth HTTP 401 unauthorized");
  await settle();
  assert.equal(statusCalls, callsAfterCleanup);
  assert.equal(container.textContent, textAfterCleanup);
});
