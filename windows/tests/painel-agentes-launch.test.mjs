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
      case "launch_agents":
        return state.launchAgents ?? [];
      case "launch_session":
        return state.launchSession ?? { ok: true, error: null };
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

test("Agentes: detalhe aparece no topo por padrão e + Nova sessão expande, preserva rascunho e recolhe ao lançar", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const { Launch } = await import("../src/core/launch.ts");
  Launch.folder = "C:\\sintetico\\projeto-um";
  Launch.projects = ["C:\\sintetico\\projeto-um"];
  fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    launchAgents: [{ agent: "codex", available: true }],
    launchSession: { ok: true, error: null },
  });
  State.tasks = [task({ state: "approval" })];
  State.pendingApproval = {
    requestId: "req-1",
    sessionId: "sessao-sintetica",
    pillId: "agent_codex",
    tool: "Bash",
    command: "npm test",
  };
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();
  assert.equal(painel.area(), "agentes");

  // Por padrão o lançador fica recolhido e o detalhe (com permissão) fica no topo.
  assert.equal(page.find(".launch-big").length, 0, "lançador começa recolhido");
  assert.equal(
    page.find(".pn-perm").length,
    1,
    "cartão de permissão aparece direto no detalhe",
  );
  const [toggle] = page.find(".pn-launch-toggle");
  assert.ok(toggle, "botão + Nova sessão no cabeçalho de Sessões");
  assert.equal(toggle.textContent, "+ Nova sessão");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");

  // Clicar em + Nova sessão expande o cartão grande no topo do detalhe.
  toggle.fire("click");
  await flush();
  const big = page.find(".launch-big");
  assert.equal(big.length, 1, "um cartão grande no detalhe após expandir");
  const [card] = big;
  assert.equal(
    page.find(".pn-launch-toggle")[0].getAttribute("aria-expanded"),
    "true",
  );
  assert.ok(card.find(".launch-agent").length >= 1, "escolha do agente");
  assert.ok(card.find(".launch-folder-btn").length >= 1, "botão de pasta");
  assert.ok(card.find(".launch-recent").length >= 1, "projetos recentes");
  const [input] = card.find(".chat-input");
  assert.ok(input, "campo do que o agente deve fazer");
  assert.ok(
    page.find(".pn-detail")[0].contains(card),
    "o cartão está dentro do detalhe",
  );

  // Digita, recolhe e reabre: o mesmo elemento e o rascunho continuam preservados.
  input.value = "Revisar o README do projeto sintetico";
  page.find(".pn-launch-toggle")[0].fire("click");
  await flush();
  assert.equal(
    page.find(".launch-big").length,
    0,
    "recolheu ao clicar novamente no gatilho",
  );
  page.find(".pn-launch-toggle")[0].fire("click");
  await flush();
  const afterReopen = page.find(".launch-big");
  assert.equal(afterReopen.length, 1, "reabriu o mesmo cartão");
  assert.equal(
    afterReopen[0],
    card,
    "o mesmo elemento .launch-big (não foi recriado)",
  );
  assert.equal(
    afterReopen[0].find(".chat-input")[0],
    input,
    "o mesmo campo de texto",
  );
  assert.equal(
    input.value,
    "Revisar o README do projeto sintetico",
    "o texto digitado continua no campo",
  );

  // Também sobrevive a um redesenho/sync enquanto aberto.
  painel.select("agentes");
  await flush();
  painel.sync();
  await flush();
  assert.equal(page.find(".launch-big")[0], card);
  assert.equal(input.value, "Revisar o README do projeto sintetico");

  // Lançar com sucesso recolhe o formulário automaticamente.
  card.find(".launch-send")[0].fire("click");
  await flush();
  assert.equal(
    page.find(".launch-big").length,
    0,
    "recolheu automaticamente após lançar",
  );
  assert.equal(
    page.find(".pn-launch-toggle")[0].getAttribute("aria-expanded"),
    "false",
  );
});

test("Agentes: Esc fecha primeiro o menu do lançador, depois o lançador, e só então o painel", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    launchAgents: [
      { agent: "claude", available: true },
      { agent: "codex", available: true },
    ],
  });
  State.tasks = [task()];
  const { painel, calls, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  page.find(".pn-launch-toggle")[0].fire("click");
  await flush();
  const [card] = page.find(".launch-big");
  card.find(".launch-agent")[0].fire("click");
  assert.ok(
    card.find(".launch-body")[0].classList.contains("choosing"),
    "menu de agentes aberto",
  );

  const pressEsc = () => {
    const ev = {
      key: "Escape",
      preventDefault() {},
      stopImmediatePropagation() {},
      stopPropagation() {},
    };
    for (const fn of keyHandlers) fn(ev);
  };

  // 1º Esc: fecha só o menu.
  pressEsc();
  assert.ok(
    !card.find(".launch-body")[0].classList.contains("choosing"),
    "menu fechado no 1º Esc",
  );
  assert.equal(page.find(".launch-big").length, 1, "lançador continua aberto");
  assert.equal(calls.close, 0, "painel não fechou");

  // 2º Esc: recolhe o lançador.
  pressEsc();
  assert.equal(
    page.find(".launch-big").length,
    0,
    "lançador recolhido no 2º Esc",
  );
  assert.equal(calls.close, 0, "painel ainda não fechou");

  // 3º Esc: fecha o painel.
  pressEsc();
  assert.equal(calls.close, 1, "painel fechado no 3º Esc");
});
