// O player de música (src/core/music.ts): a linha da letra em cena, o relógio da posição e o perfil
// "só avisos importantes".

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sent, resetCalls } from "./tauri.mjs";
import { installFakeDom } from "./fakedom.mjs";
import {
  IDLE_MUSIC,
  Music,
  PLAYER_ID,
  currentCover,
  currentLineIndex,
  lyricWindow,
  lyricsKey,
  musicPosition,
  popAllowed,
  withMusicPlaying,
} from "../src/core/music.ts";
import { DEFAULT_SETTINGS, State } from "../src/core/state.ts";
import { ensureLiveRegions } from "../src/core/live-region.ts";
import { buildMusicCard } from "../src/views/music.ts";

installFakeDom();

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

// ── Cartão do player (views/music.ts + views/now-playing.ts) ──────────────────

function stubTimers() {
  const realSet = window.setInterval;
  const realClear = window.clearInterval;
  let nextId = 1;
  const active = new Map();
  window.setInterval = (fn, ms) => {
    const id = nextId++;
    active.set(id, { fn, ms });
    return id;
  };
  window.clearInterval = (id) => {
    active.delete(id);
  };
  return {
    active,
    tickAll() {
      for (const { fn } of [...active.values()]) fn();
    },
    restore() {
      window.setInterval = realSet;
      window.clearInterval = realClear;
    },
  };
}

const playingMusic = (over = {}) => ({
  ...IDLE_MUSIC,
  running: true,
  app: "VLC",
  title: "Tempo Perdido",
  artist: "Legião Urbana",
  album: "Dois",
  duration: 100,
  playing: false,
  position: 10,
  positionAt: 1_000,
  artKey: "art-1",
  ...over,
});

beforeEach(() => {
  resetCalls();
  State.os = "windows";
  State.settings = {
    ...DEFAULT_SETTINGS,
    activeIntegrations: [PLAYER_ID],
    showLyrics: true,
  };
  State.tasks = [];
  State.focusId = null;
  State.mode = "hidden";
  State.view = "overview";
  State.loadIntegrationTasks();
  Music.state = { ...IDLE_MUSIC };
  Music.artwork = null;
  Music.lyrics = { key: "", lines: null, done: false };
});

test("buildMusicCard alterna entre ocioso e tocando, com controles otimistas e deslocamento do ícone de play", () => {
  const card = buildMusicCard();
  card.sync();
  assert.ok(card.el.textContent.includes("Nada tocando"));

  Music.state = playingMusic({ playing: false });
  card.sync();
  assert.ok(card.el.textContent.includes("Tempo Perdido"));
  assert.ok(card.el.textContent.includes("Legião Urbana · VLC"));
  assert.ok(
    card.el.textContent.includes("0:10") &&
      card.el.textContent.includes("-1:30"),
  );

  const [prev, play, next] = card.el.querySelector("np-buttons").children;
  assert.equal(prev.getAttribute("title"), "Anterior");
  assert.equal(next.getAttribute("title"), "Próxima");
  assert.equal(play.title, "Tocar");
  assert.equal(play.children[0].style.transform, "translateX(1px)");

  const before = sent("music_control").length;
  prev.fire("click");
  next.fire("click");
  play.fire("click");
  assert.deepEqual(sent("music_control").slice(before), [
    { action: "previous", value: null },
    { action: "next", value: null },
    { action: "playPause", value: null },
  ]);
  assert.equal(Music.state.playing, true);

  card.sync();
  assert.equal(play.title, "Pausar");
  assert.equal(play.children[0].style.transform, undefined);
});

test("buildMusicCard sincroniza capa (.has-art e src) e limpa quando a faixa muda", () => {
  const card = buildMusicCard();
  Music.state = playingMusic({ artKey: "k1" });
  card.sync();
  const art = card.el.querySelector("np-art");
  const img = art.find("IMG")[0];
  assert.equal(art.classList.contains("has-art"), false);
  assert.equal(img.getAttribute("src"), null);

  Music.artwork = { artKey: "k1", dataUrl: "data:image/png;base64,AA" };
  card.sync();
  assert.equal(art.classList.contains("has-art"), true);
  assert.equal(img.getAttribute("src"), "data:image/png;base64,AA");

  Music.state = playingMusic({ artKey: "k2" });
  card.sync();
  assert.equal(art.classList.contains("has-art"), false);
  assert.equal(img.getAttribute("src"), null);
});

