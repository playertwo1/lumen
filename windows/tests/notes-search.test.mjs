import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { tick as flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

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
  start: 1_766_200_000_000,
  status: "ready",
  speakers: [{ id: "me", name: "Eu", color: 0, isMe: true }],
  lines: [
    {
      id: `${id}-l1`,
      speaker: "me",
      start: 0,
      end: 2,
      text: `Fala inicial de ${id}`,
    },
    {
      id: `${id}-l2`,
      speaker: "me",
      start: 5,
      end: 8,
      text: `Trecho detalhado de ${id}`,
    },
  ],
  summary: `Resumo ${id}`,
  keyPoints: [],
  todos: [],
  comments: [],
  startLocal: "2026-12-20 10:00",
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
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitDebounce(ms = 200) {
  await new Promise((r) => setTimeout(r, ms));
  await flush();
}

async function mountNotes(t, notesRef, searchHandler) {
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
      const found = notesRef.find((n) => n.id === args.id) ?? null;
      return {
        note: found ? structuredClone(found) : null,
        recording: null,
        working: [],
        linkedNotes: [],
        backlinks: [],
      };
    }
    if (cmd === "notes_search") {
      return searchHandler(args.input);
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

test("busca vazia não chama notes_search e exibe a lista normal", async (t) => {
  const notes = [
    mkNote("n1", { title: "Reunião semanal", start: 2000 }),
    mkNote("n2", { title: "Ideia rápida", origin: "voice", start: 1000 }),
  ];
  const { page, invoked } = await mountNotes(t, notes, () => []);

  assert.equal(
    invoked.filter(([cmd]) => cmd === "notes_search").length,
    0,
    "não deve chamar notes_search com busca vazia e filtros padrão",
  );
  const items = page.find(".hub-note-item");
  assert.equal(items.length, 2);
  assert.ok(page.querySelector(".notes-filter-origin"));
  assert.ok(page.querySelector(".notes-filter-date"));
});

test("estado vazio sem conteúdo inventado e botão Limpar filtros restaura lista", async (t) => {
  const notes = [
    mkNote("n1", { title: "Reunião de produto", origin: "meeting" }),
  ];
  const { page } = await mountNotes(t, notes, () => []);

  const search = page.querySelector(".notes-search-input");
  const origin = page.querySelector(".notes-filter-origin");
  const date = page.querySelector(".notes-filter-date");

  search.value = "inexistente";
  search.fire("input");
  origin.value = "idea";
  origin.fire("change");
  date.value = "2026-12-20";
  date.fire("change");
  await flush();

  const itemsEmpty = page.find(".hub-note-item");
  assert.equal(itemsEmpty.length, 0);
  const listText = page.querySelector(".notes-items").textContent;
  assert.match(listText, /Nenhuma anotação encontrada/);
  assert.doesNotMatch(listText, /Reunião de produto/);

  const clearBtn = page
    .querySelector(".notes-items")
    .find("button")
    .find((b) => b.textContent === "Limpar filtros");
  assert.ok(clearBtn, "deve exibir botão Limpar filtros");
  clearBtn.fire("click");
  await flush();

  assert.equal(search.value, "");
  assert.equal(origin.value, "all");
  assert.equal(date.value, "");
  assert.equal(page.find(".hub-note-item").length, 1);
});

test("filtros combinados enviam view + origin + date + query para notes_search", async (t) => {
  const notes = [
    mkNote("i1", {
      title: "Ideia revisada",
      origin: "voice",
      review: "pending",
      startLocal: "2026-12-21 09:00",
    }),
  ];
  const calls = [];
  const { page } = await mountNotes(t, notes, (input) => {
    calls.push(input);
    return [
      {
        id: "i1",
        title: "Ideia revisada",
        start: notes[0].start,
        startLocal: "2026-12-21 09:00",
        status: "ready",
        review: "pending",
        origin: "voice",
        matchedField: "title",
        lineId: null,
        snippet: "Ideia revisada",
        highlights: [[0, 5]],
        score: 90,
      },
    ];
  });

  const origin = page.querySelector(".notes-filter-origin");
  const date = page.querySelector(".notes-filter-date");
  const search = page.querySelector(".notes-search-input");

  origin.value = "idea";
  origin.fire("change");
  date.value = "2026-12-21";
  date.fire("change");
  search.value = "ideia";
  search.fire("input");
  await waitDebounce();

  const last = calls.at(-1);
  assert.ok(last, "deve ter chamado notes_search");
  assert.equal(last.view, "review");
  assert.equal(last.origin, "idea");
  assert.equal(last.date, "2026-12-21");
  assert.equal(last.query, "ideia");

  const hit = page.querySelector(".notes-search-hit");
  assert.ok(hit, "deve renderizar hit de busca");
  assert.match(hit.textContent, /Ideia · voz/);
  const mark = hit.querySelectorAll("mark")[0];
  assert.ok(mark, "deve destacar trecho com <mark>");
  assert.equal(mark.textContent, "Ideia");
});

test("corrida de consultas: resposta lenta não sobrescreve resposta rápida mais nova", async (t) => {
  const notes = [mkNote("n1"), mkNote("n2")];
  const slow = deferred();
  const fast = deferred();
  let callIndex = 0;

  const { page } = await mountNotes(t, notes, () => {
    callIndex++;
    return callIndex === 1 ? slow.promise : fast.promise;
  });

  const origin = page.querySelector(".notes-filter-origin");
  const date = page.querySelector(".notes-filter-date");

  // 1ª consulta (lenta)
  origin.value = "meeting";
  origin.fire("change");
  // 2ª consulta (rápida) antes da 1ª terminar
  date.value = "2026-12-22";
  date.fire("change");

  fast.resolve([
    {
      id: "n2",
      title: "Resultado novo",
      start: 2000,
      startLocal: "2026-12-22 10:00",
      status: "ready",
      review: "kept",
      origin: "meeting",
      matchedField: "title",
      lineId: null,
      snippet: "Resultado novo",
      highlights: [[0, 9]],
      score: 100,
    },
  ]);
  await flush();
  assert.equal(page.find(".notes-search-hit").length, 1);
  assert.match(
    page.querySelector(".notes-search-hit").textContent,
    /Resultado novo/,
  );

  // Resolve a antiga depois: deve ser descartada pelo searchSeq
  slow.resolve([
    {
      id: "n1",
      title: "Resultado antigo",
      start: 1000,
      startLocal: "2026-12-20 10:00",
      status: "ready",
      review: "kept",
      origin: "meeting",
      matchedField: "title",
      lineId: null,
      snippet: "Resultado antigo",
      highlights: [],
      score: 100,
    },
  ]);
  await flush();

  const finalHits = page.find(".notes-search-hit");
  assert.equal(finalHits.length, 1);
  assert.match(finalHits[0].textContent, /Resultado novo/);
  assert.doesNotMatch(finalHits[0].textContent, /Resultado antigo/);
});

test("snippet com HTML malicioso é renderizado como texto literal sem innerHTML", async (t) => {
  const payload = "<img src=x onerror=alert(1)> Reunião";
  const notes = [mkNote("n1", { title: "Segurança" })];
  const { page } = await mountNotes(t, notes, () => [
    {
      id: "n1",
      title: "Segurança",
      start: 2000,
      startLocal: "2026-12-20 10:00",
      status: "ready",
      review: "kept",
      origin: "meeting",
      matchedField: "line",
      lineId: "n1-l2",
      snippet: payload,
      highlights: [
        [
          payload.indexOf("Reunião"),
          payload.indexOf("Reunião") + "Reunião".length,
        ],
      ],
      score: 55,
    },
  ]);

  const origin = page.querySelector(".notes-filter-origin");
  origin.value = "meeting";
  origin.fire("change");
  await flush();

  const snippet = page.querySelector(".notes-search-snippet");
  assert.ok(snippet);
  assert.equal(snippet.textContent, payload);
  assert.equal(snippet.querySelectorAll("img").length, 0);
  const mark = snippet.querySelectorAll("mark")[0];
  assert.ok(mark);
  assert.equal(mark.textContent, "Reunião");
});

test("clicar em hit com lineId abre a nota, muda para transcrição e destaca/rola até a linha", async (t) => {
  const notes = [
    mkNote("n1", { title: "Primeira nota", start: 2000 }),
    mkNote("n2", {
      title: "Segunda nota",
      start: 1000,
      lines: [
        { id: "n2-l1", speaker: "me", start: 0, end: 2, text: "Abertura" },
        {
          id: "n2-l2",
          speaker: "me",
          start: 10,
          end: 14,
          text: "Decisão sobre cronograma",
        },
      ],
    }),
  ];

  const { page } = await mountNotes(t, notes, () => [
    {
      id: "n2",
      title: "Segunda nota",
      start: 1000,
      startLocal: "2026-12-20 10:00",
      status: "ready",
      review: "kept",
      origin: "meeting",
      matchedField: "line",
      lineId: "n2-l2",
      snippet: "Decisão sobre cronograma",
      highlights: [[14, 24]],
      score: 55,
    },
  ]);

  const origin = page.querySelector(".notes-filter-origin");
  origin.value = "meeting";
  origin.fire("change");
  await flush();

  const hit = page.querySelector(".notes-search-hit");
  assert.ok(hit);
  assert.equal(hit.getAttribute("data-line-id"), "n2-l2");

  const scrolledLineIds = [];
  const elemProto = Object.getPrototypeOf(page);
  const origScroll = elemProto.scrollIntoView;
  elemProto.scrollIntoView = function (opts) {
    scrolledLineIds.push({ id: this.getAttribute("data-line-id"), opts });
  };
  t.after(() => {
    elemProto.scrollIntoView = origScroll;
  });

  hit.fire("click");
  await flush();

  const lineEl = page
    .querySelector(".hub-note-detail")
    .querySelectorAll(".hub-line")
    .find((el) => el.getAttribute("data-line-id") === "n2-l2");
  assert.ok(lineEl, "deve abrir a aba de transcrição contendo a linha alvo");
  assert.ok(
    lineEl.classList.contains("is-search-match"),
    "a linha encontrada deve receber classe is-search-match",
  );
  assert.match(
    page.querySelector(".notes-doc-title").textContent,
    /Segunda nota/,
  );
  assert.deepEqual(scrolledLineIds, [
    { id: "n2-l2", opts: { block: "center" } },
  ]);
});
