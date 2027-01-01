// Quadro de conversas (J2.3): a projeção pura e a página do Hub, com dados sintéticos. A regra de
// "precisa de resposta", o resumo e o estado do cartão (colunas, token de uso único) estão testados
// no Rust (src-tauri/src/whatsapp/resposta.rs e kanban.rs); aqui se confere só o que a tela mostra
// e o que ela manda de volta.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush, makeCtxFor } from "./helpers.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const kanban = await import("../src/core/kanban.ts");
const { kanbanPage } = await import("../src/hub/pages/kanban.ts");
const { setLanguage, lookup } = await import("../src/i18n/i18n.ts");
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

const makeCtx = makeCtxFor(root);

test("as colunas saem na ordem do D30 e cada cartão cai na sua", () => {
  assert.deepEqual(kanban.COLUMN_ORDER, [
    "precisa",
    "afazer",
    "esperando",
    "feito",
    "nao",
  ]);
  const groups = kanban.groupByColumn([
    card(),
    card({ id: "b", column: "feito" }),
    card({ id: "c", column: "precisa" }),
  ]);
  assert.deepEqual(
    groups.precisa.map((c) => c.id),
    ["0123456789abcdef", "c"],
  );
  assert.equal(groups.feito.length, 1);
  assert.equal(
    groups.afazer.length + groups.esperando.length + groups.nao.length,
    0,
  );
  // Um cartão só pode ir para as outras colunas, nunca para a que já está.
  assert.deepEqual(kanban.moveTargets(card({ column: "esperando" })), [
    "precisa",
    "afazer",
    "feito",
    "nao",
  ]);
});

test("os títulos das colunas e as frases novas estão em português", () => {
  setLanguage("pt-BR");
  try {
    assert.deepEqual(kanban.COLUMN_ORDER.map(kanban.columnTitle), [
      "Precisa de você",
      "A fazer",
      "Esperando alguém",
      "Feito",
      "Não vou fazer",
    ]);
    assert.match(
      kanban.approveHint(),
      /^Aprovar cria um rascunho e abre a janela de confirmação; nada é enviado até você confirmar lá\./,
    );
    assert.match(
      kanban.statusNote(card({ status: "expired" })),
      /rascunho expirou/,
    );
    assert.match(kanban.statusNote(card({ status: "noQuota" })), /Sem cota/);
    assert.match(kanban.statusNote(card({ status: "noBrain" })), /Sem cérebro/);
    assert.match(
      kanban.statusNote(card({ status: "stale" })),
      /rascunho fica oculto/,
    );
    assert.equal(kanban.statusNote(card()), null);
    assert.match(
      kanban.brainNote({ available: false, brain: "ok", cards: [] }),
      /Ligue/,
    );
    assert.match(
      kanban.brainNote({ available: true, brain: "semCota", cards: [] }),
      /Sem cota/,
    );
    assert.equal(
      kanban.brainNote({ available: true, brain: "ok", cards: [] }),
      null,
    );
    for (const key of [
      "Conversation board",
      "Needs you",
      "Approving…",
      "not verified",
      "Cited message",
      "Move to…",
    ]) {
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
    assert.match(
      kanban.summaryLine(card({ summary: null, status: "noQuota" })),
      /Sem cota/,
    );
    assert.match(
      kanban.summaryLine(card({ summary: null, status: "pending" })),
      /Resumo a caminho/,
    );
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
          card({
            id: "b",
            title: "Grupo Sintetico",
            group: true,
            summary: null,
            summaryParts: [],
            draft: null,
            status: "noQuota",
            moveToken: "tok-2",
          }),
          card({
            id: "c",
            column: "feito",
            status: "stale",
            draft: "não deve aparecer",
            moveToken: "tok-3",
          }),
        ],
      };
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const text = page.textContent;
  for (const title of [
    "Precisa de você",
    "A fazer",
    "Esperando alguém",
    "Feito",
    "Não vou fazer",
  ])
    assert.match(text, new RegExp(title));
  assert.match(text, /Ana Sintetica/);
  assert.match(text, /Quer o contrato até sexta\./);
  assert.match(text, /Sem cota: as duas assinaturas estão abaixo de 10 %/);
  assert.ok(
    !text.includes("não deve aparecer"),
    "rascunho de cartão desatualizado não aparece",
  );
  const approve = page
    .find("button")
    .filter((b) => b.textContent === "Aprovar");
  assert.equal(approve.length, 1, "um 'Aprovar', só no cartão com rascunho");
  assert.notEqual(approve[0].disabled, true);
  assert.match(text, /Aprovar cria um rascunho e abre a janela de confirmação/);
  assert.match(text, /rascunho vale até/);
  assert.ok(
    page.find("button").some((b) => b.textContent === "Copiar rascunho"),
  );
  assert.equal(
    page.find("textarea")[0].value,
    "Mando até sexta.",
    "o rascunho aparece num campo editável",
  );
  assert.ok(
    !sentCommands.some((c) => /send|approve|enviar/i.test(c.cmd)),
    "sem clique em Aprovar nenhum comando de envio é chamado",
  );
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
    if (cmd === "kanban_board")
      return { available: true, brain: "ok", cards: [card()] };
    if (cmd === "kanban_approve") {
      approvals.push(args);
      await new Promise((resolve) => (release = resolve));
      return {
        available: true,
        brain: "ok",
        cards: [
          card({
            column: "esperando",
            draft: null,
            draftExpiresAt: null,
            status: "expired",
            receipt: { ts: 1_700_000_100_000, draftId: "d-123" },
            moveToken: "tok-novo",
          }),
        ],
      };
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
  assert.deepEqual(
    approvals,
    [
      {
        id: "0123456789abcdef",
        token: "tok-1",
        text: "Mando até sexta, combinado!",
      },
    ],
    "um pedido só, com o texto editado",
  );
  release();
  await flush();
  assert.equal(page.find("textarea").length, 0, "o rascunho saiu do cartão");
  assert.match(
    page.textContent,
    /Janela de confirmação aberta\. Confirme o envio por lá\./,
  );
  assert.match(
    page.textContent,
    /Rascunho criado em .* \(id d-123\)\. Esperando sua confirmação na janela de confirmação\./,
  );
  assert.equal(
    page.find("button").filter((b) => b.textContent === "Aprovar").length,
    0,
  );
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
      return {
        available: true,
        brain: "ok",
        cards: [card({ moveToken: `tok-${boards}` })],
      };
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
  assert.match(
    page.textContent,
    /Não foi possível aprovar: O rascunho expirou/,
  );
  assert.equal(boards, 2, "releu o quadro para pegar os tokens novos");
});

test("rascunho expirado não tem Aprovar e explica por quê", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  internals.invoke = async (cmd) =>
    cmd === "kanban_board"
      ? {
          available: true,
          brain: "ok",
          cards: [
            card({ status: "expired", draft: null, draftExpiresAt: null }),
          ],
        }
      : undefined;
  const page = root();
  await kanbanPage(page, makeCtx());
  assert.equal(
    page.find("button").filter((b) => b.textContent === "Aprovar").length,
    0,
  );
  assert.equal(page.find("textarea").length, 0);
  assert.match(
    page.textContent,
    /O rascunho expirou \(chegou mensagem nova ou passaram 24 horas\)/,
  );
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
    sources: [
      {
        number: 1,
        messageId: "a2",
        from: "Ana Sintetica",
        fromMe: false,
        text: "Pode mandar o <b>contrato</b> até sexta?",
        ts: 1_700_000_000_000,
      },
    ],
  });
  internals.invoke = async (cmd) =>
    cmd === "kanban_board"
      ? { available: true, brain: "ok", cards: [cited] }
      : undefined;
  const page = root();
  await kanbanPage(page, makeCtx());
  assert.match(page.textContent, /Ela pede \[1\] até não verificada e \[2\]/);
  assert.ok(
    !page.textContent.includes("Pode mandar o"),
    "a mensagem só aparece ao clicar",
  );
  const cites = page
    .find("button")
    .filter((b) => /^\[\d\]$/.test(b.textContent));
  assert.deepEqual(
    cites.map((b) => b.textContent),
    ["[1]"],
    "a [2] não tem mensagem na cópia e não é clicável",
  );
  cites[0].fire("click");
  assert.match(page.textContent, /Mensagem citada \[1\] · Ana Sintetica/);
  assert.ok(
    page.textContent.includes("Pode mandar o <b>contrato</b> até sexta?"),
    "o texto entra como texto, nunca como HTML",
  );
  assert.equal(
    page.find("b").filter((b) => b.textContent === "contrato").length,
    0,
    "o <b> da mensagem não virou elemento",
  );
  cites[0].fire("click");
  assert.ok(!page.textContent.includes("Pode mandar o"), "outro clique fecha");
  // Um cartão de antes das citações (sem os campos) continua desenhando o resumo.
  const old = card({
    summaryParts: undefined,
    sources: undefined,
    receipt: undefined,
    draftExpiresAt: undefined,
  });
  internals.invoke = async (cmd) =>
    cmd === "kanban_board"
      ? { available: true, brain: "ok", cards: [old] }
      : undefined;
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
    if (cmd === "kanban_board")
      return { available: true, brain: "ok", cards: [card()] };
    if (cmd === "kanban_move") {
      moves.push(args);
      return {
        available: true,
        brain: "ok",
        cards: [card({ column: args.to, moveToken: "tok-novo" })],
      };
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const select = page.find("select")[0];
  assert.ok(select, "o cartão tem o menu 'Mover para…'");
  const options = select
    .find("option")
    .map((o) => o.getAttribute("value"))
    .filter(Boolean);
  assert.deepEqual(
    options,
    ["afazer", "esperando", "feito", "nao"],
    "sem a coluna em que o cartão já está",
  );
  select.value = "esperando";
  select.fire("change");
  await flush();
  assert.deepEqual(moves, [
    { id: "0123456789abcdef", token: "tok-1", to: "esperando" },
  ]);
  const waiting = page
    .find("section")
    .find((s) => s.getAttribute("data-column") === "esperando");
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
      return {
        available: true,
        brain: "ok",
        cards: [card({ moveToken: `tok-${boards}` })],
      };
    }
    if (cmd === "kanban_move")
      throw "O pedido não pertence a este cartão (ou já foi usado). Nada foi movido.";
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const select = page.find("select")[0];
  select.value = "feito";
  select.fire("change");
  await flush();
  assert.match(
    page.textContent,
    /Não foi possível mover o cartão: O pedido não pertence/,
  );
  assert.equal(boards, 2, "releu o quadro para pegar os tokens novos");
});

