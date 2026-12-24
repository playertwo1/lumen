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
import { calls, internals, resetCalls, sent } from "./tauri.mjs";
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
function mount() {
  const painel = buildPainel({
    closePainel() {},
    decide() {},
    showCardFor() {},
    openChat() {},
  });
  mounted.push(painel);
  return { painel, page: painel.el };
}

function fakeRustComPauta(view) {
  const original = originalInvoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "vigia_pauta_do_dia") {
      calls.push([cmd, args]);
      return view;
    }
    if (cmd === "painel_board") {
      return { available: true, brain: "ok", cards: [] };
    }
    return original(cmd, args);
  };
}

function cleanup(t) {
  t.after(() => {
    for (const p of mounted.splice(0)) p.setShown(false);
    internals.invoke = originalInvoke;
    setLanguage("en");
  });
}

async function abrirNoPainel(page, painel, titulo) {
  const linha = linhaDe(page, titulo);
  assert.ok(linha, `linha "${titulo}" na pauta`);
  linha.find("button")[0].fire("click");
  await flush();
  return painel;
}

test("Meu dia no painel: 'Abrir' de tarefa vai ao Hub em Tarefas e de compromisso à agenda", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  fakeRustComPauta(pautaView);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("dia");
  await flush();
  assert.ok(pautaPane(page), "a pauta aparece no Meu dia");

  await abrirNoPainel(page, painel, "Enviar orçamento sintético");
  assert.deepEqual(sent("tasks_open_page"), [{ taskId: "t-1" }]);

  await abrirNoPainel(page, painel, "Revisão sintética");
  assert.deepEqual(sent("open_settings_window"), [{ page: "agenda" }]);
});

test("Meu dia no painel: a origem ambígua abre a conversa na aba Conversas e não cria compromisso", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  fakeRustComPauta(pautaView);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("dia");
  await flush();

  await abrirNoPainel(page, painel, "Conversa, origem a confirmar");
  assert.equal(painel.area(), "whatsapp", "leva à aba Conversas");
  assert.equal(
    calls.filter(([cmd]) => cmd.startsWith("tasks_") && cmd !== "tasks_state")
      .length,
    0,
    "nenhum comando de tarefa: nada de compromisso criado",
  );
  assert.deepEqual(sent("open_settings_window"), []);
});

test("Meu dia no painel: 'Abrir' de conversa com origem definida também abre a aba Conversas", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  fakeRustComPauta(pautaView);
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("dia");
  await flush();

  await abrirNoPainel(page, painel, "Conversa");
  assert.equal(painel.area(), "whatsapp");
});

test("acaoDaPauta e cobrarDaPauta: roteiam aguardo_resposta de e-mail pessoal e conversa", () => {
  const emailAguardo = item({
    id: "email:em-0123456789abcdef",
    fonte: "email",
    papel: "aguardo_resposta",
    titulo: "Ana Sintética · Proposta revisada (há 4 dias)",
    venceMs: null,
    alvo: "em-0123456789abcdef",
  });
  assert.deepEqual(core.acaoDaPauta(emailAguardo), {
    area: "email",
    emailId: "em-0123456789abcdef",
  });
  assert.deepEqual(core.cobrarDaPauta(emailAguardo), {
    fonte: "email",
    emailId: "em-0123456789abcdef",
  });
  assert.deepEqual(core.cobrarDaPauta(ITENS.conversa), {
    fonte: "conversa",
    cartaoId: "cartao02",
  });
  assert.equal(core.cobrarDaPauta(ITENS.ambigua), null);
  assert.equal(core.cobrarDaPauta(ITENS.tarefa), null);
  assert.equal(core.cobrarDaPauta(ITENS.agenda), null);
  assert.equal(
    core.cobrarDaPauta(
      item({
        id: "email:vazio",
        fonte: "email",
        papel: "aguardo_resposta",
        alvo: "   ",
      }),
    ),
    null,
  );
  const promessaItem = item({
    id: "promessa:prom-1",
    fonte: "promessa",
    papel: "promessa",
    titulo: "Ana Sintética · prazo 2026-12-15",
    venceMs: null,
    alvo: "prom-1",
  });
  assert.deepEqual(core.acaoDaPauta(promessaItem), {
    area: "promessa",
    promessaId: "prom-1",
  });
  assert.equal(core.cobrarDaPauta(promessaItem), null);
});

