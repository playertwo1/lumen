// The Spotify pill (Linux) and Lumen's dance: the page's rules in
// src/core/spotify.ts, the dance in src/lumen/compass-engine.ts, the report handling in
// src/island/spotify.ts and the views in src/views/spotify.ts. The MPRIS side —
// metadata, position, the bus itself — is tested in src-tauri/src/spotify.rs.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { emit, sent, resetCalls } from "./tauri.mjs";
import { installFakeDom } from "./fakedom.mjs";
import {
  IDLE_SPOTIFY,
  SPOTIFY_ID,
  Spotify,
  currentArtwork,
  desktopDances,
  formatTime,
  isAd,
  islandDances,
  musicPlaying,
  spotifyPosition,
  volumeLevel,
  withPlaying,
} from "../src/core/spotify.ts";
import {
  BotEngine,
  danceTransform,
  stepDanceLevel,
} from "../src/lumen/compass-engine.ts";
import { registerSpotifyHandlers } from "../src/island/spotify.ts";
import { buildSpotifyCard, buildSpotifyPill } from "../src/views/spotify.ts";
import { DEFAULT_SETTINGS, State } from "../src/core/state.ts";
import { lookup, setLanguage } from "../src/i18n/i18n.ts";

beforeEach(resetCalls);

installFakeDom();

const track = (over = {}) => ({
  id: "spotify:track:abc",
  title: "Get Lucky",
  artist: "Daft Punk",
  album: "Random Access Memories",
  duration: 180,
  artUrl: "https://i.scdn.co/image/abc",
  ...over,
});

const playing = (over = {}) => ({
  ...IDLE_SPOTIFY,
  running: true,
  installed: true,
  track: track(),
  playing: true,
  position: 10,
  positionAt: 1_000,
  volume: 70,
  ...over,
});

// ── Position ──────────────────────────────────────────────────────────────────

test("the position runs on from its timestamp while playing, and stops at the end", () => {
  const s = playing();
  assert.equal(spotifyPosition(s, 1_000), 10);
  assert.equal(spotifyPosition(s, 3_500), 12.5);
  assert.equal(
    spotifyPosition(s, 0),
    10,
    "a clock behind the anchor never moves it back",
  );
  assert.equal(
    spotifyPosition(s, 1_000_000),
    180,
    "capped at the track's length",
  );
  assert.equal(
    spotifyPosition({ ...s, playing: false }, 60_000),
    10,
    "paused, it stays put",
  );
  assert.equal(
    spotifyPosition({ ...s, track: null }, 3_000),
    12,
    "no length, no cap",
  );
});

test("a play/pause click freezes or restarts the clock where it is", () => {
  const paused = withPlaying(playing(), false, 5_000);
  assert.equal(paused.playing, false);
  assert.equal(paused.position, 14);
  assert.equal(paused.positionAt, 5_000);
  assert.equal(spotifyPosition(paused, 9_000), 14);
  const again = withPlaying(paused, true, 9_000);
  assert.equal(spotifyPosition(again, 10_000), 15);
  const same = playing();
  assert.equal(withPlaying(same, true, 99), same, "no change, same object");
});

test("times read like the Mac's player", () => {
  assert.equal(formatTime(0), "0:00");
  assert.equal(formatTime(65.9), "1:05");
  assert.equal(formatTime(599), "9:59");
  assert.equal(formatTime(3725), "1:02:05");
  assert.equal(formatTime(-3), "0:00");
  assert.equal(formatTime(Number.NaN), "0:00");
});

test("the volume icon has the Mac's thresholds", () => {
  assert.deepEqual(
    [0, 1, 33, 34, 66, 67, 100].map(volumeLevel),
    [0, 1, 1, 2, 2, 3, 3],
  );
});

test("ads are told by their id", () => {
  assert.ok(isAd(track({ id: "spotify:ad:123" })));
  assert.ok(!isAd(track()));
  assert.ok(!isAd(null));
});

