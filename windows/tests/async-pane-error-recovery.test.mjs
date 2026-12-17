// Testes unitários e de integração do modelo compartilhado AsyncPaneState e do cartão
// reutilizável paneErrorView nas quatro abas do painel grande (E-mails, Conversas, GitHub e Meu dia).

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
window.addEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { mapPaneState, paneData, paneError, paneLoading, paneReady } =
  await import("../src/core/async-pane.ts");
const { TasksBridge } = await import("../src/core/bridge.ts");
const { tabRenderSignature } = await import("../src/core/painel.ts");
const { paneErrorView } = await import("../src/painel/pane-error.ts");
const { abaQuadro } = await import("../src/painel/aba-quadro.ts");
const { cotasPane } = await import("../src/painel/aba-agentes-hoje.ts");
const { githubTab } = await import("../src/painel/aba-github.ts");
const { diaTab } = await import("../src/painel/aba-dia.ts");
const { buildPainel, REFRESH_MS } = await import("../src/painel/painel.ts");
const { State } = await import("../src/core/state.ts");
const { setLanguage, t } = await import("../src/i18n/i18n.ts");

const originalInvoke = internals.invoke;

const buttonByText = (node, label) =>
  node.find("button").find((b) => b.textContent.trim() === label);

function makeMailCard(id = "mail-1", subject = "Resumo semanal") {
  return {
    id,
    kind: "email",
    column: "precisa",
    title: subject,
    summary: "Resumo sintético",
    lastTs: 1_700_000_000_000,
    moveToken: "tok-1",
    mail: {
      sender: "Clara Fontes",
      subject,
    },
  };
}

function makeWaCard(id = "wa-1", title = "Lia Valverde") {
  return {
    id,
    kind: "conversa",
    column: "precisa",
    title,
    summary: "Oi, tudo bem?",
    lastTs: 1_700_000_000_000,
    moveToken: "tok-wa",
  };
}

function makeLiveMail(id = "live-1", subject = "Convite da oficina") {
  return {
    entryId: id,
    storeId: "mailcraft",
    account: "pessoal@sintetico.test",
    senderName: "Lucas Prado",
    address: "lucas.prado@sintetico.test",
    subject,
    date: 1_700_000_000_000,
    unread: true,
    flagged: false,
    local: "",
  };
}

function makeDiaOptions(overrides = {}) {
  return {
    now: 1_700_000_000_000,
    agenda: { destaque: null, lista: [] },
    agendaState: "ligada",
    permissaoCard: null,
    precisa: [],
    agentes: [],
    tarefas: paneLoading(),
    retryTasks: () => {},
    texto: "",
    pensando: false,
    proposta: null,
    erro: "",
    typed: () => {},
    propose: () => {},
    create: () => {},
    discard: () => {},
    done: () => {},
    snooze: () => {},
    tomorrow: () => {},
    openTask: () => {},
    rescheduleOverdue: () => {},
    openPrecisa: () => {},
    openAgente: () => {},
    ...overrides,
  };
}

function mountPanel(tCtx) {
  const savedTasks = State.tasks;
  const savedMail = State.integrations.integration_mail;
  const savedGh = State.integrations.integration_github;
  const page = root();
  const painel = buildPainel({
    closePainel: () => {},
    decide: () => {},
    showCardFor: () => {},
    openChat: () => {},
  });
  page.append(painel.el);
  tCtx.after(() => {
    painel.setShown(false);
    internals.invoke = originalInvoke;
    State.tasks = savedTasks;
    if (savedMail === undefined) delete State.integrations.integration_mail;
    else State.integrations.integration_mail = savedMail;
    if (savedGh === undefined) delete State.integrations.integration_github;
    else State.integrations.integration_github = savedGh;
    setLanguage("en");
  });
  setLanguage("pt-BR");
  return { painel, page };
}

test("AsyncPaneState transições entre loading, ready e error preservam discriminação e mapeamento", () => {
  const loading = paneLoading();
  assert.deepEqual(loading, { status: "loading" });
  assert.equal(paneData(loading), null);
  assert.equal(mapPaneState(loading, () => 42).status, "loading");

  const readyEmpty = paneReady([]);
  assert.deepEqual(readyEmpty, { status: "ready", data: [] });
  assert.deepEqual(paneData(readyEmpty), []);
  assert.deepEqual(
    mapPaneState(readyEmpty, (items) => items.length),
    { status: "ready", data: 0 },
  );

  const err = paneError("Falha temporária na ponte");
  assert.deepEqual(err, {
    status: "error",
    message: "Falha temporária na ponte",
  });
  assert.equal(paneData(err), null);
  assert.deepEqual(
    mapPaneState(err, () => "ignorado"),
    err,
  );
});

