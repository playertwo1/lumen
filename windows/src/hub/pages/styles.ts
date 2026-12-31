// Styles: an optional clean-up by Claude (no "um", no repeats, corrections
// applied), as said, natural or polished, per app. Port of the styles part of
// FlowHubWords.swift.

import {
  type AppStyle,
  type DictationMode,
  FlowBridge,
  type Style,
  type SummaryEngine,
} from "../../core/flow";
import { announce, liveBannerSlot } from "../../core/live-region";
import { userErrorText } from "../../core/user-error";
import { t } from "../../i18n/runtime";
import { clear, h } from "../../views/dom";
import { mountFlowAssetChrome } from "../flow-transfer";
import { createPrefsSaver } from "../prefs-save";
import type { HubContext } from "../shell";
import {
  button,
  card,
  contextualButton,
  createInlineConfirmScope,
  divider,
  emptyState,
  errorState,
  iconButton,
  label,
  loadingState,
  row,
  sectionNoticeSlot,
  select,
  syncSelect,
  syncToggle,
  textArea,
  textInput,
  toggle,
} from "../ui";
import { summaryAvailability } from "./flowsettings";

export const MODE_STARTER_TEMPLATES: readonly Omit<DictationMode, "id">[] = [
  {
    name: "Email formal",
    prompt:
      "Reescreva como um e-mail profissional claro e objetivo, com saudação breve e fechamento cordial.",
    translateTo: null,
    shortcut: null,
  },
  {
    name: "Traduzir para inglês",
    prompt:
      "Mantenha o tom natural e profissional, ajustando expressões idiomáticas para inglês fluente.",
    translateTo: "Inglês",
    shortcut: null,
  },
  {
    name: "Resumo em tópicos",
    prompt:
      "Organize a fala em uma lista concisa de tópicos (bullet points) destacando decisões e próximos passos.",
    translateTo: null,
    shortcut: null,
  },
];

export function styleOptions(
  modes: readonly DictationMode[] = [],
): [Style, string][] {
  const base: [Style, string][] = [
    ["verbatim", t("As said")],
    ["natural", t("Natural")],
    ["polished", t("Polished")],
  ];
  for (const mode of modes) {
    base.push([`mode:${mode.id}`, `${mode.name} (modo)`]);
  }
  return base;
}

/** Formata um KeyboardEvent como acelerador aceito por `shortcuts::parse` (ex.: `Ctrl+Shift+M`). */
export function formatModeShortcutEvent(e: KeyboardEvent): string | null {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Super");
  if (mods.length === 0) return null;
  const key = e.key;
  if (
    key === "Control" ||
    key === "Alt" ||
    key === "Shift" ||
    key === "Meta" ||
    key === "Escape"
  ) {
    return null;
  }
  const normalized =
    key.length === 1
      ? key.toUpperCase()
      : key === " "
        ? "Space"
        : key.startsWith("Arrow")
          ? key.slice(5)
          : key;
  return [...mods, normalized].join("+");
}

/** Who cleans the words: the Notetaker's engines, without "off" (the toggle turns the clean-up off). */
export const cleanupOptions: [SummaryEngine, string][] = [
  ["claude", "Claude (chave ou CLI)"],
  ["chatgpt", "ChatGPT / Codex (OAuth ou CLI)"],
  ["gemini", "Antigravity / Gemini (CLI · OAuth Google)"],
  ["chat", "Mesmo provedor do Chat"],
];

/** Where the words go with each engine. Never the voice. */
export function cleanupDestination(engine: SummaryEngine): string {
  switch (engine) {
    case "chatgpt":
      return "Com ChatGPT / Codex, o texto (nunca sua voz) vai para o ChatGPT pela sua conta conectada por OAuth, com fallback para a CLI do Codex. Desligada, tudo fica neste computador.";
    case "gemini":
      return "Com Antigravity / Gemini, o texto (nunca sua voz) vai para a CLI oficial (agy ou gemini) com seu login Google, ou para sua chave Google AI se houver. Desligada, tudo fica neste computador.";
    case "chat":
      return "Com o mesmo provedor do Chat, o texto (nunca sua voz) vai para o provedor e o modelo ativos em Agentes e conexões → Chat, que podem ser um servidor local. Desligada, tudo fica neste computador.";
    default:
      return t(
        "With the clean-up on, the text (never your voice) goes to Anthropic with your Claude key. Off, everything stays on this computer.",
      );
  }
}

