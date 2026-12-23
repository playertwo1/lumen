// Esc com o painel grande aberto e uma aprovação pendente: a ilha não dobra a aprovação
// junto com o painel (um Esc, uma ação). Fora do painel, a aprovação continua dobrando.

globalThis.__LUMEN_WINDOWS__ = true;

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
const teclasNaJanela = [];
const addEventListenerBase = window.addEventListener;
window.addEventListener = (type, fn, opts) => {
  if (type === "keydown") teclasNaJanela.push(fn);
  return addEventListenerBase?.call(window, type, fn, opts);
};
window.removeEventListener ??= () => {};
window.dispatchEvent ??= () => true;
window.innerWidth ??= 720;
window.devicePixelRatio ??= 1;
document.addEventListener ??= () => {};
document.removeEventListener ??= () => {};
globalThis.requestAnimationFrame = () => 1;

const { State } = await import("../src/core/state.ts");
const { Sound } = await import("../src/core/sound.ts");
const { Island } = await import("../src/island/island.ts");

internals.metadata = {
  currentWindow: { label: "island" },
  currentWebview: { label: "island" },
};
const defaultInvoke = internals.invoke;
internals.invoke = async (cmd, args) => {
  if (cmd === "proativo_em_silencio") return false;
  return defaultInvoke(cmd, args);
};

function esc() {
  const ev = {
    key: "Escape",
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
  for (const fn of teclasNaJanela) fn(ev);
  return ev;
}

function preparar(view) {
  // Timers simulados: os da ilha não podem manter o processo de testes vivo.
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  mock.method(Sound, "play", () => {});
  State.mode = "expanded";
  State.view = view;
  State.paused = false;
  State.isPinned = false;
  State.quietApp = false;
  State.pendingApproval = {
    id: "ap-1",
    tool: "shell",
    summary: "Executar comando sintético",
    risk: "low",
  };
  teclasNaJanela.length = 0;
  const island = new Island(dom.root());
  const dobrou = { n: 0 };
  mock.method(island, "foldApproval", () => {
    dobrou.n++;
  });
  return { island, dobrou };
}

test("Esc com o painel grande aberto e aprovação pendente: a ilha não dobra a aprovação", () => {
  try {
    const { dobrou } = preparar("painel");
    esc();
    assert.equal(
      dobrou.n,
      0,
      "o painel fecha sozinho; a aprovação não é dobrada junto",
    );
  } finally {
    mock.timers.reset();
    mock.restoreAll();
  }
});

test("controle: fora do painel, Esc com aprovação pendente ainda dobra a aprovação", () => {
  try {
    const { dobrou } = preparar("overview");
    esc();
    assert.equal(dobrou.n, 1);
  } finally {
    mock.timers.reset();
    mock.restoreAll();
  }
});