test("Pauta de hoje: linhas aguardo_resposta mostram botão 'Cobrar' em pt-BR para WhatsApp e e-mail", () => {
  setLanguage("pt-BR");
  const cobrados = [];
  const emailAguardo = item({
    id: "email:em-0123456789abcdef",
    fonte: "email",
    papel: "aguardo_resposta",
    titulo: "Ana Sintética · Proposta revisada (há 4 dias)",
    venceMs: null,
    alvo: "em-0123456789abcdef",
  });
  const el = diaTab(
    diaOpts(
      paneReady({
        itens: [ITENS.conversa, emailAguardo],
        indisponiveis: [],
      }),
      { cobrarPauta: (it) => cobrados.push(it.id) },
    ),
  );

  const linhaWa = linhaDe(el, "Conversa");
  const btnsWa = linhaWa.find("button");
  assert.equal(btnsWa.length, 2, "WhatsApp aguardando tem Abrir e Cobrar");
  assert.equal(btnsWa[0].textContent.trim(), "Abrir");
  assert.equal(btnsWa[1].textContent.trim(), "Cobrar");
  assert.equal(btnsWa[1].getAttribute("data-pauta-cobrar"), "conversa");
  btnsWa[1].fire("click");

  const linhaEmail = linhaDe(
    el,
    "Ana Sintética · Proposta revisada (há 4 dias)",
  );
  const btnsEmail = linhaEmail.find("button");
  assert.equal(btnsEmail.length, 1, "e-mail aguardando tem Cobrar");
  assert.equal(btnsEmail[0].textContent.trim(), "Cobrar");
  assert.equal(btnsEmail[0].getAttribute("data-pauta-cobrar"), "email");
  btnsEmail[0].fire("click");

  assert.deepEqual(cobrados, [
    "conversa:cartao02",
    "email:em-0123456789abcdef",
  ]);
});

test("Meu dia no painel: 'Cobrar' dispara proativo_followup_draft no WhatsApp e vigia_pauta_cobrar_email no e-mail", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  const emailAguardo = item({
    id: "email:em-0123456789abcdef",
    fonte: "email",
    papel: "aguardo_resposta",
    titulo: "Ana Sintética · Proposta revisada (há 4 dias)",
    venceMs: null,
    alvo: "em-0123456789abcdef",
  });
  const original = originalInvoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "vigia_pauta_do_dia") {
      calls.push([cmd, args]);
      return { itens: [ITENS.conversa, emailAguardo], indisponiveis: [] };
    }
    if (cmd === "proativo_followup_draft") {
      calls.push([cmd, args]);
      return {};
    }
    if (cmd === "vigia_pauta_cobrar_email") {
      calls.push([cmd, args]);
      return {
        saved: true,
        provider: "nativo",
        note: "Rascunho salvo em Rascunhos de eu@sintetico.test para você revisar. Nada foi enviado.",
        webUrl: "https://mail.google.com/mail/u/eu%40sintetico.test/#drafts/d1",
      };
    }
    if (cmd === "painel_board") {
      return { available: true, brain: "ok", cards: [] };
    }
    return original(cmd, args);
  };

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("dia");
  await flush();

  const btnWaCobrar = linhaDe(page, "Conversa")
    .find("button")
    .find((b) => b.getAttribute("data-pauta-cobrar") === "conversa");
  assert.ok(btnWaCobrar, "botão Cobrar na linha de conversa");
  btnWaCobrar.fire("click");
  await flush();
  assert.deepEqual(sent("proativo_followup_draft"), [{ id: "cartao02" }]);

  const btnEmailCobrar = linhaDe(
    page,
    "Ana Sintética · Proposta revisada (há 4 dias)",
  )
    .find("button")
    .find((b) => b.getAttribute("data-pauta-cobrar") === "email");
  assert.ok(btnEmailCobrar, "botão Cobrar na linha de e-mail");
  btnEmailCobrar.fire("click");
  await flush();
  assert.deepEqual(sent("vigia_pauta_cobrar_email"), [
    { id: "em-0123456789abcdef" },
  ]);
});

