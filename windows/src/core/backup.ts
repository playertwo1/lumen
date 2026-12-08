// Backup e restauração das configurações (backup.rs): o formato que o Rust devolve e o texto de cada passo.
// Nada de segredo, caminho ou JSON passa por aqui: o Rust abre o seletor de arquivos do sistema, lê e grava.

import { ask, type AskResult } from "./ask";

export type BackupState = "new" | "changes" | "same";

export interface BackupItem {
  name: string;
  label: string;
  state: BackupState;
  /** Quantos ajustes mudam (só com `changes`). */
  changed: number;
}

export interface BackupMade {
  fileName: string;
  labels: string[];
}

export interface BackupPreview {
  createdAt: string;
  version: string;
  note: string | null;
  items: BackupItem[];
}

export interface BackupRestored {
  count: number;
  /** O zip com o que havia antes da restauração. Vazio quando não havia nada a guardar. */
  savedAs: string;
}

/** O que a tela diz que não entra no backup. */
export const NOT_INCLUDED: readonly string[] = [
  "Senhas e chaves não entram; conecte de novo depois (elas ficam no cofre do Windows).",
  "Conversas, mensagens, e-mails, notas, tarefas e históricos também não entram.",
  "Permissões e autorizações (Mochi, agente de PC, ajudantes) e a ligação com o celular ficam como estão neste computador.",
];

export const BackupBridge = {
  criar: (): Promise<AskResult<BackupMade | null>> => ask<BackupMade | null>("backup_criar"),
  abrir: (): Promise<AskResult<BackupPreview | null>> => ask<BackupPreview | null>("backup_abrir"),
  cancelar: (): Promise<AskResult<void>> => ask<void>("backup_cancelar"),
  restaurar: (): Promise<AskResult<BackupRestored>> => ask<BackupRestored>("backup_restaurar"),
  reiniciar: (): Promise<AskResult<void>> => ask<void>("backup_reiniciar"),
};

/** "Configurações gerais: 3 ajustes mudam", "Pasta do Orbit: ainda não existe aqui…", "…: sem mudança". */
export function itemLine(item: BackupItem): string {
  switch (item.state) {
    case "new":
      return `${item.label}: ainda não existe aqui, será criado`;
    case "same":
      return `${item.label}: sem mudança`;
    case "changes":
      return `${item.label}: ${item.changed === 1 ? "1 ajuste muda" : `${item.changed} ajustes mudam`}`;
  }
}

export interface PreviewView {
  header: string;
  lines: string[];
  note: string | null;
  /** Só há o que restaurar quando algum arquivo muda. */
  canRestore: boolean;
}

export function previewView(p: BackupPreview): PreviewView {
  const canRestore = p.items.some((i) => i.state !== "same");
  const when = p.createdAt ? ` de ${p.createdAt}` : "";
  return {
    header: canRestore
      ? `Backup${when} (Lumen ${p.version}). Isto vai mudar:`
      : `Backup${when} (Lumen ${p.version}). Ele é igual ao que você já tem; não há nada a restaurar.`,
    lines: p.items.map(itemLine),
    note: p.note,
    canRestore,
  };
}

export function madeLine(made: BackupMade): string {
  return `Backup salvo em ${made.fileName} (${made.labels.join(", ")}).`;
}

export function restoredLine(r: BackupRestored): string {
  const saved = r.savedAs ? ` O que havia antes ficou guardado em ${r.savedAs}.` : "";
  return `Pronto: ${r.count === 1 ? "1 arquivo restaurado" : `${r.count} arquivos restaurados`}.${saved} Reinicie o Lumen para valer.`;
}
