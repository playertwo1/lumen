// Verifica que alertas de e-mail pessoal na ilha consultam `proativo_pode_avisar("mail")`
// antes do portão/popEvent e registram `mostrou`, `pulou`, `clicou`, `dispensou` e `calou`.

globalThis.__LUMEN_WINDOWS__ = true;

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

installFakeDom();

const { State } = await import("../src/core/state.ts");
const { MAIL_ID } = await import("../src/core/mail.ts");
const { registerIntegrationHandlers, resetMailAlertState } = await import(
  "../src/island/integrations.ts"
);
const { limparFilaAtencao } = await import("../src/island/atencao.ts");
const { buildMailCard } = await import("../src/views/mail.ts");

const originalInvoke = internals.invoke;
let decision;
let revealed;

const fakeIsland = {
  reveal() {
    revealed += 1;
  },
};

function mailTask() {
  return {
    id: MAIL_ID,
    name: "E-mail",
    state: "idle",
    steps: [],
    stepIndex: 0,
    pillBadge: null,
    isIntegration: true,
  };
}

function mailUpdate() {
  return {
    id: MAIL_ID,
    data: {
      running: true,
      windows: true,
      backend: "nativo",
      mode: "control",
      unread: 2,
      messages: [],
      shown: 12,
      maxShown: 60,
      error: null,
    },
    error: null,
    event: {
      success: true,
      label: "Novo e-mail",
      detail: "1 novo",
    },
  };
}

async function flush() {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
}

let handlersRegistered = false;

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  calls.length = 0;
  limparFilaAtencao();
  resetMailAlertState();
  revealed = 0;
  decision = { allowed: true, resumeNotice: false };
  State.paused = false;
  State.mode = "hidden";
  State.focusId = null;
  State.tasks = [mailTask()];
  State.mailUnreadDismissedAt = null;
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_pode_avisar") {
      calls.push([cmd, args]);
      return decision;
    }
    if (cmd === "quiet_state") return { locked: false, busy: null };
    if (cmd === "agent_hooks_status") return {};
    if (cmd === "key_ready") return false;
    return originalInvoke(cmd, args);
  };
  if (!handlersRegistered) {
    registerIntegrationHandlers(fakeIsland);
    handlersRegistered = true;
  }
  calls.length = 0;
});

afterEach(() => {
  internals.invoke = originalInvoke;
  limparFilaAtencao();
  resetMailAlertState();
  mock.timers.reset();
});

test("alerta de e-mail bloqueado por proativo_pode_avisar registra pulou e não abre a ilha", async () => {
  decision = { allowed: false, resumeNotice: false };
  emit("integration", mailUpdate());
  await flush();

  assert.deepEqual(sent("proativo_pode_avisar"), [{ alertType: "mail" }]);
  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "mail", outcome: "pulou", targetHash: null },
  ]);
  assert.equal(revealed, 0);
  assert.equal(State.tasks[0].pillBadge, null);
});

test("alerta de e-mail permitido registra mostrou na entrega e clicou ao abrir a pílula", async () => {
  emit("integration", mailUpdate());
  await flush();

  assert.deepEqual(sent("proativo_pode_avisar"), [{ alertType: "mail" }]);
  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "mail", outcome: "mostrou", targetHash: null },
  ]);
  assert.equal(revealed, 1);

  // Abrir/focar a pílula de e-mail registra clicou uma única vez.
  State.mode = "expanded";
  State.focusId = MAIL_ID;
  State.notify();
  State.notify();
  await flush();

  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "mail", outcome: "mostrou", targetHash: null },
    { alertType: "mail", outcome: "clicou", targetHash: null },
  ]);
});

test("ações Limpar e Menos disso no cartão de e-mail registram dispensou e calou", async () => {
  State.integrations[MAIL_ID] = {
    data: mailUpdate().data,
    error: null,
    loaded: true,
    configured: true,
  };
  const card = buildMailCard({ keyboard: () => {} });
  card.sync();

  const clearBtn = card.el
    .find("button")
    .find((b) => b.className.includes("mail-clear-btn"));
  assert.ok(clearBtn, "botão Limpar presente no cartão de e-mail");
  clearBtn.fire("click");
  await flush();

  const muteBtn = card.el
    .find("button")
    .find((b) => b.textContent === "Menos disso");
  assert.ok(muteBtn, "botão Menos disso presente nas ações da caixa");
  muteBtn.fire("click");
  await flush();

  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "mail", outcome: "dispensou", targetHash: null },
    { alertType: "mail", outcome: "calou", targetHash: null },
  ]);
});
