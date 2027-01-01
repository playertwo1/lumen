// AP01.2 · "Abrir a fonte" pela pauta de hoje no Meu dia. Dados sintéticos, relógio fixo:
// - core: acaoDaPauta leva tarefa ao Hub, compromisso à agenda e conversa à aba Conversas, e a origem
//   ambígua só abre a conversa (sem criar compromisso); fonte sem tela ou sem alvo não tem ação;
// - painel/aba-dia: uma linha por item com "Abrir" e dica; "Sem leitura" para fonte que não respondeu;
// - painel: cada "Abrir" manda o comando certo, e a origem ambígua não manda nenhum comando de tarefa.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, internals, resetCalls } from "./tauri.mjs";
import { paneError, paneLoading, paneReady } from "../src/core/async-pane.ts";

beforeEach(resetCalls);

installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
window.addEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const core = await import("../src/core/aba-dia.ts");
const { diaTab } = await import("../src/painel/aba-dia.ts");
const { buildPainel } = await import("../src/painel/painel.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");

const originalInvoke = internals.invoke;

const AGORA = new Date(2026, 11, 15, 9, 0).getTime();
const HORA = 3_600_000;

/** Itens da pauta como o Rust os manda (`vigia_pauta_do_dia`), com ids sintéticos. */
const item = (over = {}) => ({
  id: "tarefa:t-1",
  fonte: "tarefa",
  papel: "prazo",
  titulo: "Enviar orçamento sintético",
  venceMs: AGORA + HORA,
  ambigua: false,
  alvo: "t-1",
  ...over,
});

const ITENS = {
  tarefa: item(),
  agenda: item({
    id: "agenda:ev-9",
    fonte: "agenda",
    papel: "compromisso",
    titulo: "Revisão sintética",
    venceMs: AGORA + 2 * HORA,
    alvo: "ev-9",
  }),
  ambigua: item({
    id: "conversa:cartao01",
    fonte: "conversa",
    papel: "devo_responder",
    titulo: "Conversa, origem a confirmar",
    venceMs: null,
    ambigua: true,
    alvo: "cartao01",
  }),
  conversa: item({
    id: "conversa:cartao02",
    fonte: "conversa",
    papel: "aguardo_resposta",
    titulo: "Conversa",
    venceMs: null,
    alvo: "cartao02",
  }),
};

const pautaView = {
  itens: [ITENS.tarefa, ITENS.agenda, ITENS.ambigua, ITENS.conversa],
  indisponiveis: ["email"],
};

// ── core ──

test("acaoDaPauta: cada fonte leva à sua tela, e a origem ambígua só abre a conversa", () => {
  assert.deepEqual(core.acaoDaPauta(ITENS.tarefa), {
    area: "tarefa",
    taskId: "t-1",
  });
  assert.deepEqual(core.acaoDaPauta(ITENS.agenda), { area: "agenda" });
  assert.deepEqual(core.acaoDaPauta(ITENS.conversa), {
    area: "conversa",
    cartaoId: "cartao02",
    ambigua: false,
  });
  // Ambígua: a mesma conversa, marcada; nada de tarefa, compromisso ou prazo.
  assert.deepEqual(core.acaoDaPauta(ITENS.ambigua), {
    area: "conversa",
    cartaoId: "cartao01",
    ambigua: true,
  });
});

test("acaoDaPauta: e-mail e Orbit ainda não têm tela, e item sem alvo não tem ação", () => {
  assert.equal(
    core.acaoDaPauta(item({ id: "email:x", fonte: "email", alvo: "x" })),
    null,
  );
  assert.equal(
    core.acaoDaPauta(item({ id: "orbit:y", fonte: "orbit", alvo: "y" })),
    null,
  );
  assert.equal(core.acaoDaPauta(item({ alvo: "  " })), null);
  assert.deepEqual(
    core.acaoDaPauta(
      item({
        id: "nota:n-hash",
        fonte: "nota",
        papel: "prazo",
        titulo: "Revisar nota sintética",
        alvo: "n-hash",
      }),
    ),
    { area: "nota" },
  );
  assert.equal(
    core.acaoDaPauta(
      item({
        id: "nota:vazio",
        fonte: "nota",
        papel: "prazo",
        alvo: "   ",
      }),
    ),
    null,
  );
});

// ── aba Meu dia (desenho) ──

