// Reduced motion (src/core/motion.ts): Mochi keeps his colour, eyes and badge but
// stops bouncing, breathing, hopping and throwing particles, and his frame loop
// goes idle instead of running for ever.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

installFakeDom();
window.__TAURI_INTERNALS__ = internals;

const { BotEngine } = await import("../src/lumen/compass-engine.ts");
const {
  onReducedMotionChange,
  reducedMotion,
  setReducedMotion,
  scrollIntoViewRespectingMotion,
} = await import("../src/core/motion.ts");
const { Spring, Tracked } = await import("../src/core/anim.ts");
const { Ticker } = await import("../src/views/ticker.ts");
const { h } = await import("../src/views/dom.ts");
const { DesktopMochi } = await import("../src/desktop/main.ts");
const { DESKTOP_EVENTS } = await import("../src/mochi/desktop-logic.ts");
const { CALM } = await import("../src/mochi/mood.ts");
const { UploadCanvas } = await import("../src/upload/canvas.ts");
const { Greeting, GREETING_END } = await import("../src/lumen/greeting.ts");

const WINDOWS_DIR = fileURLToPath(new URL("..", import.meta.url));
const SRC_DIR = join(WINDOWS_DIR, "src");

function readRel(relPath) {
  return readFileSync(join(WINDOWS_DIR, relPath), "utf8");
}

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function extractReducedMotionBlocks(css) {
  const clean = stripComments(css);
  const blocks = [];
  const marker = /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{/g;
  for (const m of clean.matchAll(marker)) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    while (i < clean.length && depth > 0) {
      if (clean[i] === "{") depth++;
      else if (clean[i] === "}") depth--;
      i++;
    }
    blocks.push(clean.slice(start, i - 1));
  }
  return blocks;
}

function walkTsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

let clock = 1_000_000;
performance.now = () => clock;
function run(engine, seconds) {
  for (let i = 0; i < seconds * 60; i++) {
    clock += 1000 / 60;
    engine.update(1 / 60);
  }
}

test("a sleeping character breathes unless motion is reduced", (ctx) => {
  ctx.after(() => setReducedMotion(false));
  setReducedMotion(false);
  const a = new BotEngine();
  a.setState("sleeping", true);
  run(a, 4);
  assert.ok(a.busy, "the loop keeps running to breathe");
  assert.notEqual(a.animSy, 1, "breathing scales the body");

  setReducedMotion(true);
  const b = new BotEngine();
  b.setState("sleeping", true);
  b.emit("z", 1);
  run(b, 4);
  assert.equal(b.particles.length, 0);
  assert.equal(b.animSx, 1, "no breathing width");
  assert.equal(b.animSy, 1, "no breathing");
  assert.equal(b.ox, 0);
  assert.equal(b.oy, 0);
  assert.equal(b.busy, false, "the loop can stop");
});

test("triggered hops and particles reset under reduced motion", (ctx) => {
  ctx.after(() => setReducedMotion(false));
  setReducedMotion(true);
  const e = new BotEngine();
  e.setState("approval");
  e.moodTarget = { ...CALM, busy: 1 };
  e.emit("spark", 3);
  run(e, 0.1);
  assert.equal(e.ox, 0, "no sideways hop");
  assert.equal(e.oy, 0, "no hop");
  assert.equal(e.animSx, 1);
  assert.equal(e.animSy, 1);
  assert.equal(e.particles.length, 0);
  assert.equal(e.busy, false);
});

test("colour still changes: state is told by tint, not by movement", (ctx) => {
  ctx.after(() => setReducedMotion(false));
  setReducedMotion(true);
  const e = new BotEngine();
  const before = [...e.cfg.color];
  e.setState("finished", true);
  assert.notDeepEqual([...e.cfg.color], before);
});

