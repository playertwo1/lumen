import assert from "node:assert/strict";
import { test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();
document.addEventListener ??= () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { setLanguage } = await import("../src/i18n/i18n.ts");
const { paneReady } = await import("../src/core/async-pane.ts");
const { groupTodosByColumn, openTodosCount, todoColumnFor, visibleTodosCount } =
  await import("../src/core/kanban.ts");
const { diaTab } = await import("../src/painel/aba-dia.ts");
const { abaQuadro } = await import("../src/painel/aba-quadro.ts");

function makeTodo(overrides = {}) {
  return {
    id: overrides.id ?? "t1",
    text: overrides.text ?? "Revisar PR",
    due: "",
    due_date: overrides.due_date ?? null,
    due_time: overrides.due_time ?? null,
    time_zone: "America/Sao_Paulo",
    alert_minutes: 0,
    priority: overrides.priority ?? "normal",
    subtasks: [],
    recurrence: null,
    series_id: null,
    done: overrides.done ?? false,
    created_at: overrides.created_at ?? "2026-12-20T10:00:00Z",
    done_at: overrides.done_at ?? null,
    snoozed_until: null,
    version: 1,
    deleted_at: overrides.deleted_at ?? null,
  };
}

function emptyBoard() {
  return { available: true, brain: "ok", cards: [] };
}

function hasClass(el, cls) {
  return (
    typeof el.className === "string" && el.className.split(/\s+/).includes(cls)
  );
}

function findAll(node, pred, out = []) {
  if (!node) return out;
  if (pred(node)) out.push(node);
  for (const child of node.children ?? []) findAll(child, pred, out);
  return out;
}

function findFirst(node, pred) {
  return findAll(node, pred)[0] ?? null;
}

test("todoColumnFor e groupTodosByColumn incluem tarefas atrasadas, hoje, futuras, sem data e concluídas", () => {
  const todayIso = "2026-12-21";
  const overdue = makeTodo({
    id: "overdue",
    text: "Atrasada",
    due_date: "2026-12-19",
  });
  const today = makeTodo({ id: "today", text: "De hoje", due_date: todayIso });
  const upcoming = makeTodo({
    id: "upcoming",
    text: "Futura",
    due_date: "2026-12-25",
  });
  const unscheduled = makeTodo({
    id: "none",
    text: "Sem data",
    due_date: null,
  });
  const done = makeTodo({
    id: "done",
    text: "Concluída",
    done: true,
    done_at: "2026-12-21T09:00:00Z",
  });
  const deleted = makeTodo({
    id: "del",
    text: "Excluída",
    deleted_at: "2026-12-21T09:00:00Z",
  });

  assert.equal(todoColumnFor(overdue, todayIso), "precisa");
  assert.equal(todoColumnFor(today, todayIso), "precisa");
  assert.equal(todoColumnFor(upcoming, todayIso), "afazer");
  assert.equal(todoColumnFor(unscheduled, todayIso), "afazer");
  assert.equal(todoColumnFor(done, todayIso), "feito");

  const grouped = groupTodosByColumn(
    [overdue, today, upcoming, unscheduled, done, deleted],
    todayIso,
  );
  assert.deepEqual(
    grouped.precisa.map((x) => x.id),
    ["overdue", "today"],
  );
  assert.deepEqual(
    grouped.afazer.map((x) => x.id),
    ["upcoming", "none"],
  );
  assert.deepEqual(grouped.esperando, []);
  assert.deepEqual(
    grouped.feito.map((x) => x.id),
    ["done"],
  );
  assert.equal(
    openTodosCount([overdue, today, upcoming, unscheduled, done, deleted]),
    4,
  );
  assert.equal(
    visibleTodosCount([overdue, today, upcoming, unscheduled, done, deleted]),
    5,
  );
});

test("diaTab não renderiza mais o bloco/coluna de Tarefas", () => {
  setLanguage("pt-BR");
  const el = diaTab({
    now: Date.now(),
    agenda: {
      lista: [],
      destaque: null,
      conflitos: [],
      blocosColados: [],
      minutosReuniao: 0,
      sobrecarregado: false,
      avisos: [],
    },
    agendaState: "ligada",
    permissaoCard: null,
    precisa: [],
    agentes: [],
    tarefas: paneReady({ atrasadas: [], hoje: [], semData: [] }),
    texto: "",
    pensando: false,
    proposta: null,
    erro: "",
    typed: () => {},
    propose: () => {},
    create: () => {},
    discard: () => {},
    done: () => {},
    snooze: () => {},
    tomorrow: () => {},
    openTask: () => {},
    rescheduleOverdue: () => {},
    openPrecisa: () => {},
    openAgente: () => {},
  });

  assert.equal(hasClass(el, "pn-dia-single"), true);
  assert.equal(
    findFirst(el, (n) => hasClass(n, "pn-dia-tarefas")),
    null,
  );
  assert.equal(
    findFirst(el, (n) => hasClass(n, "pn-dia-right")),
    null,
  );
  assert.ok(findFirst(el, (n) => hasClass(n, "pn-dia-needs")));
  assert.ok(findFirst(el, (n) => hasClass(n, "pn-dia-progress")));
});

test("abaQuadro exibe tarefas reais (inclusive futuras e sem data) com campo rápido e Propor", () => {
  setLanguage("pt-BR");
  const todayIso = "2026-12-21";
  const tasks = [
    makeTodo({
      id: "t-hoje",
      text: "Fechar relatório de hoje",
      due_date: todayIso,
    }),
    makeTodo({
      id: "t-futura",
      text: "Planejar sprint futura",
      due_date: "2026-12-28",
    }),
    makeTodo({ id: "t-sem-data", text: "Limpar backlog", due_date: null }),
    makeTodo({ id: "t-feita", text: "Tarefa pronta", done: true }),
  ];

  const el = abaQuadro({
    todayIso,
    boardState: paneReady(emptyBoard()),
    tasksState: paneReady(tasks),
    taskText: "",
    showDone: true,
    busy: false,
    open: () => {},
    move: () => {},
    toggleDone: () => {},
  });

  assert.ok(findFirst(el, (n) => hasClass(n, "pn-q-tasks")));
  const input = findFirst(el, (n) => hasClass(n, "pn-q-task-input"));
  assert.ok(input);
  assert.equal(input.getAttribute("placeholder"), "O que você precisa fazer?");
  assert.ok(findFirst(el, (n) => hasClass(n, "pn-q-propose")));
  assert.match(el.textContent, /Fechar relatório de hoje/);
  assert.match(el.textContent, /Planejar sprint futura/);
  assert.match(el.textContent, /Limpar backlog/);
  assert.match(el.textContent, /Tarefa pronta/);
  assert.equal(
    findFirst(el, (n) => hasClass(n, "pn-q-empty-state")),
    null,
  );
});

test("abaQuadro exibe estado vazio claro quando não há tarefas nem cartões", () => {
  setLanguage("pt-BR");
  const el = abaQuadro({
    todayIso: "2026-12-21",
    boardState: paneReady(emptyBoard()),
    tasksState: paneReady([]),
    taskText: "",
    showDone: false,
    busy: false,
    open: () => {},
    move: () => {},
    toggleDone: () => {},
  });

  const empty = findFirst(el, (n) => hasClass(n, "pn-q-empty-state"));
  assert.ok(empty);
  assert.match(empty.textContent, /Nenhuma tarefa pendente/);
  assert.match(
    empty.textContent,
    /Tudo pronto por aqui! Que tal criar algo novo\?/,
  );
  assert.ok(findFirst(empty, (n) => hasClass(n, "pn-q-empty-cta")));
});
