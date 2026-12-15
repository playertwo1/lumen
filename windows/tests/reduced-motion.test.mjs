// Reduced motion (src/core/motion.ts): Mochi keeps his colour, eyes and badge but
// stops bouncing, breathing, hopping and throwing particles, and his frame loop
// goes idle instead of running for ever.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const { BotEngine } = await import("../src/mochi/engine.ts");
const { setReducedMotion, scrollIntoViewRespectingMotion } = await import(
  "../src/core/motion.ts"
);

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

  for (const htmlFile of ["lumen.html", "mochi.html"]) {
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
