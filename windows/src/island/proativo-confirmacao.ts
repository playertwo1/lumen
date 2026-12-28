// Confirmação de passo ou aprovação de missão pró-ativa na ilha (proativo-missao-confirmacao).
// O broker emite a carga com tipo ("passo" | "missao"), discreto, motivo, risco e impressão;
// a ilha abre o cartão correspondente e nunca aprova por silêncio, tempo ou fechamento. A decisão
// vai ao Rust por `proativo_responder` em `island.ts` com a impressão exata exibida ao dono.

import { onEvent } from "../core/bridge";
import {
  confirmacaoPassoValida,
  normalizarConfirmacaoProativo,
  type ConfirmacaoPassoEvento,
} from "../core/missoes";
import { Sound } from "../core/sound";
import { State, type ApprovalInfo } from "../core/state";
import type { Island } from "./island";

const MAX_PENDING_PROATIVO = 12;
const PROATIVO_PREFIX = "proativo:";
export const VENCIMENTO_CONFIRMACAO_PROATIVO_MS = 24 * 60 * 60 * 1000;

const timersPorOcorrencia = new Map<string, ReturnType<typeof setTimeout>>();

function ocorrenciaAindaPendente(ocorrenciaId: string): boolean {
  const requestId = `${PROATIVO_PREFIX}${ocorrenciaId}`;
  return (
    State.pendingApproval?.requestId === requestId ||
    State.approvalQueue.some((item) => item.requestId === requestId)
  );
}

function limparTimer(ocorrenciaId: string) {
  const timer = timersPorOcorrencia.get(ocorrenciaId);
  if (timer !== undefined) {
    clearTimeout(timer);
    timersPorOcorrencia.delete(ocorrenciaId);
  }
}

export function limparTimersConfirmacaoProativo() {
  for (const timer of timersPorOcorrencia.values()) {
    clearTimeout(timer);
  }
  timersPorOcorrencia.clear();
}

function agendarVencimento(
  island: Island,
  ocorrenciaId: string,
  vencimentoMs = VENCIMENTO_CONFIRMACAO_PROATIVO_MS,
) {
  limparTimer(ocorrenciaId);
  const timer = setTimeout(() => {
    timersPorOcorrencia.delete(ocorrenciaId);
    island.dismissProativoConfirmacao((id) => id === ocorrenciaId);
  }, vencimentoMs);
  if (
    typeof timer === "object" &&
    timer !== null &&
    "unref" in timer &&
    typeof (timer as { unref?: () => void }).unref === "function"
  ) {
    (timer as { unref: () => void }).unref();
  }
  timersPorOcorrencia.set(ocorrenciaId, timer);
}

export function handleProativoConfirmacao(
  island: Island,
  payload: unknown,
  opts?: { vencimentoMs?: number },
): boolean {
  if (!confirmacaoPassoValida(payload)) return false;
  const normalizado = normalizarConfirmacaoProativo(payload);

  const requestId = `${PROATIVO_PREFIX}${normalizado.ocorrenciaId}`;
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

  const discreto = normalizado.discreto;
  const summary = discreto ? "" : normalizado.motivo || normalizado.ferramenta;
  const info: ApprovalInfo = {
    requestId,
    sessionId: discreto ? "" : normalizado.missaoId,
    pillId: "mochi",
    tool: discreto ? "" : normalizado.ferramenta,
    command: summary,
    coucouKind: "proativo_passo",
    mochiSummary: summary,
    mochiRisk: normalizado.riscoAlto ? "high" : "medium",
    allowAlways: false,
    proativo: normalizado,
  };

  agendarVencimento(
    island,
    normalizado.ocorrenciaId,
    opts?.vencimentoMs ?? VENCIMENTO_CONFIRMACAO_PROATIVO_MS,
  );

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

/** Assina `proativo-missao-confirmacao` e `proativo-missoes-changed` na ilha e devolve a função de limpeza. */
export async function iniciarConfirmacaoProativo(
  island: Island,
): Promise<() => void> {
  const unsubState = State.subscribe(() => {
    for (const ocorrenciaId of [...timersPorOcorrencia.keys()]) {
      if (!ocorrenciaAindaPendente(ocorrenciaId)) {
        limparTimer(ocorrenciaId);
      }
    }
  });
  const unlistenConfirmacao = await onEvent<ConfirmacaoPassoEvento>(
    "proativo-missao-confirmacao",
    (payload) => {
      handleProativoConfirmacao(island, payload);
    },
  );
  // A carga traz os ids que ainda esperam o dono: o cartão recém-aberto fica, o respondido sai.
  const unlistenChanged = await onEvent<unknown>(
    "proativo-missoes-changed",
    (abertas) => {
      const ids = new Set(Array.isArray(abertas) ? abertas : []);
      island.dismissProativoConfirmacao((id) => !ids.has(id));
    },
  );
  return () => {
    unlistenConfirmacao();
    unlistenChanged();
    unsubState();
    limparTimersConfirmacaoProativo();
  };
}