test("sem a cópia aberta a página explica o que ligar e não mostra cartão", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  internals.invoke = async (cmd) =>
    cmd === "kanban_board"
      ? { available: false, brain: "ok", cards: [] }
      : undefined;
  const page = root();
  await kanbanPage(page, makeCtx());
  assert.match(
    page.textContent,
    /Ligue “Ler meu WhatsApp pessoal” nos Ajustes/,
  );
  assert.equal(page.find("select").length, 0);
});

// ── J3: e-mail no quadro e limpeza em grupos (dados sintéticos) ──

const mailCard = (over = {}) =>
  card({
    id: "mail-0123456789abcdef",
    kind: "email",
    title: "Remetente Sintetico 1",
    group: false,
    summary: "pede resposta sobre o orçamento",
    summaryParts: [{ kind: "text", text: "pede resposta sobre o orçamento" }],
    draft: null,
    draftExpiresAt: null,
    moveToken: "tok-mail",
    mail: { sender: "Remetente Sintetico 1", subject: "Assunto sintetico 1" },
    ...over,
  });

const groupOf = (id, n) => ({
  id,
  token: `tok-${id}`,
  items: Array.from({ length: n }, (_, i) => ({
    id: `mail-${id}-${i}`,
    sender: `Loja ${i}`,
    subject: `Oferta ${i}`,
    date: 1_700_000_000_000 + i * 60_000,
  })),
});

const accountsView = (personal = "pessoal@exemplo.test") => ({
  accounts: ["pessoal@exemplo.test", "trabalho@exemplo.test"],
  personal,
  mailcraft: true,
  triaged: true,
});

test("o cartão de e-mail mostra remetente, assunto, resumo e hora, e só tem Responder e Mover (nada de enviar)", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const sent = [];
  internals.invoke = async (cmd, args) => {
    sent.push({ cmd, args });
    if (cmd === "kanban_board")
      return {
        available: false,
        brain: "ok",
        mailPersonal: true,
        cards: [mailCard()],
      };
    if (cmd === "kanban_mail_accounts") return accountsView();
    if (cmd === "kanban_mail_cleanup")
      return { state: "ok", groups: [], undo: null };
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const text = page.textContent;
  assert.match(text, /Remetente Sintetico 1/);
  assert.match(text, /Assunto sintetico 1/);
  assert.match(text, /pede resposta sobre o orçamento/);
  assert.match(text, /recebido /);
  assert.ok(
    !/Ligue “Ler meu WhatsApp/.test(text),
    "só e-mail: o aviso do WhatsApp não aparece enquanto há cartões",
  );
  const mailEl = page.find(".kb-mail-card")[0];
  assert.ok(mailEl, "o cartão de e-mail está no quadro");
  assert.deepEqual(
    mailEl
      .find("button")
      .map((b) => b.textContent)
      .sort(),
    ["Concluir", "Responder"],
  );
  assert.equal(
    page.find("textarea").length,
    0,
    "e-mail não tem rascunho do Lumen nem Aprovar",
  );
  assert.ok(
    !sent.some((c) => /send|approve|enviar|delete|apagar/i.test(c.cmd)),
    "nenhum comando de envio ou de apagar é chamado",
  );
  // Responder pede o rascunho do MailCraft com o id do cartão, sem token nem texto.
  mailEl.find("button")[0].fire("click");
  await flush();
  assert.deepEqual(
    sent.filter((c) => c.cmd === "kanban_mail_reply"),
    [{ cmd: "kanban_mail_reply", args: { id: "mail-0123456789abcdef" } }],
  );
  assert.match(
    page.textContent,
    /Rascunho de resposta aberto\. Nada foi enviado\./,
  );
});

test("mover um cartão de e-mail usa o mesmo comando e o token de uso único do cartão", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const moves = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board")
      return {
        available: true,
        brain: "ok",
        mailPersonal: true,
        cards: [
          mailCard({ moveToken: moves.length ? "tok-novo" : "tok-mail" }),
        ],
      };
    if (cmd === "kanban_move") {
      moves.push(args);
      return {
        available: true,
        brain: "ok",
        mailPersonal: true,
        cards: [mailCard({ column: "feito", moveToken: "tok-novo" })],
      };
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const select = page.find("select")[0];
  select.value = "feito";
  select.fire("change");
  await flush();
  assert.deepEqual(moves, [
    { id: "mail-0123456789abcdef", token: "tok-mail", to: "feito" },
  ]);
  assert.match(
    page.find("section").find((s) => s.getAttribute("data-column") === "feito")
      .textContent,
    /Remetente Sintetico 1/,
  );
});

test("a conta pessoal: a lista traz as contas, sem escolha o aviso aparece e escolher chama o Rust e relê", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  let personal = null;
  const calls = [];
  internals.invoke = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "kanban_board")
      return {
        available: false,
        brain: "ok",
        mailPersonal: personal !== null,
        cards: [],
      };
    if (cmd === "kanban_mail_accounts") return accountsView(personal);
    if (cmd === "kanban_mail_cleanup")
      return {
        state: personal ? "semTriagem" : "semConta",
        groups: [],
        undo: null,
      };
    if (cmd === "kanban_mail_set_personal") {
      personal = args.account;
      return undefined;
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  assert.match(page.textContent, /Conta de e-mail pessoal/);
  assert.match(
    page.textContent,
    /Escolha a conta de e-mail pessoal para trazer e-mails ao quadro\./,
  );
  assert.match(
    page.textContent,
    /Sem escolha, nenhum e-mail entra no quadro\./,
  );
  const account = page
    .find("select")
    .find((s) => s.classList.contains("kb-account"));
  assert.deepEqual(
    account.children.map((o) => o.textContent),
    [
      "Nenhuma conta escolhida",
      "pessoal@exemplo.test",
      "trabalho@exemplo.test",
    ],
  );
  assert.equal(account.value, "");
  account.value = "pessoal@exemplo.test";
  account.fire("change");
  await flush();
  assert.deepEqual(
    calls
      .filter((c) => c.cmd === "kanban_mail_set_personal")
      .map((c) => c.args),
    [{ account: "pessoal@exemplo.test" }],
  );
  assert.match(page.textContent, /Faça a triagem na página E-mail/);
  assert.ok(
    !/Escolha a conta de e-mail pessoal para trazer/.test(page.textContent),
  );
  // Voltar para "nenhuma" manda null.
  const again = page
    .find("select")
    .find((s) => s.classList.contains("kb-account"));
  again.value = "";
  again.fire("change");
  await flush();
  assert.deepEqual(
    calls
      .filter((c) => c.cmd === "kanban_mail_set_personal")
      .map((c) => c.args.account),
    ["pessoal@exemplo.test", null],
  );
});

