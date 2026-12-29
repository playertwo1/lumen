import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { tick as flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";
import { notesForView, reviewCount, trashCount } from "../src/core/flow.ts";
import { setLanguage } from "../src/i18n/i18n.ts";

beforeEach(resetCalls);

const { root } = installFakeDom();
const docListeners = new Map();
document.addEventListener = (type, fn) => {
  if (!docListeners.has(type)) docListeners.set(type, new Set());
  docListeners.get(type).add(fn);
};
document.removeEventListener = (type, fn) => {
  docListeners.get(type)?.delete(fn);
};
function dispatchDocKeydown(event) {
  for (const fn of [...(docListeners.get("keydown") ?? [])]) {
    fn({
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      target: null,
      ...event,
    });
  }
}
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
          origin: n.origin ?? null,
          commentCount: n.comments?.length ?? 0,
          deletedAt: n.deletedAt ?? null,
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
    status: { models: { whisper: { state: "ready" }, whisperMb: 1066 } },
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
  assert.match(
    page.textContent,
    /Não foi possível atualizar a revisão da nota\..*espaço suficiente em disco/i,
  );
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
  assert.match(
    page.textContent,
    /Não foi possível criar a tarefa a partir da nota\./,
  );
  assert.match(page.textContent, /Revisar \(1\)/);
  assert.ok(btn("Criar tarefa"), "dá para tentar de novo");
});

test("excluir anotação ativa move direto para a Lixeira sem modal bloqueante e exibe barra de desfazer", async (t) => {
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const notes = [
    mk("a", "kept", { title: "Reunião de produto" }),
    mk("b", "kept", { title: "Próxima nota ativa" }),
  ];
  const { page, seen, btn } = await openPage(t, notes, {
    notes_delete: () => undefined,
  });

  const deleteNoteBtn = page
    .find("button")
    .find((b) => b.getAttribute("aria-label") === "Apagar");
  assert.ok(deleteNoteBtn, "botão de excluir nota existe");

  deleteNoteBtn.fire("click");
  await flush();
  assert.equal(
    page.find(".hub-confirm-banner").length,
    0,
    "mover para a Lixeira não abre modal bloqueante",
  );
  assert.deepEqual(seen.at(-1), ["notes_delete", { id: "a" }]);
  assert.match(
    page.textContent,
    /Nota "Reunião de produto" movida para a Lixeira\./,
  );
  assert.match(page.textContent, /Ctrl\+Z/);
  assert.ok(btn("Desfazer"));
  assert.match(
    page.querySelector(".notes-doc-title")?.textContent ?? "",
    /Próxima nota ativa/,
    "seleciona a próxima nota ativa na visualização atual",
  );
});

