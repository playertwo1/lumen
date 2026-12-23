// A vista "Repositórios" da aba GitHub: a parte pura (favoritos, ordem, busca, hora) e o que a tela mostra.
// Só dados sintéticos: repositórios de exemplo, sem conta, token ou caminho de ninguém.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();
document.addEventListener = () => {};
document.documentElement = { lang: "pt-BR" };

const { alternarFavorito, filtrarRepos, lerFavoritos, ordenarRepos, quando } =
  await import("../src/core/aba-github.ts");
const { setLanguage, t } = await import("../src/i18n/i18n.ts");
const { githubTab } = await import("../src/painel/aba-github.ts");

beforeEach(() => setLanguage("pt-BR"));

const repo = (nome, extra = {}) => ({
  id: `R_${nome}`,
  nameWithOwner: nome,
  url: `https://github.com/${nome}`,
  updatedAt: "2026-12-20T10:00:00Z",
  ...extra,
});

const ALFA = repo("sintetico/alfa");
const BETA = repo("sintetico/beta");
const GAMA = repo("sintetico/gama");

const inv = (extra = {}) => ({
  login: "sintetico",
  repos: [ALFA, BETA, GAMA],
  lidoEm: Date.UTC(2026, 11, 20, 10, 0),
  antigo: false,
  erro: null,
  ...extra,
});

function base(extra = {}) {
  return {
    info: undefined,
    proposals: [],
    selected: null,
    select: () => {},
    connect: () => {},
    proposalDetail: () => [],
    copyLink: () => {},
    ...extra,
  };
}

test("favoritos guardados: lê a lista e ignora o que não é nome", () => {
  assert.deepEqual([...lerFavoritos(null)], []);
  assert.deepEqual([...lerFavoritos("lixo {")], []);
  assert.deepEqual([...lerFavoritos('{"a":1}')], []);
  assert.deepEqual(
    [...lerFavoritos('["sintetico/alfa", 3, "sintetico/gama"]')],
    ["sintetico/alfa", "sintetico/gama"],
  );
});

test("alternarFavorito favorita e desfavorita sem mexer no conjunto de origem", () => {
  const origem = new Set(["sintetico/alfa"]);
  const ligado = alternarFavorito(origem, "sintetico/beta");
  assert.deepEqual([...ligado], ["sintetico/alfa", "sintetico/beta"]);
  const desligado = alternarFavorito(ligado, "sintetico/alfa");
  assert.deepEqual([...desligado], ["sintetico/beta"]);
  assert.deepEqual([...origem], ["sintetico/alfa"]);
});

test("ordenarRepos põe os favoritos no topo e mantém a ordem do GitHub em cada grupo", () => {
  const ordem = ordenarRepos([ALFA, BETA, GAMA], new Set(["sintetico/gama"]));
  assert.deepEqual(
    ordem.map((r) => r.nameWithOwner),
    ["sintetico/gama", "sintetico/alfa", "sintetico/beta"],
  );
});

test("filtrarRepos busca pelo dono/nome sem diferenciar maiúsculas", () => {
  assert.deepEqual(
    filtrarRepos([ALFA, BETA, GAMA], "BETA").map((r) => r.nameWithOwner),
    ["sintetico/beta"],
  );
  assert.equal(filtrarRepos([ALFA, BETA], "   ").length, 2);
  assert.equal(filtrarRepos([ALFA, BETA], "zzz").length, 0);
});

test("quando mostra a data e a hora de um instante válido, e vazio para lixo", () => {
  assert.notEqual(quando("2026-12-20T10:00:00Z"), "");
  assert.notEqual(quando(Date.UTC(2026, 11, 20, 10, 0)), "");
  assert.equal(quando("não é data"), "");
});

