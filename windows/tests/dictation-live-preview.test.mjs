import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { livePreviewCard } from "../src/pill/live-preview.ts";

installFakeDom();
const state = {
  phase: "listening",
  edge: "bottom",
  livePreview: { confirmed: "A reunião mudou.", provisional: "<amanhã>" },
};

test("the pill displays confirmed and provisional speech as plain text", () => {
  const card = livePreviewCard(state);
  assert.ok(card);
  const [first, second] = card.find("span");
  assert.equal(first.className, "confirmed");
  assert.equal(first.textContent, "A reunião mudou.");
  assert.equal(second.className, "provisional");
  assert.equal(second.textContent, " <amanhã>");
  assert.equal(card.find("button").length, 0);
});

test("preview is absent while hidden, idle, or processing the final transcript", () => {
  for (const phase of ["idle", "thinking", "failed"])
    assert.equal(livePreviewCard({ ...state, phase }), null);
  assert.equal(livePreviewCard({ ...state, edge: "hidden" }), null);
  assert.equal(livePreviewCard({ ...state, livePreview: null }), null);
  assert.ok(livePreviewCard({ ...state, phase: "locked" }));
});
