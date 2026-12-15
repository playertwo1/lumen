// Testes do Notch Aberto (5ª aba icônica de Tarefas, captura rápida e pílulas)
// e do Notch Compacto (Modo 2A adaptativo + Centro Contextual dinâmico).

import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { setupDom } from "./helpers.mjs";
import { internals } from "./tauri.mjs";
import {
  compactCenter,
  countOverdueTodos,
  effectiveMailUnread,
  focusTargetLabel,
  resolveJumpTarget,
} from "../src/core/compact.ts";
import { PILL_CATALOG } from "../src/core/pills.ts";
import {
  COMPACT_W,
  NOTCH_H,
  botPosition,
  compactWidth,
} from "../src/core/layout.ts";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT" },
});
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ ??= { unregisterListener() {} };

const initialDom = setupDom();
const { State } = await import("../src/core/state.ts");
const { WhatsApp } = await import("../src/core/whatsapp.ts");
const { buildHeader, buildViews } = await import("../src/views/views.ts");
const { buildTaskCaptureView } = await import("../src/views/tasks.ts");
const { buildMailCard } = await import("../src/views/mail.ts");
const { renderIntegrationCard } = await import("../src/views/integrations.ts");
const { Island } = await import("../src/island/island.ts");
const { Spotify } = await import("../src/core/spotify.ts");

const defaultInvoke = internals.invoke;

function makeTodo(overrides = {}) {
  return {
    id: "todo-1",
    text: "Enviar relatório mensal",
    due: "",
    due_date: "2026-11-15",
    due_time: "15:00",
    time_zone: "America/Sao_Paulo",
    alert_minutes: 20,
    priority: "normal",
    subtasks: [],
    recurrence: null,
    series_id: null,
    done: false,
    created_at: "2026-11-15T10:00:00Z",
    done_at: null,
    snoozed_until: null,
    source: null,
    source_stale: false,
    version: 1,
    deleted_at: null,
    ...overrides,
  };
}

function resetRuntimeState() {
  State.tasks = [];
  State.focusId = "integration_claude";
  State.mode = "hidden";
  State.view = "overview";
  State.pendingApproval = null;
  State.mailUnreadDismissedAt = null;
  State.overdueTaskCount = 0;
  State.lastWorkspaceSessionCwd = null;
  State.integrations = {};
  State.settings.showClock = false;
  State.settings.openOnHover = false;
  State.settings.activeIntegrations = [];
  State.settings.showPlanInCompactIsland = false;
  State.settings.mochiReactsToPc = false;
  WhatsApp.view = {
    on: false,
    link: { state: "off" },
    conversations: [],
    unread: 0,
    sending: false,
    sendError: null,
    down: false,
  };
  Spotify.state.track = null;
  Spotify.state.playing = false;
}

beforeEach(() => {
  internals.invoke = async () => undefined;
  internals.metadata = {
    currentWindow: { label: "main" },
    currentWebview: { label: "main" },
  };
  resetRuntimeState();
});

afterEach(() => {
  internals.invoke = defaultInvoke;
  delete internals.metadata;
  resetRuntimeState();
});

test("geometria compacta (2A) usa altura 36px e largura enxuta quando sem centro contextual", () => {
  assert.equal(NOTCH_H, 36);
  assert.equal(botPosition("compact", "overview", NOTCH_H).cy, 18);

  assert.equal(compactWidth(false, 0, false), 92);
  assert.equal(compactWidth(false, 4, false), 136);
  assert.equal(compactWidth(false, 0, true), 140);
  assert.equal(compactWidth(false, 4, true), 196);
  assert.ok(compactWidth(false, 4, true) < COMPACT_W);

  assert.equal(compactWidth(true, 0, false), COMPACT_W);
  assert.equal(compactWidth(true, 4, true), COMPACT_W);
});