test("a limpeza mostra o grupo com a lista, tirar um item muda a contagem e o clique manda só os marcados", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const archives = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board")
      return { available: false, brain: "ok", mailPersonal: true, cards: [] };
    if (cmd === "kanban_mail_accounts") return accountsView();
    if (cmd === "kanban_mail_cleanup")
      return {
        state: "ok",
        groups: archives.length
          ? []
          : [groupOf("promocoes", 5), groupOf("avisos", 2)],
        undo: archives.length
          ? { batch: "lote-1", count: 4, ts: 1_700_000_100_000 }
          : null,
      };
    if (cmd === "kanban_mail_archive") {
      archives.push(args);
      return { archived: 4, error: null, batch: "lote-1" };
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  assert.match(page.textContent, /5 promoções e newsletters: arquivar\?/);
  assert.match(page.textContent, /2 avisos automáticos: arquivar\?/);
  assert.match(page.textContent, /Nada sai da caixa sem o seu clique/);
  assert.equal(archives.length, 0, "ver a proposta não arquiva nada");
  const promo = page
    .find("div")
    .find((d) => d.getAttribute("data-group") === "promocoes");
  assert.match(promo.textContent, /Loja 0/);
  assert.match(
    promo.textContent,
    /Oferta 4/,
    "a lista inteira do grupo está à vista",
  );
  const boxes = promo.find("input");
  assert.equal(boxes.length, 5);
  assert.ok(boxes.every((b) => b.checked));
  const archive = promo
    .find("button")
    .find((b) => /^Arquivar/.test(b.textContent));
  assert.equal(archive.textContent, "Arquivar 5");
  boxes[2].checked = false;
  boxes[2].fire("change");
  assert.equal(archive.textContent, "Arquivar 4");
  archive.fire("click");
  await flush();
  assert.equal(archives.length, 1);
  assert.deepEqual(archives[0], {
    group: "promocoes",
    token: "tok-promocoes",
    ids: [
      "mail-promocoes-0",
      "mail-promocoes-1",
      "mail-promocoes-3",
      "mail-promocoes-4",
    ],
    keep: ["mail-promocoes-2"],
  });
  assert.match(page.textContent, /4 mensagens arquivadas/);
  const undoStrip = page
    .find("div")
    .find((d) => d.classList.contains("kb-undo"));
  assert.ok(undoStrip, "o Desfazer do lote aparece");
});

test("Desfazer manda o lote e mostra quantas voltaram, inclusive as que falharam", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const undos = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board")
      return { available: false, brain: "ok", mailPersonal: true, cards: [] };
    if (cmd === "kanban_mail_accounts") return accountsView();
    if (cmd === "kanban_mail_cleanup")
      return {
        state: "ok",
        groups: [],
        undo: undos.length
          ? null
          : { batch: "lote-9", count: 6, ts: 1_700_000_100_000 },
      };
    if (cmd === "kanban_mail_undo") {
      undos.push(args);
      return { restored: 5, failed: 1, error: "MailCraft não respondeu" };
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  assert.match(page.textContent, /6 mensagens arquivadas/);
  page
    .find("button")
    .find((b) => b.textContent === "Desfazer")
    .fire("click");
  await flush();
  assert.deepEqual(undos, [{ batch: "lote-9" }]);
  assert.match(
    page.textContent,
    /5 mensagens de volta à Entrada\. 1 não voltaram; tente de novo\./,
  );
});

test("sem MailCraft, sem conta ou sem triagem a página explica e não propõe grupo", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  assert.equal(
    kanban.mailNote({ state: "ok", groups: [], undo: null }, true),
    null,
  );
  assert.match(
    kanban.mailNote({ state: "semMailCraft", groups: [], undo: null }, true),
    /Contas conectadas \(Outlook\/Gmail\) ou MailCraft/,
  );
  assert.match(
    kanban.mailNote({ state: "semConta", groups: [], undo: null }, false),
    /Escolha a conta de e-mail pessoal/,
  );
  assert.match(
    kanban.mailNote({ state: "ok", groups: [], undo: null }, false),
    /Escolha a conta de e-mail pessoal/,
  );
  assert.match(
    kanban.mailNote({ state: "semTriagem", groups: [], undo: null }, true),
    /Fazer triagem/,
  );
  assert.equal(kanban.mailNote(null, true), null);
  assert.equal(
    kanban.groupTitle("promocoes", 37),
    "37 promoções e newsletters: arquivar?",
  );
  assert.deepEqual(
    kanban.checkedIds(groupOf("avisos", 3).items, new Set(["mail-avisos-1"])),
    ["mail-avisos-0", "mail-avisos-2"],
  );
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board")
      return { available: false, brain: "ok", mailPersonal: false, cards: [] };
    if (cmd === "kanban_mail_accounts")
      return { accounts: [], personal: null, mailcraft: true, triaged: false };
    if (cmd === "kanban_mail_cleanup")
      return {
        state: "semConta",
        groups: [groupOf("promocoes", 3)],
        undo: null,
      };
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  assert.ok(
    !/promoções e newsletters: arquivar/.test(page.textContent),
    "sem conta pessoal nenhum grupo é desenhado",
  );
  assert.match(page.textContent, /Nenhuma conta de e-mail encontrada/);
  assert.equal(
    page.find("button").filter((b) => /Arquivar/.test(b.textContent)).length,
    0,
  );
});

test("a página e a ponte novas não têm comando de envio nem de apagar", async () => {
  const { readFileSync } = await import("node:fs");
  const files = ["../src/core/kanban.ts", "../src/hub/pages/kanban.ts"].map(
    (f) => readFileSync(new URL(f, import.meta.url), "utf8"),
  );
  const invoked = files.flatMap((src) =>
    [...src.matchAll(/"(kanban_[a-z_]+|mail_[a-z_]+)"/g)].map((m) => m[1]),
  );
  assert.ok(
    invoked.includes("kanban_mail_archive") &&
      invoked.includes("kanban_mail_undo"),
  );
  for (const cmd of invoked)
    assert.ok(!/send|delete|discard|junk/.test(cmd), cmd);
});

// ── J11.4: sessão delegada no quadro (dados sintéticos) ──

const sessionCard = (over = {}) =>
  card({
    id: "sessao-0123456789abcdef",
    kind: "sessao",
    column: "afazer",
    title: "Claude Code · site",
    summary: null,
    summaryParts: [],
    draft: null,
    draftExpiresAt: null,
    moveToken: "tok-sessao",
    mail: null,
    ...over,
  });

test("o cartão de sessão delegada mostra agente, projeto e o estado, e só se move entre A fazer, Feito e Não vou fazer", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  assert.deepEqual(kanban.moveTargets(sessionCard()), ["feito", "nao"]);
  assert.deepEqual(kanban.moveTargets(sessionCard({ column: "feito" })), [
    "afazer",
    "nao",
  ]);
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board")
      return {
        available: false,
        brain: "ok",
        mailPersonal: false,
        cards: [
          sessionCard(),
          sessionCard({
            id: "sessao-b",
            column: "feito",
            title: "Codex · api",
          }),
        ],
      };
    if (cmd === "kanban_mail_accounts") return accountsView();
    if (cmd === "kanban_mail_cleanup")
      return { state: "ok", groups: [], undo: null };
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const text = page.textContent;
  assert.match(text, /Claude Code · site/);
  assert.match(text, /Codex · api/);
  assert.match(text, /Sessão delegada/);
  assert.match(text, /Em andamento/);
  assert.match(text, /Sessão concluída/);
  assert.equal(
    page.find("textarea").length,
    0,
    "sessão não tem rascunho nem Aprovar",
  );
});

test("quadro vazio mostra cartão guiado de boas-vindas com navegação para E-mail, Integrações e recarga", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("en");
  let boardCalls = 0;
  let sendCard = false;
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      boardCalls += 1;
      return { available: true, brain: "ok", cards: sendCard ? [card()] : [] };
    }
    if (cmd === "orbit_board") return { connected: false, cards: [] };
    return undefined;
  };
  const navigated = [];
  const ctx = { ...makeCtx(), navigate: (pageId) => navigated.push(pageId) };
  const page = root();
  await kanbanPage(page, ctx);
  await flush();

  // Empty board renders a single onboarding card and zero empty columns.
  assert.equal(
    page.find(".kb-column").length,
    0,
    "empty board does not render 5 empty columns",
  );
  const emptyCard = page.find(".hub-state-empty")[0];
  assert.ok(emptyCard, "empty board renders guided onboarding card");
  assert.match(emptyCard.textContent, /Nenhuma tarefa pendente/);

  const buttons = emptyCard.find("button");
  const emailBtn = buttons.find((b) => b.textContent === "Connect E-mail");
  const integrationsBtn = buttons.find(
    (b) => b.textContent === "Open Integrations",
  );
  const retryBtn = buttons.find((b) => b.textContent === "Check again");
  assert.ok(
    emailBtn && integrationsBtn && retryBtn,
    "onboarding card has Connect E-mail, Open Integrations, and Check again buttons",
  );

  emailBtn.fire("click");
  integrationsBtn.fire("click");
  assert.deepEqual(navigated, ["mailOverview", "integrations"]);

  // Clicking Check again reloads and switches to the adaptive board with 3 active columns
  // (empty terminal columns Finished and Won't do stay collapsed until toggled).
  sendCard = true;
  const before = boardCalls;
  retryBtn.fire("click");
  await flush();
  assert.ok(boardCalls > before, "Check again re-fetches kanban_board");
  assert.equal(page.find(".hub-state-empty").length, 0);
  assert.equal(
    page.find(".kb-column").length,
    3,
    "populated board renders the 3 active columns by default",
  );
  const doneToggle = page
    .find("button")
    .find((b) => b.getAttribute("data-toggle-column") === "feito");
  assert.ok(doneToggle, "collapsed Finished column has a toolbar toggle");
  doneToggle.fire("click");
  assert.equal(
    page.find(".kb-column").length,
    4,
    "clicking the Finished toggle expands the column",
  );
  page
    .find("button")
    .find((b) => b.getAttribute("data-toggle-column") === "feito")
    .fire("click");
  assert.equal(
    page.find(".kb-column").length,
    3,
    "clicking again collapses Finished back",
  );
});

