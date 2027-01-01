// Regression test for Island WhatsApp (.hub-state*) and Fala (.fala-prepared-*,
// .fala-snooze-presets) CSS rules in windows/src/style.css.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const styleCss = readFileSync(
  new URL("../src/style.css", import.meta.url),
  "utf8",
);

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function findRuleBody(css, selectorPattern) {
  const clean = stripComments(css);
  const ruleRegex = /([^{}]+)\{([^{}]*)\}/g;
  for (const match of clean.matchAll(ruleRegex)) {
    const selector = match[1].trim();
    if (selectorPattern.test(selector)) {
      return match[2];
    }
  }
  return null;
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

test("style.css defines WhatsApp Island .hub-state*, .hub-state-spinner, and @keyframes hub-state-spin", () => {
  const hubState = findRuleBody(styleCss, /^\.hub-state$/);
  assert.ok(hubState, "style.css must define .hub-state");
  assert.match(hubState, /background\s*:\s*var\(--hub-surface\)\s*;/);
  assert.match(hubState, /border\s*:\s*1px\s+solid\s+var\(--hub-line\)\s*;/);

  const hubStateLoading = findRuleBody(styleCss, /^\.hub-state-loading$/);
  assert.ok(hubStateLoading, "style.css must define .hub-state-loading");

  const hubStateError = findRuleBody(styleCss, /^\.hub-state-error$/);
  assert.ok(hubStateError, "style.css must define .hub-state-error");
  assert.match(hubStateError, /border-color\s*:/);

  const hubStateEmpty = findRuleBody(styleCss, /^\.hub-state-empty$/);
  assert.ok(hubStateEmpty, "style.css must define .hub-state-empty");

  const hubStateCompact = findRuleBody(styleCss, /^\.hub-state-compact$/);
  assert.ok(hubStateCompact, "style.css must define .hub-state-compact");
  assert.match(hubStateCompact, /padding\s*:/);

  const spinner = findRuleBody(styleCss, /^\.hub-state-spinner$/);
  assert.ok(spinner, "style.css must define .hub-state-spinner");
  assert.match(spinner, /width\s*:/);
  assert.match(spinner, /height\s*:/);
  assert.match(spinner, /border-radius\s*:\s*50%\s*;/);
  assert.match(
    spinner,
    /border\s*:\s*2px\s+solid\s+var\(--hub-line-strong\)\s*;/,
  );
  assert.match(spinner, /border-top-color\s*:\s*var\(--hub-accent\)\s*;/);
  assert.match(spinner, /animation\s*:\s*hub-state-spin\b/);

  const clean = stripComments(styleCss);
  assert.match(
    clean,
    /@keyframes\s+hub-state-spin\s*\{\s*to\s*\{\s*transform\s*:\s*rotate\(\s*360deg\s*\)\s*;\s*\}\s*\}/,
    "style.css must define @keyframes hub-state-spin",
  );
});

test("style.css disables .hub-state-spinner animation under prefers-reduced-motion: reduce", () => {
  const reduced = extractReducedMotionBlocks(styleCss).join("\n");
  const spinnerReduced =
    reduced.match(/\.hub-state-spinner\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(
    spinnerReduced,
    "style.css reduced-motion must override .hub-state-spinner",
  );
  assert.match(spinnerReduced, /animation\s*:\s*none\s*;/);
  assert.doesNotMatch(
    spinnerReduced,
    /display\s*:\s*none\s*;/,
    ".hub-state-spinner must stay visible as a static indicator",
  );
});

test("style.css defines Fala prepared rows and snooze presets layout rules", () => {
  const preparedList = findRuleBody(styleCss, /^\.fala-prepared-list$/);
  assert.ok(preparedList, "style.css must define .fala-prepared-list");
  assert.match(preparedList, /display\s*:\s*flex\s*;/);
  assert.match(preparedList, /flex-direction\s*:\s*column\s*;/);
  assert.match(preparedList, /gap\s*:/);

  const preparedRow = findRuleBody(styleCss, /^\.fala-prepared-row$/);
  assert.ok(preparedRow, "style.css must define .fala-prepared-row");
  assert.match(preparedRow, /display\s*:\s*flex\s*;/);
  assert.match(preparedRow, /align-items\s*:\s*center\s*;/);
  assert.match(preparedRow, /min-width\s*:\s*0\s*;/);

  const preparedTitle = findRuleBody(styleCss, /^\.fala-prepared-title$/);
  assert.ok(preparedTitle, "style.css must define .fala-prepared-title");
  assert.match(preparedTitle, /min-width\s*:\s*0\s*;/);
  assert.match(preparedTitle, /overflow\s*:\s*hidden\s*;/);
  assert.match(preparedTitle, /text-overflow\s*:\s*ellipsis\s*;/);

  const snoozePresets = findRuleBody(styleCss, /^\.fala-snooze-presets$/);
  assert.ok(snoozePresets, "style.css must define .fala-snooze-presets");
  assert.match(
    snoozePresets,
    /border-top\s*:\s*1px\s+solid\s+var\(--hub-line\)\s*;/,
  );
});
