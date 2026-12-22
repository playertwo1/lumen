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

test("Meu dia não tem mais Tarefas; Quadro exibe tarefas abertas (hoje, sem data e futuras)", async (t) => {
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

  assert.equal(
    page.find(".pn-dia-tarefas").length,
    0,
    "o cartão Tarefas foi removido de Meu dia",
  );

  painel.select("quadro");
  await flush();
  const quadro = page.find(".pn-quadro")[0];
  assert.ok(quadro, "a aba Quadro está visível");
  const text = quadro.textContent;
  assert.match(text, /De hoje sintética/);
  assert.match(text, /Sem data sintética/, "a tarefa sem data entra no Quadro");
  assert.match(text, /Futura sintética/, "a tarefa futura entra no Quadro");
  assert.doesNotMatch(
    text,
    /Feita sintética/,
    "concluída fica recolhida até Mostrar concluídas",
  );
});

const waitMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("Meu dia: enviar pergunta por opção rápida, Enter ou Responder preserva foco via data-focus-key com aria-disabled e aria-busy", async (t) => {
  setLanguage("pt-BR");
  State.chatHistory = [];
  t.after(() => {
    State.chatHistory = [];
  });

  const pendingResolvers = new Map();
  const sent = setup(t, {
    mochi_pending_questions: () => [
      {
        id: "q-opt",
        text: "Confirmar destino?",
        options: ["Produção", "Homologação"],
        fields: [],
        askedAtMs: 1_700_000_000_000,
      },
      {
        id: "q-enter",
        text: "Qual resumo usar?",
        options: [],
        fields: [],
        askedAtMs: 1_700_000_001_000,
      },
      {
        id: "q-submit",
        text: "Qual etapa seguir?",
        options: [],
        fields: [],
        askedAtMs: 1_700_000_002_000,
      },
    ],
    mochi_answer_question: (args) =>
      new Promise((resolve) => {
        pendingResolvers.set(args.questionId, resolve);
      }),
  });

  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  await flush();

  // 1. Opção rápida mantém foco na mesma tecla data-focus-key durante o envio
  const optCard = page
    .find(".pn-dia-question")
    .find((c) => c.getAttribute("data-question-id") === "q-opt");
  const optBtn = optCard.querySelector(
    '[data-focus-key="dia:question:q-opt:opt:0"]',
  );
  assert.ok(optBtn, "botão de opção possui data-focus-key determinístico");
  optBtn.focus();
  optBtn.fire("click");
  await flush();

  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "dia:question:q-opt:opt:0",
    "foco permanece no botão de opção após redesenho ocupado",
  );
  assert.equal(document.activeElement?.getAttribute("aria-disabled"), "true");
  assert.ok(!document.activeElement?.disabled);
  const optCardBusy = page
    .find(".pn-dia-question")
    .find((c) => c.getAttribute("data-question-id") === "q-opt");
  assert.equal(optCardBusy.getAttribute("aria-busy"), "true");

  // 2. Enter no campo de texto envia e mantém foco no input com readOnly e aria-disabled
  const enterCard = page
    .find(".pn-dia-question")
    .find((c) => c.getAttribute("data-question-id") === "q-enter");
  const enterInput = enterCard.querySelector(
    '[data-focus-key="dia:question:q-enter:input"]',
  );
  assert.ok(enterInput, "input livre possui data-focus-key determinístico");
  enterInput.focus();
  enterInput.value = "Resumo curto";
  enterInput.fire("input");
  const enterEv = enterInput.fire("keydown", { key: "Enter" });
  assert.equal(enterEv.defaultPrevented, true);
  await flush();

  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "dia:question:q-enter:input",
    "foco permanece no campo de texto após envio por Enter",
  );
  assert.equal(document.activeElement?.getAttribute("aria-disabled"), "true");
  assert.equal(document.activeElement?.readOnly, true);

  // Enter repetido no campo ocupado não envia segunda chamada IPC
  const callsBeforeRepeat = sent.filter(
    ([cmd]) => cmd === "mochi_answer_question",
  ).length;
  const repeatEv = document.activeElement.fire("keydown", { key: "Enter" });
  assert.equal(repeatEv.defaultPrevented, true);
  await flush();
  assert.equal(
    sent.filter(([cmd]) => cmd === "mochi_answer_question").length,
    callsBeforeRepeat,
    "Enter enquanto ocupado não duplica envio",
  );

  // 3. Botão Responder mantém foco no botão Enviando… durante o envio
  const submitCard = page
    .find(".pn-dia-question")
    .find((c) => c.getAttribute("data-question-id") === "q-submit");
  const submitInput = submitCard.querySelector(
    '[data-focus-key="dia:question:q-submit:input"]',
  );
  submitInput.value = "Próximo passo";
  submitInput.fire("input");
  const submitBtn = submitCard.querySelector(
    '[data-focus-key="dia:question:q-submit:submit"]',
  );
  assert.ok(submitBtn, "botão Responder possui data-focus-key determinístico");
  submitBtn.focus();
  submitBtn.fire("click");
  await flush();

  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "dia:question:q-submit:submit",
    "foco permanece no botão Responder/Enviando… após redesenho ocupado",
  );
  assert.equal(document.activeElement?.textContent.trim(), "Enviando…");
  assert.equal(document.activeElement?.getAttribute("aria-disabled"), "true");
  assert.ok(!document.activeElement?.disabled);

  for (const resolve of pendingResolvers.values()) resolve({ text: "" });
  await flush();
  await flush();
});

