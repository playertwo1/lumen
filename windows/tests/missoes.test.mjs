// Missões no Hub (AP04.6): a ficha, as ações que ela oferece e o pedido que cada uma manda, a
// confirmação em dois cliques do cancelar e o estado vazio. Dados 100% sintéticos; quem decide o
// estado e aprova é o Rust, com testes próprios em src-tauri/src/proativo/missao.rs.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { flush, makeCtxFor } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const missoes = await import("../src/core/missoes.ts");
const { missoesSecao } = await import("../src/hub/pages/missoes.ts");
const { rotinasPage } = await import("../src/hub/pages/rotinas.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);
setLanguage("pt-BR");

const OBJETIVO = "Ler a pauta sintética da reunião";

const ficha = (extra = {}) => ({
  id: "ms-1",
  objetivo: OBJETIVO,
  resultadoEsperado: "Rascunho sintético pronto para revisão",
  etapas: ["pagina_ler", "editor_inserir"],
  progressoFeitos: 1,
  progressoTotal: 2,
  modo: "navegador_isolado",
  motivoModo:
    "Lê sites públicos em perfil isolado, sem cookies pessoais nem rede privada.",
  permissoes: ["pagina_ler"],
  proximaExecucaoMs: null,
  estado: "aguardando aprovação",
  revisarUtilidade: false,
  impressao: "imp-1",
  ...extra,
});

/** Monta a seção com o Rust simulado: `resposta` vira o retorno de `proativo_missoes`. */
async function montar(respostaLista, { ativa = () => true } = {}) {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_missoes") return respostaLista;
    if (cmd === "proativo_missao_acao") return respostaLista;
    return null;
  };
  const host = root();
  const secao = missoesSecao(ativa);
  host.append(secao.el);
  await secao.reload();
  await flush();
  return { host, calls, secao };
}

const botao = (host, rotulo) =>
  host.find("button").find((b) => b.textContent === rotulo);

// ── Regras puras ──────────────────────────────────────────────────────────────

test("cada estado oferece só as ações que o núcleo aceita; cancelada não oferece nada", () => {
  assert.deepEqual(missoes.acoesDaFicha(ficha({ estado: "ativa" })), [
    "pausar",
    "cancelar",
  ]);
  assert.deepEqual(missoes.acoesDaFicha(ficha({ estado: "pausada" })), [
    "retomar",
    "cancelar",
  ]);
  assert.deepEqual(
    missoes.acoesDaFicha(ficha({ estado: "aguardando aprovação" })),
    ["aprovar", "cancelar"],
  );
  assert.deepEqual(missoes.acoesDaFicha(ficha({ estado: "cancelada" })), []);
});

test("a lista só é aceita no formato da ficha; a resposta das rotinas não passa", () => {
  assert.equal(missoes.fichasValidas([ficha()]), true);
  assert.equal(missoes.fichasValidas([]), true);
  assert.equal(missoes.fichasValidas({ rotinas: [], propostas: [] }), false);
  assert.equal(missoes.fichasValidas([{}]), false);
  assert.equal(missoes.fichasValidas(null), false);
});

test("progresso, estado e modo saem em pt-BR a partir do que o núcleo contou", () => {
  assert.equal(
    missoes.progressoTexto(ficha({ progressoFeitos: 1, progressoTotal: 3 })),
    "1 de 3 etapas verificadas",
  );
  assert.equal(missoes.estadoLabel("pausada"), "Em pausa");
  assert.equal(
    missoes.estadoLabel("aguardando aprovação"),
    "Esperando sua aprovação",
  );
  assert.equal(missoes.modoLabel("navegador_isolado"), "Navegador isolado");
  assert.equal(missoes.modoLabel("servidor_futuro"), "Servidor futuro");
});

test("cancelar avisa que não volta; pausar diz que só esta missão para", () => {
  assert.match(missoes.dicaDaAcao("cancelar"), /de vez/);
  assert.match(missoes.dicaDaAcao("pausar"), /só esta missão/);
});

// ── A seção no Hub ────────────────────────────────────────────────────────────

