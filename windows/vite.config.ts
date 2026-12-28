import { defineConfig } from "vite";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  buildScopedCatalog,
  projectCatalog,
} from "./scripts/i18n-projection.mjs";

const SCOPED_I18N_ENTRIES: Record<
  string,
  { entry: string; followDynamic: boolean }
> = {
  "virtual:i18n-scope/pill": {
    entry: resolve(__dirname, "src/pill/main.ts"),
    followDynamic: false,
  },
  "virtual:i18n-scope/lumen": {
    entry: resolve(__dirname, "src/desktop/main.ts"),
    followDynamic: false,
  },
  "virtual:i18n-scope/island": {
    entry: resolve(__dirname, "src/main.ts"),
    followDynamic: true,
  },
  "virtual:i18n-scope/settings": {
    entry: resolve(__dirname, "src/settings/main.ts"),
    followDynamic: true,
  },
};

export default defineConfig({
  define: { __LUMEN_WINDOWS__: JSON.stringify(true) },
  plugins: [
    {
      name: "lumen-windows-sources",
      enforce: "pre",
      // Lumen on Windows always shows pt-BR (src/i18n/i18n.ts): every window would otherwise parse and keep
      // the 14 languages. "en" stays for the English plural forms tn() falls back to.
      load(id) {
        if (!/[\\/]src[\\/]i18n[\\/](strings|extra)\.json$/.test(id))
          return null;
        return JSON.stringify(
          projectCatalog(JSON.parse(readFileSync(id, "utf8"))),
        );
      },
      transformIndexHtml(html, ctx) {
        const titles: Record<string, string> = {
          "index.html": "Lumen - Ilha",
          "settings.html": "Lumen",
          "pill.html": "Lumen - Ditado",
        };
        const name = basename(
          (ctx.filename || ctx.path || "").replace(/\\/g, "/"),
        );
        const title = titles[name] ?? "Lumen";
        return html
          .replace(/<html\b([^>]*?)\blang="[^"]*"/i, '<html$1lang="pt-BR"')
          .replace(/<title>.*?<\/title>/i, `<title>${title}</title>`)
          .replaceAll(">Loading…<", ">Carregando…<");
      },
    },
    {
      name: "lumen-scoped-i18n",
      enforce: "pre",
      resolveId(id) {
        if (id in SCOPED_I18N_ENTRIES) return `\0${id}`;
        return null;
      },
      load(id) {
        if (!id.startsWith("\0")) return null;
        const scope = SCOPED_I18N_ENTRIES[id.slice(1)];
        if (!scope) return null;
        const { catalog, files } = buildScopedCatalog(
          scope.entry,
          __dirname,
          undefined,
          { followDynamic: scope.followDynamic },
        );
        for (const file of files) this.addWatchFile(file);
        return `export default ${JSON.stringify(catalog)};`;
      },
    },
  ],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
    // Cargo writes and locks files under target/ while Vite starts; watching them
    // crashes Vite on Windows with EBUSY. Tauri watches src-tauri/ itself.
    watch: { ignored: ["**/target/**", "**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    target: "chrome110",
    minify: "esbuild",
    sourcemap: false,
    emptyOutDir: true,
    rollupOptions: {
      input: {
        island: resolve(__dirname, "index.html"),
        settings: resolve(__dirname, "settings.html"),
        lumen: resolve(__dirname, "lumen.html"),
        pill: resolve(__dirname, "pill.html"),
      },
      output: {
        // Keep full i18n catalogs, scoped window catalogs, compass-engine, and
        // bridge in explicit chunks so lightweight windows do not pull unrelated
        // Hub/Island accessibility or full-catalog code.
        manualChunks(id) {
          const normalized = id.replace(/\\/g, "/");
          if (normalized === "\0virtual:i18n-scope/pill") return "i18n-pill";
          if (normalized === "\0virtual:i18n-scope/lumen") return "i18n-lumen";
          if (normalized === "\0virtual:i18n-scope/island")
            return "i18n-island";
          if (normalized === "\0virtual:i18n-scope/settings")
            return "i18n-settings";
          if (/\/src\/i18n\/[^/]+\.json$/.test(normalized)) return "i18n";
          if (/\/src\/lumen\/compass-engine\.ts$/.test(normalized))
            return "compass-engine";
          if (/\/src\/core\/bridge\.ts$/.test(normalized)) return "bridge";
          return undefined;
        },
      },
    },
    // That chunk is about 0.8 MB and loaded from disk, never downloaded: the
    // default 500 kB warning is meant for web pages.
    chunkSizeWarningLimit: 1200,
  },
});
