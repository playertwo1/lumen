// Ajudantes de repositório (J12.1): a parte pura e a página do Hub, com dados sintéticos. Quem valida e
// grava é o Rust (ajudantes/config.rs); aqui se confere o que a tela mostra, o que ela manda de volta,
// que tudo vem desligado e que não há timer.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import ts from "typescript";
import { installFakeDom } from "./fakedom.mjs";
import { internals } from "./tauri.mjs";

const { root } = installFakeDom();
registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.endsWith("/src/hub/hero.ts")) return loaded;
    return {
      ...loaded,
      format: "module",
      source: ts.transpileModule(String(loaded.source), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText,
    };
  },
});

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const aj = await import("../src/core/ajudantes.ts");
const { ajudantesPage } = await import("../src/hub/pages/ajudantes.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
const originalInvoke = internals.invoke;
const makeCtx = () => ({ hero: () => root(), status: {}, navigate() {} });
setLanguage("pt-BR");

const cfg = (extra = {}) => ({ repo: "dono/repo", revisor: false, triagem: false, consertaCi: false, autonomo: false, ...extra });

test("o nome do repositório e as regras do Autônomo (o Rust revalida)", () => {
  assert.equal(aj.repoError("dono/repo"), null);
  assert.equal(aj.repoError(" dono/repo.x "), null);
  for (const ruim of ["", "dono", "a/b/c", "-x/repo", "dono/..", "dono/re po", "dono/repo;ls"]) {
    assert.notEqual(aj.repoError(ruim), null, ruim);
  }
  const base = aj.semAjudante("dono/repo");
  assert.deepEqual(base, cfg());
  assert.equal(aj.algumLigado(base), false);
  assert.equal(aj.comAutonomo(base, true).autonomo, false, "sem ajudante o Autônomo não liga");
  const ligado = aj.comAjudante(base, "revisor", true);
  assert.equal(aj.comAutonomo(ligado, true).autonomo, true);
  assert.equal(aj.comAjudante(aj.comAutonomo(ligado, true), "revisor", false).autonomo, false, "o Autônomo cai com o último ajudante");
});

test("a página abre só lendo, tudo desligado, e um repositório novo não grava nada até um clique", async () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    return [];
  };
  const page = root();
  await ajudantesPage(page, makeCtx());
  await flush();
  assert.deepEqual(calls.map((c) => c[0]), ["ajudantes_listar"], "abrir a página só lê");
  assert.match(page.textContent, /Nenhum repositório ainda/);
  assert.match(page.textContent, /Nunca, nem no Autônomo: merge/);
  const input = page.find("input")[0];
  input.value = "dono/repo;ls";
  input.fire("input");
  page.find("button").find((b) => b.textContent === "Adicionar").fire("click");
  await flush();
  assert.match(page.textContent, /Use o formato dono\/repositório/);
  assert.equal(calls.length, 1, "nome inválido não chega ao Rust");
  input.value = "dono/repo";
  input.fire("input");
  page.find("button").find((b) => b.textContent === "Adicionar").fire("click");
  await flush();
  assert.equal(calls.length, 1, "adicionar sozinho não grava: tudo desligado é o mesmo que não ter linha");
  assert.match(page.textContent, /dono\/repo/);
  assert.match(page.textContent, /Ligue um ajudante para poder ligar o Autônomo/);
  internals.invoke = originalInvoke;
});

test("ligar um ajudante manda a linha inteira e o Autônomo só aparece depois", async () => {
  const calls = [];
  let stored = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "ajudantes_gravar") stored = [args.config];
    if (cmd === "ajudantes_remover") stored = [];
    return stored;
  };
  const page = root();
  await ajudantesPage(page, makeCtx());
  await flush();
  const input = page.find("input")[0];
  input.value = "dono/repo";
  input.fire("input");
  page.find("button").find((b) => b.textContent === "Adicionar").fire("click");
  await flush();
  page.find("button").filter((b) => b.className.includes("switch"))[0].fire("click");
  await flush();
  const gravar = calls.find((c) => c[0] === "ajudantes_gravar");
  assert.deepEqual(gravar[1], { config: cfg({ revisor: true }) });
  assert.match(page.textContent, /Autônomo/);
  const switches = page.find("button").filter((b) => b.className.includes("switch"));
  assert.equal(switches.length, 4, "três ajudantes e o Autônomo");
  switches[3].fire("click");
  await flush();
  assert.deepEqual(calls.filter((c) => c[0] === "ajudantes_gravar").at(-1)[1], { config: cfg({ revisor: true, autonomo: true }) });
  page.find("button").find((b) => b.textContent === "Remover repositório").fire("click");
  await flush();
  assert.equal(calls.at(-1)[0], "ajudantes_remover");
  assert.match(page.textContent, /Nenhum repositório ainda/);
  internals.invoke = originalInvoke;
});

test("não há timer na página nem no módulo puro (0 % de CPU sem ajudante ligado)", () => {
  for (const file of ["../src/hub/pages/ajudantes.ts", "../src/core/ajudantes.ts"]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(src, /(?<![.\w])setInterval\(|setTimeout\(|requestAnimationFrame\(/, file);
  }
});
