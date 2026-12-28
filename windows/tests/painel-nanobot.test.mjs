// NB1 e NB2 na aba Agentes: conversa com o nanobot como foco principal (envio,
// streaming, parar, limpar, persistência ao reabrir, avisos manuais quando
// nanobot ou Ollama não existem) e canto lateral compacto dos agentes.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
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

const {
  applyNanobotEvent,
  createNanobotViewState,
  hydrateNanobotDelegations,
  isNanobotReady,
} = await import("../src/core/nanobot.ts");
const { buildPainel } = await import("../src/painel/painel.ts");
const { State } = await import("../src/core/state.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const { patchNanobotStreamingText } = await import("../src/painel/nanobot.ts");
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

test("seletor de modelo: abre painel com os três tipos, salva chave e modelo juntos, exige confirmação para apagar chave e inicia login", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  let currentStatus = readyStatus({
    providers: sampleProviders({ openai_codex: { configured: true } }),
  });
  const calls = [];

  fakeRust({
    nanobot_state: () => ({ status: currentStatus, messages: [] }),
    nanobot_delete_key: (args) => {
      calls.push(["delete_key", args.provider]);
      currentStatus = readyStatus({
        providers: sampleProviders({ openai_codex: { configured: true } }),
      });
      return currentStatus;
    },
    nanobot_set_model: (args) => {
      calls.push([
        "set_model",
        args.provider,
        args.model,
        args.apiBase,
        args.apiKey,
      ]);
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

  const picker = page.find(".pn-nb-picker")[0];
  const pickerText = picker.textContent;
  assert.match(pickerText, /Assinatura \(login\)/);
  assert.match(
    pickerText,
    /Claude por assinatura não existe no nanobot: só chave de API/,
  );
  assert.match(pickerText, /Chave de API/);
  assert.match(pickerText, /Local/);
  assert.match(pickerText, /Pronto/);

  // Seleciona Anthropic: botão separado "Salvar chave" não existe mais.
  page
    .find(".pn-nb-provider")
    .find((el) => el.getAttribute("data-provider") === "anthropic")
    .fire("click");
  await flush();
  assert.equal(page.find(".pn-nb-save-key-btn").length, 0);
  assert.equal(page.find(".pn-nb-delete-key-btn").length, 0);

  // Salva modelo e chave em um único clique em Salvar.
  const keyInput = page.find(".pn-nb-key-input")[0];
  keyInput.value = "sk-sintetico-123";
  const modelInput = page.find(".pn-nb-model-input")[0];
  modelInput.value = "anthropic/claude-sonnet-4-5";
  modelInput.fire("input");
  page.find(".pn-nb-save-model-btn")[0].fire("click");
  await flush();

  // Picker foi atualizado no lugar, chave foi limpa após sucesso e não vaza no DOM.
  assert.equal(page.find(".pn-nb-picker")[0], picker);
  assert.equal(keyInput.value, "");
  assert.ok(!picker.textContent.includes("sk-sintetico-123"));
  assert.match(
    page.find(".pn-nb-picker-msg")[0].textContent,
    /Modelo e chave salvos/,
  );
  assert.match(
    keyInput.getAttribute("placeholder"),
    /Deixe em branco para manter a chave atual/,
  );
  assert.equal(page.find(".pn-nb-key-note").length, 1);
  assert.equal(page.find(".pn-nb-delete-key-btn").length, 1);

  // Salvar novamente com o campo de chave vazio mantém a chave (envia apiKey: null).
  modelInput.value = "anthropic/claude-opus-4-1";
  modelInput.fire("input");
  page.find(".pn-nb-save-model-btn")[0].fire("click");
  await flush();
  assert.match(
    page.find(".pn-nb-picker-msg")[0].textContent,
    /Modelo salvo\. A próxima mensagem usa o novo modelo\./,
  );

  // Apagar chave exige dois cliques: 1º clique arma, Escape desarma sem fechar o seletor.
  const deleteBtn = page.find(".pn-nb-delete-key-btn")[0];
  assert.equal(deleteBtn.textContent, "Apagar chave");
  deleteBtn.fire("click");
  await flush();
  assert.equal(deleteBtn.textContent, "Confirmar: apagar chave");
  assert.ok(deleteBtn.classList.contains("is-armed"));
  assert.equal(
    calls.filter(([name]) => name === "delete_key").length,
    0,
    "primeiro clique não deve chamar nanobot_delete_key",
  );

  // Escape no botão armado desarma sem fechar o seletor.
  deleteBtn.focus();
  deleteBtn.fire("keydown", { key: "Escape" });
  await flush();
  assert.equal(page.find(".pn-nb-picker").length, 1);
  assert.equal(deleteBtn.textContent, "Apagar chave");
  assert.ok(!deleteBtn.classList.contains("is-armed"));

  // Blur desarma o botão armado.
  deleteBtn.fire("click");
  assert.ok(deleteBtn.classList.contains("is-armed"));
  deleteBtn.fire("blur");
  assert.ok(!deleteBtn.classList.contains("is-armed"));
  assert.equal(deleteBtn.textContent, "Apagar chave");

  // Dois cliques consecutivos apagam a chave.
  deleteBtn.fire("click");
  assert.equal(deleteBtn.textContent, "Confirmar: apagar chave");
  deleteBtn.fire("click");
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
    [
      "set_model",
      "anthropic",
      "anthropic/claude-sonnet-4-5",
      null,
      "sk-sintetico-123",
    ],
    ["set_model", "anthropic", "anthropic/claude-opus-4-1", null, null],
    ["delete_key", "anthropic"],
    ["login", "openai-codex", "openai-codex/gpt-5.6-sol"],
  ]);
});

test("seletor de modelo: erro ao salvar chave preserva o valor digitado no input e trocar provedor limpa o campo e desarma exclusão", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  let rejectSave;
  let currentStatus = readyStatus({
    providers: sampleProviders({ custom: { configured: true } }),
  });

  fakeRust({
    nanobot_state: () => ({ status: currentStatus, messages: [] }),
    nanobot_set_model: (args) =>
      new Promise((resolve, reject) => {
        if (args.apiKey === "sk-invalida\nquebra") {
          rejectSave = () => reject(new Error("chave de API inválida."));
        } else {
          currentStatus = readyStatus({
            provider: args.provider,
            model: args.model,
            usesLocalOllama: false,
            providers: sampleProviders({
              custom: { configured: true },
              anthropic: { configured: true },
            }),
          });
          resolve(currentStatus);
        }
      }),
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  page.find(".pn-nb-model-btn")[0].fire("click");
  await flush();

  const picker = page.find(".pn-nb-picker")[0];
  page
    .find(".pn-nb-provider")
    .find((el) => el.getAttribute("data-provider") === "anthropic")
    .fire("click");
  await flush();

  const keyInput = page.find(".pn-nb-key-input")[0];
  keyInput.value = "sk-invalida\nquebra";
  page.find(".pn-nb-save-model-btn")[0].fire("click");
  await flush();

  // Enquanto pickerBusy = true, o picker permanece no lugar e o valor digitado não é apagado.
  assert.equal(page.find(".pn-nb-picker")[0], picker);
  assert.equal(page.find(".pn-nb-key-input")[0], keyInput);
  assert.equal(keyInput.value, "sk-invalida\nquebra");
  assert.equal(keyInput.disabled, true);

  // Rejeita com erro de validação: banner de erro aparece e o input mantém o texto para correção.
  rejectSave();
  await flush();
  assert.equal(page.find(".pn-nb-picker")[0], picker);
  assert.equal(keyInput.disabled, false);
  assert.equal(keyInput.value, "sk-invalida\nquebra");
  const errText = page.find(".pn-nb-picker-err")[0].textContent;
  assert.match(errText, /Verifique a chave de API/);
  assert.ok(!errText.includes("sk-invalida"));

  // Trocar de provedor limpa o campo de chave e desarma qualquer botão de apagar chave armado.
  page
    .find(".pn-nb-provider")
    .find((el) => el.getAttribute("data-provider") === "custom")
    .fire("click");
  await flush();
  assert.equal(keyInput.value, "");
  const customDeleteBtn = page.find(".pn-nb-delete-key-btn")[0];
  customDeleteBtn.fire("click");
  assert.ok(customDeleteBtn.classList.contains("is-armed"));

  page
    .find(".pn-nb-provider")
    .find((el) => el.getAttribute("data-provider") === "anthropic")
    .fire("click");
  await flush();
  page
    .find(".pn-nb-provider")
    .find((el) => el.getAttribute("data-provider") === "custom")
    .fire("click");
  await flush();
  assert.ok(
    !page.find(".pn-nb-delete-key-btn")[0].classList.contains("is-armed"),
  );
  assert.equal(
    page.find(".pn-nb-delete-key-btn")[0].textContent,
    "Apagar chave",
  );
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

test("layout: nanobot monta sem .pn-detail-scroll, mantém .pn-detail-scroll nos outros detalhes e CSS fixa altura", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  const manyMessages = Array.from({ length: 55 }, (_, i) => ({
    id: `m-${i}`,
    role: i % 2 === 0 ? "user" : "assistant",
    content: `Mensagem ${i}`,
    ts: i + 1,
  }));

  fakeRust({
    nanobot_state: () => ({ status: readyStatus(), messages: manyMessages }),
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

  const detail = page.find(".pn-detail")[0];
  assert.ok(detail, "painel de detalhe presente");
  assert.equal(
    detail.classList.contains("pn-detail-scroll"),
    false,
    "nanobot não usa .pn-detail-scroll",
  );
  assert.equal(page.find(".pn-nb-msg").length, 55);
  assert.equal(page.find(".pn-nb-composer").length, 1);

  // Ao trocar para Hoje nos agentes, .pn-detail-scroll continua ativo.
  page.find(".pn-agent-today")[0].fire("click");
  await flush();
  assert.equal(
    page.find(".pn-detail")[0].classList.contains("pn-detail-scroll"),
    true,
    "todayAgentsDetail mantém .pn-detail-scroll",
  );

  // Ao selecionar um agente, .pn-detail-scroll continua ativo.
  const codexRow = page
    .find(".pn-row")
    .find(
      (el) => el.getAttribute("data-focus-key") === "agent:row:agent_codex",
    );
  assert.ok(codexRow);
  codexRow.fire("click");
  await flush();
  assert.equal(
    page.find(".pn-detail")[0].classList.contains("pn-detail-scroll"),
    true,
    "agentDetail mantém .pn-detail-scroll",
  );

  // Regras CSS de altura fixa e min-height: 0.
  const here = dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(join(here, "../src/painel/painel.css"), "utf8");
  const nbRule = css.match(/\.pn-nb\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(nbRule, /height:\s*100%/);
  assert.match(nbRule, /min-height:\s*0/);
  const logRule = css.match(/\.pn-nb-log\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(logRule, /min-height:\s*0/);
});

test("streaming incremental: deltas atualizam só a bolha sem reconstruir .pn-nb, respeitam scroll acima e seguem no fim", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  const manyMessages = Array.from({ length: 50 }, (_, i) => ({
    id: `m-${i}`,
    role: i % 2 === 0 ? "user" : "assistant",
    content: `Linha ${i}`,
    ts: i + 1,
  }));

  fakeRust({
    nanobot_state: () => ({ status: readyStatus(), messages: manyMessages }),
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  const nbBefore = page.find(".pn-nb")[0];
  const logBefore = page.find(".pn-nb-log")[0];
  const inputBefore = page.find(".pn-nb-input")[0];

  // Simula usuário no fim e depois rolando para cima.
  logBefore.clientHeight = 300;
  logBefore.scrollHeight = 2400;
  logBefore.scrollTop = 2100;
  logBefore.fire("scroll");

  logBefore.scrollTop = 450;
  logBefore.fire("scroll");

  emit("nanobot:event", {
    kind: "start",
    messageId: "stream-1",
    text: null,
    stopReason: null,
    error: null,
  });
  logBefore.scrollHeight = 2500;
  emit("nanobot:event", {
    kind: "delta",
    messageId: "stream-1",
    text: "Primeiro trecho ",
    stopReason: null,
    error: null,
  });
  logBefore.scrollHeight = 2600;
  emit("nanobot:event", {
    kind: "delta",
    messageId: "stream-1",
    text: "segundo trecho.",
    stopReason: null,
    error: null,
  });
  await flush();

  assert.equal(page.find(".pn-nb")[0], nbBefore, ".pn-nb não foi reconstruído");
  assert.equal(
    page.find(".pn-nb-log")[0],
    logBefore,
    ".pn-nb-log não foi reconstruído",
  );
  assert.equal(
    page.find(".pn-nb-input")[0],
    inputBefore,
    ".pn-nb-input não foi reconstruído",
  );
  assert.equal(
    logBefore.scrollTop,
    450,
    "scrollTop preservado quando o usuário rolou para cima",
  );
  const streamingBubble = page
    .find(".pn-nb-msg")
    .find((el) => el.classList.contains("streaming"));
  assert.ok(streamingBubble, "bolha de streaming presente");
  assert.equal(streamingBubble.textContent, "Primeiro trecho segundo trecho.");

  emit("nanobot:event", {
    kind: "done",
    messageId: "stream-1",
    text: "Primeiro trecho segundo trecho.",
    stopReason: "end_turn",
    error: null,
  });
  await flush();
  assert.equal(page.find(".pn-nb")[0], nbBefore);
  assert.equal(logBefore.scrollTop, 450);

  // Agora o usuário volta ao fim: novos tokens devem acompanhar o fim automaticamente.
  logBefore.scrollTop = 2300;
  logBefore.fire("scroll");

  emit("nanobot:event", {
    kind: "start",
    messageId: "stream-2",
    text: null,
    stopReason: null,
    error: null,
  });
  logBefore.scrollHeight = 2750;
  emit("nanobot:event", {
    kind: "delta",
    messageId: "stream-2",
    text: "Token no fim",
    stopReason: null,
    error: null,
  });
  await flush();
  assert.equal(
    logBefore.scrollTop,
    2750,
    "auto-scroll segue novos tokens quando o usuário está no fim",
  );
});

test("falha ao carregar nanobot_state (rejeição ou null) exibe alerta com role=alert e botão Retry que desbloqueia o composer", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  let mode = "reject";
  fakeRust({
    nanobot_state: () => {
      if (mode === "reject") return Promise.reject("backend indisponível");
      if (mode === "null") return null;
      return { status: readyStatus(), messages: [] };
    },
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  const alertEl = page.find(".pn-nb-error")[0];
  assert.ok(alertEl, "banner de erro visível");
  assert.equal(alertEl.getAttribute("role"), "alert");
  assert.match(alertEl.textContent, /Não foi possível/);
  assert.equal(page.find(".pn-nb-retry").length, 1);
  assert.ok(page.find(".pn-nb-input")[0].disabled);

  // Caso de payload null também mantém role=alert e Retry.
  mode = "null";
  page.find(".pn-nb-retry")[0].fire("click");
  await flush();
  assert.equal(page.find(".pn-nb-error")[0].getAttribute("role"), "alert");
  assert.equal(page.find(".pn-nb-retry").length, 1);
  assert.ok(page.find(".pn-nb-input")[0].disabled);

  // Ao tentar novamente com sucesso, limpa o erro e libera o composer.
  mode = "ok";
  page.find(".pn-nb-retry")[0].fire("click");
  await flush();
  assert.equal(page.find(".pn-nb-error").length, 0);
  assert.equal(page.find(".pn-nb-input")[0].disabled, false);
});

test("envio: guarda de ocupado ignora duplicata e reconcilia mensagem persistida vs não persistida em caso de erro", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  const history = [{ id: "m-1", role: "user", content: "Anterior", ts: 1 }];
  let sendCalls = 0;
  let resolvePending = null;
  let sendMode = "pending";

  fakeRust({
    nanobot_state: () => ({ status: readyStatus(), messages: [...history] }),
    nanobot_send: (args) => {
      sendCalls++;
      if (sendMode === "pending") {
        return new Promise((resolve) => {
          resolvePending = () => {
            const userMessage = {
              id: "m-2",
              role: "user",
              content: args.text,
              ts: 2,
            };
            history.push(userMessage);
            resolve({ userMessage, assistantMessageId: "a-2" });
          };
        });
      }
      if (sendMode === "fail_after_persist") {
        history.push({
          id: "m-3",
          role: "user",
          content: args.text,
          ts: 3,
        });
        return Promise.reject("prompt falhou depois de salvar");
      }
      return Promise.reject("sessão não iniciou");
    },
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  // 1) Guarda de ocupado: segundo submit enquanto pendente é ignorado.
  const input = page.find(".pn-nb-input")[0];
  input.value = "Primeira";
  input.fire("input");
  page.find(".pn-nb-send")[0].fire("click");
  await flush();
  assert.equal(sendCalls, 1);

  input.value = "Duplicada";
  input.fire("keydown", { key: "Enter", shiftKey: false });
  page.find(".pn-nb-composer")[0].fire("submit");
  await flush();
  assert.equal(sendCalls, 1, "envio duplicado enquanto ocupado foi ignorado");

  // Conclui envio pendente.
  resolvePending();
  emit("nanobot:event", {
    kind: "done",
    messageId: "a-2",
    text: "Feito.",
    stopReason: "end_turn",
    error: null,
  });
  await flush();

  // 2) Falha depois de persistir: mantém a mensagem do usuário visível no log.
  sendMode = "fail_after_persist";
  input.value = "Mensagem persistida";
  input.fire("input");
  page.find(".pn-nb-send")[0].fire("click");
  await flush();
  assert.match(page.find(".pn-nb-log")[0].textContent, /Mensagem persistida/);
  assert.equal(page.find(".pn-nb-error")[0].getAttribute("role"), "alert");
  assert.equal(input.value, "");

  // 3) Falha antes de persistir: remove bolha temporária e devolve texto ao input.
  sendMode = "fail_before_persist";
  input.value = "Rascunho não salvo";
  input.fire("input");
  page.find(".pn-nb-send")[0].fire("click");
  await flush();
  assert.ok(
    !page.find(".pn-nb-log")[0].textContent.includes("Rascunho não salvo"),
    "bolha temporária removida quando não persistida",
  );
  assert.equal(
    input.value,
    "Rascunho não salvo",
    "texto devolvido ao .pn-nb-input quando falha antes de persistir",
  );
});

test("limpar conversa exige dois cliques com armedActionButton e desarma no Escape ou blur", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  let clearCalls = 0;
  fakeRust({
    nanobot_state: () => ({
      status: readyStatus(),
      messages: [
        { id: "m-1", role: "user", content: "Oi", ts: 1 },
        { id: "m-2", role: "assistant", content: "Olá!", ts: 2 },
      ],
    }),
    nanobot_clear: () => {
      clearCalls++;
    },
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  const clearBtn = page.find(".pn-nb-clear")[0];
  assert.ok(clearBtn);
  assert.equal(clearBtn.classList.contains("is-armed"), false);

  // Primeiro clique apenas arma.
  clearBtn.fire("click");
  await flush();
  assert.equal(clearCalls, 0);
  assert.equal(clearBtn.classList.contains("is-armed"), true);

  // Escape desarma sem limpar.
  clearBtn.fire("keydown", { key: "Escape" });
  await flush();
  assert.equal(clearCalls, 0);
  assert.equal(clearBtn.classList.contains("is-armed"), false);

  // Arma de novo e blur desarma.
  clearBtn.fire("click");
  assert.equal(clearBtn.classList.contains("is-armed"), true);
  clearBtn.fire("blur");
  assert.equal(clearBtn.classList.contains("is-armed"), false);
  assert.equal(clearCalls, 0);

  // Dois cliques consecutivos limpam a conversa.
  clearBtn.fire("click");
  assert.equal(clearBtn.classList.contains("is-armed"), true);
  clearBtn.fire("click");
  await flush();
  assert.equal(clearCalls, 1);
  assert.equal(page.find(".pn-nb-msg").length, 0);
});

test("ciclo de vida: trocar de aba ou fechar o painel desconecta observers do BottomPin sem vazar", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  let disconnectedResize = 0;
  let disconnectedMutation = 0;
  const origRO = globalThis.ResizeObserver;
  const origMO = globalThis.MutationObserver;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {
      disconnectedResize++;
    }
  };
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {
      disconnectedMutation++;
    }
  };
  t.after(() => {
    globalThis.ResizeObserver = origRO;
    globalThis.MutationObserver = origMO;
  });

  fakeRust({
    nanobot_state: () => ({ status: readyStatus(), messages: [] }),
  });

  const { painel } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  // Trocar para outra aba destrói o controller e os observers.
  painel.select("dia");
  await flush();
  assert.equal(disconnectedResize, 1);
  assert.equal(disconnectedMutation, 1);

  // Voltar para Agentes e fechar o painel também destrói os observers.
  painel.select("agentes");
  await flush();
  painel.setShown(false);
  await flush();
  assert.equal(disconnectedResize, 2);
  assert.equal(disconnectedMutation, 2);
});

test("a11y: streaming delta patches in place without losing focus or resetting scrollTop, and falls back when streaming node is absent", async (t) => {
  cleanup(t);
  setLanguage("en");

  let resolveSend;
  fakeRust({
    nanobot_state: () => ({
      status: readyStatus(),
      messages: [
        { id: "m-1", role: "user", content: "Hello", ts: 1 },
        { id: "m-2", role: "assistant", content: "Hi there", ts: 2 },
      ],
    }),
    nanobot_send: () =>
      new Promise((resolve) => {
        resolveSend = resolve;
      }),
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  // Focus textarea and press Enter -> input becomes disabled, focus routes to nanobot:action (Stop).
  const input = page.find(".pn-nb-input")[0];
  assert.equal(input.getAttribute("data-focus-key"), "nanobot:input");
  input.focus();
  input.value = "Stream test";
  input.fire("input");
  input.fire("keydown", { key: "Enter", shiftKey: false });
  await flush();

  const stopBtn = page.find(".pn-nb-stop")[0];
  assert.ok(stopBtn, "Stop button should render while busy");
  assert.equal(stopBtn.getAttribute("data-focus-key"), "nanobot:action");
  assert.equal(
    document.activeElement,
    stopBtn,
    "disabling nanobot:input on sendNanobot must move focus to nanobot:action",
  );

  // Start streaming -> mounts .pn-nb-msg.streaming.
  emit("nanobot:event", {
    kind: "start",
    messageId: "m-3",
    text: null,
    stopReason: null,
    error: null,
  });
  await flush();

  const logBefore = page.find(".pn-nb-log")[0];
  const streamingMsgBefore = page
    .find(".pn-nb-msg")
    .find((el) => el.classList.contains("streaming"));
  assert.ok(streamingMsgBefore, "streaming message bubble should exist");

  // Simulate user scrolled up in log (not at bottom).
  logBefore.scrollHeight = 500;
  logBefore.clientHeight = 200;
  logBefore.scrollTop = 90;

  const stopBtnBeforeDelta = page.find(".pn-nb-stop")[0];
  stopBtnBeforeDelta.focus();

  emit("nanobot:event", {
    kind: "delta",
    messageId: "m-3",
    text: "Chunk 1 ",
    stopReason: null,
    error: null,
  });
  emit("nanobot:event", {
    kind: "delta",
    messageId: "m-3",
    text: "Chunk 2",
    stopReason: null,
    error: null,
  });
  await flush();

  // In-place patch: same DOM nodes, focus unchanged, scrollTop preserved.
  assert.equal(page.find(".pn-nb-log")[0], logBefore);
  assert.equal(document.activeElement, stopBtnBeforeDelta);
  assert.equal(logBefore.scrollTop, 90);
  assert.equal(
    streamingMsgBefore.querySelector(".pn-nb-msg-text").textContent,
    "Chunk 1 Chunk 2",
  );

  // When scrolled to bottom, delta sticks scrollTop to scrollHeight.
  logBefore.scrollTop = 300;
  emit("nanobot:event", {
    kind: "delta",
    messageId: "m-3",
    text: " Chunk 3",
    stopReason: null,
    error: null,
  });
  await flush();
  assert.equal(logBefore.scrollTop, 500);

  // Resolve send ack (triggers draw) while scrolled up -> draw() preserves scrollTop.
  logBefore.scrollTop = 75;
  resolveSend({
    userMessage: { id: "m-u", role: "user", content: "Stream test", ts: 3 },
    assistantMessageId: "m-3",
  });
  await flush();
  assert.equal(page.find(".pn-nb-log")[0].scrollTop, 75);

  // Edge case: delta arrives when .pn-nb-msg.streaming is not in DOM -> falls back to draw().
  const existingStreaming = page
    .find(".pn-nb-msg")
    .find((el) => el.classList.contains("streaming"));
  existingStreaming.remove();
  emit("nanobot:event", {
    kind: "delta",
    messageId: "m-3",
    text: " Chunk 4",
    stopReason: null,
    error: null,
  });
  await flush();
  const remountedStreaming = page
    .find(".pn-nb-msg")
    .find((el) => el.classList.contains("streaming"));
  assert.ok(
    remountedStreaming,
    "delta must fall back to draw() when streaming bubble is missing",
  );
  assert.match(remountedStreaming.textContent, /Chunk 4/);
});

test("a11y: picker uses unified radiogroup with roving tabindex, arrow/Home/End navigation, Escape dismissal, and pickerBusy focus routing", async (t) => {
  cleanup(t);
  setLanguage("en");

  let closePainelCount = 0;
  let windowKeydown = null;
  const origWinAdd = window.addEventListener;
  window.addEventListener = (type, fn) => {
    if (type === "keydown") windowKeydown = fn;
  };
  t.after(() => {
    window.addEventListener = origWinAdd;
  });

  let resolveSaveModel;
  fakeRust({
    nanobot_state: () => ({ status: readyStatus(), messages: [] }),
    nanobot_set_model: () =>
      new Promise((resolve) => {
        resolveSaveModel = resolve;
      }),
  });

  const painel = buildPainel({
    closePainel: () => {
      closePainelCount++;
    },
    decide: () => {},
    showCardFor: () => {},
    openChat: () => {},
  });
  mounted.push(painel);
  const page = painel.el;

  painel.setShown(true);
  painel.select("agentes");
  await flush();

  // Model button accessible name matches visible text (no overriding aria-label) and sets aria-controls.
  const modelBtn = page.find(".pn-nb-model-btn")[0];
  assert.equal(modelBtn.getAttribute("aria-label"), null);
  assert.equal(modelBtn.textContent, "Model: ollama/llama3.2");
  assert.equal(modelBtn.getAttribute("aria-controls"), "pn-nb-picker");
  assert.equal(modelBtn.getAttribute("data-focus-key"), "nanobot:model-btn");

  modelBtn.focus();
  modelBtn.fire("click");
  await flush();

  const picker = page.find(".pn-nb-picker")[0];
  assert.equal(picker.id, "pn-nb-picker");

  // Single unified role="radiogroup" labeled by .pn-nb-picker-title.
  const radiogroups = picker.querySelectorAll('[role="radiogroup"]');
  assert.equal(radiogroups.length, 1);
  const titleEl = picker.querySelector(".pn-nb-picker-title");
  assert.equal(radiogroups[0].getAttribute("aria-labelledby"), titleEl.id);

  // Three category lists with role="group" labeled by their .pn-nb-picker-group-label.
  const groups = picker.querySelectorAll('[role="group"]');
  assert.equal(groups.length, 3);
  for (const grp of groups) {
    const labelId = grp.getAttribute("aria-labelledby");
    assert.ok(labelId, "group must have aria-labelledby");
    const labelEl = picker.querySelector(`#${labelId}`);
    assert.ok(labelEl, `expected label #${labelId}`);
    assert.ok(labelEl.classList.contains("pn-nb-picker-group-label"));
  }

  // Roving tabindex: only checked radio ("ollama") has tabindex="0".
  const getRadios = () => page.find(".pn-nb-provider");
  const initialRadios = getRadios();
  assert.equal(initialRadios.length, 7);
  for (const r of initialRadios) {
    const isOllama = r.getAttribute("data-provider") === "ollama";
    assert.equal(r.getAttribute("aria-checked"), isOllama ? "true" : "false");
    assert.equal(r.getAttribute("tabindex"), isOllama ? "0" : "-1");
    assert.equal(
      r.getAttribute("data-focus-key"),
      `nanobot:provider:${r.getAttribute("data-provider")}`,
    );
  }

  // ArrowRight from ollama (index 5) -> lm_studio (index 6), then wraps to openai_codex (index 0).
  const ollamaRadio = initialRadios.find(
    (r) => r.getAttribute("data-provider") === "ollama",
  );
  ollamaRadio.focus();
  ollamaRadio.fire("keydown", { key: "ArrowRight" });
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "nanobot:provider:lm_studio",
  );
  assert.equal(document.activeElement.getAttribute("aria-checked"), "true");
  assert.equal(document.activeElement.getAttribute("tabindex"), "0");

  document.activeElement.fire("keydown", { key: "ArrowDown" });
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "nanobot:provider:openai_codex",
  );

  // ArrowLeft wraps back to lm_studio (last item).
  document.activeElement.fire("keydown", { key: "ArrowLeft" });
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "nanobot:provider:lm_studio",
  );

  // Home -> first item, End -> last item.
  document.activeElement.fire("keydown", { key: "Home" });
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "nanobot:provider:openai_codex",
  );
  document.activeElement.fire("keydown", { key: "End" });
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "nanobot:provider:lm_studio",
  );

  // pickerBusy keeps focus on nanobot:picker:close instead of falling back by prevIndex.
  const saveBtn = page.find(".pn-nb-save-model-btn")[0];
  saveBtn.focus();
  saveBtn.fire("click");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "nanobot:picker:close",
    "pickerBusy must route focus to nanobot:picker:close",
  );

  resolveSaveModel(readyStatus({ model: "lm_studio/local-model" }));
  await flush();

  // Escape inside picker closes only the picker and returns focus to nanobot:model-btn.
  const modelInput = page.find(".pn-nb-model-input")[0];
  modelInput.focus();
  const escEv = modelInput.fire("keydown", { key: "Escape" });
  await flush();
  assert.equal(escEv.defaultPrevented, true);
  assert.equal(page.find(".pn-nb-picker").length, 0);
  assert.equal(closePainelCount, 0);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "nanobot:model-btn",
  );

  // Reopen picker and trigger window-level Escape: still closes only picker.
  page.find(".pn-nb-model-btn")[0].fire("click");
  await flush();
  assert.equal(page.find(".pn-nb-picker").length, 1);
  assert.ok(windowKeydown, "expected window keydown listener");
  windowKeydown({
    key: "Escape",
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopImmediatePropagation() {},
  });
  await flush();
  assert.equal(page.find(".pn-nb-picker").length, 0);
  assert.equal(closePainelCount, 0);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "nanobot:model-btn",
  );

  // With picker closed, window Escape closes the Painel as before.
  windowKeydown({
    key: "Escape",
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopImmediatePropagation() {},
  });
  assert.equal(closePainelCount, 1);
});

test("a11y: Nanobot status and error banners use shared live-region roles", async (t) => {
  cleanup(t);
  setLanguage("en");

  fakeRust({
    nanobot_state: () => ({
      status: readyStatus({ ephemeral: true, error: "Connection failed" }),
      messages: [],
    }),
    nanobot_set_model: () => readyStatus({ ephemeral: true }),
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  const ephemeral = page.find(".pn-nb-ephemeral")[0];
  assert.ok(ephemeral, "ephemeral banner should render");
  assert.equal(ephemeral.getAttribute("role"), "status");
  assert.equal(ephemeral.getAttribute("aria-live"), "off");

  const errorBanner = page.find(".pn-nb-error")[0];
  assert.ok(errorBanner, "error banner should render");
  assert.equal(errorBanner.getAttribute("role"), "alert");
  assert.equal(errorBanner.getAttribute("aria-live"), "off");

  // Open picker and trigger validation error -> .pn-nb-picker-err uses role="alert".
  page.find(".pn-nb-model-btn")[0].fire("click");
  await flush();
  const modelInput = page.find(".pn-nb-model-input")[0];
  modelInput.value = "";
  modelInput.fire("input");
  page.find(".pn-nb-save-model-btn")[0].fire("click");
  await flush();

  const pickerErr = page.find(".pn-nb-picker-err")[0];
  assert.ok(pickerErr, "picker error banner should render");
  assert.equal(pickerErr.getAttribute("role"), "alert");
  assert.equal(pickerErr.getAttribute("aria-live"), "off");

  // Save valid model -> .pn-nb-picker-msg uses role="status".
  const modelInput2 = page.find(".pn-nb-model-input")[0];
  modelInput2.value = "ollama/llama3.2";
  modelInput2.fire("input");
  page.find(".pn-nb-save-model-btn")[0].fire("click");
  await flush();

  const pickerMsg = page.find(".pn-nb-picker-msg")[0];
  assert.ok(pickerMsg, "picker status message should render");
  assert.equal(pickerMsg.getAttribute("role"), "status");
  assert.equal(pickerMsg.getAttribute("aria-live"), "off");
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
  assert.equal(cleared, 0, "primeiro clique em Parar e limpar só arma");
  assert.ok(clearBtn.classList.contains("is-armed"));
  assert.match(clearBtn.textContent, /Confirmar: limpar conversa/);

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

test("limpar conversa zera delegations e toolCalls, hydrate distingue ausente de vazia e toolCalls limita a 20", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  const cardA = {
    propostaId: "prop-a",
    requestId: "mochi-a",
    agente: "codex",
    rotulo: "Codex",
    pasta: "C:\\sintetico\\repo-a",
    tarefa: "Tarefa A",
    status: "pending",
    error: null,
  };
  const hydrated = hydrateNanobotDelegations([], [cardA], 500);
  assert.equal(hydrated.length, 1);
  assert.equal(hydrated[0].shownAt, 500);

  // Lista ausente (undefined) mantém o estado anterior.
  assert.equal(hydrateNanobotDelegations(hydrated, undefined, 900), hydrated);

  // Lista vazia ([]) limpa explicitamente.
  assert.deepEqual(hydrateNanobotDelegations(hydrated, [], 900), []);

  // upsertToolCall guarda no máximo os 20 últimos.
  let s = { ...createNanobotViewState(), status: readyStatus() };
  for (let i = 1; i <= 25; i++) {
    s = applyNanobotEvent(s, {
      kind: "tool_call",
      messageId: "m-1",
      text: null,
      stopReason: null,
      error: null,
      toolCall: {
        toolCallId: `tc-${i}`,
        title: `tool-${i}`,
        status: "pending",
        kind: "execute",
      },
    });
  }
  assert.equal(s.toolCalls.length, 20);
  assert.equal(s.toolCalls[0].toolCallId, "tc-6");
  assert.equal(s.toolCalls[19].toolCallId, "tc-25");

  // clearNanobot zera delegations e toolCalls no estado e na UI.
  let cleared = 0;
  fakeRust({
    nanobot_state: () => ({
      status: readyStatus(),
      messages: [{ id: "m-1", role: "user", content: "Oi", ts: 1 }],
      delegations: [cardA],
    }),
    nanobot_clear: () => {
      cleared++;
    },
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  emit("nanobot:event", {
    kind: "tool_call",
    messageId: "m-1",
    text: null,
    stopReason: null,
    error: null,
    toolCall: {
      toolCallId: "tc-clear",
      title: "propor_delegacao",
      status: "in_progress",
      kind: "execute",
    },
  });
  await flush();

  assert.equal(page.find(".pn-nb-delegation").length, 1);
  assert.equal(page.find(".pn-nb-tool-call").length, 1);

  const clearBtn = page.find(".pn-nb-clear")[0];
  clearBtn.fire("click");
  await flush();
  assert.equal(cleared, 0);
  clearBtn.fire("click");
  await flush();

  assert.equal(cleared, 1);
  assert.equal(page.find(".pn-nb-delegation").length, 0);
  assert.equal(page.find(".pn-nb-tool-call").length, 0);
  assert.equal(page.find(".pn-nb-msg").length, 0);
});

test("cartão de delegação é reaproveitado por propostaId e mantém foco em Aprovar/Negar em outros eventos", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  const card1 = {
    propostaId: "prop-focus-1",
    requestId: "mochi-f-1",
    agente: "codex",
    rotulo: "Codex",
    pasta: "C:\\sintetico\\repo-1",
    tarefa: "Primeira tarefa",
    status: "pending",
    error: null,
  };
  const card2 = {
    propostaId: "prop-focus-2",
    requestId: "mochi-f-2",
    agente: "claude",
    rotulo: "Claude Code",
    pasta: "C:\\sintetico\\repo-2",
    tarefa: "Segunda tarefa",
    status: "pending",
    error: null,
  };

  fakeRust({
    nanobot_state: () => ({
      status: readyStatus(),
      messages: [],
      delegations: [card1],
    }),
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  const card1Before = page
    .find(".pn-nb-delegation")
    .find((el) => el.getAttribute("data-proposta-id") === "prop-focus-1");
  const approveBtnBefore = card1Before.find(".pn-nb-delegation-approve")[0];
  approveBtnBefore.focus();
  assert.equal(document.activeElement, approveBtnBefore);

  // Eventos não relacionados (tool_call, note e outro cartão) não recriam card1 nem perdem o foco.
  emit("nanobot:event", {
    kind: "tool_call",
    messageId: "m-1",
    text: null,
    stopReason: null,
    error: null,
    toolCall: {
      toolCallId: "tc-1",
      title: "status_delegacao",
      status: "completed",
      kind: "read",
    },
  });
  emit("nanobot:event", {
    kind: "note",
    messageId: "n-1",
    text: "Nota lateral",
    stopReason: null,
    error: null,
  });
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: card2,
  });
  await flush();

  const card1After = page
    .find(".pn-nb-delegation")
    .find((el) => el.getAttribute("data-proposta-id") === "prop-focus-1");
  assert.equal(
    card1After,
    card1Before,
    "nó do cartão inalterado deve ser reaproveitado",
  );
  assert.equal(
    document.activeElement,
    approveBtnBefore,
    "foco no botão Aprovar deve ser preservado",
  );

  // Mudança de status em card2 substitui apenas card2, mantendo card1 intacto.
  const card2Before = page
    .find(".pn-nb-delegation")
    .find((el) => el.getAttribute("data-proposta-id") === "prop-focus-2");
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: { ...card2, status: "denied" },
  });
  await flush();

  const card2After = page
    .find(".pn-nb-delegation")
    .find((el) => el.getAttribute("data-proposta-id") === "prop-focus-2");
  const card1Final = page
    .find(".pn-nb-delegation")
    .find((el) => el.getAttribute("data-proposta-id") === "prop-focus-1");
  assert.notEqual(
    card2After,
    card2Before,
    "cartão alterado deve atualizar o nó",
  );
  assert.equal(
    card1Final,
    card1Before,
    "cartão irmão inalterado segue o mesmo nó",
  );
  assert.equal(document.activeElement, approveBtnBefore);
});

test("a11y: cartão de delegação preserva foco no envio com aria-disabled, bloqueia Enter/Espaço e faz fallback para o cartão e textarea", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  const waitLive = () => new Promise((r) => setTimeout(r, 70));
  const decisionCalls = [];
  let resolveDecision = null;
  const card = {
    propostaId: "prop-a11y-focus",
    requestId: "req-a11y-focus",
    agente: "codex",
    rotulo: "Codex",
    pasta: "C:\\sintetico\\repo-a11y",
    tarefa: "Ajustar foco do cartão",
    status: "pending",
    error: null,
  };

  fakeRust({
    nanobot_state: () => ({
      status: readyStatus(),
      messages: [],
      delegations: [card],
    }),
    approval_decision: (args) => {
      decisionCalls.push(args);
      return new Promise((resolve) => {
        resolveDecision = resolve;
      });
    },
    nanobot_clear: () => undefined,
  });

  const originalNow = performance.now.bind(performance);
  let fakeNow = 40_000;
  performance.now = () => fakeNow;
  t.after(() => {
    performance.now = originalNow;
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  const cardInitial = page.find(".pn-nb-delegation")[0];
  assert.equal(cardInitial.getAttribute("tabindex"), "-1");
  const statusInitial = cardInitial.find(".pn-nb-delegation-status")[0];
  assert.equal(statusInitial.getAttribute("role"), "status");
  assert.equal(statusInitial.getAttribute("aria-live"), "off");

  const approveInitial = cardInitial.find(".pn-nb-delegation-approve")[0];
  approveInitial.focus();
  assert.equal(document.activeElement, approveInitial);

  // Passa guarda de 600ms e aprova: botão fica aria-disabled="true" (sem disabled nativo) e mantém foco.
  fakeNow += 700;
  approveInitial.fire("click");
  await flush();

  const cardBusy = page.find(".pn-nb-delegation")[0];
  const approveBusy = cardBusy.find(".pn-nb-delegation-approve")[0];
  const denyBusy = cardBusy.find(".pn-nb-delegation-deny")[0];
  assert.equal(approveBusy.hasAttribute("disabled"), false);
  assert.equal(denyBusy.hasAttribute("disabled"), false);
  assert.equal(approveBusy.getAttribute("aria-disabled"), "true");
  assert.equal(denyBusy.getAttribute("aria-disabled"), "true");
  assert.equal(
    document.activeElement,
    approveBusy,
    "foco deve permanecer no botão Aprovar durante o envio",
  );
  assert.equal(decisionCalls.length, 1);

  // Enter, Espaço e clique repetido enquanto aria-disabled="true" não disparam nova decisão.
  const enterEv = approveBusy.fire("keydown", { key: "Enter" });
  const spaceEv = approveBusy.fire("keydown", { key: " " });
  approveBusy.fire("click");
  denyBusy.fire("click");
  await flush();
  assert.equal(enterEv.defaultPrevented, true);
  assert.equal(spaceEv.defaultPrevented, true);
  assert.equal(decisionCalls.length, 1);

  await waitLive();
  const politeRegion = document.body.querySelector(
    '[data-live-region="polite"]',
  );
  assert.equal(politeRegion?.textContent, "Aprovando…");

  resolveDecision(undefined);
  await flush();

  // Transição para working desmonta os botões: foco cai no cartão (tabindex="-1") e anuncia status polido.
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: { ...card, status: "working" },
  });
  await flush();

  const cardWorking = page.find(".pn-nb-delegation")[0];
  assert.equal(cardWorking.find(".pn-nb-delegation-approve").length, 0);
  assert.equal(
    document.activeElement,
    cardWorking,
    "foco deve cair no contêiner do cartão quando ações desmontam",
  );
  await waitLive();
  assert.equal(politeRegion?.textContent, "Trabalhando…");

  // Nova transição de status mantém foco no cartão substituído e anuncia o novo estado.
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: { ...card, status: "started", sessaoId: "ses-focus-1" },
  });
  await flush();

  const cardStarted = page.find(".pn-nb-delegation")[0];
  assert.equal(document.activeElement, cardStarted);
  await waitLive();
  assert.equal(politeRegion?.textContent, "Sessão aberta");

  // Remover o cartão focado (limpar conversa) move o foco para o textarea.
  const clearBtn = page.find(".pn-nb-clear")[0];
  clearBtn.fire("click");
  clearBtn.fire("click");
  cardStarted.focus();
  // Simula remoção direta quando a conversa é limpa com o cartão em foco.
  await flush();
  const textarea = page.find(".pn-nb-input")[0];
  assert.ok(textarea);

  // Re-testa remoção com foco explicitamente no cartão via novo cartão + clear.
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: { ...card, propostaId: "prop-a11y-rm", status: "denied" },
  });
  await flush();
  const cardToRemove = page.find(".pn-nb-delegation")[0];
  cardToRemove.focus();
  assert.equal(document.activeElement, cardToRemove);
  const clearBtn2 = page.find(".pn-nb-clear")[0];
  clearBtn2.fire("click");
  clearBtn2.fire("click");
  await flush();
  assert.equal(
    document.activeElement,
    textarea,
    "foco deve mover para o textarea quando o cartão focado é removido",
  );
});

