// Dictation: today's dictations with search and copy, the big numbers, and the
// way to the Notetaker. Until dictation is set up, the steps to get there.
// Port of FlowHubHome.swift.

import { onEvent } from "../../core/bridge";
import {
  canMatchOffline,
  dictationModel,
  FlowBridge,
  type FlowEntry,
  type FlowPrefs,
  type FlowStats,
  type FlowStatus,
  flowKeyId,
  matchesSearch,
  type SpeechModel,
  type Style,
} from "../../core/flow";
import { liveBannerSlot } from "../../core/live-region";
import { userErrorText } from "../../core/user-error";
import { t, tl } from "../../i18n/runtime";
import { preserveFocusAroundRedraw } from "../../views/a11y";
import { clear, h, setPressed, toggleButton } from "../../views/dom";
import { glowCard } from "../hero";
import {
  createDictationTestBox,
  createMicTestControl,
  focusDictationTestBox,
} from "../mic-sandbox";
import { createPrefsSaver } from "../prefs-save";
import { pageSave, undoBanner } from "../save";
import type { HubContext } from "../shell";
import {
  button,
  card,
  contextualLabel,
  copyIconButton,
  createAsyncActionGuard,
  emptyState,
  errorState,
  type FieldErrorSlot,
  fieldErrorSlot,
  icon,
  iconButton,
  keycap,
  keyLabel,
  label,
  loadingState,
  number,
  row,
  sectionNoticeSlot,
  segmented,
  select,
  setContextualLabel,
  shortCount,
  syncSelect,
  syncToggle,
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

function entryActionContext(e: FlowEntry): string {
  const stamp = time(e.date);
  const normalized = (e.text ?? "").replace(/\s+/g, " ").trim();
  const snippet =
    normalized.length > 40 ? `${normalized.slice(0, 39)}…` : normalized;
  return snippet ? `${stamp} — ${snippet}` : stamp;
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function createWavPlaybackUrl(b64: string): {
  url: string;
  revoke: (() => void) | null;
} {
  if (
    typeof Blob !== "undefined" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function"
  ) {
    const bytes = decodeBase64ToBytes(b64);
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" });
    const url = URL.createObjectURL(blob);
    return {
      url,
      revoke: () => {
        if (typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(url);
        }
      },
    };
  }
  return { url: `data:audio/wav;base64,${b64}`, revoke: null };
}

export async function dictationPage(page: HTMLElement, ctx: HubContext) {
  const historyLoading = loadingState(t("Loading dictation history…"));
  page.append(historyLoading);
  const status = ctx.status;
  const navTarget = ctx.consumeNavigationTarget?.() ?? null;
  const key = keyLabel(flowKeyId(status.prefs), status.platform);

  const captureNotice = sectionNoticeSlot();
  const captureGuard = createAsyncActionGuard(() => [
    recordMeeting,
    recordIdea,
  ]);
  const startCapture = (mode: "meeting" | "idea") => {
    if (captureGuard.busy) return;
    captureNotice.clear();
    const activeBtn = mode === "meeting" ? recordMeeting : recordIdea;
    void captureGuard
      .run(
        async () => {
          await FlowBridge.startNote(mode);
          await ctx.navigate("notes");
        },
        {
          button: activeBtn,
          pendingText: "Iniciando…",
        },
      )
      .catch((err) => {
        captureNotice.show(
          userErrorText(err, "Não foi possível iniciar a gravação da nota.", {
            context: "hub.dictation.startCapture",
          }),
          { force: true },
        );
      });
  };
  const recordMeeting = button(
    "Gravar reunião",
    () => startCapture("meeting"),
    "primary",
  );
  recordMeeting.title = "Microfone e áudio do sistema";
  recordMeeting.prepend(
    h("span", {
      class: "hub-rec on-accent",
    }),
  );
  const recordIdea = button("Ditar ideia", () => startCapture("idea"));
  recordIdea.title = "Apenas microfone";
  page.append(
    ctx.hero(
      "dictation",
      t("Dictation"),
      t("Hold {0} anywhere, speak, let go: it's pasted.", { 0: key }),
      [recordMeeting, recordIdea],
    ),
  );
  page.append(captureNotice.el);

  const setupSection = setup(ctx, key, {
    startExpanded: Boolean(navTarget?.expandSetup || navTarget?.focusTestBox),
  });
  page.append(setupSection);

  let history: FlowEntry[] | null = null;
  let stats: FlowStats | null = null;
  let historyError = "";
  try {
    const [loadedHistory, loadedStats] = await Promise.all([
      FlowBridge.history(),
      FlowBridge.stats(),
    ]);
    history = loadedHistory ?? [];
    stats = loadedStats;
  } catch (err) {
    historyError = userErrorText(
      err,
      t("Could not load dictation history. Try again."),
      { context: "hub.dictation.history" },
    );
  }
  historyLoading.remove();
  let entries: FlowEntry[] = history ?? [];
  let query = "";
  let visibleLimit = PAGE_SIZE;
  let correctingId: string | null = null;
  let correctionMode: "dictionary" | "replacement" = "replacement";
  let correctionDraft = { word: "", from: "", to: "", token: "" };
  let playingId: string | null = null;
  let loadingAudioId: string | null = null;
  let activeAudio: HTMLAudioElement | null = null;
  let activeAudioRevoke: (() => void) | null = null;
  let playToken = 0;
  let retranscribingPanelId: string | null = null;
  let retranscribingBusyId: string | null = null;
  const retranscribeErrors = new Map<string, string>();
  let activeRetranscribeErr: { id: string; slot: FieldErrorSlot } | null = null;
  let retranscribeDraft: { profile: SpeechModel; style: Style } = {
    profile: status.prefs.speechModel ?? "whisper",
    style: status.prefs.defaultStyle ?? "natural",
  };
  let pendingRetranscribeFocusId: string | null = null;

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

  function stopPlayback() {
    playToken += 1;
    if (activeAudio) {
      activeAudio.onended = null;
      activeAudio.onerror = null;
      try {
        activeAudio.pause();
      } catch {
        // Ignore pause errors when audio element is already torn down.
      }
      activeAudio = null;
    }
    if (activeAudioRevoke) {
      activeAudioRevoke();
      activeAudioRevoke = null;
    }
    playingId = null;
    loadingAudioId = null;
  }

  async function togglePlay(e: FlowEntry) {
    if (playingId === e.id || loadingAudioId === e.id) {
      stopPlayback();
      draw();
      return;
    }
    stopPlayback();
    const token = ++playToken;
    loadingAudioId = e.id;
    draw();
    try {
      const b64 = await FlowBridge.entryAudio(e.id);
      if (token !== playToken) return;
      const { url, revoke } = createWavPlaybackUrl(b64);
      const audio = new Audio(url);
      activeAudio = audio;
      activeAudioRevoke = revoke;
      audio.onended = () => {
        if (token !== playToken) return;
        stopPlayback();
        draw();
      };
      audio.onerror = () => {
        if (token !== playToken) return;
        stopPlayback();
        draw();
        showFeedback("Não foi possível reproduzir o áudio deste ditado.");
      };
      await audio.play();
      if (token !== playToken) return;
      loadingAudioId = null;
      playingId = e.id;
      draw();
    } catch (err) {
      if (token !== playToken) return;
      stopPlayback();
      draw();
      showFeedback(
        userErrorText(err, "Não foi possível abrir o áudio deste ditado.", {
          context: "hub.dictation.playAudio",
        }),
      );
    }
  }

  function focusRetranscribeTrigger(entryId: string) {
    (
      list.querySelector(
        `[data-focus-key="dictation-retranscribe-${entryId}"]`,
      ) as HTMLElement | null
    )?.focus?.();
  }

  function closeRetranscribe(entryId: string, restoreFocus = true) {
    if (retranscribingPanelId !== entryId) return;
    retranscribingPanelId = null;
    retranscribeErrors.delete(entryId);
    draw();
    if (restoreFocus) focusRetranscribeTrigger(entryId);
  }

  function openRetranscribe(e: FlowEntry) {
    if (retranscribingPanelId === e.id) {
      closeRetranscribe(e.id, true);
      return;
    }
    if (retranscribingPanelId) {
      retranscribeErrors.delete(retranscribingPanelId);
    }
    correctingId = null;
    retranscribingPanelId = e.id;
    retranscribeErrors.delete(e.id);
    retranscribeDraft = {
      profile: status.prefs.speechModel ?? "whisper",
      style: status.prefs.defaultStyle ?? "natural",
    };
    showFeedback("");
    pendingRetranscribeFocusId = e.id;
    draw();
  }

  function openCorrection(e: FlowEntry) {
    if (correctingId === e.id) {
      closeCorrection(e.id, true);
      return;
    }
    if (retranscribingPanelId) {
      retranscribeErrors.delete(retranscribingPanelId);
    }
    retranscribingPanelId = null;
    correctingId = e.id;
    correctionMode = "replacement";
    correctionDraft = { word: "", from: "", to: "", token: "" };
    showFeedback("");
    pendingCorrectionFocusId = e.id;
    draw();
  }

  function buildRetranscribePanel(e: FlowEntry): HTMLElement {
    const busy = retranscribingBusyId === e.id;
    const panelErr = fieldErrorSlot({
      class: "hub-warn",
      politeness: "assertive",
      hideWhenEmpty: true,
      id: `hub-retranscribe-err-${e.id}`,
    });
    activeRetranscribeErr = { id: e.id, slot: panelErr };
    const persistedError = retranscribeErrors.get(e.id);
    if (persistedError) {
      panelErr.show(persistedError, { silent: true });
    }
    const profileId = `hub-retranscribe-profile-${e.id}`;
    const styleId = `hub-retranscribe-style-${e.id}`;

    const profileSelect = select(
      [
        ["whisper", "Whisper (local)"],
        ["arara_pt_br", "Arara PT-BR (local)"],
      ],
      retranscribeDraft.profile,
      (v) => {
        retranscribeDraft.profile = v as SpeechModel;
        retranscribeErrors.delete(e.id);
        panelErr.clear();
      },
      { label: "Modelo de ditado" },
    ) as HTMLSelectElement;
    profileSelect.id = profileId;
    profileSelect.setAttribute(
      "data-focus-key",
      `dictation-retranscribe-profile-${e.id}`,
    );
    profileSelect.disabled = busy;

    const styleSelect = select(
      [
        ["verbatim", "Literal (Verbatim)"],
        ["natural", "Natural"],
        ["polished", "Polido (Polished)"],
      ],
      retranscribeDraft.style,
      (v) => {
        retranscribeDraft.style = v as Style;
        retranscribeErrors.delete(e.id);
        panelErr.clear();
      },
      { label: "Estilo de limpeza" },
    ) as HTMLSelectElement;
    styleSelect.id = styleId;
    styleSelect.setAttribute(
      "data-focus-key",
      `dictation-retranscribe-style-${e.id}`,
    );
    styleSelect.disabled = busy;

    const runRetranscribe = async () => {
      if (retranscribingBusyId) return;
      retranscribeErrors.delete(e.id);
      panelErr.clear();
      const previous = { ...e };
      retranscribingBusyId = e.id;
      draw();
      try {
        const updated = await FlowBridge.retranscribeEntry(e.id, {
          profile: retranscribeDraft.profile,
          style: retranscribeDraft.style,
        });
        retranscribingBusyId = null;
        retranscribeErrors.delete(e.id);
        const idx = entries.findIndex((x) => x.id === updated.id);
        if (idx >= 0) {
          entries = [
            ...entries.slice(0, idx),
            updated,
            ...entries.slice(idx + 1),
          ];
        }
        if (retranscribingPanelId === e.id) {
          closeRetranscribe(e.id, true);
        } else {
          draw();
        }
        showFeedback("Ditado transcrito de novo.");
        undoHistory.show(
          "Ditado transcrito de novo.",
          async () => {
            const restored = await saveHistory(async () => {
              await FlowBridge.restoreEntry(previous);
              const pos = entries.findIndex((x) => x.id === previous.id);
              if (pos >= 0) {
                entries = [
                  ...entries.slice(0, pos),
                  previous,
                  ...entries.slice(pos + 1),
                ];
              }
              draw();
            });
            return restored === "saved";
          },
          "Texto anterior restaurado.",
        );
      } catch (err) {
        const errMsg = userErrorText(
          err,
          "Não foi possível transcrever de novo este ditado.",
          {
            context: "hub.dictation.retranscribe",
          },
        );
        retranscribingBusyId = null;
        retranscribeErrors.set(e.id, errMsg);
        draw();
        if (activeRetranscribeErr?.id === e.id) {
          activeRetranscribeErr.slot.show(errMsg, { force: true });
        }
      }
    };

    const runBtn = button(
      busy ? "Transcrevendo de novo…" : "Transcrever de novo",
      () => {
        if (busy || retranscribingBusyId) return;
        void runRetranscribe();
      },
      "primary",
      true,
    );
    runBtn.setAttribute("data-focus-key", `dictation-retranscribe-run-${e.id}`);
    if (busy) {
      runBtn.setAttribute("aria-disabled", "true");
    }
    const cancelBtn = button(
      "Cancelar",
      () => {
        if (busy || retranscribingBusyId === e.id) return;
        closeRetranscribe(e.id, true);
      },
      "subtle",
      true,
    );
    cancelBtn.setAttribute(
      "data-focus-key",
      `dictation-retranscribe-cancel-${e.id}`,
    );
    if (busy) {
      cancelBtn.setAttribute("aria-disabled", "true");
    }

    const panel = h(
      "div",
      {
        class: "hub-retranscribe-panel",
        "data-purpose": "inline-retranscribe-panel",
        ...(busy ? { "aria-busy": "true" } : {}),
      },
      h(
        "div",
        { class: "hub-retranscribe-grid" },
        h(
          "div",
          { class: "hub-correct-field" },
          h("label", { for: profileId, text: "Modelo" }),
          profileSelect,
        ),
        h(
          "div",
          { class: "hub-correct-field" },
          h("label", { for: styleId, text: "Estilo" }),
          styleSelect,
        ),
      ),
      panelErr.el,
      h(
        "div",
        { class: "hub-correct-foot" },
        h("p", {
          class: "hub-correct-note",
          text: "Roda em segundo plano sem bloquear novos ditados, usando seu dicionário atual.",
        }),
        h("div", { class: "hub-inline-actions" }, cancelBtn, runBtn),
      ),
    );
    panel.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && !busy) {
        ev.preventDefault();
        ev.stopPropagation();
        closeRetranscribe(e.id, true);
      }
    });
    return panel;
  }

  function buildCorrectionPanel(e: FlowEntry): HTMLElement {
    const tokens = extractTokens(e.text);
    const panelErr = fieldErrorSlot({
      class: "hub-warn",
      politeness: "assertive",
      hideWhenEmpty: true,
      id: `hub-correct-err-${e.id}`,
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
            panelErr.clearControl(wordInput, { clearSlotIfEmpty: true });
            updateHint();
            wordInput.focus();
          } else {
            heardInput.value = tok;
            correctionDraft.from = tok;
            panelErr.clearControl(heardInput, { clearSlotIfEmpty: true });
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
          panelErr.show("Escreva uma palavra para salvar no dicionário.", {
            controls: [wordInput],
            focusFirst: true,
            clearOnInput: true,
          });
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
          const invalid: HTMLInputElement[] = [];
          if (!f) invalid.push(heardInput);
          if (!w) invalid.push(writtenInput);
          panelErr.show("Preencha os campos Ouvido e Escrito.", {
            controls: invalid,
            focusFirst: true,
            clearOnInput: true,
          });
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
    if (pendingRetranscribeFocusId) {
      const targetId = pendingRetranscribeFocusId;
      pendingRetranscribeFocusId = null;
      const selectEl = list.querySelector(
        `#hub-retranscribe-profile-${targetId}`,
      ) as HTMLElement | null;
      selectEl?.focus?.();
    }
  }

  function drawList() {
    activeRetranscribeErr = null;
    clear(list);
    if (historyError) {
      list.append(
        errorState(t("Could not load dictation history"), historyError, () => {
          historyError = "";
          list.replaceChildren(loadingState(t("Loading dictation history…")));
          void Promise.all([FlowBridge.history(), FlowBridge.stats()])
            .then(([nextHistory, nextStats]) => {
              entries = nextHistory ?? [];
              stats = nextStats;
              historyError = "";
            })
            .catch((err) => {
              historyError = userErrorText(
                err,
                t("Could not load dictation history. Try again."),
                { context: "hub.dictation.history" },
              );
            })
            .finally(draw);
        }),
      );
      countLabel.textContent = "";
      return;
    }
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
        list.append(h("h3", { class: "hub-day", text: dayTitle(e.date) }));
        group = h("div", { class: "hub-entries" });
        list.append(group);
      }
      const isCorrecting = correctingId === e.id;
      const isRetranscribing = retranscribingPanelId === e.id;
      const isPlaying = playingId === e.id;
      const isLoadingAudio = loadingAudioId === e.id;
      const entryCtx = entryActionContext(e);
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
      setContextualLabel(correctBtn, "Corrigir", entryCtx);
      correctBtn.setAttribute("data-focus-key", `dictation-correct-${e.id}`);
      correctBtn.setAttribute("aria-expanded", String(isCorrecting));
      if (isCorrecting) correctBtn.classList.add("active");

      const rowActions: HTMLElement[] = [];
      if (e.hasAudio === true) {
        const playLabel = isPlaying ? "Parar áudio" : "Ouvir ditado";
        const playBtn = iconButton(
          isPlaying ? "stop" : "play",
          playLabel,
          () => void togglePlay(e),
        );
        setContextualLabel(playBtn, playLabel, entryCtx);
        playBtn.setAttribute("data-focus-key", `dictation-play-${e.id}`);
        if (isLoadingAudio) playBtn.setAttribute("aria-busy", "true");
        if (isPlaying || isLoadingAudio) playBtn.classList.add("active");
        rowActions.push(playBtn);

        const retranscribeBtn = iconButton(
          "refresh",
          "Transcrever de novo",
          () => openRetranscribe(e),
        );
        setContextualLabel(retranscribeBtn, "Transcrever de novo", entryCtx);
        retranscribeBtn.setAttribute(
          "data-focus-key",
          `dictation-retranscribe-${e.id}`,
        );
        retranscribeBtn.setAttribute("aria-expanded", String(isRetranscribing));
        if (isRetranscribing || retranscribingBusyId === e.id) {
          retranscribeBtn.classList.add("active");
        }
        rowActions.push(retranscribeBtn);
      }

      const copyBtnWrap = copyIconButton(
        t("Copy"),
        () => void FlowBridge.copy(e.text),
        {
          focusKey: `dictation-copy-${e.id}`,
          ariaLabel: contextualLabel(t("Copy"), entryCtx),
        },
      );
      const deleteBtn = iconButton("trash", t("Delete"), () => {
        const removed = e;
        if (playingId === removed.id || loadingAudioId === removed.id) {
          stopPlayback();
        }
        void saveHistory(async () => {
          await FlowBridge.deleteEntry(removed.id);
          entries = entries.filter((x) => x.id !== removed.id);
          if (correctingId === removed.id) correctingId = null;
          if (retranscribingPanelId === removed.id) {
            retranscribingPanelId = null;
          }
          retranscribeErrors.delete(removed.id);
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
            () => {
              if (removed.hasAudio) {
                void FlowBridge.purgeEntryAudio(removed.id);
              }
            },
          );
        });
      });
      setContextualLabel(deleteBtn, t("Delete"), entryCtx);
      deleteBtn.setAttribute("data-focus-key", `dictation-delete-${e.id}`);

      const tools = h(
        "div",
        { class: "tools" },
        ...rowActions,
        correctBtn,
        copyBtnWrap,
        deleteBtn,
      );
      const entryRow = h(
        "div",
        { class: "hub-entry" },
        when,
        h("div", { class: "words", text: e.text }),
        tools,
      );
      const wrapClasses = ["hub-entry-wrap"];
      if (isCorrecting) wrapClasses.push("is-correcting");
      if (isRetranscribing) wrapClasses.push("is-retranscribing");
      const wrap = h("div", { class: wrapClasses.join(" ") }, entryRow);
      if (isCorrecting) {
        wrap.append(buildCorrectionPanel(e));
      } else if (isRetranscribing) {
        wrap.append(buildRetranscribePanel(e));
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
    const idx = entries.findIndex((x) => x.id === entry.id);
    if (idx >= 0) {
      entries = [...entries.slice(0, idx), entry, ...entries.slice(idx + 1)];
    } else {
      entries = [entry, ...entries];
    }
    draw();
    void FlowBridge.stats().then((s) =>
      right.firstElementChild?.replaceWith(numbers(s)),
    );
  });
  const unlistenPrefs = await onEvent<FlowPrefs | null>(
    "flow-prefs",
    (prefs) => {
      if (!prefs) return;
      status.prefs = prefs;
      if (prefs.keepDays === 0 || prefs.keepAudio === false) {
        stopPlayback();
        retranscribingPanelId = null;
        retranscribeErrors.clear();
        entries = entries.map((e) =>
          e.hasAudio ? { ...e, hasAudio: false } : e,
        );
        draw();
      }
    },
  );
  const prevLeave = ctx.onLeave;
  ctx.onLeave = () => {
    stopPlayback();
    undoHistory.clear();
    unlisten();
    unlistenPrefs();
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
    h("div", { class: "hub-promo-title", text: t("The Notetaker") }),
    h("div", {
      class: "hub-note hub-promo-note",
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
  const prefsSaver = createPrefsSaver(ctx);
  const micTest = createMicTestControl(ctx, () => selectedMic);
  const micSelect = select(
    mics,
    status.prefs.mic,
    (mic) => {
      selectedMic = mic;
      void prefsSaver.save({
        change: (p) => {
          p.mic = mic;
        },
        rollback: (p) => {
          selectedMic = p.mic;
          syncSelect(micSelect, p.mic);
        },
        onSuccess: (p) => micTest.restartIfTesting(p.mic),
        errorMessage:
          "Não foi possível salvar o microfone selecionado. Tente novamente.",
      });
    },
    t("Microphone"),
  );

  const modelRow = row(
    "Whisper Large v3 Turbo",
    null,
    modelsControl(ctx, () => ctx.navigate("dictation"), "whisper"),
  );

  const enableToggle = toggle(
    status.prefs.enabled,
    (on) => {
      void prefsSaver.save({
        change: (p) => {
          p.enabled = on;
        },
        rollback: (p) => syncToggle(enableToggle, p.enabled),
        onSuccess: () => ctx.navigate("dictation"),
        errorMessage:
          "Não foi possível salvar a preferência de ditado. Tente novamente.",
      });
    },
    "Ativar ditado",
  );

  const leftCol = h(
    "div",
    { class: "hub-setup-col" },
    h(
      "div",
      { class: "hub-setup-row" },
      row("Ativar ditado", null, enableToggle),
    ),
    h("div", { class: "hub-setup-row" }, row(t("Microphone"), null, micSelect)),
    h("div", { class: "hub-setup-row" }, modelRow),
    prefsSaver.errorEl,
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
          setExpanded(false, true);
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

  const setExpanded = (next: boolean, moveFocus = false) => {
    expanded = next;
    readyBar.hidden = expanded;
    section.hidden = !expanded;
    wrap.setAttribute("data-setup-collapsed", String(!expanded));
    expandBtn.setAttribute("aria-expanded", String(expanded));
    collapseBtn?.setAttribute("aria-expanded", String(expanded));
    if (!expanded && micTest.isTesting()) {
      void micTest.stop();
    }
    if (moveFocus) {
      if (expanded) {
        collapseBtn?.focus?.();
      } else {
        expandBtn.focus?.();
      }
    }
  };

  wrap.__expandSetup = () => {
    if (!expanded) setExpanded(true);
  };

  expandBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setExpanded(true, true);
  });
  readyBar.addEventListener("click", () => {
    setExpanded(true, true);
  });

  setExpanded(expanded);
  return wrap;
}
