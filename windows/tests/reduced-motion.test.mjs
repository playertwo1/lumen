// Reduced motion (src/core/motion.ts): Mochi keeps his colour, eyes and badge but
// stops bouncing, breathing, hopping and throwing particles, and his frame loop
// goes idle instead of running for ever.

import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

installFakeDom();
window.__TAURI_INTERNALS__ = internals;

const { BotEngine } = await import("../src/mochi/engine.ts");
const { onReducedMotionChange, reducedMotion, setReducedMotion } = await import(
  "../src/core/motion.ts"
);
const { Spring, Tracked } = await import("../src/core/anim.ts");
const { Ticker } = await import("../src/views/ticker.ts");
const { h } = await import("../src/views/dom.ts");
const { DesktopMochi } = await import("../src/desktop/main.ts");
const { DESKTOP_EVENTS } = await import("../src/mochi/desktop-logic.ts");
const { CALM } = await import("../src/mochi/mood.ts");

let clock = 1_000_000;
performance.now = () => clock;
function run(engine, seconds) {
  for (let i = 0; i < seconds * 60; i++) {
    clock += 1000 / 60;
    engine.update(1 / 60);
  }
}

test("a sleeping Mochi breathes and sends z's, unless motion is reduced", () => {
  setReducedMotion(false);
  const a = new BotEngine();
  a.setState("sleeping", true);
  run(a, 4);
  assert.ok(a.busy, "the loop keeps running to breathe");
  assert.ok(a.particles.length > 0, "z's float up");

  setReducedMotion(true);
  const b = new BotEngine();
  b.setState("sleeping", true);
  run(b, 4);
  assert.equal(b.particles.length, 0);
  assert.equal(b.sy, 1, "no breathing");
  assert.equal(b.busy, false, "the loop can stop");
});

test("a body animation lands on its last pose at once", () => {
  setReducedMotion(true);
  const e = new BotEngine();
  e.anim("oy", [
    [-0.3, 140, (p) => p],
    [0, 380, (p) => p],
  ]);
  run(e, 0.1);
  assert.equal(e.oy, 0, "no hop");
  assert.equal(e.busy, false);
});

test("colour still changes: state is told by tint, not by movement", () => {
  setReducedMotion(true);
  const e = new BotEngine();
  const before = [...e.colT];
  e.setState("finished", true);
  assert.notDeepEqual([...e.colT], before);
  setReducedMotion(false);
});

test("onReducedMotionChange notifies subscribers on transitions and supports unsubscribe", (ctx) => {
  ctx.after(() => setReducedMotion(false));
  setReducedMotion(false);
  const seen = [];
  const off = onReducedMotionChange((v) => seen.push(v));

  setReducedMotion(false);
  assert.deepEqual(seen, [], "no notification when value is unchanged");

  setReducedMotion(true);
  assert.equal(reducedMotion(), true);
  assert.deepEqual(seen, [true]);

  setReducedMotion(true);
  assert.deepEqual(seen, [true], "duplicate true is ignored");

  setReducedMotion(false);
  assert.equal(reducedMotion(), false);
  assert.deepEqual(seen, [true, false]);

  off();
  setReducedMotion(true);
  assert.deepEqual(seen, [true, false], "unsubscribed listener is not called");
});

test("Spring and Tracked snap directly to targets under reduced motion and animate normally otherwise", (ctx) => {
  ctx.after(() => setReducedMotion(false));

  // Normal motion: multi-step spring and curve.
  setReducedMotion(false);
  const sNormal = new Spring(0);
  sNormal.target = 200;
  sNormal.step(1 / 60);
  assert.equal(sNormal.settled, false);
  assert.ok(sNormal.value > 0 && sNormal.value < 200);

  const tNormal = new Tracked(100);
  tNormal.springTo(400);
  assert.equal(tNormal.animating, true);
  tNormal.step(1 / 60, clock);
  assert.equal(tNormal.animating, true);
  assert.ok(tNormal.value < 400);

  // Reduced motion: Spring.step, Tracked.springTo, and Tracked.curveTowards snap immediately.
  setReducedMotion(true);
  const sReduced = new Spring(10);
  sReduced.target = 240;
  sReduced.step(1 / 60);
  assert.equal(sReduced.value, 240);
  assert.equal(sReduced.velocity, 0);
  assert.equal(sReduced.settled, true);

  const tReduced = new Tracked(100);
  tReduced.springTo(640);
  assert.equal(tReduced.value, 640);
  assert.equal(tReduced.animating, false);

  tReduced.curveTowards(32, 340, clock);
  assert.equal(tReduced.value, 32);
  assert.equal(tReduced.animating, false);

  // Mid-flight toggle: an in-flight spring/curve snaps on the next step().
  setReducedMotion(false);
  const tFlight = new Tracked(50);
  tFlight.curveTowards(300, 340, clock);
  tFlight.step(1 / 60, clock + 40);
  assert.equal(tFlight.animating, true);
  assert.ok(tFlight.value > 50 && tFlight.value < 300);

  setReducedMotion(true);
  tFlight.step(0, clock + 40);
  assert.equal(tFlight.value, 300);
  assert.equal(tFlight.animating, false);
});

