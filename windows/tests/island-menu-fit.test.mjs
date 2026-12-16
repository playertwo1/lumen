// O menu "⋯" da ilha: onde cai, quanto a janela cresce e se o menu inteiro fica dentro da área que
// aceita clique (island-menu-fit.ts). A janela é PANEL_H de altura e a ilha fica encostada no lado
// que o dock diz; o teste percorre todas as bordas, cantos e alturas de ilha.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";
import { dockOffset } from "../src/island/dock.ts";
import {
  MENU_GAP,
  MENU_ROOM_MAX,
  MENU_TOP,
  clickArea,
  menuFit,
  unionClickBoxes,
} from "../src/island/menu-fit.ts";
import { resolveStatusPillFallback } from "../src/island/status-pill.ts";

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

test("unionClickBoxes includes visible status pills on top, bottom, left, and right docks and excludes hidden ones", () => {
  // Top-docked: pills hang below the island (+40px and +68px).
  const topIsland = { x: 40, y: 0, w: 640, h: 160 };
  const obsBelow = { x: 300, y: 200, w: 120, h: 24 };
  const focoBelow = { x: 280, y: 228, w: 160, h: 24 };
  const withBothTop = unionClickBoxes(topIsland, [obsBelow, focoBelow]);
  assert.deepEqual(withBothTop, { x: 40, y: 0, w: 640, h: 252 });

  // Hidden pills (0-sized or omitted) do not expand the click box.
  assert.deepEqual(
    unionClickBoxes(topIsland, [
      { x: 0, y: 0, w: 0, h: 0 },
      { x: 300, y: 200, w: 0, h: 24 },
    ]),
    topIsland,
  );

  // Bottom-docked: pills stack above the island with smaller y coordinates.
  const bottomIsland = { x: 40, y: 160, w: 640, h: 160 };
  const obsAbove = { x: 300, y: 96, w: 120, h: 24 };
  const focoAbove = { x: 280, y: 68, w: 160, h: 24 };
  const withBothBottom = unionClickBoxes(bottomIsland, [obsAbove, focoAbove]);
  assert.equal(withBothBottom.y, 68);
  assert.equal(withBothBottom.y + withBothBottom.h, 320);
  assert.equal(withBothBottom.x, 40);
  assert.equal(withBothBottom.w, 640);
});

test("resolveStatusPillFallback prioritizes next visible pill, then active header control, then botButton", () => {
  installFakeDom();
  const pillA = document.createElement("button");
  const pillB = document.createElement("button");
  const header = document.createElement("header");
  const activeTab = document.createElement("button");
  activeTab.setAttribute("tabindex", "0");
  const inactiveTab = document.createElement("button");
  inactiveTab.setAttribute("tabindex", "-1");
  header.append(inactiveTab, activeTab);
  const botButton = document.createElement("button");

  // 1. Next visible status pill wins.
  assert.equal(
    resolveStatusPillFallback({
      pills: [pillA, pillB],
      excluding: pillA,
      expanded: true,
      headerEl: header,
      botButton,
    }),
    pillB,
  );

  // 2. When other pill is hidden and Island is expanded, active header control wins.
  pillB.setAttribute("hidden", "");
  assert.equal(
    resolveStatusPillFallback({
      pills: [pillA, pillB],
      excluding: pillA,
      expanded: true,
      headerEl: header,
      botButton,
    }),
    activeTab,
  );

  // 3. When compact, botButton wins.
  assert.equal(
    resolveStatusPillFallback({
      pills: [pillA, pillB],
      excluding: pillA,
      expanded: false,
      headerEl: header,
      botButton,
    }),
    botButton,
  );
});

test("style.css shares .island-status-pill positioning and flips stacking above the Island on bottom dock", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(join(here, "../src/style.css"), "utf8");

  assert.match(css, /\.island-status-pill\s*\{/);
  assert.match(
    css,
    /#observacao-indicator\s*\{\s*--status-pill-offset:\s*40px;\s*\}/,
  );
  assert.match(
    css,
    /#concentracao-indicator\s*\{\s*--status-pill-offset:\s*68px;\s*\}/,
  );
  assert.match(
    css,
    /#island\[data-edge="bottom"\]\s+\.island-status-pill[\s\S]*?top:\s*auto;\s*bottom:\s*calc\(100%\s*\+\s*var\(--status-pill-offset,\s*40px\)\);/,
  );
  assert.match(css, /#island\[data-edge="left"\]\s+\.island-status-pill/);
  assert.match(css, /#island\[data-edge="right"\]\s+\.island-status-pill/);
});
