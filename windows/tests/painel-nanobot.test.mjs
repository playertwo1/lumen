// NB1 e NB2 na aba Agentes: conversa com o nanobot como foco principal (envio,
// streaming, parar, limpar, persistência ao reabrir, avisos manuais quando
// nanobot ou Ollama não existem) e canto lateral compacto dos agentes.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush } from "./helpers.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
window.addEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { applyNanobotEvent, createNanobotViewState, isNanobotReady } =
  await import("../src/core/nanobot.ts");
const { buildPainel } = await import("../src/painel/painel.ts");
const { State } = await import("../src/core/state.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;

const readyStatus = (over = {}) => ({
  nanobotInstalled: true,
  ollamaReachable: true,
  usesLocalOllama: true,
  provider: "ollama",
  model: "ollama/llama3.2",
  configPath: "C:\\sintetico\\nanobot\\home\\config.json",
  running: false,
  busy: false,
  ephemeral: false,
  error: null,
  ...over,
});

function fakeRust(handlers = {}) {
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:event|")) return originalInvoke(cmd, args);
    if (handlers[cmd]) return handlers[cmd](args);
    switch (cmd) {
      case "painel_board":
        return { available: true, brain: "ok", cards: [] };
      case "painel_mail_state":
        return "ok";
      case "painel_messages":
        return [];
      case "openusage_cotas":
        return { estado: "indisponivel", contas: [] };
      default:
        return undefined;
    }
  };
}

const mounted = [];
function mount() {
  const painel = buildPainel({
    closePainel: () => {},
    decide: () => {},
    showCardFor: () => {},
    openChat: () => {},
  });
  mounted.push(painel);
  return { painel, page: painel.el };
}

function cleanup(t) {
  t.after(() => {
    for (const p of mounted.splice(0)) p.setShown(false);
    internals.invoke = originalInvoke;
    State.tasks = [];
    State.pendingApproval = null;
    State.approvalQueue = [];
    State.mode = "hidden";
    State.view = "overview";
    setLanguage("en");
  });
}

test("reducer do nanobot: start, delta, done e error sem duplicar mensagem", () => {
  let s = { ...createNanobotViewState(), status: readyStatus() };
  assert.equal(isNanobotReady(s.status), true);

  s = applyNanobotEvent(s, {
    kind: "start",
    messageId: "a-1",
    text: null,
    stopReason: null,
    error: null,
  });
  assert.equal(s.status.busy, true);
  assert.equal(s.streamingId, "a-1");

  s = applyNanobotEvent(s, {
    kind: "delta",
    messageId: "a-1",
    text: "Ol",
    stopReason: null,
    error: null,
  });
  s = applyNanobotEvent(s, {
    kind: "delta",
    messageId: "a-1",
    text: "á!",
    stopReason: null,
    error: null,
  });
  assert.equal(s.streamingText, "Olá!");

  s = applyNanobotEvent(s, {
    kind: "done",
    messageId: "a-1",
    text: "Olá!",
    stopReason: "end_turn",
    error: null,
  });
  assert.equal(s.status.busy, false);
  assert.equal(s.streamingId, null);
  assert.equal(s.messages.length, 1);
  assert.equal(s.messages[0].content, "Olá!");

  // Done repetido com o mesmo id não duplica.
  s = applyNanobotEvent(s, {
    kind: "done",
    messageId: "a-1",
    text: "Olá!",
    stopReason: "end_turn",
    error: null,
  });
  assert.equal(s.messages.length, 1);

  s = applyNanobotEvent(s, {
    kind: "error",
    messageId: "a-2",
    text: null,
    stopReason: null,
    error: "falha simulada",
  });
  assert.equal(s.error, "falha simulada");
  assert.equal(s.status.busy, false);
});

