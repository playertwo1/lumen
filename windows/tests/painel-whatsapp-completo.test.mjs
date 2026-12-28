// A aba Conversas do painel com a ligação ao vivo: a lista com todas as conversas e a busca, a conversa
// aberta lida de novo a cada 5 s só com o painel à mostra, foto e áudio dentro da bolha, o separador de
// data, "Gerar resposta" (só põe o texto no campo) e a lógica pura (busca, ordem, dias). Dados sintéticos.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { internals } from "./tauri.mjs";

installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
window.addEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { buildPainel } = await import("../src/painel/painel.ts");
const core = await import("../src/core/painel.ts");
const { State } = await import("../src/core/state.ts");
const { WhatsApp } = await import("../src/core/whatsapp.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const {
  filterChats,
  sortChats,
  groupByDay,
  dayLabel,
  chatTime,
  mergeLive,
  mergeMessages,
  showsAuthor,
  foldSearch,
  rowsFromView,
  LIVE_CHAT_MS,
} = core;

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
const originalInvoke = internals.invoke;
setLanguage("pt-BR");

// Relative to the real today: the panel labels "Hoje" and "Ontem" from the machine's clock.
const TODAY = new Date();
const at = (days, hour = 10, minute = 0) =>
  new Date(
    TODAY.getFullYear(),
    TODAY.getMonth(),
    TODAY.getDate() - days,
    hour,
    minute,
  ).getTime();
const NOW = at(0, 15);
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

// ── Lógica pura ──

test("a busca filtra pelo nome sem acento nem maiúsculas, e por dígitos do número", () => {
  const rows = [
    row("5500000000001@s.whatsapp.net", "Ana Sintética", 1),
    row("5500000000002@s.whatsapp.net", "Bruno", 2),
    row("120363@g.us", "Grupo da Família", 3, { isGroup: true }),
  ];
  assert.deepEqual(
    filterChats(rows, "sintetica").map((r) => r.name),
    ["Ana Sintética"],
  );
  assert.deepEqual(
    filterChats(rows, "  FAMILIA ").map((r) => r.name),
    ["Grupo da Família"],
  );
  assert.equal(filterChats(rows, "").length, 3, "busca vazia: todas");
  assert.deepEqual(
    filterChats(rows, "0000002").map((r) => r.name),
    ["Bruno"],
    "número",
  );
  assert.equal(filterChats(rows, "zzz").length, 0);
  assert.equal(foldSearch("Ação"), "acao");
});

test("a lista vai da atividade mais recente para a mais antiga, com desempate estável, sem mexer na original", () => {
  const rows = [
    row("a", "Zeca", 10),
    row("b", "Ana", 30),
    row("c", "Bia", 30),
    row("d", "Caio", 20),
  ];
  assert.deepEqual(
    sortChats(rows).map((r) => r.id),
    ["b", "c", "d", "a"],
  );
  assert.deepEqual(
    rows.map((r) => r.id),
    ["a", "b", "c", "d"],
  );
});

test("as mensagens se agrupam por dia, cada dia com o seu separador", () => {
  const messages = [
    msg("a", at(9)),
    msg("b", at(1, 9)),
    msg("c", at(1, 20)),
    msg("d", at(0, 8)),
    msg("e", at(0, 9)),
  ];
  const groups = groupByDay(messages, NOW);
  assert.deepEqual(
    groups.map((g) => g.messages.map((m) => m.id).join("")),
    ["a", "bc", "de"],
  );
  assert.equal(groups[1].label, "Ontem");
  assert.equal(groups[2].label, "Hoje");
  assert.match(
    groups[0].label,
    /^\d{2}\/\d{2}\/\d{4}$/,
    "mais de uma semana: a data",
  );
  assert.equal(dayLabel(at(3), NOW).length > 0, true);
  assert.deepEqual(groupByDay([], NOW), []);
});

test("a hora da linha da lista: hora hoje, Ontem, dia da semana, data", () => {
  assert.match(chatTime(at(0, 9, 5), NOW), /^09:05$/);
  assert.equal(chatTime(at(1), NOW), "Ontem");
  assert.match(chatTime(at(10), NOW), /^\d{2}\/\d{2}\/\d{2}$/);
  assert.equal(chatTime(0, NOW), "");
});

