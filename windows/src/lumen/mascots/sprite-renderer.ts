import type { AnimationClip, MascotDefinition } from "./types";

export interface ClipFrameResult {
  frameIndex: number;
  finished: boolean;
  progress: number;
}

/**
 * Resolve o quadro atual de um clipe dado o tempo decorrido (ms).
 * Suporta durações variáveis por quadro e fechamento suave de loop.
 */
export function resolveClipFrame(
  clip: AnimationClip,
  elapsedMs: number,
  speedMultiplier = 1,
): ClipFrameResult {
  const frames = clip.frames;
  if (frames.length === 0) {
    return { frameIndex: 0, finished: true, progress: 1 };
  }
  if (frames.length === 1) {
    return { frameIndex: frames[0], finished: !clip.loop, progress: 1 };
  }

  const speed = Math.max(0.1, speedMultiplier);
  const t = Math.max(0, elapsedMs) * speed;
  const durations = clip.frameDurations;
  const total = durations
    ? durations.reduce((sum, d) => sum + Math.max(16, d), 0)
    : frames.length * 80;

  if (total <= 0) {
    return { frameIndex: frames[0], finished: !clip.loop, progress: 1 };
  }

  if (!clip.loop && t >= total) {
    return {
      frameIndex: frames[frames.length - 1],
      finished: true,
      progress: 1,
    };
  }

  const localT = clip.loop ? t % total : t;
  let acc = 0;
  for (let i = 0; i < frames.length; i++) {
    const dur = durations ? Math.max(16, durations[i] ?? 80) : 80;
    if (localT < acc + dur) {
      return {
        frameIndex: frames[i],
        finished: false,
        progress: Math.min(1, localT / total),
      };
    }
    acc += dur;
  }

  return {
    frameIndex: frames[frames.length - 1],
    finished: !clip.loop,
    progress: 1,
  };
}

/** Calcula o retângulo de origem (px) de um quadro dentro do atlas 4x4. */
export function atlasSourceRect(
  def: MascotDefinition,
  frameIndex: number,
): { sx: number; sy: number; sw: number; sh: number } {
  const safeIdx = Math.max(
    0,
    Math.min(def.frameCount - 1, Math.floor(frameIndex)),
  );
  const col = safeIdx % def.cols;
  const row = Math.floor(safeIdx / def.cols);
  return {
    sx: col * def.frameWidth,
    sy: row * def.frameHeight,
    sw: def.frameWidth,
    sh: def.frameHeight,
  };
}

export interface DrawV3Options {
  x: number;
  y: number;
  size: number;
  frameIndex: number;
  opacity?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
  compactBoost?: boolean;
}

/**
 * Desenha um quadro ilustrado da Família Lumen V3 em alta nitidez no Canvas 2D.
 * Preserva proporção, transparência, olhos e contornos mesmo em 22 px.
 */
export function drawV3SpriteFrame(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  def: MascotDefinition,
  opts: DrawV3Options,
): void {
  const { sx, sy, sw, sh } = atlasSourceRect(def, opts.frameIndex);
  const size = Math.max(1, opts.size);
  const boost = opts.compactBoost && size <= 36 ? 1.12 : 1;
  const drawW = size * boost;
  const drawH = size * boost;

  ctx.save();
  if (opts.opacity !== undefined) {
    ctx.globalAlpha *= Math.max(0, Math.min(1, opts.opacity));
  }
  ctx.imageSmoothingEnabled = true;
  if ("imageSmoothingQuality" in ctx) {
    ctx.imageSmoothingQuality = "high";
  }
  ctx.translate(opts.x, opts.y);
  if (opts.rotation) ctx.rotate(opts.rotation);
  if (opts.scaleX !== undefined || opts.scaleY !== undefined) {
    ctx.scale(opts.scaleX ?? 1, opts.scaleY ?? 1);
  }
  ctx.drawImage(source, sx, sy, sw, sh, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}