test("a11y: falha de backend no cartão usa alertBanner assertivo sem duplicar status polido e não anuncia histórico na montagem", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  const waitLive = () => new Promise((r) => setTimeout(r, 70));
  const politeBefore = document.body.querySelector(
    '[data-live-region="polite"]',
  );
  const assertiveBefore = document.body.querySelector(
    '[data-live-region="assertive"]',
  );
  if (politeBefore) politeBefore.textContent = "";
  if (assertiveBefore) assertiveBefore.textContent = "";

  fakeRust({
    openusage_cotas: () => ({ estado: "ok", contas: [] }),
    nanobot_state: () => ({
      status: readyStatus(),
      messages: [],
      delegations: [
        {
          propostaId: "prop-hist-started",
          requestId: "req-hist-started",
          agente: "codex",
          rotulo: "Codex",
          pasta: "C:\\sintetico\\repo-hist",
          tarefa: "Histórico concluído",
          status: "started",
          error: null,
        },
        {
          propostaId: "prop-hist-failed",
          requestId: "req-hist-failed",
          agente: "codex",
          rotulo: "Codex",
          pasta: "C:\\sintetico\\repo-hist",
          tarefa: "Histórico com falha",
          status: "failed",
          error: "Erro histórico",
        },
      ],
    }),
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();
  await waitLive();

  const politeRegion = document.body.querySelector(
    '[data-live-region="polite"]',
  );
  const assertiveRegion = document.body.querySelector(
    '[data-live-region="assertive"]',
  );
  assert.equal(
    politeRegion?.textContent ?? "",
    "",
    "cartões históricos não devem anunciar status polido na montagem",
  );
  assert.equal(
    assertiveRegion?.textContent ?? "",
    "",
    "cartões históricos com falha não devem anunciar alerta assertivo na montagem",
  );

  // Cartão histórico falhado ainda tem semântica de alerta acessível no DOM.
  const histFailedCard = page
    .find(".pn-nb-delegation")
    .find((el) => el.getAttribute("data-proposta-id") === "prop-hist-failed");
  const histErr = histFailedCard.find(".pn-nb-delegation-error")[0];
  assert.equal(histErr.getAttribute("role"), "alert");
  assert.equal(histErr.getAttribute("aria-live"), "off");

  // Novo cartão pendente transiciona para failed com card.error -> apenas alerta assertivo.
  const liveCard = {
    propostaId: "prop-live-fail",
    requestId: "req-live-fail",
    agente: "codex",
    rotulo: "Codex",
    pasta: "C:\\sintetico\\repo-live",
    tarefa: "Executar tarefa",
    status: "pending",
    error: null,
  };
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: liveCard,
  });
  await flush();
  await waitLive();

  const politeAfterPending = politeRegion?.textContent ?? "";
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: {
      ...liveCard,
      status: "failed",
      error: "Pasta sem permissão",
    },
  });
  await flush();
  await waitLive();

  const liveFailedCard = page
    .find(".pn-nb-delegation")
    .find((el) => el.getAttribute("data-proposta-id") === "prop-live-fail");
  const liveErr = liveFailedCard.find(".pn-nb-delegation-error")[0];
  assert.equal(liveErr.getAttribute("role"), "alert");
  assert.equal(liveErr.getAttribute("aria-live"), "off");
  assert.equal(liveErr.textContent, "Motivo da falha: Pasta sem permissão");
  assert.equal(
    document.body.querySelector('[data-live-region="assertive"]')?.textContent,
    "Motivo da falha: Pasta sem permissão",
  );
  assert.equal(
    document.body.querySelector('[data-live-region="polite"]')?.textContent ??
      "",
    politeAfterPending,
    "falha com card.error não deve duplicar anúncio no canal polido",
  );

  // Cartão que transiciona para failed sem card.error anuncia status polido normalmente.
  const liveNoErrCard = {
    propostaId: "prop-live-fail-noerr",
    requestId: "req-live-fail-noerr",
    agente: "codex",
    rotulo: "Codex",
    pasta: "C:\\sintetico\\repo-live",
    tarefa: "Outra tarefa",
    status: "pending",
    error: null,
  };
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: liveNoErrCard,
  });
  await flush();
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: { ...liveNoErrCard, status: "failed", error: null },
  });
  await flush();
  await waitLive();
  assert.equal(
    document.body.querySelector('[data-live-region="polite"]')?.textContent,
    "Falha ao abrir sessão",
  );
});

