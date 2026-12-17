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
const {
  DIFF_REVIEW_TEXT,
  diffItemSection,
  diffManagedBlock,
  errorText,
  reviewDiffChange,
  statusDot,
} = await import("../src/settings/parts.ts");

beforeEach(() => {
  setLanguage("en");
  mock.timers.enable({ apis: ["setTimeout"] });
});

afterEach(() => {
  mock.timers.runAll();
  mock.timers.reset();
  setLanguage("en");
});

test("errorText normalizes raw errors into plain pt-BR guidance", () => {
  assert.match(errorText(new Error("invalid json")), /formato inválido/i);
  assert.match(
    errorText("Error:   permission denied"),
    /permissões da pasta|bloqueou o acesso/i,
  );
  assert.equal(
    errorText("plain failure"),
    "Não foi possível concluir a operação.",
  );
  assert.equal(errorText(42), "Não foi possível concluir a operação.");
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
  assert.match(
    notice.querySelector(".user-error-title")?.textContent ?? "",
    /Não foi possível carregar a prévia das alterações\./,
  );
  assert.match(
    notice.querySelector(".user-error-hint")?.textContent ?? "",
    /formato inválido/i,
  );
  assert.equal(
    notice.querySelector(".user-error-code")?.textContent,
    "settings.json is malformed",
  );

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
  const errBox = box.querySelector(".notice.err");
  assert.match(
    errBox?.querySelector(".user-error-title")?.textContent ?? "",
    /Não foi possível carregar a prévia das alterações\./,
  );
  assert.equal(
    errBox?.querySelector(".user-error-code")?.textContent,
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
    "Não foi possível gravar as alterações.",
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
  assert.match(
    container.querySelector(".notice.err")?.textContent ?? "",
    /espaço suficiente em disco/i,
  );
});

test("DIFF_REVIEW_TEXT returns translated copy and omits trailing space when done note is empty", () => {
  assert.equal(DIFF_REVIEW_TEXT.install, "Install…");
  assert.equal(DIFF_REVIEW_TEXT.reinstall, "Reinstall…");
  assert.equal(
    DIFF_REVIEW_TEXT.relayMissing,
    "The relay isn't installed yet. Restart Coucou.",
  );
  assert.equal(
    DIFF_REVIEW_TEXT.previewInstall("Codex"),
    "This is exactly what changes for Codex. Nothing else is touched.",
  );
  assert.equal(
    DIFF_REVIEW_TEXT.previewRemove,
    "This removes Coucou's entries only. Everything else stays.",
  );
  assert.equal(DIFF_REVIEW_TEXT.backup("/tmp/a.bak"), "Backup → /tmp/a.bak");
  assert.equal(
    DIFF_REVIEW_TEXT.backup(""),
    "No existing file — nothing to back up.",
  );
  assert.equal(DIFF_REVIEW_TEXT.confirmInstall, "Back up and write");
  assert.equal(DIFF_REVIEW_TEXT.confirmRemove, "Back up and remove");

  assert.equal(DIFF_REVIEW_TEXT.done(""), "Done.");
  assert.equal(DIFF_REVIEW_TEXT.done("", ""), "Done.");
  assert.equal(
    DIFF_REVIEW_TEXT.done("", "Restart the agent."),
    "Done. Restart the agent.",
  );
  assert.equal(
    DIFF_REVIEW_TEXT.done("/tmp/a.bak\n/tmp/b.bak"),
    "Done. Previous version saved as /tmp/a.bak, /tmp/b.bak.",
  );
  assert.equal(
    DIFF_REVIEW_TEXT.done("/tmp/a.bak", "Restart the agent."),
    "Done. Previous version saved as /tmp/a.bak. Restart the agent.",
  );

  setLanguage("pt-BR");
  assert.equal(DIFF_REVIEW_TEXT.install, "Instalar…");
  assert.equal(DIFF_REVIEW_TEXT.reinstall, "Reinstalar…");
  assert.equal(DIFF_REVIEW_TEXT.confirmInstall, "Fazer backup e gravar");
  assert.equal(DIFF_REVIEW_TEXT.confirmRemove, "Fazer backup e remover");
});

test("diffItemSection renders header, intro, empty fallback, and mapped items", () => {
  const emptyNull = diffItemSection({
    title: "Tools",
    intro: "Manage tools.",
    emptyText: "Nothing found.",
    items: null,
    renderItem: (name) => h("div", { class: "item", text: name }),
  });
  assert.equal(emptyNull.tagName, "SECTION");
  assert.equal(emptyNull.find("h2")[0]?.textContent, "Tools");
  assert.equal(emptyNull.find(".hint")[0]?.textContent, "Manage tools.");
  assert.equal(emptyNull.find(".hint")[1]?.textContent, "Nothing found.");
  assert.equal(emptyNull.find(".item").length, 0);

  const emptyArr = diffItemSection({
    title: "Tools",
    intro: "Manage tools.",
    emptyText: "Nothing found.",
    items: [],
    renderItem: (name) => h("div", { class: "item", text: name }),
  });
  assert.equal(emptyArr.find(".hint")[1]?.textContent, "Nothing found.");

  const populated = diffItemSection({
    title: "Tools",
    intro: "Manage tools.",
    emptyText: "Nothing found.",
    items: ["Alpha", "Beta"],
    renderItem: (name) => h("div", { class: "item", text: name }),
  });
  assert.equal(populated.find(".hint").length, 1);
  assert.deepEqual(
    populated.find(".item").map((el) => el.textContent),
    ["Alpha", "Beta"],
  );
});

test("diffManagedBlock renders status, disabled state, extraBody, and refreshes after apply", async () => {
  let state = {
    name: "Codex",
    path: "/tmp/codex.toml",
    installed: false,
    hookReady: false,
    note: "Restart Codex.",
  };
  let refreshCalls = 0;

  const disabledBlock = diffManagedBlock({
    initial: state,
    name: (item) => item.name,
    path: (item) => item.path,
    statusOk: (item) => item.installed,
    statusHint: (item) => (item.installed ? "Ready" : "Not installed"),
    primaryLabel: (item) =>
      item.installed ? DIFF_REVIEW_TEXT.reinstall : DIFF_REVIEW_TEXT.install,
    primaryDisabled: (item) => !item.hookReady,
    canRemove: (item) => item.installed,
    removeLabel: () => "Uninstall…",
    preview: async () => null,
    apply: async () => "",
    refresh: async () => state,
    extraBody: () => [
      h("div", { class: "extra", text: "extra-content" }),
      null,
    ],
  });

  const primaryDisabledBtn = disabledBlock
    .find("button")
    .find((b) => b.textContent === "Install…");
  assert.ok(primaryDisabledBtn);
  assert.equal(primaryDisabledBtn.disabled, true);
  assert.equal(primaryDisabledBtn.title, DIFF_REVIEW_TEXT.relayMissing);
  assert.equal(disabledBlock.find("button").length, 1);
  assert.equal(
    disabledBlock.querySelector(".dot")?.className,
    statusDot(false).className,
  );
  assert.equal(
    disabledBlock.querySelector(".extra")?.textContent,
    "extra-content",
  );

  // Enabled block with refreshOnMount and full install -> apply -> refresh cycle.
  state = { ...state, hookReady: true };
  const previewCalls = [];
  const applyCalls = [];

  const block = diffManagedBlock({
    initial: state,
    name: (item) => item.name,
    path: (item) => item.path,
    statusOk: (item) => item.installed,
    statusHint: (item) => (item.installed ? "Ready" : "Not installed"),
    primaryLabel: (item) =>
      item.installed ? DIFF_REVIEW_TEXT.reinstall : DIFF_REVIEW_TEXT.install,
    primaryDisabled: (item) => !item.hookReady,
    canRemove: (item) => item.installed,
    removeLabel: () => "Uninstall…",
    preview: async (item, install) => {
      previewCalls.push([item.name, install]);
      return {
        diff: "+hook",
        backup: "/tmp/codex.toml.bak",
        fingerprint: "fp-codex",
      };
    },
    apply: async (item, install, fingerprint) => {
      applyCalls.push([item.name, install, fingerprint]);
      state = { ...state, installed: install };
      return "/tmp/codex.toml.bak";
    },
    refresh: async () => {
      refreshCalls += 1;
      return state;
    },
    doneNote: (item, install) => (install ? item.note : ""),
    refreshOnMount: true,
  });

  await settle();
  assert.equal(refreshCalls, 1);

  const installBtn = block
    .find("button")
    .find((b) => b.textContent === "Install…");
  assert.ok(installBtn);
  assert.ok(!installBtn.disabled);

  await installBtn.fire("click");
  await settle();
  assert.deepEqual(previewCalls, [["Codex", true]]);
  assert.match(
    block.textContent,
    /This is exactly what changes for Codex\. Nothing else is touched\./,
  );

  const confirmBtn = block
    .find("button")
    .find((b) => b.textContent === "Back up and write");
  assert.ok(confirmBtn);
  await confirmBtn.fire("click");
  await settle();

  assert.deepEqual(applyCalls, [["Codex", true, "fp-codex"]]);
  assert.equal(
    block.querySelector(".notice.ok")?.textContent,
    "Done. Previous version saved as /tmp/codex.toml.bak. Restart Codex.",
  );

  mock.timers.tick(2600);
  await settle();
  assert.equal(refreshCalls, 2);
  assert.ok(block.find("button").find((b) => b.textContent === "Reinstall…"));
  assert.ok(block.find("button").find((b) => b.textContent === "Uninstall…"));
  assert.match(block.textContent, /Ready/);
});
