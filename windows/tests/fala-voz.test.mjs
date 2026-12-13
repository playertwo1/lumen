// Ler a fala em voz alta (fala 4) through the real bridge: only when the view opened, and stopped when the
// fala leaves. Rust's answers are stubbed.

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { calls, internals, sent } from "./tauri.mjs";

const { Falas } = await import("../src/core/bom-dia.ts");
const { State } = await import("../src/core/state.ts");

const fala = {
  kind: "bomDia",
  title: "Bom dia!",
  lines: ["Nada marcado para hoje."],
  actions: ["depois"],
};

const original = internals.invoke;
let segurar = false;
let silencio = false;

beforeEach(() => {
  mock.timers.enable({
    apis: ["setTimeout", "Date"],
    now: new Date(2026, 11, 10, 10, 0),
  });
  calls.length = 0;
  segurar = false;
  silencio = false;
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_em_silencio") {
      if (silencio instanceof Error) throw silencio;
      return silencio;
    }
    if (cmd === "voice_say_fala") {
      calls.push([cmd, args]);
      // Com a leitura segurada, a voz não termina: a fala fica "em andamento".
      return segurar ? new Promise(() => {}) : Promise.resolve(true);
    }
    return original(cmd, args);
  };
  State.settings.falaVoz = true;
});

afterEach(() => {
  internals.invoke = original;
  mock.timers.reset();
});

test("a voz só fala se a vista abriu nesta chamada", async () => {
  // A vista ainda está em "fala" (de uma fala anterior): o alerta barrado não pode contar como aberto.
  State.view = "fala";
  const barrada = { alert: () => false };
  Falas.show(barrada, fala);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent("voice_say_fala"), [], "o alerta barrado não fala");

  State.view = "overview";
  const aberta = { alert: () => true };
  Falas.show(aberta, fala);
  await new Promise((r) => setImmediate(r));
  assert.equal(sent("voice_say_fala").length, 1);
});

test("fechar a fala ou trocar de vista para a leitura em andamento", async () => {
  segurar = true;
  Falas.show({ alert: () => true }, fala);
  await new Promise((r) => setImmediate(r));
  assert.equal(sent("voice_say_fala").length, 1);
  Falas.pararVoz();
  assert.equal(sent("voice_stop_fala").length, 1, "a leitura para");
});

test("parar a fala nunca chama voice_stop, que também cancela a ferramenta do chat", async () => {
  segurar = true;
  Falas.show({ alert: () => true }, fala);
  await new Promise((r) => setImmediate(r));
  Falas.pararVoz();
  assert.deepEqual(
    sent("voice_stop"),
    [],
    "o comando que cancela a ferramenta não é chamado",
  );
  assert.equal(sent("voice_stop_fala").length, 1);
});

test("sem leitura em andamento, parar não chama comando nenhum", () => {
  Falas.pararVoz();
  assert.deepEqual(sent("voice_stop"), []);
  assert.deepEqual(sent("voice_stop_fala"), []);
});

test("respeita o silêncio configurado pelo dono, inclusive janelas fora de 22h-7h e falha da ponte", async () => {
  // Mesmo às 10h, se o silêncio configurado estiver ativo, a voz não fala.
  silencio = true;
  Falas.show({ alert: () => true }, fala);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent("voice_say_fala"), []);

  // Sem resposta ou erro da ponte: falha fechado e não fala.
  silencio = null;
  Falas.show({ alert: () => true }, fala);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent("voice_say_fala"), []);

  silencio = new Error("ponte falhou");
  Falas.show({ alert: () => true }, fala);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent("voice_say_fala"), []);

  // Às 23h, se o silêncio configurado NÃO estiver ativo (ex.: 24h às 6h), a voz fala normalmente.
  mock.timers.setTime(new Date(2026, 11, 10, 23, 0).getTime());
  silencio = false;
  Falas.show({ alert: () => true }, fala);
  await new Promise((r) => setImmediate(r));
  assert.equal(sent("voice_say_fala").length, 1);
});
