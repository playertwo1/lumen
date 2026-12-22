// Testes para contadores na barra lateral, sessões em Agentes e estado preservado no Hub.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { settle } from "./helpers.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) {
      return {
        url: new URL(specifier, context.parentURL).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) {
      return { format: "module", source: "", shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const dom = installFakeDom();
document.visibilityState = "hidden";
document.addEventListener = () => {};
document.removeEventListener = () => {};
document.documentElement = { dataset: {}, lang: "pt-BR" };
window.addEventListener = () => {};
window.removeEventListener = () => {};
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener: () => {},
};
Object.getPrototypeOf(dom.root()).prepend = function (...nodes) {
  for (const node of nodes) node.parentNode = this;
  this.childNodes.unshift(...nodes);
};

const { LUMEN_WINDOWS, setLanguage, t } = await import("../src/i18n/i18n.ts");
const notesTitle = () => (LUMEN_WINDOWS ? "Anotador" : t("Notetaker"));
const { computeSidebarCounts, groupCounterTotal } = await import(
  "../src/hub/counters.ts"
);
const { startHub } = await import("../src/hub/shell.ts");
const { agentSessionsSection, projectTitle } = await import(
  "../src/settings/agents.ts"
);
const { kanbanPage } = await import("../src/hub/pages/kanban.ts");
const { tasksPage } = await import("../src/hub/pages/tasks.ts");
const { notesPage } = await import("../src/hub/pages/notes.ts");

function makeKanbanCard(overrides = {}) {
  return {
    id: "card-1",
    kind: "conversa",
    column: "precisa",
    title: "Maria Silva",
    group: false,
    summary: "Perguntou sobre o prazo do projeto Lumen",
    summaryParts: [],
    sources: [],
    draft: "Oi Maria, envio hoje à tarde.",
    draftExpiresAt: null,
    receipt: null,
    lastTs: Date.UTC(2026, 11, 14, 10, 0),
    status: "ready",
    moveToken: "tok-1",
    mail: null,
    ...overrides,
  };
}

function makeTask(overrides = {}) {
  return {
    id: "task-1",
    text: "Ligar pro contador",
    due: "Hoje",
    due_date: "2026-12-14",
    due_time: "09:00",
    time_zone: "America/Sao_Paulo",
    alert_minutes: 0,
    priority: "normal",
    subtasks: [],
    recurrence: null,
    series_id: null,
    done: false,
    created_at: "2026-12-14T08:00:00Z",
    done_at: null,
    snoozed_until: null,
    version: 1,
    ...overrides,
  };
}

function makeTasksSnapshot(items) {
  return {
    items,
    shortcuts: {
      enabled_date_shortcuts: ["today", "tomorrow"],
      time_shortcuts_minutes: [540, 840],
    },
    windows_notifications_available: false,
    voice_ready: false,
    recording: false,
    quarantined_file: null,
    sync: {
      state: "local_only",
      paired: false,
      device_id: "",
      pending_outbox: 0,
      pending_peer: null,
      last_synced_at: null,
      last_error: null,
      quarantined_count: 0,
      poison_count: 0,
      revoked: false,
      conflicts: [],
      unsynced_item_ids: [],
    },
  };
}

const baseInvoke = internals.invoke;

beforeEach(() => {
  setLanguage("pt-BR");
  calls.length = 0;
  internals.invoke = baseInvoke;
});

test("computeSidebarCounts agrega pendências e omite contadores zerados", () => {
  const counts = computeSidebarCounts({
    todayIso: "2026-12-14",
    board: {
      available: true,
      brain: "ok",
      cards: [
        makeKanbanCard({ id: "c1", column: "precisa" }),
        makeKanbanCard({
          id: "s1",
          kind: "sessao",
          column: "afazer",
          title: "Claude Code · lumen",
        }),
        makeKanbanCard({ id: "done-1", column: "feito" }),
      ],
    },
    avisos: {
      avisos: [
        {
          id: "av1",
          kind: "waiting",
          sub: "",
          atMs: 1,
          name: "Ana",
          text: "Aguardando",
          hasDraft: false,
          promiseId: "",
        },
      ],
      held: [],
      promises: [
        {
          id: "p1",
          name: "Ana",
          date: "2026-12-14",
          why: null,
          state: "open",
          said: "Envio hoje",
          context: [],
        },
        {
          id: "p2",
          name: "Beto",
          date: "2026-12-14",
          why: null,
          state: "done",
          said: "Feito",
          context: [],
        },
      ],
      chats: [],
      quietStart: 22,
      quietEnd: 8,
      isQuiet: false,
      autoPaused: false,
      defaultHours: 4,
      groupHours: 8,
      brain: "ok",
    },
    tasks: makeTasksSnapshot([
      makeTask({ id: "t1", due_date: "2026-12-13" }), // atrasada
      makeTask({ id: "t2", due_date: "2026-12-14" }), // hoje
      makeTask({ id: "t3", due_date: null, priority: "urgent" }), // urgente sem data
      makeTask({ id: "t4", due_date: "2026-12-20", priority: "normal" }), // futura normal (não entra)
      makeTask({ id: "t5", due_date: "2026-12-14", done: true }), // concluída (não entra)
    ]),
    mail: {
      settings: {
        autoSort: false,
        autoSortSince: null,
        banned: [],
        vip: [],
        rules: [],
      },
      journal: [],
      sent: [],
      today: { sorted: 0, junk: 0, important: 0 },
      windows: true,
      outlookOpen: false,
      classified: [
        {
          message: {
            entryId: "1",
            storeId: "s",
            account: "pessoal@example.com",
            senderName: "Fornecedor",
            address: "a@example.com",
            subject: "Fatura",
            date: 1,
            unread: true,
            flagged: false,
            local: "Entrada",
          },
          category: "conta",
          recommend: "ler",
          reason: "Fatura",
        },
        {
          message: {
            entryId: "2",
            storeId: "s",
            account: "pessoal@example.com",
            senderName: "Promo",
            address: "b@example.com",
            subject: "Oferta",
            date: 1,
            unread: false,
            flagged: false,
            local: "Entrada",
          },
          category: "promocao",
          recommend: "apagar",
          reason: "Promo",
        },
      ],
    },
  });

  assert.deepEqual(counts, {
    kanban: 2,
    avisos: 2,
    tasks: 3,
    mailOverview: 1,
    agents: 1,
  });
  assert.equal(
    groupCounterTotal(
      ["mailOverview", "mailRules", "mailBanned", "mailVIP"],
      counts,
    ),
    1,
  );
  assert.equal(groupCounterTotal(["general", "pills"], counts), 0);

  const emptyCounts = computeSidebarCounts({
    todayIso: "2026-12-14",
    board: { available: true, brain: "ok", cards: [] },
    tasks: makeTasksSnapshot([]),
  });
  assert.deepEqual(emptyCounts, {});
});

test("barra lateral exibe contadores tabulares em itens e grupos recolhidos e oculta ao zerar", async () => {
  let taskItems = [makeTask({ id: "t1", due_date: "2026-12-14" })];
  const boardCards = [
    makeKanbanCard({
      id: "s1",
      kind: "sessao",
      column: "afazer",
      title: "Claude Code · lumen",
    }),
    makeKanbanCard({
      id: "m1",
      kind: "email",
      column: "precisa",
      title: "Fatura",
      mail: { sender: "Fornecedor", subject: "Fatura" },
    }),
  ];

  internals.invoke = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "flow_status") {
      return {
        prefs: {
          enabled: true,
          key: "right_ctrl",
          keyCombo: [],
          edge: "bottom",
          pillOffset: 0.5,
          hidePill: false,
          mic: "",
          keepDays: 30,
          cleanup: false,
          cleanupEngine: "claude",
          defaultStyle: "natural",
          summaryEngine: "claude",
          openAtLaunch: true,
          voice: false,
          voiceOutput: "system",
          voiceGender: "female",
          voiceViaChat: false,
          muteOthers: true,
          oneTapHandsFree: false,
          speechModel: "parakeet",
          commandButtons: null,
          livePreview: false,
          cancelKey: "Escape",
          keepDictatedCopied: false,
        },
        models: {
          parakeet: { state: "ready" },
          downloadMb: 700,
          whisper: { state: "ready" },
          whisperMb: 1036,
        },
        keys: "ok",
        hasClaudeKey: false,
        mics: [],
        platform: "windows",
        autostarted: false,
      };
    }
    if (cmd === "hub_sidebar_counts") {
      return computeSidebarCounts({
        todayIso: args?.todayIso ?? "2026-12-14",
        board: { available: true, brain: "ok", cards: boardCards },
        tasks: makeTasksSnapshot(taskItems),
      });
    }
    if (cmd === "kanban_board") {
      return { available: true, brain: "ok", cards: boardCards };
    }
    if (cmd === "tasks_state") {
      return makeTasksSnapshot(taskItems);
    }
    if (cmd === "proativo_view") {
      return {
        avisos: [],
        held: [],
        promises: [],
        chats: [],
        quietStart: 22,
        quietEnd: 8,
        isQuiet: false,
        autoPaused: false,
        defaultHours: 4,
        groupHours: 8,
        brain: "ok",
      };
    }
    if (cmd === "mail_triage") return null;
    if (cmd === "agent_usage_read") return null;
    return baseInvoke(cmd, args);
  };

  const root = dom.root();
  await startHub(root, {
    version: "test",
    flowPages: {
      kanban: (container) => {
        container.append(document.createElement("div"));
      },
      tasks: (container) => {
        container.append(document.createElement("div"));
      },
    },
    renderNotch: async () => {},
  });
  await settle();

  const items = root.find(".hub-item");
  const countByLabel = new Map(
    items.map((btn) => {
      const label = btn.find("SPAN")[0].textContent;
      const badge = btn.find(".hub-count")[0];
      return [label, badge.hidden ? "" : badge.textContent];
    }),
  );
  assert.equal(countByLabel.get("Quadro de conversas"), "2");
  assert.equal(countByLabel.get("Tarefas"), "1");
  assert.equal(countByLabel.get("Avisos"), "");
  assert.equal(countByLabel.get(notesTitle()), "");

  // Grupos recolhidos (E-mail e Agentes e conexões) exibem o total do grupo.
  const groupCountByLabel = new Map(
    root.find(".hub-group").map((heading) => {
      const label = heading.find("SPAN")[0].textContent;
      const badge = heading.find(".hub-group-count")[0];
      return [label, badge.hidden ? "" : badge.textContent];
    }),
  );
  assert.equal(groupCountByLabel.get("E-mail"), "1");
  assert.equal(groupCountByLabel.get("Agentes e conexões"), "1");
  assert.equal(groupCountByLabel.get("Ilha"), "");

  // statusLine permanece dedicado ao ditado.
  const statusText = root.find(".hub-status-text")[0].textContent;
  assert.match(statusText, /Pronto|ditado|segure/i);

  // Resolver a tarefa e emitir tasks-changed zera e oculta o contador de Tarefas.
  taskItems = [makeTask({ id: "t1", due_date: "2026-12-14", done: true })];
  emit("tasks-changed", {});
  await settle();

  const tasksBtn = items.find(
    (btn) => btn.find("SPAN")[0].textContent === "Tarefas",
  );
  const tasksBadge = tasksBtn.find(".hub-count")[0];
  assert.equal(tasksBadge.hidden, true);
  assert.equal(tasksBadge.textContent, "");
});

