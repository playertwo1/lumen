// Tarefas (L4): buckets, atalhos de agenda, busca sem acento, parser de proposta no chat
// e card editável com regra "IA propõe, usuário confirma".

import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { setupDom } from "./helpers.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";
import {
  DEFAULT_SHORTCUT_SETTINGS,
  PRE_ALERT_OPTIONS,
  PRIORITY_ORDER,
  RECURRENCE_OPTIONS,
  bucketFor,
  buildMonthGrid,
  buildUnambiguousConfirmInput,
  dateForShortcut,
  formatCalendarButtonLabel,
  formatClockButtonLabel,
  formatDueLabel,
  formatPreAlertOptionLabel,
  formatPriorityOptionLabel,
  formatTimeMinutes,
  groupTasks,
  isUnambiguousProposal,
  normalizeTaskError,
  runVoiceToggle,
  searchTodos,
  splitTodoProposal,
  timeChipLabel,
} from "../src/core/tasks.ts";
import {
  buildTaskCaptureView,
  buildTaskConfirmView,
  buildTaskReminderView,
  chatTodoProposalCard,
  createProposalEditor,
  setActiveTaskReminder,
} from "../src/views/tasks.ts";
import { PANEL_H, VIEW_LAYOUTS } from "../src/core/layout.ts";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT" },
});
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ ??= { unregisterListener() {} };

const initialDom = setupDom(false);
const { tasksPage } = await import("../src/hub/pages/tasks.ts");
const { State } = await import("../src/core/state.ts");
const { Island } = await import("../src/island/island.ts");

const flush = () => new Promise((r) => setTimeout(r, 0));
const defaultInvoke = internals.invoke;
let customInvoke = null;
let pageCtx = null;

function makeSync(overrides = {}) {
  return {
    state: "local_only",
    paired: false,
    device_id: "pc-test-1",
    pending_outbox: 0,
    pending_peer: null,
    last_synced_at: null,
    last_error: null,
    quarantined_count: 0,
    poison_count: 0,
    revoked: false,
    conflicts: [],
    unsynced_item_ids: [],
    ...overrides,
  };
}

function makeSnapshot(overrides = {}) {
  return {
    items: [fakeTodo()],
    shortcuts: {
      enabled_date_shortcuts: [
        "today",
        "tomorrow",
        "inThreeDays",
        "nextMonday",
      ],
      time_shortcuts_minutes: [540, 840, 1200],
      default_alert_minutes: 20,
    },
    windows_notifications_available: true,
    voice_ready: false,
    recording: false,
    quarantined_file: null,
    sync: makeSync(),
    ...overrides,
  };
}

async function openTasksPage(snapshot, extra = {}) {
  const container = initialDom.root();
  const ctx = {};
  pageCtx = ctx;
  customInvoke = async (cmd, args) => {
    if (cmd in extra) return extra[cmd](args);
    if (cmd === "tasks_state") return snapshot;
    return undefined;
  };
  await tasksPage(container, ctx);
  return container;
}

function fakeTodo(overrides = {}) {
  return {
    id: "t-1",
    text: "Revisão do relatório mensal",
    due: "",
    due_date: "2026-11-14",
    due_time: "14:00",
    time_zone: "America/Sao_Paulo",
    alert_minutes: 20,
    priority: "normal",
    subtasks: [],
    recurrence: null,
    series_id: null,
    done: false,
    created_at: "2026-11-14T10:00:00Z",
    done_at: null,
    snoozed_until: null,
    source: null,
    source_stale: false,
    version: 1,
    deleted_at: null,
    ...overrides,
  };
}

beforeEach(() => {
  setupDom(false);
  calls.length = 0;
  customInvoke = null;
  pageCtx = null;
  internals.invoke = async (cmd, args) => {
    if (customInvoke) {
      const handled = await customInvoke(cmd, args);
      if (handled !== undefined) {
        calls.push([cmd, args]);
        return handled;
      }
    }
    return defaultInvoke(cmd, args);
  };
});

afterEach(() => {
  pageCtx?.onLeave?.();
  pageCtx = null;
  customInvoke = null;
  internals.invoke = defaultInvoke;
});

test("agrupa Hoje, Próximas, Atrasadas, Sem data e Concluídas ignorando tombstones", () => {
  const items = [
    fakeTodo({ id: "atrasada", due_date: "2026-11-12" }),
    fakeTodo({ id: "hoje", due_date: "2026-11-14" }),
    fakeTodo({ id: "proxima", due_date: "2026-11-18" }),
    fakeTodo({ id: "semdata", due_date: null, due_time: null }),
    fakeTodo({
      id: "feita",
      due_date: "2026-11-14",
      done: true,
      done_at: "2026-11-14T11:00:00Z",
    }),
    fakeTodo({ id: "apagada", deleted_at: "2026-11-14T12:00:00Z" }),
  ];
  assert.equal(bucketFor(items[0], "2026-11-14"), "overdue");
  assert.equal(bucketFor(items[1], "2026-11-14"), "today");
  assert.equal(bucketFor(items[2], "2026-11-14"), "upcoming");
  assert.equal(bucketFor(items[3], "2026-11-14"), "unscheduled");
  assert.equal(bucketFor(items[4], "2026-11-14"), "done");

  const grouped = groupTasks(items, "2026-11-14");
  assert.deepEqual(
    grouped.overdue.map((i) => i.id),
    ["atrasada"],
  );
  assert.deepEqual(
    grouped.today.map((i) => i.id),
    ["hoje"],
  );
  assert.deepEqual(
    grouped.upcoming.map((i) => i.id),
    ["proxima"],
  );
  assert.deepEqual(
    grouped.unscheduled.map((i) => i.id),
    ["semdata"],
  );
  assert.deepEqual(
    grouped.done.map((i) => i.id),
    ["feita"],
  );
});

test("atalhos de data e horário (L4.2) calculam Hoje, Amanhã, +3 dias, Próxima segunda e 9h/14h/20h", () => {
  // Sábado 2026-11-14 local -> próxima segunda é 2026-11-16
  const saturday = new Date(2026, 10, 14, 10, 0, 0);
  assert.equal(dateForShortcut("today", saturday), "2026-11-14");
  assert.equal(dateForShortcut("tomorrow", saturday), "2026-11-15");
  assert.equal(dateForShortcut("inThreeDays", saturday), "2026-11-17");
  assert.equal(dateForShortcut("nextMonday", saturday), "2026-11-16");

  // Segunda 2026-11-16 local -> próxima segunda pula +7 dias (2026-11-23)
  const monday = new Date(2026, 10, 16, 8, 0, 0);
  assert.equal(dateForShortcut("nextMonday", monday), "2026-11-23");

  assert.equal(formatTimeMinutes(540), "09:00");
  assert.equal(formatTimeMinutes(840), "14:00");
  assert.equal(formatTimeMinutes(1200), "20:00");
  assert.equal(timeChipLabel(540), "9h");
  assert.equal(timeChipLabel(840), "14h");
  assert.equal(timeChipLabel(1200), "20h");
});

test("busca sem acento e case-insensitive inclui título e subtarefas", () => {
  const items = [
    fakeTodo({
      id: "consulta",
      text: "Marcar revisão médica anual",
      subtasks: [{ id: "s1", text: "Levar exame de sangue", done: false }],
    }),
    fakeTodo({ id: "outra", text: "Comprar café" }),
  ];
  assert.deepEqual(
    searchTodos(items, "revisao medica").map((i) => i.id),
    ["consulta"],
  );
  assert.deepEqual(
    searchTodos(items, "EXAME SANGUE").map((i) => i.id),
    ["consulta"],
  );
  assert.deepEqual(
    searchTodos(items, "cafe").map((i) => i.id),
    ["outra"],
  );
});

test("splitTodoProposal extrai proposta do chat e descarta datas ambíguas sem adivinhar", () => {
  const md = [
    "Posso registrar isso para você.",
    "```lumen-todo",
    JSON.stringify({
      id: "p-amb",
      title: "Enviar contrato assinado",
      date_state: "ambiguous",
      due_date: "2026-11-20",
      date_phrase: "sexta",
      time_state: "ambiguous",
      due_time: "09:00",
      time_phrase: "de manhã",
      priority: "high",
    }),
    "```",
  ].join("\n");

  const { text, proposal, isAmbiguous } = splitTodoProposal(md);
  assert.equal(text, "Posso registrar isso para você.");
  assert.ok(proposal);
  assert.equal(isAmbiguous, true);
  // Segurança: datas/horas marcadas como ambiguous nunca passam como preenchidas.
  assert.equal(proposal.due_date, null);
  assert.equal(proposal.due_time, null);
  assert.equal(proposal.date_phrase, "sexta");
  assert.equal(proposal.time_phrase, "de manhã");
});

test("chatTodoProposalCard nunca grava sem clique explícito em Confirmar", async () => {
  customInvoke = (cmd, args) => {
    if (cmd !== "tasks_confirm_proposal") return undefined;
    const { input } = args;
    return fakeTodo({
      id: "saved-99",
      text: input.text,
      due_date: input.due_date,
      due_time: input.due_time,
      alert_minutes: input.alert_minutes,
      priority: input.priority,
    });
  };

  const card = chatTodoProposalCard({
    id: "prop-chat-1",
    title: "Pagar guia",
    date_state: "ambiguous",
    due_date: null,
    date_phrase: "sexta",
    time_state: "unspecified",
    due_time: null,
    time_phrase: null,
    priority: "normal",
  });

  // Montar o cartão não pode disparar gravação automática.
  assert.equal(calls.length, 0);
  const banner = card.find(".task-ambiguous-banner")[0];
  assert.ok(banner.textContent.includes("sexta"));

  // Usuário escolhe "Amanhã" e "14h" e clica em Confirmar.
  const chips = card.find(".task-chip");
  const amanha = chips.find((b) => b.textContent === "Amanhã");
  const h14 = chips.find((b) => b.textContent === "14h");
  assert.ok(amanha && h14);
  amanha.fire("click");
  h14.fire("click");

  const confirmBtn = card
    .find("BUTTON")
    .find((b) => b.textContent === "Confirmar tarefa");
  assert.ok(confirmBtn);
  confirmBtn.fire("click");
  await new Promise((r) => setTimeout(r, 0));

  const confirmCalls = sent("tasks_confirm_proposal");
  assert.equal(confirmCalls.length, 1);
  assert.equal(confirmCalls[0].input.due_date, dateForShortcut("tomorrow"));
  assert.equal(confirmCalls[0].input.due_time, "14:00");
  assert.equal(
    formatDueLabel({
      due_date: "2099-01-02",
      due_time: "09:00",
      alert_minutes: 20,
    }),
    "02/01/2099 · 09:00 · aviso 20m",
  );
});

test("L6.3: local_only, sync ausente e saved_on_pc exibem 'Salvo neste PC' e nunca 'Sincronizado'", async () => {
  const localPage = await openTasksPage(
    makeSnapshot({ sync: makeSync({ state: "local_only", paired: false }) }),
  );
  const localBar = localPage.querySelector(".tasks-sync-bar");
  assert.ok(
    localBar.textContent.includes("Salvo neste PC · celular não pareado"),
  );
  assert.equal(localPage.querySelector(".tasks-sync-now-btn"), null);
  assert.equal(localPage.textContent.includes("Sincronizado"), false);
  for (const pill of localPage.find(".tasks-item-sync")) {
    assert.equal(pill.textContent, "Salvo neste PC");
  }

  // Tolerância a snapshots sem o campo sync
  const legacySnap = makeSnapshot();
  delete legacySnap.sync;
  const legacyPage = await openTasksPage(legacySnap);
  assert.ok(
    legacyPage
      .querySelector(".tasks-sync-bar")
      .textContent.includes("Salvo neste PC · celular não pareado"),
  );
  assert.equal(legacyPage.textContent.includes("Sincronizado"), false);

  // saved_on_pc com alterações pendentes
  const pendingPage = await openTasksPage(
    makeSnapshot({
      sync: makeSync({
        state: "saved_on_pc",
        paired: true,
        pending_outbox: 2,
        unsynced_item_ids: ["t-1"],
      }),
    }),
  );
  const pendingBar = pendingPage.querySelector(".tasks-sync-bar");
  assert.ok(
    pendingBar.textContent.includes(
      "Salvo neste PC · 2 alterações pendentes para enviar",
    ),
  );
  assert.ok(pendingPage.querySelector(".tasks-sync-now-btn"));
  assert.equal(pendingPage.textContent.includes("Sincronizado"), false);
});

