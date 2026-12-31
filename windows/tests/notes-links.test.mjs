import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { tick as flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();
document.addEventListener = () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { notesPage } = await import("../src/hub/pages/notes.ts");
const originalInvoke = internals.invoke;

const mkNote = (id, overrides = {}) => ({
  id,
  title: `Nota ${id}`,
  titleEdited: false,
  start: Date.now() - 10_000,
  status: "ready",
  speakers: [{ id: "me", name: "Eu", color: 0, isMe: true }],
  lines: [
    {
      id: `${id}-l1`,
      speaker: "me",
      start: 0,
      end: 1,
      text: `Conteúdo ${id}`,
    },
  ],
  summary: `Resumo ${id}`,
  keyPoints: [],
  todos: [],
  comments: [],
  startLocal: "2026-12-15 14:30",
  review: "kept",
  origin: "meeting",
  linkedNoteIds: [],
  ...overrides,
});

const toSummary = (n) => ({
  id: n.id,
  title: n.title,
  start: n.start,
  startLocal: n.startLocal ?? "",
  status: n.status,
  summary: n.summary ?? null,
  keyPoints: n.keyPoints ?? [],
  todos: n.todos ?? [],
  review: n.review,
  origin: n.origin ?? null,
  commentCount: n.comments?.length ?? 0,
  deletedAt: n.deletedAt ?? null,
});

function buildSnapshot(notes, id) {
  const note = notes.find((n) => n.id === id) ?? null;
  if (!note) {
    return {
      note: null,
      recording: null,
      working: [],
      linkedNotes: [],
      backlinks: [],
    };
  }
  const linkedNotes = (note.linkedNoteIds ?? []).map((targetId) => {
    const target = notes.find((n) => n.id === targetId);
    if (!target) {
      return {
        id: targetId,
        title: "",
        startLocal: "",
        review: "none",
        origin: null,
        missing: true,
      };
    }
    return {
      id: target.id,
      title: target.title,
      startLocal: target.startLocal ?? "",
      review: target.review ?? "none",
      origin: target.origin ?? null,
      missing: false,
    };
  });
  const backlinks = notes
    .filter((n) => n.id !== id && (n.linkedNoteIds ?? []).includes(id))
    .map((n) => ({
      id: n.id,
      title: n.title,
      startLocal: n.startLocal ?? "",
      review: n.review ?? "none",
      origin: n.origin ?? null,
      missing: false,
    }));
  return {
    note: structuredClone(note),
    recording: null,
    working: [],
    linkedNotes,
    backlinks,
  };
}

async function mountWithNotes(t, notesRef) {
  t.mock.method(globalThis, "setInterval", () => 1);
  t.mock.method(globalThis, "clearInterval", () => {});
  const invoked = [];
  t.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd !== "plugin:event|listen") invoked.push([cmd, args]);
    if (cmd === "notes_list") {
      return {
        notes: notesRef.map(toSummary),
        recording: null,
        working: [],
      };
    }
    if (cmd === "notes_get") {
      return buildSnapshot(notesRef, args.id);
    }
    if (cmd === "notes_link") {
      const src = notesRef.find((n) => n.id === args.sourceId);
      if (!src) throw new Error("Nota não encontrada.");
      if (args.sourceId === args.targetId) {
        throw new Error("Não é possível vincular uma nota a ela mesma.");
      }
      if (!notesRef.some((n) => n.id === args.targetId)) {
        throw new Error("Nota de destino não encontrada.");
      }
      src.linkedNoteIds ??= [];
      if (!src.linkedNoteIds.includes(args.targetId)) {
        src.linkedNoteIds.push(args.targetId);
      }
      return structuredClone(src);
    }
    if (cmd === "notes_unlink") {
      const src = notesRef.find((n) => n.id === args.sourceId);
      if (!src) throw new Error("Nota não encontrada.");
      src.linkedNoteIds = (src.linkedNoteIds ?? []).filter(
        (id) => id !== args.targetId,
      );
      return structuredClone(src);
    }
    if (cmd === "personas_state") {
      return {
        personas: [],
        settings: { enableCharacterComment: false, maxCommentCharacters: 15 },
      };
    }
    if (cmd === "notes_templates_list") return [];
    if (cmd === "agenda_detect") return (args.texts ?? []).map(() => false);
    return originalInvoke(cmd, args);
  });

  const page = root();
  const ctx = {
    hero: () => root(),
    navigate: () => {},
    status: { models: { whisper: { state: "ready" }, whisperMb: 1066 } },
  };
  await notesPage(page, ctx);
  t.after(() => ctx.onLeave());
  await flush();
  return { page, invoked };
}

const click = (el) => {
  assert.ok(el, "elemento clicável deve existir");
  el.fire("click");
};

