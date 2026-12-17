// Avisos do Windows na ilha: o cartão, o botão "Copiar código" (só no clique), a fila de atenção para os
// avisos do Windows, as mensagens do WhatsApp e o e-mail. O Windows e o Rust são de mentira (tests/tauri.mjs);
// só dados sintéticos.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { emit, resetCalls, sent } from "./tauri.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { flush } from "./helpers.mjs";
import {
  AVISOS_WINDOWS_ID,
  AvisosWindows,
  cartaoVazio,
  conversaDoAviso,
  podePermitir,
} from "../src/core/avisos-windows.ts";
import { registerAtencaoHandlers } from "../src/island/atencao.ts";
import {
  applyAvisos,
  light,
  registerAvisosWindowsHandlers,
} from "../src/island/avisos-windows.ts";
import { RESET_AFTER_MS } from "../src/island/pill-alert.ts";
import { registerWhatsAppHandlers } from "../src/island/whatsapp.ts";
import { buildAvisosWindowsCard } from "../src/views/avisos-windows.ts";
import { WHATSAPP_ID, IDLE_WHATSAPP, WhatsApp } from "../src/core/whatsapp.ts";
import { DEFAULT_SETTINGS, State } from "../src/core/state.ts";

beforeEach(resetCalls);

installFakeDom();

const NOW = Date.now();

const aviso = (over = {}) => ({
  id: "1:1",
  appId: "Telegram",
  appName: "Telegram",
  title: "Ana",
  body: "oi, tudo bem?",
  at: NOW - 30_000,
  ...over,
});

const host = {
  reveals: 0,
  emotes: [],
  reveal() {
    this.reveals++;
  },
  emote(name) {
    this.emotes.push(name);
  },
};
registerAtencaoHandlers(host);
registerAvisosWindowsHandlers(host);
registerWhatsAppHandlers(host);

beforeEach(() => {
  State.settings = {
    ...DEFAULT_SETTINGS,
    activeIntegrations: [AVISOS_WINDOWS_ID, WHATSAPP_ID],
  };
  State.os = "windows";
  State.tasks = [];
  State.focusId = null;
  State.mode = "hidden";
  State.view = "overview";
  State.paused = false;
  State.loadIntegrationTasks();
  AvisosWindows.view = { enabled: true, access: "allowed", notices: [] };
  AvisosWindows.resumo = null;
  WhatsApp.view = { ...IDLE_WHATSAPP };
  host.reveals = 0;
  host.emotes = [];
});

const pill = () => State.tasks.find((t) => t.id === AVISOS_WINDOWS_ID);

function card() {
  const calls = { settings: 0 };
  const built = buildAvisosWindowsCard({
    openSettings: () => calls.settings++,
  });
  return { ...built, calls };
}

test("as frases do cartão vazio dizem o que fazer", () => {
  assert.match(
    cartaoVazio({ enabled: false, access: "unspecified", notices: [] }),
    /permita em Ajustes/,
  );
  assert.match(
    cartaoVazio({ enabled: false, access: "denied", notices: [] }),
    /negou/,
  );
  assert.match(
    cartaoVazio({ enabled: false, access: "allowed", notices: [] }),
    /desligada/,
  );
  assert.equal(
    cartaoVazio({ enabled: true, access: "allowed", notices: [] }),
    "Nenhum aviso por enquanto.",
  );
  assert.equal(podePermitir("unspecified"), true);
  assert.equal(podePermitir("denied"), true);
  assert.equal(podePermitir("allowed"), false);
});

test("a conversa de um aviso é o título dentro do app", () => {
  assert.equal(conversaDoAviso(aviso()), "Ana");
  assert.equal(conversaDoAviso(aviso({ title: "Telegram" })), "Telegram");
});

test("o cartão lista os avisos, e o 'Copiar código' só copia no clique", async () => {
  const c = card();
  AvisosWindows.view = {
    enabled: true,
    access: "allowed",
    notices: [
      aviso(),
      aviso({
        id: "2:2",
        appName: "Banco Exemplo",
        appId: "Banco",
        title: "Banco Exemplo",
        body: "Seu código de verificação é 482913. Não compartilhe.",
      }),
    ],
  };
  c.sync();
  assert.match(c.el.textContent, /Avisos do Windows/);
  assert.match(c.el.textContent, /Telegram/);
  const botoes = c.el.find(".av-copy");
  assert.equal(botoes.length, 1, "só o aviso com código tem o botão");
  assert.equal(sent("avisos_windows_copy").length, 0, "nada é copiado sozinho");
  botoes[0].fire("click");
  await flush();
  assert.deepEqual(sent("avisos_windows_copy"), [{ text: "482913" }]);
});

test("o 'x' tira o aviso da ilha e 'Limpar tudo' limpa todos", () => {
  const c = card();
  AvisosWindows.view = { enabled: true, access: "allowed", notices: [aviso()] };
  c.sync();
  c.el.find(".av-dismiss")[0].fire("click");
  assert.deepEqual(sent("avisos_windows_dismiss"), [{ id: "1:1" }]);
  c.el.find(".wa-settings")[0].fire("click");
  assert.deepEqual(sent("avisos_windows_dismiss").at(-1), { id: "" });
});

test("sem permissão, o cartão leva aos Ajustes", () => {
  const c = card();
  AvisosWindows.view = { enabled: false, access: "unspecified", notices: [] };
  c.sync();
  assert.match(c.el.textContent, /permita em Ajustes/);
  c.el.find(".wa-settings")[0].fire("click");
  assert.equal(c.calls.settings, 1);
});

