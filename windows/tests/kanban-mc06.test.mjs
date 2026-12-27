// MC06: testes sintéticos do gate técnico, sinais independentes e bloqueio de conclusão no quadro.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush, makeCtxFor } from "./helpers.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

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
  id: "t-mc06",
  text: "Tarefa com gate tecnico",
  due: "Hoje",
  due_date: "2026-12-24",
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
  task_id: "t-mc06",
  project_repo: "dono/piloto",
  tipo: "feature",
  estado: "revisao",
  human_only: false,
  objective: "Objetivo sintetico MC06",
  scope_in: [],
  scope_out: [],
  versao_criterio: 1,
  criterios_aceite: [],
  dependencias: [],
  reserva: null,
  motivo_bloqueio: null,
  evidencias: {
    sessao_estado: "encerrada",
    pr_ref: null,
    ci_estado: null,
    revisao_estado: "pendente",
    testes_locais: "falhou",
    aceite_humano: null,
    release_validada: false,
    teste_real_validado: false,
  },
  version: 2,
  created_at: 100,
  updated_at: 200,
  ...over,
});

test("canMoveTechItem bloqueia concluido quando gate MC06 nao permite", () => {
  setLanguage("pt-BR");
  const blockedItem = {
    id: "t-mc06",
    triageId: "todo:t-mc06",
    origin: "todo",
    source: "tarefas",
    title: "Tarefa com gate",
    project: "dono/piloto",
    originalColumn: "precisa",
    techColumn: "pronto",
    deferred: false,
    humanOnly: false,
    executionBlocked: false,
    blockReason: null,
    canReopen: false,
    originalIndex: 0,
    mcVersion: 2,
    mcGate: {
      pode_concluir: false,
      pendencias: [
        {
          codigo: "revisao_pendente",
          motivo: "Revisão técnica pendente.",
          proxima_acao: "Clique em Marcar revisado.",
        },
      ],
      nao_bloqueantes: [],
    },
  };

  const denied = kanban.canMoveTechItem(blockedItem, "concluido", 0, 3);
  assert.equal(denied.ok, false);
  assert.match(denied.reason, /Revisão técnica pendente/);

  const allowedItem = {
    ...blockedItem,
    mcGate: { pode_concluir: true, pendencias: [], nao_bloqueantes: [] },
  };
  assert.deepEqual(kanban.canMoveTechItem(allowedItem, "concluido", 0, 3), {
    ok: true,
  });
});

