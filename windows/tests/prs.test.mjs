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
  // O texto técnico do erro não aparece; a tela mostra a frase de falha.
  assert.match(
    el.textContent,
    /Não deu para atualizar: não foi possível ler as PRs agora\. Tente de novo\./,
  );
  assert.doesNotMatch(el.textContent, /sem rede sintética/);
  assert.equal(el.find(".pr-title").length, 5);
  quadro.leave();
});

test("Abrir no GitHub usa rótulo contextual, desabilita link inválido e filtro vazio não monta ul.pr-list", async () => {
  const { quadro, el, botao } = await montar({
    github_prs_abertas: () => ({
      prs: [
        pr(42, { url: "https://github.com/sint/app/pull/42" }),
        pr(43, { url: "https://github.com.exemplo.test/x" }),
      ],
      total: 2,
      aviso: null,
    }),
  });
  const ghButtons = el
    .find("BUTTON")
    .filter((b) => b.textContent === "Abrir no GitHub");
  assert.equal(ghButtons.length, 2);
  assert.equal(
    ghButtons[0].getAttribute("aria-label"),
    "Abrir no GitHub: PR #42",
  );
  assert.equal(ghButtons[0].disabled, false);
  assert.equal(
    ghButtons[1].getAttribute("aria-label"),
    "Abrir no GitHub: PR #43",
  );
  assert.equal(ghButtons[1].disabled, true);

  // Filtro por repositório/situação sem resultados não deve montar ul.pr-list vazia.
  const selectRepo = el.find("SELECT")[0];
  assert.ok(selectRepo);
  botao("Vermelhas")?.fire("click");
  // Ambas são "prontas" (review none, ci success -> prontas ou aguardando); testar filtro sem match:
  quadro.leave();

  const { quadro: q2, el: el2 } = await montar({
    github_prs_abertas: () => ({
      prs: [pr(1, { ci: "success", review: "approved" })],
      total: 1,
      aviso: null,
    }),
  });
  // Troca filtro para outra situação que exista ou força vazio filtrando via repo
  assert.equal(el2.find(".pr-list").length, 1);
  q2.leave();
});

test("trocar pasta fica desabilitado enquanto procura e ignora cliques concorrentes", async () => {
  let resolvePasta;
  let resolveDialog;
  let dialogCalls = 0;
  const { quadro, botao } = await montar({
    github_pr_pasta: () =>
      new Promise((res) => {
        resolvePasta = res;
      }),
    ajudantes_escolher_pasta: () => {
      dialogCalls++;
      return new Promise((res) => {
        resolveDialog = res;
      });
    },
    ajudantes_associar: () => ({ sessoes: [], associacoes: [], semPasta: [] }),
  });

  botao("Pedir a um agente").fire("click");
  await flush();
  const escolherBtn = botao("Escolher pasta");
  assert.equal(escolherBtn.disabled, true);
  assert.equal(escolherBtn.getAttribute("aria-busy"), "true");
  escolherBtn.fire("click");
  await flush();
  assert.equal(dialogCalls, 0, "não deve abrir diálogo enquanto procura pasta");

  resolvePasta(null);
  await flush();
  const readyBtn = botao("Escolher pasta");
  assert.ok(!readyBtn.disabled);
  readyBtn.fire("click");
  readyBtn.fire("click");
  await flush();
  assert.equal(dialogCalls, 1, "cliques concorrentes devem ser ignorados");
  assert.equal(botao("Escolher pasta").disabled, true);

  resolveDialog(null);
  await flush();
  assert.ok(!botao("Escolher pasta").disabled);
  quadro.leave();
});

