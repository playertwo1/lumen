// O kanban das conversas (J2.3): a parte pura. A página do Hub (hub/pages/kanban.ts) desenha o que
// estas funções projetam. O estado do cartão e o token de uso único são do Rust
// (src-tauri/src/whatsapp/kanban.rs); aqui só se agrupa, se rotula e se chama o comando, sem DOM.
// O texto das conversas e dos e-mails só passa por aqui para a tela mostrar, sempre como texto,
// nunca como HTML. O e-mail (J3) entra no mesmo quadro: os cartões, a conta pessoal e a limpeza em
// grupos vêm dos comandos `kanban_mail_*` (src-tauri/src/mail/quadro.rs).

import { ask, type AskResult } from "./ask";
import { TasksBridge } from "./bridge";
import { t } from "../i18n/i18n";
import type { OrbitCard } from "./orbit";
import {
  bucketFor,
  dateForShortcut,
  foldPt,
  groupTasks,
  PRIORITY_LABELS,
  type TodoItem,
  todayIsoLocal,
  type UpdateTaskInput,
} from "./tasks";

export type KanbanColumn = "precisa" | "afazer" | "esperando" | "feito" | "nao";

/** A ordem das colunas na tela. */
export const COLUMN_ORDER: KanbanColumn[] = [
  "precisa",
  "afazer",
  "esperando",
  "feito",
  "nao",
];

/** Colunas ativas sempre visíveis acima da dobra. */
export const ACTIVE_COLUMNS: KanbanColumn[] = [
  "precisa",
  "afazer",
  "esperando",
];

/** Colunas terminais recolhidas quando vazias, com alternador compacto na barra superior. */
export const TERMINAL_COLUMNS: KanbanColumn[] = ["feito", "nao"];

export type KanbanSourceFilter =
  | "all"
  | "tarefas"
  | "whatsapp"
  | "email"
  | "orbit"
  | "sessao";

/** Conversa (J2), e-mail (J3), sessão (J11.4), Orbit (J5.2 read-only na Ilha), tarefa e promessa. */
export type KanbanKind =
  | "conversa"
  | "tarefa"
  | "promessa"
  | "email"
  | "sessao"
  | "orbit";

export type KanbanStatus =
  | "ready"
  | "stale"
  | "expired"
  | "pending"
  | "noQuota"
  | "noBrain";

/** Um pedaço do resumo: texto, citação conferida (`[1]`) ou citação não verificada (J2.7). */
export type SummaryPart =
  | { kind: "text"; text: string }
  | { kind: "cite"; number: number }
  | { kind: "unverified" };

/** A mensagem a que uma citação conferida aponta. */
export interface CardSource {
  number: number;
  messageId: string;
  /** Quem escreveu (vazio quando é o dono). */
  from: string;
  fromMe: boolean;
  text: string;
  ts: number;
}

/** O recibo do "Aprovar": hora e id do rascunho na ponte, nunca texto. */
export interface KanbanReceipt {
  ts: number;
  draftId: string;
}

/** Remetente e assunto de um cartão de e-mail. */
export interface MailInfo {
  sender: string;
  subject: string;
}

/** `Card` em src-tauri/src/whatsapp/kanban.rs. */
export interface KanbanCard {
  id: string;
  kind: KanbanKind;
  column: KanbanColumn;
  title: string;
  group: boolean;
  summary: string | null;
  summaryParts: SummaryPart[];
  sources: CardSource[];
  draft: string | null;
  /** Até quando o rascunho do Lumen vale (ms). */
  draftExpiresAt: number | null;
  receipt: KanbanReceipt | null;
  /** Hora (ms) da última mensagem. */
  lastTs: number;
  status: KanbanStatus;
  /** De uso único: o Rust troca por um novo a cada visão do quadro. */
  moveToken: string;
  /** Só nos cartões de e-mail. */
  mail: MailInfo | null;
}

