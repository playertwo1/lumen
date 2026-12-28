// Agregação unificada de sinais de atenção em memória para o selo Meu Dia
// e o centro contextual do modo compacto. Mantido livre de DOM.

import { effectiveMailUnread } from "./compact";
import { type GitHubPulse, readPulse, shortRepo } from "./github";
import { MAIL_ID, type MailCardData } from "./mail";
import { State } from "./state";
import { WHATSAPP_ID, WhatsApp } from "./whatsapp";
import { t } from "../i18n/runtime";

export const GITHUB_INTEGRATION_ID = "integration_github";

export interface WorkingAgentSignal {
  id: string;
  name: string;
}

export interface GitHubAttentionSignal {
  failingCount: number;
  reviewCount: number;
  firstFailingLabel: string | null;
  firstReviewLabel: string | null;
}

export interface AttentionSnapshot {
  pendingApproval: boolean;
  approvalQueueCount: number;
  overdueTaskCount: number;
  whatsappUnread: number;
  mailUnread: number;
  githubPulse: GitHubPulse | null;
  workingAgents: WorkingAgentSignal[];
}

export interface AttentionSummary {
  total: number;
  approvals: number;
  overdueTasks: number;
  whatsappUnread: number;
  mailUnread: number;
  githubFailing: number;
  githubReviews: number;
  githubCount: number;
  workingAgents: number;
  github: GitHubAttentionSignal | null;
  workingAgentList: WorkingAgentSignal[];
  activeCategories: number;
  ariaSummary: string;
}

