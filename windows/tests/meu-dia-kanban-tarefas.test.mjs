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
const {
  canDropTodo,
  executeTodoColumnTransition,
  groupTodosByColumn,
  matchesTodoItem,
  openTodosCount,
  planTodoColumnTransition,
  todoColumnFor,
  todoMoveTargets,
  undoTodoColumnTransition,
  visibleTodosCount,
} = await import("../src/core/kanban.ts");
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

test("todoMoveTargets, planTodoColumnTransition e matchesTodoItem validam transições e filtro tarefas", () => {
  const refDate = new Date(2026, 11, 21, 9, 0, 0); // 2026-12-21 local
  const todayIso = "2026-12-21";
  const tomorrowIso = "2026-12-22";

  const unscheduled = makeTodo({
    id: "t-unsched",
    text: "Revisar métricas do trimestre",
    due_date: null,
    due_time: null,
    done: false,
  });
  const dueToday = makeTodo({
    id: "t-today",
    text: "Enviar contrato",
    due_date: todayIso,
    due_time: "14:00",
    done: false,
  });
  const finished = makeTodo({
    id: "t-done",
    text: "Fechar folha",
    due_date: "2026-12-20",
    due_time: null,
    done: true,
  });

  assert.deepEqual(todoMoveTargets(unscheduled, todayIso), [
    "precisa",
    "feito",
  ]);
  assert.deepEqual(todoMoveTargets(dueToday, todayIso), ["afazer", "feito"]);
  assert.deepEqual(todoMoveTargets(finished, todayIso), ["precisa", "afazer"]);
  assert.equal(canDropTodo(unscheduled, "esperando", todayIso), false);
  assert.equal(canDropTodo(unscheduled, "nao", todayIso), false);
  assert.equal(canDropTodo(unscheduled, "afazer", todayIso), false);

  // afazer -> precisa agenda para hoje
  const toPrecisa = planTodoColumnTransition(unscheduled, "precisa", refDate);
  assert.ok(toPrecisa);
  assert.equal(toPrecisa.from, "afazer");
  assert.equal(toPrecisa.to, "precisa");
  assert.equal(toPrecisa.toggleDone, null);
  assert.deepEqual(toPrecisa.update, {
    id: "t-unsched",
    due_date: todayIso,
    clear_snooze: true,
  });

  // precisa -> afazer agenda para amanhã preservando estado anterior para desfazer
  const toAfazer = planTodoColumnTransition(dueToday, "afazer", refDate);
  assert.ok(toAfazer);
  assert.equal(toAfazer.toggleDone, null);
  assert.deepEqual(toAfazer.update, {
    id: "t-today",
    due_date: tomorrowIso,
    clear_snooze: true,
  });
  assert.deepEqual(toAfazer.previous, {
    done: false,
    due_date: todayIso,
    due_time: "14:00",
  });

  // ativo -> feito conclui tarefa
  const toFeito = planTodoColumnTransition(dueToday, "feito", refDate);
  assert.ok(toFeito);
  assert.equal(toFeito.toggleDone, true);
  assert.equal(toFeito.update, null);

  // feito -> precisa reabre e define hoje; feito -> afazer reabre e define amanhã
  const reopenPrecisa = planTodoColumnTransition(finished, "precisa", refDate);
  assert.ok(reopenPrecisa);
  assert.equal(reopenPrecisa.toggleDone, false);
  assert.equal(reopenPrecisa.update?.due_date, todayIso);
  const reopenAfazer = planTodoColumnTransition(finished, "afazer", refDate);
  assert.ok(reopenAfazer);
  assert.equal(reopenAfazer.toggleDone, false);
  assert.equal(reopenAfazer.update?.due_date, tomorrowIso);

  // Colunas inválidas retornam null
  assert.equal(planTodoColumnTransition(dueToday, "esperando", refDate), null);
  assert.equal(planTodoColumnTransition(dueToday, "nao", refDate), null);
  assert.equal(planTodoColumnTransition(dueToday, "precisa", refDate), null);

  // Filtro tarefas respeita origem e busca sem acento
  assert.equal(matchesTodoItem(unscheduled, "all", ""), true);
  assert.equal(matchesTodoItem(unscheduled, "tarefas", ""), true);
  assert.equal(matchesTodoItem(unscheduled, "tarefas", "metricas"), true);
  assert.equal(matchesTodoItem(unscheduled, "tarefas", "contrato"), false);
  assert.equal(matchesTodoItem(unscheduled, "whatsapp", ""), false);
  assert.equal(
    matchesTodoItem(
      makeTodo({ deleted_at: "2026-12-21T00:00:00Z" }),
      "tarefas",
      "",
    ),
    false,
  );
});