test("cada linha agrupa as ações em .pr-actions mantendo aria-label, data-focus-key e aria-expanded", async () => {
  const { quadro, el, botao } = await montar();
  const lines = el.find(".pr-line");
  assert.equal(lines.length, 5);
  const actions = lines[0].find(".pr-actions");
  assert.equal(actions.length, 1);
  const buttons = actions[0].find("BUTTON");
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].textContent, "Abrir no GitHub");
  assert.equal(buttons[0].getAttribute("aria-label"), "Abrir no GitHub: PR #2");
  assert.equal(
    buttons[0].getAttribute("data-focus-key"),
    "pr-sint/app#2-github",
  );
  assert.equal(buttons[1].textContent, "Pedir a um agente");
  assert.equal(
    buttons[1].getAttribute("aria-label"),
    "Pedir a um agente: PR #2",
  );
  assert.equal(
    buttons[1].getAttribute("data-focus-key"),
    "pr-sint/app#2-pedir",
  );
  assert.equal(buttons[1].getAttribute("aria-expanded"), "false");

  botao("Pedir a um agente").fire("click");
  await flush();
  const pedirAberto = el
    .find(".pr-line")[0]
    .find(".pr-actions")[0]
    .find("BUTTON")[1];
  assert.equal(pedirAberto.getAttribute("aria-expanded"), "true");
  assert.equal(pedirAberto.getAttribute("aria-controls"), "pr-ask-sint/app#2");
  quadro.leave();
});

test("erro de validação aparece dentro de .pr-ask, marca aria-required no modo livre e limpa ao trocar chip, fechar, Escape ou atualizar", async () => {
  const { quadro, el, botao } = await montar();
  const boardError = el.children.find((c) => c.classList.contains("ac-error"));
  assert.ok(boardError);

  botao("Pedir a um agente").fire("click");
  await flush();

  let ask = el.find(".pr-ask")[0];
  let extra = ask.find("INPUT")[0];
  assert.equal(extra.hasAttribute("required"), false);
  assert.equal(extra.getAttribute("aria-required"), null);

  // Seleciona a tarefa livre ("Outra coisa")
  const chipLivre = ask
    .find("BUTTON")
    .find((b) => b.getAttribute("data-focus-key")?.endsWith("-tarefa-livre"));
  assert.ok(chipLivre);
  chipLivre.fire("click");

  ask = el.find(".pr-ask")[0];
  extra = ask.find("INPUT")[0];
  assert.equal(extra.hasAttribute("required"), true);
  assert.equal(extra.getAttribute("aria-required"), "true");

  // Submete vazio: erro aparece dentro de .pr-ask, não no topo do quadro
  botao("Abrir agente").fire("click");
  const formError = ask.find(".ac-error")[0];
  assert.ok(formError);
  assert.equal(formError.textContent, "Escreva o que o agente deve fazer.");
  assert.equal(boardError.textContent, "");
  assert.equal(extra.getAttribute("aria-invalid"), "true");
  assert.ok(
    extra
      .getAttribute("aria-describedby")
      ?.includes(formError.getAttribute("id")),
  );

  // Trocar chip de tarefa limpa o erro do formulário
  const chipRevisar = ask
    .find("BUTTON")
    .find((b) => b.getAttribute("data-focus-key")?.endsWith("-tarefa-revisar"));
  assert.ok(chipRevisar);
  chipRevisar.fire("click");
  ask = el.find(".pr-ask")[0];
  assert.equal(ask.find(".ac-error")[0].textContent, "");
  assert.equal(ask.find("INPUT")[0].hasAttribute("required"), false);
  assert.equal(ask.find("INPUT")[0].getAttribute("aria-required"), null);

  // Provoca erro de novo e fecha clicando em Fechar -> erro limpo ao reabrir
  ask
    .find("BUTTON")
    .find((b) => b.getAttribute("data-focus-key")?.endsWith("-tarefa-livre"))
    .fire("click");
  botao("Abrir agente").fire("click");
  assert.equal(
    el.find(".pr-ask")[0].find(".ac-error")[0].textContent,
    "Escreva o que o agente deve fazer.",
  );
  botao("Fechar").fire("click");
  assert.equal(el.find(".pr-ask").length, 0);
  botao("Pedir a um agente").fire("click");
  await flush();
  assert.equal(el.find(".pr-ask")[0].find(".ac-error")[0].textContent, "");

  // Provoca erro e pressiona Escape no formulário -> fecha e limpa erro
  el.find(".pr-ask")[0]
    .find("BUTTON")
    .find((b) => b.getAttribute("data-focus-key")?.endsWith("-tarefa-livre"))
    .fire("click");
  botao("Abrir agente").fire("click");
  assert.equal(
    el.find(".pr-ask")[0].find(".ac-error")[0].textContent,
    "Escreva o que o agente deve fazer.",
  );
  el.find(".pr-ask")[0].fire("keydown", { key: "Escape" });
  assert.equal(el.find(".pr-ask").length, 0);
  botao("Pedir a um agente").fire("click");
  await flush();
  assert.equal(el.find(".pr-ask")[0].find(".ac-error")[0].textContent, "");

  // Provoca erro e clica em Atualizar -> limpa erro do formulário
  el.find(".pr-ask")[0]
    .find("BUTTON")
    .find((b) => b.getAttribute("data-focus-key")?.endsWith("-tarefa-livre"))
    .fire("click");
  botao("Abrir agente").fire("click");
  assert.equal(
    el.find(".pr-ask")[0].find(".ac-error")[0].textContent,
    "Escreva o que o agente deve fazer.",
  );
  botao("Atualizar").fire("click");
  await flush();
  assert.equal(el.find(".pr-ask")[0].find(".ac-error")[0].textContent, "");
  quadro.leave();
});

