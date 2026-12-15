// Reduced motion (src/core/motion.ts): Mochi keeps his colour, eyes and badge but
// stops bouncing, breathing, hopping and throwing particles, and his frame loop
// goes idle instead of running for ever.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";

const { BotEngine } = await import("../src/mochi/engine.ts");
const { onReducedMotionChange, reducedMotion, setReducedMotion } = await import(
  "../src/core/motion.ts"
);
const { Spring, Tracked } = await import("../src/core/anim.ts");

const testsDir = dirname(fileURLToPath(import.meta.url));
const styleCssPath = resolve(testsDir, "../src/style.css");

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

test("onReducedMotionChange notifies on transitions and supports unsubscribe", () => {
  const seen = [];
  setReducedMotion(false);
  const off = onReducedMotionChange((on) => seen.push(on));
  try {
    setReducedMotion(false); // duplicate, should not fire
    setReducedMotion(true);
    setReducedMotion(true); // duplicate, should not fire
    setReducedMotion(false);
    off();
    setReducedMotion(true);
    assert.deepEqual(seen, [true, false]);
    assert.equal(reducedMotion(), true);
  } finally {
    off();
    setReducedMotion(false);
  }
});

test("Spring and Tracked snap directly to targets under reduced motion", () => {
  try {
    setReducedMotion(false);
    const normalSpring = new Spring(0);
    normalSpring.target = 100;
    normalSpring.step(1 / 60);
    assert.ok(normalSpring.value > 0 && normalSpring.value < 100);
    assert.equal(normalSpring.settled, false);

    const normalTracked = new Tracked(0);
    normalTracked.springTo(200);
    assert.equal(normalTracked.animating, true);
    normalTracked.step(1 / 60, clock);
    assert.ok(normalTracked.value > 0 && normalTracked.value < 200);

    setReducedMotion(true);
    const reducedSpring = new Spring(10);
    reducedSpring.target = 250;
    reducedSpring.step(1 / 60);
    assert.equal(reducedSpring.value, 250);
    assert.equal(reducedSpring.velocity, 0);
    assert.equal(reducedSpring.settled, true);

    const trackedGrow = new Tracked(20);
    trackedGrow.springTo(400);
    assert.equal(trackedGrow.value, 400);
    assert.equal(trackedGrow.animating, false);

    const trackedShrink = new Tracked(400);
    trackedShrink.curveTowards(60, 340, clock);
    assert.equal(trackedShrink.value, 60);
    assert.equal(trackedShrink.animating, false);

    // Mid-flight toggle: an in-progress spring or curve settles on the next step.
    setReducedMotion(false);
    const inFlight = new Tracked(0);
    inFlight.springTo(320);
    inFlight.step(1 / 60, clock);
    assert.equal(inFlight.animating, true);
    setReducedMotion(true);
    inFlight.step(1 / 60, clock + 16);
    assert.equal(inFlight.value, 320);
    assert.equal(inFlight.animating, false);
  } finally {
    setReducedMotion(false);
  }
});

test("Ticker bypasses the 380ms slide queue and commits directly under reduced motion", async () => {
  const prevDoc = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;
  installFakeDom();
  const { Ticker } = await import("../src/views/ticker.ts");
  try {
    const taskWith = (steps, stepSeq = steps.length - 1) => ({
      id: "t1",
      steps,
      stepSeq,
    });

    // Normal mode queues and animates over 380ms.
    setReducedMotion(false);
    const normal = new Ticker();
    normal.sync(taskWith(["step 1", "step 2"]));
    assert.equal(normal.animating, false);
    normal.sync(taskWith(["step 1", "step 2", "step 3", "step 4"]));
    assert.equal(normal.animating, true);
    normal.tick(clock);
    normal.tick(clock + 100);
    assert.equal(normal.animating, true);

    // Flipping to reduced motion mid-slide commits the latest two steps on tick().
    setReducedMotion(true);
    normal.tick(clock + 116);
    assert.equal(normal.animating, false);
    const [rowA, rowB] = normal.el.children;
    assert.equal(rowA.textContent, "step 3step 3");
    assert.equal(rowB.textContent, "step 4step 4");

    // When reduced motion is already active, sync() commits directly without queuing.
    const instant = new Ticker();
    instant.sync(taskWith(["alpha", "beta"]));
    instant.sync(taskWith(["alpha", "beta", "gamma", "delta"]));
    assert.equal(instant.animating, false);
    const [instA, instB] = instant.el.children;
    assert.equal(instA.textContent, "gammagamma");
    assert.equal(instB.textContent, "deltadelta");
  } finally {
    setReducedMotion(false);
    globalThis.document = prevDoc;
    globalThis.requestAnimationFrame = prevRaf;
  }
});

