// Testes de acessibilidade da aba Quadro (cartões do Orbit) e do editor inline de Meu dia:
// - SC 2.5.3 Label in Name em botões "Definir prazo" (sem prazo) e "Prazo e alarme" (com prazo)
// - disclosureButton com aria-expanded e aria-controls sincronizados com o formulário do Orbit
// - SC 3.3.2 / H44 / G131: <label for> visível em Data/Hora do Orbit e Título/Data/Hora/Prioridade de Meu dia
// - SC 2.4.3 Focus Order: restauração determinística via data-focus-key ao abrir, fechar, salvar, criar alarme e concluir

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
window.addEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { buildPainel } = await import("../src/painel/painel.ts");
const { fecharEditorOrbit } = await import("../src/painel/aba-quadro.ts");
const { State } = await import("../src/core/state.ts");
const { DEFAULT_SHORTCUT_SETTINGS, todayIsoLocal } = await import(
  "../src/core/tasks.ts"
);
const { setLanguage } = await import("../src/i18n/i18n.ts");

const originalInvoke = internals.invoke;
const mounted = [];

function makeOrbitBoardCard(id, title, column = "precisa") {
  return {
    id,
    kind: "orbit",
    column,
    title,
    group: false,
    summary: null,
    summaryParts: [],
    sources: [],
    draft: null,
    draftExpiresAt: null,
    receipt: null,
    lastTs: 0,
    status: "ready",
    moveToken: "",
    mail: null,
  };
}

function makeOrbitMeta(id, title, over = {}) {
  return {
    id,
    orbitId: Number(id.replace(/\D/g, "")) || 1,
    column: "precisa",
    title,
    clientId: null,
    clientName: "Cliente Sintetico",
    dueOn: null,
    dueTime: null,
    priority: null,
    overdue: false,
    daysOverdue: 0,
    done: false,
    canComplete: true,
    moveToken: `tok-${id}`,
    ...over,
  };
}

function setup(t, handlers = {}) {
  const sent = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    sent.push([cmd, args]);
    if (handlers[cmd]) return handlers[cmd](args);
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_mail_state") return "ok";
    return undefined;
  };
  t.after(() => {
    fecharEditorOrbit();
    for (const p of mounted.splice(0)) p.setShown(false);
    internals.invoke = originalInvoke;
    State.mode = "hidden";
    setLanguage("en");
  });
  return sent;
}

function mount() {
  const painel = buildPainel({
    closePainel() {},
    decide() {},
    showCardFor() {},
  });
  mounted.push(painel);
  return { painel, page: painel.el };
}

function cardById(page, id) {
  return page
    .find(".pn-q-card")
    .find((el) => el.getAttribute("data-card-id") === id);
}

