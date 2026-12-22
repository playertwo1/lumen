// Retomada direta nas pílulas, na aba Agentes e no Quadro:
// - drawPills() inclui o agente focado (State.focusId) ativo sem alterar State.otherTasks
// - tabCounts() e hojeCounts() contam sessões working junto com needs com aria-label acessível
// - botão fixo "Hoje nos agentes" e keepSelection() preservam a escolha explícita do resumo
// - as sessões de hoje (lista à esquerda) e as "Sessões delegadas no quadro" são botões que retomam sessões
// - aba Quadro: tarefa e promessa abrem "Meu dia", botão rápido "Concluir" move para "feito",
//   e cartões `sessao` selecionam a sessão alvo em Agentes ou abrem "Hoje nos agentes".

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
window.addEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const core = await import("../src/core/painel.ts");
const diaCore = await import("../src/core/aba-dia.ts");
const { buildPainel } = await import("../src/painel/painel.ts");
const { areaDoCartao } = await import("../src/painel/aba-quadro.ts");
const { State } = await import("../src/core/state.ts");
const { todayIsoLocal } = await import("../src/core/tasks.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;

const task = (over = {}) => ({
  id: "agent_claude",
  name: "Claude Code",
  color: "#22C55E",
  state: "working",
  stepIndex: 0,
  steps: ["Lê · painel.ts"],
  source: "agent",
  isIntegration: false,
  sessionId: "sess-claude-1",
  sessionCwd: "C:\\sintetico\\revisao-da-agenda",
  ...over,
});

const card = (over = {}) => ({
  id: "card-1",
  kind: "tarefa",
  column: "afazer",
  title: "Revisar relatório sintético",
  group: false,
  summary: "Conferir os números antes das 16h.",
  summaryParts: [{ kind: "text", text: "Conferir os números antes das 16h." }],
  sources: [],
  draft: null,
  draftExpiresAt: null,
  receipt: null,
  lastTs: 1_700_000_000_000,
  status: "ready",
  moveToken: "tok-1",
  mail: null,
  ...over,
});

function fakeRust(state = {}) {
  const sent = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:event|")) return originalInvoke(cmd, args);
    sent.push([cmd, args]);
    if (state.on?.[cmd]) return state.on[cmd](args);
    switch (cmd) {
      case "painel_board":
        return state.board ?? { available: true, brain: "ok", cards: [] };
      case "painel_mail_state":
        return state.mail ?? "ok";
      case "painel_messages":
        return { messages: [], more: "" };
      case "open_codex_session":
      case "open_session":
        return true;
      default:
        return undefined;
    }
  };
  return sent;
}

const mounted = [];
function mount() {
  const painel = buildPainel({
    closePainel() {},
    decide() {},
    showCardFor() {},
    openChat() {},
  });
  mounted.push(painel);
  return { painel, page: painel.el };
}

function cleanup(t) {
  t.after(() => {
    for (const p of mounted.splice(0)) p.setShown(false);
    internals.invoke = originalInvoke;
    State.tasks = [];
    State.focusId = null;
    State.pendingApproval = null;
    State.approvalQueue = [];
    State.mode = "hidden";
    State.view = "overview";
    setLanguage("en");
  });
}

