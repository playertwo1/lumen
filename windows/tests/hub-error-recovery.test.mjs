// Spec 2: Throwing reads and errorState recovery across Notes, Kanban, Tasks, and Mail Hub pages.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush, makeCtxFor } from "./helpers.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { notesPage } = await import("../src/hub/pages/notes.ts");
const { kanbanPage } = await import("../src/hub/pages/kanban.ts");
const { tasksPage } = await import("../src/hub/pages/tasks.ts");
const { mailOverviewPage, mailRulesPage, mailBannedPage, mailVIPPage } =
  await import("../src/hub/pages/mail.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");

const originalInvoke = internals.invoke;
const baseMakeCtx = makeCtxFor(root);
const makeCtx = () => ({
  ...baseMakeCtx(),
  status: {
    models: { whisper: { ready: true, downloading: false, progress: 0 } },
    prefs: { speechModel: "whisper" },
  },
});

beforeEach(() => {
  resetCalls();
  internals.invoke = originalInvoke;
  setLanguage("pt-BR");
});

test("Notes: falha em notes_list mostra errorState com retry e recupera ao clicar", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  let failList = true;
  internals.invoke = async (cmd) => {
    if (cmd === "notes_list") {
      if (failList) throw new Error("Falha ao ler anotações");
      return {
        notes: [
          {
            id: "n-1",
            title: "Ideia recuperada",
            mode: "idea",
            createdAt: 1_700_000_000_000,
            durationSec: 0,
            lineCount: 1,
            todoCount: 0,
            openTodoCount: 0,
            hasSummary: false,
            preview: "Conteúdo",
            reviewCount: 0,
            keyPoints: [],
          },
        ],
        recording: null,
        working: [],
      };
    }
    if (cmd === "notes_get") {
      return {
        note: {
          id: "n-1",
          title: "Ideia recuperada",
          mode: "idea",
          createdAt: 1_700_000_000_000,
          durationSec: 0,
          lines: [
            { id: "l-1", speaker: "me", start: 0, end: 1, text: "Conteúdo" },
          ],
          speakers: [{ id: "me", name: "Você", color: 0, isMe: true }],
          todos: [],
          comments: [],
          keyPoints: [],
          summary: null,
        },
        recording: null,
        working: [],
        linkedNotes: [],
        backlinks: [],
      };
    }
    if (cmd === "personas_state") {
      return { personas: [], settings: { enabled: false } };
    }
    return undefined;
  };

  const page = root();
  const ctx = makeCtx();
  t.after(() => ctx.onLeave?.());
  await notesPage(page, ctx);
  const errEl = page.querySelector(".hub-state-error");
  assert.ok(errEl, "renderiza errorState em vez de estado vazio");
  assert.doesNotMatch(page.textContent, /Nenhuma anotação ainda/);

  failList = false;
  const retryBtn = errEl.find("button")[0];
  assert.ok(retryBtn);
  retryBtn.fire("click");
  await flush();
  await flush();

  assert.equal(page.querySelector(".hub-state-error"), null);
  assert.match(page.textContent, /Ideia recuperada/);
});

