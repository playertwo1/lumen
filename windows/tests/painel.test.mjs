// O painel grande (a ilha que cresce): a projeção das sessões da ilha, o tamanho e a montagem das três
// abas com dados sintéticos. O que o Rust faz (o tamanho da janela, os comandos, a recusa de outra
// janela) está testado em src-tauri/src/island.rs, painel/mod.rs e mail/painel.rs.

import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush } from "./helpers.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

installFakeDom();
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
const { buildPainel, REFRESH_MS, CLICK_GUARD_MS } = await import(
  "../src/painel/painel.ts"
);
const { filterGroup, itemActionLabel, paneHead, sectionHeading } = await import(
  "../src/painel/acessibilidade.ts"
);
const { h } = await import("../src/views/dom.ts");
const { State } = await import("../src/core/state.ts");
const { makeDiffStep } = await import("../src/core/diff.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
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
  card({
    id: "fedcba9876543210",
    kind: "email",
    title: "Bruno Sintetico",
    summary: "Pede retorno do orçamento.",
    draft: null,
    status: "ready",
    mail: { sender: "Bruno Sintetico", subject: "Orçamento sintético" },
    moveToken: "tok-m",
    ...over,
  });

test("a ilha grande ocupa 70 % da largura e 63 % da altura da área de trabalho (a faixa pedida: 60 a 70 % e 55 a 65 %)", () => {
  // 1920 × 1080 com a barra de tarefas de 48 px: a área de trabalho é 1920 × 1032.
  assert.deepEqual(core.bigShape({ width: 1920, height: 1032 }), {
    w: 1344,
    h: 650,
  });
  assert.deepEqual(core.bigShape({ width: 1920, height: 1080 }), {
    w: 1344,
    h: 680,
  });
  // 125 % e 150 % de escala do Windows: o monitor lógico é menor, a ilha acompanha.
  assert.deepEqual(core.bigShape({ width: 1536, height: 864 }), {
    w: 1075,
    h: 544,
  });
  assert.deepEqual(core.bigShape({ width: 1280, height: 720 }), {
    w: 896,
    h: 454,
  });
  assert.equal(core.BIG_W_SHARE, 0.7);
  assert.equal(core.BIG_H_SHARE, 0.63);
});

test("as sessões da ilha viram linhas: serviços e pills parados ficam de fora, mas agentes declarados (isIntegration) entram", () => {
  const tasks = [
    task(),
    task({
      id: "integration_github",
      name: "GitHub",
      source: "n8n",
      isIntegration: true,
      steps: ["x"],
    }),
    task({
      id: "agent_gemini",
      name: "Gemini CLI",
      state: "idle",
      steps: [],
      sessionId: null,
      sessionCwd: null,
    }),
    task({
      id: "agent_cursor",
      name: "Cursor",
      state: "finished",
      steps: [makeDiffStep("lib.rs", 3, 1, 7)],
      finalLine: "Pronto, mudei o arquivo.",
      sessionId: null,
      sessionCwd: "C:/sintetico/outro/",
    }),
  ];
  // Codex declarado nos Ajustes chega como pill de catálogo (isIntegration: true) e continua sendo uma sessão.
  tasks[0].isIntegration = true;
  const rows = core.agentRows(tasks, null, []);
  assert.deepEqual(
    rows.map((r) => r.id),
    ["agent_codex", "agent_cursor"],
  );
  assert.equal(rows[0].doing, "Lê · main.rs");
  assert.equal(rows[0].folder, "projeto-um");
  assert.equal(rows[0].canOpen, true);
  assert.equal(rows[0].waiting, null);
  // O passo de edição vira uma frase, nunca o marcador interno.
  assert.match(rows[1].doing, /lib\.rs/);
  assert.ok(
    !rows[1].doing.includes("\t") && !rows[1].doing.includes("7"),
    rows[1].doing,
  );
  assert.equal(rows[1].finalLine, "Pronto, mudei o arquivo.");
  assert.equal(rows[1].canOpen, false);
  assert.equal(rows[1].folder, "outro");
});

test("quem espera um cartão da ilha vem marcado e sobe na lista; o painel nunca recebe o comando", () => {
  const pending = {
    requestId: "r1",
    sessionId: "s",
    pillId: "agent_codex",
    tool: "Bash",
    command: "rm -rf /sintetico",
  };
  const question = {
    requestId: "r2",
    sessionId: "s2",
    pillId: "agent_cursor",
    tool: "AskUserQuestion",
    command: "",
    questions: [{ question: "Qual?", options: [], multiSelect: false }],
  };
  const tasks = [
    task({ id: "agent_cursor", name: "Cursor", state: "working" }),
    task(),
  ];
  const rows = core.sortRows(core.agentRows(tasks, pending, [question]));
  assert.deepEqual(
    rows.map((r) => [r.id, r.waiting]),
    [
      ["agent_cursor", "question"],
      ["agent_codex", "approval"],
    ],
  );
  // Quem trabalha sem esperar fica depois de quem espera.
  const mixed = core.sortRows(
    core.agentRows(
      [
        task({ id: "agent_a", state: "idle", steps: ["x"] }),
        task({ id: "agent_b" }),
        task({ id: "agent_c", state: "thinking" }),
      ],
      null,
      [],
    ),
  );
  assert.deepEqual(
    mixed.map((r) => r.id),
    ["agent_b", "agent_c", "agent_a"],
  );
  const codex = rows.find((r) => r.id === "agent_codex");
  assert.equal(codex.waitingTool, "Bash");
  assert.equal(codex.state, "approval");
  assert.ok(
    !JSON.stringify(rows).includes("rm -rf"),
    "o comando do cartão não vai ao painel",
  );
});

test("a atividade leva a hora em que a ilha recebeu cada passo e a hora do fim do turno", () => {
  const t0 = 1_700_000_000_000;
  const rows = core.agentRows(
    [
      task({
        steps: ["Sessão iniciada", "Lê · main.rs"],
        stepTimes: [t0, t0 + 60_000],
        state: "finished",
        track: { turnEnd: "done", turnEndAt: t0 + 120_000 },
      }),
      // Passos gravados por outro caminho, sem horas alinhadas: nenhuma hora, nunca uma errada.
      task({
        id: "agent_cursor",
        name: "Cursor",
        steps: ["a", "b"],
        stepTimes: [t0],
      }),
    ],
    null,
    [],
  );
  assert.deepEqual(rows[0].activityTimes, [t0, t0 + 60_000]);
  assert.equal(rows[0].endedAt, t0 + 120_000);
  assert.deepEqual(rows[1].activityTimes, [null, null]);
  assert.equal(rows[1].endedAt, null);
  // Só os últimos ACTIVITY_STEPS passos, com as horas deles.
  const many = Array.from({ length: 9 }, (_, i) => `passo ${i}`);
  const [long] = core.agentRows(
    [task({ steps: many, stepTimes: many.map((_, i) => t0 + i) })],
    null,
    [],
  );
  assert.deepEqual(long.activity, many.slice(-core.ACTIVITY_STEPS));
  assert.deepEqual(
    long.activityTimes,
    many.map((_, i) => t0 + i).slice(-core.ACTIVITY_STEPS),
  );
});

test("appendStep guarda a hora de cada passo, com o mesmo limite dos passos, e recomeça se as listas divergirem", () => {
  const before = State.tasks;
  const x = task({ id: "agent_relogio", steps: [], stepTimes: undefined });
  State.tasks = [x];
  try {
    for (let i = 0; i < 25; i++)
      State.appendStep("agent_relogio", `passo ${i}`);
    assert.equal(x.steps.length, 20);
    assert.equal(x.stepTimes.length, 20);
    assert.ok(x.stepTimes.every((ms) => typeof ms === "number" && ms > 0));
    // Alguém reescreve os passos direto: as horas antigas não valem mais.
    x.steps = ["aviso"];
    State.appendStep("agent_relogio", "novo");
    assert.deepEqual(x.steps, ["aviso", "novo"]);
    assert.equal(x.stepTimes.length, 1);
    assert.equal(core.agentRows([x], null, [])[0].activityTimes[0], null);
  } finally {
    State.tasks = before;
  }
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
    const board = {
      available: true,
      brain: "ok",
      cards: [
        card(),
        mailCard(),
        card({ id: "x", column: "feito" }),
        card({ id: "y", kind: "tarefa" }),
        mailCard({ id: "z", column: "nao" }),
      ],
    };
    assert.deepEqual(
      core.whatsappCards(board).map((c) => c.id),
      ["0123456789abcdef"],
    );
    assert.deepEqual(
      core.mailCards(board).map((c) => c.id),
      ["fedcba9876543210"],
    );
    assert.match(
      core.whatsappNote({ available: false, brain: "ok", cards: [] }),
      /Ligue “Ler meu WhatsApp pessoal” nos Ajustes/,
    );
    assert.match(
      core.whatsappNote({ available: true, brain: "ok", cards: [] }),
      /Nenhuma conversa está esperando/,
    );
    assert.equal(core.whatsappNote(board), null);
    assert.match(
      core.mailAreaNote("semMailCraft", board),
      /Contas conectadas \(Outlook\/Gmail\) ou MailCraft/,
    );
    assert.match(
      core.mailAreaNote("semConta", board),
      /conta de e-mail pessoal/,
    );
    assert.match(core.mailAreaNote("semTriagem", board), /triagem/);
    assert.equal(core.mailAreaNote("ok", board), null);
    assert.match(
      core.mailAreaNote("ok", { available: true, brain: "ok", cards: [] }),
      /Nenhum e-mail está esperando/,
    );
  } finally {
    setLanguage("en");
  }
});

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
  unread: 5,
  lastActivity: 1_700_000_000_000,
  ...over,
});
const waView = (conversations, over = {}) => ({
  on: true,
  link: { state: "connected" },
  conversations,
  unread: 5,
  sending: false,
  sendError: null,
  down: false,
  ...over,
});
const unreadMail = (over = {}) => ({
  entryId: "e1",
  storeId: "mailcraft",
  account: "a",
  senderName: "Davi Sintetico",
  address: "davi@sintetico.test",
  subject: "Reunião sintética",
  date: 1_700_000_000_000,
  unread: true,
  flagged: false,
  local: "",
  ...over,
});

test("o que a pílula conta e o quadro ainda não tem também entra no painel", () => {
  // WhatsApp: as mesmas conversas do cartão pequeno (lidas ou não, na ordem dele), com ou sem ligação, sem repetir quem já tem cartão.
  const view = waView([
    waConv(),
    waConv({ id: "lida", name: "Lida", unread: 0 }),
    waConv({ id: "ana", name: "Ana Sintetica" }),
  ]);
  assert.deepEqual(
    core.liveChats(view, [card()]).map((c) => c.name),
    ["Carla Sintetica", "Lida"],
  );
  assert.deepEqual(
    core
      .liveChats(waView([waConv()], { link: { state: "unreachable" } }), [])
      .map((c) => c.name),
    ["Carla Sintetica"],
  );
  assert.equal(
    core.whatsappLinkWarning(waView([], { link: { state: "needsQr" } })),
    "O WhatsApp está desconectado: estas mensagens podem estar desatualizadas.",
  );
  assert.equal(core.whatsappLinkWarning(waView([])), null);
  assert.deepEqual(core.liveChats(waView([waConv()], { on: false }), []), []);
  assert.deepEqual(core.liveChats(null, []), []);
  // E-mail: só os não lidos, o mais novo primeiro, sem repetir o que já tem cartão.
  const data = {
    unread: 3,
    messages: [
      unreadMail(),
      unreadMail({ entryId: "e2", unread: false }),
      unreadMail({
        entryId: "e3",
        senderName: "Bruno Sintetico",
        subject: "Orçamento sintético",
      }),
      unreadMail({ entryId: "e4", date: 1_700_000_500_000 }),
    ],
  };
  assert.deepEqual(
    core.unreadMails(data, [mailCard()]).map((m) => m.entryId),
    ["e4", "e1"],
  );
  assert.deepEqual(core.unreadMails(undefined, []), []);
});

test("o resumo da caixa vira seções, a triagem vira rótulos e as iniciais saem do nome", () => {
  const sections = core.summarySections(
    "## Prioridades\nA\n\n## Pendências\nB\n\n## Avisos\nC",
  );
  assert.deepEqual(
    sections.map((s) => [s.title, s.body]),
    [
      ["Prioridades", "A"],
      ["Pendências", "B"],
      ["Avisos", "C"],
    ],
  );
  assert.deepEqual(
    core.summarySections("Só texto.").map((s) => [s.title, s.body]),
    [[null, "Só texto."]],
  );
  const item = (category, recommend) => ({
    message: {
      entryId: "1",
      storeId: "mailcraft",
      account: "a",
      senderName: "Ana",
      address: "ana@x.test",
      subject: "s",
      date: 0,
      unread: false,
      flagged: false,
      local: "",
    },
    category,
    recommend,
    reason: "",
  });
  assert.equal(core.triageTag(item("importante", "apagar")), "importante");
  assert.equal(core.triageTag(item("outro", "apagar")), "apagar");
  assert.equal(core.triageTag(item("outro", "ler")), "revisar");
  assert.equal(core.triageTag(item("outro", "manter")), "manter");
  const items = [
    item("importante", "ler"),
    item("x", "ler"),
    item("x", "manter"),
  ];
  assert.equal(core.triageRows(items, "todas").length, 3);
  assert.equal(core.triageRows(items, "importantes").length, 1);
  assert.equal(core.triageRows(items, "revisar").length, 1);
  assert.equal(core.initials("Clara Fontes"), "CF");
  assert.equal(core.initials("clara@sintetico.test"), "CT");
  assert.equal(core.initials(""), "?");
});

test("o estado da sessão vem escrito (Trabalhando, Aguardando, Terminou), além da cor", () => {
  setLanguage("pt-BR");
  try {
    assert.equal(
      core.statusLabel(core.sessionStatus({ state: "working", waiting: null })),
      "Trabalhando",
    );
    assert.equal(
      core.statusLabel(
        core.sessionStatus({ state: "approval", waiting: "approval" }),
      ),
      "Aguardando",
    );
    assert.equal(
      core.statusLabel(
        core.sessionStatus({ state: "question", waiting: null }),
      ),
      "Aguardando",
    );
    assert.equal(
      core.statusLabel(
        core.sessionStatus({ state: "finished", waiting: null }),
      ),
      "Terminou",
    );
    assert.equal(
      core.statusLabel(core.sessionStatus({ state: "error", waiting: null })),
      "Erro",
    );
  } finally {
    setLanguage("en");
  }
});

// ── A montagem da ilha grande, com o Rust de mentira ──

function fakeRust(state) {
  const sent = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:event|")) return originalInvoke(cmd, args);
    sent.push([cmd, args]);
    if (state.on?.[cmd]) return state.on[cmd](args);
    switch (cmd) {
      case "painel_board":
        return state.board;
      case "painel_mail_state":
        return state.mail ?? "ok";
      case "painel_messages":
        return state.messages;
      case "painel_mail_detail":
        return state.body;
      case "painel_approve":
        return state.approved ?? state.board;
      case "mail_classify":
        return state.classify;
      case "mail_summarize_inbox":
        return state.summary;
      default:
        return undefined;
    }
  };
  return sent;
}

const mounted = [];

function mount() {
  const calls = { close: 0, decide: [], card: [], chat: 0 };
  const actions = {
    closePainel: () => calls.close++,
    decide: (d) => calls.decide.push(d),
    showCardFor: (id) => calls.card.push(id),
    openChat: () => calls.chat++,
  };
  const painel = buildPainel(actions);
  mounted.push(painel);
  return { painel, calls, page: painel.el };
}

function reset() {
  State.tasks = [];
  delete State.integrations.integration_github;
  State.planUsage = null;
  State.codexPlanUsage = null;
  State.agyPlanUsage = null;
  State.pendingApproval = null;
  State.approvalQueue = [];
  State.mode = "hidden";
  State.view = "overview";
  keyHandlers.length = 0;
}

const finish = (t) =>
  t.after(() => {
    for (const p of mounted.splice(0)) p.setShown(false);
    internals.invoke = originalInvoke;
    setLanguage("en");
    reset();
  });

const button = (page, label) =>
  page.find("button").find((b) => b.textContent === label);
// A linha de um e-mail na lista (a escolha é do dono: nada vem escolhido sozinho).
const mailRow = (page, text) =>
  page.find(".pn-row").find((b) => b.textContent.includes(text));
// Os chips de filtro da triagem (o lado direito), que não são os da lista de e-mails.
const triageChip = (page, label) =>
  page
    .find(".pn-chips")
    .filter((c) => !c.classList.contains("pn-mail-filters"))
    .flatMap((c) => c.find("button"))
    .find((b) => b.textContent === label);

test("fechado, o painel não tem timer nem texto; ao abrir lê tudo e liga um timer só; ao esconder desliga e esquece", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const sent = fakeRust({
    board: { available: true, brain: "ok", cards: [card()] },
    messages: {
      messages: [
        {
          id: "m1",
          fromMe: false,
          from: "Ana Sintetica",
          text: "Pode mandar o contrato?",
          ts: 1_700_000_000_000,
        },
      ],
      more: "e mais 3 mensagens",
    },
  });
  const { painel, page } = mount();
  assert.equal(painel.timers(), 0);
  assert.deepEqual(sent, [], "fechado, nada é lido");
  assert.ok(!page.textContent.includes("Ana Sintetica"));

  painel.setShown(true);
  await flush();
  assert.equal(painel.timers(), 1);
  assert.ok(REFRESH_MS >= 15_000);
  // Abre em Meu dia, com as seis abas na ordem pedida (Meu dia primeiro).
  assert.equal(painel.area(), "dia");
  assert.deepEqual(
    page
      .find("button")
      .filter((b) => b.getAttribute("role") === "tab")
      .map((b) => b.find("span")[0].textContent),
    ["Meu dia", "Quadro", "Conversas", "E-mails", "Agentes", "GitHub"],
  );
  painel.select("whatsapp");
  await flush();
  const text = page.textContent;
  assert.match(text, /Conversas/);
  assert.match(text, /Pode mandar o contrato\?/);
  assert.match(text, /e mais 3 mensagens/);
  assert.match(text, /Quer o contrato até sexta\./);
  assert.equal(page.find("textarea")[0].value, "Mando até sexta.");
  assert.ok(sent.some(([cmd]) => cmd === "painel_messages"));
  assert.ok(
    !sent.some(([cmd]) => /kanban_|send/.test(cmd)),
    "só comandos do painel",
  );

  painel.setShown(false);
  assert.equal(painel.timers(), 0);
  assert.ok(
    !page.textContent.includes("Ana Sintetica") &&
      !page.textContent.includes("contrato"),
    "escondido, nenhum texto fica na página",
  );
});

test("a ilha avisa o painel pelo estado: só visível quando a ilha está aberta no painel", async (t) => {
  finish(t);
  fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  const { painel } = mount();
  State.mode = "expanded";
  State.view = "painel";
  State.notify();
  await flush();
  assert.equal(painel.timers(), 1);
  State.view = "overview";
  State.notify();
  assert.equal(painel.timers(), 0, "fora do painel, nenhum timer");
  State.view = "painel";
  State.mode = "hidden";
  State.notify();
  assert.equal(painel.timers(), 0, "com a ilha escondida, nenhum timer");
});

test("Aprovar manda o token do cartão e o texto, uma vez só; sem clique nada é aprovado", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const sent = fakeRust({
    board: { available: true, brain: "ok", cards: [card()] },
    messages: { messages: [], more: "" },
    approved: {
      available: true,
      brain: "ok",
      cards: [
        card({
          column: "esperando",
          draft: null,
          status: "expired",
          receipt: { ts: 1_700_000_100_000, draftId: "d-9" },
          moveToken: "tok-2",
        }),
      ],
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  assert.equal(
    sent.filter(([cmd]) => cmd === "painel_approve").length,
    0,
    "sem clique, nada é aprovado",
  );
  const field = page.find("textarea")[0];
  field.value = "Mando até sexta, combinado!";
  field.fire("input");
  const approve = button(page, "Aprovar");
  approve.fire("click");
  approve.fire("click");
  await flush();
  assert.deepEqual(
    sent.filter(([cmd]) => cmd === "painel_approve").map(([, args]) => args),
    [
      {
        id: "0123456789abcdef",
        token: "tok-1",
        text: "Mando até sexta, combinado!",
      },
    ],
  );
  assert.match(
    page.textContent,
    /Janela de confirmação aberta\. Confirme o envio por lá\./,
  );
  painel.setShown(false);
});

test("WhatsApp desligado e e-mail sem triagem dizem o que falta", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({
    board: { available: false, brain: "ok", cards: [] },
    mail: "semTriagem",
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  assert.match(
    page.textContent,
    /Ligue “Ler meu WhatsApp pessoal” nos Ajustes/,
  );
  painel.select("email");
  await flush();
  assert.match(page.textContent, /Faça a triagem na página E-mail/);
  painel.select("agentes");
  assert.match(page.textContent, /Nenhum agente está trabalhando agora/);
  assert.equal(painel.area(), "agentes");
  painel.setShown(false);
});

test("com o quadro vazio, as conversas e os e-mails não lidos que a pílula conta aparecem no painel", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const { WhatsApp } = await import("../src/core/whatsapp.ts");
  const before = WhatsApp.view;
  const beforeMail = State.integrations["integration_mail"];
  t.after(() => {
    WhatsApp.view = before;
    State.integrations["integration_mail"] = beforeMail;
  });
  WhatsApp.view = waView([waConv()]);
  State.integrations["integration_mail"] = {
    data: { unread: 1, messages: [unreadMail()] },
  };
  const sent = fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    mail: "semTriagem",
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  let text = page.textContent;
  assert.ok(!text.includes("Nenhuma conversa está esperando"), text);
  assert.match(text, /Carla Sintetica/);
  assert.match(text, /5 novas/);
  assert.match(text, /Chego às 18h\?/);
  assert.ok(
    !text.includes("responda pelo cartão do WhatsApp na ilha"),
    "agora responde pelo painel",
  );
  painel.select("email");
  await flush();
  mailRow(page, "Davi Sintetico").fire("click");
  await flush();
  text = page.textContent;
  assert.ok(!text.includes("Faça a triagem na página E-mail"), text);
  assert.match(text, /Davi Sintetico/);
  assert.match(text, /Reunião sintética/);
  assert.ok(
    sent.some(([cmd]) => cmd === "mail_detail"),
    "o corpo vem direto da caixa",
  );
  assert.ok(!sent.some(([cmd]) => /send|kanban_/.test(cmd)), "nada é enviado");
  painel.setShown(false);
});

test("o e-mail mostra o corpo, Responder em rascunho e Abrir não enviam, e Excluir age no primeiro clique", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const sent = fakeRust({
    board: {
      available: true,
      brain: "ok",
      mailPersonal: true,
      cards: [mailCard()],
    },
    body: {
      text: "Corpo sintético do e-mail.",
      attachments: ["orcamento.pdf"],
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("email");
  await flush();
  mailRow(page, "Bruno Sintetico").fire("click");
  await flush();
  const text = page.textContent;
  assert.match(text, /Orçamento sintético/);
  assert.match(text, /Corpo sintético do e-mail\./);
  assert.match(text, /orcamento\.pdf/);
  const labels = page.find("button").map((b) => b.textContent);
  assert.ok(
    labels.includes("Responder em rascunho") &&
      labels.includes("Abrir") &&
      labels.includes("Excluir"),
  );
  assert.ok(!labels.some((l) => /enviar|send/i.test(l)));
  button(page, "Responder em rascunho").fire("click");
  await flush();
  assert.deepEqual(
    sent.filter(([cmd]) => cmd === "painel_mail_reply").map(([, a]) => a),
    [{ id: "fedcba9876543210" }],
  );
  assert.match(page.textContent, /Nada foi enviado/);

  // Excluir: um clique move para Excluídos e o aviso oferece Restaurar.
  button(page, "Excluir").fire("click");
  await flush();
  assert.deepEqual(
    sent.filter(([cmd]) => cmd === "painel_mail_delete").map(([, a]) => a),
    [{ id: "fedcba9876543210" }],
  );
  assert.match(page.textContent, /Movido para Excluídos\./);
  button(page, "Restaurar").fire("click");
  await flush();
  assert.equal(
    sent.filter(([cmd]) => cmd === "painel_mail_desfazer").length,
    1,
  );
  painel.setShown(false);
});

test("abrir um e-mail pela caixa e depois outro por Precisa de você mostra o corpo do segundo, nunca o do primeiro", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const corpos = {
    fedcba9876543210: "Corpo do orçamento sintético.",
    aabbccddeeff0011: "Corpo das fotos sintéticas.",
  };
  const fotos = mailCard({
    id: "aabbccddeeff0011",
    title: "Clara Sintetica",
    mail: { sender: "Clara Sintetica", subject: "Fotos sintéticas" },
    moveToken: "tok-f",
  });
  fakeRust({
    board: {
      available: true,
      brain: "ok",
      mailPersonal: true,
      cards: [mailCard(), fotos],
    },
    on: {
      painel_mail_detail: ({ id }) => ({ text: corpos[id], attachments: [] }),
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("email");
  await flush();
  mailRow(page, "Bruno Sintetico").fire("click");
  await flush();
  assert.match(page.textContent, /Corpo do orçamento sintético\./);

  painel.select("dia");
  await flush();
  const abrirFotos = page
    .find("button")
    .find(
      (b) =>
        b.textContent === "Abrir" &&
        (b.getAttribute("aria-label") ?? "").includes("Clara Sintetica"),
    );
  assert.ok(abrirFotos, "Precisa de você lista o e-mail da Clara");
  abrirFotos.fire("click");
  await flush();
  assert.match(page.textContent, /Corpo das fotos sintéticas\./);
  assert.ok(
    !page.textContent.includes("Corpo do orçamento sintético."),
    "o corpo do e-mail anterior não aparece sob o assunto novo",
  );
  painel.setShown(false);
});

test("Resumir caixa e Fazer triagem trocam o lado direito; a triagem só recomenda e Excluir age no primeiro clique", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const message = (n, name, subject) => ({
    entryId: String(n),
    storeId: "mailcraft",
    account: "a",
    senderName: name,
    address: `${name.toLowerCase()}@sintetico.test`,
    subject,
    date: 1_700_000_000_000,
    unread: false,
    flagged: false,
    local: "",
  });
  const sent = fakeRust({
    board: {
      available: true,
      brain: "ok",
      mailPersonal: true,
      cards: [mailCard()],
    },
    body: { text: "Corpo.", attachments: [] },
    summary: {
      summary:
        "## Prioridades\nMateriais chegam antes de sábado.\n\n## Pendências\nConfirmar a sala.\n\n## Avisos\nRevisão da pauta.",
      count: 5,
      unread: 2,
      backend: "mailcraft",
      warnings: [],
    },
    classify: {
      note: null,
      items: [
        {
          message: message(1, "Clara", "Materiais"),
          category: "importante",
          recommend: "ler",
          reason: "Prazo neste sábado",
        },
        {
          message: message(2, "Bia", "Reserva"),
          category: "x",
          recommend: "ler",
          reason: "Confirmação pendente",
        },
        {
          message: message(3, "Davi", "Pauta"),
          category: "x",
          recommend: "manter",
          reason: "Atualização do projeto",
        },
      ],
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("email");
  await flush();
  mailRow(page, "Bruno Sintetico").fire("click");
  await flush();
  // Com o e-mail aberto, a Caixa de entrada volta pelo "Voltar à caixa" (Resumir caixa só existe lá).
  assert.equal(
    page.find("button").filter((b) => b.textContent === "Resumir caixa").length,
    0,
  );
  button(page, "Voltar à caixa").fire("click");
  await flush();
  assert.equal(
    page.find("button").filter((b) => b.textContent === "Resumir caixa").length,
    1,
    "Resumir caixa aparece uma vez só",
  );

  button(page, "Resumir caixa").fire("click");
  await flush();
  let text = page.textContent;
  assert.match(text, /Resumo da caixa de entrada/);
  assert.match(text, /Mensagens analisadas: 5/);
  for (const part of [
    "Prioridades",
    "Pendências",
    "Avisos",
    "Materiais chegam antes de sábado.",
  ])
    assert.ok(text.includes(part), part);
  assert.ok(!text.includes("Corpo."), "o resumo trocou o conteúdo da direita");

  button(page, "Voltar à caixa").fire("click");
  await flush();
  button(page, "Fazer triagem").fire("click");
  await flush();
  text = page.textContent;
  assert.match(text, /Triagem de e-mail/);
  assert.match(text, /Mensagens analisadas: 3/);
  for (const part of [
    "Prazo neste sábado",
    "Confirmação pendente",
    "Importante",
    "Revisar",
    "Manter",
  ])
    assert.ok(text.includes(part), part);
  assert.equal(
    page.find("button").filter((b) => b.textContent === "Excluir").length,
    3,
    "uma ação de excluir por mensagem",
  );
  // Filtros.
  triageChip(page, "Importantes").fire("click");
  assert.equal(page.find(".pn-triage-row").length, 1);
  triageChip(page, "Todas").fire("click");
  assert.equal(page.find(".pn-triage-row").length, 3);

  // A triagem só recomenda: nada foi excluído, aberto ou movido até agora.
  assert.ok(
    !sent.some(
      ([cmd]) =>
        cmd === "mail_act" ||
        cmd === "painel_mail_delete" ||
        cmd === "mail_open",
    ),
    "recomendar não age",
  );
  const del = page.find("button").filter((b) => b.textContent === "Excluir")[1];
  del.fire("click");
  await flush();
  assert.deepEqual(
    sent.filter(([cmd]) => cmd === "mail_act").map(([, a]) => a.kind),
    ["delete"],
  );
  assert.equal(page.find(".pn-triage-row").length, 2);
  assert.match(page.textContent, /Movido para Excluídos\./);
  painel.setShown(false);
});

const pending = {
  requestId: "r1",
  sessionId: "s",
  pillId: "agent_codex",
  tool: "Bash",
  command: "npm test",
};

test("Agentes: estados escritos, atividade, permissão pendente com Aprovar e Negar só depois do guarda de cliques", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  State.tasks = [
    task({
      id: "agent_claude",
      name: "Claude Code",
      steps: ["Sessão iniciada", "Arquivos analisados"],
      stepTimes: [
        new Date(2026, 0, 28, 9, 17).getTime(),
        new Date(2026, 0, 28, 9, 18).getTime(),
      ],
    }),
    task({
      id: "agent_codex",
      name: "Codex",
      state: "approval",
      steps: ["Lê · package.json"],
      sessionCwd: "C:\\sintetico\\oficina-digital",
    }),
    task({
      id: "agent_gemini",
      name: "Gemini CLI",
      state: "finished",
      steps: ["Leitura da pauta", "Resumo pronto"],
      finalLine: "Resumo gerado com 3 pontos principais.",
      sessionCwd: "C:\\sintetico\\pauta",
      track: {
        turnEnd: "done",
        turnEndAt: new Date(2026, 0, 28, 9, 24).getTime(),
      },
    }),
  ];
  State.pendingApproval = pending;
  const { painel, page, calls } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();
  let text = page.textContent;
  assert.match(text, /Sessões/);
  for (const word of ["Trabalhando", "Aguardando", "Terminou"])
    assert.ok(text.includes(word), `estado escrito: ${word}`);
  // O humor que só repete a etiqueta ("Precisa de você") saiu da linha e do detalhe.
  assert.ok(!text.includes("Precisa de você"), "sem o humor repetido");
  // Quem espera abre selecionado e vem primeiro: Codex.
  assert.match(text, /Permissão solicitada/);
  assert.match(text, /npm test/);
  const approve = button(page, "Aprovar");
  const deny = button(page, "Negar");
  assert.ok(approve && deny);
  approve.fire("click");
  deny.fire("click");
  assert.deepEqual(
    calls.decide,
    [],
    "um cartão recém-aberto ignora cliques por um instante",
  );
  await new Promise((r) => setTimeout(r, CLICK_GUARD_MS + 80));
  approve.fire("click");
  assert.deepEqual(
    calls.decide,
    ["allow"],
    "o clique passa pelo caminho da ilha",
  );
  deny.fire("click");
  assert.deepEqual(calls.decide, ["allow", "deny"]);

  // Sessão em andamento: a atividade que a ilha tem.
  page
    .find("button")
    .find((b) => b.textContent.includes("Claude Code"))
    .fire("click");
  text = page.textContent;
  assert.match(text, /Atividade da sessão/);
  assert.match(text, /Arquivos analisados/);
  // A hora em que a ilha recebeu cada passo.
  assert.deepEqual(
    page.find(".pn-step-at").map((n) => n.textContent),
    ["09:17", "09:18"],
  );
  // Sessão concluída: o resultado quando há.
  page
    .find("button")
    .find((b) => b.textContent.includes("Gemini CLI"))
    .fire("click");
  text = page.textContent;
  assert.match(text, /Sessão concluída/);
  assert.match(text, /Resumo gerado com 3 pontos principais\./);
  assert.match(text, /Resumo pronto/);
  assert.match(text, /Concluída às 09:24/);
  // Sem hora alinhada, a atividade aparece sem hora (nunca uma hora errada).
  assert.equal(page.find(".pn-step-at").length, 0);
  painel.setShown(false);
});

test("Agentes: 'Perguntou algo' continua, porque a etiqueta diria só 'Terminou'", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  State.tasks = [
    task({
      id: "agent_codex",
      name: "Codex",
      state: "finished",
      finalLine: "Qual pasta?",
      track: { turnEnd: "asked" },
    }),
  ];
  State.pendingApproval = null;
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();
  assert.match(page.textContent, /Perguntou algo/);
  assert.match(page.textContent, /Terminou/);
  painel.setShown(false);
});

test("uma pergunta do agente e a fila só têm 'Ver o cartão': o painel nunca decide por conta própria", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  const question = {
    requestId: "q1",
    sessionId: "s",
    pillId: "agent_codex",
    tool: "AskUserQuestion",
    command: "",
    questions: [{ question: "Qual?", options: [], multiSelect: false }],
  };
  State.tasks = [
    task({ id: "agent_codex", name: "Codex" }),
    task({ id: "agent_cursor", name: "Cursor", state: "approval" }),
  ];
  State.pendingApproval = question;
  State.approvalQueue = [
    {
      requestId: "r2",
      sessionId: "s2",
      pillId: "agent_cursor",
      tool: "Bash",
      command: "rm -rf /sintetico",
    },
  ];
  const { painel, page, calls } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();
  assert.ok(!button(page, "Aprovar"), "pergunta: sem Aprovar");
  assert.ok(button(page, "Ver o cartão"));
  button(page, "Ver o cartão").fire("click");
  assert.deepEqual(calls.card, ["agent_codex"]);
  assert.deepEqual(calls.decide, []);
  // Na fila (não é o cartão à mostra): também só abre o cartão.
  page
    .find("button")
    .find((b) => b.textContent.includes("Cursor"))
    .fire("click");
  assert.ok(!button(page, "Aprovar"), "na fila: sem Aprovar");
  assert.ok(
    !page.textContent.includes("rm -rf"),
    "o comando de quem está na fila não vai ao painel",
  );
  painel.setShown(false);
});

test("fechar e reabrir a ilha grande preserva a última aba usada na sessão", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  State.tasks = [task({ id: "agent_codex", name: "Codex", state: "working" })];
  const { painel } = mount();
  painel.setShown(true);
  painel.select("agentes");
  assert.equal(painel.area(), "agentes");
  painel.setShown(false);
  painel.setShown(true);
  await flush();
  assert.equal(painel.area(), "agentes");
  painel.select("email");
  painel.setShown(false);
  painel.setShown(true);
  assert.equal(painel.area(), "email");
  painel.setShown(false);
});

test("o teclado: o foco começa na aba atual, as setas trocam de aba e as pílulas se acionam com Enter", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    mail: "semTriagem",
  });
  State.tasks = [
    task({
      id: "integration_mail",
      name: "Mail",
      source: "n8n",
      isIntegration: true,
    }),
    task({ id: "agent_codex", name: "Codex", state: "working" }),
  ];
  State.focusId = "agent_claude";
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.focus();
  assert.equal(document.activeElement.textContent, "Meu dia");
  const tabs = page
    .find("button")
    .filter((b) => b.getAttribute("role") === "tab");
  // Seis abas: Meu dia (0), Quadro (1), Conversas (2), E-mails (3)…
  tabs[0].listeners.get("keydown")[0]({
    key: "ArrowRight",
    preventDefault() {},
  });
  assert.equal(painel.area(), "quadro");
  assert.equal(document.activeElement.textContent, "Quadro");
  page
    .find("button")
    .filter((b) => b.getAttribute("role") === "tab")[1]
    .listeners.get("keydown")[0]({ key: "ArrowLeft", preventDefault() {} });
  assert.equal(painel.area(), "dia");
  // As pílulas do canto (as mesmas da ilha) são botões nativos, alcançáveis por Tab e acionáveis por teclado/clique.
  const pills = page.find(".pill");
  assert.equal(pills.length, 2);
  assert.equal(pills[0].tagName, "BUTTON");
  assert.equal(pills[0].getAttribute("type"), "button");
  pills[0].fire("click");
  assert.equal(painel.area(), "email");
  assert.equal(pills[1].tagName, "BUTTON");
  assert.equal(pills[1].getAttribute("type"), "button");
  pills[1].fire("click");
  assert.equal(painel.area(), "agentes");
});

test("Esc fecha o painel só quando ele está à mostra, antes de a ilha tratar a tecla", async (t) => {
  finish(t);
  fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  const { painel, calls } = mount();
  assert.equal(keyHandlers.length, 2);
  const stopped = [];
  const press = (key) => {
    const ev = {
      key,
      defaultPrevented: false,
      stopImmediatePropagation: () => stopped.push(key),
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    for (const fn of keyHandlers) fn(ev);
  };
  press("Escape");
  assert.equal(calls.close, 0, "escondido, o Esc não é do painel");
  painel.setShown(true);
  press("a");
  assert.equal(calls.close, 0);
  press("Escape");
  assert.equal(calls.close, 1);
  assert.deepEqual(
    stopped,
    ["Escape"],
    "a ilha não recolhe tudo ao mesmo tempo",
  );
  painel.setShown(false);
});

const propostaLinha = (page, texto) =>
  page.find("button").find((b) => b.textContent.includes(texto));

test("as propostas dos ajudantes aparecem na aba GitHub só como texto, avisam que nada foi publicado e dá para descartar (o botão Publicar só manda com o clique)", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  State.integrations.integration_github = ghInfo();
  const proposta = {
    id: "aj-1",
    ajudante: "revisor",
    acaoId: "comentar_pr",
    repo: "dono/repo",
    numero: 7,
    titulo: "Título sintético",
    corpo: "Revisão sintética <img src=x onerror=alert(1)>",
    terminou: true,
    agente: "Claude Code",
    estado: "awaiting",
    criadoMs: 1,
    prazoMs: 2,
    recibo: null,
  };
  const sent = fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  const base = internals.invoke;
  let lista = [proposta];
  internals.invoke = async (cmd, args) => {
    if (cmd === "ajudantes_propostas") return lista;
    if (cmd === "ajudantes_descartar") {
      lista = [
        {
          ...proposta,
          estado: "denied",
          recibo: {
            desfecho: "denied",
            mensagem: "Descartada por você; nada foi publicado.",
            emMs: 3,
            publicado: false,
          },
        },
      ];
      return lista;
    }
    return base(cmd, args);
  };
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("github");
  await flush();
  assert.match(page.textContent, /Propostas dos ajudantes/);
  assert.match(page.textContent, /Revisão de PR · dono\/repo #7/);
  assert.match(page.textContent, /Esperando você\. Nada foi publicado\./);
  propostaLinha(page, "Revisão de PR").fire("click");
  await flush();
  assert.match(
    page.textContent,
    /<img src=x onerror=alert\(1\)>/,
    "o texto do ajudante entra como texto, nunca como HTML",
  );
  assert.equal(page.find("img").length, 0);
  assert.ok(
    !sent.some(([c]) => c === "ajudantes_publicar"),
    "sem clique o painel não publica nada",
  );
  assert.ok(button(page, "Publicar"), "o cartão de comentário tem o botão");
  button(page, "Descartar").fire("click");
  await flush();
  assert.match(page.textContent, /Descartada por você; nada foi publicado\./);
  assert.ok(!button(page, "Descartar"), "decidida não decide de novo");
  painel.setShown(false);
});

test("Publicar manda o id do cartão uma vez, mostra o recibo com o link e o conserta CI mostra o diff sem botão de publicar", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  State.integrations.integration_github = ghInfo();
  const comentario = {
    id: "aj-1",
    ajudante: "revisor",
    acaoId: "comentar_pr",
    repo: "dono/repo",
    numero: 7,
    titulo: "Título sintético",
    corpo: "Revisão sintética",
    diff: "",
    aviso:
      "Daily limit reached for this repository: publish it with your click.",
    terminou: true,
    agente: "Claude Code",
    estado: "awaiting",
    criadoMs: 1,
    prazoMs: 2,
    recibo: null,
  };
  const correcao = {
    id: "aj-2",
    ajudante: "consertaCi",
    acaoId: "pr_rascunho",
    repo: "dono/repo",
    numero: 0,
    titulo: "CI falhou em abc1234: CI",
    corpo: "Causa sintética",
    diff: "diff --git a/x b/x\n-velho\n+novo",
    podeAbrirPr: true,
    aviso: "",
    terminou: true,
    agente: "Claude Code",
    estado: "awaiting",
    criadoMs: 2,
    prazoMs: 3,
    recibo: null,
  };
  const link = "https://github.com/dono/repo/pull/7#issuecomment-99";
  const sent = fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  const base = internals.invoke;
  let lista = [comentario, correcao];
  const publicados = [];
  const abertos = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "ajudantes_propostas") return lista;
    if (cmd === "ajudantes_abrir_pr") {
      abertos.push(args.id);
      const pr = "https://github.com/dono/repo/pull/9";
      lista = [
        lista[0],
        {
          ...correcao,
          estado: "confirmed",
          recibo: {
            desfecho: "confirmed",
            mensagem:
              "PR em rascunho aberto e conferido no GitHub, na branch lumen/conserta-ci-42.",
            emMs: 4,
            publicado: true,
            link: pr,
          },
        },
      ];
      return lista;
    }
    if (cmd === "ajudantes_publicar") {
      publicados.push(args.id);
      lista = [
        {
          ...comentario,
          estado: "confirmed",
          recibo: {
            desfecho: "confirmed",
            mensagem: "Publicado e conferido no GitHub.",
            emMs: 3,
            publicado: true,
            link,
          },
        },
        correcao,
      ];
      return lista;
    }
    return base(cmd, args);
  };
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("github");
  await flush();
  propostaLinha(page, "Revisão de PR").fire("click");
  await flush();
  assert.match(page.textContent, /Limite do dia atingido neste repositório/);
  button(page, "Publicar").fire("click");
  await flush();
  assert.deepEqual(publicados, ["aj-1"]);
  assert.match(page.textContent, /Publicado e conferido no GitHub\./);
  assert.match(
    page.textContent,
    /Link: https:\/\/github\.com\/dono\/repo\/pull\/7#issuecomment-99/,
  );
  assert.ok(!button(page, "Publicar"), "publicado não publica de novo");
  // O cartão do conserta CI: o diff como texto, o botão "Abrir PR em rascunho" (J12.5) e nenhum botão de publicar.
  const linha = propostaLinha(page, "Correção de CI");
  assert.ok(linha, "o cartão do conserta CI está na lista");
  linha.fire("click");
  await flush();
  assert.match(page.textContent, /Correção de CI · dono\/repo/);
  assert.match(page.textContent, /diff --git a\/x b\/x/);
  assert.ok(
    !button(page, "Publicar"),
    "o PR em rascunho não se publica como comentário",
  );
  assert.ok(button(page, "Descartar"));
  assert.deepEqual(publicados, ["aj-1"], "um clique, um pedido");
  assert.deepEqual(abertos, [], "sem clique nada é aberto");
  button(page, "Abrir PR em rascunho").fire("click");
  await flush();
  assert.deepEqual(abertos, ["aj-2"], "um clique, um pedido");
  assert.match(page.textContent, /PR em rascunho aberto e conferido no GitHub/);
  assert.match(
    page.textContent,
    /Link: https:\/\/github\.com\/dono\/repo\/pull\/9/,
  );
  assert.ok(!button(page, "Abrir PR em rascunho"), "aberto não abre de novo");
  assert.ok(!sent.some(([c]) => c === "ajudantes_descartar"));
  painel.setShown(false);
});

