import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";
import { flush } from "./helpers.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

const { root } = installFakeDom();

const docListeners = new Map();
document.visibilityState = "visible";
document.addEventListener = (type, fn) => {
  const list = docListeners.get(type) ?? [];
  list.push(fn);
  docListeners.set(type, list);
};
document.removeEventListener = (type, fn) => {
  const list = docListeners.get(type);
  if (!list) return;
  const idx = list.indexOf(fn);
  if (idx !== -1) list.splice(idx, 1);
};
function dispatchDocEvent(type) {
  for (const fn of [...(docListeners.get(type) ?? [])]) {
    fn({ type });
  }
}

let unregisteredListeners = 0;
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener() {
    unregisteredListeners++;
  },
};

let nextRafId = 1;
const rafQueue = new Map();
const cancelledRafIds = [];
globalThis.requestAnimationFrame = (fn) => {
  const id = nextRafId++;
  rafQueue.set(id, fn);
  return id;
};
globalThis.cancelAnimationFrame = (id) => {
  if (rafQueue.delete(id)) {
    cancelledRafIds.push(id);
  }
};

function stepRaf(now) {
  const entries = [...rafQueue.entries()];
  rafQueue.clear();
  for (const [, fn] of entries) {
    fn(now);
  }
  return entries.length;
}

const { setReducedMotion } = await import("../src/core/motion.ts");
const { personagensPage } = await import("../src/hub/pages/personagens.ts");
const { PAGE_SEARCH_META } = await import("../src/hub/search.ts");
const { ALL_MASCOT_IDS, MASCOT_REGISTRY, resetMascotPreferences } =
  await import("../src/lumen/mascots/index.ts");

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

function makeCtx() {
  return {
    hero: (page, title, subtitle) => {
      const node = document.createElement("div");
      node.className = "hub-hero";
      node.dataset.page = page;
      node.textContent = `${title} ${subtitle ?? ""}`;
      return node;
    },
  };
}

function getClipButton(container, label) {
  const btn = container
    .find("button")
    .find((b) => b.classList.contains("mv3-chip") && b.textContent === label);
  assert.ok(btn, `expected clip button "${label}"`);
  return btn;
}

beforeEach(() => {
  resetCalls();
  resetMascotPreferences();
  docListeners.clear();
  rafQueue.clear();
  cancelledRafIds.length = 0;
  unregisteredListeners = 0;
  document.visibilityState = "visible";
  setReducedMotion(false);
});

test("Personagens styles live in hub.css with valid WCAG AA Hub tokens and .hub-card-heading", () => {
  const personagensTs = readFileSync(
    resolve(srcDir, "hub/pages/personagens.ts"),
    "utf8",
  );
  const hubCss = readFileSync(resolve(srcDir, "hub/hub.css"), "utf8");

  assert.doesNotMatch(
    personagensTs,
    /injectStyles|lumen-personagens-style/,
    "personagens.ts must not inject inline <style> tags",
  );
  assert.doesNotMatch(
    personagensTs,
    /\bhub-card-title\b/,
    "personagens.ts must use .hub-card-heading instead of .hub-card-title",
  );
  assert.match(personagensTs, /\bhub-card-heading\b/);

  const mv3SectionStart = hubCss.indexOf(".mv3-page");
  assert.ok(mv3SectionStart >= 0, "hub.css must define .mv3-* styles");
  const mv3Css = hubCss.slice(mv3SectionStart);

  assert.doesNotMatch(
    mv3Css,
    /--hub-ink\b|--hub-ink-muted\b|--hub-border\b|--hub-surface-2\b/,
    ".mv3-* rules must not use undefined tokens or translucent --hub-surface-2",
  );
  assert.doesNotMatch(
    mv3Css,
    /#[0-9a-f]{3,8}\b/i,
    ".mv3-* rules in hub.css must not contain raw hex color literals",
  );
  assert.match(
    mv3Css,
    /\.mv3-chip\[aria-pressed="true"\]\s*\{[^}]*background:\s*var\(--hub-accent\)[^}]*color:\s*var\(--hub-on-accent\)/s,
    "active .mv3-chip must pair --hub-accent with --hub-on-accent",
  );
  assert.match(
    mv3Css,
    /\.mv3-select\s*\{[^}]*background:\s*var\(--hub-field\)[^}]*border:\s*1px solid var\(--control-border\)/s,
    ".mv3-select must use --hub-field and --control-border",
  );
  assert.match(
    mv3Css,
    /\.mv3-card\s*\{[^}]*background:\s*var\(--hub-surface\)[^}]*border:\s*1px solid var\(--hub-line-strong\)/s,
    ".mv3-card must use --hub-surface and --hub-line-strong",
  );
  assert.match(mv3Css, /--hub-chip-success-fg/);
  assert.match(mv3Css, /--hub-chip-fail-fg/);
  assert.match(mv3Css, /--hub-chip-pending-fg/);
  assert.match(mv3Css, /--hub-chip-unknown-fg/);
});

