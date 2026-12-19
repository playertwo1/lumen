// Testes da gaveta de histórico de conversas (src/views/chat-history.ts e src/views/chat.ts):
// troca entre conversas de mesmo tamanho, busca, renomear, excluir, bloqueio durante pensamento,
// aviso de modo efêmero e ordem de Escape no painel grande.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { tick as flush } from "./helpers.mjs";
import { calls, internals, sent } from "./tauri.mjs";

installFakeDom();
const { buildPrompt } = await import("../src/views/chat.ts");
const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");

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

const THREAD_A = {
  id: "aaaaaaaaaaaaaaaaaaaaaaaa",
  title: "Arquitetura local",
  createdAt: Date.now() - 3_600_000,
  updatedAt: Date.now() - 60_000,
  lastProvider: "anthropic",
  preview: "Usar AES-256-GCM",
  messageCount: 2,
};

const THREAD_B = {
  id: "bbbbbbbbbbbbbbbbbbbbbbbb",
  title: "Lista de compras",
  createdAt: Date.now() - 7_200_000,
  updatedAt: Date.now() - 120_000,
  lastProvider: "openai",
  preview: "Café e pão",
  messageCount: 2,
};

let view;
beforeEach(() => {
  calls.length = 0;
  answers = {};
  State.settings = { ...DEFAULT_SETTINGS, chatModels: {} };
  State.setChatThread(null, [], null);
  State.stateOverride = null;
  State.view = "prompt";
  State.droppedFile = null;
  State.windowContext = null;
  view = buildPrompt(() => {});
  view.sync();
});

const $ = (cls) => view.el.querySelector(cls);

test("switching between two threads of equal length always re-renders the chat log", async () => {
  State.setChatThread(THREAD_A.id, [
    { id: 1, role: "user", content: "Pergunta A" },
    { id: 2, role: "assistant", content: "Resposta A" },
  ]);
  view.sync();
  assert.equal($(".bubble").textContent, "Pergunta A");
  assert.equal($(".reply").textContent, "Resposta A");

  answers.chat_threads_list = [THREAD_A, THREAD_B];
  answers.chat_thread_load = (args) => ({
    id: args.id,
    title: THREAD_B.title,
    lastProvider: THREAD_B.lastProvider,
    turns: [
      { role: "user", content: "Pergunta B" },
      { role: "assistant", content: "Resposta B" },
    ],
  });

  $(".chat-history-btn").fire("click");
  await flush();
  assert.ok($(".chat-body").classList.contains("history-open"));

  const items = view.el.find(".chat-history-item-btn");
  assert.equal(items.length, 2);
  items[1].fire("click");
  await flush();
  view.sync();

  assert.equal(State.activeThreadId, THREAD_B.id);
  assert.equal(State.chatHistory.length, 2);
  assert.equal($(".bubble").textContent, "Pergunta B");
  assert.equal($(".reply").textContent, "Resposta B");
  assert.ok(!$(" .chat-body".trim()).classList.contains("history-open"));
});

test("history drawer filters threads via chat_threads_search", async () => {
  answers.chat_threads_list = [THREAD_A, THREAD_B];
  answers.chat_threads_search = (args) =>
    args.query.toLowerCase().includes("cafe") ? [THREAD_B] : [];

  $(".chat-history-btn").fire("click");
  await flush();
  assert.equal(view.el.find(".chat-history-item").length, 2);

  const search = $(".chat-history-search");
  search.value = "cafe";
  search.fire("input");
  await flush();

  assert.deepEqual(sent("chat_threads_search"), [{ query: "cafe" }]);
  assert.equal(view.el.find(".chat-history-item").length, 1);
  assert.equal($(".chat-history-item-title").textContent, "Lista de compras");
});

test("history drawer renames and deletes threads, clearing active view when open thread is deleted", async () => {
  State.setChatThread(THREAD_A.id, [
    { id: 1, role: "user", content: "Oi" },
    { id: 2, role: "assistant", content: "Olá" },
  ]);
  view.sync();

  answers.chat_threads_list = [THREAD_A, THREAD_B];
  answers.chat_thread_rename = ({ id, title }) => ({
    ...THREAD_A,
    id,
    title,
  });
  answers.chat_thread_delete = ({ id }) => ({
    deleted: true,
    clearedActive: id === THREAD_A.id,
  });

  $(".chat-history-btn").fire("click");
  await flush();

  // Renomear inline
  view.el.find(".chat-history-rename-btn")[0].fire("click");
  const renameInput = $(".chat-history-rename-input");
  assert.ok(renameInput, "deve abrir o campo inline de renomear");
  renameInput.value = "Projeto Lumen";
  $(".chat-history-save-btn").fire("click");
  await flush();

  assert.deepEqual(sent("chat_thread_rename"), [
    { id: THREAD_A.id, title: "Projeto Lumen" },
  ]);
  assert.equal(
    view.el.find(".chat-history-item-title")[0].textContent,
    "Projeto Lumen",
  );

  // Excluir a conversa aberta limpa o estado ativo e o log
  view.el.find(".chat-history-delete-btn")[0].fire("click");
  await flush();
  view.sync();

  assert.deepEqual(sent("chat_thread_delete"), [{ id: THREAD_A.id }]);
  assert.equal(State.activeThreadId, null);
  assert.deepEqual(State.chatHistory, []);
  assert.equal(view.el.find(".chat-history-item").length, 1);
});

