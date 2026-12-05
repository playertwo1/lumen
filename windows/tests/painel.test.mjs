// O painel grande: a projeção das sessões da ilha, o tamanho de 70 % e a montagem das três áreas com
// dados sintéticos. O que o Rust faz (a janela, os comandos, a recusa de outra janela) está testado
// em src-tauri/src/painel/mod.rs e mail/painel.rs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
const keyHandlers = [];
window.addEventListener = (type, fn) => {
  if (type === "keydown") keyHandlers.push(fn);
};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const core = await import("../src/core/painel.ts");
const { mountPainel, bootPainel, REFRESH_MS } = await import("../src/painel/painel.ts");
const { makeDiffStep } = await import("../src/core/diff.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
const originalInvoke = internals.invoke;

const task = (over = {}) => ({
  id: "agent_codex",
  name: "Codex",
  color: "#2DD4BF",
  state: "working",
  stepIndex: 0,
  steps: ["Lê · main.rs"],
  source: "agent",
  isIntegration: false,
  sessionId: "sessao-sintetica",
  sessionCwd: "C:\\sintetico\\projeto-um",
  ...over,
});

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
  mail: null,
  ...over,
});

const mailCard = (over = {}) =>
  card({ id: "fedcba9876543210", kind: "email", title: "Bruno Sintetico", summary: "Pede retorno do orçamento.", draft: null, status: "ready", mail: { sender: "Bruno Sintetico", subject: "Orçamento sintético" }, moveToken: "tok-m", ...over });

test("o painel ocupa 70 % da largura e da altura da área de trabalho", () => {
  assert.deepEqual(core.panelSize({ width: 1920, height: 1040 }), { width: 1344, height: 728 });
  assert.deepEqual(core.panelSize({ width: 2560, height: 1392 }), { width: 1792, height: 974 });
  assert.deepEqual(core.panelSize({ width: 1366, height: 728 }), { width: 956, height: 509 });
  assert.equal(core.PANEL_SHARE, 0.7);
});

test("as sessões da ilha viram linhas: integrações e pills parados ficam de fora", () => {
  const tasks = [
    task(),
    task({ id: "integration_github", name: "GitHub", isIntegration: true, steps: ["x"] }),
    task({ id: "agent_gemini", name: "Gemini CLI", state: "idle", steps: [], sessionId: null, sessionCwd: null }),
    task({ id: "agent_cursor", name: "Cursor", state: "finished", steps: [makeDiffStep("lib.rs", 3, 1, 7)], finalLine: "Pronto, mudei o arquivo.", sessionId: null, sessionCwd: "C:/sintetico/outro/" }),
  ];
  const rows = core.agentRows(tasks, null, []);
  assert.deepEqual(rows.map((r) => r.id), ["agent_codex", "agent_cursor"]);
  assert.equal(rows[0].doing, "Lê · main.rs");
  assert.equal(rows[0].folder, "projeto-um");
  assert.equal(rows[0].canOpen, true);
  assert.equal(rows[0].waiting, null);
  // O passo de edição vira uma frase, nunca o marcador interno.
  assert.match(rows[1].doing, /lib\.rs/);
  assert.ok(!rows[1].doing.includes("\t") && !rows[1].doing.includes("7"), rows[1].doing);
  assert.equal(rows[1].finalLine, "Pronto, mudei o arquivo.");
  assert.equal(rows[1].canOpen, false);
  assert.equal(rows[1].folder, "outro");
});

test("quem espera um cartão da ilha vem marcado e sobe na lista; o painel nunca recebe o comando", () => {
  const pending = { requestId: "r1", sessionId: "s", pillId: "agent_codex", tool: "Bash", command: "rm -rf /sintetico" };
  const question = { requestId: "r2", sessionId: "s2", pillId: "agent_cursor", tool: "AskUserQuestion", command: "", questions: [{ question: "Qual?", options: [], multiSelect: false }] };
  const tasks = [task({ id: "agent_cursor", name: "Cursor", state: "working" }), task()];
  const rows = core.sortRows(core.agentRows(tasks, pending, [question]));
  assert.deepEqual(rows.map((r) => [r.id, r.waiting]), [["agent_cursor", "question"], ["agent_codex", "approval"]]);
  // Quem trabalha sem esperar fica depois de quem espera.
  const mixed = core.sortRows(core.agentRows([task({ id: "agent_a", state: "idle", steps: ["x"] }), task({ id: "agent_b" }), task({ id: "agent_c", state: "thinking" })], null, []));
  assert.deepEqual(mixed.map((r) => r.id), ["agent_b", "agent_c", "agent_a"]);
  const codex = rows.find((r) => r.id === "agent_codex");
  assert.equal(codex.waitingTool, "Bash");
  assert.equal(codex.state, "approval");
  assert.ok(!JSON.stringify(rows).includes("rm -rf"), "o comando do cartão não vai ao painel");
});

