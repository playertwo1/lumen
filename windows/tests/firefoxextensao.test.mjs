// NW-A.3: confere a extensão MV3 mínima do Firefox sem abrir o Firefox.
// O ID da extensão e o nome do host vêm de registro.rs, para o teste e o registro nunca divergirem.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const aqui = dirname(fileURLToPath(import.meta.url));
const pastaExtensao = join(aqui, "..", "firefox-extension");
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
const paginaJs = ler("pagina-permissoes.js");
const paginaHtml = ler("pagina-permissoes.html");

// Código que roda na extensão: sem avaliação de texto e sem timers de reconexão.
const PROIBIDOS_NO_CODIGO = [
  { nome: "eval", re: /\beval\s*\(/ },
  { nome: "new Function", re: /\bnew\s+Function\b/ },
  { nome: "setInterval", re: /\bsetInterval\b/ },
  { nome: "setTimeout", re: /\bsetTimeout\b/ },
  { nome: "innerHTML", re: /\binnerHTML\b/ },
];

test("manifesto: MV3 com background.scripts e Firefox 109 como mínimo", () => {
  assert.equal(manifesto.manifest_version, 3);
  assert.deepEqual(manifesto.background, { scripts: ["fundo.js"] });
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

test("fundo.js e a página não usam eval, new Function, timers nem innerHTML", () => {
  for (const [arquivo, texto] of [
    ["fundo.js", fundo],
    ["pagina-permissoes.js", paginaJs],
  ]) {
    for (const { nome, re } of PROIBIDOS_NO_CODIGO) {
      assert.equal(re.test(texto), false, `${arquivo} usa ${nome}`);
    }
  }
});

test("página de permissões: sem script inline nem atributo de evento", () => {
  const scripts = [...paginaHtml.matchAll(/<script\b([^>]*)>/gi)];
  assert.equal(scripts.length, 1);
  assert.match(scripts[0][1], /\bsrc="pagina-permissoes\.js"/);
  assert.equal(/<script\b[^>]*>[^<]+<\/script>/i.test(paginaHtml), false);
  assert.equal(/\son[a-z]+\s*=/i.test(paginaHtml), false);
});

test("página de permissões: pede <all_urls> e testa o ping", () => {
  assert.match(paginaJs, /permissions\.request\(TODOS_OS_SITES\)/);
  assert.match(paginaJs, /origins: \["<all_urls>"\]/);
  assert.match(paginaJs, /tipo: "ping"/);
});

test("fundo.js não tem reconexão automática (só no pedido)", () => {
  assert.equal((fundo.match(/connectNative\(/g) || []).length, 1);
  assert.match(fundo, /function conectar\(\)/);
});
