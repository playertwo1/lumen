import type { BotEmoteName, BotStateName } from "../core/layout";
import {
  CALM,
  dropAt,
  dropGone,
  heatWave,
  hopAt,
  isCalm,
  nextHop,
  restingHop,
  throwDrop,
  type MochiMood,
  type MoodDrop,
  type MoodHop,
} from "../mochi/mood";
import { isMascotStaticMotion } from "./mascots/preferences";
import { Sound } from "../core/sound";

type MascotsModule = typeof import("./mascots/index");
let mascotsModule: MascotsModule | null = null;
let mascotsLoading: Promise<void> | null = null;

function ensureMascotsModule(): MascotsModule | null {
  if (mascotsModule) return mascotsModule;
  if (!mascotsLoading) {
    mascotsLoading = import("./mascots/index")
      .then((mod) => {
        mascotsModule = mod;
      })
      .catch(() => {
        mascotsLoading = null;
      });
  }
  return null;
}

export type RGB = readonly [number, number, number];
export type EyeShape =
  | "pill"
  | "wide"
  | "dot"
  | "line"
  | "flat"
  | "happy"
  | "closed"
  | "spiral"
  | "heart"
  | "star"
  | "tired"
  | "wink"
  | "cup";
export type BadgeKind = "dots" | "bang" | "question" | "dot" | "arrow";
export interface Badge {
  kind: BadgeKind;
  color: RGB;
}
export type TweenKey = readonly [
  target: number,
  durationMs: number,
  ease: (t: number) => number,
];
export type LumenCharacter =
  | "claude"
  | "claude-desktop"
  | "codex"
  | "chatgpt"
  | "antigravity"
  | "gemini"
  | "opencode"
  | "grok"
  | "hermes"
  | "orca"
  | "youtube-music"
  | "mail"
  | "whatsapp"
  | "generic";

type MouthShape =
  | "smile"
  | "wideSmile"
  | "frown"
  | "o"
  | "flat"
  | "pant"
  | "sleep";
interface StateConfig {
  color: RGB;
  badge: Badge | null;
  eyes: EyeShape;
  mouth: MouthShape;
  tilt: number;
  gaze: readonly [number, number];
}
interface FaceLayout {
  eyeLeftX: number;
  eyeRightX: number;
  eyeY: number;
  mouthX: number;
  mouthY: number;
}

const INK: RGB = [0.149, 0.133, 0.294];
const SAND: RGB = [0.957, 0.91, 0.788];
const CLAUDE_WHITE: RGB = [0.961, 0.965, 0.973];
const CLAUDE_DESKTOP_TERRACOTTA: RGB = [0.851, 0.467, 0.341];
const TEAL: RGB = [0.176, 0.831, 0.749];
const CHATGPT_GREEN: RGB = [0.063, 0.639, 0.498];
const ANTIGRAVITY_MAGENTA: RGB = [0.91, 0.475, 0.976];
const LIGHT_BLUE: RGB = [0.541, 0.706, 0.973];
const GLASS_TINT: RGB = [0.859, 0.925, 0.996];
const OPENCODE_GREEN: RGB = [0.29, 0.871, 0.502];
const GROK_SILVER: RGB = [0.722, 0.773, 0.839];
const HERMES_PURPLE: RGB = [0.753, 0.518, 0.988];
const ORCA_BLUE: RGB = [0.22, 0.439, 0.89];
const YTM_CRIMSON: RGB = [1, 0, 0.2];
const MAIL_BLUE: RGB = [0.184, 0.549, 1];
const WHATSAPP_GREEN: RGB = [0.145, 0.827, 0.4];
const WHATSAPP_CREAM: RGB = [0.953, 0.906, 0.78];
const WHATSAPP_INK: RGB = [0.157, 0.137, 0.267];
const BLUSH: RGB = [0.91, 0.57, 0.63];
const APPROVAL_AMBER: RGB = [0.984, 0.749, 0.141];
const ERROR_RED: RGB = [0.937, 0.306, 0.349];
const DONE_GREEN: RGB = [0.165, 0.788, 0.459];
const MEMORY_VIOLET: RGB = [0.655, 0.545, 0.98];

const AGENT_CHARACTER_MAP: Record<string, LumenCharacter> = {
  integration_claude: "claude",
  claude: "claude",
  "agent_claude-desktop": "claude-desktop",
  "claude-desktop": "claude-desktop",
  agent_codex: "codex",
  codex: "codex",
  ai_openai: "chatgpt",
  openai: "chatgpt",
  agent_antigravity: "antigravity",
  antigravity: "antigravity",
  agent_gemini: "gemini",
  gemini: "gemini",
  agent_opencode: "opencode",
  opencode: "opencode",
  grok: "grok",
  ai_grok: "grok",
  integration_grok: "grok",
  agent_grok: "grok",
  "grok-desktop": "grok",
  "agent_grok-desktop": "grok",
  hermes: "hermes",
  agent_hermes: "hermes",
  "hermes-desktop": "hermes",
  "agent_hermes-desktop": "hermes",
  orca: "orca",
  agent_orca: "orca",
  integration_orca: "orca",
  "orca-desktop": "orca",
  "agent_orca-desktop": "orca",
  integration_youtubemusic: "youtube-music",
  youtubemusic: "youtube-music",
  "youtube-music": "youtube-music",
  integration_mail: "mail",
  mail: "mail",
  integration_whatsapp: "whatsapp",
  whatsapp: "whatsapp",
};

const CHARACTER_COLOR: Record<LumenCharacter, RGB> = {
  claude: CLAUDE_DESKTOP_TERRACOTTA,
  "claude-desktop": CLAUDE_DESKTOP_TERRACOTTA,
  codex: CLAUDE_WHITE,
  chatgpt: CHATGPT_GREEN,
  antigravity: ANTIGRAVITY_MAGENTA,
  gemini: LIGHT_BLUE,
  opencode: OPENCODE_GREEN,
  grok: GROK_SILVER,
  hermes: HERMES_PURPLE,
  orca: ORCA_BLUE,
  "youtube-music": YTM_CRIMSON,
  mail: MAIL_BLUE,
  whatsapp: WHATSAPP_GREEN,
  generic: SAND,
};
const SIGNATURE_PALETTE_CHARACTERS: ReadonlySet<LumenCharacter> = new Set([
  "claude",
  "claude-desktop",
  "codex",
  "antigravity",
]);
export function keepsCharacterPalette(character: LumenCharacter) {
  return SIGNATURE_PALETTE_CHARACTERS.has(character);
}

const CHARACTER_FACE: Record<LumenCharacter, FaceLayout> = {
  claude: { eyeLeftX: 37, eyeRightX: 59, eyeY: 48, mouthX: 48, mouthY: 62 },
  "claude-desktop": {
    eyeLeftX: 37,
    eyeRightX: 59,
    eyeY: 48,
    mouthX: 48,
    mouthY: 62,
  },
  codex: { eyeLeftX: 36, eyeRightX: 60, eyeY: 51, mouthX: 48, mouthY: 64 },
  chatgpt: { eyeLeftX: 36, eyeRightX: 58, eyeY: 44, mouthX: 47, mouthY: 57 },
  antigravity: {
    eyeLeftX: 38,
    eyeRightX: 58,
    eyeY: 39,
    mouthX: 48,
    mouthY: 50,
  },
  gemini: { eyeLeftX: 37, eyeRightX: 59, eyeY: 34, mouthX: 48, mouthY: 46 },
  opencode: { eyeLeftX: 37, eyeRightX: 59, eyeY: 41, mouthX: 48, mouthY: 52 },
  grok: { eyeLeftX: 37, eyeRightX: 59, eyeY: 46, mouthX: 48, mouthY: 59 },
  hermes: { eyeLeftX: 37, eyeRightX: 59, eyeY: 46, mouthX: 48, mouthY: 59 },
  orca: { eyeLeftX: 37, eyeRightX: 59, eyeY: 49, mouthX: 48, mouthY: 62 },
  "youtube-music": {
    eyeLeftX: 38,
    eyeRightX: 58,
    eyeY: 46,
    mouthX: 48,
    mouthY: 59,
  },
  mail: { eyeLeftX: 37, eyeRightX: 59, eyeY: 54, mouthX: 48, mouthY: 66 },
  whatsapp: { eyeLeftX: 32, eyeRightX: 54, eyeY: 49, mouthX: 43, mouthY: 67 },
  generic: { eyeLeftX: 38, eyeRightX: 58, eyeY: 44, mouthX: 48, mouthY: 57 },
};

const rgbCss = (color: RGB, alpha = 1) =>
  `rgba(${Math.round(color[0] * 255)},${Math.round(color[1] * 255)},${Math.round(color[2] * 255)},${alpha})`;
const EMOTE_EYE: Record<BotEmoteName, EyeShape> = {
  love: "heart",
  surprised: "wide",
  proud: "star",
  wink: "wink",
  yawn: "tired",
  happy: "happy",
  annoyed: "line",
};

export const BOT_STATES: Record<BotStateName, StateConfig> = {
  idle: {
    color: SAND,
    badge: null,
    eyes: "pill",
    mouth: "smile",
    tilt: 0,
    gaze: [0, 0],
  },
  working: {
    color: TEAL,
    badge: null,
    eyes: "pill",
    mouth: "smile",
    tilt: 0.055,
    gaze: [0, 1.5],
  },
  thinking: {
    color: TEAL,
    badge: { kind: "dots", color: SAND },
    eyes: "pill",
    mouth: "flat",
    tilt: 0,
    gaze: [1.8, -2.5],
  },
  searching: {
    color: TEAL,
    badge: { kind: "dots", color: GLASS_TINT },
    eyes: "pill",
    mouth: "smile",
    tilt: 0,
    gaze: [3, -0.5],
  },
  approval: {
    color: TEAL,
    badge: { kind: "bang", color: APPROVAL_AMBER },
    eyes: "wide",
    mouth: "smile",
    tilt: 0,
    gaze: [0.5, -1],
  },
  question: {
    color: TEAL,
    badge: { kind: "question", color: SAND },
    eyes: "pill",
    mouth: "o",
    tilt: -0.05,
    gaze: [1.5, -1.5],
  },
  error: {
    color: TEAL,
    badge: { kind: "bang", color: ERROR_RED },
    eyes: "flat",
    mouth: "frown",
    tilt: 0,
    gaze: [0, 1.5],
  },
  finished: {
    color: TEAL,
    badge: { kind: "dot", color: DONE_GREEN },
    eyes: "happy",
    mouth: "wideSmile",
    tilt: 0,
    gaze: [0, 0],
  },
  ratelimit: {
    color: TEAL,
    badge: { kind: "dot", color: LIGHT_BLUE },
    eyes: "tired",
    mouth: "pant",
    tilt: -0.045,
    gaze: [0, 2],
  },
  sleeping: {
    color: TEAL,
    badge: null,
    eyes: "closed",
    mouth: "sleep",
    tilt: 0.03,
    gaze: [0, 0],
  },
  dizzy: {
    color: TEAL,
    badge: null,
    eyes: "spiral",
    mouth: "frown",
    tilt: 0.05,
    gaze: [0, 0],
  },
};

export function hexToRGB(hex: string): RGB {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  const n = Number.parseInt(full, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function characterForAgent(
  agentId: string | null | undefined,
): LumenCharacter {
  return (agentId && AGENT_CHARACTER_MAP[agentId]) || "generic";
}

export function stepDanceLevel(level: number, dancing: boolean, dt: number) {
  const target = dancing ? 1 : 0;
  return level + (target - level) * (1 - Math.exp(-Math.max(0, dt) * 7));
}

export function danceTransform(seconds: number, level: number, radius: number) {
  const wave = Math.sin(seconds * Math.PI * 2) * level;
  return {
    dx: 0,
    dy: -radius * 0.08 * Math.max(0, wave),
    rotate: wave * 0.05,
    sx: 1 + Math.abs(wave) * 0.04,
    sy: 1 - Math.abs(wave) * 0.035,
  };
}

type ParticleKind = "heart" | "star" | "spark" | "sweat" | "z";
interface Particle {
  type: ParticleKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
}
type EnvelopeStep = readonly [durationSec: number, target: number];
export type IdleAction =
  | "yawn"
  | "stretch"
  | "look"
  | "double-blink"
  | "sneeze"
  | "nap"
  | "whistle"
  | "scratch"
  | "hop"
  | "thought"
  | "hiccup"
  | "read"
  | "compile"
  | "wave"
  | "celebrate"
  | "curious"
  | "relax";

export type CharacterVitalAnim =
  | "none"
  | "working"
  | "effort"
  | "high_ram"
  | "high_temp"
  | "high_disk"
  | "high_cpu";

export interface VitalAnimInput {
  state: BotStateName;
  mood: MochiMood;
  cpu?: number | null;
  memoryLoad?: number | null;
  diskBusy?: number | null;
  diskLoad?: number | null;
}

/**
 * Resolves the active character animation mode from real system metrics and agent state.
 * Priority: high_temp > high_cpu > high_ram > high_disk > effort > working > none.
 */
export function resolveVitalAnimation(
  input: VitalAnimInput,
): CharacterVitalAnim {
  const { state, mood } = input;
  if (mood.hot >= 0.4) return "high_temp";
  if (mood.busy >= 0.35 || (input.cpu != null && input.cpu >= 0.85)) {
    return "high_cpu";
  }
  if (
    mood.full >= 0.6 ||
    (input.memoryLoad != null && input.memoryLoad >= 90)
  ) {
    return "high_ram";
  }
  if (
    (mood.disk ?? 0) >= 0.6 ||
    (input.diskBusy != null && input.diskBusy >= 0.75) ||
    (input.diskLoad != null && input.diskLoad >= 92)
  ) {
    return "high_disk";
  }
  if (
    mood.busy > 0 ||
    (input.cpu != null && input.cpu >= 0.55) ||
    (input.memoryLoad != null && input.memoryLoad >= 80) ||
    (input.diskBusy != null && input.diskBusy >= 0.55) ||
    state === "thinking" ||
    state === "searching" ||
    state === "ratelimit"
  ) {
    return "effort";
  }
  if (state === "working") return "working";
  return "none";
}

export interface V3PlacementInput {
  width: number;
  height: number;
  particleOverhang: number;
  compact: boolean;
  ox: number;
  oy: number;
  reduced: boolean;
}

export interface V3Placement {
  cx: number;
  cy: number;
  drawSize: number;
  visualHalf: number;
  minCy: number;
  maxCy: number;
}

/**
 * Computes V3 sprite center and size inside a canvas whose top `particleOverhang`
 * pixels extend above the resting character box. Keeps compact characters centered
 * and strictly clamped inside the visible Notch Mini bounds so hops/bounces never clip.
 */
export function resolveV3Placement(input: V3PlacementInput): V3Placement {
  const baseSize = Math.min(input.width, input.height);
  const drawSize = input.compact ? baseSize * 0.8 : baseSize * 0.88;
  const boost = input.compact && drawSize <= 36 ? 1.12 : 1;
  const visualHalf = (drawSize * boost) / 2;
  const overhang = Math.max(0, input.particleOverhang);
  const restCy = (input.height + overhang) / 2;
  const rawCx =
    input.width / 2 + (input.reduced ? 0 : input.ox * baseSize * 0.14);
  const rawCy = restCy + (input.reduced ? 0 : input.oy * baseSize * 0.14);
  const minCy =
    overhang > 0 && input.compact ? overhang + visualHalf : visualHalf;
  const maxCy = Math.max(minCy, input.height - visualHalf);
  const cy =
    input.compact && overhang > 0
      ? Math.max(minCy, Math.min(maxCy, rawCy))
      : rawCy;
  return { cx: rawCx, cy, drawSize, visualHalf, minCy, maxCy };
}

const IDLE_ACTIONS: Record<IdleAction, { duration: number; eyes: EyeShape }> = {
  yawn: { duration: 1.35, eyes: "tired" },
  stretch: { duration: 1.1, eyes: "happy" },
  look: { duration: 1.3, eyes: "pill" },
  "double-blink": { duration: 0.6, eyes: "pill" },
  sneeze: { duration: 0.9, eyes: "closed" },
  nap: { duration: 2.1, eyes: "tired" },
  whistle: { duration: 1.25, eyes: "happy" },
  scratch: { duration: 1.1, eyes: "pill" },
  hop: { duration: 0.7, eyes: "happy" },
  thought: { duration: 1.4, eyes: "wide" },
  hiccup: { duration: 0.65, eyes: "wide" },
  read: { duration: 1.6, eyes: "pill" },
  compile: { duration: 1.8, eyes: "pill" },
  wave: { duration: 1.2, eyes: "wink" },
  celebrate: { duration: 1.1, eyes: "happy" },
  curious: { duration: 1.35, eyes: "wide" },
  relax: { duration: 1.5, eyes: "happy" },
};

/** Evaluates a smoothstepped piecewise keyframe curve starting from `initial`. */
function evalEnvelope(
  age: number,
  initial: number,
  steps: ReadonlyArray<EnvelopeStep>,
): number {
  if (age <= 0) return initial;
  let elapsed = 0;
  let from = initial;
  for (const [dur, target] of steps) {
    if (age <= elapsed + dur) {
      const p = dur > 0 ? Math.min(1, Math.max(0, (age - elapsed) / dur)) : 1;
      const smooth = p * p * (3 - 2 * p);
      return from + (target - from) * smooth;
    }
    elapsed += dur;
    from = target;
  }
  return from;
}

const envelopeDuration = (steps: ReadonlyArray<EnvelopeStep>) =>
  steps.reduce((sum, [dur]) => sum + dur, 0);

const BLINK_STEPS: ReadonlyArray<EnvelopeStep> = [
  [0.07, 0.06],
  [0.13, 1],
];
const SQUASH_SY: ReadonlyArray<EnvelopeStep> = [
  [0.07, 0.78],
  [0.13, 1.1],
  [0.17, 1],
];
const SQUASH_SX: ReadonlyArray<EnvelopeStep> = [
  [0.07, 1.16],
  [0.13, 0.95],
  [0.17, 1],
];
const ERROR_SHAKE: ReadonlyArray<EnvelopeStep> = [
  [0.05, 0.08],
  [0.07, -0.08],
  [0.07, 0.05],
  [0.09, 0],
];
const BADGE_POP: ReadonlyArray<EnvelopeStep> = [
  [0.18, 1.14],
  [0.1, 1],
];
/** How long the previous state's accent (monitor, lupa, bubble…) shrinks away when the state changes. */
const ACCENT_EXIT_SECONDS = 0.14;
/** The old state's loop pose fades out at this rate (1/s) instead of snapping to the new state's. */
const POSE_CARRY_RATE = 13;
/** Gaze and tilt of the new state are reached at this rate (1/s). */
const FACE_EASE_RATE = 16;
const ACTIVE_LOOP_STATES: ReadonlySet<BotStateName> = new Set([
  "working",
  "thinking",
  "searching",
  "approval",
  "ratelimit",
  "sleeping",
  "dizzy",
]);
const MOOD_ACTIVE_STATES: ReadonlySet<BotStateName> = new Set([
  "idle",
  "working",
  "thinking",
  "searching",
  "finished",
]);
const CALM_STATES: ReadonlySet<BotStateName> = new Set(["idle", "finished"]);
/** Up to this heat the flush and the three lines stand still; above it the heat keeps moving. */
const MILD_HEAT_MAX = 0.5;
/** easeLevel only lands exactly on 0, so a level counts as settled within this of its target. */
const MOOD_SETTLED = 0.002;

/** Moves `value` toward `target` by `k`, landing exactly once it is within a hair so the frame loop can rest. */
function easeToward(value: number, target: number, k: number) {
  const next = value + (target - value) * k;
  return Math.abs(target - next) < 0.001 ? target : next;
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
}

/** Device pixels per shape unit of the draw in progress (set by `draw`): shadows are measured in device pixels. */
let deviceUnit = 2;
/** The thinnest contour that still reads, in CSS pixels: below it the outline turns into a blur on mini sizes. */
const MIN_STROKE_CSS = 1;

/** Soft drop shadow in shape units (1 unit = what it was at 96 px / DPR 2), never under 0.75 device px. */
function shadowOf(ctx: CanvasRenderingContext2D) {
  const px = Math.max(0.75, deviceUnit);
  ctx.shadowColor = "rgba(0,0,0,0.32)";
  ctx.shadowBlur = px;
  ctx.shadowOffsetY = px;
}

/** Raises every contour width to `minUnits` for one draw; browsers only, tests use a recording stub. */
function withStrokeFloor(
  ctx: CanvasRenderingContext2D,
  minUnits: number,
  paint: () => void,
) {
  const accessor =
    typeof CanvasRenderingContext2D === "undefined"
      ? undefined
      : Object.getOwnPropertyDescriptor(
          CanvasRenderingContext2D.prototype,
          "lineWidth",
        );
  const getter = accessor?.get;
  const setter = accessor?.set;
  if (!setter || !getter || minUnits <= 3) {
    paint();
    return;
  }
  Object.defineProperty(ctx, "lineWidth", {
    configurable: true,
    get: () => getter.call(ctx),
    set: (v: number) => setter.call(ctx, Math.max(v, minUnits)),
  });
  try {
    paint();
  } finally {
    delete (ctx as unknown as { lineWidth?: number }).lineWidth;
  }
}

function paintOutlinedShape(
  ctx: CanvasRenderingContext2D,
  fill: RGB,
  lineWidth = 3,
  fillRule: CanvasFillRule = "nonzero",
) {
  ctx.save();
  ctx.fillStyle = "rgba(0,0,0,0.28)";
  shadowOf(ctx);
  ctx.fill(fillRule);
  ctx.restore();
  ctx.fillStyle = rgbCss(fill);
  ctx.fill(fillRule);
  ctx.strokeStyle = rgbCss(INK);
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = "round";
  ctx.stroke();
}

function curve(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  x2: number,
  y2: number,
  width = 3,
  color = INK,
) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.quadraticCurveTo(cx, cy, x2, y2);
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.strokeStyle = rgbCss(color);
  ctx.stroke();
}

function heart(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  color: RGB,
) {
  ctx.beginPath();
  ctx.moveTo(x, y + size * 0.35);
  ctx.bezierCurveTo(
    x - size,
    y - size * 0.2,
    x - size * 0.45,
    y - size,
    x,
    y - size * 0.45,
  );
  ctx.bezierCurveTo(
    x + size * 0.45,
    y - size,
    x + size,
    y - size * 0.2,
    x,
    y + size * 0.35,
  );
  ctx.closePath();
  ctx.fillStyle = rgbCss(color);
  ctx.fill();
}

function star(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: RGB,
) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const radius = i % 2 ? r * 0.48 : r;
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const px = x + Math.cos(angle) * radius;
    const py = y + Math.sin(angle) * radius;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = rgbCss(color);
  ctx.fill();
}