// ── CSS do Meu dia: Pauta de hoje acompanha os blocos irmãos sem rolagem aninhada ──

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
  const idx760 = PAINEL_CSS.indexOf("@container pn (max-width: 760px)");
  const idx680 = PAINEL_CSS.indexOf("@container pn (max-width: 680px)");
  const idx600 = PAINEL_CSS.indexOf("@container pn (max-width: 600px)");
  assert.ok(
    idx820 > 0 && idx760 > idx820 && idx680 > idx760 && idx600 > idx680,
  );

  assert.match(
    PAINEL_CSS.slice(idx820, idx760),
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

test("Meu dia no painel: loadPauta preserva avisos, omitidosComPrazo e indicadores de sobrecarga", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  fakeRustComPauta({
    itens: [ITENS.tarefa, ITENS.agenda],
    indisponiveis: ["email"],
    omitidosComPrazo: 3,
    avisos: [
      "Conflito de horário às 10:30–11:00: Alinhamento e Revisão.",
      "Dia pesado: 4h em reuniões e 5 tarefas hoje.",
    ],
    conflitos: 1,
    blocosColados: 2,
    minutosReuniao: 240,
    sobrecarregado: true,
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("dia");
  await flush();

  const pane = pautaPane(page);
  assert.ok(pane, "a pauta aparece no Meu dia");

  const avisos = pane.querySelectorAll("[data-pauta-aviso]");
  assert.equal(avisos.length, 2);
  assert.match(avisos[0].textContent, /Conflito de horário às 10:30–11:00/);
  assert.match(avisos[1].textContent, /Dia pesado: 4h em reuniões/);

  const omitidos = pane.querySelector("[data-pauta-omitidos]");
  assert.ok(omitidos);
  assert.equal(omitidos.textContent, "Mais 3 itens com horário hoje.");

  const semLeitura = pane.querySelectorAll("[data-pauta-sem-leitura]");
  assert.equal(semLeitura.length, 1);
});

test("Meu dia no painel: payload parcial ou nulo de vigia_pauta_do_dia renderiza sem erros", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  fakeRustComPauta({
    itens: [ITENS.tarefa],
    indisponiveis: [],
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("dia");
  await flush();

  const pane = pautaPane(page);
  assert.ok(pane, "a pauta aparece mesmo sem avisos nem omitidosComPrazo");
  assert.equal(pane.querySelectorAll("[data-pauta-aviso]").length, 0);
  assert.equal(pane.querySelector("[data-pauta-omitidos]"), null);
  assert.ok(linhaDe(page, "Enviar orçamento sintético"));

  // Payload nulo do backend também não quebra o painel.
  fakeRustComPauta(null);
  painel.setShown(false);
  painel.setShown(true);
  painel.select("dia");
  await flush();

  const paneNull = pautaPane(page);
  assert.ok(paneNull, "a pauta continua renderizando com payload nulo");
  assert.equal(paneNull.querySelectorAll("[data-pauta-aviso]").length, 0);
  assert.equal(paneNull.querySelector("[data-pauta-omitidos]"), null);
});

test("Meu dia no painel: 'Abrir' de nota vai ao Anotador e de promessa chama proativo_open_promise", async (t) => {
  cleanup(t);
  setLanguage("pt-BR");
  const notaItem = item({
    id: "nota:opaque-hash-1",
    fonte: "nota",
    papel: "prazo",
    titulo: "Nota sintética para revisar",
    venceMs: null,
    alvo: "opaque-hash-1",
  });
  const promessaItem = item({
    id: "promessa:prom-42",
    fonte: "promessa",
    papel: "promessa",
    titulo: "Ana Sintética · prazo 2026-12-15",
    venceMs: null,
    alvo: "prom-42",
  });
  fakeRustComPauta({
    itens: [notaItem, promessaItem],
    indisponiveis: [],
  });
  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("dia");
  await flush();

  const notaBtn = linhaDe(page, "Nota sintética para revisar").find(
    "button",
  )[0];
  assert.equal(notaBtn.textContent.trim(), "Abrir");
  assert.equal(notaBtn.title, "Abre o Anotador");
  await abrirNoPainel(page, painel, "Nota sintética para revisar");
  assert.deepEqual(sent("open_settings_window"), [{ page: "notes" }]);

  const promBtn = linhaDe(page, "Ana Sintética · prazo 2026-12-15").find(
    "button",
  )[0];
  assert.equal(promBtn.textContent.trim(), "Abrir");
  assert.equal(promBtn.title, "Abre a promessa em Avisos");
  await abrirNoPainel(page, painel, "Ana Sintética · prazo 2026-12-15");
  assert.deepEqual(sent("proativo_open_promise"), [{ promiseId: "prom-42" }]);
  assert.equal(painel.area(), "dia", "não troca para a aba quadro");
});

test("Meu dia no painel: 'Cobrar' no WhatsApp atualiza o quadro (loadBoard) e mostra flash localizado", async (t) => {
  cleanup(t);
  setLanguage("en");
  let boardLoads = 0;
  const original = originalInvoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "vigia_pauta_do_dia") {
      calls.push([cmd, args]);
      return { itens: [ITENS.conversa], indisponiveis: [] };
    }
    if (cmd === "proativo_followup_draft") {
      calls.push([cmd, args]);
      return {};
    }
    if (cmd === "painel_board") {
      boardLoads += 1;
      calls.push([cmd, args]);
      return { available: true, brain: "ok", cards: [] };
    }
    return original(cmd, args);
  };

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("dia");
  await flush();
  const before = boardLoads;

  const btnWaCobrar = linhaDe(page, "Conversa")
    .find("button")
    .find((b) => b.getAttribute("data-pauta-cobrar") === "conversa");
  assert.ok(btnWaCobrar);
  assert.equal(btnWaCobrar.textContent.trim(), "Follow up");
  btnWaCobrar.fire("click");
  await flush();

  assert.deepEqual(sent("proativo_followup_draft"), [{ id: "cartao02" }]);
  assert.ok(
    boardLoads > before,
    "cobrarPautaItem deve recarregar o quadro via painel_board",
  );
  assert.ok(
    page.textContent.includes(
      "Follow-up draft prepared in the conversation. Nothing was sent.",
    ),
    "flash de cobrança do WhatsApp respeita o idioma ativo",
  );
});

test("Meu dia no painel: duplo clique em Cobrar bloqueia reentrada e fechar/reabrir descarta resposta tardia", async (t) => {
  cleanup(t);
  let resolveFollowup;
  const original = originalInvoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "vigia_pauta_do_dia") {
      calls.push([cmd, args]);
      return { itens: [ITENS.conversa], indisponiveis: [] };
    }
    if (cmd === "proativo_followup_draft") {
      calls.push([cmd, args]);
      return new Promise((resolve) => {
        resolveFollowup = resolve;
      });
    }
    if (cmd === "painel_board") {
      calls.push([cmd, args]);
      return { available: true, brain: "ok", cards: [] };
    }
    return original(cmd, args);
  };

  const { painel, page } = mount();
  painel.setShown(true);
  painel.select("dia");
  await flush();

  const btn = () =>
    linhaDe(page, "Conversa")
      .find("button")
      .find((b) => b.getAttribute("data-pauta-cobrar") === "conversa");

  btn().fire("click");
  await flush();
  assert.equal(btn().disabled, true);
  assert.equal(btn().getAttribute("aria-busy"), "true");

  // Segundo clique enquanto pendente não dispara segunda chamada
  btn().fire("click");
  await flush();
  assert.equal(sent("proativo_followup_draft").length, 1);

  // Fechar e reabrir o painel invalida a época anterior
  painel.setShown(false);
  painel.setShown(true);
  await flush();

  resolveFollowup({});
  await flush();

  assert.equal(
    page.textContent.includes("Rascunho de cobrança"),
    false,
    "resposta tardia de sessão anterior não deve exibir flash na nova sessão",
  );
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
  assert.equal(
    linhaDe(ptEl, "Promessa sintética").find("button")[0].title,
    "Abre a promessa em Avisos",
  );
  assert.equal(
    linhaDe(ptEl, "Conversa").find("button")[1].textContent.trim(),
    "Cobrar",
  );
  assert.equal(
    linhaDe(ptEl, "Conversa").find("button")[1].title,
    "Cria um rascunho de cobrança na conversa, sem enviar",
  );
  assert.equal(
    linhaDe(ptEl, "E-mail sintético").find("button")[0].title,
    "Salva um rascunho de cobrança na conta pessoal, sem enviar",
  );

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
  assert.equal(
    linhaDe(enEl, "Promessa sintética").find("button")[0].title,
    "Opens the promise in Notices",
  );
  assert.equal(
    linhaDe(enEl, "Conversa").find("button")[1].textContent.trim(),
    "Follow up",
  );
  assert.equal(
    linhaDe(enEl, "Conversa").find("button")[1].title,
    "Creates a follow-up draft in the conversation, without sending",
  );
  assert.equal(
    linhaDe(enEl, "E-mail sintético").find("button")[0].title,
    "Saves a follow-up draft in your personal account, without sending",
  );

  const enOne = diaTab(diaOpts(makeView(1)));
  assert.equal(
    enOne.querySelector("[data-pauta-omitidos]").textContent,
    "1 more scheduled item today.",
  );
});
