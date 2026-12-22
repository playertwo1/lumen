// Prévia das decisões na página Avisos do Hub (AP05.1): "Como os avisos chegariam agora". Quem
// decide é o Rust (proativo/silencio.rs, com relógio falso); aqui se confere que a tela desenha os
// quatro exemplos marcados como exemplos, que recalcula quando o silêncio muda (pelo evento e pela
// própria tela), que um erro não deixa a lista antiga e que abrir a página não grava nada.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { flush, makeCtxFor } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals } from "./tauri.mjs";

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { avisosPage } = await import("../src/hub/pages/avisos.ts");
const { horaMinuto, lerPrevia, rotuloExemplo, textoAcao } = await import(
  "../src/core/avisos.ts"
);
const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");

const makeCtx = makeCtxFor(root);
const MINUTO = 60_000;
/** O invoke padrão do harness: registra os ouvintes de evento e as chamadas. */
const base = internals.invoke;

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
  retidos: 0,
};

/** Os cinco exemplos, como o Rust os devolve em uso normal (todos entregues agora, sem explicação). */
const NORMAL = {
  exemplos: [
    {
      id: "mensagem",
      acao: "entregarAgora",
      ate: null,
      canais: ["ilha", "toast"],
      motivo: "prioridade alta em uso normal",
      impedido: null,
      mudou: null,
      retorno: null,
    },
    {
      id: "tarefa",
      acao: "entregarAgora",
      ate: null,
      canais: ["ilha"],
      motivo: "prioridade média em uso normal",
      impedido: null,
      mudou: null,
      retorno: null,
    },
    {
      id: "compromisso",
      acao: "entregarAgora",
      ate: null,
      canais: ["ilha", "som", "toast"],
      motivo: "prioridade alta em uso normal",
      impedido: null,
      mudou: null,
      retorno: null,
    },
    {
      id: "vencimento",
      acao: "entregarAgora",
      ate: null,
      canais: ["ilha"],
      motivo: "prioridade média em uso normal",
      impedido: null,
      mudou: null,
      retorno: null,
    },
    {
      id: "resumo",
      acao: "entregarAgora",
      ate: null,
      canais: ["resumo"],
      motivo: "prioridade informativa em uso normal",
      impedido: null,
      mudou: null,
      retorno: null,
    },
  ],
  versaoRegra: 1,
};

/** Os mesmos cinco exemplos com uma concentração que termina às `ateMs`. */
function concentrada(ateMs) {
  return {
    exemplos: NORMAL.exemplos.map((e) => ({
      ...e,
      acao: "segurarAte",
      ate: horaMinuto(ateMs),
      canais: [],
      motivo: "concentração absoluta ativa",
      impedido: "não abre a ilha agora",
      mudou: `sem silêncio sairia agora por ${e.canais.join(", ")}; agora fica retido até ${horaMinuto(ateMs)}`,
      retorno:
        "Ao voltar da suspensão do Windows depois do fim, sai uma vez, só o que ainda vale.",
    })),
    versaoRegra: 2,
  };
}

let enviados = [];
let estado = PARADO;
let previa = NORMAL;
let previaErro = null;
/** O que o Rust responde a `proativo_silencio_definir`: o estado novo, sempre do modo pedido. */
function efeito(pedido) {
  if (pedido.modo === "concentracao")
    return { concentracaoAteMs: pedido.ateMs };
  if (pedido.modo === "privado") return { privado: pedido.ligado };
  return { pausaGlobal: pedido.ligada };
}

function app() {
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return base(cmd, args);
    enviados.push([cmd, args]);
    if (cmd === "proativo_view") return VISTA;
    if (cmd === "proativo_silencio_estado") return estado;
    if (cmd === "proativo_previa") {
      if (previaErro) throw previaErro;
      return previa;
    }
    if (cmd === "proativo_silencio_definir") {
      estado = { ...estado, ...efeito(args.pedido) };
      return estado;
    }
    return undefined;
  };
}

