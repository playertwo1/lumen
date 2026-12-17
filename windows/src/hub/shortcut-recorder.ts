// Captura de atalho do Hub (o ditado e o agente de PC): o botão grava as teclas que o dono aperta juntas, sem
// digitar nome de tecla. Esc desiste; a combinação é gravada quando todas as teclas são soltas.

import { Bridge } from "../core/bridge";
import { t } from "../i18n/i18n";
import { h } from "../views/dom";
import { comboFromKeys } from "./keys";
import { button, keycap, keyLabel } from "./ui";

let activeCancel: (() => void) | null = null;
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
  const cap = keycap(savedLabel());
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
  const el = h(
    "div",
    { style: "display:flex;align-items:center;gap:8px" },
    cap,
    record,
  );
  let held = new Set<string>();
  let seen: string[] = [];
  const notifyEnd = () => {
    for (const fn of [...endListeners]) fn();
  };
  const stop = (restoreLabel: boolean) => {
    if (!recording) return;
    recording = false;
    held = new Set();
    seen = [];
    if (activeCancel === cancel) activeCancel = null;
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("keyup", up, true);
    window.removeEventListener("blur", onBlur);
    signal?.removeEventListener("abort", onAbort);
    record.textContent = recordLabel;
    record.classList.remove("on");
    if (restoreLabel) cap.textContent = savedLabel();
    void Bridge.shortcutsSuspend(false);
    notifyEnd();
  };
  const cancel = () => stop(true);
  const onBlur = () => cancel();
  const onAbort = () => cancel();
  const down = (e: KeyboardEvent) => {
    if (!el.isConnected) {
      cancel();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.code === "Escape") {
      cancel();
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
    if (!el.isConnected) {
      cancel();
      return;
    }
    if (!held.has(e.code)) return;
    e.preventDefault();
    e.stopPropagation();
    held.delete(e.code);
    if (held.size > 0) return;
    const result = seen;
    stop(result.length === 0);
    if (result.length) onDone(result);
  };
  function start() {
    if (recording || signal?.aborted) return;
    const prev = activeCancel;
    recording = true;
    activeCancel = cancel;
    prev?.();
    held = new Set();
    seen = [];
    cap.textContent = t("Press the keys…");
    record.textContent = t("Cancel");
    record.classList.add("on");
    void Bridge.shortcutsSuspend(true);
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", onBlur);
    signal?.addEventListener("abort", onAbort, { once: true });
  }
  return el;
}
