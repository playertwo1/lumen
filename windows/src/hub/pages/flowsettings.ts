// Flow → Settings: the key, where the pill is, the microphone, the voice
// model, the Notetaker's summaries, the window and the history. Port of
// FlowHubSettings.swift.

import {
  alertBanner,
  announce,
  resetBannerDedupe,
} from "../../core/live-region";
import {
  preserveFocusAroundRedraw,
  redrawPreservingFocus,
} from "../../views/a11y";
import { h, clear } from "../../views/dom";
import "../../pill/command-button-labels";
import { t } from "../../i18n/runtime";
import { onEvent } from "../../core/bridge";
import {
  botoesMostrados,
  CommandButtons,
  FlowBridge,
  flowKeyId,
  gravarBotoes,
  type Edge,
  type FlowKey,
  type ModelState,
  type ModelsStatus,
  type SpeechModel,
  type SpeechModelWeights,
  type SummaryBackends,
  type SummaryEngine,
} from "../../core/flow";
import {
  shortcutRecorder,
  stopActiveShortcutRecorder,
} from "../shortcut-recorder";
import { createDictationTestBox, createMicTestControl } from "../mic-sandbox";
import { createPrefsSaver } from "../prefs-save";
import type { HubContext } from "../shell";
import { createPageSave } from "../save";
import {
  drawPillMascot,
  knownPillMascot,
  pillMascots,
} from "../../pill/mascot";
import { getMascotPreferences } from "../../lumen/mascots/index";
import {
  anchor,
  button,
  card,
  createInlineConfirmScope,
  createProgressBar,
  divider,
  keyKeycap,
  keyLabel,
  label,
  number,
  type ProgressBarController,
  row,
  sectionNoticeSlot,
  segmented,
  select,
  syncSegmented,
  syncSelect,
  syncToggle,
  toggle,
} from "../ui";

const modelState = (
  models: ModelsStatus,
  _which: SpeechModelWeights,
): ModelState => models.whisper ?? { state: "missing" };

/** Quem escuta "speech-models" nesta página: um só ouvinte do Tauri por página, removido ao sair. */
interface ModelsListeners {
  subs: Set<{
    el: HTMLElement;
    seen: boolean;
    handle: (models: ModelsStatus) => void;
  }>;
  stop: () => void;
}
const modelsListeners = new WeakMap<HubContext, ModelsListeners>();

function listenModels(
  ctx: HubContext,
  sub: {
    el: HTMLElement;
    seen: boolean;
    handle: (models: ModelsStatus) => void;
  },
) {
  let shared = modelsListeners.get(ctx);
  if (!shared) {
    const subs: ModelsListeners["subs"] = new Set();
    let off: (() => void) | null = null;
    let stopped = false;
    const stop = () => {
      stopped = true;
      subs.clear();
      off?.();
      off = null;
      if (modelsListeners.get(ctx) === shared) modelsListeners.delete(ctx);
    };
    shared = { subs, stop };
    modelsListeners.set(ctx, shared);
    void onEvent<ModelsStatus>("speech-models", (models) => {
      for (const s of [...subs]) {
        if (s.el.isConnected) s.seen = true;
        else if (s.seen) {
          subs.delete(s);
          continue;
        } else continue;
        s.handle(models);
      }
      if (subs.size === 0) stop();
    }).then((unlisten) => {
      if (stopped) unlisten();
      else off = unlisten;
    });
    const prev = ctx.onLeave;
    ctx.onLeave = () => {
      prev?.();
      stop();
    };
  }
  shared.subs.add(sub);
}

const COPY_DIAGNOSTIC_LABEL = "Copiar diagnóstico";
const COPY_DIAGNOSTIC_RESET_MS = 2000;

/**
 * Copies privacy-safe diagnostic text (static or fetched on click). The result is
 * announced and the label goes back to "Copiar diagnóstico" after about 2 s.
 */
function copyDiagnosticButton(
  textOrLoader: string | (() => Promise<string | null>),
  ctx: HubContext,
): HTMLButtonElement {
  let resetTimer: ReturnType<typeof setTimeout> | null = null;
  ctx.addCleanup?.(() => {
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = null;
  });
  const report = (ok: boolean) => {
    if (resetTimer) clearTimeout(resetTimer);
    const message = ok
      ? "Diagnóstico copiado"
      : "Não foi possível copiar. Tente de novo.";
    copy.textContent = message;
    announce(message, { politeness: "polite" });
    resetTimer = setTimeout(() => {
      resetTimer = null;
      copy.textContent = COPY_DIAGNOSTIC_LABEL;
    }, COPY_DIAGNOSTIC_RESET_MS);
  };
  const write = (text: string | null) => {
    const clipboard = navigator.clipboard;
    if (!text || !clipboard?.writeText) {
      report(false);
      return;
    }
    try {
      clipboard.writeText(text).then(
        () => report(true),
        () => report(false),
      );
    } catch {
      report(false);
    }
  };
  const copy: HTMLButtonElement = button(
    COPY_DIAGNOSTIC_LABEL,
    () => {
      if (typeof textOrLoader === "string") {
        write(textOrLoader);
      } else {
        void textOrLoader().then(write, () => report(false));
      }
    },
    "",
    true,
  );
  return copy;
}

