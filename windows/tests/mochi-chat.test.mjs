// Testes da M1.6 para src/views/chat.ts: estados do Mochi na ilha,
// pausa rápida sincronizada, botão cancelar, ocultação de <mochi_tool_call>
// durante streaming e erro visível sem perda de contexto.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { tick as flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

installFakeDom();
const { buildPrompt, stripMochiToolMarkup } = await import(
  "../src/views/chat.ts"
);
const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");

let answers;
const plainInvoke = internals.invoke;
internals.invoke = async (cmd, args) => {
  const result = await plainInvoke(cmd, args);
  if (cmd in answers)
    return typeof answers[cmd] === "function"
      ? answers[cmd](args)
      : answers[cmd];
  return result;
};

let view;
beforeEach(() => {
  calls.length = 0;
  answers = {};
  setLanguage("pt-BR");
  State.settings = { ...DEFAULT_SETTINGS, chatModels: {} };
  State.chatHistory = [];
  State.stateOverride = null;
  State.mochiRunState = null;
  State.mochiQueue = [];
  State.mochiDeferredOutcome = null;
  State.mochiInterrupting = false;
  State.paused = false;
  State.noteMessage = null;
  State.view = "prompt";
  State.droppedFile = null;
  State.windowContext = null;
  view = buildPrompt(() => {});
  view.sync();
});

const $ = (cls) => view.el.querySelector(cls);

test("mochi-run-state atualiza todas as 5 transições no chat e o stateOverride da ilha", () => {
  assert.equal($(".mochi-run-status").style.display, "none");

  emit("mochi-run-state", { state: "thinking", tool: null, detail: null });
  assert.equal(State.stateOverride, "thinking");
  assert.equal($(".mochi-run-status").dataset.phase, "thinking");
  assert.equal($(".mochi-run-status").textContent, "Pensando…");

  emit("mochi-run-state", {
    state: "awaiting_click",
    tool: "demo_medium",
    detail: null,
  });
  assert.equal(State.stateOverride, "approval");
  assert.equal($(".mochi-run-status").dataset.phase, "awaiting_click");
  assert.match(
    $(".mochi-run-status").textContent,
    /Aguardando clique… \(demo_medium\)/,
  );

  emit("mochi-run-state", { state: "executing", tool: "ping", detail: null });
  assert.equal(State.stateOverride, "working");
  assert.equal($(".mochi-run-status").dataset.phase, "executing");
  assert.match($(".mochi-run-status").textContent, /Executando… \(ping\)/);

  emit("mochi-run-state", { state: "done", tool: "ping", detail: null });
  assert.equal(State.stateOverride, null);
  assert.equal($(".mochi-run-status").dataset.phase, "done");
  assert.match($(".mochi-run-status").textContent, /Feito \(ping\)/);

  State.chatHistory = [{ id: 1, role: "user", content: "faça um ping" }];
  emit("mochi-run-state", {
    state: "failed",
    tool: "ping",
    detail: "O assistente está em pausa.",
  });
  assert.equal(State.stateOverride, null);
  assert.equal($(".mochi-run-status").dataset.phase, "failed");
  assert.match($(".mochi-run-status").textContent, /Falhou \(ping\)/);
  assert.equal($(".mochi-run-error").hidden, false);
  assert.match(
    $(".mochi-run-error").textContent,
    /O assistente está em pausa\./,
  );
  assert.equal(State.chatHistory.length, 1);
});

test("pausa rápida no chat envia set_paused e sincroniza com evento mochi-paused", async () => {
  const pauseBtn = $(".mochi-pause-btn");
  assert.equal(pauseBtn.textContent, "Pausar");
  assert.ok(!pauseBtn.classList.contains("on"));

  pauseBtn.fire("click");
  await flush();
  assert.equal(State.paused, true);
  assert.equal(pauseBtn.textContent, "Em pausa");
  assert.ok(pauseBtn.classList.contains("on"));
  assert.deepEqual(sent("set_paused"), [{ paused: true }]);

  emit("mochi-paused", false);
  assert.equal(State.paused, false);
  assert.equal(pauseBtn.textContent, "Pausar");
  assert.ok(!pauseBtn.classList.contains("on"));

  emit("mochi-paused", true);
  assert.equal(State.paused, true);
  assert.equal(pauseBtn.textContent, "Em pausa");
});

