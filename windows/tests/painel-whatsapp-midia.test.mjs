// Foto e áudio do WhatsApp no painel: a imagem vira <img>, o áudio vira <audio>, no máximo 2 downloads
// ao mesmo tempo, o cache não rebaixa e esconder o painel revoga os object URLs. Dados sintéticos.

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

const { buildPainel, REFRESH_MS } = await import("../src/painel/painel.ts");
const { ensureLiveRegions } = await import("../src/core/live-region.ts");
const { getFocusable } = await import("../src/views/a11y.ts");
const { State } = await import("../src/core/state.ts");
const { WhatsApp } = await import("../src/core/whatsapp.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
const originalInvoke = internals.invoke;
setLanguage("pt-BR");

const waView = (conversations) => ({
  on: true,
  link: { state: "connected" },
  conversations,
  unread: 1,
  sending: false,
  sendError: null,
  down: false,
});
const card = (id, title) => ({
  id,
  kind: "conversa",
  column: "precisa",
  title,
  group: false,
  summary: "x",
  summaryParts: [{ kind: "text", text: "x" }],
  sources: [],
  draft: "",
  draftExpiresAt: 0,
  receipt: null,
  lastTs: 1,
  status: "ready",
  moveToken: "t",
  mail: null,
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

function cleanup(t) {
  const before = WhatsApp.view;
  t.after(() => {
    for (const p of mounted.splice(0)) p.setShown(false);
    internals.invoke = originalInvoke;
    WhatsApp.view = before;
    mock.timers.reset();
    State.mode = "hidden";
  });
}

const PNG = "iVBORw0KGgo="; // só o cabeçalho: o painel não decodifica a imagem
const msg = (id, media, text) => ({
  id,
  fromMe: false,
  from: "Carla Sintetica",
  text,
  ts: 1_700_000_000_000 + Number(id.slice(1)),
  media,
});
const ID = "0123456789abcdef";

function setup(t, messages, media) {
  cleanup(t);
  WhatsApp.view = waView([]);
  const urls = { made: [], revoked: [] };
  const realCreate = URL.createObjectURL;
  const realRevoke = URL.revokeObjectURL;
  URL.createObjectURL = (blob) => {
    const u = `blob:sintetico/${urls.made.length}/${blob.type}`;
    urls.made.push(u);
    return u;
  };
  URL.revokeObjectURL = (u) => urls.revoked.push(u);
  t.after(() => {
    URL.createObjectURL = realCreate;
    URL.revokeObjectURL = realRevoke;
  });
  const calls = { media: [], active: 0, peak: 0, messages: 0 };
  const waits = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "painel_board")
      return {
        available: true,
        brain: "ok",
        cards: [card(ID, "Carla Sintetica")],
      };
    if (cmd === "painel_mail_state") return "ok";
    if (cmd === "painel_messages") {
      calls.messages++;
      return { messages, more: "" };
    }
    if (cmd === "painel_wa_media") {
      calls.media.push(args.messageId);
      calls.active++;
      calls.peak = Math.max(calls.peak, calls.active);
      const r = media(args.messageId);
      await new Promise((resolve) => waits.push(resolve));
      calls.active--;
      if (r instanceof Error) throw r;
      return r;
    }
    return undefined;
  };
  const release = async () => {
    while (waits.length) waits.shift()();
    await flush();
  };
  return { urls, calls, release };
}

test("a foto vira <img> na bolha, o áudio vira <audio>, e a legenda fica embaixo", async (t) => {
  const { calls, release } = setup(
    t,
    [
      msg("m1", "image", "Olha isso"),
      msg("m2", "voice", "[áudio]"),
      msg("m3", "", "só texto"),
    ],
    (id) =>
      id === "m1"
        ? { mime: "image/png", base64: PNG }
        : { mime: "audio/ogg", base64: "T2dnUw==" },
  );
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  assert.match(
    page.textContent,
    /Olha isso/,
    "antes de carregar, o texto de sempre",
  );
  assert.match(page.textContent, /\[áudio\]/);
  await release();
  await release();
  const img = page.find("img")[0];
  assert.ok(img, "a foto virou <img>");
  assert.equal(img.getAttribute("src"), "blob:sintetico/0/image/png");
  const audio = page.find("audio")[0];
  assert.ok(audio, "o áudio virou <audio>");
  assert.equal(audio.getAttribute("preload"), "none");
  assert.equal(audio.getAttribute("controls"), "");
  assert.match(page.textContent, /Olha isso/, "a legenda continua embaixo");
  assert.doesNotMatch(
    page.textContent,
    /\[áudio\]/,
    "o rótulo sozinho não se repete",
  );
  assert.match(page.textContent, /só texto/);
  assert.deepEqual(
    calls.media.sort(),
    ["m1", "m2"],
    "mensagem de texto não pede mídia",
  );
});

test("no máximo 2 downloads ao mesmo tempo e a mídia já baixada não é pedida de novo", async (t) => {
  const many = ["m1", "m2", "m3", "m4", "m5"].map((id) =>
    msg(id, "image", "[imagem]"),
  );
  const { calls, release } = setup(t, many, () => ({
    mime: "image/png",
    base64: PNG,
  }));
  mock.timers.enable({ apis: ["setInterval"] });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  assert.equal(calls.media.length, 2, "só 2 começam");
  for (let i = 0; i < 4; i++) await release();
  assert.equal(calls.media.length, 5);
  assert.equal(calls.peak, 2);
  const first = page.find("img")[0];
  mock.timers.tick(REFRESH_MS);
  await flush();
  await release();
  assert.equal(calls.media.length, 5, "o refresh não rebaixa");
  assert.equal(page.find("img").length, 5);
  assert.equal(page.find("img")[0], first, "a mesma imagem: não pisca");
});

test("falha mantém o rótulo, e esconder o painel revoga os URLs e limpa o cache", async (t) => {
  const { urls, calls, release } = setup(
    t,
    [msg("m1", "image", "[imagem]"), msg("m2", "sticker", "[figurinha]")],
    (id) =>
      id === "m1"
        ? { mime: "image/png", base64: PNG }
        : new Error("ponte fora"),
  );
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  await release();
  await release();
  assert.equal(page.find("img").length, 1, "só a que carregou");
  assert.match(
    page.textContent,
    /\[figurinha\]/,
    "a que falhou fica com o rótulo",
  );
  assert.equal(urls.made.length, 1);
  painel.setShown(false);
  assert.deepEqual(urls.revoked, urls.made, "todo URL foi revogado");
  assert.equal(page.find("img").length, 0);
  // Mostrar de novo recomeça: o cache foi limpo, então baixa outra vez.
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  assert.equal(calls.media.length, 4, "nada ficou guardado");
  painel.setShown(false);
});

test("uma resposta de mídia que chega depois de esconder o painel não cria URL", async (t) => {
  const { urls, release } = setup(t, [msg("m1", "image", "[imagem]")], () => ({
    mime: "image/png",
    base64: PNG,
  }));
  const { painel } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  painel.setShown(false);
  await release();
  assert.equal(urls.made.length, 0);
});

test("um redesenho não puxa para o fim quem subiu para ler", async (t) => {
  setup(t, [msg("m1", "", "oi")], () => null);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  const thread = () => page.querySelector(".pn-messages");
  const before = thread();
  before.scrollHeight = 1000;
  before.clientHeight = 200;
  before.scrollTop = 100;
  WhatsApp.view = { ...waView([]), sending: true };
  painel.sync();
  assert.notEqual(thread(), before, "a lista foi redesenhada");
  assert.equal(thread().scrollTop, 100);
});

test("com o não perturbe, o Meu dia mostra a não lida que o Rust aponta", async (t) => {
  setup(t, [], () => null);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("dia");
  await flush();
  assert.doesNotMatch(page.textContent, /Dora Sintetica/);
  WhatsApp.view = {
    ...waView([]),
    unread: 0,
    silencedUntil: 253402300799000,
    pending: [
      {
        id: "5500000000009@s.whatsapp.net",
        name: "Dora Sintetica",
        isGroup: false,
        unread: 1,
        lastActivity: 1_700_000_000_000,
      },
    ],
  };
  painel.sync();
  await flush();
  assert.match(page.textContent, /Dora Sintetica/);
});

test("vídeo, documento e foto antiga só carregam quando pedidos, e a falha oferece tentar de novo", async (t) => {
  const seen = [];
  globalThis.IntersectionObserver = class {
    constructor(fn) {
      this.fn = fn;
    }
    observe(el) {
      seen.push(() => this.fn([{ isIntersecting: true, target: el }]));
    }
    unobserve() {}
    disconnect() {}
  };
  t.after(() => delete globalThis.IntersectionObserver);
  setup(t, [], () => null);
  const calls = [];
  const chat = "5500000000009@s.whatsapp.net";
  const live = (id, media) => ({
    id,
    chat,
    sender: chat,
    senderName: "Dora Sintetica",
    text: "",
    media,
    date: 1_700_000_000_000 + Number(id.slice(1)),
    fromMe: false,
    mentionsMe: false,
  });
  const messages = [
    live("m0", { kind: "image" }),
    live("m1", { kind: "video" }),
    live("m2", { kind: "document", name: "nota.pdf" }),
    ...Array.from({ length: 12 }, (_, i) =>
      live(`m${i + 3}`, { kind: "image" }),
    ),
  ];
  let videoFails = true;
  internals.invoke = async (cmd, args) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_wa_chats")
      return [
        {
          id: chat,
          name: "Dora Sintetica",
          isGroup: false,
          lastActivity: 1,
          unread: 0,
          last: null,
        },
      ];
    if (cmd === "painel_wa_conversation")
      return { id: chat, name: "Dora Sintetica", isGroup: false, messages };
    if (cmd === "painel_wa_save_document") {
      calls.push(`doc:${args.messageId}`);
      return true;
    }
    if (cmd === "painel_wa_live_media") {
      calls.push(args.messageId);
      if (args.messageId === "m1" && videoFails) throw new Error("expirou");
      return args.messageId === "m1"
        ? { mime: "video/mp4", base64: "AAAA" }
        : { mime: "image/png", base64: PNG };
    }
    return undefined;
  };
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  for (let i = 0; i < 8; i++) await flush();
  assert.equal(calls.length, 12, "só as 12 fotos mais recentes de saída");
  assert.ok(!calls.includes("m0") && !calls.includes("m1"));
  const button = (text) =>
    page.find("button").find((b) => b.textContent === text);
  for (const run of seen.splice(0)) run();
  await flush();
  assert.ok(calls.includes("m0"), "a foto antiga carrega ao aparecer");
  button("Carregar vídeo").fire("click");
  await flush();
  assert.ok(button("Tentar de novo"), "a falha fica à vista no balão");
  videoFails = false;
  button("Tentar de novo").fire("click");
  await flush();
  assert.equal(page.find("video").length, 1);
  button("Salvar como").fire("click");
  await flush();
  assert.ok(calls.includes("doc:m2"));
  assert.match(page.textContent, /Salvo\./);
});

