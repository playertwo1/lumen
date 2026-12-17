// AP03: o indicador da observação supervisionada na ilha. Aparece enquanto a sessão observa ou
// está pausada, some quando termina, e o clique chama o encerrar (pelo comando Rust).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setupDom } from "./helpers.mjs";
import { internals, resetCalls, sent } from "./tauri.mjs";
import { clickAreaWith } from "../src/island/menu-fit.ts";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT" },
});
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ ??= { unregisterListener() {} };

const dom = setupDom();
window.__TAURI_INTERNALS__ = internals;

const { montarIndicadorObservacao, observacaoVisivel, horaObservacao } =
  await import("../src/island/observacao.ts");
const { CLOSED_H } = await import("../src/core/closed.ts");
const { COMPACT_W, compactWidth } = await import("../src/core/layout.ts");
const { Bridge } = await import("../src/core/bridge.ts");
const { State } = await import("../src/core/state.ts");
const { Island } = await import("../src/island/island.ts");
const { ensureLiveRegions } = await import("../src/core/live-region.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");

setLanguage("pt-BR");

const AGORA = new Date(2026, 11, 15, 14, 5).getTime();
const waitLive = (ms = 70) => new Promise((resolve) => setTimeout(resolve, ms));

function montar(options) {
  let encerramentos = 0;
  const indicador = montarIndicadorObservacao(() => {
    encerramentos++;
  }, options);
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

test("nome e dica: aria-label começa com o rótulo visível (WCAG 2.5.3) e diz desde quando", () => {
  const { indicador, el } = montar();
  assert.equal(el.classList.contains("island-status-pill"), true);

  indicador.atualizar({ situacao: "observando", desdeMs: AGORA });
  assert.equal(
    el.getAttribute("aria-label"),
    "Observando. Encerrar observação",
  );
  const dica = el.getAttribute("title");
  assert.ok(dica.includes(`Observando desde ${horaObservacao(AGORA)}`), dica);
  assert.ok(dica.includes("Nada mais é lido da janela"), dica);

  indicador.atualizar({ situacao: "pausada", desdeMs: AGORA });
  assert.equal(
    el.getAttribute("aria-label"),
    "Observação pausada. Encerrar observação",
  );

  setLanguage("en");
  try {
    indicador.atualizar({ situacao: "observando", desdeMs: AGORA });
    assert.equal(el.getAttribute("aria-label"), "Observing. Stop observing");

    indicador.atualizar({ situacao: "pausada", desdeMs: AGORA });
    assert.equal(
      el.getAttribute("aria-label"),
      "Observation paused. Stop observing",
    );
  } finally {
    setLanguage("pt-BR");
  }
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

test("compactWidth reserva espaço para a pílula de observação sem ultrapassar COMPACT_W", () => {
  assert.equal(compactWidth(false, 0, false, false), 92);
  assert.equal(compactWidth(false, 0, false, true), 200);
  assert.equal(compactWidth(false, 4, false, true), 244);
  assert.equal(compactWidth(false, 0, true, true), 248);
  assert.equal(compactWidth(false, 4, true, true), COMPACT_W);
  assert.equal(compactWidth(true, 0, false, true), COMPACT_W);
});

test("recuperação de foco (WCAG 2.4.3): ao esconder focado move foco para controle visível; sem foco não rouba", () => {
  const fallbackBtn = document.createElement("button");
  const otherBtn = document.createElement("button");
  document.body.append(fallbackBtn, otherBtn);

  const visChanges = [];
  const { indicador, el } = montar({
    resolveFallbackFocus: () => fallbackBtn,
    onVisibilityChange: (v) => visChanges.push(v),
  });
  document.body.append(el);

  assert.equal(el.getAttribute("aria-hidden"), "true");
  assert.equal(el.hasAttribute("inert"), true);

  indicador.atualizar({ situacao: "observando", desdeMs: AGORA });
  assert.equal(el.getAttribute("aria-hidden"), null);
  assert.equal(el.hasAttribute("inert"), false);
  assert.deepEqual(visChanges, [true]);

  el.focus();
  assert.equal(document.activeElement, el);
  indicador.atualizar({ situacao: "encerrada", desdeMs: AGORA });
  assert.equal(document.activeElement, fallbackBtn);
  assert.equal(el.getAttribute("aria-hidden"), "true");
  assert.equal(el.hasAttribute("inert"), true);
  assert.deepEqual(visChanges, [true, false]);

  // Background hide when focus is elsewhere must leave activeElement untouched.
  indicador.atualizar({ situacao: "observando", desdeMs: AGORA });
  otherBtn.focus();
  assert.equal(document.activeElement, otherBtn);
  indicador.atualizar({ situacao: "encerrada", desdeMs: AGORA });
  assert.equal(document.activeElement, otherBtn);
});

test("anúncios polidos (WCAG 4.1.3): início, pausa, retomada e fim anunciam sem anunciar na hidratação inicial", async () => {
  const regions = ensureLiveRegions(document);
  assert.ok(regions);
  await waitLive();
  regions.polite.textContent = "";
  regions.assertive.textContent = "";

  const { indicador } = montar();
  // Initial inactive hydration emits no announcement.
  indicador.atualizar(null, { silent: true });
  indicador.atualizar({ situacao: "encerrada", desdeMs: AGORA });
  await waitLive();
  assert.equal(regions.polite.textContent, "");

  indicador.atualizar({ situacao: "observando", desdeMs: AGORA });
  await waitLive();
  assert.equal(regions.polite.textContent, "Observação iniciada");

  indicador.atualizar({ situacao: "pausada", desdeMs: AGORA });
  await waitLive();
  assert.equal(regions.polite.textContent, "Observação pausada");

  indicador.atualizar({ situacao: "observando", desdeMs: AGORA });
  await waitLive();
  assert.equal(regions.polite.textContent, "Observação retomada");

  indicador.atualizar({ situacao: "encerrada", desdeMs: AGORA });
  await waitLive();
  assert.equal(regions.polite.textContent, "Observação encerrada");
  assert.equal(regions.assertive.textContent, "");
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

test("style.css posiciona .island-status-pill por borda de dock, usa var(--radius-pill), cobre/âmbar var(--hub-accent), zero #3B9EFF e herda focus-tokens.css", () => {
  const stylePath = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../src/style.css",
  );
  const css = readFileSync(stylePath, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

  assert.match(
    css,
    /\.island-status-pill\s*\{[^}]*top:\s*calc\(100%\s*\+\s*var\(--status-pill-offset,\s*40px\)\)/,
  );
  assert.match(
    css,
    /#observacao-indicator\s*\{[^}]*--status-pill-offset:\s*12px/,
  );
  assert.match(
    css,
    /#vitals-line\.on\s*~\s*#observacao-indicator\s*\{[^}]*--status-pill-offset:\s*40px/,
  );
  assert.match(
    css,
    /#island\[data-edge="bottom"\]\s+\.island-status-pill[\s\S]*?bottom:\s*calc\(100%\s*\+\s*var\(--status-pill-offset,\s*40px\)\)/,
  );
  assert.doesNotMatch(css, /#3B9EFF/i);
  assert.doesNotMatch(css, /#observacao-indicator:focus-visible/);
  assert.doesNotMatch(css, /top:\s*calc\(100%\s*\+\s*40px\)/);

  const pillRule = css.match(/\.island-status-pill\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(pillRule, /border-radius:\s*var\(--radius-pill\)/);

  const dotRule =
    css.match(/#observacao-indicator\s+\.dot\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(dotRule, /background:\s*var\(--hub-accent\)/);

  const pausedDotRule =
    css.match(
      /#observacao-indicator\[data-situacao="pausada"\]\s+\.dot\s*\{([^}]*)\}/,
    )?.[1] ?? "";
  assert.match(pausedDotRule, /background:\s*var\(--hub-secondary\)/);
});

test("ilha embute #observacao-indicator nos modos expandido, compacto e fechado, mantém CLOSED_H em hidden e aplica inert no popover", async ({
  mock,
}) => {
  const root = dom.root();
  const prevRaf = globalThis.requestAnimationFrame;
  const prevClosedStyle = State.settings.closedIsland;
  const prevMode = State.mode;
  const prevView = State.view;
  const prevShowClock = State.settings.showClock;
  globalThis.requestAnimationFrame = () => 1;
  mock.timers.enable({ apis: ["setTimeout"] });
  const prevMetadata = internals.metadata;
  internals.metadata = {
    currentWindow: { label: "main" },
    currentWebview: { label: "main" },
  };
  resetCalls();

  let island;
  try {
    State.settings.closedIsland = "hidden";
    State.settings.showClock = false;
    State.tasks = [];
    State.mode = "hidden";
    State.view = "overview";

    island = new Island(root);
    const islandEl = root.querySelector("#island");
    const obsEl = root.querySelector("#observacao-indicator");
    assert.ok(islandEl, "esperava #island");
    assert.ok(obsEl, "esperava #observacao-indicator dentro da ilha");

    // 1) Modo expandido: dentro de .header-actions, antes de Meu Dia
    island.fsm.forceHome();
    island.setObservacaoVisao({ situacao: "observando", desdeMs: AGORA });
    const headerActions = islandEl.querySelector(".header-actions");
    assert.ok(headerActions);
    assert.equal(obsEl.parentElement, headerActions);
    assert.equal(obsEl.getAttribute("data-mode"), "expanded");
    assert.equal(visivel(obsEl), true);

    resetCalls();
    obsEl.fire("click", { stopPropagation: () => {} });
    assert.equal(sent("proativo_observacao_encerrar").length, 1);

    // 2) CompanionActionPopover aplica inert a #observacao-indicator ao abrir e remove ao fechar
    const trigger = islandEl.querySelector("#bot-btn");
    island.toggleCompanionMenu(trigger);
    assert.equal(obsEl.hasAttribute("inert"), true);
    island.companionPopover.close(false);
    assert.equal(obsEl.hasAttribute("inert"), false);

    // 3) Modo compacto: dentro de #island com largura ampliada e clique funcional
    island.fsm.forcePetit();
    island.syncDom();
    assert.equal(obsEl.parentElement, islandEl);
    assert.equal(obsEl.getAttribute("data-mode"), "compact");
    assert.equal(island.targetSize().w, 200);

    resetCalls();
    obsEl.fire("click", { stopPropagation: () => {} });
    assert.equal(sent("proativo_observacao_encerrar").length, 1);

    // 4) Modo fechado com closedIsland = "hidden": permanece em CLOSED_H (não encolhe para faixa de 6px)
    resetCalls();
    island.fsm.forceHidden();
    assert.equal(obsEl.parentElement, islandEl);
    assert.equal(obsEl.getAttribute("data-mode"), "closed");
    assert.equal(island.targetSize().h, CLOSED_H);
    assert.equal(
      islandEl.querySelector("#island-closed").classList.contains("on"),
      false,
    );

    mock.timers.tick(500);
    const collapsedCalls = sent("set_collapsed");
    assert.ok(collapsedCalls.length > 0);
    const lastCollapse = collapsedCalls[collapsedCalls.length - 1];
    assert.equal(lastCollapse.collapsed, true);
    assert.equal(lastCollapse.height, CLOSED_H);
    assert.ok(lastCollapse.width > 0);

    resetCalls();
    obsEl.fire("click", { stopPropagation: () => {} });
    assert.equal(sent("proativo_observacao_encerrar").length, 1);

    // 5) Ao encerrar a observação no modo fechado com estilo "hidden", volta a encolher
    resetCalls();
    island.setObservacaoVisao({ situacao: "encerrada", desdeMs: AGORA });
    assert.equal(visivel(obsEl), false);
    assert.equal(island.targetSize().h, 0);
    const afterEndCalls = sent("set_collapsed");
    assert.ok(afterEndCalls.length > 0);
    assert.equal(afterEndCalls[afterEndCalls.length - 1].height, null);
  } finally {
    island?.fsm.cancelTimers();
    State.settings.closedIsland = prevClosedStyle;
    State.settings.showClock = prevShowClock;
    State.mode = prevMode;
    State.view = prevView;
    internals.metadata = prevMetadata;
    globalThis.requestAnimationFrame = prevRaf;
  }
});
