import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ALL_MASCOT_IDS,
  AGENT_MASCOT_IDS,
  ARARA_MASCOT_IDS,
  MASCOT_REGISTRY,
  DEFAULT_MASCOT_PREFERENCES,
  MascotSpriteCache,
  atlasSourceRect,
  getClipForState,
  getMascotDefinition,
  getMascotPreferences,
  reloadMascotPreferencesForTests,
  resetMascotPreferences,
  resolveClipFrame,
  sanitizeMascotPreferences,
  setMascotPreferences,
  sharedMascotCache,
  subscribeMascotPreferences,
} from "../src/lumen/mascots/index.ts";
import {
  MASCOT_FOLDERS,
  MASCOT_FRAMES,
  createMascotController,
  drawPillMascot,
  markMascotFailedForTests,
  markMascotV3FailedForTests,
  mascotV3BackgroundPosition,
  mascotV3FrameIndex,
  resetMascotCacheForTests,
} from "../src/pill/mascot.ts";
import { setReducedMotion } from "../src/core/motion.ts";
import { installFakeDom } from "./fakedom.mjs";

const WINDOWS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const MASCOTS_DIR = join(WINDOWS_DIR, "public", "lumen", "mascots-v3");
const MANIFEST_PATH = join(MASCOTS_DIR, "manifest.json");

const BOT_STATES = [
  "idle",
  "working",
  "thinking",
  "searching",
  "approval",
  "question",
  "error",
  "finished",
  "ratelimit",
  "sleeping",
  "dizzy",
];

beforeEach(() => {
  setReducedMotion(false);
  resetMascotCacheForTests();
  installFakeDom();
});

afterEach(() => {
  setReducedMotion(false);
  resetMascotPreferences();
  sharedMascotCache.resetForTests();
  delete globalThis.Image;
});

test("MV3: registro contém os 19 personagens oficiais (14 agentes/integrações + 5 araras)", () => {
  assert.equal(ALL_MASCOT_IDS.length, 19);
  assert.equal(AGENT_MASCOT_IDS.length, 14);
  assert.equal(ARARA_MASCOT_IDS.length, 5);

  for (const expected of [
    "claude",
    "claude-desktop",
    "codex",
    "chatgpt",
    "antigravity",
    "gemini",
    "opencode",
    "grok",
    "hermes",
    "youtube-music",
    "mail",
    "generic",
    "whatsapp",
    "orca",
    "caninde",
    "azul",
    "vermelha",
    "de_lear",
    "maracana",
  ]) {
    assert.ok(expected in MASCOT_REGISTRY, `missing mascot: ${expected}`);
    const def = getMascotDefinition(expected);
    assert.equal(def.version, 3);
    assert.equal(def.cols, 4);
    assert.equal(def.rows, 4);
    assert.equal(def.frameCount, 16);
    assert.equal(def.atlasUrl, `/lumen/mascots-v3/${expected}.webp`);
  }

  // Fallback seguro para ID desconhecido
  assert.equal(getMascotDefinition("desconhecido").id, "generic");
});

test("MV3: manifesto e os 19 atlas WebP existem, têm 304 quadros e transparência válida", () => {
  assert.ok(existsSync(MANIFEST_PATH), "manifest.json deve existir");
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  assert.equal(manifest.version, 3);
  assert.equal(manifest.format, "webp");
  assert.equal(manifest.totalCharacters, 19);
  assert.equal(manifest.totalFrames, 304);
  assert.ok(manifest.totalBytes > 0 && manifest.totalBytes < 8 * 1024 * 1024);

  for (const id of ALL_MASCOT_IDS) {
    const entry = manifest.characters[id];
    assert.ok(entry, `manifest sem entrada para ${id}`);
    const filePath = join(MASCOTS_DIR, entry.atlas);
    assert.ok(existsSync(filePath), `atlas ausente: ${filePath}`);
    assert.equal(entry.frameCount, 16);
    assert.equal(entry.cols, 4);
    assert.equal(entry.rows, 4);
    assert.equal(entry.atlasWidth, entry.frameWidth * 4);
    assert.equal(entry.atlasHeight, entry.frameHeight * 4);
    assert.ok(
      entry.quality.meanTransparentRatio > 0.25 &&
        entry.quality.meanTransparentRatio < 0.92,
      `transparência suspeita em ${id}: ${entry.quality.meanTransparentRatio}`,
    );
    assert.ok(entry.sha256.length === 64, `sha256 inválido para ${id}`);
  }
});