test("abaQuadro permite arrastar tarefa entre colunas válidas e no chip Mostrar concluídas, rejeitando Esperando", () => {
  setLanguage("pt-BR");
  const todayIso = "2026-12-21";
  const task = makeTodo({
    id: "t-drag",
    text: "Atualizar proposta",
    due_date: null,
  });
  const moves = [];
  const dragStates = [];

  const el = abaQuadro({
    todayIso,
    boardState: paneReady(emptyBoard()),
    tasksState: paneReady([task]),
    showDone: false,
    busy: false,
    open: () => {},
    move: () => {},
    toggleDone: () => {},
    onMoveTask: (item, to) => moves.push({ id: item.id, to }),
    onDragStateChange: (dragging) => dragStates.push(dragging),
  });

  const taskCard = findFirst(
    el,
    (n) =>
      hasClass(n, "pn-q-task-card") &&
      n.getAttribute("data-task-id") === "t-drag",
  );
  assert.ok(taskCard);
  assert.equal(taskCard.getAttribute("draggable"), "true");

  const precisaCol = findFirst(
    el,
    (n) =>
      hasClass(n, "pn-q-col") && n.getAttribute("data-column") === "precisa",
  );
  const esperandoCol = findFirst(
    el,
    (n) =>
      hasClass(n, "pn-q-col") && n.getAttribute("data-column") === "esperando",
  );
  const showDoneChip = findFirst(el, (n) => hasClass(n, "pn-chip"));
  assert.ok(precisaCol && esperandoCol && showDoneChip);

  const makeDt = () => ({
    effectAllowed: "",
    dropEffect: "",
    data: {},
    setData(k, v) {
      this.data[k] = v;
    },
  });

  // Inicia arraste da tarefa (em afazer)
  const dt1 = makeDt();
  taskCard.fire("dragstart", { target: taskCard, dataTransfer: dt1 });
  assert.equal(dragStates.at(-1), true);
  assert.equal(precisaCol.classList.contains("pn-q-drop-valid"), true);
  assert.equal(showDoneChip.classList.contains("pn-q-drop-valid"), true);
  assert.equal(esperandoCol.classList.contains("pn-q-drop-valid"), false);

  // Arrastar sobre Esperando mostra dropEffect = none e rejeita drop
  const dtBad = makeDt();
  esperandoCol.fire("dragover", { dataTransfer: dtBad });
  assert.equal(dtBad.dropEffect, "none");
  esperandoCol.fire("drop", { dataTransfer: dtBad });
  assert.equal(moves.length, 0);

  // Novo arraste sobre Precisa aceita drop
  const dtGood = makeDt();
  taskCard.fire("dragstart", { target: taskCard, dataTransfer: makeDt() });
  precisaCol.fire("dragover", { dataTransfer: dtGood });
  assert.equal(dtGood.dropEffect, "move");
  precisaCol.fire("drop", { dataTransfer: dtGood });
  assert.deepEqual(moves, [{ id: "t-drag", to: "precisa" }]);

  // Arrastar sobre o chip "Mostrar concluídas" conclui a tarefa
  const dtChip = makeDt();
  taskCard.fire("dragstart", { target: taskCard, dataTransfer: makeDt() });
  showDoneChip.fire("dragover", { dataTransfer: dtChip });
  assert.equal(dtChip.dropEffect, "move");
  showDoneChip.fire("drop", { dataTransfer: dtChip });
  assert.deepEqual(moves.at(-1), { id: "t-drag", to: "feito" });

  // Menu Mover para… também aciona onMoveTask
  const moveSelect = findFirst(taskCard, (n) => hasClass(n, "pn-q-move"));
  assert.ok(moveSelect);
  moveSelect.value = "precisa";
  moveSelect.fire("change");
  assert.deepEqual(moves.at(-1), { id: "t-drag", to: "precisa" });
});

