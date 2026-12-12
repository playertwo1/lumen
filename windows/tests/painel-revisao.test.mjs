// Correções da revisão da interface: o envio duplo no painel, a leitura de fundo que não redesenha à toa
// nem deixa resposta velha vencer, o ouvinte de evento que cada página do Hub larga ao sair e o ouvinte do
// estado que lança sem derrubar os outros. Dados sintéticos, Rust de mentira.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import ts from "typescript";
import { installFakeDom } from "./fakedom.mjs";
import { internals } from "./tauri.mjs";

const { root } = installFakeDom();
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

const { buildPainel, REFRESH_MS } = await import("../src/painel/painel.ts");
const { State } = await import("../src/core/state.ts");
const { WhatsApp } = await import("../src/core/whatsapp.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const { avisosPage } = await import("../src/hub/pages/avisos.ts");
const { rotinasPage } = await import("../src/hub/pages/rotinas.ts");
const { vigiaPage } = await import("../src/hub/pages/vigia.ts");
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
const originalInvoke = internals.invoke;
setLanguage("pt-BR");

const waConv = (over = {}) => ({
  id: "5500000000009@s.whatsapp.net",
  name: "Carla Sintetica",
  isGroup: false,
  messages: [
    {
      id: "w1",
      chat: "c",
      sender: "s",
      senderName: "Carla Sintetica",
      text: "Chego às 18h?",
      media: { kind: "none" },
      date: 1_700_000_000_000,
      fromMe: false,
      mentionsMe: false,
    },
  ],
  unread: 1,
  lastActivity: 1_700_000_000_000,
  ...over,
});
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
const button = (page, label) =>
  page.find("button").find((b) => b.textContent === label);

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

test("o segundo clique rápido em Enviar não manda a mensagem duas vezes e o botão fica desativado enquanto envia", async (t) => {
  cleanup(t);
  WhatsApp.view = waView([waConv()]);
  const sends = [];
  let release;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [] };
    if (cmd === "painel_mail_state") return "ok";
    if (cmd === "whatsapp_send") {
      sends.push(args);
      return new Promise((resolve) => {
        release = () => resolve(true);
      });
    }
    return undefined;
  };
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  const field = page.find("textarea")[0];
  field.value = "Chego às 18h.";
  field.fire("input");
  const send = button(page, "Enviar");
  send.fire("click");
  send.fire("click");
  await flush();
  assert.equal(sends.length, 1, "um envio só");
  assert.equal(send.disabled, true, "desativado enquanto envia");
  release();
  await flush();
  assert.equal(sends.length, 1);
  // Depois do envio o campo volta limpo e um novo texto pode ser enviado.
  const field2 = page.find("textarea")[0];
  field2.value = "Outra.";
  field2.fire("input");
  button(page, "Enviar").fire("click");
  await flush();
  assert.equal(sends.length, 2, "terminado o primeiro, o próximo envia");
  release();
  await flush();
});

test("a leitura de fundo sem mudança não redesenha, e uma resposta velha não sobrescreve a mais nova", async (t) => {
  cleanup(t);
  WhatsApp.view = waView([]);
  mock.timers.enable({ apis: ["setInterval"] });
  const boards = [];
  let boardCalls = 0;
  const first = {
    available: true,
    brain: "ok",
    cards: [card("0123456789abcdef", "Ana Antiga")],
  };
  const second = {
    available: true,
    brain: "ok",
    cards: [card("0123456789abcdef", "Ana Nova")],
  };
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "painel_board") {
      const n = boardCalls++;
      // A 1ª leitura é lenta e traz o quadro velho; a 2ª é rápida e traz o novo.
      if (n === 0)
        return new Promise((resolve) => boards.push(() => resolve(first)));
      return second;
    }
    if (cmd === "painel_mail_state") return "ok";
    if (cmd === "painel_messages") return { messages: [], more: "" };
    return undefined;
  };
  const { painel, page } = mount();
  painel.setShown(true); // leitura 1 (pendente)
  await flush();
  mock.timers.tick(REFRESH_MS); // leitura 2
  await flush();
  assert.match(page.textContent, /Ana Nova/);
  boards[0](); // a resposta velha chega por último
  await flush();
  assert.match(page.textContent, /Ana Nova/, "a leitura velha foi descartada");
  assert.doesNotMatch(page.textContent, /Ana Antiga/);
  // Sem mudança nos dados, a lista não é refeita (o foco e a rolagem ficam).
  const row = page.find(".pn-row")[0];
  assert.ok(row);
  mock.timers.tick(REFRESH_MS);
  await flush();
  assert.equal(
    page.find(".pn-row")[0],
    row,
    "a mesma linha: nada foi redesenhado",
  );
});

test("o corpo do e-mail que falhou não é pedido de novo a cada leitura", async (t) => {
  cleanup(t);
  WhatsApp.view = waView([]);
  mock.timers.enable({ apis: ["setInterval"] });
  let details = 0;
  const mail = {
    ...card("fedcba9876543210", "Davi"),
    kind: "email",
    mail: { sender: "Davi", subject: "Reunião" },
    draft: null,
    moveToken: "m",
  };
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "painel_board")
      return { available: true, brain: "ok", cards: [mail] };
    if (cmd === "painel_mail_state") return "ok";
    if (cmd === "painel_mail_detail") {
      details++;
      throw new Error("falhou");
    }
    return { messages: [], more: "" };
  };
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("email");
  await flush();
  // Nada vem escolhido sozinho: o dono escolhe o e-mail (e o corpo que falhou é pedido uma vez).
  page
    .find(".pn-row")
    .find((b) => b.textContent.includes("Davi"))
    .fire("click");
  await flush();
  const after = details;
  assert.ok(after >= 1);
  mock.timers.tick(REFRESH_MS);
  await flush();
  mock.timers.tick(REFRESH_MS);
  await flush();
  assert.equal(details, after, "não tenta de novo a cada ciclo");
});

test("Hub: avisos, rotinas e vigia largam o ouvinte do evento ao sair", async () => {
  const unlistened = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|unlisten") {
      unlistened.push(args.event);
      return undefined;
    }
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    return new Promise(() => {}); // a leitura da página nunca volta: só o ouvinte importa aqui
  };
  globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(event) {
      unlistened.push(event);
    },
  };
  const pages = [
    [avisosPage, "proativo-changed"],
    [rotinasPage, "rotinas-changed"],
    [vigiaPage, "vigia-changed"],
  ];
  for (const [open, event] of pages) {
    const ctx = { hero: () => root(), status: {}, navigate() {} };
    await open(root(), ctx);
    assert.equal(typeof ctx.onLeave, "function");
    assert.ok(
      !unlistened.includes(event),
      `${event}: ainda escutando enquanto a página está aberta`,
    );
    ctx.onLeave();
    assert.ok(
      unlistened.includes(event),
      `${event}: o ouvinte foi largado ao sair`,
    );
  }
  internals.invoke = originalInvoke;
  globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
});

test("um ouvinte do estado que lança não impede os seguintes", () => {
  const seen = [];
  const errors = mock.method(console, "error", () => {});
  const off1 = State.subscribe(() => {
    throw new Error("boom");
  });
  const off2 = State.subscribe(() => seen.push("depois"));
  try {
    State.notify();
    assert.ok(seen.includes("depois"));
    assert.ok(errors.mock.callCount() >= 1);
  } finally {
    off1();
    off2();
    errors.mock.restore();
  }
});
