// Propostas de rotina no Hub (AP05c, editor): a ficha, o que cada controle manda, o erro do validador,
// a aprovação que segue a versão vista e a recusa. Dados 100% sintéticos; quem valida, aprova e recusa
// é o Rust, com testes próprios em src-tauri/src/proativo/proposta_hub.rs.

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

const propostas = await import("../src/core/propostas.ts");
const { propostasSecao } = await import("../src/hub/pages/propostas.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");

const FREQ_RECORRENTE = "Recorrente (padrão autorizado)";
const ERRO_REFERENCIA =
  "passo 1: falta uma referência segura do controle. Pergunte qual é o controle.";

const simulacao = (extra = {}) => ({
  versao: 1,
  gatilho: "Pedido do dono (demonstração)",
  frequencia: "Sob pedido",
  ferramentas: ["Planilha:Clique"],
  destinos: ["Planilha"],
  permissoes: ["acessibilidade:Planilha"],
  semPermissao: [],
  resultadoEsperado: "1 passo(s) em Planilha, nesta ordem.",
  passos: 1,
  passosSimulados: [
    {
      ordem: 1,
      ferramenta: "Planilha:Clique",
      referencia: "btn-enviar",
      resultadoEsperado: "Clicar em btn-enviar em Planilha.",
      pedeConfirmacao: true,
    },
  ],
  ...extra,
});

const ficha = (extra = {}) => ({
  id: "pr-1",
  versao: 1,
  simulacao: simulacao(),
  passos: [
    {
      ferramenta: "Planilha:Clique",
      referencia: "btn-enviar",
      valor: { tipo: "nenhum" },
    },
  ],
  parametros: [],
  frequencias: ["Sob pedido", FREQ_RECORRENTE],
  aprovada: false,
  impressao: "imp-visto",
  erro: null,
  ...extra,
});

