import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

document.getElementById = () => null;
const docListeners = new Map();
document.addEventListener = (type, fn) => {
  const list = docListeners.get(type) ?? [];
  list.push(fn);
  docListeners.set(type, list);
};
document.removeEventListener = (type, fn) => {
  const list = docListeners.get(type);
  if (!list) return;
  const idx = list.indexOf(fn);
  if (idx !== -1) list.splice(idx, 1);
};

const winListeners = new Map();
window.addEventListener = (type, fn) => {
  const list = winListeners.get(type) ?? [];
  list.push(fn);
  winListeners.set(type, list);
};
window.removeEventListener = (type, fn) => {
  const list = winListeners.get(type);
  if (!list) return;
  const idx = list.indexOf(fn);
  if (idx !== -1) list.splice(idx, 1);
};
window.innerWidth = 1024;
window.innerHeight = 768;

const { closeColorPalette, colorDot } = await import(
  "../src/settings/colors.ts"
);
const { runPageCleanups } = await import("../src/settings/context.ts");

function attachHub() {
  document.body.children.length = 0;
  const hub = document.createElement("div");
  hub.id = "hub";
  document.body.append(hub);
  return hub;
}

beforeEach(() => {
  closeColorPalette();
  docListeners.clear();
  winListeners.clear();
});

test("runPageCleanups closes open color palette, removes listeners, and restores #hub from inert", () => {
  const hub = attachHub();
  const dot = colorDot(
    { id: "claude", name: "Claude", color: "#c9956a" },
    "width:10px;height:10px",
    () => ({}),
    () => {},
  );
  dot.getBoundingClientRect = () => ({
    left: 100,
    top: 100,
    bottom: 112,
    right: 112,
  });
  hub.append(dot);

  dot.fire("click");
  assert.equal(document.body.find(".palette").length, 1);
  assert.equal(dot.getAttribute("aria-expanded"), "true");
  assert.equal(hub.inert, true);

  runPageCleanups();

  assert.equal(document.body.find(".palette").length, 0);
  assert.equal(dot.getAttribute("aria-expanded"), "false");
  assert.ok(!hub.inert);
  assert.equal(hub.getAttribute("inert"), null);
  assert.equal((docListeners.get("mousedown") ?? []).length, 0);
  assert.equal((winListeners.get("resize") ?? []).length, 0);
  assert.equal((winListeners.get("scroll") ?? []).length, 0);
});

test("same-dot click/keyboard toggles closed while different-dot switches directly to the new palette", () => {
  const hub = attachHub();
  const dotA = colorDot(
    { id: "claude", name: "Claude", color: "#c9956a" },
    "width:10px;height:10px",
    () => ({}),
    () => {},
  );
  const dotB = colorDot(
    { id: "codex", name: "Codex", color: "#6a95c9" },
    "width:10px;height:10px",
    () => ({}),
    () => {},
  );
  for (const d of [dotA, dotB]) {
    d.getBoundingClientRect = () => ({
      left: 100,
      top: 100,
      bottom: 112,
      right: 112,
    });
    hub.append(d);
  }

  // Open dotA via click
  dotA.fire("click");
  assert.equal(document.body.find(".palette").length, 1);
  assert.equal(dotA.getAttribute("aria-expanded"), "true");
  assert.equal(dotB.getAttribute("aria-expanded"), "false");

  // Click dotB: switches to dotB's palette instead of just closing
  dotB.fire("click");
  assert.equal(document.body.find(".palette").length, 1);
  assert.equal(dotA.getAttribute("aria-expanded"), "false");
  assert.equal(dotB.getAttribute("aria-expanded"), "true");

  // Click dotB again: toggles closed
  dotB.fire("click");
  assert.equal(document.body.find(".palette").length, 0);
  assert.equal(dotB.getAttribute("aria-expanded"), "false");
  assert.ok(!hub.inert);

  // Enter opens dotA, Space on dotA toggles closed
  dotA.fire("keydown", { key: "Enter" });
  assert.equal(document.body.find(".palette").length, 1);
  assert.equal(dotA.getAttribute("aria-expanded"), "true");

  dotA.fire("keydown", { key: " " });
  assert.equal(document.body.find(".palette").length, 0);
  assert.equal(dotA.getAttribute("aria-expanded"), "false");
});
