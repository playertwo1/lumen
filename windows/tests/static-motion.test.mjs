// Unit tests for centralized static motion (isMascotStaticMotion) across
// CompassEngine, Desktop, Island, Pill, and Hub Hero.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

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
    if (url.endsWith(".css")) {
      return { format: "module", source: "", shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const dom = installFakeDom();
window.__TAURI_INTERNALS__ = internals;
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ ??= { unregisterListener() {} };
globalThis.HTMLElement ??= class {};
window.addEventListener ??= () => {};
window.removeEventListener ??= () => {};
window.dispatchEvent ??= () => true;
window.innerWidth = 1024;
window.innerHeight = 768;
window.devicePixelRatio = 1;
document.addEventListener ??= () => {};
document.removeEventListener ??= () => {};
document.getElementById ??= () => null;
document.hasFocus ??= () => true;
document.visibilityState ??= "visible";

const { setReducedMotion } = await import("../src/core/motion.ts");
const { isMascotStaticMotion, resetMascotPreferences, setMascotPreferences } =
  await import("../src/lumen/mascots/preferences.ts");
const { BotEngine } = await import("../src/lumen/compass-engine.ts");
const { DesktopMochi } = await import("../src/desktop/main.ts");
const { DESKTOP_EVENTS } = await import("../src/mochi/desktop-logic.ts");
const { CALM } = await import("../src/mochi/mood.ts");
const { h } = await import("../src/views/dom.ts");
const { State } = await import("../src/core/state.ts");
const { Island } = await import("../src/island/island.ts");
const { createMascotController, drawPillMascot } = await import(
  "../src/pill/mascot.ts"
);
const { liveMochi, setScreenLocked, setVoiceLevel, setWindowShown } =
  await import("../src/hub/hero.ts");
const { createMiniBot, pruneMiniBots, syncMiniBotStates, tickMiniBots } =
  await import("../src/mochi/minibots.ts");

function makePath2D() {
  return class Path2D {
    moveTo() {}
    lineTo() {}
    bezierCurveTo() {}
    quadraticCurveTo() {}
    arc() {}
    ellipse() {}
    roundRect() {}
    rect() {}
    closePath() {}
  };
}

function makeRecordingCtx() {
  const ops = {
    translates: [],
    rotates: [],
    scales: [],
    arcs: [],
    roundedRectCalls: [],
    quadCurves: [],
    clearCount: 0,
  };
  const fakeGrad = { addColorStop() {} };
  const ctx = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "clearRect") {
          return () => {
            ops.clearCount += 1;
          };
        }
        if (prop === "translate") {
          return (x, y) => ops.translates.push([x, y]);
        }
        if (prop === "rotate") {
          return (r) => ops.rotates.push(r);
        }
        if (prop === "scale") {
          return (sx, sy) => ops.scales.push([sx, sy]);
        }
        if (prop === "arc") {
          return (...args) => ops.arcs.push(args);
        }
        if (prop === "quadraticCurveTo") {
          return (...args) => ops.quadCurves.push(args);
        }
        if (prop === "roundRect") {
          return (...args) => ops.roundedRectCalls.push(args);
        }
        if (prop === "measureText") {
          return (s) => ({ width: String(s).length * 7 });
        }
        if (prop === "getTransform") {
          return () => ({ a: 1 });
        }
        if (
          prop === "createLinearGradient" ||
          prop === "createRadialGradient"
        ) {
          return () => fakeGrad;
        }
        return () => {};
      },
      set() {
        return true;
      },
    },
  );
  return { ctx, ops };
}

