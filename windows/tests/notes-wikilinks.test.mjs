import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { tick as flush } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();
document.addEventListener = () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const {
  applyWikilinkCompletion,
  detectWikilinkTrigger,
  normalizeWikilinkKey,
  parseWikilinkSegments,
} = await import("../src/hub/wikilinks.ts");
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
  startLocal: "2026-12-28 14:30",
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
  let createdSeq = 1;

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
    if (cmd === "notes_create_text") {
      const id = `created-${createdSeq++}`;
      const created = mkNote(id, {
        title: args.title || args.text,
        summary: null,
        lines: [
          {
            id: `${id}-l1`,
            speaker: "me",
            start: 0,
            end: 0,
            text: args.text,
          },
        ],
        origin: "text",
      });
      notesRef.unshift(created);
      return structuredClone(created);
    }
    if (cmd === "notes_link") {
      const src = notesRef.find((n) => n.id === args.sourceId);
      if (!src) throw new Error("Nota não encontrada.");
      src.linkedNoteIds ??= [];
      if (!src.linkedNoteIds.includes(args.targetId)) {
        src.linkedNoteIds.push(args.targetId);
      }
      return structuredClone(src);
    }
    if (cmd === "notes_update_summary") {
      const src = notesRef.find((n) => n.id === args.id);
      if (!src) throw new Error("Nota não encontrada.");
      src.summary = args.summary;
      return structuredClone(src);
    }
    if (cmd === "notes_update_line") {
      const src = notesRef.find((n) => n.id === args.id);
      if (!src) throw new Error("Nota não encontrada.");
      const line = src.lines.find((l) => l.id === args.lineId);
      if (line) line.text = args.text;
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
    onLeave: null,
  };
  await notesPage(page, ctx);
  t.after(() => ctx.onLeave?.());
  await flush();
  await flush();
  return { page, ctx, invoked };
}

function keyEvent(key, extra = {}) {
  let prevented = false;
  return {
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {},
    get defaultPrevented() {
      return prevented;
    },
    ...extra,
  };
}

test("wikilinks parser handles aliases and skips code blocks, inline code, embeds, and headings", () => {
  const input = [
    "Ver [[Arquitetura Sync]] e [[Roadmap Mobile|Mobile]].",
    "Inline `[[Ignorar Inline]]` e ``[[Duplo]]``.",
    "```md",
    "[[Ignorar Bloco]]",
    "```",
    "~~~",
    "[[Ignorar Til]]",
    "~~~",
    "Embed ![[Imagem]] e ancora [[Nota#Secao]].",
  ].join("\n");

  const segs = parseWikilinkSegments(input);
  const links = segs.filter((s) => s.kind === "wikilink");
  assert.deepEqual(
    links.map((l) => ({ target: l.target, alias: l.alias })),
    [
      { target: "Arquitetura Sync", alias: null },
      { target: "Roadmap Mobile", alias: "Mobile" },
    ],
  );
  assert.equal(normalizeWikilinkKey("  Revisão   Q4 "), "revisao q4");
});

test("wikilinks trigger detector ignores code spans and completes selections", () => {
  const text = "Alinhar com [[Road";
  const trigger = detectWikilinkTrigger(text, text.length);
  assert.deepEqual(trigger, { start: 12, end: 18, query: "Road" });

  const done = applyWikilinkCompletion(text, trigger, "Roadmap Mobile");
  assert.equal(done.value, "Alinhar com [[Roadmap Mobile]]");
  assert.equal(done.caret, "Alinhar com [[Roadmap Mobile]]".length);

  assert.equal(detectWikilinkTrigger("Codigo `[[Road", 14), null);
  assert.equal(detectWikilinkTrigger("```\n[[Road", 10), null);
  assert.equal(detectWikilinkTrigger("Embed ![[Road", 13), null);
});

