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
  summaryParts: [{ kind: "text", text: "Quer o contrato até sexta." }],
  sources: [],
  draft: "Mando até sexta.",
  draftExpiresAt: 1_700_086_400_000,
  receipt: null,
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
    assert.match(kanban.approveHint(), /^Aprovar cria um rascunho na ponte e abre o Approval Gate; nada é enviado/);
    assert.match(kanban.statusNote(card({ status: "expired" })), /rascunho expirou/);
    assert.match(kanban.statusNote(card({ status: "noQuota" })), /Sem cota/);
    assert.match(kanban.statusNote(card({ status: "noBrain" })), /Sem cérebro/);
    assert.match(kanban.statusNote(card({ status: "stale" })), /rascunho fica oculto/);
    assert.equal(kanban.statusNote(card()), null);
    assert.match(kanban.brainNote({ available: false, brain: "ok", cards: [] }), /Ligue/);
    assert.match(kanban.brainNote({ available: true, brain: "semCota", cards: [] }), /Sem cota/);
    assert.equal(kanban.brainNote({ available: true, brain: "ok", cards: [] }), null);
    for (const key of ["Conversation board", "Needs you", "Approving…", "not verified", "Cited message", "Move to…"]) {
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

test("a página desenha as cinco colunas, o resumo e o rascunho, e sem clique nada é enviado", async (t) => {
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
          card({ id: "b", title: "Grupo Sintetico", group: true, summary: null, summaryParts: [], draft: null, status: "noQuota", moveToken: "tok-2" }),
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
  assert.match(text, /Sem cota: as duas assinaturas estão abaixo de 10 %/);
  assert.ok(!text.includes("não deve aparecer"), "rascunho de cartão desatualizado não aparece");
  const approve = page.find("button").filter((b) => b.textContent === "Aprovar");
  assert.equal(approve.length, 1, "um 'Aprovar', só no cartão com rascunho");
  assert.notEqual(approve[0].disabled, true);
  assert.match(text, /Aprovar cria um rascunho na ponte e abre o Approval Gate/);
  assert.match(text, /rascunho vale até/);
  assert.ok(page.find("button").some((b) => b.textContent === "Copiar rascunho"));
  assert.equal(page.find("textarea")[0].value, "Mando até sexta.", "o rascunho aparece num campo editável");
  assert.ok(!sentCommands.some((c) => /send|approve|enviar/i.test(c.cmd)), "sem clique em Aprovar nenhum comando de envio é chamado");
});

test("Aprovar manda o token do cartão e o texto que o dono deixou, uma vez só mesmo com clique duplo", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const approvals = [];
  let release;
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board") return { available: true, brain: "ok", cards: [card()] };
    if (cmd === "kanban_approve") {
      approvals.push(args);
      await new Promise((resolve) => (release = resolve));
      return { available: true, brain: "ok", cards: [card({ column: "esperando", draft: null, draftExpiresAt: null, status: "expired", receipt: { ts: 1_700_000_100_000, draftId: "d-123" }, moveToken: "tok-novo" })] };
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const field = page.find("textarea")[0];
  field.value = "Mando até sexta, combinado!";
  field.fire("input");
  const approve = page.find("button").find((b) => b.textContent === "Aprovar");
  approve.fire("click");
  approve.fire("click");
  await flush();
  assert.deepEqual(approvals, [{ id: "0123456789abcdef", token: "tok-1", text: "Mando até sexta, combinado!" }], "um pedido só, com o texto editado");
  release();
  await flush();
  assert.equal(page.find("textarea").length, 0, "o rascunho saiu do cartão");
  assert.match(page.textContent, /Approval Gate aberto\. Aprove o envio por lá\./);
  assert.match(page.textContent, /Rascunho criado na ponte em .* \(id d-123\)\. Esperando sua aprovação no Approval Gate\./);
  assert.equal(page.find("button").filter((b) => b.textContent === "Aprovar").length, 0);
});

test("um texto vazio desabilita Aprovar e uma recusa do Rust aparece e relê o quadro", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  let boards = 0;
  const approvals = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board") {
      boards += 1;
      return { available: true, brain: "ok", cards: [card({ moveToken: `tok-${boards}` })] };
    }
    if (cmd === "kanban_approve") {
      approvals.push(args);
      throw "O rascunho expirou (chegou mensagem nova ou passaram 24 h). Nada foi enviado.";
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const field = page.find("textarea")[0];
  const approve = page.find("button").find((b) => b.textContent === "Aprovar");
  field.value = "   ";
  field.fire("input");
  assert.equal(approve.disabled, true);
  approve.fire("click");
  await flush();
  assert.equal(approvals.length, 0, "texto vazio nem chega ao Rust");
  field.value = "Oi";
  field.fire("input");
  assert.equal(approve.disabled, false);
  approve.fire("click");
  await flush();
  assert.equal(approvals.length, 1);
  assert.match(page.textContent, /Não foi possível aprovar: O rascunho expirou/);
  assert.equal(boards, 2, "releu o quadro para pegar os tokens novos");
});

