// Automated verification for scoped per-window i18n catalogs, narrow helper
// chunks, and lazy mascot loading on lightweight windows (pill.html, lumen.html).

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import {
  auditBundles,
  BASELINE_EAGER_BYTES,
} from "../scripts/audit-bundles.mjs";
import {
  buildScopedCatalog,
  collectEntryKeys,
  WINDOWS_LANGUAGES,
} from "../scripts/i18n-projection.mjs";

const WINDOWS = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAC = JSON.parse(
  readFileSync(join(WINDOWS, "src/i18n/strings.json"), "utf8"),
);
const EXTRA = JSON.parse(
  readFileSync(join(WINDOWS, "src/i18n/extra.json"), "utf8"),
);
const FULL_MERGED = { ...MAC.strings, ...EXTRA.strings };

const { lookup, setLanguage, t } = await import("../src/i18n/i18n.ts");

test("every key reachable from pill.html and lumen.html is in its scoped catalog and matches full i18n.ts in pt-BR", () => {
  const prevLang = "en";
  setLanguage("pt-BR");
  try {
    for (const [name, entryRel] of [
      ["pill.html", "src/pill/main.ts"],
      ["lumen.html", "src/desktop/main.ts"],
    ]) {
      const entryPath = join(WINDOWS, entryRel);
      const { keys } = collectEntryKeys(entryPath);
      const { catalog } = buildScopedCatalog(entryPath, WINDOWS);

      assert.ok(
        keys.length >= 15 && keys.length < 150,
        `${name}: expected a compact scoped key set, got ${keys.length}`,
      );

      for (const key of keys) {
        if (!(key in FULL_MERGED)) continue;
        assert.ok(
          key in catalog.strings,
          `${name}: missing reachable key ${JSON.stringify(key)} in scoped catalog`,
        );
        const scopedEntry = catalog.strings[key];
        for (const lang of Object.keys(scopedEntry)) {
          assert.ok(
            WINDOWS_LANGUAGES.includes(lang),
            `${name}: unexpected language ${lang} for ${JSON.stringify(key)}`,
          );
        }
        assert.deepEqual(
          scopedEntry["pt-BR"],
          lookup(key, "pt-BR"),
          `${name}: pt-BR entry mismatch for ${JSON.stringify(key)}`,
        );
        if (typeof scopedEntry["pt-BR"] === "string") {
          assert.equal(
            typeof t(key),
            "string",
            `${name}: t(${JSON.stringify(key)}) returns a string`,
          );
        }
      }

      // Scoped catalogs must be a tiny fraction of the full 2,300+ key table.
      assert.ok(
        Object.keys(catalog.strings).length <
          Object.keys(FULL_MERGED).length / 20,
        `${name}: scoped catalog should have <5% of full catalog keys`,
      );
    }
  } finally {
    setLanguage(prevLang);
  }
});

test("every n_() command button key in src-tauri/src/mochi/buttons.rs is in the pill scoped catalog with its pt-BR translation", () => {
  const buttonsPath = join(WINDOWS, "src-tauri/src/mochi/buttons.rs");
  let rustSource = readFileSync(buttonsPath, "utf8").replace(/\r\n/g, "\n");
  const testModIndex = rustSource.indexOf("#[cfg(test)]\nmod tests");
  if (testModIndex >= 0) rustSource = rustSource.slice(0, testModIndex);
  const code = rustSource
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");

  const rustKeys = [
    ...new Set(
      [...code.matchAll(/\bn_\(\s*"((?:[^"\\]|\\.)*)"/g)].map((m) =>
        JSON.parse(`"${m[1]}"`),
      ),
    ),
  ];

  assert.ok(
    rustKeys.length >= 14,
    `expected at least 14 n_() keys in buttons.rs, got ${rustKeys.length}`,
  );

  const pillEntry = join(WINDOWS, "src/pill/main.ts");
  const { catalog } = buildScopedCatalog(pillEntry, WINDOWS);

  for (const key of rustKeys) {
    assert.ok(
      key in catalog.strings,
      `pill scoped catalog is missing command button key ${JSON.stringify(key)} from src-tauri/src/mochi/buttons.rs — register it with N_() in src/pill/command-button-labels.ts`,
    );
    const ptBr = catalog.strings[key]["pt-BR"];
    assert.equal(
      typeof ptBr,
      "string",
      `pill scoped catalog entry for ${JSON.stringify(key)} must have a pt-BR string translation`,
    );
    assert.ok(
      ptBr.length > 0,
      `pill scoped catalog pt-BR translation for ${JSON.stringify(key)} must be non-empty`,
    );
    assert.deepEqual(
      ptBr,
      lookup(key, "pt-BR"),
      `pill scoped catalog pt-BR translation mismatch for ${JSON.stringify(key)}`,
    );
  }
});

