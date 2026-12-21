// Unified proactive alert broker frontend tests:
// - Muted "conversa" and "compromisso" alerts never call pushCompactNotice or revealSilently
//   and keep the hidden Island asleep.
// - Capped (3/day) and busy-state alerts still degrade to the non-muted compact notice fallback.
// - Daily summary delivery tracked in Rust skips a duplicate morning briefing from Falas.checkBomDia.
// - Per-event meeting delivery tracked in Rust skips a duplicate heads-up from IlhaInfo.

// The Lumen flag is read once, when i18n loads: set it before anything imports the island.
globalThis.__LUMEN_WINDOWS__ = true;

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { calls, internals } from "./tauri.mjs";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT" },
});
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ ??= { unregisterListener() {} };
const dom = installFakeDom();
globalThis.HTMLElement ??= class {};
const baseCreate = document.createElement;
document.createElement = (tag) => {
  const el = baseCreate(tag);
  if (tag === "canvas") el.getContext = () => null;
  return el;
};
window.addEventListener ??= () => {};
window.removeEventListener ??= () => {};
window.dispatchEvent ??= () => true;
window.innerWidth ??= 720;
window.devicePixelRatio ??= 1;
document.addEventListener ??= () => {};
document.removeEventListener ??= () => {};
globalThis.requestAnimationFrame = () => 1;

const store = new Map();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  },
});

const { Falas, handleProativoAviso } = await import("../src/core/bom-dia.ts");
const { CALAR_MS } = await import("../src/core/falas.ts");
const { IlhaInfo } = await import("../src/core/ilha-info.ts");
const { State } = await import("../src/core/state.ts");
const { Sound } = await import("../src/core/sound.ts");
const { Island } = await import("../src/island/island.ts");

internals.metadata = {
  currentWindow: { label: "island" },
  currentWebview: { label: "island" },
};

const defaultInvoke = internals.invoke;
const DAY = "2026-12-10";
const NOW = new Date(2026, 11, 10, 9, 0);

const tarefa = (id, due_date) => ({
  id,
  text: `Tarefa ${id}`,
  done: false,
  due_date,
  due_time: null,
  priority: "normal",
  alert_minutes: 20,
  created_at: "2026-12-01T00:00:00Z",
});

let briefingDelivered = false;
let meetingDelivered = new Set();

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  calls.length = 0;
  store.clear();
  briefingDelivered = false;
  meetingDelivered = new Set();
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_em_silencio") return false;
    if (cmd === "proativo_briefing_entregue") return briefingDelivered;
    if (cmd === "proativo_marcar_briefing") {
      calls.push([cmd, args]);
      briefingDelivered = true;
      return null;
    }
    if (cmd === "proativo_compromisso_entregue") {
      return meetingDelivered.has(args?.eventId);
    }
    if (cmd === "proativo_marcar_compromisso") {
      calls.push([cmd, args]);
      if (args?.eventId) meetingDelivered.add(args.eventId);
      return null;
    }
    if (cmd === "tasks_state") return { items: [tarefa("1", DAY)] };
    if (cmd === "painel_board") return { cards: [] };
    return defaultInvoke(cmd, args);
  };
  State.mode = "hidden";
  State.view = "overview";
  State.paused = false;
  State.pendingApproval = null;
  State.quietApp = false;
  State.settings.falaBomDia = true;
  State.settings.falaBomDiaHora = 8;
  State.settings.falaCutucadas = true;
  State.settings.falaCaladas = {};
  IlhaInfo.loaded = true;
  IlhaInfo.sources = [];
  IlhaInfo.events = [];
  IlhaInfo.notified = new Set();
  IlhaInfo.headsUp = null;
});

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
  internals.invoke = defaultInvoke;
});

test("muted conversa alert never calls pushCompactNotice or revealSilently", async () => {
  State.settings.falaCaladas = { conversa: NOW.getTime() + CALAR_MS };
  const alerts = [];
  const notices = [];
  const host = {
    alert: (view) => {
      alerts.push(view);
      return true;
    },
    pushCompactNotice: (...args) => notices.push(args),
  };

  await handleProativoAviso(host, { waiting: 2, others: 0 }, NOW);
  assert.deepEqual(alerts, []);
  assert.deepEqual(notices, []);
  assert.equal(State.mode, "hidden");
});

