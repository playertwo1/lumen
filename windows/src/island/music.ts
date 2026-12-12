// O que o player de música e os perfis por app mandam de Rust (music.rs, app_profiles.rs) para a página:
// a pílula veste o título da faixa, o cartão lê o player de novo quando aparece e, com "Mostrar letra" ligado,
// busca a letra da faixa em cena (só então, só com o cartão na tela).

import { Bridge, onEvent } from "../core/bridge";
import { pillDefinition } from "../core/pills";
import { Music, PLAYER_ID, lyricsKey, type MusicState } from "../core/music";
import { State } from "../core/state";
import { musicCardVisible } from "../views/music";

export function registerMusicHandlers() {
  void onEvent<MusicState>("music-state", (s) => applyMusic(s));
  void onEvent<{ artKey: string; dataUrl: string }>("music-artwork", (art) => {
    Music.artwork = art;
    State.notify();
  });
  void onEvent<{ mode: string | null }>("app-profile", ({ mode }) => {
    const quiet = mode === "alerts";
    if (State.quietApp === quiet) return;
    State.quietApp = quiet;
    State.notify();
  });
  State.subscribe(() => {
    syncPillName();
    refreshWhenShown();
    ensureLyrics();
  });
}

/** Um aviso de Rust (ou a resposta de uma releitura). */
export function applyMusic(next: MusicState) {
  Music.state = next;
  syncPillName();
  ensureLyrics();
  State.notify();
}

/** A pílula veste o título da faixa; sem faixa, o nome dela. */
function syncPillName() {
  const task = State.tasks.find((x) => x.id === PLAYER_ID);
  if (!task) return;
  const name =
    Music.state.title ||
    (pillDefinition(PLAYER_ID)?.name ?? "Player de música");
  if (task.name !== name) task.name = name;
}

let shown = false;

function refreshWhenShown() {
  const now = musicCardVisible();
  if (now && !shown) void Bridge.musicRefresh().then((s) => s && applyMusic(s));
  shown = now;
}

let asking = "";

/**
 * A letra da faixa em cena. Só com o switch ligado e o cartão na tela; uma faixa por vez, e a mesma não é
 * pedida duas vezes (Rust ainda a guarda em disco).
 */
function ensureLyrics() {
  const s = Music.state;
  if (
    !State.settings.showLyrics ||
    !s.running ||
    !s.title ||
    !musicCardVisible()
  )
    return;
  const key = lyricsKey(s);
  if (Music.lyrics.key === key && (Music.lyrics.done || asking === key)) return;
  if (Music.lyrics.key !== key)
    Music.lyrics = { key, lines: null, done: false };
  asking = key;
  void Bridge.musicLyrics(s.artist, s.title, s.album, s.duration)
    .then((found) => {
      if (lyricsKey(Music.state) !== key) return;
      Music.lyrics = {
        key,
        lines: found && found.lines.length > 0 ? found.lines : null,
        done: true,
      };
    })
    .catch(() => {
      if (lyricsKey(Music.state) === key)
        Music.lyrics = { key, lines: null, done: true };
    })
    .finally(() => {
      if (asking === key) asking = "";
      State.notify();
    });
}