/**
 * Monta a seção com o Rust simulado. `lista` é a resposta de `proativo_propostas`; `respostas` troca
 * a resposta de um comando (por nome) quando o teste precisa.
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
  const secao = propostasSecao(() => true);
  host.append(secao.el);
  await secao.reload();
  await flush();
  return { host, calls };
}

const botao = (host, rotulo) =>
  host.find("button").find((b) => b.textContent === rotulo);

const ultimo = (calls, cmd) => calls.filter((c) => c[0] === cmd).at(-1);

// ── Regras puras ──────────────────────────────────────────────────────────────

test("só se aprova versão válida e ainda não aprovada; recusar sempre existe", () => {
  assert.equal(propostas.podeAprovar(ficha()), true);
  assert.equal(propostas.podeAprovar(ficha({ aprovada: true })), false);
  assert.equal(propostas.podeAprovar(ficha({ erro: ERRO_REFERENCIA })), false);
});

test("um passo mostra o nome do parâmetro ou a tecla fixa, nunca um valor digitado", () => {
  assert.equal(
    propostas.valorLabel({ tipo: "parametro", nome: "{parametro_1}" }),
    "Valor a preencher antes de rodar: {parametro_1}",
  );
  assert.equal(
    propostas.valorLabel({ tipo: "tecla", nome: "Enter" }),
    "Tecla: Enter",
  );
  assert.equal(propostas.valorLabel({ tipo: "nenhum" }), "Sem valor");
});

test("a lista só é aceita no formato da ficha", () => {
  assert.equal(propostas.fichasPropostasValidas([ficha()]), true);
  assert.equal(propostas.fichasPropostasValidas([]), true);
  assert.equal(propostas.fichasPropostasValidas({ rotinas: [] }), false);
  assert.equal(propostas.fichasPropostasValidas([{}]), false);
  assert.equal(propostas.fichasPropostasValidas(null), false);
});

test("a simulação só é aceita no formato do Rust; os passos com confirmação saem dela", () => {
  const sim = simulacao();
  assert.equal(propostas.simulacaoPropostaValida(sim), true);
  assert.equal(propostas.simulacaoPropostaValida({ gatilho: "solto" }), false);
  assert.equal(propostas.simulacaoPropostaValida(null), false);
  assert.deepEqual(propostas.passosComConfirmacao(sim), ["1"]);
  assert.deepEqual(
    propostas.passosComConfirmacao({
      ...sim,
      passosSimulados: [{ ...sim.passosSimulados[0], pedeConfirmacao: false }],
    }),
    [],
  );
});

// ── A seção no Hub ────────────────────────────────────────────────────────────

test("abrir só lê; a proposta mostra versão, passos e a aprovação pendente, sem a simulação", async () => {
  const { host, calls } = await montar([ficha()]);
  const texto = host.textContent;
  assert.match(texto, /Propostas de rotina/);
  assert.match(texto, /Rotina proposta, versão 1/);
  assert.match(texto, /Passo 1: Planilha:Clique/);
  assert.match(texto, /Ainda não aprovada\. Nada roda sem a sua aprovação\./);
  assert.doesNotMatch(texto, /Simulação, sem efeitos/);
  assert.doesNotMatch(texto, /Ferramentas: /);
  assert.ok(botao(host, "Simular"), "o botão Simular existe");
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["proativo_propostas"],
    "abrir só lê",
  );
});

test("Simular mostra o que a rotina faria abaixo da proposta, só lê e marca os passos com confirmação", async () => {
  const { host, calls } = await montar([ficha()], {
    proativo_proposta_simular: () => simulacao(),
  });
  botao(host, "Simular").fire("click");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_proposta_simular"), [
    "proativo_proposta_simular",
    { pedido: { id: "pr-1", versao: 1 } },
  ]);
  const texto = host.textContent;
  assert.match(texto, /Simulação, sem efeitos/);
  assert.match(texto, /Gatilho: Pedido do dono \(demonstração\)/);
  assert.match(texto, /Frequência: Sob pedido/);
  assert.match(texto, /Ferramentas: Planilha:Clique/);
  assert.match(texto, /Destinos: Planilha/);
  assert.match(texto, /Permissões: acessibilidade:Planilha/);
  assert.match(texto, /Resultado esperado: 1 passo\(s\) em Planilha/);
  assert.match(texto, /Passo 1: Clicar em btn-enviar em Planilha\./);
  assert.match(texto, /Pede confirmação a cada vez/);
  assert.match(texto, /Passos que pedem confirmação a cada vez: 1/);
  assert.match(texto, /Ainda não há classe de risco/);
  assert.ok(botao(host, "Ocultar simulação"), "o botão vira Ocultar");
  assert.match(texto, /Ainda não aprovada/, "simular não aprova");
  assert.deepEqual(
    calls
      .map((c) => c[0])
      .filter(
        (c) =>
          !c.startsWith("proativo_proposta_simular") &&
          c !== "proativo_propostas",
      ),
    [],
    "simular não chama nenhuma ação que grave ou aprove",
  );
});

test("Ocultar tira a simulação da tela sem chamar o Rust de novo", async () => {
  const { host, calls } = await montar([ficha()], {
    proativo_proposta_simular: () => simulacao(),
  });
  botao(host, "Simular").fire("click");
  await flush();
  const antes = calls.length;
  botao(host, "Ocultar simulação").fire("click");
  await flush();
  assert.equal(calls.length, antes, "ocultar não chama o Rust");
  assert.doesNotMatch(host.textContent, /Simulação, sem efeitos/);
  assert.ok(botao(host, "Simular"));
});

test("uma simulação de versão antiga some quando a lista chega com outra versão", async () => {
  const { host } = await montar([ficha()], {
    proativo_proposta_simular: () => simulacao(),
    proativo_proposta_editar: () => [
      ficha({
        versao: 2,
        simulacao: simulacao({ versao: 2, frequencia: FREQ_RECORRENTE }),
      }),
    ],
  });
  botao(host, "Simular").fire("click");
  await flush();
  assert.match(host.textContent, /Simulação, sem efeitos/);
  botao(host, "Trocar controle").fire("click");
  await flush();
  assert.match(host.textContent, /Rotina proposta, versão 2/);
  assert.doesNotMatch(host.textContent, /Simulação, sem efeitos/);
});

test("resposta que não é uma simulação não aparece como simulação", async () => {
  const { host } = await montar([ficha()], {
    proativo_proposta_simular: () => ({ gatilho: "solto" }),
  });
  botao(host, "Simular").fire("click");
  await flush();
  assert.match(
    host.textContent,
    /Não foi possível simular esta rotina agora\./,
  );
  assert.doesNotMatch(host.textContent, /Simulação, sem efeitos/);
});

test("simular que o Rust recusa mostra a mensagem e mantém a lista", async () => {
  const { host } = await montar([ficha()], {
    proativo_proposta_simular: () => {
      throw "Esta versão mudou. Atualize a lista e revise de novo.";
    },
  });
  botao(host, "Simular").fire("click");
  await flush();
  assert.match(host.textContent, /Esta versão mudou\. Atualize a lista/);
  assert.match(host.textContent, /Rotina proposta, versão 1/);
});

test("estado vazio é uma linha, sem botão", async () => {
  const { host } = await montar([]);
  assert.match(
    host.textContent,
    /Nenhuma proposta de rotina ainda\. Nada roda sem a sua aprovação\./,
  );
  assert.equal(host.find("button").length, 0);
});

test("sem permissão aparece nomeado na simulação; o destino sem permissão não some", async () => {
  const sim = simulacao({
    destinos: ["Planilha", "Mail"],
    semPermissao: ["Mail"],
  });
  const { host } = await montar([ficha({ simulacao: sim })], {
    proativo_proposta_simular: () => sim,
  });
  botao(host, "Simular").fire("click");
  await flush();
  assert.match(host.textContent, /Destinos: Planilha, Mail/);
  assert.match(host.textContent, /Sem permissão, não roda em: Mail/);
});

test("passo com parâmetro mostra só o nome do parâmetro", async () => {
  const { host } = await montar([
    ficha({
      passos: [
        {
          ferramenta: "Planilha:Digitar",
          referencia: "campo-nome",
          valor: { tipo: "parametro", nome: "{parametro_1}" },
        },
      ],
      parametros: ["{parametro_1}"],
    }),
  ]);
  assert.match(
    host.textContent,
    /Valor a preencher antes de rodar: \{parametro_1\}/,
  );
});

test("erro do validador aparece e não oferece aprovar", async () => {
  const { host } = await montar([
    ficha({
      erro: ERRO_REFERENCIA,
      passos: [
        {
          ferramenta: "Planilha:Clique",
          referencia: "",
          valor: { tipo: "nenhum" },
        },
      ],
    }),
  ]);
  assert.match(host.textContent, /falta uma referência segura/);
  assert.match(host.textContent, /Corrija o erro acima/);
  assert.equal(botao(host, "Aprovar esta versão"), undefined);
  assert.ok(botao(host, "Descartar"), "recusar continua disponível");
});

// ── Edição ────────────────────────────────────────────────────────────────────

test("trocar a referência manda a versão vista e o campo; o validador devolve o erro e a tela mostra", async () => {
  const { host, calls } = await montar([ficha()], {
    proativo_proposta_editar: () => [
      ficha({
        versao: 2,
        erro: ERRO_REFERENCIA,
        passos: [
          {
            ferramenta: "Planilha:Clique",
            referencia: "",
            valor: { tipo: "nenhum" },
          },
        ],
      }),
    ],
  });
  const campo = host.find("input")[0];
  campo.value = "";
  botao(host, "Trocar controle").fire("click");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_proposta_editar"), [
    "proativo_proposta_editar",
    {
      pedido: {
        id: "pr-1",
        versao: 1,
        campo: { tipo: "alvo", passo: 0, referencia: "" },
      },
    },
  ]);
  assert.match(host.textContent, /Rotina proposta, versão 2/);
  assert.match(host.textContent, /falta uma referência segura/);
  assert.equal(botao(host, "Aprovar esta versão"), undefined);
});

test("Enter no campo do controle também manda a troca", async () => {
  const { host, calls } = await montar([ficha()]);
  const campo = host.find("input")[0];
  campo.value = "btn-novo";
  campo.fire("keydown", { key: "Enter" });
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_proposta_editar")[1], {
    pedido: {
      id: "pr-1",
      versao: 1,
      campo: { tipo: "alvo", passo: 0, referencia: "btn-novo" },
    },
  });
});

test("a frequência só troca entre as opções que o núcleo oferece", async () => {
  const { host, calls } = await montar([ficha()]);
  const select = host.find("select")[0];
  select.value = FREQ_RECORRENTE;
  select.fire("change");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_proposta_editar")[1], {
    pedido: {
      id: "pr-1",
      versao: 1,
      campo: { tipo: "frequencia", valor: FREQ_RECORRENTE },
    },
  });
});

test("editar que o Rust recusa mostra a mensagem e mantém a lista", async () => {
  const { host } = await montar([ficha()], {
    proativo_proposta_editar: () => {
      throw "Esta versão mudou. Atualize a lista e revise de novo.";
    },
  });
  botao(host, "Trocar controle").fire("click");
  await flush();
  assert.match(host.textContent, /Esta versão mudou\. Atualize a lista/);
  assert.match(host.textContent, /Rotina proposta, versão 1/);
});

// ── Aprovação e recusa ────────────────────────────────────────────────────────

test("aprovar manda a versão e a impressão que o dono viu", async () => {
  const { host, calls } = await montar([
    ficha({ versao: 3, impressao: "imp-3" }),
  ]);
  botao(host, "Aprovar esta versão").fire("click");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_proposta_aprovar"), [
    "proativo_proposta_aprovar",
    { pedido: { id: "pr-1", versao: 3, impressao: "imp-3" } },
  ]);
});

test("depois de aprovada, a tela diz que nada rodou e não oferece aprovar de novo", async () => {
  const { host } = await montar([ficha({ aprovada: true })]);
  assert.match(
    host.textContent,
    /Versão aprovada no histórico\. Propostas de rotina são salvas e agendadas em Rotinas\./,
  );
  assert.equal(botao(host, "Aprovar esta versão"), undefined);
});

test("recusar manda a versão vista e tira a proposta da lista", async () => {
  const { host, calls } = await montar([ficha({ versao: 2 })], {
    proativo_proposta_recusar: () => [],
  });
  botao(host, "Descartar").fire("click");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_proposta_recusar"), [
    "proativo_proposta_recusar",
    { pedido: { id: "pr-1", versao: 2 } },
  ]);
  assert.match(host.textContent, /Nenhuma proposta de rotina ainda\./);
});

test("cada botão tem nome com a versão e dica pelo título", async () => {
  const { host } = await montar([ficha()]);
  const trocar = botao(host, "Trocar controle");
  assert.match(trocar.title, /aprovação anterior/);
  assert.match(trocar.getAttribute("aria-label") ?? "", /Passo 1/);
  const aprovar = botao(host, "Aprovar esta versão");
  assert.match(
    aprovar.getAttribute("aria-label") ?? "",
    /Rotina proposta, versão 1/,
  );
});

// ── Versões, comparação e restauração (AP05c.4) ───────────────────────────────

const versaoAnterior = (extra = {}) => ({
  versao: 1,
  frequencia: "Sob pedido",
  passos: 1,
  destinos: ["Planilha"],
  resultadoEsperado: "1 passo(s) em Planilha, nesta ordem.",
  aprovada: false,
  ...extra,
});

const diferenca = (extra = {}) => ({
  frequenciaMudou: false,
  permissoesMudaram: false,
  destinosMudaram: false,
  ferramentasMudaram: false,
  resultadoMudou: false,
  passosAdicionados: [],
  passosRemovidos: [],
  passosAlterados: [],
  linhas: [],
  ...extra,
});

test("as formas de versão e de diferença só passam no formato do Rust", () => {
  assert.equal(propostas.versoesPropostaValidas([versaoAnterior()]), true);
  assert.equal(propostas.versoesPropostaValidas([{ versao: 1 }]), false);
  assert.equal(propostas.versoesPropostaValidas(null), false);
  assert.equal(propostas.diferencasPropostaValidas(diferenca()), true);
  assert.equal(propostas.diferencasPropostaValidas({ linhas: [] }), false);
  assert.equal(
    propostas.diferencasPropostaValidas({ ...diferenca(), linhas: [1] }),
    false,
  );
});

test("Versões só lista quando pedido, da mais nova, e não grava nada", async () => {
  const { host, calls } = await montar([ficha({ versao: 2 })], {
    proativo_proposta_versoes: () => [versaoAnterior()],
  });
  assert.equal(
    calls.filter((c) => c[0] === "proativo_proposta_versoes").length,
    0,
    "abrir a página não lista versões",
  );
  botao(host, "Versões").fire("click");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_proposta_versoes"), [
    "proativo_proposta_versoes",
    { pedido: { id: "pr-1", versao: 2 } },
  ]);
  const texto = host.textContent;
  assert.match(texto, /Versões anteriores/);
  assert.match(texto, /Versão 1: 1 passo\(s\) em Planilha, nesta ordem\./);
  assert.ok(botao(host, "Comparar com a atual"));
  assert.ok(botao(host, "Restaurar"));
  assert.ok(botao(host, "Ocultar versões"));
  assert.deepEqual(
    calls
      .map((c) => c[0])
      .filter(
        (c) => !["proativo_propostas", "proativo_proposta_versoes"].includes(c),
      ),
    [],
    "listar versões só lê",
  );
});

test("sem versão anterior diz isso e não oferece restaurar", async () => {
  const { host } = await montar([ficha()], {
    proativo_proposta_versoes: () => [],
  });
  botao(host, "Versões").fire("click");
  await flush();
  assert.match(host.textContent, /Nenhuma versão anterior ainda\./);
  assert.equal(botao(host, "Restaurar"), undefined);
});

test("Comparar com a atual manda as duas versões e mostra as diferenças", async () => {
  const { host, calls } = await montar([ficha({ versao: 2 })], {
    proativo_proposta_versoes: () => [versaoAnterior()],
    proativo_proposta_comparar: () =>
      diferenca({
        frequenciaMudou: true,
        linhas: [
          "Frequência: de Sob pedido para Recorrente (padrão autorizado).",
        ],
      }),
  });
  botao(host, "Versões").fire("click");
  await flush();
  botao(host, "Comparar com a atual").fire("click");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_proposta_comparar"), [
    "proativo_proposta_comparar",
    { pedido: { id: "pr-1", versao: 2, outra: 1 } },
  ]);
  assert.match(host.textContent, /Diferenças para a versão atual/);
  assert.match(
    host.textContent,
    /Frequência: de Sob pedido para Recorrente \(padrão autorizado\)\./,
  );
  assert.ok(botao(host, "Ocultar comparação"));
});

test("uma comparação sem diferença diz isso", async () => {
  const { host } = await montar([ficha({ versao: 2 })], {
    proativo_proposta_versoes: () => [versaoAnterior()],
    proativo_proposta_comparar: () => diferenca(),
  });
  botao(host, "Versões").fire("click");
  await flush();
  botao(host, "Comparar com a atual").fire("click");
  await flush();
  assert.match(host.textContent, /Nenhuma diferença para a versão atual\./);
});

test("Restaurar pede confirmação; só o segundo clique manda o Rust criar a versão nova", async () => {
  const { host, calls } = await montar([ficha({ versao: 2 })], {
    proativo_proposta_versoes: () => [versaoAnterior()],
    proativo_proposta_restaurar: () => [ficha({ versao: 3 })],
  });
  botao(host, "Versões").fire("click");
  await flush();
  botao(host, "Restaurar").fire("click");
  await flush();
  assert.equal(
    calls.filter((c) => c[0] === "proativo_proposta_restaurar").length,
    0,
    "o primeiro clique não restaura",
  );
  assert.match(
    host.textContent,
    /Restaurar cria uma versão nova, pendente da sua aprovação/,
  );
  botao(host, "Confirmar restauração").fire("click");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_proposta_restaurar"), [
    "proativo_proposta_restaurar",
    { pedido: { id: "pr-1", versao: 2, restaurar: 1 } },
  ]);
  assert.match(host.textContent, /Rotina proposta, versão 3/);
  assert.doesNotMatch(host.textContent, /Diferenças para a versão atual/);
});

test("versões que o Rust recusa mostram a mensagem e mantêm a lista", async () => {
  const { host } = await montar([ficha()], {
    proativo_proposta_versoes: () => {
      throw "Esta versão mudou. Atualize a lista e revise de novo.";
    },
  });
  botao(host, "Versões").fire("click");
  await flush();
  assert.match(host.textContent, /Esta versão mudou\. Atualize a lista/);
  assert.match(host.textContent, /Rotina proposta, versão 1/);
});

// ── Acessibilidade (disclosures, rótulos, títulos, listas e foco) ────────────

test("disclosures expõem aria-expanded e aria-controls válidos só quando montados", async () => {
  const { host } = await montar([ficha({ versao: 3 })], {
    proativo_proposta_simular: () => simulacao({ versao: 3 }),
    proativo_proposta_versoes: () => [
      versaoAnterior({ versao: 2 }),
      versaoAnterior({ versao: 1 }),
    ],
    proativo_proposta_comparar: () =>
      diferenca({
        frequenciaMudou: true,
        linhas: ["Frequência: de Sob pedido para Recorrente."],
      }),
  });

  const simularInicial = botao(host, "Simular");
  assert.equal(simularInicial.getAttribute("aria-expanded"), "false");
  assert.equal(simularInicial.getAttribute("aria-controls"), null);
  const versoesInicial = botao(host, "Versões");
  assert.equal(versoesInicial.getAttribute("aria-expanded"), "false");
  assert.equal(versoesInicial.getAttribute("aria-controls"), null);

  simularInicial.fire("click");
  await flush();
  const ocultarSim = botao(host, "Ocultar simulação");
  const painelSim = host.querySelector('[data-kind="simulacao"]');
  assert.ok(painelSim?.id, "painel de simulação recebe id");
  assert.equal(ocultarSim.getAttribute("aria-expanded"), "true");
  assert.equal(ocultarSim.getAttribute("aria-controls"), painelSim.id);

  ocultarSim.fire("click");
  await flush();
  const simularFechado = botao(host, "Simular");
  assert.equal(simularFechado.getAttribute("aria-expanded"), "false");
  assert.equal(simularFechado.getAttribute("aria-controls"), null);

  botao(host, "Versões").fire("click");
  await flush();
  const ocultarVer = botao(host, "Ocultar versões");
  const painelVer = host.querySelector('[data-kind="versoes"]');
  assert.ok(painelVer?.id, "painel de versões recebe id");
  assert.equal(ocultarVer.getAttribute("aria-expanded"), "true");
  assert.equal(ocultarVer.getAttribute("aria-controls"), painelVer.id);

  const botoesComparar = host
    .find("button")
    .filter((b) => b.textContent === "Comparar com a atual");
  assert.equal(botoesComparar.length, 2);
  for (const b of botoesComparar) {
    assert.equal(b.getAttribute("aria-expanded"), "false");
    assert.equal(b.getAttribute("aria-controls"), null);
  }

  botoesComparar[1].fire("click");
  await flush();
  const painelComp = host.querySelector('[data-kind="comparacao"]');
  assert.ok(painelComp?.id, "painel de comparação recebe id");
  const botoesCompararAbertos = host
    .find("button")
    .filter((b) => b.textContent === "Comparar com a atual");
  assert.equal(botoesCompararAbertos[0].getAttribute("aria-expanded"), "false");
  assert.equal(botoesCompararAbertos[0].getAttribute("aria-controls"), null);
  assert.equal(botoesCompararAbertos[1].getAttribute("aria-expanded"), "true");
  assert.equal(
    botoesCompararAbertos[1].getAttribute("aria-controls"),
    painelComp.id,
  );

  botao(host, "Ocultar comparação").fire("click");
  await flush();
  const botoesCompararFechados = host
    .find("button")
    .filter((b) => b.textContent === "Comparar com a atual");
  for (const b of botoesCompararFechados) {
    assert.equal(b.getAttribute("aria-expanded"), "false");
    assert.equal(b.getAttribute("aria-controls"), null);
  }

  botao(host, "Ocultar versões").fire("click");
  await flush();
  const versoesFechado = botao(host, "Versões");
  assert.equal(versoesFechado.getAttribute("aria-expanded"), "false");
  assert.equal(versoesFechado.getAttribute("aria-controls"), null);
});

test("campo do passo usa fieldRow com label visível e regra ligada por aria-describedby", async () => {
  const { host } = await montar([ficha({ erro: ERRO_REFERENCIA })]);
  const campo = host.find("input")[0];
  assert.ok(campo.id, "campo do passo recebe id");
  assert.equal(
    campo.getAttribute("title"),
    null,
    "regra de sintaxe não fica escondida em title",
  );
  const label = host
    .find("label")
    .find((l) => l.getAttribute("for") === campo.id);
  assert.ok(label, "existe <label> associado por for ao input do passo");
  assert.equal(label.textContent, "Controle do passo 1");

  const describedBy = (campo.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean);
  assert.ok(
    describedBy.length >= 2,
    "aria-describedby inclui a nota de sintaxe e o erro do validador",
  );
  const notas = describedBy.map((id) => host.querySelector(`#${id}`));
  assert.ok(
    notas.some(
      (n) =>
        n?.classList.contains("hub-note") &&
        /Só letras minúsculas, dígitos e \. _ : -\./.test(n.textContent),
    ),
    "regra de sintaxe visível em .hub-note e referenciada por aria-describedby",
  );
  assert.ok(
    notas.some((n) => n && /falta uma referência segura/.test(n.textContent)),
    "erro do validador também permanece ligado por aria-describedby",
  );
});

test("subtítulos usam hierarquia h2→h3→h4→h5 sem saltos e versões anteriores ficam em <ol>", async () => {
  const { host } = await montar([ficha({ versao: 3 })], {
    proativo_proposta_simular: () => simulacao({ versao: 3 }),
    proativo_proposta_versoes: () => [
      versaoAnterior({ versao: 2 }),
      versaoAnterior({ versao: 1 }),
    ],
    proativo_proposta_comparar: () =>
      diferenca({
        frequenciaMudou: true,
        linhas: ["Frequência: de Sob pedido para Recorrente."],
      }),
  });
  botao(host, "Simular").fire("click");
  await flush();
  botao(host, "Versões").fire("click");
  await flush();
  host
    .find("button")
    .find((b) => b.textContent === "Comparar com a atual")
    .fire("click");
  await flush();

  const headings = [...host.walk()]
    .filter((el) => /^H[1-6]$/.test(el.tagName))
    .map((el) => ({ level: Number(el.tagName[1]), text: el.textContent }));

  for (let i = 1; i < headings.length; i++) {
    assert.ok(
      headings[i].level <= headings[i - 1].level + 1,
      `hierarquia sem saltos: h${headings[i - 1].level} ("${headings[i - 1].text}") -> h${headings[i].level} ("${headings[i].text}")`,
    );
  }
  assert.ok(
    headings.some((h) => h.level === 4 && h.text === "Etapas"),
    "Etapas do cartão é h4",
  );
  assert.ok(
    headings.some((h) => h.level === 5 && /Passo 1:/.test(h.text)),
    "título de cada passo é h5",
  );
  assert.ok(
    headings.some((h) => h.level === 4 && h.text === "Versões anteriores"),
    "Versões anteriores é h4",
  );
  assert.ok(
    headings.some(
      (h) => h.level === 5 && h.text === "Diferenças para a versão atual",
    ),
    "Diferenças para a versão atual é h5",
  );
  assert.ok(
    headings.some((h) => h.level === 4 && h.text === "Simulação, sem efeitos"),
    "Simulação, sem efeitos é h4",
  );
  assert.ok(
    headings.some((h) => h.level === 5 && h.text === "Etapas"),
    "Etapas da simulação é h5",
  );

  const painelVer = host.querySelector('[data-kind="versoes"]');
  const listaVersoes = painelVer.children.find((c) => c.tagName === "OL");
  assert.ok(listaVersoes, "versões anteriores ficam dentro de <ol>");
  const itens = listaVersoes.children.filter((c) => c.tagName === "LI");
  assert.equal(itens.length, 2, "um <li> por versão anterior");
  for (const li of itens) {
    assert.ok(
      li.querySelector('[data-kind="versao"]'),
      "cada <li> contém a linha da versão",
    );
  }
});

test("foco permanece nos toggles ao alternar e volta para Comparar com a atual após Ocultar comparação", async () => {
  const { host } = await montar(
    [ficha({ id: "pr-1", versao: 3 }), ficha({ id: "pr-2", versao: 1 })],
    {
      proativo_proposta_simular: () => simulacao({ versao: 3 }),
      proativo_proposta_versoes: () => [
        versaoAnterior({ versao: 2 }),
        versaoAnterior({ versao: 1 }),
      ],
      proativo_proposta_comparar: () =>
        diferenca({
          frequenciaMudou: true,
          linhas: ["Frequência: de Sob pedido para Recorrente."],
        }),
    },
  );

  const simularBtn = host.querySelector(
    '[data-focus-key="proposta-pr-1-simular"]',
  );
  simularBtn.focus();
  simularBtn.fire("click");
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "proposta-pr-1-simular",
    "foco fica no botão Simular/Ocultar simulação",
  );
  assert.equal(document.activeElement?.textContent, "Ocultar simulação");

  const versoesBtn = host.querySelector(
    '[data-focus-key="proposta-pr-1-versoes"]',
  );
  versoesBtn.focus();
  versoesBtn.fire("click");
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "proposta-pr-1-versoes",
    "foco fica no botão Versões/Ocultar versões",
  );
  assert.equal(document.activeElement?.textContent, "Ocultar versões");

  const compararV1 = host.querySelector(
    '[data-focus-key="proposta-pr-1-comparar-1"]',
  );
  compararV1.focus();
  compararV1.fire("click");
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "proposta-pr-1-comparar-1",
  );

  const ocultarComp = botao(host, "Ocultar comparação");
  ocultarComp.focus();
  ocultarComp.fire("click");
  await flush();
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "proposta-pr-1-comparar-1",
    "Ocultar comparação devolve o foco para o botão Comparar com a atual correspondente",
  );
  assert.equal(document.activeElement?.textContent, "Comparar com a atual");
});