test("Personagens attaches data-anchor='personagens' and aligns Settings Search metadata", () => {
  const container = root();
  const ctx = makeCtx();
  personagensPage(container, ctx);

  const anchored = container.querySelector('[data-anchor="personagens"]');
  assert.ok(anchored, "prefsCard must have data-anchor='personagens'");
  assert.equal(
    anchored.querySelector(".hub-card-heading")?.textContent,
    "Aparência e movimento",
  );
  assert.equal(
    container.querySelectorAll(".hub-card-heading").length,
    2,
    "both cards must use .hub-card-heading",
  );
  assert.equal(
    PAGE_SEARCH_META.personagens.sections[0].title,
    "Appearance",
    "Settings Search personagens section title must be Appearance",
  );

  ctx.onLeave?.();
});

test("Personagens mounts a .mv3-page child without nested .hub-page descendants", () => {
  const container = root();
  const ctx = makeCtx();
  personagensPage(container, ctx);

  const page = container.children[0];
  assert.ok(page, "expected mounted page child");
  assert.ok(
    page.classList.contains("mv3-page"),
    "mounted child must have .mv3-page class",
  );
  assert.equal(
    container.querySelectorAll(".mv3-page").length,
    1,
    "container must contain exactly one .mv3-page element",
  );
  assert.equal(
    container.querySelectorAll(".hub-page").length,
    0,
    "personagensPage must not mount any nested .hub-page descendants",
  );

  ctx.onLeave?.();
});

test("Personagens renders accessible state badges and updates sprite aria-labels for every clip", () => {
  const container = root();
  const ctx = makeCtx();
  personagensPage(container, ctx);

  const badges = container.querySelectorAll(".mv3-state-badge");
  const sprites = container.querySelectorAll(".mv3-sprite--lg");
  assert.equal(badges.length, ALL_MASCOT_IDS.length);
  assert.equal(sprites.length, ALL_MASCOT_IDS.length);

  const cases = [
    { label: "Repouso", state: "idle", tone: "unknown" },
    { label: "Trabalho", state: "working", tone: "pending" },
    { label: "Conclusão", state: "finished", tone: "success" },
    { label: "Erro", state: "error", tone: "fail" },
    { label: "Característica", state: "characteristic", tone: "pending" },
  ];

  for (const c of cases) {
    getClipButton(container, c.label).fire("click");
    for (let i = 0; i < ALL_MASCOT_IDS.length; i++) {
      const def = MASCOT_REGISTRY[ALL_MASCOT_IDS[i]];
      assert.equal(badges[i].textContent, c.label);
      assert.equal(badges[i].dataset.state, c.state);
      assert.ok(
        badges[i].classList.contains(`mv3-state-badge--${c.tone}`),
        `expected tone ${c.tone} for clip ${c.state}`,
      );
      assert.ok(
        sprites[i].getAttribute("aria-label")?.includes(def.name) &&
          sprites[i].getAttribute("aria-label")?.includes(c.label),
        `expected sprite aria-label to include mascot name and state "${c.label}"`,
      );
    }
  }

  ctx.onLeave?.();
});

