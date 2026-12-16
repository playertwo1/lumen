// The closed island: what stays at the top of the screen once the island is
// folded all the way, where a Mac has its notch. A PC has no notch to hide
// behind, so instead of vanishing (which left nothing to find it by) the
// island keeps a small black shape there, with one thing in it: Mochi (what a
// Mac shows on a screen without a notch), the time, the date and the time, the
// Claude plan's usage, what plays, or nothing at all.
// "hidden" keeps the old behaviour: nothing shows, the top edge wakes it.
// No DOM here: the island draws what this returns.

import { dominantPct, planColor, type PlanUsage } from "./plan";

export type ClosedIsland =
  | "mochi"
  | "time"
  | "datetime"
  | "claude"
  | "music"
  | "empty"
  | "hidden";

export const CLOSED_ISLANDS: readonly ClosedIsland[] = [
  "mochi",
  "time",
  "datetime",
  "claude",
  "music",
  "empty",
  "hidden",
];

/** A value this build doesn't know (written by a newer one) reads as the default. */
export function closedIsland(value: unknown): ClosedIsland {
  return CLOSED_ISLANDS.includes(value as ClosedIsland)
    ? (value as ClosedIsland)
    : "mochi";
}

/** The closed island's size where there is nothing but Mochi, in CSS px: the
 *  Mac's resting island on a screen without a notch (IslandScreenGeometry). */
export const CLOSED_H = 24;
export const CLOSED_MIN_W = 80;
/** Mochi in it, as on that Mac: centred, a little smaller than the island is tall. */
export const CLOSED_BOT_D = 18;
/** Widest: a long song title is cut, the island doesn't run across the screen. */
export const CLOSED_MAX_W = 280;
/** Room on each side of the text. */
export const CLOSED_PAD = 16;

export interface ClosedContent {
  text: string;
  /** A coloured dot before the text (the plan's gauge colour). */
  dot: string | null;
  /** A note before the text (what plays). */
  note: boolean;
  /** True when the closed island is showing the clickable observation stop control. */
  observacao?: boolean;
}

export interface ClosedObservacao {
  situacao: "observando" | "pausada" | "encerrada";
}

export interface ClosedInputs {
  now: Date;
  /** The interface's language, for the date and the time. */
  locale?: string;
  planUsage: PlanUsage | null;
  /** The song playing, if one plays on a declared music pill. */
  music: { title: string; artist: string } | null;
  /** Active or paused supervised observation overrides the closed island so stop stays reachable. */
  observacao?: ClosedObservacao | null;
}

/** True while supervised observation is active or paused. */
export function closedObservacaoActive(
  observacao?: ClosedObservacao | null,
): boolean {
  return observacao != null && observacao.situacao !== "encerrada";
}

/** True when the closed island should remain visible at CLOSED_H instead of collapsing to the wake strip. */
export function closedVisible(
  style: ClosedIsland,
  observacao?: ClosedObservacao | null,
): boolean {
  return style !== "hidden" || closedObservacaoActive(observacao);
}

function time(now: Date, locale?: string): string {
  return now.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
}

/**
 * What the closed island shows, or null when it shows nothing (the empty
 * shape, or no island at all). The Claude usage and the music fall back to
 * the time while there is nothing to show, so the island is never blank by
 * surprise. When supervised observation is active or paused, it takes over
 * the closed island so the stop control stays visible and clickable even if
 * the user chose the "hidden" closed style.
 */
export function closedContent(
  style: ClosedIsland,
  input: ClosedInputs,
): ClosedContent | null {
  if (closedObservacaoActive(input.observacao)) {
    const pausada = input.observacao?.situacao === "pausada";
    return {
      text: pausada ? "Observação pausada" : "Observando",
      dot: pausada ? "#9B968E" : "#E99A3D",
      note: false,
      observacao: true,
    };
  }
  const plain = (text: string): ClosedContent => ({
    text,
    dot: null,
    note: false,
  });
  switch (style) {
    case "hidden":
    case "empty":
    case "mochi":
      return null;
    case "time":
      return plain(time(input.now, input.locale));
    case "datetime": {
      const date = input.now.toLocaleDateString(input.locale, {
        weekday: "short",
        day: "numeric",
        month: "short",
      });
      return plain(`${date}  ${time(input.now, input.locale)}`);
    }
    case "claude": {
      const pct = dominantPct(input.planUsage, input.now.getTime());
      if (pct == null) return plain(time(input.now, input.locale));
      return {
        text: `Claude ${Math.round(pct)}%`,
        dot: planColor(pct),
        note: false,
      };
    }
    case "music": {
      const m = input.music;
      if (!m?.title) return plain(time(input.now, input.locale));
      return {
        text: m.artist ? `${m.title} · ${m.artist}` : m.title,
        dot: null,
        note: true,
      };
    }
  }
}

/** The closed island's width for a text `textWidth` px wide (0 for none). */
export function closedWidth(textWidth: number, extras = 0): number {
  if (!(textWidth > 0)) return CLOSED_MIN_W;
  const w = Math.ceil(textWidth + extras + CLOSED_PAD * 2);
  return Math.max(CLOSED_MIN_W, Math.min(CLOSED_MAX_W, w));
}
