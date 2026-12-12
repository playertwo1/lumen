import { test } from "node:test";
import assert from "node:assert/strict";
import { detalhe, idade, umaLinha } from "../src/core/area-transferencia.ts";
import { VIEW_LAYOUTS } from "../src/core/layout.ts";
import { SHORTCUTS, effective } from "../src/core/shortcuts.ts";

const NOW = 1_000_000_000_000;

test("a idade de um item em português curto", () => {
  assert.equal(idade(NOW - 5_000, NOW), "agora");
  assert.equal(idade(NOW - 5 * 60_000, NOW), "há 5 min");
  assert.equal(idade(NOW - 3 * 3_600_000, NOW), "há 3 h");
  assert.equal(idade(NOW - 2 * 86_400_000, NOW), "há 2 d");
  assert.equal(
    idade(NOW + 60_000, NOW),
    "agora",
    "um relógio adiantado não dá idade negativa",
  );
});

test("a lista mostra a primeira linha com texto, numa linha só", () => {
  assert.equal(umaLinha("\n\n  olá   mundo  \nsegunda"), "olá mundo");
  assert.equal(umaLinha("   \n "), "");
});

test("a linha de baixo diz o que o item é", () => {
  const texto = {
    id: 1,
    kind: "text",
    preview: "a\nb",
    chars: 3,
    thumb: "",
    width: 0,
    height: 0,
    pinned: false,
    atMs: NOW - 120_000,
  };
  assert.equal(detalhe(texto, NOW), "há 2 min · 3 caracteres · 2+ linhas");
  assert.equal(
    detalhe({ ...texto, preview: "a", chars: 1 }, NOW),
    "há 2 min · 1 caractere",
  );
  const imagem = {
    ...texto,
    kind: "image",
    preview: "",
    chars: 0,
    width: 800,
    height: 600,
  };
  assert.equal(detalhe(imagem, NOW), "há 2 min · imagem 800×600");
});

test("as duas telas novas têm geometria e os dois atalhos vêm ligados", () => {
  assert.ok(
    VIEW_LAYOUTS.clipboard.height <= 320 && VIEW_LAYOUTS.ocr.height <= 320,
    "cabem na janela de 320",
  );
  for (const id of ["clipboardHistory", "ocrScreen"]) {
    const def = SHORTCUTS.find((d) => d.id === id);
    assert.ok(def, id);
    assert.equal(effective(def, {}).enabled, true, id);
  }
});
