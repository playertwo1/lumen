// Regression tests for dynamic import splitting and lazy ViewHost mounting.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";
import { internals } from "./tauri.mjs";

const windowsRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT" },
});
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ ??= { unregisterListener() {} };
const dom = installFakeDom();
globalThis.HTMLElement ??= class {};
const baseCreate = document.createElement;
document.createElement = (tag) => {
  const el = baseCreate(tag);
  if (tag === "canvas") el.getContext = () => null;
  return el;
};
window.addEventListener ??= () => {};
window.removeEventListener ??= () => {};
window.dispatchEvent ??= () => true;
window.innerWidth ??= 720;
window.devicePixelRatio ??= 1;
document.addEventListener ??= () => {};
document.removeEventListener ??= () => {};

const { State } = await import("../src/core/state.ts");
const { Island } = await import("../src/island/island.ts");
const { FLOW_PAGE_RENDERERS } = await import("../src/hub/pages.ts");
const { notifyUpdatesListener, registerUpdatesListener, resetUpdatesSlot } =
  await import("../src/settings/update-slot.ts");
const { searchSettings } = await import("../src/hub/search.ts");

async function flush(turns = 12) {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

function makeFrameDriver() {
  let pending = null;
  let now = 1000;
  globalThis.requestAnimationFrame = (cb) => {
    pending = cb;
    return 1;
  };
  return () => {
    const cb = pending;
    pending = null;
    now += 16;
    if (cb) cb(now);
  };
}

test("Island mounts at most 1 view in #views at startup and lazily mounts/reuses secondary views", async () => {
  const prevRaf = globalThis.requestAnimationFrame;
  const prevMode = State.mode;
  const prevView = State.view;
  const prevInvoke = internals.invoke;
  internals.metadata = {
    currentWindow: { label: "main" },
    currentWebview: { label: "main" },
  };
  internals.invoke = () => Promise.resolve(null);
  const stepFrame = makeFrameDriver();
  try {
    State.mode = "compact";
    State.view = "overview";
    const root = dom.root();
    const island = new Island(root);
    const viewsEl = root.querySelector("#views");
    assert.ok(viewsEl, "#views container must exist");
    const mountedViews = () => viewsEl.querySelectorAll(".view").length;
    assert.equal(
      mountedViews(),
      0,
      "before first sync no content view is mounted",
    );

    stepFrame();
    assert.ok(
      mountedViews() <= 1,
      `expected at most 1 mounted view at startup, got ${mountedViews()}`,
    );

    const initialCount = mountedViews();
    State.mode = "expanded";
    island.setView("update");
    stepFrame();
    await flush(20);
    await new Promise((r) => setImmediate(r));
    await flush(20);

    assert.equal(
      mountedViews(),
      initialCount + 1,
      "opening update mounts it lazily once",
    );
    const updateEl = viewsEl.children.find((child) =>
      child.classList.contains("on"),
    );
    assert.ok(updateEl, "update view should be active (.on)");

    // Switch back to overview (mounts overview), then reopen update: must reuse the cached DOM node.
    island.setView("overview");
    stepFrame();
    assert.equal(updateEl.classList.contains("on"), false);
    const countAfterOverview = mountedViews();

    island.setView("update");
    stepFrame();
    assert.equal(
      mountedViews(),
      countAfterOverview,
      "reopening update must reuse cached ViewHost",
    );
    assert.equal(updateEl.classList.contains("on"), true);
  } finally {
    globalThis.requestAnimationFrame = prevRaf;
    internals.invoke = prevInvoke;
    delete internals.metadata;
    State.mode = prevMode;
    State.view = prevView;
  }
});

test("rapid view switching drops superseded async view loads via monotonic request token", async () => {
  const prevRaf = globalThis.requestAnimationFrame;
  const prevMode = State.mode;
  const prevView = State.view;
  const prevInvoke = internals.invoke;
  internals.metadata = {
    currentWindow: { label: "main" },
    currentWebview: { label: "main" },
  };
  internals.invoke = () => Promise.resolve(null);
  const stepFrame = makeFrameDriver();
  try {
    State.mode = "expanded";
    State.view = "overview";
    const root = dom.root();
    const island = new Island(root);
    const viewsEl = root.querySelector("#views");

    // Replace the registry's ensure() with a controllable deferred promise for "recap"
    // so we can deterministically test a slow async load superseded by switching to "settings".
    let resolveSlow;
    const slowEl = document.createElement("div");
    slowEl.className = "view";
    let slowSynced = 0;
    let slowFocused = 0;
    const slowHost = {
      el: slowEl,
      sync() {
        slowSynced += 1;
      },
      focus() {
        slowFocused += 1;
      },
    };
    const origEnsure = island.views.ensure;
    island.views.ensure = (name) => {
      if (name === "recap") {
        return new Promise((resolve) => {
          resolveSlow = () => resolve(slowHost);
        });
      }
      return origEnsure(name);
    };

    island.setView("recap");
    stepFrame();
    await flush(20);
    await new Promise((r) => setImmediate(r));
    assert.equal(
      typeof resolveSlow,
      "function",
      "recap async load should have started",
    );

    // Immediately switch to a synchronous view before recap resolves.
    island.setView("settings");
    stepFrame();
    resolveSlow();
    await flush(10);

    assert.equal(State.view, "settings");
    assert.equal(slowSynced, 0, "superseded async view must not sync");
    assert.equal(slowFocused, 0, "superseded async view must not focus");
    assert.equal(
      slowEl.classList.contains("on"),
      false,
      "superseded async view must not become active",
    );
    assert.ok(
      !viewsEl.children.includes(slowEl),
      "superseded async view must not be mounted into #views",
    );
  } finally {
    globalThis.requestAnimationFrame = prevRaf;
    internals.invoke = prevInvoke;
    delete internals.metadata;
    State.mode = prevMode;
    State.view = prevView;
  }
});

test("async TYPING_VIEWS view focuses cleanly after mounting and receives viewCommand", async () => {
  const prevRaf = globalThis.requestAnimationFrame;
  const prevMode = State.mode;
  const prevView = State.view;
  const prevInvoke = internals.invoke;
  internals.metadata = {
    currentWindow: { label: "main" },
    currentWebview: { label: "main" },
  };
  internals.invoke = () => Promise.resolve(null);
  const stepFrame = makeFrameDriver();
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    State.mode = "expanded";
    State.view = "overview";
    const root = dom.root();
    const island = new Island(root);

    let focused = 0;
    const commands = [];
    const promptEl = document.createElement("div");
    promptEl.className = "view";
    const promptHost = {
      el: promptEl,
      sync() {},
      focus() {
        focused += 1;
      },
      command(cmd) {
        commands.push(cmd);
      },
    };
    let resolvePrompt;
    let cachedPrompt;
    const origGet = island.views.get;
    const origEnsure = island.views.ensure;
    const origMounted = island.views.mounted;
    island.views.get = (name) =>
      name === "prompt" ? cachedPrompt : origGet(name);
    island.views.ensure = (name) => {
      if (name === "prompt") {
        return new Promise((resolve) => {
          resolvePrompt = () => {
            cachedPrompt = promptHost;
            resolve(promptHost);
          };
        });
      }
      return origEnsure(name);
    };
    island.views.mounted = function* () {
      yield* origMounted();
      if (cachedPrompt) yield ["prompt", cachedPrompt];
    };

    island.setView("prompt");
    stepFrame();
    assert.equal(
      typeof resolvePrompt,
      "function",
      "prompt async load should have started",
    );
    assert.equal(focused, 0, "focus waits for async mount");
    resolvePrompt();
    await flush(10);
    mock.timers.tick(120);
    assert.equal(focused, 1, "typing view focuses 120ms after mounting");
    assert.equal(promptEl.classList.contains("on"), true);

    island.viewCommand("open");
    assert.deepEqual(
      commands,
      ["open"],
      "viewCommand reaches mounted async view",
    );
  } finally {
    mock.timers.reset();
    globalThis.requestAnimationFrame = prevRaf;
    internals.invoke = prevInvoke;
    delete internals.metadata;
    State.mode = prevMode;
    State.view = prevView;
  }
});

