// Painel da memória no Hub (AP05a): o que o Lumen aprendeu, a origem e o motivo de cada item, o botão
// que esquece um item (manda o id opaco), "Esquecer tudo" com confirmação em dois cliques, e o
// bloqueio sem botão. Dados 100% sintéticos; quem lê e esquece é o Rust, com testes próprios em
// src-tauri/src/proativo/memoria_hub.rs.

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

const memoria = await import("../src/core/memoria.ts");
const { memoriaSecao } = await import("../src/hub/pages/memoria.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");

const MSG_BLOQUEADA =
  "Memória bloqueada: a chave do Windows não abre o arquivo. Nada foi apagado.";

const item = (extra = {}) => ({
  id: "mem-1a2b3c4d5e6f7a8b",
  rotulo: "Pessoa Sintetica A: reunião às dez",
  fonte: "fonte-sintetica",
  quandoMs: 1_800_000_000_000,
  origem: "declarado",
  tipo: "diaria",
  motivo: "você pediu para lembrar",
  ...extra,
});

const visao = (extra = {}) => ({
  bloqueada: false,
  itens: [item()],
  ...extra,
});

/**
 * Monta a seção com o Rust simulado. `visaoInicial` é a resposta de `proativo_memoria`; `respostas`
 * troca a resposta de um comando (por nome) quando o teste precisa.
 */
async function montar(visaoInicial, respostas = {}) {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd in respostas) return respostas[cmd](args);
    return visaoInicial;
  };
  const host = root();
  const secao = memoriaSecao(() => true);
  host.append(secao.el);
  await secao.reload();
  await flush();
  return { host, calls };
}

const botao = (host, rotulo) =>
  host.find("button").find((b) => b.textContent === rotulo);

const ultimo = (calls, cmd) => calls.filter((c) => c[0] === cmd).at(-1);

// ── Regras puras ──────────────────────────────────────────────────────────────

test("a visão só é aceita no formato que o Rust manda", () => {
  assert.equal(memoria.visaoMemoriaValida(visao()), true);
  assert.equal(memoria.visaoMemoriaValida(visao({ itens: [] })), true);
  assert.equal(memoria.visaoMemoriaValida({ itens: [] }), false);
  assert.equal(memoria.visaoMemoriaValida(null), false);
  assert.equal(
    memoria.visaoMemoriaValida(visao({ itens: [item({ origem: "outro" })] })),
    false,
  );
  assert.equal(
    memoria.visaoMemoriaValida(visao({ itens: [item({ tipo: "eterna" })] })),
    false,
  );
});

test("esquecer tudo só se oferece com o cofre aberto e algo para esquecer", () => {
  assert.equal(memoria.podeEsquecerTudo(visao()), true);
  assert.equal(memoria.podeEsquecerTudo(visao({ itens: [] })), false);
  assert.equal(
    memoria.podeEsquecerTudo(visao({ bloqueada: true, itens: [] })),
    false,
  );
});

test("origem e tipo têm rótulo em português", () => {
  assert.equal(memoria.origemLabel("declarado"), "Dito por você");
  assert.equal(memoria.origemLabel("inferido"), "Deduzido pelo Lumen");
  assert.equal(memoria.tipoLabel("temporaria"), "Temporária");
  assert.equal(memoria.tipoLabel("diaria"), "Diária");
  assert.equal(memoria.tipoLabel("permanente"), "Permanente");
});

// ── A seção no Hub ────────────────────────────────────────────────────────────

