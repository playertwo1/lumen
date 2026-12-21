import { redactSensitiveText, sanitizeToolArgs } from "./sanitizer";
import type {
  AgUiEvent,
  AgUiEventType,
  LumenEnvelope,
  NativeLumenEvent,
} from "./types";

const KNOWN_AG_UI_TYPES = new Set<AgUiEventType>([
  "RUN_STARTED",
  "RUN_FINISHED",
  "RUN_ERROR",
  "TEXT_MESSAGE_START",
  "TEXT_MESSAGE_CONTENT",
  "TEXT_MESSAGE_END",
  "TOOL_CALL_START",
  "TOOL_CALL_ARGS",
  "TOOL_CALL_END",
  "TOOL_CALL_RESULT",
  "STATE_SNAPSHOT",
]);

export function isKnownAgUiEventType(type: unknown): type is AgUiEventType {
  return (
    typeof type === "string" && KNOWN_AG_UI_TYPES.has(type as AgUiEventType)
  );
}

/** Traduz um evento nativo do Lumen para o subconjunto oficial AG-UI (sanitizado). */
export function nativeToAgUi(ev: NativeLumenEvent): AgUiEvent {
  const { threadId, runId, timestampMs } = ev.envelope;
  switch (ev.kind) {
    case "run.started":
      return { type: "RUN_STARTED", threadId, runId, timestamp: timestampMs };
    case "run.finished":
      return {
        type: "RUN_FINISHED",
        threadId,
        runId,
        outcome: ev.outcome,
        ...(ev.interruptReason
          ? { interruptReason: redactSensitiveText(ev.interruptReason, 160) }
          : {}),
        timestamp: timestampMs,
      };
    case "run.error":
      return {
        type: "RUN_ERROR",
        threadId,
        runId,
        message: redactSensitiveText(ev.message, 240),
        ...(ev.code ? { code: ev.code } : {}),
        timestamp: timestampMs,
      };
    case "message.start":
      return {
        type: "TEXT_MESSAGE_START",
        threadId,
        runId,
        messageId: ev.messageId,
        role: "assistant",
        timestamp: timestampMs,
      };
    case "message.delta":
      return {
        type: "TEXT_MESSAGE_CONTENT",
        threadId,
        runId,
        messageId: ev.messageId,
        delta: redactSensitiveText(ev.delta, 1024),
        timestamp: timestampMs,
      };
    case "message.end":
      return {
        type: "TEXT_MESSAGE_END",
        threadId,
        runId,
        messageId: ev.messageId,
        timestamp: timestampMs,
      };
    case "tool.start":
      return {
        type: "TOOL_CALL_START",
        threadId,
        runId,
        toolCallId: ev.toolCallId,
        toolCallName: ev.toolName,
        timestamp: timestampMs,
      };
    case "tool.args":
      return {
        type: "TOOL_CALL_ARGS",
        threadId,
        runId,
        toolCallId: ev.toolCallId,
        delta: sanitizeToolArgs(ev.argsSummary),
        timestamp: timestampMs,
      };
    case "tool.end":
      return {
        type: "TOOL_CALL_END",
        threadId,
        runId,
        toolCallId: ev.toolCallId,
        timestamp: timestampMs,
      };
    case "tool.result":
      return {
        type: "TOOL_CALL_RESULT",
        threadId,
        runId,
        toolCallId: ev.toolCallId,
        content: redactSensitiveText(ev.resultSummary, 512),
        timestamp: timestampMs,
      };
    case "state.snapshot":
      return {
        type: "STATE_SNAPSHOT",
        threadId,
        runId,
        snapshot: ev.snapshot,
        timestamp: timestampMs,
      };
  }
}

/** Traduz um evento AG-UI validado de volta para o contrato nativo do Lumen. */
export function agUiToNative(
  raw: unknown,
  envelope: LumenEnvelope,
): NativeLumenEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const ev = raw as Record<string, unknown>;
  if (!isKnownAgUiEventType(ev.type)) return null;
  if (typeof ev.threadId !== "string" || typeof ev.runId !== "string") {
    return null;
  }
  const env: LumenEnvelope = {
    ...envelope,
    threadId: ev.threadId,
    runId: ev.runId,
    timestampMs:
      typeof ev.timestamp === "number" ? ev.timestamp : envelope.timestampMs,
    source: "ag-ui",
  };

  switch (ev.type) {
    case "RUN_STARTED":
      return { kind: "run.started", envelope: env };
    case "RUN_FINISHED":
      if (ev.outcome !== "success" && ev.outcome !== "interrupt") return null;
      return {
        kind: "run.finished",
        envelope: env,
        outcome: ev.outcome,
        ...(typeof ev.interruptReason === "string"
          ? { interruptReason: redactSensitiveText(ev.interruptReason, 160) }
          : {}),
      };
    case "RUN_ERROR":
      if (typeof ev.message !== "string") return null;
      return {
        kind: "run.error",
        envelope: env,
        message: redactSensitiveText(ev.message, 240),
        ...(typeof ev.code === "string" ? { code: ev.code } : {}),
      };
    case "TEXT_MESSAGE_START":
      if (typeof ev.messageId !== "string") return null;
      return { kind: "message.start", envelope: env, messageId: ev.messageId };
    case "TEXT_MESSAGE_CONTENT":
      if (typeof ev.messageId !== "string" || typeof ev.delta !== "string") {
        return null;
      }
      return {
        kind: "message.delta",
        envelope: env,
        messageId: ev.messageId,
        delta: redactSensitiveText(ev.delta, 1024),
      };
    case "TEXT_MESSAGE_END":
      if (typeof ev.messageId !== "string") return null;
      return { kind: "message.end", envelope: env, messageId: ev.messageId };
    case "TOOL_CALL_START":
      if (
        typeof ev.toolCallId !== "string" ||
        typeof ev.toolCallName !== "string"
      ) {
        return null;
      }
      return {
        kind: "tool.start",
        envelope: env,
        toolCallId: ev.toolCallId,
        toolName: ev.toolCallName,
      };
    case "TOOL_CALL_ARGS":
      if (typeof ev.toolCallId !== "string" || typeof ev.delta !== "string") {
        return null;
      }
      return {
        kind: "tool.args",
        envelope: env,
        toolCallId: ev.toolCallId,
        argsSummary: sanitizeToolArgs(ev.delta),
      };
    case "TOOL_CALL_END":
      if (typeof ev.toolCallId !== "string") return null;
      return {
        kind: "tool.end",
        envelope: env,
        toolCallId: ev.toolCallId,
      };
    case "TOOL_CALL_RESULT":
      if (typeof ev.toolCallId !== "string" || typeof ev.content !== "string") {
        return null;
      }
      return {
        kind: "tool.result",
        envelope: env,
        toolCallId: ev.toolCallId,
        resultSummary: redactSensitiveText(ev.content, 512),
      };
    case "STATE_SNAPSHOT":
      if (!ev.snapshot || typeof ev.snapshot !== "object") return null;
      return {
        kind: "state.snapshot",
        envelope: env,
        snapshot: ev.snapshot as NativeLumenEvent extends {
          kind: "state.snapshot";
          snapshot: infer S;
        }
          ? S
          : never,
      };
  }
}