/** Download / progress / installed, for a voice model. Redraws itself. */
export function modelsControl(
  ctx: HubContext,
  onReady?: () => void,
  which: SpeechModelWeights = "whisper",
  opts: { downloadKind?: "" | "primary"; downloadLabel?: string } = {},
): HTMLElement {
  const el = h("div", {
    style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap",
  });
  const removeConfirm = createInlineConfirmScope();
  // Each redraw takes a new number: a diagnostic fetched for an earlier state is dropped.
  let generation = 0;
  let lastState: ModelState["state"] | null = null;
  let activeDownload: {
    fill: HTMLElement;
    pctNote: HTMLElement;
    progress: ProgressBarController;
  } | null = null;
  const toPct = (fraction: number) =>
    Math.round(
      Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0)) * 100,
    );
  const errorDedupeKey = `flow-model-error:${which}`;

  const draw = (models: ModelsStatus) => {
    const m = modelState(models, which);
    if (m.state === "downloading") {
      const pct = toPct(m.fraction);
      if (activeDownload) {
        activeDownload.fill.style.width = `${pct}%`;
        activeDownload.pctNote.textContent = `${pct} %`;
        activeDownload.progress.setValue(pct, { valueText: `${pct} %` });
        lastState = "downloading";
        return;
      }
      resetBannerDedupe(errorDedupeKey, "assertive");
      generation++;
      const fill = h("i", { style: `width:${pct}%` });
      const bar = h("div", { class: "hub-progress" }, fill);
      const pctNote = h("span", {
        class: "hub-note",
        text: `${pct} %`,
      });
      const cancelBtn = button(
        "Cancelar download",
        () => void FlowBridge.cancelDownload(),
        "",
        true,
      );
      cancelBtn.setAttribute("data-focus-key", `model-cancel-${which}`);
      const progress = createProgressBar({
        track: bar,
        label: "Download do modelo de voz",
      });
      preserveFocusAroundRedraw(el, () => {
        clear(el);
        el.append(bar, pctNote, cancelBtn);
      });
      progress.start("Baixando modelo de voz");
      progress.setValue(pct, { valueText: `${pct} %` });
      activeDownload = { fill, pctNote, progress };
      lastState = "downloading";
      return;
    }

    const prevDownload = activeDownload;
    activeDownload = null;
    const wasDownloading = lastState === "downloading";
    lastState = m.state;

    if (m.state !== "failed") {
      resetBannerDedupe(errorDedupeKey, "assertive");
    }
    if (wasDownloading && m.state === "ready" && prevDownload) {
      prevDownload.progress.complete("Modelo de voz instalado", {
        valueText: "100 %",
      });
    } else if (wasDownloading && m.state === "missing") {
      announce("Download do modelo cancelado", { politeness: "polite" });
    }

    const drawn = ++generation;
    preserveFocusAroundRedraw(el, () => {
      clear(el);
      if (m.state === "missing") {
        const downloadBtn = button(
          opts.downloadLabel ?? t("Download"),
          () => void FlowBridge.download(which),
          opts.downloadKind ?? "primary",
        );
        downloadBtn.setAttribute("data-focus-key", `model-download-${which}`);
        el.append(downloadBtn);
      } else if (m.state === "failed") {
        const retryBtn = button(
          t("Retry"),
          () => void FlowBridge.download(which),
        );
        retryBtn.setAttribute("data-focus-key", `model-retry-${which}`);
        const actions = h(
          "div",
          { style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap" },
          retryBtn,
        );
        el.append(
          alertBanner({
            class: "hub-note ac-error",
            dedupeKey: errorDedupeKey,
            text: m.error,
            style:
              "flex:1 1 220px;min-width:0;overflow-wrap:anywhere;white-space:normal",
          }),
          actions,
        );
        void FlowBridge.modelsDiagnostic().then((text) => {
          if (!text || drawn !== generation) return;
          const copyBtn = copyDiagnosticButton(text, ctx);
          copyBtn.setAttribute("data-focus-key", `model-diagnostic-${which}`);
          actions.append(copyBtn);
        });
      } else {
        removeConfirm.close(false);
        const ok = h("button", {
          type: "button",
          class: "hub-link",
          style: "color:var(--hub-green)",
          text: `✓ ${t("Installed")}`,
          title: t("Remove the models"),
          "data-focus-key": `model-installed-${which}`,
        });
        ok.addEventListener("click", () => {
          removeConfirm.open({
            host: el,
            trigger: ok,
            message: t("Remove the models"),
            confirmLabel: t("Remove the models"),
            cancelLabel: t("Cancel"),
            onConfirm: () => {
              void FlowBridge.removeModels(which);
            },
          });
        });
        el.append(ok);
      }
    });
  };
  draw(ctx.status.models);
  listenModels(ctx, {
    el,
    seen: false,
    handle: (models) => {
      const wasReady = modelState(ctx.status.models, which).state === "ready";
      ctx.status.models = models;
      draw(models);
      if (!wasReady && modelState(models, which).state === "ready") onReady?.();
    },
  });
  return el;
}