test.skip("filtros de origem e busca textual atualizam cartões e contadores localmente sem novas chamadas IPC", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  let boardCalls = 0;
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      boardCalls += 1;
      return {
        available: true,
        brain: "ok",
        mailPersonal: true,
        cards: [
          card({
            id: "wa-1",
            title: "Mariana Silva",
            summary: "Confirmar reunião de amanhã.",
          }),
          mailCard({
            id: "mail-1",
            mail: {
              sender: "Banco Exemplo",
              subject: "Fatura mensal disponível",
            },
            summary: "Fatura fechada",
          }),
          sessionCard({
            id: "sessao-1",
            title: "Claude Code · lumen",
            column: "afazer",
          }),
        ],
      };
    }
    if (cmd === "orbit_board") {
      return {
        state: "ok",
        createToken: "tok-c",
        root: "C:\\orbit",
        cards: [
          {
            id: "orbit-1",
            orbitId: 1,
            column: "afazer",
            title: "Revisar proposta trimestral",
            clientId: "c1",
            clientName: "Beta SA",
            dueOn: "2026-12-16",
            dueTime: null,
            priority: null,
            overdue: false,
            daysOverdue: 0,
            done: false,
            canComplete: true,
            moveToken: "tok-o",
          },
        ],
      };
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const initialCalls = boardCalls;

  const precisaCount = () =>
    page
      .find("section")
      .find((s) => s.getAttribute("data-column") === "precisa")
      .find(".kb-count")[0].textContent;
  const afazerCount = () =>
    page
      .find("section")
      .find((s) => s.getAttribute("data-column") === "afazer")
      .find(".kb-count")[0].textContent;

  assert.equal(precisaCount(), "2");
  assert.equal(afazerCount(), "2");

  // Filtrar por Sessões mostra só o cartão de sessão delegada.
  const sessionsPill = page
    .find("button")
    .find((b) => b.getAttribute("data-filter") === "sessao");
  sessionsPill.fire("click");
  assert.equal(precisaCount(), "0");
  assert.equal(afazerCount(), "1");
  assert.match(page.find(".kb-board")[0].textContent, /Claude Code · lumen/);
  assert.ok(!page.find(".kb-board")[0].textContent.includes("Mariana Silva"));

  // Voltar para Todos e filtrar por texto (nome do cliente Orbit).
  page
    .find("button")
    .find((b) => b.getAttribute("data-filter") === "all")
    .fire("click");
  const search = page.find(".kb-search")[0];
  search.value = "Beta SA";
  search.fire("input");
  assert.equal(precisaCount(), "0");
  assert.equal(afazerCount(), "1");
  assert.match(
    page.find(".kb-board")[0].textContent,
    /Revisar proposta trimestral/,
  );
  assert.equal(
    boardCalls,
    initialCalls,
    "filtragem local não faz novas chamadas IPC",
  );

  // Busca sem resultados exibe barra compacta com Limpar filtros e restaura todos os cartões.
  search.value = "termo-que-nao-existe";
  search.fire("input");
  const emptyBar = page.find(".kb-filter-empty")[0];
  assert.ok(
    emptyBar,
    "filtro sem resultados mostra barra compacta de estado vazio",
  );
  assert.equal(emptyBar.getAttribute("role"), "status");
  assert.match(
    emptyBar.textContent,
    /Nenhum item corresponde ao filtro atual\./,
  );
  const clearBtn = emptyBar
    .find("button")
    .find((b) => b.textContent === "Limpar filtros");
  assert.ok(clearBtn, "barra vazia oferece botão Limpar filtros");
  clearBtn.fire("click");
  assert.equal(page.find(".kb-filter-empty").length, 0);
  assert.equal(search.value, "");
  assert.equal(precisaCount(), "2");
  assert.equal(afazerCount(), "2");
  assert.equal(
    document.activeElement,
    search,
    "Limpar filtros mantém foco previsível no campo de busca",
  );
});

test.skip("gavetas de Limpeza e Orbit começam recolhidas, abrem sob demanda sem recarregar o quadro e Desfazer fica visível", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  let boardCalls = 0;
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      boardCalls += 1;
      return {
        available: true,
        brain: "ok",
        mailPersonal: true,
        cards: [card()],
      };
    }
    if (cmd === "kanban_mail_accounts") return accountsView();
    if (cmd === "kanban_mail_cleanup") {
      return {
        state: "ok",
        groups: [groupOf("promocoes", 3)],
        undo: { batch: "lote-undo", count: 2, ts: 1_700_000_100_000 },
      };
    }
    if (cmd === "orbit_board") {
      return {
        state: "ok",
        createToken: "tok-c",
        root: "C:\\orbit",
        cards: [],
      };
    }
    return undefined;
  };
  const page = root();
  const ctx = makeCtx();
  await kanbanPage(page, ctx);
  const callsAfterLoad = boardCalls;

  const mailDrawer = page.find(".kb-drawer")[0];
  const orbitDrawer = page.find(".kb-drawer")[1];
  assert.equal(mailDrawer.id, "kb-drawer-mail");
  assert.equal(mailDrawer.getAttribute("role"), "region");
  assert.equal(
    mailDrawer.getAttribute("aria-label"),
    "Conta de e-mail pessoal",
  );
  assert.equal(orbitDrawer.id, "kb-drawer-orbit");
  assert.equal(orbitDrawer.getAttribute("role"), "region");
  assert.equal(orbitDrawer.getAttribute("aria-label"), "Orbit (trabalho)");
  assert.equal(mailDrawer.hidden, true, "gaveta de e-mail começa recolhida");
  assert.equal(orbitDrawer.hidden, true, "gaveta do Orbit começa recolhida");

  // Faixa de Desfazer fica fora da gaveta recolhida, visível acima do quadro.
  const undoSlot = page.find(".kb-undo-slot")[0];
  assert.match(undoSlot.textContent, /2 mensagens arquivadas/);
  assert.ok(undoSlot.find("button").some((b) => b.textContent === "Desfazer"));

  const mailBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-drawer") === "mail");
  const orbitBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-drawer") === "orbit");
  assert.equal(mailBtn.textContent, "Limpeza (3)");
  assert.equal(mailBtn.getAttribute("aria-controls"), "kb-drawer-mail");
  assert.equal(mailBtn.getAttribute("aria-expanded"), "false");
  assert.equal(orbitBtn.textContent, "Orbit · Nova pendência");
  assert.equal(orbitBtn.getAttribute("aria-controls"), "kb-drawer-orbit");
  assert.equal(orbitBtn.getAttribute("aria-expanded"), "false");

  // Abrir gaveta de e-mail move foco para dentro da gaveta.
  mailBtn.fire("click");
  assert.equal(mailDrawer.hidden, false);
  assert.equal(mailBtn.getAttribute("aria-expanded"), "true");
  assert.equal(orbitDrawer.hidden, true);
  assert.ok(
    mailDrawer.contains(document.activeElement),
    "abrir a gaveta de e-mail move foco para o primeiro controle focável interno",
  );

  // Escape fecha a gaveta de e-mail e devolve foco ao gatilho.
  mailDrawer.fire("keydown", { key: "Escape" });
  assert.equal(mailDrawer.hidden, true);
  assert.equal(mailBtn.getAttribute("aria-expanded"), "false");
  assert.equal(
    document.activeElement,
    mailBtn,
    "Escape na gaveta de e-mail devolve foco ao gatilho",
  );

  // Botão Fechar da gaveta de e-mail devolve foco ao gatilho.
  mailBtn.fire("click");
  const mailCloseBtn = mailDrawer
    .find("button")
    .find((b) => b.textContent === "Fechar");
  assert.ok(mailCloseBtn);
  mailCloseBtn.fire("click");
  assert.equal(mailDrawer.hidden, true);
  assert.equal(
    document.activeElement,
    mailBtn,
    "Fechar na gaveta de e-mail devolve foco ao gatilho",
  );

  // Abrir gaveta do Orbit move foco para dentro e Escape / Fechar restauram foco ao gatilho.
  orbitBtn.fire("click");
  assert.equal(mailDrawer.hidden, true);
  assert.equal(orbitDrawer.hidden, false);
  assert.equal(orbitBtn.getAttribute("aria-expanded"), "true");
  assert.ok(
    orbitDrawer.contains(document.activeElement),
    "abrir a gaveta do Orbit move foco para dentro dela",
  );
  orbitDrawer.fire("keydown", { key: "Escape" });
  assert.equal(orbitDrawer.hidden, true);
  assert.equal(
    document.activeElement,
    orbitBtn,
    "Escape na gaveta do Orbit devolve foco ao gatilho",
  );
  orbitBtn.fire("click");
  const orbitCloseBtn = orbitDrawer
    .find("button")
    .find((b) => b.textContent === "Fechar");
  assert.ok(orbitCloseBtn);
  orbitCloseBtn.fire("click");
  assert.equal(orbitDrawer.hidden, true);
  assert.equal(
    document.activeElement,
    orbitBtn,
    "Fechar na gaveta do Orbit devolve foco ao gatilho",
  );

  // ctx.onLeave limpa listeners de teclado da página.
  orbitBtn.fire("click");
  assert.equal(orbitDrawer.hidden, false);
  ctx.onLeave?.();
  orbitDrawer.fire("keydown", { key: "Escape" });
  assert.equal(
    orbitDrawer.hidden,
    false,
    "após onLeave o listener de Escape das gavetas não dispara mais",
  );

  assert.equal(
    boardCalls,
    callsAfterLoad,
    "abrir gavetas não recarrega o quadro",
  );
});