test("Ticker bypasses 380ms slide queue and commits latest two steps immediately under reduced motion", (ctx) => {
  ctx.after(() => setReducedMotion(false));

  const rowTexts = (ticker) => {
    const rows = ticker.el.children;
    return [
      rows[0].querySelector(".tick-text")?.textContent ?? "",
      rows[1].querySelector(".tick-text")?.textContent ?? "",
    ];
  };

  setReducedMotion(true);
  const ticker = new Ticker();
  ticker.sync({ steps: ["Step 1", "Step 2"], stepSeq: 1 });
  assert.deepEqual(rowTexts(ticker), ["Step 1", "Step 2"]);
  assert.equal(ticker.animating, false);

  ticker.sync({
    steps: ["Step 1", "Step 2", "Step 3", "Step 4"],
    stepSeq: 3,
  });
  assert.deepEqual(rowTexts(ticker), ["Step 3", "Step 4"]);
  assert.equal(ticker.animating, false);

  ticker.tick(clock + 100);
  assert.equal(ticker.animating, false);

  // Runtime toggle mid-slide commits queued steps immediately via tick().
  setReducedMotion(false);
  const sliding = new Ticker();
  sliding.sync({ steps: ["Alpha", "Beta"], stepSeq: 1 });
  sliding.sync({ steps: ["Alpha", "Beta", "Gamma", "Delta"], stepSeq: 3 });
  assert.equal(sliding.animating, true);
  sliding.tick(clock);
  sliding.tick(clock + 100);
  assert.equal(sliding.animating, true);

  setReducedMotion(true);
  sliding.tick(clock + 120);
  assert.deepEqual(rowTexts(sliding), ["Gamma", "Delta"]);
  assert.equal(sliding.animating, false);
});

test("DesktopMochi zeros gaze, disables dancing, stops 30fps loop under reduced motion, and reacts to runtime toggle", async (ctx) => {
  ctx.after(() => setReducedMotion(false));
  resetCalls();

  const origDocEl = document.documentElement;
  const origDocAdd = document.addEventListener;
  const origWinAdd = window.addEventListener;
  const origSetTimeout = window.setTimeout;
  const origClearTimeout = window.clearTimeout;
  const origRaf = globalThis.requestAnimationFrame;
  const origPath2D = globalThis.Path2D;
  const origInvoke = internals.invoke;

  let nextTimerId = 1;
  const activeTimers = new Map();
  const scheduledDelays = [];
  window.setTimeout = (fn, delay = 0) => {
    const id = nextTimerId++;
    activeTimers.set(id, { fn, delay });
    scheduledDelays.push(delay);
    return id;
  };
  window.clearTimeout = (id) => {
    activeTimers.delete(id);
  };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.Path2D = class Path2D {
    moveTo() {}
    lineTo() {}
    bezierCurveTo() {}
    quadraticCurveTo() {}
    arc() {}
    ellipse() {}
    roundRect() {}
    rect() {}
    closePath() {}
  };
  document.documentElement = { lang: "en", dataset: {} };
  document.addEventListener = () => {};
  window.addEventListener = () => {};
  internals.invoke = async (cmd, args) => {
    if (cmd === "boot") return { settings: { language: "en" } };
    if (cmd === "desktop_info") return { mode: "poll" };
    return origInvoke(cmd, args);
  };

  ctx.after(() => {
    document.documentElement = origDocEl;
    document.addEventListener = origDocAdd;
    window.addEventListener = origWinAdd;
    window.setTimeout = origSetTimeout;
    window.clearTimeout = origClearTimeout;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.Path2D = origPath2D;
    internals.invoke = origInvoke;
  });

  let drawCount = 0;
  const fakeGrad = { addColorStop() {} };
  const fakeCtx = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "clearRect") {
          return () => {
            drawCount++;
          };
        }
        if (
          prop === "createLinearGradient" ||
          prop === "createRadialGradient"
        ) {
          return () => fakeGrad;
        }
        return () => {};
      },
    },
  );
  const canvas = h("canvas", { id: "compass-rm" });
  canvas.getContext = () => fakeCtx;

  setReducedMotion(true);
  const mochi = new DesktopMochi(canvas);
  const stage = document.body.children[document.body.children.length - 1];
  ctx.after(() => {
    emit(DESKTOP_EVENTS.visible, false);
    stage?.remove?.();
  });

  await mochi.start();
  emit(DESKTOP_EVENTS.visible, true);

  assert.equal(mochi.timer, null, "no 30fps loop timer scheduled when reduced");
  assert.equal(
    scheduledDelays.filter((d) => d <= 40 || d === 250).length,
    0,
    "no awake/asleep frame timer scheduled on visibility",
  );
  assert.ok(drawCount >= 1, "event-driven redraw occurred on visibility");

  const drawsAfterVisible = drawCount;
  emit(DESKTOP_EVENTS.state, {
    state: "working",
    outfit: "none",
    soundEnabled: false,
    soundVolume: 0,
    moodTarget: CALM,
    paused: false,
    dancing: true,
  });
  assert.ok(
    drawCount > drawsAfterVisible,
    "event-driven redraw occurred on state snapshot",
  );
  assert.equal(mochi.engine.lookX, 0);
  assert.equal(mochi.engine.lookY, 0);
  assert.equal(
    mochi.engine.isDancing,
    false,
    "dancing stays disabled under reduced motion",
  );
  assert.equal(mochi.timer, null, "still no 30fps loop after state snapshot");
  assert.equal(
    scheduledDelays.filter((d) => d <= 40 || d === 250).length,
    0,
    "no awake/asleep frame timer scheduled after state snapshot",
  );

  // Pointer movement while awake should not schedule timers or move gaze.
  const drawsBeforeCursor = drawCount;
  emit(DESKTOP_EVENTS.cursor, { x: 10, y: 10 });
  assert.equal(mochi.engine.lookX, 0);
  assert.equal(mochi.engine.lookY, 0);
  assert.equal(
    drawCount,
    drawsBeforeCursor,
    "cursor moves do not trigger redraws while awake under reduced motion",
  );
  assert.equal(mochi.timer, null);

  // Runtime toggle off → resumes scheduling.
  scheduledDelays.length = 0;
  setReducedMotion(false);
  assert.notEqual(
    mochi.timer,
    null,
    "resumes frame timer when reduced motion is disabled",
  );
  assert.ok(activeTimers.has(mochi.timer));

  // Runtime toggle back on → cancels timer immediately and redraws once with gaze zeroed.
  const pendingId = mochi.timer;
  const drawsBeforeToggleOn = drawCount;
  mochi.engine.lookX = 0.7;
  mochi.engine.lookY = -0.4;
  setReducedMotion(true);
  assert.equal(
    mochi.timer,
    null,
    "pending frame timer is canceled immediately",
  );
  assert.equal(activeTimers.has(pendingId), false);
  assert.equal(
    drawCount,
    drawsBeforeToggleOn + 1,
    "redraws once on toggle to reduced motion",
  );
  assert.equal(mochi.engine.lookX, 0);
  assert.equal(mochi.engine.lookY, 0);
  assert.equal(mochi.engine.isDancing, false);
});

