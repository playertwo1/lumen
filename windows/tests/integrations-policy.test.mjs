import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { MAIL_ID } from "../src/core/mail.ts";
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
let quietState = { locked: false, busy: null };
let sounds = [];
let reveals = 0;

const fakeIsland = {
  reveal() {
    reveals += 1;
  },
  alert() {
    return true;
  },
};

const flush = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  quietState = { locked: false, busy: null };
  sounds = [];
  reveals = 0;
  resetMailAlertState();
  limparFilaAtencao();
  State.paused = false;
  State.mode = "compact";
  State.view = "overview";
  State.pendingApproval = null;
  State.quietApp = false;
  State.focusId = "mochi";
  State.tasks = [
    { id: "integration_stripe", state: "idle", steps: [], stepIndex: 0 },
    { id: "integration_vercel", state: "idle", steps: [], stepIndex: 0 },
    { id: "integration_github", state: "idle", steps: [], stepIndex: 0 },
    { id: MAIL_ID, state: "idle", steps: [], stepIndex: 0 },
  ];
  Sound.play = (name) => {
    sounds.push(name);
  };
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_em_silencio") return false;
    if (cmd === "avisos_quiet_state") return quietState;
    return prevInvoke(cmd, args);
  };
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
});

test("GitHub alerta fora do silêncio toca som", async () => {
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
});
