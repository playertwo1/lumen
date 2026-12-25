// A vista "Repositórios" da aba GitHub: a parte pura (favoritos, ordem, busca, hora) e o que a tela mostra.
// Só dados sintéticos: repositórios de exemplo, sem conta, token ou caminho de ninguém.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();
document.addEventListener = () => {};
document.documentElement = { lang: "pt-BR" };

const {
  alternarFavorito,
  filtrarRepos,
  lerFavoritos,
  ordenarRepos,
  quando,
  repoCloneCommand,
  repoInventoryKey,
  repoSubPageLink,
} = await import("../src/core/aba-github.ts");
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
  const selecionados = [];
  const view = githubTab(
    base({
      view: "repositorios",
      onView: () => {},
      repos: { kind: "ready", inv: inv() },
      favoritos: new Set(["sintetico/beta"]),
      onFavorito: (nome) => favoritados.push(nome),
      select: (key) => selecionados.push(key),
      query: "",
    }),
  );
  assert.match(view.textContent, /Repositórios encontrados: 3/);
  const linhas = view.querySelectorAll(".pn-repo-row");
  assert.equal(linhas.length, 3);
  const selectBtn = linhas[0].querySelector(".pn-repo-select");
  assert.ok(selectBtn);
  assert.equal(selectBtn.tagName, "BUTTON");
  assert.equal(selectBtn.getAttribute("type"), "button");
  assert.equal(
    selectBtn.getAttribute("data-focus-key"),
    "gh:repo:sintetico/beta",
  );
  assert.equal(selectBtn.find("button").length, 0, "sem botões aninhados");
  assert.equal(
    selectBtn.find(".pn-row-title")[0].textContent,
    "sintetico/beta",
  );
  const acoes0 = linhas[0].querySelector(".pn-repo-actions");
  const acoes1 = linhas[1].querySelector(".pn-repo-actions");
  const estrela = acoes0.find("button")[0];
  assert.equal(estrela.getAttribute("aria-pressed"), "true");
  assert.equal(acoes1.find("button")[0].getAttribute("aria-pressed"), "false");
  estrela.fire("click");
  assert.deepEqual(favoritados, ["sintetico/beta"]);
  assert.deepEqual(
    selecionados,
    [],
    "clicar em botão de ação não seleciona a linha",
  );
  selectBtn.fire("click");
  assert.deepEqual(selecionados, [repoInventoryKey("sintetico/beta")]);
  const abrir = acoes0.find("button").map((b) => b.textContent);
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
  const acoes = linha.querySelector(".pn-repo-actions");
  assert.equal(acoes.find("button").length, 1, "só a estrela, sem Abrir");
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

test("repoSubPageLink, repoCloneCommand e repoInventoryKey derivam links seguros e rejeitam URLs inválidas", () => {
  assert.equal(
    repoSubPageLink(ALFA.url, "pulls"),
    "https://github.com/sintetico/alfa/pulls",
  );
  assert.equal(
    repoSubPageLink(ALFA.url, "issues"),
    "https://github.com/sintetico/alfa/issues",
  );
  assert.equal(
    repoSubPageLink(ALFA.url, "actions"),
    "https://github.com/sintetico/alfa/actions",
  );
  assert.equal(
    repoSubPageLink(ALFA.url, "releases"),
    "https://github.com/sintetico/alfa/releases",
  );
  assert.equal(repoSubPageLink("javascript:alert(1)", "pulls"), null);
  assert.equal(repoSubPageLink("https://evil.example/a/b", "issues"), null);

  assert.equal(
    repoCloneCommand(ALFA.url),
    "git clone https://github.com/sintetico/alfa.git",
  );
  assert.equal(
    repoCloneCommand("https://github.com/sintetico/alfa.git"),
    "git clone https://github.com/sintetico/alfa.git",
  );
  assert.equal(repoCloneCommand("javascript:alert(1)"), null);
  assert.equal(repoInventoryKey("sintetico/alfa"), "inv:sintetico/alfa");
});