test("agentSessionsSection lista sessões delegadas e recentes, aciona Retomar sessão e mostra estado vazio", async () => {
  const emptySection = agentSessionsSection({ delegated: [], history: [] });
  assert.equal(
    emptySection.find("H2")[0].textContent,
    "Sessões ativas e recentes",
  );
  assert.equal(emptySection.find(".agents-sessions-empty").length, 1);

  const delegatedCard = makeKanbanCard({
    id: "sess-1",
    kind: "sessao",
    column: "afazer",
    title: "Claude Code · lumen",
    summary: "Refatorando hub",
  });
  const historySession = {
    sessionId: "hist-42",
    date: "2026-12-14",
    project: "orbit-pj",
    agent: "codex",
    state: "active",
    lastActiveAt: "2026-12-14T11:30:00Z",
  };

  const section = agentSessionsSection({
    delegated: [delegatedCard],
    history: [historySession],
  });
  const rows = section.find(".agents-session-row");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].getAttribute("data-session-kind"), "delegated");
  assert.equal(rows[1].getAttribute("data-session-kind"), "history");

  const buttons = section.find(".agents-session-resume");
  assert.equal(buttons.length, 2);
  buttons[0].fire("click");
  await settle();
  assert.deepEqual(sent("kanban_open_session"), [{ id: "sess-1" }]);

  buttons[1].fire("click");
  await settle();
  assert.deepEqual(sent("open_session"), [
    { sessionId: "hist-42", path: "orbit-pj" },
  ]);
});