// ── Conversas da ligação: lista igual à do cartão pequeno, resposta pelo painel, Excluir no e-mail da caixa ──

test("com tudo lido, o painel lista as conversas do cartão pequeno; um cartão do quadro aparece uma vez só", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const { WhatsApp } = await import("../src/core/whatsapp.ts");
  const before = WhatsApp.view;
  t.after(() => {
    WhatsApp.view = before;
  });
  WhatsApp.view = waView(
    [
      waConv({ unread: 0 }),
      waConv({ id: "b@s.whatsapp.net", name: "Bruno Sintetico", unread: 0 }),
      waConv({ id: "a@s.whatsapp.net", name: "Ana Sintetica", unread: 0 }),
    ],
    { unread: 0 },
  );
  fakeRust({
    board: { available: true, brain: "ok", cards: [card()] },
    messages: { messages: [], more: "" },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  const titles = page.find(".pn-row-title").map((n) => n.textContent);
  assert.equal(
    titles.filter((n) => n === "Ana Sintetica").length,
    1,
    "a conversa com cartão aparece uma vez",
  );
  assert.ok(
    titles.includes("Carla Sintetica") && titles.includes("Bruno Sintetico"),
  );
  assert.ok(!page.textContent.includes("Nenhuma conversa está esperando"));
  assert.ok(!page.textContent.includes("desconectado"));
  painel.setShown(false);
});

test("sem ligação e com o quadro vazio a lista aparece com o aviso, e o Enviar fica desabilitado", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const { WhatsApp } = await import("../src/core/whatsapp.ts");
  const before = WhatsApp.view;
  t.after(() => {
    WhatsApp.view = before;
  });
  for (const state of ["needsQr", "unreachable"]) {
    WhatsApp.view = waView([waConv({ unread: 0 })], { link: { state } });
    const sent = fakeRust({
      board: { available: true, brain: "ok", cards: [] },
    });
    const { painel, page } = mount();
    painel.setShown(true);
    painel.select("whatsapp");
    await flush();
    assert.match(page.textContent, /Carla Sintetica/);
    assert.match(
      page.textContent,
      /O WhatsApp está desconectado: estas mensagens podem estar desatualizadas\./,
    );
    page.find("textarea")[0].value = "Oi";
    page.find("textarea")[0].fire("input");
    assert.equal(button(page, "Enviar").disabled, true);
    button(page, "Enviar").fire("click");
    await flush();
    assert.ok(!sent.some(([cmd]) => cmd === "whatsapp_send"));
    painel.setShown(false);
  }
});

test("o detalhe de uma conversa da ligação tem campo e Enviar; Enter não envia, o clique chama whatsapp_send e abrir marca como lida", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const { WhatsApp } = await import("../src/core/whatsapp.ts");
  const before = WhatsApp.view;
  t.after(() => {
    WhatsApp.view = before;
  });
  WhatsApp.view = waView([waConv()]);
  const sent = fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  const field = page.find("textarea")[0];
  assert.ok(field, "campo de resposta");
  assert.equal(button(page, "Enviar").disabled, true, "sem texto não envia");
  field.value = "Chego às 18h, combinado.";
  field.fire("input");
  field.fire("keydown", { key: "Enter", shiftKey: false });
  await flush();
  assert.ok(
    !sent.some(([cmd]) => cmd === "whatsapp_send"),
    "Enter sozinho não envia",
  );
  assert.equal(button(page, "Enviar").disabled, false);
  button(page, "Enviar").fire("click");
  await flush();
  assert.deepEqual(
    sent.filter(([cmd]) => cmd === "whatsapp_send").map(([, a]) => a),
    [
      {
        chat: "5500000000009@s.whatsapp.net",
        text: "Chego às 18h, combinado.",
      },
    ],
  );
  // Abrir a conversa marca como lida (o mesmo comando do cartão pequeno), só pelo clique na linha.
  assert.equal(sent.filter(([cmd]) => cmd === "whatsapp_open").length, 0);
  page.find(".pn-row")[0].fire("click");
  assert.deepEqual(
    sent.filter(([cmd]) => cmd === "whatsapp_open").map(([, a]) => a),
    [{ chat: "5500000000009@s.whatsapp.net" }],
  );
  painel.setShown(false);
  assert.equal(sent.filter(([cmd]) => cmd === "whatsapp_close").length, 1);
});

test("a conversa aberta mostra a mensagem nova que chegou e o painel não redesenha com o campo de resposta focado", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const { WhatsApp } = await import("../src/core/whatsapp.ts");
  const before = WhatsApp.view;
  t.after(() => {
    WhatsApp.view = before;
  });
  WhatsApp.view = waView([waConv()]);
  fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  painel.sync();
  assert.ok(!page.textContent.includes("Pode ser 19h?"));
  const msg = (over) => ({
    id: "w2",
    chat: "c",
    sender: "s",
    senderName: "Carla Sintetica",
    text: "Pode ser 19h?",
    media: { kind: "none" },
    date: 1_700_000_100_000,
    fromMe: false,
    mentionsMe: false,
    ...over,
  });
  const withNew = (extra) => {
    const c = waConv();
    return waView([
      {
        ...c,
        messages: [...c.messages, ...extra],
        lastActivity: 1_700_000_100_000,
      },
    ]);
  };
  // Sem digitar: a mensagem nova aparece no sync.
  WhatsApp.view = withNew([msg()]);
  painel.sync();
  assert.ok(
    page.textContent.includes("Pode ser 19h?"),
    "mensagem nova na conversa aberta",
  );
  // Digitando: o sync não troca o campo (texto e foco ficam) e o redesenho vem no blur.
  const field = page.find("textarea")[0];
  field.focus();
  field.value = "Combinado";
  field.fire("input");
  WhatsApp.view = withNew([
    msg(),
    msg({
      id: "w3",
      text: "Resposta enviada",
      fromMe: true,
      date: 1_700_000_200_000,
    }),
  ]);
  painel.sync();
  assert.equal(page.find("textarea")[0], field, "o campo é o mesmo");
  assert.equal(field.value, "Combinado");
  assert.equal(document.activeElement, field);
  assert.ok(!page.textContent.includes("Resposta enviada"));
  field.fire("blur");
  assert.ok(
    page.textContent.includes("Resposta enviada"),
    "redesenha ao largar o campo",
  );
  assert.equal(
    page.find("textarea")[0].value,
    "Combinado",
    "o rascunho continua",
  );
});

test("um e-mail não lido da caixa tem Excluir em um clique com Restaurar e sai da lista", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const beforeMail = State.integrations["integration_mail"];
  t.after(() => {
    State.integrations["integration_mail"] = beforeMail;
  });
  State.integrations["integration_mail"] = {
    data: { unread: 1, messages: [unreadMail()] },
  };
  const sent = fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    mail: "semTriagem",
    body: { text: "Corpo.", attachments: [] },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("email");
  await flush();
  mailRow(page, "Davi Sintetico").fire("click");
  await flush();
  assert.match(page.textContent, /Davi Sintetico/);
  const del = button(page, "Excluir");
  assert.ok(del, "o e-mail da caixa tem Excluir");
  del.fire("click");
  await flush();
  assert.deepEqual(
    sent
      .filter(([cmd]) => cmd === "mail_act")
      .map(([, a]) => [a.kind, a.message.entryId]),
    [["delete", "e1"]],
  );
  assert.ok(!page.textContent.includes("Reunião sintética"), "saiu da lista");
  assert.match(page.textContent, /Movido para Excluídos\./);
  button(page, "Restaurar").fire("click");
  await flush();
  assert.ok(
    sent.some(([cmd, a]) => cmd === "mail_act" && a.kind === "undelete"),
  );
  assert.match(page.textContent, /Reunião sintética/);
  painel.setShown(false);
});

const SEM_CONTROLE =
  "MailCraft conectado só para leitura local (sem `--control 7991`): para salvar rascunhos ou alterar mensagens, inicie o MailCraft com `--control 7991`.";

test("Excluir com o MailCraft fechado oferece Abrir MailCraft, que abre minimizado", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const beforeMail = State.integrations["integration_mail"];
  t.after(() => {
    State.integrations["integration_mail"] = beforeMail;
  });
  State.integrations["integration_mail"] = {
    data: { unread: 1, messages: [unreadMail()] },
  };
  const sent = fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    mail: "semTriagem",
    body: { text: "Corpo.", attachments: [] },
    on: {
      mail_act: () => {
        throw new Error("MailCraft inacessível em 127.0.0.1:7991");
      },
      mail_open_mailcraft: () => "MailCraft aberto.",
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("email");
  await flush();
  mailRow(page, "Davi Sintetico").fire("click");
  await flush();
  button(page, "Excluir").fire("click");
  await flush();
  button(page, "Abrir MailCraft").fire("click");
  await flush();
  assert.deepEqual(
    sent.filter(([cmd]) => cmd === "mail_open_mailcraft").map(([, a]) => a),
    [{ minimizado: true }],
  );
  assert.match(page.textContent, /MailCraft aberto\. Tente de novo\./);
});

test("Excluir sem o canal de controle mostra o erro com Reiniciar MailCraft com controle; um clique reabre e a caixa recarrega", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const beforeMail = State.integrations["integration_mail"];
  t.after(() => {
    State.integrations["integration_mail"] = beforeMail;
  });
  State.integrations["integration_mail"] = {
    data: { unread: 1, messages: [unreadMail()] },
  };
  let restarts = 0;
  let release;
  let controlled = false;
  const sent = fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    mail: "semTriagem",
    body: { text: "Corpo.", attachments: [] },
    on: {
      mail_act: () => {
        if (!controlled) throw new Error(SEM_CONTROLE);
      },
      mail_restart_mailcraft: () => {
        restarts++;
        return new Promise((resolve) => {
          release = () => {
            controlled = true;
            resolve("MailCraft aberto com o canal de controle na porta 7991.");
          };
        });
      },
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("email");
  await flush();
  mailRow(page, "Davi Sintetico").fire("click");
  await flush();
  assert.equal(
    button(page, "Reiniciar MailCraft com controle"),
    undefined,
    "sem erro, sem botão",
  );
  button(page, "Excluir").fire("click");
  await flush();
  assert.match(page.textContent, /canal de controle local/i);
  const fix = button(page, "Reiniciar MailCraft com controle");
  assert.ok(fix, "o aviso traz o botão de reiniciar");
  assert.match(
    page.textContent,
    /Reunião sintética/,
    "a mensagem continua na lista",
  );
  fix.fire("click");
  fix.fire("click");
  await flush();
  assert.equal(restarts, 1, "um clique só");
  assert.equal(button(page, "Reiniciando…").disabled, true);
  release();
  await flush();
  assert.match(
    page.textContent,
    /MailCraft reaberto com controle\. Já dá para excluir\./,
  );
  assert.equal(button(page, "Reiniciar MailCraft com controle"), undefined);
  assert.ok(
    sent.filter(([cmd]) => cmd === "painel_board").length >= 2,
    "a caixa foi recarregada",
  );
  button(page, "Excluir").fire("click");
  await flush();
  assert.ok(!page.textContent.includes("Reunião sintética"), "agora exclui");
  painel.setShown(false);
});

test("Se reiniciar falhar, o texto do erro aparece e o botão volta", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const beforeMail = State.integrations["integration_mail"];
  t.after(() => {
    State.integrations["integration_mail"] = beforeMail;
  });
  State.integrations["integration_mail"] = {
    data: { unread: 1, messages: [unreadMail()] },
  };
  fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    mail: "semTriagem",
    body: { text: "Corpo.", attachments: [] },
    on: {
      mail_act: () => {
        throw new Error(SEM_CONTROLE);
      },
      mail_restart_mailcraft: () => {
        throw new Error("Não consegui fechar o MailCraft.");
      },
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("email");
  await flush();
  mailRow(page, "Davi Sintetico").fire("click");
  await flush();
  button(page, "Excluir").fire("click");
  await flush();
  button(page, "Reiniciar MailCraft com controle").fire("click");
  await flush();
  assert.match(page.textContent, /Não foi possível reiniciar o MailCraft\./);
  painel.setShown(false);
});

// ── A aba GitHub, as cotas e "Hoje nos agentes" (dados sintéticos) ──

const semanas = (n) =>
  Array.from({ length: n }, (_, w) =>
    Array.from({ length: 7 }, (_, d) => {
      const count = (w * 7 + d) % 5;
      return {
        date: `2026-12-${String(1 + w * 7 + d).padStart(2, "0")}`,
        count,
        level: Math.min(4, count),
        weekday: d,
      };
    }),
  );

const githubData = () => ({
  pulse: {
    login: "dona-sintetica",
    myPRs: [
      {
        id: "sint/app#12",
        title: "Ajusta o cadastro sintético",
        url: "https://github.com/sint/app/pull/12",
        repo: "sint/app",
        number: 12,
        isDraft: false,
        ci: "failure",
        review: "changesRequested",
        headSha: "abc",
      },
      {
        id: "sint/site#4",
        title: "Rascunho do site sintético",
        url: "https://github.com/sint/site/pull/4",
        repo: "sint/site",
        number: 4,
        isDraft: true,
        ci: "success",
        review: "pending",
        headSha: null,
      },
    ],
    toReview: [
      {
        id: "outra/lib#31",
        title: "Nova API sintética",
        url: "https://github.com/outra/lib/pull/31",
        repo: "outra/lib",
        number: 31,
        isDraft: false,
        ci: "pending",
        review: "approved",
        headSha: null,
      },
    ],
    mainCI: [
      {
        repo: "sint/app",
        url: "https://github.com/sint/app",
        branch: "main",
        ci: "failure",
        headSha: null,
      },
      {
        repo: "sint/site",
        url: "https://github.com/sint/site",
        branch: "main",
        ci: "success",
        headSha: null,
      },
    ],
    fetchedAt: 1,
  },
  totalRepos: 7,
  totalStars: 42,
  activity: { total: 120, weeks: semanas(3), fetchedAt: 1 },
});

const ghInfo = () => ({
  data: githubData(),
  error: null,
  loaded: true,
  configured: true,
});

const uso = () => ({
  day: "2026-12-11",
  totalTokens: 1_250_000,
  costUsd: 3.4,
  partial: false,
  pricesFrom: "2026-12-01",
  models: [
    {
      agent: "claude",
      model: "claude-sonnet-4-5-20250929",
      totalTokens: 900_000,
      costUsd: 2.6,
    },
    {
      agent: "codex",
      model: "gpt-5-codex",
      totalTokens: 350_000,
      costUsd: 0.8,
    },
  ],
});

const historico = (sourceAvailable = true) => ({
  sourceAvailable,
  partial: false,
  daily: [],
  projects: [],
  costUsd: null,
  sessions: [],
  history: sourceAvailable
    ? [
        {
          sessionId: "s-hist",
          date: "2026-12-11",
          project: "oficina-digital",
          agent: "Codex",
          state: "done",
          lastActiveAt: new Date(Date.now() - 3_600_000).toISOString(),
        },
      ]
    : [],
});

const boardComSessao = () => ({
  available: true,
  brain: "ok",
  cards: [
    card({
      id: "sessao-1",
      kind: "sessao",
      column: "afazer",
      title: "Codex · oficina-digital",
      summary: null,
      summaryParts: [],
    }),
  ],
});

test("a aba GitHub: seções com contagem, o detalhe do PR com Abrir no GitHub e Ver Actions, e os links só para github.com", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const sent = fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  State.integrations.integration_github = ghInfo();
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("github");
  await flush();
  const text = page.textContent;
  for (const secao of ["Meus PRs", "Para revisar", "CI do branch padrão"])
    assert.ok(text.includes(secao), secao);
  assert.match(text, /Ajusta o cadastro sintético/);
  assert.match(text, /app#12/);
  assert.match(text, /Mudanças pedidas/);
  assert.match(text, /Rascunho/);
  // A leitura do GitHub pede uma vez por abertura da aba, e a atividade aparece sem item escolhido.
  assert.deepEqual(
    sent.filter(([c]) => c === "github_refresh").map(([, a]) => a.section),
    ["pulse", "activity"],
  );
  assert.match(text, /Sua atividade/);
  assert.equal(page.find(".pn-grid-cell").length, 21, "3 semanas de 7 dias");
  // O PR com CI vermelho: o detalhe leva ao PR e às Actions do repositório.
  page
    .find("button")
    .find((b) => b.textContent.includes("Ajusta o cadastro sintético"))
    .fire("click");
  await flush();
  button(page, "Abrir no GitHub").fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([c, a]) =>
        c === "open_url" && a.url === "https://github.com/sint/app/pull/12",
    ),
  );
  button(page, "Ver Actions").fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([c, a]) =>
        c === "open_url" && a.url === "https://github.com/sint/app/actions",
    ),
  );
  painel.setShown(false);
});

test("a aba GitHub sem conexão mostra o cartão que leva a Ajustes, e nenhum campo de token", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const sent = fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("github");
  await flush();
  assert.match(page.textContent, /Conecte o GitHub para ver seus PRs e o CI/);
  assert.equal(page.find("input").length, 0, "nada de token na tela");
  button(page, "Conectar GitHub").fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([c, a]) => c === "open_settings_window" && a?.page === "integrations",
    ),
  );
  painel.setShown(false);
});

test("'Hoje nos agentes' sem sessão: tokens de hoje, sessões de hoje e as delegadas do quadro; as cotas vêm do OpenUsage", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const now = Date.now();
  // A semana renova na próxima segunda (o rótulo semanal é o dia da semana), qualquer que seja o dia do teste.
  let weekReset = now + 86_400_000;
  while (new Date(weekReset).getDay() !== 1) weekReset += 86_400_000;
  // O OpenUsage devolve a conta: 58 % livre na de 5 h (sem data de renovação) e 29 % livre na semanal.
  fakeRust({
    board: boardComSessao(),
    on: {
      usage_today: uso,
      agent_usage_read: () => historico(),
      openusage_cotas: () => ({
        estado: "ok",
        contas: [
          {
            provedor: "claude",
            instancia: "claudeAgent",
            janelas: [
              {
                janela: "session",
                livrePct: 58,
                atual: true,
                minutos: 1,
                renovaEm: null,
              },
              {
                janela: "weekly",
                livrePct: 29,
                atual: true,
                minutos: 1,
                renovaEm: new Date(weekReset).toISOString(),
              },
            ],
          },
        ],
      }),
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.select("agentes");
  await flush();
  // NB1: a aba Agentes abre no nanobot; "Hoje nos agentes" é clicado na lista lateral.
  page.find(".pn-agent-today")[0].fire("click");
  await flush();
  const text = page.textContent;
  assert.match(text, /Hoje nos agentes/);
  assert.match(text, /Tokens de hoje/);
  assert.match(text, /Claude Code/);
  assert.match(text, /900 mil tokens/);
  assert.match(text, /Sessões de hoje/);
  assert.match(text, /Codex · oficina-digital/);
  assert.match(text, /Sessões delegadas no quadro/);
  assert.match(text, /Codex · oficina-digital/);
  // Cotas do OpenUsage: o que sobra em cada janela, e a renovação que o roteador disse (a de 5 h não traz).
  assert.match(text, /Cotas/);
  assert.match(text, /58 % livre/);
  assert.match(text, /OpenUsage não informou a renovação/);
  assert.match(text, /29 % livre/);
  // O dia da semana depende do fuso de quem roda o teste (no CI, UTC): só a forma.
  assert.match(text, /29 % livreRenova (dom|seg|ter|qua|qui|sex|sáb)\./);
  painel.setShown(false);
});

test("sem fonte de histórico o bloco de sessões de hoje some, e sem OpenUsage a coluna diz que não respondeu, sem 0 %", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    on: { usage_today: uso, agent_usage_read: () => historico(false) },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.select("agentes");
  await flush();
  assert.match(page.textContent, /Hoje nos agentes/);
  assert.ok(
    !page.textContent.includes("Sessões de hoje"),
    "sem fonte, o bloco some",
  );
  // Sem resposta do OpenUsage a coluna diz o motivo; nunca uma barra de 0 %.
  assert.match(page.textContent, /O OpenUsage não respondeu/);
  assert.ok(!/% livre/.test(page.textContent), "sem dados, nenhuma barra");
  painel.setShown(false);
});

test("as seis abas: as setas passam pela GitHub, dão a volta até Meu dia e reabrir preserva a última aba", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.select("agentes");
  const tabs = () =>
    page.find("button").filter((b) => b.getAttribute("role") === "tab");
  tabs()[4].listeners.get("keydown")[0]({
    key: "ArrowRight",
    preventDefault() {},
  });
  assert.equal(painel.area(), "github");
  assert.equal(document.activeElement.textContent, "GitHub");
  tabs()[5].listeners.get("keydown")[0]({
    key: "ArrowRight",
    preventDefault() {},
  });
  assert.equal(painel.area(), "dia", "a seta dá a volta e cai em Meu dia");
  tabs()[0].listeners.get("keydown")[0]({
    key: "ArrowLeft",
    preventDefault() {},
  });
  assert.equal(painel.area(), "github");
  painel.setShown(false);
  painel.setShown(true);
  await flush();
  assert.equal(painel.area(), "github");
  painel.setShown(false);
});

test("a aba GitHub e o Hoje nos agentes não ligam timer nenhum: continua 1 com o painel à mostra", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({
    board: boardComSessao(),
    on: { usage_today: uso, agent_usage_read: () => historico() },
  });
  State.integrations.integration_github = ghInfo();
  const { painel } = mount();
  painel.setShown(true);
  await flush();
  for (const area of ["github", "agentes", "github", "whatsapp"]) {
    painel.select(area);
    await flush();
    assert.equal(painel.timers(), 1, area);
  }
  painel.setShown(false);
  assert.equal(painel.timers(), 0);
});

