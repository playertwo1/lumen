// O quadro de PRs abertas da página Ajudantes: a separação por situação e o pedido ao agente. Dados sintéticos.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);
installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };

const core = await import("../src/core/prs.ts");
const { prsSection } = await import("../src/hub/pages/prs.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");

const pr = (number, extra = {}) => ({
  id: `sint/app#${number}`,
  title: `PR sintética ${number}`,
  url: `https://github.com/sint/app/pull/${number}`,
  repo: "sint/app",
  number,
  isDraft: false,
  ci: "success",
  review: "unknown",
  conflito: false,
  autor: "bot-sintetico",
  atualizadaEm: "2026-12-20T10:00:00Z",
  ...extra,
});

const lote = () => [
  pr(1, { ci: "failure" }),
  pr(2),
  pr(3, { conflito: true }),
  pr(4, { ci: "pending" }),
  pr(5, { ci: "unknown", repo: "sint/site", id: "sint/site#5" }),
];

test("a situação: conflito vence o CI verde, e as verdes vêm primeiro", () => {
  const prs = lote();
  assert.deepEqual(prs.map(core.situacao), [
    "falhando",
    "verde",
    "conflito",
    "rodando",
    "semCi",
  ]);
  assert.deepEqual(
    core.filtrarPrs(prs, "todas", "").map((p) => p.number),
    [2, 1, 3, 4, 5],
  );
  assert.deepEqual(core.contarPrs(prs, "sint/site"), {
    todas: 1,
    verde: 0,
    falhando: 0,
    conflito: 0,
    rodando: 0,
    semCi: 1,
  });
  assert.deepEqual(prs.map(core.tarefaSugerida), [
    "ci",
    "revisar",
    "conflito",
    "revisar",
    "revisar",
  ]);
});

/** Monta o quadro com um Rust de mentira; devolve o elemento e as chamadas. */
async function montar(respostas = {}) {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd in respostas) return respostas[cmd](args);
    if (cmd === "github_prs_abertas")
      return { prs: lote(), total: 5, aviso: null };
    if (cmd === "github_pr_pasta") return "C:\\sintetico\\app";
    if (cmd === "github_pr_agente") return "Claude Code";
    return undefined;
  };
  const quadro = prsSection();
  const el = quadro.el;
  const botao = (texto) =>
    el.find("button").find((b) => b.textContent.startsWith(texto));
  await flush();
  // A leitura anterior fica guardada por um minuto: cada teste pede a sua.
  botao("Atualizar").fire("click");
  await flush();
  calls.length = 0;
  return { quadro, el, botao, calls };
}

test("mostra cada PR com o selo, abre o link no GitHub e filtra por situação", async () => {
  const { quadro, el, botao, calls } = await montar();
  assert.deepEqual(
    el.find(".pr-chip").map((c) => c.textContent),
    ["CI passou", "CI falhou", "Conflito", "CI rodando", "Sem CI"],
  );
  el.find(".pr-title")[0].fire("click");
  await flush();
  assert.deepEqual(calls, [
    ["open_url", { url: "https://github.com/sint/app/pull/2" }],
  ]);
  botao("Vermelhas").fire("click");
  assert.deepEqual(
    el.find(".pr-title").map((a) => a.textContent),
    ["PR sintética 1"],
  );
  quadro.leave();
});

test("um link fora do github.com não abre", async () => {
  const { quadro, el, calls } = await montar({
    github_prs_abertas: () => ({
      prs: [pr(9, { url: "https://github.com.exemplo.test/x" })],
      total: 1,
      aviso: null,
    }),
  });
  el.find(".pr-title")[0].fire("click");
  await flush();
  assert.deepEqual(calls, []);
  quadro.leave();
});

test("pedir a um agente: nada abre até o clique em Abrir agente, e a tarefa vem sugerida", async () => {
  const { quadro, el, botao, calls } = await montar();
  botao("Vermelhas").fire("click");
  botao("Pedir a um agente").fire("click");
  await flush();
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["github_pr_pasta"],
    "abrir o pedido só procura a pasta",
  );
  assert.equal(botao("Consertar o CI").getAttribute("aria-pressed"), "true");
  assert.match(el.textContent, /a partir da pasta app/);
  botao("Abrir agente").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "github_pr_agente",
    { repo: "sint/app", numero: 1, tarefa: "ci", extra: "", agente: "auto" },
  ]);
  assert.match(el.textContent, /Claude Code aberto na PR #1 de app/);
  assert.equal(el.find(".pr-ask").length, 0);
  quadro.leave();
});

test("sem cópia local o agente não abre até o dono escolher a pasta", async () => {
  const { quadro, botao, calls } = await montar({
    github_pr_pasta: () => null,
    ajudantes_escolher_pasta: () => "C:\\sintetico\\outra",
    ajudantes_associar: () => ({ sessoes: [], associacoes: [], semPasta: [] }),
  });
  botao("Pedir a um agente").fire("click");
  await flush();
  assert.equal(botao("Abrir agente").disabled, true);
  botao("Escolher pasta").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "ajudantes_associar",
    { repo: "sint/app", pasta: "C:\\sintetico\\outra" },
  ]);
  assert.equal(botao("Abrir agente").disabled, false);
  quadro.leave();
});

test("sem conta manda conectar; uma falha ao atualizar mantém a lista na tela", async () => {
  let resposta = () => null;
  const { quadro, el, botao } = await montar({
    github_prs_abertas: () => resposta(),
  });
  assert.match(el.textContent, /Conecte o GitHub no cartão abaixo/);
  resposta = () => ({ prs: lote(), total: 400, aviso: null });
  botao("Atualizar").fire("click");
  await flush();
  assert.match(el.textContent, /Mostrando as 5 mais recentes de 400/);
  resposta = () => {
    throw "sem rede sintética";
  };
  botao("Atualizar").fire("click");
  await flush();
  assert.match(el.textContent, /Não deu para atualizar: sem rede sintética/);
  assert.equal(el.find(".pr-title").length, 5);
  quadro.leave();
});