test("a transcrição de um áudio recebido aparece no balão junto do player", async (t) => {
  setup(t, [], () => null);
  const chat = "5500000000009@s.whatsapp.net";
  internals.invoke = async (cmd) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_wa_conversation")
      return {
        id: chat,
        name: "Dora Sintetica",
        isGroup: false,
        messages: [
          {
            id: "m1",
            chat,
            sender: chat,
            senderName: "Dora Sintetica",
            text: "[áudio] frase sintética",
            media: { kind: "voice", seconds: null },
            date: 1_700_000_000_000,
            fromMe: false,
            mentionsMe: false,
          },
        ],
      };
    if (cmd === "painel_wa_chats")
      return [
        {
          id: chat,
          name: "Dora Sintetica",
          isGroup: false,
          lastActivity: 1,
          unread: 0,
          last: null,
        },
      ];
    if (cmd === "painel_wa_live_media")
      return { mime: "audio/ogg", base64: "T2dnUw==" };
    return undefined;
  };
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  for (let i = 0; i < 6; i++) await flush();
  assert.equal(page.find("audio").length, 1);
  assert.match(page.textContent, /frase sintética/);
});

test("a foto do contato entra na lista e no cabeçalho com um pedido só; sem foto ficam as iniciais", async (t) => {
  const { urls } = setup(t, [], () => null);
  const ids = ["5500000000009@s.whatsapp.net", "5500000000008@s.whatsapp.net"];
  const asked = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_wa_chats")
      return ids.map((id, i) => ({
        id,
        name: i ? "Elis Sintetica" : "Dora Sintetica",
        isGroup: false,
        lastActivity: 2 - i,
        unread: 0,
        last: null,
      }));
    if (cmd === "painel_wa_conversation")
      return {
        id: args.chat,
        name: "Dora Sintetica",
        isGroup: false,
        messages: [],
      };
    if (cmd === "painel_wa_avatar") {
      asked.push(args.chat);
      return args.chat === ids[0] ? { mime: "image/png", base64: PNG } : null;
    }
    return undefined;
  };
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  for (let i = 0; i < 8; i++) await flush();
  assert.deepEqual(asked.sort(), [...ids].sort(), "um pedido por conversa");
  assert.equal(urls.made.length, 1);
  assert.equal(page.find("img").length, 2, "na linha e no cabeçalho");
  assert.match(page.textContent, /ES/, "sem foto, as iniciais");
});

test("abrir a aba GitHub pede o pulso e a sua atividade", async (t) => {
  setup(t, [], () => null);
  const sections = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "github_refresh") sections.push(args.section);
    return undefined;
  };
  const { painel } = mount();
  painel.setShown(true);
  painel.select("github");
  await flush();
  assert.deepEqual(sections.sort(), ["activity", "pulse"]);
});

