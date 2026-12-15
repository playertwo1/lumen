// Static CSS drift guard for the Tabular Time Rule and 11px typography floor (DESIGN.md):
// enforces font-variant-numeric: tabular-nums on audited live timestamps, countdowns, and
// counters across Big Panel, Hub, and Island, rejects CSS `font` shorthand resets after
// `tabular-nums`, and blocks any font-size below 11px in windows/src/style.css.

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

function parseRules(css) {
  const clean = stripComments(css);
  const rules = [];
  const ruleRegex = /([^{}]+)\{([^{}]*)\}/g;
  for (const match of clean.matchAll(ruleRegex)) {
    const rawSelector = match[1].trim();
    const body = match[2];
    const selectors = rawSelector
      .split(",")
      .map((s) => s.trim().replace(/\s+/g, " "))
      .filter(Boolean);
    rules.push({ rawSelector, selectors, body });
  }
  return rules;
}

function splitDeclarations(body) {
  return body
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const colonIdx = part.indexOf(":");
      if (colonIdx === -1) return null;
      return {
        prop: part.slice(0, colonIdx).trim().toLowerCase(),
        value: part.slice(colonIdx + 1).trim(),
      };
    })
    .filter(Boolean);
}

function assertEffectiveTabularNums(file, selector) {
  const rules = parseRules(readSrc(file));
  const matching = rules.filter((r) => r.selectors.includes(selector));
  assert.ok(matching.length > 0, `expected selector "${selector}" in ${file}`);

  let effectiveTabular = false;
  for (const rule of matching) {
    for (const decl of splitDeclarations(rule.body)) {
      if (decl.prop === "font") {
        // CSS `font` shorthand resets `font-variant-numeric` to `normal`.
        effectiveTabular = false;
      } else if (decl.prop === "font-variant-numeric") {
        effectiveTabular = /\btabular-nums\b/i.test(decl.value);
      }
    }
  }

  assert.equal(
    effectiveTabular,
    true,
    `expected "${selector}" in ${file} to resolve with font-variant-numeric: tabular-nums (not omitted or reset by a later font shorthand)`,
  );
}

test("Big Panel numeric selectors in painel/painel.css declare tabular-nums after font shorthand", () => {
  const selectors = [
    ".pn-time",
    ".pn-chat-time",
    ".pn-wtime",
    ".pn-cota-reset",
    ".pn-q-when",
  ];
  for (const selector of selectors) {
    assertEffectiveTabularNums("painel/painel.css", selector);
  }
});

test("Hub numeric selectors in hub/hub.css declare tabular-nums without font shorthand resets", () => {
  const selectors = [
    ".hub-big-number b",
    ".hub-stat b",
    ".tasks-google-event-time",
    ".vg-alert-time",
  ];
  for (const selector of selectors) {
    assertEffectiveTabularNums("hub/hub.css", selector);
  }
});

test("Island numeric selectors in style.css declare tabular-nums including card overrides", () => {
  const selectors = [
    ".int-ago",
    ".int-time",
    ".recap-meta .n",
    ".ag-count",
    ".ag-when",
    ".wa-card .int-ago",
    ".mail-card .int-ago",
  ];
  for (const selector of selectors) {
    assertEffectiveTabularNums("style.css", selector);
  }
});

test("no rule in painel.css, hub.css, or style.css resets tabular-nums with a trailing font shorthand", () => {
  const stylesheets = ["painel/painel.css", "hub/hub.css", "style.css"];
  const violations = [];

  for (const file of stylesheets) {
    const rules = parseRules(readSrc(file));
    const seenBySelector = new Map();

    for (const rule of rules) {
      const decls = splitDeclarations(rule.body);
      let sawTabularInRule = false;
      for (const decl of decls) {
        if (
          decl.prop === "font-variant-numeric" &&
          /\btabular-nums\b/i.test(decl.value)
        ) {
          sawTabularInRule = true;
        } else if (decl.prop === "font" && sawTabularInRule) {
          violations.push(
            `${file}: "${rule.rawSelector}" has font shorthand after font-variant-numeric: tabular-nums`,
          );
        }
      }

      for (const sel of rule.selectors) {
        const hadTabular = seenBySelector.get(sel) === true;
        let state = hadTabular;
        for (const decl of decls) {
          if (decl.prop === "font") state = false;
          else if (decl.prop === "font-variant-numeric") {
            state = /\btabular-nums\b/i.test(decl.value);
          }
        }
        if (hadTabular && !state) {
          violations.push(
            `${file}: later rule for "${sel}" resets tabular-nums via font shorthand`,
          );
        }
        seenBySelector.set(sel, state);
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found font shorthand reset(s) after tabular-nums:\n${violations.join("\n")}`,
  );
});

test("windows/src/style.css enforces the 11px minimum typography floor", () => {
  const css = stripComments(readSrc("style.css"));
  const violations = [];

  for (const rule of parseRules(css)) {
    for (const decl of splitDeclarations(rule.body)) {
      if (decl.prop === "font-size") {
        const m = decl.value.match(/^([0-9.]+)px\b/i);
        if (m && Number.parseFloat(m[1]) < 11) {
          violations.push(`${rule.rawSelector} -> font-size: ${decl.value}`);
        }
      } else if (decl.prop === "font") {
        const m = decl.value.match(
          /\b([0-9.]+)px(?:\s*\/\s*[0-9.]+(?:px|em|rem|%)?)?\b/i,
        );
        if (m && Number.parseFloat(m[1]) < 11) {
          violations.push(`${rule.rawSelector} -> font: ${decl.value}`);
        }
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found font size(s) below the 11px floor in windows/src/style.css:\n${violations.join("\n")}`,
  );
});