test("a ficha mostra objetivo, resultado, etapas, progresso, modo com motivo, permissões e próxima execução", async () => {
  const { host, calls } = await montar([ficha()]);
  const texto = host.textContent;
  assert.match(texto, /Ler a pauta sintética da reunião/);
  assert.match(
    texto,
    /Resultado esperado: Rascunho sintético pronto para revisão/,
  );
  assert.match(texto, /pagina_ler/);
  assert.match(texto, /editor_inserir/);
  assert.match(texto, /1 de 2 etapas verificadas/);
  assert.match(
    texto,
    /Modo: Navegador isolado\. Lê sites públicos em perfil isolado/,
  );
  assert.match(texto, /Permissões: pagina_ler/);
  assert.match(texto, /Próxima execução: Nenhuma execução agendada/);
  assert.match(texto, /Estado: Esperando sua aprovação/);
  assert.doesNotMatch(texto, /Ainda é útil\?/, "sem revisão quando não aplica");
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["proativo_missoes"],
    "abrir só lê",
  );
});

test("etapas e permissões mostram o nome da ferramenta, não o id interno", async () => {
  const { host } = await montar([
    ficha({ etapas: ["audio", "brilho"], permissoes: ["audio", "brilho"] }),
  ]);
  const texto = host.textContent;
  assert.match(texto, /Volume/);
  assert.match(texto, /Brilho/);
  assert.match(texto, /Permissões: Volume, Brilho/);
  assert.doesNotMatch(texto, /\baudio\b/, "o id interno não aparece");
  assert.doesNotMatch(texto, /\bbrilho\b/, "o id interno não aparece");
});

test("revisar utilidade aparece quando o núcleo a marca", async () => {
  const { host } = await montar([ficha({ revisarUtilidade: true })]);
  assert.match(host.textContent, /Ainda é útil\? Não tem prazo/);
});

test("estado vazio é uma linha, sem botão", async () => {
  const { host } = await montar([]);
  assert.match(
    host.textContent,
    /Nenhuma missão ainda\. Nada roda sem a sua aprovação\./,
  );
  assert.equal(host.find("button").length, 0);
});

test("ativa: pausar manda o pedido certo, sem impressão", async () => {
  const { host, calls } = await montar([ficha({ estado: "ativa" })]);
  botao(host, "Pausar").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_missao_acao",
    { pedido: { id: "ms-1", acao: "pausar", impressao: null } },
  ]);
});

test("pausada: retomar manda o pedido certo", async () => {
  const { host, calls } = await montar([ficha({ estado: "pausada" })]);
  botao(host, "Continuar").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_missao_acao",
    { pedido: { id: "ms-1", acao: "retomar", impressao: null } },
  ]);
});

test("aguardando aprovação: aprovar manda a impressão que o dono viu", async () => {
  const { host, calls } = await montar([ficha({ impressao: "imp-visto" })]);
  botao(host, "Aprovar").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_missao_acao",
    { pedido: { id: "ms-1", acao: "aprovar", impressao: "imp-visto" } },
  ]);
});

test("cancelar pede confirmação: o primeiro clique não manda nada; Manter desfaz", async () => {
  const { host, calls } = await montar([ficha({ estado: "ativa" })]);
  botao(host, "Cancelar").fire("click");
  await flush();
  assert.equal(
    calls.filter((c) => c[0] === "proativo_missao_acao").length,
    0,
    "o primeiro clique só abre a confirmação",
  );
  assert.match(
    host.textContent,
    /Cancelar “Ler a pauta sintética da reunião”\? Não tem volta\./,
  );
  botao(host, "Manter").fire("click");
  await flush();
  assert.equal(
    calls.filter((c) => c[0] === "proativo_missao_acao").length,
    0,
    "Manter não manda nada",
  );
  assert.doesNotMatch(
    host.textContent,
    /Não tem volta\./,
    "a confirmação some",
  );
});

test("cancelar em dois cliques: o segundo manda o cancelamento", async () => {
  const { host, calls } = await montar([ficha({ estado: "ativa" })]);
  botao(host, "Cancelar").fire("click");
  await flush();
  botao(host, "Cancelar missão").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_missao_acao",
    { pedido: { id: "ms-1", acao: "cancelar", impressao: null } },
  ]);
});

test("cada botão tem nome com o objetivo e dica pelo título", async () => {
  const { host } = await montar([ficha({ estado: "ativa" })]);
  const pausar = botao(host, "Pausar");
  assert.equal(pausar.title, missoes.dicaDaAcao("pausar"));
  assert.match(
    pausar.getAttribute("aria-label") ?? "",
    /Ler a pauta sintética/,
  );
});

