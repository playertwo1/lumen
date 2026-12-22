// AP05: a concentração pela ilha. O item "Concentração 1 h" do menu "⋯" manda o pedido certo
// (liga por uma hora, ou encerra com a concentração em curso); o indicador da ilha aparece com a
// concentração, some quando o prazo vence e se encerra com um clique; e o evento do Rust atualiza a
// leitura. Quem decide é o Rust (proativo/silencio.rs); aqui se confere só o pedido e a tela.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals } from "./tauri.mjs";

installFakeDom();
window.__TAURI_INTERNALS__ = internals;
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const {
  CONCENTRACAO_UMA_HORA_MS,
  alternarConcentracao,
  assinarConcentracao,
  encerrarConcentracao,
  iniciarConcentracao,
  lerConcentracao,
  montarIndicadorConcentracao,
  pedidoDeConcentracao,
  rotuloDoItemConcentracao,
} = await import("../src/island/concentracao.ts");
const { ensureLiveRegions } = await import("../src/core/live-region.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");

const waitLive = (ms = 70) => new Promise((resolve) => setTimeout(resolve, ms));

const AGORA = new Date(2026, 11, 15, 14, 5).getTime();
const PARADO = {
  concentracaoAteMs: null,
  privado: false,
  pausaGlobal: false,
  retidos: 0,
};

let estado = PARADO;
let enviados = [];
const comandoOriginal = internals.invoke;
internals.invoke = async (cmd, args) => {
  if (cmd.startsWith("plugin:")) return comandoOriginal(cmd, args);
  enviados.push([cmd, args]);
  if (cmd === "proativo_silencio_estado") return estado;
  if (cmd === "proativo_silencio_definir") {
    const { pedido } = args;
    if (pedido.modo === "concentracao")
      estado = { ...estado, concentracaoAteMs: pedido.ateMs };
    return estado;
  }
  return undefined;
};

function pedidos() {
  return enviados
    .filter(([cmd]) => cmd === "proativo_silencio_definir")
    .map(([, args]) => args.pedido);
}

const visivel = (el) => !el.hasAttribute("hidden");

beforeEach(async () => {
  enviados = [];
  estado = PARADO;
  await lerConcentracao();
  enviados = [];
});

// ── O pedido e o rótulo do item ─────────────────────────────────────────────

test("sem concentração, o item liga por uma hora a partir de agora", () => {
  assert.deepEqual(pedidoDeConcentracao(PARADO, AGORA), {
    modo: "concentracao",
    ateMs: AGORA + CONCENTRACAO_UMA_HORA_MS,
  });
  assert.equal(CONCENTRACAO_UMA_HORA_MS, 60 * 60_000);
});

test("com concentração em curso, o item encerra (ateMs nulo)", () => {
  const ativa = { ...PARADO, concentracaoAteMs: AGORA + 20 * 60_000 };
  assert.deepEqual(pedidoDeConcentracao(ativa, AGORA), {
    modo: "concentracao",
    ateMs: null,
  });
});

test("um prazo já vencido não conta: o item liga de novo", () => {
  const vencida = { ...PARADO, concentracaoAteMs: AGORA - 1 };
  assert.deepEqual(pedidoDeConcentracao(vencida, AGORA), {
    modo: "concentracao",
    ateMs: AGORA + CONCENTRACAO_UMA_HORA_MS,
  });
});

test("sem leitura ainda, o item trata como sem concentração", () => {
  assert.deepEqual(pedidoDeConcentracao(null, AGORA), {
    modo: "concentracao",
    ateMs: AGORA + CONCENTRACAO_UMA_HORA_MS,
  });
});

test("o rótulo diz 'Concentração 1 h' e, com ela ligada, até quando", () => {
  assert.equal(rotuloDoItemConcentracao(PARADO, AGORA), "Concentração 1 h");

  const ate = new Date(2026, 11, 15, 15, 30).getTime();
  const ativa = { ...PARADO, concentracaoAteMs: ate };
  assert.equal(
    rotuloDoItemConcentracao(ativa, AGORA),
    "Encerrar concentração (até 15:30)",
  );
});