test("isMascotStaticMotion() combines OS reducedMotion() and prefs.motion === 'static' with OS priority", (t) => {
  t.after(() => {
    setReducedMotion(false);
    resetMascotPreferences();
  });

  setReducedMotion(false);
  for (const mode of ["full", "subtle", "reduced"]) {
    setMascotPreferences({ motion: mode });
    assert.equal(isMascotStaticMotion(), false, `OS off + ${mode} -> false`);
    assert.equal(
      isMascotStaticMotion({ motion: mode }),
      false,
      `explicit ${mode} -> false`,
    );
  }

  setMascotPreferences({ motion: "static" });
  assert.equal(isMascotStaticMotion(), true, "OS off + static -> true");
  assert.equal(
    isMascotStaticMotion({ motion: "static" }),
    true,
    "explicit static -> true",
  );

  // OS reduced motion always overrides in-app mascot motion modes.
  setReducedMotion(true);
  for (const mode of ["full", "subtle", "reduced", "static"]) {
    setMascotPreferences({ motion: mode });
    assert.equal(isMascotStaticMotion(), true, `OS on + ${mode} -> true`);
    assert.equal(
      isMascotStaticMotion({ motion: mode }),
      true,
      `OS on + explicit ${mode} -> true`,
    );
  }
});

test("CompassEngine honors Static mode without OS reduced motion across dance, updates, gestures, and Classic rendering", (t) => {
  const origPath2D = globalThis.Path2D;
  globalThis.Path2D = makePath2D();
  t.after(() => {
    globalThis.Path2D = origPath2D;
    setReducedMotion(false);
    resetMascotPreferences();
  });

  setReducedMotion(false);
  setMascotPreferences({ style: "classic", motion: "full" });

  // First verify dance transforms apply in full motion.
  const fullEngine = new BotEngine();
  fullEngine.setDancing(true);
  for (let i = 0; i < 30; i++) fullEngine.update(1 / 60);
  const fullRec = makeRecordingCtx();
  fullEngine.applyDance(fullRec.ctx, 96, 96);
  assert.ok(
    fullRec.ops.translates.length > 0 && fullRec.ops.rotates.length > 0,
    "applyDance applies transforms in full motion",
  );

  // Now enable Static motion with OS reduced motion still off.
  setMascotPreferences({ style: "classic", motion: "static" });

  // applyDance must skip transforms even if dancingLevel was non-zero.
  const staticDanceRec = makeRecordingCtx();
  fullEngine.applyDance(staticDanceRec.ctx, 96, 96);
  assert.equal(
    staticDanceRec.ops.translates.length,
    0,
    "applyDance must not translate in Static mode",
  );
  assert.equal(
    staticDanceRec.ops.rotates.length,
    0,
    "applyDance must not rotate in Static mode",
  );
  assert.equal(
    staticDanceRec.ops.scales.length,
    0,
    "applyDance must not scale in Static mode",
  );

  // Also verify applyDance skips transforms when style is v3 + motion is static.
  setMascotPreferences({ style: "v3", motion: "static" });
  const v3DanceRec = makeRecordingCtx();
  fullEngine.applyDance(v3DanceRec.ctx, 96, 96);
  assert.equal(v3DanceRec.ops.translates.length, 0);
  assert.equal(v3DanceRec.ops.rotates.length, 0);

  // Engine updates, busy, idleAnimationPending, gestures, and roll reset in Static.
  setMascotPreferences({ style: "classic", motion: "static" });
  const engine = new BotEngine();
  engine.setAgent("claude");
  engine.setState("idle", true);
  assert.equal(engine.busy, false, "engine is not busy in Static mode");
  assert.equal(
    engine.idleAnimationPending,
    false,
    "idleAnimationPending is false in Static mode",
  );

  engine.triggerNoteWrite();
  engine.triggerTaskReminder();
  engine.triggerTaskSnooze();
  engine.triggerTaskCheck();
  engine.triggerMailInboxSummary();
  engine.triggerTaskSync("synced");
  engine.triggerCloudBackup();
  assert.equal(engine.busy, false, "gestures stay inactive in Static mode");

  engine.setState("finished");
  engine.setDancing(true);
  engine.emit("spark", 4);
  engine.update(0.05);
  assert.equal(engine.busy, false);
  assert.equal(engine.particles.length, 0, "particles cleared in Static mode");
  assert.equal(engine.roll, 0, "roll stays 0 in Static mode");
  assert.equal(engine.dancingLevel, 0, "dancingLevel stays 0 in Static mode");
  assert.equal(engine.animSx, 1);
  assert.equal(engine.animSy, 1);

  // Classic drawClaude working legs & drawCodex working hands must stay static over time.
  const claude = new BotEngine();
  claude.setAgent("claude");
  claude.setState("working", true);
  claude.update(0.1);
  const claude1 = makeRecordingCtx();
  claude.draw(claude1.ctx, 96, 96);
  claude.update(0.25);
  const claude2 = makeRecordingCtx();
  claude.draw(claude2.ctx, 96, 96);
  assert.deepEqual(
    claude1.ops.roundedRectCalls,
    claude2.ops.roundedRectCalls,
    "Classic Claude working legs stay static in Static mode",
  );

  const codex = new BotEngine();
  codex.setAgent("codex");
  codex.setState("working", true);
  codex.update(0.1);
  const codex1 = makeRecordingCtx();
  codex.draw(codex1.ctx, 96, 96);
  codex.update(0.25);
  const codex2 = makeRecordingCtx();
  codex.draw(codex2.ctx, 96, 96);
  assert.deepEqual(
    codex1.ops.arcs,
    codex2.ops.arcs,
    "Classic Codex working hands stay static in Static mode",
  );
});

