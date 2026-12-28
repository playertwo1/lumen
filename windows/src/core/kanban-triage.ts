// Controlador puro de triagem do quadro (arrastar e soltar, foco por teclado, atalhos e desfazer).
// Compartilhado entre o Hub (hub/pages/kanban.ts) e o painel flutuante (painel/aba-quadro.ts).
// Sem DOM e sem envios: toda ação só altera a coluna local do cartão pelo token de uso único.

import { t } from "../i18n/runtime";
import {
  ACTIVE_COLUMNS,
  canDropTodo,
  columnTitle,
  type KanbanBoard,
  type KanbanCard,
  type KanbanColumn,
  moveTargets,
  type TodoColumnTransition,
} from "./kanban";
import type { TodoItem } from "./tasks";

export const TODO_TRIAGE_PREFIX = "todo:";

/** Converte um id de tarefa local em id de foco/arraste único no quadro de triagem. */
export function todoTriageId(taskId: string): string {
  return `${TODO_TRIAGE_PREFIX}${taskId}`;
}

/** Extrai o id de tarefa local de um id de triagem, ou `null` quando for cartão de conversa. */
export function parseTodoTriageId(
  id: string | null | undefined,
): string | null {
  if (!id?.startsWith(TODO_TRIAGE_PREFIX)) return null;
  return id.slice(TODO_TRIAGE_PREFIX.length) || null;
}

export interface TriageColumnCards {
  column: KanbanColumn;
  cardIds: string[];
}

export type TriageColumnList = readonly TriageColumnCards[];

export type TriageDirection = "down" | "up" | "left" | "right";

export interface PendingCardMoveUndo {
  kind?: "card";
  cardId: string;
  title: string;
  from: KanbanColumn;
  to: KanbanColumn;
  ts: number;
}

export interface PendingTodoMoveUndo {
  kind: "todo";
  taskId: string;
  title: string;
  from: KanbanColumn;
  to: KanbanColumn;
  previous: {
    done: boolean;
    due_date: string | null;
    due_time: string | null;
  };
  spawnedOccurrenceId: string | null;
  ts: number;
}

export type PendingMoveUndo = PendingCardMoveUndo | PendingTodoMoveUndo;

export interface FocusedTriageTodo {
  id: string;
  item: Pick<TodoItem, "done" | "due_date">;
  todayIso: string;
}

export interface TriageShortcutInput {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  editable?: boolean;
  inBoardFocus?: boolean;
  columns: TriageColumnList;
  focusedCard: KanbanCard | null;
  focusedTodo?: FocusedTriageTodo | null;
  hasUndo: boolean;
}

export type TriageShortcutAction =
  | { kind: "focus"; cardId: string }
  | { kind: "move"; cardId: string; to: KanbanColumn }
  | { kind: "undo" }
  | null;

const NUMBER_TO_COLUMN: Record<string, KanbanColumn> = {
  "1": "precisa",
  "2": "afazer",
  "3": "esperando",
  "4": "feito",
  "5": "nao",
};

/** Tempo padrão em que a faixa de Desfazer fica disponível no Hub antes de expirar. */
export const MOVE_UNDO_TTL_MS = 10_000;

/** Retorna `true` quando o alvo do evento é um campo editável onde atalhos de uma tecla devem ser ignorados. */
export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable === true) return true;
  const editableAttr = el.getAttribute?.("contenteditable");
  return editableAttr === "" || editableAttr === "true";
}

/** Confere se um cartão pode ser solto ou movido para a coluna de destino segundo `moveTargets`. */
export function canDropCard(card: KanbanCard, to: KanbanColumn): boolean {
  return moveTargets(card).includes(to);
}

/** Confere se o cartão está numa coluna aberta e pode ser concluído em um clique ("Concluir"). */
export function canQuickComplete(card: KanbanCard): boolean {
  return ACTIVE_COLUMNS.includes(card.column) && canDropCard(card, "feito");
}

function nonEmptyColumns(columns: TriageColumnList): TriageColumnCards[] {
  return columns.filter((col) => col.cardIds.length > 0);
}

