// Missões no Hub (AP04.6): a ficha, as ações que ela oferece e o pedido que cada uma manda, a
// confirmação em dois cliques do cancelar e o estado vazio. Dados 100% sintéticos; quem decide o
// estado e aprova é o Rust, com testes próprios em src-tauri/src/proativo/missao.rs.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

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
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;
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

internals.invoke = originalInvoke;