test("a parte pura da aba GitHub: a conexão, as seções, as propostas e o item escolhido", async (t) => {
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const aba = await import("../src/core/aba-github.ts");
  assert.equal(aba.githubConnection(undefined).kind, "connect");
  // Sem conta, conectar; com conta, carrega (a flag da integração na ilha não decide mais).
  assert.equal(
    aba.githubConnection({ configured: false, error: null, data: {} }).kind,
    "connect",
  );
  assert.equal(
    aba.githubConnection({ configured: true, error: null, data: {} }).kind,
    "loading",
  );
  assert.deepEqual(
    aba.githubConnection({
      configured: false,
      error: "O GitHub CLI não está logado.",
      data: {},
    }),
    { kind: "error", text: "O GitHub CLI não está logado." },
  );
  assert.deepEqual(
    aba.githubConnection({
      configured: true,
      error: "Token recusado.",
      data: {},
    }),
    { kind: "error", text: "Token recusado." },
  );
  const conn = aba.githubConnection(ghInfo());
  assert.equal(conn.kind, "ready");
  const sections = aba.githubSections(conn.pulse, []);
  assert.deepEqual(
    sections.map((s) => [s.id, s.items.length]),
    [
      ["myPRs", 2],
      ["toReview", 1],
      ["mainCI", 2],
    ],
  );
  const proposta = {
    id: "aj-9",
    ajudante: "revisor",
    acaoId: "comentar_pr",
    repo: "sint/app",
    numero: 12,
    titulo: "Revisão sintética",
    corpo: "x",
    diff: "",
    aviso: "",
    terminou: true,
    agente: "Claude Code",
    estado: "awaiting",
    criadoMs: 1,
    prazoMs: 2,
    recibo: null,
    podeAbrirPr: false,
  };
  const comProposta = aba.githubSections(conn.pulse, [proposta]);
  assert.equal(comProposta.at(-1).id, "proposals");
  assert.equal(
    aba.findGhItem(comProposta, "prop:aj-9").title,
    "Revisão de PR · sint/app #12",
  );
  assert.equal(aba.findGhItem(sections, "pr:nao-existe"), null);
  // Só https de github.com abre; qualquer outro host some.
  assert.equal(
    aba.prLink(conn.pulse.myPRs[0]),
    "https://github.com/sint/app/pull/12",
  );
  assert.equal(
    aba.prLink({ ...conn.pulse.myPRs[0], url: "https://exemplo.test/pull/1" }),
    null,
  );
});

test("a parte pura de Hoje nos agentes: o histórico recente e os tokens de hoje sem fonte", async () => {
  const hoje = await import("../src/core/aba-agentes-hoje.ts");
  const now = Date.now();
  // As sessões recentes: a mais nova primeiro, as sem hora no fim, no máximo 8.
  const sessions = Array.from({ length: 10 }, (_, i) => ({
    sessionId: `s${i}`,
    date: "2026-12-11",
    project: null,
    agent: "Codex",
    state: "done",
    lastActiveAt: i === 3 ? null : new Date(now - i * 60_000).toISOString(),
  }));
  const recent = hoje.recentSessions(sessions);
  assert.equal(recent.length, 8);
  assert.equal(recent[0].sessionId, "s0");
  assert.ok(
    !recent.some((s) => s.sessionId === "s3"),
    "sem hora, a sessão fica de fora quando passa do limite",
  );
  // Os tokens de hoje saem por agente, e sem contagem não há linhas.
  assert.deepEqual(hoje.tokensDeHoje(null), []);
  assert.deepEqual(
    hoje.tokensDeHoje(uso()).map((l) => l.name),
    ["Claude Code", "Codex"],
  );
});

// ── A ilha grande: a faixa Hoje, as conversas e os e-mails (dados sintéticos) ──

const { IlhaInfo } = await import("../src/core/ilha-info.ts");
const { WhatsApp: WaState } = await import("../src/core/whatsapp.ts");

/** Solta o que o teste da agenda deixou: os eventos, o clima e o timer do próximo limite do IlhaInfo. */
const hojeFinish = (t) =>
  t.after(() => {
    IlhaInfo.events = [];
    IlhaInfo.weatherOn = false;
    IlhaInfo.weather = null;
    IlhaInfo.schedule();
  });

