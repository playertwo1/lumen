// Página Clima do Hub (src/hub/pages/clima.ts): a busca de cidade, a previsão com "Tentar de novo"
// e o rótulo de cada "Escolher". As chamadas à ponte (IlhaBridge) são trocadas por funções de teste.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { IlhaBridge } from "../src/core/ilha-info.ts";
import { climaPage } from "../src/hub/pages/clima.ts";

installFakeDom();

const CAMPINAS = {
  name: "Campinas",
  region: "São Paulo",
  latitude: -22.9,
  longitude: -47.06,
};
const WEATHER = {
  city: "Campinas",
  unit: "c",
  temperature: 21,
  code: 0,
  isDay: true,
  label: "Céu limpo",
  icon: "clear",
  rainAtMs: null,
  fetchedMs: 0,
  days: [],
};

const saved = { ...IlhaBridge };
beforeEach(() => {
  Object.assign(IlhaBridge, saved);
});
afterEach(() => {
  Object.assign(IlhaBridge, saved);
});

const ctx = () => ({
  hero: (_id, title, sub) => {
    const el = document.createElement("div");
    el.textContent = `${title} ${sub}`;
    return el;
  },
});

/** Deixa rodar as promessas já resolvidas (sem depender de timers). */
async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function type(input, value) {
  input.value = value;
  input.fire("input");
}

const buttonNamed = (page, text) =>
  page.find("BUTTON").find((b) => b.textContent === text);

test("a previsão que falha oferece 'Tentar de novo', que pede a previsão outra vez", async () => {
  let weatherCalls = 0;
  let next = { ok: false, error: "Sem rede" };
  IlhaBridge.weatherConfig = async () => ({
    ok: true,
    value: { city: CAMPINAS, unit: "c" },
  });
  IlhaBridge.weather = async () => {
    weatherCalls++;
    return next;
  };
  const page = document.createElement("div");
  await climaPage(page, ctx());
  await settle();
  assert.match(page.textContent, /Sem previsão agora/);
  const retry = buttonNamed(page, "Tentar de novo");
  assert.ok(retry, "a falha deve oferecer 'Tentar de novo'");

  const before = weatherCalls;
  next = { ok: true, value: WEATHER };
  retry.fire("click");
  await settle();
  assert.equal(weatherCalls, before + 1, "o botão pede a previsão de novo");
  assert.doesNotMatch(page.textContent, /Sem previsão agora/);
  assert.equal(buttonNamed(page, "Tentar de novo"), undefined);
});

test("cada 'Escolher' diz a cidade ao leitor de tela", async (t) => {
  IlhaBridge.weatherConfig = async () => ({
    ok: true,
    value: { city: null, unit: "c" },
  });
  IlhaBridge.weatherSearch = async () => ({ ok: true, value: [CAMPINAS] });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = document.createElement("div");
  await climaPage(page, ctx());
  await settle();
  type(page.find("INPUT")[0], "Campinas");
  t.mock.timers.tick(400);
  await settle();
  const choose = buttonNamed(page, "Escolher");
  assert.ok(choose, "a busca mostra a cidade com 'Escolher'");
  assert.equal(
    choose.getAttribute("aria-label"),
    "Escolher: Campinas, São Paulo",
  );
  t.mock.timers.reset();
});

/** Uma página de Clima com busca que devolve promessas controladas pelo teste. */
async function searchPage(t) {
  const pending = [];
  IlhaBridge.weatherConfig = async () => ({
    ok: true,
    value: { city: null, unit: "c" },
  });
  IlhaBridge.weatherSearch = (query) =>
    new Promise((resolve) => pending.push({ query, resolve }));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = document.createElement("div");
  await climaPage(page, ctx());
  await settle();
  return { page, pending, input: page.find("INPUT")[0] };
}

const LISBOA = [{ name: "Lisboa", region: "", latitude: 0, longitude: 0 }];

test("a busca mostra o resultado do pedido que ainda vale (controle da corrida)", async (t) => {
  const { page, pending, input } = await searchPage(t);
  type(input, "Lisboa");
  t.mock.timers.tick(400);
  assert.equal(pending.length, 1);
  pending[0].resolve({ ok: true, value: LISBOA });
  await settle();
  assert.match(page.textContent, /Lisboa/);
  t.mock.timers.reset();
});

test("apagar a busca para menos de 2 letras invalida o pedido em andamento", async (t) => {
  const { page, pending, input } = await searchPage(t);
  type(input, "Lis");
  t.mock.timers.tick(400);
  assert.equal(pending.length, 1);
  // Apagado antes de a resposta voltar: ela não pode reabrir a lista.
  type(input, "L");
  pending[0].resolve({ ok: true, value: LISBOA });
  await settle();
  assert.doesNotMatch(page.textContent, /Lisboa/);
  t.mock.timers.reset();
});