test("filtrarRepos suporta somente favoritos e a barra de filtros permite alternar e limpar", () => {
  const favs = new Set(["sintetico/beta"]);
  assert.deepEqual(
    filtrarRepos([ALFA, BETA, GAMA], "", {
      onlyFavorites: true,
      favoritos: favs,
    }).map((r) => r.nameWithOwner),
    ["sintetico/beta"],
  );

  let toggledOnlyFavs = null;
  let lastQuery = null;
  const view = githubTab(
    base({
      view: "repositorios",
      onView: () => {},
      repos: { kind: "ready", inv: inv() },
      favoritos: favs,
      onlyFavorites: true,
      onOnlyFavorites: (next) => {
        toggledOnlyFavs = next;
      },
      query: "beta",
      onQuery: (q) => {
        lastQuery = q;
      },
    }),
  );
  assert.equal(view.querySelectorAll(".pn-repo-row").length, 1);
  const favBtn = view
    .querySelectorAll("button")
    .find((b) => b.getAttribute("data-focus-key") === "gh:repos:only-favs");
  assert.ok(favBtn);
  assert.equal(favBtn.getAttribute("aria-pressed"), "true");
  favBtn.fire("click");
  assert.equal(toggledOnlyFavs, false);

  const clearBtn = view
    .querySelectorAll("button")
    .find((b) => b.getAttribute("data-focus-key") === "gh:repos:clear-filters");
  assert.ok(clearBtn, "Limpar filtros aparece quando há filtro ativo");
  clearBtn.fire("click");
  assert.equal(lastQuery, "");
  assert.equal(toggledOnlyFavs, false);
});

test("selecionar um repositório marca a linha ativa e mostra ações rápidas no detalhe", () => {
  const copied = [];
  const view = githubTab(
    base({
      view: "repositorios",
      onView: () => {},
      repos: { kind: "ready", inv: inv() },
      favoritos: new Set(["sintetico/alfa"]),
      selected: repoInventoryKey("sintetico/alfa"),
      copyLink: (text) => copied.push(text),
    }),
  );

  const activeRow = view.querySelector(".pn-repo-row.on");
  assert.ok(activeRow, "linha selecionada recebe classe .on");
  assert.equal(activeRow.getAttribute("tabindex"), null);
  assert.equal(activeRow.getAttribute("aria-current"), null);
  const activeSelect = activeRow.querySelector(".pn-repo-select");
  assert.ok(activeSelect);
  assert.equal(activeSelect.getAttribute("aria-current"), "true");

  const detail = view.querySelector(".pn-gh-detail");
  assert.ok(detail);
  const labels = detail.querySelectorAll("button").map((b) => b.textContent);
  assert.ok(labels.includes(t("Open on GitHub")));
  assert.ok(labels.includes("Pull Requests"));
  assert.ok(labels.includes("Issues"));
  assert.ok(labels.includes("Actions"));
  assert.ok(labels.includes("Releases"));
  assert.ok(labels.includes("Copiar link"));
  assert.ok(labels.includes("Copiar comando clone"));

  detail
    .querySelectorAll("button")
    .find((b) => b.textContent === "Copiar link")
    .fire("click");
  detail
    .querySelectorAll("button")
    .find((b) => b.textContent === "Copiar comando clone")
    .fire("click");
  assert.deepEqual(copied, [
    "https://github.com/sintetico/alfa",
    "git clone https://github.com/sintetico/alfa.git",
  ]);
});

test("wireMasterList move o foco nas linhas de repositório e reload fica desabilitado ao carregar", () => {
  const view = githubTab(
    base({
      view: "repositorios",
      onView: () => {},
      repos: { kind: "ready", inv: inv() },
      favoritos: new Set(),
    }),
  );
  const rows = view.querySelectorAll(".pn-repo-row");
  const selects = view.querySelectorAll(".pn-repo-select");
  assert.equal(rows[0].getAttribute("tabindex"), null);
  assert.equal(rows[1].getAttribute("tabindex"), null);
  assert.equal(selects[0].getAttribute("tabindex"), "0");
  assert.equal(selects[1].getAttribute("tabindex"), "-1");
  selects[0].focus();
  rows[0].parentElement.fire("keydown", { key: "ArrowDown" });
  assert.equal(document.activeElement, selects[1]);
  assert.equal(selects[1].getAttribute("tabindex"), "0");

  const favBtn = rows[1].querySelector(".pn-repo-actions").find("button")[0];
  favBtn.focus();
  rows[0].parentElement.fire("keydown", { key: "ArrowDown" });
  assert.equal(
    document.activeElement,
    favBtn,
    "ArrowDown em botão de ação não sequestra o foco",
  );
  assert.equal(selects[1].getAttribute("tabindex"), "0");

  const loadingView = githubTab(
    base({
      view: "repositorios",
      onView: () => {},
      repos: { kind: "loading" },
      favoritos: new Set(),
      reloadRepos: () => {},
    }),
  );
  const reloadBtn = loadingView
    .querySelectorAll("button")
    .find((b) => b.getAttribute("data-focus-key") === "gh:repos:reload");
  assert.ok(reloadBtn);
  assert.equal(reloadBtn.disabled, true);
  assert.equal(reloadBtn.getAttribute("aria-busy"), "true");
});

