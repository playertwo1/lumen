// Interesses do radar no Hub (AP02): a seção da página de vigias, o pedido que cada botão manda pelo id,
// o estado vazio de uma linha e a regra de que um sugerido só ativa com o aceite. Dados 100% sintéticos;
// quem guarda e valida é o Rust, com testes próprios em src-tauri/src/vigia/interesses.rs.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush } from "./helpers.mjs";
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

const interesses = await import("../src/core/interesses.ts");
const { interessesRadarSecao } = await import("../src/hub/pages/vigia.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");

const DESDE = Date.UTC(2026, 11, 5, 15, 30);

const ativo = (extra = {}) => ({
  id: "int-1",
  tema: "Lançamento do Parser",
  fonte: "dono",
  estado: "ativo",
  desdeMs: DESDE,
  ...extra,
});

const sugerido = (extra = {}) => ({
  id: "int-2",
  tema: "Versão nova do Parser",
  fonte: "lumen",
  estado: "sugerido",
  desdeMs: DESDE,
  ...extra,
});

/**
 * Monta a seção com o Rust simulado. `lista` é a resposta de `vigia_interesses`; `respostas` troca a
 * resposta de um comando (por nome) quando o teste precisa.
 */
async function montar(lista, respostas = {}) {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd in respostas) return respostas[cmd](args);
    return lista;
  };
  const host = root();
  const secao = interessesRadarSecao();
  host.append(secao.el);
  await secao.reload();
  await flush();
  return { host, calls };
}

const botao = (host, rotulo) =>
  host.find("button").find((b) => b.textContent === rotulo);

// ── Regras puras ──────────────────────────────────────────────────────────────

test("ativo oferece Pausar e Remover; pausado oferece Continuar; sugerido oferece Aceitar e Recusar", () => {
  assert.deepEqual(interesses.acoesDoInteresse(ativo()), ["pausar", "remover"]);
  assert.deepEqual(interesses.acoesDoInteresse(ativo({ estado: "pausado" })), [
    "retomar",
    "remover",
  ]);
  assert.deepEqual(interesses.acoesDoInteresse(sugerido()), [
    "aceitar",
    "recusar",
  ]);
});

test("a lista só é aceita no formato do Rust", () => {
  assert.equal(
    interesses.listaInteressesValida({ ativos: [ativo()], sugeridos: [] }),
    true,
  );
  assert.equal(
    interesses.listaInteressesValida({ ativos: [], sugeridos: [] }),
    true,
  );
  assert.equal(interesses.listaInteressesValida({ ativos: [] }), false);
  assert.equal(interesses.listaInteressesValida("nao-e-lista"), false);
  assert.equal(
    interesses.listaInteressesValida({
      ativos: [{ id: "x" }],
      sugeridos: [],
    }),
    false,
  );
});

test("fonte e desde quando aparecem em português, sem texto de página", () => {
  assert.equal(interesses.fonteLabel("dono"), "Escrito por você");
  assert.equal(interesses.fonteLabel("lumen"), "Sugerido pelo Lumen");
  assert.match(
    interesses.desdeLabel(DESDE),
    /^Desde \d{2}\/\d{2} \d{2}:\d{2}$/,
  );
});

// ── A seção no Hub ────────────────────────────────────────────────────────────

test("abrir só lê; mostra ativos com fonte e data, pausados e sugeridos", async () => {
  const { host, calls } = await montar({
    ativos: [
      ativo(),
      ativo({ id: "int-3", tema: "Pacote novo", estado: "pausado" }),
    ],
    sugeridos: [sugerido()],
  });
  const texto = host.textContent;
  assert.match(texto, /Interesses do radar/);
  assert.match(texto, /Temas ativos/);
  assert.match(texto, /Lançamento do Parser/);
  assert.match(texto, /Escrito por você · Desde \d{2}\/\d{2} \d{2}:\d{2}/);
  assert.match(texto, /Pacote novo/);
  assert.match(texto, /Em pausa/);
  assert.match(texto, /Sugeridos, aguardando você/);
  assert.match(texto, /Versão nova do Parser/);
  assert.match(texto, /Sugerido pelo Lumen/);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["vigia_interesses"],
    "abrir só lê",
  );
});