export async function flowSettingsPage(page: HTMLElement, ctx: HubContext) {
  const status = await ctx.refresh();
  let recorderCleanup = new AbortController();
  const prevOnLeave = ctx.onLeave;
  ctx.onLeave = () => {
    recorderCleanup.abort();
    stopActiveShortcutRecorder();
    prevOnLeave?.();
  };
  const prefs = status.prefs;
  const prefsSaver = createPrefsSaver(ctx);
  page.append(
    ctx.hero("flowsettings", t("Dictation settings"), null),
    prefsSaver.errorEl,
  );

  const tagSegmented = (seg: HTMLElement, prefix: string): HTMLElement => {
    for (const b of seg.querySelectorAll("button")) {
      const val = b.getAttribute("data-value");
      if (val !== null) b.setAttribute("data-focus-key", `${prefix}-${val}`);
    }
    return seg;
  };

  // ── Keys ──
  const keys: [FlowKey, string][] = [
    ["right_ctrl", t("Right {0}", { 0: "Ctrl" })],
    ["right_alt", t("Right {0}", { 0: "Alt" })],
    ["right_shift", t("Right {0}", { 0: "Shift" })],
    ["left_ctrl", t("Left {0}", { 0: "Ctrl" })],
    ["left_alt", t("Left {0}", { 0: "Alt" })],
    ["left_shift", t("Left {0}", { 0: "Shift" })],
    ["left_ctrl_super", "Ctrl + Win"],
    ["custom", t("A shortcut of your own…")],
  ];
  const edges: [Edge, string][] = [
    ["bottom", t("Bottom")],
    ["bottom-left", t("Bottom-left")],
    ["bottom-right", t("Bottom-right")],
    ["left", t("Left")],
    ["right", t("Right")],
    ["top", "Em cima"],
    ["hidden", "Escondida"],
  ];
  // The cancel key: a short list of keys that type nothing; a clash is refused with the reason.
  const cancelKeys: [string, string][] = [
    ["Escape", "Esc"],
    ["Pause", "Pause"],
    ["ScrollLock", "Scroll Lock"],
    ["ContextMenu", "Menu"],
    ...Array.from({ length: 12 }, (_, i): [string, string] => [
      `F${i + 1}`,
      `F${i + 1}`,
    ]),
  ];
  const cancelKeyPicker = (curPrefs: typeof prefs): HTMLElement => {
    let current = curPrefs.cancelKey ?? "Escape";
    const message = sectionNoticeSlot({ tag: "span" });
    const pick = select(
      cancelKeys.map(([id, text]) => [id, text] as [string, string]),
      current,
      (code) => {
        void FlowBridge.checkCancelKey(code).then((problem) => {
          if (problem) {
            pick.value = current;
            message.show(problem, { controls: pick, force: true });
            return;
          }
          message.clear();
          void prefsSaver.save({
            change: (p) => {
              p.cancelKey = code;
            },
            rollback: (p) => {
              current = p.cancelKey ?? "Escape";
              syncSelect(pick, current);
            },
            onSuccess: (p) => {
              current = p.cancelKey ?? "Escape";
            },
          });
        });
      },
      "Tecla para cancelar o ditado",
    );
    pick.setAttribute("data-focus-key", "flow-keys-cancel-key");
    return h("span", { class: "mascot-setting" }, pick, message.el);
  };
  const pillAppearanceNoticeEl = h("div", { class: "hub-note" });
  const syncPillAppearanceNotice = (edge: typeof prefs.edge) => {
    pillAppearanceNoticeEl.className =
      edge === "hidden" ? "hub-warn" : "hub-note";
    pillAppearanceNoticeEl.textContent =
      edge === "hidden"
        ? "A pílula está na borda Escondida: nem o texto ao vivo nem a arara aparecem na tela. Para ocultar só em repouso e mostrar durante o ditado, escolha uma borda visível e ligue «Esconder a pílula até você ditar»."
        : "Privacidade: a prévia ao vivo roda localmente, nunca entra no histórico nem vai para o chat, e com o texto ao vivo desligado nenhuma inferência de prévia é executada. Com a pílula na borda Escondida, nada aparece na tela; use «Esconder a pílula até você ditar» para ocultar só em repouso (avisos e pedidos também aparecem quando necessário).";
  };
  page.append(label(t("Keys")));
  const keysCard = card();
  const drawKeysCard = () => {
    recorderCleanup.abort();
    stopActiveShortcutRecorder();
    recorderCleanup = new AbortController();
    const curPrefs = ctx.status.prefs;
    redrawPreservingFocus(keysCard, () => {
      const enabledToggle = toggle(
        curPrefs.enabled,
        (on) =>
          void prefsSaver.save({
            change: (p) => {
              p.enabled = on;
            },
            rollback: (p) => syncToggle(enabledToggle, p.enabled),
          }),
        { labelledByRow: true },
      );
      enabledToggle.setAttribute("data-focus-key", "flow-keys-enabled");

      const keySelect = select(
        keys,
        curPrefs.key,
        (key) =>
          void prefsSaver.save({
            change: (p) => {
              p.key = key;
            },
            rollback: () => drawKeysCard(),
            onSuccess: () => drawKeysCard(),
          }),
        { labelledByRow: true },
      );
      keySelect.setAttribute("data-focus-key", "flow-keys-dictation-key");
      const dictationKeyRow = row(
        t("Hold to dictate"),
        curPrefs.key === "right_alt"
          ? t(
              "On a keyboard with AltGr, the right Alt types characters: pick another key.",
            )
          : null,
        keySelect,
      );

      // A shortcut of one's own: its keys, and the button that records new ones.
      const recordRow =
        curPrefs.key === "custom"
          ? (() => {
              const recorderEl = shortcutRecorder(
                curPrefs.keyCombo,
                status.platform,
                (combo) =>
                  void prefsSaver.save({
                    change: (p) => {
                      p.key = "custom";
                      p.keyCombo = combo;
                    },
                    rollback: () => drawKeysCard(),
                    onSuccess: () => drawKeysCard(),
                  }),
                undefined,
                { signal: recorderCleanup.signal },
              );
              recorderEl
                .querySelectorAll("button")[0]
                ?.setAttribute("data-focus-key", "flow-keys-shortcut-record");
              return [
                divider(),
                row(
                  t("Your shortcut"),
                  t(
                    "Hold the keys together to dictate. Its letter no longer reaches the app in front while you hold them.",
                  ),
                  recorderEl,
                ),
              ];
            })()
          : [];

      const edgeControl = tagSegmented(
        segmented(edges, curPrefs.edge, (edge) => {
          syncPillAppearanceNotice(edge);
          void prefsSaver.save({
            change: (p) => {
              p.edge = edge;
              p.pillOffset = 0.5;
            },
            rollback: (p) => {
              syncSegmented(edgeControl, p.edge);
              syncPillAppearanceNotice(p.edge);
            },
          });
        }),
        "flow-keys-edge",
      );
      edgeControl.classList.add("flow-edge-picker");

      const hidePillToggle = toggle(
        curPrefs.hidePill,
        (on) =>
          void prefsSaver.save({
            change: (p) => {
              p.hidePill = on;
            },
            rollback: (p) => syncToggle(hidePillToggle, p.hidePill),
          }),
        { labelledByRow: true },
      );
      hidePillToggle.setAttribute("data-focus-key", "flow-keys-hide-pill");

      const oneTapToggle = toggle(
        curPrefs.oneTapHandsFree,
        (on) =>
          void prefsSaver.save({
            change: (p) => {
              p.oneTapHandsFree = on;
            },
            rollback: () => drawKeysCard(),
            onSuccess: () => drawKeysCard(),
          }),
        { labelledByRow: true },
      );
      oneTapToggle.setAttribute("data-focus-key", "flow-keys-one-tap");

      const pasteAgainBtn = button(
        t("Paste again"),
        () => void FlowBridge.pasteAgain(),
        "",
        true,
      );
      pasteAgainBtn.setAttribute("data-focus-key", "flow-keys-paste-again");

      const keepCopiedToggle = toggle(
        curPrefs.keepDictatedCopied ?? false,
        (on) =>
          void prefsSaver.save({
            change: (p) => {
              p.keepDictatedCopied = on;
            },
            rollback: () => drawKeysCard(),
            onSuccess: () => drawKeysCard(),
          }),
        { labelledByRow: true },
      );
      keepCopiedToggle.setAttribute("data-focus-key", "flow-keys-keep-copied");

      const commandModeToggle = toggle(
        curPrefs.commandMode ?? true,
        (on) =>
          void prefsSaver.save({
            change: (p) => {
              p.commandMode = on;
            },
            rollback: () => drawKeysCard(),
            onSuccess: () => drawKeysCard(),
          }),
        { labelledByRow: true },
      );
      commandModeToggle.setAttribute(
        "data-focus-key",
        "flow-keys-command-mode",
      );

      keysCard.append(
        row(t("Hold a key to dictate anywhere"), null, enabledToggle),
        divider(),
        dictationKeyRow,
        ...recordRow,
        divider(),
        (() => {
          const edgeRow = row(
            t("Where the pill is"),
            "Ou segure a pílula e arraste: ao soltar, ela gruda na borda mais próxima (embaixo, em cima, esquerda ou direita). Escondida: o ditado continua funcionando, sem pílula na tela.",
            // A preset puts the pill back in the middle of its edge.
            edgeControl,
          );
          edgeRow.classList.add("flow-edge-row");
          return edgeRow;
        })(),
        divider(),
        row(
          t("Hide the pill until I dictate"),
          t(
            "It shows only while you dictate, record a call or get a message. The dictation key still works.",
          ),
          hidePillToggle,
        ),
        divider(),
        row(
          t("Hands-free"),
          curPrefs.oneTapHandsFree
            ? t("Tap once, speak as long as you like, tap again to paste.")
            : t("Tap twice, speak as long as you like, tap once to paste."),
          keyKeycap(
            flowKeyId(curPrefs),
            status.platform,
            !curPrefs.oneTapHandsFree,
          ),
        ),
        divider(),
        row(t("Hands-free with one press"), null, oneTapToggle),
        divider(),
        row(
          t("Paste the last dictation again"),
          t(
            "Copies the last dictation to the clipboard so you can click where you want it and press Ctrl+V.",
          ),
          pasteAgainBtn,
        ),
        divider(),
        row(
          "Tecla para cancelar o ditado",
          "Só vale enquanto você dita. Alt+Tab e AltGr continuam funcionando. Não pode ser a mesma tecla do atalho de ditado nem de outro atalho do Lúmen.",
          cancelKeyPicker(curPrefs),
        ),
        divider(),
        row(
          "Manter o texto ditado copiado",
          curPrefs.keepDictatedCopied
            ? "Depois de colar, o texto ditado fica na área de transferência. O que você tinha copiado antes não volta."
            : "Desligado: depois de colar, o que você tinha copiado antes volta. Imagem e arquivos copiados não podem ser restaurados.",
          keepCopiedToggle,
        ),
        divider(),
        row(
          "Modo Comando automático",
          (curPrefs.commandMode ?? true)
            ? "Com texto selecionado, segurar a tecla de ditado edita a seleção com o que você pedir por voz."
            : "Desligado: mesmo com texto selecionado, o ditado cola o texto falado diretamente.",
          commandModeToggle,
        ),
      );
      if (status.keys !== "ok") {
        keysCard.append(
          h("div", {
            class: "hub-warn",
            text: "O Lúmen não consegue observar o teclado aqui: use o microfone da pílula para ditar.",
          }),
        );
      }
    });
  };
  drawKeysCard();
  page.append(anchor("flow.keys", keysCard));

  // ── Command buttons: which the pill shows when you pick Commands, and in what order ──
  const catalog = await CommandButtons.catalog();
  if (catalog.length) {
    const byId = new Map(catalog.map((c) => [c.id, c]));
    const visiveis = catalog.filter((c) => c.ladoLigado).map((c) => c.id);
    const list = card();
    const arrow = (
      text: string,
      direction: string,
      commandName: string,
      focusKey: string,
      off: boolean,
      fn: () => void,
    ) => {
      const fullLabel = commandName
        ? `${direction}: ${commandName}`
        : direction;
      const b = button(text, fn, "", true);
      b.title = fullLabel;
      b.setAttribute("aria-label", fullLabel);
      b.setAttribute("data-focus-key", focusKey);
      b.disabled = off;
      return b;
    };
    const drawCommandButtons = (preferredFocusKey?: string) => {
      const hadFocus = Boolean(
        document.activeElement && list.contains(document.activeElement as Node),
      );
      const curPrefs = ctx.status.prefs;
      const shown = botoesMostrados(curPrefs.commandButtons, catalog);
      const hidden = visiveis.filter((id) => !shown.includes(id));
      // Um botão de voz de lado desligado não aparece na lista, mas gravarBotoes mantém o seu lugar na ordem.
      const save = (next: string[] | null, nextFocusKey?: string) =>
        void prefsSaver.save({
          change: (p) => {
            p.commandButtons = gravarBotoes(p.commandButtons, catalog, next);
          },
          rollback: () => drawCommandButtons(),
          onSuccess: () => drawCommandButtons(nextFocusKey),
        });
      const move = (i: number, by: number) => {
        const next = [...shown];
        const movedId = next[i];
        const newIdx = i + by;
        [next[i], next[newIdx]] = [next[newIdx], next[i]];
        let nextFocusKey: string;
        if (by < 0) {
          nextFocusKey =
            newIdx > 0
              ? `cmd-up-${movedId}`
              : next.length > 1
                ? `cmd-down-${movedId}`
                : `cmd-toggle-${movedId}`;
        } else {
          nextFocusKey =
            newIdx < next.length - 1
              ? `cmd-down-${movedId}`
              : next.length > 1
                ? `cmd-up-${movedId}`
                : `cmd-toggle-${movedId}`;
        }
        save(next, nextFocusKey);
      };
      redrawPreservingFocus(list, () => {
        const rows: HTMLElement[] = [
          ...shown.map((id, i) => {
            const cmdName = t(byId.get(id)?.label ?? "");
            const rowToggle = toggle(
              true,
              () => save(shown.filter((x) => x !== id)),
              {
                labelledByRow: true,
              },
            );
            rowToggle.setAttribute("data-focus-key", `cmd-toggle-${id}`);
            return row(
              cmdName,
              null,
              arrow("↑", t("Move up"), cmdName, `cmd-up-${id}`, i === 0, () =>
                move(i, -1),
              ),
              arrow(
                "↓",
                t("Move down"),
                cmdName,
                `cmd-down-${id}`,
                i === shown.length - 1,
                () => move(i, 1),
              ),
              rowToggle,
            );
          }),
          ...hidden.map((id) => {
            const cmdName = t(byId.get(id)?.label ?? "");
            const rowToggle = toggle(false, () => save([...shown, id]), {
              labelledByRow: true,
            });
            rowToggle.setAttribute("data-focus-key", `cmd-toggle-${id}`);
            return row(cmdName, null, rowToggle);
          }),
        ];
        rows.forEach((r, i) => {
          if (i) list.append(divider());
          list.append(r);
        });
        const resetBtn = button(
          t("Reset to defaults"),
          () => save(null),
          "",
          true,
        );
        resetBtn.setAttribute("data-focus-key", "cmd-reset");
        list.append(divider(), row(t("Reset to defaults"), null, resetBtn));
        if (hadFocus && preferredFocusKey) {
          const target = list.querySelector(
            `[data-focus-key="${preferredFocusKey}"]`,
          ) as HTMLButtonElement | null;
          if (target && !target.disabled) {
            target.focus?.();
          }
        }
      });
    };
    drawCommandButtons();
    page.append(label(t("Command buttons")));
    page.append(anchor("flow.commandButtons", list));
  }

  // ── Microphone ──
  page.append(label(t("Microphone")));
  const mics: [string, string][] = [
    ["", t("System default")],
    ...status.mics.map((m): [string, string] => [m.name, m.name]),
  ];
  if (prefs.mic && !mics.some(([id]) => id === prefs.mic))
    mics.push([prefs.mic, prefs.mic]);
  let selectedMic = prefs.mic;
  const micTest = createMicTestControl(ctx, () => selectedMic);
  const micKey = keyLabel(flowKeyId(prefs), status.platform);
  const dictationTest = createDictationTestBox(micKey);
  const micSelect = select(
    mics,
    prefs.mic,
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
    { labelledByRow: true },
  );
  const micCard = card(
    row(
      t("Microphone"),
      t("The one Coucou listens to for dictation and calls."),
      micSelect,
    ),
    divider(),
    h("div", { class: "hub-mic-sandbox-inline" }, micTest.el, dictationTest.el),
  );
  // Silence while you speak (flow/hush.rs): Windows mutes each app on its own.
  const muteOthersToggle = toggle(
    prefs.muteOthers,
    (on) =>
      void prefsSaver.save({
        change: (p) => {
          p.muteOthers = on;
        },
        rollback: (p) => syncToggle(muteOthersToggle, p.muteOthers),
      }),
    { labelledByRow: true },
  );
  micCard.append(
    divider(),
    row(
      t("Mute the computer while you speak"),
      t(
        "Videos, music and calls go quiet while Coucou listens to you, then come back. Coucou's own sounds keep playing.",
      ),
      muteOthersToggle,
    ),
  );
  const boostQuietToggle = toggle(
    prefs.boostQuiet ?? false,
    (on) =>
      void prefsSaver.save({
        change: (p) => {
          p.boostQuiet = on;
        },
        rollback: (p) => syncToggle(boostQuietToggle, p.boostQuiet ?? false),
      }),
    { labelledByRow: true },
  );
  micCard.append(
    divider(),
    row(
      "Melhorar gravações baixas",
      "Eleva só a voz baixa do ditado, até 20 dB e sem estourar o som. Nada é salvo e gravações, reuniões e o medidor ficam como estão.",
      boostQuietToggle,
    ),
  );
  page.append(anchor("flow.permission", micCard));

  // ── Recognition ──
  page.append(label(t("Recognition")));
  const speechModels: [SpeechModel, string][] = [
    ["whisper", "Whisper Large v3 Turbo (mais preciso)"],
    ["arara_pt_br", "Arara PT-BR (Whisper local)"],
  ];
  const supportsArara = true;
  const selectedModel = speechModels.some(([id]) => id === prefs.speechModel)
    ? prefs.speechModel
    : "whisper";
  const speechModelSelect = select(
    speechModels,
    selectedModel,
    (model) =>
      void prefsSaver.save({
        change: (p) => {
          p.speechModel = model;
        },
        rollback: (p) => {
          const restored: SpeechModel = speechModels.some(
            ([id]) => id === p.speechModel,
          )
            ? p.speechModel
            : "whisper";
          syncSelect(speechModelSelect, restored);
        },
      }),
    { labelledByRow: true },
  );
  page.append(
    anchor(
      "flow.recognition",
      card(
        row(
          "Whisper Large v3 Turbo, no seu computador",
          `Acerta mais em português, porém é mais lento sem placa de vídeo. Usado no ditado, no Anotador e nos comandos de voz. Baixado uma vez (cerca de ${number(status.models.whisperMb ?? 1066)} MB).`,
          modelsControl(ctx, undefined, "whisper"),
        ),
        divider(),
        row(
          "Modelo do ditado",
          supportsArara
            ? "Arara fixa o reconhecimento em português, aplica o dicionário local e não reescreve a frase com IA. Usa o mesmo download do Whisper acima."
            : "Usa o modelo Whisper baixado acima.",
          speechModelSelect,
        ),
        h("div", {
          class: "hub-note",
          text: t(
            "Your voice never leaves this computer: Whisper turns it into text here, and the recording is dropped as soon as it is pasted.",
          ),
        }),
        h("div", {
          class: "hub-note",
          text: "O texto ditado é colado no campo em que você está digitando e também fica na área de transferência, então Ctrl+V cola de novo.",
        }),
      ),
    ),
  );

  // ── Pílula durante a fala (AV4.5) ──
  page.append(label("Pílula durante a fala"));
  const mascotSample = h("span", {
    class: "mascot-sample",
    "aria-hidden": "true",
  });
  const showMascot = (choice: unknown) => {
    const { araraStyle } = getMascotPreferences();
    const sprite =
      araraStyle === "none"
        ? null
        : drawPillMascot(choice, { style: araraStyle });
    mascotSample.replaceChildren(...(sprite ? [sprite] : []));
    mascotSample.hidden = !sprite;
  };
  const mascotSelect = select(
    pillMascots.map(([id, text]) => [id, text]),
    knownPillMascot(prefs.pillMascot),
    (id) => {
      showMascot(id);
      void prefsSaver.save({
        change: (p) => {
          p.pillMascot = id;
        },
        rollback: (p) => {
          const restored = knownPillMascot(p.pillMascot);
          syncSelect(mascotSelect, restored);
          showMascot(restored);
        },
      });
    },
    "Mascote da pílula",
  );
  showMascot(prefs.pillMascot);
  syncPillAppearanceNotice(prefs.edge);
  const livePreviewToggle = toggle(
    prefs.livePreview ?? false,
    (on) =>
      void prefsSaver.save({
        change: (p) => {
          p.livePreview = on;
        },
        rollback: (p) => syncToggle(livePreviewToggle, p.livePreview ?? false),
      }),
    { labelledByRow: true },
  );
  page.append(
    anchor(
      "flow.pillAppearance",
      card(
        row(
          "Texto ao vivo na pílula",
          "Mostra uma prévia local enquanto você dita. Cinza é provisório; branco é o trecho estabilizado na prévia (grafite e cinza escuro no tema claro).",
          livePreviewToggle,
        ),
        divider(),
        row(
          "Mascote da pílula",
          "A ararinha aparece só enquanto você dita ou transcreve, mesmo com o texto ao vivo desligado.",
          h("span", { class: "mascot-setting" }, mascotSample, mascotSelect),
        ),
        pillAppearanceNoticeEl,
      ),
    ),
  );

  // ── Notetaker ──
  page.append(label(t("Notetaker")));
  const summaryOptions: [SummaryEngine, string][] = [
    ["claude", "Claude (chave ou CLI)"],
    ["chatgpt", "ChatGPT / Codex (OAuth ou CLI)"],
    ["gemini", "Antigravity / Gemini (CLI · OAuth Google)"],
    ["chat", "Mesmo provedor do Chat"],
    ["off", t("No summary")],
  ];
  const currentSummaryEngine: SummaryEngine = summaryOptions.some(
    ([id]) => id === prefs.summaryEngine,
  )
    ? prefs.summaryEngine
    : "claude";
  const summaryNote = h("div", { class: "hub-note" });
  const summaryStatus = h("div", { class: "hub-note" });
  const renderSummaryDetails = (
    engine: SummaryEngine,
    backends?: SummaryBackends,
  ) => {
    summaryNote.textContent = summaryDescription(engine);
    const info = summaryAvailability(engine, backends);
    summaryStatus.textContent = info.text;
    summaryStatus.classList.toggle("is-ready", Boolean(info.ready));
    summaryStatus.classList.toggle(
      "is-warn",
      !info.ready && Boolean(info.warn),
    );
    summaryStatus.hidden = !info.text;
  };
  renderSummaryDetails(currentSummaryEngine, status.summaryBackends);
  const summaryEngineSelect = select(
    summaryOptions,
    currentSummaryEngine,
    (engine) => {
      renderSummaryDetails(engine, ctx.status.summaryBackends);
      void prefsSaver.save({
        change: (p) => {
          p.summaryEngine = engine;
        },
        rollback: (p) => {
          const restored: SummaryEngine = summaryOptions.some(
            ([id]) => id === p.summaryEngine,
          )
            ? p.summaryEngine
            : "claude";
          syncSelect(summaryEngineSelect, restored);
          renderSummaryDetails(restored, ctx.status.summaryBackends);
        },
      });
    },
    { labelledByRow: true },
  );
  page.append(
    anchor(
      "flow.summary",
      card(
        row(t("Summaries"), null, summaryEngineSelect),
        summaryNote,
        summaryStatus,
        divider(),
        h("div", {
          class: "hub-note",
          text: t(
            "Everything stays on this computer. Tell the people in the call that you are recording.",
          ),
        }),
      ),
    ),
  );

  // ── App ──
  page.append(label(t("App")));
  const openAtLaunchToggle = toggle(
    prefs.openAtLaunch,
    (on) =>
      void prefsSaver.save({
        change: (p) => {
          p.openAtLaunch = on;
        },
        rollback: (p) => syncToggle(openAtLaunchToggle, p.openAtLaunch),
      }),
    { labelledByRow: true },
  );
  page.append(
    anchor(
      "flow.app",
      card(
        row(
          t("Open this window when you open Coucou"),
          t("Not when Coucou starts with the computer."),
          openAtLaunchToggle,
        ),
      ),
    ),
  );

  // ── Privacy ──
  page.append(label(t("Privacy")));
  const keep: [string, string][] = [
    ["0", t("Don't keep")],
    ["7", t("7 days")],
    ["30", t("30 days")],
    ["365", t("1 year")],
    ["-1", t("Forever")],
  ];
  const privacy = card();
  const saveErase = createPageSave(privacy);
  const confirmRow = h("div", { class: "hub-row" });
  const eraseConfirmHost = h("div", { class: "hub-confirm-host" });
  const erase = (focusTarget?: "history" | "all") => {
    clear(eraseConfirmHost);
    clear(confirmRow);
    confirmRow.hidden = false;
    const openEraseConfirm = (
      everything: boolean,
      message: string,
      confirmText: string,
    ) => {
      clear(eraseConfirmHost);
      clear(confirmRow);
      confirmRow.hidden = true;
      let busy = false;
      const close = (restoreFocus: boolean) => {
        erase(restoreFocus ? (everything ? "all" : "history") : undefined);
      };
      const confirmBtn = button(
        confirmText,
        async () => {
          if (busy) return;
          busy = true;
          confirmBtn.disabled = true;
          confirmBtn.setAttribute("aria-busy", "true");
          const ok = await saveErase.write(async () => {
            await FlowBridge.clear(everything);
          });
          busy = false;
          confirmBtn.disabled = false;
          confirmBtn.removeAttribute("aria-busy");
          if (ok === "saved") {
            announce(confirmText, { politeness: "polite" });
            erase();
          }
        },
        "danger",
        true,
      );
      const cancelBtn = button(t("Cancel"), () => close(true), "", true);
      const banner = h(
        "div",
        {
          class: "hub-confirm-banner",
          role: "region",
          "aria-label": message,
        },
        h("span", { text: message }),
        cancelBtn,
        confirmBtn,
      );
      banner.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.preventDefault();
          close(true);
        }
      });
      eraseConfirmHost.append(banner);
      cancelBtn.focus();
    };
    const eraseHistoryBtn = button(
      t("Erase the history"),
      () =>
        openEraseConfirm(
          false,
          "Apagar todo o histórico de ditados? As estatísticas continuam salvas.",
          t("Erase the history"),
        ),
      "",
      true,
    );
    eraseHistoryBtn.setAttribute(
      "data-focus-key",
      "flow-privacy-erase-history",
    );
    const eraseAllBtn = button(
      t("Erase everything"),
      () =>
        openEraseConfirm(
          true,
          t("Erase the history and the statistics?"),
          t("Erase everything"),
        ),
      "",
      true,
    );
    eraseAllBtn.setAttribute("data-focus-key", "flow-privacy-erase-all");
    confirmRow.append(eraseHistoryBtn, eraseAllBtn);
    if (focusTarget === "history") eraseHistoryBtn.focus();
    else if (focusTarget === "all") eraseAllBtn.focus();
  };
  erase();
  const drawPrivacyCard = () => {
    const curPrefs = ctx.status.prefs;
    const keepAudioEnabled =
      (curPrefs.keepAudio ?? true) && curPrefs.keepDays !== 0;
    redrawPreservingFocus(privacy, () => {
      const keepDaysSelect = select(
        keep,
        String(curPrefs.keepDays),
        (v) =>
          void prefsSaver.save({
            change: (p) => {
              p.keepDays = Number(v);
            },
            rollback: () => drawPrivacyCard(),
            onSuccess: () => drawPrivacyCard(),
          }),
        { labelledByRow: true },
      );
      keepDaysSelect.setAttribute("data-focus-key", "flow-privacy-keep-days");

      const keepAudioToggle = toggle(
        keepAudioEnabled,
        (on) =>
          void prefsSaver.save({
            change: (p) => {
              p.keepAudio = on;
            },
            rollback: () => drawPrivacyCard(),
            onSuccess: () => drawPrivacyCard(),
          }),
        { labelledByRow: true },
      );
      keepAudioToggle.setAttribute("data-focus-key", "flow-privacy-keep-audio");
      if (curPrefs.keepDays === 0) {
        (keepAudioToggle as HTMLButtonElement).disabled = true;
      }

      const diagBtn = copyDiagnosticButton(
        () => FlowBridge.dictationDiagnostic(),
        ctx,
      );
      diagBtn.setAttribute("data-focus-key", "flow-privacy-diagnostic");

      privacy.append(
        row(t("Keep the history"), null, keepDaysSelect),
        divider(),
        row(
          "Guardar áudio dos ditados",
          curPrefs.keepDays === 0
            ? "Ative o histórico acima para guardar áudio local selado com DPAPI."
            : keepAudioEnabled
              ? "Guarda até 50 ditados (máx. 50 MB) protegidos pelo seu usuário do Windows, para ouvir e transcrever de novo. Desligar apaga todos os áudios na hora."
              : "Desligado: nenhum áudio de ditado é salvo em disco e os clipes anteriores foram removidos.",
          keepAudioToggle,
        ),
        divider(),
        row(
          "Diagnóstico do ditado",
          "Totais e latências locais, sem texto ditado.",
          diagBtn,
        ),
        divider(),
        confirmRow,
        eraseConfirmHost,
        saveErase.el,
        h("div", {
          class: "hub-note",
          text: "O histórico, as estatísticas e suas notas ficam só neste computador, na pasta do Lumen. Quando ativado, o áudio dos ditados é salvo neste computador, protegido pelo seu usuário do Windows (até 50 clipes ou 50 MB), e nunca entra nos backups; desligue a opção acima, defina o histórico como Não guardar ou apague o histórico para remover todos os áudios imediatamente. O áudio de chamadas é apagado assim que a transcrição termina.",
        }),
      );
    });
  };
  drawPrivacyCard();
  page.append(anchor("flow.privacy", privacy));
}