test("botão Pausar e linha de status ficam ocultos em repouso e aparecem durante execução ou pausa", async () => {
  const statusRow = $(".mochi-status-row");
  const pauseBtn = $(".mochi-pause-btn");
  const cancelBtn = $(".mochi-cancel-btn");
  const runStatus = $(".mochi-run-status");

  // Idle and unpaused: all status controls and statusRow hidden.
  assert.equal(runStatus.style.display, "none");
  assert.equal(cancelBtn.style.display, "none");
  assert.equal(pauseBtn.style.display, "none");
  assert.equal(statusRow.style.display, "none");

  // Paused while idle: pauseBtn and statusRow appear so user can resume.
  emit("mochi-paused", true);
  assert.equal(pauseBtn.style.display, "inline-flex");
  assert.equal(statusRow.style.display, "");
  assert.equal(pauseBtn.textContent, "Em pausa");

  // Resumed while idle: hidden again.
  emit("mochi-paused", false);
  assert.equal(pauseBtn.style.display, "none");
  assert.equal(statusRow.style.display, "none");

  // Active run via sending: statusRow, cancelBtn, and pauseBtn visible.
  let resolveSend;
  answers.chat_send = () => new Promise((resolve) => (resolveSend = resolve));
  $(".chat-input").value = "olá";
  $(".send-btn").fire("click");
  await flush();
  view.sync();

  assert.equal(cancelBtn.style.display, "inline-flex");
  assert.equal(pauseBtn.style.display, "inline-flex");
  assert.equal(statusRow.style.display, "");

  resolveSend({ text: "oi" });
  await flush();
  await flush();
  State.applyMochiRunState(null);
  view.sync();

  assert.equal(pauseBtn.style.display, "none");
  assert.equal(statusRow.style.display, "none");

  // Active mochiRunState alone also keeps statusRow and pauseBtn visible.
  emit("mochi-run-state", { state: "thinking", tool: null, detail: null });
  assert.equal(runStatus.style.display, "inline-flex");
  assert.equal(pauseBtn.style.display, "inline-flex");
  assert.equal(statusRow.style.display, "");
});

test("botão Cancelar aparece apenas durante execução e chama mochi_cancel_execution", async () => {
  const cancelBtn = $(".mochi-cancel-btn");
  assert.equal(cancelBtn.style.display, "none");

  let rejectSend;
  answers.chat_send = () => new Promise((_, reject) => (rejectSend = reject));
  $(".chat-input").value = "faça um ping";
  $(".send-btn").fire("click");
  await flush();
  view.sync();

  assert.equal(cancelBtn.style.display, "inline-flex");
  assert.equal(cancelBtn.disabled, false);

  cancelBtn.fire("click");
  await flush();
  assert.equal(sent("mochi_cancel_execution").length, 1);
  assert.equal(cancelBtn.disabled, true);

  rejectSend(new Error("Execução cancelada pelo usuário."));
  await flush();
  await flush();
  view.sync();

  assert.equal(cancelBtn.style.display, "none");
  assert.equal(State.mochiRunState?.state, "failed");
  assert.equal(State.view, "prompt");
  assert.equal($(".chat-input").value, "faça um ping");
  assert.match(
    $(".mochi-run-error").textContent,
    /Não foi possível enviar a mensagem\./,
  );
});

