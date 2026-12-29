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
  assert.equal(hints.getAttribute("role"), "group");
  assert.match(hints.textContent, /d \(2x\) excluir/);
  assert.match(hints.textContent, /z desfazer/);

  const getRows = () => host.querySelectorAll(".mail-triage-row");
  assert.equal(getRows().length, 3);
  assert.equal(getRows()[0].getAttribute("tabindex"), "0");
  assert.equal(getRows()[1].getAttribute("tabindex"), "-1");
  assert.ok(
    !getRows()[0].classList.contains("is-cursor"),
    "cursor stays unset until a row receives focus, click, or j/k",
  );

  // Initial unread & flag DOM state on row 0
  assert.ok(getRows()[0].classList.contains("is-unread"));
  assert.equal(getRows()[0].getAttribute("data-unread"), "true");
  const unreadDot = getRows()[0].querySelector(".mail-triage-unread-dot");
  assert.ok(unreadDot);
  assert.equal(unreadDot.getAttribute("aria-label"), null);
  assert.equal(unreadDot.querySelector(".sr-only")?.textContent, "Não lida");
  assert.ok(!getRows()[0].classList.contains("is-flagged"));
  assert.equal(getRows()[0].getAttribute("data-flagged"), "false");
  assert.equal(getRows()[0].querySelector(".mail-triage-flag-badge"), null);

  // Action shortcuts on a row are ignored before cursor is activated
  const beforeFocusCalls = calls.length;
  dispatchKey(getRows()[0], "e");
  dispatchKey(getRows()[0], "d");
  await flush();
  assert.equal(
    calls.length,
    beforeFocusCalls,
    "action shortcuts do not fire while cursorKey is null",
  );

  // Focusing row 0 activates cursor
  getRows()[0].fire("focusin");
  assert.ok(getRows()[0].classList.contains("is-cursor"));

  // Navigate down with 'j'
  dispatchKey(getRows()[0], "j");
  assert.ok(getRows()[1].classList.contains("is-cursor"));
  assert.equal(getRows()[1].getAttribute("tabindex"), "0");
  assert.equal(getRows()[0].getAttribute("tabindex"), "-1");

  // Navigate up with 'k'
  dispatchKey(getRows()[1], "k");
  assert.ok(getRows()[0].classList.contains("is-cursor"));

  // 's' toggles flag and renders ★ indicator with .sr-only="Importante"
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
  assert.ok(getRows()[0].classList.contains("is-flagged"));
  assert.equal(getRows()[0].getAttribute("data-flagged"), "true");
  const flagBadge = getRows()[0].querySelector(".mail-triage-flag-badge");
  assert.ok(flagBadge, "flag badge rendered after flagging");
  assert.equal(flagBadge.getAttribute("aria-label"), null);
  assert.equal(
    flagBadge.querySelector('[aria-hidden="true"]')?.textContent,
    "★",
  );
  assert.equal(flagBadge.querySelector(".sr-only")?.textContent, "Importante");

  // 'u' marks as read and clears unread dot / classes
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
  assert.ok(!getRows()[0].classList.contains("is-unread"));
  assert.equal(getRows()[0].getAttribute("data-unread"), "false");
  assert.equal(getRows()[0].querySelector(".mail-triage-unread-dot"), null);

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

  // 'z' triggers undo for the archived message
  const undoBtn = host.querySelector(".mail-undo");
  assert.ok(undoBtn, "undo button rendered for archived message");
  assert.match(host.textContent, /movida para Arquivo/);
  dispatchKey(getRows()[0], "z");
  await flush();
  assert.ok(
    calls.some(
      (c) =>
        c.cmd === "mail_act" &&
        c.args.kind === "unarchive" &&
        c.args.message.entryId === "102",
    ),
    "z undo on archived message calls unarchive",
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

test("Triage shortcuts ignore header buttons, filter tiles, and group controls", async () => {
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
      makeClassified("201", "Mensagem A", "importante", "ler"),
      makeClassified("202", "Mensagem B", "conta", "ler"),
      makeClassified("203", "Oferta C", "promocao", "apagar"),
    ],
  };

  const host = document.createElement("div");
  document.body.append(host);
  await mailOverviewPage(host, makeCtx());
  await flush();

  // Activate row 0 first so cursorKey is non-null, then move focus to non-row controls
  const rows = host.querySelectorAll(".mail-triage-row");
  rows[0].fire("focusin");
  assert.ok(rows[0].classList.contains("is-cursor"));

  const triageCard = host.querySelector('[data-anchor="mail.autosort"]');
  const runBtn = triageCard
    .find("button")
    .find((b) => b.textContent === "Fazer triagem");
  const introMore = triageCard.querySelector(".mail-intro-more");
  const filterTile = triageCard.querySelector(".mail-filter-tile");
  const groupToggle = triageCard.querySelector(".mail-triage-group-toggle");
  assert.ok(runBtn && introMore && filterTile && groupToggle);

  const beforeCalls = calls.length;
  for (const target of [runBtn, introMore, filterTile, groupToggle]) {
    for (const key of ["e", "d", "#", "s", "r", "o", "u", "j", "k"]) {
      dispatchKey(target, key);
    }
  }
  await flush();

  assert.equal(
    calls.length,
    beforeCalls,
    "no mail action fires from header, filter, or group buttons",
  );
  assert.equal(
    host.querySelectorAll(".mail-triage-row").length,
    2,
    "all rows remain untouched",
  );
  assert.ok(
    !rows[0].classList.contains("is-delete-armed"),
    "delete is not armed from non-row buttons",
  );

  host.remove();
});