function diaOpts(pauta, over = {}) {
  return {
    now: AGORA,
    agenda: { destaque: null, lista: [] },
    agendaState: "ligada",
    permissaoCard: null,
    precisa: [],
    agentes: [],
    openPrecisa: () => {},
    openAgente: () => {},
    pauta,
    ...over,
  };
}

const pautaPane = (el) => el.find(".pn-dia-pauta")[0];
const linhaDe = (el, titulo) =>
  pautaPane(el)
    .find(".pn-dia-row")
    .find((r) => r.find(".pn-row-title")[0]?.textContent === titulo);

test("Pauta de hoje: uma linha por item, com 'Abrir' e dica só onde há fonte", () => {
  setLanguage("pt-BR");
  const abertos = [];
  const el = diaTab(
    diaOpts(
      paneReady({
        itens: [
          ...pautaView.itens,
          item({
            id: "email:x",
            fonte: "email",
            titulo: "Sem tela",
            alvo: "x",
          }),
        ],
        indisponiveis: ["email", "agenda"],
      }),
      { openPauta: (it) => abertos.push(it.id) },
    ),
  );
  const pane = pautaPane(el);
  assert.ok(pane, "o bloco da pauta aparece");
  const textos = pane.find(".pn-small").map((n) => n.textContent);
  assert.deepEqual(textos, ["Sem leitura: E-mails", "Sem leitura: Agenda"]);

  const tarefa = linhaDe(el, "Enviar orçamento sintético");
  const abrirTarefa = tarefa.find("button");
  assert.equal(abrirTarefa.length, 1);
  assert.equal(abrirTarefa[0].textContent.trim(), "Abrir");
  assert.equal(abrirTarefa[0].title, "Abre a tarefa em Tarefas");
  assert.ok(
    abrirTarefa[0]
      .getAttribute("aria-label")
      ?.includes("Enviar orçamento sintético"),
    "o nome do botão diz qual item abre",
  );

  const ambigua = linhaDe(el, "Conversa, origem a confirmar");
  assert.equal(
    ambigua.find("button")[0].title,
    "Origem a confirmar: abre a conversa sem criar compromisso",
  );

  // Sem tela (e-mail): a linha existe, sem botão.
  assert.equal(linhaDe(el, "Sem tela").find("button").length, 0);

  // Cada botão entrega o item certo ao clicar.
  for (const titulo of [
    "Enviar orçamento sintético",
    "Revisão sintética",
    "Conversa, origem a confirmar",
    "Conversa",
  ]) {
    linhaDe(el, titulo).find("button")[0].fire("click");
  }
  assert.deepEqual(abertos, [
    "tarefa:t-1",
    "agenda:ev-9",
    "conversa:cartao01",
    "conversa:cartao02",
  ]);
});

test("Pauta de hoje: vazia com as fontes lidas diz 'Nada pendente hoje.'; carregando e com erro têm estado próprio", () => {
  setLanguage("pt-BR");
  const vazia = diaTab(diaOpts(paneReady({ itens: [], indisponiveis: [] })));
  assert.equal(
    pautaPane(vazia).find(".pn-empty").at(-1).textContent,
    "Nada pendente hoje.",
  );

  const carregando = diaTab(diaOpts(paneLoading()));
  assert.equal(
    pautaPane(carregando).find(".pn-empty")[0].textContent,
    "Carregando…",
  );

  let tentou = 0;
  const falhou = diaTab(
    diaOpts(paneError("Sem acesso às tarefas."), {
      retryPauta: () => (tentou += 1),
    }),
  );
  const erro = pautaPane(falhou);
  assert.ok(erro.textContent.includes("Sem acesso às tarefas."));
  erro.find("button")[0].fire("click");
  assert.equal(tentou, 1, "tentar de novo relê a pauta");
});

test("Sem pauta no painel, o bloco não aparece (o Meu dia continua como era)", () => {
  setLanguage("pt-BR");
  const el = diaTab(diaOpts(undefined));
  assert.equal(el.find(".pn-dia-pauta").length, 0);
});

// ── painel: cada "Abrir" manda o comando certo ──

const mounted = [];
function mountPainel() {
  const painel = buildPainel({
    closePainel() {},
    decide() {},
    showCardFor() {},
    openChat() {},
  });
  mounted.push(painel);
  return { painel, page: painel.el };
}

function cleanupPainel(t) {
  t.after(() => {
    for (const p of mounted.splice(0)) p.setShown(false);
    internals.invoke = originalInvoke;
    setLanguage("en");
  });
}

