// Robustez da aba E-mails do painel grande: erro honesto ao responder e-mail ao vivo,
// estado inline de erro com botão de tentar novamente no resumo e na triagem, e regras de
// layout em painel.css (.pn-flash no fluxo, .pn-triage-why em duas linhas, .pn-senders com wrap).

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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

const { buildPainel } = await import("../src/painel/painel.ts");
const { MailBridge } = await import("../src/core/mail.ts");
const { State } = await import("../src/core/state.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;

const here = dirname(fileURLToPath(import.meta.url));
const PAINEL_CSS = readFileSync(join(here, "../src/painel/painel.css"), "utf8");

const liveMsg = (
  n = 1,
  name = "Clara Fontes",
  subject = "Materiais da oficina",
) => ({
  entryId: `live-${n}`,
  storeId: "mailcraft",
  account: "pessoal@sintetico.test",
  senderName: name,
  address: `${name.toLowerCase().replace(/\s+/g, ".")}@sintetico.test`,
  subject,
  date: 1_700_000_000_000,
  unread: true,
  flagged: false,
  local: "",
});

function setupMail(handlers = {}) {
  const sent = [];
  internals.invoke = async (cmd, args) => {
    sent.push([cmd, args]);
    if (cmd in handlers)
      return typeof handlers[cmd] === "function"
        ? handlers[cmd](args)
        : handlers[cmd];
    switch (cmd) {
      case "painel_quadro":
        return { available: true, brain: "ok", mailPersonal: true, cards: [] };
      case "painel_mail_state":
        return "ok";
      case "ajudantes_propostas":
        return [];
      case "mail_detail":
        return { text: "Corpo sintético da mensagem.", attachments: [] };
      case "tasks_list":
        return [];
      case "tasks_shortcuts_get":
        return null;
      case "ilha_info":
        return null;
      case "usage_today":
        return null;
      case "history_list":
        return [];
      default:
        return null;
    }
  };
  return sent;
}

function mountPanel(t) {
  const savedTasks = State.tasks;
  const savedMail = State.integrations.integration_mail;
  const page = root();
  const painel = buildPainel({ close: () => {}, openConversation: () => {} });
  page.append(painel.el);
  t.after(() => {
    painel.setShown(false);
    internals.invoke = originalInvoke;
    State.tasks = savedTasks;
    if (savedMail === undefined) delete State.integrations.integration_mail;
    else State.integrations.integration_mail = savedMail;
    setLanguage("en");
  });
  setLanguage("pt-BR");
  return { painel, page };
}

function setLiveMail(messages) {
  State.integrations.integration_mail = {
    id: "integration_mail",
    data: {
      running: true,
      windows: true,
      backend: "mailcraft",
      unread: messages.length,
      messages,
      shown: messages.length,
      maxShown: 10,
    },
  };
}

const button = (page, label) =>
  page.find("button").find((b) => b.textContent.trim() === label);

test("MailBridge.openChecked repassa reply=false por padrão e reply=true quando pedido, propagando erros", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const m = liveMsg();
  const calls = [];
  internals.invoke = async (cmd, args) => {
    calls.push([cmd, args]);
    if (args?.reply)
      throw new Error("MailCraft não está aberto com --control.");
  };

  await MailBridge.openChecked(m);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "mail_open");
  assert.equal(calls[0][1].reply, false);

  await assert.rejects(() => MailBridge.openChecked(m, true), /--control/);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][1].reply, true);
});

test("replyLiveMail usa openChecked(m, true), mostra erro real na falha e sucesso apenas quando abre", async (t) => {
  const { painel, page } = mountPanel(t);
  const m = liveMsg(1, "Lia Valverde", "Fotos da oficina");
  let shouldFail = true;
  const sent = setupMail({
    mail_open: () => {
      if (shouldFail) throw new Error("MailCraft offline.");
    },
  });
  setLiveMail([m]);

  painel.setShown(true);
  painel.select("email");
  await flush();

  const row = page
    .find(".pn-row")
    .find((r) => r.textContent.includes("Lia Valverde"));
  assert.ok(row, "linha do e-mail ao vivo deve aparecer");
  row.fire("click");
  await flush();

  const replyBtn = button(page, "Responder em rascunho");
  assert.ok(replyBtn, "botão Responder em rascunho deve existir");
  replyBtn.fire("click");
  await flush();

  const openCalls = sent.filter(([cmd]) => cmd === "mail_open");
  assert.equal(openCalls.length, 1);
  assert.equal(openCalls[0][1].reply, true);

  const flash = page.find(".pn-flash")[0];
  assert.ok(flash.classList.contains("on"), "flash deve estar visível no erro");
  assert.match(
    flash.textContent,
    /Não foi possível abrir o rascunho de resposta\./,
  );
  assert.ok(
    !flash.textContent.includes("Rascunho de resposta aberto"),
    "não pode anunciar sucesso quando falhou",
  );

  shouldFail = false;
  replyBtn.fire("click");
  await flush();
  assert.match(
    flash.textContent,
    /Rascunho de resposta aberto\. Nada foi enviado\./,
  );

  painel.setShown(false);
});

