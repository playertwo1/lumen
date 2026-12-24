// Regression tests for settings.css scoping and Hub token alignment:
// - settings.css must not leak bare element/class selectors or legacy :root tokens
//   into Hub Flow pages outside #settings-root.
// - .palette is mounted on document.body (colors.ts) and must stay styled via
//   body.settings-window .palette.
// - hub.css must enforce global [hidden] { display: none !important; } and use
//   --hub-accent for active settings switches.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const tokensCss = readFileSync(resolve(here, "../src/tokens.css"), "utf8");
const settingsCss = readFileSync(
  resolve(here, "../src/settings/settings.css"),
  "utf8",
);
const hubCss = readFileSync(resolve(here, "../src/hub/hub.css"), "utf8");
const pillCss = readFileSync(resolve(here, "../src/pill/pill.css"), "utf8");
const styleCss = readFileSync(resolve(here, "../src/style.css"), "utf8");

/** Strip block comments so regex checks only inspect active CSS. */
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Split a CSS selector list on top-level commas (ignoring commas inside :is(...)). */
function splitSelectorList(prelude) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < prelude.length; i++) {
    const ch = prelude[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      const trimmed = prelude.slice(start, i).trim();
      if (trimmed) parts.push(trimmed);
      start = i + 1;
    }
  }
  const tail = prelude.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

/** Extract top-level and @media-nested selector strings from a stylesheet. */
function extractSelectors(css) {
  const clean = stripComments(css);
  const selectors = [];
  let i = 0;
  function parseBlock() {
    while (i < clean.length) {
      while (i < clean.length && /\s/.test(clean[i])) i++;
      if (i >= clean.length || clean[i] === "}") {
        i++;
        return;
      }
      if (clean.startsWith("@import", i)) {
        const end = clean.indexOf(";", i);
        i = end < 0 ? clean.length : end + 1;
        continue;
      }
      const start = i;
      while (i < clean.length && clean[i] !== "{" && clean[i] !== "}") i++;
      if (i >= clean.length || clean[i] === "}") {
        i++;
        return;
      }
      const prelude = clean.slice(start, i).trim();
      i++; // consume '{'
      if (prelude.startsWith("@media")) {
        parseBlock();
      } else {
        // Consume declaration block
        let depth = 1;
        while (i < clean.length && depth > 0) {
          if (clean[i] === "{") depth++;
          else if (clean[i] === "}") depth--;
          i++;
        }
        for (const sel of splitSelectorList(prelude)) {
          selectors.push(sel);
        }
      }
    }
  }
  parseBlock();
  return selectors;
}

test("settings.css scopes all element, layout, and control selectors under #settings-root or body.settings-window .palette", () => {
  const selectors = extractSelectors(settingsCss);
  assert.ok(selectors.length > 30, "expected settings.css to contain rules");

  const allowedGlobal = new Set([":root", "*", "body.settings-window"]);
  for (const sel of selectors) {
    if (allowedGlobal.has(sel)) continue;
    const isScopedRoot =
      sel === "#settings-root" ||
      sel.startsWith("#settings-root ") ||
      /^html\[dir="rtl"\]\s+#settings-root\b/.test(sel);
    const isScopedPalette =
      sel === "body.settings-window .palette" ||
      sel.startsWith("body.settings-window .palette ");

    assert.ok(
      isScopedRoot || isScopedPalette,
      `unscoped selector in settings.css: "${sel}"`,
    );
  }
});