test("UI exibe sinais separados, controles distintos e Concluir desabilitado sem gate", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));

  const chamadas = [];
  internals.invoke = async (cmd, args) => {
    chamadas.push({ cmd, args });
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
        pausa_global: false,
        projetos: [],
        tarefas: [makeTarefaMc()],
        bloqueios: {},
        gates: {
          "t-mc06": {
            pode_concluir: false,
            pendencias: [
              {
                codigo: "testes_locais_falhou",
                motivo: "Os testes locais falharam.",
                proxima_acao: "Corrija e registre passaram.",
              },
            ],
            nao_bloqueantes: [
              {
                codigo: "release_pendente",
                motivo: "Release ainda não validada (não bloqueia).",
                proxima_acao: "Valide quando publicada.",
              },
            ],
          },
        },
      };
    }
    if (cmd === "mc_delegar_listar") return [];
    if (cmd === "mc_quadro_marcar_revisao") return makeTarefaMc({ version: 3 });
    if (cmd === "mc_quadro_aprovar_aceite") return makeTarefaMc({ version: 3 });
    if (cmd === "mc_quadro_vincular_pr") return makeTarefaMc({ version: 3 });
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

  const text = page.textContent;
  assert.match(text, /Aceite técnico/);
  assert.match(text, /Sessão: Terminou/);
  assert.match(text, /Testes locais: Falhou/);
  assert.match(text, /Revisão: Pendente/);
  assert.match(text, /Release validada: não/);
  assert.match(text, /Teste real validado: não/);
  assert.match(text, /Os testes locais falharam/);
  assert.match(text, /Não bloqueia/);
  assert.doesNotMatch(text, /\bMerge\b/i);

  const reviewBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-review-t-mc06");
  const approveBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-approve-t-mc06");
  const concludeBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-conclude-t-mc06");
  assert.ok(reviewBtn && approveBtn && concludeBtn);
  assert.equal(concludeBtn.disabled, true);
  assert.equal(concludeBtn.getAttribute("aria-disabled"), "true");

  // Marcar revisado chama comando próprio
  reviewBtn.fire("click");
  await flush();
  assert.ok(chamadas.some((c) => c.cmd === "mc_quadro_marcar_revisao"));

  // Aprovar exige motivo e chama comando distinto (reconsulta DOM após redraw)
  const reasonInput = page
    .find("input")
    .find(
      (el) =>
        el.getAttribute("data-focus-key") === "kb-mc-accept-reason-t-mc06",
    );
  reasonInput.value = "Evidência conferida";
  page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-approve-t-mc06")
    .fire("click");
  await flush();
  assert.ok(
    chamadas.some(
      (c) =>
        c.cmd === "mc_quadro_aprovar_aceite" &&
        c.args.motivo === "Evidência conferida",
    ),
  );

  // Vincular PR manda só o número da PR
  const prInput = page
    .find("input")
    .find(
      (el) => el.getAttribute("data-focus-key") === "kb-mc-pr-input-t-mc06",
    );
  prInput.value = "42";
  page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-pr-link-t-mc06")
    .fire("click");
  await flush();
  assert.ok(
    chamadas.some(
      (c) => c.cmd === "mc_quadro_vincular_pr" && c.args.prNumber === 42,
    ),
  );
});

test("coluna concluido segue o registro tecnico, nao a posicao local", () => {
  const base = { id: "t-mc06", techColumn: "concluido", canReopen: true };
  const ver = (estado, techColumn, overrides) =>
    kanban.applyMcSnapshot(
      [{ ...base, techColumn }],
      {
        tarefas: [makeTarefaMc({ estado })],
        bloqueios: {},
      },
      overrides,
    )[0];
  assert.equal(ver("revisao", "concluido").techColumn, "executando");
  assert.equal(ver("pronto", "concluido").techColumn, "pronto");
  assert.equal(ver("pronto", "concluido").canReopen, false);
  assert.equal(ver("concluido", "pronto").techColumn, "concluido");
  assert.equal(ver("concluido", "pronto").canReopen, true);
  assert.equal(ver("revisao", "pronto").techColumn, "executando");
  const posto = new Map([["t-mc06", "adiado"]]);
  assert.equal(ver("revisao", "adiado", posto).techColumn, "adiado");
});

