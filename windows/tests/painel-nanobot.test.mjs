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

const sampleProviders = (over = {}) => [
  {
    id: "openai_codex",
    cliName: "openai-codex",
    label: "ChatGPT / Codex",
    kind: "oauth",
    defaultModel: "openai-codex/gpt-5.6-sol",
    defaultApiBase: "",
    apiBase: "",
    requiresApiBase: false,
    configured: false,
    ...(over.openai_codex ?? {}),
  },
  {
    id: "xai_grok",
    cliName: "xai-grok",
    label: "xAI Grok",
    kind: "oauth",
    defaultModel: "xai-grok/grok-4.6",
    defaultApiBase: "",
    apiBase: "",
    requiresApiBase: false,
    configured: false,
    ...(over.xai_grok ?? {}),
  },
  {
    id: "github_copilot",
    cliName: "github-copilot",
    label: "GitHub Copilot",
    kind: "oauth",
    defaultModel: "github-copilot/gpt-5.4-mini",
    defaultApiBase: "",
    apiBase: "",
    requiresApiBase: false,
    configured: false,
    ...(over.github_copilot ?? {}),
  },
  {
    id: "anthropic",
    cliName: "anthropic",
    label: "Anthropic",
    kind: "api_key",
    defaultModel: "anthropic/claude-sonnet-4-5",
    defaultApiBase: "",
    apiBase: "",
    requiresApiBase: false,
    configured: false,
    ...(over.anthropic ?? {}),
  },
  {
    id: "custom",
    cliName: "custom",
    label: "OpenAI-compatible",
    kind: "api_key",
    defaultModel: "custom/model",
    defaultApiBase: "",
    apiBase: "",
    requiresApiBase: true,
    configured: false,
    ...(over.custom ?? {}),
  },
  {
    id: "ollama",
    cliName: "ollama",
    label: "Ollama",
    kind: "local",
    defaultModel: "ollama/llama3.2",
    defaultApiBase: "http://127.0.0.1:11434/v1",
    apiBase: "http://127.0.0.1:11434/v1",
    requiresApiBase: false,
    configured: true,
    ...(over.ollama ?? {}),
  },
  {
    id: "lm_studio",
    cliName: "lm_studio",
    label: "LM Studio",
    kind: "local",
    defaultModel: "lm_studio/local-model",
    defaultApiBase: "http://127.0.0.1:1234/v1",
    apiBase: "http://127.0.0.1:1234/v1",
    requiresApiBase: false,
    configured: true,
    ...(over.lm_studio ?? {}),
  },
];