test("com triagem aberta, somente a linha em triagem recebe aria-current='true' mesmo com outro selected", () => {
  const view = githubTab(
    base({
      view: "repositorios",
      onView: () => {},
      repos: { kind: "ready", inv: inv() },
      favoritos: new Set(),
      selected: repoInventoryKey("sintetico/alfa"),
      triagem: {
        repo: "sintetico/beta",
        filtro: "todas",
        estado: { kind: "loading" },
      },
    }),
  );

  const activeRows = view
    .querySelectorAll(".pn-repo-select")
    .filter((btn) => btn.getAttribute("aria-current") === "true");
  assert.equal(activeRows.length, 1);
  assert.equal(
    activeRows[0].find(".pn-row-title")[0].textContent,
    "sintetico/beta",
  );
  assert.equal(view.querySelectorAll(".pn-repo-row.on").length, 1);
});

test("botão de copiar comando clone passa mensagem específica e rótulos da vista respeitam o idioma ativo", () => {
  const calls = [];
  const ptView = githubTab(
    base({
      view: "repositorios",
      onView: () => {},
      repos: { kind: "ready", inv: inv() },
      favoritos: new Set(["sintetico/alfa"]),
      selected: repoInventoryKey("sintetico/alfa"),
      onlyFavorites: true,
      copyLink: (text, msg) => calls.push([text, msg]),
    }),
  );

  const ptButtons = ptView.querySelectorAll("button").map((b) => b.textContent);
  assert.ok(ptButtons.includes("Somente favoritos"));
  assert.ok(ptButtons.includes("Limpar filtros"));
  assert.ok(ptButtons.includes("Copiar comando clone"));

  ptView
    .querySelectorAll("button")
    .find(
      (b) =>
        b.getAttribute("data-focus-key") ===
        "gh:detail:copy-clone:sintetico/alfa",
    )
    .fire("click");
  ptView
    .querySelectorAll("button")
    .find(
      (b) =>
        b.getAttribute("data-focus-key") ===
        "gh:detail:copy-link:sintetico/alfa",
    )
    .fire("click");

  assert.deepEqual(calls, [
    [
      "git clone https://github.com/sintetico/alfa.git",
      "Comando clone copiado",
    ],
    ["https://github.com/sintetico/alfa", undefined],
  ]);

  setLanguage("en");
  const enCalls = [];
  const enView = githubTab(
    base({
      view: "repositorios",
      onView: () => {},
      repos: { kind: "ready", inv: inv() },
      favoritos: new Set(["sintetico/alfa"]),
      selected: repoInventoryKey("sintetico/alfa"),
      onlyFavorites: true,
      copyLink: (text, msg) => enCalls.push([text, msg]),
    }),
  );
  const enButtons = enView.querySelectorAll("button").map((b) => b.textContent);
  assert.ok(enButtons.includes("Favorites only"));
  assert.ok(enButtons.includes("Clear filters"));
  assert.ok(enButtons.includes("Copy clone command"));
  assert.ok(!enButtons.includes("Somente favoritos"));
  assert.ok(!enButtons.includes("Limpar filtros"));
  assert.ok(!enButtons.includes("Copiar comando clone"));

  enView
    .querySelectorAll("button")
    .find(
      (b) =>
        b.getAttribute("data-focus-key") ===
        "gh:detail:copy-clone:sintetico/alfa",
    )
    .fire("click");
  assert.deepEqual(enCalls, [
    ["git clone https://github.com/sintetico/alfa.git", "Clone command copied"],
  ]);
});
