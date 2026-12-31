// Verifica que alertas de e-mail pessoal na ilha consultam `proativo_pode_avisar("mail")`
// antes do portão/popEvent e registram `mostrou`, `pulou`, `clicou`, `dispensou` e `calou`.

globalThis.__LUMEN_WINDOWS__ = true;

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { calls, internals } from "./tauri.mjs";

installFakeDom();

const { State } = await import("../src/core/state.ts");
const { ensureLiveRegions } = await import("../src/core/live-region.ts");
const { MAIL_ID } = await import("../src/core/mail.ts");
const { registerIntegrationHandlers, resetMailAlertState } = await import(
  "../src/island/integrations.ts"
);
const { limparFilaAtencao } = await import("../src/island/atencao.ts");
const { buildMailCard } = await import("../src/views/mail.ts");

const originalInvoke = internals.invoke;
let decision;

const fakeIsland = {
  reveal() {},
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
  mock.timers.tick(100);
  mock.timers.reset();
});

test("Menos disso anuncia confirmação educada e preserva o foco no botão reconstruído", async () => {
  const regions = ensureLiveRegions(document);
  assert.ok(regions, "regiões vivas montadas");
  regions.polite.textContent = "";

  State.integrations[MAIL_ID] = {
    data: mailUpdate().data,
    error: null,
    loaded: true,
    configured: true,
  };
  const card = buildMailCard({ keyboard: () => {} });
  document.body.append(card.el);
  const off = State.subscribe(() => card.sync());
  try {
    card.sync();
    const listView = card.el.querySelector(".mail-list");
    const muteBtnBefore = card.el.querySelector(
      '[data-focus-key="mail:mute-alerts"]',
    );
    assert.ok(muteBtnBefore, "botão Menos disso presente com data-focus-key");

    muteBtnBefore.focus();
    assert.equal(document.activeElement, muteBtnBefore);

    muteBtnBefore.fire("click");
    await flush();
    mock.timers.tick(60);

    assert.equal(regions.polite.getAttribute("role"), "status");
    assert.equal(regions.polite.getAttribute("aria-live"), "polite");
    assert.match(regions.polite.textContent, /silenciad/i);

    const muteBtnAfter = card.el.querySelector(
      '[data-focus-key="mail:mute-alerts"]',
    );
    assert.ok(muteBtnAfter, "botão Menos disso reconstruído");
    assert.notEqual(
      muteBtnAfter,
      muteBtnBefore,
      "syncList reconstruiu o botão",
    );
    assert.equal(
      document.activeElement,
      muteBtnAfter,
      "foco restaurado no botão Menos disso após redesenho",
    );
    assert.ok(listView.contains(document.activeElement));
  } finally {
    off();
    card.el.remove();
  }
});

test("Limpar anuncia confirmação educada e move o foco para a busca quando o botão some", async () => {
  const regions = ensureLiveRegions(document);
  assert.ok(regions, "regiões vivas montadas");
  regions.polite.textContent = "";

  State.integrations[MAIL_ID] = {
    data: mailUpdate().data,
    error: null,
    loaded: true,
    configured: true,
  };
  const card = buildMailCard({ keyboard: () => {} });
  document.body.append(card.el);
  const off = State.subscribe(() => card.sync());
  try {
    card.sync();
    const listView = card.el.querySelector(".mail-list");
    const clearBtn = card.el.querySelector(
      '[data-focus-key="mail:clear-unread"]',
    );
    assert.ok(clearBtn, "botão Limpar presente com data-focus-key");

    clearBtn.focus();
    clearBtn.fire("click");
    await flush();
    mock.timers.tick(60);

    assert.match(regions.polite.textContent, /limpos/i);
    assert.equal(
      card.el.querySelector('[data-focus-key="mail:clear-unread"]'),
      null,
      "botão Limpar removido após zerar avisos",
    );
    const searchBtn = card.el.querySelector(
      '[data-focus-key="mail:search-open"]',
    );
    assert.ok(searchBtn, "botão Buscar presente");
    assert.equal(
      document.activeElement,
      searchBtn,
      "foco movido deterministicamente para o botão Buscar",
    );
    assert.ok(listView.contains(document.activeElement));
  } finally {
    off();
    card.el.remove();
  }
});