test("a lista do gateway junta com o que o cartão pequeno recebeu pelo webhook, e as mensagens se juntam sem repetir", () => {
  const rows = [row("a", "Ana", 100, { unread: 0 }), row("b", "Bia", 50)];
  const view = [
    {
      id: "a",
      name: "Ana",
      isGroup: false,
      messages: [msg("w1", 200)],
      unread: 2,
      lastActivity: 200,
    },
    {
      id: "z",
      name: "Zé",
      isGroup: false,
      messages: [msg("z1", 10)],
      unread: 1,
      lastActivity: 10,
    },
    {
      id: "b",
      name: "Bia",
      isGroup: false,
      messages: [msg("b1", 5)],
      unread: 3,
      lastActivity: 5,
    },
  ];
  const merged = mergeLive(rows, view);
  const by = Object.fromEntries(merged.map((r) => [r.id, r]));
  assert.deepEqual(
    [by.a.unread, by.a.lastActivity, by.a.last.id],
    [2, 200, "w1"],
    "a mensagem nova vale",
  );
  assert.equal(by.z.name, "Zé", "conversa que a lista ainda não tinha");
  assert.deepEqual(
    [by.b.unread, by.b.lastActivity],
    [3, 50],
    "a do gateway é mais nova: só as não lidas",
  );
  assert.equal(rowsFromView(view)[0].last.id, "w1");
  const joined = mergeMessages(
    [msg("m1", 1), msg("m2", 2)],
    [msg("m2", 2, { text: "outra" }), msg("m3", 3)],
    50,
  );
  assert.deepEqual(
    joined.map((m) => m.id),
    ["m1", "m2", "m3"],
  );
  assert.equal(joined[1].text, "texto m2", "vale a leitura do gateway");
  assert.equal(
    mergeMessages(
      Array.from({ length: 60 }, (_, i) => msg(`m${i}`, i)),
      [],
      50,
    ).length,
    50,
  );
});

test("em grupo o nome de quem escreve aparece quando muda o autor; em conversa a dois e nas minhas, nunca", () => {
  const list = [
    msg("1", 1, { sender: "x" }),
    msg("2", 2, { sender: "x" }),
    msg("3", 3, { sender: "y" }),
    msg("4", 4, { fromMe: true }),
    msg("5", 5, { sender: "y" }),
  ];
  assert.deepEqual(
    list.map((_, i) => showsAuthor(list, i, true)),
    [true, false, true, false, true],
  );
  assert.deepEqual(
    list.map((_, i) => showsAuthor(list, i, false)),
    [false, false, false, false, false],
  );
  assert.equal(
    core.liveMediaKind(msg("i", 1, { media: { kind: "image" } })),
    "image",
  );
  assert.equal(
    core.liveMediaKind(msg("v", 1, { media: { kind: "video" } })),
    "video",
  );
  assert.equal(
    core.liveMediaKind(msg("l", 1, { media: { kind: "location" } })),
    null,
    "localização continua como rótulo",
  );
});

// ── A tela ──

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

const CHATS = [
  row("5500000000001@s.whatsapp.net", "Ana Sintetica", at(0, 9), {
    unread: 2,
    last: msg("l1", at(0, 9), { text: "Chego às 18h?" }),
  }),
  row("5500000000002@s.whatsapp.net", "Bruno Sintetico", at(40), {
    last: msg("l2", at(40), { text: "valeu!", fromMe: true }),
  }),
  row("120363@g.us", "Grupo Sintetico", at(2, 8), {
    isGroup: true,
    last: msg("l3", at(2, 8), { text: "reuniao", senderName: "Davi" }),
  }),
];

test("a lista traz todas as conversas do gateway, antigas também, com prévia, hora e bolinha de não lidas", async (t) => {
  setup(t, { painel_wa_chats: () => CHATS });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  const titles = page.find(".pn-row-title").map((n) => n.textContent);
  assert.deepEqual(
    titles,
    ["Ana Sintetica", "Grupo Sintetico", "Bruno Sintetico"],
    "pela última atividade, sem filtro de idade",
  );
  assert.match(page.textContent, /Chego às 18h\?/, "prévia");
  assert.match(
    page.textContent,
    /Davi: reuniao/,
    "em grupo a prévia leva o nome",
  );
  assert.match(page.textContent, /Você: valeu!/);
  assert.equal(page.find(".pn-badge").length, 1);
  assert.match(page.find(".pn-badge")[0].textContent, /^2 novas$/);
  assert.equal(page.find(".pn-avatar").length, 3);
  assert.equal(page.find(".pn-avatar")[0].textContent, "AS");
});

