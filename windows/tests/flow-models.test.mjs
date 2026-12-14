// The voice-model download control (src/hub/pages/flowsettings.ts, modelsControl):
// "Cancelar download" while a download runs, "Copiar diagnóstico" after a failure.

import { test } from "node:test";
import assert from "node:assert/strict";
import { settle } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
window.addEventListener = () => {};
document.documentElement = { lang: "en" };

const copied = [];
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    clipboard: {
      writeText: async (text) => {
        copied.push(text);
      },
    },
  },
});

const { modelsControl } = await import("../src/hub/pages/flowsettings.ts");

const DIAGNOSTIC =
  "Coucou 0.8.0 · Windows 11 · download do Parakeet: conexão recusada (sem URL, sem caminho do usuário).";

/** The control, mounted and listening for "speech-models" as on the page. */
async function mount(t, { models, diagnostic = null } = {}) {
  calls.length = 0;
  copied.length = 0;
  const original = internals.invoke;
  t.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "flow_models_diagnostic") {
      calls.push([cmd, args]);
      return diagnostic;
    }
    return original(cmd, args);
  });
  const ctx = { status: { models } };
  const el = modelsControl(ctx, undefined, "parakeet");
  // The fake DOM has no "isConnected": the page's element counts as on screen.
  el.isConnected = true;
  root().append(el);
  await settle();
  return { el, ctx };
}

const button = (el, text) =>
  el.find("button").find((b) => b.textContent === text) ?? null;

test("the cancel button shows only while a download runs and calls flow_models_cancel", async (t) => {
  const { el } = await mount(t, {
    models: { parakeet: { state: "missing" }, downloadMb: 600 },
  });
  assert.equal(button(el, "Cancelar download"), null);
  emit("speech-models", {
    parakeet: { state: "downloading", fraction: 0.4 },
    downloadMb: 600,
  });
  await settle();
  const cancel = button(el, "Cancelar download");
  assert.ok(cancel, "a download under way has a cancel button");
  assert.equal(sent("flow_models_cancel").length, 0);
  cancel.fire("click");
  await settle();
  assert.equal(sent("flow_models_cancel").length, 1);
  assert.equal(
    sent("flow_models_remove").length,
    0,
    "cancelling is not removing",
  );
  emit("speech-models", { parakeet: { state: "missing" }, downloadMb: 600 });
  await settle();
  assert.equal(
    button(el, "Cancelar download"),
    null,
    "the button goes once the download has stopped",
  );
  assert.equal(
    el.find("button").length,
    1,
    "back to the single Download button",
  );
});

test("the copy button shows after a failure, when there is a diagnostic, and copies its text", async (t) => {
  const { el } = await mount(t, {
    models: {
      parakeet: { state: "failed", error: "Falha ao baixar" },
      downloadMb: 600,
    },
    diagnostic: DIAGNOSTIC,
  });
  await settle();
  const copy = button(el, "Copiar diagnóstico");
  assert.ok(copy, "a failed download with a diagnostic can be copied");
  assert.equal(
    button(el, "Cancelar download"),
    null,
    "no cancel button after a failure",
  );
  assert.equal(sent("flow_models_diagnostic").length, 1);
  copy.fire("click");
  await settle();
  assert.deepEqual(copied, [DIAGNOSTIC]);
  assert.equal(copy.textContent, "Diagnóstico copiado");
});

test("no copy button when the backend has no diagnostic", async (t) => {
  const { el } = await mount(t, {
    models: {
      parakeet: { state: "failed", error: "Falha ao baixar" },
      downloadMb: 600,
    },
    diagnostic: null,
  });
  await settle();
  assert.equal(button(el, "Copiar diagnóstico"), null);
  assert.equal(el.find("button").length, 1, "only the retry button is left");
  assert.deepEqual(copied, []);
  assert.equal(calls.filter(([cmd]) => cmd === "flow_models_cancel").length, 0);
});

test("failed model error renders full unwrapped text in role=alert without 220px ellipsis clamp", async (t) => {
  const longError =
    "Não foi possível baixar o modelo de ditado porque a conexão foi encerrada antes do fim da transferência (verifique firewall ou proxy local).";
  const { el } = await mount(t, {
    models: {
      parakeet: { state: "failed", error: longError },
      downloadMb: 600,
    },
    diagnostic: DIAGNOSTIC,
  });
  await settle();
  const alertEl = el
    .find("div")
    .find((node) => node.getAttribute("role") === "alert");
  assert.ok(alertEl, "error renders in a role=alert container");
  assert.equal(alertEl.textContent, longError);
  const style = alertEl.getAttribute("style") ?? "";
  assert.doesNotMatch(style, /max-width:\s*220px/);
  assert.doesNotMatch(style, /text-overflow:\s*ellipsis/);
  assert.doesNotMatch(style, /white-space:\s*nowrap/);
  assert.ok(button(el, "Retry"));
  assert.ok(button(el, "Copiar diagnóstico"));
});

test("idle model disables Download with pt-BR note while another model is downloading", async (t) => {
  const { el } = await mount(t, {
    models: {
      parakeet: { state: "missing" },
      whisper: { state: "downloading", fraction: 0.35 },
      downloadMb: 600,
    },
  });
  await settle();
  const dlBtn = button(el, "Download");
  assert.ok(dlBtn, "Download button still visible");
  assert.equal(
    dlBtn.disabled,
    true,
    "Download disabled while other model downloads",
  );
  assert.match(el.textContent, /Aguarde o outro download terminar\./);

  emit("speech-models", {
    parakeet: { state: "missing" },
    whisper: { state: "ready" },
    downloadMb: 600,
  });
  await settle();
  const enabledBtn = button(el, "Download");
  assert.equal(
    Boolean(enabledBtn.disabled),
    false,
    "Download re-enables once other finishes",
  );
});