test("settings.css keeps only color-scheme: dark on :root and inherits color tokens from tokens.css", () => {
  const clean = stripComments(settingsCss);
  assert.match(
    clean,
    /^@import\s+["']\.\.\/tokens\.css["'];/m,
    "expected settings.css to import ../tokens.css",
  );

  const rootMatch = clean.match(/:root\s*\{([^}]*)\}/);
  assert.ok(rootMatch, "expected :root block in settings.css");
  assert.match(rootMatch[1], /color-scheme\s*:\s*dark/);
  assert.doesNotMatch(
    rootMatch[1],
    /--(font|mono|ink|dim|dim-2|bg|card|hairline|green|red|amber)\s*:/,
    "legacy custom properties must not live on :root",
  );

  const settingsRootMatch = clean.match(/#settings-root\s*\{([^}]*)\}/);
  assert.ok(settingsRootMatch, "expected #settings-root block in settings.css");
  for (const token of [
    "--font",
    "--mono",
    "--ink",
    "--dim",
    "--dim-2",
    "--bg",
    "--card",
    "--green",
    "--red",
    "--amber",
  ]) {
    assert.ok(
      !settingsRootMatch[1].includes(`${token}:`),
      `expected ${token} to be inherited from tokens.css rather than shadowed on #settings-root`,
    );
  }
});

test("tokens.css defines --font starting with Inter, aliases --hub-font, and preserves multilingual and mono stacks", () => {
  const clean = stripComments(tokensCss);
  const rootMatch = clean.match(/:root\s*\{([^}]*)\}/);
  assert.ok(rootMatch, "expected :root block in tokens.css");

  const fontMatch = rootMatch[1].match(/--font\s*:\s*([^;]+);/);
  assert.ok(fontMatch, "expected --font declaration in tokens.css");
  assert.match(
    fontMatch[1].trim(),
    /^"Inter"\s*,\s*"Segoe UI Variable Text"\s*,\s*"Segoe UI"\s*,/,
    "expected --font to start with Inter followed by Segoe UI fallbacks",
  );
  for (const fallback of [
    '"Nirmala UI"',
    '"Microsoft YaHei UI"',
    '"Noto Sans Devanagari"',
    '"Noto Sans Bengali"',
    '"Noto Sans Arabic"',
    '"Noto Sans CJK SC"',
  ]) {
    assert.ok(
      fontMatch[1].includes(fallback),
      `expected --font to preserve multilingual fallback ${fallback}`,
    );
  }

  assert.match(
    rootMatch[1],
    /--hub-font\s*:\s*var\(\s*--font\s*\)\s*;/,
    "expected --hub-font to alias var(--font) in tokens.css",
  );
  assert.match(
    rootMatch[1],
    /--mono\s*:\s*"Cascadia Mono"\s*,\s*"Consolas"\s*,\s*ui-monospace\s*,\s*monospace\s*;/,
    "expected --mono to preserve monospace stack in tokens.css",
  );
});

test("pill.css imports tokens.css, uses var(--font) without hardcoded system-ui, and keeps tabular-nums on .clock", () => {
  const clean = stripComments(pillCss);
  assert.match(
    clean,
    /^@import\s+["']\.\.\/tokens\.css["'];/m,
    "expected pill.css to import ../tokens.css",
  );
  assert.doesNotMatch(
    clean,
    /\bsystem-ui\b/,
    "expected pill.css to contain zero hardcoded system-ui font stacks",
  );
  assert.match(
    clean,
    /var\(\s*--font\s*\)/,
    "expected pill.css to consume var(--font)",
  );

  const clockMatch = clean.match(/\.clock\s*\{([^}]*)\}/);
  assert.ok(clockMatch, "expected .clock rule in pill.css");
  assert.match(clockMatch[1], /font\s*:[^;]*var\(\s*--font\s*\)/);
  assert.match(clockMatch[1], /font-variant-numeric\s*:\s*tabular-nums/);
});

test("style.css imports tokens.css and assigns var(--font) on html, body", () => {
  const clean = stripComments(styleCss);
  assert.match(
    clean,
    /^@import\s+["']\.\/tokens\.css["'];/m,
    "expected style.css to import ./tokens.css",
  );
  const bodyMatch = clean.match(/html\s*,\s*body\s*\{([^}]*)\}/);
  assert.ok(bodyMatch, "expected html, body rule in style.css");
  assert.match(bodyMatch[1], /font-family\s*:\s*var\(\s*--font\s*\)/);
});

