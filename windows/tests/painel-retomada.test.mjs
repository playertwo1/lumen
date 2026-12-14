// Retomada direta nas pílulas, na aba Agentes e no Quadro:
// - drawPills() inclui o agente focado (State.focusId) ativo sem alterar State.otherTasks
// - tabCounts() e hojeCounts() contam sessões working junto com needs com aria-label acessível
// - botão fixo "Hoje nos agentes" e keepSelection() preservam a escolha explícita do resumo
// - linhas de "Sessões recentes" e "Sessões delegadas no quadro" são botões clicáveis que retomam sessões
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
const { buildPainel } = await import("../src/painel/painel.ts");
const { areaDoCartao } = await import("../src/painel/aba-quadro.ts");
const { State } = await import("../src/core/state.ts");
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
  assert.match(page.find(".pn-detail")[0].textContent, /Sessões recentes/);

  // Uma atualização de estado (sync) não sobrescreve a escolha explícita do resumo.
  claude.steps = [...claude.steps, "Edita · painel.ts"];
  painel.sync();
  await flush();
  assert.ok(
    page.find(".pn-agent-today")[0].classList.contains("on"),
    "keepSelection preservou Hoje nos agentes",
  );
  assert.match(page.find(".pn-detail")[0].textContent, /Sessões recentes/);

  // Linhas em "Sessões recentes" e "Sessões delegadas no quadro" são botões clicáveis.
  const hojeBtns = page
    .find(".pn-detail")[0]
    .find(".pn-hoje-btn")
    .filter((b) => b.tagName === "BUTTON");
  assert.equal(hojeBtns.length, 4, "2 sessões recentes + 2 sessões delegadas");

  // Clicar em sessão recente do Codex chama open_codex_session.
  const recentCodex = hojeBtns.find(
    (b) =>
      b.textContent.includes("Codex · oficina-digital") &&
      b.textContent.includes("Retomar"),
  );
  assert.ok(recentCodex);
  recentCodex.fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "open_codex_session" && args?.sessionId === "hist-codex-99",
    ),
    "sessão recente do Codex aciona Bridge.openCodexSession",
  );

  // Clicar em sessão recente do Claude chama open_session.
  const recentClaude = hojeBtns.find(
    (b) =>
      b.textContent.includes("Claude · revisao-da-agenda") &&
      b.textContent.includes("Retomar"),
  );
  assert.ok(recentClaude);
  recentClaude.fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "open_session" &&
        args?.sessionId === "hist-claude-77" &&
        args?.path === "revisao-da-agenda",
    ),
    "sessão recente do Claude aciona Bridge.openSession",
  );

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

test("aba Quadro: tarefa e promessa abrem Meu dia, botão Concluir move para feito, e cartão sessao seleciona sessão alvo ou Hoje nos agentes", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");

  assert.equal(areaDoCartao(card({ kind: "tarefa" })), "dia");
  assert.equal(areaDoCartao(card({ kind: "promessa" })), "dia");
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

  // Cartão de tarefa clicável abre a aba Meu dia.
  const tarefaBtn = page
    .find(".pn-q-open")
    .find(
      (b) => b.tagName === "BUTTON" && b.textContent.includes("Revisar agenda"),
    );
  assert.ok(tarefaBtn);
  tarefaBtn.fire("click");
  await flush();
  assert.equal(painel.area(), "dia");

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
