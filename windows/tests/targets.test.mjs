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
    ".header-actions button::before",
    ".icon-btn::before",
    ".diff-head .icon-btn::before",
    ".switch::before",
    ".np-icon::before",
    ".np-play::before",
    ".link-btn::before",
    "#compact-plan::before",
    ".mochi-pause-btn::before",
    ".mochi-cancel-btn::before",
    ".model-btn::before",
    ".chat-action-btn::before",
    ".chat-history-btn::before",
    ".chat-new-btn::before",
    ".chat-history-new::before",
    ".chat-history-close::before",
    ".chat-history-action-btn::before",
  ]) {
    assert.ok(css.includes(sel), `style.css should expand ${sel}`);
  }
  for (const dup of [
    ".np-pill-btn::before",
    ".wa-send::before",
    ".np-bar::before",
  ]) {
    assert.ok(
      !css.includes(dup),
      `style.css should not duplicate ${dup}; use shared .hit-target`,
    );
  }
  const focusOutlineBlockMatch = css.match(
    /\.header-actions button:focus-visible[\s\S]*?\{\s*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring-color\);\s*outline-offset:\s*var\(--focus-ring-offset\);\s*\}/,
  );
  assert.ok(
    focusOutlineBlockMatch,
    "style.css should define the shared :focus-visible outline block",
  );
  const focusOutlineBlock = focusOutlineBlockMatch[0];
  for (const sel of [
    ".header-actions button:focus-visible",
    ".np-pill-btn:focus-visible",
    ".wa-send:focus-visible",
    ".mail-icon:focus-visible",
    ".cb-preview-close:focus-visible",
    ".cb-limit-btn:focus-visible",
    ".link-btn:focus-visible",
    "#compact-plan:focus-visible",
    ".mochi-pause-btn:focus-visible",
    ".mochi-cancel-btn:focus-visible",
    ".model-btn:focus-visible",
    ".chat-action-btn:focus-visible",
    ".chat-history-btn:focus-visible",
    ".chat-new-btn:focus-visible",
    ".chat-history-new:focus-visible",
    ".chat-history-close:focus-visible",
    ".chat-history-action-btn:focus-visible",
    ".chat-history-item-btn:focus-visible",
  ]) {
    assert.ok(
      focusOutlineBlock.includes(sel),
      `style.css shared :focus-visible outline block should style ${sel}`,
    );
  }
  assert.match(
    read("views/now-playing.ts"),
    /class:\s*["']np-bar hit-target["']/,
    "now-playing.ts NowPlayingBar should reuse .hit-target",
  );
  assert.match(
    css,
    /\.np-controls\s*\{[^}]*padding-top:\s*8px\s*;/s,
    ".np-controls must leave 8px top padding so seekbar ::before clears controls ::before",
  );
  assert.match(
    read("views/spotify.ts"),
    /class:\s*["']np-pill-btn hit-target["']/,
    "spotify.ts pillButton should reuse .hit-target",
  );
  assert.match(
    read("views/whatsapp.ts"),
    /class:\s*["']wa-send hit-target["']/,
    "whatsapp.ts sendBtn should reuse .hit-target",
  );
  const mailTs = read("views/mail.ts");
  assert.equal(
    (mailTs.match(/class:\s*["']mail-icon hit-target["']/g) ?? []).length,
    2,
    "mail.ts closeSearch and searchBtn should reuse .hit-target",
  );
  const cbTs = read("views/area-transferencia.ts");
  assert.match(
    cbTs,
    /cb-limit-btn hit-target/,
    "area-transferencia.ts limit buttons should reuse .hit-target",
  );
  assert.match(
    cbTs,
    /class:\s*["']cb-icon cb-preview-close hit-target["']/,
    "area-transferencia.ts previewClose should reuse .hit-target",
  );
  assert.match(
    css,
    /\.wa-reply\s*\{[^}]*gap:\s*6px;[^}]*padding:\s*4px\s+8px/s,
  );
  assert.match(css, /\.int-head\s*\{[^}]*gap:\s*6px;/s);
  assert.match(css, /\.cb-preview-head\s*\{[^}]*gap:\s*8px;/s);
  assert.match(
    css,
    /\.cb-limit-group\s*\{[^}]*gap:\s*3px;[^}]*padding:\s*2px;/s,
  );
  assert.match(
    css,
    /\.tab\s*\{[^}]*min-height:\s*var\(--target-min\)/s,
    ".tab must meet 24px minimum height via --target-min",
  );
  assert.match(
    css,
    /\.ticker\s*\{[^}]*height:\s*48px/s,
    ".ticker must accommodate two 24px rows",
  );
  assert.match(
    css,
    /\.ticker-row\s*\{[^}]*height:\s*var\(--target-min\)/s,
    ".ticker-row must be 24px tall via --target-min",
  );
  const tickerTs = read("views/ticker.ts");
  assert.match(tickerTs, /const ROW_H = 24;/);
  assert.match(
    tickerTs,
    /row\.el\.style\.transform = `translateY\(\$\{y\}px\)`;/,
    ".ticker-row button itself must not be scaled below 24px",
  );
  assert.match(
    tickerTs,
    /row\.content\.style\.transform = `translateX\(\$\{-phase \* 10\}px\) scale\(\$\{scale\}\)`;/,
    "COMPLETED_SCALE must apply only to inner ticker content",
  );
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
  assert.match(
    css,
    /\.gh-row\s*\{[^}]*min-height:\s*var\(--target-min\)[^}]*height:\s*var\(--target-min\)/s,
    ".gh-row must meet 24px minimum height via --target-min",
  );
  assert.match(
    css,
    /\.gh-list\s*\{[^}]*max-height:\s*calc\(3\s*\*\s*var\(--target-min\)\)/s,
    ".gh-list must accommodate three 24px rows",
  );
  assert.match(
    css,
    /\.gh-stat\s*\{[^}]*min-height:\s*var\(--target-min\)/s,
    ".gh-stat must meet 24px minimum height via --target-min",
  );
  assert.match(
    css,
    /\.ag-join\.small\s*\{[^}]*min-height:\s*var\(--target-min\)[^}]*min-width:\s*var\(--target-min\)/s,
    ".ag-join.small must meet 24x24px minimum size via --target-min",
  );
  assert.match(
    css,
    /\.ag-row\s*\{[^}]*min-height:\s*var\(--target-min\)/s,
    ".ag-row must meet 24px minimum height via --target-min",
  );
  assert.match(
    css,
    /\.mail-more-menu\s+button\s*\{[^}]*min-height:\s*var\(--target-min\)/s,
    ".mail-more-menu button must meet 24px minimum height via --target-min",
  );
});

test("Hub controls expand via ::before and preserve ::after checkmarks", () => {
  const css = read("hub/hub.css");
  for (const sel of [
    ".hub-search-kbd::before",
    ".hub-palette-clear::before",
    '.hub-todo input[type="checkbox"]::before',
    ".notes-checkbox::before",
    ".tasks-checkbox::before",
    '.tasks-subtask-label input[type="checkbox"]::before',
    ".tasks-preset-remove::before",
    ".hub-page #settings-root button.switch::before",
  ]) {
    assert.ok(css.includes(sel), `hub.css should expand ${sel}`);
  }
  assert.match(
    css,
    /\.hub-search-kbd\s*\{[^}]*position:\s*relative\s*;/s,
    ".hub-search-kbd must set position: relative for ::before hit-target expansion",
  );
  assert.match(
    css,
    /\.hub-palette-clear\s*\{[^}]*position:\s*relative\s*;/s,
    ".hub-palette-clear must set position: relative for ::before hit-target expansion",
  );
  assert.match(
    css,
    /\.hub-palette-input\s*\{[^}]*min-height:\s*var\(--target-min\)/s,
    ".hub-palette-input must meet 24px minimum height via --target-min",
  );
  assert.match(
    css,
    /\.hub-palette-input-wrap\s*\{[^}]*padding:\s*8px\s+14px\s*;/s,
    ".hub-palette-input-wrap must use 8px vertical padding to balance 24px input height",
  );
  assert.ok(
    !css.includes(".tasks-select-checkbox::before"),
    "hub.css should not duplicate .tasks-select-checkbox::before; use shared .hit-target",
  );
  assert.match(
    read("hub/pages/tasks.ts"),
    /class:\s*["']tasks-select-checkbox hit-target["']/,
    "hub/pages/tasks.ts selectCheck should reuse .hit-target",
  );
  assert.match(css, /\.notes-checkbox:checked::after\s*\{/);
  assert.match(css, /\.tasks-checkbox:checked::after\s*\{/);
  assert.match(css, /\.tasks-select-checkbox:checked::after\s*\{/);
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

test("Hub sidebar scroll-padding, Hub chips, and Mail filter chips reuse .hit-target and --target-min", () => {
  const hubCss = read("hub/hub.css");
  assert.match(
    hubCss,
    /\.hub-groups\s*\{[^}]*scroll-padding-top:\s*36px\s*;/s,
    ".hub-groups must offset scrolled focus targets below sticky .hub-group headers",
  );
  assert.match(
    hubCss,
    /\.hub-chip\s+button:focus-visible\b/,
    ".hub-chip button must have an explicit :focus-visible outline",
  );

  const styleCss = read("style.css");
  assert.match(
    styleCss,
    /\.mail-filters\s*\{[^}]*min-height:\s*var\(--target-min\)/s,
    ".mail-filters must reserve at least --target-min height so overflow-x: auto does not clip ::before targets",
  );
  assert.match(
    styleCss,
    /\.mail-chip\s*\{[^}]*min-width:\s*var\(--target-min\)/s,
    ".mail-chip must enforce at least --target-min width",
  );
  assert.doesNotMatch(
    styleCss,
    /button\.gh-cell\b/,
    "style.css should no longer style individual button.gh-cell targets",
  );
  assert.match(
    styleCss,
    /\.gh-cell\.active\s*\{/,
    "style.css should highlight the active heatmap day",
  );

  assert.match(
    read("hub/pages/words.ts"),
    /class:\s*["']hit-target["']/,
    "words.ts chip remove buttons should reuse .hit-target",
  );
  assert.match(
    read("hub/pages/mail.ts"),
    /class:\s*["']hit-target["']/,
    "hub/pages/mail.ts chip remove buttons should reuse .hit-target",
  );
  assert.match(
    read("views/mail.ts"),
    /mail-chip hit-target/,
    "views/mail.ts filter chips should reuse .hit-target",
  );
  assert.match(
    read("painel/aba-dia.ts"),
    /pn-chip pn-dia-filter hit-target/,
    "painel/aba-dia.ts filter chips should reuse .hit-target",
  );
  assert.match(
    read("painel/painel.css"),
    /\.pn-chip\.hit-target\s*\{[^}]*position:\s*relative\s*;/s,
    "painel.css must keep position: relative on .pn-chip.hit-target after .pn-chip all: unset",
  );
  const userErrorTs = read("core/user-error.ts");
  assert.match(
    userErrorTs,
    /class:\s*["']user-error-toggle hit-target["']/,
    "core/user-error.ts toggle button should reuse .hit-target",
  );
  assert.match(
    userErrorTs,
    /class:\s*["']user-error-copy-btn hit-target["']/,
    "core/user-error.ts copy button should reuse .hit-target",
  );
});

test("shared checkbox primitive and audited Hub controls meet WCAG 2.2 SC 2.5.8 target size", () => {
  const controlsCss = read("core/controls.css");
  const hubCss = read("hub/hub.css");
  const mailTs = read("hub/pages/mail.ts");
  const kanbanTs = read("hub/pages/kanban.ts");

  assert.match(
    controlsCss,
    /\.control-checkbox::before\s*\{[^}]*min-width:\s*var\(--target-min\)/s,
  );
  assert.match(
    controlsCss,
    /\.control-checkbox::before\s*\{[^}]*min-height:\s*var\(--target-min\)/s,
  );

  assert.match(
    hubCss,
    /\.mail-filter-clear\s*\{[^}]*min-height:\s*var\(--target-min\)/s,
    ".mail-filter-clear must enforce min-height: var(--target-min)",
  );
  assert.ok(
    hubCss.includes(".mail-newsletters-check::before"),
    "hub.css must expand .mail-newsletters-check::before to 24x24px",
  );
  assert.ok(
    hubCss.includes(".kb-task-check::before"),
    "hub.css must expand .kb-task-check::before to 24x24px",
  );
  assert.match(
    hubCss,
    /\.mail-newsletters-check\s*\{[^}]*appearance:\s*none[^}]*position:\s*relative/s,
  );
  assert.match(
    hubCss,
    /\.kb-task-check\s*\{[^}]*appearance:\s*none[^}]*position:\s*relative/s,
  );
  assert.match(
    mailTs,
    /class:\s*["']mail-newsletters-check control-checkbox["']/,
  );
  assert.match(kanbanTs, /class:\s*["']kb-task-check control-checkbox["']/);

  // Static guard: checkbox classes in hub.css must not use bare <24px native checkboxes without appearance: none and ::before expansion
  for (const sel of [
    ".mail-newsletters-check",
    ".kb-task-check",
    ".tasks-checkbox",
    ".notes-checkbox",
  ]) {
    const escaped = sel.replace(/\./g, "\\.");
    const block =
      hubCss.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
    assert.ok(block, `expected ${sel} block in hub.css`);
    assert.match(
      block,
      /appearance:\s*none/,
      `${sel} must use appearance: none so ::before renders`,
    );
    assert.ok(
      hubCss.includes(`${sel}::before`),
      `${sel} must have ::before hit-target expansion`,
    );
  }
});