test("carregar, tentar de novo e salvar preservam o foco no slot e anunciam status e erro em live regions persistentes", async (t) => {
  const { ensureLiveRegions } = await import("../src/core/live-region.ts");
  setup(t, [], () => null);
  const regions = ensureLiveRegions(document);
  assert.ok(regions, "regiões live persistentes montadas");

  const chat = "5500000000009@s.whatsapp.net";
  const waits = [];
  let videoFails = true;
  internals.invoke = async (cmd, args) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_wa_chats")
      return [
        {
          id: chat,
          name: "Dora Sintetica",
          isGroup: false,
          lastActivity: 1,
          unread: 0,
          last: null,
        },
      ];
    if (cmd === "painel_wa_conversation")
      return {
        id: chat,
        name: "Dora Sintetica",
        isGroup: false,
        messages: [
          {
            id: "m1",
            chat,
            sender: chat,
            senderName: "Dora Sintetica",
            text: "",
            media: { kind: "video" },
            date: 1_700_000_000_001,
            fromMe: false,
            mentionsMe: false,
          },
          {
            id: "m2",
            chat,
            sender: chat,
            senderName: "Dora Sintetica",
            text: "",
            media: { kind: "document", name: "relatorio.pdf" },
            date: 1_700_000_000_002,
            fromMe: false,
            mentionsMe: false,
          },
        ],
      };
    if (cmd === "painel_wa_live_media") {
      await new Promise((resolve) => waits.push(resolve));
      if (args.messageId === "m1" && videoFails) throw new Error("expirou");
      return { mime: "video/mp4", base64: "AAAA" };
    }
    if (cmd === "painel_wa_save_document") {
      await new Promise((resolve) => waits.push(resolve));
      return true;
    }
    return undefined;
  };

  const releaseNext = async () => {
    const fn = waits.shift();
    if (fn) fn();
    await new Promise((resolve) => setTimeout(resolve, 70));
  };

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  for (let i = 0; i < 6; i++) await flush();

  const slots = page.find(".pn-media-slot");
  assert.equal(slots.length, 2);
  const videoSlot = slots[0];
  const docSlot = slots[1];
  assert.equal(videoSlot.getAttribute("tabindex"), null);
  const videoStatus = videoSlot.querySelector(".pn-media-status");
  assert.ok(videoStatus, "container de status persistente montado");

  // Ativar "Carregar vídeo" pelo teclado mantém foco no slot com aria-busy e anuncia "Carregando…".
  const loadBtn = videoSlot
    .find("button")
    .find((b) => b.textContent === "Carregar vídeo");
  assert.ok(loadBtn);
  loadBtn.focus();
  loadBtn.fire("click");
  assert.equal(
    document.activeElement,
    videoSlot,
    "foco fica ancorado no slot durante o carregamento",
  );
  assert.equal(videoSlot.getAttribute("aria-busy"), "true");
  assert.equal(
    videoSlot.querySelector(".pn-media-status"),
    videoStatus,
    "nó de status permanece montado entre repaints",
  );
  assert.equal(videoStatus.getAttribute("role"), "status");
  assert.equal(videoStatus.textContent, "Carregando…");
  assert.ok(!videoStatus.classList.contains("is-error"));
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(regions.polite.textContent, "Carregando…");

  // Falha anuncia via role="alert" com is-error e move foco para "Tentar de novo".
  await releaseNext();
  assert.equal(videoSlot.getAttribute("aria-busy"), null);
  assert.equal(
    videoSlot.querySelector(".pn-media-status"),
    videoStatus,
    "mesmo nó de status na falha",
  );
  assert.equal(videoStatus.getAttribute("role"), "alert");
  assert.ok(videoStatus.classList.contains("is-error"));
  assert.ok(videoStatus.textContent.length > 0);
  assert.equal(regions.assertive.textContent, videoStatus.textContent);
  const retryBtn = videoSlot
    .find("button")
    .find((b) => b.textContent === "Tentar de novo");
  assert.ok(retryBtn);
  assert.equal(
    document.activeElement,
    retryBtn,
    "foco volta para o botão Tentar de novo",
  );

  // Tentar de novo com sucesso restaura foco para o player <video> e limpa erro.
  videoFails = false;
  retryBtn.fire("click");
  assert.equal(document.activeElement, videoSlot);
  assert.equal(videoSlot.getAttribute("aria-busy"), "true");
  assert.ok(!videoStatus.classList.contains("is-error"));
  await releaseNext();
  const videoEl = videoSlot.find("video")[0];
  assert.ok(videoEl);
  assert.equal(
    document.activeElement,
    videoEl,
    "foco vai para o player <video> ao concluir",
  );
  assert.equal(videoSlot.getAttribute("aria-busy"), null);
  assert.equal(videoStatus.hidden, true);

  // Salvar documento anuncia "Salvando…" e depois "Salvo." mantendo foco.
  const docStatus = docSlot.querySelector(".pn-media-status");
  assert.ok(docStatus);
  const saveBtn = docSlot
    .find("button")
    .find((b) => b.textContent === "Salvar como");
  assert.ok(saveBtn);
  saveBtn.focus();
  saveBtn.fire("click");
  assert.equal(document.activeElement, docSlot);
  assert.equal(docSlot.getAttribute("aria-busy"), "true");
  assert.equal(docStatus.getAttribute("role"), "status");
  assert.equal(docStatus.textContent, "Salvando…");
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(regions.polite.textContent, "Salvando…");

  await releaseNext();
  assert.equal(docSlot.getAttribute("aria-busy"), null);
  assert.equal(docStatus.getAttribute("role"), "status");
  assert.equal(docStatus.textContent, "Salvo.");
  assert.equal(regions.polite.textContent, "Salvo.");
  const saveAgainBtn = docSlot
    .find("button")
    .find((b) => b.textContent === "Salvar como");
  assert.equal(
    document.activeElement,
    saveAgainBtn,
    "foco volta para Salvar como após salvar",
  );
});

