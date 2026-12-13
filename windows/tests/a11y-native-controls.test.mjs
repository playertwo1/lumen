import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { sent } from "./tauri.mjs";

installFakeDom();

const { AccessibleSlider, h, scrollableRegion } = await import(
  "../src/views/dom.ts"
);
const { buildPill } = await import("../src/views/pills.ts");
const { buildSpotifyCard, buildSpotifyPill } = await import(
  "../src/views/spotify.ts"
);
const { buildMusicCard } = await import("../src/views/music.ts");
const { buildWhatsAppCard } = await import("../src/views/whatsapp.ts");
const { githubDetail, githubPulseCard } = await import(
  "../src/views/github.ts"
);
const { Ticker } = await import("../src/views/ticker.ts");
const { buildDiffCard } = await import("../src/views/diff.ts");
const { renderDiff } = await import("../src/settings/parts.ts");
const { Spotify } = await import("../src/core/spotify.ts");
const { Music } = await import("../src/core/music.ts");
const { WhatsApp } = await import("../src/core/whatsapp.ts");
const { DIFF_STEP_MARKER } = await import("../src/core/diff.ts");
const { setLanguage, tl } = await import("../src/i18n/i18n.ts");

function hasNestedInteractive(el) {
  const interactive = new Set(["BUTTON", "A", "INPUT", "SELECT", "TEXTAREA"]);
  for (const node of el.walk()) {
    if (!interactive.has(node.tagName)) continue;
    let p = node.parentNode;
    while (p && p !== el.parentNode) {
      if (interactive.has(p.tagName)) return true;
      p = p.parentNode;
    }
  }
  return false;
}

test("buildPill renders a native <button type='button'> and activates on click", () => {
  let picked = 0;
  const pill = buildPill(
    {
      id: "agent_codex",
      name: "Codex",
      color: "#34D399",
      state: "working",
      source: "agent",
      isIntegration: false,
      steps: [],
    },
    () => picked++,
  );
  assert.equal(pill.tagName, "BUTTON");
  assert.equal(pill.getAttribute("type"), "button");
  assert.equal(pill.getAttribute("role"), null);
  pill.fire("click");
  assert.equal(picked, 1);
  assert.equal(hasNestedInteractive(pill), false);
});

test("buildSpotifyPill uses sibling buttons (no nesting) and reveals controls on focusin", () => {
  let tapped = 0;
  const task = {
    id: "integration_spotify",
    name: "Spotify",
    color: "#1DB954",
    state: "idle",
    source: "n8n",
    isIntegration: true,
    steps: [],
  };
  Spotify.state = {
    installed: true,
    running: true,
    playing: true,
    volume: 60,
    shuffle: false,
    repeat: false,
    position: 10,
    positionAt: Date.now(),
    track: {
      id: "t1",
      title: "Track",
      artist: "Artist",
      album: "Album",
      duration: 180,
      artworkUrl: null,
    },
  };
  const pill = buildSpotifyPill(task, () => tapped++);
  assert.equal(pill.el.tagName, "DIV");
  assert.equal(hasNestedInteractive(pill.el), false);

  const mainBtn = pill.el.querySelector(".np-pill-main");
  assert.equal(mainBtn.tagName, "BUTTON");
  assert.equal(mainBtn.getAttribute("type"), "button");
  mainBtn.fire("click");
  assert.equal(tapped, 1);

  assert.equal(pill.el.classList.contains("controls"), false);
  mainBtn.fire("focusin");
  assert.equal(pill.el.classList.contains("controls"), true);

  const [playBtn, nextBtn] =
    pill.el.querySelector(".np-pill-controls").children;
  assert.equal(playBtn.tagName, "BUTTON");
  assert.equal(playBtn.getAttribute("type"), "button");
  assert.equal(nextBtn.tagName, "BUTTON");
  assert.equal(nextBtn.getAttribute("type"), "button");
  assert.ok(playBtn.getAttribute("aria-label"));
  assert.ok(nextBtn.getAttribute("aria-label"));

  // Focus moving inside the pill keeps controls open
  mainBtn.fire("focusout", { relatedTarget: playBtn });
  assert.equal(pill.el.classList.contains("controls"), true);

  // Focus leaving the pill hides controls
  playBtn.fire("focusout", { relatedTarget: null });
  assert.equal(pill.el.classList.contains("controls"), false);
});

