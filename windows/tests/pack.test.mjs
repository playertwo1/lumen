import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { cleanBundleDir, findSingleBundle } from "../scripts/pack.mjs";

const windowsRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(windowsRoot, "..");

describe("pack.mjs bundle safety", () => {
  it("returns the single matching bundle file", () => {
    const dir = mkdtempSync(join(tmpdir(), "lumen-pack-"));
    try {
      const msi = join(dir, "Lumen_0.8.6_x64_en-US.msi");
      writeFileSync(msi, "msi-bytes");
      writeFileSync(join(dir, "notes.txt"), "ignored");
      assert.equal(findSingleBundle(dir, ".msi"), msi);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("throws when no matching bundle file exists or directory is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "lumen-pack-"));
    try {
      assert.throws(() => findSingleBundle(dir, ".msi"), /No \*\.msi in/);
      assert.throws(
        () => findSingleBundle(join(dir, "missing"), ".msi"),
        /No \*\.msi in/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("throws when multiple stale installers match instead of picking by mtime", () => {
    const dir = mkdtempSync(join(tmpdir(), "lumen-pack-"));
    try {
      writeFileSync(join(dir, "Lumen_0.8.5_x64_en-US.msi"), "old");
      writeFileSync(join(dir, "Lumen_0.8.6_x64_en-US.msi"), "new");
      assert.throws(
        () => findSingleBundle(dir, ".msi"),
        /Multiple \*\.msi files in/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("cleanBundleDir removes stale bundle directories and is idempotent", () => {
    const dir = mkdtempSync(join(tmpdir(), "lumen-pack-"));
    const bundleDir = join(dir, "bundle");
    try {
      mkdirSync(join(bundleDir, "msi"), { recursive: true });
      writeFileSync(join(bundleDir, "msi", "stale.msi"), "stale");
      assert.equal(cleanBundleDir(bundleDir), true);
      assert.equal(existsSync(bundleDir), false);
      assert.equal(cleanBundleDir(bundleDir), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("CI cargo cache and agent-desktop integrity guards", () => {
  it("uses pinned Swatinem/rust-cache with workspaces: windows and distinct shared-key across workflows", () => {
    const workflows = [
      { file: ".github/workflows/windows.yml", expectedCount: 1 },
      { file: ".github/workflows/windows-ci.yml", expectedCount: 1 },
      { file: ".github/workflows/phone-link.yml", expectedCount: 3 },
    ];
    const sharedKeys = new Set();
    let totalBlocks = 0;

    for (const { file, expectedCount } of workflows) {
      const content = readFileSync(join(repoRoot, file), "utf8");
      assert.equal(
        content.includes("actions/cache@"),
        false,
        `${file} must not use raw actions/cache for cargo`,
      );

      const rustCacheRe =
        /uses:\s*Swatinem\/rust-cache@[0-9a-f]{40}[^\r\n]*\r?\n\s+with:\r?\n\s+workspaces:\s*windows\r?\n\s+shared-key:\s*([a-z0-9-]+)/g;
      const matches = [...content.matchAll(rustCacheRe)];
      const crlfMatches = [
        ...content.replace(/\r?\n/g, "\r\n").matchAll(rustCacheRe),
      ];
      assert.equal(
        matches.length,
        expectedCount,
        `${file} should have ${expectedCount} Swatinem/rust-cache step(s)`,
      );
      assert.equal(
        crlfMatches.length,
        expectedCount,
        `${file} should match ${expectedCount} Swatinem/rust-cache step(s) with CRLF line endings`,
      );
      for (const m of matches) {
        assert.equal(
          sharedKeys.has(m[1]),
          false,
          `duplicate shared-key ${m[1]} in ${file}`,
        );
        sharedKeys.add(m[1]);
        totalBlocks += 1;
      }
    }
    assert.equal(totalBlocks, 5);
  });

  it("verifies agent-desktop.exe SHA-256 before calling Get-VersaoDoExe", () => {
    const script = readFileSync(
      join(windowsRoot, "scripts", "fetch-agent-desktop.ps1"),
      "utf8",
    );
    assert.match(script, /\$Sha256Esperado\s*=\s*'[0-9a-f]{64}'/);
    assert.match(script, /\$Sha256ExeEsperado\s*=\s*'[0-9a-f]{64}'/);
    assert.match(script, /\$Sha256LicencaEsperado\s*=\s*'[0-9a-f]{64}'/);

    const hashCheckIdx = script.indexOf("Test-Sha256 $Exe $Sha256ExeEsperado");
    const execCheckIdx = script.indexOf("(Get-VersaoDoExe $Exe)");
    assert.ok(hashCheckIdx > 0, "must check SHA-256 of existing exe");
    assert.ok(
      execCheckIdx > hashCheckIdx,
      "must hash existing exe before executing it",
    );

    const extractedHashIdx = script.indexOf("$hashExe -ne $Sha256ExeEsperado");
    const copyExeIdx = script.indexOf(
      "Copy-Item -LiteralPath $achado.FullName -Destination $Exe",
    );
    assert.ok(extractedHashIdx > 0, "must check SHA-256 of extracted exe");
    assert.ok(
      copyExeIdx > extractedHashIdx,
      "must verify extracted exe SHA-256 before copying",
    );
  });

  it("declares timeout-minutes on every job across all workflows", () => {
    const workflowDir = join(repoRoot, ".github", "workflows");
    const files = readdirSync(workflowDir)
      .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
      .sort();
    assert.ok(files.length >= 7, "expected at least 7 workflow files");

    for (const file of files) {
      const content = readFileSync(join(workflowDir, file), "utf8");
      const jobsIdx = content.search(/^jobs:\s*$/m);
      assert.ok(jobsIdx >= 0, `${file} must define jobs:`);
      const jobsBlock = content.slice(jobsIdx).split(/\r?\n/).slice(1);

      let currentJob = null;
      let hasTimeout = false;
      const checkJob = () => {
        if (currentJob !== null) {
          assert.equal(
            hasTimeout,
            true,
            `${file}: job '${currentJob}' must define timeout-minutes`,
          );
        }
      };

      for (const line of jobsBlock) {
        if (/^[A-Za-z0-9_-]+:/.test(line)) break;
        const jobMatch = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
        if (jobMatch) {
          checkJob();
          currentJob = jobMatch[1];
          hasTimeout = false;
        } else if (currentJob && /^ {4}timeout-minutes:\s*\d+\s*$/.test(line)) {
          hasTimeout = true;
        }
      }
      checkJob();
    }
  });

  it("enables cache: npm and cache-dependency-path on Android setup-node steps", () => {
    const androidYml = readFileSync(
      join(repoRoot, ".github", "workflows", "android.yml"),
      "utf8",
    ).replace(/\r\n/g, "\n");
    assert.match(
      androidYml,
      /actions\/setup-node@[0-9a-f]{40}[^\n]*\n\s+with:\n[\s\S]*?cache:\s*npm[\s\S]*?cache-dependency-path:\s*windows\/package-lock\.json/,
    );

    const phoneLinkYml = readFileSync(
      join(repoRoot, ".github", "workflows", "phone-link.yml"),
      "utf8",
    ).replace(/\r\n/g, "\n");
    const androidJobIdx = phoneLinkYml.search(/^ {2}android:\s*$/m);
    assert.ok(androidJobIdx >= 0, "phone-link.yml must define android job");
    const androidJob = phoneLinkYml.slice(androidJobIdx);
    assert.match(
      androidJob,
      /actions\/setup-node@[0-9a-f]{40}[^\n]*\n\s+with:\n[\s\S]*?cache:\s*npm[\s\S]*?cache-dependency-path:\s*\|[\s\S]*?windows\/package-lock\.json[\s\S]*?android\/relay\/package-lock\.json/,
    );
  });
});
