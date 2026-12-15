import { defineConfig } from "vite";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { projectCatalog } from "./scripts/i18n-projection.mjs";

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
        // The interface's strings in every language (src/i18n/*.json) make a
        // chunk of their own, kept apart from the code that changes more often.
        manualChunks: (id) => (/[\\/]src[\\/]i18n[\\/][^\\/]+\.json$/.test(id) ? "i18n" : undefined),
      },
    },
    // That chunk is about 0.8 MB and loaded from disk, never downloaded: the
    // default 500 kB warning is meant for web pages.
    chunkSizeWarningLimit: 1200,
  },
});