test("paneErrorView renderiza role=alert, botão primário Retry e ação secundária opcional", () => {
  setLanguage("pt-BR");
  let retries = 0;
  let settingsClicks = 0;

  const single = paneErrorView({
    message: "Erro ao carregar",
    onRetry: () => {
      retries += 1;
    },
  });
  const alertEl = single.find(".pn-error")[0];
  assert.ok(alertEl);
  assert.equal(alertEl.getAttribute("role"), "alert");
  assert.equal(alertEl.textContent, "Erro ao carregar");
  assert.equal(single.find("button").length, 1);

  const retryBtn = buttonByText(single, t("Retry"));
  assert.ok(retryBtn);
  assert.ok(retryBtn.classList.contains("primary"));
  retryBtn.fire("click");
  assert.equal(retries, 1);

  const withSecondary = paneErrorView({
    message: "Token expirado",
    onRetry: () => {
      retries += 1;
    },
    secondary: {
      label: t("Settings"),
      onClick: () => {
        settingsClicks += 1;
      },
    },
  });
  assert.equal(withSecondary.find("button").length, 2);
  buttonByText(withSecondary, t("Retry")).fire("click");
  buttonByText(withSecondary, t("Settings")).fire("click");
  assert.equal(retries, 2);
  assert.equal(settingsClicks, 1);
  setLanguage("en");
});

test("connectionPane na aba GitHub renderiza paneErrorView com Retry e Settings", () => {
  setLanguage("pt-BR");
  let retried = 0;
  let connected = 0;
  const view = githubTab({
    info: {
      id: "integration_github",
      configured: true,
      error: "Falha ao autenticar no GitHub (401).",
      data: {},
    },
    proposals: [],
    selected: null,
    select: () => {},
    connect: () => {
      connected += 1;
    },
    retry: () => {
      retried += 1;
    },
    proposalDetail: () => [],
    copyLink: () => {},
  });

  const alert = view.find(".pn-error")[0];
  assert.ok(alert, "connectionPane deve exibir .pn-error");
  assert.equal(alert.getAttribute("role"), "alert");
  assert.equal(alert.textContent, "Falha ao autenticar no GitHub (401).");

  const retryBtn = buttonByText(view, t("Retry"));
  const settingsBtn = buttonByText(view, t("Settings"));
  assert.ok(retryBtn, "botão primário Retry deve estar presente");
  assert.ok(settingsBtn, "botão secundário Settings deve estar presente");

  retryBtn.fire("click");
  settingsBtn.fire("click");
  assert.equal(retried, 1);
  assert.equal(connected, 1);
  setLanguage("en");
});

test("tarefasPane na aba Meu dia distingue loading, lista vazia e erro com Retry", () => {
  setLanguage("pt-BR");

  const loadingView = diaTab(makeDiaOptions({ tarefas: paneLoading() }));
  const loadingPane = loadingView.find(".pn-dia-tarefas")[0];
  assert.match(loadingPane.textContent, new RegExp(t("Loading…")));
  assert.equal(loadingPane.find(".pn-error").length, 0);

  const emptyView = diaTab(
    makeDiaOptions({
      tarefas: paneReady({ atrasadas: [], hoje: [], semData: [] }),
    }),
  );
  const emptyPane = emptyView.find(".pn-dia-tarefas")[0];
  assert.match(
    emptyPane.textContent,
    new RegExp(t("Nothing late or due today.")),
  );
  assert.equal(emptyPane.find(".pn-error").length, 0);

  let retried = 0;
  const errorView = diaTab(
    makeDiaOptions({
      tarefas: paneError("Banco local ocupado."),
      retryTasks: () => {
        retried += 1;
      },
    }),
  );
  const errorPane = errorView.find(".pn-dia-tarefas")[0];
  const alert = errorPane.find(".pn-error")[0];
  assert.ok(alert);
  assert.equal(alert.getAttribute("role"), "alert");
  assert.equal(alert.textContent, "Banco local ocupado.");
  const retryBtn = buttonByText(errorPane, t("Retry"));
  assert.ok(retryBtn);
  retryBtn.fire("click");
  assert.equal(retried, 1);
  setLanguage("en");
});

