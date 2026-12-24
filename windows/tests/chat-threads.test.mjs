// Testes da gaveta de histórico de conversas (src/views/chat-history.ts e src/views/chat.ts):
// troca entre conversas de mesmo tamanho, busca, renomear, excluir, bloqueio durante pensamento,
// aviso de modo efêmero e ordem de Escape no painel grande.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { settle, tick as flush } from "./helpers.mjs";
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

test("history drawer filters threads via chat_threads_search after 150ms debounce", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => {
    t.mock.timers.tick(400);
    t.mock.timers.reset();
  });

  answers.chat_threads_list = [THREAD_A, THREAD_B];
  answers.chat_threads_search = (args) =>
    args.query.toLowerCase().includes("cafe") ? [THREAD_B] : [];

  $(".chat-history-btn").fire("click");
  await settle();
  assert.equal(view.el.find(".chat-history-item").length, 2);

  const search = $(".chat-history-search");
  search.value = "cafe";
  search.fire("input");
  await settle();
  assert.deepEqual(
    sent("chat_threads_search"),
    [],
    "não deve disparar busca antes da janela de debounce",
  );

  t.mock.timers.tick(149);
  await settle();
  assert.deepEqual(sent("chat_threads_search"), []);

  t.mock.timers.tick(1);
  await settle();

  assert.deepEqual(sent("chat_threads_search"), [{ query: "cafe" }]);
  assert.equal(view.el.find(".chat-history-item").length, 1);
  assert.equal($(".chat-history-item-title").textContent, "Lista de compras");
});

test("history drawer coalesces a 5-character typing burst into a single search IPC call", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => {
    t.mock.timers.tick(400);
    t.mock.timers.reset();
  });

  answers.chat_threads_list = [THREAD_A, THREAD_B];
  answers.chat_threads_search = (args) =>
    args.query.toLowerCase().includes("cafes") ? [THREAD_B] : [];

  $(".chat-history-btn").fire("click");
  await settle();

  const search = $(".chat-history-search");
  for (const partial of ["c", "ca", "caf", "cafe", "cafes"]) {
    search.value = partial;
    search.fire("input");
    t.mock.timers.tick(30);
  }
  await settle();
  assert.deepEqual(
    sent("chat_threads_search"),
    [],
    "rajada rápida não deve disparar chamadas intermediárias",
  );

  t.mock.timers.tick(120);
  await settle();

  assert.deepEqual(sent("chat_threads_search"), [{ query: "cafes" }]);
  assert.equal(view.el.find(".chat-history-item").length, 1);
});

test("history drawer cancels pending debounce and refreshes immediately on empty query or Escape", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => {
    t.mock.timers.tick(400);
    t.mock.timers.reset();
  });

  answers.chat_threads_list = [THREAD_A, THREAD_B];
  answers.chat_threads_search = () => [THREAD_B];

  $(".chat-history-btn").fire("click");
  await settle();
  assert.equal(sent("chat_threads_list").length, 1);

  const search = $(".chat-history-search");

  // Limpar o campo via input cancela o timer pendente e lista imediatamente.
  search.value = "cafe";
  search.fire("input");
  t.mock.timers.tick(50);
  search.value = "";
  search.fire("input");
  await settle();
  assert.equal(sent("chat_threads_list").length, 2);
  t.mock.timers.tick(200);
  await settle();
  assert.deepEqual(sent("chat_threads_search"), []);

  // Pressionar Escape com texto cancela o timer pendente, limpa e lista imediatamente.
  search.value = "local";
  search.fire("input");
  t.mock.timers.tick(50);
  search.fire("keydown", { key: "Escape" });
  await settle();
  assert.equal(search.value, "");
  assert.equal(sent("chat_threads_list").length, 3);
  t.mock.timers.tick(200);
  await settle();
  assert.deepEqual(sent("chat_threads_search"), []);
});