test("compactCenter retorna null quando ocioso e respeita prioridades de contexto", () => {
  const now = new Date(2026, 10, 15, 14, 0, 0);
  const idle = {
    now,
    pendingApproval: null,
    notice: null,
    whatsapp: null,
    mailUnread: 0,
    todos: [],
    music: null,
  };
  assert.equal(compactCenter(idle), null);

  // Tarefa > 2h no futuro, concluída ou adiada não polui o centro
  assert.equal(
    compactCenter({
      ...idle,
      todos: [
        makeTodo({ id: "t-later", due_time: "17:00" }),
        makeTodo({ id: "t-done", due_time: "14:30", done: true }),
        makeTodo({
          id: "t-snooze",
          due_time: "14:10",
          snoozed_until: new Date(now.getTime() + 600_000).toISOString(),
        }),
      ],
    }),
    null,
  );

  // Tarefa dentro da janela (<= 2h) aparece
  const soon = compactCenter({
    ...idle,
    todos: [
      makeTodo({ id: "t-soon", due_time: "15:15", text: "Reunião de produto" }),
    ],
  });
  assert.equal(soon?.kind, "task");
  assert.equal(soon?.text, "15:15 · Reunião de produto");

  // Tarefa atrasada hoje ganha flag urgent e prefixo Atrasada
  const overdue = compactCenter({
    ...idle,
    todos: [makeTodo({ id: "t-late", due_time: "13:30", text: "Enviar nota" })],
  });
  assert.equal(overdue?.kind, "task");
  assert.equal(overdue?.urgent, true);
  assert.equal(overdue?.text, "Atrasada · Enviar nota");

  // Mail > WhatsApp > Aviso > Aprovação respeitam hierarquia
  const withMail = compactCenter({
    ...idle,
    mailUnread: 3,
    todos: [makeTodo({ due_time: "15:00" })],
  });
  assert.equal(withMail?.kind, "mail");
  assert.equal(withMail?.text, "E-mail · 3 não lidos");

  const withWa = compactCenter({
    ...idle,
    mailUnread: 3,
    whatsapp: { unread: 1, conversations: [{ name: "Ana", unread: 1 }] },
  });
  assert.equal(withWa?.kind, "whatsapp");
  assert.equal(withWa?.text, "WhatsApp · Ana");

  const withNotice = compactCenter({
    ...idle,
    notice: {
      text: "Nota salva",
      color: "#34D399",
      expiresAt: now.getTime() + 5000,
    },
    whatsapp: { unread: 2, conversations: [] },
  });
  assert.equal(withNotice?.kind, "notice");
  assert.equal(withNotice?.text, "Nota salva");

  const expiredNotice = compactCenter({
    ...idle,
    notice: { text: "Antiga", color: "#34D399", expiresAt: now.getTime() - 1 },
    music: { title: "Midnight City", artist: "M83" },
  });
  assert.equal(expiredNotice?.kind, "music");
  assert.equal(expiredNotice?.note, true);

  const withApproval = compactCenter({
    ...idle,
    pendingApproval: { pillName: "Claude Code", questions: null },
    notice: {
      text: "Nota salva",
      color: "#34D399",
      expiresAt: now.getTime() + 5000,
    },
  });
  assert.equal(withApproval?.kind, "approval");
  assert.equal(withApproval?.urgent, true);
  assert.equal(withApproval?.text, "Aprovação · Claude Code");
});

test("header do Notch aberto tem 4 abas primárias icônicas e menu Mais com utilitários e atalhos do Hub", () => {
  const actionsDone = [];
  const hubPages = [];
  const header = buildHeader({
    setView: (v) => {
      actionsDone.push(v);
      State.view = v;
    },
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
    openSettingsWindow: (page) => {
      hubPages.push(page ?? "general");
    },
    blip: () => {},
    chooseOutfit: () => {},
    previewOutfit: () => {},
    keyboard: () => {},
    holdOpen: () => {},
    launched: () => {},
  });

  const tabs = header.el.find(".tab");
  assert.equal(tabs.length, 4);
  for (const tab of tabs) {
    assert.equal(tab.textContent, "");
    assert.equal(tab.find("svg").length, 1);
  }

  const tasksTab = tabs[2];
  assert.equal(tasksTab.getAttribute("title"), "Nova tarefa");
  tasksTab.fire("click");
  assert.deepEqual(actionsDone, ["taskCapture"]);

  const agendaTab = tabs[3];
  assert.equal(agendaTab.getAttribute("title"), "Agenda");
  agendaTab.fire("click");
  assert.deepEqual(actionsDone, ["taskCapture", "agenda"]);
  State.view = "taskCapture";

  const maisBtn = header.el.querySelector("#header-mais-btn");
  assert.ok(maisBtn);
  maisBtn.fire("click", { stopPropagation() {} });
  assert.equal(header.menuEl.hidden, false);

  const notesItem = header.menuEl.querySelector('[data-mais-action="notes"]');
  assert.match(notesItem.textContent, /Anotador/);
  notesItem.fire("click", { stopPropagation() {} });

  const mailItem = header.menuEl.querySelector('[data-mais-action="mail"]');
  assert.match(mailItem.textContent, /E-mail/);
  mailItem.fire("click", { stopPropagation() {} });
  assert.deepEqual(hubPages, ["notes", "mailOverview"]);

  header.sync();
  assert.equal(tasksTab.classList.contains("on"), true);

  State.view = "taskConfirm";
  header.sync();
  assert.equal(tasksTab.classList.contains("on"), true);

  State.view = "overview";
  header.sync();
  assert.equal(tasksTab.classList.contains("on"), false);
  assert.equal(tabs[0].classList.contains("on"), true);

  const clipboardItem = header.menuEl.querySelector(
    '[data-mais-action="clipboard"]',
  );
  clipboardItem.fire("click", { stopPropagation() {} });
  assert.equal(State.view, "clipboard");

  const ocrItem = header.menuEl.querySelector('[data-mais-action="ocr"]');
  assert.match(ocrItem.textContent, /Copiar texto da tela/);
  State.view = "overview";
});

test("view taskCapture mostra cabeçalho rápido, botão Criar proposta e aviso de confirmação", () => {
  const host = buildTaskCaptureView({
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
  });

  const titles = host.el.find(".title").map((e) => e.textContent);
  assert.equal(titles.includes("Nova tarefa rápida"), true);
  assert.equal(
    host.el.find(".task-propose-btn")[0]?.textContent,
    "Criar proposta",
  );
  assert.equal(
    host.el.find(".task-capture-hint")[0]?.textContent,
    "Datas ambíguas sempre pedem confirmação",
  );
});

