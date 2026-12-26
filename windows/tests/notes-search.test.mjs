import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { tick as flush, waitFor } from "./helpers.mjs";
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
  await waitFor(() => calls.at(-1)?.query === "ideia");
  await flush();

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

test("digitar na busca não hidrata todas as notas nem re-renderiza hits antigos durante debounce de 150ms", async (t) => {
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  let nextTimerId = 10_000;
  const pendingDebounce = new Map();
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => {
    if (typeof ms === "number" && ms >= 100) {
      const id = nextTimerId++;
      pendingDebounce.set(id, () => fn(...args));
      return id;
    }
    return origSetTimeout(fn, ms, ...args);
  });
  t.mock.method(globalThis, "clearTimeout", (id) => {
    if (pendingDebounce.delete(id)) return;
    return origClearTimeout(id);
  });
  const fireDebounce = async () => {
    const callbacks = [...pendingDebounce.values()];
    pendingDebounce.clear();
    for (const cb of callbacks) cb();
    await flush();
  };

  const notes = [
    mkNote("n1", {
      title: "Primeira nota",
      start: Date.UTC(2026, 3, 19, 10, 0, 0),
    }),
    mkNote("n2", {
      title: "Segunda nota",
      start: Date.UTC(2026, 3, 18, 10, 0, 0),
    }),
  ];
  const searchCalls = [];
  const { page, invoked } = await mountNotes(t, notes, (req) => {
    searchCalls.push(req);
    return [
      {
        id: "n2",
        title: "Segunda nota",
        origin: "meeting",
        start: Date.UTC(2026, 3, 18, 10, 0, 0),
        snippet: `Match para ${req.query}`,
        highlights: [],
        matchedField: "summary",
        lineId: null,
        needsReview: false,
      },
    ];
  });

  const fullCallsCount = () =>
    invoked.filter(([cmd]) => cmd === "notes_get").length;
  const beforeFull = fullCallsCount();
  const searchInput = page.querySelector(".notes-search-input");

  // Primeira letra: não deve disparar notes_get para hidratar outras notas durante o debounce.
  searchInput.value = "a";
  searchInput.fire("input");
  await flush();
  assert.equal(
    pendingDebounce.size,
    1,
    "debounce de 150ms deve estar pendente",
  );
  assert.equal(
    fullCallsCount(),
    beforeFull,
    "não deve hidratar notas completas durante debounce",
  );
  assert.equal(searchCalls.length, 0, "ainda dentro do debounce de 150ms");

  // Dispara debounce da primeira busca.
  await fireDebounce();
  assert.equal(searchCalls.length, 1);
  const firstHitNode = page.querySelector(".notes-search-hit");
  assert.ok(firstHitNode);

  // Nova letra durante novo debounce: não deve reconstruir o nó antigo antes da resposta nova.
  searchInput.value = "ab";
  searchInput.fire("input");
  await flush();
  assert.equal(pendingDebounce.size, 1, "novo debounce de 150ms pendente");
  assert.equal(
    page.querySelector(".notes-search-hit"),
    firstHitNode,
    "não deve desmontar/re-renderizar hits obsoletos durante debounce",
  );
  assert.equal(
    fullCallsCount(),
    beforeFull,
    "continua sem hidratar todas as notas",
  );

  await fireDebounce();
  assert.equal(searchCalls.length, 2);
  assert.match(
    page.querySelector(".notes-search-hit").textContent,
    /Match para ab/,
  );
});

test("dateInput dispara apenas uma busca quando input e change ocorrem com o mesmo valor", async (t) => {
  const notes = [
    mkNote("n1", {
      title: "Primeira nota",
      start: Date.UTC(2026, 3, 19, 10, 0, 0),
    }),
  ];
  const searchCalls = [];
  const { page } = await mountNotes(t, notes, (req) => {
    searchCalls.push(req);
    return [];
  });

  const dateInput = page.querySelector(".notes-filter-date");
  dateInput.value = "2026-04-18";
  dateInput.fire("input");
  dateInput.fire("change");
  await flush();

  assert.equal(
    searchCalls.length,
    1,
    "input + change com mesma data deve disparar apenas uma chamada notes_search",
  );
  assert.equal(searchCalls[0].date, "2026-04-18");
});

test("clicar em hit sem lineId após hit de transcrição volta para a aba Resumo e limpa destaque", async (t) => {
  const notes = [
    mkNote("n1", {
      title: "Primeira nota",
      start: Date.UTC(2026, 3, 19, 10, 0, 0),
      summary: "Resumo da primeira nota",
    }),
    mkNote("n2", {
      title: "Segunda nota",
      start: Date.UTC(2026, 3, 18, 10, 0, 0),
      lines: [
        { id: "n2-l1", speaker: "A", text: "Introdução", ts: 1 },
        { id: "n2-l2", speaker: "B", text: "Trecho na transcrição", ts: 2 },
      ],
    }),
  ];
  const { page } = await mountNotes(t, notes, () => [
    {
      id: "n2",
      title: "Segunda nota",
      origin: "meeting",
      start: Date.UTC(2026, 3, 18, 10, 0, 0),
      snippet: "Trecho na transcrição",
      highlights: [],
      matchedField: "transcript",
      lineId: "n2-l2",
      needsReview: false,
    },
    {
      id: "n1",
      title: "Primeira nota",
      origin: "idea",
      start: Date.UTC(2026, 3, 19, 10, 0, 0),
      snippet: "Trecho no resumo",
      highlights: [],
      matchedField: "summary",
      lineId: null,
      needsReview: false,
    },
  ]);

  const dateInput = page.querySelector(".notes-filter-date");
  dateInput.value = "2026-04-18";
  dateInput.fire("change");
  await flush();

  const hits = page.querySelectorAll(".notes-search-hit");
  assert.equal(hits.length, 2);

  // 1. Clica no hit com lineId -> abre aba transcrição.
  hits[0].fire("click");
  await flush();
  assert.ok(
    page
      .querySelector(".hub-note-detail")
      .querySelectorAll(".hub-line")
      .some((el) => el.getAttribute("data-line-id") === "n2-l2"),
  );

  // 2. Clica no hit sem lineId -> volta para aba resumo sem linhas de transcrição destacadas.
  const hitsAfter = page.querySelectorAll(".notes-search-hit");
  hitsAfter[1].fire("click");
  await flush();
  const detail = page.querySelector(".hub-note-detail");
  assert.equal(detail.querySelectorAll(".hub-line").length, 0);
  assert.match(detail.textContent, /Resumo da primeira nota/);
});
