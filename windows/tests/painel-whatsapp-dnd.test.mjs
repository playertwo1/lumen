// A aba Conversas do painel grande: a barra "Não perturbe" sempre à vista (ligar pelas durações, ver até
// quando e desligar) e as conversas silenciadas (a lista no fim, com o Reativar; o Silenciar conversa com
// o Desfazer). Dados sintéticos; o mock de invoke é o mesmo da tela de conversas completa.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import ts from "typescript";
import { installFakeDom } from "./fakedom.mjs";
import { internals } from "./tauri.mjs";

installFakeDom();
registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.endsWith("/src/hub/hero.ts")) return loaded;
    return {
      ...loaded,
      format: "module",
      source: ts.transpileModule(String(loaded.source), {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
        },
      }).outputText,
    };
  },
});
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
window.addEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { buildPainel } = await import("../src/painel/painel.ts");
const { State } = await import("../src/core/state.ts");
const { WhatsApp } = await import("../src/core/whatsapp.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
const originalInvoke = internals.invoke;
setLanguage("pt-BR");

const TODAY = new Date();
const at = (days, hour = 10, minute = 0) =>
  new Date(
    TODAY.getFullYear(),
    TODAY.getMonth(),
    TODAY.getDate() - days,
    hour,
    minute,
  ).getTime();
const msg = (id, date, over = {}) => ({
  id,
  chat: "c",
  sender: "s1",
  senderName: "Carla Sintetica",
  text: `texto ${id}`,
  media: { kind: "none" },
  date,
  fromMe: false,
  mentionsMe: false,
  ...over,
});
const row = (id, name, lastActivity, over = {}) => ({
  id,
  name,
  isGroup: false,
  lastActivity,
  unread: 0,
  last: null,
  ...over,
});

const mounted = [];
function mount() {
  const painel = buildPainel({
    closePainel() {},
    decide() {},
    showCardFor() {},
  });
  mounted.push(painel);
  return { painel, page: painel.el };
}
const button = (page, label) =>
  page.find("button").find((b) => b.textContent === label);
const flashText = (page) => page.find(".pn-flash")[0]?.textContent ?? "";
const waView = (conversations, over = {}) => ({
  on: true,
  link: { state: "connected" },
  conversations,
  unread: 0,
  sending: false,
  sendError: null,
  down: false,
  silencedUntil: 0,
  ...over,
});

function setup(t, handlers = {}) {
  const before = WhatsApp.view;
  const sent = [];
  const realCreate = URL.createObjectURL;
  const realRevoke = URL.revokeObjectURL;
  URL.createObjectURL = (blob) => `blob:sintetico/${blob.type}`;
  URL.revokeObjectURL = () => {};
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
    for (const p of mounted.splice(0)) p.setShown(false);
    internals.invoke = originalInvoke;
    URL.createObjectURL = realCreate;
    URL.revokeObjectURL = realRevoke;
    WhatsApp.view = before;
    mock.timers.reset();
    State.mode = "hidden";
  });
  return sent;
}

const sentOf = (sent, cmd) =>
  sent.filter(([name]) => name === cmd).map(([, args]) => args);

const ANA = "5500000000001@s.whatsapp.net";
const CHATS = [
  row(ANA, "Ana Sintetica", at(0, 9), {
    unread: 1,
    last: msg("l1", at(0, 9), { text: "Chego às 18h?" }),
  }),
];

test("a barra Não perturbe aparece desligada, e ao abrir mostra as quatro durações", async (t) => {
  setup(t, { painel_wa_chats: () => CHATS });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  const toggle = button(page, "Não perturbe");
  assert.ok(toggle, "botão Não perturbe");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(button(page, "Desligar"), undefined, "desligado: sem Desligar");
  toggle.fire("click");
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  for (const label of ["1 hora", "8 horas", "Até amanhã", "Até eu reativar"])
    assert.ok(button(page, label), label);
  assert.match(
    page.textContent,
    /As mensagens continuam chegando e ficam como não lidas; nada toca nem aparece na ilha até o fim\./,
  );
});

test("sem conversa nenhuma a barra Não perturbe continua à vista", async (t) => {
  setup(t, { painel_wa_chats: () => [] });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  assert.ok(button(page, "Não perturbe"), "a barra aparece mesmo sem conversa");
});

