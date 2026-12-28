// Shared now-playing card primitives used by both views/spotify.ts and
// views/music.ts: scrub/volume bar, icon buttons, artwork header, play/pause
// button icon sync, progress row + 500 ms timer loop, and optimistic playback
// actions.

import { h, svg, clear, dot } from "./dom";
import { ICONS } from "./icons";
import { State } from "../core/state";
import { formatTime } from "../core/spotify";
import { t } from "../i18n/runtime";

// ── Optimistic playback actions ───────────────────────────────────────────────

export interface NowPlayingPlaybackState {
  running: boolean;
  playing: boolean;
  position: number;
  positionAt: number;
}

export interface NowPlayingActionsConfig<S extends NowPlayingPlaybackState> {
  getState: () => S;
  setState: (next: S) => void;
  withPlaying: (state: S, playing: boolean, nowMs: number) => S;
  /** Returns the track duration to clamp seeks against, or null when seeking is disallowed. */
  getSeekDuration: (state: S) => number | null;
  sendPlayPause: () => Promise<unknown>;
  sendSeek: (seconds: number) => Promise<unknown>;
}

export interface NowPlayingActions {
  togglePlay(): void;
  seek(seconds: number): void;
}

/** Play/pause and seek updated optimistically on the page before the player confirms. */
export function createNowPlayingActions<S extends NowPlayingPlaybackState>(
  config: NowPlayingActionsConfig<S>,
): NowPlayingActions {
  const togglePlay = () => {
    const s = config.getState();
    if (!s.running) return;
    config.setState(config.withPlaying(s, !s.playing, Date.now()));
    State.notify();
    void config.sendPlayPause();
  };

  const seek = (seconds: number) => {
    const s = config.getState();
    if (!s.running) return;
    const duration = config.getSeekDuration(s);
    if (duration == null) return;
    const target = Math.min(Math.max(0, seconds), Math.max(0, duration - 1));
    config.setState({ ...s, position: target, positionAt: Date.now() });
    State.notify();
    void config.sendSeek(target);
  };

  return { togglePlay, seek };
}

// ── Scrub / volume bar ────────────────────────────────────────────────────────

/**
 * NowPlayingBar: a grey track whose filled part takes the card's accent colour
 * and grows a knob under the pointer; drag or click anywhere on it.
 */
export class NowPlayingBar {
  readonly el: HTMLElement;
  private fill: HTMLElement;
  private knob: HTMLElement;
  private hovering = false;
  private dragging = false;
  private focused = false;
  private fraction = 0;
  private _enabled = true;
  private max = 100;
  private label: string;
  private formatValue?: (fraction: number, value: number) => string;
  private accent: string;
  private onChange: (f: number) => void;
  private onCommit: (f: number) => void;

  constructor(
    accent: string,
    onChange: (f: number) => void,
    onCommit: (f: number) => void,
    options: {
      label?: string;
      max?: number;
      formatValue?: (fraction: number, value: number) => string;
    } = {},
  ) {
    this.max = options.max ?? 100;
    this.label = options.label ?? t("Position");
    this.formatValue = options.formatValue;
    this.accent = accent;
    this.onChange = onChange;
    this.onCommit = onCommit;
    this.fill = h("i", { class: "np-fill" });
    this.knob = h("i", { class: "np-knob" });
    this.fill.style.background = "#C5C8CD";
    this.el = h(
      "div",
      {
        class: "np-bar hit-target",
        role: "slider",
        tabindex: "0",
        "aria-label": this.label,
        "aria-valuemin": "0",
        "aria-valuemax": "100",
        "aria-valuenow": "0",
      },
      h("i", { class: "np-track" }),
      this.fill,
      this.knob,
    );
    this.el.addEventListener("mouseenter", () => {
      this.hovering = true;
      this.paint();
    });
    this.el.addEventListener("mouseleave", () => {
      this.hovering = false;
      this.paint();
    });
    this.el.addEventListener("focus", () => {
      this.focused = true;
      this.paint();
    });
    this.el.addEventListener("blur", () => {
      this.focused = false;
      this.paint();
    });
    this.el.addEventListener("pointerdown", (e) => {
      if (!this.enabled || e.button !== 0) return;
      e.stopPropagation();
      this.dragging = true;
      try {
        this.el.setPointerCapture(e.pointerId);
      } catch {
        /* capture is a nicety */
      }
      this.onChange(this.at(e.clientX));
      this.paint();
    });
    this.el.addEventListener("pointermove", (e) => {
      if (this.dragging) this.onChange(this.at(e.clientX));
    });
    const end = (e: PointerEvent) => {
      if (!this.dragging) return;
      this.dragging = false;
      this.onCommit(this.at(e.clientX));
      this.paint();
    };
    this.el.addEventListener("pointerup", end);
    this.el.addEventListener("pointercancel", end);
    this.el.addEventListener("keydown", (e) => {
      if (!this.enabled) return;
      let next: number | null = null;
      switch (e.key) {
        case "ArrowRight":
        case "ArrowUp":
          next = this.fraction + 0.05;
          break;
        case "ArrowLeft":
        case "ArrowDown":
          next = this.fraction - 0.05;
          break;
        case "PageUp":
          next = this.fraction + 0.1;
          break;
        case "PageDown":
          next = this.fraction - 0.1;
          break;
        case "Home":
          next = 0;
          break;
        case "End":
          next = 1;
          break;
        default:
          return;
      }
      e.preventDefault();
      e.stopPropagation();
      const value = Math.min(1, Math.max(0, next));
      this.set(value);
      this.onChange(value);
      this.onCommit(value);
    });
  }