test("abrir só lê; cada item mostra origem, tipo, data e motivo, sem id interno", async () => {
  const { host, calls } = await montar(
    visao({
      itens: [
        item(),
        item({
          id: "mem-9f8e7d6c5b4a3210",
          rotulo: "Pessoa Sintetica B: almoço tarde",
          origem: "inferido",
          tipo: "temporaria",
          motivo: "fato isolado observado em 1 dia(s); ainda não é padrão",
        }),
      ],
    }),
  );
  const texto = host.textContent;
  assert.match(texto, /O que o Lumen lembra de você/);
  assert.match(texto, /Pessoa Sintetica A: reunião às dez/);
  assert.match(
    texto,
    /Dito por você · Diária · Aprendido em \d{2}\/\d{2}\/2027/,
  );
  assert.match(texto, /você pediu para lembrar/);
  assert.match(texto, /Deduzido pelo Lumen · Temporária/);
  assert.match(texto, /fato isolado observado em 1 dia\(s\)/);
  assert.doesNotMatch(
    texto,
    /mem-1a2b3c4d5e6f7a8b/,
    "o id opaco não aparece no texto",
  );
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["proativo_memoria"],
    "abrir só lê",
  );
});

test("esquecer um item manda o id opaco e refaz a lista", async () => {
  const b = item({
    id: "mem-9f8e7d6c5b4a3210",
    rotulo: "Pessoa Sintetica B: almoço tarde",
    origem: "inferido",
    tipo: "temporaria",
    motivo: "fato isolado observado em 1 dia(s); ainda não é padrão",
  });
  const { host, calls } = await montar(visao({ itens: [item(), b] }), {
    proativo_memoria_esquecer: () => visao({ itens: [b] }),
  });
  const esquecer = host
    .find("button")
    .filter((x) => x.textContent === "Esquecer");
  assert.equal(esquecer.length, 2, "um botão Esquecer por item");
  esquecer[0].fire("click");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_memoria_esquecer")[1], {
    id: "mem-1a2b3c4d5e6f7a8b",
  });
  assert.doesNotMatch(host.textContent, /Pessoa Sintetica A/);
  assert.match(host.textContent, /Pessoa Sintetica B/);
});

test("esquecer tudo pede confirmação em dois cliques; o primeiro não grava", async () => {
  const { host, calls } = await montar(visao(), {
    proativo_memoria_esquecer_tudo: () => visao({ itens: [] }),
  });
  botao(host, "Esquecer tudo").fire("click");
  await flush();
  assert.equal(
    ultimo(calls, "proativo_memoria_esquecer_tudo"),
    undefined,
    "o primeiro clique não grava",
  );
  const confirmar = botao(host, "Confirmar: esquecer tudo");
  assert.ok(confirmar, "a confirmação aparece");
  assert.match(
    host.textContent,
    /Esquecer tudo o que o Lumen aprendeu\? Não dá para desfazer\./,
  );
  confirmar.fire("click");
  await flush();
  assert.ok(
    ultimo(calls, "proativo_memoria_esquecer_tudo"),
    "o segundo clique manda o pedido",
  );
  assert.match(host.textContent, /Nada aprendido ainda\./);
});

test("bloqueada: a linha de bloqueio aparece e não há nenhum botão", async () => {
  const { host } = await montar(visao({ bloqueada: true, itens: [] }));
  assert.match(
    host.textContent,
    new RegExp(MSG_BLOQUEADA.replace(/[.]/g, "\\.")),
  );
  assert.equal(
    host.find("button").length,
    0,
    "sem botão de recomeçar, nem de esquecer",
  );
});

test("estado vazio permite adicionar memória e fatos opcionais, sem Esquecer tudo", async () => {
  const { host } = await montar(visao({ itens: [] }));
  assert.match(host.textContent, /Nada aprendido ainda\./);
  assert.ok(botao(host, "Salvar memória"), "permite adicionar memória");
  assert.ok(botao(host, "Tom das respostas"), "oferece fato opcional (L-DU9)");
  assert.equal(botao(host, "Esquecer tudo"), undefined);
});

test("resposta fora do formato mostra erro e não desenha a lista", async () => {
  const { host } = await montar({ itens: "não é lista" });
  assert.match(
    host.textContent,
    /Não foi possível ler o que o Lumen aprendeu agora\./,
  );
  assert.equal(host.find("button").length, 0);
});