test("TasksBridge.stateOrThrow propaga erro enquanto TasksBridge.state mantém retorno null", async (tCtx) => {
  tCtx.after(() => {
    internals.invoke = originalInvoke;
  });
  internals.invoke = async (cmd) => {
    if (cmd === "tasks_state")
      throw new Error("Falha ao ler banco de tarefas.");
    return null;
  };

  assert.equal(await TasksBridge.state(), null);
  await assert.rejects(
    () => TasksBridge.stateOrThrow(),
    /Falha ao ler banco de tarefas\./,
  );
});

test("E-mails: falha em mailDetail mostra paneErrorView, evita spam no polling de 20s e recupera no Retry", async (tCtx) => {
  tCtx.mock.timers.enable({ apis: ["setInterval"] });
  const { painel, page } = mountPanel(tCtx);
  const cardA = makeMailCard("mail-a", "Relatório A");
  const cardB = makeMailCard("mail-b", "Relatório B");
  let detailCalls = 0;
  let shouldFail = true;

  internals.invoke = async (cmd, args) => {
    switch (cmd) {
      case "painel_board":
        return {
          available: true,
          brain: "ok",
          mailPersonal: true,
          cards: [cardA, cardB],
        };
      case "painel_mail_state":
        return "ok";
      case "painel_mail_detail":
        detailCalls += 1;
        if (shouldFail && args?.id === "mail-a") {
          throw "MailCraft não respondeu.";
        }
        return { text: `Corpo de ${args?.id}`, attachments: [] };
      case "tasks_state":
        return { items: [], shortcuts: null };
      case "ajudantes_propostas":
        return [];
      default:
        return null;
    }
  };

  painel.setShown(true);
  painel.select("email");
  await flush();

  const rowA = page
    .find(".pn-row")
    .find((r) => r.textContent.includes("Relatório A"));
  assert.ok(rowA);
  rowA.fire("click");
  await flush();

  assert.equal(detailCalls, 1);
  const alert = page.find(".pn-error")[0];
  assert.ok(alert);
  assert.equal(alert.getAttribute("role"), "alert");
  assert.match(alert.textContent, /MailCraft não respondeu\./);

  // Tick de 20s não deve repetir a chamada enquanto o e-mail estiver falho.
  tCtx.mock.timers.tick(REFRESH_MS);
  await flush();
  assert.equal(
    detailCalls,
    1,
    "polling de 20s não deve repetir mailDetail falho",
  );

  // Retry limpa st.mailFailed e recarrega o corpo.
  shouldFail = false;
  buttonByText(page, t("Retry")).fire("click");
  await flush();
  assert.equal(detailCalls, 2);
  assert.equal(page.find(".pn-error").length, 0);
  assert.match(page.textContent, /Corpo de mail-a/);

  // Selecionar outro e-mail também permite nova leitura normalmente.
  const rowB = page
    .find(".pn-row")
    .find((r) => r.textContent.includes("Relatório B"));
  rowB.fire("click");
  await flush();
  assert.equal(detailCalls, 3);
  assert.match(page.textContent, /Corpo de mail-b/);
});

test("E-mails ao vivo: falha em MailBridge.detail exibe paneErrorView e recupera no Retry", async (tCtx) => {
  const { painel, page } = mountPanel(tCtx);
  const msg = makeLiveMail("live-42", "Boletim da semana");
  let shouldFail = true;
  let detailCalls = 0;

  State.integrations.integration_mail = {
    id: "integration_mail",
    configured: true,
    error: null,
    data: {
      running: true,
      windows: true,
      backend: "mailcraft",
      unread: 1,
      messages: [msg],
      shown: 1,
      maxShown: 10,
    },
  };

  internals.invoke = async (cmd) => {
    switch (cmd) {
      case "painel_board":
        return { available: true, brain: "ok", mailPersonal: true, cards: [] };
      case "painel_mail_state":
        return "ok";
      case "mail_detail":
        detailCalls += 1;
        if (shouldFail) throw new Error("Timeout");
        return { text: "Corpo do e-mail ao vivo.", attachments: [] };
      case "tasks_state":
        return { items: [], shortcuts: null };
      case "ajudantes_propostas":
        return [];
      default:
        return null;
    }
  };

  painel.setShown(true);
  painel.select("email");
  await flush();

  const row = page
    .find(".pn-row")
    .find((r) => r.textContent.includes("Boletim da semana"));
  assert.ok(row);
  row.fire("click");
  await flush();

  assert.equal(detailCalls, 1);
  assert.equal(page.find(".pn-error").length, 1);
  const retryBtn = buttonByText(page, t("Retry"));
  assert.ok(retryBtn);

  shouldFail = false;
  retryBtn.fire("click");
  await flush();

  assert.equal(detailCalls, 2);
  assert.equal(page.find(".pn-error").length, 0);
  assert.match(page.textContent, /Corpo do e-mail ao vivo\./);
});

