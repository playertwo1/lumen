import { reducedMotion } from "../core/motion";
import {
  getMascotDefinition,
  getMascotPreferences,
  isMascotStaticMotion,
  resolveClipFrame,
  sharedMascotCache,
} from "../lumen/mascots/index";

// Official Arara-voice MIT pixel-art frames (/araras/<folder>/<frame>.png)
// with inline SVG fallback if any frame fails to load.
export const pillMascots = [
  ["none", "Sem mascote"],
  ["caninde", "Canindé"],
  ["azul", "Azul"],
  ["vermelha", "Vermelha"],
  ["de_lear", "De-lear"],
  ["maracana", "Maracanã"],
] as const;

export type PillMascot = (typeof pillMascots)[number][0];
export type Bird = Exclude<PillMascot, "none">;

export const MASCOT_FOLDERS: Record<Bird, string> = {
  caninde: "caninde",
  azul: "azul",
  vermelha: "vermelha",
  de_lear: "lear",
  maracana: "maracana",
};

export const MASCOT_FRAMES = [
  "pousada",
  "piscar",
  "fala_1",
  "fala_2",
  "voo_0",
  "voo_1",
  "voo_2",
  "voo_3",
  "voo_4",
  "voo_5",
] as const;

export type MascotFrame = (typeof MASCOT_FRAMES)[number];

type Plumage = {
  head: string;
  wing: string;
  belly: string;
  crest: string;
  face: string;
  accent: string;
};

const plumage: Record<Bird, Plumage> = {
  caninde: {
    head: "#1fa9ec",
    wing: "#3bc9ff",
    belly: "#ffca4c",
    crest: "#52bf59",
    face: "#fef3dc",
    accent: "#3bc9ff",
  },
  azul: {
    head: "#436bfa",
    wing: "#648fff",
    belly: "#243fb3",
    crest: "#759cfe",
    face: "#ffd73f",
    accent: "#648fff",
  },
  vermelha: {
    head: "#ea433d",
    wing: "#ff9c3b",
    belly: "#f4504d",
    crest: "#fd7060",
    face: "#ffe7cd",
    accent: "#ff9c3b",
  },
  de_lear: {
    head: "#435ec9",
    wing: "#485bfa",
    belly: "#6479ce",
    crest: "#8493e7",
    face: "#eebe38",
    accent: "#8493e7",
  },
  maracana: {
    head: "#37a75b",
    wing: "#73d56c",
    belly: "#579d49",
    crest: "#3eabd3",
    face: "#f1e7bd",
    accent: "#73d56c",
  },
};

export function knownPillMascot(value: unknown): PillMascot {
  return pillMascots.find(([id]) => id === value)?.[0] ?? "none";
}

export function mascotFolder(value: unknown): string | null {
  const name = knownPillMascot(value);
  return name === "none" ? null : MASCOT_FOLDERS[name];
}

export function mascotFrameUrl(bird: Bird, frame: MascotFrame): string {
  return `/araras/${MASCOT_FOLDERS[bird]}/${frame}.png`;
}

/** Calcula a posição CSS (4x4) de um quadro dentro do atlas WebP V3. */
export function mascotV3BackgroundPosition(frameIndex: number): string {
  const safe = Math.max(0, Math.min(15, Math.floor(frameIndex)));
  const col = safe % 4;
  const row = Math.floor(safe / 4);
  const pct = (idx: number) => `${((idx / 3) * 100).toFixed(4)}%`;
  return `${pct(col)} ${pct(row)}`;
}

/** Mapeia um frame semântico de voz (pousada/piscar/fala/voo) para o índice V3 da arara. */
export function mascotV3FrameIndex(
  bird: Bird,
  frame: MascotFrame,
  nowMs = 0,
): number {
  const def = getMascotDefinition(bird);
  if (frame === "pousada") return def.idleFrame;
  if (frame === "piscar") {
    return def.clips.blink?.frames[1] ?? def.idleFrame;
  }
  if (frame === "fala_1") {
    const clip = def.clips.speak_soft;
    return clip ? resolveClipFrame(clip, nowMs).frameIndex : def.idleFrame;
  }
  if (frame === "fala_2") {
    const clip = def.clips.speak_loud;
    return clip ? resolveClipFrame(clip, nowMs).frameIndex : def.idleFrame;
  }
  const flightStep = Number.parseInt(frame.slice(4), 10) || 0;
  const flight = def.clips.flight;
  if (!flight || flight.frames.length === 0) return def.idleFrame;
  return flight.frames[flightStep % flight.frames.length];
}