test("projectTitle troca só o nome de pasta criado pelo agente", () => {
  assert.equal(
    projectTitle("2026-12-22-verifique-os-testes-652e9c39"),
    "Verifique os testes",
  );
  assert.equal(projectTitle("2026-12-22-oi-b49328d3"), "Oi");
  assert.equal(projectTitle("orbit-pj"), "orbit-pj");
});

test("estado em memória e scrollTop são preservados ao alternar entre Quadro de conversas, Tarefas e Anotador", async () => {
  const sessionCard = makeKanbanCard({
    id: "s1",
    kind: "sessao",
    column: "afazer",
    title: "Claude Code · lumen",
    summary: "Refatorando hub",
  });
  const waCard = makeKanbanCard({
    id: "w1",
    kind: "conversa",
    column: "precisa",
    title: "Maria Silva",
    summary: "Prazo do projeto",
  });
  const tasksData = makeTasksSnapshot([
    makeTask({ id: "t1", text: "Ligar pro contador", due_date: "2026-12-14" }),
    makeTask({ id: "t2", text: "Revisar contrato", due_date: "2026-12-20" }),
  ]);
  const notesData = {
    notes: [
      {
        id: "n1",
        title: "Daily",
        start: 1000,
        startLocal: "14/12 09:00",
        status: "done",
        summary: "Alinhamento",
        keyPoints: [],
        todos: [],
        review: "none",
        origin: null,
        commentCount: 0,
      },
      {
        id: "n2",
        title: "Arquitetura Hub",
        start: 2000,
        startLocal: "14/12 10:00",
        status: "done",
        summary: "Contadores e estado",
        keyPoints: [],
        todos: [],
        review: "none",
        origin: null,
        commentCount: 0,
      },
    ],
    recording: null,
    working: [],
  };

  internals.invoke = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "flow_status") {
      return {
        prefs: {
          enabled: false,
          key: "right_ctrl",
          keyCombo: [],
          edge: "bottom",
          pillOffset: 0.5,
          hidePill: false,
          mic: "",
          keepDays: 30,
          cleanup: false,
          cleanupEngine: "claude",
          defaultStyle: "natural",
          summaryEngine: "claude",
          openAtLaunch: true,
          voice: false,
          voiceOutput: "system",
          voiceGender: "female",
          voiceViaChat: false,
          muteOthers: true,
          oneTapHandsFree: false,
          speechModel: "parakeet",
          commandButtons: null,
          livePreview: false,
          cancelKey: "Escape",
          keepDictatedCopied: false,
        },
        models: {
          parakeet: { state: "ready" },
          downloadMb: 700,
          whisper: { state: "ready" },
          whisperMb: 1036,
        },
        keys: "ok",
        hasClaudeKey: false,
        mics: [],
        platform: "windows",
        autostarted: false,
      };
    }
    if (cmd === "kanban_board") {
      return { available: true, brain: "ok", cards: [sessionCard, waCard] };
    }
    if (cmd === "kanban_mail_accounts") {
      return {
        accounts: ["pessoal@example.com"],
        personal: "pessoal@example.com",
        mailcraft: true,
        triaged: true,
      };
    }
    if (cmd === "kanban_mail_cleanup") {
      return { state: "ok", groups: [], undo: null };
    }
    if (cmd === "orbit_board") return null;
    if (cmd === "tasks_state") return tasksData;
    if (cmd === "notes_list") return notesData;
    if (cmd === "notes_get" || cmd === "note_get") {
      const found =
        notesData.notes.find((n) => n.id === args?.id) ?? notesData.notes[0];
      return {
        note: {
          ...found,
          lines: [],
          speakers: [],
          comments: [],
        },
        recording: null,
        working: [],
      };
    }
    if (cmd === "personas_state") {
      return {
        personas: [],
        settings: { enableCharacterComment: false, maxCommentCharacters: 15 },
      };
    }
    if (cmd === "notes_templates_list") return [];
    if (cmd === "flow_history") return [];
    if (cmd === "google_status") return null;
    if (cmd === "proativo_view") return null;
    if (cmd === "mail_triage") return null;
    if (cmd === "agent_usage_read") return null;
    return baseInvoke(cmd, args);
  };

  const root = dom.root();
  await startHub(root, {
    version: "test",
    flowPages: {
      kanban: kanbanPage,
      tasks: tasksPage,
      notes: notesPage,
    },
    renderNotch: async () => {},
  });
  await settle();

  const findNavBtn = (label) =>
    root
      .find(".hub-item")
      .find((btn) => btn.find("SPAN")[0].textContent === label);
  const scroll = root.find(".hub-scroll")[0];

  const waitMount = async () => {
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await settle();
  };

  try {
    // 1. Kanban: filtrar por Sessões, digitar "lumen", abrir gaveta E-mail e rolar.
    const sessaoBtn = root
      .find(".kb-filter-pill")
      .find((btn) => btn.getAttribute("data-filter") === "sessao");
    sessaoBtn.fire("click");
    const kbSearch = root.find(".kb-search")[0];
    kbSearch.value = "lumen";
    kbSearch.fire("input");
    const mailTrigger = root
      .find(".kb-tool-btn")
      .find((btn) => btn.getAttribute("data-drawer") === "mail");
    mailTrigger.fire("click");
    scroll.scrollTop = 240;

    // 2. Navegar para Tarefas, aplicar filtro Hoje e busca "contador".
    findNavBtn("Tarefas").fire("click");
    await waitMount();
    const tasksSearch = root.find(".tasks-search-input")[0];
    tasksSearch.value = "contador";
    tasksSearch.fire("input");
    const hojeBtn = root
      .find(".hub-segmented")[0]
      .find("BUTTON")
      .find((b) => b.textContent === "Hoje");
    hojeBtn.fire("click");
    scroll.scrollTop = 120;

    // 3. Navegar para Anotador, buscar "arquitetura" e manter seleção.
    findNavBtn(notesTitle()).fire("click");
    await waitMount();
    const notesSearch = root.find(".notes-search-input")[0];
    notesSearch.value = "arquitetura";
    notesSearch.fire("input");
    await waitMount();

    // 4. Voltar para Quadro de conversas e conferir restauração completa.
    findNavBtn("Quadro de conversas").fire("click");
    await waitMount();
    assert.equal(root.find(".kb-search")[0].value, "lumen");
    const restoredSessaoBtn = root
      .find(".kb-filter-pill")
      .find((btn) => btn.getAttribute("data-filter") === "sessao");
    assert.equal(restoredSessaoBtn.classList.contains("is-active"), true);
    assert.equal(root.find(".kb-mail")[0].hidden, false);
    assert.equal(scroll.scrollTop, 240);

    // 5. Voltar para Tarefas e conferir filtro, busca e scrollTop.
    findNavBtn("Tarefas").fire("click");
    await waitMount();
    assert.equal(root.find(".tasks-search-input")[0].value, "contador");
    const restoredHojeBtn = root
      .find(".hub-segmented")[0]
      .find("BUTTON")
      .find((b) => b.textContent === "Hoje");
    assert.equal(restoredHojeBtn.classList.contains("on"), true);
    assert.equal(scroll.scrollTop, 120);

    // 6. Voltar para Anotador e conferir busca preservada.
    findNavBtn(notesTitle()).fire("click");
    await waitMount();
    assert.equal(root.find(".notes-search-input")[0].value, "arquitetura");
  } finally {
    // Sair do Anotador para limpar o setInterval de gravação antes de encerrar o teste.
    findNavBtn("Quadro de conversas").fire("click");
    await waitMount();
  }
});