test("faixa do WhatsApp exige integração ativa e conectada e abre o cartão pelo foco", async ({
  mock,
}) => {
  const root = initialDom.root();
  const prevRaf = globalThis.requestAnimationFrame;
  let island;
  // Evita laço infinito síncrono de frames em fake DOM
  globalThis.requestAnimationFrame = () => 1;
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    State.settings.openOnHover = true;
    island = new Island(root);
    island.fsm.forcePetit();
    State.notify();

    // Simula 1 passo de frame para sincronizar o DOM sem aguardar RAF infinito
    island.syncDom();
    const centerBtn = [...root.walk()].find(
      (e) => e.attributes.get("id") === "compact-center",
    );
    assert.ok(centerBtn);
    assert.equal(centerBtn.classList.contains("on"), false);
    assert.equal(island.targetSize().w, 92);

    // Mensagem no WhatsApp ativa o Centro Contextual e expande para COMPACT_W
    State.tasks = [
      {
        id: "integration_claude",
        name: "Claude Code",
        color: "#60A5FA",
        state: "idle",
        steps: [],
        stepIndex: 0,
        source: "hooks",
      },
      {
        id: "integration_whatsapp",
        name: "WhatsApp",
        color: "#22C55E",
        state: "idle",
        steps: [],
        stepIndex: 0,
        source: "whatsapp",
      },
    ];
    WhatsApp.view = {
      on: true,
      link: { state: "needsQr" },
      conversations: [{ id: "c1", name: "Maria", unread: 1, messages: [] }],
      unread: 1,
      sending: false,
      sendError: null,
      down: false,
    };

    State.settings.activeIntegrations = ["integration_whatsapp"];
    island.syncDom();
    assert.equal(
      centerBtn.classList.contains("on"),
      false,
      "link desconectado",
    );

    WhatsApp.view.link = { state: "connected" };
    WhatsApp.view.on = false;
    island.syncDom();
    assert.equal(
      centerBtn.classList.contains("on"),
      false,
      "integração desligada",
    );

    WhatsApp.view.on = true;
    const whatsappTask = State.tasks.pop();
    island.syncDom();
    assert.equal(centerBtn.classList.contains("on"), false, "pílula ausente");
    State.tasks.push(whatsappTask);

    State.settings.activeIntegrations = [];
    island.syncDom();
    assert.equal(
      centerBtn.classList.contains("on"),
      false,
      "pílula residual após desativar",
    );
    State.settings.activeIntegrations = ["integration_whatsapp"];

    WhatsApp.view.unread = 2;
    WhatsApp.view.conversations = [];
    island.syncDom();
    assert.equal(centerBtn.classList.contains("on"), true);
    assert.match(centerBtn.textContent, /WhatsApp · 2 novas/);
    assert.equal(island.targetSize().w, COMPACT_W);

    island.onCursor(window.innerWidth / 2, 1);
    assert.equal(island.wasInIsland, true);
    mock.timers.tick(500);
    assert.equal(
      State.mode,
      "compact",
      "a abertura automática não deve tirar a faixa antes do clique",
    );

    // Clique no Centro Contextual abre o Painel Grande direto na aba WhatsApp
    const openedAreas = [];
    island.openPainelAt = async (area) => {
      openedAreas.push(area);
    };
    centerBtn.fire("click");
    assert.deepEqual(openedAreas, ["whatsapp"]);
  } finally {
    island?.fsm.cancelTimers();
    globalThis.requestAnimationFrame = prevRaf;
  }
});

test("effectiveMailUnread silencia os 357 avisos ao limpar e só volta a notificar com novos e-mails", () => {
  assert.equal(effectiveMailUnread(357, null), 357);
  assert.equal(effectiveMailUnread(357, 357), 0);
  assert.equal(effectiveMailUnread(350, 357), 0);
  assert.equal(effectiveMailUnread(359, 357), 2);
  assert.equal(effectiveMailUnread(0, 357), 0);
});