test("a cover shows only on the track it belongs to", () => {
  Spotify.artwork = {
    artUrl: "https://i.scdn.co/image/abc",
    dataUrl: "data:image/jpeg;base64,AA",
  };
  assert.equal(currentArtwork(playing()), "data:image/jpeg;base64,AA");
  assert.equal(
    currentArtwork(
      playing({ track: track({ artUrl: "https://i.scdn.co/image/zzz" }) }),
    ),
    null,
  );
  assert.equal(currentArtwork(playing({ track: null })), null);
  Spotify.artwork = null;
});

// ── When Mochi dances ─────────────────────────────────────────────────────────

test("music counts only when it plays on a declared Spotify pill", () => {
  assert.ok(musicPlaying(playing(), [SPOTIFY_ID]));
  assert.ok(!musicPlaying(playing(), ["integration_n8n"]));
  assert.ok(!musicPlaying(playing({ playing: false }), [SPOTIFY_ID]));
  assert.ok(!musicPlaying(playing({ track: null }), [SPOTIFY_ID]));
});

test("the island's Mochi dances by the Mac's rules", () => {
  const base = {
    music: true,
    state: "idle",
    mode: "compact",
    view: "overview",
    focusId: "integration_claude",
  };
  // Compact: whenever music plays, in the calm and busy states.
  for (const state of [
    "idle",
    "working",
    "thinking",
    "searching",
    "finished",
  ]) {
    assert.ok(islandDances({ ...base, state }), state);
  }
  // An alert, an error, sleep or a daze win.
  for (const state of [
    "approval",
    "question",
    "error",
    "ratelimit",
    "sleeping",
    "dizzy",
  ]) {
    assert.ok(!islandDances({ ...base, state }), state);
  }
  assert.ok(!islandDances({ ...base, music: false }));
  assert.ok(!islandDances({ ...base, mode: "hidden" }));
  // Expanded: only on the overview, with the music pill in front.
  assert.ok(!islandDances({ ...base, mode: "expanded" }));
  assert.ok(islandDances({ ...base, mode: "expanded", focusId: SPOTIFY_ID }));
  assert.ok(
    !islandDances({
      ...base,
      mode: "expanded",
      focusId: SPOTIFY_ID,
      view: "prompt",
    }),
  );
});

test("Mochi on the desktop dances by the compact island's rules", () => {
  assert.ok(desktopDances(true, "working"));
  assert.ok(!desktopDances(true, "approval"));
  assert.ok(!desktopDances(false, "idle"));
});

// ── The dance itself (BotEngine.applyDance) ───────────────────────────────────

test("the dance smooths exponentially toward 1 when dancing and 0 when stopped", () => {
  const up = stepDanceLevel(0, true, 0.1);
  assert.ok(Math.abs(up - (1 - Math.exp(-0.7))) < 1e-12);
  const down = stepDanceLevel(1, false, 0.1);
  assert.ok(Math.abs(down - Math.exp(-0.7)) < 1e-12);
  assert.equal(stepDanceLevel(0.4, true, 0), 0.4);
  assert.equal(stepDanceLevel(1, true, 0.05), 1);
  assert.equal(stepDanceLevel(0, false, 0.05), 0);
});

test("1 Hz sine wave: neutral at 0, peak at 0.25 s, nothing at level 0", () => {
  const R = 10;
  const zero = danceTransform(0, 1, R);
  assert.equal(zero.dx, 0);
  assert.equal(Math.abs(zero.dy), 0);
  assert.equal(zero.rotate, 0);
  assert.equal(zero.sx, 1);
  assert.equal(zero.sy, 1);

  const peak = danceTransform(0.25, 1, R);
  assert.equal(peak.dx, 0);
  assert.ok(Math.abs(peak.dy + 0.8) < 1e-9, "lifts 0.08 R at peak");
  assert.ok(Math.abs(peak.rotate - 0.05) < 1e-9);
  assert.ok(Math.abs(peak.sx - 1.04) < 1e-9);
  assert.ok(Math.abs(peak.sy - 0.965) < 1e-9);

  const trough = danceTransform(0.75, 1, R);
  assert.equal(trough.dx, 0);
  assert.equal(Math.abs(trough.dy), 0, "no downward dip on negative half-wave");
  assert.ok(Math.abs(trough.rotate + 0.05) < 1e-9);
  assert.ok(Math.abs(trough.sx - 1.04) < 1e-9);
  assert.ok(Math.abs(trough.sy - 0.965) < 1e-9);

  const off = danceTransform(0.25, 0, R);
  assert.deepEqual(
    [off.dx, off.dy, off.rotate, off.sx, off.sy].map((v) => Math.abs(v)),
    [0, 0, 0, 1, 1],
  );
});

