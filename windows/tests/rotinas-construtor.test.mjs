// Construtor de rotinas por cliques (J9b): a parte pura e a página, com dados sintéticos. Quem valida,
// aprova (impressão) e roda é o Rust; aqui se confere que os cliques geram o mesmo payload que o JSON
// equivalente gerava, a agenda por dias da semana, reordenar, remover, modelos e o selo de risco.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { flush, makeCtxFor } from "./helpers.mjs";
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

const c = await import("../src/core/rotinas-construtor.ts");
const rotinas = await import("../src/core/rotinas.ts");
const { rotinasPage } = await import("../src/hub/pages/rotinas.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);
setLanguage("pt-BR");

const esquemaAudio = {
  type: "object",
  properties: {
    acao: {
      type: "string",
      enum: ["ler", "definir_volume", "silenciar", "reativar_som"],
    },
    nivel: { type: "integer", minimum: 0, maximum: 100 },
  },
  required: ["acao"],
};
const esquemaApps = {
  type: "object",
  properties: {
    acao: { type: "string", enum: ["listar", "abrir"] },
    nome: { type: "string", minLength: 1, maxLength: 64 },
  },
  required: ["acao"],
};
const esquemaBrilho = {
  type: "object",
  properties: { nivel: { type: "integer", minimum: 0, maximum: 100 } },
  required: ["nivel"],
};
const vazio = { type: "object", properties: {} };
const ferramentas = [
  { id: "apps", descricao: "d", risco: "low", esquema: esquemaApps },
  { id: "audio", descricao: "d", risco: "low", esquema: esquemaAudio },
  { id: "bloquear_tela", descricao: "d", risco: "medium", esquema: vazio },
  { id: "brilho", descricao: "d", risco: "low", esquema: esquemaBrilho },
  { id: "desligar", descricao: "d", risco: "high", esquema: vazio },
  { id: "ping", descricao: "d", risco: "low", esquema: vazio },
];

const rascunho = (extra = {}) => ({
  ...c.rascunhoVazio(),
  nome: "manhã",
  quando: "dia",
  hora: "08:00",
  passos: [
    { ferramenta: "apps", argumentos: { acao: "abrir", nome: "Outlook" } },
    { ferramenta: "audio", argumentos: { acao: "definir_volume", nivel: 30 } },
  ],
  ...extra,
});

test("os cliques geram o mesmo payload que o JSON equivalente", () => {
  const json = rotinas.lerPassos(
    'apps {"acao":"abrir","nome":"Outlook"}\naudio {"acao":"definir_volume","nivel":30}',
  );
  assert.ok(json.ok);
  const entrada = c.montarEntrada(rascunho(), ferramentas);
  assert.deepEqual(entrada, {
    id: null,
    nome: "manhã",
    passos: json.passos,
    horario: { hora: 8, minuto: 0, ate: null },
    vigia: null,
  });
  assert.equal(
    JSON.stringify(entrada.passos),
    JSON.stringify(json.passos),
    "mesma ordem de chaves, mesma impressão",
  );
});

test("argumentos que a ação não usa ficam de fora do payload", () => {
  const d = rascunho({
    passos: [
      { ferramenta: "audio", argumentos: { acao: "silenciar", nivel: 77 } },
    ],
  });
  assert.deepEqual(c.montarEntrada(d, ferramentas).passos, [
    { ferramenta: "audio", argumentos: { acao: "silenciar" } },
  ]);
});

test("a agenda: todo dia, dias da semana, uma vez, vigia e só quando pedir", () => {
  assert.deepEqual(c.horarioDe(rascunho()), { hora: 8, minuto: 0, ate: null });
  assert.deepEqual(
    c.horarioDe(rascunho({ quando: "dia", ate: "2026-12-31" })),
    { hora: 8, minuto: 0, ate: "2026-12-31" },
  );
  assert.deepEqual(
    c.horarioDe(rascunho({ quando: "semana", dias: [4, 0, 2], hora: "18:30" })),
    { hora: 18, minuto: 30, ate: null, dias: [0, 2, 4] },
  );
  assert.deepEqual(
    c.horarioDe(rascunho({ quando: "uma_vez", data: "2026-12-20" })),
    { hora: 8, minuto: 0, ate: null, em: "2026-12-20" },
  );
  assert.equal(c.horarioDe(rascunho({ quando: "vigia", vigia: "v1" })), null);
  assert.equal(c.horarioDe(rascunho({ quando: "nenhum" })), null);
  assert.equal(
    c.montarEntrada(rascunho({ quando: "vigia", vigia: "v1" }), ferramentas)
      .vigia,
    "v1",
  );
  // Trocar de "quando" limpa o que só valia para o anterior.
  let d = c.escolherQuando(rascunho({ quando: "vigia", vigia: "v1" }), "dia");
  assert.equal(d.vigia, "");
  d = c.alternarDia(c.escolherQuando(d, "semana"), 2);
  d = c.alternarDia(c.alternarDia(d, 0), 2);
  assert.deepEqual(d.dias, [0]);
});

test("validar o rascunho antes de enviar", () => {
  const v = (d) => c.validarRascunho(d, ferramentas, 20);
  assert.equal(v(rascunho()), null);
  assert.match(v(rascunho({ nome: " " })), /nome/);
  assert.match(v(rascunho({ passos: [] })), /pelo menos um passo/);
  assert.match(v(rascunho({ quando: "semana", dias: [] })), /dia da semana/);
  assert.match(v(rascunho({ quando: "uma_vez", data: "" })), /data/);
  assert.match(v(rascunho({ quando: "vigia", vigia: "" })), /vigia/);
  assert.match(
    v(
      rascunho({
        passos: [
          { ferramenta: "apps", argumentos: { acao: "abrir", nome: " " } },
        ],
      }),
    ),
    /Nome do aplicativo/,
  );
  assert.match(
    v(rascunho({ passos: [{ ferramenta: "fantasma", argumentos: {} }] })),
    /não está disponível/,
  );
});

test("a prévia diz quando e o que faz", () => {
  assert.equal(
    c.previa(rascunho()),
    "Todo dia às 08:00: abrir Outlook, volume em 30%",
  );
  assert.equal(
    c.previa(rascunho({ quando: "semana", dias: [0, 2, 4] })),
    "Seg, qua e sex às 08:00: abrir Outlook, volume em 30%",
  );
  assert.equal(
    c.previa(
      rascunho({
        quando: "uma_vez",
        data: "2026-12-20",
        passos: [{ ferramenta: "desligar", argumentos: {} }],
      }),
    ),
    "Uma vez, em 20/12/2026 às 08:00: desligar o computador",
  );
  assert.equal(
    c.previa(rascunho({ quando: "nenhum", passos: [] })),
    "Só quando você pedir: nenhum passo ainda",
  );
});

test("reordenar e remover passos", () => {
  const p = ["a", "b", "c"];
  assert.deepEqual(c.moverPasso(p, 2, -1), ["a", "c", "b"]);
  assert.deepEqual(c.moverPasso(p, 0, 1), ["b", "a", "c"]);
  assert.deepEqual(c.moverPasso(p, 0, -1), p, "no começo não sobe");
  assert.deepEqual(c.moverPasso(p, 2, 1), p, "no fim não desce");
  assert.deepEqual(c.removerPasso(p, 1), ["a", "c"]);
  assert.deepEqual(p, ["a", "b", "c"], "não muda a lista original");
});

test("o formulário nasce do schema: slider, opções, texto, interruptor", () => {
  const audio = c.camposDe("audio", esquemaAudio);
  assert.deepEqual(
    audio.map((x) => [x.chave, x.tipo]),
    [
      ["acao", "opcoes"],
      ["nivel", "slider"],
    ],
  );
  assert.deepEqual(
    audio[0].opcoes.map((o) => o[0]),
    ["definir_volume", "silenciar", "reativar_som"],
    "leitura não é passo de rotina",
  );
  assert.deepEqual(
    c
      .camposVisiveis("audio", esquemaAudio, { acao: "silenciar" })
      .map((x) => x.chave),
    ["acao"],
  );
  assert.equal(
    c.camposDe("apps", esquemaApps).find((x) => x.chave === "nome").tipo,
    "texto",
  );
  const generico = c.camposDe("outra", {
    properties: {
      ligado: { type: "boolean" },
      x: { type: "integer", minimum: 1, maximum: 9 },
    },
    required: ["ligado"],
  });
  assert.deepEqual(
    generico.map((x) => x.tipo),
    ["interruptor", "numero"],
  );
  assert.deepEqual(c.argumentosIniciais("audio", esquemaAudio), {
    acao: "definir_volume",
    nivel: 30,
  });
  assert.deepEqual(c.argumentosIniciais("brilho", esquemaBrilho), {
    nivel: 50,
  });
  assert.deepEqual(c.lerNumeros("3, 5;x 7"), [3, 5, 7]);
});

test("o selo de risco vem do registro, não da tela", () => {
  assert.equal(c.seloRisco("high"), "pede clique na hora");
  assert.equal(c.seloRisco("low"), "");
  assert.equal(c.seloRisco(undefined), "");
});

test("os modelos preenchem o construtor e só usam ferramentas que existem", () => {
  const modelos = c.modelosDisponiveis(ferramentas);
  const foco = modelos.find((m) => m.id === "modo-foco");
  const d = c.aplicarModelo(foco);
  assert.equal(d.nome, "Modo foco");
  assert.equal(d.id, null, "modelo é rotina nova");
  assert.equal(c.validarRascunho(d, ferramentas, 20), null);
  assert.deepEqual(c.montarEntrada(d, ferramentas).passos, [
    { ferramenta: "audio", argumentos: { acao: "definir_volume", nivel: 20 } },
    { ferramenta: "brilho", argumentos: { nivel: 40 } },
  ]);
  const fim = c.aplicarModelo(modelos.find((m) => m.id === "fim-do-dia"));
  assert.equal(
    c.previa(fim),
    "Seg, ter, qua, qui e sex às 18:00: silenciar o som, bloquear a tela",
  );
  // Sem a ferramenta no registro, o modelo some.
  const sem = c.modelosDisponiveis(
    ferramentas.filter((f) => f.id !== "brilho"),
  );
  assert.ok(!sem.some((m) => m.id === "modo-foco"));
  assert.ok(MODELOS_TODOS_VALIDOS(c.MODELOS));
});

function MODELOS_TODOS_VALIDOS(lista) {
  return lista.every(
    (m) =>
      c.validarRascunho(
        c.aplicarModelo(m),
        [
          ...ferramentas,
          {
            id: "midia",
            risco: "low",
            esquema: {
              type: "object",
              properties: {
                acao: { type: "string", enum: ["tocar", "pausar"] },
              },
              required: ["acao"],
            },
          },
        ],
        20,
      ) === null,
  );
}

const rotinaSalva = (extra = {}) => ({
  id: "r1",
  nome: "manhã",
  passos: [
    {
      ferramenta: "apps",
      descricao: "d",
      risco: "low",
      argumentos: { acao: "abrir", nome: "Outlook" },
    },
    {
      ferramenta: "audio",
      descricao: "d",
      risco: "low",
      argumentos: { acao: "definir_volume", nivel: 30 },
    },
  ],
  horario: { hora: 8, minuto: 0, ate: null, dias: [0, 2] },
  vigia: null,
  aprovada: true,
  impressao: "imp1",
  erro: null,
  ultima: null,
  ...extra,
});

test("editar abre a rotina salva e muda o payload (a impressão do Rust muda, volta a aguardar aprovação)", () => {
  const salva = rotinaSalva();
  const d = c.rascunhoDe(salva);
  assert.equal(d.quando, "semana");
  assert.deepEqual(d.dias, [0, 2]);
  const igual = c.montarEntrada(d, ferramentas);
  assert.deepEqual(igual, {
    id: "r1",
    nome: "manhã",
    passos: salva.passos.map((p) => ({
      ferramenta: p.ferramenta,
      argumentos: p.argumentos,
    })),
    horario: { hora: 8, minuto: 0, ate: null, dias: [0, 2] },
    vigia: null,
  });
  const editada = c.montarEntrada({ ...d, hora: "09:15" }, ferramentas);
  assert.notDeepEqual(editada.horario, igual.horario);
  assert.deepEqual(
    c.rascunhoDe(
      rotinaSalva({ horario: { hora: 8, minuto: 0, em: "2026-12-20" } }),
    ).data,
    "2026-12-20",
  );
  assert.equal(
    c.rascunhoDe(rotinaSalva({ horario: null, vigia: "v9" })).quando,
    "vigia",
  );
  assert.equal(c.rascunhoDe(rotinaSalva({ horario: null })).quando, "nenhum");
});

test("os rótulos de agenda do cartão entendem dias da semana e uma vez", () => {
  assert.equal(
    rotinas.horarioLabel({ hora: 18, minuto: 0, dias: [0, 4] }),
    "seg, sex às 18:00",
  );
  assert.equal(
    rotinas.horarioLabel({ hora: 8, minuto: 5, em: "2026-12-20" }),
    "Uma vez, em 20/12/2026 às 08:05",
  );
});

const view = (extra = {}) => ({
  rotinas: [rotinaSalva({ aprovada: false })],
  propostas: [],
  ferramentas,
  maxPassos: 20,
  maxNome: 40,
  vigias: [],
  ...extra,
});

test("a página: sem editor de JSON, cartão com passos legíveis, Aprovar e Avançado", async () => {
  internals.invoke = async (cmd) =>
    cmd.startsWith("plugin:") ? undefined : view();
  const page = root();
  await rotinasPage(page, makeCtx());
  await flush();
  const text = page.textContent;
  assert.match(text, /manhã/);
  assert.match(text, /seg, qua às 08:00/);
  assert.match(text, /Abrir aplicativo: abrir Outlook/);
  assert.match(text, /Avançado/);
  assert.ok(page.find("button").some((b) => b.textContent === "Aprovar"));
  assert.equal(page.find("textarea").length, 0, "o editor de JSON saiu");
  internals.invoke = originalInvoke;
});

test("a página: editar e salvar manda a rotina com o mesmo conteúdo; modelo preenche e nada roda", async () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    return view();
  };
  const page = root();
  await rotinasPage(page, makeCtx());
  await flush();
  page
    .find("button")
    .find((b) => b.textContent === "Editar")
    .fire("click");
  assert.match(
    page.textContent,
    /Seg e qua às 08:00: abrir Outlook, volume em 30%/,
  );
  page
    .find("button")
    .find((b) => b.textContent === "Salvar")
    .fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "rotinas_salvar",
    { entrada: c.montarEntrada(c.rascunhoDe(rotinaSalva()), ferramentas) },
  ]);
  // Nova rotina por modelo: preenche, não salva sozinho.
  const antes = calls.length;
  page
    .find("button")
    .find((b) => b.textContent === "Nova rotina")
    .fire("click");
  page
    .find("button")
    .find((b) => b.textContent === "Modo foco")
    .fire("click");
  assert.match(
    page.textContent,
    /Só quando você pedir: volume em 20%, brilho em 40%/,
  );
  assert.equal(calls.length, antes, "escolher modelo não chama o backend");
  // O passo de risco alto mostra o selo, lido do registro.
  page
    .find("button")
    .find((b) => b.textContent === "+ Adicionar passo")
    .fire("click");
  assert.match(page.textContent, /pede clique na hora/);
  assert.ok(
    page.find("button").some((b) => b.textContent.includes("Testar conexão")),
  );
  internals.invoke = originalInvoke;
});

