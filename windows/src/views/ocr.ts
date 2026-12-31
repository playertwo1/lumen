// O texto lido da tela (OCR): cartão pequeno na ilha com "Copiar" de novo.

import { Bridge } from "../core/bridge";
import { liveBannerSlot } from "../core/live-region";
import { Sound } from "../core/sound";
import { State } from "../core/state";
import { h, scrollableRegion } from "./dom";
import type { ViewActions, ViewHost } from "./views";

/** O texto lido da tela: um cartão pequeno, com "Copiar" de novo. */
export function buildOcrView(actions: ViewActions): ViewHost {
  const title = h("b", { class: "cb-title", text: "Texto da tela" });
  const note = liveBannerSlot({ tag: "span", class: "cb-note" });
  const text = scrollableRegion(
    h("div", { class: "ocr-text" }),
    "Texto da tela",
  );
  const copy = h("button", {
    type: "button",
    class: "btn primary",
    text: "Copiar",
  }) as HTMLButtonElement;
  const again = h("button", {
    type: "button",
    class: "btn secondary",
    text: "Ler outra área",
  }) as HTMLButtonElement;
  const close = h("button", {
    type: "button",
    class: "btn secondary",
    text: "Fechar",
  }) as HTMLButtonElement;
  const body = h(
    "div",
    { class: "cb-wrap" },
    h("div", { class: "cb-head" }, title, note.el),
    text,
    h("div", { class: "actions" }, copy, again, close),
  );
  const card = h("div", { class: "card cb-card" }, body);
  const el = h("div", { class: "view" }, card);
  let noteTimer = 0;
  let lastShown: unknown = null;

  copy.addEventListener("click", async () => {
    const shown = State.ocrResult;
    if (!shown?.ok) return;
    const ok = await Bridge.ocrCopy(shown.text);
    Sound.play(ok ? "blip" : "error");
    note.show(ok ? "Copiado" : "Não consegui copiar", {
      class: ok ? "cb-note" : "cb-note cb-note-warn",
      politeness: ok ? "polite" : "assertive",
      force: true,
    });
    window.clearTimeout(noteTimer);
    if (ok) {
      noteTimer = window.setTimeout(() => {
        note.clear();
      }, 1600);
    }
  });
  again.addEventListener("click", () => {
    actions.blip();
    actions.collapse();
    void Bridge.ocrBegin();
  });
  close.addEventListener("click", () => {
    State.ocrResult = null;
    actions.setView("overview");
  });

  return {
    el,
    sync() {
      const shown = State.ocrResult;
      text.textContent = shown ? (shown.ok ? shown.text : shown.error) : "";
      text.classList.toggle("ocr-bad", !!shown && !shown.ok);
      copy.style.display = shown?.ok ? "" : "none";
      // A new reading is already on the clipboard unless ocr.rs reported a copy error.
      if (shown !== lastShown) {
        lastShown = shown;
        window.clearTimeout(noteTimer);
        if (shown?.ok && shown.error) {
          note.show(shown.error, {
            class: "cb-note cb-note-warn",
            politeness: "assertive",
            force: true,
          });
        } else if (shown?.ok) {
          note.show("Já está copiado", {
            class: "cb-note",
            politeness: "polite",
            force: true,
          });
        } else {
          note.clear();
        }
      }
    },
  };
}