export class CompassEngine {
  isMini = false;
  bodyColor: RGB | null = null;
  moodTarget: MochiMood = { ...CALM };
  moodBusy = 0;
  moodHot = 0;
  moodFull = 0;
  moodDisk = 0;
  moodTired = 0;
  vitalAnim: CharacterVitalAnim = "none";
  moodDrops: MoodDrop[] = [];
  physDx = 0;
  physDy = 0;
  state: BotStateName = "idle";
  cfg: StateConfig = BOT_STATES.idle;
  badge: Badge | null = null;
  badgeS = 0;
  isDancing = false;
  dancingLevel = 0;
  lookX = 0;
  lookY = 0;
  morph = 0;
  slotH = 0;
  slotHTarget = 0;
  slotHVel = 0;
  tgEs = 1;
  es = 1;
  tilt = 0;
  roll = 0;
  ox = 0;
  oy = 0;
  particleOverhang = 0;
  eyeOverride: EyeShape | null = null;
  eyeOverrideUntil = 0;
  permanentEye: EyeShape | null = null;
  permanentEmote: BotEmoteName | null = null;
  isChewing = false;
  onDizzy: (() => void) | null = null;
  agentId: string | null = null;
  character: LumenCharacter = "generic";

  private elapsed = 0;
  private stateStart = 0;
  private busyUntil = 0;
  private updateHint: RGB | null = null;
  private emote: BotEmoteName | null = null;
  private emoteUntil = 0;
  private blinkStart = -1;
  private squashStart = -1;
  private shakeStart = -1;
  private hopStart = -1;
  private hopAmp = 0;
  private waveStart = -1;
  private waveDuration = 0;
  private noteWriteStart = -1;
  private noteWriteDuration = 0;
  private taskBellStart = -1;
  private taskBellDuration = 0;
  private taskSnoozeStart = -1;
  private taskSnoozeDuration = 0;
  private taskCheckStart = -1;
  private taskCheckDuration = 0;
  private mailInHandStart = -1;
  private mailInHandDuration = 0;
  private taskSyncStart = -1;
  private taskSyncDuration = 0;
  private taskSyncMode: "saved" | "synced" = "saved";
  private cloudBackupStart = -1;
  private cloudBackupDuration = 0;
  private badgePopStart = -1;
  /** State-change continuity: eased gaze/tilt, the old loop pose fading out, the accent popping in and the old one leaving. */
  private tiltBase = 0;
  private gazeBase: [number, number] = [0, 0];
  private carry = { ox: 0, oy: 0, tilt: 0, sx: 0, sy: 0 };
  private carryStart = -1;
  private lastStatePose = { ox: 0, oy: 0, tilt: 0, sx: 0, sy: 0 };
  private accentS = 1;
  private accentPopStart = -1;
  private leaving: {
    state: BotStateName;
    start: number;
    stateStart: number;
  } | null = null;
  private gulpStart = -1;
  private gulpChewStarted = false;
  private pendingSparkAt = -1;
  private particles: Particle[] = [];
  private slapTimes: number[] = [];
  private rollStart = 0;
  private rollDuration = 0;
  private rollTurns = 0;
  private eyeOpen = 1;
  private animTilt = 0;
  private animSx = 1;
  private animSy = 1;
  private physVx = 0;
  private physVy = 0;
  private prevOx = 0;
  private prevOy = 0;
  private prevRoll = 0;
  private moodHop: MoodHop = restingHop();
  private nextMoodDrop = 0;
  private nextMoodYawn = 0;
  private stressTremble = { x: 0, y: 0 };
  private moodEye: EyeShape | null = null;
  private miniLookNext = 0;
  private miniLook = { x: 0, y: 0 };
  private miniNextBehavior = 0;
  private idleNextAt = 8 + Math.random() * 12;
  private idlePreviousAction = "";
  private idleAction: IdleAction | null = null;
  private idleActionStart = -1;
  private idleActionDuration = 0;
  private idleExpression: EyeShape | null = null;
  private idleExpressionUntil = 0;
  private idleSecondBlinkAt = -1;
  /** Unique phase offset (s) so multiple instances/minibots never animate in lockstep. */
  private readonly v3PhaseOffset = Math.random() * 4.5;

  private markBusyFor(seconds: number) {
    this.busyUntil = Math.max(this.busyUntil, this.elapsed + seconds);
  }

  private startHop(amp: number) {
    this.hopStart = this.elapsed;
    this.hopAmp = amp;
    this.markBusyFor(0.45);
  }

  private startShake() {
    this.shakeStart = this.elapsed;
    this.markBusyFor(envelopeDuration(ERROR_SHAKE));
  }

  setAgent(agentId: string | null) {
    if (agentId === this.agentId) return this.character;
    this.agentId = agentId;
    this.character = characterForAgent(agentId);
    return this.character;
  }

  setState(next: BotStateName, force = false) {
    const prev = this.state;
    if (!force && next === prev) return;
    const prevStateStart = this.stateStart;
    this.state = next;
    this.stateStart = this.elapsed;
    this.cfg = BOT_STATES[next] ?? BOT_STATES.idle;
    if (!force && !isMascotStaticMotion()) {
      this.carry = { ...this.lastStatePose };
      this.carryStart = this.elapsed;
      this.leaving =
        prev === "idle"
          ? null
          : { state: prev, start: this.elapsed, stateStart: prevStateStart };
      this.accentS = 0.05;
      this.accentPopStart = this.elapsed;
      this.markBusyFor(0.4);
    } else {
      this.tiltBase = this.cfg.tilt;
      this.gazeBase = [this.cfg.gaze[0], this.cfg.gaze[1]];
      this.carryStart = -1;
      this.leaving = null;
      this.accentS = 1;
      this.accentPopStart = -1;
    }
    this.setBadge(
      this.showsUpdateHint && this.updateHint
        ? { kind: "arrow", color: this.updateHint }
        : this.cfg.badge,
      !force,
    );
    this.pendingSparkAt = -1;
    if (
      force &&
      (next === "idle" ||
        next === "error" ||
        next === "question" ||
        next === "finished")
    ) {
      return;
    }
    switch (next) {
      case "finished":
        this.doRoll(950, 1);
        this.pendingSparkAt = this.elapsed + 0.45;
        this.markBusyFor(1.65);
        break;
      case "error":
        this.startShake();
        break;
      case "approval":
        this.startHop(-0.2);
        break;
      case "dizzy":
        this.doRoll(1300, 2);
        break;
      case "question":
        this.blink();
        break;
      case "ratelimit":
        this.emit("sweat", 2);
        break;
      default:
        if (next !== "sleeping" && prev !== next) this.blink();
        break;
    }
  }

  setUpdateHint(color: RGB | null) {
    this.updateHint = color;
    if (this.state === "idle" || this.state === "sleeping") {
      this.setBadge(color ? { kind: "arrow", color } : this.cfg.badge, false);
    }
  }
  get showsUpdateHint() {
    return (
      this.updateHint != null &&
      (this.state === "idle" || this.state === "sleeping")
    );
  }
  setBadge(badge: Badge | null, animate = false) {
    this.badge = badge;
    if (!badge) {
      this.badgeS = 0;
      this.badgePopStart = -1;
      return;
    }
    if (animate && !isMascotStaticMotion()) {
      this.badgePopStart = this.elapsed;
      this.badgeS = 0.05;
      this.markBusyFor(envelopeDuration(BADGE_POP));
    } else {
      this.badgeS = 1;
      this.badgePopStart = -1;
    }
  }
  setPermanentEmote(emote: BotEmoteName | null) {
    this.permanentEmote = emote;
    if (emote === "wink") {
      this.permanentEye = null;
      this.eyeOverride = null;
      this.eyeOverrideUntil = 0;
      this.miniNextBehavior = this.elapsed + 0.8;
      return;
    }
    this.permanentEye = emote ? EMOTE_EYE[emote] : null;
    this.eyeOverride = this.permanentEye;
    this.eyeOverrideUntil = emote ? Number.POSITIVE_INFINITY : 0;
    this.miniNextBehavior = this.elapsed + 1.0;
  }
  triggerEmote(emote: BotEmoteName, duration = 1.8) {
    this.emote = emote;
    const dur = Math.max(0.2, duration);
    this.emoteUntil = this.elapsed + dur;
    this.markBusyFor(Math.min(dur, 1.4));
    switch (emote) {
      case "love":
        this.emit("heart", 4);
        this.startHop(-0.12);
        break;
      case "surprised":
        this.startHop(-0.24);
        this.squash();
        break;
      case "proud":
        this.emit("star", 5);
        this.waveStart = this.elapsed;
        this.waveDuration = Math.min(dur, 1.3);
        break;
      case "wink":
        this.waveStart = this.elapsed;
        this.waveDuration = Math.min(dur, 1.1);
        break;
      case "yawn":
        this.squash();
        this.emit("z", 2);
        break;
      case "happy":
        this.squash();
        break;
      case "annoyed":
        this.startShake();
        break;
    }
  }
  setDancing(dancing: boolean) {
    this.isDancing = dancing;
  }
  /** P3: gesto curto de anotar numa caderneta quando uma nota ou ideia é criada. */
  triggerNoteWrite(duration = 1.45) {
    if (isMascotStaticMotion()) {
      this.noteWriteStart = -1;
      this.noteWriteDuration = 0;
      return;
    }
    const dur = Math.max(0.4, duration);
    this.noteWriteStart = this.elapsed;
    this.noteWriteDuration = dur;
    this.squash();
    this.blink();
    this.markBusyFor(dur);
  }
  /** P3 (L4): sino tocando quando um lembrete de tarefa dispara. */
  triggerTaskReminder(duration = 2.0) {
    if (isMascotStaticMotion()) {
      this.taskBellStart = -1;
      this.taskBellDuration = 0;
      return;
    }
    const dur = Math.max(0.5, duration);
    this.taskBellStart = this.elapsed;
    this.taskBellDuration = dur;
    this.startHop(-0.08);
    this.blink();
    this.markBusyFor(dur);
  }
  /** P3 (L4): personagem empurra o sino para soneca quando o usuário adia. */
  triggerTaskSnooze(duration = 1.35) {
    if (isMascotStaticMotion()) {
      this.taskSnoozeStart = -1;
      this.taskSnoozeDuration = 0;
      return;
    }
    const dur = Math.max(0.4, duration);
    this.taskSnoozeStart = this.elapsed;
    this.taskSnoozeDuration = dur;
    this.squash();
    this.markBusyFor(dur);
  }
  /** P3 (L4): traço verde esmeralda quando uma tarefa é concluída. */
  triggerTaskCheck(duration = 1.4) {
    if (isMascotStaticMotion()) {
      this.taskCheckStart = -1;
      this.taskCheckDuration = 0;
      return;
    }
    const dur = Math.max(0.4, duration);
    this.taskCheckStart = this.elapsed;
    this.taskCheckDuration = dur;
    this.startHop(-0.1);
    this.blink();
    this.markBusyFor(dur);
  }
  /** P3 (L5): uma carta desce e pousa na mão aberta ao resumir a caixa (nunca sugere envio). */
  triggerMailInboxSummary(duration = 1.65) {
    if (isMascotStaticMotion()) {
      this.mailInHandStart = -1;
      this.mailInHandDuration = 0;
      return;
    }
    const dur = Math.max(0.5, duration);
    this.mailInHandStart = this.elapsed;
    this.mailInHandDuration = dur;
    this.squash();
    this.blink();
    this.markBusyFor(dur);
  }
  /** P3 (L6): dois pontos de luz em órbita/pulso sinalizando conexão e sincronia com a Segunda Mente. */
  triggerTaskSync(state: "saved" | "synced", duration = 1.5) {
    if (isMascotStaticMotion()) {
      this.taskSyncStart = -1;
      this.taskSyncDuration = 0;
      return;
    }
    const dur = Math.max(0.4, duration);
    this.taskSyncStart = this.elapsed;
    this.taskSyncDuration = dur;
    this.taskSyncMode = state;
    this.squash();
    this.blink();
    this.markBusyFor(dur);
  }

  /** P3 (L7): pequena nuvem guardando uma caixinha ao concluir backup no Google Drive. */
  triggerCloudBackup(duration = 1.75) {
    if (isMascotStaticMotion()) {
      this.cloudBackupStart = -1;
      this.cloudBackupDuration = 0;
      return;
    }
    const dur = Math.max(0.5, duration);
    this.cloudBackupStart = this.elapsed;
    this.cloudBackupDuration = dur;
    this.squash();
    this.blink();
    this.markBusyFor(dur);
  }
  get busy() {
    if (isMascotStaticMotion()) return false;
    const target = this.moodTarget;
    // Mild warmth that has settled is a still look, not motion: it must not keep frames going.
    // While it still eases towards its target it counts, so the flush fades in and out fully.
    const steadyWarm =
      target.hot > 0 &&
      target.hot <= MILD_HEAT_MAX &&
      isCalm({ ...target, hot: 0 }) &&
      Math.abs(this.moodHot - target.hot) < MOOD_SETTLED;
    const moodActive =
      !this.isMini &&
      ((!isCalm(target) && !steadyWarm) ||
        this.moodDrops.length > 0 ||
        this.moodBusy +
          (steadyWarm ? 0 : this.moodHot) +
          this.moodFull +
          this.moodDisk +
          this.moodTired >
          0.01 ||
        (this.vitalAnim !== "none" &&
          this.vitalAnim !== "working" &&
          !(steadyWarm && this.vitalAnim === "high_temp")) ||
        !this.moodHop.landed);
    const springMoving =
      !CALM_STATES.has(this.state) &&
      (Math.abs(this.physDx) > 0.005 ||
        Math.abs(this.physDy) > 0.005 ||
        Math.abs(this.physVx) > 0.01 ||
        Math.abs(this.physVy) > 0.01);
    return (
      ACTIVE_LOOP_STATES.has(this.state) ||
      this.isMini ||
      moodActive ||
      springMoving ||
      this.isDancing ||
      this.dancingLevel > 0.001 ||
      this.noteWriteStart >= 0 ||
      this.taskBellStart >= 0 ||
      this.taskSnoozeStart >= 0 ||
      this.taskCheckStart >= 0 ||
      this.mailInHandStart >= 0 ||
      this.taskSyncStart >= 0 ||
      this.cloudBackupStart >= 0 ||
      this.rollDuration > 0 ||
      this.elapsed < this.busyUntil ||
      this.pendingSparkAt >= 0 ||
      this.gulpStart >= 0 ||
      this.particles.length > 0 ||
      Math.abs(this.tgEs - this.es) > 0.002 ||
      this.slotH > 0.002 ||
      Math.abs(this.slotHTarget) > 0.002 ||
      (this.badge != null && this.badgeS < 0.995)
    );
  }
  /** Visible idle characters need the host's existing frame loop to reach their next action. */
  get idleAnimationPending() {
    return !isMascotStaticMotion() && CALM_STATES.has(this.state);
  }
  /** An idle action is playing right now (the host needs frames until it ends). */
  get idleActionRunning() {
    return this.idleAction !== null;
  }
  /**
   * Seconds of engine time until the next idle action starts: 0 while one is
   * playing, Infinity with reduced motion or outside the calm states. Between
   * actions the host needs no frame at all, only a timer for this long.
   */
  nextIdleActionIn(): number {
    if (!this.idleAnimationPending) return Infinity;
    if (this.idleAction !== null) return 0;
    return Math.max(
      0,
      this.idleNextAt - this.elapsed,
      this.busyUntil - this.elapsed,
    );
  }
  /** The host slept through the wait (no frames, so `elapsed` did not move): the action is due now. */
  wakeIdleAction() {
    this.idleNextAt = this.elapsed;
  }

  blink() {
    if (
      this.blinkStart >= 0 &&
      this.elapsed - this.blinkStart < envelopeDuration(BLINK_STEPS)
    )
      return;
    this.blinkStart = this.elapsed;
    this.markBusyFor(envelopeDuration(BLINK_STEPS));
  }
  squash() {
    this.squashStart = this.elapsed;
    this.markBusyFor(envelopeDuration(SQUASH_SY));
  }
  gulp() {
    this.gulpStart = this.elapsed;
    this.gulpChewStarted = false;
    this.isChewing = false;
    this.slotHTarget = 0.42;
    this.squash();
    this.blink();
    this.markBusyFor(1.3);
    Sound.play("gulp");
  }
  slap() {
    this.interruptGreet();
    if (this.state === "dizzy") return;
    this.slapTimes = this.slapTimes.filter((time) => this.elapsed - time < 1.7);
    this.slapTimes.push(this.elapsed);
    this.squash();
    this.startShake();
    Sound.play("slap");
    if (this.slapTimes.length >= 3) {
      this.slapTimes = [];
      this.onDizzy?.();
    } else {
      this.triggerEmote("annoyed", 0.8);
    }
  }
  doRoll(durationMs: number, turns: number) {
    this.rollStart = this.elapsed;
    this.rollDuration = Math.max(0.08, durationMs / 1000);
    this.rollTurns = turns;
    this.roll = 0;
    this.markBusyFor(this.rollDuration);
  }
  greet() {
    this.triggerEmote("happy", 1.8);
    this.startHop(-0.1);
    this.waveStart = this.elapsed;
    this.waveDuration = 1.4;
    Sound.play("greet");
  }
  interruptGreet() {
    if (this.emote === "happy") {
      this.emote = null;
      this.emoteUntil = 0;
    }
    this.waveStart = -1;
    this.waveDuration = 0;
  }
  emit(type: ParticleKind, count: number) {
    const n = Math.max(0, Math.min(6, count));
    for (let i = 0; i < n; i++) {
      const isZ = type === "z";
      const isSweat = type === "sweat";
      const spread = n > 1 ? i / (n - 1) - 0.5 : 0;
      this.particles.push({
        type,
        x: (isZ ? 76 : 74) + spread * 14,
        y: isSweat ? 16 + i * 2 : 18 - i * 1.5,
        vx: isZ
          ? 6 + Math.abs(spread) * 4
          : isSweat
            ? spread < 0
              ? -7
              : 7
            : spread * 16,
        vy: isSweat ? 15 + i * 2 : -(14 + Math.abs(spread) * 6),
        age: -i * 0.08,
        life: isSweat ? 0.78 : 1.05,
        size: isZ ? 6.5 : 3.4,
      });
    }
    if (this.particles.length > 12)
      this.particles.splice(0, this.particles.length - 12);
    if (n > 0) this.markBusyFor(1.2);
  }
  animateMorph(target: number) {
    this.morph = Math.max(0, Math.min(1, target));
  }
  resetMorph() {
    this.animateMorph(0);
    this.slotHTarget = 0;
  }
  anim(_prop: string, _keys: TweenKey[], onComplete?: () => void) {
    onComplete?.();
  }