export function summaryDescription(engine: SummaryEngine): string {
  switch (engine) {
    case "claude":
      return "Com o Claude, a transcrição (nunca o áudio) usa sua chave da Anthropic ou a CLI do Claude Code configurada em Ajustes → Chat.";
    case "chatgpt":
      return "Com ChatGPT / Codex, a transcrição (nunca o áudio) usa sua conta ChatGPT conectada por OAuth em Ajustes → Chat, com fallback para a CLI do Codex (codex login).";
    case "gemini":
      return "Com Antigravity / Gemini, a transcrição (nunca o áudio) usa a CLI oficial (agy ou gemini) com seu login Google OAuth, ou sua chave Google AI se configurada.";
    case "chat":
      return "Usa automaticamente o mesmo provedor e modelo ativos no Chat (OAuth, CLIs de assinatura, API ou servidor local). A transcrição nunca inclui o áudio.";
    case "off":
      return "Resumos automáticos desligados. Você ainda pode clicar em Gerar resumo manualmente na aba Notas.";
  }
}

export function summaryAvailability(
  engine: SummaryEngine,
  backends?: SummaryBackends,
): { text: string; ready: boolean; warn: boolean } {
  if (!backends || engine === "off")
    return { text: "", ready: false, warn: false };
  if (engine === "chat") {
    const active = backends.chat;
    return active
      ? { text: `Usando no Chat agora: ${active}`, ready: true, warn: false }
      : { text: "", ready: false, warn: false };
  }
  const active = backends[engine];
  if (active) {
    return { text: `Pronto via ${active}`, ready: true, warn: false };
  }
  switch (engine) {
    case "claude":
      return {
        text: "Não configurado: adicione a chave Anthropic ou conecte o Claude Code em Ajustes → Chat.",
        ready: false,
        warn: true,
      };
    case "chatgpt":
      return {
        text: "Não conectado: entre com sua conta ChatGPT (OAuth) em Ajustes → Chat ou rode `codex login`.",
        ready: false,
        warn: true,
      };
    case "gemini":
      return {
        text: "Não configurado: instale o Antigravity CLI (agy) ou Gemini CLI (gemini) com login Google OAuth, ou adicione uma chave Google em Ajustes → Chat.",
        ready: false,
        warn: true,
      };
  }
}