test("Two-step keyboard delete (d/#) arms, cancels on Escape or cursor move, confirms on second press, and supports z undo even when last row is removed", async () => {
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
      makeClassified("301", "Atualização de status", "importante", "ler"),
      makeClassified("302", "Newsletter promocional", "importante", "apagar"),
    ],
  };

  const host = document.createElement("div");
  document.body.append(host);
  await mailOverviewPage(host, makeCtx());
  await flush();

  const triageCard = host.querySelector('[data-anchor="mail.autosort"]');
  const getRows = () => host.querySelectorAll(".mail-triage-row");
  const row0 = getRows()[0];
  row0.fire("focusin");

  // First 'd' arms row 0 without deleting
  dispatchKey(row0, "d");
  await flush();
  assert.ok(
    !calls.some((c) => c.cmd === "mail_act" && c.args.kind === "delete"),
    "first d press must not delete immediately",
  );
  assert.ok(row0.classList.contains("is-delete-armed"));
  const delBtn0 = row0.querySelector(".hub-btn.danger");
  assert.equal(delBtn0.textContent, "Excluir?");
  assert.ok(delBtn0.classList.contains("is-armed"));
  const statusEl = triageCard.querySelector(".mail-status-line");
  assert.match(
    statusEl.textContent,
    /Pressione d novamente para excluir 'Atualização de status'/,
  );

  // Escape disarms row 0
  dispatchKey(row0, "Escape");
  assert.ok(!row0.classList.contains("is-delete-armed"));
  assert.equal(delBtn0.textContent, "Excluir");
  assert.ok(!delBtn0.classList.contains("is-armed"));

  // Arm row 0 again then move cursor with 'j' -> disarms row 0
  dispatchKey(row0, "d");
  assert.ok(row0.classList.contains("is-delete-armed"));
  dispatchKey(row0, "j");
  assert.ok(!row0.classList.contains("is-delete-armed"));
  assert.equal(delBtn0.textContent, "Excluir");

  // Row 1 (recommend: "apagar") arms with '#' -> label becomes "Apagar?", second '#' deletes
  const row1 = getRows()[1];
  assert.ok(row1.classList.contains("is-cursor"));
  dispatchKey(row1, "#");
  assert.ok(row1.classList.contains("is-delete-armed"));
  const delBtn1 = row1.querySelector(".hub-btn.danger");
  assert.equal(delBtn1.textContent, "Apagar?");
  dispatchKey(row1, "#");
  await flush();
  assert.ok(
    calls.some(
      (c) =>
        c.cmd === "mail_act" &&
        c.args.kind === "delete" &&
        c.args.message.entryId === "302",
    ),
    "second # press deletes the armed row",
  );
  assert.equal(getRows().length, 1);

  // Delete the last remaining row with d + d
  const lastRow = getRows()[0];
  dispatchKey(lastRow, "d");
  dispatchKey(lastRow, "d");
  await flush();
  assert.equal(getRows().length, 0, "last visible row removed");

  // 'z' from triageCard restores the last deleted row even with 0 visible rows
  dispatchKey(triageCard, "z");
  await flush();
  assert.ok(
    calls.some(
      (c) =>
        c.cmd === "mail_act" &&
        c.args.kind === "undelete" &&
        c.args.message.entryId === "301",
    ),
    "z calls undelete even when 0 rows remain",
  );
  assert.equal(getRows().length, 1, "deleted row restored via z");

  // Pressing 'z' again with no active undo strip does nothing
  const afterUndoCalls = calls.length;
  dispatchKey(triageCard, "z");
  await flush();
  assert.equal(
    calls.length,
    afterUndoCalls,
    "z is ignored when no undo strip is mounted",
  );

  host.remove();
});

