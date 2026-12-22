// Testes da fila unificada "Esperando você", TTL de 24h, corte de cota (<10%) e ações
// preparadas em checagens agendadas.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush, makeCtxFor } from "./helpers.mjs";
import { calls, internals } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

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
  routineRiskLabel,
  sourceLabel,
} = await import("../src/core/esperando-voce.ts");
const { paneError, paneLoading, paneReady } = await import(
  "../src/core/async-pane.ts"
);
const { buildEsperandoVoceQueue } = await import(
  "../src/views/esperando-voce.ts"
);
const { diaTab } = await import("../src/painel/aba-dia.ts");
const { avisosPage } = await import("../src/hub/pages/avisos.ts");
const { falaDaInstrucao, rotuloAcaoProposta } = await import(
  "../src/core/falas.ts"
);
const { AvisosBridge } = await import("../src/core/avisos.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");
const makeCtx = makeCtxFor(root);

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

test("agrega todas as 6 origens na fila Esperando você com rótulos em pt-BR", () => {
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
    makeItem({
      id: "d1",
      source: "daily_briefing",
      kind: "follow_up_draft",
      quotaState: "deterministic",
      actionLabel: "Cobrar",
    }),
    makeItem({
      id: "pm1",
      source: "post_meeting",
      kind: "create_task_proposal",
      quotaState: "deterministic",
      actionLabel: "Criar tarefa",
    }),
    makeItem({
      id: "mem1",
      source: "memory",
      kind: "confirm_memory",
      quotaState: "deterministic",
      expiresAtMs: null,
      actionLabel: "Confirmar",
      memoryProposal: {
        memoryId: "mem-1111222233334444",
        subject: "Horário de foco",
        value: "costuma ativar foco pela manhã",
        category: "rotina",
        distinctDays: 3,
      },
    }),
  ];

  const summary = buildQueueSummary(items, NOW);
  assert.equal(summary.totalPending, 8);
  for (const src of ALL_SOURCES) {
    assert.equal(summary.bySource[src], 1);
    assert.ok(sourceLabel(src).length > 0);
  }
  assert.equal(sourceLabel("pre_meeting"), "Antes da reunião");
  assert.equal(sourceLabel("post_meeting"), "Pós-reunião");
  assert.equal(sourceLabel("scheduled_check"), "Checagem agendada");
  assert.equal(sourceLabel("daily_briefing"), "Resumo do dia");
  assert.equal(sourceLabel("memory"), "Memória");

  const grouped = groupBySource(items);
  assert.equal(grouped.watcher.length, 1);
  assert.equal(grouped.pre_meeting.length, 1);
  assert.equal(grouped.post_meeting.length, 1);
  assert.equal(grouped.daily_briefing.length, 1);

  const onlyBriefing = filterActions(items, "daily_briefing", NOW);
  assert.deepEqual(
    onlyBriefing.map((i) => i.id),
    ["d1"],
  );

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
    if (cmd === "prepared_actions_reprepare")
      return makeItem({ state: "awaiting", decisionToken: "tok-fresh-456" });
    if (cmd === "prepared_actions_confirm_task")
      return {
        card: makeItem({ state: "confirmed", decisionToken: null }),
        task: { id: "t-1", text: "Pagar boleto", due_date: "2026-12-20" },
      };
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
  await EsperandoVoceBridge.reprepare("pa-1");
  await EsperandoVoceBridge.confirmTask("pa-1", "tok-abc-123", {
    text: "Pagar boleto",
    due_date: "2026-12-20",
  });
  await EsperandoVoceBridge.prepareMailDraft("m-1");
  await AvisosBridge.preparePromiseReply("pr-1");

  assert.deepEqual(invoked, [
    ["prepared_actions_list", {}],
    ["prepared_actions_execute", { id: "pa-1", token: "tok-abc-123" }],
    ["prepared_actions_dismiss", { id: "pa-1", token: "tok-abc-123" }],
    ["prepared_actions_reprepare", { id: "pa-1" }],
    [
      "prepared_actions_confirm_task",
      {
        id: "pa-1",
        token: "tok-abc-123",
        input: { text: "Pagar boleto", due_date: "2026-12-20" },
      },
    ],
    ["kanban_mail_prepare_draft", { id: "m-1" }],
    ["proativo_promise_prepare_reply", { id: "pr-1" }],
  ]);
});

test("cartão expirado mostra Preparar novo rascunho para e-mail e Dispensar para todos", () => {
  const expiredMail = makeItem({
    id: "exp-mail",
    kind: "open_mail_draft",
    quotaState: "expired",
    expiresAtMs: null,
    draftPreview: null,
  });
  const expiredWa = makeItem({
    id: "exp-wa",
    source: "promise",
    kind: "whats_app_approval_draft",
    state: "expired",
    quotaState: "expired",
    decisionToken: null,
    expiresAtMs: NOW - 1_000,
    draftPreview: null,
  });
  const reprepared = [];
  const dismissed = [];

  const el = buildEsperandoVoceQueue({
    items: [expiredMail, expiredWa],
    nowMs: NOW,
    filter: "all",
    onFilter: () => {},
    onExecute: () => {},
    onDismiss: (item) => dismissed.push(item.id),
    onReprepare: (item) => reprepared.push(item.id),
    onConfirmTask: async () => {},
  });

  const buttons = el.find("button");
  const labels = buttons.map((b) => b.textContent);
  assert.equal(
    labels.filter((l) => l === "Preparar novo rascunho").length,
    1,
    "apenas open_mail_draft expirado exibe Preparar novo rascunho",
  );
  assert.equal(
    labels.filter((l) => l === "Dispensar").length,
    2,
    "todos os cartões expirados exibem Dispensar",
  );

  buttons.find((b) => b.textContent === "Preparar novo rascunho").fire("click");
  for (const b of buttons.filter((b) => b.textContent === "Dispensar")) {
    b.fire("click");
  }
  assert.deepEqual(reprepared, ["exp-mail"]);
  assert.deepEqual(dismissed, ["exp-mail", "exp-wa"]);
});

