// Controle do silêncio na página Avisos do Hub (AP05): concentração, modo privado e pausa global.
// Quem decide é o Rust (proativo/silencio.rs, com relógio falso); aqui se confere só o pedido que
// cada botão manda, o estado que a tela mostra e que um erro do comando não muda a tela.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { flush, makeCtxFor } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals } from "./tauri.mjs";

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { avisosPage } = await import("../src/hub/pages/avisos.ts");
const { lerEstadoSilencio, horaMinuto } = await import("../src/core/avisos.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");

const makeCtx = makeCtxFor(root);
const MINUTO = 60_000;

const VISTA = {
  avisos: [],
  held: [],
  promises: [],
  chats: [],
  quietStart: 22,
  quietEnd: 7,
  isQuiet: false,
  autoPaused: false,
  defaultHours: 4,
  groupHours: 2,
  brain: "ok",
};
const PARADO = {
  concentracaoAteMs: null,
  privado: false,
  pausaGlobal: false,
  horarioInicioMin: null,
  horarioFimMin: null,
  retidos: 0,
};

let enviados = [];
let estado = PARADO;
/** O que o Rust responde a `proativo_silencio_definir`: o estado novo, ou uma recusa (texto). */
let responderDefinir = (pedido, atual) => ({ ...atual, ...efeito(pedido) });

function efeito(pedido) {
  if (pedido.modo === "concentracao")
    return { concentracaoAteMs: pedido.ateMs };
  if (pedido.modo === "privado") return { privado: pedido.ligado };
  if (pedido.modo === "horario")
    return { horarioInicioMin: pedido.inicioMin, horarioFimMin: pedido.fimMin };
  return { pausaGlobal: pedido.ligada };
}

function app() {
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    enviados.push([cmd, args]);
    if (cmd === "proativo_view") return VISTA;
    if (cmd === "proativo_silencio_estado") return estado;
    if (cmd === "proativo_silencio_definir") {
      const novo = await responderDefinir(args.pedido, estado);
      estado = novo;
      return novo;
    }
    return undefined;
  };
}

function pedidos() {
  return enviados
    .filter(([cmd]) => cmd === "proativo_silencio_definir")
    .map(([, args]) => args.pedido);
}

function botao(page, texto) {
  const achado = page.find("button").find((b) => b.textContent === texto);
  assert.ok(achado, `botão "${texto}" na tela`);
  return achado;
}

async function abrir() {
  const page = root();
  await avisosPage(page, makeCtx());
  await flush();
  return page;
}

beforeEach(() => {
  enviados = [];
  estado = PARADO;
  responderDefinir = (pedido, atual) => ({ ...atual, ...efeito(pedido) });
  app();
});

test("abrir a página lê o estado do silêncio e não grava nada", async () => {
  estado = { ...PARADO, privado: true, retidos: 2 };
  const page = await abrir();
  const texto = page.textContent;
  assert.match(texto, /Nenhuma concentração ativa\./);
  assert.match(texto, /Modo privado ligado\./);
  assert.match(texto, /Pausa global desligada\./);
  assert.match(texto, /Retidos pelo silêncio: 2/);
  assert.ok(enviados.some(([cmd]) => cmd === "proativo_silencio_estado"));
  assert.deepEqual(pedidos(), [], "abrir só lê");
});

test("concentração de 30 min manda o prazo certo e mostra até HH:MM", async () => {
  const page = await abrir();
  const antes = Date.now();
  botao(page, "30 min").fire("click");
  await flush();
  const [pedido] = pedidos();
  assert.equal(pedido.modo, "concentracao");
  assert.ok(
    pedido.ateMs >= antes + 30 * MINUTO &&
      pedido.ateMs <= Date.now() + 30 * MINUTO,
    "o prazo é agora mais 30 min",
  );
  const texto = page.textContent;
  assert.match(texto, /Concentração até \d{2}:\d{2}/);
  assert.match(
    texto,
    new RegExp(`Concentração até ${horaMinuto(pedido.ateMs)}`),
  );
  assert.ok(botao(page, "Encerrar concentração"));
});

test("até desligar usa o teto de 24 h, e encerrar manda ateMs nulo", async () => {
  const page = await abrir();
  botao(page, "Até eu desligar").fire("click");
  await flush();
  const [ligar] = pedidos();
  const umDia = 24 * 60 * MINUTO;
  assert.ok(
    ligar.ateMs - Date.now() <= umDia &&
      ligar.ateMs - Date.now() > umDia - MINUTO,
    "o prazo fica no teto do Rust",
  );
  botao(page, "Encerrar concentração").fire("click");
  await flush();
  assert.deepEqual(pedidos().at(-1), { modo: "concentracao", ateMs: null });
  assert.match(page.textContent, /Nenhuma concentração ativa\./);
});

