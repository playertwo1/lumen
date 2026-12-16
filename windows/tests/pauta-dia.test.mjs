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
    tarefas: paneReady({ atrasadas: [], hoje: [], semData: [] }),
    retryTasks: () => {},
    texto: "",
    pensando: false,
    proposta: null,
    erro: "",
    typed: () => {},
    propose: () => {},
    create: () => {},
    discard: () => {},
    done: () => {},
    snooze: () => {},
    tomorrow: () => {},
    openTask: () => {},
    rescheduleOverdue: () => {},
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
  assert.match(paneRule[1], /padding\s*:\s*6px\s+10px/);
  assert.match(paneRule[1], /gap\s*:\s*3px/);

  const listRule = PAINEL_CSS.match(
    /(?:^|\n)[^}]*\.pn-dia\s+\.pn-col\s*>\s*\.pn-dia-pauta\s+\.pn-dia-pauta-list\s*(?:,[^}]*)?\{([^}]*)\}/,
  );
  assert.ok(
    listRule,
    "deve existir regra de override para .pn-dia .pn-col > .pn-dia-pauta .pn-dia-pauta-list",
  );
  assert.match(listRule[1], /overflow-y\s*:\s*visible/);
  assert.match(listRule[1], /gap\s*:\s*0/);
});

// ── regressão de layout (CSS): altura natural da Pauta e folga do personagem no topo ──

test("painel.css mantém .pn-dia-pauta com flex: 0 0 auto e lista sem rolagem aninhada", () => {
  assert.match(
    PAINEL_CSS,
    /\.pn-dia\s+\.pn-col\s*>\s*\.pn-dia-needs,\s*\.pn-dia\s+\.pn-col\s*>\s*\.pn-dia-pauta,\s*\.pn-dia\s+\.pn-col\s*>\s*\.pn-dia-progress\s*\{[^}]*flex\s*:\s*0\s+0\s+auto;[^}]*padding\s*:\s*6px\s+10px;[^}]*gap\s*:\s*3px;/s,
    ".pn-dia-pauta deve usar flex: 0 0 auto como os cartões irmãos no Meu dia",
  );
  assert.match(
    PAINEL_CSS,
    /\.pn-dia\s+\.pn-col\s*>\s*\.pn-dia-pauta\s+\.pn-dia-pauta-list\s*\{[^}]*overflow-y\s*:\s*visible;[^}]*gap\s*:\s*0;/s,
    ".pn-dia-pauta-list deve usar overflow-y: visible e gap: 0 para evitar rolagem aninhada",
  );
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