test("drawPills inclui o agente focado ativo no topo (até 4 pílulas), preserva State.otherTasks e abre a sessão ao clicar", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  const claude = task({
    id: "agent_claude",
    name: "Claude Code",
    state: "working",
  });
  const codex = task({
    id: "agent_codex",
    name: "Codex",
    state: "working",
    sessionId: "sess-codex",
    sessionCwd: "C:\\sintetico\\oficina-digital",
  });
  const agy = task({
    id: "agent_agy",
    name: "Antigravity",
    state: "idle",
    steps: [],
    sessionId: null,
  });
  const gemini = task({
    id: "agent_gemini",
    name: "Gemini",
    state: "idle",
    steps: [],
    sessionId: null,
  });
  const cursor = task({
    id: "agent_cursor",
    name: "Cursor",
    state: "idle",
    steps: [],
    sessionId: null,
  });
  State.tasks = [claude, agy, codex, gemini, cursor];
  State.focusId = claude.id;

  // State.otherTasks continua filtrando o agente focado para a ilha compacta.
  assert.ok(
    !State.otherTasks.some((x) => x.id === claude.id),
    "State.otherTasks não inclui o agente focado",
  );

  fakeRust();
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();

  const pills = page.find(".pn-pills")[0].find(".pill");
  assert.equal(pills.length, 4, "respeita o limite máximo de 4 pílulas");
  const claudePill = pills.find((p) => p.textContent.includes("Claude Code"));
  assert.ok(claudePill, "a pílula do agente focado aparece no topo");
  assert.ok(
    claudePill.classList.contains("focused"),
    "a pílula focada recebe destaque de foco",
  );

  // Clicar na pílula abre a aba Agentes já na sessão de Claude Code.
  claudePill.fire("click");
  await flush();
  assert.equal(painel.area(), "agentes");
  const selectedRow = page
    .find(".pn-row")
    .find((r) => r.classList.contains("on"));
  assert.ok(selectedRow?.textContent.includes("Claude Code"));
});

test("contador da aba Agentes soma working e needs e descreve ambos no aria-describedby", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  assert.equal(core.hojeCounts(0, 0, 0, 1, 0, 2).agentes, 3);
  assert.equal(core.agentsTabLabel(1, 2), "1 aguardando, 2 trabalhando");
  assert.equal(core.agentsTabLabel(0, 2), "2 Agentes trabalhando");
  assert.equal(core.agentsTabLabel(1, 0), "1 Agentes aguardando");

  // Apenas trabalhando (sem permissões pendentes) já exibe o contador.
  const claude = task({
    id: "agent_claude",
    name: "Claude Code",
    state: "working",
  });
  State.tasks = [claude];
  State.focusId = claude.id;
  fakeRust();
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();

  const agentesTab = () =>
    page.find(".pn-tab").find((b) => b.textContent.includes("Agentes"));
  const badge1 = agentesTab().find(".pn-tab-badge")[0];
  assert.equal(badge1?.textContent, "1");
  assert.equal(badge1?.getAttribute("aria-hidden"), "true");
  assert.equal(agentesTab().getAttribute("aria-label"), null);
  const descId1 = agentesTab().getAttribute("aria-describedby");
  assert.ok(descId1, "aba Agentes deve expor aria-describedby");
  assert.equal(
    page.querySelector(`#${descId1}`)?.textContent,
    "1 Agentes trabalhando",
  );

  // Com um aguardando permissão e outro trabalhando, soma 2 e informa ambos.
  const codex = task({ id: "agent_codex", name: "Codex", state: "working" });
  State.tasks = [claude, codex];
  State.pendingApproval = {
    requestId: "req-1",
    sessionId: "sess-codex",
    pillId: "agent_codex",
    tool: "Bash",
    command: "",
  };
  painel.sync();
  await flush();

  const badge2 = agentesTab().find(".pn-tab-badge")[0];
  assert.equal(badge2?.textContent, "2");
  assert.equal(badge2?.getAttribute("aria-hidden"), "true");
  assert.equal(agentesTab().getAttribute("aria-label"), null);
  const descId2 = agentesTab().getAttribute("aria-describedby");
  assert.ok(descId2, "aba Agentes deve manter aria-describedby após sync");
  assert.equal(
    page.querySelector(`#${descId2}`)?.textContent,
    "1 aguardando, 1 trabalhando",
  );
});