test("NB1/NB2: aba Agentes abre na conversa com o nanobot, envia, recebe streaming, para e mantém o canto compacto", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  const history = [
    { id: "m-1", role: "user", content: "Oi nanobot", ts: 1 },
    { id: "m-2", role: "assistant", content: "Olá! Como ajudo?", ts: 2 },
  ];
  const sent = [];
  let stopped = 0;

  fakeRust({
    nanobot_state: () => ({ status: readyStatus(), messages: [...history] }),
    nanobot_send: (args) => {
      sent.push(args.text);
      const userMessage = {
        id: "m-3",
        role: "user",
        content: args.text,
        ts: 3,
      };
      history.push(userMessage);
      return { userMessage, assistantMessageId: "m-4" };
    },
    nanobot_stop: () => {
      stopped++;
    },
  });

  State.tasks = [
    {
      id: "agent_codex",
      name: "Codex",
      color: "#2DD4BF",
      state: "working",
      stepIndex: 0,
      steps: ["Edita · lib.rs"],
      source: "agent",
      isIntegration: false,
      sessionId: "sess-1",
      sessionCwd: "C:\\sintetico\\lumen",
    },
  ];

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  // NB1: abre direto na conversa com o nanobot e mostra histórico carregado.
  assert.equal(page.find(".pn-nb").length, 1);
  assert.ok(page.find(".pn-agent-nanobot")[0].classList.contains("on"));
  assert.match(page.find(".pn-nb-log")[0].textContent, /Oi nanobot/);
  assert.match(page.find(".pn-nb-log")[0].textContent, /Olá! Como ajudo\?/);

  // NB2: canto lateral compacto mostra nome, tarefa e estado do agente.
  assert.equal(page.find(".pn-nb-side").length, 1);
  const sideText = page.find(".pn-nb-side")[0].textContent;
  assert.match(sideText, /Codex/);
  assert.match(sideText, /Editou lib\.rs/);
  assert.match(sideText, /Trabalhando/);

  // Envia mensagem.
  const input = page.find(".pn-nb-input")[0];
  input.value = "Peça ao Codex revisar o teste";
  input.fire("input");
  page.find(".pn-nb-send")[0].fire("click");
  await flush();
  assert.deepEqual(sent, ["Peça ao Codex revisar o teste"]);

  // Streaming e botão Parar.
  emit("nanobot:event", {
    kind: "start",
    messageId: "m-4",
    text: null,
    stopReason: null,
    error: null,
  });
  emit("nanobot:event", {
    kind: "delta",
    messageId: "m-4",
    text: "Preparando proposta…",
    stopReason: null,
    error: null,
  });
  await flush();
  assert.match(page.find(".pn-nb-log")[0].textContent, /Preparando proposta…/);
  page.find(".pn-nb-stop")[0].fire("click");
  await flush();
  assert.equal(stopped, 1);

  emit("nanobot:event", {
    kind: "done",
    messageId: "m-4",
    text: "Proposta pronta.",
    stopReason: "end_turn",
    error: null,
  });
  await flush();
  assert.match(page.find(".pn-nb-log")[0].textContent, /Proposta pronta\./);

  // Fecha e reabre o painel: lê o histórico persistido de novo.
  history.push({
    id: "m-4",
    role: "assistant",
    content: "Proposta pronta.",
    ts: 4,
  });
  painel.setShown(false);
  painel.setShown(true);
  painel.select("agentes");
  await flush();
  assert.match(page.find(".pn-nb-log")[0].textContent, /Proposta pronta\./);
});

test("NB1: sem nanobot instalado ou sem Ollama, explica como instalar e desabilita envio", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  fakeRust({
    nanobot_state: () => ({
      status: readyStatus({ nanobotInstalled: false }),
      messages: [],
    }),
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();
  assert.match(
    page.find(".pn-nb")[0].textContent,
    /nanobot não está instalado/,
  );
  assert.match(
    page.find(".pn-nb")[0].textContent,
    /uv tool install nanobot-ai/,
  );
  assert.ok(
    page.find(".pn-nb-send")[0].disabled ||
      page.find(".pn-nb-send")[0].hasAttribute("disabled"),
    "envio desabilitado",
  );

  // Agora nanobot existe, mas Ollama local está desligado.
  fakeRust({
    nanobot_state: () => ({
      status: readyStatus({
        nanobotInstalled: true,
        ollamaReachable: false,
        ephemeral: true,
      }),
      messages: [],
    }),
  });
  page.find(".pn-nb-notice-actions")[0].find("BUTTON")[0].fire("click");
  await flush();
  assert.match(
    page.find(".pn-nb")[0].textContent,
    /Ollama local não está respondendo/,
  );
  assert.match(page.find(".pn-nb")[0].textContent, /ollama serve/);
  assert.match(page.find(".pn-nb")[0].textContent, /só em memória/);
  assert.ok(
    page.find(".pn-nb-send")[0].disabled ||
      page.find(".pn-nb-send")[0].hasAttribute("disabled"),
    "envio desabilitado",
  );
});