test("faixa de e-mail mantém o clique disponível, abre a lista maior e permite ler a mensagem", async ({
  mock,
}) => {
  const root = initialDom.root();
  const prevRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  mock.timers.enable({ apis: ["setTimeout"] });
  let island;
  try {
    const message = {
      storeId: "mailcraft",
      entryId: "synthetic-mail",
      senderName: "Remetente de teste",
      subject: "Assunto para abrir",
      date: Date.now(),
      unread: true,
      flagged: false,
    };
    const opened = [];
    let attempts = 0;
    internals.invoke = async (cmd, args) => {
      if (cmd === "mail_detail") {
        assert.equal(args.message.entryId, message.entryId);
        if (++attempts === 1) return null;
        return { text: "Corpo da mensagem de teste", attachments: [] };
      }
      if (cmd === "mail_open") opened.push(args);
    };
    State.settings.openOnHover = true;
    State.settings.activeIntegrations = ["integration_mail"];
    State.loadIntegrationTasks();
    State.integrations.integration_mail = {
      data: {
        running: true,
        windows: true,
        backend: "mailcraft",
        unread: 1,
        messages: [message],
        shown: 12,
        maxShown: 60,
      },
    };
    island = new Island(root);
    island.fsm.forcePetit();
    island.syncDom();
    const center = [...root.walk()].find(
      (e) => e.attributes.get("id") === "compact-center",
    );
    assert.match(center.textContent, /E-mail · 1 não lido/);
    assert.match(center.getAttribute("aria-label"), /^Abrir caixa de entrada/);
    assert.equal(center.find(".compact-center-chevron")[0].style.display, "");
    island.onCursor(window.innerWidth / 2, 1);
    mock.timers.tick(500);
    assert.equal(State.mode, "compact");
    const openedAreas = [];
    island.openPainelAt = async (area) => {
      openedAreas.push(area);
    };
    center.fire("click");
    assert.deepEqual(openedAreas, ["email"]);

    // Ao focar o cartão de e-mail na Ilha expandida, a lista maior e leitura continuam funcionando
    State.setFocus("integration_mail");
    island.fsm.forceHome();
    island.expand("overview");
    island.syncDom();
    assert.equal(State.focusId, "integration_mail");
    assert.equal(island.targetSize().h, 260);
    await new Promise(setImmediate);
    island.syncDom();
    assert.equal(root.find(".mail-focused").length, 1);
    assert.equal(root.find(".mail-tools")[0].getAttribute("open"), null);
    assert.match(root.find(".mail-tools")[0].textContent, /Ações da caixa/);

    root.find(".mail-row")[0].fire("click");
    assert.equal(
      root.find(".mail-detail-subject")[0].textContent,
      message.subject,
    );
    assert.equal(document.activeElement, root.find(".mail-detail-subject")[0]);
    await new Promise(setImmediate);
    assert.equal(document.activeElement, root.find(".mail-detail-subject")[0]);
    root.find(".mail-retry")[0].fire("click");
    await new Promise(setImmediate);
    assert.equal(
      root.find(".mail-detail-text")[0].textContent,
      "Corpo da mensagem de teste",
    );
    assert.deepEqual(opened, []);
    const openInApp = root
      .find(".link-btn")
      .find((button) => button.textContent === "Abrir no MailCraft");
    openInApp.focus();
    State.dismissMailUnread(1);
    island.syncDom();
    const refreshedOpen = root
      .find(".link-btn")
      .find((button) => button.textContent === "Abrir no MailCraft");
    assert.notEqual(refreshedOpen, openInApp);
    assert.equal(document.activeElement, refreshedOpen);
    refreshedOpen.fire("click");
    assert.deepEqual(opened, [{ message, reply: false }]);
    root.find(".mail-back")[0].fire("click");
    assert.equal(root.find(".detail-open").length, 0);
    assert.equal(document.activeElement, root.find(".mail-row")[0]);
    State.setFocus(State.mainPillId);
    island.syncDom();
    assert.equal(island.targetSize().h, 160);
    assert.equal(root.find(".mail-focused").length, 0);
  } finally {
    island?.fsm.cancelTimers();
    globalThis.requestAnimationFrame = prevRaf;
  }
});

test("busca do Mail mantém o campo em foco e distingue falha de caixa vazia", async ({
  mock,
}) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  State.integrations.integration_mail = {
    data: {
      running: true,
      windows: true,
      backend: "mailcraft",
      unread: 0,
      messages: [],
      shown: 12,
      maxShown: 60,
    },
  };
  let attempts = 0;
  internals.invoke = async (cmd) =>
    cmd === "mail_search" && ++attempts > 1 ? [] : null;
  const card = buildMailCard({ keyboard: () => {} });
  card.sync();
  card.el.find(".mail-icon")[0].fire("click");
  const field = card.el.find(".mail-search")[0];
  field.value = "fatura";
  field.focus();
  for (const fn of field.listeners.get("keydown")) {
    fn({ key: "Enter", preventDefault() {}, stopPropagation() {} });
  }
  await new Promise(setImmediate);
  assert.equal(document.activeElement, field);
  assert.match(
    card.el.find(".mail-rows")[0].textContent,
    /Não foi possível buscar/,
  );
  card.el.find(".mail-retry")[0].fire("click");
  await new Promise(setImmediate);
  assert.equal(attempts, 2);
  assert.equal(card.el.find(".mail-retry").length, 0);
  assert.equal(field.value, "fatura");
});