test("DesktopMochi zeros gaze, disables dancing, and uses event-driven redraws under reduced motion", async () => {
  const prevDoc = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  const prevSetTimeout = globalThis.setTimeout;
  const prevClearTimeout = globalThis.clearTimeout;
  const prevAddEvt = globalThis.addEventListener;
  const prevRemoveEvt = globalThis.removeEventListener;

  installFakeDom();
  globalThis.document.addEventListener = () => {};
  globalThis.document.removeEventListener = () => {};
  globalThis.document.querySelector = () => null;
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};

  let nextId = 1;
  const timers = new Map();
  const rafs = new Map();
  globalThis.setTimeout = (fn, ms = 0) => {
    const id = nextId++;
    timers.set(id, { fn, ms });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    timers.delete(id);
  };
  globalThis.requestAnimationFrame = (fn) => {
    const id = nextId++;
    rafs.set(id, fn);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    rafs.delete(id);
  };

  const flushTimers = () => {
    const entries = [...timers.entries()];
    timers.clear();
    for (const [, { fn }] of entries) fn();
  };
  const flushRafs = () => {
    const entries = [...rafs.entries()];
    rafs.clear();
    for (const [, fn] of entries) fn(clock);
  };

  const { DesktopMochi } = await import("../src/desktop/main.ts");
  const { CALM } = await import("../src/mochi/mood.ts");

  const canvas = document.createElement("canvas");
  canvas.getContext = () => null;

  let mochi;
  try {
    setReducedMotion(true);
    mochi = new DesktopMochi(canvas);
    mochi.setVisible(true);
    assert.equal(timers.size, 1, "visibility change schedules one redraw");

    // Run the single event-driven redraw.
    clock += 16;
    flushTimers();
    assert.equal(
      timers.size,
      0,
      "idle companion does not schedule a 30fps loop",
    );
    assert.equal(
      rafs.size,
      0,
      "no rAF scheduled when idle under reduced motion",
    );

    // Pointer movement while awake does not move eyes or schedule frames.
    mochi.notePointer({ x: 240, y: 180 });
    assert.equal(
      timers.size,
      0,
      "pointer move does not wake loop under reduced motion",
    );
    assert.equal(mochi.engine.lookX, 0);
    assert.equal(mochi.engine.lookY, 0);

    // State snapshot with dancing enabled still keeps dancing off and gaze at 0.
    mochi.onSnapshot({
      state: "working",
      outfit: "none",
      soundEnabled: false,
      soundVolume: 0,
      moodTarget: CALM,
      paused: false,
      dancing: true,
    });
    assert.notEqual(mochi.timer, null, "snapshot triggers event-driven redraw");
    for (
      let i = 0;
      i < 60 && (mochi.timer !== null || mochi.raf !== null);
      i++
    ) {
      clock += 34;
      flushTimers();
    }
    assert.equal(mochi.engine.lookX, 0);
    assert.equal(mochi.engine.lookY, 0);
    assert.equal(mochi.engine.isDancing, false);
    assert.equal(mochi.timer, null, "returns to idle after state tint settles");
    assert.equal(mochi.raf, null);

    // Live preference toggle: turning reduced motion off starts normal 30fps loop,
    // and turning it back on cancels the loop immediately and zeroes gaze/dancing.
    setReducedMotion(false);
    assert.notEqual(
      mochi.timer,
      null,
      "disabling reduced motion resumes scheduling",
    );
    clock += 34;
    flushTimers();
    assert.equal(rafs.size, 1, "awake normal mode queues rAF");
    flushRafs();
    assert.equal(mochi.engine.isDancing, true, "normal mode allows dancing");
    assert.notEqual(mochi.engine.lookX, 0, "normal mode tracks pointer gaze");
    assert.notEqual(
      mochi.timer,
      null,
      "normal mode keeps scheduling 30fps frames",
    );

    setReducedMotion(true);
    assert.equal(mochi.engine.lookX, 0, "live toggle zeroes lookX immediately");
    assert.equal(mochi.engine.lookY, 0, "live toggle zeroes lookY immediately");
    assert.equal(mochi.engine.isDancing, false, "live toggle disables dancing");
    for (
      let i = 0;
      i < 60 && (mochi.timer !== null || mochi.raf !== null);
      i++
    ) {
      clock += 34;
      flushTimers();
    }
    assert.equal(
      mochi.timer,
      null,
      "loop stays idle after toggling reduced motion on",
    );
    assert.equal(mochi.raf, null);
  } finally {
    mochi?.setVisible(false);
    setReducedMotion(false);
    globalThis.document = prevDoc;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
    globalThis.setTimeout = prevSetTimeout;
    globalThis.clearTimeout = prevClearTimeout;
    globalThis.addEventListener = prevAddEvt;
    globalThis.removeEventListener = prevRemoveEvt;
  }
});

