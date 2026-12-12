import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { questionContext } from "../src/chat/question.ts";

const capture = {
  name: "capture-1.png",
  path: "C:TempCoucouCapturescapture-1.png",
  capture: true,
};

test("a screen capture goes with the question that follows it, once", () => {
  const sent = { kind: "capture", name: "capture-1.png", path: capture.path };
  assert.deepEqual(questionContext(true, capture, null), sent);
  // Whichever turn the snip was taken before: it is not tied to the first question.
  assert.deepEqual(questionContext(false, capture, null), sent);
  // Already sent with an earlier question: the chip stays, the image does not go again.
  assert.equal(questionContext(false, capture, null, true), null);
});

test("a window on the same turn wins and the capture waits for the next question", () => {
  const win = { appName: "Edge", title: "Docs", url: "https://example.com" };
  assert.deepEqual(questionContext(true, capture, win), {
    kind: "window",
    ...win,
  });
});

test("a dropped file and a window still ride along", () => {
  const file = { name: "a.txt", path: "C:\\inbox\\a.txt" };
  assert.deepEqual(questionContext(true, file, null), {
    kind: "file",
    name: "a.txt",
    path: "C:\\inbox\\a.txt",
  });
  assert.equal(questionContext(false, file, null), null);
  const win = { appName: "Edge", title: "Docs", url: "https://example.com" };
  assert.deepEqual(questionContext(true, file, win), {
    kind: "window",
    ...win,
  });
});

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