test("modo privado liga e desliga com o pedido de cada clique", async () => {
  const page = await abrir();
  const ligarBtn = botao(page, "Ligar modo privado");
  assert.ok(
    !ligarBtn.classList.contains("primary"),
    "botão Ligar modo privado deve usar estilo secundário (sem classe primary)",
  );
  ligarBtn.fire("click");
  await flush();
  assert.deepEqual(pedidos().at(-1), { modo: "privado", ligado: true });
  assert.match(page.textContent, /Modo privado ligado\./);
  const desligarBtn = botao(page, "Desligar modo privado");
  assert.ok(
    !desligarBtn.classList.contains("primary"),
    "botão Desligar modo privado deve usar estilo secundário (sem classe primary)",
  );
  desligarBtn.fire("click");
  await flush();
  assert.deepEqual(pedidos().at(-1), { modo: "privado", ligado: false });
  assert.match(page.textContent, /Modo privado desligado\./);
});

test("o texto do modo privado diz o que ele suspende e os controles seguem iguais", async () => {
  const page = await abrir();
  assert.match(
    page.textContent,
    /O modo privado pausa a observação da janela e o aprendizado da memória\./,
  );
  assert.match(
    page.textContent,
    /Avisos retidos enquanto ele estiver ligado são descartados ao desligá-lo\./,
  );
  assert.match(page.textContent, /Os avisos seguem chegando/);
  assert.ok(
    botao(page, "Ligar modo privado"),
    "o botão de ligar continua o mesmo",
  );
});

test("pausa global pede confirmação em dois cliques ao ligar, e cancelar não grava", async () => {
  const page = await abrir();
  botao(page, "Ligar pausa global").fire("click");
  await flush();
  assert.deepEqual(pedidos(), [], "o primeiro clique só pergunta");
  assert.match(
    page.textContent,
    /Pausar todos os avisos\? Os avisos que chegarem enquanto a pausa estiver ligada são descartados\./,
  );
  botao(page, "Cancelar").fire("click");
  await flush();
  assert.deepEqual(pedidos(), [], "cancelar não manda nada");
  assert.match(page.textContent, /Pausa global desligada\./);

  botao(page, "Ligar pausa global").fire("click");
  await flush();
  botao(page, "Confirmar pausa").fire("click");
  await flush();
  assert.deepEqual(pedidos(), [{ modo: "pausaGlobal", ligada: true }]);
  assert.match(page.textContent, /Pausa global ligada\./);
});

test("desligar a pausa global não pede confirmação", async () => {
  estado = { ...PARADO, pausaGlobal: true };
  const page = await abrir();
  botao(page, "Desligar pausa global").fire("click");
  await flush();
  assert.deepEqual(pedidos(), [{ modo: "pausaGlobal", ligada: false }]);
  assert.match(page.textContent, /Pausa global desligada\./);
});

test("erro do comando deixa a tela como estava e mostra a mensagem", async () => {
  responderDefinir = async () => {
    throw "prazo da concentração fora do intervalo permitido";
  };
  const page = await abrir();
  botao(page, "Ligar modo privado").fire("click");
  await flush();
  assert.match(
    page.textContent,
    /prazo da concentração fora do intervalo permitido/,
  );
  assert.match(page.textContent, /Modo privado desligado\./);
  assert.ok(botao(page, "Ligar modo privado"), "o botão continua o mesmo");
});

test("lerEstadoSilencio aceita só o que é do tipo certo", () => {
  assert.deepEqual(lerEstadoSilencio(undefined), PARADO);
  assert.deepEqual(
    lerEstadoSilencio({ concentracaoAteMs: "x", privado: 1, retidos: -3 }),
    PARADO,
  );
  assert.deepEqual(
    lerEstadoSilencio({
      concentracaoAteMs: 123,
      privado: true,
      pausaGlobal: true,
      horarioInicioMin: 1320,
      horarioFimMin: 420,
      retidos: 4,
    }),
    {
      concentracaoAteMs: 123,
      privado: true,
      pausaGlobal: true,
      horarioInicioMin: 1320,
      horarioFimMin: 420,
      retidos: 4,
    },
  );
  // Horário inválido (fora do dia, início igual ao fim ou só um lado) não vira horário.
  for (const bruto of [
    { horarioInicioMin: 1320 },
    { horarioInicioMin: 1500, horarioFimMin: 5 },
    { horarioInicioMin: 60, horarioFimMin: 60 },
    { horarioInicioMin: 1.5, horarioFimMin: 5 },
  ]) {
    const lido = lerEstadoSilencio(bruto);
    assert.equal(lido.horarioInicioMin, null, JSON.stringify(bruto));
    assert.equal(lido.horarioFimMin, null, JSON.stringify(bruto));
  }
});

test("horário: o controle manda início e fim em minutos, e desligar manda nulos", async () => {
  const page = await abrir();
  assert.match(page.textContent, /Nenhum horário de silêncio definido\./);
  const inicio = page.find("input").find((i) => i.value === "22:00");
  const fim = page.find("input").find((i) => i.value === "07:00");
  assert.ok(inicio && fim, "dois inputs de hora com 22:00 e 07:00");
  assert.equal(inicio.getAttribute("type"), "time");
  assert.equal(fim.getAttribute("type"), "time");

  botao(page, "Ligar horário de silêncio").fire("click");
  await flush();
  assert.deepEqual(pedidos().at(-1), {
    modo: "horario",
    inicioMin: 22 * 60,
    fimMin: 7 * 60,
  });
  assert.match(page.textContent, /Horário de silêncio das 22:00 às 07:00\./);

  botao(page, "Desligar horário de silêncio").fire("click");
  await flush();
  assert.deepEqual(pedidos().at(-1), {
    modo: "horario",
    inicioMin: null,
    fimMin: null,
  });
  assert.match(page.textContent, /Nenhum horário de silêncio definido\./);
});

