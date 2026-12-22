// NW-A.3: confere a extensão MV3 mínima do Firefox sem abrir o Firefox.
// O ID da extensão e o nome do host vêm de registro.rs, para o teste e o registro nunca divergirem.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const aqui = dirname(fileURLToPath(import.meta.url));
const pastaExtensao = join(aqui, "..", "firefox-extension");
const pipeHostRs = join(aqui, "..", "firefox-host", "src", "pipe.rs");
const canalRs = join(
  aqui,
  "..",
  "src-tauri",
  "src",
  "web",
  "firefox",
  "canal.rs",
);
const registroRs = join(
  aqui,
  "..",
  "src-tauri",
  "src",
  "web",
  "firefox",
  "registro.rs",
);

const ler = (arquivo) => readFileSync(join(pastaExtensao, arquivo), "utf8");

function constanteRust(nome) {
  const texto = readFileSync(registroRs, "utf8");
  const achado = texto.match(new RegExp(`const ${nome}: &str = "([^"]+)";`));
  assert.ok(achado, `constante ${nome} não encontrada em registro.rs`);
  return achado[1];
}

const EXTENSAO_ID = constanteRust("EXTENSAO_ID");
const NOME_HOST = constanteRust("NOME_HOST");

const manifesto = JSON.parse(ler("manifest.json"));
const fundo = ler("fundo.js");
const protocolo = ler("protocolo.js");
const acao = ler("acao.js");
const paginaJs = ler("pagina-permissoes.js");
const paginaHtml = ler("pagina-permissoes.html");
const origens = ler("origens.js");

