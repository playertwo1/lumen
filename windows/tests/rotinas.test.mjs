// Avisos do Lumen pró-ativo (J6): a projeção pura e a página do Hub, com dados sintéticos. Quem decide
// o que avisar, quando e com que dose é o Rust (proativo/, com relógio falso); aqui se confere só o
// que a tela mostra e o que ela manda de volta, e que não há timer.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush, makeCtxFor } from "./helpers.mjs";
import { readFileSync } from "node:fs";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const rotinas = await import("../src/core/rotinas.ts");
const construtor = await import("../src/core/rotinas-construtor.ts");
const { hubDrafts } = await import("../src/hub/drafts.ts");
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
  assert.doesNotMatch(
    text,
    /Rotinas propostas/,
    "seção legada de propostas foi removida",
  );
  assert.match(
    text,
    /Propostas de rotina/,
    "seção única AP05c de propostas está presente",
  );
  assert.deepEqual(
    calls.map((c) => c[0]),
    [
      "rotinas_view",
      "proativo_missoes",
      "proativo_propostas",
      "proativo_confirmacoes",
    ],
    "abrir a página só lê",
  );
  assert.equal(
    page.find(".rotinas-workspace.has-inspector").length,
    0,
    "sem inspetor aberto ao carregar",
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

test("detalhesPasso: uma linha por argumento, com rótulo do catálogo e nome da ação", () => {
  assert.deepEqual(
    construtor.detalhesPasso(
      passo("audio", "medium", { acao: "definir_volume", nivel: 20 }),
    ),
    ["O que fazer: Definir o volume", "Volume: 20"],
  );
  assert.deepEqual(
    construtor.detalhesPasso(passo("audio", "low", { acao: "apagar_tudo" })),
    ["O que fazer: apagar_tudo"],
    "ação fora do catálogo aparece como veio",
  );
});

test("detalhesPasso: ferramenta desconhecida mostra todos os argumentos, sem omitir nenhum", () => {
  assert.deepEqual(
    construtor.detalhesPasso(
      passo("ferramenta_nova", "low", {
        acao: "x",
        alvo: "3",
        extra: { a: 1 },
        outro: null,
      }),
    ),
    ["O que fazer: x", "Número: 3", 'extra: {"a":1}', "outro: null"],
  );
  assert.deepEqual(
    construtor.detalhesPasso(passo("constructor", "low", { constructor: 1 })),
    ["constructor: 1"],
    "propriedades herdadas não viram rótulo",
  );
  assert.deepEqual(
    construtor.detalhesPasso({
      ferramenta: "ping",
      descricao: "d",
      risco: "low",
    }),
    [],
    "argumentos ausentes contam como vazio",
  );
});

test("detalhesPasso: quebra de linha dentro de um valor vira ' ↵ ' e não parece outra linha", () => {
  assert.deepEqual(
    construtor.detalhesPasso(
      passo("apps", "low", { acao: "abrir", nome: "a\nb\r\nc\u2028d" }),
    ),
    ["O que fazer: Abrir", "Nome do aplicativo: a ↵ b ↵ c ↵ d"],
  );
});

test("a página não mostra o JSON de um passo não aprovado fora do Avançado", async () => {
  internals.invoke = async (cmd) =>
    cmd.startsWith("plugin:")
      ? undefined
      : view({
          rotinas: [
            rotina({
              passos: [
                passo("audio", "medium", { acao: "definir_volume", nivel: 20 }),
              ],
            }),
          ],
          propostas: [],
        });
  try {
    const page = root();
    await rotinasPage(page, makeCtx());
    await flush();
    const quotes = page.find(".av-quote").filter((q) => q.tagName !== "PRE");
    assert.ok(quotes.length > 0, "o passo mostra as linhas legíveis");
    assert.match(quotes[0].textContent, /O que fazer: Definir o volume/);
    assert.match(quotes[0].textContent, /Volume: 20/);
    assert.ok(
      !quotes.some((q) => q.textContent.includes('{"acao"')),
      "o JSON fica só no Avançado",
    );
    assert.match(
      page.find("pre")[0].textContent,
      /\{"acao":"definir_volume","nivel":20\}/,
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("a barra Desfazer some depois de aprovar a rotina salva", async () => {
  const ferramentas = [
    {
      id: "audio",
      descricao: "Volume",
      risco: "low",
      esquema: {
        type: "object",
        properties: {
          acao: {
            type: "string",
            enum: ["definir_volume", "silenciar", "reativar_som"],
          },
          nivel: { type: "integer", minimum: 0, maximum: 100 },
        },
        required: ["acao"],
      },
    },
    {
      id: "apps",
      descricao: "Abrir aplicativo",
      risco: "low",
      esquema: {
        type: "object",
        properties: {
          acao: { type: "string", enum: ["abrir"] },
          nome: { type: "string", minLength: 1, maxLength: 64 },
        },
        required: ["acao"],
      },
    },
  ];
  let lista = [];
  const vista = () =>
    view({
      rotinas: lista,
      propostas: [],
      ferramentas,
      vigias: [],
      cerebroDisponivel: true,
    });
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "rotinas_ler_frase")
      return {
        kind: "ready",
        rascunho: {
          nome: "Início da semana",
          passos: [
            {
              ferramenta: "audio",
              argumentos: { acao: "definir_volume", nivel: 30 },
            },
            {
              ferramenta: "apps",
              argumentos: { acao: "abrir", nome: "Outlook" },
            },
          ],
          horario: null,
          vigia: null,
        },
      };
    if (cmd === "rotinas_salvar") {
      lista = [
        {
          id: "rt-nova",
          nome: args.entrada.nome,
          passos: args.entrada.passos.map((p) =>
            passo(p.ferramenta, "low", p.argumentos),
          ),
          horario: null,
          vigia: null,
          aprovada: false,
          impressao: "imp-nova",
          erro: null,
          ultima: null,
        },
      ];
      return vista();
    }
    if (cmd === "rotinas_aprovar") {
      lista = lista.map((r) => ({ ...r, aprovada: true }));
      return vista();
    }
    return vista();
  };
  try {
    const page = root();
    await rotinasPage(page, makeCtx());
    await flush();
    page.find(".rotinas-composer-input")[0].value =
      "Ajustar volume para 30% e abrir Outlook";
    page
      .find("button")
      .find((b) => b.textContent === "Ler rotina")
      .fire("click");
    await flush();
    page
      .find("button")
      .find((b) => b.textContent === "Salvar")
      .fire("click");
    await flush();
    assert.equal(page.find(".rotinas-undo-bar").length, 1);

    page
      .find("button")
      .find((b) => b.textContent === "Aprovar")
      .fire("click");
    await flush();
    assert.equal(page.find(".rotinas-undo-bar").length, 0);
    assert.doesNotMatch(page.textContent, /aguardando aprovação\)\./);
  } finally {
    internals.invoke = originalInvoke;
  }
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
    const opening = rotinasPage(page, makeCtx());
    await flush();

    // Pending: loading state card is shown with role="status".
    const loading = page.find(".hub-state-loading")[0];
    assert.ok(
      loading,
      "mostra cartão de carregamento enquanto rotinas_view carrega",
    );
    assert.equal(loading.getAttribute("role"), "status");

    // Failure: error card with Retry button replaces loading card.
    releaseFirst();
    await opening;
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

test("excluir rotina pede confirmação inline, mantém apenas um aviso aberto, cancela com Escape e só remove ao confirmar", async () => {
  const calls = [];
  const r1 = rotina({ id: "r1", nome: "rotina-alfa" });
  const r2 = rotina({ id: "r2", nome: "rotina-beta" });
  let current = [r1, r2];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "rotinas_apagar") {
      current = current.filter((x) => x.id !== args.id);
    }
    return view({ rotinas: current, propostas: [] });
  };
  try {
    const page = root();
    await rotinasPage(page, makeCtx());
    await flush();

    const deleteBtns = page
      .find("button")
      .filter((b) => b.textContent === "Apagar");
    assert.equal(deleteBtns.length, 2);

    // Primeiro clique abre confirmação inline e não chama rotinas_apagar.
    deleteBtns[0].fire("click");
    await flush();
    assert.equal(
      calls.filter(([c]) => c === "rotinas_apagar").length,
      0,
      "primeiro clique não exclui a rotina",
    );
    let banners = page.find(".hub-confirm-banner");
    assert.equal(banners.length, 1);
    assert.equal(banners[0].getAttribute("role"), "alert");
    assert.match(banners[0].textContent, /rotina-alfa/);
    assert.equal(
      document.activeElement,
      banners[0].find("button").find((b) => b.textContent === "Cancelar"),
    );

    // Abrir confirmação na segunda rotina fecha a primeira.
    deleteBtns[1].fire("click");
    await flush();
    banners = page.find(".hub-confirm-banner");
    assert.equal(banners.length, 1, "apenas um banner aberto por vez");
    assert.match(banners[0].textContent, /rotina-beta/);

    // Escape fecha o banner e devolve o foco ao botão original sem excluir.
    document.activeElement.fire("keydown", { key: "Escape" });
    assert.equal(page.find(".hub-confirm-banner").length, 0);
    assert.equal(document.activeElement, deleteBtns[1]);
    assert.equal(calls.filter(([c]) => c === "rotinas_apagar").length, 0);

    // Confirmar exclusão chama rotinas_apagar e atualiza a lista.
    deleteBtns[1].fire("click");
    const confirmBtn = page
      .find(".hub-confirm-banner")[0]
      .find("button")
      .find((b) => b.textContent === "Confirmar exclusão");
    assert.ok(confirmBtn);
    confirmBtn.fire("click");
    await flush();
    assert.deepEqual(calls.at(-1), ["rotinas_apagar", { id: "r2" }]);
    assert.doesNotMatch(page.textContent, /rotina-beta/);
    assert.match(page.textContent, /rotina-alfa/);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("rotina com whatsapp_preparar_rascunho mostra a prévia somente leitura no passo e há só uma seção de propostas", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "proativo_propostas") return [];
    return view({
      rotinas: [
        rotina({
          id: "r-wa",
          nome: "Resposta semanal: Ana Sintetica",
          passos: [
            {
              ferramenta: "whatsapp_preparar_rascunho",
              descricao: "Prepara rascunho local.",
              risco: "low",
              argumentos: { chat_id: "c123", msg_id: "r3" },
              previa:
                "Para Ana Sintetica: “Bom dia! Segue o link da reunião semanal.”",
            },
          ],
          horario: { hora: 9, minuto: 30, dias: [0] },
        }),
      ],
      propostas: [],
    });
  };
  try {
    const page = root();
    await rotinasPage(page, makeCtx());
    await flush();
    assert.match(page.textContent, /Preparar rascunho no WhatsApp/);
    assert.match(
      page.textContent,
      /Para Ana Sintetica: “Bom dia! Segue o link da reunião semanal\.”/,
    );
    const headings = page
      .find("h2")
      .filter((h) => /proposta/i.test(h.textContent));
    assert.equal(headings.length, 1, "apenas uma seção de propostas de rotina");
    assert.equal(headings[0].textContent, "Propostas de rotina");
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("inspetor Master-Detail abre ao clicar em Editar, foca o nome, fecha com Escape e confirma rascunho sujo", async () => {
  internals.invoke = async (cmd) =>
    cmd.startsWith("plugin:")
      ? undefined
      : view({
          vigias: [],
          ferramentas: [
            {
              id: "brilho",
              descricao: "Ajusta o brilho",
              risco: "low",
              esquema: { campos: [] },
            },
            {
              id: "desligar",
              descricao: "Desliga o computador",
              risco: "high",
              esquema: { campos: [] },
            },
          ],
          maxNome: 80,
          maxPassos: 8,
        });
  try {
    const page = root();
    await rotinasPage(page, makeCtx());
    await flush();

    // Fechado por padrão: nenhuma coluna de inspetor ociosa.
    const workspace = page.find(".rotinas-workspace")[0];
    assert.equal(workspace.classList.contains("has-inspector"), false);
    const inspector = page.find(".rotinas-inspector")[0];
    assert.equal(inspector.hidden, true);

    // Abre clicando em Editar na rotina existente.
    const editBtn = page.find("button").find((b) => b.textContent === "Editar");
    assert.ok(editBtn);
    editBtn.fire("click");
    await flush();

    assert.equal(workspace.classList.contains("has-inspector"), true);
    assert.equal(inspector.hidden, false);
    assert.equal(page.find(".is-editing").length, 1);

    const nameInput = page
      .find("input")
      .find((i) => i.getAttribute("aria-label") === "Nome da rotina");
    assert.ok(nameInput);
    assert.equal(document.activeElement, nameInput);

    // Escape em rascunho limpo fecha e devolve o foco ao botão Editar.
    const shell = page.find(".rotinas-inspector-shell")[0];
    shell.fire("keydown", { key: "Escape" });
    await flush();
    assert.equal(workspace.classList.contains("has-inspector"), false);
    assert.equal(inspector.hidden, true);
    assert.equal(document.activeElement, editBtn);

    // Reabre, suja o nome e pressiona Escape: exige confirmação de descarte.
    editBtn.fire("click");
    await flush();
    const dirtyInput = page
      .find("input")
      .find((i) => i.getAttribute("aria-label") === "Nome da rotina");
    dirtyInput.value = "modo-teste-editado";
    dirtyInput.fire("input");
    page.find(".rotinas-inspector-shell")[0].fire("keydown", { key: "Escape" });
    await flush();
    assert.match(page.textContent, /Descartar rascunho\?/);
    assert.equal(inspector.hidden, false);

    // Clicar em Descartar fecha e restaura o foco.
    inspector
      .find("button")
      .find((b) => b.textContent === "Descartar")
      .fire("click");
    await flush();
    assert.equal(inspector.hidden, true);
    assert.equal(document.activeElement, editBtn);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("quando cerebroDisponivel é falso, a caixa por frase não aparece e o construtor manual continua disponível", async () => {
  internals.invoke = async (cmd) =>
    cmd.startsWith("plugin:")
      ? undefined
      : view({ rotinas: [], propostas: [], cerebroDisponivel: false });
  try {
    const page = root();
    await rotinasPage(page, makeCtx());
    await flush();
    assert.equal(page.find(".rotinas-composer").length, 0);
    assert.doesNotMatch(page.textContent, /Criar rotina por frase/);
    assert.ok(page.find("button").some((b) => b.textContent === "Nova rotina"));
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("caixa por frase trata ready, needsMore, refused e notRoutine; Salvar mostra Desfazer e Desfazer apaga a rotina criada", async () => {
  const calls = [];
  const ferramentas = [
    {
      id: "audio",
      descricao: "Volume",
      risco: "low",
      esquema: {
        type: "object",
        properties: {
          acao: {
            type: "string",
            enum: ["definir_volume", "silenciar", "reativar_som"],
          },
          nivel: { type: "integer", minimum: 0, maximum: 100 },
        },
        required: ["acao"],
      },
    },
    {
      id: "apps",
      descricao: "Abrir aplicativo",
      risco: "low",
      esquema: {
        type: "object",
        properties: {
          acao: { type: "string", enum: ["abrir"] },
          nome: { type: "string", minLength: 1, maxLength: 64 },
        },
        required: ["acao"],
      },
    },
  ];
  let lista = [];
  let fraseResposta = {
    kind: "needsMore",
    mensagem: "Quando você quer que essa rotina rode?",
  };
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "rotinas_ler_frase") return fraseResposta;
    if (cmd === "rotinas_salvar") {
      const nova = {
        id: "rt-nova",
        nome: args.entrada.nome,
        passos: args.entrada.passos.map((p) =>
          passo(p.ferramenta, "low", p.argumentos),
        ),
        horario: args.entrada.horario ?? null,
        vigia: args.entrada.vigia ?? null,
        aprovada: false,
        impressao: "imp-nova",
        erro: null,
        ultima: null,
      };
      lista = [...lista, nova];
      return view({
        rotinas: lista,
        propostas: [],
        ferramentas,
        vigias: [],
        cerebroDisponivel: true,
      });
    }
    if (cmd === "rotinas_apagar") {
      lista = lista.filter((r) => r.id !== args.id);
      return view({
        rotinas: lista,
        propostas: [],
        ferramentas,
        vigias: [],
        cerebroDisponivel: true,
      });
    }
    return view({
      rotinas: lista,
      propostas: [],
      ferramentas,
      vigias: [],
      cerebroDisponivel: true,
    });
  };
  try {
    const page = root();
    await rotinasPage(page, makeCtx());
    await flush();

    assert.equal(page.find(".rotinas-composer").length, 1);
    const input = page.find(".rotinas-composer-input")[0];
    const readBtn = page
      .find("button")
      .find((b) => b.textContent === "Ler rotina");
    assert.ok(input);
    assert.ok(readBtn);

    // 1. needsMore
    input.value = "Ajustar volume para 30%";
    readBtn.fire("click");
    await flush();
    assert.deepEqual(calls.at(-1), [
      "rotinas_ler_frase",
      { frase: "Ajustar volume para 30%" },
    ]);
    assert.match(page.textContent, /Quando você quer que essa rotina rode\?/);

    // 2. refused
    fraseResposta = {
      kind: "refused",
      motivo: "O Lumen não aceita repetições como “a cada 5 minutos”.",
    };
    input.value = "A cada 5 minutos, abrir Outlook";
    readBtn.fire("click");
    await flush();
    assert.match(page.textContent, /a cada 5 minutos/);

    // 3. notRoutine
    fraseResposta = {
      kind: "notRoutine",
      mensagem: "Isso não parece uma rotina.",
    };
    input.value = "Qual a previsão do tempo?";
    readBtn.fire("click");
    await flush();
    assert.match(page.textContent, /Isso não parece uma rotina\./);

    // 4. ready -> preenche o construtor sem salvar
    fraseResposta = {
      kind: "ready",
      rascunho: {
        nome: "Início da semana",
        passos: [
          {
            ferramenta: "audio",
            argumentos: { acao: "definir_volume", nivel: 30 },
          },
          {
            ferramenta: "apps",
            argumentos: { acao: "abrir", nome: "Outlook" },
          },
        ],
        horario: { hora: 9, minuto: 0, dias: [0] },
        vigia: null,
      },
    };
    input.value = "Toda segunda às 9h, ajustar volume para 30% e abrir Outlook";
    readBtn.fire("click");
    await flush();
    assert.match(
      page.textContent,
      /Pronta para revisar · nada foi salvo ainda/,
    );
    assert.match(page.textContent, /Revisar rotina antes de salvar/);
    assert.match(
      page.textContent,
      /Seg às 09:00: volume em 30%, abrir Outlook/,
    );
    assert.equal(
      calls.filter(([c]) => c === "rotinas_salvar").length,
      0,
      "ler frase nunca salva sozinho",
    );

    // 5. Salvar -> mostra barra inline Desfazer
    page
      .find("button")
      .find((b) => b.textContent === "Salvar")
      .fire("click");
    await flush();
    assert.equal(calls.filter(([c]) => c === "rotinas_salvar").length, 1);
    assert.equal(page.find(".rotinas-undo-bar").length, 1);
    assert.match(
      page.textContent,
      /Rotina “Início da semana” salva \(aguardando aprovação\)\./,
    );

    // 6. Desfazer -> chama rotinas_apagar com o ID recém-criado e limpa a lista
    page
      .find(".rotinas-undo-bar")[0]
      .find("button")
      .find((b) => b.textContent === "Desfazer")
      .fire("click");
    await flush();
    assert.deepEqual(calls.at(-1), ["rotinas_apagar", { id: "rt-nova" }]);
    assert.equal(page.find(".rotinas-undo-bar").length, 0);
    assert.match(
      page.textContent,
      /Nenhuma rotina ainda\. Nada roda sozinho\./,
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("inspetor estreito (<=980px) ativa createModalHost com dialog/inert, prende Tab, prioriza Escape sem duplicar, reage ao resize e limpa em onLeave", async () => {
  const prevMatchMedia = window.matchMedia;
  const mediaListeners = [];
  let narrowMatches = true;
  window.matchMedia = (query) => {
    const isNarrowQuery = query === "(max-width: 980px)";
    return {
      get matches() {
        return isNarrowQuery ? narrowMatches : false;
      },
      media: query,
      addEventListener: (type, fn) => {
        if (isNarrowQuery && type === "change") mediaListeners.push(fn);
      },
      removeEventListener: (type, fn) => {
        if (isNarrowQuery && type === "change") {
          const idx = mediaListeners.indexOf(fn);
          if (idx !== -1) mediaListeners.splice(idx, 1);
        }
      },
    };
  };

  internals.invoke = async (cmd) =>
    cmd.startsWith("plugin:")
      ? undefined
      : view({
          vigias: [],
          ferramentas: [
            {
              id: "brilho",
              descricao: "Ajusta o brilho",
              risco: "low",
              esquema: { campos: [] },
            },
            {
              id: "desligar",
              descricao: "Desliga o computador",
              risco: "high",
              esquema: { campos: [] },
            },
          ],
          maxNome: 80,
          maxPassos: 8,
        });

  // Simula o shell do Hub envolvendo a página + live region em document.body.
  const shell = document.createElement("div");
  shell.className = "hub";
  const skipLink = document.createElement("a");
  skipLink.className = "hub-skip-link";
  const sidebar = document.createElement("div");
  sidebar.className = "hub-drawer-dialog";
  const mainPanel = document.createElement("main");
  const topbar = document.createElement("header");
  topbar.className = "hub-topbar";
  const scroll = document.createElement("div");
  scroll.className = "hub-scroll";
  const page = document.createElement("div");
  scroll.append(page);
  mainPanel.append(topbar, scroll);
  shell.append(skipLink, sidebar, mainPanel);
  const liveRegion = document.createElement("div");
  liveRegion.setAttribute("data-live-region", "polite");
  document.body.append(shell, liveRegion);

  try {
    const ctx = makeCtx();
    await rotinasPage(page, ctx);
    await flush();

    const inspector = page.find(".rotinas-inspector")[0];
    const backdrop = page.find(".rotinas-inspector-backdrop")[0];
    const mainCol = page.find(".rotinas-main")[0];
    const pageHero = page.children[0];

    assert.equal(backdrop.getAttribute("aria-hidden"), "true");
    assert.equal(inspector.getAttribute("role"), "region");
    assert.equal(inspector.getAttribute("aria-modal"), null);

    // 1. Abrir no modo estreito ativa modal dialog e isola fundo e irmãos do shell.
    const editBtn = page.querySelector('[data-focus-key="rotina-r1-edit"]');
    assert.ok(editBtn);
    editBtn.fire("click");
    await flush();

    assert.equal(inspector.hidden, false);
    assert.equal(inspector.getAttribute("role"), "dialog");
    assert.equal(inspector.getAttribute("aria-modal"), "true");
    assert.ok(inspector.getAttribute("aria-label"));
    for (const target of [mainCol, pageHero, topbar, skipLink, sidebar]) {
      assert.equal(target.hasAttribute("inert"), true);
      assert.equal(target.getAttribute("aria-hidden"), "true");
    }
    assert.equal(
      liveRegion.hasAttribute("inert"),
      false,
      "live region global não deve ficar inert",
    );

    // 2. Tab e Shift+Tab dão a volta dentro do inspetor.
    const focusables = inspector
      .find("button")
      .filter((b) => !b.disabled && !b.hidden);
    const closeBtn = inspector.find(".rotinas-inspector-close")[0];
    const cancelFooterBtn = inspector.querySelector(
      '[data-focus-key="rotina-form-cancel"]',
    );
    assert.ok(closeBtn);
    assert.ok(cancelFooterBtn);
    assert.ok(focusables.length >= 2);

    cancelFooterBtn.focus();
    const tabForward = cancelFooterBtn.fire("keydown", { key: "Tab" });
    assert.equal(tabForward.defaultPrevented, true);
    assert.equal(document.activeElement, closeBtn);

    const tabBackward = closeBtn.fire("keydown", {
      key: "Tab",
      shiftKey: true,
    });
    assert.equal(tabBackward.defaultPrevented, true);
    assert.equal(document.activeElement, cancelFooterBtn);

    // 3. Prioridade de Escape sem disparar duas vezes: picker -> descarte -> fechar.
    const nameInput = inspector.querySelector(
      '[data-focus-key="rotina-form-name"]',
    );
    nameInput.value = "modo-teste-alterado";
    nameInput.fire("input");

    const pickerToggle = inspector.querySelector(
      '[data-focus-key="rotina-step-picker-toggle"]',
    );
    assert.ok(pickerToggle);
    pickerToggle.focus();
    pickerToggle.fire("click");
    await flush();
    assert.equal(
      inspector
        .querySelector('[data-focus-key="rotina-step-picker-toggle"]')
        .getAttribute("aria-expanded"),
      "true",
    );

    // 1º Escape fecha só o picker (não abre confirmação de descarte).
    document.activeElement.fire("keydown", { key: "Escape" });
    await flush();
    const closedToggle = inspector.querySelector(
      '[data-focus-key="rotina-step-picker-toggle"]',
    );
    assert.equal(closedToggle.getAttribute("aria-expanded"), "false");
    assert.equal(document.activeElement, closedToggle);
    assert.doesNotMatch(inspector.textContent, /Descartar rascunho\?/);
    assert.equal(inspector.hidden, false);

    // 2º Escape abre confirmação de descarte (rascunho sujo).
    document.activeElement.fire("keydown", { key: "Escape" });
    await flush();
    assert.match(inspector.textContent, /Descartar rascunho\?/);
    assert.equal(inspector.hidden, false);

    // 3º Escape fecha a confirmação de descarte sem fechar o inspetor.
    document.activeElement.fire("keydown", { key: "Escape" });
    await flush();
    assert.doesNotMatch(inspector.textContent, /Descartar rascunho\?/);
    assert.equal(inspector.hidden, false);

    // 4. Resize ao vivo >980px desativa o modal preservando o rascunho não salvo.
    narrowMatches = false;
    for (const fn of [...mediaListeners]) fn({ matches: false });
    assert.equal(inspector.hidden, false);
    assert.equal(inspector.getAttribute("role"), "region");
    assert.equal(inspector.getAttribute("aria-modal"), null);
    assert.equal(
      inspector
        .querySelector('[data-focus-key="rotina-form-name"]')
        .getAttribute("value"),
      "modo-teste-alterado",
    );
    for (const target of [mainCol, pageHero, topbar, skipLink, sidebar]) {
      assert.equal(target.hasAttribute("inert"), false);
      assert.equal(target.getAttribute("aria-hidden"), null);
    }

    // 5. Resize de volta para <=980px com foco fora do inspetor traz foco de volta para dentro.
    editBtn.focus();
    assert.equal(document.activeElement, editBtn);
    narrowMatches = true;
    for (const fn of [...mediaListeners]) fn({ matches: true });
    assert.equal(inspector.getAttribute("role"), "dialog");
    assert.equal(inspector.getAttribute("aria-modal"), "true");
    assert.equal(mainCol.hasAttribute("inert"), true);
    assert.equal(
      inspector.contains(document.activeElement),
      true,
      "foco não pode ficar preso em container inert após resize para estreito",
    );
    assert.equal(
      inspector
        .querySelector('[data-focus-key="rotina-form-name"]')
        .getAttribute("value"),
      "modo-teste-alterado",
    );

    // 6. ctx.onLeave remove o listener de matchMedia e desativa o modal host.
    assert.equal(mediaListeners.length, 1);
    ctx.onLeave();
    assert.equal(mediaListeners.length, 0);
    assert.equal(inspector.getAttribute("role"), "region");
    assert.equal(inspector.getAttribute("aria-modal"), null);
    for (const target of [mainCol, pageHero, topbar, skipLink, sidebar]) {
      assert.equal(target.hasAttribute("inert"), false);
      assert.equal(target.getAttribute("aria-hidden"), null);
    }
  } finally {
    window.matchMedia = prevMatchMedia;
    internals.invoke = originalInvoke;
    document.body.childNodes = document.body.childNodes.filter(
      (n) => n !== shell && n !== liveRegion,
    );
  }
});

test("caixa por frase devolve foco ao input ao fechar; cartões expõem aria-current/aria-expanded e picker preserva foco", async () => {
  const ferramentas = [
    {
      id: "audio",
      descricao: "Volume",
      risco: "low",
      esquema: {
        type: "object",
        properties: {
          acao: { type: "string", enum: ["definir_volume"] },
          nivel: { type: "integer", minimum: 0, maximum: 100 },
        },
        required: ["acao"],
      },
    },
  ];
  const r1 = rotina({
    id: "r1",
    nome: "rotina-um",
    passos: [passo("audio", "low", { acao: "definir_volume", nivel: 30 })],
  });
  const r2 = rotina({
    id: "r2",
    nome: "rotina-dois",
    passos: [passo("audio", "low", { acao: "definir_volume", nivel: 40 })],
  });
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "rotinas_ler_frase") {
      return {
        kind: "ready",
        rascunho: {
          nome: "Som baixo",
          passos: [
            {
              ferramenta: "audio",
              argumentos: { acao: "definir_volume", nivel: 25 },
            },
          ],
          horario: { hora: 9, minuto: 0, dias: [0] },
          vigia: null,
        },
      };
    }
    if (cmd === "rotinas_salvar") {
      return view({
        rotinas: [r1, r2],
        propostas: [],
        ferramentas,
        vigias: [],
        cerebroDisponivel: true,
      });
    }
    return view({
      rotinas: [r1, r2],
      propostas: [],
      ferramentas,
      vigias: [],
      cerebroDisponivel: true,
    });
  };

  try {
    const page = root();
    await rotinasPage(page, makeCtx());
    await flush();

    // 1. Cartões e botões Editar começam sem aria-current e com aria-expanded="false".
    const card1 = page.querySelector('[data-routine-id="r1"]');
    const card2 = page.querySelector('[data-routine-id="r2"]');
    const edit1 = page.querySelector('[data-focus-key="rotina-r1-edit"]');
    const edit2 = page.querySelector('[data-focus-key="rotina-r2-edit"]');
    assert.equal(card1.getAttribute("aria-current"), null);
    assert.equal(card2.getAttribute("aria-current"), null);
    assert.equal(edit1.getAttribute("aria-expanded"), "false");
    assert.equal(edit2.getAttribute("aria-expanded"), "false");

    // 2. Abrir edição de r1 marca aria-current="true" em r1 e aria-expanded="true" no Editar de r1.
    edit1.fire("click");
    await flush();
    assert.equal(card1.getAttribute("aria-current"), "true");
    assert.equal(edit1.getAttribute("aria-expanded"), "true");
    assert.equal(card2.getAttribute("aria-current"), null);
    assert.equal(edit2.getAttribute("aria-expanded"), "false");

    // 3. Alternar picker mantém data-focus-key="rotina-step-picker-toggle", aria-expanded e foco.
    const toggleBtn = page.querySelector(
      '[data-focus-key="rotina-step-picker-toggle"]',
    );
    assert.ok(toggleBtn);
    assert.equal(toggleBtn.getAttribute("aria-expanded"), "false");
    toggleBtn.focus();
    toggleBtn.fire("click");
    await flush();
    const expandedBtn = page.querySelector(
      '[data-focus-key="rotina-step-picker-toggle"]',
    );
    assert.ok(expandedBtn);
    assert.equal(expandedBtn.getAttribute("aria-expanded"), "true");
    assert.equal(document.activeElement, expandedBtn);

    expandedBtn.fire("click");
    await flush();
    const collapsedBtn = page.querySelector(
      '[data-focus-key="rotina-step-picker-toggle"]',
    );
    assert.ok(collapsedBtn);
    assert.equal(collapsedBtn.getAttribute("aria-expanded"), "false");
    assert.equal(document.activeElement, collapsedBtn);

    // 4. Salvar limpa aria-current e aria-expanded.
    page.querySelector('[data-focus-key="rotina-form-save"]').fire("click");
    await flush();
    const savedCard1 = page.querySelector('[data-routine-id="r1"]');
    const savedEdit1 = page.querySelector('[data-focus-key="rotina-r1-edit"]');
    assert.equal(savedCard1.getAttribute("aria-current"), null);
    assert.equal(savedEdit1.getAttribute("aria-expanded"), "false");

    // 5. Abrir a partir da caixa por frase e fechar devolve o foco ao input da frase.
    const composerInput = page.querySelector(
      '[data-focus-key="rotina-composer-input"]',
    );
    assert.ok(composerInput);
    composerInput.value = "Toda segunda às 9h, ajustar volume para 25%";
    page
      .find("button")
      .find((b) => b.textContent === "Ler rotina")
      .fire("click");
    await flush();

    // Descarta a revisão recém-aberta -> foco volta para o input da frase (e não rotina-new).
    const inspector = page.find(".rotinas-inspector")[0];
    inspector
      .querySelector('[data-focus-key="rotina-form-cancel"]')
      .fire("click");
    await flush();
    const discardBtn = inspector
      .find("button")
      .find((b) => b.textContent === "Descartar");
    if (discardBtn) {
      discardBtn.fire("click");
      await flush();
    }
    assert.equal(inspector.hidden, true);
    assert.equal(document.activeElement, composerInput);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("ultimaLabel diferencia todos os códigos de parada, mostra categoria higienizada e horário local", () => {
  const emMs = Date.UTC(2026, 11, 18, 12, 30);
  const esperadoQuando = new Date(emMs).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

  assert.equal(
    rotinas.ultimaLabel({ emMs, fim: "concluida", passo: null }),
    `Última execução: concluída · ${esperadoQuando}`,
  );
  assert.equal(
    rotinas.ultimaLabel({
      emMs,
      fim: "falhou",
      passo: 2,
      erroCategoria: "permissao_negada",
    }),
    `Última execução: parou no passo 2 (permissão negada) · ${esperadoQuando}`,
  );
  assert.equal(
    rotinas.ultimaLabel({
      emMs,
      fim: "falhou",
      passo: 1,
      erroCategoria: "valor_desconhecido_nao_higienizado",
    }),
    `Última execução: parou no passo 1 · ${esperadoQuando}`,
    "categorias fora da lista fixa nunca ecoam texto arbitrário",
  );

  const paradas = [
    ["pausada", "Última execução: pausada"],
    ["cancelada", "Última execução: cancelada"],
    ["prazo", "Última execução: tempo esgotado"],
    ["iguais", "Última execução: parou por respostas repetidas"],
    ["teto", "Última execução: atingiu o limite de rodadas"],
    ["nao_rodou", "Última execução: não rodou"],
  ];
  const textos = new Set();
  for (const [fim, esperado] of paradas) {
    const label = rotinas.ultimaLabel({ emMs, fim, passo: null });
    assert.equal(label, `${esperado} · ${esperadoQuando}`);
    textos.add(label);
  }
  assert.equal(textos.size, 6, "todos os seis códigos de parada são distintos");

  assert.equal(
    rotinas.ultimaLabel({
      emMs,
      fim: "nao_rodou",
      passo: null,
      erroCategoria: "nao_aprovada",
    }),
    `Última execução: não rodou (aguardando aprovação) · ${esperadoQuando}`,
  );
});

test("cartão da rotina no Hub renderiza horário local, motivo da parada e categoria de falha", async () => {
  const emMs = Date.UTC(2026, 11, 18, 14, 15);
  const esperadoQuando = new Date(emMs).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "proativo_propostas") return [];
    return view({
      rotinas: [
        rotina({
          id: "r-falhou",
          nome: "Vigia CI",
          aprovada: true,
          ultima: {
            emMs,
            fim: "falhou",
            passo: 2,
            erroCategoria: "tempo_esgotado",
          },
        }),
        rotina({
          id: "r-prazo",
          nome: "Checagem matinal",
          aprovada: true,
          ultima: {
            emMs,
            fim: "prazo",
            passo: null,
          },
        }),
      ],
      propostas: [],
    });
  };
  try {
    const page = root();
    await rotinasPage(page, makeCtx());
    await flush();
    const cardFalhou = page.querySelector('[data-routine-id="r-falhou"]');
    const cardPrazo = page.querySelector('[data-routine-id="r-prazo"]');
    assert.ok(cardFalhou);
    assert.ok(cardPrazo);
    assert.ok(
      cardFalhou.textContent.includes(
        `Última execução: parou no passo 2 (tempo limite esgotado) · ${esperadoQuando}`,
      ),
      cardFalhou.textContent,
    );
    assert.ok(
      cardPrazo.textContent.includes(
        `Última execução: tempo esgotado · ${esperadoQuando}`,
      ),
      cardPrazo.textContent,
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("ultimaLabel exibe horário perdido hoje em pt-BR para fim=perdida", () => {
  const emMs = new Date(2026, 11, 20, 8, 10, 0).getTime();
  const label = rotinas.ultimaLabel({
    emMs,
    fim: "perdida",
    passo: null,
    erroCategoria: null,
  });
  assert.match(label, /^Última execução: horário perdido hoje · /);
});

test("salvar rotina deduplica cliques e Ctrl+Enter/Cmd+Enter, bloqueia cancelar durante envio e recupera de erro", async () => {
  const calls = [];
  const ferramentas = [
    {
      id: "brilho",
      descricao: "Ajusta o brilho",
      risco: "low",
      esquema: { campos: [] },
    },
    {
      id: "desligar",
      descricao: "Desliga o computador",
      risco: "high",
      esquema: { campos: [] },
    },
  ];
  let saveCalls = 0;
  let resolveFirst;
  let rejectFirst;
  let resolveSecond;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return originalInvoke(cmd, args);
    calls.push([cmd, args]);
    if (cmd === "rotinas_salvar") {
      saveCalls += 1;
      if (saveCalls === 1) {
        return await new Promise((resolve, reject) => {
          resolveFirst = resolve;
          rejectFirst = reject;
        });
      }
      return await new Promise((resolve) => {
        resolveSecond = resolve;
      });
    }
    return view({
      vigias: [],
      ferramentas,
      propostas: [],
      maxNome: 80,
      maxPassos: 8,
    });
  };
  try {
    const page = root();
    await rotinasPage(page, makeCtx());
    await flush();

    const editBtn = page.querySelector('[data-focus-key="rotina-r1-edit"]');
    assert.ok(editBtn);
    editBtn.fire("click");
    await flush();

    const inspector = page.find(".rotinas-inspector")[0];
    const shell = page.find(".rotinas-inspector-shell")[0];
    const saveBtn = inspector.querySelector(
      '[data-focus-key="rotina-form-save"]',
    );
    const cancelBtn = inspector.querySelector(
      '[data-focus-key="rotina-form-cancel"]',
    );
    assert.ok(saveBtn);
    assert.ok(cancelBtn);

    // Cliques repetidos + Ctrl+Enter + Cmd+Enter enquanto o salvamento está pendente geram apenas 1 IPC.
    saveBtn.fire("click");
    saveBtn.fire("click");
    shell.fire("keydown", { key: "Enter", ctrlKey: true });
    shell.fire("keydown", { key: "Enter", metaKey: true });
    await flush();

    assert.equal(calls.filter(([c]) => c === "rotinas_salvar").length, 1);
    assert.equal(saveBtn.disabled, true);
    assert.equal(saveBtn.getAttribute("aria-busy"), "true");

    // Cancelar e Escape ficam bloqueados enquanto o salvamento está em andamento.
    cancelBtn.fire("click");
    shell.fire("keydown", { key: "Escape" });
    await flush();
    assert.equal(inspector.hidden, false);
    assert.doesNotMatch(inspector.textContent, /Descartar rascunho\?/);

    // Erro limpa o estado de envio e reabilita o botão Salvar.
    rejectFirst("erro_ao_salvar");
    await flush();
    assert.equal(saveBtn.disabled, false);
    assert.equal(saveBtn.getAttribute("aria-busy"), null);
    assert.match(inspector.textContent, /erro_ao_salvar/);

    // Novo clique em Salvar funciona após recuperação de erro.
    saveBtn.fire("click");
    await flush();
    assert.equal(calls.filter(([c]) => c === "rotinas_salvar").length, 2);
    assert.equal(saveBtn.disabled, true);
    assert.equal(saveBtn.getAttribute("aria-busy"), "true");

    resolveSecond(
      view({
        vigias: [],
        ferramentas,
        propostas: [],
        maxNome: 80,
        maxPassos: 8,
      }),
    );
    await flush();
    assert.equal(inspector.hidden, true);
    assert.equal(resolveFirst !== undefined, true);
  } finally {
    hubDrafts.clear("rotinas.builder");
    internals.invoke = originalInvoke;
  }
});

test("resposta tardia de rotinas_salvar após ctx.onLeave não limpa rascunho, não muta DOM nem rouba foco", async () => {
  const ferramentas = [
    {
      id: "brilho",
      descricao: "Ajusta o brilho",
      risco: "low",
      esquema: { campos: [] },
    },
    {
      id: "desligar",
      descricao: "Desliga o computador",
      risco: "high",
      esquema: { campos: [] },
    },
  ];
  let resolveSave;
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "rotinas_salvar") {
      return await new Promise((resolve) => {
        resolveSave = resolve;
      });
    }
    return view({
      vigias: [],
      ferramentas,
      propostas: [],
      maxNome: 80,
      maxPassos: 8,
    });
  };
  const prevLocalStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  const mem = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => {
        mem.set(k, String(v));
      },
      removeItem: (k) => {
        mem.delete(k);
      },
    },
  });
  const externalBtn = document.createElement("button");
  externalBtn.textContent = "Outra aba";
  document.body.append(externalBtn);
  try {
    hubDrafts.clear("rotinas.builder");
    const page = root();
    const ctx = makeCtx();
    await rotinasPage(page, ctx);
    await flush();

    page.querySelector('[data-focus-key="rotina-r1-edit"]').fire("click");
    await flush();

    const inspector = page.find(".rotinas-inspector")[0];
    const nameInput = inspector.querySelector(
      '[data-focus-key="rotina-form-name"]',
    );
    nameInput.value = "modo-teste-tardio";
    nameInput.fire("input");

    const saveBtn = inspector.querySelector(
      '[data-focus-key="rotina-form-save"]',
    );
    saveBtn.fire("click");
    await flush();
    assert.equal(saveBtn.disabled, true);

    // Usuário navega para outra página antes do IPC responder.
    externalBtn.focus();
    ctx.onLeave();
    const persistedBefore = hubDrafts.load("rotinas.builder");
    assert.ok(persistedBefore, "onLeave persiste o rascunho sujo");
    assert.equal(persistedBefore.nome, "modo-teste-tardio");

    // Resposta tardia chega depois do unmount.
    resolveSave(
      view({
        rotinas: [rotina({ id: "r1", nome: "modo-teste-tardio" })],
        vigias: [],
        ferramentas,
        propostas: [],
        maxNome: 80,
        maxPassos: 8,
      }),
    );
    await flush();

    // Rascunho preservado, inspetor/botão desconectados não mutados, foco não roubado.
    assert.deepEqual(hubDrafts.load("rotinas.builder"), persistedBefore);
    assert.equal(inspector.hidden, false);
    assert.equal(saveBtn.disabled, true);
    assert.equal(page.find(".rotinas-undo-bar").length, 0);
    assert.equal(document.activeElement, externalBtn);
  } finally {
    hubDrafts.clear("rotinas.builder");
    if (prevLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", prevLocalStorage);
    } else {
      delete globalThis.localStorage;
    }
    externalBtn.remove();
    internals.invoke = originalInvoke;
  }
});

test("rodar rotina bloqueia por ID mesmo após rotinas-changed, recupera de erro e silencia após ctx.onLeave", async () => {
  const calls = [];
  const r1 = rotina({ id: "r1", nome: "rotina-um", aprovada: true });
  const r2 = rotina({ id: "r2", nome: "rotina-dois", aprovada: true });
  const runDeferred = new Map();
  let r1RunCount = 0;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return originalInvoke(cmd, args);
    calls.push([cmd, args]);
    if (cmd === "rotinas_rodar") {
      if (args.id === "r1") r1RunCount += 1;
      return await new Promise((resolve, reject) => {
        runDeferred.set(`${args.id}:${args.id === "r1" ? r1RunCount : 1}`, {
          resolve,
          reject,
        });
      });
    }
    return view({ rotinas: [r1, r2], propostas: [] });
  };
  try {
    const page = root();
    const ctx = makeCtx();
    await rotinasPage(page, ctx);
    await flush();

    const runBtn1 = page.querySelector('[data-focus-key="rotina-r1-run"]');
    const runBtn2 = page.querySelector('[data-focus-key="rotina-r2-run"]');
    assert.ok(runBtn1);
    assert.ok(runBtn2);

    // Cliques repetidos em r1 geram apenas 1 chamada; r2 continua independente.
    runBtn1.fire("click");
    runBtn1.fire("click");
    runBtn2.fire("click");
    await flush();

    assert.deepEqual(
      calls.filter(([c]) => c === "rotinas_rodar"),
      [
        ["rotinas_rodar", { id: "r1" }],
        ["rotinas_rodar", { id: "r2" }],
      ],
    );
    assert.equal(runBtn1.disabled, true);
    assert.equal(runBtn1.getAttribute("aria-busy"), "true");
    assert.equal(runBtn2.disabled, true);
    assert.equal(runBtn2.getAttribute("aria-busy"), "true");

    // Evento rotinas-changed redesenha os cartões mantendo os botões em execução desabilitados.
    emit("rotinas-changed", {});
    await flush();
    const redrawnRun1 = page.querySelector('[data-focus-key="rotina-r1-run"]');
    const redrawnRun2 = page.querySelector('[data-focus-key="rotina-r2-run"]');
    assert.equal(redrawnRun1.disabled, true);
    assert.equal(redrawnRun1.getAttribute("aria-busy"), "true");
    assert.equal(redrawnRun2.disabled, true);
    assert.equal(redrawnRun2.getAttribute("aria-busy"), "true");

    // Falha em r1 mostra erro e reabilita o botão redesenhado.
    runDeferred.get("r1:1").reject("falha_execucao");
    await flush();
    assert.equal(redrawnRun1.disabled, false);
    assert.equal(redrawnRun1.getAttribute("aria-busy"), null);
    assert.match(page.textContent, /falha_execucao/);

    // Após recuperar do erro, r1 pode rodar novamente.
    redrawnRun1.fire("click");
    await flush();
    assert.equal(
      calls.filter(([c, a]) => c === "rotinas_rodar" && a.id === "r1").length,
      2,
    );
    runDeferred.get("r1:2").resolve("Execução concluída.");
    await flush();
    assert.match(page.textContent, /Execução concluída\./);

    // Após ctx.onLeave, resposta tardia de r2 não altera o relato nem o botão desconectado.
    const reportTextBeforeLeave = page.textContent;
    ctx.onLeave();
    runDeferred.get("r2:1").resolve("Relato tardio de r2");
    await flush();
    assert.equal(page.textContent, reportTextBeforeLeave);
    assert.doesNotMatch(page.textContent, /Relato tardio de r2/);
    assert.equal(redrawnRun2.disabled, true);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("ações de cartão de proposta e rotina bloqueiam cliques duplicados e recuperam de erro", async () => {
  const calls = [];
  const deferred = new Map();
  let currentPropostas = [
    {
      id: "pr-1",
      nome: "proposta-sintetica",
      passos: [passo("ping", "low")],
      horario: null,
      erro: null,
    },
  ];
  const r1 = rotina({ id: "r1", nome: "rotina-pendente", aprovada: false });
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return originalInvoke(cmd, args);
    calls.push([cmd, args]);
    if (
      cmd === "rotinas_proposta_aprovar" ||
      cmd === "rotinas_proposta_descartar" ||
      cmd === "rotinas_aprovar" ||
      cmd === "rotinas_apagar"
    ) {
      return await new Promise((resolve, reject) => {
        deferred.set(cmd, { resolve, reject });
      });
    }
    return view({ rotinas: [r1], propostas: currentPropostas });
  };
  try {
    const page = root();
    await rotinasPage(page, makeCtx());
    await flush();

    // 1. Proposta: aprovar bloqueia cliques repetidos e descarte concorrente; erro reabilita.
    const propApprove = page.querySelector(
      '[data-focus-key="rotina-proposta-pr-1-approve"]',
    );
    const propDiscard = page.querySelector(
      '[data-focus-key="rotina-proposta-pr-1-discard"]',
    );
    assert.ok(propApprove);
    assert.ok(propDiscard);
    propApprove.fire("click");
    propApprove.fire("click");
    propDiscard.fire("click");
    await flush();
    assert.equal(
      calls.filter(([c]) => c === "rotinas_proposta_aprovar").length,
      1,
    );
    assert.equal(
      calls.filter(([c]) => c === "rotinas_proposta_descartar").length,
      0,
    );
    assert.equal(propApprove.disabled, true);
    assert.equal(propApprove.getAttribute("aria-busy"), "true");
    assert.equal(propDiscard.disabled, true);

    deferred.get("rotinas_proposta_aprovar").reject("erro_proposta");
    await flush();
    assert.equal(propApprove.disabled, false);
    assert.equal(propApprove.getAttribute("aria-busy"), null);
    assert.equal(propDiscard.disabled, false);

    // Descartar proposta também deduplica.
    propDiscard.fire("click");
    propDiscard.fire("click");
    await flush();
    assert.equal(
      calls.filter(([c]) => c === "rotinas_proposta_descartar").length,
      1,
    );
    assert.equal(propDiscard.disabled, true);
    assert.equal(propDiscard.getAttribute("aria-busy"), "true");
    currentPropostas = [];
    deferred
      .get("rotinas_proposta_descartar")
      .resolve(view({ rotinas: [r1], propostas: [] }));
    await flush();

    // 2. Cartão de rotina: aprovar bloqueia duplicatas e apagar concorrente; erro reabilita.
    const approveBtn = page.querySelector(
      '[data-focus-key="rotina-r1-approve"]',
    );
    const deleteBtn = page.querySelector('[data-focus-key="rotina-r1-delete"]');
    assert.ok(approveBtn);
    assert.ok(deleteBtn);
    approveBtn.fire("click");
    approveBtn.fire("click");
    deleteBtn.fire("click");
    await flush();
    assert.equal(calls.filter(([c]) => c === "rotinas_aprovar").length, 1);
    assert.equal(page.find(".hub-confirm-banner").length, 0);
    assert.equal(approveBtn.disabled, true);
    assert.equal(approveBtn.getAttribute("aria-busy"), "true");
    assert.equal(deleteBtn.disabled, true);

    deferred.get("rotinas_aprovar").reject("erro_aprovar");
    await flush();
    assert.equal(approveBtn.disabled, false);
    assert.equal(approveBtn.getAttribute("aria-busy"), null);
    assert.equal(deleteBtn.disabled, false);

    // 3. Cartão de rotina: apagar confirmado bloqueia reabrir confirmação durante envio; erro reabilita.
    deleteBtn.fire("click");
    await flush();
    const confirmBtn = page
      .find(".hub-confirm-banner")[0]
      .find("button")
      .find((b) => b.textContent === "Confirmar exclusão");
    assert.ok(confirmBtn);
    confirmBtn.fire("click");
    deleteBtn.fire("click");
    await flush();
    assert.equal(calls.filter(([c]) => c === "rotinas_apagar").length, 1);
    assert.equal(page.find(".hub-confirm-banner").length, 0);
    assert.equal(deleteBtn.disabled, true);
    assert.equal(deleteBtn.getAttribute("aria-busy"), "true");

    deferred.get("rotinas_apagar").reject("erro_apagar");
    await flush();
    assert.equal(deleteBtn.disabled, false);
    assert.equal(deleteBtn.getAttribute("aria-busy"), null);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("rotinas-inspector narrow-viewport modal overrides desktop translateX animation and respects reduced motion", () => {
  const css = readFileSync(
    new URL("../src/hub/hub.css", import.meta.url),
    "utf8",
  );
  assert.match(
    css,
    /@keyframes\s+rotinas-inspector-modal-in\s*\{[\s\S]*?translate\(-50%,[\s\S]*?translate\(-50%,\s*-50%\)/,
    "hub.css must define rotinas-inspector-modal-in preserving -50%, -50% centering",
  );
  const media980 =
    css.match(
      /@media\s*\(max-width:\s*980px\)\s*\{[\s\S]*?\.rotinas-inspector:not\(\[hidden\]\)\s*\{([^}]*)\}/,
    )?.[1] ?? "";
  assert.ok(
    media980,
    "expected @media (max-width: 980px) .rotinas-inspector:not([hidden]) rule",
  );
  assert.match(
    media980,
    /animation:\s*rotinas-inspector-modal-in\b/,
    "narrow-viewport .rotinas-inspector:not([hidden]) must override desktop animation with rotinas-inspector-modal-in",
  );
  const reducedMotionBlocks = [
    ...css.matchAll(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/g,
    ),
  ].map((m) => m[1]);
  assert.ok(
    reducedMotionBlocks.some((b) =>
      /\.rotinas-inspector:not\(\[hidden\]\)\s*\{[^}]*animation:\s*none/s.test(
        b,
      ),
    ),
    "prefers-reduced-motion: reduce must disable animation on .rotinas-inspector:not([hidden])",
  );
});

test("falha inicial com a mesma causa em rotinas, propostas e missões mostra um único erro e recupera tudo ao tentar novamente", async () => {
  let failing = true;
  const calls = [];
  internals.invoke = async (cmd) => {
    calls.push(cmd);
    if (cmd === "plugin:event|listen") return 1;
    if (failing) throw new Error("Falha de conexão simulada");
    if (cmd === "rotinas_view") return view({ rotinas: [], propostas: [] });
    if (cmd === "proativo_missoes") return [];
    if (cmd === "proativo_propostas") return [];
    return null;
  };
  try {
    const page = document.createElement("div");
    await rotinasPage(page, makeCtx());
    await flush();

    const errCards = page.find(".hub-state-error");
    assert.equal(errCards.length, 1, "exibe um único cartão de erro");
    assert.match(errCards[0].textContent, /Falha ao falar com o aplicativo\./);

    const findByAnchor = (node, id) => {
      if (!node) return null;
      if (node.dataset?.anchor === id) return node;
      for (const child of node.children ?? []) {
        const hit = findByAnchor(child, id);
        if (hit) return hit;
      }
      return null;
    };
    const propostasEl = findByAnchor(page, "rotinas.propostas");
    const missoesEl = findByAnchor(page, "rotinas.missoes");
    assert.equal(
      propostasEl?.hidden,
      true,
      "oculta erro duplicado de propostas",
    );
    assert.equal(missoesEl?.hidden, true, "oculta erro duplicado de missões");

    failing = false;
    calls.length = 0;
    const retryBtn = errCards[0].find("button")[0];
    assert.ok(retryBtn, "botão de tentar novamente presente");
    retryBtn.fire("click");
    await flush();
    await flush();

    assert.ok(calls.includes("rotinas_view"), "recarrega rotinas");
    assert.ok(calls.includes("proativo_propostas"), "recarrega propostas");
    assert.ok(calls.includes("proativo_missoes"), "recarrega missões");
    assert.equal(page.find(".hub-state-error").length, 0);
    assert.equal(propostasEl?.hidden, false, "mostra propostas ao recuperar");
    assert.equal(missoesEl?.hidden, false, "mostra missões ao recuperar");
  } finally {
    internals.invoke = originalInvoke;
  }
});
