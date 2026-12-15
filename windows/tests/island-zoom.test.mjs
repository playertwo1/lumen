// Tests for persisted Island/Big Panel WebView2 zoom multiplier (`islandZoom`):
// - clamping and 0.1 stepping helpers in core/state.ts
// - Settings -> General zoom slider row (100%..200%, tabular readout, Redefinir, shortcut hint)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { installFakeDom } from "./fakedom.mjs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) {
      return {
        url: new URL(specifier, context.parentURL).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".css"))
      return { format: "module", source: "", shortCircuit: true };
    return nextLoad(url, context);
  },
});

installFakeDom();
document.getElementById = () => null;
document.documentElement = { dataset: {}, lang: "pt-BR" };
document.visibilityState = "hidden";
document.addEventListener = () => {};
window.addEventListener = () => {};

const {
  DEFAULT_SETTINGS,
  ISLAND_ZOOM_MAX,
  ISLAND_ZOOM_MIN,
  clampIslandZoom,
  stepIslandZoom,
} = await import("../src/core/state.ts");
const { WHEEL_ZOOM_THRESHOLD, createWheelZoomAccumulator, createZoomChecker } =
  await import("../src/core/zoom.ts");
const { Bridge } = await import("../src/core/bridge.ts");
const { generalSection } = await import("../src/settings/page-general.ts");

function walk(el, out = []) {
  out.push(el);
  for (const child of el.children ?? []) walk(child, out);
  return out;
}

test("clampIslandZoom and stepIslandZoom enforce 1.0..=2.0 bounds without float drift", () => {
  assert.equal(DEFAULT_SETTINGS.islandZoom, 1);
  assert.equal(ISLAND_ZOOM_MIN, 1);
  assert.equal(ISLAND_ZOOM_MAX, 2);

  assert.equal(clampIslandZoom(0.5), 1);
  assert.equal(clampIslandZoom(1), 1);
  assert.equal(clampIslandZoom(1.4), 1.4);
  assert.equal(clampIslandZoom(1.45), 1.45);
  assert.equal(clampIslandZoom(2), 2);
  assert.equal(clampIslandZoom(3.2), 2);
  assert.equal(clampIslandZoom(Number.NaN), 1);
  assert.equal(clampIslandZoom(Number.POSITIVE_INFINITY), 1);

  assert.equal(stepIslandZoom(1.0, 1), 1.1);
  assert.equal(stepIslandZoom(1.1, 1), 1.2);
  assert.equal(stepIslandZoom(1.2, 1), 1.3);
  assert.equal(stepIslandZoom(1.9, 1), 2.0);
  assert.equal(stepIslandZoom(2.0, 1), 2.0);
  assert.equal(stepIslandZoom(1.0, -1), 1.0);
  assert.equal(stepIslandZoom(1.4, -1), 1.3);
});

test("generalSection renders Zoom da Ilha e do Painel slider, readout, Redefinir, and shortcut hint", () => {
  const section = generalSection();
  const all = walk(section);

  const slider = all.find(
    (el) =>
      el.tagName === "INPUT" &&
      el.getAttribute("type") === "range" &&
      el.classList.contains("zoom-slider"),
  );
  assert.ok(slider, "expected zoom range slider in generalSection");
  assert.equal(slider.getAttribute("min"), "100");
  assert.equal(slider.getAttribute("max"), "200");
  assert.equal(slider.value, "100");

  const label = all.find(
    (el) =>
      el.tagName === "LABEL" && el.textContent === "Zoom da Ilha e do Painel",
  );
  assert.ok(label, "expected Zoom da Ilha e do Painel label");
  assert.equal(label.getAttribute("for"), slider.id);

  const readout = all.find(
    (el) => el.tagName === "SPAN" && el.classList.contains("zoom-value"),
  );
  assert.ok(readout, "expected live percentage readout");
  assert.equal(readout.textContent, "100%");

  const resetBtn = all.find(
    (el) => el.tagName === "BUTTON" && el.textContent === "Redefinir",
  );
  assert.ok(resetBtn, "expected Redefinir button");

  const descId = slider.getAttribute("aria-describedby");
  const hint = all.find((el) => el.id === descId);
  assert.ok(hint, "expected aria-describedby hint element");
  assert.match(hint.textContent, /Ctrl \+/);
  assert.match(hint.textContent, /Ctrl -/);
  assert.match(hint.textContent, /Ctrl 0/);

  // Adjusting the slider updates readout and amber fill custom property
  slider.value = "140";
  slider.fire("input");
  assert.equal(readout.textContent, "140%");
  assert.equal(slider.style["--zoom-pct"], "40%");

  // Clicking Redefinir restores 100%
  resetBtn.fire("click");
  assert.equal(slider.value, "100");
  assert.equal(readout.textContent, "100%");
  assert.equal(slider.style["--zoom-pct"], "0%");
});