test("botão Limpar no card do Mail remove o aviso de 357 não lidos tanto na lista quanto no detalhe e no notch compacto", () => {
  State.integrations.integration_mail = {
    configured: true,
    loaded: true,
    error: null,
    data: {
      running: true,
      windows: true,
      backend: "mailcraft",
      unread: 357,
      messages: [
        {
          storeId: "mailcraft",
          entryId: "m1",
          senderName: "AliExpress",
          address: "promo@example.com",
          subject: "Você viu, agora economize",
          date: new Date().toISOString(),
          unread: true,
          flagged: false,
        },
      ],
      shown: 12,
      maxShown: 60,
    },
  };

  const card = buildMailCard({ keyboard: () => {} });
  card.sync();

  assert.equal(card.el.find(".mail-unread")[0]?.textContent, "357");
  const clearBtnList = card.el.find(".mail-clear-btn")[0];
  assert.ok(clearBtnList);

  // Entra no detalhe (como no print do usuário)
  card.el.find(".mail-row")[0].fire("click");
  const clearBtnDetail = card.el.querySelector(".mail-clear-btn.detail");
  assert.ok(clearBtnDetail);

  clearBtnDetail.fire("click");
  assert.equal(State.mailUnreadDismissedAt, 357);

  card.sync();
  assert.equal(card.el.querySelector(".mail-clear-btn.detail"), null);
  assert.equal(card.el.find(".mail-unread")[0]?.style.display, "none");
  assert.equal(
    compactCenter({
      now: new Date(),
      pendingApproval: null,
      notice: null,
      whatsapp: null,
      mailUnread: effectiveMailUnread(357, State.mailUnreadDismissedAt),
      todos: [],
      music: null,
    }),
    null,
  );
  State.mailUnreadDismissedAt = null;
});

test("seta ↗ Abrir tem tooltip contextual e aciona openTarget para Mail, Codex, Claude e Antigravity", () => {
  assert.equal(
    focusTargetLabel("integration_mail", "Mail", "mailcraft"),
    "Abrir MailCraft",
  );
  assert.equal(
    focusTargetLabel("integration_mail", "Mail", "outlook"),
    "Abrir Outlook",
  );
  assert.equal(focusTargetLabel("agent_codex", "Codex"), "Abrir Codex");
  assert.equal(
    focusTargetLabel("agent_antigravity", "Antigravity"),
    "Abrir Antigravity",
  );
  assert.equal(
    focusTargetLabel("integration_claude", "Claude Code"),
    "Abrir Claude Code",
  );
  assert.equal(
    focusTargetLabel("agent_claude-desktop", "Claude Desktop"),
    "Abrir Claude Desktop",
  );

  let targetClicks = 0;
  State.tasks = [
    {
      id: "agent_codex",
      name: "Codex",
      color: "#2DD4BF",
      state: "idle",
      steps: [],
      stepIndex: 0,
      source: "agent",
      isIntegration: true,
    },
    {
      id: "agent_antigravity",
      name: "Antigravity",
      color: "#E879F9",
      state: "idle",
      steps: [],
      stepIndex: 0,
      source: "agent",
      isIntegration: true,
    },
  ];
  State.focusId = "agent_codex";
  State.view = "overview";

  const overview = buildViews(
    {
      setView: () => {},
      cancelDrop: () => {},
      draftDroppedFile: async () => {},
      collapse: () => {},
      foldApproval: () => {},
      setFocus: () => {},
      openTerminal: () => {},
      openTarget: () => {
        targetClicks += 1;
      },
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
    },
    () => {},
  ).get("overview");
  assert.ok(overview);

  overview.sync();
  const jump = overview.el.querySelector(".icon-btn.jump");
  assert.ok(jump);
  assert.equal(jump.getAttribute("title"), "Abrir Codex");
  jump.fire("click");
  assert.equal(targetClicks, 1);

  State.focusId = "agent_antigravity";
  overview.sync();
  assert.equal(jump.getAttribute("title"), "Abrir Antigravity");
});

test("fila de alertas de cota retoma depois de um aviso comum e mantém a ordem", ({
  mock,
}) => {
  const root = initialDom.root();
  const prevRaf = globalThis.requestAnimationFrame;
  let island;
  globalThis.requestAnimationFrame = () => 1;
  mock.timers.enable({ apis: ["setTimeout"] });
  const style = {
    level: 1,
    color: "#38BDF8",
    urgent: false,
    sound: "blip",
    ttlMs: 8000,
  };
  const alert = (provider, windowKey, text) => ({
    provider,
    windowKey,
    islandText: text,
    style,
  });
  const shown = () => island.compactNotice?.text ?? null;
  try {
    State.mode = "compact";
    island = new Island(root);

    // Fila com prioridade: aviso comum ("Nota salva") não sobrescreve o alerta de cota ativo;
    // alertas novos entram à frente dos avisos comuns (mesmo provedor/janela substitui na fila).
    island.pushPlanAlert(alert("claude", "fiveHour", "A1"));
    island.pushPlanAlert(alert("codex", "fiveHour", "A2"));
    assert.equal(shown(), "A1");
    island.pushCompactNotice("Nota salva", "#34D399");
    assert.equal(shown(), "A1", "aviso comum não sobrescreve alerta ativo");
    island.pushPlanAlert(alert("agy", "sevenDay", "A3"));
    island.pushPlanAlert(alert("codex", "fiveHour", "A2b"));
    mock.timers.tick(8000);
    assert.equal(shown(), "A1", "o alerta ativo mantém sua duração completa");
    mock.timers.tick(100);
    assert.equal(shown(), "A2b");
    mock.timers.tick(8100);
    assert.equal(shown(), "A3");
    mock.timers.tick(8100);
    assert.equal(shown(), "Nota salva");
    mock.timers.tick(7100);
    assert.equal(shown(), null);

    // Sem fila, um alerta novo segue aparecendo na hora.
    island.pushPlanAlert(alert("claude", "sevenDay", "B1"));
    assert.equal(shown(), "B1");
    mock.timers.tick(8100);
    assert.equal(shown(), null);

    // Pausa: a fila da ilha é descartada, nada aparece depois.
    island.pushPlanAlert(alert("claude", "fiveHour", "C1"));
    island.pushPlanAlert(alert("codex", "fiveHour", "C2"));
    State.paused = true;
    mock.timers.tick(8100);
    assert.equal(shown(), null);
    State.paused = false;
    island.pushPlanAlert(alert("agy", "fiveHour", "D1"));
    assert.equal(shown(), "D1", "a fila não fica presa depois da pausa");
  } finally {
    State.paused = false;
    island?.fsm.cancelTimers();
    globalThis.requestAnimationFrame = prevRaf;
  }
});