test("a busca do topo filtra a lista por nome e mostra a frase quando nada combina", async (t) => {
  setup(t, { painel_wa_chats: () => CHATS });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  const search = page.find(".pn-search")[0];
  assert.ok(search, "campo de busca");
  search.value = "bruno";
  search.fire("input");
  assert.deepEqual(
    page.find(".pn-row-title").map((n) => n.textContent),
    ["Bruno Sintetico"],
  );
  search.value = "xyz";
  search.fire("input");
  assert.equal(page.find(".pn-row").length, 0);
  assert.match(page.textContent, /Nenhuma conversa corresponde à busca\./);
  search.value = "";
  search.fire("input");
  assert.equal(page.find(".pn-row").length, 3);
});

test("a conversa aberta é lida do gateway, mostra o separador de data, a hora na bolha e o que o dono mandou do celular", async (t) => {
  const thread = [
    msg("a1", at(1, 9), { text: "Bom dia" }),
    msg("a2", at(1, 9, 5), { text: "Respondi pelo celular", fromMe: true }),
    msg("a3", at(0, 9), { text: "Chego às 18h?" }),
  ];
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
  painel.select("whatsapp");
  await flush();
  assert.ok(
    sent.some(
      ([cmd, args]) =>
        cmd === "painel_wa_conversation" &&
        args.chat === "5500000000001@s.whatsapp.net",
    ),
  );
  assert.match(page.textContent, /Respondi pelo celular/);
  assert.deepEqual(
    page.find(".pn-daysep").map((n) => n.textContent),
    ["Ontem", "Hoje"],
  );
  assert.equal(
    page.find(".pn-wmsg").filter((n) => n.classList.contains("me")).length,
    1,
    "a minha à direita",
  );
  assert.equal(page.find(".pn-wmsg").length, 3);
  assert.match(
    page.find(".pn-wtime")[0].textContent,
    /^09:00$/,
    "hora dentro da bolha",
  );
});

test("em grupo a bolha de quem não sou eu leva o nome do autor", async (t) => {
  const thread = [
    msg("g1", at(0, 9), {
      sender: "d@s.whatsapp.net",
      senderName: "Davi",
      text: "oi grupo",
    }),
  ];
  setup(t, {
    painel_wa_chats: () => [CHATS[2]],
    painel_wa_conversation: () => ({
      id: "120363@g.us",
      name: "Grupo Sintetico",
      isGroup: true,
      messages: thread,
    }),
  });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  assert.equal(page.find(".pn-author")[0]?.textContent, "Davi");
});

test("foto e áudio ao vivo viram <img> e <audio> dentro da bolha, pelo comando novo, e vídeo fica como rótulo", async (t) => {
  const thread = [
    msg("p1", at(0, 9), { media: { kind: "image" }, text: "Olha isso" }),
    msg("p2", at(0, 9, 1), { media: { kind: "voice", seconds: 7 }, text: "" }),
    msg("p3", at(0, 9, 2), { media: { kind: "video" }, text: "" }),
  ];
  const media = [];
  setup(t, {
    painel_wa_chats: () => [CHATS[0]],
    painel_wa_conversation: ({ chat }) => ({
      id: chat,
      name: "Ana Sintetica",
      isGroup: false,
      messages: thread,
    }),
    painel_wa_live_media: (args) => {
      media.push(args);
      return args.messageId === "p1"
        ? { mime: "image/png", base64: "iVBORw0KGgo=" }
        : { mime: "audio/ogg", base64: "T2dnUw==" };
    },
  });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  await flush();
  assert.deepEqual(
    media.map((m) => m.messageId).sort(),
    ["p1", "p2"],
    "vídeo não pede mídia",
  );
  assert.deepEqual(
    media[0],
    { chat: "5500000000001@s.whatsapp.net", messageId: media[0].messageId },
    "só o chat e a mensagem vão; o tipo vem do Rust",
  );
  assert.equal(page.find("img").length, 1);
  assert.equal(page.find("audio").length, 1);
  assert.match(page.textContent, /Olha isso/, "a legenda fica embaixo da foto");
  assert.match(page.textContent, /Vídeo/, "vídeo continua como rótulo");
  // O clique na foto abre o zoom, e outro clique fecha.
  page.find("img")[0].fire("click");
  assert.equal(page.find(".pn-zoom").length, 1);
  page.find(".pn-zoom")[0].fire("click");
  assert.equal(page.find(".pn-zoom").length, 0);
});