/** Calcula o próximo cartão focado na navegação por teclado (j/k, setas). */
export function resolveNextFocus(
  columns: TriageColumnList,
  currentId: string | null,
  direction: TriageDirection,
): string | null {
  const populated = nonEmptyColumns(columns);
  if (populated.length === 0) return null;

  let colIdx = -1;
  let cardIdx = -1;
  if (currentId) {
    for (let i = 0; i < populated.length; i++) {
      const idx = populated[i].cardIds.indexOf(currentId);
      if (idx !== -1) {
        colIdx = i;
        cardIdx = idx;
        break;
      }
    }
  }

  if (colIdx === -1) {
    if (direction === "up" || direction === "left") {
      const lastCol = populated[populated.length - 1];
      return lastCol.cardIds[lastCol.cardIds.length - 1] ?? null;
    }
    return populated[0].cardIds[0] ?? null;
  }

  const currentCol = populated[colIdx];
  if (direction === "down") {
    if (cardIdx + 1 < currentCol.cardIds.length) {
      return currentCol.cardIds[cardIdx + 1];
    }
    if (colIdx + 1 < populated.length) {
      return populated[colIdx + 1].cardIds[0];
    }
    return currentCol.cardIds[cardIdx];
  }

  if (direction === "up") {
    if (cardIdx > 0) {
      return currentCol.cardIds[cardIdx - 1];
    }
    if (colIdx > 0) {
      const prevCol = populated[colIdx - 1];
      return prevCol.cardIds[prevCol.cardIds.length - 1];
    }
    return currentCol.cardIds[cardIdx];
  }

  if (direction === "right") {
    if (colIdx + 1 < populated.length) {
      const nextCol = populated[colIdx + 1];
      return nextCol.cardIds[Math.min(cardIdx, nextCol.cardIds.length - 1)];
    }
    return currentCol.cardIds[cardIdx];
  }

  // direction === "left"
  if (colIdx > 0) {
    const prevCol = populated[colIdx - 1];
    return prevCol.cardIds[Math.min(cardIdx, prevCol.cardIds.length - 1)];
  }
  return currentCol.cardIds[cardIdx];
}

/** Escolhe qual cartão deve receber o foco logo após `movedCardId` sair da coluna atual. */
export function resolveAfterMoveFocus(
  previousColumns: TriageColumnList,
  nextColumns: TriageColumnList,
  movedCardId: string,
): string | null {
  for (const prevCol of previousColumns) {
    const idx = prevCol.cardIds.indexOf(movedCardId);
    if (idx === -1) continue;
    const sameNext = nextColumns.find((c) => c.column === prevCol.column);
    if (sameNext && sameNext.cardIds.length > 0) {
      return sameNext.cardIds[Math.min(idx, sameNext.cardIds.length - 1)];
    }
    break;
  }
  const populated = nonEmptyColumns(nextColumns);
  if (populated.length === 0) return null;
  for (const col of populated) {
    if (col.cardIds.includes(movedCardId)) return movedCardId;
  }
  return populated[0].cardIds[0] ?? null;
}

/** Resolve um atalho de teclado do quadro de triagem (navegação, movimento ou desfazer). */
export function resolveTriageShortcut(
  input: TriageShortcutInput,
): TriageShortcutAction {
  const {
    key,
    ctrlKey = false,
    metaKey = false,
    altKey = false,
    shiftKey = false,
    editable = false,
    inBoardFocus = false,
    columns,
    focusedCard,
    focusedTodo = null,
    hasUndo,
  } = input;

  if (altKey) return null;
  const lower = key.toLowerCase();

  if (ctrlKey || metaKey) {
    if (!editable && !shiftKey && lower === "z" && hasUndo) {
      return { kind: "undo" };
    }
    return null;
  }

  if (editable || !inBoardFocus) return null;

  const currentFocusId = focusedCard?.id ?? focusedTodo?.id ?? null;

  if (lower === "j" || key === "ArrowDown") {
    const next = resolveNextFocus(columns, currentFocusId, "down");
    return next ? { kind: "focus", cardId: next } : null;
  }
  if (lower === "k" || key === "ArrowUp") {
    const next = resolveNextFocus(columns, currentFocusId, "up");
    return next ? { kind: "focus", cardId: next } : null;
  }
  if (key === "ArrowLeft") {
    const next = resolveNextFocus(columns, currentFocusId, "left");
    return next ? { kind: "focus", cardId: next } : null;
  }
  if (key === "ArrowRight") {
    const next = resolveNextFocus(columns, currentFocusId, "right");
    return next ? { kind: "focus", cardId: next } : null;
  }
  if (lower === "z") {
    return hasUndo ? { kind: "undo" } : null;
  }

  if (!focusedCard && !focusedTodo) return null;

  let targetColumn: KanbanColumn | null = null;
  if (key in NUMBER_TO_COLUMN) {
    targetColumn = NUMBER_TO_COLUMN[key];
  } else if (lower === "d") {
    targetColumn = "feito";
  } else if (lower === "x") {
    targetColumn = "nao";
  }

  if (!targetColumn) return null;
  if (focusedCard) {
    if (!canDropCard(focusedCard, targetColumn)) return null;
    return { kind: "move", cardId: focusedCard.id, to: targetColumn };
  }
  if (
    focusedTodo &&
    canDropTodo(focusedTodo.item, targetColumn, focusedTodo.todayIso)
  ) {
    return { kind: "move", cardId: focusedTodo.id, to: targetColumn };
  }
  return null;
}

