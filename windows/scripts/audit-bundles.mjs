// Audits eager JavaScript bytes across all four built HTML entrypoints in windows/dist/.
// Usage: node scripts/audit-bundles.mjs [distDir]

import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WINDOWS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRYPOINTS = ["index.html", "settings.html", "lumen.html", "pill.html"];

export const BASELINE_EAGER_BYTES = {
  "index.html": 767149,
  "settings.html": 588287,
  "lumen.html": 367043,
  "pill.html": 383179,
};

/** Parses eager JS asset paths (<script type="module" src=...> and <link rel="modulepreload" href=...>) from HTML. */
export function parseEagerJsAssets(html) {
  const assets = [];
  const seen = new Set();
  for (const match of html.matchAll(
    /<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+\.js)"/gi,
  )) {
    if (!seen.has(match[1])) {
      seen.add(match[1]);
      assets.push({ kind: "entry", href: match[1] });
    }
  }
  for (const match of html.matchAll(
    /<link\b[^>]*\brel="modulepreload"[^>]*\bhref="([^"]+\.js)"/gi,
  )) {
    if (!seen.has(match[1])) {
      seen.add(match[1]);
      assets.push({ kind: "preload", href: match[1] });
    }
  }
  return assets;
}

/** Measures eager JS bytes per entrypoint in `distDir`. */
export function auditBundles(distDir = join(WINDOWS_DIR, "dist")) {
  const results = {};
  for (const htmlName of ENTRYPOINTS) {
    const htmlPath = join(distDir, htmlName);
    const html = readFileSync(htmlPath, "utf8");
    const assets = parseEagerJsAssets(html).map((asset) => {
      const rel = asset.href.replace(/^\/+/, "");
      const filePath = join(distDir, rel);
      const bytes = statSync(filePath).size;
      return { ...asset, file: rel, bytes };
    });
    const totalBytes = assets.reduce((sum, a) => sum + a.bytes, 0);
    const baseline = BASELINE_EAGER_BYTES[htmlName] ?? null;
    const savedBytes = baseline !== null ? baseline - totalBytes : null;
    const reductionPct =
      baseline !== null ? ((baseline - totalBytes) / baseline) * 100 : null;
    results[htmlName] = {
      totalBytes,
      baseline,
      savedBytes,
      reductionPct,
      assets,
    };
  }
  return results;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const distDir = process.argv[2]
    ? resolve(process.argv[2])
    : join(WINDOWS_DIR, "dist");
  const report = auditBundles(distDir);
  for (const [entry, info] of Object.entries(report)) {
    const delta =
      info.baseline !== null
        ? ` (baseline ${info.baseline.toLocaleString("en-US")} B, saved ${info.savedBytes.toLocaleString("en-US")} B / -${info.reductionPct.toFixed(1)}%)`
        : "";
    console.log(
      `${entry}: ${info.totalBytes.toLocaleString("en-US")} B eager JS${delta}`,
    );
    for (const a of info.assets) {
      console.log(
        `  [${a.kind}] ${a.file}: ${a.bytes.toLocaleString("en-US")} B`,
      );
    }
  }
}
