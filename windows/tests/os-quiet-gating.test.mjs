// Unified OS quiet gating tests across handleProativoAviso, eventHeadsUp,
// Falas.checkBomDia, Falas.checkFecharDia, Falas.checkInstrucoes, TTS, Recap.check,
// and quiet-lock / FilaAtencao release callbacks.

globalThis.__LUMEN_WINDOWS__ = true;

import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

const flushMicrotasks = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT" },
});
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ ??= { unregisterListener() {} };
internals.metadata ??= {
  currentWindow: { label: "island" },
  currentWebview: { label: "island" },
};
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
const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");
const { IlhaInfo } = await import("../src/core/ilha-info.ts");
const { Sound } = await import("../src/core/sound.ts");
const { Island } = await import("../src/island/island.ts");
const { Recap } = await import("../src/recap/recap.ts");
const { sampleHistory, previousWeekStart } = await import(
  "../src/recap/summary.ts"
);
const AVISOS_WINDOWS_ID = "integration_avisos_windows";
const AvisosWindows = { resumo: null };
const { limparFilaAtencao, registerAtencaoHandlers } = await import(
  "../src/island/atencao.ts"
);

const DAY = "2026-12-10";
const MORNING = new Date(2026, 11, 10, 9, 0);
const EVENING = new Date(2026, 11, 10, 18, 30);
const MONDAY_9AM = new Date(2026, 9, 5, 9, 0);
const LAST_BOM_DIA_KEY = "lumen.falas.bomDia.ultimoDia";
const LAST_CLOSE_KEY = "lumen.falas.fecharDia.ultimoDia";
const INSTRUCOES_KEY = "lumen.falas.instrucoes.ultimas";

const tarefa = (id, due_date = DAY) => ({
  id,
  text: `Tarefa ${id}`,
  done: false,
  due_date,
  due_time: null,
  priority: "normal",
  alert_minutes: 20,
  created_at: "2026-12-01T00:00:00Z",
});

const original = internals.invoke;
let quietState;
let clockQuiet;
let tarefas;
let quadro;
let recapPrefs;
let recapHistory;
let instrucaoCalls;

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  calls.length = 0;
  store.clear();
  limparFilaAtencao();
  quietState = { locked: false, busy: null };
  clockQuiet = false;
  tarefas = { items: [tarefa("1", DAY)] };
  quadro = { cards: [] };
  recapPrefs = { enabled: true, hideProjects: false, lastShownWeek: "" };
  recapHistory = sampleHistory(previousWeekStart(MONDAY_9AM));
  instrucaoCalls = 0;

  internals.invoke = async (cmd, args) => {
    if (cmd === "avisos_quiet_state") return quietState;
    if (cmd === "proativo_em_silencio") return clockQuiet;
    if (cmd === "proativo_briefing_entregue") return false;
    if (cmd === "proativo_pode_avisar")
      return { allowed: true, resumeNotice: false };
    if (cmd === "tasks_state") return tarefas;
    if (cmd === "painel_board") return quadro;
    if (cmd === "falas_instrucao_rodar") {
      instrucaoCalls++;
      return { fim: "avisou", texto: "Lembrete importante" };
    }
    if (cmd === "recap_prefs") return recapPrefs;
    if (cmd === "recap_history") return { ...recapHistory, prefs: recapPrefs };
    return original(cmd, args);
  };

  State.settings = {
    ...DEFAULT_SETTINGS,
    activeIntegrations: [AVISOS_WINDOWS_ID],
    falaBomDia: true,
    falaBomDiaHora: 8,
    falaFecharDia: true,
    falaFecharDiaHora: 18,
    falaCutucadas: true,
    falaVoz: true,
    falaCaladas: {},
    falaInstrucoes: [
      {
        id: "inst-1",
        texto: "Avisar se houver tarefa urgente",
        hora: 9,
        minuto: 0,
        diasUteis: true,
        ligada: true,
      },
    ],
  };
  State.os = "windows";
  State.tasks = [];
  State.loadIntegrationTasks();
  State.mode = "hidden";
  State.view = "overview";
  State.paused = false;
  State.pendingApproval = null;
  State.quietApp = false;
  AvisosWindows.view = { enabled: true, access: "allowed", notices: [] };
  AvisosWindows.resumo = null;
  IlhaInfo.loaded = true;
  IlhaInfo.sources = [];
  IlhaInfo.events = [];
});

afterEach(() => {
  Falas.aoSair();
  limparFilaAtencao();
  internals.invoke = original;
  mock.timers.reset();
});

test.skip("handleProativoAviso and eventHeadsUp queue into FilaAtencao during OS quiet and consolidate on return", async () => {
  mock.method(Sound, "play", () => {});
  const atencaoHost = {
    reveals: 0,
    emotes: [],
    reveal() {
      this.reveals++;
    },
    emote(name) {
      this.emotes.push(name);
    },
  };
  let releasedCount = 0;
  registerAtencaoHandlers(atencaoHost, () => {
    releasedCount++;
  });

  quietState = { locked: false, busy: "apresentacao" };
  const alerts = [];
  const notices = [];
  const proativoHost = {
    alert: (view) => {
      alerts.push(view);
      return true;
    },
    pushCompactNotice: (...args) => notices.push(args),
  };

  await handleProativoAviso(
    proativoHost,
    { waiting: 1, others: 0, source: "proativo" },
    MORNING,
  );
  assert.deepEqual(alerts, []);
  assert.deepEqual(notices, []);

  const island = new Island(dom.root());
  const compactCalls = [];
  const revealCalls = [];
  mock.method(island, "pushCompactNotice", (...args) =>
    compactCalls.push(args),
  );
  mock.method(island, "revealSilently", () => revealCalls.push(true));

  await island.eventHeadsUp({
    id: "evt-quiet",
    title: "Revisão de produto",
    startMs: Date.now() + 10 * 60_000,
    endMs: Date.now() + 40 * 60_000,
    source: "google",
    allDay: false,
    tz: null,
    link: null,
  });
  assert.deepEqual(compactCalls, []);
  assert.deepEqual(revealCalls, []);
  assert.equal(State.mode, "hidden");

  // Presentation ends -> existing 15s drain timer releases one consolidated return summary.
  quietState = { locked: false, busy: null };
  mock.timers.tick(15_000);
  await flushMicrotasks();

  assert.equal(atencaoHost.reveals, 1);
  assert.ok(AvisosWindows.resumo);
  assert.equal(AvisosWindows.resumo.total, 2);
  assert.deepEqual(AvisosWindows.resumo.linhas, [
    "Lumen, Revisão de produto",
    "Lumen, Avisos",
  ]);
  assert.equal(releasedCount, 1);
});