test("com uma conversa ao vivo escolhida ela é relida a cada 5 s; escondido o painel, nenhum timer", async (t) => {
  let reads = 0;
  const thread = [msg("a1", at(0, 9), { text: "primeira" })];
  setup(t, {
    painel_wa_chats: () => [CHATS[0]],
    painel_wa_conversation: ({ chat }) => {
      reads++;
      return {
        id: chat,
        name: "Ana Sintetica",
        isGroup: false,
        messages: thread,
      };
    },
  });
  mock.timers.enable({ apis: ["setInterval"] });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  assert.equal(painel.timers(), 0);
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  assert.equal(painel.timers(), 2, "o de 20 s e o da conversa ao vivo");
  const first = reads;
  // Chega uma mensagem do celular entre duas leituras: aparece na próxima.
  thread.push(
    msg("a2", at(0, 9, 30), { text: "mandei do celular", fromMe: true }),
  );
  assert.ok(!page.textContent.includes("mandei do celular"));
  mock.timers.tick(LIVE_CHAT_MS);
  await flush();
  assert.equal(reads, first + 1);
  assert.match(page.textContent, /mandei do celular/);
  // Outra aba: o timer curto some.
  painel.select("email");
  assert.equal(painel.timers(), 1);
  painel.select("whatsapp");
  assert.equal(painel.timers(), 2);
  painel.setShown(false);
  assert.equal(painel.timers(), 0, "escondido, nenhum timer");
  mock.timers.tick(LIVE_CHAT_MS * 4);
  await flush();
  assert.equal(reads, first + 2, "nada é lido com o painel escondido");
});

test("duas leituras da conversa ao vivo que se cruzam: a resposta mais velha que chega por último não toma a tela", async (t) => {
  const esperando = [];
  setup(t, {
    painel_wa_chats: () => [CHATS[0]],
    painel_wa_conversation: ({ chat }) =>
      new Promise((resolve) => esperando.push({ chat, resolve })),
  });
  mock.timers.enable({ apis: ["setInterval"] });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  // A leitura de abertura segue pendente quando o tick de 5 s dispara outra.
  mock.timers.tick(LIVE_CHAT_MS);
  await flush();
  assert.ok(esperando.length >= 2, "pelo menos duas leituras em voo");
  const antiga = esperando[0];
  const nova = esperando.at(-1);
  const conversa = (texto) => ({
    id: CHATS[0].id,
    name: "Ana Sintetica",
    isGroup: false,
    messages: [msg("x1", at(0, 9), { text: texto })],
  });
  nova.resolve(conversa("resposta nova"));
  await flush();
  assert.match(page.textContent, /resposta nova/);
  antiga.resolve(conversa("resposta velha"));
  await flush();
  assert.match(
    page.textContent,
    /resposta nova/,
    "a tela segue com a leitura mais nova",
  );
  assert.ok(!page.textContent.includes("resposta velha"));
  painel.setShown(false);
});

test("Gerar resposta põe o texto no campo, mostra Gerando… e nunca envia", async (t) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const thread = [msg("a1", at(0, 9), { text: "Pode mandar o contrato?" })];
  const sent = setup(t, {
    painel_wa_chats: () => [CHATS[0]],
    painel_wa_conversation: ({ chat }) => ({
      id: chat,
      name: "Ana Sintetica",
      isGroup: false,
      messages: thread,
    }),
    painel_wa_generate: async () => {
      await gate;
      return "Mando até sexta.";
    },
  });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  const generate = button(page, "Gerar resposta");
  assert.ok(generate, "botão ao lado do Enviar");
  generate.fire("click");
  await flush();
  assert.ok(button(page, "Gerando…")?.disabled, "enquanto gera");
  assert.deepEqual(
    sent.filter(([cmd]) => cmd === "painel_wa_generate").map(([, a]) => a),
    [{ chat: "5500000000001@s.whatsapp.net" }],
  );
  release();
  await flush();
  assert.equal(page.find("textarea")[0].value, "Mando até sexta.");
  assert.ok(button(page, "Gerar resposta"));
  assert.equal(
    button(page, "Enviar").disabled,
    false,
    "o dono ainda precisa clicar",
  );
  assert.ok(!sent.some(([cmd]) => cmd === "whatsapp_send"), "nada foi enviado");
});

test("Gerar resposta que falha mostra o motivo em palavras e não mexe no campo", async (t) => {
  const thread = [msg("a1", at(0, 9), { text: "Oi" })];
  setup(t, {
    painel_wa_chats: () => [CHATS[0]],
    painel_wa_conversation: ({ chat }) => ({
      id: chat,
      name: "Ana Sintetica",
      isGroup: false,
      messages: thread,
    }),
    painel_wa_generate: () => {
      throw "Sem cota agora: as assinaturas estão abaixo de 10 %. Tente de novo mais tarde.";
    },
  });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  const field = page.find("textarea")[0];
  field.value = "rascunho do dono";
  field.fire("input");
  button(page, "Gerar resposta").fire("click");
  await flush();
  assert.match(page.textContent, /Sem cota agora/);
  assert.equal(page.find("textarea")[0].value, "rascunho do dono");
  assert.ok(button(page, "Gerar resposta"), "pode tentar de novo");
});

