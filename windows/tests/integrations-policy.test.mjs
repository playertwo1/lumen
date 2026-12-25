import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Sound } from "../src/core/sound.ts";
import { State } from "../src/core/state.ts";
import { Falas } from "../src/core/bom-dia.ts";
import { MAIL_ID } from "../src/core/mail.ts";
import { limparFilaAtencao } from "../src/island/atencao.ts";
import {
  handleGitHubAlerts,
  handleIntegrationUpdate,
  resetMailAlertState,
} from "../src/island/integrations.ts";

const internals = window.__TAURI_INTERNALS__;
const prevInvoke = internals.invoke;
const store = new Map();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  },
});

let policyAllowed = true;
let policyResumeNotice = false;
let proativoEmSilencio = false;
let quietState = { locked: false, busy: null };
let recorded = [];
let sounds = [];
let reveals = 0;
let alerted = [];

const fakeIsland = {
  reveal() {
    reveals += 1;
  },
  alert(view) {
    alerted.push(view);
    return true;
  },
};

const flush = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  policyAllowed = true;
  policyResumeNotice = false;
  proativoEmSilencio = false;
  quietState = { locked: false, busy: null };
  recorded = [];
  sounds = [];
  reveals = 0;
  alerted = [];
  store.clear();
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
    if (cmd === "proativo_pode_avisar") {
      return { allowed: policyAllowed, resumeNotice: policyResumeNotice };
    }
    if (cmd === "proativo_em_silencio") {
      return proativoEmSilencio;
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

test("handleGitHubAlerts encaminha decision.resumeNotice ao FalasController e exibe falaAutoPausa", async () => {
  policyAllowed = false;
  policyResumeNotice = true;
  handleGitHubAlerts(
    [
      {
        id: "gh-3",
        kind: "ciFailed",
        title: "CI falhou",
        repo: "org/repo",
        badge: "error",
        sound: "error",
        severity: 3,
        createdAt: new Date().toISOString(),
      },
    ],
    fakeIsland,
  );
  await flush();
  assert.deepEqual(alerted, ["fala"]);
  assert.equal(Falas.current?.kind, "autoPausa");
  assert.equal(Falas.temAutoPausaPendente(), false);
  assert.equal(sounds.length, 0);
});

test("checagem de e-mail encaminha decision.resumeNotice ao FalasController e enfileira em silêncio", async () => {
  policyAllowed = false;
  policyResumeNotice = true;
  proativoEmSilencio = true;
  handleIntegrationUpdate(fakeIsland, {
    id: MAIL_ID,
    data: { unread: 1 },
    error: null,
    event: { success: true, label: "Novo e-mail" },
  });
  await flush();
  assert.equal(alerted.length, 0);
  assert.equal(Falas.temAutoPausaPendente(), true);

  proativoEmSilencio = false;
  const shownNow = await Falas.checkAutoPausaPendente(fakeIsland);
  assert.equal(shownNow, true);
  assert.deepEqual(alerted, ["fala"]);
  assert.equal(Falas.current?.kind, "autoPausa");
  assert.equal(Falas.temAutoPausaPendente(), false);
});

test("integração genérica (Stripe) encaminha decision.resumeNotice ao FalasController", async () => {
  policyAllowed = false;
  policyResumeNotice = true;
  handleIntegrationUpdate(fakeIsland, {
    id: "integration_stripe",
    data: { balance: 100 },
    error: null,
    event: { success: true, label: "Novo pagamento", detail: "R$ 50" },
  });
  await flush();
  assert.deepEqual(alerted, ["fala"]);
  assert.equal(Falas.current?.kind, "autoPausa");
  assert.equal(Falas.temAutoPausaPendente(), false);
  assert.equal(reveals, 0);
});
