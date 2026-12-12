// Área de transferência: o histórico dos últimos 50 textos e imagens copiados, e "Copiar texto da tela".
// O Rust (src-tauri/src/clipboard/, ocr.rs) guarda e lê; aqui ficam os tipos, os comandos e os textos curtos
// da lista, em português (o Lumen é só pt-BR, D-053.7).

import { call } from "./bridge";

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
}

export interface ClipboardList {
  enabled: boolean;
  items: ClipboardItem[];
}

export const ClipboardBridge = {
  list: () => call<ClipboardList>("clipboard_list"),
  /** Devolve o item à área de transferência (e ele volta ao topo). */
  copy: (id: number) => call<boolean>("clipboard_copy", { id }),
  pin: (id: number, pinned: boolean) =>
    call<boolean>("clipboard_pin", { id, pinned }),
  remove: (id: number) => call<boolean>("clipboard_delete", { id }),
  clear: () => call<void>("clipboard_clear"),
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
  const linhas = item.preview.split(/\r?\n/).filter((l) => l.trim()).length;
  const extra = linhas > 1 ? ` · ${linhas}+ linhas` : "";
  return `${quando} · ${n} ${n === 1 ? "caractere" : "caracteres"}${extra}`;
}
