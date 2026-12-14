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
Object.getPrototypeOf(root()).prepend = function (...nodes) {
  for (const node of nodes) node.parentNode = this;
  this.childNodes.unshift(...nodes);
};

const { notesPage } = await import("../src/hub/pages/notes.ts");
const originalInvoke = internals.invoke;

const TEMPLATES = [
  {
    id: "default",
    name: "Padrão",
    description: "Resumo equilibrado",
    instructions: "Destaque decisões e ações.",
    builtin: true,
  },
  {
    id: "one_on_one",
    name: "Reunião 1:1",
    description: "Alinhamento individual",
    instructions: "Destaque feedbacks e bloqueios.",
    builtin: true,
  },
];

const mkNote = (overrides = {}) => ({
  id: "n1",
  title: "Alinhamento Q3 Produto",
  titleEdited: true,
  start: Date.now() - 60_000,
  end: Date.now() - 10_000,
  app: "Teams",
  status: "ready",
  speakers: [{ id: "me", name: "Você", color: 0, isMe: true }],
  lines: [
    {
      id: "l1",
      speaker: "me",
      start: 0,
      end: 4,
      text: "Marinna confirmou a entrega.",
    },
  ],
  summary: "Resumo inicial do Q3.",
  keyPoints: ["Priorizar modo offline-first"],
  todos: [
    {
      id: "t1",
      text: "Publicar especificação",
      owner: "Marina",
      due: "sexta",
      done: false,
      taskId: null,
    },
  ],
  comments: [],
  startLocal: "2026-12-12 14:30",
  summaryEdited: false,
  templateId: "default",
  ...overrides,
});

async function openNotes(t, notes, handlers = {}) {
  t.mock.method(globalThis, "setInterval", () => 1);
  t.mock.method(globalThis, "clearInterval", () => {});
  const seen = [];
  t.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "notes_state") return { notes, recording: null, working: [] };
    if (cmd === "notes_list")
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
        })),
        recording: null,
        working: [],
      };
    if (cmd === "notes_get") {
      const found = notes.find((n) => n.id === args?.id) ?? null;
      if (found) return { note: found, recording: null, working: [] };
      if (handlers.notes_get) {
        seen.push([cmd, args]);
        return handlers.notes_get(args);
      }
      return { note: null, recording: null, working: [] };
    }
    if (cmd === "personas_state")
      return {
        personas: [],
        settings: { enableCharacterComment: false, maxCommentCharacters: 5 },
      };
    if (cmd === "notes_templates_list")
      return handlers.notes_templates_list
        ? handlers.notes_templates_list(args)
        : structuredClone(TEMPLATES);
    if (cmd === "agenda_detect") return (args.texts ?? []).map(() => false);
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
  await flush();
  const btn = (label) =>
    page.find("button").find((b) => b.textContent.trim() === label);
  return { page, seen, btn };
}