/** `Board` em src-tauri/src/whatsapp/kanban.rs. */
export interface KanbanBoard {
  available: boolean;
  brain: "ok" | "semCota" | "semCerebro";
  /** O dono escolheu a conta de e-mail pessoal (J3.5). */
  mailPersonal?: boolean;
  cards: KanbanCard[];
}

/** `MailAccounts` em src-tauri/src/mail/quadro.rs. */
export interface MailAccounts {
  accounts: string[];
  personal: string | null;
  mailcraft: boolean;
  triaged: boolean;
}

export interface CleanupItem {
  id: string;
  sender: string;
  subject: string;
  date: number;
}

export type CleanupGroupId = "promocoes" | "avisos";

export interface CleanupGroup {
  id: CleanupGroupId;
  /** De uso único: o botão "Arquivar" o devolve. */
  token: string;
  items: CleanupItem[];
}

export interface CleanupView {
  state: "ok" | "semMailCraft" | "semConta" | "semTriagem";
  groups: CleanupGroup[];
  undo: { batch: string; count: number; ts: number } | null;
}

export interface ArchiveResult {
  archived: number;
  error: string | null;
  batch: string | null;
}

export interface UndoResult {
  restored: number;
  failed: number;
  error: string | null;
}

/** Uma sessão aberta pelo `delegar_codigo` (J11.4): título é agente e projeto, nunca o pedido. */
export function isSessionCard(card: KanbanCard): boolean {
  return card.kind === "sessao";
}

export function isMailCard(card: KanbanCard): boolean {
  return card.kind === "email" && card.mail !== null && card.mail !== undefined;
}

export function isOrbitCard(card: KanbanCard): boolean {
  return card.kind === "orbit";
}

/** Origem do cartão do quadro para os filtros da barra superior. */
export function cardSource(
  card: KanbanCard,
): Exclude<KanbanSourceFilter, "all" | "tarefas"> {
  if (isMailCard(card)) return "email";
  if (isSessionCard(card)) return "sessao";
  if (isOrbitCard(card)) return "orbit";
  return "whatsapp";
}

function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

/** Filtra um cartão do quadro (WhatsApp, E-mail ou Sessão) por origem e busca textual local. */
export function matchesKanbanCard(
  card: KanbanCard,
  filter: KanbanSourceFilter,
  query: string,
): boolean {
  if (filter !== "all" && cardSource(card) !== filter) return false;
  const q = normalizeQuery(query);
  if (!q) return true;
  const haystack = [
    card.title,
    card.summary ?? "",
    card.mail?.sender ?? "",
    card.mail?.subject ?? "",
    card.draft ?? "",
  ]
    .join("\n")
    .toLowerCase();
  return haystack.includes(q);
}

/** Filtra um cartão do Orbit por origem e busca textual local (título, cliente, prazo). */
export function matchesOrbitCard(
  card: OrbitCard,
  filter: KanbanSourceFilter,
  query: string,
): boolean {
  if (filter !== "all" && filter !== "orbit") return false;
  const q = normalizeQuery(query);
  if (!q) return true;
  const haystack = [card.title, card.clientName ?? "", card.dueOn ?? ""]
    .join("\n")
    .toLowerCase();
  return haystack.includes(q);
}

/** Filtra uma tarefa local por origem (`all` ou `tarefas`) e busca textual local sem acento. */
export function matchesTodoItem(
  item: TodoItem,
  filter: KanbanSourceFilter,
  query: string,
): boolean {
  if (item.deleted_at) return false;
  if (filter !== "all" && filter !== "tarefas") return false;
  const q = foldPt(query);
  if (!q) return true;
  const haystack = foldPt(
    [
      item.text,
      item.due,
      item.due_date ?? "",
      item.due_time ?? "",
      PRIORITY_LABELS[item.priority] ?? item.priority,
    ].join("\n"),
  );
  return haystack.includes(q);
}

