import type { BotStateName } from "../../core/layout";
import type {
  AnimationClip,
  AraraSpeciesId,
  MascotDefinition,
  MascotId,
  MascotKind,
} from "./types";

export const MASCOT_V3_BASE_URL = "/lumen/mascots-v3";
export const MASCOT_V3_FRAME_SIZE = 192;
export const MASCOT_V3_GRID_COLS = 4;
export const MASCOT_V3_GRID_ROWS = 4;
export const MASCOT_V3_FRAME_COUNT = 16;
export const MASCOT_V3_DEFAULT_FRAME_MS = 80;

const ALL_16: readonly number[] = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
];

function standardClips(
  characteristicFrames: readonly number[],
  idleFrame: number,
  options?: {
    workMs?: number;
    calmMs?: number;
    idleBlinkFrames?: readonly number[];
    celebrateFrames?: readonly number[];
    attentionFrames?: readonly number[];
    thinkFrames?: readonly number[];
    errorFrames?: readonly number[];
    sleepFrames?: readonly number[];
  },
): Record<string, AnimationClip> {
  const workMs = options?.workMs ?? 80;
  const calmMs = options?.calmMs ?? 120;
  const idleBlink = options?.idleBlinkFrames ?? [idleFrame];
  const celebrate =
    options?.celebrateFrames ?? characteristicFrames.slice(6, 12);
  const attention =
    options?.attentionFrames ?? characteristicFrames.slice(0, 4);
  const think = options?.thinkFrames ?? characteristicFrames.slice(2, 6);
  const error = options?.errorFrames ?? [idleFrame];
  const sleep = options?.sleepFrames ?? [idleFrame];

  return {
    idle: {
      id: "idle",
      frames: [idleFrame],
      frameDurations: [2600],
      loop: false,
      priority: 0,
      interruptible: true,
    },
    idleGesture: {
      id: "idleGesture",
      frames: idleBlink,
      frameDurations: idleBlink.map(() => calmMs),
      loop: false,
      priority: 1,
      interruptible: true,
      returnTo: "idle",
      cooldownMs: 8000,
    },
    characteristic: {
      id: "characteristic",
      frames: characteristicFrames,
      frameDurations: characteristicFrames.map(() => workMs),
      loop: true,
      priority: 2,
      interruptible: true,
      exclusiveArt: true,
    },
    working: {
      id: "working",
      frames: characteristicFrames,
      frameDurations: characteristicFrames.map(() => workMs),
      loop: true,
      priority: 3,
      interruptible: true,
    },
    thinking: {
      id: "thinking",
      frames: think,
      frameDurations: think.map(() => 150),
      loop: true,
      priority: 3,
      interruptible: true,
    },
    searching: {
      id: "searching",
      frames: characteristicFrames,
      frameDurations: characteristicFrames.map(() => 100),
      loop: true,
      priority: 3,
      interruptible: true,
    },
    attention: {
      id: "attention",
      frames: attention,
      frameDurations: attention.map(() => 160),
      loop: false,
      priority: 5,
      interruptible: true,
      returnTo: "idle",
    },
    finished: {
      id: "finished",
      frames: celebrate,
      frameDurations: celebrate.map(() => 90),
      loop: false,
      priority: 4,
      interruptible: true,
      returnTo: "idle",
    },
    error: {
      id: "error",
      frames: error,
      frameDurations: error.map(() => 240),
      loop: false,
      priority: 6,
      interruptible: true,
      returnTo: "idle",
    },
    sleeping: {
      id: "sleeping",
      frames: sleep,
      frameDurations: sleep.map(() => 480),
      loop: true,
      priority: 1,
      interruptible: true,
    },
  };
}

function defaultStateClips(): Record<BotStateName, string> {
  return {
    idle: "idle",
    working: "working",
    thinking: "thinking",
    searching: "searching",
    approval: "attention",
    question: "attention",
    error: "error",
    finished: "finished",
    ratelimit: "error",
    sleeping: "sleeping",
    dizzy: "error",
  };
}

