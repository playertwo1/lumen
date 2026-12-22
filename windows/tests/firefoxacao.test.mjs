// NW-A.5: as ações da extensão (acao.js) sobre o DOM sintético da fixture, sem navegador.
// O snapshot (conteudo.js) deixa o mapa de referências no escopo da aba, e acao.js define lumenOperar no mesmo
// escopo. Os números @eN são os do arquivo snapshot-esperado.txt.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { documentoFalso } from "./fixtures/firefox/dom-falso.mjs";

const aqui = dirname(fileURLToPath(import.meta.url));
const pastaExtensao = join(aqui, "..", "firefox-extension");
const ler = (arquivo) => readFileSync(join(pastaExtensao, arquivo), "utf8");
const conteudo = ler("conteudo.js");
const acao = ler("acao.js");
const html = readFileSync(
  join(aqui, "fixtures", "firefox", "pagina.html"),
  "utf8",
);
const URL_FIXTURE = "https://exemplo.com/contato";

// Igual ao Event do navegador, o bastante para a ação: o tipo e se borbulha.
class EventoFalso {
  constructor(tipo, opcoes = {}) {
    this.type = tipo;
    this.bubbles = opcoes.bubbles === true;
  }
}

// A aba depois do snapshot: conteudo.js e acao.js no mesmo contexto.
function abaComSnapshot() {
  const contexto = vm.createContext({
    document: documentoFalso(html, URL_FIXTURE),
    Event: EventoFalso,
  });
  vm.runInContext(conteudo, contexto);
  vm.runInContext(acao, contexto);
  return contexto;
}

// O resultado de lumenOperar, do contexto da aba, como objeto comum (o JSON que a extensão devolve).
function operar(contexto, pedido) {
  return JSON.parse(JSON.stringify(contexto.lumenOperar(pedido)));
}

// O elemento de uma referência do último snapshot (@e1 é o primeiro controle).
function elemento(contexto, n) {
  return contexto.lumenRefs[n - 1];
}

test("clicar: dispara o clique no elemento da referência", () => {
  const aba = abaComSnapshot();
  assert.deepEqual(operar(aba, { tipo: "clicar", ref: "@e10" }), { ok: true });
  assert.equal(elemento(aba, 10).cliques, 1);
  assert.equal(elemento(aba, 9).cliques, undefined);
});

test("preencher: define o valor e dispara input e change", () => {
  const aba = abaComSnapshot();
  const pedido = { tipo: "preencher", ref: "@e4", texto: "Ana Sintetica" };
  assert.deepEqual(operar(aba, pedido), { ok: true });
  assert.equal(elemento(aba, 4).value, "Ana Sintetica");
  assert.deepEqual(elemento(aba, 4).eventos, ["input", "change"]);
});

test("preencher: área de texto é campo; botão de envio e link não são", () => {
  const aba = abaComSnapshot();
  assert.deepEqual(
    operar(aba, { tipo: "preencher", ref: "@e8", texto: "olá" }),
    { ok: true },
  );
  assert.equal(elemento(aba, 8).value, "olá");
  assert.deepEqual(operar(aba, { tipo: "preencher", ref: "@e9", texto: "x" }), {
    ok: false,
    erro: "nao_e_campo",
  });
  assert.deepEqual(operar(aba, { tipo: "preencher", ref: "@e1", texto: "x" }), {
    ok: false,
    erro: "nao_e_campo",
  });
});

test("preencher: campo de senha recusado sem mexer no valor nem disparar evento", () => {
  const aba = abaComSnapshot();
  const senha = elemento(aba, 6);
  const antes = senha.value;
  assert.deepEqual(
    operar(aba, { tipo: "preencher", ref: "@e6", texto: "outra-senha" }),
    { ok: false, erro: "campo_protegido" },
  );
  assert.equal(senha.value, antes);
  assert.equal(senha.eventos, undefined);
});

test("preencher: campo de cartão (autocomplete cc-*) recusado", () => {
  const aba = abaComSnapshot();
  assert.deepEqual(
    operar(aba, {
      tipo: "preencher",
      ref: "@e7",
      texto: "4111 1111 1111 1111",
    }),
    { ok: false, erro: "campo_protegido" },
  );
  assert.equal(elemento(aba, 7).eventos, undefined);
});

