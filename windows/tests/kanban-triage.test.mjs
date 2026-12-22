// Testes unitários do controlador puro de triagem do quadro (core/kanban-triage.ts):
// foco navegável por teclado, filtragem de atalhos em campos editáveis, validação de drop
// via moveTargets, desfazer com renovação de moveToken e pausa de redesenho durante arraste.

import assert from "node:assert/strict";
import { test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

const { setLanguage } = await import("../src/i18n/i18n.ts");
const triage = await import("../src/core/kanban-triage.ts");

const makeCard = (over = {}) => ({
  id: "c-1",
  kind: "conversa",
  column: "precisa",
  title: "Carlos Lima",
  group: false,
  summary: "Resumo sintetico",
  summaryParts: [{ kind: "text", text: "Resumo sintetico" }],
  sources: [],
  draft: null,
  draftExpiresAt: null,
  receipt: null,
  lastTs: 1_700_000_000_000,
  status: "ready",
  moveToken: "tok-1",
  mail: null,
  ...over,
});

const columns = [
  { column: "precisa", cardIds: ["a1", "a2"] },
  { column: "afazer", cardIds: [] },
  { column: "esperando", cardIds: ["c1", "c2", "c3"] },
];

test("resolveNextFocus percorre cartões com j/k e pula colunas vazias com setas laterais", () => {
  assert.equal(triage.resolveNextFocus(columns, null, "down"), "a1");
  assert.equal(triage.resolveNextFocus(columns, null, "up"), "c3");
  assert.equal(triage.resolveNextFocus(columns, "a1", "down"), "a2");
  // Fim da coluna precisa passa para a primeira coluna não vazia seguinte (esperando).
  assert.equal(triage.resolveNextFocus(columns, "a2", "down"), "c1");
  assert.equal(triage.resolveNextFocus(columns, "c1", "up"), "a2");
  assert.equal(triage.resolveNextFocus(columns, "a1", "up"), "a1");
  assert.equal(triage.resolveNextFocus(columns, "c3", "down"), "c3");

  // Seta direita pula coluna vazia e mantém índice limitado ao tamanho da coluna destino.
  assert.equal(triage.resolveNextFocus(columns, "a2", "right"), "c2");
  assert.equal(triage.resolveNextFocus(columns, "c3", "left"), "a2");
  assert.equal(triage.resolveNextFocus(columns, "a1", "left"), "a1");
  assert.equal(triage.resolveNextFocus([], null, "down"), null);
});

test("resolveAfterMoveFocus mantém o foco na mesma coluna ou recua sem perder posição", () => {
  const before = [
    { column: "precisa", cardIds: ["a1", "a2"] },
    { column: "afazer", cardIds: ["b1"] },
  ];
  const afterMiddle = [
    { column: "precisa", cardIds: ["a2"] },
    { column: "afazer", cardIds: ["b1", "a1"] },
  ];
  assert.equal(triage.resolveAfterMoveFocus(before, afterMiddle, "a1"), "a2");

  const afterEmptyCol = [
    { column: "precisa", cardIds: [] },
    { column: "afazer", cardIds: ["b1"] },
  ];
  assert.equal(
    triage.resolveAfterMoveFocus(
      [
        { column: "precisa", cardIds: ["a1"] },
        { column: "afazer", cardIds: ["b1"] },
      ],
      afterEmptyCol,
      "a1",
    ),
    "b1",
  );
});

test("isEditableTarget identifica input, textarea, select e contenteditable", () => {
  assert.equal(triage.isEditableTarget({ tagName: "INPUT" }), true);
  assert.equal(triage.isEditableTarget({ tagName: "textarea" }), true);
  assert.equal(triage.isEditableTarget({ tagName: "SELECT" }), true);
  assert.equal(
    triage.isEditableTarget({ tagName: "DIV", isContentEditable: true }),
    true,
  );
  assert.equal(
    triage.isEditableTarget({
      tagName: "DIV",
      getAttribute: (k) => (k === "contenteditable" ? "true" : null),
    }),
    true,
  );
  assert.equal(triage.isEditableTarget({ tagName: "DIV" }), false);
  assert.equal(triage.isEditableTarget({ tagName: "BUTTON" }), false);
  assert.equal(triage.isEditableTarget(null), false);
});

test("canDropCard e canQuickComplete respeitam moveTargets, incluindo sessões delegadas", () => {
  const normal = makeCard({ column: "precisa" });
  assert.equal(triage.canDropCard(normal, "precisa"), false);
  assert.equal(triage.canDropCard(normal, "afazer"), true);
  assert.equal(triage.canDropCard(normal, "feito"), true);
  assert.equal(triage.canQuickComplete(normal), true);
  assert.equal(triage.canQuickComplete(makeCard({ column: "feito" })), false);
  assert.equal(triage.canQuickComplete(makeCard({ column: "nao" })), false);

  const session = makeCard({ kind: "sessao", column: "afazer" });
  assert.equal(triage.canDropCard(session, "precisa"), false);
  assert.equal(triage.canDropCard(session, "esperando"), false);
  assert.equal(triage.canDropCard(session, "feito"), true);
  assert.equal(triage.canDropCard(session, "nao"), true);
  assert.equal(triage.canQuickComplete(session), true);
});

test("resolveTriageShortcut resolve navegação, colunas 1-5, d/x, Ctrl+Z e ignora campos editáveis", () => {
  const card = makeCard({ id: "a1", column: "precisa" });
  const session = makeCard({ id: "s1", kind: "sessao", column: "afazer" });

  assert.deepEqual(
    triage.resolveTriageShortcut({
      key: "j",
      inBoardFocus: true,
      columns,
      focusedCard: card,
      hasUndo: false,
    }),
    { kind: "focus", cardId: "a2" },
  );
  assert.deepEqual(
    triage.resolveTriageShortcut({
      key: "2",
      inBoardFocus: true,
      columns,
      focusedCard: card,
      hasUndo: false,
    }),
    { kind: "move", cardId: "a1", to: "afazer" },
  );
  assert.deepEqual(
    triage.resolveTriageShortcut({
      key: "d",
      inBoardFocus: true,
      columns,
      focusedCard: card,
      hasUndo: false,
    }),
    { kind: "move", cardId: "a1", to: "feito" },
  );
  assert.deepEqual(
    triage.resolveTriageShortcut({
      key: "x",
      inBoardFocus: true,
      columns,
      focusedCard: card,
      hasUndo: false,
    }),
    { kind: "move", cardId: "a1", to: "nao" },
  );
  // Sessão delegada não pode ir para 1 (precisa) nem 3 (esperando).
  assert.equal(
    triage.resolveTriageShortcut({
      key: "1",
      inBoardFocus: true,
      columns,
      focusedCard: session,
      hasUndo: false,
    }),
    null,
  );
  assert.equal(
    triage.resolveTriageShortcut({
      key: "3",
      inBoardFocus: true,
      columns,
      focusedCard: session,
      hasUndo: false,
    }),
    null,
  );
  assert.deepEqual(
    triage.resolveTriageShortcut({
      key: "4",
      inBoardFocus: true,
      columns,
      focusedCard: session,
      hasUndo: false,
    }),
    { kind: "move", cardId: "s1", to: "feito" },
  );

  // Undo com Ctrl+Z e z quando há movimento pendente.
  assert.deepEqual(
    triage.resolveTriageShortcut({
      key: "z",
      ctrlKey: true,
      columns,
      focusedCard: card,
      hasUndo: true,
    }),
    { kind: "undo" },
  );
  assert.deepEqual(
    triage.resolveTriageShortcut({
      key: "z",
      inBoardFocus: true,
      columns,
      focusedCard: card,
      hasUndo: true,
    }),
    { kind: "undo" },
  );
  assert.equal(
    triage.resolveTriageShortcut({
      key: "z",
      ctrlKey: true,
      columns,
      focusedCard: card,
      hasUndo: false,
    }),
    null,
  );

  // Em campo editável, todos os atalhos de triagem são ignorados.
  for (const init of [
    { key: "j" },
    { key: "d" },
    { key: "1" },
    { key: "z" },
    { key: "z", ctrlKey: true },
  ]) {
    assert.equal(
      triage.resolveTriageShortcut({
        ...init,
        editable: true,
        inBoardFocus: true,
        columns,
        focusedCard: card,
        hasUndo: true,
      }),
      null,
    );
  }

  // Sem inBoardFocus (padrão false) ou com inBoardFocus: false, atalhos de caractere único são bloqueados,
  // enquanto Ctrl+Z e Cmd+Z continuam ativos.
  for (const key of ["j", "k", "z", "1", "2", "3", "4", "5", "d", "x"]) {
    assert.equal(
      triage.resolveTriageShortcut({
        key,
        columns,
        focusedCard: card,
        hasUndo: true,
      }),
      null,
      `key ${key} must fail closed when inBoardFocus is omitted`,
    );
    assert.equal(
      triage.resolveTriageShortcut({
        key,
        inBoardFocus: false,
        columns,
        focusedCard: card,
        hasUndo: true,
      }),
      null,
      `key ${key} must be ignored when inBoardFocus is false`,
    );
  }
  assert.deepEqual(
    triage.resolveTriageShortcut({
      key: "z",
      ctrlKey: true,
      inBoardFocus: false,
      columns,
      focusedCard: card,
      hasUndo: true,
    }),
    { kind: "undo" },
  );
  assert.deepEqual(
    triage.resolveTriageShortcut({
      key: "z",
      metaKey: true,
      inBoardFocus: false,
      columns,
      focusedCard: card,
      hasUndo: true,
    }),
    { kind: "undo" },
  );
});

test("resolveUndoMove usa o moveToken renovado do último KanbanBoard e textos saem em pt-BR", () => {
  const before = makeCard({
    id: "c-1",
    column: "precisa",
    moveToken: "tok-old",
  });
  const undo = triage.recordMoveUndo(before, "feito", 12345);
  const refreshedBoard = {
    available: true,
    brain: "ok",
    cards: [makeCard({ id: "c-1", column: "feito", moveToken: "tok-fresh" })],
  };

  const resolved = triage.resolveUndoMove(undo, refreshedBoard);
  assert.ok(resolved);
  assert.equal(resolved.to, "precisa");
  assert.equal(resolved.card.moveToken, "tok-fresh");

  // Se o cartão já voltou para a coluna original, não há o que desfazer.
  assert.equal(
    triage.resolveUndoMove(undo, {
      available: true,
      brain: "ok",
      cards: [makeCard({ id: "c-1", column: "precisa", moveToken: "tok-3" })],
    }),
    null,
  );

  setLanguage("pt-BR");
  try {
    assert.equal(
      triage.movedBannerText("Carlos Lima", "feito"),
      'Movido "Carlos Lima" para Feito',
    );
    assert.equal(
      triage.undoneBannerText("Carlos Lima", "precisa"),
      '"Carlos Lima" voltou para Precisa de você',
    );
  } finally {
    setLanguage("en");
  }
});

test("createKanbanTriageController pausa redesenho durante arraste e libera no dragend", () => {
  const ctrl = triage.createKanbanTriageController();
  assert.equal(ctrl.requestRefresh(), true);
  ctrl.startDrag("c-1");
  assert.equal(ctrl.isDragging, true);
  assert.equal(ctrl.requestRefresh(), false);
  assert.equal(ctrl.hasPendingRefresh, true);
  assert.deepEqual(ctrl.endDrag(), { shouldFlushRefresh: true });
  assert.equal(ctrl.isDragging, false);
  assert.equal(ctrl.hasPendingRefresh, false);
  assert.equal(ctrl.requestRefresh(), true);
});

test("resolveTriageShortcut navega cartões mistos (tarefas + conversas) e valida atalhos 1/2/4/d para tarefas", () => {
  const mixedColumns = [
    { column: "precisa", cardIds: [triage.todoTriageId("t1"), "c1"] },
    { column: "afazer", cardIds: [triage.todoTriageId("t2")] },
    { column: "esperando", cardIds: ["c2"] },
  ];
  const todayIso = "2026-12-21";
  const todoInPrecisa = {
    id: triage.todoTriageId("t1"),
    item: { done: false, due_date: todayIso },
    todayIso,
  };
  const todoInAfazer = {
    id: triage.todoTriageId("t2"),
    item: { done: false, due_date: null },
    todayIso,
  };

  assert.equal(triage.parseTodoTriageId(triage.todoTriageId("t1")), "t1");
  assert.equal(triage.parseTodoTriageId("c1"), null);

  // Navegação j/k/setas percorre tarefas e conversas na ordem das colunas.
  assert.deepEqual(
    triage.resolveTriageShortcut({
      key: "j",
      inBoardFocus: true,
      columns: mixedColumns,
      focusedCard: null,
      focusedTodo: todoInPrecisa,
      hasUndo: false,
    }),
    { kind: "focus", cardId: "c1" },
  );
  assert.deepEqual(
    triage.resolveTriageShortcut({
      key: "ArrowRight",
      inBoardFocus: true,
      columns: mixedColumns,
      focusedCard: null,
      focusedTodo: todoInPrecisa,
      hasUndo: false,
    }),
    { kind: "focus", cardId: triage.todoTriageId("t2") },
  );

  // Atalhos válidos: 2 -> afazer, 4/d -> feito; 1 -> precisa a partir de afazer.
  assert.deepEqual(
    triage.resolveTriageShortcut({
      key: "2",
      inBoardFocus: true,
      columns: mixedColumns,
      focusedCard: null,
      focusedTodo: todoInPrecisa,
      hasUndo: false,
    }),
    { kind: "move", cardId: triage.todoTriageId("t1"), to: "afazer" },
  );
  assert.deepEqual(
    triage.resolveTriageShortcut({
      key: "d",
      inBoardFocus: true,
      columns: mixedColumns,
      focusedCard: null,
      focusedTodo: todoInPrecisa,
      hasUndo: false,
    }),
    { kind: "move", cardId: triage.todoTriageId("t1"), to: "feito" },
  );
  assert.deepEqual(
    triage.resolveTriageShortcut({
      key: "1",
      inBoardFocus: true,
      columns: mixedColumns,
      focusedCard: null,
      focusedTodo: todoInAfazer,
      hasUndo: false,
    }),
    { kind: "move", cardId: triage.todoTriageId("t2"), to: "precisa" },
  );

  // Atalhos bloqueados para tarefas: 3 (esperando), 5 (nao), x (nao), e coluna atual.
  for (const key of ["1", "3", "5", "x"]) {
    assert.equal(
      triage.resolveTriageShortcut({
        key,
        inBoardFocus: true,
        columns: mixedColumns,
        focusedCard: null,
        focusedTodo: todoInPrecisa,
        hasUndo: false,
      }),
      null,
      `key ${key} should be rejected for a task in precisa`,
    );
  }

  // Campos editáveis bloqueiam todos os atalhos mesmo com tarefa focada.
  assert.equal(
    triage.resolveTriageShortcut({
      key: "d",
      editable: true,
      inBoardFocus: true,
      columns: mixedColumns,
      focusedCard: null,
      focusedTodo: todoInPrecisa,
      hasUndo: true,
    }),
    null,
  );

  // recordTodoMoveUndo produz entrada de desfazer de tarefa e resolveUndoMove ignora entradas de tarefa.
  const todoUndo = triage.recordTodoMoveUndo(
    { id: "t1", text: "Revisar contrato" },
    {
      taskId: "t1",
      from: "precisa",
      to: "feito",
      toggleDone: true,
      update: null,
      previous: { done: false, due_date: todayIso, due_time: "10:00" },
    },
    "t1-next",
    999,
  );
  assert.equal(todoUndo.kind, "todo");
  assert.equal(todoUndo.spawnedOccurrenceId, "t1-next");
  assert.equal(
    triage.resolveUndoMove(todoUndo, {
      available: true,
      brain: "ok",
      cards: [],
    }),
    null,
  );
});