test("Quadro Orbit: SC 2.5.3 Label in Name, disclosureButton e <label for> visíveis nos campos de prazo", async (t) => {
  setLanguage("pt-BR");
  const cards = [
    makeOrbitBoardCard("orbit-10", "Revisar minuta sintética"),
    makeOrbitBoardCard("orbit-11", "Enviar proposta sintética"),
  ];
  const orbitMeta = [
    makeOrbitMeta("orbit-10", "Revisar minuta sintética", {
      dueOn: null,
      dueTime: null,
    }),
    makeOrbitMeta("orbit-11", "Enviar proposta sintética", {
      dueOn: "2026-12-20",
      dueTime: "14:00",
    }),
  ];
  setup(t, {
    painel_board: () => ({ available: true, brain: "ok", cards }),
    painel_orbit_cards: () => orbitMeta,
  });

  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.select("quadro");
  await flush();
  await flush();

  const undatedBtn = cardById(page, "orbit-10").find(".pn-q-edit")[0];
  assert.equal(undatedBtn.textContent, "Definir prazo");
  assert.equal(
    undatedBtn.getAttribute("aria-label"),
    "Definir prazo: Revisar minuta sintética",
  );
  assert.equal(undatedBtn.getAttribute("aria-expanded"), "false");
  assert.equal(undatedBtn.getAttribute("aria-controls"), null);
  assert.equal(
    undatedBtn.getAttribute("data-focus-key"),
    "quadro:orbit:orbit-10:edit",
  );

  const datedBtn = cardById(page, "orbit-11").find(".pn-q-edit")[0];
  assert.equal(datedBtn.textContent, "Prazo e alarme");
  assert.equal(
    datedBtn.getAttribute("aria-label"),
    "Prazo e alarme: Enviar proposta sintética",
  );

  // Abrir editor move foco para o campo Data e associa aria-controls + <label for>
  undatedBtn.focus();
  undatedBtn.fire("click");
  await flush();

  const openedCard = cardById(page, "orbit-10");
  const openBtn = openedCard.find(".pn-q-edit")[0];
  const form = openedCard.find(".pn-q-orbit-edit")[0];
  assert.ok(form, "formulário do Orbit foi montado");
  assert.ok(form.getAttribute("id"), "formulário tem id único");
  assert.equal(openBtn.getAttribute("aria-expanded"), "true");
  assert.equal(openBtn.getAttribute("aria-controls"), form.getAttribute("id"));

  const labels = form.find("label");
  const inputs = form.find("input");
  assert.equal(labels.length, 2, "dois rótulos visíveis (Data e Hora)");
  assert.equal(inputs.length, 2, "dois inputs (date e time)");
  assert.equal(labels[0].textContent, "Data");
  assert.equal(labels[1].textContent, "Hora");
  assert.equal(labels[0].getAttribute("for"), inputs[0].getAttribute("id"));
  assert.equal(labels[1].getAttribute("for"), inputs[1].getAttribute("id"));
  assert.equal(labels[0].classList.contains("sr-only"), false);
  assert.equal(labels[1].classList.contains("sr-only"), false);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "quadro:orbit:orbit-10:date",
    "abrir editor move o foco para o campo Data",
  );

  // Fechar editor devolve foco ao botão .pn-q-edit do cartão
  openBtn.fire("click");
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "quadro:orbit:orbit-10:edit",
    "fechar editor devolve foco ao botão do cartão",
  );
});

test("Quadro Orbit: salvar prazo, criar alarme e concluir preservam foco determinístico", async (t) => {
  setLanguage("pt-BR");
  let cards = [
    makeOrbitBoardCard("orbit-20", "Primeira pendência sintética"),
    makeOrbitBoardCard("orbit-21", "Segunda pendência sintética"),
  ];
  let orbitMeta = [
    makeOrbitMeta("orbit-20", "Primeira pendência sintética", {
      dueOn: "2026-12-20",
      dueTime: "10:00",
    }),
    makeOrbitMeta("orbit-21", "Segunda pendência sintética", {
      dueOn: null,
      dueTime: null,
    }),
  ];
  setup(t, {
    painel_board: () => ({ available: true, brain: "ok", cards }),
    painel_orbit_cards: () => orbitMeta,
    painel_orbit_reschedule: () => ({ conflict: false, current: null }),
    painel_orbit_complete: ({ id }) => {
      cards = cards.filter((c) => c.id !== id);
      orbitMeta = orbitMeta.filter((c) => c.id !== id);
      return { conflict: false, current: null };
    },
    tasks_confirm_proposal: () => ({ id: "t-alarm-1" }),
    tasks_state: () => ({
      items: [],
      shortcuts: DEFAULT_SHORTCUT_SETTINGS,
      windows_notifications_available: false,
      voice_ready: false,
      recording: false,
      quarantined_file: null,
    }),
  });

  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.select("quadro");
  await flush();
  await flush();

  // 1. Salvar prazo devolve foco ao botão .pn-q-edit
  cardById(page, "orbit-20").find(".pn-q-edit")[0].fire("click");
  await flush();
  const saveBtn = cardById(page, "orbit-20")
    .find("button")
    .find(
      (b) => b.getAttribute("data-focus-key") === "quadro:orbit:orbit-20:save",
    );
  saveBtn.focus();
  saveBtn.fire("click");
  await flush();
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "quadro:orbit:orbit-20:edit",
    "rescheduleOrbitCard devolve foco ao botão Prazo e alarme",
  );

  // 2. Criar alarme devolve foco ao botão .pn-q-edit
  cardById(page, "orbit-20").find(".pn-q-edit")[0].fire("click");
  await flush();
  const alarmBtn = cardById(page, "orbit-20")
    .find("button")
    .find(
      (b) => b.getAttribute("data-focus-key") === "quadro:orbit:orbit-20:alarm",
    );
  alarmBtn.focus();
  alarmBtn.fire("click");
  await flush();
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "quadro:orbit:orbit-20:edit",
    "remindOrbitCard devolve foco ao botão Prazo e alarme",
  );

  // 3. Concluir primeiro cartão move foco para o próximo cartão restante na coluna
  const doneBtn1 = cardById(page, "orbit-20").find(".pn-q-done")[0];
  doneBtn1.focus();
  doneBtn1.fire("click");
  await flush();
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-card-id"),
    "orbit-21",
    "completeOrbitCard move foco para o próximo cartão da coluna",
  );

  // 4. Concluir o último cartão do quadro move foco para um elemento visível (estado vazio ou cabeçalho)
  const doneBtn2 = cardById(page, "orbit-21").find(".pn-q-done")[0];
  doneBtn2.focus();
  doneBtn2.fire("click");
  await flush();
  await flush();
  assert.ok(
    document.activeElement &&
      ["H2", "BUTTON"].includes(document.activeElement.tagName),
    "sem cartões restantes, completeOrbitCard mantém foco em um alvo válido",
  );
});

