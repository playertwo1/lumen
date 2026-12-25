import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";
import { tick as flush } from "./helpers.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";
import { setReducedMotion } from "../src/core/motion.ts";
import {
  resetMascotPreferences,
  setMascotPreferences,
} from "../src/lumen/mascots/index.ts";
import {
  MASCOT_FOLDERS,
  MASCOT_FRAMES,
  bandEnergy,
  createMascotController,
  drawPillMascot,
  mascotFolder,
  mascotFrameUrl,
  preloadMascot,
  resetMascotCacheForTests,
} from "../src/pill/mascot.ts";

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
    if (url.endsWith(".css"))
      return { format: "module", source: "", shortCircuit: true };
    return nextLoad(url, context);
  },
});

const WINDOWS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const IDLE = {
  phase: "idle",
  edge: "bottom",
  key: "right_ctrl",
  noteStartedAt: null,
  announcement: null,
  enabled: false,
  voice: null,
};

const invoke = internals.invoke;
let root;
let loads = 0;

beforeEach(() => {
  resetMascotCacheForTests();
  setReducedMotion(false);
  const dom = installFakeDom();
  root = dom.root();
  root.querySelectorAll = (selector) => root.find(selector);
  document.getElementById = (id) => (id === "pill" ? root : null);
  document.addEventListener = () => {};
  window.addEventListener = () => {};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  document.documentElement = { dataset: {} };
  const createElement = document.createElement;
  document.createElement = (tag) => {
    const element = createElement(tag);
    if (tag === "canvas")
      element.getContext = () => ({
        measureText: (text) => ({ width: text.length * 7 }),
      });
    return element;
  };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  window.innerWidth = 520;
  window.innerHeight = 220;
  calls.length = 0;
});

afterEach(() => {
  setReducedMotion(false);
  resetMascotPreferences();
  delete globalThis.Image;
  mock.timers.reset();
});

async function bootPill(context, state = IDLE, language = "pt-BR") {
  context.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "boot") return { settings: { language } };
    if (cmd === "flow_status") return { platform: "windows" };
    if (cmd === "pill_state") return { ...state };
    return invoke(cmd, args);
  });
  const url = new URL("../src/pill/main.ts", import.meta.url);
  url.searchParams.set("av4", String(++loads));
  await import(url.href);
  await new Promise((resolve) => setImmediate(resolve));
}

// ── AV4.4: Assets, mapping, preload & fallback ────────────────────────────────

test("AV4.4: all 5 species map properly (de_lear -> lear) and all 50 PNG frames exist in windows/public/araras", () => {
  assert.equal(mascotFolder("caninde"), "caninde");
  assert.equal(mascotFolder("azul"), "azul");
  assert.equal(mascotFolder("vermelha"), "vermelha");
  assert.equal(mascotFolder("de_lear"), "lear");
  assert.equal(mascotFolder("maracana"), "maracana");
  assert.equal(mascotFolder("none"), null);

  let count = 0;
  for (const [id, folder] of Object.entries(MASCOT_FOLDERS)) {
    for (const frame of MASCOT_FRAMES) {
      const url = mascotFrameUrl(id, frame);
      assert.equal(url, `/araras/${folder}/${frame}.png`);
      const diskPath = join(
        WINDOWS_DIR,
        "public",
        "araras",
        folder,
        `${frame}.png`,
      );
      assert.ok(existsSync(diskPath), `missing PNG frame: ${diskPath}`);
      count++;
    }
  }
  assert.equal(count, 50);
});

test("AV4.4: preloads only the selected species and falls back cleanly to SVG on image load error", () => {
  const loadedUrls = [];
  globalThis.Image = class FakeImage {
    set src(value) {
      loadedUrls.push(value);
    }
  };

  preloadMascot("de_lear");
  assert.equal(loadedUrls.length, 10);
  assert.ok(loadedUrls.every((u) => u.startsWith("/araras/lear/")));

  // Second call for same species does not duplicate preloads
  preloadMascot("de_lear");
  assert.equal(loadedUrls.length, 10);

  // Error on rendered <img> falls back to inline SVG without throwing
  const sprite = drawPillMascot("de_lear");
  assert.ok(sprite);
  const img = sprite.find("img")[0];
  assert.ok(img);
  assert.equal(img.getAttribute("src"), "/araras/lear/pousada.png");

  img.fire("error");
  assert.equal(sprite.dataset.fallback, "svg");
  assert.equal(sprite.find("svg").length, 1);
  assert.equal(sprite.find("img").length, 0);

  // Subsequent draws for a failed species directly render SVG
  const nextSprite = drawPillMascot("de_lear");
  assert.equal(nextSprite.dataset.fallback, "svg");
  assert.equal(nextSprite.find("svg").length, 1);
});