test("muted compromisso alert in Island.eventHeadsUp never calls pushCompactNotice or revealSilently", async () => {
  mock.method(Sound, "play", () => {});
  const now = Date.now();
  State.mode = "hidden";
  State.settings.falaCaladas = { compromisso: now + CALAR_MS };
  const island = new Island(dom.root());
  const compactCalls = [];
  const revealCalls = [];
  mock.method(island, "pushCompactNotice", (...args) =>
    compactCalls.push(args),
  );
  mock.method(island, "revealSilently", () => revealCalls.push(true));

  await island.eventHeadsUp({
    id: "evt-muted",
    title: "Reunião semanal",
    startMs: now + 10 * 60_000,
    endMs: now + 40 * 60_000,
    source: "google",
    allDay: false,
    tz: null,
    link: null,
  });

  assert.deepEqual(compactCalls, []);
  assert.deepEqual(revealCalls, []);
  assert.equal(State.mode, "hidden", "hidden Island stays asleep when muted");
});

test("capped or busy-state conversa and compromisso alerts still fall back to compact notice", async () => {
  mock.method(Sound, "play", () => {});
  const notices = [];
  const host = {
    alert: () => true,
    pushCompactNotice: (...args) => notices.push(args),
  };

  // Hit the daily cap of 3 nudges for conversa.
  for (let i = 0; i < 3; i++) {
    await handleProativoAviso(host, { waiting: 1, others: 0 }, NOW);
  }
  assert.equal(notices.length, 0, "first 3 open full speech cards");

  // 4th nudge is capped (not muted) -> falls back to compact notice.
  await handleProativoAviso(host, { waiting: 1, others: 0 }, NOW);
  assert.equal(
    notices.length,
    1,
    "capped conversa falls back to compact notice",
  );

  // Busy state (expanded on chat) -> non-muted compromisso falls back to compact notice.
  store.clear();
  const now = Date.now();
  const island = new Island(dom.root());
  State.mode = "expanded";
  State.view = "chat";
  const compactCalls = [];
  mock.method(island, "pushCompactNotice", (...args) =>
    compactCalls.push(args),
  );

  await island.eventHeadsUp({
    id: "evt-busy",
    title: "Daily",
    startMs: now + 10 * 60_000,
    endMs: now + 40 * 60_000,
    source: "google",
    allDay: false,
    tz: null,
    link: null,
  });
  assert.equal(
    compactCalls.length,
    1,
    "busy-state compromisso falls back to compact notice",
  );
});

test("vigia daily summary already delivered in Rust prevents second morning briefing from Falas.checkBomDia", async () => {
  const shown = [];
  const host = {
    alert: (view) => {
      shown.push(view);
      return true;
    },
  };

  // Simulate vigia daily summary already delivered today in Rust broker.
  briefingDelivered = true;
  await Falas.checkBomDia(host, NOW);
  mock.timers.tick(5000);
  assert.deepEqual(
    shown,
    [],
    "checkBomDia skips greeting when vigia already delivered today",
  );

  // Next day (or when vigia did not run): checkBomDia shows once and marks Rust broker.
  store.clear();
  briefingDelivered = false;
  await Falas.checkBomDia(host, NOW);
  mock.timers.tick(1500);
  assert.deepEqual(shown, ["fala"]);
  assert.equal(briefingDelivered, true);
  assert.ok(
    calls.some(
      ([cmd, args]) => cmd === "proativo_marcar_briefing" && args?.day === DAY,
    ),
  );
});

