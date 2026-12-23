// New versions in the island (src/core/update.ts, src/island/update.ts): when
// the card may open, what it says, and what goes back to Rust — through the
// real bridge, Rust's answers stubbed.

import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { calls, emit, internals, sent } from "./tauri.mjs";
import { State } from "../src/core/state.ts";
import {
  NO_UPDATE,
  checkFeedback,
  headerLine,
  isBusy,
  mayOffer,
  percent,
} from "../src/core/update.ts";
import { Updates } from "../src/island/update.ts";

const free = {
  paused: false,
  pending: false,
  mode: "hidden",
  view: "overview",
};

test("the question and an announcement come only when the island is free", () => {
  for (const offer of ["ask", "announce"]) {
    assert.equal(mayOffer(offer, free), true);
    assert.equal(mayOffer(offer, { ...free, mode: "compact" }), true);
    assert.equal(
      mayOffer(offer, { ...free, mode: "expanded", view: "update" }),
      true,
    );
    assert.equal(
      mayOffer(offer, { ...free, mode: "expanded", view: "prompt" }),
      false,
      `${offer} over the chat`,
    );
    assert.equal(
      mayOffer(offer, { ...free, mode: "expanded", view: "overview" }),
      false,
    );
    assert.equal(
      mayOffer(offer, { ...free, pending: true }),
      false,
      `${offer} over an approval`,
    );
    assert.equal(mayOffer(offer, { ...free, paused: true }), false);
  }
});

test("the card asked for (tray, Settings) opens over any view but never over an approval", () => {
  assert.equal(
    mayOffer("show", { ...free, mode: "expanded", view: "prompt" }),
    true,
  );
  assert.equal(mayOffer("show", { ...free, paused: true }), true);
  assert.equal(
    mayOffer("show", {
      ...free,
      mode: "expanded",
      view: "question",
      pending: true,
    }),
    false,
  );
});

test("progress, the header line and the busy phases", () => {
  assert.equal(percent(0), 0);
  assert.equal(percent(0.424), 42);
  assert.equal(percent(1.7), 100);
  assert.equal(percent(-1), 0);
  assert.equal(percent(Number.NaN), 0);
  assert.equal(
    headerLine("WhatsApp in one click", "You have 0.5.0"),
    "WhatsApp in one click  ·  You have 0.5.0",
  );
  assert.equal(headerLine(null, "You have 0.5.0"), "You have 0.5.0");
  assert.equal(headerLine("  ", "You have 0.5.0"), "You have 0.5.0");
  assert.equal(isBusy({ kind: "downloading", fraction: 0.1 }), true);
  assert.equal(isBusy({ kind: "verifying" }), true);
  assert.equal(isBusy({ kind: "installing" }), true);
  assert.equal(isBusy({ kind: "idle" }), false);
  assert.equal(isBusy({ kind: "error", message: "x" }), false);
});

// ── The controller ────────────────────────────────────────────────────────────

const original = internals.invoke;
const OUT = {
  ...NO_UPDATE,
  consent: true,
  current: "0.5.0",
  latest: {
    version: "0.6.0",
    headline: "Flow dictation",
    pageUrl: "https://github.com/Louis-CFM/coucou/releases/tag/windows-v0.6.0",
  },
  canInstall: true,
};
let shown;
let emotes;
let collapsed;
const host = {
  alert: (view) => shown.push(view),
  collapse: () => collapsed++,
  emote: (name) => emotes.push(name),
};

beforeEach(async () => {
  calls.length = 0;
  shown = [];
  emotes = [];
  collapsed = 0;
  internals.invoke = async (cmd, args) => {
    if (cmd === "update_status") return { ...NO_UPDATE, current: "0.5.0" };
    return original(cmd, args);
  };
  State.mode = "hidden";
  State.view = "overview";
  State.paused = false;
  State.pendingApproval = null;
  await Updates.register(host);
});

afterEach(() => {
  internals.invoke = original;
});

test("the question opens the card once Rust offers it, and says it was shown", () => {
  emit("update-offer", "ask");
  assert.deepEqual(shown, ["update"]);
  assert.equal(Updates.asking, true);
  assert.deepEqual(sent("update_shown"), [{ kind: "ask" }]);
  Updates.answer(true);
  assert.equal(Updates.asking, false);
  assert.deepEqual(sent("update_set_consent"), [{ allowed: true }]);
  assert.equal(collapsed, 1);
});

test("nothing opens over a waiting permission, and nothing is marked shown", () => {
  State.pendingApproval = {
    requestId: "r1",
    tool: "Bash",
    command: "ls",
    pillId: "integration_claude",
  };
  emit("update-status", OUT);
  emit("update-offer", "ask");
  emit("update-offer", "announce");
  emit("update-offer", "show");
  assert.deepEqual(shown, []);
  assert.deepEqual(sent("update_shown"), []);
});

test("an announcement opens the card with Mochi surprised; Later snoozes it", () => {
  emit("update-status", OUT);
  assert.equal(Updates.status.latest.version, "0.6.0");
  emit("update-offer", "announce");
  assert.deepEqual(shown, ["update"]);
  assert.deepEqual(emotes, ["surprised"]);
  assert.deepEqual(sent("update_shown"), [{ kind: "announce" }]);
  Updates.later();
  assert.equal(sent("update_later").length, 1);
  assert.equal(collapsed, 1);
});

test("an announcement with no version known yet, or while the chat is open, waits", () => {
  emit("update-status", { ...OUT, latest: null });
  emit("update-offer", "announce");
  emit("update-status", OUT);
  State.mode = "expanded";
  State.view = "prompt";
  emit("update-offer", "announce");
  assert.deepEqual(shown, []);
});

