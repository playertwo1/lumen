// A conversa do WhatsApp presa na última mensagem (src/views/stick-to-bottom.ts):
// abre no fim, volta ao fim quando a lista ou o conteúdo mudam de tamanho (mola da
// ilha, fontes, mídia, anexos, re-renders), solta se o usuário rola para cima e
// acompanha mensagens novas só enquanto está no fim.

import { test } from "node:test";
import assert from "node:assert/strict";

const resizeObservers = [];
const mutationObservers = [];
let nextRafId = 1;
const rafQueue = new Map();

globalThis.ResizeObserver = class {
  constructor(fn) {
    this.fn = fn;
    this.observed = new Set();
    resizeObservers.push(this);
  }
  observe(target) {
    this.observed.add(target);
  }
  unobserve(target) {
    this.observed.delete(target);
  }
};
globalThis.MutationObserver = class {
  constructor(fn) {
    this.fn = fn;
    mutationObservers.push(this);
  }
  observe() {}
};
globalThis.requestAnimationFrame = (cb) => {
  const id = nextRafId++;
  rafQueue.set(id, cb);
  return id;
};
globalThis.cancelAnimationFrame = (id) => {
  rafQueue.delete(id);
};

function resetEnv() {
  resizeObservers.length = 0;
  mutationObservers.length = 0;
  rafQueue.clear();
}

function flushRaf() {
  const callbacks = [...rafQueue.values()];
  rafQueue.clear();
  for (const cb of callbacks) cb(0);
}

const { pinToBottom } = await import("../src/views/stick-to-bottom.ts");

/** Uma lista rolável: o navegador limita scrollTop entre 0 e o fim. */
function list(scrollHeight, clientHeight) {
  const listeners = [];
  let top = 0;
  return {
    scrollHeight,
    clientHeight,
    children: [],
    get scrollTop() {
      // O navegador limita ao fim atual, também quando a lista cresce.
      return Math.max(0, Math.min(top, this.scrollHeight - this.clientHeight));
    },
    set scrollTop(v) {
      top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight));
    },
    addEventListener: (type, fn, opts) => {
      listeners.push({
        type,
        fn,
        capture: opts === true || Boolean(opts?.capture),
      });
    },
    fire(type, { capture = false } = {}) {
      for (const l of listeners) {
        if (l.type === type && l.capture === capture) l.fn();
      }
    },
    /** O usuário (ou o navegador) rolou: dispara o evento. */
    scrollTo(v) {
      this.scrollTop = v;
      this.fire("scroll");
    },
    resize() {
      for (const o of resizeObservers) o.fn([]);
    },
    mutate(addedNodes = [], removedNodes = []) {
      for (const o of mutationObservers) o.fn([{ addedNodes, removedNodes }]);
    },
  };
}
const gap = (el) => el.scrollHeight - el.scrollTop - el.clientHeight;

test("ao abrir, a conversa vai para a última mensagem", () => {
  resetEnv();
  const el = list(1000, 200);
  pinToBottom(el).stick();
  assert.equal(gap(el), 0);
});

test("presa, volta ao fim quando a ilha encolhe ou cresce", () => {
  resetEnv();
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
  resetEnv();
  const el = list(1000, 200);
  const pin = pinToBottom(el);
  pin.stick();
  el.scrollTo(300);
  assert.equal(pin.isStuck(), false);
  el.clientHeight = 150;
  el.resize();
  el.scrollHeight = 1100;
  el.fire("load", { capture: true });
  el.mutate([{ nodeType: 1 }], []);
  pin.follow();
  flushRaf();
  assert.equal(el.scrollTop, 300);
});

test("mensagem nova com o usuário no fim mantém o fim visível", () => {
  resetEnv();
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

test("crescimento assíncrono do conteúdo seguido de scroll não solta o fundo", () => {
  resetEnv();
  const el = list(1000, 200);
  const pin = pinToBottom(el);
  pin.stick();
  assert.equal(el.scrollTop, 800);

  // Conteúdo cresce (fonte/mídia/re-render) e o scroll dispara com scrollTop antigo.
  el.scrollHeight = 1120;
  el.fire("scroll");
  assert.equal(pin.isStuck(), true);
  assert.equal(gap(el), 0);

  // Redução de clientHeight (ex.: aviso .wa-note ou textarea crescendo) sem usuário rolar.
  el.clientHeight = 150;
  el.fire("scroll");
  assert.equal(pin.isStuck(), true);
  assert.equal(gap(el), 0);
});

test("load de mídia interna em captura mantém presa e não puxa quem subiu", () => {
  resetEnv();
  const el = list(1000, 200);
  const pin = pinToBottom(el);
  pin.stick();

  el.scrollHeight = 1240;
  el.fire("load", { capture: true });
  assert.equal(pin.isStuck(), true);
  assert.equal(gap(el), 0);

  // Se o usuário subiu, load de mídia não o puxa de volta.
  el.scrollTo(400);
  el.scrollHeight = 1400;
  el.fire("load", { capture: true });
  assert.equal(pin.isStuck(), false);
  assert.equal(el.scrollTop, 400);
});

test("scroll enquanto a lista está escondida (clientHeight 0) não solta", () => {
  resetEnv();
  const el = list(1000, 0);
  const pin = pinToBottom(el);
  pin.stick();
  el.fire("scroll");
  assert.equal(pin.isStuck(), true);
  el.clientHeight = 200;
  flushRaf();
  assert.equal(gap(el), 0);
});

test("rAF após stick acompanha altura final e é cancelado se o usuário subir", () => {
  resetEnv();
  const el = list(900, 200);
  const pin = pinToBottom(el);
  pin.stick();
  el.scrollHeight = 1050;
  flushRaf();
  assert.equal(gap(el), 0);

  // Se o usuário rolar para cima antes do próximo frame, o frame é cancelado.
  pin.stick();
  el.scrollTo(200);
  assert.equal(pin.isStuck(), false);
  el.scrollHeight = 1200;
  flushRaf();
  assert.equal(el.scrollTop, 200);
});

test("MutationObserver observa novos filhos e remove os antigos do ResizeObserver", () => {
  resetEnv();
  const el = list(1000, 200);
  const childA = { nodeType: 1 };
  const childB = { nodeType: 1 };
  el.children = [childA];
  const pin = pinToBottom(el);
  assert.equal(resizeObservers[0].observed.has(childA), true);

  pin.stick();
  el.scrollHeight = 1150;
  el.mutate([childB], [childA]);
  assert.equal(resizeObservers[0].observed.has(childA), false);
  assert.equal(resizeObservers[0].observed.has(childB), true);
  assert.equal(gap(el), 0);
});

test("trocar de conversa (novo stick) volta a prender no fim", () => {
  resetEnv();
  const el = list(1000, 200);
  const pin = pinToBottom(el);
  pin.stick();
  el.scrollTo(250);
  assert.equal(pin.isStuck(), false);

  // Nova conversa aberta.
  el.scrollHeight = 1300;
  pin.stick();
  assert.equal(pin.isStuck(), true);
  assert.equal(gap(el), 0);
});

test("destroy solta a lista: o que carrega depois não a puxa mais", () => {
  resetEnv();
  const el = list(1000, 200);
  const pin = pinToBottom(el);
  pin.stick();
  pin.destroy();
  assert.equal(pin.isStuck(), false);
});
