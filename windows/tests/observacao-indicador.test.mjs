// AP03: o indicador da observação supervisionada na ilha. Aparece enquanto a sessão observa ou
// está pausada, some quando termina, e o clique chama o encerrar (pelo comando Rust).

import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls, sent } from "./tauri.mjs";
import { clickAreaWith } from "../src/island/menu-fit.ts";

installFakeDom();
window.__TAURI_INTERNALS__ = internals;

const { montarIndicadorObservacao, observacaoVisivel, horaObservacao } =
  await import("../src/island/observacao.ts");
const { Bridge } = await import("../src/core/bridge.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");

setLanguage("pt-BR");

const AGORA = new Date(2026, 11, 15, 14, 5).getTime();

function montar() {
  let encerramentos = 0;
  const indicador = montarIndicadorObservacao(() => {
    encerramentos++;
  });
  return { indicador, el: indicador.el, encerramentos: () => encerramentos };
}

const visivel = (el) => !el.hasAttribute("hidden");

test("observacaoVisivel: só observando ou pausada mostram o indicador", () => {
  assert.equal(observacaoVisivel(null), false);
  assert.equal(
    observacaoVisivel({ situacao: "encerrada", desdeMs: AGORA }),
    false,
  );
  assert.equal(
    observacaoVisivel({ situacao: "observando", desdeMs: AGORA }),
    true,
  );
  assert.equal(
    observacaoVisivel({ situacao: "pausada", desdeMs: AGORA }),
    true,
  );
});

test("o indicador começa escondido e aparece ao observar", () => {
  const { indicador, el } = montar();
  assert.equal(el.tagName, "BUTTON");
  assert.equal(el.getAttribute("type"), "button");
  assert.equal(visivel(el), false);

  indicador.atualizar({ situacao: "observando", desdeMs: AGORA });
  assert.equal(visivel(el), true);
  assert.equal(el.getAttribute("data-situacao"), "observando");
});

test("pausada mostra o rótulo de pausa; observando, o de observação", () => {
  const { indicador, el } = montar();
  const [observando, pausada] = [
    el.querySelector(".rotulo-observando"),
    el.querySelector(".rotulo-pausada"),
  ];

  indicador.atualizar({ situacao: "observando", desdeMs: AGORA });
  assert.equal(visivel(observando), true);
  assert.equal(visivel(pausada), false);
  assert.equal(el.textContent.includes("Observando"), true);

  indicador.atualizar({ situacao: "pausada", desdeMs: AGORA });
  assert.equal(visivel(el), true);
  assert.equal(el.getAttribute("data-situacao"), "pausada");
  assert.equal(visivel(observando), false);
  assert.equal(visivel(pausada), true);
  assert.equal(el.textContent.includes("Observação pausada"), true);
});

test("some quando a sessão termina e quando não há resposta", () => {
  const { indicador, el } = montar();
  indicador.atualizar({ situacao: "observando", desdeMs: AGORA });
  indicador.atualizar({ situacao: "encerrada", desdeMs: AGORA });
  assert.equal(visivel(el), false);
  assert.equal(el.hasAttribute("data-situacao"), false);

  indicador.atualizar({ situacao: "pausada", desdeMs: AGORA });
  indicador.atualizar(null);
  assert.equal(visivel(el), false);
});

test("nome e dica: o botão se chama 'Encerrar observação' e diz desde quando", () => {
  const { indicador, el } = montar();
  assert.equal(el.getAttribute("aria-label"), "Encerrar observação");

  indicador.atualizar({ situacao: "observando", desdeMs: AGORA });
  const dica = el.getAttribute("title");
  assert.ok(dica.includes(`Observando desde ${horaObservacao(AGORA)}`), dica);
  assert.ok(dica.includes("Nada mais é lido da janela"), dica);
});

test("o clique chama encerrar uma vez e não arrasta a ilha", () => {
  const { el, encerramentos } = montar();
  let parou = false;
  el.fire("mousedown", { stopPropagation: () => (parou = true) });
  assert.equal(parou, true, "o mousedown do indicador não pode chegar à ilha");

  el.fire("click", { stopPropagation: () => {} });
  assert.equal(encerramentos(), 1);
});

test("o clique envia o comando de encerrar ao Rust pela ponte", () => {
  resetCalls();
  const indicador = montarIndicadorObservacao(() => {
    void Bridge.proativoObservacaoEncerrar();
  });
  indicador.atualizar({ situacao: "observando", desdeMs: AGORA });
  assert.equal(sent("proativo_observacao_encerrar").length, 0);
  indicador.el.fire("click", { stopPropagation: () => {} });
  assert.equal(sent("proativo_observacao_encerrar").length, 1);
});

test("hora local em HH:MM", () => {
  assert.equal(horaObservacao(AGORA), "14:05");
});

test("indicador escondido não expande clickBox; visível expande para cobrir o botão", () => {
  const { indicador, el } = montar();
  const island = { x: 40, y: 0, w: 640, h: 160 };
  const obsRect = { x: 305, y: 172, w: 110, h: 24 };

  const boxFor = () =>
    clickAreaWith(island, el.hasAttribute("hidden") ? null : obsRect);

  assert.deepEqual(boxFor(), island);

  indicador.atualizar({ situacao: "observando", desdeMs: AGORA });
  assert.deepEqual(boxFor(), { x: 40, y: 0, w: 640, h: 196 });

  indicador.atualizar({ situacao: "encerrada", desdeMs: AGORA });
  assert.deepEqual(boxFor(), island);
});

test("style.css posiciona #observacao-indicator por borda de dock e usa tokens cobre-âmbar sem sobrescrever :focus-visible", () => {
  const css = readFileSync(
    new URL("../src/style.css", import.meta.url),
    "utf8",
  );
  assert.match(
    css,
    /#observacao-indicator\s*\{[^}]*top:\s*calc\(100%\s*\+\s*12px\)/,
  );
  assert.match(
    css,
    /#vitals-line\.on\s*~\s*#observacao-indicator\s*\{[^}]*top:\s*calc\(100%\s*\+\s*40px\)/,
  );
  assert.match(
    css,
    /#island\[data-edge="bottom"\]\s+#observacao-indicator[\s\S]*?bottom:\s*calc\(100%\s*\+\s*12px\)/,
  );
  assert.match(
    css,
    /#island\[data-edge="bottom"\]\s+#vitals-line\.on\s*~\s*#observacao-indicator[\s\S]*?bottom:\s*calc\(100%\s*\+\s*40px\)/,
  );
  assert.match(
    css,
    /#observacao-indicator\s+\.dot\s*\{[^}]*background:\s*var\(--hub-accent\)/,
  );
  assert.match(
    css,
    /#observacao-indicator\[data-situacao="pausada"\]\s+\.dot\s*\{[^}]*background:\s*var\(--hub-secondary\)/,
  );
  assert.doesNotMatch(css, /#observacao-indicator:focus-visible/);
  assert.doesNotMatch(css, /#observacao-indicator[^{]*\{[^}]*#3B9EFF/i);
});
