import { test } from "node:test";
import assert from "node:assert/strict";
import { tick as flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, internals, sent } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
window.addEventListener = () => {};
document.documentElement = { lang: "en" };
document.visibilityState = "hidden";
Object.getPrototypeOf(root()).disabled = false;
Object.getPrototypeOf(root()).querySelectorAll = function (selector) {
  const tags = selector.split(",").map((tag) => tag.trim().toUpperCase());
  return [...this.walk()].filter((el) => tags.includes(el.tagName));
};
const {
  dictionaryPage,
  snippetsPage,
  hasSnippetPlaceholder,
  previewSnippetText,
} = await import("../src/hub/pages/words.ts");
const { stylesPage } = await import("../src/hub/pages/styles.ts");
const originalInvoke = internals.invoke;
const button = (page, name) =>
  page.find("button").find((b) => {
    const label = b.getAttribute("aria-label") ?? "";
    return (
      b.textContent === name || label === name || label.startsWith(`${name}: `)
    );
  });
const error = (page) => page.querySelector(".hub-warn");

async function fixture(t, render, initial = {}) {
  calls.length = 0;
  const data = {
    words: { words: ["Coucou"], replacements: [] },
    snippets: [{ id: "one", trigger: "signature", text: "Original signature" }],
    styles: [{ id: "mail", name: "Mail", style: "polished" }],
    ...initial,
  };
  let write = async () => {};
  t.mock.method(internals, "invoke", async (cmd, args) => {
    const fallback = await originalInvoke(cmd, args);
    if (cmd === "flow_running_apps") return [{ id: "editor", name: "Editor" }];
    for (const kind of ["words", "snippets", "styles"]) {
      if (cmd === `flow_${kind}`) return structuredClone(data[kind]);
      if (cmd === `flow_set_${kind}`) {
        await write(cmd, args);
        data[kind] = structuredClone(args[kind]);
        return;
      }
    }
    return fallback;
  });
  const page = root();
  const status = { prefs: { cleanup: true, defaultStyle: "natural" } };
  await render(page, {
    hero: root,
    status,
    refresh: async () => status,
    setPrefs: async (change) => change(status.prefs),
  });
  await flush();
  return {
    page,
    data,
    write: (fn) => {
      write = fn;
    },
  };
}