test("Falas.checkBomDia, checkFecharDia, checkInstrucoes, and TTS stay silent during OS quiet without marking day", async () => {
  const shown = [];
  const host = {
    alert: (view) => {
      shown.push(view);
      return true;
    },
  };

  quietState = { locked: true, busy: null };
  await Falas.checkBomDia(host, MORNING);
  await Falas.checkFecharDia(host, EVENING);
  await Falas.checkInstrucoes(host, MORNING);
  mock.timers.tick(5000);
  await flushMicrotasks();

  assert.deepEqual(shown, []);
  assert.equal(store.has(LAST_BOM_DIA_KEY), false);
  assert.equal(store.has(LAST_CLOSE_KEY), false);
  assert.equal(store.has(INSTRUCOES_KEY), false);
  assert.equal(instrucaoCalls, 0);
  assert.deepEqual(sent("voice_say_fala"), []);
  assert.deepEqual(sent("proativo_marcar_briefing"), []);

  // Direct show() during OS quiet (e.g. fullscreen) also suppresses automatic TTS playback.
  quietState = { locked: false, busy: "tela-cheia" };
  Falas.show(host, {
    kind: "bomDia",
    title: "Bom dia!",
    lines: ["Você tem 1 tarefa hoje."],
    actions: ["verDia"],
  });
  await flushMicrotasks();
  assert.deepEqual(sent("voice_say_fala"), []);

  // Once OS quiet clears, deferred checks run normally and mark the day.
  shown.length = 0;
  quietState = { locked: false, busy: null };
  await Falas.checkBomDia(host, MORNING);
  mock.timers.tick(1500);
  assert.deepEqual(shown, ["fala"]);
  assert.equal(store.get(LAST_BOM_DIA_KEY), DAY);

  shown.length = 0;
  await Falas.checkFecharDia(host, EVENING);
  mock.timers.tick(1500);
  assert.deepEqual(shown, ["fala"]);
  assert.equal(store.get(LAST_CLOSE_KEY), DAY);

  shown.length = 0;
  await Falas.checkInstrucoes(host, MORNING);
  assert.equal(instrucaoCalls, 1);
  assert.deepEqual(shown, ["fala"]);
});

test("Recap.check stays silent during OS quiet and clock quiet, and skips recapMarkShown when host.alert returns false", async () => {
  const shown = [];
  let allowAlert = true;
  const host = {
    alert: (view) => {
      shown.push(view);
      return allowAlert;
    },
  };

  // 1) OS quiet (DND) blocks Recap.check without marking week shown.
  quietState = { locked: false, busy: "nao-perturbe" };
  await Recap.check(host, MONDAY_9AM);
  mock.timers.tick(5000);
  assert.deepEqual(shown, []);
  assert.deepEqual(sent("recap_mark_shown"), []);

  // 2) Clock quiet hours also block Recap.check without marking week shown.
  quietState = { locked: false, busy: null };
  clockQuiet = true;
  await Recap.check(host, MONDAY_9AM);
  mock.timers.tick(5000);
  assert.deepEqual(shown, []);
  assert.deepEqual(sent("recap_mark_shown"), []);

  // 3) When host.alert("recap") returns false (e.g. quietApp profile), recapMarkShown is skipped.
  clockQuiet = false;
  allowAlert = false;
  await Recap.check(host, MONDAY_9AM);
  mock.timers.tick(1500);
  assert.deepEqual(shown, ["recap"]);
  assert.deepEqual(sent("recap_mark_shown"), []);
  assert.equal(Recap.prefs.lastShownWeek, "");

  // 4) When host.alert("recap") returns true, recapMarkShown is called.
  allowAlert = true;
  await Recap.check(host, MONDAY_9AM);
  mock.timers.tick(1500);
  assert.deepEqual(shown, ["recap", "recap"]);
  assert.deepEqual(sent("recap_mark_shown"), [{ week: "2026-10-05" }]);
});

test("quiet-lock unlock wakes deferred proactive card re-checks even when FilaAtencao is empty", async () => {
  const atencaoHost = { reveal() {}, emote() {} };
  let released = 0;
  registerAtencaoHandlers(atencaoHost, () => {
    released++;
  });

  emit("quiet-lock", true);
  await flushMicrotasks();
  assert.equal(released, 0);

  // Still in DND on unlock -> does not trigger yet.
  quietState = { locked: false, busy: "nao-perturbe" };
  emit("quiet-lock", false);
  await flushMicrotasks();
  assert.equal(released, 0);

  // Unlock with clear OS state -> triggers deferred re-check.
  quietState = { locked: false, busy: null };
  emit("quiet-lock", true);
  emit("quiet-lock", false);
  await flushMicrotasks();
  assert.equal(released, 1);
});
