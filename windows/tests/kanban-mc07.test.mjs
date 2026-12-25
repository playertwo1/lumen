// MC07: testes sintéticos do selo de reserva MCP, aviso de delegações corrompidas e toggle MCP.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush, makeCtxFor } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const kanban = await import("../src/core/kanban.ts");
const { kanbanPage } = await import("../src/hub/pages/kanban.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);

const makeTodo = (over = {}) => ({
  id: "t-mc07",
  text: "Tarefa MCP sintetica",
  due: "Hoje",
  due_date: "2026-12-25",
  due_time: null,
  time_zone: "America/Sao_Paulo",
  alert_minutes: 20,
  priority: "normal",
  tags: ["proj:dono/piloto"],
  subtasks: [],
  recurrence: null,
  series_id: null,
  done: false,
  created_at: "2026-12-20T10:00:00Z",
  done_at: null,
  snoozed_until: null,
  version: 1,
  deleted_at: null,
  ...over,
});

const makeTarefaMc = (over = {}) => ({
  task_id: "t-mc07",
  project_repo: "dono/piloto",
  tipo: "feature",
  estado: "pronto",
  human_only: false,
  objective: "Objetivo sintetico MC07",
  scope_in: [],
  scope_out: [],
  versao_criterio: 1,
  criterios_aceite: [],
  dependencias: [],
  reserva: {
    titular_id: "mcp-1111222233334444",
    origem: "mcp",
    reservado_em: Date.now() - 60_000,
    version_reserva: 2,
    expira_em: Date.now() + 10 * 60_000,
    geracao: 1,
  },
  geracao_reserva_atual: 1,
  motivo_bloqueio: null,
  version: 2,
  created_at: 100,
  updated_at: 200,
  ...over,
});

test("applyMcSnapshot projeta origem, validade e geracao da reserva MCP", () => {
  const base = [
    {
      id: "t-mc07",
      triageId: "todo:t-mc07",
      origin: "todo",
      source: "tarefas",
      title: "Tarefa MCP",
      project: "dono/piloto",
      originalColumn: "precisa",
      techColumn: "pronto",
      deferred: false,
      humanOnly: false,
      executionBlocked: false,
      blockReason: null,
      canReopen: false,
      originalIndex: 0,
    },
  ];
  const tarefa = makeTarefaMc();
  const projected = kanban.applyMcSnapshot(base, {
    schema_version: 1,
    updated_at: 200,
    corrompido: false,
    delegacoes_corrompidas: false,
    pausa_global: false,
    projetos: [],
    tarefas: [tarefa],
    bloqueios: {},
  });
  assert.equal(projected[0].holderOrigin, "mcp");
  assert.equal(projected[0].holderExpiresAt, tarefa.reserva.expira_em);
  assert.equal(projected[0].holderGeneration, 1);
});

test("quadro tecnico exibe selo MCP valido/vencida e aviso de delegacoes corrompidas", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  let tarefaAtual = makeTarefaMc();
  let delegacoesCorrompidas = true;
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board") {
      return { available: true, brain: "ok", cards: [] };
    }
    if (cmd === "tasks_state") {
      return {
        items: [makeTodo()],
        shortcuts: null,
        windows_notifications_available: false,
        voice_ready: false,
        recording: false,
        quarantined_file: null,
      };
    }
    if (cmd === "mc_quadro_ler") {
      return {
        schema_version: 1,
        updated_at: 200,
        corrompido: false,
        delegacoes_corrompidas: delegacoesCorrompidas,
        pausa_global: false,
        projetos: [
          {
            repo: "dono/piloto",
            agentes_permitidos: ["claude"],
            wip_limit: 3,
            restricoes: [],
            mcp_habilitado: false,
          },
        ],
        tarefas: [tarefaAtual],
        bloqueios: {},
      };
    }
    if (cmd === "mc_delegar_listar") return [];
    return originalInvoke(cmd, args);
  };

  const page1 = root();
  await kanbanPage(page1, makeCtx());
  await flush();

  page1
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico")
    .fire("click");
  await flush();

  const htmlAtivo = page1.textContent ?? "";
  assert.match(htmlAtivo, /Agente externo · vence às/);
  assert.match(htmlAtivo, /Arquivo de delegações corrompido/);

  // Reserva vencida exibe "reserva vencida".
  tarefaAtual = makeTarefaMc({
    reserva: {
      titular_id: "mcp-1111222233334444",
      origem: "mcp",
      reservado_em: Date.now() - 120_000,
      version_reserva: 2,
      expira_em: Date.now() - 10_000,
      geracao: 1,
    },
  });
  delegacoesCorrompidas = false;
  const page2 = root();
  await kanbanPage(page2, makeCtx());
  await flush();
  page2
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico")
    .fire("click");
  await flush();
  assert.match(page2.textContent ?? "", /Agente externo · reserva vencida/);
});

test("dono ve a nota do agente externo e desbloqueia a falha", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  const salvas = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "tasks_state") return { items: [makeTodo()] };
    if (cmd === "mc_delegar_listar") return [];
    if (cmd === "mc_quadro_ler")
      return {
        projetos: [],
        tarefas: [
          makeTarefaMc({
            estado: "bloqueado",
            reserva: null,
            motivo_bloqueio: "build",
            nota_progresso_mcp: "Parei no teste 3",
          }),
        ],
        bloqueios: { "t-mc07": "build" },
      };
    if (cmd === "mc_quadro_salvar_tarefa") {
      salvas.push(args);
      return args.tarefa;
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  await flush();
  page
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico")
    .fire("click");
  await flush();
  assert.match(page.textContent, /Nota do agente: Parei no teste 3/);
  page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-unblock-t-mc07")
    .fire("click");
  await flush();
  assert.equal(salvas.length, 1);
  assert.equal(salvas[0].tarefa.estado, "pronto");
  assert.equal(salvas[0].tarefa.motivo_bloqueio, "");
  assert.equal(salvas[0].expectedVersion, 2);
});