// ── A ação manda o pedido certo ─────────────────────────────────────────────

test("o item manda a concentração de uma hora e, depois, o pedido de encerrar", async () => {
  const antes = Date.now();
  await alternarConcentracao();
  const [ligar] = pedidos();
  assert.equal(ligar.modo, "concentracao");
  assert.ok(
    ligar.ateMs >= antes + CONCENTRACAO_UMA_HORA_MS &&
      ligar.ateMs <= Date.now() + CONCENTRACAO_UMA_HORA_MS,
    `prazo de uma hora: ${ligar.ateMs}`,
  );

  await alternarConcentracao();
  const [, desligar] = pedidos();
  assert.deepEqual(desligar, { modo: "concentracao", ateMs: null });
});

test("encerrar manda ateMs nulo, com ou sem concentração", async () => {
  await encerrarConcentracao();
  assert.deepEqual(pedidos(), [{ modo: "concentracao", ateMs: null }]);
});

// ── O indicador na ilha ─────────────────────────────────────────────────────

test("o indicador começa escondido e aparece com a concentração em curso", async () => {
  const el = montarIndicadorConcentracao();
  assert.equal(el.tagName, "BUTTON");
  assert.equal(el.getAttribute("type"), "button");
  assert.equal(visivel(el), false);

  estado = { ...PARADO, concentracaoAteMs: Date.now() + 10 * 60_000 };
  await lerConcentracao();
  await flush();
  assert.equal(visivel(el), true);
  assert.match(el.textContent, /Concentração até \d\d:\d\d/);
  assert.match(el.getAttribute("aria-label"), /Encerrar concentração/);
});

test("o indicador some quando a concentração é encerrada", async () => {
  const el = montarIndicadorConcentracao();
  estado = { ...PARADO, concentracaoAteMs: Date.now() + 10 * 60_000 };
  await lerConcentracao();
  assert.equal(visivel(el), true);

  estado = PARADO;
  await lerConcentracao();
  assert.equal(visivel(el), false);
});

test("o indicador some sozinho quando o prazo vence", async () => {
  const el = montarIndicadorConcentracao();
  estado = { ...PARADO, concentracaoAteMs: Date.now() + 80 };
  await lerConcentracao();
  assert.equal(visivel(el), true);

  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(visivel(el), false, "o prazo venceu, sem nova leitura");
});

test("o clique no indicador encerra a concentração e não arrasta a ilha", async () => {
  const el = montarIndicadorConcentracao();
  estado = { ...PARADO, concentracaoAteMs: Date.now() + 10 * 60_000 };
  await lerConcentracao();

  let parou = false;
  el.fire("mousedown", { stopPropagation: () => (parou = true) });
  assert.equal(parou, true, "o mousedown do indicador não chega à ilha");

  el.fire("click", { stopPropagation: () => {} });
  await flush();
  assert.deepEqual(pedidos(), [{ modo: "concentracao", ateMs: null }]);
});

test("o evento do Rust atualiza a leitura, mesmo sem ter sido pedida aqui", async () => {
  const el = montarIndicadorConcentracao();
  await iniciarConcentracao();
  assert.equal(visivel(el), false);

  estado = { ...PARADO, concentracaoAteMs: Date.now() + 10 * 60_000 };
  emit("proativo-silencio-changed", null);
  await flush();
  assert.equal(visivel(el), true);
});

test("quem assina recebe a leitura atual e cada troca", async () => {
  const vistos = [];
  const parar = assinarConcentracao((e) => vistos.push(e?.concentracaoAteMs));
  assert.equal(vistos.length, 1, "recebe a leitura ao assinar");

  estado = { ...PARADO, concentracaoAteMs: AGORA + 1000 };
  await lerConcentracao();
  assert.equal(vistos.at(-1), AGORA + 1000);
  parar();
});

