// Unit tests for shared Hub card builders (confirmSwitchCard and allowListCard).

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

const { setLanguage } = await import("../src/i18n/i18n.ts");
const { allowListCard, confirmSelectRow, confirmSwitchCard } = await import(
  "../src/hub/ui.ts"
);

beforeEach(() => {
  setLanguage("en");
});

test("confirmSwitchCard asks for confirmation before turning on and supports confirm and cancel", () => {
  let asked = 0;
  let confirmed = 0;
  let canceled = 0;
  let turnedOff = 0;

  const offCard = confirmSwitchCard({
    title: "Can control this PC",
    detail: "Master switch.",
    confirmText: "Turn on master switch?",
    on: false,
    asking: false,
    onAsk: () => {
      asked += 1;
    },
    onConfirm: () => {
      confirmed += 1;
    },
    onCancel: () => {
      canceled += 1;
    },
    onTurnOff: () => {
      turnedOff += 1;
    },
  });

  assert.equal(offCard.className, "hub-card");
  const sw = offCard.querySelector('[role="switch"]');
  assert.ok(sw, "renders switch control when not asking");
  assert.equal(sw.getAttribute("aria-checked"), "false");
  assert.ok(sw.getAttribute("aria-labelledby"), "switch is labeled by title");
  assert.ok(
    sw.getAttribute("aria-describedby"),
    "switch is described by detail",
  );

  sw.fire("click");
  assert.equal(asked, 1, "turning on requests confirmation");
  assert.equal(confirmed, 0, "turning on does not confirm directly");
  assert.equal(turnedOff, 0);

  const askCard = confirmSwitchCard({
    title: "Can control this PC",
    detail: "Master switch.",
    confirmText: "Turn on master switch?",
    on: false,
    asking: true,
    onAsk: () => {
      asked += 1;
    },
    onConfirm: () => {
      confirmed += 1;
    },
    onCancel: () => {
      canceled += 1;
    },
    onTurnOff: () => {
      turnedOff += 1;
    },
  });

  assert.equal(askCard.querySelector('[role="switch"]'), null);
  assert.equal(
    askCard.find(".hub-note")[0].textContent,
    "Turn on master switch?",
  );
  const actions = askCard.find(".av-actions")[0];
  assert.ok(actions, "renders av-actions container");
  const buttons = actions.find("button");
  assert.deepEqual(
    buttons.map((b) => b.textContent),
    ["Yes, turn on", "Cancel"],
  );
  assert.ok(buttons[0].classList.contains("primary"));
  assert.ok(buttons[0].classList.contains("small"));
  assert.ok(buttons[1].classList.contains("small"));

  buttons[0].fire("click");
  assert.equal(confirmed, 1, "clicking Yes, turn on calls onConfirm");

  buttons[1].fire("click");
  assert.equal(canceled, 1, "clicking Cancel calls onCancel");
});

test("confirmSwitchCard turns off directly without confirmation when already on", () => {
  let asked = 0;
  let turnedOff = 0;

  const onCard = confirmSwitchCard({
    title: "Can browse the web",
    detail: "Master switch.",
    confirmText: "Turn on?",
    on: true,
    asking: true,
    onAsk: () => {
      asked += 1;
    },
    onConfirm: () => {},
    onCancel: () => {},
    onTurnOff: () => {
      turnedOff += 1;
    },
  });

  const sw = onCard.querySelector('[role="switch"]');
  assert.ok(sw, "renders switch when on even if asking is stale");
  assert.equal(sw.getAttribute("aria-checked"), "true");

  sw.fire("click");
  assert.equal(turnedOff, 1, "turning off calls onTurnOff directly");
  assert.equal(asked, 0);
});

test("allowListCard renders empty state, input with Enter and Add, and footer", () => {
  let typed = "Notepad";
  let adds = 0;

  const el = allowListCard({
    title: "Authorized apps",
    intro: "Intro copy.",
    emptyText: "No app authorized yet.",
    items: [],
    placeholder: "App name",
    value: typed,
    onInput: (v) => {
      typed = v;
    },
    onAdd: () => {
      adds += 1;
    },
    onRemove: () => {},
    footer: "Footer copy.",
  });

  assert.equal(el.className, "hub-card");
  assert.equal(el.find(".av-title")[0].textContent, "Authorized apps");
  assert.deepEqual(
    el.find(".hub-note").map((n) => n.textContent),
    ["Intro copy.", "No app authorized yet.", "Footer copy."],
  );
  assert.equal(el.find(".hub-row").length, 0);

  const input = el.find(".hub-input")[0];
  assert.ok(input);
  assert.equal(input.getAttribute("type"), "text");
  assert.equal(input.getAttribute("placeholder"), "App name");
  assert.equal(input.getAttribute("aria-label"), "App name");
  assert.equal(input.getAttribute("value"), "Notepad");

  input.value = "Calc";
  input.fire("input");
  assert.equal(typed, "Calc", "input event updates caller state");

  input.fire("keydown", { key: "Escape" });
  assert.equal(adds, 0, "non-Enter keydown does not submit");

  input.fire("keydown", { key: "Enter" });
  assert.equal(adds, 1, "Enter keydown submits");

  const addBtn = el.find(".av-actions")[0].find("button")[0];
  assert.equal(addBtn.textContent, "Add");
  assert.ok(addBtn.classList.contains("primary"));
  assert.ok(addBtn.classList.contains("small"));
  addBtn.fire("click");
  assert.equal(adds, 2, "clicking Add submits");
});

