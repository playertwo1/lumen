import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { tick as flush, waitFor } from "./helpers.mjs";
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
  commentCount: n.comments?.length ?? 0,
});

const toNotesList = (state) => ({
  notes: state.notes.map(toSummary),
  recording: state.recording,
  working: state.working,
});

async function mountNotes(t, initialState, initialPersonas, handlers = {}) {
  t.mock.method(globalThis, "setInterval", () => 1);
  t.mock.method(globalThis, "clearInterval", () => {});
  const invoked = [];
  t.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd !== "plugin:event|listen") invoked.push([cmd, args]);
    if (handlers[cmd]) return handlers[cmd](args);
    if (cmd === "notes_list") return structuredClone(toNotesList(initialState));
    if (cmd === "notes_get") {
      const note = initialState.notes.find((n) => n.id === args?.id) ?? null;
      return {
        note: note ? structuredClone(note) : null,
        recording: initialState.recording,
        working: [...initialState.working],
      };
    }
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

test("notes-changed com string vazia dispara notes_list + notes_get sem notes_state e reconcilia ambos os painéis", async (t) => {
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
      notes_list: () => structuredClone(toNotesList(serverState)),
      notes_get: ({ id }) => ({
        note: structuredClone(
          serverState.notes.find((n) => n.id === id) ?? null,
        ),
        recording: serverState.recording,
        working: [...serverState.working],
      }),
    },
  );
  assert.equal(
    invoked.filter(([cmd]) => cmd === "notes_list").length,
    1,
    "montagem inicial deve chamar notes_list uma vez",
  );
  assert.equal(
    invoked.filter(([cmd]) => cmd === "notes_get").length,
    1,
    "montagem inicial deve chamar notes_get uma vez para a nota selecionada",
  );
  assert.equal(
    invoked.filter(([cmd]) => cmd === "notes_state").length,
    0,
    "montagem inicial não deve chamar notes_state quando busca está vazia",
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

  assert.equal(invoked.filter(([cmd]) => cmd === "notes_list").length, 1);
  assert.equal(invoked.filter(([cmd]) => cmd === "notes_get").length, 1);
  assert.equal(invoked.filter(([cmd]) => cmd === "notes_state").length, 0);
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

  let mounted = false;
  const { page, invoked, clearInvoked } = await mountNotes(
    t,
    { notes: [n1], recording: null, working: [] },
    {
      personas: [],
      settings: { enableCharacterComment: true, maxCommentCharacters: 5 },
    },
    {
      notes_list: () =>
        structuredClone(
          toNotesList(
            mounted ? fullState : { notes: [n1], recording: null, working: [] },
          ),
        ),
      notes_get: () => {
        if (!mounted) {
          mounted = true;
          return {
            note: structuredClone(n1),
            recording: null,
            working: [],
          };
        }
        if (version >= 2) {
          return {
            note: structuredClone(fullState.notes[0]),
            recording: null,
            working: [],
          };
        }
        return new Promise((resolve) => {
          const v = ++version;
          resolvers.push(() =>
            resolve({
              note: mkNote("n1", { title: `v${v}`, start: now }),
              recording: null,
              working: [],
            }),
          );
        });
      },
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

  let mountDone = false;
  const { page } = await mountNotes(
    t,
    { notes: [n1, n2], recording: null, working: [] },
    {
      personas: [],
      settings: { enableCharacterComment: true, maxCommentCharacters: 5 },
    },
    {
      notes_get: ({ id }) => {
        if (!mountDone) {
          mountDone = true;
          return {
            note: structuredClone(id === "n1" ? n1 : n2),
            recording: null,
            working: [],
          };
        }
        return { note: null, recording: null, working: [] };
      },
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

test("clicar em nota não carregada busca notes_get uma única vez e cliques rápidos ignoram resposta antiga", async (t) => {
  const now = Date.now();
  const n1 = mkNote("n1", { title: "Primeira", start: now });
  const n2 = mkNote("n2", { title: "Segunda", start: now - 1000 });
  const n3 = mkNote("n3", { title: "Terceira", start: now - 2000 });
  const pending = new Map();

  const { page, invoked, clearInvoked } = await mountNotes(
    t,
    { notes: [n1, n2, n3], recording: null, working: [] },
    {
      personas: [],
      settings: { enableCharacterComment: true, maxCommentCharacters: 5 },
    },
    {
      notes_get: ({ id }) => {
        if (id === "n1") {
          return { note: structuredClone(n1), recording: null, working: [] };
        }
        return new Promise((resolve) => {
          pending.set(id, () =>
            resolve({
              note: structuredClone(id === "n2" ? n2 : n3),
              recording: null,
              working: [],
            }),
          );
        });
      },
    },
  );
  clearInvoked();

  const items = page.find(".hub-note-item");
  assert.equal(items.length, 3);

  // Rapidly click n2 then n3 before n2 resolves.
  items[1].fire("click");
  items[2].fire("click");
  assert.deepEqual(
    invoked.filter(([cmd]) => cmd === "notes_get"),
    [
      ["notes_get", { id: "n2" }],
      ["notes_get", { id: "n3" }],
    ],
  );

  // Resolve n3 first, then resolve stale n2: detail must stay on n3.
  pending.get("n3")();
  await flush();
  assert.match(page.querySelector(".notes-doc-title").textContent, /Terceira/);

  pending.get("n2")();
  await flush();
  assert.match(page.querySelector(".notes-doc-title").textContent, /Terceira/);

  // Clicking n3 again uses the cache with zero extra notes_get calls.
  clearInvoked();
  items[2].fire("click");
  await flush();
  assert.equal(invoked.filter(([cmd]) => cmd === "notes_get").length, 0);
});

test("busca não vazia hidrata fullNotes via notes_state uma vez e encontra texto na transcrição", async (t) => {
  const now = Date.now();
  const n1 = mkNote("n1", { title: "Reunião semanal", start: now });
  const n2 = mkNote("n2", {
    title: "Ideia solta",
    start: now - 1000,
    lines: [
      {
        id: "n2-l1",
        speaker: "me",
        start: 0,
        end: 2,
        text: "Palavra secreta quântica na transcrição",
      },
    ],
  });

  const { page, invoked, clearInvoked } = await mountNotes(
    t,
    { notes: [n1, n2], recording: null, working: [] },
    {
      personas: [],
      settings: { enableCharacterComment: true, maxCommentCharacters: 5 },
    },
  );
  assert.equal(invoked.filter(([cmd]) => cmd === "notes_state").length, 0);
  clearInvoked();

  const searchInput = page.querySelector(".notes-search-input");
  searchInput.value = "quantica";
  searchInput.fire("input");
  await waitFor(
    () =>
      invoked.filter(([cmd]) => cmd === "notes_state").length === 1 &&
      page.find(".hub-note-item").length === 1,
  );
  await flush();

  assert.equal(invoked.filter(([cmd]) => cmd === "notes_state").length, 1);
  const items = page.find(".hub-note-item");
  assert.equal(items.length, 1);
  assert.match(items[0].textContent, /Ideia solta/);

  // Subsequent searches reuse hydrated cache without calling notes_state again.
  const searchesBefore = invoked.filter(
    ([cmd]) => cmd === "notes_search",
  ).length;
  searchInput.value = "secreta";
  searchInput.fire("input");
  await waitFor(
    () =>
      invoked.filter(([cmd]) => cmd === "notes_search").length > searchesBefore,
  );
  await flush();
  assert.equal(invoked.filter(([cmd]) => cmd === "notes_state").length, 1);
});

test("lista vazia de notes_list pula notes_get e renderiza estado vazio", async (t) => {
  const { page, invoked } = await mountNotes(
    t,
    { notes: [], recording: null, working: [] },
    {
      personas: [],
      settings: { enableCharacterComment: true, maxCommentCharacters: 5 },
    },
  );
  assert.equal(invoked.filter(([cmd]) => cmd === "notes_list").length, 1);
  assert.equal(invoked.filter(([cmd]) => cmd === "notes_get").length, 0);
  assert.equal(invoked.filter(([cmd]) => cmd === "notes_state").length, 0);
  assert.ok(page.find(".hub-state-empty").length >= 1);
});