test("closing history drawer cancels pending debounced search timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => {
    t.mock.timers.tick(400);
    t.mock.timers.reset();
  });

  answers.chat_threads_list = [THREAD_A, THREAD_B];
  answers.chat_threads_search = () => [THREAD_B];

  $(".chat-history-btn").fire("click");
  await settle();

  const search = $(".chat-history-search");
  search.value = "cafe";
  search.fire("input");
  t.mock.timers.tick(80);

  $(".chat-history-close").fire("click");
  assert.ok(!$(".chat-body").classList.contains("history-open"));

  t.mock.timers.tick(300);
  await settle();
  assert.deepEqual(
    sent("chat_threads_search"),
    [],
    "gaveta fechada não deve disparar busca pendente",
  );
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

  // Excluir a conversa aberta pede confirmação inline em dois passos e depois limpa o estado ativo e o log
  view.el.find(".chat-history-delete-btn")[0].fire("click");
  await flush();
  assert.deepEqual(
    sent("chat_thread_delete"),
    [],
    "primeiro clique apenas arma a confirmação inline",
  );
  $(".chat-history-delete-confirm-btn").fire("click");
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

test("embedded buildPrompt marks chat-body as embedded, toggles history-open, and keeps hidden banners hidden", async () => {
  answers.chat_threads_list = [THREAD_A];

  // Compact mode must not mark chat-body as embedded.
  assert.equal($(".chat-body").classList.contains("embedded"), false);

  const embeddedView = buildPrompt(() => {}, { embedded: true });
  embeddedView.sync();
  const $e = (sel) => embeddedView.el.querySelector(sel);
  const isHidden = (el) => Boolean(el.hidden || el.hasAttribute("hidden"));

  assert.equal($e(".chat-body").classList.contains("embedded"), true);
  assert.equal(isHidden($e(".mochi-run-error")), true);
  assert.equal(isHidden($e(".mochi-deferred-outcome")), true);
  assert.equal(isHidden($e(".mochi-queue-strip")), true);
  assert.equal($e(".chip-row").children.length, 0);

  $e(".chat-history-btn").fire("click");
  await flush();

  assert.equal($e(".chat-body").classList.contains("history-open"), true);
  assert.equal($e(".chat-body").classList.contains("embedded"), true);
  assert.equal(isHidden($e(".mochi-run-error")), true);
  assert.equal(isHidden($e(".mochi-deferred-outcome")), true);
  assert.equal(isHidden($e(".mochi-queue-strip")), true);
  assert.equal($e(".chip-row").children.length, 0);

  embeddedView.command("closeHistory");
  assert.equal($e(".chat-body").classList.contains("history-open"), false);
});

test("CSS scopes compact history-open hide rule with :not(.embedded) and omits painel flex override", () => {
  const styleCss = readFileSync(
    new URL("../src/style.css", import.meta.url),
    "utf8",
  );
  const painelCss = readFileSync(
    new URL("../src/painel/painel.css", import.meta.url),
    "utf8",
  );

  for (const strip of [
    ".chat-log",
    ".chip-row",
    ".mochi-status-row",
    ".mochi-run-error",
    ".mochi-deferred-outcome",
    ".mochi-queue-strip",
  ]) {
    assert.match(
      styleCss,
      new RegExp(
        `\\.chat-body\\.history-open:not\\(\\.embedded\\)\\s+${strip.replace(".", "\\.")}`,
      ),
      `style.css deve restringir ${strip} com :not(.embedded)`,
    );
    assert.doesNotMatch(
      styleCss,
      new RegExp(`\\.chat-body\\.history-open\\s+${strip.replace(".", "\\.")}`),
      `style.css não deve ocultar ${strip} sem :not(.embedded)`,
    );
  }

  assert.doesNotMatch(
    painelCss,
    /\.chat-body\.history-open[^{]*\{[^}]*display:\s*flex/s,
    "painel.css não deve sobrescrever .chat-body.history-open com display: flex",
  );
});

test("shows loading message while chat_threads_list is pending and renders threads once resolved", async () => {
  let resolveList;
  const listPending = new Promise((resolve) => {
    resolveList = resolve;
  });
  answers.chat_threads_list = () => listPending;

  $(".chat-history-btn").fire("click");
  assert.equal($(".chat-history-empty").hidden, false);
  assert.equal($(".chat-history-empty").textContent, "Carregando conversas…");
  assert.equal($(".chat-history-error").hidden, true);

  resolveList([THREAD_A]);
  await flush();

  assert.equal($(".chat-history-empty").hidden, true);
  assert.equal($(".chat-history-empty").textContent, "");
  assert.equal(view.el.find(".chat-history-item").length, 1);
  assert.equal($(".chat-history-item-title").textContent, THREAD_A.title);
});

test("displays error banner and clears loading state when chat_threads_list rejects", async () => {
  answers.chat_threads_list = () => Promise.reject(new Error("store offline"));

  $(".chat-history-btn").fire("click");
  assert.equal($(".chat-history-empty").hidden, false);
  assert.equal($(".chat-history-empty").textContent, "Carregando conversas…");
  await flush();

  const errorEl = $(".chat-history-error");
  assert.equal(errorEl.hidden, false);
  assert.match(errorEl.textContent, /Não foi possível carregar as conversas\./);
  assert.equal($(".chat-history-empty").hidden, false);
  assert.equal(
    $(".chat-history-empty").textContent,
    "Nenhuma conversa salva ainda.",
  );
});

test("displays error banner and clears loading state when chat_threads_search rejects", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => {
    t.mock.timers.tick(400);
    t.mock.timers.reset();
  });

  answers.chat_threads_list = [];
  answers.chat_threads_search = () =>
    Promise.reject(new Error("search index locked"));

  $(".chat-history-btn").fire("click");
  await settle();

  const search = $(".chat-history-search");
  search.value = "arquitetura";
  search.fire("input");
  t.mock.timers.tick(150);
  assert.equal($(".chat-history-empty").hidden, false);
  assert.equal($(".chat-history-empty").textContent, "Carregando conversas…");
  await settle();

  const errorEl = $(".chat-history-error");
  assert.equal(errorEl.hidden, false);
  assert.match(errorEl.textContent, /Não foi possível buscar as conversas\./);
  assert.equal($(".chat-history-empty").hidden, false);
  assert.equal(
    $(".chat-history-empty").textContent,
    "Nenhuma conversa encontrada.",
  );
});

