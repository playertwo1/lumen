// Fila unificada "Esperando você" (L-DU3, L-DU10, L-DU11): modelo puro e ponte Tauri para ações
// preparadas vindas de e-mail, promessas, vigias, antes da reunião e checagens agendadas.
// Nada aqui roda em timer nem grava/envia nada sozinho; cada clique exige o token de uso único.

import { ask, type AskResult } from "./ask";

export type ActionSource =
  | "email"
  | "promise"
  | "watcher"
  | "pre_meeting"
  | "scheduled_check"
  | "daily_briefing";

export type PreparedActionKind =
  | "open_mail_draft"
  | "create_task_proposal"
  | "whats_app_approval_draft"
  | "follow_up_draft"
  | "inspect_target"
  | "routine_step";

export type RoutineStepRisk = "low" | "medium" | "high";

export interface RoutineStepView {
  routineName: string;
  stepNumber: number;
  toolId: string;
  risk: RoutineStepRisk;
  summary: string;
  resumos?: string[];
  remainingCount: number;
}

export type PreparedCardState =
  | "awaiting"
  | "executing"
  | "confirmed"
  | "denied"
  | "expired"
  | "failed";

export type DraftQuotaState = "ready" | "noQuota" | "expired" | "deterministic";

export interface TaskDraftPayload {
  title: string;
  dueDate: string | null;
  dateNote: string | null;
}

export interface PreparedReceipt {
  outcome: PreparedCardState;
  message: string;
  atMs: number;
  targetRef?: string | null;
}

export interface PreparedActionView {
  id: string;
  source: ActionSource;
  kind: PreparedActionKind;
  title: string;
  context: string;
  actionLabel: string;
  state: PreparedCardState;
  quotaState: DraftQuotaState;
  createdAtMs: number;
  expiresAtMs: number | null;
  decisionToken: string | null;
  draftPreview: string | null;
  taskDraft: TaskDraftPayload | null;
  routineStep?: RoutineStepView | null;
  receipt: PreparedReceipt | null;
}

export interface ExecuteOutcome {
  card: PreparedActionView;
  nextRoute: string | null;
}

export interface ConfirmTaskInput {
  text: string;
  due_date: string | null;
}

export interface ConfirmTaskOutcome {
  card: PreparedActionView;
  task: { id: string; text: string; due_date?: string | null };
}

export interface MailDraftPrepared {
  id: string;
  status: "ready" | "noQuota" | "expired";
  draft: string | null;
  draftExpiresAt: number | null;
}

export const MAX_DRAFT_CHARS = 1_500;

export interface PreparedActionChatContext {
  id?: string;
  source: ActionSource;
  title: string;
  context: string;
  draftPreview: string | null;
}

export type SourceFilter = ActionSource | "all";

export const ALL_SOURCES: readonly ActionSource[] = [
  "daily_briefing",
  "email",
  "promise",
  "watcher",
  "pre_meeting",
  "scheduled_check",
];

export const EsperandoVoceBridge = {
  list: async (): Promise<AskResult<PreparedActionView[]>> => {
    const res = await ask<unknown>("prepared_actions_list");
    if (!res.ok) return res;
    return {
      ok: true,
      value: Array.isArray(res.value)
        ? (res.value as PreparedActionView[])
        : [],
    };
  },
  execute: (
    id: string,
    token: string,
    draftOverride?: string,
  ): Promise<AskResult<ExecuteOutcome>> =>
    ask<ExecuteOutcome>(
      "prepared_actions_execute",
      draftOverride !== undefined
        ? { id, token, draftOverride }
        : { id, token },
    ),
  dismiss: (
    id: string,
    token: string,
  ): Promise<AskResult<PreparedActionView>> =>
    ask<PreparedActionView>("prepared_actions_dismiss", { id, token }),
  snooze: (
    id: string,
    token: string,
    durationMs: number,
  ): Promise<AskResult<PreparedActionView>> =>
    ask<PreparedActionView>("prepared_actions_snooze", {
      id,
      token,
      durationMs,
    }),
  reprepare: (id: string): Promise<AskResult<PreparedActionView>> =>
    ask<PreparedActionView>("prepared_actions_reprepare", { id }),
  confirmTask: (
    id: string,
    token: string,
    input: ConfirmTaskInput,
  ): Promise<AskResult<ConfirmTaskOutcome>> =>
    ask<ConfirmTaskOutcome>("prepared_actions_confirm_task", {
      id,
      token,
      input,
    }),
  prepareMailDraft: (id: string): Promise<AskResult<MailDraftPrepared>> =>
    ask<MailDraftPrepared>("kanban_mail_prepare_draft", { id }),
};

export function sourceLabel(source: ActionSource): string {
  switch (source) {
    case "email":
      return "E-mail";
    case "promise":
      return "Promessa";
    case "watcher":
      return "Vigia";
    case "pre_meeting":
      return "Antes da reunião";
    case "scheduled_check":
      return "Checagem agendada";
    case "daily_briefing":
      return "Resumo do dia";
  }
}

export function routineRiskLabel(risk: RoutineStepRisk): string {
  switch (risk) {
    case "high":
      return "Risco alto";
    case "medium":
      return "Risco médio";
    case "low":
      return "Risco baixo";
  }
}

