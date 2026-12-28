// The Spotify pill and card — DOM ports of SpotifyPill / SpotifyCardView
// (SpotifyViews.swift) and the shared now-playing pieces (NowPlayingViews.swift
// and MusicControlButton). Sizes, colours and wording are the Mac's.
//
// What they show comes from src-tauri/src/spotify.rs (MPRIS on Linux, the
// system media controls on Windows) through
// island/spotify.ts. A click changes the page's copy at once and Spotify
// confirms it, as the Mac's controller does.

import { h, svg, clear, dot, setPressed, toggleButton } from "./dom";
import { ICONS } from "./icons";
import { Bridge } from "../core/bridge";
import { State, type AgentTask } from "../core/state";
import {
  SPOTIFY_GREEN,
  YTM_ID,
  Spotify,
  musicId,
  currentArtwork,
  isAd,
  spotifyPosition,
  volumeLevel,
  withPlaying,
  type SpotifyTrack,
} from "../core/spotify";
import {
  NowPlayingBar,
  buildNowPlayingHeader,
  buildNowPlayingPlayButton,
  createNowPlayingActions,
  createNowPlayingProgress,
  nowPlayingIconButton,
  syncNowPlayingArtwork,
} from "./now-playing";
import { createMiniBot } from "../mochi/minibots";
import { pillDefinition } from "../core/pills";
import { N_, t, tl } from "../i18n/runtime";

function lighter(hex: string, amount: number): string {
  const v = parseInt(hex.replace("#", ""), 16);
  const c = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((x) =>
    Math.min(255, Math.round(x + amount * 255)),
  );
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

// ── Controls (shared by the pill and the card) ───────────────────────────────

const playback = createNowPlayingActions({
  getState: () => Spotify.state,
  setState: (next) => {
    Spotify.state = next;
  },
  withPlaying,
  getSeekDuration: (s) => (s.track && !isAd(s.track) ? s.track.duration : null),
  sendPlayPause: () => Bridge.spotifyControl("playPause"),
  sendSeek: (target) => Bridge.spotifyControl("seek", target),
});

/** Play/pause, at once on the page, then in Spotify (SpotifyController.playPause). */
export function togglePlay() {
  playback.togglePlay();
}

const { seek } = playback;

function setFlag(which: "shuffle" | "repeat", on: boolean) {
  if (!Spotify.state.running) return;
  Spotify.state = { ...Spotify.state, [which]: on };
  State.notify();
  void Bridge.spotifyControl(which, on ? 1 : 0);
}

// A slider drag sends at most one volume every 120 ms (SpotifyController.setVolume).
let pendingVolume: number | null = null;
let volumeTimer: number | null = null;

function setVolume(value: number) {
  if (!Spotify.state.running) return;
  const v = Math.min(100, Math.max(0, Math.round(value)));
  Spotify.state = { ...Spotify.state, volume: v };
  State.notify();
  pendingVolume = v;
  if (volumeTimer != null) return;
  const send = () => {
    const next = pendingVolume;
    pendingVolume = null;
    if (next == null) {
      volumeTimer = null;
      return;
    }
    void Bridge.spotifyControl("volume", next);
    volumeTimer = window.setTimeout(send, 120);
  };
  send();
}

// ── Pill (overview right column) ──────────────────────────────────────────────

export interface SpotifyPillHost {
  el: HTMLElement;
  sync(): void;
}

/** MusicControlButton: a 20 px round button in the pill's colour. */
function pillButton(
  color: string,
  icon: string,
  onClick: () => void,
): HTMLButtonElement {
  const b = h(
    "button",
    { type: "button", class: "np-pill-btn hit-target" },
    svg(icon, 8),
  );
  b.style.borderColor = `${color}24`;
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick();
  });
  b.addEventListener("mouseenter", () => {
    b.style.background = `${color}2e`;
    b.style.borderColor = `${color}8c`;
    b.style.color = lighter(color, 0.3);
    b.style.boxShadow = `0 0 6px ${color}59`;
  });
  b.addEventListener("mouseleave", () => {
    b.style.background = "";
    b.style.borderColor = `${color}24`;
    b.style.color = "";
    b.style.boxShadow = "";
  });
  return b;
}

/**
 * SpotifyPill: the agent pill's look, with a mini Mochi that dances while
 * Spotify plays, and play/pause + next on hover or keyboard focus when a track
 * is loaded — kept as sibling buttons inside a non-interactive container.
 */
