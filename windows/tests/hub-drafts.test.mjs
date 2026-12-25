// Testes do armazenamento local de rascunhos do Hub (HubDraftStore) e da
// recuperação silenciosa em Tarefas, Notas e Rotinas.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { flush, makeCtxFor, setupDom } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT" },
});
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ ??= { unregisterListener() {} };

const dom = setupDom(false);
document.addEventListener ??= () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
window.removeEventListener ??= () => {};
document.documentElement ??= { lang: "pt-BR" };
document.visibilityState = "hidden";
const makeCtx = makeCtxFor(dom.root);

function makeMemoryStorage() {
  const map = new Map();
  return {
    map,
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

let storage = makeMemoryStorage();
globalThis.localStorage = storage;

const {
  createHubDraftStore,
  HUB_DRAFT_TTL_MS,
  HUB_DRAFTS_STORAGE_KEY,
  hubDrafts,
} = await import("../src/hub/drafts.ts");
const { tasksPage } = await import("../src/hub/pages/tasks.ts");
const { notesPage } = await import("../src/hub/pages/notes.ts");
const { rotinasPage } = await import("../src/hub/pages/rotinas.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");

setLanguage("pt-BR");

const originalInvoke = internals.invoke;
let activeCtx = null;

beforeEach(() => {
  resetCalls();
  storage = makeMemoryStorage();
  globalThis.localStorage = storage;
  hubDrafts.clearAll();
  activeCtx = null;
});

afterEach(() => {
  activeCtx?.onLeave?.();
  activeCtx = null;
  hubDrafts.clearAll();
  internals.invoke = originalInvoke;
});

function fakeTodo(overrides = {}) {
  return {
    id: "t-1",
    text: "Enviar proposta revisada para equipe",
    due: "",
    due_date: "2026-11-14",
    due_time: "16:30",
    time_zone: "America/Sao_Paulo",
    alert_minutes: 20,
    priority: "normal",
    subtasks: [],
    recurrence: null,
    series_id: null,
    done: false,
    created_at: "2026-11-14T10:00:00Z",
    done_at: null,
    snoozed_until: null,
    source: null,
    source_stale: false,
    version: 1,
    deleted_at: null,
    ...overrides,
  };
}

function makeTasksSnapshot(items = [fakeTodo()]) {
  return {
    items,
    shortcuts: {
      enabled_date_shortcuts: [
        "today",
        "tomorrow",
        "inThreeDays",
        "nextMonday",
      ],
      time_shortcuts_minutes: [540, 840, 1200],
      default_alert_minutes: 20,
    },
    windows_notifications_available: true,
    voice_ready: false,
    recording: false,
    quarantined_file: null,
    sync: {
      state: "local_only",
      paired: false,
      device_id: "pc-test-1",
      pending_outbox: 0,
      pending_peer: null,
      last_synced_at: null,
      last_error: null,
      quarantined_count: 0,
      poison_count: 0,
      revoked: false,
      conflicts: [],
      unsynced_item_ids: [],
    },
  };
}

function makeRotinasView(overrides = {}) {
  return {
    rotinas: [
      {
        id: "r-1",
        nome: "Rotina existente",
        passos: [
          {
            ferramenta: "brilho",
            descricao: "Ajusta brilho",
            risco: "medium",
            argumentos: { nivel: 40 },
          },
        ],
        horario: null,
        vigia: null,
        aprovada: false,
        impressao: "imp-1",
        erro: null,
        ultima: null,
      },
    ],
    propostas: [],
    vigias: [],
    ferramentas: [
      {
        id: "brilho",
        descricao: "Ajusta o brilho da tela",
        risco: "medium",
        esquema: {
          type: "object",
          properties: {
            nivel: { type: "integer", minimum: 0, maximum: 100 },
          },
          required: ["nivel"],
        },
      },
      {
        id: "ping",
        descricao: "Testa resposta local",
        risco: "low",
        esquema: { type: "object", properties: {} },
      },
    ],
    maxPassos: 20,
    maxNome: 40,
    ...overrides,
  };
}

// ── HubDraftStore unit tests ──────────────────────────────────────────────────

test("HubDraftStore: salva, carrega, faz debounce, flush síncrono e limpa", async () => {
  const mem = makeMemoryStorage();
  const clock = 1_700_000_000_000;
  const store = createHubDraftStore({
    storage: () => mem,
    now: () => clock,
    debounceMs: 30,
  });

  let live = "rascunho 1";
  store.schedule("notes.quick", () => ({ text: live }), 30);
  assert.equal(
    store.load("notes.quick"),
    null,
    "ainda não gravou antes do debounce",
  );

  live = "rascunho 2";
  store.schedule("notes.quick", () => ({ text: live }), 30);
  store.flush("notes.quick");
  assert.deepEqual(store.load("notes.quick"), { text: "rascunho 2" });

  // Debounce normal grava após o atraso.
  store.schedule("tasks.capture", () => "Ligar amanhã 9h", 15);
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(store.load("tasks.capture"), "Ligar amanhã 9h");

  // Clear cancela gravação pendente e remove o item salvo.
  store.schedule("tasks.capture", () => "Não deve salvar", 20);
  store.clear("tasks.capture");
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(store.load("tasks.capture"), null);
});

test("HubDraftStore: expira rascunhos com mais de 7 dias e remove IDs órfãos", () => {
  const mem = makeMemoryStorage();
  let clock = 1_700_000_000_000;
  const store = createHubDraftStore({
    storage: () => mem,
    now: () => clock,
  });

  store.save("tasks.edit.t-1", { title: "Editado 1" });
  store.save("tasks.edit.t-2", { title: "Editado 2" });
  store.save("notes.quick", { title: "T", text: "Corpo" });

  // Prune mantém apenas t-1 e preserva chaves de outros prefixos.
  store.prune("tasks.edit.", new Set(["t-1"]));
  assert.deepEqual(store.load("tasks.edit.t-1"), { title: "Editado 1" });
  assert.equal(store.load("tasks.edit.t-2"), null);
  assert.deepEqual(store.load("notes.quick"), { title: "T", text: "Corpo" });

  // Dentro de 7 dias continua válido; após 7 dias + 1ms expira.
  clock += HUB_DRAFT_TTL_MS;
  assert.deepEqual(store.load("tasks.edit.t-1"), { title: "Editado 1" });

  clock += 1;
  assert.equal(store.load("tasks.edit.t-1"), null);
  assert.equal(store.load("notes.quick"), null);
  assert.equal(mem.getItem(HUB_DRAFTS_STORAGE_KEY), null);
});

test("HubDraftStore: tolera JSON corrompido ou localStorage bloqueado", () => {
  const mem = makeMemoryStorage();
  mem.setItem(HUB_DRAFTS_STORAGE_KEY, "{json-quebrado");
  const store = createHubDraftStore({ storage: () => mem });
  assert.equal(store.load("notes.quick"), null);
  store.save("notes.quick", { title: "", text: "ok" });
  assert.deepEqual(store.load("notes.quick"), { title: "", text: "ok" });

  const throwingStore = createHubDraftStore({
    storage: () => ({
      getItem() {
        throw new Error("denied");
      },
      setItem() {
        throw new Error("quota");
      },
      removeItem() {
        throw new Error("denied");
      },
    }),
  });
  assert.equal(throwingStore.load("x"), null);
  assert.deepEqual(throwingStore.list("live:"), {});
  assert.doesNotThrow(() => throwingStore.save("x", { a: 1 }));
  assert.doesNotThrow(() => throwingStore.clear("x"));
});

test("HubDraftStore: list(prefix) devolve apenas entradas vivas do prefixo sem o prefixo", () => {
  const mem = makeMemoryStorage();
  let clock = 1_700_000_000_000;
  const store = createHubDraftStore({
    storageKey: "lumen.painel.wa.drafts.v1",
    storage: () => mem,
    now: () => clock,
  });

  store.save("live:chat-a", "Rascunho A");
  store.save("card:card-1", "Edição cartão 1");
  clock += 1000;
  store.save("live:chat-b", "Rascunho B");

  assert.deepEqual(store.list("live:"), {
    "chat-a": "Rascunho A",
    "chat-b": "Rascunho B",
  });
  assert.deepEqual(store.list("card:"), {
    "card-1": "Edição cartão 1",
  });
  assert.deepEqual(store.list("other:"), {});

  // Expira apenas chat-a e card-1 (mais antigos que chat-b).
  clock = 1_700_000_000_000 + HUB_DRAFT_TTL_MS + 1;
  assert.deepEqual(store.list("live:"), {
    "chat-b": "Rascunho B",
  });
  assert.deepEqual(store.list("card:"), {});
});

// ── Hub Tasks integration tests ───────────────────────────────────────────────

test("Hub Tasks: descartar proposta (Escape, Descartar ou fechar) restaura texto em captureInput e foca o campo; confirmar limpa rascunho", async () => {
  const snap = makeTasksSnapshot();
  let confirmed = 0;
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "tasks_state") return snap;
    if (cmd === "tasks_propose_from_text") {
      return {
        id: "prop-1",
        title: "Revisar relatório trimestral",
        due_date: null,
        due_time: "14:00",
        date_state: "ambiguous",
        date_phrase: "sexta",
        time_state: "explicit",
        priority: "normal",
      };
    }
    if (cmd === "tasks_confirm_proposal") {
      confirmed += 1;
      return fakeTodo({ id: "t-new", text: "Revisar relatório trimestral" });
    }
    return undefined;
  };

  const container = dom.root();
  const ctx = makeCtx();
  activeCtx = ctx;
  await tasksPage(container, ctx);

  const captureInput = container.querySelector(".tasks-capture-input");
  const proposeBtn = container
    .find("button")
    .find((b) => b.textContent === "Propor");
  assert.ok(captureInput && proposeBtn);

  const originalText = "Revisar relatório trimestral amanhã 14h";
  captureInput.value = originalText;
  captureInput.fire("input");
  proposeBtn.fire("click");
  await flush();

  // Enquanto o inspetor está aberto, o rascunho continua salvo.
  assert.equal(hubDrafts.load("tasks.capture"), originalText);

  // Descartar via botão Descartar restaura o texto e foca captureInput.
  const discardBtn = container
    .find("button")
    .find((b) => b.textContent === "Descartar");
  assert.ok(discardBtn);
  discardBtn.fire("click");
  assert.equal(captureInput.value, originalText);
  assert.equal(document.activeElement, captureInput);

  // Propor de novo e descartar via Escape também restaura e foca.
  proposeBtn.fire("click");
  await flush();
  const inspector = container.querySelector(".tasks-inspector");
  assert.ok(inspector);
  inspector.fire("keydown", { key: "Escape", preventDefault() {} });
  assert.equal(captureInput.value, originalText);
  assert.equal(document.activeElement, captureInput);

  // Propor de novo e confirmar limpa o rascunho local.
  proposeBtn.fire("click");
  await flush();
  const confirmBtn = container
    .find("button")
    .find((b) => b.textContent === "Confirmar tarefa");
  assert.ok(confirmBtn);
  confirmBtn.fire("click");
  await flush();
  assert.equal(confirmed, 1);
  assert.equal(captureInput.value, "");
  assert.equal(hubDrafts.load("tasks.capture"), null);
});