/** Colunas visíveis: ativas sempre aparecem; terminais vazias recolhem por padrão até o clique. */
export function visibleColumns(
  counts: Record<KanbanColumn, number>,
  overrides: ReadonlyMap<KanbanColumn, boolean> = new Map(),
): KanbanColumn[] {
  return COLUMN_ORDER.filter((col) => {
    if (!TERMINAL_COLUMNS.includes(col)) return true;
    const forced = overrides.get(col);
    if (forced !== undefined) return forced;
    return counts[col] > 0;
  });
}

/** Total de itens propostos para limpeza de e-mail (para o contador do botão na barra). */
export function cleanupItemCount(view: CleanupView | null): number {
  if (view?.state !== "ok") return 0;
  return view.groups.reduce((sum, g) => sum + g.items.length, 0);
}

/** O título de um grupo de limpeza: "37 promoções e newsletters: arquivar?". */
export function groupTitle(id: CleanupGroupId, count: number): string {
  return id === "promocoes"
    ? t("{count} promotions and newsletters: archive?", {
        count: String(count),
      })
    : t("{count} automatic notices: archive?", { count: String(count) });
}

/** Os itens que continuam marcados (os que o dono não tirou do grupo). */
export function checkedIds(
  items: CleanupItem[],
  unchecked: ReadonlySet<string>,
): string[] {
  return items.filter((i) => !unchecked.has(i.id)).map((i) => i.id);
}

/** A frase de quando não há grupos nem cartões de e-mail, e por quê. `null` quando está tudo certo. */
export function mailNote(
  view: CleanupView | null,
  personal: boolean,
): string | null {
  if (!view) return null;
  if (view.state === "semMailCraft")
    return t(
      "E-mail on the board and cleanups use connected accounts (Outlook/Gmail) or MailCraft: choose one of them as the active provider.",
    );
  if (!personal || view.state === "semConta")
    return t(
      "Choose your personal e-mail account to bring e-mails to the board.",
    );
  if (view.state === "semTriagem")
    return t(
      "Run the triage on the Mail page so Lumen can bring e-mails and propose cleanups.",
    );
  return null;
}

/** Dia e hora curtos, como o quadro mostra em toda parte. */
export function shortTime(ts: number): string {
  return ts
    ? new Date(ts).toLocaleString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";
}

export function receivedLabel(ts: number, now: number = Date.now()): string {
  if (!ts) return "";
  const date = new Date(ts);
  const sameDay = new Date(now).toDateString() === date.toDateString();
  const time = sameDay
    ? date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
  return t("received {time}", { time });
}

export function columnTitle(column: KanbanColumn): string {
  switch (column) {
    case "precisa":
      return t("Needs you");
    case "afazer":
      return t("Up next");
    case "esperando":
      return t("Waiting on others");
    case "feito":
      return t("Finished");
    case "nao":
      return t("Won’t do");
  }
}

/** Os cartões de cada coluna, na ordem que o Rust mandou (mais recentes primeiro). */
export function groupByColumn(
  cards: KanbanCard[],
): Record<KanbanColumn, KanbanCard[]> {
  const out: Record<KanbanColumn, KanbanCard[]> = {
    precisa: [],
    afazer: [],
    esperando: [],
    feito: [],
    nao: [],
  };
  for (const card of cards) out[card.column]?.push(card);
  return out;
}

/**
 * Mapeia uma tarefa local do Lumen para a coluna correspondente no quadro Kanban:
 * atrasadas e de hoje vão para `precisa`, próximas e sem data para `afazer`, concluídas para `feito`.
 * Assim nenhuma tarefa (futura ou sem data) fica escondida ou some silenciosamente.
 */
export function todoColumnFor(
  item: Pick<TodoItem, "done" | "due_date">,
  todayIso: string,
): KanbanColumn {
  const bucket = bucketFor(item, todayIso);
  switch (bucket) {
    case "done":
      return "feito";
    case "overdue":
    case "today":
      return "precisa";
    case "upcoming":
    case "unscheduled":
      return "afazer";
  }
}