export function buildSpotifyPill(
  task: AgentTask,
  onTap: () => void,
): SpotifyPillHost {
  const color = task.color;
  const mini = createMiniBot(task, 24, () => State.spotifyPlaying);
  const label = h("span", { class: "lbl", text: task.name });
  const mainBtn = h(
    "button",
    { type: "button", class: "np-pill-main", onclick: onTap },
    mini,
    label,
  );
  const playBtn = pillButton(color, ICONS.play, togglePlay);
  const nextBtn = pillButton(
    color,
    ICONS.forward,
    () => void Bridge.spotifyControl("next"),
  );
  const controls = h("div", { class: "np-pill-controls" }, playBtn, nextBtn);
  const pill = h("div", { class: "pill np-pill" }, mainBtn, controls);
  pill.style.borderColor = `${color}24`;
  let hovered = false;
  let focused = false;
  let playing: boolean | null = null;

  const paintHighlight = () => {
    const active = hovered || focused;
    pill.style.background = active ? `${color}2e` : "";
    pill.style.borderColor = active ? `${color}8c` : `${color}24`;
    pill.style.boxShadow = active ? `0 2px 10px ${color}59` : "";
    label.style.color = active ? lighter(color, 0.3) : "";
  };

  const sync = () => {
    const s = Spotify.state;
    const current = State.tasks.find((x) => x.id === task.id);
    const name = current?.name ?? task.name;
    if (label.textContent !== name) label.textContent = name;
    const hasTrack = s.track != null;
    const show = (hovered || focused) && hasTrack;
    pill.classList.toggle("controls", show);
    playBtn.tabIndex = hasTrack ? 0 : -1;
    nextBtn.tabIndex = hasTrack ? 0 : -1;
    if (playing !== s.playing) {
      playing = s.playing;
      clear(playBtn);
      playBtn.append(svg(s.playing ? ICONS.pause : ICONS.play, 8));
    }
    const playLabel = s.playing ? t("Pause") : t("Play");
    const nextLabel = t("Next");
    playBtn.title = playLabel;
    playBtn.setAttribute("aria-label", playLabel);
    nextBtn.title = nextLabel;
    nextBtn.setAttribute("aria-label", nextLabel);
  };

  pill.addEventListener("mouseenter", () => {
    hovered = true;
    paintHighlight();
    sync();
  });
  pill.addEventListener("mouseleave", () => {
    hovered = false;
    paintHighlight();
    sync();
  });
  pill.addEventListener("focusin", () => {
    focused = true;
    paintHighlight();
    sync();
  });
  pill.addEventListener("focusout", (e: Event) => {
    const next = (e as FocusEvent).relatedTarget as Node | null;
    if (next && pill.contains(next)) return;
    focused = false;
    paintHighlight();
    sync();
  });
  sync();
  return { el: pill, sync };
}

// ── Card (overview left card) ─────────────────────────────────────────────────

export interface SpotifyCardHost {
  el: HTMLElement;
  sync(): void;
}

