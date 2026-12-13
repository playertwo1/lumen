import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { tick as flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();
document.addEventListener = () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "en" };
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
      text: `Linha inicial ${id}`,
    },
  ],
  summary: "",
  keyPoints: [],
  todos: [],
  comments: [],
  startLocal: "2026-12-12 10:00",
  ...overrides,
});

const mkPersona = (id, name, enabled = true) => ({
  id,
  name,
  role: "Estrategista",
  avatar: "",
  identity: "Direta",
  userProfile: "",
  rules: "",
  persona: "",
  tags: [],
  isPrimaryCompanion: id === "clara",
  enabled,
  color: "#E99A3D",
});

async function mountNotes(t, initialState, initialPersonas, handlers = {}) {
  t.mock.method(globalThis, "setInterval", () => 1);
  t.mock.method(globalThis, "clearInterval", () => {});
  const invoked = [];
  t.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd !== "plugin:event|listen") invoked.push([cmd, args]);
    if (handlers[cmd]) return handlers[cmd](args);
    if (cmd === "notes_state") return structuredClone(initialState);
    if (cmd === "personas_state") return structuredClone(initialPersonas);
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
  const clearInvoked = () => {
    invoked.length = 0;
  };
  return { page, invoked, clearInvoked };
}

test("notes-changed com ID chama notes_get uma vez, personas_state zero vezes e preserva detail de outra nota", async (t) => {
  const now = Date.now();
  const n1 = mkNote("n1", { title: "Nota selecionada", start: now });
  const n2 = mkNote("n2", { title: "Nota secundária", start: now - 5_000 });
  const updatedN2 = {
    ...n2,
    title: "Nota secundária atualizada",
    comments: [
      {
        id: "c1",
        characterId: "clara",
        characterName: "Clara",
        authorKind: "persona",
        content: "Comentário",
        createdAt: now,
      },
    ],
  };

  const { page, invoked, clearInvoked } = await mountNotes(
    t,
    { notes: [n1, n2], recording: null, working: [] },
    {
      personas: [mkPersona("clara", "Clara", true)],
      settings: { enableCharacterComment: true, maxCommentCharacters: 5 },
    },
    {
      notes_get: ({ id }) => ({
        note: id === "n2" ? structuredClone(updatedN2) : structuredClone(n1),
        recording: null,
        working: [],
      }),
    },
  );
  clearInvoked();

  const detailSheetBefore = page.querySelector(".notes-doc-sheet");
  const commentInputBefore = page.querySelector(".notes-comment-input");
  commentInputBefore.value = "rascunho não salvo";
  const sidebarItemsBefore = page.find(".hub-note-item");
  assert.equal(sidebarItemsBefore.length, 2);

  emit("notes-changed", "n2");
  await flush();

  assert.deepEqual(
    invoked.map(([cmd, args]) => [cmd, args]),
    [["notes_get", { id: "n2" }]],
    "deve chamar apenas notes_get(n2), sem notes_state nem personas_state",
  );

  // Detail pane and unsaved draft remain completely untouched.
  assert.equal(page.querySelector(".notes-doc-sheet"), detailSheetBefore);
  assert.equal(page.querySelector(".notes-comment-input"), commentInputBefore);
  assert.equal(commentInputBefore.value, "rascunho não salvo");

  // Sidebar items were patched in place (exact same DOM nodes) with updated title & comment count.
  const sidebarItemsAfter = page.find(".hub-note-item");
  assert.equal(sidebarItemsAfter[0], sidebarItemsBefore[0]);
  assert.equal(sidebarItemsAfter[1], sidebarItemsBefore[1]);
  assert.match(sidebarItemsAfter[1].textContent, /Nota secundária atualizada/);
  assert.match(sidebarItemsAfter[1].textContent, /1 coment\./);
});

test("notes-changed com string vazia dispara notes_state completo e reconcilia ambos os painéis", async (t) => {
  const now = Date.now();
  let serverState = {
    notes: [mkNote("n1", { title: "Antes da restauração", start: now })],
    recording: null,
    working: [],
  };

  const { page, invoked, clearInvoked } = await mountNotes(
    t,
    serverState,
    {
      personas: [],
      settings: { enableCharacterComment: true, maxCommentCharacters: 5 },
    },
    {
      notes_state: () => structuredClone(serverState),
    },
  );
  clearInvoked();

  serverState = {
    notes: [
      mkNote("n-restored", {
        title: "Nota restaurada do backup",
        start: now + 1000,
      }),
      mkNote("n1", { title: "Atualizada do disco", start: now }),
    ],
    recording: null,
    working: [],
  };

  emit("notes-changed", "");
  await flush();

  assert.equal(invoked.filter(([cmd]) => cmd === "notes_state").length, 1);
  assert.equal(invoked.filter(([cmd]) => cmd === "notes_get").length, 0);
  assert.equal(invoked.filter(([cmd]) => cmd === "personas_state").length, 0);

  const items = page.find(".hub-note-item");
  assert.equal(items.length, 2);
  assert.match(items[0].textContent, /Nota restaurada do backup/);
  assert.match(
    page.querySelector(".hub-note-detail").textContent,
    /Atualizada do disco/,
  );
});

