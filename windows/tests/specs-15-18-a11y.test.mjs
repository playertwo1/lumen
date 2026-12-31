import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

import { abaQuadro } from "../src/painel/aba-quadro.ts";

test("Spec 15/16: aba-quadro renders statusBanner on loading and binds editingTaskError to title input", () => {
  const loadingEl = abaQuadro({
    boardState: { status: "loading" },
    tasksState: { status: "ready", data: [] },
    showDone: false,
    busy: false,
    onToggleShowDone: () => {},
  });
  const statusEl = loadingEl.querySelectorAll('[role="status"]');
  assert.ok(statusEl.length >= 1, "loading state should render role=status");

  const editEl = abaQuadro({
    boardState: {
      status: "ready",
      data: {
        cards: [],
        columns: [],
        sources: [],
        brain: { available: false, reason: "" },
      },
    },
    tasksState: {
      status: "ready",
      data: [{ id: "t1", text: "Test task", done: false }],
    },
    showDone: false,
    busy: false,
    editingTaskId: "t1",
    editingTaskError: "Título obrigatório",
    onToggleShowDone: () => {},
  });
  const alertEl = editEl.querySelectorAll('[role="alert"]');
  assert.ok(alertEl.length >= 1, "editingTaskError should render role=alert");
  const invalidInput = editEl.querySelectorAll('[aria-invalid="true"]');
  assert.ok(
    invalidInput.length >= 1,
    "editingTaskError should mark title input aria-invalid=true",
  );
});