test("Personagens stops rAF once non-looping finished/error clips complete and replays on re-click", () => {
  const container = root();
  const ctx = makeCtx();
  personagensPage(container, ctx);

  for (const label of ["Conclusão", "Erro"]) {
    const btn = getClipButton(container, label);
    btn.fire("click");
    assert.equal(
      rafQueue.size,
      1,
      `clicking ${label} should schedule animation`,
    );

    // Advance well past any non-looping clip duration (10 seconds).
    const now = performance.now() + 10_000;
    stepRaf(now);
    assert.equal(
      rafQueue.size,
      0,
      `rAF must stop once all ${label} clips finish`,
    );

    // Clicking the already active non-looping clip replays it once and stops cleanly.
    btn.fire("click");
    assert.equal(
      rafQueue.size,
      1,
      `re-clicking ${label} should reset startMs and replay`,
    );
    stepRaf(performance.now() + 10_000);
    assert.equal(
      rafQueue.size,
      0,
      `replayed ${label} clip must stop cleanly after finishing`,
    );
  }

  ctx.onLeave?.();
});

test("Personagens renders reducedMotionFrame, updates badges, and never schedules rAF when reducedMotion or static", () => {
  setReducedMotion(true);
  const container = root();
  const ctx = makeCtx();
  personagensPage(container, ctx);

  assert.equal(rafQueue.size, 0, "reducedMotion must never schedule rAF");
  getClipButton(container, "Erro").fire("click");
  assert.equal(
    rafQueue.size,
    0,
    "clip click under reducedMotion must not schedule rAF",
  );
  const firstBadge = container.querySelector(".mv3-state-badge");
  assert.equal(firstBadge?.textContent, "Erro");
  assert.ok(firstBadge?.classList.contains("mv3-state-badge--fail"));

  const firstSprite = container.querySelector(".mv3-sprite--lg");
  const firstDef = MASCOT_REGISTRY[ALL_MASCOT_IDS[0]];
  const expectedCol = firstDef.reducedMotionFrame % 4;
  const expectedRow = Math.floor(firstDef.reducedMotionFrame / 4);
  const pct = (i) => `${((i / 3) * 100).toFixed(4)}%`;
  assert.equal(
    firstSprite?.style.backgroundPosition,
    `${pct(expectedCol)} ${pct(expectedRow)}`,
  );

  ctx.onLeave?.();

  // Also verify motion === "static" with reducedMotion false.
  setReducedMotion(false);
  const container2 = root();
  const ctx2 = makeCtx();
  personagensPage(container2, ctx2);
  assert.equal(rafQueue.size, 1);

  const motionSelect = container2.querySelector("#mv3-motion");
  assert.ok(motionSelect);
  motionSelect.value = "static";
  motionSelect.fire("change");
  assert.equal(rafQueue.size, 0, "motion=static must cancel rAF");

  getClipButton(container2, "Conclusão").fire("click");
  assert.equal(rafQueue.size, 0, "motion=static must never schedule rAF");
  assert.equal(
    container2.querySelector(".mv3-state-badge")?.textContent,
    "Conclusão",
  );

  ctx2.onLeave?.();
});

test("Personagens pauses/resumes on visibilitychange and hub-visible and cleans up on ctx.onLeave", async () => {
  const container = root();
  const ctx = makeCtx();
  personagensPage(container, ctx);
  await flush();

  assert.equal(rafQueue.size, 1, "active looping clip schedules rAF");
  assert.equal(
    (docListeners.get("visibilitychange") ?? []).length,
    1,
    "subscribes to document visibilitychange",
  );

  // Document hidden pauses rAF.
  document.visibilityState = "hidden";
  dispatchDocEvent("visibilitychange");
  assert.equal(rafQueue.size, 0, "visibilitychange hidden stops rAF");

  // Document visible resumes rAF.
  document.visibilityState = "visible";
  dispatchDocEvent("visibilitychange");
  assert.equal(rafQueue.size, 1, "visibilitychange visible resumes rAF");

  // hub-visible false pauses rAF.
  emit("hub-visible", false);
  assert.equal(rafQueue.size, 0, "hub-visible false stops rAF");

  // hub-visible true resumes rAF.
  emit("hub-visible", true);
  assert.equal(rafQueue.size, 1, "hub-visible true resumes rAF");

  // Leaving page cancels rAF, removes visibilitychange listener, and unregisters hub-visible.
  ctx.onLeave?.();
  assert.equal(rafQueue.size, 0, "ctx.onLeave cancels pending rAF");
  assert.equal(
    (docListeners.get("visibilitychange") ?? []).length,
    0,
    "ctx.onLeave removes visibilitychange listener",
  );
  assert.ok(
    unregisteredListeners >= 1,
    "ctx.onLeave unregisters hub-visible listener",
  );

  // Late hub-visible events after onLeave must not restart rAF.
  emit("hub-visible", true);
  assert.equal(rafQueue.size, 0);
});