test("Hub Tasks: edição de tarefa persiste ao trocar de linha ou página, mostra faixa de rascunho restaurado e limpa ao descartar ou salvar", async () => {
  const t1 = fakeTodo({ id: "t-1", text: "Tarefa original 1" });
  const t2 = fakeTodo({ id: "t-2", text: "Tarefa original 2" });
  let snap = makeTasksSnapshot([t1, t2]);
  let updatedPayload = null;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "tasks_state") return snap;
    if (cmd === "tasks_update") {
      updatedPayload = args?.input ?? args;
      return { ...t1, text: updatedPayload.text };
    }
    return undefined;
  };

  let container = dom.root();
  let ctx = makeCtx();
  activeCtx = ctx;
  await tasksPage(container, ctx);

  // Abre edição da tarefa t-1 e altera o título.
  const findEditBtn = (id) =>
    container
      .find(".tasks-item")
      .find((row) => row.getAttribute("data-task-id") === id)
      ?.find(".tasks-edit-btn")[0];
  const editBtn1 = findEditBtn("t-1");
  assert.ok(editBtn1);
  editBtn1.fire("click");

  let titleInput = container.find(".tasks-inspector")[0].find(".hub-input")[0];
  assert.ok(titleInput);
  titleInput.value = "Tarefa editada sem salvar";
  titleInput.fire("input");

  // Troca para a tarefa t-2 (flush síncrono do rascunho de t-1).
  const editBtn2 = findEditBtn("t-2");
  assert.ok(editBtn2);
  editBtn2.fire("click");

  // Sai da página e remonta (simula trocar de página no Hub).
  ctx.onLeave?.();
  container = dom.root();
  ctx = makeCtx();
  activeCtx = ctx;
  await tasksPage(container, ctx);

  // Reabre t-1: restaura edição local e exibe faixa silenciosa com Descartar alterações.
  findEditBtn("t-1").fire("click");
  titleInput = container.find(".tasks-inspector")[0].find(".hub-input")[0];
  assert.equal(titleInput.value, "Tarefa editada sem salvar");
  const strip = container
    .find(".tasks-inspector")[0]
    .find(".hub-draft-strip")[0];
  assert.ok(strip, "deve exibir faixa de rascunho restaurado");
  assert.match(strip.textContent, /Rascunho local restaurado/);

  // Clicar em Descartar alterações volta para o título original e remove o rascunho.
  const discardEditBtn = strip.find(".hub-draft-strip-action")[0];
  assert.equal(discardEditBtn.textContent, "Descartar alterações");
  discardEditBtn.fire("click");
  titleInput = container.find(".tasks-inspector")[0].find(".hub-input")[0];
  assert.equal(titleInput.value, "Tarefa original 1");
  assert.equal(hubDrafts.load("tasks.edit.t-1"), null);

  // Edita novamente e salva -> limpa rascunho no update.
  titleInput.value = "Tarefa salva final";
  titleInput.fire("input");
  hubDrafts.flush("tasks.edit.t-1");
  assert.ok(hubDrafts.load("tasks.edit.t-1"));
  const saveBtn = container
    .find("button")
    .find((b) => b.textContent === "Salvar alterações");
  saveBtn.fire("click");
  await flush();
  assert.equal(updatedPayload.text, "Tarefa salva final");
  assert.equal(hubDrafts.load("tasks.edit.t-1"), null);

  // Rascunho de tarefa que sumiu do snapshot é podado automaticamente.
  hubDrafts.save("tasks.edit.t-apagada", {
    title: "Órfã",
    dueDate: null,
    dueTime: null,
    priority: "normal",
    alertMinutes: 20,
    recurrenceFreq: "",
  });
  ctx.onLeave?.();
  snap = makeTasksSnapshot([t1]);
  container = dom.root();
  ctx = makeCtx();
  activeCtx = ctx;
  await tasksPage(container, ctx);
  assert.equal(hubDrafts.load("tasks.edit.t-apagada"), null);
});

