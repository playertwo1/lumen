// MC05: testes sintéticos da UI do registro técnico + reserva (MC04) e da delegação manual
// isolada em 2 passos (prévia com token único + confirmação, base suja e reconciliação).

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
  id: "t-mc05",
  text: "Tarefa delegavel sintetica",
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
  task_id: "t-mc05",
  project_repo: "dono/piloto",
  tipo: "feature",
  estado: "pronto",
  human_only: false,
  objective: "Objetivo sintetico",
  scope_in: [],
  scope_out: [],
  versao_criterio: 1,
  criterios_aceite: [],
  dependencias: [],
  reserva: null,
  motivo_bloqueio: null,
  version: 1,
  created_at: 100,
  updated_at: 100,
  ...over,
});

test("parseMcDelegarError extrai erro estruturado e aceita string simples", () => {
  const json = JSON.stringify({
    codigo: "base_suja",
    motivo: "Alterações pendentes.",
    pode_planejar: true,
  });
  assert.deepEqual(kanban.parseMcDelegarError(json), {
    codigo: "base_suja",
    motivo: "Alterações pendentes.",
    pode_planejar: true,
  });
  assert.deepEqual(kanban.parseMcDelegarError("erro simples"), {
    codigo: "erro",
    motivo: "erro simples",
    pode_planejar: false,
  });
});

test("UI cria registro tecnico com reserva e executa delegacao em 2 passos", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));

  const chamadas = [];
  let temRegistro = false;
  let confirmCalls = 0;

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
        updated_at: 100,
        corrompido: false,
        pausa_global: false,
        projetos: [],
        tarefas: temRegistro ? [makeTarefaMc({ version: 2 })] : [],
        bloqueios: {},
      };
    }
    if (cmd === "mc_delegar_listar") return [];
    if (cmd === "mc_quadro_salvar_projeto") return args.regra;
    if (cmd === "mc_quadro_salvar_tarefa") {
      temRegistro = true;
      return makeTarefaMc({ version: 1 });
    }
    if (cmd === "mc_quadro_reservar") {
      return makeTarefaMc({
        version: 2,
        reserva: {
          titular_id: args.titularId,
          origem: args.origem,
          reservado_em: 200,
          version_reserva: 2,
        },
      });
    }
    if (cmd === "mc_delegar_preparar") {
      if (args.pedido.modo === "escrever") {
        throw JSON.stringify({
          codigo: "base_suja",
          motivo: "Pasta base suja.",
          pode_planejar: true,
        });
      }
      return {
        token: "tok-unico-1",
        idempotency_key: "idem-1",
        task_id: "t-mc05",
        project_repo: "dono/piloto",
        base_path: "C:\\sint\\repo",
        base_branch: "main",
        worktree_preview: null,
        agente: "antigravity",
        modo: "planejar",
        permissoes: "Somente leitura",
        aviso_conta: "abre na conta logada no agy.",
        aviso_base_suja: true,
        expira_em: Date.now() + 60_000,
      };
    }
    if (cmd === "mc_delegar_confirmar") {
      confirmCalls += 1;
      return {
        id: "del-1",
        task_id: args.taskId,
        project_repo: "dono/piloto",
        base_path: "C:\\sint\\repo",
        agente: "antigravity",
        modo: "planejar",
        estado: "aberta",
        idempotency_key: args.idempotencyKey,
        criado_em: 300,
        atualizado_em: 300,
      };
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

  // Abre formulário de registro técnico e salva + reserva.
  const createBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-create-t-mc05");
  assert.ok(createBtn);
  createBtn.fire("click");
  await flush();

  page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-save-reserve")
    .fire("click");
  await flush();
  await flush();

  assert.ok(chamadas.some((c) => c.cmd === "mc_quadro_salvar_tarefa"));
  assert.ok(chamadas.some((c) => c.cmd === "mc_quadro_reservar"));

  // Abre painel de delegação, tenta escrita (base suja), muda para planejar e confirma.
  const delegateBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-delegate-t-mc05");
  assert.ok(delegateBtn);
  delegateBtn.fire("click");
  await flush();

  const promptEl = page
    .find("textarea")
    .find((el) => el.getAttribute("data-focus-key") === "kb-mc-delegar-prompt");
  promptEl.value = "Analisar plano sintetico";
  promptEl.fire("input");

  const modeEl = page
    .find("select")
    .find((el) => el.getAttribute("data-focus-key") === "kb-mc-delegar-mode");
  modeEl.value = "escrever";
  modeEl.fire("change");

  page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-delegar-preview")
    .fire("click");
  await flush();

  assert.match(page.textContent, /Pasta base suja/);
  const fallbackBtn = page
    .find("button")
    .find(
      (b) => b.getAttribute("data-focus-key") === "kb-mc-delegar-fallback-plan",
    );
  assert.ok(fallbackBtn);
  fallbackBtn.fire("click");
  await flush();

  page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-delegar-preview")
    .fire("click");
  await flush();

  assert.match(page.textContent, /conta logada/);
  assert.match(page.textContent, /idem-1/);

  const previewPanel = page.querySelector(".kb-tech-panel");
  assert.ok(previewPanel);
  const statusBanners = previewPanel
    .find("div")
    .filter((el) => el.getAttribute("role") === "status");
  const dirtyStatusBanner = statusBanners.find((el) =>
    /alterações não commitadas/.test(el.textContent),
  );
  assert.ok(
    dirtyStatusBanner,
    "plan-only dirty-base notice renders as role=status banner",
  );
  assert.match(dirtyStatusBanner.textContent, /só planejar está pronto/i);
  assert.doesNotMatch(
    previewPanel.textContent,
    /A escrita foi recusada; use só planejar/i,
  );
  const alertBanners = previewPanel
    .find("div")
    .filter((el) => el.getAttribute("role") === "alert");
  assert.equal(
    alertBanners.length,
    0,
    "plan-only dirty-base preview does not render an error alertBanner",
  );

  const confirmBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-delegar-confirm");
  assert.ok(confirmBtn);
  confirmBtn.fire("click");
  await flush();

  assert.equal(confirmCalls, 1);
});