test("filtrarItensMemoria ignora maiúsculas e acentos", () => {
  const lista = [
    item({
      id: "mem-1",
      rotulo: "Orçamento: revisar planilha trimestral",
      sujeito: "Orçamento",
      valor: "revisar planilha trimestral",
      categoria: "projeto",
    }),
    item({
      id: "mem-2",
      rotulo: "Café: sem açúcar",
      sujeito: "Café",
      valor: "sem açúcar",
      categoria: "preferencia",
    }),
  ];
  assert.equal(memoria.filtrarItensMemoria(lista, "orcamento").length, 1);
  assert.equal(memoria.filtrarItensMemoria(lista, "ACUCAR").length, 1);
  assert.equal(memoria.filtrarItensMemoria(lista, "   ").length, 2);
  assert.equal(memoria.filtrarItensMemoria(lista, "inexistente").length, 0);
});

test("adicionar memória pelo Hub e por fato opcional (L-DU9) chama proativo_memoria_criar", async () => {
  const criada = item({
    id: "mem-nova",
    rotulo: "Tom das respostas: direto e curto",
    sujeito: "Tom das respostas",
    valor: "direto e curto",
    tipo: "permanente",
    confirmada: true,
  });
  const { host, calls } = await montar(visao({ itens: [] }), {
    proativo_memoria_criar: () => visao({ itens: [criada] }),
  });

  // Clica no chip opcional L-DU9 para pré-preencher o assunto.
  botao(host, "Tom das respostas").fire("click");
  await flush();

  const inputs = host.find("input");
  const campoSujeito = inputs.find(
    (i) => i.getAttribute("aria-label") === "Assunto da memória",
  );
  const campoValor = inputs.find(
    (i) => i.getAttribute("aria-label") === "O que lembrar",
  );
  assert.equal(campoSujeito.value, "Tom das respostas");
  campoValor.value = "direto e curto";

  botao(host, "Salvar memória").fire("click");
  await flush();

  assert.deepEqual(ultimo(calls, "proativo_memoria_criar")[1], {
    sujeito: "Tom das respostas",
    valor: "direto e curto",
    categoria: "preferencia",
    permanente: true,
  });
  assert.match(host.textContent, /Tom das respostas: direto e curto/);
});

test("editar item aplica correção explícita e confirmar chama proativo_memoria_confirmar", async () => {
  const inicial = item({
    id: "mem-edit",
    rotulo: "Horário: manhãs",
    sujeito: "Horário",
    valor: "manhãs",
    tipo: "diaria",
    confirmada: false,
  });
  const corrigido = item({
    id: "mem-edit-2",
    rotulo: "Horário: tardes",
    sujeito: "Horário",
    valor: "tardes",
    tipo: "permanente",
    confirmada: true,
    motivo: "correção sua; prevalece sobre inferências",
  });
  const { host, calls } = await montar(visao({ itens: [inicial] }), {
    proativo_memoria_confirmar: () =>
      visao({ itens: [{ ...inicial, tipo: "permanente", confirmada: true }] }),
    proativo_memoria_corrigir: () => visao({ itens: [corrigido] }),
  });

  // Confirmar item diário.
  botao(host, "Confirmar").fire("click");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_memoria_confirmar")[1], {
    id: "mem-edit",
  });

  // Abrir edição inline e salvar correção.
  botao(host, "Editar").fire("click");
  await flush();
  const campoEdicao = host
    .find("input")
    .find((i) =>
      (i.getAttribute("aria-label") ?? "").startsWith("Corrigir memória:"),
    );
  assert.equal(campoEdicao.value, "manhãs");
  campoEdicao.value = "tardes";
  botao(host, "Salvar correção").fire("click");
  await flush();

  assert.deepEqual(ultimo(calls, "proativo_memoria_corrigir")[1], {
    id: "mem-edit",
    novoValor: "tardes",
  });
  assert.match(host.textContent, /Horário: tardes/);
});