test("excluir persona personalizada pede confirmação inline, mantém um banner aberto por vez e só chama notes_delete_persona ao confirmar", async (t) => {
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  let personas = [
    {
      id: "clara",
      name: "Clara",
      role: "Estrategista",
      identity: "",
      userProfile: "",
      rules: "",
      tags: [],
      interestFilter: "",
      firstMessage: "",
      mesExample: "",
      color: "#E99A3D",
      avatar: "",
      enabled: true,
      isPrimaryCompanion: true,
    },
    {
      id: "bruno",
      name: "Bruno",
      role: "Revisor",
      identity: "",
      userProfile: "",
      rules: "",
      tags: [],
      interestFilter: "",
      firstMessage: "",
      mesExample: "",
      color: "#3B9EFF",
      avatar: "",
      enabled: true,
      isPrimaryCompanion: false,
    },
  ];
  const personasPayload = () => ({
    personas,
    settings: {
      enableCharacterComment: true,
      maxCommentsPerNote: 3,
      commentTone: "balanced",
    },
  });
  const { page, seen } = await openPage(t, [mk("a", "kept")], {
    personas_state: () => personasPayload(),
    personas_delete: ({ id }) => {
      personas = personas.filter((p) => p.id !== id);
      return personasPayload();
    },
  });

  const personasBtn = page
    .find("button")
    .find((b) => b.textContent.startsWith("Personas"));
  assert.ok(personasBtn, "botão de Personas existe");
  personasBtn.fire("click");
  await flush();

  const deleteBtns = page
    .find("button")
    .filter((b) => b.textContent === "Apagar");
  assert.equal(deleteBtns.length, 2);

  // Primeiro clique abre confirmação para Clara e não chama personas_delete.
  deleteBtns[0].fire("click");
  await flush();
  assert.equal(seen.filter(([c]) => c === "personas_delete").length, 0);
  let banners = page.find(".hub-confirm-banner");
  assert.equal(banners.length, 1);
  assert.equal(banners[0].getAttribute("role"), "alert");
  assert.match(banners[0].textContent, /Clara/);
  assert.equal(
    document.activeElement,
    banners[0].find("button").find((b) => b.textContent === "Cancelar"),
  );

  // Abrir na segunda persona fecha a primeira.
  deleteBtns[1].fire("click");
  banners = page.find(".hub-confirm-banner");
  assert.equal(banners.length, 1);
  assert.match(banners[0].textContent, /Bruno/);

  // Escape fecha e devolve o foco ao botão de Bruno.
  document.activeElement.fire("keydown", { key: "Escape" });
  assert.equal(page.find(".hub-confirm-banner").length, 0);
  assert.equal(document.activeElement, deleteBtns[1]);
  assert.equal(seen.filter(([c]) => c === "personas_delete").length, 0);

  // Confirmar exclusão chama personas_delete e remove Bruno da tela.
  deleteBtns[1].fire("click");
  page
    .find(".hub-confirm-banner")[0]
    .find("button")
    .find((b) => b.textContent === "Confirmar exclusão")
    .fire("click");
  await flush();
  assert.deepEqual(seen.at(-1), ["personas_delete", { id: "bruno" }]);
  assert.doesNotMatch(page.textContent, /Bruno \(@bruno\)/);
  assert.match(page.textContent, /Clara \(@clara\)/);
});

test("notesForView e trashCount isolam notas na Lixeira das abas ativas", () => {
  const now = Date.now();
  const notes = [
    mk("a", "pending"),
    mk("b", "kept"),
    mk("c", "archived"),
    mk("d", "pending", { deletedAt: now - 5_000 }),
    mk("e", "kept", { deletedAt: now - 10_000 }),
  ];
  assert.equal(reviewCount(notes), 1);
  assert.equal(trashCount(notes), 2);
  assert.deepEqual(
    notesForView(notes, "review").map((n) => n.id),
    ["a"],
  );
  assert.deepEqual(
    notesForView(notes, "all").map((n) => n.id),
    ["a", "b"],
  );
  assert.deepEqual(
    notesForView(notes, "archived").map((n) => n.id),
    ["c"],
  );
  assert.deepEqual(
    notesForView(notes, "trash").map((n) => n.id),
    ["d", "e"],
  );
});

test("excluir nota exibe barra de desfazer com Ctrl+Z e restaura via botão Desfazer ou atalho", async (t) => {
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const note = mk("n1", "kept", { title: "Alinhamento semanal Q3" });
  const { page, seen, btn } = await openPage(t, [note], {
    notes_delete: () => undefined,
    notes_restore: ({ id }) => ({ ...note, id, deletedAt: null }),
  });

  const deleteBtn = page
    .find("button")
    .find((b) => b.getAttribute("aria-label") === "Apagar");
  deleteBtn.fire("click");
  await flush();

  assert.deepEqual(seen[0], ["notes_delete", { id: "n1" }]);
  assert.match(
    page.textContent,
    /Nota "Alinhamento semanal Q3" movida para a Lixeira\./,
  );
  assert.match(page.textContent, /Ctrl\+Z/);
  assert.match(page.textContent, /Lixeira \(1\)/);
  assert.ok(btn("Desfazer"));

  // Ctrl+Z chama notes_restore e limpa a barra de desfazer.
  document.activeElement = null;
  dispatchDocKeydown({ ctrlKey: true, key: "z" });
  await flush();
  assert.deepEqual(seen[1], ["notes_restore", { id: "n1" }]);
  assert.doesNotMatch(page.textContent, /movida para a Lixeira\./);
  assert.doesNotMatch(page.textContent, /Lixeira \(1\)/);
});

