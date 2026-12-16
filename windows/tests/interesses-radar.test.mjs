// Interesses do radar no Hub (AP02): a seção da página de vigias, o pedido que cada botão manda pelo id,
// o estado vazio de uma linha e a regra de que um sugerido só ativa com o aceite. Dados 100% sintéticos;
// quem guarda e valida é o Rust, com testes próprios em src-tauri/src/vigia/interesses.rs.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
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

const interesses = await import("../src/core/interesses.ts");
const { interessesRadarSecao } = await import("../src/hub/pages/vigia.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");

const DESDE = Date.UTC(2026, 11, 5, 15, 30);

const ativo = (extra = {}) => ({
  id: "int-1",
  tema: "Lançamento do Parser",
  fonte: "dono",
  estado: "ativo",
  desdeMs: DESDE,
  ...extra,
});

const sugerido = (extra = {}) => ({
  id: "int-2",
  tema: "Versão nova do Parser",
  fonte: "lumen",
  estado: "sugerido",
  desdeMs: DESDE,
  ...extra,
});

/**
 * Monta a seção com o Rust simulado. `lista` é a resposta de `vigia_interesses`; `respostas` troca a
 * resposta de um comando (por nome) quando o teste precisa.
 */
async function montar(lista, respostas = {}) {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd in respostas) return respostas[cmd](args);
    return lista;
  };
  const host = root();
  const secao = interessesRadarSecao();
  host.append(secao.el);
  await secao.reload();
  await flush();
  return { host, calls };
}

const botao = (host, rotulo) =>
  host.find("button").find((b) => b.textContent === rotulo);

// ── Regras puras ──────────────────────────────────────────────────────────────

test("ativo oferece Pausar e Remover; pausado oferece Continuar; sugerido oferece Aceitar e Recusar", () => {
  assert.deepEqual(interesses.acoesDoInteresse(ativo()), ["pausar", "remover"]);
  assert.deepEqual(interesses.acoesDoInteresse(ativo({ estado: "pausado" })), [
    "retomar",
    "remover",
  ]);
  assert.deepEqual(interesses.acoesDoInteresse(sugerido()), [
    "aceitar",
    "recusar",
  ]);
});

test("a lista só é aceita no formato do Rust", () => {
  assert.equal(
    interesses.listaInteressesValida({ ativos: [ativo()], sugeridos: [] }),
    true,
  );
  assert.equal(
    interesses.listaInteressesValida({ ativos: [], sugeridos: [] }),
    true,
  );
  assert.equal(interesses.listaInteressesValida({ ativos: [] }), false);
  assert.equal(interesses.listaInteressesValida("nao-e-lista"), false);
  assert.equal(
    interesses.listaInteressesValida({
      ativos: [{ id: "x" }],
      sugeridos: [],
    }),
    false,
  );
});

test("fonte e desde quando aparecem em português, sem texto de página", () => {
  assert.equal(interesses.fonteLabel("dono"), "Escrito por você");
  assert.equal(interesses.fonteLabel("lumen"), "Sugerido pelo Lumen");
  assert.match(
    interesses.desdeLabel(DESDE),
    /^Desde \d{2}\/\d{2} \d{2}:\d{2}$/,
  );
});

// ── A seção no Hub ────────────────────────────────────────────────────────────

test("abrir só lê; mostra ativos com fonte e data, pausados e sugeridos", async () => {
  const { host, calls } = await montar({
    ativos: [
      ativo(),
      ativo({ id: "int-3", tema: "Pacote novo", estado: "pausado" }),
    ],
    sugeridos: [sugerido()],
  });
  const texto = host.textContent;
  assert.match(texto, /Interesses do radar/);
  assert.match(texto, /Temas ativos/);
  assert.match(texto, /Lançamento do Parser/);
  assert.match(texto, /Escrito por você · Desde \d{2}\/\d{2} \d{2}:\d{2}/);
  assert.match(texto, /Pacote novo/);
  assert.match(texto, /Em pausa/);
  assert.match(texto, /Sugeridos, aguardando você/);
  assert.match(texto, /Versão nova do Parser/);
  assert.match(texto, /Sugerido pelo Lumen/);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["vigia_interesses"],
    "abrir só lê",
  );
});

test("estado vazio é uma linha; o único botão é o de criar", async () => {
  const { host } = await montar({ ativos: [], sugeridos: [] });
  assert.match(host.textContent, /Nenhum interesse ainda\./);
  assert.equal(host.find("button").length, 1);
  assert.equal(botao(host, "Adicionar").textContent, "Adicionar");
});

test("Adicionar manda o tema escrito; a lista volta com o novo e o campo esvazia", async () => {
  const criado = ativo({ id: "int-9", tema: "Pacote novo", fonte: "dono" });
  const { host, calls } = await montar(
    { ativos: [], sugeridos: [] },
    {
      vigia_interesse_criar: () => ({ ativos: [criado], sugeridos: [] }),
    },
  );
  const campo = host.find("input")[0];
  campo.value = "Pacote novo";
  campo.fire("input");
  botao(host, "Adicionar").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "vigia_interesse_criar",
    { tema: "Pacote novo" },
  ]);
  assert.match(host.textContent, /Pacote novo/);
  assert.match(host.textContent, /Escrito por você/);
  assert.equal(host.find("input")[0].value, "");
});

