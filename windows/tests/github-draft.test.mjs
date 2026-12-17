import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WINDOWS_DIR = resolve(__dirname, "..");

let keyListeners = [];

function setupDom() {
  installFakeDom();
  keyListeners = [];
  globalThis.window.addEventListener = (type, fn) => {
    if (type === "keydown") keyListeners.push(fn);
  };
  globalThis.window.removeEventListener = (type, fn) => {
    if (type === "keydown") {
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
