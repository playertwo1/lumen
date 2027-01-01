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
  assert.equal(
    (page.textContent.match(/Sem previsão agora/g) ?? []).length,
    1,
    "a mensagem de erro da previsão deve aparecer apenas uma vez",
  );
  assert.equal(
    (page.textContent.match(/A ilha tenta de novo mais tarde\./g) ?? []).length,
    1,
    "o detalhe do erro da previsão deve aparecer apenas uma vez",
  );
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

test("clicar em Desligar com a previsão em andamento cancela a resposta atrasada", async () => {
  const weatherPending = [];
  IlhaBridge.weatherConfig = async () => ({
    ok: true,
    value: { city: CAMPINAS, unit: "c" },
  });
  IlhaBridge.weather = () =>
    new Promise((resolve) => weatherPending.push(resolve));
  IlhaBridge.weatherOff = async () => ({
    ok: true,
    value: { city: null, unit: "c" },
  });

  const page = document.createElement("div");
  const c = ctx();
  void climaPage(page, c);
  await settle();
  assert.equal(weatherPending.length, 1);

  const offBtn = buttonNamed(page, "Desligar");
  assert.ok(offBtn);
  offBtn.fire("click");
  await settle();
  assert.match(page.textContent, /Clima desligado/);

  // A previsão atrasada volta depois que o clima já foi desligado: não pode anexar dias nem erro.
  weatherPending[0]({
    ok: true,
    value: {
      ...WEATHER,
      days: [
        {
          date: "2027-01-01",
          max: 26,
          min: 17,
          label: "Sol",
          icon: "clear",
          rainPct: 40,
        },
      ],
    },
  });
  await settle();
  assert.doesNotMatch(page.textContent, /Hoje/);
  assert.doesNotMatch(page.textContent, /Sem previsão agora/);
  assert.equal(buttonNamed(page, "Tentar de novo"), undefined);
  c.onLeave?.();
});

test("trocar unidade ignora clique na unidade atual, bloqueia cliques concorrentes e restaura seleção ao falhar", async () => {
  const unitPending = [];
  let offCalls = 0;
  IlhaBridge.weatherConfig = async () => ({
    ok: true,
    value: { city: CAMPINAS, unit: "c" },
  });
  IlhaBridge.weather = async () => ({ ok: true, value: WEATHER });
  IlhaBridge.weatherUnit = (unit) =>
    new Promise((resolve) => unitPending.push({ unit, resolve }));
  IlhaBridge.weatherOff = async () => {
    offCalls++;
    return { ok: true, value: { city: null, unit: "c" } };
  };

  const page = document.createElement("div");
  const c = ctx();
  await climaPage(page, c);
  await settle();

  const btnC = buttonNamed(page, "°C");
  const btnF = buttonNamed(page, "°F");
  const offBtn = buttonNamed(page, "Desligar");
  assert.ok(btnC && btnF && offBtn);

  // Clicar na unidade já selecionada não chama a ponte.
  btnC.fire("click");
  await settle();
  assert.equal(unitPending.length, 0);

  // Trocar para °F inicia uma única mutação e desabilita os controles.
  btnF.fire("click");
  assert.equal(unitPending.length, 1);
  assert.equal(unitPending[0].unit, "f");
  assert.equal(btnF.disabled, true);
  assert.equal(btnC.disabled, true);
  assert.equal(offBtn.disabled, true);
  assert.equal(btnF.getAttribute("aria-busy"), "true");
  assert.equal(btnF.getAttribute("aria-disabled"), "true");

  // Cliques concorrentes enquanto ocupado são ignorados e a seleção visual volta para config.unit.
  btnF.fire("click");
  offBtn.fire("click");
  assert.equal(unitPending.length, 1);
  assert.equal(offCalls, 0);
  assert.equal(btnC.getAttribute("aria-pressed"), "true");
  assert.equal(btnF.getAttribute("aria-pressed"), "false");

  // Se weatherUnit falhar, restaura o estado do segmented e libera os controles.
  unitPending[0].resolve({ ok: false, error: "Falha ao trocar unidade" });
  await settle();
  assert.match(page.textContent, /Falha ao trocar unidade/);
  assert.equal(btnC.getAttribute("aria-pressed"), "true");
  assert.equal(btnF.getAttribute("aria-pressed"), "false");
  assert.equal(btnF.disabled, false);
  assert.equal(btnC.disabled, false);
  assert.equal(offBtn.disabled, false);
  assert.equal(btnF.getAttribute("aria-busy"), null);
  assert.equal(btnF.getAttribute("aria-disabled"), null);

  c.onLeave?.();
});