test("NB4 (parte 2): cartão de continuação com sessaoId, guarda de 600ms, notas de resultado e encerramento", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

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

  const originalNow = performance.now.bind(performance);
  let fakeNow = 20_000;
  performance.now = () => fakeNow;
  t.after(() => {
    performance.now = originalNow;
  });

  // Cartão de continuação com sessaoId longo (exibido curto no texto e completo no data-sessao-id/title).
  const longSessaoId = "ses-1234567890abcdef";
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: {
      propostaId: "prop-inst-1",
      requestId: "mochi-inst-1",
      agente: "codex",
      rotulo: "Codex",
      pasta: "C:\\sintetico\\repo-demo",
      tarefa: "Rode os testes de regressão.",
      status: "pending",
      error: null,
      sessaoId: longSessaoId,
      acao: "instrucao",
    },
  });
  await flush();

  const card = page.find(".pn-nb-delegation")[0];
  assert.ok(card);
  assert.equal(card.getAttribute("data-acao"), "instrucao");
  assert.equal(card.getAttribute("data-sessao-id"), longSessaoId);
  assert.match(card.textContent, /Próxima instrução na sessão/);
  assert.match(card.textContent, /Instrução:/);
  assert.match(card.textContent, /Rode os testes de regressão\./);
  const sesEl = card.find(".pn-nb-delegation-session")[0];
  assert.ok(sesEl);
  assert.equal(sesEl.getAttribute("title"), longSessaoId);
  assert.equal(sesEl.textContent, "ses-1234567890…");

  // Nunca existe botão "lembrar" / "always".
  assert.ok(!card.textContent.toLowerCase().includes("lembrar"));

  // Guarda anti-clique acidental de 600 ms.
  page.find(".pn-nb-delegation-approve")[0].fire("click");
  await flush();
  assert.equal(decisions.length, 0);

  fakeNow += 650;
  page.find(".pn-nb-delegation-approve")[0].fire("click");
  await flush();
  assert.deepEqual(decisions, [
    { requestId: "mochi-inst-1", decision: "allow" },
  ]);

  // Atualiza status para started -> rótulo "Instrução enviada".
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: {
      propostaId: "prop-inst-1",
      requestId: "mochi-inst-1",
      agente: "codex",
      rotulo: "Codex",
      pasta: "C:\\sintetico\\repo-demo",
      tarefa: "Rode os testes de regressão.",
      status: "started",
      error: null,
      sessaoId: longSessaoId,
      acao: "instrucao",
    },
  });
  await flush();
  assert.match(
    page.find(".pn-nb-delegation")[0].textContent,
    /Instrução enviada/,
  );

  // Notas curtas distintas para resultado e encerramento.
  emit("nanobot:event", {
    kind: "note",
    messageId: "n-res-1",
    text: "Resultado da sessão ses-1234567890abcdef (Codex): Testes passaram.",
    stopReason: null,
    error: null,
  });
  emit("nanobot:event", {
    kind: "note",
    messageId: "n-enc-1",
    text: "Sessão ses-1234567890abcdef (Codex) encerrada.",
    stopReason: null,
    error: null,
  });
  await flush();

  const notes = page
    .find(".pn-nb-msg")
    .filter((el) => el.getAttribute("data-role") === "note");
  assert.equal(notes.length, 2);
  assert.equal(notes[0].getAttribute("data-note-kind"), "resultado");
  assert.ok(notes[0].classList.contains("note-result"));
  assert.equal(notes[1].getAttribute("data-note-kind"), "encerramento");
  assert.ok(notes[1].classList.contains("note-closed"));
});

