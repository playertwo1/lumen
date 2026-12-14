// J10.8: anexar uma tarefa ou nota ao chat. O clipe abre as recentes e uma busca; o item escolhido
// vira um chip acima da caixa (com × para tirar) antes de enviar. Só o tipo e o id vão ao Rust,
// que lê o conteúdo e o manda delimitado como dado, nunca como instrução.

import { clear, disclosureButton, h, setExpanded } from "./dom";
import {
  Bridge,
  type ChatAttachable,
  type ChatAttachmentRef,
} from "../core/bridge";
import { foldPt as fold } from "../core/tasks";

export const ATTACH_LIMIT_CHARS = 4000;

export interface AttachPicker {
  /** O botão de clipe, para a barra do chat. */
  button: HTMLButtonElement;
  /** A lista aberta e o chip, para ficarem acima da barra. */
  menu: HTMLElement;
  chipRow: HTMLElement;
  current(): ChatAttachmentRef | null;
  /** Depois de enviar: o anexo vale só para aquela pergunta. */
  reset(): void;
  close(): void;
}

/** Filtra pela busca, sem acento nem caixa, e separa tarefas de notas. */
export function filterAttachables(
  items: ChatAttachable[],
  query: string,
): { tarefas: ChatAttachable[]; notas: ChatAttachable[] } {
  const q = fold(query.trim());
  const match = (i: ChatAttachable) => !q || fold(i.titulo).includes(q);
  return {
    tarefas: items.filter((i) => i.tipo === "tarefa" && match(i)),
    notas: items.filter((i) => i.tipo === "nota" && match(i)),
  };
}

export function attachPicker(onChange: () => void): AttachPicker {
  let chosen: ChatAttachable | null = null;
  let items: ChatAttachable[] = [];

  const search = h("input", {
    type: "text",
    class: "chat-attach-search",
    placeholder: "Buscar tarefa ou nota",
    "aria-label": "Buscar tarefa ou nota",
    spellcheck: "false",
  }) as HTMLInputElement;
  const results = h("div", { class: "chat-attach-results" });
  const menu = h("div", { class: "chat-attach-menu" }, search, results);
  const button = disclosureButton({
    expanded: false,
    controls: menu,
    controlsIdPrefix: "chat-attach-menu",
    activeClass: "open",
    syncTarget: "hidden",
    label: "Anexar uma tarefa ou nota",
    attrs: {
      class: "chat-attach-btn",
      title: "Anexar uma tarefa ou nota",
    },
    text: "📎",
  });
  const chipRow = h("div", { class: "chip-row chat-attach-row" });

  function drawResults() {
    clear(results);
    const { tarefas, notas } = filterAttachables(items, search.value);
    const group = (label: string, list: ChatAttachable[]) => {
      if (list.length === 0) return;
      results.append(h("div", { class: "chat-attach-group", text: label }));
      for (const item of list) {
        const pick = h("button", {
          type: "button",
          class: "chat-attach-item",
          text: item.titulo,
        }) as HTMLButtonElement;
        pick.addEventListener("click", () => choose(item));
        results.append(pick);
      }
    };
    group("Tarefas recentes", tarefas);
    group("Notas recentes", notas);
    if (tarefas.length === 0 && notas.length === 0) {
      results.append(
        h("div", { class: "chat-attach-group", text: "Nada encontrado." }),
      );
    }
  }

  function drawChip() {
    clear(chipRow);
    if (!chosen) return;
    const remove = h("button", {
      type: "button",
      class: "chip-remove",
      title: "Tirar o anexo",
      "aria-label": "Tirar o anexo",
      text: "×",
    }) as HTMLButtonElement;
    remove.addEventListener("click", () => {
      chosen = null;
      drawChip();
      onChange();
    });
    const label = `${chosen.tipo === "nota" ? "Nota" : "Tarefa"}: ${chosen.titulo}`;
    const chip = h(
      "div",
      { class: "chip settled" },
      h("span", { text: "📎" }),
      h("span", { text: label }),
      remove,
    );
    chipRow.append(chip);
    if (chosen.cortado) {
      chipRow.append(
        h("span", {
          class: "chip-warn",
          text: `Será cortada em ${ATTACH_LIMIT_CHARS.toLocaleString("pt-BR")} caracteres`,
        }),
      );
    }
  }

  function choose(item: ChatAttachable) {
    chosen = item;
    close();
    drawChip();
    onChange();
  }

  function close() {
    setExpanded(button, false, {
      controls: menu,
      activeClass: "open",
      syncTarget: "hidden",
    });
  }

  async function open() {
    setExpanded(button, true, {
      controls: menu,
      activeClass: "open",
      syncTarget: "hidden",
    });
    search.value = "";
    items = (await Bridge.chatAttachables()) ?? [];
    drawResults();
    search.focus();
    onChange();
  }

  button.addEventListener("click", () => {
    if (menu.hidden) void open();
    else {
      close();
      onChange();
    }
  });
  search.addEventListener("input", drawResults);
  search.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Escape") {
      e.preventDefault();
      close();
      onChange();
    }
    e.stopPropagation();
  });

  return {
    button,
    menu,
    chipRow,
    current: () => (chosen ? { tipo: chosen.tipo, id: chosen.id } : null),
    reset() {
      chosen = null;
      drawChip();
    },
    close,
  };
}