test("mover para concluido e reabrir gravam no registro tecnico", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  let tarefa = makeTarefaMc();
  let recusar = true;
  const chamadas = [];
  internals.invoke = async (cmd) => {
    chamadas.push(cmd);
    if (cmd === "kanban_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "tasks_state") return { items: [makeTodo()] };
    if (cmd === "mc_delegar_listar") return [];
    if (cmd === "mc_quadro_ler")
      return {
        projetos: [],
        tarefas: [tarefa],
        bloqueios: {},
        gates: {
          "t-mc06": {
            pode_concluir: true,
            pendencias: [],
            nao_bloqueantes: [],
          },
        },
      };
    if (cmd === "mc_quadro_concluir") {
      if (recusar) throw "Versao desatualizada";
      tarefa = makeTarefaMc({ estado: "concluido", version: 3 });
      return tarefa;
    }
    if (cmd === "mc_quadro_reabrir_aceite") {
      tarefa = makeTarefaMc({ estado: "revisao", version: 4 });
      return tarefa;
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
  const coluna = () =>
    page
      .find("article")
      .concat(page.find("div"), page.find("li"))
      .find((el) => el.getAttribute("data-tech-column"))
      .getAttribute("data-tech-column");
  const mover = async (to) => {
    const select = page
      .find("select")
      .find((s) => s.getAttribute("data-focus-key") === "kb-tech-move-t-mc06");
    select.value = to;
    select.fire("change");
    await flush();
    await flush();
  };

  await mover("concluido");
  assert.notEqual(
    coluna(),
    "concluido",
    "recusa do registro nao move o cartao",
  );
  recusar = false;
  await mover("concluido");
  assert.equal(coluna(), "concluido");
  await mover("pronto");
  assert.ok(chamadas.includes("mc_quadro_reabrir_aceite"));
  assert.equal(coluna(), "pronto");
});

test("Gate localiza todos os enums sem vazar tokens crus em pt-BR e en", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
    setLanguage("en");
  });

  const casos = [
    {
      ev: {
        sessao_estado: "nenhuma",
        pr_ref: {
          repo: "dono/piloto",
          number: 10,
          estado: "aberta",
          head_sha: "abcdef123456",
          url: "https://github.com/dono/piloto/pull/10",
          lido_em: 100,
        },
        ci_estado: { estado: "verde", head_sha: "abcdef123456", lido_em: 100 },
        revisao_estado: "pendente",
        testes_locais: "pendente",
        aceite_humano: null,
        release_validada: false,
        teste_real_validado: false,
      },
      pt: [
        /Sessão: Nenhum/,
        /PR: dono\/piloto#10 · Aberta · abcdef1/,
        /CI: Verde · abcdef1/,
        /Revisão: Pendente/,
        /Testes locais: Pendente/,
      ],
      en: [
        /Session: None/,
        /PR: dono\/piloto#10 · Pull request open · abcdef1/,
        /CI: Green · abcdef1/,
        /Review: Pending/,
        /Local tests: Pending/,
      ],
    },
    {
      ev: {
        sessao_estado: "aberta",
        pr_ref: {
          repo: "dono/piloto",
          number: 11,
          estado: "rascunho",
          head_sha: "1122334455",
          url: "https://github.com/dono/piloto/pull/11",
          lido_em: 100,
        },
        ci_estado: {
          estado: "vermelho",
          head_sha: "1122334455",
          lido_em: 100,
        },
        revisao_estado: "revisado",
        testes_locais: "passou",
        aceite_humano: null,
        release_validada: false,
        teste_real_validado: false,
      },
      pt: [
        /Sessão: Aberta/,
        /PR: dono\/piloto#11 · Rascunho · 1122334/,
        /CI: Vermelho · 1122334/,
        /Revisão: Revisado/,
        /Testes locais: Passou/,
      ],
      en: [
        /Session: Running/,
        /PR: dono\/piloto#11 · Draft · 1122334/,
        /CI: Red · 1122334/,
        /Review: Reviewed/,
        /Local tests: Passed/,
      ],
    },
    {
      ev: {
        sessao_estado: "incerta",
        pr_ref: {
          repo: "dono/piloto",
          number: 12,
          estado: "fechada",
          head_sha: "9988776655",
          url: "https://github.com/dono/piloto/pull/12",
          lido_em: 100,
        },
        ci_estado: {
          estado: "desconhecido",
          head_sha: "9988776655",
          lido_em: 100,
        },
        revisao_estado: "pendente",
        testes_locais: "falhou",
        aceite_humano: null,
        release_validada: false,
        teste_real_validado: false,
      },
      pt: [
        /Sessão: Incerta/,
        /PR: dono\/piloto#12 · Fechada · 9988776/,
        /CI: Desconhecido · 9988776/,
        /Testes locais: Falhou/,
      ],
      en: [
        /Session: Uncertain/,
        /PR: dono\/piloto#12 · Closed · 9988776/,
        /CI: Unknown · 9988776/,
        /Local tests: Failed/,
      ],
    },
    {
      ev: {
        sessao_estado: "encerrada",
        pr_ref: {
          repo: "dono/piloto",
          number: 13,
          estado: "integrada",
          head_sha: "5544332211",
          url: "https://github.com/dono/piloto/pull/13",
          lido_em: 100,
        },
        ci_estado: { estado: "nenhum", head_sha: "5544332211", lido_em: 100 },
        revisao_estado: "revisado",
        testes_locais: "passou",
        aceite_humano: null,
        release_validada: false,
        teste_real_validado: false,
      },
      pt: [
        /Sessão: Terminou/,
        /PR: dono\/piloto#13 · Integrada · 5544332/,
        /CI: Nenhum · 5544332/,
      ],
      en: [
        /Session: Ended/,
        /PR: dono\/piloto#13 · Merged · 5544332/,
        /CI: None · 5544332/,
      ],
    },
    {
      ev: {
        sessao_estado: "encerrada",
        pr_ref: null,
        ci_estado: { estado: "pendente", head_sha: null, lido_em: 100 },
        revisao_estado: "pendente",
        testes_locais: "pendente",
        aceite_humano: null,
        release_validada: false,
        teste_real_validado: false,
      },
      pt: [/CI: Pendente · —/],
      en: [/CI: Pending · —/],
    },
  ];

  let currentEv = casos[0].ev;
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "tasks_state") return { items: [makeTodo()] };
    if (cmd === "mc_delegar_listar") return [];
    if (cmd === "mc_quadro_ler") {
      return {
        projetos: [],
        tarefas: [makeTarefaMc({ evidencias: currentEv })],
        bloqueios: {},
        gates: {},
      };
    }
    return undefined;
  };

  for (const lang of ["pt-BR", "en"]) {
    setLanguage(lang);
    for (const caso of casos) {
      currentEv = caso.ev;
      const page = root();
      await kanbanPage(page, makeCtx());
      await flush();
      page
        .find("button")
        .find((b) => b.getAttribute("data-view-mode") === "tecnico")
        .fire("click");
      await flush();
      const signals = page.querySelector(".kb-gate-signals");
      assert.ok(signals);
      const text = signals.textContent;
      for (const re of lang === "pt-BR" ? caso.pt : caso.en) {
        assert.match(text, re);
      }
      if (lang === "en") {
        assert.doesNotMatch(
          text,
          /\b(nenhuma|aberta|encerrada|incerta|rascunho|fechada|integrada|verde|vermelho|desconhecido|nenhum|pendente|revisado|passou|falhou)\b/,
        );
      }
    }
  }
});