test("style.css reduced-motion media query disables scale transforms and right transitions", () => {
  const css = readFileSync(styleCssPath, "utf8").replace(/\r\n/g, "\n");
  const blocks = [];
  let cursor = 0;
  while (true) {
    const start = css.indexOf(
      "@media (prefers-reduced-motion: reduce)",
      cursor,
    );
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
    assert.ok(end > start, "reduced-motion media query must be balanced");
    blocks.push(css.slice(start, end));
    cursor = end;
  }
  assert.ok(blocks.length > 0, "reduced-motion media query must exist");
  const block = blocks.join("\n");

  const ruleBody = (selector) => {
    const escaped = selector
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "\\s+");
    const m = block.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
    assert.ok(m, `missing reduced-motion rule for ${selector}`);
    return m[1];
  };

  // Scale transform transitions removed, non-spatial hover/active cues kept.
  assert.ok(!/transform/.test(ruleBody(".pill")));
  assert.match(ruleBody(".pill:hover"), /transform:\s*none/);

  assert.match(ruleBody(".chip,\n  .chip.settled"), /transform:\s*none/);
  assert.ok(
    !/transition:[^;]*transform/.test(ruleBody(".chip,\n  .chip.settled")),
  );

  assert.ok(!/transform/.test(ruleBody(".np-pill-btn")));
  assert.match(ruleBody(".np-pill-btn:hover"), /transform:\s*none/);

  assert.ok(!/transform/.test(ruleBody(".np-icon,\n  .np-play")));
  assert.match(
    ruleBody(".np-icon:active,\n  .np-play:active"),
    /transform:\s*none/,
  );

  // Compact layout right transitions removed, opacity transitions preserved.
  const compactPlan = ruleBody("#compact-plan");
  assert.ok(!/\bright\b/.test(compactPlan));
  assert.match(compactPlan, /\bopacity\b/);

  const compactCenter = ruleBody("#compact-center");
  assert.ok(!/\bright\b/.test(compactCenter));
  assert.match(compactCenter, /\bopacity\b/);
});