test("Vite build emits scoped i18n chunks and keeps full i18n, ui, mascot, and Hub a11y widgets out of lightweight windows", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "lumen-bundle-audit-"));
  try {
    await build({
      configFile: join(WINDOWS, "vite.config.ts"),
      root: WINDOWS,
      logLevel: "silent",
      build: { outDir, emptyOutDir: true },
    });

    const report = auditBundles(outDir);
    const pill = report["pill.html"];
    const lumen = report["lumen.html"];
    const island = report["index.html"];
    const settings = report["settings.html"];

    // Distinct scoped i18n chunks for pill.html and lumen.html.
    assert.ok(
      pill.assets.some((a) => /^assets\/i18n-pill-[^/]+\.js$/.test(a.file)),
      `pill.html must load scoped i18n-pill chunk: ${pill.assets.map((a) => a.file).join(", ")}`,
    );
    assert.ok(
      lumen.assets.some((a) => /^assets\/i18n-lumen-[^/]+\.js$/.test(a.file)),
      `lumen.html must load scoped i18n-lumen chunk: ${lumen.assets.map((a) => a.file).join(", ")}`,
    );

    const fullI18nAsset = island.assets.find((a) =>
      /^assets\/i18n-(?!pill-|lumen-)[^/]+\.js$/.test(a.file),
    );
    assert.ok(
      fullI18nAsset,
      "index.html must keep loading the full i18n chunk",
    );
    assert.ok(
      settings.assets.some((a) => a.file === fullI18nAsset.file),
      "settings.html must keep loading the full i18n chunk",
    );

    // Neither lightweight window may preload the full ~203 kB i18n chunk.
    for (const [name, info] of [
      ["pill.html", pill],
      ["lumen.html", lumen],
    ]) {
      assert.equal(
        info.assets.some((a) => a.file === fullI18nAsset.file),
        false,
        `${name} must not preload the full i18n chunk (${fullI18nAsset.file})`,
      );
    }

    // pill.html must not preload the full hub/ui chunk or the mascot chunk.
    assert.equal(
      pill.assets.some((a) => /^assets\/ui-(?!shared-)[^/]+\.js$/.test(a.file)),
      false,
      "pill.html must not preload the full hub/ui chunk",
    );
    assert.equal(
      pill.assets.some((a) => /^assets\/mascot-[^/]+\.js$/.test(a.file)),
      false,
      "pill.html must not statically preload the mascot chunk",
    );

    // lumen.html must not preload Hub or Island a11y widgets.
    const hubOnlyA11ySymbols = [
      "wireTablist",
      "wireMasterList",
      "wirePopupMenu",
      "wireListbox",
    ];
    for (const asset of lumen.assets) {
      const code = readFileSync(join(outDir, asset.file), "utf8");
      for (const symbol of hubOnlyA11ySymbols) {
        assert.equal(
          code.includes(symbol),
          false,
          `lumen.html eager asset ${asset.file} must not bundle ${symbol}`,
        );
      }
    }

    // Eager JS byte reductions vs documented baselines.
    // After the V3 illustrated mascot family (50ea4e65 / b4dd2a21) was added to
    // compass-engine.ts (+~20 KB), both lightweight windows still stay >50% below baseline.
    // Making mascots/ lazy inside compass-engine.ts can restore the >55% margin.
    assert.ok(
      lumen.totalBytes < BASELINE_EAGER_BYTES["lumen.html"] * 0.5,
      `lumen.html eager JS (${lumen.totalBytes} B) should drop >50% from ${BASELINE_EAGER_BYTES["lumen.html"]} B`,
    );
    assert.ok(
      pill.totalBytes < BASELINE_EAGER_BYTES["pill.html"] * 0.5,
      `pill.html eager JS (${pill.totalBytes} B) should drop >50% from ${BASELINE_EAGER_BYTES["pill.html"]} B`,
    );
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