const failedV3Birds = new Set<Bird>();

export function markMascotV3FailedForTests(bird: Bird): void {
  failedV3Birds.add(bird);
}

export function mascotAccentColor(value: unknown): string | null {
  const name = knownPillMascot(value);
  return name === "none" ? null : plumage[name].accent;
}

const preloadedBirds = new Set<Bird>();
const failedBirds = new Set<Bird>();

export function resetMascotCacheForTests(): void {
  preloadedBirds.clear();
  failedBirds.clear();
  failedV3Birds.clear();
}

export function markMascotFailedForTests(bird: Bird): void {
  failedBirds.add(bird);
}

/** Preloads only the selected species' 10 PNG frames on demand. */
export function preloadMascot(value: unknown): void {
  const bird = knownPillMascot(value);
  if (bird === "none" || preloadedBirds.has(bird) || failedBirds.has(bird)) {
    return;
  }
  preloadedBirds.add(bird);
  if (typeof Image !== "function") return;
  for (const frame of MASCOT_FRAMES) {
    const img = new Image();
    img.onerror = () => {
      failedBirds.add(bird);
    };
    img.src = mascotFrameUrl(bird, frame);
  }
}

const NS = "http://www.w3.org/2000/svg";

export function createMascotSvg(name: Bird): SVGSVGElement {
  const c = plumage[name];
  const svg = document.createElementNS(NS, "svg") as unknown as SVGSVGElement;
  svg.setAttribute("viewBox", "0 0 18 18");
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("focusable", "false");
  const shape = (d: string, fill: string, moving = false) => {
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", fill);
    if (moving) path.setAttribute("class", "pill-mascot-wing");
    svg.append(path);
  };
  shape("M5 3h7v1h2v2h2v4h-2v2h-1v2h-1v3H8v-2H5v-2H4v-2H3V6h1V4h1z", "#141922");
  shape("M6 4h6v1h2v5h-2v3h-2v3H9v-2H6v-2H5V6h1z", c.head);
  shape("M8 9h4v3h-1v2H8z", c.belly);
  shape("M6 4h5v1H6z", c.crest);
  shape("M10 5h3v4h-3z", c.face);
  shape("M11 6h1v1h-1zM13 7h2v2h-1v1h-1z", "#1d2432");
  shape("M5 8h4v2H8v2H6v1H5z", c.wing, true);
  shape("M7 14h2v1H7zM11 13h2v1h-2z", "#e8ad57");
  return svg;
}

type SpriteNodeCache = {
  v3Layer?: HTMLElement;
  atlasUrl?: string;
  pixelImg?: HTMLImageElement;
};

const spriteNodeCache = new WeakMap<HTMLElement, SpriteNodeCache>();

function getSpriteCache(sprite: HTMLElement): SpriteNodeCache {
  let entry = spriteNodeCache.get(sprite);
  if (!entry) {
    entry = {};
    spriteNodeCache.set(sprite, entry);
  }
  return entry;
}