test("Conversas: falha em PainelBridge.messages substitui Carregando… por paneErrorView e recupera no Retry", async (tCtx) => {
  const { painel, page } = mountPanel(tCtx);
  const card = makeWaCard("wa-1", "Lia Valverde");
  let shouldFail = true;
  let calls = 0;

  internals.invoke = async (cmd) => {
    switch (cmd) {
      case "painel_board":
        return {
          available: true,
          brain: "ok",
          whatsapp: true,
          cards: [card],
        };
      case "painel_messages":
        calls += 1;
        if (shouldFail) throw "Gateway WhatsApp offline.";
        return {
          more: "",
          messages: [
            {
              id: "m1",
              fromMe: false,
              from: "Lia Valverde",
              text: "Chegou o material?",
              ts: 1_700_000_000_000,
              media: "",
            },
          ],
        };
      case "tasks_state":
        return { items: [], shortcuts: null };
      case "ajudantes_propostas":
        return [];
      default:
        return null;
    }
  };

  painel.setShown(true);
  painel.select("whatsapp");
  await flush();

  assert.equal(calls, 1);
  const messagesBox = page.find(".pn-messages")[0];
  assert.ok(messagesBox);
  assert.ok(
    !messagesBox.textContent.includes(t("Loading…")),
    "messagesView não deve ficar preso em Loading… após falha",
  );
  const alert = messagesBox.find(".pn-error")[0];
  assert.ok(alert);
  assert.equal(alert.getAttribute("role"), "alert");
  assert.match(alert.textContent, /Gateway WhatsApp offline\./);

  shouldFail = false;
  buttonByText(messagesBox, t("Retry")).fire("click");
  await flush();

  assert.equal(calls, 2);
  assert.equal(page.find(".pn-error").length, 0);
  assert.match(page.textContent, /Chegou o material\?/);
});

test("GitHub no painel: Retry dispara github_refresh(pulse) e Settings abre integrations", async (tCtx) => {
  const { painel, page } = mountPanel(tCtx);
  const calls = [];

  State.integrations.integration_github = {
    id: "integration_github",
    configured: true,
    error: "Sem conexão com api.github.com.",
    data: {},
  };

  internals.invoke = async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "tasks_state") return { items: [], shortcuts: null };
    if (cmd === "ajudantes_propostas") return [];
    return null;
  };

  painel.setShown(true);
  painel.select("github");
  await flush();

  const beforeRetry = calls.filter(([cmd]) => cmd === "github_refresh").length;
  const retryBtn = buttonByText(page, t("Retry"));
  const settingsBtn = buttonByText(page, t("Settings"));
  assert.ok(retryBtn);
  assert.ok(settingsBtn);

  retryBtn.fire("click");
  settingsBtn.fire("click");
  await flush();

  const refreshes = calls.filter(([cmd]) => cmd === "github_refresh");
  assert.equal(refreshes.length, beforeRetry + 1);
  assert.deepEqual(refreshes.at(-1)[1], { section: "pulse" });

  const settingsCalls = calls.filter(([cmd]) => cmd === "open_settings_window");
  assert.ok(settingsCalls.some(([, args]) => args?.page === "integrations"));
});