test("edição inline de resumo, pontos principais, ações e trecho da transcrição", async (t) => {
  let note = mkNote();
  const { page, seen, btn } = await openNotes(t, [note], {
    notes_update_summary: ({ summary }) => {
      note = { ...note, summary, summaryEdited: true };
      return note;
    },
    notes_update_key_points: ({ keyPoints }) => {
      note = { ...note, keyPoints, summaryEdited: true };
      return note;
    },
    notes_add_todo: ({ text, owner, due }) => {
      note = {
        ...note,
        summaryEdited: true,
        todos: [
          ...note.todos,
          { id: "t2", text, owner, due, done: false, taskId: null },
        ],
      };
      return note;
    },
    notes_update_todo: ({ todoId, text, owner, due }) => {
      note = {
        ...note,
        summaryEdited: true,
        todos: note.todos.map((item) =>
          item.id === todoId ? { ...item, text, owner, due } : item,
        ),
      };
      return note;
    },
    notes_update_line: ({ lineId, text }) => {
      note = {
        ...note,
        lines: note.lines.map((l) => (l.id === lineId ? { ...l, text } : l)),
      };
      return note;
    },
  });

  // 1. Edit summary inline via click + Ctrl+Enter.
  const prose = page.find(".notes-summary-prose")[0];
  assert.ok(prose);
  prose.fire("click");
  const summaryArea = page.find(".notes-inline-textarea")[0];
  assert.ok(summaryArea);
  summaryArea.value = "Resumo atualizado inline.";
  summaryArea.fire("input");
  summaryArea.fire("keydown", { key: "Enter", ctrlKey: true });
  await flush();
  assert.deepEqual(seen[0], [
    "notes_update_summary",
    { id: "n1", summary: "Resumo atualizado inline." },
  ]);
  assert.match(page.textContent, /Resumo atualizado inline\./);

  // 2. Add a key point inline.
  btn("+ Adicionar ponto").fire("click");
  const pointInput = page.find(".notes-point-input")[0];
  pointInput.value = "Validar latência no Windows";
  pointInput.fire("input");
  pointInput.fire("keydown", { key: "Enter" });
  await flush();
  assert.deepEqual(seen[1], [
    "notes_update_key_points",
    {
      id: "n1",
      keyPoints: [
        "Priorizar modo offline-first",
        "Validar latência no Windows",
      ],
    },
  ]);

  // 3. Edit existing action item and add a new one.
  const todoBody = page.find(".notes-todo-body")[0];
  todoBody.fire("click");
  const todoInputs = page.find(".notes-inline-editor")[0].find("input");
  todoInputs[0].value = "Publicar spec revisada";
  todoInputs[0].fire("input");
  todoInputs[1].value = "Marina Silva";
  todoInputs[1].fire("input");
  btn("Salvar").fire("click");
  await flush();
  assert.deepEqual(seen[2], [
    "notes_update_todo",
    {
      id: "n1",
      todoId: "t1",
      text: "Publicar spec revisada",
      owner: "Marina Silva",
      due: "sexta",
    },
  ]);

  btn("+ Adicionar ação").fire("click");
  const addInputs = page.find(".notes-inline-editor")[0].find("input");
  addInputs[0].value = "Revisar métricas";
  addInputs[0].fire("input");
  addInputs[1].value = "Você";
  addInputs[1].fire("input");
  addInputs[2].value = "segunda";
  addInputs[2].fire("input");
  btn("Adicionar").fire("click");
  await flush();
  assert.deepEqual(seen[3], [
    "notes_add_todo",
    {
      id: "n1",
      text: "Revisar métricas",
      owner: "Você",
      due: "segunda",
    },
  ]);

  // 4. Switch to transcript tab and edit a line inline.
  btn("Texto / Transcrição").fire("click");
  const lineEl = page.find(".notes-line-editable")[0];
  assert.ok(lineEl);
  lineEl.fire("click");
  const lineArea = page.find(".notes-line-textarea")[0];
  lineArea.value = "Marina confirmou a entrega.";
  lineArea.fire("input");
  lineArea.fire("keydown", { key: "Enter" });
  await flush();
  assert.deepEqual(seen[4], [
    "notes_update_line",
    { id: "n1", lineId: "l1", text: "Marina confirmou a entrega." },
  ]);
  assert.match(page.textContent, /Marina confirmou a entrega\./);
});

test("seletor de modelo, instrução extra e confirmação quando resumo foi editado manualmente", async (t) => {
  const note = mkNote({ summaryEdited: true, templateId: "default" });
  const { page, seen, btn } = await openNotes(t, [note], {
    notes_summarize: () => null,
    notes_templates_save: ({ template }) => [
      ...TEMPLATES,
      {
        id: "custom-1",
        name: template.name,
        description: template.description ?? "",
        instructions: template.instructions,
        builtin: false,
      },
    ],
  });

  const select = page.find(".notes-template-select")[0];
  select.value = "one_on_one";
  select.fire("change");

  const extra = page.find(".notes-custom-instruction")[0];
  extra.value = "Foque nos riscos de prazo";
  extra.fire("input");

  // First click asks for confirmation because summaryEdited is true.
  btn("Regerar resumo").fire("click");
  assert.equal(seen.length, 0);
  assert.match(page.textContent, /Você editou este resumo manualmente/);

  // Confirming calls notes_summarize with selected template & custom instruction.
  btn("Substituir resumo").fire("click");
  await flush();
  assert.deepEqual(seen[0], [
    "notes_summarize",
    {
      id: "n1",
      templateId: "one_on_one",
      customInstruction: "Foque nos riscos de prazo",
    },
  ]);

  // Open template manager and save a custom template.
  btn("Modelos").fire("click");
  const panel = page.find(".notes-templates-panel")[0];
  assert.ok(panel);
  const inputs = panel.find("input");
  inputs[0].value = "Discovery Cliente";
  inputs[0].fire("input");
  const area = panel.find("textarea")[0];
  area.value = "Destaque dores e próximos passos.";
  area.fire("input");
  btn("Criar modelo").fire("click");
  await flush();
  assert.equal(seen[1][0], "notes_templates_save");
  assert.match(page.textContent, /Discovery Cliente/);
});

