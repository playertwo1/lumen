// Testes de delegação de Escape em fase de bolha entre controles internos do chat,
// gaveta do Painel Grande, Ilha e trapFocus.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush } from "./helpers.mjs";
import { calls, internals, resetCalls, sent } from "./tauri.mjs";

installFakeDom();
document.addEventListener ??= () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "visible";

const winKeyEntries = [];
window.addEventListener = (type, fn, opts) => {
  if (type === "keydown") {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    winKeyEntries.push({ fn, capture });
  }
};
window.removeEventListener = (type, fn) => {
  if (type === "keydown") {
    const idx = winKeyEntries.findIndex((entry) => entry.fn === fn);
    if (idx !== -1) winKeyEntries.splice(idx, 1);
  }
};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { buildPrompt } = await import("../src/views/chat.ts");
const { buildPainel } = await import("../src/painel/painel.ts");
const { trapFocus } = await import("../src/views/a11y-focus.ts");
const { h } = await import("../src/views/dom.ts");
const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");

const originalInvoke = internals.invoke;
let answers = {};

internals.invoke = async (cmd, args) => {
  const result = await originalInvoke(cmd, args);
  if (cmd in answers) {
    return typeof answers[cmd] === "function"
      ? answers[cmd](args)
      : answers[cmd];
  }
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

/**
 * Despacha keydown seguindo a ordem real do DOM:
 * 1. window (capture)
 * 2. alvo -> ancestrais (bubble)
 * 3. window (bubble)
 */
function dispatchKeydown(target, init = {}) {
  let stopped = false;
  let immediateStopped = false;
  const event = {
    type: "keydown",
    target,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    stopImmediatePropagation() {
      stopped = true;
      immediateStopped = true;
    },
    ...init,
  };

  for (const entry of [...winKeyEntries]) {
    if (!entry.capture) continue;
    event.currentTarget = window;
    entry.fn(event);
    if (immediateStopped) break;
  }
  if (stopped) return event;

  let cur = target;
  while (cur) {
    event.currentTarget = cur;
    for (const fn of [...(cur.listeners?.get("keydown") ?? [])]) {
      fn(event);
      if (immediateStopped) break;
    }
    if (stopped) break;
    cur = cur.parentNode;
  }
  if (stopped) return event;

  for (const entry of [...winKeyEntries]) {
    if (entry.capture) continue;
    event.currentTarget = window;
    entry.fn(event);
    if (immediateStopped) break;
  }
  return event;
}

beforeEach(() => {
  resetCalls();
  calls.length = 0;
  winKeyEntries.length = 0;
  answers = {
    painel_board: { available: true, brain: "ok", cards: [] },
    painel_mail_state: "ok",
    chat_threads_list: [THREAD_A, THREAD_B],
    chat_threads_search: (args) =>
      args.query.toLowerCase().includes("cafe") ? [THREAD_B] : [],
    secret_present: true,
    claude_ready: true,
    chat_models: [
      { id: "claude-opus-5", label: "Claude Opus 5" },
      { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
    ],
  };
  setLanguage("pt-BR");
  State.settings = { ...DEFAULT_SETTINGS, chatModels: {} };
  State.setChatThread(null, [], null);
  State.stateOverride = null;
  State.mode = "expanded";
  State.view = "prompt";
  State.isPinned = false;
  State.pendingApproval = null;
  State.droppedFile = null;
  State.windowContext = null;
  document.body.replaceChildren();
});

test("trapFocus: ignora Escape quando e.defaultPrevented já está marcado", () => {
  const container = h("div", { class: "modal" });
  const child = h("button", { type: "button", text: "Dentro" });
  container.append(child);
  document.body.append(container);

  let escaped = 0;
  const release = trapFocus(container, {
    onEscape: () => {
      escaped += 1;
    },
  });

  // Listener interno marca defaultPrevented sem chamar stopPropagation
  child.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
    }
  });

  const ev1 = child.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(ev1.defaultPrevented, true);
  assert.equal(
    escaped,
    0,
    "trapFocus não deve disparar onEscape quando Escape já foi prevenido",
  );

  // Escape direto no container (sem defaultPrevented) ainda aciona onEscape
  const ev2 = container.fire("keydown", { key: "Escape", bubbles: true });
  assert.equal(ev2.defaultPrevented, true);
  assert.equal(escaped, 1);

  release({ restoreFocus: false });
});