test("L6.3: waiting_phone mantém item em 'Salvo neste PC' até 'Sincronizar agora' concluir em 'synced'", async () => {
  const items = [
    fakeTodo({ id: "t-recente", text: "Item recém-enviado" }),
    fakeTodo({ id: "t-antigo", text: "Item anterior" }),
  ];
  const syncedSnap = makeSnapshot({
    items,
    sync: makeSync({
      state: "synced",
      paired: true,
      pending_outbox: 0,
      pending_peer: 0,
      last_synced_at: "2026-11-15T02:00:00Z",
      unsynced_item_ids: [],
    }),
  });

  const page = await openTasksPage(
    makeSnapshot({
      items,
      sync: makeSync({
        state: "waiting_phone",
        paired: true,
        pending_outbox: 0,
        pending_peer: 1,
        unsynced_item_ids: ["t-recente"],
      }),
    }),
    { tasks_sync_now: () => syncedSnap },
  );

  const bar = page.querySelector(".tasks-sync-bar");
  assert.ok(
    bar.textContent.includes(
      "Salvo neste PC · aguardando o celular abrir a caixa",
    ),
  );
  assert.equal(page.textContent.includes("Sincronizado"), false);
  for (const pill of page.find(".tasks-item-sync")) {
    assert.equal(pill.textContent, "Salvo neste PC");
  }

  const syncBtn = page.querySelector(".tasks-sync-now-btn");
  assert.ok(syncBtn);
  assert.equal(syncBtn.textContent, "Sincronizar agora");
  syncBtn.fire("click");
  await flush();

  assert.equal(sent("tasks_sync_now").length, 1);
  assert.ok(bar.textContent.includes("Sincronizado"));
  assert.equal(bar.textContent.includes("Salvo neste PC"), false);
  // Quiet Row Rule: itens sincronizados não repetem selo "Sincronizado" em toda linha
  assert.equal(page.find(".tasks-item-sync").length, 0);

  // Mesmo em state === "synced", item ainda listado em unsynced_item_ids continua "Salvo neste PC"
  const partialPage = await openTasksPage(
    makeSnapshot({
      items,
      sync: makeSync({
        state: "synced",
        paired: true,
        unsynced_item_ids: ["t-recente"],
      }),
    }),
  );
  const pills = partialPage.find(".tasks-item").map((card) => ({
    id: card.getAttribute("data-task-id"),
    syncText: card.querySelector(".tasks-item-sync")?.textContent ?? null,
  }));
  assert.deepEqual(pills, [
    { id: "t-recente", syncText: "Salvo neste PC" },
    { id: "t-antigo", syncText: null },
  ]);
});

test("L6.3: estados revoked, error, quarentena/poison e falha de tasks_sync_now", async () => {
  const revokedPage = await openTasksPage(
    makeSnapshot({
      sync: makeSync({ state: "revoked", paired: true, revoked: true }),
    }),
  );
  assert.ok(
    revokedPage
      .querySelector(".tasks-sync-bar")
      .textContent.includes("Salvo neste PC · pareamento revogado"),
  );
  assert.equal(revokedPage.textContent.includes("Sincronizado"), false);

  const errorPage = await openTasksPage(
    makeSnapshot({
      sync: makeSync({
        state: "error",
        paired: true,
        last_error: "Tempo esgotado no servidor",
        quarantined_count: 1,
        poison_count: 2,
      }),
    }),
    {
      tasks_sync_now: () => {
        throw new Error("Sem conexão com a caixa");
      },
    },
  );
  const barText = errorPage.querySelector(".tasks-sync-bar").textContent;
  assert.ok(
    barText.includes(
      "Salvo neste PC · falha na última sincronização (Não foi possível sincronizar as tarefas agora. A operação demorou demais para responder. Verifique sua conexão e tente novamente.)",
    ),
  );
  assert.ok(barText.includes("1 atualização em quarentena"));
  assert.ok(barText.includes("2 mensagens inválidas ignoradas"));
  assert.equal(errorPage.textContent.includes("Sincronizado"), false);

  const syncBtn = errorPage.querySelector(".tasks-sync-now-btn");
  syncBtn.fire("click");
  await flush();
  const warnBanner = errorPage.querySelector(".tasks-banner.warn");
  assert.equal(warnBanner.hidden, false);
  assert.ok(
    warnBanner.textContent.includes(
      "Não foi possível atualizar a lista de tarefas.",
    ),
  );
  assert.ok(
    warnBanner.textContent.includes("Verifique sua conexão com a internet"),
  );
  assert.equal(errorPage.querySelector(".tasks-sync-now-btn").disabled, false);
});

test("L6.3: resolução inline de conflitos chama tasks_resolve_conflict com conflictId e choice", async () => {
  const item = fakeTodo({ id: "t-conf", text: "Título vencedor temporário" });
  const conflictTitle = {
    id: "conf-1",
    entity_id: "t-conf",
    field: "text",
    local_text: "Texto deste PC",
    remote_text: "Texto do celular",
    winner_side: "remote",
    winner_text: "Texto do celular",
    loser_text: "Texto deste PC",
    local_updated_at: "2026-11-15T01:00:00Z",
    remote_updated_at: "2026-11-15T01:05:00Z",
    conflict_state: "pending_review",
  };
  const conflictSub = {
    id: "conf-2",
    entity_id: "t-conf",
    field: "subtask",
    local_text: "Subtarefa PC",
    remote_text: "Subtarefa celular",
    winner_side: "local",
    winner_text: "Subtarefa PC",
    loser_text: "Subtarefa celular",
    local_updated_at: "2026-11-15T01:06:00Z",
    remote_updated_at: "2026-11-15T01:02:00Z",
    conflict_state: "pending_review",
  };

  let currentSnap = makeSnapshot({
    items: [item],
    sync: makeSync({
      state: "synced",
      paired: true,
      conflicts: [conflictTitle, conflictSub],
    }),
  });

  const page = await openTasksPage(currentSnap, {
    tasks_resolve_conflict: ({ conflictId, choice }) => {
      if (conflictId === "conf-1" && choice === "local") {
        currentSnap = makeSnapshot({
          items: [fakeTodo({ id: "t-conf", text: "Texto deste PC" })],
          sync: makeSync({
            state: "saved_on_pc",
            paired: true,
            pending_outbox: 1,
            conflicts: [conflictSub],
            unsynced_item_ids: ["t-conf"],
          }),
        });
      } else if (conflictId === "conf-2" && choice === "remote") {
        currentSnap = makeSnapshot({
          items: [
            fakeTodo({
              id: "t-conf",
              text: "Texto deste PC",
              subtasks: [{ id: "s1", text: "Subtarefa celular", done: false }],
            }),
          ],
          sync: makeSync({
            state: "saved_on_pc",
            paired: true,
            pending_outbox: 1,
            conflicts: [],
            unsynced_item_ids: ["t-conf"],
          }),
        });
      }
      return currentSnap;
    },
  });

  const cards = page.find(".tasks-conflict-card");
  assert.equal(cards.length, 2);
  assert.ok(cards[0].textContent.includes("Conflito de edição (Título)"));
  assert.ok(cards[0].textContent.includes("Neste PC: Texto deste PC"));
  assert.ok(cards[0].textContent.includes("No celular: Texto do celular"));
  assert.ok(cards[1].textContent.includes("Conflito de edição (Subtarefa)"));

  const keepLocal = cards[0]
    .find("BUTTON")
    .find((b) => b.textContent === "Manter texto deste PC");
  assert.ok(keepLocal);
  keepLocal.fire("click");
  await flush();

  assert.deepEqual(sent("tasks_resolve_conflict")[0], {
    conflictId: "conf-1",
    choice: "local",
  });
  assert.equal(
    page.querySelector(".tasks-item-title").textContent,
    "Texto deste PC",
  );
  assert.equal(page.find(".tasks-conflict-card").length, 1);

  const useRemote = page
    .find(".tasks-conflict-card")[0]
    .find("BUTTON")
    .find((b) => b.textContent === "Usar texto do celular");
  assert.ok(useRemote);
  useRemote.fire("click");
  await flush();

  assert.deepEqual(sent("tasks_resolve_conflict")[1], {
    conflictId: "conf-2",
    choice: "remote",
  });
  assert.equal(page.find(".tasks-conflict-card").length, 0);
});

test("L6.3: task-dismiss dispensa lembrete ativo na Ilha apenas para o taskId correspondente e recarrega página", async () => {
  const oldMode = State.mode;
  const oldView = State.view;
  try {
    State.mode = "hidden";
    State.view = "overview";
    const island = Object.create(Island.prototype);
    island.engine = { triggerEmote() {} };
    island.ensureRunning = () => {};
    island.fsm = {
      pinned: false,
      forceHome: () => island.expand("taskReminder"),
      forcePetit: () => island.setMode("compact"),
    };
    island.setMode = (mode) => {
      State.mode = mode;
    };
    island.animateGeometry = () => {};
    island.expand = (view) => {
      State.view = view;
      State.mode = "expanded";
    };
    island.alert = (view) => {
      State.view = view;
      State.mode = "expanded";
    };

    island.taskReminder({
      id: "t-dismiss-1",
      text: "Tomar remédio",
      due_date: "2026-11-15",
      due_time: "09:00",
      priority: "high",
      alert_minutes: 0,
    });
    assert.equal(State.mode, "expanded");
    assert.equal(State.view, "taskReminder");

    // Outro ID não dispensa o card ativo
    island.taskDismiss("t-outro");
    assert.equal(State.mode, "expanded");
    assert.equal(State.view, "taskReminder");

    // ID correspondente recolhe a Ilha e sai da view taskReminder
    island.taskDismiss("t-dismiss-1");
    assert.equal(State.mode, "compact");
    assert.notEqual(State.view, "taskReminder");

    // Na página Tarefas, o evento task-dismiss dispara recarga de tasks_state
    let stateCalls = 0;
    await openTasksPage(makeSnapshot(), {
      tasks_state: () => {
        stateCalls++;
        return makeSnapshot();
      },
    });
    assert.equal(stateCalls, 1);
    emit("task-dismiss", "t-dismiss-1");
    await flush();
    assert.equal(stateCalls, 2);
  } finally {
    State.mode = oldMode;
    State.view = oldView;
  }
});

test("L6.4: taskSyncState aciona gesto P3 (saved vs synced) na Bússola e fallback seguro", () => {
  const island = Object.create(Island.prototype);
  let syncStateCalled = null;
  let ensured = 0;
  island.ensureRunning = () => {
    ensured++;
  };
  island.engine = {
    triggerTaskSync: (state) => {
      syncStateCalled = state;
    },
    triggerEmote: () => {},
  };

  island.taskSyncState("saved");
  assert.equal(syncStateCalled, "saved");
  assert.equal(ensured, 1);

  island.taskSyncState("synced");
  assert.equal(syncStateCalled, "synced");
  assert.equal(ensured, 2);

  // Fallback quando triggerTaskSync não existe na engine
  let emoteCalled = null;
  island.engine = {
    triggerEmote: (emote) => {
      emoteCalled = emote;
    },
  };
  island.taskSyncState("synced");
  assert.equal(emoteCalled, "happy");
  assert.equal(ensured, 3);

  island.taskSyncState("saved");
  assert.equal(emoteCalled, "wink");
  assert.equal(ensured, 4);
});

test("Ilha taskReminder: altura evita corte dos botões e título quebra sem truncar em 1 linha", () => {
  // #content padding (18) + #header (34) + borda (2) = 54px fora da área útil do card
  assert.ok(VIEW_LAYOUTS.taskReminder.height >= 200);
  assert.ok(VIEW_LAYOUTS.taskCapture.height >= 190);
  assert.ok(VIEW_LAYOUTS.taskConfirm.height >= 285);
  assert.ok(VIEW_LAYOUTS.taskReminder.height <= PANEL_H);
  assert.ok(VIEW_LAYOUTS.taskCapture.height <= PANEL_H);
  assert.ok(VIEW_LAYOUTS.taskConfirm.height <= PANEL_H);

  setActiveTaskReminder({
    id: "rem-wrap-1",
    text: "Teste de lembrete com texto bem longo para confirmar quebra em duas linhas",
    due_date: "2026-11-15",
    due_time: "05:59",
    priority: "normal",
    alert_minutes: 20,
  });

  const view = buildTaskReminderView({
    collapse: () => {},
    holdOpen: () => {},
    setView: () => {},
  });
  view.sync();

  const titleEl = view.el.querySelector(".task-reminder-title");
  assert.ok(titleEl, "título do lembrete deve usar classe de até 2 linhas");
  assert.equal(view.el.querySelector(".title.one-line"), null);

  const actionsEl = view.el.querySelector(".actions");
  assert.ok(actionsEl);
  const buttons = actionsEl.children.map((b) => b.textContent);
  assert.deepEqual(buttons, ["Concluir", "Adiar 10m", "Abrir"]);
});

test("Hub Tarefas: inspetor de proposta da IA preserva ambiguidade e só grava no clique de confirmar", async () => {
  const page = await openTasksPage(makeSnapshot(), {
    tasks_propose_from_text: () => ({
      id: "prop-hub-1",
      title: "Enviar guia fiscal",
      date_state: "ambiguous",
      due_date: null,
      date_phrase: "sexta",
      time_state: "unspecified",
      due_time: null,
      time_phrase: null,
      priority: "high",
    }),
    tasks_confirm_proposal: ({ input }) =>
      fakeTodo({
        id: "t-confirmed-1",
        text: input.text,
        due_date: input.due_date,
        due_time: input.due_time,
        alert_minutes: input.alert_minutes,
        priority: input.priority,
      }),
  });

  const inspector = page.querySelector(".tasks-inspector");
  assert.ok(inspector);
  assert.equal(inspector.hidden, true);
  assert.equal(page.querySelector(".tasks-workspace.has-inspector"), null);

  const captureInput = page.querySelector(".tasks-capture-input");
  const proposeBtn = page
    .find("BUTTON")
    .find((b) => b.textContent === "Propor");
  assert.ok(captureInput && proposeBtn);
  captureInput.value = "Enviar guia fiscal sexta";
  proposeBtn.fire("click");
  await flush();

  assert.equal(sent("tasks_propose_from_text").length, 1);
  assert.equal(sent("tasks_confirm_proposal").length, 0);
  assert.equal(inspector.hidden, false);
  assert.ok(page.querySelector(".tasks-workspace.has-inspector"));
  assert.equal(
    inspector.querySelector("H2")?.textContent ??
      inspector.find("H2")[0]?.textContent,
    "Confirmar proposta",
  );
  const alertEl = inspector.querySelector(".tasks-inspector-alert");
  assert.ok(alertEl?.textContent.includes("sexta"));

  const chips = inspector.find(".tasks-chip");
  const amanha = chips.find((b) => b.textContent === "Amanhã");
  const h14 = chips.find((b) => b.textContent === "14h");
  assert.ok(amanha && h14);
  amanha.fire("click");
  h14.fire("click");

  const confirmBtn = inspector
    .find("BUTTON")
    .find((b) => b.textContent === "Confirmar tarefa");
  assert.ok(confirmBtn);
  confirmBtn.fire("click");
  await flush();

  const confirmed = sent("tasks_confirm_proposal");
  assert.equal(confirmed.length, 1);
  assert.equal(confirmed[0].input.text, "Enviar guia fiscal");
  assert.equal(confirmed[0].input.due_date, dateForShortcut("tomorrow"));
  assert.equal(confirmed[0].input.due_time, "14:00");
  assert.equal(inspector.hidden, true);
});

