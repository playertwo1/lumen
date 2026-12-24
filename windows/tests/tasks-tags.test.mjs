// Inline hashtag model, normalization, searchTodos, and Command Palette tag indexing tests.
// Synthetic task data only.

import assert from "node:assert/strict";
import test from "node:test";
import {
  buildUnambiguousConfirmInput,
  collectTagCounts,
  extractInlineTags,
  normalizeTags,
  searchTodos,
} from "../src/core/tasks.ts";
import { createCommandIndex } from "../src/hub/command-index.ts";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

function makeTask(id, text, tags = undefined) {
  return {
    id,
    text,
    due: "Hoje",
    due_date: "2026-12-24",
    due_time: null,
    time_zone: "America/Sao_Paulo",
    alert_minutes: 20,
    priority: "normal",
    tags,
    subtasks: [],
    recurrence: null,
    series_id: null,
    done: false,
    created_at: "2026-12-24T10:00:00Z",
    done_at: null,
    snoozed_until: null,
    version: 1,
    deleted_at: null,
  };
}

test("normalizeTags trims, strips #, lowercases, deduplicates, and caps at 8", () => {
  assert.deepEqual(
    normalizeTags([
      "  #Trabalho ",
      "trabalho",
      "#CLIENTE",
      "",
      "duas palavras",
      "#a",
      "#b",
      "#c",
      "#d",
      "#e",
      "#f",
      "#g",
    ]),
    ["trabalho", "cliente", "a", "b", "c", "d", "e", "f"],
  );
  assert.deepEqual(normalizeTags(undefined), []);
  assert.deepEqual(normalizeTags(null), []);
});

test("extractInlineTags extracts #tags and strips them from task title", () => {
  const res = extractInlineTags("Revisar proposta hoje #Trabalho #cliente,");
  assert.equal(res.text, "Revisar proposta hoje");
  assert.deepEqual(res.tags, ["trabalho", "cliente"]);
});

test("buildUnambiguousConfirmInput forwards normalized proposal tags", () => {
  const input = buildUnambiguousConfirmInput({
    title: "Enviar contrato",
    date_state: "explicit",
    due_date: "2026-12-24",
    time_state: "unspecified",
    due_time: null,
    priority: "normal",
    tags: ["#Financeiro", "cliente"],
  });
  assert.deepEqual(input.tags, ["financeiro", "cliente"]);
});

test("searchTodos matches tasks by tag name and #tag even when absent from text", () => {
  const items = [
    makeTask("t1", "Revisar proposta", ["trabalho", "cliente"]),
    makeTask("t2", "Pagar boleto", ["financeiro"]),
    makeTask("t3", "Comprar café"),
  ];
  assert.deepEqual(
    searchTodos(items, "financeiro").map((i) => i.id),
    ["t2"],
  );
  assert.deepEqual(
    searchTodos(items, "#trabalho").map((i) => i.id),
    ["t1"],
  );
  assert.deepEqual(collectTagCounts(items), [
    { tag: "cliente", count: 1 },
    { tag: "financeiro", count: 1 },
    { tag: "trabalho", count: 1 },
  ]);
});

test("CommandIndex matches tasks by tag name and #tag", async () => {
  const index = createCommandIndex({
    getPages: () => [],
    getPageTitle: (p) => p,
    getPageIcon: () => "check",
    getVisiblePages: () => new Set(["tasks"]),
    getPlatform: () => "windows",
    getDictationEnabled: () => false,
    loadLocalData: async () => ({
      tasks: [makeTask("t-fin", "Conferir fatura mensal", ["financeiro"])],
      notes: [],
      snippets: [],
      words: [],
      replacements: [],
    }),
  });
  await index.ensureLoaded();

  const byTag = index.query("financeiro", "all").flatMap((g) => g.items);
  assert.ok(byTag.some((i) => i.id === "task.t-fin"));

  const byHash = index.query("#financeiro", "all").flatMap((g) => g.items);
  assert.ok(byHash.some((i) => i.id === "task.t-fin"));
});