test("createZoomChecker serializes concurrent calls and rechecks with fresh dpr", async () => {
  let dpr = 1.0;
  let active = 0;
  let maxActive = 0;
  let settledCount = 0;
  const seenDprs = [];
  let releaseFirstFit;
  const firstFitReady = new Promise((r) => {
    releaseFirstFit = r;
  });

  const checkZoom = createZoomChecker({
    getDpr: () => dpr,
    fitZoom: async (currentDpr) => {
      seenDprs.push(currentDpr);
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        if (seenDprs.length === 1) {
          await firstFitReady;
          // WebView2 updates devicePixelRatio asynchronously on the next tick
          setTimeout(() => {
            dpr = 1.2;
          }, 5);
          return true;
        }
        return false;
      } finally {
        active -= 1;
      }
    },
    onSettled: () => {
      settledCount += 1;
    },
    waitTick: () => new Promise((r) => setTimeout(r, 5)),
    maxTicks: 20,
  });

  // Fire 3 overlapping triggers while the first fitZoom is still in flight
  const p1 = checkZoom();
  const p2 = checkZoom();
  const p3 = checkZoom();
  assert.equal(p1, p2);
  assert.equal(p2, p3);
  assert.equal(seenDprs.length, 1);

  releaseFirstFit();
  await p1;

  assert.equal(maxActive, 1, "fitZoom must never run concurrently");
  assert.deepEqual(
    seenDprs,
    [1.0, 1.2],
    "follow-up recheck must read updated dpr instead of stale 1.0",
  );
  assert.equal(settledCount, 1);

  // Subsequent call after settling works normally
  await checkZoom();
  assert.deepEqual(seenDprs, [1.0, 1.2, 1.2]);
});

test("createWheelZoomAccumulator thresholds trackpad deltas and resets on reversal", () => {
  assert.equal(WHEEL_ZOOM_THRESHOLD, 40);
  const consume = createWheelZoomAccumulator(40);

  // Small trackpad pinch-out events accumulate until reaching -40
  assert.equal(consume(0), 0);
  assert.equal(consume(Number.NaN), 0);
  assert.equal(consume(-10), 0);
  assert.equal(consume(-15), 0);
  assert.equal(consume(-14), 0);
  assert.equal(consume(-1), 1);

  // Accumulator resets after stepping
  assert.equal(consume(-20), 0);

  // Reversing direction clears prior negative accumulation
  assert.equal(consume(25), 0);
  assert.equal(consume(15), -1);

  // Standard mouse wheel notch steps immediately and resets
  assert.equal(consume(-100), 1);
  assert.equal(consume(100), -1);
});

test("painel.css narrow-viewport media query targets .pn-split instead of .pn-body", () => {
  const css = readFileSync(
    new URL("../src/painel/painel.css", import.meta.url),
    "utf8",
  );
  const start = css.indexOf("@media (max-width: 820px)");
  assert.notEqual(
    start,
    -1,
    "expected @media (max-width: 820px) in painel.css",
  );
  const block = css.slice(start, start + 500);
  assert.match(block, /\.pn-split\s*\{[^}]*grid-template-columns:/);
  assert.doesNotMatch(block, /\.pn-body\s*\{[^}]*grid-template-columns:/);
});