test("DesktopMochi stops frame timers, zeros gaze, disables dancing in Static mode, and toggles live", async (t) => {
  resetCalls();
  const origDocEl = document.documentElement;
  const origDocAdd = document.addEventListener;
  const origWinAdd = window.addEventListener;
  const origSetTimeout = window.setTimeout;
  const origClearTimeout = window.clearTimeout;
  const origRaf = globalThis.requestAnimationFrame;
  const origPath2D = globalThis.Path2D;
  const origInvoke = internals.invoke;

  let nextTimerId = 1;
  const activeTimers = new Map();
  window.setTimeout = (fn, delay = 0) => {
    const id = nextTimerId++;
    activeTimers.set(id, { fn, delay });
    return id;
  };
  window.clearTimeout = (id) => {
    activeTimers.delete(id);
  };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.Path2D = makePath2D();
  document.documentElement = { lang: "en", dataset: {} };
  document.addEventListener = () => {};
  window.addEventListener = () => {};
  internals.invoke = async (cmd, args) => {
    if (cmd === "boot") return { settings: { language: "en" } };
    if (cmd === "desktop_info") return { mode: "poll" };
    return origInvoke(cmd, args);
  };

  t.after(() => {
    setReducedMotion(false);
    resetMascotPreferences();
    document.documentElement = origDocEl;
    document.addEventListener = origDocAdd;
    window.addEventListener = origWinAdd;
    window.setTimeout = origSetTimeout;
    window.clearTimeout = origClearTimeout;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.Path2D = origPath2D;
    internals.invoke = origInvoke;
  });

  const { ctx, ops } = makeRecordingCtx();
  const canvas = h("canvas", { id: "desktop-static" });
  canvas.getContext = () => ctx;

  setReducedMotion(false);
  setMascotPreferences({ motion: "static", mouseReactions: true });

  const mochi = new DesktopMochi(canvas);
  const stage = document.body.children[document.body.children.length - 1];
  t.after(() => {
    emit(DESKTOP_EVENTS.visible, false);
    stage?.remove?.();
  });

  await mochi.start();
  emit(DESKTOP_EVENTS.visible, true);

  assert.equal(mochi.timer, null, "no frame timer scheduled in Static mode");
  assert.ok(ops.clearCount >= 1, "rendered initial still frame");

  // Music playing + cursor move must keep dancing disabled, gaze at 0, and no timers scheduled.
  emit(DESKTOP_EVENTS.state, {
    state: "idle",
    outfit: "none",
    soundEnabled: false,
    soundVolume: 0,
    moodTarget: CALM,
    paused: false,
    dancing: true,
  });
  const drawsBeforeCursor = ops.clearCount;
  emit(DESKTOP_EVENTS.cursor, { x: 15, y: 15 });
  assert.equal(mochi.engine.lookX, 0);
  assert.equal(mochi.engine.lookY, 0);
  assert.equal(mochi.engine.isDancing, false);
  assert.equal(mochi.timer, null);
  assert.equal(
    ops.clearCount,
    drawsBeforeCursor,
    "cursor moves do not schedule redraws in Static mode",
  );

  // Toggling OS reduced motion on then off while prefs.motion === 'static' must stay static.
  setReducedMotion(true);
  setReducedMotion(false);
  assert.equal(
    mochi.timer,
    null,
    "remains static when OS reduced motion turns off",
  );

  // Switching prefs.motion to 'full' resumes scheduling immediately.
  setMascotPreferences({ motion: "full" });
  assert.notEqual(mochi.timer, null, "resumes frame timer on switch to full");
  assert.ok(activeTimers.has(mochi.timer));

  // Switching back to 'static' cancels pending timer and zeroes gaze immediately.
  const pendingId = mochi.timer;
  mochi.engine.lookX = 0.8;
  mochi.engine.lookY = -0.5;
  const drawsBeforeStatic = ops.clearCount;
  setMascotPreferences({ motion: "static" });
  assert.equal(mochi.timer, null, "pending timer canceled immediately");
  assert.equal(activeTimers.has(pendingId), false);
  assert.equal(ops.clearCount, drawsBeforeStatic + 1);
  assert.equal(mochi.engine.lookX, 0);
  assert.equal(mochi.engine.lookY, 0);
  assert.equal(mochi.engine.isDancing, false);
});

