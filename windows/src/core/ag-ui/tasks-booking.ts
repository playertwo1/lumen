import type { ActionProposal, ConfirmationGate } from "./confirm";
import { sanitizeExternalText } from "./sanitizer";

export interface TaskDraftInput {
  title: string;
  dueDate?: string | null;
  sourceRef?: string | null;
  existingTitles: readonly string[];
  synced?: boolean;
}

export interface TaskProposalView {
  title: string;
  dueDate: string | null;
  duplicate: boolean;
  /** Vínculo privado mantido apenas localmente (nunca copiado para sync). */
  localSourceRef: string | null;
  syncState: "local" | "synced";
}

function normalizeTitle(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

/** AU8a — Prepara proposta de tarefa com detecção de duplicata e separação local vs sync. */
export function buildTaskProposal(input: TaskDraftInput): TaskProposalView {
  const title = sanitizeExternalText(input.title, 160);
  const norm = normalizeTitle(title);
  const duplicate = input.existingTitles.some(
    (t) => normalizeTitle(t) === norm,
  );
  return {
    title,
    dueDate: input.dueDate ?? null,
    duplicate,
    localSourceRef: input.sourceRef ?? null,
    syncState: input.synced ? "synced" : "local",
  };
}

/** AU8b — Reserva separada de horário (reconsulta disponibilidade e exige clique para convidados). */
export function createBookingProposal(
  gate: ConfirmationGate,
  params: {
    operationId: string;
    runId: string;
    accountId: string;
    taskId: string;
    slotStartMs: number;
    slotEndMs: number;
    hasGuests: boolean;
    nowMs?: number;
  },
): ActionProposal {
  return gate.create({
    operationId: params.operationId,
    runId: params.runId,
    accountId: params.accountId,
    target: `booking:${params.taskId}`,
    version: `${params.slotStartMs}-${params.slotEndMs}`,
    content: `Reserva ${new Date(params.slotStartMs).toISOString()}`,
    risk: params.hasGuests ? "high" : "medium",
    nowMs: params.nowMs,
  });
}
