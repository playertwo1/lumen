// "Conectar com o GitHub" pelo GitHub CLI: o que a tela mostra em cada estado e o que ela pede ao Rust.
// O token nunca chega à tela: quem o pede ao `gh`, na hora de cada uso, é o Rust (github_conta.rs).

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();
document.addEventListener = () => {};
document.documentElement = { lang: "pt-BR" };

const { telaDaConta, ROTULOS } = await import("../src/core/github-conta.ts");
const { githubContaSection } = await import("../src/settings/github-conta.ts");
const originalInvoke = internals.invoke;

const conta = (extra = {}) => ({
  fonte: "nenhuma",
  gh: "ausente",
  login: null,
  erro: null,
  ...extra,
});

test("gh ausente: instruções de instalação, entrar e verificar", () => {
  const t = telaDaConta(conta());
  assert.equal(t.estado, "sem-gh");
  assert.match(t.texto, /não está instalado.*https:\/\/cli\.github\.com/);
  assert.deepEqual(t.acoes, ["entrar", "verificar"]);
});

test("gh instalado mas deslogado", () => {
  const t = telaDaConta(conta({ gh: "deslogado" }));
  assert.equal(t.estado, "sem-gh");
  assert.match(t.texto, /sem login/);
  assert.deepEqual(t.acoes, ["entrar", "verificar"]);
});

test("gh logado e ainda não escolhido: conta encontrada com o botão Usar esta conta", () => {
  const t = telaDaConta(conta({ gh: "logado", login: "octocat" }));
  assert.equal(t.estado, "encontrada");
  assert.equal(t.texto, "Conta encontrada: octocat");
  assert.deepEqual(t.acoes, ["usar", "verificar"]);
  assert.equal(ROTULOS.usar, "Usar esta conta");
});

test("conectado pelo gh: mostra o login e deixa desconectar", () => {
  const t = telaDaConta(conta({ fonte: "gh", gh: "logado", login: "octocat" }));
  assert.equal(t.estado, "conectado");
  assert.equal(t.texto, "Conectado como octocat (pelo GitHub CLI)");
  assert.ok(t.acoes.includes("desconectar"));
});

test("gh escolhido mas deslogado depois: avisa e permite desconectar", () => {
  const t = telaDaConta(conta({ fonte: "gh", gh: "deslogado" }));
  assert.equal(t.estado, "pendente");
  assert.ok(t.acoes.includes("entrar") && t.acoes.includes("desconectar"));
});

test("token colado em uso é avisado como opção avançada", () => {
  const t = telaDaConta(
    conta({ fonte: "colado", gh: "logado", login: "octocat" }),
  );
  assert.ok(t.notas.some((n) => /token colado/.test(n)));
});

test("a tela só olha o gh ao abrir e só liga ao clique em Usar esta conta", async () => {
  const calls = [];
  let fonte = "nenhuma";
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push(cmd);
    if (cmd === "github_conta_usar_gh") fonte = "gh";
    if (cmd === "github_conta_desconectar") fonte = "nenhuma";
    return conta({ fonte, gh: "logado", login: "octocat" });
  };
  let mudou = 0;
  const page = root();
  page.append(githubContaSection(() => mudou++));
  await flush();
  assert.deepEqual(calls, ["github_conta_estado"], "abrir só olha");
  assert.match(page.textContent, /Conta encontrada: octocat/);
  page
    .find("button")
    .find((b) => b.textContent === "Usar esta conta")
    .fire("click");
  await flush();
  assert.deepEqual(calls, ["github_conta_estado", "github_conta_usar_gh"]);
  assert.match(page.textContent, /Conectado como octocat \(pelo GitHub CLI\)/);
  assert.equal(mudou, 1);
  page
    .find("button")
    .find((b) => b.textContent === "Desconectar")
    .fire("click");
  await flush();
  assert.match(page.textContent, /Conta encontrada: octocat/);
  assert.equal(
    page.find("input").length,
    0,
    "nenhum campo de token neste cartão",
  );
  assert.doesNotMatch(page.textContent, /gho_|ghp_|github_pat_/);
  internals.invoke = originalInvoke;
});

test("erro do Rust aparece em português simples", async () => {
  let n = 0;
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "github_conta_estado" && n++ === 0)
      return conta({ gh: "deslogado" });
    throw "O GitHub CLI não está logado. Clique em Entrar no GitHub e depois em Verificar de novo.";
  };
  const page = root();
  page.append(githubContaSection());
  await flush();
  page
    .find("button")
    .find((b) => b.textContent === "Verificar de novo")
    .fire("click");
  await flush();
  assert.match(page.textContent, /não está logado/);
  internals.invoke = originalInvoke;
});

test("falha inicial mostra errorState com Tentar de novo e recupera ao clicar", async () => {
  const calls = [];
  let attempt = 0;
  let resolveSecond;
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push(cmd);
    attempt++;
    if (attempt === 1) throw "Falha ao executar o GitHub CLI.";
    if (attempt === 2) {
      return await new Promise((resolve) => {
        resolveSecond = resolve;
      });
    }
    return conta({ gh: "logado", login: "octocat" });
  };
  const page = root();
  page.append(githubContaSection());
  await flush();
  assert.equal(calls.length, 1);
  const errCard = page.find(".hub-state-error")[0];
  assert.ok(errCard, "renderiza errorState na falha inicial");
  assert.equal(errCard.getAttribute("role"), "alert");
  assert.match(errCard.textContent, /Não foi possível verificar o GitHub CLI/);
  assert.match(errCard.textContent, /Falha ao executar o GitHub CLI\./);

  const retryBtn = errCard
    .find("button")
    .find((b) => b.textContent === "Tentar de novo");
  assert.ok(retryBtn, "botão Tentar de novo presente");
  // Cliques rápidos não disparam chamadas duplicadas enquanto a requisição está em andamento.
  retryBtn.fire("click");
  retryBtn.fire("click");
  assert.equal(calls.length, 2, "apenas uma tentativa em andamento");
  resolveSecond(conta({ gh: "logado", login: "octocat" }));
  await flush();
  assert.equal(page.find(".hub-state-error").length, 0);
  assert.match(page.textContent, /Conta encontrada: octocat/);
  internals.invoke = originalInvoke;
});