test("Resumo, transcript line, and quick composer support [[ autocomplete with keyboard navigation and create action", async (t) => {
  const notes = [
    mkNote("n1", {
      title: "Planejamento Q4",
      summary: "Texto inicial",
      lines: [
        {
          id: "n1-l1",
          speaker: "me",
          start: 0,
          end: 2,
          text: "Linha da transcrição",
        },
      ],
    }),
    mkNote("n2", { title: "Roadmap Mobile", startLocal: "2026-12-26 10:00" }),
    mkNote("n3", { title: "Roadmap Web", startLocal: "2026-12-19 10:00" }),
  ];

  const { page, invoked } = await mountWithNotes(t, notes);

  // 1. Open Resumo inline editor by clicking prose
  const prose = page.querySelector(".notes-summary-prose");
  assert.ok(prose, "expected Resumo prose");
  prose.fire("click");

  const summaryTextarea = page.querySelector(".notes-inline-textarea");
  assert.ok(summaryTextarea, "expected Resumo textarea");
  summaryTextarea.value = "Entregas previstas no [[Road";
  summaryTextarea.selectionStart = summaryTextarea.value.length;
  summaryTextarea.fire("input");

  const summaryEditor = page.querySelector(".notes-inline-editor");
  const popover = summaryEditor?.querySelector(".notes-wikilink-popover");
  assert.ok(popover, "expected wikilink popover");
  assert.equal(popover.hidden, false, "popover should open on [[Road");

  const options = popover.querySelectorAll('[role="option"]');
  assert.equal(
    options.length,
    3,
    "expected 2 matching notes + 1 create option",
  );
  assert.equal(options[0].getAttribute("aria-selected"), "true");
  assert.ok(
    options[2].textContent.includes('Criar nota "Road"'),
    "expected create option",
  );

  // ArrowDown moves selection to Roadmap Web, Enter inserts [[Roadmap Web]]
  summaryTextarea.fire("keydown", keyEvent("ArrowDown"));
  assert.equal(options[1].getAttribute("aria-selected"), "true");
  summaryTextarea.fire("keydown", keyEvent("Enter"));
  assert.equal(summaryTextarea.value, "Entregas previstas no [[Roadmap Web]]");
  assert.equal(popover.hidden, true, "popover closes after Enter selection");

  // Escape closes popover without closing Resumo editor
  summaryTextarea.value = "Outro [[Road";
  summaryTextarea.selectionStart = summaryTextarea.value.length;
  summaryTextarea.fire("input");
  assert.equal(popover.hidden, false);
  summaryTextarea.fire("keydown", keyEvent("Escape"));
  assert.equal(popover.hidden, true);
  assert.ok(
    page.querySelector(".notes-inline-textarea"),
    "Resumo editor must stay open when Escape only closes popover",
  );

  // 2. Transcript line editor: switch to Texto / Transcrição, Enter selects autocomplete option instead of submitting line
  const transcriptBtn = page
    .querySelectorAll("button")
    .find((el) => el.textContent.includes("Texto / Transcrição"));
  assert.ok(transcriptBtn, "expected Texto / Transcrição button");
  transcriptBtn.fire("click");

  const lineEl = page.querySelector(".notes-line-editable");
  assert.ok(lineEl, "expected editable transcript line");
  lineEl.fire("click");

  const lineTextarea = page.querySelector(".notes-line-textarea");
  assert.ok(lineTextarea, "expected transcript line textarea");
  lineTextarea.value = "Falar sobre [[Road";
  lineTextarea.selectionStart = lineTextarea.value.length;
  lineTextarea.fire("input");

  const lineEditor = page.querySelector(".notes-inline-editor.compact");
  const linePopover = lineEditor?.querySelector(".notes-wikilink-popover");
  assert.ok(linePopover && !linePopover.hidden);
  lineTextarea.fire("keydown", keyEvent("Enter"));
  assert.equal(lineTextarea.value, "Falar sobre [[Roadmap Mobile]]");
  assert.equal(
    invoked.filter(([c]) => c === "notes_update_line").length,
    0,
    "Enter on open popover must not submit the transcript line",
  );

  // 3. Quick text note composer: [[ triggers autocomplete and inserts selection
  const quickTextarea = page.querySelector(".notes-quick-text");
  assert.ok(quickTextarea, "expected quick text note textarea");
  quickTextarea.value = "Ideia ligada a [[Road";
  quickTextarea.selectionStart = quickTextarea.value.length;
  quickTextarea.fire("input");

  const composerEl = page.querySelector(".notes-composer");
  const quickPopover = composerEl?.querySelector(".notes-wikilink-popover");
  assert.ok(quickPopover && !quickPopover.hidden);
  quickTextarea.fire("keydown", keyEvent("Enter"));
  assert.equal(quickTextarea.value, "Ideia ligada a [[Roadmap Mobile]]");
});