test("the engine dances only once asked, and keeps its frames going meanwhile", () => {
  const ops = [];
  const ctx = {
    translate: (x, y) => ops.push(["translate", x, y]),
    rotate: (a) => ops.push(["rotate", a]),
    scale: (x, y) => ops.push(["scale", x, y]),
  };
  const engine = new BotEngine();
  engine.applyDance(ctx, 100, 100);
  assert.deepEqual(ops, [], "not dancing: the context is left alone");
  engine.setDancing(true);
  engine.update(0.05);
  assert.ok(engine.dancingLevel > 0 && engine.busy);
  engine.applyDance(ctx, 100, 100);
  assert.deepEqual(
    ops.map((o) => o[0]),
    ["translate", "rotate", "scale", "translate"],
  );
  // Center-pivot transform: translates to center + dance offset and back.
  assert.equal(ops[0][1], 50);
  assert.equal(ops[3][1], -ops[0][1]);
  assert.equal(ops[3][2], -ops[0][2]);
  engine.setDancing(false);
  for (let i = 0; i < 20; i++) engine.update(0.05);
  assert.ok(engine.dancingLevel <= 0.001);
  assert.equal(engine.busy, false);
  ops.length = 0;
  engine.applyDance(ctx, 100, 100);
  assert.deepEqual(ops, [], "settled dance leaves the context alone");
});

// ── Reports from Rust ─────────────────────────────────────────────────────────

const island = {
  reveals: 0,
  revealSilently() {
    this.reveals += 1;
  },
};
registerSpotifyHandlers(island);

beforeEach(() => {
  setLanguage("en");
  State.settings = { ...DEFAULT_SETTINGS, activeIntegrations: [SPOTIFY_ID] };
  State.os = "windows";
  State.tasks = [];
  State.focusId = null;
  State.mode = "hidden";
  State.view = "overview";
  State.paused = false;
  State.loadIntegrationTasks();
  Spotify.state = { ...IDLE_SPOTIFY };
  Spotify.artwork = null;
  island.reveals = 0;
});

const spotifyTask = () => State.tasks.find((t) => t.id === SPOTIFY_ID);

test("the pill wears the track's title, and its own name when nothing plays", () => {
  assert.equal(spotifyTask().name, "Spotify");
  emit("spotify", playing());
  assert.equal(Spotify.state.track.title, "Get Lucky");
  assert.equal(spotifyTask().name, "Get Lucky");
  emit("spotify", playing({ track: track({ id: "spotify:ad:1", title: "" }) }));
  assert.equal(spotifyTask().name, "Advertisement");
  emit("spotify", { ...IDLE_SPOTIFY, running: true });
  assert.equal(spotifyTask().name, "Spotify");
});

test("music starting shows the hidden island once, silently; nothing on Windows-like setups", () => {
  emit("spotify", playing({ playing: false }));
  assert.equal(island.reveals, 0);
  emit("spotify", playing());
  assert.equal(island.reveals, 1);
  emit("spotify", playing({ position: 30 }));
  assert.equal(island.reveals, 1, "only on not playing → playing");
  assert.ok(State.spotifyPlaying);

  // Not declared: nothing dances, nothing shows.
  emit("spotify", { ...IDLE_SPOTIFY });
  State.settings.activeIntegrations = [];
  emit("spotify", playing());
  assert.equal(island.reveals, 1);
  assert.ok(!State.spotifyPlaying);
});