test("buildMusicCard: arrastar a barra atualiza tempo e letra ao vivo e envia seek ao soltar", () => {
  const card = buildMusicCard();
  Music.state = playingMusic({ duration: 40, position: 0, playing: false });
  Music.lyrics = { key: "k", lines: LINES, done: true };
  card.sync();

  const bar = card.el.querySelector("np-bar");
  const fill = bar.querySelector("np-fill");
  const elapsed = card.el.querySelector("np-time.elapsed");
  const remaining = card.el.querySelector("np-time.remaining");
  const lyric = card.el.querySelector("np-lyric");
  bar.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 200,
    height: 10,
    right: 200,
    bottom: 10,
  });

  // Arrasta para 25% (10 s → "segunda") e depois 50% (20 s → "quarta").
  bar.fire("pointerdown", { button: 0, clientX: 50, pointerId: 1 });
  assert.equal(bar.classList.contains("active"), true);
  assert.equal(fill.style.width, "25%");
  assert.equal(elapsed.textContent, "0:10");
  assert.equal(remaining.textContent, "-0:30");
  assert.equal(lyric.textContent, "segunda");

  bar.fire("pointermove", { clientX: 100 });
  assert.equal(elapsed.textContent, "0:20");
  assert.equal(lyric.textContent, "quarta");

  const before = sent("music_control").length;
  bar.fire("pointerup", { clientX: 100 });
  assert.equal(bar.classList.contains("active"), false);
  assert.deepEqual(sent("music_control").slice(before), [
    { action: "seek", value: 20 },
  ]);
  assert.equal(Music.state.position, 20);

  // Sem duração, a barra fica desabilitada e não faz seek.
  Music.state = playingMusic({ duration: 0, position: 0 });
  card.sync();
  const beforeDisabled = sent("music_control").length;
  bar.fire("pointerdown", { button: 0, clientX: 100, pointerId: 2 });
  bar.fire("pointerup", { clientX: 100 });
  assert.equal(sent("music_control").length, beforeDisabled);
});

test("buildMusicCard: timer de 500 ms só roda visível e limpa ao pausar, esconder ou desconectar", () => {
  const timers = stubTimers();
  const card = buildMusicCard();
  try {
    Music.state = playingMusic({
      playing: true,
      duration: 100,
      position: 10,
      positionAt: Date.now(),
    });
    State.mode = "expanded";
    State.view = "overview";
    State.setFocus(PLAYER_ID);

    // Desconectado: não cria intervalo.
    card.el.isConnected = false;
    card.sync();
    assert.equal(timers.active.size, 0);

    // Conectado, tocando e visível: cria 1 intervalo de 500 ms.
    card.el.isConnected = true;
    card.sync();
    assert.equal(timers.active.size, 1);
    assert.equal([...timers.active.values()][0].ms, 500);

    // Pausar limpa o intervalo.
    Music.state = { ...Music.state, playing: false };
    card.sync();
    assert.equal(timers.active.size, 0);

    // Voltar a tocar religa; esconder a ilha limpa.
    Music.state = { ...Music.state, playing: true };
    card.sync();
    assert.equal(timers.active.size, 1);
    State.mode = "compact";
    card.sync();
    assert.equal(timers.active.size, 0);

    // Reabrir e desconectar sem novo sync: o próximo tick limpa sozinho.
    State.mode = "expanded";
    card.sync();
    assert.equal(timers.active.size, 1);
    card.el.isConnected = false;
    timers.tickAll();
    assert.equal(timers.active.size, 0);
  } finally {
    card.el.isConnected = false;
    timers.restore();
  }
});

const waitForLiveRegion = (ms = 70) =>
  new Promise((resolve) => setTimeout(resolve, ms));