test("Painel Grande: Escape em edição inline (.chat-edit-input e .chat-edit-cancel) sai só da edição sem fechar o chat", async (t) => {
  State.setChatThread(THREAD_A.id, [
    { id: 1, role: "user", content: "Mensagem original" },
    { id: 2, role: "assistant", content: "Resposta" },
  ]);

  let closedPainel = 0;
  const painel = buildPainel({
    closePainel: () => {
      closedPainel += 1;
    },
    decide: () => {},
    showCardFor: () => {},
  });
  document.body.append(painel.el);
  t.after(() => painel.setShown(false));

  painel.setShown(true);
  await flush();

  const chatDrawer = painel.el.querySelector(".pn-chat-drawer");
  painel.el.querySelector(".pn-ask").fire("click");
  assert.equal(chatDrawer.classList.contains("on"), true);

  // 1. Escape dentro de .chat-edit-input
  const editBtn = chatDrawer.querySelector(".chat-action-edit");
  assert.ok(editBtn);
  editBtn.fire("click");
  const editRow = chatDrawer.querySelector(".chat-row.user");
  const editInput = chatDrawer.querySelector(".chat-edit-input");
  assert.ok(editInput, "editor inline deve abrir");
  assert.equal(editRow.classList.contains("editing"), true);

  editInput.focus();
  const evInput = dispatchKeydown(editInput, { key: "Escape" });
  assert.equal(evInput.defaultPrevented, true);
  assert.equal(
    chatDrawer.querySelector(".chat-edit-input"),
    null,
    "Escape fecha o editor inline",
  );
  assert.equal(
    editRow.classList.contains("editing"),
    false,
    "classe .editing é removida",
  );
  assert.equal(
    chatDrawer.classList.contains("on"),
    true,
    "gaveta do chat continua aberta",
  );
  assert.equal(closedPainel, 0);
  assert.equal(
    document.activeElement,
    editBtn,
    "foco retorna ao botão Editar da mensagem",
  );

  // 2. Escape com foco em .chat-edit-cancel
  editBtn.fire("click");
  const cancelBtn = chatDrawer.querySelector(".chat-edit-cancel");
  assert.ok(cancelBtn);
  cancelBtn.focus();
  const evCancel = dispatchKeydown(cancelBtn, { key: "Escape" });
  assert.equal(evCancel.defaultPrevented, true);
  assert.equal(chatDrawer.querySelector(".chat-edit-input"), null);
  assert.equal(editRow.classList.contains("editing"), false);
  assert.equal(
    chatDrawer.classList.contains("on"),
    true,
    "Escape em .chat-edit-cancel mantém o chat aberto",
  );
  assert.equal(document.activeElement, editBtn);

  // 3. Sem subcontrole aberto, Escape fecha a gaveta do chat e mantém o Painel Grande aberto
  const chatInput = chatDrawer.querySelector(".chat-input");
  chatInput.focus();
  const evCloseChat = dispatchKeydown(chatInput, { key: "Escape" });
  assert.equal(evCloseChat.defaultPrevented, true);
  assert.equal(chatDrawer.classList.contains("on"), false);
  assert.equal(closedPainel, 0);
});

