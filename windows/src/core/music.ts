// A pílula "Player de música": qualquer player que fale com os controles de mídia do Windows
// (src-tauri/src/music.rs), com a letra sincronizada da LRCLIB quando a pessoa liga "Mostrar letra".
// A pílula do Spotify continua a de sempre (core/spotify.ts); esta é outra.

import { State } from "./state";

export const PLAYER_ID = "integration_player";

/** O cartão está na tela: ilha aberta, visão geral, pílula do player em foco. */
export function musicCardVisible(): boolean {
  return (
    State.mode === "expanded" &&
    State.view === "overview" &&
    State.focusTask?.id === PLAYER_ID
  );
}

export interface MusicState {
  /** Há uma sessão de mídia com faixa. */
  running: boolean;
  /** O programa dono da sessão ("chrome", "Spotify"). */
  app: string;
  title: string;
  artist: string;
  album: string;
  /** Segundos. */
  duration: number;
  playing: boolean;
  /** Segundos em `positionAt` (ms Unix); tocando, segue daí. */
  position: number;
  positionAt: number;
  /** Muda com a faixa: casa a capa com ela. */
  artKey: string;
}

export const IDLE_MUSIC: MusicState = {
  running: false,
  app: "",
  title: "",
  artist: "",
  album: "",
  duration: 0,
  playing: false,
  position: 0,
  positionAt: 0,
  artKey: "",
};

export interface LyricLine {
  /** Segundos em que a linha começa. */
  t: number;
  /** Vazio é uma pausa instrumental. */
  text: string;
}

/** O que a página guarda do player, da capa e da letra da faixa em cena. */
export const Music = {
  state: { ...IDLE_MUSIC } as MusicState,
  artwork: null as { artKey: string; dataUrl: string } | null,
  /** `lines` null: ainda buscando, ou (com `done`) a faixa não tem letra sincronizada. */
  lyrics: { key: "", lines: null as LyricLine[] | null, done: false },
};

/** A capa da faixa em cena, se já chegou. */
export function currentCover(s: MusicState = Music.state): string | null {
  const art = Music.artwork;
  return art && s.artKey && art.artKey === s.artKey ? art.dataUrl : null;
}

/** Posição em segundos: andando desde `positionAt` enquanto toca, até o fim da faixa. */
export function musicPosition(s: MusicState, nowMs: number): number {
  const elapsed = s.playing ? Math.max(0, (nowMs - s.positionAt) / 1000) : 0;
  const p = s.position + elapsed;
  return s.duration > 0 ? Math.min(p, s.duration) : p;
}

/** O relógio parado ou religado onde está: o que o clique em tocar/pausar faz antes de o player confirmar. */
export function withMusicPlaying(
  s: MusicState,
  playing: boolean,
  nowMs: number,
): MusicState {
  if (s.playing === playing) return s;
  return {
    ...s,
    position: musicPosition(s, nowMs),
    positionAt: nowMs,
    playing,
  };
}

/** A chave da faixa para a letra (artista, título e duração em segundos). */
export function lyricsKey(s: MusicState): string {
  return `${s.artist.trim().toLowerCase()}\u001f${s.title.trim().toLowerCase()}\u001f${Math.round(s.duration)}`;
}

/** O índice da linha em cena: a última que já começou. -1 antes da primeira (ou sem letra). */
export function currentLineIndex(
  lines: readonly LyricLine[] | null,
  position: number,
): number {
  if (!lines || lines.length === 0 || !(position >= lines[0].t)) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid].t <= position) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Texto da linha em cena e da próxima com texto (pausas vazias não contam como próxima). */
export function lyricWindow(
  lines: readonly LyricLine[] | null,
  position: number,
): { current: string; next: string } {
  const i = currentLineIndex(lines, position);
  if (!lines || i < 0)
    return { current: "", next: lines?.find((l) => l.text)?.text ?? "" };
  const next = lines.slice(i + 1).find((l) => l.text)?.text ?? "";
  return { current: lines[i].text, next };
}

/**
 * Perfil "só avisos importantes" (Configurações → Perfis por app): enquanto vale, nada abre a ilha sozinho,
 * salvo pedido de permissão ou pergunta de um agente e o que a pessoa mesma pediu.
 */
export const AUTOMATIC_VIEWS: ReadonlySet<string> = new Set([
  "finished",
  "error",
  "confused",
  "update",
  "recap",
  "whatsNew",
  "taskReminder",
  "fala",
  "mail",
  "note",
  "greeting",
]);

/** Esta abertura automática passa no perfil "só avisos importantes"? */
export function popAllowed(quiet: boolean, view: string | null): boolean {
  if (!quiet) return true;
  if (view === null) return false; // revelar o compacto sozinho
  return !AUTOMATIC_VIEWS.has(view);
}
