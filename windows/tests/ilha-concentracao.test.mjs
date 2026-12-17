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
const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");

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
