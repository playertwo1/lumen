// O menu "⋯" da ilha: onde cai, quanto a janela cresce e se o menu inteiro fica dentro da área que
// aceita clique (island-menu-fit.ts). A janela é PANEL_H de altura e a ilha fica encostada no lado
// que o dock diz; o teste percorre todas as bordas, cantos e alturas de ilha.

import test from "node:test";
import assert from "node:assert/strict";
import { dockOffset } from "../src/island/dock.ts";
import {
  MENU_GAP,
  MENU_ROOM_MAX,
  MENU_TOP,
  clickArea,
  clickAreaWith,
  menuFit,
} from "../src/island/menu-fit.ts";

const PANEL_H = 320;
const PANEL_W = 720;
const ISLAND_W = 640;

const DOCKS = [
  { edge: "top", along: "center" },
  { edge: "top", along: "start" },
  { edge: "top", along: "end" },
  { edge: "bottom", along: "center" },
  { edge: "bottom", along: "start" },
  { edge: "bottom", along: "end" },
  { edge: "left", along: "center" },
  { edge: "left", along: "start" },
  { edge: "left", along: "end" },
  { edge: "right", along: "center" },
  { edge: "right", along: "start" },
  { edge: "right", along: "end" },
];

/** Where the menu lands in window px for a fit: the window grows by `room`, the island sits by its dock. */
function place(dock, islandH, fit, menuH) {
  const H = PANEL_H + fit.room;
  const island = dockOffset(dock, PANEL_W, H, ISLAND_W, islandH);
  const shown = Math.min(menuH, fit.maxHeight);
  return {
    island: { x: island.x, y: island.y, w: ISLAND_W, h: islandH },
    menu: {
      x: island.x + ISLAND_W - 40 - 220,
      y: island.y + fit.top,
      w: 220,
      h: shown,
    },
    H,
    shown,
  };
}

test("a short menu on the notch needs no room and fits as it is", () => {
  const fit = menuFit({
    dock: { edge: "top", along: "center" },
    island: { w: ISLAND_W, h: 160 },
    baseH: PANEL_H,
    menu: { w: 220, h: 200 },
  });
  assert.equal(fit.room, 0);
  assert.equal(fit.up, false);
  assert.equal(fit.top, MENU_TOP);
  assert.ok(fit.maxHeight >= 200);
});

test("the notch menu grows the window just enough to show every item", () => {
  // The menu with the focus item is about 307 px (281 px before it, plus one 26 px row): 40 px down from the header plus its height is past 320.
  const fit = menuFit({
    dock: { edge: "top", along: "center" },
    island: { w: ISLAND_W, h: 160 },
    baseH: PANEL_H,
    menu: { w: 220, h: 307 },
  });
  assert.equal(fit.up, false);
  assert.ok(fit.room >= MENU_TOP + 307 - PANEL_H, `room ${fit.room}`);
  assert.ok(
    fit.room <= 2 + MENU_TOP + 307 - PANEL_H,
    `no more room than needed: ${fit.room}`,
  );
  assert.ok(fit.maxHeight >= 307, "no scroll when the room is granted");
});

test("with the menu open, every corner, edge and island height keeps the whole menu inside the window", () => {
  for (const dock of DOCKS) {
    for (const islandH of [160, 204, 232, 300]) {
      for (const menuH of [120, 281, 307]) {
        const fit = menuFit({
          dock,
          island: { w: ISLAND_W, h: islandH },
          baseH: PANEL_H,
          menu: { w: 220, h: menuH },
        });
        const p = place(dock, islandH, fit, menuH);
        const where = `${dock.edge}/${dock.along} island ${islandH} menu ${menuH}`;
        assert.ok(
          p.menu.y >= 0,
          `${where}: menu top ${p.menu.y} is inside the window`,
        );
        assert.ok(
          p.menu.y + p.menu.h <= p.H + 0.5,
          `${where}: menu bottom ${p.menu.y + p.menu.h} is inside the window (${p.H})`,
        );
        assert.ok(
          p.menu.x >= 0 && p.menu.x + p.menu.w <= PANEL_W,
          `${where}: menu inside sideways too`,
        );
        assert.equal(
          fit.maxHeight >= menuH,
          true,
          `${where}: whole menu shown without scroll`,
        );
      }
    }
  }
});

test("the click area holds the island and the whole menu, so every item takes the click", () => {
  for (const dock of DOCKS) {
    const islandH = 160;
    const fit = menuFit({
      dock,
      island: { w: ISLAND_W, h: islandH },
      baseH: PANEL_H,
      menu: { w: 220, h: 307 },
    });
    const p = place(dock, islandH, fit, 307);
    const area = clickArea(p.island, p.menu);
    for (const r of [p.island, p.menu]) {
      assert.ok(
        area.x <= r.x && area.y <= r.y,
        `${dock.edge}/${dock.along}: area starts before`,
      );
      assert.ok(
        area.x + area.w >= r.x + r.w && area.y + area.h >= r.y + r.h,
        `${dock.edge}/${dock.along}: area ends after`,
      );
    }
  }
});