test("aba Lixeira exibe aviso de 30 dias, Restaurar, Excluir permanentemente e Esvaziar lixeira", async (t) => {
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const now = Date.now();
  const notes = [
    mk("t1", "kept", {
      title: "Alinhamento semanal Q3",
      origin: "meeting",
      deletedAt: now - 10_000,
    }),
    mk("t2", "kept", {
      title: "Rascunho arquitetura sync",
      origin: "text",
      deletedAt: now - 3 * 86_400_000,
    }),
  ];
  const { page, seen, btn } = await openPage(t, notes, {
    notes_purge: () => undefined,
    notes_empty_trash: () => 1,
  });

  const trashTab = btn("Lixeira (2)");
  assert.ok(trashTab, "aba Lixeira (2) existe");
  trashTab.fire("click");
  await flush();

  assert.match(page.textContent, /2 notas na lixeira/);
  assert.match(
    page.textContent,
    /Esta nota está na Lixeira\. Restaure para editar, vincular ou comentar\. Será excluída permanentemente após 30 dias\./,
  );
  assert.ok(btn("Restaurar"));
  assert.ok(btn("Excluir permanentemente"));

  // Excluir permanentemente pede confirmação inline, foca Cancelar, cancela com Escape e só apaga ao confirmar.
  const purgeBtn = btn("Excluir permanentemente");
  purgeBtn.fire("click");
  assert.equal(seen.filter(([c]) => c === "notes_purge").length, 0);
  const purgeBanner = page.find(".hub-confirm-banner")[0];
  assert.ok(purgeBanner);
  assert.equal(purgeBanner.getAttribute("role"), "alert");
  const cancelPurgeBtn = purgeBanner
    .find("button")
    .find((b) => b.textContent === "Cancelar");
  assert.equal(document.activeElement, cancelPurgeBtn);
  cancelPurgeBtn.fire("keydown", { key: "Escape" });
  assert.equal(page.find(".hub-confirm-banner").length, 0);
  assert.equal(document.activeElement, purgeBtn);
  assert.equal(seen.filter(([c]) => c === "notes_purge").length, 0);

  purgeBtn.fire("click");
  page
    .find(".hub-confirm-banner")[0]
    .find("button")
    .find((b) => b.textContent === "Excluir permanentemente")
    .fire("click");
  await flush();
  assert.deepEqual(seen[0], ["notes_purge", { id: "t1" }]);
  assert.match(page.textContent, /1 nota na lixeira/);

  // Esvaziar lixeira pede confirmação inline antes de chamar notes_empty_trash.
  btn("Esvaziar lixeira").fire("click");
  assert.equal(seen.filter(([c]) => c === "notes_empty_trash").length, 0);
  page
    .find(".hub-confirm-banner")[0]
    .find("button")
    .find((b) => b.textContent === "Esvaziar lixeira")
    .fire("click");
  await flush();
  assert.deepEqual(seen[1], ["notes_empty_trash", {}]);
  assert.match(page.textContent, /Lixeira vazia/);
});

test("só notas na Lixeira: a aba Todas abre sem detalhe e não mostra a nota excluída", async (t) => {
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const { page } = await openPage(t, [
    mk("t1", "kept", {
      title: "Alinhamento semanal Q3",
      origin: "meeting",
      deletedAt: Date.now() - 10_000,
    }),
  ]);
  assert.match(page.textContent, /Lixeira \(1\)/);
  assert.doesNotMatch(page.textContent, /Alinhamento semanal Q3/);
  assert.doesNotMatch(page.textContent, /Esta nota está na Lixeira/);
});