test("Painel Grande: Escape em busca do histórico (2 passos), botões da lista e controles do seletor de modelos", async (t) => {
  let closedPainel = 0;
  const painel = buildPainel({
    closePainel: () => {
      closedPainel += 1;
    },
    decide: () => {},
    showCardFor: () => {},
  });
  document.body.append(painel.el);
  t.after(() => painel.setShown(false));

  painel.setShown(true);
  await flush();

  const chatDrawer = painel.el.querySelector(".pn-chat-drawer");
  painel.el.querySelector(".pn-ask").fire("click");
  assert.equal(chatDrawer.classList.contains("on"), true);

  // 1. Busca no histórico: 1º Escape limpa texto e recarrega lista; 2º Escape fecha gaveta e devolve foco
  const historyBtn = chatDrawer.querySelector(".chat-history-btn");
  historyBtn.fire("click");
  await flush();
  assert.ok(chatDrawer.querySelector(".chat-body.history-open"));

  const searchInput = chatDrawer.querySelector(".chat-history-search");
  searchInput.value = "cafe";
  searchInput.fire("input");
  await new Promise((resolve) => setTimeout(resolve, 170));
  await flush();
  assert.equal(chatDrawer.find(".chat-history-item").length, 1);

  searchInput.focus();
  dispatchKeydown(searchInput, { key: "Escape" });
  await flush();
  assert.equal(
    searchInput.value,
    "",
    "primeiro Escape limpa o filtro de busca",
  );
  assert.ok(
    chatDrawer.querySelector(".chat-body.history-open"),
    "gaveta de histórico permanece aberta após limpar busca",
  );
  assert.equal(
    chatDrawer.find(".chat-history-item").length,
    2,
    "lista é recarregada após limpar busca",
  );
  assert.equal(chatDrawer.classList.contains("on"), true);

  dispatchKeydown(searchInput, { key: "Escape" });
  assert.equal(chatDrawer.querySelector(".chat-body.history-open"), null);
  assert.equal(chatDrawer.classList.contains("on"), true);
  assert.equal(
    document.activeElement,
    historyBtn,
    "foco retorna ao botão Histórico",
  );

  // 2. Escape com foco em .chat-history-item-btn e .chat-history-rename-btn
  historyBtn.fire("click");
  await flush();
  const itemBtn = chatDrawer.querySelector(".chat-history-item-btn");
  assert.ok(itemBtn);
  itemBtn.focus();
  dispatchKeydown(itemBtn, { key: "Escape" });
  assert.equal(chatDrawer.querySelector(".chat-body.history-open"), null);
  assert.equal(chatDrawer.classList.contains("on"), true);
  assert.equal(document.activeElement, historyBtn);

  historyBtn.fire("click");
  await flush();
  const renameBtn = chatDrawer.querySelector(".chat-history-rename-btn");
  assert.ok(renameBtn);
  renameBtn.focus();
  dispatchKeydown(renameBtn, { key: "Escape" });
  assert.equal(chatDrawer.querySelector(".chat-body.history-open"), null);
  assert.equal(chatDrawer.classList.contains("on"), true);
  assert.equal(document.activeElement, historyBtn);

  // 3. Escape com foco em .picker-chip, .picker-model e .picker-retry
  const modelBtn = chatDrawer.querySelector(".model-btn");
  modelBtn.fire("click");
  await flush();
  assert.ok(chatDrawer.querySelector(".chat-body.picking"));

  const chip = chatDrawer.querySelector(".picker-chip");
  assert.ok(chip);
  chip.focus();
  dispatchKeydown(chip, { key: "Escape" });
  assert.equal(chatDrawer.querySelector(".chat-body.picking"), null);
  assert.equal(chatDrawer.classList.contains("on"), true);
  assert.equal(
    document.activeElement,
    modelBtn,
    "foco retorna ao botão de modelo",
  );

  modelBtn.fire("click");
  await flush();
  const modelItem = chatDrawer.querySelector(".picker-model");
  assert.ok(modelItem);
  modelItem.focus();
  dispatchKeydown(modelItem, { key: "Escape" });
  assert.equal(chatDrawer.querySelector(".chat-body.picking"), null);
  assert.equal(chatDrawer.classList.contains("on"), true);
  assert.equal(document.activeElement, modelBtn);

  // Erro ao carregar modelos para expor .picker-retry
  answers.chat_models = () => Promise.reject(new Error("falha sintética"));
  State.settings = { ...State.settings, chatProvider: "openai" };
  modelBtn.fire("click");
  await flush();
  const retryBtn = chatDrawer.querySelector(".picker-retry");
  assert.ok(retryBtn, "botão .picker-retry deve aparecer em caso de erro");
  retryBtn.focus();
  dispatchKeydown(retryBtn, { key: "Escape" });
  assert.equal(chatDrawer.querySelector(".chat-body.picking"), null);
  assert.equal(chatDrawer.classList.contains("on"), true);
  assert.equal(document.activeElement, modelBtn);
  assert.equal(closedPainel, 0);
});

