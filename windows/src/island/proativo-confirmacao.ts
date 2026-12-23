// Confirmação de passo de missão pró-ativa na ilha (proativo-missao-confirmacao).
// O broker emite a carga com ferramenta, motivo, risco e impressão; a ilha abre o cartão de
// aprovação e nunca aprova por silêncio, tempo ou fechamento. A decisão vai ao Rust por
// `proativo_responder` em `island.ts` com a impressão exata exibida ao dono.

import { onEvent } from "../core/bridge";
import {
  confirmacaoPassoValida,
  type ConfirmacaoPassoEvento,
} from "../core/missoes";
import { Sound } from "../core/sound";
import { State, type ApprovalInfo } from "../core/state";
import type { Island } from "./island";

const MAX_PENDING_PROATIVO = 12;

export function handleProativoConfirmacao(
  island: Island,
  payload: unknown,
): boolean {
  if (!confirmacaoPassoValida(payload)) return false;

  const requestId = `proativo:${payload.ocorrenciaId}`;
  if (
    State.pendingApproval?.requestId === requestId ||
    State.approvalQueue.some((item) => item.requestId === requestId)
  ) {
    return false;
  }

  const totalPending =
    (State.pendingApproval ? 1 : 0) + State.approvalQueue.length;
  if (totalPending >= MAX_PENDING_PROATIVO) {
    return false;
  }

  const info: ApprovalInfo = {
    requestId,
    sessionId: payload.missaoId,
    pillId: "mochi",
    tool: payload.ferramenta,
    command: payload.motivo || payload.ferramenta,
    coucouKind: "proativo_passo",
    mochiSummary: payload.motivo || payload.ferramenta,
    mochiRisk: payload.riscoAlto ? "high" : "medium",
    allowAlways: false,
    proativo: { ...payload },
  };

  Sound.play("approval");
  if (State.pendingApproval) {
    State.approvalQueue.push(info);
    State.notify();
    return true;
  }

  State.beginApproval(info);
  island.alert("approval");
  return true;
}

/** Assina `proativo-missao-confirmacao` na ilha e devolve a função de limpeza. */
export async function iniciarConfirmacaoProativo(
  island: Island,
): Promise<() => void> {
  return onEvent<ConfirmacaoPassoEvento>(
    "proativo-missao-confirmacao",
    (payload) => {
      handleProativoConfirmacao(island, payload);
    },
  );
}
