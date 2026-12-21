import type { BotStateName } from "../../core/layout";
import type { LumenCharacter } from "../compass-engine";

export type AraraSpeciesId =
  | "caninde"
  | "azul"
  | "vermelha"
  | "de_lear"
  | "maracana";

export type MascotId = LumenCharacter | AraraSpeciesId;

export type MascotKind = "agent" | "integration" | "arara";

export type MascotStyle = "v3" | "classic";

export type AraraStyle = "v3" | "pixel" | "none";

export type MascotMotionMode = "full" | "subtle" | "reduced" | "static";

export interface MascotSafeBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AnimationClip {
  id: string;
  /** Frame indices (0..15) inside the character's 4x4 V3 atlas. */
  frames: readonly number[];
  /** Optional per-frame durations in ms (falls back to defaultFrameMs). */
  frameDurations?: readonly number[];
  loop: boolean;
  priority: number;
  interruptible: boolean;
  returnTo?: string;
  cooldownMs?: number;
  /** True when the clip uses poses dedicated to this semantic state (not reused characteristic frames). */
  exclusiveArt?: boolean;
}

export interface MascotDefinition {
  id: MascotId;
  name: string;
  kind: MascotKind;
  version: 3;
  atlasUrl: string;
  frameWidth: number;
  frameHeight: number;
  cols: number;
  rows: number;
  frameCount: number;
  defaultFrameMs: number;
  anchorX: number;
  anchorY: number;
  safeBounds: MascotSafeBounds;
  idleFrame: number;
  reducedMotionFrame: number;
  /** Optional fallback pixel/classic key for legacy mode. */
  legacyFallback: string;
  /** One-line personality summary (pt-BR). */
  personality: string;
  clips: Record<string, AnimationClip>;
  /** Maps every BotStateName to a clip id in `clips`. */
  stateClips: Record<BotStateName, string>;
}

export interface MascotPreferences {
  style: MascotStyle;
  araraStyle: AraraStyle;
  motion: MascotMotionMode;
  idleAnimations: boolean;
  completionReactions: boolean;
  mouseReactions: boolean;
}

export interface MascotManifestEntry {
  id: MascotId;
  name: string;
  kind: MascotKind;
  source: string;
  atlas: string;
  atlasWidth: number;
  atlasHeight: number;
  frameWidth: number;
  frameHeight: number;
  cols: number;
  rows: number;
  frameCount: number;
  defaultFrameMs: number;
  idleFrame: number;
  reducedMotionFrame: number;
  anchorX: number;
  anchorY: number;
  safeBounds: MascotSafeBounds;
  hasAudioFrames: boolean;
  fileBytes: number;
  sha256: string;
}

export interface MascotManifest {
  version: number;
  format: string;
  grid: { cols: number; rows: number; frames: number };
  frameSize: number;
  quality: number;
  sourceCommit: string;
  totalCharacters: number;
  totalFrames: number;
  totalBytes: number;
  characters: Record<string, MascotManifestEntry>;
}