test("Island zeroes mascot gaze, disables dancing, snaps bot position in Static mode, while keeping shell geometry animated", (t) => {
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  const prevPath2D = globalThis.Path2D;
  const prevMode = State.mode;
  const prevView = State.view;
  const prevSpotifyDesc = Object.getOwnPropertyDescriptor(
    State,
    "spotifyPlaying",
  );
  const prevMouse = { ...State.mouse };
  const prevInvoke = internals.invoke;
  const origCreate = document.createElement;

  let pendingRaf = null;
  let now = 1000;
  globalThis.requestAnimationFrame = (cb) => {
    pendingRaf = cb;
    return 1;
  };
  globalThis.cancelAnimationFrame = () => {
    pendingRaf = null;
  };
  globalThis.Path2D = makePath2D();
  const botRec = makeRecordingCtx();
  document.createElement = (tag) => {
    const el = origCreate(tag);
    if (tag === "canvas") el.getContext = () => botRec.ctx;
    return el;
  };
  internals.metadata = {
    currentWindow: { label: "main" },
    currentWebview: { label: "main" },
  };
  internals.invoke = () => Promise.resolve(null);

  t.after(() => {
    setReducedMotion(false);
    resetMascotPreferences();
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
    globalThis.Path2D = prevPath2D;
    document.createElement = origCreate;
    internals.invoke = prevInvoke;
    delete internals.metadata;
    State.mode = prevMode;
    State.view = prevView;
    if (prevSpotifyDesc) {
      Object.defineProperty(State, "spotifyPlaying", prevSpotifyDesc);
    } else {
      delete State.spotifyPlaying;
    }
    State.mouse = prevMouse;
  });

  const stepFrame = () => {
    const cb = pendingRaf;
    pendingRaf = null;
    now += 16;
    if (cb) cb(now);
  };

  setReducedMotion(false);
  setMascotPreferences({
    style: "classic",
    motion: "static",
    mouseReactions: true,
  });
  State.mode = "compact";
  State.view = "overview";
  Object.defineProperty(State, "spotifyPlaying", {
    configurable: true,
    get: () => true,
  });
  State.mouse = { x: 900, y: 400 };

  const root = dom.root();
  const island = new Island(root);
  stepFrame();

  assert.equal(island.engine.lookX, 0, "Island mascot lookX stays 0 in Static");
  assert.equal(island.engine.lookY, 0, "Island mascot lookY stays 0 in Static");
  assert.equal(
    island.engine.isDancing,
    false,
    "Island mascot dancing stays disabled in Static even while music plays",
  );
  assert.equal(
    island.botCx.settled,
    true,
    "Island mascot position snaps in Static mode",
  );

  // Shell window geometry still uses OS reducedMotion() (which is false), so expanding animates width/height.
  island.setMode("expanded");
  assert.equal(
    island.width.animating,
    true,
    "Island shell geometry still animates when OS reduced motion is off",
  );

  // Switching back to full resumes dancing and gaze.
  State.mode = "compact";
  setMascotPreferences({ motion: "full" });
  stepFrame();
  assert.equal(
    island.engine.isDancing,
    true,
    "Island mascot dancing resumes when switched back to full",
  );
  assert.notEqual(
    island.engine.lookX,
    0,
    "Island mascot gaze resumes when switched back to full",
  );
});

