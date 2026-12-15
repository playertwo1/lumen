// Navegação web (J16, M6.1 e M6.2): a parte pura da lista de domínios e as frases da situação do Agent
// Browser, com dados sintéticos. Quem valida e grava é o Rust (web/autorizacao.rs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();
const { MAX_DOMINIOS, comDominio, dominioDe, semDominio, textoDoNavegador } =
  await import("../src/core/navegacaoweb.ts");

test("o domínio normaliza maiúsculas, esquema, porta, caminho e subdomínio curinga", () => {
  assert.equal(dominioDe("  Exemplo.COM "), "exemplo.com");
  assert.equal(
    dominioDe("https://www.Exemplo.com:8443/caminho?x=1#y"),
    "www.exemplo.com",
  );
  assert.equal(dominioDe("http://docs.exemplo.com"), "docs.exemplo.com");
  assert.equal(dominioDe("*.exemplo.com"), "exemplo.com");
  assert.equal(dominioDe("exemplo.com."), "exemplo.com");
  assert.equal(dominioDe("localhost:3000"), "localhost");
  assert.equal(dominioDe("192.168.0.10"), "192.168.0.10");
});

test("o domínio recusa outros esquemas, usuário e senha, siglas soltas e números disfarçados", () => {
  for (const ruim of [
    "",
    "   ",
    "com",
    "file:///C:/x",
    "javascript:alert(1)",
    "data:text/html,x",
    "ftp://exemplo.com",
    "https://a@b.com",
    "ex emplo.com",
    "-x.com",
    "a..com",
    "http://2130706433",
    "http://0x7f.0.0.1",
    "127.1",
    "300.1.1.1",
    "exemplo.com:99999",
    "exemplo.com@evil.org",
    "a".repeat(300),
  ]) {
    assert.equal(dominioDe(ruim), null, JSON.stringify(ruim));
  }
});

test("acrescentar não repete, respeita o teto e remover tira só o domínio", () => {
  assert.deepEqual(comDominio([], "Exemplo.com"), {
    dominios: ["exemplo.com"],
  });
  assert.deepEqual(comDominio(["exemplo.com"], "https://exemplo.com/x"), {
    dominios: ["exemplo.com"],
  });
  assert.ok("error" in comDominio([], "file:///x"));
  const cheia = Array.from({ length: MAX_DOMINIOS }, (_, i) => `site${i}.com`);
  assert.ok("error" in comDominio(cheia, "outro.com"));
  assert.deepEqual(semDominio(["a.com", "b.com"], "a.com"), ["b.com"]);
});

test("a situação do Agent Browser diz instalado ou ausente e que nada é tentado sem ele", () => {
  assert.match(
    textoDoNavegador({ estado: "pronto", versao: "0.42.0" }),
    /installed.*0\.42\.0/,
  );
  assert.match(
    textoDoNavegador({ estado: "ausente", versao: null }),
    /not installed.*Nothing is tried/,
  );
  assert.match(
    textoDoNavegador({ estado: "incompativel", versao: "1.0.0" }),
    /1\.0\.0.*Nothing is tried/,
  );
  assert.match(
    textoDoNavegador({ estado: "falhou", versao: null }),
    /Nothing is tried/,
  );
});

test("a página não cria timer nem vigia, pede confirmação antes de ligar e não usa HTML", () => {
  const src = readFileSync(
    new URL("../src/hub/pages/navegacaoweb.ts", import.meta.url),
    "utf8",
  );
  assert.ok(!/setInterval|setTimeout|requestAnimationFrame/.test(src));
  assert.ok(
    /createMasterSwitchController\(/.test(src) &&
      /WebBridge\.ligar\(true\)/.test(src),
  );
  assert.ok(!/innerHTML/.test(src));
  assert.ok(/in your own browser, with the logins you have there/.test(src));
  assert.ok(/never fills in passwords or card details/.test(src));
});