test("Hub Tarefas: Editar abre inspetor lateral sem injetar editor inline no card e salva via tasks_update", async () => {
  const item = fakeTodo({ id: "t-edit-1", text: "Revisar orçamento" });
  const updated = fakeTodo({ id: "t-edit-1", text: "Revisar orçamento Q4" });
  let currentSnap = makeSnapshot({ items: [item] });

  const page = await openTasksPage(currentSnap, {
    tasks_state: () => currentSnap,
    tasks_update: ({ input }) => {
      currentSnap = makeSnapshot({ items: [{ ...updated, text: input.text }] });
      return { ...updated, text: input.text };
    },
  });

  const editBtn = page
    .find(".tasks-item")[0]
    .find("BUTTON")
    .find((b) => b.textContent === "Editar");
  assert.ok(editBtn);
  editBtn.fire("click");
  await flush();

  const inspector = page.querySelector(".tasks-inspector");
  assert.equal(inspector.hidden, false);
  assert.equal(inspector.find("H2")[0]?.textContent, "Editar tarefa");
  assert.equal(page.querySelector(".tasks-edit-panel"), null);

  const titleInput = inspector.querySelector(".hub-input");
  titleInput.value = "Revisar orçamento Q4";
  titleInput.fire("input");

  const saveBtn = inspector
    .find("BUTTON")
    .find((b) => b.textContent === "Salvar alterações");
  assert.ok(saveBtn);
  saveBtn.fire("click");
  await flush();

  const updates = sent("tasks_update");
  assert.equal(updates.length, 1);
  assert.equal(updates[0].input.id, "t-edit-1");
  assert.equal(updates[0].input.text, "Revisar orçamento Q4");
  assert.equal(inspector.hidden, true);
});

test("Agenda tátil: buildMonthGrid gera 42 dias Dom-Sáb e rótulos de calendário/relógio sem digitação", () => {
  const cells = buildMonthGrid(2026, 10); // Novembro 2026 (01/11/2026 é domingo)
  assert.equal(cells.length, 42);
  assert.equal(cells[0].iso, "2026-11-01");
  assert.equal(cells[0].inMonth, true);
  assert.equal(cells[29].iso, "2026-11-30");
  assert.equal(cells[29].inMonth, true);
  assert.equal(cells[30].inMonth, false);

  assert.equal(
    formatCalendarButtonLabel(null, new Date(2026, 10, 15, 9, 0)),
    "Abrir calendário",
  );
  assert.equal(
    formatCalendarButtonLabel("2026-11-15", new Date(2026, 10, 15, 9, 0)),
    "Hoje · 15/11",
  );
  assert.equal(
    formatCalendarButtonLabel("2026-11-16", new Date(2026, 10, 15, 9, 0)),
    "Amanhã · 16/11",
  );
  assert.equal(formatClockButtonLabel(null), "Abrir relógio");
  assert.equal(formatClockButtonLabel("14:35"), "14:35");
});

test("Hub Tarefas: Confirmar proposta usa botões Calendário, Relógio e Predefinido sem inputs de texto para data/hora", async () => {
  const savedItem = fakeTodo({
    id: "t-picker-1",
    text: "Consulta médica",
    due_date: "2026-11-20",
    due_time: "15:25",
  });
  let currentSnap = makeSnapshot({ items: [] });

  const page = await openTasksPage(currentSnap, {
    tasks_state: () => currentSnap,
    tasks_propose_from_text: () => ({
      id: "prop-tactile-1",
      title: "Consulta médica",
      date_state: "ambiguous",
      due_date: null,
      date_phrase: "sexta",
      time_state: "unspecified",
      due_time: null,
      time_phrase: null,
      priority: "normal",
    }),
    tasks_save_shortcut_settings: ({ settings }) => {
      currentSnap = makeSnapshot({
        items: currentSnap.items,
        shortcuts: settings,
      });
      return settings;
    },
    tasks_confirm_proposal: ({ input }) => {
      const created = { ...savedItem, ...input };
      currentSnap = makeSnapshot({
        items: [created],
        shortcuts: currentSnap.shortcuts,
      });
      return created;
    },
  });

  const captureInput = page.querySelector(".tasks-capture-input");
  const proposeBtn = page
    .find("BUTTON")
    .find((b) => b.textContent === "Propor");
  captureInput.value = "Consulta médica";
  proposeBtn.fire("click");
  await flush();

  const inspector = page.querySelector(".tasks-inspector");
  assert.equal(inspector.hidden, false);

  // Zero inputs nativos dd/mm/aaaa ou --:-- dentro do inspetor do Hub
  const dateOrTimeInputs = inspector.find("INPUT").filter((el) => {
    const t = el.getAttribute("type");
    return t === "date" || t === "time";
  });
  assert.equal(dateOrTimeInputs.length, 0);

  // Botão que já abre o calendário
  const calTrigger = inspector
    .find(".tasks-picker-btn")
    .find((b) => b.textContent.includes("Abrir calendário"));
  assert.ok(calTrigger);
  calTrigger.fire("click");
  const calPop = inspector.querySelector(".tasks-calendar-popover");
  assert.ok(calPop);
  const nov20Btn = calPop
    .find(".tasks-cal-day")
    .find(
      (b) =>
        b.getAttribute("data-iso")?.endsWith("-20") &&
        !b.classList.contains("out"),
    );
  assert.ok(nov20Btn);
  const pickedDate = nov20Btn.getAttribute("data-iso");
  nov20Btn.fire("click");
  assert.equal(inspector.querySelector(".tasks-calendar-popover"), null);

  // Botão "+ Predefinido" abre modo predefinido, cria 16:30 e adiciona chip vivo
  const addPresetBtn = inspector.querySelector(".tasks-preset-add");
  assert.ok(addPresetBtn);
  addPresetBtn.fire("click");
  const presetClock = inspector.querySelector(".tasks-clock-popover");
  assert.ok(presetClock);
  const pmBtn = presetClock
    .querySelector(".tasks-clock-period")
    .find(".tasks-chip")
    .find((b) => b.textContent === "12h–23h");
  assert.ok(pmBtn);
  pmBtn.fire("click");
  const h16Node = presetClock
    .find(".tasks-clock-num")
    .find((b) => b.textContent === "16");
  assert.ok(h16Node);
  h16Node.fire("click");
  const m30Node = presetClock
    .find(".tasks-clock-num")
    .find((b) => b.textContent === "30");
  assert.ok(m30Node);
  m30Node.fire("click");
  const savePresetBtn = presetClock
    .find("BUTTON")
    .find((b) => b.textContent === "Salvar predefinido 16:30");
  assert.ok(savePresetBtn);
  savePresetBtn.fire("click");
  await flush();

  const savedShortcuts = sent("tasks_save_shortcut_settings");
  assert.equal(savedShortcuts.length, 1);
  assert.ok(savedShortcuts[0].settings.time_shortcuts_minutes.includes(990));
  assert.ok(
    inspector.find(".tasks-chip").some((b) => b.textContent === "16:30"),
  );

  // Botão que já abre o relógio para ajustar um horário pontual (15:25)
  const clockTrigger = inspector.find(".tasks-picker-btn")[1];
  assert.ok(clockTrigger);
  clockTrigger.fire("click");
  const clockPop = inspector.querySelector(".tasks-clock-popover");
  assert.ok(clockPop);
  clockPop
    .querySelector(".tasks-clock-period")
    .find(".tasks-chip")
    .find((b) => b.textContent === "12h–23h")
    .fire("click");
  clockPop
    .find(".tasks-clock-num")
    .find((b) => b.textContent === "15")
    .fire("click");
  clockPop
    .find(".tasks-clock-num")
    .find((b) => b.textContent === "25")
    .fire("click");
  const applyTimeBtn = clockPop
    .find("BUTTON")
    .find((b) => b.textContent === "Definir 15:25");
  assert.ok(applyTimeBtn);
  applyTimeBtn.fire("click");
  assert.equal(inspector.querySelector(".tasks-clock-popover"), null);

  // Confirmar proposta envia dia e hora escolhidos nos popovers
  inspector
    .find("BUTTON")
    .find((b) => b.textContent === "Confirmar tarefa")
    .fire("click");
  await flush();

  const confirmed = sent("tasks_confirm_proposal");
  assert.equal(confirmed.length, 1);
  assert.equal(confirmed[0].input.due_date, pickedDate);
  assert.equal(confirmed[0].input.due_time, "15:25");
});

test("Hub Tarefas: editar subtarefa preserva rascunho não salvo e move 'Testar lembrete' para o inspetor", async () => {
  const item = fakeTodo({
    id: "t-draft-1",
    text: "Preparar pauta",
    due_date: dateForShortcut("today"),
    due_time: "10:00",
    subtasks: [{ id: "sub-1", text: "Listar tópicos", done: false }],
  });
  let currentSnap = makeSnapshot({ items: [item] });

  const page = await openTasksPage(currentSnap, {
    tasks_state: () => currentSnap,
    tasks_toggle_subtask: ({ subtaskId }) => {
      currentSnap = makeSnapshot({
        items: [
          {
            ...item,
            subtasks: item.subtasks.map((s) =>
              s.id === subtaskId ? { ...s, done: !s.done } : s,
            ),
          },
        ],
      });
      return currentSnap.items[0];
    },
    tasks_preview_reminder: () => true,
  });

  // "Testar lembrete" não polui mais cada linha da lista
  const rowCard = page.find(".tasks-item")[0];
  assert.equal(
    rowCard.find("BUTTON").some((b) => b.textContent === "Testar lembrete"),
    false,
  );

  rowCard.querySelector(".tasks-edit-btn").fire("click");
  await flush();

  const inspector = page.querySelector(".tasks-inspector");
  const titleInput = inspector.querySelector(".hub-input");
  titleInput.value = "Preparar pauta final da semana";
  titleInput.fire("input");

  // "Testar lembrete" fica acessível dentro do inspetor de edição
  const previewBtn = inspector
    .find("BUTTON")
    .find((b) => b.textContent === "Testar lembrete");
  assert.ok(previewBtn);
  previewBtn.fire("click");
  await flush();
  assert.equal(sent("tasks_preview_reminder").length, 1);

  // Alternar subtarefa dispara reload(), mas não apaga o título em edição
  const subCheckbox = inspector
    .querySelector(".tasks-inspector-subtasks")
    .find("INPUT")[0];
  subCheckbox.fire("change");
  await flush();

  assert.equal(sent("tasks_toggle_subtask").length, 1);
  assert.equal(
    inspector.querySelector(".hub-input").value,
    "Preparar pauta final da semana",
  );
});

// ── J10: tarefas pelo chat ───────────────────────────────────────────────────

const { chatTodoListCard } = await import("../src/views/tasks.ts");
const { splitReceipt } = await import("../src/core/tasks.ts");
const { filterAttachables } = await import("../src/views/attach.ts");

function listFence(itens) {
  return ["Veja:", "```lumen-todo", JSON.stringify({ itens }), "```"].join(
    "\n",
  );
}

test("J10.2: o bloco de um item continua abrindo o cartão de uma tarefa", () => {
  const md = [
    "Ok.",
    "```lumen-todo",
    JSON.stringify({
      title: "Pagar guia",
      date_state: "unspecified",
      time_state: "unspecified",
    }),
    "```",
  ].join("\n");
  const out = splitTodoProposal(md);
  assert.equal(out.proposal.title, "Pagar guia");
  assert.deepEqual(out.proposals, []);
});

test("J10.2: uma lista vira várias propostas, corta em 10 e só a ambígua fica marcada como ambígua", () => {
  const itens = [
    {
      title: "Pagar a conta",
      date_state: "ambiguous",
      date_phrase: "sexta",
      due_date: "2026-12-11",
    },
    {
      title: "Mandar o orçamento",
      date_state: "explicit",
      due_date: "2026-12-08",
    },
    { title: "" },
    ...Array.from({ length: 10 }, (_, i) => ({ title: `Extra ${i}` })),
  ];
  const { text, proposal, proposals } = splitTodoProposal(listFence(itens));
  assert.equal(text, "Veja:");
  assert.equal(proposal, null);
  assert.equal(
    proposals.length,
    9,
    "13 itens cortados em 10, e o sem título descartado",
  );
  assert.equal(proposals[0].date_state, "ambiguous");
  assert.equal(proposals[0].due_date, null);
  assert.equal(proposals[1].due_date, "2026-12-08");
  assert.equal(proposals[2].date_state, "unspecified");
});