test("Escolher, Desligar e unidade compartilham o guarda contra cliques concorrentes", async (t) => {
  const choosePending = [];
  let unitCalls = 0;
  let offCalls = 0;
  IlhaBridge.weatherConfig = async () => ({
    ok: true,
    value: { city: CAMPINAS, unit: "c" },
  });
  IlhaBridge.weather = async () => ({ ok: true, value: WEATHER });
  IlhaBridge.weatherSearch = async () => ({
    ok: true,
    value: [CAMPINAS, LISBOA[0]],
  });
  IlhaBridge.weatherChoose = (city, unit) =>
    new Promise((resolve) => choosePending.push({ city, unit, resolve }));
  IlhaBridge.weatherUnit = async () => {
    unitCalls++;
    return { ok: true, value: { city: CAMPINAS, unit: "f" } };
  };
  IlhaBridge.weatherOff = async () => {
    offCalls++;
    return { ok: true, value: { city: null, unit: "c" } };
  };

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = document.createElement("div");
  const c = ctx();
  await climaPage(page, c);
  await settle();

  type(page.find("INPUT")[0], "Campinas");
  t.mock.timers.tick(400);
  await settle();

  const chooseBtns = page
    .find("BUTTON")
    .filter((b) => b.textContent === "Escolher");
  const btnC = buttonNamed(page, "°C");
  const btnF = buttonNamed(page, "°F");
  const offBtn = buttonNamed(page, "Desligar");
  assert.equal(chooseBtns.length, 2);

  chooseBtns[0].fire("click");
  assert.equal(choosePending.length, 1);
  assert.equal(chooseBtns[0].disabled, true);
  assert.equal(chooseBtns[0].getAttribute("aria-busy"), "true");
  assert.equal(chooseBtns[1].disabled, true);
  assert.equal(btnC.disabled, true);
  assert.equal(btnF.disabled, true);
  assert.equal(offBtn.disabled, true);

  // Cliques concorrentes em outro Escolher, Desligar e °F não disparam chamadas.
  chooseBtns[1].fire("click");
  offBtn.fire("click");
  btnF.fire("click");
  assert.equal(choosePending.length, 1);
  assert.equal(offCalls, 0);
  assert.equal(unitCalls, 0);
  assert.equal(btnC.getAttribute("aria-pressed"), "true");
  assert.equal(btnF.getAttribute("aria-pressed"), "false");

  choosePending[0].resolve({ ok: true, value: { city: CAMPINAS, unit: "c" } });
  await settle();
  assert.match(page.textContent, /Clima ligado para Campinas\./);

  c.onLeave?.();
  t.mock.timers.reset();
});

test("ctx.onLeave durante weatherUnit, weatherOff e weatherChoose pendentes não altera DOM, foco nem status", async (t) => {
  // 1. weatherUnit pendente ao sair da página
  {
    const unitPending = [];
    let weatherCalls = 0;
    IlhaBridge.weatherConfig = async () => ({
      ok: true,
      value: { city: CAMPINAS, unit: "c" },
    });
    IlhaBridge.weather = async () => {
      weatherCalls++;
      return { ok: true, value: WEATHER };
    };
    IlhaBridge.weatherUnit = () =>
      new Promise((resolve) => unitPending.push(resolve));

    const page = document.createElement("div");
    const c = ctx();
    await climaPage(page, c);
    await settle();
    const beforeWeather = weatherCalls;

    buttonNamed(page, "°F").fire("click");
    assert.equal(unitPending.length, 1);
    c.onLeave();
    unitPending[0]({ ok: false, error: "Erro tardio unidade" });
    await settle();
    assert.equal(weatherCalls, beforeWeather);
    assert.doesNotMatch(page.textContent, /Erro tardio unidade/);
  }

  // 2. weatherOff pendente ao sair da página
  {
    const offPending = [];
    IlhaBridge.weatherConfig = async () => ({
      ok: true,
      value: { city: CAMPINAS, unit: "c" },
    });
    IlhaBridge.weather = async () => ({ ok: true, value: WEATHER });
    IlhaBridge.weatherOff = () =>
      new Promise((resolve) => offPending.push(resolve));

    const page = document.createElement("div");
    const c = ctx();
    await climaPage(page, c);
    await settle();

    buttonNamed(page, "Desligar").fire("click");
    assert.equal(offPending.length, 1);
    c.onLeave();
    offPending[0]({ ok: true, value: { city: null, unit: "c" } });
    await settle();
    assert.doesNotMatch(page.textContent, /Clima desligado\./);
  }

  // 3. weatherChoose pendente ao sair da página não limpa input, não move foco e não anuncia
  {
    const choosePending = [];
    IlhaBridge.weatherConfig = async () => ({
      ok: true,
      value: { city: null, unit: "c" },
    });
    IlhaBridge.weatherSearch = async () => ({ ok: true, value: [CAMPINAS] });
    IlhaBridge.weatherChoose = () =>
      new Promise((resolve) => choosePending.push(resolve));

    t.mock.timers.enable({ apis: ["setTimeout"] });
    const page = document.createElement("div");
    document.body.append(page);
    const c = ctx();
    await climaPage(page, c);
    await settle();

    const input = page.find("INPUT")[0];
    type(input, "Campinas");
    t.mock.timers.tick(400);
    await settle();

    const chooseBtn = buttonNamed(page, "Escolher");
    assert.ok(chooseBtn);
    chooseBtn.focus();
    chooseBtn.fire("click");
    assert.equal(choosePending.length, 1);

    c.onLeave();
    choosePending[0]({ ok: true, value: { city: CAMPINAS, unit: "c" } });
    await settle();

    assert.equal(input.value, "Campinas");
    assert.notEqual(document.activeElement, input);
    assert.doesNotMatch(page.textContent, /Clima ligado para Campinas/);
    page.remove();
    t.mock.timers.reset();
  }
});