test("allowListCard renders items as textContent only and wires Remove buttons", () => {
  const removed = [];
  const malicious = '<img src=x onerror="alert(1)">';

  const el = allowListCard({
    title: "Allowed domains",
    intro: "Intro copy.",
    emptyText: "No domain allowed yet.",
    items: ["example.com", malicious],
    placeholder: "Domain",
    value: "",
    onInput: () => {},
    onAdd: () => {},
    onRemove: (item) => {
      removed.push(item);
    },
    footer: "Footer copy.",
  });

  assert.deepEqual(
    el.find(".hub-note").map((n) => n.textContent),
    ["Intro copy.", "Footer copy."],
    "empty state note is omitted when items exist",
  );

  const rows = el.find(".hub-row");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].find(".title")[0].textContent, "example.com");
  assert.equal(rows[1].find(".title")[0].textContent, malicious);
  assert.equal(
    rows[1].find("img").length,
    0,
    "HTML-like item text is never parsed as markup",
  );

  const removeButtons = rows.map((r) => r.find("button")[0]);
  assert.deepEqual(
    removeButtons.map((b) => b.textContent),
    ["Remove", "Remove"],
  );
  assert.ok(removeButtons[0].classList.contains("danger"));
  assert.ok(removeButtons[0].classList.contains("small"));

  removeButtons[1].fire("click");
  removeButtons[0].fire("click");
  assert.deepEqual(removed, [malicious, "example.com"]);
});

test("confirmSelectRow renders labeled select and adjacent confirmation group with Escape and contextual buttons", () => {
  let changed = "";
  let confirmed = 0;
  let canceled = 0;

  const inactive = confirmSelectRow({
    title: "Which apps",
    detail: "Choose allowed apps.",
    options: [
      ["lista", "Only the ones on the list"],
      ["todos", "All apps"],
    ],
    value: "lista",
    onChange: (v) => {
      changed = v;
    },
    focusKey: "test-select",
    confirming: false,
    confirmText: null,
    dedupeKey: "test-select-dedupe",
    onConfirm: () => {
      confirmed += 1;
    },
    onCancel: () => {
      canceled += 1;
    },
  });

  assert.equal(inactive.length, 1, "inactive state renders only the row");
  const sel = inactive[0].querySelector('[data-focus-key="test-select"]');
  assert.ok(sel, "select carries stable data-focus-key");
  assert.equal(sel.tagName, "SELECT");
  assert.ok(sel.getAttribute("aria-labelledby"), "select is labeled by row");
  assert.ok(sel.getAttribute("aria-describedby"), "select is described by row");
  sel.value = "todos";
  sel.fire("change");
  assert.equal(changed, "todos");

  const active = confirmSelectRow({
    title: "Which apps",
    detail: "Choose allowed apps.",
    options: [
      ["lista", "Only the ones on the list"],
      ["todos", "All apps"],
    ],
    value: "lista",
    onChange: () => {},
    focusKey: "test-select",
    confirming: true,
    confirmText: "Allow all apps?",
    dedupeKey: "test-select-dedupe",
    onConfirm: () => {
      confirmed += 1;
    },
    onCancel: () => {
      canceled += 1;
    },
  });

  assert.equal(active.length, 2, "active state renders row + adjacent group");
  const group = active[1];
  assert.equal(group.getAttribute("role"), "group");
  const alertEl = group.querySelector('[role="alert"]');
  assert.ok(alertEl, "group contains role='alert' banner");
  assert.equal(alertEl.textContent, "Allow all apps?");
  assert.ok(alertEl.id, "alert banner has an ID for aria-labelledby");
  assert.equal(group.getAttribute("aria-labelledby"), alertEl.id);

  const confirmBtn = group.querySelector(
    '[data-focus-key="test-select-confirm"]',
  );
  const cancelBtn = group.querySelector(
    '[data-focus-key="test-select-cancel"]',
  );
  assert.ok(confirmBtn && cancelBtn);
  assert.equal(cancelBtn.getAttribute("data-confirm-cancel"), "true");
  assert.equal(confirmBtn.textContent, "Yes, allow");
  assert.equal(confirmBtn.getAttribute("aria-label"), "Yes, allow: Which apps");
  assert.equal(cancelBtn.textContent, "Cancel");
  assert.equal(cancelBtn.getAttribute("aria-label"), "Cancel: Which apps");

  confirmBtn.fire("click");
  assert.equal(confirmed, 1);

  cancelBtn.fire("click");
  assert.equal(canceled, 1);

  const esc = cancelBtn.fire("keydown", { key: "Escape" });
  assert.equal(esc.defaultPrevented, true);
  assert.equal(canceled, 2, "Escape inside group calls onCancel");
});
