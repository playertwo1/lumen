// MC09: testes sintéticos da fila autorizada por projeto e escolha explicável pela cota.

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

const { kanbanPage } = await import("../src/hub/pages/kanban.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);

const makeTodo = (over = {}) => ({
  id: "t-mc09",
  text: "Implementar fila segura",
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
  task_id: "t-mc09",
  project_repo: "dono/piloto",
  tipo: "feature",
  estado: "pronto",
  human_only: false,
  objective: "Implementar fila segura",
  scope_in: [],
  scope_out: [],
  versao_criterio: 1,
  criterios_aceite: [],
  dependencias: [],
  reserva: null,
  geracao_reserva_atual: 0,
  motivo_bloqueio: null,
  version: 1,
  created_at: 100,
  updated_at: 200,
  ...over,
});

function setupMock({ projeto, filaVisao, calls }) {
  internals.invoke = async (cmd, args) => {
    calls.push({ cmd, args });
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
        delegacoes_corrompidas: false,
        pausa_global: false,
        projetos: [projeto],
        tarefas: [makeTarefaMc()],
        bloqueios: {},
      };
    }
    if (cmd === "mc_delegar_listar") return [];
    if (cmd === "mc_fila_ler") return filaVisao;
    if (cmd === "mc_fila_salvar_config") {
      return {
        ...projeto,
        fila_habilitada: args.habilitada,
        fila_pausada: args.pausada,
        fila_limite: args.limite,
      };
    }
    return originalInvoke(cmd, args);
  };
}

test("fila desligada nao chama leitura de cota", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  const calls = [];
  setupMock({
    calls,
    projeto: {
      repo: "dono/piloto",
      agentes_permitidos: ["claude", "codex"],
      wip_limit: 3,
      restricoes: [],
      fila_habilitada: false,
      fila_pausada: false,
      fila_limite: 3,
    },
    filaVisao: null,
  });

  const page = root();
  await kanbanPage(page, makeCtx());
  await flush();

  page
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico")
    .fire("click");
  await flush();

  assert.equal(
    calls.filter((c) => c.cmd === "mc_fila_ler").length,
    0,
    "nao deve chamar mc_fila_ler quando fila desligada",
  );
  assert.match(page.textContent ?? "", /Fila desligada neste projeto/);
});

test("pausar fila tem efeito imediato e limpa a lista", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  const calls = [];
  setupMock({
    calls,
    projeto: {
      repo: "dono/piloto",
      agentes_permitidos: ["claude", "codex"],
      wip_limit: 3,
      restricoes: [],
      fila_habilitada: true,
      fila_pausada: false,
      fila_limite: 3,
    },
    filaVisao: {
      repo: "dono/piloto",
      habilitada: true,
      pausada: false,
      pausa_global: false,
      limite_efetivo: 3,
      em_andamento: 0,
      itens: [
        {
          posicao: 1,
          task_id: "t-mc09",
          titulo: "Implementar fila segura",
          project_repo: "dono/piloto",
          pronto_para_previa: true,
          recomendacao: {
            task_id: "t-mc09",
            project_repo: "dono/piloto",
            recomendado: {
              agente: "codex",
              cota: {
                agente: "codex",
                estado: "disponivel",
                sessao_livre_pct: 80,
                semana_livre_pct: 70,
                lido_em_sec: 1000,
                motivo: "5h 80% livre; semana 70% livre",
              },
              pontuacao: 575,
              preferido_pelo_dono: false,
              motivo: "5h 80% livre; semana 70% livre",
            },
            alternativas: [],
            recusados: [],
            bloqueio_tarefa: null,
            resumo_motivo: "Codex: 5h 80% livre; semana 70% livre",
          },
        },
      ],
    },
  });

  const page = root();
  await kanbanPage(page, makeCtx());
  await flush();
  page
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico")
    .fire("click");
  await flush();

  assert.match(page.textContent ?? "", /Agente sugerido: codex/);
  assert.match(page.textContent ?? "", /Por que este agente/);

  const gaveta = () =>
    page
      .find("details")
      .find((d) => d.className.includes("kb-tech-fila-drawer"));
  const antes = gaveta();
  assert.equal(antes.open, false, "a fila começa recolhida");
  antes.open = true;

  page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-fila-pause")
    .fire("click");
  await flush();

  assert.notEqual(gaveta(), antes, "a ação redesenhou o quadro");
  assert.equal(gaveta().open, true, "o redesenho não fecha a gaveta aberta");

  const saveCall = calls.find((c) => c.cmd === "mc_fila_salvar_config");
  assert.ok(saveCall, "deve salvar pausa da fila");
  assert.equal(saveCall.args.pausada, true);
  assert.match(page.textContent ?? "", /Fila pausada/);
  assert.doesNotMatch(page.textContent ?? "", /Agente sugerido: codex/);
});