test("filtro no Hub restringe os itens exibidos sem chamar o backend", async () => {
  const a = item({
    id: "mem-a",
    rotulo: "Projeto Alpha: entrega sexta",
  });
  const b = item({
    id: "mem-b",
    rotulo: "Café: expresso curto",
  });
  const { host, calls } = await montar(visao({ itens: [a, b] }));
  const filtro = host
    .find("input")
    .find((i) => i.getAttribute("aria-label") === "Filtrar memórias");
  assert.ok(filtro, "campo de filtro aparece quando há memórias");

  filtro.value = "cafe";
  filtro.fire("input", { target: filtro });
  await flush();

  assert.doesNotMatch(host.textContent, /Projeto Alpha/);
  assert.match(host.textContent, /Café: expresso curto/);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["proativo_memoria"],
    "filtrar é puramente local",
  );
});

test("falha ao corrigir mantém o editor aberto com rascunho, Escape fecha e devolve o foco ao botão Editar", async () => {
  const inicial = item({
    id: "mem-fail-edit",
    rotulo: "Horário: manhãs",
    sujeito: "Horário",
    valor: "manhãs",
    tipo: "permanente",
    confirmada: true,
  });
  const { host, calls } = await montar(visao({ itens: [inicial] }), {
    proativo_memoria_corrigir: () => {
      throw "Falha ao gravar a correção.";
    },
  });

  const editarBtn = host.querySelector(
    '[data-focus-key="memoria-editar-mem-fail-edit"]',
  );
  assert.ok(editarBtn);
  editarBtn.focus();
  editarBtn.fire("click");
  await flush();

  const editRow = host.querySelector('[data-kind="memoria-editar"]');
  assert.ok(editRow);
  const campoEdicao = editRow.find("input")[0];
  campoEdicao.value = "tardes com foco";
  campoEdicao.fire("keydown", { key: "Enter" });
  await flush();

  assert.deepEqual(ultimo(calls, "proativo_memoria_corrigir")[1], {
    id: "mem-fail-edit",
    novoValor: "tardes com foco",
  });
  assert.match(host.textContent, /Falha ao gravar a correção\./);
  // Editor permanece aberto com o rascunho do usuário.
  const editRowDepois = host.querySelector('[data-kind="memoria-editar"]');
  assert.ok(editRowDepois, "editor continua aberto após falha");
  assert.equal(editRowDepois.find("input")[0].value, "tardes com foco");

  // Escape continua fechando o editor e devolvendo foco ao botão Editar.
  editRowDepois.find("input")[0].fire("keydown", { key: "Escape" });
  await flush();
  assert.equal(host.querySelector('[data-kind="memoria-editar"]'), null);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "memoria-editar-mem-fail-edit",
  );
});

test("falha ao criar preserva assunto, valor e categoria do chip para nova tentativa com Enter", async () => {
  let tentativas = 0;
  const criada = item({
    id: "mem-retry",
    rotulo: "Tom das respostas: direto e curto",
    sujeito: "Tom das respostas",
    valor: "direto e curto",
    tipo: "permanente",
    confirmada: true,
  });
  const { host, calls } = await montar(visao({ itens: [] }), {
    proativo_memoria_criar: () => {
      tentativas += 1;
      if (tentativas === 1) throw "Falha temporária ao salvar.";
      return visao({ itens: [criada] });
    },
  });

  botao(host, "Tom das respostas").fire("click");
  await flush();

  const criarRow = host.querySelector('[data-kind="memoria-criar"]');
  const [campoSujeito, campoValor] = criarRow.find("input");
  campoValor.value = "direto e curto";
  campoValor.fire("keydown", { key: "Enter" });
  await flush();

  assert.match(host.textContent, /Falha temporária ao salvar\./);
  assert.equal(campoSujeito.value, "Tom das respostas");
  assert.equal(campoValor.value, "direto e curto");

  // Nova tentativa via Enter em campoSujeito mantém a categoria "preferencia".
  campoSujeito.fire("keydown", { key: "Enter" });
  await flush();

  const criarCalls = calls.filter((c) => c[0] === "proativo_memoria_criar");
  assert.equal(criarCalls.length, 2);
  assert.deepEqual(criarCalls[1][1], {
    sujeito: "Tom das respostas",
    valor: "direto e curto",
    categoria: "preferencia",
    permanente: true,
  });
  assert.match(host.textContent, /Tom das respostas: direto e curto/);
});