test("quiet hours suppress a broker notice and do not consume the meeting heads-up", async () => {
  const now = Date.now();
  const fired = [];
  const notices = [];
  IlhaInfo.headsUp = (ev) => fired.push(ev.id);
  IlhaInfo.notified = new Set();
  IlhaInfo.events = [
    {
      id: "evt-quiet",
      title: "Durante o silêncio",
      startMs: now + 8 * 60_000,
      endMs: now + 38 * 60_000,
      source: "google",
      allDay: false,
      tz: null,
    },
  ];
  const open = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_em_silencio") return true;
    return open(cmd, args);
  };
  try {
    await handleProativoAviso(
      {
        alert: () => true,
        pushCompactNotice: (...args) => notices.push(args),
      },
      { waiting: 2, others: 1 },
      NOW,
    );
    await IlhaInfo.checkHeadsUp();
    assert.deepEqual(notices, []);
    assert.deepEqual(fired, []);
    assert.equal(meetingDelivered.has("evt-quiet"), false);
    assert.equal(IlhaInfo.notified.has("evt-quiet"), false);
  } finally {
    internals.invoke = open;
  }

  await IlhaInfo.checkHeadsUp();
  assert.deepEqual(fired, ["evt-quiet"]);
  assert.equal(meetingDelivered.has("evt-quiet"), true);
});

test("IlhaInfo.checkHeadsUp skips meeting already delivered by vigia in Rust broker", async () => {
  const now = Date.now();
  const fired = [];
  IlhaInfo.headsUp = (ev) => fired.push(ev.id);
  IlhaInfo.events = [
    {
      id: "evt-from-vigia",
      title: "Revisão",
      startMs: now + 8 * 60_000,
      endMs: now + 38 * 60_000,
      source: "google",
      allDay: false,
      tz: null,
    },
  ];

  // Already delivered by vigia 30-min notice -> IlhaInfo skips it.
  meetingDelivered.add("evt-from-vigia");
  await IlhaInfo.checkHeadsUp();
  assert.deepEqual(fired, []);

  // A different meeting not yet delivered -> IlhaInfo fires and marks it in Rust broker.
  IlhaInfo.events = [
    {
      id: "evt-fresh",
      title: "Alinhamento",
      startMs: now + 8 * 60_000,
      endMs: now + 38 * 60_000,
      source: "google",
      allDay: false,
      tz: null,
    },
  ];
  await IlhaInfo.checkHeadsUp();
  assert.deepEqual(fired, ["evt-fresh"]);
  assert.equal(meetingDelivered.has("evt-fresh"), true);
});

test("Falas.runChecks fires scheduled speeches on falas-tick even while the island is hidden and untouched", async () => {
  const shown = [];
  const host = {
    alert: (view) => {
      shown.push(view);
      return true;
    },
  };

  State.mode = "hidden";
  State.paused = true;
  State.settings.falaBomDia = true;
  State.settings.falaBomDiaHora = 8;
  State.settings.falaFecharDia = false;
  State.settings.falaInstrucoes = [];

  // While paused, a falas-tick run does not trigger any speech.
  await Falas.runChecks(host, NOW);
  mock.timers.tick(1_500);
  assert.deepEqual(shown, []);

  // Once unpaused, Falas.runChecks (invoked by the backend falas-tick event) triggers bom-dia.
  State.paused = false;
  await Falas.runChecks(host, NOW);
  mock.timers.tick(1_500);
  assert.deepEqual(shown, ["fala"]);
});

test("clicking a Vigia compact notice in Island records Outcome::Clicou", () => {
  const recorded = [];
  const opened = [];
  const prev = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_registrar") {
      recorded.push(args);
      return null;
    }
    if (cmd === "open_settings_window") {
      opened.push(args);
      return null;
    }
    return prev(cmd, args);
  };
  try {
    const island = new Island(dom.root());
    island.compactCenterAction = { kind: "hubPage", page: "vigia" };
    island.activateCompactCenter();
    assert.deepEqual(recorded, [
      { alertType: "vigia", outcome: "clicou", targetHash: null },
    ]);
    assert.equal(opened.length, 1);

    // Non-vigia hubPage notice does not record vigia click.
    recorded.length = 0;
    island.compactCenterAction = { kind: "hubPage", page: "general" };
    island.activateCompactCenter();
    assert.deepEqual(recorded, []);
  } finally {
    internals.invoke = prev;
  }
});