test("style.css @media (prefers-reduced-motion: reduce) removes scale transforms and right transitions", () => {
  const css = readFileSync(
    new URL("../src/style.css", import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n");
  const needle = "@media (prefers-reduced-motion: reduce)";
  const blocks = [];
  let searchFrom = 0;
  while (true) {
    const start = css.indexOf(needle, searchFrom);
    if (start < 0) break;
    let depth = 0;
    let end = -1;
    for (let i = css.indexOf("{", start); i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    assert.ok(end > start, "reduced-motion media block is well-formed");
    blocks.push(css.slice(start, end));
    searchFrom = end;
  }
  assert.ok(blocks.length > 0, "reduced-motion media query exists");
  const block = blocks.join("\n");

  const ruleBody = (selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = block.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
    assert.ok(m, `missing reduced-motion rule for ${selector}`);
    return m[1];
  };

  assert.doesNotMatch(ruleBody(".pill"), /\btransform\b/);
  assert.match(ruleBody(".pill:hover"), /transform:\s*none/);

  const chipBody = ruleBody(".chip,\n  .chip.settled");
  assert.match(chipBody, /transform:\s*none/);
  assert.doesNotMatch(chipBody, /transition:[^;]*\btransform\b/);

  assert.doesNotMatch(ruleBody(".np-pill-btn"), /\btransform\b/);
  assert.match(ruleBody(".np-pill-btn:hover"), /transform:\s*none/);

  const npIconPlay = ruleBody(".np-icon,\n  .np-play");
  assert.doesNotMatch(npIconPlay, /\btransform\b/);
  assert.match(npIconPlay, /filter/);
  assert.match(
    ruleBody(".np-icon:active,\n  .np-play:active"),
    /transform:\s*none/,
  );

  const compactPlan = ruleBody("#compact-plan");
  assert.doesNotMatch(compactPlan, /\bright\b/);
  assert.match(compactPlan, /\bopacity\b/);

  const compactCenter = ruleBody("#compact-center");
  assert.doesNotMatch(compactCenter, /\bright\b/);
  assert.match(compactCenter, /\bopacity\b/);
});
