// Confirmação de passo de missão pró-ativa (ilha e Hub) e atualização ao vivo de missões.
// Verifica `proativo-missao-confirmacao`, `proativo_responder` (com a impressão exata exibida),
// `proativo-missoes-changed`, exibição de mensagens de recusa/expiração e limpeza de ouvintes.

globalThis.__LUMEN_WINDOWS__ = true;

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush, makeCtxFor } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT" },
});

const { root } = installFakeDom();
globalThis.HTMLElement ??= class {};
const baseCreate = document.createElement;
document.createElement = (tag) => {
  const el = baseCreate(tag);
  if (tag === "canvas") el.getContext = () => null;
  return el;
};
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
window.removeEventListener ??= () => {};
window.dispatchEvent ??= () => true;
window.innerWidth ??= 720;
window.devicePixelRatio ??= 1;
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.requestAnimationFrame = () => 1;

const store = new Map();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  },
});

const listeners = new Map();
let nextListenerId = 1;
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener(event, id) {
    const list = listeners.get(event);
    if (!list) return;
    listeners.set(
      event,
      list.filter((entry) => entry.id !== id),
    );
  },
};

function emitEvent(event, payload) {
  for (const entry of [...(listeners.get(event) ?? [])]) {
    entry.handler({ event, id: entry.id, payload });
  }
}

internals.metadata = {
  currentWindow: { label: "island" },
  currentWebview: { label: "island" },
};

const { setLanguage } = await import("../src/i18n/i18n.ts");
const { confirmacaoPassoValida, normalizarConfirmacaoProativo } = await import(
  "../src/core/missoes.ts"
);
const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");
const { Island } = await import("../src/island/island.ts");
const {
  VENCIMENTO_CONFIRMACAO_PROATIVO_MS,
  handleProativoConfirmacao,
  iniciarConfirmacaoProativo,
  limparTimersConfirmacaoProativo,
} = await import("../src/island/proativo-confirmacao.ts");
const { rotinasPage } = await import("../src/hub/pages/rotinas.ts");

setLanguage("pt-BR");
const makeCtx = makeCtxFor(root);
const originalInvoke = internals.invoke;

const EVENTO_CONFIRMACAO = (extra = {}) => ({
  ocorrenciaId: "cnl-000000000001",
  missaoId: "ms-1",
  versaoPedido: 2,
  passoId: "p-2",
  ferramenta: "editor_inserir",
  impressao: "imp-exata-42",
  motivo: "Inserir rascunho sintético no documento",
  riscoAlto: true,
  ...extra,
});

const ROTINAS_VIEW = () => ({
  rotinas: [],
  propostas: [],
  ferramentas: [],
  maxPassos: 20,
  maxNome: 40,
});

const FICHA_MISSAO = (extra = {}) => ({
  id: "ms-1",
  objetivo: "Missão sintética de acompanhamento",
  resultadoEsperado: "Resumo pronto",
  etapas: ["pagina_ler", "editor_inserir"],
  progressoFeitos: 1,
  progressoTotal: 2,
  modo: "segundo_plano_local",
  motivoModo: "Executa localmente em segundo plano.",
  permissoes: ["pagina_ler"],
  proximaExecucaoMs: null,
  estado: "ativa",
  revisarUtilidade: false,
  impressao: "imp-exata-42",
  ...extra,
});

function setupListenerInvoke(handler) {
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") {
      const id = nextListenerId++;
      const list = listeners.get(args.event) ?? [];
      list.push({ id, handler: args.handler });
      listeners.set(args.event, list);
      return id;
    }
    if (cmd === "plugin:event|unlisten") {
      const list = listeners.get(args.event) ?? [];
      listeners.set(
        args.event,
        list.filter((entry) => entry.id !== args.eventId),
      );
      return undefined;
    }
    if (cmd.startsWith("plugin:")) return undefined;
    return handler(cmd, args);
  };
}

let activeIsland = null;

beforeEach(() => {
  resetCalls();
  listeners.clear();
  activeIsland = null;
  State.mode = "hidden";
  State.view = "overview";
  State.paused = false;
  State.isPinned = false;
  State.pendingApproval = null;
  State.approvalQueue = [];
  State.settings = {
    ...DEFAULT_SETTINGS,
    mochiReactsToPc: false,
    closedIsland: "hidden",
  };
});