test("compactCenter promove tarefa atrasada acima de WhatsApp, e-mail e compromisso não urgentes", () => {
  const now = new Date(2026, 10, 15, 14, 0, 0);
  const res = compactCenter({
    now,
    pendingApproval: null,
    notice: null,
    whatsapp: { unread: 3, conversations: [{ name: "Ana", unread: 3 }] },
    mailUnread: 5,
    event: { text: "15:00 · Daily", soon: false },
    todos: [makeTodo({ id: "t-late", due_time: "13:30", text: "Enviar nota" })],
    music: null,
  });
  assert.equal(res?.kind, "task");
  assert.equal(res?.urgent, true);
  assert.equal(res?.text, "Atrasada · Enviar nota");
  assert.deepEqual(res?.action, { kind: "task", taskId: "t-late" });

  assert.equal(
    countOverdueTodos(
      [
        makeTodo({ id: "t-late", due_time: "13:30" }),
        makeTodo({ id: "t-yesterday", due_date: "2026-11-14", due_time: null }),
        makeTodo({ id: "t-future", due_time: "16:00" }),
        makeTodo({ id: "t-done", due_time: "12:00", done: true }),
      ],
      now,
    ),
    2,
  );
});

test("botão Meu Dia no cabeçalho chama openPainelAt('dia') e só mostra selo quando há atrasadas", () => {
  const opened = [];
  const header = buildHeader({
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
    showCardFor: () => {},
    openChat: () => {},
    openPainelAt: (area) => opened.push(area),
  });

  const btn = header.el.querySelector(".header-meu-dia");
  assert.ok(btn, "botão Meu Dia deve existir no cabeçalho");
  const badge = btn.querySelector(".header-meu-dia-badge");
  assert.ok(badge);

  State.overdueTaskCount = 0;
  header.sync();
  assert.equal(badge.style.display, "none");
  assert.equal(badge.textContent, "");

  State.overdueTaskCount = 2;
  header.sync();
  assert.equal(badge.style.display, "");
  assert.equal(badge.textContent, "2");

  btn.fire("click");
  assert.deepEqual(opened, ["dia"]);
});

test("#bot-canvas é acessível por teclado, openPainel expande do modo compacto e clique em tarefa compacta abre Meu Dia", async ({
  mock,
}) => {
  const root = initialDom.root();
  const prevRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let island;
  internals.invoke = async (cmd) => {
    if (cmd === "painel_expandir") return { width: 900, height: 600 };
    return null;
  };
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  try {
    State.mode = "compact";
    State.view = "overview";
    island = new Island(root);

    const botBtn = root.querySelector("#bot-btn");
    const botCanvas = root.querySelector("#bot-canvas");
    assert.ok(botBtn);
    assert.ok(botCanvas);
    assert.equal(botBtn.tagName, "BUTTON");
    assert.equal(botCanvas.getAttribute("aria-hidden"), "true");
    assert.ok(botBtn.getAttribute("aria-label"));
    assert.ok(botBtn.getAttribute("title"));

    // openPainelAt('dia') a partir do modo compacto expande e abre o painel
    await island.openPainelAt("dia");
    assert.equal(State.mode, "expanded");
    assert.equal(State.view, "painel");

    // Fechar e testar ativação via botão nativo #bot-btn
    island.closePainel();
    State.mode = "expanded";
    State.view = "overview";
    let stopped = false;
    botBtn.fire("click", {
      stopPropagation: () => {
        stopped = true;
      },
    });
    assert.equal(stopped, true);
    await flush();
    assert.equal(State.view, "painel");

    // Clique em tarefa atrasada no modo compacto abre Meu Dia em vez de chamar TasksBridge.openPage
    island.closePainel();
    State.mode = "compact";
    State.view = "overview";
    let openedArea = null;
    const origOpenPainelAt = island.openPainelAt.bind(island);
    island.openPainelAt = async (area) => {
      openedArea = area;
      return origOpenPainelAt(area);
    };
    island.compactCenterAction = { kind: "task", taskId: "todo-1" };
    island.activateCompactCenter();
    await flush();
    assert.equal(openedArea, "dia");
  } finally {
    island?.closePainel();
    island?.fsm.cancelTimers();
    mock.timers.reset();
    globalThis.requestAnimationFrame = prevRaf;
  }
});