test("oculta tags <mochi_tool_call> parciais e completas durante streaming e resposta final", async () => {
  assert.equal(
    stripMochiToolMarkup('Olá <mochi_tool_call>{"tool":"ping"}'),
    "Olá",
  );
  assert.equal(
    stripMochiToolMarkup('Início <mochi_tool_call>{"tool":"pi'),
    "Início",
  );

  let resolveSend;
  answers.chat_send = () => new Promise((resolve) => (resolveSend = resolve));
  $(".chat-input").value = "faça um ping";
  $(".send-btn").fire("click");
  await flush();
  view.sync();

  // Delta apenas com bloco parcial de tool call: mantém dots e não cria bolha vazia.
  emit("chat-delta", '<mochi_tool_call>{"tool":"pi');
  assert.ok($(".typing"));
  assert.equal(view.el.find(".reply").length, 0);

  // Delta já com texto limpo após tool result: exibe apenas a resposta natural.
  emit("chat-delta", "Ping concluído: **lumen-mochi-m1**");
  assert.equal($(".typing"), null);
  assert.equal(view.el.find(".reply").length, 1);
  assert.equal(
    view.el.find(".reply")[0].textContent,
    "Ping concluído: lumen-mochi-m1",
  );

  resolveSend({
    text: 'Ping concluído: **lumen-mochi-m1** <mochi_tool_call>{"tool":"ping"}</mochi_tool_call>',
  });
  await flush();
  await flush();
  view.sync();

  const finalReplies = view.el.find(".reply");
  assert.equal(finalReplies.length, 1);
  assert.equal(finalReplies[0].textContent, "Ping concluído: lumen-mochi-m1");
  assert.ok(!finalReplies[0].textContent.includes("mochi_tool_call"));
});

test("erro na 1ª mensagem reverte State.chatHistory, preserva State.droppedFile e permite reenvio", async () => {
  State.droppedFile = {
    path: "C:\\tmp\\doc.txt",
    name: "doc.txt",
    kind: "file",
  };
  let attempt = 0;
  answers.chat_send = () => {
    attempt += 1;
    if (attempt === 1) return Promise.reject(new Error("falha temporária"));
    return Promise.resolve({ text: "ok com arquivo" });
  };

  $(".chat-input").value = "analise o arquivo";
  $(".send-btn").fire("click");
  await flush();
  await flush();
  view.sync();

  assert.equal(State.chatHistory.length, 0);
  assert.equal(State.view, "prompt");
  assert.equal($(".chat-input").value, "analise o arquivo");
  assert.equal($(".mochi-run-error").hidden, false);
  assert.match(
    $(".mochi-run-error").textContent,
    /Não foi possível enviar a mensagem\./,
  );
  assert.ok($(".mochi-error-retry"));
  assert.ok($(".mochi-error-switch"));
  assert.deepEqual(State.droppedFile, {
    path: "C:\\tmp\\doc.txt",
    name: "doc.txt",
    kind: "file",
  });

  // Usuário clica em Tentar novamente no banner inline.
  $(".mochi-error-retry").fire("click");
  await flush();
  await flush();
  view.sync();

  const reqs = sent("chat_send");
  assert.equal(reqs.length, 2);
  assert.equal(reqs[1].context?.kind, "file");
  assert.equal(reqs[1].context?.path, "C:\\tmp\\doc.txt");
  assert.equal(State.chatHistory.length, 2);
  assert.equal($(".mochi-run-error").hidden, true);
});

test("enfileira mensagem durante turno ativo, mantém campo destravado e sincroniza ilha e painel", async () => {
  const drawerView = buildPrompt(() => {}, {
    active: () => true,
    embedded: true,
  });
  drawerView.sync();

  let resolveSend;
  answers.chat_send = () => new Promise((resolve) => (resolveSend = resolve));
  answers.mochi_enqueue_message = ({ text }) => {
    const item = { id: 101, text };
    emit("mochi-queue", [item]);
    return item;
  };

  $(".chat-input").value = "Organize minhas tarefas de amanhã";
  $(".send-btn").fire("click");
  await flush();
  view.sync();
  drawerView.sync();

  assert.equal($(".chat-input").disabled, false);
  assert.equal(drawerView.el.querySelector(".chat-input").disabled, false);

  $(".chat-input").value = "Inclua também a revisão do orçamento antes das 14h";
  $(".send-btn").fire("click");
  await flush();
  view.sync();
  drawerView.sync();

  assert.deepEqual(sent("mochi_enqueue_message"), [
    { text: "Inclua também a revisão do orçamento antes das 14h" },
  ]);
  assert.equal($(".chat-input").value, "");
  assert.equal($(".mochi-queue-strip").hidden, false);
  assert.equal(
    $(".mochi-queue-title").textContent,
    "Na fila · Entra no próximo passo",
  );
  assert.equal(
    $(".mochi-queue-preview").textContent,
    "Inclua também a revisão do orçamento antes das 14h",
  );
  assert.equal($(".mochi-queue-send-now").textContent, "Enviar agora");
  assert.equal($(".mochi-queue-remove").textContent, "Remover");
  // Gaveta do painel mostra o mesmo item na fila.
  assert.equal(drawerView.el.querySelector(".mochi-queue-strip").hidden, false);
  assert.equal(
    drawerView.el.querySelector(".mochi-queue-preview").textContent,
    "Inclua também a revisão do orçamento antes das 14h",
  );

  // Quando o backend drena a fila entre passos, a faixa some sem disparar novo turno no fim.
  emit("mochi-queue", []);
  await flush();
  view.sync();
  assert.equal($(".mochi-queue-strip").hidden, true);

  resolveSend({ text: "Tarefas organizadas com a revisão do orçamento." });
  await flush();
  await flush();
  assert.equal(sent("chat_send").length, 1);
});