afterEach(() => {
  internals.invoke = originalInvoke;
  listeners.clear();
  limparTimersConfirmacaoProativo();
  activeIsland?.fsm.cancelTimers();
  activeIsland = null;
  State.pendingApproval = null;
  State.approvalQueue = [];
});

test("ilha: proativo-missao-confirmacao exibe ferramenta, motivo e risco e aprovar manda impressao exata", async () => {
  const calls = [];
  setupListenerInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "proativo_responder") {
      return { resultado: "efeito", mensagem: "" };
    }
    return null;
  });

  const host = root();
  const island = new Island(host);
  activeIsland = island;
  const unlisten = await iniciarConfirmacaoProativo(island);

  emitEvent("proativo-missao-confirmacao", EVENTO_CONFIRMACAO());
  await flush();
  island.syncDom();

  assert.equal(State.pendingApproval?.coucouKind, "proativo_passo");
  assert.equal(State.pendingApproval?.proativo?.impressao, "imp-exata-42");
  assert.equal(State.view, "approval");
  assert.match(host.textContent, /editor_inserir/);
  assert.match(host.textContent, /Risco: Alto/);
  assert.match(host.textContent, /Inserir rascunho sintético no documento/);

  // Reemissão duplicada da mesma ocorrência é ignorada.
  emitEvent("proativo-missao-confirmacao", EVENTO_CONFIRMACAO());
  assert.equal(State.approvalQueue.length, 0);

  // Aprovar diretamente pelo action da ilha envia `proativo_responder` com a impressão exata.
  const origPerf = performance.now;
  performance.now = () => origPerf.call(performance) + 2000;
  try {
    const allowBtn = host
      .find("button")
      .find((b) => b.textContent.includes("Permitir"));
    assert.ok(allowBtn, "botão Permitir presente na ilha");
    allowBtn.fire("click");
    await flush();
  } finally {
    performance.now = origPerf;
  }

  const resp = calls.find(([cmd]) => cmd === "proativo_responder");
  assert.deepEqual(resp, [
    "proativo_responder",
    {
      ocorrenciaId: "cnl-000000000001",
      versaoPedido: 2,
      decisao: "aprovar",
      impressao: "imp-exata-42",
    },
  ]);
  assert.equal(State.pendingApproval, null);

  unlisten();
  assert.equal(
    (listeners.get("proativo-missao-confirmacao") ?? []).length,
    0,
    "unlisten remove o ouvinte da ilha",
  );
});

test("ilha: recusar envia decisao recusar, recolher nunca aprova e resposta recusada mostra mensagem", async () => {
  const calls = [];
  setupListenerInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "proativo_responder") {
      return {
        resultado: "recusada",
        mensagem: "O pedido expirou antes da resposta.",
      };
    }
    return null;
  });

  const host = root();
  const island = new Island(host);
  activeIsland = island;
  const unlisten = await iniciarConfirmacaoProativo(island);

  emitEvent("proativo-missao-confirmacao", EVENTO_CONFIRMACAO());
  await flush();
  island.syncDom();

  // Recolher (fold) não envia nenhuma aprovação nem recusa.
  island.foldApproval();
  await flush();
  assert.equal(
    calls.filter(([cmd]) => cmd === "proativo_responder").length,
    0,
    "recolher nunca aprova automaticamente",
  );
  assert.ok(State.pendingApproval, "pedido continua aguardando após recolher");

  // Reabrir e recusar explicitamente.
  island.expand("approval");
  island.syncDom();
  const origPerf = performance.now;
  performance.now = () => origPerf.call(performance) + 2000;
  try {
    const denyBtn = host
      .find("button")
      .find((b) => b.textContent.includes("Negar"));
    assert.ok(denyBtn, "botão Negar presente na ilha");
    denyBtn.fire("click");
    await flush();
  } finally {
    performance.now = origPerf;
  }

  const resp = calls.find(([cmd]) => cmd === "proativo_responder");
  assert.deepEqual(resp, [
    "proativo_responder",
    {
      ocorrenciaId: "cnl-000000000001",
      versaoPedido: 2,
      decisao: "recusar",
      impressao: "imp-exata-42",
    },
  ]);
  assert.equal(State.pendingApproval, null);
  unlisten();
});