test("cancelada: aparece com o estado, sem nenhum botão", async () => {
  const { host } = await montar([ficha({ estado: "cancelada" })]);
  assert.match(host.textContent, /Estado: Cancelado/);
  assert.equal(host.find("button").length, 0);
});

test("erro do Rust aparece na seção e a lista anterior fica na tela", async () => {
  const { host } = await montar([ficha({ estado: "ativa" })]);
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    throw "Missão desconhecida.";
  };
  botao(host, "Pausar").fire("click");
  await flush();
  assert.match(host.textContent, /Missão desconhecida\./);
  assert.match(host.textContent, /Ler a pauta sintética da reunião/);
});

test("resposta tardia com a página fechada não redesenha", async () => {
  const { host } = await montar([], { ativa: () => false });
  internals.invoke = async (cmd) =>
    cmd.startsWith("plugin:") ? undefined : [ficha()];
  const secao = missoesSecao(() => false);
  host.append(secao.el);
  await secao.reload();
  await flush();
  assert.doesNotMatch(secao.el.textContent, /Ler a pauta sintética/);
});

test("a seção não tem timer (D10: 0 % de CPU)", () => {
  for (const file of [
    "../src/core/missoes.ts",
    "../src/hub/pages/missoes.ts",
  ]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(
      src,
      /setInterval|setTimeout|requestAnimationFrame/,
      file,
    );
  }
});

// ── P3: integração no Hub (Rotinas, Propostas e Missões) ──────────────────────

const ROTINAS_VIEW_BASE = () => ({
  rotinas: [],
  propostas: [],
  ferramentas: [],
  maxPassos: 20,
  maxNome: 40,
  vigias: [],
});

const EVENTO_CONFIRMACAO_HUB = (extra = {}) => ({
  ocorrenciaId: "cnl-hub-1",
  missaoId: "ms-1",
  versaoPedido: 1,
  passoId: "p-1",
  ferramenta: "editor_inserir",
  impressao: "imp-1",
  motivo: "Inserir rascunho sintético",
  riscoAlto: true,
  tipo: "passo",
  discreto: false,
  ...extra,
});

async function montarRotinas(handler) {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return originalInvoke(cmd, args);
    calls.push([cmd, args]);
    return handler(cmd, args);
  };
  const page = root();
  const ctx = makeCtx();
  await rotinasPage(page, ctx);
  await flush();
  return { page, ctx, calls };
}

test("Hub: evento tipo missao é aceito sem duplicar a ficha que já aparece na lista de missões", async () => {
  let listaMissoes = [ficha()];
  const { page, ctx } = await montarRotinas(async (cmd) => {
    if (cmd === "rotinas_view") return ROTINAS_VIEW_BASE();
    if (cmd === "proativo_propostas") return [];
    if (cmd === "proativo_missoes") return listaMissoes;
    return null;
  });
  try {
    assert.equal(page.querySelectorAll('[data-kind="missao"]').length, 1);

    emit(
      "proativo-missao-confirmacao",
      EVENTO_CONFIRMACAO_HUB({
        ocorrenciaId: "cnl-ms-1",
        missaoId: "ms-1",
        passoId: "",
        ferramenta: "",
        motivo: OBJETIVO,
        riscoAlto: false,
        tipo: "missao",
        discreto: false,
      }),
    );
    await flush();

    assert.equal(
      page.querySelectorAll('[data-kind="missao-confirmacao"]').length,
      0,
      "não duplica a ficha que já aparece na lista de missões",
    );
    assert.equal(page.querySelectorAll('[data-kind="missao"]').length, 1);

    // Se chegar evento tipo "missao" antes da lista ter a ficha, exibe usando o motivo e some ao carregar.
    emit(
      "proativo-missao-confirmacao",
      EVENTO_CONFIRMACAO_HUB({
        ocorrenciaId: "cnl-ms-2",
        missaoId: "ms-2",
        passoId: "",
        ferramenta: "",
        motivo: "Nova missão aguardando",
        riscoAlto: false,
        tipo: "missao",
        discreto: false,
      }),
    );
    await flush();

    const pendente = page.querySelectorAll('[data-kind="missao-confirmacao"]');
    assert.equal(pendente.length, 1);
    assert.match(pendente[0].textContent, /Nova missão aguardando/);

    listaMissoes = [
      ficha(),
      ficha({ id: "ms-2", objetivo: "Nova missão aguardando" }),
    ];
    emit("proativo-missoes-changed", null);
    await flush();

    assert.equal(
      page.querySelectorAll('[data-kind="missao-confirmacao"]').length,
      0,
      "ao entrar na lista de missões, o cartão de confirmação não fica duplicado",
    );
    assert.equal(page.querySelectorAll('[data-kind="missao"]').length, 2);
  } finally {
    ctx.onLeave?.();
    internals.invoke = originalInvoke;
  }
});