test("auto-carregamento via whenVisible não rouba o foco de outro controle", async (t) => {
  const seen = [];
  globalThis.IntersectionObserver = class {
    constructor(fn) {
      this.fn = fn;
    }
    observe(el) {
      seen.push(() => this.fn([{ isIntersecting: true, target: el }]));
    }
    unobserve() {}
    disconnect() {}
  };
  t.after(() => delete globalThis.IntersectionObserver);
  setup(t, [], () => null);

  const chat = "5500000000009@s.whatsapp.net";
  const live = (id) => ({
    id,
    chat,
    sender: chat,
    senderName: "Dora Sintetica",
    text: "",
    media: { kind: "image" },
    date: 1_700_000_000_000 + Number(id.slice(1)),
    fromMe: false,
    mentionsMe: false,
  });
  const messages = Array.from({ length: 13 }, (_, i) => live(`m${i}`));
  internals.invoke = async (cmd) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_wa_chats")
      return [
        {
          id: chat,
          name: "Dora Sintetica",
          isGroup: false,
          lastActivity: 1,
          unread: 0,
          last: null,
        },
      ];
    if (cmd === "painel_wa_conversation")
      return { id: chat, name: "Dora Sintetica", isGroup: false, messages };
    if (cmd === "painel_wa_live_media")
      return { mime: "image/png", base64: PNG };
    return undefined;
  };

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  for (let i = 0; i < 8; i++) await flush();

  const replyBox = page.find("textarea")[0];
  assert.ok(replyBox, "campo de resposta existe");
  replyBox.focus();
  assert.equal(document.activeElement, replyBox);

  for (const run of seen.splice(0)) run();
  await flush();
  await flush();
  assert.equal(
    document.activeElement,
    replyBox,
    "auto-carregamento via whenVisible não rouba o foco da caixa de resposta",
  );
});

test("avatares de grupo mantêm a classe group na lista e no cabeçalho em conversas ao vivo e cartões", async (t) => {
  setup(t, [], () => null);
  const groupChat = "120363000000000001@g.us";
  const groupCard = { ...card(ID, "Grupo Quadro"), group: true };
  internals.invoke = async (cmd) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [groupCard] };
    if (cmd === "painel_messages") return { messages: [], more: "" };
    if (cmd === "painel_wa_chats")
      return [
        {
          id: groupChat,
          name: "Grupo Ao Vivo",
          isGroup: true,
          lastActivity: 2,
          unread: 0,
          last: null,
        },
      ];
    if (cmd === "painel_wa_conversation")
      return {
        id: groupChat,
        name: "Grupo Ao Vivo",
        isGroup: true,
        messages: [],
      };
    if (cmd === "painel_wa_avatar") return { mime: "image/png", base64: PNG };
    return undefined;
  };

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  for (let i = 0; i < 6; i++) await flush();

  // Cartão de grupo selecionado primeiro: avatar.group na lista e no cabeçalho.
  const cardRowBtn = page
    .find("button")
    .find((b) => b.textContent.includes("Grupo Quadro"));
  assert.ok(cardRowBtn);
  assert.ok(
    cardRowBtn.querySelector(".pn-avatar.group"),
    "cartão de grupo usa .pn-avatar.group na lista",
  );
  const cardHeadAvatar = page
    .querySelector(".pn-chat-head")
    ?.querySelector(".pn-avatar");
  assert.ok(
    cardHeadAvatar?.classList.contains("group"),
    "chatHead de cartão de grupo usa .pn-avatar.group",
  );

  // Seleciona a conversa ao vivo de grupo: avatar.group na lista e no cabeçalho.
  const liveRowBtn = page
    .find("button")
    .find((b) => b.textContent.includes("Grupo Ao Vivo"));
  assert.ok(liveRowBtn);
  assert.ok(
    liveRowBtn.querySelector(".pn-avatar.group"),
    "conversa ao vivo de grupo usa .pn-avatar.group na lista",
  );
  liveRowBtn.fire("click");
  for (let i = 0; i < 6; i++) await flush();

  const liveHeadAvatar = page
    .querySelector(".pn-chat-head")
    ?.querySelector(".pn-avatar");
  assert.ok(
    liveHeadAvatar?.classList.contains("group"),
    "chatHead de conversa ao vivo de grupo usa .pn-avatar.group",
  );
});

const waitLive = () => new Promise((resolve) => setTimeout(resolve, 75));

test("getFocusable reconhece <audio controls> e <video controls>, ignorando mídia sem controls", () => {
  const box = document.createElement("div");
  const audioControls = document.createElement("audio");
  audioControls.setAttribute("controls", "");
  const audioPlain = document.createElement("audio");
  const videoControls = document.createElement("video");
  videoControls.setAttribute("controls", "");
  const videoPlain = document.createElement("video");
  box.append(audioControls, audioPlain, videoControls, videoPlain);
  assert.deepEqual(getFocusable(box), [audioControls, videoControls]);
});

