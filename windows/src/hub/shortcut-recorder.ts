// Captura de atalho do Hub (o ditado e o agente de PC): o botão grava as teclas que o dono aperta juntas, sem
// digitar nome de tecla. Esc desiste; a combinação é gravada quando todas as teclas são soltas.

import { Bridge } from "../core/bridge";
import { t } from "../i18n/i18n";
import { h } from "../views/dom";
import { comboFromKeys } from "./keys";
import { button, keycap, keyLabel } from "./ui";

let activeCancel: (() => void) | null = null;

/**
 * The keys of a shortcut of one's own, and "Record": press the keys together
 * (Alt + Shift + F, Left Ctrl…), let go, and they are kept. Esc cancels.
 */
export function shortcutRecorder(
  combo: string[],
  platform: "windows",
  onDone: (combo: string[]) => void,
  recordLabel: string = t("Record"),
): HTMLElement {
  const formatCombo = () =>
    combo.length ? keyLabel(`custom:${combo.join("+")}`, platform) : "—";
  const cap = keycap(formatCombo());
  const restoreCap = () => {
    cap.textContent = formatCombo();
  };
  let recording = false;
  const record = button(
    recordLabel,
    () => (recording ? cancel() : start()),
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
  const stop = () => {
    if (!recording) return;
    recording = false;
    if (activeCancel === cancel) activeCancel = null;
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("keyup", up, true);
    window.removeEventListener("blur", onBlur);
    record.textContent = recordLabel;
    record.classList.remove("on");
    void Bridge.shortcutsSuspend(false);
  };
  const cancel = () => {
    if (!recording) return;
    stop();
    restoreCap();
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
    if (!held.has(e.code)) return;
    e.preventDefault();
    e.stopPropagation();
    held.delete(e.code);
    if (held.size > 0) return;
    stop();
    if (seen.length) {
      onDone(seen);
    } else {
      restoreCap();
    }
  };
  function start() {
    activeCancel?.();
    recording = true;
    activeCancel = cancel;
    held = new Set();
    seen = [];
    cap.textContent = t("Press the keys…");
    record.textContent = t("Cancel");
    record.classList.add("on");
    void Bridge.shortcutsSuspend(true);
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", onBlur);
  }
  return el;
}
