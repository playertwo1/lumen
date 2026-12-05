// Quadro de conversas (J2.3): a projeção pura e a página do Hub, com dados sintéticos. A regra de
// "precisa de resposta", o resumo e o estado do cartão (colunas, token de uso único) estão testados
// no Rust (src-tauri/src/whatsapp/resposta.rs e kanban.rs); aqui se confere só o que a tela mostra
// e o que ela manda de volta.

import { test } from "node:test";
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
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText,
    };
  },
});

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const kanban = await import("../src/core/kanban.ts");
const { kanbanPage } = await import("../src/hub/pages/kanban.ts");
const { setLanguage, lookup } = await import("../src/i18n/i18n.ts");
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
const originalInvoke = internals.invoke;

const card = (over = {}) => ({
  id: "0123456789abcdef",
  kind: "conversa",
  column: "precisa",
  title: "Ana Sintetica",
  group: false,
  summary: "Quer o contrato até sexta.",
  draft: "Mando até sexta.",
  lastTs: 1_700_000_000_000,
  status: "ready",
  moveToken: "tok-1",
  ...over,
});

const makeCtx = () => ({ hero: () => root(), status: {}, navigate() {} });

test("as colunas saem na ordem do D30 e cada cartão cai na sua", () => {
  assert.deepEqual(kanban.COLUMN_ORDER, ["precisa", "afazer", "esperando", "feito", "nao"]);
  const groups = kanban.groupByColumn([card(), card({ id: "b", column: "feito" }), card({ id: "c", column: "precisa" })]);
  assert.deepEqual(groups.precisa.map((c) => c.id), ["0123456789abcdef", "c"]);
  assert.equal(groups.feito.length, 1);
  assert.equal(groups.afazer.length + groups.esperando.length + groups.nao.length, 0);
  // Um cartão só pode ir para as outras colunas, nunca para a que já está.
  assert.deepEqual(kanban.moveTargets(card({ column: "esperando" })), ["precisa", "afazer", "feito", "nao"]);
});

test("os títulos das colunas e as frases novas estão em português", () => {
  setLanguage("pt-BR");
  try {
    assert.deepEqual(kanban.COLUMN_ORDER.map(kanban.columnTitle), ["Precisa de você", "A fazer", "Esperando alguém", "Feito", "Não vou fazer"]);
    assert.equal(kanban.approveHint(), "Envio na próxima versão");
    assert.match(kanban.statusNote(card({ status: "noQuota" })), /Sem cota/);
    assert.match(kanban.statusNote(card({ status: "noBrain" })), /Sem cérebro/);
    assert.match(kanban.statusNote(card({ status: "stale" })), /rascunho fica oculto/);
    assert.equal(kanban.statusNote(card()), null);
    assert.match(kanban.brainNote({ available: false, brain: "ok", cards: [] }), /Ligue/);
    assert.match(kanban.brainNote({ available: true, brain: "semCota", cards: [] }), /Sem cota/);
    assert.equal(kanban.brainNote({ available: true, brain: "ok", cards: [] }), null);
    for (const key of ["Conversation board", "Needs you", "Sending arrives in the next version", "Move to…"]) {
      assert.equal(typeof lookup(key), "string", key);
    }
  } finally {
    setLanguage("en");
  }
});

test("o rascunho só aparece quando é da última mensagem e o resumo cai para a razão quando falta", () => {
  assert.equal(kanban.shownDraft(card()), "Mando até sexta.");
  assert.equal(kanban.shownDraft(card({ status: "stale" })), null);
  assert.equal(kanban.shownDraft(card({ status: "ready", draft: null })), null);
  assert.equal(kanban.summaryLine(card()), "Quer o contrato até sexta.");
  setLanguage("pt-BR");
  try {
    assert.match(kanban.summaryLine(card({ summary: null, status: "noQuota" })), /Sem cota/);
    assert.match(kanban.summaryLine(card({ summary: null, status: "pending" })), /Resumo a caminho/);
  } finally {
    setLanguage("en");
  }
});

test("a página desenha as cinco colunas, o resumo, o rascunho e deixa 'Aprovar' desabilitado", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const sentCommands = [];
  internals.invoke = async (cmd, args) => {
    sentCommands.push({ cmd, args });
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        cards: [
          card(),
          card({ id: "b", title: "Grupo Sintetico", group: true, summary: null, draft: null, status: "noQuota", moveToken: "tok-2" }),
          card({ id: "c", column: "feito", status: "stale", draft: "não deve aparecer", moveToken: "tok-3" }),
        ],
      };
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const text = page.textContent;
  for (const title of ["Precisa de você", "A fazer", "Esperando alguém", "Feito", "Não vou fazer"]) assert.match(text, new RegExp(title));
  assert.match(text, /Ana Sintetica/);
  assert.match(text, /Quer o contrato até sexta\./);
  assert.match(text, /Mando até sexta\./);
  assert.match(text, /Sem cota: as duas assinaturas estão abaixo de 10 %/);
  assert.ok(!text.includes("não deve aparecer"), "rascunho de cartão desatualizado não aparece");
  const approve = page.find("button").filter((b) => b.textContent === "Aprovar");
  assert.equal(approve.length, 1, "um 'Aprovar', só no cartão com rascunho");
  assert.equal(approve[0].disabled, true);
  assert.match(text, /Envio na próxima versão/);
  assert.ok(page.find("button").some((b) => b.textContent === "Copiar rascunho"));
  assert.ok(!sentCommands.some((c) => /send|approve|enviar/i.test(c.cmd)), "nada de envio nesta parte");
});

test("mover um cartão manda o token dele e a coluna escolhida; o quadro novo substitui o antigo", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const moves = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board") return { available: true, brain: "ok", cards: [card()] };
    if (cmd === "kanban_move") {
      moves.push(args);
      return { available: true, brain: "ok", cards: [card({ column: args.to, moveToken: "tok-novo" })] };
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const select = page.find("select")[0];
  assert.ok(select, "o cartão tem o menu 'Mover para…'");
  const options = select.find("option").map((o) => o.getAttribute("value")).filter(Boolean);
  assert.deepEqual(options, ["afazer", "esperando", "feito", "nao"], "sem a coluna em que o cartão já está");
  select.value = "esperando";
  select.fire("change");
  await flush();
  assert.deepEqual(moves, [{ id: "0123456789abcdef", token: "tok-1", to: "esperando" }]);
  const waiting = page.find("section").find((s) => s.getAttribute("data-column") === "esperando");
  assert.match(waiting.textContent, /Ana Sintetica/);
});

test("um movimento recusado mostra o motivo e relê o quadro (o token antigo já foi usado)", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  let boards = 0;
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      boards += 1;
      return { available: true, brain: "ok", cards: [card({ moveToken: `tok-${boards}` })] };
    }
    if (cmd === "kanban_move") throw "O pedido não pertence a este cartão (ou já foi usado). Nada foi movido.";
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const select = page.find("select")[0];
  select.value = "feito";
  select.fire("change");
  await flush();
  assert.match(page.textContent, /Não foi possível mover o cartão: O pedido não pertence/);
  assert.equal(boards, 2, "releu o quadro para pegar os tokens novos");
});

test("sem a cópia aberta a página explica o que ligar e não mostra cartão", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  internals.invoke = async (cmd) => (cmd === "kanban_board" ? { available: false, brain: "ok", cards: [] } : undefined);
  const page = root();
  await kanbanPage(page, makeCtx());
  assert.match(page.textContent, /Ligue “Ler meu WhatsApp pessoal” nos Ajustes/);
  assert.equal(page.find("select").length, 0);
});