test("Overflow menu read and flag actions update row DOM indicators", async () => {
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
      makeClassified("401", "Contrato revisado", "importante", "ler", {
        unread: true,
        flagged: false,
      }),
    ],
  };

  const host = document.createElement("div");
  document.body.append(host);
  await mailOverviewPage(host, makeCtx());
  await flush();

  const row = host.querySelector(".mail-triage-row");
  const menuBtn = row.querySelector(".mail-row-menu-btn");
  assert.ok(row.classList.contains("is-unread"));
  assert.ok(!row.classList.contains("is-flagged"));

  // Open menu and click "Marcar como lida"
  menuBtn.fire("click");
  const markReadItem = row
    .find("button")
    .find((b) => b.textContent === "Marcar como lida");
  assert.ok(markReadItem);
  markReadItem.fire("click");
  await flush();
  assert.ok(!row.classList.contains("is-unread"));
  assert.equal(row.getAttribute("data-unread"), "false");
  assert.equal(row.querySelector(".mail-triage-unread-dot"), null);

  // Open menu and click "Marcar como importante"
  menuBtn.fire("click");
  const flagItem = row
    .find("button")
    .find((b) => b.textContent === "Marcar como importante");
  assert.ok(flagItem);
  flagItem.fire("click");
  await flush();
  assert.ok(row.classList.contains("is-flagged"));
  assert.equal(row.getAttribute("data-flagged"), "true");
  const star = row.querySelector(".mail-triage-flag-badge");
  assert.ok(star);
  assert.equal(star.getAttribute("aria-label"), null);
  assert.equal(star.querySelector('[aria-hidden="true"]')?.textContent, "★");
  assert.equal(star.querySelector(".sr-only")?.textContent, "Importante");

  host.remove();
});

test("excluir por teclado: o desarme de 4 s avisa o cancelamento e tira a frase de 'Pressione'", async (t) => {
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
      makeClassified("401", "Atualização de status", "importante", "ler"),
    ],
  };

  const host = document.createElement("div");
  document.body.append(host);
  await mailOverviewPage(host, makeCtx());
  await flush();

  const triageCard = host.querySelector('[data-anchor="mail.autosort"]');
  const row0 = host.querySelectorAll(".mail-triage-row")[0];
  row0.fire("focusin");
  const statusEl = triageCard.querySelector(".mail-status-line");

  t.mock.timers.enable({ apis: ["setTimeout"] });
  dispatchKey(row0, "d");
  assert.ok(row0.classList.contains("is-delete-armed"));
  assert.match(statusEl.textContent, /Pressione d novamente/);

  t.mock.timers.tick(4000);
  assert.ok(!row0.classList.contains("is-delete-armed"));
  assert.doesNotMatch(statusEl.textContent, /Pressione d novamente/);
  assert.match(statusEl.textContent, /Exclusão cancelada\./);
  assert.ok(
    !calls.some((c) => c.cmd === "mail_act" && c.args.kind === "delete"),
    "o desarme por tempo não apaga nada",
  );
  t.mock.timers.reset();

  host.remove();
});
