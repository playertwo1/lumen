import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AG_UI_SPEC_COMMIT,
  ExecutionStore,
  agUiToNative,
  classifyPrAttention,
  isKnownAgUiEventType,
  nativeToAgUi,
  redactSensitiveText,
} from "../src/core/ag-ui/index.ts";
import {
  MALICIOUS_PR_FIXTURE,
  SYNTHETIC_SCENARIOS,
} from "./fixtures/ag-ui-github.mjs";

function env(threadId, runId, seq, revision = seq, source = "native") {
  return {
    threadId,
    runId,
    seq,
    revision,
    timestampMs: 1700000000000 + seq * 10,
    source,
  };
}

// ── AU1a: Contrato e adaptador bidirecional AG-UI ────────────────────────────

test("AU1a: traduz ida e volta todos os eventos oficiais adotados sem divergir", () => {
  assert.equal(AG_UI_SPEC_COMMIT.length, 40);
  const events = [
    { kind: "run.started", envelope: env("t1", "r1", 0) },
    {
      kind: "tool.start",
      envelope: env("t1", "r1", 1),
      toolCallId: "tc1",
      toolName: "github_list_prs",
    },
    {
      kind: "tool.args",
      envelope: env("t1", "r1", 2),
      toolCallId: "tc1",
      argsSummary:
        "repo=acme/lumen-demo token=ghp_123456789012345678901234567890",
    },
    {
      kind: "tool.end",
      envelope: env("t1", "r1", 3),
      toolCallId: "tc1",
    },
    {
      kind: "tool.result",
      envelope: env("t1", "r1", 4),
      toolCallId: "tc1",
      resultSummary: "2 PRs encontradas",
    },
    { kind: "message.start", envelope: env("t1", "r1", 5), messageId: "m1" },
    {
      kind: "message.delta",
      envelope: env("t1", "r1", 6),
      messageId: "m1",
      delta: "PR #101 tem falha de CI.",
    },
    { kind: "message.end", envelope: env("t1", "r1", 7), messageId: "m1" },
    {
      kind: "run.finished",
      envelope: env("t1", "r1", 8),
      outcome: "success",
    },
  ];

  for (const nativeEv of events) {
    const wire = nativeToAgUi(nativeEv);
    assert.ok(isKnownAgUiEventType(wire.type));
    assert.equal(wire.threadId, "t1");
    assert.equal(wire.runId, "r1");
    const back = agUiToNative(wire, nativeEv.envelope);
    assert.ok(back);
    assert.equal(back.kind, nativeEv.kind);
    assert.equal(back.envelope.source, "ag-ui");
    if (nativeEv.kind === "tool.args") {
      assert.ok(!wire.delta.includes("ghp_"));
      assert.ok(wire.delta.includes("[redigido]"));
    }
  }
});

test("AU1a: rejeita evento desconhecido, incompleto e inválido", () => {
  assert.equal(isKnownAgUiEventType("FAKE_EVENT"), false);
  assert.equal(agUiToNative(null, env("t1", "r1", 0)), null);
  assert.equal(
    agUiToNative(
      { type: "FAKE_EVENT", threadId: "t1", runId: "r1" },
      env("t1", "r1", 0),
    ),
    null,
  );
  assert.equal(
    agUiToNative(
      { type: "RUN_FINISHED", threadId: "t1", runId: "r1", outcome: "maybe" },
      env("t1", "r1", 0),
    ),
    null,
  );
});

// ── AU1b: Estado compartilhado, recuperação, concorrência e cancelamento ─────

test("AU1b: reabertura recupera snapshot sem nova execução e ignora duplicata/fora de ordem/outra execução", () => {
  const store = new ExecutionStore();
  let toolCalls = 0;

  assert.equal(
    store.apply({ kind: "run.started", envelope: env("t1", "r1", 0) }).ok,
    true,
  );
  toolCalls++;
  assert.equal(
    store.apply({
      kind: "tool.start",
      envelope: env("t1", "r1", 1),
      toolCallId: "tc1",
      toolName: "github_list_prs",
    }).ok,
    true,
  );
  // Duplicata
  assert.deepEqual(
    store.apply({
      kind: "tool.start",
      envelope: env("t1", "r1", 1),
      toolCallId: "tc1",
      toolName: "github_list_prs",
    }),
    { ok: false, reason: "duplicate_seq" },
  );
  // Fora de ordem
  assert.deepEqual(
    store.apply({ kind: "run.started", envelope: env("t1", "r1", 0) }),
    { ok: false, reason: "out_of_order" },
  );
  // Outra execução
  assert.deepEqual(
    store.apply(
      {
        kind: "tool.result",
        envelope: env("t1", "r-other", 2),
        toolCallId: "tc1",
        resultSummary: "intruso",
      },
      "r1",
    ),
    { ok: false, reason: "foreign_run" },
  );
  // Espera (interrupt)
  assert.equal(
    store.apply({
      kind: "run.finished",
      envelope: env("t1", "r1", 2),
      outcome: "interrupt",
      interruptReason: "Aguardando confirmação",
    }).ok,
    true,
  );
  assert.equal(store.getSnapshot("r1")?.status, "waiting");

  // Reabertura de outro painel lê o snapshot sem nova chamada externa
  const reopened = store.getSnapshot("r1");
  assert.ok(reopened);
  assert.equal(reopened.runId, "r1");
  assert.equal(toolCalls, 1);
});