const readyStatus = (over = {}) => ({
  nanobotInstalled: true,
  ollamaReachable: true,
  usesLocalOllama: true,
  provider: "ollama",
  model: "ollama/llama3.2",
  apiBase: "http://127.0.0.1:11434/v1",
  configPath: "C:\\sintetico\\nanobot\\home\\config.json",
  running: false,
  busy: false,
  ephemeral: false,
  error: null,
  providers: sampleProviders(),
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

test("seletor de modelo: abre painel com os três tipos, salva chave/modelo, apaga chave e inicia login", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  let currentStatus = readyStatus({
    providers: sampleProviders({ openai_codex: { configured: true } }),
  });
  const calls = [];

  fakeRust({
    nanobot_state: () => ({ status: currentStatus, messages: [] }),
    nanobot_save_key: (args) => {
      calls.push(["save_key", args.provider]);
      assert.equal(args.apiKey, "sk-sintetico-123");
      currentStatus = readyStatus({
        providers: sampleProviders({
          openai_codex: { configured: true },
          anthropic: { configured: true },
        }),
      });
      return currentStatus;
    },
    nanobot_delete_key: (args) => {
      calls.push(["delete_key", args.provider]);
      currentStatus = readyStatus({
        providers: sampleProviders({ openai_codex: { configured: true } }),
      });
      return currentStatus;
    },
    nanobot_set_model: (args) => {
      calls.push(["set_model", args.provider, args.model, args.apiBase]);
      currentStatus = readyStatus({
        provider: args.provider,
        model: args.model,
        usesLocalOllama: false,
        providers: sampleProviders({
          openai_codex: { configured: true },
          anthropic: { configured: true },
        }),
      });
      return currentStatus;
    },
    nanobot_login: (args) => {
      calls.push(["login", args.provider, args.model]);
      return currentStatus;
    },
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  page.find(".pn-nb-model-btn")[0].fire("click");
  await flush();

  const pickerText = page.find(".pn-nb-picker")[0].textContent;
  assert.match(pickerText, /Assinatura \(login\)/);
  assert.match(
    pickerText,
    /Claude por assinatura não existe no nanobot: só chave de API/,
  );
  assert.match(pickerText, /Chave de API/);
  assert.match(pickerText, /Local/);
  assert.match(pickerText, /Pronto/);

  // Seleciona Anthropic, salva chave e garante que o valor não fica no DOM.
  page
    .find(".pn-nb-provider")
    .find((el) => el.getAttribute("data-provider") === "anthropic")
    .fire("click");
  await flush();
  const keyInput = page.find(".pn-nb-key-input")[0];
  keyInput.value = "sk-sintetico-123";
  page.find(".pn-nb-save-key-btn")[0].fire("click");
  await flush();
  assert.ok(
    !page.find(".pn-nb-picker")[0].textContent.includes("sk-sintetico-123"),
  );
  assert.equal(page.find(".pn-nb-delete-key-btn").length, 1);

  // Salva o modelo.
  const modelInput = page.find(".pn-nb-model-input")[0];
  modelInput.value = "anthropic/claude-sonnet-4-5";
  modelInput.fire("input");
  page.find(".pn-nb-save-model-btn")[0].fire("click");
  await flush();

  // Apaga a chave.
  page.find(".pn-nb-delete-key-btn")[0].fire("click");
  await flush();
  assert.equal(page.find(".pn-nb-delete-key-btn").length, 0);

  // Inicia login OAuth para ChatGPT / Codex.
  page
    .find(".pn-nb-provider")
    .find((el) => el.getAttribute("data-provider") === "openai_codex")
    .fire("click");
  await flush();
  page.find(".pn-nb-login-btn")[0].fire("click");
  await flush();

  assert.deepEqual(calls, [
    ["save_key", "anthropic"],
    ["set_model", "anthropic", "anthropic/claude-sonnet-4-5", null],
    ["delete_key", "anthropic"],
    ["login", "openai-codex", "openai-codex/gpt-5.6-sol"],
  ]);
});

test("NB4: nota de desfecho aparece na conversa distinta de fala do dono e do nanobot", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  let s = { ...createNanobotViewState(), status: readyStatus() };
  s = applyNanobotEvent(s, {
    kind: "note",
    messageId: "n-1",
    text: "Pedido para Codex (prop-1): negado pelo dono.",
    stopReason: null,
    error: null,
  });
  assert.equal(s.status.busy, false);
  assert.equal(s.streamingId, null);
  assert.equal(s.messages.length, 1);
  assert.equal(s.messages[0].role, "note");
  // Evento duplicado não duplica a nota.
  s = applyNanobotEvent(s, {
    kind: "note",
    messageId: "n-1",
    text: "Pedido para Codex (prop-1): negado pelo dono.",
    stopReason: null,
    error: null,
  });
  assert.equal(s.messages.length, 1);

  fakeRust({
    nanobot_state: () => ({
      status: readyStatus(),
      messages: [
        { id: "u-1", role: "user", content: "Pede para o Codex", ts: 1 },
      ],
    }),
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  emit("nanobot:event", {
    kind: "note",
    messageId: "n-2",
    text: "Pedido para Codex (prop-2): aprovado e sessão aberta.",
    stopReason: null,
    error: null,
  });
  await flush();

  const msgs = page.find(".pn-nb-msg");
  const notes = msgs.filter((el) => el.getAttribute("data-role") === "note");
  const users = msgs.filter((el) => el.getAttribute("data-role") === "user");
  const assistants = msgs.filter(
    (el) => el.getAttribute("data-role") === "assistant",
  );
  assert.equal(notes.length, 1);
  assert.ok(notes[0].classList.contains("note"));
  assert.match(notes[0].textContent, /prop-2.*aprovado/);
  assert.equal(users.length, 1);
  assert.equal(assistants.length, 0);
});

test("falha em nanobot_send remove mensagem temporária, restaura rascunho e mantém histórico igual ao nanobot_state", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  const persisted = [
    { id: "m-1", role: "user", content: "Oi", ts: 1 },
    { id: "m-2", role: "assistant", content: "Olá!", ts: 2 },
  ];

  fakeRust({
    nanobot_state: () => ({ status: readyStatus(), messages: [...persisted] }),
    nanobot_send: () => Promise.reject(new Error("tempo esgotado no provedor")),
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  const input = page.find(".pn-nb-input")[0];
  input.value = "Pergunta que falhou";
  input.fire("input");
  page.find(".pn-nb-send")[0].fire("click");
  await flush();

  // Mensagem falhada não aparece no log e o rascunho volta para o campo de texto.
  const logText = page.find(".pn-nb-log")[0].textContent;
  assert.ok(!logText.includes("Pergunta que falhou"));
  assert.equal(page.find(".pn-nb-msg").length, 2);
  assert.equal(page.find(".pn-nb-input")[0].value, "Pergunta que falhou");
  assert.match(
    page.find(".pn-nb-error")[0].textContent,
    /demorou demais para responder/,
  );
  assert.equal(page.find(".pn-nb-send").length, 1);
  assert.ok(
    !page.find(".pn-nb-send")[0].disabled &&
      !page.find(".pn-nb-send")[0].hasAttribute("disabled"),
    "botão Enviar deve estar habilitado para tentar novamente",
  );

  // Recarregar o painel (nanobot_state) continua sem nenhuma mensagem fantasma.
  painel.setShown(false);
  painel.setShown(true);
  painel.select("agentes");
  await flush();
  assert.equal(page.find(".pn-nb-msg").length, 2);
  assert.ok(
    !page.find(".pn-nb-log")[0].textContent.includes("Pergunta que falhou"),
  );
});

test("usuário pode recuperar turno travado ou ocupado em nanobotPane usando Parar e limpar sem reiniciar o Lumen", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  let cleared = 0;
  let rejectPendingSend = null;

  fakeRust({
    nanobot_state: () => ({
      status: readyStatus({ busy: false }),
      messages: [{ id: "m-1", role: "user", content: "Anterior", ts: 1 }],
    }),
    nanobot_send: () =>
      new Promise((_resolve, reject) => {
        rejectPendingSend = reject;
      }),
    nanobot_clear: () => {
      cleared++;
      // Simula o backend encerrando o turno pendente ao limpar.
      rejectPendingSend?.(new Error("processo nanobot encerrado"));
    },
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  const input = page.find(".pn-nb-input")[0];
  input.value = "Turno que vai travar";
  input.fire("input");
  page.find(".pn-nb-send")[0].fire("click");
  await flush();

  emit("nanobot:event", {
    kind: "start",
    messageId: "m-hang",
    text: null,
    stopReason: null,
    error: null,
  });
  await flush();

  // Mesmo ocupado, o botão de limpar segue habilitado como "Parar e limpar".
  const clearBtn = page.find(".pn-nb-clear")[0];
  assert.ok(clearBtn, "botão Parar e limpar deve existir enquanto ocupado");
  assert.ok(
    !clearBtn.disabled && !clearBtn.hasAttribute("disabled"),
    "botão Parar e limpar não deve ficar desabilitado enquanto ocupado",
  );
  assert.match(clearBtn.textContent, /Parar e limpar/);

  clearBtn.fire("click");
  await flush();

  assert.equal(cleared, 1);
  assert.equal(page.find(".pn-nb-msg").length, 0);
  assert.equal(page.find(".pn-nb-stop").length, 0);
  assert.equal(page.find(".pn-nb-send").length, 1);
  assert.ok(
    !page.find(".pn-nb-input")[0].disabled &&
      !page.find(".pn-nb-input")[0].hasAttribute("disabled"),
    "campo de entrada deve ficar desbloqueado após limpar",
  );
  assert.equal(page.find(".pn-nb-error").length, 0);
});
