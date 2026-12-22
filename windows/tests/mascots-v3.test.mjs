import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ALL_MASCOT_IDS,
  AGENT_MASCOT_IDS,
  ARARA_MASCOT_IDS,
  MASCOT_PREFERENCES_EVENT,
  MASCOT_PREFERENCES_STORAGE_KEY,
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
import { personagensPage } from "../src/hub/pages/personagens.ts";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals, resetCalls, sent } from "./tauri.mjs";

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
      const v3FrameBeforeTick = sprite.dataset.v3Frame;
      const writesBeforeTick = datasetWrites + styleWrites;
      ctrl.tick(now);
      if (
        ctrl.currentFrame() === frameBeforeTick &&
        sprite.dataset.v3Frame === v3FrameBeforeTick
      ) {
        unchangedTickMutations +=
          datasetWrites + styleWrites - writesBeforeTick;
      }

      if (i % 2 === 0) {
        const frameBeforeEnergy = ctrl.currentFrame();
        const v3FrameBeforeEnergy = sprite.dataset.v3Frame;
        const writesBeforeEnergy = datasetWrites + styleWrites;
        ctrl.updateEnergy(bands, now);
        if (
          ctrl.currentFrame() === frameBeforeEnergy &&
          sprite.dataset.v3Frame === v3FrameBeforeEnergy
        ) {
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

  // 2) listening falando (fala_1/fala_2 + clip V3 speak_soft/speak_loud): <= 20 atualizações (vs 90 chamadas), 0 querySelector, 0 backgroundImage, 0 load
  const speaking = runDictationSecond("listening", [0.2, 0.2, 0.2]);
  assert.ok(speaking.frameWrites > 0 && speaking.frameWrites <= 20);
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

test("MV3: sincronização entre janelas via storage e evento Tauri deduplica payloads iguais", () => {
  const winListeners = new Map();
  const prevAdd = window.addEventListener;
  const prevLocalStorage = globalThis.localStorage;
  const storageMap = new Map();
  globalThis.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
    clear: () => storageMap.clear(),
  };
  window.addEventListener = (type, fn) => {
    winListeners.set(type, [...(winListeners.get(type) ?? []), fn]);
  };

  try {
    reloadMascotPreferencesForTests();
    resetCalls();
    const seen = [];
    const unsub = subscribeMascotPreferences((p) => seen.push(p));

    const fireStorage = (event) => {
      for (const fn of winListeners.get("storage") ?? []) fn(event);
    };

    // Chave irrelevante não dispara notificação
    fireStorage({ key: "outra.chave", newValue: "{}" });
    assert.equal(seen.length, 0);

    // Evento storage atualiza cache e notifica uma vez
    const updated = {
      ...DEFAULT_MASCOT_PREFERENCES,
      style: "classic",
      mouseReactions: false,
    };
    fireStorage({
      key: MASCOT_PREFERENCES_STORAGE_KEY,
      newValue: JSON.stringify(updated),
    });
    assert.equal(seen.length, 1);
    assert.equal(getMascotPreferences().style, "classic");
    assert.equal(getMascotPreferences().mouseReactions, false);

    // Entrega duplicada pelo evento Tauri com o mesmo payload sanitizado é suprimida
    emit(MASCOT_PREFERENCES_EVENT, {
      ...updated,
      extraIgnoredField: "dup",
    });
    assert.equal(seen.length, 1);

    // Novo payload pelo evento Tauri atualiza cache e notifica uma vez
    const viaTauri = {
      ...DEFAULT_MASCOT_PREFERENCES,
      araraStyle: "pixel",
      motion: "subtle",
      idleAnimations: false,
      completionReactions: false,
    };
    emit(MASCOT_PREFERENCES_EVENT, viaTauri);
    assert.equal(seen.length, 2);
    assert.equal(getMascotPreferences().araraStyle, "pixel");
    assert.equal(getMascotPreferences().motion, "subtle");

    // Evento storage subsequente com o mesmo payload é suprimido
    fireStorage({
      key: MASCOT_PREFERENCES_STORAGE_KEY,
      newValue: JSON.stringify(viaTauri),
    });
    assert.equal(seen.length, 2);

    // Remoção da chave volta para o padrão e notifica
    fireStorage({
      key: MASCOT_PREFERENCES_STORAGE_KEY,
      newValue: null,
    });
    assert.equal(seen.length, 3);
    assert.deepEqual(getMascotPreferences(), DEFAULT_MASCOT_PREFERENCES);

    // setMascotPreferences transmite evento Tauri para as demais janelas
    setMascotPreferences({ mouseReactions: false });
    const emitted = sent("plugin:event|emit").filter(
      (a) => a?.event === MASCOT_PREFERENCES_EVENT,
    );
    assert.ok(emitted.length >= 1);
    assert.equal(emitted.at(-1).payload.mouseReactions, false);

    unsub();
  } finally {
    window.addEventListener = prevAdd;
    if (prevLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLocalStorage;
  }
});

test("MV3: alternar araraStyle ao vivo entre v3, pixel e none reconstrói ou oculta o elemento", () => {
  resetMascotPreferences();
  const ctrl = createMascotController();

  const elV3 = ctrl.sync({
    mascot: "caninde",
    phase: "listening",
    edge: "bottom",
    visible: true,
    now: 1000,
  });
  assert.ok(elV3);
  assert.equal(elV3.dataset.araraStyle, "v3");
  assert.ok(elV3.querySelector(".pill-mascot-v3"));

  setMascotPreferences({ araraStyle: "pixel" });
  const elPixel = ctrl.sync({
    mascot: "caninde",
    phase: "listening",
    edge: "bottom",
    visible: true,
    existing: elV3,
    now: 1100,
  });
  assert.ok(elPixel);
  assert.notEqual(elPixel, elV3);
  assert.equal(elPixel.dataset.araraStyle, "pixel");
  assert.ok(elPixel.querySelector(".pill-mascot-img"));

  setMascotPreferences({ araraStyle: "none" });
  const elNone = ctrl.sync({
    mascot: "caninde",
    phase: "listening",
    edge: "bottom",
    visible: true,
    existing: elPixel,
    now: 1200,
  });
  assert.equal(elNone, null);
  assert.equal(ctrl.isActive(), false);

  setMascotPreferences({ araraStyle: "v3" });
  const elBack = ctrl.sync({
    mascot: "caninde",
    phase: "listening",
    edge: "bottom",
    visible: true,
    existing: null,
    now: 1300,
  });
  assert.ok(elBack);
  assert.equal(elBack.dataset.araraStyle, "v3");
  ctrl.stop();
});

test("MV3: página Personagens sincroniza controles em mudanças externas e encerra assinatura ao desconectar", () => {
  resetMascotPreferences();
  const dom = installFakeDom();
  const container = dom.root();
  document.head = dom.root();
  document.getElementById = () => null;
  globalThis.requestAnimationFrame = () => 1;

  try {
    personagensPage(container, {
      hero: () => document.createElement("div"),
    });

    const styleSelect = container.querySelector("#mv3-style");
    const araraSelect = container.querySelector("#mv3-arara-style");
    const motionSelect = container.querySelector("#mv3-motion");
    const idleInput = container.querySelector("#mv3-idle");
    const doneInput = container.querySelector("#mv3-done");
    const mouseInput = container.querySelector("#mv3-mouse");
    const note = container.querySelector(".hub-note");

    assert.equal(styleSelect.value, "v3");
    assert.equal(mouseInput.checked, true);

    emit(MASCOT_PREFERENCES_EVENT, {
      style: "classic",
      araraStyle: "none",
      motion: "static",
      idleAnimations: false,
      completionReactions: false,
      mouseReactions: false,
    });

    assert.equal(styleSelect.value, "classic");
    assert.equal(araraSelect.value, "none");
    assert.equal(motionSelect.value, "static");
    assert.equal(idleInput.checked, false);
    assert.equal(doneInput.checked, false);
    assert.equal(mouseInput.checked, false);
    assert.match(note.textContent, /Clássico Original/);
    assert.match(note.textContent, /Sem mascote/);

    // Desconectar a página cancela a assinatura no próximo evento
    container.replaceChildren();
    emit(MASCOT_PREFERENCES_EVENT, DEFAULT_MASCOT_PREFERENCES);
    assert.equal(styleSelect.value, "classic");
  } finally {
    container.replaceChildren();
  }
});

function makeFakeCanvasCtx(onClear = () => {}) {
  const grad = { addColorStop() {} };
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "clearRect") return onClear;
        if (
          prop === "createLinearGradient" ||
          prop === "createRadialGradient"
        ) {
          return () => grad;
        }
        if (prop === "measureText") return () => ({ width: 10 });
        return () => {};
      },
    },
  );
}