test("dictionary writes wait for disk, prevent duplicate submits and retain input on failure", async (t) => {
  const f = await fixture(t, dictionaryPage);
  const input = f.page.find("input")[0];
  input.value = "Whisper";
  let reject;
  f.write(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  const add = button(f.page, "Add");
  add.fire("click");
  await flush();
  assert.equal(add.disabled, true);
  add.fire("click");
  await flush();
  assert.equal(sent("flow_set_words").length, 1);
  assert.equal(input.value, "Whisper");
  assert.deepEqual(f.data.words.words, ["Coucou"]);
  reject(new Error("Dictionary destination is read-only"));
  await flush();
  assert.equal(add.disabled, false);
  assert.equal(input.value, "Whisper");
  assert.equal(error(f.page).hidden, false);
  assert.match(error(f.page).textContent, /read-only/);
  assert.doesNotMatch(
    f.page.querySelector(".hub-chips").textContent,
    /Whisper/,
  );
  f.write(async () => {});
  add.fire("click");
  await flush();
  assert.deepEqual(f.data.words.words, ["Coucou", "Whisper"]);
  assert.equal(input.value, "");
  assert.equal(error(f.page).hidden, true);
});

test("dictionary deletion and replacement failures keep the saved values and unfinished form", async (t) => {
  const f = await fixture(t, dictionaryPage);
  f.write(async () => {
    throw new Error("Disk full");
  });
  button(f.page, "Delete").fire("click");
  await flush();
  assert.match(f.page.querySelector(".hub-chips").textContent, /Coucou/);
  const [, from, to] = f.page
    .find("input")
    .filter((el) => el.getAttribute("type") !== "search");
  from.value = "cloud code";
  to.value = "Claude Code";
  const add = f.page.find("button").filter((b) => b.textContent === "Add")[1];
  add.fire("click");
  await flush();
  assert.equal(from.value, "cloud code");
  assert.equal(to.value, "Claude Code");
  assert.deepEqual(f.data.words.replacements, []);
  f.write(async () => {});
  add.fire("click");
  await flush();
  assert.equal(f.data.words.replacements.length, 1);
  assert.equal(f.data.words.replacements[0].to, "Claude Code");
  button(f.page, "Delete").fire("click");
  await flush();
  assert.deepEqual(f.data.words.words, []);
  assert.equal(f.data.words.replacements.length, 1);
});

test("a failed snippet edit retains the draft and original list until a successful retry", async (t) => {
  const f = await fixture(t, snippetsPage);
  button(f.page, "Edit").fire("click");
  const text = f.page.find("textarea")[0];
  text.value = "Updated signature";
  f.write(async () => {
    throw new Error("Disk full");
  });
  button(f.page, "Save").fire("click");
  await flush();
  assert.equal(text.value, "Updated signature");
  assert.match(f.page.textContent, /Edit the snippet/);
  assert.match(
    f.page.querySelector(".hub-snippet-text").textContent,
    /Original signature/,
  );
  assert.equal(error(f.page).hidden, false);
  f.write(async () => {});
  button(f.page, "Save").fire("click");
  await flush();
  assert.equal(f.data.snippets[0].text, "Updated signature");
  assert.equal(text.value, "");
  assert.equal(error(f.page).hidden, true);
});

test("a pending snippet save cannot race a second save or clear its draft", async (t) => {
  const f = await fixture(t, snippetsPage);
  f.page.find("input")[0].value = "greeting";
  f.page.find("textarea")[0].value = "Hello there";
  let finish;
  f.write(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const save = button(f.page, "Save");
  save.fire("click");
  await flush();
  save.fire("click");
  await flush();
  assert.equal(sent("flow_set_snippets").length, 1);
  assert.equal(f.page.find("textarea")[0].value, "Hello there");
  assert.equal(save.disabled, true);
  finish();
  await flush();
  assert.equal(f.data.snippets.length, 2);
  assert.equal(save.disabled, false);
});

test("failed snippet deletion keeps the entry and a successful deletion clears its editor", async (t) => {
  const f = await fixture(t, snippetsPage);
  button(f.page, "Edit").fire("click");
  f.write(async () => {
    throw new Error("Disk full");
  });
  button(f.page, "Delete").fire("click");
  await flush();
  assert.match(
    f.page.querySelector(".hub-snippet-text").textContent,
    /Original signature/,
  );
  f.write(async () => {});
  button(f.page, "Delete").fire("click");
  await flush();
  assert.equal(f.data.snippets.length, 0);
  assert.equal(f.page.find("textarea")[0].value, "");
  assert.match(f.page.textContent, /New snippet/);
});

test("a failed app-style change restores the persisted choice and allows retry", async (t) => {
  const f = await fixture(t, stylesPage);
  const appSelect = () => f.page.find("select").at(-1);
  f.write(async () => {
    throw new Error("Styles destination is read-only");
  });
  appSelect().value = "verbatim";
  appSelect().fire("change");
  await flush();
  assert.equal(appSelect().value, "polished");
  assert.equal(f.data.styles[0].style, "polished");
  assert.equal(error(f.page).hidden, false);
  f.write(async () => {});
  appSelect().value = "verbatim";
  appSelect().fire("change");
  await flush();
  assert.equal(f.data.styles[0].style, "verbatim");
  assert.equal(error(f.page).hidden, true);
});

test("adding and deleting app styles leaves the saved list intact when writing fails", async (t) => {
  const f = await fixture(t, stylesPage);
  const add = f.page
    .find("select")
    .find((select) =>
      select
        .find("option")
        .some((option) => option.textContent === "+ Add an app"),
    );
  const initialSelects = f.page.find("select").length;
  f.write(async () => {
    throw new Error("Disk full");
  });
  add.value = "editor\nEditor";
  add.fire("change");
  await flush();
  assert.equal(f.data.styles.length, 1);
  assert.equal(f.page.find("select").length, initialSelects);
  f.write(async () => {});
  add.value = "editor\nEditor";
  add.fire("change");
  await flush();
  assert.deepEqual(f.data.styles[1], {
    id: "editor",
    name: "Editor",
    style: "natural",
  });
  f.write(async () => {
    throw new Error("Disk full");
  });
  button(f.page, "Delete").fire("click");
  await flush();
  assert.equal(f.page.find("select").length, initialSelects + 1);
  f.write(async () => {});
  button(f.page, "Delete").fire("click");
  await flush();
  assert.deepEqual(
    f.data.styles.map((s) => s.id),
    ["editor"],
  );
});

test("a repeated style event does not unlock the editor while its first save is pending", async (t) => {
  const f = await fixture(t, stylesPage);
  let finish;
  f.write(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const choice = f.page.find("select").at(-1);
  choice.value = "verbatim";
  choice.fire("change");
  await flush();
  choice.fire("change");
  await flush();
  assert.equal(sent("flow_set_styles").length, 1);
  assert.equal(f.page.find("select").at(-1).disabled, true);
  finish();
  await flush();
  assert.equal(f.data.styles[0].style, "verbatim");
  assert.equal(f.page.find("select").at(-1).disabled, false);
});

test("choosing who cleans the words saves the engine and says where the text goes", async (t) => {
  const saved = [];
  const status = {
    prefs: { cleanup: true, defaultStyle: "natural", cleanupEngine: "claude" },
    hasClaudeKey: true,
    summaryBackends: {
      claude: "Chave Anthropic",
      chatgpt: "ChatGPT OAuth",
      gemini: null,
      chat: "Claude",
    },
  };
  const f = await fixture(t, (page, ctx) =>
    stylesPage(page, {
      ...ctx,
      status,
      refresh: async () => status,
      setPrefs: async (change) => {
        change(status.prefs);
        saved.push(status.prefs.cleanupEngine);
      },
    }),
  );
  const notes = () =>
    f.page
      .find(".hub-note")
      .map((e) => e.textContent)
      .join("\n");
  assert.match(notes(), /Anthropic/);
  const engine = f.page.find("select").at(0);
  assert.equal(engine.value, "claude");
  engine.value = "chatgpt";
  engine.fire("change");
  await flush();
  assert.deepEqual(saved, ["chatgpt"]);
  assert.match(notes(), /nunca sua voz/);
  assert.doesNotMatch(notes(), /Anthropic/);
  // The page's save error is a .hub-warn too; no warning may show for a connected engine.
  assert.ok(
    f.page
      .find(".hub-warn")
      .every((e) => e.style.display === "none" || e.textContent === ""),
  );
});

test("S01: o modo de disparo da frase-atalho é escolhido, enviado e mostrado; arquivo antigo abre como 'dentro do ditado'", async (t) => {
  const f = await fixture(t, snippetsPage);
  assert.match(f.page.textContent, /Dentro do ditado/);
  assert.doesNotMatch(
    f.page.querySelector(".hub-list-row").textContent,
    /só a frase inteira/,
  );
  const [trigger] = f.page.find("input");
  const [text] = f.page.find("textarea");
  const select = f.page.find("select")[0];
  assert.equal(select.value, "inside");
  trigger.value = "Prompt revisão";
  text.value = "Linha 1\n\nLinha ã ç";
  select.value = "exact";
  select.fire("change");
  button(f.page, "Save").fire("click");
  await flush();
  const sentSnippets = sent("flow_set_snippets").at(-1).snippets;
  assert.equal(sentSnippets.length, 2);
  assert.equal(sentSnippets[1].mode, "exact");
  assert.equal(sentSnippets[1].text, "Linha 1\n\nLinha ã ç");
  assert.equal(sentSnippets[0].mode ?? "inside", "inside");
  assert.match(f.page.textContent, /só a frase inteira/);
});

test("S01: rejeição do backend (colisão ou gatilho vazio) mostra a mensagem em pt-BR e mantém o rascunho e a lista", async (t) => {
  const f = await fixture(t, snippetsPage);
  const [trigger] = f.page.find("input");
  const [text] = f.page.find("textarea");
  trigger.value = "assinatura";
  text.value = "corpo";
  f.write(async () => {
    throw new Error(
      "A frase «assinatura» é igual à de outra frase-atalho exata. Nada foi salvo.",
    );
  });
  button(f.page, "Save").fire("click");
  await flush();
  assert.equal(error(f.page).hidden, false);
  assert.match(error(f.page).textContent, /Nada foi salvo/);
  assert.equal(trigger.value, "assinatura");
  assert.equal(f.data.snippets.length, 1);
  trigger.value = "   ";
  button(f.page, "Save").fire("click");
  await flush();
  assert.match(error(f.page).textContent, /Escreva a frase/);
  assert.equal(f.data.snippets.length, 1);
});

test("dictionary and replacements support accent-insensitive search, inline edit, validation, and offline hints", async (t) => {
  const f = await fixture(t, dictionaryPage, {
    words: {
      words: ["Revisão", "Node.js", "C++"],
      replacements: [
        { id: "r1", from: "cloud code", to: "Claude Code" },
        { id: "r2", from: "revisão", to: "Revisão Geral" },
      ],
    },
  });

  // Duplicate word surfaces clear pt-BR error via pageSave
  const [wordInput, fromInput, toInput] = f.page
    .find("input")
    .filter((el) => el.getAttribute("type") !== "search");
  const [wordSearch, repSearch] = f.page
    .find("input")
    .filter((el) => el.getAttribute("type") === "search");

  wordInput.value = "node.js";
  button(f.page, "Add").fire("click");
  await flush();
  assert.equal(error(f.page).hidden, false);
  assert.match(error(f.page).textContent, /já está no dicionário/);

  // Single-char word triggers offline hint
  wordInput.value = "x";
  wordInput.fire("input");
  const hint = f.page.querySelector(".hub-offline-hint");
  assert.ok(hint);
  assert.equal(hint.hidden, false);
  assert.match(hint.textContent, /Substituição/);
  wordInput.value = "";
  wordInput.fire("input");
  assert.equal(hint.hidden, true);

  // Accent-insensitive filter for words
  wordSearch.value = "revisao";
  wordSearch.fire("input");
  assert.equal(f.page.find(".hub-chip").length, 1);
  assert.match(f.page.querySelector(".hub-chips").textContent, /Revisão/);
  wordSearch.value = "";
  wordSearch.fire("input");
  assert.equal(f.page.find(".hub-chip").length, 3);

  // Empty replacement fields surface clear pt-BR error
  fromInput.value = "apenas ouvido";
  toInput.value = "   ";
  const addRep = f.page
    .find("button")
    .filter((b) => b.textContent === "Add")[1];
  addRep.fire("click");
  await flush();
  assert.equal(error(f.page).hidden, false);
  assert.match(
    error(f.page).textContent,
    /Preencha os campos Ouvido e Escrito/,
  );

  // Overwriting an existing replacement updates it and shows pt-BR feedback
  fromInput.value = "cloud code";
  toInput.value = "Claude Code CLI";
  addRep.fire("click");
  await flush();
  assert.match(
    f.page.querySelector(".hub-status-ok").textContent,
    /atualizada para «Claude Code CLI»/,
  );

  // Accent-insensitive filter for replacements
  repSearch.value = "revisao";
  repSearch.fire("input");
  assert.equal(f.page.find(".hub-list-row").length, 1);
  assert.match(
    f.page.querySelector(".hub-list-row").textContent,
    /Revisão Geral/,
  );

  // Inline Edit on a replacement row
  button(f.page, "Edit").fire("click");
  const editRow = f.page.querySelector(".hub-replacement-edit");
  assert.ok(editRow);
  const [editFrom, editTo] = editRow.find("input");
  assert.equal(editFrom.value, "revisão");
  assert.equal(editTo.value, "Revisão Geral");
  editTo.value = "Revisão Técnica";
  button(editRow, "Save").fire("click");
  await flush();
  assert.equal(f.page.querySelector(".hub-replacement-edit"), null);
  assert.ok(f.data.words.replacements.some((r) => r.to === "Revisão Técnica"));
});

test("stylesPage hides the Claude key warning when Claude Code CLI is available", async (t) => {
  const status = {
    prefs: { cleanup: true, defaultStyle: "natural", cleanupEngine: "claude" },
    hasClaudeKey: false,
    summaryBackends: {
      claude: "Claude Code CLI",
      chatgpt: null,
      gemini: null,
      chat: "Claude",
    },
  };
  const f = await fixture(t, (page, ctx) =>
    stylesPage(page, {
      ...ctx,
      status,
      refresh: async () => status,
      setPrefs: async (change) => {
        change(status.prefs);
      },
    }),
  );
  assert.ok(
    f.page
      .find(".hub-warn")
      .every((e) => e.style.display === "none" || e.textContent === ""),
    "Claude Code CLI should suppress the missing Claude key warning",
  );

  // When neither API key nor Claude Code CLI is available, show the warning.
  const unconfigured = {
    ...status,
    summaryBackends: { ...status.summaryBackends, claude: null },
  };
  const f2 = await fixture(t, (page, ctx) =>
    stylesPage(page, {
      ...ctx,
      status: unconfigured,
      refresh: async () => unconfigured,
      setPrefs: async (change) => {
        change(unconfigured.prefs);
      },
    }),
  );
  const visibleWarns = f2.page
    .find(".hub-warn")
    .filter((e) => e.style.display !== "none" && e.textContent !== "");
  assert.equal(visibleWarns.length, 1);
  assert.match(visibleWarns[0].textContent, /Claude key/);
});

test("empty snippet body surfaces clear pt-BR validation message via pageSave", async (t) => {
  const f = await fixture(t, snippetsPage);
  const [trigger] = f.page.find("input");
  const [text] = f.page.find("textarea");
  trigger.value = "minha frase";
  text.value = "   ";
  button(f.page, "Save").fire("click");
  await flush();
  assert.equal(error(f.page).hidden, false);
  assert.match(error(f.page).textContent, /Escreva o texto que será colado/);
  assert.equal(f.data.snippets.length, 1);
});

test("snippet editor placeholder chips insert at caret and drive live preview with caret marker", async (t) => {
  const f = await fixture(t, snippetsPage, {
    snippets: [
      {
        id: "dyn",
        trigger: "nota",
        text: "Nota {date}: ({cursor})",
        mode: "exact",
      },
    ],
  });
  const [text] = f.page.find("textarea");
  const preview = f.page.querySelector(".hub-snippet-preview");
  const chips = f.page.find(".hub-placeholder-chip");
  assert.deepEqual(
    chips.map((c) => c.textContent),
    ["Data", "Hora", "Data e hora", "Texto copiado", "Cursor"],
  );
  assert.equal(preview.hidden, true);

  // Insere {date} no meio do texto na posição do cursor
  text.value = "Hoje: !";
  text.selectionStart = 6;
  text.selectionEnd = 6;
  button(f.page, "Data").fire("click");
  assert.equal(text.value, "Hoje: {date}!");
  assert.equal(text.selectionStart, 12);
  assert.equal(preview.hidden, false);
  assert.match(
    f.page.querySelector(".hub-snippet-preview-body").textContent,
    /^Hoje: \d{4}-\d{2}-\d{2}!$/,
  );

  // Insere {clipboard} e {cursor} e verifica amostra + marcador do cursor
  button(f.page, "Texto copiado").fire("click");
  button(f.page, "Cursor").fire("click");
  assert.equal(text.value, "Hoje: {date}{clipboard}{cursor}!");
  assert.ok(f.page.querySelector(".hub-snippet-caret"));
  assert.match(
    f.page.querySelector(".hub-snippet-preview-body").textContent,
    /texto copiado/,
  );

  // Texto estático volta a esconder a prévia
  text.value = "Apenas texto {x}";
  text.fire("input");
  assert.equal(preview.hidden, true);

  // Editar um trecho salvo com placeholder mostra a prévia; cancelar esconde
  button(f.page, "Edit").fire("click");
  assert.equal(preview.hidden, false);
  assert.ok(f.page.querySelector(".hub-snippet-caret"));
  button(f.page, "Cancel").fire("click");
  assert.equal(preview.hidden, true);
});

test("previewSnippetText handles escapes, unknown tokens, duplicate cursors, and non-recursive clipboard", () => {
  const fixedNow = new Date(2026, 11, 18, 9, 5, 0);
  assert.equal(hasSnippetPlaceholder("texto comum {x}"), false);
  assert.equal(hasSnippetPlaceholder("dia {date}"), true);
  assert.equal(hasSnippetPlaceholder("literal {{date}}"), true);

  const res = previewSnippetText(
    "{date} {time} | {datetime} | {{date}} {x} | {clipboard} ({cursor}) {cursor}",
    { now: fixedNow, clipboardSample: "{date} {cursor}" },
  );
  assert.equal(
    res.before,
    "2026-12-18 09:05 | 2026-12-18 09:05 | {date} {x} | {date} {cursor} (",
  );
  assert.equal(res.after, ") ");
});

test("dictionaryPage preserves focus on word/replacement deletion and manages inline replacement editor lifecycle", async (t) => {
  const f = await fixture(t, dictionaryPage, {
    words: {
      words: ["Alpha", "Beta"],
      replacements: [
        { id: "r1", from: "cloud code", to: "Claude Code" },
        { id: "r2", from: "super base", to: "Supabase" },
      ],
    },
  });

  // Deleting first word chip moves focus to the next chip's remove button, never document.body
  const firstChipRemove = f.page
    .querySelector(".hub-chips")
    .querySelector('[data-focus-key="dict-word-remove-Alpha"]');
  assert.ok(firstChipRemove);
  assert.equal(firstChipRemove.getAttribute("aria-label"), "Delete: Alpha");
  firstChipRemove.focus();
  firstChipRemove.fire("click");
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "dict-word-remove-Beta",
  );

  // Deleting last word chip moves focus to remaining empty-state control (never document.body)
  const lastChipRemove = f.page
    .querySelector(".hub-chips")
    .querySelector('[data-focus-key="dict-word-remove-Beta"]');
  lastChipRemove.focus();
  lastChipRemove.fire("click");
  await flush();
  assert.notEqual(document.activeElement, document.body);
  assert.ok(document.activeElement);

  // Opening inline replacement edit focuses editFrom
  const editR1 = f.page.querySelector('[data-focus-key="replacement-edit-r1"]');
  assert.ok(editR1);
  assert.equal(
    editR1.getAttribute("aria-label"),
    "Edit: cloud code → Claude Code",
  );
  editR1.focus();
  editR1.fire("click");
  const editRow = f.page.querySelector(".hub-replacement-edit");
  assert.ok(editRow);
  const [editFrom, editTo] = editRow.find("input");
  assert.equal(document.activeElement, editFrom);

  // Pressing Escape on the editor row restores focus to r1's Edit button
  editTo.focus();
  editTo.fire("keydown", { key: "Escape" });
  assert.equal(f.page.querySelector(".hub-replacement-edit"), null);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "replacement-edit-r1",
  );

  // Opening again and clicking Cancel restores focus to r1's Edit button
  document.activeElement.fire("click");
  const cancelEditBtn = f.page.querySelector(
    '[data-focus-key="replacement-edit-cancel-r1"]',
  );
  cancelEditBtn.focus();
  cancelEditBtn.fire("click");
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "replacement-edit-r1",
  );

  // Opening again and clicking Save restores focus to r1's Edit button
  document.activeElement.fire("click");
  const saveEditBtn = f.page.querySelector(
    '[data-focus-key="replacement-edit-save-r1"]',
  );
  saveEditBtn.focus();
  saveEditBtn.fire("click");
  await flush();
  assert.equal(f.page.querySelector(".hub-replacement-edit"), null);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "replacement-edit-r1",
  );

  // Deleting r1 moves focus to r2; deleting r2 (list now empty) moves focus to fallback `from` input
  const [, fromInput] = f.page
    .find("input")
    .filter((el) => el.getAttribute("type") !== "search");
  const delR1 = f.page.querySelector(
    '[data-focus-key="replacement-delete-r1"]',
  );
  assert.equal(
    delR1.getAttribute("aria-label"),
    "Delete: cloud code → Claude Code",
  );
  delR1.focus();
  delR1.fire("click");
  await flush();
  assert.notEqual(document.activeElement, document.body);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "replacement-delete-r2",
  );

  document.activeElement.fire("click");
  await flush();
  assert.equal(document.activeElement, fromInput);
});