test("Meu dia: controles estruturados com aria-disabled bloqueiam clique, teclado e mutação de valor enquanto ocupados", async (t) => {
  setLanguage("pt-BR");
  State.chatHistory = [];
  t.after(() => {
    State.chatHistory = [];
  });

  let resolveAnswer;
  const sent = setup(t, {
    mochi_pending_questions: () => [
      {
        id: "q-struct-busy",
        text: "Configurar envio",
        options: [],
        fields: [
          {
            id: "canais",
            rotulo: "Canais",
            tipo: "escolha_multipla",
            obrigatorio: true,
            opcoes: ["WhatsApp", "E-mail"],
          },
          {
            id: "formato",
            rotulo: "Formato",
            tipo: "escolha_unica",
            obrigatorio: true,
            opcoes: ["PDF", "CSV"],
          },
          {
            id: "limite",
            rotulo: "Limite",
            tipo: "numero",
            obrigatorio: true,
            min: 1,
            max: 10,
          },
        ],
        askedAtMs: 1_700_000_000_000,
      },
    ],
    mochi_answer_question: () =>
      new Promise((resolve) => {
        resolveAnswer = resolve;
      }),
    mochi_cancel_question: () => true,
  });

  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  await flush();

  const card = page.find(".pn-dia-question")[0];
  const cb0 = card.querySelector(
    '[data-focus-key="dia:question:q-struct-busy:field:canais:opt:0"]',
  );
  const sel = card.querySelector(
    '[data-focus-key="dia:question:q-struct-busy:field:formato"]',
  );
  const num = card.querySelector(
    '[data-focus-key="dia:question:q-struct-busy:field:limite"]',
  );
  const submitBtn = card.querySelector(
    '[data-focus-key="dia:question:q-struct-busy:submit"]',
  );
  assert.ok(cb0 && sel && num && submitBtn);

  cb0.checked = true;
  cb0.fire("change");
  sel.value = "PDF";
  sel.fire("change");
  num.value = "3";
  num.fire("input");
  submitBtn.focus();
  submitBtn.fire("click");
  await flush();

  const busyCard = page.find(".pn-dia-question")[0];
  const busyCb = busyCard.querySelector(
    '[data-focus-key="dia:question:q-struct-busy:field:canais:opt:0"]',
  );
  const busySel = busyCard.querySelector(
    '[data-focus-key="dia:question:q-struct-busy:field:formato"]',
  );
  const busyNum = busyCard.querySelector(
    '[data-focus-key="dia:question:q-struct-busy:field:limite"]',
  );
  const busySubmit = busyCard.querySelector(
    '[data-focus-key="dia:question:q-struct-busy:submit"]',
  );
  const busyCancel = busyCard.querySelector(
    '[data-focus-key="dia:question:q-struct-busy:cancel"]',
  );

  assert.equal(busyCb.getAttribute("aria-disabled"), "true");
  assert.ok(!busyCb.disabled);
  assert.equal(busySel.getAttribute("aria-disabled"), "true");
  assert.ok(!busySel.disabled);
  assert.equal(busyNum.getAttribute("aria-disabled"), "true");
  assert.equal(busyNum.readOnly, true);

  // Checkbox bloqueia clique, teclado e restaura valor em change
  const cbClick = busyCb.fire("click");
  assert.equal(cbClick.defaultPrevented, true);
  const cbSpace = busyCb.fire("keydown", { key: " " });
  assert.equal(cbSpace.defaultPrevented, true);
  busyCb.checked = true;
  const cbChange = busyCb.fire("change");
  assert.equal(cbChange.defaultPrevented, true);
  assert.equal(busyCb.checked, false, "checkbox restaura estado anterior");

  // Select bloqueia mousedown, clique, teclado e restaura valor em change
  assert.equal(busySel.fire("mousedown").defaultPrevented, true);
  assert.equal(busySel.fire("click").defaultPrevented, true);
  assert.equal(
    busySel.fire("keydown", { key: "ArrowDown" }).defaultPrevented,
    true,
  );
  busySel.value = "CSV";
  const selChange = busySel.fire("change");
  assert.equal(selChange.defaultPrevented, true);
  assert.equal(busySel.value, "", "select restaura valor anterior");

  // Input numérico ocupado bloqueia mutação em input
  busyNum.value = "9";
  busyNum.fire("input");
  assert.equal(busyNum.value, "", "input numérico restaura valor anterior");

  // Botões ocupados não duplicam envio nem cancelam
  busySubmit.fire("click");
  busyCancel.fire("click");
  await flush();
  assert.equal(
    sent.filter(([cmd]) => cmd === "mochi_answer_question").length,
    1,
  );
  assert.equal(
    sent.filter(([cmd]) => cmd === "mochi_cancel_question").length,
    0,
  );

  resolveAnswer({ text: "" });
  await flush();
  await flush();
});