test("sem a lista do gateway a aba continua com as conversas do cartão pequeno (como antes)", async (t) => {
  setup(t, {
    painel_wa_chats: () => {
      throw "Não consegui ler as conversas agora.";
    },
  });
  WhatsApp.view = waView([
    {
      id: "5500000000009@s.whatsapp.net",
      name: "Carla Sintetica",
      isGroup: false,
      messages: [msg("w1", at(0, 9), { text: "Chego às 18h?" })],
      unread: 1,
      lastActivity: at(0, 9),
    },
  ]);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  assert.deepEqual(
    page.find(".pn-row-title").map((n) => n.textContent),
    ["Carla Sintetica"],
  );
  assert.match(page.textContent, /Chego às 18h\?/);
});

test("mudança nas conversas não lidas do WhatsApp atualiza o contador da aba mesmo em outra aba ativa", async (t) => {
  setup(t, {
    painel_wa_chats: () => [],
  });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("email");
  await flush();

  const waBadge = () =>
    page.querySelector("#pn-tab-whatsapp")?.find(".pn-tab-badge")[0]
      ?.textContent ?? null;
  const bodyNodeBefore = page.querySelector("#pn-body").firstElementChild;

  assert.equal(waBadge(), null, "sem não lidas, sem contador na aba");

  // Chega uma conversa não lida enquanto o dono está na aba E-mail.
  WhatsApp.view = waView([
    {
      id: "5500000000010@s.whatsapp.net",
      name: "Dora Sintetica",
      isGroup: false,
      messages: [msg("n1", at(0, 10), { text: "Oi!" })],
      unread: 1,
      lastActivity: at(0, 10),
    },
  ]);
  painel.sync();

  assert.equal(waBadge(), "1", "contador da aba WhatsApp atualiza para 1");
  assert.equal(
    page.querySelector("#pn-body").firstElementChild,
    bodyNodeBefore,
    "não redesenha o corpo da aba E-mail ativa",
  );

  // Chega uma segunda conversa não lida.
  WhatsApp.view = waView([
    ...WhatsApp.view.conversations,
    {
      id: "5500000000011@s.whatsapp.net",
      name: "Enzo Sintetico",
      isGroup: false,
      messages: [msg("n2", at(0, 10, 5), { text: "Tudo bem?" })],
      unread: 3,
      lastActivity: at(0, 10, 5),
    },
  ]);
  painel.sync();

  assert.equal(
    waBadge(),
    "2",
    "contador conta conversas com mensagens não lidas",
  );

  // Todas as conversas são lidas: o badge some.
  WhatsApp.view = waView(
    WhatsApp.view.conversations.map((c) => ({ ...c, unread: 0 })),
  );
  painel.sync();

  assert.equal(waBadge(), null, "ao zerar não lidas, o badge é removido");
});

test("enquanto o dono digita na aba Quadro, a mudança do WhatsApp atualiza o contador da aba sem perder o foco", async (t) => {
  setup(t, {
    painel_wa_chats: () => [],
  });
  t.after(() => {
    document.activeElement = document.body;
  });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("quadro");
  await flush();

  const input = page.querySelector("#pn-body").find("input")[0];
  assert.ok(input, "aba Quadro tem um campo de entrada no corpo");
  input.value = "revisar pauta";
  input.focus();
  assert.equal(document.activeElement, input);

  const waBadge = () =>
    page.querySelector("#pn-tab-whatsapp")?.find(".pn-tab-badge")[0]
      ?.textContent ?? null;
  assert.equal(waBadge(), null);

  // Chega uma conversa não lida enquanto o dono digita em Quadro.
  WhatsApp.view = waView([
    {
      id: "5500000000012@s.whatsapp.net",
      name: "Flavia Sintetica",
      isGroup: false,
      messages: [msg("d1", at(0, 11), { text: "Pode falar?" })],
      unread: 1,
      lastActivity: at(0, 11),
    },
  ]);
  painel.sync();

  assert.equal(
    waBadge(),
    "1",
    "contador da aba WhatsApp atualiza mesmo digitando em Quadro",
  );
  assert.equal(
    document.activeElement,
    input,
    "o foco permanece no campo onde o dono digita",
  );
  assert.equal(
    page.querySelector("#pn-body").find("input")[0],
    input,
    "o corpo da aba Quadro não foi redesenhado durante a digitação",
  );
  assert.equal(input.value, "revisar pauta");

  // Ao zerar as não lidas ainda digitando, o badge some e o foco continua no campo.
  WhatsApp.view = waView(
    WhatsApp.view.conversations.map((c) => ({ ...c, unread: 0 })),
  );
  painel.sync();

  assert.equal(waBadge(), null, "badge some ao zerar enquanto digita");
  assert.equal(document.activeElement, input);
});

