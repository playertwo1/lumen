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
    ["rotinas_view", "proativo_missoes", "proativo_propostas"],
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