test("a faixa Hoje: o próximo compromisso com Entrar, o clima e três contadores que levam à aba; zerado, apagado", async (t) => {
  finish(t);
  hojeFinish(t);
  setLanguage("pt-BR");
  const beforeWa = WaState.view;
  const beforeMail = State.integrations["integration_mail"];
  t.after(() => {
    WaState.view = beforeWa;
    State.integrations["integration_mail"] = beforeMail;
  });
  WaState.view = waView([]);
  State.integrations["integration_mail"] = {
    data: { unread: 1, messages: [unreadMail()] },
  };
  const now = Date.now();
  const link = "https://meet.sintetico.test/reuniao";
  IlhaInfo.events = [
    {
      id: "ev1",
      source: "google",
      title: "Revisão sintética",
      startMs: now + 25 * 60e3,
      endMs: now + 55 * 60e3,
      allDay: false,
      tz: null,
      link,
    },
  ];
  IlhaInfo.weatherOn = true;
  IlhaInfo.weather = {
    city: "Sintética",
    unit: "c",
    temperature: 24,
    code: 1,
    isDay: true,
    label: "Nublado",
    icon: "nublado",
    rainAtMs: null,
    fetchedMs: now,
  };
  const sent = fakeRust({
    board: { available: true, brain: "ok", cards: [card()] },
    mail: "ok",
    messages: { messages: [], more: "" },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  const text = page.textContent;
  assert.match(text, /Revisão sintética/);
  assert.match(text, /Em 2[45] min/);
  assert.match(text, /24°/);
  assert.ok(button(page, "Entrar"), "o compromisso com link tem Entrar");
  // Os contadores moram nas abas: conversas esperando (o cartão aberto) e e-mails não lidos; zerado, some.
  const tabs = page.find(".pn-tab");
  const badge = (i) => tabs[i].find(".pn-tab-badge")[0]?.textContent ?? null;
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map(badge),
    [null, null, "1", "1", null, null],
    "Meu dia, Quadro, Conversas, E-mails, Agentes, GitHub",
  );
  assert.equal(
    page.find(".pn-counter").length,
    0,
    "não há mais a fileira de contadores",
  );
  assert.equal(tabs[2].getAttribute("aria-label"), null);
  assert.equal(
    tabs[2].find(".pn-tab-badge")[0]?.getAttribute("aria-hidden"),
    "true",
  );
  const waDescId = tabs[2].getAttribute("aria-describedby");
  assert.ok(waDescId, "o leitor de tela ouve o contador com a aba");
  assert.match(
    page.querySelector(`#${waDescId}`)?.textContent ?? "",
    /^1 /,
    "o leitor de tela ouve o contador com a aba",
  );
  // Clicar na aba com o contador leva à aba E-mails.
  tabs[3].fire("click");
  assert.equal(painel.area(), "email");
  // Entrar abre o link pelo caminho da agenda (nada é aberto sem o clique).
  painel.select("whatsapp");
  await flush();
  button(page, "Entrar").fire("click");
  await flush();
  assert.ok(
    sent.some(([cmd, args]) => cmd === "agenda_join" && args?.url === link),
    "Entrar manda o link da reunião",
  );
  // A dica de fechar continua no topo, em uma linha só.
  assert.match(page.textContent, /Esc ou clique no personagem para fechar/);
  painel.setShown(false);
});

test("Conversas: Esperando você e Recentes, o Rascunho pronto e o cabeçalho com a última mensagem; a busca fica à vista", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const beforeWa = WaState.view;
  t.after(() => {
    WaState.view = beforeWa;
  });
  WaState.view = waView([
    waConv(),
    waConv({ id: "lida", name: "Lida Sintetica", unread: 0 }),
  ]);
  const day = 1_700_000_000_000;
  fakeRust({
    board: { available: true, brain: "ok", cards: [card()] },
    messages: {
      messages: [
        {
          id: "m1",
          fromMe: false,
          from: "Ana Sintetica",
          text: "Pode mandar o contrato?",
          ts: day,
        },
        {
          id: "m2",
          fromMe: true,
          from: "",
          text: "Mando até sexta.",
          ts: day + 25 * 3_600e3,
        },
      ],
      more: "",
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  const text = page.textContent;
  const waiting = text.indexOf("Esperando você");
  const recents = text.indexOf("Recentes");
  assert.ok(
    waiting >= 0 && recents > waiting,
    "Esperando você vem antes de Recentes",
  );
  assert.match(
    text,
    /Rascunho pronto/,
    "o cartão com resposta pronta traz a etiqueta",
  );
  assert.match(text, /Lida Sintetica/);
  assert.match(
    text,
    /Última mensagem às \d{2}:\d{2}/,
    "o cabeçalho da conversa aberta leva a hora da última mensagem",
  );
  assert.ok(
    page.find(".pn-avatar").length >= 2,
    "cada conversa tem o avatar com as iniciais",
  );
  assert.equal(
    page.find(".pn-daysep").length,
    2,
    "a conversa separa as mensagens por dia",
  );
  // A busca fica sempre à vista, mesmo com a lista do cartão só.
  assert.ok(page.find(".pn-search").length === 1, "a busca do topo da lista");
  painel.setShown(false);
});

test("Conversas: contador da aba bate com Esperando você e separa afazer/esperando em Em andamento, com Rascunho pronto em linha própria", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({
    board: {
      available: true,
      brain: "ok",
      cards: [
        card({
          id: "c1",
          column: "precisa",
          title: "Lia Sintetica",
          summary: "A sala já está reservada para hoje.",
          draft: "Posso levar os materiais.",
        }),
        card({
          id: "c2",
          column: "precisa",
          title: "Caio Sintetico",
          summary: "Te envio o orçamento hoje.",
          draft: null,
        }),
        card({
          id: "c3",
          column: "afazer",
          title: "Nina Sintetica",
          summary: "Conferir lista de convidados.",
          draft: null,
        }),
        card({
          id: "c4",
          column: "esperando",
          title: "Grupo da oficina",
          group: true,
          summary: "Esperando confirmação do horário.",
          draft: null,
        }),
      ],
    },
    messages: { messages: [], more: "" },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  const waTab = page
    .find("button")
    .find(
      (b) =>
        b.getAttribute("role") === "tab" && b.textContent.includes("Conversas"),
    );
  const badgeText = waTab.find(".pn-tab-badge")[0].textContent;
  const sections = page.find(".pn-group").map((s) => s.textContent);
  assert.equal(badgeText, "2", "contador da aba conta só cartões em precisa");
  assert.deepEqual(
    sections,
    ["Esperando você2", "Em andamento2"],
    "Esperando você bate com a aba e afazer/esperando ficam em Em andamento",
  );
  const rows = page.find(".pn-chat");
  const liaRow = rows.find((r) => r.textContent.includes("Lia Sintetica"));
  assert.equal(
    liaRow.find(".pn-chat-bottom")[0].find(".pn-tag").length,
    0,
    "Rascunho pronto não divide a linha com o resumo",
  );
  assert.equal(
    liaRow.find(".pn-chat-meta")[0].find(".pn-tag").length,
    1,
    "Rascunho pronto fica em .pn-chat-meta abaixo do resumo",
  );
  painel.setShown(false);
});

test("Conversas: sem cartões em precisa, oculta Esperando você e mostra só Em andamento", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({
    board: {
      available: true,
      brain: "ok",
      cards: [
        card({
          id: "c3",
          column: "afazer",
          title: "Nina Sintetica",
          summary: "Conferir lista.",
          draft: null,
        }),
        card({
          id: "c4",
          column: "esperando",
          title: "Grupo da oficina",
          group: true,
          summary: "Esperando confirmação.",
          draft: null,
        }),
      ],
    },
    messages: { messages: [], more: "" },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  const sections = page.find(".pn-group").map((s) => s.textContent);
  assert.deepEqual(
    sections,
    ["Em andamento2"],
    "não desenha seção Esperando você vazia",
  );
  assert.match(page.textContent, /Nina Sintetica/);
  assert.match(page.textContent, /Grupo da oficina/);
  painel.setShown(false);
});

test("E-mails: Rascunhos prontos, grupos por dia, filtros e a Caixa de entrada sem e-mail escolhido", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const beforeMail = State.integrations["integration_mail"];
  t.after(() => {
    State.integrations["integration_mail"] = beforeMail;
  });
  const now = Date.now();
  const at = (days) => now - days * 864e5;
  // Sempre de hoje, mesmo logo depois da meia-noite (o CI roda em UTC).
  const meiaNoite = new Date(now).setHours(0, 0, 0, 0);
  const hoje = now - Math.min(3600e3, (now - meiaNoite) / 2);
  State.integrations["integration_mail"] = {
    data: {
      unread: 4,
      messages: [
        unreadMail({
          senderName: "Hoje Sintetico",
          subject: "De hoje",
          date: hoje,
        }),
        unreadMail({
          senderName: "Ontem Sintetico",
          subject: "De ontem",
          date: at(1),
        }),
        unreadMail({
          senderName: "Semana Sintetica",
          subject: "Desta semana",
          date: at(3),
        }),
        unreadMail({
          senderName: "Antigo Sintetico",
          subject: "Mais antigo",
          date: at(30),
        }),
      ],
    },
  };
  const draft = mailCard({
    draft: "Respondo amanhã.",
    draftExpiresAt: now + 3600e3,
  });
  fakeRust({
    board: { available: true, brain: "ok", mailPersonal: true, cards: [draft] },
    mail: "ok",
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("email");
  await flush();
  // Sem e-mail escolhido: a Caixa de entrada, com as não lidas e os dois botões.
  let text = page.textContent;
  assert.match(text, /Caixa de entrada/);
  assert.match(text, /Não lidas: 4/);
  assert.ok(button(page, "Resumir caixa") && button(page, "Fazer triagem"));
  // Os grupos: Rascunhos prontos antes, depois Hoje, Ontem, Esta semana e Mais antigos.
  // Só os grupos da lista (o "Quem mais escreveu" é do painel da Caixa, do lado direito).
  const groups = page
    .find(".pn-rows")[0]
    .find(".pn-group")
    .map((g) => g.find("h3")[0].textContent);
  assert.deepEqual(groups, [
    "Rascunhos prontos",
    "Hoje",
    "Ontem",
    "Esta semana",
    "Mais antigos",
  ]);
  // O filtro Não lidas mostra só o que a caixa não leu (sem rascunhos, que são do quadro).
  const chips = page.find(".pn-mail-filters")[0].find("button");
  assert.deepEqual(
    chips.map((c) => c.textContent),
    ["Todas", "Não lidas"],
  );
  chips[1].fire("click");
  await flush();
  text = page.textContent;
  // A lista não tem a seção de rascunhos (o link "Rascunhos prontos" do painel é outra coisa).
  assert.ok(
    !page.find(".pn-rows")[0].textContent.includes("Rascunhos prontos"),
    "sem rascunhos quando só se veem as não lidas",
  );
  assert.equal(page.find(".pn-mail").length, 4);
  // Escolher um e-mail troca a Caixa de entrada pelo e-mail.
  mailRow(page, "Ontem Sintetico").fire("click");
  await flush();
  assert.match(page.textContent, /De ontem/);
  assert.ok(!page.textContent.includes("Não lidas: 4"));
  painel.setShown(false);
});

test("a parte pura das listas: grupos de e-mail por dia, filtros, contadores da faixa Hoje e rótulos", async () => {
  setLanguage("pt-BR");
  const now = new Date(2026, 11, 11, 10).getTime();
  const ago = (days) => now - days * 864e5;
  assert.equal(core.mailGroup(now, now), "hoje");
  assert.equal(core.mailGroup(ago(1), now), "ontem");
  assert.equal(core.mailGroup(ago(3), now), "semana");
  assert.equal(core.mailGroup(ago(9), now), "antigas");
  assert.deepEqual(
    core
      .groupMails(
        [{ at: ago(9) }, { at: now }, { at: ago(1) }],
        (x) => x.at,
        now,
      )
      .map((g) => g.id),
    ["hoje", "ontem", "antigas"],
  );
  assert.equal(core.mailGroupLabel("semana"), "Esta semana");
  assert.equal(core.mailGroupLabel("antigas"), "Mais antigos");
  assert.equal(core.keepMail("todas", false, null), true);
  assert.equal(core.keepMail("naoLidas", false, null), false);
  assert.equal(core.keepMail("importantes", true, "importante"), true);
  assert.equal(core.keepMail("revisar", true, "importante"), false);
  assert.deepEqual(core.hojeCounts(2, 1, 3, 0), {
    conversas: 3,
    emails: 3,
    agentes: 0,
    tarefas: 0,
  });
  assert.deepEqual(core.hojeCounts(0, 0, 0, 0, 2).tarefas, 2);
  assert.deepEqual(
    core
      .groupByDayAt(
        [{ t: ago(1) }, { t: now - 60e3 }, { t: now }],
        (x) => x.t,
        now,
      )
      .map((g) => g.items.length),
    [1, 2],
  );
});

test("a faixa Hoje, as conversas e os e-mails não ligam timer nenhum: continua 1 com o painel à mostra", async (t) => {
  finish(t);
  hojeFinish(t);
  setLanguage("pt-BR");
  const beforeWa = WaState.view;
  t.after(() => {
    WaState.view = beforeWa;
  });
  WaState.view = waView([waConv()]);
  IlhaInfo.events = [
    {
      id: "ev2",
      source: "google",
      title: "Sem link",
      startMs: Date.now() + 40 * 60e3,
      endMs: Date.now() + 70 * 60e3,
      allDay: false,
      tz: null,
    },
  ];
  fakeRust({
    board: { available: true, brain: "ok", cards: [card()] },
    mail: "ok",
    messages: { messages: [], more: "" },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  assert.equal(painel.timers(), 1);
  painel.select("email");
  await flush();
  painel.select("github");
  painel.select("agentes");
  assert.equal(painel.timers(), 1);
  assert.ok(!button(page, "Entrar"), "sem link, sem Entrar");
  painel.setShown(false);
  assert.equal(painel.timers(), 0);
});

test("sem WhatsApp e sem conversa, o lado direito diz o estado da ligação e leva aos ajustes", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const beforeWa = WaState.view;
  t.after(() => {
    WaState.view = beforeWa;
  });
  WaState.view = waView([]);
  fakeRust({ board: { available: false, brain: "ok", cards: [] } });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  assert.match(
    page.textContent,
    /Ligue “Ler meu WhatsApp pessoal”|Turn on|Ler meu WhatsApp/,
  );
  assert.ok(
    button(page, "Abrir ajustes do WhatsApp"),
    "o botão leva aos ajustes",
  );
  painel.setShown(false);
});

// ── Meu dia: a aba da agenda, das pendências do quadro e das tarefas (aba-dia.ts) ──

const diaCore = await import("../src/core/aba-dia.ts");
const tasksCore = await import("../src/core/tasks.ts");
const { DEFAULT_SHORTCUT_SETTINGS, formatLocalDate, todayIsoLocal } = tasksCore;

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
  version: 1,
  deleted_at: null,
  ...over,
});

const proposta = (over = {}) => ({
  id: "p-sintetica",
  title: "Mandar o orçamento",
  date_state: "explicit",
  due_date: formatLocalDate(new Date(Date.now() + 864e5)),
  date_phrase: "amanhã",
  time_state: "explicit",
  due_time: "14:30",
  time_phrase: "às 14h30",
  priority: "normal",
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

test("Meu dia, a parte pura: agenda de hoje com o destaque, pendências do quadro e tarefas de hoje e atrasadas", () => {
  const now = new Date(2026, 11, 11, 10).getTime();
  const at = (h, m, day = 11) => new Date(2026, 11, day, h, m).getTime();
  const ev = (id, title, startMs, endMs, over = {}) => ({
    id,
    source: "google",
    title,
    startMs,
    endMs,
    allDay: false,
    tz: null,
    ...over,
  });
  const events = [
    ev("cafe", "Café sintético", at(8, 0), at(8, 30)),
    ev("revisao", "Revisão sintética", at(9, 50), at(10, 20), {
      link: "https://meet.sintetico.test/x",
    }),
    ev("almoco", "Almoço sintético", at(12, 30), at(13, 30)),
    ev("outro", "Outro dia", at(9, 0, 12), at(10, 0, 12)),
  ];
  const agenda = diaCore.agendaHoje(events, now);
  assert.deepEqual(
    agenda.lista.map((e) => e.id),
    ["cafe", "revisao", "almoco"],
  );
  assert.equal(
    agenda.destaque.id,
    "revisao",
    "o que está em andamento fica destacado",
  );
  assert.equal(
    diaCore.agendaHoje(events, at(14, 0)).destaque,
    null,
    "depois do último, nada fica destacado",
  );

  const board = {
    available: true,
    brain: "ok",
    cards: [
      card({
        id: "pr1",
        kind: "promessa",
        column: "afazer",
        title: "Enviar a proposta",
        summary: "Prometeu até sexta.",
      }),
      card({
        id: "tk1",
        kind: "tarefa",
        column: "esperando",
        title: "Revisar a pauta",
        summary: null,
      }),
      card({ id: "tk2", kind: "tarefa", column: "feito", title: "Já feito" }),
      card({
        id: "cv1",
        kind: "conversa",
        column: "precisa",
        title: "Conversa de Ana",
      }),
    ],
  };
  assert.deepEqual(
    diaCore.pendencias(board).map((c) => c.id),
    ["pr1", "tk1"],
  );
  assert.match(
    diaCore.linhaDaPendencia(diaCore.pendencias(board)[0]).sub,
    /Prometeu até sexta\./,
  );
  assert.deepEqual(diaCore.pendencias(null), []);

  const today = "2026-12-11";
  const items = [
    tarefa({ id: "atrasada", text: "Atrasada", due_date: "2026-12-09" }),
    tarefa({ id: "hoje", text: "De hoje", due_date: today, due_time: "14:00" }),
    tarefa({ id: "depois", text: "Futura", due_date: "2026-12-20" }),
    tarefa({ id: "sem-data", text: "Sem data" }),
    tarefa({ id: "feita", text: "Feita", due_date: today, done: true }),
  ];
  const grupos = diaCore.tarefasDeHoje(items, today);
  assert.deepEqual(
    grupos.atrasadas.map((x) => x.id),
    ["atrasada"],
  );
  assert.deepEqual(
    grupos.hoje.map((x) => x.id),
    ["hoje"],
  );
  assert.equal(diaCore.contadorTarefas(items, today), 2);
  assert.equal(diaCore.contadorTarefas(null, today), 0);
  assert.match(
    diaCore.linhaDaTarefa(items[1], now).sub,
    /Hoje · 14:00 · aviso 20m$/,
  );
  assert.doesNotMatch(diaCore.linhaDaTarefa(items[1], now).sub, /Normal/);
  assert.match(
    diaCore.linhaDaTarefa({ ...items[1], priority: "high" }, now).sub,
    /Hoje · 14:00 · aviso 20m · Alta/,
  );
});

test("Nova tarefa, a parte pura: a entrada leva só a data e a hora explícitas, e a ambígua não monta entrada com data", () => {
  const p = proposta({
    title: "  Mandar o orçamento  ",
    due_date: "2026-12-12",
    due_time: "14:30",
    priority: "high",
  });
  assert.deepEqual(diaCore.entradaDaProposta(p, null), {
    text: "Mandar o orçamento",
    due_date: "2026-12-12",
    due_time: "14:30",
    alert_minutes: 20,
    priority: "high",
    recurrence: null,
  });
  assert.equal(
    diaCore.entradaDaProposta(p, {
      ...DEFAULT_SHORTCUT_SETTINGS,
      default_alert_minutes: 5,
    }).alert_minutes,
    5,
  );
  // Sem data explícita a hora também não entra (o editor da ilha faz igual).
  const semData = diaCore.entradaDaProposta(
    { ...p, date_state: "unspecified", due_date: null },
    null,
  );
  assert.equal(semData.due_date, null);
  assert.equal(semData.due_time, null);
  const ambigua = { ...p, date_state: "ambiguous" };
  assert.equal(diaCore.propostaAmbigua(ambigua), true);
  assert.equal(diaCore.entradaDaProposta(ambigua, null).due_date, null);
  assert.equal(diaCore.propostaAmbigua(p), false);
  assert.match(diaCore.prazoDaProposta(p, Date.now()), /14:30/);
});

test("Meu dia: agenda, pendências e tarefas de hoje; Concluir com Desfazer, Adiar 1 h e Pergunte ao Lumen; nenhum timer novo", async (t) => {
  finish(t);
  hojeFinish(t);
  setLanguage("pt-BR");
  const { loaded, sources } = IlhaInfo;
  t.after(() => {
    IlhaInfo.loaded = loaded;
    IlhaInfo.sources = sources;
  });
  const now = Date.now();
  const hoje = todayIsoLocal();
  const ontem = formatLocalDate(new Date(now - 864e5));
  // Nos 10 primeiros minutos do dia (UTC no CI) o "-10 min" caía em ontem e a agenda de hoje ficava
  // sem o evento: o início não sai do dia de hoje.
  const inicioDoDia = new Date(now).setHours(0, 0, 0, 0);
  IlhaInfo.loaded = true;
  IlhaInfo.sources = [{ id: "google", label: "Agenda sintética", state: "ok" }];
  IlhaInfo.events = [
    {
      id: "ev1",
      source: "google",
      title: "Revisão sintética",
      startMs: Math.max(now - 10 * 60e3, inicioDoDia),
      endMs: now + 20 * 60e3,
      allDay: false,
      tz: null,
      link: "https://meet.sintetico.test/dia",
    },
  ];
  const sent = fakeRust({
    board: {
      available: true,
      brain: "ok",
      cards: [
        card({
          id: "pr1",
          kind: "promessa",
          column: "afazer",
          title: "Enviar a proposta",
        }),
      ],
    },
    messages: { messages: [], more: "" },
    on: {
      tasks_state: () =>
        snapshot([
          tarefa({ id: "t-ontem", text: "Pagar a conta", due_date: ontem }),
          tarefa({
            id: "t-hoje",
            text: "Ligar para a loja",
            due_date: hoje,
            due_time: "16:00",
          }),
          tarefa({ id: "t-depois", text: "Futura", due_date: "2099-01-01" }),
        ]),
      tasks_toggle_done: (a) => tarefa({ id: a.id, done: a.done }),
      tasks_snooze: (a) => tarefa({ id: a.id }),
    },
  });
  const { painel, page, calls } = mount();
  painel.setShown(true);
  await flush();
  const leituras = () => sent.filter(([c]) => c === "tasks_state").length;
  assert.equal(leituras(), 1, "as tarefas são lidas ao abrir o painel");
  painel.select("dia");
  await flush();
  assert.equal(painel.area(), "dia");
  assert.equal(painel.timers(), 1, "a aba Meu dia não liga timer nenhum");
  const diaText = page.textContent;
  assert.match(diaText, /Revisão sintética/);
  assert.ok(button(page, "Entrar"), "o compromisso em andamento tem Entrar");
  assert.doesNotMatch(
    diaText,
    /Pagar a conta/,
    "tarefas não aparecem mais em Meu dia",
  );
  assert.match(diaText, /Enviar a proposta/);
  assert.equal(
    page.find(".pn-tab")[0].find(".pn-tab-badge")[0].textContent,
    "2",
    "o contador da aba Meu dia leva as atrasadas e as de hoje",
  );
  // As tarefas vivem na aba Quadro:
  painel.select("quadro");
  await flush();
  const qText = page.textContent;
  assert.match(qText, /Pagar a conta/);
  assert.match(qText, /Ligar para a loja/);
  assert.match(qText, /Futura/);
  // Concluir: a tarefa de hoje sai, o aviso traz Desfazer, e Desfazer manda de volta (toggleDone duas vezes).
  const concluir = page.find(".pn-check");
  assert.equal(concluir.length, 3);
  assert.deepEqual(
    concluir.map((b) => b.getAttribute("aria-label")),
    [
      "Concluir: Pagar a conta",
      "Concluir: Ligar para a loja",
      "Concluir: Futura",
    ],
  );
  concluir[1].fire("click");
  await flush();
  assert.deepEqual(
    sent.filter(([c]) => c === "tasks_toggle_done").map(([, a]) => a),
    [{ id: "t-hoje", done: true }],
  );
  assert.match(page.textContent, /Tarefa concluída/);
  button(page, "Desfazer").fire("click");
  await flush();
  assert.deepEqual(
    sent.filter(([c]) => c === "tasks_toggle_done").map(([, a]) => a),
    [
      { id: "t-hoje", done: true },
      { id: "t-hoje", done: false },
    ],
  );
  assert.match(page.textContent, /Tarefa reaberta/);
  assert.equal(
    leituras(),
    3,
    "depois de concluir e de desfazer, lê de novo; sem timer",
  );
  // Adiar 1 h manda o minuto certo.
  page
    .find("button")
    .filter((b) => b.textContent === "Adiar 1 h")[0]
    .fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([c, a]) =>
        c === "tasks_snooze" && a.id === "t-ontem" && a.minutes === 60,
    ),
    "Adiar 1 h chama snooze com 60 minutos",
  );
  // Pergunte ao Lumen: o chat abre dentro do painel, sem encolher a ilha.
  button(page, "Pergunte ao Lumen").fire("click");
  assert.equal(calls.chat, 0, "a ilha não encolhe");
  assert.ok(
    page.find(".pn-chat-drawer")[0].classList.contains("on"),
    "o chat abre por cima do corpo",
  );
  // Ver todas leva à página Tarefas do Hub.
  button(page, "Ver todas").fire("click");
  await flush();
  assert.ok(
    sent.some(([c, a]) => c === "open_settings_window" && a?.page === "tasks"),
  );
  assert.equal(
    painel.timers(),
    1,
    "continua um timer só com o painel à mostra",
  );
  painel.setShown(false);
  assert.equal(painel.timers(), 0);
});

test("Nova tarefa: Propor só propõe; Confirmar tarefa grava; a data ambígua abre o editor inline sem sair do painel; falha do modelo aparece em palavras", async (t) => {
  finish(t);
  hojeFinish(t);
  setLanguage("pt-BR");
  let next = proposta();
  const sent = fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    on: {
      tasks_state: () => snapshot([]),
      tasks_propose_from_text: (a) =>
        a.text.startsWith("falha")
          ? Promise.reject(new Error("Sem modelo de IA ligado."))
          : next,
      tasks_confirm_proposal: (a) => tarefa({ id: "nova", text: a.input.text }),
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.select("quadro");
  await flush();
  const typeAndPropose = async (text) => {
    const field = page.find(".pn-q-task-input")[0];
    field.value = text;
    field.fire("input");
    button(page, "Propor").fire("click");
    await flush();
  };
  // Primeiro clique: só propõe. Nada é gravado, e o cartão traz Confirmar tarefa (distinto de Propor).
  await typeAndPropose("Mandar o orçamento amanhã às 14h30");
  assert.ok(
    sent.some(
      ([c, a]) =>
        c === "tasks_propose_from_text" &&
        a.text === "Mandar o orçamento amanhã às 14h30",
    ),
  );
  assert.ok(
    !sent.some(([c]) => c === "tasks_confirm_proposal"),
    "a proposta não grava sozinha",
  );
  assert.match(page.textContent, /Mandar o orçamento/);
  assert.ok(button(page, "Propor"), "campo mantém Propor");
  assert.ok(button(page, "Confirmar tarefa"), "cartão usa Confirmar tarefa");
  assert.ok(button(page, "Editar"), "cartão permite editar inline");
  // Segundo clique, no cartão: aí sim grava, com a data e a hora que vieram explícitas.
  button(page, "Confirmar tarefa").fire("click");
  await flush();
  const gravado = sent.find(([c]) => c === "tasks_confirm_proposal");
  assert.deepEqual(gravado[1].input, {
    text: "Mandar o orçamento",
    due_date: next.due_date,
    due_time: "14:30",
    alert_minutes: 20,
    priority: "normal",
    recurrence: null,
  });
  assert.match(page.textContent, /Tarefa criada/);

  // Data e hora ambíguas: abre o editor inline com Confirmar tarefa desativado até escolha explícita, sem abrir o Hub.
  next = proposta({
    title: "Ligar para Alex",
    date_state: "ambiguous",
    due_date: null,
    date_phrase: "amanhã",
    time_state: "ambiguous",
    due_time: null,
    time_phrase: "de manhã",
  });
  await typeAndPropose("Ligar para Alex amanhã de manhã");
  assert.equal(
    sent.filter(([c]) => c === "tasks_confirm_proposal").length,
    1,
    "a ambígua não grava sozinha",
  );
  assert.ok(
    page.find(".pn-dia-prop-editor").length === 1,
    "renderiza o editor inline de proposta",
  );
  assert.equal(
    button(page, "Confirmar tarefa").disabled,
    true,
    "Confirmar tarefa fica desativado até escolha explícita de data e hora",
  );
  const banner = page.find(".task-ambiguous-banner")[0];
  assert.ok(banner, "exibe o aviso de ambiguidade");
  assert.match(banner.textContent, /amanhã/);
  assert.match(banner.textContent, /de manhã/);
  const datePicker = page
    .find("input")
    .find((i) => i.getAttribute("type") === "date");
  const timePicker = page
    .find("input")
    .find((i) => i.getAttribute("type") === "time");
  assert.ok(datePicker && timePicker, "exibe seletores nativos de data e hora");
  assert.equal(
    datePicker.value ?? datePicker.getAttribute("value") ?? "",
    "",
    "data ambígua começa vazia",
  );
  assert.equal(
    timePicker.value ?? timePicker.getAttribute("value") ?? "",
    "",
    "hora ambígua começa vazia",
  );
  // Usuário escolhe chips Amanhã + 9h e confirma inline.
  page
    .find(".task-chip")
    .find((b) => b.textContent === "Amanhã")
    .fire("click");
  page
    .find(".task-chip")
    .find((b) => b.textContent === "9h")
    .fire("click");
  assert.ok(button(page, "Descartar"), "editor traz Descartar");
  const leiturasAntes = sent.filter(([c]) => c === "tasks_state").length;
  button(page, "Confirmar tarefa").fire("click");
  await flush();
  const confirms = sent.filter(([c]) => c === "tasks_confirm_proposal");
  assert.equal(confirms.length, 2, "confirma inline via confirmProposal");
  assert.equal(confirms[1][1].input.text, "Ligar para Alex");
  assert.equal(confirms[1][1].input.due_time, "09:00");
  assert.ok(confirms[1][1].input.due_date, "data escolhida pelo chip");
  assert.equal(
    sent.filter(([c]) => c === "tasks_state").length,
    leiturasAntes + 1,
    "recarrega as tarefas após confirmar inline",
  );
  assert.ok(
    !sent.some(([c, a]) => c === "open_settings_window" && a?.page === "tasks"),
    "nunca abre a janela Tarefas do Hub",
  );

  // Proposta clara pode ser editada inline clicando em Editar.
  next = proposta({ title: "Revisar relatório" });
  await typeAndPropose("Revisar relatório amanhã às 14h30");
  button(page, "Editar").fire("click");
  await flush();
  assert.equal(
    page.find(".pn-dia-prop-editor").length,
    1,
    "Editar abre createProposalEditor inline",
  );
  button(page, "Descartar").fire("click");
  await flush();
  assert.equal(page.find(".pn-dia-prop-editor").length, 0);

  // Em inglês, os rótulos são Propose e Confirm task.
  setLanguage("en");
  painel.select("quadro");
  await flush();
  next = proposta({ title: "Send invoice" });
  const fieldEn = page.find(".pn-q-task-input")[0];
  fieldEn.value = "Send invoice tomorrow at 14:30";
  fieldEn.fire("input");
  button(page, "Propose").fire("click");
  await flush();
  assert.ok(button(page, "Propose"), "campo usa Propose em inglês");
  assert.ok(button(page, "Confirm task"), "cartão usa Confirm task em inglês");
  setLanguage("pt-BR");
  painel.select("quadro");
  await flush();

  // O modelo que falha: a falha aparece em palavras e nada é gravado.
  await typeAndPropose("falha de teste");
  assert.match(
    page.textContent,
    /Não foi possível concluir a ação no painel\..*Configurações/i,
  );
  assert.equal(sent.filter(([c]) => c === "tasks_confirm_proposal").length, 2);
  painel.setShown(false);
});

// ── Criar tarefa, Quem mais escreveu, o chip de hora, Copiar link e o vigia do CI (Meu dia e as outras abas) ──

const diaCore2 = await import("../src/core/aba-dia.ts");

test("a parte pura das tarefas a partir de conversas e e-mails: remetentes (até 5, mais frequente primeiro), texto da conversa e do e-mail", () => {
  const nomes = [
    "Ana",
    "Bia",
    "Ana",
    "Caio",
    "Bia",
    "Ana",
    "Dani",
    "Eva",
    "Fabi",
    "Gil",
  ];
  assert.deepEqual(diaCore2.remetentesMais(nomes), [
    { name: "Ana", count: 3 },
    { name: "Bia", count: 2 },
    { name: "Caio", count: 1 },
    { name: "Dani", count: 1 },
    { name: "Eva", count: 1 },
  ]);
  assert.equal(diaCore2.remetentesMais([]).length, 0);
  // Empate de contagem: vai pelo nome.
  assert.deepEqual(diaCore2.remetentesMais(["Zoe", "Ana"], 1), [
    { name: "Ana", count: 1 },
  ]);
  // A conversa: a última mensagem que chegou (não a que o dono mandou), sem texto vazio.
  const msgs = [
    { fromMe: false, text: "Quer o contrato até sexta?" },
    { fromMe: true, text: "Vejo isso" },
    { fromMe: false, text: "  " },
  ];
  assert.equal(
    diaCore2.textoDaConversa("Ana Sintetica", msgs),
    "Ana Sintetica: Quer o contrato até sexta?",
  );
  assert.equal(diaCore2.textoDaConversa("Ana Sintetica", []), "Ana Sintetica");
  // O e-mail: assunto e remetente, e o começo do corpo (200 caracteres no máximo).
  assert.equal(
    diaCore2.textoDoEmail("Orçamento", "Bruno", null),
    "Orçamento (de Bruno)",
  );
  assert.equal(
    diaCore2.textoDoEmail("Orçamento", "Bruno", "  Corpo curto.  "),
    "Orçamento (de Bruno): Corpo curto.",
  );
  const longo = "x".repeat(300);
  assert.equal(
    diaCore2.textoDoEmail("A", "B", longo),
    `A (de B): ${"x".repeat(200)}`,
  );
});

test("Criar tarefa numa conversa: a proposta vem do texto da última mensagem recebida; só Confirmar tarefa grava e proposta ambígua resolve inline", async (t) => {
  finish(t);
  hojeFinish(t);
  setLanguage("pt-BR");
  const now = Date.now();
  let nextProp = proposta({ title: "Mandar o contrato" });
  const sent = fakeRust({
    board: {
      available: true,
      brain: "ok",
      cards: [
        card({
          id: "c-ana",
          kind: "conversa",
          column: "precisa",
          title: "Ana Sintetica",
          summary: "Quer o contrato.",
          draft: null,
        }),
      ],
    },
    messages: {
      messages: [
        {
          id: "m1",
          fromMe: false,
          from: "Ana",
          text: "Quer o contrato até sexta?",
          ts: now - 60e3,
          media: "",
        },
        {
          id: "m2",
          fromMe: true,
          from: "",
          text: "Vejo isso",
          ts: now - 30e3,
          media: "",
        },
      ],
      more: "",
    },
    on: {
      tasks_state: () => snapshot([]),
      tasks_propose_from_text: () => nextProp,
      tasks_confirm_proposal: (a) =>
        tarefa({ id: "nova-conversa", text: a.input.text }),
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();
  assert.equal(
    page.find("button").filter((b) => b.textContent === "Confirmar tarefa")
      .length,
    0,
    "nada de Confirmar tarefa antes de propor",
  );
  button(page, "Criar tarefa").fire("click");
  await flush();
  const proposto = sent.find(([c]) => c === "tasks_propose_from_text");
  assert.equal(
    proposto[1].text,
    "Ana Sintetica: Quer o contrato até sexta?",
    "o texto é o nome e a última mensagem recebida",
  );
  assert.ok(
    !sent.some(([c]) => c === "tasks_confirm_proposal"),
    "a proposta não grava sozinha",
  );
  assert.match(page.textContent, /Mandar o contrato/);
  button(page, "Confirmar tarefa").fire("click");
  await flush();
  const gravado = sent.filter(([c]) => c === "tasks_confirm_proposal");
  assert.equal(gravado.length, 1, "o segundo clique grava uma vez");
  assert.equal(gravado[0][1].input.text, "Mandar o contrato");
  assert.match(page.textContent, /Tarefa criada/);

  // Proposta ambígua numa conversa abre o editor inline e salva sem abrir o Hub.
  nextProp = proposta({
    title: "Confirmar contrato com Ana",
    date_state: "ambiguous",
    due_date: null,
    date_phrase: "sexta",
  });
  button(page, "Criar tarefa").fire("click");
  await flush();
  assert.equal(page.find(".pn-dia-prop-editor").length, 1);
  page
    .find(".task-chip")
    .find((b) => b.textContent === "Hoje")
    .fire("click");
  button(page, "Confirmar tarefa").fire("click");
  await flush();
  assert.equal(sent.filter(([c]) => c === "tasks_confirm_proposal").length, 2);
  assert.ok(!sent.some(([c]) => c === "open_settings_window"));
  assert.equal(
    painel.timers(),
    1,
    "a conversa aberta continua com o timer de sempre",
  );
  painel.setShown(false);
});

test("Criar tarefa num e-mail: o texto é assunto, remetente e o começo do corpo; a proposta aparece no e-mail e ambígua resolve inline", async (t) => {
  finish(t);
  hojeFinish(t);
  setLanguage("pt-BR");
  let nextProp = proposta({ title: "Responder o orçamento" });
  const sent = fakeRust({
    board: {
      available: true,
      brain: "ok",
      mailPersonal: true,
      cards: [mailCard({ draft: null })],
    },
    body: { text: "Corpo de teste.", attachments: [] },
    on: {
      tasks_state: () => snapshot([]),
      tasks_propose_from_text: () => nextProp,
      tasks_confirm_proposal: (a) =>
        tarefa({ id: "nova-mail", text: a.input.text }),
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("email");
  await flush();
  mailRow(page, "Bruno Sintetico").fire("click");
  await flush();
  button(page, "Criar tarefa").fire("click");
  await flush();
  const proposto = sent.find(([c]) => c === "tasks_propose_from_text");
  assert.equal(
    proposto[1].text,
    "Orçamento sintético (de Bruno Sintetico): Corpo de teste.",
  );
  assert.ok(!sent.some(([c]) => c === "tasks_confirm_proposal"));
  assert.match(page.textContent, /Responder o orçamento/);
  button(page, "Confirmar tarefa").fire("click");
  await flush();
  assert.equal(sent.filter(([c]) => c === "tasks_confirm_proposal").length, 1);

  // Proposta ambígua num e-mail resolve inline sem abrir o Hub.
  nextProp = proposta({
    title: "Enviar resposta para Bruno",
    date_state: "ambiguous",
    due_date: null,
    date_phrase: "semana que vem",
  });
  button(page, "Criar tarefa").fire("click");
  await flush();
  assert.equal(page.find(".pn-dia-prop-editor").length, 1);
  page
    .find(".task-chip")
    .find((b) => b.textContent === "Amanhã")
    .fire("click");
  button(page, "Confirmar tarefa").fire("click");
  await flush();
  assert.equal(sent.filter(([c]) => c === "tasks_confirm_proposal").length, 2);
  assert.ok(!sent.some(([c]) => c === "open_settings_window"));
  painel.setShown(false);
});

test("Quem mais escreveu: os cinco remetentes com mais e-mails, o clique filtra a lista e outro clique tira o filtro; Resumir caixa aparece uma vez só", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const beforeMail = State.integrations["integration_mail"];
  t.after(() => {
    State.integrations["integration_mail"] = beforeMail;
  });
  const nome = (n, k) =>
    Array.from({ length: k }, (_, i) =>
      unreadMail({
        senderName: n,
        subject: `${n} ${i}`,
        date: Date.now() - i * 1000,
      }),
    );
  State.integrations["integration_mail"] = {
    data: {
      unread: 13,
      messages: [
        ...nome("Ana Sintetica", 3),
        ...nome("Bia Sintetica", 2),
        ...nome("Caio Sintetico", 2),
        ...nome("Dani Sintetica", 1),
        ...nome("Eva Sintetica", 1),
        ...nome("Fabi Sintetica", 1),
        ...nome("Gil Sintetico", 1),
      ],
    },
  };
  fakeRust({ board: { available: true, brain: "ok", cards: [] }, mail: "ok" });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("email");
  await flush();
  const chips = page.find(".pn-senders")[0].find("button");
  assert.deepEqual(
    chips.map((c) => c.textContent),
    [
      "Ana Sintetica · 3",
      "Bia Sintetica · 2",
      "Caio Sintetico · 2",
      "Dani Sintetica · 1",
      "Eva Sintetica · 1",
    ],
  );
  assert.equal(page.find(".pn-mail").length, 11);
  button(page, "Resumir caixa").fire("click");
  await flush();
  button(page, "Voltar à caixa").fire("click");
  await flush();
  assert.equal(
    page.find("button").filter((b) => b.textContent === "Resumir caixa").length,
    1,
    "Resumir caixa aparece uma vez só",
  );
  page.find(".pn-senders")[0].find("button")[1].fire("click");
  await flush();
  assert.equal(
    page.find(".pn-mail").length,
    2,
    "o clique filtra a lista pelo remetente",
  );
  assert.ok(
    page.textContent.includes("De: Bia Sintetica"),
    "o filtro aparece como chip",
  );
  page
    .find(".pn-mail-filters")[0]
    .find("button")
    .find((b) => b.textContent === "De: Bia Sintetica")
    .fire("click");
  await flush();
  assert.equal(page.find(".pn-mail").length, 11, "o chip tira o filtro");
  painel.setShown(false);
});

test("o chip 'há X min' aparece no detalhe da sessão quando ela tem uma hora conhecida", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  const now = Date.now();
  State.tasks = [
    task({
      id: "agent_codex",
      name: "Codex",
      steps: ["Lê · package.json"],
      stepTimes: [now - 5 * 60e3],
    }),
  ];
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("agentes");
  await flush();
  page
    .find(".pn-row")
    .find((b) => b.textContent.includes("Codex"))
    .fire("click");
  await flush();
  assert.match(
    page.textContent,
    /há 5 min/,
    "o chip de hora da última atividade",
  );
  painel.setShown(false);
});

test("Copiar link põe o link do PR na área de transferência e avisa; Avisar quando o CI falhar abre o vigia", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const copied = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    value: {
      clipboard: { writeText: async (text) => void copied.push(text) },
      userAgent: "",
    },
    configurable: true,
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "navigator", original);
  });
  const sent = fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  State.integrations.integration_github = ghInfo();
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("github");
  await flush();
  page
    .find("button")
    .find((b) => b.textContent.includes("Ajusta o cadastro sintético"))
    .fire("click");
  await flush();
  button(page, "Copiar link").fire("click");
  await flush();
  assert.deepEqual(copied, ["https://github.com/sint/app/pull/12"]);
  assert.match(page.textContent, /Link copiado/);
  // O repositório do CI: o vigia de CI é a página Vigia do Hub.
  const repoRow = page
    .find(".pn-row")
    .find((b) => b.textContent.includes("main"));
  repoRow?.fire("click");
  await flush();
  button(page, "Avisar quando o CI falhar").fire("click");
  await flush();
  assert.ok(
    sent.some(([c, a]) => c === "open_settings_window" && a?.page === "vigia"),
  );
  painel.setShown(false);
});

test("Meu dia, Part A: campo inline de tarefa dentro do cartão Tarefas sem cartão separado; sem compromisso duplicado no topo; botão compacto Abrir em Pendências; círculo de concluir e Adiar discreto; Limpar a caixa vai ao quadro do Hub", async (t) => {
  finish(t);
  hojeFinish(t);
  setLanguage("pt-BR");
  const { loaded, sources } = IlhaInfo;
  t.after(() => {
    IlhaInfo.loaded = loaded;
    IlhaInfo.sources = sources;
  });
  const now = Date.now();
  IlhaInfo.loaded = true;
  IlhaInfo.sources = [{ id: "google", label: "Agenda sintética", state: "ok" }];
  IlhaInfo.events = [
    {
      id: "ev-topo",
      source: "google",
      title: "Revisão da oficina",
      startMs: now + 25 * 60e3,
      endMs: now + 55 * 60e3,
      allDay: false,
      tz: null,
      link: "https://meet.sintetico.test/oficina",
    },
  ];
  const sent = fakeRust({
    board: {
      available: true,
      brain: "ok",
      cards: [
        card({
          id: "pr-abrir",
          kind: "promessa",
          column: "afazer",
          title: "Enviar a proposta",
          summary: "Prometeu mandar a proposta até sexta.",
        }),
      ],
    },
    on: {
      tasks_state: () =>
        snapshot([
          tarefa({
            id: "t1",
            text: "Ligar para a loja",
            due_date: todayIsoLocal(),
          }),
        ]),
      tasks_propose_from_text: (a) => proposta({ title: a.text }),
      tasks_confirm_proposal: (a) =>
        tarefa({ id: "t-nova", text: a.input.text }),
    },
  });
  const { painel, page, calls } = mount();
  painel.setShown(true);
  await flush();
  painel.select("dia");
  await flush();
  // Na aba Meu dia, o próximo compromisso não se repete no cabeçalho .pn-today.
  assert.equal(
    page.find(".pn-today-event").length,
    0,
    "na aba Meu dia o cabeçalho omite o próximo compromisso",
  );
  assert.equal(
    page.find(".pn-dia-single").length,
    1,
    "Meu dia usa coluna única sem Tarefas",
  );
  assert.equal(
    page.find(".pn-dia-nova").length,
    0,
    "o cartão separado Nova tarefa foi removido",
  );
  assert.equal(
    page.find(".pn-dia-tarefas").length,
    0,
    "o cartão Tarefas foi movido para Quadro",
  );
  assert.equal(
    page.find(".pn-dia-foot").length,
    0,
    "o cartão separado do Lumen deixou de existir",
  );
  // Pendência do quadro aparece em Precisa de você com botões Concluir e Quadro.
  const precisa = page.find(".pn-dia-needs")[0];
  assert.ok(precisa, "Precisa de você usa classe dedicada");
  const abrirBtn = precisa
    .find("button")
    .find((b) => b.textContent === "Quadro");
  assert.ok(abrirBtn, "botão Quadro presente na linha da pendência");
  assert.match(
    abrirBtn.getAttribute("aria-label") ?? "",
    /Abrir no quadro: Enviar a proposta/,
  );
  // Na aba Quadro ficam o campo inline de tarefa, o círculo de concluir e Adiar 1 h.
  painel.select("quadro");
  await flush();
  const tarefas = page.find(".pn-q-tasks")[0];
  assert.ok(tarefas, "o bloco de captura de Tarefas fica na aba Quadro");
  assert.equal(
    page.find(".pn-check").length,
    1,
    "um círculo de concluir por tarefa",
  );
  assert.equal(
    page.find(".pn-check")[0].getAttribute("aria-label"),
    "Concluir: Ligar para a loja",
  );
  assert.equal(
    page.find("button").filter((b) => b.textContent === "Adiar 1 h").length,
    1,
  );
  // Digitar no campo inline e pressionar Enter mostra a proposta dentro do bloco de Tarefas.
  const field = tarefas.find(".pn-q-task-input")[0];
  field.value = "Comprar café";
  field.fire("input");
  field.fire("keydown", { key: "Enter", shiftKey: false, preventDefault() {} });
  await flush();
  assert.equal(
    page.find(".pn-q-tasks")[0].find(".pn-dia-prop").length,
    1,
    "propostaBloco aparece dentro do bloco de Tarefas no Quadro",
  );
  const tarefasCard = page.find(".pn-q-tasks")[0];
  assert.equal(
    tarefasCard.find("button").filter((b) => b.textContent === "Propor").length,
    1,
  );
  const confirmarBtns = tarefasCard
    .find("button")
    .filter((b) => b.textContent === "Confirmar tarefa");
  assert.equal(confirmarBtns.length, 1);
  confirmarBtns[0].fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([c, a]) =>
        c === "tasks_confirm_proposal" && a.input.text === "Comprar café",
    ),
  );
  // A tarefa tem Concluir pelo círculo (aria-label) e o Adiar 1 h continua achável pelo texto.
  button(page, "Adiar 1 h").fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([c, a]) => c === "tasks_snooze" && a.id === "t1" && a.minutes === 60,
    ),
  );
  // O Pergunte ao Lumen do topo continua abrindo o chat dentro do painel.
  page.find(".pn-ask")[0].fire("click");
  assert.ok(
    page.find(".pn-chat-drawer")[0].classList.contains("on"),
    "o chat abre pelo botão do topo",
  );
  assert.equal(calls.chat, 0);
  // Limpar a caixa é da aba E-mails (sem e-mail escolhido): leva à página do quadro no Hub.
  const antes = State.integrations["integration_mail"];
  t.after(() => {
    State.integrations["integration_mail"] = antes;
  });
  State.integrations["integration_mail"] = {
    data: {
      unread: 1,
      messages: [
        unreadMail({ senderName: "Ana Sintetica", subject: "Caixa sintetica" }),
      ],
    },
  };
  painel.select("email");
  await flush();
  // Nas demais abas, o próximo compromisso continua aparecendo no cabeçalho .pn-today.
  assert.equal(
    page.find(".pn-today-event").length,
    1,
    "nas outras abas o cabeçalho mantém o próximo compromisso",
  );
  button(page, "Limpar a caixa").fire("click");
  await flush();
  assert.ok(
    sent.some(([c, a]) => c === "open_settings_window" && a?.page === "kanban"),
  );
  assert.equal(calls.chat, 0);
  painel.setShown(false);
});

test("aba Quadro: as colunas abertas, Mostrar concluídas, o cartão abre na aba dele e Mover usa o token do quadro", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const board = {
    available: true,
    brain: "ok",
    cards: [
      card({ id: "c-ana" }),
      card({
        id: "t-tarefa",
        kind: "tarefa",
        column: "afazer",
        title: "Ligar para a loja",
        summary: "Sugestão do Lumen.",
      }),
      card({ id: "c-feito", column: "feito", title: "Bia Sintetica" }),
    ],
  };
  const moved = {
    ...board,
    cards: board.cards.map((c) =>
      c.id === "c-ana" ? { ...c, column: "esperando", moveToken: "novo" } : c,
    ),
  };
  const sent = fakeRust({
    board,
    messages: { messages: [], more: "" },
    on: { painel_move: () => moved },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.select("quadro");
  await flush();
  const cols = () =>
    page.find(".pn-q-col").map((c) => c.getAttribute("data-column"));
  assert.deepEqual(
    cols(),
    ["precisa", "afazer", "esperando"],
    "as colunas abertas",
  );
  assert.match(page.textContent, /Ana Sintetica/);
  assert.match(page.textContent, /Ligar para a loja/);
  assert.doesNotMatch(
    page.textContent,
    /Bia Sintetica/,
    "a concluída só com Mostrar concluídas",
  );
  page
    .find("button")
    .find((b) => /Mostrar concluídas/.test(b.textContent))
    .fire("click");
  assert.deepEqual(cols(), ["precisa", "afazer", "esperando", "feito"]);
  assert.match(page.textContent, /Bia Sintetica/);
  // Conversas e tarefas abrem sua aba no painel (são botões).
  const abrem = () =>
    page.find(".pn-q-open").filter((b) => b.getAttribute("type") === "button");
  assert.equal(abrem().length, 3, "conversas e tarefa abrem no painel");
  // Mover para…: o mesmo token de uso único, pelo comando da ilha.
  const select = page.find(".pn-q-col")[0].find("select")[0];
  select.value = "esperando";
  select.fire("change");
  await flush();
  assert.ok(
    sent.some(
      ([c, a]) =>
        c === "painel_move" &&
        a.id === "c-ana" &&
        a.token === board.cards[0].moveToken &&
        a.to === "esperando",
    ),
  );
  assert.equal(
    page.find(".pn-q-col")[2].find(".pn-q-count")[0].textContent,
    "1",
    "o quadro devolvido entra na tela",
  );
  // Clicar no cartão da conversa leva a Conversas, com ela selecionada.
  abrem()
    .find((b) => /Ana Sintetica/.test(b.textContent))
    .fire("click");
  assert.equal(painel.area(), "whatsapp");
  assert.ok(
    !sent.some(([c]) => /send|approve/.test(c)),
    "nada é enviado nem aprovado",
  );
  painel.setShown(false);
});

test("aba Quadro: arrastar-e-soltar, atalhos de teclado e Desfazer via flash usam moveToken renovado sem envios", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  let currentCards = [
    card({
      id: "c-ana",
      title: "Ana Sintetica",
      column: "precisa",
      moveToken: "tok-p1",
    }),
    card({
      id: "s-codex",
      kind: "sessao",
      column: "afazer",
      title: "Codex · painel",
      summary: null,
      draft: null,
      moveToken: "tok-s1",
    }),
  ];
  const moves = [];
  const sent = fakeRust({
    board: { available: true, brain: "ok", cards: currentCards },
    messages: { messages: [], more: "" },
    on: {
      painel_move: (args) => {
        moves.push(args);
        currentCards = currentCards.map((c) =>
          c.id === args.id
            ? { ...c, column: args.to, moveToken: `${args.token}-fresh` }
            : c,
        );
        return { available: true, brain: "ok", cards: currentCards };
      },
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.select("quadro");
  await flush();

  // 1. Arrastar sessão delegada sobre Precisa de você é rejeitado.
  const sesEl = page.querySelector('[data-card-id="s-codex"]');
  const precisaCol = page.querySelector('[data-column="precisa"]');
  const afazerCol = page.querySelector('[data-column="afazer"]');
  assert.ok(sesEl && precisaCol && afazerCol);
  const dt = { effectAllowed: "", dropEffect: "", setData() {} };
  sesEl.fire("dragstart", { dataTransfer: dt });
  const invalidOver = precisaCol.fire("dragover", { dataTransfer: dt });
  assert.equal(invalidOver.defaultPrevented, false);
  precisaCol.fire("drop", { dataTransfer: dt });
  await flush();
  assert.equal(moves.length, 0, "sessão delegada não cai em Precisa de você");

  // 2. Arrastar conversa de Precisa de você para A fazer move e exibe flash com Desfazer.
  const anaEl = page.querySelector('[data-card-id="c-ana"]');
  anaEl.fire("dragstart", { dataTransfer: dt });
  const validOver = afazerCol.fire("dragover", { dataTransfer: dt });
  assert.equal(validOver.defaultPrevented, true);
  afazerCol.fire("drop", { dataTransfer: dt });
  await flush();
  assert.deepEqual(moves[0], { id: "c-ana", token: "tok-p1", to: "afazer" });
  const flash = page.querySelector(".pn-flash");
  assert.ok(flash);
  assert.equal(flash.getAttribute("role"), "status");
  assert.equal(flash.getAttribute("aria-live"), "off");
  assert.match(flash.textContent, /Movido "Ana Sintetica" para A fazer/);

  // 3. Clicar em Desfazer no flash restaura usando o moveToken renovado.
  const undoBtn = flash
    .find("button")
    .find((b) => b.textContent === "Desfazer");
  assert.ok(undoBtn, "barra flash oferece Desfazer");
  undoBtn.fire("click");
  await flush();
  assert.deepEqual(moves[1], {
    id: "c-ana",
    token: "tok-p1-fresh",
    to: "precisa",
  });

  // 4. Com foco fora de .pn-q-cols (ex.: abas, botões do cabeçalho ou .pn), atalhos simples não movem nem pulam foco.
  const pnEl = page.querySelector(".pn");
  const tabEl = page.find(".pn-tab")[0];
  const quadroBarBtn = page.querySelector(".pn-quadro")?.find(".pn-btn")[0];
  assert.ok(tabEl && quadroBarBtn);
  const focusedBeforeOutside = page.querySelector(".pn-q-card-focused");
  assert.equal(focusedBeforeOutside?.getAttribute("data-card-id"), "c-ana");

  for (const target of [pnEl, tabEl, quadroBarBtn]) {
    for (const key of ["j", "k", "z", "1", "2", "3", "4", "5", "d", "x", "/"]) {
      target.fire("keydown", { key });
    }
  }
  await flush();
  assert.equal(
    moves.length,
    2,
    "atalhos simples fora de .pn-q-cols não devem mover cartões",
  );
  assert.equal(
    page.querySelector(".pn-q-card-focused")?.getAttribute("data-card-id"),
    "c-ana",
    "atalhos simples fora de .pn-q-cols não devem trocar o cartão focado",
  );

  // 5. Dentro de .pn-q-cols, j avança para s-codex, d move para Feito, e Ctrl+Z fora do quadro continua desfazendo.
  const focusedCard = page.querySelector('[data-card-id="c-ana"]');
  assert.ok(focusedCard);
  focusedCard.fire("keydown", { key: "j" });
  const codexCard = page.querySelector('[data-card-id="s-codex"]');
  assert.equal(codexCard?.classList.contains("pn-q-card-focused"), true);
  codexCard.fire("keydown", { key: "d" });
  await flush();
  assert.deepEqual(moves[2], { id: "s-codex", token: "tok-s1", to: "feito" });

  // 6. focusout dentro de .pn-q-cols mantém foco; focusout para fora de .pn-q-cols limpa focusedCardId.
  const colsEl = page.querySelector(".pn-q-cols");
  const cardInside = page.querySelector(".pn-q-card");
  assert.ok(colsEl && cardInside);
  colsEl.fire("focusout", { relatedTarget: cardInside });
  assert.equal(
    page.find(".pn-q-card-focused").length,
    1,
    "focusout para outro elemento dentro de .pn-q-cols preserva foco",
  );
  const currentTabEl = page.find(".pn-tab")[0];
  assert.ok(currentTabEl);
  colsEl.fire("focusout", { relatedTarget: currentTabEl });
  assert.equal(
    page.find(".pn-q-card-focused").length,
    0,
    "focusout saindo de .pn-q-cols deve limpar o cartão focado",
  );

  // Mesmo fora de .pn-q-cols, Ctrl+Z continua desfazendo.
  currentTabEl.fire("keydown", { key: "z", ctrlKey: true });
  await flush();
  assert.deepEqual(moves[3], {
    id: "s-codex",
    token: "tok-s1-fresh",
    to: "afazer",
  });
  assert.ok(
    !sent.some(([c]) => /send|approve/.test(c)),
    "triagem e desfazer no painel nunca disparam envios",
  );
  painel.setShown(false);
});

test("Meu dia: Abrir no quadro troca para a aba Quadro no painel e destaca o cartão sem abrir o Hub", async (t) => {
  finish(t);
  hojeFinish(t);
  setLanguage("pt-BR");
  const sent = fakeRust({
    board: {
      available: true,
      brain: "ok",
      cards: [
        card({
          id: "pr-destaque",
          kind: "promessa",
          column: "esperando",
          title: "Enviar contrato revisado",
          summary: "Aguardando retorno.",
        }),
        card({
          id: "t-outra",
          kind: "tarefa",
          column: "afazer",
          title: "Responder proposta comercial",
          summary: "Pendente.",
        }),
      ],
    },
    on: { tasks_state: () => snapshot([]) },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.select("dia");
  await flush();
  const abrirBtns = page
    .find(".pn-dia-needs")[0]
    .find("button")
    .filter(
      (b) =>
        b.textContent === "Quadro" &&
        (b.getAttribute("aria-label") ?? "").startsWith("Abrir no quadro:"),
    );
  assert.equal(abrirBtns.length, 2);
  const destaqueBtn = abrirBtns.find(
    (b) =>
      b.getAttribute("aria-label") ===
      "Abrir no quadro: Enviar contrato revisado, Quadro · Esperando alguém · Aguardando retorno.",
  );
  assert.ok(destaqueBtn, "encontra botão do cartão pr-destaque");
  destaqueBtn.fire("click");
  await flush();
  assert.equal(painel.area(), "quadro", "troca direto para a aba Quadro");
  assert.ok(
    !sent.some(
      ([c, a]) => c === "open_settings_window" && a?.page === "kanban",
    ),
    "não abre o Hub Kanban ao clicar na pendência",
  );
  const highlighted = page.find(".pn-q-card-highlight");
  assert.equal(highlighted.length, 1, "destaca o cartão clicado");
  assert.equal(highlighted[0].getAttribute("data-card-id"), "pr-destaque");
  // O botão explícito "Quadro completo" continua abrindo o Hub quando desejado.
  button(page, "Quadro completo").fire("click");
  await flush();
  assert.ok(
    sent.some(([c, a]) => c === "open_settings_window" && a?.page === "kanban"),
  );
  painel.setShown(false);
});

test("Pergunte ao Lumen no topo: o chat abre dentro do painel; o Esc fecha o chat e só depois o painel", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  const { painel, page, calls } = mount();
  painel.setShown(true);
  await flush();
  const drawer = page.find(".pn-chat-drawer")[0];
  assert.ok(!drawer.classList.contains("on"));
  page.find(".pn-ask")[0].fire("click");
  assert.ok(drawer.classList.contains("on"), "o chat abre por cima do corpo");
  assert.equal(calls.chat, 0, "a ilha não encolhe");
  assert.equal(
    drawer.find(".chat-input").length,
    1,
    "o mesmo chat da ilha, com o campo",
  );
  const press = () => {
    const ev = {
      key: "Escape",
      defaultPrevented: false,
      stopImmediatePropagation() {},
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    for (const fn of keyHandlers) fn(ev);
  };
  press();
  assert.ok(!drawer.classList.contains("on"), "o primeiro Esc fecha o chat");
  assert.equal(calls.close, 0, "e o painel continua aberto");
  press();
  assert.equal(calls.close, 1, "o segundo Esc fecha o painel");
  painel.setShown(false);
});

test("Gaveta de histórico no chat do painel: Esc fecha o histórico antes do chat e do painel", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({ board: { available: true, brain: "ok", cards: [] } });
  const { painel, page, calls } = mount();
  painel.setShown(true);
  await flush();
  const drawer = page.find(".pn-chat-drawer")[0];
  page.find(".pn-ask")[0].fire("click");
  assert.ok(drawer.classList.contains("on"));

  drawer.find(".chat-history-btn")[0].fire("click");
  await flush();
  assert.ok(
    drawer.querySelector(".chat-body.history-open"),
    "a gaveta de histórico abre dentro do chat do painel",
  );

  const press = () => {
    const ev = {
      key: "Escape",
      defaultPrevented: false,
      stopImmediatePropagation() {},
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    for (const fn of keyHandlers) fn(ev);
  };
  press();
  assert.equal(
    drawer.querySelector(".chat-body.history-open"),
    null,
    "o primeiro Esc fecha apenas a gaveta de histórico",
  );
  assert.ok(
    drawer.classList.contains("on"),
    "o chat do painel continua aberto",
  );
  assert.equal(calls.close, 0, "o painel continua aberto");

  press();
  assert.ok(!drawer.classList.contains("on"), "o segundo Esc fecha o chat");
  assert.equal(calls.close, 0, "o painel continua aberto");

  press();
  assert.equal(calls.close, 1, "o terceiro Esc fecha o painel");
  painel.setShown(false);
});

test("core aba-dia: propostaPronta e entradaDaProposta exigem resolução explícita e aplicam overrides", () => {
  const amb = proposta({
    title: "Enviar relatório",
    date_state: "ambiguous",
    due_date: "2026-12-20",
    date_phrase: "sexta que vem",
    time_state: "ambiguous",
    due_time: "14:00",
    time_phrase: "à tarde",
  });
  assert.equal(diaCore2.propostaPronta(amb), false);
  assert.equal(
    diaCore2.propostaPronta(amb, {
      dateResolved: true,
      due_date: "2026-12-18",
    }),
    false,
    "hora ainda ambígua continua bloqueada",
  );
  assert.equal(
    diaCore2.propostaPronta(amb, {
      dateResolved: true,
      due_date: null,
    }),
    true,
    "Sem data resolve também a hora ambígua",
  );
  assert.equal(
    diaCore2.propostaPronta(amb, {
      dateResolved: true,
      due_date: "2026-12-18",
      timeResolved: true,
      due_time: "14:00",
    }),
    true,
  );
  const resolved = diaCore2.entradaDaProposta(amb, null, {
    title: "Enviar relatório financeiro",
    due_date: "2026-12-18",
    due_time: "14:00",
    dateResolved: true,
    timeResolved: true,
  });
  assert.deepEqual(resolved, {
    text: "Enviar relatório financeiro",
    due_date: "2026-12-18",
    due_time: "14:00",
    alert_minutes: 20,
    priority: "normal",
    recurrence: null,
  });
  const semData = diaCore2.entradaDaProposta(amb, null, {
    due_date: null,
    due_time: "14:00",
    dateResolved: true,
    timeResolved: true,
  });
  assert.equal(semData.due_date, null);
  assert.equal(semData.due_time, null, "sem data nunca grava hora");
});

test("Meu dia: Amanhã, clique no título para Tarefas, Desfazer em adiar/reagendar e Reagendar para hoje em Atrasadas", async (t) => {
  finish(t);
  hojeFinish(t);
  setLanguage("pt-BR");
  const d = new Date();
  const hoje = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const ant = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
  const ontem = `${ant.getFullYear()}-${String(ant.getMonth() + 1).padStart(2, "0")}-${String(ant.getDate()).padStart(2, "0")}`;
  const am = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
  const amanha = `${am.getFullYear()}-${String(am.getMonth() + 1).padStart(2, "0")}-${String(am.getDate()).padStart(2, "0")}`;

  const sent = fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    on: {
      tasks_state: () =>
        snapshot([
          tarefa({
            id: "t-atrasada",
            text: "Revisar contrato",
            due_date: ontem,
          }),
          tarefa({
            id: "t-hoje",
            text: "Enviar relatório",
            due_date: hoje,
            due_time: "15:00",
          }),
        ]),
      tasks_snooze: (a) => tarefa({ id: a.id }),
      tasks_update: (a) => tarefa({ id: a.input.id }),
      tasks_bulk_reschedule: ({ entries }) =>
        entries.map((e) => tarefa({ id: e.id, due_date: e.due_date })),
      tasks_open_page: () => null,
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  painel.select("quadro");
  await flush();

  // Clique no título expande o editor inline (sem abrir o Hub) e Abrir no Hub aciona tasks_open_page(id)
  const linkBtn = page
    .find(".pn-q-task-title")
    .find((b) => b.textContent === "Revisar contrato");
  assert.ok(linkBtn, "título da tarefa é clicável");
  linkBtn.fire("click");
  await flush();
  assert.equal(
    sent.filter(([c]) => c === "tasks_open_page").length,
    0,
    "clique no título abre editor inline em vez do Hub",
  );
  const editor = page.find(".pn-dia-task-editor")[0];
  assert.ok(editor, "editor inline aparece na linha clicada");
  editor
    .find("button")
    .find((b) => b.textContent === "Abrir no Hub")
    .fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([c, a]) => c === "tasks_open_page" && a?.taskId === "t-atrasada",
    ),
    "ação explícita Abrir no Hub abre a tarefa no Hub",
  );

  // Adiar 1 h traz Desfazer no flash
  page
    .find("button")
    .filter((b) => b.textContent === "Adiar 1 h")[0]
    .fire("click");
  await flush();
  assert.match(page.textContent, /Tarefa adiada 1 h/);
  button(page, "Desfazer").fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([c, a]) =>
        c === "tasks_update" &&
        a?.input?.id === "t-atrasada" &&
        a?.input?.clear_snooze === true,
    ),
    "Desfazer do adiar limpa snooze",
  );

  // Amanhã move a tarefa para amanhã e oferece Desfazer
  page
    .find("button")
    .filter((b) => b.textContent === "Amanhã")[1]
    .fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([c, a]) =>
        c === "tasks_bulk_reschedule" &&
        a?.entries?.[0]?.id === "t-hoje" &&
        a?.entries?.[0]?.due_date === amanha,
    ),
    "Amanhã reagenda para amanhã via bulkReschedule",
  );
  assert.match(page.textContent, /Movida para amanhã/);
  button(page, "Desfazer").fire("click");
  await flush();
  assert.ok(
    sent.some(
      ([c, a]) =>
        c === "tasks_bulk_reschedule" &&
        a?.entries?.[0]?.id === "t-hoje" &&
        a?.entries?.[0]?.due_date === hoje,
    ),
    "Desfazer do Amanhã restaura a data original",
  );

  painel.setShown(false);
});

// ── Central operacional no Meu dia (precisaDeVoce, emAndamento e navegação direta) ──

test("Meu dia operacional, a parte pura: ordenação por urgência, sem duplicatas e estados vazios", () => {
  setLanguage("pt-BR");
  // Estado vazio.
  assert.deepEqual(
    diaCore.precisaDeVoce({
      rows: [],
      pendingApproval: null,
      waCards: [],
      liveChats: [],
      mailCards: [],
      liveMails: [],
      proposals: [],
      boardPending: [],
    }),
    { permissaoRow: null, itens: [] },
  );
  assert.deepEqual(diaCore.emAndamento([]), []);

  const rowBase = (over) => ({
    id: "agent_x",
    name: "Agente",
    color: "#fff",
    state: "idle",
    doing: null,
    finalLine: null,
    waiting: null,
    waitingTool: null,
    canOpen: true,
    folder: null,
    activity: [],
    activityTimes: [],
    endedAt: null,
    title: null,
    mood: null,
    ...over,
  });

  const rows = [
    rowBase({
      id: "agent_codex",
      name: "Codex",
      state: "approval",
      waiting: "approval",
      waitingTool: "Bash",
      folder: "oficina-digital",
    }),
    rowBase({
      id: "agent_q",
      name: "Outro Agente",
      state: "question",
      waiting: "question",
      folder: "repo-q",
    }),
    rowBase({
      id: "agent_claude",
      name: "Claude Code",
      state: "working",
      doing: "Verificando alterações",
      folder: "revisao-da-agenda",
    }),
    rowBase({
      id: "agent_gemini",
      name: "Gemini",
      state: "finished",
      doing: "Resumo pronto",
      finalLine: "3 pontos principais",
      endedAt: 2000,
    }),
    rowBase({
      id: "agent_idle",
      name: "Parado",
      state: "idle",
    }),
  ];

  const pendingApproval = {
    requestId: "req-1",
    sessionId: "s-codex",
    pillId: "agent_codex",
    tool: "Bash",
    command: "npm test",
  };

  const waCards = [
    card({
      id: "wa-1",
      kind: "conversa",
      column: "precisa",
      title: "Lia Valverde",
      draft: "Posso levar os materiais.",
      lastTs: 1000,
    }),
    card({
      id: "wa-2",
      kind: "conversa",
      column: "precisa",
      title: "Caio Nogueira",
      summary: "Te envio o orçamento.",
      draft: null,
      lastTs: 900,
    }),
  ];

  const liveChats = [
    // Mesmo nome de wa-1: deve ser deduplicada.
    {
      id: "5511999@s.whatsapp.net",
      name: "Lia Valverde",
      isGroup: false,
      lastActivity: 1200,
      unread: 2,
      last: null,
    },
    // Nova conversa ao vivo não lida: deve entrar.
    {
      id: "5511888@s.whatsapp.net",
      name: "Nina Prado",
      isGroup: false,
      lastActivity: 1100,
      unread: 1,
      last: null,
    },
    // Lida: não entra em Precisa de você.
    {
      id: "5511777@s.whatsapp.net",
      name: "Ivo Teixeira",
      isGroup: false,
      lastActivity: 1300,
      unread: 0,
      last: null,
    },
  ];

  const mailCards = [
    card({
      id: "em-1",
      kind: "email",
      column: "precisa",
      title: "Materiais da oficina",
      lastTs: 1500,
      mail: { sender: "Clara Fontes", subject: "Materiais da oficina" },
    }),
    card({
      id: "em-2",
      kind: "email",
      column: "precisa",
      title: "Revisão da pauta",
      lastTs: 1400,
      mail: { sender: "Davi Ramos", subject: "Revisão da pauta" },
    }),
  ];

  const liveMails = [
    // Mesmo remetente e assunto de em-1: deve ser deduplicado.
    {
      entryId: "m-dup",
      storeId: "mailcraft",
      account: "a@sintetico.test",
      senderName: "Clara Fontes",
      address: "clara@sintetico.test",
      subject: "Materiais da oficina",
      date: 1600,
      unread: true,
      flagged: false,
      local: "",
    },
    // Novo e-mail não lido: deve entrar.
    {
      entryId: "m-novo",
      storeId: "mailcraft",
      account: "a@sintetico.test",
      senderName: "Bia Martins",
      address: "bia@sintetico.test",
      subject: "Reserva da sala",
      date: 1300,
      unread: true,
      flagged: false,
      local: "",
    },
  ];

  const proposals = [
    {
      id: "aj-1",
      ajudante: "revisor",
      acaoId: "comentar_pr",
      repo: "sintetico/app",
      numero: 12,
      titulo: "Revisão do cadastro",
      corpo: "Texto",
      diff: "",
      podeAbrirPr: false,
      aviso: "",
      terminou: true,
      agente: "Claude Code",
      estado: "awaiting",
      criadoMs: 1250,
      prazoMs: 9999,
      recibo: null,
    },
    // Já confirmada: não entra em Precisa de você.
    {
      id: "aj-2",
      ajudante: "triagem",
      acaoId: "comentar_issue",
      repo: "sintetico/app",
      numero: 5,
      titulo: "Já publicada",
      corpo: "Texto",
      diff: "",
      podeAbrirPr: false,
      aviso: "",
      terminou: true,
      agente: "Codex",
      estado: "confirmed",
      criadoMs: 1300,
      prazoMs: 9999,
      recibo: null,
    },
  ];

  const boardPending = [
    card({
      id: "p-1",
      kind: "promessa",
      column: "afazer",
      title: "Enviar a proposta",
      lastTs: 800,
    }),
  ];

  const res = diaCore.precisaDeVoce({
    rows,
    pendingApproval,
    waCards,
    liveChats,
    mailCards,
    liveMails,
    proposals,
    boardPending,
  });

  assert.equal(res.permissaoRow?.id, "agent_codex");
  // Codex não é duplicado na lista de itens.
  assert.ok(!res.itens.some((i) => i.id === "agente:agent_codex"));
  // Ordem de urgência no topo: outro agente esperando -> conversa com rascunho -> e-mail prioritário -> proposta -> quadro -> restantes.
  assert.deepEqual(
    res.itens.map((i) => i.id),
    [
      "agente:agent_q",
      "wa:wa-1",
      "wa:live:5511888@s.whatsapp.net",
      "mail:em-1",
      "prop:aj-1",
      "quadro:p-1",
      "wa:wa-2",
      "mail:em-2",
      "mail:live:mailcraft/m-novo",
    ],
  );
  // Sem duplicatas por id.
  assert.equal(new Set(res.itens.map((i) => i.id)).size, res.itens.length);

  // Em andamento: Claude (working) antes de Gemini (finished); agentes waiting/idle ficam de fora.
  const prog = diaCore.emAndamento(rows);
  assert.deepEqual(
    prog.map((a) => a.row.id),
    ["agent_claude", "agent_gemini"],
  );
  assert.equal(prog[0].active, true);
  assert.equal(prog[0].sub, "revisao-da-agenda · Verificando alterações");
  assert.equal(prog[1].active, false);
  assert.equal(prog[1].sub, "Resumo pronto · 3 pontos principais");
});

test("Meu dia operacional: renderiza todos os seis sinais, aplica CLICK_GUARD_MS na permissão e navega em um clique", async (t) => {
  finish(t);
  hojeFinish(t);
  setLanguage("pt-BR");
  const { loaded, sources } = IlhaInfo;
  t.after(() => {
    IlhaInfo.loaded = loaded;
    IlhaInfo.sources = sources;
  });
  const now = Date.now();
  const hoje = todayIsoLocal();
  // O evento tem de cair no dia de hoje. Perto das 23 h (o CI roda em UTC) o "+30 min" cruzava a
  // meia-noite e a agenda de hoje ficava vazia: o limite do dia local segura o início e o fim.
  const fimDoDia = new Date(now);
  fimDoDia.setHours(23, 59, 0, 0);
  IlhaInfo.loaded = true;
  IlhaInfo.sources = [{ id: "google", label: "Agenda sintética", state: "ok" }];
  IlhaInfo.events = [
    {
      id: "ev-dia",
      source: "google",
      title: "Café com Nina",
      startMs: Math.min(now + 30 * 60e3, fimDoDia.getTime() - 60e3),
      endMs: Math.min(now + 60 * 60e3, fimDoDia.getTime()),
      allDay: false,
      tz: null,
    },
  ];
  State.tasks = [
    task({
      id: "agent_codex",
      name: "Codex",
      state: "approval",
      sessionId: "s-codex",
      sessionCwd: "C:\\projetos\\oficina-digital",
    }),
    task({
      id: "agent_claude",
      name: "Claude Code",
      state: "working",
      sessionId: "s-claude",
      sessionCwd: "C:\\projetos\\revisao-da-agenda",
      steps: ["Verificando alterações"],
    }),
    task({
      id: "agent_sem_sessao",
      name: "Gemini",
      state: "finished",
      sessionId: null,
      finalLine: "Resumo pronto",
    }),
  ];
  State.pendingApproval = {
    requestId: "req-dia-1",
    sessionId: "s-codex",
    pillId: "agent_codex",
    tool: "Bash",
    command: "npm test",
  };
  const sent = fakeRust({
    board: {
      available: true,
      brain: "ok",
      cards: [
        card({
          id: "c-lia",
          kind: "conversa",
          column: "precisa",
          title: "Lia Valverde",
          draft: "Posso levar os materiais.",
        }),
        card({
          id: "e-clara",
          kind: "email",
          column: "precisa",
          title: "Materiais da oficina",
          mail: { sender: "Clara Fontes", subject: "Materiais da oficina" },
        }),
        card({
          id: "p-prop",
          kind: "promessa",
          column: "afazer",
          title: "Enviar a proposta",
        }),
      ],
    },
    messages: { messages: [], more: "" },
    on: {
      ajudantes_propostas: () => [
        {
          id: "aj-1",
          ajudante: "revisor",
          acaoId: "comentar_pr",
          repo: "sintetico/app",
          numero: 12,
          titulo: "Revisão do cadastro",
          corpo: "Pontos para ajustar.",
          diff: "",
          podeAbrirPr: false,
          aviso: "",
          terminou: true,
          agente: "Claude Code",
          estado: "awaiting",
          criadoMs: now,
          prazoMs: now + 3600e3,
          recibo: null,
        },
      ],
      tasks_state: () =>
        snapshot([
          tarefa({ id: "t-hoje", text: "Pagar o boleto", due_date: hoje }),
        ]),
    },
  });

  const { painel, page, calls } = mount();
  painel.setShown(true);
  await flush();
  painel.select("dia");
  await flush();

  const text = page.textContent;
  // Todos os seis sinais diários visíveis no Meu Dia.
  assert.match(text, /Codex · Permissão solicitada/);
  assert.match(text, /Bash · npm test/);
  assert.match(text, /Claude Code/);
  assert.match(text, /Lia Valverde/);
  assert.match(text, /Clara Fontes/);
  assert.match(text, /Café com Nina/);
  assert.match(text, /1 Tarefas hoje/);
  assert.match(text, /Revisão do cadastro/);
  assert.match(
    text,
    /Ver mais 1/,
    "exibe os 3 prioritários por padrão e botão Ver mais para o restante",
  );
  assert.doesNotMatch(
    text,
    /Enviar a proposta/,
    "4º item fica oculto até expandir ou filtrar",
  );

  // Permissão embutida respeita CLICK_GUARD_MS e aciona actions.decide().
  const perm = page.find(".pn-perm-inline")[0];
  assert.ok(perm, "cartão de permissão embutido presente");
  const approve = button(perm, "Aprovar");
  const deny = button(perm, "Negar");
  approve.fire("click");
  deny.fire("click");
  assert.deepEqual(
    calls.decide,
    [],
    "cliques imediatos são bloqueados por CLICK_GUARD_MS",
  );
  await new Promise((r) => setTimeout(r, CLICK_GUARD_MS + 80));
  approve.fire("click");
  assert.deepEqual(calls.decide, ["allow"]);

  // Abrir sessão ativa chama openAgent (open_session).
  const claudeRow = page
    .find(".pn-dia-agent")
    .find((r) => /Claude Code/.test(r.textContent));
  button(claudeRow, "Abrir").fire("click");
  await flush();
  assert.ok(
    sent.some(([c, a]) => c === "open_session" && a?.sessionId === "s-claude"),
    "Abrir em sessão com canOpen chama openAgent()",
  );

  // Abrir sessão sem canOpen navega para Agentes com a sessão selecionada.
  const geminiRow = page
    .find(".pn-dia-agent")
    .find((r) => /Gemini/.test(r.textContent));
  button(geminiRow, "Abrir").fire("click");
  await flush();
  assert.equal(painel.area(), "agentes");

  // Voltar ao Meu Dia e testar navegação direta de conversa, e-mail, proposta e quadro (sem enviar nada).
  painel.select("dia");
  await flush();
  const waRow = page
    .find(".pn-dia-row")
    .find((r) => /Lia Valverde/.test(r.textContent));
  button(waRow, "Abrir").fire("click");
  await flush();
  assert.equal(painel.area(), "whatsapp");
  assert.match(page.textContent, /Lia Valverde/);

  painel.select("dia");
  await flush();
  const mailRow = page
    .find(".pn-dia-row")
    .find((r) => /Clara Fontes/.test(r.textContent));
  button(mailRow, "Abrir").fire("click");
  await flush();
  assert.equal(painel.area(), "email");
  assert.match(page.textContent, /Materiais da oficina/);

  painel.select("dia");
  await flush();
  const propRow = page
    .find(".pn-dia-row")
    .find((r) => /Revisão do cadastro/.test(r.textContent));
  button(propRow, "Abrir").fire("click");
  await flush();
  assert.equal(painel.area(), "github");

  painel.select("dia");
  await flush();
  button(page, "Ver mais 1").fire("click");
  await flush();
  assert.match(page.textContent, /Mostrar menos/);
  const boardRow = page
    .find(".pn-dia-row")
    .find((r) => /Enviar a proposta/.test(r.textContent));
  button(boardRow, "Quadro").fire("click");
  await flush();
  assert.equal(painel.area(), "quadro");

  // Nenhuma mensagem ou aprovação automática foi enviada ao navegar.
  assert.ok(
    !sent.some(([c]) => /send|approve|publicar/.test(c)),
    "navegação no Meu Dia nunca envia nem publica nada sozinha",
  );
  assert.equal(painel.timers(), 1, "nenhum timer novo foi criado");
  painel.setShown(false);
  assert.equal(painel.timers(), 0);
});

test("Meu dia: categoriasPrecisa e filtrarPrecisa aplicam limite de 3, contagem e fallback", () => {
  const item = (id, kind, priority) => ({
    id,
    kind,
    title: id,
    sub: kind,
    actionLabel: "Abrir",
    target: { area: "whatsapp", id },
    priority,
    ts: 1000,
  });
  const singleKind = [item("w1", "conversa", 20), item("w2", "conversa", 40)];
  assert.deepEqual(
    diaCore.categoriasPrecisa(singleKind),
    [],
    "categoria única não exibe barra de filtros",
  );

  const mixed = [
    item("w1", "conversa", 20),
    item("e1", "email", 25),
    item("p1", "proposta", 30),
    item("q1", "quadro", 35),
    item("e2", "email", 45),
    item("e3", "email", 46),
    item("e4", "email", 47),
  ];
  assert.deepEqual(diaCore.categoriasPrecisa(mixed), [
    { id: "all", count: 7 },
    { id: "conversa", count: 1 },
    { id: "email", count: 4 },
    { id: "proposta", count: 1 },
    { id: "quadro", count: 1 },
  ]);

  const collapsed = diaCore.filtrarPrecisa(mixed, "all", false);
  assert.equal(collapsed.effectiveFilter, "all");
  assert.equal(collapsed.total, 7);
  assert.equal(collapsed.visible.length, 3);
  assert.equal(collapsed.hiddenCount, 4);

  const emailCollapsed = diaCore.filtrarPrecisa(mixed, "email", false);
  assert.equal(emailCollapsed.effectiveFilter, "email");
  assert.equal(emailCollapsed.total, 4);
  assert.equal(emailCollapsed.visible.length, 3);
  assert.equal(emailCollapsed.hiddenCount, 1);

  const emailExpanded = diaCore.filtrarPrecisa(mixed, "email", true);
  assert.equal(emailExpanded.visible.length, 4);
  assert.equal(emailExpanded.hiddenCount, 0);

  const fallback = diaCore.filtrarPrecisa(mixed, "agente", false);
  assert.equal(
    fallback.effectiveFilter,
    "all",
    "categoria sem itens volta para Tudo",
  );
  assert.equal(fallback.total, 7);
});

test("Meu dia: coluna esquerda usa scrollableRegion único, filtros atualizam contador preservando foco e estado sobrevive a redesenhos", async (t) => {
  finish(t);
  hojeFinish(t);
  setLanguage("pt-BR");
  const now = Date.now();
  // Os compromissos ficam dentro do dia de hoje: perto da meia-noite (CI em UTC) "agora + 25 min" caía amanhã.
  const inicioDoDia = new Date(now);
  inicioDoDia.setHours(0, 0, 0, 0);
  const fimDoDia = new Date(now);
  fimDoDia.setHours(23, 59, 0, 0);
  IlhaInfo.loaded = true;
  IlhaInfo.sources = [{ id: "google", label: "Agenda", state: "ok" }];
  IlhaInfo.events = [
    {
      id: "ev-past",
      source: "google",
      title: "Café anterior",
      startMs: Math.max(now - 3000e3, inicioDoDia.getTime()),
      endMs: Math.max(now - 2400e3, inicioDoDia.getTime() + 60e3),
      allDay: false,
      tz: null,
    },
    {
      id: "ev-next",
      source: "google",
      title: "Revisão da oficina",
      startMs: Math.min(now + 1500e3, fimDoDia.getTime() - 60e3),
      endMs: Math.min(now + 3300e3, fimDoDia.getTime()),
      allDay: false,
      tz: null,
    },
  ];
  fakeRust({
    board: {
      available: true,
      brain: "ok",
      cards: [
        card({
          id: "c1",
          kind: "conversa",
          column: "precisa",
          title: "Lia Valverde",
          draft: "Posso levar.",
        }),
        card({
          id: "e1",
          kind: "email",
          column: "precisa",
          title: "Assunto 1",
          lastTs: now - 1000,
          mail: { sender: "Clara Fontes", subject: "Assunto 1" },
        }),
        card({
          id: "e2",
          kind: "email",
          column: "precisa",
          title: "Assunto 2",
          lastTs: now - 2000,
          mail: { sender: "Davi Ramos", subject: "Assunto 2" },
        }),
        card({
          id: "e3",
          kind: "email",
          column: "precisa",
          title: "Assunto 3",
          lastTs: now - 3000,
          mail: { sender: "Bia Martins", subject: "Assunto 3" },
        }),
        card({
          id: "e4",
          kind: "email",
          column: "precisa",
          title: "Assunto 4",
          lastTs: now - 4000,
          mail: { sender: "Rui Campos", subject: "Assunto 4" },
        }),
        card({
          id: "p1",
          kind: "promessa",
          column: "afazer",
          title: "Enviar proposta",
        }),
      ],
    },
    on: {
      tasks_state: () => snapshot([]),
    },
  });

  const { painel, page } = mount();
  t.after(() => {
    painel.setShown(false);
    State.mode = "compact";
    State.view = "idle";
  });
  painel.setShown(true);
  await flush();

  // Rolagem única em .pn-dia-left com scrollableRegion() e sem scrollableRegion aninhado em .pn-dia-needs-list.
  const left = page.find(".pn-dia-left")[0];
  assert.equal(left.getAttribute("tabindex"), "0");
  assert.equal(left.getAttribute("role"), "region");
  assert.equal(left.getAttribute("aria-label"), "Meu dia");
  const needsList = page.find(".pn-dia-needs-list")[0];
  assert.equal(needsList.getAttribute("tabindex"), null);
  assert.equal(needsList.getAttribute("role"), null);

  // Compromisso destacado aparece primeiro na lista de Agenda de hoje.
  const agendaRows = page.find(".pn-dia-agenda-list")[0].find(".pn-dia-row");
  assert.match(agendaRows[0].textContent, /Revisão da oficina/);

  // Contador numérico no cabeçalho e chips com roving tabindex.
  assert.equal(page.find(".pn-dia-count")[0].textContent, "6");
  const initialChips = page.find(".pn-dia-filter");
  assert.deepEqual(
    initialChips.map((c) => c.textContent),
    ["Tudo", "Conversas", "E-mails", "Quadro"],
  );
  assert.equal(initialChips[0].getAttribute("tabindex"), "0");
  assert.equal(initialChips[1].getAttribute("tabindex"), "-1");
  assert.equal(
    page.find(".pn-dia-needs-list")[0].find(".pn-dia-row").length,
    3,
  );
  assert.equal(page.find(".pn-dia-needs-more")[0].textContent, "Ver mais 3");

  // Selecionar filtro E-mails atualiza lista + contador e preserva foco no chip selecionado.
  const emailChip = initialChips.find(
    (c) => c.getAttribute("data-dia-filter") === "email",
  );
  emailChip.fire("click");
  await flush();
  assert.equal(page.find(".pn-dia-count")[0].textContent, "4");
  assert.equal(
    page.find(".pn-dia-needs-list")[0].find(".pn-dia-row").length,
    3,
  );
  assert.equal(page.find(".pn-dia-needs-more")[0].textContent, "Ver mais 1");
  assert.equal(
    document.activeElement?.getAttribute?.("data-dia-filter"),
    "email",
    "foco permanece no chip selecionado após redesenho",
  );

  // Expandir para Mostrar menos e redesenhar em segundo plano preserva filtro e expansão.
  page.find(".pn-dia-needs-more")[0].fire("click");
  await flush();
  assert.equal(
    page.find(".pn-dia-needs-list")[0].find(".pn-dia-row").length,
    4,
  );
  assert.equal(page.find(".pn-dia-needs-more")[0].textContent, "Mostrar menos");

  // Redesenhar (trocar de aba e voltar) enquanto o painel permanece aberto preserva filtro e expansão.
  painel.select("quadro");
  await flush();
  painel.select("dia");
  await flush();
  assert.equal(
    page.find(".pn-dia-count")[0].textContent,
    "4",
    "filtro persiste após redesenho",
  );
  assert.equal(
    page.find(".pn-dia-needs-list")[0].find(".pn-dia-row").length,
    4,
    "expansão persiste após redesenho",
  );

  // Teclado ArrowRight no chip ativo avança para a próxima categoria (Quadro).
  const activeEmailChip = page
    .find(".pn-dia-filter")
    .find((c) => c.getAttribute("data-dia-filter") === "email");
  activeEmailChip.fire("keydown", { key: "ArrowRight", preventDefault() {} });
  await flush();
  assert.equal(page.find(".pn-dia-count")[0].textContent, "1");
  assert.equal(
    document.activeElement?.getAttribute?.("data-dia-filter"),
    "quadro",
  );

  painel.setShown(false);
});

test("Proposta ambígua inline em Conversas e E-mails: Confirmar só habilita após escolha e grava via confirmProposal", async (t) => {
  finish(t);
  hojeFinish(t);
  setLanguage("pt-BR");
  const now = Date.now();
  const sent = fakeRust({
    board: {
      available: true,
      brain: "ok",
      mailPersonal: true,
      cards: [
        card({
          id: "c-amb",
          kind: "conversa",
          column: "precisa",
          title: "Ana Sintetica",
          draft: null,
        }),
        mailCard({ id: "m-amb", draft: null }),
      ],
    },
    messages: {
      messages: [
        {
          id: "m1",
          fromMe: false,
          from: "Ana",
          text: "Me envia o relatório sexta que vem",
          ts: now - 60e3,
          media: "",
        },
      ],
      more: "",
    },
    body: { text: "Podemos ver semana que vem?", attachments: [] },
    on: {
      tasks_state: () => snapshot([]),
      tasks_propose_from_text: () =>
        proposta({
          title: "Enviar relatório financeiro",
          date_state: "ambiguous",
          due_date: null,
          date_phrase: "sexta que vem",
          time_state: "unspecified",
          due_time: null,
        }),
      tasks_confirm_proposal: (a) =>
        tarefa({ id: "t-inline", text: a.input.text }),
    },
  });
  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();

  button(page, "Criar tarefa").fire("click");
  await flush();
  assert.match(
    page.find(".task-ambiguous-banner")[0].textContent,
    /sexta que vem/,
  );
  let confirm = button(page, "Confirmar tarefa");
  assert.equal(confirm.disabled, true);
  page
    .find(".task-chip")
    .find((b) => b.textContent === "Semana que vem")
    .fire("click");
  page
    .find(".task-chip")
    .find((b) => b.textContent === "14h")
    .fire("click");
  assert.equal(confirm.disabled, false);
  confirm.fire("click");
  await flush();
  let saved = sent.filter(([c]) => c === "tasks_confirm_proposal");
  assert.equal(saved.length, 1);
  assert.equal(saved[0][1].input.due_time, "14:00");
  assert.ok(saved[0][1].input.due_date, "gravou data escolhida na conversa");

  // Agora em E-mails:
  painel.select("email");
  await flush();
  mailRow(page, "Bruno Sintetico").fire("click");
  await flush();
  button(page, "Criar tarefa").fire("click");
  await flush();
  confirm = button(page, "Confirmar tarefa");
  assert.equal(confirm.disabled, true);
  page
    .find(".task-chip")
    .find((b) => b.textContent === "Amanhã")
    .fire("click");
  assert.equal(confirm.disabled, false);
  // Ctrl+Enter dentro do cartão também confirma
  page
    .find(".task-edit-input")[0]
    .fire("keydown", { key: "Enter", ctrlKey: true });
  await flush();
  saved = sent.filter(([c]) => c === "tasks_confirm_proposal");
  assert.equal(saved.length, 2);
  assert.ok(
    !sent.some(([c, a]) => c === "open_settings_window" && a?.page === "tasks"),
  );
});

test("Meu dia: refresh de fundo não perde foco de INPUT.pn-dia-input nem do editor inline; Esc dispensa proposta antes de fechar painel", async (t) => {
  finish(t);
  hojeFinish(t);
  setLanguage("pt-BR");
  let boardRev = 0;
  fakeRust({
    messages: { messages: [], more: "" },
    on: {
      painel_board: () => ({
        available: true,
        brain: "ok",
        cards: boardRev
          ? [card({ id: `c-${boardRev}`, title: `Nova ${boardRev}` })]
          : [],
      }),
      tasks_state: () => snapshot([]),
      tasks_propose_from_text: () =>
        proposta({
          title: "Enviar relatório",
          date_state: "ambiguous",
          due_date: null,
          date_phrase: "sexta que vem",
        }),
    },
  });
  const { painel, page, calls } = mount();
  let tickRefresh = null;
  const origSetInterval = window.setInterval;
  window.setInterval = (fn, ms) => {
    if (ms === REFRESH_MS) tickRefresh = fn;
    return origSetInterval(fn, ms);
  };
  t.after(() => {
    window.setInterval = origSetInterval;
    painel.setShown(false);
  });
  painel.setShown(true);
  await flush();
  assert.equal(typeof tickRefresh, "function", "registrou timer de refresh");
  painel.select("quadro");
  await flush();

  const diaInput = page.find(".pn-q-task-input")[0];
  diaInput.value = "Enviar relatório sexta que vem";
  diaInput.fire("input");
  diaInput.focus();
  assert.equal(document.activeElement, diaInput);

  // Simula chegada de novos dados no timer de 20s enquanto pn-dia-input tem foco:
  boardRev = 1;
  tickRefresh();
  await flush();
  assert.equal(
    document.activeElement,
    diaInput,
    "refresh de fundo não redesenha nem perde foco de pn-dia-input",
  );
  assert.equal(page.find(".pn-dia-input")[0], diaInput);

  // Abre proposta ambígua:
  button(page, "Propor").fire("click");
  await flush();
  const propTitle = page.find(".task-edit-input")[0];
  assert.ok(propTitle, "proposta inline abriu");
  propTitle.focus();

  // Outro refresh de fundo enquanto foco está dentro do editor inline:
  boardRev = 2;
  tickRefresh();
  await flush();
  assert.equal(
    document.activeElement,
    propTitle,
    "refresh de fundo não destrói nem perde foco do editor inline",
  );

  // Primeiro Esc: dispensa proposta, mantém st.diaText, devolve foco a .pn-dia-input e mantém painel aberto.
  const pressEsc = () =>
    keyHandlers.at(-1)({
      key: "Escape",
      stopImmediatePropagation() {},
      preventDefault() {},
    });
  pressEsc();
  assert.equal(calls.close, 0, "primeiro Esc não fecha o painel");
  assert.equal(page.find(".pn-dia-prop").length, 0, "proposta foi dispensada");
  const restoredInput = page.find(".pn-dia-input")[0];
  assert.equal(
    restoredInput.value || restoredInput.getAttribute("value"),
    "Enviar relatório sexta que vem",
    "rascunho diaText preservado",
  );
  assert.equal(
    document.activeElement,
    restoredInput,
    "foco restaurado em .pn-dia-input",
  );

  // Segundo Esc: fecha o painel.
  pressEsc();
  assert.equal(calls.close, 1, "segundo Esc fecha o painel");
});

test("a faixa Hoje redesenhada pelo refresh de 20 s mantém o foco em Pergunte ao Lumen", async (t) => {
  finish(t);
  hojeFinish(t);
  setLanguage("pt-BR");
  let boardRev = 0;
  fakeRust({
    messages: { messages: [], more: "" },
    on: {
      painel_board: () => ({
        available: true,
        brain: "ok",
        cards: boardRev
          ? [card({ id: `c-${boardRev}`, title: `Nova ${boardRev}` })]
          : [],
      }),
    },
  });
  const { painel, page } = mount();
  let tickRefresh = null;
  const origSetInterval = window.setInterval;
  window.setInterval = (fn, ms) => {
    if (ms === REFRESH_MS) tickRefresh = fn;
    return origSetInterval(fn, ms);
  };
  t.after(() => {
    window.setInterval = origSetInterval;
    painel.setShown(false);
  });
  painel.setShown(true);
  await flush();
  assert.equal(typeof tickRefresh, "function", "registrou timer de refresh");

  const ask = page.find(".pn-ask")[0];
  ask.focus();
  assert.equal(document.activeElement, ask);

  boardRev = 1;
  tickRefresh();
  await flush();
  assert.ok(
    document.activeElement?.classList.contains("pn-ask"),
    "o foco continua em Pergunte ao Lumen depois do refresh",
  );
  assert.equal(document.activeElement, page.find(".pn-ask")[0]);
});

test("Meu dia: Quadro troca para a aba interna Quadro sem abrir Ajustes do Hub, preservando Conectar agenda", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const { IlhaInfo } = await import("../src/core/ilha-info.ts");
  const beforeLoaded = IlhaInfo.loaded;
  const beforeSources = IlhaInfo.sources;
  const beforeEvents = IlhaInfo.events;
  t.after(() => {
    IlhaInfo.loaded = beforeLoaded;
    IlhaInfo.sources = beforeSources;
    IlhaInfo.events = beforeEvents;
  });
  IlhaInfo.loaded = true;
  IlhaInfo.sources = [];
  IlhaInfo.events = [];
  const sent = fakeRust({
    board: {
      available: true,
      brain: "ok",
      cards: [
        card({
          id: "p1",
          kind: "promessa",
          column: "afazer",
          title: "Enviar proposta sintética",
          summary: "Prometeu enviar até sexta.",
        }),
      ],
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();
  assert.equal(painel.area(), "dia");
  button(page, "Conectar agenda").fire("click");
  await flush();
  assert.ok(
    sent.some(([c, a]) => c === "open_settings_window" && a?.page === "agenda"),
    "Conectar agenda continua abrindo Ajustes na página agenda",
  );
  const openBtn = button(page.find(".pn-dia-needs")[0], "Quadro");
  assert.equal(
    openBtn.getAttribute("aria-label"),
    "Abrir no quadro: Enviar proposta sintética, Quadro · A fazer · Prometeu enviar até sexta.",
  );
  openBtn.fire("click");
  await flush();
  assert.equal(painel.area(), "quadro");
  assert.ok(
    !sent.some(
      ([c, a]) => c === "open_settings_window" && a?.page === "kanban",
    ),
    "Quadro não dispara open_settings_window para kanban",
  );
  painel.setShown(false);
});

test("montagem preguiçosa: buildPainel com State já em expanded/painel renderiza Meu dia sem novo State.notify()", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({
    board: {
      available: true,
      brain: "ok",
      cards: [
        card({
          id: "p1",
          kind: "promessa",
          column: "afazer",
          title: "Pendência na primeira abertura",
        }),
      ],
    },
  });
  State.mode = "expanded";
  State.view = "painel";
  const { painel, page } = mount();
  await flush();
  assert.equal(painel.area(), "dia");
  assert.equal(painel.timers(), 1);
  assert.ok(
    page.find(".pn-tabs")[0].children.length > 0,
    ".pn-tabs preenchido na montagem preguiçosa",
  );
  assert.ok(
    page.querySelector("#pn-body").children.length > 0,
    "#pn-body preenchido na montagem preguiçosa",
  );
  assert.match(page.textContent, /Pendência na primeira abertura/);
  painel.setShown(false);
});

test("assinaturas puras por aba e de contadores do cabeçalho separam mudanças por área", () => {
  const waCard = card({ id: "wa-1", title: "Ana Sintetica" });
  const emCard = mailCard({ id: "em-1", title: "Bruno Sintetico" });
  const sessCard = card({
    id: "se-1",
    kind: "sessao",
    title: "Sessão sintética",
    draft: null,
  });
  const baseBoard = {
    available: true,
    brain: "ok",
    cards: [waCard, emCard, sessCard],
  };
  const baseData = {
    board: baseBoard,
    mailState: "ok",
    proposals: [],
  };
  const proposal = {
    id: "prop-1",
    estado: "awaiting",
    tipo: "revisor",
    repo: "dono/repo",
    alvo: "#1",
    titulo: "Proposta sintética",
    corpo: "Texto",
    diff: null,
    aviso: null,
    terminou: true,
    criadoMs: 1,
    prazoMs: 2,
    recibo: null,
  };

  // Mudar proposals ou mailState não altera a assinatura de whatsapp, quadro ou agentes.
  const changedMailOnly = {
    ...baseData,
    mailState: "semTriagem",
  };
  const changedOther = {
    ...baseData,
    mailState: "semTriagem",
    proposals: [proposal],
  };
  assert.equal(
    core.tabRenderSignature("whatsapp", baseData),
    core.tabRenderSignature("whatsapp", changedOther),
  );
  assert.equal(
    core.tabRenderSignature("quadro", baseData),
    core.tabRenderSignature("quadro", changedOther),
  );
  assert.equal(
    core.tabRenderSignature("dia", baseData),
    core.tabRenderSignature("dia", changedMailOnly),
  );
  assert.notEqual(
    core.tabRenderSignature("dia", baseData),
    core.tabRenderSignature("dia", changedOther),
  );
  assert.equal(
    core.tabRenderSignature("agentes", baseData),
    core.tabRenderSignature("agentes", changedOther),
  );
  // Mas altera a assinatura de email e github.
  assert.notEqual(
    core.tabRenderSignature("email", baseData),
    core.tabRenderSignature("email", changedOther),
  );
  assert.notEqual(
    core.tabRenderSignature("github", baseData),
    core.tabRenderSignature("github", changedOther),
  );

  // Mudar apenas um cartão de e-mail não altera a assinatura da aba whatsapp nem da aba agentes.
  const withNewMail = {
    ...baseData,
    board: {
      ...baseBoard,
      cards: [...baseBoard.cards, mailCard({ id: "em-2", title: "Carla" })],
    },
  };
  assert.equal(
    core.tabRenderSignature("whatsapp", baseData),
    core.tabRenderSignature("whatsapp", withNewMail),
  );
  assert.equal(
    core.tabRenderSignature("agentes", baseData),
    core.tabRenderSignature("agentes", withNewMail),
  );
  assert.notEqual(
    core.tabRenderSignature("email", baseData),
    core.tabRenderSignature("email", withNewMail),
  );

  // A assinatura dos contadores do cabeçalho só muda quando um contador muda.
  assert.equal(
    core.headerBadgeSignature(core.hojeCounts(1, 0, 2, 0, 3)),
    core.headerBadgeSignature(core.hojeCounts(1, 0, 2, 0, 3)),
  );
  assert.notEqual(
    core.headerBadgeSignature(core.hojeCounts(1, 0, 2, 0, 3)),
    core.headerBadgeSignature(core.hojeCounts(2, 0, 2, 0, 3)),
  );
});

test("o timer de 20 s nas abas inativas não dispara nenhum comando do WhatsApp mesmo com conversa selecionada", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const { WhatsApp } = await import("../src/core/whatsapp.ts");
  const prevWa = WhatsApp.view;
  t.after(() => {
    WhatsApp.view = prevWa;
    mock.timers.reset();
  });
  WhatsApp.view = {
    on: true,
    link: { state: "connected", error: null },
    conversations: [],
    sending: false,
    sendError: null,
    silencedUntil: 0,
  };
  const liveChat = {
    id: "5500000000001@s.whatsapp.net",
    name: "Ana Sintetica",
    isGroup: false,
    lastActivity: 1_700_000_000_000,
    unread: 1,
    last: null,
  };
  const sent = fakeRust({
    board: {
      available: true,
      brain: "ok",
      cards: [card({ id: "wa-card-1", title: "Bia Sintetica" })],
    },
    on: {
      painel_messages: () => ({ messages: [], more: "" }),
      painel_wa_chats: () => [liveChat],
      painel_wa_conversation: ({ chat }) => ({
        id: chat,
        name: "Ana Sintetica",
        isGroup: false,
        messages: [],
      }),
      ajudantes_propostas: () => [],
      whatsapp_ignored: () => [],
    },
  });
  mock.timers.enable({ apis: ["setInterval"] });
  const { painel } = mount();
  t.after(() => painel.setShown(false));
  painel.select("whatsapp");
  painel.setShown(true);
  await flush();
  await flush();

  const waCommands = new Set([
    "painel_wa_chats",
    "painel_wa_conversation",
    "painel_messages",
  ]);
  for (const tab of ["dia", "quadro", "email", "agentes", "github"]) {
    painel.select(tab);
    await flush();
    await flush();
    const mark = sent.length;
    mock.timers.tick(REFRESH_MS);
    await flush();
    await flush();
    const ticked = sent.slice(mark).map(([cmd]) => cmd);
    const leaked = ticked.filter((cmd) => waCommands.has(cmd));
    assert.deepEqual(
      leaked,
      [],
      `aba ${tab} não deve chamar comandos do WhatsApp no tick de 20 s`,
    );
    if (tab === "github") {
      assert.deepEqual(ticked, ["ajudantes_propostas"]);
    } else if (tab === "dia") {
      assert.deepEqual(ticked.sort(), ["ajudantes_propostas", "painel_board"]);
    } else if (tab === "email") {
      assert.deepEqual(ticked.sort(), ["painel_board", "painel_mail_state"]);
    } else {
      assert.deepEqual(ticked, ["painel_board"]);
    }
  }
});

test("na aba Conversas com conversa ao vivo selecionada, o tick de 20 s não duplica painel_wa_conversation", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const { WhatsApp } = await import("../src/core/whatsapp.ts");
  const prevWa = WhatsApp.view;
  t.after(() => {
    WhatsApp.view = prevWa;
    mock.timers.reset();
  });
  WhatsApp.view = {
    on: true,
    link: { state: "connected", error: null },
    conversations: [],
    sending: false,
    sendError: null,
    silencedUntil: 0,
  };
  let convCalls = 0;
  let chatCalls = 0;
  fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    on: {
      painel_wa_chats: () => {
        chatCalls++;
        return [
          {
            id: "5500000000001@s.whatsapp.net",
            name: "Ana Sintetica",
            isGroup: false,
            lastActivity: 1_700_000_000_000,
            unread: 0,
            last: null,
          },
        ];
      },
      painel_wa_conversation: ({ chat }) => {
        convCalls++;
        return {
          id: chat,
          name: "Ana Sintetica",
          isGroup: false,
          messages: [],
        };
      },
      whatsapp_ignored: () => [],
    },
  });
  mock.timers.enable({ apis: ["setInterval"] });
  const { painel } = mount();
  t.after(() => painel.setShown(false));
  painel.select("whatsapp");
  painel.setShown(true);
  await flush();
  await flush();
  assert.equal(painel.timers(), 2, "timer de 20 s e timer ao vivo de 5 s");
  assert.equal(convCalls, 1, "uma leitura inicial ao abrir em Conversas");

  convCalls = 0;
  chatCalls = 0;
  mock.timers.tick(REFRESH_MS);
  await flush();
  await flush();
  assert.equal(
    convCalls,
    REFRESH_MS / core.LIVE_CHAT_MS,
    "exatamente 1 leitura por intervalo de 5 s (4 em 20 s), sem duplicação do refresh()",
  );
  assert.equal(chatCalls, 1, "lista de conversas lida uma vez no tick de 20 s");
});

