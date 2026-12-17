// "Concluir" num cartão do Orbit no painel grande (aba Quadro) precisa do clique de aprovação da M1, e
// essa aprovação chega pela ilha. Antes, ela tirava o painel da frente e, depois do "Permitir", a ilha
// voltava ao início: o dono ficava sem o quadro e a conclusão era recebida por um painel fechado.
// Agora, quando a aprovação chega com o painel grande à mostra, o painel volta à aba em que estava.
// Dados sintéticos; o Rust (o Orbit de verdade) não entra aqui.

import { after, afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT" },
});
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ ??= { unregisterListener() {} };
installFakeDom();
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
document.visibilityState = "hidden";

const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");
const { registerHookHandlers } = await import("../src/island/hooks.ts");
const { Island } = await import("../src/island/island.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");

const defaultInvoke = internals.invoke;
const realPerfNow = performance.now.bind(performance);
const realRaf = globalThis.requestAnimationFrame;
let nowMs = 1_000;

const flush = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r));
};
const advanceClock = (ms) => {
  nowMs += ms;
};

const ORBIT_CARD = {
  id: "orbit-41",
  orbitId: 41,
  column: "precisa",
  title: "Enviar o relatório sintético",
  clientId: null,
  clientName: "Cliente Sintetico",
  dueOn: "2026-12-10",
  dueTime: null,
  priority: null,
  overdue: true,
  daysOverdue: 5,
  done: false,
  canComplete: true,
  moveToken: "tok-orbit-41",
};

const orbitApprovalPayload = (requestId) => ({
  hook_event_name: "PermissionRequest",
  request_id: requestId,
  session_id: "mochi",
  coucou_kind: "mochi_tool",
  tool_name: "orbit_concluir_pendencia",
  mochi_summary: "Concluir esta pendência no Orbit.",
  mochi_risk: "medium",
  mochi_allow_always: true,
  tool_input: { command: "Concluir esta pendência no Orbit." },
});

function approvalAllowButton(island, root) {
  island.syncDom();
  const view = [...root.walk()].find(
    (el) => el.classList.contains("view") && el.classList.contains("on"),
  );
  assert.ok(view, "a aprovação deve estar numa view ativa");
  const actions = view.querySelector(".actions");
  assert.ok(actions, "a aprovação tem linha de botões");
  // Ordem: Negar, Permitir, Sempre permitir.
  return actions.find("button")[1];
}

beforeEach(() => {
  setLanguage("en");
  nowMs = 1_000;
  performance.now = () => nowMs;
  globalThis.requestAnimationFrame = () => 1;
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  calls.length = 0;
  internals.metadata = {
    currentWindow: { label: "island" },
    currentWebview: { label: "island" },
  };
  State.settings = {
    ...DEFAULT_SETTINGS,
    mochiReactsToPc: false,
    closedIsland: "hidden",
  };
  State.tasks = [];
  State.mode = "expanded";
  State.view = "overview";
  State.paused = false;
  State.isPinned = false;
  State.pendingApproval = null;
  State.approvalQueue = [];
  State.focusBeforeApproval = null;
  internals.invoke = (cmd, args) => {
    if (cmd.startsWith("plugin:")) return defaultInvoke(cmd, args);
    calls.push([cmd, args]);
    if (cmd === "painel_expandir")
      return Promise.resolve({ width: 900, height: 600 });
    if (cmd === "painel_board")
      return Promise.resolve({
        available: true,
        brain: "ok",
        cards: [
          {
            id: ORBIT_CARD.id,
            kind: "orbit",
            column: "precisa",
            title: ORBIT_CARD.title,
            group: false,
            summary: null,
            summaryParts: [],
            sources: [],
            draft: null,
            draftExpiresAt: null,
            receipt: null,
            lastTs: 0,
            status: "ready",
            moveToken: "",
            mail: null,
          },
        ],
      });
    if (cmd === "painel_orbit_cards") return Promise.resolve([ORBIT_CARD]);
    if (cmd === "painel_mail_state") return Promise.resolve("ok");
    return Promise.resolve(null);
  };
});

afterEach(async () => {
  mock.timers.runAll();
  mock.timers.reset();
  await flush();
  performance.now = realPerfNow;
  globalThis.requestAnimationFrame = realRaf;
});

after(() => {
  delete internals.metadata;
});

test("Concluir do Orbit no Quadro: a aprovação tira o painel só enquanto espera; depois do Permitir ele volta à aba Quadro", async () => {
  const root = document.createElement("div");
  const island = new Island(root);
  registerHookHandlers(island);
  await flush();

  await island.openPainelAt("quadro");
  await flush();
  assert.equal(
    State.view,
    "painel",
    "o painel grande está aberto na aba Quadro",
  );

  // O Lumen pede a aprovação do "Concluir" (a ilha recebe o pedido da M1).
  emit("hook", orbitApprovalPayload("orbit-q1"));
  assert.ok(State.pendingApproval, "a aprovação está pendente");

  const allow = approvalAllowButton(island, root);
  advanceClock(700); // passa a guarda de um cartão recém-aberto
  allow.fire("click");
  await flush();
  mock.timers.tick(500);
  await flush();

  assert.deepEqual(
    sent("approval_decision"),
    [{ requestId: "orbit-q1", decision: "allow" }],
    "o clique manda o Permitir",
  );
  assert.equal(State.pendingApproval, null, "a aprovação foi respondida");
  assert.equal(
    State.view,
    "painel",
    "depois da aprovação o painel volta, para o dono ver o Quadro com o Orbit atualizado",
  );
  const painel = await island.views.ensure("painel");
  assert.equal(painel.area(), "quadro", "volta na aba Quadro");
});