// ── AV4.4: Energy threshold, blinking, flight & reduced-motion ────────────────

test("AV4.4: mascot respects real mic energy threshold, blinks on silence, flies during thinking, and stays static under reduced motion", () => {
  const controller = createMascotController();
  const sprite = controller.sync({
    mascot: "caninde",
    phase: "listening",
    edge: "bottom",
    visible: true,
    now: 1000,
  });
  assert.ok(sprite);
  assert.equal(controller.currentFrame(), "pousada");

  // Sub-threshold mic noise stays on pousada (no jitter)
  assert.ok(bandEnergy([0.01, 0.02, 0.015]) < 0.04);
  controller.updateEnergy([0.01, 0.02, 0.015], 1100);
  assert.equal(controller.currentFrame(), "pousada");

  // Blink triggers after ~3.4s of silence and closes after 140ms
  controller.tick(4500);
  assert.equal(controller.currentFrame(), "piscar");
  controller.tick(4700);
  assert.equal(controller.currentFrame(), "pousada");

  // Speaking energy opens beak and alternates fala_1/fala_2
  controller.updateEnergy([0.35, 0.42, 0.2], 5000);
  assert.match(controller.currentFrame(), /^fala_[12]$/);
  controller.tick(5180);
  assert.match(controller.currentFrame(), /^fala_[12]$/);

  // Brief dip stays open during hold window (220ms), then closes on sustained silence
  controller.updateEnergy([0.01, 0.01], 5150);
  assert.match(controller.currentFrame(), /^fala_[12]$/);
  controller.tick(5600);
  assert.equal(controller.currentFrame(), "pousada");

  // Thinking phase cycles voo_0..voo_5 every 100ms
  controller.sync({
    mascot: "caninde",
    phase: "thinking",
    edge: "bottom",
    visible: true,
    now: 6000,
  });
  const frames = [];
  for (let i = 0; i < 6; i++) {
    controller.tick(6000 + i * 100);
    frames.push(controller.currentFrame());
  }
  assert.deepEqual(frames, [
    "voo_0",
    "voo_1",
    "voo_2",
    "voo_3",
    "voo_4",
    "voo_5",
  ]);

  // Reduced motion forces static pousada.png across thinking and speech
  controller.setReducedMotion(true);
  assert.equal(controller.currentFrame(), "pousada");
  controller.tick(6300);
  assert.equal(controller.currentFrame(), "pousada");

  controller.stop();
  assert.equal(controller.isActive(), false);
});