test("read view renders solid resolved pills and dashed unresolved pills without breaking click-to-edit", async (t) => {
  const notes = [
    mkNote("n1", {
      title: "Planejamento Q4",
      summary: "Sincronizar com [[Arquitetura Sync|Sync]] e [[Metas 2027]].",
      keyPoints: ["Alinhar com [[Arquitetura Sync]]"],
      lines: [
        {
          id: "n1-l1",
          speaker: "me",
          start: 0,
          end: 2,
          text: "Ver [[Arquitetura Sync]] depois.",
        },
      ],
      linkedNoteIds: ["n2"],
    }),
    mkNote("n2", {
      title: "Arquitetura Sync",
      summary: "Detalhes do sync local-first.",
    }),
  ];

  const { page, invoked } = await mountWithNotes(t, notes);

  const summaryProse = page.querySelector(".notes-summary-prose");
  assert.ok(summaryProse, "expected summary prose");
  const summaryPills = summaryProse.querySelectorAll(".notes-wikilink-pill");
  assert.equal(summaryPills.length, 2);
  assert.equal(summaryPills[0].dataset.wikilinkResolved, "true");
  assert.equal(summaryPills[0].textContent, "Sync");
  assert.equal(summaryPills[1].dataset.wikilinkResolved, "false");
  assert.equal(summaryPills[1].textContent, "Metas 2027");

  // Manual Conexões panel is still present
  assert.ok(
    page.querySelector(".notes-connections"),
    "Conexões panel must remain",
  );
  assert.ok(
    page.querySelector(".notes-link-trigger"),
    "Vincular nota button must remain",
  );

  // Clicking resolved pill opens target note and does NOT open summary inline editor
  let stopped = false;
  summaryPills[0].fire("click", {
    preventDefault() {},
    stopPropagation() {
      stopped = true;
    },
  });
  await flush();
  await flush();
  assert.equal(stopped, true);
  assert.equal(
    page.querySelector(".notes-inline-textarea"),
    null,
    "clicking pill must not open inline editor",
  );
  assert.ok(
    page.textContent.includes("Detalhes do sync local-first."),
    "clicking resolved pill should navigate to target note",
  );

  // Navigate back to n1 via clicking list item, then click unresolved pill
  const n1Btn = page.querySelector('[data-note-id="n1"]');
  assert.ok(n1Btn);
  n1Btn.fire("click");
  await flush();
  await flush();

  const unresolvedPill = page
    .querySelector(".notes-summary-prose")
    ?.querySelectorAll(".notes-wikilink-pill")
    .find((el) => el.dataset.wikilinkResolved === "false");
  assert.ok(unresolvedPill, "expected unresolved Metas 2027 pill");
  unresolvedPill.fire("click", {
    preventDefault() {},
    stopPropagation() {},
  });
  await flush();
  await flush();

  assert.ok(
    invoked.some(
      ([cmd, args]) =>
        cmd === "notes_create_text" && args.title === "Metas 2027",
    ),
    "clicking unresolved pill should create new text note",
  );
  assert.ok(
    invoked.some(
      ([cmd, args]) => cmd === "notes_link" && args.sourceId === "n1",
    ),
    "clicking unresolved pill should link source note to newly created note",
  );

  // Clicking plain prose outside pills still opens inline editor
  const n2Btn = page.querySelector('[data-note-id="n2"]');
  n2Btn.fire("click");
  await flush();
  await flush();
  const n2Prose = page.querySelector(".notes-summary-prose");
  n2Prose.fire("click");
  assert.ok(
    page.querySelector(".notes-inline-textarea"),
    "clicking plain prose must still open inline editor",
  );
});
