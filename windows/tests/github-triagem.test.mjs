// A triagem de um repositório na vista "Repositórios" da aba GitHub (MC02): estados escritos, CI conferido
// por SHA (sem checks e desconhecido nunca verdes), "N de M", links só para github.com, foco e a regra de
// resposta atrasada. Só dados sintéticos: um repositório de exemplo, sem conta, token ou caminho de ninguém.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();
document.addEventListener = () => {};
document.documentElement = { lang: "pt-BR" };

const {
  FILTROS_PR,
  contagemDe,
  corChecks,
  filtrarPrs,
  rotuloChecks,
  rotuloConflito,
  rotuloEstadoPr,
  triagemAindaValida,
} = await import("../src/core/github-triagem.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const { githubTab } = await import("../src/painel/aba-github.ts");

beforeEach(() => setLanguage("pt-BR"));

const REPO = "sintetico/alfa";
const URL_PR = (n) => `https://github.com/${REPO}/pull/${n}`;

const pr = (n, extra = {}) => ({
  number: n,
  title: `PR sintética ${n}`,
  url: URL_PR(n),
  autor: "sintetico-bot",
  estado: "aberta",
  checks: "verde",
  revisao: "approved",
  conflito: false,
  criadaEm: "2026-12-01T10:00:00Z",
  ...extra,
});

const PRS = [
  pr(1),
  pr(2, {
    estado: "rascunho",
    checks: "desconhecido",
    revisao: "unknown",
    conflito: null,
  }),
  pr(3, {
    estado: "fechada",
    checks: "nenhum",
    revisao: "unknown",
    conflito: null,
    url: "javascript:alert(1)",
  }),
  pr(4, {
    estado: "integrada",
    checks: "vermelho",
    revisao: "changesRequested",
    conflito: null,
  }),
];

const triagem = (extra = {}) => ({
  repo: REPO,
  prs: PRS,
  prsTotal: 120,
  issues: [
    {
      number: 10,
      title: "Issue sintética",
      url: `https://github.com/${REPO}/issues/10`,
      autor: "sintetico",
      criadaEm: "2026-12-02T10:00:00Z",
    },
  ],
  issuesTotal: 3,
  release: {
    nome: "v1.0.0",
    url: `https://github.com/${REPO}/releases/tag/v1.0.0`,
    publicadaEm: "2026-12-10T10:00:00Z",
  },
  lidoEm: Date.UTC(2026, 11, 20, 10, 0),
  ...extra,
});

const REPOS = {
  kind: "ready",
  inv: {
    login: "sintetico",
    repos: [
      {
        id: "R_alfa",
        nameWithOwner: REPO,
        url: `https://github.com/${REPO}`,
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
  },
};

function base(extra = {}) {
  return {
    info: undefined,
    proposals: [],
    selected: null,
    select: () => {},
    connect: () => {},
    proposalDetail: () => [],
    copyLink: () => {},
    view: "repositorios",
    onView: () => {},
    repos: REPOS,
    favoritos: new Set(),
    ...extra,
  };
}

/** O detalhe da aba (à direita), onde a triagem aparece. */
const detalhe = (view) => view.querySelectorAll(".pn-gh-detail")[0];

/** Os botões de um elemento, achados pela chave de foco. */
const porChave = (el, chave) =>
  el
    .querySelectorAll("button")
    .filter((b) => b.getAttribute("data-focus-key") === chave);

const chips = (el) => el.querySelectorAll(".pn-gh-chip").map((c) => c);

test("os textos dos estados saem escritos, e o filtro cobre a ordem certa", () => {
  assert.deepEqual(FILTROS_PR, [
    "todas",
    "aberta",
    "rascunho",
    "fechada",
    "integrada",
  ]);
  assert.equal(rotuloEstadoPr("aberta"), "Aberta");
  assert.equal(rotuloEstadoPr("rascunho"), "Rascunho");
  assert.equal(rotuloEstadoPr("fechada"), "Fechada sem merge");
  assert.equal(rotuloEstadoPr("integrada"), "Integrada");
  assert.deepEqual(
    filtrarPrs(PRS, "fechada").map((p) => p.number),
    [3],
  );
  assert.equal(filtrarPrs(PRS, "todas").length, 4);
  assert.equal(filtrarPrs(PRS, "integrada")[0].number, 4);
});

test("'Sem checks' e 'desconhecido' nunca são verdes; só o verde confirmado ganha o tom de sucesso", () => {
  assert.equal(corChecks("verde"), "success");
  assert.equal(corChecks("nenhum"), "unknown");
  assert.equal(corChecks("desconhecido"), "unknown");
  assert.equal(corChecks("pendente"), "pending");
  assert.equal(corChecks("vermelho"), "failure");
  assert.equal(rotuloChecks("nenhum"), "Sem checks");
  assert.equal(rotuloChecks("desconhecido"), "CI: desconhecido");
  assert.equal(rotuloChecks("verde"), "CI: passando");
});

test("conflito: só o que o GitHub confirmou aparece como conflito", () => {
  assert.equal(rotuloConflito(true), "Conflito");
  assert.equal(rotuloConflito(false), "Sem conflito");
  assert.equal(rotuloConflito(null), "Conflito: ainda verificando");
});

test("'N de M': quantas foram lidas de quantas existem", () => {
  assert.equal(contagemDe(4, 120), "4 de 120");
});

test("a resposta de uma leitura só vale para o repositório aberto e a leitura mais recente", () => {
  assert.equal(triagemAindaValida(REPO, 2, REPO, 2), true);
  // Trocou de repositório: a resposta do anterior não vale.
  assert.equal(triagemAindaValida("sintetico/beta", 3, REPO, 2), false);
  // Uma leitura mais nova foi pedida depois: a antiga não vale, mesmo do mesmo repositório.
  assert.equal(triagemAindaValida(REPO, 3, REPO, 2), false);
  // Painel fechado (nada aberto): nada vale.
  assert.equal(triagemAindaValida(null, 2, REPO, 2), false);
  assert.equal(triagemAindaValida("", 1, "", 1), false);
});

test("a triagem mostra estados escritos, CI por SHA, revisão, conflito, o 'N de M' e a release", () => {
  const view = githubTab(
    base({
      triagem: {
        repo: REPO,
        filtro: "todas",
        estado: { kind: "ready", triagem: triagem() },
      },
    }),
  );
  const d = detalhe(view);
  assert.match(d.textContent, /sintetico\/alfa/);
  assert.match(d.textContent, /Pull requests · 4 de 120/);
  assert.match(d.textContent, /Issues abertas · 1 de 3/);
  assert.match(d.textContent, /Última release/);
  assert.match(d.textContent, /v1\.0\.0/);
  const titulos = d.querySelectorAll(".pn-row-title").map((t) => t.textContent);
  assert.ok(titulos.includes("PR sintética 1"));
  assert.ok(titulos.includes("PR sintética 4"));
  const textos = chips(d).map((c) => c.textContent);
  assert.ok(textos.includes("Aberta") && textos.includes("Rascunho"));
  assert.ok(
    textos.includes("Fechada sem merge") && textos.includes("Integrada"),
  );
  assert.ok(textos.includes("Sem checks"), "sem checks escrito");
  assert.ok(textos.includes("CI: desconhecido"), "desconhecido escrito");
  assert.ok(textos.includes("CI: passando"));
  assert.ok(textos.includes("Conflito") || textos.includes("Sem conflito"));
});

test("'Sem checks' e 'desconhecido' não ganham a classe do CI verde", () => {
  const view = githubTab(
    base({
      triagem: {
        repo: REPO,
        filtro: "todas",
        estado: { kind: "ready", triagem: triagem() },
      },
    }),
  );
  const d = detalhe(view);
  const porTexto = (txt) => chips(d).find((c) => c.textContent === txt);
  assert.equal(porTexto("CI: passando").className.includes("ci-success"), true);
  assert.equal(porTexto("Sem checks").className.includes("ci-success"), false);
  assert.equal(
    porTexto("CI: desconhecido").className.includes("ci-success"),
    false,
  );
  assert.equal(porTexto("Sem checks").className.includes("ci-unknown"), true);
});

test("o filtro mostra só o estado escolhido e a contagem continua sendo 'N de M'", () => {
  const view = githubTab(
    base({
      triagem: {
        repo: REPO,
        filtro: "fechada",
        estado: { kind: "ready", triagem: triagem() },
      },
    }),
  );
  const titulos = detalhe(view)
    .querySelectorAll(".pn-row-title")
    .map((t) => t.textContent);
  assert.ok(titulos.includes("PR sintética 3"));
  assert.ok(!titulos.includes("PR sintética 1"));
  assert.match(detalhe(view).textContent, /Pull requests · 4 de 120/);
});

test("filtro sem nenhuma PR no estado diz isso, e um repositório sem PR diz outra coisa", () => {
  const semIntegrada = triagem({
    prs: PRS.filter((p) => p.estado !== "integrada"),
  });
  const v1 = githubTab(
    base({
      triagem: {
        repo: REPO,
        filtro: "integrada",
        estado: { kind: "ready", triagem: semIntegrada },
      },
    }),
  );
  assert.match(detalhe(v1).textContent, /Nenhuma PR neste filtro\./);
  const vazio = triagem({ prs: [], prsTotal: 0 });
  const v2 = githubTab(
    base({
      triagem: {
        repo: REPO,
        filtro: "todas",
        estado: { kind: "ready", triagem: vazio },
      },
    }),
  );
  assert.match(detalhe(v2).textContent, /Nenhuma PR ainda\./);
});

test("um link que não é de github.com não vira botão de abrir", () => {
  const view = githubTab(
    base({
      triagem: {
        repo: REPO,
        filtro: "todas",
        estado: { kind: "ready", triagem: triagem() },
      },
    }),
  );
  const d = detalhe(view);
  const abrir = (n) => porChave(d, `gh:triage:pr:${n}`).length;
  assert.equal(abrir(1), 1);
  assert.equal(abrir(3), 0, "javascript: não vira link");
});

test("título de terceiros é texto puro, nunca HTML", () => {
  const malicioso = triagem({
    prs: [pr(9, { title: "<b>negrito</b><img src=x>" })],
  });
  const view = githubTab(
    base({
      triagem: {
        repo: REPO,
        filtro: "todas",
        estado: { kind: "ready", triagem: malicioso },
      },
    }),
  );
  const d = detalhe(view);
  const titulo = d
    .querySelectorAll(".pn-row-title")
    .find((t) => t.textContent.includes("negrito"));
  assert.equal(titulo.textContent, "<b>negrito</b><img src=x>");
  assert.equal(d.querySelectorAll("b").length, 0);
  assert.equal(d.querySelectorAll("img").length, 0);
});

test("o botão Triagem de cada repositório abre a leitura daquele repositório", () => {
  const abertos = [];
  const view = githubTab(
    base({ triagem: null, onTriagem: (r) => abertos.push(r) }),
  );
  const botao = view
    .querySelectorAll("button")
    .find(
      (b) => b.getAttribute("data-focus-key") === "gh:triage:sintetico/beta",
    );
  assert.ok(botao, "tem o botão Triagem da linha");
  assert.equal(botao.textContent, "Triagem");
  assert.equal(botao.getAttribute("aria-label"), "Triagem: sintetico/beta");
  botao.fire("click");
  assert.deepEqual(abertos, ["sintetico/beta"]);
});

test("os botões da triagem chamam o painel: atualizar, fechar e filtrar", () => {
  const eventos = [];
  const o = base({
    triagem: {
      repo: REPO,
      filtro: "todas",
      estado: { kind: "ready", triagem: triagem() },
    },
    reloadTriagem: () => eventos.push("atualizar"),
    onTriagemFechar: () => eventos.push("fechar"),
    onTriagemFiltro: (f) => eventos.push(`filtro:${f}`),
  });
  const view = githubTab(o);
  const d = detalhe(view);
  porChave(d, "gh:triage:atualizar")[0].fire("click");
  porChave(d, "gh:triage:fechar")[0].fire("click");
  porChave(d, "gh:triage:filtro:fechada")[0].fire("click");
  assert.deepEqual(eventos, ["atualizar", "fechar", "filtro:fechada"]);
});

test("os filtros marcam o escolhido com aria-pressed", () => {
  const view = githubTab(
    base({
      triagem: {
        repo: REPO,
        filtro: "rascunho",
        estado: { kind: "ready", triagem: triagem() },
      },
    }),
  );
  const d = detalhe(view);
  assert.equal(
    porChave(d, "gh:triage:filtro:rascunho")[0].getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    porChave(d, "gh:triage:filtro:todas")[0].getAttribute("aria-pressed"),
    "false",
  );
});

test("carregando mantém o cabeçalho e os botões na tela, para o foco não se perder", () => {
  const view = githubTab(
    base({
      triagem: { repo: REPO, filtro: "todas", estado: { kind: "loading" } },
    }),
  );
  const d = detalhe(view);
  assert.match(d.textContent, /Carregando…/);
  assert.equal(porChave(d, "gh:triage:atualizar").length, 1);
  assert.equal(porChave(d, "gh:triage:fechar").length, 1);
  assert.equal(
    d
      .querySelectorAll(".pn-row-title")
      .filter((t) => t.textContent.startsWith("PR sint")).length,
    0,
  );
});

test("erro mostra a mensagem e nenhum dado; o botão de nova tentativa refaz a leitura", () => {
  let tentou = 0;
  const view = githubTab(
    base({
      triagem: {
        repo: REPO,
        filtro: "todas",
        estado: {
          kind: "error",
          text: "GitHub limitou as consultas por agora.",
        },
      },
      reloadTriagem: () => tentou++,
    }),
  );
  const d = detalhe(view);
  assert.match(d.textContent, /GitHub limitou as consultas por agora\./);
  assert.equal(
    d
      .querySelectorAll(".pn-row-title")
      .filter((t) => t.textContent.startsWith("PR sint")).length,
    0,
  );
  assert.equal(
    d
      .querySelectorAll("button")
      .filter((b) => b.textContent === "Tentar novamente").length,
    1,
    "o cartão de erro tem o botão de nova tentativa",
  );
  porChave(d, "gh:triage:atualizar")[0].fire("click");
  assert.equal(tentou, 1);
});

test("sem triagem aberta, o detalhe volta ao resumo dos repositórios", () => {
  const view = githubTab(base({ triagem: null }));
  assert.match(detalhe(view).textContent, /Repositórios encontrados: 2/);
});

test("linhas de PR e issue na triagem oferecem ações diretas (Ver Actions e Copiar link)", () => {
  const view = githubTab(
    base({
      triagem: {
        repo: REPO,
        filtro: "todas",
        estado: { kind: "ready", triagem: triagem() },
      },
    }),
  );
  const d = detalhe(view);
  assert.equal(porChave(d, "gh:triage:pr:1:agent").length, 1);
  assert.equal(porChave(d, "gh:triage:pr:1:copy").length, 1);
  assert.equal(porChave(d, "gh:triage:pr:4:actions").length, 1);
  assert.equal(porChave(d, "gh:triage:issue:10:copy").length, 1);
});

test("triagem carregando desabilita Atualizar com aria-busy e triagem pronta reabilita", () => {
  const loadingView = githubTab(
    base({
      triagem: { repo: REPO, filtro: "todas", estado: { kind: "loading" } },
      reloadTriagem: () => {},
    }),
  );
  const reloadBtn = porChave(detalhe(loadingView), "gh:triage:atualizar")[0];
  assert.ok(reloadBtn);
  assert.equal(reloadBtn.disabled, true);
  assert.equal(reloadBtn.getAttribute("aria-busy"), "true");

  const readyView = githubTab(
    base({
      triagem: {
        repo: REPO,
        filtro: "todas",
        estado: { kind: "ready", triagem: triagem() },
      },
      reloadTriagem: () => {},
    }),
  );
  const readyBtn = porChave(detalhe(readyView), "gh:triage:atualizar")[0];
  assert.ok(readyBtn);
  assert.ok(!readyBtn.disabled);
  assert.equal(readyBtn.getAttribute("aria-busy"), null);
});

test("triagem ativa marca apenas o repositório em triagem com aria-current='true' e localiza Pedir a um agente", () => {
  const ptView = githubTab(
    base({
      selected: "inv:sintetico/beta",
      triagem: {
        repo: REPO,
        filtro: "todas",
        estado: { kind: "ready", triagem: triagem() },
      },
    }),
  );
  const activeRows = ptView
    .querySelectorAll(".pn-repo-select")
    .filter((btn) => btn.getAttribute("aria-current") === "true");
  assert.equal(activeRows.length, 1);
  assert.equal(activeRows[0].find(".pn-row-title")[0].textContent, REPO);
  assert.equal(
    porChave(detalhe(ptView), "gh:triage:pr:1:agent")[0].textContent,
    "Pedir a um agente",
  );

  setLanguage("en");
  const enView = githubTab(
    base({
      selected: "inv:sintetico/beta",
      triagem: {
        repo: REPO,
        filtro: "todas",
        estado: { kind: "ready", triagem: triagem() },
      },
    }),
  );
  assert.equal(
    porChave(detalhe(enView), "gh:triage:pr:1:agent")[0].textContent,
    "Ask an agent",
  );
});