test("sem cota confiavel mostra aviso e nao recomenda agente", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  const calls = [];
  setupMock({
    calls,
    projeto: {
      repo: "dono/piloto",
      agentes_permitidos: ["claude", "codex"],
      wip_limit: 3,
      restricoes: [],
      fila_habilitada: true,
      fila_pausada: false,
      fila_limite: 3,
    },
    filaVisao: {
      repo: "dono/piloto",
      habilitada: true,
      pausada: false,
      pausa_global: false,
      limite_efetivo: 3,
      em_andamento: 0,
      itens: [
        {
          posicao: 1,
          task_id: "t-mc09",
          titulo: "Implementar fila segura",
          project_repo: "dono/piloto",
          pronto_para_previa: true,
          recomendacao: {
            task_id: "t-mc09",
            project_repo: "dono/piloto",
            recomendado: null,
            alternativas: [],
            recusados: [
              {
                agente: "claude",
                codigo: "cota_vencida",
                motivo: "cota do Claude vencida (>1h)",
              },
            ],
            bloqueio_tarefa: "sem_candidato_autorizado",
            resumo_motivo:
              "Sem cota confiável para recomendar automaticamente (Claude: cota do Claude vencida (>1h)).",
          },
        },
      ],
    },
  });

  const page = root();
  await kanbanPage(page, makeCtx());
  await flush();
  page
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico")
    .fire("click");
  await flush();

  const text = page.textContent ?? "";
  assert.match(text, /Sem cota confiável/);
  assert.doesNotMatch(text, /Agente sugerido:/);
  assert.match(text, /cota do Claude vencida/);
});

test("revisar e lancar abre a previa existente com agente sugerido sem lancar", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  const calls = [];
  setupMock({
    calls,
    projeto: {
      repo: "dono/piloto",
      agentes_permitidos: ["claude", "codex"],
      wip_limit: 3,
      restricoes: [],
      fila_habilitada: true,
      fila_pausada: false,
      fila_limite: 3,
    },
    filaVisao: {
      repo: "dono/piloto",
      habilitada: true,
      pausada: false,
      pausa_global: false,
      limite_efetivo: 3,
      em_andamento: 0,
      itens: [
        {
          posicao: 1,
          task_id: "t-mc09",
          titulo: "Implementar fila segura",
          project_repo: "dono/piloto",
          pronto_para_previa: true,
          recomendacao: {
            task_id: "t-mc09",
            project_repo: "dono/piloto",
            recomendado: {
              agente: "codex",
              cota: {
                agente: "codex",
                estado: "disponivel",
                sessao_livre_pct: 75,
                semana_livre_pct: 65,
                lido_em_sec: 1000,
                motivo: "5h 75% livre; semana 65% livre",
              },
              pontuacao: 570,
              preferido_pelo_dono: false,
              motivo: "5h 75% livre; semana 65% livre",
            },
            alternativas: [],
            recusados: [
              {
                agente: "claude",
                codigo: "cota_vencida",
                motivo: "cota do Claude vencida (>1h)",
              },
            ],
            bloqueio_tarefa: null,
            resumo_motivo: "Codex: 5h 75% livre; semana 65% livre",
          },
        },
      ],
    },
  });

  const page = root();
  await kanbanPage(page, makeCtx());
  await flush();
  page
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico")
    .fire("click");
  await flush();

  page
    .find("button")
    .find(
      (b) => b.getAttribute("data-focus-key") === "kb-mc-fila-launch-t-mc09",
    )
    .fire("click");
  await flush();

  const agentSelect = page
    .find("select")
    .find((s) => s.getAttribute("data-focus-key") === "kb-mc-delegar-agent");
  assert.ok(agentSelect, "deve abrir o formulario existente de previa");
  assert.equal(agentSelect.value, "codex");
  assert.equal(
    calls.filter((c) => c.cmd === "mc_delegar_preparar").length,
    0,
    "nao deve preparar automaticamente",
  );
  assert.equal(
    calls.filter((c) => c.cmd === "mc_delegar_confirmar").length,
    0,
    "nao deve lancar automaticamente",
  );
});

