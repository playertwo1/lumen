// The bom dia is a Lumen feature: on the Coucou build it never runs (no quiet check, no reads, no card).

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { calls, internals } from "./tauri.mjs";

const { Falas } = await import("../src/core/bom-dia.ts");
const { State } = await import("../src/core/state.ts");
const { IlhaInfo } = await import("../src/core/ilha-info.ts");

const original = internals.invoke;
let shown;
const host = { alert: (view) => shown.push(view) };

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  calls.length = 0;
  shown = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_em_silencio" || cmd === "tasks_state" || cmd === "painel_board") {
      calls.push([cmd, args]);
      return cmd === "proativo_em_silencio" ? false : null;
    }
    return original(cmd, args);
  };
  State.mode = "hidden";
  State.view = "overview";
  State.paused = false;
  State.pendingApproval = null;
  IlhaInfo.loaded = true;
  IlhaInfo.sources = [];
  IlhaInfo.events = [];
});

afterEach(() => {
  internals.invoke = original;
  mock.timers.reset();
});

test("o Coucou não tem o bom dia: nada é lido nem mostrado", async () => {
  await Falas.checkBomDia(host, new Date(2026, 11, 10, 9, 0));
  mock.timers.tick(5000);
  assert.deepEqual(calls, []);
  assert.deepEqual(shown, []);
  assert.equal(Falas.current, null);
});
