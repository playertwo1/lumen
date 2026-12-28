// Loaded before every test file (see the `test` script in package.json).
// Node runs the island's TypeScript as it is; this only supplies what the
// webview and the bundler normally would.

import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { buildScopedCatalog } from "../scripts/i18n-projection.mjs";
import { internals } from "./tauri.mjs";

const WINDOWS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCOPED_I18N_ENTRIES = {
  "virtual:i18n-scope/pill": {
    entry: join(WINDOWS_DIR, "src/pill/main.ts"),
    followDynamic: false,
  },
  "virtual:i18n-scope/lumen": {
    entry: join(WINDOWS_DIR, "src/desktop/main.ts"),
    followDynamic: false,
  },
  "virtual:i18n-scope/island": {
    entry: join(WINDOWS_DIR, "src/main.ts"),
    followDynamic: true,
  },
  "virtual:i18n-scope/settings": {
    entry: join(WINDOWS_DIR, "src/settings/main.ts"),
    followDynamic: true,
  },
};

// The sources import each other without an extension, which Vite resolves.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier in SCOPED_I18N_ENTRIES) {
      return {
        url: `lumen-virtual:///${specifier}`,
        shortCircuit: true,
      };
    }
    const ours = !context.parentURL?.includes("/node_modules/");
    if (ours && specifier.endsWith(".css")) {
      return {
        url: new URL(specifier, context.parentURL).href,
        shortCircuit: true,
      };
    }
    if (
      ours &&
      specifier.startsWith(".") &&
      !/\.(?:[cm]?[jt]s|json)$/.test(specifier)
    ) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
  // Vite imports JSON (src/i18n/*.json) without `with { type: "json" }`;
  // Node would refuse it, so it is handed over as a module.
  load(url, context, nextLoad) {
    if (url.startsWith("lumen-virtual:///")) {
      const id = url.slice("lumen-virtual:///".length);
      const scope = SCOPED_I18N_ENTRIES[id];
      if (scope) {
        const { catalog } = buildScopedCatalog(
          scope.entry,
          WINDOWS_DIR,
          undefined,
          { followDynamic: scope.followDynamic },
        );
        return {
          format: "module",
          source: `export default ${JSON.stringify(catalog)};`,
          shortCircuit: true,
        };
      }
    }
    if (url.endsWith(".css")) {
      return { format: "module", source: "", shortCircuit: true };
    }
    // The animated hero has a parameter property, beyond Node's type stripping:
    // it goes through the TypeScript transform, for every test that mounts a page.
    if (url.startsWith("file:") && url.endsWith("/src/hub/hero.ts")) {
      const { outputText } = ts.transpileModule(
        readFileSync(fileURLToPath(url), "utf8"),
        {
          compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ESNext,
          },
        },
      );
      return { format: "module", source: outputText, shortCircuit: true };
    }
    if (
      url.startsWith("file:") &&
      url.endsWith(".json") &&
      !url.includes("/node_modules/")
    ) {
      const source = readFileSync(fileURLToPath(url), "utf8");
      return {
        format: "module",
        source: `export default ${source};`,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

// The island reaches timers and Tauri through `window`.
globalThis.window = globalThis;
globalThis.__TAURI_INTERNALS__ = internals;
if (typeof globalThis.Image === "undefined") {
  globalThis.Image = class FakeImage {
    src = "";
    complete = false;
    naturalWidth = 0;
    naturalHeight = 0;
  };
}