test("mudanças de outra aba não reconstroem o corpo da aba ativa, mas atualizam o contador das abas", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const { WhatsApp } = await import("../src/core/whatsapp.ts");
  const prevWa = WhatsApp.view;
  const prevMail = State.integrations["integration_mail"];
  t.after(() => {
    WhatsApp.view = prevWa;
    State.integrations["integration_mail"] = prevMail;
    mock.timers.reset();
  });
  WhatsApp.view = {
    on: true,
    link: { state: "connected", error: null },
    conversations: [],
    sending: false,
    sendError: null,
    silencedUntil: 0,
  };
  State.integrations["integration_mail"] = {
    configured: true,
    data: {
      messages: [
        {
          id: "m-1",
          senderName: "Bruno Sintetico",
          address: "bruno@sintetico.test",
          subject: "Orçamento sintético",
          date: 1_700_000_000_000,
          unread: true,
        },
        {
          id: "m-2",
          senderName: "Carla Sintetica",
          address: "carla@sintetico.test",
          subject: "Retorno sintético",
          date: 1_700_000_001_000,
          unread: true,
        },
      ],
    },
  };
  let boardState = {
    available: true,
    brain: "ok",
    cards: [card({ id: "wa-1", title: "Ana Sintetica" })],
  };
  let mailStateValue = "ok";
  let proposalsValue = [];
  fakeRust({
    on: {
      painel_board: () => boardState,
      painel_mail_state: () => mailStateValue,
      ajudantes_propostas: () => proposalsValue,
      painel_wa_chats: () => [],
      painel_messages: () => ({ messages: [], more: "" }),
      whatsapp_ignored: () => [],
    },
  });
  mock.timers.enable({ apis: ["setInterval"] });
  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.select("whatsapp");
  painel.setShown(true);
  await flush();
  await flush();

  // Na aba whatsapp: muda mailState, proposals e entra um cartão de e-mail no quadro (que muda o badge de E-mails de 2 para 1).
  const body = page.querySelector("#pn-body");
  const waChildBefore = body.children[0];
  const emailBadge = () =>
    page.find(".pn-tab")[3].find(".pn-tab-badge")[0]?.textContent ?? null;
  assert.equal(emailBadge(), "2");

  mailStateValue = "semTriagem";
  proposalsValue = [{ id: "p-1", estado: "awaiting" }];
  boardState = {
    available: true,
    brain: "ok",
    cards: [
      card({ id: "wa-1", title: "Ana Sintetica" }),
      mailCard({ id: "em-1" }),
    ],
  };
  mock.timers.tick(REFRESH_MS);
  await flush();
  await flush();
  assert.equal(
    body.children[0],
    waChildBefore,
    "o corpo da aba Conversas não é reconstruído quando só dados de E-mail/GitHub mudam",
  );
  assert.equal(
    emailBadge(),
    "1",
    "o contador da aba E-mails atualiza via drawTabs() mesmo sem redesenhar o corpo",
  );

  // Na aba quadro: mudar apenas mailState e proposals não reconstrói o corpo.
  painel.select("quadro");
  await flush();
  const quadroChildBefore = body.children[0];
  mailStateValue = "semConta";
  proposalsValue = [{ id: "p-2", estado: "awaiting" }];
  mock.timers.tick(REFRESH_MS);
  await flush();
  await flush();
  assert.equal(
    body.children[0],
    quadroChildBefore,
    "o corpo da aba Quadro não é reconstruído quando só mailState/proposals mudam",
  );
});