/** Agrupa todas as tarefas locais ativas (não excluídas) nas colunas do quadro Kanban. */
export function groupTodosByColumn(
  items: readonly TodoItem[],
  todayIso: string,
): Record<KanbanColumn, TodoItem[]> {
  const grouped = groupTasks([...items], todayIso);
  return {
    precisa: [...grouped.overdue, ...grouped.today],
    afazer: [...grouped.upcoming, ...grouped.unscheduled],
    esperando: [],
    feito: [...grouped.done],
    nao: [],
  };
}

/** Colunas válidas para tarefas locais do Lumen (sem `esperando` nem `nao`). */
export const TODO_ALLOWED_COLUMNS: readonly KanbanColumn[] = [
  "precisa",
  "afazer",
  "feito",
];

/** Colunas de destino válidas para mover uma tarefa local a partir da coluna atual. */
export function todoMoveTargets(
  item: Pick<TodoItem, "done" | "due_date">,
  todayIso: string,
): KanbanColumn[] {
  const current = todoColumnFor(item, todayIso);
  return TODO_ALLOWED_COLUMNS.filter((c) => c !== current);
}

/** Confere se uma tarefa local pode ser solta ou movida para a coluna de destino. */
export function canDropTodo(
  item: Pick<TodoItem, "done" | "due_date">,
  to: KanbanColumn,
  todayIso: string,
): boolean {
  return todoMoveTargets(item, todayIso).includes(to);
}

/** Plano puro de mutações na `TasksBridge` para mover uma tarefa local entre colunas do quadro. */
export interface TodoColumnTransition {
  taskId: string;
  from: KanbanColumn;
  to: KanbanColumn;
  /** Quando não-nulo, chama `TasksBridge.toggleDone(taskId, toggleDone)`. */
  toggleDone: boolean | null;
  /** Quando não-nulo, chama `TasksBridge.update(update)`. */
  update: UpdateTaskInput | null;
  /** Estado anterior para desfazer o movimento. */
  previous: {
    done: boolean;
    due_date: string | null;
    due_time: string | null;
  };
}

/**
 * Traduz um movimento de tarefa local entre colunas em mutações da `TasksBridge`:
 * - `precisa`: vence hoje (reabre se estava concluída)
 * - `afazer`: vence amanhã (reabre se estava concluída)
 * - `feito`: marca como concluída
 * Movimentos para `esperando`, `nao` ou para a própria coluna retornam `null`.
 */
export function planTodoColumnTransition(
  item: Pick<TodoItem, "id" | "done" | "due_date" | "due_time">,
  to: KanbanColumn,
  now: Date | number = new Date(),
): TodoColumnTransition | null {
  const refDate = typeof now === "number" ? new Date(now) : now;
  const todayIso = todayIsoLocal(refDate);
  if (!canDropTodo(item, to, todayIso)) return null;
  const from = todoColumnFor(item, todayIso);
  const previous = {
    done: item.done,
    due_date: item.due_date,
    due_time: item.due_time,
  };
  if (to === "feito") {
    return {
      taskId: item.id,
      from,
      to,
      toggleDone: true,
      update: null,
      previous,
    };
  }
  const dueDate =
    to === "precisa" ? todayIso : dateForShortcut("tomorrow", refDate);
  return {
    taskId: item.id,
    from,
    to,
    toggleDone: item.done ? false : null,
    update: {
      id: item.id,
      due_date: dueDate,
      clear_snooze: true,
    },
    previous,
  };
}

export type TodoTransitionBridge = Pick<
  typeof TasksBridge,
  "toggleDone" | "update" | "undoComplete"
>;

/** Executa as mutações planejadas de uma transição de tarefa local na `TasksBridge`. */
export async function executeTodoColumnTransition(
  transition: TodoColumnTransition,
  bridge: Pick<TodoTransitionBridge, "toggleDone" | "update"> = TasksBridge,
): Promise<{ spawnedOccurrenceId: string | null }> {
  let spawned: string | null = null;
  if (transition.toggleDone !== null) {
    const out = await bridge.toggleDone(
      transition.taskId,
      transition.toggleDone,
    );
    if (transition.toggleDone) spawned = out?.next_occurrence?.id ?? null;
  }
  if (transition.update) await bridge.update(transition.update);
  return { spawnedOccurrenceId: spawned };
}