// ── Hub Notes integration tests ───────────────────────────────────────────────

test("Hub Notes: persiste quickTitle e quickText entre trocas de página, exibe Rascunho restaurado e limpa só após salvar", async () => {
  let failSave = true;
  let savedCalls = 0;
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "notes_state") {
      return { notes: [], recording: null, working: null };
    }
    if (cmd === "personas_state") {
      return { personas: [] };
    }
    if (cmd === "notes_create_text") {
      if (failSave) throw new Error("falha temporária");
      savedCalls += 1;
      return { id: "n-1", title: "Ideia", text: "Corpo" };
    }
    if (cmd === "notes_get") {
      return { recording: null, working: null, note: null };
    }
    return undefined;
  };

  const makeNotesCtx = () => ({
    ...makeCtx(),
    status: { models: { whisper: { state: "ready" } } },
  });

  let container = dom.root();
  let ctx = makeNotesCtx();
  activeCtx = ctx;
  await notesPage(container, ctx);

  let quickTitle = container.querySelector(".notes-quick-title");
  let quickText = container.querySelector(".notes-quick-text");
  quickTitle.value = "Pauta semanal";
  quickTitle.fire("input");
  quickText.value = "Conferir metas de sexta-feira";
  quickText.fire("input");

  // Sai da página de Notas e volta.
  ctx.onLeave?.();
  container = dom.root();
  ctx = makeNotesCtx();
  activeCtx = ctx;
  await notesPage(container, ctx);

  quickTitle = container.querySelector(".notes-quick-title");
  quickText = container.querySelector(".notes-quick-text");
  assert.equal(quickTitle.value, "Pauta semanal");
  assert.equal(quickText.value, "Conferir metas de sexta-feira");

  const strip = container
    .find(".notes-composer")[0]
    .find(".hub-draft-strip")[0];
  assert.ok(
    strip && !strip.hidden,
    "faixa Rascunho restaurado deve estar visível",
  );
  assert.match(strip.textContent, /Rascunho restaurado/);

  // Se o salvamento falhar, o rascunho permanece intacto.
  const saveBtn = container.querySelector(".notes-save-btn");
  saveBtn.fire("click");
  await flush();
  assert.deepEqual(hubDrafts.load("notes.quick"), {
    title: "Pauta semanal",
    text: "Conferir metas de sexta-feira",
  });

  // Quando o salvamento sucede, limpa o rascunho e esconde a faixa.
  failSave = false;
  saveBtn.fire("click");
  await flush();
  assert.equal(savedCalls, 1);
  assert.equal(hubDrafts.load("notes.quick"), null);
  assert.equal(strip.hidden, true);

  // Testar botão Descartar explícito.
  ctx.onLeave?.();
  hubDrafts.save("notes.quick", { title: "Rascunho B", text: "Texto B" });
  container = dom.root();
  ctx = makeNotesCtx();
  activeCtx = ctx;
  await notesPage(container, ctx);
  const strip2 = container
    .find(".notes-composer")[0]
    .find(".hub-draft-strip")[0];
  assert.ok(strip2 && !strip2.hidden);
  strip2.find(".hub-draft-strip-action")[0].fire("click");
  assert.equal(container.querySelector(".notes-quick-title").value, "");
  assert.equal(container.querySelector(".notes-quick-text").value, "");
  assert.equal(hubDrafts.load("notes.quick"), null);
  assert.equal(strip2.hidden, true);
});