test("delegação: estado de envio bloqueia cliques duplicados, mostra erro inline com retry, rótulos de falha por ação e ordem cronológica ancorada", async (t) => {
  cleanup(t);
  let fakeNow = 10_000;
  const originalNow = performance.now.bind(performance);
  performance.now = () => fakeNow;
  t.after(() => {
    performance.now = originalNow;
  });

  const decisionCalls = [];
  let pendingDecision = null;
  fakeRust({
    nanobot_state: () => ({
      status: readyStatus(),
      messages: [
        { id: "m-1", role: "user", content: "Rode os testes.", ts: 1 },
        {
          id: "m-2",
          role: "assistant",
          content: "Vou pedir permissão.",
          ts: 2,
        },
      ],
    }),
    approval_decision: (args) => {
      decisionCalls.push(args);
      return new Promise((resolve, reject) => {
        pendingDecision = { resolve, reject };
      });
    },
  });

  const painel = buildPainel({
    closePainel: () => {},
    decide: () => {},
    showCardFor: () => {},
    openChat: () => {},
  });
  mounted.push(painel);
  const page = painel.el;

  painel.setShown(true);
  painel.select("agentes");
  await flush();

  // Delegação chega quando m-2 é a última mensagem.
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: {
      propostaId: "prop-submit-1",
      requestId: "req-submit-1",
      agente: "codex",
      rotulo: "Codex",
      pasta: "C:\\sintetico\\repo",
      tarefa: "Rodar suite",
      status: "pending",
      error: null,
      sessaoId: "ses-abc",
      acao: "instrucao",
    },
  });
  await flush();

  // Nova mensagem chega depois da delegação -> cartão deve permanecer ancorado após m-2.
  emit("nanobot:event", {
    kind: "note",
    messageId: "m-3",
    text: "Nota posterior à proposta.",
    stopReason: null,
    error: null,
  });
  await flush();

  const logChildren = page.find(".pn-nb-log")[0].childNodes;
  const cardIdx = logChildren.findIndex(
    (el) => el.getAttribute?.("data-proposta-id") === "prop-submit-1",
  );
  const noteIdx = logChildren.findIndex((el) =>
    el.textContent?.includes("Nota posterior à proposta."),
  );
  assert.ok(cardIdx > 0, "cartão está no log");
  assert.ok(
    cardIdx < noteIdx,
    "cartão permanece ancorado antes de mensagens posteriores",
  );

  // Passa a guarda de 600ms e clica em Aprovar.
  fakeNow += 700;
  page.find(".pn-nb-delegation-approve")[0].fire("click");
  await flush();

  const cardBusy = page.find(".pn-nb-delegation")[0];
  const approveBusy = cardBusy.find(".pn-nb-delegation-approve")[0];
  const denyBusy = cardBusy.find(".pn-nb-delegation-deny")[0];
  assert.equal(approveBusy.getAttribute("aria-disabled"), "true");
  assert.equal(denyBusy.getAttribute("aria-disabled"), "true");
  assert.equal(approveBusy.textContent, "Aprovando…");
  assert.equal(decisionCalls.length, 1);

  // Segundo clique enquanto em andamento não dispara nova chamada IPC.
  approveBusy.fire("click");
  denyBusy.fire("click");
  await flush();
  assert.equal(decisionCalls.length, 1);

  // IPC rejeita -> exibe erro inline com role="alert" e reabilita botões para retry.
  pendingDecision.reject("sem resposta do daemon");
  await flush();

  const cardRetry = page.find(".pn-nb-delegation")[0];
  const errEl = cardRetry.find(".pn-nb-delegation-error")[0];
  assert.ok(errEl, "erro inline exibido no cartão");
  assert.equal(errEl.getAttribute("role"), "alert");
  assert.equal(
    cardRetry
      .find(".pn-nb-delegation-approve")[0]
      .getAttribute("aria-disabled"),
    null,
  );
  assert.equal(
    cardRetry.find(".pn-nb-delegation-deny")[0].getAttribute("aria-disabled"),
    null,
  );
  assert.equal(
    cardRetry.find(".pn-nb-delegation-approve")[0].textContent,
    "Aprovar",
  );

  // Retry funciona e transição para failed exibe rótulo específico da ação ("instrucao").
  cardRetry.find(".pn-nb-delegation-approve")[0].fire("click");
  await flush();
  assert.equal(decisionCalls.length, 2);
  pendingDecision.resolve(true);
  await flush();

  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: {
      propostaId: "prop-submit-1",
      requestId: "req-submit-1",
      agente: "codex",
      rotulo: "Codex",
      pasta: "C:\\sintetico\\repo",
      tarefa: "Rodar suite",
      status: "failed",
      error: "timeout",
      sessaoId: "ses-abc",
      acao: "instrucao",
    },
  });
  await flush();
  assert.match(
    page.find(".pn-nb-delegation")[0].textContent,
    /Falha ao enviar instrução/,
  );

  // Rótulo específico para encerrar e padrão para abrir sessão.
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: {
      propostaId: "prop-close-fail",
      requestId: "req-close-fail",
      agente: "codex",
      rotulo: "Codex",
      pasta: "",
      tarefa: "Encerrar",
      status: "failed",
      error: "processo já saiu",
      sessaoId: "ses-abc",
      acao: "encerrar",
    },
  });
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: {
      propostaId: "prop-open-fail",
      requestId: "req-open-fail",
      agente: "codex",
      rotulo: "Codex",
      pasta: "C:\\sintetico\\repo",
      tarefa: "Abrir",
      status: "failed",
      error: "binário ausente",
      sessaoId: null,
      acao: null,
    },
  });
  await flush();

  const cards = page.find(".pn-nb-delegation");
  const closeCard = cards.find(
    (c) => c.getAttribute("data-proposta-id") === "prop-close-fail",
  );
  const openCard = cards.find(
    (c) => c.getAttribute("data-proposta-id") === "prop-open-fail",
  );
  assert.match(closeCard.textContent, /Falha ao encerrar sessão/);
  assert.match(openCard.textContent, /Falha ao abrir sessão/);
});