test("Limpar na visualização de detalhe anuncia confirmação educada", async () => {
  const regions = ensureLiveRegions(document);
  assert.ok(regions, "regiões vivas montadas");
  regions.polite.textContent = "";

  const prevInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "mail_detail")
      return { text: "Corpo do e-mail", attachments: [] };
    return prevInvoke(cmd, args);
  };

  State.integrations[MAIL_ID] = {
    data: {
      ...mailUpdate().data,
      messages: [
        {
          entryId: "m-1",
          storeId: "nativo",
          senderName: "Ana",
          address: "ana@example.com",
          subject: "Assunto",
          date: Date.now(),
          unread: true,
          flagged: false,
        },
      ],
    },
    error: null,
    loaded: true,
    configured: true,
  };
  const card = buildMailCard({ keyboard: () => {} });
  document.body.append(card.el);
  try {
    card.sync();
    const row = card.el.querySelector(".mail-row");
    assert.ok(row, "linha de e-mail presente");
    row.fire("click");
    await flush();

    const clearDetailBtn = card.el.querySelector("#mail-detail-clear");
    assert.ok(clearDetailBtn, "botão Limpar no detalhe presente");
    clearDetailBtn.focus();
    clearDetailBtn.fire("click");
    await flush();
    mock.timers.tick(60);

    assert.match(regions.polite.textContent, /limpos/i);
  } finally {
    internals.invoke = prevInvoke;
    card.el.remove();
  }
});

test("chip de filtro preserva foco no mesmo filtro durante redesenho do syncList", async () => {
  const prevInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "mail_search") return [];
    return prevInvoke(cmd, args);
  };

  State.integrations[MAIL_ID] = {
    data: mailUpdate().data,
    error: null,
    loaded: true,
    configured: true,
  };
  const card = buildMailCard({ keyboard: () => {} });
  document.body.append(card.el);
  try {
    card.sync();
    const listView = card.el.querySelector(".mail-list");
    const unreadChipBefore = card.el.querySelector(
      '[data-focus-key="mail:filter:unread"]',
    );
    assert.ok(unreadChipBefore, "chip de filtro unread presente");

    unreadChipBefore.focus();
    unreadChipBefore.fire("click");
    await flush();

    const unreadChipAfter = card.el.querySelector(
      '[data-focus-key="mail:filter:unread"]',
    );
    assert.ok(unreadChipAfter, "chip de filtro unread reconstruído");
    assert.notEqual(unreadChipAfter, unreadChipBefore);
    assert.equal(
      document.activeElement,
      unreadChipAfter,
      "foco mantido no chip de filtro após redesenho",
    );
    assert.ok(listView.contains(document.activeElement));
  } finally {
    internals.invoke = prevInvoke;
    card.el.remove();
  }
});

test("redesenho em segundo plano do syncList não rouba foco de fora do cartão de e-mail", async () => {
  State.integrations[MAIL_ID] = {
    data: mailUpdate().data,
    error: null,
    loaded: true,
    configured: true,
  };
  const outsideBtn = document.createElement("button");
  outsideBtn.textContent = "Fora do cartão";
  document.body.append(outsideBtn);

  const card = buildMailCard({ keyboard: () => {} });
  document.body.append(card.el);
  const off = State.subscribe(() => card.sync());
  try {
    card.sync();
    outsideBtn.focus();
    assert.equal(document.activeElement, outsideBtn);

    State.dismissMailUnread(2);
    await flush();

    assert.equal(
      document.activeElement,
      outsideBtn,
      "foco externo permanece intacto após redesenho do cartão",
    );
  } finally {
    off();
    card.el.remove();
    outsideBtn.remove();
  }
});