test("Meu dia no painel: exibe Loading… antes da resposta, paneErrorView quando tasks_state falha e recupera no Retry", async (tCtx) => {
  const { painel, page } = mountPanel(tCtx);
  let releaseFirst;
  let attempts = 0;

  internals.invoke = async (cmd) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "ajudantes_propostas") return [];
    if (cmd === "tasks_state") {
      attempts += 1;
      if (attempts === 1) {
        await new Promise((resolve) => {
          releaseFirst = resolve;
        });
        throw new Error("Falha ao abrir banco de tarefas.");
      }
      return { items: [], shortcuts: null };
    }
    return null;
  };

  painel.setShown(true);
  await flush();

  // Antes da primeira resposta chegar, tarefasPane exibe Loading…
  const loadingPane = page.find(".pn-dia-tarefas")[0];
  assert.ok(loadingPane);
  assert.match(loadingPane.textContent, new RegExp(t("Loading…")));

  // Libera a primeira chamada que falha.
  releaseFirst();
  await flush();

  const errorPane = page.find(".pn-dia-tarefas")[0];
  const alert = errorPane.find(".pn-error")[0];
  assert.ok(alert);
  assert.equal(alert.getAttribute("role"), "alert");
  assert.match(
    alert.textContent,
    /Não foi possível concluir a ação no painel\./,
  );

  // Clique em Retry recarrega e exibe o estado vazio honesto.
  buttonByText(errorPane, t("Retry")).fire("click");
  await flush();

  assert.equal(attempts, 2);
  const readyPane = page.find(".pn-dia-tarefas")[0];
  assert.equal(readyPane.find(".pn-error").length, 0);
  assert.match(
    readyPane.textContent,
    new RegExp(t("Nothing late or due today.")),
  );
});

test("tabRenderSignature do Quadro reflete transições de loading, error, ready e erro inline", () => {
  const base = {
    board: null,
    mailState: null,
    proposals: [],
  };
  const sigLoading = tabRenderSignature("quadro", {
    ...base,
    boardStatus: "loading",
    boardError: "",
  });
  const sigErrorA = tabRenderSignature("quadro", {
    ...base,
    boardStatus: "error",
    boardError: "Falha A",
  });
  const sigErrorB = tabRenderSignature("quadro", {
    ...base,
    boardStatus: "error",
    boardError: "Falha B",
  });
  const sigReady = tabRenderSignature("quadro", {
    ...base,
    board: { available: true, brain: "ok", cards: [] },
    boardStatus: "ready",
    boardError: "",
  });
  const sigActionErr = tabRenderSignature("quadro", {
    ...base,
    board: { available: true, brain: "ok", cards: [] },
    boardStatus: "ready",
    boardError: "",
    quadroError: "Falha ao mover cartão.",
  });

  assert.notEqual(sigLoading, sigErrorA);
  assert.notEqual(sigErrorA, sigErrorB);
  assert.notEqual(sigErrorA, sigReady);
  assert.notEqual(sigLoading, sigReady);
  assert.notEqual(sigReady, sigActionErr);
});

test("abaQuadro distingue loading (sem Nothing here), erro inicial com paneErrorView e erro inline sobre quadro carregado", () => {
  setLanguage("pt-BR");
  const noop = () => {};

  const loadingView = abaQuadro({
    boardState: paneLoading(),
    showDone: false,
    busy: false,
    open: noop,
    move: noop,
    toggleDone: noop,
  });
  assert.match(loadingView.textContent, new RegExp(t("Loading…")));
  assert.ok(
    !loadingView.textContent.includes(t("Nothing here")),
    "loading não deve mostrar colunas vazias com Nothing here",
  );
  assert.equal(loadingView.find(".pn-q-col").length, 0);

  let retried = 0;
  const errorView = abaQuadro({
    boardState: paneError("Não foi possível carregar o quadro agora."),
    showDone: false,
    busy: false,
    onRetry: () => {
      retried += 1;
    },
    open: noop,
    move: noop,
    toggleDone: noop,
  });
  const alert = errorView.find(".pn-error")[0];
  assert.ok(alert);
  assert.equal(alert.getAttribute("role"), "alert");
  assert.equal(alert.textContent, "Não foi possível carregar o quadro agora.");
  assert.equal(errorView.find(".pn-q-col").length, 0);
  const retryBtn = buttonByText(errorView, t("Retry"));
  assert.ok(retryBtn);
  assert.ok(retryBtn.classList.contains("primary"));
  const fullBoardBtns = errorView
    .find("button")
    .filter((b) => b.textContent.trim() === t("Full board"));
  assert.ok(
    fullBoardBtns.some((b) => b.classList.contains("secondary")),
    "paneErrorView deve oferecer botão secundário Full board",
  );
  retryBtn.fire("click");
  assert.equal(retried, 1);

  const card = makeWaCard("wa-9", "Helena Costa");
  const inlineErrView = abaQuadro({
    boardState: paneReady({ available: true, brain: "ok", cards: [card] }),
    showDone: false,
    busy: false,
    actionError: "Token expirado ao mover.",
    onRetry: () => {
      retried += 1;
    },
    open: noop,
    move: noop,
    toggleDone: noop,
  });
  assert.equal(
    inlineErrView.find(".pn-q-col").length,
    3,
    "colunas abertas permanecem visíveis em erro de ação",
  );
  assert.match(inlineErrView.textContent, /Helena Costa/);
  const bar = inlineErrView.find(".pn-q-bar")[0];
  const inlineAlert = bar.find(".pn-q-error")[0];
  assert.ok(inlineAlert);
  assert.equal(inlineAlert.getAttribute("role"), "alert");
  assert.equal(inlineAlert.textContent, "Token expirado ao mover.");
  const barRetry = buttonByText(bar, t("Retry"));
  assert.ok(barRetry);
  barRetry.fire("click");
  assert.equal(retried, 2);

  setLanguage("en");
});

