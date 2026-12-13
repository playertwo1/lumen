// "Fazer por mim" (src/views/fazer-por-mim.ts): a situação do destino (chave desligada, fora da lista,
// pronto), a mensagem que vai ao chat e o painel numa DOM falsa, pela ponte de verdade. Dados sintéticos.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tick as flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, internals, sent } from "./tauri.mjs";

installFakeDom();
const { fazerPorMim, montarMensagem, situacao } = await import(
  "../src/views/fazer-por-mim.ts"
);

let answers;
const plainInvoke = internals.invoke;
internals.invoke = async (cmd, args) => {
  const result = await plainInvoke(cmd, args);
  if (cmd in answers)
    return typeof answers[cmd] === "function"
      ? answers[cmd](args)
      : answers[cmd];
  return result;
};

test("com a chave desligada o destino pede para ligar, mesmo digitado", () => {
  assert.deepEqual(
    situacao("pc", { ligado: false, lista: ["Calculadora"] }, "Calculadora"),
    { tipo: "ligar" },
  );
  assert.deepEqual(
    situacao("web", { ligado: false, lista: [] }, "exemplo.test"),
    { tipo: "ligar" },
  );
});

test("app fora da lista pede autorização, na lista fica pronto (sem diferenciar caixa)", () => {
  const d = { ligado: true, lista: ["Calculadora"] };
  assert.deepEqual(situacao("pc", d, ""), { tipo: "sem-destino" });
  assert.deepEqual(situacao("pc", d, "-x"), { tipo: "invalido" });
  assert.deepEqual(situacao("pc", d, "Bloco de Notas"), {
    tipo: "autorizar",
    alvo: "Bloco de Notas",
  });
  assert.deepEqual(situacao("pc", d, "calculadora"), {
    tipo: "pronto",
    alvo: "Calculadora",
  });
});

test("com Todos os aplicativos o app pode ficar em branco ou fora da lista", () => {
  const d = { ligado: true, lista: ["Calculadora"], todos: true };
  assert.deepEqual(situacao("pc", d, ""), { tipo: "pronto", alvo: "*" });
  assert.deepEqual(situacao("pc", d, "Bloco de Notas"), {
    tipo: "pronto",
    alvo: "Bloco de Notas",
  });
  assert.deepEqual(situacao("pc", d, "calculadora"), {
    tipo: "pronto",
    alvo: "Calculadora",
  });
  assert.deepEqual(situacao("pc", d, "-x"), { tipo: "invalido" });
  assert.deepEqual(situacao("pc", { ...d, ligado: false }, ""), {
    tipo: "ligar",
  });
  // A web não muda: continua só nos sites da lista.
  assert.deepEqual(situacao("web", d, ""), { tipo: "sem-destino" });
  const m = montarMensagem("pc", "*", " abra o   site ");
  assert.match(m, /^Em qualquer app do PC: abra o site /);
  assert.match(m, /apps/);
  assert.match(m, /ler_tela/);
  assert.match(m, /Firefox/);
});

test("site fora da lista pede autorização; o endereço vira o domínio", () => {
  const d = { ligado: true, lista: ["exemplo.test"] };
  assert.deepEqual(situacao("web", d, "https://Outro.test/caminho"), {
    tipo: "autorizar",
    alvo: "outro.test",
  });
  assert.deepEqual(situacao("web", d, "https://exemplo.test/pagina"), {
    tipo: "pronto",
    alvo: "exemplo.test",
  });
  assert.deepEqual(situacao("web", d, "com"), { tipo: "invalido" });
});

test("a mensagem leva destino e tarefa explícitos e a ferramenta certa", () => {
  const pc = montarMensagem("pc", "Calculadora", "  some 2 e   2 ");
  assert.match(pc, /^No app Calculadora: some 2 e 2 /);
  assert.match(pc, /apps/);
  assert.match(pc, /ler_tela/);
  assert.match(pc, /agir_na_tela/);
  const web = montarMensagem("web", "exemplo.test", "leia o título");
  assert.match(web, /^No site exemplo\.test: leia o título /);
  assert.match(web, /ler_pagina/);
  assert.equal(montarMensagem("pc", "Calculadora", "   "), null);
  assert.equal(montarMensagem("pc", "", "x"), null);
  assert.ok(!montarMensagem("pc", "A", "linha 1\nlinha 2").includes("\n"));
});

let enviados;
let ocupado;
let fpm;
beforeEach(() => {
  calls.length = 0;
  answers = {};
  enviados = [];
  ocupado = false;
  fpm = fazerPorMim({
    onChange() {},
    enviar: (t) => enviados.push(t),
    ocupado: () => ocupado,
  });
});

const textos = () =>
  fpm.panel.find(".chat-attach-item").map((b) => b.textContent);