test("executeTodoColumnTransition executa toggleDone antes de update, captura ocorrência recorrente e propaga erros", async () => {
  const refDate = new Date(2026, 11, 21, 9, 0, 0);
  const log = [];
  let nextToggleResult = { item: makeTodo(), next_occurrence: null };
  let failOn = null;
  const bridge = {
    async toggleDone(id, done) {
      log.push(["toggleDone", id, done]);
      if (failOn === "toggleDone") throw new Error("toggle_failed");
      return nextToggleResult;
    },
    async update(input) {
      log.push(["update", input]);
      if (failOn === "update") throw new Error("update_failed");
      return makeTodo();
    },
    async undoComplete(id, spawnedOccurrenceId) {
      log.push(["undoComplete", id, spawnedOccurrenceId]);
      return { item: makeTodo(), removed_occurrence: null };
    },
  };

  // 1. Movimento apenas com update (afazer -> precisa)
  const toPrecisa = planTodoColumnTransition(
    makeTodo({ id: "t-1", due_date: null }),
    "precisa",
    refDate,
  );
  assert.ok(toPrecisa);
  const r1 = await executeTodoColumnTransition(toPrecisa, bridge);
  assert.deepEqual(r1, { spawnedOccurrenceId: null });
  assert.deepEqual(log, [
    ["update", { id: "t-1", due_date: "2026-12-21", clear_snooze: true }],
  ]);

  // 2. Conclusão recorrente captura next_occurrence.id
  log.length = 0;
  nextToggleResult = {
    item: makeTodo({ id: "t-rec", done: true }),
    next_occurrence: makeTodo({ id: "t-rec-next" }),
  };
  const toFeito = planTodoColumnTransition(
    makeTodo({ id: "t-rec", due_date: "2026-12-21" }),
    "feito",
    refDate,
  );
  assert.ok(toFeito);
  const r2 = await executeTodoColumnTransition(toFeito, bridge);
  assert.deepEqual(r2, { spawnedOccurrenceId: "t-rec-next" });
  assert.deepEqual(log, [["toggleDone", "t-rec", true]]);

  // 3. Reabertura (feito -> afazer) chama toggleDone(false) antes de update e ignora next_occurrence
  log.length = 0;
  nextToggleResult = {
    item: makeTodo({ id: "t-done", done: false }),
    next_occurrence: makeTodo({ id: "should-ignore" }),
  };
  const reopen = planTodoColumnTransition(
    makeTodo({ id: "t-done", done: true, due_date: "2026-12-20" }),
    "afazer",
    refDate,
  );
  assert.ok(reopen);
  const r3 = await executeTodoColumnTransition(reopen, bridge);
  assert.deepEqual(r3, { spawnedOccurrenceId: null });
  assert.deepEqual(log, [
    ["toggleDone", "t-done", false],
    ["update", { id: "t-done", due_date: "2026-12-22", clear_snooze: true }],
  ]);

  // 4. Erro em toggleDone propaga e não chama update
  log.length = 0;
  failOn = "toggleDone";
  await assert.rejects(
    () => executeTodoColumnTransition(reopen, bridge),
    /toggle_failed/,
  );
  assert.deepEqual(log, [["toggleDone", "t-done", false]]);
});

test("undoTodoColumnTransition reverte conclusão via undoComplete e movimentos não-terminais na ordem correta", async () => {
  const log = [];
  let failUpdate = false;
  const bridge = {
    async toggleDone(id, done) {
      log.push(["toggleDone", id, done]);
      return { item: makeTodo(), next_occurrence: null };
    },
    async update(input) {
      log.push(["update", input]);
      if (failUpdate) throw new Error("undo_update_failed");
      return makeTodo();
    },
    async undoComplete(id, spawnedOccurrenceId) {
      log.push(["undoComplete", id, spawnedOccurrenceId]);
      return { item: makeTodo(), removed_occurrence: null };
    },
  };

  // 1. Rollback de conclusão (aceita diretamente formato PendingTodoMoveUndo)
  await undoTodoColumnTransition(
    {
      kind: "todo",
      taskId: "t-rec",
      title: "Recorrente",
      from: "precisa",
      to: "feito",
      previous: { done: false, due_date: "2026-12-21", due_time: "09:00" },
      spawnedOccurrenceId: "t-rec-next",
      ts: 1,
    },
    bridge,
  );
  assert.deepEqual(log, [["undoComplete", "t-rec", "t-rec-next"]]);

  // 2. Rollback não-terminal de tarefa aberta com data e hora
  log.length = 0;
  await undoTodoColumnTransition(
    {
      taskId: "t-open",
      to: "afazer",
      previous: { done: false, due_date: "2026-12-21", due_time: "14:00" },
      spawnedOccurrenceId: null,
    },
    bridge,
  );
  assert.deepEqual(log, [
    [
      "update",
      {
        id: "t-open",
        due_date: "2026-12-21",
        due_time: "14:00",
        clear_snooze: true,
      },
    ],
  ]);

  // 3. Rollback não-terminal sem due_date zera due_time
  log.length = 0;
  await undoTodoColumnTransition(
    {
      taskId: "t-nodate",
      to: "precisa",
      previous: { done: false, due_date: null, due_time: "14:00" },
      spawnedOccurrenceId: null,
    },
    bridge,
  );
  assert.deepEqual(log, [
    [
      "update",
      {
        id: "t-nodate",
        due_date: null,
        due_time: null,
        clear_snooze: true,
      },
    ],
  ]);

  // 4. Rollback de tarefa que estava concluída chama update antes de toggleDone(true)
  log.length = 0;
  await undoTodoColumnTransition(
    {
      taskId: "t-was-done",
      to: "precisa",
      previous: { done: true, due_date: "2026-12-20", due_time: null },
      spawnedOccurrenceId: null,
    },
    bridge,
  );
  assert.deepEqual(log, [
    [
      "update",
      {
        id: "t-was-done",
        due_date: "2026-12-20",
        due_time: null,
        clear_snooze: true,
      },
    ],
    ["toggleDone", "t-was-done", true],
  ]);

  // 5. Erro em update propaga e não chama toggleDone
  log.length = 0;
  failUpdate = true;
  await assert.rejects(
    () =>
      undoTodoColumnTransition(
        {
          taskId: "t-was-done",
          to: "precisa",
          previous: { done: true, due_date: "2026-12-20", due_time: null },
          spawnedOccurrenceId: null,
        },
        bridge,
      ),
    /undo_update_failed/,
  );
  assert.equal(log.length, 1);
  assert.equal(log[0][0], "update");
});