/** Registra o último movimento bem-sucedido para desfazer em um passo. */
export function recordMoveUndo(
  card: KanbanCard,
  to: KanbanColumn,
  now: number = Date.now(),
): PendingCardMoveUndo {
  return {
    kind: "card",
    cardId: card.id,
    title: card.title,
    from: card.column,
    to,
    ts: now,
  };
}

/** Registra o último movimento de tarefa local para desfazer em um passo (incluindo recorrência). */
export function recordTodoMoveUndo(
  item: Pick<TodoItem, "id" | "text">,
  transition: TodoColumnTransition,
  spawnedOccurrenceId: string | null = null,
  now: number = Date.now(),
): PendingTodoMoveUndo {
  return {
    kind: "todo",
    taskId: item.id,
    title: item.text,
    from: transition.from,
    to: transition.to,
    previous: { ...transition.previous },
    spawnedOccurrenceId,
    ts: now,
  };
}

/**
 * Localiza o cartão atualizado no último `KanbanBoard` (com o `moveToken` renovado pelo Rust)
 * e valida se ele ainda pode voltar para a coluna original.
 */
export function resolveUndoMove(
  undo: PendingMoveUndo | null,
  board: KanbanBoard | null,
): { card: KanbanCard; to: KanbanColumn } | null {
  if (!undo || undo.kind === "todo" || !board) return null;
  const freshCard = board.cards.find((c) => c.id === undo.cardId);
  if (!freshCard) return null;
  if (!canDropCard(freshCard, undo.from)) return null;
  return { card: freshCard, to: undo.from };
}

/** Texto em pt-BR para a faixa de status logo após mover um cartão. */
export function movedBannerText(title: string, to: KanbanColumn): string {
  return t('Moved "{title}" to {column}', {
    title,
    column: columnTitle(to),
  });
}

/** Texto em pt-BR anunciado quando o movimento é desfeito. */
export function undoneBannerText(title: string, to: KanbanColumn): string {
  return t('Restored "{title}" to {column}', {
    title,
    column: columnTitle(to),
  });
}

export interface KanbanTriageController {
  readonly focusedCardId: string | null;
  readonly draggingCardId: string | null;
  readonly overColumn: KanbanColumn | null;
  readonly isDragging: boolean;
  readonly pendingUndo: PendingMoveUndo | null;
  readonly hasPendingRefresh: boolean;
  setFocused(cardId: string | null): void;
  startDrag(cardId: string): void;
  setOverColumn(column: KanbanColumn | null): void;
  endDrag(): { shouldFlushRefresh: boolean };
  /** Retorna `true` se o redesenho pode rodar agora; `false` se ficou pausado por um arraste ativo. */
  requestRefresh(): boolean;
  setUndo(entry: PendingMoveUndo | null): void;
  clearUndo(): void;
  reset(): void;
}

/** Estado compartilhado de foco, arraste, pausa de redesenho e desfazer de um quadro. */
export function createKanbanTriageController(): KanbanTriageController {
  let focusedCardId: string | null = null;
  let draggingCardId: string | null = null;
  let overColumn: KanbanColumn | null = null;
  let pendingUndo: PendingMoveUndo | null = null;
  let pendingRefresh = false;

  return {
    get focusedCardId() {
      return focusedCardId;
    },
    get draggingCardId() {
      return draggingCardId;
    },
    get overColumn() {
      return overColumn;
    },
    get isDragging() {
      return draggingCardId !== null;
    },
    get pendingUndo() {
      return pendingUndo;
    },
    get hasPendingRefresh() {
      return pendingRefresh;
    },
    setFocused(cardId: string | null) {
      focusedCardId = cardId;
    },
    startDrag(cardId: string) {
      draggingCardId = cardId;
      overColumn = null;
    },
    setOverColumn(column: KanbanColumn | null) {
      overColumn = column;
    },
    endDrag() {
      draggingCardId = null;
      overColumn = null;
      const shouldFlushRefresh = pendingRefresh;
      pendingRefresh = false;
      return { shouldFlushRefresh };
    },
    requestRefresh() {
      if (draggingCardId !== null) {
        pendingRefresh = true;
        return false;
      }
      return true;
    },
    setUndo(entry: PendingMoveUndo | null) {
      pendingUndo = entry;
    },
    clearUndo() {
      pendingUndo = null;
    },
    reset() {
      focusedCardId = null;
      draggingCardId = null;
      overColumn = null;
      pendingUndo = null;
      pendingRefresh = false;
    },
  };
}
