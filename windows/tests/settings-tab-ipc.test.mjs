// Regression tests for per-tab IPC scoping, parallelization, deduplication,
// error fallbacks, and stale-tab race protection in src/settings/main.ts.

import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { calls, internals, resetCalls } from "./tauri.mjs";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT", languages: ["en-US"] },
});

const { root: makeRoot } = installFakeDom();
document.getElementById = () => null;
document.documentElement = { dir: "ltr", lang: "en", dataset: {} };
document.visibilityState = "hidden";
document.addEventListener = () => {};
window.addEventListener = () => {};

const { setLanguage } = await import("../src/i18n/i18n.ts");
const { renderNotch } = await import("../src/settings/main.ts");

const originalInvoke = internals.invoke;
const pendingTimers = new Set();

function sleep(ms) {
  return new Promise((resolve) => {
    const id = setTimeout(() => {
      pendingTimers.delete(id);
      resolve();
    }, ms);
    pendingTimers.add(id);
  });
}

/**
 * Wraps `internals.invoke` with a fixed synthetic delay so blocking IPC calls
 * (which must settle before `renderNotch` resolves) are cleanly separated from
 * post-mount fire-and-forget IPCs, and peak in-flight concurrency is tracked.
 */
function instrumentInvoke({ delayMs = 5, respond = () => null } = {}) {
  let inFlight = 0;
  let maxConcurrent = 0;
  const settled = [];

  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") {
      return originalInvoke(cmd, args);
    }
    calls.push([cmd, args]);
    inFlight += 1;
    if (inFlight > maxConcurrent) maxConcurrent = inFlight;
    try {
      if (delayMs > 0) await sleep(delayMs);
      return await respond(cmd, args);
    } finally {
      settled.push([cmd, args]);
      inFlight -= 1;
    }
  };

  return {
    snapshot: () => ({
      blocking: [...settled],
      maxConcurrent,
    }),
  };
}

beforeEach(() => {
  setLanguage("en");
  resetCalls();
  internals.invoke = originalInvoke;
});

afterEach(async () => {
  internals.invoke = originalInvoke;
  // Let any post-mount fire-and-forget timers settle cleanly.
  if (pendingTimers.size > 0) await sleep(15);
});

test("general and phone tabs issue 0 blocking IPC calls", async () => {
  for (const tab of ["general", "phone"]) {
    const tracker = instrumentInvoke({ delayMs: 5 });
    const container = makeRoot();
    await renderNotch(tab, container);
    const { blocking } = tracker.snapshot();

    assert.equal(
      blocking.length,
      0,
      `${tab} tab must issue 0 blocking IPC calls, got: ${JSON.stringify(blocking)}`,
    );
    assert.ok(
      container.children.length > 0,
      `${tab} tab must mount its sections`,
    );
  }
});

test("shortcuts tab issues only 1 blocking IPC call (shortcuts_status)", async () => {
  const tracker = instrumentInvoke({ delayMs: 5 });
  const container = makeRoot();
  await renderNotch("shortcuts", container);
  const { blocking } = tracker.snapshot();

  assert.equal(blocking.length, 1);
  assert.equal(blocking[0][0], "shortcuts_status");
  assert.ok(container.children.length > 0);
});

test("agents tab issues 3 blocking IPC calls in parallel and handles mcpStatus rejection", async () => {
  const tracker = instrumentInvoke({
    delayMs: 5,
    respond: (cmd) => {
      if (cmd === "mochi_mcp_status") {
        throw new Error("mcp unavailable");
      }
      if (cmd === "agent_hooks_list") return [];
      return null;
    },
  });
  const container = makeRoot();
  await renderNotch("agents", container);
  const { blocking, maxConcurrent } = tracker.snapshot();

  assert.equal(blocking.length, 3);
  assert.deepEqual(blocking.map(([cmd]) => cmd).sort(), [
    "agent_hooks_list",
    "hooks_status",
    "mochi_mcp_status",
  ]);
  assert.ok(
    maxConcurrent >= 3,
    `agents tab should run blocking IPCs concurrently (got maxConcurrent=${maxConcurrent})`,
  );
  assert.ok(container.children.length > 0);
});

test("pills tab issues 12 blocking IPC calls in parallel without duplicate keys", async () => {
  const tracker = instrumentInvoke({ delayMs: 5 });
  const container = makeRoot();
  await renderNotch("pills", container);
  const { blocking, maxConcurrent } = tracker.snapshot();

  assert.equal(
    blocking.length,
    12,
    `pills tab must issue 12 blocking IPC calls, got ${blocking.length}`,
  );
  assert.ok(
    maxConcurrent > 1,
    `pills tab should run blocking IPCs concurrently (got maxConcurrent=${maxConcurrent})`,
  );

  const secretKeys = blocking
    .filter(([cmd]) => cmd === "secret_present")
    .map(([, args]) => args?.key);
  assert.equal(
    new Set(secretKeys).size,
    secretKeys.length,
    `pills tab must not query duplicate secret keys: ${JSON.stringify(secretKeys)}`,
  );
  assert.ok(
    !secretKeys.includes("n8n-api-key"),
    "pills tab must not query parked n8n-api-key",
  );
  assert.equal(
    blocking.filter(([cmd]) => cmd === "claude_ready").length,
    1,
    "pills tab must query claude_ready once for anthropic-api-key",
  );
  assert.equal(
    blocking.filter(([cmd]) => cmd === "agent_hooks_status").length,
    1,
    "pills tab must query agent_hooks_status once",
  );
  assert.ok(container.children.length > 0);
});