test("UI exibe lancamento incerto e permite reconciliar manualmente", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));

  let reconciliado = false;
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
        updated_at: 100,
        corrompido: false,
        pausa_global: false,
        projetos: [],
        tarefas: [makeTarefaMc()],
        bloqueios: {},
      };
    }
    if (cmd === "mc_delegar_listar") {
      return [
        {
          id: "del-incerta-1",
          task_id: "t-mc05",
          project_repo: "dono/piloto",
          base_path: "C:\\sint\\repo",
          agente: "claude",
          modo: "escrever",
          estado: reconciliado ? "reconciliada" : "incerta",
          idempotency_key: "idem-inc",
          criado_em: 100,
          atualizado_em: 200,
        },
      ];
    }
    if (cmd === "mc_delegar_reconciliar") {
      reconciliado = true;
      return {
        id: "del-incerta-1",
        task_id: "t-mc05",
        project_repo: "dono/piloto",
        base_path: "C:\\sint\\repo",
        agente: "claude",
        modo: "escrever",
        estado: "reconciliada",
        idempotency_key: "idem-inc",
        criado_em: 100,
        atualizado_em: 300,
      };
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

  assert.match(page.textContent, /Lançamento incerto/);
  const recBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-reconcile-t-mc05");
  assert.ok(recBtn);
  recBtn.fire("click");
  await flush();

  assert.equal(reconciliado, true);
});