function defineMascot(cfg: {
  id: MascotId;
  name: string;
  kind: MascotKind;
  personality: string;
  idleFrame?: number;
  anchorY?: number;
  workMs?: number;
  legacyFallback?: string;
  extraClips?: Record<string, AnimationClip>;
  clipOpts?: Parameters<typeof standardClips>[2];
}): MascotDefinition {
  const idleFrame = cfg.idleFrame ?? 0;
  const clips = {
    ...standardClips(ALL_16, idleFrame, {
      workMs: cfg.workMs,
      ...cfg.clipOpts,
    }),
    ...(cfg.extraClips ?? {}),
  };

  return {
    id: cfg.id,
    name: cfg.name,
    kind: cfg.kind,
    version: 3,
    atlasUrl: `${MASCOT_V3_BASE_URL}/${cfg.id}.webp`,
    frameWidth: MASCOT_V3_FRAME_SIZE,
    frameHeight: MASCOT_V3_FRAME_SIZE,
    cols: MASCOT_V3_GRID_COLS,
    rows: MASCOT_V3_GRID_ROWS,
    frameCount: MASCOT_V3_FRAME_COUNT,
    defaultFrameMs: cfg.workMs ?? MASCOT_V3_DEFAULT_FRAME_MS,
    anchorX: 0.5,
    anchorY: cfg.anchorY ?? (cfg.kind === "arara" ? 0.96 : 0.5),
    safeBounds: { x: 0.04, y: 0.04, w: 0.92, h: 0.92 },
    idleFrame,
    reducedMotionFrame: idleFrame,
    legacyFallback: cfg.legacyFallback ?? cfg.id,
    personality: cfg.personality,
    clips,
    stateClips: defaultStateClips(),
  };
}

function araraVoiceClips(opts: {
  idle: number;
  blink: readonly number[];
  speakSoft: readonly number[];
  speakLoud: readonly number[];
  flight: readonly number[];
}): Record<string, AnimationClip> {
  return {
    perch: {
      id: "perch",
      frames: [opts.idle],
      frameDurations: [2400],
      loop: false,
      priority: 0,
      interruptible: true,
    },
    blink: {
      id: "blink",
      frames: opts.blink,
      frameDurations: opts.blink.map(() => 100),
      loop: false,
      priority: 1,
      interruptible: true,
      returnTo: "perch",
    },
    speak_soft: {
      id: "speak_soft",
      frames: opts.speakSoft,
      frameDurations: opts.speakSoft.map(() => 110),
      loop: true,
      priority: 3,
      interruptible: true,
    },
    speak_loud: {
      id: "speak_loud",
      frames: opts.speakLoud,
      frameDurations: opts.speakLoud.map(() => 95),
      loop: true,
      priority: 4,
      interruptible: true,
    },
    flight: {
      id: "flight",
      frames: opts.flight,
      frameDurations: opts.flight.map(() => 90),
      loop: true,
      priority: 4,
      interruptible: true,
    },
  };
}

