// Captura de atalho do Hub (o ditado e o agente de PC): o botão grava as teclas que o dono aperta juntas, sem
// digitar nome de tecla. Esc desiste; a combinação é gravada quando todas as teclas são soltas.

import { t } from "../i18n/i18n";
import { h } from "../views/dom";
import { comboFromKeys } from "./keys";
import { button, keycap, keyLabel } from "./ui";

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
  const onBlur = () => cancel();
  const onAbort = () => cancel();
  const stop = () => {
    if (!recording) return;
    recording = false;
    held = new Set();
    seen = [];
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("keyup", up, true);
    window.removeEventListener("blur", onBlur);
    signal?.removeEventListener("abort", onAbort);
    record.textContent = recordLabel;
    record.classList.remove("on");
  };
  const cancel = () => {
    if (!recording) return;
    stop();
    cap.textContent = savedLabel();
  };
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
    e.preventDefault();
    held.delete(e.code);
    if (held.size > 0) return;
    const captured = seen;
    stop();
    if (captured.length) onDone(captured);
    else cap.textContent = savedLabel();
  };
  function start() {
    if (recording || signal?.aborted) return;
    recording = true;
    held = new Set();
    seen = [];
    cap.textContent = t("Press the keys…");
    record.textContent = t("Cancel");
    record.classList.add("on");
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", onBlur);
    signal?.addEventListener("abort", onAbort, { once: true });
  }
  return el;
}