function setSpriteVisual(
  sprite: HTMLElement,
  name: Bird,
  frame: MascotFrame,
  styleOverride?: "v3" | "pixel",
  nowMs = 0,
): void {
  const kind = frame.startsWith("voo_") ? "flight" : "perch";
  sprite.dataset.mascot = name;
  sprite.dataset.frame = frame;
  sprite.dataset.frameKind = kind;
  const cache = getSpriteCache(sprite);

  const useV3 = styleOverride === "v3" && !failedV3Birds.has(name);
  if (useV3) {
    const def = getMascotDefinition(name);
    if (!sharedMascotCache.getIfReady(name)) {
      void sharedMascotCache.load(name).then((res) => {
        if (!res) {
          failedV3Birds.add(name);
          if (
            sprite.dataset.mascot === name &&
            sprite.dataset.araraStyle === "v3"
          ) {
            setSpriteVisual(sprite, name, frame, "pixel", nowMs);
          }
        }
      });
    }
    const frameIdx = mascotV3FrameIndex(name, frame, nowMs);
    sprite.dataset.araraStyle = "v3";
    sprite.dataset.v3Frame = String(frameIdx);
    delete sprite.dataset.fallback;
    let layer =
      cache.v3Layer && cache.v3Layer.parentNode === sprite
        ? cache.v3Layer
        : null;
    if (!layer) {
      layer = sprite.querySelector<HTMLElement>(".pill-mascot-v3");
      if (!layer) {
        layer = document.createElement("span");
        layer.className = "pill-mascot-v3";
        layer.setAttribute("aria-hidden", "true");
        sprite.replaceChildren(layer);
      }
      cache.v3Layer = layer;
      cache.atlasUrl = undefined;
    }
    cache.pixelImg = undefined;
    if (cache.atlasUrl !== def.atlasUrl) {
      layer.style.backgroundImage = `url("${def.atlasUrl}")`;
      cache.atlasUrl = def.atlasUrl;
    }
    layer.style.backgroundPosition = mascotV3BackgroundPosition(frameIdx);
    return;
  }

  sprite.dataset.araraStyle = "pixel";
  if (failedBirds.has(name)) {
    if (sprite.dataset.fallback !== "svg") {
      sprite.dataset.fallback = "svg";
      sprite.replaceChildren(createMascotSvg(name));
      cache.v3Layer = undefined;
      cache.atlasUrl = undefined;
      cache.pixelImg = undefined;
    }
    return;
  }

  delete sprite.dataset.fallback;
  const url = mascotFrameUrl(name, frame);
  let img =
    cache.pixelImg && cache.pixelImg.parentNode === sprite
      ? cache.pixelImg
      : null;
  if (!img) {
    img = sprite.querySelector<HTMLImageElement>(".pill-mascot-img");
    if (!img) {
      img = document.createElement("img");
      img.className = "pill-mascot-img";
      img.setAttribute("alt", "");
      img.setAttribute("decoding", "async");
      img.addEventListener("error", () => {
        failedBirds.add(name);
        if (sprite.dataset.mascot === name) {
          sprite.dataset.fallback = "svg";
          sprite.replaceChildren(createMascotSvg(name));
          cache.v3Layer = undefined;
          cache.atlasUrl = undefined;
          cache.pixelImg = undefined;
        }
      });
      sprite.replaceChildren(img);
    }
    cache.pixelImg = img;
  }
  cache.v3Layer = undefined;
  cache.atlasUrl = undefined;
  img.dataset.frameKind = kind;
  if (img.getAttribute("src") !== url) {
    img.setAttribute("src", url);
    img.src = url;
  }
}

function isMotionReduced(osReduced = reducedMotion()): boolean {
  if (osReduced || isMascotStaticMotion()) return true;
  return getMascotPreferences().motion === "reduced";
}

export function drawPillMascot(
  value: unknown,
  opts: { frame?: MascotFrame; phase?: string; style?: "v3" | "pixel" } = {},
): HTMLElement | null {
  const name = knownPillMascot(value);
  if (name === "none") return null;
  const style = opts.style ?? "pixel";
  if (style === "pixel") preloadMascot(name);
  const frame: MascotFrame =
    opts.frame ??
    (opts.phase === "thinking" && !isMotionReduced() ? "voo_0" : "pousada");
  const sprite = document.createElement("span");
  sprite.className = "pill-mascot";
  sprite.setAttribute("aria-hidden", "true");
  if (opts.phase) sprite.dataset.phase = opts.phase;
  setSpriteVisual(sprite, name, frame, style);
  return sprite;
}

export function listeningMascot(
  value: unknown,
  phase: string,
  edge: string,
): HTMLElement | null {
  if (
    edge === "hidden" ||
    (phase !== "listening" && phase !== "locked" && phase !== "thinking")
  ) {
    return null;
  }
  return drawPillMascot(value, { phase });
}

// ── Energy-driven frame state machine (AV4.4) ────────────────────────────────

export const MASCOT_ENERGY_ON = 0.08;
export const MASCOT_ENERGY_OFF = 0.04;
export const MASCOT_ENERGY_LOUD = 0.28;
export const MASCOT_SPEAK_HOLD_MS = 220;
export const MASCOT_SPEAK_FRAME_MS = 170;
export const MASCOT_BLINK_INTERVAL_MS = 3400;
export const MASCOT_BLINK_DURATION_MS = 140;
export const MASCOT_FLIGHT_FRAME_MS = 100;