test("Meu dia: resposta inline usa role='status' com aria-live='off', anuncia uma vez na região educada sem roubar foco e restaura foco ao fechar ou cancelar", async (t) => {
  setLanguage("pt-BR");
  State.chatHistory = [];
  t.after(() => {
    State.chatHistory = [];
  });

  const longReply = `${"Resumo detalhado da publicação concluída com sucesso. ".repeat(6)}Fim.`;
  let resolveAnswer;
  setup(t, {
    mochi_pending_questions: () => [
      {
        id: "q-reply-a11y",
        text: "Qual ramo publicar?",
        options: ["main"],
        fields: [],
        askedAtMs: 1_700_000_000_000,
      },
      {
        id: "q-next-a11y",
        text: "Confirmar aviso?",
        options: ["Sim"],
        fields: [],
        askedAtMs: 1_700_000_001_000,
      },
    ],
    mochi_answer_question: () =>
      new Promise((resolve) => {
        resolveAnswer = resolve;
      }),
    mochi_cancel_question: () => true,
  });

  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  await flush();

  const optMain = page.querySelector(
    '[data-focus-key="dia:question:q-reply-a11y:opt:0"]',
  );
  optMain.focus();
  optMain.fire("click");
  await flush();

  // Usuário move foco para a aba ativa antes da resposta chegar: resposta não pode roubar foco
  const activeTabBefore = page.querySelector(".pn-tab.on");
  activeTabBefore.focus();
  assert.equal(document.activeElement, activeTabBefore);

  resolveAnswer({ text: longReply });
  await flush();
  await flush();
  await waitMs(70);

  const replyCard = page.find(".pn-dia-question-reply")[0];
  assert.ok(replyCard, "cartão de resposta aparece");
  assert.equal(replyCard.getAttribute("role"), "status");
  assert.equal(replyCard.getAttribute("aria-live"), "off");

  const openChatBtn = replyCard.querySelector(
    '[data-focus-key="dia:question-reply:open-chat"]',
  );
  const dismissBtn = replyCard.querySelector(
    '[data-focus-key="dia:question-reply:dismiss"]',
  );
  assert.ok(openChatBtn && dismissBtn, "botões da resposta têm data-focus-key");

  // Foco permaneceu na aba ativa sem ser roubado pela resposta
  assert.equal(
    document.activeElement,
    page.querySelector(".pn-tab.on"),
    "resposta do assistente não rouba o foco atual",
  );

  // Região viva educada anunciou resumo limitado com prefixo
  const politeRegion = document.body.querySelector(
    '[data-live-region="polite"]',
  );
  assert.ok(politeRegion, "região viva educada montada");
  assert.match(
    politeRegion.textContent,
    /^Resposta do assistente: Resumo detalhado/,
  );
  assert.ok(
    politeRegion.textContent.endsWith("…"),
    "anúncio longo é limitado com reticências",
  );
  assert.ok(
    politeRegion.textContent.length <= "Resposta do assistente: ".length + 200,
    "anúncio mantém tamanho limitado",
  );

  // Fechar resposta com outra pergunta em Precisa de você move foco para a próxima pergunta
  dismissBtn.focus();
  dismissBtn.fire("click");
  await flush();
  assert.equal(page.find(".pn-dia-question-reply").length, 0);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "dia:question:q-next-a11y:opt:0",
    "Fechar move foco para o próximo controle em Precisa de você",
  );

  // Cancelar a última pergunta em Precisa de você move foco para a aba ativa Meu dia (nunca document.body)
  const cancelLast = page.querySelector(
    '[data-focus-key="dia:question:q-next-a11y:cancel"]',
  );
  assert.ok(cancelLast);
  cancelLast.focus();
  cancelLast.fire("click");
  await flush();
  await flush();

  assert.equal(page.find(".pn-dia-question").length, 0);
  assert.notEqual(document.activeElement, document.body);
  assert.equal(
    document.activeElement,
    page.querySelector(".pn-tab.on"),
    "sem controles restantes em Precisa de você, foco vai para a aba ativa",
  );
});
