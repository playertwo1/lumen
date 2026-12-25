// MC08: testes sintéticos da UI de transferência supervisionada (prévia, confirmação,
// recusa com motivo e congelar/descongelar).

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
  id: "t-mc08",
  text: "Tarefa transferivel sintetica",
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
  task_id: "t-mc08",
  project_repo: "dono/piloto",
  tipo: "feature",
  estado: "pronto",
  human_only: false,
  objective: "Objetivo sintetico MC08",
  scope_in: [],
  scope_out: [],
  versao_criterio: 1,
  criterios_aceite: [],
  dependencias: [],
  reserva: {
    titular_id: "hub-dono",
    origem: "manual",
    reservado_em: 100,
    version_reserva: 1,
    expira_em: null,
    geracao: 0,
  },
  motivo_bloqueio: null,
  version: 1,
  created_at: 100,
  updated_at: 100,
  ...over,
});

const makeDelegacaoParada = (over = {}) => ({
  id: "del-mc08-orig",
  task_id: "t-mc08",
  project_repo: "dono/piloto",
  base_path: "C:\\sint\\repo",
  base_branch: "main",
  worktree_path: "C:\\sint\\worktrees\\wt-1",
  branch_criada: "lumen/mc-t-mc08-orig",
  agente: "claude",
  modo: "escrever",
  estado: "encerrada",
  idempotency_key: "idem-orig",
  congelada: false,
  criado_em: 100,
  atualizado_em: 200,
  ...over,
});

test("UI exibe previa de transferencia, confirma e mostra recusa com motivo", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));

  let recusar = true;
  let confirmCalls = 0;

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
        pausa_global: false,
        projetos: [],
        tarefas: [makeTarefaMc()],
        bloqueios: {},
      };
    }
    if (cmd === "mc_delegar_listar") {
      return [
        makeDelegacaoParada(),
        // Transferência que falhou ao abrir não pode esconder a origem.
        makeDelegacaoParada({
          id: "del-mc08-recusada",
          estado: "recusada",
          atualizado_em: 250,
        }),
      ];
    }
    if (cmd === "mc_delegar_preparar_transferencia") {
      if (recusar) {
        throw JSON.stringify({
          codigo: "base_divergente",
          motivo: "A base das mudanças divergiu desde a prévia.",
          pode_planejar: false,
        });
      }
      return {
        token: "tok-transf-1",
        idempotency_key: "idem-transf-1",
        task_id: args.pedido.task_id,
        delegacao_origem_id: args.pedido.delegacao_origem_id,
        agente_origem: "claude",
        worktree_path: "C:\\sint\\worktrees\\wt-1",
        novo_agente: args.pedido.novo_agente,
        checkpoint: {
          base_branch: "main",
          base_sha: "2222222222222222222222222222222222222222",
          head_sha: "1111111111111111111111111111111111111111",
          diff_resumo: {
            arquivos: [
              {
                arquivo: "src/app.rs",
                insercoes: 10,
                remocoes: 2,
                nao_rastreado: false,
              },
            ],
            total_arquivos: 1,
            total_insercoes: 10,
            total_remocoes: 2,
          },
          diff_hash: "abcdef1234567890abcdef1234567890abcdef12",
          estado_testes: "passou",
          pendencias: ["Conferir borda"],
          criado_em: 300,
        },
        aviso_conta: null,
        expira_em: Date.now() + 60_000,
      };
    }
    if (cmd === "mc_delegar_confirmar_transferencia") {
      confirmCalls += 1;
      return makeDelegacaoParada({
        id: "del-mc08-nova",
        agente: "codex",
        estado: "aberta",
        transferido_de: "del-mc08-orig",
      });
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

  const transfBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-transfer-t-mc08");
  assert.ok(transfBtn);
  transfBtn.fire("click");
  await flush();

  const promptEl = page
    .find("textarea")
    .find((el) => el.getAttribute("data-focus-key") === "kb-mc-transf-prompt");
  promptEl.value = "Continuar tarefa sintetica";
  promptEl.fire("input");

  // 1) Recusa mostra o motivo.
  page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-transf-preview")
    .fire("click");
  await flush();
  assert.match(page.textContent ?? "", /A base das mudanças divergiu/);

  // 2) Prévia aceita exibe comparação sem jargão e confirma.
  recusar = false;
  page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-transf-preview")
    .fire("click");
  await flush();

  const previewText = page.textContent ?? "";
  assert.match(previewText, /claude → codex/);
  assert.match(previewText, /Impressão das mudanças: abcdef123456/);
  assert.match(previewText, /Conferir borda/);
  assert.match(previewText, /Cópia isolada/);
  assert.doesNotMatch(previewText, /\bworktree\b/i);
  assert.doesNotMatch(previewText, /\bhash\b/i);
  assert.doesNotMatch(previewText, /\bMCP\b/);

  page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-transf-confirm")
    .fire("click");
  await flush();
  assert.equal(confirmCalls, 1);
});

test("UI congela e descongela delegacao parada", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));

  let congelada = false;
  let freezeCalls = 0;
  let unfreezeCalls = 0;

  internals.invoke = async (cmd) => {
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
      };
    }
    if (cmd === "mc_delegar_listar") {
      return [makeDelegacaoParada({ congelada })];
    }
    if (cmd === "mc_delegar_congelar") {
      freezeCalls += 1;
      congelada = true;
      return makeDelegacaoParada({ congelada: true });
    }
    if (cmd === "mc_delegar_descongelar") {
      unfreezeCalls += 1;
      congelada = false;
      return makeDelegacaoParada({ congelada: false });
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

  const freezeBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-freeze-t-mc08");
  assert.ok(freezeBtn);
  freezeBtn.fire("click");
  await flush();
  await flush();

  assert.equal(freezeCalls, 1);
  assert.match(page.textContent ?? "", /Congelada/);
  assert.equal(
    page
      .find("button")
      .find(
        (b) => b.getAttribute("data-focus-key") === "kb-mc-transfer-t-mc08",
      ),
    undefined,
  );

  const unfreezeBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-unfreeze-t-mc08");
  assert.ok(unfreezeBtn);
  unfreezeBtn.fire("click");
  await flush();
  await flush();

  assert.equal(unfreezeCalls, 1);
  assert.ok(
    page
      .find("button")
      .find(
        (b) => b.getAttribute("data-focus-key") === "kb-mc-transfer-t-mc08",
      ),
  );
});