test("recuperação de foco (WCAG 2.4.3): ao encerrar ou vencer focado, move foco para fallback sem roubar quando não focado", async () => {
  const fallbackBtn = document.createElement("button");
  const otherBtn = document.createElement("button");
  document.body.append(fallbackBtn, otherBtn);

  const visChanges = [];
  const el = montarIndicadorConcentracao({
    resolveFallbackFocus: () => fallbackBtn,
    onVisibilityChange: (v) => visChanges.push(v),
  });
  document.body.append(el);
  assert.equal(el.classList.contains("island-status-pill"), true);

  estado = { ...PARADO, concentracaoAteMs: Date.now() + 10 * 60_000 };
  await lerConcentracao();
  assert.equal(visivel(el), true);
  assert.deepEqual(visChanges, [true]);

  el.focus();
  assert.equal(document.activeElement, el);
  estado = PARADO;
  await lerConcentracao();
  assert.equal(visivel(el), false);
  assert.equal(document.activeElement, fallbackBtn);
  assert.deepEqual(visChanges, [true, false]);

  // Timeout while focused also moves focus to fallback.
  estado = { ...PARADO, concentracaoAteMs: Date.now() + 80 };
  await lerConcentracao();
  el.focus();
  assert.equal(document.activeElement, el);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(visivel(el), false);
  assert.equal(document.activeElement, fallbackBtn);

  // Hiding when focus is elsewhere leaves activeElement untouched.
  estado = { ...PARADO, concentracaoAteMs: Date.now() + 10 * 60_000 };
  await lerConcentracao();
  otherBtn.focus();
  estado = PARADO;
  await lerConcentracao();
  assert.equal(document.activeElement, otherBtn);
});

test("anúncios polidos (WCAG 4.1.3): início, fim e vencimento anunciam uma vez sem duplicatas nem na hidratação inicial", async () => {
  const regions = ensureLiveRegions(document);
  assert.ok(regions);
  await waitLive();
  regions.polite.textContent = "";
  regions.assertive.textContent = "";

  // Initial hydration while inactive emits no announcement.
  await iniciarConcentracao();
  await waitLive();
  assert.equal(regions.polite.textContent, "");

  // Toggle on via itemFoco path (alternarConcentracao) -> single polite announcement.
  await alternarConcentracao();
  await waitLive();
  const startedText = regions.polite.textContent;
  assert.match(startedText, /^Concentração até \d\d:\d\d$/);

  // Follow-up Rust event with the same active state must not re-announce.
  regions.polite.textContent = "";
  emit("proativo-silencio-changed", null);
  await flush();
  await waitLive();
  assert.equal(regions.polite.textContent, "");

  // Toggle off -> single polite "Concentração encerrada".
  await alternarConcentracao();
  await waitLive();
  assert.equal(regions.polite.textContent, "Concentração encerrada");

  // Follow-up Rust event with inactive state must not re-announce.
  regions.polite.textContent = "";
  emit("proativo-silencio-changed", null);
  await flush();
  await waitLive();
  assert.equal(regions.polite.textContent, "");

  // Timeout transition announces "Tempo de concentração encerrado".
  estado = { ...PARADO, concentracaoAteMs: Date.now() + 80 };
  await lerConcentracao();
  await waitLive();
  await new Promise((resolve) => setTimeout(resolve, 180));
  await waitLive();
  assert.equal(regions.polite.textContent, "Tempo de concentração encerrado");
  assert.equal(regions.assertive.textContent, "");
});

test("erro de SilencioBridge.definir usa anúncio assertive", async () => {
  const regions = ensureLiveRegions(document);
  assert.ok(regions);
  regions.assertive.textContent = "";

  const prevInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_silencio_definir") {
      throw new Error("Falha ao gravar silêncio");
    }
    return prevInvoke(cmd, args);
  };
  try {
    await alternarConcentracao();
    await waitLive();
    assert.ok(
      regions.assertive.textContent.length > 0,
      "error response should announce assertively",
    );
    assert.equal(regions.assertive.getAttribute("role"), "alert");
  } finally {
    internals.invoke = prevInvoke;
  }
});
