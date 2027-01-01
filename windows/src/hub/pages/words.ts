// Dictionary (names Coucou always spells right, and replacements) and
// Snippets (say a short phrase, paste a whole text). Port of FlowHubWords.swift.

import {
  canMatchOffline,
  FlowBridge,
  type FlowPrefs,
  matchesSearch,
  type Replacement,
  type Snippet,
  type SnippetMode,
} from "../../core/flow";
import { liveBannerSlot } from "../../core/live-region";
import { userErrorText } from "../../core/user-error";
import { t, tl } from "../../i18n/runtime";
import { redrawPreservingFocus } from "../../views/a11y";
import { clear, h } from "../../views/dom";
import { mountFlowAssetChrome } from "../flow-transfer";
import { createPrefsSaver } from "../prefs-save";
import type { HubContext } from "../shell";
import {
  button,
  card,
  createInlineEditorScope,
  emptyState,
  errorState,
  fieldRow,
  icon,
  iconButton,
  label,
  loadingState,
  select,
  setContextualLabel,
  statusBadge,
  textArea,
  textInput,
} from "../ui";

const OFFLINE_HINT =
  "Termos de um único caractere ou só símbolos não se aplicam offline no dicionário. Use uma regra de Substituição.";

let nextOfflineHintId = 0;

export interface SnippetPlaceholder {
  token: string;
  label: string;
  description: string;
}

export const SNIPPET_PLACEHOLDERS: readonly SnippetPlaceholder[] = [
  { token: "{date}", label: "Data", description: "Data atual (AAAA-MM-DD)" },
  { token: "{time}", label: "Hora", description: "Hora atual (HH:MM)" },
  {
    token: "{datetime}",
    label: "Data e hora",
    description: "Data e hora atuais",
  },
  {
    token: "{clipboard}",
    label: "Texto copiado",
    description: "Texto copiado na área de transferência",
  },
  {
    token: "{cursor}",
    label: "Cursor",
    description: "Posição do cursor após colar",
  },
];

const KNOWN_PLACEHOLDER_NAMES = [
  "date",
  "time",
  "datetime",
  "clipboard",
  "cursor",
] as const;

const DEFAULT_CLIPBOARD_SAMPLE = "texto copiado";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function matchEscapedToken(
  body: string,
  index: number,
): { name: string; len: number } | null {
  if (!body.startsWith("{{", index)) return null;
  for (const name of KNOWN_PLACEHOLDER_NAMES) {
    if (body.startsWith(`${name}}}`, index + 2)) {
      return { name, len: name.length + 4 };
    }
  }
  return null;
}

function matchToken(
  body: string,
  index: number,
): { name: (typeof KNOWN_PLACEHOLDER_NAMES)[number]; len: number } | null {
  if (body[index] !== "{") return null;
  for (const name of KNOWN_PLACEHOLDER_NAMES) {
    if (body.startsWith(`${name}}`, index + 1)) {
      return { name, len: name.length + 2 };
    }
  }
  return null;
}

export function hasSnippetPlaceholder(body: string): boolean {
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== "{") continue;
    if (matchEscapedToken(body, i) || matchToken(body, i)) return true;
  }
  return false;
}

export function previewSnippetText(
  body: string,
  opts: { now?: Date; clipboardSample?: string } = {},
): { before: string; after: string | null } {
  const now = opts.now ?? new Date();
  const dateStr = `${String(now.getFullYear()).padStart(4, "0")}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const timeStr = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  const dateTimeStr = `${dateStr} ${timeStr}`;
  const clipboardSample = opts.clipboardSample ?? DEFAULT_CLIPBOARD_SAMPLE;

  let before = "";
  let after: string | null = null;
  const append = (chunk: string) => {
    if (after === null) before += chunk;
    else after += chunk;
  };

  let i = 0;
  while (i < body.length) {
    if (body[i] === "{") {
      const escaped = matchEscapedToken(body, i);
      if (escaped) {
        append(`{${escaped.name}}`);
        i += escaped.len;
        continue;
      }
      const token = matchToken(body, i);
      if (token) {
        switch (token.name) {
          case "date":
            append(dateStr);
            break;
          case "time":
            append(timeStr);
            break;
          case "datetime":
            append(dateTimeStr);
            break;
          case "clipboard":
            append(clipboardSample);
            break;
          case "cursor":
            if (after === null) after = "";
            break;
        }
        i += token.len;
        continue;
      }
    }
    append(body[i]);
    i += 1;
  }
  return { before, after };
}

export function insertSnippetPlaceholder(
  textarea: HTMLTextAreaElement,
  token: string,
): string {
  const value = textarea.value ?? "";
  const start =
    typeof textarea.selectionStart === "number"
      ? textarea.selectionStart
      : value.length;
  const end =
    typeof textarea.selectionEnd === "number" ? textarea.selectionEnd : start;
  const next = `${value.slice(0, start)}${token}${value.slice(end)}`;
  textarea.value = next;
  const caret = start + token.length;
  textarea.setSelectionRange?.(caret, caret);
  try {
    textarea.selectionStart = caret;
    textarea.selectionEnd = caret;
  } catch {
    // Alguns ambientes de DOM simulado não permitem atribuir selectionStart/End.
  }
  textarea.focus?.();
  return next;
}

function newId(): string {
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 8)}`;
}

