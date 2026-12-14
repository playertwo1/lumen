import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { tick as flush } from "./helpers.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
window.addEventListener = () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";

const { voicePage } = await import("../src/hub/pages/voice.ts");

function makeCtx(status, navigated) {
  return {
    hero: root,
    status,
    refresh: async () => status,
    setPrefs: async (change) => {
      change(status.prefs);
    },
    navigate: (id) => {
      navigated.push(id);
    },
  };
}

test("OK Lumen with voiceViaChat and Whisper ready shows no missing-key or missing-model warning", async () => {
  const navigated = [];
  const status = {
    prefs: {
      voice: true,
      voiceViaChat: true,
      voiceOutput: "system",
      voiceGender: "female",
    },
    hasClaudeKey: false,
    models: {
      parakeet: { state: "missing" },
      downloadMb: 0,
      whisper: { state: "ready" },
      whisperMb: 1000,
    },
  };
  const page = root();
  await voicePage(page, makeCtx(status, navigated));
  await flush();

  assert.deepEqual(
    page.find(".hub-warn"),
    [],
    "voiceViaChat + Whisper ready should not warn about Claude key or Parakeet",
  );
});

test("OK Lumen warns about Claude key only when voiceViaChat is off, and re-navigates on toggle", async () => {
  const navigated = [];
  const status = {
    prefs: {
      voice: true,
      voiceViaChat: false,
      voiceOutput: "system",
      voiceGender: "female",
    },
    hasClaudeKey: false,
    models: {
      parakeet: { state: "missing" },
      downloadMb: 0,
      whisper: { state: "ready" },
      whisperMb: 1000,
    },
  };
  const page = root();
  await voicePage(page, makeCtx(status, navigated));
  await flush();

  const warns = page.find(".hub-warn");
  assert.equal(warns.length, 1);

  // Toggle voiceViaChat on -> should update pref and re-render voice page.
  const toggles = page
    .find("button")
    .filter((el) => el.getAttribute("role") === "switch");
  assert.ok(toggles.length >= 2);
  toggles[1].fire("click");
  await flush();
  assert.equal(status.prefs.voiceViaChat, true);
  assert.deepEqual(navigated, ["voice"]);
});

test("OK Lumen with voiceViaChat on still warns when no speech model is downloaded", async () => {
  const navigated = [];
  const status = {
    prefs: {
      voice: true,
      voiceViaChat: true,
      voiceOutput: "system",
      voiceGender: "female",
    },
    hasClaudeKey: false,
    models: {
      parakeet: { state: "missing" },
      downloadMb: 0,
      whisper: { state: "missing" },
      whisperMb: 1000,
    },
  };
  const page = root();
  await voicePage(page, makeCtx(status, navigated));
  await flush();

  assert.equal(page.find(".hub-warn").length, 1);
});