test("Ilha: Escape em editor inline, busca do histórico, botões de histórico/modelos e foco fora do chat antes de recolher", async () => {
  State.setChatThread(THREAD_A.id, [
    { id: 1, role: "user", content: "Pergunta na ilha" },
    { id: 2, role: "assistant", content: "Resposta na ilha" },
  ]);

  let collapsed = 0;
  const view = buildPrompt(() => {});
  view.sync();
  document.body.append(view.el);

  // Simula Island.wireKeyboard() em fase de bolha no window
  window.addEventListener("keydown", (e) => {
    if (
      e.key === "Escape" &&
      !e.defaultPrevented &&
      State.mode === "expanded"
    ) {
      if (State.view === "prompt" && view.command?.("dismissOverlay")) {
        e.preventDefault();
      } else if (!State.isPinned) {
        collapsed += 1;
      }
    }
  });

  // 1. Editor inline: Escape em .chat-edit-cancel
  const editBtn = view.el.querySelector(".chat-action-edit");
  editBtn.fire("click");
  const cancelBtn = view.el.querySelector(".chat-edit-cancel");
  assert.ok(cancelBtn);
  cancelBtn.focus();
  dispatchKeydown(cancelBtn, { key: "Escape" });
  assert.equal(view.el.querySelector(".chat-edit-input"), null);
  assert.equal(document.activeElement, editBtn);
  assert.equal(collapsed, 0, "Ilha não recolhe ao cancelar edição inline");

  // 2. Busca no histórico em 2 passos + botões .chat-history-item-btn / .chat-history-rename-btn
  const historyBtn = view.el.querySelector(".chat-history-btn");
  historyBtn.fire("click");
  await flush();
  const searchInput = view.el.querySelector(".chat-history-search");
  searchInput.value = "cafe";
  searchInput.fire("input");
  await new Promise((resolve) => setTimeout(resolve, 170));
  await flush();
  assert.equal(view.el.find(".chat-history-item").length, 1);

  searchInput.focus();
  dispatchKeydown(searchInput, { key: "Escape" });
  await flush();
  assert.equal(searchInput.value, "");
  assert.ok(view.el.querySelector(".chat-body.history-open"));
  assert.equal(collapsed, 0);

  const itemBtn = view.el.querySelector(".chat-history-item-btn");
  itemBtn.focus();
  dispatchKeydown(itemBtn, { key: "Escape" });
  assert.equal(view.el.querySelector(".chat-body.history-open"), null);
  assert.equal(document.activeElement, historyBtn);
  assert.equal(collapsed, 0);

  historyBtn.fire("click");
  await flush();
  const renameBtn = view.el.querySelector(".chat-history-rename-btn");
  renameBtn.focus();
  dispatchKeydown(renameBtn, { key: "Escape" });
  assert.equal(view.el.querySelector(".chat-body.history-open"), null);
  assert.equal(document.activeElement, historyBtn);
  assert.equal(collapsed, 0);

  // 3. Seletor de modelos: .picker-chip, .picker-model e .picker-retry
  const modelBtn = view.el.querySelector(".model-btn");
  modelBtn.fire("click");
  await flush();
  const chip = view.el.querySelector(".picker-chip");
  chip.focus();
  dispatchKeydown(chip, { key: "Escape" });
  assert.equal(view.el.querySelector(".chat-body.picking"), null);
  assert.equal(document.activeElement, modelBtn);
  assert.equal(collapsed, 0);

  modelBtn.fire("click");
  await flush();
  const modelItem = view.el.querySelector(".picker-model");
  modelItem.focus();
  dispatchKeydown(modelItem, { key: "Escape" });
  assert.equal(view.el.querySelector(".chat-body.picking"), null);
  assert.equal(document.activeElement, modelBtn);
  assert.equal(collapsed, 0);

  answers.chat_models = () => Promise.reject(new Error("erro sintético"));
  State.settings = { ...State.settings, chatProvider: "google" };
  modelBtn.fire("click");
  await flush();
  const retryBtn = view.el.querySelector(".picker-retry");
  assert.ok(retryBtn);
  retryBtn.focus();
  dispatchKeydown(retryBtn, { key: "Escape" });
  assert.equal(view.el.querySelector(".chat-body.picking"), null);
  assert.equal(document.activeElement, modelBtn);
  assert.equal(collapsed, 0);

  // 4. Foco fora do container do chat (document.body) com histórico aberto:
  //    wireKeyboard despacha dismissOverlay antes de recolher a Ilha
  historyBtn.fire("click");
  await flush();
  assert.ok(view.el.querySelector(".chat-body.history-open"));
  const evOutside = dispatchKeydown(document.body, { key: "Escape" });
  assert.equal(evOutside.defaultPrevented, true);
  assert.equal(view.el.querySelector(".chat-body.history-open"), null);
  assert.equal(document.activeElement, historyBtn);
  assert.equal(
    collapsed,
    0,
    "Escape fora do chat fecha o overlay antes de recolher a Ilha",
  );

  // 5. Sem nenhum subcontrole aberto, Escape recolhe a Ilha não fixada
  const input = view.el.querySelector(".chat-input");
  input.focus();
  dispatchKeydown(input, { key: "Escape" });
  assert.equal(
    collapsed,
    1,
    "Escape recolhe a Ilha quando nenhum subcontrole do chat está aberto",
  );
  assert.ok(sent("chat_threads_list").length >= 1);
});

test("Chat: painel Fazer por mim fecha com Escape a partir de botão interno e devolve foco ao gatilho", () => {
  const view = buildPrompt(() => {});
  view.sync();
  document.body.append(view.el);

  const fazerBtn = view.el.querySelector(".fazer-por-mim-btn");
  if (!fazerBtn) return; // Somente Windows exibe Fazer por mim

  fazerBtn.fire("click");
  const panel = view.el.querySelector(".fazer-por-mim-panel");
  assert.ok(panel && !panel.hidden, "painel Fazer por mim deve abrir");

  const innerBtn = panel.find("button")[0];
  assert.ok(innerBtn, "botão interno no painel Fazer por mim");
  innerBtn.focus();

  const ev = dispatchKeydown(innerBtn, { key: "Escape" });
  assert.equal(ev.defaultPrevented, true);
  assert.equal(panel.hidden, true, "Escape fecha o painel Fazer por mim");
  assert.equal(
    document.activeElement,
    fazerBtn,
    "foco retorna ao botão Fazer por mim",
  );
});
