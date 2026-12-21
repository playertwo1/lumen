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
  subscribeMascotPreferences,
} from "../src/lumen/mascots/index.ts";
import {
  MASCOT_FOLDERS,
  MASCOT_FRAMES,
  createMascotController,
  drawPillMascot,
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

test("MV3: fala V3 avança dataset.v3Frame ao longo dos timestamps em vez de travar no quadro 0", () => {
  globalThis.Image = class FakeImage {
    set src(_value) {
      queueMicrotask(() => this.onload?.());
    }
  };
  setMascotPreferences({ araraStyle: "v3", motion: "full" });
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

  // Fala suave (speak_soft) e fala forte (speak_loud) devem avançar quadros com o tempo
  ctrl.updateEnergy([0.16, 0.14, 0.15], 1000);
  const softFrames = new Set([sprite.dataset.v3Frame]);
  for (const ts of [1110, 1220, 1330]) {
    ctrl.tick(ts);
    softFrames.add(sprite.dataset.v3Frame);
  }
  assert.ok(
    softFrames.size >= 2,
    `speak_soft deveria variar quadros V3, obteve: ${[...softFrames].join(", ")}`,
  );

  ctrl.updateEnergy([0.45, 0.5, 0.4], 2000);
  const loudFrames = new Set([sprite.dataset.v3Frame]);
  for (const ts of [2095, 2190, 2285]) {
    ctrl.tick(ts);
    loudFrames.add(sprite.dataset.v3Frame);
  }
  assert.ok(
    loudFrames.size >= 2,
    `speak_loud deveria variar quadros V3, obteve: ${[...loudFrames].join(", ")}`,
  );
});

test("MV3: motion 'static' e 'reduced' mantêm a arara em pousada na Pílula e em drawPillMascot", () => {
  globalThis.Image = class FakeImage {
    set src(_value) {
      queueMicrotask(() => this.onload?.());
    }
  };

  for (const motion of ["static", "reduced"]) {
    setMascotPreferences({ araraStyle: "v3", motion });
    const thinkingSprite = drawPillMascot("caninde", {
      phase: "thinking",
      style: "v3",
    });
    assert.ok(thinkingSprite);
    assert.equal(thinkingSprite.dataset.frame, "pousada");

    const ctrl = createMascotController();
    const sprite = ctrl.sync({
      mascot: "caninde",
      phase: "listening",
      edge: "bottom",
      visible: true,
      now: 1000,
    });
    assert.ok(sprite);
    assert.equal(ctrl.currentFrame(), "pousada");

    // Energia de fala não anima quando movimento é static ou reduced
    ctrl.updateEnergy([0.5, 0.6, 0.45], 1200);
    assert.equal(ctrl.currentFrame(), "pousada");
    assert.equal(sprite.dataset.frame, "pousada");

    // Fase thinking também permanece em pousada
    ctrl.sync({
      mascot: "caninde",
      phase: "thinking",
      edge: "bottom",
      visible: true,
      now: 2000,
    });
    ctrl.tick(2300);
    assert.equal(ctrl.currentFrame(), "pousada");
    assert.equal(sprite.dataset.frame, "pousada");
    ctrl.stop();
  }
});

test("MV3: pill.css e mascot.css preservam caixas quadradas 1:1 para araras V3 sem alterar pixel art", () => {
  const pillCss = readFileSync(
    new URL("../src/pill/pill.css", import.meta.url),
    "utf8",
  );
  const mascotCss = readFileSync(
    new URL("../src/pill/mascot.css", import.meta.url),
    "utf8",
  );

  assert.match(
    mascotCss,
    /\.pill-mascot-v3\s*\{[^}]*aspect-ratio:\s*1\s*\/\s*1/s,
  );
  assert.match(
    pillCss,
    /\.live-decoration\s+\.pill-mascot\[data-arara-style="v3"\]\s*\{\s*width:\s*38px;\s*height:\s*38px;\s*\}/s,
  );
  assert.match(
    pillCss,
    /#pill\[data-pill-layout="expanded"\]\s+\.pill-mascot\[data-arara-style="v3"\]\s*\{\s*width:\s*72px;\s*height:\s*72px;\s*\}/s,
  );
  assert.match(
    pillCss,
    /@media\s*\(max-width:\s*380px\)\s*\{[\s\S]*#pill\[data-pill-layout="expanded"\]\s+\.pill-mascot\[data-arara-style="v3"\]\s*\{\s*width:\s*52px;\s*height:\s*52px;\s*\}/s,
  );
});