test("botão Remover retira item da fila sem cancelar o turno ativo", async () => {
  let resolveSend;
  answers.chat_send = () => new Promise((resolve) => (resolveSend = resolve));
  answers.mochi_enqueue_message = ({ text }) => {
    const item = { id: 202, text };
    emit("mochi-queue", [item]);
    return item;
  };
  answers.mochi_remove_queued_message = () => {
    emit("mochi-queue", []);
    return true;
  };

  $(".chat-input").value = "verifique e-mails";
  $(".send-btn").fire("click");
  await flush();

  $(".chat-input").value = "esqueça esse detalhe";
  $(".send-btn").fire("click");
  await flush();
  view.sync();

  assert.equal($(".mochi-queue-strip").hidden, false);
  $(".mochi-queue-remove").fire("click");
  await flush();
  view.sync();

  assert.deepEqual(sent("mochi_remove_queued_message"), [{ id: 202 }]);
  assert.equal(sent("mochi_cancel_execution").length, 0);
  assert.equal(sent("mochi_interrupt_run").length, 0);
  assert.equal($(".mochi-queue-strip").hidden, true);

  resolveSend({ text: "E-mails verificados." });
  await flush();
  await flush();
  assert.equal(sent("chat_send").length, 1);
});

test("botão Enviar agora interrompe turno ativo sem banner de erro e inicia o item selecionado", async () => {
  let rejectFirst;
  let resolveSecond;
  let sendCount = 0;
  answers.chat_send = () => {
    sendCount += 1;
    if (sendCount === 1) {
      return new Promise((_, reject) => (rejectFirst = reject));
    }
    return new Promise((resolve) => (resolveSecond = resolve));
  };
  answers.mochi_enqueue_message = ({ text }) => {
    const item = { id: 303, text };
    emit("mochi-queue", [item]);
    return item;
  };
  answers.mochi_interrupt_run = ({ id }) => {
    emit("mochi-queue", []);
    return { id, text: "Priorize o orçamento agora" };
  };

  $(".chat-input").value = "tarefa longa";
  $(".send-btn").fire("click");
  await flush();

  $(".chat-input").value = "Priorize o orçamento agora";
  $(".send-btn").fire("click");
  await flush();
  view.sync();

  $(".mochi-queue-send-now").fire("click");
  await flush();
  assert.deepEqual(sent("mochi_interrupt_run"), [{ id: 303 }]);

  // Mesmo que chegue erro de cancelamento do turno interrompido, nenhum banner de falha aparece.
  emit("mochi-run-state", {
    state: "failed",
    tool: null,
    detail: "Execução cancelada pelo usuário.",
  });
  rejectFirst(new Error("Execução cancelada pelo usuário."));
  await flush();
  await flush();
  view.sync();

  assert.equal($(".mochi-run-error").hidden, true);
  assert.equal(sent("chat_send").length, 2);
  assert.equal(sent("chat_send")[1].query, "Priorize o orçamento agora");

  resolveSecond({ text: "Orçamento priorizado." });
  await flush();
  await flush();
  view.sync();

  assert.equal(State.chatHistory.at(-1)?.content, "Orçamento priorizado.");
  assert.equal($(".mochi-run-error").hidden, true);
});

