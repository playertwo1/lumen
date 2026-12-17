// The Settings list of command buttons keeps the owner's order when a voice button is hidden
// because its side is off (src/core/flow.ts encaixarBotoes, used by src/hub/pages/flowsettings.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { encaixarBotoes } from "../src/core/flow.ts";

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
