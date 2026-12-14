// A conversa do WhatsApp presa na última mensagem (src/views/stick-to-bottom.ts):
// abre no fim, volta ao fim quando a lista muda de tamanho (mola da ilha), solta se
// o usuário rola para cima e acompanha mensagens novas só enquanto está no fim.

import { test } from "node:test";
import assert from "node:assert/strict";

const observers = [];
globalThis.ResizeObserver = class {
  constructor(fn) {
    this.fn = fn;
    observers.push(this);
  }
  observe() {}
};
const { pinToBottom } = await import("../src/views/stick-to-bottom.ts");

/** Uma lista rolável: o navegador limita scrollTop entre 0 e o fim. */
function list(scrollHeight, clientHeight) {
  const handlers = [];
  let top = 0;
  return {
    scrollHeight,
    clientHeight,
    get scrollTop() {
      // O navegador limita ao fim atual, também quando a lista cresce.
      return Math.max(0, Math.min(top, this.scrollHeight - this.clientHeight));
    },
    set scrollTop(v) {
      top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight));
    },
    addEventListener: (type, fn) => type === "scroll" && handlers.push(fn),
    /** O usuário (ou o navegador) rolou: dispara o evento. */
    scrollTo(v) {
      this.scrollTop = v;
      for (const fn of handlers) fn();
    },
    resize() {
      for (const o of observers) o.fn([]);
    },
  };
}
const gap = (el) => el.scrollHeight - el.scrollTop - el.clientHeight;

test("ao abrir, a conversa vai para a última mensagem", () => {
  const el = list(1000, 200);
  pinToBottom(el).stick();
  assert.equal(gap(el), 0);
});

test("presa, volta ao fim quando a ilha encolhe ou cresce", () => {
  observers.length = 0;
  // A lista ainda sem altura ao abrir (a ilha começa a animar).
  const el = list(1000, 0);
  pinToBottom(el).stick();
  el.clientHeight = 300;
  el.resize();
  assert.equal(gap(el), 0);
  el.clientHeight = 120;
  el.resize();
  assert.equal(gap(el), 0);
});

test("se o usuário rola para cima, nada o puxa de volta", () => {
  observers.length = 0;
  const el = list(1000, 200);
  const pin = pinToBottom(el);
  pin.stick();
  el.scrollTo(300);
  assert.equal(pin.isStuck(), false);
  el.clientHeight = 150;
  el.resize();
  el.scrollHeight = 1100;
  pin.follow();
  assert.equal(el.scrollTop, 300);
});

test("mensagem nova com o usuário no fim mantém o fim visível", () => {
  observers.length = 0;
  const el = list(1000, 200);
  const pin = pinToBottom(el);
  pin.stick();
  el.scrollTo(300);
  el.scrollTo(790); // voltou para perto do fim
  assert.equal(pin.isStuck(), true);
  el.scrollHeight = 1080;
  pin.follow();
  assert.equal(gap(el), 0);
});