test("Enter no campo também cria; outra tecla não envia", async () => {
  const { host, calls } = await montar(
    { ativos: [], sugeridos: [] },
    {
      vigia_interesse_criar: () => ({ ativos: [], sugeridos: [] }),
    },
  );
  const campo = host.find("input")[0];
  campo.value = "Tema por Enter";
  campo.fire("input");
  campo.fire("keydown", { key: "a" });
  await flush();
  assert.equal(calls.filter((c) => c[0] === "vigia_interesse_criar").length, 0);
  campo.fire("keydown", { key: "Enter" });
  await flush();
  assert.deepEqual(calls.at(-1), [
    "vigia_interesse_criar",
    { tema: "Tema por Enter" },
  ]);
});

test("tema inválido ou repetido mostra o erro curto e mantém o que foi digitado", async () => {
  const { host } = await montar(
    { ativos: [ativo()], sugeridos: [] },
    {
      vigia_interesse_criar: () => {
        throw "Este tema já está no radar.";
      },
    },
  );
  const campo = host.find("input")[0];
  campo.value = "Lançamento do Parser";
  campo.fire("input");
  botao(host, "Adicionar").fire("click");
  await flush();
  assert.match(host.textContent, /Este tema já está no radar\./);
  assert.equal(host.find("input")[0].value, "Lançamento do Parser");
  assert.match(host.textContent, /Temas ativos/);
});

test("Pausar e Continuar mandam o pedido certo pelo id", async () => {
  const { host, calls } = await montar(
    { ativos: [ativo()], sugeridos: [] },
    {
      vigia_interesse_acao: () => ({
        ativos: [ativo({ estado: "pausado" })],
        sugeridos: [],
      }),
    },
  );
  botao(host, "Pausar").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "vigia_interesse_acao",
    { pedido: { id: "int-1", acao: "pausar" } },
  ]);
  assert.match(host.textContent, /Em pausa/);
  botao(host, "Continuar").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "vigia_interesse_acao",
    { pedido: { id: "int-1", acao: "retomar" } },
  ]);
});

test("Remover pede confirmação; só a confirmação manda o pedido de remover", async () => {
  const { host, calls } = await montar(
    { ativos: [ativo()], sugeridos: [] },
    {
      vigia_interesse_acao: () => ({ ativos: [], sugeridos: [] }),
    },
  );
  botao(host, "Remover").fire("click");
  await flush();
  assert.equal(
    calls.filter((c) => c[0] === "vigia_interesse_acao").length,
    0,
    "antes da confirmação, nada sai",
  );
  botao(host, "Confirmar exclusão").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "vigia_interesse_acao",
    { pedido: { id: "int-1", acao: "remover" } },
  ]);
  assert.match(host.textContent, /Nenhum interesse ainda\./);
});

test("Aceitar move o sugerido para ativos; Recusar manda recusar sem confirmação", async () => {
  const depoisDoAceite = {
    ativos: [
      ativo({ id: "int-2", tema: "Versão nova do Parser", fonte: "lumen" }),
    ],
    sugeridos: [],
  };
  const { host, calls } = await montar(
    { ativos: [], sugeridos: [sugerido()] },
    {
      vigia_interesse_acao: (args) =>
        args.pedido.acao === "aceitar"
          ? depoisDoAceite
          : { ativos: [], sugeridos: [] },
    },
  );
  botao(host, "Aceitar").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "vigia_interesse_acao",
    { pedido: { id: "int-2", acao: "aceitar" } },
  ]);
  assert.doesNotMatch(host.textContent, /Sugeridos, aguardando você/);
  assert.match(host.textContent, /Temas ativos/);

  const outro = await montar({ ativos: [], sugeridos: [sugerido()] });
  botao(outro.host, "Recusar").fire("click");
  await flush();
  assert.deepEqual(outro.calls.at(-1), [
    "vigia_interesse_acao",
    { pedido: { id: "int-2", acao: "recusar" } },
  ]);
  assert.equal(
    outro.host
      .find("button")
      .find((b) => b.textContent === "Confirmar exclusão"),
    undefined,
    "recusar um sugerido não pede confirmação",
  );
});

test("uma ação recusada mostra o motivo e mantém a lista que estava na tela", async () => {
  const { host } = await montar(
    { ativos: [ativo()], sugeridos: [] },
    {
      vigia_interesse_acao: () => {
        throw "Este interesse não existe mais.";
      },
    },
  );
  botao(host, "Pausar").fire("click");
  await flush();
  assert.match(host.textContent, /Este interesse não existe mais\./);
  assert.match(host.textContent, /Lançamento do Parser/);
});

test("resposta que não é a lista do radar mostra erro, sem quebrar a página", async () => {
  const { host } = await montar("nao-e-lista");
  assert.match(
    host.textContent,
    /Não foi possível ler os interesses do radar\./,
  );
  assert.equal(
    host.find("button").length,
    1,
    "só o campo novo, sem ação de lista",
  );
});