test("horário: salvar manda os horários digitados; campo vazio não manda nada", async () => {
  const page = await abrir();
  botao(page, "Ligar horário de silêncio").fire("click");
  await flush();
  const inicio = page.find("input").find((i) => i.value === "22:00");
  inicio.value = "23:15";
  botao(page, "Salvar horário").fire("click");
  await flush();
  assert.deepEqual(pedidos().at(-1), {
    modo: "horario",
    inicioMin: 23 * 60 + 15,
    fimMin: 7 * 60,
  });

  const antes = pedidos().length;
  inicio.value = "";
  botao(page, "Salvar horário").fire("click");
  await flush();
  assert.equal(pedidos().length, antes, "vazio não vai ao Rust");
  assert.match(
    page.textContent,
    /Escolha o início e o fim do horário de silêncio\./,
  );
});

test("horário: erro do Rust (início igual ao fim) mostra a mensagem e mantém o horário antigo", async () => {
  estado = { ...PARADO, horarioInicioMin: 22 * 60, horarioFimMin: 7 * 60 };
  responderDefinir = async () => {
    throw "o início e o fim do horário de silêncio não podem ser iguais";
  };
  const page = await abrir();
  assert.match(page.textContent, /Horário de silêncio das 22:00 às 07:00\./);
  const fim = page.find("input").find((i) => i.value === "07:00");
  fim.value = "22:00";
  botao(page, "Salvar horário").fire("click");
  await flush();
  assert.match(
    page.textContent,
    /o início e o fim do horário de silêncio não podem ser iguais/,
  );
  assert.match(page.textContent, /Horário de silêncio das 22:00 às 07:00\./);
});

test("horaMinuto mostra HH:MM com zero à esquerda", () => {
  assert.equal(horaMinuto(new Date(2026, 11, 15, 9, 5).getTime()), "09:05");
  assert.equal(horaMinuto(new Date(2026, 11, 15, 21, 30).getTime()), "21:30");
});

test("página Avisos mostra um único Horário de silêncio com âncora avisos.quiet e desligar limpa a faixa superior", async () => {
  let quietNow = true;
  estado = { ...PARADO, horarioInicioMin: 22 * 60, horarioFimMin: 7 * 60 };
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    enviados.push([cmd, args]);
    if (cmd === "proativo_view") return { ...VISTA, isQuiet: quietNow };
    if (cmd === "proativo_silencio_estado") return estado;
    if (cmd === "proativo_silencio_definir") {
      estado = { ...estado, ...efeito(args.pedido) };
      if (args.pedido.modo === "horario") {
        quietNow = args.pedido.inicioMin !== null;
      }
      return estado;
    }
    return undefined;
  };
  const page = await abrir();
  const titulosSilencio = [...page.find("h2"), ...page.find("h3")].filter(
    (el) => el.textContent === "Horário de silêncio",
  );
  assert.equal(
    titulosSilencio.length,
    1,
    "apenas uma seção Horário de silêncio na página Avisos",
  );
  assert.equal(
    page.find("select").length,
    0,
    "nenhum dropdown legado de horário de silêncio",
  );
  const quietAnchor = page.querySelector('[data-anchor="avisos.quiet"]');
  assert.ok(quietAnchor, "âncora avisos.quiet presente no bloco unificado");
  assert.match(
    quietAnchor.textContent,
    /Horário de silêncio das 22:00 às 07:00\./,
  );
  const strip = page.querySelector('[data-kind="silence-strip"]');
  assert.ok(strip, "faixa superior de silêncio presente");
  assert.match(
    strip.textContent,
    /Horário de silêncio das 22:00 às 07:00\./,
    "faixa superior visível enquanto o horário está ativo",
  );

  botao(page, "Desligar horário de silêncio").fire("click");
  await flush();
  assert.doesNotMatch(
    strip.textContent,
    /Horário de silêncio das 22:00 às 07:00\./,
    "desligar o horário limpa a faixa superior",
  );
});

test("hub.css define regras de layout para os wrappers internos de silêncio em Avisos", () => {
  const css = readFileSync(
    new URL("../src/hub/hub.css", import.meta.url),
    "utf8",
  );
  assert.match(
    css,
    /\.av-silence-strip-actions\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap;[^}]*align-items:\s*center;[^}]*gap:\s*8px;/s,
  );
  assert.match(
    css,
    /\.av-secondary-body\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*12px;[^}]*margin-top:\s*12px;/s,
  );
  assert.match(
    css,
    /\.av-schedule-block\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*8px;/s,
  );
});