test("buildPainel omite .pn-dia-pauta na aba Meu dia", async (t) => {
  cleanupPainel(t);
  setLanguage("pt-BR");
  internals.invoke = async (cmd, args) => {
    if (cmd === "painel_board") {
      return { available: true, brain: "ok", cards: [] };
    }
    return originalInvoke(cmd, args);
  };
  const { painel, page } = mountPainel();
  painel.setShown(true);
  await flush();
  assert.equal(
    page.find(".pn-dia-pauta").length,
    0,
    "buildPainel não deve renderizar o cartão .pn-dia-pauta na aba Meu dia",
  );
  assert.equal(
    page.querySelectorAll("[data-pauta-cobrar]").length,
    0,
    "nenhum botão de cobrança da pauta deve existir no painel",
  );
  assert.equal(
    calls.some(([cmd]) => cmd === "vigia_pauta_do_dia"),
    false,
    "buildPainel não deve invocar vigia_pauta_do_dia",
  );
});

test("acaoDaPauta retorna null para email e promessa, e cobrarDaPauta foi removida", () => {
  const emailAguardo = item({
    id: "email:em-0123456789abcdef",
    fonte: "email",
    papel: "aguardo_resposta",
    titulo: "Ana Sintética · Proposta revisada (há 4 dias)",
    venceMs: null,
    alvo: "em-0123456789abcdef",
  });
  const promessaItem = item({
    id: "promessa:prom-1",
    fonte: "promessa",
    papel: "promessa",
    titulo: "Ana Sintética · prazo 2026-12-15",
    venceMs: null,
    alvo: "prom-1",
  });
  assert.equal(core.acaoDaPauta(emailAguardo), null);
  assert.equal(core.acaoDaPauta(promessaItem), null);
  assert.equal("cobrarDaPauta" in core, false);
});

test("Pauta de hoje: pautaRow não renderiza botões 'Cobrar' / 'Follow up' nem ações para email ou promessa", () => {
  setLanguage("pt-BR");
  const emailAguardo = item({
    id: "email:em-0123456789abcdef",
    fonte: "email",
    papel: "aguardo_resposta",
    titulo: "Ana Sintética · Proposta revisada (há 4 dias)",
    venceMs: null,
    alvo: "em-0123456789abcdef",
  });
  const promessaItem = item({
    id: "promessa:prom-1",
    fonte: "promessa",
    papel: "promessa",
    titulo: "Ana Sintética · prazo 2026-12-15",
    venceMs: null,
    alvo: "prom-1",
  });
  const el = diaTab(
    diaOpts(
      paneReady({
        itens: [ITENS.conversa, emailAguardo, promessaItem],
        indisponiveis: [],
      }),
    ),
  );

  assert.equal(el.querySelectorAll("[data-pauta-cobrar]").length, 0);

  const linhaWa = linhaDe(el, "Conversa");
  const btnsWa = linhaWa.find("button");
  assert.equal(btnsWa.length, 1, "WhatsApp aguardando tem apenas Abrir");
  assert.equal(btnsWa[0].textContent.trim(), "Abrir");

  const linhaEmail = linhaDe(
    el,
    "Ana Sintética · Proposta revisada (há 4 dias)",
  );
  assert.equal(linhaEmail.find("button").length, 0, "e-mail não tem botão");

  const linhaPromessa = linhaDe(el, "Ana Sintética · prazo 2026-12-15");
  assert.equal(
    linhaPromessa.find("button").length,
    0,
    "promessa não tem botão",
  );
});

const here = dirname(fileURLToPath(import.meta.url));
const PAINEL_CSS = readFileSync(join(here, "../src/painel/painel.css"), "utf8");

test("painel.css aplica altura intrínseca e respiro compacto em .pn-dia-pauta e remove rolagem aninhada em .pn-dia-pauta-list", () => {
  const paneRule = PAINEL_CSS.match(
    /(?:^|\n)[^}]*\.pn-dia\s+\.pn-col\s*>\s*\.pn-dia-pauta\s*(?:,[^}]*)?\{([^}]*)\}/,
  );
  assert.ok(
    paneRule,
    "deve existir regra de override para .pn-dia .pn-col > .pn-dia-pauta",
  );
  assert.match(paneRule[1], /flex\s*:\s*0\s+0\s+auto/);
  assert.match(paneRule[1], /padding\s*:\s*16px\s+20px/);
  assert.match(paneRule[1], /gap\s*:\s*10px/);

  const listRule = PAINEL_CSS.match(
    /(?:^|\n)[^}]*\.pn-dia\s+\.pn-col\s*>\s*\.pn-dia-pauta\s+\.pn-dia-pauta-list\s*(?:,[^}]*)?\{([^}]*)\}/,
  );
  assert.ok(
    listRule,
    "deve existir regra de override para .pn-dia .pn-col > .pn-dia-pauta .pn-dia-pauta-list",
  );
  assert.match(listRule[1], /overflow-y\s*:\s*visible/);
  assert.match(listRule[1], /gap\s*:\s*6px/);
});