test("snippetsPage preserves focus on deletion and restores focus on Cancel and Escape before hiding Cancel", async (t) => {
  const f = await fixture(t, snippetsPage, {
    snippets: [
      { id: "s1", trigger: "sig", text: "Signature", mode: "inside" },
      { id: "s2", trigger: "cal", text: "Calendar", mode: "exact" },
    ],
  });
  const [trigger] = f.page.find("input");

  const editS1 = f.page.querySelector('[data-focus-key="snippet-edit-s1"]');
  assert.ok(editS1);
  assert.equal(editS1.getAttribute("aria-label"), "Edit: sig");
  editS1.focus();
  editS1.fire("click");
  assert.equal(document.activeElement, trigger);

  // Clicking Cancel restores focus to s1's Edit button before hiding Cancel
  const cancelBtn = button(f.page, "Cancel");
  cancelBtn.focus();
  cancelBtn.fire("click");
  assert.equal(cancelBtn.style.display, "none");
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "snippet-edit-s1",
  );

  // Pressing Escape in the form restores focus to s1's Edit button
  document.activeElement.fire("click");
  assert.equal(document.activeElement, trigger);
  trigger.fire("keydown", { key: "Escape" });
  assert.equal(cancelBtn.style.display, "none");
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "snippet-edit-s1",
  );

  // Deleting s1 moves focus to s2's delete button, never document.body
  const delS1 = f.page.querySelector('[data-focus-key="snippet-delete-s1"]');
  assert.equal(delS1.getAttribute("aria-label"), "Delete: sig");
  delS1.focus();
  delS1.fire("click");
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "snippet-delete-s2",
  );
});