test("handleProativoAviso routes compact notices to avisos or vigia based on source", async () => {
  mock.method(Sound, "play", () => {});
  const notices = [];
  const host = {
    alert: () => true,
    pushCompactNotice: (...args) => notices.push(args),
  };

  // Non-urgent proativo batch (waiting: 0) routes to Hub avisos, not vigia.
  await handleProativoAviso(
    host,
    { waiting: 0, others: 2, source: "proativo" },
    NOW,
  );
  assert.equal(notices.length, 1);
  assert.equal(notices[0][0], "Lumen: 2 avisos novos");
  assert.deepEqual(notices[0][2], { kind: "hubPage", page: "avisos" });
  assert.equal(notices[0][4], false);

  // Mixed proativo batch (waiting > 0, others > 0) routes to Hub avisos with urgent flag.
  await handleProativoAviso(
    host,
    { waiting: 2, others: 1, source: "proativo" },
    NOW,
  );
  assert.equal(notices.length, 2);
  assert.equal(notices[1][0], "Lumen: 3 avisos novos");
  assert.deepEqual(notices[1][2], { kind: "hubPage", page: "avisos" });
  assert.equal(notices[1][4], true);

  // Vigia notices (singular and plural) route to Hub vigia with watcher copy.
  await handleProativoAviso(
    host,
    { waiting: 0, others: 1, source: "vigia" },
    NOW,
  );
  assert.equal(notices.length, 3);
  assert.equal(notices[2][0], "Lumen: 1 aviso dos vigias");
  assert.deepEqual(notices[2][2], { kind: "hubPage", page: "vigia" });
  assert.equal(notices[2][4], false);

  await handleProativoAviso(
    host,
    { waiting: 0, others: 3, source: "vigia" },
    NOW,
  );
  assert.equal(notices.length, 4);
  assert.equal(notices[3][0], "Lumen: 3 avisos dos vigias");
  assert.deepEqual(notices[3][2], { kind: "hubPage", page: "vigia" });
  assert.equal(notices[3][4], false);

  // Legacy payload without source defaults to Hub avisos and existing proativo copy.
  await handleProativoAviso(host, { waiting: 0, others: 2 }, NOW);
  assert.equal(notices.length, 5);
  assert.equal(notices[4][0], "Lumen: 2 avisos novos");
  assert.deepEqual(notices[4][2], { kind: "hubPage", page: "avisos" });
  assert.equal(notices[4][4], false);

  // Waiting-only fallback after daily cap routes to Hub avisos instead of null.
  for (let i = 0; i < 3; i++) {
    await handleProativoAviso(
      host,
      { waiting: 1, others: 0, source: "proativo" },
      NOW,
    );
  }
  await handleProativoAviso(
    host,
    { waiting: 1, others: 0, source: "proativo" },
    NOW,
  );
  assert.equal(notices.length, 6);
  assert.equal(notices[5][0], "Lumen: uma conversa está esperando");
  assert.deepEqual(notices[5][2], { kind: "hubPage", page: "avisos" });
  assert.equal(notices[5][4], true);
});

test("hidden island silently reveals for proactive group and Vigia notices without stealing focus, displays 9000ms, acks displayed, and collapses back", async () => {
  mock.method(Sound, "play", () => {});
  const acks = [];
  const focusCalls = [];
  const prev = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_confirmar_entrega") {
      acks.push(args);
      return null;
    }
    if (cmd === "focus_window") {
      focusCalls.push(args);
      return null;
    }
    return prev(cmd, args);
  };
  const island = new Island(dom.root());
  try {
    State.mode = "hidden";
    State.quietApp = false;
    State.paused = false;

    const status = await handleProativoAviso(
      island,
      { waiting: 0, others: 2, source: "proativo", deliveryId: "dlv-10" },
      NOW,
    );
    assert.equal(status, "displayed");
    assert.equal(State.mode, "compact");
    assert.equal(island.compactNotice?.text, "Lumen: 2 avisos novos");
    assert.deepEqual(acks, [{ deliveryId: "dlv-10", status: "displayed" }]);
    assert.deepEqual(focusCalls, [], "silent reveal must never steal focus");

    // Still visible just before 9000 ms.
    mock.timers.tick(8900);
    assert.equal(State.mode, "compact");
    assert.equal(island.compactNotice?.text, "Lumen: 2 avisos novos");

    // Collapses back to hidden after the 9000 ms display finishes.
    mock.timers.tick(200);
    assert.equal(island.compactNotice, null);
    assert.equal(State.mode, "hidden");

    // Vigia notice while hidden also reveals silently and acks displayed.
    acks.length = 0;
    const vigiaStatus = await handleProativoAviso(
      island,
      { waiting: 0, others: 1, source: "vigia", deliveryId: "dlv-11" },
      NOW,
    );
    assert.equal(vigiaStatus, "displayed");
    assert.equal(State.mode, "compact");
    assert.equal(island.compactNotice?.text, "Lumen: 1 aviso dos vigias");
    assert.deepEqual(acks, [{ deliveryId: "dlv-11", status: "displayed" }]);
    mock.timers.tick(9100);
    assert.equal(State.mode, "hidden");
  } finally {
    island.fsm.forceHidden();
    island.fsm.cancelTimers();
    internals.invoke = prev;
  }
});