export function isActionExpired(
  item: PreparedActionView,
  nowMs: number,
): boolean {
  if (item.state === "expired" || item.quotaState === "expired") return true;
  return item.expiresAtMs !== null && nowMs >= item.expiresAtMs;
}

export function isActionPending(
  item: PreparedActionView,
  nowMs: number,
): boolean {
  return (
    item.state === "awaiting" &&
    !isActionExpired(item, nowMs) &&
    Boolean(item.decisionToken)
  );
}

/** Indica se a ação preparada suporta edição inline de rascunho (pendente e com rascunho válido). */
export function canEditDraft(item: PreparedActionView, nowMs: number): boolean {
  if (!isActionPending(item, nowMs)) return false;
  if (
    item.kind !== "open_mail_draft" &&
    item.kind !== "whats_app_approval_draft" &&
    item.kind !== "follow_up_draft"
  ) {
    return false;
  }
  return Boolean(item.draftPreview && item.draftPreview.trim().length > 0);
}

/** Monta o contexto estruturado somente leitura para abrir o chat do Lumen sobre um cartão. */
export function buildPreparedActionChatContext(
  item: Pick<
    PreparedActionView,
    "id" | "source" | "title" | "context" | "draftPreview"
  >,
): PreparedActionChatContext {
  return {
    id: item.id,
    source: item.source,
    title: item.title.trim(),
    context: item.context.trim(),
    draftPreview: item.draftPreview?.trim() ? item.draftPreview.trim() : null,
  };
}

/** Formata o contexto somente leitura da ação preparada junto da pergunta explícita do dono. */
export function formatPreparedActionPrompt(
  ctx: PreparedActionChatContext,
  userMessage: string,
): string {
  const lines = [
    "[Contexto da ação preparada — somente leitura; não envie nem grave nada sem confirmação explícita]",
    `Origem: ${sourceLabel(ctx.source)}`,
  ];
  if (ctx.title.trim()) lines.push(`Título: ${ctx.title.trim()}`);
  if (ctx.context.trim()) lines.push(`Contexto: ${ctx.context.trim()}`);
  if (ctx.draftPreview?.trim()) {
    lines.push(`Rascunho atual: ${ctx.draftPreview.trim()}`);
  }
  lines.push("", `Pergunta do usuário: ${userMessage.trim()}`);
  return lines.join("\n");
}

export function formatExpiry(
  expiresAtMs: number | null,
  nowMs: number,
): string | null {
  if (expiresAtMs === null) return null;
  const diff = expiresAtMs - nowMs;
  if (diff <= 0) return "Rascunho expirado";
  const mins = Math.ceil(diff / 60_000);
  if (mins < 60) return `Expira em ${mins} min`;
  const hours = Math.ceil(mins / 60);
  return hours === 1 ? "Expira em 1h" : `Expira em ${hours}h`;
}

export function quotaBadgeText(
  item: PreparedActionView,
  nowMs: number,
): string | null {
  if (isActionExpired(item, nowMs)) return "Expirado (24h)";
  if (item.quotaState === "noQuota") return "Sem cota (<10%)";
  if (item.kind === "routine_step" && item.expiresAtMs !== null) {
    return formatExpiry(item.expiresAtMs, nowMs);
  }
  if (item.quotaState === "deterministic") return "Sem IA";
  return formatExpiry(item.expiresAtMs, nowMs);
}

export function filterActions(
  items: PreparedActionView[],
  filter: SourceFilter,
  nowMs: number,
): PreparedActionView[] {
  const safe = Array.isArray(items) ? items : [];
  const byFilter =
    filter === "all" ? safe : safe.filter((i) => i.source === filter);
  // Aguardando primeiro; decididos/expirados com recibo em seguida.
  return [...byFilter].sort((a, b) => {
    const pa = isActionPending(a, nowMs) ? 0 : 1;
    const pb = isActionPending(b, nowMs) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return b.createdAtMs - a.createdAtMs;
  });
}

export function groupBySource(
  items: PreparedActionView[],
): Record<ActionSource, PreparedActionView[]> {
  const out: Record<ActionSource, PreparedActionView[]> = {
    email: [],
    promise: [],
    watcher: [],
    pre_meeting: [],
    scheduled_check: [],
    daily_briefing: [],
  };
  for (const item of items) {
    out[item.source].push(item);
  }
  return out;
}

export interface QueueSummary {
  totalPending: number;
  bySource: Record<ActionSource, number>;
  expiredCount: number;
  noQuotaCount: number;
}

export function buildQueueSummary(
  items: PreparedActionView[],
  nowMs: number,
): QueueSummary {
  const safe = Array.isArray(items) ? items : [];
  const bySource: Record<ActionSource, number> = {
    email: 0,
    promise: 0,
    watcher: 0,
    pre_meeting: 0,
    scheduled_check: 0,
    daily_briefing: 0,
  };
  let totalPending = 0;
  let expiredCount = 0;
  let noQuotaCount = 0;
  for (const item of safe) {
    if (isActionExpired(item, nowMs)) {
      expiredCount += 1;
    }
    if (item.quotaState === "noQuota") {
      noQuotaCount += 1;
    }
    if (isActionPending(item, nowMs)) {
      totalPending += 1;
      bySource[item.source] += 1;
    }
  }
  return { totalPending, bySource, expiredCount, noQuotaCount };
}
