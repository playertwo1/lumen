// A cutucada de compromisso (o aviso de 10 min virou fala) abre a fala sem som, como o aviso que ela
// substitui (revealSilently não toca o peek). Driven through the real Island with the sound mocked.

// The Lumen flag is read once, when i18n loads: set it before anything imports the island.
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
window.addEventListener ??= () => {};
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
let silencio = false;
internals.invoke = async (cmd) => {
  if (cmd === "proativo_em_silencio") {
    if (silencio instanceof Error) throw silencio;
    return silencio;
  }
  return null;
};

test("a cutucada de compromisso abre a fala sem som", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const played = [];
  mock.method(Sound, "play", (name) => played.push(name));
  try {
    silencio = false;
    State.mode = "hidden";
    State.view = "overview";
    State.paused = false;
    State.pendingApproval = null;
    State.quietApp = false;
    State.settings.falaCutucadas = true;
    State.settings.falaCaladas = {};
    const now = Date.now();
    const island = new Island(dom.root());
    await island.eventHeadsUp({
      id: "e1",
      title: "Revisão",
      startMs: now + 10 * 60_000,
      endMs: now + 40 * 60_000,
      source: "google",
      allDay: false,
      tz: null,
      link: null,
    });
    assert.equal(State.view, "fala");
    assert.equal(State.mode, "expanded");
    assert.deepEqual(
      played.filter((n) => n === "open" || n === "peek"),
      [],
      "sem o som de abrir nem o peek",
    );
  } finally {
    mock.timers.reset();
    mock.restoreAll();
  }
});

test("no silêncio configurado ou erro da ponte o aviso de 10 min não abre fala nem aviso compacto", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  try {
    for (const estado of [true, null, new Error("ponte falhou")]) {
      silencio = estado;
      State.mode = "hidden";
      State.view = "overview";
      State.paused = false;
      State.pendingApproval = null;
      State.quietApp = false;
      State.settings.falaCutucadas = true;
      State.settings.falaCaladas = {};
      const now = Date.now();
      const island = new Island(dom.root());
      await island.eventHeadsUp({
        id: "e2",
        title: "Reunião tarde",
        startMs: now + 10 * 60_000,
        endMs: now + 40 * 60_000,
        source: "google",
        allDay: false,
        tz: null,
        link: null,
      });
      assert.equal(State.view, "overview");
      assert.equal(State.mode, "hidden");
    }
  } finally {
    mock.timers.reset();
    mock.restoreAll();
    internals.invoke = defaultInvoke;
  }
});
