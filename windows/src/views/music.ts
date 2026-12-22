// O cartão do "Player de música": capa, título, artista, anterior / tocar / próxima, progresso e, com
// "Mostrar letra" ligado, a linha da letra em cena. No estilo do cartão do Spotify (as mesmas classes np-*),
// sem mexer nele. O que mostra vem de src-tauri/src/music.rs, pelos eventos de island/music.ts.

import { h, clear, dot, setPressed, toggleButton } from "./dom";
import { ICONS } from "./icons";
import { Bridge } from "../core/bridge";
import { announce } from "../core/live-region";
import { State } from "../core/state";
import {
  Music,
  PLAYER_ID,
  currentCover,
  lyricWindow,
  musicCardVisible,
  musicPosition,
  withMusicPlaying,
} from "../core/music";
import { pillDefinition } from "../core/pills";
import {
  buildNowPlayingHeader,
  buildNowPlayingPlayButton,
  createNowPlayingActions,
  createNowPlayingProgress,
  nowPlayingIconButton,
  syncNowPlayingArtwork,
} from "./now-playing";

export { musicCardVisible };

export interface MusicCardHost {
  el: HTMLElement;
  sync(): void;
}

const { togglePlay, seek } = createNowPlayingActions({
  getState: () => Music.state,
  setState: (next) => {
    Music.state = next;
  },
  withPlaying: withMusicPlaying,
  getSeekDuration: (s) => (s.duration > 0 ? s.duration : null),
  sendPlayPause: () => Bridge.musicControl("playPause"),
  sendSeek: (target) => Bridge.musicControl("seek", target),
});

export function buildMusicCard(): MusicCardHost {
  const accent = pillDefinition(PLAYER_ID)?.color ?? "#E99A3D";
  const el = h("div", { class: "np-root" });
  let showing: "playing" | "idle" | null = null;
  let shownKey = "";
  let lastLyricStatus = "";

  const head = buildNowPlayingHeader(accent);
  const lyric = h("div", { class: "np-lyric" });
  lyric.style.color = accent;

  const prev = nowPlayingIconButton(
    ICONS.backward,
    11,
    () => void Bridge.musicControl("previous"),
    { title: "Anterior", color: "#C5C8CD" },
  );
  const next = nowPlayingIconButton(
    ICONS.forward,
    11,
    () => void Bridge.musicControl("next"),
    { title: "Próxima", color: "#C5C8CD" },
  );
  const play = buildNowPlayingPlayButton(togglePlay);
  const letra = toggleButton({
    pressed: State.settings.showLyrics,
    text: "Letra",
    attrs: { class: "np-letra hit-target" },
    onClick: toggleLyrics,
  });
  const controls = h(
    "div",
    { class: "np-controls" },
    h("div", { class: "np-buttons" }, prev, play.el, next),
    h("div", { class: "grow" }),
    letra,
  );

  function paintLyric(pos: number) {
    const on = State.settings.showLyrics;
    lyric.style.display = on ? "" : "none";
    setPressed(letra, on);
    letra.title = on
      ? "Esconder a letra"
      : "Mostrar a letra (busca na LRCLIB, sem chave)";
    letra.style.color = on ? accent : "var(--dim-2)";
    if (!on) {
      lastLyricStatus = "";
      return;
    }
    const lines = Music.lyrics.lines;
    const { current } = lyricWindow(lines, pos);
    const status = lines
      ? ""
      : Music.lyrics.done
        ? "Sem letra sincronizada para esta faixa"
        : "Buscando a letra…";
    const text = current || status;
    if (lyric.textContent !== text) lyric.textContent = text;
    lyric.classList.toggle("muted", !current);
    if (status) {
      if (status !== lastLyricStatus) {
        lastLyricStatus = status;
        announce(status, { politeness: "polite" });
      }
    } else {
      lastLyricStatus = "";
    }
  }

  const progress = createNowPlayingProgress({
    accent,
    getDuration: () => Music.state.duration,
    getPosition: (nowMs) => musicPosition(Music.state, nowMs),
    onSeek: seek,
    onPosition: paintLyric,
    shouldTick: () =>
      Music.state.playing &&
      showing === "playing" &&
      el.isConnected &&
      musicCardVisible(),
  });

  const playingEl = h(
    "div",
    { class: "np-card" },
    head.el,
    lyric,
    progress.el,
    controls,
  );

  const idleEl = h(
    "div",
    { class: "int-card" },
    h(
      "div",
      { class: "int-head" },
      dot(accent, 7),
      h("b", { text: "Player de música" }),
    ),
    h(
      "div",
      { class: "int-status" },
      dot("#22C55E", 5),
      h("span", {
        text: "Nada tocando. Toque algo no navegador, no Apple Music, no VLC ou em outro player.",
      }),
    ),
  );

  function toggleLyrics() {
    State.settings.showLyrics = !State.settings.showLyrics;
    setPressed(letra, State.settings.showLyrics);
    lastLyricStatus = "";
    // Rust só busca com o switch já salvo: a busca espera o salvamento.
    Music.lyrics = { key: "", lines: null, done: false };
    void Bridge.saveSettings(State.settings).finally(() => State.notify());
  }

  function syncPlaying() {
    const s = Music.state;
    const key = `${s.title}\u001f${s.artist}\u001f${s.app}`;
    if (key !== shownKey) {
      shownKey = key;
      lastLyricStatus = "";
      head.title.textContent = s.title;
      const sub = [s.artist, s.app].filter((x) => x).join(" · ");
      head.subtitle.textContent = sub;
      head.subtitle.style.display = sub ? "" : "none";
    }
    syncNowPlayingArtwork(head.art, head.artImg, currentCover(s));
    progress.bar.enabled = s.duration > 0;
    progress.paint();
    play.sync(s.playing, s.playing ? "Pausar" : "Tocar");
  }

  return {
    el,
    sync() {
      const want = Music.state.running ? "playing" : "idle";
      if (want !== showing) {
        showing = want;
        clear(el);
        el.append(want === "playing" ? playingEl : idleEl);
        shownKey = "";
        lastLyricStatus = "";
      }
      if (want === "playing") syncPlaying();
      progress.syncTimer();
    },
  };
}