test("UI permite reconciliar delegacao aberta e editar pasta local preservando projeto existente", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));

  let reconciliado = false;
  let projetoSalvo = null;
  let tarefaSalvaArgs = null;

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
        updated_at: 100,
        corrompido: false,
        pausa_global: false,
        projetos: [
          {
            repo: "dono/piloto",
            pasta_local: "C:\\sint\\antiga",
            base_branch: "develop",
            agentes_permitidos: ["claude"],
            wip_limit: 4,
            restricoes: ["sem_merge"],
          },
        ],
        tarefas: [
          makeTarefaMc({
            version: 2,
            reserva: {
              titular_id: "hub-dono",
              origem: "manual",
              reservado_em: 100,
              version_reserva: 2,
            },
          }),
        ],
        bloqueios: {},
      };
    }
    if (cmd === "mc_delegar_listar") {
      return [
        {
          id: "del-aberta-1",
          task_id: "t-mc05",
          project_repo: "dono/piloto",
          base_path: "C:\\sint\\antiga",
          agente: "claude",
          modo: "escrever",
          estado: reconciliado ? "reconciliada" : "aberta",
          idempotency_key: "idem-aberta",
          criado_em: 100,
          atualizado_em: 200,
        },
      ];
    }
    if (cmd === "mc_delegar_reconciliar") {
      reconciliado = true;
      return {
        id: "del-aberta-1",
        task_id: "t-mc05",
        project_repo: "dono/piloto",
        base_path: "C:\\sint\\antiga",
        agente: "claude",
        modo: "escrever",
        estado: "reconciliada",
        idempotency_key: "idem-aberta",
        criado_em: 100,
        atualizado_em: 300,
      };
    }
    if (cmd === "mc_quadro_salvar_projeto") {
      projetoSalvo = args.regra;
      return args.regra;
    }
    if (cmd === "mc_quadro_salvar_tarefa") {
      tarefaSalvaArgs = args;
      return makeTarefaMc({ version: 3 });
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

  assert.match(
    page.textContent,
    /Confirme que a sessão terminou antes de reconciliar/,
  );
  const recBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-reconcile-t-mc05");
  assert.ok(recBtn);
  recBtn.fire("click");
  await flush();
  assert.equal(reconciliado, true);

  const editBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-edit-t-mc05");
  assert.ok(editBtn);
  editBtn.fire("click");
  await flush();

  const pastaInput = page
    .find("input")
    .find((el) => el.getAttribute("data-focus-key") === "kb-mc-pasta");
  assert.equal(pastaInput.value, "C:\\sint\\antiga");
  pastaInput.value = "C:\\sint\\nova";
  const branchInput = page
    .find("input")
    .find((el) => el.getAttribute("data-focus-key") === "kb-mc-branch");
  assert.equal(branchInput.value, "develop");

  page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-mc-save")
    .fire("click");
  await flush();

  assert.deepEqual(projetoSalvo, {
    repo: "dono/piloto",
    pasta_local: "C:\\sint\\nova",
    base_branch: "develop",
    agentes_permitidos: ["claude"],
    wip_limit: 4,
    restricoes: ["sem_merge"],
    mcp_habilitado: false,
  });
  assert.equal(tarefaSalvaArgs.expectedVersion, 2);
});