test("Quadro no painel: exibe Loading… antes da resposta, paneErrorView em falha inicial e recupera no Retry", async (tCtx) => {
  const { painel, page } = mountPanel(tCtx);
  const pending = [];
  let holdBoard = true;
  let boardCalls = 0;

  internals.invoke = async (cmd) => {
    if (cmd === "painel_board") {
      boardCalls += 1;
      if (holdBoard) {
        await new Promise((resolve) => {
          pending.push(resolve);
        });
        throw "Ponte do quadro indisponível.";
      }
      return {
        available: true,
        brain: "ok",
        cards: [makeWaCard("wa-ok", "Marina Duarte")],
      };
    }
    if (cmd === "tasks_state") return { items: [], shortcuts: null };
    if (cmd === "ajudantes_propostas") return [];
    return null;
  };

  painel.setShown(true);
  painel.select("quadro");
  await flush();

  // Antes da primeira resposta, Quadro exibe Loading… e nunca Nothing here.
  assert.match(page.textContent, new RegExp(t("Loading…")));
  assert.ok(!page.textContent.includes(t("Nothing here")));
  assert.equal(page.find(".pn-q-col").length, 0);

  // Libera as chamadas iniciais que falham.
  while (pending.length > 0) pending.shift()();
  await flush();
  await flush();

  const alert = page.find(".pn-error")[0];
  assert.ok(alert);
  assert.equal(alert.getAttribute("role"), "alert");
  assert.match(
    alert.textContent,
    /Não foi possível concluir a ação no painel\./,
  );

  // Retry recarrega e exibe o cartão.
  const callsBeforeRetry = boardCalls;
  holdBoard = false;
  buttonByText(page, t("Retry")).fire("click");
  await flush();
  await flush();

  assert.ok(boardCalls > callsBeforeRetry);
  assert.equal(page.find(".pn-error").length, 0);
  assert.match(page.textContent, /Marina Duarte/);
});