test("ignores stale rejected search when a newer search succeeds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => {
    t.mock.timers.tick(400);
    t.mock.timers.reset();
  });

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
  await settle();

  const search = $(".chat-history-search");
  search.value = "primeiro";
  search.fire("input");
  t.mock.timers.tick(150);

  search.value = "segundo";
  search.fire("input");
  t.mock.timers.tick(150);
  await settle();

  assert.equal(view.el.find(".chat-history-item").length, 1);
  assert.equal($(".chat-history-item-title").textContent, THREAD_B.title);
  assert.equal($(".chat-history-error").hidden, true);

  rejectFirst(new Error("stale failure"));
  await settle();

  assert.equal(view.el.find(".chat-history-item").length, 1);
  assert.equal($(".chat-history-error").hidden, true);
});

const wait = (ms = 70) => new Promise((resolve) => setTimeout(resolve, ms));

test("history drawer exposes semantic heading, aria-labelledby, and keeps role=list free of empty-state children", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => {
    t.mock.timers.tick(400);
    t.mock.timers.reset();
  });

  answers.chat_threads_list = [];

  $(".chat-history-btn").fire("click");
  await settle();

  const drawer = $(".chat-history-drawer");
  const title = $(".chat-history-title");
  const list = $(".chat-history-list");
  const empty = $(".chat-history-empty");

  assert.equal(title.tagName, "H2");
  assert.ok(title.id, "título da gaveta deve ter id único");
  assert.equal(drawer.getAttribute("aria-labelledby"), title.id);
  assert.equal(list.getAttribute("role"), "list");
  assert.equal(list.hidden, true);
  assert.equal(
    list.children.length,
    0,
    "role=list não pode conter filhos não-listitem quando vazio",
  );
  assert.equal(empty.hidden, false);
  assert.equal(empty.parentNode, drawer);
  assert.equal(empty.textContent, "Nenhuma conversa salva ainda.");

  // Quando há conversas, todos os filhos diretos de listEl têm role="listitem".
  answers.chat_threads_search = () => [THREAD_A, THREAD_B];
  const search = $(".chat-history-search");
  search.value = "a";
  search.fire("input");
  t.mock.timers.tick(150);
  await settle();

  assert.equal(list.hidden, false);
  assert.equal(empty.hidden, true);
  assert.equal(list.children.length, 2);
  for (const child of list.children) {
    assert.equal(child.getAttribute("role"), "listitem");
  }
});