test("buildMusicCard: botão Letra expõe type=button, aria-pressed sincronizado e .hit-target", () => {
  State.settings.showLyrics = false;
  const card = buildMusicCard();
  Music.state = playingMusic();
  card.sync();

  const letra = card.el.querySelector("np-letra");
  assert.ok(letra);
  assert.equal(letra.getAttribute("type"), "button");
  assert.equal(letra.classList.contains("hit-target"), true);
  assert.equal(letra.getAttribute("aria-pressed"), "false");
  assert.equal(letra.classList.contains("on"), false);

  // Clicar no botão sincroniza aria-pressed e .on imediatamente via toggleLyrics().
  letra.fire("click");
  assert.equal(State.settings.showLyrics, true);
  assert.equal(letra.getAttribute("aria-pressed"), "true");
  assert.equal(letra.classList.contains("on"), true);

  // sync() mantém aria-pressed alinhado com State.settings.showLyrics.
  State.settings.showLyrics = false;
  card.sync();
  assert.equal(letra.getAttribute("aria-pressed"), "false");
  assert.equal(letra.classList.contains("on"), false);

  State.settings.showLyrics = true;
  card.sync();
  assert.equal(letra.getAttribute("aria-pressed"), "true");
  assert.equal(letra.classList.contains("on"), true);
});

test("buildMusicCard: anuncia transições de status da letra via live region sem repetir em ticks normais", async () => {
  const regions = ensureLiveRegions();
  assert.ok(regions);
  await waitForLiveRegion();
  regions.polite.textContent = "";

  const card = buildMusicCard();
  Music.state = playingMusic({ duration: 40, position: 10, playing: false });
  Music.lyrics = { key: "", lines: null, done: false };
  card.sync();

  const lyric = card.el.querySelector("np-lyric");
  assert.equal(lyric.getAttribute("aria-live"), null);
  assert.equal(lyric.getAttribute("role"), null);
  assert.equal(lyric.textContent, "Buscando a letra…");

  await waitForLiveRegion();
  assert.equal(regions.polite.textContent, "Buscando a letra…");

  // Repetir sync() enquanto ainda busca não re-anuncia (não limpa a live region).
  card.sync();
  assert.equal(regions.polite.textContent, "Buscando a letra…");

  // Transição para faixa sem letra sincronizada anuncia uma única vez.
  Music.lyrics = { key: "k1", lines: null, done: true };
  card.sync();
  assert.equal(lyric.textContent, "Sem letra sincronizada para esta faixa");
  assert.equal(regions.polite.textContent, "");
  await waitForLiveRegion();
  assert.equal(
    regions.polite.textContent,
    "Sem letra sincronizada para esta faixa",
  );

  card.sync();
  assert.equal(
    regions.polite.textContent,
    "Sem letra sincronizada para esta faixa",
  );

  // Com letra sincronizada carregada, ticks e arrasto da barra não anunciam.
  regions.polite.textContent = "sentinela";
  Music.lyrics = { key: "k1", lines: LINES, done: true };
  card.sync();
  assert.equal(lyric.textContent, "segunda");
  assert.equal(regions.polite.textContent, "sentinela");

  const bar = card.el.querySelector("np-bar");
  bar.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 200,
    height: 10,
    right: 200,
    bottom: 10,
  });
  bar.fire("pointerdown", { button: 0, clientX: 100, pointerId: 3 });
  assert.equal(lyric.textContent, "quarta");
  assert.equal(regions.polite.textContent, "sentinela");
  bar.fire("pointerup", { clientX: 100 });
  await waitForLiveRegion();
  assert.equal(regions.polite.textContent, "sentinela");

  // Trocar de faixa ou desligar/religar a letra limpa o último status e permite anunciar novamente.
  Music.state = playingMusic({ title: "Outra Faixa", artKey: "art-2" });
  Music.lyrics = { key: "", lines: null, done: false };
  card.sync();
  assert.equal(regions.polite.textContent, "");
  await waitForLiveRegion();
  assert.equal(regions.polite.textContent, "Buscando a letra…");

  const letra = card.el.querySelector("np-letra");
  letra.fire("click"); // desliga
  card.sync();
  regions.polite.textContent = "sentinela";
  letra.fire("click"); // religa e limpa Music.lyrics
  card.sync();
  assert.equal(regions.polite.textContent, "");
  await waitForLiveRegion();
  assert.equal(regions.polite.textContent, "Buscando a letra…");
});
