// Flow → Settings: the key, where the pill is, the microphone, the voice
// model, the Notetaker's summaries, the window and the history. Port of
// FlowHubSettings.swift.

import { alertBanner, liveBannerSlot } from "../../core/live-region";
import { h, clear } from "../../views/dom";
import { PRODUCT_NAME, t } from "../../i18n/i18n";
import { onEvent } from "../../core/bridge";
import {
  CommandButtons,
  FlowBridge,
  flowKeyId,
  type Edge,
  type FlowKey,
  type ModelState,
  type ModelsStatus,
  type SpeechModel,
  type SpeechModelWeights,
  type SummaryBackends,
  type SummaryEngine,
} from "../../core/flow";
import { comboFromKeys } from "../keys";
import { createDictationTestBox, createMicTestControl } from "../mic-sandbox";
import type { HubContext } from "../shell";
import { pageSave } from "../save";
import {
  drawPillMascot,
  knownPillMascot,
  pillMascots,
} from "../../pill/mascot";
import {
  anchor,
  button,
  card,
  divider,
  keyKeycap,
  keycap,
  keyLabel,
  label,
  number,
  pageTabs,
  row,
  segmented,
  select,
  toggle,
} from "../ui";

const modelState = (
  models: ModelsStatus,
  which: SpeechModelWeights,
): ModelState =>
  (which === "whisper" ? models.whisper : models.parakeet) ?? {
    state: "missing",
  };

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

const otherModelDownloading = (
  models: ModelsStatus,
  which: SpeechModelWeights,
): boolean => {
  const other: SpeechModelWeights =
    which === "parakeet" ? "whisper" : "parakeet";
  return modelState(models, other).state === "downloading";
};