test("item não consumido antes do fim do turno dispara automaticamente como próximo turno", async () => {
  let resolveFirst;
  let resolveSecond;
  let sendCount = 0;
  answers.chat_send = () => {
    sendCount += 1;
    if (sendCount === 1) {
      return new Promise((resolve) => (resolveFirst = resolve));
    }
    return new Promise((resolve) => (resolveSecond = resolve));
  };
  answers.mochi_enqueue_message = ({ text }) => {
    const item = { id: 404, text };
    emit("mochi-queue", [item]);
    return item;
  };

  $(".chat-input").value = "primeira pergunta";
  $(".send-btn").fire("click");
  await flush();

  $(".chat-input").value = "segunda pergunta no fim";
  $(".send-btn").fire("click");
  await flush();
  view.sync();

  // Turno 1 termina sem drenar a fila (chegou durante o último passo).
  resolveFirst({ text: "Resposta 1." });
  await flush();
  await flush();
  view.sync();

  assert.equal(sent("chat_send").length, 2);
  assert.equal(sent("chat_send")[1].query, "segunda pergunta no fim");
  assert.equal($(".mochi-queue-strip").hidden, true);

  resolveSecond({ text: "Resposta 2." });
  await flush();
  await flush();
  assert.deepEqual(
    State.chatHistory.map((m) => m.content),
    [
      "primeira pergunta",
      "Resposta 1.",
      "segunda pergunta no fim",
      "Resposta 2.",
    ],
  );
});

test("perguntar_ao_dono preserva item na fila sem enviá-lo automaticamente como resposta", async () => {
  let resolveFirst;
  answers.chat_send = () => new Promise((resolve) => (resolveFirst = resolve));
  answers.mochi_enqueue_message = ({ text }) => {
    const item = { id: 505, text };
    emit("mochi-queue", [item]);
    return item;
  };

  $(".chat-input").value = "agendar reunião";
  $(".send-btn").fire("click");
  await flush();

  $(".chat-input").value = "lembre também do orçamento";
  $(".send-btn").fire("click");
  await flush();

  emit("mochi-run-state", {
    state: "done",
    tool: "perguntar_ao_dono",
    detail: null,
  });
  resolveFirst({ text: "Qual horário você prefere?\n1. 10h\n2. 14h" });
  await flush();
  await flush();
  view.sync();

  assert.equal(sent("chat_send").length, 1);
  assert.equal($(".mochi-queue-strip").hidden, false);
  assert.equal(
    $(".mochi-queue-preview").textContent,
    "lembre também do orçamento",
  );
});

test("mochi-deferred-outcome exibe confirmação, falhas e avisos em pt-BR sem bloquear o chat", () => {
  const banner = $(".mochi-deferred-outcome");
  assert.equal(banner.hidden, true);

  emit("mochi-deferred-outcome", {
    requestId: "mochi-1",
    toolId: "orbit_criar_pendencia",
    status: "succeeded",
    summary: "Ação concluída (orbit_criar_pendencia): Pendência criada.",
  });
  assert.equal(banner.hidden, false);
  assert.equal(banner.dataset.status, "succeeded");
  assert.equal(banner.dataset.tone, "ok");
  assert.equal(banner.getAttribute("role"), "status");
  assert.match(banner.textContent, /Ação concluída \(orbit_criar_pendencia\)/);

  emit("mochi-deferred-outcome", {
    requestId: "mochi-2",
    toolId: "enviar_formulario",
    status: "verification_failed",
    summary:
      "Falha na verificação (enviar_formulario): confirmação não encontrada.",
  });
  assert.equal(banner.hidden, false);
  assert.equal(banner.dataset.status, "verification_failed");
  assert.equal(banner.dataset.tone, "fail");
  assert.equal(banner.getAttribute("role"), "alert");
  assert.match(banner.textContent, /Falha na verificação/);

  emit("mochi-deferred-outcome", {
    requestId: "mochi-3",
    toolId: "orbit_criar_pendencia",
    status: "timed_out",
    summary: "Ação expirada por tempo limite (orbit_criar_pendencia).",
  });
  assert.equal(banner.dataset.status, "timed_out");
  assert.equal(banner.dataset.tone, "warn");
  assert.equal(banner.getAttribute("role"), "status");

  emit("mochi-deferred-outcome", {
    requestId: "mochi-4",
    toolId: "orbit_criar_pendencia",
    status: "paused",
    summary: "Ação bloqueada pela pausa rápida (orbit_criar_pendencia).",
  });
  assert.equal(banner.dataset.status, "paused");
  assert.equal(banner.dataset.tone, "warn");
  assert.equal($(".chat-input").disabled, false);

  $(".mochi-deferred-dismiss").fire("click");
  assert.equal(State.mochiDeferredOutcome, null);
  assert.equal(banner.hidden, true);
});