test("J10.5: a linha do resultado sai do texto e vira lista; bloco ilegível some sem linha", () => {
  const md =
    "Pronto.\n\n```lumen-recibo\n" +
    JSON.stringify({
      linhas: [
        { ok: true, texto: "Tarefa concluída: Pão" },
        { ok: false, texto: "Falhou: concluir tarefa." },
      ],
    }) +
    "\n```";
  const { text, lines } = splitReceipt(md);
  assert.equal(text, "Pronto.");
  assert.deepEqual(lines, [
    { ok: true, texto: "Tarefa concluída: Pão" },
    { ok: false, texto: "Falhou: concluir tarefa." },
  ]);
  assert.deepEqual(splitReceipt("A\n```lumen-recibo\nnão é json\n```"), {
    text: "A",
    lines: [],
  });
});

test("J10.2: o cartão de várias tarefas não grava sem clique e cria só as marcadas", async () => {
  let n = 0;
  customInvoke = (cmd, args) => {
    if (cmd !== "tasks_confirm_proposal") return undefined;
    n += 1;
    return fakeTodo({
      id: `s-${n}`,
      text: args.input.text,
      due_date: args.input.due_date,
    });
  };
  const { proposals } = splitTodoProposal(
    listFence([
      { title: "Comprar pão" },
      { title: "Pagar a conta", date_state: "ambiguous", date_phrase: "sexta" },
      {
        title: "Mandar o orçamento",
        date_state: "explicit",
        due_date: "2026-12-08",
        time_state: "explicit",
        due_time: "09:30",
      },
    ]),
  );
  const card = chatTodoListCard(proposals);
  assert.equal(calls.length, 0, "montar o cartão não grava");
  const checks = card
    .find("INPUT")
    .filter((i) => i.getAttribute("type") === "checkbox");
  assert.deepEqual(
    checks.map((c) => c.checked),
    [true, false, true],
    "a ambígua começa desmarcada",
  );
  assert.ok(card.textContent.includes('Data ambígua ("sexta")'));
  checks[0].checked = false;
  checks[0].fire("change");
  card
    .find("BUTTON")
    .find((b) => b.textContent === "Criar selecionadas")
    .fire("click");
  await flush();
  await flush();
  const saved = sent("tasks_confirm_proposal").map((a) => a.input);
  assert.deepEqual(saved, [
    {
      text: "Mandar o orçamento",
      due_date: "2026-12-08",
      due_time: "09:30",
      priority: "normal",
    },
  ]);
  assert.ok(card.textContent.includes("1 tarefa salva."));
});

test("J10.8: a busca do anexo ignora acento e caixa e separa tarefas de notas", () => {
  const items = [
    {
      tipo: "tarefa",
      id: "t1",
      titulo: "Reunião com o síndico",
      cortado: false,
    },
    { tipo: "nota", id: "n1", titulo: "Notas da reuniao", cortado: true },
    { tipo: "tarefa", id: "t2", titulo: "Comprar pão", cortado: false },
  ];
  const out = filterAttachables(items, "REUNIAO");
  assert.deepEqual(
    out.tarefas.map((i) => i.id),
    ["t1"],
  );
  assert.deepEqual(
    out.notas.map((i) => i.id),
    ["n1"],
  );
  assert.equal(filterAttachables(items, "").tarefas.length, 2);
});

test("Ilha createProposalEditor: Escape em chip para propagação e chama onDiscard; Ctrl+Enter e Enter em chip ativo confirmam quando válido", async () => {
  let discarded = 0;
  let confirmed = 0;
  let bubbledEscapes = 0;

  customInvoke = (cmd, args) => {
    if (cmd !== "tasks_confirm_proposal") return undefined;
    return fakeTodo({
      id: "saved-kb",
      text: args.input.text,
      due_date: args.input.due_date,
      due_time: args.input.due_time,
    });
  };

  const wrapper = initialDom.root();
  wrapper.addEventListener("keydown", (e) => {
    if (e.key === "Escape") bubbledEscapes += 1;
  });

  const editor = createProposalEditor({
    proposal: {
      id: "prop-kb-1",
      title: "Enviar relatório",
      date_state: "ambiguous",
      due_date: null,
      date_phrase: "sexta que vem",
      time_state: "unspecified",
      due_time: null,
      time_phrase: null,
      priority: "normal",
    },
    compact: true,
    onConfirmed: () => {
      confirmed += 1;
    },
    onDiscard: () => {
      discarded += 1;
    },
  });
  wrapper.append(editor.el);

  const confirmBtn = editor.el
    .find("BUTTON")
    .find((b) => b.textContent === "Confirmar tarefa");
  assert.equal(
    confirmBtn.disabled,
    true,
    "Confirmar desativado enquanto data ambígua não foi resolvida",
  );

  // Ctrl+Enter enquanto ambíguo não grava
  editor.el
    .find(".task-edit-input")[0]
    .fire("keydown", { key: "Enter", ctrlKey: true });
  await flush();
  assert.equal(confirmed, 0);
  assert.equal(sent("tasks_confirm_proposal").length, 0);

  // Escape em um chip de data descarta sem borbulhar para o wrapper/ilha
  const chips = editor.el.find(".task-chip");
  const amanha = chips.find((b) => b.textContent === "Amanhã");
  amanha.fire("keydown", { key: "Escape" });
  assert.equal(discarded, 1, "Escape no chip chama onDiscard");
  assert.equal(
    bubbledEscapes,
    0,
    "Escape no chip chama stopPropagation e não colapsa a Ilha",
  );

  // Selecionar chip de data e apertar Enter no chip selecionado confirma
  amanha.fire("click");
  assert.equal(confirmBtn.disabled, false);
  amanha.fire("keydown", { key: "Enter" });
  await flush();
  assert.equal(confirmed, 1, "Enter em chip já selecionado confirma");
  assert.equal(sent("tasks_confirm_proposal").length, 1);
  assert.equal(
    sent("tasks_confirm_proposal")[0].input.due_date,
    dateForShortcut("tomorrow"),
  );

  // Ctrl+Enter de qualquer controle (ex.: chip de hora) também confirma
  const h14 = chips.find((b) => b.textContent === "14h");
  h14.fire("click");
  h14.fire("keydown", { key: "Enter", ctrlKey: true });
  await flush();
  assert.equal(confirmed, 2, "Ctrl+Enter de qualquer controle confirma");
  assert.equal(sent("tasks_confirm_proposal")[1].input.due_time, "14:00");
});

test("Ilha taskCapture/taskConfirm: preserva e restaura rascunho ao descartar; só limpa ao confirmar", async () => {
  let currentView = "taskCapture";
  let collapsed = 0;

  customInvoke = (cmd, args) => {
    if (cmd === "tasks_propose_from_text") {
      return {
        id: "prop-draft-1",
        title: "Revisar orçamento",
        date_state: "ambiguous",
        due_date: null,
        date_phrase: "sexta que vem",
        time_state: "unspecified",
        due_time: null,
        time_phrase: null,
        priority: "normal",
      };
    }
    if (cmd === "tasks_state") return makeSnapshot();
    if (cmd === "tasks_confirm_proposal") {
      return fakeTodo({
        id: "saved-draft",
        text: args.input.text,
        due_date: args.input.due_date,
      });
    }
    return undefined;
  };

  const actions = {
    setView(v) {
      currentView = v;
    },
    collapse() {
      collapsed += 1;
    },
    holdOpen() {},
    notify() {},
    setHeight() {},
    openSettings() {},
    openPainel() {},
  };

  const capture = buildTaskCaptureView(actions);
  const confirm = buildTaskConfirmView(actions);

  const input = capture.el.find(".task-capture-input")[0];
  let selectedCount = 0;
  input.select = () => {
    selectedCount += 1;
  };

  input.value = "Revisar orçamento sexta que vem";
  input.fire("input");
  input.fire("keydown", { key: "Enter" });
  await flush();
  assert.equal(currentView, "taskConfirm");
  assert.equal(
    input.value,
    "Revisar orçamento sexta que vem",
    "não limpa o rascunho antes da confirmação",
  );

  // Abre confirm e descarta com Escape em um chip de data: volta para taskCapture sem colapsar
  confirm.focus();
  const chip = confirm.el.find(".task-chip")[0];
  chip.fire("keydown", { key: "Escape" });
  assert.equal(currentView, "taskCapture");
  assert.equal(collapsed, 0, "Escape no editor não colapsa a Ilha");

  // Voltar o foco para taskCapture mantém e seleciona o rascunho
  capture.focus();
  assert.equal(input.value, "Revisar orçamento sexta que vem");
  assert.ok(selectedCount >= 1, "seleciona o rascunho restaurado");

  // Agora reenvia, escolhe Sem data e confirma: rascunho é limpo e Ilha colapsa
  input.fire("keydown", { key: "Enter" });
  await flush();
  confirm.focus();
  confirm.el
    .find(".task-chip")
    .find((b) => b.textContent === "Sem data")
    .fire("click");
  confirm.el
    .find("BUTTON")
    .find((b) => b.textContent === "Confirmar tarefa")
    .fire("click");
  await flush();
  assert.equal(collapsed, 1);
  assert.equal(input.value, "", "rascunho é limpo somente após confirmar");
});

test("Hub Tarefas: concluir tarefa recorrente mostra barra Desfazer com Ctrl+Z e chama tasks_undo_complete atomicamente (ignora Ctrl+Z dentro de input)", async () => {
  const keyListeners = [];
  const origAdd = window.addEventListener;
  const origRemove = window.removeEventListener;
  window.addEventListener = (type, fn) => {
    if (type === "keydown") keyListeners.push(fn);
    return origAdd?.call(window, type, fn);
  };
  window.removeEventListener = (type, fn) => {
    if (type === "keydown") {
      const idx = keyListeners.indexOf(fn);
      if (idx >= 0) keyListeners.splice(idx, 1);
    }
    return origRemove?.call(window, type, fn);
  };
  try {
    const recTask = fakeTodo({
      id: "t-rec",
      text: "Enviar proposta comercial",
      due_date: "2026-11-14",
      recurrence: { frequency: "daily" },
      series_id: "t-rec",
    });
    const spawned = fakeTodo({
      id: "t-rec-next",
      text: "Enviar proposta comercial",
      due_date: "2026-11-15",
      recurrence: { frequency: "daily" },
      series_id: "t-rec",
    });
    let currentItems = [recTask];

    const container = await openTasksPage(
      makeSnapshot({ items: currentItems }),
      {
        tasks_state: () => makeSnapshot({ items: currentItems }),
        tasks_toggle_done: () => {
          currentItems = [{ ...recTask, done: true }, spawned];
          return { item: { ...recTask, done: true }, next_occurrence: spawned };
        },
        tasks_undo_complete: () => {
          currentItems = [recTask];
          return { item: recTask, removed_occurrence: spawned };
        },
      },
    );

    const cb = container.find(".tasks-checkbox")[0];
    cb.checked = true;
    cb.fire("change");
    await flush();
    await flush();

    const undoBar = container.find(".tasks-undo-bar")[0];
    assert.ok(undoBar, "barra Desfazer aparece ao concluir tarefa");
    assert.match(undoBar.textContent, /Tarefa concluída/);
    assert.match(undoBar.textContent, /Enviar proposta comercial/);
    assert.match(undoBar.textContent, /Ctrl\+Z/);
    assert.equal(keyListeners.length, 1);

    // Ctrl+Z dentro de input de captura não deve acionar desfazer global.
    const captureInput = container.find(".tasks-capture-input")[0];
    keyListeners[0]({
      type: "keydown",
      key: "z",
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      target: captureInput,
      preventDefault() {},
    });
    await flush();
    assert.equal(
      sent("tasks_undo_complete").length,
      0,
      "Ctrl+Z em input de texto nunca dispara undo da tarefa",
    );

    // Ctrl+Z fora de inputs aciona tasks_undo_complete com o id da próxima ocorrência.
    let prevented = false;
    keyListeners[0]({
      type: "keydown",
      key: "z",
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      target: container,
      preventDefault() {
        prevented = true;
      },
    });
    await flush();
    await flush();

    assert.equal(prevented, true);
    assert.deepEqual(sent("tasks_undo_complete"), [
      { id: "t-rec", spawnedOccurrenceId: "t-rec-next" },
    ]);
    assert.equal(container.find(".tasks-undo-bar").length, 0);
  } finally {
    window.addEventListener = origAdd;
    window.removeEventListener = origRemove;
  }
});

test("Hub Tarefas: falha em tasks_toggle_done ou tasks_toggle_subtask exibe erro e reverte checkbox imediatamente", async () => {
  const item = fakeTodo({
    id: "t-err",
    text: "Conferir contrato",
    subtasks: [{ id: "s-1", text: "Cláusula de SLA", done: false }],
  });
  const container = await openTasksPage(makeSnapshot({ items: [item] }), {
    tasks_state: () => makeSnapshot({ items: [item] }),
    tasks_toggle_done: () => Promise.reject(new Error("Disco cheio")),
    tasks_toggle_subtask: () =>
      Promise.reject(new Error("Permissão negada no todo.json")),
  });

  // Falha no checkbox da tarefa principal
  const mainCb = container.find(".tasks-checkbox")[0];
  mainCb.checked = true;
  mainCb.fire("change");
  await flush();
  await flush();

  const errBanner = container
    .find(".tasks-banner")
    .find((el) => el.classList.contains("warn"));
  assert.equal(errBanner.hidden, false);
  assert.match(
    errBanner.textContent,
    /Não foi possível atualizar a lista de tarefas\..*espaço suficiente em disco/i,
  );
  assert.equal(
    container.find(".tasks-checkbox")[0].checked,
    false,
    "checkbox da tarefa volta ao estado persistido após erro",
  );

  // Falha no checkbox da subtarefa
  const subCb = container
    .find("INPUT")
    .find(
      (el) => el.getAttribute("aria-label") === "Subtarefa Cláusula de SLA",
    );
  subCb.checked = true;
  subCb.fire("change");
  await flush();
  await flush();

  assert.match(
    errBanner.textContent,
    /Não foi possível atualizar a lista de tarefas\..*permissões da pasta/i,
  );
  const freshSubCb = container
    .find("INPUT")
    .find(
      (el) => el.getAttribute("aria-label") === "Subtarefa Cláusula de SLA",
    );
  assert.equal(
    freshSubCb.checked,
    false,
    "checkbox da subtarefa volta ao estado persistido após erro",
  );
});