/** Download / progress / installed, for a voice model. Redraws itself. */
export function modelsControl(
  ctx: HubContext,
  onReady?: () => void,
  which: SpeechModelWeights = "parakeet",
): HTMLElement {
  const el = h("div", {
    style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap",
  });
  let confirming = false;
  // Each redraw takes a new number: a diagnostic fetched for an earlier state is dropped.
  let generation = 0;
  const draw = (models: ModelsStatus) => {
    clear(el);
    const drawn = ++generation;
    const m = modelState(models, which);
    const busyElsewhere = otherModelDownloading(models, which);
    if (m.state === "missing") {
      const dlBtn = button(
        t("Download"),
        () => void FlowBridge.download(which),
        "primary",
      );
      if (busyElsewhere) {
        dlBtn.disabled = true;
        el.append(
          dlBtn,
          h("span", {
            class: "hub-note",
            text: "Aguarde o outro download terminar.",
          }),
        );
      } else {
        el.append(dlBtn);
      }
    } else if (m.state === "downloading") {
      const bar = h(
        "div",
        { class: "hub-progress" },
        h("i", { style: `width:${Math.round(m.fraction * 100)}%` }),
      );
      el.append(
        bar,
        h("span", {
          class: "hub-note",
          text: `${Math.round(m.fraction * 100)} %`,
        }),
      );
      el.append(
        button(
          "Cancelar download",
          () => void FlowBridge.cancelDownload(),
          "",
          true,
        ),
      );
    } else if (m.state === "failed") {
      const retryBtn = button(
        t("Retry"),
        () => void FlowBridge.download(which),
      );
      if (busyElsewhere) retryBtn.disabled = true;
      const actions = h(
        "div",
        { style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap" },
        retryBtn,
      );
      if (busyElsewhere) {
        actions.append(
          h("span", {
            class: "hub-note",
            text: "Aguarde o outro download terminar.",
          }),
        );
      }
      el.append(
        alertBanner({
          class: "hub-note ac-error",
          dedupeKey: `flow-model-error:${which}`,
          text: m.error,
          style:
            "flex:1 1 220px;min-width:0;overflow-wrap:anywhere;white-space:normal",
        }),
        actions,
      );
      void FlowBridge.modelsDiagnostic().then((text) => {
        if (!text || drawn !== generation) return;
        actions.append(copyDiagnosticButton(text));
      });
    } else if (confirming) {
      el.append(
        button(
          t("Remove the models"),
          () => {
            confirming = false;
            void FlowBridge.removeModels(which);
          },
          "danger",
          true,
        ),
        button(
          t("Cancel"),
          () => {
            confirming = false;
            draw(ctx.status.models);
          },
          "",
          true,
        ),
      );
    } else {
      const ok = h("button", {
        class: "hub-link",
        style: "color:var(--hub-green)",
        text: `✓ ${t("Installed")}`,
        title: t("Remove the models"),
      });
      ok.addEventListener("click", () => {
        confirming = true;
        draw(ctx.status.models);
      });
      el.append(ok);
    }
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

export async function flowSettingsPage(
  page: HTMLElement,
  ctx: HubContext,
  activeTab: "flowsettings" | "styles" | "voice" = "flowsettings",
) {
  page.append(
    ctx.hero("flowsettings", t("Dictation settings"), null),
    pageTabs(
      t("Dictation settings"),
      [
        { id: "flowsettings", label: t("General") },
        { id: "styles", label: t("Styles") },
        { id: "voice", label: `OK ${PRODUCT_NAME}` },
      ],
      activeTab,
      (tab) => ctx.navigate(tab),
    ),
  );
  if (activeTab === "styles") {
    const panel = h("div", { class: "hub-tab-panel", role: "tabpanel" });
    page.append(panel);
    const { stylesPage } = await import("./styles");
    await stylesPage(panel, ctx, { embedded: true });
    return;
  }
  if (activeTab === "voice") {
    const panel = h("div", { class: "hub-tab-panel", role: "tabpanel" });
    page.append(panel);
    const { voicePage } = await import("./voice");
    await voicePage(panel, ctx, { embedded: true });
    return;
  }
  const status = await ctx.refresh();
  const prefs = status.prefs;

  // ── Keys ──
  const keys: [FlowKey, string][] = [
    ["right_ctrl", t("Right {0}", { 0: "Ctrl" })],
    ["right_alt", t("Right {0}", { 0: "Alt" })],
    ["right_shift", t("Right {0}", { 0: "Shift" })],
    ["left_ctrl", t("Left {0}", { 0: "Ctrl" })],
    ["left_alt", t("Left {0}", { 0: "Alt" })],
    ["left_shift", t("Left {0}", { 0: "Shift" })],
    [
      "left_ctrl_super",
      status.platform === "windows" ? "Ctrl + Win" : "Ctrl + Super",
    ],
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
  page.append(label(t("Keys")));
  const keysCard = card(
    row(
      t("Hold a key to dictate anywhere"),
      null,
      toggle(prefs.enabled, (on) => void ctx.setPrefs((p) => (p.enabled = on))),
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
      segmented(
        edges,
        prefs.edge,
        (edge) =>
          void ctx.setPrefs((p) => {
            p.edge = edge;
            p.pillOffset = 0.5;
          }),
      ),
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
    const shown = (prefs.commandButtons ?? catalog.map((c) => c.id)).filter(
      (id) => byId.has(id),
    );
    const hidden = catalog.map((c) => c.id).filter((id) => !shown.includes(id));
    const save = (next: string[] | null) =>
      void ctx
        .setPrefs((p) => (p.commandButtons = next))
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
          toggle(true, () => save(shown.filter((x) => x !== id))),
        ),
      ),
      ...hidden.map((id) =>
        row(
          t(byId.get(id)?.label ?? ""),
          null,
          toggle(false, () => save([...shown, id])),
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
  if (status.platform === "windows") {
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
        ),
      ),
    );
  }
  micCard.append(
    divider(),
    row(
      "Melhorar gravações baixas",
      "Eleva só a voz baixa do ditado, até 20 dB e sem estourar o som. Nada é salvo e gravações, reuniões e o medidor ficam como estão.",
      toggle(
        prefs.boostQuiet ?? false,
        (on) => void ctx.setPrefs((p) => (p.boostQuiet = on)),
      ),
    ),
  );
  page.append(anchor("flow.permission", micCard));

  // ── Recognition ──
  page.append(label(t("Recognition")));
  const mascotSample = h("span", {
    class: "mascot-sample",
    "aria-hidden": "true",
  });
  const showMascot = (choice: unknown) => {
    const sprite = drawPillMascot(choice);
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
  const previewSetting =
    status.platform === "windows"
      ? [
          divider(),
          row(
            "Texto ao vivo na pílula",
            "Mostra uma prévia local enquanto você dita. Cinza é provisório; branco é um trecho estabilizado na prévia.",
            toggle(
              prefs.livePreview ?? false,
              (on) => void ctx.setPrefs((p) => (p.livePreview = on)),
            ),
          ),
          divider(),
          row(
            "Mascote da pílula",
            "A ararinha aparece só enquanto você dita, mesmo com o texto ao vivo desligado.",
            h("span", { class: "mascot-setting" }, mascotSample, mascotSelect),
          ),
        ]
      : [];
  const speechModels: [SpeechModel, string][] = [
    ["parakeet", "Parakeet (rápido)"],
    ["whisper", "Whisper Large v3 Turbo (mais preciso)"],
  ];
  const supportsArara = status.platform === "windows";
  if (supportsArara)
    speechModels.push(["arara_pt_br", "Arara PT-BR (Whisper local)"]);
  const selectedModel = speechModels.some(([id]) => id === prefs.speechModel)
    ? prefs.speechModel
    : "parakeet";
  page.append(
    anchor(
      "flow.recognition",
      card(
        row(
          t("Parakeet, on your computer"),
          t(
            "The most accurate, offline, 25 languages. Downloaded once (about {0} MB).",
            { 0: number(status.models.downloadMb) },
          ),
          modelsControl(ctx),
        ),
        divider(),
        row(
          "Whisper Large v3 Turbo, no seu computador",
          `Acerta mais em português, porém é mais lento sem placa de vídeo. Só para o ditado; as notas de chamada continuam no Parakeet. Baixado uma vez (cerca de ${number(status.models.whisperMb ?? 1036)} MB).`,
          modelsControl(ctx, undefined, "whisper"),
        ),
        divider(),
        row(
          "Modelo do ditado",
          supportsArara
            ? "Arara fixa o reconhecimento em português, aplica o dicionário local e não reescreve a frase com IA. Usa o mesmo download do Whisper acima. Só o Whisper padrão volta para Parakeet se o modelo faltar."
            : "Se o Whisper não estiver baixado, o ditado usa o Parakeet.",
          select(
            speechModels,
            selectedModel,
            (model) => void ctx.setPrefs((p) => (p.speechModel = model)),
            { labelledByRow: true },
          ),
        ),
        ...previewSetting,
        h("div", {
          class: "hub-note",
          text: t(
            "Your voice never leaves this computer: Parakeet turns it into text here, and the recording is dropped as soon as it is pasted.",
          ),
        }),
        h("div", {
          class: "hub-note",
          text: "O texto ditado é colado no campo em que você está digitando e também fica na área de transferência, então Ctrl+V cola de novo.",
        }),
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
  const privacy = card(
    row(
      t("Keep the history"),
      null,
      select(
        keep,
        String(prefs.keepDays),
        (v) => void ctx.setPrefs((p) => (p.keepDays = Number(v))),
        { labelledByRow: true },
      ),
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
      text: t(
        "The history, the statistics and your notes stay on this computer, in Coucou's folder. Dictations are never saved as audio; a call's audio is deleted as soon as its transcript is written.",
      ),
    }),
  );
  const saveErase = pageSave(privacy);
  const erase = () => {
    clear(confirmRow);
    confirmRow.append(
      button(
        t("Erase the history"),
        () => void saveErase(() => FlowBridge.clear(false)),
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

/**
 * The keys of a shortcut of one's own, and "Record": press the keys together
 * (Alt + Shift + F, Left Ctrl…), let go, and they are kept. Esc cancels.
 */
function shortcutRecorder(
  combo: string[],
  platform: "windows" | "linux",
  onDone: (combo: string[]) => void,
): HTMLElement {
  const cap = keycap(
    combo.length ? keyLabel(`custom:${combo.join("+")}`, platform) : "—",
  );
  const record = button(t("Record"), () => start(), "", true);
  const el = h(
    "div",
    { style: "display:flex;align-items:center;gap:8px" },
    cap,
    record,
  );
  let held = new Set<string>();
  let seen: string[] = [];
  const stop = () => {
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("keyup", up, true);
    record.textContent = t("Record");
    record.classList.remove("on");
  };
  const down = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.code === "Escape") {
      stop();
      cap.textContent = combo.length
        ? keyLabel(`custom:${combo.join("+")}`, platform)
        : "—";
      return;
    }
    held.add(e.code);
    seen = comboFromKeys([...held]);
    cap.textContent = seen.length
      ? keyLabel(`custom:${seen.join("+")}`, platform)
      : "…";
  };
  // Done once every key is up: what was held together is the shortcut.
  const up = (e: KeyboardEvent) => {
    e.preventDefault();
    held.delete(e.code);
    if (held.size > 0) return;
    stop();
    if (seen.length) onDone(seen);
  };
  function start() {
    held = new Set();
    seen = [];
    cap.textContent = t("Press the keys…");
    record.textContent = t("Cancel");
    record.classList.add("on");
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
  }
  return el;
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
