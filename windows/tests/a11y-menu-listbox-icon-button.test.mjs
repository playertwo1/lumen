// Accessibility unit tests for shared wirePopupMenu, wireListbox, and iconButton
// helpers and their integration across launch.ts, views/mail.ts, hub/pages/mail.ts,
// and views/integrations.ts (WCAG 2.2 SC 2.1.1, SC 4.1.2).

import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { internals } from "./tauri.mjs";
import { flush } from "./helpers.mjs";

const { root } = installFakeDom();

const docListeners = new Map();
function listenerCount(type) {
  return docListeners.get(type)?.length ?? 0;
}
function fireDoc(type, init = {}) {
  const event = {
    type,
    target: init.target ?? document.body,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {},
    stopImmediatePropagation() {},
    ...init,
  };
  for (const fn of [...(docListeners.get(type) ?? [])]) fn(event);
  return event;
}

document.addEventListener = (type, fn) => {
  docListeners.set(type, [...(docListeners.get(type) ?? []), fn]);
};
document.removeEventListener = (type, fn) => {
  const list = docListeners.get(type);
  if (!list) return;
  docListeners.set(
    type,
    list.filter((f) => f !== fn),
  );
};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "visible";
window.addEventListener ??= () => {};
window.removeEventListener ??= () => {};

const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
};

const { h, iconButton, svg } = await import("../src/views/dom.ts");
const { wirePopupMenu, wireListbox } = await import("../src/views/a11y.ts");
const { buildLaunch } = await import("../src/views/launch.ts");
const { Launch } = await import("../src/core/launch.ts");
const { buildMailCard } = await import("../src/views/mail.ts");
const { MAIL_ID } = await import("../src/core/mail.ts");
const { State } = await import("../src/core/state.ts");
const { renderIntegrationCard } = await import("../src/views/integrations.ts");
const { mailOverviewPage } = await import("../src/hub/pages/mail.ts");
const { setLanguage, t, tl } = await import("../src/i18n/i18n.ts");

const originalInvoke = internals.invoke;

test("iconButton: sets type='button', aria-label, and updates live Msg values on language change", () => {
  setLanguage("pt-BR");
  const btn = iconButton(
    tl("More actions"),
    { class: "demo-icon", id: "demo-more" },
    svg("M0 0h24v24H0z", 12),
  );
  assert.equal(btn.tagName, "BUTTON");
  assert.equal(btn.getAttribute("type"), "button");
  assert.equal(btn.getAttribute("aria-label"), "Mais ações");
  assert.equal(btn.className, "demo-icon");
  assert.equal(btn.id, "demo-more");

  setLanguage("en");
  assert.equal(
    btn.getAttribute("aria-label"),
    "More actions",
    "Msg aria-label updates automatically when language changes",
  );

  const staticBtn = iconButton("Static label", { class: "plain" });
  assert.equal(staticBtn.getAttribute("type"), "button");
  assert.equal(staticBtn.getAttribute("aria-label"), "Static label");
  setLanguage("pt-BR");
});

