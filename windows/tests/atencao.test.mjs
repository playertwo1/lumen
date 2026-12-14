// Modo silencioso e fila de atenção: o que cala, o que espera, como se agrupa e o resumo ao voltar.
// Relógio e estado do Windows são passados à mão; só dados sintéticos.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FilaAtencao,
  NOMES_FONTE,
  grupoLinha,
  resumoTitulo,
  silencioDe,
} from "../src/core/atencao.ts";

const item = (fonte, app, conversa, quando, carga = quando) => ({
  fonte,
  app,
  conversa,
  quando,
  carga,
});

test("o estado do Windows vira o motivo do silêncio, e a tela bloqueada vem primeiro", () => {
  assert.equal(silencioDe(null), null);
  assert.equal(silencioDe({ locked: false, busy: null }), null);
  assert.equal(silencioDe({ locked: true, busy: "tela-cheia" }), "bloqueada");
  assert.equal(
    silencioDe({ locked: false, busy: "apresentacao" }),
    "apresentacao",
  );
  assert.equal(
    silencioDe({ locked: false, busy: "nao-perturbe" }),
    "nao-perturbe",
  );
  assert.equal(silencioDe({ locked: false, busy: "tela-cheia" }), "tela-cheia");
});

test("livre, o primeiro aviso aparece e os seguintes dentro do intervalo são absorvidos", () => {
  const fila = new FilaAtencao(4000);
  assert.equal(
    fila.oferecer(item("windows", "Telegram", "Ana", 0), null, 0),
    "mostrar",
  );
  assert.equal(
    fila.oferecer(item("windows", "Telegram", "Ana", 1000), null, 1000),
    "absorvido",
  );
  assert.equal(
    fila.oferecer(item("whatsapp", "WhatsApp", "Bia", 3999), null, 3999),
    "absorvido",
  );
  assert.equal(
    fila.oferecer(item("windows", "Teams", "Dia", 4000), null, 4000),
    "mostrar",
  );
  assert.equal(fila.total, 0, "o que aparece ou é absorvido não fica na fila");
});

test("calada, a ilha não aparece: tudo espera na fila", () => {
  const fila = new FilaAtencao(4000);
  for (let i = 0; i < 3; i++) {
    assert.equal(
      fila.oferecer(item("windows", "Telegram", "Ana", i), "bloqueada", i),
      "fila",
    );
  }
  assert.equal(fila.total, 3);
  assert.equal(fila.vazia, false);
});

test("ao voltar, avisos da mesma conversa se juntam e sai um resumo só", () => {
  const fila = new FilaAtencao(4000);
  fila.oferecer(item("windows", "Telegram", "Ana", 10, "a1"), "bloqueada", 10);
  fila.oferecer(item("whatsapp", "WhatsApp", "Bia", 20, "b1"), "bloqueada", 20);
  fila.oferecer(item("windows", "Telegram", "Ana", 30, "a2"), "bloqueada", 30);
  fila.oferecer(item("windows", "Telegram", "Caio", 40, "c1"), "bloqueada", 40);
  fila.oferecer(item("mail", "E-mail", "Banco", 50, "m1"), "bloqueada", 50);
  const resumo = fila.liberar(100);
  assert.ok(resumo);
  assert.equal(resumo.total, 5);
  assert.deepEqual(
    resumo.grupos.map((g) => [g.app, g.conversa, g.total]),
    [
      ["E-mail", "Banco", 1],
      ["Telegram", "Caio", 1],
      ["Telegram", "Ana", 2],
      ["WhatsApp", "Bia", 1],
    ],
  );
  assert.deepEqual(
    resumo.ultimos.map((i) => i.carga),
    ["b1", "a2", "c1", "m1"],
  );
  assert.equal(fila.vazia, true);
  assert.equal(fila.liberar(101), null, "a fila só se libera uma vez");
});

test("depois do resumo vale o intervalo: o aviso seguinte não aparece de novo na hora", () => {
  const fila = new FilaAtencao(4000);
  fila.oferecer(item("windows", "Telegram", "Ana", 0), "bloqueada", 0);
  fila.liberar(1000);
  assert.equal(
    fila.oferecer(item("windows", "Telegram", "Ana", 1500), null, 1500),
    "absorvido",
  );
  assert.equal(
    fila.oferecer(item("windows", "Telegram", "Ana", 5000), null, 5000),
    "mostrar",
  );
});

test("a fila tem teto: o mais antigo cai", () => {
  const fila = new FilaAtencao(4000, 3);
  for (let i = 0; i < 5; i++)
    fila.oferecer(item("windows", "App", `c${i}`, i, i), "tela-cheia", i);
  const resumo = fila.liberar(10);
  assert.equal(resumo.total, 3);
  assert.deepEqual(
    resumo.ultimos.map((i) => i.carga),
    [2, 3, 4],
  );
});

test("limpar descarta a fila", () => {
  const fila = new FilaAtencao();
  fila.oferecer(item("mail", "E-mail", "x", 1), "apresentacao", 1);
  fila.limpar();
  assert.equal(fila.liberar(2), null);
});

test("as frases do resumo", () => {
  assert.equal(resumoTitulo(1), "Enquanto você estava fora: 1 aviso");
  assert.equal(resumoTitulo(7), "Enquanto você estava fora: 7 avisos");
  assert.equal(
    grupoLinha({
      fonte: "windows",
      app: "Telegram",
      conversa: "Ana",
      total: 3,
      ultimo: 0,
    }),
    "Telegram, Ana: 3",
  );
  assert.equal(
    grupoLinha({
      fonte: "whatsapp",
      app: "WhatsApp",
      conversa: "WhatsApp",
      total: 1,
      ultimo: 0,
    }),
    "WhatsApp",
  );
});

test("FilaAtencao aceita itens proativos e agrupa no ResumoAtencao ao liberar", () => {
  assert.equal(NOMES_FONTE.proativo, "Lumen");
  const fila = new FilaAtencao(4000);
  assert.equal(
    fila.oferecer(
      item("proativo", NOMES_FONTE.proativo, "Avisos", 10, "p1"),
      "nao-perturbe",
      10,
      false,
    ),
    "fila",
  );
  assert.equal(
    fila.oferecer(
      item("proativo", NOMES_FONTE.proativo, "Avisos", 20, "p2"),
      "apresentacao",
      20,
      false,
    ),
    "fila",
  );
  assert.equal(
    fila.oferecer(
      item("proativo", NOMES_FONTE.proativo, "Daily", 30, "m1"),
      "tela-cheia",
      30,
      false,
    ),
    "fila",
  );
  const resumo = fila.liberar(100);
  assert.ok(resumo);
  assert.equal(resumo.total, 3);
  assert.deepEqual(
    resumo.grupos.map((g) => [g.fonte, g.app, g.conversa, g.total]),
    [
      ["proativo", "Lumen", "Daily", 1],
      ["proativo", "Lumen", "Avisos", 2],
    ],
  );
  assert.deepEqual(resumo.grupos.map(grupoLinha), [
    "Lumen, Daily",
    "Lumen, Avisos: 2",
  ]);
  assert.deepEqual(
    resumo.ultimos.map((i) => i.carga),
    ["p2", "m1"],
  );
});
