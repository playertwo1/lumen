import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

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
const pillCss = readFileSync(
  new URL("../src/pill/pill.css", import.meta.url),
  "utf8",
);
const companionPopoverCss = readFileSync(
  new URL("../src/views/companion-popover.css", import.meta.url),
  "utf8",
);
const esperandoVoceCss = readFileSync(
  new URL("../src/views/esperando-voce.css", import.meta.url),
  "utf8",
);
const focusTokensCss = readFileSync(
  new URL("../src/focus-tokens.css", import.meta.url),
  "utf8",
);
const motionTokensCss = readFileSync(
  new URL("../src/motion-tokens.css", import.meta.url),
  "utf8",
);
const targetsCss = readFileSync(
  new URL("../src/core/targets.css", import.meta.url),
  "utf8",
);
const userErrorCss = readFileSync(
  new URL("../src/user-error.css", import.meta.url),
  "utf8",
);
const tickerTs = readFileSync(
  new URL("../src/views/ticker.ts", import.meta.url),
  "utf8",
);
const musicTs = readFileSync(
  new URL("../src/views/music.ts", import.meta.url),
  "utf8",
);
const spotifyTs = readFileSync(
  new URL("../src/views/spotify.ts", import.meta.url),
  "utf8",
);
const githubTs = readFileSync(
  new URL("../src/core/github.ts", import.meta.url),
  "utf8",
);
const pageIntegrationsTs = readFileSync(
  new URL("../src/settings/page-integrations.ts", import.meta.url),
  "utf8",
);

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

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