test("estado vazio é uma linha; o único botão é o de criar", async () => {
  const { host } = await montar({ ativos: [], sugeridos: [] });
  assert.match(host.textContent, /Nenhum interesse ainda\./);
  assert.equal(host.find("button").length, 1);
  assert.equal(botao(host, "Adicionar").textContent, "Adicionar");
});

test("Adicionar manda o tema escrito; a lista volta com o novo e o campo esvazia", async () => {
  const criado = ativo({ id: "int-9", tema: "Pacote novo", fonte: "dono" });
  const { host, calls } = await montar(
    { ativos: [], sugeridos: [] },
    {
      vigia_interesse_criar: () => ({ ativos: [criado], sugeridos: [] }),
    },
  );
  const campo = host.find("input")[0];
  campo.value = "Pacote novo";
  campo.fire("input");
  botao(host, "Adicionar").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "vigia_interesse_criar",
    { tema: "Pacote novo" },
  ]);
  assert.match(host.textContent, /Pacote novo/);
  assert.match(host.textContent, /Escrito por você/);
  assert.equal(host.find("input")[0].value, "");
});

test("Enter no campo também cria; outra tecla não envia", async () => {
  const { host, calls } = await montar(
    { ativos: [], sugeridos: [] },
    {
      vigia_interesse_criar: () => ({ ativos: [], sugeridos: [] }),
    },
  );
  const campo = host.find("input")[0];
  campo.value = "Tema por Enter";
  campo.fire("input");
  campo.fire("keydown", { key: "a" });
  await flush();
  assert.equal(calls.filter((c) => c[0] === "vigia_interesse_criar").length, 0);
  campo.fire("keydown", { key: "Enter" });
  await flush();
  assert.deepEqual(calls.at(-1), [
    "vigia_interesse_criar",
    { tema: "Tema por Enter" },
  ]);
});

test("tema inválido ou repetido mostra o erro curto e mantém o que foi digitado", async () => {
  const { host } = await montar(
    { ativos: [ativo()], sugeridos: [] },
    {
      vigia_interesse_criar: () => {
        throw "Este tema já está no radar.";
      },
    },
  );
  const campo = host.find("input")[0];
  campo.value = "Lançamento do Parser";
  campo.fire("input");
  botao(host, "Adicionar").fire("click");
  await flush();
  assert.match(host.textContent, /Este tema já está no radar\./);
  assert.equal(host.find("input")[0].value, "Lançamento do Parser");
  assert.match(host.textContent, /Temas ativos/);
});

test("Pausar e Continuar mandam o pedido certo pelo id", async () => {
  const { host, calls } = await montar(
    { ativos: [ativo()], sugeridos: [] },
    {
      vigia_interesse_acao: () => ({
        ativos: [ativo({ estado: "pausado" })],
        sugeridos: [],
      }),
    },
  );
  botao(host, "Pausar").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "vigia_interesse_acao",
    { pedido: { id: "int-1", acao: "pausar" } },
  ]);
  assert.match(host.textContent, /Em pausa/);
  botao(host, "Continuar").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "vigia_interesse_acao",
    { pedido: { id: "int-1", acao: "retomar" } },
  ]);
});

test("Remover pede confirmação; só a confirmação manda o pedido de remover", async () => {
  const { host, calls } = await montar(
    { ativos: [ativo()], sugeridos: [] },
    {
      vigia_interesse_acao: () => ({ ativos: [], sugeridos: [] }),
    },
  );
  botao(host, "Remover").fire("click");
  await flush();
  assert.equal(
    calls.filter((c) => c[0] === "vigia_interesse_acao").length,
    0,
    "antes da confirmação, nada sai",
  );
  botao(host, "Confirmar exclusão").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "vigia_interesse_acao",
    { pedido: { id: "int-1", acao: "remover" } },
  ]);
  assert.match(host.textContent, /Nenhum interesse ainda\./);
});