test("wirePopupMenu: manages ARIA attributes, roving tabindex, keyboard navigation, dismissal, and listener cleanup", () => {
  const host = root();
  const trigger = h("button", { type: "button", text: "Actions" });
  const item1 = h("button", { type: "button", text: "First" });
  const disabled = h("button", {
    type: "button",
    disabled: true,
    text: "Disabled",
  });
  const item2 = h("button", { type: "button", text: "Second" });
  const item3 = h("button", { type: "button", text: "Third" });
  const menu = h("div", {}, item1, disabled, item2, item3);
  const outside = h("button", { type: "button", text: "Outside" });
  host.append(trigger, menu, outside);

  let openCalls = 0;
  let closeCalls = 0;
  const handle = wirePopupMenu({
    trigger,
    menu,
    id: "test-popup-menu",
    label: "Test actions",
    onOpen: () => openCalls++,
    onClose: () => closeCalls++,
  });

  assert.equal(menu.id, "test-popup-menu");
  assert.equal(menu.getAttribute("role"), "menu");
  assert.equal(menu.getAttribute("aria-label"), "Test actions");
  assert.equal(trigger.getAttribute("aria-haspopup"), "menu");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(trigger.getAttribute("aria-controls"), "test-popup-menu");
  assert.equal(item1.getAttribute("role"), "menuitem");
  assert.equal(item2.getAttribute("role"), "menuitem");
  assert.equal(disabled.getAttribute("role"), "menuitem");
  assert.equal(disabled.getAttribute("tabindex"), "-1");
  assert.equal(listenerCount("pointerdown"), 0);
  assert.equal(listenerCount("keydown"), 0);

  // Open via trigger click
  trigger.fire("click");
  assert.equal(handle.isOpen(), true);
  assert.equal(openCalls, 1);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.equal(document.activeElement, item1);
  assert.equal(item1.getAttribute("tabindex"), "0");
  assert.equal(item2.getAttribute("tabindex"), "-1");
  assert.equal(listenerCount("pointerdown"), 1);
  assert.equal(listenerCount("keydown"), 1);

  // ArrowDown skips disabled item and moves to item2
  item1.fire("keydown", { key: "ArrowDown" });
  assert.equal(document.activeElement, item2);
  assert.equal(item2.getAttribute("tabindex"), "0");
  assert.equal(item1.getAttribute("tabindex"), "-1");

  // End moves to last item; ArrowDown wraps to first
  item2.fire("keydown", { key: "End" });
  assert.equal(document.activeElement, item3);
  item3.fire("keydown", { key: "ArrowDown" });
  assert.equal(document.activeElement, item1);

  // ArrowUp wraps from first to last; Home moves to first
  item1.fire("keydown", { key: "ArrowUp" });
  assert.equal(document.activeElement, item3);
  item3.fire("keydown", { key: "Home" });
  assert.equal(document.activeElement, item1);

  // Escape closes and restores focus to trigger
  const escEv = item1.fire("keydown", { key: "Escape" });
  assert.equal(escEv.defaultPrevented, true);
  assert.equal(handle.isOpen(), false);
  assert.equal(closeCalls, 1);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement, trigger);
  assert.equal(listenerCount("pointerdown"), 0);
  assert.equal(listenerCount("keydown"), 0);

  // Tab closes without preventing default
  trigger.fire("click");
  assert.equal(handle.isOpen(), true);
  const tabEv = item1.fire("keydown", { key: "Tab" });
  assert.equal(tabEv.defaultPrevented, false);
  assert.equal(handle.isOpen(), false);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(listenerCount("pointerdown"), 0);

  // Outside pointerdown closes; inside pointerdown does not
  trigger.fire("click");
  fireDoc("pointerdown", { target: item2 });
  assert.equal(handle.isOpen(), true);
  fireDoc("pointerdown", { target: outside });
  assert.equal(handle.isOpen(), false);
  assert.equal(listenerCount("pointerdown"), 0);

  handle.destroy();
});