test("validation errors bind aria-invalid, aria-describedby, focus first invalid input, and clear on input", async (t) => {
  const f = await fixture(t, dictionaryPage, {
    words: {
      words: ["Coucou"],
      replacements: [{ id: "r1", from: "cloud", to: "Claude" }],
    },
  });
  const [wordInput, fromInput, toInput] = f.page
    .find("input")
    .filter((el) => el.getAttribute("type") !== "search");
  const warn = error(f.page);

  // 1. addWord empty -> binds wordInput
  wordInput.value = "   ";
  button(f.page, "Add").fire("click");
  await flush();
  assert.equal(warn.hidden, false);
  assert.equal(wordInput.getAttribute("aria-invalid"), "true");
  assert.ok(wordInput.getAttribute("aria-describedby")?.includes(warn.id));
  assert.equal(document.activeElement, wordInput);

  // Typing a single char clears validation error and attaches polite offline hint without moving focus
  wordInput.value = "x";
  wordInput.fire("input");
  assert.equal(wordInput.getAttribute("aria-invalid"), null);
  const hint = f.page.querySelector(".hub-offline-hint");
  assert.equal(hint.hidden, false);
  assert.equal(hint.getAttribute("role"), "status");
  assert.equal(hint.getAttribute("aria-live"), "off");
  assert.ok(hint.id);
  assert.equal(wordInput.getAttribute("aria-describedby"), hint.id);
  assert.equal(document.activeElement, wordInput);

  // Duplicate word while offline hint is visible merges both tokens in aria-describedby
  wordInput.value = "Coucou";
  wordInput.fire("input");
  assert.equal(hint.hidden, true);
  assert.equal(wordInput.getAttribute("aria-describedby"), null);
  button(f.page, "Add").fire("click");
  await flush();
  assert.equal(wordInput.getAttribute("aria-invalid"), "true");
  assert.equal(wordInput.getAttribute("aria-describedby"), warn.id);

  // 2. addReplacement missing only `to` -> binds and focuses `to`
  fromInput.value = "cloud code";
  toInput.value = "";
  const addRep = f.page
    .find("button")
    .filter((b) => b.textContent === "Add")[1];
  addRep.fire("click");
  await flush();
  assert.equal(fromInput.getAttribute("aria-invalid"), null);
  assert.equal(toInput.getAttribute("aria-invalid"), "true");
  assert.equal(toInput.getAttribute("aria-describedby"), warn.id);
  assert.equal(document.activeElement, toInput);
  toInput.value = "Claude Code";
  toInput.fire("input");
  assert.equal(toInput.getAttribute("aria-invalid"), null);

  // 3. saveEdit missing both fields -> binds both and focuses editFrom
  f.page.querySelector('[data-focus-key="replacement-edit-r1"]').fire("click");
  const editRow = f.page.querySelector(".hub-replacement-edit");
  const [editFrom, editTo] = editRow.find("input");
  editFrom.value = "";
  editTo.value = "";
  f.page
    .querySelector('[data-focus-key="replacement-edit-save-r1"]')
    .fire("click");
  await flush();
  assert.equal(editFrom.getAttribute("aria-invalid"), "true");
  assert.equal(editTo.getAttribute("aria-invalid"), "true");
  assert.equal(document.activeElement, editFrom);

  // 4. snippetsPage empty trigger & empty body bind respective controls
  const sf = await fixture(t, snippetsPage);
  const [trigger] = sf.page.find("input");
  const [text] = sf.page.find("textarea");
  const sWarn = error(sf.page);

  trigger.value = "";
  text.value = "Body";
  button(sf.page, "Save").fire("click");
  await flush();
  assert.equal(trigger.getAttribute("aria-invalid"), "true");
  assert.equal(trigger.getAttribute("aria-describedby"), sWarn.id);
  assert.equal(document.activeElement, trigger);

  trigger.value = "sig";
  trigger.fire("input");
  assert.equal(trigger.getAttribute("aria-invalid"), null);

  text.value = "   ";
  button(sf.page, "Save").fire("click");
  await flush();
  assert.equal(text.getAttribute("aria-invalid"), "true");
  assert.equal(text.getAttribute("aria-describedby"), sWarn.id);
  assert.equal(document.activeElement, text);
});