test("MV3: todos os 11 estados de BotStateName mapeiam para clips válidos nos 19 personagens", () => {
  for (const id of ALL_MASCOT_IDS) {
    const def = MASCOT_REGISTRY[id];
    for (const state of BOT_STATES) {
      const clip = getClipForState(def, state);
      assert.ok(clip, `${id} sem clip para estado ${state}`);
      assert.ok(clip.frames.length > 0, `${id}.${state} sem quadros`);
      for (const f of clip.frames) {
        assert.ok(
          f >= 0 && f < def.frameCount,
          `${id}.${state} frame fora do limite: ${f}`,
        );
      }
    }
  }
});

test("MV3: resolveClipFrame e atlasSourceRect calculam loops, one-shots e coordenadas 4x4", () => {
  const def = MASCOT_REGISTRY.claude;
  const loopClip = {
    id: "test-loop",
    frames: [0, 1, 2, 3],
    frameDurations: [80, 80, 80, 80],
    loop: true,
    priority: 1,
    interruptible: true,
  };
  assert.equal(resolveClipFrame(loopClip, 0).frameIndex, 0);
  assert.equal(resolveClipFrame(loopClip, 85).frameIndex, 1);
  assert.equal(resolveClipFrame(loopClip, 325).frameIndex, 0);
  assert.equal(resolveClipFrame(loopClip, 325).finished, false);

  const oneShot = { ...loopClip, id: "test-once", loop: false };
  assert.equal(resolveClipFrame(oneShot, 400).frameIndex, 3);
  assert.equal(resolveClipFrame(oneShot, 400).finished, true);

  const r0 = atlasSourceRect(def, 0);
  assert.deepEqual(r0, {
    sx: 0,
    sy: 0,
    sw: def.frameWidth,
    sh: def.frameHeight,
  });
  const r5 = atlasSourceRect(def, 5);
  assert.deepEqual(r5, {
    sx: def.frameWidth,
    sy: def.frameHeight,
    sw: def.frameWidth,
    sh: def.frameHeight,
  });
  // Clamping seguro fora da faixa
  assert.deepEqual(atlasSourceRect(def, 999), {
    sx: 3 * def.frameWidth,
    sy: 3 * def.frameHeight,
    sw: def.frameWidth,
    sh: def.frameHeight,
  });
});

test("MV3: preferências têm padrão V3, sanitizam valores inválidos e notificam assinantes", () => {
  const seen = [];
  const unsub = subscribeMascotPreferences((p) => seen.push(p));

  const dflt = resetMascotPreferences();
  assert.deepEqual(dflt, DEFAULT_MASCOT_PREFERENCES);
  assert.equal(dflt.style, "v3");
  assert.equal(dflt.araraStyle, "v3");
  assert.equal(dflt.motion, "full");

  const sanitized = sanitizeMascotPreferences({
    style: "invalido",
    araraStyle: "desconhecido",
    motion: 42,
    idleAnimations: "nope",
  });
  assert.deepEqual(sanitized, DEFAULT_MASCOT_PREFERENCES);

  setMascotPreferences({
    style: "classic",
    araraStyle: "pixel",
    motion: "reduced",
  });
  const cur = getMascotPreferences();
  assert.equal(cur.style, "classic");
  assert.equal(cur.araraStyle, "pixel");
  assert.equal(cur.motion, "reduced");
  assert.ok(seen.length >= 2);
  unsub();

  // reloadMascotPreferencesForTests sem localStorage retorna padrão seguro
  assert.equal(reloadMascotPreferencesForTests().style, "v3");
});

test("MV3: cache LRU carrega sob demanda, respeita limite de memória e trata erro sem lançar", async () => {
  const created = [];
  globalThis.Image = class FakeImage {
    set src(value) {
      created.push(value);
      queueMicrotask(() => {
        if (value.includes("error")) this.onerror?.();
        else this.onload?.();
      });
    }
  };

  const cache = new MascotSpriteCache(2);
  assert.equal(cache.size, 0);

  await cache.load("claude");
  await cache.load("codex");
  assert.equal(cache.size, 2);
  assert.ok(cache.estimatedBytes > 0);

  // Toca claude para torná-lo mais recente; carregar hermes deve despejar codex
  cache.getIfReady("claude");
  await cache.load("hermes");
  assert.equal(cache.size, 2);
  assert.ok(cache.getIfReady("claude") !== null);
  assert.ok(cache.getIfReady("hermes") !== null);
  assert.equal(cache.getIfReady("codex"), null);

  // Não duplica carregamento para o mesmo ID
  const before = created.length;
  await cache.load("claude");
  assert.equal(created.length, before);

  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.estimatedBytes, 0);
});