test("Quadro: todoInlineEditor expõe <label for> visível para Título, Data, Hora e Prioridade", async (t) => {
  setLanguage("pt-BR");
  const hoje = todayIsoLocal();
  setup(t, {
    tasks_state: () => ({
      items: [
        {
          id: "t-inline-1",
          text: "Conferir agenda sintética",
          due: "",
          due_date: hoje,
          due_time: "15:30",
          time_zone: "America/Sao_Paulo",
          alert_minutes: 20,
          priority: "high",
          subtasks: [],
          recurrence: null,
          series_id: null,
          done: false,
          created_at: "2026-12-10T09:00:00Z",
          done_at: null,
          snoozed_until: null,
          source: null,
          version: 1,
          deleted_at: null,
        },
      ],
      shortcuts: DEFAULT_SHORTCUT_SETTINGS,
      windows_notifications_available: false,
      voice_ready: false,
      recording: false,
      quarantined_file: null,
    }),
  });

  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.select("quadro");
  await flush();

  const link = page.find(".pn-q-task-title")[0];
  assert.ok(link, "título da tarefa aparece no Quadro");
  link.fire("click");
  await flush();

  const editor = page.find(".pn-q-task-editor")[0];
  assert.ok(editor, "editor inline de tarefa no Quadro abriu");

  const labels = editor.find("label");
  const controls = [...editor.find("input"), ...editor.find("select")];
  assert.equal(labels.length, 4, "4 rótulos visíveis no editor inline");
  assert.equal(controls.length, 4, "3 inputs + 1 select");
  assert.deepEqual(
    labels.map((l) => l.textContent),
    ["Título", "Data", "Hora", "Prioridade"],
  );
  const byFor = new Map(labels.map((l) => [l.getAttribute("for"), l]));
  for (const ctrl of controls) {
    const id = ctrl.getAttribute("id");
    assert.ok(id, `${ctrl.tagName} tem id único`);
    const matchedLabel = byFor.get(id);
    assert.ok(matchedLabel, `${ctrl.tagName} está pareado com <label for>`);
    assert.equal(matchedLabel.classList.contains("sr-only"), false);
  }
});

