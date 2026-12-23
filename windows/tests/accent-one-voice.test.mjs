// Static CSS and token drift guard for the One Voice Rule (DESIGN.md):
// enforces copper-amber (#E99A3D) for shared focus rings, primary controls,
// active tabs, and generic music player integration across Island, Panel,
// Hub, and Settings while preserving third-party brand colors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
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

test("shared focus token uses copper-amber #E99A3D and keeps dark separator and forced-colors fallback", () => {
  const css = stripComments(readSrc("focus-tokens.css"));
  assert.match(css, /--focus-ring-color:\s*#E99A3D\s*;/i);
  assert.match(css, /--focus-ring-separator:\s*#0b0c0e\s*;/i);
  assert.match(css, /@media\s*\(forced-colors:\s*active\)/);
});

test("no window stylesheet contains banned teal, indigo, purple, blue, orange, or legacy notification accent colors", () => {
  const stylesheets = [
    "tokens.css",
    "focus-tokens.css",
    "style.css",
    "hub/hub.css",
    "settings/settings.css",
    "painel/painel.css",
    "pill/pill.css",
    "views/companion-popover.css",
    "views/esperando-voce.css",
  ];
  const bannedHexes = [
    "#5eead4",
    "#2dd4bf",
    "#8b93ff",
    "#c9ceff",
    "#e0e7ff",
    "#c4b5fd",
    "#c084fc",
    "#6e56cf",
    "#8b5cf6",
    "#9ed0ff",
    "#c9a6ff",
    "#2f8cff",
    "#3b9eff",
    "#38bdf8",
    "#5b8def",
    "#93c5fd",
    "#818cf8",
    "#60a5fa",
    "#a78bfa",
    "#6366f1",
    "#7c5cff",
  ];
  const bannedPatterns = [
    new RegExp(`(${bannedHexes.join("|")})(?:[0-9a-f]{2})?\\b`, "gi"),
    /rgba\(\s*47\s*,\s*140\s*,\s*255\b/gi,
    /rgba\(\s*249\s*,\s*115\s*,\s*22\b/gi,
  ];
  const bannedRgbaBlue = /rgba\(\s*59\s*,\s*130\s*,\s*246\b/gi;
  const bannedIndigoToken = /--indigo\b/gi;

  for (const file of stylesheets) {
    const css = stripComments(readSrc(file));
    const matches = bannedPatterns.flatMap((re) =>
      [...css.matchAll(re)].map((m) => m[0]),
    );
    assert.deepEqual(
      matches,
      [],
      `Banned accent/focus color(s) found in ${file}: ${matches.join(", ")}`,
    );
    const rgbaMatches = [...css.matchAll(bannedRgbaBlue)].map((m) => m[0]);
    assert.deepEqual(
      rgbaMatches,
      [],
      `Banned blue rgba() accent found in ${file}: ${rgbaMatches.join(", ")}`,
    );
    const indigoMatches = [...css.matchAll(bannedIndigoToken)].map((m) => m[0]);
    assert.deepEqual(
      indigoMatches,
      [],
      `Banned --indigo token reference/definition found in ${file}: ${indigoMatches.join(", ")}`,
    );
  }
});

test("primary controls and active tabs in painel.css and settings.css use copper-amber tokens instead of solid white", () => {
  const painelCss = readSrc("painel/painel.css");
  const settingsCss = readSrc("settings/settings.css");

  const pnTabOn = findRuleBody(painelCss, /^\.pn-tab\.on$/);
  assert.ok(pnTabOn, "expected .pn-tab.on rule in painel.css");
  assert.match(pnTabOn, /background:\s*var\(--hub-accent-soft\)/);
  assert.doesNotMatch(pnTabOn, /background:\s*(var\(--ink\)|#fff)/i);

  const pnBtnPrimary = findRuleBody(painelCss, /^\.pn-btn\.primary$/);
  assert.ok(pnBtnPrimary, "expected .pn-btn.primary rule in painel.css");
  assert.match(pnBtnPrimary, /background:\s*var\(--hub-accent\)/);
  assert.match(pnBtnPrimary, /color:\s*var\(--hub-on-accent\)/);

  const pnBtnPrimaryHover = findRuleBody(painelCss, /\.pn-btn\.primary:hover/);
  assert.ok(pnBtnPrimaryHover, "expected .pn-btn.primary:hover in painel.css");
  assert.doesNotMatch(pnBtnPrimaryHover, /background:\s*#fff/i);

  const settingsPrimary = findRuleBody(
    settingsCss,
    /^#settings-root\s+button\.primary$/,
  );
  assert.ok(
    settingsPrimary,
    "expected #settings-root button.primary in settings.css",
  );
  assert.match(settingsPrimary, /background:\s*var\(--hub-accent\)/);
  assert.match(settingsPrimary, /color:\s*var\(--hub-on-accent\)/);

  const settingsPrimaryHover = findRuleBody(
    settingsCss,
    /#settings-root\s+button\.primary:hover/,
  );
  assert.ok(
    settingsPrimaryHover,
    "expected #settings-root button.primary:hover in settings.css",
  );
  assert.doesNotMatch(settingsPrimaryHover, /background:\s*#fff/i);
});

test("panel toggles, tags, and island launcher/notification accents resolve to copper-amber or neutral tokens", () => {
  const painelCss = readSrc("painel/painel.css");
  const styleCss = readSrc("style.css");

  const launchToggleOn = findRuleBody(painelCss, /^\.pn-launch-toggle\.on$/);
  assert.ok(launchToggleOn, "expected .pn-launch-toggle.on in painel.css");
  assert.match(launchToggleOn, /var\(--hub-accent-soft\)/);
  assert.match(launchToggleOn, /var\(--hub-accent\)/);

  const emailTag = findRuleBody(painelCss, /^\.pn-q-tag\[data-kind="email"\]$/);
  assert.ok(emailTag, 'expected .pn-q-tag[data-kind="email"] in painel.css');
  assert.doesNotMatch(emailTag, /#93c5fd|rgba\(\s*96\s*,\s*165\s*,\s*250/i);

  const sessaoTag = findRuleBody(
    painelCss,
    /^\.pn-q-tag\[data-kind="sessao"\]$/,
  );
  assert.ok(sessaoTag, 'expected .pn-q-tag[data-kind="sessao"] in painel.css');
  assert.match(sessaoTag, /var\(--hub-accent\)/);
  assert.match(sessaoTag, /var\(--hub-accent-soft\)/);

  const launchChipOn = findRuleBody(styleCss, /^\.launch-chip\.on$/);
  assert.ok(launchChipOn, "expected .launch-chip.on in style.css");
  assert.match(launchChipOn, /var\(--hub-accent-soft\)/);

  const phaseExecuting = findRuleBody(
    styleCss,
    /^\.mochi-run-status\.phase-executing$/,
  );
  assert.ok(
    phaseExecuting,
    "expected .mochi-run-status.phase-executing in style.css",
  );
  assert.match(phaseExecuting, /var\(--hub-accent-soft\)/);
  assert.match(phaseExecuting, /var\(--hub-accent\)/);

  const avCount = findRuleBody(styleCss, /^\.av-card\s+\.av-count$/);
  assert.ok(avCount, "expected .av-card .av-count in style.css");
  assert.match(avCount, /var\(--hub-accent\)/);
  assert.match(avCount, /var\(--hub-accent-soft\)/);

  const mdLink = findRuleBody(styleCss, /^\.md-link$/);
  assert.ok(mdLink, "expected .md-link in style.css");
  assert.match(mdLink, /color:\s*var\(--hub-accent\)/);

  const intLink = findRuleBody(styleCss, /^\.int-link$/);
  assert.ok(intLink, "expected .int-link in style.css");
  assert.match(intLink, /color:\s*var\(--hub-accent\)/);

  const recapTitle = findRuleBody(styleCss, /^\.recap-title$/);
  assert.ok(recapTitle, "expected .recap-title in style.css");
  assert.match(recapTitle, /color:\s*var\(--hub-accent\)/);

  const recapLink = findRuleBody(styleCss, /^\.recap-link$/);
  assert.ok(recapLink, "expected .recap-link in style.css");
  assert.match(recapLink, /color:\s*var\(--hub-accent\)/);

  const whatsnewIcon = findRuleBody(styleCss, /^\.whatsnew-icon$/);
  assert.ok(whatsnewIcon, "expected .whatsnew-icon in style.css");
  assert.match(whatsnewIcon, /color:\s*var\(--hub-accent\)/);
  assert.match(whatsnewIcon, /background:\s*var\(--hub-accent-soft\)/);

  const taskChipOn = findRuleBody(styleCss, /^\.task-chip\.on$/);
  assert.ok(taskChipOn, "expected .task-chip.on in style.css");
  assert.match(taskChipOn, /background:\s*var\(--hub-accent-soft\)/);
  assert.match(taskChipOn, /border-color:\s*var\(--hub-accent\)/);
  assert.match(taskChipOn, /color:\s*var\(--hub-text\)/);
  assert.doesNotMatch(taskChipOn, /rgba\(\s*52\s*,\s*211\s*,\s*153/);

  const whatsnewStatIcon = findRuleBody(styleCss, /^\.whatsnew-stat-icon$/);
  assert.ok(whatsnewStatIcon, "expected .whatsnew-stat-icon in style.css");
  assert.match(whatsnewStatIcon, /color:\s*var\(--hub-accent\)/);

  const agCount = findRuleBody(styleCss, /^\.ag-count$/);
  assert.ok(agCount, "expected .ag-count in style.css");
  assert.match(agCount, /color:\s*var\(--hub-accent\)/);

  const agJoin = findRuleBody(styleCss, /^\.ag-join$/);
  assert.ok(agJoin, "expected .ag-join in style.css");
  assert.match(agJoin, /background:\s*var\(--hub-accent\)/);
  assert.match(agJoin, /color:\s*var\(--hub-on-accent\)/);

  const agDayToday = findRuleBody(styleCss, /^\.ag-day-btn\.today$/);
  assert.ok(agDayToday, "expected .ag-day-btn.today in style.css");
  assert.match(agDayToday, /var\(--hub-accent\)/);

  const agDaySel = findRuleBody(styleCss, /^\.ag-day-btn\.sel$/);
  assert.ok(agDaySel, "expected .ag-day-btn.sel in style.css");
  assert.match(agDaySel, /background:\s*var\(--hub-accent-soft\)/);
  assert.match(agDaySel, /color:\s*var\(--hub-text\)/);

  const pillCss = readSrc("pill/pill.css");
  const handsfree = findRuleBody(pillCss, /^\.capsule\.handsfree$/);
  assert.ok(handsfree, "expected .capsule.handsfree in pill/pill.css");
  assert.match(handsfree, /var\(--hub-accent\)/);

  const pbtnFilled = findRuleBody(pillCss, /^\.pbtn\.filled$/);
  assert.ok(pbtnFilled, "expected .pbtn.filled in pill/pill.css");
  assert.match(pbtnFilled, /background:\s*var\(--hub-accent\)/);
  assert.match(pbtnFilled, /color:\s*var\(--hub-on-accent\)/);

  const bubbleAct = findRuleBody(pillCss, /^\.bubble\s+\.act$/);
  assert.ok(bubbleAct, "expected .bubble .act in pill/pill.css");
  assert.match(bubbleAct, /background:\s*var\(--hub-accent\)/);
  assert.match(bubbleAct, /color:\s*var\(--hub-on-accent\)/);
  assert.match(bubbleAct, /var\(--hub-font\)/);
  assert.doesNotMatch(stripComments(pillCss), /\bsystem-ui\b/);

  const agToday = findRuleBody(styleCss, /^\.ag-day-btn\.today$/);
  assert.ok(agToday, "expected .ag-day-btn.today in style.css");
  assert.match(agToday, /var\(--hub-accent\)/);

  const agSel = findRuleBody(styleCss, /^\.ag-day-btn\.sel$/);
  assert.ok(agSel, "expected .ag-day-btn.sel in style.css");
  assert.match(agSel, /background:\s*var\(--hub-accent-soft\)/);
});

test("Hub hero themes and notes persona fallback avoid banned purple/blue accents", () => {
  const bannedHubRegex =
    /(#c9a6ff|#818cf8|#60a5fa|#93c5fd|#5b8def|#a78bfa|#6366f1|#7c5cff|rgba\(\s*59\s*,\s*130\s*,\s*246\b|--indigo\b)/gi;

  for (const file of ["hub/hero.ts", "hub/pages/notes.ts"]) {
    const src = readSrc(file);
    const matches = [...src.matchAll(bannedHubRegex)].map((m) => m[0]);
    assert.deepEqual(
      matches,
      [],
      `Banned purple/blue accent found in ${file}: ${matches.join(", ")}`,
    );
  }

  const heroTs = readSrc("hub/hero.ts");
  const themesMatch = heroTs.match(
    /export const THEMES\s*:\s*Record<string,\s*Theme>\s*=\s*\{([\s\S]*?)\n\};/,
  );
  assert.ok(themesMatch, "expected THEMES map in hub/hero.ts");
  const themesBlock = themesMatch[1];

  assert.match(
    themesBlock,
    /dictionary:\s*\{[\s\S]*?color:\s*"#E99A3D"/i,
    "THEMES.dictionary must use copper-amber #E99A3D",
  );

  const bannedThemeColors = new Set([
    "#A78BFA",
    "#7C5CFF",
    "#6366F1",
    "#3B9EFF",
    "#2F8CFF",
    "#38BDF8",
    "#4F8EF7",
  ]);
  for (const match of themesBlock.matchAll(/color:\s*"(#[0-9a-f]{6})"/gi)) {
    const color = match[1].toUpperCase();
    assert.ok(
      !bannedThemeColors.has(color),
      `Hub hero theme in hero.ts must not use purple/blue color ${color}`,
    );
  }

  const notesTs = readSrc("hub/pages/notes.ts");
  assert.match(notesTs, /persona\?\.color\s*\?\?\s*pageAccent\(\)/);
});

test("integration_player uses copper-amber #E99A3D while preserving third-party brand colors", () => {
  const settingsMain = readSrc("settings/page-integrations.ts");
  const pillsTs = readSrc("core/pills.ts");
  const musicTs = readSrc("views/music.ts");

  assert.match(
    settingsMain,
    /id:\s*"integration_player"[\s\S]*?color:\s*"var\(--hub-accent\)"/,
  );
  assert.doesNotMatch(
    settingsMain,
    /id:\s*"integration_player"[\s\S]*?color:\s*"#8B5CF6"/i,
  );

  // Preserve third-party brand colors for Spotify and YouTube Music.
  assert.match(
    settingsMain,
    /id:\s*"integration_spotify"[\s\S]*?color:\s*"var\(--brand-spotify\)"/,
  );
  assert.match(
    settingsMain,
    /id:\s*"integration_youtubemusic"[\s\S]*?color:\s*"var\(--brand-youtube\)"/,
  );

  assert.match(pillsTs, /id:\s*"integration_player"[\s\S]*?color:\s*"#E99A3D"/);
  assert.doesNotMatch(
    pillsTs,
    /id:\s*"integration_player"[\s\S]*?color:\s*"#8B5CF6"/i,
  );

  assert.match(
    musicTs,
    /pillDefinition\(PLAYER_ID\)\?\.color\s*\?\?\s*"#E99A3D"/,
  );
  assert.doesNotMatch(musicTs, /#8B5CF6/i);
});

test("painel.css drift guard: zero raw hex colors, linear-gradient, var(--font), or off-scale border-radius values", () => {
  const painelCss = stripComments(readSrc("painel/painel.css"));

  const hexMatches = [...painelCss.matchAll(/#[0-9a-f]{3,8}\b/gi)].map(
    (m) => m[0],
  );
  assert.deepEqual(
    hexMatches,
    [],
    `Raw hex color literal(s) found in painel/painel.css: ${hexMatches.join(", ")}`,
  );

  assert.doesNotMatch(
    painelCss,
    /\blinear-gradient\s*\(/i,
    "painel/painel.css must not use linear-gradient() (Flat-By-Default Rule)",
  );

  assert.doesNotMatch(
    painelCss,
    /var\(\s*--font\s*\)/,
    "painel/painel.css must use var(--hub-font) instead of var(--font)",
  );
  assert.match(
    painelCss,
    /var\(\s*--hub-font\s*\)/,
    "painel/painel.css must reference var(--hub-font)",
  );

  const pnPane = findRuleBody(painelCss, /^\.pn-pane$/);
  assert.ok(pnPane, "expected .pn-pane rule in painel/painel.css");
  assert.match(pnPane, /background:\s*var\(--hub-panel\)/);
  assert.match(pnPane, /border-radius:\s*var\(--radius-panel\)/);
  assert.match(pnPane, /border:\s*1px solid var\(--hub-line\)/);

  const allowedRadiusToken =
    /^(var\(--radius-(sm|md|lg|xl|panel|pill)\)|0|50%|inherit)$/;
  const badRadii = [];
  for (const match of painelCss.matchAll(
    /border(?:-(?:top|bottom)-(?:left|right))?-radius\s*:\s*([^;]+);/gi,
  )) {
    const raw = match[1].trim();
    const parts = raw.split(/\s+/);
    if (!parts.every((p) => allowedRadiusToken.test(p))) {
      badRadii.push(raw);
    }
  }
  assert.deepEqual(
    badRadii,
    [],
    `Off-scale border-radius value(s) found in painel/painel.css: ${badRadii.join(", ")}`,
  );
});

test("desktop stylesheets drift guard: zero off-scale border-radius pixels and shared tokens.css imported", () => {
  const pillCss = readSrc("pill/pill.css");
  assert.match(
    pillCss,
    /^@import\s+"\.\.\/focus-tokens\.css";\r?\n@import\s+"\.\.\/tokens\.css";/,
    "pill/pill.css must import ../tokens.css immediately after ../focus-tokens.css",
  );

  for (const htmlFile of ["../lumen.html"]) {
    const html = readSrc(htmlFile);
    assert.match(
      html,
      /<link\s+rel="stylesheet"\s+href="\/src\/tokens\.css"\s*\/?>/,
      `${htmlFile} must link /src/tokens.css so companion-popover.css resolves --radius-* tokens`,
    );
  }

  const allowedDesktopRadiusPart =
    /^(var\(--radius-(sm|md|lg|xl|panel|pill)\)|0(?:px)?|50%|inherit|(?:[1-4]|1\.5|6|8|10|14|18|22|999)px)$/;
  const desktopStylesheets = [
    "hub/hub.css",
    "style.css",
    "pill/pill.css",
    "settings/settings.css",
    "views/companion-popover.css",
    "views/esperando-voce.css",
  ];

  for (const file of desktopStylesheets) {
    const css = stripComments(readSrc(file));
    const badRadii = [];
    for (const match of css.matchAll(
      /(border(?:-(?:top|bottom)-(?:left|right))?-radius)\s*:\s*([^;]+);/gi,
    )) {
      const prop = match[1];
      const raw = match[2].trim();
      const parts = raw.split(/\s+/);
      if (!parts.every((p) => allowedDesktopRadiusPart.test(p))) {
        badRadii.push(`${prop}: ${raw}`);
      }
    }
    assert.deepEqual(
      badRadii,
      [],
      `Off-scale border-radius value(s) found in ${file}: ${badRadii.join(", ")}`,
    );
  }
});

test("desktop stylesheets drift guard: zero raw hex color literals in style.css, hub.css, settings.css, companion-popover.css, and pill.css", () => {
  const desktopStylesheets = [
    "style.css",
    "hub/hub.css",
    "settings/settings.css",
    "views/companion-popover.css",
    "views/esperando-voce.css",
    "pill/pill.css",
  ];

  for (const file of desktopStylesheets) {
    const css = stripComments(readSrc(file));
    const hexMatches = [...css.matchAll(/#[0-9a-f]{3,8}\b/gi)].map((m) => m[0]);
    assert.deepEqual(
      hexMatches,
      [],
      `Raw hex color literal(s) found in ${file}: ${hexMatches.join(", ")}`,
    );
  }
});

test("island.ts compact notices and vitalsDot ban sky-blue, blue, and purple accents", () => {
  const islandTs = readSrc("island/island.ts");
  const bannedIslandRegex = /(#38bdf8|#3b9eff|#a78bfa)\b/gi;
  const matches = [...islandTs.matchAll(bannedIslandRegex)].map((m) => m[0]);
  assert.deepEqual(
    matches,
    [],
    `Banned blue/purple accent literal(s) found in island/island.ts: ${matches.join(", ")}`,
  );

  assert.match(
    islandTs,
    /pushCompactNotice\(\s*"Resumo de e-mails pronto",\s*"var\(--hub-accent\)"/,
    "mailInboxSummarized must use var(--hub-accent)",
  );
  assert.match(
    islandTs,
    /pushCompactNotice\(\s*"Backup concluído",\s*"var\(--hub-green\)"/,
    "cloudBackup must use var(--hub-green)",
  );
  assert.match(
    islandTs,
    /vitalsDot\.style\.backgroundColor\s*=[\s\S]*?var\(--hub-accent\)[\s\S]*?var\(--amber\)/,
    "vitalsDot must use approved design tokens",
  );
});

test("settings TS drift guard: zero raw hex color literals and zero inline min-width styles in src/settings/*.ts", () => {
  const settingsDir = resolve(srcDir, "settings");
  const tsFiles = readdirSync(settingsDir).filter((f) => f.endsWith(".ts"));
  assert.ok(tsFiles.length > 0, "expected settings TS files");

  const hexViolations = [];
  const minWidthViolations = [];
  for (const file of tsFiles) {
    const raw = readSrc(`settings/${file}`);
    // Strip block and line comments to avoid matching doc comments
    const code = raw
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    const hexes = [...code.matchAll(/#[0-9a-f]{3,8}\b/gi)].map((m) => m[0]);
    if (hexes.length > 0) {
      hexViolations.push(`${file}: ${hexes.join(", ")}`);
    }
    const minWidths = [...code.matchAll(/min-width\s*:/gi)].map((m) => m[0]);
    if (minWidths.length > 0) {
      minWidthViolations.push(`${file}: ${minWidths.length} occurrence(s)`);
    }
  }

  assert.deepEqual(
    hexViolations,
    [],
    `Raw hex color literal(s) found in src/settings/*.ts:\n${hexViolations.join("\n")}`,
  );
  assert.deepEqual(
    minWidthViolations,
    [],
    `Inline min-width style(s) found in src/settings/*.ts:\n${minWidthViolations.join("\n")}`,
  );
});
