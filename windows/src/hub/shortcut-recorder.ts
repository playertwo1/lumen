// Captura de atalho do Hub (o ditado e o agente de PC): o botão grava as teclas que o dono aperta juntas, sem
// digitar nome de tecla. Esc desiste; a combinação é gravada quando todas as teclas são soltas.

import { Bridge } from "../core/bridge";
import { announce, statusBanner } from "../core/live-region";
import { t } from "../i18n/runtime";
import { redrawPreservingFocus } from "../views/a11y";
import { h, setPressed } from "../views/dom";
import { comboFromKeys } from "./keys";
import { button, keyLabel } from "./ui";

let activeCancel: (() => void) | null = null;
let nextKeycapId = 0;
const endListeners = new Set<() => void>();

/** Cancels any active Hub shortcut recorder and detaches its window listeners. */
export function stopActiveShortcutRecorder(): void {
  activeCancel?.();
}

/** Returns true while a Hub shortcut recorder is actively capturing keys. */
export function isShortcutRecording(): boolean {
  return activeCancel !== null;
}

/** Subscribes to shortcut recording completion/cancellation; returns an unsubscribe callback. */
export function onShortcutRecordingEnd(fn: () => void): () => void {
  endListeners.add(fn);
  return () => {
    endListeners.delete(fn);
  };
}

export interface ShortcutRedrawControllerOptions {
  container: HTMLElement;
  ctx: { onLeave?: () => void };
  render: (signal: AbortSignal) => void;
  afterDraw?: () => void;
}

export interface ShortcutRedrawController {
  draw(): void;
  drawWhenIdle(): void;
  setPendingFocusKey(key: string | null): void;
}

/**
 * Coordena o redesenho de páginas do Hub com `shortcutRecorder`: preserva foco,
 * adia redesenhos assíncronos enquanto um atalho está sendo gravado e limpa
 * listeners e gravação ativa ao sair da página (`ctx.onLeave`).
 */
export function createShortcutRedrawController(
  opts: ShortcutRedrawControllerOptions,
): ShortcutRedrawController {
  const { container, ctx, render, afterDraw } = opts;
  let left = false;
  let pendingRedraw = false;
  let pendingFocusKey: string | null = null;
  let recorderCleanup = new AbortController();

  function draw(): void {
    recorderCleanup.abort();
    if (left) return;
    recorderCleanup = new AbortController();
    pendingRedraw = false;
    const signal = recorderCleanup.signal;
    redrawPreservingFocus(container, () => {
      render(signal);
    });
    afterDraw?.();
    if (pendingFocusKey) {
      const key = pendingFocusKey;
      pendingFocusKey = null;
      (
        container.querySelector(
          `[data-focus-key="${key}"]`,
        ) as HTMLElement | null
      )?.focus?.();
    }
  }

  function drawWhenIdle(): void {
    if (left) return;
    if (isShortcutRecording()) {
      pendingRedraw = true;
      return;
    }
    draw();
  }

  const offRecordingEnd = onShortcutRecordingEnd(() => {
    if (left || !pendingRedraw || isShortcutRecording()) return;
    pendingRedraw = false;
    draw();
  });

  const prevOnLeave = ctx.onLeave;
  ctx.onLeave = () => {
    left = true;
    pendingRedraw = false;
    offRecordingEnd();
    recorderCleanup.abort();
    stopActiveShortcutRecorder();
    prevOnLeave?.();
  };

  return {
    draw,
    drawWhenIdle,
    setPendingFocusKey(key: string | null) {
      pendingFocusKey = key;
    },
  };
}

/**
 * The keys of a shortcut of one's own, and "Record": press the keys together
 * (Alt + Shift + F, Left Ctrl…), let go, and they are kept. Esc cancels.
 */
export function shortcutRecorder(
  combo: string[],
  platform: "windows",
  onDone: (combo: string[]) => void,
  recordLabel: string = t("Record"),
  options?: { signal?: AbortSignal },
): HTMLElement {
  const signal = options?.signal;
  const savedLabel = () =>
    combo.length ? keyLabel(`custom:${combo.join("+")}`, platform) : "—";
  const capId = `hub-shortcut-cap-${++nextKeycapId}`;
  const cap = statusBanner({
    tag: "span",
    id: capId,
    class: "hub-keycap",
    silent: true,
    text: savedLabel(),
  });
  let recording = false;
  const record = button(
    recordLabel,
    () => {
      if (recording) cancel();
      else start();
    },
    "",
    true,
  );
  setPressed(record, false);
  record.setAttribute("aria-describedby", capId);
  const el = h(
    "div",
    { role: "group", style: "display:flex;align-items:center;gap:8px" },
    cap,
    record,
  );
  let held = new Set<string>();
  let seen: string[] = [];
  let sawKeyDown = false;
  const notifyEnd = () => {
    for (const fn of [...endListeners]) fn();
  };
  const stop = (restoreLabel: boolean, announceCancel = false) => {
    if (!recording) return;
    recording = false;
    held = new Set();
    seen = [];
    sawKeyDown = false;
    if (activeCancel === silentCancel) activeCancel = null;
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("keyup", up, true);
    window.removeEventListener("blur", onBlur);
    signal?.removeEventListener("abort", onAbort);
    record.textContent = recordLabel;
    setPressed(record, false);
    if (restoreLabel) cap.textContent = savedLabel();
    if (announceCancel) announce(t("Cancelled"), { politeness: "polite" });
    void Bridge.shortcutsSuspend(false);
    notifyEnd();
  };
  const silentCancel = () => stop(true, false);
  const cancel = () => stop(true, true);
  const onBlur = () => cancel();
  const onAbort = () => silentCancel();
  const down = (e: KeyboardEvent) => {
    if (!el.isConnected) {
      silentCancel();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.code === "Escape") {
      cancel();
      return;
    }
    sawKeyDown = true;
    held.add(e.code);
    seen = comboFromKeys([...held]);
    cap.textContent = seen.length
      ? keyLabel(`custom:${seen.join("+")}`, platform)
      : "…";
  };
  // Done once every key is up: what was held together is the shortcut.
  const up = (e: KeyboardEvent) => {
    if (!el.isConnected) {
      silentCancel();
      return;
    }
    // Ignora keyup de ativação (ex.: soltar Enter/Espaço) ou tecla não capturada nesta sessão.
    if (!sawKeyDown || !held.has(e.code)) return;
    e.preventDefault();
    e.stopPropagation();
    held.delete(e.code);
    if (held.size > 0) return;
    const result = seen;
    if (result.length) {
      const label = keyLabel(`custom:${result.join("+")}`, platform);
      cap.textContent = label;
      stop(false);
      announce(`${t("Shortcut")}: ${label}`, { politeness: "polite" });
      onDone(result);
    } else {
      stop(true, true);
    }
  };
  function start() {
    if (recording || signal?.aborted) return;
    const prev = activeCancel;
    recording = true;
    activeCancel = silentCancel;
    prev?.();
    held = new Set();
    seen = [];
    sawKeyDown = false;
    const prompt = t("Press the keys…");
    cap.textContent = prompt;
    record.textContent = t("Cancel");
    setPressed(record, true);
    announce(prompt, { politeness: "polite" });
    void Bridge.shortcutsSuspend(true);
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", onBlur);
    signal?.addEventListener("abort", onAbort, { once: true });
  }
  return el;
}
