import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const tokensCss = readFileSync(
  new URL("../src/tokens.css", import.meta.url),
  "utf8",
);
const styleCss = readFileSync(
  new URL("../src/style.css", import.meta.url),
  "utf8",
);
const settingsCss = readFileSync(
  new URL("../src/settings/settings.css", import.meta.url),
  "utf8",
);
const hubCss = readFileSync(
  new URL("../src/hub/hub.css", import.meta.url),
  "utf8",
);
const painelCss = readFileSync(
  new URL("../src/painel/painel.css", import.meta.url),
  "utf8",
);

function parseTokens(css) {
  const map = new Map();
  const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
  assert.ok(rootMatch, "tokens.css must define a :root block");
  for (const [, name, raw] of rootMatch[1].matchAll(
    /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi,
  )) {
    map.set(name, raw.trim());
  }
  return map;
}

function resolveColor(tokens, value) {
  let v = value.trim();
  for (let i = 0; i < 4; i++) {
    const m = v.match(/^var\(\s*(--[a-z0-9-]+)\s*\)$/i);
    if (!m) break;
    assert.ok(tokens.has(m[1]), `Token ${m[1]} must be defined in tokens.css`);
    v = tokens.get(m[1]);
  }
  return v;
}

function hexToRgb(hex) {
  const clean = hex.replace(/^#/, "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  assert.match(
    full,
    /^[0-9a-f]{6}$/i,
    `Expected 6-digit hex color, got ${hex}`,
  );
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function compositeOver(fgRgba, bgHex) {
  const [fr, fg, fb, a] = fgRgba;
  const [br, bg, bb] = hexToRgb(bgHex);
  return [
    Math.round(fr * a + br * (1 - a)),
    Math.round(fg * a + bg * (1 - a)),
    Math.round(fb * a + bb * (1 - a)),
  ];
}

function relativeLuminance([r, g, b]) {
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatio(rgbA, rgbB) {
  const l1 = relativeLuminance(rgbA);
  const l2 = relativeLuminance(rgbB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test("tokens.css is imported by style.css, settings.css, and hub.css with no conflicting :root blocks", () => {
  assert.match(styleCss, /^@import\s+["']\.\/tokens\.css["'];/m);
  assert.match(settingsCss, /^@import\s+["']\.\.\/tokens\.css["'];/m);
  assert.match(hubCss, /^@import\s+["']\.\.\/tokens\.css["'];/m);

  assert.doesNotMatch(styleCss, /:root\s*\{/);
  const settingsRoot = settingsCss.match(/:root\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(settingsRoot, /color-scheme\s*:\s*dark/);
  assert.doesNotMatch(settingsRoot, /--[\w-]+\s*:/);
  assert.doesNotMatch(hubCss, /:root\s*\{/);
});

test("all normal text tokens meet WCAG 2.2 AA (>= 4.5:1) on dark surfaces up to #232426", () => {
  const tokens = parseTokens(tokensCss);
  const surfaces = ["#141518", "#18191c", "#1f2024", "#232426"];
  const textTokens = [
    "--ink",
    "--ink-2",
    "--dim",
    "--dim-2",
    "--dim-3",
    "--dim-4",
    "--dim-5",
    "--red-text",
    "--green",
    "--green-2",
    "--amber",
    "--cyan",
    "--indigo",
    "--pink",
    "--hub-text",
    "--hub-body",
    "--hub-secondary",
    "--hub-muted",
    "--hub-accent",
    "--hub-green",
    "--hub-red",
    "--hub-danger",
  ];

  for (const name of textTokens) {
    const color = resolveColor(tokens, `var(${name})`);
    const fg = hexToRgb(color);
    for (const bg of surfaces) {
      const ratio = contrastRatio(fg, hexToRgb(bg));
      assert.ok(
        ratio >= 4.5,
        `${name} (${color}) on ${bg} has contrast ${ratio.toFixed(2)}:1 (< 4.5:1)`,
      );
    }
  }

  // .icon-btn uses --dim-4 over rgba(255, 255, 255, 0.07) on #141518
  const iconBtnBg = compositeOver([255, 255, 255, 0.07], "#141518");
  const iconBtnFg = hexToRgb(resolveColor(tokens, "var(--dim-4)"));
  const iconBtnRatio = contrastRatio(iconBtnFg, iconBtnBg);
  assert.ok(
    iconBtnRatio >= 4.5,
    `.icon-btn (--dim-4) contrast ${iconBtnRatio.toFixed(2)}:1 (< 4.5:1)`,
  );
});

test("accent buttons and .gw-error exceed 5.5:1 contrast", () => {
  const tokens = parseTokens(tokensCss);
  const onBright = hexToRgb(resolveColor(tokens, "var(--on-bright-accent)"));
  const danger = hexToRgb(resolveColor(tokens, "var(--hub-danger)"));

  const pairs = [
    [".plan-btn.primary", onBright, hexToRgb("#2f8cff")],
    [".dictate-btn.on", onBright, hexToRgb("#ff5f57")],
    [".ag-join", onBright, hexToRgb("#5b8def")],
    [".gw-error on #18191c", danger, hexToRgb("#18191c")],
  ];

  for (const [label, fg, bg] of pairs) {
    const ratio = contrastRatio(fg, bg);
    assert.ok(
      ratio > 5.5,
      `${label} has contrast ${ratio.toFixed(2)}:1 (<= 5.5:1)`,
    );
  }

  assert.doesNotMatch(
    hubCss,
    /#c0392b/i,
    "hub.css must not fall back to #c0392b",
  );
  assert.doesNotMatch(styleCss, /\.plan-today-note[^}]*#4d5159/i);
  assert.match(
    styleCss,
    /\.mail-plan\s+\.plan-btn\.primary\s*\{[^}]*color:\s*var\(--on-bright-accent\)/,
  );
  assert.match(
    styleCss,
    /\.dictate-btn\.on\s*\{[^}]*color:\s*var\(--on-bright-accent\)/,
  );
  assert.match(
    styleCss,
    /\.ag-join\s*\{[^}]*color:\s*var\(--on-bright-accent\)/,
  );
});

test("non-text control boundary tokens meet WCAG 2.2 SC 1.4.11 (>= 3.0:1)", () => {
  const tokens = parseTokens(tokensCss);
  const trackOff = hexToRgb(resolveColor(tokens, "var(--control-track-off)"));
  const controlBorder = hexToRgb(resolveColor(tokens, "var(--control-border)"));

  for (const bg of ["#141518", "#18191c"]) {
    const ratio = contrastRatio(trackOff, hexToRgb(bg));
    assert.ok(
      ratio >= 3.0,
      `--control-track-off on ${bg} has contrast ${ratio.toFixed(2)}:1 (< 3.0:1)`,
    );
  }
  const thumbRatio = contrastRatio(trackOff, hexToRgb("#ffffff"));
  assert.ok(
    thumbRatio >= 3.0,
    `--control-track-off vs #ffffff thumb has contrast ${thumbRatio.toFixed(2)}:1 (< 3.0:1)`,
  );

  for (const bg of ["#141518", "#18191c", "#1f2024"]) {
    const ratio = contrastRatio(controlBorder, hexToRgb(bg));
    assert.ok(
      ratio >= 3.0,
      `--control-border on ${bg} has contrast ${ratio.toFixed(2)}:1 (< 3.0:1)`,
    );
  }

  assert.match(
    painelCss,
    /\.pn-btn\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );
});

test("ticker uses accessible palette tokens instead of low-contrast hardcoded hex colors", () => {
  const tickerTs = readFileSync(
    new URL("../src/views/ticker.ts", import.meta.url),
    "utf8",
  );
  assert.match(tickerTs, /const DIM = "var\(--dim-5\)";/);
  assert.match(tickerTs, /check\.style\.color = "var\(--control-border\)";/);
  assert.doesNotMatch(tickerTs, /#6b7079/i);
  assert.doesNotMatch(tickerTs, /#454850/i);
});

test("painel .pn-row.on uses soft amber and GitHub CI chips meet WCAG 2.2 AA (>= 4.5:1)", () => {
  const rowOnBlock = painelCss.match(/\.pn-row\.on\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(
    rowOnBlock,
    /background:\s*var\(--hub-accent-soft\)/,
    ".pn-row.on must use var(--hub-accent-soft)",
  );
  assert.doesNotMatch(
    rowOnBlock,
    /rgba\(\s*34\s*,\s*197\s*,\s*94/,
    ".pn-row.on must not use legacy green selection tint",
  );

  const ciChipPairs = [
    [".pn-gh-chip.ci.ci-failure", "#fda4af", "#4c0f15"],
    [".pn-gh-chip.ci.ci-success", "#4ade80", "#0d2f1e"],
    [".pn-gh-chip.ci.ci-pending", "#fcd34d", "#3b2608"],
    [".pn-gh-chip.ci.ci-unknown", "#d1d5db", "#262930"],
  ];

  for (const [selector, fgHex, bgHex] of ciChipPairs) {
    const escaped = selector.replace(/\./g, "\\.");
    const block =
      painelCss.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`))?.[0] ?? "";
    assert.match(block, new RegExp(`color:\\s*${fgHex}`, "i"), selector);
    assert.match(block, new RegExp(`background:\\s*${bgHex}`, "i"), selector);
    const ratio = contrastRatio(hexToRgb(fgHex), hexToRgb(bgHex));
    assert.ok(
      ratio >= 4.5,
      `${selector} (${fgHex} on ${bgHex}) has contrast ${ratio.toFixed(2)}:1 (< 4.5:1)`,
    );
  }
});
