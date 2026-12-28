// Build-time projection of the interface catalogs (src/i18n/strings.json, extra.json).
// The Windows Lumen shows pt-BR only (src/i18n/i18n.ts), so its bundle keeps pt-BR plus "en"
// (the English plural forms tn() falls back to) and drops the other languages. The files on
// disk are never modified, the Rust side keeps embedding them whole, and a key missing from the
// projection still falls back to its own English text.

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const WINDOWS_LANGUAGES = ["pt-BR", "en"];

/** Returns a copy of a catalog with only `keep` languages per entry; the input is left untouched. */
export function projectCatalog(catalog, keep = WINDOWS_LANGUAGES) {
  const out = { ...catalog, strings: {} };
  for (const [key, entry] of Object.entries(catalog.strings)) {
    const kept = {};
    for (const lang of Object.keys(entry))
      if (keep.includes(lang)) kept[lang] = entry[lang];
    out.strings[key] = kept;
  }
  return out;
}

const DOUBLE_STR = String.raw`"((?:[^"\\]|\\.)*)"`;
const SINGLE_STR = String.raw`'((?:[^'\\]|\\.)*)'`;
const unquoteDouble = (s) => JSON.parse(`"${s}"`);
const unquoteSingle = (s) => s.replace(/\\'/g, "'").replace(/\\\\/g, "\\");

const IMPORT_RE =
  /(?:import|export)\s+(?!type\b)(?:[^;"']*\s+from\s+)?["']([^"']+)["']/g;
const DYNAMIC_IMPORT_RE =
  /(?:typeof\s+|:\s*|<\s*)?\bimport\(\s*["']([^"']+)["']\s*\)/g;

function stripCommentLines(text) {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
}

function resolveRelativeSource(fromFile, specifier) {
  if (!specifier.startsWith(".")) return null;
  if (specifier.endsWith(".css")) return null;
  const base = resolve(dirname(fromFile), specifier);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.js`,
    `${base}.mjs`,
    join(base, "index.ts"),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

/**
 * Collects TypeScript/JavaScript source files reachable from `entryFile`.
 * Follows static imports by default; pass `{ followDynamic: true }` to also
 * follow runtime dynamic `import("...")` specifiers.
 */
export function collectGraphFiles(entryFile, options = {}) {
  const { followDynamic = false } = options;
  const visited = new Set();
  const queue = [resolve(entryFile)];
  while (queue.length > 0) {
    const file = queue.shift();
    if (visited.has(file)) continue;
    visited.add(file);
    if (!/\.(?:[cm]?[jt]s|tsx)$/.test(file)) continue;
    const text = stripCommentLines(readFileSync(file, "utf8"));
    for (const match of text.matchAll(IMPORT_RE)) {
      const target = resolveRelativeSource(file, match[1]);
      if (target && !visited.has(target)) queue.push(target);
    }
    if (followDynamic) {
      for (const match of text.matchAll(DYNAMIC_IMPORT_RE)) {
        if (/^(?:typeof\b|:|<)/.test(match[0])) continue;
        const target = resolveRelativeSource(file, match[1]);
        if (target && !visited.has(target)) queue.push(target);
      }
    }
  }
  return [...visited].sort();
}

/** Extracts literal t(), tl(), tn(), and N_() translation keys from source text. */
export function extractKeysFromSource(sourceText) {
  const keys = new Set();
  const text = stripCommentLines(sourceText);
  for (const m of text.matchAll(
    new RegExp(String.raw`\b(?:t|tl|N_)\(\s*${DOUBLE_STR}`, "g"),
  ))
    keys.add(unquoteDouble(m[1]));
  for (const m of text.matchAll(
    new RegExp(String.raw`\b(?:t|tl|N_)\(\s*${SINGLE_STR}`, "g"),
  ))
    keys.add(unquoteSingle(m[1]));
  for (const m of text.matchAll(
    new RegExp(String.raw`\btn\(\s*${DOUBLE_STR}\s*,\s*${DOUBLE_STR}`, "g"),
  ))
    keys.add(unquoteDouble(m[2]));
  for (const m of text.matchAll(
    new RegExp(String.raw`\btn\(\s*${SINGLE_STR}\s*,\s*${SINGLE_STR}`, "g"),
  ))
    keys.add(unquoteSingle(m[2]));
  return keys;
}

/** Collects all literal translation keys reachable from `entryFile`'s import graph. */
export function collectEntryKeys(entryFile, options = {}) {
  const keys = new Set();
  const files = collectGraphFiles(entryFile, options);
  for (const file of files) {
    if (!/\.(?:[cm]?[jt]s|tsx)$/.test(file)) continue;
    for (const key of extractKeysFromSource(readFileSync(file, "utf8"))) {
      keys.add(key);
    }
  }
  return { files, keys: [...keys].sort() };
}

/**
 * Projects and scopes `mac` + `extra` catalogs (with `extra` winning over `mac`)
 * to only the given `keys` and `keep` languages.
 */
export function scopeCatalog({ mac, extra, keys, keep = WINDOWS_LANGUAGES }) {
  const merged = {
    ...mac.strings,
    ...extra.strings,
  };
  const strings = {};
  for (const key of keys) {
    const entry = merged[key];
    if (!entry) continue;
    const kept = {};
    for (const lang of Object.keys(entry)) {
      if (keep.includes(lang)) kept[lang] = entry[lang];
    }
    strings[key] = kept;
  }
  return { strings };
}

/** Builds a scoped, projected catalog for a window entrypoint. */
export function buildScopedCatalog(
  entryFile,
  windowsDir,
  keep = WINDOWS_LANGUAGES,
  options = {},
) {
  const macPath = join(windowsDir, "src/i18n/strings.json");
  const extraPath = join(windowsDir, "src/i18n/extra.json");
  const mac = JSON.parse(readFileSync(macPath, "utf8"));
  const extra = JSON.parse(readFileSync(extraPath, "utf8"));
  const { files, keys } = collectEntryKeys(entryFile, options);
  return {
    catalog: scopeCatalog({ mac, extra, keys, keep }),
    files: [...files, macPath, extraPath],
    keys,
  };
}
