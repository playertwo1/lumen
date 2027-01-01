import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("the test that writes to the real clipboard stays ignored by default", () => {
  const source = readFileSync(
    new URL("../src-tauri/src/capture.rs", import.meta.url),
    "utf8",
  );
  const at = source.indexOf("fn a_png_round_trips_through_the_clipboard");
  assert.ok(at > 0);
  // The attributes and doc comments stacked right above the function, however long.
  const above = source
    .slice(0, at)
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .slice(0, -1)
    .reverse();
  const stacked = [];
  for (const line of above) {
    if (!/^\s*(#\[|\/\/\/)/.test(line)) break;
    stacked.push(line);
  }
  assert.ok(stacked.some((line) => /^\s*#\[ignore = "/.test(line)));
});