test("Retomar sessão chama kanban_open_session com o id do cartão e informa erro claro quando indisponível", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const opened = [];
  let fail = false;
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        cards: [sessionCard({ id: "sessao-abc123" })],
      };
    }
    if (cmd === "kanban_open_session") {
      opened.push(args);
      if (fail) throw "Não há terminal ou pasta vinculada para esta sessão.";
      return undefined;
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const resumeBtn = page
    .find("button")
    .find((b) => b.textContent === "Retomar sessão");
  assert.ok(resumeBtn, "cartão de sessão exibe Retomar sessão");
  assert.equal(
    resumeBtn.getAttribute("aria-label"),
    "Retomar sessão: Claude Code · site",
    "Retomar sessão expõe aria-label contextual com o título do cartão",
  );
  resumeBtn.fire("click");
  await flush();
  assert.deepEqual(opened, [{ id: "sessao-abc123" }]);
  assert.match(page.textContent, /Janela da sessão aberta\./);

  fail = true;
  resumeBtn.fire("click");
  await flush();
  assert.match(
    page.textContent,
    /Não foi possível retomar a sessão: Não há terminal ou pasta vinculada/,
  );
});

test("editor de rascunho começa recolhido sob Editar rascunho e expande ao clicar", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  internals.invoke = async (cmd) =>
    cmd === "kanban_board"
      ? { available: true, brain: "ok", cards: [card()] }
      : undefined;
  const page = root();
  await kanbanPage(page, makeCtx());
  const editor = page.find(".kb-draft-editor")[0];
  const preview = page.find(".kb-draft-preview")[0];
  const editBtn = page
    .find("button")
    .find((b) => b.textContent === "Editar rascunho");
  assert.ok(editor && preview && editBtn);
  assert.equal(editor.hidden, true, "editor começa recolhido");
  assert.notEqual(preview.hidden, true, "prévia do rascunho fica visível");
  editBtn.fire("click");
  assert.equal(editor.hidden, false, "editor expande ao clicar");
  assert.equal(editBtn.textContent, "Ocultar rascunho");
});

test("Concluir em um clique, arrastar-e-soltar (inclusive em coluna terminal recolhida) e Desfazer com token renovado no Hub", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  let currentCards = [
    card({
      id: "wa-1",
      title: "Carlos Lima",
      column: "precisa",
      moveToken: "tok-1",
    }),
    sessionCard({
      id: "ses-1",
      title: "Codex · app",
      column: "afazer",
      moveToken: "tok-s1",
    }),
  ];
  const moves = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board") {
      return { available: true, brain: "ok", cards: currentCards };
    }
    if (cmd === "kanban_move") {
      moves.push(args);
      currentCards = currentCards.map((c) =>
        c.id === args.id
          ? { ...c, column: args.to, moveToken: `${args.token}-next` }
          : c,
      );
      return { available: true, brain: "ok", cards: currentCards };
    }
    return undefined;
  };
  const page = root();
  const ctx = makeCtx();
  t.after(() => ctx.onLeave?.());
  await kanbanPage(page, ctx);

  // 1. Clique único em Concluir no cartão do WhatsApp move para Feito e exibe banner de Desfazer.
  const waCard = page.querySelector('[data-card-id="wa-1"]');
  assert.ok(waCard);
  const doneBtn = waCard
    .find("button")
    .find((b) => b.textContent === "Concluir");
  assert.ok(doneBtn, "cartão aberto exibe botão Concluir");
  doneBtn.fire("click");
  await flush();
  assert.deepEqual(moves[0], { id: "wa-1", token: "tok-1", to: "feito" });
  const undoBanner = page.querySelector(".kb-undo-move");
  assert.ok(undoBanner, "faixa de desfazer aparece após mover");
  assert.equal(undoBanner.getAttribute("role"), "status");
  assert.equal(undoBanner.getAttribute("aria-live"), "off");
  assert.match(undoBanner.textContent, /Movido "Carlos Lima" para Feito/);

  // 2. Clicar em Desfazer restaura o cartão usando o moveToken renovado ("tok-1-next").
  const undoBtn = page.querySelector('[data-undo-move="true"]');
  assert.ok(undoBtn);
  undoBtn.fire("click");
  await flush();
  assert.deepEqual(moves[1], {
    id: "wa-1",
    token: "tok-1-next",
    to: "precisa",
  });
  assert.match(page.textContent, /"Carlos Lima" voltou para Precisa de você/);

  // 3. Arrastar sessão delegada sobre "Precisa de você" rejeita o drop e não chama kanban_move.
  const sesEl = page.querySelector('[data-card-id="ses-1"]');
  const precisaCol = page.querySelector('[data-column="precisa"]');
  const naoToggle = page.querySelector('[data-toggle-column="nao"]');
  assert.ok(sesEl && precisaCol && naoToggle);

  const dt = { effectAllowed: "", dropEffect: "", setData() {} };
  sesEl.fire("dragstart", { dataTransfer: dt });
  const overInvalid = precisaCol.fire("dragover", { dataTransfer: dt });
  assert.equal(
    overInvalid.defaultPrevented,
    false,
    "sessão delegada rejeita drop em Precisa de você",
  );
  assert.equal(dt.dropEffect, "none");
  precisaCol.fire("drop", { dataTransfer: dt });
  await flush();
  assert.equal(moves.length, 2, "drop inválido não dispara kanban_move");

  // 4. Arrastar cartão para o botão terminal recolhido "Não vou fazer" move mesmo com a coluna oculta.
  const waCard2 = page.querySelector('[data-card-id="wa-1"]');
  waCard2.fire("dragstart", { dataTransfer: dt });
  const overTerminal = naoToggle.fire("dragover", { dataTransfer: dt });
  assert.equal(
    overTerminal.defaultPrevented,
    true,
    "botão terminal aceita drop válido",
  );
  assert.equal(naoToggle.classList.contains("kb-drop-over"), true);
  naoToggle.fire("drop", { dataTransfer: dt });
  await flush();
  assert.deepEqual(moves[2], {
    id: "wa-1",
    token: "tok-1-next-next",
    to: "nao",
  });
  assert.match(page.textContent, /Movido "Carlos Lima" para Não vou fazer/);
});

