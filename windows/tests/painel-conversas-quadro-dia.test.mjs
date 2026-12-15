// Três defeitos do painel grande (2026-12-15), com dados sintéticos:
// - Conversas: a opção "Marcar todas como lidas no Lumen" (a da ilha) sumiu da aba. Pede dois cliques e
//   só zera os não lidos da caixa do Lumen; nunca envia nada ao WhatsApp.
// - Meu dia: as tarefas abertas sem data (o "Virar tarefa" cria assim) não apareciam em lugar nenhum.
//   Entram no cartão Tarefas, em "Sem data"; as concluídas e as de outro dia continuam de fora.
// O Quadro (Concluir de cartão do Orbit com a aprovação da ilha) está em painel-quadro-aprovacao.test.mjs.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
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
const { WhatsApp } = await import("../src/core/whatsapp.ts");
const { State } = await import("../src/core/state.ts");
const tasksCore = await import("../src/core/tasks.ts");
const { DEFAULT_SHORTCUT_SETTINGS, todayIsoLocal, formatLocalDate } = tasksCore;
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;

const mounted = [];
const TODAY = new Date();
const at = (days, hour = 10) =>
  new Date(
    TODAY.getFullYear(),
    TODAY.getMonth(),
    TODAY.getDate() - days,
    hour,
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
const waView = (conversations, over = {}) => ({
  on: true,
  link: { state: "connected" },
  conversations,
  unread: 0,
  sending: false,
  sendError: null,
  down: false,
  ...over,
});
const CHATS = [
  row("5500000000001@s.whatsapp.net", "Ana Sintetica", at(0, 9), {
    unread: 2,
    last: msg("l1", at(0, 9), { text: "Chego às 18h?" }),
  }),
  row("5500000000002@s.whatsapp.net", "Bruno Sintetico", at(40), {
    last: msg("l2", at(40), { text: "valeu!", fromMe: true }),
  }),
];

function setup(t, handlers = {}) {
  const before = WhatsApp.view;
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
    for (const p of mounted.splice(0)) p.setShown(false);
    internals.invoke = originalInvoke;
    WhatsApp.view = before;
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

const button = (page, label) =>
  page.find("button").find((b) => b.textContent === label);

// ── Conversas ──

test("Conversas: 'Marcar todas como lidas no Lumen' pede dois cliques, zera a caixa do Lumen e não envia nada ao WhatsApp", async (t) => {
  setLanguage("pt-BR");
  const sent = setup(t, { painel_wa_chats: () => CHATS });
  WhatsApp.view = waView([], { unread: 2 });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();

  const read = () => button(page, "Marcar todas como lidas no Lumen");
  assert.ok(read(), "com não lidos, a opção aparece na aba Conversas");

  read().fire("click");
  await flush();
  assert.equal(
    sent.filter(([cmd]) => cmd === "whatsapp_mark_all_read").length,
    0,
    "o primeiro clique só pede a confirmação",
  );
  assert.ok(
    button(page, "Confirmar: marcar todas como lidas"),
    "o botão troca para a confirmação",
  );

  button(page, "Confirmar: marcar todas como lidas").fire("click");
  await flush();
  assert.equal(
    sent.filter(([cmd]) => cmd === "whatsapp_mark_all_read").length,
    1,
    "o segundo clique zera os não lidos da caixa do Lumen, uma vez",
  );
  const sends = sent.filter(([cmd]) =>
    /^whatsapp_(send|reply|approve)/.test(cmd),
  );
  assert.deepEqual(sends, [], "nenhuma mensagem vai ao WhatsApp");
  assert.match(page.textContent, /marcadas como lidas no Lumen/);
});

test("Conversas: sem nada não lido, a opção de marcar todas não aparece", async (t) => {
  setLanguage("pt-BR");
  setup(t, {
    painel_wa_chats: () => CHATS.map((c) => ({ ...c, unread: 0 })),
  });
  WhatsApp.view = waView([], { unread: 0 });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  assert.equal(button(page, "Marcar todas como lidas no Lumen"), undefined);
});

// ── Meu dia ──

const tarefa = (over = {}) => ({
  id: "t-sintetica",
  text: "Tarefa sintética",
  due: "",
  due_date: null,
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
const snapshot = (items) => ({
  items,
  shortcuts: DEFAULT_SHORTCUT_SETTINGS,
  windows_notifications_available: false,
  voice_ready: false,
  recording: false,
  quarantined_file: null,
});

test("Meu dia: tarefa aberta sem data aparece no cartão Tarefas; concluída e de outro dia ficam de fora", async (t) => {
  setLanguage("pt-BR");
  const hoje = todayIsoLocal();
  const depois = formatLocalDate(new Date(TODAY.getTime() + 5 * 864e5));
  setup(t, {
    tasks_state: () =>
      snapshot([
        tarefa({ id: "t-sem", text: "Sem data sintética" }),
        tarefa({ id: "t-hoje", text: "De hoje sintética", due_date: hoje }),
        tarefa({
          id: "t-feita",
          text: "Feita sintética",
          done: true,
          done_at: "2026-12-11T09:00:00Z",
        }),
        tarefa({ id: "t-depois", text: "Futura sintética", due_date: depois }),
      ]),
  });
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.select("dia");
  await flush();

  const tarefas = page.find(".pn-dia-tarefas")[0];
  assert.ok(tarefas, "o cartão Tarefas está em Meu dia");
  const text = tarefas.textContent;
  assert.match(text, /De hoje sintética/);
  assert.match(text, /Sem data sintética/, "a tarefa sem data entra na lista");
  assert.match(text, /Sem data/, "com o título do grupo");
  assert.doesNotMatch(text, /Feita sintética/, "concluída fica de fora");
  assert.doesNotMatch(text, /Futura sintética/, "de outro dia fica de fora");
});
