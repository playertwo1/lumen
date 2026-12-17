// Dictation: today's dictations with search and copy, the big numbers, and the
// way to the Notetaker. Until dictation is set up, the steps to get there.
// Port of FlowHubHome.swift.

import { onEvent } from "../../core/bridge";
import {
  canMatchOffline,
  dictationModel,
  FlowBridge,
  type FlowEntry,
  type FlowStats,
  type FlowStatus,
  flowKeyId,
  matchesSearch,
} from "../../core/flow";
import { liveBannerSlot } from "../../core/live-region";
import { userErrorText } from "../../core/user-error";
import { t, tl } from "../../i18n/i18n";
import { preserveFocusAroundRedraw } from "../../views/a11y";
import { clear, h, setPressed, toggleButton } from "../../views/dom";
import { glowCard } from "../hero";
import {
  createDictationTestBox,
  createMicTestControl,
  focusDictationTestBox,
} from "../mic-sandbox";
import { pageSave, undoBanner } from "../save";
import type { HubContext } from "../shell";
import {
  button,
  card,
  copyIconButton,
  emptyState,
  icon,
  iconButton,
  keycap,
  keyLabel,
  label,
  number,
  row,
  segmented,
  select,
  shortCount,
  toggle,
} from "../ui";
import { modelsControl } from "./flowsettings";

const PAGE_SIZE = 100;

/** Returns true when local dictation is enabled and its active voice model is ready. */
export function isDictationReady(
  status:
    | Partial<Pick<FlowStatus, "prefs" | "models" | "platform">>
    | null
    | undefined,
): boolean {
  if (!status?.prefs?.enabled || !status.models) return false;
  return (
    dictationModel({
      prefs: status.prefs,
      models: status.models,
      platform: status.platform,
    }).state === "ready"
  );
}

