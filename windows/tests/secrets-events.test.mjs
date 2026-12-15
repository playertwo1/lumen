// Tests for backend secrets-changed event handling on the Island and multi-key
// readiness (n8n and Gitea) across Island and Settings Active pills.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush } from "./helpers.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

const { root } = installFakeDom();
document.getElementById = () => null;
document.documentElement = { dataset: {}, lang: "en" };
document.addEventListener = () => {};
window.addEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");
const { registerIntegrationHandlers, refreshConfigured } = await import(
  "../src/island/integrations.ts"
);
const { idleStatus, hasIntegrationData } = await import(
  "../src/views/integrations.ts"
);
const { buildPillsPage } = await import("../src/settings/page-pills.ts");
const { settingsState } = await import("../src/settings/context.ts");

const originalInvoke = internals.invoke;
const fakeIsland = { reveal() {} };

let presentKeys = new Set();

function installSecretInvoke() {
  internals.invoke = async (cmd, args) => {
    if (cmd === "secret_present") {
      return presentKeys.has(args.key);
    }
    if (cmd === "agent_hooks_status") {
      return {};
    }
    if (cmd === "github_conta_estado") {
      return { fonte: "token", gh: "ausente", conta: null };
    }
    if (cmd === "orca_state") {
      return null;
    }
    return originalInvoke(cmd, args);
  };
}

beforeEach(() => {
  resetCalls();
  presentKeys = new Set();
  State.paused = false;
  State.os = "windows";
  State.settings = { ...DEFAULT_SETTINGS };
  State.integrations = {};
  State.tasks = [];
  State.focusId = null;
  installSecretInvoke();
});

test("secrets-changed updates service integrations and AI chat pills without restart", async () => {
  registerIntegrationHandlers(fakeIsland);
  await flush();

  assert.equal(State.integrations.integration_stripe?.configured, false);
  assert.equal(State.integrations.ai_openai?.configured, false);
  assert.equal(
    idleStatus(
      "integration_stripe",
      State.integrations.integration_stripe,
      State.settings.model,
    ).label,
    "Key not configured",
  );
  assert.equal(
    idleStatus("ai_openai", State.integrations.ai_openai, State.settings.model)
      .label,
    "Key not configured",
  );

  // User saves Stripe and OpenAI keys in Settings -> backend emits secrets-changed.
  presentKeys.add("stripe-api-key");
  presentKeys.add("openai-api-key");
  emit("secrets-changed", { key: "stripe-api-key", present: true });
  await flush();

  assert.equal(State.integrations.integration_stripe?.configured, true);
  assert.equal(State.integrations.ai_openai?.configured, true);
  assert.equal(
    idleStatus(
      "integration_stripe",
      State.integrations.integration_stripe,
      State.settings.model,
    ).label,
    "Connected · loading…",
  );
  assert.equal(
    idleStatus("ai_openai", State.integrations.ai_openai, State.settings.model)
      .label,
    "Key configured",
  );
});

test("clearing a key removes stale data, error, and loaded state on the Island", async () => {
  presentKeys.add("stripe-api-key");
  registerIntegrationHandlers(fakeIsland);
  await flush();

  // Simulate a loaded Stripe card with data and a later error.
  State.integrations.integration_stripe = {
    data: { balance: 4200, currency: "usd", payments: [] },
    error: "API error 500",
    loaded: true,
    configured: true,
  };

  // User clears stripe-api-key -> backend emits secrets-changed.
  presentKeys.delete("stripe-api-key");
  emit("secrets-changed", { key: "stripe-api-key", present: false });
  await flush();

  assert.deepEqual(State.integrations.integration_stripe, {
    data: {},
    error: null,
    loaded: false,
    configured: false,
  });
  assert.equal(hasIntegrationData("integration_stripe"), false);
  assert.equal(
    idleStatus(
      "integration_stripe",
      State.integrations.integration_stripe,
      State.settings.model,
    ).label,
    "Key not configured",
  );
});

test("empty integration clear update resets loaded to false so Stripe shows loading instead of empty data", async () => {
  presentKeys.add("stripe-api-key");
  registerIntegrationHandlers(fakeIsland);
  await flush();

  emit("integration", {
    id: "integration_stripe",
    data: { balance: 1500, currency: "usd", payments: [] },
    error: null,
    event: null,
  });
  assert.equal(State.integrations.integration_stripe.loaded, true);
  assert.equal(hasIntegrationData("integration_stripe"), true);

  // Credential changed -> backend emits empty clear update before new poll completes.
  emit("integration", {
    id: "integration_stripe",
    data: {},
    error: null,
    event: null,
  });
  assert.equal(State.integrations.integration_stripe.loaded, false);
  assert.equal(hasIntegrationData("integration_stripe"), false);
  assert.equal(
    idleStatus(
      "integration_stripe",
      State.integrations.integration_stripe,
      State.settings.model,
    ).label,
    "Connected · loading…",
  );
});

test("Gitea stays unconfigured until both token and URL are present; parked n8n never configures", async () => {
  // Only token present -> still unconfigured.
  presentKeys.add("n8n-api-key");
  presentKeys.add("gitea-token");
  await refreshConfigured();

  assert.notEqual(State.integrations.integration_n8n?.configured, true);
  assert.equal(State.integrations.integration_gitea?.configured, false);

  // Only URL present -> still unconfigured.
  presentKeys.clear();
  presentKeys.add("n8n-url");
  presentKeys.add("gitea-url");
  await refreshConfigured();

  assert.notEqual(State.integrations.integration_n8n?.configured, true);
  assert.equal(State.integrations.integration_gitea?.configured, false);

  // Both token and URL present -> configured.
  presentKeys.add("n8n-api-key");
  presentKeys.add("gitea-token");
  await refreshConfigured();

  assert.notEqual(State.integrations.integration_n8n?.configured, true);
  assert.equal(State.integrations.integration_gitea?.configured, true);
});

test("buildPillsPage queries both required keys for multi-key pills and skips parked n8n", async () => {
  const checkedKeys = new Set();
  internals.invoke = async (cmd, args) => {
    if (cmd === "secret_present") {
      checkedKeys.add(args.key);
      return presentKeys.has(args.key);
    }
    if (cmd === "agent_hooks_status") return {};
    if (cmd === "orca_state") return null;
    return originalInvoke(cmd, args);
  };

  presentKeys.add("n8n-api-key");
  presentKeys.add("gitea-token");
  const container = root();
  settingsState.root = container;
  settingsState.settings = { ...DEFAULT_SETTINGS };
  settingsState.declaredViews = [];

  const render = await buildPillsPage(container);
  assert.ok(render, "buildPillsPage returns a renderer");
  assert.ok(!checkedKeys.has("n8n-api-key"), "parked n8n is not queried");
  assert.ok(!checkedKeys.has("n8n-url"), "parked n8n is not queried");
  assert.ok(checkedKeys.has("gitea-token"));
  assert.ok(checkedKeys.has("gitea-url"));
});