test("Aceitar move o sugerido para ativos; Recusar manda recusar sem confirmação", async () => {
  const depoisDoAceite = {
    ativos: [
      ativo({ id: "int-2", tema: "Versão nova do Parser", fonte: "lumen" }),
    ],
    sugeridos: [],
  };
  const { host, calls } = await montar(
    { ativos: [], sugeridos: [sugerido()] },
    {
      vigia_interesse_acao: (args) =>
        args.pedido.acao === "aceitar"
          ? depoisDoAceite
          : { ativos: [], sugeridos: [] },
    },
  );
  botao(host, "Aceitar").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "vigia_interesse_acao",
    { pedido: { id: "int-2", acao: "aceitar" } },
  ]);
  assert.doesNotMatch(host.textContent, /Sugeridos, aguardando você/);
  assert.match(host.textContent, /Temas ativos/);

  const outro = await montar({ ativos: [], sugeridos: [sugerido()] });
  botao(outro.host, "Recusar").fire("click");
  await flush();
  assert.deepEqual(outro.calls.at(-1), [
    "vigia_interesse_acao",
    { pedido: { id: "int-2", acao: "recusar" } },
  ]);
  assert.equal(
    outro.host
      .find("button")
      .find((b) => b.textContent === "Confirmar exclusão"),
    undefined,
    "recusar um sugerido não pede confirmação",
  );
});

test("uma ação recusada mostra o motivo e mantém a lista que estava na tela", async () => {
  const { host } = await montar(
    { ativos: [ativo()], sugeridos: [] },
    {
      vigia_interesse_acao: () => {
        throw "Este interesse não existe mais.";
      },
    },
  );
  botao(host, "Pausar").fire("click");
  await flush();
  assert.match(host.textContent, /Este interesse não existe mais\./);
  assert.match(host.textContent, /Lançamento do Parser/);
});

test("resposta que não é a lista do radar mostra erro, sem quebrar a página", async () => {
  const { host } = await montar("nao-e-lista");
  assert.match(
    host.textContent,
    /Não foi possível ler os interesses do radar\./,
  );
  assert.equal(
    host.find("button").length,
    1,
    "só o campo novo, sem ação de lista",
  );
});

test("regras puras do vínculo de fonte e estado de monitoramento em pt-BR", () => {
  assert.equal(
    interesses.formatRadarTarget("int-1", "https://exemplo.test/notas"),
    "int-1|https://exemplo.test/notas",
  );
  assert.deepEqual(
    interesses.parseRadarTarget("int-1|https://exemplo.test/notas"),
    {
      interestId: "int-1",
      url: "https://exemplo.test/notas",
      host: "exemplo.test",
    },
  );
  assert.equal(interesses.parseRadarTarget("sem-barra"), null);
  assert.equal(interesses.validarUrlRadar("https://exemplo.test/notas"), null);
  assert.notEqual(interesses.validarUrlRadar("exemplo.test"), null);

  const w = {
    id: "v-rad-1",
    kind: "radar",
    target: "int-1|https://exemplo.test/notas",
    targetId: "int-1|https://exemplo.test/notas",
    intervalMin: 30,
    enabled: true,
    offByFailures: false,
    failures: 0,
    nextMs: 0,
    ci: null,
    radarStatus: null,
    history: [],
  };
  assert.equal(
    interesses.statusMonitoramentoRadar(ativo(), null),
    "Sem fonte permitida vinculada",
  );
  assert.equal(
    interesses.statusMonitoramentoRadar(ativo(), w),
    "Monitorando exemplo.test",
  );
  assert.equal(
    interesses.statusMonitoramentoRadar(ativo(), {
      ...w,
      radarStatus: "Redirecionamento fora dos domínios permitidos bloqueado.",
    }),
    "Fonte exemplo.test: Redirecionamento fora dos domínios permitidos bloqueado.",
  );
  assert.equal(
    interesses.statusMonitoramentoRadar(ativo({ estado: "pausado" }), w),
    "Monitoramento em pausa (exemplo.test)",
  );
  assert.equal(
    interesses.statusMonitoramentoRadar(ativo(), {
      ...w,
      enabled: false,
      offByFailures: true,
    }),
    "Monitoramento desligado após 10 falhas (exemplo.test)",
  );
  assert.equal(interesses.statusMonitoramentoRadar(sugerido(), null), "");
});