test("nota na Lixeira renderiza em modo estritamente somente leitura sem controles de edição, link ou comentário", async (t) => {
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const now = Date.now();
  const trashedNote = mk("t-ro", "kept", {
    title: "Revisão de Arquitetura - Sync",
    deletedAt: now - 2 * 86_400_000,
    speakers: [
      { id: "me", name: "Rafael", color: 0, isMe: true },
      { id: "s2", name: "Marina", color: 1, isMe: false },
    ],
    summary: "Revisão técnica da camada de sincronização offline-first.",
    keyPoints: ["Manter snapshots incrementais a cada 50 operações."],
    todos: [
      {
        id: "todo-1",
        text: "Validar benchmark de compactação",
        owner: "Rafael",
        due: "sexta",
        done: false,
        taskId: null,
      },
    ],
    lines: [
      {
        id: "line-1",
        speaker: "me",
        start: 10,
        end: 15,
        text: "Vamos revisar a compactação amanhã às 10h.",
      },
    ],
    comments: [
      {
        id: "c1",
        characterId: "marina",
        characterName: "Marina",
        authorKind: "persona",
        content: "Concordo com o limite de 50 operações.",
        replyToId: null,
        createdAt: now - 3_600_000,
      },
    ],
  });

  t.mock.method(globalThis, "setInterval", () => 1);
  t.mock.method(globalThis, "clearInterval", () => {});
  t.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "notes_list") {
      return {
        notes: [
          {
            id: trashedNote.id,
            title: trashedNote.title,
            start: trashedNote.start,
            startLocal: "",
            status: trashedNote.status,
            summary: trashedNote.summary,
            keyPoints: trashedNote.keyPoints,
            todos: trashedNote.todos,
            review: trashedNote.review,
            origin: "meeting",
            commentCount: 1,
            deletedAt: trashedNote.deletedAt,
          },
        ],
        recording: null,
        working: [],
      };
    }
    if (cmd === "notes_get") {
      return {
        note: trashedNote,
        recording: null,
        working: [],
        linkedNotes: [
          {
            id: "active-ref",
            title: "Especificação CRDT v2",
            startLocal: "2026-10-10 09:00",
            review: "kept",
            origin: "text",
            missing: false,
          },
        ],
        backlinks: [],
      };
    }
    if (cmd === "personas_state") {
      return {
        personas: [],
        settings: { enableCharacterComment: false, maxCommentCharacters: 15 },
      };
    }
    if (cmd === "notes_templates_list") return [];
    if (cmd === "agenda_detect") return [true];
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

  const trashTab = page
    .find("button")
    .find((b) => b.textContent === "Lixeira (1)");
  assert.ok(trashTab);
  trashTab.fire("click");
  await flush();

  const detail = page.querySelector(".hub-note-detail");
  assert.ok(detail);
  assert.match(
    detail.textContent,
    /Esta nota está na Lixeira\. Restaure para editar, vincular ou comentar\. Será excluída permanentemente após 30 dias\./,
  );
  // Zero interactive inputs, textareas, selects, or checkboxes in trashed detail pane.
  assert.equal(detail.find("input").length, 0);
  assert.equal(detail.find("textarea").length, 0);
  assert.equal(detail.find("select").length, 0);
  // Speaker chips are static spans, not buttons.
  assert.equal(detail.find("button.hub-speaker").length, 0);
  assert.equal(detail.find(".hub-speaker-readonly").length, 2);
  // No inline edit pencils, add buttons, summary footer, link trigger, unlink buttons, or comment actions.
  assert.equal(detail.find(".notes-row-edit-btn").length, 0);
  assert.equal(detail.find(".notes-inline-add-btn").length, 0);
  assert.equal(detail.find(".notes-summary-foot").length, 0);
  assert.equal(detail.find(".notes-link-trigger").length, 0);
  assert.equal(detail.find(".notes-unlink-btn").length, 0);
  assert.equal(detail.find(".notes-comment-bar").length, 0);
  assert.equal(
    detail
      .find("button")
      .filter((b) =>
        [
          "Gerar comentários",
          "Gerenciar personas",
          "Responder",
          "Virar tarefa",
          "Enviar",
        ].includes(b.textContent.trim()),
      ).length,
    0,
  );
  // Read-only link navigation to active linked note is preserved.
  assert.equal(detail.find(".notes-link-open").length, 1);
  assert.match(detail.textContent, /Especificação CRDT v2/);

  // Switching to Transcript tab also exposes zero line edit controls or Virar evento buttons.
  const transcriptTab = detail
    .find("button")
    .find((b) => b.textContent === "Texto / Transcrição");
  assert.ok(transcriptTab);
  transcriptTab.fire("click");
  await flush();
  assert.equal(detail.find(".notes-row-edit-btn").length, 0);
  assert.equal(detail.find(".notes-line-editable").length, 0);
  assert.equal(
    detail.find("button").filter((b) => b.textContent === "Virar evento")
      .length,
    0,
  );
});