function chamadas(cmd) {
  return enviados.filter(([nome]) => nome === cmd);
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
  previa = NORMAL;
  previaErro = null;
  app();
});

test("a prévia mostra os cinco exemplos marcados como exemplos, e abrir só lê", async () => {
  const page = await abrir();
  const texto = page.textContent;
  assert.match(texto, /Como os avisos chegariam agora/);
  assert.match(
    texto,
    /Prévia com exemplos inventados\. Nada é enviado, gravado nem alterado\./,
  );
  for (const rotulo of [
    "Mensagem esperando resposta",
    "Tarefa vencendo",
    "Compromisso começando",
    "Aviso que vence durante o silêncio",
    "Resumo do dia",
  ])
    assert.ok(texto.includes(rotulo), `${rotulo} na tela`);
  assert.equal(texto.split("Exemplo").length - 1, 5, "cada linha marcada");
  assert.ok(texto.includes("Entregar agora"));
  assert.ok(texto.includes("Canais: ilha, som, toast"));
  assert.equal(chamadas("proativo_previa").length, 1, "uma leitura ao abrir");
  assert.deepEqual(
    chamadas("proativo_silencio_definir"),
    [],
    "abrir não muda o silêncio",
  );
});

test("a prévia recalcula quando o silêncio muda pelo evento, sem recarregar a página", async () => {
  const page = await abrir();
  assert.ok(page.textContent.includes("Entregar agora"));

  const ate = Date.now() + 60 * MINUTO;
  previa = concentrada(ate);
  estado = { ...PARADO, concentracaoAteMs: ate };
  emit("proativo-silencio-changed", null);
  await flush();

  const texto = page.textContent;
  assert.ok(
    texto.includes(`Segurar até ${horaMinuto(ate)}`),
    "a retenção aparece com o horário",
  );
  assert.ok(!texto.includes("Entregar agora"), "a decisão antiga sai");
  assert.equal(chamadas("proativo_previa").length, 2);
});

test("um modo mudado na própria tela recalcula a prévia", async () => {
  const page = await abrir();
  const ate = Date.now() + 30 * MINUTO;
  previa = concentrada(ate);
  botao(page, "30 min").fire("click");
  await flush();
  assert.ok(page.textContent.includes(`Segurar até ${horaMinuto(ate)}`));
  assert.ok(chamadas("proativo_previa").length >= 2, "pediu de novo");
});

test("a prévia mostra o que foi impedido, o que mudou e o retorno do Windows quando segura", async () => {
  const ate = Date.now() + 60 * MINUTO;
  previa = concentrada(ate);
  estado = { ...PARADO, concentracaoAteMs: ate };
  const page = await abrir();
  const texto = page.textContent;
  assert.ok(texto.includes("O que foi impedido: não abre a ilha agora"));
  assert.ok(
    texto.includes(
      `O que mudou: sem silêncio sairia agora por ilha, toast; agora fica retido até ${horaMinuto(ate)}`,
    ),
  );
  assert.ok(
    texto.includes(
      "Retorno do Windows: Ao voltar da suspensão do Windows depois do fim",
    ),
  );
});

test("a prévia sem silêncio não mostra as linhas de explicação", async () => {
  const page = await abrir();
  const texto = page.textContent;
  assert.ok(!texto.includes("O que foi impedido"));
  assert.ok(!texto.includes("O que mudou"));
  assert.ok(!texto.includes("Retorno do Windows"));
});

test("erro da prévia mostra a mensagem e não deixa a lista antiga", async () => {
  const page = await abrir();
  assert.ok(page.textContent.includes("Mensagem esperando resposta"));

  previaErro = "prévia indisponível agora";
  emit("proativo-silencio-changed", null);
  await flush();

  assert.match(page.textContent, /prévia indisponível agora/);
  assert.ok(
    !page.textContent.includes("Mensagem esperando resposta"),
    "a lista antiga não fica",
  );
});