test("Hub Tarefas: clicar no corpo da linha abre inspetor sem interceptar checkbox, botão ou subtarefa", async () => {
  const item = fakeTodo({
    id: "t-row",
    text: "Revisar contrato Q4",
    subtasks: [{ id: "s-row", text: "Validar valores", done: false }],
  });
  const container = await openTasksPage(makeSnapshot({ items: [item] }), {
    tasks_state: () => makeSnapshot({ items: [item] }),
  });

  const inspector = container.find(".tasks-inspector")[0];
  assert.equal(inspector.hidden, true);

  const row = container.find(".tasks-item")[0];
  const cb = container.find(".tasks-checkbox")[0];
  // Clique originado no checkbox não deve abrir o inspetor
  row.fire("click", { target: cb });
  assert.equal(inspector.hidden, true);

  // Clique originado no título da linha abre o inspetor
  const titleEl = container.find(".tasks-item-title")[0];
  row.fire("click", { target: titleEl });
  assert.equal(inspector.hidden, false);
  assert.match(inspector.textContent, /Editar tarefa/);
});

test("Hub Tarefas: ações em lote em Atrasadas (Reagendar para hoje/amanhã) e Concluídas (Limpar concluídas) com Desfazer", async () => {
  const overdue1 = fakeTodo({
    id: "ov-1",
    text: "Atrasada 1",
    due_date: "2020-01-10",
    due_time: "09:00",
  });
  const overdue2 = fakeTodo({
    id: "ov-2",
    text: "Atrasada 2",
    due_date: "2020-01-11",
    due_time: null,
  });
  const done1 = fakeTodo({
    id: "dn-1",
    text: "Concluída 1",
    due_date: "2026-11-14",
    done: true,
    done_at: "2026-11-14T10:00:00Z",
  });
  let currentItems = [overdue1, overdue2, done1];

  const container = await openTasksPage(makeSnapshot({ items: currentItems }), {
    tasks_state: () => makeSnapshot({ items: currentItems }),
    tasks_bulk_reschedule: ({ entries }) => {
      const byId = new Map(entries.map((e) => [e.id, e]));
      currentItems = currentItems.map((it) => {
        const patch = byId.get(it.id);
        return patch ? { ...it, due_date: patch.due_date } : it;
      });
      return entries.map((e) => currentItems.find((i) => i.id === e.id));
    },
    tasks_bulk_delete: ({ ids }) => {
      const removed = currentItems.filter((i) => ids.includes(i.id));
      currentItems = currentItems.filter((i) => !ids.includes(i.id));
      return removed;
    },
    tasks_bulk_restore: () => {
      currentItems = [...currentItems, done1];
      return [done1];
    },
  });

  // Reagendar atrasadas para hoje
  const todayBtn = container
    .find(".tasks-sec-action")
    .find((b) => b.textContent === "Reagendar para hoje");
  assert.ok(todayBtn, "cabeçalho de Atrasadas tem Reagendar para hoje");
  assert.ok(
    container
      .find(".tasks-sec-action")
      .some((b) => b.textContent === "Reagendar para amanhã"),
    "cabeçalho de Atrasadas tem Reagendar para amanhã",
  );
  todayBtn.fire("click");
  await flush();
  await flush();

  assert.equal(sent("tasks_bulk_reschedule").length, 1);
  assert.deepEqual(
    sent("tasks_bulk_reschedule")[0].entries.map((e) => e.id),
    ["ov-1", "ov-2"],
  );
  assert.match(
    container.find(".tasks-undo-bar")[0].textContent,
    /2 tarefas reagendadas para hoje/,
  );

  // Desfazer restaura datas originais
  const undoBtn = container
    .find(".tasks-undo-bar")[0]
    .find("BUTTON")
    .find((b) => b.textContent === "Desfazer");
  undoBtn.fire("click");
  await flush();
  await flush();

  assert.equal(sent("tasks_bulk_reschedule").length, 2);
  assert.deepEqual(
    sent("tasks_bulk_reschedule")[1].entries.map((e) => ({
      id: e.id,
      due_date: e.due_date,
    })),
    [
      { id: "ov-1", due_date: "2020-01-10" },
      { id: "ov-2", due_date: "2020-01-11" },
    ],
  );

  // Concluídas começam recolhidas: só aparecem após "Mostrar"
  assert.equal(
    container
      .find(".tasks-sec-action")
      .some((b) => b.textContent === "Limpar concluídas"),
    false,
    "concluídas recolhidas por padrão",
  );
  container
    .find(".tasks-sec-action")
    .find((b) => b.textContent === "Mostrar")
    .fire("click");
  await flush();

  // Limpar concluídas e Desfazer via tasks_bulk_restore
  const clearDoneBtn = container
    .find(".tasks-sec-action")
    .find((b) => b.textContent === "Limpar concluídas");
  assert.ok(clearDoneBtn, "cabeçalho de Concluídas tem Limpar concluídas");
  clearDoneBtn.fire("click");
  await flush();
  await flush();

  assert.deepEqual(sent("tasks_bulk_delete"), [{ ids: ["dn-1"] }]);
  assert.match(
    container.find(".tasks-undo-bar")[0].textContent,
    /1 tarefa concluída removida/,
  );

  container
    .find(".tasks-undo-bar")[0]
    .find("BUTTON")
    .find((b) => b.textContent === "Desfazer")
    .fire("click");
  await flush();
  await flush();

  assert.deepEqual(sent("tasks_bulk_restore"), [{ ids: ["dn-1"] }]);
});

test("Hub Tarefas: triagem por teclado (j/k/setas, d, s, e/Enter, Delete, /, c, Escape) com tabindex movente e guardas de foco/overlay", async () => {
  const keyListeners = [];
  const origAdd = window.addEventListener;
  const origRemove = window.removeEventListener;
  window.addEventListener = (type, fn) => {
    if (type === "keydown") keyListeners.push(fn);
    return origAdd?.call(window, type, fn);
  };
  window.removeEventListener = (type, fn) => {
    if (type === "keydown") {
      const idx = keyListeners.indexOf(fn);
      if (idx >= 0) keyListeners.splice(idx, 1);
    }
    return origRemove?.call(window, type, fn);
  };
  try {
    const tOverdue = fakeTodo({
      id: "kb-ov",
      text: "Revisar contrato",
      due_date: "2020-01-10",
    });
    const tToday = fakeTodo({
      id: "kb-td",
      text: "Preparar pauta",
      due_date: dateForShortcut("today"),
      due_time: "14:30",
    });
    const tFuture = fakeTodo({
      id: "kb-up",
      text: "Enviar relatório",
      due_date: dateForShortcut("tomorrow"),
    });
    let currentItems = [tOverdue, tToday, tFuture];

    const container = await openTasksPage(
      makeSnapshot({ items: currentItems }),
      {
        tasks_state: () => makeSnapshot({ items: currentItems }),
        tasks_toggle_done: ({ id, done }) => {
          currentItems = currentItems.map((it) =>
            it.id === id ? { ...it, done } : it,
          );
          return {
            item: currentItems.find((it) => it.id === id),
            next_occurrence: null,
          };
        },
        tasks_snooze: ({ id }) => {
          currentItems = currentItems.map((it) =>
            it.id === id
              ? { ...it, snoozed_until: "2026-11-14T15:00:00Z" }
              : it,
          );
          return currentItems.find((it) => it.id === id);
        },
        tasks_delete: ({ id }) => {
          const removed = currentItems.find((it) => it.id === id);
          currentItems = currentItems.filter((it) => it.id !== id);
          return removed;
        },
      },
    );

    const listSlot = container.find(".tasks-sections")[0];
    assert.ok(listSlot, "listSlot (.tasks-sections) existe");
    const hintsBar = container.find(".tasks-shortcut-hints")[0];
    assert.match(hintsBar?.textContent ?? "", /Ctrl\+F buscar/);
    assert.match(hintsBar?.textContent ?? "", /Ctrl\+N capturar/);

    const dispatchKey = (opts) => {
      let prevented = false;
      keyListeners[0]({
        type: "keydown",
        key: opts.key,
        code: opts.code,
        ctrlKey: Boolean(opts.ctrlKey),
        metaKey: Boolean(opts.metaKey),
        shiftKey: Boolean(opts.shiftKey),
        altKey: Boolean(opts.altKey),
        defaultPrevented: false,
        target: opts.target ?? listSlot,
        preventDefault() {
          prevented = true;
        },
      });
      return prevented;
    };

    const scrolledIds = [];
    for (const r of container.find(".tasks-item")) {
      r.scrollIntoView = () => scrolledIds.push(r.getAttribute("data-task-id"));
    }

    // Fora de listSlot (cabeçalho, chips de filtro, container), atalhos simples não editam nem pulam foco (WCAG 2.1.4)
    const searchInput = container.find(".tasks-search-input")[0];
    const captureInput = container.find(".tasks-capture-input")[0];
    let searchFocused = false;
    let captureFocused = false;
    searchInput.focus = () => {
      searchFocused = true;
    };
    captureInput.focus = () => {
      captureFocused = true;
    };
    const filterChip = container.find(".tasks-filter-chip")[0] ?? container;
    const headerEl = container.find(".tasks-page-head")[0] ?? container;
    for (const outsideTarget of [container, headerEl, filterChip]) {
      for (const key of [
        "j",
        "k",
        "x",
        "e",
        "d",
        "s",
        "/",
        "c",
        "Delete",
        "Backspace",
        " ",
        "Enter",
      ]) {
        assert.equal(
          dispatchKey({ key, target: outsideTarget }),
          false,
          `tecla '${key}' fora de listSlot não deve disparar atalho`,
        );
      }
    }
    assert.equal(searchFocused, false);
    assert.equal(captureFocused, false);
    assert.equal(container.find(".kb-active").length, 0);
    assert.equal(sent("tasks_toggle_done").length, 0);
    assert.equal(sent("tasks_snooze").length, 0);
    assert.equal(sent("tasks_delete").length, 0);

    // Primeiro item começa com tabindex="0" e os demais "-1"
    const initialRows = container.find(".tasks-item");
    assert.equal(initialRows[0].getAttribute("tabindex"), "0");
    assert.equal(initialRows[1].getAttribute("tabindex"), "-1");
    assert.equal(initialRows[2].getAttribute("tabindex"), "-1");

    // j navega para o primeiro item e depois para o segundo (cruzando Atrasadas -> Hoje)
    assert.equal(dispatchKey({ key: "j" }), true);
    assert.equal(
      container.find(".kb-active")[0].getAttribute("data-task-id"),
      "kb-ov",
    );
    assert.equal(dispatchKey({ key: "ArrowDown" }), true);
    assert.equal(
      container.find(".kb-active")[0].getAttribute("data-task-id"),
      "kb-td",
    );
    assert.equal(
      container.find(".tasks-item")[1].getAttribute("tabindex"),
      "0",
    );
    assert.equal(
      container.find(".tasks-item")[0].getAttribute("tabindex"),
      "-1",
    );
    assert.ok(
      scrolledIds.includes("kb-td"),
      "scrollIntoView chamado ao navegar",
    );

    // k / ArrowUp volta para a linha anterior
    assert.equal(dispatchKey({ key: "k" }), true);
    assert.equal(
      container.find(".kb-active")[0].getAttribute("data-task-id"),
      "kb-ov",
    );
    assert.equal(dispatchKey({ key: "j" }), true);
    assert.equal(
      container.find(".kb-active")[0].getAttribute("data-task-id"),
      "kb-td",
    );

    // s adia 10 minutos
    assert.equal(dispatchKey({ key: "s" }), true);
    await flush();
    await flush();
    assert.deepEqual(sent("tasks_snooze"), [{ id: "kb-td", minutes: 10 }]);

    // e abre o inspetor lateral; Escape fecha o inspetor e devolve o foco
    assert.equal(dispatchKey({ key: "e" }), true);
    const inspector = container.find(".tasks-inspector")[0];
    assert.equal(inspector.hidden, false);
    inspector.fire("keydown", { key: "Escape", preventDefault() {} });
    assert.equal(inspector.hidden, true);

    // Ctrl+F foca busca e Ctrl+N foca captura (mesmo fora de listSlot); '/' e 'c' simples não disparam
    assert.equal(dispatchKey({ key: "/", target: listSlot }), false);
    assert.equal(dispatchKey({ key: "c", target: listSlot }), false);
    assert.equal(searchFocused, false);
    assert.equal(captureFocused, false);
    assert.equal(
      dispatchKey({ key: "f", code: "KeyF", ctrlKey: true, target: container }),
      true,
    );
    assert.equal(searchFocused, true);
    assert.equal(
      dispatchKey({ key: "n", code: "KeyN", ctrlKey: true, target: container }),
      true,
    );
    assert.equal(captureFocused, true);

    // Teclas dentro de input editável nunca disparam atalhos de triagem
    assert.equal(dispatchKey({ key: "d", target: captureInput }), false);
    assert.equal(dispatchKey({ key: "Delete", target: searchInput }), false);
    assert.equal(sent("tasks_toggle_done").length, 0);
    assert.equal(sent("tasks_delete").length, 0);

    // Quando a paleta de comandos está aberta, atalhos de letra única são ignorados
    const fakeScrim = initialDom.root();
    fakeScrim.classList.add("hub-palette-scrim");
    const origQuery = document.querySelector;
    document.querySelector = (sel) =>
      sel === ".hub-palette-scrim" ? fakeScrim : origQuery?.call(document, sel);
    try {
      assert.equal(dispatchKey({ key: "d" }), false);
      assert.equal(sent("tasks_toggle_done").length, 0);
    } finally {
      document.querySelector = origQuery;
    }

    // d conclui tarefa ativa
    assert.equal(dispatchKey({ key: "d" }), true);
    await flush();
    await flush();
    assert.deepEqual(sent("tasks_toggle_done"), [{ id: "kb-td", done: true }]);

    // Delete remove tarefa ativa
    assert.equal(dispatchKey({ key: "Delete" }), true);
    await flush();
    await flush();
    assert.equal(sent("tasks_delete").length, 1);
  } finally {
    window.addEventListener = origAdd;
    window.removeEventListener = origRemove;
  }
});

