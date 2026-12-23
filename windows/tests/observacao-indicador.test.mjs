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

const {
  abrirOfertaPauta,
  montarIndicadorObservacao,
  observacaoVisivel,
  horaObservacao,
  textoOfertaPauta,
} = await import("../src/island/observacao.ts");
const { Bridge } = await import("../src/core/bridge.ts");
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

test("style.css posiciona #observacao-indicator por borda de dock e usa tokens cobre-âmbar sem sobrescrever :focus-visible", () => {
  const css = readFileSync(
    new URL("../src/style.css", import.meta.url),
    "utf8",
  );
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

test("oferta pré-reunião formata rótulo e motivo em pt-BR e revalida clique antes de abrir a agenda", async () => {
  assert.equal(
    textoOfertaPauta({
      ofertaId: "pauta-1",
      rotulo: "Abrir pauta",
      motivo: "Há uma reunião em 5 min e a pauta está disponível.",
    }),
    "Abrir pauta · Há uma reunião em 5 min e a pauta está disponível.",
  );

  // Revalidação aprovada abre a agenda do Hub sem erro.
  let abriuAgenda = 0;
  let erros = [];
  const ok = await abrirOfertaPauta("pauta-1", {
    revalidar: async (id) => {
      assert.equal(id, "pauta-1");
    },
    abrirAgenda: () => {
      abriuAgenda++;
    },
    mostrarErro: (m) => erros.push(m),
  });
  assert.equal(ok, true);
  assert.equal(abriuAgenda, 1);
  assert.deepEqual(erros, []);

  // Revalidação recusada cancela a abertura e mostra a mensagem pt-BR do backend.
  abriuAgenda = 0;
  erros = [];
  const negado = await abrirOfertaPauta("pauta-2", {
    revalidar: async () => {
      throw "A janela mudou desde a sugestão; nada foi aberto.";
    },
    abrirAgenda: () => {
      abriuAgenda++;
    },
    mostrarErro: (m) => erros.push(m),
  });
  assert.equal(negado, false);
  assert.equal(abriuAgenda, 0);
  assert.deepEqual(erros, [
    "A janela mudou desde a sugestão; nada foi aberto.",
  ]);

  // Bridge envia o comando Rust `proativo_observacao_abrir_pauta` com `ofertaId`.
  resetCalls();
  await Bridge.proativoObservacaoAbrirPauta("pauta-3");
  const chamadas = sent("proativo_observacao_abrir_pauta");
  assert.equal(chamadas.length, 1);
  assert.deepEqual(chamadas[0], { ofertaId: "pauta-3" });
});