  update(dt: number) {
    const step = Math.max(0, Math.min(0.1, dt));
    this.elapsed += step;
    if (isMascotStaticMotion()) {
      this.updateIdleBehavior(true);
      this.dancingLevel = 0;
      this.roll = 0;
      this.rollDuration = 0;
      this.es = this.tgEs;
      this.slotH = this.slotHTarget = 0;
      this.isChewing = false;
      this.gulpStart = -1;
      this.pendingSparkAt = -1;
      this.cloudBackupStart = -1;
      this.cloudBackupDuration = 0;
      this.particles = [];
      this.moodBusy = this.moodHot = this.moodFull = this.moodTired = 0;
      this.moodDrops = [];
      this.moodHop = restingHop();
      this.stressTremble = { x: 0, y: 0 };
      this.moodEye = null;
      this.physDx = this.physDy = this.physVx = this.physVy = 0;
      this.ox = 0;
      this.oy = 0;
      this.eyeOpen = 1;
      this.animTilt = 0;
      this.animSx = 1;
      this.animSy = 1;
      this.badgeS = this.badge ? 1 : 0;
      this.tiltBase = this.cfg.tilt;
      this.gazeBase = [this.cfg.gaze[0], this.cfg.gaze[1]];
      this.carryStart = -1;
      this.leaving = null;
      this.accentS = 1;
      this.accentPopStart = -1;
      return;
    }
    this.updateIdleBehavior(false);
    const faceK = 1 - Math.exp(-step * FACE_EASE_RATE);
    this.tiltBase = easeToward(this.tiltBase, this.cfg.tilt, faceK);
    this.gazeBase = [
      easeToward(this.gazeBase[0], this.cfg.gaze[0], faceK),
      easeToward(this.gazeBase[1], this.cfg.gaze[1], faceK),
    ];
    if (
      this.leaving &&
      this.elapsed - this.leaving.start >= ACCENT_EXIT_SECONDS
    )
      this.leaving = null;
    if (this.accentPopStart >= 0) {
      const age = this.elapsed - this.accentPopStart;
      this.accentS = evalEnvelope(age, 0.05, BADGE_POP);
      if (age >= envelopeDuration(BADGE_POP)) {
        this.accentS = 1;
        this.accentPopStart = -1;
      }
    }
    this.dancingLevel = stepDanceLevel(this.dancingLevel, this.isDancing, step);
    this.es += (this.tgEs - this.es) * (1 - Math.exp(-step * 9));
    this.slotH += (this.slotHTarget - this.slotH) * (1 - Math.exp(-step * 16));

    if (this.pendingSparkAt >= 0 && this.elapsed >= this.pendingSparkAt) {
      this.pendingSparkAt = -1;
      this.emit("spark", 5);
    }

    if (this.gulpStart >= 0) {
      const gulpAge = this.elapsed - this.gulpStart;
      if (!this.gulpChewStarted && gulpAge >= 0.46) {
        this.gulpChewStarted = true;
        this.slotHTarget = 0;
        this.isChewing = true;
      }
      if (gulpAge >= 1.26) {
        this.isChewing = false;
        this.gulpStart = -1;
      }
    }

    if (this.rollDuration > 0) {
      const p = Math.min(
        1,
        (this.elapsed - this.rollStart) / this.rollDuration,
      );
      this.roll = this.rollTurns * Math.PI * 2 * (1 - (1 - p) ** 3);
      if (p >= 1) {
        this.roll = 0;
        this.rollDuration = 0;
      }
    }

    // One-shot gesture envelopes
    if (this.blinkStart >= 0) {
      const age = this.elapsed - this.blinkStart;
      this.eyeOpen = evalEnvelope(age, 1, BLINK_STEPS);
      if (age >= envelopeDuration(BLINK_STEPS)) {
        this.blinkStart = -1;
        this.eyeOpen = 1;
      }
    } else {
      this.eyeOpen = 1;
    }

    let gestureSx = 1;
    let gestureSy = 1;
    if (this.squashStart >= 0) {
      const age = this.elapsed - this.squashStart;
      gestureSx = evalEnvelope(age, 1, SQUASH_SX);
      gestureSy = evalEnvelope(age, 1, SQUASH_SY);
      if (age >= envelopeDuration(SQUASH_SY)) this.squashStart = -1;
    }
    if (this.isChewing) {
      const chew = Math.sin(this.elapsed * 18) * 0.03;
      gestureSx *= 1 - chew * 0.6;
      gestureSy *= 1 + chew;
    }

    let gestureOx = 0;
    if (this.shakeStart >= 0) {
      const age = this.elapsed - this.shakeStart;
      gestureOx = evalEnvelope(age, 0, ERROR_SHAKE);
      if (age >= envelopeDuration(ERROR_SHAKE)) this.shakeStart = -1;
    }

    let gestureOy = 0;
    if (this.hopStart >= 0) {
      const age = this.elapsed - this.hopStart;
      const steps: ReadonlyArray<EnvelopeStep> = [
        [0.14, this.hopAmp],
        [0.28, 0],
      ];
      gestureOy = evalEnvelope(age, 0, steps);
      if (age >= 0.42) this.hopStart = -1;
    }

    let gestureTilt = 0;
    if (this.waveStart >= 0) {
      const age = this.elapsed - this.waveStart;
      if (age >= this.waveDuration) {
        this.waveStart = -1;
      } else {
        const envelope = Math.sin(
          Math.PI * Math.min(1, age / this.waveDuration),
        );
        gestureTilt = Math.sin(age * 9.5) * 0.09 * envelope;
      }
    }

    if (this.badgePopStart >= 0) {
      const age = this.elapsed - this.badgePopStart;
      this.badgeS = evalEnvelope(age, 0.05, BADGE_POP);
      if (age >= envelopeDuration(BADGE_POP)) {
        this.badgePopStart = -1;
        this.badgeS = this.badge ? 1 : 0;
      }
    }
    if (
      this.noteWriteStart >= 0 &&
      this.elapsed >= this.noteWriteStart + this.noteWriteDuration
    ) {
      this.noteWriteStart = -1;
      this.noteWriteDuration = 0;
    }
    if (
      this.taskBellStart >= 0 &&
      this.elapsed >= this.taskBellStart + this.taskBellDuration
    ) {
      this.taskBellStart = -1;
      this.taskBellDuration = 0;
    }
    if (
      this.taskSnoozeStart >= 0 &&
      this.elapsed >= this.taskSnoozeStart + this.taskSnoozeDuration
    ) {
      this.taskSnoozeStart = -1;
      this.taskSnoozeDuration = 0;
    }
    if (
      this.taskCheckStart >= 0 &&
      this.elapsed >= this.taskCheckStart + this.taskCheckDuration
    ) {
      this.taskCheckStart = -1;
      this.taskCheckDuration = 0;
    }
    if (
      this.mailInHandStart >= 0 &&
      this.elapsed >= this.mailInHandStart + this.mailInHandDuration
    ) {
      this.mailInHandStart = -1;
      this.mailInHandDuration = 0;
    }
    if (
      this.taskSyncStart >= 0 &&
      this.elapsed >= this.taskSyncStart + this.taskSyncDuration
    ) {
      this.taskSyncStart = -1;
      this.taskSyncDuration = 0;
    }
    if (
      this.cloudBackupStart >= 0 &&
      this.elapsed >= this.cloudBackupStart + this.cloudBackupDuration
    ) {
      this.cloudBackupStart = -1;
      this.cloudBackupDuration = 0;
    }

    // Continuous active-state P1 motion
    const t = Math.max(0, this.elapsed - this.stateStart);
    let stateOx = 0;
    let stateOy = 0;
    let stateTilt = 0;
    let stateSx = 1;
    let stateSy = 1;
    switch (this.state) {
      case "idle":
        stateSy = 1 + Math.sin(t * 2.2) * 0.015;
        stateSx = 1 - Math.sin(t * 2.2) * 0.009;
        break;
      case "finished":
        stateOy = -Math.abs(Math.sin(t * 5.1)) * 0.036;
        stateSy = 1 + Math.abs(Math.sin(t * 5.1)) * 0.04;
        stateSx = 1 - Math.abs(Math.sin(t * 5.1)) * 0.023;
        stateTilt = Math.sin(t * 2.5) * 0.023;
        break;
      case "working":
        stateOy = Math.sin(t * 4.2) * 0.032;
        stateSy = 1 + Math.sin(t * 4.2) * 0.025;
        stateSx = 1 - Math.sin(t * 4.2) * 0.015;
        stateTilt = Math.sin(t * 2.1) * 0.018;
        break;
      case "thinking":
        stateOy = Math.sin(t * 2.4) * 0.022;
        stateTilt = Math.sin(t * 1.9) * 0.028;
        break;
      case "searching":
        stateTilt = Math.sin(t * 2.6) * 0.032;
        break;
      case "approval":
        stateOy = -Math.abs(Math.sin(t * 5.2)) * 0.085;
        stateSy = 1 + Math.abs(Math.sin(t * 5.2)) * 0.03;
        stateSx = 1 - Math.abs(Math.sin(t * 5.2)) * 0.02;
        break;
      case "ratelimit":
        stateOx = Math.sin(t * 24) * 0.014;
        stateSy = 1 + Math.sin(t * 3.4) * 0.032;
        stateSx = 1 - Math.sin(t * 3.4) * 0.018;
        break;
      case "sleeping":
        stateSy = 1 + Math.sin(t * 1.8) * 0.042;
        stateSx = 1 - Math.sin(t * 1.8) * 0.024;
        break;
      case "dizzy":
        stateTilt = Math.sin(t * 4.2 + 0.85) * 0.075;
        break;
    }

    if (this.carryStart >= 0) {
      const fade = Math.exp(
        -(this.elapsed - this.carryStart) * POSE_CARRY_RATE,
      );
      if (fade < 0.01) this.carryStart = -1;
      else {
        stateOx += this.carry.ox * fade;
        stateOy += this.carry.oy * fade;
        stateTilt += this.carry.tilt * fade;
        stateSx += this.carry.sx * fade;
        stateSy += this.carry.sy * fade;
      }
    }
    this.lastStatePose = {
      ox: stateOx,
      oy: stateOy,
      tilt: stateTilt,
      sx: stateSx - 1,
      sy: stateSy - 1,
    };

    if (this.idleAction) {
      const age = this.elapsed - this.idleActionStart;
      switch (this.idleAction) {
        case "stretch":
          gestureSy *= evalEnvelope(age, 1, [
            [0.38, 1.19],
            [0.24, 1.15],
            [0.18, 0.89],
            [0.28, 1],
          ]);
          gestureSx *= 1 - (gestureSy - 1) * 0.65;
          break;
        case "sneeze":
          gestureSy *= evalEnvelope(age, 1, [
            [0.29, 1.14],
            [0.1, 0.79],
            [0.24, 1.08],
            [0.25, 1],
          ]);
          gestureOy += evalEnvelope(age, 0, [
            [0.32, 0.04],
            [0.14, -0.21],
            [0.42, 0],
          ]);
          gestureOx +=
            Math.sin(age * 55) *
            evalEnvelope(age, 0, [
              [0.28, 0.02],
              [0.14, 0.09],
              [0.25, 0],
            ]);
          break;
        case "nap":
          gestureTilt += evalEnvelope(age, 0, [
            [0.5, 0.2],
            [0.7, 0.2],
            [0.14, -0.13],
            [0.5, 0],
          ]);
          gestureOy += evalEnvelope(age, 0, [
            [0.5, 0.13],
            [0.7, 0.13],
            [0.14, -0.14],
            [0.5, 0],
          ]);
          break;
        case "look":
          gestureTilt += evalEnvelope(age, 0, [
            [0.35, -0.12],
            [0.45, 0.12],
            [0.45, 0],
          ]);
          break;
        case "thought":
          gestureTilt += evalEnvelope(age, 0, [
            [0.32, -0.16],
            [0.61, -0.16],
            [0.45, 0],
          ]);
          break;
        case "hiccup":
          gestureOy += evalEnvelope(age, 0, [
            [0.09, -0.13],
            [0.18, 0],
            [0.08, -0.09],
            [0.27, 0],
          ]);
          break;
      }
    }
    this.ox = gestureOx + stateOx;
    this.oy = gestureOy + stateOy;
    this.animTilt = gestureTilt + stateTilt;
    this.animSx = gestureSx * stateSx;
    this.animSy = gestureSy * stateSy;

    if (this.isMini) this.updateMiniBehavior(t);
    else this.updateMood(step);
    this.updateSecondaryPhysics(step);

    if (this.particles.length > 0) {
      const alive: Particle[] = [];
      for (const p of this.particles) {
        const age = p.age + step;
        if (age >= p.life) continue;
        if (age > 0) {
          p.x += p.vx * step;
          p.y += p.vy * step;
        }
        p.age = age;
        alive.push(p);
      }
      this.particles = alive;
    }
  }

  /** Starts an idle action on demand; returns false while the engine is in a protected state. */
  triggerIdleAction(action?: IdleAction) {
    if (!CALM_STATES.has(this.state)) return false;
    const selected = action ?? this.pickIdleAction();
    if (!selected) return false;
    this.idlePreviousAction = selected;
    this.idleAction = selected;
    this.idleActionStart = this.elapsed;
    this.idleActionDuration = IDLE_ACTIONS[selected].duration;
    this.markBusyFor(this.idleActionDuration);
    if (isMascotStaticMotion()) {
      this.idleExpression =
        selected === "double-blink" || selected === "sneeze"
          ? "closed"
          : IDLE_ACTIONS[selected].eyes;
      this.idleExpressionUntil =
        this.elapsed + Math.min(1.2, this.idleActionDuration);
      this.blink();
      return true;
    }
    switch (selected) {
      case "yawn":
        this.triggerEmote("yawn", 1.25);
        break;
      case "stretch":
        break;
      case "look":
        break;
      case "double-blink":
        this.blink();
        this.idleSecondBlinkAt = this.elapsed + 0.28;
        break;
      case "sneeze":
        break;
      case "nap":
        this.idleExpression = "tired";
        this.idleExpressionUntil = this.elapsed + 1.35;
        break;
      case "whistle":
        break;
      case "scratch":
        this.waveStart = this.elapsed;
        this.waveDuration = 0.75;
        break;
      case "hop":
        this.startHop(-0.14);
        this.squash();
        break;
      case "thought":
        break;
      case "hiccup":
        break;
      case "read":
        this.lookX = -0.7;
        break;
      case "compile":
        break;
      case "wave":
        this.waveStart = this.elapsed;
        this.waveDuration = 1.0;
        this.eyeOverride = "wink";
        this.eyeOverrideUntil = this.elapsed + 0.65;
        break;
      case "celebrate":
        this.startHop(-0.12);
        this.squash();
        this.emit("spark", 3);
        break;
      case "curious":
        this.lookX = 0.7;
        this.lookY = 0.25;
        break;
      case "relax":
        this.squash();
        break;
    }
    return true;
  }

  private pickIdleAction(): IdleAction {
    const favorites: Partial<Record<LumenCharacter, IdleAction>> = {
      claude: "read",
      "claude-desktop": "read",
      codex: "compile",
    };
    const options = Object.keys(IDLE_ACTIONS) as IdleAction[];
    const choices = options.filter((item) => item !== this.idlePreviousAction);
    const favorite = favorites[this.character];
    const total = choices.reduce(
      (sum, item) => sum + (item === favorite ? 3 : 1),
      0,
    );
    let pick = Math.random() * total;
    for (const item of choices) {
      pick -= item === favorite ? 3 : 1;
      if (pick < 0) return item;
    }
    return choices[0] ?? "look";
  }

  private updateIdleBehavior(reduced: boolean) {
    if (!CALM_STATES.has(this.state)) {
      this.idleAction = null;
      this.idleActionStart = -1;
      this.idleExpression = null;
      this.idleSecondBlinkAt = -1;
      return;
    }
    if (this.elapsed >= this.idleNextAt && this.elapsed >= this.busyUntil) {
      this.triggerIdleAction();
      this.idleNextAt = this.elapsed + 8 + Math.random() * 12;
    }
    if (this.idleSecondBlinkAt >= 0 && this.elapsed >= this.idleSecondBlinkAt) {
      this.idleSecondBlinkAt = -1;
      this.blink();
    }
    if (
      this.idleActionStart >= 0 &&
      this.elapsed >= this.idleActionStart + this.idleActionDuration
    ) {
      this.idleAction = null;
      this.idleActionStart = -1;
      this.idleExpression = null;
      this.lookX = this.lookY = 0;
    }
    if (
      reduced &&
      this.idleExpressionUntil > 0 &&
      this.elapsed >= this.idleExpressionUntil
    ) {
      this.idleExpression = null;
      this.idleExpressionUntil = 0;
    }
  }

  private easeLevel(curr: number, target: number, k: number) {
    const next = curr + (target - curr) * k;
    return target === 0 && Math.abs(next) < 0.002 ? 0 : next;
  }

  private updateMiniBehavior(t: number) {
    // Discreet idle breathe even when idle, autonomous wandering look, and periodic permanentEmote actions.
    if (this.state === "idle") {
      this.animSy *= 1 + Math.sin(t * 2.2) * 0.04;
      this.animSx *= 1 - Math.sin(t * 2.2) * 0.022;
    }
    if (this.elapsed >= this.miniLookNext) {
      this.miniLook = {
        x: -0.85 + Math.random() * 1.7,
        y: -0.5 + Math.random() * 0.9,
      };
      this.miniLookNext = this.elapsed + 0.7 + Math.random() * 1.4;
    }
    if (this.permanentEmote && this.elapsed >= this.miniNextBehavior) {
      switch (this.permanentEmote) {
        case "happy":
          this.startHop(-0.18);
          this.squash();
          break;
        case "annoyed":
          this.startShake();
          break;
        case "wink":
          this.eyeOverride = "wink";
          this.eyeOverrideUntil = this.elapsed + 0.55;
          this.waveStart = this.elapsed;
          this.waveDuration = 0.6;
          break;
        case "love":
          this.emit("heart", 2);
          this.waveStart = this.elapsed;
          this.waveDuration = 0.75;
          break;
      }
      this.miniNextBehavior = this.elapsed + 2.4 + Math.random() * 1.4;
    }
  }

  private updateMood(step: number) {
    const shows = MOOD_ACTIVE_STATES.has(this.state);
    const calm = CALM_STATES.has(this.state);
    const target = this.moodTarget;
    const k = 1 - 0.25 ** step;
    this.moodBusy = this.easeLevel(this.moodBusy, shows ? target.busy : 0, k);
    this.moodHot = this.easeLevel(this.moodHot, shows ? target.hot : 0, k);
    this.moodFull = this.easeLevel(this.moodFull, shows ? target.full : 0, k);
    this.moodDisk = this.easeLevel(
      this.moodDisk,
      shows ? (target.disk ?? 0) : 0,
      k,
    );
    this.moodTired = this.easeLevel(this.moodTired, calm ? target.tired : 0, k);
    const sleeping = calm && target.asleep;
    const effectiveVital = shows
      ? resolveVitalAnimation({
          state: this.state,
          mood: target,
        })
      : "none";
    this.vitalAnim = effectiveVital;

    if (this.moodFull > 0.01) {
      const throb = Math.sin(this.elapsed * 3.8) * 0.025 * this.moodFull;
      this.animSx *= 1 + 0.1 * this.moodFull + throb;
      this.animSy *= 1 - 0.055 * this.moodFull - throb * 0.7;
    }

    if (this.moodDisk > 0.05) {
      this.animTilt += Math.sin(this.elapsed * 3.4) * 0.055 * this.moodDisk;
      this.oy += Math.sin(this.elapsed * 6.8) * 0.014 * this.moodDisk;
    }

    if (effectiveVital === "effort") {
      this.animTilt += Math.sin(this.elapsed * 4.5) * 0.035;
      this.animSx *= 1 + Math.sin(this.elapsed * 5.2) * 0.025;
      this.animSy *= 1 - Math.sin(this.elapsed * 5.2) * 0.02;
    }

    if (this.moodBusy > 0.02 || !this.moodHop.landed) {
      let hop = this.moodHop;
      const p =
        hop.duration > 0
          ? Math.min(1, (this.elapsed - hop.start) / hop.duration)
          : 1;
      if (p >= 1) {
        if (!hop.landed) {
          hop.landed = true;
          this.squash();
        }
        if (
          this.moodBusy > 0.02 &&
          this.elapsed >= hop.start + hop.duration + hop.rest
        ) {
          this.moodHop = hop = nextHop(hop, this.moodBusy, this.elapsed);
        }
      }
      const q = Math.min(
        1,
        hop.duration > 0 ? (this.elapsed - hop.start) / hop.duration : 1,
      );
      const { x, lift, dir } = hopAt(hop, q);
      const amount = Math.min(1, this.moodBusy * 1.4);
      this.ox += x * amount;
      this.oy -= lift * amount;
      if (!hop.landed)
        this.animTilt += dir * 0.12 * Math.sin(Math.PI * q) * amount;
      const tremble = Math.min(1, this.moodBusy * 1.3);
      this.stressTremble =
        tremble > 0.01
          ? {
              x: Math.sin(this.elapsed * 63) * 0.012 * tremble,
              y: Math.cos(this.elapsed * 51) * 0.01 * tremble,
            }
          : { x: 0, y: 0 };
      this.ox += this.stressTremble.x;
      this.oy += this.stressTremble.y;
    } else {
      this.stressTremble = { x: 0, y: 0 };
    }

    if (this.elapsed >= this.nextMoodDrop) {
      if (this.moodBusy > 0.4) {
        this.moodDrops.push(throwDrop(this.elapsed, this.ox, this.oy));
        this.nextMoodDrop = this.elapsed + 0.22 + Math.random() * 0.2;
      } else if (this.moodHot > 0.6) {
        this.moodDrops.push(throwDrop(this.elapsed, this.ox, this.oy));
        this.nextMoodDrop = this.elapsed + 0.6 + Math.random() * 0.45;
      } else {
        this.nextMoodDrop = this.elapsed + 0.3;
      }
      if (this.moodDrops.length > 24) this.moodDrops.shift();
    }
    if (this.moodDrops.length > 0) {
      this.moodDrops = this.moodDrops.filter((d) => !dropGone(d, this.elapsed));
    }

    if (sleeping) {
      this.moodEye = "closed";
      if (this.elapsed >= this.nextMoodYawn) {
        this.emit("z", 1);
        this.nextMoodYawn = this.elapsed + 1.6;
      }
    } else if (this.moodTired > 0.5) {
      this.moodEye = "tired";
      if (this.elapsed >= this.nextMoodYawn) {
        if (this.nextMoodYawn > 0) this.triggerEmote("yawn", 1.2);
        this.nextMoodYawn = this.elapsed + 24;
      }
    } else {
      this.moodEye = null;
    }
  }

