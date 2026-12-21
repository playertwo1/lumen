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
  page
    .find("button")
    .find(
      (b) => b.textContent === name || b.getAttribute("aria-label") === name,
    );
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
    ["{date}", "{time}", "{datetime}", "{clipboard}", "{cursor}"],
  );
  assert.equal(preview.hidden, true);

  // Insere {date} no meio do texto na posição do cursor
  text.value = "Hoje: !";
  text.selectionStart = 6;
  text.selectionEnd = 6;
  button(f.page, "{date}").fire("click");
  assert.equal(text.value, "Hoje: {date}!");
  assert.equal(text.selectionStart, 12);
  assert.equal(preview.hidden, false);
  assert.match(
    f.page.querySelector(".hub-snippet-preview-body").textContent,
    /^Hoje: \d{4}-\d{2}-\d{2}!$/,
  );

  // Insere {clipboard} e {cursor} e verifica amostra + marcador do cursor
  button(f.page, "{clipboard}").fire("click");
  button(f.page, "{cursor}").fire("click");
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