test("Hub Tarefas: multi-seleção arbitrária (x, Space, Shift+j, Shift+Clique), barra em lote com Ctrl+Z e limpeza de IDs obsoletos", async () => {
  const keyListeners = [];
  const origAdd = window.addEventListener;
  const origRemove = window.removeEventListener;
  window.addEventListener = (type, fn) => {
    if (type === "keydown") keyListeners.push(fn);
    return origAdd?.call(window, type, fn);
  };
  window.removeEventListener = (type, fn) => {
    if (type === "keydown") {
      const idx = keyListeners.indexOf(fn);
      if (idx >= 0) keyListeners.splice(idx, 1);
    }
    return origRemove?.call(window, type, fn);
  };
  try {
    const t1 = fakeTodo({
      id: "ms-1",
      text: "Atrasada A",
      due_date: "2020-01-10",
    });
    const t2 = fakeTodo({
      id: "ms-2",
      text: "Atrasada B",
      due_date: "2020-01-11",
    });
    const t3 = fakeTodo({
      id: "ms-3",
      text: "Hoje C",
      due_date: dateForShortcut("today"),
    });
    let currentItems = [t1, t2, t3];

    const container = await openTasksPage(
      makeSnapshot({ items: currentItems }),
      {
        tasks_state: () => makeSnapshot({ items: currentItems }),
        tasks_bulk_reschedule: ({ entries }) => {
          const byId = new Map(entries.map((e) => [e.id, e]));
          currentItems = currentItems.map((it) =>
            byId.has(it.id)
              ? { ...it, due_date: byId.get(it.id).due_date }
              : it,
          );
          return currentItems;
        },
        tasks_bulk_delete: ({ ids }) => {
          const removed = currentItems.filter((it) => ids.includes(it.id));
          currentItems = currentItems.filter((it) => !ids.includes(it.id));
          return removed;
        },
        tasks_bulk_restore: ({ ids }) => {
          const originals = [t1, t2, t3].filter((it) => ids.includes(it.id));
          currentItems = [...currentItems, ...originals];
          return originals;
        },
      },
    );

    const listSlot = container.find(".tasks-sections")[0];
    assert.ok(listSlot, "listSlot (.tasks-sections) existe");
    const dispatchKey = (opts) => {
      keyListeners[0]({
        type: "keydown",
        key: opts.key,
        ctrlKey: Boolean(opts.ctrlKey),
        metaKey: Boolean(opts.metaKey),
        shiftKey: Boolean(opts.shiftKey),
        altKey: Boolean(opts.altKey),
        defaultPrevented: false,
        target: opts.target ?? listSlot,
        preventDefault() {},
      });
    };

    // Barra em lote oculta inicialmente
    assert.equal(container.find(".tasks-bulk-bar").length, 0);

    // Seleciona primeiro item com x e estende seleção com Shift+j para o segundo
    dispatchKey({ key: "j" });
    dispatchKey({ key: "x" });
    dispatchKey({ key: "j", shiftKey: true });
    assert.equal(container.find(".tasks-bulk-bar").length, 1);
    assert.match(
      container.find(".tasks-bulk-count")[0].textContent,
      /2 selecionadas/,
    );

    // Shift+Clique no terceiro checkbox seleciona o intervalo completo (3 tarefas entre seções)
    const selectChecks = container.find(".tasks-select-checkbox");
    assert.equal(selectChecks.length, 3);
    selectChecks[2].fire("click", { shiftKey: true });
    assert.match(
      container.find(".tasks-bulk-count")[0].textContent,
      /3 selecionadas/,
    );

    // Reagendar para Amanhã na barra em lote chama tasks_bulk_reschedule e limpa seleção
    const bulkBar = container.find(".tasks-bulk-bar")[0];
    const amanhaBtn = bulkBar
      .find("BUTTON")
      .find((b) => b.textContent === "Amanhã");
    assert.ok(amanhaBtn);
    amanhaBtn.fire("click");
    await flush();
    await flush();

    assert.equal(sent("tasks_bulk_reschedule").length, 1);
    assert.deepEqual(
      sent("tasks_bulk_reschedule")[0].entries.map((e) => ({
        id: e.id,
        due_date: e.due_date,
      })),
      [
        { id: "ms-1", due_date: dateForShortcut("tomorrow") },
        { id: "ms-2", due_date: dateForShortcut("tomorrow") },
        { id: "ms-3", due_date: dateForShortcut("tomorrow") },
      ],
    );
    assert.equal(
      container.find(".tasks-bulk-bar").length,
      0,
      "limpa seleção após ação em lote",
    );

    // Ctrl+Z desfaz reagendamento em lote
    dispatchKey({ key: "z", ctrlKey: true });
    await flush();
    await flush();
    assert.equal(sent("tasks_bulk_reschedule").length, 2);

    // Seleciona com Space, depois exclui em lote e desfaz com Ctrl+Z
    dispatchKey({ key: " " });
    assert.equal(container.find(".tasks-bulk-bar").length, 1);
    const delBtn = container
      .find(".tasks-bulk-bar")[0]
      .find("BUTTON")
      .find((b) => b.textContent === "Excluir");
    delBtn.fire("click");
    await flush();
    await flush();
    assert.equal(sent("tasks_bulk_delete").length, 1);
    assert.equal(container.find(".tasks-bulk-bar").length, 0);

    dispatchKey({ key: "z", ctrlKey: true });
    await flush();
    await flush();
    assert.equal(sent("tasks_bulk_restore").length, 1);

    // Escape limpa seleção ativa
    dispatchKey({ key: "x" });
    assert.equal(container.find(".tasks-bulk-bar").length, 1);
    dispatchKey({ key: "Escape" });
    assert.equal(container.find(".tasks-bulk-bar").length, 0);
  } finally {
    window.addEventListener = origAdd;
    window.removeEventListener = origRemove;
  }
});

test("Hub Tarefas: captura em 1 passo para proposta inequívoca com Editar e Desfazer (Ctrl+Z), mantendo confirmação para ambíguas", async () => {
  const keyListeners = [];
  const origAdd = window.addEventListener;
  const origRemove = window.removeEventListener;
  window.addEventListener = (type, fn) => {
    if (type === "keydown") keyListeners.push(fn);
    return origAdd?.call(window, type, fn);
  };
  window.removeEventListener = (type, fn) => {
    if (type === "keydown") {
      const idx = keyListeners.indexOf(fn);
      if (idx >= 0) keyListeners.splice(idx, 1);
    }
    return origRemove?.call(window, type, fn);
  };
  try {
    let currentItems = [];
    const container = await openTasksPage(
      makeSnapshot({ items: currentItems }),
      {
        tasks_state: () => makeSnapshot({ items: currentItems }),
        tasks_propose_from_text: ({ text }) => {
          if (text.includes("sexta")) {
            return {
              id: "prop-amb",
              title: "Ligar para o dentista",
              date_state: "ambiguous",
              due_date: null,
              date_phrase: "sexta",
              time_state: "ambiguous",
              due_time: null,
              time_phrase: "de manha",
              priority: "normal",
            };
          }
          return {
            id: "prop-clear",
            title: "Pagar conta",
            date_state: "explicit",
            due_date: dateForShortcut("today"),
            date_phrase: "hoje",
            time_state: "explicit",
            due_time: "14:00",
            time_phrase: "14:00",
            priority: "normal",
          };
        },
        tasks_confirm_proposal: ({ input }) => {
          const created = fakeTodo({
            id: "t-fast-1",
            text: input.text,
            due_date: input.due_date,
            due_time: input.due_time,
          });
          currentItems = [created];
          return created;
        },
        tasks_delete: ({ id }) => {
          const removed = currentItems.find((it) => it.id === id);
          currentItems = currentItems.filter((it) => it.id !== id);
          return removed;
        },
      },
    );

    const captureInput = container.find(".tasks-capture-input")[0];
    captureInput.value = "Pagar conta hoje às 14h";
    captureInput.fire("keydown", { key: "Enter" });
    await flush();
    await flush();

    // Salvou direto sem abrir o inspetor de confirmação
    assert.equal(sent("tasks_confirm_proposal").length, 1);
    assert.equal(sent("tasks_confirm_proposal")[0].input.text, "Pagar conta");
    assert.equal(sent("tasks_confirm_proposal")[0].input.due_time, "14:00");
    assert.equal(container.find(".tasks-inspector")[0].hidden, true);
    assert.equal(captureInput.value, "");

    // Exibe faixa não-bloqueante com Editar e Desfazer (Ctrl+Z)
    const strip = container.find(".tasks-capture-confirm-strip")[0];
    assert.ok(strip, "faixa de confirmação imediata aparece");
    assert.match(strip.textContent, /Tarefa criada/);
    assert.match(strip.textContent, /Pagar conta/);

    // Botão Editar abre o inspetor da tarefa recém-criada; fechar inspetor devolve foco para a lista
    const editBtn = strip
      .find("BUTTON")
      .find((b) => b.textContent === "Editar");
    editBtn.fire("click");
    assert.equal(container.find(".tasks-inspector")[0].hidden, false);
    container
      .find(".tasks-inspector")[0]
      .fire("keydown", { key: "Escape", preventDefault() {} });
    assert.equal(container.find(".tasks-inspector")[0].hidden, true);

    // Ctrl+Z desfaz a criação chamando tasks_delete
    keyListeners[0]({
      type: "keydown",
      key: "z",
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      defaultPrevented: false,
      target: container,
      preventDefault() {},
    });
    await flush();
    await flush();
    assert.deepEqual(sent("tasks_delete"), [{ id: "t-fast-1" }]);

    // Proposta ambígua NUNCA salva direto e abre o inspetor de confirmação
    captureInput.value = "Ligar para o dentista sexta de manhã";
    captureInput.fire("keydown", { key: "Enter" });
    await flush();
    await flush();
    assert.equal(
      sent("tasks_confirm_proposal").length,
      1,
      "não salvou automaticamente",
    );
    assert.equal(container.find(".tasks-inspector")[0].hidden, false);
    assert.match(
      container.find(".tasks-inspector")[0].textContent,
      /Confirmar proposta/,
    );
  } finally {
    window.addEventListener = origAdd;
    window.removeEventListener = origRemove;
  }
});

test("Ilha taskCapture: salva em 1 passo quando inequívoca com Editar/Desfazer, e abre taskConfirm quando ambígua", async () => {
  let currentView = "taskCapture";
  let collapsed = 0;

  customInvoke = (cmd, args) => {
    if (cmd === "tasks_propose_from_text") {
      if (args.text.includes("manhã")) {
        return {
          id: "isl-amb",
          title: "Ligar para o dentista",
          date_state: "explicit",
          due_date: dateForShortcut("today"),
          date_phrase: "hoje",
          time_state: "ambiguous",
          due_time: null,
          time_phrase: "de manha",
          priority: "normal",
        };
      }
      return {
        id: "isl-clear",
        title: "Enviar relatório",
        date_state: "explicit",
        due_date: "2026-11-18",
        date_phrase: "18/11",
        time_state: "unspecified",
        due_time: null,
        time_phrase: null,
        priority: "normal",
      };
    }
    if (cmd === "tasks_state") return makeSnapshot();
    if (cmd === "tasks_confirm_proposal") {
      return fakeTodo({
        id: "isl-saved-1",
        text: args.input.text,
        due_date: args.input.due_date,
      });
    }
    if (cmd === "tasks_delete") {
      return fakeTodo({ id: args.id, text: "Enviar relatório" });
    }
    if (cmd === "tasks_open_page") return null;
    return undefined;
  };

  const actions = {
    setView(v) {
      currentView = v;
    },
    collapse() {
      collapsed += 1;
    },
    holdOpen() {},
    notify() {},
    setHeight() {},
    openSettings() {},
    openPainel() {},
  };

  const capture = buildTaskCaptureView(actions);
  const input = capture.el.find(".task-capture-input")[0];

  // Inequívoca salva direto sem trocar para taskConfirm
  input.value = "Enviar relatório 18/11";
  input.fire("input");
  input.fire("keydown", { key: "Enter" });
  await flush();
  await flush();

  assert.equal(currentView, "taskCapture");
  assert.equal(sent("tasks_confirm_proposal").length, 1);
  assert.equal(
    sent("tasks_confirm_proposal")[0].input.text,
    "Enviar relatório",
  );
  assert.equal(sent("tasks_confirm_proposal")[0].input.due_date, "2026-11-18");
  assert.equal(input.value, "");

  const status = capture.el.find(".task-capture-status")[0];
  assert.ok(status, "faixa de status aparece na Ilha");
  assert.match(status.textContent, /Enviar relatório/);

  // Desfazer chama tasks_delete
  status
    .find("BUTTON")
    .find((b) => b.textContent === "Desfazer")
    .fire("click");
  await flush();
  await flush();
  assert.deepEqual(sent("tasks_delete"), [{ id: "isl-saved-1" }]);

  // Hora ambígua abre taskConfirm sem salvar automaticamente
  input.value = "Ligar para o dentista hoje de manhã";
  input.fire("input");
  input.fire("keydown", { key: "Enter" });
  await flush();
  await flush();
  assert.equal(sent("tasks_confirm_proposal").length, 1);
  assert.equal(currentView, "taskConfirm");
  assert.equal(collapsed, 0);
});