test("blocks thread switching and new chat while thinking", async () => {
  answers.chat_threads_list = [THREAD_A, THREAD_B];
  answers.chat_thread_load = () => {
    throw new Error("não deve trocar enquanto pensa");
  };

  $(".chat-history-btn").fire("click");
  await flush();

  State.stateOverride = "thinking";
  view.sync();

  assert.equal($(".chat-new-btn").disabled, true);
  assert.equal($(".chat-history-new").disabled, true);
  assert.equal(view.el.find(".chat-history-item-btn")[0].disabled, true);

  view.el.find(".chat-history-item-btn")[0].fire("click");
  $(".chat-new-btn").fire("click");
  await flush();

  assert.deepEqual(sent("chat_thread_load"), []);
  assert.deepEqual(sent("chat_thread_create"), []);
});

test("displays non-blocking ephemeral notice when Credential Manager is unavailable", async () => {
  const notice =
    "Cofre do sistema indisponível: as conversas desta sessão ficam só em memória.";
  State.setChatThread(null, [], notice);
  answers.chat_threads_list = [];

  $(".chat-history-btn").fire("click");
  await flush();

  assert.equal($(".chat-history-notice").textContent, notice);
});

test("Escape cancels inline rename first, then closes history drawer", async () => {
  answers.chat_threads_list = [THREAD_A];

  $(".chat-history-btn").fire("click");
  await flush();
  assert.ok($(".chat-body").classList.contains("history-open"));

  // Abre renomeação inline e aperta closeHistory (Escape)
  view.el.find(".chat-history-rename-btn")[0].fire("click");
  assert.ok($(".chat-history-rename-input"));

  view.command("closeHistory");
  assert.equal(
    $(".chat-history-rename-input"),
    null,
    "primeiro Escape cancela a renomeação",
  );
  assert.ok(
    $(".chat-body").classList.contains("history-open"),
    "gaveta continua aberta após cancelar renomeação",
  );

  view.command("closeHistory");
  assert.ok(
    !$(".chat-body").classList.contains("history-open"),
    "segundo Escape fecha a gaveta de histórico",
  );
});

test("shows loading message while chat_threads_list is pending and renders threads once resolved", async () => {
  let resolveList;
  const listPending = new Promise((resolve) => {
    resolveList = resolve;
  });
  answers.chat_threads_list = () => listPending;

  $(".chat-history-btn").fire("click");
  assert.equal($(".chat-history-empty")?.textContent, "Carregando conversas…");
  assert.equal($(".chat-history-error").hidden, true);

  resolveList([THREAD_A]);
  await flush();

  assert.equal($(".chat-history-empty"), null);
  assert.equal(view.el.find(".chat-history-item").length, 1);
  assert.equal($(".chat-history-item-title").textContent, THREAD_A.title);
});

test("displays error banner and clears loading state when chat_threads_list rejects", async () => {
  answers.chat_threads_list = () => Promise.reject(new Error("store offline"));

  $(".chat-history-btn").fire("click");
  assert.equal($(".chat-history-empty")?.textContent, "Carregando conversas…");
  await flush();

  const errorEl = $(".chat-history-error");
  assert.equal(errorEl.hidden, false);
  assert.match(errorEl.textContent, /Não foi possível carregar as conversas\./);
  assert.equal(
    $(".chat-history-empty")?.textContent,
    "Nenhuma conversa salva ainda.",
  );
});

test("displays error banner and clears loading state when chat_threads_search rejects", async () => {
  answers.chat_threads_list = [];
  answers.chat_threads_search = () =>
    Promise.reject(new Error("search index locked"));

  $(".chat-history-btn").fire("click");
  await flush();

  const search = $(".chat-history-search");
  search.value = "arquitetura";
  search.fire("input");
  assert.equal($(".chat-history-empty")?.textContent, "Carregando conversas…");
  await flush();

  const errorEl = $(".chat-history-error");
  assert.equal(errorEl.hidden, false);
  assert.match(errorEl.textContent, /Não foi possível buscar as conversas\./);
  assert.equal(
    $(".chat-history-empty")?.textContent,
    "Nenhuma conversa encontrada.",
  );
});

test("ignores stale rejected search when a newer search succeeds", async () => {
  answers.chat_threads_list = [];
  let rejectFirst;
  answers.chat_threads_search = (args) => {
    if (args.query === "primeiro") {
      return new Promise((_, reject) => {
        rejectFirst = reject;
      });
    }
    return Promise.resolve([THREAD_B]);
  };

  $(".chat-history-btn").fire("click");
  await flush();

  const search = $(".chat-history-search");
  search.value = "primeiro";
  search.fire("input");

  search.value = "segundo";
  search.fire("input");
  await flush();

  assert.equal(view.el.find(".chat-history-item").length, 1);
  assert.equal($(".chat-history-item-title").textContent, THREAD_B.title);
  assert.equal($(".chat-history-error").hidden, true);

  rejectFirst(new Error("stale failure"));
  await flush();

  assert.equal(view.el.find(".chat-history-item").length, 1);
  assert.equal($(".chat-history-error").hidden, true);
});