test("wireListbox: supports multi-trigger aria-controls, selected initial focus, arrow/Home/End, Escape, and Tab", () => {
  const host = root();
  const trigA = h("button", { type: "button", text: "A" });
  const trigB = h("button", { type: "button", text: "B" });
  const opt1 = h("button", { type: "button", text: "One" });
  const opt2 = h("button", {
    type: "button",
    "aria-selected": "true",
    text: "Two",
  });
  const opt3 = h("button", { type: "button", text: "Three" });
  const listbox = h("div", {}, opt1, opt2, opt3);
  host.append(trigA, trigB, listbox);

  let closedCount = 0;
  const handle = wireListbox({
    listbox,
    triggers: [trigA, trigB],
    id: "test-listbox",
    label: "Mode A",
    onClose: () => closedCount++,
  });

  assert.equal(listbox.id, "test-listbox");
  assert.equal(listbox.getAttribute("role"), "listbox");
  assert.equal(listbox.getAttribute("aria-label"), "Mode A");
  for (const tr of [trigA, trigB]) {
    assert.equal(tr.getAttribute("aria-haspopup"), "listbox");
    assert.equal(tr.getAttribute("aria-expanded"), "false");
    assert.equal(tr.getAttribute("aria-controls"), "test-listbox");
  }

  // Open from trigA: focuses selected option (opt2)
  handle.open({ trigger: trigA, label: "Mode A" });
  assert.equal(trigA.getAttribute("aria-expanded"), "true");
  assert.equal(trigB.getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement, opt2);
  assert.equal(opt1.getAttribute("role"), "option");
  assert.equal(opt1.getAttribute("aria-selected"), "false");
  assert.equal(opt2.getAttribute("aria-selected"), "true");
  assert.equal(opt2.getAttribute("tabindex"), "0");
  assert.equal(opt1.getAttribute("tabindex"), "-1");

  // ArrowDown -> opt3 -> wraps to opt1
  opt2.fire("keydown", { key: "ArrowDown" });
  assert.equal(document.activeElement, opt3);
  opt3.fire("keydown", { key: "ArrowDown" });
  assert.equal(document.activeElement, opt1);
  // ArrowUp wraps to opt3
  opt1.fire("keydown", { key: "ArrowUp" });
  assert.equal(document.activeElement, opt3);
  // Home -> opt1, End -> opt3
  opt3.fire("keydown", { key: "Home" });
  assert.equal(document.activeElement, opt1);
  opt1.fire("keydown", { key: "End" });
  assert.equal(document.activeElement, opt3);

  // Switch trigger to trigB with new mode label
  handle.open({ trigger: trigB, label: "Mode B" });
  assert.equal(listbox.getAttribute("aria-label"), "Mode B");
  assert.equal(trigA.getAttribute("aria-expanded"), "false");
  assert.equal(trigB.getAttribute("aria-expanded"), "true");

  // Escape closes and restores focus to trigB
  opt2.fire("keydown", { key: "Escape" });
  assert.equal(handle.isOpen(), false);
  assert.equal(closedCount, 1);
  assert.equal(trigB.getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement, trigB);
  assert.equal(listenerCount("keydown"), 0);

  // Tab closes without preventing default
  handle.open({ trigger: trigA });
  const tabEv = opt2.fire("keydown", { key: "Tab" });
  assert.equal(tabEv.defaultPrevented, false);
  assert.equal(handle.isOpen(), false);
  assert.equal(trigA.getAttribute("aria-expanded"), "false");
  assert.equal(listenerCount("keydown"), 0);

  handle.destroy();
});

test("launch.ts: wires aria-controls, mode aria-label, option roles in both modes, and keyboard navigation", async (tc) => {
  setLanguage("pt-BR");
  tc.after(() => {
    internals.invoke = originalInvoke;
    storage.clear();
  });
  internals.invoke = async (cmd) => {
    if (cmd === "launch_agents") {
      return ["claude", "codex", "antigravity"].map((agent) => ({
        agent,
        available: true,
      }));
    }
    return undefined;
  };
  Launch.agent = "codex";
  Launch.projects = ["/srv/alpha", "/srv/beta"];
  Launch.folder = "/srv/beta";

  const view = buildLaunch({
    blip() {},
    keyboard() {},
    holdOpen() {},
    launched() {},
  });
  await flush();

  const agentBtn = view.el.querySelector(".launch-agent");
  const recentBtn = view.el.querySelector(".launch-recent");
  const menu = view.el.querySelector(".launch-menu");

  assert.ok(menu.id, "launch menu has a stable id");
  assert.equal(menu.getAttribute("role"), "listbox");
  assert.ok(menu.getAttribute("aria-label"), "launch menu has an aria-label");
  assert.equal(agentBtn.getAttribute("aria-controls"), menu.id);
  assert.equal(recentBtn.getAttribute("aria-controls"), menu.id);
  assert.equal(agentBtn.getAttribute("aria-haspopup"), "listbox");
  assert.equal(recentBtn.getAttribute("aria-haspopup"), "listbox");

  // Agents mode
  agentBtn.fire("click");
  assert.equal(agentBtn.getAttribute("aria-expanded"), "true");
  assert.equal(recentBtn.getAttribute("aria-expanded"), "false");
  assert.equal(menu.getAttribute("aria-label"), t("Select an agent"));
  const agentOpts = menu.find("button");
  assert.equal(agentOpts.length, 3);
  for (const opt of agentOpts) {
    assert.equal(opt.getAttribute("role"), "option");
    assert.ok(
      opt.getAttribute("aria-selected") === "true" ||
        opt.getAttribute("aria-selected") === "false",
    );
  }
  assert.equal(
    document.activeElement,
    agentOpts[1],
    "selected agent (codex) receives initial focus",
  );
  agentOpts[1].fire("keydown", { key: "ArrowDown" });
  assert.equal(document.activeElement, agentOpts[2]);
  agentOpts[2].fire("keydown", { key: "Home" });
  assert.equal(document.activeElement, agentOpts[0]);
  agentOpts[0].fire("keydown", { key: "End" });
  assert.equal(document.activeElement, agentOpts[2]);
  agentOpts[2].fire("keydown", { key: "Escape" });
  assert.equal(agentBtn.getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement, agentBtn);

  // Projects mode
  recentBtn.fire("click");
  assert.equal(recentBtn.getAttribute("aria-expanded"), "true");
  assert.equal(agentBtn.getAttribute("aria-expanded"), "false");
  assert.equal(menu.getAttribute("aria-label"), "Projetos recentes");
  const projOpts = menu.find("button");
  assert.equal(
    projOpts.length,
    3,
    "2 recent projects plus Choose a folder… option",
  );
  for (const opt of projOpts) {
    assert.equal(opt.getAttribute("role"), "option");
    assert.ok(
      opt.getAttribute("aria-selected") === "true" ||
        opt.getAttribute("aria-selected") === "false",
    );
  }
  assert.equal(projOpts[1].getAttribute("aria-selected"), "true");
  assert.equal(projOpts[2].getAttribute("aria-selected"), "false");
  assert.equal(
    document.activeElement,
    projOpts[1],
    "selected project receives initial focus",
  );

  // ArrowUp -> projOpts[0], Tab dismisses cleanly
  projOpts[1].fire("keydown", { key: "ArrowUp" });
  assert.equal(document.activeElement, projOpts[0]);
  projOpts[0].fire("keydown", { key: "Tab" });
  assert.equal(recentBtn.getAttribute("aria-expanded"), "false");
  assert.equal(listenerCount("keydown"), 0);
});

