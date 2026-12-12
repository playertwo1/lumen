// Unit tests for the shared Settings diff review helper (src/settings/parts.ts).

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { settle } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT", languages: ["en-US"] },
});

installFakeDom();
document.documentElement = { dir: "ltr", lang: "en", dataset: {} };

const { setLanguage } = await import("../src/i18n/i18n.ts");
const { h } = await import("../src/views/dom.ts");
const { errorText, reviewDiffChange } = await import(
  "../src/settings/parts.ts"
);

beforeEach(() => {
  setLanguage("en");
  mock.timers.enable({ apis: ["setTimeout"] });
});

afterEach(() => {
  mock.timers.runAll();
  mock.timers.reset();
  setLanguage("en");
});

test("errorText strips leading Error: prefix and stringifies other values", () => {
  assert.equal(errorText(new Error("invalid json")), "invalid json");
  assert.equal(errorText("Error:   permission denied"), "permission denied");
  assert.equal(errorText("Error:no space"), "no space");
  assert.equal(errorText("plain failure"), "plain failure");
  assert.equal(errorText(42), "42");
});

test("reviewDiffChange shows preview error notice and recovers via errorButtonLabel", async () => {
  const container = h("div", {}, h("span", { text: "initial" }));
  let cancelled = 0;

  await reviewDiffChange({
    container,
    preview: async () => {
      throw new Error("settings.json is malformed");
    },
    apply: async () => "",
    onCancel: () => {
      cancelled += 1;
    },
    onApplied: () => {},
    backupText: (b) => b,
    confirmLabel: "Back up and write",
    confirmClass: "primary",
  });

  const notice = container.querySelector(".notice.err");
  assert.ok(notice);
  assert.equal(notice.textContent, "settings.json is malformed");

  const backBtn = container
    .find("button")
    .find((b) => b.textContent === "Back");
  assert.ok(backBtn);
  backBtn.fire("click");
  assert.equal(cancelled, 1);

  // Custom errorButtonLabel + clearBeforePreview (Gemini auth pattern).
  const box = h("div", {}, h("span", { text: "before" }));
  let clearedDuringPreview = false;
  let geminiCancelled = 0;

  await reviewDiffChange({
    container: box,
    preview: async () => {
      clearedDuringPreview = box.children.length === 0;
      throw new Error("unreadable ~/.gemini/settings.json");
    },
    apply: async () => "",
    onCancel: () => {
      geminiCancelled += 1;
    },
    onApplied: () => {},
    backupText: (b) => b,
    confirmLabel: "Back up and write",
    confirmClass: "primary",
    errorButtonLabel: "Cancel",
    clearBeforePreview: true,
  });

  assert.equal(clearedDuringPreview, true);
  assert.equal(
    box.querySelector(".notice.err")?.textContent,
    "unreadable ~/.gemini/settings.json",
  );
  const cancelBtn = box.find("button").find((b) => b.textContent === "Cancel");
  assert.ok(cancelBtn);
  cancelBtn.fire("click");
  assert.equal(geminiCancelled, 1);
});

test("reviewDiffChange leaves container untouched when preview resolves to null", async () => {
  const container = h("div", {}, h("span", { text: "keep me" }));

  await reviewDiffChange({
    container,
    preview: async () => null,
    apply: async () => "",
    onCancel: () => {},
    onApplied: () => {},
    backupText: (b) => b,
    confirmLabel: "Back up and write",
    confirmClass: "primary",
  });

  assert.equal(container.textContent, "keep me");
});

test("reviewDiffChange renders diff preview and cancels without applying", async () => {
  const container = h("div");
  let applied = 0;
  let cancelled = 0;

  await reviewDiffChange({
    container,
    preview: async () => ({
      diff: " context\n-old\n+new",
      backup: "/tmp/settings.json.bak",
      fingerprint: "fp-cancel",
    }),
    apply: async () => {
      applied += 1;
      return "";
    },
    onCancel: () => {
      cancelled += 1;
    },
    onApplied: () => {},
    hint: "Review exact change",
    backupText: (b) => `Backup -> ${b}`,
    confirmLabel: "Back up and remove",
    confirmClass: "danger",
  });

  assert.equal(container.find(".hint")[0]?.textContent, "Review exact change");
  const diff = container.querySelector(".diff");
  assert.ok(diff);
  assert.equal(diff.find(".ctx").length, 1);
  assert.equal(diff.find(".del").length, 1);
  assert.equal(diff.find(".add").length, 1);
  assert.equal(
    container.find(".path")[0]?.textContent,
    "Backup -> /tmp/settings.json.bak",
  );

  const confirmBtn = container
    .find("button")
    .find((b) => b.textContent === "Back up and remove");
  assert.ok(confirmBtn);
  assert.equal(confirmBtn.className, "danger");

  const cancelBtn = container
    .find("button")
    .find((b) => b.textContent === "Cancel");
  assert.ok(cancelBtn);
  cancelBtn.fire("click");
  assert.equal(cancelled, 1);
  assert.equal(applied, 0);
});

