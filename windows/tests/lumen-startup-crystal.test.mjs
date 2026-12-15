// Regression: island.ts imports src/lumen/greeting directly so the crystal
// greeting is always the file edited, tested, and bundled — preventing a repeat
// of the 0.7.11 fix landing in an unbundled greeting file.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("the Windows launch greeting is the crystal, never the compass", () => {
  assert.match(
    read("src/island/island.ts"),
    /import\s*\{\s*Greeting\s*\}\s*from\s*"\.\.\/lumen\/greeting"/,
  );
  const greeting = read("src/lumen/greeting.ts");
  assert.doesNotMatch(greeting, /compass/i);
  assert.match(greeting, /lumen-crystal\.gif/);
  assert.match(greeting, /lumen-crystal\.png/);
  assert.match(greeting, /prefers-reduced-motion: reduce/);
  for (const f of ["lumen-crystal.gif", "lumen-crystal.png"])
    assert.ok(existsSync(new URL(`../public/${f}`, import.meta.url)));
});