function newCorrectionId(): string {
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 8)}`;
}

/** Extract clickable unique word tokens from a dictation entry, preserving technical symbols like C++, Node.js, C#. */
function extractTokens(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/\s+/)) {
    const cleaned = raw
      .replace(/^[\s([{"'«“”]+/, "")
      .replace(/[\s)\]}"'»“”,;:!?]+$/, "")
      .replace(/\.+$/, "");
    if (!cleaned || cleaned.length < 2) continue;
    if (!/[\p{L}\p{N}]/u.test(cleaned)) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= 12) break;
  }
  return out;
}

function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function dayTitle(ms: number): string {
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (dayKey(ms) === dayKey(today.getTime())) return t("Today");
  if (dayKey(ms) === dayKey(yesterday.getTime())) return t("Yesterday");
  return new Date(ms).toLocaleDateString(
    document.documentElement.lang || undefined,
    { weekday: "long", day: "numeric", month: "long" },
  );
}

function time(ms: number): string {
  return new Date(ms).toLocaleTimeString(
    document.documentElement.lang || undefined,
    { hour: "2-digit", minute: "2-digit" },
  );
}

export async function dictationPage(page: HTMLElement, ctx: HubContext) {
  const status = ctx.status;
  const navTarget = ctx.consumeNavigationTarget?.() ?? null;
  const key = keyLabel(
    status.keys === "wayland" ? "wayland" : flowKeyId(status.prefs),
    status.platform,
  );

  const startCapture = (mode: "meeting" | "idea") => {
    void FlowBridge.startNote(mode).then(
      () => ctx.navigate("notes"),
      (err) =>
        alertLine.replaceChildren(
          userErrorText(err, "Não foi possível iniciar a gravação da nota.", {
            context: "hub.dictation.startCapture",
          }),
        ),
    );
  };
  const recordMeeting = button(
    "Gravar reunião",
    () => startCapture("meeting"),
    "primary",
  );
  recordMeeting.title = "Microfone e áudio do sistema";
  recordMeeting.prepend(
    h("span", {
      class: "hub-rec",
      style: "background:#170c04;box-shadow:none;margin-inline-end:8px",
    }),
  );
  const recordIdea = button("Ditar ideia", () => startCapture("idea"));
  recordIdea.title = "Apenas microfone";
  const alertLine = h("div", { class: "hub-note" });
  page.append(
    ctx.hero(
      "dictation",
      t("Dictation"),
      t("Hold {0} anywhere, speak, let go: it's pasted.", { 0: key }),
      [recordMeeting, recordIdea],
    ),
  );
  page.append(alertLine);

  const setupSection = setup(ctx, key, {
    startExpanded: Boolean(navTarget?.expandSetup || navTarget?.focusTestBox),
  });
  page.append(setupSection);

  const [history, stats] = await Promise.all([
    FlowBridge.history(),
    FlowBridge.stats(),
  ]);
  let entries: FlowEntry[] = history ?? [];
  let query = "";
  let visibleLimit = PAGE_SIZE;
  let correctingId: string | null = null;
  let correctionMode: "dictionary" | "replacement" = "replacement";
  let correctionDraft = { word: "", from: "", to: "", token: "" };

  const list = h("div", {
    style: "display:flex;flex-direction:column;gap:10px",
  });
  const countLabel = h("span", { class: "hub-history-count" });
  const feedback = liveBannerSlot({
    class: "hub-status-ok",
    hideWhenEmpty: true,
  });
  const showFeedback = (msg: string) => {
    if (msg) feedback.show(msg);
    else feedback.clear();
  };

  const search = h("input", {
    class: "hub-input",
    placeholder: tl("Search dictations"),
    "aria-label": tl("Search dictations"),
    type: "search",
  }) as HTMLInputElement;
  search.addEventListener("input", () => {
    query = (search.value ?? "").trim();
    visibleLimit = PAGE_SIZE;
    draw();
  });

  let pendingCorrectionFocusId: string | null = null;

  function focusCorrectionTrigger(entryId: string) {
    (
      list.querySelector(
        `[data-focus-key="dictation-correct-${entryId}"]`,
      ) as HTMLElement | null
    )?.focus?.();
  }

  function closeCorrection(entryId: string, restoreFocus = true) {
    if (correctingId !== entryId) return;
    correctingId = null;
    draw();
    if (restoreFocus) focusCorrectionTrigger(entryId);
  }

  function openCorrection(e: FlowEntry) {
    if (correctingId === e.id) {
      closeCorrection(e.id, true);
      return;
    }
    correctingId = e.id;
    correctionMode = "replacement";
    correctionDraft = { word: "", from: "", to: "", token: "" };
    showFeedback("");
    pendingCorrectionFocusId = e.id;
    draw();
  }

  function buildCorrectionPanel(e: FlowEntry): HTMLElement {
    const tokens = extractTokens(e.text);
    const panelErr = liveBannerSlot({
      class: "hub-warn",
      politeness: "assertive",
      hideWhenEmpty: true,
    });
    const hint = h("p", {
      class: "hub-correct-note",
      text: "Aplicado offline em todos os ditados.",
    });

    const heardId = `hub-correct-heard-${e.id}`;
    const writtenId = `hub-correct-written-${e.id}`;
    const wordId = `hub-correct-word-${e.id}`;

    const heardInput = h("input", {
      id: heardId,
      class: "hub-input",
      type: "text",
      placeholder: "Ex.: cloud code",
    }) as HTMLInputElement;
    heardInput.value = correctionDraft.from;
    heardInput.addEventListener("input", () => {
      correctionDraft.from = heardInput.value;
    });

    const writtenInput = h("input", {
      id: writtenId,
      class: "hub-input",
      type: "text",
      placeholder: "Ex.: Claude Code",
    }) as HTMLInputElement;
    writtenInput.value = correctionDraft.to;
    writtenInput.addEventListener("input", () => {
      correctionDraft.to = writtenInput.value;
    });

    const wordInput = h("input", {
      id: wordId,
      class: "hub-input",
      type: "text",
      placeholder: "Ex.: Node.js",
    }) as HTMLInputElement;
    wordInput.value = correctionDraft.word;

    const updateHint = () => {
      const val = (wordInput.value ?? "").trim();
      if (correctionMode === "dictionary" && val && !canMatchOffline(val)) {
        hint.textContent =
          "Termos de um único caractere ou só símbolos não se aplicam offline. Use Substituição.";
      } else {
        hint.textContent = "Aplicado offline em todos os ditados.";
      }
    };
    wordInput.addEventListener("input", () => {
      correctionDraft.word = wordInput.value;
      updateHint();
    });

    const replacementFields = h(
      "div",
      { class: "hub-correct-pair" },
      h(
        "div",
        { class: "hub-correct-field" },
        h("label", { for: heardId, text: "Ouvido" }),
        heardInput,
      ),
      h("span", {
        class: "hub-correct-arrow",
        "aria-hidden": "true",
        text: "→",
      }),
      h(
        "div",
        { class: "hub-correct-field" },
        h("label", { for: writtenId, text: "Escrito" }),
        writtenInput,
      ),
    );

    const dictionaryFields = h(
      "div",
      { class: "hub-correct-single" },
      h(
        "div",
        { class: "hub-correct-field" },
        h("label", { for: wordId, text: "Palavra" }),
        wordInput,
      ),
    );

    const syncMode = () => {
      replacementFields.hidden = correctionMode !== "replacement";
      dictionaryFields.hidden = correctionMode !== "dictionary";
      panelErr.clear();
      updateHint();
    };

    const modeSwitch = segmented<"dictionary" | "replacement">(
      [
        ["dictionary", "Dicionário"],
        ["replacement", "Substituição"],
      ],
      correctionMode,
      (next) => {
        correctionMode = next;
        if (next === "dictionary" && !wordInput.value && heardInput.value) {
          wordInput.value = heardInput.value;
          correctionDraft.word = heardInput.value;
        } else if (
          next === "replacement" &&
          !heardInput.value &&
          wordInput.value
        ) {
          heardInput.value = wordInput.value;
          correctionDraft.from = wordInput.value;
        }
        syncMode();
      },
      "Modo de correção",
    );

    const tokenBar = h("div", { class: "hub-correct-tokens" });
    if (tokens.length > 0) {
      tokenBar.append(
        h("span", { class: "hub-correct-tokens-label", text: "Termos:" }),
      );
      const chipButtons: HTMLButtonElement[] = [];
      for (const tok of tokens) {
        const chip = toggleButton({
          pressed: correctionDraft.token === tok,
          attrs: { class: "hub-correct-chip" },
          text: tok,
        });
        chip.addEventListener("click", () => {
          correctionDraft.token = tok;
          for (const other of chipButtons) {
            setPressed(other, other === chip);
          }
          if (correctionMode === "dictionary") {
            wordInput.value = tok;
            correctionDraft.word = tok;
            updateHint();
            wordInput.focus();
          } else {
            heardInput.value = tok;
            correctionDraft.from = tok;
            writtenInput.focus();
          }
        });
        chipButtons.push(chip);
        tokenBar.append(chip);
      }
    }

    const doSave = async () => {
      panelErr.clear();
      if (correctionMode === "dictionary") {
        const w = (wordInput.value ?? "").trim();
        if (!w) {
          panelErr.show("Escreva uma palavra para salvar no dicionário.");
          return;
        }
        const res = await saveHistory(async () => {
          const current = (await FlowBridge.words()) ?? {
            words: [],
            replacements: [],
          };
          if (current.words.some((x) => x.toLowerCase() === w.toLowerCase())) {
            throw new Error(`A palavra «${w}» já está no dicionário.`);
          }
          await FlowBridge.setWords({
            words: [...current.words, w],
            replacements: current.replacements,
          });
        });
        if (res === "saved") {
          closeCorrection(e.id, true);
          showFeedback(`Adicionado ao dicionário: ${w}`);
        }
      } else {
        const f = (heardInput.value ?? "").trim();
        const w = (writtenInput.value ?? "").trim();
        if (!f || !w) {
          panelErr.show("Preencha os campos Ouvido e Escrito.");
          return;
        }
        const res = await saveHistory(async () => {
          const current = (await FlowBridge.words()) ?? {
            words: [],
            replacements: [],
          };
          const nextReps = [
            ...current.replacements.filter(
              (r) => r.from.toLowerCase() !== f.toLowerCase(),
            ),
            { id: newCorrectionId(), from: f, to: w },
          ];
          await FlowBridge.setWords({
            words: current.words,
            replacements: nextReps,
          });
        });
        if (res === "saved") {
          closeCorrection(e.id, true);
          showFeedback(`Substituição salva: ${f} → ${w}`);
        }
      }
    };

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Enter") {
        void doSave();
      }
    };
    heardInput.addEventListener("keydown", onKey);
    writtenInput.addEventListener("keydown", onKey);
    wordInput.addEventListener("keydown", onKey);

    syncMode();

    const panel = h(
      "div",
      { class: "hub-correct-panel", "data-purpose": "inline-correction-panel" },
      h("div", { class: "hub-correct-top" }, modeSwitch, tokenBar),
      replacementFields,
      dictionaryFields,
      panelErr.el,
      h(
        "div",
        { class: "hub-correct-foot" },
        hint,
        h(
          "div",
          { class: "hub-inline-actions" },
          button("Cancelar", () => closeCorrection(e.id, true), "subtle", true),
          button("Salvar", () => void doSave(), "primary", true),
        ),
      ),
    );
    panel.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeCorrection(e.id, true);
      }
    });
    return panel;
  }

  function draw() {
    preserveFocusAroundRedraw(list, () => {
      drawList();
    });
    if (pendingCorrectionFocusId) {
      const targetId = pendingCorrectionFocusId;
      pendingCorrectionFocusId = null;
      const input = list.querySelector(
        `#hub-correct-heard-${targetId}`,
      ) as HTMLElement | null;
      input?.focus?.();
    }
  }

  function drawList() {
    clear(list);
    if (status.prefs.keepDays === 0) {
      countLabel.textContent = "";
      list.append(
        emptyState(
          "Histórico de ditados desligado",
          t("The history is off. Turn it on in Settings → Privacy."),
          [
            button(
              "Ajustes de voz",
              () => ctx.navigate("flowsettings"),
              "primary",
              true,
            ),
          ],
        ),
      );
      return;
    }
    const shown = query
      ? entries.filter((e) => matchesSearch(`${e.text} ${e.app ?? ""}`, query))
      : entries;
    const pageEntries = shown.slice(0, visibleLimit);
    countLabel.textContent =
      entries.length > 0
        ? `Mostrando ${number(pageEntries.length)} de ${number(shown.length)}`
        : "";
    if (shown.length === 0) {
      if (query) {
        list.append(
          emptyState("Nenhum ditado encontrado", t("No dictation matches."), [
            button(
              "Limpar busca",
              () => {
                search.value = "";
                query = "";
                draw();
              },
              "primary",
              true,
            ),
          ]),
        );
      } else {
        list.append(
          emptyState(
            "Nenhuma transcrição ainda",
            `Segure ${key} em qualquer app ou use a caixa de teste acima.`,
            [
              button(
                "Testar ditado agora",
                () => {
                  focusDictationTestBox(page);
                },
                "primary",
                true,
              ),
              button(
                "Ajustes de voz",
                () => ctx.navigate("flowsettings"),
                "",
                true,
              ),
            ],
          ),
        );
      }
      return;
    }
    let group: HTMLElement | null = null;
    let groupDay = "";
    for (const e of pageEntries) {
      const d = dayKey(e.date);
      if (!group || d !== groupDay) {
        groupDay = d;
        list.append(h("div", { class: "hub-day", text: dayTitle(e.date) }));
        group = h("div", { class: "hub-entries" });
        list.append(group);
      }
      const isCorrecting = correctingId === e.id;
      const when = h(
        "div",
        { class: "when" },
        h("span", { class: "hub-time", text: time(e.date) }),
      );
      if (e.app)
        when.append(h("span", { class: "hub-tag", text: e.app, title: e.app }));
      const correctBtn = iconButton("pencil", "Corrigir", () =>
        openCorrection(e),
      );
      correctBtn.setAttribute("data-focus-key", `dictation-correct-${e.id}`);
      correctBtn.setAttribute("aria-expanded", String(isCorrecting));
      if (isCorrecting) correctBtn.classList.add("active");
      const tools = h(
        "div",
        { class: "tools" },
        correctBtn,
        copyIconButton(t("Copy"), () => void FlowBridge.copy(e.text)),
        iconButton("trash", t("Delete"), () => {
          const removed = e;
          void saveHistory(async () => {
            await FlowBridge.deleteEntry(removed.id);
            entries = entries.filter((x) => x.id !== removed.id);
            if (correctingId === removed.id) correctingId = null;
            draw();
          }).then((res) => {
            if (res !== "saved") return;
            undoHistory.show(
              "Ditado removido do histórico.",
              async () => {
                const restored = await saveHistory(async () => {
                  await FlowBridge.restoreEntry(removed);
                  const without = entries.filter((x) => x.id !== removed.id);
                  const pos = without.findIndex((x) => x.date < removed.date);
                  if (pos === -1) {
                    entries = [...without, removed];
                  } else {
                    entries = [
                      ...without.slice(0, pos),
                      removed,
                      ...without.slice(pos),
                    ];
                  }
                  draw();
                });
                return restored === "saved";
              },
              "Ditado restaurado no histórico.",
            );
          });
        }),
      );
      const entryRow = h(
        "div",
        { class: "hub-entry" },
        when,
        h("div", { class: "words", text: e.text }),
        tools,
      );
      const wrap = h(
        "div",
        {
          class: isCorrecting
            ? "hub-entry-wrap is-correcting"
            : "hub-entry-wrap",
        },
        entryRow,
      );
      if (isCorrecting) {
        wrap.append(buildCorrectionPanel(e));
      }
      group.append(wrap);
    }
    if (shown.length > visibleLimit) {
      list.append(
        h(
          "div",
          { class: "hub-load-more" },
          button("Mostrar mais", () => {
            visibleLimit += PAGE_SIZE;
            draw();
          }),
        ),
      );
    }
  }

  const left = h(
    "div",
    { style: "display:flex;flex-direction:column;gap:10px;min-width:0" },
    h(
      "div",
      { class: "hub-history-head" },
      h("div", { class: "hub-history-title" }, label(t("History")), countLabel),
      search,
    ),
    feedback.el,
  );
  left.dataset.anchor = "flow.history";
  const saveHistory = pageSave(left);
  const undoHistory = undoBanner(left, { append: false });
  left.append(undoHistory.el, list);
  const right = h(
    "div",
    { style: "display:flex;flex-direction:column;gap:14px" },
    numbers(stats),
    promo(ctx),
  );
  page.append(h("div", { class: "hub-columns" }, left, right));
  draw();
  if (navTarget?.focusTestBox) {
    focusDictationTestBox(page);
  }

  const unlisten = await onEvent<FlowEntry | null>("flow-history", (entry) => {
    if (!entry) return;
    entries = [entry, ...entries.filter((x) => x.id !== entry.id)];
    draw();
    void FlowBridge.stats().then((s) =>
      right.firstElementChild?.replaceWith(numbers(s)),
    );
  });
  const prevLeave = ctx.onLeave;
  ctx.onLeave = () => {
    undoHistory.clear();
    unlisten();
    prevLeave?.();
  };
}

