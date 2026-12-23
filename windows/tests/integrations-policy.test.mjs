import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Sound } from "../src/core/sound.ts";
import { State } from "../src/core/state.ts";
import { limparFilaAtencao } from "../src/island/atencao.ts";
import {
  handleGitHubAlerts,
  handleIntegrationUpdate,
  resetMailAlertState,
} from "../src/island/integrations.ts";

const internals = window.__TAURI_INTERNALS__;
const prevInvoke = internals.invoke;

let policyAllowed = true;
let quietState = { locked: false, busy: null };
let recorded = [];
let sounds = [];
let reveals = 0;

const fakeIsland = {
  reveal() {
    reveals += 1;
  },
};

const flush = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  policyAllowed = true;
  quietState = { locked: false, busy: null };
  recorded = [];
  sounds = [];
  reveals = 0;
  resetMailAlertState();
  limparFilaAtencao();
  State.paused = false;
  State.mode = "compact";
  State.focusId = "mochi";
  State.tasks = [
    { id: "integration_stripe", state: "idle", steps: [], stepIndex: 0 },
    { id: "integration_vercel", state: "idle", steps: [], stepIndex: 0 },
    { id: "integration_github", state: "idle", steps: [], stepIndex: 0 },
  ];
  Sound.play = (name) => {
    sounds.push(name);
  };
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_pode_avisar") {
      return { allowed: policyAllowed, resumeNotice: false };
    }
    if (cmd === "proativo_registrar") {
      recorded.push(args);
      return null;
    }
    if (cmd === "avisos_quiet_state") {
      return quietState;
    }
    return prevInvoke(cmd, args);
  };
});

test("Stripe e Vercel pulam som e reveal quando proativoPodeAvisar bloqueia e registram pulou", async () => {
  policyAllowed = false;
  handleIntegrationUpdate(fakeIsland, {
    id: "integration_stripe",
    data: { balance: 100 },
    error: null,
    event: { success: true, label: "Novo pagamento", detail: "R$ 50" },
  });
  handleIntegrationUpdate(fakeIsland, {
    id: "integration_vercel",
    data: { deployments: [] },
    error: null,
    event: { success: false, label: "Deploy falhou", detail: "main" },
  });
  await flush();
  assert.equal(sounds.length, 0);
  assert.equal(reveals, 0);
  assert.deepEqual(
    recorded.map((r) => [r.alertType, r.outcome, r.targetHash]),
    [
      ["integracao", "pulou", "integration_stripe"],
      ["integracao", "pulou", "integration_vercel"],
    ],
  );
});

test("Stripe, Vercel e GitHub entram na fila sem som ou reveal em modo silencioso (tela-cheia)", async () => {
  quietState = { locked: false, busy: "tela-cheia" };
  handleIntegrationUpdate(fakeIsland, {
    id: "integration_stripe",
    data: { balance: 100 },
    error: null,
    event: { success: true, label: "Pagamento recebido" },
  });
  handleGitHubAlerts([
    {
      id: "gh-1",
      kind: "ciFailed",
      title: "CI falhou",
      repo: "org/repo",
      badge: "error",
      sound: "error",
      severity: 3,
      createdAt: new Date().toISOString(),
    },
  ]);
  await flush();
  assert.equal(sounds.length, 0);
  assert.equal(reveals, 0);
  assert.equal(recorded.length, 0);
});

test("GitHub alerta liberado pela política e fora do silêncio toca som e registra mostrou", async () => {
  handleGitHubAlerts([
    {
      id: "gh-2",
      kind: "ciFailed",
      title: "CI falhou",
      repo: "org/repo",
      badge: "error",
      sound: "error",
      severity: 3,
      createdAt: new Date().toISOString(),
    },
  ]);
  await flush();
  assert.equal(sounds.length, 1);
  assert.deepEqual(
    recorded.map((r) => [r.alertType, r.outcome, r.targetHash]),
    [["integracao", "mostrou", "integration_github"]],
  );
});
