import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
window.addEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
const originalInvoke = internals.invoke;

const {
  countsEsperando,
  filterEsperando,
  mergeEsperando,
  nextSelectionAfterResolve,
} = await import("../src/core/esperando.ts");
const { State } = await import("../src/core/state.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const { buildPainel, CLICK_GUARD_MS } = await import("../src/painel/painel.ts");

const flush = () => new Promise((r) => setTimeout(r, 0));

function makeBoardCard(overrides = {}) {
  return {
    id: "wa-1",
    kind: "conversa",
    column: "precisa",
    title: "Carlos Sintético",
    group: false,
    summary: "Reagendar para quinta",
    summaryParts: [],
    sources: [],
    draft: "Podemos reagendar para quinta às 14h?",
    draftExpiresAt: Date.now() + 3_600_000,
    receipt: null,
    lastTs: 1_700_000_000_000,
    status: "ready",
    moveToken: "tok-wa-1",
    mail: null,
    ...overrides,
  };
}

function makeMailCard(overrides = {}) {
  return makeBoardCard({
    id: "mail-1",
    kind: "email",
    column: "esperando",
    title: "Confirmação da entrega",
    summary: "Aguardando confirmação",
    draft: "Confirmado, obrigado!",
    mail: {
      sender: "Ana Sintética",
      subject: "Confirmação da entrega",
    },
    ...overrides,
  });
}

function makeActionCard(overrides = {}) {
  return {
    id: "ac_sintetico_1",
    version: 1,
    origin: "synthetic",
    tool: "sim.github.rerun_workflow",
    toolLabel: "Reexecutar CI",
    target: "exemplo-org/app-demo/ci.yml#9001",
    reason: "Reexecutar workflow fictício após falha de runner.",
    deadlineMs: Date.now() + 600_000,
    state: "awaiting",
    simulation: true,
    decisionToken: "tok-ac-1",
    receipt: null,
    ...overrides,
  };
}

function makeProposta(overrides = {}) {
  return {
    id: "aj-1",
    ajudante: "revisor",
    acaoId: "comentar_pr",
    repo: "exemplo-org/app-demo",
    numero: 42,
    titulo: "PR sintético",
    corpo: "Sugestão de melhoria sintética.",
    diff: "",
    podeAbrirPr: false,
    aviso: "",
    terminou: true,
    agente: "claude",
    estado: "awaiting",
    criadoMs: 1_700_000_001_000,
    prazoMs: Date.now() + 3_600_000,
    recibo: null,
    ...overrides,
  };
}

function fakeRust(t, handlers = {}) {
  resetCalls();
  const sent = [];
  internals.invoke = async (cmd, args) => {
    sent.push([cmd, args]);
    if (handlers[cmd]) return handlers[cmd](args);
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_esperando_listar")
      return {
        pergunta: null,
        actionCards: [],
        rascunhos: [],
        propostas: [],
      };
    if (cmd === "ajudantes_propostas") return [];
    if (cmd === "tasks_state")
      return {
        items: [],
        shortcuts: null,
        windows_notifications_available: false,
        voice_ready: false,
        recording: false,
        quarantined_file: null,
      };
    if (cmd === "vigia_pauta_do_dia")
      return { itens: [], fontes: [], geradoEmMs: Date.now() };
    return null;
  };
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  return sent;
}

function cleanupState(t) {
  const prevPending = State.pendingApproval;
  const prevQueue = [...State.approvalQueue];
  const prevTasks = [...State.tasks];
  const prevTauri = window.__TAURI__;
  t.after(() => {
    State.pendingApproval = prevPending;
    State.approvalQueue = prevQueue;
    State.tasks = prevTasks;
    window.__TAURI__ = prevTauri;
  });
}

test("mergeEsperando une todas as fontes sem duplicatas, ordena pergunta no topo e conta por categoria", () => {
  const now = 1_700_000_010_000;
  const mochiApproval = {
    requestId: "req-mochi-1",
    sessionId: "mochi",
    pillId: "mochi",
    tool: "notas.criar",
    command: "Criar nota de reunião",
    coucouKind: "mochi_tool",
    mochiSummary: "Criar nota de reunião",
    mochiRisk: "medium",
    allowAlways: true,
  };
  const agentApproval = {
    requestId: "req-agent-1",
    sessionId: "sess-1",
    pillId: "agent_claude",
    tool: "Bash",
    command: "npm test",
  };

  const items = mergeEsperando({
    now,
    pendingApproval: mochiApproval,
    approvalQueue: [mochiApproval, agentApproval],
    snapshot: {
      pergunta: {
        text: "Qual horário prefere para o lembrete?",
        options: ["09:00", "14:00", "18:00"],
        atMs: now - 120_000,
      },
      actionCards: [makeActionCard()],
      rascunhos: [makeMailCard(), makeBoardCard()],
      propostas: [
        makeProposta(),
        makeProposta({ id: "aj-2", estado: "denied" }),
      ],
    },
  });

  // Deduplicado: 1 pergunta + 2 aprovações (mochi deduplicado) + 2 rascunhos + 1 action card + 1 proposta awaiting = 7
  assert.equal(items.length, 7);
  assert.equal(items[0].kind, "pergunta", "pergunta parada vem no topo");
  assert.equal(items[1].kind, "aprovacao");
  assert.equal(items[1].isMochiTool, true);
  assert.equal(items[2].kind, "aprovacao");
  assert.equal(items[2].isMochiTool, false);

  const counts = countsEsperando(items);
  assert.deepEqual(counts, {
    tudo: 7,
    aprovacoes: 3, // mochi + agent + action_card
    perguntas: 1,
    rascunhos: 2,
    ajudantes: 1,
  });

  assert.equal(filterEsperando(items, "rascunhos").length, 2);
  assert.equal(filterEsperando(items, "aprovacoes").length, 3);
  assert.equal(
    nextSelectionAfterResolve(items, items[0].id),
    items[1].id,
    "ao resolver o primeiro item, seleciona o próximo",
  );
  assert.equal(
    nextSelectionAfterResolve(items, items[items.length - 1].id),
    items[items.length - 2].id,
    "ao resolver o último item, seleciona o anterior",
  );
});

test("Esperando você: responde e cancela pergunta parada, aprova mochi_tool após CLICK_GUARD_MS e decide ActionCard com recibo", async (t) => {
  cleanupState(t);
  setLanguage("pt-BR");

  const now = Date.now();
  const ac = makeActionCard({ deadlineMs: now + 600_000 });
  const mochiReq = {
    requestId: "req-mochi-inline",
    sessionId: "mochi",
    pillId: "mochi",
    tool: "notas.criar",
    command: "Criar nota de reunião",
    coucouKind: "mochi_tool",
    mochiSummary: "Criar nota de reunião",
    mochiRisk: "medium",
    allowAlways: true,
  };
  State.pendingApproval = mochiReq;
  State.approvalQueue = [];

  let currentSnapshot = {
    pergunta: {
      text: "Qual horário prefere para o lembrete da revisão?",
      options: ["09:00", "14:00", "18:00"],
      atMs: now - 120_000,
    },
    actionCards: [ac],
    rascunhos: [makeBoardCard(), makeMailCard()],
    propostas: [makeProposta()],
  };

  const decidedApprovals = [];
  const sent = fakeRust(t, {
    painel_esperando_listar: () => currentSnapshot,
    painel_responder_pergunta: ({ answer }) => {
      currentSnapshot = { ...currentSnapshot, pergunta: null };
      return { text: `Lembrete marcado para ${answer}.` };
    },
    action_cards_decide: ({ cardId, token, decision, seenTarget }) => {
      currentSnapshot = { ...currentSnapshot, actionCards: [] };
      return {
        ...ac,
        id: cardId,
        target: seenTarget,
        state: decision === "allow" ? "confirmed" : "denied",
        decisionToken: null,
        receipt: {
          outcome: decision === "allow" ? "confirmed" : "denied",
          message: `Simulação concluída (${token}).`,
          verification: "verificado em simulação",
          atMs: Date.now(),
          simulation: true,
        },
      };
    },
    painel_approve: () => ({ available: true, brain: "ok", cards: [] }),
    painel_mail_reply: () => null,
  });

  const painel = buildPainel({
    closePainel() {},
    decide(d) {
      decidedApprovals.push(d);
      State.pendingApproval = null;
    },
    showCardFor() {},
    openChat() {},
  });
  t.after(() => painel.setShown(false));

  painel.setShown(true);
  await flush();
  await flush();

  // Badge da aba Esperando você = 6 (1 pergunta + 1 mochi + 1 action card + 2 rascunhos + 1 proposta)
  const espTab = painel.el.find(".pn-tab")[2];
  assert.equal(espTab.find(".pn-tab-badge")[0]?.textContent, "6");

  // Em Meu dia, o botão "Ver fila completa" abre a aba Esperando você.
  const fullBtn = painel.el.find(".pn-dia-needs-full")[0];
  assert.ok(fullBtn, "Meu dia exibe o botão Ver fila completa");
  fullBtn.fire("click");
  await flush();
  assert.equal(painel.area(), "esperando");

  const actionButton = (label) =>
    painel.el
      .find(".pn-esp-card-actions")[0]
      ?.find("button")
      .find((b) => b.textContent === label);

  // 1. Pergunta parada aparece no topo com chips de opção e botão Responder.
  assert.match(painel.el.textContent, /Qual horário prefere para o lembrete/);
  const opt14 = painel.el
    .find(".pn-esp-opt")
    .find((b) => b.textContent === "14:00");
  assert.ok(opt14);
  opt14.fire("click");
  await flush();
  const replyBtn = actionButton("Responder");
  assert.ok(replyBtn);
  replyBtn.fire("click");
  await flush();
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "painel_responder_pergunta" && args?.answer === "14:00",
    ),
    "enviou painel_responder_pergunta com a opção escolhida",
  );

  // 2. Próximo item selecionado automaticamente: aprovação mochi_tool com CLICK_GUARD_MS.
  assert.match(painel.el.textContent, /Criar nota de reunião/);
  const approveMochiEarly = actionButton("Aprovar");
  assert.ok(approveMochiEarly);
  approveMochiEarly.fire("click");
  assert.equal(
    decidedApprovals.length,
    0,
    "CLICK_GUARD_MS bloqueia clique imediato na aprovação mochi_tool",
  );

  // Avança além de CLICK_GUARD_MS.
  await new Promise((r) => setTimeout(r, CLICK_GUARD_MS + 40));
  const approveMochi = actionButton("Aprovar");
  approveMochi.fire("click");
  await flush();
  assert.deepEqual(decidedApprovals, ["allow"]);

  // 3. Selecionar rascunho de WhatsApp e aprovar dispara painel_approve (Approval Gate).
  const waRow = painel.el
    .find(".pn-esp-row")
    .find((r) => r.getAttribute("data-esp-kind") === "rascunho_wa");
  assert.ok(waRow);
  waRow.fire("click");
  await flush();
  const approveWaBtn = actionButton("Aprovar");
  assert.ok(approveWaBtn);
  approveWaBtn.fire("click");
  await flush();
  assert.ok(
    sent.some(([cmd]) => cmd === "painel_approve"),
    "aprovar rascunho WA chama painel_approve (Approval Gate)",
  );

  // 4. Selecionar rascunho de E-mail e clicar Abrir rascunho dispara painel_mail_reply.
  const mailRow = painel.el
    .find(".pn-esp-row")
    .find((r) => r.getAttribute("data-esp-kind") === "rascunho_email");
  assert.ok(mailRow);
  mailRow.fire("click");
  await flush();
  const openDraftBtn = actionButton("Abrir rascunho");
  assert.ok(openDraftBtn);
  openDraftBtn.fire("click");
  await flush();
  assert.ok(
    sent.some(([cmd]) => cmd === "painel_mail_reply"),
    "abrir rascunho de e-mail chama painel_mail_reply",
  );

  // 5. Selecionar ActionCard, esperar CLICK_GUARD_MS, clicar Aprovar e ver o recibo inline.
  const acRow = painel.el
    .find(".pn-esp-row")
    .find((r) => r.getAttribute("data-esp-kind") === "action_card");
  assert.ok(acRow);
  acRow.fire("click");
  await flush();
  await new Promise((r) => setTimeout(r, CLICK_GUARD_MS + 40));
  const approveAcBtn = actionButton("Aprovar");
  assert.ok(approveAcBtn);
  approveAcBtn.fire("click");
  await flush();
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "action_cards_decide" &&
        args?.cardId === ac.id &&
        args?.token === ac.decisionToken &&
        args?.seenTarget === ac.target &&
        args?.decision === "allow",
    ),
    "action_cards_decide recebeu token e seenTarget",
  );
  assert.match(
    painel.el.textContent,
    /Recibo da execução/,
    "exibe o recibo de execução no inspetor",
  );

  // 6. Fechar painel desliga todos os timers (0% CPU ocioso).
  painel.setShown(false);
  assert.equal(painel.timers(), 0);
});