test("hub/pages.ts has no static imports of ./pages/* and FLOW_PAGE_RENDERERS covers all 23 Flow pages", () => {
  const src = readFileSync(resolve(windowsRoot, "src/hub/pages.ts"), "utf8");
  assert.doesNotMatch(
    src,
    /^import\s+(?!type\b).*from\s+["']\.\/pages\//m,
    "hub/pages.ts must not statically import Flow pages",
  );
  assert.match(
    src,
    /import\(["']\.\/pages\/kanban["']\)/,
    "hub/pages.ts must dynamically import Flow pages",
  );

  const expectedPages = [
    "dictation",
    "notes",
    "tasks",
    "insights",
    "dictionary",
    "snippets",
    "styles",
    "flowsettings",
    "voice",
    "mailOverview",
    "mailRules",
    "mailBanned",
    "mailVIP",
    "actionCards",
    "kanban",
    "agenda",
    "avisos",
    "vigia",
    "rotinas",
    "ajudantes",
    "computador",
    "navegacaoWeb",
    "clima",
  ];
  for (const id of expectedPages) {
    assert.equal(
      typeof FLOW_PAGE_RENDERERS[id],
      "function",
      `FLOW_PAGE_RENDERERS.${id} must be a function`,
    );
  }
});

test("views.ts and settings/main.ts have no static imports of code-split feature modules", () => {
  const viewsSrc = readFileSync(
    resolve(windowsRoot, "src/views/views.ts"),
    "utf8",
  );
  const splitViews = [
    "../painel/painel",
    "./chat",
    "./upload",
    "./recap",
    "./wardrobe",
    "./update",
    "./whatsnew",
    "./launch",
    "./area-transferencia",
    "./agenda-ilha",
    "./tasks",
    "./integrations",
    "./github",
    "./calendar",
    "./diff",
    "./plan-card",
    "./spotify",
    "./music",
    "./coucoudoro",
    "./mail",
    "./whatsapp",
    "./avisos-windows",
    "./now-playing",
  ];
  for (const mod of splitViews) {
    const escaped = mod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.doesNotMatch(
      viewsSrc,
      new RegExp(`^import\\s+(?!type\\b).*from\\s+["']${escaped}["']`, "m"),
      `views.ts must not statically import ${mod}`,
    );
  }

  const islandSrc = readFileSync(
    resolve(windowsRoot, "src/island/island.ts"),
    "utf8",
  );
  for (const mod of ["../upload/canvas", "../upload/sequence"]) {
    const escaped = mod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.doesNotMatch(
      islandSrc,
      new RegExp(`^import\\s+(?!type\\b).*from\\s+["']${escaped}["']`, "m"),
      `island/island.ts must not statically import ${mod}`,
    );
  }

  const islandMusicSrc = readFileSync(
    resolve(windowsRoot, "src/island/music.ts"),
    "utf8",
  );
  assert.doesNotMatch(
    islandMusicSrc,
    /^import\s+(?!type\b).*from\s+["']\.\.\/views\/music["']/m,
    "island/music.ts must not statically import ../views/music",
  );

  const settingsSrc = readFileSync(
    resolve(windowsRoot, "src/settings/main.ts"),
    "utf8",
  );
  const splitSettings = [
    "./phone",
    "./whatsapp",
    "./whatsapp-pessoal",
    "./agents",
    "./orca",
    "./mcp",
    "./chatgpt",
    "./github-conta",
    "./avisos-windows",
    "./claude-models",
    "./backup",
    "./updates",
  ];
  for (const mod of splitSettings) {
    const escaped = mod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.doesNotMatch(
      settingsSrc,
      new RegExp(`^import\\s+(?!type\\b).*from\\s+["']${escaped}["']`, "m"),
      `settings/main.ts must not statically import ${mod}`,
    );
  }
});

test("update-slot delivers update-status events both before and after general page loads", () => {
  resetUpdatesSlot();
  const received = [];
  const earlyStatus = {
    current: "0.8.4",
    latest: null,
    consent: true,
    check: "idle",
    phase: "idle",
    canInstall: false,
    platform: "windows",
  };
  const laterStatus = { ...earlyStatus, check: "checking" };

  // Event arrives before general page loads and registers its listener.
  notifyUpdatesListener(earlyStatus);
  registerUpdatesListener((s) => received.push(s));
  assert.deepEqual(
    received,
    [earlyStatus],
    "replays buffered status when listener registers",
  );

  // Subsequent events flow live.
  notifyUpdatesListener(laterStatus);
  assert.deepEqual(received, [earlyStatus, laterStatus]);
  resetUpdatesSlot();
});

test("hub/search.ts searches across pages without importing page modules", () => {
  const searchSrc = readFileSync(
    resolve(windowsRoot, "src/hub/search.ts"),
    "utf8",
  );
  assert.doesNotMatch(
    searchSrc,
    /from\s+["']\.\/pages\//,
    "search.ts must not import page modules",
  );
  const hits = searchSettings("dictation", (page) => page);
  assert.ok(
    hits.length > 0,
    "searchSettings returns matches across unvisited pages",
  );
});

test("overview does not register Mail or WhatsApp State.subscribe listeners until focused", async () => {
  const prevRaf = globalThis.requestAnimationFrame;
  const prevMode = State.mode;
  const prevView = State.view;
  const prevTasks = State.tasks;
  const prevFocusId = State.focusId;
  const prevInvoke = internals.invoke;
  const origSubscribe = State.subscribe.bind(State);
  const unsubs = [];
  let subscribeCalls = 0;

  State.subscribe = (fn) => {
    subscribeCalls++;
    const unsub = origSubscribe(fn);
    unsubs.push(unsub);
    return unsub;
  };
  internals.metadata = {
    currentWindow: { label: "main" },
    currentWebview: { label: "main" },
  };
  internals.invoke = () => Promise.resolve(null);
  const stepFrame = makeFrameDriver();

  try {
    const sessionTask = {
      id: "agent_claude",
      name: "Claude",
      color: "#D97757",
      source: "agent",
      isIntegration: false,
      state: "active",
      steps: ["Working"],
      stepIndex: 0,
    };
    State.tasks = [sessionTask];
    State.focusId = sessionTask.id;

    const root = dom.root();
    const island = new Island(root);
    State.mode = "expanded";
    island.setView("overview");
    stepFrame();
    await flush(20);
    await new Promise((r) => setImmediate(r));
    await flush(20);
    stepFrame();

    // Overview is mounted, but neither UploadCanvas nor Mail/WhatsApp cards are created at startup.
    assert.ok(
      root.querySelector(".left-body"),
      "overview .left-body must be mounted",
    );
    const clipEl = root.querySelector("#island-clip");
    assert.ok(clipEl, "#island-clip must exist");
    assert.equal(
      clipEl.querySelector("#upload-canvas"),
      null,
      "UploadCanvas must not be mounted before a file drag",
    );

    const subsBeforeFocus = subscribeCalls;

    // Focus Mail: lazy-loads buildMailCard and registers its State.subscribe listener.
    const mailTask = {
      id: "integration_mail",
      name: "Mail",
      color: "#0A84FF",
      source: "integration",
      isIntegration: true,
      state: "idle",
      steps: [],
      stepIndex: 0,
    };
    State.tasks = [sessionTask, mailTask];
    State.focusId = mailTask.id;
    State.notify();
    stepFrame();
    await flush(20);
    await new Promise((r) => setImmediate(r));
    await flush(20);
    stepFrame();

    assert.equal(
      subscribeCalls,
      subsBeforeFocus + 1,
      "focusing Mail must register buildMailCard's State.subscribe listener",
    );

    // Focus WhatsApp: lazy-loads buildWhatsAppCard and registers its State.subscribe listener.
    const waTask = {
      id: "integration_whatsapp",
      name: "WhatsApp",
      color: "#25D366",
      source: "integration",
      isIntegration: true,
      state: "idle",
      steps: [],
      stepIndex: 0,
    };
    State.tasks = [sessionTask, mailTask, waTask];
    State.focusId = waTask.id;
    State.notify();
    stepFrame();
    await flush(20);
    await new Promise((r) => setImmediate(r));
    await flush(20);
    stepFrame();

    assert.equal(
      subscribeCalls,
      subsBeforeFocus + 2,
      "focusing WhatsApp must register buildWhatsAppCard's State.subscribe listener",
    );
  } finally {
    for (const unsub of unsubs) unsub();
    State.subscribe = origSubscribe;
    globalThis.requestAnimationFrame = prevRaf;
    internals.invoke = prevInvoke;
    delete internals.metadata;
    State.tasks = prevTasks;
    State.focusId = prevFocusId;
    State.mode = prevMode;
    State.view = prevView;
  }
});

test("lazy overview card loads once, caches instance on revisit, and drops stale loads on rapid focus switch", async () => {
  const prevRaf = globalThis.requestAnimationFrame;
  const prevMode = State.mode;
  const prevView = State.view;
  const prevTasks = State.tasks;
  const prevFocusId = State.focusId;
  const prevInvoke = internals.invoke;
  const origSubscribe = State.subscribe.bind(State);
  const unsubs = [];

  State.subscribe = (fn) => {
    const unsub = origSubscribe(fn);
    unsubs.push(unsub);
    return unsub;
  };
  internals.metadata = {
    currentWindow: { label: "main" },
    currentWebview: { label: "main" },
  };
  internals.invoke = () => Promise.resolve(null);
  const stepFrame = makeFrameDriver();

  try {
    const sessionTask = {
      id: "agent_claude",
      name: "Claude",
      color: "#D97757",
      source: "agent",
      isIntegration: false,
      state: "active",
      steps: ["Working"],
      stepIndex: 0,
    };
    const spotifyTask = {
      id: "integration_spotify",
      name: "Spotify",
      color: "#1DB954",
      source: "integration",
      isIntegration: true,
      state: "idle",
      steps: [],
      stepIndex: 0,
    };
    const coucoudoroTask = {
      id: "integration_coucoudoro",
      name: "Pomodoro",
      color: "#EF4444",
      source: "integration",
      isIntegration: true,
      state: "idle",
      steps: [],
      stepIndex: 0,
    };

    State.tasks = [sessionTask, spotifyTask, coucoudoroTask];
    State.focusId = sessionTask.id;

    const root = dom.root();
    const island = new Island(root);
    State.mode = "expanded";
    island.setView("overview");
    stepFrame();

    const leftBody = root.querySelector(".left-body");
    assert.ok(leftBody, ".left-body must exist");

    // Rapid focus switch: focus Coucoudoro (starts async import), then switch back
    // to sessionTask before the import settles. The stale load must be dropped.
    State.focusId = coucoudoroTask.id;
    State.notify();
    stepFrame();

    State.focusId = sessionTask.id;
    State.notify();
    stepFrame();

    await flush(20);
    await new Promise((r) => setImmediate(r));
    await flush(20);
    stepFrame();

    assert.ok(
      leftBody.firstChild?.classList.contains("card-body"),
      "stale Coucoudoro load must not overwrite ticker after focus moved away",
    );

    // Focus Spotify: loads and mounts once.
    State.focusId = spotifyTask.id;
    State.notify();
    stepFrame();
    await flush(20);
    await new Promise((r) => setImmediate(r));
    await flush(20);
    stepFrame();

    const firstSpotifyEl = leftBody.firstChild;
    assert.ok(
      firstSpotifyEl?.classList.contains("np-root"),
      "Spotify card must mount lazily on first focus",
    );

    // Switch away and return: cached instance is reused synchronously.
    State.focusId = sessionTask.id;
    State.notify();
    stepFrame();
    assert.notEqual(leftBody.firstChild, firstSpotifyEl);

    State.focusId = spotifyTask.id;
    State.notify();
    stepFrame();
    assert.equal(
      leftBody.firstChild,
      firstSpotifyEl,
      "revisiting Spotify must reuse the cached card instance synchronously",
    );
  } finally {
    for (const unsub of unsubs) unsub();
    State.subscribe = origSubscribe;
    globalThis.requestAnimationFrame = prevRaf;
    internals.invoke = prevInvoke;
    delete internals.metadata;
    State.tasks = prevTasks;
    State.focusId = prevFocusId;
    State.mode = prevMode;
    State.view = prevView;
  }
});
