// The Settings list of command buttons keeps the owner's order when a voice button is hidden
// because its side is off (src/core/flow.ts encaixarBotoes, used by src/hub/pages/flowsettings.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  botoesMostrados,
  encaixarBotoes,
  gravarBotoes,
} from "../src/core/flow.ts";

test("a reordered list keeps the hidden voice button in its saved place", () => {
  // Saved: lock, agente_pc (hidden: PC side off), media_next. The owner swaps the two visible ones.
  const gravada = ["lock", "agente_pc", "media_next"];
  const visiveis = ["lock", "media_next"];
  assert.deepEqual(encaixarBotoes(gravada, visiveis, ["media_next", "lock"]), [
    "media_next",
    "agente_pc",
    "lock",
  ]);
});

test("toggling a visible button off removes only that button", () => {
  const gravada = ["agente_web", "lock", "media_next"];
  const visiveis = ["agente_web", "lock", "media_next"];
  assert.deepEqual(encaixarBotoes(gravada, visiveis, ["lock", "media_next"]), [
    "lock",
    "media_next",
  ]);
});

test("toggling a button on appends it after the visible ones", () => {
  const gravada = ["lock", "agente_pc"];
  const visiveis = ["lock", "media_next"];
  assert.deepEqual(encaixarBotoes(gravada, visiveis, ["lock", "media_next"]), [
    "lock",
    "agente_pc",
    "media_next",
  ]);
});

test("a stored id this version does not know is kept untouched", () => {
  const gravada = ["old_button", "lock", "media_next"];
  const visiveis = ["lock", "media_next"];
  assert.deepEqual(encaixarBotoes(gravada, visiveis, ["media_next", "lock"]), [
    "old_button",
    "media_next",
    "lock",
  ]);
});

// Catálogo como o Rust devolve: todos os botões, com `ladoLigado` conforme os lados de voz.
const IDS = ["media_next", "lock", "mute", "agente_pc", "agente_web"];
const catalogo = (pc, web) =>
  IDS.map((id) => ({
    id,
    icon: "x",
    label: id,
    ladoLigado: id === "agente_pc" ? pc : id === "agente_web" ? web : true,
  }));

test("ordem null com o lado web desligado: salvar e religar mostra agente_web", () => {
  const desligado = catalogo(true, false);
  assert.deepEqual(botoesMostrados(null, desligado), [
    "media_next",
    "lock",
    "mute",
    "agente_pc",
  ]);
  const salvo = gravarBotoes(null, desligado, [
    "mute",
    "media_next",
    "lock",
    "agente_pc",
  ]);
  assert.deepEqual(salvo, [
    "mute",
    "media_next",
    "lock",
    "agente_pc",
    "agente_web",
  ]);
  assert.deepEqual(botoesMostrados(salvo, catalogo(true, true)), [
    "mute",
    "media_next",
    "lock",
    "agente_pc",
    "agente_web",
  ]);
});

test("ordem gravada com agente_web escondido: salvar com o lado desligado e religar mantém escondido", () => {
  const gravada = ["lock", "media_next", "agente_pc"];
  const desligado = catalogo(true, false);
  const salvo = gravarBotoes(gravada, desligado, [
    "agente_pc",
    "lock",
    "media_next",
  ]);
  assert.deepEqual(salvo, ["agente_pc", "lock", "media_next"]);
  const religado = botoesMostrados(salvo, catalogo(true, true));
  assert.ok(!religado.includes("agente_web"));
  assert.deepEqual(religado, ["agente_pc", "lock", "media_next"]);
});

test("ordem gravada com agente_pc numa posição: salvar com o lado desligado e religar mantém a posição", () => {
  const gravada = ["lock", "agente_pc", "media_next"];
  const desligado = catalogo(false, true);
  assert.deepEqual(botoesMostrados(gravada, desligado), ["lock", "media_next"]);
  const salvo = gravarBotoes(gravada, desligado, ["media_next", "lock"]);
  assert.deepEqual(salvo, ["media_next", "agente_pc", "lock"]);
  const religado = botoesMostrados(salvo, catalogo(true, true));
  assert.equal(religado.indexOf("agente_pc"), 1);
  assert.deepEqual(religado, ["media_next", "agente_pc", "lock"]);
});

test("restaurar o padrão grava null, com qualquer lado", () => {
  assert.equal(gravarBotoes(["lock"], catalogo(false, false), null), null);
});