test("Mission Control panels manage focus lifecycle, Escape dismissal, and completion fallback", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));

  let temRegistro = false;
  let resolveSave = null;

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
        updated_at: 100,
        corrompido: false,
        pausa_global: false,
        projetos: [],
        tarefas: temRegistro ? [makeTarefaMc({ version: 1 })] : [],
        bloqueios: {},
      };
    }
    if (cmd === "mc_delegar_listar") return [];
    if (cmd === "mc_quadro_salvar_tarefa") {
      await new Promise((resolve) => {
        resolveSave = resolve;
      });
      temRegistro = true;
      return makeTarefaMc({ version: 1 });
    }
    if (cmd === "mc_delegar_preparar") {
      return {
        token: "tok-focus-1",
        idempotency_key: "idem-focus-1",
        task_id: "t-mc05",
        project_repo: "dono/piloto",
        base_path: "C:\\sint\\repo",
        base_branch: "main",
        worktree_preview: null,
        agente: "claude",
        modo: "planejar",
        permissoes: "Somente leitura",
        aviso_conta: null,
        aviso_base_suja: false,
        expira_em: Date.now() + 60_000,
      };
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

  // 1. Opening record panel moves focus into the first control and Cancel restores trigger.
  const createBtn = page.querySelector(
    '[data-focus-key="kb-mc-create-t-mc05"]',
  );
  assert.ok(createBtn);
  createBtn.focus();
  createBtn.fire("click");
  await flush();

  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "kb-mc-repo",
    "opening record form moves focus to first input",
  );

  page.querySelector('[data-focus-key="kb-mc-cancel"]').fire("click");
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "kb-mc-create-t-mc05",
    "Cancel restores focus to card trigger",
  );

  // 2. Escape inside panel closes and restores focus; Escape outside panel also closes.
  page.querySelector('[data-focus-key="kb-mc-create-t-mc05"]').fire("click");
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "kb-mc-repo",
  );
  document.activeElement.fire("keydown", { key: "Escape" });
  await flush();
  assert.equal(page.querySelector(".kb-tech-panel"), null);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "kb-mc-create-t-mc05",
    "Escape inside panel restores focus to card trigger",
  );

  page.querySelector('[data-focus-key="kb-mc-create-t-mc05"]').fire("click");
  await flush();
  const revertBtn = page.querySelector('[data-focus-key="kb-tech-revert"]');
  revertBtn.focus();
  revertBtn.fire("keydown", { key: "Escape" });
  await flush();
  assert.equal(page.querySelector(".kb-tech-panel"), null);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "kb-mc-create-t-mc05",
    "Escape outside panel dismisses panel and restores focus to card trigger",
  );

  // 3. Busy submit keeps focus inside panel, and completion falls back to kb-mc-edit when create disappears.
  page.querySelector('[data-focus-key="kb-mc-create-t-mc05"]').fire("click");
  await flush();
  const saveBtn = page.querySelector('[data-focus-key="kb-mc-save"]');
  saveBtn.focus();
  saveBtn.fire("click");
  await flush();

  const busyPanel = page.querySelector(".kb-tech-panel");
  assert.ok(busyPanel, "panel remains open while saving");
  assert.equal(
    busyPanel.contains(document.activeElement),
    true,
    "focus stays inside panel while submit buttons disable",
  );
  assert.notEqual(
    document.activeElement?.getAttribute("data-focus-key"),
    "kb-tech-revert",
    "focus does not clamp onto unrelated techBar controls",
  );

  resolveSave();
  await flush();
  await flush();
  assert.equal(page.querySelector(".kb-tech-panel"), null);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "kb-mc-edit-t-mc05",
    "completion falls back to kb-mc-edit trigger when kb-mc-create disappears",
  );

  // 4. Delegation preview and Cancel preview move focus intentionally; Escape restores delegate trigger.
  const delegateBtn = page.querySelector(
    '[data-focus-key="kb-mc-delegate-t-mc05"]',
  );
  assert.ok(delegateBtn);
  delegateBtn.focus();
  delegateBtn.fire("click");
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "kb-mc-delegar-agent",
    "opening delegation form moves focus to first control",
  );

  const promptEl = page.querySelector(
    '[data-focus-key="kb-mc-delegar-prompt"]',
  );
  promptEl.value = "Analisar foco";
  promptEl.fire("input");
  page.querySelector('[data-focus-key="kb-mc-delegar-preview"]').fire("click");
  await flush();

  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "kb-mc-delegar-confirm",
    "entering preview step moves focus to confirm button",
  );

  page
    .querySelector('[data-focus-key="kb-mc-delegar-cancel-preview"]')
    .fire("click");
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "kb-mc-delegar-prompt",
    "canceling preview returns focus to prompt input",
  );

  document.activeElement.fire("keydown", { key: "Escape" });
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "kb-mc-delegate-t-mc05",
    "Escape from delegation form restores focus to delegate trigger",
  );
});