test("views/mail.ts: #mail-detail-more has localized name, full popup menu keyboard support, and cleans up listeners", async (tc) => {
  setLanguage("pt-BR");
  const prevMail = State.integrations[MAIL_ID];
  tc.after(() => {
    internals.invoke = originalInvoke;
    State.integrations[MAIL_ID] = prevMail;
    setLanguage("pt-BR");
  });

  const sampleMsg = {
    entryId: "m-1",
    storeId: "outlook",
    account: "me@example.com",
    senderName: "Alice",
    address: "alice@example.com",
    subject: "Quarterly update",
    date: Date.now() / 1000,
    unread: true,
    flagged: false,
    local: "",
  };
  State.integrations[MAIL_ID] = {
    loaded: true,
    data: {
      running: true,
      windows: true,
      backend: "outlook",
      mode: "control",
      unread: 1,
      messages: [sampleMsg],
      shown: 12,
      maxShown: 60,
      error: null,
    },
  };
  internals.invoke = async (cmd) => {
    if (cmd === "mail_detail") return { text: "Hello from Outlook" };
    return undefined;
  };

  const card = buildMailCard({ keyboard() {} });
  card.sync();
  const row = card.el.querySelector(".mail-row");
  row.fire("click");
  await flush();

  const moreBtn = card.el.querySelector("#mail-detail-more");
  const moreMenu = card.el.querySelector("#mail-detail-more-menu");
  assert.ok(moreBtn, "#mail-detail-more is rendered for Outlook messages");
  assert.equal(moreBtn.getAttribute("type"), "button");
  assert.equal(moreBtn.getAttribute("aria-label"), "Mais ações");
  assert.equal(moreBtn.getAttribute("aria-haspopup"), "menu");
  assert.equal(moreBtn.getAttribute("aria-expanded"), "false");
  assert.equal(moreBtn.getAttribute("aria-controls"), "mail-detail-more-menu");
  assert.equal(moreMenu.getAttribute("role"), "menu");

  // Language change updates live aria-label
  setLanguage("en");
  assert.equal(moreBtn.getAttribute("aria-label"), "More actions");
  setLanguage("pt-BR");

  // Open menu and verify keyboard navigation
  moreBtn.fire("click");
  const vip = card.el.querySelector("#mail-detail-vip");
  const ignore = card.el.querySelector("#mail-detail-ignore");
  assert.equal(moreBtn.getAttribute("aria-expanded"), "true");
  assert.equal(vip.getAttribute("role"), "menuitem");
  assert.equal(ignore.getAttribute("role"), "menuitem");
  assert.equal(document.activeElement, vip);
  assert.equal(listenerCount("pointerdown"), 1);
  assert.equal(listenerCount("keydown"), 1);

  vip.fire("keydown", { key: "ArrowDown" });
  assert.equal(document.activeElement, ignore);
  ignore.fire("keydown", { key: "ArrowDown" });
  assert.equal(document.activeElement, vip);
  vip.fire("keydown", { key: "End" });
  assert.equal(document.activeElement, ignore);
  ignore.fire("keydown", { key: "Home" });
  assert.equal(document.activeElement, vip);

  // Trigger detail re-render while menu is open: listeners must not accumulate
  State.integrations[MAIL_ID].data.messages[0] = {
    ...sampleMsg,
    flagged: true,
  };
  card.sync();
  assert.equal(
    listenerCount("pointerdown"),
    1,
    "no leaked pointerdown listeners after drawDetail rebuild",
  );
  assert.equal(
    listenerCount("keydown"),
    1,
    "no leaked keydown listeners after drawDetail rebuild",
  );

  // Escape closes and restores focus to #mail-detail-more
  const newVip = card.el.querySelector("#mail-detail-vip");
  const newMoreBtn = card.el.querySelector("#mail-detail-more");
  newVip.fire("keydown", { key: "Escape" });
  assert.equal(newMoreBtn.getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement, newMoreBtn);
  assert.equal(listenerCount("pointerdown"), 0);
  assert.equal(listenerCount("keydown"), 0);

  // Reopen then close detail view: listeners cleaned up
  newMoreBtn.fire("click");
  assert.equal(listenerCount("pointerdown"), 1);
  card.el.querySelector("#mail-detail-back").fire("click");
  assert.equal(listenerCount("pointerdown"), 0);
  assert.equal(listenerCount("keydown"), 0);
});

