import { reducedMotion } from "../core/motion";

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

export function mascotAccentColor(value: unknown): string | null {
  const name = knownPillMascot(value);
  return name === "none" ? null : plumage[name].accent;
}

const preloadedBirds = new Set<Bird>();
const failedBirds = new Set<Bird>();

export function resetMascotCacheForTests(): void {
  preloadedBirds.clear();
  failedBirds.clear();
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

function setSpriteVisual(
  sprite: HTMLElement,
  name: Bird,
  frame: MascotFrame,
): void {
  const kind = frame.startsWith("voo_") ? "flight" : "perch";
  sprite.dataset.mascot = name;
  sprite.dataset.frame = frame;
  sprite.dataset.frameKind = kind;

  if (failedBirds.has(name)) {
    if (sprite.dataset.fallback !== "svg") {
      sprite.dataset.fallback = "svg";
      sprite.replaceChildren(createMascotSvg(name));
    }
    return;
  }

  delete sprite.dataset.fallback;
  const url = mascotFrameUrl(name, frame);
  let img = sprite.querySelector<HTMLImageElement>(".pill-mascot-img");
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
      }
    });
    sprite.replaceChildren(img);
  }
  img.dataset.frameKind = kind;
  if (img.getAttribute("src") !== url) {
    img.setAttribute("src", url);
    img.src = url;
  }
}

export function drawPillMascot(
  value: unknown,
  opts: { frame?: MascotFrame; phase?: string } = {},
): HTMLElement | null {
  const name = knownPillMascot(value);
  if (name === "none") return null;
  preloadMascot(name);
  const frame: MascotFrame =
    opts.frame ??
    (opts.phase === "thinking" && !reducedMotion() ? "voo_0" : "pousada");
  const sprite = document.createElement("span");
  sprite.className = "pill-mascot";
  sprite.setAttribute("aria-hidden", "true");
  if (opts.phase) sprite.dataset.phase = opts.phase;
  setSpriteVisual(sprite, name, frame);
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

  const cancelStandalone = () => {
    if (standaloneRaf !== null) {
      cancelAnimationFrame(standaloneRaf);
      standaloneRaf = null;
    }
  };

  const applyFrame = (next: MascotFrame) => {
    frame = next;
    if (el && bird) {
      setSpriteVisual(el, bird, next);
    }
  };

  const computeAndApply = (now: number): MascotFrame | null => {
    if (!active || !bird || !el) return null;
    if (reduced) {
      speaking = false;
      blinking = false;
      applyFrame("pousada");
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
      applyFrame(next);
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
        applyFrame(next);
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
      applyFrame(next);
      return next;
    }
    applyFrame("pousada");
    return "pousada";
  };

  return {
    sync(opts) {
      const nextBird = knownPillMascot(opts.mascot);
      const isDictating =
        opts.phase === "listening" ||
        opts.phase === "locked" ||
        opts.phase === "thinking";
      if (
        !opts.visible ||
        opts.edge === "hidden" ||
        nextBird === "none" ||
        !isDictating
      ) {
        this.stop();
        return null;
      }
      const now = opts.now ?? performance.now();
      const speciesChanged = bird !== nextBird;
      const phaseChanged = phase !== opts.phase;
      active = true;
      bird = nextBird;
      phase = opts.phase;
      reduced = reducedMotion();
      preloadMascot(nextBird);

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

      if (!el || speciesChanged || (opts.existing && opts.existing !== el)) {
        const initial: MascotFrame = reduced
          ? "pousada"
          : opts.phase === "thinking"
            ? "voo_0"
            : "pousada";
        el = drawPillMascot(nextBird, { frame: initial, phase: opts.phase });
      }
      if (el) {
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
      if (reduced) {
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
    },
    currentFrame() {
      return frame;
    },
    isActive() {
      return active;
    },
  };
}