test("MV3: araras suportam V3, pixel art original e sem mascote com fallback seguro", () => {
  for (const bird of Object.keys(MASCOT_FOLDERS)) {
    for (const frame of MASCOT_FRAMES) {
      const idx = mascotV3FrameIndex(bird, frame, 0);
      assert.ok(idx >= 0 && idx < 16, `${bird}.${frame} -> ${idx}`);
    }
  }
  assert.equal(mascotV3BackgroundPosition(0), "0.0000% 0.0000%");
  assert.equal(mascotV3BackgroundPosition(15), "100.0000% 100.0000%");

  const v3Sprite = drawPillMascot("caninde", {
    style: "v3",
    phase: "listening",
  });
  assert.ok(v3Sprite);
  assert.equal(v3Sprite.dataset.araraStyle, "v3");

  // Falha de V3 cai para pixel art automaticamente
  markMascotV3FailedForTests("caninde");
  const fallbackSprite = drawPillMascot("caninde", {
    style: "v3",
    phase: "listening",
  });
  assert.ok(fallbackSprite);
  assert.equal(fallbackSprite.dataset.araraStyle, "pixel");

  // araraStyle = "none" oculta mascote mesmo se espécie estiver definida
  setMascotPreferences({ araraStyle: "none" });
  const ctrl = createMascotController();
  assert.equal(
    ctrl.sync({
      mascot: "azul",
      phase: "listening",
      edge: "bottom",
      visible: true,
    }),
    null,
  );
});

test("MV3: dirty-check e cache de sprite evitam mutações DOM, querySelector e Promise load em ticks sem mudança (60Hz tick + 30Hz updateEnergy)", async (t) => {
  globalThis.Image = class FakeImage {
    set src(_) {
      queueMicrotask(() => this.onload?.());
    }
  };
  await sharedMascotCache.load("caninde");
  assert.ok(sharedMascotCache.getIfReady("caninde"));

  const loadSpy = t.mock.method(sharedMascotCache, "load");

  const runDictationSecond = (phase, bands) => {
    loadSpy.mock.resetCalls();
    const ctrl = createMascotController();
    const sprite = ctrl.sync({
      mascot: "caninde",
      phase,
      edge: "bottom",
      visible: true,
      now: 1000,
    });
    assert.ok(sprite);
    const layer = sprite.querySelector(".pill-mascot-v3");
    assert.ok(layer);

    let datasetWrites = 0;
    let phaseWrites = 0;
    let frameWrites = 0;
    let styleWrites = 0;
    let bgImageWrites = 0;
    let queryCalls = 0;

    const origDataset = sprite.dataset;
    sprite.dataset = new Proxy(origDataset, {
      set(target, prop, value) {
        datasetWrites++;
        if (prop === "phase") phaseWrites++;
        if (prop === "frame") frameWrites++;
        target[prop] = value;
        return true;
      },
      deleteProperty(target, prop) {
        datasetWrites++;
        delete target[prop];
        return true;
      },
    });

    const origStyle = layer.style;
    layer.style = new Proxy(origStyle, {
      set(target, prop, value) {
        styleWrites++;
        if (prop === "backgroundImage") bgImageWrites++;
        target[prop] = value;
        return true;
      },
    });

    const origQuerySelector = sprite.querySelector.bind(sprite);
    sprite.querySelector = (selector) => {
      queryCalls++;
      return origQuerySelector(selector);
    };

    // Re-sync com a mesma fase não deve reescrever dataset.phase
    ctrl.sync({
      mascot: "caninde",
      phase,
      edge: "bottom",
      visible: true,
      now: 1000,
    });
    assert.equal(phaseWrites, 0);

    let unchangedTickMutations = 0;
    for (let i = 0; i < 60; i++) {
      const now = 1000 + Math.round((i + 1) * (1000 / 60));
      const frameBeforeTick = ctrl.currentFrame();
      const writesBeforeTick = datasetWrites + styleWrites;
      ctrl.tick(now);
      if (ctrl.currentFrame() === frameBeforeTick) {
        unchangedTickMutations +=
          datasetWrites + styleWrites - writesBeforeTick;
      }

      if (i % 2 === 0) {
        const frameBeforeEnergy = ctrl.currentFrame();
        const writesBeforeEnergy = datasetWrites + styleWrites;
        ctrl.updateEnergy(bands, now);
        if (ctrl.currentFrame() === frameBeforeEnergy) {
          unchangedTickMutations +=
            datasetWrites + styleWrites - writesBeforeEnergy;
        }
      }
    }

    return {
      frameWrites,
      datasetWrites,
      styleWrites,
      bgImageWrites,
      queryCalls,
      loadCalls: loadSpy.mock.callCount(),
      unchangedTickMutations,
    };
  };

  // 1) listening silencioso: 0 mutações DOM/style, 0 querySelector, 0 load
  const silent = runDictationSecond("listening", [0.01, 0.01, 0.01]);
  assert.equal(silent.frameWrites, 0);
  assert.equal(silent.datasetWrites, 0);
  assert.equal(silent.styleWrites, 0);
  assert.equal(silent.bgImageWrites, 0);
  assert.equal(silent.queryCalls, 0);
  assert.equal(silent.loadCalls, 0);
  assert.equal(silent.unchangedTickMutations, 0);

  // 2) listening falando (~5.9 Hz fala_1/fala_2): <= 10 atualizações, 0 querySelector, 0 backgroundImage, 0 load
  const speaking = runDictationSecond("listening", [0.2, 0.2, 0.2]);
  assert.ok(speaking.frameWrites > 0 && speaking.frameWrites <= 10);
  assert.equal(speaking.bgImageWrites, 0);
  assert.equal(speaking.queryCalls, 0);
  assert.equal(speaking.loadCalls, 0);
  assert.equal(speaking.unchangedTickMutations, 0);

  // 3) thinking voando (10 Hz voo_0..voo_5): <= 10 atualizações, 0 querySelector, 0 backgroundImage, 0 load
  const thinking = runDictationSecond("thinking", [0.01, 0.01, 0.01]);
  assert.ok(thinking.frameWrites > 0 && thinking.frameWrites <= 10);
  assert.equal(thinking.bgImageWrites, 0);
  assert.equal(thinking.queryCalls, 0);
  assert.equal(thinking.loadCalls, 0);
  assert.equal(thinking.unchangedTickMutations, 0);
});

