// Testes da hidratação de pausa global na partida (Island + Chat) e corrida com mochi-paused.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { tick as flush } from "./helpers.mjs";
import { calls, emit, internals } from "./tauri.mjs";

installFakeDom();
const { buildPrompt } = await import("../src/views/chat.ts");
const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");
const { registerPauseSync } = await import("../src/island/pause.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");

const PARADO = {
  concentracaoAteMs: null,
  privado: false,
  pausaGlobal: false,
  horarioInicioMin: null,
  horarioFimMin: null,
  retidos: 0,
};

let answers = {};
const plainInvoke = internals.invoke;
internals.invoke = async (cmd, args) => {
  const result = await plainInvoke(cmd, args);
  if (cmd in answers)
    return typeof answers[cmd] === "function"
      ? answers[cmd](args)
      : answers[cmd];
  return result;
};

let view;

beforeEach(() => {
  calls.length = 0;
  answers = {
    proativo_silencio_estado: () => PARADO,
  };
  setLanguage("pt-BR");
  State.settings = { ...DEFAULT_SETTINGS, chatModels: {} };
  State.chatHistory = [];
  State.stateOverride = null;
  State.mochiRunState = null;
  State.mochiQueue = [];
  State.mochiDeferredOutcome = null;
  State.mochiInterrupting = false;
  State.paused = false;
  State.noteMessage = null;
  State.view = "prompt";
  State.droppedFile = null;
  State.windowContext = null;
  view = buildPrompt(
    () => {},
    () => {},
    () => true,
  );
  view.sync();
});

test("registerPauseSync hidrata State.paused=true na partida e sincroniza o botão do Chat", async () => {
  answers.proativo_silencio_estado = () => ({ ...PARADO, pausaGlobal: true });
  const pauseBtn = view.el.querySelector(".mochi-pause-btn");
  const statusRow = view.el.querySelector(".mochi-status-row");
  assert.equal(pauseBtn.style.display, "none");
  assert.equal(statusRow.style.display, "none");

  await registerPauseSync();
  await flush();

  assert.equal(State.paused, true);
  assert.equal(pauseBtn.style.display, "inline-flex");
  assert.equal(statusRow.style.display, "");
  assert.equal(pauseBtn.textContent, "Em pausa");
  assert.ok(pauseBtn.classList.contains("on"));
});

test("registerPauseSync não sobrescreve evento mochi-paused recebido durante a consulta inicial", async () => {
  let resolveEstado;
  answers.proativo_silencio_estado = () =>
    new Promise((resolve) => {
      resolveEstado = resolve;
    });

  const pending = registerPauseSync();
  await flush();

  // Evento ao vivo chega antes da resposta de proativo_silencio_estado.
  emit("mochi-paused", false);
  assert.equal(State.paused, false);

  // Resposta atrasada com pausaGlobal=true não pode reverter o evento mais novo.
  resolveEstado({ ...PARADO, pausaGlobal: true });
  await pending;
  await flush();

  assert.equal(State.paused, false);
});

test("registerPauseSync mantém ouvinte mochi-paused ativo mesmo se proativo_silencio_estado falhar", async () => {
  answers.proativo_silencio_estado = () => Promise.reject(new Error("offline"));

  await registerPauseSync();
  await flush();
  assert.equal(State.paused, false);

  emit("mochi-paused", true);
  assert.equal(State.paused, true);
  assert.equal(
    view.el.querySelector(".mochi-pause-btn").textContent,
    "Em pausa",
  );
});

test("State.applyPaused vindo da bandeja ou atalho global atualiza os controles do Chat", () => {
  const pauseBtn = view.el.querySelector(".mochi-pause-btn");
  const statusRow = view.el.querySelector(".mochi-status-row");

  State.applyPaused(true);
  assert.equal(pauseBtn.style.display, "inline-flex");
  assert.equal(statusRow.style.display, "");
  assert.equal(pauseBtn.textContent, "Em pausa");
  assert.ok(pauseBtn.classList.contains("on"));

  State.applyPaused(false);
  assert.equal(pauseBtn.style.display, "none");
  assert.equal(statusRow.style.display, "none");
  assert.equal(pauseBtn.textContent, "Pausar");
  assert.ok(!pauseBtn.classList.contains("on"));
});
