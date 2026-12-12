// O cartão do "Player de música": capa, título, artista, anterior / tocar / próxima, progresso e, com
// "Mostrar letra" ligado, a linha da letra em cena. No estilo do cartão do Spotify (as mesmas classes np-*),
// sem mexer nele. O que mostra vem de src-tauri/src/music.rs, pelos eventos de island/music.ts.

import { AccessibleSlider, h, svg, clear, dot } from "./dom";
import { ICONS } from "./icons";
import { Bridge } from "../core/bridge";
import { State } from "../core/state";
import { formatTime } from "../core/spotify";
import {
  Music, PLAYER_ID, currentCover, lyricWindow, musicPosition, withMusicPlaying,
} from "../core/music";
import { pillDefinition } from "../core/pills";

export interface MusicCardHost {
  el: HTMLElement;
  sync(): void;
}

/** O cartão está na tela: ilha aberta, visão geral, pílula do player em foco. */
export function musicCardVisible(): boolean {
  return State.mode === "expanded" && State.view === "overview" && State.focusTask?.id === PLAYER_ID;
}

function togglePlay() {
  const s = Music.state;
  if (!s.running) return;
  Music.state = withMusicPlaying(s, !s.playing, Date.now());
  State.notify();
  void Bridge.musicControl("playPause");
}

function seek(seconds: number) {
  const s = Music.state;
  if (!s.running || s.duration <= 0) return;
  const target = Math.min(Math.max(0, seconds), Math.max(0, s.duration - 1));
  Music.state = { ...s, position: target, positionAt: Date.now() };
  State.notify();
  void Bridge.musicControl("seek", target);
}

function iconButton(icon: string, size: number, onClick: () => void, title: string): HTMLElement {
  const b = h("button", { type: "button", class: "np-icon", title, "aria-label": title }, svg(icon, size));
  b.style.color = "#C5C8CD";
  b.addEventListener("click", onClick);
  return b;
}