test("botão fixo Hoje nos agentes alterna para o resumo com agentes ativos e sobrevive a sync()", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  const claude = task({
    id: "agent_claude",
    name: "Claude Code",
    state: "working",
    sessionId: "sess-claude-1",
    sessionCwd: "C:\\sintetico\\revisao-da-agenda",
  });
  const codex = task({
    id: "agent_codex",
    name: "Codex",
    state: "working",
    sessionId: "sess-codex-1",
    sessionCwd: "C:\\sintetico\\oficina-digital",
  });
  State.tasks = [codex, claude];
  State.focusId = claude.id;

  const nowIso = new Date().toISOString();
  const sent = fakeRust({
    board: {
      available: true,
      brain: "ok",
      cards: [
        card({
          id: "sessao-delegada-1",
          kind: "sessao",
          column: "afazer",
          title: "Codex · oficina-digital",
          summary: null,
        }),
        card({
          id: "sessao-delegada-2",
          kind: "sessao",
          column: "afazer",
          title: "Claude Code · outro-projeto",
          summary: null,
        }),
      ],
    },
    on: {
      usage_today: () => ({
        day: "2026-12-12",
        totalTokens: 1_250_000,
        costUsd: 3.4,
        partial: false,
        pricesFrom: "2026-12-01",
        models: [
          {
            agent: "claude",
            model: "claude-sonnet-4-5-20250929",
            totalTokens: 900_000,
            costUsd: 2.6,
          },
          {
            agent: "codex",
            model: "gpt-5-codex",
            totalTokens: 350_000,
            costUsd: 0.8,
          },
        ],
      }),
      agent_usage_read: () => ({
        sourceAvailable: true,
        partial: false,
        sessions: [],
        history: [
          {
            sessionId: "hist-codex-99",
            date: "2026-12-12",
            project: "oficina-digital",
            agent: "Codex",
            state: "done",
            lastActiveAt: nowIso,
          },
          {
            sessionId: "hist-claude-77",
            date: "2026-12-12",
            project: "revisao-da-agenda",
            agent: "Claude",
            state: "active",
            lastActiveAt: nowIso,
          },
        ],
        daily: [],
        projects: [],
        costUsd: null,
      }),
    },
  });

  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.select("agentes");
  await flush();

  // Botão fixo "Hoje nos agentes" aparece no topo da lista de sessões.
  const todayBtn = page.find(".pn-agent-today")[0];
  assert.ok(todayBtn, "botão fixo Hoje nos agentes presente");
  assert.equal(todayBtn.getAttribute("type"), "button");

  // Ao clicar, abre o resumo à direita mesmo com agentes ativos.
  todayBtn.fire("click");
  await flush();
  assert.ok(page.find(".pn-agent-today")[0].classList.contains("on"));
  assert.match(page.find(".pn-detail")[0].textContent, /Hoje nos agentes/);
  assert.match(page.textContent, /Sessões de hoje/);

  // Uma atualização de estado (sync) não sobrescreve a escolha explícita do resumo.
  claude.steps = [...claude.steps, "Edita · painel.ts"];
  painel.sync();
  await flush();
  assert.ok(
    page.find(".pn-agent-today")[0].classList.contains("on"),
    "keepSelection preservou Hoje nos agentes",
  );
  assert.match(page.find(".pn-detail")[0].textContent, /Tokens de hoje/);

  // As sessões de hoje (fora as ativas) estão na lista; escolhida, o detalhe traz "Retomar".
  // Só as linhas do histórico (estado "Concluída" ou "Em andamento"); a sessão ativa do Codex fica na lista de cima.
  const linhas = page
    .find(".pn-rows")[0]
    .find("BUTTON")
    .filter((b) => /Concluída|Em andamento/.test(b.textContent));
  assert.equal(linhas.length, 2, "as duas sessões de hoje aparecem na lista");
  linhas
    .find((b) => b.textContent.includes("Codex · oficina-digital"))
    .fire("click");
  await flush();
  const retomarCodex = page
    .find(".pn-detail")[0]
    .find("BUTTON")
    .find((b) => b.textContent.includes("Retomar"));
  assert.ok(retomarCodex, "a sessão de hoje escolhida mostra Retomar");
  retomarCodex.fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "open_codex_session" && args?.sessionId === "hist-codex-99",
    ),
    "sessão de hoje do Codex aciona Bridge.openCodexSession",
  );

  linhas
    .find((b) => b.textContent.includes("Claude · revisao-da-agenda"))
    .fire("click");
  await flush();
  const retomarClaude = page
    .find(".pn-detail")[0]
    .find("BUTTON")
    .find((b) => b.textContent.includes("Retomar"));
  assert.ok(retomarClaude);
  retomarClaude.fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "open_session" &&
        args?.sessionId === "hist-claude-77" &&
        args?.path === "revisao-da-agenda",
    ),
    "sessão de hoje do Claude aciona Bridge.openSession",
  );

  // Voltar ao resumo: as sessões delegadas no quadro são botões do detalhe.
  page.find(".pn-agent-today")[0].fire("click");
  await flush();
  const hojeBtns = page
    .find(".pn-detail")[0]
    .find(".pn-hoje-btn")
    .filter((b) => b.tagName === "BUTTON");
  assert.equal(hojeBtns.length, 2, "2 sessões delegadas no quadro");

  // Clicar em sessão delegada do Codex (ativa) chama open_codex_session com a sessão ativa.
  const delCodex = hojeBtns.find(
    (b) =>
      b.textContent.includes("Codex · oficina-digital") &&
      b.textContent.includes("Abrir"),
  );
  assert.ok(delCodex);
  delCodex.fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "open_codex_session" && args?.sessionId === "sess-codex-1",
    ),
    "sessão delegada do Codex aciona Bridge.openCodexSession",
  );

  // Clicar em sessão delegada de outro agente (inativa) chama open_session.
  const delClaude = hojeBtns.find(
    (b) =>
      b.textContent.includes("Claude Code · outro-projeto") &&
      b.textContent.includes("Abrir"),
  );
  assert.ok(delClaude);
  delClaude.fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "open_session" &&
        args?.sessionId === "sessao-delegada-2" &&
        args?.path === "outro-projeto",
    ),
    "sessão delegada de Claude aciona Bridge.openSession",
  );
});

