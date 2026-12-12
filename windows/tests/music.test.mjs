// O player de música (src/core/music.ts): a linha da letra em cena, o relógio da posição e o perfil
// "só avisos importantes".

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  IDLE_MUSIC,
  Music,
  currentCover,
  currentLineIndex,
  lyricWindow,
  lyricsKey,
  musicPosition,
  popAllowed,
  withMusicPlaying,
} from "../src/core/music.ts";

const LINES = [
  { t: 5, text: "primeira" },
  { t: 10, text: "segunda" },
  { t: 15, text: "" },
  { t: 20, text: "quarta" },
];

test("a linha em cena é a última que já começou", () => {
  assert.equal(currentLineIndex(LINES, 0), -1);
  assert.equal(currentLineIndex(LINES, 4.99), -1);
  assert.equal(currentLineIndex(LINES, 5), 0);
  assert.equal(currentLineIndex(LINES, 9.9), 0);
  assert.equal(currentLineIndex(LINES, 10), 1);
  assert.equal(currentLineIndex(LINES, 17), 2);
  assert.equal(currentLineIndex(LINES, 999), 3);
});

test("sem letra, nenhuma linha está em cena", () => {
  assert.equal(currentLineIndex(null, 10), -1);
  assert.equal(currentLineIndex([], 10), -1);
  assert.equal(currentLineIndex(LINES, Number.NaN), -1);
});

test("a janela da letra dá a linha atual e a próxima com texto, pulando pausas", () => {
  assert.deepEqual(lyricWindow(LINES, 11), {
    current: "segunda",
    next: "quarta",
  });
  assert.deepEqual(lyricWindow(LINES, 17), { current: "", next: "quarta" });
  assert.deepEqual(lyricWindow(LINES, 25), { current: "quarta", next: "" });
  // Antes da primeira linha: nada em cena, e a primeira é a próxima.
  assert.deepEqual(lyricWindow(LINES, 1), { current: "", next: "primeira" });
  assert.deepEqual(lyricWindow(null, 1), { current: "", next: "" });
});

test("a posição anda desde o aviso do Windows só enquanto toca e para no fim da faixa", () => {
  const s = {
    ...IDLE_MUSIC,
    running: true,
    duration: 100,
    position: 40,
    positionAt: 1_000_000,
    playing: true,
  };
  assert.equal(musicPosition(s, 1_000_000), 40);
  assert.equal(musicPosition(s, 1_005_000), 45);
  assert.equal(musicPosition(s, 1_200_000), 100);
  assert.equal(musicPosition({ ...s, playing: false }, 1_005_000), 40);
  // Um relógio que anda para trás nunca devolve posição negativa nem recua.
  assert.equal(musicPosition(s, 999_000), 40);
});

test("tocar/pausar congela e religa o relógio onde ele está", () => {
  const s = {
    ...IDLE_MUSIC,
    running: true,
    duration: 100,
    position: 10,
    positionAt: 0,
    playing: true,
  };
  const paused = withMusicPlaying(s, false, 5_000);
  assert.deepEqual(
    [paused.playing, paused.position, paused.positionAt],
    [false, 15, 5_000],
  );
  assert.equal(musicPosition(paused, 60_000), 15);
  const again = withMusicPlaying(paused, true, 60_000);
  assert.equal(musicPosition(again, 62_000), 17);
  assert.equal(withMusicPlaying(s, true, 9), s);
});

test("a chave da letra ignora caixa e espaços e muda com a faixa", () => {
  const a = {
    ...IDLE_MUSIC,
    artist: " Artista ",
    title: "Faixa",
    duration: 200.2,
  };
  const b = {
    ...IDLE_MUSIC,
    artist: "artista",
    title: "FAIXA ",
    duration: 199.8,
  };
  assert.equal(lyricsKey(a), lyricsKey(b));
  assert.notEqual(lyricsKey(a), lyricsKey({ ...a, title: "Outra" }));
});

test("a capa só vale para a faixa a que pertence", () => {
  Music.artwork = { artKey: "k1", dataUrl: "data:image/png;base64,AA" };
  assert.equal(
    currentCover({ ...IDLE_MUSIC, artKey: "k1" }),
    "data:image/png;base64,AA",
  );
  assert.equal(currentCover({ ...IDLE_MUSIC, artKey: "k2" }), null);
  assert.equal(currentCover({ ...IDLE_MUSIC, artKey: "" }), null);
  Music.artwork = null;
});

test("só avisos importantes: permissões e perguntas passam; o que abre sozinho espera", () => {
  // Sem o perfil, tudo passa.
  assert.equal(popAllowed(false, "finished"), true);
  assert.equal(popAllowed(false, null), true);
  // Com o perfil:
  assert.equal(popAllowed(true, "approval"), true);
  assert.equal(popAllowed(true, "question"), true);
  assert.equal(popAllowed(true, "overview"), true);
  assert.equal(popAllowed(true, "prompt"), true);
  for (const view of [
    "finished",
    "error",
    "confused",
    "update",
    "recap",
    "whatsNew",
    "taskReminder",
    "mail",
    "note",
  ]) {
    assert.equal(popAllowed(true, view), false, view);
  }
  // Revelar o compacto sozinho (null) também espera.
  assert.equal(popAllowed(true, null), false);
});
