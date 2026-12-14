// Corrida do painel grande: fechar e reabrir em menos de PAINEL_SHRINK_MS não pode deixar a forma
// grande numa janela pequena. O Rust demora a responder ao "expandir"; o timer de encolher não pode
// devolver a janela ao tamanho normal enquanto a abertura está em andamento.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { internals } from "./tauri.mjs";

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

const { State } = await import("../src/core/state.ts");
const { Island } = await import("../src/island/island.ts");

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

test("fechar e reabrir o painel em 300 ms termina com a janela grande", async () => {
  const defaultInvoke = internals.invoke;
  const log = [];
  let expands = 0;
  internals.metadata = {
    currentWindow: { label: "main" },
    currentWebview: { label: "main" },
  };
  // A 1ª abertura responde na hora; a reabertura só responde 600 ms depois (setTimeout falso).
  internals.invoke = (cmd) => {
    if (cmd === "painel_expandir") {
      log.push(cmd);
      const demora = expands++ === 0 ? 0 : 600;
      return new Promise((resolve) =>
        setTimeout(() => resolve({ width: 900, height: 600 }), demora),
      );
    }
    if (cmd === "painel_recolher") log.push(cmd);
    return Promise.resolve(null);
  };
  globalThis.requestAnimationFrame = () => 1;
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] }); // o painel aberto atualiza por setInterval
  try {
    State.mode = "expanded";
    State.view = "overview";
    const island = new Island(dom.root());

    const first = island.openPainel();
    await flush();
    await new Promise((r) => setImmediate(r));
    await flush();
    mock.timers.tick(0);
    await first;
    assert.equal(State.view, "painel");

    island.closePainel(); // agenda o encolher da janela em 600 ms
    mock.timers.tick(300);
    State.mode = "expanded"; // o dono reabre a ilha com o mouse
    State.view = "overview";
    const second = island.openPainel(); // reabre em 300 ms; o Rust ainda demora 600 ms
    await flush();
    mock.timers.tick(300); // o timer de encolher (600 ms) vence durante o await
    await flush();
    mock.timers.tick(300); // o Rust responde
    await second;
    await flush();
    mock.timers.tick(2000);
    await flush();

    assert.equal(State.view, "painel");
    assert.equal(
      log.at(-1),
      "painel_expandir",
      `a janela tem de terminar grande, mas o log foi ${log.join(",")}`,
    );
    assert.equal(log.filter((c) => c === "painel_recolher").length, 0);
  } finally {
    mock.timers.reset();
    internals.invoke = defaultInvoke;
    delete internals.metadata;
  }
});

test("primeira abertura preguiçosa preenche .pn-tabs e #pn-body em Meu dia sem State.notify() manual, e openPainelAt abre em Conversas", async () => {
  const defaultInvoke = internals.invoke;
  internals.metadata = {
    currentWindow: { label: "main" },
    currentWebview: { label: "main" },
  };
  internals.invoke = (cmd) => {
    if (cmd === "painel_expandir")
      return Promise.resolve({ width: 900, height: 600 });
    if (cmd === "painel_board")
      return Promise.resolve({ available: true, brain: "ok", cards: [] });
    if (cmd === "painel_mail_state") return Promise.resolve("ok");
    return Promise.resolve(null);
  };
  globalThis.requestAnimationFrame = () => 1;
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  try {
    const island = new Island(dom.root());
    island.alert("overview");
    await island.openPainel();
    await flush();
    const painel = await island.views.ensure("painel");
    await flush();

    assert.equal(State.view, "painel");
    assert.equal(painel.area(), "dia");
    assert.ok(
      painel.el.find(".pn-tabs")[0].children.length > 0,
      ".pn-tabs preenchido na primeira abertura preguiçosa",
    );
    assert.ok(
      painel.el.querySelector("#pn-body").children.length > 0,
      "#pn-body preenchido na primeira abertura preguiçosa",
    );

    island.closePainel();
    await flush();
    island.alert("overview");
    await island.openPainelAt("whatsapp");
    await flush();
    assert.equal(painel.area(), "whatsapp");

    island.closePainel();
    await flush();
    island.alert("overview");
    await island.openPainel();
    await flush();
    assert.equal(painel.area(), "whatsapp");

    island.closePainel();
    await flush();

    // Primeira carga preguiçosa direto em uma aba específica (openPainelAt).
    const freshIsland = new Island(dom.root());
    freshIsland.alert("overview");
    await freshIsland.openPainelAt("whatsapp");
    await flush();
    const freshPainel = await freshIsland.views.ensure("painel");
    await flush();
    assert.equal(freshPainel.area(), "whatsapp");
    assert.ok(freshPainel.el.find(".pn-tabs")[0].children.length > 0);
    assert.ok(freshPainel.el.querySelector("#pn-body").children.length > 0);
    freshIsland.closePainel();
    await flush();
  } finally {
    mock.timers.reset();
    internals.invoke = defaultInvoke;
    delete internals.metadata;
  }
});