test("botões de captura diferenciam Gravar reunião e Ditar ideia e exibem fallback de áudio", async (t) => {
  const recNote = mkNote({
    id: "rec-1",
    status: "recording",
    origin: "meeting",
    audioNotice: "Áudio do sistema indisponível: gravando apenas o microfone.",
  });
  const { page, seen } = await openNotes(t, [mkNote()], {
    notes_start: ({ mode }) => (mode === "meeting" ? "m1" : "i1"),
    notes_get: () => ({ note: recNote, recording: "rec-1", working: [] }),
  });

  const meetingBtn = page.find(".notes-capture-meeting")[0];
  assert.ok(meetingBtn);
  assert.match(meetingBtn.textContent, /Gravar reunião/);
  assert.match(meetingBtn.textContent, /Microfone \+ áudio do sistema/);
  meetingBtn.fire("click");
  await flush();
  assert.deepEqual(seen[0], ["notes_start", { mode: "meeting" }]);

  // Also test fallback notice banner when a recording meeting note is open.
  const recView = await openNotes(t, [recNote]);
  assert.match(recView.page.textContent, /Gravando reunião · Apenas microfone/);
  assert.match(
    recView.page.textContent,
    /Áudio do sistema indisponível: gravando apenas o microfone\./,
  );
  // Idea button on a fresh non-recording view calls notes_start with mode: "idea".
  const ideaView = await openNotes(t, [mkNote()], {
    notes_start: ({ mode }) => (mode === "idea" ? "i1" : "m1"),
  });
  ideaView.btn("Ditar ideia").fire("click");
  await flush();
  assert.deepEqual(ideaView.seen[0], ["notes_start", { mode: "idea" }]);
});

test("trecho da transcrição expõe botão nativo .notes-row-edit-btn para edição por teclado", async (t) => {
  let note = mkNote();
  const { page, seen, btn } = await openNotes(t, [note], {
    notes_update_line: ({ lineId, text }) => {
      note = {
        ...note,
        lines: note.lines.map((l) => (l.id === lineId ? { ...l, text } : l)),
      };
      return note;
    },
  });

  btn("Texto / Transcrição").fire("click");
  const transcriptLine = page.find(".hub-line")[0];
  assert.ok(transcriptLine);
  const editBtn = transcriptLine.find(".notes-row-edit-btn")[0];
  assert.ok(editBtn, "transcript line should render .notes-row-edit-btn");
  assert.equal(editBtn.tagName, "BUTTON");
  assert.equal(
    editBtn.getAttribute("aria-label"),
    "Editar trecho da transcrição",
  );

  editBtn.fire("click");
  const lineArea = page.find(".notes-line-textarea")[0];
  assert.ok(lineArea, "activating .notes-row-edit-btn should open line editor");
  lineArea.value = "Marina confirmou pelo teclado.";
  lineArea.fire("input");
  lineArea.fire("keydown", { key: "Enter" });
  await flush();
  assert.deepEqual(seen[0], [
    "notes_update_line",
    { id: "n1", lineId: "l1", text: "Marina confirmou pelo teclado." },
  ]);
  assert.match(page.textContent, /Marina confirmou pelo teclado\./);

  // Notas em gravação não exibem o botão de edição de trecho.
  const recView = await openNotes(t, [mkNote({ status: "recording" })]);
  const recLine = recView.page.find(".hub-line")[0];
  assert.ok(recLine);
  assert.equal(recLine.find(".notes-row-edit-btn").length, 0);
});