test("as frases dos estados e do vazio estão em português", () => {
  setLanguage("pt-BR");
  try {
    assert.equal(core.stateLabel("working"), "Trabalhando…");
    assert.equal(core.stateLabel("approval"), "Esperando sua aprovação");
    assert.equal(core.stateLabel("whatever"), "Parado");
    assert.match(core.agentsNote([]), /Nenhum agente está trabalhando agora/);
    assert.equal(core.agentsNote([{}]), null);
  } finally {
    setLanguage("en");
  }
});

test("só conversas e e-mails das colunas abertas aparecem; as frases de desligado dizem onde ligar", () => {
  setLanguage("pt-BR");
  try {
    const board = { available: true, brain: "ok", cards: [card(), mailCard(), card({ id: "x", column: "feito" }), card({ id: "y", kind: "tarefa" }), mailCard({ id: "z", column: "nao" })] };
    assert.deepEqual(core.whatsappCards(board).map((c) => c.id), ["0123456789abcdef"]);
    assert.deepEqual(core.mailCards(board).map((c) => c.id), ["fedcba9876543210"]);
    assert.match(core.whatsappNote({ available: false, brain: "ok", cards: [] }), /Ligue “Ler meu WhatsApp pessoal” nos Ajustes/);
    assert.match(core.whatsappNote({ available: true, brain: "ok", cards: [] }), /Nenhuma conversa está esperando/);
    assert.equal(core.whatsappNote(board), null);
    assert.match(core.mailAreaNote("semMailCraft", board), /MailCraft/);
    assert.match(core.mailAreaNote("semConta", board), /conta de e-mail pessoal/);
    assert.match(core.mailAreaNote("semTriagem", board), /triagem/);
    assert.equal(core.mailAreaNote("ok", board), null);
    assert.match(core.mailAreaNote("ok", { available: true, brain: "ok", cards: [] }), /Nenhum e-mail está esperando/);
  } finally {
    setLanguage("en");
  }
});

function fakeRust(state) {
  const sent = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:event|")) return originalInvoke(cmd, args);
    sent.push([cmd, args]);
    switch (cmd) {
      case "painel_board": return state.board;
      case "painel_mail_state": return state.mail ?? "ok";
      case "painel_agentes": return state.agents ?? [];
      case "painel_messages": return state.messages;
      case "painel_mail_detail": return state.body;
      case "painel_approve": return state.approved ?? state.board;
      default: return undefined;
    }
  };
  return sent;
}

test("fechado, o painel não tem timer nem texto; ao abrir lê tudo e liga um timer só; ao esconder desliga e esquece", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
    setLanguage("en");
  });
  setLanguage("pt-BR");
  const sent = fakeRust({
    board: { available: true, brain: "ok", cards: [card()] },
    messages: { messages: [{ id: "m1", fromMe: false, from: "Ana Sintetica", text: "Pode mandar o contrato?", ts: 1_700_000_000_000 }], more: "e mais 3 mensagens" },
  });
  const page = root();
  const panel = mountPainel(page);
  assert.equal(panel.timers(), 0);
  assert.deepEqual(sent, [], "fechado, nada é lido");
  assert.ok(!page.textContent.includes("Ana Sintetica"));

  panel.setShown(true);
  await flush();
  assert.equal(panel.timers(), 1);
  assert.ok(REFRESH_MS >= 15_000);
  const text = page.textContent;
  assert.match(text, /WhatsApp · 1/);
  assert.match(text, /Pode mandar o contrato\?/);
  assert.match(text, /e mais 3 mensagens/);
  assert.match(text, /Quer o contrato até sexta\./);
  assert.equal(page.find("textarea")[0].value, "Mando até sexta.");
  assert.ok(sent.some(([cmd]) => cmd === "painel_messages"));
  assert.ok(!sent.some(([cmd]) => /kanban_|send/.test(cmd)), "só comandos do painel");

  panel.setShown(false);
  assert.equal(panel.timers(), 0);
  assert.ok(!page.textContent.includes("Ana Sintetica") && !page.textContent.includes("contrato"), "escondido, nenhum texto fica na página");
  const before = sent.length;
  panel.setAgents([{ id: "a", name: "Codex" }]);
  assert.equal(sent.length, before);
});

