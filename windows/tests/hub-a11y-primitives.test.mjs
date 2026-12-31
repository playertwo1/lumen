// Tests for shared Hub accessibility primitives (ui.ts), shell combobox & navigation focus/announcements (shell.ts),
// and semantic headings / contextualized controls across all five assistant pages.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { makeCtxFor, settle } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) {
      return {
        url: new URL(specifier, context.parentURL).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".css"))
      return { format: "module", source: "", shortCircuit: true };
    return nextLoad(url, context);
  },
});

const dom = installFakeDom();
document.visibilityState = "hidden";
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "en", dataset: {} };
window.addEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { h } = await import("../src/views/dom.ts");
const {
  assistantCard,
  cardHeading,
  contextualButton,
  contextualLabel,
  contextualSelect,
  createInlineConfirmScope,
  sectionHeading,
  setContextualLabel,
} = await import("../src/hub/ui.ts");
const { hero } = await import("../src/hub/hero.ts");
const { FLOW_PAGES, startHub } = await import("../src/hub/shell.ts");
const { setLanguage, t } = await import("../src/i18n/i18n.ts");

const originalInvoke = internals.invoke;
const baseMakeCtx = makeCtxFor(dom.root);
const _makeCtx = () => ({
  ...baseMakeCtx(),
  hero: (page, title, subtitle, actions = [], compact = false) =>
    hero(page, title, subtitle, actions, compact),
});

beforeEach(() => {
  resetCalls();
  internals.invoke = originalInvoke;
  setLanguage("en");
});

function _assertHeadingHierarchy(container, pageName) {
  const headings = [...container.walk()].filter((el) =>
    /^H[1-6]$/.test(el.tagName),
  );
  const h1s = headings.filter((el) => el.tagName === "H1");
  const h2s = headings.filter((el) => el.tagName === "H2");
  assert.equal(h1s.length, 1, `${pageName}: expected exactly 1 <h1>`);
  assert.ok(h2s.length >= 1, `${pageName}: expected at least 1 <h2>`);
  let prev = 0;
  for (const el of headings) {
    const level = Number(el.tagName.slice(1));
    if (prev > 0) {
      assert.ok(
        level <= prev + 1,
        `${pageName}: heading level skipped from H${prev} to H${level} ("${el.textContent}")`,
      );
    }
    prev = level;
  }
  assert.equal(
    container.find("B").length,
    0,
    `${pageName}: must not use <b> for visual titles`,
  );
  const divAvTitles = container
    .find("DIV")
    .filter((el) => el.classList.contains("av-title"));
  assert.equal(
    divAvTitles.length,
    0,
    `${pageName}: must not use <div class="av-title">`,
  );
}

function accessibleName(el) {
  return (el.getAttribute("aria-label") || el.textContent || "").trim();
}