test("chat tab issues 5 to 7 blocking IPC calls in parallel with no repeated AI keys", async () => {
  // Case 1: anthropic-api-key missing -> also checks claude_ready (6 calls on non-Windows, 7 on Windows)
  {
    const tracker = instrumentInvoke({
      delayMs: 5,
      respond: (cmd) => {
        if (cmd === "secret_present") return false;
        if (cmd === "subscription_status") return [];
        return null;
      },
    });
    const container = makeRoot();
    await renderNotch("chat", container);
    const { blocking, maxConcurrent } = tracker.snapshot();

    assert.ok(
      blocking.length >= 5 && blocking.length <= 7,
      `chat tab (no anthropic key) must issue 5-7 blocking IPCs, got ${blocking.length}`,
    );
    assert.ok(
      maxConcurrent > 1,
      `chat tab should run blocking IPCs concurrently (got maxConcurrent=${maxConcurrent})`,
    );
    assert.equal(
      blocking.filter(([cmd]) => cmd === "claude_ready").length,
      1,
      "chat tab must check claude_ready when anthropic-api-key is absent",
    );
    const secretKeys = blocking
      .filter(([cmd]) => cmd === "secret_present")
      .map(([, args]) => args?.key);
    assert.equal(
      new Set(secretKeys).size,
      secretKeys.length,
      `chat tab must not repeat secret_present keys: ${JSON.stringify(secretKeys)}`,
    );
    assert.ok(container.children.length > 0);
  }

  // Case 2: anthropic-api-key present -> skips claude_ready (5 calls on non-Windows, 6 on Windows)
  {
    const tracker = instrumentInvoke({
      delayMs: 5,
      respond: (cmd, args) => {
        if (cmd === "secret_present") {
          return args?.key === "anthropic-api-key";
        }
        if (cmd === "subscription_status" || cmd === "claude_api_models") {
          return [];
        }
        return null;
      },
    });
    const container = makeRoot();
    await renderNotch("chat", container);
    const { blocking, maxConcurrent } = tracker.snapshot();

    assert.ok(
      blocking.length >= 5 && blocking.length <= 7,
      `chat tab (with anthropic key) must issue 5-7 blocking IPCs, got ${blocking.length}`,
    );
    assert.equal(
      blocking.filter(([cmd]) => cmd === "claude_ready").length,
      0,
      "chat tab must skip claude_ready when anthropic-api-key is present",
    );
    assert.ok(
      maxConcurrent > 1,
      `chat tab should run blocking IPCs concurrently (got maxConcurrent=${maxConcurrent})`,
    );
  }
});

test("integrations tab issues 15 to 16 blocking IPC calls concurrently without duplicate keys", async () => {
  const tracker = instrumentInvoke({ delayMs: 5 });
  const container = makeRoot();
  await renderNotch("integrations", container);
  const { blocking, maxConcurrent } = tracker.snapshot();

  assert.ok(
    blocking.length >= 15 && blocking.length <= 16,
    `integrations tab must issue 15-16 blocking IPCs, got ${blocking.length}`,
  );
  assert.ok(
    maxConcurrent > 1,
    `integrations tab should run blocking IPCs concurrently (got maxConcurrent=${maxConcurrent})`,
  );

  const secretKeys = blocking
    .filter(([cmd]) => cmd === "secret_present")
    .map(([, args]) => args?.key);
  assert.equal(secretKeys.length, 15);
  assert.equal(
    new Set(secretKeys).size,
    15,
    `integrations tab must not repeat secret_present keys: ${JSON.stringify(secretKeys)}`,
  );
  assert.ok(
    !secretKeys.includes("n8n-url") && !secretKeys.includes("n8n-api-key"),
    "integrations tab must not query parked n8n secrets",
  );
  assert.ok(container.children.length > 0);
});

test("stale tab switch does not overwrite the active container when its IPCs resolve late", async () => {
  const deferredResolvers = [];

  internals.invoke = (cmd, args) => {
    if (cmd === "plugin:event|listen") {
      return originalInvoke(cmd, args);
    }
    calls.push([cmd, args]);
    if (cmd === "secret_present") {
      return new Promise((resolve) => {
        deferredResolvers.push(() => resolve(true));
      });
    }
    if (cmd === "shortcuts_status") {
      return Promise.resolve(null);
    }
    return Promise.resolve(null);
  };

  const staleContainer = makeRoot();
  const activeContainer = makeRoot();

  // Start slow tab ("integrations"), then immediately switch to fast tab ("shortcuts").
  const firstRender = renderNotch("integrations", staleContainer);
  await renderNotch("shortcuts", activeContainer);

  const activeChildCount = activeContainer.children.length;
  assert.ok(
    activeChildCount > 0,
    "active shortcuts tab must have rendered its DOM",
  );
  assert.equal(
    staleContainer.children.length,
    0,
    "stale integrations container must still be empty before its IPCs settle",
  );

  // Now resolve the first tab's deferred IPC promises.
  for (const resolve of deferredResolvers) resolve();
  await firstRender;

  assert.equal(
    staleContainer.children.length,
    0,
    "stale tab must discard results and not mount into its container",
  );
  assert.equal(
    activeContainer.children.length,
    activeChildCount,
    "stale tab must not overwrite the active tab container",
  );
});