test("Notes: falha em notes_get substitui spinner por errorState com retry no detalhe", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  let failGet = true;
  internals.invoke = async (cmd) => {
    if (cmd === "notes_list") {
      return {
        notes: [
          {
            id: "n-detail",
            title: "Nota com falha",
            mode: "idea",
            createdAt: 1_700_000_000_000,
            durationSec: 0,
            lineCount: 1,
            todoCount: 0,
            openTodoCount: 0,
            hasSummary: false,
            preview: "Texto",
            reviewCount: 0,
            keyPoints: [],
            todos: [],
            speakers: [],
          },
        ],
        recording: null,
        working: [],
      };
    }
    if (cmd === "notes_get") {
      if (failGet) throw new Error("Disco inacessível");
      return {
        note: {
          id: "n-detail",
          title: "Nota com falha",
          mode: "idea",
          createdAt: 1_700_000_000_000,
          durationSec: 0,
          lines: [
            { id: "l-1", speaker: "me", start: 0, end: 1, text: "Texto ok" },
          ],
          speakers: [{ id: "me", name: "Você", color: 0, isMe: true }],
          todos: [],
          comments: [],
          keyPoints: [],
          summary: null,
        },
        recording: null,
        working: [],
        linkedNotes: [],
        backlinks: [],
      };
    }
    if (cmd === "personas_state") {
      return { personas: [], settings: { enabled: false } };
    }
    return undefined;
  };

  const page = root();
  const ctx = makeCtx();
  t.after(() => ctx.onLeave?.());
  await notesPage(page, ctx);
  await flush();
  await flush();

  const errEl = page.querySelector(".hub-state-error");
  assert.ok(errEl, "detalhe exibe errorState ao falhar notes_get");
  assert.doesNotMatch(page.textContent, /Carregando anotação/);

  failGet = false;
  errEl.find("button")[0].fire("click");
  await flush();
  await flush();
  assert.equal(page.querySelector(".hub-state-error"), null);
  assert.match(page.textContent, /Texto ok/);
});

test("Notes: banner de erro ao recarregar usa hub-note ac-error, fica oculto quando vazio e oculta ao recuperar", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  let listError = null;
  internals.invoke = async (cmd, args) => {
    if (cmd === "notes_list") {
      if (listError) throw listError;
      return {
        notes: [
          {
            id: "n-reload",
            title: "Anotação carregada",
            mode: "idea",
            createdAt: 1_700_000_000_000,
            durationSec: 0,
            lineCount: 1,
            todoCount: 0,
            openTodoCount: 0,
            hasSummary: false,
            preview: "Conteúdo",
            reviewCount: 0,
            keyPoints: [],
          },
        ],
        recording: null,
        working: [],
      };
    }
    if (cmd === "notes_get") {
      return {
        note: {
          id: "n-reload",
          title: "Anotação carregada",
          mode: "idea",
          createdAt: 1_700_000_000_000,
          durationSec: 0,
          lines: [
            { id: "l-1", speaker: "me", start: 0, end: 1, text: "Conteúdo" },
          ],
          speakers: [{ id: "me", name: "Você", color: 0, isMe: true }],
          todos: [],
          comments: [],
          keyPoints: [],
          summary: null,
        },
        recording: null,
        working: [],
        linkedNotes: [],
        backlinks: [],
      };
    }
    if (cmd === "personas_state") {
      return { personas: [], settings: { enabled: false } };
    }
    return originalInvoke(cmd, args);
  };

  const page = root();
  const ctx = makeCtx();
  t.after(() => ctx.onLeave?.());
  await notesPage(page, ctx);
  await flush();

  const listEl = page.querySelector(".hub-notes-list");
  assert.ok(listEl, "renderiza .hub-notes-list");
  assert.equal(
    listEl.querySelector(".hub-error"),
    null,
    "não usa classe indefinida .hub-error",
  );

  const banners = listEl.querySelectorAll(".hub-note.ac-error");
  assert.equal(banners.length, 1, "monta um único slot .hub-note.ac-error");
  const banner = banners[0];
  assert.equal(banner.tagName, "DIV");
  assert.equal(banner.getAttribute("role"), "alert");
  assert.equal(banner.hidden, true, "fica oculto após o carregamento inicial");
  assert.equal(banner.style.display, "none");
  assert.equal(banner.textContent, "");

  listError = new Error("Falha temporária na lista");
  emit("notes-changed", "");
  await flush();
  await flush();

  assert.equal(page.querySelector(".hub-state-error"), null);
  assert.equal(banner.hidden, false, "exibe banner quando reload falha");
  assert.equal(banner.style.display, "");
  assert.equal(banner.getAttribute("role"), "alert");
  assert.match(banner.textContent, /Não foi possível atualizar as anotações/);

  listError = new Error("disk full");
  emit("notes-changed", "");
  await flush();
  await flush();

  assert.equal(
    listEl.querySelectorAll(".hub-note.ac-error").length,
    1,
    "não duplica nós em falhas repetidas",
  );
  assert.equal(banner.hidden, false);
  assert.equal(banner.style.display, "");
  assert.equal(banner.getAttribute("role"), "alert");
  assert.match(banner.textContent, /espaço suficiente em disco/i);

  listError = null;
  emit("notes-changed", "");
  await flush();
  await flush();

  assert.equal(banner.hidden, true, "volta a ocultar após recuperação");
  assert.equal(banner.style.display, "none");
  assert.equal(banner.textContent, "");
});