test("escolher 1 hora envia o silêncio até daqui a uma hora, avisa e o Desfazer manda até 0", async (t) => {
  const sent = setup(t, { painel_wa_chats: () => CHATS });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  button(page, "Não perturbe").fire("click");
  const before = Date.now();
  button(page, "1 hora").fire("click");
  const [args] = sentOf(sent, "whatsapp_set_silence");
  assert.ok(args, "o comando de silêncio saiu");
  assert.ok(args.until > before, "até um horário no futuro");
  assert.ok(
    Math.abs(args.until - (before + 60 * 60 * 1000)) < 5000,
    "uma hora",
  );
  assert.match(flashText(page), /Não perturbe ligado\./);
  assert.ok(button(page, "Desfazer"), "o aviso traz o Desfazer");
  button(page, "Desfazer").fire("click");
  assert.deepEqual(sentOf(sent, "whatsapp_set_silence").at(-1), { until: 0 });
});

test("com o silêncio ligado a barra mostra até quando, e o Desligar envia até 0", async (t) => {
  const sent = setup(t, { painel_wa_chats: () => CHATS });
  WhatsApp.view = waView([], {
    silencedUntil: Date.now() + 2 * 60 * 60 * 1000,
  });
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  assert.match(page.textContent, /Silenciado até \d{2}:\d{2}/);
  assert.equal(
    button(page, "Não perturbe"),
    undefined,
    "ligado: no lugar do botão, o rótulo",
  );
  button(page, "Desligar").fire("click");
  assert.deepEqual(sentOf(sent, "whatsapp_set_silence").at(-1), { until: 0 });
  assert.match(flashText(page), /Não perturbe desligado\./);
});

test("com uma conversa silenciada aparece Silenciadas (1) e Reativar a devolve pelo id", async (t) => {
  const IGNORED = [
    { id: "5500000000003@s.whatsapp.net", name: "Pessoa Teste" },
  ];
  const sent = setup(t, {
    painel_wa_chats: () => CHATS,
    whatsapp_ignored: () => IGNORED,
  });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  const head = button(page, "Silenciadas (1)");
  assert.ok(head, "cabeçalho com a contagem");
  assert.equal(head.getAttribute("aria-expanded"), "false");
  head.fire("click");
  assert.equal(head.getAttribute("aria-expanded"), "true");
  assert.match(page.textContent, /Pessoa Teste/);
  button(page, "Reativar").fire("click");
  await flush();
  assert.deepEqual(sentOf(sent, "whatsapp_unignore"), [
    { chat: "5500000000003@s.whatsapp.net" },
  ]);
  assert.match(flashText(page), /Conversa reativada\./);
  assert.ok(
    sentOf(sent, "whatsapp_ignored").length >= 2,
    "a lista das silenciadas é lida de novo",
  );
});

test("com whatsapp_ignored devolvendo null nada quebra: sem o bloco de silenciadas, a barra e a lista continuam", async (t) => {
  setup(t, { painel_wa_chats: () => CHATS, whatsapp_ignored: () => null });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  assert.equal(page.find(".pn-wa-ignored").length, 0);
  assert.equal(button(page, "Silenciadas (0)"), undefined);
  assert.ok(button(page, "Não perturbe"));
  assert.match(page.textContent, /Ana Sintetica/);
});

test("Silenciar conversa pede a confirmação, e o aviso desfaz pelo whatsapp_unignore", async (t) => {
  const thread = [msg("a1", at(0, 9), { text: "Oi" })];
  const sent = setup(t, {
    painel_wa_chats: () => CHATS,
    painel_wa_conversation: ({ chat }) => ({
      id: chat,
      name: "Ana Sintetica",
      isGroup: false,
      messages: thread,
    }),
  });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  await flush();
  // O primeiro clique só arma (o rótulo passa a "Confirmar: silenciar"); o segundo, no mesmo botão, confirma.
  const ignore = button(page, "Silenciar conversa");
  ignore.fire("click");
  assert.equal(
    sentOf(sent, "whatsapp_ignore").length,
    0,
    "o primeiro clique só arma",
  );
  ignore.fire("click");
  await flush();
  assert.deepEqual(sentOf(sent, "whatsapp_ignore"), [{ chat: ANA }]);
  assert.match(
    flashText(page),
    /Conversa silenciada: não aparece nem avisa mais\./,
  );
  button(page, "Desfazer").fire("click");
  await flush();
  assert.deepEqual(sentOf(sent, "whatsapp_unignore"), [{ chat: ANA }]);
});