test("select() carrega imediatamente os dados sob demanda ao trocar para whatsapp, email ou github", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const { WhatsApp } = await import("../src/core/whatsapp.ts");
  const prevWa = WhatsApp.view;
  t.after(() => {
    WhatsApp.view = prevWa;
  });
  WhatsApp.view = {
    on: true,
    link: { state: "connected", error: null },
    conversations: [],
    sending: false,
    sendError: null,
    silencedUntil: 0,
  };
  const sent = fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    mail: "semTriagem",
    on: {
      painel_wa_chats: () => [
        {
          id: "5500000000001@s.whatsapp.net",
          name: "Ana Sintetica",
          isGroup: false,
          lastActivity: 1_700_000_000_000,
          unread: 0,
          last: null,
        },
      ],
      painel_wa_conversation: ({ chat }) => ({
        id: chat,
        name: "Ana Sintetica",
        isGroup: false,
        messages: [],
      }),
      ajudantes_propostas: () => [],
      whatsapp_ignored: () => [],
    },
  });
  const { painel } = mount();
  t.after(() => painel.setShown(false));
  // Começa em dia (sem leituras de whatsapp, email ou github).
  painel.select("dia");
  painel.setShown(true);
  await flush();
  await flush();

  let mark = sent.length;
  painel.select("email");
  await flush();
  assert.ok(
    sent.slice(mark).some(([cmd]) => cmd === "painel_mail_state"),
    "select('email') dispara painel_mail_state imediatamente",
  );

  mark = sent.length;
  painel.select("github");
  await flush();
  assert.ok(
    sent.slice(mark).some(([cmd]) => cmd === "ajudantes_propostas"),
    "select('github') dispara ajudantes_propostas imediatamente",
  );

  mark = sent.length;
  painel.select("whatsapp");
  await flush();
  await flush();
  const waOnSwitch = sent.slice(mark).map(([cmd]) => cmd);
  assert.ok(
    waOnSwitch.includes("painel_wa_chats"),
    "select('whatsapp') dispara painel_wa_chats imediatamente",
  );
  assert.equal(
    waOnSwitch.filter((cmd) => cmd === "painel_wa_conversation").length,
    1,
    "select('whatsapp') dispara uma leitura única de painel_wa_conversation",
  );
});

test("benchmark de regressão: contagem de IPCs e reconstruções de DOM por tick de 20 s nas seis abas", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const { WhatsApp } = await import("../src/core/whatsapp.ts");
  const prevWa = WhatsApp.view;
  t.after(() => {
    WhatsApp.view = prevWa;
    mock.timers.reset();
  });
  WhatsApp.view = {
    on: true,
    link: { state: "connected", error: null },
    conversations: [],
    sending: false,
    sendError: null,
    silencedUntil: 0,
  };
  let tickNum = 0;
  const sent = fakeRust({
    on: {
      painel_board: () => ({ available: true, brain: "ok", cards: [] }),
      painel_mail_state: () => (tickNum % 2 === 0 ? "ok" : "semTriagem"),
      ajudantes_propostas: () => [
        {
          id: `p-${tickNum}`,
          estado: "awaiting",
          tipo: "revisor",
          repo: "dono/repo",
          alvo: "#1",
          titulo: "Proposta",
          corpo: "",
          diff: null,
          aviso: null,
          terminou: true,
          criadoMs: 1,
          prazoMs: 2,
          recibo: null,
        },
      ],
      painel_wa_chats: () => [
        {
          id: "5500000000001@s.whatsapp.net",
          name: "Ana Sintetica",
          isGroup: false,
          lastActivity: 1_700_000_000_000,
          unread: 1,
          last: null,
        },
      ],
      painel_wa_conversation: ({ chat }) => ({
        id: chat,
        name: "Ana Sintetica",
        isGroup: false,
        messages: [],
      }),
      whatsapp_ignored: () => [],
    },
  });
  mock.timers.enable({ apis: ["setInterval"] });
  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  await flush();

  const body = page.querySelector("#pn-body");
  const expected = {
    dia: { totalIpc: 2, rebuilt: true },
    quadro: { totalIpc: 1, rebuilt: false },
    whatsapp: { totalIpc: 6, rebuilt: false },
    email: { totalIpc: 2, rebuilt: true },
    agentes: { totalIpc: 1, rebuilt: false },
    github: { totalIpc: 1, rebuilt: true },
  };
  for (const tab of core.AREAS) {
    painel.select(tab);
    await flush();
    await flush();
    const beforeNode = body.children[0];
    const mark = sent.length;
    tickNum++;
    mock.timers.tick(REFRESH_MS);
    await flush();
    await flush();
    const ticked = sent.slice(mark);
    const rebuilt = body.children[0] !== beforeNode;
    assert.equal(
      ticked.length,
      expected[tab].totalIpc,
      `aba ${tab}: total de IPCs no tick de 20 s`,
    );
    assert.equal(
      rebuilt,
      expected[tab].rebuilt,
      `aba ${tab}: reconstrução de DOM no tick de 20 s`,
    );
  }
});

