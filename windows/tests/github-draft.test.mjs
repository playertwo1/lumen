import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WINDOWS_DIR = resolve(__dirname, "..");

let keyListeners = [];
let keyListenerEntries = [];
let docKeyListeners = [];

function setupDom() {
  installFakeDom();
  keyListeners = [];
  keyListenerEntries = [];
  docKeyListeners = [];
  globalThis.window.addEventListener = (type, fn, opts) => {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    if (type === "keydown") {
      keyListeners.push(fn);
      keyListenerEntries.push({ fn, capture });
    }
  };
  globalThis.window.removeEventListener = (type, fn) => {
    if (type === "keydown") {
      keyListeners = keyListeners.filter((listener) => listener !== fn);
      keyListenerEntries = keyListenerEntries.filter(
        (entry) => entry.fn !== fn,
      );
    }
  };
  globalThis.document.addEventListener = (type, fn, opts) => {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    if (type === "keydown") {
      docKeyListeners.push({ fn, capture });
      if (!capture) keyListeners.push(fn);
    }
  };
  globalThis.document.removeEventListener = (type, fn) => {
    if (type === "keydown") {
      docKeyListeners = docKeyListeners.filter((entry) => entry.fn !== fn);
      keyListeners = keyListeners.filter((listener) => listener !== fn);
    }
  };
}

setupDom();

const { PANEL_H, VIEW_LAYOUTS } = await import("../src/core/layout.ts");
const { State } = await import("../src/core/state.ts");
const { buildGithubDraftView, githubDraftButton } = await import(
  "../src/views/github-draft.ts"
);
const { CompanionActionPopover } = await import(
  "../src/views/companion-popover.ts"
);
const { wirePopupMenu } = await import("../src/views/a11y.ts");
const { h } = await import("../src/views/dom.ts");
const { renderIntegrationCard } = await import("../src/views/integrations.ts");

function makeActions() {
  const events = [];
  const holdOpenHistory = [];
  const actions = {
    setView: (v) => {
      State.view = v;
      events.push(`setView:${v}`);
    },
    holdOpen: (on) => {
      holdOpenHistory.push(on);
      events.push(`holdOpen:${on}`);
    },
    openUrl: (url) => {
      events.push(`openUrl:${url}`);
    },
  };
  return { actions, events, holdOpenHistory };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  setupDom();
  State.mode = "expanded";
  State.view = "overview";
  State.integrations = {};
});