test("Pill mascot controller freezes Arara in Static mode and pill/main.ts stops Mochi wander while keeping live dictation bars responsive", async (t) => {
  const origDocEl = document.documentElement;
  const origDocAdd = document.addEventListener;
  const origGetById = document.getElementById;
  const origCreate = document.createElement;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;
  const origSetTimeout = window.setTimeout;
  const origClearTimeout = window.clearTimeout;
  const origPath2D = globalThis.Path2D;
  const origInvoke = internals.invoke;

  t.after(() => {
    emit("pill-visible", false);
    setReducedMotion(false);
    resetMascotPreferences();
    document.documentElement = origDocEl;
    document.addEventListener = origDocAdd;
    document.getElementById = origGetById;
    document.createElement = origCreate;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
    window.setTimeout = origSetTimeout;
    window.clearTimeout = origClearTimeout;
    globalThis.Path2D = origPath2D;
    internals.invoke = origInvoke;
  });

  // 1. Pill mascot controller unit test.
  setReducedMotion(false);
  setMascotPreferences({ motion: "static", araraStyle: "pixel" });
  const sprite = drawPillMascot("azul", { phase: "thinking", style: "pixel" });
  assert.equal(
    sprite?.querySelector(".pill-mascot-img")?.dataset.frameKind,
    "perch",
    "drawPillMascot stays on perch (pousada) in Static mode",
  );

  const ctrl = createMascotController();
  ctrl.sync({
    mascot: "azul",
    phase: "thinking",
    edge: "bottom",
    visible: true,
    now: 1000,
  });
  assert.equal(ctrl.currentFrame(), "pousada");
  ctrl.tick(1300);
  assert.equal(
    ctrl.currentFrame(),
    "pousada",
    "Arara does not flap during thinking in Static mode",
  );
  ctrl.updateEnergy([0.9, 0.9, 0.9], 1400);
  assert.equal(
    ctrl.currentFrame(),
    "pousada",
    "Arara does not animate speech frames in Static mode",
  );

  // Switching to full resumes flapping immediately on next tick.
  setMascotPreferences({ motion: "full", araraStyle: "pixel" });
  ctrl.tick(1600);
  assert.match(
    ctrl.currentFrame(),
    /^voo_/,
    "Arara resumes flight animation when switched back to full",
  );
  ctrl.stop();

  // 2. Pill main loop integration test: Mochi eye wander stops in Static, live mic bars still animate in listening.
  const pillRoot = dom.root();
  pillRoot.querySelectorAll = (selector) => pillRoot.find(selector);
  document.getElementById = (id) => (id === "pill" ? pillRoot : null);
  document.addEventListener = () => {};
  document.documentElement = { dataset: {} };
  globalThis.Path2D = makePath2D();
  const pillCtx = makeRecordingCtx().ctx;
  document.createElement = (tag) => {
    const el = origCreate(tag);
    if (tag === "canvas") el.getContext = () => pillCtx;
    return el;
  };

  let rafQueue = [];
  let rafCalls = 0;
  globalThis.requestAnimationFrame = (cb) => {
    rafCalls += 1;
    rafQueue.push(cb);
    return rafCalls;
  };
  globalThis.cancelAnimationFrame = () => {
    rafQueue = [];
  };
  const flushRaf = (ts) => {
    const batch = rafQueue;
    rafQueue = [];
    for (const cb of batch) cb(ts);
  };
  let timeoutCount = 0;
  window.setTimeout = (_fn, delay) => {
    if (delay === 1000) timeoutCount += 1;
    return timeoutCount;
  };
  window.clearTimeout = () => {};

  internals.invoke = async (cmd, args) => {
    if (cmd === "boot") return { settings: { language: "en" } };
    if (cmd === "flow_status") return { platform: "windows" };
    if (cmd === "pill_state") {
      return {
        phase: "listening",
        edge: "bottom",
        key: "right_ctrl",
        noteStartedAt: null,
        announcement: null,
        enabled: true,
        voice: null,
      };
    }
    return origInvoke(cmd, args);
  };

  setReducedMotion(false);
  setMascotPreferences({ motion: "static" });
  const pillUrl = new URL("../src/pill/main.ts", import.meta.url);
  pillUrl.searchParams.set("staticTest", "1");
  await import(pillUrl.href);
  await new Promise((r) => setImmediate(r));

  // Send live microphone bands during active dictation ('listening').
  emit("pill-bands", [0.9, 0.8, 0.7, 0.6, 0.5, 0.6, 0.7, 0.8, 0.9]);
  assert.ok(
    rafQueue.length > 0,
    "active dictation still schedules rAF in Static mode",
  );
  flushRaf(performance.now() + 30);
  const barsWrap = pillRoot.find(".bars")[0];
  assert.ok(
    barsWrap && barsWrap.children.length > 0,
    "pill renders microphone level bars",
  );
  const barHeight = Number.parseFloat(barsWrap.children[0].style.height || "0");
  assert.ok(
    barHeight > 5,
    `live mic bar should respond to audio in Static mode, got height=${barHeight}`,
  );
  assert.ok(
    rafQueue.length > 0,
    "active dictation keeps rAF running for live mic levels in Static mode",
  );

  // Switch pill to 'thinking' (no live mic): Static mode should stop continuous rAF and use 1000ms timer.
  timeoutCount = 0;
  emit("pill-state", {
    phase: "thinking",
    edge: "bottom",
    key: "right_ctrl",
    noteStartedAt: null,
    announcement: null,
    enabled: true,
    voice: null,
  });
  flushRaf(performance.now() + 60);
  assert.equal(
    rafQueue.length,
    0,
    "Pill stops continuous rAF during thinking in Static mode",
  );
  assert.ok(
    timeoutCount >= 1,
    "Pill falls back to 1s timer when still in Static mode",
  );
});

