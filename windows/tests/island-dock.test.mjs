import test from "node:test";
import assert from "node:assert/strict";
import {
  TOP_DOCK,
  dockOffset,
  dockRadius,
  readDock,
  touchedSides,
} from "../src/island/dock.ts";

test("readDock falls back to the top-centre notch for anything unreadable", () => {
  assert.deepEqual(readDock(null), TOP_DOCK);
  assert.deepEqual(readDock(undefined), TOP_DOCK);
  assert.deepEqual(readDock("bottom"), TOP_DOCK);
  assert.deepEqual(readDock({ edge: "nowhere", along: "end" }), {
    edge: "top",
    along: "end",
  });
  assert.deepEqual(readDock({ edge: "left", along: "sideways" }), {
    edge: "left",
    along: "center",
  });
  assert.deepEqual(readDock({ edge: "bottom", along: "start" }), {
    edge: "bottom",
    along: "start",
  });
});

test("touchedSides lists the edge plus the next side at either end", () => {
  assert.deepEqual([...touchedSides({ edge: "top", along: "center" })].sort(), [
    "top",
  ]);
  assert.deepEqual([...touchedSides({ edge: "top", along: "start" })].sort(), [
    "left",
    "top",
  ]);
  assert.deepEqual([...touchedSides({ edge: "right", along: "end" })].sort(), [
    "bottom",
    "right",
  ]);
});

test("dockRadius keeps the corners against the screen square", () => {
  assert.equal(dockRadius(TOP_DOCK, 14), "0 0 14px 14px");
  assert.equal(
    dockRadius({ edge: "bottom", along: "center" }, 14),
    "14px 14px 0 0",
  );
  assert.equal(dockRadius({ edge: "top", along: "start" }, 14), "0 0 14px 0");
  assert.equal(
    dockRadius({ edge: "left", along: "center" }, 14),
    "0 14px 14px 0",
  );
});

test("dockOffset places the island against its edge in a 720x320 window", () => {
  const vw = 720;
  const vh = 320;
  const w = 288;
  const h = 36;
  assert.deepEqual(
    dockOffset({ edge: "bottom", along: "center" }, vw, vh, w, h),
    { x: 216, y: 284 },
  );
  assert.deepEqual(dockOffset({ edge: "left", along: "end" }, vw, vh, w, h), {
    x: 0,
    y: 284,
  });
  assert.deepEqual(
    dockOffset({ edge: "right", along: "start" }, vw, vh, w, h),
    { x: 432, y: 0 },
  );
});