test("Hub Rotinas: exibe confirmação de passo, envia proativo_responder, atualiza missões em proativo-missoes-changed e limpa ao sair", async () => {
  const calls = [];
  let progresso = 1;
  let respostaAtual = { resultado: "efeito", mensagem: "" };
  setupListenerInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "rotinas_view") return ROTINAS_VIEW();
    if (cmd === "proativo_propostas") return [];
    if (cmd === "proativo_missoes") {
      return [FICHA_MISSAO({ progressoFeitos: progresso })];
    }
    if (cmd === "proativo_responder") return respostaAtual;
    return null;
  });

  const page = root();
  const ctx = makeCtx();
  await rotinasPage(page, ctx);
  await flush();

  assert.match(page.textContent, /1 de 2 etapas verificadas/);

  // 1) Evento `proativo-missoes-changed` atualiza a lista sem recarregar a página.
  progresso = 2;
  emitEvent("proativo-missoes-changed", null);
  await flush();
  assert.match(page.textContent, /2 de 2 etapas verificadas/);

  // 2) Evento `proativo-missao-confirmacao` exibe o cartão com ferramenta, motivo, risco e ações.
  emitEvent("proativo-missao-confirmacao", EVENTO_CONFIRMACAO());
  await flush();
  assert.match(page.textContent, /Confirmações de passo de missão/);
  assert.match(page.textContent, /editor_inserir/);
  assert.match(page.textContent, /Inserir rascunho sintético no documento/);
  assert.match(page.textContent, /Risco alto: pede um clique toda vez/);

  // 3) Clicar Aprovar chama `proativo_responder` com `aprovar` e a impressão exata.
  const aprovarBtn = page
    .find("button")
    .find((b) => b.getAttribute("aria-label") === "Aprovar: editor_inserir");
  assert.ok(aprovarBtn, "botão Aprovar presente no Hub");
  aprovarBtn.fire("click");
  await flush();

  assert.deepEqual(
    calls.find(([cmd]) => cmd === "proativo_responder"),
    [
      "proativo_responder",
      {
        ocorrenciaId: "cnl-000000000001",
        versaoPedido: 2,
        decisao: "aprovar",
        impressao: "imp-exata-42",
      },
    ],
  );
  assert.doesNotMatch(
    page.textContent,
    /Confirmações de passo de missão/,
    "cartão some após resposta",
  );

  // 4) Clicar Recusar com resposta expirada mostra a mensagem devolvida pelo Rust.
  respostaAtual = {
    resultado: "ignorada",
    mensagem: "Este pedido já expirou.",
  };
  emitEvent(
    "proativo-missao-confirmacao",
    EVENTO_CONFIRMACAO({
      ocorrenciaId: "cnl-000000000002",
      riscoAlto: false,
      impressao: "imp-exata-99",
    }),
  );
  await flush();
  assert.match(page.textContent, /Pede sua confirmação antes de rodar/);

  const recusarBtn = page
    .find("button")
    .find((b) => b.getAttribute("aria-label") === "Recusar: editor_inserir");
  assert.ok(recusarBtn, "botão Recusar presente no Hub");
  recusarBtn.fire("click");
  await flush();

  assert.deepEqual(
    calls.filter(([cmd]) => cmd === "proativo_responder").at(-1),
    [
      "proativo_responder",
      {
        ocorrenciaId: "cnl-000000000002",
        versaoPedido: 2,
        decisao: "recusar",
        impressao: "imp-exata-99",
      },
    ],
  );
  assert.match(page.textContent, /Este pedido já expirou\./);

  // 5) Sair da página remove todos os ouvintes sem aprovar nada.
  ctx.onLeave?.();
  assert.equal((listeners.get("proativo-missoes-changed") ?? []).length, 0);
  assert.equal((listeners.get("proativo-missao-confirmacao") ?? []).length, 0);
});

