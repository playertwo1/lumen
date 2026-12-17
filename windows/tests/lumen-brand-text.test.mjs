// Lumen build (pt-BR): the Settings › Geral copy inherited from the Mac no longer
// names Mochi, compares with a Mac or shows its notch. brandText(text, false) is
// the Linux build and stays as it was.

import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

const { brandText } = await import("../src/i18n/i18n.ts");

const CASES = [
  // [pt-BR text as strings.json / extra.json have it, Lumen text]
  ["Mochi, como num Mac sem notch", "Bússola"],
  ["Mostrar o Mochi em", "Mostrar a Bússola em"],
  ["Mochi reage ao seu PC", "Bússola reage ao seu PC"],
  [
    "Mochi reage à CPU, à memória, à temperatura e à bateria somente quando está visível.",
    "Bússola reage à CPU, à memória, à temperatura e à bateria somente quando está visível.",
  ],
  [
    "Coloque na pasta de sons um arquivo com o nome de um dos sons do Mochi (finish.wav, approval.mp3, greet.m4a…) para substituí-lo e depois recarregue.",
    "Coloque na pasta de sons um arquivo com o nome de um dos sons da Bússola (finish.wav, approval.mp3, greet.m4a…) para substituí-lo e depois recarregue.",
  ],
  [
    "Um PC não tem notch: fechada, uma pequena ilha fica no topo da tela. Passe o ponteiro sobre ela para trazer o Coucou de volta. Oculta, leve o ponteiro até o topo da tela.",
    "Fechada, uma pequena ilha fica no topo da tela. Passe o ponteiro sobre ela para trazer o Lumen de volta. Oculta, leve o ponteiro até o topo da tela.",
  ],
  ["Notch (no alto, ao centro)", "No alto, ao centro"],
  [
    "Quando outra pílula termina, o notch a mostra por um instante.",
    "Quando outra pílula termina, a ilha a mostra por um instante.",
  ],
  [
    "Silenciar ou ativar o som do Mochi",
    "Silenciar ou ativar o som da Bússola",
  ],
  ["Pagar um café para o Mochi", "Pagar um café para a Bússola"],
  ["O Mochi pegou.", "A Bússola pegou."],
  ["Capturado. O Mochi pegou.", "Capturado. A Bússola pegou."],
  [
    "Você pode arrastar o Mochi para perto de um canto",
    "Você pode arrastar a Bússola para perto de um canto",
  ],
  ["Aprovar comandos pelo notch", "Aprovar comandos pela ilha"],
  [
    "Antes de o Antigravity executar um comando de shell que nenhuma das regras dele cobre, o notch pergunta primeiro: Permitir, Negar ou Responder no terminal. O Antigravity espera até 2 min e depois pergunta no terminal dele. O Coucou não vê o modo do Antigravity: no modo Auto, o notch também pergunta sobre comandos que o Antigravity teria executado sozinho.",
    "Antes de o Antigravity executar um comando de shell que nenhuma das regras dele cobre, a ilha pergunta primeiro: Permitir, Negar ou Responder no terminal. O Antigravity espera até 2 min e depois pergunta no terminal dele. O Lumen não vê o modo do Antigravity: no modo Auto, a ilha também pergunta sobre comandos que o Antigravity teria executado sozinho.",
  ],
  ["Mostrar no notch", "Mostrar na ilha"],
  ["Mostrar o plano Codex no notch", "Mostrar o plano Codex na ilha"],
  [
    "Mostrar o plano Antigravity no notch",
    "Mostrar o plano Antigravity na ilha",
  ],
  ["Notch", "Ilha"],
  ["Notetaker", "Anotador"],
  ["O Notetaker", "O Anotador"],
  ["Abrir o Notetaker →", "Abrir o Anotador →"],
];

test("Lumen: Geral copy has no Mochi, no Mac comparison and no notch", () => {
  for (const [before, after] of CASES) {
    assert.equal(brandText(before, true), after, before);
  }
});

test("Lumen: the Mac-only words in the Geral copy are gone", () => {
  for (const [before] of CASES) {
    const out = brandText(before, true);
    assert.doesNotMatch(
      out,
      /Mochi|\bMac\b|notch|Notetaker|barra de menus/i,
      out,
    );
  }
});

test("Linux (lumen = false): the same copy is unchanged", () => {
  for (const [before] of CASES) {
    assert.equal(brandText(before, false), before);
  }
  assert.equal(brandText("Coucou", false), "Coucou");
});