test("erro de carregamento mostra banner role=alert com Tentar de novo e loading mostra Carregando…", () => {
  let retries = 0;
  const errEl = buildEsperandoVoceQueue({
    items: [],
    nowMs: NOW,
    filter: "all",
    loadError: "Falha temporária no backend.",
    onRetry: () => {
      retries += 1;
    },
    onFilter: () => {},
    onExecute: () => {},
    onDismiss: () => {},
    onConfirmTask: async () => {},
  });

  const alert = errEl
    .find("div")
    .find((n) => n.getAttribute("role") === "alert");
  assert.ok(alert, "banner de erro usa role=alert");
  assert.match(alert.textContent, /Falha temporária no backend/);
  const retryBtn = errEl
    .find("button")
    .find((b) => b.textContent === "Tentar de novo");
  assert.ok(retryBtn, "botão Tentar de novo presente");
  retryBtn.fire("click");
  assert.equal(retries, 1);

  const loadEl = buildEsperandoVoceQueue({
    items: [],
    nowMs: NOW,
    filter: "all",
    loading: true,
    onFilter: () => {},
    onExecute: () => {},
    onDismiss: () => {},
    onConfirmTask: async () => {},
  });
  assert.match(loadEl.textContent, /Carregando…/);
});

test("busyIds desabilita todos os botões do cartão em andamento e impede cliques repetidos", () => {
  const executed = [];
  const dismissed = [];
  const reprepared = [];
  const pending = makeItem({ id: "busy-pending" });
  const expired = makeItem({
    id: "busy-expired",
    quotaState: "expired",
    expiresAtMs: null,
  });

  const el = buildEsperandoVoceQueue({
    items: [pending, expired],
    nowMs: NOW,
    filter: "all",
    busyIds: new Set(["busy-pending", "busy-expired"]),
    onFilter: () => {},
    onExecute: (i) => executed.push(i.id),
    onDismiss: (i) => dismissed.push(i.id),
    onReprepare: (i) => reprepared.push(i.id),
    onConfirmTask: async () => {},
  });

  const buttons = el.find("button");
  assert.equal(buttons.length, 4);
  for (const btn of buttons) {
    assert.equal(btn.getAttribute("aria-disabled"), "true");
    assert.equal(Boolean(btn.disabled), false);
    btn.fire("click");
  }
  assert.deepEqual(executed, []);
  assert.deepEqual(dismissed, []);
  assert.deepEqual(reprepared, []);
  assert.match(el.textContent, /Processando…/);
});

test("Meu dia exibe subtítulo Prontos para um clique, recolhe vazio em linha única e propaga erro/retry", () => {
  const baseDia = {
    now: NOW,
    agenda: { destaque: null, lista: [] },
    agendaState: "ligada",
    permissaoCard: null,
    precisa: [],
    agentes: [],
    openPrecisa: () => {},
    openAgente: () => {},
    onEsperandoFilter: () => {},
    onEsperandoExecute: () => {},
    onEsperandoDismiss: () => {},
    onEsperandoReprepare: () => {},
    onEsperandoConfirmTask: async () => {},
    onEsperandoConfirmMemory: () => {},
    onEsperandoEditMemory: async () => {},
    onEsperandoForgetMemory: () => {},
    onEsperandoAskLumen: () => {},
  };

  const emptyView = diaTab({
    ...baseDia,
    esperando: paneReady([]),
  });
  assert.match(emptyView.textContent, /Prontos para um clique/);
  assert.match(emptyView.textContent, /Nada esperando você agora\./);
  const emptySection = emptyView
    .find("section")
    .find((s) => s.className.includes("ev-queue-empty"));
  assert.ok(emptySection, "estado vazio compacto aplica .ev-queue-empty");

  let retried = 0;
  const errView = diaTab({
    ...baseDia,
    esperando: paneError("Sem resposta do serviço."),
    retryEsperando: () => {
      retried += 1;
    },
  });
  assert.match(errView.textContent, /Sem resposta do serviço\./);
  errView
    .find("button")
    .find((b) => b.textContent === "Tentar de novo")
    .fire("click");
  assert.equal(retried, 1);

  const loadingView = diaTab({
    ...baseDia,
    esperando: paneLoading(),
  });
  assert.match(loadingView.textContent, /Carregando…/);
});

test("Hub Avisos mostra erro + Tentar de novo, guarda duplo clique e confirma tarefa de forma transacional", async () => {
  let listCalls = 0;
  let failList = true;
  let resolveExec;
  const execCalls = [];
  const confirmCalls = [];
  let failFirstConfirm = true;

  const liveNow = Date.now();
  const mailCard = makeItem({
    id: "pa-mail",
    title: "E-mail de Ana",
    createdAtMs: liveNow - 60_000,
    expiresAtMs: liveNow + DAY_MS,
  });
  const taskCard = makeItem({
    id: "pa-task",
    source: "promise",
    kind: "create_task_proposal",
    title: "Enviar contrato",
    actionLabel: "Criar tarefa",
    decisionToken: "tok-task-1",
    createdAtMs: liveNow - 30_000,
    expiresAtMs: null,
    draftPreview: null,
    taskDraft: {
      title: "Enviar contrato",
      dueDate: "2026-12-20",
      dateNote: null,
    },
  });

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "proativo_view") {
      return {
        avisos: [],
        held: [],
        promises: [],
        chats: [],
        quietStart: 22,
        quietEnd: 7,
        isQuiet: false,
        autoPaused: false,
        defaultHours: 4,
        groupHours: 2,
        brain: "ok",
      };
    }
    if (cmd === "prepared_actions_list") {
      listCalls += 1;
      if (failList) throw "falha temporária";
      return [mailCard, taskCard];
    }
    if (cmd === "prepared_actions_execute") {
      execCalls.push(args);
      return await new Promise((resolve) => {
        resolveExec = () =>
          resolve({
            card: { ...mailCard, state: "confirmed", decisionToken: null },
            nextRoute: null,
          });
      });
    }
    if (cmd === "prepared_actions_confirm_task") {
      confirmCalls.push(args);
      if (failFirstConfirm) {
        failFirstConfirm = false;
        throw "erro ao gravar tarefa";
      }
      return {
        card: {
          ...taskCard,
          state: "confirmed",
          decisionToken: null,
          receipt: {
            outcome: "confirmed",
            message: "Tarefa salva após sua confirmação.",
            atMs: NOW,
          },
        },
        task: {
          id: "t-99",
          text: args.input.text,
          due_date: args.input.due_date,
        },
      };
    }
    return undefined;
  };

  const page = root();
  await avisosPage(page, makeCtx());
  await flush();

  // Falha inicial exibe banner de erro e botão Tentar de novo.
  assert.equal(listCalls, 1);
  assert.match(page.textContent, /falha temporária/);
  failList = false;
  page
    .find("button")
    .find((b) => b.textContent === "Tentar de novo")
    .fire("click");
  await flush();
  assert.equal(listCalls, 2);
  assert.match(page.textContent, /E-mail de Ana/);

  // Duplo clique rápido em Abrir rascunho dispara no máximo 1 chamada IPC.
  const openBtn = page
    .find("button")
    .find((b) => b.textContent === "Abrir rascunho");
  openBtn.fire("click");
  openBtn.fire("click");
  assert.equal(execCalls.length, 1);
  resolveExec();
  await flush();

  // Confirmação de tarefa usa prepared_actions_confirm_task; falha mantém formulário e token para nova tentativa.
  page
    .find("button")
    .find((b) => b.textContent === "Criar tarefa")
    .fire("click");
  const confirmBtn = page
    .find("button")
    .find((b) => b.textContent === "Confirmar tarefa");
  assert.ok(confirmBtn);
  confirmBtn.fire("click");
  await flush();
  assert.equal(confirmCalls.length, 1);
  assert.equal(confirmCalls[0].token, "tok-task-1");
  assert.equal(confirmBtn.disabled, false, "botão reabilitado após falha");

  // Nova tentativa envia o mesmo token e conclui.
  confirmBtn.fire("click");
  await flush();
  assert.equal(confirmCalls.length, 2);
  assert.equal(confirmCalls[1].token, "tok-task-1");
});

