// Testes da agregação unificada de atenção (core/attention.ts),
// centro contextual compacto (+N, GitHub, agentes, roteamento Painel Grande)
// e cabeçalho simplificado com menu Mais (views/views.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { setupDom } from "./helpers.mjs";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT" },
});
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ ??= { unregisterListener() {} };

const initialDom = setupDom();
window.__TAURI_INTERNALS__.metadata ??= {
  currentWindow: { label: "main" },
  currentWebview: { label: "main" },
};

const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");

const { collectAttentionFromState, summarizeAttention, summarizeGitHubPulse } =
  await import("../src/core/attention.ts");
const { compactCenter, formatMochiRunStatus } = await import(
  "../src/core/compact.ts"
);
const { State } = await import("../src/core/state.ts");
const { MAIL_ID } = await import("../src/core/mail.ts");
const { WHATSAPP_ID, WhatsApp } = await import("../src/core/whatsapp.ts");
const { buildHeader } = await import("../src/views/views.ts");
const { Island } = await import("../src/island/island.ts");

function makePulse(overrides = {}) {
  return {
    login: "dev",
    myPRs: [],
    toReview: [],
    mainCI: [],
    fetchedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeTodo(overrides = {}) {
  return {
    id: "t-1",
    text: "Revisar proposta",
    done: false,
    due_date: "2026-11-15",
    due_time: "13:00",
    created_at: "2026-11-15T08:00:00Z",
    updated_at: "2026-11-15T08:00:00Z",
    deleted_at: null,
    snoozed_until: null,
    ...overrides,
  };
}

function makeHeaderActions(overrides = {}) {
  return {
    setView: () => {},
    cancelDrop: () => {},
    draftDroppedFile: async () => {},
    collapse: () => {},
    foldApproval: () => {},
    setFocus: () => {},
    openTerminal: () => {},
    openTarget: () => {},
    openUrl: () => {},
    decide: () => {},
    answer: () => {},
    answerInTerminal: () => {},
    toggleSound: () => {},
    setVolume: () => {},
    setAutoClose: () => {},
    openSettingsWindow: () => {},
    blip: () => {},
    chooseOutfit: () => {},
    previewOutfit: () => {},
    keyboard: () => {},
    holdOpen: () => {},
    launched: () => {},
    closePainel: () => {},
    togglePainel: () => {},
    toggleCompanionMenu: () => {},
    showCardFor: () => {},
    openChat: () => {},
    openPainelAt: () => {},
    ...overrides,
  };
}

test("summarizeAttention agrega todas as fontes e gera resumo acessível por categoria", () => {
  const empty = summarizeAttention({
    pendingApproval: false,
    approvalQueueCount: 0,
    overdueTaskCount: 0,
    whatsappUnread: 0,
    mailUnread: 0,
    githubPulse: null,
    workingAgents: [],
  });
  assert.equal(empty.total, 0);
  assert.equal(empty.activeCategories, 0);
  assert.equal(empty.ariaSummary, "Abrir Meu Dia");

  const combined = summarizeAttention({
    pendingApproval: true,
    approvalQueueCount: 1,
    overdueTaskCount: 0,
    whatsappUnread: 6,
    mailUnread: 2,
    githubPulse: makePulse({
      myPRs: [
        {
          id: "org/lumen#42",
          title: "Fix",
          url: "https://github.com/org/lumen/pull/42",
          repo: "org/lumen",
          number: 42,
          isDraft: false,
          ci: "failure",
          review: "pending",
          headSha: null,
        },
      ],
      toReview: [
        {
          id: "org/lumen#43",
          title: "Review",
          url: "https://github.com/org/lumen/pull/43",
          repo: "org/lumen",
          number: 43,
          isDraft: false,
          ci: "success",
          review: "pending",
          headSha: null,
        },
      ],
    }),
    workingAgents: [{ id: "agent_codex", name: "Codex" }],
  });

  assert.equal(combined.approvals, 2);
  assert.equal(combined.overdueTasks, 0);
  assert.equal(combined.whatsappUnread, 6);
  assert.equal(combined.mailUnread, 2);
  assert.equal(combined.githubFailing, 1);
  assert.equal(combined.githubReviews, 1);
  assert.equal(combined.githubCount, 2);
  assert.equal(combined.workingAgents, 1);
  assert.equal(combined.total, 13);
  assert.equal(combined.activeCategories, 5);
  assert.equal(combined.github?.firstFailingLabel, "lumen#42");
  assert.match(combined.ariaSummary, /13 pendências/);
  assert.match(combined.ariaSummary, /2 aprovações/);
  assert.match(combined.ariaSummary, /6 no WhatsApp/);
  assert.match(combined.ariaSummary, /2 e-mails/);
  assert.match(combined.ariaSummary, /2 no GitHub/);
  assert.match(combined.ariaSummary, /1 agente ativo/);
});

test("collectAttentionFromState lê State, WhatsApp.view, e-mail efetivo, GitHub e agentes working", () => {
  const prevOs = State.os;
  const prevTasks = State.tasks;
  const prevIntegrations = State.integrations;
  const prevActive = [...State.settings.activeIntegrations];
  const prevPending = State.pendingApproval;
  const prevQueue = [...State.approvalQueue];
  const prevOverdue = State.overdueTaskCount;
  const prevDismissed = State.mailUnreadDismissedAt;
  const prevWa = { ...WhatsApp.view, link: { ...WhatsApp.view.link } };

  try {
    State.os = "windows";
    State.pendingApproval = null;
    State.approvalQueue = [];
    State.overdueTaskCount = 0;
    State.mailUnreadDismissedAt = 10;
    State.settings.activeIntegrations = [
      WHATSAPP_ID,
      MAIL_ID,
      "integration_github",
    ];
    State.tasks = [
      {
        id: WHATSAPP_ID,
        name: "WhatsApp",
        color: "#22C55E",
        state: "idle",
        stepIndex: 0,
        steps: [],
        source: "agent",
        isIntegration: true,
      },
      {
        id: MAIL_ID,
        name: "E-mail",
        color: "#E99A3D",
        state: "idle",
        stepIndex: 0,
        steps: [],
        source: "agent",
        isIntegration: true,
      },
      {
        id: "agent_codex",
        name: "Codex",
        color: "#E99A3D",
        state: "working",
        stepIndex: 0,
        steps: [],
        source: "agent",
        isIntegration: false,
      },
      {
        id: "agent_idle",
        name: "Idle",
        color: "#E99A3D",
        state: "idle",
        stepIndex: 0,
        steps: [],
        source: "agent",
        isIntegration: false,
      },
      {
        id: "integration_fake_working",
        name: "Fake",
        color: "#E99A3D",
        state: "working",
        stepIndex: 0,
        steps: [],
        source: "agent",
        isIntegration: true,
      },
    ];
    WhatsApp.view.on = true;
    WhatsApp.view.link = { state: "connected", reason: "" };
    WhatsApp.view.unread = 4;
    State.integrations = {
      [MAIL_ID]: { configured: true, error: null, data: { unread: 13 } },
      integration_github: {
        configured: true,
        error: null,
        data: {
          pulse: makePulse({
            mainCI: [
              {
                repo: "org/app",
                url: "https://github.com/org/app",
                branch: "main",
                ci: "failure",
                headSha: null,
              },
            ],
          }),
        },
      },
    };

    const summary = collectAttentionFromState();
    assert.equal(summary.overdueTasks, 0);
    assert.equal(summary.whatsappUnread, 4);
    assert.equal(summary.mailUnread, 3);
    assert.equal(summary.githubFailing, 1);
    assert.equal(summary.workingAgents, 1);
    assert.equal(summary.total, 9);
  } finally {
    State.os = prevOs;
    State.tasks = prevTasks;
    State.integrations = prevIntegrations;
    State.settings.activeIntegrations = prevActive;
    State.pendingApproval = prevPending;
    State.approvalQueue = prevQueue;
    State.overdueTaskCount = prevOverdue;
    State.mailUnreadDismissedAt = prevDismissed;
    WhatsApp.view.on = prevWa.on;
    WhatsApp.view.link = prevWa.link;
    WhatsApp.view.unread = prevWa.unread;
  }
});

test("compactCenter inclui GitHub CI/revisões, agentes working, extraCount e roteamento PainelArea", () => {
  const now = new Date(2026, 10, 15, 14, 0, 0);
  const base = {
    now,
    pendingApproval: null,
    notice: null,
    whatsapp: null,
    mailUnread: 0,
    github: null,
    workingAgents: [],
    todos: [],
    music: null,
  };

  // Agente working sozinho aparece sem +N e roteia para agentes
  const onlyAgent = compactCenter({
    ...base,
    workingAgents: [{ id: "agent_codex", name: "Codex" }],
  });
  assert.equal(onlyAgent?.kind, "agent");
  assert.equal(onlyAgent?.text, "Codex · trabalhando");
  assert.equal(onlyAgent?.extraCount, 0);
  assert.deepEqual(onlyAgent?.action, { kind: "painel", area: "agentes" });

  // GitHub CI falhando fica acima de agente working e mostra +1
  const ghFailAndAgent = compactCenter({
    ...base,
    github: summarizeGitHubPulse(
      makePulse({
        myPRs: [
          {
            id: "org/lumen#7",
            title: "CI",
            url: "https://github.com/org/lumen/pull/7",
            repo: "org/lumen",
            number: 7,
            isDraft: false,
            ci: "failure",
            review: "pending",
            headSha: null,
          },
        ],
      }),
    ),
    workingAgents: [{ id: "agent_codex", name: "Codex" }],
  });
  assert.equal(ghFailAndAgent?.kind, "github");
  assert.equal(ghFailAndAgent?.urgent, true);
  assert.equal(ghFailAndAgent?.text, "GitHub · CI falhando (lumen#7)");
  assert.equal(ghFailAndAgent?.extraCount, 1);
  assert.deepEqual(ghFailAndAgent?.action, { kind: "painel", area: "github" });

  // GitHub revisão quando não há CI falhando
  const ghReview = compactCenter({
    ...base,
    github: { failingCount: 0, reviewCount: 2 },
  });
  assert.equal(ghReview?.kind, "github");
  assert.equal(ghReview?.urgent, false);
  assert.equal(ghReview?.text, "GitHub · 2 revisões");
  assert.equal(ghReview?.extraCount, 0);
  assert.deepEqual(ghReview?.action, { kind: "painel", area: "github" });

  // WhatsApp + E-mail + GitHub + Agente mostra WhatsApp como principal com extraCount = 6
  const multi = compactCenter({
    ...base,
    whatsapp: { unread: 6, conversations: [] },
    mailUnread: 3,
    github: { failingCount: 1, reviewCount: 1 },
    workingAgents: [{ id: "agent_codex", name: "Codex" }],
  });
  assert.equal(multi?.kind, "whatsapp");
  assert.equal(multi?.text, "WhatsApp · 6 novas");
  assert.equal(multi?.extraCount, 6);
  assert.deepEqual(multi?.action, { kind: "painel", area: "whatsapp" });

  // E-mail sozinho roteia para email e extraCount = 0
  const onlyMail = compactCenter({ ...base, mailUnread: 2 });
  assert.equal(onlyMail?.kind, "mail");
  assert.equal(onlyMail?.extraCount, 0);
  assert.deepEqual(onlyMail?.action, { kind: "painel", area: "email" });

  // Tarefa atrasada + WhatsApp mostra extraCount das demais pendências
  const lateAndWa = compactCenter({
    ...base,
    todos: [makeTodo({ id: "t-late", due_time: "13:00", text: "Pagar guia" })],
    whatsapp: { unread: 2, conversations: [] },
  });
  assert.equal(lateAndWa?.kind, "task");
  assert.equal(lateAndWa?.extraCount, 2);
});

test("compactCenter exibe status do próprio Lumen com prioridade, rótulos pt-BR e extraCount", () => {
  const now = new Date(2026, 10, 15, 14, 0, 0);
  const base = {
    now,
    pendingApproval: null,
    notice: null,
    mochiRunState: null,
    whatsapp: null,
    mailUnread: 0,
    github: null,
    workingAgents: [],
    todos: [],
    music: null,
  };

  // Fases inativas (done, failed, null) são ignoradas pelo compactCenter
  assert.equal(formatMochiRunStatus(null), null);
  assert.equal(formatMochiRunStatus({ state: "done" }), null);
  assert.equal(formatMochiRunStatus({ state: "failed", detail: "erro" }), null);
  assert.equal(compactCenter({ ...base, mochiRunState: null }), null);
  assert.equal(
    compactCenter({ ...base, mochiRunState: { state: "done" } }),
    null,
  );
  assert.equal(
    compactCenter({
      ...base,
      mochiRunState: { state: "failed", detail: "timeout" },
    }),
    null,
  );

  // Fase thinking abre o chat e usa acento cobre-âmbar
  const thinking = compactCenter({
    ...base,
    mochiRunState: { state: "thinking" },
  });
  assert.equal(thinking?.kind, "lumen");
  assert.equal(thinking?.text, "Lumen · pensando…");
  assert.equal(thinking?.dot, "#E99A3D");
  assert.equal(thinking?.urgent, false);
  assert.equal(thinking?.extraCount, 0);
  assert.deepEqual(thinking?.action, { kind: "view", view: "prompt" });

  // Fase awaiting_click (sem pendingApproval) marca urgente e roteia para aprovação
  const awaiting = compactCenter({
    ...base,
    mochiRunState: { state: "awaiting_click", tool: "agir_na_tela" },
  });
  assert.equal(awaiting?.kind, "lumen");
  assert.equal(awaiting?.text, "Lumen · esperando seu clique");
  assert.equal(awaiting?.dot, "#E99A3D");
  assert.equal(awaiting?.urgent, true);
  assert.deepEqual(awaiting?.action, { kind: "approval" });

  // Fase executing com ferramentas conhecidas e desconhecidas
  const readingMail = compactCenter({
    ...base,
    mochiRunState: { state: "executing", tool: "ler_emails" },
    mailUnread: 2,
  });
  assert.equal(readingMail?.kind, "lumen");
  assert.equal(readingMail?.text, "Lumen · lendo e-mails");
  assert.equal(readingMail?.dot, "#E99A3D");
  assert.equal(readingMail?.urgent, false);
  assert.equal(readingMail?.extraCount, 2);
  assert.deepEqual(readingMail?.action, { kind: "view", view: "prompt" });

  assert.equal(
    formatMochiRunStatus({ state: "executing", tool: "ler_tela" }),
    "Lumen · lendo a tela",
  );
  assert.equal(
    formatMochiRunStatus({ state: "executing", tool: "tarefas_buscar" }),
    "Lumen · buscando tarefas",
  );
  assert.equal(
    formatMochiRunStatus({ state: "executing", tool: "ferramenta_custom" }),
    "Lumen · executando (ferramenta_custom)",
  );
  assert.equal(
    formatMochiRunStatus({ state: "executing", tool: "  " }),
    "Lumen · executando…",
  );

  // Prioridade: pendingApproval vence awaiting_click
  const approvalWins = compactCenter({
    ...base,
    pendingApproval: { pillName: "Lumen", agent: "mochi" },
    mochiRunState: { state: "awaiting_click", tool: "agir_na_tela" },
  });
  assert.equal(approvalWins?.kind, "approval");
  assert.deepEqual(approvalWins?.action, { kind: "approval" });

  // Prioridade: notice ativo vence mochiRunState
  const noticeWins = compactCenter({
    ...base,
    notice: {
      text: "Plano Claude 90%",
      color: "#E99A3D",
      expiresAt: now.getTime() + 60_000,
    },
    mochiRunState: { state: "thinking" },
  });
  assert.equal(noticeWins?.kind, "notice");

  // Prioridade: mochiRunState vence e-mails não lidos e agentes externos, preservando extraCount
  const lumenBeatsMailAndAgents = compactCenter({
    ...base,
    mochiRunState: { state: "executing", tool: "ler_pagina" },
    mailUnread: 2,
    workingAgents: [{ id: "agent_codex", name: "Codex" }],
  });
  assert.equal(lumenBeatsMailAndAgents?.kind, "lumen");
  assert.equal(lumenBeatsMailAndAgents?.text, "Lumen · lendo página");
  assert.equal(lumenBeatsMailAndAgents?.extraCount, 3);
});

test("buildHeader atualiza selo Meu Dia com todas as pendências mesmo com 0 tarefas atrasadas e abre menu Mais por teclado", () => {
  const prevTasks = State.tasks;
  const prevOverdue = State.overdueTaskCount;
  const prevPending = State.pendingApproval;
  const prevQueue = [...State.approvalQueue];
  const prevSound = State.settings.soundEnabled;

  try {
    State.overdueTaskCount = 0;
    State.pendingApproval = null;
    State.approvalQueue = [];
    State.settings.soundEnabled = true;
    State.tasks = [
      {
        id: "agent_codex",
        name: "Codex",
        color: "#E99A3D",
        state: "working",
        stepIndex: 0,
        steps: [],
        source: "agent",
        isIntegration: false,
      },
    ];

    const views = [];
    const hubs = [];
    let soundToggles = 0;
    const header = buildHeader(
      makeHeaderActions({
        setView: (v) => views.push(v),
        openSettingsWindow: (p) => hubs.push(p),
        toggleSound: () => {
          soundToggles++;
          State.settings.soundEnabled = !State.settings.soundEnabled;
        },
      }),
    );

    header.sync();
    const badge = header.el.querySelector(".header-meu-dia-badge");
    const meuDiaBtn = header.el.querySelector(".header-meu-dia");
    assert.equal(badge.style.display, "");
    assert.equal(badge.textContent, "1");
    assert.match(meuDiaBtn.getAttribute("aria-label"), /1 agente ativo/);

    // Apenas 4 abas + Meu Dia + Mais (+ Fechar opcional) no cabeçalho principal
    assert.equal(header.el.find(".tab").length, 4);
    const maisBtn = header.el.querySelector("#header-mais-btn");
    assert.ok(maisBtn);
    assert.equal(header.menuEl.hidden, true);

    // Abertura e navegação por teclado no menu Mais
    maisBtn.fire("click", { stopPropagation() {} });
    assert.equal(header.menuEl.hidden, false);
    assert.equal(maisBtn.getAttribute("aria-expanded"), "true");

    const items = header.menuEl.querySelectorAll('[role="menuitem"]');
    assert.ok(items.length >= 9);
    assert.equal(document.activeElement, items[0]);

    header.menuEl.fire("keydown", { key: "ArrowDown" });
    assert.equal(document.activeElement, items[1]);

    header.menuEl.fire("keydown", { key: "Escape" });
    assert.equal(header.menuEl.hidden, true);
    assert.equal(maisBtn.getAttribute("aria-expanded"), "false");

    // Ações secundárias acessíveis
    header.menuEl
      .querySelector('[data-mais-action="upload"]')
      .fire("click", { stopPropagation() {} });
    header.menuEl
      .querySelector('[data-mais-action="launch"]')
      .fire("click", { stopPropagation() {} });
    header.menuEl
      .querySelector('[data-mais-action="settings"]')
      .fire("click", { stopPropagation() {} });
    header.menuEl
      .querySelector('[data-mais-action="sound"]')
      .fire("click", { stopPropagation() {} });
    header.sync();

    assert.deepEqual(views, ["upload", "launch"]);
    assert.deepEqual(hubs, ["general"]);
    assert.equal(soundToggles, 1);
    assert.match(
      header.menuEl.querySelector('[data-mais-action="sound"]').textContent,
      /Ativar som/,
    );
  } finally {
    State.tasks = prevTasks;
    State.overdueTaskCount = prevOverdue;
    State.pendingApproval = prevPending;
    State.approvalQueue = prevQueue;
    State.settings.soundEnabled = prevSound;
  }
});

test("Island exibe contador +N no modo compacto e roteia cliques para whatsapp, email, github, agentes e dia", async ({
  mock,
}) => {
  const root = initialDom.root();
  const prevRaf = globalThis.requestAnimationFrame;
  const prevTasks = State.tasks;
  const prevIntegrations = State.integrations;
  const prevActive = [...State.settings.activeIntegrations];
  globalThis.requestAnimationFrame = () => 1;
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let island;
  try {
    State.settings.activeIntegrations = ["integration_github"];
    State.tasks = [
      {
        id: "agent_codex",
        name: "Codex",
        color: "#E99A3D",
        state: "working",
        stepIndex: 0,
        steps: [],
        source: "agent",
        isIntegration: false,
      },
    ];
    State.integrations = {
      integration_github: {
        configured: true,
        error: null,
        data: {
          pulse: makePulse({
            myPRs: [
              {
                id: "org/lumen#9",
                title: "CI fail",
                url: "https://github.com/org/lumen/pull/9",
                repo: "org/lumen",
                number: 9,
                isDraft: false,
                ci: "failure",
                review: "pending",
                headSha: null,
              },
            ],
          }),
        },
      },
    };
    State.mode = "compact";
    State.view = "overview";
    island = new Island(root);
    island.syncDom();

    const center = root.querySelector("#compact-center");
    const extra = center.querySelector(".compact-center-extra");
    assert.ok(center);
    assert.ok(extra);
    assert.match(center.textContent, /GitHub · CI falhando \(lumen#9\)/);
    assert.equal(extra.style.display, "");
    assert.equal(extra.textContent, "+1");

    const opened = [];
    island.openPainelAt = async (area) => {
      opened.push(area);
    };

    // Clique em GitHub abre aba github
    center.fire("click");
    assert.deepEqual(opened, ["github"]);

    // Roteamento direto para cada área
    for (const action of [
      { kind: "painel", area: "whatsapp" },
      { kind: "painel", area: "email" },
      { kind: "painel", area: "agentes" },
      { kind: "task", taskId: "todo-1" },
    ]) {
      island.compactCenterAction = action;
      island.activateCompactCenter();
    }
    assert.deepEqual(opened, ["github", "whatsapp", "email", "agentes", "dia"]);
  } finally {
    island?.fsm.cancelTimers();
    mock.timers.reset();
    globalThis.requestAnimationFrame = prevRaf;
    State.tasks = prevTasks;
    State.integrations = prevIntegrations;
    State.settings.activeIntegrations = prevActive;
  }
});

test("Island exibe chip ativo do Lumen no centro compacto e abre chat ao clicar", async ({
  mock,
}) => {
  const root = initialDom.root();
  const prevRaf = globalThis.requestAnimationFrame;
  const prevTasks = State.tasks;
  const prevRun = State.mochiRunState;
  const prevOverride = State.stateOverride;
  globalThis.requestAnimationFrame = () => 1;
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let island;
  try {
    State.tasks = [
      {
        id: "agent_codex",
        name: "Codex",
        color: "#E99A3D",
        state: "working",
        stepIndex: 0,
        steps: [],
        source: "agent",
        isIntegration: false,
      },
    ];
    State.mode = "compact";
    State.view = "overview";
    State.applyMochiRunState({ state: "executing", tool: "ler_emails" });

    island = new Island(root);
    island.syncDom();

    const center = root.querySelector("#compact-center");
    const extra = center.querySelector(".compact-center-extra");
    assert.ok(center.classList.contains("lumen-run"));
    assert.match(center.textContent, /Lumen · lendo e-mails/);
    assert.equal(extra.textContent, "+1");
    assert.equal(
      center.title,
      "Abrir chat · Lumen · lendo e-mails (+1 pendência)",
    );
    assert.equal(center.getAttribute("aria-label"), center.title);

    const expandedViews = [];
    island.expand = (view) => {
      expandedViews.push(view);
    };
    center.fire("click");
    assert.equal(expandedViews.at(-1), "prompt");

    // Quando o turno termina, o chip lumen-run desaparece e volta para o agente externo
    State.applyMochiRunState({ state: "done" });
    island.syncDom();
    assert.equal(center.classList.contains("lumen-run"), false);
    assert.match(center.textContent, /Codex · trabalhando/);
  } finally {
    island?.fsm.cancelTimers();
    mock.timers.reset();
    globalThis.requestAnimationFrame = prevRaf;
    State.tasks = prevTasks;
    State.mochiRunState = prevRun;
    State.stateOverride = prevOverride;
  }
});