const wait = (ms = 70) => new Promise((resolve) => setTimeout(resolve, ms));

test("fila de mensagens expõe heading semântico, papéis de lista e aria-describedby sem sobrescrever rótulo visível", () => {
  document.body.append(view.el);
  emit("mochi-queue", [
    { id: 701, text: "Revisar orçamento de abril" },
    { id: 702, text: "Confirmar agenda de amanhã" },
  ]);
  view.sync();

  const strip = $(".mochi-queue-strip");
  const title = $(".mochi-queue-title");
  const list = $(".mochi-queue-list");
  const items = view.el.find(".mochi-queue-item");

  assert.equal(strip.getAttribute("role"), "region");
  assert.equal(title.tagName, "H3");
  assert.ok(title.id, "título da fila deve ter id único");
  assert.equal(strip.getAttribute("aria-labelledby"), title.id);
  assert.equal(list.getAttribute("role"), "list");
  assert.equal(items.length, 2);
  for (const item of items) {
    assert.equal(item.getAttribute("role"), "listitem");
  }

  const sendBtns = view.el.find(".mochi-queue-send-now");
  const removeBtns = view.el.find(".mochi-queue-remove");
  assert.equal(sendBtns.length, 2);
  assert.equal(removeBtns.length, 2);

  for (const [idx, expectedText] of [
    "Revisar orçamento de abril",
    "Confirmar agenda de amanhã",
  ].entries()) {
    for (const btn of [sendBtns[idx], removeBtns[idx]]) {
      assert.equal(
        btn.getAttribute("aria-label"),
        null,
        "botão com texto visível não deve sobrescrever aria-label (WCAG SC 2.5.3)",
      );
      const descId = btn.getAttribute("aria-describedby");
      assert.ok(
        descId,
        "botão da fila deve apontar para descrição via aria-describedby",
      );
      const descEl = view.el.querySelector(`#${descId}`);
      assert.ok(
        descEl,
        "nó .sr-only referenciado por aria-describedby deve existir",
      );
      assert.ok(descEl.classList.contains("sr-only"));
      assert.match(descEl.textContent, new RegExp(expectedText));
    }
  }
  view.el.remove();
});

test("Remover e Enviar agora na fila preservam foco no próximo item ou no campo de entrada e anunciam status", async () => {
  document.body.append(view.el);
  let resolveSend;
  answers.chat_send = () => new Promise((resolve) => (resolveSend = resolve));
  answers.mochi_remove_queued_message = () => true;
  answers.mochi_interrupt_run = ({ id }) => ({
    id,
    text: "Segunda mensagem da fila",
  });

  // Inicia turno ativo e popula 2 itens na fila
  $(".chat-input").value = "turno em andamento";
  $(".send-btn").fire("click");
  await flush();

  emit("mochi-queue", [
    { id: 801, text: "Primeira mensagem da fila" },
    { id: 802, text: "Segunda mensagem da fila" },
  ]);
  view.sync();

  // Remover o primeiro item mantém o foco no segundo item da fila
  const firstRemove = view.el.find(".mochi-queue-remove")[0];
  firstRemove.focus();
  firstRemove.fire("click");
  await flush();
  await wait(80);

  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "queue:802:remove",
    "remover primeiro item move o foco para o item seguinte da fila",
  );
  const polite = document.body.querySelector('[data-live-region="polite"]');
  assert.ok(polite, "região live educada deve estar montada");
  assert.match(
    polite.textContent,
    /Mensagem removida da fila: Primeira mensagem da fila/,
  );

  // Enviar agora o último item esvazia a fila, devolve o foco ao campo de entrada e anuncia
  const lastSendNow = view.el.find(".mochi-queue-send-now")[0];
  lastSendNow.focus();
  lastSendNow.fire("click");
  await flush();
  await wait(80);

  assert.equal(
    document.activeElement,
    $(".chat-input"),
    "ao esvaziar a fila, foco deve voltar ao campo de entrada do chat",
  );
  assert.match(polite.textContent, /Enviando agora: Segunda mensagem da fila/);

  resolveSend({ text: "ok" });
  await flush();
  view.el.remove();
});