test("mediaSlot ancora o foco durante o carregamento, restaura no controle resultante e anuncia estados pedidos pelo usuário", async (t) => {
  setup(t, [], () => null);
  const regions = ensureLiveRegions(document);
  assert.ok(regions);
  regions.polite.textContent = "";
  regions.assertive.textContent = "";

  const chat = "5500000000009@s.whatsapp.net";
  const live = (id, media) => ({
    id,
    chat,
    sender: chat,
    senderName: "Dora Sintetica",
    text: "",
    media,
    date: 1_700_000_000_000 + Number(id.slice(1)),
    fromMe: false,
    mentionsMe: false,
  });
  const messages = [
    live("m1", { kind: "video" }),
    live("m2", { kind: "document", name: "nota.pdf" }),
  ];

  let videoFails = true;
  let saveResult = false;
  const pendingVideo = [];
  const pendingDoc = [];
  internals.invoke = async (cmd) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_wa_chats")
      return [
        {
          id: chat,
          name: "Dora Sintetica",
          isGroup: false,
          lastActivity: 1,
          unread: 0,
          last: null,
        },
      ];
    if (cmd === "painel_wa_conversation")
      return { id: chat, name: "Dora Sintetica", isGroup: false, messages };
    if (cmd === "painel_wa_live_media") {
      await new Promise((resolve) => pendingVideo.push(resolve));
      if (videoFails) throw "expirou";
      return { mime: "video/mp4", base64: "AAAA" };
    }
    if (cmd === "painel_wa_save_document") {
      await new Promise((resolve) => pendingDoc.push(resolve));
      return saveResult;
    }
    return undefined;
  };

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  for (let i = 0; i < 6; i++) await flush();

  const button = (text) =>
    page.find("button").find((b) => b.textContent === text);

  // 1) Clique em "Carregar vídeo": foco ancora no slot com aria-busy e tabindex=-1, anuncia "Carregando…".
  const loadVideoBtn = button("Carregar vídeo");
  const videoSlot = loadVideoBtn.parentNode;
  loadVideoBtn.focus();
  loadVideoBtn.fire("click");

  assert.equal(document.activeElement, videoSlot);
  assert.equal(videoSlot.getAttribute("aria-busy"), "true");
  assert.equal(videoSlot.getAttribute("tabindex"), "-1");
  const loadingBanner = videoSlot.querySelector(".pn-media-status");
  assert.equal(loadingBanner.getAttribute("role"), "status");
  assert.equal(loadingBanner.getAttribute("aria-live"), "off");
  await waitLive();
  assert.equal(regions.polite.textContent, "Carregando…");

  // 2) Falha: remove aria-busy/tabindex, mostra alertBanner e restaura foco em "Tentar de novo".
  pendingVideo.shift()();
  await flush();
  await waitLive();

  assert.equal(videoSlot.getAttribute("aria-busy"), null);
  assert.equal(videoSlot.getAttribute("tabindex"), null);
  const errBanner = videoSlot.querySelector(".pn-media-status");
  assert.equal(errBanner.getAttribute("role"), "alert");
  assert.equal(errBanner.getAttribute("aria-live"), "off");
  assert.equal(regions.assertive.textContent, errBanner.textContent);
  assert.match(regions.assertive.textContent, /expirou/);
  const retryBtn = button("Tentar de novo");
  assert.ok(retryBtn);
  assert.equal(document.activeElement, retryBtn);

  // 2b) Retry explícito que falha com o mesmo erro reanuncia graças a resetBannerDedupe.
  regions.polite.textContent = "";
  regions.assertive.textContent = "";
  retryBtn.fire("click");
  assert.equal(document.activeElement, videoSlot);
  await waitLive();
  assert.equal(regions.polite.textContent, "Carregando…");
  pendingVideo.shift()();
  await flush();
  await waitLive();
  assert.match(regions.assertive.textContent, /expirou/);
  const retryBtn2 = button("Tentar de novo");
  assert.equal(document.activeElement, retryBtn2);

  // 3) Retry explícito com sucesso: ancora foco de novo, anuncia "Carregando…" e ao concluir foca <video controls> e anuncia sucesso.
  regions.polite.textContent = "";
  videoFails = false;
  retryBtn2.fire("click");
  assert.equal(document.activeElement, videoSlot);
  assert.equal(videoSlot.getAttribute("aria-busy"), "true");
  await waitLive();
  assert.equal(regions.polite.textContent, "Carregando…");

  pendingVideo.shift()();
  await flush();
  await waitLive();

  const videoEl = videoSlot.find("video")[0];
  assert.ok(videoEl);
  assert.equal(videoSlot.getAttribute("aria-busy"), null);
  assert.equal(videoSlot.getAttribute("tabindex"), null);
  assert.equal(document.activeElement, videoEl);
  assert.equal(regions.polite.textContent, "Vídeo carregado.");

  // 4) Salvar documento cancelado: ancora no slot, anuncia "Salvando…", volta foco para "Salvar como" sem anunciar "Salvo.".
  regions.polite.textContent = "";
  const saveBtn = button("Salvar como");
  const docSlot = saveBtn.parentNode;
  saveBtn.focus();
  saveBtn.fire("click");
  assert.equal(document.activeElement, docSlot);
  assert.equal(docSlot.getAttribute("aria-busy"), "true");
  await waitLive();
  assert.equal(regions.polite.textContent, "Salvando…");

  regions.polite.textContent = "";
  pendingDoc.shift()();
  await flush();
  await waitLive();

  assert.equal(docSlot.getAttribute("aria-busy"), null);
  assert.equal(docSlot.getAttribute("tabindex"), null);
  const clearedBanner = docSlot.querySelector(".pn-media-status");
  assert.equal(clearedBanner?.hidden ?? true, true);
  assert.equal(clearedBanner?.textContent ?? "", "");
  assert.equal(document.activeElement, button("Salvar como"));
  assert.equal(regions.polite.textContent, "");

  // 5) Salvar documento confirmado: anuncia "Salvando…" e depois "Salvo." via statusBanner e mantém foco em "Salvar como".
  saveResult = true;
  button("Salvar como").fire("click");
  assert.equal(document.activeElement, docSlot);
  await waitLive();
  assert.equal(regions.polite.textContent, "Salvando…");

  pendingDoc.shift()();
  await flush();
  await waitLive();

  const savedBanner = docSlot.querySelector(".pn-media-status");
  assert.equal(savedBanner.getAttribute("role"), "status");
  assert.equal(savedBanner.getAttribute("aria-live"), "off");
  assert.equal(regions.polite.textContent, "Salvo.");
  assert.equal(document.activeElement, button("Salvar como"));
});

test("mediaSlot não rouba o foco se o usuário saiu durante o carregamento nem em auto-loads do IntersectionObserver", async (t) => {
  const seen = [];
  globalThis.IntersectionObserver = class {
    constructor(fn) {
      this.fn = fn;
    }
    observe(el) {
      seen.push(() => this.fn([{ isIntersecting: true, target: el }]));
    }
    unobserve() {}
    disconnect() {}
  };
  t.after(() => delete globalThis.IntersectionObserver);

  setup(t, [], () => null);
  const regions = ensureLiveRegions(document);
  assert.ok(regions);
  regions.polite.textContent = "";
  regions.assertive.textContent = "";

  const chat = "5500000000009@s.whatsapp.net";
  const live = (id, media) => ({
    id,
    chat,
    sender: chat,
    senderName: "Dora Sintetica",
    text: "",
    media,
    date: 1_700_000_000_000 + Number(id.slice(1)),
    fromMe: false,
    mentionsMe: false,
  });
  const messages = [
    live("m0", { kind: "image" }),
    live("m1", { kind: "video" }),
    live("m2", { kind: "document", name: "nota.pdf" }),
    ...Array.from({ length: 12 }, (_, i) =>
      live(`m${i + 3}`, { kind: "image" }),
    ),
  ];

  const pendingVideo = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_wa_chats")
      return [
        {
          id: chat,
          name: "Dora Sintetica",
          isGroup: false,
          lastActivity: 1,
          unread: 0,
          last: null,
        },
      ];
    if (cmd === "painel_wa_conversation")
      return { id: chat, name: "Dora Sintetica", isGroup: false, messages };
    if (cmd === "painel_wa_live_media") {
      if (args.messageId === "m1") {
        await new Promise((resolve) => pendingVideo.push(resolve));
        return { mime: "video/mp4", base64: "AAAA" };
      }
      if (args.messageId === "m0") {
        throw new Error("falha silenciosa");
      }
      return { mime: "image/png", base64: PNG };
    }
    return undefined;
  };

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  for (let i = 0; i < 8; i++) await flush();
  await waitLive();

  // Auto-loads iniciais (12 fotos) não anunciam nada nas regiões vivas.
  assert.equal(regions.polite.textContent, "");
  assert.equal(regions.assertive.textContent, "");

  const button = (text) =>
    page.find("button").find((b) => b.textContent === text);
  const saveBtn = button("Salvar como");
  const loadVideoBtn = button("Carregar vídeo");

  // Auto-load por IntersectionObserver (inclusive falha) não rouba foco nem anuncia.
  saveBtn.focus();
  for (const run of seen.splice(0)) run();
  await flush();
  await waitLive();
  assert.equal(document.activeElement, saveBtn);
  assert.equal(regions.polite.textContent, "");
  assert.equal(regions.assertive.textContent, "");

  // Usuário inicia carregamento do vídeo e move o foco para outro botão antes de terminar.
  const videoSlot = loadVideoBtn.parentNode;
  loadVideoBtn.focus();
  loadVideoBtn.fire("click");
  assert.equal(document.activeElement, videoSlot);

  saveBtn.focus();
  assert.equal(document.activeElement, saveBtn);

  pendingVideo.shift()();
  await flush();
  await waitLive();
  assert.equal(page.find("video").length, 1);
  assert.equal(document.activeElement, saveBtn, "não rouba o foco de volta");
});

