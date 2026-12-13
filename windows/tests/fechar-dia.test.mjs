// Fechar o dia (fala 3) and "Adiar tudo" through the real bridge, with Rust's answers stubbed.

// The Lumen flag is read once, when i18n loads: set it before anything imports the island.
globalThis.__LUMEN_WINDOWS__ = true;

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { calls, internals, sent } from "./tauri.mjs";

const { Falas } = await import("../src/core/bom-dia.ts");
const { State } = await import("../src/core/state.ts");

const LAST_CLOSE_KEY = "lumen.falas.fecharDia.ultimoDia";
// Quinta-feira, 10 de dezembro de 2026, às 18h30 (o horário padrão do fechar o dia).
const SIX_THIRTY = new Date(2026, 11, 10, 18, 30);
const tarefa = (id, extra = {}) => ({
  id,
  text: `Tarefa ${id}`,
  done: false,
  due_date: "2026-12-10",
  due_time: "15:00",
  priority: "normal",
  alert_minutes: 20,
  created_at: "2026-12-01T00:00:00Z",
  recurrence: null,
  ...extra,
});

const store = new Map();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  },
});

const original = internals.invoke;
let shown;
let items;
let lido;
let silencio;
const host = { alert: (view) => shown.push(view) };

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  calls.length = 0;
  store.clear();
  shown = [];
  items = [];
  lido = true;
  silencio = false;
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_em_silencio") {
      if (silencio instanceof Error) throw silencio;
      return silencio;
    }
    if (cmd === "tasks_state") {
      if (!lido) return null;
      return { items };
    }
    if (cmd === "tasks_update") {
      calls.push([cmd, args]);
      return { ok: true };
    }
    return original(cmd, args);
  };
  State.mode = "hidden";
  State.view = "overview";
  State.paused = false;
  State.pendingApproval = null;
  State.quietApp = false;
  State.settings.falaFecharDia = true;
  State.settings.falaFecharDiaHora = 18;
});

afterEach(() => {
  internals.invoke = original;
  mock.timers.reset();
});

test("o resultado de adiar conta as recorrentes que ficaram em hoje", async () => {
  items = [
    tarefa("1"),
    tarefa("2", { recurrence: { kind: "daily" } }),
    tarefa("3", { recurrence: { kind: "daily" } }),
  ];
  await Falas.adiarTudo(host, SIX_THIRTY);
  assert.deepEqual(Falas.current.lines, [
    "1 tarefa foi para amanhã.",
    "2 recorrentes ficaram em hoje.",
  ]);
  assert.deepEqual(
    sent("tasks_update").map((a) => a.input.id),
    ["1"],
    "as recorrentes não são mexidas",
  );
});

test("sem tarefa aberta na primeira conferência o dia não é marcado: uma tarefa criada depois ainda fecha o dia", async () => {
  await Falas.checkFecharDia(host, SIX_THIRTY);
  mock.timers.tick(5000);
  assert.deepEqual(shown, []);
  assert.equal(store.has(LAST_CLOSE_KEY), false);

  items = [tarefa("9")];
  await Falas.checkFecharDia(host, SIX_THIRTY);
  mock.timers.tick(1500);
  assert.deepEqual(shown, ["fala"]);
  assert.equal(Falas.current.kind, "fecharDia");
  assert.equal(store.get(LAST_CLOSE_KEY), "2026-12-10");
});

test("sem conseguir ler as tarefas, adiar tudo diz isso, em vez de '0 tarefas foram para amanhã'", async () => {
  lido = false;
  await Falas.adiarTudo(host, SIX_THIRTY);
  assert.equal(Falas.current.title, "Não deu para adiar");
  assert.deepEqual(Falas.current.lines, [
    "Não deu para ler as tarefas agora; nada foi adiado.",
  ]);
  assert.deepEqual(sent("tasks_update"), []);
});

test("no silêncio configurado (ou se a ponte falhar) o fechar o dia não sai e não marca o dia", async () => {
  items = [tarefa("1")];
  silencio = true;
  await Falas.checkFecharDia(host, SIX_THIRTY);
  mock.timers.tick(5000);
  assert.deepEqual(shown, []);
  assert.equal(store.has(LAST_CLOSE_KEY), false);

  silencio = null;
  await Falas.checkFecharDia(host, SIX_THIRTY);
  mock.timers.tick(5000);
  assert.deepEqual(shown, []);
  assert.equal(store.has(LAST_CLOSE_KEY), false);

  silencio = new Error("ponte falhou");
  await Falas.checkFecharDia(host, SIX_THIRTY);
  mock.timers.tick(5000);
  assert.deepEqual(shown, []);
  assert.equal(store.has(LAST_CLOSE_KEY), false);

  silencio = false;
  await Falas.checkFecharDia(host, SIX_THIRTY);
  mock.timers.tick(1500);
  assert.deepEqual(shown, ["fala"]);
  assert.equal(store.get(LAST_CLOSE_KEY), "2026-12-10");
});