test("Hub Tarefas: inspetor estreito (<=980px) usa scrim clicável, isola fundo com inert e não rouba foco em refresh de fundo", async () => {
  const prevMatchMedia = window.matchMedia;
  const mediaListeners = [];
  let narrowMatches = true;
  window.matchMedia = (query) => {
    const isNarrowQuery = query === "(max-width: 980px)";
    return {
      get matches() {
        return isNarrowQuery ? narrowMatches : false;
      },
      media: query,
      addEventListener: (type, fn) => {
        if (isNarrowQuery && type === "change") mediaListeners.push(fn);
      },
      removeEventListener: (type, fn) => {
        if (isNarrowQuery && type === "change") {
          const idx = mediaListeners.indexOf(fn);
          if (idx !== -1) mediaListeners.splice(idx, 1);
        }
      },
    };
  };

  try {
    const snap = makeSnapshot({
      items: [fakeTodo({ id: "t-narrow-scrim", text: "Revisar contrato" })],
    });
    const container = await openTasksPage(snap);
    const inspector = container.find(".tasks-inspector")[0];
    const scrim = container.find(".tasks-inspector-scrim")[0];
    const mainCol = container.find(".tasks-main")[0];
    const pageHeader = container.find(".tasks-page-head")[0];
    const captureCard = container.find(".tasks-capture-card")[0];

    assert.ok(scrim, "scrim existe no workspace");
    assert.equal(scrim.getAttribute("aria-hidden"), "true");

    // Abre inspetor no modo estreito
    const editBtn = container.find(".tasks-edit-btn")[0];
    editBtn.fire("click");
    assert.equal(inspector.hidden, false);
    assert.equal(inspector.getAttribute("role"), "dialog");
    assert.equal(inspector.getAttribute("aria-modal"), "true");
    assert.equal(mainCol.hasAttribute("inert"), true);
    assert.equal(pageHeader.hasAttribute("inert"), true);
    assert.equal(captureCard.hasAttribute("inert"), true);

    // Move foco para o botão Cancelar dentro do inspetor e dispara refresh em segundo plano
    const cancelBtn = inspector
      .find("BUTTON")
      .find((b) => b.textContent === "Cancelar");
    assert.ok(cancelBtn);
    cancelBtn.focus();
    assert.equal(document.activeElement, cancelBtn);

    emit("tasks-changed", null);
    await flush();
    await flush();

    // Refresh de fundo não re-rouba foco para o primeiro input nem perde o modo dialog/inert
    const rebuiltInput = inspector.querySelector(".hub-input");
    assert.notEqual(
      document.activeElement,
      rebuiltInput,
      "refresh de fundo não deve roubar foco para o primeiro input",
    );
    assert.equal(inspector.getAttribute("role"), "dialog");
    assert.equal(inspector.getAttribute("aria-modal"), "true");
    assert.equal(mainCol.hasAttribute("inert"), true);

    // Clique no scrim fecha o inspetor, limpa inert e devolve foco ao botão Editar
    scrim.fire("click");
    assert.equal(inspector.hidden, true);
    assert.equal(inspector.getAttribute("role"), null);
    assert.equal(inspector.getAttribute("aria-modal"), null);
    assert.equal(mainCol.hasAttribute("inert"), false);
    assert.equal(pageHeader.hasAttribute("inert"), false);
    assert.equal(captureCard.hasAttribute("inert"), false);
    assert.equal(document.activeElement, container.find(".tasks-edit-btn")[0]);

    // Em viewport largo (>980px), abrir o inspetor mantém <aside> não-modal sem inert
    narrowMatches = false;
    for (const fn of [...mediaListeners]) fn({ matches: false });
    container.find(".tasks-edit-btn")[0].fire("click");
    assert.equal(inspector.hidden, false);
    assert.equal(inspector.getAttribute("role"), null);
    assert.equal(inspector.getAttribute("aria-modal"), null);
    assert.equal(mainCol.hasAttribute("inert"), false);
    assert.equal(pageHeader.hasAttribute("inert"), false);
    assert.equal(captureCard.hasAttribute("inert"), false);
  } finally {
    window.matchMedia = prevMatchMedia;
  }
});