test("Kanban: falha inicial em kanban_board exibe errorState com retry em vez de estado vazio", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  let failBoard = true;
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      if (failBoard) throw new Error("Erro de leitura do quadro");
      return { available: true, brain: "ok", cards: [] };
    }
    if (cmd === "tasks_state") {
      return { items: [] };
    }
    return undefined;
  };

  const page = root();
  const ctx = makeCtx();
  t.after(() => ctx.onLeave?.());
  await kanbanPage(page, ctx);
  await flush();

  const errEl = page.querySelector(".hub-state-error");
  assert.ok(errEl, "renderiza errorState quando kanban_board falha");
  assert.doesNotMatch(page.textContent, /Nenhuma tarefa pendente/);

  failBoard = false;
  errEl.find("button")[0].fire("click");
  await flush();
  await flush();
  assert.equal(page.querySelector(".hub-state-error"), null);
  assert.match(page.textContent, /Nenhuma tarefa pendente/);
});

test("Tasks: falha inicial em tasks_state exibe errorState com retry e falha em reload preserva tarefas", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  let mode = "fail";
  const sampleSnap = {
    items: [
      {
        id: "t-1",
        text: "Tarefa existente",
        done: false,
        due_date: null,
        due_time: null,
        priority: "normal",
        alert_minutes: 20,
        created_at: "2026-12-01T00:00:00Z",
        recurrence: null,
        subtasks: [],
      },
    ],
  };
  internals.invoke = async (cmd, args) => {
    if (cmd === "tasks_state") {
      if (mode === "fail") throw new Error("Banco indisponível");
      return sampleSnap;
    }
    return originalInvoke(cmd, args);
  };

  const page = root();
  const ctx = makeCtx();
  t.after(() => ctx.onLeave?.());
  await tasksPage(page, ctx);
  const errEl = page.querySelector(".hub-state-error");
  assert.ok(errEl, "falha inicial renderiza errorState");
  assert.doesNotMatch(page.textContent, /Nenhuma tarefa por aqui ainda/);

  // Recupera ao tentar novamente.
  mode = "ok";
  errEl.find("button")[0].fire("click");
  await flush();
  await flush();
  assert.equal(page.querySelector(".hub-state-error"), null);
  assert.match(page.textContent, /Tarefa existente/);

  // Falha de reload em segundo plano preserva tarefas já carregadas.
  mode = "fail";
  emit("tasks-changed", {});
  await flush();
  await flush();
  assert.match(page.textContent, /Tarefa existente/);
  assert.match(page.textContent, /Banco indisponível|Não foi possível/);
});

test("Mail: falha em mail_triage exibe errorState com retry nas 4 páginas", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  internals.invoke = async (cmd) => {
    if (cmd === "mail_triage")
      throw new Error("Serviço de e-mail indisponível");
    return undefined;
  };

  const pages = [
    ["mailOverview", mailOverviewPage],
    ["mailRules", mailRulesPage],
    ["mailBanned", mailBannedPage],
    ["mailVIP", mailVIPPage],
  ];

  for (const [pageId, fn] of pages) {
    const navigated = [];
    const ctx = {
      ...makeCtx(),
      navigate: (target) => navigated.push(target),
    };
    const page = root();
    await fn(page, ctx);
    const errEl = page.querySelector(".hub-state-error");
    assert.ok(errEl, `${pageId} deve renderizar errorState`);
    const retryBtn = errEl.find("button")[0];
    assert.ok(retryBtn, `${pageId} deve ter botão de retry`);
    retryBtn.fire("click");
    assert.deepEqual(navigated, [pageId]);
  }
});