test("Hub Hero draws visible canvas once and stops rAF in Static mode, and resumes on switch to Full/Subtle or live voice", (t) => {
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;
  const origSetTimeout = window.setTimeout;
  const origClearTimeout = window.clearTimeout;
  const origPath2D = globalThis.Path2D;
  const origNow = performance.now;

  let clock = 5000;
  performance.now = () => clock;
  globalThis.Path2D = makePath2D();

  let rafCb = null;
  let rafId = 0;
  let fallbackId = 0;
  const fallbacks = new Map();
  globalThis.requestAnimationFrame = (cb) => {
    rafCb = cb;
    return ++rafId;
  };
  globalThis.cancelAnimationFrame = () => {
    rafCb = null;
  };
  window.setTimeout = (fn) => {
    const id = ++fallbackId;
    fallbacks.set(id, fn);
    return id;
  };
  window.clearTimeout = (id) => {
    fallbacks.delete(id);
  };

  const { ctx, ops } = makeRecordingCtx();
  const canvas = document.createElement("canvas");
  canvas.clientWidth = 80;
  canvas.clientHeight = 80;
  canvas.isConnected = true;
  canvas.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    right: 80,
    bottom: 80,
    width: 80,
    height: 80,
  });
  canvas.getContext = () => ctx;
  document.body.append(canvas);

  t.after(() => {
    canvas.isConnected = false;
    canvas.remove?.();
    setWindowShown(false);
    setReducedMotion(false);
    resetMascotPreferences();
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
    window.setTimeout = origSetTimeout;
    window.clearTimeout = origClearTimeout;
    globalThis.Path2D = origPath2D;
    performance.now = origNow;
  });

  setReducedMotion(false);
  setMascotPreferences({ style: "classic", motion: "static" });
  setWindowShown(true);

  liveMochi(canvas, "#F5F6F8", "idle", "claude");
  assert.ok(rafCb, "initial frame requested for newly added canvas");

  // Run one frame: draws once and stops scheduling rAF/fallback timers!
  const firstFrame = rafCb;
  rafCb = null;
  clock += 100;
  firstFrame(clock);
  assert.equal(ops.clearCount, 1, "visible canvas drawn once in Static mode");
  assert.equal(
    rafCb,
    null,
    "Hub Hero stops scheduling rAF once drawn in Static mode",
  );
  assert.equal(
    fallbacks.size,
    0,
    "Hub Hero clears fallback timer when stopped in Static mode",
  );

  // Switching to 'full' immediately resets drawn flags and resumes rAF!
  setMascotPreferences({ motion: "full" });
  assert.ok(rafCb, "Hub Hero resumes rAF immediately on switch to full");
  const fullFrame = rafCb;
  rafCb = null;
  clock += 100;
  fullFrame(clock);
  assert.equal(ops.clearCount, 2, "Hub Hero redraws on switch to full");
  assert.ok(rafCb, "Hub Hero continues scheduling rAF in full mode");

  // Switching back to 'static' draws one still frame and stops again!
  setMascotPreferences({ motion: "static" });
  const backStaticFrame = rafCb;
  rafCb = null;
  clock += 100;
  backStaticFrame(clock);
  assert.equal(
    ops.clearCount,
    3,
    "Hub Hero draws one still frame on switch to static",
  );
  assert.equal(rafCb, null, "Hub Hero stops rAF again in Static mode");

  // Live voice input while Static is active wakes the loop and keeps animating!
  setVoiceLevel(0.75);
  assert.ok(rafCb, "live voice wakes Hub Hero even in Static mode");
  const voiceFrame = rafCb;
  rafCb = null;
  clock += 100;
  voiceFrame(clock);
  assert.ok(
    rafCb,
    "Hub Hero stays running while live voice level > 0 in Static mode",
  );
});