test("quietApp, paused, and expanded mode report suppressed delivery ack to Rust broker", async () => {
  mock.method(Sound, "play", () => {});
  const acks = [];
  const prev = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_confirmar_entrega") {
      acks.push(args);
      return null;
    }
    return prev(cmd, args);
  };
  const island = new Island(dom.root());
  try {
    // 1) quietApp blocks silent reveal while hidden.
    State.mode = "hidden";
    State.quietApp = true;
    State.paused = false;
    const s1 = await handleProativoAviso(
      island,
      { waiting: 0, others: 2, source: "proativo", deliveryId: "dlv-q" },
      NOW,
    );
    assert.equal(s1, "suppressed");
    assert.equal(State.mode, "hidden");
    assert.equal(island.compactNotice, null);

    // 2) paused blocks delivery.
    State.quietApp = false;
    State.paused = true;
    const s2 = await handleProativoAviso(
      island,
      { waiting: 0, others: 1, source: "vigia", deliveryId: "dlv-p" },
      NOW,
    );
    assert.equal(s2, "suppressed");
    assert.equal(State.mode, "hidden");

    // 3) expanded island blocks compact notice delivery.
    State.paused = false;
    State.mode = "expanded";
    State.view = "chat";
    const s3 = await handleProativoAviso(
      island,
      { waiting: 0, others: 1, source: "vigia", deliveryId: "dlv-e" },
      NOW,
    );
    assert.equal(s3, "suppressed");
    assert.equal(island.compactNotice, null);

    assert.deepEqual(acks, [
      { deliveryId: "dlv-q", status: "suppressed" },
      { deliveryId: "dlv-p", status: "suppressed" },
      { deliveryId: "dlv-e", status: "suppressed" },
    ]);
  } finally {
    island.fsm.forceHidden();
    island.fsm.cancelTimers();
    internals.invoke = prev;
  }
});

test("noteCreated, taskCompleted, and second handleProativoAviso queue by priority instead of overwriting active alert", async () => {
  mock.method(Sound, "play", () => {});
  const island = new Island(dom.root());
  try {
    State.mode = "hidden";
    State.quietApp = false;
    State.paused = false;

    await handleProativoAviso(
      island,
      { waiting: 0, others: 2, source: "proativo" },
      NOW,
    );
    assert.equal(State.mode, "compact");
    assert.equal(island.compactNotice?.text, "Lumen: 2 avisos novos");

    // Routine toasts and a second proactive alert arrive while the first alert is active.
    island.noteCreated();
    island.taskCompleted();
    await handleProativoAviso(
      island,
      { waiting: 0, others: 1, source: "vigia" },
      NOW,
    );

    // First proactive alert stays intact for its full 9000 ms.
    assert.equal(island.compactNotice?.text, "Lumen: 2 avisos novos");
    mock.timers.tick(8900);
    assert.equal(island.compactNotice?.text, "Lumen: 2 avisos novos");

    // Next: high-priority Vigia alert plays ahead of routine status toasts.
    mock.timers.tick(200);
    assert.equal(island.compactNotice?.text, "Lumen: 1 aviso dos vigias");
    mock.timers.tick(9100);

    // Then routine toasts play in FIFO order.
    assert.equal(island.compactNotice?.text, "Nota salva");
    mock.timers.tick(7100);
    assert.equal(island.compactNotice?.text, "Tarefa concluída");
    mock.timers.tick(7100);

    // Queue drained: silently revealed island collapses back to hidden.
    assert.equal(island.compactNotice, null);
    assert.equal(State.mode, "hidden");
  } finally {
    island.fsm.forceHidden();
    island.fsm.cancelTimers();
  }
});