test("the cover arrives on its own event", () => {
  emit("spotify", playing());
  emit("spotify-artwork", {
    artUrl: "https://i.scdn.co/image/abc",
    dataUrl: "data:image/png;base64,AA",
  });
  assert.equal(currentArtwork(), "data:image/png;base64,AA");
});

test("the card reads the player again each time it comes on screen", () => {
  const before = sent("spotify_refresh").length;
  State.mode = "expanded";
  State.view = "overview";
  State.setFocus(SPOTIFY_ID);
  assert.equal(sent("spotify_refresh").length, before + 1);
  State.notify();
  assert.equal(
    sent("spotify_refresh").length,
    before + 1,
    "not again while it stays",
  );
  State.mode = "compact";
  State.notify();
  State.mode = "expanded";
  State.notify();
  assert.equal(sent("spotify_refresh").length, before + 2);
});

// ── Views ─────────────────────────────────────────────────────────────────────

test("the idle card: not playing, or not installed with a way to get it", () => {
  const card = buildSpotifyCard();
  Spotify.state = { ...IDLE_SPOTIFY, installed: true };
  card.sync();
  assert.match(
    card.el.textContent,
    /Spotify.*Integration.*Not playing.*Open Spotify/,
  );
  Spotify.state = { ...IDLE_SPOTIFY };
  card.sync();
  assert.match(card.el.textContent, /Spotify not installed.*Get Spotify/);
  const openedBefore = sent("spotify_open").length;
  card.el.find("BUTTON")[0].fire("click");
  assert.equal(sent("spotify_open").length, openedBefore + 1);

  setLanguage("fr");
  card.sync();
  assert.ok(card.el.textContent.includes(lookup("Get Spotify", "fr")));
});

test("the playing card: title, artist · album, times, and the controls", () => {
  const card = buildSpotifyCard();
  Spotify.state = playing({ playing: false, shuffle: true });
  card.sync();
  const text = card.el.textContent;
  assert.ok(text.includes("Get Lucky"));
  assert.ok(text.includes("Daft Punk · Random Access Memories"));
  assert.ok(text.includes("0:10") && text.includes("-2:50"));

  const [shuffle, prev, play, next, repeat] =
    card.el.querySelector("np-buttons").children;
  assert.equal(shuffle.title, "Shuffle on");
  assert.equal(repeat.title, "Repeat off");
  assert.equal(play.title, "Play");
  const before = sent("spotify_control").length;
  shuffle.fire("click");
  repeat.fire("click");
  prev.fire("click");
  next.fire("click");
  play.fire("click");
  assert.deepEqual(sent("spotify_control").slice(before), [
    { action: "shuffle", value: 0 },
    { action: "repeat", value: 1 },
    { action: "previous", value: null },
    { action: "next", value: null },
    { action: "playPause", value: null },
  ]);
  // The page shows the clicks at once.
  assert.equal(Spotify.state.shuffle, false);
  assert.equal(Spotify.state.repeat, true);
  assert.equal(Spotify.state.playing, true);

  Spotify.state = playing({
    track: track({ id: "spotify:ad:9", title: "x", artist: "", album: "" }),
  });
  card.sync();
  assert.ok(card.el.textContent.includes("Advertisement"));
});

test("the pill shows play/pause and next on hover, only with a track", () => {
  const task = spotifyTask();
  const pill = buildSpotifyPill(task, () => {});
  pill.el.fire("mouseenter");
  assert.ok(
    !pill.el.classList.contains("controls"),
    "nothing loaded: no controls",
  );
  Spotify.state = playing();
  pill.sync();
  assert.ok(pill.el.classList.contains("controls"));
  const [playBtn] = pill.el.querySelector("np-pill-controls").children;
  assert.equal(playBtn.title, "Pause");
  const before = sent("spotify_control").length;
  playBtn.fire("click");
  assert.deepEqual(sent("spotify_control").slice(before), [
    { action: "playPause", value: null },
  ]);
  assert.equal(Spotify.state.playing, false);
  pill.el.fire("mouseleave");
  assert.ok(!pill.el.classList.contains("controls"));
});