test("Aprovar manda o token do cartão e o texto, uma vez só; sem clique nada é aprovado", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
    setLanguage("en");
  });
  setLanguage("pt-BR");
  const sent = fakeRust({
    board: { available: true, brain: "ok", cards: [card()] },
    messages: { messages: [], more: "" },
    approved: { available: true, brain: "ok", cards: [card({ column: "esperando", draft: null, status: "expired", receipt: { ts: 1_700_000_100_000, draftId: "d-9" }, moveToken: "tok-2" })] },
  });
  const page = root();
  const panel = mountPainel(page);
  panel.setShown(true);
  await flush();
  assert.equal(sent.filter(([cmd]) => cmd === "painel_approve").length, 0, "sem clique, nada é aprovado");
  const field = page.find("textarea")[0];
  field.value = "Mando até sexta, combinado!";
  field.fire("input");
  const approve = page.find("button").find((b) => b.textContent === "Aprovar");
  approve.fire("click");
  approve.fire("click");
  await flush();
  assert.deepEqual(sent.filter(([cmd]) => cmd === "painel_approve").map(([, args]) => args), [{ id: "0123456789abcdef", token: "tok-1", text: "Mando até sexta, combinado!" }]);
  assert.match(page.textContent, /Approval Gate aberto\. Aprove o envio por lá\./);
  panel.setShown(false);
});

test("WhatsApp desligado e e-mail sem triagem dizem o que falta", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
    setLanguage("en");
  });
  setLanguage("pt-BR");
  fakeRust({ board: { available: false, brain: "ok", cards: [] }, mail: "semTriagem" });
  const page = root();
  const panel = mountPainel(page);
  panel.setShown(true);
  await flush();
  assert.match(page.textContent, /Ligue “Ler meu WhatsApp pessoal” nos Ajustes/);
  panel.select("email");
  assert.match(page.textContent, /Faça a triagem na página E-mail/);
  panel.select("agentes");
  assert.match(page.textContent, /Nenhum agente está trabalhando agora/);
  assert.equal(panel.area(), "agentes");
  panel.setShown(false);
});

test("o e-mail mostra o corpo que o módulo de e-mail leu e só tem Responder e Abrir (nada envia)", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
    setLanguage("en");
  });
  setLanguage("pt-BR");
  const sent = fakeRust({
    board: { available: true, brain: "ok", mailPersonal: true, cards: [mailCard()] },
    body: { text: "Corpo sintético do e-mail.", attachments: ["orcamento.pdf"] },
  });
  const page = root();
  const panel = mountPainel(page);
  panel.setShown(true);
  panel.select("email");
  await flush();
  const text = page.textContent;
  assert.match(text, /Orçamento sintético/);
  assert.match(text, /Corpo sintético do e-mail\./);
  assert.match(text, /orcamento\.pdf/);
  const labels = page.find("button").map((b) => b.textContent);
  assert.ok(labels.includes("Responder") && labels.includes("Abrir"));
  assert.ok(!labels.some((l) => /enviar|send/i.test(l)));
  page.find("button").find((b) => b.textContent === "Responder").fire("click");
  await flush();
  assert.deepEqual(sent.filter(([cmd]) => cmd === "painel_mail_reply").map(([, a]) => a), [{ id: "fedcba9876543210" }]);
  panel.setShown(false);
});

test("os agentes chegam por evento, e quem espera tem 'Ver o cartão' mas nunca 'Aprovar'", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
    setLanguage("en");
  });
  setLanguage("pt-BR");
  const sent = fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  const page = root();
  const panel = mountPainel(page);
  panel.setShown(true);
  await flush();
  panel.select("agentes");
  panel.setAgents(core.agentRows([task()], { requestId: "r", sessionId: "s", pillId: "agent_codex", tool: "Bash", command: "ls" }, []));
  const text = page.textContent;
  assert.match(text, /Codex/);
  assert.match(text, /Esperando você: Bash\. Aprove no cartão da ilha\./);
  assert.match(text, /Lê · main\.rs/);
  const labels = page.find("button").map((b) => b.textContent);
  assert.ok(labels.includes("Ver o cartão") && labels.includes("Abrir"));
  assert.ok(!labels.includes("Aprovar") && !labels.includes("Permitir"));
  page.find("button").find((b) => b.textContent === "Ver o cartão").fire("click");
  page.find("button").find((b) => b.textContent === "Abrir").fire("click");
  await flush();
  assert.deepEqual(sent.filter(([cmd]) => cmd === "painel_agente_cartao").map(([, a]) => a), [{ id: "agent_codex" }]);
  assert.deepEqual(sent.filter(([cmd]) => cmd === "painel_agente_abrir").map(([, a]) => a), [{ id: "agent_codex" }]);
  panel.setShown(false);
});

test("o Rust liga e desliga o painel por evento e Esc pede para fechar", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
    setLanguage("en");
  });
  setLanguage("pt-BR");
  const sent = fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  const page = root();
  const panel = await bootPainel(page);
  assert.equal(panel.timers(), 0);
  emit("painel-visible", true);
  await flush();
  assert.equal(panel.timers(), 1);
  assert.ok(sent.some(([cmd]) => cmd === "painel_board"));
  emit("painel-visible", false);
  assert.equal(panel.timers(), 0);
  assert.equal(keyHandlers.length, 1);
  keyHandlers[0]({ key: "a" });
  keyHandlers[0]({ key: "Escape" });
  await flush();
  assert.equal(sent.filter(([cmd]) => cmd === "painel_close").length, 1, "só o Esc fecha");
});