test("NB4 (cartão): estados trabalhando, resultado, falhou, encerrada sem sobrescrever abertura, clique duplo e erro visível", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  const decisionCalls = [];
  let pendingDecision = null;
  let rejectNext = true;

  fakeRust({
    nanobot_state: () => ({
      status: readyStatus(),
      messages: [
        { id: "m-1", role: "user", content: "Rode os testes.", ts: 1 },
      ],
      delegations: [],
    }),
    approval_decision: (args) => {
      decisionCalls.push(args);
      if (rejectNext) {
        rejectNext = false;
        return Promise.reject(new Error("falha temporária de envio"));
      }
      return new Promise((resolve, reject) => {
        pendingDecision = { resolve, reject };
      });
    },
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();

  const originalNow = performance.now.bind(performance);
  let fakeNow = 30_000;
  performance.now = () => fakeNow;
  t.after(() => {
    performance.now = originalNow;
  });

  // Cartão de abertura (Codex) mostra permissões de caixa de areia sem rede.
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: {
      propostaId: "prop-open-1",
      requestId: "req-open-1",
      agente: "codex",
      rotulo: "Codex",
      pasta: "C:\\sintetico\\repo-alpha",
      tarefa: "Corrigir módulo A",
      status: "pending",
      error: null,
      acao: "abrir",
      permissoes: "Edita arquivos nesta pasta, em caixa de areia sem rede.",
    },
  });
  await flush();

  const openCard = page.find(".pn-nb-delegation")[0];
  assert.match(
    openCard.textContent,
    /Edita arquivos nesta pasta, em caixa de areia sem rede\./,
  );

  // Passa guarda de 600ms e clica Aprovar: falha de envio exibe alerta e reabilita botões.
  fakeNow += 700;
  openCard.find(".pn-nb-delegation-approve")[0].fire("click");
  await flush();

  assert.equal(decisionCalls.length, 1);
  const cardAfterErr = page.find(".pn-nb-delegation")[0];
  const errBanner = cardAfterErr.find(".pn-nb-delegation-error")[0];
  assert.ok(errBanner, "erro de envio deve aparecer no cartão");
  assert.equal(errBanner.getAttribute("role"), "alert");
  assert.equal(
    cardAfterErr.find(".pn-nb-delegation-approve")[0].hasAttribute("disabled"),
    false,
  );
  assert.equal(
    cardAfterErr
      .find(".pn-nb-delegation-approve")[0]
      .getAttribute("aria-disabled"),
    null,
  );
  assert.equal(
    cardAfterErr.find(".pn-nb-delegation-deny")[0].hasAttribute("disabled"),
    false,
  );
  assert.equal(
    cardAfterErr
      .find(".pn-nb-delegation-deny")[0]
      .getAttribute("aria-disabled"),
    null,
  );

  // Novo clique desabilita botões imediatamente ("Aprovando…") com aria-disabled e bloqueia clique duplo.
  cardAfterErr.find(".pn-nb-delegation-approve")[0].fire("click");
  await flush();
  const cardBusy = page.find(".pn-nb-delegation")[0];
  const approveBusy = cardBusy.find(".pn-nb-delegation-approve")[0];
  const denyBusy = cardBusy.find(".pn-nb-delegation-deny")[0];
  assert.equal(approveBusy.hasAttribute("disabled"), false);
  assert.equal(denyBusy.hasAttribute("disabled"), false);
  assert.equal(approveBusy.getAttribute("aria-disabled"), "true");
  assert.equal(denyBusy.getAttribute("aria-disabled"), "true");
  assert.equal(approveBusy.textContent, "Aprovando…");
  assert.equal(decisionCalls.length, 2);

  // Segundo clique enquanto envia é ignorado.
  approveBusy.fire("click");
  denyBusy.fire("click");
  await flush();
  assert.equal(decisionCalls.length, 2);

  pendingDecision.resolve(undefined);
  await flush();

  // Estado trabalhando -> mostra "Trabalhando…" sem botões.
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: {
      propostaId: "prop-open-1",
      requestId: "req-open-1",
      agente: "codex",
      rotulo: "Codex",
      pasta: "C:\\sintetico\\repo-alpha",
      tarefa: "Corrigir módulo A",
      status: "working",
      error: null,
      sessaoId: "ses-abcd1234",
      acao: "abrir",
    },
  });
  await flush();
  const workingCard = page.find(".pn-nb-delegation")[0];
  assert.match(workingCard.textContent, /Trabalhando…/);
  assert.equal(workingCard.find(".pn-nb-delegation-approve").length, 0);

  // Estado resultado (started) e nota de resultado.
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: {
      propostaId: "prop-open-1",
      requestId: "req-open-1",
      agente: "codex",
      rotulo: "Codex",
      pasta: "C:\\sintetico\\repo-alpha",
      tarefa: "Corrigir módulo A",
      status: "started",
      error: null,
      sessaoId: "ses-abcd1234",
      acao: "abrir",
    },
  });
  emit("nanobot:event", {
    kind: "note",
    messageId: "n-res-ok",
    text: "Resultado da sessão ses-abcd1234 (Codex): módulo A corrigido.",
    stopReason: null,
    error: null,
  });
  await flush();
  assert.match(page.find(".pn-nb-delegation")[0].textContent, /Sessão aberta/);
  assert.match(page.find(".pn-nb-log")[0].textContent, /módulo A corrigido/);

  // Encerrar chega com seu próprio propostaId -> não sobrescreve pasta/tarefa do cartão de abertura e mostra "Sessão encerrada".
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: {
      propostaId: "prop-close-1",
      requestId: "",
      agente: "codex",
      rotulo: "Codex",
      pasta: "C:\\sintetico\\repo-alpha",
      tarefa: "",
      status: "started",
      error: null,
      sessaoId: "ses-abcd1234",
      acao: "encerrar",
    },
  });
  await flush();

  const cardsAfterClose = page.find(".pn-nb-delegation");
  assert.equal(cardsAfterClose.length, 2);
  const keptOpen = cardsAfterClose.find(
    (c) => c.getAttribute("data-proposta-id") === "prop-open-1",
  );
  const closedCard = cardsAfterClose.find(
    (c) => c.getAttribute("data-proposta-id") === "prop-close-1",
  );
  assert.ok(keptOpen);
  assert.match(keptOpen.textContent, /C:\\sintetico\\repo-alpha/);
  assert.match(keptOpen.textContent, /Corrigir módulo A/);
  assert.ok(closedCard);
  assert.match(closedCard.textContent, /Sessão encerrada/);

  // Estado falhou para instrução e encerramento exibe rótulos específicos.
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: {
      propostaId: "prop-inst-fail",
      requestId: "req-inst-fail",
      agente: "claude",
      rotulo: "Claude Code",
      pasta: "C:\\sintetico\\repo-alpha",
      tarefa: "Continuar",
      status: "failed",
      error: "não foi possível continuar esta conversa",
      sessaoId: "ses-abcd1234",
      acao: "instrucao",
    },
  });
  emit("nanobot:event", {
    kind: "delegation_status",
    messageId: null,
    text: null,
    stopReason: null,
    error: null,
    delegation: {
      propostaId: "prop-enc-fail",
      requestId: "req-enc-fail",
      agente: "claude",
      rotulo: "Claude Code",
      pasta: "C:\\sintetico\\repo-alpha",
      tarefa: "Encerrar sessão em andamento",
      status: "failed",
      error: "processo não respondeu",
      sessaoId: "ses-abcd1234",
      acao: "encerrar",
    },
  });
  await flush();

  const allCards = page.find(".pn-nb-delegation");
  const instFail = allCards.find(
    (c) => c.getAttribute("data-proposta-id") === "prop-inst-fail",
  );
  const encFail = allCards.find(
    (c) => c.getAttribute("data-proposta-id") === "prop-enc-fail",
  );
  assert.match(instFail.textContent, /Falha ao enviar instrução/);
  assert.match(
    instFail.textContent,
    /não foi possível continuar esta conversa/,
  );
  assert.match(encFail.textContent, /Falha ao encerrar sessão/);
});

