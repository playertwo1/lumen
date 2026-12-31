// O kanban das conversas (J2.3): a parte pura. A página do Hub (hub/pages/kanban.ts) desenha o que
// estas funções projetam. O estado do cartão e o token de uso único são do Rust
// (src-tauri/src/whatsapp/kanban.rs); aqui só se agrupa, se rotula e se chama o comando, sem DOM.
// O texto das conversas e dos e-mails só passa por aqui para a tela mostrar, sempre como texto,
// nunca como HTML. O e-mail (J3) entra no mesmo quadro: os cartões, a conta pessoal e a limpeza em
// grupos vêm dos comandos `kanban_mail_*` (src-tauri/src/mail/quadro.rs).

import { t } from "../i18n/runtime";
import type { Proposta } from "./aba-github";
import {
  type GhSectionId,
  githubSections,
  prLink,
  proposalItem,
  repoActionsLink,
} from "./aba-github";
import { type AskResult, ask } from "./ask";
import { TasksBridge } from "./bridge";
import {
  type GitHubPR,
  type GitHubPulse,
  type GitHubRepoCI,
  safeGitHubUrl,
  shortRepo,
} from "./github";
/** Legacy read-only shape kept while Orbit cards are phased out. */
export interface OrbitCard {
  id: string;
  title: string;
  column: "afazer" | "esperando" | "precisa" | "feito" | "nao";
  done: boolean;
  clientName?: string;
  dueOn?: string | null;
  dueTime?: string | null;
  overdue?: boolean;
  moveToken?: string;
  notes?: string;
}

