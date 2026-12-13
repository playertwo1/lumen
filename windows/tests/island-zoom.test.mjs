// Tests for persisted Island/Big Panel WebView2 zoom multiplier (`islandZoom`):
// - clamping and 0.1 stepping helpers in core/state.ts
// - Settings -> General zoom slider row (100%..200%, tabular readout, Redefinir, shortcut hint)

import { test } from "node:test";
import assert from "node:assert/strict";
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
const { generalSection } = await import("../src/settings/main.ts");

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