function safeNonNegInt(n: number | null | undefined): number {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

export function summarizeGitHubPulse(
  pulse: GitHubPulse | null | undefined,
): GitHubAttentionSignal | null {
  if (!pulse) return null;
  const failingPRs = pulse.myPRs.filter((pr) => pr.ci === "failure");
  const failingMain = pulse.mainCI.filter((repo) => repo.ci === "failure");
  const failingCount = failingPRs.length + failingMain.length;
  const reviewCount = pulse.toReview.length;
  if (failingCount === 0 && reviewCount === 0) return null;

  const firstFailingPR = failingPRs[0];
  const firstFailingMain = failingMain[0];
  const firstFailingLabel = firstFailingPR
    ? `${shortRepo(firstFailingPR.repo)}#${firstFailingPR.number}`
    : firstFailingMain
      ? `${shortRepo(firstFailingMain.repo)} (${firstFailingMain.branch})`
      : null;

  const firstReview = pulse.toReview[0];
  const firstReviewLabel = firstReview
    ? `${shortRepo(firstReview.repo)}#${firstReview.number}`
    : null;

  return {
    failingCount,
    reviewCount,
    firstFailingLabel,
    firstReviewLabel,
  };
}

export function formatAttentionAriaLabel(
  counts: Pick<
    AttentionSummary,
    | "total"
    | "approvals"
    | "overdueTasks"
    | "whatsappUnread"
    | "mailUnread"
    | "githubCount"
    | "workingAgents"
  >,
): string {
  if (counts.total <= 0) return t("Open My Day");
  if (counts.total === counts.overdueTasks) {
    return counts.overdueTasks === 1
      ? t("Open My Day — 1 overdue task")
      : t("Open My Day — {count} overdue tasks", {
          count: counts.overdueTasks,
        });
  }
  const parts: string[] = [];
  if (counts.approvals > 0) {
    parts.push(
      counts.approvals === 1 ? "1 aprovação" : `${counts.approvals} aprovações`,
    );
  }
  if (counts.overdueTasks > 0) {
    parts.push(
      counts.overdueTasks === 1
        ? "1 tarefa atrasada"
        : `${counts.overdueTasks} tarefas atrasadas`,
    );
  }
  if (counts.whatsappUnread > 0) {
    parts.push(
      counts.whatsappUnread === 1
        ? "1 no WhatsApp"
        : `${counts.whatsappUnread} no WhatsApp`,
    );
  }
  if (counts.mailUnread > 0) {
    parts.push(
      counts.mailUnread === 1 ? "1 e-mail" : `${counts.mailUnread} e-mails`,
    );
  }
  if (counts.githubCount > 0) {
    parts.push(
      counts.githubCount === 1
        ? "1 no GitHub"
        : `${counts.githubCount} no GitHub`,
    );
  }
  if (counts.workingAgents > 0) {
    parts.push(
      counts.workingAgents === 1
        ? "1 agente ativo"
        : `${counts.workingAgents} agentes ativos`,
    );
  }
  const head =
    counts.total === 1 ? "1 pendência" : `${counts.total} pendências`;
  return parts.length > 0
    ? `Abrir Meu Dia — ${head} (${parts.join(", ")})`
    : `Abrir Meu Dia — ${head}`;
}

/** Agrega todas as pendências a partir de um snapshot puro, sem DOM. */
export function summarizeAttention(input: AttentionSnapshot): AttentionSummary {
  const approvals =
    (input.pendingApproval ? 1 : 0) + safeNonNegInt(input.approvalQueueCount);
  const overdueTasks = safeNonNegInt(input.overdueTaskCount);
  const whatsappUnread = safeNonNegInt(input.whatsappUnread);
  const mailUnread = safeNonNegInt(input.mailUnread);
  const github = summarizeGitHubPulse(input.githubPulse);
  const githubFailing = github?.failingCount ?? 0;
  const githubReviews = github?.reviewCount ?? 0;
  const githubCount = githubFailing + githubReviews;
  const workingAgentList = (input.workingAgents ?? []).filter((a) =>
    Boolean(a?.id),
  );
  const workingAgents = workingAgentList.length;

  const total =
    approvals +
    overdueTasks +
    whatsappUnread +
    mailUnread +
    githubCount +
    workingAgents;

  const activeCategories = [
    approvals,
    overdueTasks,
    whatsappUnread,
    mailUnread,
    githubCount,
    workingAgents,
  ].filter((n) => n > 0).length;

  const ariaSummary = formatAttentionAriaLabel({
    total,
    approvals,
    overdueTasks,
    whatsappUnread,
    mailUnread,
    githubCount,
    workingAgents,
  });

  return {
    total,
    approvals,
    overdueTasks,
    whatsappUnread,
    mailUnread,
    githubFailing,
    githubReviews,
    githubCount,
    workingAgents,
    github,
    workingAgentList,
    activeCategories,
    ariaSummary,
  };
}

/** Lê o estado atual em memória (`State`, `WhatsApp.view`) e devolve o resumo unificado. */
export function collectAttentionFromState(): AttentionSummary {
  const waActive =
    WhatsApp.view.on &&
    WhatsApp.view.link.state === "connected" &&
    State.settings.activeIntegrations.includes(WHATSAPP_ID) &&
    State.tasks.some((t) => t.id === WHATSAPP_ID);
  const whatsappUnread = waActive ? safeNonNegInt(WhatsApp.view.unread) : 0;

  const mailEnabled =
    State.tasks.some((t) => t.id === MAIL_ID) && State.isKept(MAIL_ID);
  const mailData = mailEnabled
    ? (State.integrations[MAIL_ID]?.data as Partial<MailCardData> | undefined)
    : undefined;
  const rawMailUnread =
    typeof mailData?.unread === "number" ? mailData.unread : 0;
  const mailUnread = effectiveMailUnread(
    rawMailUnread,
    State.mailUnreadDismissedAt,
  );

  const githubEnabled = State.settings.activeIntegrations.includes(
    GITHUB_INTEGRATION_ID,
  );
  const githubPulse = githubEnabled
    ? readPulse(State.integrations[GITHUB_INTEGRATION_ID]?.data ?? {})
    : null;

  const workingAgents: WorkingAgentSignal[] = State.tasks
    .filter((t) => !t.isIntegration && t.state === "working")
    .map((t) => ({ id: t.id, name: t.name }));

  return summarizeAttention({
    pendingApproval: State.pendingApproval != null,
    approvalQueueCount: State.approvalQueue.length,
    overdueTaskCount: State.overdueTaskCount,
    whatsappUnread,
    mailUnread,
    githubPulse,
    workingAgents,
  });
}