import { matchesSearch } from "./painel";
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
  | "sessao"
  | "github";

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
): Exclude<KanbanSourceFilter, "all" | "tarefas" | "github"> {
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

// ── MC03: projeção do quadro técnico (somente em memória, sem segundo quadro persistente) ──

/** Modo de exibição do quadro no Hub: pessoal (padrão) ou técnico (projeção por projeto). */
export type KanbanViewMode = "pessoal" | "tecnico";

/** Colunas da projeção técnica (MC03 / briefing 4.2). */
export type TechColumn =
  | "backlog"
  | "adiado"
  | "pronto"
  | "executando"
  | "concluido";

/** Ordem das colunas técnicas na tela. */
export const TECH_COLUMN_ORDER: TechColumn[] = [
  "backlog",
  "adiado",
  "pronto",
  "executando",
  "concluido",
];

export const DEFAULT_TECH_WIP_LIMIT = 3;
export const MIN_TECH_WIP_LIMIT = 1;
export const MAX_TECH_WIP_LIMIT = 10;
export const ALL_PROJECTS_FILTER = "__all__";
export const PERSONAL_PROJECT_LABEL = "Pessoal";

const TECH_NUMBER_TO_COLUMN: Record<string, TechColumn> = {
  "1": "backlog",
  "2": "adiado",
  "3": "pronto",
  "4": "executando",
  "5": "concluido",
};

const HUMAN_ONLY_TAGS = new Set(["humano", "human-only", "so-humano"]);
const PROJECT_TAG_PREFIXES = ["proj:", "projeto:", "repo:"] as const;

export function techColumnTitle(column: TechColumn): string {
  switch (column) {
    case "backlog":
      return t("Backlog");
    case "adiado":
      return t("Deferred");
    case "pronto":
      return t("Ready");
    case "executando":
      return t("In progress");
    case "concluido":
      return t("Done");
  }
}

export function clampTechWipLimit(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TECH_WIP_LIMIT;
  return Math.max(
    MIN_TECH_WIP_LIMIT,
    Math.min(MAX_TECH_WIP_LIMIT, Math.round(value)),
  );
}

function normalizedTodoTags(item: Pick<TodoItem, "tags">): string[] {
  if (!Array.isArray(item.tags)) return [];
  return item.tags
    .filter((tag): tag is string => typeof tag === "string")
    .map((tag) => tag.trim().replace(/^#+/, "").toLowerCase())
    .filter(Boolean);
}

function explicitProjectFromTags(item: Pick<TodoItem, "tags">): string | null {
  for (const tag of normalizedTodoTags(item)) {
    for (const prefix of PROJECT_TAG_PREFIXES) {
      if (tag.startsWith(prefix)) {
        const name = tag.slice(prefix.length).trim();
        if (name) return name;
      }
    }
  }
  return null;
}

/**
 * Deriva o projeto de um cartão do quadro pessoal sem criar campo persistente novo.
 * Sessões delegadas costumam trazer `agente · projeto` no título.
 */
export function projectForCard(card: KanbanCard): string {
  if (isSessionCard(card)) {
    const separators = [" · ", " — ", " - ", ": "];
    for (const sep of separators) {
      const idx = card.title.indexOf(sep);
      if (idx !== -1) {
        const after = card.title.slice(idx + sep.length).trim();
        if (after) return after;
      }
    }
    return t("Sessions");
  }
  if (isOrbitCard(card)) return "Orbit";
  if (isMailCard(card)) return t("E-mail");
  return PERSONAL_PROJECT_LABEL;
}

/** Deriva o projeto de uma tarefa local apenas por tags explícitas (`proj:`, `projeto:`, `repo:`). */
export function projectForTodo(item: Pick<TodoItem, "tags">): string {
  return explicitProjectFromTags(item) ?? PERSONAL_PROJECT_LABEL;
}

/** Cartões de conversa, e-mail, promessa e Orbit são sempre exclusivamente humanos. */
export function isHumanOnlyCard(card: KanbanCard): boolean {
  if (isSessionCard(card)) {
    const lower = card.title.toLowerCase();
    return (
      lower.includes("#humano") ||
      lower.includes("#human-only") ||
      lower.includes("[humano]")
    );
  }
  return true;
}

/** Tarefas pessoais sem tag explícita de projeto ou marcadas como humanas são bloqueadas para execução. */
export function isHumanOnlyTodo(item: Pick<TodoItem, "tags">): boolean {
  const tags = normalizedTodoTags(item);
  if (tags.some((tag) => HUMAN_ONLY_TAGS.has(tag))) return true;
  return explicitProjectFromTags(item) === null;
}

export function defaultTechColumnForCard(card: KanbanCard): TechColumn {
  switch (card.column) {
    case "nao":
      return "adiado";
    case "feito":
      return "concluido";
    case "precisa":
      return "pronto";
    case "afazer":
      return isSessionCard(card) ? "executando" : "backlog";
    case "esperando":
      return "backlog";
  }
}

export function defaultTechColumnForTodo(
  item: Pick<TodoItem, "done" | "due_date" | "snoozed_until">,
  todayIso: string,
): TechColumn {
  if (item.done) return "concluido";
  if (item.snoozed_until) return "adiado";
  return todoColumnFor(item, todayIso) === "precisa" ? "pronto" : "backlog";
}

export function defaultTechColumnForOrbitCard(
  card: Pick<OrbitCard, "column" | "done">,
): TechColumn {
  if (card.done) return "concluido";
  switch (card.column) {
    case "nao":
      return "adiado";
    case "feito":
      return "concluido";
    case "precisa":
      return "pronto";
    case "afazer":
    case "esperando":
      return "backlog";
  }
}

/** Projeção somente-leitura de um cartão ou tarefa pessoal no quadro técnico. */
export interface TechCardProjection {
  /** Único ID canônico (mesmo do cartão pessoal ou tarefa local). */
  id: string;
  /** Chave de foco/DOM (`todo:<id>` para tarefas locais, `<id>` para cartões). */
  triageId: string;
  origin: "card" | "todo" | "orbit" | "github";
  source: Exclude<KanbanSourceFilter, "all">;
  title: string;
  project: string;
  /** Coluna original do quadro pessoal (preservada para reversão). */
  originalColumn: KanbanColumn;
  /** Coluna atual na projeção técnica. */
  techColumn: TechColumn;
  deferred: boolean;
  humanOnly: boolean;
  executionBlocked: boolean;
  blockReason: string | null;
  canReopen: boolean;
  /** Ordem original antes da projeção. */
  originalIndex: number;
  /** Item somente leitura (ex.: triagem local do GitHub). */
  readOnly?: boolean;
  /** Link externo validado por `safeGitHubUrl` (quando aplicável). */
  externalUrl?: string | null;
  /** Seção de origem na triagem do GitHub (`myPRs`, `toReview`, `mainCI`, `proposals`). */
  githubSection?: GhSectionId;
  /** Resumo textual curto somente leitura para inspeção no cartão. */
  summaryText?: string | null;
  /** MC04: quem detém a reserva atômica (quando há registro técnico). */
  holderId?: string | null;
  /** MC07: origem da reserva (`manual` ou `mcp`). */
  holderOrigin?: string | null;
  /** MC07: validade da lease MCP em ms (ausente/nulo em reserva manual). */
  holderExpiresAt?: number | null;
  /** MC07: geração monotônica da reserva. */
  holderGeneration?: number | null;
  /** MC07: última nota curta enviada pelo agente externo. */
  agentNote?: string | null;
  /** MC04: versão CAS da tarefa no arquivo técnico. */
  mcVersion?: number | null;
  /** MC04: estado persistido no contrato técnico. */
  mcState?: McEstadoTarefa | null;
  /** MC06: sinais independentes de aceite técnico. */
  mcEvidencias?: McEvidenciasTecnicas | null;
  /** MC06: resultado do gate de conclusão avaliado pelo Rust. */
  mcGate?: McResultadoGate | null;
  card?: KanbanCard;
  todo?: TodoItem;
  orbitCard?: OrbitCard;
}

export interface ProjectTechnicalBoardInput {
  cards: readonly KanbanCard[];
  orbitCards?: readonly OrbitCard[];
  todos: readonly TodoItem[];
  todayIso: string;
  overrides?: ReadonlyMap<string, TechColumn>;
  sourceFilter?: KanbanSourceFilter;
  searchQuery?: string;
  projectFilter?: string;
  /** Estado local já carregado do GitHub (sem nova leitura de rede). */
  githubPulse?: GitHubPulse | null;
  /** Propostas locais dos ajudantes de repositório (sem nova leitura de rede). */
  githubProposals?: readonly Proposta[];
}

function techColumnForGitHubPr(
  pr: GitHubPR,
  section: "myPRs" | "toReview",
): TechColumn {
  if (section === "toReview") return "pronto";
  if (pr.ci === "failure" || pr.review === "changesRequested") return "pronto";
  return "backlog";
}

function techColumnForGitHubRepoCi(repo: GitHubRepoCI): TechColumn {
  if (repo.ci === "failure") return "pronto";
  if (repo.ci === "success") return "concluido";
  return "backlog";
}

function techColumnForProposal(p: Proposta): TechColumn {
  if (p.estado === "awaiting") return "pronto";
  if (p.estado === "confirmed") return "concluido";
  if (p.estado === "denied" || p.estado === "expired") return "adiado";
  return "backlog";
}

function originalColumnForTech(column: TechColumn): KanbanColumn {
  switch (column) {
    case "pronto":
      return "precisa";
    case "concluido":
      return "feito";
    case "adiado":
      return "nao";
    default:
      return "afazer";
  }
}

function proposalGitHubUrl(p: Proposta): string | null {
  if (p.recibo?.link) {
    const receiptLink = safeGitHubUrl(p.recibo.link);
    if (receiptLink) return receiptLink;
  }
  const cleanRepo = p.repo.trim();
  if (!cleanRepo) return null;
  if (p.numero > 0) {
    const kind = p.acaoId === "comentar_issue" ? "issues" : "pull";
    return safeGitHubUrl(`https://github.com/${cleanRepo}/${kind}/${p.numero}`);
  }
  return safeGitHubUrl(`https://github.com/${cleanRepo}`);
}

function buildBlockState(
  deferred: boolean,
  humanOnly: boolean,
): { executionBlocked: boolean; blockReason: string | null } {
  if (deferred) {
    return {
      executionBlocked: true,
      blockReason: t("Deferred: blocked from automatic execution"),
    };
  }
  if (humanOnly) {
    return {
      executionBlocked: true,
      blockReason: t("Human only: blocked from automatic execution"),
    };
  }
  return { executionBlocked: false, blockReason: null };
}

function isOrbitCanonicalLocked(
  item: Pick<TechCardProjection, "origin" | "orbitCard" | "card">,
): boolean {
  if (item.origin === "orbit" && item.orbitCard) {
    return (
      item.orbitCard.done ||
      item.orbitCard.column === "feito" ||
      item.orbitCard.column === "nao"
    );
  }
  if (item.origin === "card" && item.card && isOrbitCard(item.card)) {
    return item.card.column === "feito" || item.card.column === "nao";
  }
  return false;
}

/**
 * Projeta os mesmos cartões, pendências do Orbit e tarefas do quadro pessoal no quadro técnico por projeto.
 * Não cria IDs novos, não grava em disco e não altera os objetos originais.
 */
export function projectTechnicalBoard(
  input: ProjectTechnicalBoardInput,
): TechCardProjection[] {
  const {
    cards,
    orbitCards = [],
    todos,
    todayIso,
    overrides = new Map<string, TechColumn>(),
    sourceFilter = "all",
    searchQuery = "",
    projectFilter = ALL_PROJECTS_FILTER,
    githubPulse = null,
    githubProposals = [],
  } = input;
  const out: TechCardProjection[] = [];
  const seenIds = new Set<string>();
  let idx = 0;

  for (const item of todos) {
    if (!matchesTodoItem(item, sourceFilter, searchQuery)) continue;
    const project = projectForTodo(item);
    if (projectFilter !== ALL_PROJECTS_FILTER && project !== projectFilter) {
      continue;
    }
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    const defaultColumn = defaultTechColumnForTodo(item, todayIso);
    const canonicalTerminalOrDeferred =
      item.done || Boolean(item.snoozed_until);
    const techColumn = canonicalTerminalOrDeferred
      ? defaultColumn
      : (overrides.get(item.id) ?? defaultColumn);
    const originalColumn = todoColumnFor(item, todayIso);
    const deferred =
      techColumn === "adiado" ||
      originalColumn === "nao" ||
      Boolean(item.snoozed_until);
    const humanOnly = isHumanOnlyTodo(item);
    const { executionBlocked, blockReason } = buildBlockState(
      deferred,
      humanOnly,
    );
    out.push({
      id: item.id,
      triageId: `todo:${item.id}`,
      origin: "todo",
      source: "tarefas",
      title: item.text,
      project,
      originalColumn,
      techColumn,
      deferred,
      humanOnly,
      executionBlocked,
      blockReason,
      canReopen: techColumn === "concluido",
      originalIndex: idx++,
      todo: item,
    });
  }

  for (const card of cards) {
    if (!matchesKanbanCard(card, sourceFilter, searchQuery)) continue;
    const project = projectForCard(card);
    if (projectFilter !== ALL_PROJECTS_FILTER && project !== projectFilter) {
      continue;
    }
    if (seenIds.has(card.id)) continue;
    seenIds.add(card.id);
    const defaultColumn = defaultTechColumnForCard(card);
    const canonicalTerminalOrDeferred =
      card.column === "feito" || card.column === "nao";
    const techColumn = canonicalTerminalOrDeferred
      ? defaultColumn
      : (overrides.get(card.id) ?? defaultColumn);
    const deferred = techColumn === "adiado" || card.column === "nao";
    const humanOnly = isHumanOnlyCard(card);
    const { executionBlocked, blockReason } = buildBlockState(
      deferred,
      humanOnly,
    );
    out.push({
      id: card.id,
      triageId: card.id,
      origin: "card",
      source: cardSource(card),
      title: card.mail?.sender
        ? `${card.mail.sender} · ${card.mail.subject}`
        : card.title,
      project,
      originalColumn: card.column,
      techColumn,
      deferred,
      humanOnly,
      executionBlocked,
      blockReason,
      canReopen:
        techColumn === "concluido" &&
        !(isOrbitCard(card) && canonicalTerminalOrDeferred),
      originalIndex: idx++,
      summaryText: card.summary ?? null,
      card,
    });
  }

  for (const orbitCard of orbitCards) {
    if (!matchesOrbitCard(orbitCard, sourceFilter, searchQuery)) continue;
    const project = "Orbit";
    if (projectFilter !== ALL_PROJECTS_FILTER && project !== projectFilter) {
      continue;
    }
    if (seenIds.has(orbitCard.id)) continue;
    seenIds.add(orbitCard.id);
    const defaultColumn = defaultTechColumnForOrbitCard(orbitCard);
    const canonicalTerminalOrDeferred =
      orbitCard.done ||
      orbitCard.column === "feito" ||
      orbitCard.column === "nao";
    const techColumn = canonicalTerminalOrDeferred
      ? defaultColumn
      : (overrides.get(orbitCard.id) ?? defaultColumn);
    const deferred = techColumn === "adiado" || orbitCard.column === "nao";
    const humanOnly = true;
    const { executionBlocked, blockReason } = buildBlockState(
      deferred,
      humanOnly,
    );
    out.push({
      id: orbitCard.id,
      triageId: orbitCard.id,
      origin: "orbit",
      source: "orbit",
      title: orbitCard.title,
      project,
      originalColumn: orbitCard.column,
      techColumn,
      deferred,
      humanOnly,
      executionBlocked,
      blockReason,
      canReopen: !canonicalTerminalOrDeferred && techColumn === "concluido",
      originalIndex: idx++,
      orbitCard,
    });
  }

  if (
    (sourceFilter === "all" || sourceFilter === "github") &&
    (githubPulse || githubProposals.length > 0)
  ) {
    const sections = githubPulse
      ? githubSections(githubPulse, githubProposals)
      : [
          {
            id: "proposals" as const,
            title: t("Helper proposals"),
            items: githubProposals.map(proposalItem),
          },
        ];
    const myPrByKey = new Map(
      (githubPulse?.myPRs ?? []).map((pr) => [`pr:${pr.id}`, pr]),
    );
    const reviewPrByKey = new Map(
      (githubPulse?.toReview ?? []).map((pr) => [`pr:${pr.id}`, pr]),
    );
    const repoCiByKey = new Map(
      (githubPulse?.mainCI ?? []).map((repo) => [`repo:${repo.repo}`, repo]),
    );
    const proposalByKey = new Map(
      githubProposals.map((p) => [`prop:${p.id}`, p]),
    );
    const seenGitHubIds = new Set<string>();
    const readOnlyReason = t("GitHub triage item: read-only");

    // Processa `toReview` antes de `myPRs` para priorizar triagem de revisão quando o PR aparece nos dois.
    const orderedSections = [
      ...sections.filter((s) => s.id === "toReview"),
      ...sections.filter((s) => s.id !== "toReview"),
    ];

    for (const section of orderedSections) {
      for (const ghItem of section.items) {
        if (seenGitHubIds.has(ghItem.key)) continue;
        let project = "GitHub";
        let techColumn: TechColumn = "backlog";
        let externalUrl: string | null = null;
        if (section.id === "myPRs" || section.id === "toReview") {
          const pr =
            section.id === "toReview"
              ? reviewPrByKey.get(ghItem.key)
              : myPrByKey.get(ghItem.key);
          if (!pr) continue;
          project = shortRepo(pr.repo);
          techColumn = techColumnForGitHubPr(pr, section.id);
          externalUrl = prLink(pr);
        } else if (section.id === "mainCI") {
          const repo = repoCiByKey.get(ghItem.key);
          if (!repo) continue;
          project = shortRepo(repo.repo);
          techColumn = techColumnForGitHubRepoCi(repo);
          externalUrl = repoActionsLink(repo);
        } else {
          const prop = proposalByKey.get(ghItem.key);
          if (!prop) continue;
          project = shortRepo(prop.repo);
          techColumn = techColumnForProposal(prop);
          externalUrl = proposalGitHubUrl(prop);
        }

        if (
          projectFilter !== ALL_PROJECTS_FILTER &&
          project !== projectFilter
        ) {
          continue;
        }
        const summaryParts = [
          section.title,
          ghItem.sub,
          ...ghItem.chips.map((c) => c.text),
        ].filter(Boolean);
        if (
          searchQuery.trim() &&
          !matchesSearch(searchQuery, [ghItem.title, project, ...summaryParts])
        ) {
          continue;
        }
        seenGitHubIds.add(ghItem.key);
        out.push({
          id: ghItem.key,
          triageId: ghItem.key,
          origin: "github",
          source: "github",
          title: ghItem.title,
          project,
          originalColumn: originalColumnForTech(techColumn),
          techColumn,
          deferred: techColumn === "adiado",
          humanOnly: true,
          executionBlocked: true,
          blockReason: readOnlyReason,
          canReopen: false,
          originalIndex: idx++,
          readOnly: true,
          externalUrl,
          githubSection: section.id,
          summaryText: summaryParts.join(" · "),
        });
      }
    }
  }

  return out;
}

export interface TechnicalBoardSnapshotInput
  extends ProjectTechnicalBoardInput {
  wipLimit: number;
  mcVisao?: McVisao | null;
}

export interface TechnicalBoardSnapshot {
  /** Projeção completa sem filtros de origem, busca ou projeto (já com MC aplicado). */
  allItems: TechCardProjection[];
  /** Itens visíveis após filtros de origem, busca e projeto. */
  items: TechCardProjection[];
  /** Itens visíveis agrupados por coluna técnica. */
  groups: Record<TechColumn, TechCardProjection[]>;
  /** Projetos disponíveis após filtros de origem e busca. */
  projects: string[];
  /** Filtro de projeto efetivamente aplicado. */
  activeProjectFilter: string;
  /** Contagem global (sem filtros) de itens em `executando`. */
  globalExecutingCount: number;
  /** Status global de WIP derivado da projeção sem filtros. */
  globalWip: TechWipStatus;
  /** Verdadeiro quando há filtro ativo de origem, busca ou projeto. */
  hasActiveFilter: boolean;
}

function matchesProjectedTechItem(
  item: TechCardProjection,
  sourceFilter: KanbanSourceFilter,
  searchQuery: string,
): boolean {
  if (item.origin === "todo" && item.todo) {
    return matchesTodoItem(item.todo, sourceFilter, searchQuery);
  }
  if (item.origin === "orbit" && item.orbitCard) {
    return matchesOrbitCard(item.orbitCard, sourceFilter, searchQuery);
  }
  if (item.origin === "card" && item.card) {
    return matchesKanbanCard(item.card, sourceFilter, searchQuery);
  }
  if (item.origin === "github") {
    if (sourceFilter !== "all" && sourceFilter !== "github") return false;
    return matchesSearch(searchQuery, [
      item.title,
      item.project,
      item.summaryText,
    ]);
  }
  return sourceFilter === "all" && searchQuery.trim() === "";
}

/**
 * Monta um snapshot único do quadro técnico: primeiro projeta toda a união de
 * cartões, Orbit e tarefas sem filtros para calcular o WIP global, e só depois
 * aplica filtros de origem, busca e projeto.
 */
export function buildTechnicalBoardSnapshot(
  input: TechnicalBoardSnapshotInput,
): TechnicalBoardSnapshot {
  const {
    cards,
    orbitCards = [],
    todos,
    todayIso,
    overrides = new Map<string, TechColumn>(),
    sourceFilter = "all",
    searchQuery = "",
    projectFilter = ALL_PROJECTS_FILTER,
    githubPulse = null,
    githubProposals = [],
    wipLimit,
    mcVisao = null,
  } = input;

  const allItems = applyMcSnapshot(
    projectTechnicalBoard({
      cards,
      orbitCards,
      todos,
      todayIso,
      overrides,
      sourceFilter: "all",
      searchQuery: "",
      projectFilter: ALL_PROJECTS_FILTER,
      githubPulse,
      githubProposals,
    }),
    mcVisao,
    overrides,
  );

  const globalExecutingCount = allItems.filter(
    (item) => item.techColumn === "executando",
  ).length;
  const globalWip = techWipStatus(globalExecutingCount, wipLimit);

  const sourceSearchItems =
    sourceFilter === "all" && searchQuery.trim() === ""
      ? allItems
      : allItems.filter((item) =>
          matchesProjectedTechItem(item, sourceFilter, searchQuery),
        );

  const projects = collectTechProjects(sourceSearchItems);
  const activeProjectFilter =
    projectFilter === ALL_PROJECTS_FILTER || projects.includes(projectFilter)
      ? projectFilter
      : ALL_PROJECTS_FILTER;
  const items =
    activeProjectFilter === ALL_PROJECTS_FILTER
      ? sourceSearchItems
      : sourceSearchItems.filter(
          (item) => item.project === activeProjectFilter,
        );
  const groups = groupTechByColumn(items);
  const hasActiveFilter =
    sourceFilter !== "all" ||
    searchQuery.trim().length > 0 ||
    activeProjectFilter !== ALL_PROJECTS_FILTER;

  return {
    allItems,
    items,
    groups,
    projects,
    activeProjectFilter,
    globalExecutingCount,
    globalWip,
    hasActiveFilter,
  };
}

/** Lista ordenada de projetos encontrados na projeção (`Pessoal` por último). */
export function collectTechProjects(
  items: readonly TechCardProjection[],
): string[] {
  const seen = new Set<string>();
  for (const item of items) seen.add(item.project);
  return [...seen].sort((a, b) => {
    if (a === PERSONAL_PROJECT_LABEL && b !== PERSONAL_PROJECT_LABEL) return 1;
    if (b === PERSONAL_PROJECT_LABEL && a !== PERSONAL_PROJECT_LABEL) return -1;
    return a.localeCompare(b, "pt-BR");
  });
}

export function groupTechByColumn(
  items: readonly TechCardProjection[],
): Record<TechColumn, TechCardProjection[]> {
  const out: Record<TechColumn, TechCardProjection[]> = {
    backlog: [],
    adiado: [],
    pronto: [],
    executando: [],
    concluido: [],
  };
  for (const item of items) out[item.techColumn].push(item);
  return out;
}

export interface TechWipStatus {
  count: number;
  limit: number;
  exceeded: boolean;
  remaining: number;
}

export function techWipStatus(
  executingCount: number,
  limit: number,
): TechWipStatus {
  const safeLimit = clampTechWipLimit(limit);
  return {
    count: executingCount,
    limit: safeLimit,
    exceeded: executingCount > safeLimit,
    remaining: Math.max(0, safeLimit - executingCount),
  };
}

export function techMoveTargets(item: TechCardProjection): TechColumn[] {
  if (item.readOnly || isOrbitCanonicalLocked(item)) return [];
  return TECH_COLUMN_ORDER.filter((col) => col !== item.techColumn);
}

export function reopenTargetForTechItem(item: TechCardProjection): TechColumn {
  if (item.originalColumn === "nao" || item.todo?.snoozed_until) {
    return "backlog";
  }
  return "pronto";
}

export type TechMoveValidation = { ok: true } | { ok: false; reason: string };

/** Valida se um item pode mudar de coluna técnica respeitando bloqueios e limite WIP. */
export function canMoveTechItem(
  item: TechCardProjection,
  to: TechColumn,
  executingCount: number,
  wipLimit: number,
): TechMoveValidation {
  if (item.readOnly) {
    return { ok: false, reason: t("GitHub triage items are read-only.") };
  }
  if (isOrbitCanonicalLocked(item)) {
    return {
      ok: false,
      reason: t(
        "Orbit items already completed or deferred cannot be moved here.",
      ),
    };
  }
  if (item.techColumn === to) {
    return { ok: false, reason: t("The card is already in this column.") };
  }
  if (to === "executando") {
    if (item.executionBlocked) {
      return {
        ok: false,
        reason:
          item.blockReason ??
          t("This item is blocked from automatic execution."),
      };
    }
    const safeLimit = clampTechWipLimit(wipLimit);
    if (executingCount >= safeLimit) {
      return {
        ok: false,
        reason: t(
          "WIP limit reached ({limit}). Move or finish an item first.",
          { limit: String(safeLimit) },
        ),
      };
    }
  }
  if (to === "concluido" && item.mcVersion != null) {
    if (!item.mcGate?.pode_concluir) {
      const first = item.mcGate?.pendencias?.[0];
      return {
        ok: false,
        reason: first
          ? t("Completion blocked by technical gate: {reason}", {
              reason: first.motivo,
            })
          : t("Completion blocked by technical gate."),
      };
    }
  }
  return { ok: true };
}

export type TechShortcutAction =
  | { kind: "focus"; cardId: string }
  | { kind: "move"; cardId: string; to: TechColumn }
  | { kind: "reopen"; cardId: string; to: TechColumn }
  | null;

export interface TechShortcutInput {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  editable?: boolean;
  inBoardFocus?: boolean;
  columns: readonly { column: TechColumn; cardIds: string[] }[];
  focusedItem: TechCardProjection | null;
}

export type KanbanFocusDirection = "down" | "up" | "left" | "right";

/** Mapeia teclas de navegação 2D (j/k e setas) para a direção de foco no quadro. */
export function resolveFocusDirection(
  key: string,
): KanbanFocusDirection | null {
  const lower = key.toLowerCase();
  if (lower === "j" || key === "ArrowDown") return "down";
  if (lower === "k" || key === "ArrowUp") return "up";
  if (key === "ArrowLeft") return "left";
  if (key === "ArrowRight") return "right";
  return null;
}

/** Calcula o próximo cartão focado na navegação 2D por teclado (j/k, setas). */
export function resolveNextFocus(
  columns: readonly { cardIds: readonly string[] }[],
  currentId: string | null,
  direction: KanbanFocusDirection,
): string | null {
  const populated = columns.filter((col) => col.cardIds.length > 0);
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
      const last = populated[populated.length - 1];
      return last.cardIds[last.cardIds.length - 1] ?? null;
    }
    return populated[0].cardIds[0] ?? null;
  }
  const current = populated[colIdx];
  if (direction === "down") {
    if (cardIdx + 1 < current.cardIds.length)
      return current.cardIds[cardIdx + 1];
    if (colIdx + 1 < populated.length) return populated[colIdx + 1].cardIds[0];
    return current.cardIds[cardIdx];
  }
  if (direction === "up") {
    if (cardIdx > 0) return current.cardIds[cardIdx - 1];
    if (colIdx > 0) {
      const prev = populated[colIdx - 1];
      return prev.cardIds[prev.cardIds.length - 1];
    }
    return current.cardIds[cardIdx];
  }
  if (direction === "right") {
    if (colIdx + 1 < populated.length) {
      const next = populated[colIdx + 1];
      return next.cardIds[Math.min(cardIdx, next.cardIds.length - 1)];
    }
    return current.cardIds[cardIdx];
  }
  if (colIdx > 0) {
    const prev = populated[colIdx - 1];
    return prev.cardIds[Math.min(cardIdx, prev.cardIds.length - 1)];
  }
  return current.cardIds[cardIdx];
}

/** Resolve atalhos de teclado da projeção técnica (j/k/setas, 1–5, d, r). */
export function resolveTechShortcut(
  input: TechShortcutInput,
): TechShortcutAction {
  const {
    key,
    ctrlKey = false,
    metaKey = false,
    altKey = false,
    editable = false,
    inBoardFocus = false,
    columns,
    focusedItem,
  } = input;
  if (ctrlKey || metaKey || altKey || editable || !inBoardFocus) return null;
  const lower = key.toLowerCase();
  const currentId = focusedItem?.triageId ?? null;

  const direction = resolveFocusDirection(key);
  if (direction) {
    const next = resolveNextFocus(columns, currentId, direction);
    return next ? { kind: "focus", cardId: next } : null;
  }
  if (!focusedItem) return null;
  if (lower === "r" && focusedItem.canReopen) {
    return {
      kind: "reopen",
      cardId: focusedItem.triageId,
      to: reopenTargetForTechItem(focusedItem),
    };
  }
  if (lower === "d" && focusedItem.techColumn !== "concluido") {
    return { kind: "move", cardId: focusedItem.triageId, to: "concluido" };
  }
  if (key in TECH_NUMBER_TO_COLUMN) {
    const to = TECH_NUMBER_TO_COLUMN[key];
    return { kind: "move", cardId: focusedItem.triageId, to };
  }
  return null;
}

// ── MC04: contrato técnico (schema v1), dependências e reserva atômica ──

export type McTipoTarefa =
  | "pesquisa"
  | "docs"
  | "bug"
  | "feature"
  | "release"
  | "validacao";

export type McEstadoTarefa =
  | "backlog"
  | "adiado"
  | "pronto"
  | "bloqueado"
  | "executando"
  | "revisao"
  | "concluido"
  | "cancelado";

export type McAgente = "claude" | "codex" | "antigravity";

export interface McCriterioAceite {
  id: string;
  texto: string;
  exigido: boolean;
}

export interface McDependencia {
  task_id: string;
  modo: "concluido" | "dispensado";
  motivo_dispensa?: string | null;
}

export interface McReserva {
  titular_id: string;
  origem: string;
  reservado_em: number;
  version_reserva: number;
  expira_em?: number | null;
  geracao?: number;
}

export interface McProjetoRegra {
  repo: string;
  pasta_local?: string | null;
  base_branch?: string | null;
  agentes_permitidos: McAgente[];
  wip_limit: number;
  restricoes: string[];
  mcp_habilitado?: boolean;
  fila_habilitada?: boolean;
  fila_pausada?: boolean;
  fila_limite?: number | null;
  agente_preferido?: McAgente | null;
}

export type McSessaoEstado = "nenhuma" | "aberta" | "encerrada" | "incerta";
export type McRevisaoEstado = "pendente" | "revisado";
export type McTestesLocaisEstado = "pendente" | "passou" | "falhou";

export interface McPrRef {
  repo: string;
  number: number;
  estado: "aberta" | "rascunho" | "fechada" | "integrada";
  head_sha?: string | null;
  url: string;
  lido_em: number;
}

export interface McCiEvidencia {
  estado: "pendente" | "verde" | "vermelho" | "desconhecido" | "nenhum";
  head_sha?: string | null;
  lido_em: number;
}

export interface McAceiteHumano {
  aprovado_em: number;
  motivo: string;
  head_sha?: string | null;
}

export interface McEvidenciasTecnicas {
  sessao_estado: McSessaoEstado;
  pr_ref?: McPrRef | null;
  ci_estado?: McCiEvidencia | null;
  revisao_estado: McRevisaoEstado;
  testes_locais: McTestesLocaisEstado;
  aceite_humano?: McAceiteHumano | null;
  release_validada: boolean;
  teste_real_validado: boolean;
}

export interface McPendenciaGate {
  codigo: string;
  motivo: string;
  proxima_acao: string;
}

export interface McResultadoGate {
  pode_concluir: boolean;
  pendencias: McPendenciaGate[];
  nao_bloqueantes: McPendenciaGate[];
}

export interface McTarefaTecnica {
  task_id: string;
  project_repo: string;
  tipo: McTipoTarefa;
  estado: McEstadoTarefa;
  human_only: boolean;
  objective: string;
  scope_in: string[];
  scope_out: string[];
  versao_criterio: number;
  criterios_aceite: McCriterioAceite[];
  dependencias: McDependencia[];
  reserva?: McReserva | null;
  geracao_reserva_atual?: number;
  motivo_bloqueio?: string | null;
  nota_progresso_mcp?: string | null;
  evidencias?: McEvidenciasTecnicas;
  version: number;
  created_at: number;
  updated_at: number;
}

export interface McVisao {
  schema_version: number;
  updated_at: number;
  corrompido: boolean;
  delegacoes_corrompidas?: boolean;
  pausa_global: boolean;
  projetos: McProjetoRegra[];
  tarefas: McTarefaTecnica[];
  bloqueios: Record<string, string>;
  gates?: Record<string, McResultadoGate>;
}

/**
 * Sobrepõe o contrato técnico MC04 (titular da reserva, versão CAS e motivo de bloqueio)
 * sobre a projeção MC03 em memória. Se `visao` for nula (reversão ou recurso ausente),
 * preserva todos os cartões originais sem perda.
 */
export function applyMcSnapshot(
  items: readonly TechCardProjection[],
  visao: McVisao | null | undefined,
  overrides?: ReadonlyMap<string, TechColumn>,
): TechCardProjection[] {
  if (!visao || !Array.isArray(visao.tarefas)) return [...items];
  const byId = new Map<string, McTarefaTecnica>();
  for (const tarefa of visao.tarefas) {
    byId.set(tarefa.task_id, tarefa);
  }
  const bloqueios = visao.bloqueios ?? {};
  return items.map((item) => {
    const tarefa = byId.get(item.id);
    if (!tarefa) return item;
    const mcBlock = bloqueios[tarefa.task_id] ?? tarefa.motivo_bloqueio ?? null;
    const executionBlocked = item.executionBlocked || Boolean(mcBlock);
    const blockReason = mcBlock ?? item.blockReason;
    const mcGate = visao.gates?.[tarefa.task_id] ?? null;
    // Só o registro técnico decide "concluído"; a posição local vale para o resto.
    let techColumn = item.techColumn;
    const emCurso =
      tarefa.estado === "revisao" || tarefa.estado === "executando";
    if (tarefa.estado === "concluido") techColumn = "concluido";
    else if (
      techColumn === "concluido" ||
      (emCurso && !overrides?.has(item.id))
    )
      techColumn = emCurso ? "executando" : "pronto";
    return {
      ...item,
      techColumn,
      canReopen: techColumn === "concluido" && !isOrbitCanonicalLocked(item),
      humanOnly: item.humanOnly || tarefa.human_only,
      executionBlocked,
      blockReason,
      holderId: tarefa.reserva?.titular_id ?? null,
      holderOrigin: tarefa.reserva?.origem ?? null,
      holderExpiresAt: tarefa.reserva?.expira_em ?? null,
      holderGeneration: tarefa.reserva?.geracao ?? null,
      agentNote: tarefa.nota_progresso_mcp ?? null,
      mcVersion: tarefa.version,
      mcState: tarefa.estado,
      mcEvidencias: tarefa.evidencias ?? null,
      mcGate,
    };
  });
}

export const McBridge = {
  ler: () => ask<McVisao>("mc_quadro_ler"),
  salvarProjeto: (regra: McProjetoRegra) =>
    ask<McProjetoRegra>("mc_quadro_salvar_projeto", { regra }),
  salvarTarefa: (tarefa: McTarefaTecnica, expectedVersion?: number | null) =>
    ask<McTarefaTecnica>("mc_quadro_salvar_tarefa", {
      tarefa,
      expectedVersion: expectedVersion ?? null,
    }),
  reservar: (
    taskId: string,
    titularId: string,
    origem: string,
    expectedVersion: number,
  ) =>
    ask<McTarefaTecnica>("mc_quadro_reservar", {
      taskId,
      titularId,
      origem,
      expectedVersion,
    }),
  liberar: (taskId: string, titularId: string, expectedVersion: number) =>
    ask<McTarefaTecnica>("mc_quadro_liberar", {
      taskId,
      titularId,
      expectedVersion,
    }),
  dispensarDependencia: (
    taskId: string,
    depId: string,
    motivo: string,
    expectedVersion: number,
  ) =>
    ask<McTarefaTecnica>("mc_quadro_dispensar_dep", {
      taskId,
      depId,
      motivo,
      expectedVersion,
    }),
  marcarRevisao: (
    taskId: string,
    estado: McRevisaoEstado,
    expectedVersion: number,
  ) =>
    ask<McTarefaTecnica>("mc_quadro_marcar_revisao", {
      taskId,
      estado,
      expectedVersion,
    }),
  marcarTestesLocais: (
    taskId: string,
    estado: McTestesLocaisEstado,
    expectedVersion: number,
  ) =>
    ask<McTarefaTecnica>("mc_quadro_marcar_testes_locais", {
      taskId,
      estado,
      expectedVersion,
    }),
  aprovarAceite: (taskId: string, motivo: string, expectedVersion: number) =>
    ask<McTarefaTecnica>("mc_quadro_aprovar_aceite", {
      taskId,
      motivo,
      expectedVersion,
    }),
  reabrirAceite: (taskId: string, expectedVersion: number) =>
    ask<McTarefaTecnica>("mc_quadro_reabrir_aceite", {
      taskId,
      expectedVersion,
    }),
  marcarRelease: (taskId: string, validada: boolean, expectedVersion: number) =>
    ask<McTarefaTecnica>("mc_quadro_marcar_release", {
      taskId,
      validada,
      expectedVersion,
    }),
  marcarTesteReal: (
    taskId: string,
    validado: boolean,
    expectedVersion: number,
  ) =>
    ask<McTarefaTecnica>("mc_quadro_marcar_teste_real", {
      taskId,
      validado,
      expectedVersion,
    }),
  vincularPr: (taskId: string, prNumber: number, expectedVersion: number) =>
    ask<McTarefaTecnica>("mc_quadro_vincular_pr", {
      taskId,
      prNumber,
      expectedVersion,
    }),
  concluir: (taskId: string, expectedVersion: number) =>
    ask<McTarefaTecnica>("mc_quadro_concluir", {
      taskId,
      expectedVersion,
    }),
};

// ── MC05: delegação manual isolada em 2 passos ──

export type McModoDelegacao = "planejar" | "escrever";

export type McEstadoDelegacao =
  | "preparando"
  | "lancando"
  | "aberta"
  | "encerrada"
  | "incerta"
  | "recusada"
  | "reconciliada";

export interface McDiffArquivoResumo {
  arquivo: string;
  insercoes: number;
  remocoes: number;
  nao_rastreado: boolean;
}

export interface McResumoDiff {
  arquivos: McDiffArquivoResumo[];
  total_arquivos: number;
  total_insercoes: number;
  total_remocoes: number;
}

export interface McCheckpointDelegacao {
  base_branch: string;
  base_sha: string;
  head_sha: string;
  diff_resumo: McResumoDiff;
  diff_hash: string;
  estado_testes: McTestesLocaisEstado;
  pendencias: string[];
  criado_em: number;
}

export interface McPedidoTransferencia {
  task_id: string;
  delegacao_origem_id: string;
  novo_agente: McAgente;
  prompt: string;
  pendencias: string[];
  idempotency_key?: string | null;
}

export interface McPreviaTransferencia {
  token: string;
  idempotency_key: string;
  task_id: string;
  delegacao_origem_id: string;
  agente_origem: McAgente;
  worktree_path: string;
  novo_agente: McAgente;
  checkpoint: McCheckpointDelegacao;
  aviso_conta?: string | null;
  expira_em: number;
}

export interface McRegistroDelegacao {
  id: string;
  task_id: string;
  project_repo: string;
  base_path: string;
  base_branch?: string | null;
  worktree_path?: string | null;
  branch_criada?: string | null;
  agente: McAgente;
  modo: McModoDelegacao;
  estado: McEstadoDelegacao;
  idempotency_key: string;
  motivo_codigo?: string | null;
  session_card_id?: string | null;
  checkpoint?: McCheckpointDelegacao | null;
  transferido_de?: string | null;
  congelada?: boolean;
  criado_em: number;
  atualizado_em: number;
}

export interface McPedidoPrevia {
  task_id: string;
  agente: McAgente;
  modo: McModoDelegacao;
  prompt: string;
  idempotency_key?: string | null;
}

export interface McPreviaDelegacao {
  token: string;
  idempotency_key: string;
  task_id: string;
  project_repo: string;
  base_path: string;
  base_branch: string;
  worktree_preview?: string | null;
  agente: McAgente;
  modo: McModoDelegacao;
  permissoes: string;
  aviso_conta?: string | null;
  aviso_base_suja: boolean;
  expira_em: number;
}

export interface McErroDelegar {
  codigo: string;
  motivo: string;
  pode_planejar: boolean;
}

export function parseMcDelegarError(raw: string): McErroDelegar {
  try {
    const parsed = JSON.parse(raw) as Partial<McErroDelegar>;
    if (
      typeof parsed?.motivo === "string" &&
      typeof parsed?.codigo === "string"
    ) {
      return {
        codigo: parsed.codigo,
        motivo: parsed.motivo,
        pode_planejar: Boolean(parsed.pode_planejar),
      };
    }
  } catch {
    // erro textual simples
  }
  return { codigo: "erro", motivo: raw, pode_planejar: false };
}

export const McDelegarBridge = {
  listar: () => ask<McRegistroDelegacao[]>("mc_delegar_listar"),
  preparar: (pedido: McPedidoPrevia) =>
    ask<McPreviaDelegacao>("mc_delegar_preparar", { pedido }),
  confirmar: (taskId: string, token: string, idempotencyKey: string) =>
    ask<McRegistroDelegacao>("mc_delegar_confirmar", {
      taskId,
      token,
      idempotencyKey,
    }),
  reconciliar: (delegacaoId: string) =>
    ask<McRegistroDelegacao>("mc_delegar_reconciliar", { delegacaoId }),
  prepararTransferencia: (pedido: McPedidoTransferencia) =>
    ask<McPreviaTransferencia>("mc_delegar_preparar_transferencia", {
      pedido,
    }),
  confirmarTransferencia: (
    taskId: string,
    token: string,
    idempotencyKey: string,
  ) =>
    ask<McRegistroDelegacao>("mc_delegar_confirmar_transferencia", {
      taskId,
      token,
      idempotencyKey,
    }),
  congelar: (taskId: string, delegacaoId: string, pendencias: string[]) =>
    ask<McRegistroDelegacao>("mc_delegar_congelar", {
      taskId,
      delegacaoId,
      pendencias,
    }),
  descongelar: (delegacaoId: string) =>
    ask<McRegistroDelegacao>("mc_delegar_descongelar", { delegacaoId }),
};

// ── MC09: fila autorizada por projeto e escolha explicável pela cota ──

export type McEstadoCota =
  | "disponivel"
  | "baixa_margem"
  | "esgotada"
  | "vencida"
  | "desconhecida";

export interface McCotaAgente {
  agente: McAgente;
  estado: McEstadoCota;
  sessao_livre_pct: number | null;
  semana_livre_pct: number | null;
  lido_em_sec: number | null;
  motivo: string;
}

export interface McCandidatoRecusado {
  agente: McAgente;
  codigo: string;
  motivo: string;
}

export interface McCandidatoElegivel {
  agente: McAgente;
  cota: McCotaAgente;
  pontuacao: number;
  preferido_pelo_dono: boolean;
  motivo: string;
}

export interface McRecomendacaoTarefa {
  task_id: string;
  project_repo: string;
  recomendado: McCandidatoElegivel | null;
  alternativas: McCandidatoElegivel[];
  recusados: McCandidatoRecusado[];
  bloqueio_tarefa: string | null;
  resumo_motivo: string;
}

export interface McItemFilaProjeto {
  posicao: number;
  task_id: string;
  titulo: string;
  project_repo: string;
  recomendacao: McRecomendacaoTarefa;
  pronto_para_previa: boolean;
}

export interface McVisaoFilaProjeto {
  repo: string;
  habilitada: boolean;
  pausada: boolean;
  pausa_global: boolean;
  limite_efetivo: number;
  em_andamento: number;
  itens: McItemFilaProjeto[];
}

export const McFilaBridge = {
  ler: (repo: string) => ask<McVisaoFilaProjeto>("mc_fila_ler", { repo }),
  salvarConfig: (
    repo: string,
    habilitada: boolean,
    pausada: boolean,
    limite: number | null,
    preferido: McAgente | null,
  ) =>
    ask<McProjetoRegra>("mc_fila_salvar_config", {
      repo,
      habilitada,
      pausada,
      limite,
      preferido,
    }),
};
