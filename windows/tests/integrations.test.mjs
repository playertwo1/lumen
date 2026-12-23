import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

const { State } = await import("../src/core/state.ts");
const { renderIntegrationCard } = await import("../src/views/integrations.ts");

test("Stripe card formats succeeded and failed payment amounts with semantic classes and conditional plus sign", () => {
  const prev = State.integrations.integration_stripe;
  try {
    State.integrations.integration_stripe = {
      configured: true,
      loaded: true,
      error: null,
      data: {
        balance: 12500,
        currency: "usd",
        payments: [
          {
            id: "p1",
            status: "succeeded",
            amount: 4900,
            description: "Pro plan",
            createdAt: Date.now() / 1000,
          },
          {
            id: "p2",
            status: "failed",
            amount: 1900,
            description: "Retry charge",
            createdAt: Date.now() / 1000,
          },
          {
            id: "p3",
            status: "requires_payment_method",
            amount: 900,
            description: "Pending card",
            createdAt: Date.now() / 1000,
          },
        ],
      },
    };
    const card = renderIntegrationCard(
      { id: "integration_stripe", name: "Stripe", color: "#0570DE" },
      { openSettings: () => {}, openDetail: () => {}, closeDetail: () => {} },
    );
    const amounts = card.find(".int-amount");
    assert.equal(amounts.length, 3);

    assert.equal(amounts[0].textContent, "+49.00");
    assert.ok(amounts[0].classList.contains("ok"));
    assert.equal(amounts[0].classList.contains("failed"), false);
    assert.equal(amounts[0].getAttribute("style"), null);

    assert.equal(amounts[1].textContent, "19.00");
    assert.ok(amounts[1].classList.contains("failed"));
    assert.equal(amounts[1].classList.contains("ok"), false);
    assert.equal(amounts[1].getAttribute("style"), null);

    assert.equal(amounts[2].textContent, "9.00");
    assert.ok(amounts[2].classList.contains("failed"));
    assert.equal(amounts[2].getAttribute("style"), null);
  } finally {
    State.integrations.integration_stripe = prev;
  }
});

test("idleCard and gitCard omit inline brand-alpha colors on .link-btn and apply .muted on Settings", () => {
  const prevVercel = State.integrations.integration_vercel;
  try {
    State.integrations.integration_vercel = { configured: false, data: {} };
    const card = renderIntegrationCard(
      { id: "integration_vercel", name: "Vercel", color: "#7C5CFF" },
      { openSettings: () => {}, openDetail: () => {}, closeDetail: () => {} },
    );
    const buttons = card.find(".link-btn");
    assert.ok(buttons.length >= 1);
    for (const btn of buttons) {
      assert.equal(
        btn.getAttribute("style"),
        null,
        `button "${btn.textContent}" must not set inline color style`,
      );
    }
    const settingsBtn = buttons.find((b) => b.classList.contains("muted"));
    assert.ok(
      settingsBtn,
      "unconfigured idleCard renders Settings button with .muted class",
    );
  } finally {
    State.integrations.integration_vercel = prevVercel;
  }
});