test("painel.css .pn-split.pn-dia is not overridden after @media (max-width: 820px) and shrinks inside it", () => {
  const css = readFileSync(
    new URL("../src/painel/painel.css", import.meta.url),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  const mediaStart = css.indexOf("@media (max-width: 820px)");
  assert.notEqual(mediaStart, -1);

  const beforeMedia = css.slice(0, mediaStart);
  assert.match(
    beforeMedia,
    /\.pn-split\.pn-dia\s*\{[^}]*grid-template-columns\s*:/,
    "expected desktop .pn-split.pn-dia rule before @media (max-width: 820px)",
  );

  // Find closing brace of @media (max-width: 820px)
  let i = css.indexOf("{", mediaStart) + 1;
  let depth = 1;
  while (i < css.length && depth > 0) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") depth--;
    i++;
  }
  const mediaBlock = css.slice(mediaStart, i);
  const afterMediaBeforeContainers = css.slice(i).split("@container")[0] ?? "";

  assert.match(
    mediaBlock,
    /\.pn-split\.pn-dia\s*\{[^}]*grid-template-columns\s*:\s*minmax\(170px/,
    "expected .pn-split.pn-dia narrow rule inside @media (max-width: 820px)",
  );
  assert.doesNotMatch(
    afterMediaBeforeContainers,
    /\.pn-split\.pn-dia\s*\{/,
    "duplicate .pn-split.pn-dia rule after @media (max-width: 820px) would override narrow layout",
  );
});

test("painel.css gives .pn-q-cols narrow-viewport horizontal scroll and aba-quadro.ts wraps it in scrollableRegion()", () => {
  const css = readFileSync(
    new URL("../src/painel/painel.css", import.meta.url),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(
    css,
    /@media\s*\(max-width:\s*\d+px\)\s*\{[^}]*\.pn-q-cols\s*\{[^}]*minmax\(220px,\s*1fr\)[^}]*overflow-x\s*:\s*auto/s,
    "expected narrow-viewport .pn-q-cols rule with minmax(220px, 1fr) and overflow-x: auto",
  );

  const ts = readFileSync(
    new URL("../src/painel/aba-quadro.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    ts,
    /scrollableRegion\s*\(\s*h\(\s*"div"\s*,\s*\{[^}]*class\s*:\s*"pn-q-cols"/s,
    "expected .pn-q-cols container in aba-quadro.ts to be wrapped with scrollableRegion()",
  );
});

test("hub.css clamps .notes-personas-grid tracks with min(340px, 100%)", () => {
  const hubCss = readFileSync(
    new URL("../src/hub/hub.css", import.meta.url),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  const match = hubCss.match(/\.notes-personas-grid\s*\{([^}]*)\}/);
  assert.ok(match, "expected .notes-personas-grid rule in hub.css");
  assert.match(
    match[1],
    /grid-template-columns\s*:\s*repeat\(auto-fit,\s*minmax\(min\(340px,\s*100%\),\s*1fr\)\)/,
  );
});

test("generalSection zoomSlider debounces save on input and flushes immediately on change", async () => {
  const originalSave = Bridge.saveSettings;
  const savedZooms = [];
  Bridge.saveSettings = async (next) => {
    savedZooms.push(next.islandZoom);
  };

  try {
    const section = generalSection();
    const all = walk(section);
    const slider = all.find(
      (el) =>
        el.tagName === "INPUT" &&
        el.getAttribute("type") === "range" &&
        el.classList.contains("zoom-slider"),
    );
    const readout = all.find(
      (el) => el.tagName === "SPAN" && el.classList.contains("zoom-value"),
    );
    const resetBtn = all.find(
      (el) => el.tagName === "BUTTON" && el.textContent === "Redefinir",
    );

    // Rapid input ticks update UI immediately without calling save synchronously
    for (const pct of ["110", "120", "130", "145"]) {
      slider.value = pct;
      slider.fire("input");
    }
    assert.equal(readout.textContent, "145%");
    assert.equal(savedZooms.length, 0, "input must debounce save()");

    // Wait for debounce (~100ms) -> single save with final value
    await new Promise((r) => setTimeout(r, 140));
    assert.deepEqual(savedZooms, [1.45]);

    // Another input followed immediately by change flushes on the save chain
    // without a second timer save. save() enfileira em microtask desde #253.
    slider.value = "160";
    slider.fire("input");
    slider.fire("change");
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(savedZooms, [1.45, 1.6]);

    await new Promise((r) => setTimeout(r, 140));
    assert.deepEqual(
      savedZooms,
      [1.45, 1.6],
      "change must cancel pending debounce timer",
    );

    // Redefinir flushes on the save chain and cancels any pending debounce timer
    slider.value = "175";
    slider.fire("input");
    resetBtn.fire("click");
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(savedZooms, [1.45, 1.6, 1]);
    await new Promise((r) => setTimeout(r, 140));
    assert.deepEqual(savedZooms, [1.45, 1.6, 1]);
  } finally {
    Bridge.saveSettings = originalSave;
  }
});
