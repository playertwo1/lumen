// Testes da fila unificada "Esperando você", TTL de 24h, corte de cota (<10%) e ações
// preparadas em checagens agendadas.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { calls, internals } from "./tauri.mjs";

const {
  ALL_SOURCES,
  EsperandoVoceBridge,
  buildQueueSummary,
  filterActions,
  formatExpiry,
  groupBySource,
  isActionExpired,
  isActionPending,
  quotaBadgeText,
  sourceLabel,
} = await import("../src/core/esperando-voce.ts");
const { falaDaInstrucao, rotuloAcaoProposta } = await import(
  "../src/core/falas.ts"
);
const { AvisosBridge } = await import("../src/core/avisos.ts");

const NOW = 1_765_500_000_000;
const DAY_MS = 24 * 60 * 60 * 1_000;

function makeItem(overrides = {}) {
  return {
    id: "pa-1",
    source: "email",
    kind: "open_mail_draft",
    title: "Responder Maria",
    context: "Fatura de dezembro",
    actionLabel: "Abrir rascunho",
    state: "awaiting",
    quotaState: "ready",
    createdAtMs: NOW - 60_000,
    expiresAtMs: NOW + DAY_MS,
    decisionToken: "tok-abc-123",
    draftPreview: "Olá Maria, recebi a fatura.",
    taskDraft: null,
    receipt: null,
    ...overrides,
  };
}

const originalInvoke = internals.invoke;
beforeEach(() => {
  calls.length = 0;
  internals.invoke = originalInvoke;
});

test("agrega todas as 5 origens na fila Esperando você com rótulos em pt-BR", () => {
  const items = [
    makeItem({ id: "e1", source: "email" }),
    makeItem({ id: "p1", source: "promise", kind: "create_task_proposal" }),
    makeItem({
      id: "w1",
      source: "watcher",
      kind: "follow_up_draft",
      quotaState: "deterministic",
      expiresAtMs: null,
    }),
    makeItem({
      id: "m1",
      source: "pre_meeting",
      kind: "inspect_target",
      quotaState: "deterministic",
      expiresAtMs: null,
    }),
    makeItem({
      id: "c1",
      source: "scheduled_check",
      kind: "create_task_proposal",
    }),
  ];

  const summary = buildQueueSummary(items, NOW);
  assert.equal(summary.totalPending, 5);
  for (const src of ALL_SOURCES) {
    assert.equal(summary.bySource[src], 1);
    assert.ok(sourceLabel(src).length > 0);
  }
  assert.equal(sourceLabel("pre_meeting"), "Antes da reunião");
  assert.equal(sourceLabel("scheduled_check"), "Checagem agendada");

  const grouped = groupBySource(items);
  assert.equal(grouped.watcher.length, 1);
  assert.equal(grouped.pre_meeting.length, 1);

  const onlyWatcher = filterActions(items, "watcher", NOW);
  assert.deepEqual(
    onlyWatcher.map((i) => i.id),
    ["w1"],
  );
});

test("expira rascunhos após 24h e ordena pendentes antes dos fechados/expirados", () => {
  const fresh = makeItem({
    id: "fresh",
    createdAtMs: NOW - 10_000,
    expiresAtMs: NOW + 2 * 3_600_000,
  });
  const expired = makeItem({
    id: "expired",
    createdAtMs: NOW - DAY_MS - 1_000,
    expiresAtMs: NOW - 1_000,
  });
  const decided = makeItem({
    id: "decided",
    state: "confirmed",
    decisionToken: null,
    receipt: {
      outcome: "confirmed",
      message: "Rascunho aberto.",
      atMs: NOW - 5_000,
    },
  });

  assert.equal(isActionExpired(fresh, NOW), false);
  assert.equal(isActionPending(fresh, NOW), true);
  assert.equal(isActionExpired(expired, NOW), true);
  assert.equal(isActionPending(expired, NOW), false);
  assert.equal(formatExpiry(expired.expiresAtMs, NOW), "Rascunho expirado");
  assert.equal(quotaBadgeText(expired, NOW), "Expirado (24h)");
  assert.equal(quotaBadgeText(fresh, NOW), "Expira em 2h");

  const sorted = filterActions([expired, decided, fresh], "all", NOW);
  assert.equal(sorted[0].id, "fresh");

  const summary = buildQueueSummary([expired, decided, fresh], NOW);
  assert.equal(summary.totalPending, 1);
  assert.equal(summary.expiredCount, 1);
});