test("personas-changed chama apenas personas_state sem buscar notas e preserva inputs da barra lateral", async (t) => {
  let serverPersonas = {
    personas: [mkPersona("clara", "Clara", true)],
    settings: { enableCharacterComment: true, maxCommentCharacters: 5 },
  };
  const { page, invoked, clearInvoked } = await mountNotes(
    t,
    { notes: [mkNote("n1")], recording: null, working: [] },
    serverPersonas,
    {
      personas_state: () => structuredClone(serverPersonas),
    },
  );
  clearInvoked();

  const quickText = page.querySelector(".notes-quick-text");
  quickText.focus();
  assert.equal(document.activeElement, quickText);

  serverPersonas = {
    personas: [
      mkPersona("clara", "Clara", true),
      mkPersona("leo", "Léo", true),
    ],
    settings: { enableCharacterComment: true, maxCommentCharacters: 5 },
  };
  emit("personas-changed", null);
  await flush();

  assert.deepEqual(
    invoked.map(([cmd]) => cmd),
    ["personas_state"],
  );
  assert.match(
    page.querySelector(".notes-personas-nav").textContent,
    /Personas \(2 ativas\)/,
  );
  assert.equal(page.querySelector(".notes-quick-text"), quickText);
  assert.equal(document.activeElement, quickText);
});

test("gravação ao vivo anexa novas linhas .hub-line sem substituir as existentes, preserva foco e cacheia agenda_detect", async (t) => {
  const now = Date.now();
  let liveNote = mkNote("rec-1", {
    title: "Ideia ao vivo",
    start: now,
    status: "recording",
    lines: [
      {
        id: "l1",
        speaker: "me",
        start: 1,
        end: 2,
        text: "Reunião amanhã às 10h",
      },
    ],
  });

  const detectCalls = [];
  const { page, invoked, clearInvoked } = await mountNotes(
    t,
    { notes: [liveNote], recording: "rec-1", working: [] },
    {
      personas: [],
      settings: { enableCharacterComment: true, maxCommentCharacters: 5 },
    },
    {
      notes_get: () => ({
        note: structuredClone(liveNote),
        recording: "rec-1",
        working: [],
      }),
      agenda_detect: ({ texts }) => {
        detectCalls.push(texts);
        return texts.map((txt) => /amanhã|sexta/i.test(txt));
      },
    },
  );

  // Initial render detected line l1 and rendered "Virar evento".
  assert.deepEqual(detectCalls, [["Reunião amanhã às 10h"]]);
  const initialLines = page.find(".hub-line");
  assert.equal(initialLines.length, 1);
  assert.match(initialLines[0].textContent, /Virar evento/);

  const quickText = page.querySelector(".notes-quick-text");
  const searchInput = page.querySelector(".notes-search-input");
  const docSheetBefore = page.querySelector(".notes-doc-sheet");

  // Focus quickText, emit live chunk with line l2.
  quickText.focus();
  clearInvoked();
  detectCalls.length = 0;

  liveNote = {
    ...liveNote,
    lines: [
      ...liveNote.lines,
      {
        id: "l2",
        speaker: "me",
        start: 4,
        end: 6,
        text: "Sem data nesta frase",
      },
    ],
  };
  emit("notes-changed", "rec-1");
  await flush();

  assert.equal(
    document.activeElement,
    quickText,
    "foco em quickText deve permanecer intacto",
  );
  assert.equal(page.querySelector(".notes-quick-text"), quickText);
  assert.equal(
    page.querySelector(".notes-doc-sheet"),
    docSheetBefore,
    "detail sheet não deve ser recriada",
  );
  assert.equal(invoked.filter(([cmd]) => cmd === "personas_state").length, 0);
  assert.deepEqual(
    detectCalls,
    [["Sem data nesta frase"]],
    "agenda_detect deve ser chamado só para a linha nova",
  );

  const linesAfter2 = page.find(".hub-line");
  assert.equal(linesAfter2.length, 2);
  assert.equal(
    linesAfter2[0],
    initialLines[0],
    "nó .hub-line existente não pode ser substituído",
  );
  assert.match(linesAfter2[1].textContent, /Sem data nesta frase/);

  // Focus search input, emit another chunk with line l3 (with date) and an earlier out-of-order line l1b.
  searchInput.focus();
  detectCalls.length = 0;
  liveNote = {
    ...liveNote,
    lines: [
      liveNote.lines[0],
      {
        id: "l1b",
        speaker: "me",
        start: 3,
        end: 3.5,
        text: "Detalhe intermediário",
      },
      liveNote.lines[1],
      {
        id: "l3",
        speaker: "me",
        start: 8,
        end: 9,
        text: "Call na sexta às 15h",
      },
    ],
  };
  emit("notes-changed", "rec-1");
  await flush();

  assert.equal(
    document.activeElement,
    searchInput,
    "foco em search deve permanecer intacto",
  );
  assert.equal(page.querySelector(".notes-search-input"), searchInput);
  assert.deepEqual(detectCalls, [
    ["Detalhe intermediário", "Call na sexta às 15h"],
  ]);

  const linesAfter4 = page.find(".hub-line");
  assert.equal(linesAfter4.length, 4);
  assert.equal(linesAfter4[0], initialLines[0], "l1 continua o mesmo nó DOM");
  assert.equal(
    linesAfter4[2],
    linesAfter2[1],
    "l2 continua o mesmo nó DOM mesmo com inserção anterior",
  );
  assert.match(linesAfter4[3].textContent, /Virar evento/);

  // Emitting another update with identical lines must not call agenda_detect at all.
  detectCalls.length = 0;
  emit("notes-changed", "rec-1");
  await flush();
  assert.deepEqual(detectCalls, []);
});