test("resolveJumpTarget cobre todas as pílulas do PILL_CATALOG com regras consistentes", () => {
  const focusTargetIds = new Set([
    "integration_mail",
    "agent_claude-desktop",
    "integration_claude",
    "agent_codex",
    "agent_antigravity",
  ]);
  const expectedUrlById = {
    integration_resend: "https://resend.com/emails",
    integration_vercel: "https://vercel.com/dashboard",
    integration_github: "https://github.com/pulls",
    integration_stripe: "https://dashboard.stripe.com/payments",
    integration_notion: "https://notion.so",
    integration_calcom: "https://app.cal.com/bookings",
  };

  assert.equal(resolveJumpTarget(null, "C:\\repo"), null);
  assert.equal(resolveJumpTarget(undefined, "C:\\repo"), null);

  for (const def of PILL_CATALOG) {
    const idleTask = { id: def.id, sessionId: null, sessionCwd: null };
    const resolved = resolveJumpTarget(idleTask, null, {
      giteaConfigured: false,
    });

    if (focusTargetIds.has(def.id)) {
      assert.deepEqual(resolved, {
        kind: "focusTarget",
        pillId: def.id,
        sessionId: null,
        cwd: null,
      });
    } else if (def.id === "integration_n8n") {
      assert.deepEqual(resolved, { kind: "n8n" });
    } else if (def.id === "integration_whatsapp") {
      assert.deepEqual(resolved, { kind: "whatsapp" });
    } else if (def.id === "integration_gitlab") {
      assert.deepEqual(resolved, { kind: "gitlab" });
    } else if (def.id === "integration_gitea") {
      assert.equal(resolved, null);
      assert.deepEqual(
        resolveJumpTarget(idleTask, null, { giteaConfigured: true }),
        { kind: "gitea" },
      );
    } else if (
      def.id === "integration_spotify" ||
      def.id === "integration_youtubemusic"
    ) {
      assert.deepEqual(resolved, { kind: "spotify" });
    } else if (def.id === "integration_git") {
      assert.equal(resolved, null);
      assert.equal(resolveJumpTarget(idleTask, "   "), null);
      assert.deepEqual(resolveJumpTarget(idleTask, "C:\\work\\repo"), {
        kind: "vscode",
        path: "C:\\work\\repo",
      });
    } else if (expectedUrlById[def.id]) {
      assert.deepEqual(resolved, {
        kind: "url",
        url: expectedUrlById[def.id],
      });
    } else {
      assert.equal(
        resolved,
        null,
        `pílula ociosa ${def.id} não deve ter destino de pulo`,
      );
    }

    // Qualquer agente com sessionId ativo ganha destino focusTarget
    if (def.category === "agent" || def.category === "workspace") {
      const active = resolveJumpTarget(
        { id: def.id, sessionId: "sess-1", sessionCwd: "C:\\work\\app" },
        "C:\\work\\fallback",
      );
      assert.deepEqual(active, {
        kind: "focusTarget",
        pillId: def.id,
        sessionId: "sess-1",
        cwd: "C:\\work\\app",
      });
    }
  }
});

test("buildOverview esconde a seta ↗ quando a pílula não tem destino válido e exibe quando tem", () => {
  const noopActions = {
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
  };

  State.tasks = PILL_CATALOG.map((def) => ({
    id: def.id,
    name: def.name,
    color: def.color,
    state: "idle",
    steps: [],
    stepIndex: 0,
    source: def.source,
    isIntegration: def.category === "service" || def.category === "ai",
  }));
  State.view = "overview";

  const overview = buildViews(noopActions, () => {}).get("overview");
  assert.ok(overview);
  const jump = overview.el.querySelector(".icon-btn.jump");
  assert.ok(jump);

  // Sem destino: player, coucoudoro, ai_*, agente ocioso fora de focusTargets, git sem cwd, gitea não configurado
  for (const id of [
    "integration_player",
    "integration_coucoudoro",
    "ai_anthropic",
    "ai_openai",
    "agent_cursor",
    "agent_gemini",
    "integration_git",
    "integration_gitea",
  ]) {
    State.focusId = id;
    overview.sync();
    assert.equal(
      jump.style.display,
      "none",
      `seta ↗ deveria estar oculta para ${id}`,
    );
  }

  // GitLab sempre tem destino (gitlab.com padrão ou instância configurada)
  State.focusId = "integration_gitlab";
  overview.sync();
  assert.equal(jump.style.display, "");

  // Gitea ganha seta ↗ quando configurado
  State.integrations.integration_gitea = {
    configured: true,
    loaded: false,
    error: null,
    data: {},
  };
  State.focusId = "integration_gitea";
  overview.sync();
  assert.equal(jump.style.display, "");

  // Git ganha seta ↗ quando há lastWorkspaceSessionCwd
  State.lastWorkspaceSessionCwd = "C:\\work\\repo";
  State.focusId = "integration_git";
  overview.sync();
  assert.equal(jump.style.display, "");

  // Agente fora de focusTargets ganha seta ↗ quando tem sessão ativa
  const cursorTask = State.tasks.find((t) => t.id === "agent_cursor");
  cursorTask.sessionId = "sess-cursor";
  State.focusId = "agent_cursor";
  overview.sync();
  assert.equal(jump.style.display, "");
});

