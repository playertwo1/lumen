// Shared local-only microphone level meter and inline dictation test box for
// the Dictation setup card and Dictation settings Microphone card.

import { onEvent } from "../core/bridge";
import { FlowBridge } from "../core/flow";
import { liveBannerSlot } from "../core/live-region";
import { scrollIntoViewRespectingMotion } from "../core/motion";
import { t } from "../i18n/runtime";
import { h } from "../views/dom";
import type { PrefsSaver } from "./prefs-save";
import type { HubContext } from "./shell";
import { type SelectLabel, select, syncSelect } from "./ui";

export const MIC_METER_SEGMENTS = 14;
export const ONBOARDING_MIC_TESTED_KEY = "lumen.hub.onboarding.micTested";

/** Records locally that the user tested the microphone or dictation sandbox. */
export function markMicTested(): void {
  try {
    globalThis.localStorage?.setItem(ONBOARDING_MIC_TESTED_KEY, "1");
  } catch {
    // Blocked storage: ignore silently.
  }
}

/** Returns true if this WebView2 profile has recorded a local microphone/dictation test. */
export function hasMicTested(): boolean {
  try {
    return globalThis.localStorage?.getItem(ONBOARDING_MIC_TESTED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Maps `flow-bands` levels (0..1) to the number of lit copper meter bars. */
export function litSegmentsFromBands(bands: number[]): number {
  if (!Array.isArray(bands) || bands.length === 0) return 0;
  let peak = 0;
  for (const b of bands) {
    if (Number.isFinite(b) && b > peak) peak = b;
  }
  const clamped = Math.max(0, Math.min(1, peak));
  return Math.round(clamped * MIC_METER_SEGMENTS);
}

/** Focuses and scrolls the inline dictation test textarea into view when present. */
export function focusDictationTestBox(
  scope: { querySelector?: (sel: string) => Element | null } = document,
): boolean {
  const collapsed = scope.querySelector?.('[data-setup-collapsed="true"]') as
    | (HTMLElement & { __expandSetup?: () => void })
    | null;
  if (collapsed) {
    if (typeof collapsed.__expandSetup === "function") {
      collapsed.__expandSetup();
    } else {
      const toggleBtn = scope.querySelector?.(
        "[data-setup-expand]",
      ) as HTMLElement | null;
      toggleBtn?.click?.();
    }
  }
  const box = scope.querySelector?.(
    "[data-dictation-test-box]",
  ) as HTMLElement | null;
  if (!box) return false;
  scrollIntoViewRespectingMotion(box, { block: "center" });
  box.focus?.();
  return true;
}

export interface MicTestController {
  el: HTMLElement;
  stop: () => Promise<void>;
  isTesting: () => boolean;
  restartIfTesting: (mic?: string) => Promise<void>;
}

/**
 * Interactive "Testar microfone" button + 14-segment copper level meter.
 * Streams `flow-bands` from Rust without writing audio to disk and stops
 * automatically on page leave (`ctx.onLeave`) or when the Hub hides.
 */
export function createMicTestControl(
  ctx: HubContext,
  getMic?: () => string,
  onTested?: () => void,
): MicTestController {
  let testing = false;
  let unlistenBands: (() => void) | null = null;
  let unlistenVisible: (() => void) | null = null;
  let startSeq = 0;

  const bars: HTMLElement[] = [];
  const meter = h("div", {
    class: "hub-mic-meter",
    role: "meter",
    "aria-label": "Nível do microfone",
    "aria-valuemin": "0",
    "aria-valuemax": "100",
    "aria-valuenow": "0",
  });
  for (let i = 0; i < MIC_METER_SEGMENTS; i++) {
    const bar = h("span", { class: "hub-mic-bar", "aria-hidden": "true" });
    bars.push(bar);
    meter.append(bar);
  }

  const errorLine = liveBannerSlot({
    class: "hub-note ac-error hub-mic-test-error",
    politeness: "assertive",
    hideWhenEmpty: true,
  });

  const btn = h("button", {
    type: "button",
    class: "hub-btn small hub-mic-test-btn",
    "aria-pressed": "false",
    text: "Testar microfone",
  }) as HTMLButtonElement;

  const setLevel = (lit: number) => {
    const clamped = Math.max(0, Math.min(MIC_METER_SEGMENTS, lit));
    for (let i = 0; i < bars.length; i++) {
      bars[i].classList.toggle("is-lit", i < clamped);
    }
    const pct = Math.round((clamped / MIC_METER_SEGMENTS) * 100);
    meter.setAttribute("aria-valuenow", String(pct));
  };

  const cleanupListeners = () => {
    unlistenBands?.();
    unlistenBands = null;
    unlistenVisible?.();
    unlistenVisible = null;
  };

  const stop = async (notifyBackend = true) => {
    const wasTesting = testing;
    startSeq++;
    testing = false;
    btn.textContent = "Testar microfone";
    btn.setAttribute("aria-pressed", "false");
    btn.classList.remove("is-active");
    setLevel(0);
    cleanupListeners();
    if (notifyBackend && wasTesting) {
      try {
        await FlowBridge.stopMicTest();
      } catch {
        // Ignore stop errors if the backend already closed the stream.
      }
    }
  };

  const start = async (overrideMic?: string) => {
    const seq = ++startSeq;
    errorLine.clear();
    testing = true;
    btn.textContent = "Parar teste";
    btn.setAttribute("aria-pressed", "true");
    btn.classList.add("is-active");
    setLevel(0);

    try {
      const offBands = await onEvent<number[]>("flow-bands", (bands) => {
        if (!testing || seq !== startSeq) return;
        setLevel(litSegmentsFromBands(bands));
      });
      if (!testing || seq !== startSeq) {
        offBands();
        return;
      }
      unlistenBands = offBands;

      const offVisible = await onEvent<boolean>("hub-visible", (shown) => {
        if (!shown && testing) void stop(true);
      });
      if (!testing || seq !== startSeq) {
        offVisible();
        cleanupListeners();
        return;
      }
      unlistenVisible = offVisible;

      const micName = overrideMic ?? getMic?.() ?? ctx.status.prefs.mic;
      await FlowBridge.startMicTest(micName || null);
      if (!testing || seq !== startSeq) return;
      markMicTested();
      onTested?.();
    } catch {
      if (seq !== startSeq) return;
      await stop(false);
      errorLine.show(
        "Não foi possível abrir o microfone. Confira a permissão ou escolha outro dispositivo.",
        { force: true },
      );
    }
  };

  btn.addEventListener("click", () => {
    if (testing) void stop(true);
    else void start();
  });

  const prevLeave = ctx.onLeave;
  ctx.onLeave = () => {
    if (testing) void stop(true);
    else cleanupListeners();
    prevLeave?.();
  };

  const el = h(
    "div",
    { class: "hub-mic-test" },
    h("div", { class: "hub-mic-test-row" }, btn, meter),
    errorLine.el,
  );

  return {
    el,
    stop: () => stop(true),
    isTesting: () => testing,
    restartIfTesting: async (mic?: string) => {
      if (!testing) return;
      await stop(true);
      await start(mic);
    },
  };
}

export interface MicSelectorControlOptions {
  prefsSaver: PrefsSaver;
  label?: SelectLabel;
  selectClass?: string;
  onTested?: () => void;
}

export interface MicSelectorControl {
  micSelect: HTMLSelectElement;
  micTest: MicTestController;
}

const MIC_SAVE_ERROR =
  "Não foi possível salvar o microfone selecionado. Tente novamente.";

/**
 * Paired microphone `<select>` picker + live level meter test control.
 * Builds the device list (including a fallback entry for a disconnected saved
 * device), persists `prefs.mic` via `prefsSaver`, rolls back on failure, and
 * restarts an active level meter only after persistence succeeds.
 */
export function createMicSelectorControl(
  ctx: HubContext,
  options: MicSelectorControlOptions,
): MicSelectorControl {
  const {
    prefsSaver,
    label = t("Microphone"),
    selectClass,
    onTested,
  } = options;
  const status = ctx.status;
  const mics: [string, string][] = [
    ["", t("System default")],
    ...status.mics.map((m): [string, string] => [m.name, m.name]),
  ];
  if (status.prefs.mic && !mics.some(([id]) => id === status.prefs.mic)) {
    mics.push([status.prefs.mic, status.prefs.mic]);
  }
  let selectedMic = status.prefs.mic;
  const micTest = createMicTestControl(ctx, () => selectedMic, onTested);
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
        errorMessage: MIC_SAVE_ERROR,
      });
    },
    label,
  );
  if (selectClass) {
    for (const cls of selectClass.split(/\s+/).filter(Boolean)) {
      micSelect.classList.add(cls);
    }
  }
  return { micSelect, micTest };
}

let testBoxSeq = 0;

/**
 * Inline pt-BR dictation test `<textarea>` so users can verify end-to-end
 * local dictation inside the Hub without switching windows.
 */
export function createDictationTestBox(keyLabelText: string): {
  el: HTMLElement;
  textarea: HTMLTextAreaElement;
} {
  const id =
    testBoxSeq++ === 0
      ? "dictation-test-box"
      : `dictation-test-box-${testBoxSeq}`;
  const labelEl = h("label", {
    class: "hub-dictation-test-label",
    for: id,
    text: "Caixa de teste de ditado",
  });
  const textarea = h("textarea", {
    id,
    "data-dictation-test-box": "true",
    class: "hub-input hub-dictation-test-box",
    rows: "2",
    placeholder: `Clique aqui, segure ${keyLabelText} e fale uma frase para testar`,
    "aria-label": "Caixa de teste de ditado",
  }) as HTMLTextAreaElement;
  textarea.addEventListener("input", () => {
    if ((textarea.value ?? "").trim().length > 0) markMicTested();
  });
  const el = h("div", { class: "hub-dictation-test" }, labelEl, textarea);
  return { el, textarea };
}