function stubAnimationFrames(t) {
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  let nextId = 1;
  const pending = new Map();
  const cancelled = [];
  let scheduledCount = 0;

  globalThis.requestAnimationFrame = (cb) => {
    const id = nextId++;
    scheduledCount++;
    pending.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    cancelled.push(id);
    pending.delete(id);
  };

  t.after(() => {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancel;
  });

  return {
    get pendingCount() {
      return pending.size;
    },
    get scheduledCount() {
      return scheduledCount;
    },
    get cancelled() {
      return cancelled;
    },
    resetCounters() {
      scheduledCount = 0;
      cancelled.length = 0;
    },
    flushAll() {
      const entries = [...pending.entries()];
      pending.clear();
      for (const [, cb] of entries) cb(0);
      return entries.length;
    },
  };
}

test("coalescing: rajada de deltas agenda um único requestAnimationFrame e preserva identidade dos nós históricos", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  const raf = stubAnimationFrames(t);

  const history = Array.from({ length: 12 }, (_, i) => ({
    id: `hist-${i}`,
    role: i % 2 === 0 ? "user" : "assistant",
    content: `Histórico ${i}`,
    ts: i + 1,
  }));

  fakeRust({
    nanobot_state: () => ({ status: readyStatus(), messages: history }),
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();
  raf.flushAll();
  raf.resetCounters();

  const logBefore = page.find(".pn-nb-log")[0];
  const histNodesBefore = page.find(".pn-nb-msg");
  assert.equal(histNodesBefore.length, 12);

  emit("nanobot:event", {
    kind: "start",
    messageId: "stream-coalesce-1",
    text: null,
    stopReason: null,
    error: null,
  });
  await flush();

  const streamingBubble = page
    .find(".pn-nb-msg")
    .find((el) => el.classList.contains("streaming"));
  assert.ok(streamingBubble, "bolha de streaming montada no start");
  assert.equal(
    streamingBubble.getAttribute("data-streaming-id"),
    "stream-coalesce-1",
  );
  assert.equal(streamingBubble.textContent, "Pensando…");

  // Delta vazio não muda estado e não agenda frame.
  emit("nanobot:event", {
    kind: "delta",
    messageId: "stream-coalesce-1",
    text: "",
    stopReason: null,
    error: null,
  });
  assert.equal(raf.scheduledCount, 0, "delta vazio não agenda rAF");

  // Rajada de deltas antes do próximo frame: agenda apenas 1 rAF.
  for (const chunk of ["Um ", "dois ", "três ", "quatro."]) {
    emit("nanobot:event", {
      kind: "delta",
      messageId: "stream-coalesce-1",
      text: chunk,
      stopReason: null,
      error: null,
    });
  }
  assert.equal(raf.scheduledCount, 1, "rajada coalescida em um único rAF");
  assert.equal(raf.pendingCount, 1);
  assert.equal(
    streamingBubble.textContent,
    "Pensando…",
    "DOM só atualiza quando o frame dispara",
  );

  // Flush do único frame renderiza o texto combinado sem recriar nenhum nó.
  assert.equal(raf.flushAll(), 1);
  assert.equal(page.find(".pn-nb-log")[0], logBefore);
  const currentMsgs = page.find(".pn-nb-msg");
  for (let i = 0; i < histNodesBefore.length; i++) {
    assert.equal(
      currentMsgs[i],
      histNodesBefore[i],
      `nó histórico ${i} deve manter identidade`,
    );
  }
  assert.equal(streamingBubble.textContent, "Um dois três quatro.");

  // Helper patchNanobotStreamingText rejeita id divergente ou nulo.
  assert.equal(
    patchNanobotStreamingText(page, {
      ...createNanobotViewState(),
      streamingId: "outro-id",
      streamingText: "não deve aplicar",
    }),
    false,
  );
  assert.equal(
    patchNanobotStreamingText(page, {
      ...createNanobotViewState(),
      streamingId: null,
      streamingText: "não deve aplicar",
    }),
    false,
  );
  assert.equal(streamingBubble.textContent, "Um dois três quatro.");
});

test("coalescing edge cases: delta sem start faz fallback, done/error/close cancelam frame pendente", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  const raf = stubAnimationFrames(t);

  fakeRust({
    nanobot_state: () => ({
      status: readyStatus(),
      messages: [{ id: "m-1", role: "user", content: "Oi", ts: 1 }],
    }),
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();
  raf.flushAll();
  raf.resetCounters();

  // 1. Delta sem start prévio: patchNanobotStreamingText retorna false e fallback draw() monta bolha e controles ocupados.
  emit("nanobot:event", {
    kind: "delta",
    messageId: "no-start-1",
    text: "Sem start prévio",
    stopReason: null,
    error: null,
  });
  assert.equal(raf.pendingCount, 1);
  raf.flushAll();

  const bubble1 = page
    .find(".pn-nb-msg")
    .find((el) => el.classList.contains("streaming"));
  assert.ok(bubble1, "fallback draw() monta bolha de streaming");
  assert.equal(bubble1.getAttribute("data-streaming-id"), "no-start-1");
  assert.equal(bubble1.textContent, "Sem start prévio");
  assert.equal(page.find(".pn-nb-stop").length, 1, "botão Parar visível");

  // 2. Done chega antes do frame enfileirado: cancela o rAF e não deixa texto antigo sobrescrever o estado final.
  raf.resetCounters();
  emit("nanobot:event", {
    kind: "delta",
    messageId: "no-start-1",
    text: " + pendente",
    stopReason: null,
    error: null,
  });
  assert.equal(raf.pendingCount, 1);
  emit("nanobot:event", {
    kind: "done",
    messageId: "no-start-1",
    text: "Resposta final",
    stopReason: "end_turn",
    error: null,
  });
  assert.equal(raf.pendingCount, 0, "done cancela o frame de delta pendente");
  assert.equal(raf.cancelled.length, 1);
  assert.equal(
    page.find(".pn-nb-msg").some((el) => el.classList.contains("streaming")),
    false,
  );
  assert.match(page.find(".pn-nb-log")[0].textContent, /Resposta final/);

  // 3. Error chega antes do frame enfileirado: cancela o rAF e exibe erro.
  emit("nanobot:event", {
    kind: "start",
    messageId: "err-stream",
    text: null,
    stopReason: null,
    error: null,
  });
  raf.resetCounters();
  emit("nanobot:event", {
    kind: "delta",
    messageId: "err-stream",
    text: "parcial",
    stopReason: null,
    error: null,
  });
  assert.equal(raf.pendingCount, 1);
  emit("nanobot:event", {
    kind: "error",
    messageId: "err-stream",
    text: null,
    stopReason: null,
    error: "falha no meio do stream",
  });
  assert.equal(raf.pendingCount, 0, "error cancela o frame de delta pendente");
  assert.equal(raf.cancelled.length, 1);
  assert.match(
    page.find(".pn-nb-error")[0].textContent,
    /falha no meio do stream/,
  );

  // 4. Fechar o painel com frame enfileirado cancela o rAF pendente.
  emit("nanobot:event", {
    kind: "start",
    messageId: "close-stream",
    text: null,
    stopReason: null,
    error: null,
  });
  raf.resetCounters();
  emit("nanobot:event", {
    kind: "delta",
    messageId: "close-stream",
    text: "antes de fechar",
    stopReason: null,
    error: null,
  });
  assert.equal(raf.pendingCount, 1);
  painel.setShown(false);
  assert.equal(raf.pendingCount, 0, "setShown(false) cancela o frame pendente");
  assert.equal(raf.cancelled.length, 1);
});

test("benchmark: thread com 200 mensagens recebendo 500 deltas coalesce em 1 frame com zero createElement", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  const raf = stubAnimationFrames(t);

  const history = Array.from({ length: 200 }, (_, i) => ({
    id: `b-${i}`,
    role: i % 2 === 0 ? "user" : "assistant",
    content: `Mensagem ${i}`,
    ts: i + 1,
  }));

  fakeRust({
    nanobot_state: () => ({ status: readyStatus(), messages: history }),
  });

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();
  raf.flushAll();

  emit("nanobot:event", {
    kind: "start",
    messageId: "bench-stream",
    text: null,
    stopReason: null,
    error: null,
  });
  await flush();
  raf.flushAll();
  raf.resetCounters();

  const log = page.find(".pn-nb-log")[0];
  const histBefore = page
    .find(".pn-nb-msg")
    .filter((el) => !el.classList.contains("streaming"));
  assert.equal(histBefore.length, 200);
  const streamingBubble = page
    .find(".pn-nb-msg")
    .find((el) => el.classList.contains("streaming"));
  const streamingText = streamingBubble.querySelector(".pn-nb-msg-text");

  let createElementCount = 0;
  const origCreateElement = document.createElement;
  document.createElement = (...args) => {
    createElementCount++;
    return origCreateElement(...args);
  };
  t.after(() => {
    document.createElement = origCreateElement;
  });

  let textWrites = 0;
  const textDesc = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(streamingText),
    "textContent",
  );
  Object.defineProperty(streamingText, "textContent", {
    get() {
      return textDesc.get.call(this);
    },
    set(value) {
      textWrites++;
      return textDesc.set.call(this, value);
    },
    configurable: true,
  });

  let scrollHeightReads = 0;
  let fakeScrollHeight = 4000;
  Object.defineProperty(log, "scrollHeight", {
    get() {
      scrollHeightReads++;
      return fakeScrollHeight;
    },
    set(value) {
      fakeScrollHeight = value;
    },
    configurable: true,
  });
  log.clientHeight = 400;
  log.scrollTop = 3600;

  let expected = "";
  for (let i = 0; i < 500; i++) {
    const chunk = `t${i} `;
    expected += chunk;
    emit("nanobot:event", {
      kind: "delta",
      messageId: "bench-stream",
      text: chunk,
      stopReason: null,
      error: null,
    });
  }

  assert.equal(
    raf.scheduledCount,
    1,
    "500 deltas em rajada agendam apenas 1 rAF",
  );
  assert.equal(raf.flushAll(), 1);
  assert.equal(
    createElementCount,
    0,
    "nenhum createElement durante 500 deltas",
  );
  assert.equal(
    textWrites,
    1,
    "apenas 1 escrita em textContent para 500 deltas",
  );
  assert.ok(
    scrollHeightReads <= 5,
    `leituras de scrollHeight coalescidas (recebido: ${scrollHeightReads})`,
  );
  assert.equal(streamingText.textContent, expected);

  const histAfter = page
    .find(".pn-nb-msg")
    .filter((el) => !el.classList.contains("streaming"));
  assert.equal(histAfter.length, 200);
  for (let i = 0; i < 200; i++) {
    assert.equal(histAfter[i], histBefore[i]);
  }
});
