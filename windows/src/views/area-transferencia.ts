// "Área de transferência" (o histórico dos últimos 50 itens copiados) e o cartão "Copiar texto da tela".
// Um clique num item devolve ele à área de transferência; o alfinete o mantém; a lixeira o apaga;
// "Limpar tudo" pede um segundo clique. Tudo por clique. Textos só em português (o Lumen é pt-BR).

import { h, svg, clear, scrollableRegion } from "./dom";
import { ICONS } from "./icons";
import { Bridge, onEvent } from "../core/bridge";
import {
  ClipboardBridge,
  detalhe,
  umaLinha,
  type ClipboardItem,
  type ClipboardList,
} from "../core/area-transferencia";
import { Sound } from "../core/sound";
import { State } from "../core/state";
import { washRGBA } from "../core/layout";
import type { ViewActions, ViewHost } from "./views";

/** Reler a lista a cada tanto enquanto ela está na tela (um IPC barato; nada roda com a ilha escondida). */
const REFRESH_MS = 1500;
/** O cartão de confirmar "Limpar tudo" volta ao normal depois disso. */
const CONFIRM_MS = 3000;

export function buildClipboardView(_actions: ViewActions): ViewHost {
  const title = h("b", { class: "cb-title", text: "Área de transferência" });
  const count = h("span", { class: "cb-count" });
  const note = h("span", { class: "cb-note" });
  const toggle = h("button", {
    type: "button",
    class: "btn secondary cb-btn",
    text: "Pausar histórico",
  }) as HTMLButtonElement;
  const clearBtn = h("button", {
    class: "btn secondary cb-btn",
    text: "Limpar tudo",
  }) as HTMLButtonElement;
  const list = h("div", { class: "picker-list cb-list" });
  const head = h(
    "div",
    { class: "cb-head" },
    title,
    count,
    note,
    h("span", { class: "cb-spacer" }),
    toggle,
    clearBtn,
  );
  const body = h("div", { class: "cb-wrap" }, head, list);
  const card = h("div", { class: "card wash cb-card" }, body);
  card.style.setProperty("--wash", washRGBA("indigo"));
  const el = h("div", { class: "view" }, card);

  let data: ClipboardList | null = null;
  let loading = false;
  let lastRefresh = 0;
  let confirmClear = false;
  let confirmTimer = 0;
  let noteTimer = 0;

  function say(text: string) {
    note.textContent = text;
    window.clearTimeout(noteTimer);
    noteTimer = window.setTimeout(() => (note.textContent = ""), 1600);
  }

  async function refresh() {
    if (loading) return;
    loading = true;
    lastRefresh = Date.now();
    data = await ClipboardBridge.list();
    loading = false;
    draw();
  }

  function row(item: ClipboardItem): HTMLElement {
    const lead =
      item.kind === "image"
        ? h("img", { class: "cb-thumb", src: item.thumb, alt: "" })
        : h("span", { class: "cb-lead", text: "T" });
    const text =
      item.kind === "image"
        ? "Imagem"
        : umaLinha(item.preview) || "(só espaços)";
    const main = h(
      "button",
      { class: "cb-main", title: "Copiar de novo" },
      lead,
      h(
        "span",
        { class: "cb-text" },
        h("span", { class: "cb-line", text }),
        h("span", { class: "cb-meta", text: detalhe(item) }),
      ),
    );
    main.addEventListener("click", async () => {
      const ok = await ClipboardBridge.copy(item.id);
      Sound.play(ok ? "blip" : "error");
      say(ok ? "Copiado" : "Não consegui copiar");
      void refresh();
    });
    const pin = h(
      "button",
      {
        class: item.pinned ? "cb-icon on" : "cb-icon",
        title: item.pinned ? "Soltar" : "Fixar no topo",
        "aria-label": item.pinned ? "Soltar" : "Fixar no topo",
      },
      svg(ICONS.pin, 13),
    );
    pin.addEventListener("click", async () => {
      const ok = await ClipboardBridge.pin(item.id, !item.pinned);
      if (!ok) say("Já são 20 itens fixos");
      void refresh();
    });
    const del = h(
      "button",
      { class: "cb-icon", title: "Apagar", "aria-label": "Apagar" },
      svg(ICONS.trash, 13, { stroke: 1.7 }),
    );
    del.addEventListener("click", async () => {
      await ClipboardBridge.remove(item.id);
      void refresh();
    });
    return h(
      "div",
      { class: item.pinned ? "cb-row pinned" : "cb-row" },
      main,
      pin,
      del,
    );
  }

  function draw() {
    clear(list);
    if (!data) return;
    toggle.textContent = data.enabled ? "Pausar histórico" : "Ligar histórico";
    toggle.title = data.enabled
      ? "Parar de guardar o que você copia"
      : "Voltar a guardar o que você copia";
    count.textContent = data.items.length ? `${data.items.length}` : "";
    clearBtn.style.display = data.items.length ? "" : "none";
    clearBtn.textContent = confirmClear
      ? "Confirmar: apagar tudo"
      : "Limpar tudo";
    if (!data.enabled) {
      list.append(
        h("div", {
          class: "cb-empty",
          text: "O histórico está desligado: nada do que você copia é guardado. Use o botão acima para ligar.",
        }),
      );
    }
    if (data.items.length === 0 && data.enabled) {
      list.append(
        h("div", {
          class: "cb-empty",
          text: "Nada por aqui ainda. O que você copiar aparece nesta lista, e senhas de gerenciadores de senha ficam de fora.",
        }),
      );
    }
    for (const item of data.items) list.append(row(item));
  }

  toggle.addEventListener("click", async () => {
    if (!data) return;
    await ClipboardBridge.setEnabled(!data.enabled);
    say(data.enabled ? "Parei de guardar" : "Voltei a guardar");
    void refresh();
  });
  clearBtn.addEventListener("click", async () => {
    if (!confirmClear) {
      confirmClear = true;
      window.clearTimeout(confirmTimer);
      confirmTimer = window.setTimeout(() => {
        confirmClear = false;
        draw();
      }, CONFIRM_MS);
      draw();
      return;
    }
    confirmClear = false;
    window.clearTimeout(confirmTimer);
    await ClipboardBridge.clear();
    say("Tudo apagado");
    void refresh();
  });

  // The Rust side says when something new was copied; only a list on screen is read again.
  void onEvent<null>("clipboard-changed", () => {
    if (State.view === "clipboard" && State.mode === "expanded") void refresh();
  });

  return {
    el,
    sync() {
      if (Date.now() - lastRefresh > REFRESH_MS) void refresh();
    },
  };
}