export async function stylesPage(page: HTMLElement, ctx: HubContext) {
  const loading = loadingState(t("Loading dictation styles…"));
  page.append(loading);
  let status: Awaited<ReturnType<HubContext["refresh"]>>;
  let styles: AppStyle[];
  let modes: DictationMode[];
  try {
    status = await ctx.refresh();
    const [loadedStyles, loadedModes] = await Promise.all([
      FlowBridge.styles(),
      FlowBridge.modesList(),
    ]);
    styles = loadedStyles ?? [];
    modes = loadedModes ?? [];
  } catch (err) {
    const detail = userErrorText(
      err,
      t("Could not load dictation styles. Try again."),
      { context: "hub.styles.load" },
    );
    page.replaceChildren(
      errorState(t("Could not load dictation styles"), detail, () => {
        page.replaceChildren();
        void stylesPage(page, ctx);
      }),
    );
    return;
  }
  loading.remove();
  const { write, undo, showNotice } = mountFlowAssetChrome(page, ctx, {
    kind: "styles",
    title: t("Styles"),
    subtitle:
      "A IA escolhida limpa o que você fala, no estilo do app em que você escreve ou em um modo personalizado.",
    onImported: async () => {
      defaultResetNote.clear();
      await ctx.refresh();
      styles = (await FlowBridge.styles()) ?? [];
      modes = (await FlowBridge.modesList()) ?? [];
      drawModes();
      drawDefaultStyle();
      drawApps();
      void fillAdd();
    },
  });
  const save = async (next: AppStyle[]) => {
    showNotice("");
    const result = await write(() => FlowBridge.setStyles(next));
    if (result === "pending") return false;
    if (result === "saved") styles = next;
    // Restore the actual selection as well when the native store rejects it.
    drawApps();
    return result === "saved";
  };

  const prefsSaver = createPrefsSaver(ctx);
  const perApp = h("div", {});
  const defaultSelectWrap = h("div", { class: "styles-default-select-wrap" });
  const defaultResetNote = liveBannerSlot({
    class: "detail styles-default-reset-note",
    hideWhenEmpty: true,
    politeness: "polite",
  });

  const drawDefaultStyle = () => {
    clear(defaultSelectWrap);
    const defaultStyleSelect = select(
      styleOptions(modes),
      ctx.status.prefs.defaultStyle,
      (style) => {
        defaultResetNote.clear();
        void prefsSaver.save({
          change: (p) => {
            p.defaultStyle = style;
          },
          rollback: (p) => syncSelect(defaultStyleSelect, p.defaultStyle),
        });
      },
      { labelledByRow: true },
    );
    defaultSelectWrap.append(defaultStyleSelect);
  };

  const drawApps = () => {
    clear(perApp);
    perApp.classList.toggle("dimmed", !ctx.status.prefs.cleanup);
    const options = styleOptions(modes);
    styles.forEach((s, i) => {
      if (i > 0) perApp.append(divider());
      perApp.append(
        row(
          s.name,
          null,
          select(
            options,
            s.style,
            (style) => {
              void save(
                styles.map((x) => (x.id === s.id ? { ...x, style } : x)),
              );
            },
            { labelledByRow: true },
          ),
          iconButton("x", t("Delete"), () => {
            const index = styles.findIndex((x) => x.id === s.id);
            const removed = s;
            void save(styles.filter((x) => x.id !== s.id)).then((ok) => {
              if (!ok) return;
              void fillAdd();
              undo.show(
                `Estilo de «${removed.name}» removido.`,
                async () => {
                  if (styles.some((x) => x.id === removed.id)) return true;
                  const restored = [...styles];
                  restored.splice(
                    Math.max(0, Math.min(index, restored.length)),
                    0,
                    removed,
                  );
                  const restoredOk = await save(restored);
                  if (restoredOk) void fillAdd();
                  return restoredOk;
                },
                `Estilo de «${removed.name}» restaurado.`,
              );
            });
          }),
        ),
      );
    });
  };

  const engine: SummaryEngine = cleanupOptions.some(
    ([id]) => id === status.prefs.cleanupEngine,
  )
    ? status.prefs.cleanupEngine
    : "claude";
  const keyNote = h("div", { class: "hub-warn" });
  const cleanupNote = h("div", { class: "hub-note" });
  // What is missing for the chosen engine, and where the text goes.
  const syncKeyNoteTone = () => {
    keyNote.classList.toggle("is-passive", !ctx.status.prefs.cleanup);
  };
  const drawEngine = (next: SummaryEngine) => {
    clear(keyNote);
    keyNote.classList.toggle("hub-warn-action", next === "claude");
    if (next === "claude") {
      const info = summaryAvailability(next, status.summaryBackends);
      keyNote.append(
        h("span", {
          text: t(
            "The clean-up uses your Claude key. Add it in Agents and connections → Chat.",
          ),
        }),
        button(t("Open Chat"), () => void ctx.navigate("chat"), "", true),
      );
      keyNote.style.display = info.ready || status.hasClaudeKey ? "none" : "";
    } else {
      const info = summaryAvailability(next, status.summaryBackends);
      keyNote.textContent = info.text;
      keyNote.style.display = info.ready || !info.text ? "none" : "";
    }
    syncKeyNoteTone();
    cleanupNote.textContent = cleanupDestination(next);
  };
  drawEngine(engine);
  drawDefaultStyle();
  const defaultRow = row(t("Other apps"), null, defaultSelectWrap);
  defaultRow.children[0]?.append(defaultResetNote.el);
  const cleanupToggle = toggle(
    status.prefs.cleanup,
    (on) => {
      perApp.classList.toggle("dimmed", !on);
      keyNote.classList.toggle("is-passive", !on);
      void prefsSaver.save({
        change: (p) => {
          p.cleanup = on;
        },
        rollback: (p) => {
          syncToggle(cleanupToggle, p.cleanup);
          perApp.classList.toggle("dimmed", !p.cleanup);
          keyNote.classList.toggle("is-passive", !p.cleanup);
        },
      });
    },
    { labelledByRow: true },
  );
  const cleanupEngineSelect = select(
    cleanupOptions,
    engine,
    (next) => {
      drawEngine(next);
      void prefsSaver.save({
        change: (p) => {
          p.cleanupEngine = next;
        },
        rollback: (p) => {
          const restored: SummaryEngine = cleanupOptions.some(
            ([id]) => id === p.cleanupEngine,
          )
            ? p.cleanupEngine
            : "claude";
          syncSelect(cleanupEngineSelect, restored);
          drawEngine(restored);
        },
      });
    },
    { labelledByRow: true },
  );
  const stylesCard = card(
    row(
      "Limpar o texto ditado",
      t(
        "Removes the “um”, the repeats and the corrections you made while speaking, and fixes the punctuation.",
      ),
      cleanupToggle,
    ),
    row("Quem faz a limpeza", null, cleanupEngineSelect),
    keyNote,
    divider(),
    defaultRow,
    cleanupNote,
    prefsSaver.errorEl,
  );
  stylesCard.dataset.anchor = "flow.styles";
  page.append(stylesCard);

  // ── Modos personalizados (Spec 20) ─────────────────────────────────────────
  const modesNotice = sectionNoticeSlot({ class: "hub-note ac-error" });
  const modesStatus = liveBannerSlot({
    class: "hub-note",
    emptyClass: "is-empty",
    politeness: "polite",
  });
  const showModeOk = (text: string) => {
    modesNotice.clear();
    modesStatus.show(text, { politeness: "polite", force: true });
  };
  const clearModeNotices = () => {
    modesNotice.clear();
    modesStatus.clear();
  };
  const modesListEl = h("div", { class: "styles-modes-list" });
  const modeFormWrap = h("div", { class: "styles-mode-form" });
  const confirmDeleteScope = createInlineConfirmScope();

  let editingId: string | null = null;
  let recordingShortcut = false;
  let draftShortcut: string | null = null;

  const nameField = textInput("Nome do modo", {
    placeholder: "Ex.: Email formal",
  });
  const nameInput = nameField.input;
  const promptField = textArea("Instruções (prompt)", {
    placeholder: "Descreva como o texto ditado deve ser reescrito…",
    rows: 3,
  });
  const promptInput = promptField.textarea;
  const translateField = textInput("Traduzir para (opcional)", {
    placeholder: "Ex.: Inglês, Espanhol (vazio = mesmo idioma)",
  });
  const translateInput = translateField.input;

  const shortcutDisplay = h("span", {
    class: "styles-shortcut-value",
    text: "Nenhum atalho",
  });
  const shortcutRecordBtn = button(
    "Gravar atalho",
    () => {
      recordingShortcut = !recordingShortcut;
      syncShortcutUi();
      if (recordingShortcut) shortcutRecordBtn.focus();
    },
    "",
    true,
  );
  const shortcutClearBtn = button(
    "Limpar atalho",
    () => {
      recordingShortcut = false;
      draftShortcut = null;
      syncShortcutUi();
    },
    "",
    true,
  );
  const syncShortcutUi = () => {
    shortcutDisplay.textContent = draftShortcut || "Nenhum atalho";
    shortcutRecordBtn.textContent = recordingShortcut
      ? "Pressione o atalho… (Esc cancela)"
      : "Gravar atalho";
    shortcutRecordBtn.setAttribute("aria-pressed", String(recordingShortcut));
    shortcutClearBtn.style.display = draftShortcut ? "" : "none";
  };
  shortcutRecordBtn.addEventListener("blur", () => {
    if (!recordingShortcut) return;
    recordingShortcut = false;
    syncShortcutUi();
  });
  shortcutRecordBtn.addEventListener("keydown", (e: KeyboardEvent) => {
    if (!recordingShortcut) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") {
      recordingShortcut = false;
      syncShortcutUi();
      return;
    }
    const formatted = formatModeShortcutEvent(e);
    if (!formatted) return;
    draftShortcut = formatted;
    recordingShortcut = false;
    syncShortcutUi();
    announce(`Atalho gravado: ${formatted}`, { politeness: "polite" });
  });

  // Live "Testar prompt" area
  const sampleField = textInput("Texto de exemplo para testar o modo", {
    placeholder: "Ex.: oi pessoal, podemos mover a reunião de amanhã pras 15h?",
  });
  const sampleInput = sampleField.input;
  const testOutput = liveBannerSlot({
    class: "styles-mode-test-output",
    emptyClass: "is-empty",
    politeness: "polite",
  });
  let testingMode = false;
  const testModeBtn = button(
    "Testar prompt",
    async () => {
      if (testingMode) return;
      clearModeNotices();
      const draft: DictationMode = {
        id: editingId ?? "preview",
        name: nameInput.value.trim() || "Prévia",
        prompt: promptInput.value.trim(),
        translateTo: translateInput.value.trim() || null,
        shortcut: draftShortcut,
      };
      if (!sampleInput.value.trim()) {
        modesNotice.show("Digite um texto de exemplo para testar o modo.", {
          controls: [sampleInput],
          focusFirst: true,
          clearOnInput: true,
        });
        return;
      }
      testingMode = true;
      testModeBtn.disabled = true;
      testModeBtn.setAttribute("aria-busy", "true");
      testModeBtn.textContent = "Testando…";
      try {
        const result = await FlowBridge.modeTest(sampleInput.value, draft);
        testOutput.show(result, { politeness: "polite", force: true });
      } catch (err) {
        modesNotice.show(
          userErrorText(err, "Não foi possível testar o modo.", {
            context: "hub.styles.modeTest",
          }),
        );
      } finally {
        testingMode = false;
        testModeBtn.disabled = false;
        testModeBtn.removeAttribute("aria-busy");
        testModeBtn.textContent = "Testar prompt";
      }
    },
    "",
    true,
  );

  const resetForm = () => {
    editingId = null;
    recordingShortcut = false;
    draftShortcut = null;
    nameInput.value = "";
    promptInput.value = "";
    translateInput.value = "";
    testOutput.clear();
    saveModeBtn.textContent = "Salvar modo";
    cancelEditBtn.style.display = "none";
    syncShortcutUi();
  };

  let savingMode = false;
  const saveModeBtn = button(
    "Salvar modo",
    async () => {
      if (savingMode) return;
      clearModeNotices();
      const name = nameInput.value.trim();
      const prompt = promptInput.value.trim();
      const translateTo = translateInput.value.trim() || null;
      if (!name) {
        modesNotice.show("Informe um nome para o modo de ditado.", {
          controls: [nameInput],
          focusFirst: true,
          clearOnInput: true,
        });
        return;
      }
      if (!prompt && !translateTo) {
        modesNotice.show(
          "Informe instruções ou um idioma de tradução para o modo.",
          {
            controls: [promptInput],
            focusFirst: true,
            clearOnInput: true,
          },
        );
        return;
      }
      savingMode = true;
      saveModeBtn.disabled = true;
      saveModeBtn.setAttribute("aria-busy", "true");
      try {
        const saved = await FlowBridge.modeSave({
          id: editingId ?? "",
          name,
          prompt,
          translateTo,
          shortcut: draftShortcut,
        });
        const idx = modes.findIndex((m) => m.id === saved.id);
        if (idx >= 0) modes[idx] = saved;
        else modes = [...modes, saved];
        resetForm();
        drawModes();
        drawDefaultStyle();
        drawApps();
        showModeOk(`Modo «${saved.name}» salvo.`);
      } catch (err) {
        modesNotice.show(
          userErrorText(err, "Não foi possível salvar o modo.", {
            context: "hub.styles.modeSave",
          }),
        );
      } finally {
        savingMode = false;
        saveModeBtn.disabled = false;
        saveModeBtn.removeAttribute("aria-busy");
      }
    },
    "primary",
    true,
  );

  const cancelEditBtn = button(
    "Cancelar edição",
    () => {
      clearModeNotices();
      resetForm();
    },
    "",
    true,
  );
  cancelEditBtn.style.display = "none";

  const drawModes = () => {
    confirmDeleteScope.close(false);
    clear(modesListEl);
    if (modes.length === 0) {
      modesListEl.append(
        emptyState(
          t("No custom styles yet"),
          t("Choose a starter style below or create one of your own."),
        ),
      );
      return;
    }
    modes.forEach((mode, i) => {
      if (i > 0) modesListEl.append(divider());
      const badges = h("div", { class: "styles-mode-badges" });
      if (mode.translateTo) {
        badges.append(
          h("span", {
            class: "styles-mode-badge",
            text: `Traduzir → ${mode.translateTo}`,
          }),
        );
      }
      if (mode.shortcut) {
        badges.append(
          h("kbd", {
            class: "styles-mode-shortcut",
            text: mode.shortcut,
          }),
        );
      }
      const editBtn = contextualButton(
        "Editar",
        mode.name,
        () => {
          clearModeNotices();
          editingId = mode.id;
          nameInput.value = mode.name;
          promptInput.value = mode.prompt;
          translateInput.value = mode.translateTo ?? "";
          draftShortcut = mode.shortcut ?? null;
          recordingShortcut = false;
          syncShortcutUi();
          saveModeBtn.textContent = "Atualizar modo";
          cancelEditBtn.style.display = "";
          nameInput.focus();
        },
        "",
        true,
      );
      const delHost = h("span", { class: "styles-mode-del-host" });
      const delBtn = contextualButton(
        "Remover",
        mode.name,
        () => {
          confirmDeleteScope.open({
            host: delHost,
            trigger: delBtn,
            message: `Remover o modo «${mode.name}»?`,
            confirmLabel: "Confirmar",
            cancelLabel: "Cancelar",
            onConfirm: async () => {
              try {
                const wasDefault =
                  ctx.status.prefs.defaultStyle === `mode:${mode.id}`;
                await FlowBridge.modeDelete(mode.id);
                await ctx.refresh();
                modes = modes.filter((m) => m.id !== mode.id);
                styles = (await FlowBridge.styles()) ?? styles;
                if (editingId === mode.id) resetForm();
                drawModes();
                drawDefaultStyle();
                drawApps();
                if (wasDefault && ctx.status.prefs.defaultStyle === "natural") {
                  defaultResetNote.show("Modo padrão restaurado para Natural", {
                    politeness: "polite",
                    force: true,
                  });
                }
                showModeOk(`Modo «${mode.name}» removido.`);
              } catch (err) {
                modesNotice.show(
                  userErrorText(err, "Não foi possível remover o modo.", {
                    context: "hub.styles.modeDelete",
                  }),
                );
              }
            },
          });
        },
        "danger",
        true,
      );
      delHost.append(delBtn);

      modesListEl.append(
        h(
          "div",
          { class: "hub-row styles-mode-row" },
          h(
            "div",
            { class: "styles-mode-meta" },
            h("div", { class: "styles-mode-title", text: mode.name }),
            h("div", { class: "styles-mode-prompt", text: mode.prompt }),
            badges,
          ),
          h("div", { class: "styles-mode-actions" }, editBtn, delHost),
        ),
      );
    });
  };

  const templateChips = h(
    "div",
    {
      class: "styles-template-chips",
      role: "group",
      "aria-label": "Modelos iniciais",
    },
    ...MODE_STARTER_TEMPLATES.map((tpl) =>
      button(
        `+ ${tpl.name}`,
        () => {
          clearModeNotices();
          editingId = null;
          nameInput.value = tpl.name;
          promptInput.value = tpl.prompt;
          translateInput.value = tpl.translateTo ?? "";
          draftShortcut = tpl.shortcut ?? null;
          recordingShortcut = false;
          syncShortcutUi();
          saveModeBtn.textContent = "Salvar modo";
          cancelEditBtn.style.display = "none";
          nameInput.focus();
        },
        "",
        true,
      ),
    ),
  );

  syncShortcutUi();
  modeFormWrap.append(
    h("div", { class: "styles-mode-form-title", text: "Modelos rápidos" }),
    templateChips,
    nameField.el,
    promptField.el,
    translateField.el,
    h(
      "div",
      { class: "styles-mode-shortcut-row" },
      h("span", { class: "styles-mode-field-label", text: "Atalho global" }),
      shortcutDisplay,
      shortcutRecordBtn,
      shortcutClearBtn,
    ),
    h("div", { class: "styles-mode-test-row" }, sampleField.el, testModeBtn),
    testOutput.el,
    h("div", { class: "styles-mode-submit-row" }, saveModeBtn, cancelEditBtn),
  );

  const modesCard = card(
    modesNotice.el,
    modesStatus.el,
    modesListEl,
    divider(),
    modeFormWrap,
  );
  modesCard.dataset.anchor = "flow.modes";
  page.append(
    h("div", { class: "hub-row" }, label("Modos personalizados")),
    modesCard,
  );
  drawModes();

  // "Add an app": the apps with a window right now.
  const add = h("select", {
    class: "hub-select",
    "aria-label": t("Add an app"),
  }) as HTMLSelectElement;
  const fillAdd = async () => {
    clear(add);
    add.append(h("option", { value: "", text: `+ ${t("Add an app")}` }));
    const running = ((await FlowBridge.runningApps()) ?? []).filter(
      (a) => !styles.some((s) => s.id === a.id),
    );
    if (running.length === 0)
      add.append(
        h("option", {
          value: "-",
          text: t("No other open app"),
          disabled: true,
        }),
      );
    for (const a of running)
      add.append(h("option", { value: `${a.id}\n${a.name}`, text: a.name }));
    add.value = "";
  };
  add.addEventListener("focus", () => void fillAdd());
  add.addEventListener("change", async () => {
    const [id, name] = add.value.split("\n");
    if (!id || id === "-") return;
    await save([
      ...styles,
      { id, name: name ?? id, style: ctx.status.prefs.defaultStyle },
    ]);
    void fillAdd();
  });
  void fillAdd();
  page.append(
    h(
      "div",
      { class: "hub-row" },
      label(t("Style per app")),
      h("span", { class: "spacer", style: "flex:1" }),
      add,
    ),
  );
  page.append(card(perApp));
  drawApps();
}