test("memoriaSecao não registra âncora obsoleta avisos.memoria e respeita o idioma ativo", async () => {
  const { host: hostPt } = await montar(visao());
  assert.equal(hostPt.querySelector('[data-anchor="avisos.memoria"]'), null);
  assert.ok(botao(hostPt, "Salvar memória"));
  assert.ok(botao(hostPt, "Tom das respostas"));

  setLanguage("en");
  try {
    const { host: hostEn } = await montar(visao());
    assert.ok(botao(hostEn, "Save memory"));
    assert.ok(botao(hostEn, "Edit"));
    assert.ok(botao(hostEn, "Confirm"));
    assert.ok(botao(hostEn, "Response tone"));
    assert.match(hostEn.textContent, /Start with optional facts:/);
  } finally {
    setLanguage("pt-BR");
  }
});

test("itens inferidos pendentes aparecem destacados no topo em Configurações -> Memória com Confirmar, Editar e Esquecer", async () => {
  const salva = item({
    id: "mem-declarada",
    rotulo: "Tom das respostas: direto e curto",
    sujeito: "Tom das respostas",
    valor: "direto e curto",
    origem: "declarado",
    tipo: "permanente",
    confirmada: true,
    quandoMs: 1_800_000_000_000,
  });
  const pendente = item({
    id: "mem-inferida-pendente",
    rotulo: "Horário de foco: costuma ativar foco pela manhã",
    sujeito: "Horário de foco",
    valor: "costuma ativar foco pela manhã",
    origem: "inferido",
    tipo: "diaria",
    motivo: "padrão em 3 dias distintos",
    confirmada: false,
    quandoMs: 1_799_000_000_000,
  });

  let estado = [salva, pendente];
  const { host, calls } = await montar(visao({ itens: estado }), {
    proativo_memoria_confirmar: ({ id }) => {
      estado = estado.map((it) =>
        it.id === id ? { ...it, confirmada: true, tipo: "permanente" } : it,
      );
      return visao({ itens: estado });
    },
  });

  const regiaoPendentes = host.querySelector('[data-kind="memoria-pendentes"]');
  assert.ok(regiaoPendentes, "região destacada de pendentes existe");
  assert.equal(regiaoPendentes.getAttribute("role"), "region");
  assert.match(regiaoPendentes.textContent, /Aguardando sua confirmação/);
  assert.match(regiaoPendentes.textContent, /Horário de foco/);

  // O item pendente aparece antes da memória salva no DOM.
  const itensDom = host
    .find("div")
    .filter((el) => el.getAttribute("data-kind") === "memoria-item");
  assert.equal(itensDom.length, 2);
  assert.equal(itensDom[0].getAttribute("data-pending"), "true");
  assert.match(itensDom[0].textContent, /Horário de foco/);
  assert.match(itensDom[1].textContent, /Tom das respostas/);

  // Botão Confirmar no item pendente é primário e tem rótulo contextual acessível.
  const confirmarBtn = host.querySelector(
    '[data-focus-key="memoria-confirmar-mem-inferida-pendente"]',
  );
  assert.ok(confirmarBtn);
  assert.match(confirmarBtn.className ?? "", /primary/);
  confirmarBtn.fire("click");
  await flush();

  assert.deepEqual(ultimo(calls, "proativo_memoria_confirmar")[1], {
    id: "mem-inferida-pendente",
  });
  assert.equal(
    host.querySelector('[data-kind="memoria-pendentes"]'),
    null,
    "após confirmar, a seção de pendentes desaparece",
  );
});