test("inline rename commit and cancel (Save, Cancel, Enter, Escape, handleEscape) restore focus to thread rename button", async () => {
  document.body.append(view.el);
  answers.chat_threads_list = [THREAD_A, THREAD_B];
  answers.chat_thread_rename = ({ id, title }) => ({
    ...THREAD_A,
    id,
    title,
  });

  $(".chat-history-btn").fire("click");
  await flush();

  // 1. Cancelar pelo botão Cancelar
  view.el.find(".chat-history-rename-btn")[0].fire("click");
  const cancelBtn = $(".chat-history-cancel-btn");
  cancelBtn.focus();
  cancelBtn.fire("click");
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    `chat-history:${THREAD_A.id}:rename`,
    "cancelar pelo botão devolve foco ao botão Renomear da conversa",
  );

  // 2. Cancelar por Escape no input
  view.el.find(".chat-history-rename-btn")[0].fire("click");
  const renameInputEsc = $(".chat-history-rename-input");
  assert.equal(document.activeElement, renameInputEsc);
  renameInputEsc.fire("keydown", { key: "Escape" });
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    `chat-history:${THREAD_A.id}:rename`,
    "Escape no campo devolve foco ao botão Renomear da conversa",
  );

  // 3. Cancelar via handleEscape (view.command('closeHistory'))
  view.el.find(".chat-history-rename-btn")[0].fire("click");
  assert.equal(document.activeElement, $(".chat-history-rename-input"));
  view.command("closeHistory");
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    `chat-history:${THREAD_A.id}:rename`,
    "handleEscape devolve foco ao botão Renomear da conversa",
  );

  // 4. Salvar pelo botão Salvar
  view.el.find(".chat-history-rename-btn")[0].fire("click");
  const renameInputSave = $(".chat-history-rename-input");
  renameInputSave.value = "Arquitetura v2";
  const saveBtn = $(".chat-history-save-btn");
  saveBtn.focus();
  saveBtn.fire("click");
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    `chat-history:${THREAD_A.id}:rename`,
    "Salvar pelo botão devolve foco ao botão Renomear da conversa",
  );

  // 5. Salvar por Enter no campo
  view.el.find(".chat-history-rename-btn")[0].fire("click");
  const renameInputEnter = $(".chat-history-rename-input");
  renameInputEnter.value = "Arquitetura v3";
  renameInputEnter.fire("keydown", { key: "Enter" });
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    `chat-history:${THREAD_A.id}:rename`,
    "Enter no campo devolve foco ao botão Renomear da conversa",
  );
  view.el.remove();
});

test("deleting active or last thread preserves focus inside drawer and emits polite announcements", async () => {
  document.body.append(view.el);
  State.setChatThread(THREAD_A.id, [
    { id: 1, role: "user", content: "Oi" },
    { id: 2, role: "assistant", content: "Olá" },
  ]);
  view.sync();

  answers.chat_threads_list = [THREAD_A, THREAD_B];
  answers.chat_threads_search = (args) =>
    args.query.includes("compras") ? [THREAD_B] : [];
  answers.chat_thread_delete = ({ id }) => ({
    deleted: true,
    clearedActive: id === THREAD_A.id,
  });

  $(".chat-history-btn").fire("click");
  await flush();

  // Busca anuncia contagem de resultados na região live educada (com throttle para rajadas)
  const search = $(".chat-history-search");
  search.value = "nenhum";
  search.fire("input");
  await flush();
  search.value = "compras";
  search.fire("input");
  await flush();
  await wait(550);
  const polite = document.body.querySelector('[data-live-region="polite"]');
  assert.ok(polite, "região live educada deve estar montada");
  assert.equal(polite.textContent, "1 conversa encontrada.");

  // Limpa a busca para restaurar as 2 conversas
  search.value = "";
  search.fire("input");
  await flush();

  // Excluir a conversa ativa (THREAD_A) pede confirmação inline e mantém o foco dentro da gaveta na conversa adjacente (THREAD_B),
  // nunca puxando o foco para .chat-input enquanto a gaveta está aberta.
  const firstDeleteBtn = view.el.find(".chat-history-delete-btn")[0];
  firstDeleteBtn.focus();
  firstDeleteBtn.fire("click");
  await flush();
  const confirmFirst = $(".chat-history-delete-confirm-btn");
  assert.ok(confirmFirst, "deve exibir botão de confirmação inline");
  confirmFirst.focus();
  confirmFirst.fire("click");
  await flush();
  await wait(80);

  assert.notEqual(
    document.activeElement,
    $(".chat-input"),
    "excluir conversa ativa não deve puxar foco para o campo do chat com a gaveta aberta",
  );
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    `chat-history:${THREAD_B.id}:delete`,
    "foco deve permanecer na linha adjacente após excluir a conversa",
  );
  assert.match(polite.textContent, /Arquitetura local.*excluída/);

  // Excluir a última conversa restante move o foco para o campo de busca da gaveta.
  const lastDeleteBtn = view.el.find(".chat-history-delete-btn")[0];
  lastDeleteBtn.focus();
  lastDeleteBtn.fire("click");
  await flush();
  const confirmLast = $(".chat-history-delete-confirm-btn");
  assert.ok(
    confirmLast,
    "deve exibir confirmação inline para a última conversa",
  );
  confirmLast.focus();
  confirmLast.fire("click");
  await flush();
  await wait(80);

  assert.equal(
    document.activeElement,
    search,
    "ao esvaziar a lista, foco deve ir para o campo de busca da gaveta",
  );
  assert.match(polite.textContent, /Lista de compras.*excluída/);
  view.el.remove();
});