test("renderiza Conexões (Relacionadas e Referenciada em), filtra com foldSearch, vincula e desvincula", async (t) => {
  const now = Date.now();
  const notes = [
    mkNote("n1", {
      title: "Planejamento Q4",
      start: now,
      linkedNoteIds: ["n2"],
    }),
    mkNote("n2", {
      title: "Ideia: modo offline",
      start: now - 5_000,
      startLocal: "2026-12-12 10:00",
    }),
    mkNote("n3", {
      title: "Revisão de Áudio",
      start: now - 10_000,
      startLocal: "2026-12-10 09:00",
      linkedNoteIds: ["n1"],
    }),
  ];

  const { page, invoked } = await mountWithNotes(t, notes);

  const connections = page.querySelector(".notes-connections");
  assert.ok(connections, "deve renderizar seção Conexões dentro da folha");
  assert.match(connections.textContent, /Relacionadas \(1\)/);
  assert.match(connections.textContent, /Referenciada em \(1\)/);
  assert.match(connections.textContent, /Ideia: modo offline/);
  assert.match(connections.textContent, /Revisão de Áudio/);

  // Abrir seletor "Vincular nota"
  const trigger = page.querySelector(".notes-link-trigger");
  click(trigger);
  await flush();

  const search = page.querySelector(".notes-link-search");
  assert.ok(search, "deve abrir campo de busca inline");

  // Exclui nota atual (n1) e já vinculada (n2), deixando apenas n3
  let candidates = page.find(".notes-link-candidate");
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].getAttribute("data-link-candidate-id"), "n3");

  // Filtro insensível a acentos e caixa (foldSearch)
  search.value = "revisao audio";
  search.fire("input");
  candidates = page.find(".notes-link-candidate");
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].getAttribute("data-link-candidate-id"), "n3");

  // Vincular n3
  click(candidates[0]);
  await flush();

  assert.ok(
    invoked.some(
      ([cmd, args]) =>
        cmd === "notes_link" &&
        args.sourceId === "n1" &&
        args.targetId === "n3",
    ),
    "deve invocar notes_link(n1, n3)",
  );
  assert.match(
    page.querySelector(".notes-connections").textContent,
    /Relacionadas \(2\)/,
  );

  // Desvincular n2
  const n2Row = page
    .find(".notes-link-row")
    .find((el) => el.getAttribute("data-linked-id") === "n2");
  assert.ok(n2Row);
  click(n2Row.querySelector(".notes-unlink-btn"));
  await flush();

  assert.ok(
    invoked.some(
      ([cmd, args]) =>
        cmd === "notes_unlink" &&
        args.sourceId === "n1" &&
        args.targetId === "n2",
    ),
    "deve invocar notes_unlink(n1, n2)",
  );
  assert.match(
    page.querySelector(".notes-connections").textContent,
    /Relacionadas \(1\)/,
  );
});

test("clicar em nota arquivada ou backlink carrega a nota diretamente via loadSelectedNote", async (t) => {
  const now = Date.now();
  const notes = [
    mkNote("n1", {
      title: "Nota ativa",
      start: now,
      linkedNoteIds: ["n-arch"],
    }),
    mkNote("n-arch", {
      title: "Checklist firmware v2",
      start: now - 20_000,
      startLocal: "2026-12-04 11:00",
      review: "archived",
    }),
  ];

  const { page, invoked } = await mountWithNotes(t, notes);

  const archRow = page
    .find(".notes-link-row")
    .find((el) => el.getAttribute("data-linked-id") === "n-arch");
  assert.ok(archRow);
  assert.match(archRow.textContent, /Arquivada/);

  // Clicar abre diretamente a nota arquivada
  click(archRow.querySelector(".notes-link-open"));
  await flush();

  assert.ok(
    invoked.some(([cmd, args]) => cmd === "notes_get" && args.id === "n-arch"),
    "deve carregar a nota arquivada via notes_get",
  );
  assert.equal(
    page.querySelector(".notes-doc-title")?.textContent,
    "Checklist firmware v2",
  );
  assert.match(
    page.querySelector(".notes-connections").textContent,
    /Referenciada em \(1\)/,
  );

  // Clicar no backlink volta para n1
  const backlinkBtn = page.querySelector(".notes-backlink-btn");
  click(backlinkBtn);
  await flush();
  assert.equal(
    page.querySelector(".notes-doc-title")?.textContent,
    "Nota ativa",
  );
});

test("excluir nota de destino exibe Nota removida com botão Desvincular funcional", async (t) => {
  const now = Date.now();
  const notes = [
    mkNote("n1", {
      title: "Nota principal",
      start: now,
      linkedNoteIds: ["n-gone"],
    }),
    mkNote("n-gone", {
      title: "Nota temporária",
      start: now - 5_000,
    }),
  ];

  const { page } = await mountWithNotes(t, notes);
  assert.match(
    page.querySelector(".notes-connections").textContent,
    /Nota temporária/,
  );

  // Simula exclusão da nota de destino e evento notes-changed
  notes.splice(1, 1);
  emit("notes-changed", "n-gone");
  await flush();

  const missingRow = page
    .find(".notes-link-row")
    .find((el) => el.getAttribute("data-linked-id") === "n-gone");
  assert.ok(missingRow);
  assert.match(missingRow.textContent, /Nota removida/);

  // Um clique em Desvincular limpa o link quebrado
  click(missingRow.querySelector(".notes-unlink-btn"));
  await flush();

  assert.match(
    page.querySelector(".notes-connections").textContent,
    /Relacionadas \(0\)/,
  );
  assert.doesNotMatch(
    page.querySelector(".notes-connections").textContent,
    /Nota removida/,
  );
});

test("seletor Vincular nota exclui notas na Lixeira da lista de candidatos", async (t) => {
  const now = Date.now();
  const notes = [
    mkNote("n-active-1", { title: "Nota ativa principal", start: now }),
    mkNote("n-active-2", { title: "Nota ativa elegível", start: now - 5_000 }),
    mkNote("n-trashed-1", {
      title: "Nota excluída na Lixeira",
      start: now - 10_000,
      deletedAt: now - 2_000,
    }),
  ];

  const { page } = await mountWithNotes(t, notes);
  const trigger = page.querySelector(".notes-link-trigger");
  click(trigger);
  await flush();

  const candidateIds = page
    .find(".notes-link-candidate")
    .map((el) => el.getAttribute("data-link-candidate-id"));
  assert.deepEqual(candidateIds, ["n-active-2"]);
  assert.doesNotMatch(page.textContent, /Nota excluída na Lixeira/);
});