test("a bottom dock opens the menu above the island, with the gap", () => {
  const fit = menuFit({
    dock: { edge: "bottom", along: "center" },
    island: { w: ISLAND_W, h: 160 },
    baseH: PANEL_H,
    menu: { w: 220, h: 307 },
  });
  assert.equal(fit.up, true);
  assert.equal(fit.top, -(MENU_GAP + 307));
  const p = place({ edge: "bottom", along: "center" }, 160, fit, 307);
  assert.ok(p.menu.y >= 0);
  assert.ok(
    p.menu.y + p.menu.h <= p.island.y - MENU_GAP + 0.5,
    "menu ends above the island",
  );
});

test("a menu too tall for the room the window can take scrolls inside it", () => {
  const fit = menuFit({
    dock: { edge: "top", along: "center" },
    island: { w: ISLAND_W, h: 160 },
    baseH: PANEL_H,
    menu: { w: 220, h: 2000 },
  });
  assert.equal(fit.room, MENU_ROOM_MAX);
  assert.equal(fit.maxHeight, PANEL_H + MENU_ROOM_MAX - MENU_TOP);
  assert.ok(fit.maxHeight < 2000, "capped, so it scrolls");
});

test("the room never goes negative and the island's own height does not change the notch rule", () => {
  for (const islandH of [0, 40, 160, 320]) {
    const fit = menuFit({
      dock: { edge: "top", along: "center" },
      island: { w: ISLAND_W, h: islandH },
      baseH: PANEL_H,
      menu: { w: 220, h: 100 },
    });
    assert.equal(fit.room, 0);
    assert.equal(fit.top, MENU_TOP);
  }
});

test("clickArea is the bounding box of the island and the menu", () => {
  assert.deepEqual(
    clickArea(
      { x: 40, y: 0, w: 640, h: 160 },
      { x: 420, y: 40, w: 220, h: 307 },
    ),
    { x: 40, y: 0, w: 640, h: 347 },
  );
  assert.deepEqual(
    clickArea(
      { x: 40, y: 0, w: 640, h: 160 },
      { x: 420, y: 40, w: 220, h: 100 },
    ),
    { x: 40, y: 0, w: 640, h: 160 },
  );
});

/** Mirrors the CSS dock-edge placement of #observacao-indicator around the island. */
function placeObservacao(dock, island, vitalsOn, w = 110, h = 24) {
  const offset = vitalsOn ? 40 : 12;
  const above =
    dock.edge === "bottom" ||
    ((dock.edge === "left" || dock.edge === "right") && dock.along === "end");
  const alignLeft =
    dock.edge === "left" ||
    ((dock.edge === "top" || dock.edge === "bottom") && dock.along === "start");
  const alignRight =
    dock.edge === "right" ||
    ((dock.edge === "top" || dock.edge === "bottom") && dock.along === "end");
  const x = alignLeft
    ? island.x
    : alignRight
      ? island.x + island.w - w
      : island.x + (island.w - w) / 2;
  const y = above ? island.y - offset - h : island.y + island.h + offset;
  return { x, y, w, h };
}

test("clickAreaWith covers #observacao-indicator on top, bottom, left, and right dock edges", () => {
  for (const dock of DOCKS) {
    const islandH = 160;
    const at = dockOffset(dock, PANEL_W, PANEL_H, ISLAND_W, islandH);
    const island = { x: at.x, y: at.y, w: ISLAND_W, h: islandH };
    for (const vitalsOn of [false, true]) {
      const obs = placeObservacao(dock, island, vitalsOn);
      const area = clickAreaWith(island, obs);
      const label = `${dock.edge}/${dock.along} vitals=${vitalsOn}`;
      assert.ok(
        obs.y >= 0 && obs.y + obs.h <= PANEL_H,
        `${label}: indicator stays inside window vertically (${obs.y}..${obs.y + obs.h})`,
      );
      assert.ok(
        obs.x >= 0 && obs.x + obs.w <= PANEL_W,
        `${label}: indicator stays inside window horizontally (${obs.x}..${obs.x + obs.w})`,
      );
      for (const r of [island, obs]) {
        assert.ok(
          area.x <= r.x && area.y <= r.y,
          `${label}: clickArea starts before rect`,
        );
        assert.ok(
          area.x + area.w >= r.x + r.w && area.y + area.h >= r.y + r.h,
          `${label}: clickArea ends after rect`,
        );
      }
    }
  }
});

test("clickAreaWith does not expand clickBox when #observacao-indicator is hidden or collapsed", () => {
  const island = { x: 40, y: 0, w: 640, h: 160 };
  assert.deepEqual(clickAreaWith(island, null), island);
  assert.deepEqual(clickAreaWith(island, undefined), island);
  assert.deepEqual(clickAreaWith(island, { x: 0, y: 0, w: 0, h: 0 }), island);
});