function numbers(stats: FlowStats | null): HTMLElement {
  const all = stats?.all;
  const big = (value: string, text: string) =>
    h(
      "div",
      { class: "hub-big-number" },
      h("b", { text: value }),
      h("span", { text }),
    );
  const ok = h("div", { class: "hub-ok" });
  ok.append(icon("check"), h("span", { text: t("Unlimited and free") }));
  ok.querySelector("svg")?.setAttribute(
    "style",
    "width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:2.2",
  );
  return card(
    big(shortCount(all?.words ?? 0), t("words dictated")),
    big(number(all?.wordsPerMinute ?? 0), t("words/min")),
    big(number(stats?.streak ?? 0), t("days in a row")),
    h("div", { class: "hub-divider" }),
    ok,
  );
}

function promo(ctx: HubContext): HTMLElement {
  return glowCard(
    "#FB923C",
    h("div", { style: "font:700 15px var(--font)", text: t("The Notetaker") }),
    h("div", {
      class: "hub-note",
      style: "color:#b7bbc2",
      text: "Grave reuniões (microfone e áudio do sistema) ou dite ideias (só microfone), com resumo por modelo e ações locais.",
    }),
    h("button", {
      class: "hub-link",
      text: t("Open the Notetaker →"),
      onclick: () => ctx.navigate("notes"),
    }),
  );
}

