/**
 * Subconjunto oficial do protocolo AG-UI adotado pelo piloto do Lumen.
 * Referência: ag-ui-protocol/ag-ui @ 1ff38611f020c2d171c289bcfe4e570b7927c269
 *
 * - Sem STATE_DELTA (AU1a/AU1b usam STATE_SNAPSHOT sanitizado).
 * - Sem servidor HTTP adicional e sem dependência obrigatória de CopilotKit.
 */

export const AG_UI_SPEC_COMMIT = "1ff38611f020c2d171c289bcfe4e570b7927c269";

export type AgUiEventType =
  | "RUN_STARTED"
  | "RUN_FINISHED"
  | "RUN_ERROR"
  | "TEXT_MESSAGE_START"
  | "TEXT_MESSAGE_CONTENT"
  | "TEXT_MESSAGE_END"
  | "TOOL_CALL_START"
  | "TOOL_CALL_ARGS"
  | "TOOL_CALL_END"
  | "TOOL_CALL_RESULT"
  | "STATE_SNAPSHOT";

export interface LumenEnvelope {
  threadId: string;
  runId: string;
  revision: number;
  seq: number;
  timestampMs: number;
  source: "native" | "ag-ui";
}

export type AgUiEvent =
  | {
      type: "RUN_STARTED";
      threadId: string;
      runId: string;
      timestamp?: number;
    }
  | {
      type: "RUN_FINISHED";
      threadId: string;
      runId: string;
      outcome: "success" | "interrupt";
      interruptReason?: string;
      timestamp?: number;
    }
  | {
      type: "RUN_ERROR";
      threadId: string;
      runId: string;
      message: string;
      code?: string;
      timestamp?: number;
    }
  | {
      type: "TEXT_MESSAGE_START";
      threadId: string;
      runId: string;
      messageId: string;
      role: "assistant";
      timestamp?: number;
    }
  | {
      type: "TEXT_MESSAGE_CONTENT";
      threadId: string;
      runId: string;
      messageId: string;
      delta: string;
      timestamp?: number;
    }
  | {
      type: "TEXT_MESSAGE_END";
      threadId: string;
      runId: string;
      messageId: string;
      timestamp?: number;
    }
  | {
      type: "TOOL_CALL_START";
      threadId: string;
      runId: string;
      toolCallId: string;
      toolCallName: string;
      timestamp?: number;
    }
  | {
      type: "TOOL_CALL_ARGS";
      threadId: string;
      runId: string;
      toolCallId: string;
      /** Argumentos sempre redigidos antes da emissão. */
      delta: string;
      timestamp?: number;
    }
  | {
      type: "TOOL_CALL_END";
      threadId: string;
      runId: string;
      toolCallId: string;
      timestamp?: number;
    }
  | {
      type: "TOOL_CALL_RESULT";
      threadId: string;
      runId: string;
      toolCallId: string;
      /** Conteúdo sempre sanitizado (sem tokens, caminhos ou texto privado). */
      content: string;
      timestamp?: number;
    }
  | {
      type: "STATE_SNAPSHOT";
      threadId: string;
      runId: string;
      snapshot: ExecutionSnapshot;
      timestamp?: number;
    };

export type NativeLumenEvent =
  | {
      kind: "run.started";
      envelope: LumenEnvelope;
    }
  | {
      kind: "run.finished";
      envelope: LumenEnvelope;
      outcome: "success" | "interrupt";
      interruptReason?: string;
    }
  | {
      kind: "run.error";
      envelope: LumenEnvelope;
      message: string;
      code?: string;
    }
  | {
      kind: "message.start";
      envelope: LumenEnvelope;
      messageId: string;
    }
  | {
      kind: "message.delta";
      envelope: LumenEnvelope;
      messageId: string;
      delta: string;
    }
  | {
      kind: "message.end";
      envelope: LumenEnvelope;
      messageId: string;
    }
  | {
      kind: "tool.start";
      envelope: LumenEnvelope;
      toolCallId: string;
      toolName: string;
    }
  | {
      kind: "tool.args";
      envelope: LumenEnvelope;
      toolCallId: string;
      argsSummary: string;
    }
  | {
      kind: "tool.end";
      envelope: LumenEnvelope;
      toolCallId: string;
    }
  | {
      kind: "tool.result";
      envelope: LumenEnvelope;
      toolCallId: string;
      resultSummary: string;
    }
  | {
      kind: "state.snapshot";
      envelope: LumenEnvelope;
      snapshot: ExecutionSnapshot;
    };

export type ExecutionStatus =
  | "idle"
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled";

export interface PrAttentionItem {
  repo: string;
  number: number;
  title: string;
  author: string;
  state: "open" | "closed" | "merged" | "draft" | "unknown";
  reviewRequested: boolean;
  checksSummary:
    | "ci_failed"
    | "checks_pending"
    | "passed"
    | "no_checks"
    | "unavailable"
    | "insufficient_permission"
    | "rate_limited"
    | "offline";
  approvals: number | null;
  blocked: boolean;
  headSha: string | null;
  updatedAt: string | null;
  url: string;
  reason: string;
  stale: boolean;
  needsAttention: boolean;
}

export interface ExecutionSnapshot {
  threadId: string;
  runId: string;
  accountId: string | null;
  status: ExecutionStatus;
  revision: number;
  lastSeq: number;
  progressText: string;
  partialText: string;
  items: PrAttentionItem[];
  activeToolCallId: string | null;
  errorMessage: string | null;
  errorCode: string | null;
  interruptReason: string | null;
  updatedAtMs: number;
  stale: boolean;
}

export type EventValidationResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | "invalid_event"
        | "unknown_type"
        | "foreign_run"
        | "duplicate_seq"
        | "out_of_order"
        | "late_after_terminal";
    };
