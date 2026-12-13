// Área de transferência: o histórico dos últimos 50 textos e imagens copiados, e "Copiar texto da tela".
// O Rust (src-tauri/src/clipboard/, ocr.rs) guarda e lê; aqui ficam os tipos, os comandos e os textos curtos
// da lista, em português (o Lumen é só pt-BR, D-053.7).

import { call } from "./bridge";

export type ClipboardKindFilter = "all" | "text" | "image";

export interface ClipboardItem {
  id: number;
  kind: "text" | "image";
  /** O começo de um texto. */
  preview: string;
  /** Quantos caracteres tem o texto inteiro. */
  chars: number;
  /** A miniatura de uma imagem, como endereço `data:`. Vazia para texto. */
  thumb: string;
  width: number;
  height: number;
  pinned: boolean;
  atMs: number;
  /** Trecho ao redor da busca (retornado por `clipboard_search`). */
  snippet?: string;
  /** Total de linhas não vazias do texto inteiro (retornado por `clipboard_search`). */
  lines?: number;
}

export interface ClipboardList {
  enabled: boolean;
  items: ClipboardItem[];
}

export interface ClipboardSearchResult {
  enabled: boolean;
  items: ClipboardItem[];
  totalMatches: number;
  totalItems: number;
  pinnedCount: number;
}

export interface ClipboardItemDetail {
  id: number;
  kind: "text" | "image";
  text: string;
  chars: number;
  lines: number;
  thumb: string;
  width: number;
  height: number;
  pinned: boolean;
  atMs: number;
}

export interface ClipboardPasteOutcome {
  copied: boolean;
  pasted: boolean;
  reason: string;
}

export const ClipboardBridge = {
  list: () => call<ClipboardList>("clipboard_list"),
  search: (opts?: {
    query?: string;
    kind?: ClipboardKindFilter;
    pinnedOnly?: boolean;
  }) =>
    call<ClipboardSearchResult>("clipboard_search", {
      query: opts?.query ?? "",
      kind: opts?.kind ?? "all",
      pinnedOnly: opts?.pinnedOnly ?? false,
    }),
  getItem: (id: number) =>
    call<ClipboardItemDetail | null>("clipboard_get_item", { id }),
  /** Devolve o item à área de transferência (e ele volta ao topo). */
  copy: (id: number) => call<boolean>("clipboard_copy", { id }),
  /** Copia o item com `mark_own`, solta o foco da ilha e cola só na janela anterior validada. */
  paste: (id: number, shift = false) =>
    call<ClipboardPasteOutcome>("clipboard_paste", { id, shift }),
  pin: (id: number, pinned: boolean) =>
    call<boolean>("clipboard_pin", { id, pinned }),
  remove: (id: number) => call<boolean>("clipboard_delete", { id }),
  clear: () => call<void>("clipboard_clear"),
  clearUnpinned: () => call<number>("clipboard_clear_unpinned"),
  setEnabled: (enabled: boolean) =>
    call<boolean>("clipboard_set_enabled", { enabled }),
};

/** "agora", "há 5 min", "há 2 h", "há 3 d". */
export function idade(atMs: number, now = Date.now()): string {
  const secs = Math.max(0, (now - atMs) / 1000);
  if (!Number.isFinite(secs) || secs < 60) return "agora";
  if (secs < 3600) return `há ${Math.floor(secs / 60)} min`;
  if (secs < 86400) return `há ${Math.floor(secs / 3600)} h`;
  return `há ${Math.floor(secs / 86400)} d`;
}

/** A primeira linha com texto, numa linha só (a lista mostra uma linha por item). */
export function umaLinha(texto: string): string {
  const linha =
    texto
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "";
  return linha.replace(/\s+/g, " ");
}

/** A linha de baixo de um item: "há 5 min · 120 caracteres" ou "há 5 min · imagem 800×600". */
export function detalhe(item: ClipboardItem, now = Date.now()): string {
  const quando = idade(item.atMs, now);
  if (item.kind === "image")
    return `${quando} · imagem ${item.width}×${item.height}`;
  const n = item.chars;
  let extra = "";
  if (typeof item.lines === "number") {
    if (item.lines > 1) extra = ` · ${item.lines} linhas`;
  } else {
    const linhas = item.preview.split(/\r?\n/).filter((l) => l.trim()).length;
    if (linhas > 1) extra = ` · ${linhas}+ linhas`;
  }
  return `${quando} · ${n} ${n === 1 ? "caractere" : "caracteres"}${extra}`;
}

export type ClipboardKeyCommand =
  | { kind: "move"; delta: 1 | -1 }
  | { kind: "paste" }
  | { kind: "copy" }
  | { kind: "pin" }
  | { kind: "remove" }
  | { kind: "preview" }
  | { kind: "escape" };

export const CLIPBOARD_FOOTER_HINTS: readonly {
  keys: string;
  label: string;
}[] = [
  { keys: "↑↓", label: "Navegar" },
  { keys: "Enter", label: "Colar" },
  { keys: "Shift+Enter", label: "Copiar" },
  { keys: "Ctrl+P", label: "Fixar" },
];

export const CLIPBOARD_CLOSE_HINT = { keys: "Esc", label: "Fechar" } as const;

export function clipboardKeyCommand(
  e: {
    key: string;
    code?: string;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    metaKey: boolean;
    isComposing?: boolean;
  },
  ctx: {
    inSearch: boolean;
    searchHasText: boolean;
    isNonRowButton: boolean;
    inPreview?: boolean;
  },
): ClipboardKeyCommand | null {
  if (e.isComposing) return null;
  if (e.key === "ArrowDown" && !e.altKey && !e.metaKey) {
    if (ctx.inPreview) return null;
    return { kind: "move", delta: 1 };
  }
  if (e.key === "ArrowUp" && !e.altKey && !e.metaKey) {
    if (ctx.inPreview) return null;
    return { kind: "move", delta: -1 };
  }
  if (e.key === "Enter" && !e.ctrlKey && !e.altKey && !e.metaKey) {
    if (ctx.isNonRowButton) return null;
    return e.shiftKey ? { kind: "copy" } : { kind: "paste" };
  }
  if (
    (e.ctrlKey || e.metaKey) &&
    !e.altKey &&
    !e.shiftKey &&
    e.key.toLowerCase() === "p"
  ) {
    return { kind: "pin" };
  }
  if (e.key === "Delete" && !e.altKey && !e.metaKey) {
    if (ctx.inSearch && ctx.searchHasText && !e.ctrlKey) return null;
    return { kind: "remove" };
  }
  if (
    (e.key === " " || e.code === "Space") &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.metaKey &&
    !ctx.inSearch &&
    !ctx.inPreview
  ) {
    return { kind: "preview" };
  }
  if (e.key === "Escape") {
    return { kind: "escape" };
  }
  return null;
}
