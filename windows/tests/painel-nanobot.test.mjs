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

test("delegação inline: transições de estado, tool_call/tool_call_update, guarda de clique e erro exato", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  // 1) Reducer: tool_call, tool_call_update e todas as transições de delegation_status.
  let s = { ...createNanobotViewState(), status: readyStatus() };
  s = applyNanobotEvent(s, {
    kind: "tool_call",
    messageId: "m-1",
    text: null,
    stopReason: null,
    error: null,
    toolCall: {
      toolCallId: "tc-1",
      title: "propor_delegacao",
      status: "pending",
      kind: "execute",
    },
  });
  assert.equal(s.toolCalls.length, 1);
  assert.equal(s.toolCalls[0].title, "propor_delegacao");
  assert.equal(s.toolCalls[0].status, "pending");

  s = applyNanobotEvent(s, {
    kind: "tool_call_update",
    messageId: "m-1",
    text: null,
    stopReason: null,
    error: null,
    toolCall: {
      toolCallId: "tc-1",
      title: null,
      status: "completed",
      kind: null,
    },
  });
  assert.equal(s.toolCalls.length, 1);
  assert.equal(s.toolCalls[0].title, "propor_delegacao");
  assert.equal(s.toolCalls[0].status, "completed");

  const baseCard = {
    propostaId: "prop-10",
    requestId: "mochi-99-1",
    agente: "codex",
    rotulo: "Codex",
    pasta: "C:\\sintetico\\repo-demo",
    tarefa: "Corrigir testes de integração completos sem truncar este texto.",
    error: null,
  };
  s = applyNanobotEvent(
    s,
    {
      kind: "delegation_status",
      messageId: null,
      text: null,
      stopReason: null,
      error: null,
      delegation: { ...baseCard, status: "pending" },
    },
    1000,
  );
  assert.equal(s.delegations.length, 1);
  assert.equal(s.delegations[0].status, "pending");
  assert.equal(s.delegations[0].shownAt, 1000);

  for (const status of [
    "started",
    "failed",
    "denied",
    "timed_out",
    "cancelled",
    "paused",
  ]) {
    s = applyNanobotEvent(
      s,
      {
        kind: "delegation_status",
        messageId: null,
        text: null,
        stopReason: null,
        error: status === "failed" ? "CLI não encontrada" : null,
        delegation: {
          ...baseCard,
          status,
          error: status === "failed" ? "CLI não encontrada" : null,
        },
      },
      2500,
    );
    assert.equal(s.delegations[0].status, status);
    assert.equal(s.delegations[0].shownAt, 1000);
  }

  // 2) UI inline na aba Agentes: renderiza agente, pasta, tarefa completa, CLICK_GUARD_MS e approval_decision.
  const decisions = [];
  fakeRust({
    nanobot_state: () => ({
      status: readyStatus(),
      messages: [],
      delegations: [],
    }),
    approval_decision: (args) => {
      decisions.push(args);
    },
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();
  assert.equal(State.painelNanobotVisible, true);

  // tool_call aparece em contexto durante o turno.
  emit("nanobot:event", {
    kind: "tool_call",
    messageId: "m-9",
    text: null,
    stopReason: null,
    error: null,
    toolCall: {
      toolCallId: "tc-9",
      title: "propor_delegacao",
      status: "in_progress",
      kind: "execute",
    },
  });
  await flush();
  assert.equal(page.find(".pn-nb-tool-call").length, 1);
  assert.match(
    page.find(".pn-nb-tool-call")[0].textContent,
    /Ferramenta: propor_delegacao/,
  );

  // Cartão inline aparece com agente, pasta e tarefa completa.
  const originalNow = performance.now.bind(performance);
  let fakeNow = 10_000;
  performance.now = () => fakeNow;
  t.after(() => {
    performance.now = originalNow;
  });

  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: { ...baseCard, status: "pending" },
  });
  await flush();

  const card = page.find(".pn-nb-delegation")[0];
  assert.ok(card, "cartão de delegação inline deve aparecer na conversa");
  assert.match(card.textContent, /Codex/);
  assert.match(card.textContent, /C:\\sintetico\\repo-demo/);
  assert.match(card.textContent, /Corrigir testes de integração completos/);
  assert.equal(card.getAttribute("data-request-id"), "mochi-99-1");

  // Clique imediato (< 600ms) é bloqueado pela guarda contra clique acidental.
  page.find(".pn-nb-delegation-approve")[0].fire("click");
  await flush();
  assert.equal(decisions.length, 0);

  // Após CLICK_GUARD_MS (600ms), clique em Aprovar envia approval_decision com o requestId vinculado.
  fakeNow += 650;
  page.find(".pn-nb-delegation-approve")[0].fire("click");
  await flush();
  assert.deepEqual(decisions, [{ requestId: "mochi-99-1", decision: "allow" }]);

  // Falha ao lançar exibe o motivo exato dentro do cartão e remove os botões.
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: "Codex CLI não encontrada no PATH",
    delegation: {
      ...baseCard,
      status: "failed",
      error: "Codex CLI não encontrada no PATH",
    },
  });
  await flush();
  assert.equal(page.find(".pn-nb-delegation-approve").length, 0);
  assert.match(
    page.find(".pn-nb-delegation-error")[0].textContent,
    /Codex CLI não encontrada no PATH/,
  );

  // Pausa global muda o cartão para cancelado pela pausa sem botões.
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: {
      ...baseCard,
      propostaId: "prop-11",
      requestId: "mochi-99-2",
      status: "paused",
      error: null,
    },
  });
  await flush();
  const pausedCard = page
    .find(".pn-nb-delegation")
    .find((el) => el.getAttribute("data-proposta-id") === "prop-11");
  assert.ok(pausedCard);
  assert.match(pausedCard.textContent, /Cancelado pela pausa/);

  // Ao fechar o painel, State.painelNanobotVisible volta para false (fallback para modal da ilha).
  painel.setShown(false);
  assert.equal(State.painelNanobotVisible, false);
});