test("rascunho expirado não tem Aprovar e explica por quê", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  internals.invoke = async (cmd) =>
    cmd === "kanban_board" ? { available: true, brain: "ok", cards: [card({ status: "expired", draft: null, draftExpiresAt: null })] } : undefined;
  const page = root();
  await kanbanPage(page, makeCtx());
  assert.equal(page.find("button").filter((b) => b.textContent === "Aprovar").length, 0);
  assert.equal(page.find("textarea").length, 0);
  assert.match(page.textContent, /O rascunho expirou \(chegou mensagem nova ou passaram 24 horas\)/);
});

test("a citação conferida vira [1] que abre a mensagem de origem e a não verificada fica marcada", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const cited = card({
    summary: "Ela pede [1] até [?].",
    summaryParts: [
      { kind: "text", text: "Ela pede " },
      { kind: "cite", number: 1 },
      { kind: "text", text: " até " },
      { kind: "unverified" },
      { kind: "text", text: " e " },
      { kind: "cite", number: 2 },
    ],
    sources: [{ number: 1, messageId: "a2", from: "Ana Sintetica", fromMe: false, text: "Pode mandar o <b>contrato</b> até sexta?", ts: 1_700_000_000_000 }],
  });
  internals.invoke = async (cmd) => (cmd === "kanban_board" ? { available: true, brain: "ok", cards: [cited] } : undefined);
  const page = root();
  await kanbanPage(page, makeCtx());
  assert.match(page.textContent, /Ela pede \[1\] até não verificada e \[2\]/);
  assert.ok(!page.textContent.includes("Pode mandar o"), "a mensagem só aparece ao clicar");
  const cites = page.find("button").filter((b) => /^\[\d\]$/.test(b.textContent));
  assert.deepEqual(cites.map((b) => b.textContent), ["[1]"], "a [2] não tem mensagem na cópia e não é clicável");
  cites[0].fire("click");
  assert.match(page.textContent, /Mensagem citada \[1\] · Ana Sintetica/);
  assert.ok(page.textContent.includes("Pode mandar o <b>contrato</b> até sexta?"), "o texto entra como texto, nunca como HTML");
  assert.equal(page.find("b").filter((b) => b.textContent === "contrato").length, 0, "o <b> da mensagem não virou elemento");
  cites[0].fire("click");
  assert.ok(!page.textContent.includes("Pode mandar o"), "outro clique fecha");
  // Um cartão de antes das citações (sem os campos) continua desenhando o resumo.
  const old = card({ summaryParts: undefined, sources: undefined, receipt: undefined, draftExpiresAt: undefined });
  internals.invoke = async (cmd) => (cmd === "kanban_board" ? { available: true, brain: "ok", cards: [old] } : undefined);
  const again = root();
  await kanbanPage(again, makeCtx());
  assert.match(again.textContent, /Quer o contrato até sexta\./);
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
