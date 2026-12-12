import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const src = resolve(import.meta.dirname, "../src");
const read = (rel) => readFileSync(resolve(src, rel), "utf8");

test("shared targets.css defines --target-min: 24px and reusable .hit-target primitive", () => {
  const css = read("core/targets.css");
  assert.match(css, /--target-min:\s*24px\s*;/);
  assert.match(css, /\.hit-target\s*\{[^}]*position:\s*relative\s*;/s);
  assert.match(css, /\.hit-target::before\s*\{[^}]*var\(--target-min\)/s);
});

test("all five window stylesheets import core/targets.css", () => {
  const expected = [
    ["style.css", /@import\s+["']\.\/core\/targets\.css["']\s*;/],
    ["hub/hub.css", /@import\s+["']\.\.\/core\/targets\.css["']\s*;/],
    ["settings/settings.css", /@import\s+["']\.\.\/core\/targets\.css["']\s*;/],
    ["painel/painel.css", /@import\s+["']\.\.\/core\/targets\.css["']\s*;/],
    ["pill/pill.css", /@import\s+["']\.\.\/core\/targets\.css["']\s*;/],
  ];
  for (const [file, pattern] of expected) {
    assert.match(read(file), pattern, `${file} should import core/targets.css`);
  }
});

test("Island controls expand via ::before, range sliders are 24px tall, and tight clusters keep >= 24px spacing", () => {
  const css = read("style.css");
  for (const sel of [
    ".icon-btn::before",
    ".diff-head .icon-btn::before",
    ".switch::before",
    ".np-pill-btn::before",
    ".np-icon::before",
    ".np-play::before",
    ".wa-send::before",
  ]) {
    assert.ok(css.includes(sel), `style.css should expand ${sel}`);
  }
  assert.match(
    css,
    /\.switch::after\s*\{/,
    "style.css must preserve .switch::after thumb",
  );
  assert.match(
    css,
    /input\[type="range"\]\s*\{[^}]*height:\s*var\(--target-min\)/s,
  );
  assert.match(
    css,
    /input\[type="range"\]::-webkit-slider-runnable-track\s*\{[^}]*height:\s*3px/s,
  );
  assert.match(css, /\.np-pill-controls\s*\{[^}]*gap:\s*4px/s);
  assert.match(css, /\.ag-day-btn\s*\{[^}]*min-height:\s*var\(--target-min\)/s);
});

test("Hub controls expand via ::before and preserve ::after checkmarks", () => {
  const css = read("hub/hub.css");
  for (const sel of [
    ".hub-search-clear::before",
    '.hub-todo input[type="checkbox"]::before',
    ".notes-checkbox::before",
    ".tasks-checkbox::before",
    '.tasks-subtask-label input[type="checkbox"]::before',
    ".tasks-preset-remove::before",
    ".hub-page #settings-root button.switch::before",
  ]) {
    assert.ok(css.includes(sel), `hub.css should expand ${sel}`);
  }
  assert.match(css, /\.notes-checkbox:checked::after\s*\{/);
  assert.match(css, /\.tasks-checkbox:checked::after\s*\{/);
  assert.match(
    css,
    /\.tasks-subtask-label input\[type="checkbox"\]:checked::after\s*\{/,
  );
});

test("Settings, Painel, and Pill controls expand via ::before without clipping", () => {
  const settings = read("settings/settings.css");
  for (const sel of [
    ".dot.color-dot::before",
    ".switch::before",
    ".palette .swatch::before",
  ]) {
    assert.ok(settings.includes(sel), `settings.css should expand ${sel}`);
  }
  assert.match(
    settings,
    /\.switch::after\s*\{/,
    "settings.css must preserve .switch::after thumb",
  );
  assert.match(
    settings,
    /input\[type="range"\]\s*\{[^}]*height:\s*var\(--target-min\)/s,
  );
  assert.match(
    settings,
    /input\[type="range"\]::-webkit-slider-runnable-track\s*\{[^}]*height:\s*4px/s,
  );

  const painel = read("painel/painel.css");
  assert.ok(
    painel.includes(".pn-check::before"),
    "painel.css should expand .pn-check::before",
  );

  const pill = read("pill/pill.css");
  for (const sel of [
    ".pbtn.small::before",
    ".stop::before",
    ".bubble .close::before",
  ]) {
    assert.ok(pill.includes(sel), `pill.css should expand ${sel}`);
  }
  assert.match(
    pill,
    /\.capsule\.open\s*\{[^}]*overflow:\s*visible\s*;/s,
    "open .capsule must not clip hit targets",
  );
});