test("tokens.css is imported by style.css, settings.css, hub.css, painel.css, and pill.css with no conflicting :root blocks", () => {
  assert.match(styleCss, /^@import\s+["']\.\/tokens\.css["'];/m);
  assert.match(settingsCss, /^@import\s+["']\.\.\/tokens\.css["'];/m);
  assert.match(hubCss, /^@import\s+["']\.\.\/tokens\.css["'];/m);
  assert.match(painelCss, /^@import\s+["']\.\.\/tokens\.css["'];/m);
  assert.match(pillCss, /^@import\s+["']\.\.\/tokens\.css["'];/m);

  assert.doesNotMatch(styleCss, /:root\s*\{/);
  const settingsRoot = settingsCss.match(/:root\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(settingsRoot, /color-scheme\s*:\s*dark/);
  assert.doesNotMatch(settingsRoot, /--[\w-]+\s*:/);
  assert.doesNotMatch(hubCss, /:root\s*\{/);
  assert.doesNotMatch(painelCss, /:root\s*\{/);
  assert.doesNotMatch(pillCss, /:root\s*\{/);
});

test("feature stylesheets do not shadow tokens.css color variables in scoped blocks", () => {
  const tokens = parseTokens(tokensCss);
  const colorTokenNames = [...tokens.entries()]
    .filter(([, value]) => /^(#|var\(--)/.test(value))
    .map(([name]) => name);

  assert.ok(colorTokenNames.length > 20, "expected tokens.css color tokens");

  const stylesheets = [
    ["style.css", styleCss],
    ["settings.css", settingsCss],
    ["hub.css", hubCss],
    ["painel.css", painelCss],
    ["pill.css", pillCss],
    ["views/esperando-voce.css", esperandoVoceCss],
    ["user-error.css", userErrorCss],
  ];

  for (const [label, css] of stylesheets) {
    const clean = stripComments(css);
    for (const token of colorTokenNames) {
      const escaped = token.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
      const re = new RegExp(`(?<![a-z0-9-])${escaped}\\s*:`, "i");
      assert.doesNotMatch(
        clean,
        re,
        `${label} must not shadow ${token} from tokens.css`,
      );
    }
  }
});

test("all normal text tokens meet WCAG 2.2 AA (>= 4.5:1) on dark surfaces up to #232426", () => {
  const tokens = parseTokens(tokensCss);
  const surfaces = ["#141518", "#18191c", "#1f2024", "#232426"];
  const textTokens = [
    "--ink",
    "--ink-2",
    "--ink-3",
    "--ink-muted",
    "--dim",
    "--dim-2",
    "--dim-3",
    "--dim-4",
    "--dim-5",
    "--red-text",
    "--green",
    "--green-2",
    "--green-text",
    "--amber",
    "--amber-text",
    "--amber-soft-text",
    "--cyan",
    "--pink",
    "--hub-text",
    "--hub-body",
    "--hub-secondary",
    "--hub-muted",
    "--hub-accent",
    "--hub-green",
    "--hub-red",
    "--hub-danger",
    "--hub-danger-text",
  ];

  assert.ok(
    !tokens.has("--indigo"),
    "tokens.css must not define legacy --indigo token",
  );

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
  const onHubAccent = hexToRgb(resolveColor(tokens, "var(--hub-on-accent)"));
  const hubAccent = hexToRgb(resolveColor(tokens, "var(--hub-accent)"));
  const danger = hexToRgb(resolveColor(tokens, "var(--hub-danger)"));

  const pairs = [
    [".plan-btn.primary", onHubAccent, hubAccent],
    [".dictate-btn.on", onBright, hexToRgb("#ff5f57")],
    [".ag-join", onHubAccent, hubAccent],
    [".pbtn.filled / .bubble .act", onHubAccent, hubAccent],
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
    /\.mail-plan\s+\.plan-btn\.primary\s*\{[^}]*color:\s*var\(--hub-on-accent\)/,
  );
  assert.match(
    styleCss,
    /\.mail-plan\s+\.plan-btn\.primary\s*\{[^}]*background:\s*var\(--hub-accent\)/,
  );
  assert.match(
    styleCss,
    /\.dictate-btn\.on\s*\{[^}]*color:\s*var\(--on-bright-accent\)/,
  );
  assert.match(
    styleCss,
    /\.ag-join\s*\{[^}]*background:\s*var\(--hub-accent\)/,
  );
  assert.match(styleCss, /\.ag-join\s*\{[^}]*color:\s*var\(--hub-on-accent\)/);
  assert.match(
    pillCss,
    /\.pbtn\.filled\s*\{[^}]*background:\s*var\(--hub-accent\)/,
  );
  assert.match(
    pillCss,
    /\.pbtn\.filled\s*\{[^}]*color:\s*var\(--hub-on-accent\)/,
  );
  assert.match(
    pillCss,
    /\.bubble\s+\.act\s*\{[^}]*background:\s*var\(--hub-accent\)/,
  );
  assert.match(
    pillCss,
    /\.bubble\s+\.act\s*\{[^}]*color:\s*var\(--hub-on-accent\)/,
  );
  assert.match(styleCss, /\.ag-join\s*\{[^}]*color:\s*var\(--hub-on-accent\)/);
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

  for (const bg of ["#111114", "#141518", "#18191c", "#1f2024"]) {
    const ratio = contrastRatio(controlBorder, hexToRgb(bg));
    assert.ok(
      ratio >= 3.0,
      `--control-border on ${bg} has contrast ${ratio.toFixed(2)}:1 (< 3.0:1)`,
    );
  }
  const diaInputBg = compositeOver([255, 255, 255, 0.06], "#141518");
  const diaInputBorderRatio = contrastRatio(controlBorder, diaInputBg);
  assert.ok(
    diaInputBorderRatio >= 3.0,
    `--control-border on translucent input fill has contrast ${diaInputBorderRatio.toFixed(2)}:1 (< 3.0:1)`,
  );

  const cleanHub = stripComments(hubCss);
  const cleanStyle = stripComments(styleCss);
  const cleanPainel = stripComments(painelCss);

  assert.match(
    cleanPainel,
    /\.pn-btn\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );
  // Hub task checkboxes and Kanban search
  assert.match(
    cleanHub,
    /\.tasks-select-checkbox\s*\{[^}]*border:\s*1\.5px solid var\(--control-border\)/,
  );
  assert.match(
    cleanHub,
    /\.tasks-checkbox\s*\{[^}]*border:\s*1\.5px solid var\(--control-border\)/,
  );
  assert.match(
    cleanHub,
    /\.tasks-subtask-label\s+input\[type="checkbox"\]\s*\{[^}]*border:\s*1\.5px solid var\(--control-border\)/,
  );
  assert.match(
    cleanHub,
    /\.kb-search\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );

  // Island mail draft, task editors, and clipboard inputs
  assert.match(
    cleanStyle,
    /\.mail-draft-box\s+input,\s*\.mail-draft-box\s+textarea\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );
  assert.match(
    cleanStyle,
    /(?<!\.chat-todo-card\s)\.task-edit-input\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );
  assert.match(
    cleanStyle,
    /(?<!\.chat-todo-card\s)\.task-native-picker,\s*\.task-select\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );
  assert.match(
    cleanStyle,
    /\.chat-todo-card\s+\.task-edit-input\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );
  assert.match(
    cleanStyle,
    /\.chat-todo-card\s+\.task-native-picker,\s*\.chat-todo-card\s+\.task-select\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );
  assert.match(
    cleanStyle,
    /\.cb-exclude-input\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );
  assert.match(
    cleanStyle,
    /\.cb-search-input\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );

  // Big Panel search and Meu Dia task editor controls
  assert.match(
    cleanPainel,
    /\.pn-search\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );
  assert.match(
    cleanPainel,
    /\.pn-dia-edit-input,\s*\.pn-dia-edit-field\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );
  assert.match(
    cleanPainel,
    /\.pn-dia-input\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );
  assert.match(
    cleanPainel,
    /\.pn\s+\.pn-dia-prop-editor\s+\.task-edit-input\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );
  assert.match(
    cleanPainel,
    /\.pn\s+\.pn-dia-prop-editor\s+\.task-native-picker\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );
  assert.match(
    cleanPainel,
    /\.pn\s+\.pn-dia-prop-editor\s+\.task-select\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );
  const settingsControlsMatch = settingsCss.match(
    /(#settings-root\s+input\[type="number"\][\s\S]*?#settings-root\s+select)\s*\{([^}]*)\}/,
  );
  assert.ok(
    settingsControlsMatch,
    "expected #settings-root control selector block in settings.css",
  );
  assert.match(
    settingsControlsMatch[1],
    /#settings-root\s+input\[type="time"\]/,
  );
  assert.match(
    settingsControlsMatch[1],
    /#settings-root\s+input\[type="url"\]/,
  );
  assert.match(settingsControlsMatch[1], /#settings-root\s+textarea\b/);
  assert.match(
    settingsControlsMatch[2],
    /border:\s*1px solid var\(--control-border\)/,
  );
  assert.match(
    settingsCss,
    /#settings-root\s+\.keycap\s*\{[^}]*border:\s*1px solid var\(--control-border\)/,
  );
  assert.match(
    hubCss,
    /\.hub-page\s+#settings-root\s+button\.keycap:not\(\.recording\)\s*\{[^}]*border-color:\s*var\(--control-border\)/,
  );
});

test("remediated CSS and TypeScript views use shared tokens instead of banned low-contrast hex literals", () => {
  const cleanTokens = stripComments(tokensCss);
  const cleanStyle = stripComments(styleCss);
  const cleanSettings = stripComments(settingsCss);

  for (const hex of [
    "#454850",
    "#5c6370",
    "#7c5cffd9",
    "#c9a6ff",
    "#818cf8",
    "#60a5fa",
    "#93c5fd",
    "#5b8def",
    "#a78bfa",
    "#6366f1",
    "#7c5cff",
  ]) {
    const re = new RegExp(hex, "i");
    assert.doesNotMatch(
      cleanTokens,
      re,
      `tokens.css must not use banned color ${hex}`,
    );
    assert.doesNotMatch(
      cleanStyle,
      re,
      `style.css must not use banned color ${hex}`,
    );
    assert.doesNotMatch(
      cleanSettings,
      re,
      `settings.css must not use banned color ${hex}`,
    );
  }
  for (const [label, css] of [
    ["tokens.css", cleanTokens],
    ["style.css", cleanStyle],
    ["settings.css", cleanSettings],
  ]) {
    assert.doesNotMatch(
      css,
      /rgba\(\s*59\s*,\s*130\s*,\s*246\b/i,
      `${label} must not use legacy blue rgba(59, 130, 246, ...)`,
    );
    assert.doesNotMatch(
      css,
      /--indigo\b/i,
      `${label} must not reference removed --indigo token`,
    );
  }
  assert.doesNotMatch(
    cleanStyle,
    /color\s*:\s*#6b7079/i,
    "style.css must not use #6b7079 for text color",
  );
  assert.doesNotMatch(
    cleanStyle,
    /color\s*:\s*#706d68/i,
    "style.css must not use #706d68 for text or placeholder color",
  );
  assert.doesNotMatch(
    cleanStyle,
    /color\s*:\s*#7b8089/i,
    "style.css must not use #7b8089 for text color",
  );
  assert.doesNotMatch(
    cleanSettings,
    /#6b7079/i,
    "settings.css must not use banned low-contrast color #6b7079",
  );

  assert.match(
    cleanStyle,
    /\.diff-line\s+\.sym\s*\{[^}]*color:\s*var\(--dim-4\)/,
  );
  assert.match(cleanStyle, /\.model-btn\s*\{[^}]*color:\s*var\(--dim-3\)/);
  const modelNameBlock =
    cleanStyle.match(/\.model-name\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(
    modelNameBlock.length > 0,
    "expected .model-name rule in style.css",
  );
  assert.doesNotMatch(
    modelNameBlock,
    /\bcolor\s*:/i,
    ".model-name must inherit var(--dim-3) from .model-btn instead of overriding color",
  );
  assert.match(
    cleanStyle,
    /\.cb-exclude-input::placeholder\s*\{[^}]*color:\s*var\(--hub-muted\)/,
  );
  assert.match(
    cleanStyle,
    /\.cb-search-input::placeholder\s*\{[^}]*color:\s*var\(--hub-muted\)/,
  );

  const tokens = parseTokens(tokensCss);
  const dim3Rgb = hexToRgb(resolveColor(tokens, "var(--dim-3)"));
  for (const [label, alpha] of [
    ["resting pill", 0.06],
    ["hover pill", 0.1],
  ]) {
    const pillBg = compositeOver([255, 255, 255, alpha], "#141518");
    const ratio = contrastRatio(dim3Rgb, pillBg);
    assert.ok(
      ratio >= 4.5,
      `--dim-3 on ${label} has contrast ${ratio.toFixed(2)}:1 (< 4.5:1)`,
    );
  }
  const hubMutedRgb = hexToRgb(resolveColor(tokens, "var(--hub-muted)"));
  for (const bg of ["#111114", "#1f2024"]) {
    const ratio = contrastRatio(hubMutedRgb, hexToRgb(bg));
    assert.ok(
      ratio >= 4.5,
      `--hub-muted placeholder on ${bg} has contrast ${ratio.toFixed(2)}:1 (< 4.5:1)`,
    );
  }

  assert.match(cleanStyle, /\.int-link\s*\{[^}]*color:\s*var\(--hub-accent\)/);
  assert.match(cleanStyle, /\.mail-chip\s*\{[^}]*color:\s*var\(--dim-2\)/);

  assert.doesNotMatch(tickerTs, /#6b7079/i);
  assert.doesNotMatch(tickerTs, /#454850/i);
  assert.match(tickerTs, /const\s+DIM\s*=\s*["']var\(--dim-2\)["']/);
  assert.match(tickerTs, /check\.style\.color\s*=\s*["']var\(--dim-4\)["']/);

  assert.doesNotMatch(githubTs, /#6b7079/i);
  const unknownMatch = githubTs.match(
    /CI_COLORS[\s\S]*?unknown\s*:\s*["'](#[0-9a-f]{6})["']/i,
  );
  assert.ok(
    unknownMatch,
    "expected 6-digit hex CI_COLORS.unknown in github.ts",
  );
  const unknownRgb = hexToRgb(unknownMatch[1]);
  for (const surface of ["#18191c", "#232426"]) {
    const chipBg = compositeOver([...unknownRgb, 0x24 / 255], surface);
    const ratio = contrastRatio(unknownRgb, chipBg);
    assert.ok(
      ratio >= 4.5,
      `CI_COLORS.unknown (${unknownMatch[1]}) on tinted chip over ${surface} has contrast ${ratio.toFixed(2)}:1 (< 4.5:1)`,
    );
  }
});

test(".hub-entry .tools restores full opacity on :focus-within and meets >= 3.0:1 contrast at rest", () => {
  const cleanHub = stripComments(hubCss);
  const tokens = parseTokens(tokensCss);

  assert.match(
    cleanHub,
    /\.hub-entry:hover\s+\.tools,\s*\.hub-entry:focus-within\s+\.tools(?:,\s*[^{]+)?\s*\{[^}]*opacity:\s*1\b/,
    "expected .hub-entry:focus-within .tools to restore opacity: 1",
  );

  const toolsMatch = cleanHub.match(
    /\.hub-entry\s+\.tools\s*\{[^}]*opacity:\s*([0-9.]+)/,
  );
  assert.ok(toolsMatch, "expected .hub-entry .tools opacity rule");
  const restingOpacity = Number(toolsMatch[1]);
  assert.ok(restingOpacity > 0 && restingOpacity <= 1);

  const iconRgb = hexToRgb(resolveColor(tokens, "var(--hub-secondary)"));
  for (const surface of ["#18191c", "#232426"]) {
    const restingFg = compositeOver([...iconRgb, restingOpacity], surface);
    const btnSurface = compositeOver(
      [243, 238, 230, 0.06 * restingOpacity],
      surface,
    );
    const ratio = contrastRatio(restingFg, btnSurface);
    assert.ok(
      ratio >= 3.0,
      `.hub-entry .tools at opacity ${restingOpacity} on ${surface} has icon contrast ${ratio.toFixed(2)}:1 (< 3.0:1)`,
    );
  }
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

  const tokens = parseTokens(tokensCss);

  const onAccentRgb = hexToRgb(resolveColor(tokens, "var(--hub-on-accent)"));
  const accentHoverRgb = hexToRgb(
    resolveColor(tokens, "var(--hub-accent-hover)"),
  );
  const accentHoverRatio = contrastRatio(onAccentRgb, accentHoverRgb);
  assert.ok(
    accentHoverRatio >= 4.5,
    `--hub-on-accent on --hub-accent-hover has contrast ${accentHoverRatio.toFixed(2)}:1 (< 4.5:1)`,
  );

  const ciChipPairs = [
    [".pn-gh-chip.ci.ci-failure", "--hub-chip-fail-fg", "--hub-chip-fail-bg"],
    [
      ".pn-gh-chip.ci.ci-success",
      "--hub-chip-success-fg",
      "--hub-chip-success-bg",
    ],
    [
      ".pn-gh-chip.ci.ci-pending",
      "--hub-chip-pending-fg",
      "--hub-chip-pending-bg",
    ],
    [
      ".pn-gh-chip.ci.ci-unknown",
      "--hub-chip-unknown-fg",
      "--hub-chip-unknown-bg",
    ],
  ];

  for (const [selector, fgToken, bgToken] of ciChipPairs) {
    const escaped = selector.replace(/\./g, "\\.");
    const block =
      painelCss.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`))?.[0] ?? "";
    assert.match(
      block,
      new RegExp(`color:\\s*var\\(${fgToken}\\)`, "i"),
      selector,
    );
    assert.match(
      block,
      new RegExp(`background:\\s*var\\(${bgToken}\\)`, "i"),
      selector,
    );
    const fgHex = resolveColor(tokens, `var(${fgToken})`);
    const bgHex = resolveColor(tokens, `var(${bgToken})`);
    const ratio = contrastRatio(hexToRgb(fgHex), hexToRgb(bgHex));
    assert.ok(
      ratio >= 4.5,
      `${selector} (${fgToken}=${fgHex} on ${bgToken}=${bgHex}) has contrast ${ratio.toFixed(2)}:1 (< 4.5:1)`,
    );
  }
});

test("tokens.css defines --popover-shadow and Hub/Settings avoid undefined --hub-border, --hub-ink, and --line tokens", () => {
  const tokens = parseTokens(tokensCss);
  assert.equal(
    tokens.get("--popover-shadow"),
    "0 12px 32px rgba(0, 0, 0, 0.52)",
    "tokens.css must define --popover-shadow matching DESIGN.md",
  );

  const cleanHub = stripComments(hubCss);
  const paletteModalBlock =
    cleanHub.match(/\.hub-palette-modal\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(
    paletteModalBlock,
    /box-shadow:\s*var\(--popover-shadow\)\s*;/,
    ".hub-palette-modal must use box-shadow: var(--popover-shadow);",
  );

  const forbiddenTokens = ["--hub-border", "--hub-ink", "--line"];
  for (const token of forbiddenTokens) {
    const escaped = token.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
    const re = new RegExp(`(?<![a-z0-9-])${escaped}(?![a-z0-9-])`, "i");
    assert.doesNotMatch(
      cleanHub,
      re,
      `hub.css must not reference undefined token ${token}`,
    );
    assert.doesNotMatch(
      pageIntegrationsTs,
      re,
      `page-integrations.ts must not reference undefined token ${token}`,
    );
  }

  assert.match(
    pageIntegrationsTs,
    /const\s+authRow\s*=\s*h\([\s\S]*?divider-top/,
    "page-integrations.ts authRow divider must use divider-top class",
  );
  assert.match(
    pageIntegrationsTs,
    /const\s+driveBox\s*=\s*h\([\s\S]*?divider-top/,
    "page-integrations.ts driveBox divider must use divider-top class",
  );
  assert.match(
    stripComments(settingsCss),
    /\.divider-top\s*\{[^}]*border-top:\s*1px solid var\(--hub-line\)/,
    "settings.css .divider-top must use var(--hub-line)",
  );
});

test(".mail-toggle meets WCAG 2.2 AA contrast with hover/focus states and .pn-btn.plain defines ghost button rules", () => {
  const tokens = parseTokens(tokensCss);
  const cleanStyle = stripComments(styleCss);
  const mailToggleBlock =
    cleanStyle.match(/\.mail-toggle\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(
    mailToggleBlock,
    /color:\s*var\(--hub-secondary\)\s*;/,
    ".mail-toggle must use var(--hub-secondary) for readable inactive contrast",
  );
  const fgHex = resolveColor(tokens, "var(--hub-secondary)");
  const cardHex = resolveColor(tokens, "var(--card)");
  const compositedBg = compositeOver([255, 255, 255, 0.06], cardHex);
  const ratio = contrastRatio(hexToRgb(fgHex), compositedBg);
  assert.ok(
    ratio >= 4.5,
    `.mail-toggle (${fgHex} on composited ${compositedBg.join(",")}) has contrast ${ratio.toFixed(2)}:1 (< 4.5:1)`,
  );

  assert.match(
    cleanStyle,
    /\.mail-toggle:not\(\.on\):hover\s*\{[^}]*color:\s*var\(--hub-text\)\s*;/,
    ".mail-toggle must raise text color to var(--hub-text) on hover when inactive",
  );
  assert.match(
    cleanStyle,
    /\.mail-toggle:focus-visible\s*\{[^}]*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring-color\)\s*;/,
    ".mail-toggle must define a visible keyboard focus ring",
  );
  const mailToggleOnBlock =
    cleanStyle.match(/\.mail-toggle\.on\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(
    mailToggleOnBlock,
    /background:\s*var\(--hub-accent\)\s*;/,
    ".mail-toggle.on must preserve amber background",
  );
  assert.match(
    mailToggleOnBlock,
    /color:\s*var\(--hub-on-accent\)\s*;/,
    ".mail-toggle.on must preserve var(--hub-on-accent) text color",
  );

  const cleanPainel = stripComments(painelCss);
  const plainBlock =
    cleanPainel.match(/\.pn-btn\.plain\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(
    plainBlock,
    /background:\s*transparent\s*;/,
    ".pn-btn.plain must have transparent background at rest",
  );
  assert.match(
    plainBlock,
    /border-color:\s*transparent\s*;/,
    ".pn-btn.plain must have transparent border at rest",
  );
  assert.match(
    plainBlock,
    /color:\s*var\(--hub-secondary\)\s*;/,
    ".pn-btn.plain must use var(--hub-secondary) text at rest",
  );
  assert.match(
    cleanPainel,
    /\.pn-btn\.plain:hover,\s*\.pn-btn\.plain:focus-visible\s*\{[^}]*color:\s*var\(--hub-text\)\s*;/s,
    ".pn-btn.plain must highlight on hover and :focus-visible",
  );
});

test("inactive media controls in music.ts and spotify.ts ban #6B7079 and meet WCAG 2.2 AA (>= 4.5:1)", () => {
  const tokens = parseTokens(tokensCss);

  assert.doesNotMatch(
    musicTs,
    /#6b7079/i,
    "views/music.ts must not use low-contrast #6B7079",
  );
  assert.doesNotMatch(
    spotifyTs,
    /#6b7079/i,
    "views/spotify.ts must not use low-contrast #6B7079",
  );

  const musicMatch = musicTs.match(
    /letra\.style\.color\s*=\s*on\s*\?\s*accent\s*:\s*["']var\((--dim-[24])\)["']/,
  );
  assert.ok(
    musicMatch,
    "views/music.ts inactive lyrics button must use var(--dim-2) or var(--dim-4)",
  );

  const shuffleMatch = spotifyTs.match(
    /shuffle\.style\.color\s*=\s*s\.shuffle\s*\?\s*green\s*:\s*["']var\((--dim-[24])\)["']/,
  );
  assert.ok(
    shuffleMatch,
    "views/spotify.ts inactive shuffle button must use var(--dim-2) or var(--dim-4)",
  );

  const repeatMatch = spotifyTs.match(
    /repeat\.style\.color\s*=\s*s\.repeat\s*\?\s*green\s*:\s*["']var\((--dim-[24])\)["']/,
  );
  assert.ok(
    repeatMatch,
    "views/spotify.ts inactive repeat button must use var(--dim-2) or var(--dim-4)",
  );

  for (const tokenName of new Set([
    musicMatch[1],
    shuffleMatch[1],
    repeatMatch[1],
  ])) {
    const fg = hexToRgb(resolveColor(tokens, `var(${tokenName})`));
    for (const bg of ["#141518", "#18191c"]) {
      const ratio = contrastRatio(fg, hexToRgb(bg));
      assert.ok(
        ratio >= 4.5,
        `${tokenName} on ${bg} has contrast ${ratio.toFixed(2)}:1 (< 4.5:1)`,
      );
    }
  }
});

test("all desktop stylesheets resolve var(--...) tokens without undefined variables or mismatched fallbacks", () => {
  const sharedTokens = new Map();
  for (const css of [tokensCss, focusTokensCss, motionTokensCss, targetsCss]) {
    for (const [, name, raw] of stripComments(css).matchAll(
      /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi,
    )) {
      sharedTokens.set(name, raw.trim());
    }
  }
  const tokensOnly = parseTokens(tokensCss);

  // Runtime custom properties set dynamically via element.style.setProperty() in TS.
  const runtimeDynamicVars = new Set([
    "--notice-color",
    "--wash",
    "--accent",
    "--weeks",
    "--hero-glow",
    "--hero-tint",
    "--hero-line",
    "--glow-line",
    "--zoom-pct",
    "--plan",
    "--i",
    "--h",
    "--cols",
    "--pill-announce-tint",
  ]);

  function extractVarCalls(css) {
    const calls = [];
    let i = 0;
    while (i < css.length) {
      const idx = css.indexOf("var(", i);
      if (idx === -1) break;
      let depth = 1;
      let j = idx + 4;
      while (j < css.length && depth > 0) {
        if (css[j] === "(") depth++;
        else if (css[j] === ")") depth--;
        j++;
      }
      const inner = css.slice(idx + 4, j - 1).trim();
      const comma = inner.indexOf(",");
      const name = (comma === -1 ? inner : inner.slice(0, comma)).trim();
      const fallback = comma === -1 ? null : inner.slice(comma + 1).trim();
      calls.push({ name, fallback, raw: css.slice(idx, j) });
      i = idx + 4;
    }
    return calls;
  }

  const stylesheets = [
    ["style.css", styleCss],
    ["hub/hub.css", hubCss],
    ["settings/settings.css", settingsCss],
    ["views/companion-popover.css", companionPopoverCss],
    ["views/esperando-voce.css", esperandoVoceCss],
    ["pill/pill.css", pillCss],
    ["painel/painel.css", painelCss],
    ["user-error.css", userErrorCss],
  ];

  for (const [label, css] of stylesheets) {
    const clean = stripComments(css);
    const localDefs = new Set(
      [...clean.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]),
    );
    const undefinedRefs = [];
    const mismatchedFallbacks = [];

    for (const { name, fallback, raw } of extractVarCalls(clean)) {
      if (!name.startsWith("--")) continue;
      if (
        !sharedTokens.has(name) &&
        !localDefs.has(name) &&
        !runtimeDynamicVars.has(name)
      ) {
        undefinedRefs.push(raw);
      }
      if (fallback !== null && tokensOnly.has(name)) {
        const canonical = tokensOnly.get(name);
        const isColorOrVisualToken =
          /^(#|rgba?\(|var\(--)/i.test(canonical) ||
          /#[0-9a-f]{3,8}\b/i.test(fallback);
        if (
          isColorOrVisualToken &&
          fallback.toLowerCase() !== canonical.toLowerCase()
        ) {
          mismatchedFallbacks.push(`${raw} (tokens.css defines ${canonical})`);
        }
      }
    }

    assert.deepEqual(
      undefinedRefs,
      [],
      `Undefined CSS custom property reference(s) in ${label}: ${undefinedRefs.join(", ")}`,
    );
    assert.deepEqual(
      mismatchedFallbacks,
      [],
      `Mismatched var() fallback(s) in ${label}: ${mismatchedFallbacks.join(", ")}`,
    );
  }
});

test("tokens.css defines --accent and --hub-surface-2 and picker styles include --hub-accent fallbacks", () => {
  const tokens = parseTokens(tokensCss);
  assert.equal(
    tokens.get("--accent"),
    "var(--hub-accent)",
    "tokens.css must alias --accent to var(--hub-accent)",
  );
  assert.equal(
    resolveColor(tokens, "var(--accent)").toUpperCase(),
    "#E99A3D",
    "--accent must resolve to copper-amber #E99A3D",
  );
  assert.equal(
    tokens.get("--hub-surface-2"),
    "rgba(255, 255, 255, 0.03)",
    "tokens.css must define --hub-surface-2",
  );

  const cleanStyle = stripComments(styleCss);

  const pickerModelOn =
    cleanStyle.match(/\.picker-model\.on\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(pickerModelOn, "expected .picker-model.on rule in style.css");
  assert.match(
    pickerModelOn,
    /color:\s*var\(--accent,\s*var\(--hub-accent\)\)/,
    ".picker-model.on color must fall back to var(--hub-accent)",
  );
  assert.match(
    pickerModelOn,
    /background:\s*rgba\(255,\s*255,\s*255,\s*0\.06\);[\s\S]*background:\s*color-mix\(in srgb,\s*var\(--accent,\s*var\(--hub-accent\)\)\s+10%,\s*transparent\)/,
    ".picker-model.on must keep the plain rgba fallback before color-mix() with var(--hub-accent)",
  );

  const pickerChipOn =
    cleanStyle.match(/\.picker-chip\.on\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(pickerChipOn, "expected .picker-chip.on rule in style.css");
  assert.match(
    pickerChipOn,
    /border-color:\s*color-mix\(in srgb,\s*var\(--accent,\s*var\(--hub-accent\)\)\s+50%,\s*transparent\)/,
    ".picker-chip.on border-color must fall back to var(--hub-accent)",
  );
  assert.match(
    pickerChipOn,
    /background:\s*color-mix\(in srgb,\s*var\(--accent,\s*var\(--hub-accent\)\)\s+18%,\s*transparent\)/,
    ".picker-chip.on background must fall back to var(--hub-accent)",
  );

  const pickerDot = cleanStyle.match(/\.picker-dot\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(pickerDot, "expected .picker-dot rule in style.css");
  assert.match(
    pickerDot,
    /background:\s*var\(--accent,\s*var\(--hub-accent\)\)/,
    ".picker-dot background must fall back to var(--hub-accent)",
  );
});

test("launch.ts, chat.ts, and hub/hero.ts drop off-palette indigo/purple and THEMES covers every ctx.hero() key", () => {
  const launchTs = readFileSync(
    new URL("../src/views/launch.ts", import.meta.url),
    "utf8",
  );
  const chatTs = readFileSync(
    new URL("../src/views/chat.ts", import.meta.url),
    "utf8",
  );
  const heroTs = readFileSync(
    new URL("../src/hub/hero.ts", import.meta.url),
    "utf8",
  );

  assert.doesNotMatch(
    launchTs,
    /#818cf8/i,
    "launch.ts must not hardcode indigo #818CF8",
  );
  assert.doesNotMatch(
    chatTs,
    /rgba\(\s*99\s*,\s*102\s*,\s*241\b/,
    "chat.ts must not hardcode indigo rgba(99,102,241,...)",
  );
  assert.match(
    chatTs,
    /washRGBA\(\s*["']amber["']\s*\)/,
    'chat.ts must use washRGBA("amber") for .chat-card wash',
  );
  const providerAccentOverrides = [
    ...chatTs.matchAll(/style:\s*`--accent:\$\{p\.accent\}`/g),
  ];
  assert.equal(
    providerAccentOverrides.length,
    2,
    "chat.ts must keep both per-provider inline --accent overrides",
  );

  const heroColorsBlock =
    heroTs.match(/const HERO_COLORS\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? "";
  assert.ok(heroColorsBlock, "expected HERO_COLORS in hub/hero.ts");
  assert.doesNotMatch(
    heroColorsBlock,
    /#E879F9|#C084FC/i,
    "HERO_COLORS must not include purple/magenta #E879F9 or #C084FC",
  );
  assert.match(heroColorsBlock, /#E99A3D/i);
  assert.match(heroColorsBlock, /#34D399/i);

  const themesBlock =
    heroTs.match(
      /export const THEMES\s*:\s*Record<string,\s*Theme>\s*=\s*\{([\s\S]*?)\n\};/,
    )?.[1] ?? "";
  assert.ok(themesBlock, "expected THEMES map in hub/hero.ts");
  const themeKeys = new Set(
    [...themesBlock.matchAll(/^\s{2}([a-zA-Z0-9_]+)\s*:\s*\{/gm)].map(
      (m) => m[1],
    ),
  );

  const pagesDir = new URL("../src/hub/pages/", import.meta.url);
  const heroKeys = new Set();
  for (const file of readdirSync(pagesDir)) {
    if (!file.endsWith(".ts")) continue;
    const src = readFileSync(new URL(file, pagesDir), "utf8");
    for (const match of src.matchAll(/\b_?ctx\.hero\(\s*["']([^"']+)["']/g)) {
      heroKeys.add(match[1]);
    }
  }
  assert.ok(heroKeys.size >= 20, "expected Hub pages to call ctx.hero()");

  const missing = [...heroKeys].filter((k) => !themeKeys.has(k)).sort();
  assert.deepEqual(
    missing,
    [],
    `THEMES in hub/hero.ts is missing ctx.hero() keys: ${missing.join(", ")}`,
  );
});

test("Big Panel question controls and shared user-error buttons use --control-border (WCAG 2.2 SC 1.4.11)", () => {
  assert.match(
    painelCss,
    /\.pn-dia-q-input\s*\{[^}]*border:\s*1px solid var\(--control-border\)/s,
    ".pn-dia-q-input must use var(--control-border)",
  );
  assert.match(
    painelCss,
    /\.pn-dia-q-check\s*\{[^}]*border:\s*1px solid var\(--control-border\)/s,
    ".pn-dia-q-check must use var(--control-border)",
  );
  assert.match(
    painelCss,
    /fieldset\.pn-dia-q-field\s*\{[^}]*border:\s*0\s*;[^}]*margin:\s*0\s*;[^}]*padding:\s*0\s*;/s,
    "fieldset.pn-dia-q-field must reset default user-agent border, margin, and padding",
  );
  assert.match(
    userErrorCss,
    /\.user-error-retry\s*\{[^}]*border:\s*1px solid var\(--control-border\)/s,
    ".user-error-retry must use var(--control-border)",
  );
  assert.match(
    userErrorCss,
    /\.user-error-copy-btn\s*\{[^}]*border:\s*1px solid var\(--control-border\)/s,
    ".user-error-copy-btn must use var(--control-border)",
  );
});

test("user-error.css uses shared tokens, meets WCAG 2.2 AA / SC 1.4.11 contrast, and is excluded from container .notice overrides", () => {
  const tokens = parseTokens(tokensCss);
  const cleanUserError = stripComments(userErrorCss);
  const cleanSettings = stripComments(settingsCss);
  const cleanHub = stripComments(hubCss);

  // Zero hardcoded hex literals, off-scale raw radii, raw monospace stacks, or raw ms transitions.
  assert.doesNotMatch(
    cleanUserError,
    /#[0-9a-f]{3,8}\b/i,
    "user-error.css must not contain hardcoded hex color literals",
  );
  assert.doesNotMatch(
    cleanUserError,
    /border-radius\s*:\s*\d+(?:\.\d+)?px/i,
    "user-error.css must use shared --radius-* tokens instead of raw pixel radii",
  );
  assert.doesNotMatch(
    cleanUserError,
    /\b(?:ui-monospace|SFMono-Regular|Menlo|Consolas|monospace)\b/i,
    "user-error.css must use var(--mono) instead of a raw monospace font stack",
  );
  assert.doesNotMatch(
    cleanUserError,
    /\b\d+(?:\.\d+)?ms\b/i,
    "user-error.css must use shared --motion-* tokens instead of raw millisecond literals",
  );

  // Required token usage on key selectors.
  const retryBody =
    cleanUserError.match(/\.user-error-retry\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(retryBody, "expected .user-error-retry rule in user-error.css");
  assert.match(
    retryBody,
    /border:\s*1px solid var\(--control-border\)/,
    ".user-error-retry must use var(--control-border) for WCAG 2.2 SC 1.4.11 contrast",
  );
  assert.match(retryBody, /border-radius:\s*var\(--radius-sm\)/);
  assert.match(retryBody, /var\(--motion-fast\)/);
  assert.match(retryBody, /var\(--motion-ease\)/);

  const copyBtnBody =
    cleanUserError.match(/\.user-error-copy-btn\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(
    copyBtnBody,
    "expected .user-error-copy-btn rule in user-error.css",
  );
  assert.match(
    copyBtnBody,
    /border:\s*1px solid var\(--control-border\)/,
    ".user-error-copy-btn must use var(--control-border) for WCAG 2.2 SC 1.4.11 contrast",
  );
  assert.match(copyBtnBody, /border-radius:\s*var\(--radius-sm\)/);

  const codeBody =
    cleanUserError.match(/\.user-error-code\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(codeBody, "expected .user-error-code rule in user-error.css");
  assert.match(codeBody, /var\(--mono\)/);
  assert.match(codeBody, /color:\s*var\(--hub-body\)/);

  const chevronBody =
    cleanUserError.match(/\.user-error-chevron\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(chevronBody, "expected .user-error-chevron rule in user-error.css");
  assert.match(chevronBody, /var\(--motion-base\)/);
  assert.match(chevronBody, /var\(--motion-ease\)/);

  // Composited contrast checks: banner fill rgba(225, 95, 85, 0.08) on card surfaces
  // and details fill rgba(0, 0, 0, 0.24) over the banner fill.
  const controlBorderRgb = hexToRgb(
    resolveColor(tokens, "var(--control-border)"),
  );
  const textTokenRgbs = [
    ["--hub-text", hexToRgb(resolveColor(tokens, "var(--hub-text)"))],
    ["--hub-body", hexToRgb(resolveColor(tokens, "var(--hub-body)"))],
    ["--hub-secondary", hexToRgb(resolveColor(tokens, "var(--hub-secondary)"))],
  ];

  for (const surfaceHex of ["#141518", "#18191c"]) {
    const bannerRgb = compositeOver([225, 95, 85, 0.08], surfaceHex);
    const detailsRgb = [
      Math.round(0 * 0.24 + bannerRgb[0] * 0.76),
      Math.round(0 * 0.24 + bannerRgb[1] * 0.76),
      Math.round(0 * 0.24 + bannerRgb[2] * 0.76),
    ];

    const retryBorderRatio = contrastRatio(controlBorderRgb, bannerRgb);
    assert.ok(
      retryBorderRatio >= 3.0,
      `.user-error-retry border on ${surfaceHex} banner fill has contrast ${retryBorderRatio.toFixed(2)}:1 (< 3.0:1)`,
    );

    const copyBorderRatio = contrastRatio(controlBorderRgb, detailsRgb);
    assert.ok(
      copyBorderRatio >= 3.0,
      `.user-error-copy-btn border on ${surfaceHex} details fill has contrast ${copyBorderRatio.toFixed(2)}:1 (< 3.0:1)`,
    );

    for (const [tokenName, fgRgb] of textTokenRgbs) {
      const bannerTextRatio = contrastRatio(fgRgb, bannerRgb);
      assert.ok(
        bannerTextRatio >= 4.5,
        `${tokenName} on ${surfaceHex} banner fill has contrast ${bannerTextRatio.toFixed(2)}:1 (< 4.5:1)`,
      );
      const detailsTextRatio = contrastRatio(fgRgb, detailsRgb);
      assert.ok(
        detailsTextRatio >= 4.5,
        `${tokenName} on ${surfaceHex} details fill has contrast ${detailsTextRatio.toFixed(2)}:1 (< 4.5:1)`,
      );
    }
  }

  // Container cascade exclusions in settings.css and hub.css.
  assert.match(
    cleanSettings,
    /#settings-root\s+\.notice:not\(\.user-error-banner\)\s*\{/,
    "settings.css must guard #settings-root .notice with :not(.user-error-banner)",
  );
  assert.match(
    cleanSettings,
    /#settings-root\s+\.notice\.err:not\(\.user-error-banner\)\s*\{/,
    "settings.css must guard #settings-root .notice.err with :not(.user-error-banner)",
  );
  assert.doesNotMatch(
    cleanSettings,
    /#settings-root\s+\.notice(?:\.err)?\s*\{/,
    "settings.css must not have unguarded #settings-root .notice or .notice.err rules",
  );
  assert.match(
    cleanHub,
    /\.hub-page\s+#settings-root\s+\.notice\.err:not\(\.user-error-banner\)\s*\{/,
    "hub.css must guard .hub-page #settings-root .notice.err with :not(.user-error-banner)",
  );
  assert.doesNotMatch(
    cleanHub,
    /\.hub-page\s+#settings-root\s+\.notice\.err\s*\{/,
    "hub.css must not have an unguarded .hub-page #settings-root .notice.err rule",
  );
});

test("shared control primitives and Hub/Companion Popover interactive controls use --control-border (WCAG 2.2 SC 1.4.11)", () => {
  const controlsCss = readFileSync(
    new URL("../src/core/controls.css", import.meta.url),
    "utf8",
  );
  const cleanControls = stripComments(controlsCss);
  const cleanHub = stripComments(hubCss);
  const cleanCompanion = stripComments(companionPopoverCss);

  assert.match(hubCss, /@import\s+["']\.\.\/core\/controls\.css["'];/);
  assert.match(
    companionPopoverCss,
    /@import\s+["']\.\.\/core\/controls\.css["'];/,
  );
  assert.match(
    cleanControls,
    /\.control-checkbox\s*\{[^}]*appearance:\s*none[^}]*border:\s*1\.5px solid var\(--control-border\)/s,
  );
  assert.match(
    cleanControls,
    /\.control-bordered\s*\{[^}]*border:\s*1px solid var\(--control-border\)/s,
  );

  // Targeted controls migrated to --control-border
  const auditedHubSelectors = [
    ".mail-newsletters-check",
    ".kb-task-check",
    ".kb-tool-btn",
    ".kb-draft-edit",
    ".pr-filter",
  ];
  for (const sel of auditedHubSelectors) {
    const escaped = sel.replace(/\./g, "\\.");
    const match = cleanHub.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
    assert.ok(match, `expected ${sel} rule in hub.css`);
    assert.match(
      match[1],
      /border:\s*(?:1|1\.5)px solid var\(--control-border\)/,
      `${sel} must use var(--control-border)`,
    );
    assert.doesNotMatch(
      match[1],
      /border(?:-color)?:\s*[^;]*(?:--hub-line\b|--hub-line-strong\b)/,
      `${sel} must not use decorative --hub-line tokens`,
    );
  }

  for (const sel of [".companion-pos-btn", ".companion-nudge-btn"]) {
    const escaped = sel.replace(/\./g, "\\.");
    const match = cleanCompanion.match(
      new RegExp(`${escaped}\\s*\\{([^}]*)\\}`),
    );
    assert.ok(match, `expected ${sel} rule in companion-popover.css`);
    assert.match(
      match[1],
      /border:\s*1px solid var\(--control-border\)/,
      `${sel} must use var(--control-border)`,
    );
    assert.doesNotMatch(
      match[1],
      /rgba\(\s*243\s*,\s*238\s*,\s*230\s*,\s*0\.(?:0\d|1\d)\s*\)/,
      `${sel} must not use low-alpha decorative borders`,
    );
  }

  // Static guard: interactive button/input/checkbox rules in companion-popover.css must not regress to decorative borders
  const interactiveCompanionRules = [
    ...cleanCompanion.matchAll(
      /(\.companion-[a-z-]+-(?:btn|input|check))\s*\{([^}]*)\}/g,
    ),
  ];
  assert.ok(interactiveCompanionRules.length >= 2);
  for (const [, sel, body] of interactiveCompanionRules) {
    assert.doesNotMatch(
      body,
      /border(?:-color)?:\s*[^;]*(?:--hub-line\b|--hub-line-strong\b|rgba\(\s*243\s*,\s*238\s*,\s*230\s*,\s*0\.(?:0\d|1\d)\s*\))/,
      `${sel} in companion-popover.css must not use low-contrast decorative borders`,
    );
  }
});

test("integration cards use AA-verified semantic tokens instead of brand-alpha inline styles", () => {
  const integrationsTs = readFileSync(
    new URL("../src/views/integrations.ts", import.meta.url),
    "utf8",
  );
  const cleanStyle = stripComments(styleCss);
  const tokens = parseTokens(tokensCss);

  assert.doesNotMatch(
    integrationsTs,
    /color:\$\{task\.color\}(?:b3|d9)/i,
    "integrations.ts must not apply hex-alpha suffixes to task.color on .link-btn",
  );
  assert.doesNotMatch(
    integrationsTs,
    /style:\s*["']color:#22c55e["']/i,
    "integrations.ts must not hardcode green inline style on Stripe amounts",
  );
  assert.doesNotMatch(
    integrationsTs,
    /style:\s*["']color:#8e939c["']/i,
    "integrations.ts must not hardcode #8e939c on Settings button",
  );

  assert.match(
    cleanStyle,
    /\.int-card\s+\.link-btn\s*\{[^}]*color:\s*var\(--ink-muted\)/s,
  );
  assert.match(
    cleanStyle,
    /\.int-card\s+\.link-btn:hover\s*\{[^}]*color:\s*var\(--ink-3\)/s,
  );
  assert.match(
    cleanStyle,
    /\.int-card\s+\.link-btn\.muted\s*\{[^}]*color:\s*var\(--dim-2\)/s,
  );
  assert.match(
    cleanStyle,
    /\.int-amount\.ok\s*\{[^}]*color:\s*var\(--green-text\)/s,
  );
  assert.match(
    cleanStyle,
    /\.int-amount\.failed\s*\{[^}]*color:\s*var\(--red-text\)/s,
  );

  for (const tokenName of [
    "--ink-muted",
    "--ink-3",
    "--dim-2",
    "--green-text",
    "--red-text",
  ]) {
    const fg = hexToRgb(resolveColor(tokens, `var(${tokenName})`));
    for (const surface of ["#141518", "#18191c"]) {
      assert.ok(
        contrastRatio(fg, hexToRgb(surface)) >= 4.5,
        `${tokenName} on ${surface} must meet >= 4.5:1`,
      );
      const pillBg = compositeOver([255, 255, 255, 0.055], surface);
      assert.ok(
        contrastRatio(fg, pillBg) >= 4.5,
        `${tokenName} on .int-actions .link-btn over ${surface} must meet >= 4.5:1`,
      );
    }
  }
});

test("shared control-border primitive, hover border token, and emptied mail count meet WCAG 2.2 AA", () => {
  const tokens = parseTokens(tokensCss);
  const hoverBorder = resolveColor(tokens, "var(--control-border-hover)");
  assert.ok(hoverBorder, "tokens.css must define --control-border-hover");
  for (const surface of ["#0e0f11", "#141518", "#18191c"]) {
    assert.ok(
      contrastRatio(hexToRgb(hoverBorder), hexToRgb(surface)) >= 3.0,
      `--control-border-hover on ${surface} must meet >= 3.0:1`,
    );
  }

  const painelCss = readFileSync(
    new URL("../src/painel/painel.css", import.meta.url),
    "utf8",
  );
  const evCss = readFileSync(
    new URL("../src/views/esperando-voce.css", import.meta.url),
    "utf8",
  );
  const controlsCss = readFileSync(
    new URL("../src/core/controls.css", import.meta.url),
    "utf8",
  );

  assert.match(styleCss, /@import\s+["']\.\/core\/controls\.css["'];/);
  assert.match(painelCss, /@import\s+["']\.\.\/core\/controls\.css["'];/);
  assert.match(
    stripComments(controlsCss),
    /\.control-bordered:hover:not\(:disabled\)\s*\{[^}]*border-color:\s*var\(--control-border-hover\)/s,
  );

  const cleanHub = stripComments(hubCss);
  const cleanPainel = stripComments(painelCss);
  const cleanStyle = stripComments(styleCss);
  const cleanEv = stripComments(evCss);

  // 8 directly upgraded controls
  const upgradedChecks = [
    [cleanHub, /button\.hub-btn\s*\{([^}]*)\}/, "button.hub-btn"],
    [
      cleanHub,
      /button\.hub-btn\.tasks-picker-btn\s*\{([^}]*)\}/,
      "button.hub-btn.tasks-picker-btn",
    ],
    [
      cleanHub,
      /\.hub-page\s+#settings-root\s+button:where\([^\{]*\)\s*\{([^}]*)\}/,
      ".hub-page #settings-root button",
    ],
    [
      cleanHub,
      /\.hub-palette-input-wrap\s*\{([^}]*)\}/,
      ".hub-palette-input-wrap",
    ],
    [cleanHub, /\.kb-task-input\s*\{([^}]*)\}/, ".kb-task-input"],
    [cleanPainel, /\.pn-q-move\s*\{([^}]*)\}/, ".pn-q-move"],
    [cleanStyle, /\.chat-edit-input\s*\{([^}]*)\}/, ".chat-edit-input"],
    [
      cleanStyle,
      /\.chat-history-search,\s*\.chat-history-rename-input\s*\{([^}]*)\}/,
      ".chat-history-search, .chat-history-rename-input",
    ],
  ];
  for (const [cssText, re, label] of upgradedChecks) {
    const m = cssText.match(re);
    assert.ok(m, `expected ${label} rule`);
    assert.match(
      m[1],
      /border:\s*1px solid var\(--control-border\)/,
      `${label} must use var(--control-border)`,
    );
  }

  // 2 cascade-inherited inputs must not reintroduce translucent border overrides
  const pnTaskInput = cleanPainel.match(/\.pn-q-task-input\s*\{([^}]*)\}/);
  assert.ok(pnTaskInput);
  assert.doesNotMatch(
    pnTaskInput[1],
    /border(?:-color)?:\s*[^;]*(?:--hub-line|rgba\()/,
    ".pn-q-task-input must inherit --control-border without translucent override",
  );
  const evDraftInput = cleanEv.match(/\.ev-draft-input\s*\{([^}]*)\}/);
  assert.ok(evDraftInput);
  assert.doesNotMatch(
    evDraftInput[1],
    /border(?:-color)?:\s*[^;]*(?:--hub-line|rgba\()/,
    ".ev-draft-input must inherit --control-border without translucent override",
  );

  // 3 upgraded hover border rules
  for (const [re, label] of [
    [
      /button\.hub-btn:hover:not\(:disabled\):not\(\[aria-disabled="true"\]\)\s*\{([^}]*)\}/,
      "button.hub-btn:hover",
    ],
    [
      /button\.hub-btn\.tasks-picker-btn:hover:not\(:disabled\)\s*\{([^}]*)\}/,
      "button.hub-btn.tasks-picker-btn:hover",
    ],
    [
      /\.hub-page\s+#settings-root\s+button:where\([^\{]*\):hover:not\(:disabled\)\s*\{([^}]*)\}/,
      ".hub-page #settings-root button:hover",
    ],
  ]) {
    const m = cleanHub.match(re);
    assert.ok(m, `expected ${label}`);
    assert.match(
      m[1],
      /border-color:\s*var\(--control-border-hover\)/,
      `${label} must use var(--control-border-hover)`,
    );
  }

  // Emptied mail triage group count must not use sub-threshold opacity
  const emptiedCount = cleanHub.match(
    /\.mail-triage-group\.is-emptied\s+\.mail-chips-count\s*\{([^}]*)\}/,
  );
  assert.ok(emptiedCount);
  assert.doesNotMatch(emptiedCount[1], /opacity:\s*0\.[0-8]/);
  assert.match(emptiedCount[1], /color:\s*var\(--hub-muted\)/);
});

test("migrated Hub and Island view modules contain no raw hex inline styles or negative-margin inline overrides", () => {
  const migratedFiles = [
    "../src/hub/shell.ts",
    "../src/hub/pages/dictation.ts",
    "../src/hub/pages/flowsettings.ts",
    "../src/hub/pages/words.ts",
    "../src/views/calendar.ts",
    "../src/views/views.ts",
  ];
  for (const rel of migratedFiles) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.doesNotMatch(
      src,
      /\bstyle\s*:\s*["'`][^"'`]*#[0-9a-fA-F]{3,8}/,
      `${rel} must not use raw hex colors in inline style attributes`,
    );
    assert.doesNotMatch(
      src,
      /\.style\.(?:color|background(?:Color)?)\s*=\s*["'`][^"'`]*#[0-9a-fA-F]{3,8}/,
      `${rel} must not assign raw hex colors to .style.color or .style.background`,
    );
    assert.doesNotMatch(
      src,
      /\bstyle\s*:\s*["'`][^"'`]*margin-top\s*:\s*-/,
      `${rel} must not use negative-margin inline style overrides`,
    );
  }
});

test("Nanobot interactive controls (.pn-nb-input, .pn-nb-provider, .pn-nb-field-input) use --control-border and meet WCAG 2.2 SC 1.4.11 (>= 3.0:1)", () => {
  const tokens = parseTokens(tokensCss);
  const cleanPainel = stripComments(painelCss);

  for (const selector of [
    ".pn-nb-input",
    ".pn-nb-provider",
    ".pn-nb-field-input",
  ]) {
    const escaped = selector.replace(/\./g, "\\.");
    const m = cleanPainel.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
    assert.ok(m, `expected ${selector} rule in painel.css`);
    assert.match(
      m[1],
      /border:\s*1px solid var\(--control-border\)/,
      `${selector} must use border: 1px solid var(--control-border)`,
    );
  }

  const providerOn = cleanPainel.match(/\.pn-nb-provider\.on\s*\{([^}]*)\}/);
  assert.ok(providerOn, "expected .pn-nb-provider.on rule in painel.css");
  assert.match(
    providerOn[1],
    /border-color:\s*var\(--hub-accent\)/,
    ".pn-nb-provider.on must keep border-color: var(--hub-accent)",
  );

  const controlBorder = hexToRgb(resolveColor(tokens, "var(--control-border)"));
  const paneHex = resolveColor(tokens, "var(--hub-panel)");
  const paneRgb = hexToRgb(paneHex);
  const pickerRgb = compositeOver([255, 255, 255, 0.03], paneHex);
  const pickerHex = `#${pickerRgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
  const inputBgOnPane = compositeOver([0, 0, 0, 0.25], paneHex);
  const fieldBgOnPicker = compositeOver([0, 0, 0, 0.25], pickerHex);
  const providerBgOnPicker = compositeOver([0, 0, 0, 0.2], pickerHex);

  const surfaces = [
    [".pn-pane (#0e0f11)", paneRgb],
    [".pn-nb-picker surface", pickerRgb],
    [".pn-nb-input background", inputBgOnPane],
    [".pn-nb-field-input background", fieldBgOnPicker],
    [".pn-nb-provider background", providerBgOnPicker],
  ];

  for (const [label, bgRgb] of surfaces) {
    const ratio = contrastRatio(controlBorder, bgRgb);
    assert.ok(
      ratio >= 3.0,
      `--control-border vs ${label} has contrast ${ratio.toFixed(2)}:1 (< 3.0:1)`,
    );
  }
});

test("semantic muted tokens meet WCAG 2.2 AA (>= 4.5:1) and completed cards / out-of-month days avoid opacity dimming", () => {
  const tokens = parseTokens(tokensCss);
  const cleanHub = stripComments(hubCss);
  const cleanPainel = stripComments(painelCss);
  const cleanStyle = stripComments(styleCss);

  // All semantic muted tokens must exist and resolve to opaque 6-digit hex colors.
  const mutedBgHex = resolveColor(tokens, "var(--muted-card-bg)");
  const mutedBorderHex = resolveColor(tokens, "var(--muted-card-border)");
  const mutedFgHex = resolveColor(tokens, "var(--muted-card-fg)");
  const mutedMetaHex = resolveColor(tokens, "var(--muted-card-meta)");
  const mutedTagBgHex = resolveColor(tokens, "var(--muted-card-tag-bg)");
  const calOutFgHex = resolveColor(tokens, "var(--cal-out-fg)");

  const mutedBgRgb = hexToRgb(mutedBgHex);
  hexToRgb(mutedBorderHex);
  const mutedFgRgb = hexToRgb(mutedFgHex);
  const mutedMetaRgb = hexToRgb(mutedMetaHex);
  const mutedTagBgRgb = hexToRgb(mutedTagBgHex);
  const calOutFgRgb = hexToRgb(calOutFgHex);

  const hubTagOverCard = compositeOver([255, 255, 255, 0.07], "#18191c");
  const hubTagOverMuted = compositeOver([255, 255, 255, 0.07], mutedBgHex);

  const cardBackgrounds = [
    ["#0b0c0e", hexToRgb("#0b0c0e")],
    ["#141518", hexToRgb("#141518")],
    ["#18191c", hexToRgb("#18191c")],
    ["#232426", hexToRgb("#232426")],
    [`--muted-card-bg (${mutedBgHex})`, mutedBgRgb],
    [`--muted-card-tag-bg (${mutedTagBgHex})`, mutedTagBgRgb],
    [".hub-tag over #18191c", hubTagOverCard],
    [".hub-tag over --muted-card-bg", hubTagOverMuted],
  ];

  for (const [tokenName, fgHex, fgRgb] of [
    ["--muted-card-fg", mutedFgHex, mutedFgRgb],
    ["--muted-card-meta", mutedMetaHex, mutedMetaRgb],
  ]) {
    for (const [bgLabel, bgRgb] of cardBackgrounds) {
      const ratio = contrastRatio(fgRgb, bgRgb);
      assert.ok(
        ratio >= 4.5,
        `${tokenName} (${fgHex}) on ${bgLabel} has contrast ${ratio.toFixed(2)}:1 (< 4.5:1)`,
      );
    }
  }

  for (const bgHex of ["#0b0c0e", "#141518", "#18191c", "#232426"]) {
    const ratio = contrastRatio(calOutFgRgb, hexToRgb(bgHex));
    assert.ok(
      ratio >= 4.5,
      `--cal-out-fg (${calOutFgHex}) on ${bgHex} has contrast ${ratio.toFixed(2)}:1 (< 4.5:1)`,
    );
  }

  // Guardrail: none of the three active muted selectors may set opacity < 1.
  const assertNoSubUnitOpacity = (css, selector, label) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const matches = [
      ...css.matchAll(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "g")),
    ];
    assert.ok(matches.length > 0, `expected ${selector} rule in ${label}`);
    for (const match of matches) {
      const opacityMatches = [
        ...match[1].matchAll(/opacity\s*:\s*([0-9.]+)/gi),
      ];
      for (const om of opacityMatches) {
        const val = Number(om[1]);
        assert.ok(
          val >= 1,
          `${label} ${selector} must not set opacity < 1 (found opacity: ${om[1]})`,
        );
      }
    }
    return matches.map((m) => m[1]).join("\n");
  };

  // Hub Kanban completed card
  const kbDone = assertNoSubUnitOpacity(
    cleanHub,
    ".kb-task-card.is-done",
    "hub.css",
  );
  assert.match(kbDone, /background:\s*var\(--muted-card-bg\)/);
  assert.match(kbDone, /border-color:\s*var\(--muted-card-border\)/);
  assert.match(
    cleanHub,
    /\.kb-task-card\.is-done\s+\.kb-task-title\s*\{[^}]*color:\s*var\(--muted-card-fg\)/,
  );
  assert.match(
    cleanHub,
    /\.kb-task-card\.is-done\s+\.hub-note\s*\{[^}]*color:\s*var\(--muted-card-meta\)/,
  );
  assert.match(
    cleanHub,
    /\.kb-task-card\.is-done\s+\.hub-tag\s*\{[^}]*background:\s*var\(--muted-card-tag-bg\)[^}]*color:\s*var\(--muted-card-meta\)/,
  );

  // Big Panel Tasks completed card
  const pnDone = assertNoSubUnitOpacity(
    cleanPainel,
    ".pn-q-task-card.is-done",
    "painel.css",
  );
  assert.match(pnDone, /background:\s*var\(--muted-card-bg\)/);
  assert.match(pnDone, /border-color:\s*var\(--muted-card-border\)/);
  assert.match(
    cleanPainel,
    /\.pn-q-task-card\.is-done\s+\.pn-q-task-title\s*\{[^}]*color:\s*var\(--muted-card-fg\)/,
  );
  assert.match(
    cleanPainel,
    /\.pn-q-task-card\.is-done\s+\.pn-q-due[\s\S]*?color:\s*var\(--muted-card-meta\)/,
  );
  assert.match(
    cleanPainel,
    /\.pn-q-task-card\.is-done\s+\.pn-q-task-act\s*\{[^}]*color:\s*var\(--muted-card-meta\)/,
  );
  assert.match(
    cleanPainel,
    /\.pn-q-task-card\.is-done\s+\.pn-q-prio\s*\{[^}]*background:\s*var\(--muted-card-tag-bg\)[^}]*color:\s*var\(--muted-card-meta\)/,
  );

  // Island Agenda out-of-month day button
  const agOut = assertNoSubUnitOpacity(
    cleanStyle,
    ".ag-day-btn.out",
    "style.css",
  );
  assert.match(agOut, /color:\s*var\(--cal-out-fg\)/);
  const outIdx = cleanStyle.indexOf(".ag-day-btn.out");
  const todayIdx = cleanStyle.indexOf(".ag-day-btn.today");
  const selIdx = cleanStyle.indexOf(".ag-day-btn.sel");
  assert.ok(
    outIdx !== -1 && todayIdx > outIdx && selIdx > outIdx,
    ".ag-day-btn.today and .ag-day-btn.sel must appear after .ag-day-btn.out to preserve active states",
  );
});
