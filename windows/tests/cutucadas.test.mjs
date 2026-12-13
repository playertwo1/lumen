// The cutucadas (fala 2) through Falas.cutucar and cutucarConversa: the "só avisos importantes" profile,
// the total of conversations waiting on the board, and the count of the day. Rust's answers are stubbed.

// The Lumen flag is read once, when i18n loads: set it before anything imports the island.
globalThis.__LUMEN_WINDOWS__ = true;

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { calls, internals } from "./tauri.mjs";

const { Falas } = await import("../src/core/bom-dia.ts");
const { cutucadaCompromisso, cutucadaConversa } = await import(
  "../src/core/falas.ts"
);
const { State } = await import("../src/core/state.ts");

const COUNT_KEY = "lumen.falas.cutucadas";
const NOW = new Date(2026, 11, 10, 9, 0);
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
let board;
let silencio;
const host = { alert: (view) => shown.push(view) };
const conversa = (id) => ({
  id,
  kind: "conversa",
  column: "precisa",
  title: `Conversa ${id}`,
});

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  calls.length = 0;
  store.clear();
  shown = [];
  board = { cards: [] };
  silencio = false;
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_em_silencio") {
      if (silencio instanceof Error) throw silencio;
      return silencio;
    }
    if (cmd === "painel_board") {
      if (board === null) throw "não deu para ler o quadro";
      return board;
    }
    return original(cmd, args);
  };
  State.mode = "hidden";
  State.view = "overview";
  State.paused = false;
  State.pendingApproval = null;
  State.quietApp = false;
  State.settings.falaCutucadas = true;
  State.settings.falaCaladas = {};
});

afterEach(() => {
  internals.invoke = original;
  mock.timers.reset();
});

test("com 'só avisos importantes' a cutucada não conta e devolve false, para o aviso curto sair", async () => {
  State.quietApp = true;
  assert.equal(await Falas.cutucar(host, cutucadaConversa(1), NOW), false);
  assert.deepEqual(shown, []);
  assert.equal(store.has(COUNT_KEY), false, "a contagem do teto não anda");

  State.quietApp = false;
  assert.equal(await Falas.cutucar(host, cutucadaConversa(1), NOW), true);
  assert.deepEqual(shown, ["fala"]);
  assert.equal(JSON.parse(store.get(COUNT_KEY)).n, 1);
});

test("a cutucada de conversa diz quantas esperam no quadro, não só as liberadas no ciclo", async () => {
  board = { cards: [conversa("a"), conversa("b"), conversa("c")] };
  assert.equal(await Falas.cutucarConversa(host, 1, NOW), true);
  assert.equal(
    Falas.current.lines[0],
    "3 conversas esperam a sua resposta faz um tempo.",
  );
});

test("sem o quadro lido, a cutucada de conversa vale o que saiu no ciclo", async () => {
  board = null;
  assert.equal(await Falas.cutucarConversa(host, 2, NOW), true);
  assert.equal(
    Falas.current.lines[0],
    "2 conversas esperam a sua resposta faz um tempo.",
  );
});

test("a cutucada de compromisso abre a fala, e o teto do dia vale para as duas", async () => {
  const compromisso = cutucadaCompromisso(
    {
      id: "e",
      title: "Revisão",
      startMs: NOW.getTime() + 10 * 60_000,
      endMs: NOW.getTime() + 40 * 60_000,
      source: "google",
      allDay: false,
      tz: null,
      link: null,
    },
    NOW.getTime(),
  );
  for (let i = 0; i < 3; i++)
    assert.equal(await Falas.cutucar(host, cutucadaConversa(1), NOW), true);
  assert.equal(
    await Falas.cutucar(host, compromisso, NOW),
    false,
    "o quarto aviso do dia sai como aviso curto",
  );
  assert.deepEqual(shown, ["fala", "fala", "fala"]);
});

test("no silêncio configurado ou erro da ponte a cutucada devolve false e não conta no teto", async () => {
  silencio = true;
  assert.equal(await Falas.cutucar(host, cutucadaConversa(1), NOW), false);
  assert.deepEqual(shown, []);
  assert.equal(store.has(COUNT_KEY), false);

  silencio = null;
  assert.equal(await Falas.cutucar(host, cutucadaConversa(1), NOW), false);
  assert.deepEqual(shown, []);
  assert.equal(store.has(COUNT_KEY), false);

  silencio = new Error("ponte indisponível");
  assert.equal(await Falas.cutucar(host, cutucadaConversa(1), NOW), false);
  assert.deepEqual(shown, []);
  assert.equal(store.has(COUNT_KEY), false);
});