test("confirmacaoPassoValida: aceita evento sem tipo/discreto como passo não discreto e rejeita tipos inválidos", () => {
  const legado = EVENTO_CONFIRMACAO();
  assert.equal(confirmacaoPassoValida(legado), true);
  assert.deepEqual(
    {
      tipo: normalizarConfirmacaoProativo(legado).tipo,
      discreto: normalizarConfirmacaoProativo(legado).discreto,
    },
    { tipo: "passo", discreto: false },
  );

  assert.equal(
    confirmacaoPassoValida(
      EVENTO_CONFIRMACAO({
        tipo: "missao",
        discreto: false,
        passoId: "",
        ferramenta: "",
        motivo: "Acompanhar revisão diária",
      }),
    ),
    true,
  );
  assert.equal(
    confirmacaoPassoValida(
      EVENTO_CONFIRMACAO({
        tipo: "missao",
        discreto: true,
        passoId: "",
        ferramenta: "",
        motivo: "",
      }),
    ),
    true,
  );

  assert.equal(
    confirmacaoPassoValida(EVENTO_CONFIRMACAO({ tipo: "outro" })),
    false,
  );
  assert.equal(
    confirmacaoPassoValida(EVENTO_CONFIRMACAO({ tipo: 123 })),
    false,
  );
  assert.equal(
    confirmacaoPassoValida(EVENTO_CONFIRMACAO({ tipo: null })),
    false,
  );
  assert.equal(
    confirmacaoPassoValida(EVENTO_CONFIRMACAO({ discreto: "true" })),
    false,
  );
  assert.equal(
    confirmacaoPassoValida(EVENTO_CONFIRMACAO({ discreto: 1 })),
    false,
  );
  assert.equal(
    confirmacaoPassoValida(EVENTO_CONFIRMACAO({ discreto: null })),
    false,
  );
});

test("ilha: cartão de missão exibe título próprio, objetivo, Recusar, Aprovar e Ver detalhes (abre Rotinas sem decidir)", async () => {
  const calls = [];
  setupListenerInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "proativo_responder") {
      return { resultado: "efeito", mensagem: "" };
    }
    return null;
  });

  const host = root();
  const island = new Island(host);
  activeIsland = island;
  const unlisten = await iniciarConfirmacaoProativo(island);

  emitEvent(
    "proativo-missao-confirmacao",
    EVENTO_CONFIRMACAO({
      ocorrenciaId: "cnl-missao-1",
      missaoId: "ms-rotina-1",
      versaoPedido: 4,
      passoId: "",
      ferramenta: "",
      impressao: "imp-missao-4",
      motivo: "Resumir pendências da manhã",
      riscoAlto: false,
      tipo: "missao",
      discreto: false,
    }),
  );
  await flush();
  island.syncDom();

  assert.equal(State.view, "approval");
  assert.match(host.textContent, /Missão aguardando aprovação/);
  assert.match(host.textContent, /Resumir pendências da manhã/);

  const buttons = host.find("button");
  const verDetalhesBtn = buttons.find((b) =>
    b.textContent.includes("Ver detalhes"),
  );
  const aprovarBtn = buttons.find((b) => b.textContent.includes("Aprovar"));
  const recusarBtn = buttons.find((b) => b.textContent.includes("Recusar"));
  assert.ok(verDetalhesBtn, "botão Ver detalhes presente");
  assert.ok(aprovarBtn, "botão Aprovar presente");
  assert.ok(recusarBtn, "botão Recusar presente");

  // Ver detalhes abre o Hub em Rotinas sem responder nem decidir.
  verDetalhesBtn.fire("click");
  await flush();
  assert.deepEqual(
    calls.find(([cmd]) => cmd === "open_settings_window"),
    ["open_settings_window", { page: "rotinas" }],
  );
  assert.equal(
    calls.filter(([cmd]) => cmd === "proativo_responder").length,
    0,
    "Ver detalhes não decide nada",
  );
  assert.ok(State.pendingApproval, "missão segue aguardando após Ver detalhes");

  // Reabrir e aprovar envia proativo_responder com a mesma impressão.
  island.expand("approval");
  island.syncDom();
  const origPerf = performance.now;
  performance.now = () => origPerf.call(performance) + 2000;
  try {
    const aprovar = host
      .find("button")
      .find((b) => b.textContent.includes("Aprovar"));
    assert.ok(aprovar);
    aprovar.fire("click");
    await flush();
  } finally {
    performance.now = origPerf;
  }

  assert.deepEqual(
    calls.find(([cmd]) => cmd === "proativo_responder"),
    [
      "proativo_responder",
      {
        ocorrenciaId: "cnl-missao-1",
        versaoPedido: 4,
        decisao: "aprovar",
        impressao: "imp-missao-4",
      },
    ],
  );
  assert.equal(State.pendingApproval, null);

  // Novo cartão de missão pode ser recusado.
  emitEvent(
    "proativo-missao-confirmacao",
    EVENTO_CONFIRMACAO({
      ocorrenciaId: "cnl-missao-2",
      passoId: "",
      ferramenta: "",
      impressao: "imp-missao-5",
      motivo: "Organizar lembretes da semana",
      riscoAlto: false,
      tipo: "missao",
      discreto: false,
    }),
  );
  await flush();
  island.syncDom();

  const origPerf2 = performance.now;
  performance.now = () => origPerf2.call(performance) + 2000;
  try {
    const recusar = host
      .find("button")
      .find((b) => b.textContent.includes("Recusar"));
    assert.ok(recusar);
    recusar.fire("click");
    await flush();
  } finally {
    performance.now = origPerf2;
  }
  assert.deepEqual(
    calls.filter(([cmd]) => cmd === "proativo_responder").at(-1),
    [
      "proativo_responder",
      {
        ocorrenciaId: "cnl-missao-2",
        versaoPedido: 2,
        decisao: "recusar",
        impressao: "imp-missao-5",
      },
    ],
  );
  unlisten();
});