  private updateSecondaryPhysics(step: number) {
    if (step <= 0) return;
    const oxVel = (this.ox - this.prevOx) / step;
    const oyVel = (this.oy - this.prevOy) / step;
    const dRoll = this.roll - this.prevRoll;
    const rollVel = Math.abs(dRoll) > Math.PI ? 0 : dRoll / step;
    const clamp1 = (v: number) => Math.max(-1, Math.min(1, v));
    const tDx = clamp1(
      -oxVel * 0.45 - this.lookX * 0.35 - this.animTilt * 2 + rollVel * 0.12,
    );
    const tDy = clamp1(oyVel * 0.5 + this.lookY * 0.25);
    this.physVx += (60 * (tDx - this.physDx) - 9 * this.physVx) * step;
    this.physVy += (60 * (tDy - this.physDy) - 9 * this.physVy) * step;
    this.physDx = clamp1(this.physDx + this.physVx * step);
    this.physDy = clamp1(this.physDy + this.physVy * step);
    if (
      Math.abs(tDx) < 0.002 &&
      Math.abs(this.physDx) < 0.004 &&
      Math.abs(this.physVx) < 0.01
    ) {
      this.physDx = 0;
      this.physVx = 0;
    }
    if (
      Math.abs(tDy) < 0.002 &&
      Math.abs(this.physDy) < 0.004 &&
      Math.abs(this.physVy) < 0.01
    ) {
      this.physDy = 0;
      this.physVy = 0;
    }
    this.prevOx = this.ox;
    this.prevOy = this.oy;
    this.prevRoll = this.roll;
  }

  applyDance(ctx: CanvasRenderingContext2D, width: number, height: number) {
    if (isMascotStaticMotion() || this.dancingLevel <= 0.001) return;
    const radius = Math.min(width, height) * 0.34;
    const dance = danceTransform(this.elapsed, this.dancingLevel, radius);
    const x = width / 2 + dance.dx;
    const y = height / 2 + this.particleOverhang / 2 + dance.dy;
    ctx.translate(x, y);
    ctx.rotate(dance.rotate);
    ctx.scale(dance.sx, dance.sy);
    ctx.translate(-x, -y);
  }

  draw(ctx: CanvasRenderingContext2D, width: number, height: number) {
    if (this.tryDrawV3(ctx, width, height)) return;
    // The caller's transform is the pixel ratio; the character then draws at `width / 96` of it (and a bit less in the bar).
    const dpr = Math.max(1, ctx.getTransform?.()?.a ?? 1);
    const unit =
      (width / 96) *
      (!this.isMini && this.particleOverhang > 0 && width <= 36 ? 0.88 : 1);
    deviceUnit = dpr * unit;
    withStrokeFloor(ctx, MIN_STROKE_CSS / unit, () =>
      this.paintCharacter(ctx, width, height),
    );
  }