test("hub/pages/mail.ts: row menu has unique id, aria-controls, arrow/Home/End/Tab handling, single-open coordination, and no listener leaks", async (tc) => {
  setLanguage("pt-BR");
  tc.after(() => {
    internals.invoke = originalInvoke;
  });

  const msg = (id, subject) => ({
    entryId: id,
    storeId: "mailcraft",
    account: "",
    senderName: "Remetente",
    address: `${id}@exemplo.test`,
    subject,
    date: 0,
    unread: true,
    flagged: false,
    local: "",
  });

  internals.invoke = async (cmd) => {
    if (cmd === "mail_triage") {
      return {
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
          {
            message: msg("1", "Primeira conta"),
            category: "conta",
            recommend: "manter",
            reason: "Fatura",
          },
          {
            message: msg("2", "Segunda conta"),
            category: "conta",
            recommend: "manter",
            reason: "Fatura",
          },
        ],
      };
    }
    if (cmd === "mail_config_get") {
      return {
        backend: "mailcraft",
        mode: "control",
        host: "127.0.0.1",
        port: 7991,
        mcpCommand: "",
      };
    }
    return undefined;
  };

  const page = root();
  await mailOverviewPage(page, {
    go() {},
    hero: () => h("div"),
    toast() {},
    retitle() {},
    onLeave() {},
  });
  await flush();

  const triggers = page.find(".mail-row-menu-btn");
  assert.equal(triggers.length, 2);
  const id1 = triggers[0].getAttribute("aria-controls");
  const id2 = triggers[1].getAttribute("aria-controls");
  assert.ok(id1 && id2 && id1 !== id2, "each row menu has a unique id");
  assert.equal(triggers[0].getAttribute("aria-haspopup"), "menu");
  assert.equal(triggers[0].getAttribute("aria-expanded"), "false");

  // Open row 1 menu
  triggers[0].fire("click");
  const menu1 = page.querySelector(`#${id1}`);
  assert.ok(menu1, "row 1 menu is attached with matching id");
  assert.equal(triggers[0].getAttribute("aria-expanded"), "true");
  const items1 = menu1.find(".mail-row-menu-item");
  assert.ok(items1.length >= 2);
  assert.equal(document.activeElement, items1[0]);
  assert.equal(listenerCount("pointerdown"), 1);
  assert.equal(listenerCount("keydown"), 1);

  // ArrowDown / End / Home / ArrowUp navigation
  items1[0].fire("keydown", { key: "ArrowDown" });
  assert.equal(document.activeElement, items1[1]);
  items1[1].fire("keydown", { key: "End" });
  assert.equal(document.activeElement, items1.at(-1));
  items1.at(-1).fire("keydown", { key: "ArrowDown" });
  assert.equal(document.activeElement, items1[0]);
  items1[0].fire("keydown", { key: "ArrowUp" });
  assert.equal(document.activeElement, items1.at(-1));
  items1.at(-1).fire("keydown", { key: "Home" });
  assert.equal(document.activeElement, items1[0]);

  // Opening row 2 closes row 1 (single-open-menu coordination)
  triggers[1].fire("click");
  assert.equal(triggers[0].getAttribute("aria-expanded"), "false");
  assert.equal(triggers[1].getAttribute("aria-expanded"), "true");
  assert.equal(page.querySelector(`#${id1}`), null);
  const menu2 = page.querySelector(`#${id2}`);
  assert.ok(menu2);
  assert.equal(listenerCount("pointerdown"), 1);
  assert.equal(listenerCount("keydown"), 1);

  // Tab dismisses row 2 menu cleanly
  const items2 = menu2.find(".mail-row-menu-item");
  items2[0].fire("keydown", { key: "Tab" });
  assert.equal(triggers[1].getAttribute("aria-expanded"), "false");
  assert.equal(page.querySelector(`#${id2}`), null);
  assert.equal(listenerCount("pointerdown"), 0);
  assert.equal(listenerCount("keydown"), 0);

  // Escape closes and restores focus to trigger
  triggers[1].fire("click");
  const items2Again = page.querySelector(`#${id2}`).find(".mail-row-menu-item");
  items2Again[0].fire("keydown", { key: "Escape" });
  assert.equal(triggers[1].getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement, triggers[1]);
  assert.equal(listenerCount("pointerdown"), 0);
  assert.equal(listenerCount("keydown"), 0);
});

