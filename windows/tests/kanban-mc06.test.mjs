// MC06: testes sintéticos do gate técnico, sinais independentes e bloqueio de conclusão no quadro.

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
  assert.match(text, /Sessão: encerrada/);
  assert.match(text, /Testes locais: falhou/);
  assert.match(text, /Revisão: pendente/);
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