test("Quadro no painel: falha inicial mostra paneErrorView e Retry recarrega; falha de mover mantém colunas visíveis", async (tCtx) => {
  const { painel, page } = mountPanel(tCtx);
  let failBoard = true;
  let boardCalls = 0;
  let openSettingsPage = null;

  internals.invoke = async (cmd, args) => {
    switch (cmd) {
      case "painel_board":
        boardCalls += 1;
        if (failBoard) throw "Erro inicial no quadro.";
        return {
          available: true,
          brain: "ok",
          cards: [makeWaCard("wa-1", "Renato Alves")],
        };
      case "painel_move":
        throw "Não foi possível mover o cartão.";
      case "open_settings_window":
        openSettingsPage = args?.page ?? null;
        return null;
      case "tasks_state":
        return { items: [], shortcuts: null };
      case "ajudantes_propostas":
        return [];
      default:
        return null;
    }
  };

  painel.setShown(true);
  painel.select("quadro");
  await flush();
  await flush();

  const alert = page.find(".pn-error")[0];
  assert.ok(alert, "paneErrorView deve aparecer em falha inicial do quadro");
  assert.equal(alert.getAttribute("role"), "alert");
  assert.match(
    alert.textContent,
    /Não foi possível concluir a ação no painel\./,
  );
  assert.equal(page.find(".pn-q-col").length, 0);

  // Botão secundário Full board abre a janela kanban.
  const secondaryFullBoard = page
    .find(".pn-error-btn")
    .find(
      (b) =>
        b.classList.contains("secondary") &&
        b.textContent.trim() === t("Full board"),
    );
  assert.ok(secondaryFullBoard);
  secondaryFullBoard.fire("click");
  await flush();
  assert.equal(openSettingsPage, "kanban");

  // Retry recarrega o quadro e mostra as colunas com o cartão.
  const callsBeforeRetry = boardCalls;
  failBoard = false;
  buttonByText(page, t("Retry")).fire("click");
  await flush();
  await flush();
  assert.ok(boardCalls > callsBeforeRetry);
  assert.equal(page.find(".pn-error").length, 0);
  assert.equal(page.find(".pn-q-col").length, 3);
  assert.match(page.textContent, /Renato Alves/);

  // Falha ao mover um cartão mantém as colunas visíveis e exibe erro inline em .pn-q-bar.
  const markDoneBtn = page.find(".pn-q-done")[0];
  assert.ok(markDoneBtn);
  markDoneBtn.fire("click");
  await flush();
  await flush();

  assert.equal(
    page.find(".pn-q-col").length,
    3,
    "colunas continuam visíveis após falha ao mover",
  );
  assert.match(page.textContent, /Renato Alves/);
  const bar = page.find(".pn-q-bar")[0];
  const inlineErr = bar.find(".pn-q-error")[0];
  assert.ok(inlineErr);
  assert.equal(inlineErr.getAttribute("role"), "alert");
  assert.match(
    inlineErr.textContent,
    /Não foi possível concluir a ação no painel\./,
  );
  assert.ok(buttonByText(bar, t("Retry")));
});

test("cotasPane renderiza paneErrorView em indisponivel e controle recolhível + Check again em ausente", () => {
  setLanguage("pt-BR");
  let retries = 0;
  let toggles = 0;

  const unavailable = cotasPane(
    { estado: "indisponivel" },
    {
      onRetry: () => {
        retries += 1;
      },
    },
  );
  const alert = unavailable.find(".pn-error")[0];
  assert.ok(alert);
  assert.equal(alert.getAttribute("role"), "alert");
  const retryBtn = buttonByText(unavailable, t("Retry"));
  assert.ok(retryBtn);
  retryBtn.fire("click");
  assert.equal(retries, 1);

  const absentExpanded = cotasPane(
    { estado: "ausente" },
    {
      collapsed: false,
      onRetry: () => {
        retries += 1;
      },
      onToggleCollapse: () => {
        toggles += 1;
      },
    },
  );
  const collapseBtn = absentExpanded.find(".pn-cotas-toggle")[0];
  assert.ok(collapseBtn);
  assert.equal(collapseBtn.getAttribute("aria-expanded"), "true");
  assert.equal(collapseBtn.textContent.trim(), t("Collapse"));
  const checkAgainBtn = buttonByText(absentExpanded, t("Check again"));
  assert.ok(checkAgainBtn);
  checkAgainBtn.fire("click");
  collapseBtn.fire("click");
  assert.equal(retries, 2);
  assert.equal(toggles, 1);

  const absentCollapsed = cotasPane(
    { estado: "ausente" },
    {
      collapsed: true,
      onToggleCollapse: () => {
        toggles += 1;
      },
    },
  );
  assert.ok(absentCollapsed.classList.contains("pn-cotas-collapsed"));
  const expandBtn = absentCollapsed.find(".pn-cotas-toggle")[0];
  assert.ok(expandBtn);
  assert.equal(expandBtn.getAttribute("aria-expanded"), "false");
  assert.equal(expandBtn.textContent.trim(), t("Expand"));
  assert.equal(absentCollapsed.find(".pn-cotas-aviso").length, 0);
  assert.equal(buttonByText(absentCollapsed, t("Check again")), undefined);

  setLanguage("en");
});