test("whatsapp_preparar_rascunho tem nome, ícone e resumo legível no catálogo", () => {
  assert.equal(
    c.nomeFerramenta("whatsapp_preparar_rascunho"),
    "Preparar rascunho no WhatsApp",
  );
  assert.equal(c.iconeFerramenta("whatsapp_preparar_rascunho"), "chat");
  assert.equal(
    c.resumoPasso({
      ferramenta: "whatsapp_preparar_rascunho",
      argumentos: { chat_id: "c123", msg_id: "m456" },
    }),
    "preparar rascunho local no quadro de conversas",
  );
  assert.equal(
    c.resumoPasso({
      ferramenta: "whatsapp_preparar_rascunho",
      argumentos: {},
    }),
    "preparar rascunho no WhatsApp",
  );
});

test("não há timer no construtor (D10: 0 % de CPU)", () => {
  const src = readFileSync(
    new URL("../src/core/rotinas-construtor.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(src, /setInterval|setTimeout|requestAnimationFrame/);
});

test("rascunhoDeFrase converte resposta ready para rascunho novo editável", () => {
  const semanal = c.rascunhoDeFrase({
    nome: "Início da semana",
    passos: [
      {
        ferramenta: "audio",
        argumentos: { acao: "definir_volume", nivel: 30 },
      },
      { ferramenta: "apps", argumentos: { acao: "abrir", nome: "Outlook" } },
    ],
    horario: { hora: 9, minuto: 0, dias: [0] },
    vigia: null,
  });
  assert.equal(semanal.id, null);
  assert.equal(semanal.nome, "Início da semana");
  assert.equal(semanal.quando, "semana");
  assert.equal(semanal.hora, "09:00");
  assert.deepEqual(semanal.dias, [0]);
  assert.equal(c.previa(semanal), "Seg às 09:00: volume em 30%, abrir Outlook");

  const umaVez = c.rascunhoDeFrase({
    nome: "Lembrete",
    passos: [{ ferramenta: "ping", argumentos: {} }],
    horario: { hora: 14, minuto: 30, em: "2026-12-20" },
  });
  assert.equal(umaVez.quando, "uma_vez");
  assert.equal(umaVez.data, "2026-12-20");

  const porVigia = c.rascunhoDeFrase({
    nome: "Alerta CI",
    passos: [{ ferramenta: "ping", argumentos: {} }],
    horario: null,
    vigia: "v1",
  });
  assert.equal(porVigia.quando, "vigia");
  assert.equal(porVigia.vigia, "v1");
});