test("ilha: cartão discreto mostra só texto genérico, Ver detalhes e Fechar; nunca aprova", async () => {
  const calls = [];
  setupListenerInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    return null;
  });

  const host = root();
  const island = new Island(host);
  activeIsland = island;
  const unlisten = await iniciarConfirmacaoProativo(island);

  emitEvent(
    "proativo-missao-confirmacao",
    EVENTO_CONFIRMACAO({
      ocorrenciaId: "cnl-discreto-1",
      missaoId: "ms-secreta-99",
      passoId: "",
      ferramenta: "ferramenta_privada",
      motivo: "Objetivo privado que não deve aparecer",
      impressao: "imp-discreta",
      tipo: "missao",
      discreto: true,
    }),
  );
  await flush();
  island.syncDom();

  assert.equal(State.view, "approval");
  assert.match(host.textContent, /Lumen precisa da sua decisão/);
  assert.match(
    host.textContent,
    /Os detalhes ficam ocultos durante o compartilhamento de tela\. Abra Rotinas no Hub para revisar quando o compartilhamento terminar\./,
  );
  assert.doesNotMatch(host.textContent, /Objetivo privado/);
  assert.doesNotMatch(host.textContent, /ferramenta_privada/);
  assert.doesNotMatch(host.textContent, /ms-secreta-99/);

  const buttons = host.find("button");
  const verDetalhesBtn = buttons.find((b) =>
    b.textContent.includes("Ver detalhes"),
  );
  const fecharBtn = buttons.find((b) => b.textContent.includes("Fechar"));
  assert.ok(verDetalhesBtn, "botão Ver detalhes presente");
  assert.ok(fecharBtn, "botão Fechar presente");
  assert.equal(
    buttons.some((b) => /Aprovar|Permitir|Recusar|Negar/.test(b.textContent)),
    false,
    "cartão discreto não tem botão de aprovar ou recusar",
  );

  // Atalho Ctrl+Y nunca aprova cartão discreto.
  const origPerf = performance.now;
  performance.now = () => origPerf.call(performance) + 2000;
  try {
    island.viewCommand("approveAllow");
    await flush();
  } finally {
    performance.now = origPerf;
  }
  assert.equal(calls.filter(([cmd]) => cmd === "proativo_responder").length, 0);
  assert.ok(State.pendingApproval);

  // Fechar recolhe sem responder.
  fecharBtn.fire("click");
  await flush();
  assert.notEqual(State.mode, "expanded");
  assert.equal(
    calls.filter(([cmd]) => cmd === "proativo_responder").length,
    0,
    "fechar não responde",
  );
  assert.ok(State.pendingApproval);

  // Reabrir e clicar Ver detalhes abre Rotinas sem responder.
  island.expand("approval");
  island.syncDom();
  const verDetalhes2 = host
    .find("button")
    .find((b) => b.textContent.includes("Ver detalhes"));
  assert.ok(verDetalhes2);
  verDetalhes2.fire("click");
  await flush();
  assert.deepEqual(
    calls.find(([cmd]) => cmd === "open_settings_window"),
    ["open_settings_window", { page: "rotinas" }],
  );
  assert.equal(calls.filter(([cmd]) => cmd === "proativo_responder").length, 0);
  unlisten();
});