test("atalhos de teclado do Hub (j, d, Ctrl+Z) exigem foco no quadro (.kb-board), ignoram toolbar/document e inputs", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  let currentCards = [
    card({
      id: "c-1",
      title: "Marina Costa",
      column: "precisa",
      moveToken: "tok-a",
    }),
    card({
      id: "c-2",
      title: "Lucas Ferreira",
      column: "afazer",
      moveToken: "tok-b",
    }),
  ];
  const moves = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board") {
      return { available: true, brain: "ok", cards: currentCards };
    }
    if (cmd === "kanban_move") {
      moves.push(args);
      currentCards = currentCards.map((c) =>
        c.id === args.id
          ? { ...c, column: args.to, moveToken: `${args.token}-2` }
          : c,
      );
      return { available: true, brain: "ok", cards: currentCards };
    }
    return undefined;
  };
  const docKeydownListeners = [];
  const prevDocAdd = document.addEventListener;
  const prevDocRemove = document.removeEventListener;
  document.addEventListener = (type, fn) => {
    if (type === "keydown") docKeydownListeners.push(fn);
  };
  document.removeEventListener = (type, fn) => {
    if (type === "keydown") {
      const idx = docKeydownListeners.indexOf(fn);
      if (idx !== -1) docKeydownListeners.splice(idx, 1);
    }
  };
  t.after(() => {
    document.addEventListener = prevDocAdd;
    document.removeEventListener = prevDocRemove;
  });

  const page = root();
  const ctx = makeCtx();
  t.after(() => ctx.onLeave?.());
  await kanbanPage(page, ctx);

  // Kanban não registra mais listener de keydown em document.
  assert.equal(
    docKeydownListeners.length,
    0,
    "kanbanPage must not attach keydown listener to document",
  );

  // Digitar 'd' ou 'j' na busca, no textarea de rascunho ou na toolbar (.kb-toolbar) não dispara atalho do quadro.
  const search = page.querySelector(".kb-search");
  const draftField = page.querySelector(".kb-draft-edit");
  const toolbar = page.querySelector(".kb-toolbar");
  const board = page.querySelector(".kb-board");
  assert.ok(search && draftField && toolbar && board);
  search.fire("keydown", { key: "j" });
  search.fire("keydown", { key: "d" });
  draftField.fire("keydown", { key: "d" });
  toolbar.fire("keydown", { key: "j" });
  toolbar.fire("keydown", { key: "d" });
  toolbar.fire("keydown", { key: "1" });
  toolbar.fire("keydown", { key: "x" });
  toolbar.fire("keydown", { key: "z" });
  await flush();
  assert.equal(
    page
      .querySelector('[data-card-id="c-1"]')
      .classList.contains("kb-card-focused"),
    false,
    "atalhos disparados na toolbar não devem focar cartões",
  );
  assert.equal(
    moves.length,
    0,
    "digitar em input/textarea ou na toolbar nunca dispara atalhos de caractere único",
  );

  // Dentro de .kb-board, 'j' foca o primeiro cartão e 'd' conclui.
  board.fire("keydown", { key: "j" });
  const firstCard = page.querySelector('[data-card-id="c-1"]');
  assert.equal(firstCard.classList.contains("kb-card-focused"), true);
  firstCard.fire("keydown", { key: "d" });
  await flush();
  assert.deepEqual(moves[0], { id: "c-1", token: "tok-a", to: "feito" });

  // Ao sair o foco de .kb-board para fora (ex.: toolbar), o cartão focado é limpo.
  board.fire("focusout", { relatedTarget: toolbar });
  assert.equal(
    page.querySelectorAll(".kb-card-focused").length,
    0,
    "sair o foco de .kb-board deve limpar o cartão focado",
  );

  // Com foco fora do quadro, 'z' simples não desfaz, mas Ctrl+Z continua desfazendo.
  toolbar.fire("keydown", { key: "z" });
  await flush();
  assert.equal(moves.length, 1, "'z' fora do quadro não deve desfazer");

  toolbar.fire("keydown", { key: "z", ctrlKey: true });
  await flush();
  assert.deepEqual(moves[1], { id: "c-1", token: "tok-a-2", to: "precisa" });
});

test("consumeNavigationTarget foca e rola o cartão alvo na coluna ativa e mantém o foco após a montagem do shell", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        cards: [
          card({ id: "c-1", title: "Marina Costa", column: "precisa" }),
          card({ id: "c-2", title: "Lucas Ferreira", column: "afazer" }),
        ],
      };
    }
    return undefined;
  };
  const scrollCalls = [];
  const origCreate = document.createElement;
  document.createElement = (tag) => {
    const el = origCreate(tag);
    el.scrollIntoView = (opts) => {
      scrollCalls.push({ id: el.getAttribute("data-card-id"), opts });
    };
    return el;
  };
  t.after(() => {
    document.createElement = origCreate;
  });

  let consumed = 0;
  const page = root();
  const ctx = {
    ...makeCtx(),
    consumeNavigationTarget() {
      consumed += 1;
      return consumed === 1 ? { cardId: "c-2" } : null;
    },
  };
  t.after(() => ctx.onLeave?.());

  await kanbanPage(page, ctx);

  const c1 = page.querySelector('[data-card-id="c-1"]');
  const c2 = page.querySelector('[data-card-id="c-2"]');
  assert.ok(c1 && c2);
  assert.equal(consumed, 1);
  assert.equal(c1.classList.contains("kb-card-focused"), false);
  assert.equal(c1.getAttribute("tabindex"), "-1");
  assert.equal(c2.classList.contains("kb-card-focused"), true);
  assert.equal(c2.getAttribute("tabindex"), "0");
  assert.equal(document.activeElement, c2);
  assert.ok(
    scrollCalls.some((c) => c.id === "c-2" && c.opts?.block === "center"),
    "cartão alvo deve rolar para o centro",
  );

  // Simula o shell focando mainPanel logo após kanbanPage resolver.
  const mainPanel = root();
  mainPanel.focus();
  assert.equal(document.activeElement, mainPanel);
  const callsBeforePostMount = scrollCalls.length;
  await flush();
  assert.equal(
    document.activeElement,
    c2,
    "callback pós-montagem deve restaurar foco no cartão alvo",
  );
  assert.ok(
    scrollCalls.length > callsBeforePostMount,
    "callback pós-montagem deve rolar o cartão alvo novamente após o mount",
  );
});

test("consumeNavigationTarget limpa filtros salvos conflitantes e persiste estado ao revelar o cartão alvo", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        cards: [
          card({ id: "wa-target", title: "Ana Sintetica", column: "precisa" }),
          mailCard({ id: "mail-1", column: "precisa" }),
        ],
      };
    }
    return undefined;
  };

  let persisted = {
    sourceFilter: "email",
    searchQuery: "sem-correspondencia",
    openDrawer: null,
    terminalOverrides: [],
  };
  const savedSnapshots = [];
  const page = root();
  const ctx = {
    ...makeCtx(),
    consumeNavigationTarget: () => ({ cardId: "wa-target" }),
    getPageState: () => persisted,
    setPageState: (_id, next) => {
      persisted = next;
      savedSnapshots.push(next);
    },
  };
  t.after(() => ctx.onLeave?.());

  await kanbanPage(page, ctx);
  await flush();

  const targetEl = page.querySelector('[data-card-id="wa-target"]');
  assert.ok(targetEl, "cartão alvo deve aparecer após limpar filtros");
  assert.equal(targetEl.classList.contains("kb-card-focused"), true);
  assert.equal(document.activeElement, targetEl);

  const search = page.querySelector(".kb-search");
  assert.equal(search.value, "");
  const allPill = page.querySelector('[data-filter="all"]');
  const emailPill = page.querySelector('[data-filter="email"]');
  assert.equal(allPill.getAttribute("aria-pressed"), "true");
  assert.equal(emailPill.getAttribute("aria-pressed"), "false");
  assert.ok(savedSnapshots.length > 0);
  assert.equal(persisted.sourceFilter, "all");
  assert.equal(persisted.searchQuery, "");
});

test("consumeNavigationTarget expande coluna terminal recolhida e persiste override", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        cards: [
          card({ id: "open-1", title: "Ativo", column: "precisa" }),
          card({ id: "done-1", title: "Concluído", column: "feito" }),
        ],
      };
    }
    return undefined;
  };

  let persisted = {
    sourceFilter: "all",
    searchQuery: "",
    openDrawer: null,
    terminalOverrides: [["feito", false]],
  };
  const page = root();
  const ctx = {
    ...makeCtx(),
    consumeNavigationTarget: () => ({ cardId: "done-1" }),
    getPageState: () => persisted,
    setPageState: (_id, next) => {
      persisted = next;
    },
  };
  t.after(() => ctx.onLeave?.());

  await kanbanPage(page, ctx);
  await flush();

  const doneSection = page.querySelector('[data-column="feito"]');
  const doneEl = page.querySelector('[data-card-id="done-1"]');
  assert.ok(doneSection, "coluna terminal Feito deve ser expandida");
  assert.ok(doneEl, "cartão alvo em coluna terminal deve ser renderizado");
  assert.equal(doneEl.classList.contains("kb-card-focused"), true);
  assert.equal(document.activeElement, doneEl);
  assert.deepEqual(persisted.terminalOverrides, [["feito", true]]);
});

test("consumeNavigationTarget ignora cardId ausente sem alterar filtros nem focar outro cartão", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        cards: [
          card({ id: "wa-1", title: "Ana Sintetica", column: "precisa" }),
          mailCard({ id: "mail-1", column: "precisa" }),
        ],
      };
    }
    return undefined;
  };

  const initialState = {
    sourceFilter: "email",
    searchQuery: "orçamento",
    openDrawer: null,
    terminalOverrides: [["feito", false]],
  };
  let setCalls = 0;
  const page = root();
  const ctx = {
    ...makeCtx(),
    consumeNavigationTarget: () => ({ cardId: "inexistente" }),
    getPageState: () => initialState,
    setPageState: () => {
      setCalls += 1;
    },
  };

  await kanbanPage(page, ctx);
  await flush();

  assert.equal(setCalls, 0, "filtros salvos não devem ser alterados");
  assert.equal(page.querySelector(".kb-search").value, "orçamento");
  assert.equal(
    page.querySelector('[data-filter="email"]').getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    page.querySelectorAll(".kb-card-focused").length,
    0,
    "nenhum cartão deve ficar focado quando o alvo não existe",
  );
  ctx.onLeave?.();
});

