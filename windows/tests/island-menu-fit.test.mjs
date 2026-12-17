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
  clickAreaWith,
  fitOverlay,
  menuFit,
  shouldPinIsland,
  shouldReleaseOverlayFocus,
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
  // Top-docked: pills hang below the island (+40px and +68px when vitals line is visible).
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
    /#observacao-indicator\s*\{\s*--status-pill-offset:\s*12px;\s*\}/,
  );
  assert.match(
    css,
    /#vitals-line\.on\s*~\s*#observacao-indicator\s*\{\s*--status-pill-offset:\s*40px;\s*\}/,
  );
  assert.match(
    css,
    /#concentracao-indicator\s*\{\s*--status-pill-offset:\s*40px;\s*\}/,
  );
  assert.match(
    css,
    /#vitals-line\.on\s*~\s*#concentracao-indicator\s*\{\s*--status-pill-offset:\s*68px;\s*\}/,
  );
  assert.match(
    css,
    /#island\[data-edge="bottom"\]\s+\.island-status-pill[\s\S]*?top:\s*auto;\s*bottom:\s*calc\(100%\s*\+\s*var\(--status-pill-offset,\s*40px\)\);/,
  );
  assert.match(css, /#island\[data-edge="left"\]\s+\.island-status-pill/);
  assert.match(css, /#island\[data-edge="right"\]\s+\.island-status-pill/);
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

test("companion popover (256x270) fits inside the window and hit area on 160px views across all twelve docks", () => {
  const POPOVER_W = 256;
  const POPOVER_H = 270;
  const POPOVER_OFFSET_LEFT = ISLAND_W - 12 - POPOVER_W;

  for (const dock of DOCKS) {
    const islandH = 160;
    // First pass computes the room requested from Rust; second pass evaluates with the resized window height.
    const initialIsland = dockOffset(dock, PANEL_W, PANEL_H, ISLAND_W, islandH);
    const first = fitOverlay({
      dock,
      island: {
        x: initialIsland.x,
        y: initialIsland.y,
        w: ISLAND_W,
        h: islandH,
      },
      baseH: PANEL_H,
      windowBig: false,
      viewportH: PANEL_H,
      overlay: {
        offsetLeft: POPOVER_OFFSET_LEFT,
        w: POPOVER_W,
        h: POPOVER_H,
      },
    });
    const H = PANEL_H + first.room;
    const resizedIsland = dockOffset(dock, PANEL_W, H, ISLAND_W, islandH);
    const res = fitOverlay({
      dock,
      island: {
        x: resizedIsland.x,
        y: resizedIsland.y,
        w: ISLAND_W,
        h: islandH,
      },
      baseH: PANEL_H,
      windowBig: false,
      viewportH: H,
      overlay: {
        offsetLeft: POPOVER_OFFSET_LEFT,
        w: POPOVER_W,
        h: POPOVER_H,
      },
    });

    const where = `${dock.edge}/${dock.along}`;
    const popoverRect = {
      x: resizedIsland.x + POPOVER_OFFSET_LEFT,
      y: resizedIsland.y + res.fit.top,
      w: POPOVER_W,
      h: Math.min(POPOVER_H, res.fit.maxHeight),
    };

    assert.equal(res.room, first.room, `${where}: room is stable after resize`);
    assert.ok(
      res.fit.maxHeight >= POPOVER_H,
      `${where}: full 270px popover shown without clipping`,
    );
    assert.ok(
      popoverRect.y >= 0 && popoverRect.y + popoverRect.h <= H + 0.5,
      `${where}: popover [${popoverRect.y}, ${popoverRect.y + popoverRect.h}] inside window [0, ${H}]`,
    );
    assert.ok(
      popoverRect.x >= 0 && popoverRect.x + popoverRect.w <= PANEL_W,
      `${where}: popover horizontally inside window`,
    );
    // Click box must cover both the island and the entire popover (including lower 3x3 position buttons).
    assert.ok(
      res.box.x <= popoverRect.x &&
        res.box.y <= popoverRect.y &&
        res.box.x + res.box.w >= popoverRect.x + popoverRect.w &&
        res.box.y + res.box.h >= popoverRect.y + popoverRect.h,
      `${where}: click box covers entire companion popover`,
    );
    assert.ok(
      res.box.x <= resizedIsland.x &&
        res.box.y <= resizedIsland.y &&
        res.box.x + res.box.w >= resizedIsland.x + ISLAND_W &&
        res.box.y + res.box.h >= resizedIsland.y + islandH,
      `${where}: click box still covers entire island`,
    );
  }
});

test("tall companion popover on top notch requests extra menu room so lower controls never clip", () => {
  const dock = { edge: "top", along: "center" };
  const island = dockOffset(dock, PANEL_W, PANEL_H, ISLAND_W, 160);
  const res = fitOverlay({
    dock,
    island: { x: island.x, y: island.y, w: ISLAND_W, h: 160 },
    baseH: PANEL_H,
    windowBig: false,
    viewportH: PANEL_H,
    overlay: { offsetLeft: ISLAND_W - 12 - 256, w: 256, h: 295 },
  });
  assert.equal(res.fit.up, false);
  assert.equal(res.room, MENU_TOP + 295 - PANEL_H);
  assert.ok(res.fit.maxHeight >= 295);
  assert.equal(res.box.y, 0);
  assert.equal(res.box.h, MENU_TOP + 295);
});

test("fitOverlay never requests menuRoom while Big Panel (windowBig) is active", () => {
  const BIG_W = 920;
  const BIG_H = 680;
  const VIEWPORT_W = 960;
  const VIEWPORT_H = 700;

  for (const dock of DOCKS) {
    const island = dockOffset(dock, VIEWPORT_W, VIEWPORT_H, BIG_W, BIG_H);
    const res = fitOverlay({
      dock,
      island: { x: island.x, y: island.y, w: BIG_W, h: BIG_H },
      baseH: PANEL_H,
      windowBig: true,
      viewportH: VIEWPORT_H,
      overlay: { offsetLeft: BIG_W - 12 - 256, w: 256, h: 270 },
    });
    const where = `${dock.edge}/${dock.along}`;
    assert.equal(
      res.room,
      0,
      `${where}: Big Panel must never request menuRoom`,
    );
    assert.equal(
      res.fit.up,
      false,
      `${where}: popover fits downward inside Big Panel`,
    );
    assert.equal(res.fit.top, MENU_TOP);
    assert.ok(res.fit.maxHeight >= 270);
  }
});

test("shouldPinIsland reconciles all pinning sources without dropping Big Panel pin", () => {
  const none = {
    holdingOpen: false,
    painelPinned: false,
    companionPopoverOpen: false,
    userPinned: false,
    hasPendingApproval: false,
  };
  assert.equal(shouldPinIsland(none), false);

  // Closing companion popover while Big Panel is open keeps pinning active.
  assert.equal(
    shouldPinIsland({
      ...none,
      painelPinned: true,
      companionPopoverOpen: false,
    }),
    true,
  );
  // Closing header menu while companion popover is open keeps pinning active.
  assert.equal(
    shouldPinIsland({
      ...none,
      holdingOpen: false,
      companionPopoverOpen: true,
    }),
    true,
  );
  // Every single pin source independently keeps the island pinned.
  for (const key of Object.keys(none)) {
    assert.equal(
      shouldPinIsland({ ...none, [key]: true }),
      true,
      `source ${key} should keep island pinned`,
    );
  }
});

test("shouldReleaseOverlayFocus releases focus only when last overlay closes on expanded non-typing views", () => {
  assert.equal(shouldReleaseOverlayFocus("expanded", false, false), true);
  assert.equal(shouldReleaseOverlayFocus("expanded", true, false), false);
  assert.equal(shouldReleaseOverlayFocus("expanded", false, true), false);
  assert.equal(shouldReleaseOverlayFocus("compact", false, false), false);
  assert.equal(shouldReleaseOverlayFocus("hidden", false, false), false);
});