test("tema ativo permite vincular fonte permitida e mostra estado de monitoramento e nota sobre sugestões automáticas", async () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_interesses") {
      return { ativos: [ativo()], sugeridos: [] };
    }
    if (cmd === "vigia_add") {
      return {
        vigias: [
          {
            id: "v-rad-1",
            kind: "radar",
            target: args.target,
            targetId: args.target,
            intervalMin: args.intervalMin,
            enabled: true,
            offByFailures: false,
            failures: 0,
            nextMs: 0,
            ci: null,
            radarStatus: null,
            history: [],
          },
        ],
      };
    }
    return { ativos: [ativo()], sugeridos: [] };
  };
  const host = root();
  const secao = interessesRadarSecao();
  host.append(secao.el);
  await secao.reload();
  await flush();

  assert.match(host.textContent, /Sem fonte permitida vinculada/);
  assert.match(host.textContent, /Nenhuma sugestão pendente no momento\./);
  assert.doesNotMatch(
    host.textContent,
    /Sugestões automáticas de temas ainda não estão habilitadas\./,
  );

  botao(host, "Vincular fonte").fire("click");
  await flush();

  const urlInput = host
    .find("input")
    .find((el) => el.getAttribute("data-focus-key") === "radar-int-1-url");
  assert.ok(urlInput, "campo de URL aparece ao clicar em Vincular fonte");

  // URL inválida mostra erro sem chamar o backend.
  urlInput.value = "nao-e-url";
  urlInput.fire("input");
  botao(host, "Salvar fonte").fire("click");
  await flush();
  assert.equal(calls.filter((c) => c[0] === "vigia_add").length, 0);
  assert.match(
    host.textContent,
    /Digite o endereço completo de um site permitido/,
  );

  // URL válida chama vigia_add com kind=radar e atualiza o estado para Monitorando.
  urlInput.value = "https://exemplo.test/notas";
  urlInput.fire("input");
  botao(host, "Salvar fonte").fire("click");
  await flush();

  assert.deepEqual(calls.at(-1), [
    "vigia_add",
    {
      kind: "radar",
      target: "int-1|https://exemplo.test/notas",
      intervalMin: 30,
    },
  ]);
  assert.match(host.textContent, /Monitorando exemplo\.test/);
  assert.equal(botao(host, "Vincular fonte"), undefined);
  assert.ok(
    botao(host, "Editar fonte"),
    "tema ativo com vigia vinculado mostra Editar fonte",
  );
});

test("tema ativo já vinculado oferece Editar fonte inline, pré-preenche a URL e salva via vigia_update", async () => {
  const calls = [];
  const listasRecebidas = [];
  const watcherInicial = {
    id: "v-rad-1",
    kind: "radar",
    target: "https://exemplo.test/notas",
    targetId: "int-1|https://exemplo.test/notas",
    intervalMin: 30,
    enabled: true,
    offByFailures: false,
    failures: 0,
    nextMs: 0,
    ci: null,
    radarStatus: null,
    history: [],
  };
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_interesses") {
      return { ativos: [ativo()], sugeridos: [] };
    }
    if (cmd === "vigia_update") {
      return {
        vigias: [
          {
            ...watcherInicial,
            target: args.target.split("|")[1] ?? args.target,
            targetId: args.target,
          },
        ],
      };
    }
    return { ativos: [ativo()], sugeridos: [] };
  };
  const host = root();
  const secao = interessesRadarSecao({
    watchers: [watcherInicial],
    onListaChange: (l) => listasRecebidas.push(l),
  });
  host.append(secao.el);
  await secao.reload();
  await flush();

  assert.equal(listasRecebidas.length, 1);
  assert.equal(secao.getLista()?.ativos.length, 1);
  assert.equal(botao(host, "Vincular fonte"), undefined);

  const editBtn = botao(host, "Editar fonte");
  assert.ok(editBtn);
  editBtn.fire("click");
  await flush();

  const urlInput = host
    .find("input")
    .find((el) => el.getAttribute("data-focus-key") === "radar-int-1-url");
  assert.ok(urlInput);
  assert.equal(urlInput.value, "https://exemplo.test/notas");
  assert.doesNotMatch(host.textContent, /int-1/);

  // URL inválida não chama vigia_update.
  urlInput.value = "invalida";
  urlInput.fire("input");
  botao(host, "Salvar fonte").fire("click");
  await flush();
  assert.equal(calls.filter((c) => c[0] === "vigia_update").length, 0);
  assert.match(
    host.textContent,
    /Digite o endereço completo de um site permitido/,
  );

  // URL válida atualiza o vigia existente via vigia_update.
  urlInput.value = "https://outro.test/changelog";
  urlInput.fire("input");
  botao(host, "Salvar fonte").fire("click");
  await flush();

  assert.deepEqual(calls.at(-1), [
    "vigia_update",
    {
      id: "v-rad-1",
      target: "int-1|https://outro.test/changelog",
    },
  ]);
  assert.match(host.textContent, /Monitorando outro\.test/);
  assert.ok(botao(host, "Editar fonte"));
});