test("enquanto o dono digita resposta no WhatsApp, o contador da aba atualiza e o corpo só redesenha ao sair do campo", async (t) => {
  const thread = [msg("r1", at(0, 9), { text: "Oi" })];
  setup(t, {
    painel_wa_chats: () => [CHATS[0]],
    painel_wa_conversation: ({ chat }) => ({
      id: chat,
      name: "Ana Sintetica",
      isGroup: false,
      messages: thread,
    }),
  });
  t.after(() => {
    document.activeElement = document.body;
  });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();

  const waBadge = () =>
    page.querySelector("#pn-tab-whatsapp")?.find(".pn-tab-badge")[0]
      ?.textContent ?? null;
  assert.equal(waBadge(), "1", "Ana Sintetica já tem 2 não lidas");

  const field = page.find("textarea")[0];
  assert.ok(field, "campo de resposta aberto");
  field.value = "rascunho em andamento";
  field.focus();

  // Chega outra conversa não lida enquanto o dono digita a resposta.
  WhatsApp.view = waView([
    {
      id: "5500000000013@s.whatsapp.net",
      name: "Gabriel Sintetico",
      isGroup: false,
      messages: [msg("g2", at(0, 11, 5), { text: "Chegou aí?" })],
      unread: 1,
      lastActivity: at(0, 11, 5),
    },
  ]);
  painel.sync();

  assert.equal(
    waBadge(),
    "2",
    "contador da aba atualiza mesmo com o cursor na resposta",
  );
  assert.equal(document.activeElement, field, "foco preservado na resposta");
  assert.ok(
    !page.textContent.includes("Gabriel Sintetico"),
    "o corpo ainda não redesenhou enquanto digita",
  );

  // Ao sair do campo, o st.waDirty dispara o redesenho adiado do corpo.
  field.blur();
  field.fire("blur", { relatedTarget: null });

  assert.match(
    page.textContent,
    /Gabriel Sintetico/,
    "ao largar o foco, o redesenho adiado atualiza a lista",
  );
});

// ── Rascunhos locais por conversa ──