/** Desfaz uma transição de tarefa local no quadro restaurando conclusão ou prazo anterior. */
export async function undoTodoColumnTransition(
  target: Pick<TodoColumnTransition, "taskId" | "to" | "previous"> & {
    spawnedOccurrenceId: string | null;
  },
  bridge: TodoTransitionBridge = TasksBridge,
): Promise<void> {
  if (target.to === "feito") {
    await bridge.undoComplete(target.taskId, target.spawnedOccurrenceId);
  } else {
    await bridge.update({
      id: target.taskId,
      due_date: target.previous.due_date,
      due_time: target.previous.due_date ? target.previous.due_time : null,
      clear_snooze: true,
    });
    if (target.previous.done) await bridge.toggleDone(target.taskId, true);
  }
}

/** Quantidade de tarefas ativas (não excluídas e não concluídas). */
export function openTodosCount(items: readonly TodoItem[]): number {
  let count = 0;
  for (const item of items) {
    if (!item.deleted_at && !item.done) count += 1;
  }
  return count;
}

/** Quantidade total de tarefas visíveis (não excluídas, incluindo concluídas). */
export function visibleTodosCount(items: readonly TodoItem[]): number {
  let count = 0;
  for (const item of items) {
    if (!item.deleted_at) count += 1;
  }
  return count;
}

/** Para onde o cartão pode ir: toda coluna, menos a que ele já está. */
export function moveTargets(card: KanbanCard): KanbanColumn[] {
  // Cartões do Orbit no Kanban da Ilha são somente leitura (sem token de escrita).
  if (isOrbitCard(card)) return [];
  // Sessão delegada (J11.4): só em andamento (A fazer), Feito ou Não vou fazer.
  const allowed = isSessionCard(card)
    ? COLUMN_ORDER.filter((c) => c === "afazer" || c === "feito" || c === "nao")
    : COLUMN_ORDER;
  return allowed.filter((c) => c !== card.column);
}

/** O rascunho só aparece quando é da última mensagem (o Rust já o esconde quando não é). */
export function shownDraft(card: KanbanCard): string | null {
  return card.status === "ready" && card.draft ? card.draft : null;
}

/** Quando o cartão não está pronto, a frase que explica por quê. `null` quando está. */
export function statusNote(card: KanbanCard): string | null {
  switch (card.status) {
    case "ready":
      return null;
    case "expired":
      return t(
        "The draft expired (a newer message arrived or 24 hours passed)",
      );
    case "pending":
      return t("Summary on the way");
    case "stale":
      return t(
        "A newer message arrived; the draft stays hidden until the summary is redone",
      );
    case "noQuota":
      return t("No quota: both subscriptions are under 10%");
    case "noBrain":
      return t("No brain: sign in to Claude or ChatGPT/Codex");
  }
}

/** O que a primeira linha do cartão diz quando ainda não há resumo. */
export function summaryLine(card: KanbanCard): string {
  return card.summary?.trim() || statusNote(card) || "";
}

export function lastLabel(ts: number, now: number = Date.now()): string {
  if (!ts) return "";
  const date = new Date(ts);
  const sameDay = new Date(now).toDateString() === date.toDateString();
  const time = sameDay
    ? date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
  return t("last message {time}", { time });
}

/** O que "Aprovar" faz de verdade: cria o rascunho e abre a janela de confirmação; não envia. */
export function approveHint(): string {
  return t(
    "Approve creates a draft and opens the confirmation window; nothing is sent until you confirm there.",
  );
}

/** O tamanho máximo de uma resposta enviada daqui (o Rust confere de novo). */
export const MAX_SEND_CHARS = 2000;