/** Local dictation setup, live microphone meter, and inline dictation sandbox. */
function setup(
  ctx: HubContext,
  key: string,
  opts: { startExpanded?: boolean } = {},
): HTMLElement {
  const status = ctx.status;
  const ready = isDictationReady(status);
  let expanded = !ready || Boolean(opts.startExpanded);

  const mics: [string, string][] = [
    ["", t("System default")],
    ...status.mics.map((m): [string, string] => [m.name, m.name]),
  ];
  if (status.prefs.mic && !mics.some(([id]) => id === status.prefs.mic)) {
    mics.push([status.prefs.mic, status.prefs.mic]);
  }
  let selectedMic = status.prefs.mic;
  const micTest = createMicTestControl(ctx, () => selectedMic);
  const micSelect = select(
    mics,
    status.prefs.mic,
    (mic) => {
      selectedMic = mic;
      void ctx
        .setPrefs((p) => (p.mic = mic))
        .then(() => micTest.restartIfTesting(mic));
    },
    t("Microphone"),
  );

  const modelRow = row(
    "Whisper Large v3 Turbo",
    null,
    modelsControl(ctx, () => ctx.navigate("dictation"), "whisper"),
  );

  const leftCol = h(
    "div",
    { class: "hub-setup-col" },
    h(
      "div",
      { class: "hub-setup-row" },
      row(
        "Ativar ditado",
        null,
        toggle(
          status.prefs.enabled,
          (on) => {
            void ctx
              .setPrefs((p) => (p.enabled = on))
              .then(() => ctx.navigate("dictation"));
          },
          "Ativar ditado",
        ),
      ),
    ),
    h("div", { class: "hub-setup-row" }, row(t("Microphone"), null, micSelect)),
    h("div", { class: "hub-setup-row" }, modelRow),
  );

  const testBox = createDictationTestBox(key);
  const rightCol = h(
    "div",
    { class: "hub-mic-sandbox" },
    micTest.el,
    testBox.el,
  );

  const setupPanelId = "hub-dictation-setup-panel";
  const collapseBtn = ready
    ? button(
        "Recolher",
        () => {
          setExpanded(false);
        },
        "subtle",
        true,
      )
    : null;
  if (collapseBtn) {
    collapseBtn.setAttribute("aria-expanded", "true");
    collapseBtn.setAttribute("aria-controls", setupPanelId);
  }

  const head = h(
    "div",
    { class: "hub-setup-head" },
    h("h2", { class: "hub-setup-title", text: "Configurar ditado local" }),
    ...(collapseBtn ? [collapseBtn] : []),
  );

  const section = card(
    head,
    h("div", { class: "hub-setup-grid" }, leftCol, rightCol),
  );
  section.id = setupPanelId;
  section.classList.add("hub-setup-card");
  section.setAttribute("aria-label", t("Dictate anywhere on your computer"));

  if (!ready) {
    return section;
  }

  const expandBtn = h("button", {
    type: "button",
    class: "hub-btn small hub-setup-expand-btn",
    "data-setup-expand": "true",
    "aria-expanded": String(expanded),
    "aria-controls": setupPanelId,
    text: "Configurar e testar",
  }) as HTMLButtonElement;

  const readyBar = h(
    "div",
    {
      class: "hub-setup-ready-bar",
      "data-setup-ready-bar": "true",
    },
    h(
      "div",
      { class: "hub-setup-ready-info" },
      h("span", { class: "hub-setup-ready-dot", "aria-hidden": "true" }),
      h("span", {
        class: "hub-setup-ready-label",
        text: "Ditado local pronto",
      }),
      h(
        "span",
        { class: "hub-setup-ready-hint" },
        h("span", { text: "Segure" }),
        keycap(key),
      ),
    ),
    expandBtn,
  );

  const wrap = h(
    "div",
    { class: "hub-setup-wrap" },
    readyBar,
    section,
  ) as HTMLElement & { __expandSetup?: () => void };

  const setExpanded = (next: boolean) => {
    expanded = next;
    readyBar.hidden = expanded;
    section.hidden = !expanded;
    wrap.setAttribute("data-setup-collapsed", String(!expanded));
    expandBtn.setAttribute("aria-expanded", String(expanded));
    collapseBtn?.setAttribute("aria-expanded", String(expanded));
    if (!expanded && micTest.isTesting()) {
      void micTest.stop();
    }
  };

  wrap.__expandSetup = () => {
    if (!expanded) setExpanded(true);
  };

  expandBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setExpanded(true);
  });
  readyBar.addEventListener("click", () => {
    setExpanded(true);
  });

  setExpanded(expanded);
  return wrap;
}