test("inline delete confirmation cancels on Cancel click or Escape without closing drawer", async () => {
  answers.chat_threads_list = [THREAD_A, THREAD_B];
  answers.chat_thread_delete = () => ({ deleted: true, clearedActive: false });

  $(".chat-history-btn").fire("click");
  await flush();

  // Primeiro clique arma a confirmação; Cancelar desarma sem excluir
  view.el.find(".chat-history-delete-btn")[0].fire("click");
  assert.ok($(".chat-history-delete-confirm-btn"));
  assert.deepEqual(sent("chat_thread_delete"), []);
  $(".chat-history-cancel-btn").fire("click");
  assert.equal($(".chat-history-delete-confirm-btn"), null);
  assert.deepEqual(sent("chat_thread_delete"), []);
  assert.ok($(".chat-body").classList.contains("history-open"));

  // Escape desarma a confirmação antes de fechar a gaveta
  view.el.find(".chat-history-delete-btn")[0].fire("click");
  assert.ok($(".chat-history-delete-confirm-btn"));
  view.command("closeHistory");
  assert.equal($(".chat-history-delete-confirm-btn"), null);
  assert.ok(
    $(".chat-body").classList.contains("history-open"),
    "primeiro Escape desarma confirmação sem fechar a gaveta",
  );
  assert.deepEqual(sent("chat_thread_delete"), []);
});

test("drawer serializes concurrent thread actions and ignores stale load after close", async () => {
  let resolveLoad;
  answers.chat_threads_list = [THREAD_A, THREAD_B];
  answers.chat_thread_load = () =>
    new Promise((resolve) => {
      resolveLoad = resolve;
    });
  answers.chat_thread_create = () => ({ id: "cccccccccccccccccccccccc" });

  $(".chat-history-btn").fire("click");
  await flush();

  // Inicia carregamento lento de THREAD_B
  view.el.find(".chat-history-item-btn")[1].fire("click");
  // Enquanto pendente, outros controles da gaveta ficam bloqueados
  assert.equal($(".chat-history-new").disabled, true);
  assert.equal(view.el.find(".chat-history-item-btn")[0].disabled, true);
  $(".chat-history-new").fire("click");
  await flush();
  assert.deepEqual(
    sent("chat_thread_create"),
    [],
    "ação concorrente é ignorada enquanto outra ação da gaveta pende",
  );

  // Fechar a gaveta antes de o carregamento resolver descarta o resultado tardio
  $(".chat-history-close").fire("click");
  resolveLoad({
    id: THREAD_B.id,
    title: THREAD_B.title,
    lastProvider: THREAD_B.lastProvider,
    turns: [{ role: "user", content: "Tardio" }],
  });
  await flush();
  assert.notEqual(
    State.activeThreadId,
    THREAD_B.id,
    "resposta tardia após fechar a gaveta não deve sobrescrever a conversa ativa",
  );
});