test("MV3: mouseReactions bloqueia e restaura olhar e clique-tapa no Hub (liveMochi)", async () => {
  resetMascotPreferences();
  const prevAdd = window.addEventListener;
  const prevDocAdd = document.addEventListener;
  const prevInnerW = window.innerWidth;
  const prevInnerH = window.innerHeight;
  const winListeners = new Map();
  window.addEventListener = (type, fn) => {
    winListeners.set(type, [...(winListeners.get(type) ?? []), fn]);
  };
  document.addEventListener = () => {};
  window.innerWidth = 800;
  window.innerHeight = 600;
  let rafCallback = null;
  globalThis.requestAnimationFrame = (fn) => {
    rafCallback = fn;
    return 1;
  };
  const prevHidden = Object.getOwnPropertyDescriptor(document, "hidden");
  document.hidden = false;
  document.visibilityState = "visible";
  let canvas = null;

  try {
    const { liveMochi } = await import("../src/hub/hero.ts");
    canvas = document.createElement("canvas");
    canvas.isConnected = true;
    canvas.clientWidth = 100;
    canvas.clientHeight = 100;
    canvas.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 100,
      height: 100,
      right: 100,
      bottom: 100,
    });
    const ctx = makeFakeCanvasCtx();
    canvas.getContext = () => ctx;

    const engine = liveMochi(canvas);
    let slaps = 0;
    engine.slap = () => {
      slaps++;
    };

    // Desativado: clique não bate e ponteiro não move olhar
    setMascotPreferences({ mouseReactions: false });
    canvas.fire("click");
    assert.equal(slaps, 0);
    for (const fn of winListeners.get("pointermove") ?? []) {
      fn({ clientX: 250, clientY: 200 });
    }
    if (rafCallback) rafCallback(performance.now() + 100);
    assert.equal(engine.lookX, 0);
    assert.equal(engine.lookY, 0);

    // Reativado: clique bate e ponteiro volta a mover olhar
    setMascotPreferences({ mouseReactions: true });
    canvas.fire("click");
    assert.equal(slaps, 1);
    if (rafCallback) rafCallback(performance.now() + 200);
    assert.ok(engine.lookX > 0);
  } finally {
    if (canvas) {
      canvas.isConnected = false;
      if (rafCallback) rafCallback(performance.now() + 400);
    }
    window.addEventListener = prevAdd;
    document.addEventListener = prevDocAdd;
    window.innerWidth = prevInnerW;
    window.innerHeight = prevInnerH;
    delete document.visibilityState;
    if (prevHidden) Object.defineProperty(document, "hidden", prevHidden);
    else delete document.hidden;
  }
});