test("AccessibleSlider exposes ARIA slider semantics and responds to Arrow, Page, Home, and End keys", () => {
  const changes = [];
  const commits = [];
  const slider = new AccessibleSlider({
    accent: "#1DB954",
    label: "Volume",
    min: 0,
    max: 100,
    step: 0.05,
    largeStep: 0.1,
    formatValue: (_f, v) => `${v}%`,
    onChange: (f) => changes.push(Math.round(f * 100)),
    onCommit: (f) => commits.push(Math.round(f * 100)),
  });
  slider.set(0.5);
  assert.equal(slider.el.getAttribute("role"), "slider");
  assert.equal(slider.el.getAttribute("tabindex"), "0");
  assert.equal(slider.el.getAttribute("aria-label"), "Volume");
  assert.equal(slider.el.getAttribute("aria-valuemin"), "0");
  assert.equal(slider.el.getAttribute("aria-valuemax"), "100");
  assert.equal(slider.el.getAttribute("aria-valuenow"), "50");
  assert.equal(slider.el.getAttribute("aria-valuetext"), "50%");

  const press = (key) => slider.el.fire("keydown", { key });
  press("ArrowRight");
  assert.equal(slider.el.getAttribute("aria-valuenow"), "55");
  press("ArrowUp");
  assert.equal(slider.el.getAttribute("aria-valuenow"), "60");
  press("ArrowLeft");
  assert.equal(slider.el.getAttribute("aria-valuenow"), "55");
  press("ArrowDown");
  assert.equal(slider.el.getAttribute("aria-valuenow"), "50");
  press("PageUp");
  assert.equal(slider.el.getAttribute("aria-valuenow"), "60");
  press("PageDown");
  assert.equal(slider.el.getAttribute("aria-valuenow"), "50");
  press("Home");
  assert.equal(slider.el.getAttribute("aria-valuenow"), "0");
  press("End");
  assert.equal(slider.el.getAttribute("aria-valuenow"), "100");
  assert.deepEqual(commits, [55, 60, 55, 50, 60, 50, 0, 100]);

  slider.enabled = false;
  assert.equal(slider.el.getAttribute("tabindex"), "-1");
  assert.equal(slider.el.getAttribute("aria-disabled"), "true");
  press("Home");
  assert.equal(slider.el.getAttribute("aria-valuenow"), "100");
});

test("Spotify and Music cards use AccessibleSlider and native artwork button", () => {
  const openBefore = sent("spotify_open").length;
  Spotify.state = {
    installed: true,
    running: true,
    playing: false,
    volume: 40,
    shuffle: false,
    repeat: false,
    position: 30,
    positionAt: Date.now(),
    track: {
      id: "t1",
      title: "Song",
      artist: "Art",
      album: "Alb",
      duration: 200,
      artworkUrl: null,
    },
  };
  const sp = buildSpotifyCard();
  sp.sync();
  const art = sp.el.querySelector(".np-art");
  assert.equal(art.tagName, "BUTTON");
  assert.equal(art.getAttribute("type"), "button");
  assert.ok(art.getAttribute("aria-label"));
  art.fire("click");
  assert.equal(sent("spotify_open").length, openBefore + 1);

  const sliders = sp.el.find(".np-bar");
  assert.equal(sliders.length, 2);
  assert.equal(sliders[0].getAttribute("role"), "slider");
  assert.equal(sliders[1].getAttribute("role"), "slider");
  assert.equal(sliders[1].getAttribute("aria-valuenow"), "40");

  Music.state = {
    running: true,
    playing: false,
    title: "Local Track",
    artist: "Artist",
    app: "VLC",
    duration: 120,
    position: 60,
    positionAt: Date.now(),
    coverUrl: null,
  };
  const mc = buildMusicCard();
  mc.sync();
  const musicSlider = mc.el.querySelector(".np-bar");
  assert.equal(musicSlider.getAttribute("role"), "slider");
  assert.equal(musicSlider.getAttribute("aria-valuenow"), "60");
  assert.equal(musicSlider.getAttribute("aria-valuemax"), "120");
});

