// Copies the packages Tauri buries in target/release/bundle/ into
// windows/release/, with the names they ship under. Used by `npm run pack` and
// by the release workflows, so both produce exactly the same file names.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bundleRoot = join(root, "target", "release", "bundle");
const outDir = join(root, "release");

/** Remove stale installer bundles before `tauri build`. */
export function cleanBundleDir(dir = bundleRoot) {
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

/**
 * Find the single file in `dir` ending with `suffix`.
 * Throws if zero or multiple matching files exist so stale installers are never
 * silently selected.
 */
export function findSingleBundle(dir, suffix) {
  let files = [];
  try {
    files = readdirSync(dir)
      .filter((f) => f.endsWith(suffix))
      .sort();
  } catch {
    throw new Error(
      `No *${suffix} in ${dir} — run \`npm run tauri build\` first.`,
    );
  }
  if (files.length === 0) {
    throw new Error(
      `No *${suffix} in ${dir} — run \`npm run tauri build\` first.`,
    );
  }
  if (files.length > 1) {
    throw new Error(
      `Multiple *${suffix} files in ${dir} (${files.join(", ")}) — clean stale bundles with \`node scripts/pack.mjs --clean\` before running \`tauri build\`.`,
    );
  }
  return join(dir, files[0]);
}

function main() {
  if (process.argv.includes("--clean")) {
    const cleaned = cleanBundleDir(bundleRoot);
    if (cleaned) {
      console.log(`Cleaned stale bundles in ${bundleRoot}`);
    }
    return;
  }

  const { version } = JSON.parse(
    readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"),
  );

  // What each platform ships: where Tauri puts it, how to recognise it, and the
  // names it is published under (the rolling name, when there is one, always
  // points at the latest release).
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const debArch = process.arch === "arm64" ? "arm64" : "amd64";
  const PACKAGES = {
    win32: [
      {
        dir: "nsis",
        suffix: "-setup.exe",
        names: [
          `Lumen-Windows-${version}-setup.exe`,
          "Lumen-Windows-setup.exe",
        ],
      },
      {
        dir: "msi",
        suffix: ".msi",
        names: [`Lumen-Windows-${version}.msi`, "Lumen-Windows.msi"],
      },
    ],
    linux: [
      {
        dir: "appimage",
        suffix: ".AppImage",
        names: [
          `Coucou-Linux-${version}-${arch}.AppImage`,
          `Coucou-Linux-${arch}.AppImage`,
        ],
      },
      {
        dir: "deb",
        suffix: ".deb",
        names: [`Coucou-Linux-${version}-${debArch}.deb`],
      },
      {
        dir: "rpm",
        suffix: ".rpm",
        names: [`Coucou-Linux-${version}-${arch}.rpm`],
      },
    ],
  };

  const packages = PACKAGES[process.platform];
  if (!packages) {
    console.error(`Nothing to pack on ${process.platform}.`);
    process.exit(1);
  }

  mkdirSync(outDir, { recursive: true });

  const written = [];

  if (process.platform === "win32") {
    const hook = join(root, "target", "release", "coucou-hook.exe");
    if (!existsSync(hook)) {
      console.error(`No hook relay at ${hook} — build it before packing.`);
      process.exit(1);
    }
    const hookDest = join(outDir, "lumen-hook.exe");
    copyFileSync(hook, hookDest);
    written.push(hookDest);

    const app = join(root, "target", "release", "lumen.exe");
    if (existsSync(app)) {
      const appDest = join(outDir, "lumen.exe");
      copyFileSync(app, appDest);
      written.push(appDest);
    }
  }

  for (const { dir, suffix, names } of packages) {
    let built;
    try {
      built = findSingleBundle(join(bundleRoot, dir), suffix);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
    for (const name of names) {
      const dest = join(outDir, name);
      copyFileSync(built, dest);
      written.push(dest);
    }
  }

  console.log("\n  Packages ready\n");
  for (const f of written) {
    const mb = (statSync(f).size / 1024 / 1024).toFixed(2);
    console.log(`  ${f}  (${mb} MB)`);
  }
  console.log();
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main();
}