test("snippetsPage saves keyboard keyword + autoExpand, validates short/duplicate keywords, toggles global pause, and manages excluded apps", async (t) => {
  const f = await fixture(t, snippetsPage, {
    snippets: [
      {
        id: "existing",
        trigger: "my signature",
        text: "Best regards - {date}",
        keyword: "!sig",
        autoExpand: true,
      },
    ],
  });

  // 1. Existing snippet displays monospace keyword badge
  const badge = f.page.querySelector(".hub-snippet-keyword-badge");
  assert.ok(badge, "monospace keyword badge must be rendered");
  assert.equal(badge.textContent, "!sig");
  assert.equal(badge.classList.contains("is-paused"), false);

  // 2. Creating a snippet with autoExpand ON and < 2 char keyword is blocked
  const [triggerInput, keywordInput] = f.page.find("input");
  const [bodyInput] = f.page.find("textarea");
  const autoExpandToggle = f.page
    .find("button")
    .find((b) => b.getAttribute("aria-label") === "Auto-expandir ao digitar");
  assert.ok(autoExpandToggle, "per-snippet autoExpand switch must exist");

  triggerInput.value = "office address";
  keywordInput.value = "!";
  bodyInput.value = "742 Evergreen Terrace";
  autoExpandToggle.fire("click");
  assert.equal(autoExpandToggle.getAttribute("aria-checked"), "true");
  button(f.page, "Save").fire("click");
  await flush();
  assert.equal(error(f.page).hidden, false);
  assert.match(error(f.page).textContent, /2 caracteres/);
  assert.equal(sent("flow_set_snippets").length, 0);

  // 3. Duplicate keyword (case-insensitive) is blocked
  keywordInput.value = "!SIG";
  button(f.page, "Save").fire("click");
  await flush();
  assert.equal(error(f.page).hidden, false);
  assert.match(error(f.page).textContent, /já está em uso/);
  assert.equal(sent("flow_set_snippets").length, 0);

  // 4. Valid unique keyword saves and renders badge
  keywordInput.value = ";;addr";
  button(f.page, "Save").fire("click");
  await flush();
  assert.equal(error(f.page).hidden, true);
  assert.equal(f.data.snippets.length, 2);
  assert.equal(f.data.snippets[1].keyword, ";;addr");
  assert.equal(f.data.snippets[1].autoExpand, true);
  const badges = [...f.page.walk()].filter((el) =>
    el.classList?.contains("hub-snippet-keyword-badge"),
  );
  assert.equal(badges.length, 2);
  assert.equal(badges[1].textContent, ";;addr");

  // 5. Global keyboard auto-expansion toggle pauses badges and updates prefs
  const globalToggle = f.page
    .find("button")
    .find((b) => b.getAttribute("aria-label") === "Auto-expansão por teclado");
  assert.ok(globalToggle, "global auto-expansion switch must exist");
  assert.equal(globalToggle.getAttribute("aria-checked"), "true");
  globalToggle.fire("click");
  await flush();
  assert.equal(globalToggle.getAttribute("aria-checked"), "false");
  const pausedBadges = [...f.page.walk()].filter((el) =>
    el.classList?.contains("hub-snippet-keyword-badge"),
  );
  assert.ok(
    pausedBadges.every((b) => b.classList.contains("is-paused")),
    "all keyword badges should appear paused when global auto-expansion is off",
  );

  // 6. Excluded apps panel adds and removes apps and updates header button count
  const excludedBtn = f.page.querySelector(".hub-snippet-excluded-btn");
  assert.ok(excludedBtn);
  assert.match(excludedBtn.textContent, /Apps excluídos \(0\)/);
  excludedBtn.fire("click");
  await flush();
  const addAppInput = f.page
    .find("input")
    .find((el) => el.getAttribute("aria-label") === "Adicionar app excluído");
  assert.ok(addAppInput, "excluded app input must appear when panel opens");
  addAppInput.value = "windowsterminal.exe";
  button(f.page, "Adicionar").fire("click");
  await flush();
  assert.match(excludedBtn.textContent, /Apps excluídos \(1\)/);
  const removeBtn = f.page
    .find("button")
    .find(
      (b) =>
        b.getAttribute("aria-label") ===
        "Remover app excluído: windowsterminal",
    );
  assert.ok(removeBtn, "excluded app chip remove button must exist");
  removeBtn.fire("click");
  await flush();
  assert.match(excludedBtn.textContent, /Apps excluídos \(0\)/);
});