// ── Hub Routines integration tests ────────────────────────────────────────────

test("Hub Routines: persiste rascunho multi-passo ao trocar de página, confirma descarte inline no Cancelar/Escape e salva com Ctrl+Enter", async () => {
  const baseView = makeRotinasView();
  let savedPayload = null;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "rotinas_view") return baseView;
    if (cmd === "rotinas_salvar") {
      savedPayload = args?.entrada ?? args;
      return baseView;
    }
    return undefined;
  };

  let container = dom.root();
  let ctx = makeCtx();
  activeCtx = ctx;
  await rotinasPage(container, ctx);
  await flush();

  const findNameInput = () =>
    container
      .find("input")
      .find((i) => i.getAttribute("aria-label") === "Nome da rotina");
  const findBuilderBody = () => container.find(".av-settings")[1];

  // Abre nova rotina, preenche nome e adiciona um passo.
  container
    .find("button")
    .find((b) => b.textContent === "Nova rotina")
    .fire("click");
  const nameInput = findNameInput();
  assert.ok(nameInput);
  nameInput.value = "Fim do expediente";
  nameInput.fire("input");

  container
    .find("button")
    .find((b) => b.textContent === "+ Adicionar passo")
    .fire("click");
  const pickerCard1 = container
    .find("button")
    .find((el) => el.className === "av-card");
  assert.ok(pickerCard1, "deve listar ferramenta disponível no seletor");
  pickerCard1.fire("click");

  // Troca de página e volta: reabre o construtor com o passo restaurado e o banner.
  ctx.onLeave?.();
  container = dom.root();
  ctx = makeCtx();
  activeCtx = ctx;
  await rotinasPage(container, ctx);
  await flush();

  const restoredStrip = container.find(".hub-draft-strip")[0];
  assert.ok(
    restoredStrip,
    "deve mostrar banner de rascunho de rotina restaurado",
  );
  assert.match(restoredStrip.textContent, /Rascunho de rotina restaurado/);
  assert.equal(
    findNameInput().value || findNameInput().getAttribute("value"),
    "Fim do expediente",
  );
  assert.match(container.textContent, /1\./);

  // Cancelar em rotina suja mostra confirmação inline em vez de limpar o formulário.
  container
    .find("button")
    .find((b) => b.textContent === "Cancelar")
    .fire("click");
  let confirmStrip = container.find(".hub-draft-confirm")[0];
  assert.ok(confirmStrip, "deve pedir confirmação inline antes de descartar");
  assert.match(confirmStrip.textContent, /Descartar rascunho\?/);

  // Clicar em Manter preserva o construtor.
  confirmStrip
    .find("button")
    .find((b) => b.textContent === "Manter")
    .fire("click");
  assert.equal(container.find(".hub-draft-confirm").length, 0);
  assert.ok(findNameInput());

  // Escape também abre confirmação inline; clicar Descartar limpa o formulário e o rascunho.
  const builderBody = findBuilderBody();
  assert.ok(builderBody);
  builderBody.fire("keydown", { key: "Escape", preventDefault() {} });
  confirmStrip = container.find(".hub-draft-confirm")[0];
  assert.ok(confirmStrip);
  confirmStrip
    .find("button")
    .find((b) => b.textContent === "Descartar")
    .fire("click");
  assert.equal(findNameInput(), undefined);
  assert.equal(hubDrafts.load("rotinas.builder"), null);

  // Ctrl+Enter salva a rotina e limpa o rascunho local.
  container
    .find("button")
    .find((b) => b.textContent === "Nova rotina")
    .fire("click");
  const nameInput2 = findNameInput();
  nameInput2.value = "Rotina rápida";
  nameInput2.fire("input");
  container
    .find("button")
    .find((b) => b.textContent === "+ Adicionar passo")
    .fire("click");
  const pickerCard2 = container
    .find("button")
    .find((el) => el.className === "av-card");
  assert.ok(pickerCard2);
  pickerCard2.fire("click");
  hubDrafts.flush("rotinas.builder");
  assert.ok(hubDrafts.load("rotinas.builder"));

  const builderBody2 = findBuilderBody();
  builderBody2.fire("keydown", {
    key: "Enter",
    ctrlKey: true,
    preventDefault() {},
  });
  await flush();
  assert.ok(savedPayload, "Ctrl+Enter deve chamar RotinasBridge.save");
  assert.equal(savedPayload.nome, "Rotina rápida");
  assert.equal(hubDrafts.load("rotinas.builder"), null);
});
