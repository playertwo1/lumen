import type { ActionProposal, ConfirmationGate } from "./confirm";
import type { PrAttentionItem } from "./types";

/**
 * AU4 — GitHub acionável (rascunho de comentário vinculado a conta + SHA).
 * Estritamente sem merge, aprovação, push ou fechamento de issue/PR.
 */
export function createPrCommentDraftProposal(
  gate: ConfirmationGate,
  params: {
    operationId: string;
    runId: string;
    accountId: string;
    pr: PrAttentionItem;
    draftBody: string;
    nowMs?: number;
  },
): ActionProposal {
  const sha = params.pr.headSha ?? "unknown-sha";
  return gate.create({
    operationId: params.operationId,
    runId: params.runId,
    accountId: params.accountId,
    target: `${params.pr.repo}#${params.pr.number}`,
    version: sha,
    content: params.draftBody,
    risk: "medium",
    nowMs: params.nowMs,
  });
}