const COUNTER_CMDS = new Set([
  "hub_sidebar_counts",
  "kanban_board",
  "tasks_state",
  "proativo_view",
  "mail_triage",
  "agent_usage_read",
]);

function makeReadyFlowStatus() {
  return {
    prefs: {
      enabled: true,
      key: "right_ctrl",
      keyCombo: [],
      edge: "bottom",
      pillOffset: 0.5,
      hidePill: false,
      mic: "",
      keepDays: 30,
      cleanup: false,
      cleanupEngine: "claude",
      defaultStyle: "natural",
      summaryEngine: "claude",
      openAtLaunch: true,
      voice: false,
      voiceOutput: "system",
      voiceGender: "female",
      voiceViaChat: false,
      muteOthers: true,
      oneTapHandsFree: false,
      speechModel: "parakeet",
      commandButtons: null,
      livePreview: false,
      cancelKey: "Escape",
      keepDictatedCopied: false,
    },
    models: {
      parakeet: { state: "ready" },
      downloadMb: 700,
      whisper: { state: "ready" },
      whisperMb: 1036,
    },
    keys: "ok",
    hasClaudeKey: false,
    mics: [],
    platform: "windows",
    autostarted: false,
  };
}

test("o estado do ditado se corrige quando as opções terminam de carregar depois da janela", async () => {
  const ready = makeReadyFlowStatus();
  const early = { ...ready, prefs: { ...ready.prefs, enabled: false } };
  const mount = async (answers) => {
    internals.invoke = async (cmd, args) =>
      cmd === "flow_status"
        ? answers.length > 1
          ? answers.shift()
          : answers[0]
        : baseInvoke(cmd, args);
    const root = dom.root();
    await startHub(root, {
      version: "test",
      flowPages: {
        kanban: (container) => {
          container.append(document.createElement("div"));
        },
      },
      renderNotch: async () => {},
    });
    await settle();
    return () => root.find(".hub-status-text")[0].textContent;
  };

  // Carregou entre a primeira leitura e o começo da escuta: a segunda leitura acerta.
  const reread = await mount([early, ready]);
  assert.match(reread(), /Pronto/);

  // Carregou depois das duas leituras: o aviso do Rust acerta.
  const warned = await mount([early]);
  assert.doesNotMatch(warned(), /Pronto/);
  emit("flow-prefs", ready.prefs);
  await settle();
  assert.match(warned(), /Pronto/);
});