test("Hub: evento discreto omite botão Aprovar e tipo/discreto inválidos são ignorados", async () => {
  const { page, ctx } = await montarRotinas(async (cmd) => {
    if (cmd === "rotinas_view") return ROTINAS_VIEW_BASE();
    if (cmd === "proativo_propostas") return [];
    if (cmd === "proativo_missoes") return [];
    return null;
  });
  try {
    emit(
      "proativo-missao-confirmacao",
      EVENTO_CONFIRMACAO_HUB({
        ocorrenciaId: "cnl-invalido",
        tipo: "outro",
      }),
    );
    await flush();
    assert.equal(
      page.querySelectorAll('[data-kind="missao-confirmacao"]').length,
      0,
    );

    emit(
      "proativo-missao-confirmacao",
      EVENTO_CONFIRMACAO_HUB({
        ocorrenciaId: "cnl-discreto",
        missaoId: "ms-9",
        passoId: "",
        ferramenta: "",
        motivo: "",
        tipo: "missao",
        discreto: true,
      }),
    );
    await flush();

    const cards = page.querySelectorAll('[data-kind="missao-confirmacao"]');
    assert.equal(cards.length, 1);
    assert.match(cards[0].textContent, /Aguardando confirmação/);
    assert.equal(
      cards[0].find("button").find((b) => b.textContent === "Aprovar"),
      undefined,
      "modo discreto não mostra botão Aprovar",
    );
    assert.ok(
      cards[0].find("button").find((b) => b.textContent === "Recusar"),
      "modo discreto mantém Recusar",
    );
  } finally {
    ctx.onLeave?.();
    internals.invoke = originalInvoke;
  }
});

test("Hub: confirmação não some em erro, encaminhada ou recusada e permite tentar de novo; remove só em efeito ou ignorada", async () => {
  let proximaResposta = async () => {
    throw "Falha momentânea de canal.";
  };
  const { page, ctx, calls } = await montarRotinas(async (cmd) => {
    if (cmd === "rotinas_view") return ROTINAS_VIEW_BASE();
    if (cmd === "proativo_propostas") return [];
    if (cmd === "proativo_missoes") return [ficha({ estado: "ativa" })];
    if (cmd === "proativo_responder") return proximaResposta();
    return null;
  });
  try {
    emit("proativo-missao-confirmacao", EVENTO_CONFIRMACAO_HUB());
    await flush();
    assert.equal(
      page.querySelectorAll('[data-kind="missao-confirmacao"]').length,
      1,
    );

    // 1) Erro do Rust: cartão permanece visível com a mensagem e permite tentar de novo.
    botao(page, "Aprovar").fire("click");
    await flush();
    assert.equal(
      page.querySelectorAll('[data-kind="missao-confirmacao"]').length,
      1,
    );
    assert.match(page.textContent, /Falha momentânea de canal\./);
    assert.equal(botao(page, "Aprovar").disabled, false);

    // 2) Resultado "encaminhada": cartão permanece visível com a mensagem e permite tentar de novo.
    proximaResposta = async () => ({
      resultado: "encaminhada",
      mensagem: "Responda no PC.",
    });
    botao(page, "Aprovar").fire("click");
    await flush();
    assert.equal(
      page.querySelectorAll('[data-kind="missao-confirmacao"]').length,
      1,
    );
    assert.match(page.textContent, /Responda no PC\./);
    assert.equal(botao(page, "Aprovar").disabled, false);

    // 3) Resultado "recusada": cartão permanece visível com a mensagem e permite tentar de novo.
    proximaResposta = async () => ({
      resultado: "recusada",
      mensagem: "A impressão mudou. Revise antes de aprovar.",
    });
    botao(page, "Aprovar").fire("click");
    await flush();
    assert.equal(
      page.querySelectorAll('[data-kind="missao-confirmacao"]').length,
      1,
    );
    assert.match(
      page.textContent,
      /A impressão mudou\. Revise antes de aprovar\./,
    );
    assert.equal(botao(page, "Aprovar").disabled, false);

    // 4) Nova tentativa com resultado "efeito": remove o cartão e recarrega missões.
    const missoesAntes = calls.filter(([c]) => c === "proativo_missoes").length;
    proximaResposta = async () => ({ resultado: "efeito", mensagem: "" });
    botao(page, "Aprovar").fire("click");
    await flush();
    assert.equal(
      page.querySelectorAll('[data-kind="missao-confirmacao"]').length,
      0,
    );
    assert.ok(
      calls.filter(([c]) => c === "proativo_missoes").length > missoesAntes,
      "recarrega missões após efeito",
    );

    // 5) Resultado "ignorada": remove o cartão e exibe a mensagem devolvida.
    emit(
      "proativo-missao-confirmacao",
      EVENTO_CONFIRMACAO_HUB({ ocorrenciaId: "cnl-hub-2" }),
    );
    await flush();
    assert.equal(
      page.querySelectorAll('[data-kind="missao-confirmacao"]').length,
      1,
    );
    proximaResposta = async () => ({
      resultado: "ignorada",
      mensagem: "Este pedido já foi respondido em outro canal.",
    });
    botao(page, "Recusar").fire("click");
    await flush();
    assert.equal(
      page.querySelectorAll('[data-kind="missao-confirmacao"]').length,
      0,
    );
    assert.match(
      page.textContent,
      /Este pedido já foi respondido em outro canal\./,
    );
  } finally {
    ctx.onLeave?.();
    internals.invoke = originalInvoke;
  }
});