test("settings.css keeps .palette styled outside #settings-root for body-mounted color picker", () => {
  const selectors = extractSelectors(settingsCss);
  assert.ok(selectors.includes("body.settings-window .palette"));
  assert.ok(selectors.includes("body.settings-window .palette .swatch"));
  assert.ok(selectors.includes("body.settings-window .palette .swatch.on"));
  assert.ok(selectors.includes("body.settings-window .palette .reset"));
  assert.ok(
    selectors.includes("body.settings-window .palette .reset:focus-visible"),
    "expected scoped body.settings-window .palette .reset:focus-visible selector",
  );
  const clean = stripComments(settingsCss);
  const focusRingRule = clean.match(
    /body\.settings-window\s+\.palette\s+\.swatch:focus-visible\s*,\s*body\.settings-window\s+\.palette\s+\.reset:focus-visible\s*\{([^}]*)\}/,
  );
  assert.ok(
    focusRingRule,
    "expected .reset:focus-visible to share the focus ring rule with .swatch:focus-visible",
  );
  assert.match(focusRingRule[1], /var\(--focus-ring-width\)/);
  assert.match(focusRingRule[1], /var\(--focus-ring-color\)/);
  assert.match(focusRingRule[1], /var\(--focus-ring-offset\)/);
  for (const sel of selectors) {
    assert.ok(
      !sel.includes("#settings-root") || !sel.includes(".palette"),
      `.palette must not be scoped under #settings-root: "${sel}"`,
    );
  }
});