test("Hub oculto não chama IPC de contadores no mount nem em eventos de fundo e atualiza ao ficar visível", async () => {
  const invoked = [];
  let backendCounts = {
    kanban: 4,
    avisos: 2,
    tasks: 3,
    mailOverview: 5,
    agents: 1,
  };

  internals.invoke = async (cmd, args) => {
    invoked.push({ cmd, args });
    if (cmd === "hub_shown") return false;
    if (cmd === "flow_status") return makeReadyFlowStatus();
    if (cmd === "hub_sidebar_counts") return backendCounts;
    return baseInvoke(cmd, args);
  };

  const root = dom.root();
  await startHub(root, {
    version: "test",
    flowPages: {
      kanban: (container) => {
        container.append(document.createElement("div"));
      },
    },
    renderNotch: async () => {},
  });
  await settle();

  // Emitir todos os eventos de domínio com o Hub oculto.
  emit("tasks-changed", {});
  emit("whatsapp-pessoal", {});
  emit("proativo-changed", {});
  await settle();

  const hiddenCounterCalls = invoked.filter((c) => COUNTER_CMDS.has(c.cmd));
  assert.deepEqual(
    hiddenCounterCalls,
    [],
    "Hub oculto não pode chamar nenhum comando de contador",
  );

  // Ao abrir o Hub (`hub-visible: true`), chama `hub_sidebar_counts` uma única vez
  // e atualiza badges de itens e de grupos recolhidos.
  emit("hub-visible", true);
  await settle();

  const afterShowCalls = invoked.filter((c) => COUNTER_CMDS.has(c.cmd));
  assert.equal(afterShowCalls.length, 1);
  assert.equal(afterShowCalls[0].cmd, "hub_sidebar_counts");
  assert.match(afterShowCalls[0].args?.todayIso ?? "", /^\d{4}-\d{2}-\d{2}$/);

  const countByLabel = new Map(
    root.find(".hub-item").map((btn) => {
      const label = btn.find("SPAN")[0].textContent;
      const badge = btn.find(".hub-count")[0];
      return [label, badge.hidden ? "" : badge.textContent];
    }),
  );
  assert.equal(countByLabel.get("Quadro de conversas"), "4");
  assert.equal(countByLabel.get("Avisos"), "2");
  assert.equal(countByLabel.get("Tarefas"), "3");

  const groupCountByLabel = new Map(
    root.find(".hub-group").map((heading) => {
      const label = heading.find("SPAN")[0].textContent;
      const badge = heading.find(".hub-group-count")[0];
      return [label, badge.hidden ? "" : badge.textContent];
    }),
  );
  assert.equal(groupCountByLabel.get("E-mail"), "5");
  assert.equal(groupCountByLabel.get("Agentes e conexões"), "1");

  // Esconder novamente o Hub volta a bloquear chamadas em eventos de fundo.
  invoked.length = 0;
  backendCounts = { kanban: 9 };
  emit("hub-visible", false);
  emit("tasks-changed", {});
  await settle();

  assert.deepEqual(
    invoked.filter((c) => COUNTER_CMDS.has(c.cmd)),
    [],
  );
});