test("Corrigir aparece em ativo e sugerido (não em pausado) e salva com Enter via vigia_interesse_acao", async () => {
  const { host, calls } = await montar(
    {
      ativos: [
        ativo(),
        ativo({ id: "int-3", tema: "Tema pausado", estado: "pausado" }),
      ],
      sugeridos: [sugerido()],
    },
    {
      vigia_interesse_acao: ({ pedido }) => {
        if (pedido.id === "int-2" && pedido.acao === "corrigir") {
          return {
            ativos: [
              ativo(),
              ativo({ id: "int-3", tema: "Tema pausado", estado: "pausado" }),
            ],
            sugeridos: [sugerido({ tema: pedido.novoTema })],
          };
        }
        return {
          ativos: [
            ativo({ tema: pedido.novoTema }),
            ativo({ id: "int-3", tema: "Tema pausado", estado: "pausado" }),
          ],
          sugeridos: [sugerido({ tema: "Novo tema sugerido" })],
        };
      },
    },
  );

  // Pausado não oferece Corrigir.
  assert.equal(
    host.querySelector('[data-focus-key="radar-int-3-corrigir"]'),
    null,
  );

  // Sugerido oferece Corrigir e salva com Enter.
  const btnSug = host.querySelector('[data-focus-key="radar-int-2-corrigir"]');
  assert.ok(btnSug);
  btnSug.fire("click");
  await flush();

  const inputSug = host.querySelector(
    '[data-focus-key="radar-int-2-tema-input"]',
  );
  assert.ok(inputSug);
  assert.equal(inputSug.value, "Versão nova do Parser");
  inputSug.value = "Novo tema sugerido";
  inputSug.fire("input");
  inputSug.fire("keydown", { key: "Enter" });
  await flush();

  assert.deepEqual(calls.at(-1), [
    "vigia_interesse_acao",
    {
      pedido: {
        id: "int-2",
        acao: "corrigir",
        novoTema: "Novo tema sugerido",
      },
    },
  ]);
  assert.match(host.textContent, /Novo tema sugerido/);

  // Ativo também oferece Corrigir e salva com Enter.
  const btnAtivo = host.querySelector(
    '[data-focus-key="radar-int-1-corrigir"]',
  );
  assert.ok(btnAtivo);
  btnAtivo.fire("click");
  await flush();
  const inputAtivo = host.querySelector(
    '[data-focus-key="radar-int-1-tema-input"]',
  );
  inputAtivo.value = "Parser v2";
  inputAtivo.fire("input");
  inputAtivo.fire("keydown", { key: "Enter" });
  await flush();
  assert.deepEqual(calls.at(-1), [
    "vigia_interesse_acao",
    { pedido: { id: "int-1", acao: "corrigir", novoTema: "Parser v2" } },
  ]);
  assert.match(host.textContent, /Parser v2/);
});