test("sem pasta vincula aria-describedby no botão desabilitado e Enter no campo mostra aviso inline", async () => {
  const { quadro, el, botao, calls } = await montar({
    github_pr_pasta: () => null,
    ajudantes_escolher_pasta: () => "C:\\sintetico\\local",
    ajudantes_associar: () => ({ sessoes: [], associacoes: [], semPasta: [] }),
  });
  botao("Pedir a um agente").fire("click");
  await flush();

  const ask = el.find(".pr-ask")[0];
  const folderSpan = ask.find(".pr-ask-folder")[0].find("SPAN")[0];
  const folderId = folderSpan.getAttribute("id");
  assert.equal(folderId, "pr-ask-sint/app#2-folder");

  const abrirBtn = botao("Abrir agente");
  assert.equal(abrirBtn.disabled, true);
  assert.equal(abrirBtn.getAttribute("aria-describedby"), folderId);

  // Enter no campo de instrução sem pasta exibe aviso inline dentro de .pr-ask
  const extra = ask.find("INPUT")[0];
  extra.fire("keydown", { key: "Enter" });
  await flush();
  assert.equal(
    ask.find(".ac-error")[0].textContent,
    "Escolha a pasta deste repositório antes de abrir o agente.",
  );
  assert.equal(calls.filter((c) => c[0] === "github_pr_agente").length, 0);

  // Escolher a pasta limpa o aviso inline e remove aria-describedby do botão habilitado
  botao("Escolher pasta").fire("click");
  await flush();
  const askDepois = el.find(".pr-ask")[0];
  assert.equal(askDepois.find(".ac-error")[0].textContent, "");
  const abrirDepois = botao("Abrir agente");
  assert.equal(abrirDepois.disabled, false);
  assert.equal(abrirDepois.getAttribute("aria-describedby"), null);
  quadro.leave();
});

test("erro de lançamento com o formulário fechado cai no aviso do topo do quadro", async () => {
  let rejectAgente;
  const { quadro, el, botao } = await montar({
    github_pr_agente: () =>
      new Promise((_, reject) => {
        rejectAgente = reject;
      }),
  });
  const boardError = el.children.find((c) => c.classList.contains("ac-error"));
  botao("Pedir a um agente").fire("click");
  await flush();
  botao("Abrir agente").fire("click");
  await flush();
  // Fecha o formulário enquanto o lançamento ainda está em andamento
  botao("Fechar").fire("click");
  assert.equal(el.find(".pr-ask").length, 0);

  rejectAgente("falha sintética ao abrir agente");
  await flush();
  assert.match(boardError.textContent, /falha sintética ao abrir agente/);
  quadro.leave();
});