test("ativar mídia por teclado mantém o foco dentro de .pn-media-slot durante carregamento, falha e conclusão", async (t) => {
  setup(t, [], () => null);
  const chat = "5500000000009@s.whatsapp.net";
  let videoFails = true;
  const waits = [];
  const release = async () => {
    while (waits.length) waits.shift()();
    await flush();
  };
  internals.invoke = async (cmd, args) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_wa_chats")
      return [
        {
          id: chat,
          name: "Dora Sintetica",
          isGroup: false,
          lastActivity: 1,
          unread: 0,
          last: null,
        },
      ];
    if (cmd === "painel_wa_conversation")
      return {
        id: chat,
        name: "Dora Sintetica",
        isGroup: false,
        messages: [
          {
            id: "m1",
            chat,
            sender: chat,
            senderName: "Dora Sintetica",
            text: "",
            media: { kind: "video" },
            date: 1_700_000_000_001,
            fromMe: false,
            mentionsMe: false,
          },
        ],
      };
    if (cmd === "painel_wa_live_media") {
      await new Promise((resolve) => waits.push(resolve));
      if (args.messageId === "m1" && videoFails) throw new Error("expirou");
      return { mime: "video/mp4", base64: "AAAA" };
    }
    return undefined;
  };

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  for (let i = 0; i < 6; i++) await flush();

  const slot = page.querySelector(".pn-media-slot");
  assert.ok(slot);
  const loadBtn = slot
    .find("button")
    .find((b) => b.textContent === "Carregar vídeo");
  assert.ok(loadBtn);
  loadBtn.focus();
  assert.equal(document.activeElement, loadBtn);

  // Clique via teclado -> estado loading: foco ancora no slot focável com status persistente
  loadBtn.fire("click");
  const loadingStatus = slot.querySelector(".pn-media-status");
  assert.ok(loadingStatus);
  assert.equal(slot.getAttribute("tabindex"), "-1");
  assert.equal(slot.getAttribute("aria-busy"), "true");
  assert.equal(loadingStatus.getAttribute("role"), "status");
  assert.equal(loadingStatus.getAttribute("aria-live"), "off");
  assert.equal(document.activeElement, slot);

  // Conclusão com erro -> foco vai para o botão "Tentar de novo" dentro do slot
  await release();
  const retryBtn = slot
    .find("button")
    .find((b) => b.textContent === "Tentar de novo");
  assert.ok(retryBtn);
  assert.equal(document.activeElement, retryBtn);
  assert.equal(slot.contains(document.activeElement), true);

  // Nova tentativa -> loading ancora no slot novamente, sucesso foca o elemento <video>
  videoFails = false;
  retryBtn.fire("click");
  const retryStatus = slot.querySelector(".pn-media-status");
  assert.ok(retryStatus);
  assert.equal(document.activeElement, slot);

  await release();
  const video = slot.find("video")[0];
  assert.ok(video);
  assert.equal(document.activeElement, video);
  assert.equal(slot.contains(document.activeElement), true);
});

test("conclusão de mídia carregada em fundo não rouba o foco do campo de resposta", async (t) => {
  setup(t, [], () => null);
  const chat = "5500000000009@s.whatsapp.net";
  const waits = [];
  const release = async () => {
    while (waits.length) waits.shift()();
    await flush();
  };
  internals.invoke = async (cmd) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_wa_chats")
      return [
        {
          id: chat,
          name: "Dora Sintetica",
          isGroup: false,
          lastActivity: 1,
          unread: 0,
          last: null,
        },
      ];
    if (cmd === "painel_wa_conversation")
      return {
        id: chat,
        name: "Dora Sintetica",
        isGroup: false,
        messages: [
          {
            id: "m1",
            chat,
            sender: chat,
            senderName: "Dora Sintetica",
            text: "",
            media: { kind: "image" },
            date: 1_700_000_000_001,
            fromMe: false,
            mentionsMe: false,
          },
        ],
      };
    if (cmd === "painel_wa_live_media") {
      await new Promise((resolve) => waits.push(resolve));
      return { mime: "image/png", base64: PNG };
    }
    return undefined;
  };

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  for (let i = 0; i < 6; i++) await flush();

  const reply = page.querySelector(".pn-draft");
  assert.ok(reply);
  reply.focus();
  assert.equal(document.activeElement, reply);

  await release();
  assert.equal(page.find("img").length, 1);
  assert.equal(
    document.activeElement,
    reply,
    "o foco permanece no campo de resposta quando mídia em fundo termina",
  );
});

test("esconder o painel desconecta mediaObserver e destrói threadPin antes de limpar body", async (t) => {
  const events = [];
  const ioInstances = [];
  const roInstances = [];
  const moInstances = [];
  const prevIO = globalThis.IntersectionObserver;
  const prevRO = globalThis.ResizeObserver;
  const prevMO = globalThis.MutationObserver;
  globalThis.IntersectionObserver = class {
    constructor(fn) {
      this.fn = fn;
      this.disconnected = 0;
      ioInstances.push(this);
    }
    observe() {}
    unobserve() {}
    disconnect() {
      this.disconnected++;
      events.push("io:disconnect");
    }
  };
  globalThis.ResizeObserver = class {
    constructor(fn) {
      this.fn = fn;
      this.disconnected = 0;
      roInstances.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected++;
      events.push("ro:disconnect");
    }
  };
  globalThis.MutationObserver = class {
    constructor(fn) {
      this.fn = fn;
      this.disconnected = 0;
      moInstances.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected++;
      events.push("mo:disconnect");
    }
  };
  t.after(() => {
    if (prevIO === undefined) delete globalThis.IntersectionObserver;
    else globalThis.IntersectionObserver = prevIO;
    if (prevRO === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = prevRO;
    if (prevMO === undefined) delete globalThis.MutationObserver;
    else globalThis.MutationObserver = prevMO;
  });

  setup(t, [], () => null);
  const chat = "5500000000009@s.whatsapp.net";
  const live = (id, media) => ({
    id,
    chat,
    sender: chat,
    senderName: "Dora Sintetica",
    text: "",
    media,
    date: 1_700_000_000_000 + Number(id.slice(1)),
    fromMe: false,
    mentionsMe: false,
  });
  // 13 imagens: a mais antiga (m0) fica fora da fila inicial e entra no IntersectionObserver
  const messages = Array.from({ length: 13 }, (_, i) =>
    live(`m${i}`, { kind: "image" }),
  );
  internals.invoke = async (cmd) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_wa_chats")
      return [
        {
          id: chat,
          name: "Dora Sintetica",
          isGroup: false,
          lastActivity: 1,
          unread: 0,
          last: null,
        },
      ];
    if (cmd === "painel_wa_conversation")
      return { id: chat, name: "Dora Sintetica", isGroup: false, messages };
    if (cmd === "painel_wa_live_media")
      return { mime: "image/png", base64: PNG };
    return undefined;
  };

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  for (let i = 0; i < 8; i++) await flush();

  assert.ok(ioInstances.length >= 1, "mediaObserver foi criado");
  assert.ok(roInstances.length >= 1, "ResizeObserver de threadPin foi criado");
  assert.ok(
    moInstances.length >= 1,
    "MutationObserver de threadPin foi criado",
  );

  const bodyEl = page.querySelector(".pn-body");
  assert.ok(bodyEl);
  events.length = 0;
  const origRemoveChild = bodyEl.removeChild.bind(bodyEl);
  bodyEl.removeChild = (node) => {
    events.push("body:clear");
    return origRemoveChild(node);
  };

  painel.setShown(false);

  const clearIdx = events.indexOf("body:clear");
  assert.ok(clearIdx > 0, "body foi limpo após os disconnects");
  assert.ok(
    events.indexOf("io:disconnect") >= 0 &&
      events.indexOf("io:disconnect") < clearIdx,
    "mediaObserver.disconnect() roda antes de clear(body)",
  );
  assert.ok(
    events.indexOf("ro:disconnect") >= 0 &&
      events.indexOf("ro:disconnect") < clearIdx,
    "threadPin ResizeObserver.disconnect() roda antes de clear(body)",
  );
  assert.ok(
    events.indexOf("mo:disconnect") >= 0 &&
      events.indexOf("mo:disconnect") < clearIdx,
    "threadPin MutationObserver.disconnect() roda antes de clear(body)",
  );
});

