import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { tick as flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";
import { notesForView, reviewCount } from "../src/core/flow.ts";

beforeEach(resetCalls);

const { root } = installFakeDom();
document.addEventListener = () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "en" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
Object.getPrototypeOf(root()).prepend = function (...nodes) {
  for (const node of nodes) node.parentNode = this;
  this.childNodes.unshift(...nodes);
};
const { notesPage } = await import("../src/hub/pages/notes.ts");
const originalInvoke = internals.invoke;

// Notas fictícias: nenhuma vem do AppData nem do Lúmen em execução.
const mk = (id, review, extra = {}) => ({
  id,
  title: `Nota ${id}`,
  start: Date.now() - 1000,
  status: "ready",
  speakers: [],
  lines: [{ start: 0, speaker: "me", text: "texto fictício" }],
  summary: "",
  keyPoints: [],
  todos: [],
  ...(review ? { review } : {}),
  ...extra,
});

test("Revisar mostra só pendentes, Todas esconde arquivadas e legado sem campo fica fora de Revisar", () => {
  const notes = [
    mk("a", "pending"),
    mk("b"),
    mk("c", "kept"),
    mk("d", "archived"),
  ];
  assert.equal(reviewCount(notes), 1);
  assert.deepEqual(
    notesForView(notes, "review").map((n) => n.id),
    ["a"],
  );
  assert.deepEqual(
    notesForView(notes, "all").map((n) => n.id),
    ["a", "b", "c"],
  );
  assert.deepEqual(
    notesForView(notes, "archived").map((n) => n.id),
    ["d"],
  );
});

async function openPage(t, notes, handlers = {}) {
  t.mock.method(globalThis, "setInterval", () => 1);
  t.mock.method(globalThis, "clearInterval", () => {});
  const seen = [];
  t.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "notes_list") {
      return {
        notes: notes.map((n) => ({
          id: n.id,
          title: n.title,
          start: n.start,
          startLocal: n.startLocal ?? "",
          status: n.status,
          summary: n.summary ?? null,
          keyPoints: n.keyPoints ?? [],
          todos: n.todos ?? [],
          review: n.review,
          commentCount: n.comments?.length ?? 0,
        })),
        recording: null,
        working: [],
      };
    }
    if (cmd === "notes_get") {
      return {
        note: notes.find((n) => n.id === args?.id) ?? null,
        recording: null,
        working: [],
      };
    }
    if (handlers[cmd]) {
      seen.push([cmd, args]);
      return handlers[cmd](args);
    }
    return originalInvoke(cmd, args);
  });
  const page = root();
  const ctx = {
    hero: () => root(),
    navigate: () => {},
    status: { models: { parakeet: { state: "ready" } } },
  };
  await notesPage(page, ctx);
  t.after(() => ctx.onLeave());
  const btn = (label) =>
    page.find("button").find((b) => b.textContent === label);
  return { page, seen, btn };
}

test("com pendências a página abre em Revisar (n) e sem pendências abre em Todas", async (t) => {
  const { page } = await openPage(t, [mk("a", "pending"), mk("b")]);
  assert.match(page.textContent, /Revisar \(1\)/);
  assert.match(page.textContent, /Para revisar/);
});

test("Manter chama o comando e a nota sai de Revisar; erro de gravação aparece e o estado não muda", async (t) => {
  let fail = true;
  const notes = [mk("a", "pending")];
  const { page, seen, btn } = await openPage(t, notes, {
    notes_set_review: ({ action }) => {
      if (fail) throw new Error("Não foi possível gravar (disco cheio)");
      return { ...notes[0], review: action === "keep" ? "kept" : "archived" };
    },
  });
  btn("Manter").fire("click");
  await flush();
  assert.deepEqual(seen[0], ["notes_set_review", { id: "a", action: "keep" }]);
  assert.match(page.textContent, /disco cheio/);
  assert.match(page.textContent, /Revisar \(1\)/);
  fail = false;
  btn("Manter").fire("click");
  await flush();
  assert.match(page.textContent, /Revisar \(0\)/);
});

test("Virar tarefa pede confirmação, trava o clique duplo e só chama o comando uma vez", async (t) => {
  const notes = [mk("a", "pending")];
  let release,
    calls = 0;
  const { page, seen, btn } = await openPage(t, notes, {
    notes_to_task: () => {
      calls++;
      return new Promise((r) => {
        release = () => r({ ...notes[0], review: "kept", taskId: "t1" });
      });
    },
  });
  btn("Virar tarefa…").fire("click");
  assert.equal(calls, 0, "abrir a confirmação não cria nada");
  const ok = btn("Criar tarefa");
  ok.fire("click");
  ok.fire("click");
  await flush();
  assert.equal(calls, 1);
  release();
  await flush();
  assert.match(page.textContent, /Tarefa criada a partir desta nota/);
  assert.equal(btn("Virar tarefa…"), undefined);
  assert.equal(seen.length, 1);
});

test("cancelar a confirmação não cria tarefa e a falha mantém a nota pendente com o erro visível", async (t) => {
  const notes = [mk("a", "pending")];
  const { page, seen, btn } = await openPage(t, notes, {
    notes_to_task: () => {
      throw new Error("Tarefas indisponíveis");
    },
  });
  btn("Virar tarefa…").fire("click");
  btn("Cancelar").fire("click");
  assert.equal(seen.length, 0);
  btn("Virar tarefa…").fire("click");
  btn("Criar tarefa").fire("click");
  await flush();
  assert.match(page.textContent, /Tarefas indisponíveis/);
  assert.match(page.textContent, /Revisar \(1\)/);
  assert.ok(btn("Criar tarefa"), "dá para tentar de novo");
});