test("sinaliza corte de cota abaixo de 10% (noQuota) e ações determinísticas sem IA", () => {
  const noQuotaItem = makeItem({
    id: "nq",
    quotaState: "noQuota",
    draftPreview: null,
    expiresAtMs: null,
  });
  const detItem = makeItem({
    id: "det",
    source: "watcher",
    quotaState: "deterministic",
    expiresAtMs: null,
  });

  assert.equal(quotaBadgeText(noQuotaItem, NOW), "Sem cota (<10%)");
  assert.equal(quotaBadgeText(detItem, NOW), "Sem IA");

  const summary = buildQueueSummary([noQuotaItem, detItem], NOW);
  assert.equal(summary.noQuotaCount, 1);
  assert.equal(summary.totalPending, 2);
});

test("checagem agendada com ação allowlisted exibe botão de confirmação de um clique", () => {
  const semAcao = falaDaInstrucao("Banco mandou aviso.", "inst-1");
  assert.deepEqual(semAcao.actions, ["abrirChat", "depois", "menosDisso"]);
  assert.equal(semAcao.confirmLabel, undefined);

  const comTarefa = falaDaInstrucao("Boleto vence hoje.", "inst-1", {
    acao: { tipo: "criar_tarefa", titulo: "Pagar boleto", data: "2026-12-15" },
    actionId: "pa-9",
    decisionToken: "tok-xyz",
  });
  assert.deepEqual(comTarefa.actions, [
    "confirmarAcao",
    "depois",
    "menosDisso",
  ]);
  assert.equal(comTarefa.confirmLabel, "Criar tarefa");
  assert.equal(comTarefa.actionId, "pa-9");
  assert.equal(comTarefa.decisionToken, "tok-xyz");

  assert.equal(
    rotuloAcaoProposta({
      tipo: "rascunho_whatsapp",
      destino: "Ana",
      rascunho: "Oi!",
    }),
    "Preparar resposta",
  );
  assert.equal(
    rotuloAcaoProposta({
      tipo: "rascunho_email",
      destino: "banco@sintetico.test",
      assunto: "Re: Fatura",
      rascunho: "Recebido.",
    }),
    "Abrir rascunho",
  );
});

test("pontes Tauri chamam os comandos corretos com token de uso único", async () => {
  const invoked = [];
  internals.invoke = async (cmd, args) => {
    invoked.push([cmd, args]);
    if (cmd === "prepared_actions_list") return [makeItem()];
    if (cmd === "prepared_actions_execute")
      return { card: makeItem({ state: "confirmed" }), nextRoute: null };
    if (cmd === "prepared_actions_dismiss")
      return makeItem({ state: "denied" });
    if (cmd === "kanban_mail_prepare_draft")
      return {
        id: "m-1",
        status: "noQuota",
        draft: null,
        draftExpiresAt: null,
      };
    if (cmd === "proativo_promise_prepare_reply") return { avisos: [] };
    return null;
  };

  const list = await EsperandoVoceBridge.list();
  assert.equal(list.ok, true);
  await EsperandoVoceBridge.execute("pa-1", "tok-abc-123");
  await EsperandoVoceBridge.dismiss("pa-1", "tok-abc-123");
  await EsperandoVoceBridge.prepareMailDraft("m-1");
  await AvisosBridge.preparePromiseReply("pr-1");

  assert.deepEqual(invoked, [
    ["prepared_actions_list", {}],
    ["prepared_actions_execute", { id: "pa-1", token: "tok-abc-123" }],
    ["prepared_actions_dismiss", { id: "pa-1", token: "tok-abc-123" }],
    ["kanban_mail_prepare_draft", { id: "m-1" }],
    ["proativo_promise_prepare_reply", { id: "pr-1" }],
  ]);
});