internals.invoke = originalInvoke;

test("Hub: aberto depois do aviso, mostra o passo que já esperava e tira quando outro lugar responde", async () => {
  let abertas = [EVENTO_CONFIRMACAO_HUB({ tipo: "passo", discreto: false })];
  const { page, ctx } = await montarRotinas(async (cmd) => {
    if (cmd === "rotinas_view") return ROTINAS_VIEW_BASE();
    if (cmd === "proativo_propostas") return [];
    if (cmd === "proativo_missoes") return [ficha({ estado: "ativa" })];
    if (cmd === "proativo_confirmacoes") return abertas;
    return null;
  });
  const cartoes = () =>
    page.querySelectorAll('[data-kind="missao-confirmacao"]').length;
  try {
    assert.equal(cartoes(), 1);
    emit("proativo-missoes-changed", null);
    await flush();
    assert.equal(cartoes(), 1, "o passo ainda aberto não some nem duplica");
    abertas = [];
    emit("proativo-missoes-changed", null);
    await flush();
    assert.equal(cartoes(), 0);
  } finally {
    ctx.onLeave?.();
    internals.invoke = originalInvoke;
  }
});

test("Hub: Acompanhar como missão só aparece em rotina aprovada e manda a impressão vista", async () => {
  const rotina = (id, aprovada) => ({
    id,
    nome: `rotina-${id}`,
    passos: [
      { ferramenta: "ping", argumentos: {}, risco: "low", descricao: "" },
    ],
    horario: null,
    vigia: null,
    aprovada,
    erro: null,
    impressao: `imp-${id}`,
    ultima: null,
  });
  const { page, ctx, calls } = await montarRotinas(async (cmd) => {
    if (cmd === "rotinas_view")
      return {
        ...ROTINAS_VIEW_BASE(),
        rotinas: [rotina("r1", true), rotina("r2", false)],
      };
    if (cmd === "proativo_propostas") return [];
    if (cmd === "proativo_missoes") return [];
    if (cmd === "proativo_missao_de_rotina") return [];
    return null;
  });
  try {
    const botoes = page
      .find("button")
      .filter((b) => b.textContent === "Acompanhar como missão");
    assert.equal(botoes.length, 1);
    botoes[0].fire("click");
    await flush();
    assert.deepEqual(
      calls.find(([cmd]) => cmd === "proativo_missao_de_rotina"),
      ["proativo_missao_de_rotina", { id: "r1", impressao: "imp-r1" }],
    );
    assert.match(page.textContent, /Missão criada/);
  } finally {
    ctx.onLeave?.();
    internals.invoke = originalInvoke;
  }
});