test("consumeNavigationTarget é de uso único entre recargas e onLeave cancela foco pós-montagem", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        cards: [
          card({ id: "c-1", title: "Marina Costa", column: "precisa" }),
          card({ id: "c-2", title: "Lucas Ferreira", column: "afazer" }),
        ],
      };
    }
    return undefined;
  };

  // 1. Uso único entre recargas via evento whatsapp-pessoal.
  const page = root();
  const ctx = {
    ...makeCtx(),
    consumeNavigationTarget: () => ({ cardId: "c-2" }),
  };
  t.after(() => ctx.onLeave?.());

  await kanbanPage(page, ctx);
  await flush();
  assert.equal(
    page
      .querySelector('[data-card-id="c-2"]')
      .classList.contains("kb-card-focused"),
    true,
  );

  // Usuário aplica filtro que oculta c-2 e recebe uma recarga do quadro.
  const search = page.querySelector(".kb-search");
  search.value = "Marina";
  search.fire("input");
  assert.equal(page.querySelector('[data-card-id="c-2"]'), null);

  emit("whatsapp-pessoal", {});
  await flush();
  assert.equal(
    page.querySelector(".kb-search").value,
    "Marina",
    "recarga subsequente não deve limpar o filtro aplicado pelo usuário",
  );
  assert.equal(
    page.querySelector('[data-card-id="c-2"]'),
    null,
    "alvo já consumido não deve ser reaplicado na recarga",
  );
  ctx.onLeave?.();

  // 2. Sair da página antes do callback pós-montagem cancela foco e rolagem.
  const page2 = root();
  const ctx2 = {
    ...makeCtx(),
    consumeNavigationTarget: () => ({ cardId: "c-2" }),
  };
  await kanbanPage(page2, ctx2);
  ctx2.onLeave?.();
  const otherEl = root();
  otherEl.focus();
  await flush();
  assert.equal(
    document.activeElement,
    otherEl,
    "onLeave deve cancelar o foco pós-montagem",
  );
});

test("Hub Kanban: filtro Tarefas, arrastar-e-soltar de tarefas, triagem mista por teclado, Desfazer recorrente e edição inline", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));

  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const todayIso = `${y}-${m}-${d}`;

  const todoItems = [
    {
      id: "task-1",
      text: "Enviar contrato atualizado",
      due: "Hoje",
      due_date: todayIso,
      due_time: "10:30",
      time_zone: "America/Sao_Paulo",
      alert_minutes: 0,
      priority: "high",
      subtasks: [],
      recurrence: { frequency: "weekly", weekdays: [1] },
      series_id: "series-1",
      done: false,
      created_at: "2026-12-20T09:00:00Z",
      done_at: null,
      snoozed_until: null,
      version: 1,
      deleted_at: null,
    },
    {
      id: "task-2",
      text: "Revisar métricas trimestrais",
      due: "",
      due_date: null,
      due_time: null,
      time_zone: "America/Sao_Paulo",
      alert_minutes: 0,
      priority: "normal",
      subtasks: [],
      recurrence: null,
      series_id: null,
      done: false,
      created_at: "2026-12-20T10:00:00Z",
      done_at: null,
      snoozed_until: null,
      version: 1,
      deleted_at: null,
    },
  ];
  const calls = [];
  internals.invoke = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        cards: [
          card({ id: "conv-1", title: "Marina Costa", column: "precisa" }),
        ],
      };
    }
    if (cmd === "kanban_mail_accounts") {
      return {
        accounts: ["pessoal@exemplo.com"],
        personal: "pessoal@exemplo.com",
        mailcraft: true,
        triaged: true,
      };
    }
    if (cmd === "kanban_mail_cleanup") {
      return { state: "ok", groups: [], undo: null };
    }
    if (cmd === "tasks_state") {
      return {
        items: todoItems.map((it) => ({ ...it })),
        shortcuts: {
          enabled_date_shortcuts: ["today", "tomorrow"],
          time_shortcuts_minutes: [540],
          default_alert_minutes: 20,
        },
        windows_notifications_available: true,
        voice_ready: false,
        recording: false,
        quarantined_file: null,
      };
    }
    if (cmd === "tasks_toggle_done") {
      const target = todoItems.find((it) => it.id === args.id);
      if (target) {
        target.done = args.done ?? !target.done;
        target.done_at = target.done ? "2026-12-21T12:00:00Z" : null;
      }
      return {
        item: { ...target },
        next_occurrence:
          target?.done && target.recurrence
            ? { ...target, id: "task-1-next", done: false }
            : null,
      };
    }
    if (cmd === "tasks_undo_complete") {
      const target = todoItems.find((it) => it.id === args.id);
      if (target) {
        target.done = false;
        target.done_at = null;
      }
      return { item: { ...target }, removed_occurrence: null };
    }
    if (cmd === "tasks_update") {
      const target = todoItems.find((it) => it.id === args.input.id);
      if (target) {
        if (args.input.text !== undefined) target.text = args.input.text;
        if (args.input.due_date !== undefined)
          target.due_date = args.input.due_date;
        if (args.input.due_time !== undefined)
          target.due_time = args.input.due_time;
        if (args.input.priority !== undefined)
          target.priority = args.input.priority;
      }
      return { ...target };
    }
    return undefined;
  };

  const page = root();
  const ctx = makeCtx();
  t.after(() => ctx.onLeave?.());
  await kanbanPage(page, ctx);
  await flush();

  // 1. Pílula Tarefas isola tarefas locais e respeita a busca.
  const tasksPill = page.querySelector('[data-filter="tarefas"]');
  assert.ok(tasksPill, "pílula Tarefas deve existir na barra de filtros");
  tasksPill.fire("click");
  assert.equal(page.querySelector('[data-card-id="conv-1"]'), null);
  assert.ok(page.querySelector('[data-task-id="task-1"]'));
  assert.ok(page.querySelector('[data-task-id="task-2"]'));

  const search = page.querySelector(".kb-search");
  search.value = "metricas";
  search.fire("input");
  assert.equal(page.querySelector('[data-task-id="task-1"]'), null);
  assert.ok(page.querySelector('[data-task-id="task-2"]'));

  // Volta para Todos e limpa busca
  search.value = "";
  search.fire("input");
  page.querySelector('[data-filter="all"]').fire("click");

  // 2. Arrastar tarefa para Esperando mostra dropEffect = none e rejeita drop; arrastar para Precisa funciona.
  const task2Card = page.querySelector('[data-task-id="task-2"]');
  assert.equal(task2Card.getAttribute("draggable"), "true");
  const esperandoCol = page.querySelector('[data-column="esperando"]');
  const precisaCol = page.querySelector('[data-column="precisa"]');
  const makeDt = () => ({
    effectAllowed: "",
    dropEffect: "",
    setData() {},
  });

  task2Card.fire("dragstart", { target: task2Card, dataTransfer: makeDt() });
  const badDt = makeDt();
  esperandoCol.fire("dragover", { dataTransfer: badDt });
  assert.equal(badDt.dropEffect, "none");
  esperandoCol.fire("drop", { dataTransfer: badDt });
  await flush();
  assert.equal(
    calls.filter((c) => c.cmd === "tasks_update").length,
    0,
    "drop em Esperando deve ser rejeitado",
  );

  task2Card.fire("dragstart", { target: task2Card, dataTransfer: makeDt() });
  const okDt = makeDt();
  precisaCol.fire("dragover", { dataTransfer: okDt });
  assert.equal(okDt.dropEffect, "move");
  precisaCol.fire("drop", { dataTransfer: okDt });
  await flush();
  const updateMove = calls.find((c) => c.cmd === "tasks_update");
  assert.ok(updateMove);
  assert.equal(updateMove.args.input.id, "task-2");
  assert.equal(updateMove.args.input.due_date, todayIso);

  // 3. Triagem mista por teclado (j visita tarefa e conversa; d conclui tarefa; z chama undoComplete com ocorrência recorrente).
  const task1Card = page.querySelector('[data-task-id="task-1"]');
  task1Card.fire("focus");
  page.fire("keydown", { key: "d", target: task1Card });
  await flush();
  const toggleCall = calls.find((c) => c.cmd === "tasks_toggle_done");
  assert.ok(toggleCall);
  assert.equal(toggleCall.args.id, "task-1");
  assert.equal(toggleCall.args.done, true);

  // Desfazer com z chama tasks_undo_complete com spawnedOccurrenceId
  const boardEl = page.querySelector(".kb-board");
  page.fire("keydown", { key: "z", target: boardEl });
  await flush();
  const undoCall = calls.find((c) => c.cmd === "tasks_undo_complete");
  assert.ok(undoCall, "desfazer conclusão deve usar TasksBridge.undoComplete");
  assert.equal(undoCall.args.id, "task-1");
  assert.equal(undoCall.args.spawnedOccurrenceId, "task-1-next");

  // 4. Edição inline no Hub: abrir pelo título, Esc fecha só o editor (mantendo gaveta de E-mail aberta), e Salvar chama tasks_update.
  const mailTrigger = page.querySelector('[data-drawer="mail"]');
  mailTrigger.fire("click");
  assert.equal(page.querySelector("#kb-drawer-mail").hidden, false);

  const titleBtn = page.querySelector(
    '[data-focus-key="kb-task-title-task-1"]',
  );
  assert.ok(titleBtn);
  titleBtn.fire("click");
  const editor = page.querySelector('[data-task-editor="task-1"]');
  assert.ok(editor, "editor inline deve abrir ao clicar no título");

  const editTitleInput = page.querySelector(
    '[data-focus-key="kb-task-edit-title-task-1"]',
  );
  // Pressionar Escape no editor fecha o editor sem fechar a gaveta de E-mail
  editor.fire("keydown", { key: "Escape", target: editTitleInput });
  assert.equal(page.querySelector('[data-task-editor="task-1"]'), null);
  assert.equal(
    page.querySelector("#kb-drawer-mail").hidden,
    false,
    "Escape no editor inline não deve fechar gavetas não relacionadas",
  );

  // Reabrir, alterar título e prioridade, e salvar via tasks_update
  page.querySelector('[data-focus-key="kb-task-title-task-1"]').fire("click");
  const titleInput2 = page.querySelector(
    '[data-focus-key="kb-task-edit-title-task-1"]',
  );
  const prioSelect = page.querySelector(
    '[data-focus-key="kb-task-edit-priority-task-1"]',
  );
  titleInput2.value = "Contrato final enviado";
  titleInput2.fire("input");
  prioSelect.value = "urgent";
  page
    .querySelector('[data-focus-key="kb-task-edit-save-task-1"]')
    .fire("click");
  await flush();

  const saveCalls = calls.filter(
    (c) => c.cmd === "tasks_update" && c.args.input.id === "task-1",
  );
  assert.equal(saveCalls.length, 1);
  assert.equal(saveCalls[0].args.input.text, "Contrato final enviado");
  assert.equal(saveCalls[0].args.input.priority, "urgent");
  assert.equal(page.querySelector('[data-task-editor="task-1"]'), null);
});