test("summaryView exibe alerta .pn-error com botão Tentar novamente na falha, recupera no retry e limpa ao voltar", async (t) => {
  const { painel, page } = mountPanel(t);
  const m = liveMsg();
  let calls = 0;
  setupMail({
    mail_summarize_inbox: () => {
      calls += 1;
      if (calls === 1) throw new Error("Serviço de resumo indisponível.");
      return {
        summary: "## Prioridades\nResponder Clara hoje.",
        count: 1,
        unread: 1,
        backend: "mailcraft",
        warnings: [],
      };
    },
  });
  setLiveMail([m]);

  painel.setShown(true);
  painel.select("email");
  await flush();

  button(page, "Resumir caixa").fire("click");
  await flush();

  const alert = page.find(".pn-error")[0];
  assert.ok(alert, "summaryView deve renderizar .pn-error");
  assert.equal(alert.getAttribute("role"), "alert");
  assert.match(
    alert.textContent,
    /Não foi possível resumir a caixa de e-mail\./,
  );

  const retryBtn = button(page, "Tentar novamente");
  assert.ok(retryBtn, "summaryView deve oferecer botão de tentar novamente");

  retryBtn.fire("click");
  await flush();
  assert.equal(calls, 2);
  assert.equal(
    page.find(".pn-error").length,
    0,
    "erro deve sumir após retry bem-sucedido",
  );
  assert.match(page.textContent, /Mensagens analisadas: 1/);

  // Nova falha seguida de Voltar à caixa limpa summaryError.
  calls = 0;
  button(page, "Voltar à caixa").fire("click");
  await flush();
  button(page, "Resumir caixa").fire("click");
  await flush();
  assert.equal(page.find(".pn-error").length, 1);
  button(page, "Voltar à caixa").fire("click");
  await flush();
  assert.equal(page.find(".pn-error").length, 0);

  painel.setShown(false);
});

test("triageView exibe alerta .pn-error com retry na falha e renderiza layout em duas linhas no sucesso", async (t) => {
  const { painel, page } = mountPanel(t);
  const m = liveMsg(1, "Clara Fontes", "Materiais da oficina");
  let calls = 0;
  setupMail({
    mail_classify: () => {
      calls += 1;
      if (calls === 1) throw new Error("Falha ao classificar a caixa.");
      return {
        note: null,
        items: [
          {
            message: m,
            category: "importante",
            recommend: "ler",
            reason:
              "Prazo nesta semana para envio dos materiais da oficina com confirmação pendente.",
          },
        ],
      };
    },
  });
  setLiveMail([m]);

  painel.setShown(true);
  painel.select("email");
  await flush();

  button(page, "Fazer triagem").fire("click");
  await flush();

  const alert = page.find(".pn-error")[0];
  assert.ok(alert, "triageView deve renderizar .pn-error");
  assert.equal(alert.getAttribute("role"), "alert");
  assert.match(
    alert.textContent,
    /Não foi possível fazer a triagem dos e-mails\./,
  );

  const retryBtn = button(page, "Tentar novamente");
  assert.ok(retryBtn, "triageView deve oferecer botão de tentar novamente");
  retryBtn.fire("click");
  await flush();

  assert.equal(calls, 2);
  assert.equal(page.find(".pn-error").length, 0);
  const row = page.find(".pn-triage-row")[0];
  assert.ok(row, "linha de triagem deve renderizar");
  assert.equal(row.find(".pn-triage-who").length, 1);
  assert.equal(row.find(".pn-triage-actions").length, 1);
  assert.equal(row.find(".pn-triage-why").length, 1);
  assert.match(row.find(".pn-triage-why")[0].textContent, /Prazo nesta semana/);

  // Nova falha seguida de Voltar à caixa limpa triageError.
  calls = 0;
  button(page, "Voltar à caixa").fire("click");
  await flush();
  button(page, "Fazer triagem").fire("click");
  await flush();
  assert.equal(page.find(".pn-error").length, 1);
  button(page, "Voltar à caixa").fire("click");
  await flush();
  assert.equal(page.find(".pn-error").length, 0);

  painel.setShown(false);
});

test("painel.css mantém .pn-flash no fluxo, empilha .pn-triage-why na linha 2 e faz wrap em .pn-senders", () => {
  const flashBlock = PAINEL_CSS.match(/\.pn-flash\s*\{[^}]*\}/)?.[0] ?? "";
  assert.ok(flashBlock.length > 0, "bloco .pn-flash deve existir");
  assert.ok(
    !/position\s*:\s*absolute/.test(flashBlock),
    ".pn-flash não deve usar position: absolute",
  );
  assert.match(flashBlock, /flex-shrink\s*:\s*0/);
  assert.ok(
    !/\.pn-flash\s*\{\s*top\s*:/.test(PAINEL_CSS),
    "regra estreita absoluta de .pn-flash deve ter sido removida",
  );

  const flashOnBlock =
    PAINEL_CSS.match(/\.pn-flash\.on\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(flashOnBlock, /display\s*:\s*flex/);
  assert.match(flashOnBlock, /padding\s*:/);

  const triageRowBlock =
    PAINEL_CSS.match(/\.pn-triage-row\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(triageRowBlock, /grid-template-rows\s*:\s*auto\s+auto/);

  const triageWhyBlock =
    PAINEL_CSS.match(/\.pn-triage-why\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(triageWhyBlock, /grid-column\s*:\s*2\s*\/\s*-1/);
  assert.match(triageWhyBlock, /grid-row\s*:\s*2/);
  assert.ok(
    !/white-space\s*:\s*nowrap/.test(triageWhyBlock),
    ".pn-triage-why não deve truncar em uma linha",
  );
  assert.ok(
    !/text-overflow\s*:\s*ellipsis/.test(triageWhyBlock),
    ".pn-triage-why não deve usar reticências",
  );

  const sendersBlock = PAINEL_CSS.match(/\.pn-senders\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(sendersBlock, /flex-wrap\s*:\s*wrap/);
  const sendersChipBlock =
    PAINEL_CSS.match(/\.pn-senders\s+\.pn-chip\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(sendersChipBlock, /white-space\s*:\s*nowrap/);
});