test("compact notice timer does not start while hidden and begins full duration upon entering compact mode", () => {
  mock.method(Sound, "play", () => {});
  const island = new Island(dom.root());
  try {
    State.mode = "hidden";
    const displayedNow = island.pushCompactNotice("Nota salva", "#34D399");
    assert.equal(displayedNow, false);
    assert.equal(island.compactNotice, null);

    // Even after 20 seconds hidden, the queued notice has not expired.
    mock.timers.tick(20_000);
    assert.equal(island.compactNotice, null);

    // Entering compact mode starts the full 7000 ms display timer.
    island.reveal(true);
    assert.equal(State.mode, "compact");
    assert.equal(island.compactNotice?.text, "Nota salva");
    mock.timers.tick(6900);
    assert.equal(island.compactNotice?.text, "Nota salva");
    mock.timers.tick(200);
    assert.equal(island.compactNotice, null);
  } finally {
    island.fsm.forceHidden();
    island.fsm.cancelTimers();
  }
});

test("handleProativoAviso preserves routine name/preview and routes to Hub rotinas", async () => {
  mock.method(Sound, "play", () => {});
  const notices = [];
  const host = {
    alert: () => true,
    pushCompactNotice: (...args) => notices.push(args),
  };

  await handleProativoAviso(
    host,
    {
      waiting: 0,
      others: 1,
      source: "routine",
      routineName: "Manhã",
      routinePreview: "tarefas_buscar: 2 tarefa(s).",
      routineFailure: false,
    },
    NOW,
  );
  assert.equal(notices.length, 1);
  assert.equal(notices[0][0], 'Rotina "Manhã": tarefas_buscar: 2 tarefa(s).');
  assert.deepEqual(notices[0][2], { kind: "hubPage", page: "rotinas" });
  assert.equal(notices[0][4], false);

  await handleProativoAviso(
    host,
    {
      waiting: 0,
      others: 1,
      source: "routine",
      routineName: "Backup",
      routinePreview: "Tempo limite esgotado",
      routineFailure: true,
    },
    NOW,
  );
  assert.equal(notices.length, 2);
  assert.equal(notices[1][0], 'Rotina "Backup" falhou: Tempo limite esgotado');
  assert.deepEqual(notices[1][2], { kind: "hubPage", page: "rotinas" });
  assert.equal(notices[1][4], false);
});