test("the tray's Update Coucou to X… opens the card without marking anything", () => {
  emit("update-status", OUT);
  State.mode = "expanded";
  State.view = "prompt";
  Updates.show();
  assert.deepEqual(shown, ["update"]);
  assert.deepEqual(emotes, []);
  assert.deepEqual(sent("update_shown"), []);
  Updates.install();
  Updates.openPage();
  assert.equal(sent("update_install").length, 1);
  assert.equal(sent("update_open_page").length, 1);
});

test("Check now says up to date, the rate-limit sentence with its time, or that GitHub is out of reach", () => {
  const say = (k) => k;
  assert.equal(
    checkFeedback({ check: "upToDate" }, say),
    "Coucou is up to date",
  );
  assert.equal(
    checkFeedback({ check: "unreachable", checkMessage: "ignored" }, say),
    "Couldn't reach GitHub",
  );
  const message =
    "O GitHub limitou as consultas deste computador. Tente de novo depois das 17:22.";
  assert.equal(
    checkFeedback({ check: "rateLimited", checkMessage: message }, say),
    message,
  );
  assert.equal(
    checkFeedback({ check: "rateLimited", checkMessage: null }, say),
    "GitHub limited this computer's checks.",
  );
  assert.equal(checkFeedback({ check: "none" }, say), "");
});

test("island answer catches update_set_consent failures without unhandled rejection", async () => {
  internals.invoke = async (cmd, args) => {
    if (cmd === "update_set_consent") throw new Error("consent store locked");
    return original(cmd, args);
  };
  const origError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args);
  try {
    Updates.answer(true);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(collapsed, 1);
    assert.ok(
      logged.some((a) => String(a[0]).includes("update_set_consent failed")),
    );
  } finally {
    console.error = origError;
  }
});

test("Settings updateRows handles updateCheck rejection/null, clears stale errors, and reverts consent switch on failure", async () => {
  const { installFakeDom } = await import("./fakedom.mjs");
  const { flush } = await import("./helpers.mjs");
  const { h } = await import("../src/views/dom.ts");
  const { updateRows } = await import("../src/settings/updates.ts");
  const { notifyUpdatesListener, resetUpdatesSlot } = await import(
    "../src/settings/update-slot.ts"
  );

  const { root } = installFakeDom();
  resetUpdatesSlot();

  let checkMode = "reject";
  const consentMode = "reject";
  internals.invoke = async (cmd, args) => {
    if (cmd === "update_status") {
      return { ...NO_UPDATE, consent: false, current: "0.5.0" };
    }
    if (cmd === "update_check") {
      if (checkMode === "reject") throw new Error("network down");
      if (checkMode === "null") return null;
      return {
        ...NO_UPDATE,
        consent: false,
        current: "0.5.0",
        check: "upToDate",
      };
    }
    if (cmd === "update_set_consent") {
      if (consentMode === "reject") throw new Error("disk full");
      return undefined;
    }
    return original(cmd, args);
  };

  const makeToggle = (on, onChange) => {
    const el = h("button", {
      role: "switch",
      class: on ? "switch on" : "switch",
      "aria-checked": String(on),
    });
    el.addEventListener("click", () => {
      const next = el.getAttribute("aria-checked") !== "true";
      el.classList.toggle("on", next);
      el.setAttribute("aria-checked", String(next));
      onChange(next);
    });
    return el;
  };

  const page = root();
  for (const row of updateRows(makeToggle, "0.5.0")) page.append(row);
  await flush();

  const checkBtn = page
    .find("button")
    .find((b) => b.textContent === "Check now");
  const sw = page
    .find("button")
    .find((b) => b.getAttribute("role") === "switch");
  assert.ok(checkBtn, "Check now button present");
  assert.ok(sw, "Updates consent switch present");

  // 1) updateCheck rejection: re-enables button and shows inline error alert
  checkBtn.fire("click");
  await flush();
  assert.equal(
    checkBtn.disabled,
    false,
    "Check now re-enabled after rejection",
  );
  assert.equal(
    page.find(".user-error-banner").length,
    1,
    "shows inline error banner on rejection",
  );
  assert.equal(
    page.find(".user-error-banner")[0].getAttribute("role"),
    "alert",
  );

  // 2) Next successful updateCheck clears stale error banner
  checkMode = "ok";
  checkBtn.fire("click");
  await flush();
  assert.equal(checkBtn.disabled, false);
  assert.equal(
    page.find(".user-error-banner").length,
    0,
    "clears stale error on successful check",
  );

  // 3) updateCheck returning null: re-enables button and shows inline error alert
  checkMode = "null";
  checkBtn.fire("click");
  await flush();
  assert.equal(checkBtn.disabled, false, "Check now re-enabled after null");
  assert.equal(
    page.find(".user-error-banner").length,
    1,
    "shows inline error banner on null response",
  );

  // 4) Incoming registerUpdatesListener event clears stale error banner
  notifyUpdatesListener({
    ...NO_UPDATE,
    consent: false,
    current: "0.5.0",
    check: "upToDate",
  });
  assert.equal(
    page.find(".user-error-banner").length,
    0,
    "clears stale error on incoming updates listener event",
  );

  // 5) updateSetConsent rejection: reverts switch state and shows inline error
  assert.equal(sw.getAttribute("aria-checked"), "false");
  sw.fire("click");
  await flush();
  assert.equal(
    sw.getAttribute("aria-checked"),
    "false",
    "reverts switch aria-checked on consent failure",
  );
  assert.equal(
    sw.classList.contains("on"),
    false,
    "removes .on class on consent failure",
  );
  assert.equal(
    page.find(".user-error-banner").length,
    1,
    "shows inline error banner on consent failure",
  );

  resetUpdatesSlot();
});
