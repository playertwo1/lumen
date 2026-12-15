// Windows Lumen builds lock UI copy to pt-BR: generalSection() must hide the
// inert Language <select> on Windows while keeping it on non-Windows builds,
// and all static HTML boot pages must declare lang="pt-BR" with Lumen branding.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";

const WINDOWS = join(dirname(fileURLToPath(import.meta.url)), "..");

installFakeDom();
document.getElementById = () => null;
document.documentElement = { dataset: {}, lang: "en" };

const { generalSection } = await import("../src/settings/page-general.ts");
const { LANGUAGES, LUMEN_WINDOWS, t } = await import("../src/i18n/i18n.ts");

test("generalSection() keeps the Language <select> when __LUMEN_WINDOWS__ is unset", () => {
  assert.equal(LUMEN_WINDOWS, false);
  const section = generalSection();
  const labels = section.find("LABEL");
  const langLabel = labels.find((el) => el.textContent === t("Language"));
  assert.ok(
    langLabel,
    "expected Language label in non-Windows generalSection()",
  );

  const selectId = langLabel.getAttribute("for");
  assert.ok(selectId, "Language label should point to a <select> via for");
  const select = section.find("SELECT").find((el) => el.id === selectId);
  assert.ok(select, "expected Language <select> matching label for");

  const options = select.find("OPTION").map((opt) => opt.textContent);
  assert.equal(options[0], t("System"));
  assert.equal(options.length, LANGUAGES.length + 1);
  assert.ok(options.includes("Português (Brasil)"));
  assert.ok(options.includes("English"));
});

test("generalSection() omits the Language <select> when __LUMEN_WINDOWS__ is true", () => {
  const script = `
    globalThis.__LUMEN_WINDOWS__ = true;
    const { installFakeDom } = await import("./tests/fakedom.mjs");
    installFakeDom();
    document.getElementById = () => null;
    document.documentElement = { dataset: {}, lang: "pt-BR" };
    const { generalSection } = await import("./src/settings/page-general.ts");
    const { LUMEN_WINDOWS, t } = await import("./src/i18n/i18n.ts");
    const section = generalSection();
    const labels = section.find("LABEL").map((el) => el.textContent);
    const optionTexts = section
      .find("SELECT")
      .flatMap((sel) => sel.find("OPTION").map((opt) => opt.textContent));
    console.log(JSON.stringify({
      lumenWindows: LUMEN_WINDOWS,
      hasLanguageLabel: labels.includes(t("Language")),
      hasSystemOption: optionTexts.includes(t("System")),
      hasPtBrOption: optionTexts.includes("Português (Brasil)"),
    }));
  `;

  const raw = execFileSync(
    process.execPath,
    ["--import", "./tests/setup.mjs", "--input-type=module", "-e", script],
    { cwd: WINDOWS, encoding: "utf8" },
  );
  const result = JSON.parse(raw.trim().split("\n").at(-1));
  assert.equal(result.lumenWindows, true);
  assert.equal(result.hasLanguageLabel, false);
  assert.equal(result.hasSystemOption, false);
  assert.equal(result.hasPtBrOption, false);
});

test("static HTML boot files declare lang='pt-BR', Lumen titles, and no Coucou/Mochi/Loading… text", () => {
  const expectedTitles = {
    "settings.html": "Lumen",
    "pill.html": "Lumen - Ditado",
    "mochi.html": "Lumen",
    "index.html": "Lumen - Ilha",
    "lumen.html": "Lumen",
  };

  for (const [file, title] of Object.entries(expectedTitles)) {
    const html = readFileSync(join(WINDOWS, file), "utf8");
    assert.match(
      html,
      /<html\b[^>]*\blang="pt-BR"/i,
      `${file} must declare lang="pt-BR"`,
    );
    assert.match(
      html,
      new RegExp(`<title>${title}</title>`),
      `${file} must declare <title>${title}</title>`,
    );
    assert.doesNotMatch(html, /Coucou/, `${file} must not contain Coucou`);
    assert.doesNotMatch(html, /Mochi/, `${file} must not contain Mochi`);
    assert.doesNotMatch(html, /Loading…/, `${file} must not contain Loading…`);
  }

  const settingsHtml = readFileSync(join(WINDOWS, "settings.html"), "utf8");
  assert.ok(
    settingsHtml.includes(">Carregando…<"),
    "settings.html should show Carregando… before hydration",
  );
});

test("vite.config.ts transformIndexHtml rewrites lang, title, and >Loading…< on win32", async () => {
  const { resolveConfig } = await import("vite");
  const config = await resolveConfig(
    {
      configFile: join(WINDOWS, "vite.config.ts"),
      root: WINDOWS,
      logLevel: "error",
    },
    "build",
  );
  const plugin = config.plugins.find(
    (p) => p && typeof p === "object" && p.name === "lumen-windows-sources",
  );
  const transform =
    typeof plugin?.transformIndexHtml === "function"
      ? plugin.transformIndexHtml
      : plugin?.transformIndexHtml?.handler;
  assert.ok(transform, "expected lumen-windows-sources transformIndexHtml");

  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", {
    value: "win32",
    configurable: true,
  });
  try {
    const input =
      '<!doctype html><html lang="en"><head><title>Hub - Coucou</title></head><body><p>Loading…</p></body></html>';
    const out = transform(input, {
      filename: "settings.html",
      path: "/settings.html",
    });
    assert.ok(out.includes('<html lang="pt-BR">'));
    assert.ok(out.includes("<title>Lumen</title>"));
    assert.ok(out.includes("<p>Carregando…</p>"));
    assert.ok(!out.includes("Loading…"));
  } finally {
    Object.defineProperty(process, "platform", originalPlatform);
  }
});
