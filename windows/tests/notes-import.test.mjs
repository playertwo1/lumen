import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { tick as flush } from "./helpers.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";
import { FlowBridge } from "../src/core/flow.ts";

beforeEach(resetCalls);

const { root } = installFakeDom();
document.addEventListener = () => {};
window.addEventListener ??= () => {};
window.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
Object.getPrototypeOf(root()).prepend = function (...nodes) {
  for (const node of nodes) node.parentNode = this;
  this.childNodes.unshift(...nodes);
};

const { notesPage } = await import("../src/hub/pages/notes.ts");
const originalInvoke = internals.invoke;

async function mountNotes(t, initialNotes = []) {
  t.mock.method(globalThis, "setInterval", () => 1);
  t.mock.method(globalThis, "clearInterval", () => {});
  const notes = [...initialNotes];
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
          review: n.review ?? "pending",
          origin: n.origin ?? "import",
          tags: n.tags ?? [],
          commentCount: n.comments?.length ?? 0,
        })),
        recording: null,
        working: [],
      };
    }
    if (cmd === "notes_get") {
      const found = notes.find((n) => n.id === args?.id) ?? null;
      return {
        note: found,
        recording: null,
        working: [],
        linkedNotes: [],
        backlinks: [],
      };
    }
    return originalInvoke(cmd, args);
  });

  const page = root();
  const ctx = {
    hero: () => root(),
    status: { models: { whisper: { state: "ready" }, whisperMb: 1066 } },
  };
  await notesPage(page, ctx);
  t.after(() => ctx.onLeave?.());
  return {
    page,
    notes,
    rail: () => page.querySelector(".hub-notes-list"),
    detail: () => page.querySelector(".hub-note-detail"),
    importButtons: () =>
      page.find("button").filter((b) => b.textContent === "Importar Markdown"),
  };
}

test("Importar Markdown appears in rail and empty state, prevents double-open, and ignores cancel", async (t) => {
  const fixture = await mountNotes(t, []);
  const buttons = fixture.importButtons();
  assert.ok(
    buttons.length >= 2,
    "expected Importar Markdown in rail and empty state",
  );

  let resolveImport;
  let calls = 0;
  t.mock.method(FlowBridge, "importNotes", (paths) => {
    calls++;
    assert.equal(paths, null);
    return new Promise((resolve) => {
      resolveImport = resolve;
    });
  });

  const railBtn = fixture.page.querySelector(".notes-import-btn");
  railBtn.fire("click");
  assert.equal(railBtn.disabled, true);
  railBtn.fire("click");
  assert.equal(calls, 1);

  resolveImport(null);
  await flush();
  assert.equal(railBtn.disabled, false);
  assert.equal(fixture.page.querySelector(".notes-import-banner"), null);
});