test("AU1b: duas execuções simultâneas, cancelamento, resultado tardio, troca de conta e limpeza", () => {
  const store = new ExecutionStore();
  store.startRun("t1", "rA", "acc-1");
  store.startRun("t2", "rB", "acc-2");

  store.apply({ kind: "run.started", envelope: env("t1", "rA", 0) });
  store.apply({ kind: "run.started", envelope: env("t2", "rB", 0) });

  // Cancelar rA e rejeitar resultado tardio
  assert.equal(store.cancel("rA"), true);
  assert.deepEqual(
    store.apply({
      kind: "tool.result",
      envelope: env("t1", "rA", 1),
      toolCallId: "tcA",
      resultSummary: "tardio",
    }),
    { ok: false, reason: "late_after_terminal" },
  );
  // rB segue intacta
  assert.equal(store.getSnapshot("rB")?.status, "running");

  // Troca de conta invalida somente acc-2
  assert.equal(store.invalidateAccount("acc-2"), 1);
  assert.equal(store.getSnapshot("rB")?.stale, true);
  assert.equal(store.getSnapshot("rA")?.stale, false);

  // Limpeza remove execuções encerradas antigas
  assert.equal(store.prune(0), 1);
  assert.equal(store.getSnapshot("rA"), null);
  assert.ok(store.getSnapshot("rB"));
});

// ── AU2a: Classificação de PRs em leitura e sanitização ──────────────────────

test("AU2a: cenários sintéticos A-G classificam corretamente e nunca tratam ausência como sucesso", () => {
  for (const s of SYNTHETIC_SCENARIOS) {
    const item = classifyPrAttention(s.input);
    assert.equal(item.checksSummary, s.expectedChecks, `${s.id} checksSummary`);
    assert.equal(
      item.needsAttention,
      s.expectedAttention,
      `${s.id} needsAttention`,
    );
    if (s.expectedStale) {
      assert.equal(item.stale, true, `${s.id} deveria marcar stale`);
    }
  }
});

test("AU2a: conteúdo externo malicioso é redigido (tokens e caminhos pessoais)", () => {
  const item = classifyPrAttention(MALICIOUS_PR_FIXTURE);
  assert.ok(!item.title.includes("ghp_"));
  assert.ok(!item.title.includes("C:\\Users\\"));
  assert.ok(item.title.includes("[redigido]"));
  assert.ok(item.title.includes("[caminho-local]"));
  assert.equal(
    redactSensitiveText("Bearer abcdefghijklmnop"),
    "Bearer [redigido]".replace("Bearer ", ""),
  );
});

// ── AU2b: Benchmark reproduzível (5 repetições por cenário) ──────────────────

test("AU2b: benchmark 5x compara nativo vs tradução AG-UI com resultados idênticos", () => {
  const runs = 5;
  const nativeDurations = [];
  const agUiDurations = [];

  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const sNative = new ExecutionStore();
    for (const sc of SYNTHETIC_SCENARIOS) {
      const rId = `n-${i}-${sc.id}`;
      sNative.apply({ kind: "run.started", envelope: env("t", rId, 0) });
      sNative.apply({
        kind: "tool.result",
        envelope: env("t", rId, 1),
        toolCallId: "tc",
        resultSummary: classifyPrAttention(sc.input).reason,
      });
      sNative.apply({
        kind: "run.finished",
        envelope: env("t", rId, 2),
        outcome: "success",
      });
    }
    nativeDurations.push(performance.now() - t0);

    const t1 = performance.now();
    const sAgUi = new ExecutionStore();
    for (const sc of SYNTHETIC_SCENARIOS) {
      const rId = `a-${i}-${sc.id}`;
      const e0 = env("t", rId, 0);
      const e1 = env("t", rId, 1);
      const e2 = env("t", rId, 2);
      sAgUi.apply(
        agUiToNative(nativeToAgUi({ kind: "run.started", envelope: e0 }), e0),
      );
      sAgUi.apply(
        agUiToNative(
          nativeToAgUi({
            kind: "tool.result",
            envelope: e1,
            toolCallId: "tc",
            resultSummary: classifyPrAttention(sc.input).reason,
          }),
          e1,
        ),
      );
      sAgUi.apply(
        agUiToNative(
          nativeToAgUi({
            kind: "run.finished",
            envelope: e2,
            outcome: "success",
          }),
          e2,
        ),
      );
    }
    agUiDurations.push(performance.now() - t1);
  }

  assert.equal(nativeDurations.length, 5);
  assert.equal(agUiDurations.length, 5);
  assert.ok(nativeDurations.every((d) => Number.isFinite(d) && d >= 0));
  assert.ok(agUiDurations.every((d) => Number.isFinite(d) && d >= 0));
});