export const MASCOT_REGISTRY: Record<MascotId, MascotDefinition> = {
  claude: defineMascot({
    id: "claude",
    name: "Claude Code",
    kind: "agent",
    personality: "Inteligente, concentrado, simpático e brincalhão.",
    clipOpts: {
      idleBlinkFrames: [0, 5, 6, 7, 8, 9, 10, 0],
      celebrateFrames: [6, 7, 8, 9, 10, 11, 0],
      attentionFrames: [0, 1, 2, 0],
      thinkFrames: [4, 5, 6, 7],
      errorFrames: [5, 0],
    },
  }),
  "claude-desktop": defineMascot({
    id: "claude-desktop",
    name: "Claude Desktop",
    kind: "agent",
    personality: "Organizado, prestativo e levemente tímido.",
    clipOpts: {
      idleBlinkFrames: [0, 1, 2, 3, 0],
      celebrateFrames: [8, 9, 10, 11, 12, 0],
      attentionFrames: [4, 5, 6, 7],
      thinkFrames: [1, 2, 3, 4],
      errorFrames: [0],
    },
  }),
  codex: defineMascot({
    id: "codex",
    name: "Codex",
    kind: "agent",
    personality: "Ágil, curioso e tecnológico.",
    clipOpts: {
      idleBlinkFrames: [0, 6, 7, 6, 0],
      celebrateFrames: [0, 1, 2, 3, 4, 0],
      attentionFrames: [0, 1, 2],
      thinkFrames: [5, 6, 7, 8],
      errorFrames: [7],
    },
  }),
  chatgpt: defineMascot({
    id: "chatgpt",
    name: "ChatGPT",
    kind: "agent",
    personality: "Investigador, observador e curioso.",
    clipOpts: {
      idleBlinkFrames: [0, 7, 8, 7, 0],
      celebrateFrames: [11, 12, 13, 14, 15, 0],
      attentionFrames: [2, 3, 4, 5],
      thinkFrames: [5, 6, 9, 10],
      errorFrames: [7, 8],
    },
  }),
  antigravity: defineMascot({
    id: "antigravity",
    name: "Antigravity",
    kind: "agent",
    personality: "Leve, mágico e explorador.",
    clipOpts: {
      idleBlinkFrames: [0, 1, 2, 3, 0],
      celebrateFrames: [4, 5, 6, 7, 8, 9, 0],
      attentionFrames: [0, 4, 5],
      thinkFrames: [2, 3, 4, 5],
      errorFrames: [0],
    },
  }),
  gemini: defineMascot({
    id: "gemini",
    name: "Gemini CLI",
    kind: "agent",
    personality: "Dois pequenos companheiros inseparáveis.",
    clipOpts: {
      idleBlinkFrames: [0, 5, 6, 7, 0],
      celebrateFrames: [8, 9, 10, 11, 12, 0],
      attentionFrames: [12, 13, 14, 15],
      thinkFrames: [4, 5, 6, 7],
      sleepFrames: [5, 6],
    },
  }),
  opencode: defineMascot({
    id: "opencode",
    name: "OpenCode",
    kind: "agent",
    personality: "Protetor, amigável e forte.",
    clipOpts: {
      idleBlinkFrames: [0, 1, 2, 1, 0],
      celebrateFrames: [4, 5, 6, 7, 8, 9, 10, 0],
      attentionFrames: [2, 3, 4],
      thinkFrames: [1, 2, 3, 2],
      errorFrames: [13, 14, 0],
    },
  }),
  grok: defineMascot({
    id: "grok",
    name: "Grok",
    kind: "agent",
    personality: "Travesso, energético e divertido.",
    clipOpts: {
      idleBlinkFrames: [0, 1, 2, 1, 0],
      celebrateFrames: [5, 6, 7, 8, 9, 10, 0],
      attentionFrames: [0, 1, 5, 6],
      thinkFrames: [2, 3, 4, 5],
      errorFrames: [0],
    },
  }),
  hermes: defineMascot({
    id: "hermes",
    name: "Hermes",
    kind: "agent",
    personality: "Carinhoso, dedicado e mensageiro.",
    clipOpts: {
      idleBlinkFrames: [0, 3, 4, 5, 3, 0],
      celebrateFrames: [3, 4, 5, 6, 7, 8, 9, 0],
      attentionFrames: [0, 1, 2],
      thinkFrames: [9, 10, 11, 12],
      errorFrames: [0],
    },
  }),
  "youtube-music": defineMascot({
    id: "youtube-music",
    name: "YouTube Music",
    kind: "integration",
    personality: "Alegre, musical e expressivo.",
    clipOpts: {
      idleBlinkFrames: [0, 1, 2, 3, 0],
      celebrateFrames: [4, 5, 6, 7, 8, 9, 0],
      attentionFrames: [0, 1, 2],
      thinkFrames: [1, 2, 3, 4],
      errorFrames: [0],
    },
  }),
  mail: defineMascot({
    id: "mail",
    name: "E-mail",
    kind: "integration",
    personality: "Mensageiro delicado e atencioso.",
    clipOpts: {
      idleBlinkFrames: [0, 1, 2, 1, 0],
      celebrateFrames: [3, 4, 5, 6, 7, 8, 9, 0],
      attentionFrames: [3, 4, 5, 6],
      thinkFrames: [1, 2, 3, 4],
      errorFrames: [0],
    },
  }),
  generic: defineMascot({
    id: "generic",
    name: "Genérico",
    kind: "agent",
    personality: "Sábio, paciente e acolhedor.",
    clipOpts: {
      idleBlinkFrames: [0, 1, 2, 3, 0],
      celebrateFrames: [4, 5, 6, 7, 8, 0],
      attentionFrames: [0, 1, 2],
      thinkFrames: [4, 5, 6, 7],
      errorFrames: [0],
    },
  }),
  whatsapp: defineMascot({
    id: "whatsapp",
    name: "WhatsApp",
    kind: "integration",
    personality: "Comunicativo, acolhedor e expressivo.",
    clipOpts: {
      idleBlinkFrames: [0, 1, 2, 3, 4, 0],
      celebrateFrames: [8, 9, 10, 11, 12, 13, 0],
      attentionFrames: [5, 6, 7, 8],
      thinkFrames: [1, 2, 3, 4, 5],
      errorFrames: [0],
    },
  }),
  orca: defineMascot({
    id: "orca",
    name: "Orca",
    kind: "agent",
    personality: "Brincalhona, inteligente e curiosa.",
    clipOpts: {
      idleBlinkFrames: [0, 1, 2, 1, 0],
      celebrateFrames: [6, 7, 8, 9, 10, 11, 0],
      attentionFrames: [5, 6, 7, 8],
      thinkFrames: [2, 3, 4, 5],
      errorFrames: [0],
    },
  }),
  caninde: defineMascot({
    id: "caninde",
    name: "Arara-canindé",
    kind: "arara",
    personality: "Curiosa e atenta.",
    extraClips: araraVoiceClips({
      idle: 0,
      blink: [0, 1, 2, 0],
      speakSoft: [2, 3, 4, 3],
      speakLoud: [6, 7, 8, 9, 8, 7],
      flight: [6, 7, 8, 9, 10, 11],
    }),
    clipOpts: {
      idleBlinkFrames: [0, 1, 2, 3, 0],
      celebrateFrames: [6, 7, 8, 9, 10, 11, 0],
      attentionFrames: [2, 3, 4],
      thinkFrames: [1, 2, 3, 4],
    },
  }),
  azul: defineMascot({
    id: "azul",
    name: "Arara-azul",
    kind: "arara",
    personality: "Elegante e tranquila.",
    extraClips: araraVoiceClips({
      idle: 0,
      blink: [0, 9, 0],
      speakSoft: [1, 2, 3, 2],
      speakLoud: [5, 6, 7, 8, 7, 6],
      flight: [4, 5, 6, 7, 8, 10, 11, 12],
    }),
    clipOpts: {
      idleBlinkFrames: [0, 9, 10, 0],
      celebrateFrames: [5, 6, 7, 8, 10, 11, 0],
      attentionFrames: [1, 2, 3],
      thinkFrames: [2, 3, 4, 5],
    },
  }),
  vermelha: defineMascot({
    id: "vermelha",
    name: "Arara-vermelha",
    kind: "arara",
    personality: "Energética e divertida.",
    extraClips: araraVoiceClips({
      idle: 0,
      blink: [0, 1, 0],
      speakSoft: [2, 3, 4, 3],
      speakLoud: [5, 6, 7, 8, 9, 10],
      flight: [5, 6, 7, 8, 9, 10, 11],
    }),
    clipOpts: {
      idleBlinkFrames: [0, 1, 2, 1, 0],
      celebrateFrames: [5, 6, 7, 8, 9, 10, 11, 0],
      attentionFrames: [2, 3, 4],
      thinkFrames: [1, 2, 3, 4],
    },
  }),
  de_lear: defineMascot({
    id: "de_lear",
    name: "Arara-de-lear",
    kind: "arara",
    personality: "Sonolenta e carinhosa.",
    legacyFallback: "lear",
    extraClips: araraVoiceClips({
      idle: 0,
      blink: [0, 2, 3, 4, 2, 0],
      speakSoft: [1, 12, 13, 14],
      speakLoud: [5, 6, 7, 8, 9],
      flight: [6, 7, 8, 9, 10],
    }),
    clipOpts: {
      idleBlinkFrames: [0, 2, 3, 4, 0],
      celebrateFrames: [6, 7, 8, 9, 10, 0],
      attentionFrames: [13, 14, 15],
      thinkFrames: [1, 2, 3, 12],
      sleepFrames: [3, 4, 5],
    },
  }),
  maracana: defineMascot({
    id: "maracana",
    name: "Maracanã",
    kind: "arara",
    personality: "Comunicativa e tagarela.",
    extraClips: araraVoiceClips({
      idle: 0,
      blink: [0, 4, 5, 0],
      speakSoft: [1, 2, 3, 2],
      speakLoud: [2, 3, 6, 7, 8, 3],
      flight: [1, 2, 3, 7, 8, 9],
    }),
    clipOpts: {
      idleBlinkFrames: [0, 1, 2, 3, 0],
      celebrateFrames: [1, 2, 3, 6, 7, 8, 0],
      attentionFrames: [1, 2, 3],
      thinkFrames: [4, 5, 6, 7],
    },
  }),
};

export const ALL_MASCOT_IDS: readonly MascotId[] = Object.keys(
  MASCOT_REGISTRY,
) as MascotId[];

export const AGENT_MASCOT_IDS: readonly MascotId[] = ALL_MASCOT_IDS.filter(
  (id) => MASCOT_REGISTRY[id].kind !== "arara",
);

export const ARARA_MASCOT_IDS: readonly AraraSpeciesId[] = [
  "caninde",
  "azul",
  "vermelha",
  "de_lear",
  "maracana",
];

export function getMascotDefinition(id: string): MascotDefinition {
  if (id in MASCOT_REGISTRY) {
    return MASCOT_REGISTRY[id as MascotId];
  }
  return MASCOT_REGISTRY.generic;
}

export function getClipForState(
  def: MascotDefinition,
  state: BotStateName,
): AnimationClip {
  const clipId = def.stateClips[state] ?? "idle";
  return def.clips[clipId] ?? def.clips.idle;
}
