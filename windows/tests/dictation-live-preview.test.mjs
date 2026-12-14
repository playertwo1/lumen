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
  assert.equal(card.getAttribute("role"), "region");
  assert.equal(card.getAttribute("aria-label"), "Prévia do ditado");
  assert.equal(card.getAttribute("aria-live"), null);
  const [first, second] = card.find("span");
  assert.equal(first.className, "confirmed");
  assert.equal(first.textContent, "A reunião mudou.");
  assert.equal(second.className, "provisional");
  assert.equal(second.textContent, " <amanhã>");
  assert.equal(card.find("button").length, 0);
});

test("preview stays visible while thinking with Transcrevendo label and is absent when hidden, idle, or failed", () => {
  for (const phase of ["idle", "failed"])
    assert.equal(livePreviewCard({ ...state, phase }), null);
  assert.equal(livePreviewCard({ ...state, edge: "hidden" }), null);
  assert.equal(livePreviewCard({ ...state, livePreview: null }), null);

  const locked = livePreviewCard({ ...state, phase: "locked" });
  assert.ok(locked);
  assert.equal(locked.find(".live-preview-label")[0].textContent, "Ouvindo");

  const thinking = livePreviewCard({ ...state, phase: "thinking" });
  assert.ok(thinking);
  assert.equal(
    thinking.find(".live-preview-label")[0].textContent,
    "Transcrevendo",
  );
  assert.equal(thinking.find(".confirmed")[0].textContent, "A reunião mudou.");
});
