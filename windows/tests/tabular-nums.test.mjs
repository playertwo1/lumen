// Static CSS regression guard for The Tabular Time Rule (DESIGN.md):
// enforces font-variant-numeric: tabular-nums (placed after any `font`
// shorthand so it is not reset) on numeric selectors across Big Panel,
// Hub, and Island.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

function readSrc(relPath) {
  return readFileSync(resolve(srcDir, relPath), "utf8");
}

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

function parseDeclarations(ruleBody) {
  return ruleBody
    .split(";")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const colonIdx = entry.indexOf(":");
      if (colonIdx === -1) return null;
      return {
        prop: entry.slice(0, colonIdx).trim().toLowerCase(),
        value: entry.slice(colonIdx + 1).trim(),
      };
    })
    .filter(Boolean);
}

function assertTabularNumsAfterFontShorthand(css, file, label, pattern) {
  const body = findRuleBody(css, pattern);
  assert.ok(body, `expected ${label} rule in ${file}`);

  const declarations = parseDeclarations(body);
  let tabularIdx = -1;
  let lastFontShorthandIdx = -1;

  for (let i = 0; i < declarations.length; i++) {
    const { prop, value } = declarations[i];
    if (prop === "font") {
      lastFontShorthandIdx = i;
    } else if (
      prop === "font-variant-numeric" &&
      /\btabular-nums\b/i.test(value)
    ) {
      tabularIdx = i;
    }
  }

  assert.notEqual(
    tabularIdx,
    -1,
    `expected ${label} in ${file} to declare font-variant-numeric: tabular-nums`,
  );

  if (lastFontShorthandIdx !== -1) {
    assert.ok(
      tabularIdx > lastFontShorthandIdx,
      `expected font-variant-numeric: tabular-nums to appear after font shorthand in ${label} (${file})`,
    );
  }
}

test("Big Panel numeric selectors in painel.css declare tabular-nums after font shorthand", () => {
  const file = "painel/painel.css";
  const css = readSrc(file);
  const selectors = [
    [".pn-time", /^\.pn-time$/],
    [".pn-chat-time", /^\.pn-chat-time$/],
    [".pn-wtime", /^\.pn-wtime$/],
    [".pn-cota-top", /^\.pn-cota-top$/],
    [".pn-cota-reset", /^\.pn-cota-reset$/],
  ];

  for (const [label, pattern] of selectors) {
    assertTabularNumsAfterFontShorthand(css, file, label, pattern);
  }
});

test("Hub numeric selectors in hub.css declare tabular-nums after font shorthand", () => {
  const file = "hub/hub.css";
  const css = readSrc(file);
  const selectors = [
    [".hub-stat b", /^\.hub-stat\s+b$/],
    [".hub-stat .sub", /^\.hub-stat\s+\.sub$/],
    [".tasks-google-event-time", /^\.tasks-google-event-time$/],
  ];

  for (const [label, pattern] of selectors) {
    assertTabularNumsAfterFontShorthand(css, file, label, pattern);
  }
});

test("Island numeric selectors in style.css declare tabular-nums after font shorthand", () => {
  const file = "style.css";
  const css = readSrc(file);
  const selectors = [
    [".who .count", /^\.who\s+\.count$/],
    [".diff-head .tick-count", /^\.diff-head\s+\.tick-count$/],
    [".int-time", /^\.int-time$/],
    [".whatsnew-stat .v", /^\.whatsnew-stat\s+\.v$/],
    [".chat-todo-item-due", /^\.chat-todo-item-due$/],
    [".ag-count", /^\.ag-count$/],
  ];

  for (const [label, pattern] of selectors) {
    assertTabularNumsAfterFontShorthand(css, file, label, pattern);
  }
});