test("aba Quadro: tarefa fica em Quadro, promessa não redireciona, botão Concluir move para feito, e cartão sessao seleciona sessão alvo ou Hoje nos agentes", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  assert.equal(areaDoCartao(card({ kind: "tarefa" })), "quadro");
  assert.equal(areaDoCartao(card({ kind: "promessa" })), null);
  assert.equal(areaDoCartao(card({ kind: "sessao" })), "agentes");

  const claude = task({
    id: "agent_claude",
    name: "Claude Code",
    state: "working",
    sessionCwd: "C:\\sintetico\\revisao-da-agenda",
  });
  const codex = task({
    id: "agent_codex",
    name: "Codex",
    state: "working",
    sessionCwd: "C:\\sintetico\\oficina-digital",
  });
  State.tasks = [claude, codex];

  const promessa = card({
    id: "p-1",
    kind: "promessa",
    column: "afazer",
    title: "Enviar proposta sintética",
    moveToken: "tok-p",
  });
  const tarefa = card({
    id: "t-1",
    kind: "tarefa",
    column: "afazer",
    title: "Revisar agenda",
    moveToken: "tok-t",
  });
  const sessaoAtiva = card({
    id: "sessao-ativa",
    kind: "sessao",
    column: "afazer",
    title: "Codex · oficina-digital",
    moveToken: "tok-sa",
  });
  const sessaoInativa = card({
    id: "sessao-inativa",
    kind: "sessao",
    column: "afazer",
    title: "Codex · projeto-encerrado",
    moveToken: "tok-si",
  });
  const feita = card({
    id: "t-feita",
    kind: "tarefa",
    column: "feito",
    title: "Já concluída",
    moveToken: "tok-f",
  });

  const board = {
    available: true,
    brain: "ok",
    cards: [promessa, tarefa, sessaoAtiva, sessaoInativa, feita],
  };
  const movedBoard = {
    ...board,
    cards: board.cards.map((c) =>
      c.id === "p-1" ? { ...c, column: "feito", moveToken: "tok-p2" } : c,
    ),
  };
  const sent = fakeRust({
    board,
    on: { painel_move: () => movedBoard },
  });

  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.select("quadro");
  await flush();

  // Botão rápido "Concluir" no rodapé dos cartões abertos (promessa).
  const promessaCard = page
    .find(".pn-q-card")
    .find((c) => c.textContent.includes("Enviar proposta sintética"));
  const concluirBtn = promessaCard
    .find(".pn-q-done")
    .find((b) => b.tagName === "BUTTON");
  assert.ok(concluirBtn, "cartão aberto tem botão rápido Concluir");
  assert.equal(concluirBtn.textContent, "Concluir");
  concluirBtn.fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "painel_move" &&
        args.id === "p-1" &&
        args.token === "tok-p" &&
        args.to === "feito",
    ),
    "Concluir move o cartão para feito com o moveToken",
  );

  // Cartão de promessa não é botão de navegação para Meu dia (evita ciclo silencioso).
  assert.equal(
    promessaCard.find(".pn-q-open").filter((el) => el.tagName === "BUTTON")
      .length,
    0,
    "promessa não redireciona de volta ao Meu dia",
  );

  // Cartão de tarefa clicável permanece na aba Quadro.
  const tarefaBtn = page
    .find(".pn-q-open")
    .find(
      (b) => b.tagName === "BUTTON" && b.textContent.includes("Revisar agenda"),
    );
  assert.ok(tarefaBtn);
  tarefaBtn.fire("click");
  await flush();
  assert.equal(painel.area(), "quadro");

  // Cartão de sessão ativa abre a aba Agentes selecionando a sessão alvo (Codex).
  painel.select("quadro");
  await flush();
  const sessaoAtivaBtn = page
    .find(".pn-q-open")
    .find(
      (b) =>
        b.tagName === "BUTTON" &&
        b.textContent.includes("Codex · oficina-digital"),
    );
  assert.ok(sessaoAtivaBtn);
  sessaoAtivaBtn.fire("click");
  await flush();
  assert.equal(painel.area(), "agentes");
  assert.ok(
    page
      .find(".pn-row")
      .find((r) => r.classList.contains("on"))
      ?.textContent.includes("Codex"),
    "selecionou a sessão ativa correspondente (Codex)",
  );

  // Cartão de sessão que não está em execução abre "Hoje nos agentes".
  painel.select("quadro");
  await flush();
  const sessaoInativaBtn = page
    .find(".pn-q-open")
    .find(
      (b) =>
        b.tagName === "BUTTON" &&
        b.textContent.includes("Codex · projeto-encerrado"),
    );
  assert.ok(sessaoInativaBtn);
  sessaoInativaBtn.fire("click");
  await flush();
  assert.equal(painel.area(), "agentes");
  assert.ok(
    page.find(".pn-agent-today")[0]?.classList.contains("on"),
    "abriu Hoje nos agentes quando a sessão não está em execução",
  );
  assert.match(page.find(".pn-detail")[0].textContent, /Hoje nos agentes/);
});

