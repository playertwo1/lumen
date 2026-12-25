// When the Coucou window draws its canvases (src/hub/frames.ts): only while it
// is on screen, and only the canvases in sight. Issue #792: a hidden window
// kept a WebKitWebProcess busy on Linux.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createFpsMeter } from "../src/hub/fpsMeter.ts";
import {
  frameDelay,
  frameDue,
  frameInterval,
  onScreen,
  shouldAnimate,
} from "../src/hub/frames.ts";

test("the loop runs only with something to draw, the window shown and the page visible", () => {
  assert.equal(shouldAnimate(3, "visible", true), true);
  assert.equal(shouldAnimate(0, "visible", true), false);
  // WebKitGTK can still say "visible" for a hidden window: Rust's word wins.
  assert.equal(shouldAnimate(3, "visible", false), false);
  assert.equal(shouldAnimate(3, "hidden", true), false);
  assert.equal(shouldAnimate(3, "hidden", false), false);
});

const box = (top, left, width, height) => ({
  top,
  left,
  width,
  height,
  bottom: top + height,
  right: left + width,
});

test("a canvas in the window is drawn", () => {
  assert.equal(onScreen(box(0, 0, 800, 200), 1100, 720), true);
  // Half scrolled out at the top or the bottom: still drawn.
  assert.equal(onScreen(box(-150, 240, 800, 200), 1100, 720), true);
  assert.equal(onScreen(box(600, 240, 800, 200), 1100, 720), true);
});

test("a canvas scrolled out of sight, or not laid out, is skipped", () => {
  assert.equal(onScreen(box(-200, 240, 800, 200), 1100, 720), false);
  assert.equal(onScreen(box(720, 240, 800, 200), 1100, 720), false);
  assert.equal(onScreen(box(900, 240, 800, 200), 1100, 720), false);
  assert.equal(onScreen(box(0, 1100, 300, 200), 1100, 720), false);
  assert.equal(onScreen(box(100, 240, 0, 0), 1100, 720), false);
});

// Com o foco, todo requestAnimationFrame é desenhado (taxa da tela, até 120 Hz);
// atrás de outras janelas, 10 por segundo (D34).
test("com o foco não há limite de quadros; atrás de outras janelas são 10 por segundo", () => {
  assert.equal(frameInterval(true), 0);
  assert.equal(Math.round(frameInterval(false)), 100);
});

function drawnIn(hz, interval, jitter = 0) {
  let lastDrawn = -Infinity;
  let drawn = 0;
  // Um segundo de quadros da tela, com um pouco de tremor.
  for (let i = 0; i < hz; i++) {
    const now = i * (1000 / hz) + (i % 2 ? jitter : -jitter);
    if (frameDue(now, lastDrawn, interval)) {
      drawn++;
      lastDrawn = now;
    }
  }
  return drawn;
}

test("com o foco, uma tela de 60, 120 ou 144 Hz desenha todos os quadros", () => {
  assert.equal(drawnIn(60, frameInterval(true), 0.7), 60);
  assert.equal(drawnIn(120, frameInterval(true), 0.7), 120);
  assert.equal(drawnIn(144, frameInterval(true), 0.7), 144);
});

// Um laço que dorme entre os quadros (ask, em hero.ts): quantos quadros a tela
// produz e quantos são desenhados em um segundo.
function pacedIn(hz, interval) {
  let lastDrawn = -Infinity;
  let asked = 0;
  let drawn = 0;
  for (let vsync = 0, wake = 0; vsync < hz; vsync++) {
    const now = vsync * (1000 / hz);
    if (now < wake) continue;
    asked++;
    if (!frameDue(now, lastDrawn, interval)) continue;
    drawn++;
    lastDrawn = now;
    wake = now + frameDelay(now, lastDrawn, interval);
  }
  return { asked, drawn };
}

test("em foco sem ninguém mexendo, 30 por segundo, sem pedir os quadros do meio", () => {
  assert.equal(frameInterval(true, true), 0);
  assert.equal(frameDelay(100, 100, frameInterval(true, true)), 0);
  for (const hz of [60, 120]) {
    const { asked, drawn } = pacedIn(hz, frameInterval(true, false));
    assert.equal(drawn, 30, `${hz} Hz`);
    assert.equal(asked, 30, `${hz} Hz pediu ${asked} quadros`);
  }
  // Atrás de outras janelas continua 10, mexendo ou não.
  assert.equal(frameInterval(false, false), frameInterval(false, true));
  assert.equal(pacedIn(120, frameInterval(false)).drawn, 10);
});

test("atrás de outras janelas, telas de 60 e 120 Hz desenham 10 quadros por segundo", () => {
  assert.equal(drawnIn(60, frameInterval(false)), 10);
  assert.equal(drawnIn(120, frameInterval(false)), 10);
});

test("o primeiro quadro é sempre desenhado", () => {
  assert.equal(frameDue(0, -Infinity, frameInterval(true)), true);
  assert.equal(frameDue(0, -Infinity, frameInterval(false)), true);
});

test("o contador de quadros do modo dev informa a média por segundo", () => {
  const reports = [];
  const meter = createFpsMeter((fps) => reports.push(fps), 5000);
  // 5 s a 120 Hz: o primeiro relatório sai no quadro que fecha a janela.
  for (let i = 0; i <= 600; i++) meter.tick(i * (1000 / 120));
  assert.equal(reports.length, 1);
  assert.ok(
    Math.abs(reports[0] - 120) < 0.5,
    `esperava ~120, veio ${reports[0]}`,
  );
});
