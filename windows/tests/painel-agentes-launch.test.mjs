// A aba Agentes do painel grande: o cartão "Nova sessão" (o mesmo da ilha, em tamanho grande) fica no
// topo do detalhe e é reposto a cada desenho, sem perder o texto digitado. Dados sintéticos e o Rust de mentira.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
const keyHandlers = [];
window.addEventListener = (type, fn) => {
  if (type === "keydown") keyHandlers.push(fn);
};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { buildPainel } = await import("../src/painel/painel.ts");
const { State } = await import("../src/core/state.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;

const task = (over = {}) => ({
  id: "agent_codex",
  name: "Codex",
  color: "#2DD4BF",
  state: "working",
  stepIndex: 0,
  steps: ["Lê · main.rs"],
  source: "agent",
  isIntegration: false,
  sessionId: "sessao-sintetica",
  sessionCwd: "C:\\sintetico\\projeto-um",
  ...over,
});

function fakeRust(state) {
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:event|")) return originalInvoke(cmd, args);
    switch (cmd) {
      case "painel_board":
        return state.board;
      case "painel_mail_state":
        return state.mail ?? "ok";
      case "painel_messages":
        return state.messages;
      default:
        return undefined;
    }
  };
}

const mounted = [];

function mount() {
  const calls = { close: 0, decide: [], card: [], chat: 0 };
  const actions = {
    closePainel: () => calls.close++,
    decide: (d) => calls.decide.push(d),
    showCardFor: (id) => calls.card.push(id),
    openChat: () => calls.chat++,
  };
  const painel = buildPainel(actions);
  mounted.push(painel);
  return { painel, calls, page: painel.el };
}

function reset() {
  State.tasks = [];
  State.planUsage = null;
  State.codexPlanUsage = null;
  State.agyPlanUsage = null;
  State.pendingApproval = null;
  State.approvalQueue = [];
  State.mode = "hidden";
  State.view = "overview";
  keyHandlers.length = 0;
}

const finish = (t) =>
  t.after(() => {
    for (const p of mounted.splice(0)) p.setShown(false);
    internals.invoke = originalInvoke;
    setLanguage("en");
    reset();
  });

test("Agentes: o cartão Nova sessão grande fica no detalhe e sobrevive a um redesenho com o texto digitado", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  State.tasks = [task()];
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();
  assert.equal(painel.area(), "agentes");

  // O cartão grande com os controles da nova sessão: agente, pasta, recentes e o campo do que fazer.
  const big = page.find(".launch-big");
  assert.equal(big.length, 1, "um cartão grande no detalhe");
  const [card] = big;
  assert.ok(card.find(".launch-agent").length >= 1, "escolha do agente");
  assert.ok(card.find(".launch-folder-btn").length >= 1, "botão de pasta");
  assert.ok(card.find(".launch-recent").length >= 1, "projetos recentes");
  const [input] = card.find(".chat-input");
  assert.ok(input, "campo do que o agente deve fazer");
  // O cartão fica no detalhe (à direita), não na lista de sessões.
  assert.ok(
    page.find(".pn-detail")[0].contains(card),
    "o cartão está dentro do detalhe",
  );

  // Digita, e o painel redesenha (re-selecionar a aba e sincronizar): o mesmo elemento, com o texto.
  input.value = "Revisar o README do projeto sintetico";
  painel.select("agentes");
  await flush();
  painel.sync();
  await flush();
  const after = page.find(".launch-big");
  assert.equal(after.length, 1, "continua um cartão só depois do redesenho");
  assert.equal(
    after[0],
    card,
    "o mesmo elemento .launch-big (não foi recriado)",
  );
  assert.equal(
    after[0].find(".chat-input")[0],
    input,
    "o mesmo campo de texto",
  );
  assert.equal(
    input.value,
    "Revisar o README do projeto sintetico",
    "o texto digitado continua no campo",
  );
});