test("githubDraft layout is 300px within PANEL_H and registered in island.ts", () => {
  assert.equal(VIEW_LAYOUTS.githubDraft.height, 300);
  assert.ok(VIEW_LAYOUTS.githubDraft.height <= PANEL_H);

  const islandSrc = readFileSync(
    resolve(WINDOWS_DIR, "src/island/island.ts"),
    "utf8",
  );
  assert.match(islandSrc, /TYPING_VIEWS[\s\S]*?"githubDraft"/);
  assert.match(islandSrc, /ISLAND_VIEW_TITLES[\s\S]*?githubDraft:\s*N_\(/);
});

test("github-draft.ts contains zero inline hardcoded hex colors or document.body dialogs", () => {
  const src = readFileSync(
    resolve(WINDOWS_DIR, "src/views/github-draft.ts"),
    "utf8",
  );
  assert.doesNotMatch(src, /#161719|#f5f5f6|#555/i);
  assert.doesNotMatch(src, /h\(\s*"dialog"/);
  assert.doesNotMatch(src, /showModal\s*\(/);
});

test("GitHub integration card button switches to githubDraft instead of spawning a dialog", () => {
  let opened = 0;
  const task = {
    id: "integration_github",
    name: "GitHub",
    color: "#ffffff",
    state: "idle",
    steps: [],
    stepIndex: 0,
  };
  const card = renderIntegrationCard(task, {
    detailOpen: false,
    openDetail: () => {},
    closeDetail: () => {},
    openSettings: () => {},
    openGithubDraft: () => {
      opened++;
    },
  });

  const btn = card
    .find("BUTTON")
    .find((b) => b.classList.contains("gh-new-draft"));
  assert.ok(btn, "expected .gh-new-draft button on GitHub card");
  btn.fire("click");
  assert.equal(opened, 1);
  assert.equal(document.body.find("DIALOG").length, 0);

  const standalone = githubDraftButton(() => {
    opened++;
  });
  standalone.fire("click");
  assert.equal(opened, 2);
});

test("compose, filter, pagination, review, pending approval, and inline receipt lifecycle", async () => {
  const { actions, events } = makeActions();
  let resolveDraft;
  const invoked = [];

  const view = buildGithubDraftView(actions, {
    isTauri: true,
    invoke: (cmd, args) => {
      invoked.push({ cmd, args });
      if (cmd === "github_draft_repositories") {
        if (args.page === 1) {
          return Promise.resolve({
            repos: [
              { name: "playertwo1/lumen", base: "main", private: true },
              { name: "playertwo1/other", base: "develop", private: false },
            ],
            hasNext: true,
          });
        }
        return Promise.resolve({
          repos: [{ name: "playertwo1/third", base: "master", private: false }],
          hasNext: false,
        });
      }
      if (cmd === "github_create_draft") {
        return new Promise((res) => {
          resolveDraft = res;
        });
      }
      return Promise.reject("unexpected command");
    },
  });

  State.view = "githubDraft";
  view.setActive(true);
  await flush();

  assert.ok(events.includes("holdOpen:true"));
  assert.equal(invoked[0].cmd, "github_draft_repositories");
  assert.equal(invoked[0].args.page, 1);

  const filterInput = view.el
    .find("INPUT")
    .find((el) => el.id === "gh-draft-filter");
  const select = view.el.find("SELECT")[0];
  const headInput = view.el
    .find("INPUT")
    .find((el) => el.id === "gh-draft-head");
  const titleInput = view.el
    .find("INPUT")
    .find((el) => el.id === "gh-draft-title");
  const bodyInput = view.el.find("TEXTAREA")[0];
  const moreBtn = view.el
    .find("BUTTON")
    .find((b) => b.classList.contains("gh-draft-more"));
  const submitBtn = view.el
    .find("BUTTON")
    .find((b) => b.classList.contains("gh-draft-btn-primary"));

  assert.equal(moreBtn.hidden, false);
  moreBtn.fire("click");
  await flush();
  assert.equal(invoked[1].cmd, "github_draft_repositories");
  assert.equal(invoked[1].args.page, 2);
  assert.equal(moreBtn.hidden, true);

  // Filter repos
  filterInput.value = "lumen";
  filterInput.oninput();
  const options = select.find("OPTION");
  assert.equal(options.length, 2); // placeholder + playertwo1/lumen
  assert.equal(submitBtn.disabled, true);

  // Select repo
  select.value = "playertwo1/lumen";
  select.onchange();
  assert.equal(submitBtn.disabled, false);

  // Fill fields and submit to review
  headInput.value = "fix/island-draft";
  titleInput.value = "Move draft PR into Island";
  bodyInput.value = "Detailed description";
  const form = view.el.find("FORM")[0];
  form.onsubmit({ preventDefault() {} });

  // Review state renders summary & preview
  assert.ok(
    view.el.textContent.includes("playertwo1/lumen: fix/island-draft → main"),
  );
  assert.ok(view.el.textContent.includes("Move draft PR into Island"));
  assert.ok(view.el.textContent.includes("Detailed description"));

  // Back returns to compose with values intact
  const backBtn = view.el
    .find("BUTTON")
    .find((b) => b.classList.contains("gh-draft-btn-secondary"));
  backBtn.fire("click");
  assert.equal(headInput.value, "fix/island-draft");
  assert.equal(titleInput.value, "Move draft PR into Island");

  // Re-enter review and confirm
  form.onsubmit({ preventDefault() {} });
  const confirmBtn = view.el
    .find("BUTTON")
    .find((b) => b.classList.contains("gh-draft-btn-primary"));
  confirmBtn.fire("click");

  // Pending state keeps holdOpen(true) even when Island switches to approval view
  State.view = "approval";
  view.setActive(false);
  assert.equal(events.filter((e) => e === "holdOpen:false").length, 0);

  // Resolve github_create_draft after approval
  events.length = 0;
  resolveDraft({
    url: "https://github.com/playertwo1/lumen/pull/42",
    same_head: true,
  });
  await flush();

  assert.ok(events.includes("holdOpen:true"));
  assert.ok(events.includes("setView:githubDraft"));
  assert.equal(document.body.find("DIALOG").length, 0);
  assert.ok(
    view.el.textContent.includes("https://github.com/playertwo1/lumen/pull/42"),
  );

  // Open on GitHub + Close
  const openBtn = view.el
    .find("BUTTON")
    .find((b) => b.classList.contains("gh-draft-btn-primary"));
  const closeBtn = view.el
    .find("BUTTON")
    .find((b) => b.classList.contains("gh-draft-btn-secondary"));
  openBtn.fire("click");
  assert.ok(
    events.includes("openUrl:https://github.com/playertwo1/lumen/pull/42"),
  );

  closeBtn.fire("click");
  assert.ok(events.includes("holdOpen:false"));
  assert.ok(events.includes("setView:overview"));
});

test("backend error re-activates githubDraft with assertive alert and lets user go back or close", async () => {
  const { actions, events } = makeActions();
  let rejectDraft;

  const view = buildGithubDraftView(actions, {
    isTauri: true,
    invoke: (cmd) => {
      if (cmd === "github_draft_repositories") {
        return Promise.resolve({
          repos: [{ name: "playertwo1/lumen", base: "main", private: true }],
          hasNext: false,
        });
      }
      if (cmd === "github_create_draft") {
        return new Promise((_res, rej) => {
          rejectDraft = rej;
        });
      }
      return Promise.reject("unexpected");
    },
  });

  State.view = "githubDraft";
  view.setActive(true);
  await flush();

  const select = view.el.find("SELECT")[0];
  select.value = "playertwo1/lumen";
  select.onchange();
  view.el.find("INPUT").find((el) => el.id === "gh-draft-head").value =
    "feat/x";
  view.el.find("INPUT").find((el) => el.id === "gh-draft-title").value =
    "Title";
  view.el.find("FORM")[0].onsubmit({ preventDefault() {} });
  view.el
    .find("BUTTON")
    .find((b) => b.classList.contains("gh-draft-btn-primary"))
    .fire("click");

  State.view = "approval";
  view.setActive(false);

  events.length = 0;
  rejectDraft("Branch not found on GitHub.");
  await flush();

  assert.ok(events.includes("holdOpen:true"));
  assert.ok(events.includes("setView:githubDraft"));
  assert.equal(document.body.find("DIALOG").length, 0);

  const alertEl = view.el
    .find("P")
    .find((p) => p.classList.contains("gh-draft-alert"));
  assert.ok(alertEl, "expected inline alert element");
  assert.equal(alertEl.getAttribute("role"), "alert");
  assert.ok(alertEl.textContent.includes("Branch not found on GitHub."));

  // Escape closes error state and releases holdOpen
  let prevented = false;
  for (const fn of keyListeners) {
    fn({
      key: "Escape",
      preventDefault: () => {
        prevented = true;
      },
      stopImmediatePropagation: () => {},
    });
  }
  assert.equal(prevented, true);
  assert.ok(events.includes("holdOpen:false"));
  assert.ok(events.includes("setView:overview"));
});

test("Cancel and Escape from compose return to overview and release holdOpen", async () => {
  const { actions, events } = makeActions();
  const view = buildGithubDraftView(actions, {
    isTauri: false,
  });

  State.view = "githubDraft";
  view.setActive(true);
  assert.ok(events.includes("holdOpen:true"));

  events.length = 0;
  const cancelBtn = view.el
    .find("BUTTON")
    .find((b) => b.classList.contains("gh-draft-btn-secondary"));
  cancelBtn.fire("click");
  assert.ok(events.includes("holdOpen:false"));
  assert.ok(events.includes("setView:overview"));
});

test("Escape with an open header menu or CompanionActionPopover closes only the overlay and preserves draft inputs", async () => {
  const { actions, events } = makeActions();

  // Simulate Island.wireKeyboard() registered on window (bubble) BEFORE
  // buildGithubDraftView() is lazily loaded.
  let islandCollapsed = 0;
  let activePopover = null;
  window.addEventListener("keydown", (e) => {
    if (
      e.key === "Escape" &&
      !e.defaultPrevented &&
      State.mode === "expanded"
    ) {
      if (activePopover?.open) {
        activePopover.close(true);
      } else {
        islandCollapsed += 1;
      }
    }
  });

  const view = buildGithubDraftView(actions, {
    isTauri: true,
    invoke: (cmd) => {
      if (cmd === "github_draft_repositories") {
        return Promise.resolve({
          repos: [{ name: "playertwo1/lumen", base: "main", private: true }],
          hasNext: false,
        });
      }
      return Promise.reject("unexpected");
    },
  });

  // Listener must be registered on document in bubble phase, not capture or window.
  assert.equal(docKeyListeners.length, 1);
  assert.equal(docKeyListeners[0].capture, false);
  assert.equal(keyListenerEntries.length, 1);

  const clipEl = h("div", { id: "clip" }, view.el);
  const triggerBtn = h("button", { type: "button", text: "Mais" });
  const menuItem = h("button", { type: "button", text: "Configurações" });
  const menuEl = h("div", { id: "header-mais-menu", hidden: true }, menuItem);
  menuEl.hidden = true;

  const popup = wirePopupMenu({
    trigger: triggerBtn,
    menu: menuEl,
    id: "header-mais-menu",
    label: "Mais opções",
    onOpen: () => {
      menuEl.hidden = false;
      menuEl.removeAttribute("hidden");
    },
    onClose: () => {
      menuEl.hidden = true;
      menuEl.setAttribute("hidden", "");
    },
  });

  const popover = new CompanionActionPopover({
    actions: [{ id: "painel", label: "Painel", icon: "expand", onSelect() {} }],
    getInertTargets: () => [clipEl],
  });
  activePopover = popover;

  document.body.append(clipEl, triggerBtn, menuEl, popover.el);

  State.view = "githubDraft";
  State.mode = "expanded";
  view.setActive(true);
  await flush();

  const select = view.el.find("SELECT")[0];
  const headInput = view.el
    .find("INPUT")
    .find((el) => el.id === "gh-draft-head");
  const titleInput = view.el
    .find("INPUT")
    .find((el) => el.id === "gh-draft-title");
  const bodyInput = view.el.find("TEXTAREA")[0];

  select.value = "playertwo1/lumen";
  select.onchange();
  headInput.value = "fix/escape-guard";
  titleInput.value = "Preserve unsaved draft";
  bodyInput.value = "Unsaved body text";

  const dispatchEscape = (target) => {
    let defaultPrevented = false;
    let stopped = false;
    let immediateStopped = false;
    const ev = {
      key: "Escape",
      target,
      get defaultPrevented() {
        return defaultPrevented;
      },
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      stopImmediatePropagation() {
        stopped = true;
        immediateStopped = true;
      },
    };
    // 1. Document capture listeners (e.g. wirePopupMenu)
    for (const entry of [...docKeyListeners]) {
      if (entry.capture && !stopped) entry.fn(ev);
    }
    // 2. Bubble from target through ancestors (e.g. trapFocus on popover)
    if (!stopped && target && typeof target.listeners?.get === "function") {
      let cur = target;
      while (cur && !stopped) {
        for (const fn of cur.listeners?.get("keydown") ?? []) {
          fn(ev);
          if (immediateStopped) break;
        }
        cur = cur.parentNode;
      }
    }
    // 3. Document bubble listeners (github-draft)
    if (!stopped) {
      for (const entry of [...docKeyListeners]) {
        if (!entry.capture) {
          entry.fn(ev);
          if (immediateStopped) break;
        }
      }
    }
    // 4. Window bubble listeners (Island.wireKeyboard)
    if (!stopped) {
      for (const entry of [...keyListenerEntries]) {
        if (!entry.capture) {
          entry.fn(ev);
          if (immediateStopped) break;
        }
      }
    }
    return ev;
  };

  // 1. Open header menu: first Escape closes only the menu and preserves draft fields.
  popup.open();
  assert.equal(menuEl.hidden, false);
  events.length = 0;

  const escMenu = dispatchEscape(menuItem);
  assert.equal(escMenu.defaultPrevented, true);
  assert.equal(menuEl.hidden, true);
  assert.equal(islandCollapsed, 0);
  assert.equal(State.view, "githubDraft");
  assert.equal(select.value, "playertwo1/lumen");
  assert.equal(headInput.value, "fix/escape-guard");
  assert.equal(titleInput.value, "Preserve unsaved draft");
  assert.equal(bodyInput.value, "Unsaved body text");
  assert.equal(events.includes("setView:overview"), false);

  // 2. Open CompanionActionPopover: first Escape (even if focus drifted to body)
  // leaves draft view intact and yields so wireKeyboard closes the popover.
  popover.show(triggerBtn);
  assert.equal(popover.open, true);
  assert.equal(clipEl.hasAttribute("inert"), true);

  // Case A: focus on document.body (outside popover) — draft listener yields to wireKeyboard.
  const escBodyWithPopover = dispatchEscape(document.body);
  assert.equal(escBodyWithPopover.defaultPrevented, false);
  assert.equal(popover.open, false);
  assert.equal(clipEl.hasAttribute("inert"), false);
  assert.equal(islandCollapsed, 0);
  assert.equal(State.view, "githubDraft");
  assert.equal(headInput.value, "fix/escape-guard");
  assert.equal(titleInput.value, "Preserve unsaved draft");
  assert.equal(bodyInput.value, "Unsaved body text");

  // Case B: focus inside popover — trapFocus closes popover, draft stays open.
  popover.show(triggerBtn);
  assert.equal(popover.open, true);
  const popoverBtn = popover.el.find("BUTTON")[0];
  const escPopover = dispatchEscape(popoverBtn);
  assert.equal(escPopover.defaultPrevented, true);
  assert.equal(popover.open, false);
  assert.equal(clipEl.hasAttribute("inert"), false);
  assert.equal(islandCollapsed, 0);
  assert.equal(State.view, "githubDraft");
  assert.equal(headInput.value, "fix/escape-guard");
  assert.equal(titleInput.value, "Preserve unsaved draft");
  assert.equal(bodyInput.value, "Unsaved body text");

  // 3. Second Escape with no overlay open closes githubDraft BEFORE window wireKeyboard
  // can collapse the Island (despite wireKeyboard being registered earlier).
  const escClose = dispatchEscape(titleInput);
  assert.equal(escClose.defaultPrevented, true);
  assert.equal(islandCollapsed, 0);
  assert.equal(State.view, "overview");
  assert.ok(events.includes("holdOpen:false"));
  assert.ok(events.includes("setView:overview"));
});