test("successful import renders summary banner with skipped reasons, open action, dismiss, and tag chips", async (t) => {
  const existingNote = {
    id: "old-1",
    title: "Nota antiga",
    titleEdited: false,
    start: Date.now() - 60_000,
    startLocal: "2026-07-15 10:00",
    status: "ready",
    speakers: [],
    lines: [{ id: "l1", speaker: "me", start: 0, end: 0, text: "Anterior" }],
    summary: null,
    keyPoints: [],
    todos: [],
    review: "kept",
    origin: "text",
    tags: [],
  };
  const importedNote = {
    id: "imp-1",
    title: "Arquitetura Q3",
    titleEdited: true,
    start: Date.now(),
    startLocal: "2026-07-15 14:32",
    app: "Importado de arquitetura-q3.md",
    status: "ready",
    speakers: [{ id: "me", name: "Eu", color: 0, isMe: true }],
    lines: [
      {
        id: "l1",
        speaker: "me",
        start: 0,
        end: 0,
        text: "Corpo limpo da nota importada.",
      },
    ],
    summary: null,
    keyPoints: [],
    todos: [],
    review: "pending",
    origin: "import",
    tags: ["arquitetura", "produto"],
  };

  const fixture = await mountNotes(t, [existingNote]);
  t.mock.method(FlowBridge, "importNotes", async () => {
    fixture.notes.unshift(importedNote);
    return {
      imported: [
        {
          id: "imp-1",
          title: "Arquitetura Q3",
          fileName: "arquitetura-q3.md",
          tags: ["arquitetura", "produto"],
        },
      ],
      skipped: [
        {
          fileName: "diagrama.png",
          reason: "formato não suportado",
        },
      ],
    };
  });

  fixture.page.querySelector(".notes-import-btn").fire("click");
  await flush();
  await flush();

  const banner = fixture.page.querySelector(".notes-import-banner");
  assert.ok(banner, "expected import summary banner");
  assert.match(banner.textContent, /1 nota importada · 1 arquivo ignorado/);
  assert.match(banner.textContent, /diagrama\.png — formato não suportado/);

  const openFirstBtn = banner
    .find("button")
    .find((b) => b.textContent === "Abrir primeira nota");
  assert.ok(openFirstBtn, "expected Abrir primeira nota button");

  const detailText = fixture.detail().textContent;
  assert.match(detailText, /Arquitetura Q3/);
  assert.match(detailText, /arquitetura/);
  assert.match(detailText, /produto/);
  assert.match(detailText, /Importado de arquitetura-q3\.md/);

  const railTagChips = fixture.rail().find(".notes-tag-chip");
  assert.equal(railTagChips.length, 2);

  const dismissBtn = banner
    .find("button")
    .find((b) => b.getAttribute("aria-label") === "Fechar aviso");
  assert.ok(dismissBtn, "expected dismiss button");
  dismissBtn.fire("click");
  await flush();
  assert.equal(fixture.page.querySelector(".notes-import-banner"), null);
});

test("drag and drop highlights the Anotador rail and forwards dropped paths to FlowBridge.importNotes", async (t) => {
  const prevChrome = window.chrome;
  window.chrome = {
    webview: {
      postMessageWithAdditionalObjects() {},
    },
  };
  t.after(() => {
    window.chrome = prevChrome;
  });

  const fixture = await mountNotes(t, []);
  let droppedPaths = null;
  t.mock.method(FlowBridge, "importNotes", async (paths) => {
    droppedPaths = paths;
    return {
      imported: [],
      skipped: [{ fileName: "vazio.md", reason: "arquivo vazio" }],
    };
  });

  emit("file-drag", { type: "enter" });
  assert.equal(fixture.rail().classList.contains("notes-drop-active"), true);

  emit("file-drag", { type: "leave" });
  assert.equal(fixture.rail().classList.contains("notes-drop-active"), false);

  emit("file-drag", { type: "over" });
  assert.equal(fixture.rail().classList.contains("notes-drop-active"), true);

  emit("file-drag", { type: "drop", paths: ["C:\\temp\\vazio.md"] });
  await flush();
  assert.equal(fixture.rail().classList.contains("notes-drop-active"), false);
  assert.deepEqual(droppedPaths, ["C:\\temp\\vazio.md"]);
  assert.match(fixture.detail().textContent, /vazio\.md — arquivo vazio/);
});