test("settings.css uses 10px control radius, Inter --hub-font, and copper-amber accent on .switch.on", () => {
  const clean = stripComments(settingsCss);
  const rootBlock = clean.match(/#settings-root\s*\{([^}]*)\}/);
  assert.ok(rootBlock, "expected #settings-root rule");
  // --font comes from tokens.css (Inter, aliased as --hub-font) and is inherited, not shadowed here.
  assert.doesNotMatch(rootBlock[1], /--font\s*:/);
  assert.match(
    stripComments(
      readFileSync(new URL("../src/tokens.css", import.meta.url), "utf8"),
    ),
    /--hub-font\s*:\s*var\(--font\)/,
  );

  const btnMatch = clean.match(/#settings-root\s+button\s*\{([^}]*)\}/);
  assert.ok(btnMatch, "expected #settings-root button rule");
  assert.match(btnMatch[1], /border-radius\s*:\s*10px/);

  const selectMatch = clean.match(/#settings-root\s+select\s*\{([^}]*)\}/);
  assert.ok(selectMatch, "expected #settings-root select rule");
  assert.match(selectMatch[1], /border-radius\s*:\s*(10px|var\(--radius-md\))/);

  const switchOnMatch = clean.match(
    /#settings-root\s+\.switch\.on\s*\{([^}]*)\}/,
  );
  assert.ok(switchOnMatch, "expected #settings-root .switch.on rule");
  assert.match(switchOnMatch[1], /background\s*:\s*var\(--hub-accent\)/i);
});

test("hub.css restores global [hidden] hiding and removes #settings-root-only [hidden]", () => {
  const clean = stripComments(hubCss);
  assert.match(
    clean,
    /(?:^|\n)\[hidden\]\s*\{\s*display\s*:\s*none\s*!important\s*;\s*\}/,
    "expected global [hidden] { display: none !important; } in hub.css",
  );
  assert.doesNotMatch(
    clean,
    /\.hub-page\s+#settings-root\s+\[hidden\]/,
    "expected #settings-root-only [hidden] rule to be removed",
  );
});

test("style.css defines global [hidden] reset and omits redundant per-selector [hidden] rules", () => {
  const styleCss = readFileSync(
    new URL("../src/style.css", import.meta.url),
    "utf8",
  );
  const clean = stripComments(styleCss);
  assert.match(
    clean,
    /(?:^|\n)\[hidden\]\s*\{\s*display\s*:\s*none\s*!important\s*;\s*\}/,
    "expected global [hidden] { display: none !important; } in style.css",
  );
  assert.doesNotMatch(
    clean,
    /\.[a-z0-9_-]+\[hidden\]\s*\{\s*display\s*:\s*none\s*;\s*\}/i,
    "expected redundant per-selector [hidden] { display: none; } rules to be removed from style.css",
  );
});

test("hub.css aligns embedded settings toggles to the right and colors .switch.on with --hub-accent", () => {
  const clean = stripComments(hubCss);
  const switchOnMatch = clean.match(
    /\.hub-page\s+#settings-root\s+button\.switch\.on\s*\{([^}]*)\}/,
  );
  assert.ok(
    switchOnMatch,
    "expected .hub-page #settings-root button.switch.on rule",
  );
  assert.match(switchOnMatch[1], /background\s*:\s*var\(--hub-accent\)/);
  assert.doesNotMatch(switchOnMatch[1], /var\(--hub-green\)/);

  const labelRule = clean.match(
    /\.hub-page\s+#settings-root\s+\.row\s*>\s*label(?::not\(:empty\))?\s*\{[^}]*margin-inline-end\s*:\s*auto/,
  );
  assert.ok(
    labelRule,
    "expected settings row label to push trailing controls to the inline end",
  );
});

test("settings.css styles .hint.provider-hint with logical margin-inline-start and resets it below 720px", () => {
  const clean = stripComments(settingsCss);
  const pageChatTs = readFileSync(
    resolve(here, "../src/settings/page-chat.ts"),
    "utf8",
  );

  assert.doesNotMatch(
    pageChatTs,
    /margin\s*:\s*-4px\s+0\s+0\s+144px/,
    "page-chat.ts must not hardcode inline margin on provider hint",
  );
  assert.match(
    pageChatTs,
    /class\s*:\s*"hint provider-hint"/,
    "page-chat.ts must use semantic hint provider-hint class",
  );

  const mediaStart = clean.indexOf("@media (max-width: 720px)");
  assert.notEqual(mediaStart, -1, "expected @media (max-width: 720px)");
  const beforeMedia = clean.slice(0, mediaStart);
  const mediaBlock = clean.slice(mediaStart);

  assert.match(
    beforeMedia,
    /#settings-root\s+\.hint\.provider-hint\s*\{[^}]*margin-inline-start\s*:\s*144px/,
    "expected #settings-root .hint.provider-hint with margin-inline-start: 144px",
  );
  assert.match(
    mediaBlock,
    /#settings-root\s+\.hint\.provider-hint\s*\{[^}]*margin-inline-start\s*:\s*0/,
    "expected #settings-root .hint.provider-hint to reset margin-inline-start to 0 inside @media (max-width: 720px)",
  );
});

test("settings.css scopes flex-column spacing rules for .fala-instrucoes and .mochi-permissions", () => {
  const clean = stripComments(settingsCss);
  const match = clean.match(
    /#settings-root\s+\.fala-instrucoes\s*,\s*#settings-root\s+\.mochi-permissions\s*\{([^}]*)\}/,
  );
  assert.ok(
    match,
    "expected scoped #settings-root .fala-instrucoes and #settings-root .mochi-permissions rule",
  );
  assert.match(match[1], /display\s*:\s*flex/);
  assert.match(match[1], /flex-direction\s*:\s*column/);
  assert.match(match[1], /gap\s*:\s*10px/);
});

test("a regra geral de botão do Hub não vence .switch, .primary e .danger (exclusões só em :where)", () => {
  const css = readFileSync(
    new URL("../src/hub/hub.css", import.meta.url),
    "utf8",
  );
  assert.ok(css.includes(".hub-page #settings-root button:where(:not("));
  assert.ok(!css.includes(".hub-page #settings-root button:not(."));
});