  get active(): boolean {
    return this._enabled && (this.hovering || this.dragging || this.focused);
  }

  get enabled(): boolean {
    return this._enabled;
  }

  set enabled(on: boolean) {
    if (this._enabled === on) return;
    this._enabled = on;
    this.el.setAttribute("tabindex", on ? "0" : "-1");
    if (on) this.el.removeAttribute("aria-disabled");
    else this.el.setAttribute("aria-disabled", "true");
    this.paint();
  }

  private at(clientX: number): number {
    const r = this.el.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - r.left) / Math.max(1, r.width)));
  }

  set(fraction: number, max = this.max) {
    this.max = Math.max(0, max);
    this.fraction = Math.min(1, Math.max(0, fraction));
    this.el.setAttribute("aria-valuemax", String(this.max));
    this.el.setAttribute(
      "aria-valuenow",
      String(Math.round(this.fraction * this.max)),
    );
    this.el.setAttribute(
      "aria-valuetext",
      this.formatValue?.(this.fraction, Math.round(this.fraction * this.max)) ??
        formatTime(this.fraction * this.max),
    );
    this.paint();
  }

  private paint() {
    const active = this.active;
    this.el.classList.toggle("active", active);
    const pct = `${this.fraction * 100}%`;
    this.fill.style.width = pct;
    this.fill.style.background = active ? this.accent : "#C5C8CD";
    this.knob.style.left = `clamp(0px, calc(${pct} - 4.5px), calc(100% - 9px))`;
  }
}

// ── Icon & play buttons ───────────────────────────────────────────────────────

export interface NowPlayingIconButtonOptions {
  stroke?: number;
  title?: string;
  color?: string;
}

/** NowPlayingIconButton: an icon that brightens under the pointer. */
export function nowPlayingIconButton(
  icon: string,
  size: number,
  onClick: () => void,
  options: NowPlayingIconButtonOptions = {},
): HTMLElement {
  const attrs: Record<string, string> = { type: "button", class: "np-icon" };
  if (options.title) attrs.title = options.title;
  const b = h(
    "button",
    attrs,
    svg(icon, size, options.stroke ? { stroke: options.stroke } : {}),
  );
  if (options.color) b.style.color = options.color;
  b.addEventListener("click", onClick);
  return b;
}

export interface NowPlayingPlayButton {
  el: HTMLElement;
  sync(playing: boolean, title: string): void;
}

/** Play/pause round button: swaps the 9 px icon and nudges the play triangle by 1 px. */
export function buildNowPlayingPlayButton(
  onClick: () => void,
): NowPlayingPlayButton {
  const el = h("button", { class: "np-play", onclick: onClick });
  let shown: boolean | null = null;
  return {
    el,
    sync(playing: boolean, title: string) {
      if (shown !== playing) {
        shown = playing;
        clear(el);
        const icon = svg(playing ? ICONS.pause : ICONS.play, 9);
        if (!playing) icon.style.transform = "translateX(1px)";
        el.append(icon);
      }
      el.title = title;
    },
  };
}