test("notes-changed concorrentes coalescem e resposta antiga de notes_get não sobrescreve reloadAll mais recente", async (t) => {
  const now = Date.now();
  const n1 = mkNote("n1", { title: "v0", start: now });
  const resolvers = [];
  let version = 0;
  const fullState = {
    notes: [mkNote("n1", { title: "v-full", start: now })],
    recording: null,
    working: [],
  };

  const { page, invoked, clearInvoked } = await mountNotes(
    t,
    { notes: [n1], recording: null, working: [] },
    {
      personas: [],
      settings: { enableCharacterComment: true, maxCommentCharacters: 5 },
    },
    {
      notes_get: () =>
        new Promise((resolve) => {
          const v = ++version;
          resolvers.push(() =>
            resolve({
              note: mkNote("n1", { title: `v${v}`, start: now }),
              recording: null,
              working: [],
            }),
          );
        }),
      notes_state: () => structuredClone(fullState),
    },
  );
  clearInvoked();

  // Fire 3 rapid events for n1: only 1 in-flight fetch initially, then 1 coalesced follow-up.
  emit("notes-changed", "n1");
  emit("notes-changed", "n1");
  emit("notes-changed", "n1");
  assert.equal(invoked.filter(([cmd]) => cmd === "notes_get").length, 1);

  resolvers.shift()();
  await flush();
  assert.equal(
    invoked.filter(([cmd]) => cmd === "notes_get").length,
    2,
    "deve coalescer em exatamente um follow-up",
  );

  // Now while the 2nd notes_get is still in flight, a full reload ("") arrives and completes first.
  emit("notes-changed", "");
  await flush();
  assert.match(page.querySelector(".notes-doc-title").textContent, /v-full/);

  // Resolving the stale 2nd notes_get must NOT overwrite v-full.
  resolvers.shift()();
  await flush();
  assert.match(page.querySelector(".notes-doc-title").textContent, /v-full/);
});

test("exclusão via notes_get retornando note: null remove da lista e só redesenha detail se era a nota selecionada", async (t) => {
  const now = Date.now();
  const n1 = mkNote("n1", { title: "Primeira", start: now });
  const n2 = mkNote("n2", { title: "Segunda", start: now - 1000 });

  const { page } = await mountNotes(
    t,
    { notes: [n1, n2], recording: null, working: [] },
    {
      personas: [],
      settings: { enableCharacterComment: true, maxCommentCharacters: 5 },
    },
    {
      notes_get: () => ({ note: null, recording: null, working: [] }),
    },
  );

  const sheetBefore = page.querySelector(".notes-doc-sheet");
  // Delete unselected n2 -> detail stays untouched.
  emit("notes-changed", "n2");
  await flush();
  assert.equal(page.find(".hub-note-item").length, 1);
  assert.equal(page.querySelector(".notes-doc-sheet"), sheetBefore);

  // Delete selected n1 -> detail updates to empty state.
  emit("notes-changed", "n1");
  await flush();
  assert.equal(page.find(".hub-note-item").length, 0);
  assert.notEqual(page.querySelector(".notes-doc-sheet"), sheetBefore);
});
