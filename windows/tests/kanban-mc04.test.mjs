// MC04: testes sintéticos da camada de contrato técnico, titular da reserva e motivo do bloqueio
// no quadro técnico do Hub. Garante reversão sem perda de cartões e aviso quando o arquivo está
// corrompido.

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
  id: "t-1",
  text: "Tarefa tecnica sintetica",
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
  task_id: "t-1",
  project_repo: "dono/piloto",
  tipo: "feature",
  estado: "pronto",
  human_only: false,
  objective: "Objetivo sintetico",
  scope_in: ["mod"],
  scope_out: ["todo.json"],
  versao_criterio: 1,
  criterios_aceite: [{ id: "c1", texto: "Testes passam", exigido: true }],
  dependencias: [],
  reserva: null,
  motivo_bloqueio: null,
  version: 1,
  created_at: 100,
  updated_at: 100,
  ...over,
});

test("applyMcSnapshot sobrepõe reserva e motivo de bloqueio e preserva cartões na reversão", () => {
  const todos = [
    makeTodo({ id: "t-livre", text: "Sem reserva" }),
    makeTodo({ id: "t-reservada", text: "Com reserva" }),
    makeTodo({ id: "t-bloq", text: "Dependencia cancelada" }),
  ];
  const base = kanban.projectTechnicalBoard({
    cards: [],
    todos,
    todayIso: "2026-12-24",
  });

  // Reversão: visão nula devolve todos os cartões intactos.
  const reverted = kanban.applyMcSnapshot(base, null);
  assert.deepEqual(
    reverted.map((i) => i.id),
    ["t-livre", "t-reservada", "t-bloq"],
  );
  assert.equal(reverted[0].holderId, undefined);

  // Com snapshot MC04: titular e motivo do bloqueio aparecem sem duplicar IDs.
  const visao = {
    schema_version: 1,
    updated_at: 200,
    corrompido: false,
    pausa_global: false,
    projetos: [
      {
        repo: "dono/piloto",
        agentes_permitidos: ["claude"],
        wip_limit: 2,
        restricoes: [],
      },
    ],
    tarefas: [
      makeTarefaMc({ task_id: "t-livre", reserva: null, version: 1 }),
      makeTarefaMc({
        task_id: "t-reservada",
        reserva: {
          titular_id: "agente-a",
          origem: "manual",
          reservado_em: 150,
          version_reserva: 2,
        },
        version: 2,
      }),
      makeTarefaMc({
        task_id: "t-bloq",
        version: 3,
      }),
    ],
    bloqueios: {
      "t-bloq": 'Dependência "pred" cancelada sem dispensa manual.',
    },
  };

  const enriched = kanban.applyMcSnapshot(base, visao);
  const byId = new Map(enriched.map((i) => [i.id, i]));
  assert.equal(byId.get("t-livre").holderId, null);
  assert.equal(byId.get("t-livre").mcVersion, 1);
  assert.equal(byId.get("t-reservada").holderId, "agente-a");
  assert.equal(byId.get("t-reservada").mcVersion, 2);
  assert.equal(byId.get("t-bloq").executionBlocked, true);
  assert.match(byId.get("t-bloq").blockReason, /cancelada sem dispensa manual/);
});

test("quadro técnico mostra titular da reserva, motivo do bloqueio e aviso de arquivo corrompido", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));

  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      return { available: true, brain: "ok", cards: [] };
    }
    if (cmd === "tasks_state") {
      return {
        items: [
          makeTodo({ id: "t-1", text: "Item com reserva" }),
          makeTodo({ id: "t-2", text: "Item bloqueado por dep" }),
        ],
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
        updated_at: 300,
        corrompido: true,
        pausa_global: false,
        projetos: [],
        tarefas: [
          makeTarefaMc({
            task_id: "t-1",
            reserva: {
              titular_id: "agente-a",
              origem: "manual",
              reservado_em: 200,
              version_reserva: 2,
            },
            version: 2,
          }),
          makeTarefaMc({
            task_id: "t-2",
            version: 1,
          }),
        ],
        bloqueios: {
          "t-2": 'Dependência "pred" cancelada sem dispensa manual.',
        },
      };
    }
    return undefined;
  };

  const page = root();
  await kanbanPage(page, makeCtx());
  await flush();

  const techBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico");
  assert.ok(techBtn);
  techBtn.fire("click");
  await flush();

  assert.match(page.textContent, /Reserva: agente-a/);
  assert.match(page.textContent, /Sem reserva/);
  assert.match(
    page.textContent,
    /Bloqueado: Dependência "pred" cancelada sem dispensa manual\./,
  );
  assert.match(
    page.textContent,
    /arquivo técnico do contrato está corrompido; nada foi apagado nem sobrescrito/,
  );
});
