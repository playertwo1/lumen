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
): HTMLElement {
  const cap = keycap(
    combo.length ? keyLabel(`custom:${combo.join("+")}`, platform) : "—",
  );
  const record = button(recordLabel, () => start(), "", true);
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
    record.textContent = recordLabel;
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