test("preencher: texto que não é texto é recusado", () => {
  const aba = abaComSnapshot();
  assert.deepEqual(operar(aba, { tipo: "preencher", ref: "@e4", texto: 7 }), {
    ok: false,
    erro: "texto_invalido",
  });
});

test("valor: devolve o valor de campo comum e nunca o de senha ou cartão", () => {
  const aba = abaComSnapshot();
  assert.deepEqual(operar(aba, { tipo: "valor", ref: "@e4" }), {
    ok: true,
    valor: "NOME-SINTETICO",
  });
  assert.deepEqual(operar(aba, { tipo: "valor", ref: "@e6" }), {
    ok: true,
    valor: null,
  });
  assert.deepEqual(operar(aba, { tipo: "valor", ref: "@e7" }), {
    ok: true,
    valor: null,
  });
});

test("atributo: só a lista fixa; o value (e o valor de senha) não sai", () => {
  const aba = abaComSnapshot();
  assert.deepEqual(
    operar(aba, { tipo: "atributo", ref: "@e5", nome: "type" }),
    {
      ok: true,
      valor: "email",
    },
  );
  assert.deepEqual(
    operar(aba, { tipo: "atributo", ref: "@e6", nome: "value" }),
    {
      ok: false,
      erro: "atributo_recusado",
    },
  );
  assert.deepEqual(
    operar(aba, { tipo: "atributo", ref: "@e5", nome: "outro" }),
    {
      ok: false,
      erro: "atributo_recusado",
    },
  );
});

test("referência desconhecida ou fora do formato: ref_desconhecida, sem efeito", () => {
  const aba = abaComSnapshot();
  for (const ref of ["@e99", "@e0", "@e", "e1", "@e1x", "", "#id", undefined]) {
    assert.deepEqual(operar(aba, { tipo: "clicar", ref }), {
      ok: false,
      erro: "ref_desconhecida",
    });
  }
  assert.equal(elemento(aba, 10).cliques, undefined);
});

test("sem o mapa de referências no escopo (aba sem snapshot), a ação recusa", () => {
  const contexto = vm.createContext({
    document: documentoFalso(html, URL_FIXTURE),
    Event: EventoFalso,
  });
  vm.runInContext(acao, contexto);
  assert.deepEqual(operar(contexto, { tipo: "clicar", ref: "@e1" }), {
    ok: false,
    erro: "ref_desconhecida",
  });
});

test("tipo que não é ação: tipo_desconhecido", () => {
  const aba = abaComSnapshot();
  assert.deepEqual(operar(aba, { tipo: "baixar", ref: "@e1" }), {
    ok: false,
    erro: "tipo_desconhecido",
  });
});

test("acao.js é uma função só: roda sozinha quando serializada (como a injeção por func)", () => {
  const aba = abaComSnapshot();
  const fonte = aba.lumenOperar.toString();
  const isolada = vm.createContext({
    document: documentoFalso(html, URL_FIXTURE),
    Event: EventoFalso,
    lumenRefs: aba.lumenRefs,
  });
  const copia = vm.runInContext(`(${fonte})`, isolada);
  assert.deepEqual(
    JSON.parse(JSON.stringify(copia({ tipo: "clicar", ref: "@e10" }))),
    {
      ok: true,
    },
  );
});

test("varredura: nenhum .js da extensão usa eval, new Function, innerHTML, insertAdjacentHTML ou document.write", () => {
  const proibidos = [
    /\beval\s*\(/,
    /\bnew\s+Function\b/,
    /\binnerHTML\b/,
    /\binsertAdjacentHTML\b/,
    /\bdocument\.write\b/,
  ];
  const arquivos = readdirSync(pastaExtensao).filter((f) => f.endsWith(".js"));
  assert.ok(arquivos.includes("acao.js"), arquivos.join(", "));
  for (const arquivo of arquivos) {
    const texto = ler(arquivo);
    for (const re of proibidos) {
      assert.equal(re.test(texto), false, `${arquivo} usa ${re}`);
    }
  }
});