test("um aviso novo acende a pílula com o nome do app, nunca o texto, e aparece uma vez por rajada", async () => {
  emit("avisos-windows-pill", {
    kind: "notice",
    notice: aviso({ body: "texto privado" }),
  });
  await flush();
  assert.equal(pill().state, "finished");
  assert.deepEqual(pill().steps, ["Telegram"]);
  assert.equal(pill().pillBadge, "finished");
  assert.equal(host.reveals, 1);
  emit("avisos-windows-pill", {
    kind: "notice",
    notice: aviso({ id: "2:2", title: "Bia" }),
  });
  await flush();
  assert.equal(
    host.reveals,
    1,
    "a rajada é uma aparição só (intervalo mínimo)",
  );
  assert.equal(pill().state, "finished");
});

test("com a tela bloqueada nada aparece; ao desbloquear sai um resumo só, agrupado", async () => {
  emit("quiet-lock", true);
  emit("avisos-windows-pill", { kind: "notice", notice: aviso({ id: "1:1" }) });
  emit("avisos-windows-pill", { kind: "notice", notice: aviso({ id: "2:2" }) });
  emit("avisos-windows-pill", {
    kind: "notice",
    notice: aviso({
      id: "3:3",
      appName: "Teams",
      appId: "Teams",
      title: "Caio",
    }),
  });
  await flush();
  assert.equal(host.reveals, 0, "calada, a ilha não aparece");
  assert.equal(pill().state, "idle");
  emit("quiet-lock", false);
  await flush();
  assert.equal(host.reveals, 1);
  assert.equal(AvisosWindows.resumo.total, 3);
  assert.deepEqual(AvisosWindows.resumo.linhas, [
    "Teams, Caio",
    "Telegram, Ana: 2",
  ]);
  assert.deepEqual(pill().steps, ["Enquanto você estava fora: 3 avisos"]);
  const c = card();
  c.sync();
  assert.match(c.el.textContent, /Enquanto você estava fora: 3 avisos/);
  assert.ok(!/Teams, Caio/.test(c.el.textContent), "o resumo abre no clique");
  c.el.find(".av-resumo-head")[0].fire("click");
  assert.match(c.el.textContent, /Teams, Caio/);
});

test("uma mensagem do WhatsApp com a tela bloqueada também espera", async () => {
  emit("quiet-lock", true);
  emit("whatsapp-pill", { kind: "message", name: "Marie" });
  await flush();
  const wa = State.tasks.find((t) => t.id === WHATSAPP_ID);
  assert.equal(wa.state, "idle", "a pílula do WhatsApp não acende");
  assert.equal(host.reveals, 0);
  emit("quiet-lock", false);
  await flush();
  // Uma só na fila: volta a aparecer como aparecia.
  assert.equal(wa.state, "finished");
  assert.deepEqual(wa.steps, ["Marie"]);
  assert.equal(host.reveals, 1);
});

test("livre, a mensagem do WhatsApp aparece como antes", async () => {
  emit("quiet-lock", false);
  emit("whatsapp-pill", { kind: "message", name: "Marie" });
  await flush();
  const wa = State.tasks.find((t) => t.id === WHATSAPP_ID);
  assert.equal(wa.state, "finished");
  assert.equal(host.reveals, 1);
});

test("o timer de 60 s volta a pílula finished para idle, limpa o badge finished e ignora tarefas não finished", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => t.mock.timers.reset());

  light(host, aviso(), true);
  assert.equal(pill().state, "finished");
  assert.deepEqual(pill().steps, ["Telegram"]);
  assert.equal(pill().pillBadge, "finished");

  t.mock.timers.tick(RESET_AFTER_MS - 1);
  assert.equal(pill().state, "finished");

  t.mock.timers.tick(1);
  assert.equal(pill().state, "idle");
  assert.deepEqual(pill().steps, []);
  assert.equal(pill().stepIndex, 0);
  assert.equal(pill().pillBadge, null);

  // Preserva badge diferente de "finished" ao voltar para idle.
  light(host, aviso(), false);
  pill().pillBadge = "error";
  t.mock.timers.tick(RESET_AFTER_MS);
  assert.equal(pill().state, "idle");
  assert.deepEqual(pill().steps, []);
  assert.equal(pill().pillBadge, "error");

  // Não mexe em tarefa cujo estado não é mais "finished".
  light(host, aviso(), false);
  pill().state = "working";
  t.mock.timers.tick(RESET_AFTER_MS);
  assert.equal(pill().state, "working");
  assert.deepEqual(pill().steps, ["Telegram"]);
  assert.equal(pill().pillBadge, "finished");
});

test("desligar em applyAvisos cancela o timer de reset pendente", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => t.mock.timers.reset());

  light(host, aviso(), true);
  assert.equal(pill().state, "finished");

  applyAvisos({ enabled: false, access: "allowed", notices: [] });
  assert.equal(pill().state, "idle");
  assert.deepEqual(pill().steps, []);
  assert.equal(pill().pillBadge, null);

  // Um estado finished posterior sem novo timer não pode ser apagado pelo timer antigo.
  pill().state = "finished";
  pill().steps = ["Outro"];
  pill().pillBadge = "finished";
  t.mock.timers.tick(RESET_AFTER_MS);
  assert.equal(pill().state, "finished");
  assert.deepEqual(pill().steps, ["Outro"]);
  assert.equal(pill().pillBadge, "finished");
});