test("Conversas: busca filtra Esperando você, Em andamento e Recentes (título, resumo e última mensagem) e exibe .pn-nomatch quando zera", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({
    messages: { messages: [], more: "" },
    board: {
      available: true,
      brain: "ok",
      cards: [
        card({
          id: "w-1",
          title: "Clara Sintetica",
          column: "precisa",
          summary: "Cobrança do aluguel de março",
        }),
        card({
          id: "w-2",
          title: "Pedro Sintetico",
          column: "afazer",
          summary: "Orçamento da reforma da cozinha",
        }),
      ],
    },
    on: {
      painel_wa_chats: () => [
        {
          id: "lucia-sintetica@c.us",
          name: "Lucia Sintetica",
          isGroup: false,
          lastActivity: Date.now() - 60_000,
          unread: 1,
          last: {
            id: "m1",
            chat: "lucia-sintetica@c.us",
            sender: "lucia-sintetica@c.us",
            senderName: "Lucia",
            text: "Levei o bolo de cenoura",
            media: { kind: "none" },
            date: Date.now() - 60_000,
            fromMe: false,
            mentionsMe: false,
          },
        },
      ],
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();

  const search = page.find(".pn-search")[0];
  assert.ok(search, "campo de busca visível em Conversas");
  assert.equal(page.find(".pn-row").length, 3);

  // Filtra por resumo do cartão em Esperando você
  search.value = "aluguel";
  search.fire("input");
  assert.equal(page.find(".pn-row").length, 1);
  assert.match(page.find(".pn-row")[0].textContent, /Clara Sintetica/);

  // Filtra por resumo do cartão em Em andamento
  search.value = "reforma";
  search.fire("input");
  assert.equal(page.find(".pn-row").length, 1);
  assert.match(page.find(".pn-row")[0].textContent, /Pedro Sintetico/);

  // Filtra por última mensagem de Recentes
  search.value = "cenoura";
  search.fire("input");
  assert.equal(page.find(".pn-row").length, 1);
  assert.match(page.find(".pn-row")[0].textContent, /Lucia Sintetica/);

  // Termo inexistente zera todas as seções e exibe .pn-nomatch
  search.value = "termo-inexistente-xyz";
  search.fire("input");
  assert.equal(page.find(".pn-row").length, 0);
  assert.equal(page.find(".pn-nomatch").length, 1);
  painel.setShown(false);
});

test("Conversas sem Recentes: busca inexistente filtra cartões e exibe .pn-nomatch", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({
    messages: { messages: [], more: "" },
    board: {
      available: true,
      brain: "ok",
      cards: [
        card({
          id: "w-only",
          title: "Bruno Sintetico",
          column: "precisa",
          summary: "Resumo único",
        }),
      ],
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();

  const search = page.find(".pn-search")[0];
  search.value = "nada-bate";
  search.fire("input");
  assert.equal(page.find(".pn-row").length, 0);
  assert.equal(page.find(".pn-nomatch").length, 1);
  painel.setShown(false);
});

test("E-mails: busca acima dos chips filtra remetente, assunto e etiqueta junto com filtros e exibe .pn-nomatch", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const now = Date.now();
  State.integrations.integration_mail = {
    configured: true,
    loaded: true,
    error: null,
    data: {
      messages: [
        {
          id: "m-1",
          senderName: "Carla Sintetica",
          address: "carla@example.test",
          subject: "Fatura de energia",
          date: now - 10_000,
          unread: true,
        },
        {
          id: "m-2",
          senderName: "Diego Sintetico",
          address: "diego@example.test",
          subject: "Convite de almoço",
          date: now - 20_000,
          unread: true,
        },
      ],
    },
  };
  fakeRust({
    board: {
      available: true,
      brain: "ok",
      cards: [
        mailCard({
          id: "mc-1",
          title: "Elena Sintetica",
          draft: "Rascunho pronto de resposta",
          mail: { sender: "Elena Sintetica", subject: "Contrato anual" },
        }),
      ],
    },
    on: {
      mail_classify: () => ({
        items: [
          {
            message: {
              id: "m-1",
              senderName: "Carla Sintetica",
              address: "carla@example.test",
              subject: "Fatura de energia",
              date: now - 10_000,
              unread: true,
            },
            category: "importante",
            recommend: "ler",
            reason: "Vence amanhã",
          },
        ],
        note: null,
      }),
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("email");
  await flush();

  // Campo de busca aparece acima dos chips de filtro na lista esquerda.
  const listPane = page.find(".pn-list")[0];
  const children = listPane.children;
  const searchIdx = children.findIndex((el) =>
    el.classList.contains("pn-search-wrap"),
  );
  const chipsIdx = children.findIndex((el) =>
    el.classList.contains("pn-mail-filters"),
  );
  assert.ok(searchIdx >= 0 && chipsIdx > searchIdx, "busca acima dos chips");

  // Rodar triagem para ter etiquetas disponíveis na lista.
  button(page, "Fazer triagem").fire("click");
  await flush();

  const search = page.find(".pn-search")[0];
  // Filtra por remetente
  search.value = "Elena";
  search.fire("input");
  assert.equal(page.find(".pn-mail").length, 1);
  assert.match(page.find(".pn-mail")[0].textContent, /Contrato anual/);

  // Filtra por assunto
  search.value = "almoço";
  search.fire("input");
  assert.equal(page.find(".pn-mail").length, 1);
  assert.match(page.find(".pn-mail")[0].textContent, /Diego Sintetico/);

  // Filtra por etiqueta da triagem ("Importante")
  search.value = "Importante";
  search.fire("input");
  assert.equal(page.find(".pn-mail").length, 1);
  assert.match(page.find(".pn-mail")[0].textContent, /Fatura de energia/);

  // Termo inexistente zera a lista e mostra .pn-nomatch
  search.value = "inexistente-xyz";
  search.fire("input");
  assert.equal(page.find(".pn-mail").length, 0);
  assert.equal(page.find(".pn-nomatch").length, 1);
  painel.setShown(false);
});

test("GitHub: contador na aba reflete pendências, detalhe usa h2 único, perfil tem botão único e Ver atividade volta", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const proposta = {
    id: "p-1",
    ajudante: "revisor",
    acaoId: "comentar_pr",
    repo: "sint/app",
    numero: 12,
    titulo: "Revisão do PR 12",
    corpo: "Sugestão sintética",
    diff: "",
    podeAbrirPr: false,
    aviso: "",
    terminou: true,
    agente: "codex",
    estado: "awaiting",
    criadoMs: 1,
    prazoMs: 2,
    recibo: null,
  };
  const sent = fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    on: { ajudantes_propostas: () => [proposta] },
  });
  State.integrations.integration_github = ghInfo();
  const { painel, page } = mount();
  painel.setShown(true);
  await flush();

  // Badge da aba GitHub: 1 PR falhando + 1 toReview + 1 mainCI falhando + 1 proposta awaiting = 4.
  const ghTab = page
    .find(".pn-tab")
    .find((b) => b.textContent.includes("GitHub"));
  assert.equal(
    ghTab.find(".pn-tab-badge")[0]?.textContent,
    "4",
    "badge da aba GitHub soma falhas de CI, toReview e propostas pendentes",
  );

  painel.select("github");
  await flush();

  // Atividade: exatamente 1 <h2> no detalhe e apenas 1 botão de perfil com login + rótulo.
  const detail = () => page.find(".pn-detail")[0];
  assert.equal(detail().find("h2").length, 1);
  assert.equal(detail().find("h2")[0].textContent, "Sua atividade");
  const profileButtons = detail().find(".pn-gh-profile")[0].find("button");
  assert.equal(profileButtons.length, 1, "apenas um botão de perfil");
  assert.match(profileButtons[0].textContent, /dona-sintetica/);
  assert.match(profileButtons[0].textContent, /Perfil no GitHub/);

  // Selecionar PR: exatamente 1 <h2>, aria-current="true" na linha ativa e chip ci-failure.
  const prRow = page
    .find(".pn-row")
    .find((b) => b.textContent.includes("Ajusta o cadastro sintético"));
  prRow.fire("click");
  await flush();
  assert.equal(detail().find("h2").length, 1);
  assert.equal(
    detail().find("h2")[0].textContent,
    "Ajusta o cadastro sintético",
  );
  const activePrRow = page
    .find(".pn-row")
    .find((el) => el.classList.contains("on"));
  assert.equal(activePrRow.getAttribute("aria-current"), "true");
  assert.equal(
    activePrRow
      .find(".pn-gh-chip")
      .filter((el) => el.classList.contains("ci-failure")).length,
    1,
  );

  // Botão Ver atividade volta para Sua atividade.
  button(page, "Ver atividade").fire("click");
  await flush();
  assert.equal(detail().find("h2")[0].textContent, "Sua atividade");

  // Selecionar repo: exatamente 1 <h2>.
  const repoRow = page
    .find(".pn-row")
    .find(
      (b) => b.textContent.includes("app") && b.textContent.includes("main"),
    );
  repoRow.fire("click");
  await flush();
  assert.equal(detail().find("h2").length, 1);

  // Busca no GitHub filtra e mostra .pn-nomatch quando nada bate.
  const ghSearch = page.find(".pn-search")[0];
  ghSearch.value = "nada-no-github";
  ghSearch.fire("input");
  assert.equal(page.find(".pn-row").length, 0);
  assert.equal(page.find(".pn-nomatch").length, 1);

  // Desconectado: exatamente 1 <h2> e nenhum input.
  delete State.integrations.integration_github;
  painel.sync();
  await flush();
  assert.equal(page.find(".pn-detail")[0].find("h2").length, 1);
  assert.equal(page.find("input").length, 0);
  assert.ok(!sent.some(([c]) => c === "open_url"));
  painel.setShown(false);
});

test("Triagem de E-mails: Abrir exibe mensagem no painel sem disparar mail_open e chips/linhas expõem ARIA válido", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const now = Date.now();
  const msg = {
    id: "tri-1",
    senderName: "Marina Sintetica",
    address: "marina@example.test",
    subject: "Aprovação do cronograma",
    date: now - 5_000,
    unread: true,
  };
  State.integrations.integration_mail = {
    configured: true,
    loaded: true,
    error: null,
    data: { messages: [msg] },
  };
  const sent = fakeRust({
    messages: { messages: [], more: "" },
    board: {
      available: true,
      brain: "ok",
      cards: [
        card({ id: "wa-1", title: "Lucas Sintetico", column: "precisa" }),
      ],
    },
    on: {
      mail_classify: () => ({
        items: [
          {
            message: msg,
            category: "importante",
            recommend: "ler",
            reason: "Precisa de retorno hoje",
          },
        ],
        note: null,
      }),
      mail_detail: () => ({
        text: "Corpo completo carregado no painel.",
        attachments: [],
      }),
      mail_open: () => true,
    },
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("whatsapp");
  await flush();

  // Em Conversas, linha selecionada (cardRow) tem aria-current="true".
  const cardBtn = page.find(".pn-row")[0];
  cardBtn.fire("click");
  await flush();
  assert.equal(
    page
      .find(".pn-row")
      .find((el) => el.classList.contains("on"))
      .getAttribute("aria-current"),
    "true",
  );

  // Em E-mails -> inboxView: chips de remetentes têm aria-pressed.
  painel.select("email");
  await flush();
  const senderChips = page.find(".pn-senders")[0].find(".pn-chip");
  assert.ok(senderChips.length > 0);
  assert.equal(senderChips[0].getAttribute("aria-pressed"), "false");
  senderChips[0].fire("click");
  await flush();
  const activeSenderChip = page
    .find(".pn-senders")[0]
    .find(".pn-chip")
    .find((el) => el.classList.contains("on"));
  assert.equal(activeSenderChip.getAttribute("aria-pressed"), "true");
  // Desmarca o filtro de remetente.
  activeSenderChip.fire("click");
  await flush();

  // Em E-mails -> triageView: todos os chips têm aria-pressed.
  button(page, "Fazer triagem").fire("click");
  await flush();
  const triageChips = page.find(".pn-detail")[0].find(".pn-chip");
  assert.equal(triageChips.length, 3);
  assert.equal(triageChips[0].getAttribute("aria-pressed"), "true");
  assert.equal(triageChips[1].getAttribute("aria-pressed"), "false");
  assert.equal(triageChips[2].getAttribute("aria-pressed"), "false");

  // Clicar em Abrir na triagem abre a mensagem no painel SEM chamar mail_open.
  const openBtn = page
    .find(".pn-triage-row")[0]
    .find("button")
    .find((b) => b.textContent === "Abrir");
  openBtn.fire("click");
  await flush();
  assert.equal(
    sent.filter(([c]) => c === "mail_open").length,
    0,
    "Abrir na triagem não dispara mail_open externo",
  );
  assert.match(page.textContent, /Corpo completo carregado no painel\./);
  assert.equal(
    page
      .find(".pn-mail")
      .find((el) => el.classList.contains("on"))
      .getAttribute("aria-current"),
    "true",
    "mailRow ativa define aria-current=true",
  );

  // Botão secundário Abrir na visão da mensagem continua abrindo externamente.
  const externalOpen = page
    .find(".pn-detail")[0]
    .find("button")
    .find((b) => b.textContent === "Abrir");
  externalOpen.fire("click");
  await flush();
  assert.equal(
    sent.filter(([c]) => c === "mail_open").length,
    1,
    "ação secundária na mensagem dispara mail_open",
  );
  painel.setShown(false);
});

test("primitivos acessíveis de acessibilidade.ts montam rótulos, headings e grupos nomeados sem HTML", () => {
  // itemActionLabel
  assert.equal(
    itemActionLabel("Concluir", "  Revisar contrato  "),
    "Concluir: Revisar contrato",
  );
  assert.equal(itemActionLabel("Concluir", "   "), "Concluir");
  assert.equal(itemActionLabel("Mover para…", ""), "Mover para…");

  // paneHead com e sem ícone
  const headWithIcon = paneHead("<b>Sessões</b>", "M12 2v20", 20);
  assert.equal(headWithIcon.className, "pn-pane-head");
  assert.equal(headWithIcon.find("SVG").length, 1);
  assert.equal(headWithIcon.find("SVG")[0].getAttribute("width"), "20");
  const h2 = headWithIcon.find("H2");
  assert.equal(h2.length, 1);
  assert.equal(h2[0].className, "pn-pane-title");
  assert.equal(h2[0].textContent, "<b>Sessões</b>");
  assert.equal(h2[0].find("B").length, 0);

  const headNoIcon = paneHead("Sem ícone", null);
  assert.equal(headNoIcon.find("SVG").length, 0);
  assert.equal(headNoIcon.find("H2")[0].textContent, "Sem ícone");

  // sectionHeading com e sem contagem (incluindo 0)
  const secWithCount = sectionHeading("Meus PRs", 0);
  assert.equal(secWithCount.className, "pn-group");
  assert.equal(secWithCount.find("H3").length, 1);
  assert.equal(secWithCount.find("H3")[0].textContent, "Meus PRs");
  assert.equal(secWithCount.find(".pn-group-count").length, 1);
  assert.equal(secWithCount.find(".pn-group-count")[0].textContent, "0");

  const secNoCount = sectionHeading("Tokens de hoje");
  assert.equal(secNoCount.find("H3")[0].textContent, "Tokens de hoje");
  assert.equal(secNoCount.find(".pn-group-count").length, 0);

  // filterGroup com role="group" e aria-label obrigatório
  const grp = filterGroup(
    "Filtros da triagem",
    "pn-chips",
    h("button", { type: "button", text: "Todas" }),
    null,
    h("button", { type: "button", text: "Importantes" }),
  );
  assert.equal(grp.className, "pn-chips");
  assert.equal(grp.getAttribute("role"), "group");
  assert.equal(grp.getAttribute("aria-label"), "Filtros da triagem");
  assert.equal(grp.find("BUTTON").length, 2);
});

test("acessibilidade nas abas Quadro, E-mails, Agentes e GitHub: headings semânticos, grupos de filtros e nomes contextuais únicos", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const now = Date.now();
  const msg1 = {
    id: "m-1",
    senderName: "Clara Sintetica",
    address: "clara@example.test",
    subject: "Revisão do contrato",
    date: now - 10_000,
    unread: true,
  };
  const msg2 = {
    id: "m-2",
    senderName: "Diego Sintetico",
    address: "diego@example.test",
    subject: "Agenda da semana",
    date: now - 20_000,
    unread: false,
  };
  State.integrations.integration_mail = {
    configured: true,
    loaded: true,
    error: null,
    data: { messages: [msg1, msg2] },
  };
  State.integrations.integration_github = ghInfo();
  State.planUsage = {
    updatedAt: now,
    fiveHour: { usedPct: 42, resetsAt: now + 7_200_000 },
    sevenDay: { usedPct: 71, resetsAt: now + 86_400_000 },
  };
  fakeRust({
    messages: { messages: [], more: "" },
    board: {
      available: true,
      brain: "ok",
      cards: [
        card({ id: "c-1", title: "Proposta Comercial", column: "precisa" }),
        card({ id: "c-2", title: "Revisão Técnica", column: "afazer" }),
        card({
          id: "sess-1",
          kind: "sessao",
          title: "Codex · projeto-um",
          column: "esperando",
        }),
      ],
    },
    on: {
      mail_classify: () => ({
        items: [
          {
            message: msg1,
            category: "importante",
            recommend: "ler",
            reason: "Prazo hoje",
          },
          {
            message: msg2,
            category: "revisar",
            recommend: "ler",
            reason: "Confirmar horário",
          },
        ],
        note: null,
      }),
      usage_today: () => ({
        agents: [{ name: "Codex", input: 1000, output: 500, cost: 0.02 }],
      }),
      agent_usage_read: () => historico(),
    },
  });

  const { painel, page } = mount();
  painel.setShown(true);

  // 1. Quadro: colunas como <h2>, sem <b> no cabeçalho, .pn-q-done e .pn-q-move contextuais.
  painel.select("quadro");
  await flush();
  const colHeads = page.find(".pn-q-col-head");
  assert.ok(colHeads.length >= 3);
  for (const head of colHeads) {
    assert.equal(head.find("H2").length, 1, "cabeçalho de coluna usa <h2>");
    assert.equal(head.find("B").length, 0, "cabeçalho de coluna não usa <b>");
  }
  const doneBtns = page.find(".pn-q-done");
  assert.equal(doneBtns.length, 3);
  assert.deepEqual(
    doneBtns.map((b) => b.getAttribute("aria-label")),
    [
      "Concluir: Proposta Comercial",
      "Concluir: Revisão Técnica",
      "Concluir: Codex · projeto-um",
    ],
  );
  const moveSelects = page.find(".pn-q-move");
  assert.equal(moveSelects.length, 3);
  assert.deepEqual(
    moveSelects.map((s) => s.getAttribute("aria-label")),
    [
      "Mover para…: Proposta Comercial",
      "Mover para…: Revisão Técnica",
      "Mover para…: Codex · projeto-um",
    ],
  );

  // 2. E-mails + Triagem: grupos de filtros com role="group" e aria-label distintos, botões contextuais.
  painel.select("email");
  await flush();
  button(page, "Fazer triagem").fire("click");
  await flush();
  const filterGroups = page
    .find("DIV")
    .filter((el) => el.getAttribute("role") === "group");
  assert.deepEqual(
    filterGroups.map((g) => g.getAttribute("aria-label")),
    ["Filtros da caixa de entrada", "Filtros da triagem"],
  );
  const triageRows = page.find(".pn-triage-row");
  assert.equal(triageRows.length, 2);
  const triageOpenLabels = triageRows.map((row) =>
    row
      .find("BUTTON")
      .find((b) => b.textContent === "Abrir")
      .getAttribute("aria-label"),
  );
  const triageDeleteLabels = triageRows.map((row) =>
    row
      .find("BUTTON")
      .find((b) => b.textContent === "Excluir")
      .getAttribute("aria-label"),
  );
  assert.deepEqual(triageOpenLabels, [
    "Abrir: Clara Sintetica — Revisão do contrato",
    "Abrir: Diego Sintetico — Agenda da semana",
  ]);
  assert.deepEqual(triageDeleteLabels, [
    "Excluir: Clara Sintetica — Revisão do contrato",
    "Excluir: Diego Sintetico — Agenda da semana",
  ]);
  assert.ok(
    page.find(".pn-list")[0].find(".pn-pane-head")[0].find("H2").length === 1,
    "cabeçalho da caixa de entrada usa <h2>",
  );
  assert.ok(
    page.find(".pn-group").every((g) => g.find("H3").length === 1),
    "seções da aba E-mails usam <h3>",
  );

  // 3. Agentes (Hoje nos agentes escolhido): Sessões, Cotas e Hoje nos agentes como <h2>, blocos internos como <h3>.
  painel.select("agentes");
  await flush();
  page.find(".pn-agent-today")[0].fire("click");
  await flush();
  const agentH2s = page.find("H2").map((el) => el.textContent);
  assert.ok(agentH2s.includes("Sessões"), "Sessões renderiza como <h2>");
  assert.ok(agentH2s.includes("Cotas"), "Cotas renderiza como <h2>");
  assert.ok(
    agentH2s.includes("Hoje nos agentes"),
    "Hoje nos agentes renderiza como <h2>",
  );
  const agentH3s = page
    .find(".pn-group")
    .map((g) => g.find("H3")[0]?.textContent);
  assert.ok(agentH3s.includes("Tokens de hoje"));
  assert.ok(agentH3s.includes("Sessões de hoje"));
  assert.ok(agentH3s.includes("Sessões delegadas no quadro"));

  // 4. GitHub: painel GitHub como <h2>, seções como <h3>, e exatamente 1 <h2> em .pn-detail.
  painel.select("github");
  await flush();
  assert.equal(
    page.find(".pn-list")[0].find(".pn-pane-head")[0].find("H2")[0]
      ?.textContent,
    "GitHub",
  );
  assert.equal(
    page.find(".pn-detail")[0].find("H2").length,
    1,
    "mantém exatamente 1 <h2> em .pn-detail no GitHub",
  );
  const ghGroups = page.find(".pn-group");
  assert.ok(ghGroups.length >= 3);
  for (const g of ghGroups) {
    assert.equal(g.find("H3").length, 1, "seção do GitHub usa <h3>");
  }

  painel.setShown(false);
});

test("select('quadro') dispara painel_board imediatamente e evento whatsapp-pessoal sincroniza em tempo real", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  let currentBoard = {
    available: true,
    brain: "ok",
    cards: [card({ id: "c-inicial", title: "Inicial Sintetica" })],
  };
  const sent = fakeRust({
    on: {
      painel_board: () => currentBoard,
    },
  });
  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  await flush();

  // Ao selecionar a aba quadro, dispara painel_board imediatamente e exibe os cartões atualizados.
  currentBoard = {
    available: true,
    brain: "ok",
    cards: [card({ id: "c-aba", title: "Atualizada ao Abrir Aba" })],
  };
  let mark = sent.length;
  painel.select("quadro");
  await flush();
  await flush();
  assert.ok(
    sent.slice(mark).some(([cmd]) => cmd === "painel_board"),
    "select('quadro') dispara painel_board imediatamente",
  );
  assert.match(page.textContent, /Atualizada ao Abrir Aba/);

  // Evento em tempo real do Rust atualiza o quadro imediatamente sem esperar o polling de 20 s.
  currentBoard = {
    available: true,
    brain: "ok",
    cards: [card({ id: "c-rt", title: "Sincronizada Tempo Real" })],
  };
  mark = sent.length;
  emit("whatsapp-pessoal", null);
  await flush();
  await flush();
  assert.ok(
    sent.slice(mark).some(([cmd]) => cmd === "painel_board"),
    "evento whatsapp-pessoal dispara painel_board imediatamente",
  );
  assert.match(page.textContent, /Sincronizada Tempo Real/);

  // Com o painel fechado, o evento não dispara leitura de fundo.
  painel.setShown(false);
  await flush();
  mark = sent.length;
  emit("whatsapp-pessoal", null);
  await flush();
  assert.equal(
    sent.slice(mark).filter(([cmd]) => cmd === "painel_board").length,
    0,
    "com o painel escondido não dispara painel_board",
  );
});

test("aba Quadro: exibe erro retornado por painel_board e limpa quando a leitura seguinte volta a funcionar", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  let failBoard = true;
  fakeRust({
    on: {
      painel_board: () => {
        if (failBoard)
          return Promise.reject("Falha sintética ao ler o quadro.");
        return {
          available: true,
          brain: "ok",
          cards: [card({ id: "c-ok", title: "Cartão Recuperado" })],
        };
      },
    },
  });
  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  painel.select("quadro");
  await flush();
  await flush();

  const errEl = page.find(".pn-error")[0];
  assert.ok(errEl, "exibe alerta de erro na aba Quadro");
  assert.equal(errEl.getAttribute("role"), "alert");
  assert.match(
    errEl.textContent,
    /Não foi possível concluir a ação no painel\./,
  );

  // Quando o quadro volta a responder, o erro some e os cartões entram na tela.
  failBoard = false;
  emit("whatsapp-pessoal", null);
  await flush();
  await flush();
  assert.equal(
    page.find(".pn-error").length,
    0,
    "erro é limpo após recarga com sucesso",
  );
  assert.match(page.textContent, /Cartão Recuperado/);
});

test("aba Quadro: cartões do Orbit aparecem com rótulo Orbit em modo somente leitura (sem Concluir nem Mover)", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  fakeRust({
    board: {
      available: false,
      brain: "ok",
      cards: [
        card({
          id: "orbit-42",
          kind: "orbit",
          column: "precisa",
          title: "Revisar proposta PJ",
          summary: "Cliente Sintético · Prazo 15/12 · Atrasada",
          moveToken: "",
        }),
        card({
          id: "c-wa",
          kind: "conversa",
          column: "precisa",
          title: "Ana Sintetica",
          moveToken: "tok-wa",
        }),
      ],
    },
  });
  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  painel.select("quadro");
  await flush();
  await flush();

  const orbitCard = page
    .find(".pn-q-card")
    .find((el) => el.getAttribute("data-card-id") === "orbit-42");
  assert.ok(orbitCard, "cartão do Orbit aparece na coluna");
  assert.match(orbitCard.textContent, /Orbit/);
  assert.match(orbitCard.textContent, /Revisar proposta PJ/);
  assert.match(
    orbitCard.textContent,
    /Cliente Sintético · Prazo 15\/12 · Atrasada/,
  );
  assert.equal(
    orbitCard.find(".pn-q-done").length,
    0,
    "cartão Orbit não expõe botão Concluir na Ilha",
  );
  assert.equal(
    orbitCard.find(".pn-q-move").length,
    0,
    "cartão Orbit não expõe menu Mover para na Ilha",
  );
  assert.equal(
    orbitCard
      .find(".pn-q-open")
      .filter((b) => b.getAttribute("type") === "button").length,
    0,
    "cartão Orbit é somente leitura na Ilha",
  );

  // O cartão de conversa ao lado continua interativo normalmente.
  const waCard = page
    .find(".pn-q-card")
    .find((el) => el.getAttribute("data-card-id") === "c-wa");
  assert.ok(waCard);
  assert.equal(waCard.find(".pn-q-done").length, 1);
  assert.equal(waCard.find(".pn-q-move").length, 1);
});

test("aba Quadro: cartão do Orbit com token ganha Concluir, Prazo e alarme, e cada botão chama o comando da ilha", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const orbitCard = {
    id: "orbit-42",
    orbitId: 42,
    column: "precisa",
    title: "Revisar proposta PJ",
    clientId: "cli-1",
    clientName: "Cliente Sintético",
    dueOn: "2026-12-15",
    dueTime: null,
    priority: null,
    overdue: false,
    daysOverdue: 0,
    done: false,
    canComplete: true,
    moveToken: "tok-orbit",
  };
  const sent = fakeRust({
    board: {
      available: false,
      brain: "ok",
      cards: [
        card({
          id: "orbit-42",
          kind: "orbit",
          column: "precisa",
          title: "Revisar proposta PJ",
          moveToken: "",
        }),
      ],
    },
    on: {
      painel_orbit_cards: () => [orbitCard],
      painel_orbit_complete: () => ({
        board: { state: "ok", cards: [], createToken: "", root: "" },
        conflict: false,
        current: null,
        duplicates: 0,
      }),
      painel_orbit_reschedule: () => ({
        board: { state: "ok", cards: [], createToken: "", root: "" },
        conflict: false,
        current: null,
        duplicates: 0,
      }),
    },
  });
  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  painel.select("quadro");
  await flush();
  await flush();

  const find = () =>
    page
      .find(".pn-q-card")
      .find((el) => el.getAttribute("data-card-id") === "orbit-42");
  assert.equal(
    find().find(".pn-q-done").length,
    1,
    "Concluir no cartão do Orbit",
  );
  assert.equal(find().find(".pn-q-move").length, 0, "sem Mover para… no Orbit");
  const edit = find().find(".pn-q-edit");
  assert.equal(edit.length, 1, "botão Prazo e alarme");
  assert.match(edit[0].textContent, /Prazo e alarme/);

  edit[0].fire("click");
  await flush();
  const inputs = find().find(".pn-dia-edit-field");
  assert.equal(inputs.length, 2, "data e hora");
  assert.equal(inputs[0].value, "2026-12-15");

  find().find(".pn-q-done")[1].fire("click");
  await flush();
  await flush();
  const resched = sent.find(([c]) => c === "painel_orbit_reschedule");
  assert.ok(resched, "Salvar prazo chama o comando da ilha");
  assert.deepEqual(resched[1], {
    id: "orbit-42",
    token: "tok-orbit",
    dueOn: "2026-12-15",
    dueTime: null,
  });

  find().find(".pn-q-done")[0].fire("click");
  await flush();
  await flush();
  const done = sent.find(([c]) => c === "painel_orbit_complete");
  assert.ok(done, "Concluir chama o comando da ilha");
  assert.deepEqual(done[1], { id: "orbit-42", token: "tok-orbit" });
});

test("core/aba-dia: precisaDeVoce inclui perguntas pendentes e valida respostas estruturadas", () => {
  const structuredQuestion = {
    id: "q-101",
    text: "Detalhes do relatório",
    options: [],
    fields: [
      {
        id: "formatos",
        rotulo: "Formatos",
        tipo: "escolha_multipla",
        obrigatorio: true,
        opcoes: ["PDF", "CSV", "JSON"],
      },
      {
        id: "dias",
        rotulo: "Dias",
        tipo: "numero",
        obrigatorio: true,
        min: 1,
        max: 30,
      },
      {
        id: "entrega",
        rotulo: "Entrega",
        tipo: "data",
        obrigatorio: true,
        minData: "2026-01-01",
        maxData: "2026-12-31",
      },
    ],
    askedAtMs: 1_700_000_000_000,
  };

  const res = diaCore.precisaDeVoce({
    rows: [],
    pendingApproval: null,
    pendingQuestions: [structuredQuestion],
    waCards: [],
    liveChats: [],
    mailCards: [],
    liveMails: [],
    proposals: [],
    boardPending: [],
  });
  assert.equal(res.itens.length, 1);
  assert.equal(res.itens[0].kind, "pergunta");
  assert.equal(res.itens[0].id, "pergunta:q-101");
  assert.equal(res.itens[0].title, "Detalhes do relatório");
  assert.equal(res.itens[0].question?.id, "q-101");

  // Rejeita número fora do intervalo, data inexistente e opção desconhecida.
  const badNum = diaCore.validarRespostaPergunta(structuredQuestion, {
    formatos: ["PDF"],
    dias: 99,
    entrega: "2026-06-15",
  });
  assert.equal(badNum.ok, false);
  assert.equal(badNum.fieldId, "dias");

  const badDate = diaCore.validarRespostaPergunta(structuredQuestion, {
    formatos: ["PDF"],
    dias: 7,
    entrega: "2026-02-30",
  });
  assert.equal(badDate.ok, false);
  assert.equal(badDate.fieldId, "entrega");

  const badOpt = diaCore.validarRespostaPergunta(structuredQuestion, {
    formatos: ["XLS"],
    dias: 7,
    entrega: "2026-06-15",
  });
  assert.equal(badOpt.ok, false);
  assert.equal(badOpt.fieldId, "formatos");

  const valid = diaCore.validarRespostaPergunta(structuredQuestion, {
    formatos: ["PDF", "CSV"],
    dias: "7",
    entrega: "2026-06-15",
  });
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.value, {
    formatos: ["PDF", "CSV"],
    dias: 7,
    entrega: "2026-06-15",
  });

  // Pergunta simples (legado) continua válida com texto livre.
  const legacyQuestion = {
    id: "q-legacy",
    text: "Qual ramo?",
    options: ["main", "dev"],
    fields: [],
    askedAtMs: 1_700_000_000_000,
  };
  assert.equal(diaCore.validarRespostaPergunta(legacyQuestion, "").ok, false);
  assert.deepEqual(diaCore.validarRespostaPergunta(legacyQuestion, "main"), {
    ok: true,
    value: "main",
  });
});

test("painel/aba-dia: precisaPane exibe perguntas estacionadas, valida campos e envia resposta", async (t) => {
  const sent = fakeRust({
    on: {
      mochi_pending_questions: () => [
        {
          id: "q-ui-1",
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
              id: "limite",
              rotulo: "Limite",
              tipo: "numero",
              obrigatorio: true,
              min: 1,
              max: 10,
            },
            {
              id: "data",
              rotulo: "Data",
              tipo: "data",
              obrigatorio: true,
              minData: "2026-01-01",
              maxData: "2026-12-31",
            },
          ],
          askedAtMs: 1_700_000_000_000,
        },
      ],
      mochi_answer_question: () => ({ text: "ok" }),
      mochi_cancel_question: () => true,
    },
  });

  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  await flush();

  const cards = page.find(".pn-dia-question");
  assert.equal(cards.length, 1, "cartão de pergunta pendente visível");
  const card = cards[0];
  assert.equal(card.getAttribute("data-question-id"), "q-ui-1");

  // Enviar sem preencher deve bloquear e mostrar alerta sem chamar mochi_answer_question.
  const responderBtn = card
    .find("button")
    .find((b) => b.textContent.trim() === "Responder");
  assert.ok(responderBtn, "botão Responder");
  responderBtn.fire("click");
  await flush();
  const errHost = card.find(".pn-dia-q-err-host")[0];
  assert.equal(errHost.hidden, false, "mostra erro de validação");
  assert.equal(
    sent.filter(([c]) => c === "mochi_answer_question").length,
    0,
    "não envia resposta inválida",
  );

  // Preencher campos válidos e enviar.
  const inputs = card.find("input");
  const checkboxes = inputs.filter(
    (el) => (el.getAttribute("type") ?? el.type) === "checkbox",
  );
  checkboxes[0].checked = true;
  checkboxes[0].fire("change");
  const numInput = inputs.find(
    (el) => (el.getAttribute("type") ?? el.type) === "number",
  );
  numInput.value = "5";
  numInput.fire("input");
  const dateInput = inputs.find(
    (el) => (el.getAttribute("type") ?? el.type) === "date",
  );
  dateInput.value = "2026-06-15";
  dateInput.fire("input");

  responderBtn.fire("click");
  await flush();
  await flush();

  const answered = sent.find(([c]) => c === "mochi_answer_question");
  assert.ok(answered, "chama mochi_answer_question");
  assert.deepEqual(answered[1], {
    questionId: "q-ui-1",
    answer: {
      canais: ["WhatsApp"],
      limite: 5,
      data: "2026-06-15",
    },
  });
  assert.equal(
    page.find(".pn-dia-question").length,
    0,
    "remove cartão após envio",
  );
});

test("painel/aba-dia: perguntas estruturadas e legadas vinculam labels, fieldset/legend, aria-invalid, aria-describedby e foco", async (t) => {
  fakeRust({
    on: {
      mochi_pending_questions: () => [
        {
          id: "q-a11y-1",
          text: "Detalhes do relatório",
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
            {
              id: "entrega",
              rotulo: "Data de entrega",
              tipo: "data",
              obrigatorio: true,
            },
            {
              id: "nota",
              rotulo: "Observação",
              tipo: "texto",
              obrigatorio: true,
            },
          ],
          askedAtMs: 1_700_000_000_000,
        },
        {
          id: "q-a11y-legacy",
          text: "Qual ramo?",
          options: ["main"],
          fields: [],
          askedAtMs: 1_700_000_001_000,
        },
      ],
      mochi_answer_question: () => ({ text: "ok" }),
    },
  });

  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  await flush();

  const cards = page.find(".pn-dia-question");
  assert.equal(cards.length, 2);
  const structured = cards.find(
    (c) => c.getAttribute("data-question-id") === "q-a11y-1",
  );
  const legacy = cards.find(
    (c) => c.getAttribute("data-question-id") === "q-a11y-legacy",
  );
  assert.ok(structured && legacy);

  // escolha_multipla usa <fieldset> + <legend> sem <label> órfão
  const fieldset = structured
    .find("fieldset")
    .find((el) => el.classList.contains("pn-dia-q-field"));
  assert.ok(fieldset, "escolha_multipla renderiza fieldset");
  assert.equal(fieldset.getAttribute("data-field-id"), "canais");
  const legend = fieldset
    .find("legend")
    .find((el) => el.classList.contains("pn-dia-q-label"));
  assert.ok(legend, "fieldset possui legend.pn-dia-q-label");
  assert.equal(legend.textContent, "Canais");

  // escolha_unica, numero, data e texto usam labeledField (<label for> pareado ao id)
  for (const fieldId of ["formato", "limite", "entrega", "nota"]) {
    const fieldWrap = structured
      .find(".pn-dia-q-field")
      .find((el) => el.getAttribute("data-field-id") === fieldId);
    assert.ok(fieldWrap, `campo ${fieldId} existe`);
    const label = fieldWrap
      .find("label")
      .find((el) => el.classList.contains("pn-dia-q-label"));
    const control = fieldWrap.find("select")[0] ?? fieldWrap.find("input")[0];
    assert.ok(label && control, `campo ${fieldId} tem label e controle`);
    assert.ok(control.id, `controle ${fieldId} tem id`);
    assert.equal(
      label.getAttribute("for"),
      control.id,
      `label de ${fieldId} aponta para o id do controle`,
    );
  }

  const responderBtn = structured
    .find("button")
    .find((b) => b.textContent.trim() === "Responder");
  assert.ok(responderBtn);

  // 1. Submissão vazia falha em canais (escolha_multipla): marca checkboxes e foca o primeiro
  responderBtn.fire("click");
  await flush();
  const checkboxes = fieldset.find("input");
  const errBanner1 = structured.find(".pn-dia-q-err")[0];
  assert.ok(errBanner1?.id, "banner de erro recebe id");
  assert.equal(checkboxes[0].getAttribute("aria-invalid"), "true");
  assert.equal(checkboxes[0].getAttribute("aria-describedby"), errBanner1.id);
  assert.equal(
    document.activeElement,
    checkboxes[0],
    "foco move para o primeiro checkbox ao falhar escolha_multipla",
  );

  // Editar checkbox limpa aria-invalid e aria-describedby
  checkboxes[0].checked = true;
  checkboxes[0].fire("change");
  assert.equal(checkboxes[0].getAttribute("aria-invalid"), null);
  assert.equal(checkboxes[0].getAttribute("aria-describedby"), null);
  assert.equal(structured.find(".pn-dia-q-err-host")[0].hidden, true);

  // 2. Próxima submissão falha em formato (<select>): marca e foca o select
  responderBtn.fire("click");
  await flush();
  const selectEl = structured.find("select")[0];
  const errBanner2 = structured.find(".pn-dia-q-err")[0];
  assert.equal(selectEl.getAttribute("aria-invalid"), "true");
  assert.equal(selectEl.getAttribute("aria-describedby"), errBanner2.id);
  assert.equal(
    document.activeElement,
    selectEl,
    "foco move para o select ao falhar escolha_unica",
  );

  // Selecionar opção limpa erro
  selectEl.value = "PDF";
  selectEl.fire("change");
  assert.equal(selectEl.getAttribute("aria-invalid"), null);
  assert.equal(selectEl.getAttribute("aria-describedby"), null);

  // 3. Número fora do intervalo marca e foca o input numérico
  const numInput = structured
    .find("input")
    .find((el) => (el.getAttribute("type") ?? el.type) === "number");
  numInput.value = "99";
  numInput.fire("input");
  responderBtn.fire("click");
  await flush();
  const errBanner3 = structured.find(".pn-dia-q-err")[0];
  assert.equal(numInput.getAttribute("aria-invalid"), "true");
  assert.equal(numInput.getAttribute("aria-describedby"), errBanner3.id);
  assert.equal(
    document.activeElement,
    numInput,
    "foco move para input numérico fora do intervalo",
  );

  // Corrigir número limpa o estado inválido
  numInput.value = "5";
  numInput.fire("input");
  assert.equal(numInput.getAttribute("aria-invalid"), null);
  assert.equal(numInput.getAttribute("aria-describedby"), null);

  // 4. Pergunta legada: enviar vazio marca e foca input; digitar limpa
  const legacyResponder = legacy
    .find("button")
    .find((b) => b.textContent.trim() === "Responder");
  const legacyInput = legacy
    .find("input")
    .find((el) => el.classList.contains("pn-dia-q-input"));
  assert.ok(legacyResponder && legacyInput);
  legacyResponder.fire("click");
  await flush();
  const legacyErr = legacy.find(".pn-dia-q-err")[0];
  assert.equal(legacyInput.getAttribute("aria-invalid"), "true");
  assert.equal(legacyInput.getAttribute("aria-describedby"), legacyErr.id);
  assert.equal(document.activeElement, legacyInput);

  legacyInput.value = "main";
  legacyInput.fire("input");
  assert.equal(legacyInput.getAttribute("aria-invalid"), null);
  assert.equal(legacyInput.getAttribute("aria-describedby"), null);
});

test("painel/aba-dia: resposta da pergunta salva em State.chatHistory, aparece em Meu Dia e abre no chat", async (t) => {
  State.chatHistory = [];
  t.after(() => {
    State.chatHistory = [];
  });

  fakeRust({
    on: {
      mochi_pending_questions: () => [
        {
          id: "q-reply-1",
          text: "Qual ramo publicar?",
          options: ["main", "dev"],
          fields: [],
          askedAtMs: 1_700_000_000_000,
        },
      ],
      mochi_answer_question: () => ({
        text: "<mochi_tool_call>deploy</mochi_tool_call>Publicação concluída no ramo main.",
      }),
    },
  });

  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  await flush();

  const card = page.find(".pn-dia-question")[0];
  assert.ok(card, "cartão de pergunta visível");

  const optMain = card
    .find(".pn-dia-q-options")[0]
    .find("button")
    .find((b) => b.textContent.trim() === "main");
  assert.ok(optMain, "botão de opção main");
  optMain.fire("click");
  await flush();
  await flush();

  // Resposta limpa salva em State.chatHistory.
  assert.equal(State.chatHistory.length, 1, "adiciona resposta ao histórico");
  assert.equal(State.chatHistory[0].role, "assistant");
  assert.equal(
    State.chatHistory[0].content,
    "Publicação concluída no ramo main.",
  );

  // Cartão de resposta visível em Meu Dia com texto limpo.
  const replyCards = page.find(".pn-dia-question-reply");
  assert.equal(replyCards.length, 1, "exibe cartão de resposta em Meu Dia");
  assert.match(
    replyCards[0].textContent,
    /Publicação concluída no ramo main\./,
  );
  assert.doesNotMatch(replyCards[0].textContent, /mochi_tool_call/);

  // "Abrir chat" abre a gaveta com a mensagem sincronizada.
  const openChatBtn = replyCards[0]
    .find("button")
    .find((b) => b.textContent.trim() === "Abrir chat");
  assert.ok(openChatBtn, "botão Abrir chat");
  openChatBtn.fire("click");
  await flush();

  const drawer = page.find(".pn-chat-drawer")[0];
  assert.equal(drawer.classList.contains("on"), true, "abre a gaveta de chat");
  assert.match(
    drawer.textContent,
    /Publicação concluída no ramo main\./,
    "gaveta exibe a mensagem do assistente",
  );

  // "Fechar" dispensa o aviso da resposta em Meu Dia.
  const closeReplyBtn = page
    .find(".pn-dia-question-reply")[0]
    .find("button")
    .find((b) => b.textContent.trim() === "Fechar");
  assert.ok(closeReplyBtn, "botão Fechar");
  closeReplyBtn.fire("click");
  await flush();
  assert.equal(
    page.find(".pn-dia-question-reply").length,
    0,
    "remove cartão de resposta ao clicar em Fechar",
  );
});