test("Gate preserva rascunhos de PR e aceite entre redraws, acoes e eventos de fundo, limpando so apos sucesso", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
    setLanguage("en");
  });
  setLanguage("pt-BR");

  let boardCalls = 0;
  let tasksCalls = 0;
  let failPrLink = true;
  let tarefa = makeTarefaMc();

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:event|")) return originalInvoke(cmd, args);
    if (cmd === "kanban_board") {
      boardCalls += 1;
      return { available: true, brain: "ok", cards: [] };
    }
    if (cmd === "tasks_state") {
      tasksCalls += 1;
      return { items: [makeTodo()] };
    }
    if (cmd === "mc_delegar_listar") return [];
    if (cmd === "mc_quadro_ler") {
      return {
        projetos: [],
        tarefas: [tarefa],
        bloqueios: {},
        gates: {
          "t-mc06": {
            pode_concluir: false,
            pendencias: [],
            nao_bloqueantes: [],
          },
        },
      };
    }
    if (cmd === "mc_quadro_marcar_testes_locais") {
      tarefa = makeTarefaMc({
        version: tarefa.version + 1,
        evidencias: { ...tarefa.evidencias, testes_locais: args.estado },
      });
      return tarefa;
    }
    if (cmd === "mc_quadro_marcar_revisao") {
      tarefa = makeTarefaMc({
        version: tarefa.version + 1,
        evidencias: { ...tarefa.evidencias, revisao_estado: args.estado },
      });
      return tarefa;
    }
    if (cmd === "mc_quadro_vincular_pr") {
      if (failPrLink) throw "Falha temporaria ao consultar PR";
      tarefa = makeTarefaMc({
        version: tarefa.version + 1,
        evidencias: {
          ...tarefa.evidencias,
          pr_ref: {
            repo: "dono/piloto",
            number: args.prNumber,
            estado: "aberta",
            head_sha: "abc1234",
            url: `https://github.com/dono/piloto/pull/${args.prNumber}`,
            lido_em: 300,
          },
        },
      });
      return tarefa;
    }
    if (cmd === "mc_quadro_aprovar_aceite") {
      tarefa = makeTarefaMc({
        version: tarefa.version + 1,
        evidencias: {
          ...tarefa.evidencias,
          aceite_humano: {
            aprovado_em: 300,
            motivo: args.motivo,
            head_sha: "abc1234",
          },
        },
      });
      return tarefa;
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

  const getPrInput = () =>
    page.querySelector('[data-focus-key="kb-mc-pr-input-t-mc06"]');
  const getReasonInput = () =>
    page.querySelector('[data-focus-key="kb-mc-accept-reason-t-mc06"]');

  getPrInput().value = "148";
  getPrInput().fire("input");
  getReasonInput().value = "Revisado com testes";
  getReasonInput().fire("input");

  // 1. Clicking Tests passed and Mark reviewed preserves both unsaved drafts.
  page
    .querySelector('[data-focus-key="kb-mc-tests-pass-t-mc06"]')
    .fire("click");
  await flush();
  await flush();
  assert.equal(getPrInput().value, "148");
  assert.equal(getReasonInput().value, "Revisado com testes");

  page.querySelector('[data-focus-key="kb-mc-review-t-mc06"]').fire("click");
  await flush();
  await flush();
  assert.equal(getPrInput().value, "148");
  assert.equal(getReasonInput().value, "Revisado com testes");

  // 2. Focusing .kb-gate-input defers background whatsapp-pessoal and tasks-changed events.
  const prBeforeBg = getPrInput();
  prBeforeBg.focus();
  const boardCallsBefore = boardCalls;
  const tasksCallsBefore = tasksCalls;
  emit("whatsapp-pessoal", {});
  emit("tasks-changed", {});
  await flush();
  assert.equal(
    boardCalls,
    boardCallsBefore,
    "whatsapp-pessoal deferred while focused in .kb-gate-input",
  );
  assert.equal(
    tasksCalls,
    tasksCallsBefore,
    "tasks-changed deferred while focused in .kb-gate-input",
  );
  assert.equal(getPrInput().value, "148");
  assert.equal(getReasonInput().value, "Revisado com testes");

  // Blurring flushes deferred refreshes, and persisted drafts still survive the redraw.
  const columns = page.querySelector(".kb-board");
  columns.fire("focusout", { relatedTarget: null });
  await flush();
  await flush();
  assert.ok(boardCalls > boardCallsBefore, "deferred whatsapp-pessoal flushed");
  assert.ok(tasksCalls > tasksCallsBefore, "deferred tasks-changed flushed");
  assert.equal(getPrInput().value, "148");
  assert.equal(getReasonInput().value, "Revisado com testes");

  // 3. Failed PR link mutation keeps the PR draft intact.
  page.querySelector('[data-focus-key="kb-mc-pr-link-t-mc06"]').fire("click");
  await flush();
  await flush();
  assert.equal(getPrInput().value, "148");
  assert.equal(getReasonInput().value, "Revisado com testes");

  // 4. Successful PR link clears PR draft (now reflects ev.pr_ref.number) without wiping reason draft.
  failPrLink = false;
  page.querySelector('[data-focus-key="kb-mc-pr-link-t-mc06"]').fire("click");
  await flush();
  await flush();
  assert.equal(getPrInput().value, "148");
  assert.equal(getReasonInput().value, "Revisado com testes");

  // 5. Successful acceptance clears reason draft.
  page.querySelector('[data-focus-key="kb-mc-approve-t-mc06"]').fire("click");
  await flush();
  await flush();
  assert.equal(getReasonInput().value, "");
});

