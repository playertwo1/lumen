import type {
  EventValidationResult,
  ExecutionSnapshot,
  NativeLumenEvent,
} from "./types";

const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);

function createEmptySnapshot(
  threadId: string,
  runId: string,
  accountId: string | null = null,
): ExecutionSnapshot {
  return {
    threadId,
    runId,
    accountId,
    status: "idle",
    revision: 0,
    lastSeq: -1,
    progressText: "",
    partialText: "",
    items: [],
    activeToolCallId: null,
    errorMessage: null,
    errorCode: null,
    interruptReason: null,
    updatedAtMs: Date.now(),
    stale: false,
  };
}

/**
 * Redutor centralizado de execuções (AU1b), compartilhado entre chat, ilha, Hub e painel GitHub.
 * - O backend continua autoridade; a UI só lê snapshots sanitizados.
 * - Rejeita eventos duplicados, fora de ordem, de outra execução ou tardios após terminal.
 * - Reabrir qualquer painel lê `getSnapshot(runId)` sem re-executar ferramentas.
 */
export class ExecutionStore {
  private readonly runs = new Map<string, ExecutionSnapshot>();
  private readonly listeners = new Set<(snap: ExecutionSnapshot) => void>();

  startRun(
    threadId: string,
    runId: string,
    accountId: string | null = null,
  ): ExecutionSnapshot {
    const snap = createEmptySnapshot(threadId, runId, accountId);
    this.runs.set(runId, snap);
    this.emit(snap);
    return snap;
  }

  getSnapshot(runId: string): ExecutionSnapshot | null {
    const snap = this.runs.get(runId);
    return snap ? { ...snap, items: [...snap.items] } : null;
  }

  listRuns(): ExecutionSnapshot[] {
    return [...this.runs.values()].map((s) => ({ ...s, items: [...s.items] }));
  }

  cancel(runId: string, reason = "Cancelado pelo usuário"): boolean {
    const snap = this.runs.get(runId);
    if (!snap || TERMINAL_STATUSES.has(snap.status)) return false;
    snap.status = "cancelled";
    snap.activeToolCallId = null;
    snap.interruptReason = reason;
    snap.revision += 1;
    snap.updatedAtMs = Date.now();
    this.emit(snap);
    return true;
  }

  invalidateAccount(accountId: string): number {
    let count = 0;
    for (const snap of this.runs.values()) {
      if (snap.accountId === accountId && !snap.stale) {
        snap.stale = true;
        snap.revision += 1;
        snap.updatedAtMs = Date.now();
        this.emit(snap);
        count++;
      }
    }
    return count;
  }

  apply(
    event: NativeLumenEvent,
    expectedRunId?: string,
  ): EventValidationResult {
    const env = event.envelope;
    if (!env || typeof env.runId !== "string" || typeof env.seq !== "number") {
      return { ok: false, reason: "invalid_event" };
    }
    if (expectedRunId && env.runId !== expectedRunId) {
      return { ok: false, reason: "foreign_run" };
    }

    let snap = this.runs.get(env.runId);
    if (!snap) {
      if (event.kind !== "run.started" && event.kind !== "state.snapshot") {
        return { ok: false, reason: "foreign_run" };
      }
      snap = createEmptySnapshot(env.threadId, env.runId);
      this.runs.set(env.runId, snap);
    }

    if (TERMINAL_STATUSES.has(snap.status) && event.kind !== "state.snapshot") {
      return { ok: false, reason: "late_after_terminal" };
    }
    if (env.seq === snap.lastSeq) {
      return { ok: false, reason: "duplicate_seq" };
    }
    if (env.seq < snap.lastSeq) {
      return { ok: false, reason: "out_of_order" };
    }

    switch (event.kind) {
      case "run.started":
        snap.status = "running";
        snap.progressText = "Consultando…";
        break;
      case "run.finished":
        snap.activeToolCallId = null;
        if (event.outcome === "interrupt") {
          snap.status = "waiting";
          snap.interruptReason = event.interruptReason ?? "Aguardando ação";
        } else {
          snap.status = "completed";
          snap.progressText = "Concluído";
        }
        break;
      case "run.error":
        snap.activeToolCallId = null;
        snap.status = "failed";
        snap.errorMessage = event.message;
        snap.errorCode = event.code ?? null;
        break;
      case "message.start":
        snap.partialText = "";
        break;
      case "message.delta":
        snap.partialText += event.delta;
        break;
      case "message.end":
        break;
      case "tool.start":
        snap.activeToolCallId = event.toolCallId;
        snap.progressText = `Executando ${event.toolName}…`;
        break;
      case "tool.args":
        break;
      case "tool.end":
        snap.activeToolCallId = null;
        break;
      case "tool.result":
        snap.progressText = event.resultSummary;
        break;
      case "state.snapshot": {
        const incoming = event.snapshot;
        if (incoming.runId !== env.runId) {
          return { ok: false, reason: "foreign_run" };
        }
        Object.assign(snap, incoming, { items: [...incoming.items] });
        break;
      }
    }

    snap.lastSeq = env.seq;
    snap.revision = Math.max(snap.revision + 1, env.revision);
    snap.updatedAtMs = env.timestampMs;
    this.emit(snap);
    return { ok: true };
  }

  /** Remove execuções encerradas para manter baixo uso de memória. */
  prune(maxTerminal = 10): number {
    const terminal = [...this.runs.values()]
      .filter((s) => TERMINAL_STATUSES.has(s.status))
      .sort((a, b) => a.updatedAtMs - b.updatedAtMs);
    let removed = 0;
    while (terminal.length > maxTerminal) {
      const oldest = terminal.shift();
      if (!oldest) break;
      this.runs.delete(oldest.runId);
      removed++;
    }
    return removed;
  }

  subscribe(fn: (snap: ExecutionSnapshot) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(snap: ExecutionSnapshot): void {
    const copy = { ...snap, items: [...snap.items] };
    for (const fn of this.listeners) fn(copy);
  }
}