const projetoFila = (repo) => ({
  repo,
  agentes_permitidos: ["claude", "codex"],
  wip_limit: 3,
  restricoes: [],
  fila_habilitada: true,
  fila_pausada: false,
  fila_limite: null,
});

async function abrirTecnico() {
  const page = root();
  await kanbanPage(page, makeCtx());
  await flush();
  page
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico")
    .fire("click");
  await flush();
  return page;
}

test("pausar durante a consulta de cota vale na hora e descarta a resposta", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  const calls = [];
  setupMock({ calls, projeto: projetoFila("dono/piloto"), filaVisao: null });
  const base = internals.invoke;
  const pendentes = [];
  internals.invoke = (cmd, args) => {
    if (cmd !== "mc_fila_ler") return base(cmd, args);
    calls.push({ cmd, args });
    return new Promise((resolve) => pendentes.push(resolve));
  };

  const page = await abrirTecnico();
  assert.ok(pendentes.length > 0);
  page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-fila-pause")
    .fire("click");
  await flush();

  const salvo = calls.find((c) => c.cmd === "mc_fila_salvar_config");
  assert.equal(salvo?.args.pausada, true);
  // Mudar só a pausa não congela um limite que o dono nunca definiu.
  assert.equal(salvo?.args.limite, null);

  for (const resolve of pendentes) {
    resolve({
      repo: "dono/piloto",
      habilitada: true,
      pausada: false,
      pausa_global: false,
      limite_efetivo: 3,
      em_andamento: 0,
      itens: [],
    });
  }
  await flush();
  assert.match(page.textContent ?? "", /Fila pausada/);
  assert.match(page.textContent ?? "", /Fila de dono\/piloto/);
});

test("falha ao salvar volta ao estado gravado e mostra o motivo", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  const calls = [];
  setupMock({
    calls,
    projeto: projetoFila("dono/piloto"),
    filaVisao: {
      repo: "dono/piloto",
      habilitada: true,
      pausada: false,
      pausa_global: false,
      limite_efetivo: 3,
      em_andamento: 0,
      itens: [],
    },
  });
  const base = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "mc_fila_salvar_config") throw "Falha sintética ao gravar.";
    return base(cmd, args);
  };

  const page = await abrirTecnico();
  page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-fila-pause")
    .fire("click");
  await flush();

  const texto = page.textContent ?? "";
  assert.match(texto, /Falha sintética ao gravar/);
  assert.match(texto, /Pausar fila agora/);
  assert.doesNotMatch(texto, /Fila pausada/);
});