test("emAndamento unifica agentes vivos, delegadas e recentes sem duplicatas e limita bloco secundário a 4", () => {
  setLanguage("pt-BR");
  const live = core.agentRows(
    [
      task({
        id: "agent_claude",
        name: "Claude Code",
        state: "working",
        sessionId: "sess-live-1",
      }),
    ],
    null,
    [],
  );
  const delegated = [
    card({
      id: "sess-live-1",
      kind: "sessao",
      column: "afazer",
      title: "Claude Code · duplicada",
    }),
    card({
      id: "del-1",
      kind: "sessao",
      column: "afazer",
      title: "Codex · projeto-delegado",
    }),
  ];
  const now = Date.now();
  const history = [
    {
      sessionId: "sess-live-1",
      date: "2026-12-13",
      project: "duplicada",
      agent: "Claude",
      state: "active",
      lastActiveAt: new Date(now - 60e3).toISOString(),
    },
    {
      sessionId: "del-1",
      date: "2026-12-13",
      project: "projeto-delegado",
      agent: "Codex",
      state: "done",
      lastActiveAt: new Date(now - 120e3).toISOString(),
    },
    ...Array.from({ length: 5 }, (_, i) => ({
      sessionId: `hist-${i + 1}`,
      date: "2026-12-13",
      project: `proj-${i + 1}`,
      agent: i % 2 === 0 ? "Codex" : "Claude",
      state: "done",
      lastActiveAt: new Date(now - (i + 3) * 60e3).toISOString(),
    })),
  ];

  const items = diaCore.emAndamento(live, {
    history,
    delegated,
    liveSessionIds: ["sess-live-1"],
  });
  const liveOut = items.filter((i) => i.kind === "live");
  const secondaryOut = items.filter((i) => i.kind !== "live");
  assert.equal(liveOut.length, 1);
  assert.equal(secondaryOut.length, 4, "bloco secundário limitado a 4 itens");
  assert.deepEqual(
    secondaryOut.map((i) => i.id),
    ["delegated:del-1", "recent:hist-1", "recent:hist-2", "recent:hist-3"],
  );
});