test("Dynamic Island Depois presets persist opaque snooze metadata and re-hydrate still-valid nudges after restart on falas-tick", async () => {
  const { buildFalaView } = await import("../src/views/fala.ts");
  const { fecharDia } = await import("../src/core/falas.ts");
  const t0 = new Date(2026, 11, 10, 17, 30);
  const registrarCalls = [];
  const tasks = [
    {
      id: "t-sec",
      text: "Contrato confidencial do cliente XYZ",
      done: false,
      due_date: DAY,
      due_time: null,
      priority: "normal",
      alert_minutes: 20,
      created_at: "2026-12-01T00:00:00Z",
    },
  ];
  const baseInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_registrar") {
      registrarCalls.push(args);
      return null;
    }
    if (cmd === "proativo_pode_avisar") {
      return { allowed: true, resumeNotice: false };
    }
    if (cmd === "tasks_state") return { items: tasks };
    return baseInvoke(cmd, args);
  };

  store.set("lumen.falas.fecharDia.ultimoDia", DAY);
  store.set("lumen.falas.bomDia.ultimoDia", DAY);

  let collapsed = 0;
  const shown = [];
  const host = {
    alert(view) {
      shown.push(view);
      return true;
    },
  };
  const view = buildFalaView({
    setView() {},
    collapse() {
      collapsed += 1;
    },
    openPainelAt() {},
    openSettingsWindow() {},
  });
  document.body.append(view.el);

  const fala = fecharDia(tasks, t0);
  assert.ok(fala);
  Falas.show(host, fala);
  view.sync();

  // Clicking Depois reveals the 3 preset buttons without collapsing.
  const depoisBtn = view.el.querySelector('[data-focus-key="fala:depois"]');
  assert.ok(depoisBtn);
  depoisBtn.fire("click");
  assert.equal(collapsed, 0);
  const preset1h = view.el.querySelector('[data-focus-key="fala:depois:1h"]');
  const presetLater = view.el.querySelector(
    '[data-focus-key="fala:depois:later_today"]',
  );
  const presetTomorrow = view.el.querySelector(
    '[data-focus-key="fala:depois:tomorrow"]',
  );
  assert.ok(preset1h && presetLater && presetTomorrow);
  assert.equal(preset1h.textContent, "1 hora");
  assert.equal(presetLater.textContent, "Mais tarde hoje");
  assert.equal(presetTomorrow.textContent, "Amanhã");

  // Picking "Mais tarde hoje" records Outcome::Adiou, collapses, and writes only opaque metadata.
  presetLater.fire("click");
  assert.equal(collapsed, 1);
  assert.equal(registrarCalls.at(-1).outcome, "adiou");
  assert.equal(registrarCalls.at(-1).snoozeMs, 3 * 60 * 60_000);

  const rawPersisted = store.get("lumen.falas.adiadas");
  assert.ok(rawPersisted, "opaque snooze metadata persisted in localStorage");
  assert.ok(!rawPersisted.includes("Contrato confidencial"));
  const parsed = JSON.parse(rawPersisted);
  assert.equal(parsed.length, 1);
  assert.deepEqual(Object.keys(parsed[0]).sort(), [
    "day",
    "kind",
    "targetHash",
    "untilMs",
  ]);
  assert.equal(parsed[0].kind, "fecharDia");

  // Simulate cold restart: in-memory adiadas cleared, only opaque localStorage entry remains.
  // Use a "conversa" entry (not in memory) with due untilMs and a waiting WhatsApp card.
  store.set(
    "lumen.falas.adiadas",
    JSON.stringify([
      {
        kind: "conversa",
        targetHash: null,
        untilMs: t0.getTime() + 60 * 60_000,
        day: DAY,
      },
    ]),
  );
  const prevInvoke2 = internals.invoke;
  let waitingCards = [{ id: "w1", kind: "conversa", column: "precisa" }];
  internals.invoke = async (cmd, args) => {
    if (cmd === "painel_board") return { cards: waitingCards };
    return prevInvoke2(cmd, args);
  };

  // Before deadline: does not resurface.
  shown.length = 0;
  await Falas.checkAdiadas(host, new Date(t0.getTime() + 30 * 60_000));
  assert.equal(shown.length, 0);

  // After deadline (e.g. on falas-tick): re-hydrates from live state and shows nudge.
  await Falas.checkAdiadas(host, new Date(t0.getTime() + 61 * 60_000));
  assert.deepEqual(shown, ["fala"]);
  assert.equal(Falas.current.kind, "conversa");
  assert.equal(store.get("lumen.falas.adiadas"), undefined);

  // If condition was resolved before deadline, re-hydration discards the entry cleanly.
  store.set(
    "lumen.falas.adiadas",
    JSON.stringify([
      {
        kind: "conversa",
        targetHash: null,
        untilMs: t0.getTime() + 2 * 60 * 60_000,
        day: DAY,
      },
    ]),
  );
  waitingCards = [];
  shown.length = 0;
  await Falas.checkAdiadas(host, new Date(t0.getTime() + 121 * 60_000));
  assert.equal(shown.length, 0);
  assert.equal(store.get("lumen.falas.adiadas"), undefined);
});