test("Corrigir: Esc cancela sem enviar e devolve o foco para o botão Corrigir", async () => {
  const { host, calls } = await montar({
    ativos: [ativo()],
    sugeridos: [],
  });

  const btn = host.querySelector('[data-focus-key="radar-int-1-corrigir"]');
  btn.focus();
  btn.fire("click");
  await flush();

  const input = host.querySelector('[data-focus-key="radar-int-1-tema-input"]');
  assert.equal(document.activeElement, input);
  input.value = "Texto descartado";
  input.fire("input");
  input.fire("keydown", { key: "Escape" });
  await flush();

  assert.equal(calls.filter((c) => c[0] === "vigia_interesse_acao").length, 0);
  assert.equal(
    host.querySelector('[data-focus-key="radar-int-1-tema-input"]'),
    null,
  );
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "radar-int-1-corrigir",
  );
});

test("Corrigir: erro fica junto da linha e não perde o texto digitado", async () => {
  const { host } = await montar(
    { ativos: [ativo()], sugeridos: [] },
    {
      vigia_interesse_acao: () => {
        throw "Já existe outro interesse com esse tema.";
      },
    },
  );

  host.querySelector('[data-focus-key="radar-int-1-corrigir"]').fire("click");
  await flush();

  const input = host.querySelector('[data-focus-key="radar-int-1-tema-input"]');
  input.value = "Tema duplicado";
  input.fire("input");
  input.fire("keydown", { key: "Enter" });
  await flush();

  const row = host.querySelector('[data-interest-id="int-1"]');
  const errEl = row.querySelector('[role="alert"]');
  assert.ok(errEl, "erro fica junto da própria linha");
  assert.match(errEl.textContent, /Já existe outro interesse com esse tema\./);

  const inputDepois = row.querySelector(
    '[data-focus-key="radar-int-1-tema-input"]',
  );
  assert.ok(inputDepois, "editor permanece aberto");
  assert.equal(inputDepois.value, "Tema duplicado");
  assert.equal(inputDepois.getAttribute("aria-invalid"), "true");
  assert.equal(inputDepois.getAttribute("aria-describedby"), errEl.id);
});

test("Corrigir: quando o backend troca o id na resposta, foca o botão Corrigir do novo interesse", async () => {
  const { host } = await montar(
    {
      ativos: [ativo({ id: "int-1", tema: "Tema antigo" })],
      sugeridos: [sugerido({ id: "int-2", tema: "Sugestão antiga" })],
    },
    {
      vigia_interesse_acao: ({ pedido }) => {
        if (pedido.id === "int-1") {
          return {
            ativos: [ativo({ id: "int-novo-99", tema: pedido.novoTema })],
            sugeridos: [sugerido({ id: "int-2", tema: "Sugestão antiga" })],
          };
        }
        return {
          ativos: [ativo({ id: "int-novo-99", tema: "Tema novo" })],
          sugeridos: [sugerido({ id: "int-sug-100", tema: pedido.novoTema })],
        };
      },
    },
  );

  host.querySelector('[data-focus-key="radar-int-1-corrigir"]').fire("click");
  await flush();
  const inputAtivo = host.querySelector(
    '[data-focus-key="radar-int-1-tema-input"]',
  );
  inputAtivo.focus();
  inputAtivo.value = "Tema novo";
  inputAtivo.fire("input");
  inputAtivo.fire("keydown", { key: "Enter" });
  await flush();

  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "radar-int-novo-99-corrigir",
    "foca o botão Corrigir do novo id do interesse ativo",
  );

  host.querySelector('[data-focus-key="radar-int-2-corrigir"]').fire("click");
  await flush();
  const inputSug = host.querySelector(
    '[data-focus-key="radar-int-2-tema-input"]',
  );
  inputSug.focus();
  inputSug.value = "Sugestão nova";
  inputSug.fire("input");
  inputSug.fire("keydown", { key: "Enter" });
  await flush();

  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "radar-int-sug-100-corrigir",
    "foca o botão Corrigir do novo id do interesse sugerido",
  );
});