test("Meu dia: retomada em 1 clique em Em andamento, botão Hoje nos agentes, Concluir com Desfazer em Precisa de você e edição inline de tarefa", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  const hoje = todayIsoLocal();
  const tasks = [
    {
      id: "task-1",
      text: "Revisar proposta",
      due: "",
      due_date: hoje,
      due_time: "14:00",
      time_zone: "America/Sao_Paulo",
      alert_minutes: 20,
      priority: "normal",
      subtasks: [],
      recurrence: null,
      series_id: null,
      done: false,
      created_at: new Date().toISOString(),
      done_at: null,
      snoozed_until: null,
      version: 1,
      deleted_at: null,
    },
  ];
  let board = {
    available: true,
    brain: "ok",
    cards: [
      card({
        id: "prom-1",
        kind: "promessa",
        column: "afazer",
        title: "Mandar resumo ao time",
        moveToken: "tok-prom-1",
      }),
      card({
        id: "task-1",
        kind: "tarefa",
        column: "afazer",
        title: "Revisar proposta",
        moveToken: "tok-task-1",
      }),
      card({
        id: "del-codex",
        kind: "sessao",
        column: "afazer",
        title: "Codex · oficina-digital",
        moveToken: "tok-del-1",
      }),
    ],
  };
  State.tasks = [
    task({
      id: "agent_claude",
      name: "Claude Code",
      state: "working",
      sessionId: "sess-claude-live",
    }),
  ];

  const sent = fakeRust({
    board,
    on: {
      painel_board: () => board,
      painel_move: (a) => {
        board = {
          ...board,
          cards: board.cards.map((c) =>
            c.id === a.id
              ? { ...c, column: a.to, moveToken: `${c.moveToken}-next` }
              : c,
          ),
        };
        return board;
      },
      agent_usage_read: () => ({
        sourceAvailable: true,
        partial: false,
        sessions: [],
        daily: [],
        projects: [],
        costUsd: null,
        history: [
          {
            sessionId: "hist-codex-1",
            date: hoje,
            project: "lumen-app",
            agent: "Codex",
            state: "done",
            lastActiveAt: new Date(Date.now() - 10 * 60e3).toISOString(),
          },
          {
            sessionId: "hist-claude-1",
            date: hoje,
            project: "docs-fork",
            agent: "Claude",
            state: "done",
            lastActiveAt: new Date(Date.now() - 20 * 60e3).toISOString(),
          },
        ],
      }),
      tasks_state: () => ({
        items: tasks,
        shortcuts: {
          enabled_date_shortcuts: ["today", "tomorrow"],
          time_shortcuts_minutes: [540],
          default_alert_minutes: 20,
        },
        windows_notifications_available: false,
        voice_ready: false,
        recording: false,
        quarantined_file: null,
      }),
      tasks_update: (a) => {
        const x = tasks.find((it) => it.id === a.input.id);
        if (x) Object.assign(x, a.input);
        return x;
      },
      tasks_open_page: () => null,
    },
  });

  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  await flush();

  // 1. Em andamento exibe sessões recentes (Retomar) e delegadas (Abrir) após loadAgentsToday
  const progress = page.find(".pn-dia-progress")[0];
  assert.ok(progress);
  const retomarBtn = progress
    .find("button")
    .find(
      (b) =>
        b.textContent === "Retomar" &&
        (b.getAttribute("aria-label") ?? "").includes("lumen-app"),
    );
  assert.ok(retomarBtn, "sessão recente tem botão Retomar em Em andamento");
  retomarBtn.fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "open_codex_session" && args?.sessionId === "hist-codex-1",
    ),
    "Retomar dispara open_codex_session em 1 clique",
  );

  const claudeRecentBtn = progress
    .find("button")
    .find(
      (b) =>
        b.textContent === "Retomar" &&
        (b.getAttribute("aria-label") ?? "").includes("docs-fork"),
    );
  assert.ok(claudeRecentBtn);
  claudeRecentBtn.fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "open_session" &&
        args?.sessionId === "hist-claude-1" &&
        args?.path === "docs-fork",
    ),
    "Retomar de sessão Claude dispara open_session em 1 clique",
  );

  const delegatedBtn = progress
    .find("button")
    .find(
      (b) =>
        b.textContent === "Abrir" &&
        (b.getAttribute("aria-label") ?? "").includes("oficina-digital"),
    );
  assert.ok(delegatedBtn, "sessão delegada tem botão Abrir em Em andamento");
  delegatedBtn.fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "open_codex_session" && args?.sessionId === "del-codex",
    ),
    "Abrir sessão delegada dispara open_codex_session",
  );

  // 2. Precisa de você: botão Concluir em pendência do quadro move para feito e oferece Desfazer
  const needs = page.find(".pn-dia-needs")[0];
  const concluirQuadro = needs
    .find("button")
    .find((b) =>
      (b.getAttribute("aria-label") ?? "").includes(
        "Concluir: Mandar resumo ao time",
      ),
    );
  assert.ok(
    concluirQuadro,
    "linha quadro em Precisa de você tem botão Concluir",
  );
  concluirQuadro.fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "painel_move" && args?.id === "prom-1" && args?.to === "feito",
    ),
    "Concluir move pendência do quadro para feito",
  );
  const desfazerBtn = page
    .find("button")
    .find((b) => b.textContent === "Desfazer");
  assert.ok(desfazerBtn, "aviso exibe Desfazer");
  desfazerBtn.fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "painel_move" && args?.id === "prom-1" && args?.to === "afazer",
    ),
    "Desfazer devolve o cartão para a coluna original",
  );

  // 3. Na aba Quadro, clique no título da tarefa abre editor inline, salva via tasks_update sem tasks_open_page
  painel.select("quadro");
  await flush();
  await flush();
  const taskLink = page
    .find(".pn-q-task-title")
    .find((b) => b.textContent === "Revisar proposta");
  assert.ok(taskLink);
  taskLink.fire("click");
  await flush();
  assert.equal(
    sent.filter(([cmd]) => cmd === "tasks_open_page").length,
    0,
    "clicar no título não abre o Hub",
  );
  const editor = page.find(".pn-dia-task-editor")[0];
  assert.ok(editor, "editor inline expandiu abaixo da linha da tarefa");
  const titleInput = editor.find(".pn-dia-edit-input")[0];
  titleInput.value = "Revisar proposta final";
  titleInput.fire("input");
  const fields = editor.find(".pn-dia-edit-field");
  fields[1].value = "17:30";
  fields[2].value = "urgent";
  const saveBtn = editor.find("button").find((b) => b.textContent === "Salvar");
  saveBtn.fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "tasks_update" &&
        args?.input?.id === "task-1" &&
        args?.input?.text === "Revisar proposta final" &&
        args?.input?.due_time === "17:30" &&
        args?.input?.priority === "urgent",
    ),
    "Salvar persiste alterações via tasks_update",
  );
  assert.equal(
    page.find(".pn-dia-task-editor").length,
    0,
    "editor inline fecha após salvar",
  );

  // 4. Botão explícito Abrir no Hub continua acessível no editor inline
  page
    .find(".pn-q-task-title")
    .find((b) => b.textContent === "Revisar proposta final")
    .fire("click");
  await flush();
  const hubBtn = page
    .find(".pn-dia-task-editor")[0]
    .find("button")
    .find((b) => b.textContent === "Abrir no Hub");
  assert.ok(hubBtn, "editor inline oferece ação explícita Abrir no Hub");
  hubBtn.fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) => cmd === "tasks_open_page" && args?.taskId === "task-1",
    ),
    "Abrir no Hub chama tasks_open_page",
  );

  // 5. Clicar em cartão tarefa no Quadro permanece no Quadro abrindo editor inline
  painel.select("quadro");
  await flush();
  const tarefaCardBtn = page
    .find(".pn-q-open")
    .find(
      (b) =>
        b.tagName === "BUTTON" && b.textContent.includes("Revisar proposta"),
    );
  assert.ok(tarefaCardBtn);
  tarefaCardBtn.fire("click");
  await flush();
  assert.equal(painel.area(), "quadro");
  assert.equal(
    page.find(".pn-dia-task-editor").length,
    1,
    "clicar em tarefa no Quadro abre o editor inline no próprio Quadro",
  );
  painel.select("dia");
  await flush();

  // 6. Botão Hoje nos agentes no cabeçalho de Em andamento abre Agentes no resumo sem keepSelection sobrescrever
  const hojeAgentesBtn = page
    .find(".pn-dia-progress")[0]
    .find("button")
    .find((b) => b.textContent === "Hoje nos agentes");
  assert.ok(hojeAgentesBtn, "cabeçalho de Em andamento tem Hoje nos agentes");
  hojeAgentesBtn.fire("click");
  await flush();
  painel.sync();
  await flush();
  assert.equal(painel.area(), "agentes");
  assert.ok(
    page.find(".pn-agent-today")[0]?.classList.contains("on"),
    "Hoje nos agentes permanece ativo após sync()",
  );
});