test("Hub Tarefas: inspetor estreito isola irmãos do shell e barra de atalhos, bloqueia Ctrl+F/N/Z e preserva prioridade de Escape e overlays externos", async () => {
  const prevMatchMedia = window.matchMedia;
  const origDocAdd = document.addEventListener;
  const origDocRemove = document.removeEventListener;
  const keyListeners = [];
  const mediaListeners = [];
  let narrowMatches = true;

  window.matchMedia = (query) => {
    const isNarrowQuery = query === "(max-width: 980px)";
    return {
      get matches() {
        return isNarrowQuery ? narrowMatches : false;
      },
      media: query,
      addEventListener: (type, fn) => {
        if (isNarrowQuery && type === "change") mediaListeners.push(fn);
      },
      removeEventListener: (type, fn) => {
        if (isNarrowQuery && type === "change") {
          const idx = mediaListeners.indexOf(fn);
          if (idx !== -1) mediaListeners.splice(idx, 1);
        }
      },
    };
  };
  document.addEventListener = (type, fn, opts) => {
    if (type === "keydown") keyListeners.push(fn);
    return origDocAdd?.call(document, type, fn, opts);
  };
  document.removeEventListener = (type, fn, opts) => {
    if (type === "keydown") {
      const idx = keyListeners.indexOf(fn);
      if (idx !== -1) keyListeners.splice(idx, 1);
    }
    return origDocRemove?.call(document, type, fn, opts);
  };

  // Simula o shell do Hub envolvendo a página + live region em document.body.
  const shell = document.createElement("div");
  shell.className = "hub";
  const skipLink = document.createElement("a");
  skipLink.className = "hub-skip-link";
  const sidebar = document.createElement("div");
  sidebar.id = "hub-side";
  const mainPanel = document.createElement("main");
  const topbar = document.createElement("header");
  topbar.className = "hub-topbar";
  const scroll = document.createElement("div");
  scroll.className = "hub-scroll";
  const container = document.createElement("div");
  scroll.append(container);
  mainPanel.append(topbar, scroll);
  shell.append(skipLink, sidebar, mainPanel);
  const liveRegion = document.createElement("div");
  liveRegion.setAttribute("data-live-region", "polite");
  const externalOverlay = document.createElement("div");
  externalOverlay.setAttribute("role", "dialog");
  externalOverlay.setAttribute("aria-modal", "true");
  externalOverlay.hidden = true;
  document.body.append(shell, liveRegion, externalOverlay);

  const dispatchDocKey = (opts) => {
    let prevented = false;
    const ev = {
      type: "keydown",
      key: opts.key,
      code: opts.code ?? "",
      ctrlKey: Boolean(opts.ctrlKey),
      metaKey: Boolean(opts.metaKey),
      shiftKey: Boolean(opts.shiftKey),
      altKey: Boolean(opts.altKey),
      target: opts.target ?? document.activeElement ?? container,
      defaultPrevented: false,
      preventDefault() {
        prevented = true;
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    for (const fn of [...keyListeners]) fn(ev);
    return prevented;
  };

  try {
    const todo = fakeTodo({ id: "t-modal-1", text: "Preparar pauta semanal" });
    const todoDone = fakeTodo({
      id: "t-modal-2",
      text: "Enviar atas",
      done: false,
    });
    const snap = makeSnapshot({ items: [todo, todoDone] });
    const ctx = {};
    pageCtx = ctx;
    customInvoke = async (cmd, args) => {
      if (cmd === "tasks_state") return snap;
      if (cmd === "tasks_toggle_done") {
        const target = snap.items.find((i) => i.id === args.id);
        if (target) target.done = Boolean(args.done);
        return { item: target, spawned_occurrence: null };
      }
      if (cmd === "tasks_undo_complete") {
        const target = snap.items.find((i) => i.id === args.id);
        if (target) target.done = false;
        return { item: target };
      }
      return undefined;
    };

    await tasksPage(container, ctx);

    const inspector = container.find(".tasks-inspector")[0];
    const scrim = container.find(".tasks-inspector-scrim")[0];
    const mainCol = container.find(".tasks-main")[0];
    const pageHeader = container.find(".tasks-page-head")[0];
    const captureCard = container.find(".tasks-capture-card")[0];
    const shortcutHintsBar = container.find(".tasks-shortcut-hints")[0];
    const searchInput = container.find(".tasks-search-input")[0];
    const captureInput = container.find(".tasks-capture-input")[0];

    // Conclui uma tarefa para ativar undoAction disponível para Ctrl+Z.
    const secondCheckbox = container.find(".tasks-checkbox")[1];
    secondCheckbox.checked = true;
    secondCheckbox.fire("change");
    await flush();
    await flush();
    assert.ok(
      container.find(".tasks-undo-bar")[0],
      "barra Desfazer ativa antes de abrir inspetor",
    );

    // 1. Abrir inspetor no modo estreito isola página e irmãos do shell, preservando live-region e scrim.
    const editBtn = container.find(".tasks-edit-btn")[0];
    editBtn.fire("click");
    assert.equal(inspector.hidden, false);
    assert.equal(inspector.getAttribute("role"), "dialog");
    assert.equal(inspector.getAttribute("aria-modal"), "true");

    for (const target of [
      mainCol,
      pageHeader,
      captureCard,
      shortcutHintsBar,
      skipLink,
      sidebar,
      topbar,
    ]) {
      assert.equal(target.hasAttribute("inert"), true);
      assert.equal(target.getAttribute("aria-hidden"), "true");
    }
    assert.equal(
      liveRegion.hasAttribute("inert"),
      false,
      "live region global não deve ficar inert",
    );
    assert.equal(
      scrim.hasAttribute("inert"),
      false,
      "scrim de fundo deve permanecer clicável",
    );

    // 2. Com foco em botão não-editável dentro do modal, Ctrl+F, Ctrl+N e Ctrl+Z são bloqueados.
    const cancelBtn = inspector
      .find("BUTTON")
      .find((b) => b.textContent === "Cancelar");
    assert.ok(cancelBtn);
    cancelBtn.focus();
    assert.equal(document.activeElement, cancelBtn);

    assert.equal(
      dispatchDocKey({
        key: "f",
        code: "KeyF",
        ctrlKey: true,
        target: cancelBtn,
      }),
      false,
    );
    assert.equal(
      document.activeElement,
      cancelBtn,
      "Ctrl+F não deve mover foco para a busca",
    );
    assert.notEqual(document.activeElement, searchInput);

    assert.equal(
      dispatchDocKey({
        key: "n",
        code: "KeyN",
        ctrlKey: true,
        target: cancelBtn,
      }),
      false,
    );
    assert.equal(
      document.activeElement,
      cancelBtn,
      "Ctrl+N não deve mover foco para a captura",
    );
    assert.notEqual(document.activeElement, captureInput);

    assert.equal(
      dispatchDocKey({
        key: "z",
        code: "KeyZ",
        ctrlKey: true,
        target: cancelBtn,
      }),
      false,
    );
    await flush();
    assert.equal(
      sent("tasks_undo_complete").length,
      0,
      "Ctrl+Z não deve desfazer tarefa em segundo plano com modal aberto",
    );

    // 3. Prioridade de Escape: fecha popover de agenda primeiro, depois o modal.
    const calendarBtn = inspector.find(".tasks-picker-btn")[0];
    assert.ok(calendarBtn);
    calendarBtn.fire("click");
    assert.ok(
      inspector.querySelector(".tasks-calendar-popover"),
      "popover de calendário aberto",
    );

    inspector.fire("keydown", { key: "Escape" });
    assert.equal(
      inspector.querySelector(".tasks-calendar-popover"),
      null,
      "1º Escape fecha apenas o popover de agenda",
    );
    assert.equal(
      inspector.hidden,
      false,
      "inspetor modal permanece aberto após fechar popover",
    );

    inspector.fire("keydown", { key: "Escape" });
    assert.equal(inspector.hidden, true, "2º Escape fecha o inspetor modal");
    for (const target of [
      mainCol,
      pageHeader,
      captureCard,
      skipLink,
      sidebar,
      topbar,
    ]) {
      assert.equal(target.hasAttribute("inert"), false);
      assert.equal(target.getAttribute("aria-hidden"), null);
    }
    assert.equal(shortcutHintsBar.hasAttribute("inert"), false);
    assert.equal(shortcutHintsBar.getAttribute("aria-hidden"), "true");

    // 4. Resize para viewport largo (>980px) limpa inert de todos os elementos e libera Ctrl+F/N/Z.
    container.find(".tasks-edit-btn")[0].fire("click");
    assert.equal(skipLink.hasAttribute("inert"), true);
    narrowMatches = false;
    for (const fn of [...mediaListeners]) fn({ matches: false });

    assert.equal(inspector.hidden, false);
    assert.equal(inspector.getAttribute("role"), null);
    assert.equal(inspector.getAttribute("aria-modal"), null);
    for (const target of [
      mainCol,
      pageHeader,
      captureCard,
      skipLink,
      sidebar,
      topbar,
    ]) {
      assert.equal(target.hasAttribute("inert"), false);
      assert.equal(target.getAttribute("aria-hidden"), null);
    }
    assert.equal(shortcutHintsBar.hasAttribute("inert"), false);

    // 5. Overlay externo [aria-modal="true"] bloqueia Ctrl+F, Ctrl+N e Ctrl+Z mesmo no desktop.
    externalOverlay.hidden = false;
    const wideCancelBtn = inspector
      .find("BUTTON")
      .find((b) => b.textContent === "Cancelar");
    wideCancelBtn.focus();

    assert.equal(
      dispatchDocKey({
        key: "f",
        code: "KeyF",
        ctrlKey: true,
        target: wideCancelBtn,
      }),
      false,
    );
    assert.equal(
      dispatchDocKey({
        key: "n",
        code: "KeyN",
        ctrlKey: true,
        target: wideCancelBtn,
      }),
      false,
    );
    assert.equal(
      dispatchDocKey({
        key: "z",
        code: "KeyZ",
        ctrlKey: true,
        target: wideCancelBtn,
      }),
      false,
    );
    await flush();
    assert.equal(sent("tasks_undo_complete").length, 0);
    assert.equal(document.activeElement, wideCancelBtn);

    // Fechando o overlay externo, Ctrl+F, Ctrl+N e Ctrl+Z voltam a funcionar no desktop.
    externalOverlay.hidden = true;
    assert.equal(
      dispatchDocKey({
        key: "f",
        code: "KeyF",
        ctrlKey: true,
        target: wideCancelBtn,
      }),
      true,
    );
    assert.equal(document.activeElement, searchInput);

    wideCancelBtn.focus();
    assert.equal(
      dispatchDocKey({
        key: "n",
        code: "KeyN",
        ctrlKey: true,
        target: wideCancelBtn,
      }),
      true,
    );
    assert.equal(document.activeElement, captureInput);

    wideCancelBtn.focus();
    assert.equal(
      dispatchDocKey({
        key: "z",
        code: "KeyZ",
        ctrlKey: true,
        target: wideCancelBtn,
      }),
      true,
    );
    await flush();
    await flush();
    assert.equal(sent("tasks_undo_complete").length, 1);
  } finally {
    window.matchMedia = prevMatchMedia;
    document.addEventListener = origDocAdd;
    document.removeEventListener = origDocRemove;
    document.body.childNodes = document.body.childNodes.filter(
      (n) => n !== shell && n !== liveRegion && n !== externalOverlay,
    );
  }
});

test("core/tasks: tabelas de agenda e formatadores preservam valores, ordem e rótulos do Hub e da Ilha", () => {
  assert.deepEqual(PRIORITY_ORDER, ["low", "normal", "high", "urgent"]);
  assert.deepEqual(
    PRIORITY_ORDER.map((p) => formatPriorityOptionLabel(p)),
    ["Baixa", "Normal", "Alta", "Urgente"],
  );
  assert.deepEqual(
    PRIORITY_ORDER.map((p) => formatPriorityOptionLabel(p, true)),
    [
      "Prioridade: Baixa",
      "Prioridade: Normal",
      "Prioridade: Alta",
      "Prioridade: Urgente",
    ],
  );

  assert.deepEqual(
    PRE_ALERT_OPTIONS.map((opt) => ({
      value: opt.value,
      minutes: opt.minutes,
      bare: formatPreAlertOptionLabel(opt),
      prefixed: formatPreAlertOptionLabel(opt, true),
    })),
    [
      {
        value: "0",
        minutes: 0,
        bare: "Na hora",
        prefixed: "Aviso: na hora",
      },
      {
        value: "5",
        minutes: 5,
        bare: "5 min antes",
        prefixed: "Aviso: 5 min antes",
      },
      {
        value: "20",
        minutes: 20,
        bare: "20 min antes",
        prefixed: "Aviso: 20 min antes",
      },
      {
        value: "60",
        minutes: 60,
        bare: "1 h antes",
        prefixed: "Aviso: 1 h antes",
      },
    ],
  );

  assert.deepEqual(RECURRENCE_OPTIONS, [
    { value: "", label: "Não repetir" },
    { value: "daily", label: "Diária" },
    { value: "weekly", label: "Semanal" },
    { value: "monthly", label: "Mensal" },
  ]);
});

test("core/tasks: isUnambiguousProposal e buildUnambiguousConfirmInput aplicam regras de confirmação", () => {
  assert.equal(
    isUnambiguousProposal({ date_state: "explicit", time_state: "explicit" }),
    true,
  );
  assert.equal(
    isUnambiguousProposal({
      date_state: "unspecified",
      time_state: "unspecified",
    }),
    true,
  );
  assert.equal(
    isUnambiguousProposal({ date_state: "ambiguous", time_state: "explicit" }),
    false,
  );
  assert.equal(
    isUnambiguousProposal({ date_state: "explicit", time_state: "ambiguous" }),
    false,
  );
  assert.equal(
    isUnambiguousProposal({
      date_state: "ambiguous",
      time_state: "ambiguous",
    }),
    false,
  );

  assert.deepEqual(
    buildUnambiguousConfirmInput(
      {
        title: "Pagar conta",
        date_state: "explicit",
        due_date: "2026-11-20",
        time_state: "explicit",
        due_time: "14:30",
        priority: "high",
      },
      5,
    ),
    {
      text: "Pagar conta",
      due_date: "2026-11-20",
      due_time: "14:30",
      alert_minutes: 5,
      priority: "high",
      recurrence: null,
    },
  );

  assert.deepEqual(
    buildUnambiguousConfirmInput(
      {
        title: "Sem prazo",
        date_state: "unspecified",
        due_date: "2026-11-20",
        time_state: "unspecified",
        due_time: "09:00",
        priority: undefined,
      },
      undefined,
    ),
    {
      text: "Sem prazo",
      due_date: null,
      due_time: null,
      alert_minutes: DEFAULT_SHORTCUT_SETTINGS.default_alert_minutes,
      priority: "normal",
      recurrence: null,
    },
  );

  assert.equal(
    buildUnambiguousConfirmInput(
      {
        title: "Na hora",
        date_state: "explicit",
        due_date: "2026-11-20",
        time_state: "unspecified",
        due_time: null,
        priority: "low",
      },
      0,
    ).alert_minutes,
    0,
  );
});

test("core/tasks: normalizeTaskError remove prefixo Error: sem alterar mensagens simples", () => {
  assert.equal(
    normalizeTaskError(new Error("Microfone indisponível")),
    "Microfone indisponível",
  );
  assert.equal(normalizeTaskError("Error:   sem permissão"), "sem permissão");
  assert.equal(normalizeTaskError("Falha direta"), "Falha direta");
});

test("core/tasks: runVoiceToggle guarda busy e preserva ordem de transições em sucesso e erro", async () => {
  const sampleProposal = {
    id: "v-1",
    title: "Revisar contrato",
    date_state: "unspecified",
    due_date: null,
    date_phrase: null,
    time_state: "unspecified",
    due_time: null,
    time_phrase: null,
    priority: "normal",
  };

  // 1. Guarda contra concorrência quando busy=true
  const busyEvents = [];
  await runVoiceToggle({
    busy: true,
    recording: false,
    voiceStart: async () => {
      busyEvents.push("voiceStart");
    },
    voiceStop: async () => sampleProposal,
    onRecordingChange: (v) => busyEvents.push(`recording:${v}`),
    onBusyChange: (v) => busyEvents.push(`busy:${v}`),
    onClearError: () => busyEvents.push("clearError"),
    onStarted: () => busyEvents.push("started"),
    onProposal: () => busyEvents.push("proposal"),
    onError: (msg) => busyEvents.push(`error:${msg}`),
    onSync: () => busyEvents.push("sync"),
  });
  assert.deepEqual(busyEvents, []);

  // 2. Iniciar gravação com sucesso
  const startOkEvents = [];
  await runVoiceToggle({
    busy: false,
    recording: false,
    voiceStart: async () => {
      startOkEvents.push("voiceStart");
    },
    voiceStop: async () => sampleProposal,
    onRecordingChange: (v) => startOkEvents.push(`recording:${v}`),
    onBusyChange: (v) => startOkEvents.push(`busy:${v}`),
    onClearError: () => startOkEvents.push("clearError"),
    onStarted: () => startOkEvents.push("started"),
    onProposal: () => startOkEvents.push("proposal"),
    onError: (msg) => startOkEvents.push(`error:${msg}`),
    onSync: () => startOkEvents.push("sync"),
  });
  assert.deepEqual(startOkEvents, [
    "clearError",
    "voiceStart",
    "recording:true",
    "started",
    "sync",
  ]);

  // 3. Falha ao iniciar gravação normaliza erro e sincroniza
  const startErrEvents = [];
  await runVoiceToggle({
    busy: false,
    recording: false,
    voiceStart: async () => {
      throw new Error("Sem microfone");
    },
    voiceStop: async () => sampleProposal,
    onRecordingChange: (v) => startErrEvents.push(`recording:${v}`),
    onBusyChange: (v) => startErrEvents.push(`busy:${v}`),
    onClearError: () => startErrEvents.push("clearError"),
    onStarted: () => startErrEvents.push("started"),
    onProposal: () => startErrEvents.push("proposal"),
    onError: (msg) => startErrEvents.push(`error:${msg}`),
    onSync: () => startErrEvents.push("sync"),
  });
  assert.deepEqual(startErrEvents, [
    "clearError",
    "error:Sem microfone",
    "sync",
  ]);

  // 4. Parar gravação com sucesso aguarda onProposal assíncrono antes de liberar busy
  const stopOkEvents = [];
  await runVoiceToggle({
    busy: false,
    recording: true,
    voiceStart: async () => {},
    voiceStop: async () => {
      stopOkEvents.push("voiceStop");
      return sampleProposal;
    },
    onRecordingChange: (v) => stopOkEvents.push(`recording:${v}`),
    onBusyChange: (v) => stopOkEvents.push(`busy:${v}`),
    onClearError: () => stopOkEvents.push("clearError"),
    onProposal: async (proposal) => {
      await Promise.resolve();
      stopOkEvents.push(`proposal:${proposal.id}`);
    },
    onError: (msg) => stopOkEvents.push(`error:${msg}`),
    onSync: () => stopOkEvents.push("sync"),
  });
  assert.deepEqual(stopOkEvents, [
    "clearError",
    "busy:true",
    "sync",
    "voiceStop",
    "recording:false",
    "proposal:v-1",
    "busy:false",
    "sync",
  ]);

  // 5. Falha ao parar gravação limpa recording e busy e reporta erro normalizado
  const stopErrEvents = [];
  await runVoiceToggle({
    busy: false,
    recording: true,
    voiceStart: async () => {},
    voiceStop: async () => {
      throw "Error: Transcrição vazia";
    },
    onRecordingChange: (v) => stopErrEvents.push(`recording:${v}`),
    onBusyChange: (v) => stopErrEvents.push(`busy:${v}`),
    onClearError: () => stopErrEvents.push("clearError"),
    onProposal: () => stopErrEvents.push("proposal"),
    onError: (msg) => stopErrEvents.push(`error:${msg}`),
    onSync: () => stopErrEvents.push("sync"),
  });
  assert.deepEqual(stopErrEvents, [
    "clearError",
    "busy:true",
    "sync",
    "recording:false",
    "error:Transcrição vazia",
    "busy:false",
    "sync",
  ]);
});

test("tasksPage: exibe aviso de atalhos bloqueados quando pareado e oculta quando não pareado ou desbloqueado", async () => {
  const warningText =
    "Para sincronizar os atalhos do Todo, configure exatamente 3 horários distintos (00:00–23:59).";

  // 1. Pareado + bloqueado -> mostra aviso no banner de sync.
  const pairedBlocked = await openTasksPage(
    makeSnapshot({
      sync: makeSync({ paired: true, state: "synced" }),
      shortcuts_sync: { blocked: true, warning: warningText },
    }),
  );
  const noticePairedBlocked = pairedBlocked.querySelector(".tasks-sync-notice");
  assert.ok(
    noticePairedBlocked,
    "deve exibir tasks-sync-notice quando pareado e bloqueado",
  );
  assert.ok(
    noticePairedBlocked.textContent.includes(warningText),
    "deve conter o texto BLOCKED_SHORTCUTS_WARNING",
  );
  pageCtx?.cleanup?.();

  // 2. Não pareado + bloqueado -> não exibe aviso de sync.
  const unpairedBlocked = await openTasksPage(
    makeSnapshot({
      sync: makeSync({ paired: false, state: "local_only" }),
      shortcuts_sync: { blocked: true, warning: warningText },
    }),
  );
  assert.equal(
    unpairedBlocked.querySelector(".tasks-sync-notice"),
    null,
    "não deve exibir aviso de sync quando não pareado",
  );
  pageCtx?.cleanup?.();

  // 3. Pareado + desbloqueado -> não exibe aviso.
  const pairedUnblocked = await openTasksPage(
    makeSnapshot({
      sync: makeSync({ paired: true, state: "synced" }),
      shortcuts_sync: { blocked: false, warning: null },
    }),
  );
  assert.equal(
    pairedUnblocked.querySelector(".tasks-sync-notice"),
    null,
    "não deve exibir aviso quando shortcuts_sync.blocked é false",
  );
  pageCtx?.cleanup?.();
});
