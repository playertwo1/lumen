import { redactSensitiveText } from "./sanitizer";

export type RiskLevel = "low" | "medium" | "high";

export type ProposalStatus =
  | "pending"
  | "executing"
  | "confirmed"
  | "refused"
  | "expired"
  | "invalidated"
  | "uncertain";

export interface ActionProposal {
  operationId: string;
  runId: string;
  accountId: string;
  target: string;
  version: string;
  contentSummary: string;
  contentHash: string;
  risk: RiskLevel;
  expiresAtMs: number;
  status: ProposalStatus;
  resumedRunId: string | null;
  reason: string | null;
}

export interface ConfirmAttempt {
  operationId: string;
  accountId: string;
  version: string;
  contentHash: string;
  userClicked: boolean;
  nowMs?: number;
}

export type ConfirmResult =
  | { ok: true; resumedRunId: string; proposal: ActionProposal }
  | {
      ok: false;
      code:
        | "not_found"
        | "missing_click"
        | "already_terminal"
        | "double_click"
        | "expired"
        | "account_mismatch"
        | "version_mismatch"
        | "content_mismatch";
      reason: string;
    };

export function hashContent(text: string): string {
  // FNV-1a 32-bit determinístico para detectar alteração de prévia sem dependência externa.
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * Portão de confirmação e retomada (AU3).
 * - Evento de UI isolado NUNCA concede permissão (`userClicked === true` obrigatório).
 * - Vincula proposta a conta, destino, versão, hash do conteúdo, prazo e operationId.
 * - Bloqueia clique duplo e repetição automática em resultado incerto.
 */
export class ConfirmationGate {
  private readonly proposals = new Map<string, ActionProposal>();
  private seq = 0;

  create(params: {
    operationId: string;
    runId: string;
    accountId: string;
    target: string;
    version: string;
    content: string;
    risk: RiskLevel;
    ttlMs?: number;
    nowMs?: number;
  }): ActionProposal {
    const now = params.nowMs ?? Date.now();
    const clean = redactSensitiveText(params.content, 240);
    const proposal: ActionProposal = {
      operationId: params.operationId,
      runId: params.runId,
      accountId: params.accountId,
      target: redactSensitiveText(params.target, 160),
      version: params.version,
      contentSummary: clean,
      contentHash: hashContent(params.content),
      risk: params.risk,
      expiresAtMs: now + (params.ttlMs ?? 5 * 60_000),
      status: "pending",
      resumedRunId: null,
      reason: null,
    };
    this.proposals.set(proposal.operationId, proposal);
    return { ...proposal };
  }

  get(operationId: string): ActionProposal | null {
    const p = this.proposals.get(operationId);
    return p ? { ...p } : null;
  }

  refuse(operationId: string, reason = "Recusado pelo usuário"): boolean {
    const p = this.proposals.get(operationId);
    if (p?.status !== "pending") return false;
    p.status = "refused";
    p.reason = reason;
    return true;
  }

  tryConfirm(attempt: ConfirmAttempt): ConfirmResult {
    const p = this.proposals.get(attempt.operationId);
    if (!p) {
      return {
        ok: false,
        code: "not_found",
        reason: "Proposta não encontrada",
      };
    }
    if (!attempt.userClicked) {
      return {
        ok: false,
        code: "missing_click",
        reason: "Evento de interface isolado não concede permissão",
      };
    }
    if (p.status === "executing") {
      return {
        ok: false,
        code: "double_click",
        reason: "Operação já está em execução",
      };
    }
    if (p.status !== "pending") {
      return {
        ok: false,
        code: "already_terminal",
        reason: `Proposta já encerrada (${p.status})`,
      };
    }
    const now = attempt.nowMs ?? Date.now();
    if (now > p.expiresAtMs) {
      p.status = "expired";
      p.reason = "Prazo da confirmação expirado";
      return { ok: false, code: "expired", reason: p.reason };
    }
    if (attempt.accountId !== p.accountId) {
      p.status = "invalidated";
      p.reason = "Conta alterada — nova prévia necessária";
      return { ok: false, code: "account_mismatch", reason: p.reason };
    }
    if (attempt.version !== p.version) {
      p.status = "invalidated";
      p.reason = "Versão/SHA alterado — nova prévia necessária";
      return { ok: false, code: "version_mismatch", reason: p.reason };
    }
    if (attempt.contentHash !== p.contentHash) {
      p.status = "invalidated";
      p.reason = "Conteúdo alterado — nova prévia necessária";
      return { ok: false, code: "content_mismatch", reason: p.reason };
    }

    p.status = "executing";
    p.resumedRunId = `${p.runId}-resume-${++this.seq}`;
    return { ok: true, resumedRunId: p.resumedRunId, proposal: { ...p } };
  }

  markConfirmed(operationId: string): boolean {
    const p = this.proposals.get(operationId);
    if (p?.status !== "executing") return false;
    p.status = "confirmed";
    return true;
  }

  /** Em falha após envio / timeout: marca como incerto e bloqueia repetição automática. */
  markUncertain(
    operationId: string,
    reason = "Resultado incerto — consulte a fonte",
  ): boolean {
    const p = this.proposals.get(operationId);
    if (p?.status !== "executing") return false;
    p.status = "uncertain";
    p.reason = reason;
    return true;
  }
}
