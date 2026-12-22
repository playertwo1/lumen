import {
  hashContent,
  type ActionProposal,
  type ConfirmationGate,
} from "./confirm";
import { sanitizeExternalText } from "./sanitizer";

export interface MailMessageRef {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  to: string[];
  cc?: string[];
  attachments?: string[];
  answered: boolean;
  dismissed: boolean;
  silenced?: boolean;
  receivedAt: string;
}

export interface MailThreadGroup {
  threadId: string;
  subject: string;
  messages: MailMessageRef[];
  needsReply: boolean;
  dismissedOnly: boolean;
}

/**
 * AU5a — Agrupa e-mails por threadId (nunca funde assuntos idênticos de conversas distintas).
 * Preserva política de silêncio e separa pedidos sem resposta de alertas dispensados.
 */
export function groupMailByThread(
  messages: readonly MailMessageRef[],
): MailThreadGroup[] {
  const byThread = new Map<string, MailMessageRef[]>();
  for (const msg of messages) {
    if (msg.silenced) continue;
    const list = byThread.get(msg.threadId) ?? [];
    list.push({
      ...msg,
      subject: sanitizeExternalText(msg.subject, 160),
    });
    byThread.set(msg.threadId, list);
  }
  const groups: MailThreadGroup[] = [];
  for (const [threadId, list] of byThread) {
    const needsReply = list.some((m) => !m.answered && !m.dismissed);
    const dismissedOnly = !needsReply && list.every((m) => m.dismissed);
    groups.push({
      threadId,
      subject: list[0]?.subject ?? "(sem assunto)",
      messages: list,
      needsReply,
      dismissedOnly,
    });
  }
  return groups;
}

/**
 * AU5b — Prepara rascunho de resposta; qualquer troca de destinatário altera a versão/hash
 * e invalida a confirmação anterior.
 */
export function createMailReplyProposal(
  gate: ConfirmationGate,
  params: {
    operationId: string;
    runId: string;
    accountId: string;
    threadId: string;
    to: string[];
    cc?: string[];
    attachments?: string[];
    body: string;
    nowMs?: number;
  },
): ActionProposal {
  const recipientsKey = JSON.stringify({
    to: [...params.to].sort(),
    cc: [...(params.cc ?? [])].sort(),
    attachments: [...(params.attachments ?? [])].sort(),
  });
  return gate.create({
    operationId: params.operationId,
    runId: params.runId,
    accountId: params.accountId,
    target: `mail:${params.threadId}`,
    version: hashContent(recipientsKey),
    content: params.body,
    risk: "high",
    nowMs: params.nowMs,
  });
}