test("Gate exibe erro inline com foco para PR invalida e motivo vazio, limpa ao digitar e anuncia conclusao", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
    setLanguage("en");
  });
  setLanguage("pt-BR");

  let tarefa = makeTarefaMc();
  let concluded = false;

  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "tasks_state") return { items: [makeTodo()] };
    if (cmd === "mc_delegar_listar") return [];
    if (cmd === "mc_quadro_ler") {
      return {
        projetos: [],
        tarefas: [tarefa],
        bloqueios: {},
        gates: {
          "t-mc06": {
            pode_concluir: true,
            pendencias: [],
            nao_bloqueantes: [],
          },
        },
      };
    }
    if (cmd === "mc_quadro_concluir") {
      concluded = true;
      tarefa = makeTarefaMc({ estado: "concluido", version: 3 });
      return tarefa;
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

  // 1. Invalid PR number binds inline error next to prInput and focuses prInput.
  page.querySelector('[data-focus-key="kb-mc-pr-link-t-mc06"]').fire("click");
  await flush();

  const prInput = page.querySelector(
    '[data-focus-key="kb-mc-pr-input-t-mc06"]',
  );
  assert.equal(prInput.getAttribute("aria-invalid"), "true");
  const prErrId = prInput.getAttribute("aria-describedby");
  assert.ok(prErrId, "prInput linked via aria-describedby");
  const prErrNode = page.querySelector(`#${prErrId}`);
  assert.ok(prErrNode);
  assert.equal(prErrNode.getAttribute("role"), "alert");
  assert.match(prErrNode.textContent, /Informe um número de PR válido/);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "kb-mc-pr-input-t-mc06",
    "invalid PR error focuses prInput",
  );

  // Typing clears PR error and ARIA attributes.
  prInput.value = "148";
  prInput.fire("input");
  assert.equal(prInput.getAttribute("aria-invalid"), null);
  assert.equal(prInput.getAttribute("aria-describedby"), null);
  assert.equal(page.querySelector(`#${prErrId}`), null);

  // 2. Empty acceptance reason binds inline error next to reasonInput and focuses reasonInput.
  page.querySelector('[data-focus-key="kb-mc-approve-t-mc06"]').fire("click");
  await flush();

  const reasonInput = page.querySelector(
    '[data-focus-key="kb-mc-accept-reason-t-mc06"]',
  );
  assert.equal(reasonInput.getAttribute("aria-invalid"), "true");
  const reasonErrId = reasonInput.getAttribute("aria-describedby");
  assert.ok(reasonErrId, "reasonInput linked via aria-describedby");
  const reasonErrNode = page.querySelector(`#${reasonErrId}`);
  assert.ok(reasonErrNode);
  assert.equal(reasonErrNode.getAttribute("role"), "alert");
  assert.match(reasonErrNode.textContent, /Informe o motivo do aceite/);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "kb-mc-accept-reason-t-mc06",
    "empty acceptance reason error focuses reasonInput",
  );

  // Typing clears acceptance reason error and ARIA attributes.
  reasonInput.value = "Ok";
  reasonInput.fire("input");
  assert.equal(reasonInput.getAttribute("aria-invalid"), null);
  assert.equal(reasonInput.getAttribute("aria-describedby"), null);
  assert.equal(page.querySelector(`#${reasonErrId}`), null);

  // 3. Clicking Complete task announces Task completed. instead of Technical evidence updated.
  page.querySelector('[data-focus-key="kb-mc-conclude-t-mc06"]').fire("click");
  await flush();
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(concluded, true);
  const politeRegion = document.body.querySelector(
    '[data-live-region="polite"]',
  );
  assert.ok(politeRegion);
  assert.match(politeRegion.textContent, /Tarefa concluída\./);
  assert.doesNotMatch(politeRegion.textContent, /Evidência técnica atualizada/);
});