test("Limites do plano no painel: Retry em indisponivel busca apenas openusage_cotas e recupera sem resetar histórico", async (tCtx) => {
  const { painel, page } = mountPanel(tCtx);
  let openusageCalls = 0;
  let agentUsageCalls = 0;
  let resolveRetry;

  internals.invoke = async (cmd) => {
    switch (cmd) {
      case "painel_board":
        return { available: true, brain: "ok", cards: [] };
      case "tasks_state":
        return { items: [], shortcuts: null };
      case "ajudantes_propostas":
        return [];
      case "agent_usage_read":
        agentUsageCalls += 1;
        return { sourceAvailable: true, history: [] };
      case "openusage_cotas":
        openusageCalls += 1;
        if (openusageCalls === 1) throw new Error("OpenUsage timeout");
        return await new Promise((resolve) => {
          resolveRetry = resolve;
        });
      default:
        return null;
    }
  };

  painel.setShown(true);
  painel.select("agentes");
  await flush();
  await flush();

  assert.equal(openusageCalls, 1);
  assert.equal(agentUsageCalls, 1);
  const cotasEl = page.find(".pn-cotas")[0];
  assert.ok(cotasEl);
  const alert = cotasEl.find(".pn-error")[0];
  assert.ok(alert);
  assert.equal(alert.getAttribute("role"), "alert");

  // Clicar em Retry volta para "Lendo o OpenUsage…" e chama apenas openusage_cotas.
  buttonByText(cotasEl, t("Retry")).fire("click");
  await flush();

  assert.equal(openusageCalls, 2);
  assert.equal(
    agentUsageCalls,
    1,
    "Retry de Limites do plano não deve recarregar agent_usage_read",
  );
  assert.match(
    page.find(".pn-cotas")[0].textContent,
    new RegExp(t("Reading the OpenUsage…")),
  );

  // Resposta com conta válida limpa o erro e exibe as janelas.
  resolveRetry({
    estado: "ok",
    contas: [
      {
        provedor: "claude",
        instancia: "claudeAgent_teste",
        janelas: [
          {
            janela: "session",
            livrePct: 75,
            atual: true,
            minutos: 1,
            renovaEm: null,
          },
        ],
      },
    ],
  });
  await flush();

  const readyCotas = page.find(".pn-cotas")[0];
  assert.equal(readyCotas.find(".pn-error").length, 0);
  assert.match(readyCotas.textContent, /Claude Code · claudeAgent_teste/);
  assert.match(readyCotas.textContent, /75 % livre/);
});

test("Limites do plano no painel: estado ausente permite recolher/expandir e Check again chama apenas openusage_cotas", async (tCtx) => {
  const { painel, page } = mountPanel(tCtx);
  let openusageCalls = 0;
  let agentUsageCalls = 0;

  internals.invoke = async (cmd) => {
    switch (cmd) {
      case "painel_board":
        return { available: true, brain: "ok", cards: [] };
      case "tasks_state":
        return { items: [], shortcuts: null };
      case "ajudantes_propostas":
        return [];
      case "agent_usage_read":
        agentUsageCalls += 1;
        return { sourceAvailable: true, history: [] };
      case "openusage_cotas":
        openusageCalls += 1;
        return { estado: "ausente", contas: [] };
      default:
        return null;
    }
  };

  painel.setShown(true);
  painel.select("agentes");
  await flush();
  await flush();

  assert.equal(openusageCalls, 1);
  assert.equal(agentUsageCalls, 1);

  let cotasEl = page.find(".pn-cotas")[0];
  assert.ok(cotasEl);
  assert.ok(buttonByText(cotasEl, t("Check again")));

  // Recolher esconde o aviso e o botão Check again.
  cotasEl.find(".pn-cotas-toggle")[0].fire("click");
  await flush();
  cotasEl = page.find(".pn-cotas")[0];
  assert.ok(cotasEl.classList.contains("pn-cotas-collapsed"));
  assert.equal(cotasEl.find(".pn-cotas-aviso").length, 0);

  // Expandir traz o aviso e o Check again de volta.
  cotasEl.find(".pn-cotas-toggle")[0].fire("click");
  await flush();
  cotasEl = page.find(".pn-cotas")[0];
  assert.ok(!cotasEl.classList.contains("pn-cotas-collapsed"));

  // Check again reconsulta apenas openusage_cotas.
  buttonByText(cotasEl, t("Check again")).fire("click");
  await flush();
  assert.equal(openusageCalls, 2);
  assert.equal(agentUsageCalls, 1);
});
