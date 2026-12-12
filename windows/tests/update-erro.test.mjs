// O cartão da ilha quando a atualização não termina (src/views/update.ts): o Lumen continua na versão
// atual, o cartão diz isso e oferece "Tentar de novo", que pede ao Rust para instalar de novo (o download
// parado continua de onde parou, em update.rs).

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, resetCalls } from "./tauri.mjs";

const { root: _root } = installFakeDom();
document.addEventListener = () => {};
document.documentElement = { lang: "pt-BR" };

const { NO_UPDATE } = await import("../src/core/update.ts");
const { Updates } = await import("../src/island/update.ts");
const { buildUpdate } = await import("../src/views/update.ts");

const OUT = {
  ...NO_UPDATE,
  consent: true,
  current: "0.7.59",
  latest: {
    version: "0.7.60",
    headline: null,
    pageUrl: "https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.60",
  },
  canInstall: true,
};

const original = internals.invoke;

beforeEach(async () => {
  resetCalls();
  internals.invoke = async (cmd, args) => {
    if (cmd === "update_status") return { ...OUT };
    return original(cmd, args);
  };
  await Updates.register({ alert() {}, collapse() {}, emote() {} });
});

function errorCard(message, canInstall = true) {
  emit("update-status", {
    ...OUT,
    canInstall,
    phase: { kind: "error", message },
  });
  const view = buildUpdate();
  view.sync();
  return view.el;
}

const labels = (el) => el.find("button").map((b) => b.textContent);

test("a atualização que não termina diz isso, oferece Tentar de novo e mostra o motivo", () => {
  const el = errorCard(
    "O instalador não terminou. O Lumen continua na versão atual.",
  );
  assert.match(el.textContent, /A atualização não terminou/);
  assert.match(el.textContent, /O Lumen continua na versão atual/);
  assert.deepEqual(labels(el), ["Tentar de novo", "Baixar pelo GitHub", "OK"]);
});

test("Tentar de novo pede a instalação outra vez ao Rust", () => {
  const el = errorCard("O download foi interrompido.");
  el.find("button")
    .find((b) => b.textContent === "Tentar de novo")
    .fire("click");
  assert.ok(calls.some(([cmd]) => cmd === "update_install"));
});

test("sem instalador neste computador o cartão só oferece a página do GitHub", () => {
  const el = errorCard("x", false);
  assert.deepEqual(labels(el), ["Baixar pelo GitHub", "OK"]);
});