test("motion-tokens.css defines semantic motion tokens and clamps durations with 0.01ms !important", () => {
  const css = stripComments(readRel("src/motion-tokens.css"));
  const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
  assert.ok(rootMatch, "motion-tokens.css must define a :root block");
  assert.match(rootMatch[1], /--motion-instant\s*:\s*0\.01ms\s*;/);
  assert.match(rootMatch[1], /--motion-fast\s*:/);
  assert.match(rootMatch[1], /--motion-base\s*:/);
  assert.match(rootMatch[1], /--motion-slow\s*:/);

  const reducedBlocks = extractReducedMotionBlocks(css);
  assert.ok(
    reducedBlocks.length >= 1,
    "motion-tokens.css must include @media (prefers-reduced-motion: reduce)",
  );
  const reduced = reducedBlocks.join("\n");
  assert.match(
    reduced,
    /\*,\s*\*::before,\s*\*::after\s*\{[\s\S]*?animation-duration\s*:\s*0\.01ms\s*!important\s*;/,
  );
  assert.match(reduced, /animation-iteration-count\s*:\s*1\s*!important\s*;/);
  assert.match(reduced, /transition-duration\s*:\s*0\.01ms\s*!important\s*;/);
  assert.match(reduced, /scroll-behavior\s*:\s*auto\s*!important\s*;/);
  assert.doesNotMatch(
    reduced,
    /transition\s*:\s*none/,
    "global baseline must use 0.01ms !important rather than transition: none",
  );
});

test("all desktop surfaces import motion-tokens.css alongside focus-tokens.css", () => {
  const cssEntries = [
    ["src/hub/hub.css", /^@import\s+["']\.\.\/motion-tokens\.css["'];/m],
    ["src/style.css", /^@import\s+["']\.\/motion-tokens\.css["'];/m],
    ["src/painel/painel.css", /^@import\s+["']\.\.\/motion-tokens\.css["'];/m],
    [
      "src/settings/settings.css",
      /^@import\s+["']\.\.\/motion-tokens\.css["'];/m,
    ],
    ["src/pill/pill.css", /^@import\s+["']\.\.\/motion-tokens\.css["'];/m],
  ];
  for (const [file, pattern] of cssEntries) {
    assert.match(
      readRel(file),
      pattern,
      `${file} must import motion-tokens.css`,
    );
  }

  for (const htmlFile of ["lumen.html"]) {
    assert.match(
      readRel(htmlFile),
      /<link\s+rel=["']stylesheet["']\s+href=["']\/src\/motion-tokens\.css["']\s*\/?>/,
      `${htmlFile} must link /src/motion-tokens.css`,
    );
  }
});

test("style.css provides static reduced-motion fallbacks for .shimmer, .typing i, .pulse, and .mail-spinner", () => {
  const reduced = extractReducedMotionBlocks(readRel("src/style.css")).join(
    "\n",
  );

  const shimmerBlock = reduced.match(/\.shimmer\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(shimmerBlock, "style.css reduced-motion must style .shimmer");
  assert.match(shimmerBlock, /animation\s*:\s*none\s*;/);
  assert.match(shimmerBlock, /background\s*:\s*none\s*;/);
  assert.match(
    shimmerBlock,
    /-webkit-text-fill-color\s*:\s*(?!transparent\b)[^;]+;/,
    ".shimmer must reset -webkit-text-fill-color to a visible color",
  );

  const typingBlock = reduced.match(/\.typing\s+i\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(typingBlock, "style.css reduced-motion must style .typing i");
  assert.match(typingBlock, /animation\s*:\s*none\s*;/);
  assert.doesNotMatch(typingBlock, /\binfinite\b/);

  const pulseBlock = reduced.match(/\.pulse\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(pulseBlock, "style.css reduced-motion must style .pulse");
  assert.match(pulseBlock, /animation\s*:\s*none\s*;/);
  assert.match(pulseBlock, /opacity\s*:\s*1\s*;/);

  const spinnerBlock = reduced.match(/\.mail-spinner\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(spinnerBlock, "style.css reduced-motion must style .mail-spinner");
  assert.match(spinnerBlock, /animation\s*:\s*none\s*;/);
});

test("painel.css disables .pn-btn:active scale transform under reduced motion", () => {
  const reduced = extractReducedMotionBlocks(
    readRel("src/painel/painel.css"),
  ).join("\n");
  const activeBlock = reduced.match(/\.pn-btn:active\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(
    activeBlock,
    "painel.css reduced-motion must override .pn-btn:active",
  );
  assert.match(activeBlock, /transform\s*:\s*none\s*;/);
});

test("zero hardcoded behavior: smooth calls remain in windows/src/", () => {
  const offenders = [];
  for (const file of walkTsFiles(SRC_DIR)) {
    const rel = relative(WINDOWS_DIR, file).replace(/\\/g, "/");
    if (rel === "src/core/motion.ts") continue;
    const text = readFileSync(file, "utf8");
    if (/behavior\s*:\s*["']smooth["']/.test(text)) {
      offenders.push(rel);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `Found hardcoded smooth scroll calls outside src/core/motion.ts: ${offenders.join(", ")}`,
  );
});

test("scrollIntoViewRespectingMotion switches between smooth and auto based on reducedMotion()", () => {
  const calls = [];
  const el = {
    scrollIntoView(opts) {
      calls.push(opts);
    },
  };

  try {
    setReducedMotion(false);
    scrollIntoViewRespectingMotion(el, { block: "center" });
    assert.deepEqual(calls.at(-1), { block: "center", behavior: "smooth" });

    setReducedMotion(true);
    scrollIntoViewRespectingMotion(el, { block: "nearest", inline: "start" });
    assert.deepEqual(calls.at(-1), {
      block: "nearest",
      inline: "start",
      behavior: "auto",
    });

    assert.doesNotThrow(() => scrollIntoViewRespectingMotion(null));
    assert.doesNotThrow(() => scrollIntoViewRespectingMotion(undefined));
    assert.doesNotThrow(() => scrollIntoViewRespectingMotion({}));
  } finally {
    setReducedMotion(false);
  }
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

test("UploadCanvas freezes dashes, skips mascot transforms, choose slide, suction wobble, and crumbs under reduced motion", (ctx) => {
  const prevLumen = globalThis.__LUMEN_WINDOWS__;
  const origCreateElement = document.createElement;
  const origPath2D = globalThis.Path2D;

  const log = {
    lineDashOffsets: [],
    translates: [],
    rotates: [],
    scales: [],
    crumbFills: 0,
  };
  const resetLog = () => {
    log.lineDashOffsets.length = 0;
    log.translates.length = 0;
    log.rotates.length = 0;
    log.scales.length = 0;
    log.crumbFills = 0;
  };

  let currentFillStyle = "";
  let lineDashOffsetValue = 0;
  const fakeGrad = { addColorStop() {} };
  const fakeCtx = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "fillStyle") return currentFillStyle;
        if (prop === "lineDashOffset") return lineDashOffsetValue;
        if (prop === "translate") {
          return (x, y) => log.translates.push([x, y]);
        }
        if (prop === "rotate") {
          return (rad) => log.rotates.push(rad);
        }
        if (prop === "scale") {
          return (sx, sy) => log.scales.push([sx, sy]);
        }
        if (prop === "fill") {
          return () => {
            if (
              typeof currentFillStyle === "string" &&
              currentFillStyle.startsWith("rgba(52,212,153,")
            ) {
              log.crumbFills++;
            }
          };
        }
        if (prop === "measureText") {
          return (s) => ({ width: String(s).length * 7 });
        }
        if (
          prop === "createLinearGradient" ||
          prop === "createRadialGradient"
        ) {
          return () => fakeGrad;
        }
        return () => {};
      },
      set(_target, prop, value) {
        if (prop === "fillStyle") currentFillStyle = value;
        if (prop === "lineDashOffset") {
          lineDashOffsetValue = value;
          log.lineDashOffsets.push(value);
        }
        return true;
      },
    },
  );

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
  document.createElement = (tag) => {
    const el = origCreateElement(tag);
    if (tag === "canvas") el.getContext = () => fakeCtx;
    return el;
  };

  ctx.after(() => {
    setReducedMotion(false);
    document.createElement = origCreateElement;
    globalThis.Path2D = origPath2D;
    if (prevLumen === undefined) delete globalThis.__LUMEN_WINDOWS__;
    else globalThis.__LUMEN_WINDOWS__ = prevLumen;
  });

  const canvas = new UploadCanvas({
    ask() {},
    cancel() {},
    async draft() {},
  });

  const frame = {
    t: 2.2,
    progEnd: 4.0,
    zoneAlpha: 1,
    zoneOver: false,
    textAlpha: 0,
    barAlpha: 0,
    barReveal: 0,
    progress: 0,
    check: 0,
    flash: 0,
    greenWash: 0,
    chooseAlpha: 0.6,
    x: 140,
    y: 104,
    d: 62,
    hop: -12,
    tilt: 0.18,
    sx: 1.12,
    sy: 0.88,
    morph: 0.5,
    mouth: 0.4,
    lookX: 0,
    lookY: 0,
    eye: "pill",
    fileVisible: true,
    suck: 0.35,
    cursorX: 200,
    cursorY: 70,
    mouthRect: { x: 115, y: 78, w: 50, h: 18 },
  };
  const wallTime = 2.5;
  const expectedChooseSlide = (1 - frame.chooseAlpha) * 4;

  for (const lumenWindows of [true, false]) {
    globalThis.__LUMEN_WINDOWS__ = lumenWindows;

    // Normal motion: marching dashes, choose slide, hop/tilt/scale, suction wobble, and crumbs.
    setReducedMotion(false);
    resetLog();
    canvas.draw(frame, wallTime);
    assert.deepEqual(log.lineDashOffsets, [-wallTime * 20]);
    assert.ok(
      log.translates.some(
        ([x, y]) => x === 0 && Math.abs(y - expectedChooseSlide) < 1e-9,
      ),
      "choose card slides vertically when motion is normal",
    );
    assert.ok(
      log.translates.some(
        ([x, y]) => x === frame.x && y === frame.y + frame.hop,
      ),
      "mascot applies hop offset when motion is normal",
    );
    assert.ok(
      log.rotates.includes(frame.tilt),
      "mascot applies tilt when motion is normal",
    );
    assert.ok(
      log.scales.some(([sx, sy]) => sx === frame.sx && sy === frame.sy),
      "mascot applies squash-and-stretch scale when motion is normal",
    );
    assert.ok(
      log.rotates.some((r) => r !== frame.tilt && Math.abs(r) > 0),
      "file suction applies sine wobble when motion is normal",
    );
    assert.ok(
      log.crumbFills > 0,
      "decorative green crumbs draw when motion is normal",
    );

    // Reduced motion: static dashes, no choose slide, no hop/tilt/scale, no wobble or crumbs.
    setReducedMotion(true);
    resetLog();
    canvas.draw(frame, wallTime);
    assert.deepEqual(log.lineDashOffsets, [0]);
    assert.equal(
      log.translates.some(
        ([x, y]) => x === 0 && Math.abs(y - expectedChooseSlide) < 1e-9,
      ),
      false,
      "choose card omits vertical slide under reduced motion",
    );
    assert.ok(
      log.translates.some(([x, y]) => x === frame.x && y === frame.y),
      "mascot renders at calm position without hop under reduced motion",
    );
    assert.equal(
      log.translates.some(
        ([x, y]) => x === frame.x && y === frame.y + frame.hop,
      ),
      false,
      "mascot omits hop under reduced motion",
    );
    assert.deepEqual(
      log.rotates.filter((r) => r !== 0),
      [],
      "mascot tilt and suction wobble are omitted under reduced motion",
    );
    assert.equal(
      log.scales.some(([sx, sy]) => sx === frame.sx && sy === frame.sy),
      false,
      "mascot squash-and-stretch scale is omitted under reduced motion",
    );
    assert.equal(
      log.crumbFills,
      0,
      "decorative green crumbs are skipped under reduced motion",
    );
    assert.equal(
      canvas.el.querySelector("#upload-overlay")?.style.display,
      "block",
      "overlay buttons remain available under reduced motion",
    );
  }

  // Runtime toggle back off restores normal motion on the next frame.
  setReducedMotion(false);
  resetLog();
  canvas.draw(frame, wallTime);
  assert.deepEqual(log.lineDashOffsets, [-wallTime * 20]);
  assert.ok(log.rotates.includes(frame.tilt));
  assert.ok(log.crumbFills > 0);
});

test("Greeting skips GIF under reduced motion, handles missing matchMedia, and switches to still on mid-greeting toggle", (ctx) => {
  const origMatchMedia = window.matchMedia;
  const origImage = globalThis.Image;
  const createdImages = [];

  class TrackingImage {
    src = "";
    complete = true;
    naturalWidth = 150;
    naturalHeight = 150;
    constructor() {
      createdImages.push(this);
    }
  }
  globalThis.Image = TrackingImage;

  const drawn = [];
  const fakeCtx = {
    clearRect() {},
    drawImage(img) {
      drawn.push(img.src);
    },
  };

  let gReduced = null;
  let gToggle = null;
  ctx.after(() => {
    gReduced?.leave();
    gToggle?.leave();
    setReducedMotion(false);
    window.matchMedia = origMatchMedia;
    globalThis.Image = origImage;
  });

  // Under reduced motion with window.matchMedia undefined: start() does not throw and never loads GIF.
  window.matchMedia = undefined;
  setReducedMotion(true);
  gReduced = new Greeting();
  assert.doesNotThrow(() => gReduced.start());
  assert.equal(
    createdImages.some((img) => img.src.includes("lumen-crystal.gif")),
    false,
    "GIF must not be loaded when reduced motion is active",
  );
  gReduced.draw(fakeCtx);
  assert.deepEqual(drawn, ["/lumen-crystal.png"]);

  // Mid-greeting toggle: starts with GIF, immediately switches to still on setReducedMotion(true), and still completes.
  drawn.length = 0;
  createdImages.length = 0;
  setReducedMotion(false);
  gToggle = new Greeting();
  let completed = 0;
  gToggle.onComplete = () => {
    completed++;
  };
  gToggle.start();
  assert.equal(
    createdImages.some((img) => img.src === "/lumen-crystal.gif"),
    true,
    "GIF loads when motion is normal",
  );

  clock += 100;
  gToggle.draw(fakeCtx);
  assert.deepEqual(
    drawn,
    ["/lumen-crystal.gif"],
    "draws GIF while normal motion is active",
  );

  setReducedMotion(true);
  clock += 100;
  gToggle.draw(fakeCtx);
  assert.deepEqual(
    drawn,
    ["/lumen-crystal.gif", "/lumen-crystal.png"],
    "switches immediately to still image on runtime reduced-motion toggle",
  );

  clock += GREETING_END * 1000;
  gToggle.draw(fakeCtx);
  assert.equal(gToggle.done, true);
  assert.equal(completed, 1, "onComplete still fires after runtime toggle");
});