test("WhatsApp ignore button is an un-nested sibling button and scrollable regions have region semantics", () => {
  WhatsApp.view = {
    on: true,
    link: { state: "connected" },
    unread: 1,
    sending: false,
    sendError: null,
    conversations: [
      {
        id: "123@s.whatsapp.net",
        name: "Ana",
        isGroup: false,
        unread: 1,
        lastActivity: Date.now(),
        messages: [
          {
            id: "m1",
            chat: "123@s.whatsapp.net",
            fromMe: false,
            text: "Oi",
            media: { kind: "text" },
            timestamp: Date.now(),
          },
        ],
      },
    ],
  };
  const card = buildWhatsAppCard({
    openSettings() {},
    keyboard() {},
    holdOpen() {},
  });
  card.sync();
  const rowsContainer = card.el.querySelector(".wa-rows");
  assert.equal(rowsContainer.getAttribute("tabindex"), "0");
  assert.equal(rowsContainer.getAttribute("role"), "region");
  assert.ok(rowsContainer.getAttribute("aria-label"));

  const rowBtn = card.el.find(".wa-row")[0];
  rowBtn.fire("keydown", { key: "F10", shiftKey: true });
  assert.equal(hasNestedInteractive(card.el), false);
  const ignoreBtn = card.el.querySelector(".wa-ignore");
  assert.equal(ignoreBtn.tagName, "BUTTON");
  assert.equal(ignoreBtn.getAttribute("type"), "button");
  assert.equal(document.activeElement, ignoreBtn);
});

test("GitHub heatmap uses a single focusable spatial widget with polite live updates", () => {
  const pulse = { login: "alice", myPRs: [], toReview: [], mainCI: [] };
  const activity = {
    total: 3,
    weeks: [[{ date: "2026-12-10", count: 3, level: 2, weekday: 4 }]],
    fetchedAt: Date.now(),
  };
  const card = githubPulseCard(pulse, null, activity, () => {});
  card.querySelector(".gh-spark").fire("click");
  const detail = githubDetail(pulse, null, activity, () => {});
  const buttonCells = detail
    .find("BUTTON")
    .filter((b) => b.classList.contains("gh-cell"));
  assert.equal(buttonCells.length, 0);
  const grid = detail.querySelector(".gh-grid");
  assert.equal(grid.getAttribute("tabindex"), "0");
  assert.ok(grid.getAttribute("aria-label"));
  const liveHeader = detail.querySelector(".gh-head-right");
  assert.equal(liveHeader.getAttribute("aria-live"), "polite");
  grid.fire("focus");
  assert.ok(liveHeader.textContent.includes("3"));
});