test("ilha: cartão some ao receber proativo-missoes-changed (aberto ou recolhido) e não afeta aprovação comum", async () => {
  const calls = [];
  setupListenerInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    return null;
  });

  const host = root();
  const island = new Island(host);
  activeIsland = island;
  const unlisten = await iniciarConfirmacaoProativo(island);

  // 1) Aberto na ilha -> some quando resposta chega em outro canal (`proativo-missoes-changed`).
  emitEvent(
    "proativo-missao-confirmacao",
    EVENTO_CONFIRMACAO({
      ocorrenciaId: "cnl-changed-1",
      tipo: "missao",
      passoId: "",
      ferramenta: "",
      motivo: "Missão respondida no Hub",
      discreto: false,
    }),
  );
  await flush();
  island.syncDom();
  assert.equal(State.view, "approval");

  // O backend avisa "missões mudaram" logo depois de pedir a decisão: o cartão ainda aberto fica.
  emitEvent("proativo-missoes-changed", ["cnl-changed-1"]);
  await flush();
  assert.equal(State.pendingApproval?.requestId, "proativo:cnl-changed-1");

  emitEvent("proativo-missoes-changed", []);
  await flush();
  island.syncDom();
  assert.equal(State.pendingApproval, null);
  assert.notEqual(State.view, "approval");
  assert.equal(calls.filter(([cmd]) => cmd === "proativo_responder").length, 0);

  // 2) Recolhido no modo compacto -> limpa pendência sem expandir a ilha.
  emitEvent(
    "proativo-missao-confirmacao",
    EVENTO_CONFIRMACAO({
      ocorrenciaId: "cnl-changed-2",
      discreto: true,
      passoId: "",
      ferramenta: "",
      motivo: "",
    }),
  );
  await flush();
  island.foldApproval();
  assert.equal(State.mode, "compact");
  assert.ok(State.pendingApproval);

  emitEvent("proativo-missoes-changed", null);
  await flush();
  assert.equal(State.pendingApproval, null);
  assert.equal(State.mode, "compact");

  // 3) Aprovação comum em foco permanece intacta; apenas o item pró-ativo da fila é descartado.
  State.beginApproval({
    requestId: "claude-req-1",
    sessionId: "sess-1",
    pillId: "integration_claude",
    tool: "Bash",
    command: "echo ok",
  });
  handleProativoConfirmacao(
    island,
    EVENTO_CONFIRMACAO({ ocorrenciaId: "cnl-changed-3" }),
  );
  assert.equal(State.approvalQueue.length, 1);

  emitEvent("proativo-missoes-changed", null);
  await flush();
  assert.equal(State.pendingApproval?.requestId, "claude-req-1");
  assert.equal(State.approvalQueue.length, 0);

  unlisten();
  assert.equal((listeners.get("proativo-missao-confirmacao") ?? []).length, 0);
  assert.equal((listeners.get("proativo-missoes-changed") ?? []).length, 0);
});

