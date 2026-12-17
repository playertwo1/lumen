// NW-A.4: o snapshot que a extensão do Firefox monta (conteudo.js) roda sobre um DOM sintético (sem navegador).
// O formato de cada linha é o que web/pagina.rs::parse_linha lê, e o snapshot da fixture é comparado com o
// arquivo `snapshot-esperado.txt`, que o teste em Rust também lê.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { documentoFalso } from "./fixtures/firefox/dom-falso.mjs";

const aqui = dirname(fileURLToPath(import.meta.url));
const conteudoJs = join(aqui, "..", "firefox-extension", "conteudo.js");
const paginaRs = join(aqui, "..", "src-tauri", "src", "web", "pagina.rs");
const leituraRs = join(aqui, "..", "src-tauri", "src", "web", "leitura.rs");
const pastaFixture = join(aqui, "fixtures", "firefox");

const URL_FIXTURE = "https://exemplo.com/contato";
const conteudo = readFileSync(conteudoJs, "utf8");
const html = readFileSync(join(pastaFixture, "pagina.html"), "utf8");
const esperado = readFileSync(
  join(pastaFixture, "snapshot-esperado.txt"),
  "utf8",
);

// Roda o arquivo como o executeScript: o valor da última expressão é o snapshot.
function executar(documento) {
  const contexto = vm.createContext({ document: documento });
  const saida = new vm.Script(conteudo).runInContext(contexto);
  return { saida, refs: contexto.lumenRefs };
}

// Formatos que parse_linha aceita: controle com papel entre colchetes, rótulo entre aspas e atributos em aspas.
const LINHA_CONTROLE =
  /^ *@e\d+ \[[a-z]+\] "(?:[^"\\]|\\.)*"(?: [a-z-]+="(?:[^"\\]|\\.)*")*$/;
const LINHA_TEXTO = /^ *\[(?:text|heading)\] "(?:[^"\\]|\\.)*"$/;
const CABECALHO = /^(?:Page|URL): .*$/;

test("snapshot da fixture bate com o arquivo esperado", () => {
  const { saida } = executar(documentoFalso(html, URL_FIXTURE));
  assert.equal(`${saida}\n`, esperado);
});

test("cada linha segue o formato que parse_linha lê", () => {
  const { saida } = executar(documentoFalso(html, URL_FIXTURE));
  const linhas = saida.split("\n");
  assert.ok(linhas.length > 5);
  for (const linha of linhas) {
    const ok =
      CABECALHO.test(linha) ||
      LINHA_CONTROLE.test(linha) ||
      LINHA_TEXTO.test(linha);
    assert.ok(ok, `linha fora do formato: ${linha}`);
  }
});

test("cada controle tem referência, na ordem, e as referências são só as do passo atual", () => {
  const primeiro = executar(documentoFalso(html, URL_FIXTURE));
  const controles = primeiro.saida
    .split("\n")
    .filter((l) => l.trimStart().startsWith("@e"));
  assert.equal(primeiro.refs.length, controles.length);
  controles.forEach((linha, i) => {
    assert.ok(linha.trimStart().startsWith(`@e${i + 1} `), linha);
  });
  // Outro snapshot da mesma aba troca as referências, sem acumular.
  const segundo = executar(
    documentoFalso(
      '<body><a href="https://exemplo.com/">Um</a></body>',
      URL_FIXTURE,
    ),
  );
  assert.equal(segundo.refs.length, 1);
});

test("campo de senha e de cartão: o valor nunca sai, nem no texto", () => {
  const { saida } = executar(documentoFalso(html, URL_FIXTURE));
  for (const segredo of [
    "SENHA-SINTETICA-123",
    "4111 1111 1111 1111",
    "RASCUNHO-SINTETICO",
    "NOME-SINTETICO",
  ]) {
    assert.ok(!saida.includes(segredo), `vazou: ${segredo}`);
  }
  const senha = saida.split("\n").find((l) => l.includes('type="password"'));
  assert.ok(senha, "o campo de senha aparece como controle");
  assert.ok(!/\bvalue=/.test(senha));
  // Cartão aparece pelo autocomplete, sem o número.
  assert.match(saida, /autocomplete="cc-number"/);
});

test("campo de senha: a referência aponta para o próprio campo", () => {
  const { refs, saida } = executar(documentoFalso(html, URL_FIXTURE));
  const linhas = saida
    .split("\n")
    .filter((l) => l.trimStart().startsWith("@e"));
  const indice = linhas.findIndex((l) => l.includes('type="password"'));
  assert.equal(refs[indice].getAttribute("type"), "password");
});

test("texto escondido, script e estilo ficam de fora", () => {
  const { saida } = executar(documentoFalso(html, URL_FIXTURE));
  assert.ok(!saida.includes("Texto escondido"));
  assert.ok(!saida.includes("NAO-LER"));
  assert.ok(!saida.includes("color: red"));
});

test("controle com aspas, colchetes e quebras no nome sai escapado e no formato", () => {
  const marcado =
    '<body><a href="https://exemplo.com/?q=[x]">Diga "oi"\n  agora</a></body>';
  const { saida } = executar(documentoFalso(marcado, URL_FIXTURE));
  const linha = saida
    .split("\n")
    .find((l) => l.includes("@e1"))
    ?.trimStart();
  assert.equal(
    linha,
    '@e1 [link] "Diga \\"oi\\" agora" href="https://exemplo.com/?q=x"',
  );
  assert.ok(LINHA_CONTROLE.test(linha));
});

test("o snapshot respeita o limite e o número de controles", () => {
  const muitos = Array.from(
    { length: 4000 },
    (_, i) =>
      `<p>Linha sintetica ${i} <a href="https://exemplo.com/${i}">Link ${i}</a></p>`,
  ).join("");
  const { saida, refs } = executar(
    documentoFalso(`<body>${muitos}</body>`, URL_FIXTURE),
  );
  assert.ok(refs.length <= 3000, `refs: ${refs.length}`);
  assert.ok(saida.length <= 300000 + 1000, `tamanho: ${saida.length}`);
});

test("conteudo.js: limite e número de controles iguais aos de Rust", () => {
  const limiteRust = readFileSync(leituraRs, "utf8").match(
    /pub const MAX_TEXTO: usize = ([\d_]+);/,
  );
  assert.ok(limiteRust, "MAX_TEXTO não encontrado em leitura.rs");
  assert.ok(
    conteudo.includes(`const LIMITE = ${limiteRust[1].replaceAll("_", "")};`),
  );
  const controlesRust = readFileSync(paginaRs, "utf8").match(
    /const MAX_ELEMENTOS: usize = (\d+);/,
  );
  assert.ok(controlesRust, "MAX_ELEMENTOS não encontrado em pagina.rs");
  assert.ok(conteudo.includes(`const MAX_ELEMENTOS = ${controlesRust[1]};`));
});

test("conteudo.js: sem avaliação de texto, sem HTML montado à mão e sem timers", () => {
  for (const [nome, re] of [
    ["eval", /\beval\s*\(/],
    ["new Function", /\bnew\s+Function\b/],
    ["innerHTML", /\binnerHTML\b/],
    ["outerHTML", /\bouterHTML\b/],
    ["setTimeout", /\bsetTimeout\b/],
    ["setInterval", /\bsetInterval\b/],
    ["cookie", /\bcookie\b/i],
  ]) {
    assert.equal(re.test(conteudo), false, `conteudo.js usa ${nome}`);
  }
});