test("Hub Hero: sem ninguém mexendo dorme entre os quadros, e com a tela bloqueada não pede nenhum", (t) => {
  const orig = {
    raf: globalThis.requestAnimationFrame,
    cancel: globalThis.cancelAnimationFrame,
    set: window.setTimeout,
    clear: window.clearTimeout,
    path: globalThis.Path2D,
    now: performance.now,
  };
  let clock = 50_000;
  let raf = null;
  let nextId = 0;
  const timers = new Map();
  performance.now = () => clock;
  globalThis.Path2D = makePath2D();
  globalThis.requestAnimationFrame = (cb) => {
    raf = cb;
    return ++nextId;
  };
  globalThis.cancelAnimationFrame = () => {
    raf = null;
  };
  window.setTimeout = (fn, ms) => {
    timers.set(++nextId, { fn, ms });
    return nextId;
  };
  window.clearTimeout = (id) => timers.delete(id);
  const step = (ms) => {
    clock += ms;
    const cb = raf;
    raf = null;
    cb(clock);
  };

  const { ctx, ops } = makeRecordingCtx();
  const canvas = document.createElement("canvas");
  canvas.clientWidth = 80;
  canvas.clientHeight = 80;
  canvas.isConnected = true;
  canvas.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    right: 80,
    bottom: 80,
    width: 80,
    height: 80,
  });
  canvas.getContext = () => ctx;
  document.body.append(canvas);
  t.after(() => {
    canvas.isConnected = false;
    canvas.remove?.();
    setScreenLocked(false);
    setWindowShown(false);
    resetMascotPreferences();
    globalThis.requestAnimationFrame = orig.raf;
    globalThis.cancelAnimationFrame = orig.cancel;
    window.setTimeout = orig.set;
    window.clearTimeout = orig.clear;
    globalThis.Path2D = orig.path;
    performance.now = orig.now;
  });

  setReducedMotion(false);
  setMascotPreferences({ style: "classic", motion: "full" });
  setWindowShown(true);
  liveMochi(canvas, "#F5F6F8", "idle", "claude");

  // Em uso: um quadro pedido logo depois do outro.
  step(8);
  assert.ok(raf, "em uso, o próximo quadro é pedido na hora");

  // Três segundos depois do último gesto: dorme até perto do próximo.
  for (let i = 0; i < 40 && raf; i++) step(100);
  assert.equal(raf, null, "em repouso, nenhum quadro é pedido na hora");
  assert.equal(timers.size, 1);
  const [id, sleep] = [...timers][0];
  assert.ok(sleep.ms > 20 && sleep.ms < 34, `dormiu ${sleep.ms} ms`);
  timers.delete(id);
  sleep.fn();
  assert.ok(raf, "o sono acaba num pedido de quadro");
  const drawn = ops.clearCount;
  step(34);
  assert.equal(ops.clearCount, drawn + 1);

  // Um gesto (ou o foco) corta o sono.
  setWindowShown(true);
  assert.ok(raf, "o próximo quadro vem na hora");

  setScreenLocked(true);
  assert.equal(raf, null, "bloqueada: nada pedido");
  assert.equal(timers.size, 0, "bloqueada: nenhum timer");
  setWindowShown(true);
  assert.equal(raf, null, "a janela visível não vence o bloqueio");
  setScreenLocked(false);
  assert.ok(raf, "desbloqueou: volta a desenhar");
});

test("mini personagens de uma vista apagada só são desenhados quando o estado muda", (t) => {
  const origPath = globalThis.Path2D;
  globalThis.Path2D = makePath2D();
  const task = {
    id: "agent_codex",
    name: "Codex",
    color: "#ffffff",
    state: "working",
  };
  const canvas = createMiniBot(task, 24).children[0];
  const { ctx, ops } = makeRecordingCtx();
  canvas.getContext = () => ctx;
  let visible = true;
  canvas.checkVisibility = () => visible;
  t.after(() => {
    pruneMiniBots();
    globalThis.Path2D = origPath;
  });

  tickMiniBots(0.03);
  tickMiniBots(0.03);
  assert.equal(ops.clearCount, 2, "à vista, todo quadro é desenhado");
  visible = false;
  tickMiniBots(0.03);
  assert.equal(ops.clearCount, 2, "apagado, nada é desenhado");
  syncMiniBotStates([{ ...task, state: "finished" }]);
  tickMiniBots(0.03);
  tickMiniBots(0.03);
  assert.equal(ops.clearCount, 3, "o estado novo é desenhado uma vez");
});