test("base64 malformado em paintAvatar cai em estado fail sem rejeição solta e mantém iniciais", async (t) => {
  setup(t, [], () => null);
  const chat = "5500000000009@s.whatsapp.net";
  let avatarCalls = 0;
  const rejections = [];
  const onRejection = (reason) => rejections.push(reason);
  process.on("unhandledRejection", onRejection);
  t.after(() => process.off("unhandledRejection", onRejection));

  internals.invoke = async (cmd) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_wa_chats")
      return [
        {
          id: chat,
          name: "Dora Sintetica",
          isGroup: false,
          lastActivity: 1,
          unread: 0,
          last: null,
        },
      ];
    if (cmd === "painel_wa_conversation")
      return { id: chat, name: "Dora Sintetica", isGroup: false, messages: [] };
    if (cmd === "painel_wa_avatar") {
      avatarCalls++;
      return { mime: "image/png", base64: "%%%base64-invalido%%%" };
    }
    return undefined;
  };

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  for (let i = 0; i < 6; i++) await flush();

  assert.equal(rejections.length, 0, "nenhuma promise rejection não tratada");
  assert.equal(avatarCalls, 1, "pediu o avatar uma vez");
  const headAvatar = page
    .querySelector(".pn-chat-head")
    ?.querySelector(".pn-avatar");
  assert.ok(headAvatar);
  assert.equal(headAvatar.textContent, "DS", "iniciais preservadas");
  assert.equal(headAvatar.find("img").length, 0, "não montou <img> quebrado");

  // Um redesenho seguinte não re-pede o avatar (ficou marcado como "fail")
  painel.sync();
  await flush();
  assert.equal(avatarCalls, 1, "avatar marcado como fail não é pedido de novo");
});

test("cabeçalho de conversa ao vivo aplica .pn-avatar.group em grupos e omite em conversas diretas", async (t) => {
  setup(t, [], () => null);
  const groupId = "120363000000000@g.us";
  const directId = "5500000000009@s.whatsapp.net";
  internals.invoke = async (cmd, args) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_wa_chats")
      return [
        {
          id: groupId,
          name: "Grupo Sintetico",
          isGroup: true,
          lastActivity: 2,
          unread: 0,
          last: null,
        },
        {
          id: directId,
          name: "Dora Sintetica",
          isGroup: false,
          lastActivity: 1,
          unread: 0,
          last: null,
        },
      ];
    if (cmd === "painel_wa_conversation") {
      const isGroup = args.chat === groupId;
      return {
        id: args.chat,
        name: isGroup ? "Grupo Sintetico" : "Dora Sintetica",
        isGroup,
        messages: [],
      };
    }
    if (cmd === "painel_wa_avatar") return null;
    return undefined;
  };

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  for (let i = 0; i < 6; i++) await flush();

  // Primeira conversa selecionada é o grupo (mais recente)
  const groupHead = page.querySelector(".pn-chat-head");
  assert.ok(groupHead);
  const groupAvatar = groupHead.querySelector(".pn-avatar");
  assert.ok(groupAvatar);
  assert.equal(
    groupAvatar.classList.contains("group"),
    true,
    "cabeçalho de grupo tem .pn-avatar.group",
  );

  // Selecionar a conversa direta -> cabeçalho sem classe group
  const directRow = page
    .querySelectorAll(".pn-chat")
    .find((b) => b.textContent.includes("Dora Sintetica"));
  assert.ok(directRow);
  directRow.fire("click");
  for (let i = 0; i < 6; i++) await flush();

  const directHead = page.querySelector(".pn-chat-head");
  assert.ok(directHead);
  const directAvatar = directHead.querySelector(".pn-avatar");
  assert.ok(directAvatar);
  assert.equal(
    directAvatar.classList.contains("group"),
    false,
    "cabeçalho de conversa direta não tem classe group",
  );
});