/** "Aprovar" só vale com um rascunho à mostra e um texto que o Rust aceita. */
export function canApprove(card: KanbanCard, text: string): boolean {
  const body = text.trim();
  return (
    shownDraft(card) !== null &&
    body.length > 0 &&
    body.length <= MAX_SEND_CHARS
  );
}

/** O resumo em pedaços; um resumo sem pedaços (de antes das citações) vira um pedaço de texto. */
export function summaryPieces(card: KanbanCard): SummaryPart[] {
  if (card.summaryParts?.length) return card.summaryParts;
  const text = summaryLine(card);
  return text ? [{ kind: "text", text }] : [];
}

/** A mensagem de origem de uma citação conferida, quando ainda está na cópia. */
export function sourceFor(card: KanbanCard, number: number): CardSource | null {
  return card.sources?.find((s) => s.number === number) ?? null;
}

export function receiptLine(receipt: KanbanReceipt): string {
  const time = new Date(receipt.ts).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  return t(
    "Draft created at {time} (id {id}). Waiting for your confirmation in the confirmation window.",
    { time, id: receipt.draftId },
  );
}

export function expiresLabel(ts: number): string {
  const time = new Date(ts).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  return t("draft valid until {time}", { time });
}

export function brainNote(board: KanbanBoard): string | null {
  if (!board.available) {
    // Só e-mail no quadro: o aviso do WhatsApp não vale enquanto há cartões de e-mail.
    return board.cards.length === 0
      ? t(
          "Turn on “Read my personal WhatsApp” in Settings to see your conversations here.",
        )
      : null;
  }
  if (board.brain === "semCota")
    return t("No quota: both subscriptions are under 10%");
  if (board.brain === "semCerebro")
    return t("No brain: sign in to Claude or ChatGPT/Codex");
  return null;
}

// ── Ponte com o Rust ──

export type KanbanResult<T> = AskResult<T>;

export const KanbanBridge = {
  board: () => ask<KanbanBoard>("kanban_board"),
  /** Devolve o quadro já com os tokens novos; em erro a página lê o quadro de novo. */
  move: (card: KanbanCard, to: KanbanColumn) =>
    ask<KanbanBoard>("kanban_move", { id: card.id, token: card.moveToken, to }),
  /** O clique em "Aprovar": o Rust cria o rascunho na ponte e abre o Approval Gate. Nada é enviado daqui. */
  approve: (card: KanbanCard, text: string) =>
    ask<KanbanBoard>("kanban_approve", {
      id: card.id,
      token: card.moveToken,
      text,
    }),
  /** As contas de e-mail que o Lumen conhece e a escolhida como pessoal (J3.5). */
  mailAccounts: () => ask<MailAccounts>("kanban_mail_accounts"),
  /** Escolhe a conta pessoal; `null` tira a escolha (nenhum e-mail entra no quadro). */
  setPersonal: (account: string | null) =>
    ask<void>("kanban_mail_set_personal", { account }),
  /** "Responder": abre o rascunho de resposta do MailCraft. O Lumen não envia nada. */
  reply: (card: KanbanCard) => ask<void>("kanban_mail_reply", { id: card.id }),
  /** Os grupos propostos agora. Só leitura. */
  cleanup: () => ask<CleanupView>("kanban_mail_cleanup"),
  /** O clique em "Arquivar": só os marcados (`ids`); os tirados da lista (`keep`) ficam na Entrada. */
  archive: (group: CleanupGroup, ids: string[], keep: string[]) =>
    ask<ArchiveResult>("kanban_mail_archive", {
      group: group.id,
      token: group.token,
      ids,
      keep,
    }),
  /** O Desfazer do lote: devolve todas as mensagens à Entrada. */
  undo: (batch: string) => ask<UndoResult>("kanban_mail_undo", { batch }),
  /** Retoma a janela do terminal ou abre a pasta vinculada a um cartão de sessão delegada. */
  openSession: (card: KanbanCard) =>
    ask<void>("kanban_open_session", { id: card.id }),
};