test("openTarget na Island despacha IPC correto para GitLab, Gitea, Git e ignora pílulas sem destino", () => {
  const root = initialDom.root();
  const prevRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  const calls = [];
  internals.invoke = async (cmd, args) => {
    calls.push({ cmd, args });
    return undefined;
  };
  let island;
  try {
    State.tasks = PILL_CATALOG.map((def) => ({
      id: def.id,
      name: def.name,
      color: def.color,
      state: "idle",
      steps: [],
      stepIndex: 0,
      source: def.source,
      isIntegration: def.category === "service" || def.category === "ai",
    }));
    State.view = "overview";
    island = new Island(root);
    island.fsm.forceHome();
    island.expand("overview");
    island.syncDom();
    const jump = root.querySelector(".icon-btn.jump");
    assert.ok(jump);

    const clickFor = (id) => {
      calls.length = 0;
      State.focusId = id;
      island.syncDom();
      jump.fire("click");
      return [...calls];
    };

    assert.deepEqual(
      clickFor("integration_gitlab").map((c) => c.cmd),
      ["open_gitlab"],
    );

    assert.deepEqual(clickFor("integration_gitea"), []);
    State.integrations.integration_gitea = {
      configured: true,
      loaded: false,
      error: null,
      data: {},
    };
    assert.deepEqual(
      clickFor("integration_gitea").map((c) => c.cmd),
      ["open_gitea"],
    );

    assert.deepEqual(clickFor("integration_git"), []);
    State.lastWorkspaceSessionCwd = "C:\\work\\repo";
    assert.deepEqual(clickFor("integration_git"), [
      { cmd: "open_in_vscode", args: { path: "C:\\work\\repo" } },
    ]);

    assert.deepEqual(clickFor("integration_github"), [
      { cmd: "open_url", args: { url: "https://github.com/pulls" } },
    ]);
    assert.deepEqual(
      clickFor("integration_n8n").map((c) => c.cmd),
      ["open_n8n"],
    );
    assert.deepEqual(
      clickFor("integration_whatsapp").map((c) => c.cmd),
      ["whatsapp_open_app"],
    );
    assert.deepEqual(
      clickFor("integration_spotify").map((c) => c.cmd),
      ["spotify_open"],
    );
    assert.deepEqual(
      clickFor("agent_codex").map((c) => c.cmd),
      ["open_focus_target"],
    );

    // Sem destino: não dispara nenhum comando IPC
    for (const id of [
      "integration_player",
      "integration_coucoudoro",
      "ai_anthropic",
      "agent_cursor",
    ]) {
      assert.deepEqual(clickFor(id), [], `não deveria chamar IPC para ${id}`);
    }
  } finally {
    island?.fsm.cancelTimers();
    globalThis.requestAnimationFrame = prevRaf;
  }
});

test("idleCard exibe botão Abrir para GitLab sempre e para Gitea apenas quando configurado", () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    calls.push({ cmd, args });
    return undefined;
  };
  const hooks = {
    detailOpen: false,
    openDetail: () => {},
    closeDetail: () => {},
    openSettings: () => {},
  };

  const gitlabTask = {
    id: "integration_gitlab",
    name: "GitLab",
    color: "#FC6D26",
    state: "idle",
    steps: [],
    stepIndex: 0,
    source: "n8n",
    isIntegration: true,
  };
  const gitlabCard = renderIntegrationCard(gitlabTask, hooks);
  const gitlabOpenBtn = gitlabCard
    .find(".link-btn")
    .find((btn) => /GitLab/.test(btn.textContent));
  assert.ok(gitlabOpenBtn, "idleCard do GitLab deve ter botão Abrir GitLab");
  gitlabOpenBtn.fire("click");
  assert.deepEqual(
    calls.map((c) => c.cmd),
    ["open_gitlab"],
  );

  const giteaTask = {
    id: "integration_gitea",
    name: "Gitea",
    color: "#609926",
    state: "idle",
    steps: [],
    stepIndex: 0,
    source: "n8n",
    isIntegration: true,
  };
  const unconfiguredGiteaCard = renderIntegrationCard(giteaTask, hooks);
  const missingGiteaBtn = unconfiguredGiteaCard
    .find(".link-btn")
    .find((btn) => /Gitea/.test(btn.textContent));
  assert.equal(
    missingGiteaBtn,
    undefined,
    "idleCard do Gitea sem configuração não deve exibir botão Abrir Gitea",
  );

  calls.length = 0;
  State.integrations.integration_gitea = {
    configured: true,
    loaded: false,
    error: null,
    data: {},
  };
  const configuredGiteaCard = renderIntegrationCard(giteaTask, hooks);
  const giteaOpenBtn = configuredGiteaCard
    .find(".link-btn")
    .find((btn) => /Gitea/.test(btn.textContent));
  assert.ok(
    giteaOpenBtn,
    "idleCard do Gitea configurado deve ter botão Abrir Gitea",
  );
  giteaOpenBtn.fire("click");
  assert.deepEqual(
    calls.map((c) => c.cmd),
    ["open_gitea"],
  );
});