test('avatares só pedem IPC ao entrar na viewport, respeitam o limite de 4 simultâneos e atualizam linha e cabeçalho sem querySelectorAll(".pn-avatar")', async (t) => {
  const prevIO = globalThis.IntersectionObserver;
  const observed = new Map();
  globalThis.IntersectionObserver = class {
    constructor(fn) {
      this.fn = fn;
    }
    observe(el) {
      observed.set(el, this.fn);
    }
    unobserve(el) {
      observed.delete(el);
    }
    disconnect() {
      observed.clear();
    }
  };
  t.after(() => {
    if (prevIO === undefined) delete globalThis.IntersectionObserver;
    else globalThis.IntersectionObserver = prevIO;
  });

  const { urls } = setup(t, [], () => null);
  const chats = Array.from({ length: 100 }, (_, i) => ({
    id: `550000000${String(i).padStart(4, "0")}@s.whatsapp.net`,
    name: `Contato ${String(i).padStart(2, "0")}`,
    isGroup: false,
    lastActivity: 1000 - i,
    unread: 0,
    last: null,
  }));

  const asked = [];
  const pending = new Map();
  let active = 0;
  let peakActive = 0;
  internals.invoke = async (cmd, args) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_wa_chats") return chats;
    if (cmd === "painel_wa_conversation")
      return {
        id: args.chat,
        name: "Contato 00",
        isGroup: false,
        messages: [],
      };
    if (cmd === "painel_wa_avatar") {
      asked.push(args.chat);
      active++;
      peakActive = Math.max(peakActive, active);
      return await new Promise((resolve) => {
        pending.set(args.chat, () => {
          active--;
          resolve({ mime: "image/png", base64: PNG });
        });
      });
    }
    return undefined;
  };

  const { painel, page } = mount();
  const body = page.querySelector(".pn-body");
  assert.ok(body);
  let avatarQsaCalls = 0;
  const origQsa = body.querySelectorAll.bind(body);
  body.querySelectorAll = (selector) => {
    if (selector === ".pn-avatar") avatarQsaCalls++;
    return origQsa(selector);
  };

  painel.setShown(true);
  painel.select("whatsapp");
  for (let i = 0; i < 6; i++) await flush();

  assert.equal(
    asked.length,
    0,
    "nenhuma linha fora da viewport dispara painel_wa_avatar",
  );

  // Dispara visibilidade para os 8 primeiros chats (incluindo linha + cabeçalho do chat 0).
  const targetChats = new Set(chats.slice(0, 8).map((c) => c.id));
  for (const [el, fn] of [...observed.entries()]) {
    const chat = el.getAttribute("data-avatar");
    if (chat && targetChats.has(chat)) {
      fn([{ isIntersecting: true, target: el }]);
    }
  }
  await flush();

  assert.equal(asked.length, 4, "fila inicia no máximo 4 pedidos simultâneos");
  assert.equal(peakActive, 4, "concorrência máxima limitada a 4");

  // Resolve o primeiro lote de 4 -> o segundo lote de 4 entra na fila.
  for (const resolve of [...pending.values()]) resolve();
  pending.clear();
  await flush();

  assert.equal(
    asked.length,
    8,
    "apenas os 8 chats visíveis disparam painel_wa_avatar (92 fora da tela ignorados)",
  );
  assert.equal(peakActive, 4, "pico de concorrência permanece 4");

  // Resolve o segundo lote de 4.
  for (const resolve of [...pending.values()]) resolve();
  pending.clear();
  await flush();

  assert.equal(
    avatarQsaCalls,
    0,
    'atualização de avatares usa índice O(1) sem chamar querySelectorAll(".pn-avatar")',
  );
  assert.equal(urls.made.length, 8, "um object URL por avatar carregado");

  // Chat 0 deve ter <img> tanto na linha quanto no cabeçalho; chat 99 (fora da tela) mantém iniciais.
  const rows = page.querySelectorAll(".pn-chat");
  assert.equal(rows.length, 100, "100 linhas renderizadas");
  const row0Avatar = rows[0].querySelector(".pn-avatar");
  const headAvatar = page
    .querySelector(".pn-chat-head")
    ?.querySelector(".pn-avatar");
  const row99Avatar = rows[99].querySelector(".pn-avatar");
  assert.equal(row0Avatar?.find("img").length, 1, "linha 0 recebeu <img>");
  assert.equal(headAvatar?.find("img").length, 1, "cabeçalho recebeu <img>");
  assert.equal(
    row99Avatar?.find("img").length,
    0,
    "linha 99 fora da tela não baixou avatar",
  );
});

test("redesenho e fechamento do painel com avatar em voo repintam nós novos e não vazam URL tardio", async (t) => {
  const prevIO = globalThis.IntersectionObserver;
  const observed = new Map();
  globalThis.IntersectionObserver = class {
    constructor(fn) {
      this.fn = fn;
    }
    observe(el) {
      observed.set(el, this.fn);
    }
    unobserve(el) {
      observed.delete(el);
    }
    disconnect() {
      observed.clear();
    }
  };
  t.after(() => {
    if (prevIO === undefined) delete globalThis.IntersectionObserver;
    else globalThis.IntersectionObserver = prevIO;
  });

  const { urls } = setup(t, [], () => null);
  const chat0 = "5500000000001@s.whatsapp.net";
  const chat1 = "5500000000002@s.whatsapp.net";
  const chats = [
    {
      id: chat0,
      name: "Dora Sintetica",
      isGroup: false,
      lastActivity: 20,
      unread: 0,
      last: null,
    },
    {
      id: chat1,
      name: "Elis Sintetica",
      isGroup: false,
      lastActivity: 10,
      unread: 0,
      last: null,
    },
  ];

  const asked = [];
  const pending = new Map();
  internals.invoke = async (cmd, args) => {
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_wa_chats") return chats;
    if (cmd === "painel_wa_conversation")
      return {
        id: args.chat,
        name: "Dora Sintetica",
        isGroup: false,
        messages: [],
      };
    if (cmd === "painel_wa_avatar") {
      asked.push(args.chat);
      return await new Promise((resolve) => {
        pending.set(args.chat, () =>
          resolve({ mime: "image/png", base64: PNG }),
        );
      });
    }
    return undefined;
  };

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  for (let i = 0; i < 6; i++) await flush();

  // Faz chat0 entrar na viewport (fica em voo).
  for (const [el, fn] of [...observed.entries()]) {
    if (el.getAttribute("data-avatar") === chat0) {
      fn([{ isIntersecting: true, target: el }]);
    }
  }
  await flush();
  assert.deepEqual(asked, [chat0]);

  // Redesenha enquanto chat0 ainda está em voo -> não duplica pedido e re-indexa os nós novos.
  painel.sync();
  await flush();
  assert.deepEqual(asked, [chat0], "redesenho não duplica pedido em voo");

  // Resolve chat0 -> nós novos da linha e do cabeçalho recebem <img>.
  pending.get(chat0)?.();
  pending.delete(chat0);
  await flush();
  assert.equal(urls.made.length, 1);
  assert.equal(
    page
      .querySelectorAll(".pn-chat")[0]
      .querySelector(".pn-avatar")
      ?.find("img").length,
    1,
    "nó recriado da linha recebe <img> após redesenho",
  );
  assert.equal(
    page
      .querySelector(".pn-chat-head")
      ?.querySelector(".pn-avatar")
      ?.find("img").length,
    1,
    "nó recriado do cabeçalho recebe <img> após redesenho",
  );

  // Faz chat1 entrar na viewport e fecha o painel antes da resposta voltar.
  for (const [el, fn] of [...observed.entries()]) {
    if (el.getAttribute("data-avatar") === chat1) {
      fn([{ isIntersecting: true, target: el }]);
    }
  }
  await flush();
  assert.deepEqual(asked, [chat0, chat1]);

  painel.setShown(false);
  const madeBeforeResolve = urls.made.length;
  pending.get(chat1)?.();
  pending.delete(chat1);
  await flush();

  assert.equal(
    urls.made.length,
    madeBeforeResolve,
    "resposta tardia após fechar o painel não cria nem vaza object URL",
  );
});