test("badge .kb-tech-fila-meta reflete desligada, pausa global, pausada, carregando, erro, populada e vazia em pt-BR e en", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
    setLanguage("en");
  });

  const metaOf = (page) =>
    page.find(".kb-tech-fila-meta")[0]?.textContent ?? "";

  const scenarios = [
    {
      name: "off",
      projeto: { ...projetoFila("dono/piloto"), fila_habilitada: false },
      pausaGlobal: false,
      fila: null,
      expectedPt: "Desligado",
      expectedEn: "Off",
    },
    {
      name: "global-pause",
      projeto: projetoFila("dono/piloto"),
      pausaGlobal: true,
      fila: null,
      expectedPt: "Pausa global",
      expectedEn: "Global pause",
    },
    {
      name: "paused",
      projeto: { ...projetoFila("dono/piloto"), fila_pausada: true },
      pausaGlobal: false,
      fila: null,
      expectedPt: "Em pausa",
      expectedEn: "Paused",
    },
    {
      name: "loading",
      projeto: projetoFila("dono/piloto"),
      pausaGlobal: false,
      fila: () => new Promise(() => {}),
      expectedPt: "Verificando fila…",
      expectedEn: "Checking queue…",
    },
    {
      name: "error",
      projeto: projetoFila("dono/piloto"),
      pausaGlobal: false,
      fila: () => Promise.reject("erro sintético de leitura"),
      expectedPt: "Erro na fila",
      expectedEn: "Queue error",
    },
    {
      name: "populated-suggested",
      projeto: projetoFila("dono/piloto"),
      pausaGlobal: false,
      fila: {
        repo: "dono/piloto",
        habilitada: true,
        pausada: false,
        pausa_global: false,
        limite_efetivo: 3,
        em_andamento: 0,
        itens: [
          {
            task_id: "t-1",
            titulo: "Tarefa",
            prioridade: "normal",
            motivos: [],
            recomendacao: {
              recomendado: { agente: "claude", motivo: "melhor margem" },
              resumo_motivo: "melhor margem",
              alternativas: [],
              recusados: [],
              aviso: null,
            },
          },
        ],
      },
      expectedPt: "1 na fila · Sugerido: claude",
      expectedEn: "1 in queue · Suggested: claude",
    },
    {
      name: "populated-no-agent",
      projeto: projetoFila("dono/piloto"),
      pausaGlobal: false,
      fila: {
        repo: "dono/piloto",
        habilitada: true,
        pausada: false,
        pausa_global: false,
        limite_efetivo: 3,
        em_andamento: 0,
        itens: [
          {
            task_id: "t-1",
            titulo: "Tarefa",
            prioridade: "normal",
            motivos: [],
            recomendacao: {
              recomendado: null,
              resumo_motivo: "sem cota",
              alternativas: [],
              recusados: [],
              aviso: "sem cota",
            },
          },
        ],
      },
      expectedPt: "1 na fila",
      expectedEn: "1 in queue",
    },
    {
      name: "empty",
      projeto: projetoFila("dono/piloto"),
      pausaGlobal: false,
      fila: {
        repo: "dono/piloto",
        habilitada: true,
        pausada: false,
        pausa_global: false,
        limite_efetivo: 3,
        em_andamento: 0,
        itens: [],
      },
      expectedPt: "Sem tarefas elegíveis",
      expectedEn: "No eligible tasks",
    },
  ];

  for (const [locale, key] of [
    ["pt-BR", "expectedPt"],
    ["en", "expectedEn"],
  ]) {
    setLanguage(locale);
    for (const sc of scenarios) {
      setupMock({
        calls: [],
        projeto: sc.projeto,
        filaVisao: typeof sc.fila === "function" ? null : sc.fila,
      });
      if (sc.pausaGlobal || typeof sc.fila === "function") {
        const base = internals.invoke;
        internals.invoke = async (cmd, args) => {
          if (cmd === "mc_fila_ler" && typeof sc.fila === "function") {
            return sc.fila();
          }
          const out = await base(cmd, args);
          if (cmd === "mc_quadro_ler" && sc.pausaGlobal) {
            return { ...out, pausa_global: true };
          }
          return out;
        };
      }
      const page = await abrirTecnico();
      assert.equal(
        metaOf(page),
        sc[key],
        `${locale} / ${sc.name} deve exibir "${sc[key]}"`,
      );
    }
  }
});
