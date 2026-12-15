// Shared keyboard focus indicator baseline (src/focus-tokens.css):
// verifies custom properties, two-color :focus-visible ring, forced-colors
// fallback, imports across all four entry stylesheets, contrast >= 3:1
// (WCAG 2.2 SC 1.4.11), and absence of unguarded outline suppressions.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

function readCss(relPath) {
  return readFileSync(resolve(srcDir, relPath), "utf8");
}

function hexToLuminance(hex) {
  const clean = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(clean.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA, hexB) {
  const la = hexToLuminance(hexA);
  const lb = hexToLuminance(hexB);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

test("focus-tokens.css defines shared tokens, global two-color :focus-visible, and forced-colors fallback", () => {
  const css = readCss("focus-tokens.css");

  assert.match(css, /--focus-ring-color:\s*#[0-9a-fA-F]{6}\s*;/);
  assert.match(css, /--focus-ring-width:\s*\d+px\s*;/);
  assert.match(css, /--focus-ring-offset:\s*\d+px\s*;/);
  assert.match(css, /--focus-ring-separator:\s*#[0-9a-fA-F]{6}\s*;/);

  assert.match(
    css,
    /:focus-visible\s*\{[\s\S]*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring-color\)/,
  );
  assert.match(
    css,
    /:focus-visible\s*\{[\s\S]*outline-offset:\s*var\(--focus-ring-offset\)/,
  );
  assert.match(
    css,
    /:focus-visible\s*\{[\s\S]*box-shadow:\s*0\s+0\s+0\s+var\(--focus-ring-offset\)\s+var\(--focus-ring-separator\)/,
  );
  assert.match(css, /@media\s*\(forced-colors:\s*active\)/);

  const ringColor = css.match(/--focus-ring-color:\s*(#[0-9a-fA-F]{6})/)?.[1];
  const sepColor = css.match(
    /--focus-ring-separator:\s*(#[0-9a-fA-F]{6})/,
  )?.[1];
  assert.ok(ringColor && sepColor);
  assert.equal(
    ringColor.toUpperCase(),
    "#E99A3D",
    `expected --focus-ring-color to be copper-amber #E99A3D, got ${ringColor}`,
  );

  // Outer ring against dark card surfaces (#141518, #18191c, #1f2024, #0b0c0e).
  for (const darkSurface of ["#0b0c0e", "#141518", "#18191c", "#1f2024"]) {
    assert.ok(
      contrastRatio(ringColor, darkSurface) >= 3,
      `expected ${ringColor} on ${darkSurface} to meet 3:1 contrast`,
    );
  }
  // Inner separator against light primary buttons (#f5f6f8, #ffffff) and outer ring.
  for (const lightSurface of ["#f5f6f8", "#ffffff"]) {
    assert.ok(
      contrastRatio(sepColor, lightSurface) >= 3,
      `expected ${sepColor} on ${lightSurface} to meet 3:1 contrast`,
    );
  }
  assert.ok(
    contrastRatio(ringColor, sepColor) >= 3,
    `expected ${ringColor} against ${sepColor} to meet 3:1 contrast`,
  );
});

test("no :focus-visible rule hardcodes banned teal, blue, indigo, purple, orange, or translucent white focus colors", () => {
  const files = [
    "style.css",
    "settings/settings.css",
    "hub/hub.css",
    "painel/painel.css",
    "pill/pill.css",
  ];
  const bannedFocusColor =
    /(#5eead4|#2dd4bf|#60a5fa|#818cf8|#8b93ff|#6e56cf|#8b5cf6|#c9a6ff|#2f8cff|#5b8def|#93c5fd|#a78bfa|#6366f1|#7c5cff|rgba\(\s*59\s*,\s*130\s*,\s*246\b|rgba\(\s*249\s*,\s*115\s*,\s*22\b|rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*0?\.5\s*\))/i;

  for (const file of files) {
    const css = readCss(file).replace(/\/\*[\s\S]*?\*\//g, "");
    const ruleRegex = /([^{}]+)\{([^{}]*)\}/g;
    for (const match of css.matchAll(ruleRegex)) {
      const selector = match[1].trim();
      const body = match[2];
      if (!selector.includes(":focus-visible")) continue;
      assert.doesNotMatch(
        body,
        bannedFocusColor,
        `Banned hardcoded focus color in ${file} on selector: ${selector}`,
      );
    }
  }

  const cleanStyle = readCss("style.css").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const selector of [
    ".ag-join:focus-visible",
    ".ag-day-btn:focus-visible",
    ".ag-nav:focus-visible",
    ".plan-today-line:focus-visible",
  ]) {
    assert.ok(
      !cleanStyle.includes(selector),
      `style.css must not override ${selector}; it should inherit focus-tokens.css`,
    );
  }
});

test("all four entry stylesheets import focus-tokens.css at the top", () => {
  const entries = [
    ["style.css", '@import "./focus-tokens.css";'],
    ["settings/settings.css", '@import "../focus-tokens.css";'],
    ["hub/hub.css", '@import "../focus-tokens.css";'],
    ["painel/painel.css", '@import "../focus-tokens.css";'],
  ];
  for (const [file, expectedImport] of entries) {
    const css = readCss(file);
    assert.ok(
      css.trimStart().startsWith(expectedImport),
      `${file} should start with ${expectedImport}`,
    );
  }
});

test("painel.css .pn :focus-visible references shared focus tokens", () => {
  const css = readCss("painel/painel.css");
  assert.match(
    css,
    /\.pn\s+:focus-visible\s*\{[\s\S]*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring-color\)/,
  );
  assert.match(
    css,
    /\.pn\s+:focus-visible\s*\{[\s\S]*outline-offset:\s*var\(--focus-ring-offset\)/,
  );
});

test("hub.css .hub-search:focus-within references shared focus tokens", () => {
  const css = readCss("hub/hub.css");
  assert.match(
    css,
    /\.hub-search:focus-within\s*\{[^}]*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring-color\)/,
  );
  assert.match(
    css,
    /\.hub-search:focus-within\s*\{[^}]*outline-offset:\s*var\(--focus-ring-offset\)/,
  );
  assert.match(
    css,
    /\.hub-search:focus-within\s*\{[^}]*box-shadow:\s*0\s+0\s+0\s+var\(--focus-ring-offset\)\s+var\(--focus-ring-separator\)/,
  );
});

test("no interactive control has unguarded outline: none or outline: 0 across the four stylesheets", () => {
  // Only composite wrapper inputs with a compliant :focus-within ring
  // (.hub-search-input:focus) may suppress outline.
  const allowedByFile = {
    "style.css": [],
    "settings/settings.css": [],
    "painel/painel.css": [],
    "pill/pill.css": [],
    "hub/hub.css": [".hub-search-input:focus"],
  };

  for (const [file, allowedSelectors] of Object.entries(allowedByFile)) {
    const css = readCss(file);
    const ruleRegex = /([^{}]+)\{([^{}]*)\}/g;
    for (const match of css.matchAll(ruleRegex)) {
      const selector = match[1].trim();
      const body = match[2];
      if (/outline\s*:\s*(none|0)\b/i.test(body)) {
        const isAllowed = allowedSelectors.some((allowed) =>
          selector.includes(allowed),
        );
        assert.ok(
          isAllowed,
          `Unexpected outline suppression in ${file} on selector: ${selector}`,
        );
      }
    }
  }
});

test("no stylesheet relying on global :focus-visible uses all: unset", () => {
  // painel/painel.css defines a higher-specificity `.pn :focus-visible` rule
  // to restore focus rings after `all: unset`. The other entry stylesheets
  // rely on the global `:focus-visible` baseline from focus-tokens.css, which
  // `all: unset` at equal specificity (e.g. `.kb-cite`) would override.
  for (const file of ["style.css", "settings/settings.css", "hub/hub.css"]) {
    const css = readCss(file);
    const ruleRegex = /([^{}]+)\{([^{}]*)\}/g;
    for (const match of css.matchAll(ruleRegex)) {
      const selector = match[1].trim();
      const body = match[2];
      assert.ok(
        !/\ball\s*:\s*unset\b/i.test(body),
        `Unexpected \`all: unset\` in ${file} on selector: ${selector}`,
      );
    }
  }
});

test("pill.css imports focus-tokens.css and does not override :focus-visible with custom low-contrast outlines", () => {
  const css = readCss("pill/pill.css");
  assert.ok(
    css.trimStart().startsWith('@import "../focus-tokens.css";'),
    "pill/pill.css should import ../focus-tokens.css at the top",
  );
  assert.doesNotMatch(
    css,
    /\.pbtn:focus-visible/,
    "pill/pill.css should inherit the shared two-color :focus-visible ring",
  );
});

test("lumen.html imports focus-tokens.css and targets.css without outline suppression", () => {
  for (const htmlFile of ["../lumen.html"]) {
    const html = readCss(htmlFile);
    assert.match(
      html,
      /<link\s+rel="stylesheet"\s+href="\/src\/focus-tokens\.css"\s*\/?>/,
      `${htmlFile} should import /src/focus-tokens.css`,
    );
    assert.match(
      html,
      /<link\s+rel="stylesheet"\s+href="\/src\/core\/targets\.css"\s*\/?>/,
      `${htmlFile} should import /src/core/targets.css`,
    );
    assert.doesNotMatch(
      html,
      /outline\s*:\s*(none|0)\b/i,
      `${htmlFile} must not suppress focus outlines`,
    );
  }
});
