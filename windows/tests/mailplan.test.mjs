import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

const { root } = installFakeDom();
const originalInvoke = internals.invoke;
const { mailPlanCard, pruneMailPlans } = await import(
  "../src/views/mailplan.ts"
);

const sampleRun = (over = {}) => ({
  summary: "Enviar relatorio",
  sorts: [],
  replies: [],
  saves: [],
  mails: [],
  notes: [],
  stepCount: 1,
  myAddress: "dono@example.com",
  testSentTo: null,
  phase: { kind: "ready" },
  ...over,
});

beforeEach(() => {
  resetCalls();
  pruneMailPlans(new Set());
});

test("mailPlanCard prunes disconnected cards on mail-plan events and skips detached async redraws", async () => {
  let resolveShow;
  internals.invoke = async (cmd, args) => {
    if (cmd === "mail_plan_show") {
      return await new Promise((resolve) => {
        resolveShow = resolve;
      });
    }
    return originalInvoke(cmd, args);
  };

  try {
    const host = root();
    const card = mailPlanCard("chat-m1", "Plano", "texto 1");
    card.isConnected = true;
    host.append(card);

    // Detach card before async planShow resolves -> must not redraw detached node
    card.isConnected = false;
    card.remove();
    resolveShow(sampleRun({ summary: "Depois de desconectar" }));
    await flush();
    assert.doesNotMatch(card.textContent, /Depois de desconectar/);

    // Subsequent mail-plan event must not redraw the detached card
    emit("mail-plan", {
      id: "chat-m1",
      run: sampleRun({ summary: "Evento apos detach" }),
    });
    await flush();
    assert.doesNotMatch(card.textContent, /Evento apos detach/);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("mailPlanCard reuses stable key, re-fetches when plan text changes, and pruneMailPlans drops stale runs", async () => {
  const showCalls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "mail_plan_show") {
      showCalls.push(args);
      return sampleRun({ summary: `Resumo ${showCalls.length}` });
    }
    return originalInvoke(cmd, args);
  };

  try {
    const host = root();
    const card1 = mailPlanCard("chat-m2", "", "plano v1");
    card1.isConnected = true;
    host.append(card1);
    await flush();
    assert.equal(showCalls.length, 1);
    assert.match(card1.textContent, /Resumo 1/);

    // Same id and same text reuses cached run without extra mail_plan_show call
    card1.isConnected = false;
    card1.remove();
    const card2 = mailPlanCard("chat-m2", "", "plano v1");
    card2.isConnected = true;
    host.append(card2);
    await flush();
    assert.equal(showCalls.length, 1);
    assert.match(card2.textContent, /Resumo 1/);

    // Edited/regenerated reply with same stable id but new text re-fetches
    card2.isConnected = false;
    card2.remove();
    const card3 = mailPlanCard("chat-m2", "", "plano v2 editado");
    card3.isConnected = true;
    host.append(card3);
    await flush();
    assert.equal(showCalls.length, 2);
    assert.match(card3.textContent, /Resumo 2/);

    // Detaching and pruning without keeping chat-m2 drops cached run so next mount fetches again
    card3.isConnected = false;
    card3.remove();
    pruneMailPlans(new Set());
    const card4 = mailPlanCard("chat-m2", "", "plano v2 editado");
    card4.isConnected = true;
    host.append(card4);
    await flush();
    assert.equal(showCalls.length, 3);
  } finally {
    internals.invoke = originalInvoke;
  }
});