/** O texto lido da tela: um cartão pequeno, com "Copiar" de novo. */
export function buildOcrView(actions: ViewActions): ViewHost {
  const title = h("b", { class: "cb-title", text: "Texto da tela" });
  const note = h("span", { class: "cb-note" });
  const text = scrollableRegion(
    h("div", { class: "ocr-text" }),
    "Texto da tela",
  );
  const copy = h("button", {
    class: "btn primary",
    text: "Copiar",
  }) as HTMLButtonElement;
  const again = h("button", {
    class: "btn secondary",
    text: "Ler outra área",
  }) as HTMLButtonElement;
  const close = h("button", {
    class: "btn secondary",
    text: "Fechar",
  }) as HTMLButtonElement;
  const body = h(
    "div",
    { class: "cb-wrap" },
    h("div", { class: "cb-head" }, title, note),
    text,
    h("div", { class: "actions" }, copy, again, close),
  );
  const card = h("div", { class: "card wash cb-card" }, body);
  card.style.setProperty("--wash", washRGBA("indigo"));
  const el = h("div", { class: "view" }, card);
  let noteTimer = 0;
  let lastShown: unknown = null;

  copy.addEventListener("click", async () => {
    const shown = State.ocrResult;
    if (!shown?.ok) return;
    const ok = await Bridge.ocrCopy(shown.text);
    Sound.play(ok ? "blip" : "error");
    note.textContent = ok ? "Copiado" : "Não consegui copiar";
    window.clearTimeout(noteTimer);
    noteTimer = window.setTimeout(() => (note.textContent = ""), 1600);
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
      // A new reading is already on the clipboard (ocr.rs copied it).
      if (shown !== lastShown) {
        lastShown = shown;
        note.textContent = shown?.ok ? "Já está copiado" : "";
      }
    },
  };
}