export async function dictionaryPage(page: HTMLElement, ctx: HubContext) {
  const loading = loadingState(t("Loading dictionary…"));
  page.append(loading);
  let data: Awaited<ReturnType<typeof FlowBridge.words>>;
  try {
    data = await FlowBridge.words();
  } catch (err) {
    const detail = userErrorText(
      err,
      t("Could not load the dictionary. Try again."),
      { context: "hub.dictionary.load" },
    );
    page.replaceChildren(
      errorState(t("Could not load the dictionary"), detail, () => {
        page.replaceChildren();
        void dictionaryPage(page, ctx);
      }),
    );
    return;
  }
  loading.remove();
  const resolvedData = data ?? { words: [], replacements: [] };
  let words = resolvedData.words;
  let replacements: Replacement[] = resolvedData.replacements;
  let wordQuery = "";
  let replacementQuery = "";
  let editingReplacementId: string | null = null;

  const { write, showError, undo, showNotice, transfer } = mountFlowAssetChrome(
    page,
    ctx,
    {
      kind: "dictionary",
      title: t("Dictionary"),
      subtitle: t("Names and words Coucou must always spell right."),
      appendPreview: false,
      onImported: async () => {
        const fresh = (await FlowBridge.words()) ?? {
          words: [],
          replacements: [],
        };
        words = fresh.words;
        replacements = fresh.replacements;
        drawWords();
        drawReplacements();
      },
    },
  );

  const showValidationError = (
    msg: string,
    controls: Element | Iterable<Element | null | undefined>,
  ) => {
    showNotice("");
    showError(msg, {
      controls,
      focusFirst: true,
      clearOnInput: true,
    });
  };

  const save = async (next: typeof resolvedData, okMessage = "") => {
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
  const wordHintId = `hub-offline-hint-${++nextOfflineHintId}`;
  const wordHint = liveBannerSlot({
    class: "hub-note hub-offline-hint",
    politeness: "polite",
    hideWhenEmpty: true,
    attrs: { id: wordHintId },
  });
  const wordField = textInput(tl("Add a word"), {
    placeholder: tl("Add a word, e.g. Supabase"),
    fieldStyle: "flex:1",
    onEnter: () => void addWord(),
  });
  const wordInput = wordField.input;
  const syncWordHintDescribedBy = (visible: boolean) => {
    const existing = wordInput.getAttribute("aria-describedby")?.trim();
    const tokens = existing ? existing.split(/\s+/) : [];
    if (visible) {
      if (!tokens.includes(wordHintId)) {
        tokens.push(wordHintId);
        wordInput.setAttribute("aria-describedby", tokens.join(" "));
      }
    } else {
      const remaining = tokens.filter((id) => id !== wordHintId);
      if (remaining.length > 0) {
        wordInput.setAttribute("aria-describedby", remaining.join(" "));
      } else {
        wordInput.removeAttribute("aria-describedby");
      }
    }
  };
  const updateWordHint = () => {
    const val = (wordInput.value ?? "").trim();
    const showInputHint = Boolean(val) && !canMatchOffline(val);
    const hasNonOfflineSaved = words.some((w) => !canMatchOffline(w));
    if (showInputHint || hasNonOfflineSaved) {
      wordHint.show(OFFLINE_HINT);
      syncWordHintDescribedBy(true);
    } else {
      wordHint.clear();
      syncWordHintDescribedBy(false);
    }
  };
  wordInput.addEventListener("input", updateWordHint);

  const wordSearchField = textInput("Filtrar palavras", {
    type: "search",
    placeholder: "Filtrar palavras",
    inputClass: "hub-input hub-filter-input",
    fieldStyle: "flex:1",
    visuallyHiddenLabel: true,
    onInput: () => {
      wordQuery = (wordSearchField.input.value ?? "").trim();
      drawWords();
    },
  });
  const addWord = async () => {
    const w = (wordInput.value ?? "").trim();
    if (!w) {
      showValidationError(
        "Escreva uma palavra para adicionar. Nada foi salvo.",
        wordInput,
      );
      return;
    }
    if (words.some((x) => x.toLowerCase() === w.toLowerCase())) {
      showValidationError(
        `A palavra «${w}» já está no dicionário. Nada foi salvo.`,
        wordInput,
      );
      return;
    }
    if (await save({ words: [...words, w], replacements })) {
      wordInput.value = "";
      updateWordHint();
    }
  };
  const wordFilterRow = h(
    "div",
    { class: "hub-filter-row" },
    wordSearchField.el,
  );
  const drawWords = () => {
    updateWordHint();
    wordFilterRow.hidden = words.length === 0 && !wordQuery;
    redrawPreservingFocus(
      chips,
      () => {
        if (words.length === 0) {
          const emptyCard = emptyState(
            "Nenhuma palavra no dicionário",
            t(
              "No word yet. Add the names, brands and jargon Coucou gets wrong.",
            ),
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
                  wordSearchField.input.value = "";
                  wordQuery = "";
                  drawWords();
                  wordSearchField.input.focus?.();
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
            class: "hit-target",
            title: t("Delete"),
            "data-focus-key": `dict-word-remove-${encodeURIComponent(w)}`,
          });
          setContextualLabel(remove, t("Delete"), w);
          remove.append(icon("x"));
          remove.addEventListener("click", () => {
            const index = words.indexOf(w);
            void save({
              words: words.filter((x) => x !== w),
              replacements,
            }).then((ok) => {
              if (!ok) return;
              undo.show(
                `Palavra «${w}» removida.`,
                async () => {
                  if (words.some((x) => x.toLowerCase() === w.toLowerCase()))
                    return true;
                  const restored = [...words];
                  restored.splice(
                    Math.max(0, Math.min(index, restored.length)),
                    0,
                    w,
                  );
                  return save({ words: restored, replacements });
                },
                `Palavra «${w}» restaurada.`,
              );
            });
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
      },
      { fallback: () => (wordQuery ? wordSearchField.input : wordInput) },
    );
  };
  const wordsCard = card(
    h(
      "div",
      { class: "hub-row", style: "align-items:flex-end" },
      wordField.el,
      button(t("Add"), addWord, "primary"),
    ),
    transfer.previewEl,
    wordFilterRow,
    wordHint.el,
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
      text: t(
        "When Coucou hears the words on the left, it writes the ones on the right.",
      ),
    }),
  );
  const list = h("div", { class: "hub-replacements-list" });
  const fromField = textInput(tl("Heard"), {
    placeholder: tl("Heard, e.g. cloud code"),
  });
  const toField = textInput(tl("Written"), {
    placeholder: tl("Written, e.g. Claude Code"),
    onEnter: () => void addReplacement(),
  });
  const from = fromField.input;
  const to = toField.input;
  const replacementSearchField = textInput("Filtrar substituições", {
    type: "search",
    placeholder: "Filtrar substituições",
    inputClass: "hub-input hub-filter-input",
    fieldStyle: "flex:1",
    visuallyHiddenLabel: true,
    onInput: () => {
      replacementQuery = (replacementSearchField.input.value ?? "").trim();
      drawReplacements();
    },
  });
  const replacementEditor = createInlineEditorScope();
  let focusReplacementEditor = false;
  const closeReplacementEdit = (restoreFocus: boolean) => {
    editingReplacementId = null;
    focusReplacementEditor = false;
    drawReplacements();
    replacementEditor.close(restoreFocus);
  };
  const addReplacement = async () => {
    const f = (from.value ?? "").trim();
    const w = (to.value ?? "").trim();
    if (!f || !w) {
      const invalid = [!f ? from : null, !w ? to : null].filter(
        (el): el is HTMLInputElement => el !== null,
      );
      showValidationError(
        "Preencha os campos Ouvido e Escrito. Nada foi salvo.",
        invalid,
      );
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
  const replacementFilterRow = h(
    "div",
    { class: "hub-filter-row" },
    replacementSearchField.el,
  );
  const drawReplacements = () => {
    replacementFilterRow.hidden =
      replacements.length === 0 && !replacementQuery;
    redrawPreservingFocus(
      list,
      () => {
        if (replacements.length === 0) {
          if (replacementEditor.active) {
            replacementEditor.close(false);
          }
          list.append(
            h("div", {
              class: "hub-note",
              text: t("No replacements yet"),
            }),
          );
          return;
        }
        const filtered = replacementQuery
          ? replacements.filter((r) =>
              matchesSearch(`${r.from} ${r.to}`, replacementQuery),
            )
          : replacements;
        if (replacements.length > 0 && filtered.length === 0) {
          if (replacementEditor.active) {
            replacementEditor.close(false);
          }
          const emptyCard = emptyState(
            "Nenhuma substituição encontrada.",
            "Tente outro termo ou limpe o filtro para ver todas as substituições.",
            [
              button(
                "Limpar filtro",
                () => {
                  replacementSearchField.input.value = "";
                  replacementQuery = "";
                  drawReplacements();
                  replacementSearchField.input.focus?.();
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
        let editorRow: HTMLElement | null = null;
        let editorInput: HTMLInputElement | null = null;
        let editorId: string | null = null;
        for (const r of filtered) {
          if (editingReplacementId === r.id) {
            const editFromField = textInput(tl("Heard"), {
              placeholder: tl("Heard"),
              value: r.from,
              visuallyHiddenLabel: true,
            });
            const editFrom = editFromField.input;
            editFrom.setAttribute(
              "data-focus-key",
              `replacement-edit-from-${r.id}`,
            );
            const saveEdit = async () => {
              const f = (editFrom.value ?? "").trim();
              const w = (editTo.value ?? "").trim();
              if (!f || !w) {
                const invalid = [
                  !f ? editFrom : null,
                  !w ? editTo : null,
                ].filter((el): el is HTMLInputElement => el !== null);
                showValidationError(
                  "Preencha os campos Ouvido e Escrito. Nada foi salvo.",
                  invalid,
                );
                return;
              }
              const collision = replacements.find(
                (x) =>
                  x.id !== r.id && x.from.toLowerCase() === f.toLowerCase(),
              );
              const next = replacements
                .filter((x) => x.id !== collision?.id)
                .map((x) => (x.id === r.id ? { ...x, from: f, to: w } : x));
              const overwriteMsg = collision
                ? `Substituição anterior para «${collision.from}» foi substituída por «${w}».`
                : "";
              if (await save({ words, replacements: next }, overwriteMsg)) {
                closeReplacementEdit(true);
              }
            };
            const editToField = textInput(tl("Written"), {
              placeholder: tl("Written"),
              value: r.to,
              visuallyHiddenLabel: true,
              onEnter: () => void saveEdit(),
            });
            const editTo = editToField.input;
            editTo.setAttribute(
              "data-focus-key",
              `replacement-edit-to-${r.id}`,
            );
            const cancelBtn = button(
              t("Cancel"),
              () => {
                closeReplacementEdit(true);
              },
              "subtle",
              true,
            );
            cancelBtn.setAttribute(
              "data-focus-key",
              `replacement-edit-cancel-${r.id}`,
            );
            const saveBtn = button(
              t("Save"),
              () => void saveEdit(),
              "primary",
              true,
            );
            saveBtn.setAttribute(
              "data-focus-key",
              `replacement-edit-save-${r.id}`,
            );
            const rowEl = h(
              "div",
              { class: "hub-list-row hub-replacement-edit" },
              h(
                "div",
                { class: "grow hub-pair" },
                editFromField.el,
                h("span", { class: "arrow", text: "→" }),
                editToField.el,
                h("div", { class: "hub-inline-actions" }, cancelBtn, saveBtn),
              ),
            );
            list.append(rowEl);
            editorRow = rowEl;
            editorInput = editFrom;
            editorId = r.id;
            continue;
          }
          const pairLabel = `${r.from} → ${r.to}`;
          const editBtn = iconButton("pencil", t("Edit"), () => {
            editingReplacementId = r.id;
            focusReplacementEditor = true;
            drawReplacements();
          });
          setContextualLabel(editBtn, t("Edit"), pairLabel);
          editBtn.setAttribute("data-focus-key", `replacement-edit-${r.id}`);
          const deleteBtn = iconButton("trash", t("Delete"), () => {
            const index = replacements.findIndex((x) => x.id === r.id);
            const removed = r;
            void save({
              words,
              replacements: replacements.filter((x) => x.id !== r.id),
            }).then((ok) => {
              if (!ok) return;
              if (editingReplacementId === r.id) {
                editingReplacementId = null;
                focusReplacementEditor = false;
                replacementEditor.close(false);
              }
              undo.show(
                `Substituição «${removed.from}» removida.`,
                async () => {
                  if (replacements.some((x) => x.id === removed.id))
                    return true;
                  const restored = [...replacements];
                  restored.splice(
                    Math.max(0, Math.min(index, restored.length)),
                    0,
                    removed,
                  );
                  return save({ words, replacements: restored });
                },
                `Substituição «${removed.from}» restaurada.`,
              );
            });
          });
          setContextualLabel(deleteBtn, t("Delete"), pairLabel);
          deleteBtn.setAttribute(
            "data-focus-key",
            `replacement-delete-${r.id}`,
          );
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
                h("div", { class: "hub-inline-actions" }, editBtn, deleteBtn),
              ),
            ),
          );
        }
        if (editorRow && editorInput && editorId) {
          if (focusReplacementEditor) {
            focusReplacementEditor = false;
            replacementEditor.open({
              container: editorRow,
              initialFocus: editorInput,
              trigger: () =>
                replacementQuery ? replacementSearchField.input : from,
              triggerFocusKey: `replacement-edit-${editorId}`,
              focusRoot: list,
              onEscape: () => closeReplacementEdit(true),
            });
          } else {
            replacementEditor.rebind(editorRow);
          }
        }
      },
      {
        fallback: () =>
          replacementQuery ? replacementSearchField.input : from,
      },
    );
  };
  page.append(
    card(
      h(
        "div",
        { class: "hub-pair" },
        fromField.el,
        h("span", { class: "arrow", text: "→" }),
        toField.el,
        button(t("Add"), addReplacement),
      ),
      replacementFilterRow,
      list,
    ),
  );
  drawReplacements();
}

export async function snippetsPage(page: HTMLElement, ctx: HubContext) {
  const loading = loadingState(t("Loading snippets…"));
  page.append(loading);
  let snippets: Snippet[];
  try {
    snippets = (await FlowBridge.snippets()) ?? [];
  } catch (err) {
    const detail = userErrorText(
      err,
      t("Could not load snippets. Try again."),
      { context: "hub.snippets.load" },
    );
    page.replaceChildren(
      errorState(t("Could not load snippets"), detail, () => {
        page.replaceChildren();
        void snippetsPage(page, ctx);
      }),
    );
    return;
  }
  loading.remove();
  const { write, showError, clearError, undo, showNotice } =
    mountFlowAssetChrome(page, ctx, {
      kind: "snippets",
      title: t("Snippets"),
      subtitle:
        "Expanda textos salvos digitando uma palavra-chave em qualquer app ou falando o gatilho durante o ditado.",
      onImported: async () => {
        snippets = (await FlowBridge.snippets()) ?? [];
        draw();
      },
    });
  const save = async (next: Snippet[]) => {
    showNotice("");
    if ((await write(() => FlowBridge.setSnippets(next))) !== "saved")
      return false;
    snippets = next;
    draw();
    return true;
  };

  const makeSwitch = (
    initial: boolean,
    ariaLabel: string,
    onToggle: (next: boolean) => void | Promise<void>,
  ) => {
    let checked = initial;
    const thumb = h("span", { class: "hub-snippet-switch-thumb" });
    const btn = h(
      "button",
      {
        type: "button",
        role: "switch",
        class: checked ? "hub-snippet-switch is-on" : "hub-snippet-switch",
        "aria-checked": checked ? "true" : "false",
        "aria-label": ariaLabel,
        onclick: () => {
          checked = !checked;
          btn.setAttribute("aria-checked", checked ? "true" : "false");
          btn.classList.toggle("is-on", checked);
          void onToggle(checked);
        },
      },
      thumb,
    ) as HTMLButtonElement;
    return {
      btn,
      get: () => checked,
      set: (value: boolean) => {
        checked = value;
        btn.setAttribute("aria-checked", checked ? "true" : "false");
        btn.classList.toggle("is-on", checked);
      },
    };
  };

  let globalAutoExpand = ctx.status.prefs.autoExpandSnippets !== false;
  let excludedApps: string[] = [
    ...(ctx.status.prefs.excludedExpansionApps ?? []),
  ];
  let excludedOpen = false;
  let excludedRenderToken = 0;
  let isUnmounted = false;

  const markUnmounted = () => {
    isUnmounted = true;
    excludedRenderToken += 1;
  };
  if (typeof ctx.addCleanup === "function") {
    ctx.addCleanup(markUnmounted);
  } else {
    const prevLeave = ctx.onLeave;
    ctx.onLeave = () => {
      markUnmounted();
      prevLeave?.();
    };
  }

  const prefsSaver = createPrefsSaver(ctx, { isDisposed: () => isUnmounted });

  const syncPrefsFromStatus = (prefs: FlowPrefs) => {
    globalAutoExpand = prefs.autoExpandSnippets !== false;
    globalSwitch.set(globalAutoExpand);
    excludedApps = [...(prefs.excludedExpansionApps ?? [])];
    updateExcludedCount();
    draw();
    if (excludedOpen) {
      void drawExcludedPanel();
    }
  };

  const globalSwitch = makeSwitch(
    globalAutoExpand,
    "Auto-expansão por teclado",
    async (next) => {
      globalAutoExpand = next;
      draw();
      await prefsSaver.save({
        change: (p) => {
          p.autoExpandSnippets = next;
        },
        rollback: syncPrefsFromStatus,
      });
    },
  );
  globalSwitch.btn.setAttribute(
    "data-focus-key",
    "snippets-global-auto-expand",
  );

  const EXCLUDED_PANEL_ID = "snippet-excluded-panel";
  const excludedBtnLabel = h("span", {
    text: `Apps excluídos (${excludedApps.length})`,
  });
  const excludedBtn = h(
    "button",
    {
      type: "button",
      class: "hub-btn small hub-snippet-excluded-btn",
      "aria-expanded": "false",
      "aria-controls": EXCLUDED_PANEL_ID,
      "data-focus-key": "snippets-excluded-toggle",
      onclick: () => {
        excludedOpen = !excludedOpen;
        excludedBtn.setAttribute(
          "aria-expanded",
          excludedOpen ? "true" : "false",
        );
        void drawExcludedPanel();
      },
    },
    excludedBtnLabel,
  ) as HTMLButtonElement;

  const headerControls = h(
    "div",
    { class: "hub-snippet-header-controls" },
    h(
      "div",
      { class: "hub-snippet-switch-wrap" },
      h("span", {
        class: "hub-snippet-switch-label",
        text: "Auto-expansão por teclado",
      }),
      globalSwitch.btn,
    ),
    excludedBtn,
  );

  const excludedPanel = h("div", {
    id: EXCLUDED_PANEL_ID,
    class: "hub-card hub-snippet-excluded-card",
  });
  excludedPanel.hidden = true;
  page.append(prefsSaver.errorEl, headerControls, excludedPanel);

  const updateExcludedCount = () => {
    excludedBtnLabel.textContent = `Apps excluídos (${excludedApps.length})`;
  };

  const excludedFocusFallback = () =>
    (excludedPanel.querySelector(
      '[data-focus-key="excluded-app-input"]',
    ) as HTMLElement | null) ?? excludedBtn;

  const saveExcludedApps = async (next: string[]) => {
    excludedApps = next;
    updateExcludedCount();
    void drawExcludedPanel();
    await prefsSaver.save({
      change: (p) => {
        p.excludedExpansionApps = [...next];
      },
      rollback: syncPrefsFromStatus,
    });
  };

  const drawExcludedPanel = async () => {
    const token = ++excludedRenderToken;
    if (!excludedOpen) {
      redrawPreservingFocus(
        excludedPanel,
        () => {
          excludedPanel.hidden = true;
        },
        { fallback: () => excludedBtn },
      );
      return;
    }

    const prevDraft =
      (
        excludedPanel.querySelector(
          '[data-focus-key="excluded-app-input"]',
        ) as HTMLInputElement | null
      )?.value ?? "";
    const runningSlot = h("div", { class: "hub-snippet-running-slot" });
    runningSlot.hidden = true;

    const addExcluded = async (raw: string, inputEl?: HTMLInputElement) => {
      const clean = raw.trim().replace(/\.exe$/i, "");
      if (!clean) return;
      if (excludedApps.some((a) => a.toLowerCase() === clean.toLowerCase())) {
        if (inputEl) inputEl.value = "";
        return;
      }
      if (inputEl) inputEl.value = "";
      await saveExcludedApps([...excludedApps, clean]);
    };

    excludedPanel.hidden = false;
    redrawPreservingFocus(
      excludedPanel,
      () => {
        const appInput = h("input", {
          class: "hub-input",
          placeholder:
            "Nome do app ou processo (ex.: windowsterminal, 1password)",
          "aria-label": "Adicionar app excluído",
          "data-focus-key": "excluded-app-input",
        }) as HTMLInputElement;
        appInput.value = prevDraft;
        const addBtn = button(
          "Adicionar",
          () => {
            void addExcluded(appInput.value, appInput);
          },
          "",
          true,
        );
        addBtn.setAttribute("data-focus-key", "excluded-app-add");
        appInput.addEventListener("keydown", (e: Event) => {
          const ke = e as KeyboardEvent;
          if (ke.key === "Enter") {
            ke.preventDefault();
            void addExcluded(appInput.value, appInput);
          }
        });

        const chips = h("div", { class: "hub-chips" });
        if (excludedApps.length === 0) {
          chips.append(
            h("span", {
              class: "hub-note",
              text: "Nenhum app excluído ainda.",
            }),
          );
        } else {
          for (const appName of excludedApps) {
            const removeBtn = h("button", {
              type: "button",
              class: "hub-chip-remove",
              text: "×",
              "aria-label": `Remover app excluído: ${appName}`,
              "data-focus-key": `excluded-remove-${appName.toLowerCase()}`,
              onclick: () => {
                void saveExcludedApps(
                  excludedApps.filter(
                    (a) => a.toLowerCase() !== appName.toLowerCase(),
                  ),
                );
              },
            });
            chips.append(
              h(
                "span",
                { class: "hub-chip" },
                h("span", { text: appName }),
                removeBtn,
              ),
            );
          }
        }

        excludedPanel.append(
          h("div", {
            class: "hub-snippet-form-title",
            text: "Apps excluídos da auto-expansão",
          }),
          h("div", {
            class: "hub-note",
            text: "A auto-expansão por teclado fica pausada automaticamente nestes apps (como terminais ou gerenciadores de senhas).",
          }),
          chips,
          h("div", { class: "hub-row" }, appInput, addBtn),
          runningSlot,
        );
      },
      { fallback: excludedFocusFallback },
    );

    const renderRunningError = () => {
      redrawPreservingFocus(
        runningSlot,
        () => {
          runningSlot.hidden = false;
          runningSlot.append(
            h("span", {
              class: "hub-note",
              text: "Não foi possível listar os apps abertos agora. Você ainda pode digitar o nome do processo acima.",
            }),
          );
        },
        { fallback: excludedFocusFallback },
      );
    };

    try {
      const running = await FlowBridge.runningApps();
      if (token !== excludedRenderToken || !excludedOpen || isUnmounted) return;
      if (running === null) {
        renderRunningError();
        return;
      }
      const available = running.filter(
        (app) =>
          !excludedApps.some(
            (ex) =>
              ex.toLowerCase() === app.id.toLowerCase() ||
              ex.toLowerCase() === app.name.toLowerCase(),
          ),
      );
      redrawPreservingFocus(
        runningSlot,
        () => {
          if (available.length === 0) {
            runningSlot.hidden = true;
            return;
          }
          runningSlot.hidden = false;
          runningSlot.append(
            h(
              "div",
              { class: "hub-placeholder-bar" },
              h("span", { class: "hub-note", text: "Apps abertos:" }),
              ...available.slice(0, 6).map((app) =>
                h("button", {
                  type: "button",
                  class: "hub-placeholder-chip",
                  text: `+ ${app.name}`,
                  "data-focus-key": `excluded-running-${app.id.toLowerCase()}`,
                  onclick: () => {
                    void addExcluded(app.id);
                  },
                }),
              ),
            ),
          );
        },
        { fallback: excludedFocusFallback },
      );
    } catch {
      if (token !== excludedRenderToken || !excludedOpen || isUnmounted) return;
      renderRunningError();
    }
  };

  let editing: Snippet | null = null;
  const formTitle = h("div", { class: "hub-snippet-form-title" });
  const trigger = h("input", {
    id: "snippet-voice-trigger",
    class: "hub-input hub-snippet-trigger-input",
    placeholder: tl("What you say, e.g. my signature"),
  }) as HTMLInputElement;
  const keywordInput = h("input", {
    id: "snippet-keyboard-keyword",
    class: "hub-input hub-snippet-keyword-input",
    placeholder: "!sig, ;;addr, /meet",
    autocomplete: "off",
    spellcheck: "false",
  }) as HTMLInputElement;
  const autoExpandSwitch = makeSwitch(false, "Auto-expandir ao digitar", () => {
    clearError();
  });
  const textField = textArea(tl("The text Coucou pastes"), {
    placeholder: tl("Write the text to paste here…"),
  });
  const text = textField.textarea;
  const previewContent = h("div", { class: "hub-snippet-preview-body" });
  const previewBox = h(
    "div",
    {
      class: "hub-snippet-preview",
      "aria-live": "polite",
    },
    h("div", { class: "hub-snippet-preview-label", text: "Prévia ao colar" }),
    previewContent,
  );
  previewBox.hidden = true;
  const updatePreview = () => {
    const value = text.value;
    if (!hasSnippetPlaceholder(value)) {
      previewBox.hidden = true;
      clear(previewContent);
      return;
    }
    previewBox.hidden = false;
    const { before, after } = previewSnippetText(value);
    clear(previewContent);
    if (after === null) {
      previewContent.append(before);
    } else {
      previewContent.append(
        before,
        statusBadge({
          class: "hub-snippet-caret",
          visual: "|",
          label: "cursor",
          title: "Posição do cursor após colar",
        }),
        after,
      );
    }
  };
  text.addEventListener("input", updatePreview);
  const placeholderBar = h(
    "div",
    {
      class: "hub-placeholder-bar",
      role: "group",
      "aria-label": "Campos dinâmicos",
    },
    h("span", { class: "hub-note", text: "Campos dinâmicos" }),
    ...SNIPPET_PLACEHOLDERS.map((item) =>
      h("button", {
        type: "button",
        class: "hub-placeholder-chip",
        text: item.label,
        title: item.description,
        "aria-label": `Inserir ${item.token}: ${item.description}`,
        onclick: () => {
          insertSnippetPlaceholder(text, item.token);
          updatePreview();
        },
      }),
    ),
  );
  const modeLabels: [SnippetMode, string][] = [
    ["inside", "Dentro do ditado"],
    ["exact", "Só quando for a frase inteira"],
  ];
  let mode: SnippetMode = "inside";
  const modeSelect = select(
    modeLabels,
    mode,
    (v) => {
      mode = v;
    },
    { labelledByRow: true },
  );
  const restoreEditFocus = (editedId: string | null) => {
    if (editedId) {
      const editBtn = list.querySelector(
        `[data-focus-key="snippet-edit-${editedId}"]`,
      ) as HTMLElement | null;
      if (editBtn && typeof editBtn.focus === "function") {
        editBtn.focus();
        return;
      }
    }
    trigger.focus?.();
  };
  const cancelEdit = () => {
    const editedId = editing?.id ?? null;
    clearError();
    restoreEditFocus(editedId);
    edit(null);
  };
  const cancel = button(t("Cancel"), cancelEdit);
  const saveButton = button(
    t("Save"),
    async () => {
      const tr = trigger.value.trim();
      const tx = text.value;
      const kw = keywordInput.value.trim();
      const autoExpand = autoExpandSwitch.get();
      if (!tr) {
        showNotice("");
        showError("Escreva a frase que você vai dizer. Nada foi salvo.", {
          controls: trigger,
          focusFirst: true,
          clearOnInput: true,
        });
        return;
      }
      if (!tx.trim()) {
        showNotice("");
        showError("Escreva o texto que será colado. Nada foi salvo.", {
          controls: text,
          focusFirst: true,
          clearOnInput: true,
        });
        return;
      }
      if (autoExpand && [...kw].length < 2) {
        showNotice("");
        showError(
          "A palavra-chave de teclado precisa ter pelo menos 2 caracteres quando a auto-expansão está ligada. Nada foi salvo.",
          {
            controls: keywordInput,
            focusFirst: true,
            clearOnInput: true,
          },
        );
        return;
      }
      const currentEditing = editing;
      if (kw) {
        const kwLower = kw.toLowerCase();
        const clash = snippets.find(
          (s) =>
            s.id !== currentEditing?.id &&
            (s.keyword ?? "").trim().toLowerCase() === kwLower,
        );
        if (clash) {
          showNotice("");
          showError(
            `A palavra-chave «${kw}» já está em uso em «${clash.trigger}». Escolha outra. Nada foi salvo.`,
            {
              controls: keywordInput,
              focusFirst: true,
              clearOnInput: true,
            },
          );
          return;
        }
      }
      const updatedFields = {
        trigger: tr,
        text: tx,
        mode,
        ...(kw ? { keyword: kw } : { keyword: undefined }),
        autoExpand: kw ? autoExpand : false,
      };
      const next = currentEditing
        ? snippets.map((s) =>
            s.id === currentEditing.id ? { ...s, ...updatedFields } : s,
          )
        : [...snippets, { id: newId(), ...updatedFields }];
      if (await save(next)) edit(null);
    },
    "primary",
  );
  const edit = (s: Snippet | null) => {
    editing = s;
    formTitle.textContent = s ? t("Edit the snippet") : t("New snippet");
    trigger.value = s?.trigger ?? "";
    keywordInput.value = s?.keyword ?? "";
    autoExpandSwitch.set(Boolean(s?.autoExpand));
    text.value = s?.text ?? "";
    mode = s?.mode ?? "inside";
    modeSelect.value = mode;
    cancel.style.display = s ? "" : "none";
    updatePreview();
  };
  const triggerGrid = h(
    "div",
    { class: "hub-snippet-trigger-grid" },
    h(
      "div",
      { class: "hub-snippet-field" },
      h("label", {
        class: "hub-note",
        for: "snippet-voice-trigger",
        text: tl("You say"),
      }),
      trigger,
    ),
    h(
      "div",
      { class: "hub-snippet-field" },
      h("label", {
        class: "hub-note",
        for: "snippet-keyboard-keyword",
        text: "Palavra-chave de teclado",
      }),
      h(
        "div",
        { class: "hub-snippet-keyword-row" },
        keywordInput,
        h(
          "div",
          { class: "hub-snippet-switch-wrap" },
          autoExpandSwitch.btn,
          h("span", {
            class: "hub-note",
            text: "Auto-expandir ao digitar",
          }),
        ),
      ),
    ),
  );
  const formCard = card(
    formTitle,
    triggerGrid,
    fieldRow("Disparar", modeSelect, {
      labelClass: "hub-note",
      labelStyle: "width:80px",
    }),
    textField.el,
    placeholderBar,
    previewBox,
    h(
      "div",
      { class: "hub-row", style: "justify-content:flex-end" },
      cancel,
      saveButton,
    ),
  );
  formCard.classList.add("hub-snippet-editor-card");
  formCard.addEventListener("keydown", (e: Event) => {
    const ke = e as KeyboardEvent;
    if (ke.key !== "Escape" || !editing) return;
    ke.preventDefault();
    ke.stopPropagation();
    cancelEdit();
  });
  page.append(formCard);
  edit(null);

  const list = h("div", { class: "hub-snippets-list" });
  const listCard = card(list);
  listCard.dataset.anchor = "flow.snippets";
  page.append(listCard);
  const draw = () => {
    redrawPreservingFocus(
      list,
      () => {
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
                "",
                true,
              ),
            ],
          );
          emptyCard.classList.add("hub-state-compact");
          list.append(emptyCard);
          return;
        }
        for (const s of snippets) {
          const editBtn = iconButton("pencil", t("Edit"), () => {
            clearError();
            edit(s);
            trigger.focus();
          });
          setContextualLabel(editBtn, t("Edit"), s.trigger);
          editBtn.setAttribute("data-focus-key", `snippet-edit-${s.id}`);
          const deleteBtn = iconButton("trash", t("Delete"), async () => {
            const index = snippets.findIndex((x) => x.id === s.id);
            const removed = s;
            if (await save(snippets.filter((x) => x.id !== s.id))) {
              if (editing?.id === s.id) edit(null);
              undo.show(
                `Trecho «${removed.trigger}» removido.`,
                async () => {
                  if (snippets.some((x) => x.id === removed.id)) return true;
                  const restored = [...snippets];
                  restored.splice(
                    Math.max(0, Math.min(index, restored.length)),
                    0,
                    removed,
                  );
                  return save(restored);
                },
                `Trecho «${removed.trigger}» restaurado.`,
              );
            }
          });
          setContextualLabel(deleteBtn, t("Delete"), s.trigger);
          deleteBtn.setAttribute("data-focus-key", `snippet-delete-${s.id}`);
          const kw = s.keyword?.trim();
          const rowHead = h(
            "div",
            { class: "hub-snippet-row-head" },
            h("span", {
              class: "hub-snippet-trigger",
              text: `« ${s.trigger} »${s.mode === "exact" ? " · só a frase inteira" : ""}`,
            }),
            kw
              ? h("span", {
                  class:
                    s.autoExpand && globalAutoExpand
                      ? "hub-snippet-keyword-badge"
                      : "hub-snippet-keyword-badge is-paused",
                  text: kw,
                  title:
                    s.autoExpand && globalAutoExpand
                      ? `Auto-expansão ativa para ${kw}`
                      : !globalAutoExpand
                        ? "Auto-expansão global pausada"
                        : "Auto-expansão desativada para este trecho",
                })
              : "",
          );
          list.append(
            h(
              "div",
              { class: "hub-list-row" },
              h(
                "div",
                { class: "grow" },
                rowHead,
                h("div", { class: "hub-snippet-text", text: s.text }),
              ),
              editBtn,
              deleteBtn,
            ),
          );
        }
      },
      { fallback: () => trigger },
    );
  };
  draw();
}
