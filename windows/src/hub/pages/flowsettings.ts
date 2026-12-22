// Flow → Settings: the key, where the pill is, the microphone, the voice
// model, the Notetaker's summaries, the window and the history. Port of
// FlowHubSettings.swift.

import {
  alertBanner,
  announce,
  liveBannerSlot,
  resetBannerDedupe,
} from "../../core/live-region";
import { preserveFocusAroundRedraw } from "../../views/a11y";
import { h, clear } from "../../views/dom";
import { t } from "../../i18n/i18n";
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
import type { HubContext } from "../shell";
import { pageSave } from "../save";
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
  createProgressBar,
  divider,
  keyKeycap,
  keyLabel,
  label,
  number,
  type ProgressBarController,
  row,
  segmented,
  select,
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

/** Copies privacy-safe diagnostic text (static or fetched on click); the label says how it went. */
function copyDiagnosticButton(
  textOrLoader: string | (() => Promise<string | null>),
): HTMLButtonElement {
  const copy: HTMLButtonElement = button(
    "Copiar diagnóstico",
    () => {
      const write = (text: string | null) => {
        if (!text) {
          copy.textContent = "Não foi possível copiar";
          return;
        }
        navigator.clipboard?.writeText(text).then(
          () => {
            copy.textContent = "Diagnóstico copiado";
          },
          () => {
            copy.textContent = "Não foi possível copiar";
          },
        );
      };
      if (typeof textOrLoader === "string") {
        write(textOrLoader);
      } else {
        void textOrLoader().then(write, () => {
          copy.textContent = "Não foi possível copiar";
        });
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
  let confirming = false;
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
          const copyBtn = copyDiagnosticButton(text);
          copyBtn.setAttribute("data-focus-key", `model-diagnostic-${which}`);
          actions.append(copyBtn);
        });
      } else if (confirming) {
        const removeBtn = button(
          t("Remove the models"),
          () => {
            confirming = false;
            void FlowBridge.removeModels(which);
          },
          "danger",
          true,
        );
        removeBtn.setAttribute(
          "data-focus-key",
          `model-remove-confirm-${which}`,
        );
        const cancelRemoveBtn = button(
          t("Cancel"),
          () => {
            confirming = false;
            draw(ctx.status.models);
          },
          "",
          true,
        );
        cancelRemoveBtn.setAttribute(
          "data-focus-key",
          `model-remove-cancel-${which}`,
        );
        el.append(removeBtn, cancelRemoveBtn);
      } else {
        const ok = h("button", {
          class: "hub-link",
          style: "color:var(--hub-green)",
          text: `✓ ${t("Installed")}`,
          title: t("Remove the models"),
          "data-focus-key": `model-installed-${which}`,
        });
        ok.addEventListener("click", () => {
          confirming = true;
          draw(ctx.status.models);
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
  const recorderCleanup = new AbortController();
  const prevOnLeave = ctx.onLeave;
  ctx.onLeave = () => {
    recorderCleanup.abort();
    stopActiveShortcutRecorder();
    prevOnLeave?.();
  };
  const prefs = status.prefs;
  page.append(ctx.hero("flowsettings", t("Dictation settings"), null));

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
  // A shortcut of one's own: its keys, and the button that records new ones.
  const recordRow =
    prefs.key === "custom" && status.keys !== "wayland"
      ? [
          divider(),
          row(
            t("Your shortcut"),
            t(
              "Hold the keys together to dictate. Its letter no longer reaches the app in front while you hold them.",
            ),
            shortcutRecorder(
              prefs.keyCombo,
              status.platform,
              (combo) =>
                void ctx
                  .setPrefs((p) => {
                    p.key = "custom";
                    p.keyCombo = combo;
                  })
                  .then(() => ctx.navigate("flowsettings")),
              undefined,
              { signal: recorderCleanup.signal },
            ),
          ),
        ]
      : [];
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
  const cancelKeyPicker = (): HTMLElement => {
    const current = prefs.cancelKey ?? "Escape";
    const message = liveBannerSlot({
      tag: "span",
      class: "hub-note",
      politeness: "assertive",
      hideWhenEmpty: true,
      attrs: { style: "color:#F7B32B" },
    });
    const pick = select(
      cancelKeys.map(([id, text]) => [id, text] as [string, string]),
      current,
      (code) => {
        void FlowBridge.checkCancelKey(code).then((problem) => {
          if (problem) {
            pick.value = current;
            message.show(problem, { force: true });
            return;
          }
          message.clear();
          void ctx.setPrefs((p) => (p.cancelKey = code));
        });
      },
      "Tecla para cancelar o ditado",
    );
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
  const keysCard = card(
    row(
      t("Hold a key to dictate anywhere"),
      null,
      toggle(
        prefs.enabled,
        (on) => void ctx.setPrefs((p) => (p.enabled = on)),
        { labelledByRow: true },
      ),
    ),
    divider(),
    status.keys === "wayland"
      ? row(t("Hold to dictate"), null, keyKeycap("wayland", status.platform))
      : row(
          t("Hold to dictate"),
          prefs.key === "right_alt"
            ? t(
                "On a keyboard with AltGr, the right Alt types characters: pick another key.",
              )
            : null,
          select(
            keys,
            prefs.key,
            (key) =>
              void ctx
                .setPrefs((p) => (p.key = key))
                .then(() => ctx.navigate("flowsettings")),
            { labelledByRow: true },
          ),
        ),
    ...recordRow,
    divider(),
    row(
      t("Where the pill is"),
      "Ou segure a pílula e arraste: ao soltar, ela gruda na borda mais próxima (embaixo, em cima, esquerda ou direita). Escondida: o ditado continua funcionando, sem pílula na tela.",
      // A preset puts the pill back in the middle of its edge.
      segmented(edges, prefs.edge, (edge) => {
        syncPillAppearanceNotice(edge);
        void ctx.setPrefs((p) => {
          p.edge = edge;
          p.pillOffset = 0.5;
        });
      }),
    ),
    divider(),
    row(
      t("Hide the pill until I dictate"),
      t(
        "It shows only while you dictate, record a call or get a message. The dictation key still works.",
      ),
      toggle(
        prefs.hidePill,
        (on) => void ctx.setPrefs((p) => (p.hidePill = on)),
        { labelledByRow: true },
      ),
    ),
    divider(),
    row(
      t("Hands-free"),
      prefs.oneTapHandsFree
        ? t("Tap once, speak as long as you like, tap again to paste.")
        : t("Tap twice, speak as long as you like, tap once to paste."),
      keyKeycap(
        status.keys === "wayland" ? "wayland" : flowKeyId(prefs),
        status.platform,
        !prefs.oneTapHandsFree,
      ),
    ),
    divider(),
    row(
      t("Hands-free with one press"),
      null,
      toggle(
        prefs.oneTapHandsFree,
        (on) =>
          void ctx
            .setPrefs((p) => (p.oneTapHandsFree = on))
            .then(() => ctx.navigate("flowsettings")),
        { labelledByRow: true },
      ),
    ),
    divider(),
    row(
      t("Paste the last dictation again"),
      t(
        "Copies the last dictation to the clipboard so you can click where you want it and press Ctrl+V.",
      ),
      button(t("Paste again"), () => void FlowBridge.pasteAgain(), "", true),
    ),
    divider(),
    row(
      "Tecla para cancelar o ditado",
      "Só vale enquanto você dita. Alt+Tab e AltGr continuam funcionando. Não pode ser a mesma tecla do atalho de ditado nem de outro atalho do Lúmen.",
      cancelKeyPicker(),
    ),
    divider(),
    row(
      "Manter o texto ditado copiado",
      prefs.keepDictatedCopied
        ? "Depois de colar, o texto ditado fica na área de transferência. O que você tinha copiado antes não volta."
        : "Desligado: depois de colar, o que você tinha copiado antes volta. Imagem e arquivos copiados não podem ser restaurados.",
      toggle(
        prefs.keepDictatedCopied ?? false,
        (on) =>
          void ctx
            .setPrefs((p) => (p.keepDictatedCopied = on))
            .then(() => ctx.navigate("flowsettings")),
        { labelledByRow: true },
      ),
    ),
    divider(),
    row(
      "Modo Comando automático",
      (prefs.commandMode ?? true)
        ? "Com texto selecionado, segurar a tecla de ditado edita a seleção com o que você pedir por voz."
        : "Desligado: mesmo com texto selecionado, o ditado cola o texto falado diretamente.",
      toggle(
        prefs.commandMode ?? true,
        (on) =>
          void ctx
            .setPrefs((p) => (p.commandMode = on))
            .then(() => ctx.navigate("flowsettings")),
        { labelledByRow: true },
      ),
    ),
  );
  if (status.keys === "wayland") {
    keysCard.append(
      h("div", {
        class: "hub-warn",
        text: t(
          "On Wayland, the desktop holds the dictation key for Coucou: Ctrl+Alt+V, or the keys you picked when it asked. The first paste asks once to let Coucou type for you.",
        ),
      }),
    );
  } else if (status.keys !== "ok") {
    keysCard.append(
      h("div", {
        class: "hub-warn",
        text: t(
          "Coucou can't watch the keyboard here: use the pill's microphone to dictate.",
        ),
      }),
    );
  }
  page.append(anchor("flow.keys", keysCard));

  // ── Command buttons: which the pill shows when you pick Commands, and in what order ──
  const catalog = await CommandButtons.catalog();
  if (catalog.length) {
    const byId = new Map(catalog.map((c) => [c.id, c]));
    const visiveis = catalog.filter((c) => c.ladoLigado).map((c) => c.id);
    const shown = botoesMostrados(prefs.commandButtons, catalog);
    const hidden = visiveis.filter((id) => !shown.includes(id));
    // Um botão de voz de lado desligado não aparece na lista, mas gravarBotoes mantém o seu lugar na ordem.
    const save = (next: string[] | null) =>
      void ctx
        .setPrefs((p) => {
          p.commandButtons = gravarBotoes(p.commandButtons, catalog, next);
        })
        .then(() => ctx.navigate("flowsettings"));
    const move = (i: number, by: number) => {
      const next = [...shown];
      [next[i], next[i + by]] = [next[i + by], next[i]];
      save(next);
    };
    const arrow = (
      text: string,
      title: string,
      off: boolean,
      fn: () => void,
    ) => {
      const b = button(text, fn, "", true);
      b.title = title;
      b.disabled = off;
      return b;
    };
    const rows: HTMLElement[] = [
      ...shown.map((id, i) =>
        row(
          t(byId.get(id)?.label ?? ""),
          null,
          arrow("↑", t("Move up"), i === 0, () => move(i, -1)),
          arrow("↓", t("Move down"), i === shown.length - 1, () => move(i, 1)),
          toggle(true, () => save(shown.filter((x) => x !== id)), {
            labelledByRow: true,
          }),
        ),
      ),
      ...hidden.map((id) =>
        row(
          t(byId.get(id)?.label ?? ""),
          null,
          toggle(false, () => save([...shown, id]), { labelledByRow: true }),
        ),
      ),
    ];
    const list = card();
    rows.forEach((r, i) => {
      if (i) list.append(divider());
      list.append(r);
    });
    list.append(
      divider(),
      row(
        t("Reset to defaults"),
        null,
        button(t("Reset to defaults"), () => save(null), "", true),
      ),
    );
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
  const micKey = keyLabel(
    status.keys === "wayland" ? "wayland" : flowKeyId(prefs),
    status.platform,
  );
  const dictationTest = createDictationTestBox(micKey);
  const micCard = card(
    row(
      t("Microphone"),
      t("The one Coucou listens to for dictation and calls."),
      select(
        mics,
        prefs.mic,
        (mic) => {
          selectedMic = mic;
          void ctx
            .setPrefs((p) => (p.mic = mic))
            .then(() => micTest.restartIfTesting(mic));
        },
        { labelledByRow: true },
      ),
    ),
    divider(),
    h("div", { class: "hub-mic-sandbox-inline" }, micTest.el, dictationTest.el),
  );
  // Silence while you speak (flow/hush.rs): Windows mutes each app on its own.
  micCard.append(
    divider(),
    row(
      t("Mute the computer while you speak"),
      t(
        "Videos, music and calls go quiet while Coucou listens to you, then come back. Coucou's own sounds keep playing.",
      ),
      toggle(
        prefs.muteOthers,
        (on) => void ctx.setPrefs((p) => (p.muteOthers = on)),
        { labelledByRow: true },
      ),
    ),
  );
  micCard.append(
    divider(),
    row(
      "Melhorar gravações baixas",
      "Eleva só a voz baixa do ditado, até 20 dB e sem estourar o som. Nada é salvo e gravações, reuniões e o medidor ficam como estão.",
      toggle(
        prefs.boostQuiet ?? false,
        (on) => void ctx.setPrefs((p) => (p.boostQuiet = on)),
        { labelledByRow: true },
      ),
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
          select(
            speechModels,
            selectedModel,
            (model) => void ctx.setPrefs((p) => (p.speechModel = model)),
            { labelledByRow: true },
          ),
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
      void ctx.setPrefs((p) => (p.pillMascot = id));
    },
    "Mascote da pílula",
  );
  showMascot(prefs.pillMascot);
  syncPillAppearanceNotice(prefs.edge);
  page.append(
    anchor(
      "flow.pillAppearance",
      card(
        row(
          "Texto ao vivo na pílula",
          "Mostra uma prévia local enquanto você dita. Cinza é provisório; branco é o trecho estabilizado na prévia (grafite e cinza escuro no tema claro).",
          toggle(
            prefs.livePreview ?? false,
            (on) => void ctx.setPrefs((p) => (p.livePreview = on)),
            { labelledByRow: true },
          ),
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
    summaryStatus.style.color = info.ready
      ? "var(--hub-green, #22c55e)"
      : info.warn
        ? "#f5a524"
        : "";
    summaryStatus.hidden = !info.text;
  };
  renderSummaryDetails(currentSummaryEngine, status.summaryBackends);
  page.append(
    anchor(
      "flow.summary",
      card(
        row(
          t("Summaries"),
          null,
          select(
            summaryOptions,
            currentSummaryEngine,
            (engine) => {
              renderSummaryDetails(engine, ctx.status.summaryBackends);
              void ctx.setPrefs((p) => (p.summaryEngine = engine));
            },
            { labelledByRow: true },
          ),
        ),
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
  page.append(
    anchor(
      "flow.app",
      card(
        row(
          t("Open this window when you open Coucou"),
          t("Not when Coucou starts with the computer."),
          toggle(
            prefs.openAtLaunch,
            (on) => void ctx.setPrefs((p) => (p.openAtLaunch = on)),
            { labelledByRow: true },
          ),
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
  const confirmRow = h("div", { class: "hub-row" });
  const keepAudioEnabled = (prefs.keepAudio ?? true) && prefs.keepDays !== 0;
  const keepAudioToggle = toggle(
    keepAudioEnabled,
    (on) =>
      void ctx
        .setPrefs((p) => (p.keepAudio = on))
        .then(() => ctx.navigate?.("flowsettings")),
    { labelledByRow: true },
  );
  if (prefs.keepDays === 0) {
    (keepAudioToggle as HTMLButtonElement).disabled = true;
  }
  const privacy = card(
    row(
      t("Keep the history"),
      null,
      select(
        keep,
        String(prefs.keepDays),
        (v) =>
          void ctx
            .setPrefs((p) => (p.keepDays = Number(v)))
            .then(() => ctx.navigate?.("flowsettings")),
        { labelledByRow: true },
      ),
    ),
    divider(),
    row(
      "Guardar áudio dos ditados",
      prefs.keepDays === 0
        ? "Ative o histórico acima para guardar áudio local selado com DPAPI."
        : keepAudioEnabled
          ? "Guarda até 50 ditados (máx. 50 MB) selados com a chave DPAPI do seu usuário do Windows para ouvir e re-transcrever. Desligar apaga todos os áudios na hora."
          : "Desligado: nenhum áudio de ditado é salvo em disco e os clipes anteriores foram removidos.",
      keepAudioToggle,
    ),
    divider(),
    row(
      "Diagnóstico do ditado",
      "Totais e latências locais, sem texto ditado.",
      copyDiagnosticButton(() => FlowBridge.dictationDiagnostic()),
    ),
    divider(),
    confirmRow,
    h("div", {
      class: "hub-note",
      text: "O histórico, as estatísticas e suas notas ficam só neste computador, na pasta do Lumen. Quando ativado, o áudio dos ditados é salvo localmente selado com a chave DPAPI do seu usuário do Windows (até 50 clipes ou 50 MB) e nunca entra nos backups; desligue a opção acima, defina o histórico como Não guardar ou apague o histórico para remover todos os áudios imediatamente. O áudio de chamadas é apagado assim que a transcrição termina.",
    }),
  );
  const saveErase = pageSave(privacy);
  const erase = () => {
    clear(confirmRow);
    confirmRow.append(
      button(
        t("Erase the history"),
        () => {
          clear(confirmRow);
          confirmRow.append(
            h("span", {
              class: "hub-note",
              style: "flex:1",
              text: "Apagar todo o histórico de ditados? As estatísticas continuam salvas.",
            }),
            button(
              t("Erase the history"),
              () => {
                void saveErase(async () => {
                  await FlowBridge.clear(false);
                  erase();
                });
              },
              "danger",
              true,
            ),
            button(t("Cancel"), erase, "", true),
          );
        },
        "",
        true,
      ),
      button(
        t("Erase everything"),
        () => {
          clear(confirmRow);
          confirmRow.append(
            h("span", {
              class: "hub-note",
              style: "flex:1",
              text: t("Erase the history and the statistics?"),
            }),
            button(
              t("Erase everything"),
              () => {
                void saveErase(async () => {
                  await FlowBridge.clear(true);
                  erase();
                });
              },
              "danger",
              true,
            ),
            button(t("Cancel"), erase, "", true),
          );
        },
        "",
        true,
      ),
    );
  };
  erase();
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