test("MV3: DesktopMochi redesenha ao vivo em mudança de preferências e respeita mouseReactions", async () => {
  resetMascotPreferences();
  const prevDocAdd = document.addEventListener;
  const prevWinAdd = window.addEventListener;
  const docListeners = new Map();
  document.addEventListener = (type, fn) => {
    docListeners.set(type, [...(docListeners.get(type) ?? []), fn]);
  };
  document.removeEventListener = () => {};
  window.addEventListener = () => {};
  window.removeEventListener = () => {};
  document.documentElement = { setPointerCapture() {} };
  const prevInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "boot") return { settings: { language: "pt-BR" } };
    if (cmd === "desktop_info") return { mode: "poll", onDesktop: true };
    return prevInvoke(cmd, args);
  };

  let visibleStarted = false;
  try {
    const { DesktopMochi } = await import("../src/desktop/main.ts");
    let clearCalls = 0;
    const ctx = makeFakeCanvasCtx(() => {
      clearCalls++;
    });
    const canvas = document.createElement("canvas");
    canvas.getContext = () => ctx;

    setReducedMotion(true);
    const desktop = new DesktopMochi(canvas);
    await desktop.start();
    emit("desktop-visible", true);
    visibleStarted = true;

    const drawsBefore = clearCalls;
    emit(MASCOT_PREFERENCES_EVENT, {
      ...DEFAULT_MASCOT_PREFERENCES,
      style: "classic",
    });
    assert.ok(
      clearCalls > drawsBefore,
      "DesktopMochi deve redesenhar imediatamente em reduced-motion ao receber preferências",
    );

    // Com mouseReactions desativado, o olhar fica centralizado mesmo com cursor distante
    setReducedMotion(false);
    setMascotPreferences({ mouseReactions: false });
    emit("desktop-cursor", { x: 400, y: 300 });
    emit(MASCOT_PREFERENCES_EVENT, {
      ...DEFAULT_MASCOT_PREFERENCES,
      style: "v3",
      mouseReactions: false,
    });
    assert.equal(desktop.engine.lookX, 0);
    assert.equal(desktop.engine.lookY, 0);

    // Reativando mouseReactions, o olhar volta a acompanhar o cursor
    setMascotPreferences({ mouseReactions: true });
    assert.notEqual(desktop.engine.lookX, 0);

    // Clique pelo botão acessível (teclado) continua funcionando mesmo com mouseReactions = false
    setMascotPreferences({ mouseReactions: false });
    let slaps = 0;
    desktop.engine.slap = () => {
      slaps++;
    };
    const btn = document.body.querySelector("#desktop-companion-btn");
    btn.fire("click");
    assert.equal(slaps, 1);
  } finally {
    if (visibleStarted) emit("desktop-visible", false);
    internals.invoke = prevInvoke;
    document.addEventListener = prevDocAdd;
    window.addEventListener = prevWinAdd;
    setReducedMotion(false);
  }
});