/** SpotifyCardView: now playing, or the idle card (not playing / not installed). */
export function buildSpotifyCard(): SpotifyCardHost {
  const green = SPOTIFY_GREEN;
  const el = h("div", { class: "np-root" });
  let showing: "playing" | "idle" | null = null;
  let shownTrack: SpotifyTrack | null = null;
  let volIconLevel = -1;

  // Now playing: artwork row, progress row, controls row.
  const head = buildNowPlayingHeader(green, () => void Bridge.spotifyOpen());
  const progress = createNowPlayingProgress({
    accent: green,
    getDuration: () => Spotify.state.track?.duration ?? 0,
    getPosition: (nowMs) => spotifyPosition(Spotify.state, nowMs),
    onSeek: seek,
    shouldTick: () =>
      Spotify.state.playing &&
      showing === "playing" &&
      el.isConnected &&
      State.mode === "expanded" &&
      State.view === "overview",
  });

  const shuffle = toggleButton({
    pressed: false,
    activeClass: null,
    label: tl("Shuffle"),
    attrs: { class: "np-icon" },
    children: [svg(ICONS.shuffle, 10, { stroke: 2.2 })],
    onClick: () => setFlag("shuffle", !Spotify.state.shuffle),
  });
  const prev = nowPlayingIconButton(
    ICONS.backward,
    11,
    () => void Bridge.spotifyControl("previous"),
    { color: "#C5C8CD" },
  );
  const next = nowPlayingIconButton(
    ICONS.forward,
    11,
    () => void Bridge.spotifyControl("next"),
    { color: "#C5C8CD" },
  );
  const repeat = toggleButton({
    pressed: false,
    activeClass: null,
    label: tl("Repeat"),
    attrs: { class: "np-icon" },
    children: [svg(ICONS.repeat, 10, { stroke: 2.2 })],
    onClick: () => setFlag("repeat", !Spotify.state.repeat),
  });
  const play = buildNowPlayingPlayButton(togglePlay);
  const volIcon = h("span", { class: "np-vol-icon" });
  const volume = new NowPlayingBar(
    green,
    (f) => setVolume(f * 100),
    (f) => setVolume(f * 100),
    {
      label: t("Volume"),
      max: 100,
      formatValue: (_fraction, value) => t("Volume {0}%", { 0: value }),
    },
  );
  const volumeBox = h("div", { class: "np-volume" }, volIcon, volume.el);
  const controls = h(
    "div",
    { class: "np-controls" },
    h("div", { class: "np-buttons" }, shuffle, prev, play.el, next, repeat),
    h("div", { class: "grow" }),
    volumeBox,
  );
  const playingEl = h(
    "div",
    { class: "np-card" },
    head.el,
    progress.el,
    controls,
  );

  // Idle: the same layout as the other idle cards.
  const idleDot = dot("#22C55E", 5);
  const idleText = h("span");
  const idleAction = h("button", {
    type: "button",
    class: "link-btn",
    style: `color:${green}d9`,
  });
  idleAction.addEventListener("click", () => void Bridge.spotifyOpen());
  const idleSub = h("span");
  const idleName = h("b", { text: "Spotify" });
  const idleEl = h(
    "div",
    { class: "int-card" },
    h("div", { class: "int-head" }, dot(green, 7), idleName, idleSub),
    h("div", { class: "int-status" }, idleDot, idleText),
    h("div", { class: "int-actions" }, idleAction),
  );

  function syncPlaying(track: SpotifyTrack) {
    const s = Spotify.state;
    if (shownTrack !== track) {
      shownTrack = track;
      head.title.textContent = isAd(track) ? t("Advertisement") : track.title;
      const sub = [track.artist, track.album].filter((x) => x).join(" · ");
      head.subtitle.textContent = sub;
      head.subtitle.style.display = sub ? "" : "none";
    } else if (isAd(track)) {
      head.title.textContent = t("Advertisement");
    }
    const youtube = musicId(State.settings.activeIntegrations) === YTM_ID;
    head.art.title = youtube
      ? t("Open {name}", { name: "YouTube Music" })
      : track.album
        ? t("{0} — open Spotify", { 0: track.album })
        : t("Open Spotify");
    head.art.setAttribute(
      "aria-label",
      t("Open {name}", { name: youtube ? "YouTube Music" : "Spotify" }),
    );
    syncNowPlayingArtwork(head.art, head.artImg, currentArtwork(s));

    progress.bar.enabled = !isAd(track) && track.duration > 0;
    progress.paint();

    shuffle.style.color = s.shuffle ? green : "var(--dim-2)";
    shuffle.title = s.shuffle ? t("Shuffle on") : t("Shuffle off");
    setPressed(shuffle, s.shuffle, null);
    repeat.style.color = s.repeat ? green : "var(--dim-2)";
    repeat.title = s.repeat ? t("Repeat on") : t("Repeat off");
    setPressed(repeat, s.repeat, null);
    prev.title = t("Previous");
    next.title = t("Next");
    play.sync(s.playing, s.playing ? t("Pause") : t("Play"));

    const level = volumeLevel(s.volume);
    if (level !== volIconLevel) {
      volIconLevel = level;
      clear(volIcon);
      volIcon.append(
        svg(
          [ICONS.volume0, ICONS.volume1, ICONS.volume2, ICONS.volume3][level],
          10,
          { stroke: 2.2 },
        ),
      );
    }
    volume.set(s.volume / 100);
    volumeBox.title = t("Volume {0}%", { 0: s.volume });
  }

  function syncIdle() {
    const def = pillDefinition(musicId(State.settings.activeIntegrations));
    const name = def?.name ?? "Spotify";
    const youtube = def?.id === YTM_ID;
    idleName.textContent = name;
    const installed = Spotify.state.installed || Spotify.state.running;
    idleDot.style.background = installed ? "#22C55E" : "#F4505E";
    idleText.textContent = installed
      ? t("Not playing")
      : t("Spotify not installed");
    idleAction.textContent = youtube
      ? t("Open {name}", { name })
      : installed
        ? t("Open Spotify")
        : t("Get Spotify");
    idleSub.textContent = t(def?.subtitle ?? N_("Integration"));
  }

  return {
    el,
    sync() {
      const track = Spotify.state.track;
      const want = track ? "playing" : "idle";
      if (want !== showing) {
        showing = want;
        clear(el);
        el.append(want === "playing" ? playingEl : idleEl);
        shownTrack = null;
      }
      if (track) syncPlaying(track);
      else syncIdle();
      progress.syncTimer();
    },
  };
}
