// Dictionary (names Coucou always spells right, and replacements) and
// Snippets (say a short phrase, paste a whole text). Port of FlowHubWords.swift.

import { h, clear } from "../../views/dom";
import { t } from "../../i18n/i18n";
import { announce } from "../../core/live-region";
import {
  FlowBridge,
  type Replacement,
  type Snippet,
  type SnippetMode,
  canMatchOffline,
  matchesSearch,
} from "../../core/flow";
import type { HubContext } from "../shell";
import { pageSave } from "../save";
import {
  button,
  card,
  emptyState,
  icon,
  iconButton,
  label,
  select,
} from "../ui";

const OFFLINE_HINT =
  "Termos de um único caractere ou só símbolos não se aplicam offline no dicionário. Use uma regra de Substituição.";

function newId(): string {
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 8)}`;
}

function input(placeholder: string, onEnter?: () => void): HTMLInputElement {
  const el = h("input", {
    class: "hub-input",
    placeholder,
  }) as HTMLInputElement;
  if (onEnter)
    el.addEventListener("keydown", (e) => e.key === "Enter" && onEnter());
  return el;
}

export async function dictionaryPage(page: HTMLElement, ctx: HubContext) {
  const data = (await FlowBridge.words()) ?? { words: [], replacements: [] };
  let words = data.words;
  let replacements: Replacement[] = data.replacements;
  let wordQuery = "";
  let replacementQuery = "";
  let editingReplacementId: string | null = null;

  page.append(
    ctx.hero(
      "dictionary",
      t("Dictionary"),
      t("Names and words Coucou must always spell right."),
    ),
  );
  const write = pageSave(page);
  const notice = h("div", {
    class: "hub-status-ok",
    role: "status",
    "aria-live": "polite",
  });
  notice.hidden = true;
  page.append(notice);

  const showNotice = (msg: string) => {
    notice.textContent = msg;
    notice.hidden = !msg;
    if (msg) announce(msg, { politeness: "polite" });
  };

  const fail = (msg: string) => {
    showNotice("");
    return write(async () => {
      throw new Error(msg);
    });
  };

  const save = async (next: typeof data, okMessage = "") => {
    showNotice("");
    if ((await write(() => FlowBridge.setWords(next))) !== "saved")
      return false;
    words = next.words;
    replacements = next.replacements;
    drawWords();
    drawReplacements();
    if (okMessage) showNotice(okMessage);
    return true;
  };

  // ── Words ──
  const chips = h("div", { class: "hub-chips" });
  const wordHint = h("div", { class: "hub-note hub-offline-hint" });
  wordHint.hidden = true;
  const wordInput = input(t("Add a word, e.g. Supabase"), () => addWord());
  wordInput.setAttribute("aria-label", t("Add a word, e.g. Supabase"));
  const updateWordHint = () => {
    const val = (wordInput.value ?? "").trim();
    const showInputHint = Boolean(val) && !canMatchOffline(val);
    const hasNonOfflineSaved = words.some((w) => !canMatchOffline(w));
    if (showInputHint || hasNonOfflineSaved) {
      wordHint.textContent = OFFLINE_HINT;
      wordHint.hidden = false;
    } else {
      wordHint.textContent = "";
      wordHint.hidden = true;
    }
  };
  wordInput.addEventListener("input", updateWordHint);

  const wordSearch = h("input", {
    class: "hub-input hub-filter-input",
    type: "search",
    placeholder: "Filtrar palavras",
    "aria-label": "Filtrar palavras",
  }) as HTMLInputElement;
  wordSearch.addEventListener("input", () => {
    wordQuery = (wordSearch.value ?? "").trim();
    drawWords();
  });

  const addWord = async () => {
    const w = (wordInput.value ?? "").trim();
    if (!w) {
      await fail("Escreva uma palavra para adicionar. Nada foi salvo.");
      return;
    }
    if (words.some((x) => x.toLowerCase() === w.toLowerCase())) {
      await fail(`A palavra «${w}» já está no dicionário. Nada foi salvo.`);
      return;
    }
    if (await save({ words: [...words, w], replacements })) {
      wordInput.value = "";
      updateWordHint();
    }
  };
  const drawWords = () => {
    clear(chips);
    updateWordHint();
    if (words.length === 0) {
      const emptyCard = emptyState(
        "Nenhuma palavra no dicionário",
        t("No word yet. Add the names, brands and jargon Coucou gets wrong."),
        [
          button(
            "Adicionar palavra",
            () => {
              wordInput.focus?.();
            },
            "",
            true,
          ),
        ],
      );
      emptyCard.classList.add("hub-state-compact");
      chips.append(emptyCard);
      return;
    }
    const filtered = wordQuery
      ? words.filter((w) => matchesSearch(w, wordQuery))
      : words;
    if (filtered.length === 0) {
      const emptyCard = emptyState(
        "Nenhuma palavra encontrada.",
        "Tente outro termo ou limpe o filtro para ver todo o dicionário.",
        [
          button(
            "Limpar filtro",
            () => {
              wordSearch.value = "";
              wordQuery = "";
              drawWords();
              wordSearch.focus?.();
            },
            "",
            true,
          ),
        ],
      );
      emptyCard.classList.add("hub-state-compact");
      chips.append(emptyCard);
      return;
    }
    for (const w of filtered) {
      const remove = h("button", {
        type: "button",
        title: t("Delete"),
        "aria-label": t("Delete"),
      });
      remove.append(icon("x"));
      remove.addEventListener("click", () => {
        void save({ words: words.filter((x) => x !== w), replacements });
      });
      const offlineOk = canMatchOffline(w);
      chips.append(
        h(
          "span",
          {
            class: offlineOk ? "hub-chip" : "hub-chip hub-chip-hint",
            ...(offlineOk ? {} : { title: OFFLINE_HINT }),
          },
          h("span", { text: w }),
          remove,
        ),
      );
    }
  };
  wordInput.style.flex = "1";
  const wordsCard = card(
    h(
      "div",
      { class: "hub-row" },
      wordInput,
      button(t("Add"), addWord, "primary"),
    ),
    h("div", { class: "hub-filter-row" }, wordSearch),
    wordHint,
    chips,
  );
  wordsCard.dataset.anchor = "flow.dictionary";
  page.append(wordsCard);
  drawWords();

  // ── Replacements ──
  page.append(
    label(t("Replacements")),
    h("div", {
      class: "hub-note",
      style: "margin-top:-10px",
      text: t(
        "When Coucou hears the words on the left, it writes the ones on the right.",
      ),
    }),
  );
  const list = h("div", {});
  const from = input(t("Heard, e.g. cloud code"));
  from.setAttribute("aria-label", t("Heard, e.g. cloud code"));
  const to = input(t("Written, e.g. Claude Code"), () => addReplacement());
  to.setAttribute("aria-label", t("Written, e.g. Claude Code"));
  const replacementSearch = h("input", {
    class: "hub-input hub-filter-input",
    type: "search",
    placeholder: "Filtrar substituições",
    "aria-label": "Filtrar substituições",
  }) as HTMLInputElement;
  replacementSearch.addEventListener("input", () => {
    replacementQuery = (replacementSearch.value ?? "").trim();
    drawReplacements();
  });

  const addReplacement = async () => {
    const f = (from.value ?? "").trim();
    const w = (to.value ?? "").trim();
    if (!f || !w) {
      await fail("Preencha os campos Ouvido e Escrito. Nada foi salvo.");
      return;
    }
    const existing = replacements.find(
      (r) => r.from.toLowerCase() === f.toLowerCase(),
    );
    const overwriteMsg = existing
      ? `Substituição anterior para «${existing.from}» foi atualizada para «${w}».`
      : "";
    if (
      await save(
        {
          words,
          replacements: [
            ...replacements.filter(
              (r) => r.from.toLowerCase() !== f.toLowerCase(),
            ),
            { id: newId(), from: f, to: w },
          ],
        },
        overwriteMsg,
      )
    ) {
      from.value = "";
      to.value = "";
    }
  };
  const drawReplacements = () => {
    clear(list);
    const filtered = replacementQuery
      ? replacements.filter((r) =>
          matchesSearch(`${r.from} ${r.to}`, replacementQuery),
        )
      : replacements;
    if (replacements.length > 0 && filtered.length === 0) {
      const emptyCard = emptyState(
        "Nenhuma substituição encontrada.",
        "Tente outro termo ou limpe o filtro para ver todas as substituições.",
        [
          button(
            "Limpar filtro",
            () => {
              replacementSearch.value = "";
              replacementQuery = "";
              drawReplacements();
              replacementSearch.focus?.();
            },
            "",
            true,
          ),
        ],
      );
      emptyCard.classList.add("hub-state-compact");
      list.append(emptyCard);
      return;
    }
    for (const r of filtered) {
      if (editingReplacementId === r.id) {
        const editFrom = input("Ouvido");
        editFrom.value = r.from;
        editFrom.setAttribute("aria-label", "Ouvido");
        const saveEdit = async () => {
          const f = (editFrom.value ?? "").trim();
          const w = (editTo.value ?? "").trim();
          if (!f || !w) {
            await fail("Preencha os campos Ouvido e Escrito. Nada foi salvo.");
            return;
          }
          const collision = replacements.find(
            (x) => x.id !== r.id && x.from.toLowerCase() === f.toLowerCase(),
          );
          const next = replacements
            .filter((x) => x.id !== collision?.id)
            .map((x) => (x.id === r.id ? { ...x, from: f, to: w } : x));
          const overwriteMsg = collision
            ? `Substituição anterior para «${collision.from}» foi substituída por «${w}».`
            : "";
          if (await save({ words, replacements: next }, overwriteMsg)) {
            editingReplacementId = null;
            drawReplacements();
          }
        };
        const editTo = input("Escrito", () => void saveEdit());
        editTo.value = r.to;
        editTo.setAttribute("aria-label", "Escrito");
        const onKey = (e: KeyboardEvent) => {
          if (e.key === "Escape") {
            editingReplacementId = null;
            drawReplacements();
          }
        };
        editFrom.addEventListener("keydown", onKey);
        editTo.addEventListener("keydown", onKey);
        list.append(
          h(
            "div",
            { class: "hub-list-row hub-replacement-edit" },
            h(
              "div",
              { class: "grow hub-pair" },
              editFrom,
              h("span", { class: "arrow", text: "→" }),
              editTo,
              h(
                "div",
                { class: "hub-inline-actions" },
                button(
                  t("Cancel"),
                  () => {
                    editingReplacementId = null;
                    drawReplacements();
                  },
                  "subtle",
                  true,
                ),
                button(t("Save"), () => void saveEdit(), "primary", true),
              ),
            ),
          ),
        );
        continue;
      }
      list.append(
        h(
          "div",
          { class: "hub-list-row" },
          h(
            "div",
            { class: "grow hub-pair" },
            h("span", { text: r.from }),
            h("span", { class: "arrow", text: "→" }),
            h("b", { text: r.to, style: "font-weight:600" }),
            h(
              "div",
              { class: "hub-inline-actions" },
              iconButton("pencil", t("Edit"), () => {
                editingReplacementId = r.id;
                drawReplacements();
              }),
              iconButton("trash", t("Delete"), () => {
                void save({
                  words,
                  replacements: replacements.filter((x) => x.id !== r.id),
                }).then((ok) => {
                  if (ok && editingReplacementId === r.id) {
                    editingReplacementId = null;
                  }
                });
              }),
            ),
          ),
        ),
      );
    }
  };
  page.append(
    card(
      h(
        "div",
        { class: "hub-pair" },
        from,
        h("span", { class: "arrow", text: "→" }),
        to,
        button(t("Add"), addReplacement),
      ),
      h("div", { class: "hub-filter-row" }, replacementSearch),
      list,
    ),
  );
  drawReplacements();
}

export async function snippetsPage(page: HTMLElement, ctx: HubContext) {
  let snippets: Snippet[] = (await FlowBridge.snippets()) ?? [];
  page.append(
    ctx.hero(
      "snippets",
      t("Snippets"),
      t(
        "Say the trigger while dictating: Coucou pastes the whole text in its place.",
      ),
    ),
  );
  const write = pageSave(page);
  const save = async (next: Snippet[]) => {
    if ((await write(() => FlowBridge.setSnippets(next))) !== "saved")
      return false;
    snippets = next;
    draw();
    return true;
  };

  let editing: Snippet | null = null;
  const formTitle = h("div", { style: "font:700 14px var(--font)" });
  const trigger = h("input", {
    class: "hub-input",
    placeholder: t("What you say, e.g. my signature"),
  }) as HTMLInputElement;
  const text = h("textarea", {
    class: "hub-textarea",
    placeholder: t("The text Coucou pastes"),
  }) as HTMLTextAreaElement;
  const modeLabels: [SnippetMode, string][] = [
    ["inside", "Dentro do ditado"],
    ["exact", "Só quando for a frase inteira"],
  ];
  let mode: SnippetMode = "inside";
  const modeSelect = select(modeLabels, mode, (v) => {
    mode = v;
  });
  const cancel = button(t("Cancel"), () => edit(null));
  const saveButton = button(
    t("Save"),
    async () => {
      const tr = trigger.value.trim();
      const tx = text.value;
      if (!tr) {
        await write(async () => {
          throw new Error(
            "Escreva a frase que você vai dizer. Nada foi salvo.",
          );
        });
        return;
      }
      if (!tx.trim()) {
        await write(async () => {
          throw new Error("Escreva o texto que será colado. Nada foi salvo.");
        });
        return;
      }
      const currentEditing = editing;
      const next = currentEditing
        ? snippets.map((s) =>
            s.id === currentEditing.id
              ? { ...s, trigger: tr, text: tx, mode }
              : s,
          )
        : [...snippets, { id: newId(), trigger: tr, text: tx, mode }];
      if (await save(next)) edit(null);
    },
    "primary",
  );
  const edit = (s: Snippet | null) => {
    editing = s;
    formTitle.textContent = s ? t("Edit the snippet") : t("New snippet");
    trigger.value = s?.trigger ?? "";
    text.value = s?.text ?? "";
    mode = s?.mode ?? "inside";
    modeSelect.value = mode;
    cancel.style.display = s ? "" : "none";
  };
  page.append(
    card(
      formTitle,
      h(
        "div",
        { class: "hub-row" },
        h("span", {
          class: "hub-note",
          style: "width:80px",
          text: t("You say"),
        }),
        trigger,
      ),
      h(
        "div",
        { class: "hub-row" },
        h("span", { class: "hub-note", style: "width:80px", text: "Disparar" }),
        modeSelect,
      ),
      text,
      h(
        "div",
        { class: "hub-row", style: "justify-content:flex-end" },
        cancel,
        saveButton,
      ),
    ),
  );
  trigger.style.flex = "1";
  edit(null);

  const list = h("div", {});
  const listCard = card(list);
  listCard.dataset.anchor = "flow.snippets";
  page.append(listCard);
  const draw = () => {
    clear(list);
    if (snippets.length === 0) {
      const emptyCard = emptyState(
        "Nenhum trecho criado ainda",
        t(
          "No snippet yet. Your booking link, your signature, your address: say a few words, get the whole text.",
        ),
        [
          button(
            "Criar primeiro trecho",
            () => {
              edit(null);
              trigger.focus?.();
            },
            "primary",
            true,
          ),
        ],
      );
      emptyCard.classList.add("hub-state-compact");
      list.append(emptyCard);
      return;
    }
    for (const s of snippets) {
      list.append(
        h(
          "div",
          { class: "hub-list-row" },
          h(
            "div",
            { class: "grow" },
            h("div", {
              style: "font:600 13.5px var(--font)",
              text: `« ${s.trigger} »${s.mode === "exact" ? " · só a frase inteira" : ""}`,
            }),
            h("div", { class: "hub-snippet-text", text: s.text }),
          ),
          iconButton("pencil", t("Edit"), () => {
            edit(s);
            trigger.focus();
          }),
          iconButton("trash", t("Delete"), async () => {
            if (
              (await save(snippets.filter((x) => x.id !== s.id))) &&
              editing?.id === s.id
            )
              edit(null);
          }),
        ),
      );
    }
  };
  draw();
}