test("AV4.4: mascot.css enables pixelated rendering and stops animations on reduced motion", () => {
  const mascotCss = readFileSync(
    new URL("../src/pill/mascot.css", import.meta.url),
    "utf8",
  );
  assert.match(mascotCss, /image-rendering:\s*pixelated/);

  const pillCss = readFileSync(
    new URL("../src/pill/pill.css", import.meta.url),
    "utf8",
  );
  assert.match(pillCss, /160ms ease-out/);
  assert.match(pillCss, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(pillCss, /transition:\s*none/);
});

// ── AV4.1–AV4.3: Single-surface pill transitions, stable nodes, edges & timers ─

test("AV4.1-4.3: unified expanded pill preserves DOM node stability across streaming updates, supports all 4 edges, and cancels timers on hide", async (context) => {
  let nextRafId = 10;
  const cancelledRafs = [];
  globalThis.requestAnimationFrame = () => ++nextRafId;
  globalThis.cancelAnimationFrame = (id) => cancelledRafs.push(id);

  await bootPill(context, { ...IDLE, enabled: true, edge: "bottom" });

  // Listening with mascot + live preview -> expanded layout
  emit("pill-state", {
    ...IDLE,
    enabled: true,
    edge: "bottom",
    phase: "listening",
    mascot: "de_lear",
    livePreview: {
      sessionId: 1,
      seq: 1,
      confirmed: "A reunião",
      provisional: "mudou",
    },
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(root.dataset.pillLayout, "expanded");
  assert.equal(root.dataset.mascot, "de_lear");
  const capsuleNode = root.find(".capsule")[0];
  const decorationNode = root.find(".live-decoration")[0];
  const mascotNode = root.find(".pill-mascot")[0];
  const previewNode = root.find(".live-preview")[0];
  assert.ok(capsuleNode && decorationNode && mascotNode && previewNode);
  assert.equal(
    mascotNode.find("img")[0].getAttribute("src"),
    "/araras/lear/pousada.png",
  );

  // Streaming update keeps exact same DOM nodes (no flicker or sprite recreation)
  emit("pill-state", {
    ...IDLE,
    enabled: true,
    edge: "bottom",
    phase: "listening",
    mascot: "de_lear",
    livePreview: {
      sessionId: 1,
      seq: 2,
      confirmed: "A reunião mudou",
      provisional: "para sexta",
    },
  });
  assert.equal(root.find(".capsule")[0], capsuleNode);
  assert.equal(root.find(".live-decoration")[0], decorationNode);
  assert.equal(root.find(".pill-mascot")[0], mascotNode);
  assert.equal(root.find(".live-preview")[0], previewNode);

  // Stale seq=1 in same session does not regress visible text
  emit("pill-state", {
    ...IDLE,
    enabled: true,
    edge: "bottom",
    phase: "listening",
    mascot: "de_lear",
    livePreview: {
      sessionId: 1,
      seq: 1,
      confirmed: "A reunião",
      provisional: "",
    },
  });
  assert.equal(root.find(".confirmed")[0].textContent, "A reunião mudou");

  // Thinking phase keeps preview & transitions mascot to flight frame
  emit("pill-state", {
    ...IDLE,
    enabled: true,
    edge: "bottom",
    phase: "thinking",
    mascot: "de_lear",
    livePreview: {
      sessionId: 1,
      seq: 3,
      confirmed: "A reunião mudou para sexta",
      provisional: "",
    },
  });
  assert.equal(root.find(".pill-mascot")[0].dataset.frame, "voo_0");
  assert.equal(
    root.find(".live-preview-label")[0].textContent,
    "Transcrevendo",
  );

  // All 4 edges maintain expanded single-surface attributes cleanly
  for (const edge of ["top", "left", "right", "bottom"]) {
    emit("pill-state", {
      ...IDLE,
      enabled: true,
      edge,
      phase: "locked",
      mascot: "de_lear",
      livePreview: {
        sessionId: 1,
        seq: 4,
        confirmed: "A reunião mudou para sexta",
        provisional: "",
      },
    });
    assert.equal(root.dataset.pillLayout, "expanded");
    assert.ok(root.classList.contains(edge));
    assert.ok(root.querySelector("#pill-btn-finish"));
    assert.ok(root.querySelector("#pill-btn-cancel"));
  }

  // Hiding pill cancels active animation frame and resets expanded DOM
  emit("pill-visible", false);
  assert.equal(root.style.display, "none");
  assert.ok(cancelledRafs.length > 0);
  assert.equal(root.find(".pill-mascot").length, 0);
  assert.deepEqual(sent("pill_hot").at(-1), { rects: [] });
});

// ── AV4.5: Hub flowsettings grouping & notices ────────────────────────────────

test("AV4.5: flowsettings groups live preview and mascot under 'Pílula durante a fala' with privacy/hidden-edge notice", async (context) => {
  const { flowSettingsPage } = await import("../src/hub/pages/flowsettings.ts");
  const status = {
    prefs: {
      enabled: true,
      key: "right_ctrl",
      keyCombo: [],
      edge: "hidden",
      pillOffset: 0.5,
      hidePill: false,
      mic: "",
      keepDays: 30,
      cleanup: false,
      cleanupEngine: "claude",
      defaultStyle: "natural",
      summaryEngine: "claude",
      openAtLaunch: true,
      voice: false,
      voiceOutput: "system",
      voiceGender: "female",
      voiceViaChat: false,
      muteOthers: true,
      oneTapHandsFree: false,
      speechModel: "whisper",
      livePreview: false,
      boostQuiet: false,
      pillMascot: "caninde",
      commandButtons: null,
      cancelKey: "Escape",
      keepDictatedCopied: false,
      commandMode: true,
    },
    models: { whisper: { state: "ready" }, whisperMb: 1066 },
    mics: [],
    keys: "ok",
    platform: "windows",
    hasClaudeKey: false,
    autostarted: false,
    userName: null,
    summaryBackends: { claude: null, chatgpt: null, gemini: null, chat: null },
  };
  const page = root;
  const ctx = {
    hero: () => document.createElement("div"),
    status,
    navigate: () => {},
    refresh: async () => status,
    setPrefs: async (change) => change(status.prefs),
  };
  await flowSettingsPage(page, ctx);
  context.after(() => ctx.onLeave?.());
  await flush();

  const headings = page.find("h2").map((h) => h.textContent);
  assert.ok(headings.includes("Pílula durante a fala"));

  const anchor =
    page.querySelector('[data-anchor="flow.pillAppearance"]') ??
    page
      .find(".hub-card")
      .find((c) => c.textContent.includes("Texto ao vivo na pílula"));
  assert.ok(anchor);
  assert.match(anchor.textContent, /Texto ao vivo na pílula/);
  assert.match(anchor.textContent, /Mascote da pílula/);
  assert.match(anchor.textContent, /Escondida/);
  assert.ok(
    page
      .find("select")
      .find((s) => s.getAttribute("aria-label") === "Mascote da pílula"),
  );
  assert.ok(anchor.find(".hub-warn").length >= 1);
});

test("AV4.5: flowsettings renders mascot preview using active araraStyle (v3, pixel, none)", async (context) => {
  const { flowSettingsPage } = await import("../src/hub/pages/flowsettings.ts");
  globalThis.Image = class FakeImage {
    set src(_value) {
      queueMicrotask(() => this.onload?.());
    }
  };

  const renderWithStyle = async (araraStyle) => {
    setMascotPreferences({ araraStyle });
    const dom = installFakeDom();
    const page = dom.root();
    const status = {
      prefs: {
        enabled: true,
        key: "right_ctrl",
        keyCombo: [],
        edge: "bottom",
        pillOffset: 0.5,
        hidePill: false,
        mic: "",
        keepDays: 30,
        cleanup: false,
        cleanupEngine: "claude",
        defaultStyle: "natural",
        summaryEngine: "claude",
        openAtLaunch: true,
        voice: false,
        voiceOutput: "system",
        voiceGender: "female",
        voiceViaChat: false,
        muteOthers: true,
        oneTapHandsFree: false,
        speechModel: "whisper",
        livePreview: false,
        boostQuiet: false,
        pillMascot: "caninde",
        commandButtons: null,
        cancelKey: "Escape",
        keepDictatedCopied: false,
        commandMode: true,
      },
      models: { whisper: { state: "ready" }, whisperMb: 1066 },
      mics: [],
      keys: "ok",
      platform: "windows",
      hasClaudeKey: false,
      autostarted: false,
      userName: null,
      summaryBackends: {
        claude: null,
        chatgpt: null,
        gemini: null,
        chat: null,
      },
    };
    const ctx = {
      hero: () => document.createElement("div"),
      status,
      navigate: () => {},
      refresh: async () => status,
      setPrefs: async (change) => change(status.prefs),
    };
    await flowSettingsPage(page, ctx);
    context.after(() => ctx.onLeave?.());
    await flush();
    return page.find(".mascot-sample")[0];
  };

  const v3Sample = await renderWithStyle("v3");
  assert.ok(v3Sample);
  assert.equal(v3Sample.hidden, false);
  const v3Mascot = v3Sample.find(".pill-mascot")[0];
  assert.ok(v3Mascot);
  assert.equal(v3Mascot.dataset.araraStyle, "v3");

  const pixelSample = await renderWithStyle("pixel");
  assert.ok(pixelSample);
  assert.equal(pixelSample.hidden, false);
  const pixelMascot = pixelSample.find(".pill-mascot")[0];
  assert.ok(pixelMascot);
  assert.equal(pixelMascot.dataset.araraStyle, "pixel");
  assert.equal(pixelMascot.find("img").length, 1);

  const noneSample = await renderWithStyle("none");
  assert.ok(noneSample);
  assert.equal(noneSample.hidden, true);
  assert.equal(noneSample.find(".pill-mascot").length, 0);
});

test("AV4.4: pílula atualiza araraStyle ao vivo (v3 -> pixel -> none -> v3) via evento de preferências", async (context) => {
  globalThis.Image = class FakeImage {
    set src(_value) {
      queueMicrotask(() => this.onload?.());
    }
  };
  const {
    DEFAULT_MASCOT_PREFERENCES,
    MASCOT_PREFERENCES_EVENT,
    resetMascotPreferences,
  } = await import("../src/lumen/mascots/preferences.ts");
  resetMascotPreferences();
  await bootPill(context, {
    ...IDLE,
    enabled: true,
    phase: "listening",
    mascot: "caninde",
  });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  const first = root.querySelector(".pill-mascot");
  assert.ok(first, "arara V3 deve ser renderizada inicialmente");
  assert.equal(first.dataset.araraStyle, "v3");

  emit(MASCOT_PREFERENCES_EVENT, {
    ...DEFAULT_MASCOT_PREFERENCES,
    araraStyle: "pixel",
  });
  const pixelEl = root.querySelector(".pill-mascot");
  assert.ok(pixelEl, "arara pixel deve substituir V3 ao vivo");
  assert.equal(pixelEl.dataset.araraStyle, "pixel");
  assert.notEqual(pixelEl, first);

  emit(MASCOT_PREFERENCES_EVENT, {
    ...DEFAULT_MASCOT_PREFERENCES,
    araraStyle: "none",
  });
  assert.equal(
    root.querySelector(".pill-mascot"),
    null,
    "araraStyle=none deve ocultar o mascote imediatamente",
  );

  emit(MASCOT_PREFERENCES_EVENT, {
    ...DEFAULT_MASCOT_PREFERENCES,
    araraStyle: "v3",
  });
  const backV3 = root.querySelector(".pill-mascot");
  assert.ok(backV3, "voltar para v3 deve recriar a arara imediatamente");
  assert.equal(backV3.dataset.araraStyle, "v3");
  resetMascotPreferences();
});

test("pill keeps data-pill-theme as system and styles light theme via prefers-color-scheme", async (context) => {
  await bootPill(context, { ...IDLE, enabled: true, edge: "bottom" });
  assert.equal(root.dataset.pillTheme, "system");

  emit("pill-state", {
    ...IDLE,
    enabled: true,
    edge: "bottom",
    phase: "listening",
    mascot: "caninde",
  });
  assert.equal(root.dataset.pillTheme, "system");

  const pillCss = readFileSync(
    new URL("../src/pill/pill.css", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(pillCss, /data-pill-theme="light"/);
  assert.match(
    pillCss,
    /@media \(prefers-color-scheme: light\)\s*\{\s*#pill\[data-pill-theme="system"\]\s*\{/,
  );
  assert.match(
    pillCss,
    /@media \(prefers-color-scheme: light\)[\s\S]*#pill\[data-pill-theme="system"\] \.capsule\.open \.bars i/,
  );
  assert.match(pillCss, /width:\s*var\(--pill-expanded-width\)/);
});

test("mascot-only dictation keeps pill width and pill_hot span compact while livePreview expands to 420px", async (context) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const rafQueue = [];
  globalThis.requestAnimationFrame = (cb) => {
    if (cb.name !== "tick") rafQueue.push(cb);
    return rafQueue.length + 1;
  };
  const drainRaf = () => {
    while (rafQueue.length) rafQueue.shift()(16);
  };

  await bootPill(context, { ...IDLE, enabled: true, edge: "bottom" });
  drainRaf();

  // Mascot-only listening: compact 118px capsule + 200px hot span
  emit("pill-state", {
    ...IDLE,
    enabled: true,
    edge: "bottom",
    phase: "listening",
    mascot: "caninde",
    livePreview: null,
  });
  await new Promise((resolve) => setImmediate(resolve));
  drainRaf();
  mock.timers.tick(420);

  assert.equal(root.dataset.pillLayout, "expanded");
  assert.equal(root.style["--pill-expanded-width"], "118px");
  assert.equal(root.find(".capsule")[0].style.width, "118px");
  assert.equal(sent("pill_hot").at(-1).rects[0][2], 200);

  // Mascot-only locked (hands-free): compact 158px capsule + 200px hot span
  emit("pill-state", {
    ...IDLE,
    enabled: true,
    edge: "bottom",
    phase: "locked",
    mascot: "caninde",
    livePreview: null,
  });
  drainRaf();
  mock.timers.tick(420);

  assert.equal(root.style["--pill-expanded-width"], "158px");
  assert.equal(root.find(".capsule")[0].style.width, "158px");
  assert.equal(sent("pill_hot").at(-1).rects[0][2], 200);

  // Active livePreview widens capsule, decoration width variable, and hot span to 420px
  emit("pill-state", {
    ...IDLE,
    enabled: true,
    edge: "bottom",
    phase: "listening",
    mascot: "caninde",
    livePreview: {
      sessionId: 7,
      seq: 1,
      confirmed: "Texto ao vivo",
      provisional: "ativo",
    },
  });
  drainRaf();
  mock.timers.tick(420);

  assert.equal(root.style["--pill-expanded-width"], "420px");
  assert.equal(root.find(".capsule")[0].style.width, "420px");
  assert.equal(sent("pill_hot").at(-1).rects[0][2], 420);
});

test("flowSettingsPage updates pill appearance notice live when switching pill edge without navigating", async (context) => {
  const { flowSettingsPage } = await import("../src/hub/pages/flowsettings.ts");
  const status = {
    prefs: {
      enabled: true,
      key: "right_ctrl",
      keyCombo: [],
      edge: "hidden",
      pillOffset: 0.5,
      hidePill: false,
      mic: "",
      keepDays: 30,
      cleanup: false,
      cleanupEngine: "claude",
      defaultStyle: "natural",
      summaryEngine: "claude",
      openAtLaunch: true,
      voice: false,
      voiceOutput: "system",
      voiceGender: "female",
      voiceViaChat: false,
      muteOthers: true,
      oneTapHandsFree: false,
      speechModel: "whisper",
      livePreview: false,
      boostQuiet: false,
      pillMascot: "caninde",
      commandButtons: null,
      cancelKey: "Escape",
      keepDictatedCopied: false,
      commandMode: true,
    },
    models: { whisper: { state: "ready" }, whisperMb: 1066 },
    mics: [],
    keys: "ok",
    platform: "windows",
    hasClaudeKey: false,
    autostarted: false,
    userName: null,
    summaryBackends: { claude: null, chatgpt: null, gemini: null, chat: null },
  };
  let navigateCalls = 0;
  const page = root;
  const ctx = {
    hero: () => document.createElement("div"),
    status,
    navigate: () => {
      navigateCalls++;
    },
    refresh: async () => status,
    setPrefs: async (change) => change(status.prefs),
  };
  await flowSettingsPage(page, ctx);
  context.after(() => ctx.onLeave?.());
  await flush();

  const appearanceCard = page.querySelector(
    '[data-anchor="flow.pillAppearance"]',
  );
  assert.ok(appearanceCard);
  const initialWarn = appearanceCard.find(".hub-warn")[0];
  assert.ok(initialWarn, "expected hub-warn notice when edge starts as hidden");
  assert.match(initialWarn.textContent, /borda Escondida/);

  const buttons = page.find("button");
  const bottomBtn = buttons.find(
    (b) => b.textContent === "Embaixo" || b.textContent === "Bottom",
  );
  const hiddenBtn = buttons.find(
    (b) => b.textContent === "Escondida" || b.textContent === "Hidden",
  );
  assert.ok(bottomBtn && hiddenBtn, "expected segmented edge buttons");

  bottomBtn.fire("click");
  assert.equal(status.prefs.edge, "bottom");
  assert.equal(navigateCalls, 0);
  assert.equal(initialWarn.className, "hub-note");
  assert.match(
    initialWarn.textContent,
    /Privacidade: a prévia ao vivo roda localmente/,
  );

  hiddenBtn.fire("click");
  assert.equal(status.prefs.edge, "hidden");
  assert.equal(navigateCalls, 0);
  assert.equal(initialWarn.className, "hub-warn");
  assert.match(initialWarn.textContent, /borda Escondida/);
});
