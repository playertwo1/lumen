import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

const calls = [];
let mockView = null;

function makeMessage(id, subject, overrides = {}) {
  return {
    entryId: id,
    storeId: "mailcraft",
    account: "user@example.com",
    senderName: `Remetente ${id}`,
    address: `sender-${id}@example.com`,
    subject,
    snippet: "Trecho de teste",
    receivedMs: Date.now(),
    unread: true,
    flagged: false,
    ...overrides,
  };
}

function makeClassified(
  id,
  subject,
  category = "importante",
  recommend = "ler",
  overrides = {},
) {
  return {
    message: makeMessage(id, subject, overrides),
    category,
    recommend,
    reason: "Motivo de teste",
  };
}

globalThis.window.__TAURI_INTERNALS__ = {
  invoke: async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "mail_triage") return mockView;
    if (cmd === "mail_contas") return { contas: [], msClientId: null };
    if (cmd === "mail_config_get") {
      return {
        backend: "mailcraft",
        mode: "control",
        host: "127.0.0.1",
        port: 19980,
        mcpCommand: "",
      };
    }
    if (cmd === "mail_newsletters") {
      return {
        senders: [],
        scannedMessages: 0,
        backend: "mailcraft",
        pendingUndo: null,
      };
    }
    return undefined;
  },
};

const { mailOverviewPage } = await import("../src/hub/pages/mail.ts");

function makeCtx() {
  return {
    navigate: () => {},
    hero: (_id, title, sub) => {
      const el = document.createElement("div");
      el.textContent = `${title} ${sub}`;
      return el;
    },
  };
}

async function flush() {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

function dispatchKey(target, key, extra = {}) {
  const evt = {
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {},
    ...extra,
  };
  target.fire("keydown", evt);
  return evt;
}

test("Spec 19: keyboard navigation, single-message archive + undo, and triage shortcuts", async () => {
  calls.length = 0;
  mockView = {
    settings: {
      autoSort: false,
      autoSortSince: null,
      banned: [],
      vip: [],
      rules: [],
    },
    journal: [],
    sent: [],
    today: { sorted: 0, junk: 0, important: 0 },
    windows: true,
    outlookOpen: false,
    backend: "mailcraft",
    classified: [
      makeClassified("101", "Proposta comercial", "importante", "ler"),
      makeClassified("102", "Fatura mensal", "conta", "ler"),
      makeClassified("103", "Atualização de status", "importante", "ler"),
    ],
  };

  const host = document.createElement("div");
  document.body.append(host);
  await mailOverviewPage(host, makeCtx());
  await flush();

  const hints = host.querySelector(".mail-shortcut-hints");
  assert.ok(
    hints && !hints.classList.contains("is-empty"),
    "shortcut hints bar is visible",
  );

  const getRows = () => host.querySelectorAll(".mail-triage-row");
  assert.equal(getRows().length, 3);
  assert.equal(getRows()[0].getAttribute("tabindex"), "0");
  assert.equal(getRows()[1].getAttribute("tabindex"), "-1");
  assert.ok(getRows()[0].classList.contains("is-cursor"));

  // Navigate down with 'j'
  dispatchKey(getRows()[0], "j");
  assert.ok(getRows()[1].classList.contains("is-cursor"));
  assert.equal(getRows()[1].getAttribute("tabindex"), "0");
  assert.equal(getRows()[0].getAttribute("tabindex"), "-1");

  // Navigate up with 'k'
  dispatchKey(getRows()[1], "k");
  assert.ok(getRows()[0].classList.contains("is-cursor"));

  // 's' toggles flag
  dispatchKey(getRows()[0], "s");
  await flush();
  assert.ok(
    calls.some(
      (c) =>
        c.cmd === "mail_act" &&
        c.args.kind === "flag" &&
        c.args.message.entryId === "102",
    ),
    "s flags the active row (first in CATEGORY_ORDER is conta/102)",
  );

  // 'u' marks as read
  dispatchKey(getRows()[0], "u");
  await flush();
  assert.ok(
    calls.some(
      (c) =>
        c.cmd === "mail_act" &&
        c.args.kind === "read" &&
        c.args.message.entryId === "102",
    ),
    "u marks active row as read",
  );

  // 'o' opens the message
  dispatchKey(getRows()[0], "o");
  await flush();
  assert.ok(
    calls.some(
      (c) => c.cmd === "mail_open" && c.args.message.entryId === "102",
    ),
    "o opens active row",
  );

  // 'e' archives the active row and auto-advances cursor to the next row
  dispatchKey(getRows()[0], "e");
  await flush();
  assert.ok(
    calls.some(
      (c) =>
        c.cmd === "mail_act" &&
        c.args.kind === "archive" &&
        c.args.message.entryId === "102",
    ),
    "e archives active row",
  );
  assert.equal(getRows().length, 2, "archived row removed from list");
  assert.ok(
    getRows()[0].classList.contains("is-cursor"),
    "cursor auto-advanced to next row",
  );

  // Undo strip should mention Arquivo and trigger unarchive
  const undoBtn = host.querySelector(".mail-undo");
  assert.ok(undoBtn, "undo button rendered for archived message");
  assert.match(host.textContent, /movida para Arquivo/);
  undoBtn.fire("click");
  await flush();
  assert.ok(
    calls.some(
      (c) =>
        c.cmd === "mail_act" &&
        c.args.kind === "unarchive" &&
        c.args.message.entryId === "102",
    ),
    "undo on archived message calls unarchive",
  );
  assert.equal(getRows().length, 3, "message restored to list after unarchive");

  // Shortcuts must be ignored when focus is inside an <input>
  const beforeCount = calls.length;
  const fakeInput = document.createElement("input");
  host.querySelector(".mail-card")?.append(fakeInput);
  dispatchKey(fakeInput, "e");
  await flush();
  assert.equal(
    calls.length,
    beforeCount,
    "shortcuts ignored inside input elements",
  );

  host.remove();
});