test("Mission Control panels expose named regions with h3 headings, bind field errors, and preserve record drafts", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));

  let temRegistro = false;
  let failSaveBackend = false;
  let failDelegarBackend = false;

  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      return { available: true, brain: "ok", cards: [] };
    }
    if (cmd === "tasks_state") {
      return {
        items: [makeTodo({ tags: [] })],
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
        updated_at: 100,
        corrompido: false,
        pausa_global: false,
        projetos: [],
        tarefas: temRegistro ? [makeTarefaMc({ version: 1 })] : [],
        bloqueios: {},
      };
    }
    if (cmd === "mc_delegar_listar") return [];
    if (cmd === "mc_quadro_salvar_projeto") return {};
    if (cmd === "mc_quadro_salvar_tarefa") {
      if (failSaveBackend) throw "Falha ao gravar no backend";
      temRegistro = true;
      return makeTarefaMc({ version: 1 });
    }
    if (cmd === "mc_delegar_preparar") {
      if (failDelegarBackend) {
        throw JSON.stringify({
          codigo: "erro",
          motivo: "Falha remota de preparação.",
          pode_planejar: false,
        });
      }
      return {
        token: "tok-sem-1",
        idempotency_key: "idem-sem-1",
        task_id: "t-mc05",
        project_repo: "dono/piloto",
        base_path: "C:\\sint\\repo",
        base_branch: "main",
        worktree_preview: null,
        agente: "claude",
        modo: "planejar",
        permissoes: "Somente leitura",
        aviso_conta: null,
        aviso_base_suja: false,
        expira_em: Date.now() + 60_000,
      };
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

  // 1. Technical record panel has named role="region" + <h3> heading.
  page.querySelector('[data-focus-key="kb-mc-create-t-mc05"]').fire("click");
  await flush();

  const recordPanel = page.querySelector(".kb-tech-panel");
  assert.ok(recordPanel);
  assert.equal(recordPanel.getAttribute("role"), "region");
  const recordLabelId = recordPanel.getAttribute("aria-labelledby");
  assert.ok(recordLabelId, "record panel has aria-labelledby");
  const recordHeading = recordPanel.querySelector(`#${recordLabelId}`);
  assert.ok(recordHeading);
  assert.equal(recordHeading.tagName, "H3");
  assert.match(recordHeading.textContent, /Registro técnico/);

  // 2. Typing draft values and triggering invalid repo error preserves draft, binds aria-invalid + aria-describedby, and focuses repoInput.
  const repoInput = page.querySelector('[data-focus-key="kb-mc-repo"]');
  const pastaInput = page.querySelector('[data-focus-key="kb-mc-pasta"]');
  const branchInput = page.querySelector('[data-focus-key="kb-mc-branch"]');
  repoInput.value = "sem-barra";
  repoInput.fire("input");
  pastaInput.value = "C:\\sint\\rascunho";
  pastaInput.fire("input");
  branchInput.value = "feat/foco";
  branchInput.fire("input");

  page.querySelector('[data-focus-key="kb-mc-save"]').fire("click");
  await flush();

  const repoAfter = page.querySelector('[data-focus-key="kb-mc-repo"]');
  const pastaAfter = page.querySelector('[data-focus-key="kb-mc-pasta"]');
  const branchAfter = page.querySelector('[data-focus-key="kb-mc-branch"]');
  assert.equal(repoAfter.value, "sem-barra", "repo draft preserved on redraw");
  assert.equal(
    pastaAfter.value,
    "C:\\sint\\rascunho",
    "pasta draft preserved on redraw",
  );
  assert.equal(
    branchAfter.value,
    "feat/foco",
    "branch draft preserved on redraw",
  );
  assert.equal(repoAfter.getAttribute("aria-invalid"), "true");
  const repoErrId = repoAfter.getAttribute("aria-describedby");
  assert.ok(repoErrId, "invalid repoInput linked via aria-describedby");
  const repoErrNode = page.querySelector(`#${repoErrId}`);
  assert.ok(repoErrNode);
  assert.equal(repoErrNode.getAttribute("role"), "alert");
  assert.match(repoErrNode.textContent, /dono\/repo/);
  assert.notEqual(repoErrNode.textContent.trim(), "Repositório (dono/repo)");
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "kb-mc-repo",
    "validation error moves focus to invalid repoInput",
  );

  // 3. Backend failure renders panel-level alert without marking repoInput invalid.
  failSaveBackend = true;
  repoAfter.value = "dono/piloto";
  repoAfter.fire("input");
  page.querySelector('[data-focus-key="kb-mc-save"]').fire("click");
  await flush();

  const repoAfterBackendErr = page.querySelector(
    '[data-focus-key="kb-mc-repo"]',
  );
  assert.equal(repoAfterBackendErr.getAttribute("aria-invalid"), null);
  assert.equal(repoAfterBackendErr.getAttribute("aria-describedby"), null);
  assert.match(page.textContent, /Falha ao gravar no backend/);

  // Save succeeds so we can open delegation panels.
  failSaveBackend = false;
  page.querySelector('[data-focus-key="kb-mc-save"]').fire("click");
  await flush();
  await flush();

  // 4. Delegation form has named region + <h3> heading, and empty prompt binds aria-invalid + aria-describedby + focuses promptInput.
  page.querySelector('[data-focus-key="kb-mc-delegate-t-mc05"]').fire("click");
  await flush();

  const delegarPanel = page.querySelector(".kb-tech-panel");
  assert.ok(delegarPanel);
  assert.equal(delegarPanel.getAttribute("role"), "region");
  const delegarLabelId = delegarPanel.getAttribute("aria-labelledby");
  assert.ok(delegarLabelId);
  const delegarHeading = delegarPanel.querySelector(`#${delegarLabelId}`);
  assert.ok(delegarHeading);
  assert.equal(delegarHeading.tagName, "H3");

  page.querySelector('[data-focus-key="kb-mc-delegar-preview"]').fire("click");
  await flush();

  const promptAfter = page.querySelector(
    '[data-focus-key="kb-mc-delegar-prompt"]',
  );
  assert.equal(promptAfter.getAttribute("aria-invalid"), "true");
  const promptErrId = promptAfter.getAttribute("aria-describedby");
  assert.ok(promptErrId, "invalid promptInput linked via aria-describedby");
  const promptErrNode = page.querySelector(`#${promptErrId}`);
  assert.ok(promptErrNode);
  assert.equal(promptErrNode.getAttribute("role"), "alert");
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "kb-mc-delegar-prompt",
    "empty prompt error focuses promptInput",
  );

  // Backend delegation error does not mark promptInput invalid.
  failDelegarBackend = true;
  promptAfter.value = "Testar erro remoto";
  promptAfter.fire("input");
  page.querySelector('[data-focus-key="kb-mc-delegar-preview"]').fire("click");
  await flush();
  const promptAfterBackendErr = page.querySelector(
    '[data-focus-key="kb-mc-delegar-prompt"]',
  );
  assert.equal(promptAfterBackendErr.getAttribute("aria-invalid"), null);
  assert.equal(promptAfterBackendErr.getAttribute("aria-describedby"), null);

  // 5. Confirm delegation preview panel also has named region + <h3> heading.
  failDelegarBackend = false;
  page.querySelector('[data-focus-key="kb-mc-delegar-preview"]').fire("click");
  await flush();
  const previewPanel = page.querySelector(".kb-tech-panel");
  assert.ok(previewPanel);
  assert.equal(previewPanel.getAttribute("role"), "region");
  const previewLabelId = previewPanel.getAttribute("aria-labelledby");
  assert.ok(previewLabelId);
  const previewHeading = previewPanel.querySelector(`#${previewLabelId}`);
  assert.ok(previewHeading);
  assert.equal(previewHeading.tagName, "H3");
  assert.match(previewHeading.textContent, /Confirmar delegação/);
});