test("Quadro: tarefas locais participam de roving tabindex, setas, atalhos numéricos, foco pós-movimento e Ctrl+Z", async (t) => {
  setLanguage("pt-BR");
  const hoje = todayIsoLocal();
  const makeTodo = (id, text, over = {}) => ({
    id,
    text,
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
    created_at: "2026-12-10T09:00:00Z",
    done_at: null,
    snoozed_until: null,
    source: null,
    version: 1,
    deleted_at: null,
    ...over,
  });

  // 1. Quadro somente com tarefas locais: primeira recebe tabindex="0" e as demais "-1".
  const taskList = [
    makeTodo("t-local-1", "Revisar contrato sintético"),
    makeTodo("t-local-2", "Enviar relatório sintético"),
  ];
  let boardCards = [];

  setup(t, {
    painel_board: () => ({
      available: true,
      brain: "ok",
      cards: boardCards,
    }),
    tasks_state: () => ({
      items: taskList.map((item) => ({ ...item })),
      shortcuts: DEFAULT_SHORTCUT_SETTINGS,
      windows_notifications_available: false,
      voice_ready: false,
      recording: false,
      quarantined_file: null,
    }),
    tasks_toggle_done: (args) => {
      const target = taskList.find((x) => x.id === args.id);
      if (target) target.done = Boolean(args.done);
      return { item: target, next_occurrence: null };
    },
    tasks_undo_complete: (args) => {
      const target = taskList.find((x) => x.id === args.id);
      if (target) target.done = false;
      return target;
    },
    tasks_update: (args) => {
      const target = taskList.find((x) => x.id === args.id);
      if (target && args.patch) {
        if ("due_date" in args.patch) target.due_date = args.patch.due_date;
        if ("due_time" in args.patch) target.due_time = args.patch.due_time;
      }
      return target;
    },
  });

  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.select("quadro");
  await flush();

  const t1 = cardById(page, "todo:t-local-1");
  const t2 = cardById(page, "todo:t-local-2");
  assert.ok(t1, "primeira tarefa tem data-card-id todo:t-local-1");
  assert.ok(t2, "segunda tarefa tem data-card-id todo:t-local-2");
  assert.equal(t1.getAttribute("tabindex"), "0", "primeira tarefa tabulável");
  assert.equal(t2.getAttribute("tabindex"), "-1", "segunda tarefa fora do Tab");

  // 2. Adiciona cartão de conversa na mesma coluna e navega por setas entre tarefas e cartão.
  boardCards = [
    {
      id: "conv-1",
      kind: "whatsapp",
      column: "afazer",
      title: "Conversa sintética",
      group: false,
      summary: null,
      summaryParts: [],
      sources: [],
      draft: null,
      draftExpiresAt: null,
      receipt: null,
      lastTs: 0,
      status: "ready",
      moveToken: "tok-conv-1",
      mail: null,
    },
  ];
  painel.setShown(false);
  painel.setShown(true);
  await flush();
  painel.select("quadro");
  await flush();

  const firstTodo = cardById(page, "todo:t-local-1");
  firstTodo.focus();
  firstTodo.fire("focus");
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-card-id"),
    "todo:t-local-1",
  );

  const sendKey = (key, extra = {}) => {
    const target = document.activeElement ?? page.find(".pn")[0];
    const ev = target.fire("keydown", {
      key,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      ...extra,
    });
    return ev.defaultPrevented;
  };

  assert.equal(sendKey("ArrowDown"), true);
  assert.equal(
    document.activeElement?.getAttribute("data-card-id"),
    "todo:t-local-2",
  );
  assert.equal(sendKey("ArrowDown"), true);
  assert.equal(document.activeElement?.getAttribute("data-card-id"), "conv-1");
  assert.equal(sendKey("ArrowUp"), true);
  assert.equal(
    document.activeElement?.getAttribute("data-card-id"),
    "todo:t-local-2",
  );
  assert.equal(sendKey("ArrowUp"), true);
  assert.equal(
    document.activeElement?.getAttribute("data-card-id"),
    "todo:t-local-1",
  );

  // 3. Atalho numérico '4' conclui a tarefa local e restaura foco para a próxima da coluna (todo:t-local-2).
  assert.equal(sendKey("4"), true);
  await flush();
  await flush();
  assert.equal(
    taskList.find((x) => x.id === "t-local-1")?.done,
    true,
    "atalho 4 concluiu a tarefa local",
  );
  assert.equal(
    document.activeElement?.getAttribute("data-card-id"),
    "todo:t-local-2",
    "foco pós-movimento foi para a próxima tarefa local da coluna",
  );

  // 4. Ctrl+Z desfaz o movimento da tarefa local e devolve o foco para todo:t-local-1.
  assert.equal(sendKey("z", { ctrlKey: true }), true);
  await flush();
  await flush();
  assert.equal(
    taskList.find((x) => x.id === "t-local-1")?.done,
    false,
    "Ctrl+Z reabriu a tarefa local",
  );
  assert.equal(
    document.activeElement?.getAttribute("data-card-id"),
    "todo:t-local-1",
    "Ctrl+Z devolveu o foco para a tarefa desfeita",
  );
});