test("Hub visível usa hub_sidebar_counts sem chamar snapshots completos e coalesce rajadas de eventos", async () => {
  const invoked = [];
  let inFlight = 0;
  let maxConcurrent = 0;
  const resolvers = [];
  let callIndex = 0;

  internals.invoke = async (cmd, args) => {
    invoked.push({ cmd, args });
    if (cmd === "hub_shown") return true;
    if (cmd === "flow_status") return makeReadyFlowStatus();
    if (cmd === "hub_sidebar_counts") {
      const seq = ++callIndex;
      inFlight++;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      return await new Promise((resolve) => {
        resolvers.push(() => {
          inFlight--;
          resolve({ tasks: seq });
        });
      });
    }
    return baseInvoke(cmd, args);
  };

  const root = dom.root();
  const hub = await startHub(root, {
    version: "test",
    flowPages: {
      kanban: (container) => {
        container.append(document.createElement("div"));
      },
    },
    renderNotch: async () => {},
  });
  await settle();

  // Mount disparou exatamente 1 chamada em voo.
  assert.equal(resolvers.length, 1);
  resolvers.shift()();
  await settle();

  invoked.length = 0;

  // Rajada de 4 atualizações simultâneas com Hub visível:
  // no máximo 1 em voo e 1 atualização trailing (total 2 chamadas).
  void hub.refreshCounters();
  emit("tasks-changed", {});
  emit("whatsapp-pessoal", {});
  emit("proativo-changed", {});
  await settle();

  assert.equal(maxConcurrent, 1);
  assert.equal(resolvers.length, 1);
  resolvers.shift()();
  await settle();

  // Trailing refresh disparou exatamente mais uma vez.
  assert.equal(resolvers.length, 1);
  resolvers.shift()();
  await settle();
  assert.equal(resolvers.length, 0);

  const counterCalls = invoked.filter((c) => COUNTER_CMDS.has(c.cmd));
  assert.equal(counterCalls.length, 2);
  assert.ok(counterCalls.every((c) => c.cmd === "hub_sidebar_counts"));

  // Verifica que o badge final reflete a última resposta (seq = 3).
  const tasksBtn = root
    .find(".hub-item")
    .find((btn) => btn.find("SPAN")[0].textContent === "Tarefas");
  assert.equal(tasksBtn.find(".hub-count")[0].textContent, "3");
});