// Código que roda na extensão: sem avaliação de texto e sem timers de reconexão.
const PROIBIDOS_NO_CODIGO = [
  { nome: "eval", re: /\beval\s*\(/ },
  { nome: "new Function", re: /\bnew\s+Function\b/ },
  { nome: "setInterval", re: /\bsetInterval\b/ },
  { nome: "innerHTML", re: /\binnerHTML\b/ },
];

test("manifesto: MV3 com background.scripts e Firefox 109 como mínimo", () => {
  assert.equal(manifesto.manifest_version, 3);
  assert.deepEqual(manifesto.background, {
    scripts: ["protocolo.js", "origens.js", "acao.js", "fundo.js"],
  });
  assert.equal(
    manifesto.browser_specific_settings.gecko.strict_min_version,
    "109.0",
  );
  assert.equal(manifesto.background.service_worker, undefined);
});

test("manifesto: id do gecko igual ao EXTENSAO_ID do registro", () => {
  assert.equal(manifesto.browser_specific_settings.gecko.id, EXTENSAO_ID);
});

test("manifesto: permissões exatas, sem cookies", () => {
  assert.deepEqual([...manifesto.permissions].sort(), [
    "alarms",
    "downloads",
    "nativeMessaging",
    "scripting",
    "storage",
    "tabs",
  ]);
  assert.ok(!manifesto.permissions.includes("cookies"));
  assert.ok(!ler("manifest.json").includes('"cookies"'));
});

test("manifesto: <all_urls> só em optional_host_permissions", () => {
  assert.deepEqual(manifesto.optional_host_permissions, ["<all_urls>"]);
  assert.ok(!manifesto.permissions.includes("<all_urls>"));
  assert.equal(manifesto.host_permissions, undefined);
});

test("manifesto: sem CSP frouxa, sem web_accessible_resources", () => {
  assert.equal(manifesto.content_security_policy, undefined);
  assert.equal(manifesto.web_accessible_resources, undefined);
});

test("manifesto: página de permissões e ícone existem", () => {
  assert.equal(manifesto.options_ui.page, "pagina-permissoes.html");
  assert.equal(manifesto.options_ui.open_in_tab, true);
  assert.equal(manifesto.icons["128"], "icone-128.png");
  assert.ok(readFileSync(join(pastaExtensao, "icone-128.png")).length > 0);
});

test("fundo.js conecta ao mesmo host do registro", () => {
  const conexoes = [...fundo.matchAll(/connectNative\(\s*"([^"]+)"\s*\)/g)];
  assert.equal(conexoes.length, 1);
  assert.equal(conexoes[0][1], NOME_HOST);
});

test("fundo.js, acao.js e a página não usam eval, new Function, intervalos nem innerHTML", () => {
  for (const [arquivo, texto] of [
    ["protocolo.js", protocolo],
    ["origens.js", origens],
    ["acao.js", acao],
    ["fundo.js", fundo],
    ["pagina-permissoes.js", paginaJs],
  ]) {
    for (const { nome, re } of PROIBIDOS_NO_CODIGO) {
      assert.equal(re.test(texto), false, `${arquivo} usa ${nome}`);
    }
  }
});

test("timers: o fundo tem um só setTimeout, o prazo de espera de uma aba (NW-A.4)", () => {
  assert.equal((fundo.match(/\bsetTimeout\s*\(/g) || []).length, 1);
  assert.match(fundo, /function esperarCarregada\(/);
  assert.equal(/\bsetTimeout\s*\(/.test(protocolo), false);
  assert.equal(/\bsetTimeout\s*\(/.test(paginaJs), false);
});

test("página de permissões: sem script inline nem atributo de evento", () => {
  const scripts = [...paginaHtml.matchAll(/<script\b([^>]*)>/gi)];
  assert.equal(scripts.length, 2);
  assert.match(scripts[0][1], /\bsrc="origens\.js"/);
  assert.match(scripts[1][1], /\bsrc="pagina-permissoes\.js"/);
  assert.equal(/<script\b[^>]*>[^<]+<\/script>/i.test(paginaHtml), false);
  assert.equal(/\son[a-z]+\s*=/i.test(paginaHtml), false);
});

test("página de permissões: pede só as origens do pedido do Lumen e testa o ping", () => {
  // NW-A.8: a lista vem do storage (o Lumen mandou em `permitir`); o pedido sai do clique, com as origens da lista.
  assert.match(paginaJs, /permissions\s*\.request\(\{ origins: origens \}\)/);
  assert.match(paginaJs, /origensDaLista\(pedidoPermissoes\)/);
  assert.match(paginaJs, /storage\.local\.get\(/);
  assert.equal(/<all_urls>/.test(paginaJs), false);
  assert.match(paginaJs, /tipo: "ping"/);
});

test("fundo.js abre a porta só em conectar(): ao carregar, em cada pedido e no alarme de reconexão", () => {
  assert.equal((fundo.match(/connectNative\(/g) || []).length, 1);
  assert.match(fundo, /function conectar\(\)/);
  // O carregamento tenta conectar uma vez, no fim do arquivo (NW-A.8: o Lumen não acorda a extensão); quando a
  // porta cai, um alarme de 1 minuto tenta de novo. Nada de setInterval.
  assert.match(fundo, /\ntentarConectar\(\);\s*$/);
  assert.match(
    fundo,
    /alarms\.create\(ALARME_RECONECTAR, \{ delayInMinutes: 1 \}\)/,
  );
  assert.equal(/\bsetInterval\b/.test(fundo), false);
});

test("origens.js é a única definição da regra de domínio (fundo.js só a usa)", () => {
  assert.match(origens, /function origemDoDominio\(dominio\)/);
  assert.match(origens, /function origensDaLista\(lista\)/);
  assert.equal(/function origemDoDominio/.test(fundo), false);
  assert.equal(/function ehEnderecoNumerico/.test(fundo), false);
  assert.match(fundo, /origensDaLista\(lista\)/);
});

// protocolo.js é script clássico: a função traduzir fica no contexto. Os objetos voltam por JSON para
// não carregar o protótipo de outro contexto (o assert estrito compararia os dois).
function carregarTraduzir() {
  const contexto = {};
  vm.runInNewContext(protocolo, contexto);
  return (resposta) => JSON.parse(JSON.stringify(contexto.traduzir(resposta)));
}

const traduzir = carregarTraduzir();

test("fundo.js entrega a resposta traduzida pelo protocolo", () => {
  assert.match(fundo, /responder\(traduzir\(resposta\)\)/);
  assert.equal(/resposta\.ok\s*===\s*true/.test(fundo), false);
});

test("protocolo: pong do Lumen vira pong", () => {
  assert.deepEqual(traduzir({ tipo: "pong" }), { tipo: "pong" });
});

test("protocolo: lumen fechado vira erro lumen_fechado", () => {
  assert.deepEqual(traduzir({ ok: false, erro: "lumen fechado" }), {
    tipo: "erro",
    motivo: "lumen_fechado",
  });
});

test("protocolo: qualquer outra coisa vira resposta_invalida", () => {
  const lixo = [
    null,
    undefined,
    "pong",
    42,
    {},
    { ok: true },
    { ok: false, erro: "outro" },
    { tipo: "ping" },
    { tipo: "outro" },
  ];
  for (const valor of lixo) {
    assert.deepEqual(traduzir(valor), {
      tipo: "erro",
      motivo: "resposta_invalida",
    });
  }
});

test("literais: o pong de canal.rs e o 'lumen fechado' de pipe.rs batem com o protocolo", {
  skip: !existsSync(canalRs) && "canal.rs ainda não está nesta árvore (NW-A.2)",
}, () => {
  assert.match(readFileSync(canalRs, "utf8"), /json!\(\{"tipo": "pong"\}\)/);
  assert.match(protocolo, /resposta\.tipo === "pong"/);
  assert.match(protocolo, /resposta\.erro === "lumen fechado"/);
});

test("literais: 'lumen fechado' de pipe.rs bate com o protocolo", {
  skip:
    !existsSync(pipeHostRs) && "pipe.rs ainda não está nesta árvore (NW-A.2)",
}, () => {
  assert.match(
    readFileSync(pipeHostRs, "utf8"),
    /json!\(\{"ok": false, "erro": "lumen fechado"\}\)/,
  );
  assert.equal(
    traduzir({ ok: false, erro: "lumen fechado" }).motivo,
    "lumen_fechado",
  );
});

// NW-A.9: a atualização e a instalação apontam para a mesma release fixa `firefox-latest`.
const instalarRs = join(aqui, "..", "src-tauri", "src", "firefox_instalar.rs");

test("manifesto: update_url aponta para o updates.json da release fixa firefox-latest", () => {
  assert.equal(
    manifesto.browser_specific_settings.gecko.update_url,
    "https://github.com/playertwo1/lumen/releases/download/firefox-latest/updates.json",
  );
});

test("firefox_instalar.rs: a URL do botão é o lumen-firefox.xpi da mesma release do update_url", () => {
  const achado = readFileSync(instalarRs, "utf8").match(
    /pub const URL_DA_EXTENSAO: &str =\s*"([^"]+)";/,
  );
  assert.ok(achado, "URL_DA_EXTENSAO não encontrada em firefox_instalar.rs");
  const updateUrl = manifesto.browser_specific_settings.gecko.update_url;
  assert.equal(
    achado[1].replace(/lumen-firefox\.xpi$/, "updates.json"),
    updateUrl,
  );
});