test("lerPrevia descarta linha com id ou ação desconhecida e aceita o resto", () => {
  const p = lerPrevia({
    exemplos: [
      {
        id: "mensagem",
        acao: "entregarAgora",
        canais: ["ilha", 3],
        motivo: "x",
      },
      { id: "outro", acao: "entregarAgora" },
      { id: "tarefa", acao: "apagar" },
      { id: "resumo", acao: "segurarAte", ate: "07:00", motivo: 5 },
    ],
    versaoRegra: "x",
  });
  assert.deepEqual(
    p.linhas.map((l) => l.id),
    ["mensagem", "resumo"],
  );
  assert.deepEqual(p.linhas[0].canais, ["ilha"]);
  assert.equal(p.linhas[1].ate, "07:00");
  assert.equal(p.linhas[1].motivo, "");
  // Explicações ausentes ou de tipo errado viram nulo, nunca texto estranho.
  assert.equal(p.linhas[0].impedido, null);
  assert.equal(p.linhas[0].mudou, null);
  assert.equal(p.linhas[0].retorno, null);
  assert.equal(p.versaoRegra, 0);
  assert.deepEqual(lerPrevia(undefined), { linhas: [], versaoRegra: 0 });
});

test("lerPrevia lê as explicações quando o Rust as manda", () => {
  const p = lerPrevia({
    exemplos: [
      {
        id: "vencimento",
        acao: "segurarAte",
        ate: "07:00",
        canais: [],
        motivo: "horário de silêncio",
        impedido: "não abre a ilha agora",
        mudou:
          "sem silêncio sairia agora por ilha; agora fica retido até 07:00",
        retorno:
          "Vence às 23:20, antes do fim do silêncio: quando ele acabar, já não sai.",
      },
    ],
    versaoRegra: 4,
  });
  const [linha] = p.linhas;
  assert.equal(linha.id, "vencimento");
  assert.equal(linha.impedido, "não abre a ilha agora");
  assert.match(linha.mudou, /agora fica retido até 07:00/);
  assert.match(linha.retorno, /já não sai/);
});

test("rótulos e ações saem em pt-BR", () => {
  assert.equal(rotuloExemplo("compromisso"), "Compromisso começando");
  assert.equal(
    textoAcao({
      id: "tarefa",
      acao: "segurarAte",
      ate: "07:00",
      canais: [],
      motivo: "",
    }),
    "Segurar até 07:00",
  );
  assert.equal(
    textoAcao({
      id: "resumo",
      acao: "descartar",
      ate: null,
      canais: [],
      motivo: "",
    }),
    "Descartar",
  );
});

test("hub.css zera marcadores de listas .av-list e mantém marcadores dentro da caixa em .av-context", async () => {
  const page = await abrir();
  const previaUl = page
    .find("ul")
    .find((el) => el.classList.contains("av-list"));
  assert.ok(previaUl, "a prévia usa <ul class='av-list'>");

  const css = readFileSync(
    new URL("../src/hub/hub.css", import.meta.url),
    "utf8",
  );
  assert.match(
    css,
    /ul\.av-list,\s*ol\.av-list\s*\{[^}]*list-style:\s*none;[^}]*padding:\s*0;[^}]*margin-top:\s*0;[^}]*\}/,
    "ul.av-list e ol.av-list removem marcadores, padding e margin-top",
  );
  const contextMatch = css.match(
    /ol\.av-context,\s*ul\.av-context\s*\{([^}]*)\}/,
  );
  assert.ok(contextMatch, "ol.av-context e ul.av-context têm regra própria");
  assert.match(contextMatch[1], /margin:\s*0;/);
  assert.match(contextMatch[1], /padding-inline-start:\s*28px;/);
  assert.doesNotMatch(contextMatch[1], /list-style-position:\s*inside/);
});
