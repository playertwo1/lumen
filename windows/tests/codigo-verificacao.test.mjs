// Código de verificação em avisos, mensagens e e-mails: a pontuação portada do BrimDeck (Apache-2.0) e do
// otp.rs (MIT). Só texto sintético. Rejeita dinheiro, telefone, data, hora, pedido e link.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  acharCodigo,
  codigoDoTexto,
  textoParaCopiar,
} from "../src/core/codigo-verificacao.ts";

test("acha o código em frases comuns, em português e inglês", () => {
  assert.equal(
    codigoDoTexto(
      "Banco Exemplo",
      "Seu código de verificação é 482913. Não compartilhe.",
    ),
    "482913",
  );
  assert.equal(
    codigoDoTexto("Exemplo", "Use 739204 para entrar. Válido por 5 minutos."),
    "739204",
  );
  assert.equal(
    codigoDoTexto("", "123456 is your Example verification code"),
    "123456",
  );
  assert.equal(codigoDoTexto("Your code", "Enter 608374 to sign in"), "608374");
  assert.equal(codigoDoTexto("", "验证码：4821，5分钟内有效"), "4821");
});

test("o código no título conta, e a ordem título/corpo é respeitada", () => {
  const achado = acharCodigo("Código 551827", "Se não foi você, ignore.");
  assert.ok(achado);
  assert.equal(achado.inTitle, true);
  assert.equal(achado.code, "551827");
});

test("o código em largura total é normalizado", () => {
  assert.equal(codigoDoTexto("", "验证码：４８２９１３"), "482913");
});

test("dígitos agrupados vão juntos e o prefixo de letras fica de fora", () => {
  assert.equal(textoParaCopiar({ code: "123 456" }), "123456");
  assert.equal(textoParaCopiar({ code: "G-583920" }), "583920");
  assert.equal(textoParaCopiar({ code: "K7Q2-9XMP" }), "K7Q2-9XMP");
  assert.equal(codigoDoTexto("", "Seu código do Google: G-583920"), "583920");
});

test("rejeita dinheiro", () => {
  assert.equal(
    codigoDoTexto("Banco", "Compra aprovada de R$ 123456 no cartão."),
    null,
  );
  assert.equal(codigoDoTexto("", "Pagamento de $482913 recebido"), null);
  assert.equal(codigoDoTexto("", "Total a pagar: 500000 reais"), null);
});

test("rejeita telefone", () => {
  assert.equal(
    codigoDoTexto("", "Ligue para +1 202 555 0143 para suporte"),
    null,
  );
  assert.equal(codigoDoTexto("", "Fale com a central: 0800 123 4567"), null);
  assert.equal(codigoDoTexto("", "Responda SAIR para 466453"), null);
});

test("rejeita data, hora e ano", () => {
  assert.equal(codigoDoTexto("", "Sua consulta é em 2026"), null);
  assert.equal(codigoDoTexto("", "Reunião às 14:30 na sala 4821"), null);
  assert.equal(codigoDoTexto("", "O código é 2026"), null);
});

test("rejeita número de pedido, conta e rastreio", () => {
  assert.equal(
    codigoDoTexto("Loja", "Seu pedido 99887766 saiu para entrega"),
    null,
  );
  assert.equal(
    codigoDoTexto("Loja", "Código de rastreio 123456 disponível"),
    null,
  );
  assert.equal(codigoDoTexto("Banco", "Conta 10023456 atualizada"), null);
});

test("rejeita link e endereço", () => {
  assert.equal(
    codigoDoTexto(
      "",
      "Abra https://exemplo.com/verificar/482913 para confirmar",
    ),
    null,
  );
  assert.equal(codigoDoTexto("", "Escreva para ajuda482913@exemplo.com"), null);
});

test("rejeita cupom e promoção mesmo com a palavra código", () => {
  assert.equal(
    codigoDoTexto("Loja", "Use o cupom promo code SAVE2024 e ganhe desconto"),
    null,
  );
  assert.equal(
    codigoDoTexto("Loja", "Código promocional 888888 com 20% de desconto"),
    null,
  );
});

test("número solto numa conversa não é código", () => {
  assert.equal(
    codigoDoTexto("Maria", "tenho 123456 motivos pra rir kkk"),
    null,
  );
  assert.equal(codigoDoTexto("Maria", "te vejo amanhã"), null);
  assert.equal(codigoDoTexto("", ""), null);
  assert.equal(codigoDoTexto(null, undefined), null);
});

test("um título que é só número é o remetente de um SMS, não o código", () => {
  const achado = acharCodigo("95588", "Seu código de acesso é 304512");
  assert.ok(achado);
  assert.equal(achado.code, "304512");
});

test("texto enorme é cortado e não trava", () => {
  const lixo = "a1 ".repeat(20000);
  const comeco = Date.now();
  acharCodigo(lixo, lixo);
  assert.ok(Date.now() - comeco < 3000);
});
