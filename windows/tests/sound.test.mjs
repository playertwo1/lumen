// SoundEngine.preload (src/core/sound.ts) uses standard window.AudioContext
// directly and returns safely when AudioContext is unavailable.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { internals } from "./tauri.mjs";

const { Sound } = await import("../src/core/sound.ts");

function resetSound() {
  Sound.loading = null;
  Sound.ctx = null;
  Sound.master = null;
  Sound.customized = new Set();
}

beforeEach(() => {
  resetSound();
});

test("Sound.preload initializes using window.AudioContext", async () => {
  const hadAudioContext = Object.prototype.hasOwnProperty.call(window, "AudioContext");
  const prevAudioContext = window.AudioContext;
  const prevLumen = globalThis.__LUMEN_WINDOWS__;
  const prevInvoke = internals.invoke;

  let constructed = 0;
  let connectedTo = null;
  const fakeDestination = { kind: "destination" };
  const fakeGain = {
    gain: { value: 0 },
    connect(dest) {
      connectedTo = dest;
    },
  };

  class FakeAudioContext {
    constructor() {
      constructed += 1;
      this.destination = fakeDestination;
      this.state = "running";
    }
    createGain() {
      return fakeGain;
    }
  }

  window.AudioContext = FakeAudioContext;
  globalThis.__LUMEN_WINDOWS__ = true;
  internals.invoke = async () => [];

  try {
    await Sound.preload();
    assert.equal(constructed, 1);
    assert.equal(fakeGain.gain.value, Sound.volume);
    assert.equal(connectedTo, fakeDestination);
    // Subsequent preload calls reuse the cached promise and do not recreate AudioContext.
    await Sound.preload();
    assert.equal(constructed, 1);
  } finally {
    if (hadAudioContext) {
      window.AudioContext = prevAudioContext;
    } else {
      delete window.AudioContext;
    }
    if (prevLumen === undefined) {
      delete globalThis.__LUMEN_WINDOWS__;
    } else {
      globalThis.__LUMEN_WINDOWS__ = prevLumen;
    }
    internals.invoke = prevInvoke;
    resetSound();
  }
});

test("Sound.preload returns safely when window.AudioContext is absent and ignores webkitAudioContext", async () => {
  const hadAudioContext = Object.prototype.hasOwnProperty.call(window, "AudioContext");
  const prevAudioContext = window.AudioContext;
  const hadWebkit = Object.prototype.hasOwnProperty.call(window, "webkitAudioContext");
  const prevWebkit = window.webkitAudioContext;

  let webkitConstructed = 0;
  delete window.AudioContext;
  window.webkitAudioContext = class FakeWebkitAudioContext {
    constructor() {
      webkitConstructed += 1;
    }
  };

  try {
    await Sound.preload();
    assert.equal(webkitConstructed, 0);
    assert.equal(Sound.ctx, null);
    assert.equal(Sound.master, null);
    assert.doesNotThrow(() => Sound.play("pop"));
  } finally {
    if (hadAudioContext) {
      window.AudioContext = prevAudioContext;
    } else {
      delete window.AudioContext;
    }
    if (hadWebkit) {
      window.webkitAudioContext = prevWebkit;
    } else {
      delete window.webkitAudioContext;
    }
    resetSound();
  }
});
