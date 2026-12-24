globalThis.__LUMEN_WINDOWS__ = true;

import { test } from "node:test";
import assert from "node:assert/strict";

const {
  balancoSemanalDevido,
  calcularBalancoSemanal,
  escolherDiaMaisLeve,
  isoWeekKey,
  semanaDoBalanco,
} = await import("../src/core/balanco-semanal.ts");
const { falaBalancoSemanal, isFalaSilenciavel } = await import(
  "../src/core/falas.ts"
);

const DAY_MS = 86_400_000;

test("semanaDoBalanco ativa sexta à tarde e segunda de manhã como catch-up da mesma semana", () => {
  const sexta18h = new Date(2026, 11, 11, 18, 30); // Friday 2026-12-11
  const segunda9h = new Date(2026, 11, 14, 9, 0); // Monday 2026-12-14
  const quarta15h = new Date(2026, 11, 9, 15, 0); // Wednesday 2026-12-09

  const semSexta = semanaDoBalanco(sexta18h, 18);
  const semSegunda = semanaDoBalanco(segunda9h, 18);
  assert.equal(semSexta, isoWeekKey(sexta18h));
  assert.equal(
    semSegunda,
    semSexta,
    "segunda de manhã deve apontar para a semana da sexta anterior",
  );
  assert.equal(semanaDoBalanco(quarta15h, 18), null);

  // Se já mostrou na sexta, não repete na segunda.
  assert.equal(balancoSemanalDevido(sexta18h, "", 18), true);
  assert.equal(balancoSemanalDevido(segunda9h, semSexta, 18), false);
  // Se sexta foi pulada, mostra uma vez na segunda de manhã.
  assert.equal(balancoSemanalDevido(segunda9h, "", 18), true);
});

test("calcularBalancoSemanal agrega concluídas, adiadas >= 3x, promessas > 7d e dias pesados", () => {
  const now = new Date(2026, 11, 11, 18, 30); // Friday 2026-12-11
  const nowMs = now.getTime();
  const baseTask = {
    due: "",
    due_time: null,
    time_zone: "America/Sao_Paulo",
    alert_minutes: 20,
    priority: "normal",
    subtasks: [],
    recurrence: null,
    series_id: null,
    created_at: "2026-12-01T10:00:00Z",
    snoozed_until: null,
    version: 1,
    deleted_at: null,
  };
  const tasks = [
    {
      ...baseTask,
      id: "done-1",
      text: "Feita recentemente",
      due_date: "2026-12-09",
      done: true,
      done_at: new Date(nowMs - 2 * DAY_MS).toISOString(),
    },
    {
      ...baseTask,
      id: "done-old",
      text: "Feita há 15 dias",
      due_date: "2026-11-25",
      done: true,
      done_at: new Date(nowMs - 15 * DAY_MS).toISOString(),
    },
    {
      ...baseTask,
      id: "slip-1",
      text: "Relatório crônico",
      due_date: "2026-12-11",
      done: false,
      done_at: null,
      original_due_date: "2026-12-07",
      rollover_count: 4,
    },
    {
      ...baseTask,
      id: "slip-2",
      text: "Adiada só 2x",
      due_date: "2026-12-11",
      done: false,
      done_at: null,
      rollover_count: 2,
    },
  ];
  const cards = [
    {
      id: "prom-old",
      kind: "promessa",
      title: "Enviar contrato",
      column: "precisa",
      lastTs: nowMs - 9 * DAY_MS,
    },
    {
      id: "prom-fresh",
      kind: "promessa",
      title: "Responder amanhã",
      column: "precisa",
      lastTs: nowMs - 2 * DAY_MS,
    },
  ];
  // 5h+ de reuniões em 2026-12-10 -> 1 dia pesado
  const dia10 = new Date(2026, 11, 10, 9, 0).getTime();
  const events = [
    {
      id: "ev-1",
      title: "Bloco longo",
      startMs: dia10,
      endMs: dia10 + 320 * 60_000,
      allDay: false,
    },
  ];

  const resumo = calcularBalancoSemanal({ tasks, cards, events, now });
  assert.equal(resumo.completedCount, 1);
  assert.deepEqual(
    resumo.slippingTasks.map((t) => t.id),
    ["slip-1"],
  );
  assert.deepEqual(
    resumo.agingPromises.map((p) => p.id),
    ["prom-old"],
  );
  assert.equal(resumo.overloadedDays, 1);
  assert.equal(resumo.hasSignals, true);
  assert.equal(escolherDiaMaisLeve(events, now), "2026-12-14");

  const fala = falaBalancoSemanal(resumo);
  assert.ok(fala);
  assert.equal(fala.kind, "balancoSemanal");
  assert.equal(isFalaSilenciavel(fala.kind), true);
  assert.equal(fala.title, "Balanço da semana");
  assert.deepEqual(fala.actions, ["verDia", "depois", "menosDisso"]);
  assert.ok(fala.lines.some((l) => l.includes("1 tarefa concluída")));
  assert.ok(
    fala.lines.some((l) => l.includes("1 tarefa adiada 3 ou mais vezes")),
  );
  assert.ok(
    fala.lines.some((l) => l.includes("1 promessa aberta há mais de 7 dias")),
  );
  assert.ok(fala.lines.some((l) => l.includes("1 dia pesado")));
});

test("balanco semanal aceita OpenPromiseSummary de e-mail e conta dias sobrecarregados na segunda-feira", () => {
  // Segunda-feira 2026-12-14 09:00 -> janela retroativa inclui 2026-12-11 (sexta)
  const monday = new Date(2026, 11, 14, 9, 0);
  const fridayStart = new Date(2026, 11, 11, 9, 0).getTime();
  const events = [
    {
      id: "ev-fri",
      title: "Bloco longo sexta",
      startMs: fridayStart,
      endMs: fridayStart + 320 * 60_000,
      allDay: false,
    },
  ];
  const promises = [
    {
      id: "email-old",
      channel: "email",
      label: "Ana — Enviar contrato",
      why: "Enviar contrato",
      date: "2026-12-01",
      atMs: monday.getTime() - 10 * 24 * 60 * 60 * 1000,
      reminded: false,
    },
  ];
  const resumo = calcularBalancoSemanal({
    tasks: [],
    cards: [],
    promises,
    events,
    now: monday,
  });
  assert.equal(resumo.overloadedDays, 1);
  assert.deepEqual(
    resumo.agingPromises.map((p) => p.id),
    ["email-old"],
  );
});