test("painel/aba-dia: duplo clique enquanto mochi_answer_question pende envia só uma chamada e desabilita controles", async (t) => {
  State.chatHistory = [];
  t.after(() => {
    State.chatHistory = [];
  });

  let resolveAnswer;
  const answerPromise = new Promise((resolve) => {
    resolveAnswer = resolve;
  });

  const sent = fakeRust({
    on: {
      mochi_pending_questions: () => [
        {
          id: "q-busy-1",
          text: "Confirmar destino",
          options: ["Produção", "Homologação"],
          fields: [],
          askedAtMs: 1_700_000_000_000,
        },
      ],
      mochi_answer_question: () => answerPromise,
      mochi_cancel_question: () => true,
    },
  });

  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  await flush();

  const cardBefore = page.find(".pn-dia-question")[0];
  assert.ok(cardBefore, "cartão visível antes do envio");
  const optProd = cardBefore
    .find(".pn-dia-q-options")[0]
    .find("button")
    .find((b) => b.textContent.trim() === "Produção");
  assert.ok(optProd, "opção Produção");

  // Dispara o primeiro clique e tenta um segundo clique rápido antes da resposta voltar.
  optProd.fire("click");
  optProd.fire("click");
  await flush();

  assert.equal(
    sent.filter(([c]) => c === "mochi_answer_question").length,
    1,
    "envia apenas uma chamada IPC durante o envio",
  );

  const cardBusy = page.find(".pn-dia-question")[0];
  assert.ok(cardBusy, "cartão permanece visível enquanto pendente");
  assert.equal(cardBusy.getAttribute("aria-busy"), "true", "marca aria-busy");

  const optBtns = cardBusy.find(".pn-dia-q-options")[0].find("button");
  assert.ok(
    optBtns.length === 2 &&
      optBtns.every(
        (b) => !b.disabled && b.getAttribute("aria-disabled") === "true",
      ),
    "marca botões de opção com aria-disabled sem remover do foco",
  );
  const textInput = cardBusy.find(".pn-dia-q-input")[0];
  assert.equal(textInput.disabled, undefined, "mantém campo de texto focável");
  assert.equal(textInput.readOnly, true, "marca campo de texto como readOnly");
  assert.equal(
    textInput.getAttribute("aria-disabled"),
    "true",
    "marca campo de texto com aria-disabled",
  );

  const actBtns = cardBusy.find(".pn-dia-acts")[0].find("button");
  const submitBtn = actBtns.find((b) => b.textContent.trim() === "Enviando…");
  assert.ok(submitBtn, "rotula botão principal como Enviando…");
  assert.ok(!submitBtn.disabled, "mantém botão Enviando… focável");
  assert.equal(
    submitBtn.getAttribute("aria-disabled"),
    "true",
    "marca botão Enviando… com aria-disabled",
  );

  const cancelBtn = actBtns.find((b) => b.textContent.trim() === "Cancelar");
  assert.ok(cancelBtn, "botão Cancelar presente");
  assert.ok(!cancelBtn.disabled, "mantém botão Cancelar focável");
  assert.equal(
    cancelBtn.getAttribute("aria-disabled"),
    "true",
    "marca botão Cancelar com aria-disabled",
  );

  // Clique extra nos botões desabilitados não dispara nova IPC.
  submitBtn.fire("click");
  cancelBtn.fire("click");
  await flush();
  assert.equal(
    sent.filter(([c]) => c === "mochi_answer_question").length,
    1,
    "mantém apenas uma chamada mochi_answer_question",
  );
  assert.equal(
    sent.filter(([c]) => c === "mochi_cancel_question").length,
    0,
    "não dispara cancelamento enquanto pendente",
  );

  // Resolve a promessa com resposta vazia -> usa flash de fallback.
  resolveAnswer({ text: "" });
  await flush();
  await flush();

  assert.equal(page.find(".pn-dia-question").length, 0, "remove cartão");
  assert.equal(
    page.find(".pn-dia-question-reply").length,
    0,
    "não cria cartão de resposta quando reply.text vem vazio",
  );
  assert.match(page.textContent, /Resposta enviada ao assistente\./);
});

test("painel/aba-dia: nova pergunta por mochi-pending-questions evita aviso duplicado e rejeição após fechar não falha", async (t) => {
  State.chatHistory = [];
  t.after(() => {
    State.chatHistory = [];
  });

  let resolveFirst;
  let rejectSecond;
  let calls = 0;

  fakeRust({
    on: {
      mochi_pending_questions: () => [
        {
          id: "q-chain-1",
          text: "Passo 1",
          options: ["Sim"],
          fields: [],
          askedAtMs: 1_700_000_000_000,
        },
      ],
      mochi_answer_question: () => {
        calls++;
        if (calls === 1) {
          return new Promise((resolve) => {
            resolveFirst = resolve;
          });
        }
        return new Promise((_, reject) => {
          rejectSecond = reject;
        });
      },
    },
  });

  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  await flush();

  // Responde a primeira pergunta; antes de resolver, chega uma pergunta seguinte (LoopEnd::Waiting).
  const optSim = page
    .find(".pn-dia-question")[0]
    .find(".pn-dia-q-options")[0]
    .find("button")
    .find((b) => b.textContent.trim() === "Sim");
  optSim.fire("click");
  await flush();

  emit("mochi-pending-questions", [
    {
      id: "q-chain-2",
      text: "Passo 2",
      options: ["Continuar"],
      fields: [],
      askedAtMs: 1_700_000_001_000,
    },
  ]);
  await flush();

  resolveFirst({ text: "Passo 2" });
  await flush();
  await flush();

  assert.equal(
    page.find(".pn-dia-question").length,
    1,
    "exibe imediatamente a segunda pergunta",
  );
  assert.equal(
    page.find(".pn-dia-question")[0].getAttribute("data-question-id"),
    "q-chain-2",
  );
  assert.equal(
    page.find(".pn-dia-question-reply").length,
    0,
    "não duplica cartão de resposta quando há nova pergunta pendente",
  );

  // Agora responde a segunda pergunta, fecha o painel antes de rejeitar e garante limpeza sem erro.
  const optCont = page
    .find(".pn-dia-question")[0]
    .find(".pn-dia-q-options")[0]
    .find("button")
    .find((b) => b.textContent.trim() === "Continuar");
  optCont.fire("click");
  await flush();

  painel.setShown(false);
  rejectSecond(new Error("Pergunta expirada"));
  await flush();
  await flush();
});

test("painel/aba-dia: evento prepared-actions-changed recarrega fila Esperando você ao vivo e para ao fechar", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  let preparedList = [];
  let resolveLateList = null;
  let blockNextList = false;

  const sent = fakeRust({
    on: {
      prepared_actions_list: () => {
        if (blockNextList) {
          blockNextList = false;
          return new Promise((resolve) => {
            resolveLateList = resolve;
          });
        }
        return preparedList;
      },
    },
  });

  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  await flush();

  // Novo passo de rotina ou decisão no Hub dispara prepared-actions-changed e atualiza "Meu dia" ao vivo.
  preparedList = [
    {
      id: "pa-live-1",
      source: "scheduled_check",
      kind: "routine_step",
      title: "Rotina ao vivo — passo 1",
      context: "tarefas_concluir: Concluir item sintético",
      actionLabel: "Confirmar passo",
      state: "awaiting",
      quotaState: "deterministic",
      createdAtMs: Date.now() - 1_000,
      expiresAtMs: Date.now() + 86_400_000,
      decisionToken: "tok-live-1",
      draftPreview: null,
      taskDraft: null,
      receipt: null,
    },
  ];
  let mark = sent.length;
  emit("prepared-actions-changed", null);
  await flush();
  await flush();

  assert.ok(
    sent.slice(mark).some(([cmd]) => cmd === "prepared_actions_list"),
    "evento prepared-actions-changed dispara prepared_actions_list com painel aberto",
  );
  assert.match(page.textContent, /Rotina ao vivo — passo 1/);

  // Fecha o painel durante uma leitura em andamento: a resposta tardia é ignorada e eventos seguintes não recarregam.
  blockNextList = true;
  emit("prepared-actions-changed", null);
  await flush();
  painel.setShown(false);
  await flush();

  resolveLateList?.([
    {
      id: "pa-late",
      source: "email",
      kind: "open_mail_draft",
      title: "Resposta tardia ignorada",
      context: "",
      actionLabel: "Abrir rascunho",
      state: "awaiting",
      quotaState: "ready",
      createdAtMs: Date.now(),
      expiresAtMs: Date.now() + 86_400_000,
      decisionToken: "tok-late",
      draftPreview: null,
      taskDraft: null,
      receipt: null,
    },
  ]);
  await flush();
  assert.doesNotMatch(page.textContent, /Resposta tardia ignorada/);

  mark = sent.length;
  emit("prepared-actions-changed", null);
  await flush();
  assert.equal(
    sent.slice(mark).filter(([cmd]) => cmd === "prepared_actions_list").length,
    0,
    "com o painel fechado prepared-actions-changed não dispara prepared_actions_list",
  );
});

test("painel/aba-dia: redesenho da fila Esperando você espera o dono largar o campo do formulário de tarefa", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const item = {
    id: "pa-task-typing",
    source: "promise",
    kind: "create_task_proposal",
    title: "Enviar contrato",
    context: "",
    actionLabel: "Criar tarefa",
    state: "awaiting",
    quotaState: "noQuota",
    createdAtMs: Date.now() - 1_000,
    expiresAtMs: Date.now() + 86_400_000,
    decisionToken: "tok-typing",
    draftPreview: null,
    taskDraft: { title: "Enviar contrato", dueDate: null, dateNote: null },
    receipt: null,
  };
  let list = [item];
  fakeRust({ on: { prepared_actions_list: () => list } });

  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  await flush();

  page
    .querySelector('[data-focus-key="ev-primary-pa-task-typing"]')
    .fire("click");
  await flush();
  const titleInput = page
    .querySelectorAll("input")
    .find((i) => i.value === "Enviar contrato");
  assert.ok(titleInput, "o formulário da tarefa abre com o título sugerido");
  titleInput.focus();
  titleInput.value = "Enviar contrato até sexta";

  // Chega uma mudança na fila enquanto o dono digita: o campo não pode ser recriado.
  list = [{ ...item, title: "Enviar contrato revisado" }];
  emit("prepared-actions-changed", null);
  await flush();
  await flush();
  assert.ok(
    page.querySelectorAll("input").includes(titleInput),
    "o campo em digitação continua o mesmo elemento no painel",
  );
  assert.equal(titleInput.value, "Enviar contrato até sexta");
  assert.equal(document.activeElement, titleInput);

  // Ao largar o campo, a fila atualizada aparece.
  titleInput.blur();
  titleInput.fire("focusout", { relatedTarget: null });
  await flush();
  await flush();
  assert.match(page.textContent, /Enviar contrato revisado/);
});

test("Proposta ambígua: Esc no próprio editor descarta e devolve o foco a .pn-q-task-input (como o Esc da main)", async (t) => {
  finish(t);
  hojeFinish(t);
  setLanguage("pt-BR");
  fakeRust({
    messages: { messages: [], more: "" },
    on: {
      painel_board: () => ({ available: true, brain: "ok", cards: [] }),
      tasks_state: () => snapshot([]),
      tasks_propose_from_text: () =>
        proposta({
          title: "Enviar relatório",
          date_state: "ambiguous",
          due_date: null,
          date_phrase: "sexta que vem",
        }),
    },
  });
  const { painel, page, calls } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  painel.select("quadro");
  await flush();

  const quadroInput = page.find(".pn-q-task-input")[0];
  quadroInput.value = "Enviar relatório sexta que vem";
  quadroInput.fire("input");
  button(page, "Propor").fire("click");
  await flush();
  const propTitle = page.find(".task-edit-input")[0];
  assert.ok(propTitle, "proposta inline abriu");
  propTitle.focus();

  // O Esc chega ao editor da proposta, que o trata: descarta e não fecha o painel.
  propTitle.fire("keydown", { key: "Escape" });
  await flush();
  assert.equal(page.find(".pn-dia-prop").length, 0, "proposta foi descartada");
  assert.equal(calls.close, 0, "o painel continua aberto");
  assert.equal(
    document.activeElement,
    page.find(".pn-q-task-input")[0],
    "foco volta ao campo Nova tarefa do Quadro",
  );
});

test("painel/aba-dia: cartões confirm_memory na Ilha usam MemoriaBridge (Confirmar, Editar inline e Esquecer) sem cair no fallback", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const now = Date.now();
  let preparedList = [
    {
      id: "pa-mem-confirm",
      source: "memory",
      kind: "confirm_memory",
      title: "Preferência inferida: Reuniões curtas pela manhã",
      context: "Detectada nas suas últimas 3 confirmações",
      actionLabel: "Confirmar",
      state: "awaiting",
      quotaState: "deterministic",
      createdAtMs: now - 30_000,
      expiresAtMs: now + 86_400_000,
      decisionToken: "tok-mem-1",
      draftPreview: null,
      taskDraft: null,
      memoryProposal: {
        memoryId: "mem-ilha-1111",
        subject: "Reuniões curtas pela manhã",
        value: "Reuniões curtas pela manhã",
        category: "rotina",
        distinctDays: 3,
      },
      receipt: null,
    },
    {
      id: "pa-mem-edit",
      source: "memory",
      kind: "confirm_memory",
      title: "Preferência inferida: Foco matinal",
      context: "Detectada em 3 dias",
      actionLabel: "Confirmar",
      state: "awaiting",
      quotaState: "deterministic",
      createdAtMs: now - 20_000,
      expiresAtMs: now + 86_400_000,
      decisionToken: "tok-mem-2",
      draftPreview: null,
      taskDraft: null,
      memoryProposal: {
        memoryId: "mem-ilha-2222",
        subject: "Foco matinal",
        value: "Sem reuniões antes das 10h",
        category: "rotina",
        distinctDays: 3,
      },
      receipt: null,
    },
    {
      id: "pa-mem-forget",
      source: "memory",
      kind: "confirm_memory",
      title: "Preferência inferida: Tom direto",
      context: "Detectada em 3 dias",
      actionLabel: "Confirmar",
      state: "awaiting",
      quotaState: "deterministic",
      createdAtMs: now - 10_000,
      expiresAtMs: now + 86_400_000,
      decisionToken: "tok-mem-3",
      draftPreview: null,
      taskDraft: null,
      memoryProposal: {
        memoryId: "mem-ilha-3333",
        subject: "Tom direto",
        value: "Respostas curtas",
        category: "preferencia",
        distinctDays: 3,
      },
      receipt: null,
    },
  ];
  const memoriaCalls = [];
  const sent = fakeRust({
    on: {
      prepared_actions_list: () => preparedList,
      proativo_memoria_confirmar: (args) => {
        memoriaCalls.push(["proativo_memoria_confirmar", args]);
        preparedList = preparedList.filter(
          (i) => i.memoryProposal?.memoryId !== args.id,
        );
        return { bloqueada: false, itens: [] };
      },
      proativo_memoria_corrigir: (args) => {
        memoriaCalls.push(["proativo_memoria_corrigir", args]);
        preparedList = preparedList.filter(
          (i) => i.memoryProposal?.memoryId !== args.id,
        );
        return { bloqueada: false, itens: [] };
      },
      proativo_memoria_esquecer: (args) => {
        memoriaCalls.push(["proativo_memoria_esquecer", args]);
        preparedList = preparedList.filter(
          (i) => i.memoryProposal?.memoryId !== args.id,
        );
        return { bloqueada: false, itens: [] };
      },
    },
  });

  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  await flush();

  // 1) Confirmar chama proativo_memoria_confirmar (nunca prepared_actions_execute).
  const confirmBtn = page.querySelector(
    '[data-focus-key="ev-primary-pa-mem-confirm"]',
  );
  assert.ok(confirmBtn, "botão Confirmar presente na Ilha");
  confirmBtn.fire("click");
  await flush();
  await flush();
  assert.deepEqual(memoriaCalls[0], [
    "proativo_memoria_confirmar",
    { id: "mem-ilha-1111" },
  ]);
  assert.match(page.textContent, /Preferência confirmada\./);
  assert.equal(
    sent.filter(([cmd]) => cmd === "prepared_actions_execute").length,
    0,
    "Confirmar memória não cai em prepared_actions_execute",
  );

  // 2) Editar abre o editor inline e salva via proativo_memoria_corrigir.
  const editBtn = page.querySelector(
    '[data-focus-key="ev-edit-memory-pa-mem-edit"]',
  );
  assert.ok(editBtn, "botão Editar renderiza na Ilha");
  editBtn.fire("click");
  await flush();
  const editInput = page
    .find("input")
    .find((el) => el.value === "Sem reuniões antes das 10h");
  assert.ok(editInput, "campo inline pré-preenchido com o valor inferido");
  editInput.value = "Reuniões de 25 min entre 9h e 11h";
  const saveBtn = page
    .find("button")
    .find((b) => b.textContent === "Salvar correção");
  assert.ok(saveBtn, "botão Salvar correção presente");
  saveBtn.fire("click");
  await flush();
  await flush();
  assert.deepEqual(memoriaCalls[1], [
    "proativo_memoria_corrigir",
    {
      id: "mem-ilha-2222",
      novoValor: "Reuniões de 25 min entre 9h e 11h",
    },
  ]);
  assert.match(page.textContent, /Preferência atualizada\./);

  // 3) Esquecer chama proativo_memoria_esquecer (nunca prepared_actions_dismiss).
  const forgetBtn = page.querySelector(
    '[data-focus-key="ev-dismiss-pa-mem-forget"]',
  );
  assert.ok(forgetBtn, "botão Esquecer presente na Ilha");
  forgetBtn.fire("click");
  await flush();
  await flush();
  assert.deepEqual(memoriaCalls[2], [
    "proativo_memoria_esquecer",
    { id: "mem-ilha-3333" },
  ]);
  assert.match(page.textContent, /Preferência esquecida\./);
  assert.equal(
    sent.filter(([cmd]) => cmd === "prepared_actions_dismiss").length,
    0,
    "Esquecer memória não cai em prepared_actions_dismiss",
  );
});

test("painel/aba-dia: Analisar no chat em cartão do radar abre a gaveta de chat da Ilha pré-preenchida e focada sem enviar", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const now = Date.now();
  const sent = fakeRust({
    on: {
      prepared_actions_list: () => [
        {
          id: "pa-radar-ilha",
          source: "watcher",
          kind: "inspect_target",
          title: "Radar: Nova política de faturamento detectada",
          context: "Alteração encontrada na página de preços do fornecedor",
          actionLabel: "Abrir",
          state: "awaiting",
          quotaState: "deterministic",
          createdAtMs: now - 15_000,
          expiresAtMs: now + 86_400_000,
          decisionToken: "tok-radar-ilha",
          draftPreview: null,
          taskDraft: null,
          receipt: null,
        },
      ],
    },
  });

  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  await flush();

  const askBtn = page.querySelector('[data-focus-key="ev-ask-pa-radar-ilha"]');
  assert.ok(askBtn, "botão Analisar no chat renderiza na Ilha");
  assert.equal(askBtn.textContent, "Analisar no chat");
  askBtn.fire("click");
  await flush();

  const drawer = page.find(".pn-chat-drawer")[0];
  assert.ok(drawer?.classList.contains("on"), "gaveta de chat da Ilha abriu");
  const chatInput = drawer.find(".chat-input")[0];
  assert.ok(chatInput, "campo de entrada do chat existe");
  assert.match(
    chatInput.value,
    /Analise esta mudança detectada pelo radar e sugira próximos passos:/,
  );
  assert.match(chatInput.value, /Nova política de faturamento detectada/);
  assert.equal(
    document.activeElement,
    chatInput,
    "foco foi para o campo do chat",
  );
  assert.equal(
    sent.filter(
      ([cmd]) => cmd === "chat_send" || cmd === "mochi_enqueue_message",
    ).length,
    0,
    "nunca envia o prompt do radar automaticamente",
  );
});

test("painel/aba-dia: cartão de tarefa (daily_briefing) aparece em Meu dia e o botão abre o formulário", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const item = {
    id: "pa-daily_briefing",
    source: "daily_briefing",
    kind: "create_task_proposal",
    title: "Enviar contrato",
    context: "",
    actionLabel: "Criar tarefa",
    state: "awaiting",
    quotaState: "deterministic",
    createdAtMs: Date.now() - 1_000,
    expiresAtMs: Date.now() + 86_400_000,
    decisionToken: "tok-daily_briefing",
    draftPreview: null,
    taskDraft: {
      title: "Enviar contrato",
      dueDate: "2026-12-18",
      dateNote: null,
    },
    receipt: null,
  };
  fakeRust({ on: { prepared_actions_list: () => [item] } });

  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  await flush();

  const primary = page.querySelector(
    '[data-focus-key="ev-primary-pa-daily_briefing"]',
  );
  assert.ok(primary, "o cartão aparece na fila Esperando você de Meu dia");
  primary.fire("click");
  await flush();
  const titleInput = page
    .querySelectorAll("input")
    .find((i) => i.value === "Enviar contrato");
  assert.ok(titleInput, "o botão abre o formulário da tarefa");
});

test("painel/aba-dia: cartão de tarefa (scheduled_check) aparece em Meu dia e o botão abre o formulário", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const item = {
    id: "pa-scheduled_check",
    source: "scheduled_check",
    kind: "create_task_proposal",
    title: "Enviar contrato",
    context: "",
    actionLabel: "Criar tarefa",
    state: "awaiting",
    quotaState: "deterministic",
    createdAtMs: Date.now() - 1_000,
    expiresAtMs: Date.now() + 86_400_000,
    decisionToken: "tok-scheduled_check",
    draftPreview: null,
    taskDraft: {
      title: "Enviar contrato",
      dueDate: "2026-12-18",
      dateNote: null,
    },
    receipt: null,
  };
  fakeRust({ on: { prepared_actions_list: () => [item] } });

  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  await flush();

  const primary = page.querySelector(
    '[data-focus-key="ev-primary-pa-scheduled_check"]',
  );
  assert.ok(primary, "o cartão aparece na fila Esperando você de Meu dia");
  primary.fire("click");
  await flush();
  const titleInput = page
    .querySelectorAll("input")
    .find((i) => i.value === "Enviar contrato");
  assert.ok(titleInput, "o botão abre o formulário da tarefa");
});

test("painel/aba-dia: prepared-actions-changed adia redesenho enquanto editor inline está aberto e aplica ao sair", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  let listCalls = 0;
  const item = {
    id: "pa-defer-1",
    source: "email",
    kind: "open_mail_draft",
    title: "Responder Maria",
    context: "Fatura",
    actionLabel: "Abrir rascunho",
    state: "awaiting",
    quotaState: "ready",
    createdAtMs: Date.now() - 1_000,
    expiresAtMs: Date.now() + 86_400_000,
    decisionToken: "tok-defer-1",
    draftPreview: "Texto original",
    draftFull: "Texto original",
    taskDraft: null,
    receipt: null,
  };
  const updatedItem = {
    ...item,
    id: "pa-defer-2",
    title: "Responder João",
    draftPreview: "Novo item",
    draftFull: "Novo item",
  };
  fakeRust({
    on: {
      prepared_actions_list: () => {
        listCalls += 1;
        return listCalls === 1 ? [item] : [item, updatedItem];
      },
    },
  });

  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  await flush();

  const editBtn = page.querySelector(
    '[data-focus-key="ev-edit-draft-pa-defer-1"]',
  );
  assert.ok(editBtn, "botão de editar rascunho aparece");
  editBtn.fire("click");
  await flush();

  const textarea = page.querySelector(".ev-draft-input");
  assert.ok(textarea, "editor inline de rascunho abriu");
  textarea.focus();
  textarea.value = "Texto editado pelo dono";

  emit("prepared-actions-changed", {});
  await flush();
  await flush();

  const stillTextarea = page.querySelector(".ev-draft-input");
  assert.ok(
    stillTextarea,
    "editor inline não foi destruído pelo evento ao vivo",
  );
  assert.equal(stillTextarea.value, "Texto editado pelo dono");
  assert.doesNotMatch(
    page.textContent,
    /Responder João/,
    "redesenho fica adiado enquanto o dono edita",
  );

  const cancelBtn = page.querySelector(
    '[data-focus-key="ev-draft-cancel-pa-defer-1"]',
  );
  assert.ok(cancelBtn);
  cancelBtn.fire("click");
  document.activeElement = document.body;
  page.querySelector(".pn-body").fire("focusout", {});
  await flush();

  assert.match(
    page.textContent,
    /Responder João/,
    "redesenho adiado é aplicado assim que o dono termina a edição",
  );
});

test("GitHub Repositórios: abrir triagem sincroniza seleção, trocar de repositório fecha triagem (e descarta resposta atrasada) com único aria-current", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  let resolveTriagem;
  const inventario = {
    login: "sintetico",
    repos: [
      {
        id: "R_alfa",
        nameWithOwner: "sintetico/alfa",
        url: "https://github.com/sintetico/alfa",
        updatedAt: "2026-12-20T10:00:00Z",
      },
      {
        id: "R_beta",
        nameWithOwner: "sintetico/beta",
        url: "https://github.com/sintetico/beta",
        updatedAt: "2026-12-19T10:00:00Z",
      },
    ],
    lidoEm: Date.UTC(2026, 11, 20, 10, 0),
    antigo: false,
    erro: null,
  };
  fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    on: {
      github_conta_inventario: () => inventario,
      github_triagem_ler: ({ repo }) =>
        new Promise((resolve) => {
          resolveTriagem = () =>
            resolve({
              repo,
              prs: [],
              prsTotal: 0,
              issues: [],
              issuesTotal: 0,
              release: null,
              lidoEm: Date.UTC(2026, 11, 20, 10, 5),
            });
        }),
    },
  });
  State.integrations.integration_github = ghInfo();
  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  painel.select("github");
  await flush();

  page.querySelector('[data-focus-key="gh:view:repositorios"]').fire("click");
  await flush();

  // Seleciona alfa primeiro, depois abre triagem de beta: apenas beta fica ativo.
  page.querySelector('[data-focus-key="gh:repo:sintetico/alfa"]').fire("click");
  await flush();
  page
    .querySelector('[data-focus-key="gh:triage:sintetico/beta"]')
    .fire("click");
  await flush();

  const ativosNaTriagem = page
    .find(".pn-repo-select")
    .filter((btn) => btn.getAttribute("aria-current") === "true");
  assert.equal(ativosNaTriagem.length, 1);
  assert.equal(
    ativosNaTriagem[0].getAttribute("data-focus-key"),
    "gh:repo:sintetico/beta",
  );
  assert.match(page.querySelector(".pn-gh-detail").textContent, /Triagem/);

  // Fechar a triagem mantém beta selecionado no detalhe.
  page.querySelector('[data-focus-key="gh:triage:fechar"]').fire("click");
  await flush();
  assert.doesNotMatch(
    page.querySelector(".pn-gh-detail").textContent,
    /Fechar triagem/,
  );
  assert.match(
    page.querySelector(".pn-gh-detail").textContent,
    /sintetico\/beta/,
  );

  // Reabre triagem de beta (pendente) e clica em alfa antes da resposta chegar.
  page
    .querySelector('[data-focus-key="gh:triage:sintetico/beta"]')
    .fire("click");
  await flush();
  const pendingResolve = resolveTriagem;
  page.querySelector('[data-focus-key="gh:repo:sintetico/alfa"]').fire("click");
  await flush();

  const ativosDepois = page
    .find(".pn-repo-select")
    .filter((btn) => btn.getAttribute("aria-current") === "true");
  assert.equal(ativosDepois.length, 1);
  assert.equal(
    ativosDepois[0].getAttribute("data-focus-key"),
    "gh:repo:sintetico/alfa",
  );
  assert.match(
    page.querySelector(".pn-gh-detail").textContent,
    /sintetico\/alfa/,
  );
  assert.doesNotMatch(
    page.querySelector(".pn-gh-detail").textContent,
    /Fechar triagem/,
  );

  // A resposta atrasada da triagem de beta não pode reabrir a triagem.
  pendingResolve();
  await flush();
  assert.doesNotMatch(
    page.querySelector(".pn-gh-detail").textContent,
    /Fechar triagem/,
  );
  assert.match(
    page.querySelector(".pn-gh-detail").textContent,
    /sintetico\/alfa/,
  );
});

test("GitHub Repositórios: busca e filtro Somente favoritos persistem ao esconder e reabrir o painel e aparecem no banner", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const inventario = {
    login: "sintetico",
    repos: [
      {
        id: "R_alfa",
        nameWithOwner: "sintetico/alfa",
        url: "https://github.com/sintetico/alfa",
        updatedAt: "2026-12-20T10:00:00Z",
      },
      {
        id: "R_beta",
        nameWithOwner: "sintetico/beta",
        url: "https://github.com/sintetico/beta",
        updatedAt: "2026-12-19T10:00:00Z",
      },
    ],
    lidoEm: Date.UTC(2026, 11, 20, 10, 0),
    antigo: false,
    erro: null,
  };
  fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    on: {
      github_conta_inventario: () => inventario,
    },
  });
  State.integrations.integration_github = ghInfo();
  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  painel.select("github");
  await flush();

  page.querySelector('[data-focus-key="gh:view:repositorios"]').fire("click");
  await flush();

  const search = page.querySelector(".pn-search");
  search.value = "alfa";
  search.fire("input");
  page.querySelector('[data-focus-key="gh:repos:only-favs"]').fire("click");
  await flush();

  painel.setShown(false);
  painel.setShown(true);
  await flush();

  assert.match(
    page.querySelector(".pn-flash").textContent,
    /Contexto restaurado em GitHub.*repositórios "alfa".*somente favoritos/,
  );

  page.querySelector('[data-focus-key="gh:view:repositorios"]').fire("click");
  await flush();

  assert.equal(page.querySelector(".pn-search").value, "alfa");
  assert.equal(
    page
      .querySelector('[data-focus-key="gh:repos:only-favs"]')
      .getAttribute("aria-pressed"),
    "true",
  );
});

test("GitHub Repositórios: copiar comando clone e link mostram aviso correto em sucesso e erro da área de transferência", async (t) => {
  finish(t);
  setLanguage("pt-BR");
  const prevNavigator = Object.getOwnPropertyDescriptor(
    globalThis,
    "navigator",
  );
  t.after(() => {
    if (prevNavigator) {
      Object.defineProperty(globalThis, "navigator", prevNavigator);
    } else {
      delete globalThis.navigator;
    }
  });

  const inventario = {
    login: "sintetico",
    repos: [
      {
        id: "R_alfa",
        nameWithOwner: "sintetico/alfa",
        url: "https://github.com/sintetico/alfa",
        updatedAt: "2026-12-20T10:00:00Z",
      },
    ],
    lidoEm: Date.UTC(2026, 11, 20, 10, 0),
    antigo: false,
    erro: null,
  };
  fakeRust({
    board: { available: true, brain: "ok", cards: [] },
    on: {
      github_conta_inventario: () => inventario,
    },
  });
  State.integrations.integration_github = ghInfo();
  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  painel.select("github");
  await flush();

  page.querySelector('[data-focus-key="gh:view:repositorios"]').fire("click");
  await flush();
  page.querySelector('[data-focus-key="gh:repo:sintetico/alfa"]').fire("click");
  await flush();

  const written = [];
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: (text) => {
          written.push(text);
          return Promise.resolve();
        },
      },
    },
  });

  page
    .querySelector('[data-focus-key="gh:detail:copy-clone:sintetico/alfa"]')
    .fire("click");
  await flush();
  assert.equal(
    written.at(-1),
    "git clone https://github.com/sintetico/alfa.git",
  );
  assert.match(
    page.querySelector(".pn-flash").textContent,
    /Comando clone copiado/,
  );

  page
    .querySelector('[data-focus-key="gh:detail:copy-link:sintetico/alfa"]')
    .fire("click");
  await flush();
  assert.equal(written.at(-1), "https://github.com/sintetico/alfa");
  assert.match(page.querySelector(".pn-flash").textContent, /Link copiado/);

  // Rejeição da área de transferência mostra "Não foi possível copiar".
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: () => Promise.reject(new Error("denied")),
      },
    },
  });
  page
    .querySelector('[data-focus-key="gh:detail:copy-clone:sintetico/alfa"]')
    .fire("click");
  await flush();
  assert.match(
    page.querySelector(".pn-flash").textContent,
    /Não foi possível copiar/,
  );

  // Sem navigator.clipboard também mostra "Não foi possível copiar".
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {},
  });
  page
    .querySelector('[data-focus-key="gh:detail:copy-link:sintetico/alfa"]')
    .fire("click");
  await flush();
  assert.match(
    page.querySelector(".pn-flash").textContent,
    /Não foi possível copiar/,
  );
});

test("painel/aba-dia: Dispensar em cartão falho sem token chama prepared_actions_dismiss com token vazio, exibe recibo e remove cartão no reload", async (t) => {
  finish(t);
  const now = Date.now();
  let preparedList = [
    {
      id: "pa-ilha-failed",
      source: "email",
      kind: "open_mail_draft",
      title: "Responder fatura",
      context: "Falhou ao abrir rascunho.",
      actionLabel: "Abrir rascunho",
      state: "failed",
      quotaState: "ready",
      createdAtMs: now - 60_000,
      expiresAtMs: null,
      decisionToken: null,
      draftPreview: null,
      draftFull: null,
      taskDraft: null,
      receipt: {
        outcome: "failed",
        message: "Falhou ao abrir rascunho.",
        atMs: now - 30_000,
      },
    },
  ];
  const dismissCalls = [];
  fakeRust({
    on: {
      prepared_actions_list: () => preparedList,
      prepared_actions_dismiss: (args) => {
        dismissCalls.push(args);
        const dismissed = preparedList[0];
        preparedList = [];
        return {
          ...dismissed,
          id: args.id,
          state: "denied",
          decisionToken: null,
          expiresAtMs: null,
          receipt: {
            outcome: "denied",
            message: "Dispensado. Nada foi executado.",
            atMs: now,
          },
        };
      },
    },
  });

  const { painel, page } = mount();
  t.after(() => painel.setShown(false));
  painel.setShown(true);
  await flush();
  await flush();

  const dismissBtn = page.querySelector(
    '[data-focus-key="ev-dismiss-pa-ilha-failed"]',
  );
  assert.ok(dismissBtn, "botão Dispensar aparece no cartão falho da Ilha");
  dismissBtn.fire("click");
  await flush();
  await flush();

  assert.deepEqual(dismissCalls, [{ id: "pa-ilha-failed", token: "" }]);
  assert.equal(
    page.querySelector('[data-focus-key="ev-dismiss-pa-ilha-failed"]'),
    null,
    "cartão falho desaparece do painel após dispensa",
  );
  assert.match(page.textContent, /Dispensado\. Nada foi executado\./);
});