const politeText = () =>
  document.body.querySelector('[data-live-region="polite"]')?.textContent ?? "";
const queueOrder = () =>
  view.el
    .find(".mochi-queue-item")
    .map((el) => Number(el.getAttribute("data-queue-id")));

test("remover da fila que falha devolve a mensagem à posição certa, mostra o erro e não anuncia removida", async () => {
  document.body.append(view.el);
  const itens = [
    { id: 901, text: "Primeira da fila" },
    { id: 902, text: "Mensagem que falha" },
    { id: 903, text: "Terceira da fila" },
  ];
  emit("mochi-queue", itens);
  view.sync();
  answers.mochi_remove_queued_message = () => {
    throw new Error("falha simulada do backend");
  };

  view.el.find(".mochi-queue-remove")[1].fire("click");
  await flush();
  await wait(80);
  view.sync();

  assert.deepEqual(queueOrder(), [901, 902, 903]);
  assert.match(
    $(".mochi-run-error").textContent,
    /Não foi possível remover a mensagem da fila\./,
  );
  assert.ok(
    !politeText().includes("Mensagem removida da fila: Mensagem que falha"),
  );
  view.el.remove();
});

test("remover que falha não sobrescreve uma fila que mudou durante a espera", async () => {
  document.body.append(view.el);
  emit("mochi-queue", [
    { id: 911, text: "A" },
    { id: 912, text: "B falha" },
    { id: 913, text: "C" },
  ]);
  view.sync();
  answers.mochi_remove_queued_message = () => {
    // Enquanto o backend responde, chega um item novo e A continua na frente.
    emit("mochi-queue", [
      { id: 911, text: "A" },
      { id: 913, text: "C" },
      { id: 914, text: "Chegou agora" },
    ]);
    throw new Error("falha simulada do backend");
  };

  view.el.find(".mochi-queue-remove")[1].fire("click");
  await flush();
  await wait(80);
  view.sync();

  assert.deepEqual(queueOrder(), [911, 912, 913, 914]);
  view.el.remove();
});

test("remover só anuncia removida depois que o backend confirma", async () => {
  document.body.append(view.el);
  emit("mochi-queue", [
    { id: 921, text: "Primeira" },
    { id: 922, text: "Confirma depois" },
  ]);
  view.sync();
  let confirmar;
  answers.mochi_remove_queued_message = () =>
    new Promise((resolve) => {
      confirmar = () => resolve(true);
    });

  view.el.find(".mochi-queue-remove")[1].fire("click");
  await flush();
  await wait(80);
  view.sync();
  assert.deepEqual(queueOrder(), [921]);
  assert.ok(
    !politeText().includes("Mensagem removida da fila: Confirma depois"),
  );

  confirmar();
  await flush();
  await wait(80);
  assert.match(politeText(), /Mensagem removida da fila: Confirma depois/);
  view.el.remove();
});

test("remover quando o turno já tirou a mensagem da fila avisa que ela já não estava na fila", async () => {
  document.body.append(view.el);
  emit("mochi-queue", [{ id: 931, text: "Já enviada pelo turno" }]);
  view.sync();
  answers.mochi_remove_queued_message = () => false;

  view.el.find(".mochi-queue-remove")[0].fire("click");
  await flush();
  await wait(80);
  view.sync();

  assert.deepEqual(queueOrder(), []);
  assert.ok(!$(".mochi-run-error")?.textContent?.includes("Não foi possível"));
  assert.match(politeText(), /Essa mensagem já não estava na fila\./);
  assert.ok(!politeText().includes("Mensagem removida da fila: Já enviada"));
  view.el.remove();
});