test("reviewDiffChange applies with fingerprint, shows notice, and refreshes after 2600 ms", async () => {
  const container = h("div");
  const appliedFingerprints = [];
  let onAppliedCalls = 0;
  let resolveApply;

  await reviewDiffChange({
    container,
    preview: async () => ({
      diff: "+hook",
      backup: "/tmp/settings.json.bak",
      fingerprint: "fp-123",
    }),
    apply: (fingerprint) => {
      appliedFingerprints.push(fingerprint);
      return new Promise((resolve) => {
        resolveApply = resolve;
      });
    },
    onCancel: () => {},
    onApplied: () => {
      onAppliedCalls += 1;
    },
    hint: "This will update settings.json",
    backupText: (b) => `Backup -> ${b}`,
    confirmLabel: "Back up and write",
    confirmClass: "primary",
    doneText: (backups) => `Done (${backups})`,
  });

  const confirmBtn = container
    .find("button")
    .find((b) => b.textContent === "Back up and write");
  assert.ok(confirmBtn);
  confirmBtn.fire("click");

  // Button stays disabled while apply is in-flight.
  assert.equal(confirmBtn.disabled, true);
  assert.deepEqual(appliedFingerprints, ["fp-123"]);

  resolveApply("/tmp/settings.json.bak");
  await settle();

  assert.equal(
    container.querySelector(".notice.ok")?.textContent,
    "Done (/tmp/settings.json.bak)",
  );
  assert.equal(onAppliedCalls, 0);

  mock.timers.tick(2599);
  assert.equal(onAppliedCalls, 0);

  mock.timers.tick(1);
  assert.equal(onAppliedCalls, 1);
});

test("reviewDiffChange applies immediately without notice when doneText is omitted", async () => {
  const container = h("div");
  const appliedFingerprints = [];
  let onAppliedCalls = 0;

  await reviewDiffChange({
    container,
    preview: async () => ({
      diff: "+oauth",
      backup: "",
      fingerprint: "fp-gemini",
    }),
    apply: async (fingerprint) => {
      appliedFingerprints.push(fingerprint);
      return "";
    },
    onCancel: () => {},
    onApplied: async () => {
      onAppliedCalls += 1;
    },
    backupText: (b) => (b ? `Backup -> ${b}` : "No existing file"),
    confirmLabel: "Back up and write",
    confirmClass: "primary",
  });

  assert.equal(container.find(".hint").length, 0);
  const confirmBtn = container
    .find("button")
    .find((b) => b.textContent === "Back up and write");
  assert.ok(confirmBtn);
  confirmBtn.fire("click");
  await settle();

  assert.deepEqual(appliedFingerprints, ["fp-gemini"]);
  assert.equal(onAppliedCalls, 1);
  assert.equal(container.querySelector(".notice.ok"), null);
});

test("reviewDiffChange re-enables confirm on apply error, keeps diff, and allows retry", async () => {
  const container = h("div");
  let attempts = 0;
  let onAppliedCalls = 0;

  await reviewDiffChange({
    container,
    preview: async () => ({
      diff: "+entry",
      backup: "/tmp/file.bak",
      fingerprint: "fp-retry",
    }),
    apply: async (fingerprint) => {
      attempts += 1;
      if (attempts === 1) throw new Error("file changed since preview");
      assert.equal(fingerprint, "fp-retry");
      return "/tmp/file.bak";
    },
    onCancel: () => {},
    onApplied: () => {
      onAppliedCalls += 1;
    },
    backupText: (b) => b,
    confirmLabel: "Back up and write",
    confirmClass: "primary",
    doneText: (b) => `Saved ${b}`,
  });

  const confirmBtn = container
    .find("button")
    .find((b) => b.textContent === "Back up and write");
  assert.ok(confirmBtn);

  confirmBtn.fire("click");
  await settle();

  assert.equal(confirmBtn.disabled, false);
  assert.equal(container.find(".diff").length, 1);
  assert.equal(
    container.querySelector(".notice.err")?.textContent,
    "Could not write: file changed since preview",
  );

  // Retry succeeds.
  confirmBtn.fire("click");
  await settle();

  assert.equal(attempts, 2);
  assert.equal(
    container.querySelector(".notice.ok")?.textContent,
    "Saved /tmp/file.bak",
  );
  mock.timers.tick(2600);
  assert.equal(onAppliedCalls, 1);
});

test("reviewDiffChange supports custom formatApplyError", async () => {
  const container = h("div");

  await reviewDiffChange({
    container,
    preview: async () => ({
      diff: "+entry",
      backup: "",
      fingerprint: "fp-fmt",
    }),
    apply: async () => {
      throw new Error("disk full");
    },
    onCancel: () => {},
    onApplied: () => {},
    backupText: () => "No backup",
    confirmLabel: "Back up and write",
    confirmClass: "primary",
    formatApplyError: errorText,
  });

  const confirmBtn = container
    .find("button")
    .find((b) => b.textContent === "Back up and write");
  assert.ok(confirmBtn);
  confirmBtn.fire("click");
  await settle();

  assert.equal(confirmBtn.disabled, false);
  assert.equal(
    container.querySelector(".notice.err")?.textContent,
    "disk full",
  );
});