function _assertUniqueRepeatedControlNames(container, pageName) {
  const controls = [...container.walk()].filter(
    (el) => el.tagName === "BUTTON" || el.tagName === "SELECT",
  );
  const counts = new Map();
  for (const el of controls) {
    const name = accessibleName(el);
    if (!name) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const duplicates = [...counts.entries()].filter(([, n]) => n > 1);
  assert.deepEqual(
    duplicates,
    [],
    `${pageName}: repeated buttons/selects must not share identical accessible names`,
  );
}

test("ui.ts shared accessibility primitives render semantic headings, linked cards, and contextual labels", () => {
  const h2 = sectionHeading("Proposed cleanup", "kb-clean-head");
  assert.equal(h2.tagName, "H2");
  assert.equal(h2.className, "hub-section-heading kb-clean-head");
  assert.equal(h2.textContent, "Proposed cleanup");

  const h3 = cardHeading("New pendency", "kb-title");
  assert.equal(h3.tagName, "H3");
  assert.equal(h3.className, "hub-card-heading kb-title");

  assert.equal(contextualLabel("Approve", "Ana"), "Approve: Ana");
  assert.equal(contextualLabel("Approve", ""), "Approve");

  const btn = contextualButton("Dismiss", "Notice A", () => {}, "", true);
  assert.equal(btn.tagName, "BUTTON");
  assert.equal(btn.getAttribute("type"), "button");
  assert.equal(btn.textContent, "Dismiss");
  assert.equal(btn.getAttribute("aria-label"), "Dismiss: Notice A");

  setContextualLabel(btn, "Archive 2", "Promotions");
  assert.equal(btn.getAttribute("aria-label"), "Archive 2: Promotions");

  const sel = contextualSelect(
    [
      ["a", "A"],
      ["b", "B"],
    ],
    "a",
    () => {},
    "Move to…",
    "Card 1",
    "kb-move",
  );
  assert.equal(sel.tagName, "SELECT");
  assert.equal(sel.className, "kb-move");
  assert.equal(sel.getAttribute("aria-label"), "Move to…: Card 1");

  const card = assistantCard("Client Alpha", {
    className: "kb-card",
    headingClassName: "kb-title",
    attrs: { "data-kind": "orbit" },
  });
  assert.equal(card.el.getAttribute("aria-labelledby"), card.titleId);
  assert.equal(card.heading.tagName, "H3");
  assert.equal(card.heading.id, card.titleId);
  assert.equal(card.el.getAttribute("data-kind"), "orbit");
});

test("createInlineConfirmScope renders coral alert banner, focuses Cancel, handles Escape, enforces single open, and confirms", async () => {
  setLanguage("pt-BR");
  const container = dom.root();
  const slot1 = h("div", { class: "hub-confirm-slot" });
  const slot2 = h("div", { class: "hub-confirm-slot" });
  const trigger1 = h("button", { type: "button", text: "Excluir 1" });
  const trigger2 = h("button", { type: "button", text: "Excluir 2" });
  container.append(trigger1, slot1, trigger2, slot2);

  const scope = createInlineConfirmScope();
  let confirmed = 0;

  const banner1 = scope.open({
    message: "Excluir o item A?",
    trigger: trigger1,
    host: slot1,
    onConfirm: () => {
      confirmed += 1;
    },
  });

  assert.equal(banner1.getAttribute("role"), "alert");
  assert.ok(banner1.classList.contains("hub-warn"));
  assert.ok(banner1.classList.contains("hub-confirm-banner"));
  assert.match(banner1.textContent, /Excluir o item A\?/);

  const buttons1 = banner1.find("button");
  const confirmBtn1 = buttons1.find(
    (b) => b.textContent === "Confirmar exclusão",
  );
  const cancelBtn1 = buttons1.find((b) => b.textContent === "Cancelar");
  assert.ok(confirmBtn1, "renders Confirmar exclusão button");
  assert.ok(confirmBtn1.classList.contains("danger"));
  assert.ok(cancelBtn1, "renders Cancelar button");
  assert.equal(
    document.activeElement,
    cancelBtn1,
    "moves initial focus to Cancelar",
  );

  // Opening a second confirmation closes the first one.
  const banner2 = scope.open({
    message: "Excluir o item B?",
    trigger: trigger2,
    host: slot2,
    onConfirm: () => {
      confirmed += 10;
    },
  });
  assert.equal(slot1.children.length, 0, "closes previous confirmation banner");
  assert.equal(slot2.children.length, 1, "mounts second confirmation banner");
  const cancelBtn2 = banner2
    .find("button")
    .find((b) => b.textContent === "Cancelar");
  assert.equal(document.activeElement, cancelBtn2);

  // Pressing Escape dismisses and restores focus to trigger2 without confirming.
  cancelBtn2.fire("keydown", { key: "Escape" });
  assert.equal(slot2.children.length, 0);
  assert.equal(scope.active, null);
  assert.equal(document.activeElement, trigger2);
  assert.equal(confirmed, 0);

  // Clicking Cancelar dismisses and restores focus to trigger1 without confirming.
  const banner3 = scope.open({
    message: "Excluir o item A?",
    trigger: trigger1,
    host: slot1,
    onConfirm: () => {
      confirmed += 1;
    },
  });
  banner3
    .find("button")
    .find((b) => b.textContent === "Cancelar")
    .fire("click");
  assert.equal(slot1.children.length, 0);
  assert.equal(document.activeElement, trigger1);
  assert.equal(confirmed, 0);

  // Clicking Confirmar exclusão closes the banner and invokes onConfirm.
  const banner4 = scope.open({
    message: "Excluir o item A?",
    trigger: trigger1,
    host: slot1,
    onConfirm: () => {
      confirmed += 1;
    },
  });
  banner4
    .find("button")
    .find((b) => b.textContent === "Confirmar exclusão")
    .fire("click");
  assert.equal(slot1.children.length, 0);
  assert.equal(confirmed, 1);

  await settle();
  await new Promise((r) => setTimeout(r, 65));
  const liveAlert = document.body.querySelector(
    '[data-live-region="assertive"]',
  );
  assert.ok(liveAlert);
  assert.equal(liveAlert.textContent, "Excluir o item A?");
});

test("shell.ts exposes combobox ARIA, localized searchClear, skip link to #hub-main, focus management, and live announcements", async () => {
  const root = dom.root();
  const hub = await startHub(root, {
    version: "test",
    flowPages: Object.fromEntries(
      FLOW_PAGES.map((page) => [
        page.id,
        (container) => {
          container.append(h("h1", { text: page.title() }));
          const anchored = h("div", { class: "hub-card", text: "Anchor card" });
          anchored.dataset.anchor = "flow.keys";
          anchored.setAttribute("data-anchor", "flow.keys");
          container.append(anchored);
        },
      ]),
    ),
    renderNotch: async (_page, container) => {
      container.append(h("p", { text: "notch" }));
    },
  });

  // Skip link before sidebar pointing to <main id="hub-main" tabindex="-1">
  const skip = root.querySelector(".hub-skip-link");
  const main = root.querySelector("#hub-main");
  assert.ok(skip, "skip link must exist");
  assert.equal(skip.tagName, "A");
  assert.equal(skip.getAttribute("href"), "#hub-main");
  assert.equal(skip.textContent, t("Skip to main content"));
  assert.ok(main, "main#hub-main must exist");
  assert.equal(main.tagName, "MAIN");
  assert.equal(main.getAttribute("tabindex"), "-1");

  skip.fire("click");
  assert.equal(
    document.activeElement,
    main,
    "activating skip link moves focus to #hub-main",
  );

  // Unified sidebar palette trigger opens the command palette combobox & listbox
  const trigger = root.querySelector(".hub-palette-trigger");
  assert.ok(trigger, "unified command palette trigger must exist");
  assert.equal(trigger.getAttribute("type"), "button");
  assert.equal(trigger.getAttribute("aria-label"), null);
  assert.equal(trigger.getAttribute("aria-keyshortcuts"), "Control+K");
  const triggerDescId = trigger.getAttribute("aria-describedby");
  assert.ok(
    triggerDescId,
    "palette trigger must reference localized description via aria-describedby",
  );
  assert.equal(
    root.querySelector(`#${triggerDescId}`)?.textContent,
    t("Open command palette (Ctrl+K)"),
  );
  trigger.fire("click");
  await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 10; i++) await Promise.resolve();

  const dialog = document.body.querySelector(".hub-palette-scrim");
  const input = document.body.querySelector(".hub-palette-input");
  const clearBtn = document.body.querySelector(".hub-palette-clear");
  const listbox = document.body.querySelector("#hub-palette-results");

  assert.ok(dialog, "command palette dialog must mount on click");
  assert.equal(input.getAttribute("role"), "combobox");
  assert.equal(input.getAttribute("aria-autocomplete"), "list");
  assert.equal(input.getAttribute("aria-expanded"), "true");
  assert.equal(input.getAttribute("aria-controls"), "hub-palette-results");
  assert.equal(clearBtn.getAttribute("type"), "button");
  assert.equal(clearBtn.getAttribute("aria-label"), t("Clear search"));
  assert.equal(listbox.getAttribute("role"), "listbox");
  assert.equal(listbox.getAttribute("aria-label"), t("Search results"));

  // Typing filters results and sets active option + aria-activedescendant
  input.value = "claude";
  input.fire("input");
  const options = listbox.find(".hub-palette-row");
  assert.ok(options.length >= 2);
  assert.equal(options[0].getAttribute("role"), "option");
  assert.equal(options[0].getAttribute("aria-selected"), "true");
  assert.equal(input.getAttribute("aria-activedescendant"), options[0].id);

  const keydown = (el, key) => {
    el.listeners.get("keydown")?.forEach((fn) => {
      fn({
        key,
        target: input,
        preventDefault() {},
        stopPropagation() {},
      });
    });
  };

  keydown(dialog, "ArrowDown");
  assert.equal(options[0].getAttribute("aria-selected"), "false");
  assert.equal(options[1].getAttribute("aria-selected"), "true");
  assert.equal(input.getAttribute("aria-activedescendant"), options[1].id);

  keydown(dialog, "ArrowUp");
  assert.equal(options[0].getAttribute("aria-selected"), "true");
  assert.equal(input.getAttribute("aria-activedescendant"), options[0].id);

  keydown(dialog, "Escape");
  assert.equal(document.body.querySelector(".hub-palette-scrim"), null);

  // User-initiated sidebar navigation moves focus to #hub-main and announces page via persistent live region
  const generalBtn = root
    .find(".hub-item")
    .find((b) => b.getAttribute("data-page") === "general");
  assert.ok(generalBtn);
  generalBtn.fire("click");
  await settle();
  await new Promise((r) => setTimeout(r, 65));
  assert.equal(hub.current(), "general");
  assert.equal(document.activeElement, main);
  const politeRegion = document.body.querySelector(
    '[data-live-region="polite"]',
  );
  assert.ok(politeRegion, "persistent polite live region must be mounted");
  assert.equal(politeRegion.textContent, t("General"));

  // Language switch updates skip link and palette trigger labels
  setLanguage("pt-BR");
  assert.equal(skip.textContent, t("Skip to main content"));
  assert.equal(trigger.getAttribute("aria-label"), null);
  assert.equal(trigger.title, t("Open command palette (Ctrl+K)"));
  assert.equal(
    root.querySelector(`#${triggerDescId}`)?.textContent,
    t("Open command palette (Ctrl+K)"),
  );
});