const botao = (texto) =>
  fpm.panel.find(".chat-attach-item").find((b) => b.textContent === texto);
const campo = (n) => fpm.panel.find(".chat-attach-search")[n];
function digitar(el, valor) {
  el.value = valor;
  el.fire("input");
}

test("o painel começa fechado e abre com as duas opções", () => {
  assert.ok(fpm.panel.hidden);
  fpm.button.fire("click");
  assert.ok(!fpm.panel.hidden);
  assert.deepEqual(textos(), ["No PC", "Na web"]);
});

test("a leitura vai pelo comando de estado, nunca pelo de configuração do Hub", async () => {
  answers.computador_estado = { ligado: true, apps: ["Calculadora"] };
  fpm.button.fire("click");
  botao("No PC").fire("click");
  await flush();
  assert.equal(sent("computador_estado").length, 1);
  assert.deepEqual(sent("computador_config"), []);
  assert.ok(botao("Calculadora"));
});

test("chave desligada: Ligar abre o Hub em Controle do PC e não grava", async () => {
  answers.computador_estado = { ligado: false, apps: [] };
  fpm.button.fire("click");
  botao("No PC").fire("click");
  await flush();
  botao("Ligar").fire("click");
  await flush();
  assert.deepEqual(sent("open_settings_window"), [{ page: "computador" }]);
  assert.deepEqual(sent("computador_ligar"), []);
  assert.deepEqual(sent("computador_apps"), []);
});

test("site fora da lista: Autorizar abre o Hub em Navegação web, avisa e não grava", async () => {
  answers.web_estado = { ligado: true, dominios: ["exemplo.test"] };
  fpm.button.fire("click");
  botao("Na web").fire("click");
  await flush();
  digitar(campo(0), "https://outro.test/x");
  botao("Autorizar este site").fire("click");
  await flush();
  assert.deepEqual(sent("open_settings_window"), [{ page: "navegacaoWeb" }]);
  assert.match(
    fpm.panel.textContent,
    /Adicione outro\.test na lista e volte aqui\./,
  );
  assert.deepEqual(sent("web_dominios"), []);
  assert.deepEqual(sent("web_ligar"), []);
});

test("app fora da lista não deixa Fazer; Atualizar relê e libera depois de voltar do Hub", async () => {
  answers.computador_estado = { ligado: true, apps: ["Calculadora"] };
  fpm.button.fire("click");
  botao("No PC").fire("click");
  await flush();
  digitar(campo(0), "Bloco de Notas");
  digitar(campo(1), "escreva olá");
  assert.ok(botao("Fazer").disabled, "fora da lista não faz");
  answers.computador_estado = {
    ligado: true,
    apps: ["Calculadora", "Bloco de Notas"],
  };
  botao("Atualizar").fire("click");
  await flush();
  assert.equal(sent("computador_estado").length, 2);
  digitar(campo(0), "Bloco de Notas");
  digitar(campo(1), "escreva olá");
  assert.ok(!botao("Fazer").disabled);
  assert.deepEqual(sent("computador_apps"), []);
});

test("Fazer manda ao chat a mensagem do site e fecha o painel", async () => {
  answers.web_estado = { ligado: true, dominios: ["exemplo.test"] };
  fpm.button.fire("click");
  botao("Na web").fire("click");
  await flush();
  assert.ok(botao("exemplo.test"), "a lista aparece");
  botao("exemplo.test").fire("click");
  digitar(campo(1), "leia o título");
  botao("Fazer").fire("click");
  assert.equal(enviados.length, 1);
  assert.match(enviados[0], /^No site exemplo\.test: leia o título/);
  assert.ok(fpm.panel.hidden);
});

test("com o chat ocupado, Fazer não envia", async () => {
  answers.web_estado = { ligado: true, dominios: ["exemplo.test"] };
  ocupado = true;
  fpm.button.fire("click");
  botao("Na web").fire("click");
  await flush();
  digitar(campo(0), "exemplo.test");
  digitar(campo(1), "leia");
  botao("Fazer").fire("click");
  assert.deepEqual(enviados, []);
  assert.ok(!fpm.panel.hidden);
});

test("o módulo não cria timer nem usa innerHTML, e o chat o liga pelo mesmo submit", () => {
  const src = readFileSync(
    new URL("../src/views/fazer-por-mim.ts", import.meta.url),
    "utf8",
  );
  assert.ok(
    !/setInterval|setTimeout|requestAnimationFrame|innerHTML/.test(src),
  );
  const chat = readFileSync(
    new URL("../src/views/chat.ts", import.meta.url),
    "utf8",
  );
  assert.ok(/fazerPorMim\(/.test(chat) && /void submit\(texto\)/.test(chat));
});