test("importing Markdown while in Lixeira or Revisar switches sidebar to Todas and selects imported note", async (t) => {
  const now = Date.now();
  const trashedNote = {
    id: "trash-1",
    title: "Nota na lixeira",
    titleEdited: true,
    start: now - 120_000,
    startLocal: "2026-07-14 09:00",
    status: "ready",
    speakers: [],
    lines: [{ id: "l0", speaker: "me", start: 0, end: 0, text: "Excluída" }],
    summary: null,
    keyPoints: [],
    todos: [],
    review: "kept",
    origin: "text",
    tags: [],
    deletedAt: now - 60_000,
  };
  const pendingNote = {
    id: "rev-1",
    title: "Nota para revisar",
    titleEdited: true,
    start: now - 90_000,
    startLocal: "2026-07-14 10:00",
    status: "ready",
    speakers: [],
    lines: [{ id: "l1", speaker: "me", start: 0, end: 0, text: "Pendente" }],
    summary: null,
    keyPoints: [],
    todos: [],
    review: "pending",
    origin: "text",
    tags: [],
    deletedAt: null,
  };
  const importedFromTrash = {
    id: "imp-trash",
    title: "Importada da Lixeira",
    titleEdited: true,
    start: now,
    startLocal: "2026-07-15 15:00",
    status: "ready",
    speakers: [],
    lines: [{ id: "l2", speaker: "me", start: 0, end: 0, text: "Conteúdo 1" }],
    summary: null,
    keyPoints: [],
    todos: [],
    review: "kept",
    origin: "import",
    tags: [],
    deletedAt: null,
  };
  const importedFromReview = {
    id: "imp-review",
    title: "Importada de Revisar",
    titleEdited: true,
    start: now + 1000,
    startLocal: "2026-07-15 15:01",
    status: "ready",
    speakers: [],
    lines: [{ id: "l3", speaker: "me", start: 0, end: 0, text: "Conteúdo 2" }],
    summary: null,
    keyPoints: [],
    todos: [],
    review: "kept",
    origin: "import",
    tags: [],
    deletedAt: null,
  };

  t.mock.method(globalThis, "setInterval", () => 1);
  t.mock.method(globalThis, "clearInterval", () => {});
  const notes = [pendingNote, trashedNote];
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
          review: n.review ?? "pending",
          origin: n.origin ?? "import",
          tags: n.tags ?? [],
          commentCount: n.comments?.length ?? 0,
          deletedAt: n.deletedAt ?? null,
        })),
        recording: null,
        working: [],
      };
    }
    if (cmd === "notes_get") {
      const found = notes.find((n) => n.id === args?.id) ?? null;
      return {
        note: found,
        recording: null,
        working: [],
        linkedNotes: [],
        backlinks: [],
      };
    }
    return originalInvoke(cmd, args);
  });

  const page = root();
  const ctx = {
    hero: () => root(),
    status: { models: { whisper: { state: "ready" }, whisperMb: 1066 } },
  };
  await notesPage(page, ctx);
  t.after(() => ctx.onLeave?.());

  const findBtn = (label) =>
    page.find("button").find((b) => b.textContent === label);

  // Starts in Revisar (1) because pendingNote is pending.
  assert.equal(findBtn("Revisar (1)")?.getAttribute("aria-pressed"), "true");

  // Import from Revisar -> switches to Todas and selects importedFromReview.
  t.mock.method(FlowBridge, "importNotes", async () => {
    notes.unshift(importedFromReview);
    return {
      imported: [
        {
          id: "imp-review",
          title: "Importada de Revisar",
          fileName: "rev.md",
          tags: [],
        },
      ],
      skipped: [],
    };
  });
  page.querySelector(".notes-import-btn").fire("click");
  await flush();
  await flush();
  assert.equal(findBtn("Todas")?.getAttribute("aria-pressed"), "true");
  assert.match(
    page.querySelector(".notes-doc-title")?.textContent ?? "",
    /Importada de Revisar/,
  );

  // Switch to Lixeira (1) and import -> switches to Todas and selects importedFromTrash.
  findBtn("Lixeira (1)").fire("click");
  await flush();
  assert.equal(findBtn("Lixeira (1)")?.getAttribute("aria-pressed"), "true");

  t.mock.method(FlowBridge, "importNotes", async () => {
    notes.unshift(importedFromTrash);
    return {
      imported: [
        {
          id: "imp-trash",
          title: "Importada da Lixeira",
          fileName: "trash.md",
          tags: [],
        },
      ],
      skipped: [],
    };
  });
  page.querySelector(".notes-import-btn").fire("click");
  await flush();
  await flush();
  assert.equal(findBtn("Todas")?.getAttribute("aria-pressed"), "true");
  assert.match(
    page.querySelector(".notes-doc-title")?.textContent ?? "",
    /Importada da Lixeira/,
  );
});