export function buildMusicCard(): MusicCardHost {
  const accent = pillDefinition(PLAYER_ID)?.color ?? "#8B5CF6";

  const art = h("div", { class: "np-art" });
  const artImg = h("img", { alt: "", draggable: "false" }) as HTMLImageElement;
  const artNote = svg(ICONS.musicNote, 16);
  artNote.style.color = `${accent}b3`;
  art.append(artNote, artImg);
  const title = h("span", { class: "np-title" });
  const subtitle = h("div", { class: "np-sub" });
  const head = h("div", { class: "np-head" },
    art,
    h("div", { class: "np-text" }, h("div", { class: "np-title-row" }, dot(accent, 6), title), subtitle),
  );

  const lyric = h("div", { class: "np-lyric" });
  lyric.style.color = accent;

  let dragFraction: number | null = null;
  const elapsed = h("span", { class: "np-time elapsed" });
  const remaining = h("span", { class: "np-time remaining" });
  const progress = new AccessibleSlider({
    accent,
    label: "Progresso da reprodução",
    min: 0,
    max: 100,
    formatValue: (f) => {
      const d = Music.state.duration;
      return d > 0 ? `${formatTime(f * d)} / ${formatTime(d)}` : `${Math.round(f * 100)}%`;
    },
    onChange: (f) => {
      dragFraction = f;
      paintProgress();
    },
    onCommit: (f) => {
      dragFraction = null;
      seek(f * Music.state.duration);
    },
  });
  const progressRow = h("div", { class: "np-progress" }, elapsed, progress.el, remaining);

  const prev = iconButton(ICONS.backward, 11, () => void Bridge.musicControl("previous"), "Anterior");
  const next = iconButton(ICONS.forward, 11, () => void Bridge.musicControl("next"), "Próxima");
  const play = h("button", { type: "button", class: "np-play", onclick: togglePlay });
  const letra = h("button", { type: "button", class: "np-letra", text: "Letra", onclick: toggleLyrics });
  const controls = h("div", { class: "np-controls" },
    h("div", { class: "np-buttons" }, prev, play, next),
    h("div", { class: "grow" }),
    letra,
  );
  const playingEl = h("div", { class: "np-card" }, head, lyric, progressRow, controls);

  const idleEl = h("div", { class: "int-card" },
    h("div", { class: "int-head" }, dot(accent, 7), h("b", { text: "Player de música" })),
    h("div", { class: "int-status" }, dot("#22C55E", 5),
      h("span", { text: "Nada tocando. Toque algo no navegador, no Apple Music, no VLC ou em outro player." })),
  );

  const el = h("div", { class: "np-root" });
  let showing: "playing" | "idle" | null = null;
  let shownKey = "";
  let playIcon: boolean | null = null;
  let timer: number | null = null;

  function toggleLyrics() {
    State.settings.showLyrics = !State.settings.showLyrics;
    // Rust só busca com o switch já salvo: a busca espera o salvamento.
    Music.lyrics = { key: "", lines: null, done: false };
    void Bridge.saveSettings(State.settings).finally(() => State.notify());
  }

  function paintProgress() {
    const s = Music.state;
    const d = s.duration;
    const pos = dragFraction != null ? dragFraction * d : musicPosition(s, Date.now());
    const f = dragFraction ?? (d > 0 ? Math.min(1, Math.max(0, pos / d)) : 0);
    if (d > 0) {
      progress.setRange(0, Math.round(d));
      progress.setSteps(Math.min(0.05, 5 / d), Math.min(0.1, 15 / d));
    } else {
      progress.setRange(0, 100);
      progress.setSteps(0.05, 0.1);
    }
    progress.set(f);
    elapsed.textContent = formatTime(f * d);
    remaining.textContent = d > 0 ? `-${formatTime(Math.max(0, d - f * d))}` : "";
    paintLyric(pos);
  }

  function paintLyric(pos: number) {
    const on = State.settings.showLyrics;
    lyric.style.display = on ? "" : "none";
    letra.classList.toggle("on", on);
    letra.title = on ? "Esconder a letra" : "Mostrar a letra (busca na LRCLIB, sem chave)";
    letra.style.color = on ? accent : "#6B7079";
    if (!on) return;
    const lines = Music.lyrics.lines;
    const { current } = lyricWindow(lines, pos);
    const text = current || (lines ? "" : Music.lyrics.done ? "Sem letra sincronizada para esta faixa" : "Buscando a letra…");
    if (lyric.textContent !== text) lyric.textContent = text;
    lyric.classList.toggle("muted", !current);
  }

  /** O relógio anda duas vezes por segundo, só com o cartão na tela e a música tocando. */
  function syncTimer() {
    const run = Music.state.playing && showing === "playing" && el.isConnected && musicCardVisible();
    if (run && timer == null) {
      timer = window.setInterval(() => {
        if (!(Music.state.playing && el.isConnected && musicCardVisible())) {
          if (timer != null) window.clearInterval(timer);
          timer = null;
          return;
        }
        paintProgress();
      }, 500);
    } else if (!run && timer != null) {
      window.clearInterval(timer);
      timer = null;
    }
  }

  function syncPlaying() {
    const s = Music.state;
    const key = `${s.title}\u001f${s.artist}\u001f${s.app}`;
    if (key !== shownKey) {
      shownKey = key;
      title.textContent = s.title;
      const sub = [s.artist, s.app].filter((x) => x).join(" · ");
      subtitle.textContent = sub;
      subtitle.style.display = sub ? "" : "none";
    }
    const cover = currentCover(s);
    if (cover) {
      if (artImg.getAttribute("src") !== cover) artImg.setAttribute("src", cover);
      art.classList.add("has-art");
    } else {
      art.classList.remove("has-art");
      artImg.removeAttribute("src");
    }
    progress.enabled = s.duration > 0;
    paintProgress();
    if (playIcon !== s.playing) {
      playIcon = s.playing;
      clear(play);
      const icon = svg(s.playing ? ICONS.pause : ICONS.play, 9);
      if (!s.playing) icon.style.transform = "translateX(1px)";
      play.append(icon);
    }
    play.title = s.playing ? "Pausar" : "Tocar";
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
      }
      if (want === "playing") syncPlaying();
      syncTimer();
    },
  };
}
