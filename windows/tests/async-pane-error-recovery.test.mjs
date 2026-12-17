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
const { paneErrorView } = await import("../src/painel/pane-error.ts");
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