test("MV3: invalidação imediata ao trocar araraStyle, falhar V3/pixel, despejar cache ou reiniciar controlador", async (t) => {
  globalThis.Image = class FakeImage {
    set src(_) {
      queueMicrotask(() => this.onload?.());
    }
  };
  await sharedMascotCache.load("caninde");
  const loadSpy = t.mock.method(sharedMascotCache, "load");

  const ctrl = createMascotController();
  const sprite = ctrl.sync({
    mascot: "caninde",
    phase: "listening",
    edge: "bottom",
    visible: true,
    now: 1000,
  });
  assert.ok(sprite);
  assert.equal(sprite.dataset.araraStyle, "v3");
  assert.equal(loadSpy.mock.callCount(), 0);

  // Troca de araraStyle em tempo de execução invalida tupla imediatamente
  setMascotPreferences({ araraStyle: "pixel" });
  ctrl.tick(1016);
  assert.equal(sprite.dataset.araraStyle, "pixel");
  assert.ok(sprite.querySelector(".pill-mascot-img"));

  // Volta para V3 em tempo de execução
  setMascotPreferences({ araraStyle: "v3" });
  ctrl.tick(1032);
  assert.equal(sprite.dataset.araraStyle, "v3");
  assert.ok(sprite.querySelector(".pill-mascot-v3"));
  assert.equal(loadSpy.mock.callCount(), 0);

  // Despejo do cache faz getIfReady retornar null e re-dispara load na próxima troca de frame
  sharedMascotCache.remove("caninde");
  assert.equal(sharedMascotCache.getIfReady("caninde"), null);
  ctrl.updateEnergy([0.3, 0.3, 0.3], 1050);
  assert.equal(loadSpy.mock.callCount(), 1);
  await new Promise((resolve) => setImmediate(resolve));

  // Falha de V3 invalida tupla e cai para pixel imediatamente no próximo tick
  markMascotV3FailedForTests("caninde");
  ctrl.tick(1066);
  assert.equal(sprite.dataset.araraStyle, "pixel");

  // Falha de pixel invalida tupla e cai para SVG imediatamente no próximo tick
  markMascotFailedForTests("caninde");
  ctrl.tick(1082);
  assert.equal(sprite.dataset.fallback, "svg");
  assert.equal(sprite.find("svg").length, 1);

  // stop() limpa tupla em cache para o próximo sync()
  ctrl.stop();
  resetMascotCacheForTests();
  const restarted = ctrl.sync({
    mascot: "caninde",
    phase: "listening",
    edge: "bottom",
    visible: true,
    now: 2000,
  });
  assert.ok(restarted);
  assert.equal(restarted.dataset.araraStyle, "v3");
});