function makeMemoryStorage() {
  const map = new Map();
  return {
    map,
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

function withLocalStorage(t) {
  const prev = globalThis.localStorage;
  const mem = makeMemoryStorage();
  globalThis.localStorage = mem;
  t.after(() => {
    globalThis.localStorage = prev;
  });
  return mem;
}

test("rascunhos por conversa persistem ao trocar de chat, exibem Rascunho: na barra lateral com badge e limpam no Descartar ou espaço em branco", async (t) => {
  const mem = withLocalStorage(t);
  const chatA = CHATS[0]; // Ana Sintetica (unread: 2)
  const chatB = CHATS[1]; // Bruno Sintetico (unread: 0)
  setup(t, {
    painel_wa_chats: () => [chatA, chatB],
    painel_wa_conversation: ({ chat }) => ({
      id: chat,
      name: chat === chatA.id ? chatA.name : chatB.name,
      isGroup: false,
      messages: [msg("m1", at(0, 9), { text: "Oi" })],
    }),
  });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();

  // Sem rascunho inicialmente: sem barra de rascunho nem prefixo.
  assert.equal(page.find(".pn-draft-bar").length, 0);
  assert.equal(page.find(".pn-chat-draft-prefix").length, 0);

  // Digita rascunho em Ana Sintetica.
  let field = page.find("textarea")[0];
  field.value = "Sim, levo os materiais no sábado.";
  field.fire("input");
  assert.equal(page.find(".pn-draft-bar").length, 1);
  assert.match(page.find(".pn-draft-bar")[0].textContent, /Rascunho salvo/);

  // Troca para Bruno Sintetico: Ana preserva o rascunho e exibe "Rascunho:" + badge "2".
  const findRow = (name) =>
    page
      .find(".pn-chat")
      .find((r) => r.find(".pn-row-title")[0]?.textContent === name);
  findRow("Bruno Sintetico").fire("click");
  await flush();

  const anaRow = findRow("Ana Sintetica");
  assert.ok(anaRow.classList.contains("has-draft"));
  assert.equal(
    anaRow.find(".pn-chat-draft-prefix")[0]?.textContent,
    "Rascunho: ",
  );
  assert.match(
    anaRow.find(".pn-row-sub")[0]?.textContent,
    /Rascunho: Sim, levo os materiais no sábado\./,
  );
  assert.match(
    anaRow.find(".pn-badge")[0]?.textContent,
    /^2/,
    "mantém badge de não lidas ao lado do rascunho",
  );

  // Bruno começa vazio; digita um rascunho diferente para Bruno.
  field = page.find("textarea")[0];
  assert.equal(field.value, "");
  assert.equal(page.find(".pn-draft-bar").length, 0);
  field.value = "Combinado, te aviso antes.";
  field.fire("input");

  // Volta para Ana: restaura exatamente o rascunho de Ana, e Bruno exibe Rascunho: na lista.
  findRow("Ana Sintetica").fire("click");
  await flush();
  field = page.find("textarea")[0];
  assert.equal(field.value, "Sim, levo os materiais no sábado.");
  assert.equal(page.find(".pn-draft-bar").length, 1);
  assert.ok(findRow("Bruno Sintetico").classList.contains("has-draft"));
  assert.match(
    findRow("Bruno Sintetico").find(".pn-row-sub")[0]?.textContent,
    /Rascunho: Combinado, te aviso antes\./,
  );

  // Clicar em Descartar limpa o rascunho de Ana, remove barra e prefixo, mas mantém Bruno.
  const discardBtn = page.find(".pn-draft-discard")[0];
  assert.equal(discardBtn.textContent, "Descartar");
  discardBtn.fire("click");
  assert.equal(page.find("textarea")[0].value, "");
  assert.equal(page.find(".pn-draft-bar").length, 0);
  assert.ok(!findRow("Ana Sintetica").classList.contains("has-draft"));
  assert.ok(findRow("Bruno Sintetico").classList.contains("has-draft"));

  // Espaços em branco não criam rascunho nem badge falso.
  field = page.find("textarea")[0];
  field.value = "   \n\t  ";
  field.fire("input");
  assert.equal(page.find(".pn-draft-bar").length, 0);
  findRow("Bruno Sintetico").fire("click");
  await flush();
  assert.ok(!findRow("Ana Sintetica").classList.contains("has-draft"));
  assert.equal(page.find("textarea")[0].value, "Combinado, te aviso antes.");
  assert.equal(mem.map.size, 0, "conversa nunca vai ao localStorage");
});

test("setShown(false) faz flush dos rascunhos locais e setShown(true) reidrata ao reabrir", async (t) => {
  const mem = withLocalStorage(t);
  const chatA = CHATS[0];
  setup(t, {
    painel_wa_chats: () => [chatA],
    painel_wa_conversation: ({ chat }) => ({
      id: chat,
      name: chatA.name,
      isGroup: false,
      messages: [msg("m1", at(0, 9), { text: "Oi" })],
    }),
  });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();

  const field = page.find("textarea")[0];
  field.value = "Rascunho antes de fechar o painel";
  field.fire("input");
  // Fecha imediatamente antes do debounce de 250ms: o rascunho não se perde.
  painel.setShown(false);
  assert.equal(mem.map.size, 0, "conversa nunca vai ao localStorage");

  // Reabre o painel: reidrata o rascunho no campo e na barra lateral.
  painel.setShown(true);
  await flush();
  assert.equal(
    page.find("textarea")[0].value,
    "Rascunho antes de fechar o painel",
  );
  assert.equal(page.find(".pn-draft-bar").length, 1);
  assert.ok(page.find(".pn-chat")[0].classList.contains("has-draft"));
});

test("Gerar resposta salva no chat de origem mesmo se o dono trocar de conversa durante a geração", async (t) => {
  withLocalStorage(t);
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const chatA = CHATS[0];
  const chatB = CHATS[1];
  setup(t, {
    painel_wa_chats: () => [chatA, chatB],
    painel_wa_conversation: ({ chat }) => ({
      id: chat,
      name: chat === chatA.id ? chatA.name : chatB.name,
      isGroup: false,
      messages: [msg("m1", at(0, 9), { text: "Pode confirmar?" })],
    }),
    painel_wa_generate: async () => {
      await gate;
      return "Confirmo sim, até amanhã!";
    },
  });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();

  const findRow = (name) =>
    page
      .find(".pn-chat")
      .find((r) => r.find(".pn-row-title")[0]?.textContent === name);

  // Dispara geração em Ana e troca para Bruno antes de concluir.
  button(page, "Gerar resposta").fire("click");
  await flush();
  findRow("Bruno Sintetico").fire("click");
  await flush();

  release();
  await flush();

  // Bruno continua vazio, mas Ana ganhou o rascunho gerado pela IA.
  assert.equal(page.find("textarea")[0].value, "");
  assert.ok(findRow("Ana Sintetica").classList.contains("has-draft"));
  assert.match(
    findRow("Ana Sintetica").find(".pn-row-sub")[0]?.textContent,
    /Rascunho: Confirmo sim, até amanhã!/,
  );

  // Ao voltar para Ana, o texto gerado está no campo.
  findRow("Ana Sintetica").fire("click");
  await flush();
  assert.equal(page.find("textarea")[0].value, "Confirmo sim, até amanhã!");
});

test("Enviar, silenciar conversa e aprovar cartão limpam apenas o rascunho da conversa alvo", async (t) => {
  const mem = withLocalStorage(t);
  const chatA = CHATS[0];
  const chatB = CHATS[1];
  const card1 = {
    id: "card-wa-1",
    kind: "conversa",
    column: "precisa",
    status: "ready",
    title: "Lia Cartão",
    summary: "Resumo",
    lastTs: at(0, 8),
    draft: "Rascunho sugerido original",
    draftExpiresAt: null,
  };
  let boardCards = [card1];
  const sent = setup(t, {
    painel_board: () => ({ available: true, brain: "ok", cards: boardCards }),
    painel_wa_chats: () => [chatA, chatB],
    painel_wa_conversation: ({ chat }) => ({
      id: chat,
      name: chat === chatA.id ? chatA.name : chatB.name,
      isGroup: false,
      messages: [msg("m1", at(0, 9), { text: "Oi" })],
    }),
    painel_wa_messages: () => ({ messages: [], more: null }),
    whatsapp_send: () => ({ ok: true }),
    whatsapp_ignore: () => ({ ok: true }),
    painel_approve: () => {
      boardCards = [];
      return { available: true, brain: "ok", cards: [] };
    },
  });
  WhatsApp.view = waView([]);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();

  const findRow = (name) =>
    page
      .find(".pn-chat")
      .find((r) => r.find(".pn-row-title")[0]?.textContent === name);

  // Salva rascunho em Ana e em Bruno.
  findRow("Ana Sintetica").fire("click");
  await flush();
  page.find("textarea")[0].value = "Mensagem para Ana";
  page.find("textarea")[0].fire("input");

  findRow("Bruno Sintetico").fire("click");
  await flush();
  page.find("textarea")[0].value = "Mensagem para Bruno";
  page.find("textarea")[0].fire("input");

  // Envia para Bruno: limpa só Bruno, mantém Ana.
  button(page, "Enviar").fire("click");
  await flush();
  assert.ok(sent.some(([cmd]) => cmd === "whatsapp_send"));
  assert.equal(page.find("textarea")[0].value, "");
  assert.ok(!findRow("Bruno Sintetico").classList.contains("has-draft"));
  assert.ok(findRow("Ana Sintetica").classList.contains("has-draft"));

  // Edita rascunho do cartão: só persiste quando difere de shownDraft(card).
  findRow("Lia Cartão").fire("click");
  await flush();
  const cardField = page.find("textarea")[0];
  assert.equal(cardField.value, "Rascunho sugerido original");
  cardField.value = "Rascunho sugerido original";
  cardField.fire("input");
  cardField.fire("blur");
  cardField.value = "Rascunho editado do cartão";
  cardField.fire("input");
  cardField.fire("blur");
  findRow("Ana Sintetica").fire("click");
  await flush();
  findRow("Lia Cartão").fire("click");
  await flush();
  assert.equal(page.find("textarea")[0].value, "Rascunho editado do cartão");

  // Aprovar o cartão limpa o rascunho do cartão e preserva o de Ana.
  button(page, "Aprovar").fire("click");
  await flush();
  assert.ok(findRow("Ana Sintetica").classList.contains("has-draft"));

  // Silenciar Ana limpa o rascunho de Ana.
  findRow("Ana Sintetica").fire("click");
  await flush();
  const silenceToggle = page
    .find("button")
    .find((b) => b.textContent === "Silenciar conversa");
  assert.ok(silenceToggle);
  silenceToggle.fire("click");
  silenceToggle.fire("click");
  await flush();
  assert.ok(!findRow("Ana Sintetica")?.classList.contains("has-draft"));
  assert.equal(mem.map.size, 0, "conversa nunca vai ao localStorage");
});