test("editor inline de tarefa no Kanban preserva rascunho não salvo em redesenho ao vivo e em erro ao salvar", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));

  const taskItem = {
    id: "task-draft-1",
    text: "Revisar proposta",
    done: false,
    due_date: "2026-12-20",
    due_time: "14:00",
    priority: "normal",
    alert_minutes: 15,
    created_at: "2026-12-01T00:00:00Z",
    recurrence: null,
  };
  let failSave = true;
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board") {
      return { available: true, brain: "ok", cards: [] };
    }
    if (cmd === "tasks_state") {
      return { items: [taskItem] };
    }
    if (cmd === "tasks_update") {
      if (failSave) throw new Error("Falha temporária ao salvar");
      return {
        items: [
          {
            ...taskItem,
            text: args.input.text,
            due_date: args.input.due_date,
            due_time: args.input.due_time,
            priority: args.input.priority,
          },
        ],
      };
    }
    return undefined;
  };

  const page = root();
  await kanbanPage(page, makeCtx());

  // Abre editor inline e altera título, data, hora e prioridade.
  page
    .querySelector('[data-focus-key="kb-task-title-task-draft-1"]')
    .fire("click");
  const titleInput = page.querySelector(
    '[data-focus-key="kb-task-edit-title-task-draft-1"]',
  );
  const dueInput = page.querySelector(
    '[data-focus-key="kb-task-edit-date-task-draft-1"]',
  );
  const timeInput = page.querySelector(
    '[data-focus-key="kb-task-edit-time-task-draft-1"]',
  );
  const prioSelect = page.querySelector(
    '[data-focus-key="kb-task-edit-priority-task-draft-1"]',
  );
  titleInput.value = "Revisar proposta revisada";
  titleInput.fire("input");
  dueInput.value = "2026-12-22";
  dueInput.fire("change");
  timeInput.value = "16:30";
  timeInput.fire("change");
  prioSelect.value = "high";
  prioSelect.fire("change");

  // Evento externo dispara redesenho do quadro enquanto editor está aberto.
  emit("tasks-changed", {});
  await flush();
  await flush();

  assert.equal(
    page.querySelector('[data-focus-key="kb-task-edit-title-task-draft-1"]')
      .value,
    "Revisar proposta revisada",
  );
  assert.equal(
    page.querySelector('[data-focus-key="kb-task-edit-date-task-draft-1"]')
      .value,
    "2026-12-22",
  );
  assert.equal(
    page.querySelector('[data-focus-key="kb-task-edit-time-task-draft-1"]')
      .value,
    "16:30",
  );
  assert.equal(
    page.querySelector('[data-focus-key="kb-task-edit-priority-task-draft-1"]')
      .value,
    "high",
  );

  // Salvar falha: rascunho permanece intacto no editor.
  page
    .querySelector('[data-focus-key="kb-task-edit-save-task-draft-1"]')
    .fire("click");
  await flush();
  await flush();
  assert.equal(
    page.querySelector('[data-focus-key="kb-task-edit-title-task-draft-1"]')
      .value,
    "Revisar proposta revisada",
  );
  assert.equal(
    page.querySelector('[data-focus-key="kb-task-edit-priority-task-draft-1"]')
      .value,
    "high",
  );

  // Salvar novamente com sucesso fecha o editor.
  failSave = false;
  page
    .querySelector('[data-focus-key="kb-task-edit-save-task-draft-1"]')
    .fire("click");
  await flush();
  await flush();
  assert.equal(page.querySelector('[data-task-editor="task-draft-1"]'), null);
});

test("montar kanbanPage não renderiza banner Orbit removido nem controles mortos do Orbit", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        mailPersonal: true,
        cards: [card({ id: "wa-clean", title: "Ana Paula" })],
      };
    }
    if (cmd === "kanban_mail_accounts") return accountsView();
    if (cmd === "kanban_mail_cleanup") {
      return { state: "ok", groups: [], undo: null };
    }
    return undefined;
  };
  const page = root();
  const ctx = makeCtx();
  t.after(() => ctx.onLeave?.());

  await kanbanPage(page, ctx);
  await flush();

  assert.ok(
    !page.textContent.includes("Orbit removido"),
    'página não renderiza texto "Orbit removido"',
  );
  assert.equal(
    page.find(".kb-note")[0]?.textContent ?? "",
    "",
    "banner de status do quadro fica limpo sem erro residual do Orbit",
  );
  assert.equal(
    page.querySelector('[data-filter="orbit"]'),
    null,
    'não existe pílula de filtro data-filter="orbit"',
  );
  assert.equal(
    page.querySelector('[data-drawer="orbit"]'),
    null,
    'não existe botão de gaveta data-drawer="orbit"',
  );
  assert.equal(
    page.querySelector("#kb-drawer-orbit"),
    null,
    "não existe gaveta #kb-drawer-orbit no DOM",
  );

  // Gaveta de E-mail continua funcionando normalmente.
  const mailBtn = page.querySelector('[data-drawer="mail"]');
  const mailDrawer = page.querySelector("#kb-drawer-mail");
  assert.ok(mailBtn && mailDrawer, "gaveta e gatilho de e-mail permanecem");
  assert.equal(mailDrawer.hidden, true);
  mailBtn.fire("click");
  assert.equal(mailDrawer.hidden, false);
  mailDrawer.fire("keydown", { key: "Escape" });
  assert.equal(mailDrawer.hidden, true);
});

test("estado salvo legado com sourceFilter e openDrawer do Orbit faz fallback limpo para all e null", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        mailPersonal: true,
        cards: [card({ id: "wa-legacy", title: "Carlos Eduardo" })],
      };
    }
    if (cmd === "kanban_mail_accounts") return accountsView();
    if (cmd === "kanban_mail_cleanup") {
      return { state: "ok", groups: [], undo: null };
    }
    return undefined;
  };
  let persisted = {
    sourceFilter: "orbit",
    searchQuery: "",
    openDrawer: "orbit",
    terminalOverrides: [],
  };
  const page = root();
  const ctx = {
    ...makeCtx(),
    getPageState: () => persisted,
    setPageState: (_id, next) => {
      persisted = next;
    },
  };

  await kanbanPage(page, ctx);
  await flush();

  const allPill = page.querySelector('[data-filter="all"]');
  assert.ok(allPill, 'pílula "all" existe');
  assert.equal(
    allPill.getAttribute("aria-pressed"),
    "true",
    'sourceFilter legado "orbit" faz fallback para "all"',
  );
  assert.match(
    page.find(".kb-board")[0].textContent,
    /Carlos Eduardo/,
    "cartão do quadro continua visível após sanitização do filtro legado",
  );
  const mailDrawer = page.querySelector("#kb-drawer-mail");
  assert.equal(
    mailDrawer.hidden,
    true,
    'openDrawer legado "orbit" faz fallback para null sem abrir outra gaveta',
  );

  ctx.onLeave?.();
  assert.equal(persisted.sourceFilter, "all");
  assert.equal(persisted.openDrawer, null);
});