test("Ticker diff rows are native buttons enabled only when showing a diff", () => {
  const tapped = [];
  const ticker = new Ticker((id) => tapped.push(id));
  const rows = ticker.el.find(".ticker-row");
  assert.equal(rows.length, 3);
  for (const r of rows) {
    assert.equal(r.tagName, "BUTTON");
    assert.equal(r.getAttribute("type"), "button");
    // Before sync(), all rows are empty and hidden from assistive technology.
    assert.equal(r.getAttribute("aria-hidden"), "true");
    // Only the shimmer span supplies accessible text; the dim overlay is hidden.
    const textSpans = r.find(".tick-text");
    assert.equal(textSpans.length, 2);
    const shimmerSpan = textSpans.find((s) => s.classList.contains("shimmer"));
    const dimSpan = textSpans.find((s) => !s.classList.contains("shimmer"));
    assert.ok(shimmerSpan);
    assert.ok(dimSpan);
    assert.equal(shimmerSpan.getAttribute("aria-hidden"), null);
    assert.equal(dimSpan.getAttribute("aria-hidden"), "true");
  }

  ticker.sync({
    id: "agent_claude",
    name: "Claude",
    color: "#E07A5F",
    state: "working",
    source: "agent",
    isIntegration: false,
    steps: ["Reading file", `${DIFF_STEP_MARKER}app.ts\t4:2:7`],
    stepSeq: 1,
  });
  // Row A: plain step -> disabled, tabindex -1, exposed to AT
  assert.equal(rows[0].disabled, true);
  assert.equal(rows[0].tabIndex, -1);
  assert.equal(rows[0].getAttribute("aria-hidden"), null);
  // Row B: diff step -> enabled, tabindex 0, exposed to AT
  assert.equal(rows[1].disabled, false);
  assert.equal(rows[1].tabIndex, 0);
  assert.equal(rows[1].getAttribute("aria-hidden"), null);
  assert.ok(rows[1].getAttribute("aria-label")?.includes("app.ts"));
  // Row C: permanent animation buffer -> always hidden from AT
  assert.equal(rows[2].disabled, true);
  assert.equal(rows[2].getAttribute("tabindex"), "-1");
  assert.equal(rows[2].getAttribute("aria-hidden"), "true");
  rows[1].fire("click");
  assert.deepEqual(tapped, [7]);

  // Mid-slide incoming step on Row C keeps Row C hidden from AT.
  ticker.sync({
    id: "agent_claude",
    name: "Claude",
    color: "#E07A5F",
    state: "working",
    source: "agent",
    isIntegration: false,
    steps: [
      "Reading file",
      `${DIFF_STEP_MARKER}app.ts\t4:2:7`,
      "Running tests",
    ],
    stepSeq: 2,
  });
  ticker.tick(100);
  assert.equal(rows[2].getAttribute("aria-hidden"), "true");

  // Empty/whitespace step restores disabled state and aria-hidden="true".
  ticker.sync({
    id: "agent_claude",
    name: "Claude",
    color: "#E07A5F",
    state: "working",
    source: "agent",
    isIntegration: false,
    steps: ["Reading file", "   "],
    stepSeq: 1,
  });
  assert.equal(rows[0].getAttribute("aria-hidden"), null);
  assert.equal(rows[1].disabled, true);
  assert.equal(rows[1].tabIndex, -1);
  assert.equal(rows[1].getAttribute("aria-hidden"), "true");
  assert.equal(rows[2].getAttribute("aria-hidden"), "true");
});

test("scrollableRegion sets tabindex, role, and live aria-label across views and settings", () => {
  setLanguage("en");
  const box = scrollableRegion(h("div", {}), tl("Messages"));
  assert.equal(box.getAttribute("tabindex"), "0");
  assert.equal(box.getAttribute("role"), "region");
  assert.ok(box.getAttribute("aria-label"));

  document.createDocumentFragment = () => h("div", {});
  const diffCard = buildDiffCard(
    {
      id: 1,
      path: "src/index.ts",
      added: 1,
      removed: 0,
      tooLarge: false,
      hunks: [{ lines: [{ kind: "added", text: "hi" }] }],
    },
    { dismiss() {}, open() {} },
  );
  const diffLines = diffCard.querySelector(".diff-lines");
  assert.equal(diffLines.getAttribute("tabindex"), "0");
  assert.equal(diffLines.getAttribute("role"), "region");

  const settingsDiff = renderDiff("+line1\n-line2");
  assert.equal(settingsDiff.getAttribute("tabindex"), "0");
  assert.equal(settingsDiff.getAttribute("role"), "region");
});