test("esperando-voce.css define estilos compartilhados e painel.css remove regras .ev-* duplicadas", () => {
  const viewTs = readFileSync(
    new URL("../src/views/esperando-voce.ts", import.meta.url),
    "utf8",
  );
  const viewCss = readFileSync(
    new URL("../src/views/esperando-voce.css", import.meta.url),
    "utf8",
  );
  const painelCss = readFileSync(
    new URL("../src/painel/painel.css", import.meta.url),
    "utf8",
  );

  assert.match(
    viewTs,
    /^import\s+["']\.\/esperando-voce\.css["'];/m,
    "esperando-voce.ts deve importar ./esperando-voce.css",
  );

  const requiredSelectors = [
    /^\.ev-queue\s*\{/m,
    /^\.ev-head\s*\{/m,
    /^\.ev-count\s*\{/m,
    /^\.ev-subtitle\s*\{/m,
    /^\.ev-empty-inline\s*\{/m,
    /^\.ev-error\s*\{/m,
    /^\.ev-meta\s*\{/m,
    /^\.ev-badge\s*\{/m,
    /^\.ev-ttl\s*\{/m,
    /^\.ev-card\[data-state="expired"\]\s+\.ev-ttl\s*\{/m,
    /^\.ev-body\s*\{/m,
    /^\.ev-preview\s*\{/m,
    /^\.ev-note\s*\{/m,
    /^\.ev-receipt\s*\{/m,
    /^\.ev-busy\s*\{/m,
    /^\.ev-task-form\s*\{/m,
    /^\.ev-form-row\s*\{/m,
    /^\.ev-form-actions\s*\{/m,
    /^\.ev-queue-compact\s+\.pn-dia-row\.ev-card\s*\{/m,
  ];
  for (const re of requiredSelectors) {
    assert.match(
      viewCss,
      re,
      `esperando-voce.css deve definir regra compatível com ${re}`,
    );
  }

  assert.match(
    painelCss,
    /\.pn-dia\s+\.pn-col\s*>\s*\.ev-queue/,
    "painel.css deve manter o layout de coluna .pn-dia .pn-col > .ev-queue",
  );
  for (const removed of [
    /\.pn-dia\s+\.ev-subtitle\s*\{/,
    /\.pn-dia\s+\.ev-empty-inline\s*\{/,
    /\.pn-dia\s+\.ev-error\s*\{/,
    /\.pn-dia\s+\.ev-busy\s*\{/,
    /\.pn-dia\s+\.ev-meta\s*\{/,
    /\.pn-dia\s+\.ev-badge\s*\{/,
    /\.pn-dia\s+\.ev-ttl\s*\{/,
    /\.pn-dia\s+\.ev-card\[data-state="expired"\]\s+\.ev-ttl\s*\{/,
    /\.pn-dia\s+\.ev-preview\s*\{/,
    /\.pn-dia\s+\.ev-receipt\s*\{/,
  ]) {
    assert.doesNotMatch(
      painelCss,
      removed,
      `painel.css não deve duplicar ${removed}`,
    );
  }
});

test("modo compacto usa classes .ev-* autocontidas sem .hub-note nem .av-actions e modo completo preserva controles nativos do Hub", () => {
  const items = [
    makeItem({
      id: "c-task",
      source: "promise",
      kind: "create_task_proposal",
      title: "Enviar contrato",
      actionLabel: "Criar tarefa",
      quotaState: "noQuota",
      draftPreview: null,
      taskDraft: {
        title: "Enviar contrato",
        dueDate: "2026-12-20",
        dateNote: "Prazo sugerido pela conversa.",
      },
    }),
    makeItem({
      id: "c-busy",
      title: "Responder Maria",
      draftPreview: "Olá Maria, recebi a fatura.",
    }),
    makeItem({
      id: "c-expired",
      title: "Rascunho antigo",
      quotaState: "expired",
      expiresAtMs: NOW - 1_000,
      draftPreview: null,
    }),
    makeItem({
      id: "c-receipt",
      title: "Já confirmado",
      state: "confirmed",
      decisionToken: null,
      receipt: { outcome: "confirmed", message: "Rascunho aberto.", atMs: NOW },
    }),
  ];

  function collectClasses(node, acc = []) {
    if (node.className) acc.push(node.className);
    for (const child of node.childNodes ?? []) collectClasses(child, acc);
    return acc;
  }

  const compactEl = buildEsperandoVoceQueue({
    items,
    nowMs: NOW,
    filter: "all",
    compact: true,
    busyIds: new Set(["c-busy"]),
    onFilter: () => {},
    onExecute: () => {},
    onDismiss: () => {},
    onReprepare: () => {},
    onConfirmTask: async () => {},
  });
  compactEl
    .find("button")
    .find((b) => b.textContent === "Criar tarefa")
    .fire("click");

  const compactClasses = collectClasses(compactEl);
  assert.ok(
    compactClasses.every((c) => !/\bhub-note\b/.test(c)),
    `modo compacto não deve emitir .hub-note: ${compactClasses.join(" | ")}`,
  );
  assert.ok(
    compactClasses.every((c) => !/\bav-actions\b/.test(c)),
    `modo compacto não deve emitir .av-actions: ${compactClasses.join(" | ")}`,
  );
  assert.ok(compactClasses.some((c) => /\bev-note\b/.test(c)));
  assert.ok(compactClasses.some((c) => /\bev-note\b.*\bev-ttl\b/.test(c)));
  assert.ok(compactClasses.some((c) => /\bev-note\b.*\bev-receipt\b/.test(c)));
  assert.ok(compactClasses.some((c) => /\bev-note\b.*\bev-busy\b/.test(c)));
  assert.ok(compactClasses.some((c) => /\bev-form-row\b/.test(c)));
  assert.ok(compactClasses.some((c) => /\bev-form-actions\b/.test(c)));
  assert.ok(compactClasses.some((c) => /\bpn-dia-input\b/.test(c)));
  assert.ok(compactClasses.some((c) => /\bpn-btn\b/.test(c)));

  const hubEl = buildEsperandoVoceQueue({
    items,
    nowMs: NOW,
    filter: "all",
    compact: false,
    busyIds: new Set(["c-busy"]),
    onFilter: () => {},
    onExecute: () => {},
    onDismiss: () => {},
    onReprepare: () => {},
    onConfirmTask: async () => {},
  });
  hubEl
    .find("button")
    .find((b) => b.textContent === "Criar tarefa")
    .fire("click");

  const hubClasses = collectClasses(hubEl);
  assert.ok(hubClasses.some((c) => /\bev-head\b/.test(c)));
  assert.ok(hubClasses.some((c) => /\bev-count\b/.test(c)));
  assert.ok(hubClasses.some((c) => /\bev-body\b/.test(c)));
  assert.ok(hubClasses.some((c) => /\bev-preview\b/.test(c)));
  assert.ok(hubClasses.some((c) => /\bev-form-row\b/.test(c)));
  assert.ok(hubClasses.some((c) => /\bev-form-actions\b/.test(c)));
  assert.ok(hubClasses.some((c) => /\bav-card\b/.test(c)));
  assert.ok(hubClasses.some((c) => /\bhub-input\b/.test(c)));
  assert.ok(hubClasses.some((c) => /\bhub-btn\b/.test(c)));
});

test("cartão routine_step exibe nome da rotina, resumo da ferramenta, indicador de risco e ações de confirmar/dispensar", () => {
  assert.equal(routineRiskLabel("low"), "Risco baixo");
  assert.equal(routineRiskLabel("medium"), "Risco médio");
  assert.equal(routineRiskLabel("high"), "Risco alto");

  const executed = [];
  const dismissed = [];
  const mediumCard = makeItem({
    id: "pa-rt-1",
    source: "scheduled_check",
    kind: "routine_step",
    title: "Revisão matinal — passo 2",
    context: "tarefas_concluir: Marcar tarefa como concluída",
    actionLabel: "Confirmar passo",
    quotaState: "deterministic",
    expiresAtMs: NOW + 12 * 3_600_000,
    decisionToken: "tok-rt-1",
    draftPreview:
      "Marcar tarefa como concluída\ntarefas_buscar: 1 tarefa(s) (Pagar conta).",
    routineStep: {
      routineName: "Revisão matinal",
      stepNumber: 2,
      toolId: "tarefas_concluir",
      risk: "medium",
      summary: "Marcar tarefa como concluída",
      resumos: ["tarefas_buscar: 1 tarefa(s) (Pagar conta)."],
      remainingCount: 1,
    },
  });
  const highCard = makeItem({
    id: "pa-rt-2",
    source: "watcher",
    kind: "routine_step",
    title: "Envio automático — passo 1",
    context: "enviar_formulario: Enviar formulário de status",
    actionLabel: "Confirmar passo",
    quotaState: "deterministic",
    expiresAtMs: NOW + 6 * 3_600_000,
    decisionToken: "tok-rt-2",
    draftPreview: "Enviar formulário de status",
    routineStep: {
      routineName: "Envio automático",
      stepNumber: 1,
      toolId: "enviar_formulario",
      risk: "high",
      summary: "Enviar formulário de status",
      remainingCount: 0,
    },
  });
  const expiredCard = makeItem({
    id: "pa-rt-exp",
    source: "scheduled_check",
    kind: "routine_step",
    title: "Rotina antiga — passo 2",
    context: "orbit_complete: Concluir compromisso",
    actionLabel: "Confirmar passo",
    quotaState: "deterministic",
    expiresAtMs: NOW - 1_000,
    decisionToken: null,
    draftPreview: null,
    routineStep: {
      routineName: "Rotina antiga",
      stepNumber: 2,
      toolId: "orbit_complete",
      risk: "medium",
      summary: "Concluir compromisso",
      remainingCount: 0,
    },
  });

  assert.equal(quotaBadgeText(mediumCard, NOW), "Expira em 12h");
  assert.equal(quotaBadgeText(expiredCard, NOW), "Expirado (24h)");

  const el = buildEsperandoVoceQueue({
    items: [mediumCard, highCard, expiredCard],
    nowMs: NOW,
    filter: "all",
    onFilter: () => {},
    onExecute: (item) => executed.push(item.id),
    onDismiss: (item) => dismissed.push(item.id),
    onConfirmTask: async () => {},
  });

  const allText = el.textContent;
  assert.ok(allText.includes("Revisão matinal — passo 2"));
  assert.ok(allText.includes("tarefas_concluir: Marcar tarefa como concluída"));
  assert.ok(allText.includes("Risco médio"));
  assert.ok(allText.includes("Risco alto"));
  assert.ok(allText.includes("Mais 1 passo depois deste não roda sozinho."));
  assert.ok(allText.includes("Confirmação expirada após 24 horas."));

  const confirmBtns = el
    .find("button")
    .filter((b) => b.textContent === "Confirmar passo");
  assert.equal(confirmBtns.length, 2);
  confirmBtns[0].fire("click");
  assert.deepEqual(executed, ["pa-rt-1"]);

  const dismissBtns = el
    .find("button")
    .filter((b) => b.textContent === "Dispensar");
  assert.equal(dismissBtns.length, 3);
  dismissBtns[1].fire("click");
  assert.deepEqual(dismissed, ["pa-rt-2"]);
});

test("filtro de origem ausente em activeSources cai para all e exibe itens restantes sem tela vazia", () => {
  const remainingPromise = makeItem({
    id: "p-only",
    source: "promise",
    title: "Promessa restante",
  });

  // Caso 1: apenas 1 origem restante (barra de filtros oculta), filtro obsoleto "email" cai para "all".
  const singleSourceEl = buildEsperandoVoceQueue({
    items: [remainingPromise],
    nowMs: NOW,
    filter: "email",
    onFilter: () => {},
    onExecute: () => {},
    onDismiss: () => {},
    onConfirmTask: async () => {},
  });
  assert.match(singleSourceEl.textContent, /Promessa restante/);
  assert.doesNotMatch(singleSourceEl.textContent, /Nada esperando você agora/);

  // Caso 2: 2 origens restantes (barra visível), filtro obsoleto "email" cai para "all" e marca chip "Tudo".
  const remainingWatcher = makeItem({
    id: "w-only",
    source: "watcher",
    title: "Alerta do vigia",
    quotaState: "deterministic",
    expiresAtMs: null,
  });
  const multiSourceEl = buildEsperandoVoceQueue({
    items: [remainingPromise, remainingWatcher],
    nowMs: NOW,
    filter: "email",
    onFilter: () => {},
    onExecute: () => {},
    onDismiss: () => {},
    onConfirmTask: async () => {},
  });
  assert.match(multiSourceEl.textContent, /Promessa restante/);
  assert.match(multiSourceEl.textContent, /Alerta do vigia/);
  const tudoBtn = multiSourceEl
    .find("button")
    .find((b) => b.textContent === "Tudo");
  assert.ok(tudoBtn, "chip Tudo presente");
  assert.equal(tudoBtn.getAttribute("aria-pressed"), "true");
});

test("recibos em estados terminais não expirados (confirmed, denied, failed) nunca viram expirados após 24h", () => {
  const pastExpiry = NOW - 60_000;
  const confirmed = makeItem({
    id: "term-confirmed",
    state: "confirmed",
    decisionToken: null,
    expiresAtMs: pastExpiry,
    receipt: {
      outcome: "confirmed",
      message: "Rascunho aberto.",
      atMs: NOW - DAY_MS,
    },
  });
  const denied = makeItem({
    id: "term-denied",
    state: "denied",
    quotaState: "expired",
    decisionToken: null,
    expiresAtMs: pastExpiry,
    receipt: { outcome: "denied", message: "Dispensado.", atMs: NOW - DAY_MS },
  });
  const failed = makeItem({
    id: "term-failed",
    state: "failed",
    decisionToken: null,
    expiresAtMs: pastExpiry,
    receipt: { outcome: "failed", message: "Falhou.", atMs: NOW - DAY_MS },
  });

  assert.equal(isActionExpired(confirmed, NOW), false);
  assert.equal(isActionExpired(denied, NOW), false);
  assert.equal(isActionExpired(failed, NOW), false);

  const summary = buildQueueSummary([confirmed, denied, failed], NOW);
  assert.equal(summary.expiredCount, 0);
  assert.equal(summary.totalPending, 0);

  const el = buildEsperandoVoceQueue({
    items: [confirmed],
    nowMs: NOW,
    filter: "all",
    onFilter: () => {},
    onExecute: () => {},
    onDismiss: () => {},
    onConfirmTask: async () => {},
  });
  const card = el.find("div").find((d) => d.className.includes("ev-card"));
  assert.equal(card.getAttribute("data-state"), "confirmed");
  assert.match(el.textContent, /Rascunho aberto\./);
  assert.equal(
    el.find("span").filter((s) => s.className.includes("ev-count")).length,
    0,
    "confirmed antigo não infla actionableCount",
  );
});

test("esperando-voce.css estiliza wrappers .ev-form-row > .hub-field e .hub-field-label nos modos normal e compacto", () => {
  const viewCss = readFileSync(
    new URL("../src/views/esperando-voce.css", import.meta.url),
    "utf8",
  );
  assert.match(viewCss, /\.ev-form-row\s*>\s*\.hub-field\s*\{/);
  assert.match(
    viewCss,
    /\.ev-form-row\s*>\s*\.hub-field:has\(>\s*input\[type="text"\]\)\s*\{/,
  );
  assert.match(
    viewCss,
    /\.ev-form-row\s*>\s*\.hub-field:has\(>\s*input\[type="date"\]\)\s*\{/,
  );
  assert.match(
    viewCss,
    /\.ev-form-row\s*>\s*\.hub-field\s*>\s*\.hub-field-label\s*\{/,
  );
  assert.match(
    viewCss,
    /\.ev-queue-compact\s+\.ev-form-row\s*>\s*\.hub-field:has\(>\s*input\[type="text"\]\)\s*\{/,
  );
  assert.match(
    viewCss,
    /\.ev-queue-compact\s+\.ev-form-row\s*>\s*\.hub-field:has\(>\s*input\[type="date"\]\)\s*\{/,
  );
  assert.match(
    viewCss,
    /\.ev-queue-compact\s+\.ev-form-row\s*>\s*\.hub-field\s*>\s*\.hub-field-label\s*\{/,
  );
});

test("EsperandoVoceBridge.snooze e presets Depois em cartões pendentes respeitam foco e duração", async () => {
  const invoked = [];
  internals.invoke = async (cmd, args) => {
    invoked.push([cmd, args]);
    if (cmd === "prepared_actions_snooze") {
      return makeItem({ id: args.id });
    }
    return null;
  };

  const res = await EsperandoVoceBridge.snooze(
    "pa-1",
    "tok-abc-123",
    3_600_000,
  );
  assert.equal(res.ok, true);
  assert.deepEqual(invoked, [
    [
      "prepared_actions_snooze",
      { id: "pa-1", token: "tok-abc-123", durationMs: 3_600_000 },
    ],
  ]);

  const snoozed = [];
  const item = makeItem({ id: "pa-snooze" });
  const container = root();
  document.body.append(container);
  const queue = buildEsperandoVoceQueue({
    items: [item],
    nowMs: NOW,
    filter: "all",
    onFilter: () => {},
    onExecute: () => {},
    onDismiss: () => {},
    onSnooze: (card, durationMs, feedback) =>
      snoozed.push({ id: card.id, durationMs, feedback }),
    onConfirmTask: async () => {},
  });
  container.append(queue);

  const depoisBtn = queue.querySelector(
    '[data-focus-key="ev-snooze-pa-snooze"]',
  );
  assert.ok(depoisBtn, "botão Depois presente em cartão pendente");
  assert.equal(depoisBtn.textContent, "Depois");
  assert.equal(depoisBtn.getAttribute("aria-expanded"), "false");

  depoisBtn.focus();
  depoisBtn.fire("click");
  assert.equal(depoisBtn.getAttribute("aria-expanded"), "true");

  const preset1h = queue.querySelector(
    '[data-focus-key="ev-snooze-preset-pa-snooze-1h"]',
  );
  const presetLater = queue.querySelector(
    '[data-focus-key="ev-snooze-preset-pa-snooze-later_today"]',
  );
  const presetTomorrow = queue.querySelector(
    '[data-focus-key="ev-snooze-preset-pa-snooze-tomorrow"]',
  );
  assert.ok(preset1h && presetLater && presetTomorrow);
  assert.equal(preset1h.textContent, "1 hora");
  assert.equal(presetLater.textContent, "Mais tarde hoje");
  assert.equal(presetTomorrow.textContent, "Amanhã");
  assert.equal(document.activeElement, preset1h);

  // Escape fecha os presets e devolve o foco ao botão Depois.
  preset1h.fire("keydown", { key: "Escape" });
  assert.equal(depoisBtn.getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement, depoisBtn);

  // Reabrir e escolher "Mais tarde hoje" aciona onSnooze com duração limitada e feedback em pt-BR.
  depoisBtn.fire("click");
  const laterBtn = queue.querySelector(
    '[data-focus-key="ev-snooze-preset-pa-snooze-later_today"]',
  );
  laterBtn.fire("click");
  assert.equal(snoozed.length, 1);
  assert.equal(snoozed[0].id, "pa-snooze");
  assert.equal(snoozed[0].durationMs, 3 * 60 * 60_000);
  assert.equal(snoozed[0].feedback, "Adiado para mais tarde hoje.");
});

test("avisosPage oculta cartão adiado após escolher preset em Depois e chama prepared_actions_snooze", async () => {
  const freshNow = Date.now();
  let queueItems = [
    makeItem({
      id: "pa-hub-1",
      createdAtMs: freshNow - 60_000,
      expiresAtMs: freshNow + DAY_MS,
    }),
  ];
  const snoozeCalls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "prepared_actions_list") return queueItems;
    if (cmd === "prepared_actions_snooze") {
      snoozeCalls.push(args);
      queueItems = [];
      return makeItem({ id: args.id });
    }
    if (cmd === "proativo_view") {
      return {
        avisos: [],
        held: [],
        promises: [],
        chats: [],
        quietStart: 22,
        quietEnd: 7,
        isQuiet: false,
        autoPaused: false,
        defaultHours: 4,
        groupHours: 2,
        brain: "ok",
      };
    }
    return undefined;
  };

  const page = root();
  document.body.append(page);
  await avisosPage(page, makeCtx());
  await flush();

  const depoisBtn = page.querySelector('[data-focus-key="ev-snooze-pa-hub-1"]');
  assert.ok(depoisBtn);
  depoisBtn.fire("click");
  const preset1h = page.querySelector(
    '[data-focus-key="ev-snooze-preset-pa-hub-1-1h"]',
  );
  assert.ok(preset1h);
  preset1h.fire("click");
  await flush();

  assert.deepEqual(snoozeCalls, [
    { id: "pa-hub-1", token: "tok-abc-123", durationMs: 60 * 60_000 },
  ]);
  assert.equal(
    page.querySelector('[data-focus-key="ev-snooze-pa-hub-1"]'),
    null,
    "cartão adiado desaparece da fila ativa",
  );
  assert.match(page.textContent, /Adiado por 1 hora\./);
});

test("avisosPage exibe cartão de confirmação de memória em Esperando você e liga Confirmar, Editar e Esquecer aos comandos de memória", async () => {
  const freshNow = Date.now();
  const makeMemoryCard = (id, memoryId, subject, value) =>
    makeItem({
      id,
      source: "memory",
      kind: "confirm_memory",
      title: `Confirmar preferência: ${subject}`,
      context: `${value} · Padrão observado em 3 dias distintos`,
      actionLabel: "Confirmar",
      quotaState: "deterministic",
      createdAtMs: freshNow - 30_000,
      expiresAtMs: null,
      draftPreview: null,
      memoryProposal: {
        memoryId,
        subject,
        value,
        category: "rotina",
        distinctDays: 3,
      },
    });

  let queueItems = [
    makeMemoryCard(
      "pa-mem-1",
      "mem-1111222233334444",
      "Horário de foco",
      "costuma ativar foco pela manhã",
    ),
    makeMemoryCard(
      "pa-mem-2",
      "mem-5555666677778888",
      "Propostas de tarefa",
      "costuma revisar e ajustar propostas de tarefa antes de salvar",
    ),
    makeMemoryCard(
      "pa-mem-3",
      "mem-9999aaaabbbbcccc",
      "Avisos de E-mails",
      "prefere reduzir ou silenciar este tipo de aviso",
    ),
  ];
  const memoriaCalls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "prepared_actions_list") return queueItems;
    if (
      cmd === "proativo_memoria_confirmar" ||
      cmd === "proativo_memoria_corrigir" ||
      cmd === "proativo_memoria_esquecer"
    ) {
      memoriaCalls.push([cmd, args]);
      queueItems = queueItems.filter(
        (item) => item.memoryProposal?.memoryId !== args.id,
      );
      return { bloqueada: false, itens: [] };
    }
    if (cmd === "proativo_view") {
      return {
        avisos: [],
        held: [],
        promises: [],
        chats: [],
        quietStart: 22,
        quietEnd: 7,
        isQuiet: false,
        autoPaused: false,
        defaultHours: 4,
        groupHours: 2,
        brain: "ok",
      };
    }
    return undefined;
  };

  const page = root();
  document.body.append(page);
  await avisosPage(page, makeCtx());
  await flush();

  assert.match(page.textContent, /Confirmar preferência: Horário de foco/);
  assert.equal(
    page.querySelector('[data-focus-key="ev-snooze-pa-mem-1"]'),
    null,
    "cartão de confirmação de memória não polui com botão Depois",
  );

  // 1) Confirmar chama proativo_memoria_confirmar com o id opaco da memória.
  const confirmBtn = page.querySelector(
    '[data-focus-key="ev-primary-pa-mem-1"]',
  );
  assert.ok(confirmBtn);
  assert.equal(confirmBtn.textContent, "Confirmar");
  confirmBtn.fire("click");
  await flush();
  assert.deepEqual(memoriaCalls[0], [
    "proativo_memoria_confirmar",
    { id: "mem-1111222233334444" },
  ]);
  assert.match(page.textContent, /Preferência confirmada\./);
  assert.equal(
    page.querySelector('[data-focus-key="ev-primary-pa-mem-1"]'),
    null,
  );

  // 2) Editar abre formulário inline pré-preenchido e chama proativo_memoria_corrigir.
  const editBtn = page.querySelector(
    '[data-focus-key="ev-edit-memory-pa-mem-2"]',
  );
  assert.ok(editBtn);
  editBtn.fire("click");
  await flush();
  const input = page
    .find("input")
    .find((el) => el.value.includes("revisar e ajustar propostas"));
  assert.ok(input, "editor inline pré-preenche com o valor inferido");

  // Esc no formulário para nele e fecha só o formulário (o painel não recebe a tecla).
  let escParou = false;
  input.fire("keydown", {
    key: "Escape",
    stopPropagation() {
      escParou = true;
    },
  });
  assert.equal(escParou, true, "o Esc para no formulário");
  assert.equal(
    page.find("button").find((b) => b.textContent === "Salvar correção"),
    undefined,
    "Esc fecha o formulário",
  );
  editBtn.fire("click");
  await flush();
  const reaberto = page
    .find("input")
    .find((el) => el.value.includes("revisar e ajustar propostas"));
  assert.ok(reaberto, "o formulário reabre pré-preenchido");
  reaberto.value = "sempre revisar prazo antes de salvar";
  const saveBtn = page
    .find("button")
    .find((b) => b.textContent === "Salvar correção");
  assert.ok(saveBtn);
  saveBtn.fire("click");
  await flush();
  assert.deepEqual(memoriaCalls[1], [
    "proativo_memoria_corrigir",
    {
      id: "mem-5555666677778888",
      novoValor: "sempre revisar prazo antes de salvar",
    },
  ]);
  assert.match(page.textContent, /Preferência atualizada\./);

  // 3) Esquecer chama proativo_memoria_esquecer com o id opaco da memória.
  const forgetBtn = page.querySelector(
    '[data-focus-key="ev-dismiss-pa-mem-3"]',
  );
  assert.ok(forgetBtn);
  assert.equal(forgetBtn.textContent, "Esquecer");
  forgetBtn.fire("click");
  await flush();
  assert.deepEqual(memoriaCalls[2], [
    "proativo_memoria_esquecer",
    { id: "mem-9999aaaabbbbcccc" },
  ]);
  assert.match(page.textContent, /Preferência esquecida\./);
});

test("avisosPage exibe Analisar no chat em cartão do radar e chama open_chat_with_prompt sem enviar sozinho", async () => {
  const freshNow = Date.now();
  const radarCard = makeItem({
    id: "pa-radar-1",
    source: "watcher",
    kind: "inspect_target",
    title: "Radar: Nova política de faturamento detectada",
    context: "Alteração encontrada na página de preços do fornecedor",
    actionLabel: "Abrir",
    decisionToken: "tok-radar-1",
    createdAtMs: freshNow - 30_000,
    expiresAtMs: freshNow + DAY_MS,
  });
  const openedPrompts = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "prepared_actions_list") return [radarCard];
    if (cmd === "open_chat_with_prompt") {
      openedPrompts.push(args.prompt);
      return null;
    }
    if (cmd === "proativo_avisos") return { avisos: [], promessas: [] };
    if (cmd === "proativo_silencio") {
      return {
        pausado: false,
        privado: false,
        inicioMin: 1320,
        fimMin: 480,
        ativoAgora: false,
        horarioAtivo: false,
        concentracaoAteMs: null,
        diasSemResposta: 3,
      };
    }
    if (cmd === "proativo_permissoes") return [];
    if (cmd === "proativo_previa") {
      return {
        itens: [],
        silencioAtivo: false,
        pausado: false,
        privado: false,
      };
    }
    return null;
  };

  const page = root();
  document.body.append(page);
  await avisosPage(page, makeCtx());
  await flush();

  const askBtn = page.querySelector('[data-focus-key="ev-ask-pa-radar-1"]');
  assert.ok(askBtn, "botão Analisar no chat renderiza no Hub Avisos");
  assert.equal(askBtn.textContent, "Analisar no chat");
  askBtn.fire("click");
  await flush();

  assert.equal(openedPrompts.length, 1);
  assert.match(
    openedPrompts[0],
    /Analise esta mudança detectada pelo radar e sugira próximos passos:/,
  );
  assert.match(openedPrompts[0], /Nova política de faturamento detectada/);
  assert.match(
    openedPrompts[0],
    /Alteração encontrada na página de preços do fornecedor/,
  );
});

test("Hub Avisos roteia nextRoute vigia via ctx.navigate", async () => {
  const navigated = [];
  const liveNow = Date.now();
  const vigiaCard = makeItem({
    id: "pa-vigia-1",
    source: "watcher",
    kind: "inspect_target",
    title: "Mudança no monitor",
    actionLabel: "Ver vigia",
    decisionToken: "tok-vigia-1",
    createdAtMs: liveNow - 60_000,
    expiresAtMs: null,
  });
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "proativo_view") {
      return {
        avisos: [],
        held: [],
        promises: [],
        chats: [],
        quietStart: 22,
        quietEnd: 7,
        isQuiet: false,
        autoPaused: false,
        defaultHours: 4,
        groupHours: 2,
        brain: "ok",
      };
    }
    if (cmd === "prepared_actions_list") return [vigiaCard];
    if (cmd === "prepared_actions_execute") {
      return {
        card: { id: args.id, state: "confirmed", decisionToken: null },
        nextRoute: "vigia",
      };
    }
    return undefined;
  };

  const page = root();
  await avisosPage(page, {
    ...makeCtx(),
    navigate: (id) => navigated.push(id),
  });
  await flush();

  page
    .find("button")
    .find((b) => b.textContent === "Ver vigia")
    .fire("click");
  await flush();
  assert.deepEqual(navigated, ["vigia"]);
});

test("Dynamic Island exibe erro sem recolher e roteia vigia e tasks em buildFalaView", async () => {
  const { buildFalaView } = await import("../src/views/fala.ts");
  const { Falas } = await import("../src/core/bom-dia.ts");

  const collapsed = [];
  const openedSettings = [];
  const openedPainel = [];
  const view = buildFalaView({
    collapse: () => collapsed.push(true),
    setView: () => {},
    openPainelAt: (area) => openedPainel.push(area),
    openSettingsWindow: (page) => openedSettings.push(page),
  });
  root().append(view.el);

  const savedCurrent = Falas.current;
  const savedVersion = Falas.version;
  const savedConfirmar = Falas.confirmarAcao;
  try {
    // Erro de execução: mantém cartão aberto e mostra mensagem em pt-BR.
    Falas.current = {
      kind: "bomDia",
      title: "Bom dia!",
      lines: ["1 item pronto."],
      actions: ["confirmarAcao", "depois"],
      actionId: "pa-err",
      decisionToken: "tok-err",
      confirmLabel: "Confirmar",
    };
    Falas.version = savedVersion + 1;
    view.sync();

    Falas.confirmarAcao = async () => ({
      ok: false,
      error: "O token já foi usado. Nada foi feito.",
    });
    view.el
      .find("button")
      .find((b) => b.textContent === "Confirmar")
      .fire("click");
    await flush();

    assert.equal(collapsed.length, 0, "não deve recolher o cartão em erro");
    const errEl = view.el.querySelector(".fala-error");
    assert.ok(errEl);
    assert.equal(errEl.hidden, false);
    assert.equal(errEl.textContent, "O token já foi usado. Nada foi feito.");

    // Rota "vigia": abre Ajustes na página vigia e recolhe a ilha.
    Falas.confirmarAcao = async () => ({ ok: true, nextRoute: "vigia" });
    view.el
      .find("button")
      .find((b) => b.textContent === "Confirmar")
      .fire("click");
    await flush();
    assert.deepEqual(openedSettings, ["vigia"]);
    assert.equal(collapsed.length, 1);

    // Rota "tasks": abre o painel em Meu dia, onde fica o cartão que confirma a tarefa.
    Falas.confirmarAcao = async () => ({ ok: true, nextRoute: "tasks" });
    view.el
      .find("button")
      .find((b) => b.textContent === "Confirmar")
      .fire("click");
    await flush();
    assert.deepEqual(openedPainel, ["dia"]);
  } finally {
    Falas.current = savedCurrent;
    Falas.version = savedVersion;
    Falas.confirmarAcao = savedConfirmar;
  }
});

test("Botão da fala com proposta de tarefa abre Meu dia sem gravar nem consumir token", async () => {
  const { buildFalaView } = await import("../src/views/fala.ts");
  const { Falas } = await import("../src/core/bom-dia.ts");
  const chamadas = [];
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (
      cmd === "prepared_actions_execute" ||
      cmd === "prepared_actions_confirm_task"
    ) {
      chamadas.push(cmd);
      throw "não deve gravar nem consumir o token";
    }
    return undefined;
  };
  const openedPainel = [];
  const view = buildFalaView({
    collapse: () => {},
    setView: () => {},
    openPainelAt: (area) => openedPainel.push(area),
    openSettingsWindow: () => {},
  });
  root().append(view.el);
  const savedCurrent = Falas.current;
  const savedVersion = Falas.version;
  try {
    Falas.current = {
      kind: "bomDia",
      title: "Bom dia!",
      lines: ["1 item pronto."],
      actions: ["confirmarAcao", "depois"],
      actionId: "pa-task-fala",
      decisionToken: "tok-task-fala",
      confirmLabel: "Criar tarefa",
      actionKind: "create_task_proposal",
    };
    Falas.version = savedVersion + 1;
    view.sync();
    view.el
      .find("button")
      .find((b) => b.textContent === "Criar tarefa")
      .fire("click");
    await flush();
    assert.deepEqual(openedPainel, ["dia"]);
    assert.deepEqual(chamadas, []);
  } finally {
    Falas.current = savedCurrent;
    Falas.version = savedVersion;
  }
});

test("Painel grande roteia nextRoute vigia para open_settings_window", async () => {
  const { buildPainel } = await import("../src/painel/painel.ts");
  const openedSettings = [];
  const liveNow = Date.now();
  const vigiaCard = makeItem({
    id: "pa-pn-vigia",
    source: "watcher",
    kind: "inspect_target",
    title: "Alerta do vigia",
    actionLabel: "Abrir vigia",
    decisionToken: "tok-pn-vigia",
    createdAtMs: liveNow - 60_000,
    expiresAtMs: null,
  });
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "open_settings_window") {
      openedSettings.push(args?.page);
      return undefined;
    }
    if (cmd === "prepared_actions_list") return [vigiaCard];
    if (cmd === "prepared_actions_execute") {
      return {
        card: { id: args.id, state: "confirmed", decisionToken: null },
        nextRoute: "vigia",
      };
    }
    if (cmd === "tasks_state") return { items: [] };
    if (cmd === "painel_board") return { cards: [] };
    return undefined;
  };

  const page = root();
  const painel = buildPainel({
    closePainel: () => {},
    decide: () => {},
    showCardFor: () => {},
    openChat: () => {},
  });
  page.append(painel.el);
  try {
    painel.setShown(true);
    await flush();

    painel.el
      .find("button")
      .find((b) => b.textContent === "Abrir vigia")
      .fire("click");
    await flush();
    assert.deepEqual(openedSettings, ["vigia"]);
  } finally {
    painel.setShown(false);
  }
});