test("Personagens invokes unlisten immediately if hub-visible resolves after ctx.onLeave", async () => {
  const origInvoke = internals.invoke;
  let resolveListen;
  const deferred = new Promise((res) => {
    resolveListen = res;
  });

  internals.invoke = (cmd, args) => {
    if (cmd === "plugin:event|listen" && args?.event === "hub-visible") {
      return deferred;
    }
    return origInvoke(cmd, args);
  };

  try {
    const container = root();
    const ctx = makeCtx();
    personagensPage(container, ctx);

    // Leave before plugin:event|listen resolves.
    ctx.onLeave?.();
    assert.equal(unregisteredListeners, 0);

    // Resolve the listen promise after onLeave has already fired.
    resolveListen(777);
    await flush();

    assert.equal(
      unregisteredListeners,
      1,
      "late-resolving hub-visible listener must be unregistered immediately",
    );
  } finally {
    internals.invoke = origInvoke;
  }
});

test("Personagens starts animation loop on ctx.onMount when rendered into a detached container", () => {
  const container = document.createElement("div");
  const ctx = makeCtx();
  personagensPage(container, ctx);

  const page = container.children[0];
  assert.ok(page, "expected rendered page element");
  // Simulate detached WebView2 container before shell mounts it.
  page.isConnected = false;
  rafQueue.clear();

  // Re-render into detached container where isConnected is explicitly false from the start.
  const detached = document.createElement("div");
  Object.defineProperty(detached, "append", {
    value: detached.append.bind(detached),
  });
  const origReplace = detached.replaceChildren.bind(detached);
  detached.replaceChildren = (...nodes) => {
    for (const n of nodes) {
      if (n && typeof n === "object") n.isConnected = false;
    }
    return origReplace(...nodes);
  };

  const ctx2 = makeCtx();
  personagensPage(detached, ctx2);
  assert.equal(
    rafQueue.size,
    0,
    "detached container must not schedule rAF before mount",
  );
  assert.equal(typeof ctx2.onMount, "function", "expected ctx.onMount hook");

  // Simulate shell mounting the page into the live DOM and invoking ctx.onMount.
  detached.children[0].isConnected = true;
  ctx2.onMount();
  assert.equal(
    rafQueue.size,
    1,
    "ctx.onMount must start rAF once page is connected",
  );

  // Leaving before mount must prevent onMount from starting rAF.
  ctx2.onLeave?.();
  assert.equal(rafQueue.size, 0);
  ctx2.onMount();
  assert.equal(
    rafQueue.size,
    0,
    "onMount after onLeave must not restart animation loop",
  );

  // Reduced motion stays silent on mount.
  setReducedMotion(true);
  const ctx3 = makeCtx();
  const detached2 = document.createElement("div");
  const origReplace2 = detached2.replaceChildren.bind(detached2);
  detached2.replaceChildren = (...nodes) => {
    for (const n of nodes) {
      if (n && typeof n === "object") n.isConnected = false;
    }
    return origReplace2(...nodes);
  };
  personagensPage(detached2, ctx3);
  detached2.children[0].isConnected = true;
  ctx3.onMount?.();
  assert.equal(
    rafQueue.size,
    0,
    "reduced motion must not schedule rAF on mount",
  );
  ctx3.onLeave?.();
  ctx.onLeave?.();
});
