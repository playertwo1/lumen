import type { ActionProposal, ConfirmationGate } from "./confirm";
import { sanitizeExternalText } from "./sanitizer";

export interface WhatsappPromiseItem {
  messageId: string;
  chatId: string;
  groupEnabled: boolean;
  contactExcluded: boolean;
  text: string;
  quotedMessageId?: string | null;
}

/**
 * AU6a — Filtra promessas do WhatsApp antes de exibir:
 * respeita grupo desligado, contato excluído e deduplica por messageId.
 */
export function filterWhatsappPromises(
  items: readonly WhatsappPromiseItem[],
  bridgeOnline: boolean,
): { online: boolean; items: WhatsappPromiseItem[] } {
  if (!bridgeOnline) return { online: false, items: [] };
  const seen = new Set<string>();
  const out: WhatsappPromiseItem[] = [];
  for (const it of items) {
    if (!it.groupEnabled || it.contactExcluded || seen.has(it.messageId)) {
      continue;
    }
    seen.add(it.messageId);
    out.push({ ...it, text: sanitizeExternalText(it.text, 220) });
  }
  return { online: true, items: out };
}

/**
 * AU6b — Prévia de resposta no contexto com citação; clique obrigatório para terceiros.
 */
export function createWhatsappReplyProposal(
  gate: ConfirmationGate,
  params: {
    operationId: string;
    runId: string;
    accountId: string;
    chatId: string;
    quotedMessageId?: string | null;
    body: string;
    nowMs?: number;
  },
): ActionProposal {
  const version = `${params.chatId}:${params.quotedMessageId ?? "no-quote"}`;
  return gate.create({
    operationId: params.operationId,
    runId: params.runId,
    accountId: params.accountId,
    target: `wa:${params.chatId}`,
    version,
    content: params.body,
    risk: "high",
    nowMs: params.nowMs,
  });
}