test("atalhos escopados do painel: Ctrl+1..6 alternam abas, Ctrl+N foca Nova tarefa e Escape fecha editor inline antes do painel", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  const keyListeners = [];
  const origAdd = window.addEventListener;
  window.addEventListener = (type, fn, opts) => {
    if (type === "keydown") keyListeners.push(fn);
    return origAdd(type, fn, opts);
  };
  t.after(() => {
    window.addEventListener = origAdd;
  });

  const hoje = todayIsoLocal();
  fakeRust({
    on: {
      tasks_state: () => ({
        items: [
          {
            id: "tk-1",
            text: "Conferir agenda",
            due: "",
            due_date: hoje,
            due_time: null,
            time_zone: "America/Sao_Paulo",
            alert_minutes: 20,
            priority: "normal",
            subtasks: [],
            recurrence: null,
            series_id: null,
            done: false,
            created_at: new Date().toISOString(),
            done_at: null,
            snoozed_until: null,
            version: 1,
            deleted_at: null,
          },
        ],
        shortcuts: {
          enabled_date_shortcuts: ["today"],
          time_shortcuts_minutes: [540],
          default_alert_minutes: 20,
        },
        windows_notifications_available: false,
        voice_ready: false,
        recording: false,
        quarantined_file: null,
      }),
    },
  });

  let closed = 0;
  const painel = buildPainel({
    closePainel() {
      closed += 1;
    },
    decide() {},
    showCardFor() {},
    openChat() {},
  });
  mounted.push(painel);
  painel.setShown(true);
  await flush();

  const fireKey = (ev) => {
    const e = {
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      preventDefault() {},
      stopImmediatePropagation() {},
      ...ev,
    };
    for (const fn of keyListeners) fn(e);
  };

  // Ctrl+2 vai para Quadro sem fechar o painel
  fireKey({ ctrlKey: true, key: "2", code: "Digit2" });
  assert.equal(painel.area(), "quadro");
  assert.equal(closed, 0);

  // Ctrl+5 vai para Agentes
  fireKey({ ctrlKey: true, key: "5", code: "Digit5" });
  assert.equal(painel.area(), "agentes");

  // Ctrl+N abre Quadro e foca .pn-q-task-input (.pn-dia-input)
  fireKey({ ctrlKey: true, key: "n", code: "KeyN" });
  await flush();
  assert.equal(painel.area(), "quadro");
  const novaInput = painel.el.find(".pn-q-task-input")[0];
  assert.equal(document.activeElement, novaInput);

  // Abrir editor inline e pressionar Escape fecha só o editor, mantendo o painel aberto
  painel.el.find(".pn-q-task-title")[0].fire("click");
  await flush();
  assert.equal(painel.el.find(".pn-dia-task-editor").length, 1);

  fireKey({ key: "Escape", code: "Escape" });
  assert.equal(painel.el.find(".pn-dia-task-editor").length, 0);
  assert.equal(closed, 0, "Escape fechou o editor inline sem fechar o painel");

  // Segundo Escape fecha o painel
  fireKey({ key: "Escape", code: "Escape" });
  assert.equal(closed, 1, "segundo Escape fecha o painel");
});
