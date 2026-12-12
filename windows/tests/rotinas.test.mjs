// Avisos do Lumen pró-ativo (J6): a projeção pura e a página do Hub, com dados sintéticos. Quem decide
// o que avisar, quando e com que dose é o Rust (proativo/, com relógio falso); aqui se confere só o
// que a tela mostra e o que ela manda de volta, e que não há timer.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush, makeCtxFor } from "./helpers.mjs";
import { readFileSync } from "node:fs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const rotinas = await import("../src/core/rotinas.ts");
const { rotinasPage } = await import("../src/hub/pages/rotinas.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);
setLanguage("pt-BR");

const passo = (ferramenta, risco, argumentos = {}) => ({
  ferramenta,
  descricao: `Descricao de ${ferramenta}`,
  risco,
  argumentos,
});
const rotina = (extra = {}) => ({
  id: "r1",
  nome: "modo-teste",
  passos: [passo("brilho", "medium", { nivel: 30 }), passo("desligar", "high")],
  horario: { hora: 7, minuto: 30, ate: "2026-12-11" },
  vigia: null,
  aprovada: false,
  impressao: "abc123",
  erro: null,
  ultima: null,
  ...extra,
});
const view = (extra = {}) => ({
  rotinas: [rotina()],
  propostas: [
    {
      id: "pr-1",
      nome: "proposta-sintetica",
      passos: [passo("ping", "low")],
      horario: null,
      erro: null,
    },
  ],
  ferramentas: [{ id: "ping", descricao: "d", risco: "low", esquema: {} }],
  maxPassos: 20,
  maxNome: 40,
  ...extra,
});

test("os rótulos dizem horário, risco e estado", () => {
  assert.equal(
    rotinas.horarioLabel({ hora: 7, minuto: 5 }),
    "Todo dia às 07:05",
  );
  assert.equal(
    rotinas.horarioLabel({ hora: 18, minuto: 0, ate: "2026-12-11" }),
    "18:00 até 2026-12-11",
  );
  assert.equal(rotinas.horarioLabel(null), "");
  assert.equal(
    rotinas.riscoLabel("high"),
    "Risco alto: pede um clique toda vez",
  );
  assert.equal(rotinas.estadoLabel(rotina()), "Esperando sua aprovação");
  assert.equal(rotinas.estadoLabel(rotina({ aprovada: true })), "Aprovado");
  assert.equal(
    rotinas.estadoLabel(rotina({ erro: "x" })),
    "Rotina inválida: ela não vai rodar",
  );
});

test("os passos do formulário viram ferramenta e argumentos; JSON ruim é recusado", () => {
  const ok = rotinas.lerPassos(
    'brilho {"nivel": 30}\n\nping\n  audio {"volume":"20%"}',
  );
  assert.deepEqual(ok, {
    ok: true,
    passos: [
      { ferramenta: "brilho", argumentos: { nivel: 30 } },
      { ferramenta: "ping", argumentos: {} },
      { ferramenta: "audio", argumentos: { volume: "20%" } },
    ],
  });
  assert.equal(rotinas.lerPassos("brilho {nivel: 30}").ok, false);
  assert.equal(rotinas.lerPassos("brilho [1]").ok, false);
});

test("a página mostra todos os passos; aprovar manda a impressão que o dono viu", async () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    return view();
  };
  const page = root();
  await rotinasPage(page, makeCtx());
  await flush();
  const text = page.textContent;
  assert.match(text, /modo-teste/);
  assert.match(text, /brilho/);
  assert.match(text, /desligar/);
  assert.match(text, /Risco alto: pede um clique toda vez/);
  assert.match(text, /07:30 até 2026-12-11/);
  assert.match(text, /proposta-sintetica/);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["rotinas_view"],
    "abrir a página só lê",
  );
  const botoes = page.find("button");
  assert.ok(
    !botoes.some((b) => b.textContent === "Rodar"),
    "rotina sem aprovação não tem botão Rodar",
  );
  botoes.filter((b) => b.textContent === "Aprovar")[0].fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "rotinas_aprovar",
    { id: "r1", impressao: "abc123" },
  ]);
  page
    .find("button")
    .find((b) => b.textContent === "Aprovar e salvar")
    .fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), ["rotinas_proposta_aprovar", { id: "pr-1" }]);
  internals.invoke = originalInvoke;
});

test("vazio por padrão: sem rotinas só há o aviso e o botão de criar", async () => {
  internals.invoke = async (cmd) =>
    cmd.startsWith("plugin:")
      ? undefined
      : view({ rotinas: [], propostas: [] });
  const page = root();
  await rotinasPage(page, makeCtx());
  await flush();
  assert.match(page.textContent, /Nenhuma rotina ainda\. Nada roda sozinho\./);
  assert.ok(page.find("button").some((b) => b.textContent === "Nova rotina"));
  internals.invoke = originalInvoke;
});

test("só a rotina aprovada pode rodar, e rodar mostra o relato", async () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "rotinas_rodar")
      return 'Rotina "modo-teste" concluída: 2 passo(s) feitos.';
    return view({ rotinas: [rotina({ aprovada: true })], propostas: [] });
  };
  const page = root();
  await rotinasPage(page, makeCtx());
  await flush();
  page
    .find("button")
    .find((b) => b.textContent === "Rodar")
    .fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), ["rotinas_rodar", { id: "r1" }]);
  assert.match(page.textContent, /concluída: 2 passo/);
  internals.invoke = originalInvoke;
});

test("não há timer na página nem no módulo puro (D10: 0 % de CPU)", () => {
  for (const file of [
    "../src/hub/pages/rotinas.ts",
    "../src/core/rotinas.ts",
  ]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(
      src,
      /setInterval|setTimeout|requestAnimationFrame/,
      file,
    );
  }
});

test("mostra carregamento enquanto rotinas_view está pendente e cartão de erro com tentar de novo quando falha", async () => {
  let attempt = 0;
  let releaseFirst;
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    attempt += 1;
    if (attempt === 1) {
      await new Promise((resolve) => (releaseFirst = resolve));
      throw "bridge_down";
    }
    return view({ rotinas: [], propostas: [] });
  };
  try {
    const page = root();
    await rotinasPage(page, makeCtx());

    // Pending: loading state card is shown with role="status".
    const loading = page.find(".hub-state-loading")[0];
    assert.ok(
      loading,
      "mostra cartão de carregamento enquanto rotinas_view carrega",
    );
    assert.equal(loading.getAttribute("role"), "status");

    // Failure: error card with Retry button replaces loading card.
    releaseFirst();
    await flush();
    const errCard = page.find(".hub-state-error")[0];
    assert.ok(errCard, "mostra cartão de erro quando rotinas_view falha");
    assert.equal(errCard.getAttribute("role"), "alert");
    const retryBtn = errCard.find("button")[0];
    assert.ok(retryBtn, "cartão de erro tem botão de tentar novamente");

    // Clicking Retry reloads and renders the normal view.
    retryBtn.fire("click");
    await flush();
    assert.equal(page.find(".hub-state-error").length, 0);
    assert.match(
      page.textContent,
      /Nenhuma rotina ainda\. Nada roda sozinho\./,
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});