test("painel.css reserva folga suficiente para o personagem no topo e limita .pn-center", () => {
  const centerBlock =
    PAINEL_CSS.match(/(?:^|\n)\.pn-center\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(
    centerBlock,
    /min-width\s*:\s*0\s*;/,
    ".pn-center precisa de min-width: 0 para truncar .pn-today-title dentro da coluna central",
  );

  const narrowMediaIdx = PAINEL_CSS.indexOf(
    "@media (max-width: 1500px), (max-height: 820px)",
  );
  assert.ok(narrowMediaIdx > 0, "media query estreita deve existir");
  const narrowMediaBlock = PAINEL_CSS.slice(
    narrowMediaIdx,
    narrowMediaIdx + 500,
  );
  assert.match(
    narrowMediaBlock,
    /\.pn-top\s*\{[^}]*grid-template-columns\s*:\s*118px\s+minmax\(0,\s*1fr\)\s+264px\s*;/s,
    ".pn-top na media query estreita deve reservar 118px na coluna 1 (136px com padding)",
  );

  const idx820 = PAINEL_CSS.indexOf("@container pn (max-width: 820px)");
  const idx680 = PAINEL_CSS.indexOf("@container pn (max-width: 680px)");
  const idx600 = PAINEL_CSS.indexOf("@container pn (max-width: 600px)");
  assert.ok(idx820 > 0 && idx680 > idx820 && idx600 > idx680);

  assert.match(
    PAINEL_CSS.slice(idx820, idx680),
    /\.pn-top\s*\{[^}]*grid-template-columns\s*:\s*116px\s+minmax\(0,\s*1fr\)\s+244px\s*;/s,
    ".pn-top em @container max-width 820px deve reservar 116px na coluna 1",
  );
  assert.match(
    PAINEL_CSS.slice(idx680, idx600),
    /\.pn-top\s*\{[^}]*grid-template-columns\s*:\s*116px\s+minmax\(0,\s*1fr\)\s*;/s,
    ".pn-top em @container max-width 680px deve reservar 116px na coluna 1",
  );
});

test("agendaHoje e analisarAgendaDia detectam conflito, bloco seguido (<5 min), sobrecarga e ignoram dia inteiro", () => {
  const at = (h, m = 0) => new Date(2026, 11, 15, h, m).getTime();
  const ev = (id, title, startMs, endMs, allDay = false) => ({
    id,
    source: "google",
    title,
    startMs,
    endMs,
    allDay,
    tz: null,
  });
  const events = [
    ev("1", "Reunião A", at(9, 0), at(10, 0)),
    ev("2", "Reunião B", at(9, 30), at(10, 30)),
    // 4 min de folga -> colado; 5 min (12:35) -> não colado.
    ev("3", "Bloco C", at(10, 34), at(12, 30)),
    ev("4", "Depois", at(12, 35), at(13, 0)),
    ev("all", "Feriado", at(0, 0), at(23, 59), true),
  ];

  const comCarga = core.agendaHoje(events, at(8, 30), 4);
  assert.equal(comCarga.conflitos.length, 1);
  assert.equal(comCarga.blocosColados.length, 1);
  assert.equal(comCarga.minutosReuniao, 231);
  assert.equal(comCarga.sobrecarregado, true);
  assert.ok(comCarga.avisos.some((a) => a.includes("Conflito de horário")));
  assert.ok(comCarga.avisos.some((a) => a.includes("bloco seguido sem pausa")));
  assert.ok(comCarga.avisos.some((a) => a.includes("Dia pesado:")));

  // Sem tarefas (null), não julga sobrecarga.
  const semTarefas = core.agendaHoje(events, at(8, 30), null);
  assert.equal(semTarefas.sobrecarregado, false);
  assert.ok(!semTarefas.avisos.some((a) => a.includes("Dia pesado:")));
});

test("Meu dia exibe avisos de conflito/sobrecarga e contagem de itens omitidos na pauta", (t) => {
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const el = diaTab(
    diaOpts(
      paneReady({
        itens: [ITENS.tarefa, ITENS.conversa],
        indisponiveis: [],
        omitidosComPrazo: 4,
        avisos: [
          "Conflito de horário às 10:30–11:00: Alinhamento e Revisão.",
          "Dia pesado: 4h em reuniões e 5 tarefas hoje.",
        ],
      }),
    ),
  );
  const avisos = el.querySelectorAll("[data-pauta-aviso]");
  assert.equal(avisos.length, 2);
  assert.match(avisos[0].textContent, /Conflito de horário às 10:30–11:00/);
  const omitidos = el.querySelector("[data-pauta-omitidos]");
  assert.ok(omitidos);
  assert.equal(omitidos.textContent, "Mais 4 itens com horário hoje.");
});

test("Pauta de hoje: trocar o idioma atualiza rótulos de fonte, dicas, botões e contador de omitidos via t()", (t) => {
  t.after(() => setLanguage("en"));
  const notaItem = item({
    id: "nota:n-1",
    fonte: "nota",
    papel: "prazo",
    titulo: "Nota sintética",
    venceMs: null,
    alvo: "n-1",
  });
  const promessaItem = item({
    id: "promessa:p-1",
    fonte: "promessa",
    papel: "promessa",
    titulo: "Promessa sintética",
    venceMs: null,
    alvo: "p-1",
  });
  const emailAguardo = item({
    id: "email:em-1",
    fonte: "email",
    papel: "aguardo_resposta",
    titulo: "E-mail sintético",
    venceMs: null,
    alvo: "em-1",
  });
  const makeView = (omitidosComPrazo) =>
    paneReady({
      itens: [notaItem, promessaItem, ITENS.conversa, emailAguardo],
      indisponiveis: ["nota", "orbit", "promessa"],
      omitidosComPrazo,
    });

  setLanguage("pt-BR");
  const ptEl = diaTab(diaOpts(makeView(1)));
  const ptSmall = pautaPane(ptEl)
    .find(".pn-small")
    .map((n) => n.textContent);
  assert.deepEqual(ptSmall, [
    "Sem leitura: Anotador",
    "Sem leitura: Orbit",
    "Sem leitura: Promessas",
    "Mais 1 item com horário hoje.",
  ]);
  assert.equal(
    linhaDe(ptEl, "Nota sintética").find("button")[0].title,
    "Abre o Anotador",
  );
  assert.equal(linhaDe(ptEl, "Promessa sintética").find("button").length, 0);
  assert.equal(linhaDe(ptEl, "Conversa").find("button").length, 1);
  assert.equal(
    linhaDe(ptEl, "Conversa").find("button")[0].textContent.trim(),
    "Abrir",
  );
  assert.equal(
    linhaDe(ptEl, "Conversa").find("button")[0].title,
    "Abre a conversa na aba Conversas",
  );
  assert.equal(linhaDe(ptEl, "E-mail sintético").find("button").length, 0);

  setLanguage("en");
  const enEl = diaTab(diaOpts(makeView(3)));
  const enSmall = pautaPane(enEl)
    .find(".pn-small")
    .map((n) => n.textContent);
  assert.deepEqual(enSmall, [
    "No reading: Notes",
    "No reading: Orbit",
    "No reading: Promises",
    "3 more scheduled items today.",
  ]);
  assert.equal(
    linhaDe(enEl, "Nota sintética").find("button")[0].title,
    "Opens Notes",
  );
  assert.equal(linhaDe(enEl, "Promessa sintética").find("button").length, 0);
  assert.equal(linhaDe(enEl, "Conversa").find("button").length, 1);
  assert.equal(
    linhaDe(enEl, "Conversa").find("button")[0].textContent.trim(),
    "Open",
  );
  assert.equal(
    linhaDe(enEl, "Conversa").find("button")[0].title,
    "Opens the conversation in Conversations",
  );
  assert.equal(linhaDe(enEl, "E-mail sintético").find("button").length, 0);

  const enOne = diaTab(diaOpts(makeView(1)));
  assert.equal(
    enOne.querySelector("[data-pauta-omitidos]").textContent,
    "1 more scheduled item today.",
  );
});
