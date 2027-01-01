// Build-time catalog projection for the Windows Lumen (scripts/i18n-projection.mjs):
// pt-BR + "en" survive, every key stays, the originals are untouched and extra.json still wins.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  collectGraphFiles,
  projectCatalog,
  WINDOWS_LANGUAGES,
} from "../scripts/i18n-projection.mjs";

const WINDOWS = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => JSON.parse(readFileSync(join(WINDOWS, f), "utf8"));
const MAC = read("src/i18n/strings.json");
const EXTRA = read("src/i18n/extra.json");

test("keeps every key and only pt-BR and en, byte for byte", () => {
  for (const catalog of [MAC, EXTRA]) {
    const projected = projectCatalog(catalog);
    assert.deepEqual(
      Object.keys(projected.strings),
      Object.keys(catalog.strings),
    );
    for (const [key, entry] of Object.entries(catalog.strings)) {
      const out = projected.strings[key];
      for (const lang of Object.keys(out))
        assert.ok(WINDOWS_LANGUAGES.includes(lang), `${key}: ${lang}`);
      for (const lang of WINDOWS_LANGUAGES)
        assert.deepEqual(out[lang], entry[lang], `${key}: ${lang}`);
    }
  }
});

test("keeps plural forms and interpolation placeholders", () => {
  const pluralCatalog = [MAC, EXTRA].find((catalog) =>
    Object.values(catalog.strings).some(
      (e) => e["pt-BR"] && typeof e["pt-BR"] === "object",
    ),
  );
  assert.ok(pluralCatalog, "catalog has a pt-BR plural");
  const plural = Object.entries(pluralCatalog.strings).find(
    ([, e]) => e["pt-BR"] && typeof e["pt-BR"] === "object",
  );
  assert.ok(plural, "catalog has a pt-BR plural");
  assert.deepEqual(
    projectCatalog(pluralCatalog).strings[plural[0]]["pt-BR"],
    plural[1]["pt-BR"],
  );
  const withVars = Object.entries(MAC.strings).find(
    ([k, e]) => /\{\w+\}/.test(k) && typeof e["pt-BR"] === "string",
  );
  assert.ok(withVars);
  assert.equal(
    projectCatalog(MAC).strings[withVars[0]]["pt-BR"],
    withVars[1]["pt-BR"],
  );
});

test("drops the other languages, so the projection is much smaller", () => {
  const full = JSON.stringify(MAC).length + JSON.stringify(EXTRA).length;
  const small =
    JSON.stringify(projectCatalog(MAC)).length +
    JSON.stringify(projectCatalog(EXTRA)).length;
  assert.ok(small < full / 4, `${small} vs ${full}`);
  const sample = Object.values(projectCatalog(MAC).strings).find(
    (e) => e["pt-BR"],
  );
  assert.deepEqual(
    Object.keys(sample).filter((l) => l !== "en"),
    ["pt-BR"],
  );
});

test("does not mutate the catalog it was given (the originals stay whole)", () => {
  const copy = structuredClone(MAC);
  projectCatalog(copy);
  assert.deepEqual(copy, MAC);
  assert.ok(
    Object.values(MAC.strings).some((e) => e.de || e.fr),
    "original still has other languages",
  );
});

test("extra.json still wins over strings.json after projection", () => {
  const merged = {
    ...projectCatalog(MAC).strings,
    ...projectCatalog(EXTRA).strings,
  };
  const overridden = Object.keys(EXTRA.strings).filter(
    (k) => k in MAC.strings && EXTRA.strings[k]["pt-BR"],
  );
  for (const key of overridden)
    assert.deepEqual(merged[key], projectCatalog(EXTRA).strings[key]);
});

test("a key with no pt-BR text keeps no text, so lookup falls back to the English key", () => {
  const projected = projectCatalog({ strings: { Hello: { de: "Hallo" } } });
  assert.deepEqual(projected.strings.Hello, {});
});

test("the Vite config applies the projection unconditionally", () => {
  const cfg = readFileSync(join(WINDOWS, "vite.config.ts"), "utf8");
  assert.doesNotMatch(cfg, /process\.platform\s*[!=]==\s*"win32"/);
  assert.match(
    cfg,
    /!\/\[\\\\\/\]src\[\\\\\/\]i18n\[\\\\\/\]\(strings\|extra\)\\\.json\$\/\.test\(id\)\)[\s\S]*?return null;\s*\n\s*return JSON\.stringify\(\s*projectCatalog\(/,
  );
});

test("collectGraphFiles follows dynamic import() only when followDynamic is true", () => {
  const islandEntry = join(WINDOWS, "src/main.ts");
  const staticOnly = collectGraphFiles(islandEntry);
  const withDynamic = collectGraphFiles(islandEntry, { followDynamic: true });

  const recapFile = join(WINDOWS, "src/recap/recap.ts");
  assert.equal(
    staticOnly.includes(recapFile),
    false,
    "static-only traversal must not follow dynamic import('./recap/recap')",
  );
  assert.equal(
    withDynamic.includes(recapFile),
    true,
    "followDynamic traversal must include dynamically imported src/recap/recap.ts",
  );

  // Type-only import() expressions (e.g. `import("../pill/mascot").PillMascot`) must not be followed.
  const flowFiles = collectGraphFiles(join(WINDOWS, "src/core/flow.ts"), {
    followDynamic: true,
  });
  assert.equal(
    flowFiles.includes(join(WINDOWS, "src/pill/mascot.ts")),
    false,
    "followDynamic must skip type-only import() expressions",
  );
});
