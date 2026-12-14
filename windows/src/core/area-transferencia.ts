// Área de transferência: o histórico dos últimos 50 textos e imagens copiados, e "Copiar texto da tela".
// O Rust (src-tauri/src/clipboard/, ocr.rs) guarda e lê; aqui ficam os tipos, os comandos e os textos curtos
// da lista, em português (o Lumen é só pt-BR, D-053.7).

import { call } from "./bridge";

export type ClipboardKindFilter = "all" | "text" | "image" | "files";

export interface ClipboardItem {
  id: number;
  kind: "text" | "image" | "files";
  /** O começo de um texto. */
  preview: string;
  /** Quantos caracteres tem o texto inteiro. */
  chars: number;
  /** A miniatura de uma imagem, como endereço `data:`. Vazia para texto ou arquivos. */
  thumb: string;
  width: number;
  height: number;
  pinned: boolean;
  atMs: number;
  /** Trecho ao redor da busca (retornado por `clipboard_search`). */
  snippet?: string;
  /** Total de linhas não vazias do texto inteiro (retornado por `clipboard_search`). */
  lines?: number;
  /** Nome amigável do aplicativo de origem (ex.: "Figma", "VS Code"). */
  sourceApp?: string | null;
  /** Identificador normalizado do aplicativo de origem (ex.: "figma", "code"). */
  sourceAppId?: string | null;
  /** Caminhos copiados quando `kind === "files"`. */
  files?: string[];
  /** Se o item está selado em disco (false em sistemas sem DPAPI ou imagens não fixadas). */
  persisted?: boolean;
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
  maxItems?: number;
}

export interface ClipboardItemDetail {
  id: number;
  kind: "text" | "image" | "files";
  text: string;
  chars: number;
  lines: number;
  thumb: string;
  width: number;
  height: number;
  pinned: boolean;
  atMs: number;
  sourceApp?: string | null;
  sourceAppId?: string | null;
  files?: string[];
  persisted?: boolean;
}

export interface ClipboardPrefs {
  enabled: boolean;
  maxItems: number;
  excludedApps: string[];
}

export const CLIPBOARD_KIND_FILES = "files" as const;

export type ClipboardFilterTabId =
  | "all"
  | "text"
  | "image"
  | "files"
  | "pinned";

export const CLIPBOARD_FILTER_TABS: readonly {
  id: ClipboardFilterTabId;
  label: string;
  kind: ClipboardKindFilter;
  pinnedOnly: boolean;
}[] = [
  { id: "all", label: "Todos", kind: "all", pinnedOnly: false },
  { id: "text", label: "Texto", kind: "text", pinnedOnly: false },
  { id: "image", label: "Imagens", kind: "image", pinnedOnly: false },
  { id: "files", label: "Arquivos", kind: "files", pinnedOnly: false },
  { id: "pinned", label: "Fixados", kind: "all", pinnedOnly: true },
];

export const CLIPBOARD_RETENTION_OPTIONS = [50, 100, 200, 500] as const;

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
  /** Carrega a imagem PNG em resolução completa sob demanda (data:image/png;base64,...). */
  getImage: (id: number) => call<string | null>("clipboard_get_image", { id }),
  /** Devolve o item à área de transferência (e ele volta ao topo). */
  copy: (id: number) => call<boolean>("clipboard_copy", { id }),
  /** Copia o item com `mark_own`, solta o foco da ilha e cola só na janela anterior validada. */
  paste: (id: number, shift = false) =>
    call<ClipboardPasteOutcome>("clipboard_paste", { id, shift }),
  pin: (id: number, pinned: boolean) =>
    call<boolean>("clipboard_pin", { id, pinned }),
  remove: (id: number) => call<boolean>("clipboard_delete", { id }),
  /** Restaura o último item removido dentro da janela de 8 segundos. */
  undoDelete: () => call<boolean>("clipboard_undo_delete"),
  clear: () => call<void>("clipboard_clear"),
  clearUnpinned: () => call<number>("clipboard_clear_unpinned"),
  setEnabled: (enabled: boolean) =>
    call<boolean>("clipboard_set_enabled", { enabled }),
  getPrefs: () => call<ClipboardPrefs>("clipboard_get_prefs"),
  setPrefs: (opts: { maxItems?: number; excludedApps?: string[] }) =>
    call<ClipboardPrefs>("clipboard_set_prefs", opts),
};

/** Normaliza um identificador de aplicativo (minúsculas, sem `.exe`). */
export function normalizeAppId(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  return trimmed.endsWith(".exe") ? trimmed.slice(0, -4).trim() : trimmed;
}

/** Nome do arquivo ou pasta a partir de um caminho Windows ou POSIX. */
export function fileBasename(path: string): string {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  return idx >= 0 ? trimmed.slice(idx + 1) || trimmed : trimmed;
}

/** Linha principal de um item de arquivos: "relatorio-q4.pdf (+2 arquivos)". */
export function resumoArquivos(files: readonly string[]): string {
  if (!files || files.length === 0) return "Arquivos";
  const first = fileBasename(files[0]);
  if (files.length === 1) return first;
  const rest = files.length - 1;
  return `${first} (+${rest} ${rest === 1 ? "arquivo" : "arquivos"})`;
}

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

/** A linha de baixo de um item: "há 5 min · VS Code · 120 caracteres", "há 12 min · Figma · imagem 1280×720" ou "há 1 h · Explorer · 3 arquivos". */
export function detalhe(item: ClipboardItem, now = Date.now()): string {
  const parts: string[] = [idade(item.atMs, now)];
  const app = item.sourceApp?.trim();
  if (app) parts.push(app);
  if (item.kind === "image") {
    parts.push(`imagem ${item.width}×${item.height}`);
    return parts.join(" · ");
  }
  if (item.kind === "files") {
    const count = item.files?.length ?? 0;
    parts.push(`${count} ${count === 1 ? "arquivo" : "arquivos"}`);
    return parts.join(" · ");
  }
  const n = item.chars;
  parts.push(`${n} ${n === 1 ? "caractere" : "caracteres"}`);
  if (typeof item.lines === "number") {
    if (item.lines > 1) parts.push(`${item.lines} linhas`);
  } else {
    const linhas = item.preview.split(/\r?\n/).filter((l) => l.trim()).length;
    if (linhas > 1) parts.push(`${linhas}+ linhas`);
  }
  return parts.join(" · ");
}

export type ClipboardKeyCommand =
  | { kind: "move"; delta: 1 | -1 }
  | { kind: "paste" }
  | { kind: "pastePlain" }
  | { kind: "copy" }
  | { kind: "pin" }
  | { kind: "remove" }
  | { kind: "undo" }
  | { kind: "preview" }
  | { kind: "escape" };

export const CLIPBOARD_FOOTER_HINTS: readonly {
  keys: string;
  label: string;
}[] = [
  { keys: "Enter", label: "Colar" },
  { keys: "Ctrl+Shift+Enter", label: "Sem formatação" },
  { keys: "Shift+Enter", label: "Copiar" },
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
  if (
    e.key === "Enter" &&
    (e.ctrlKey || e.metaKey) &&
    e.shiftKey &&
    !e.altKey
  ) {
    if (ctx.isNonRowButton) return null;
    return { kind: "pastePlain" };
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
  if (
    (e.ctrlKey || e.metaKey) &&
    !e.altKey &&
    !e.shiftKey &&
    e.key.toLowerCase() === "z"
  ) {
    if (ctx.inSearch && ctx.searchHasText) return null;
    return { kind: "undo" };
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