  private tryDrawV3(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
  ): boolean {
    const mascots = ensureMascotsModule();
    if (!mascots) return false;
    const prefs = mascots.getMascotPreferences();
    if (prefs.style !== "v3") return false;
    const source = mascots.sharedMascotCache.request(this.character);
    if (!source) return false;

    const def = mascots.getMascotDefinition(this.character);
    const reduced = isMascotStaticMotion(prefs);
    const subtle = prefs.motion === "subtle" || prefs.motion === "reduced";
    const compact = this.isMini || width <= 42;
    const speed = subtle ? 0.72 : 1;

    let frameIndex = def.idleFrame;
    if (!reduced) {
      let clip = mascots.getClipForState(def, this.state);
      let clipTimeMs = 0;

      if (this.state === "idle") {
        if (prefs.idleAnimations && this.idleAction !== null) {
          clip = def.clips.idleGesture ?? clip;
          clipTimeMs = Math.max(0, this.elapsed - this.idleActionStart) * 1000;
        } else if (
          prefs.idleAnimations &&
          this.elapsed < this.idleExpressionUntil
        ) {
          clip = def.clips.idleGesture ?? clip;
          clipTimeMs = (this.elapsed + this.v3PhaseOffset) * 1000;
        } else {
          clip = def.clips.idle;
          clipTimeMs = 0;
        }
      } else if (this.state === "finished") {
        if (prefs.completionReactions) {
          clip = def.clips.finished ?? clip;
          clipTimeMs = Math.max(0, this.elapsed - this.stateStart) * 1000;
        } else {
          clip = def.clips.idle;
          clipTimeMs = 0;
        }
      } else {
        const phaseMs =
          this.state === "working" ||
          this.state === "thinking" ||
          this.state === "searching" ||
          this.state === "sleeping"
            ? this.v3PhaseOffset * 1000
            : 0;
        clipTimeMs =
          Math.max(0, this.elapsed - this.stateStart) * 1000 + phaseMs;
      }

      const resolved = mascots.resolveClipFrame(clip, clipTimeMs, speed);
      frameIndex = resolved.frameIndex;
    }

    const baseSize = Math.min(width, height);
    const { cx, cy, drawSize } = resolveV3Placement({
      width,
      height,
      particleOverhang: this.particleOverhang,
      compact,
      ox: this.ox,
      oy: this.oy,
      reduced,
    });

    // Subtle breathing only in full motion mode (never replaces frame-by-frame animation).
    const breath =
      !reduced && prefs.motion === "full" && this.state === "idle"
        ? 1 + Math.sin((this.elapsed + this.v3PhaseOffset) * 2.1) * 0.015
        : 1;
    const rot = reduced ? 0 : (this.tilt + this.roll + this.animTilt) * 0.65;

    ctx.save();
    if (!reduced && !this.isMini && this.vitalAnim === "high_temp") {
      const grad = ctx.createRadialGradient(
        cx,
        cy,
        drawSize * 0.1,
        cx,
        cy,
        drawSize * 0.68,
      );
      grad.addColorStop(
        0,
        `rgba(255,92,61,${0.28 * Math.max(0.4, this.moodHot)})`,
      );
      grad.addColorStop(1, "rgba(255,92,61,0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, drawSize * 0.68, 0, Math.PI * 2);
      ctx.fill();
    }

    mascots.drawV3SpriteFrame(ctx, source, def, {
      x: cx,
      y: cy,
      size: drawSize,
      frameIndex,
      rotation: rot,
      scaleX: breath * (reduced ? 1 : this.es * this.animSx),
      scaleY: (2 - breath) * (reduced ? 1 : this.es * this.animSy),
      compactBoost: compact,
    });

    if (!reduced && !this.isMini && this.vitalAnim !== "none") {
      this.drawCompactVitalOverlay(ctx, cx, cy, drawSize, this.vitalAnim);
    }

    // Preserve accessible state badge indicator in the corner (does not hide character art).
    if (this.badge && this.badgeS > 0.02) {
      const br = Math.max(
        compact ? 3.2 : 5,
        baseSize * (compact ? 0.12 : 0.095),
      );
      const bx = cx + drawSize * 0.36;
      const by = cy - drawSize * 0.34;
      ctx.save();
      ctx.translate(bx, by);
      ctx.scale(this.badgeS, this.badgeS);
      ctx.beginPath();
      ctx.arc(0, 0, br, 0, Math.PI * 2);
      ctx.fillStyle = rgbCss(this.badge.color);
      ctx.fill();
      ctx.lineWidth = Math.max(1.2, br * 0.28);
      ctx.strokeStyle = "#0b0c14";
      ctx.stroke();
      ctx.restore();
    }

    if (!reduced && !this.isMini && this.particles.length > 0) {
      const scale = width / 96;
      ctx.save();
      ctx.translate((width - 96 * scale) / 2, (height - 96 * scale) / 2);
      ctx.scale(scale, scale);
      this.drawParticles(ctx);
      ctx.restore();
    }

    ctx.restore();
    return true;
  }

  private paintCharacter(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
  ) {
    const cfg = this.cfg ?? BOT_STATES.idle;
    const reduced = isMascotStaticMotion();
    const emote =
      !reduced && this.elapsed < this.emoteUntil ? this.emote : null;
    const activeMoodEye = !reduced && cfg.eyes === "pill" ? this.moodEye : null;
    const idleAge = this.elapsed - this.idleActionStart;
    const idleEyes: EyeShape | null =
      this.idleAction === "compile"
        ? idleAge >= 1.1
          ? "happy"
          : "pill"
        : this.idleAction === "nap" && !reduced
          ? idleAge < 0.42
            ? "tired"
            : idleAge < 1.2
              ? "closed"
              : idleAge < 1.57
                ? "wide"
                : null
          : this.idleAction === "sneeze" && !reduced && idleAge < 0.52
            ? "closed"
            : null;
    const eyes =
      idleEyes ??
      (this.idleExpression && this.elapsed < this.idleExpressionUntil
        ? this.idleExpression
        : this.elapsed < this.eyeOverrideUntil && this.eyeOverride
          ? this.eyeOverride
          : emote
            ? EMOTE_EYE[emote]
            : (activeMoodEye ?? cfg.eyes));
    const eyeOpen = reduced ? 1 : this.eyeOpen;
    const sleepingEyes =
      this.state === "sleeping" || activeMoodEye === "closed";
    const mouth: MouthShape =
      this.idleAction === "whistle" ||
      this.idleAction === "hiccup" ||
      (this.idleAction === "sneeze" && idleAge < 0.55)
        ? "o"
        : emote === "surprised" ||
            emote === "yawn" ||
            (reduced &&
              this.idleAction === "yawn" &&
              this.elapsed < this.idleExpressionUntil)
          ? "o"
          : emote === "happy" || emote === "proud"
            ? "wideSmile"
            : emote === "annoyed"
              ? "flat"
              : cfg.mouth;
    const scale = width / 96;
    const sx = reduced ? 1 : this.animSx;
    const sy = reduced ? 1 : this.animSy;
    const baseGaze = reduced ? cfg.gaze : this.gazeBase;
    const stateTilt =
      (reduced ? cfg.tilt : this.tiltBase) + (reduced ? 0 : this.animTilt);

    const compact = this.isMini || width <= 42;
    // Em barra compacta/fechada com overhang, reduz levemente a escala para manter cabeça e destaques dentro do recorte vertical.
    const barFit =
      !this.isMini && this.particleOverhang > 0 && width <= 36 ? 0.88 : 1;

    ctx.save();
    ctx.translate(
      (width - 96 * scale) / 2,
      (height - 96 * scale + this.particleOverhang) / 2,
    );
    ctx.scale(scale, scale);

    ctx.save();
    const clampedOy =
      compact && this.particleOverhang > 0
        ? Math.max(-0.14, Math.min(0.1, this.oy))
        : this.oy;
    ctx.translate(
      48 + (reduced ? 0 : this.ox * 32),
      49 + (reduced ? 0 : clampedOy * 32),
    );
    ctx.rotate(stateTilt + this.tilt + this.roll);
    ctx.scale(sx * this.es * barFit, sy * this.es * barFit);
    ctx.translate(-48, -49);

    const fill = this.bodyColor ?? CHARACTER_COLOR[this.character];
    const face = CHARACTER_FACE[this.character];
    const motionTime = reduced
      ? 0
      : Math.max(0, this.elapsed - this.stateStart);
    const miniGaze =
      !reduced && this.isMini && this.lookX === 0 && this.lookY === 0
        ? this.miniLook
        : null;
    const gaze: readonly [number, number] =
      !reduced && this.idleAction === "thought"
        ? [2.8, -3.4]
        : !reduced && this.idleAction === "look"
          ? [
              evalEnvelope(idleAge, 0, [
                [0.35, -4],
                [0.45, 4],
                [0.45, 0],
              ]),
              0,
            ]
          : !reduced && this.idleAction === "read"
            ? [Math.sin(idleAge * 6) * 2.8, 2]
            : !reduced && this.state === "searching"
              ? [
                  Math.cos(motionTime * 2.6) * 2.8 + this.lookX * 0.8,
                  -0.5 - this.lookY * 0.8,
                ]
              : !reduced && this.state === "thinking"
                ? [
                    baseGaze[0] +
                      Math.sin(motionTime * 2.1) * 0.9 +
                      this.lookX * 1.4,
                    baseGaze[1] +
                      Math.cos(motionTime * 1.7) * 0.4 -
                      this.lookY * 1.4,
                  ]
                : [
                    baseGaze[0] + (miniGaze ? miniGaze.x : this.lookX) * 2,
                    baseGaze[1] - (miniGaze ? miniGaze.y : this.lookY) * 2,
                  ];
    const spiralPhase =
      !reduced && this.state === "dizzy" ? motionTime * 4.5 : 0;

    this.drawCharacter(ctx, fill, reduced);
    if (!reduced && !this.isMini && this.moodHot > 0.01 && this.morph < 0.5) {
      const grad = ctx.createRadialGradient(48, 55, 6, 48, 52, 30);
      grad.addColorStop(0, `rgba(255,92,61,${0.32 * this.moodHot})`);
      grad.addColorStop(1, "rgba(255,92,61,0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(48, 52, 30, 0, Math.PI * 2);
      ctx.fill();
    }
    const isClaude =
      this.character === "claude" || this.character === "claude-desktop";
    const quietClaudeFace = isClaude && eyes === "pill" && mouth === "smile";
    if (quietClaudeFace) {
      ctx.fillStyle = rgbCss(INK);
      const height = Math.max(2, 11 * eyeOpen);
      for (const x of [33, 63]) {
        roundedRect(
          ctx,
          x + gaze[0] - 2.7,
          47 + gaze[1] - height / 2,
          5.4,
          height,
          0.8,
        );
        ctx.fill();
      }
    } else if (this.character === "codex" && this.state === "working") {
      const phase = reduced ? 0 : motionTime * 5;
      curve(ctx, 33, 57, 37, 51, 41, 45, 5, MEMORY_VIOLET);
      curve(ctx, 54, 52, 59, 52, 64, 52, 5, MEMORY_VIOLET);
      if (Math.cos(phase) > 0)
        curve(ctx, 59, 47, 59, 52, 59, 57, 4, MEMORY_VIOLET);
    } else {
      this.drawEyes(
        ctx,
        eyes,
        gaze,
        sleepingEyes,
        face,
        spiralPhase,
        eyeOpen,
        compact,
      );
    }
    if (
      (this.character === "codex" || (isClaude && !quietClaudeFace)) &&
      !compact
    )
      this.drawBlush(ctx, face);
    if (!quietClaudeFace || this.morph > 0.1 || this.isChewing)
      this.drawMouth(ctx, mouth, face, compact);
    if (
      !reduced &&
      this.idleAction &&
      (!compact ||
        this.idleAction === "thought" ||
        this.idleAction === "compile")
    )
      this.drawIdleDetail(ctx, idleAge);
    this.drawStateAccent(ctx, motionTime, compact);
    if (!reduced) this.drawLeavingAccent(ctx, compact);
    if (
      !reduced &&
      this.noteWriteStart >= 0 &&
      this.elapsed < this.noteWriteStart + this.noteWriteDuration
    ) {
      this.drawNoteWriteGesture(ctx, compact);
    }
    if (
      !reduced &&
      this.taskBellStart >= 0 &&
      this.elapsed < this.taskBellStart + this.taskBellDuration
    ) {
      this.drawTaskBellGesture(ctx, compact);
    }
    if (
      !reduced &&
      this.taskSnoozeStart >= 0 &&
      this.elapsed < this.taskSnoozeStart + this.taskSnoozeDuration
    ) {
      this.drawTaskSnoozeGesture(ctx, compact);
    }
    if (
      !reduced &&
      this.taskCheckStart >= 0 &&
      this.elapsed < this.taskCheckStart + this.taskCheckDuration
    ) {
      this.drawTaskCheckGesture(ctx, compact);
    }
    if (
      !reduced &&
      this.mailInHandStart >= 0 &&
      this.elapsed < this.mailInHandStart + this.mailInHandDuration
    ) {
      this.drawMailInHandGesture(ctx, compact);
    }
    if (
      !reduced &&
      this.taskSyncStart >= 0 &&
      this.elapsed < this.taskSyncStart + this.taskSyncDuration
    ) {
      this.drawTaskSyncGesture(ctx, compact);
    }
    if (
      !reduced &&
      this.cloudBackupStart >= 0 &&
      this.elapsed < this.cloudBackupStart + this.cloudBackupDuration
    ) {
      this.drawCloudBackupGesture(ctx, compact);
    }
    if (!reduced && this.particles.length > 0) this.drawParticles(ctx);
    ctx.restore();

    if (!reduced && !this.isMini && this.morph < 0.3) this.drawMoodExtras(ctx);
    ctx.restore();
  }

  private drawMoodExtras(ctx: CanvasRenderingContext2D) {
    for (const drop of this.moodDrops) {
      const age = this.elapsed - drop.born;
      if (age < 0) continue;
      const at = dropAt(drop, age);
      const alpha =
        drop.alpha *
        Math.min(1, age / 0.06) *
        Math.min(1, Math.max(0, (1.05 - at.y) / 0.25));
      this.drawSweatDrop(
        ctx,
        48 + at.x * 28,
        49 + at.y * 28,
        drop.size * 3.6,
        alpha,
      );
    }
    if (this.moodFull > 0.15) {
      this.drawMemoryGauge(ctx, this.moodFull);
    }
    if (this.moodDisk > 0.15) {
      this.drawDiskBoxes(ctx, this.moodDisk);
    }
    if (this.moodBusy > 0.35 || this.vitalAnim === "high_cpu") {
      this.drawCpuSparks(ctx, Math.max(0.5, this.moodBusy));
    }
    if (this.moodHot > 0.5) {
      const strength = (this.moodHot - 0.5) * 2;
      ctx.save();
      ctx.strokeStyle = "rgb(255,140,77)";
      ctx.lineWidth = 2.1;
      ctx.lineCap = "round";
      for (let i = 0; i < 3; i++) {
        const wave = heatWave(i, this.elapsed, 48, 49, 28, 30);
        ctx.globalAlpha = strength * wave.opacity;
        ctx.beginPath();
        wave.points.forEach(([px, py], idx) => {
          if (idx) ctx.lineTo(px, py);
          else ctx.moveTo(px, py);
        });
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawMemoryGauge(ctx: CanvasRenderingContext2D, level: number) {
    const alpha = Math.min(1, (level - 0.15) / 0.25);
    const critical = level > 0.72;
    const pulse = critical
      ? 0.55 + 0.45 * Math.abs(Math.sin(this.elapsed * 5.2))
      : 1;
    ctx.save();
    ctx.globalAlpha *= alpha;

    // Pinos superiores claros e dentes dourados de pente de memória RAM na base (legíveis sobre fundo escuro)
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    for (const px of [7.5, 13.5, 19.5]) {
      ctx.strokeStyle = rgbCss(SAND);
      ctx.beginPath();
      ctx.moveTo(px, 6.5);
      ctx.lineTo(px, 9.5);
      ctx.stroke();
      ctx.strokeStyle = rgbCss(APPROVAL_AMBER);
      ctx.beginPath();
      ctx.moveTo(px, 22.5);
      ctx.lineTo(px, 26);
      ctx.stroke();
    }

    roundedRect(ctx, 3.5, 9.5, 20, 13, 2.8);
    ctx.fillStyle = rgbCss(INK);
    ctx.fill();
    ctx.strokeStyle = rgbCss(critical ? ERROR_RED : SAND);
    ctx.lineWidth = 2;
    ctx.stroke();

    // Quatro blocos horizontais de uso de RAM (roxo -> vermelho no pico)
    const activeBars = Math.max(1, Math.min(4, Math.ceil(level * 4)));
    for (let i = 0; i < activeBars; i++) {
      const bx = 6 + i * 4.1;
      const isLast = i === 3;
      ctx.fillStyle =
        isLast && critical ? rgbCss(ERROR_RED, pulse) : rgbCss(MEMORY_VIOLET);
      roundedRect(ctx, bx, 12, 2.9, 8, 0.8);
      ctx.fill();
    }

    if (critical) {
      ctx.beginPath();
      ctx.arc(23.5, 9, 2.3, 0, Math.PI * 2);
      ctx.fillStyle = rgbCss(ERROR_RED, pulse);
      ctx.fill();
      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawCpuSparks(ctx: CanvasRenderingContext2D, level: number) {
    const pulse = 0.55 + 0.45 * Math.sin(this.elapsed * 18);
    ctx.save();
    ctx.strokeStyle = rgbCss(APPROVAL_AMBER, Math.min(1, level) * pulse);
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const side of [-1, 1]) {
      const bx = 48 + side * 34;
      const by = 44 + Math.sin(this.elapsed * 14 + side) * 4;
      ctx.beginPath();
      ctx.moveTo(bx, by - 8);
      ctx.lineTo(bx + side * 5, by - 2);
      ctx.lineTo(bx + side * 1, by + 1);
      ctx.lineTo(bx + side * 7, by + 8);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawDiskBoxes(ctx: CanvasRenderingContext2D, level: number) {
    const alpha = Math.min(1, (level - 0.15) / 0.25);
    const sway = Math.sin(this.elapsed * 4.2) * 1.6;
    ctx.save();
    ctx.globalAlpha *= alpha;
    // Pequenas caixas empilhadas + disco girando (representação original Lumen para HD alto).
    const boxes: readonly [number, number, number][] = [
      [70 + sway, 68, 12],
      [73 - sway * 0.5, 57, 10],
    ];
    for (const [bx, by, bs] of boxes) {
      roundedRect(ctx, bx, by, bs, bs * 0.85, 2);
      ctx.fillStyle = rgbCss(APPROVAL_AMBER);
      ctx.fill();
      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    const dx = 82;
    const dy = 74;
    ctx.beginPath();
    ctx.arc(dx, dy, 6.2, 0, Math.PI * 2);
    ctx.fillStyle = rgbCss(CLAUDE_WHITE);
    ctx.fill();
    ctx.strokeStyle = rgbCss(INK);
    ctx.lineWidth = 1.5;
    ctx.stroke();
    const ang = this.elapsed * 5;
    ctx.beginPath();
    ctx.moveTo(dx, dy);
    ctx.lineTo(dx + Math.cos(ang) * 4.5, dy + Math.sin(ang) * 4.5);
    ctx.strokeStyle = rgbCss(INK);
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();
  }

  private drawCompactVitalOverlay(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    drawSize: number,
    anim: CharacterVitalAnim,
  ) {
    const r = drawSize * 0.5;
    ctx.save();
    if (anim === "high_cpu") {
      const pulse = 0.5 + 0.5 * Math.sin(this.elapsed * 16);
      ctx.strokeStyle = rgbCss(APPROVAL_AMBER, 0.75 * pulse + 0.2);
      ctx.lineWidth = Math.max(1.2, drawSize * 0.055);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (const side of [-1, 1]) {
        const sx = cx + side * (r * 0.96);
        const sy = cy - r * 0.12 + Math.sin(this.elapsed * 13 + side) * 1.4;
        ctx.beginPath();
        ctx.moveTo(sx, sy - r * 0.28);
        ctx.lineTo(sx + side * r * 0.16, sy - r * 0.05);
        ctx.lineTo(sx + side * r * 0.04, sy + r * 0.05);
        ctx.lineTo(sx + side * r * 0.2, sy + r * 0.26);
        ctx.stroke();
      }
    } else if (anim === "high_temp") {
      ctx.strokeStyle = "rgba(255,140,77,0.85)";
      ctx.lineWidth = Math.max(1.1, drawSize * 0.05);
      ctx.lineCap = "round";
      // Mild heat holds the waves still (a fixed phase), so the loop can rest; strong heat keeps waving.
      const wave = this.moodTarget.hot <= MILD_HEAT_MAX ? 0 : this.elapsed * 4;
      for (let i = -1; i <= 1; i++) {
        const phase = wave + i * 1.4;
        const wx = cx + i * r * 0.36;
        const wy = cy - r * 0.88;
        ctx.beginPath();
        ctx.moveTo(wx, wy + r * 0.12);
        ctx.quadraticCurveTo(
          wx + Math.sin(phase) * r * 0.1,
          wy,
          wx,
          wy - r * 0.14,
        );
        ctx.stroke();
      }
    } else if (anim === "high_ram") {
      ctx.strokeStyle = rgbCss(MEMORY_VIOLET, 0.85);
      ctx.lineWidth = Math.max(1.1, drawSize * 0.05);
      ctx.lineCap = "round";
      const wob = Math.sin(this.elapsed * 6) * r * 0.08;
      ctx.beginPath();
      ctx.arc(cx, cy - r * 0.88, r * 0.26, Math.PI * 1.08, Math.PI * 1.92);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.32, cy - r * 0.72 + wob);
      ctx.lineTo(cx - r * 0.16, cy - r * 0.82 - wob);
      ctx.moveTo(cx + r * 0.16, cy - r * 0.82 + wob);
      ctx.lineTo(cx + r * 0.32, cy - r * 0.72 - wob);
      ctx.stroke();
    } else if (anim === "high_disk") {
      const bx = cx + r * 0.62;
      const by = cy + r * 0.42;
      const bs = Math.max(4, drawSize * 0.24);
      roundedRect(ctx, bx - bs / 2, by - bs / 2, bs, bs * 0.82, 1.5);
      ctx.fillStyle = rgbCss(APPROVAL_AMBER);
      ctx.fill();
      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = 1;
      ctx.stroke();
    } else if (anim === "effort") {
      const dropY = cy - r * 0.45 + ((this.elapsed * 10) % 6) * 0.8;
      ctx.fillStyle = "rgba(120,200,255,0.9)";
      ctx.beginPath();
      ctx.arc(
        cx + r * 0.82,
        dropY,
        Math.max(1.8, drawSize * 0.08),
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
    ctx.restore();
  }

  private drawCharacter(
    ctx: CanvasRenderingContext2D,
    fill: RGB,
    reduced: boolean,
  ) {
    const lagX = reduced ? 0 : this.physDx;
    const lagY = reduced ? 0 : this.physDy;
    switch (this.character) {
      case "claude":
      case "claude-desktop":
        this.drawClaude(ctx, fill, lagY);
        break;
      case "codex":
        this.drawCodex(ctx, fill, lagX, lagY);
        break;
      case "chatgpt":
        this.drawChatGpt(ctx, fill);
        break;
      case "antigravity":
        this.drawAntigravity(ctx, fill, lagX, lagY, reduced ? 0 : this.elapsed);
        break;
      case "gemini":
        this.drawGemini(ctx, fill);
        break;
      case "opencode":
        this.drawOpenCode(ctx, fill);
        break;
      case "grok":
        this.drawGrok(ctx, fill, lagX, lagY);
        break;
      case "hermes":
        this.drawHermes(ctx, fill, lagX, lagY);
        break;
      case "orca":
        this.drawOrca(ctx, fill, lagX, lagY);
        break;
      case "youtube-music":
        this.drawYouTubeMusic(ctx, fill, lagX, lagY);
        break;
      case "mail":
        this.drawMail(ctx, fill);
        break;
      case "whatsapp":
        this.drawWhatsApp(ctx, fill, lagX, lagY);
        break;
      case "generic":
        this.drawGeneric(ctx, fill);
        break;
    }
  }

  private drawClaude(ctx: CanvasRenderingContext2D, fill: RGB, lagY = 0) {
    for (const [index, x] of [25, 36, 53, 64].entries()) {
      const step =
        this.state === "working" && !isMascotStaticMotion()
          ? Math.sin(this.elapsed * 10 + index * Math.PI) * 1.5
          : 0;
      roundedRect(ctx, x, 66 + lagY + step, 7, 13, 1.4);
      paintOutlinedShape(ctx, fill);
    }
    ctx.beginPath();
    ctx.moveTo(24, 28);
    ctx.lineTo(70, 28);
    ctx.quadraticCurveTo(76, 28, 76, 34);
    ctx.lineTo(76, 43);
    ctx.lineTo(85, 43);
    ctx.lineTo(85, 54);
    ctx.lineTo(76, 54);
    ctx.lineTo(72, 65);
    ctx.quadraticCurveTo(70, 69, 63, 69);
    ctx.lineTo(31, 69);
    ctx.quadraticCurveTo(24, 69, 22, 65);
    ctx.lineTo(19, 54);
    ctx.lineTo(10, 54);
    ctx.lineTo(10, 43);
    ctx.lineTo(19, 43);
    ctx.lineTo(19, 30);
    ctx.quadraticCurveTo(19, 28, 24, 28);
    ctx.closePath();
    paintOutlinedShape(ctx, fill);
    if (this.isMini || this.idleAction !== "read") return;
    const page = isMascotStaticMotion() ? 0 : Math.sin(this.elapsed * 8) * 5;
    ctx.beginPath();
    ctx.moveTo(28, 70);
    ctx.quadraticCurveTo(40, 64 + page, 48, 72);
    ctx.quadraticCurveTo(58, 64 - page, 68, 70);
    ctx.lineTo(67, 84);
    ctx.quadraticCurveTo(56, 79, 48, 87);
    ctx.quadraticCurveTo(39, 79, 29, 84);
    ctx.closePath();
    paintOutlinedShape(ctx, SAND);
    curve(ctx, 48, 73, 47, 78, 48, 84, 1.7, INK);
  }

  private drawCodex(
    ctx: CanvasRenderingContext2D,
    fill: RGB,
    lagX = 0,
    lagY = 0,
  ) {
    ctx.beginPath();
    ctx.moveTo(23, 76);
    ctx.bezierCurveTo(3, 75, 6, 43, 24, 43);
    ctx.bezierCurveTo(16, 24, 38, 16, 47, 28);
    ctx.bezierCurveTo(55, 10, 80, 20, 76, 43);
    ctx.bezierCurveTo(95, 44, 94, 75, 75, 77);
    ctx.quadraticCurveTo(49, 86, 23, 76);
    ctx.closePath();
    paintOutlinedShape(ctx, fill);
    if (this.isMini) return;
    roundedRect(ctx, 29, 74, 39, 13, 4);
    paintOutlinedShape(ctx, INK);
    ctx.fillStyle = rgbCss(SAND);
    ctx.font = "bold 11px monospace";
    ctx.fillText(this.state === "finished" ? "OK" : ">_", 40, 84);
    for (const side of [-1, 1]) {
      const compiling = this.idleAction === "compile";
      const compilingDone =
        compiling && this.elapsed - this.idleActionStart >= 1.1;
      const tapping =
        (this.state === "working" || (compiling && !compilingDone)) &&
        !isMascotStaticMotion();
      const tap = tapping ? Math.sin(this.elapsed * 15 + side * 1.5) * 3 : 0;
      const y =
        this.state === "finished" || (compilingDone && !isMascotStaticMotion())
          ? 54
          : 74 + tap;
      ctx.beginPath();
      ctx.arc(48 + side * 22 + lagX, y + lagY, 5, 0, Math.PI * 2);
      paintOutlinedShape(ctx, SAND);
    }
  }

  private drawBlush(ctx: CanvasRenderingContext2D, face: FaceLayout) {
    ctx.save();
    ctx.globalAlpha = 0.42;
    ctx.fillStyle = rgbCss(BLUSH);
    for (const x of [face.eyeLeftX - 5, face.eyeRightX + 5]) {
      ctx.beginPath();
      ctx.arc(x, face.eyeY + 10, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawIdleDetail(ctx: CanvasRenderingContext2D, age: number) {
    if (this.idleAction === "thought") {
      ctx.save();
      ctx.translate(77, 19 - Math.min(4, age * 8));
      const appear = evalEnvelope(age, 0.55, [
        [0.22, 1.12],
        [0.14, 1],
        [0.76, 1],
        [0.28, 0.55],
      ]);
      ctx.scale(appear, appear);
      roundedRect(ctx, -14, -9, 28, 16, 7);
      paintOutlinedShape(ctx, SAND);
      ctx.fillStyle = rgbCss(INK);
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.arc(
          -7 + i * 7,
          -1,
          Math.floor(age * 5) % 3 === i ? 2.15 : 1.5,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
      ctx.restore();
    } else if (this.idleAction === "whistle") {
      ctx.fillStyle = rgbCss(SAND);
      ctx.font = "bold 12px system-ui";
      ctx.fillText("♪", 68, 31 - age * 16);
    } else if (this.idleAction === "nap" && age > 0.48 && age < 1.2) {
      ctx.fillStyle = rgbCss(SAND);
      ctx.font = "bold 11px system-ui";
      ctx.fillText("z", 73 + age * 4, 33 - age * 13);
    } else if (this.idleAction === "compile") {
      const done = age >= 1.1;
      ctx.save();
      ctx.translate(76, 17);
      roundedRect(ctx, -16, -8, 32, 16, 4);
      paintOutlinedShape(ctx, INK);
      if (done) {
        ctx.beginPath();
        ctx.moveTo(-6, 0);
        ctx.lineTo(-2, 4);
        ctx.lineTo(7, -4);
        ctx.lineWidth = 3;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.strokeStyle = rgbCss(DONE_GREEN);
        ctx.stroke();
      } else {
        for (let i = 0; i < 4; i++) {
          roundedRect(ctx, -12 + i * 6, -2.5, 4.5, 5, 1);
          ctx.fillStyle = rgbCss(TEAL, age >= i * 0.25 ? 1 : 0.28);
          ctx.fill();
        }
      }
      ctx.restore();
    } else if (this.idleAction === "read") {
      ctx.strokeStyle = "rgba(20,18,45,.22)";
      ctx.lineWidth = 1.5;
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.moveTo(34, 31 + i * 4);
        ctx.lineTo(62, 31 + i * 4);
        ctx.stroke();
      }
    } else if (this.idleAction === "wave") {
      const sway = Math.sin(age * 10) * 6;
      ctx.save();
      ctx.strokeStyle = rgbCss(SAND);
      ctx.lineWidth = 2.6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(76, 36);
      ctx.quadraticCurveTo(84, 24 + sway * 0.5, 80 + sway * 0.5, 16);
      ctx.stroke();
      ctx.restore();
    } else if (this.idleAction === "celebrate") {
      star(ctx, 76, 18 - age * 8, 4.5, APPROVAL_AMBER);
      star(ctx, 20, 22 - age * 6, 3.5, DONE_GREEN);
    } else if (this.idleAction === "curious") {
      ctx.fillStyle = rgbCss(SAND);
      ctx.font = "bold 12px system-ui";
      ctx.fillText("?", 74, 24 - Math.sin(age * 4) * 3);
    } else if (this.idleAction === "relax") {
      ctx.save();
      ctx.strokeStyle = rgbCss(TEAL, 0.7);
      ctx.lineWidth = 1.8;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(48, 20, 8 + age * 4, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawChatGpt(ctx: CanvasRenderingContext2D, fill: RGB) {
    ctx.beginPath();
    ctx.arc(47, 48, 32, 1.18, 0.72, false);
    ctx.bezierCurveTo(74.5, 76, 73, 82, 68.5, 82);
    ctx.bezierCurveTo(64.5, 82, 61.5, 79.5, 59.19, 77.59);
    ctx.closePath();
    paintOutlinedShape(ctx, fill);
  }

  private drawAntigravity(
    ctx: CanvasRenderingContext2D,
    fill: RGB,
    lagX = 0,
    lagY = 0,
    elapsed = 0,
  ) {
    // Original floating comet creature: puffed crown, swept fins and a soft split tail.
    // The orbital stones carry the agent's gravity theme without drawing a product logo.
    ctx.beginPath();
    ctx.moveTo(29, 23);
    ctx.lineTo(67, 23);
    ctx.quadraticCurveTo(77, 23, 78, 36);
    ctx.lineTo(82, 57);
    ctx.quadraticCurveTo(80, 70, 68, 71);
    ctx.lineTo(68, 79);
    ctx.lineTo(58, 79);
    ctx.lineTo(55, 72);
    ctx.lineTo(39, 72);
    ctx.lineTo(36, 79);
    ctx.lineTo(26, 79);
    ctx.lineTo(26, 70);
    ctx.quadraticCurveTo(13, 68, 14, 55);
    ctx.lineTo(17, 36);
    ctx.quadraticCurveTo(19, 23, 29, 23);
    ctx.closePath();

    if (this.showsUpdateHint) {
      paintOutlinedShape(ctx, fill);
    } else {
      ctx.save();
      ctx.fillStyle = "rgba(0,0,0,0.28)";
      shadowOf(ctx);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.clip();
      const baseGrad = ctx.createLinearGradient(48, 12, 48, 82);
      baseGrad.addColorStop(0, "rgb(255,140,72)");
      baseGrad.addColorStop(0.24, "rgb(255,194,88)");
      baseGrad.addColorStop(0.27, "rgb(44,168,233)");
      baseGrad.addColorStop(0.5, "rgb(78,182,255)");
      baseGrad.addColorStop(1, "rgb(42,132,255)");
      ctx.fillStyle = baseGrad;
      ctx.fillRect(10, 10, 76, 76);

      const leftGreen = ctx.createRadialGradient(30, 33, 2, 30, 33, 20);
      leftGreen.addColorStop(0, "rgba(74,222,128,0.25)");
      leftGreen.addColorStop(1, "rgba(74,222,128,0)");
      ctx.fillStyle = leftGreen;
      ctx.fillRect(10, 10, 76, 76);

      const apexCoral = ctx.createRadialGradient(54, 19, 2, 54, 19, 17);
      apexCoral.addColorStop(0, "rgba(255,92,76,0.22)");
      apexCoral.addColorStop(1, "rgba(255,92,76,0)");
      ctx.fillStyle = apexCoral;
      ctx.fillRect(10, 10, 76, 76);
      ctx.restore();

      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = 3;
      ctx.lineJoin = "round";
      ctx.stroke();
    }

    const compact = this.isMini;
    const phase =
      this.state === "working"
        ? elapsed * 3.8
        : this.state === "finished"
          ? elapsed * 5.2
          : this.state === "thinking"
            ? elapsed * 1.7
            : elapsed * 0.9;
    const orbColor: RGB = this.showsUpdateHint ? fill : [0.306, 0.714, 1];
    if (!compact) {
      ctx.save();
      ctx.translate(48 + lagX * 0.4, 48 + lagY * 0.4);
      ctx.rotate(phase * 0.18);
      ctx.beginPath();
      ctx.ellipse(0, 0, 39, 23, -0.22, 0, Math.PI * 2);
      ctx.strokeStyle = rgbCss(SAND, this.state === "idle" ? 0.4 : 0.68);
      ctx.lineWidth = 1.4;
      ctx.setLineDash([3, 4]);
      ctx.stroke();
      ctx.restore();
    }
    for (const [idx, radius, color] of [
      [0, 39, orbColor],
      [1, 43, SAND],
      [2, 34, [0.984, 0.749, 0.141] as RGB],
    ] as const) {
      if (compact && idx > 1) continue;
      const angle = phase + (idx * Math.PI * 2) / 3;
      const bx = 48 + Math.cos(angle) * radius;
      const by = 48 + Math.sin(angle) * 24;
      ctx.beginPath();
      ctx.arc(
        bx + lagX * 2.2,
        by + lagY * 2.4,
        idx === 2 ? 3.1 : 4.3,
        0,
        Math.PI * 2,
      );
      paintOutlinedShape(ctx, color);
      if (this.state === "finished" && !compact) {
        ctx.beginPath();
        ctx.arc(bx, by, 6 + Math.sin(elapsed * 9 + idx) * 1.5, 0, Math.PI * 2);
        ctx.strokeStyle = rgbCss(color, 0.38);
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }
    // A little floating pearl is the face's anchor and bobs independently from the shell.
    if (!compact) {
      const bob =
        this.state === "working"
          ? Math.sin(elapsed * 7) * 1.5
          : this.state === "finished"
            ? -2
            : Math.sin(elapsed * 2.4) * 0.8;
      ctx.beginPath();
      ctx.arc(48 + lagX * 0.7, 70 + lagY + bob, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = rgbCss(SAND, 0.82);
      ctx.fill();
      ctx.strokeStyle = rgbCss(INK, 0.7);
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
  }

  private drawGemini(ctx: CanvasRenderingContext2D, fill: RGB) {
    const r = 19.5;
    const topAngle = Math.acos(10 / r);
    const waistAngle = Math.asin(15 / r);
    ctx.beginPath();
    ctx.arc(58, 33, r, -Math.PI + topAngle, waistAngle, false);
    ctx.arc(58, 63, r, -waistAngle, Math.PI - topAngle, false);
    ctx.arc(38, 63, r, topAngle, Math.PI + waistAngle, false);
    ctx.arc(38, 33, r, Math.PI - waistAngle, -topAngle, false);
    ctx.closePath();
    paintOutlinedShape(ctx, fill);
  }

  private drawOpenCode(ctx: CanvasRenderingContext2D, fill: RGB) {
    ctx.beginPath();
    ctx.moveTo(20, 39);
    ctx.arc(48, 39, 28, Math.PI, 0, false);
    ctx.lineTo(76, 71);
    ctx.arcTo(76, 85, 62, 85, 14);
    ctx.lineTo(34, 85);
    ctx.arcTo(20, 85, 20, 71, 14);
    ctx.closePath();
    ctx.moveTo(61.5, 31);
    ctx.arc(48, 31, 13.5, 0, Math.PI, true);
    ctx.closePath();
    paintOutlinedShape(ctx, fill, 3, "evenodd");

    roundedRect(ctx, 29, 61, 38, 16, 8);
    ctx.fillStyle = rgbCss(SAND);
    ctx.fill();
    ctx.strokeStyle = rgbCss(INK);
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  private drawGrok(
    ctx: CanvasRenderingContext2D,
    fill: RGB,
    lagX = 0,
    lagY = 0,
  ) {
    // Anel orbital diagonal ao fundo (lê em 22 px sem invadir a área do crachá no topo direito)
    ctx.save();
    ctx.translate(48 + lagX * 0.7, 49 + lagY * 0.7);
    ctx.rotate(0.48);
    roundedRect(ctx, -40, -7, 80, 14, 7);
    paintOutlinedShape(ctx, SAND);
    ctx.restore();

    // Cápsula chanfrada com corte diagonal característico no topo direito e base esquerda
    ctx.beginPath();
    ctx.moveTo(35, 16);
    ctx.lineTo(57, 16);
    ctx.lineTo(75, 34);
    ctx.lineTo(75, 68);
    ctx.arcTo(75, 82, 61, 82, 14);
    ctx.lineTo(39, 82);
    ctx.lineTo(21, 64);
    ctx.lineTo(21, 30);
    ctx.arcTo(21, 16, 35, 16, 14);
    ctx.closePath();
    paintOutlinedShape(ctx, fill);

    // Faixa chanfrada de visor acima dos olhos (mantém a região facial limpa para contraste do INK)
    ctx.beginPath();
    ctx.moveTo(35, 20);
    ctx.lineTo(54, 20);
    ctx.lineTo(65, 31);
    ctx.lineTo(27, 31);
    ctx.arcTo(27, 20, 35, 20, 7);
    ctx.closePath();
    ctx.fillStyle = rgbCss(GLASS_TINT);
    ctx.fill();
    ctx.strokeStyle = rgbCss(INK);
    ctx.lineWidth = 2.6;
    ctx.lineJoin = "round";
    ctx.stroke();

    // Satélite orbital com inércia secundária
    ctx.beginPath();
    ctx.arc(14 + lagX * 1.9, 27 + lagY * 1.9, 4.8, 0, Math.PI * 2);
    paintOutlinedShape(ctx, GLASS_TINT);
  }

  private drawHermes(
    ctx: CanvasRenderingContext2D,
    fill: RGB,
    lagX = 0,
    lagY = 0,
  ) {
    // Asas laterais estilizadas ancoradas atrás do corpo, com leve inércia secundária
    for (const side of [-1, 1] as const) {
      const rootX = side < 0 ? 26 : 70;
      const tipLagX = lagX * 1.6;
      const tipLagY = lagY * 1.6;
      ctx.beginPath();
      ctx.moveTo(rootX, 40);
      ctx.quadraticCurveTo(
        48 + side * 33 + tipLagX,
        31 + tipLagY,
        48 + side * 40 + tipLagX,
        40 + tipLagY,
      );
      ctx.quadraticCurveTo(
        48 + side * 35 + tipLagX * 0.85,
        45.5 + tipLagY * 0.85,
        48 + side * 31 + tipLagX * 0.75,
        48 + tipLagY * 0.75,
      );
      ctx.quadraticCurveTo(
        48 + side * 36 + tipLagX * 0.8,
        52 + tipLagY * 0.8,
        48 + side * 28 + tipLagX * 0.6,
        57 + tipLagY * 0.6,
      );
      ctx.quadraticCurveTo(
        48 + side * 30 + tipLagX * 0.5,
        61 + tipLagY * 0.5,
        rootX,
        61,
      );
      ctx.closePath();
      paintOutlinedShape(ctx, SAND);
    }

    // Corpo arredondado estilo capacete/caderno mensageiro
    roundedRect(ctx, 22, 17, 52, 65, 22);
    paintOutlinedShape(ctx, fill);

    // Crista frontal de mensageiro em areia com leve inércia
    ctx.beginPath();
    ctx.moveTo(35 + lagX * 0.6, 21 + lagY * 0.4);
    ctx.quadraticCurveTo(
      48 + lagX * 0.8,
      9 + lagY * 0.6,
      61 + lagX * 0.6,
      21 + lagY * 0.4,
    );
    ctx.quadraticCurveTo(
      48 + lagX * 0.5,
      25 + lagY * 0.4,
      35 + lagX * 0.6,
      21 + lagY * 0.4,
    );
    ctx.closePath();
    paintOutlinedShape(ctx, SAND);
  }

  private drawOrca(
    ctx: CanvasRenderingContext2D,
    fill: RGB,
    lagX = 0,
    lagY = 0,
  ) {
    // Cauda de orca à esquerda com inércia secundária (remete à curva do ícone oficial do Orca)
    const tailLagX = lagX * 1.4;
    const tailLagY = lagY * 1.4;
    ctx.beginPath();
    ctx.moveTo(24, 62);
    ctx.quadraticCurveTo(
      15 + tailLagX * 0.6,
      56 + tailLagY * 0.6,
      8 + tailLagX,
      49 + tailLagY,
    );
    ctx.quadraticCurveTo(
      13 + tailLagX * 0.85,
      58 + tailLagY * 0.85,
      16 + tailLagX * 0.75,
      62 + tailLagY * 0.75,
    );
    ctx.quadraticCurveTo(
      12 + tailLagX * 0.8,
      67 + tailLagY * 0.8,
      9 + tailLagX * 0.9,
      74 + tailLagY * 0.9,
    );
    ctx.quadraticCurveTo(17 + tailLagX * 0.5, 73 + tailLagY * 0.5, 25, 72);
    ctx.closePath();
    paintOutlinedShape(ctx, fill);

    // Nadadeira peitoral direita equilibrando a silhueta fora da zona de crachás
    ctx.beginPath();
    ctx.moveTo(73, 56);
    ctx.quadraticCurveTo(
      84 + lagX * 1.1,
      61 + lagY * 1.1,
      82 + lagX * 1.1,
      70 + lagY * 1.1,
    );
    ctx.quadraticCurveTo(77 + lagX * 0.6, 73 + lagY * 0.6, 71, 71);
    ctx.closePath();
    paintOutlinedShape(ctx, fill);

    // Barbatana dorsal no topo centro-esquerda (mantém topo direito livre para monitor/crachás)
    const finLagX = lagX * 1.1;
    const finLagY = lagY * 0.8;
    ctx.beginPath();
    ctx.moveTo(35, 23);
    ctx.quadraticCurveTo(
      37 + finLagX * 0.4,
      15 + finLagY * 0.4,
      34 + finLagX,
      8 + finLagY,
    );
    ctx.quadraticCurveTo(44 + finLagX * 0.7, 9 + finLagY * 0.5, 51, 21);
    ctx.closePath();
    paintOutlinedShape(ctx, fill);

    // Corpo principal arredondado com máscara facial/ventre branco de orca e manchas ovais nos cantos superiores
    roundedRect(ctx, 20, 19, 56, 64, 22);
    ctx.save();
    ctx.fillStyle = "rgba(0,0,0,0.28)";
    shadowOf(ctx);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.clip();
    ctx.fillStyle = rgbCss(fill);
    ctx.fillRect(20, 19, 56, 64);

    // Máscara branca de contraste no rosto/ventre mantém olhos e boca em INK sempre legíveis
    ctx.beginPath();
    ctx.moveTo(20, 49);
    ctx.quadraticCurveTo(28, 36, 39, 36);
    ctx.quadraticCurveTo(44.5, 36, 48, 41.5);
    ctx.quadraticCurveTo(51.5, 36, 57, 36);
    ctx.quadraticCurveTo(68, 36, 76, 49);
    ctx.lineTo(76, 84);
    ctx.lineTo(20, 84);
    ctx.closePath();
    ctx.fillStyle = rgbCss(CLAUDE_WHITE);
    ctx.fill();
    ctx.restore();

    // Manchas ovais características da orca (evocam o oval branco característico do ícone do Orca)
    for (const [cx, cy, rot] of [
      [32.5, 28.5, -0.38],
      [63.5, 28.5, 0.38],
    ] as const) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rot);
      ctx.beginPath();
      ctx.ellipse(0, 0, 5.6, 2.7, 0, 0, Math.PI * 2);
      ctx.fillStyle = rgbCss(CLAUDE_WHITE);
      ctx.fill();
      ctx.restore();
    }

    roundedRect(ctx, 20, 19, 56, 64, 22);
    ctx.strokeStyle = rgbCss(INK);
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.stroke();
  }

  private drawYouTubeMusic(
    ctx: CanvasRenderingContext2D,
    fill: RGB,
    lagX = 0,
    lagY = 0,
  ) {
    ctx.beginPath();
    ctx.arc(48, 43, 30, Math.PI, 0, false);
    ctx.arc(48, 43, 24.5, 0, Math.PI, true);
    ctx.closePath();
    paintOutlinedShape(ctx, SAND);

    roundedRect(ctx, 21, 20, 54, 63, 21);
    paintOutlinedShape(ctx, fill);

    for (const bx of [11, 74] as const) {
      roundedRect(ctx, bx + lagX * 0.9, 37 + lagY * 0.9, 11, 22, 5.5);
      paintOutlinedShape(ctx, SAND);
    }
  }

  private drawMail(ctx: CanvasRenderingContext2D, fill: RGB) {
    roundedRect(ctx, 14, 18, 68, 61, 13);
    paintOutlinedShape(ctx, fill);

    ctx.beginPath();
    ctx.moveTo(14, 31);
    ctx.arcTo(14, 18, 27, 18, 13);
    ctx.lineTo(69, 18);
    ctx.arcTo(82, 18, 82, 31, 13);
    ctx.lineTo(50, 41);
    ctx.quadraticCurveTo(48, 42.4, 46, 41);
    ctx.closePath();
    paintOutlinedShape(ctx, SAND);
  }

  private drawWhatsApp(
    ctx: CanvasRenderingContext2D,
    fill: RGB,
    lagX = 0,
    lagY = 0,
  ) {
    const bx = lagX * 0.9;
    const by = lagY * 0.9;

    // Balão traseiro de resposta em creme (#F3E7C7) no topo-direito com cauda saliente à direita
    ctx.beginPath();
    ctx.moveTo(46 + bx, 9 + by);
    ctx.lineTo(75 + bx, 9 + by);
    ctx.arcTo(87 + bx, 9 + by, 87 + bx, 21 + by, 12);
    ctx.lineTo(87 + bx, 35 + by);
    ctx.lineTo(94 + bx, 46 + by);
    ctx.quadraticCurveTo(85 + bx, 48 + by, 78 + bx, 46 + by);
    ctx.lineTo(46 + bx, 46 + by);
    ctx.arcTo(34 + bx, 46 + by, 34 + bx, 34 + by, 12);
    ctx.lineTo(34 + bx, 21 + by);
    ctx.arcTo(34 + bx, 9 + by, 46 + bx, 9 + by, 12);
    ctx.closePath();
    ctx.fillStyle = rgbCss(WHATSAPP_CREAM);
    ctx.fill();
    ctx.strokeStyle = rgbCss(WHATSAPP_INK);
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();

    // Balão frontal principal em verde WhatsApp (#25D366) com cauda saliente à esquerda embaixo
    ctx.beginPath();
    ctx.moveTo(29, 26);
    ctx.lineTo(56, 26);
    ctx.arcTo(73, 26, 73, 43, 17);
    ctx.lineTo(73, 68);
    ctx.arcTo(73, 85, 56, 85, 17);
    ctx.lineTo(24, 85);
    ctx.quadraticCurveTo(13, 88, 4, 86);
    ctx.quadraticCurveTo(11, 77, 13, 69);
    ctx.lineTo(13, 43);
    ctx.arcTo(13, 26, 29, 26, 17);
    ctx.closePath();
    ctx.fillStyle = rgbCss(fill);
    ctx.fill();
    ctx.strokeStyle = rgbCss(WHATSAPP_INK);
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();
  }

  private drawGeneric(ctx: CanvasRenderingContext2D, fill: RGB) {
    // Folha de papel A4 em proporção vertical (~1:1,4) com canto superior direito dobrado
    ctx.beginPath();
    ctx.moveTo(26, 12);
    ctx.lineTo(61, 12);
    ctx.lineTo(74, 25);
    ctx.lineTo(74, 80);
    ctx.arcTo(74, 84, 70, 84, 4);
    ctx.lineTo(26, 84);
    ctx.arcTo(22, 84, 22, 80, 4);
    ctx.lineTo(22, 16);
    ctx.arcTo(22, 12, 26, 12, 4);
    ctx.closePath();
    paintOutlinedShape(ctx, fill);

    // Dobra nítida do canto da folha A4
    ctx.beginPath();
    ctx.moveTo(61, 12);
    ctx.lineTo(61, 22.5);
    ctx.arcTo(61, 25, 63.5, 25, 2.5);
    ctx.lineTo(74, 25);
    ctx.closePath();
    ctx.fillStyle = rgbCss(this.showsUpdateHint ? fill : CLAUDE_WHITE);
    ctx.fill();
    ctx.strokeStyle = rgbCss(INK);
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.stroke();

    // Linhas discretas de documento A4 no topo e rodapé sem tocar o rosto
    ctx.save();
    ctx.strokeStyle = rgbCss(INK, 0.3);
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    for (const [x1, y, x2] of [
      [28.5, 19.5, 51],
      [28.5, 24.5, 44],
      [28.5, 69.5, 67.5],
    ] as const) {
      ctx.beginPath();
      ctx.moveTo(x1, y);
      ctx.lineTo(x2, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawEyes(
    ctx: CanvasRenderingContext2D,
    shape: EyeShape,
    gaze: readonly [number, number],
    sleeping: boolean,
    face: FaceLayout,
    spiralPhase: number,
    eyeOpen = 1,
    compact = false,
  ) {
    const [gx, gy] = gaze;
    const signatureScale =
      this.character === "claude" ||
      this.character === "claude-desktop" ||
      this.character === "codex" ||
      this.character === "antigravity"
        ? 1.1
        : 1;
    const eyeScale = compact ? 1.24 : signatureScale;
    const ink =
      this.character === "codex"
        ? MEMORY_VIOLET
        : this.character === "whatsapp"
          ? WHATSAPP_INK
          : INK;
    const cream = this.character === "whatsapp" ? WHATSAPP_CREAM : SAND;
    for (const side of [-1, 1]) {
      const x = side < 0 ? face.eyeLeftX : face.eyeRightX;
      const y = face.eyeY + gy;
      const eye = shape === "wink" && side > 0 ? "happy" : shape;
      ctx.save();
      if (eyeScale !== 1) {
        ctx.translate(x, y);
        ctx.scale(eyeScale, eyeScale);
        ctx.translate(-x, -y);
      }
      if (eye === "heart") {
        heart(ctx, x, y, 5.4, BLUSH);
        ctx.restore();
        continue;
      }
      if (eye === "star") {
        star(ctx, x, y, 5.3, cream);
        ctx.restore();
        continue;
      }
      if (
        eye === "closed" ||
        eye === "happy" ||
        (sleeping && eye === "pill") ||
        eyeOpen < 0.16
      ) {
        curve(
          ctx,
          x - 5,
          y,
          x,
          y + (eye === "happy" ? -6 : 4),
          x + 5,
          y,
          3.3,
          ink,
        );
        ctx.restore();
        continue;
      }
      if (eye === "spiral") {
        ctx.beginPath();
        for (let i = 0; i <= 18; i++) {
          const angle = spiralPhase + (i / 18) * Math.PI * 2.4;
          const radius = 0.5 + (i / 18) * 4.6;
          const px = x + Math.cos(angle) * radius;
          const py = y + Math.sin(angle) * radius;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = rgbCss(ink);
        ctx.lineWidth = compact ? 2.2 : 1.8;
        ctx.lineCap = "round";
        ctx.stroke();
        ctx.restore();
        continue;
      }
      if (eye === "line" || eye === "flat") {
        curve(
          ctx,
          x - 5,
          y,
          x,
          y + (eye === "line" ? 0.5 : 1.5),
          x + 5,
          y,
          3.3,
          ink,
        );
        if (eye === "flat")
          curve(
            ctx,
            x + 5 * side,
            y - 6.5,
            x,
            y - 4.5,
            x - 4 * side,
            y - 3,
            2.3,
            ink,
          );
        ctx.restore();
        continue;
      }
      const rx = eye === "wide" ? 6.3 : eye === "dot" ? 4.2 : 5.5;
      const baseRy = eye === "tired" ? 3.2 : eye === "wide" ? 8 : 7.5;
      const ry = baseRy * Math.max(0.2, eyeOpen);
      ctx.beginPath();
      ctx.ellipse(x + gx, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = rgbCss(ink);
      ctx.fill();
      if (eye !== "tired") {
        if (eyeOpen > 0.45) {
          ctx.beginPath();
          ctx.arc(x + gx - 2, y - 2.2 * eyeOpen, 1.9, 0, Math.PI * 2);
          ctx.fillStyle = rgbCss(cream);
          ctx.fill();
        }
      } else {
        curve(
          ctx,
          x + 5.5 * side,
          y - 2.2,
          x,
          y - 4,
          x - 4.5 * side,
          y - 5.8,
          2.5,
          ink,
        );
        curve(ctx, x - 4.5, y + 4.8, x, y + 6.3, x + 4.5, y + 4.8, 1.8, ink);
      }
      ctx.restore();
    }
  }

  private drawMouth(
    ctx: CanvasRenderingContext2D,
    shape: MouthShape,
    face: FaceLayout,
    compact = false,
  ) {
    const mx = face.mouthX;
    const y = face.mouthY;
    const strokeBoost = compact ? 1.24 : 1;
    const ink = this.character === "whatsapp" ? WHATSAPP_INK : INK;
    if (this.morph > 0.1 || this.slotH > 0.08) {
      ctx.beginPath();
      ctx.ellipse(
        mx,
        y + 2,
        7 + 4 * this.morph,
        2.5 + this.slotH * 10,
        0,
        0,
        Math.PI * 2,
      );
      ctx.fillStyle = rgbCss(ink);
      ctx.fill();
      return;
    }
    if (this.isChewing) {
      const pinch = Math.abs(Math.sin(this.elapsed * 16));
      ctx.beginPath();
      ctx.ellipse(
        mx,
        y + 1,
        5.5 - pinch * 1.2,
        1.5 + pinch * 2.2,
        0,
        0,
        Math.PI * 2,
      );
      ctx.fillStyle = rgbCss(ink);
      ctx.fill();
      return;
    }
    if (shape === "o" || shape === "sleep") {
      ctx.beginPath();
      ctx.ellipse(
        mx,
        y,
        (shape === "sleep" ? 2.4 : 3.5) * (compact ? 1.15 : 1),
        (shape === "sleep" ? 2.6 : 4.5) * (compact ? 1.15 : 1),
        0,
        0,
        Math.PI * 2,
      );
      ctx.fillStyle = rgbCss(ink);
      ctx.fill();
    } else if (shape === "pant") {
      ctx.beginPath();
      ctx.ellipse(
        mx,
        y + 1.5,
        5.4 * (compact ? 1.12 : 1),
        4.1 * (compact ? 1.12 : 1),
        0,
        0,
        Math.PI * 2,
      );
      ctx.fillStyle = rgbCss(ink);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(mx, y + 3.2, 2.8, 1.4, 0, 0, Math.PI * 2);
      ctx.fillStyle = rgbCss(BLUSH);
      ctx.fill();
    } else if (shape === "frown") {
      curve(
        ctx,
        mx - 7,
        y + 3,
        mx,
        y - 4,
        mx + 7,
        y + 3,
        3.2 * strokeBoost,
        ink,
      );
    } else if (shape === "flat") {
      curve(ctx, mx - 5, y, mx, y + 0.5, mx + 5, y, 3 * strokeBoost, ink);
    } else {
      const half = shape === "wideSmile" ? 10 : 7;
      const depth = shape === "wideSmile" ? 10 : 7;
      curve(
        ctx,
        mx - half,
        y - 1,
        mx,
        y + depth,
        mx + half,
        y - 1,
        (shape === "wideSmile" ? 3.6 : 3.2) * strokeBoost,
        ink,
      );
    }
  }

  private drawSweatDrop(
    ctx: CanvasRenderingContext2D,
    tipX: number,
    tipY: number,
    scale = 1,
    alpha = 1,
  ) {
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.quadraticCurveTo(
      tipX - 6 * scale,
      tipY + 9 * scale,
      tipX,
      tipY + 12 * scale,
    );
    ctx.quadraticCurveTo(tipX + 6 * scale, tipY + 9 * scale, tipX, tipY);
    ctx.closePath();
    ctx.fillStyle = rgbCss(LIGHT_BLUE);
    ctx.fill();
    ctx.strokeStyle = rgbCss(INK);
    ctx.lineWidth = Math.max(1.5, 1.8 * scale);
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.restore();
  }

  private drawSweat(
    ctx: CanvasRenderingContext2D,
    multiple = false,
    motionTime = 0,
    customDrops?: ReadonlyArray<readonly [number, number, number]>,
    dropTravel = 7,
  ) {
    const drops: ReadonlyArray<readonly [number, number, number]> =
      customDrops ??
      (multiple
        ? [
            [81, 17, 0.95],
            [65, 9, 0.8],
            [24, 21, 0.85],
            [34, 9, 0.7],
          ]
        : [[81, 17, 1]]);
    drops.forEach(([x, y, scale], idx) => {
      if (motionTime <= 0) {
        this.drawSweatDrop(ctx, x, y, scale);
        return;
      }
      const p = (motionTime * 0.95 + idx * 0.27) % 1;
      const alpha = p < 0.78 ? 1 : 1 - (p - 0.78) / 0.22;
      this.drawSweatDrop(
        ctx,
        x,
        y + p * dropTravel,
        scale * (0.9 + p * 0.15),
        alpha,
      );
    });
  }

  private drawExclamation(
    ctx: CanvasRenderingContext2D,
    x: number,
    topY: number,
    dotY: number,
    color: RGB,
    strokeWidth = 3.1,
    dotRadius = 1.7,
  ) {
    ctx.beginPath();
    ctx.moveTo(x, topY);
    ctx.lineTo(x, dotY - (dotRadius + 2.6));
    ctx.strokeStyle = rgbCss(color);
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, dotY, dotRadius, 0, Math.PI * 2);
    ctx.fillStyle = rgbCss(color);
    ctx.fill();
  }

  private drawSleepZ(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    size: number,
    alpha = 1,
  ) {
    const h = size * 0.5;
    ctx.save();
    ctx.globalAlpha *= alpha;
    for (const [color, width] of [
      [INK, size * 0.5],
      [LIGHT_BLUE, size * 0.24],
    ] as const) {
      ctx.beginPath();
      ctx.moveTo(cx - h, cy - h);
      ctx.lineTo(cx + h, cy - h);
      ctx.lineTo(cx - h, cy + h);
      ctx.lineTo(cx + h, cy + h);
      ctx.strokeStyle = rgbCss(color);
      ctx.lineWidth = Math.max(1.6, width);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawScaledAccent(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    s: number,
    drawFn: () => void,
  ) {
    if (s <= 0.01) return;
    ctx.save();
    if (Math.abs(s - 1) > 0.005) {
      ctx.translate(cx, cy);
      ctx.scale(s, s);
      ctx.translate(-cx, -cy);
    }
    drawFn();
    ctx.restore();
  }

  private drawWorkingDesk(
    ctx: CanvasRenderingContext2D,
    motionTime: number,
    popScale: number,
  ) {
    // Mini monitor/terminal no canto superior direito com linhas de código animadas
    this.drawScaledAccent(ctx, 77, 15, popScale, () => {
      roundedRect(ctx, 61, 4, 32, 20, 4.5);
      ctx.fillStyle = rgbCss(SAND);
      ctx.fill();
      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = 2.4;
      ctx.stroke();

      roundedRect(ctx, 64, 7, 26, 14, 2);
      ctx.fillStyle = rgbCss(INK);
      ctx.fill();

      const line1W =
        motionTime > 0 ? 10 + Math.abs(Math.sin(motionTime * 4.5)) * 9 : 14;
      const line2W =
        motionTime > 0 ? 7 + Math.abs(Math.cos(motionTime * 3.8)) * 8 : 11;
      const cursorOn = motionTime <= 0 || Math.sin(motionTime * 8) > -0.2;
      ctx.lineCap = "round";
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = rgbCss(TEAL);
      ctx.beginPath();
      ctx.moveTo(66.5, 10.5);
      ctx.lineTo(66.5 + line1W, 10.5);
      ctx.stroke();
      ctx.strokeStyle = rgbCss(SAND);
      ctx.beginPath();
      ctx.moveTo(66.5, 14.2);
      ctx.lineTo(66.5 + line2W, 14.2);
      ctx.stroke();
      if (cursorOn) {
        roundedRect(ctx, 66.5, 16.8, 5, 2.2, 0.8);
        ctx.fillStyle = rgbCss(APPROVAL_AMBER);
        ctx.fill();
      }

      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(77, 24);
      ctx.lineTo(77, 27.5);
      ctx.moveTo(71.5, 27.5);
      ctx.lineTo(82.5, 27.5);
      ctx.stroke();
    });

    const leftTap = Math.sin(motionTime * 12) * 1.2;
    const rightTap = -leftTap;
    roundedRect(ctx, 15, 75, 62, 18, 4);
    paintOutlinedShape(ctx, SAND);
    ctx.fillStyle = rgbCss(INK);
    for (const [row, count] of [
      [0, 10],
      [1, 9],
    ] as const) {
      for (let i = 0; i < count; i++) {
        roundedRect(ctx, 19 + row * 2.6 + i * 5.4, 78 + row * 4.5, 4, 3, 0.7);
        ctx.fill();
      }
    }
    for (const [x, width] of [
      [20, 7],
      [31, 29],
      [64, 7],
    ] as const) {
      roundedRect(ctx, x, 87, width, 3, 0.8);
      ctx.fill();
    }

    roundedRect(ctx, 79, 57, 14, 32, 4);
    paintOutlinedShape(ctx, MEMORY_VIOLET);
    roundedRect(ctx, 81.5, 61, 9, 12, 2);
    ctx.fillStyle = rgbCss(INK);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(86, 67, 2.7, 0, Math.PI * 2);
    ctx.fillStyle = rgbCss(TEAL, 0.75 + 0.25 * Math.cos(motionTime * 5));
    ctx.fill();
    curve(ctx, 83, 78, 86, 78, 89, 78, 1.5, INK);
    curve(ctx, 83, 82, 86, 82, 89, 82, 1.5, INK);

    for (const [hx, dy] of [
      [25, leftTap],
      [67, rightTap],
    ] as const) {
      ctx.beginPath();
      ctx.arc(hx, 76 + dy, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = rgbCss(SAND);
      ctx.fill();
      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }

  private drawCompactStateAccent(
    ctx: CanvasRenderingContext2D,
    motionTime: number,
    popScale: number,
  ) {
    if (this.showsUpdateHint) {
      this.drawScaledAccent(ctx, 82, 20, this.badgeS || 1, () => {
        roundedRect(ctx, 74, 13, 16, 14, 3.5);
        ctx.fillStyle = rgbCss(this.updateHint ?? SAND);
        ctx.fill();
        ctx.strokeStyle = rgbCss(INK);
        ctx.lineWidth = 2.4;
        ctx.stroke();
        curve(ctx, 82, 15.5, 82, 19.5, 82, 24, 2);
      });
      return;
    }
    switch (this.state) {
      case "working": {
        this.drawScaledAccent(ctx, 74, 22.5, popScale, () => {
          roundedRect(ctx, 58, 12, 32, 21, 5);
          ctx.fillStyle = rgbCss(SAND);
          ctx.fill();
          ctx.strokeStyle = rgbCss(INK);
          ctx.lineWidth = 2.8;
          ctx.stroke();
          roundedRect(ctx, 61, 15, 26, 15, 2.5);
          ctx.fillStyle = rgbCss(INK);
          ctx.fill();
          const lineW =
            motionTime > 0 ? 11 + Math.abs(Math.sin(motionTime * 4.5)) * 8 : 15;
          ctx.lineCap = "round";
          ctx.lineWidth = 3;
          ctx.strokeStyle = rgbCss(TEAL);
          ctx.beginPath();
          ctx.moveTo(64, 19.5);
          ctx.lineTo(64 + lineW, 19.5);
          ctx.stroke();
          if (motionTime <= 0 || Math.sin(motionTime * 8) > -0.2) {
            roundedRect(ctx, 64, 23.8, 9, 3.2, 1.2);
            ctx.fillStyle = rgbCss(APPROVAL_AMBER);
            ctx.fill();
          }
        });
        const leftTap = motionTime > 0 ? Math.sin(motionTime * 12) * 1.1 : 0;
        const rightTap = motionTime > 0 ? -leftTap : 0;
        roundedRect(ctx, 29, 73, 38, 10, 4);
        ctx.fillStyle = rgbCss(SAND);
        ctx.fill();
        ctx.strokeStyle = rgbCss(INK);
        ctx.lineWidth = 2.6;
        ctx.stroke();
        roundedRect(ctx, 34, 76.4, 28, 3.2, 1.4);
        ctx.fillStyle = rgbCss(INK);
        ctx.fill();
        for (const [hx, dy] of [
          [26, leftTap],
          [70, rightTap],
        ] as const) {
          ctx.beginPath();
          ctx.arc(hx, 78 + dy, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = rgbCss(SAND);
          ctx.fill();
          ctx.strokeStyle = rgbCss(INK);
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }
        break;
      }
      case "thinking": {
        this.drawScaledAccent(ctx, 76, 21.5, popScale, () => {
          roundedRect(ctx, 60, 12, 32, 19, 9.5);
          ctx.fillStyle = rgbCss(SAND);
          ctx.fill();
          ctx.strokeStyle = rgbCss(INK);
          ctx.lineWidth = 2.8;
          ctx.stroke();
          [68, 76, 84].forEach((dx, idx) => {
            const wave =
              motionTime > 0
                ? Math.max(0, Math.sin(motionTime * 5.2 - idx * 0.9))
                : 0;
            ctx.beginPath();
            ctx.arc(dx, 21.5 - wave * 2.2, 2.0 + wave * 0.45, 0, Math.PI * 2);
            ctx.fillStyle = rgbCss(INK);
            ctx.fill();
          });
          ctx.beginPath();
          ctx.arc(58, 34.5, 2.6, 0, Math.PI * 2);
          ctx.fillStyle = rgbCss(SAND);
          ctx.fill();
          ctx.strokeStyle = rgbCss(INK);
          ctx.lineWidth = 2.1;
          ctx.stroke();
        });
        break;
      }
      case "searching": {
        const dx = motionTime > 0 ? Math.cos(motionTime * 2.6) * 2 : 0;
        const dy = motionTime > 0 ? Math.sin(motionTime * 5.2) * 0.9 : 0;
        ctx.save();
        ctx.translate(dx, dy);
        for (const [color, width] of [
          [INK, 5.6],
          [SAND, 2.6],
        ] as const) {
          ctx.beginPath();
          ctx.moveTo(83, 29);
          ctx.lineTo(90, 36);
          ctx.strokeStyle = rgbCss(color);
          ctx.lineWidth = width;
          ctx.lineCap = "round";
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(76, 22, 10, 0, Math.PI * 2);
        ctx.fillStyle = rgbCss(GLASS_TINT);
        ctx.fill();
        ctx.strokeStyle = rgbCss(INK);
        ctx.lineWidth = 3.1;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(76, 22, 6, -Math.PI * 0.85, -Math.PI * 0.25);
        ctx.strokeStyle = rgbCss(CLAUDE_WHITE);
        ctx.lineWidth = 2.2;
        ctx.lineCap = "round";
        ctx.stroke();
        ctx.restore();
        break;
      }
      case "approval": {
        const pulse =
          motionTime > 0 ? 1 + Math.sin(motionTime * 6.5) * 0.08 : 1;
        this.drawScaledAccent(ctx, 76, 23, popScale * pulse, () => {
          const arcOut =
            motionTime > 0 ? (0.5 + 0.5 * Math.sin(motionTime * 6.5)) * 1.4 : 0;
          for (const [ax, cx] of [
            [61.5 - arcOut, 57.5 - arcOut],
            [90.5 + arcOut, 94.5 + arcOut],
          ] as const) {
            curve(ctx, ax, 15.5, cx, 23, ax, 30.5, 2.8);
          }
          ctx.beginPath();
          ctx.arc(76, 23, 12, 0, Math.PI * 2);
          ctx.fillStyle = rgbCss(APPROVAL_AMBER);
          ctx.fill();
          ctx.strokeStyle = rgbCss(INK);
          ctx.lineWidth = 2.9;
          ctx.stroke();
          this.drawExclamation(ctx, 76, 16, 29.2, INK, 3.5, 2);
        });
        break;
      }
      case "question": {
        this.drawScaledAccent(ctx, 76, 23, popScale, () => {
          ctx.beginPath();
          ctx.arc(76, 23, 12, 0, Math.PI * 2);
          ctx.fillStyle = rgbCss(SAND);
          ctx.fill();
          ctx.strokeStyle = rgbCss(INK);
          ctx.lineWidth = 2.9;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(76, 19.3, 3.6, -Math.PI * 0.95, Math.PI * 0.35);
          ctx.lineTo(76, 24.4);
          ctx.strokeStyle = rgbCss(INK);
          ctx.lineWidth = 3.2;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(76, 29.4, 2, 0, Math.PI * 2);
          ctx.fillStyle = rgbCss(INK);
          ctx.fill();
        });
        break;
      }
      case "error": {
        this.drawScaledAccent(ctx, 76, 24, popScale, () => {
          ctx.beginPath();
          ctx.moveTo(76, 11);
          ctx.lineTo(90, 34);
          ctx.lineTo(62, 34);
          ctx.closePath();
          ctx.fillStyle = rgbCss(ERROR_RED);
          ctx.fill();
          ctx.strokeStyle = rgbCss(INK);
          ctx.lineWidth = 2.9;
          ctx.lineJoin = "round";
          ctx.stroke();
          this.drawExclamation(ctx, 76, 17.8, 29.8, CLAUDE_WHITE, 3.3, 1.9);
        });
        break;
      }
      case "finished": {
        this.drawScaledAccent(ctx, 76, 23, popScale, () => {
          ctx.beginPath();
          ctx.arc(76, 23, 12, 0, Math.PI * 2);
          ctx.fillStyle = rgbCss(DONE_GREEN);
          ctx.fill();
          ctx.strokeStyle = rgbCss(INK);
          ctx.lineWidth = 2.9;
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(69.5, 23.2);
          ctx.lineTo(74.2, 27.8);
          ctx.lineTo(82.8, 18.2);
          ctx.strokeStyle = rgbCss(CLAUDE_WHITE);
          ctx.lineWidth = 3.6;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.stroke();
        });
        break;
      }
      case "ratelimit":
        this.drawSweat(
          ctx,
          true,
          motionTime,
          [
            [79, 19, 1.1],
            [63, 13, 0.95],
            [27, 21, 1],
          ],
          5,
        );
        break;
      case "sleeping": {
        const anchors: ReadonlyArray<readonly [number, number, number]> = [
          [68, 29, 7.2],
          [80.5, 18, 9.8],
        ];
        anchors.forEach(([cx, cy, size], idx) => {
          if (motionTime <= 0) {
            this.drawSleepZ(ctx, cx, cy, size);
            return;
          }
          const phase = (motionTime * 0.45 + idx * 0.4) % 1;
          const alpha =
            phase < 0.15 ? phase / 0.15 : phase > 0.78 ? (1 - phase) / 0.22 : 1;
          this.drawSleepZ(
            ctx,
            cx + phase * 2.5,
            cy - phase * 3.5,
            size * (0.9 + phase * 0.18),
            Math.max(0.25, alpha),
          );
        });
        break;
      }
    }
  }

  /** The previous state's accent shrinks and fades for ACCENT_EXIT_SECONDS instead of vanishing. */
  private drawLeavingAccent(ctx: CanvasRenderingContext2D, compact: boolean) {
    const leaving = this.leaving;
    if (!leaving || this.updateHint) return;
    const left = 1 - (this.elapsed - leaving.start) / ACCENT_EXIT_SECONDS;
    if (left <= 0) return;
    const now = this.state;
    this.state = leaving.state;
    ctx.save();
    ctx.globalAlpha *= left;
    try {
      this.drawStateAccent(
        ctx,
        this.elapsed - leaving.stateStart,
        compact,
        0.55 + 0.45 * left,
      );
    } finally {
      ctx.restore();
      this.state = now;
    }
  }

  private drawStateAccent(
    ctx: CanvasRenderingContext2D,
    motionTime = 0,
    compact = false,
    scale?: number,
  ) {
    const popScale = scale ?? (this.badgeS > 0 ? this.badgeS : this.accentS);
    if (compact) {
      this.drawCompactStateAccent(ctx, motionTime, popScale);
      return;
    }
    if (this.showsUpdateHint) {
      this.drawScaledAccent(ctx, 83.5, 11.5, this.badgeS || 1, () => {
        roundedRect(ctx, 76, 5, 15, 13, 3);
        ctx.fillStyle = rgbCss(this.updateHint ?? SAND);
        ctx.fill();
        ctx.strokeStyle = rgbCss(INK);
        ctx.lineWidth = 2;
        ctx.stroke();
        curve(ctx, 83.5, 7, 83.5, 11, 83.5, 15, 1.5);
      });
      return;
    }
    switch (this.state) {
      case "working": {
        this.drawWorkingDesk(ctx, motionTime, popScale);
        break;
      }
      case "thinking": {
        this.drawScaledAccent(ctx, 79, 13, popScale, () => {
          roundedRect(ctx, 66, 5, 27, 16, 8);
          ctx.fillStyle = rgbCss(SAND);
          ctx.fill();
          ctx.strokeStyle = rgbCss(INK);
          ctx.lineWidth = 2.4;
          ctx.stroke();
          [73.5, 79.5, 85.5].forEach((dx, idx) => {
            const wave =
              motionTime > 0
                ? Math.max(0, Math.sin(motionTime * 5.2 - idx * 0.9))
                : 0;
            ctx.beginPath();
            ctx.arc(dx, 13 - wave * 2.1, 1.4 + wave * 0.45, 0, Math.PI * 2);
            ctx.fillStyle = rgbCss(INK);
            ctx.fill();
          });
          for (const [x, y, r] of [
            [65, 24, 2.4],
            [59.5, 29.5, 1.5],
          ] as const) {
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            ctx.fillStyle = rgbCss(SAND);
            ctx.fill();
            ctx.strokeStyle = rgbCss(INK);
            ctx.lineWidth = 1.8;
            ctx.stroke();
          }
        });
        break;
      }
      case "searching": {
        const dx = motionTime > 0 ? Math.cos(motionTime * 2.6) * 2.4 : 0;
        const dy = motionTime > 0 ? Math.sin(motionTime * 5.2) * 1.1 : 0;
        ctx.save();
        ctx.translate(dx, dy);
        for (const [color, width] of [
          [INK, 5.2],
          [SAND, 2.4],
        ] as const) {
          ctx.beginPath();
          ctx.moveTo(83.5, 20);
          ctx.lineTo(91.5, 28);
          ctx.strokeStyle = rgbCss(color);
          ctx.lineWidth = width;
          ctx.lineCap = "round";
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(77, 13.5, 9, 0, Math.PI * 2);
        ctx.fillStyle = rgbCss(GLASS_TINT);
        ctx.fill();
        ctx.strokeStyle = rgbCss(INK);
        ctx.lineWidth = 2.8;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(77, 13.5, 5.5, -Math.PI * 0.85, -Math.PI * 0.25);
        ctx.strokeStyle = rgbCss(CLAUDE_WHITE);
        ctx.lineWidth = 1.9;
        ctx.lineCap = "round";
        ctx.stroke();
        ctx.restore();
        break;
      }
      case "approval": {
        const pulse =
          motionTime > 0 ? 1 + Math.sin(motionTime * 6.5) * 0.08 : 1;
        this.drawScaledAccent(ctx, 78, 16, popScale * pulse, () => {
          const arcOut =
            motionTime > 0 ? (0.5 + 0.5 * Math.sin(motionTime * 6.5)) * 1.6 : 0;
          for (const [ax, cx] of [
            [64.5 - arcOut, 60.5 - arcOut],
            [91.5 + arcOut, 95 + arcOut],
          ] as const) {
            curve(ctx, ax, 8.5, cx, 15.5, ax, 22.5, 2.6);
          }
          for (const [x1, y1, x2, y2] of [
            [68, 5, 70.5, 8],
            [88, 5, 85.5, 8],
          ] as const) {
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.strokeStyle = rgbCss(APPROVAL_AMBER);
            ctx.lineWidth = 2.6;
            ctx.lineCap = "round";
            ctx.stroke();
          }
          ctx.beginPath();
          ctx.arc(78, 16, 11.5, 0, Math.PI * 2);
          ctx.fillStyle = rgbCss(APPROVAL_AMBER);
          ctx.fill();
          ctx.strokeStyle = rgbCss(INK);
          ctx.lineWidth = 2.6;
          ctx.stroke();
          this.drawExclamation(ctx, 78, 9.5, 21.5, INK);
        });
        break;
      }
      case "question": {
        this.drawScaledAccent(ctx, 79, 15, popScale, () => {
          ctx.beginPath();
          ctx.arc(79, 15, 10.8, 0, Math.PI * 2);
          ctx.fillStyle = rgbCss(SAND);
          ctx.fill();
          ctx.strokeStyle = rgbCss(INK);
          ctx.lineWidth = 2.6;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(79, 11.8, 3.2, -Math.PI * 0.95, Math.PI * 0.35);
          ctx.lineTo(79, 16.5);
          ctx.strokeStyle = rgbCss(INK);
          ctx.lineWidth = 2.7;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(79, 20.8, 1.6, 0, Math.PI * 2);
          ctx.fillStyle = rgbCss(INK);
          ctx.fill();
        });
        break;
      }
      case "error": {
        this.drawScaledAccent(ctx, 79, 16, popScale, () => {
          ctx.beginPath();
          ctx.moveTo(79, 4.5);
          ctx.lineTo(91.5, 25.5);
          ctx.lineTo(66.5, 25.5);
          ctx.closePath();
          ctx.fillStyle = rgbCss(ERROR_RED);
          ctx.fill();
          ctx.strokeStyle = rgbCss(INK);
          ctx.lineWidth = 2.6;
          ctx.lineJoin = "round";
          ctx.stroke();
          this.drawExclamation(ctx, 79, 11, 21.8, CLAUDE_WHITE);
        });
        break;
      }
      case "finished": {
        this.drawScaledAccent(ctx, 79, 15.5, popScale, () => {
          ctx.beginPath();
          ctx.arc(79, 15.5, 10.5, 0, Math.PI * 2);
          ctx.fillStyle = rgbCss(DONE_GREEN);
          ctx.fill();
          ctx.strokeStyle = rgbCss(INK);
          ctx.lineWidth = 2.6;
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(73.5, 15.8);
          ctx.lineTo(77.3, 19.6);
          ctx.lineTo(84.8, 11.4);
          ctx.strokeStyle = rgbCss(CLAUDE_WHITE);
          ctx.lineWidth = 3;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.stroke();
          star(ctx, 64, 7.5, 3.4, SAND);
          star(ctx, 90, 28, 2.8, SAND);
        });
        break;
      }
      case "ratelimit":
        this.drawSweat(ctx, true, motionTime);
        break;
      case "sleeping": {
        const anchors: ReadonlyArray<readonly [number, number, number]> = [
          [68, 25.5, 5.2],
          [76.5, 16, 7.2],
          [86.5, 6.5, 9],
        ];
        anchors.forEach(([cx, cy, size], idx) => {
          if (motionTime <= 0) {
            this.drawSleepZ(ctx, cx, cy, size);
            return;
          }
          const phase = (motionTime * 0.45 + idx * 0.33) % 1;
          const alpha =
            phase < 0.15 ? phase / 0.15 : phase > 0.78 ? (1 - phase) / 0.22 : 1;
          this.drawSleepZ(
            ctx,
            cx + phase * 3.5,
            cy - phase * 6.5,
            size * (0.85 + phase * 0.25),
            Math.max(0.25, alpha),
          );
        });
        break;
      }
    }
  }

  private drawParticles(ctx: CanvasRenderingContext2D) {
    for (const p of this.particles) {
      if (p.age < 0) continue;
      const t = Math.min(1, p.age / p.life);
      const alpha = t > 0.72 ? Math.max(0, 1 - (t - 0.72) / 0.28) : 1;
      const size = p.size * (p.type === "z" ? 0.9 + t * 0.35 : 1 - t * 0.2);
      ctx.save();
      ctx.globalAlpha *= alpha;
      if (p.type === "heart") heart(ctx, p.x, p.y, size, BLUSH);
      else if (p.type === "star" || p.type === "spark")
        star(ctx, p.x, p.y, size, SAND);
      else if (p.type === "sweat")
        this.drawSweatDrop(ctx, p.x, p.y, 0.75, alpha);
      else this.drawSleepZ(ctx, p.x, p.y, size, alpha);
      ctx.restore();
    }
  }

  private drawNoteWriteGesture(
    ctx: CanvasRenderingContext2D,
    compact: boolean,
  ) {
    const dur = Math.max(0.2, this.noteWriteDuration);
    const p = Math.min(
      1,
      Math.max(0, (this.elapsed - this.noteWriteStart) / dur),
    );
    const pop = Math.min(1, p / 0.14);
    const fade = p > 0.84 ? Math.max(0, (1 - p) / 0.16) : 1;
    const x = compact ? 63 : 66;
    const y = compact ? 24 : 56;
    const w = compact ? 20 : 21;
    const h = compact ? 24 : 25;

    ctx.save();
    ctx.globalAlpha *= fade;
    this.drawScaledAccent(ctx, x + w / 2, y + h / 2, 0.72 + pop * 0.28, () => {
      roundedRect(ctx, x, y, w, h, 3.5);
      ctx.fillStyle = rgbCss(CLAUDE_WHITE);
      ctx.fill();
      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = compact ? 2.4 : 2.1;
      ctx.stroke();

      roundedRect(ctx, x + 2.5, y + 2.2, w - 5, 4.2, 1.5);
      ctx.fillStyle = rgbCss(TEAL);
      ctx.fill();

      const linesDone = Math.min(3, Math.floor(p * 3.4));
      const partial = p * 3.4 - linesDone;
      let penX = x + 6;
      let penY = y + 10.5;
      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      for (let i = 0; i < 3; i++) {
        const frac =
          i < linesDone
            ? 1
            : i === linesDone
              ? Math.min(1, Math.max(0.15, partial))
              : 0;
        if (frac <= 0) continue;
        const ly = y + 10.5 + i * 4.5;
        const lx1 = x + 4.5;
        const lx2 = lx1 + (w - 9) * frac;
        ctx.beginPath();
        ctx.moveTo(lx1, ly);
        ctx.lineTo(lx2, ly);
        ctx.stroke();
        penX = lx2;
        penY = ly;
      }

      // Caneta animada acompanhando a linha em escrita.
      const wiggle = Math.sin(p * Math.PI * 10) * 1.1;
      ctx.beginPath();
      ctx.moveTo(penX + wiggle, penY - 0.5);
      ctx.lineTo(penX + 8 + wiggle, penY - 8.5);
      ctx.strokeStyle = rgbCss(CLAUDE_DESKTOP_TERRACOTTA);
      ctx.lineWidth = compact ? 3.2 : 2.8;
      ctx.lineCap = "round";
      ctx.stroke();
    });
    ctx.restore();
  }

  private drawBellShape(ctx: CanvasRenderingContext2D, r: number, fill: RGB) {
    ctx.beginPath();
    ctx.moveTo(-r * 0.85, r * 0.55);
    ctx.quadraticCurveTo(-r * 0.72, -r * 0.65, 0, -r * 0.75);
    ctx.quadraticCurveTo(r * 0.72, -r * 0.65, r * 0.85, r * 0.55);
    ctx.closePath();
    ctx.fillStyle = rgbCss(fill);
    ctx.fill();
    ctx.strokeStyle = rgbCss(INK);
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, r * 0.72, r * 0.2, 0, Math.PI * 2);
    ctx.fillStyle = rgbCss(INK);
    ctx.fill();
  }

  private drawTaskBellGesture(ctx: CanvasRenderingContext2D, compact: boolean) {
    const dur = Math.max(0.2, this.taskBellDuration);
    const p = Math.min(
      1,
      Math.max(0, (this.elapsed - this.taskBellStart) / dur),
    );
    const pop = Math.min(1, p / 0.14);
    const fade = p > 0.85 ? Math.max(0, (1 - p) / 0.15) : 1;
    const cx = compact ? 74 : 77;
    const cy = compact ? 25 : 26;
    const r = compact ? 10 : 11;
    const swing = Math.sin(p * Math.PI * 9) * 0.32 * (1 - p * 0.35);

    ctx.save();
    ctx.globalAlpha *= fade;
    this.drawScaledAccent(ctx, cx, cy, 0.7 + pop * 0.3, () => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(swing);
      this.drawBellShape(ctx, r, SAND);
      ctx.restore();

      const chime = 0.5 + 0.5 * Math.sin(p * Math.PI * 9);
      ctx.strokeStyle = rgbCss(CLAUDE_DESKTOP_TERRACOTTA);
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(
          cx + side * (r + 3),
          cy - 2,
          4 + chime * 2,
          side > 0 ? -0.7 : Math.PI - 0.7,
          side > 0 ? 0.7 : Math.PI + 0.7,
        );
        ctx.stroke();
      }
    });
    ctx.restore();
  }

  private drawTaskSnoozeGesture(
    ctx: CanvasRenderingContext2D,
    compact: boolean,
  ) {
    const dur = Math.max(0.2, this.taskSnoozeDuration);
    const p = Math.min(
      1,
      Math.max(0, (this.elapsed - this.taskSnoozeStart) / dur),
    );
    const ease = 1 - (1 - Math.min(1, p / 0.65)) ** 2;
    const fade = p > 0.8 ? Math.max(0, (1 - p) / 0.2) : 1;
    const cx = (compact ? 67 : 70) + ease * 10;
    const cy = compact ? 27 : 29;
    const r = compact ? 9 : 10;

    ctx.save();
    ctx.globalAlpha *= fade;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(0.28 * ease);
    this.drawBellShape(ctx, r, LIGHT_BLUE);
    ctx.restore();

    // Traço de empurrão suave ao lado do sino adiado.
    ctx.strokeStyle = rgbCss(INK);
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx - r - 6, cy - 1);
    ctx.lineTo(cx - r - 1, cy - 1);
    ctx.stroke();
    ctx.restore();
  }

  private drawTaskCheckGesture(
    ctx: CanvasRenderingContext2D,
    compact: boolean,
  ) {
    const dur = Math.max(0.2, this.taskCheckDuration);
    const p = Math.min(
      1,
      Math.max(0, (this.elapsed - this.taskCheckStart) / dur),
    );
    const pop = Math.min(1, p / 0.16);
    const fade = p > 0.82 ? Math.max(0, (1 - p) / 0.18) : 1;
    const drawP = Math.min(1, Math.max(0, (p - 0.08) / 0.36));
    const cx = compact ? 74 : 76;
    const cy = compact ? 26 : 58;
    const r = compact ? 10 : 11;

    ctx.save();
    ctx.globalAlpha *= fade;
    this.drawScaledAccent(ctx, cx, cy, 0.72 + pop * 0.28, () => {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = rgbCss(CHATGPT_GREEN);
      ctx.fill();
      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = 2;
      ctx.stroke();

      const x0 = cx - r * 0.42;
      const y0 = cy + r * 0.04;
      const xm = cx - r * 0.08;
      const ym = cy + r * 0.38;
      const x1 = cx + r * 0.48;
      const y1 = cy - r * 0.34;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      if (drawP <= 0.42) {
        const k = drawP / 0.42;
        ctx.lineTo(x0 + (xm - x0) * k, y0 + (ym - y0) * k);
      } else {
        const k = (drawP - 0.42) / 0.58;
        ctx.lineTo(xm, ym);
        ctx.lineTo(xm + (x1 - xm) * k, ym + (y1 - ym) * k);
      }
      ctx.strokeStyle = rgbCss(CLAUDE_WHITE);
      ctx.lineWidth = 2.6;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke();
    });
    ctx.restore();
  }

  /** Desenha uma carta pousando de cima para a mão aberta (somente recebimento/resumo). */
  private drawMailInHandGesture(
    ctx: CanvasRenderingContext2D,
    compact: boolean,
  ) {
    const dur = Math.max(0.3, this.mailInHandDuration);
    const p = Math.min(
      1,
      Math.max(0, (this.elapsed - this.mailInHandStart) / dur),
    );
    const pop = Math.min(1, p / 0.14);
    const fade = p > 0.84 ? Math.max(0, (1 - p) / 0.16) : 1;
    // Trajetória exclusivamente descendente até repousar na palma da mão (0 -> 0.58), sem impulso de saída.
    const dropK = Math.min(1, p / 0.58);
    const ease = 1 - (1 - dropK) ** 3;
    const settle =
      p > 0.58 && p < 0.78 ? Math.sin(((p - 0.58) / 0.2) * Math.PI) * 1.1 : 0;

    const hx = compact ? 74 : 74;
    const hy = compact ? 33 : 66;
    const letterStartY = hy - 22;
    const letterRestY = hy - 7;
    const ly = letterStartY + (letterRestY - letterStartY) * ease + settle;
    const tilt = (1 - ease) * -0.14;

    ctx.save();
    ctx.globalAlpha *= fade;
    this.drawScaledAccent(ctx, hx, hy - 6, 0.78 + pop * 0.22, () => {
      // Palma aberta acolhendo o envelope por baixo.
      ctx.beginPath();
      ctx.ellipse(
        hx,
        hy,
        compact ? 10 : 12,
        compact ? 4.2 : 4.8,
        -0.08,
        0,
        Math.PI * 2,
      );
      ctx.fillStyle = rgbCss(SAND);
      ctx.fill();
      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = 2;
      ctx.stroke();

      // Envelope azul suave descendo e pousando na mão.
      ctx.save();
      ctx.translate(hx, ly);
      ctx.rotate(tilt);
      const w = compact ? 16 : 20;
      const h = compact ? 11 : 13.5;
      roundedRect(ctx, -w / 2, -h / 2, w, h, 2.4);
      ctx.fillStyle = rgbCss(CLAUDE_WHITE);
      ctx.fill();
      ctx.strokeStyle = rgbCss(LIGHT_BLUE);
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(-w * 0.42, -h * 0.28);
      ctx.lineTo(0, h * 0.12);
      ctx.lineTo(w * 0.42, -h * 0.28);
      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = 1.6;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke();
      ctx.restore();
    });
    ctx.restore();
  }

  /** P3 (L6): dois pontos orbitais representando PC e Segunda Mente (celular). */
  private drawTaskSyncGesture(ctx: CanvasRenderingContext2D, compact: boolean) {
    const dur = Math.max(0.3, this.taskSyncDuration);
    const p = Math.min(
      1,
      Math.max(0, (this.elapsed - this.taskSyncStart) / dur),
    );
    const pop = Math.min(1, p / 0.15);
    const fade = p > 0.82 ? Math.max(0, (1 - p) / 0.18) : 1;
    const cx = compact ? 74 : 76;
    const cy = compact ? 26 : 28;
    const isSynced = this.taskSyncMode === "synced";

    ctx.save();
    ctx.globalAlpha *= fade;
    this.drawScaledAccent(ctx, cx, cy, 0.72 + pop * 0.28, () => {
      const baseDist = compact ? 9 : 11;
      const angle = isSynced
        ? p * Math.PI * 1.5
        : Math.sin(p * Math.PI * 2) * 0.4;
      const converge = isSynced ? Math.sin(p * Math.PI) * 3 : 0;
      const dist = Math.max(4, baseDist - converge);

      const x1 = cx - Math.cos(angle) * dist;
      const y1 = cy - Math.sin(angle) * dist;
      const x2 = cx + Math.cos(angle) * dist;
      const y2 = cy + Math.sin(angle) * dist;

      if (isSynced) {
        const pulseAlpha = Math.sin(p * Math.PI);
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = rgbCss(TEAL);
        ctx.lineWidth = 1.8;
        ctx.lineCap = "round";
        ctx.globalAlpha *= 0.4 + 0.6 * pulseAlpha;
        ctx.stroke();
        ctx.restore();
      }

      const r1 = compact ? 3.2 : 3.8;
      const r2 = compact ? 2.6 : 3.2;
      const dotColor: RGB = isSynced ? CHATGPT_GREEN : APPROVAL_AMBER;
      const peerColor: RGB = isSynced ? TEAL : SAND;

      ctx.beginPath();
      ctx.arc(x1, y1, r1, 0, Math.PI * 2);
      ctx.fillStyle = rgbCss(dotColor);
      ctx.fill();
      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(x2, y2, r2, 0, Math.PI * 2);
      ctx.fillStyle = rgbCss(peerColor);
      ctx.fill();
      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    });
    ctx.restore();
  }

  /** P3 (L7): pequena nuvem guardando uma caixinha ao concluir backup no Google Drive. */
  private drawCloudBackupGesture(
    ctx: CanvasRenderingContext2D,
    compact: boolean,
  ) {
    const dur = Math.max(0.5, this.cloudBackupDuration);
    const p = Math.min(
      1,
      Math.max(0, (this.elapsed - this.cloudBackupStart) / dur),
    );
    const pop = Math.min(1, p / 0.16);
    const fade = p > 0.84 ? Math.max(0, (1 - p) / 0.16) : 1;
    const cx = compact ? 75 : 77;
    const cy = compact ? 23 : 24;

    ctx.save();
    ctx.globalAlpha *= fade;
    this.drawScaledAccent(ctx, cx, cy, 0.72 + pop * 0.28, () => {
      ctx.save();
      ctx.translate(cx, cy);

      const tuck = Math.min(1, Math.max(0, (p - 0.12) / 0.56));
      const glowAlpha = (p > 0.5 ? 0.3 : 0.16) * pop;
      ctx.fillStyle =
        p > 0.62
          ? `rgba(52, 211, 153, ${glowAlpha})`
          : `rgba(96, 165, 250, ${glowAlpha})`;
      ctx.beginPath();
      ctx.arc(0, 0, 12.5, 0, Math.PI * 2);
      ctx.fill();

      // Nuvem estilizada acolhendo o pacote
      ctx.fillStyle = "rgba(248, 250, 252, 0.96)";
      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(-4.6, -1.2, 4.1, Math.PI * 0.55, Math.PI * 1.85);
      ctx.arc(0.2, -3.5, 4.9, Math.PI * 1.05, Math.PI * 1.95);
      ctx.arc(5.1, -1.0, 3.8, Math.PI * 1.3, Math.PI * 0.48);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Caixinha entrando suavemente na nuvem
      const easedTuck = 1 - (1 - tuck) ** 2.2;
      const boxY = 8.4 - easedTuck * 8.0;
      const boxScale = 1 - easedTuck * 0.28;
      ctx.save();
      ctx.translate(0, boxY);
      ctx.scale(boxScale, boxScale);
      ctx.fillStyle = rgbCss(APPROVAL_AMBER);
      ctx.strokeStyle = rgbCss(INK);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.rect(-3.6, -2.8, 7.2, 5.6);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = "#FEF3C7";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, -2.8);
      ctx.lineTo(0, 2.8);
      ctx.moveTo(-3.6, 0);
      ctx.lineTo(3.6, 0);
      ctx.stroke();
      ctx.restore();

      ctx.restore();
    });
    ctx.restore();
  }
}

export { CompassEngine as BotEngine };