test("a vista Repositórios lista os favoritos no topo, com estrela apertável e link", () => {
  const favoritados = [];
  const view = githubTab(
    base({
      view: "repositorios",
      onView: () => {},
      repos: { kind: "ready", inv: inv() },
      favoritos: new Set(["sintetico/beta"]),
      onFavorito: (nome) => favoritados.push(nome),
      query: "",
    }),
  );
  assert.match(view.textContent, /Repositórios encontrados: 3/);
  const linhas = view.querySelectorAll(".pn-repo-row");
  assert.equal(linhas.length, 3);
  assert.equal(
    linhas[0].find(".pn-row-title")[0].textContent,
    "sintetico/beta",
  );
  const estrela = linhas[0].find("button")[0];
  assert.equal(estrela.getAttribute("aria-pressed"), "true");
  assert.equal(
    linhas[1].find("button")[0].getAttribute("aria-pressed"),
    "false",
  );
  estrela.fire("click");
  assert.deepEqual(favoritados, ["sintetico/beta"]);
  const abrir = linhas[0].find("button").map((b) => b.textContent);
  assert.ok(abrir.includes(t("Open on GitHub")));
  assert.match(linhas[0].textContent, /Atualizado em/);
});

test("um link que não é de github.com não vira botão de abrir", () => {
  const view = githubTab(
    base({
      view: "repositorios",
      onView: () => {},
      repos: {
        kind: "ready",
        inv: inv({
          repos: [repo("sintetico/ruim", { url: "javascript:alert(1)" })],
        }),
      },
      favoritos: new Set(),
    }),
  );
  const linha = view.querySelectorAll(".pn-repo-row")[0];
  assert.equal(linha.find("button").length, 1, "só a estrela, sem Abrir");
});

test("dado antigo (a leitura de agora falhou) mostra a hora e o erro", () => {
  const view = githubTab(
    base({
      view: "repositorios",
      onView: () => {},
      repos: {
        kind: "ready",
        inv: inv({ antigo: true, erro: "Tente de novo mais tarde." }),
      },
      favoritos: new Set(),
    }),
  );
  assert.match(view.textContent, /Mostrando os dados salvos de/);
  assert.match(
    view.textContent,
    /Não deu para atualizar: Tente de novo mais tarde\./,
  );
  assert.equal(view.querySelectorAll(".pn-repo-row").length, 3);
});

test("sem conta escolhida a vista leva a Conectar e não mostra lista", () => {
  let conectou = 0;
  const view = githubTab(
    base({
      view: "repositorios",
      onView: () => {},
      connect: () => conectou++,
      repos: { kind: "ready", inv: inv({ login: null, repos: [] }) },
      favoritos: new Set(),
    }),
  );
  assert.match(view.textContent, /Conecte o GitHub para ver seus repositórios/);
  assert.equal(view.querySelectorAll(".pn-repo-row").length, 0);
  view
    .find("button")
    .find((b) => b.textContent === t("Connect GitHub"))
    .fire("click");
  assert.equal(conectou, 1);
});

test("erro sem dados mostra a mensagem, sem lista", () => {
  const view = githubTab(
    base({
      view: "repositorios",
      onView: () => {},
      repos: {
        kind: "error",
        text: "O GitHub limitou as consultas por agora.",
      },
      favoritos: new Set(),
    }),
  );
  assert.match(view.textContent, /O GitHub limitou as consultas por agora\./);
  assert.equal(view.querySelectorAll(".pn-repo-row").length, 0);
});

test("a busca da vista filtra a lista e diz quando nada combina", () => {
  const view = githubTab(
    base({
      view: "repositorios",
      onView: () => {},
      repos: { kind: "ready", inv: inv() },
      favoritos: new Set(),
    }),
  );
  const busca = view.querySelectorAll("input")[0];
  busca.value = "gama";
  busca.fire("input");
  assert.equal(view.querySelectorAll(".pn-repo-row").length, 1);
  busca.value = "zzz";
  busca.fire("input");
  assert.equal(view.querySelectorAll(".pn-repo-row").length, 0);
  assert.match(view.textContent, /Nenhum repositório corresponde à busca\./);
});

test("o seletor de vista aparece nas duas telas e marca a vista atual", () => {
  const sem = githubTab(base({ info: undefined, view: "atividade" }));
  assert.doesNotMatch(
    sem.textContent,
    /Repositórios/,
    "sem onView, sem seletor",
  );

  const com = githubTab(
    base({ info: undefined, view: "atividade", onView: () => {} }),
  );
  const botoes = com.querySelectorAll("button");
  const atividade = botoes.find((b) => b.textContent === t("Activity"));
  const repositorios = botoes.find((b) => b.textContent === t("Repositories"));
  assert.ok(atividade && repositorios);
  assert.equal(atividade.getAttribute("aria-pressed"), "true");
  assert.equal(repositorios.getAttribute("aria-pressed"), "false");
});