test("ilha: cartão some quando o prazo vence, sem aprovar nem responder", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => t.mock.timers.reset());

  const calls = [];
  setupListenerInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    return null;
  });

  const host = root();
  const island = new Island(host);
  activeIsland = island;
  const unlisten = await iniciarConfirmacaoProativo(island);

  emitEvent(
    "proativo-missao-confirmacao",
    EVENTO_CONFIRMACAO({
      ocorrenciaId: "cnl-expira-1",
      tipo: "missao",
      passoId: "",
      ferramenta: "",
      motivo: "Missão que expira",
      discreto: false,
    }),
  );
  assert.equal(State.pendingApproval?.requestId, "proativo:cnl-expira-1");
  assert.equal(State.view, "approval");

  t.mock.timers.tick(VENCIMENTO_CONFIRMACAO_PROATIVO_MS - 1);
  assert.equal(State.pendingApproval?.requestId, "proativo:cnl-expira-1");

  t.mock.timers.tick(1);
  assert.equal(State.pendingApproval, null);
  assert.notEqual(State.view, "approval");
  assert.equal(
    calls.filter(([cmd]) => cmd === "proativo_responder").length,
    0,
    "vencimento nunca aprova nem envia resposta",
  );

  unlisten();
});

test("Hub Rotinas: cartão discreto explica bloqueio de privacidade, preserva foco em Verificar novamente e destrava em proativo-confirmacoes-refresh / focus / visibilitychange", async () => {
  const windowListeners = new Map();
  const docListeners = new Map();
  const origWinAdd = window.addEventListener;
  const origWinRemove = window.removeEventListener;
  const origDocAdd = document.addEventListener;
  const origDocRemove = document.removeEventListener;
  const origVis = document.visibilityState;

  window.addEventListener = (type, fn) => {
    const list = windowListeners.get(type) ?? [];
    list.push(fn);
    windowListeners.set(type, list);
  };
  window.removeEventListener = (type, fn) => {
    const list = windowListeners.get(type) ?? [];
    windowListeners.set(
      type,
      list.filter((entry) => entry !== fn),
    );
  };
  document.addEventListener = (type, fn) => {
    const list = docListeners.get(type) ?? [];
    list.push(fn);
    docListeners.set(type, list);
  };
  document.removeEventListener = (type, fn) => {
    const list = docListeners.get(type) ?? [];
    docListeners.set(
      type,
      list.filter((entry) => entry !== fn),
    );
  };

  let confirmacoesAtual = [
    EVENTO_CONFIRMACAO({
      ocorrenciaId: "cnl-disc-hub-1",
      ferramenta: "",
      motivo: "",
      tipo: "passo",
      discreto: true,
      riscoAlto: true,
    }),
  ];
  let confirmacoesCalls = 0;

  setupListenerInvoke(async (cmd) => {
    if (cmd === "rotinas_view") return ROTINAS_VIEW();
    if (cmd === "proativo_propostas") return [];
    if (cmd === "proativo_missoes") return [FICHA_MISSAO()];
    if (cmd === "proativo_confirmacoes") {
      confirmacoesCalls += 1;
      return confirmacoesAtual;
    }
    return null;
  });

  const page = root();
  const ctx = makeCtx();
  try {
    await rotinasPage(page, ctx);
    await flush();

    // 1) Cartão discreto exibe selo de privacidade, aviso explicativo, Verificar novamente e Recusar; sem Aprovar.
    assert.equal(confirmacoesCalls, 1);
    assert.match(page.textContent, /Aguardando confirmação/);
    assert.match(page.textContent, /Oculto durante compartilhamento de tela/);
    assert.match(
      page.textContent,
      /Os detalhes e Aprovar ficam ocultos enquanto o compartilhamento ou bloqueio de tela estiver ativo\./,
    );
    const recheckBtn = page
      .find("button")
      .find(
        (b) =>
          b.getAttribute("data-focus-key") ===
          "missao-confirmacao-cnl-disc-hub-1-recheck",
      );
    const rejectBtn = page
      .find("button")
      .find(
        (b) =>
          b.getAttribute("data-focus-key") ===
          "missao-confirmacao-cnl-disc-hub-1-reject",
      );
    const approveBtn = page
      .find("button")
      .find(
        (b) =>
          b.getAttribute("data-focus-key") ===
          "missao-confirmacao-cnl-disc-hub-1-approve",
      );
    assert.ok(recheckBtn, "botão Verificar novamente presente");
    assert.ok(rejectBtn, "botão Recusar presente");
    assert.equal(
      approveBtn,
      undefined,
      "botão Aprovar oculto enquanto discreto",
    );

    // 2) Clicar Verificar novamente enquanto ainda discreto reconsulta, preserva foco e mostra aviso educado.
    recheckBtn.focus();
    recheckBtn.fire("click");
    await flush();
    assert.equal(confirmacoesCalls, 2);
    assert.equal(
      document.activeElement?.getAttribute?.("data-focus-key"),
      "missao-confirmacao-cnl-disc-hub-1-recheck",
      "foco preservado em Verificar novamente",
    );
    assert.match(
      page.textContent,
      /O compartilhamento ou bloqueio de tela continua ativo\. Os detalhes permanecem ocultos\./,
    );
    assert.equal(
      page
        .find("button")
        .find(
          (b) =>
            b.getAttribute("data-focus-key") ===
            "missao-confirmacao-cnl-disc-hub-1-approve",
        ),
      undefined,
      "Aprovar segue oculto",
    );

    // 3) Foco na janela e visibilitychange=visible reconsultam enquanto há cartão discreto.
    for (const fn of windowListeners.get("focus") ?? []) fn();
    await flush();
    assert.equal(confirmacoesCalls, 3);

    document.visibilityState = "hidden";
    for (const fn of docListeners.get("visibilitychange") ?? []) fn();
    await flush();
    assert.equal(
      confirmacoesCalls,
      3,
      "visibilitychange=hidden não reconsulta",
    );

    document.visibilityState = "visible";
    for (const fn of docListeners.get("visibilitychange") ?? []) fn();
    await flush();
    assert.equal(confirmacoesCalls, 4);

    // 4) Evento `proativo-confirmacoes-refresh` destrava o cartão no lugar com ferramenta, motivo, risco e Aprovar.
    confirmacoesAtual = [
      EVENTO_CONFIRMACAO({
        ocorrenciaId: "cnl-disc-hub-1",
        ferramenta: "editor_inserir",
        motivo: "Inserir rascunho sintético no documento",
        tipo: "passo",
        discreto: false,
        riscoAlto: true,
      }),
    ];
    emitEvent("proativo-confirmacoes-refresh", null);
    await flush();
    assert.equal(confirmacoesCalls, 5);
    assert.match(page.textContent, /editor_inserir/);
    assert.match(page.textContent, /Inserir rascunho sintético no documento/);
    assert.match(page.textContent, /Risco alto: pede um clique toda vez/);
    assert.ok(
      page
        .find("button")
        .find(
          (b) =>
            b.getAttribute("data-focus-key") ===
            "missao-confirmacao-cnl-disc-hub-1-approve",
        ),
      "Aprovar aparece após destravar",
    );
    assert.equal(
      page
        .find("button")
        .find(
          (b) =>
            b.getAttribute("data-focus-key") ===
            "missao-confirmacao-cnl-disc-hub-1-recheck",
        ),
      undefined,
      "Verificar novamente some após destravar",
    );

    // 5) Sem cartão discreto, focus/visibilitychange não fazem novas consultas.
    for (const fn of windowListeners.get("focus") ?? []) fn();
    for (const fn of docListeners.get("visibilitychange") ?? []) fn();
    await flush();
    assert.equal(confirmacoesCalls, 5);

    // 6) Sair da página remove todos os ouvintes adicionados.
    ctx.onLeave?.();
    assert.equal(
      (listeners.get("proativo-confirmacoes-refresh") ?? []).length,
      0,
    );
    assert.equal((windowListeners.get("focus") ?? []).length, 0);
    assert.equal((docListeners.get("visibilitychange") ?? []).length, 0);
  } finally {
    window.addEventListener = origWinAdd;
    window.removeEventListener = origWinRemove;
    document.addEventListener = origDocAdd;
    document.removeEventListener = origDocRemove;
    document.visibilityState = origVis;
  }
});