test("the Spotify card syncs artwork, play icon offset, and scrub bar (with ad and zero-duration guards)", () => {
  const card = buildSpotifyCard();
  Spotify.state = playing({ playing: false, position: 20 });
  card.sync();

  const art = card.el.querySelector("np-art");
  const img = art.find("IMG")[0];
  assert.equal(art.classList.contains("has-art"), false);
  assert.equal(img.getAttribute("src"), null);

  Spotify.artwork = {
    artUrl: "https://i.scdn.co/image/abc",
    dataUrl: "data:image/jpeg;base64,BB",
  };
  card.sync();
  assert.equal(art.classList.contains("has-art"), true);
  assert.equal(img.getAttribute("src"), "data:image/jpeg;base64,BB");

  const play = card.el.querySelector("np-play");
  assert.equal(play.children[0].style.transform, "translateX(1px)");
  Spotify.state = playing({ playing: true });
  card.sync();
  assert.equal(play.children[0].style.transform, undefined);

  // Dragging the progress bar previews times and commits seek on release.
  const bar = card.el.querySelector("np-progress").querySelector("np-bar");
  const elapsed = card.el.querySelector("np-time.elapsed");
  const remaining = card.el.querySelector("np-time.remaining");
  bar.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 100,
    height: 10,
    right: 100,
    bottom: 10,
  });

  bar.fire("pointerdown", { button: 0, clientX: 50, pointerId: 1 });
  assert.equal(bar.classList.contains("active"), true);
  assert.equal(elapsed.textContent, "1:30");
  assert.equal(remaining.textContent, "-1:30");

  const before = sent("spotify_control").length;
  bar.fire("pointerup", { clientX: 50 });
  assert.deepEqual(sent("spotify_control").slice(before), [
    { action: "seek", value: 90 },
  ]);
  assert.equal(Spotify.state.position, 90);

  // Ads and zero-duration tracks disable scrubbing and never emit seek.
  for (const blocked of [
    track({ id: "spotify:ad:42", duration: 30 }),
    track({ id: "spotify:track:live", duration: 0 }),
  ]) {
    Spotify.state = playing({ track: blocked });
    card.sync();
    const beforeBlocked = sent("spotify_control").length;
    bar.fire("pointerdown", { button: 0, clientX: 50, pointerId: 2 });
    bar.fire("pointerup", { clientX: 50 });
    assert.equal(bar.classList.contains("active"), false);
    assert.equal(sent("spotify_control").length, beforeBlocked);
  }
});

test("the Spotify card's 500 ms timer cleans up on pause, hide, and disconnect", () => {
  const realSet = window.setInterval;
  const realClear = window.clearInterval;
  let nextId = 1;
  const active = new Map();
  window.setInterval = (fn, ms) => {
    const id = nextId++;
    active.set(id, { fn, ms });
    return id;
  };
  window.clearInterval = (id) => active.delete(id);

  const card = buildSpotifyCard();
  try {
    Spotify.state = playing({ playing: true, positionAt: Date.now() });
    State.mode = "expanded";
    State.view = "overview";

    // Disconnected: no interval.
    card.el.isConnected = false;
    card.sync();
    assert.equal(active.size, 0);

    // Connected, playing, expanded overview: 500 ms interval starts.
    card.el.isConnected = true;
    card.sync();
    assert.equal(active.size, 1);
    assert.equal([...active.values()][0].ms, 500);

    // Pausing clears it.
    Spotify.state = playing({ playing: false });
    card.sync();
    assert.equal(active.size, 0);

    // Leaving overview clears it.
    Spotify.state = playing({ playing: true });
    card.sync();
    assert.equal(active.size, 1);
    State.view = "prompt";
    card.sync();
    assert.equal(active.size, 0);

    // Disconnecting without another sync cleans up on the next tick.
    State.view = "overview";
    card.sync();
    assert.equal(active.size, 1);
    card.el.isConnected = false;
    for (const { fn } of [...active.values()]) fn();
    assert.equal(active.size, 0);
  } finally {
    card.el.isConnected = false;
    window.setInterval = realSet;
    window.clearInterval = realClear;
  }
});