export function bandEnergy(bands: readonly number[]): number {
  if (!bands.length) return 0;
  let peak = 0;
  let sumSq = 0;
  for (const v of bands) {
    const clamped = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
    if (clamped > peak) peak = clamped;
    sumSq += clamped * clamped;
  }
  const rms = Math.sqrt(sumSq / bands.length);
  return Math.max(peak * 0.7, rms);
}

export interface MascotSyncOptions {
  mascot: unknown;
  phase: string;
  edge: string;
  visible: boolean;
  existing?: HTMLElement | null;
  now?: number;
}

export interface MascotController {
  sync(opts: MascotSyncOptions): HTMLElement | null;
  updateEnergy(bands: readonly number[], now?: number): MascotFrame | null;
  tick(now: number): MascotFrame | null;
  setReducedMotion(reduced: boolean): void;
  stop(): void;
  currentFrame(): MascotFrame;
  isActive(): boolean;
}

export function createMascotController(): MascotController {
  let active = false;
  let bird: Bird | null = null;
  let phase = "idle";
  let style: "v3" | "pixel" | null = null;
  let el: HTMLElement | null = null;
  let frame: MascotFrame = "pousada";
  let reduced = reducedMotion();
  let energy = 0;
  let speaking = false;
  let lastSpeechAt = 0;
  let speakStartedAt = 0;
  let blinking = false;
  let nextBlinkAt = 0;
  let blinkUntil = 0;
  let flightStartedAt = 0;
  let standaloneRaf: number | null = null;
  let lastRendered: {
    el: HTMLElement;
    bird: Bird;
    frame: MascotFrame;
    effectiveStyle: "v3" | "pixel";
    v3FrameIdx: number | null;
    svgFallback: boolean;
  } | null = null;

  const cancelStandalone = () => {
    if (standaloneRaf !== null) {
      cancelAnimationFrame(standaloneRaf);
      standaloneRaf = null;
    }
  };

  const applyFrame = (next: MascotFrame, nowMs = 0) => {
    frame = next;
    if (!el || !bird) return;
    const araraPref = getMascotPreferences().araraStyle;
    const resolvedStyle: "v3" | "pixel" =
      araraPref === "pixel" ? "pixel" : "v3";
    const effectiveStyle: "v3" | "pixel" =
      resolvedStyle === "v3" && !failedV3Birds.has(bird) ? "v3" : "pixel";
    const v3FrameIdx =
      effectiveStyle === "v3" ? mascotV3FrameIndex(bird, next, nowMs) : null;
    const svgFallback = effectiveStyle === "pixel" && failedBirds.has(bird);

    if (
      lastRendered &&
      lastRendered.el === el &&
      lastRendered.bird === bird &&
      lastRendered.frame === next &&
      lastRendered.effectiveStyle === effectiveStyle &&
      lastRendered.v3FrameIdx === v3FrameIdx &&
      lastRendered.svgFallback === svgFallback
    ) {
      return;
    }

    setSpriteVisual(el, bird, next, resolvedStyle, nowMs);
    lastRendered = {
      el,
      bird,
      frame: next,
      effectiveStyle,
      v3FrameIdx,
      svgFallback,
    };
  };

  const computeAndApply = (now: number): MascotFrame | null => {
    if (!active || !bird || !el) return null;
    if (isMotionReduced(reduced)) {
      speaking = false;
      blinking = false;
      applyFrame("pousada", now);
      return "pousada";
    }
    if (phase === "thinking") {
      speaking = false;
      blinking = false;
      const step =
        Math.floor(
          Math.max(0, now - flightStartedAt) / MASCOT_FLIGHT_FRAME_MS,
        ) % 6;
      const next = `voo_${step}` as MascotFrame;
      applyFrame(next, now);
      return next;
    }
    if (phase === "listening" || phase === "locked") {
      if (speaking) {
        if (
          energy < MASCOT_ENERGY_OFF &&
          now - lastSpeechAt >= MASCOT_SPEAK_HOLD_MS
        ) {
          speaking = false;
          nextBlinkAt = now + MASCOT_BLINK_INTERVAL_MS;
        }
      } else if (energy >= MASCOT_ENERGY_ON) {
        speaking = true;
        blinking = false;
        lastSpeechAt = now;
        speakStartedAt = now;
      }

      if (speaking) {
        const step =
          Math.floor(
            Math.max(0, now - speakStartedAt) / MASCOT_SPEAK_FRAME_MS,
          ) % 2;
        const next: MascotFrame =
          energy >= MASCOT_ENERGY_LOUD
            ? step === 0
              ? "fala_2"
              : "fala_1"
            : step === 0
              ? "fala_1"
              : "fala_2";
        applyFrame(next, now);
        return next;
      }

      if (nextBlinkAt === 0) {
        nextBlinkAt = now + MASCOT_BLINK_INTERVAL_MS;
      }
      if (!blinking && now >= nextBlinkAt) {
        blinking = true;
        blinkUntil = now + MASCOT_BLINK_DURATION_MS;
      }
      if (blinking && now >= blinkUntil) {
        blinking = false;
        nextBlinkAt = now + MASCOT_BLINK_INTERVAL_MS;
      }
      const next: MascotFrame = blinking ? "piscar" : "pousada";
      applyFrame(next, now);
      return next;
    }
    applyFrame("pousada", now);
    return "pousada";
  };

  return {
    sync(opts) {
      const nextBird = knownPillMascot(opts.mascot);
      const isDictating =
        opts.phase === "listening" ||
        opts.phase === "locked" ||
        opts.phase === "thinking";
      const araraPref = getMascotPreferences().araraStyle;
      if (
        !opts.visible ||
        opts.edge === "hidden" ||
        nextBird === "none" ||
        araraPref === "none" ||
        !isDictating
      ) {
        this.stop();
        return null;
      }
      const resolvedStyle: "v3" | "pixel" =
        araraPref === "pixel" ? "pixel" : "v3";
      const now = opts.now ?? performance.now();
      const speciesChanged = bird !== nextBird;
      const phaseChanged = phase !== opts.phase;
      const styleChanged = style !== resolvedStyle;
      active = true;
      bird = nextBird;
      phase = opts.phase;
      style = resolvedStyle;
      reduced = reducedMotion();
      if (resolvedStyle === "pixel") preloadMascot(nextBird);

      if (phaseChanged && opts.phase === "thinking") {
        flightStartedAt = now;
        speaking = false;
        blinking = false;
      } else if (
        phaseChanged &&
        (opts.phase === "listening" || opts.phase === "locked")
      ) {
        nextBlinkAt = now + MASCOT_BLINK_INTERVAL_MS;
      }

      if (
        !el ||
        speciesChanged ||
        styleChanged ||
        (opts.existing && opts.existing !== el)
      ) {
        const initial: MascotFrame = isMotionReduced(reduced)
          ? "pousada"
          : opts.phase === "thinking"
            ? "voo_0"
            : "pousada";
        el = drawPillMascot(nextBird, {
          frame: initial,
          phase: opts.phase,
          style: resolvedStyle,
        });
        lastRendered = null;
      }
      if (el && el.dataset.phase !== opts.phase) {
        el.dataset.phase = opts.phase;
      }
      computeAndApply(now);
      return el;
    },
    updateEnergy(bands, now = performance.now()) {
      energy = bandEnergy(bands);
      if (energy >= MASCOT_ENERGY_ON) {
        lastSpeechAt = now;
      }
      return computeAndApply(now);
    },
    tick(now) {
      return computeAndApply(now);
    },
    setReducedMotion(value) {
      reduced = value;
      if (isMotionReduced(reduced)) {
        cancelStandalone();
        speaking = false;
        blinking = false;
        applyFrame("pousada");
      }
    },
    stop() {
      cancelStandalone();
      active = false;
      bird = null;
      phase = "idle";
      style = null;
      el = null;
      frame = "pousada";
      energy = 0;
      speaking = false;
      blinking = false;
      lastSpeechAt = 0;
      speakStartedAt = 0;
      nextBlinkAt = 0;
      blinkUntil = 0;
      flightStartedAt = 0;
      lastRendered = null;
    },
    currentFrame() {
      return frame;
    },
    isActive() {
      return active;
    },
  };
}