// ── Artwork header ────────────────────────────────────────────────────────────

export interface NowPlayingHeader {
  el: HTMLElement;
  art: HTMLElement;
  artImg: HTMLImageElement;
  title: HTMLElement;
  subtitle: HTMLElement;
}

/** Artwork thumbnail (with music-note fallback), coloured dot, title and subtitle. */
export function buildNowPlayingHeader(
  accent: string,
  onArtClick?: () => void,
): NowPlayingHeader {
  const art = h(onArtClick ? "button" : "div", {
    class: "np-art",
    ...(onArtClick
      ? { type: "button", "aria-label": t("Open {name}", { name: "Spotify" }) }
      : {}),
  });
  const artImg = h("img", { alt: "", draggable: "false" }) as HTMLImageElement;
  const artNote = svg(ICONS.musicNote, 16);
  artNote.style.color = `${accent}b3`;
  art.append(artNote, artImg);
  if (onArtClick) art.addEventListener("click", onArtClick);
  const title = h("span", { class: "np-title" });
  const subtitle = h("div", { class: "np-sub" });
  const el = h(
    "div",
    { class: "np-head" },
    art,
    h(
      "div",
      { class: "np-text" },
      h("div", { class: "np-title-row" }, dot(accent, 6), title),
      subtitle,
    ),
  );
  return { el, art, artImg, title, subtitle };
}

/** Toggles `.has-art` and keeps the cover image `src` in sync with the current track. */
export function syncNowPlayingArtwork(
  art: HTMLElement,
  artImg: HTMLImageElement,
  cover: string | null,
): void {
  if (cover) {
    if (artImg.getAttribute("src") !== cover) artImg.setAttribute("src", cover);
    art.classList.add("has-art");
  } else {
    art.classList.remove("has-art");
    artImg.removeAttribute("src");
  }
}

// ── Progress row & 500 ms timer ───────────────────────────────────────────────

export interface NowPlayingProgressOptions {
  accent: string;
  getDuration: () => number;
  getPosition: (nowMs: number) => number;
  onSeek: (seconds: number) => void;
  onPosition?: (seconds: number) => void;
  /** True while the timer should tick (playing, card mounted, and visible on screen). */
  shouldTick: () => boolean;
}

export interface NowPlayingProgress {
  el: HTMLElement;
  bar: NowPlayingBar;
  paint(): void;
  syncTimer(): void;
}

/** Progress row (elapsed, scrub bar, remaining) with a visibility-gated 500 ms clock. */
export function createNowPlayingProgress(
  options: NowPlayingProgressOptions,
): NowPlayingProgress {
  let dragFraction: number | null = null;
  let timer: number | null = null;
  const elapsed = h("span", { class: "np-time elapsed" });
  const remaining = h("span", { class: "np-time remaining" });

  function paint() {
    const d = options.getDuration();
    const pos =
      dragFraction != null ? dragFraction * d : options.getPosition(Date.now());
    const f = dragFraction ?? (d > 0 ? Math.min(1, Math.max(0, pos / d)) : 0);
    bar.set(f, d);
    elapsed.textContent = formatTime(f * d);
    remaining.textContent =
      d > 0 ? `-${formatTime(Math.max(0, d - f * d))}` : "";
    options.onPosition?.(pos);
  }

  const bar = new NowPlayingBar(
    options.accent,
    (f) => {
      dragFraction = f;
      paint();
    },
    (f) => {
      const d = options.getDuration();
      dragFraction = null;
      options.onSeek(f * d);
    },
    {
      label: t("Position"),
      max: options.getDuration(),
      formatValue: (_fraction, value) => formatTime(value),
    },
  );
  const el = h("div", { class: "np-progress" }, elapsed, bar.el, remaining);

  function stopTimer() {
    if (timer != null) {
      window.clearInterval(timer);
      timer = null;
    }
  }

  function syncTimer() {
    const run = options.shouldTick();
    if (run && timer == null) {
      timer = window.setInterval(() => {
        if (!options.shouldTick()) {
          stopTimer();
          return;
        }
        paint();
      }, 500);
    } else if (!run && timer != null) {
      stopTimer();
    }
  }

  return { el, bar, paint, syncTimer };
}