test("views/integrations.ts: vercelDetail and n8nDetail .int-back buttons have localized Back accessible name", (tc) => {
  setLanguage("pt-BR");
  const prevVercel = State.integrations.integration_vercel;
  tc.after(() => {
    State.integrations.integration_vercel = prevVercel;
  });

  State.integrations.integration_vercel = {
    loaded: true,
    data: {
      deployments: [
        {
          projectName: "lumen-web",
          state: "READY",
          url: "lumen.example.com",
          created: Date.now(),
        },
      ],
    },
  };

  let vercelClosed = 0;
  const vercelCard = renderIntegrationCard(
    {
      id: "integration_vercel",
      name: "Vercel",
      color: "#FFFFFF",
      state: "idle",
      stepIndex: 0,
      steps: [],
      source: "integration",
      isIntegration: true,
    },
    {
      detailOpen: true,
      openDetail() {},
      closeDetail() {
        vercelClosed++;
      },
      openSettings() {},
    },
  );
  const vercelBack = vercelCard.querySelector(".int-back");
  assert.ok(vercelBack, "vercelDetail renders .int-back");
  assert.equal(vercelBack.getAttribute("type"), "button");
  assert.equal(vercelBack.getAttribute("aria-label"), t("Back"));
  vercelBack.fire("click");
  assert.equal(vercelClosed, 1);

  let n8nClosed = 0;
  const n8nCard = renderIntegrationCard(
    {
      id: "integration_n8n",
      name: "n8n",
      color: "#EA4B71",
      state: "finished",
      stepIndex: 0,
      steps: ["Daily sync", "All 12 items synced."],
      source: "integration",
      isIntegration: true,
    },
    {
      detailOpen: true,
      openDetail() {},
      closeDetail() {
        n8nClosed++;
      },
      openSettings() {},
    },
  );
  const n8nBack = n8nCard.querySelector(".int-back");
  assert.ok(n8nBack, "n8nDetail renders .int-back");
  assert.equal(n8nBack.getAttribute("type"), "button");
  assert.equal(n8nBack.getAttribute("aria-label"), t("Back"));
  n8nBack.fire("click");
  assert.equal(n8nClosed, 1);
});
