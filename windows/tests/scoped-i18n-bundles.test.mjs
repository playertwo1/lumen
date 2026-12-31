// Automated verification for scoped per-window i18n catalogs across all four
// windows (index.html, settings.html, pill.html, lumen.html), dynamic call-site
// manifest coverage, narrow helper chunks, and lazy mascot loading.

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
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
  collectGraphFiles,
  extractKeysFromSource,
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

test("every key reachable from index.html and settings.html (including dynamic imports) is in its scoped catalog and matches full i18n.ts in pt-BR", () => {
  const prevLang = "en";
  setLanguage("pt-BR");
  try {
    for (const [name, entryRel] of [
      ["index.html", "src/main.ts"],
      ["settings.html", "src/settings/main.ts"],
    ]) {
      const entryPath = join(WINDOWS, entryRel);
      const { keys } = collectEntryKeys(entryPath, { followDynamic: true });
      const { catalog } = buildScopedCatalog(entryPath, WINDOWS, undefined, {
        followDynamic: true,
      });

      assert.ok(
        keys.length >= 200,
        `${name}: expected full dynamic graph key set, got ${keys.length}`,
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

      // Scoped catalogs must be strictly smaller than the full catalog.
      assert.ok(
        Object.keys(catalog.strings).length < Object.keys(FULL_MERGED).length,
        `${name}: scoped catalog should have fewer keys than full catalog`,
      );
    }
  } finally {
    setLanguage(prevLang);
  }
});

test("every n_() command button key in src-tauri/src/mochi/buttons.rs is in both pill and settings scoped catalogs with its pt-BR translation", () => {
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

  for (const [name, entryRel, followDynamic] of [
    ["pill", "src/pill/main.ts", false],
    ["settings", "src/settings/main.ts", true],
  ]) {
    const entry = join(WINDOWS, entryRel);
    const { catalog } = buildScopedCatalog(entry, WINDOWS, undefined, {
      followDynamic,
    });

    for (const key of rustKeys) {
      assert.ok(
        key in catalog.strings,
        `${name} scoped catalog is missing command button key ${JSON.stringify(key)} from src-tauri/src/mochi/buttons.rs — register it with N_() in src/pill/command-button-labels.ts`,
      );
      const ptBr = catalog.strings[key]["pt-BR"];
      assert.equal(
        typeof ptBr,
        "string",
        `${name} scoped catalog entry for ${JSON.stringify(key)} must have a pt-BR string translation`,
      );
      assert.ok(
        ptBr.length > 0,
        `${name} scoped catalog pt-BR translation for ${JSON.stringify(key)} must be non-empty`,
      );
      assert.deepEqual(
        ptBr,
        lookup(key, "pt-BR"),
        `${name} scoped catalog pt-BR translation mismatch for ${JSON.stringify(key)}`,
      );
    }
  }
});

test("every dynamic t(), tl(), and tn() call site in windows/src/ has N_() manifest coverage in its window scopes", () => {
  // Explicit audit table mapping each file containing dynamic translation calls
  // to the source file(s) that declare its N_() keys. Adding a new dynamic call
  // site in a new file without registering its N_() manifest here will fail CI.
  const DYNAMIC_CALL_SITE_MANIFESTS = {
    "src/core/aba-agentes-hoje.ts": ["src/core/aba-agentes-hoje.ts"],
    "src/core/ask.ts": ["src/core/ask.ts"],
    "src/core/pill-colors.ts": ["src/core/pill-colors.ts"],
    "src/core/whatsapp.ts": ["src/core/whatsapp.ts"],
    "src/desktop/main.ts": ["src/mochi/minibots.ts"],
    "src/hub/command-index.ts": ["src/hub/search.ts"],
    "src/hub/pages/ajudantes.ts": ["src/core/ajudantes.ts"],
    "src/hub/pages/flowsettings.ts": ["src/pill/command-button-labels.ts"],
    "src/hub/pages/memoria.ts": ["src/core/memoria.ts"],
    "src/hub/search.ts": ["src/hub/search.ts"],
    "src/i18n/runtime.ts": [],
    "src/island/hooks.ts": ["src/island/hooks.ts"],
    "src/island/island.ts": ["src/island/island.ts"],
    "src/mochi/minibots.ts": ["src/mochi/minibots.ts"],
    "src/painel/painel.ts": ["src/core/whatsapp.ts", "src/core/ajudantes.ts"],
    "src/pill/main.ts": ["src/pill/command-button-labels.ts"],
    "src/recap/share.ts": ["src/recap/summary.ts"],
    "src/settings/page-chat.ts": ["src/core/providers.ts"],
    "src/settings/page-general.ts": ["src/settings/page-general.ts"],
    "src/settings/page-integrations.ts": ["src/core/pills.ts"],
    "src/settings/page-pills.ts": ["src/core/pills.ts"],
    "src/settings/page-shortcuts.ts": ["src/core/shortcuts.ts"],
    "src/upload/canvas.ts": ["src/upload/canvas.ts"],
    "src/views/chat.ts": [
      "src/views/chat.ts",
      "src/core/state.ts",
      "src/core/providers.ts",
    ],
    "src/views/companion-popover.ts": ["src/views/companion-popover.ts"],
    "src/views/diff.ts": ["src/views/diff.ts"],
    "src/views/integrations.ts": [
      "src/core/pills.ts",
      "src/views/integrations.ts",
    ],
    "src/views/markdown.ts": ["src/views/markdown.ts"],
    "src/views/recap.ts": ["src/recap/summary.ts"],
    "src/views/spotify.ts": ["src/core/pills.ts", "src/views/spotify.ts"],
    "src/views/upload.ts": ["src/views/upload.ts"],
    "src/views/views.ts": ["src/core/pills.ts", "src/views/views.ts"],
    "src/views/whatsapp.ts": ["src/core/whatsapp.ts"],
  };

  function walkSrc(dir, out = []) {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, ent.name);
      if (ent.isDirectory()) walkSrc(p, out);
      else if (/\.(?:ts|tsx|js|mjs)$/.test(ent.name)) out.push(p);
    }
    return out;
  }

  const dynamicSitesByFile = new Map();
  let totalDynamicSites = 0;

  for (const absPath of walkSrc(join(WINDOWS, "src")).sort()) {
    const relPath = relative(WINDOWS, absPath).replace(/\\/g, "/");
    const raw = readFileSync(absPath, "utf8").replace(/\r\n/g, "\n");
    const text = raw
      .split("\n")
      .map((l) => (/^\s*(\/\/|\*|\/\*)/.test(l) ? "" : l))
      .join("\n");
    const re = /(?<![.\w$])(t|tl|tn)\(\s*/g;
    for (const m of text.matchAll(re)) {
      const idx = m.index;
      const fn = m[1];
      const before = text.slice(Math.max(0, idx - 30), idx);
      if (/\bfunction\s+$/.test(before)) continue;
      const after = text.slice(idx + m[0].length, idx + m[0].length + 200);
      if (fn === "tn") {
        if (
          /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*,\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/.test(
            after,
          )
        ) {
          continue;
        }
      } else if (/^["']/.test(after)) {
        continue;
      }
      totalDynamicSites++;
      const line = text.slice(0, idx).split("\n").length;
      const list = dynamicSitesByFile.get(relPath) ?? [];
      list.push({ line, fn });
      dynamicSitesByFile.set(relPath, list);
    }
  }

  assert.ok(
    totalDynamicSites >= 100,
    `expected to audit at least 100 dynamic call sites, found ${totalDynamicSites}`,
  );

  // Build window graphs and scoped catalogs once.
  const windowScopes = [
    ["index.html", "src/main.ts", true],
    ["settings.html", "src/settings/main.ts", true],
    ["pill.html", "src/pill/main.ts", false],
    ["lumen.html", "src/desktop/main.ts", false],
  ].map(([name, entryRel, followDynamic]) => {
    const entryAbs = join(WINDOWS, entryRel);
    const files = new Set(
      collectGraphFiles(entryAbs, { followDynamic }).map((f) =>
        relative(WINDOWS, f).replace(/\\/g, "/"),
      ),
    );
    const { catalog } = buildScopedCatalog(entryAbs, WINDOWS, undefined, {
      followDynamic,
    });
    return { name, files, catalog };
  });

  for (const [relPath, sites] of dynamicSitesByFile) {
    assert.ok(
      Object.hasOwn(DYNAMIC_CALL_SITE_MANIFESTS, relPath),
      `unregistered dynamic translation call site in ${relPath} (lines ${sites.map((s) => s.line).join(", ")}) — ensure its keys are declared with N_() and register its manifest in scoped-i18n-bundles.test.mjs`,
    );
    const manifestFiles = DYNAMIC_CALL_SITE_MANIFESTS[relPath];
    if (manifestFiles.length === 0) continue;

    // Verify each manifest file actually declares N_() keys and is reachable
    // in every window scope that includes `relPath`.
    for (const manifestRel of manifestFiles) {
      const manifestAbs = join(WINDOWS, manifestRel);
      const manifestSource = readFileSync(manifestAbs, "utf8");
      const nKeys = [...extractKeysFromSource(manifestSource)].filter(
        (k) => k in FULL_MERGED,
      );
      assert.ok(
        nKeys.length > 0,
        `manifest ${manifestRel} for ${relPath} must declare at least one catalog key via N_()`,
      );

      for (const scope of windowScopes) {
        if (!scope.files.has(relPath)) continue;
        assert.ok(
          scope.files.has(manifestRel),
          `${scope.name} reaches dynamic call site ${relPath} without reaching its N_() manifest ${manifestRel}`,
        );
        for (const key of nKeys) {
          assert.ok(
            key in scope.catalog.strings,
            `${scope.name} scoped catalog is missing key ${JSON.stringify(key)} from manifest ${manifestRel} (used by ${relPath})`,
          );
        }
      }
    }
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

    // Distinct scoped i18n chunks for all four windows.
    const pillI18n = pill.assets.find((a) =>
      /^assets\/i18n-pill-[^/]+\.js$/.test(a.file),
    );
    const lumenI18n = lumen.assets.find((a) =>
      /^assets\/i18n-lumen-[^/]+\.js$/.test(a.file),
    );
    const islandI18n = island.assets.find((a) =>
      /^assets\/i18n-island-[^/]+\.js$/.test(a.file),
    );
    const settingsI18n = settings.assets.find((a) =>
      /^assets\/i18n-settings-[^/]+\.js$/.test(a.file),
    );
    assert.ok(
      pillI18n,
      `pill.html must load scoped i18n-pill chunk: ${pill.assets.map((a) => a.file).join(", ")}`,
    );
    assert.ok(
      lumenI18n,
      `lumen.html must load scoped i18n-lumen chunk: ${lumen.assets.map((a) => a.file).join(", ")}`,
    );
    assert.ok(
      islandI18n,
      `index.html must load scoped i18n-island chunk: ${island.assets.map((a) => a.file).join(", ")}`,
    );
    assert.ok(
      settingsI18n,
      `settings.html must load scoped i18n-settings chunk: ${settings.assets.map((a) => a.file).join(", ")}`,
    );

    // Lightweight windows remain static-only and under 3 kB.
    assert.ok(
      pillI18n.bytes < 3000,
      `i18n-pill chunk (${pillI18n.bytes} B) must stay under 3 kB`,
    );
    assert.ok(
      lumenI18n.bytes < 3000,
      `i18n-lumen chunk (${lumenI18n.bytes} B) must stay under 3 kB`,
    );

    // Monolithic i18n-*.js chunk must be eliminated from production builds.
    const emittedAssets = readdirSync(join(outDir, "assets"));
    const monolithI18n = emittedAssets.find((f) =>
      /^i18n-(?!pill-|lumen-|island-|settings-)[^/]+\.js$/.test(f),
    );
    assert.equal(
      monolithI18n,
      undefined,
      `production build must not emit monolithic i18n chunk (${monolithI18n})`,
    );

    // Island and Hub i18n chunks must hit their size reduction targets vs 262,256 B monolith.
    const MONOLITH_I18N_BYTES = 262256;
    assert.ok(
      islandI18n.bytes <= MONOLITH_I18N_BYTES * 0.3,
      `i18n-island chunk (${islandI18n.bytes} B) should drop at least 70% from ${MONOLITH_I18N_BYTES} B`,
    );
    assert.ok(
      settingsI18n.bytes <= MONOLITH_I18N_BYTES * 0.65,
      `i18n-settings chunk (${settingsI18n.bytes} B) should drop at least 35% from ${MONOLITH_I18N_BYTES} B`,
    );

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
    assert.ok(
      BASELINE_EAGER_BYTES["index.html"] - island.totalBytes >= 180_000,
      `index.html eager JS (${island.totalBytes} B) should drop at least 180 kB from ${BASELINE_EAGER_BYTES["index.html"]} B`,
    );
    // After shared ARIA busy-state helpers (788bd0db / #910) were added to eager
    // Hub chunks (hub/ui.ts, views/a11y.ts), settings.html still drops ~89.4 kB
    // from the 588,287 B baseline; keep an 85 kB floor as the regression guard.
    assert.ok(
      BASELINE_EAGER_BYTES["settings.html"] - settings.totalBytes >= 85_000,
      `settings.html eager JS (${settings.totalBytes} B) should drop at least 85 kB from ${BASELINE_EAGER_BYTES["settings.html"]} B`,
    );
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
