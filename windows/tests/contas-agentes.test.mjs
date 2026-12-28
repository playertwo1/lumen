// Contas dos agentes no Hub (AP05d): a tela por agente, a cota desconhecida que nunca aparece como
// cheia, o seletor que manda o pedido certo, e a fixada que some da leitura sem trocar em silêncio.
// Dados 100% sintéticos (nomes `conta-exemplo-*`). Quem lê a cota e guarda a fixada é o Rust, com
// testes próprios em src-tauri/src/proativo/escolha_hub.rs.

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

const contas = await import("../src/core/contas-agentes.ts");
const { contasAgentesSecao } = await import(
  "../src/hub/pages/contas-agentes.ts"
);
const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");

const SEM_LEITURA = [
  { janela: "cinco_horas", livre: null },
  { janela: "semanal", livre: null },
];

/** Duas contas de Claude: a A tem leitura (40 % livre na semana); a B não tem cota confiável. */
const visao = (extra = {}) => ({
  estado: "ok",
  capacidades: ["texto"],
  agentes: [
    {
      agente: "claude",
      fixada: null,
      contas: [
        {
          id: "conta-exemplo-a",
          livre: 40,
          janelas: [
            { janela: "cinco_horas", livre: 60 },
            { janela: "semanal", livre: 40 },
          ],
          reservas: [
            {
              janela: "cinco_horas",
              efetiva: 5,
              fatores: [
                {
                  motivo:
                    "renovação próxima: libera a parcela, o saldo volta logo",
                  delta: -5,
                },
              ],
            },
            {
              janela: "semanal",
              efetiva: 15,
              fatores: [{ motivo: "uso intenso: sobe a reserva", delta: 5 }],
            },
          ],
          fixada: false,
          custo: null,
          autorizada: true,
          capacidades: ["texto"],
          contextoPessoal: false,
          sumida: false,
        },
        {
          id: "conta-exemplo-b",
          livre: null,
          janelas: SEM_LEITURA,
          reservas: [],
          fixada: false,
          custo: null,
          autorizada: false,
          capacidades: [],
          contextoPessoal: false,
          sumida: false,
        },
      ],
      escolha: {
        conta: "conta-exemplo-a",
        motivo:
          "Claude conta-exemplo-a escolhida: margem de 40 após reservas para custo 1; a janela de semana é a mais apertada.",
      },
      escolhaAutomatica: {
        conta: null,
        motivo: "automação adiada: o que sobra está na parcela protegida",
      },
    },
  ],
  ...extra,
});

/**
 * Monta a seção com o Rust simulado. `respostas` troca a resposta de um comando (por nome); os outros
 * devolvem `lista`.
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
  const secao = contasAgentesSecao(() => true);
  host.append(secao.el);
  await secao.reload();
  await flush();
  return { host, calls };
}

const ultimo = (calls, cmd) => calls.filter((c) => c[0] === cmd).at(-1);

/** Os interruptores (role=switch) da tela, pelo nome que o aria-label dá: "Usar no pró-ativo · conta". */
const interruptor = (host, nome) =>
  host
    .find("button")
    .find(
      (b) =>
        b.getAttribute("role") === "switch" &&
        b.getAttribute("aria-label") === nome,
    );

// ── Regras puras ──────────────────────────────────────────────────────────────

test("cota desconhecida é rótulo, nunca número: nem cheia nem zero", () => {
  assert.equal(contas.livreLabel(null), "cota desconhecida");
  assert.equal(contas.livreLabel(0), "0 % livre");
  assert.equal(contas.livreLabel(62), "62 % livre");
});

test("a visão só é aceita no formato que o Rust manda", () => {
  assert.equal(contas.visaoContasValida(visao()), true);
  assert.equal(
    contas.visaoContasValida(visao({ estado: "ausente", agentes: [] })),
    true,
  );
  assert.equal(contas.visaoContasValida({ estado: "ok" }), false);
  assert.equal(contas.visaoContasValida(visao({ estado: "meio" })), false);
  // Saldo que não é número (ex.: "0" como texto) não passa.
  const ruim = visao();
  ruim.agentes[0].contas[0].livre = "40";
  assert.equal(contas.visaoContasValida(ruim), false);
  assert.equal(contas.visaoContasValida(null), false);
});

test("o seletor começa em Automático e manda conta nula para o automático", () => {
  const agente = visao().agentes[0];
  const opcoes = contas.opcoesDoSeletor(agente);
  assert.deepEqual(opcoes[0], ["", "Automático"]);
  assert.deepEqual(
    opcoes.map(([valor]) => valor),
    ["", "conta-exemplo-a", "conta-exemplo-b"],
  );
  assert.deepEqual(contas.pedidoDeFixar("claude", ""), {
    agente: "claude",
    conta: null,
  });
  assert.deepEqual(contas.pedidoDeFixar("claude", "conta-exemplo-b"), {
    agente: "claude",
    conta: "conta-exemplo-b",
  });
});

test("uma fixada que sumiu da leitura continua no seletor, marcada", () => {
  const agente = { ...visao().agentes[0], fixada: "conta-exemplo-x" };
  const opcoes = contas.opcoesDoSeletor(agente);
  assert.ok(
    opcoes.some(
      ([valor, rotulo]) =>
        valor === "conta-exemplo-x" &&
        rotulo === "conta-exemplo-x · não aparece na leitura atual",
    ),
  );
});

// ── A seção no Hub ────────────────────────────────────────────────────────────

test("abrir só lê; cada conta mostra o saldo, e a desconhecida diz 'cota desconhecida'", async () => {
  const { host, calls } = await montar(visao());
  const texto = host.textContent;
  assert.match(texto, /Contas dos agentes/);
  assert.match(texto, /Claude Code/);
  assert.match(texto, /conta-exemplo-a: 40 % livre/);
  assert.match(texto, /conta-exemplo-b: cota desconhecida/);
  // A conta sem leitura não pode aparecer como cheia nem zerada.
  assert.doesNotMatch(texto, /conta-exemplo-b: (0|100) %/);
  assert.match(texto, /Escolhida agora: conta-exemplo-a/);
  assert.match(texto, /Reserva efetiva \(5 horas\): 5%/);
  assert.match(texto, /Reserva efetiva \(Semana\): 15%/);
  assert.match(texto, /uso intenso: sobe a reserva \(\+5%\)/);
  assert.match(texto, /Execução automática agora: adiada/);
  assert.match(
    texto,
    /Automático: o Lumen escolhe, entre as contas com margem, a que renova primeiro\./,
  );
  assert.match(texto, /Por quê: Claude conta-exemplo-a escolhida/);
  assert.match(
    texto,
    /Escolher uma conta aqui não dispara nada; só define qual conta a próxima execução pode usar\./,
  );
  assert.doesNotMatch(texto, /não reserva nada/);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["proativo_escolha", "proativo_reserva"],
    "abrir só lê",
  );
});

test("mostra a reserva viva de pedidos diretos e salva novo valor e ajuste manual por proativo_reserva_definir", async () => {
  const calls = [];
  let reservaAtual = {
    base: 20,
    padrao: 20,
    maxima: 90,
    ajusteManual: null,
  };
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_escolha") return visao();
    if (cmd === "proativo_reserva") return reservaAtual;
    if (cmd === "proativo_reserva_definir") {
      reservaAtual = {
        ...reservaAtual,
        base: args.pedido.base,
        ajusteManual: args.pedido.ajusteManual ?? null,
      };
      return reservaAtual;
    }
    return undefined;
  };
  const sec = contasAgentesSecao(() => true);
  await sec.reload();
  await flush();
  assert.match(sec.el.textContent, /20%/);
  assert.match(
    sec.el.textContent,
    /Reserva automática \(ajusta conforme uso intenso e renovação próxima\)\./,
  );
  assert.doesNotMatch(sec.el.textContent, /\bD13\b/);
  assert.doesNotMatch(sec.el.textContent, /Nenhuma reserva definida ainda/);

  const inputs = sec.el
    .find("input")
    .filter((n) => n.getAttribute("type") === "number");
  const input = inputs[0];
  const inputManual = inputs[1];
  assert.ok(input);
  assert.ok(inputManual);
  input.value = "35";
  inputManual.value = "12";
  const saveBtn = sec.el
    .find("button")
    .find((b) => b.textContent === "Salvar reserva");
  assert.ok(saveBtn);
  saveBtn.fire("click");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_reserva_definir")[1], {
    pedido: { base: 35, ajusteManual: 12 },
  });
  assert.match(sec.el.textContent, /35%/);
  assert.match(
    sec.el.textContent,
    /Ajuste manual ativo: 12% \(substitui os ajustes automáticos da reserva\)\./,
  );
  assert.doesNotMatch(sec.el.textContent, /\bD13\b/);

  // Botão "Voltar ao automático" limpa o ajuste manual preservando a base.
  const clearBtn = sec.el
    .find("button")
    .find((b) => b.textContent === "Voltar ao automático");
  assert.ok(clearBtn);
  clearBtn.fire("click");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_reserva_definir")[1], {
    pedido: { base: 35, ajusteManual: null },
  });
  assert.match(
    sec.el.textContent,
    /Reserva automática \(ajusta conforme uso intenso e renovação próxima\)\./,
  );
});

test("limpar a reserva ou digitar valor fora de 0..maxima bloqueia envio, mostra o limite real e foca o campo", async () => {
  const calls = [];
  const reservaAtual = {
    base: 20,
    padrao: 20,
    maxima: 80,
  };
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_escolha") return visao();
    if (cmd === "proativo_reserva") return reservaAtual;
    return undefined;
  };
  const host = root();
  const sec = contasAgentesSecao(() => true);
  host.append(sec.el);
  await sec.reload();
  await flush();

  const input = sec.el
    .find("input")
    .find((n) => n.getAttribute("type") === "number");
  const saveBtn = sec.el
    .find("button")
    .find((b) => b.textContent === "Salvar reserva");
  assert.ok(input);
  assert.ok(saveBtn);

  // Campo vazio não pode virar 0% silenciosamente.
  input.value = "";
  saveBtn.fire("click");
  await flush();
  assert.equal(ultimo(calls, "proativo_reserva_definir"), undefined);
  assert.match(sec.el.textContent, /A reserva precisa estar entre 0 e 80\./);
  const avisoEl = sec.el.querySelector(".ac-error");
  assert.ok(avisoEl?.id);
  assert.equal(input.getAttribute("aria-invalid"), "true");
  assert.equal(input.getAttribute("aria-describedby"), avisoEl.id);
  assert.equal(document.activeElement, input);

  // Digitar limpa o erro e os atributos de invalidez.
  input.value = "   ";
  input.fire("input");
  assert.equal(input.getAttribute("aria-invalid"), null);
  assert.equal(input.getAttribute("aria-describedby"), null);

  // Somente espaços também é rejeitado.
  saveBtn.fire("click");
  await flush();
  assert.equal(ultimo(calls, "proativo_reserva_definir"), undefined);
  assert.equal(input.getAttribute("aria-invalid"), "true");

  // Acima de r.maxima (80) mostra o limite dinâmico e não envia.
  input.value = "85";
  saveBtn.fire("click");
  await flush();
  assert.equal(ultimo(calls, "proativo_reserva_definir"), undefined);
  assert.match(sec.el.textContent, /A reserva precisa estar entre 0 e 80\./);
  assert.equal(document.activeElement, input);

  // Negativo também é rejeitado.
  input.value = "-1";
  saveBtn.fire("click");
  await flush();
  assert.equal(ultimo(calls, "proativo_reserva_definir"), undefined);
  assert.equal(input.getAttribute("aria-invalid"), "true");
});

test("o seletor manda fixar a conta escolhida e depois volta ao automático", async () => {
  const { host, calls } = await montar(visao());
  const select = host.find("select")[0];
  select.value = "conta-exemplo-b";
  select.fire("change");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_escolha_fixar")[1], {
    pedido: { agente: "claude", conta: "conta-exemplo-b" },
  });

  select.value = "";
  select.fire("change");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_escolha_fixar")[1], {
    pedido: { agente: "claude", conta: null },
  });
});

test("com a conta fixada, a tela diz que ela não muda sozinha e a escolha respeita isso", async () => {
  const base = visao();
  base.agentes[0].fixada = "conta-exemplo-b";
  base.agentes[0].contas[1].fixada = true;
  base.agentes[0].escolha = {
    conta: null,
    motivo:
      "conta fixa conta-exemplo-b: margem insuficiente; a fila aguarda, a troca não é automática",
  };
  const { host } = await montar(base);
  const texto = host.textContent;
  assert.match(texto, /Fixada: conta-exemplo-b\. Não muda sozinha\./);
  assert.match(texto, /Nenhuma conta escolhida agora/);
  assert.match(texto, /a troca não é automática/);
  assert.equal(host.find("select")[0].value, "conta-exemplo-b");
});

test("estado sem OpenUsage é uma linha, sem seletor e sem zero", async () => {
  const { host } = await montar({
    estado: "ausente",
    capacidades: [],
    agentes: [],
  });
  assert.match(
    host.textContent,
    /OpenUsage não está instalado, então as cotas não aparecem aqui\./,
  );
  assert.equal(host.find("select").length, 0);
  assert.equal(host.find("button").length, 0);
});

test("resposta que não é a visão mostra erro e não desenha contas", async () => {
  const { host } = await montar({ estado: "ok", capacidades: [] });
  assert.match(
    host.textContent,
    /Não foi possível carregar as contas dos agentes agora\./,
  );
  assert.equal(host.find("select").length, 0);
});

test("uma troca que o Rust recusa mostra a mensagem e mantém a tela", async () => {
  const { host } = await montar(visao(), {
    proativo_escolha_fixar: () => {
      throw "Esta conta não aparece neste agente agora. Atualize a lista e escolha de novo.";
    },
  });
  const select = host.find("select")[0];
  select.value = "conta-exemplo-b";
  select.fire("change");
  await flush();
  assert.match(host.textContent, /Esta conta não aparece neste agente agora\./);
  assert.match(host.textContent, /Escolhida agora: conta-exemplo-a/);
});

// ── Configuração do dono por conta ────────────────────────────────────────────

test("cada conta começa como o dono deixou: desligada onde não autorizou, e privado desligado", async () => {
  const { host } = await montar(visao());
  assert.equal(
    interruptor(host, "Usar no pró-ativo · conta-exemplo-a").getAttribute(
      "aria-checked",
    ),
    "true",
  );
  assert.equal(
    interruptor(host, "Usar no pró-ativo · conta-exemplo-b").getAttribute(
      "aria-checked",
    ),
    "false",
  );
  assert.equal(
    interruptor(
      host,
      "Pode ver conteúdo privado · conta-exemplo-a",
    ).getAttribute("aria-checked"),
    "false",
  );
  assert.equal(
    interruptor(host, "Texto · conta-exemplo-b").getAttribute("aria-checked"),
    "false",
  );
  assert.match(
    host.textContent,
    /Desligado por padrão: nada é usado até você ligar\./,
  );
  assert.match(host.textContent, /Custo desconhecido/);
});

test("Usar no pró-ativo manda a conta inteira com só essa escolha trocada", async () => {
  const { host, calls } = await montar(visao());
  interruptor(host, "Usar no pró-ativo · conta-exemplo-b").fire("click");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_escolha_configurar")[1], {
    pedido: {
      agente: "claude",
      conta: "conta-exemplo-b",
      autorizada: true,
      capacidades: [],
      contextoPessoal: false,
    },
  });
});

test("desligar Usar no pró-ativo mantém as capacidades e o privado que a tela mostra", async () => {
  const base = visao();
  base.agentes[0].contas[0].contextoPessoal = true;
  const { host, calls } = await montar(base);
  interruptor(host, "Usar no pró-ativo · conta-exemplo-a").fire("click");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_escolha_configurar")[1], {
    pedido: {
      agente: "claude",
      conta: "conta-exemplo-a",
      autorizada: false,
      capacidades: ["texto"],
      contextoPessoal: true,
    },
  });
});

test("cada capacidade liga ou desliga só a dela, na ordem das conhecidas", async () => {
  const { host, calls } = await montar(visao());
  interruptor(host, "Texto · conta-exemplo-b").fire("click");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_escolha_configurar")[1], {
    pedido: {
      agente: "claude",
      conta: "conta-exemplo-b",
      autorizada: false,
      capacidades: ["texto"],
      contextoPessoal: false,
    },
  });

  interruptor(host, "Texto · conta-exemplo-a").fire("click");
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_escolha_configurar")[1], {
    pedido: {
      agente: "claude",
      conta: "conta-exemplo-a",
      autorizada: true,
      capacidades: [],
      contextoPessoal: false,
    },
  });
});

test("Pode ver conteúdo privado manda só esse campo trocado", async () => {
  const { host, calls } = await montar(visao());
  interruptor(host, "Pode ver conteúdo privado · conta-exemplo-a").fire(
    "click",
  );
  await flush();
  assert.deepEqual(ultimo(calls, "proativo_escolha_configurar")[1], {
    pedido: {
      agente: "claude",
      conta: "conta-exemplo-a",
      autorizada: true,
      capacidades: ["texto"],
      contextoPessoal: true,
    },
  });
});

test("autorizada sem nenhuma capacidade avisa que a conta não é escolhida", async () => {
  const base = visao();
  base.agentes[0].contas[0].capacidades = [];
  const { host } = await montar(base);
  assert.match(
    host.textContent,
    /Marque ao menos uma capacidade para esta conta ser escolhida\./,
  );
});

test("conta configurada que sumiu aparece marcada, sem interruptores e sem uso", async () => {
  const base = visao();
  base.agentes[0].contas.push({
    id: "conta-exemplo-x",
    livre: null,
    janelas: [],
    reservas: [],
    fixada: false,
    custo: null,
    autorizada: true,
    capacidades: ["texto"],
    contextoPessoal: false,
    sumida: true,
  });
  const { host } = await montar(base);
  assert.match(
    host.textContent,
    /conta-exemplo-x: não aparece na leitura atual/,
  );
  assert.match(host.textContent, /Guardada, sem uso/);
  assert.equal(
    interruptor(host, "Usar no pró-ativo · conta-exemplo-x"),
    undefined,
  );
  assert.equal(
    contas
      .opcoesDoSeletor(base.agentes[0])
      .some(([v]) => v === "conta-exemplo-x"),
    false,
    "a sumida não entra no seletor se não for a fixada",
  );
});

test("a configuração que o Rust recusa mostra a mensagem e volta os interruptores", async () => {
  const { host } = await montar(visao(), {
    proativo_escolha_configurar: () => {
      throw "Esta conta não aparece neste agente agora. Atualize a lista e escolha de novo.";
    },
  });
  interruptor(host, "Usar no pró-ativo · conta-exemplo-b").fire("click");
  await flush();
  assert.match(host.textContent, /Esta conta não aparece neste agente agora\./);
  assert.equal(
    interruptor(host, "Usar no pró-ativo · conta-exemplo-b").getAttribute(
      "aria-checked",
    ),
    "false",
    "o interruptor volta ao que a última resposta boa mostrou",
  );
  assert.match(host.textContent, /Escolhida agora: conta-exemplo-a/);
});

test("o pedido de configurar e a lista de capacidades são puros e seguem a ordem conhecida", () => {
  const agente = visao().agentes[0];
  const conta = agente.contas[1];
  assert.deepEqual(
    contas.pedidoDeConfigurar(agente, conta, { autorizada: true }),
    {
      agente: "claude",
      conta: "conta-exemplo-b",
      autorizada: true,
      capacidades: [],
      contextoPessoal: false,
    },
  );
  assert.deepEqual(
    contas.capacidadesAlternada(["texto"], "texto", false, ["texto", "codigo"]),
    [],
  );
  assert.deepEqual(
    contas.capacidadesAlternada([], "codigo", true, ["texto", "codigo"]),
    ["codigo"],
  );
  assert.equal(contas.custoLabel(null), "Custo desconhecido");
  assert.equal(contas.capacidadeLabel("texto"), "Texto");
});

test("a visão recusa resposta sem a lista de capacidades ou com um interruptor que não é booleano", () => {
  const sem = visao();
  delete sem.capacidades;
  assert.equal(contas.visaoContasValida(sem), false);
  const ruim = visao();
  ruim.agentes[0].contas[0].autorizada = "sim";
  assert.equal(contas.visaoContasValida(ruim), false);
});

test("escolher um perfil de uso e tipo de pedido chama proativo_conta_sugerida e mostra reserva efetiva e fatores", async () => {
  const { host, calls } = await montar(visao(), {
    proativo_conta_sugerida: (args) => {
      if (args.pedido.perfil === "curto" && args.pedido.direto === true) {
        return {
          conta: "conta-exemplo-a",
          motivo: "Mais folga na janela de 5 h acima da reserva.",
          reservaEfetiva: 15,
          fatores: [{ motivo: "uso intenso: sobe a reserva", delta: 5 }],
        };
      }
      if (args.pedido.perfil === "curto" && args.pedido.direto === false) {
        return {
          conta: null,
          motivo: "Sem margem acima da reserva de 15 na janela de 5 h.",
          reservaEfetiva: 15,
          fatores: [{ motivo: "uso intenso: sobe a reserva", delta: 5 }],
        };
      }
      return {
        conta: null,
        motivo: "Nenhuma conta autorizada tem folga semanal acima da reserva.",
      };
    },
  });

  const seletorPerfil = host
    .find("select")
    .find(
      (s) => s.getAttribute("aria-label") === "Simular perfil para Claude Code",
    );
  const seletorTipo = host
    .find("select")
    .find(
      (s) =>
        s.getAttribute("aria-label") ===
        "Tipo de pedido na prévia para Claude Code",
    );
  assert.ok(seletorPerfil, "seletor de perfil presente no cartão do agente");
  assert.ok(
    seletorTipo,
    "seletor de tipo de pedido presente no cartão do agente",
  );

  seletorPerfil.value = "curto";
  seletorPerfil.fire("change");
  await flush();

  assert.deepEqual(ultimo(calls, "proativo_conta_sugerida"), [
    "proativo_conta_sugerida",
    { pedido: { provedor: "claude", perfil: "curto", direto: true } },
  ]);
  assert.match(host.textContent, /Conta sugerida: conta-exemplo-a/);
  assert.match(
    host.textContent,
    /Por quê: Mais folga na janela de 5 h acima da reserva\./,
  );
  assert.match(host.textContent, /Reserva efetiva: 15%/);
  assert.match(host.textContent, /uso intenso: sobe a reserva \(\+5%\)/);

  // Alternar para execução automática reconsulta com direto: false.
  const seletorTipo2 = host
    .find("select")
    .find(
      (s) =>
        s.getAttribute("aria-label") ===
        "Tipo de pedido na prévia para Claude Code",
    );
  seletorTipo2.value = "automatico";
  seletorTipo2.fire("change");
  await flush();

  assert.deepEqual(ultimo(calls, "proativo_conta_sugerida"), [
    "proativo_conta_sugerida",
    { pedido: { provedor: "claude", perfil: "curto", direto: false } },
  ]);
  assert.match(host.textContent, /Conta sugerida: nenhuma/);
  assert.match(
    host.textContent,
    /Por quê: Sem margem acima da reserva de 15 na janela de 5 h\./,
  );

  // Trocar para perfil longo com conta nula exibe "nenhuma" e o motivo.
  const seletorPerfil2 = host
    .find("select")
    .find(
      (s) => s.getAttribute("aria-label") === "Simular perfil para Claude Code",
    );
  seletorPerfil2.value = "longo";
  seletorPerfil2.fire("change");
  await flush();

  assert.deepEqual(ultimo(calls, "proativo_conta_sugerida"), [
    "proativo_conta_sugerida",
    { pedido: { provedor: "claude", perfil: "longo", direto: false } },
  ]);
  assert.match(host.textContent, /Conta sugerida: nenhuma/);
  assert.match(
    host.textContent,
    /Por quê: Nenhuma conta autorizada tem folga semanal acima da reserva\./,
  );
});

test("validadores e helpers puros de reserva dinâmica e escolha automática", () => {
  assert.equal(
    contas.visaoReservaValida({
      base: 10,
      padrao: 10,
      maxima: 100,
      ajusteManual: 25,
    }),
    true,
  );
  assert.equal(
    contas.visaoReservaValida({
      base: 10,
      padrao: 10,
      maxima: 100,
      ajusteManual: null,
    }),
    true,
  );
  assert.equal(
    contas.visaoReservaValida({
      base: 10,
      padrao: 10,
      maxima: 100,
      ajusteManual: 101,
    }),
    false,
  );
  assert.equal(
    contas.visaoSugestaoValida({
      conta: "conta-exemplo-a",
      motivo: "ok",
      reservaEfetiva: 15,
      fatores: [{ motivo: "uso intenso", delta: 5 }],
    }),
    true,
  );
  assert.equal(
    contas.visaoSugestaoValida({
      conta: "conta-exemplo-a",
      motivo: "ok",
      reservaEfetiva: -1,
    }),
    false,
  );
  const semAuto = visao();
  delete semAuto.agentes[0].escolhaAutomatica;
  assert.equal(contas.visaoContasValida(semAuto), false);
  const semReservas = visao();
  delete semReservas.agentes[0].contas[0].reservas;
  assert.equal(contas.visaoContasValida(semReservas), false);

  assert.equal(
    contas.reservaJanelaTexto({
      janela: "cinco_horas",
      efetiva: 5,
      fatores: [],
    }),
    "Reserva efetiva (5 horas): 5%",
  );
  assert.equal(
    contas.fatoresReservaTexto([
      { motivo: "renovação próxima", delta: -5 },
      { motivo: "conflito", delta: 0 },
    ]),
    "Fatores da reserva: renovação próxima (-5%); conflito (+0%)",
  );
  assert.equal(contas.fatoresReservaTexto([]), "");
  assert.equal(
    contas.escolhaAutomaticaTexto(visao().agentes[0]),
    "Execução automática agora: adiada",
  );
  assert.deepEqual(contas.opcoesDeTipoPedido(), [
    ["direto", "Pedido direto"],
    ["automatico", "Execução automática"],
  ]);

  // Valores acima de 100 são recusados pelos validadores.
  assert.equal(
    contas.visaoReservaValida({
      base: 10,
      padrao: 10,
      maxima: 101,
      ajusteManual: null,
    }),
    false,
  );
  assert.equal(
    contas.visaoSugestaoValida({
      conta: "conta-exemplo-a",
      motivo: "ok",
      reservaEfetiva: 101,
    }),
    false,
  );
  const reservaAcima = visao();
  reservaAcima.agentes[0].contas[0].reservas[0].efetiva = 101;
  assert.equal(contas.visaoContasValida(reservaAcima), false);
});

test("decimal na reserva ou no ajuste manual é recusado com a mensagem existente", async () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_escolha") return visao();
    if (cmd === "proativo_reserva") {
      return { base: 20, padrao: 10, maxima: 100, ajusteManual: null };
    }
    return undefined;
  };
  const host = root();
  const sec = contasAgentesSecao(() => true);
  host.append(sec.el);
  await sec.reload();
  await flush();

  const inputs = sec.el
    .find("input")
    .filter((n) => n.getAttribute("type") === "number");
  const saveBtn = sec.el
    .find("button")
    .find((b) => b.textContent === "Salvar reserva");

  inputs[0].value = "12.5";
  saveBtn.fire("click");
  await flush();
  assert.equal(ultimo(calls, "proativo_reserva_definir"), undefined);
  assert.match(sec.el.textContent, /A reserva precisa estar entre 0 e 100\./);

  inputs[0].value = "20";
  inputs[1].value = "15.5";
  saveBtn.fire("click");
  await flush();
  assert.equal(ultimo(calls, "proativo_reserva_definir"), undefined);
  assert.match(
    sec.el.textContent,
    /O ajuste manual precisa estar entre 0 e 100\./,
  );

  inputs[0].value = "20.0";
  inputs[1].value = "";
  saveBtn.fire("click");
  await flush();
  assert.equal(ultimo(calls, "proativo_reserva_definir"), undefined);
  assert.match(sec.el.textContent, /A reserva precisa estar entre 0 e 100\./);
});

test("falha de proativo_reserva ao abrir vira aviso visível mesmo se proativo_escolha responder depois", async () => {
  let resolverVisao;
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "proativo_escolha") {
      return new Promise((resolve) => {
        resolverVisao = resolve;
      });
    }
    if (cmd === "proativo_reserva") {
      throw "Falha ao ler reserva.";
    }
    return undefined;
  };
  const host = root();
  const sec = contasAgentesSecao(() => true);
  host.append(sec.el);
  const carga = sec.reload();
  await flush();
  resolverVisao(visao());
  await carga;
  await flush();
  assert.match(host.textContent, /Falha ao ler reserva\./);
  assert.match(host.textContent, /Claude Code/);
});

test("salvar reserva, fixar conta e mudar permissão recarregam cartões e prévias abertas", async () => {
  let estado = visao();
  let reservaAtual = { base: 20, padrao: 10, maxima: 100, ajusteManual: null };
  let sugestaoAtual = {
    conta: "conta-exemplo-a",
    motivo: "inicial",
    reservaEfetiva: 15,
  };
  const { host, calls } = await montar(estado, {
    proativo_escolha: () => estado,
    proativo_reserva: () => reservaAtual,
    proativo_reserva_definir: (args) => {
      reservaAtual = {
        ...reservaAtual,
        base: args.pedido.base,
        ajusteManual: args.pedido.ajusteManual ?? null,
      };
      estado = visao();
      estado.agentes[0].contas[0].reservas[1].efetiva = 40;
      return reservaAtual;
    },
    proativo_escolha_fixar: (args) => {
      estado = visao();
      estado.agentes[0].fixada = args.pedido.conta;
      return estado;
    },
    proativo_escolha_configurar: (args) => {
      estado = visao();
      estado.agentes[0].contas[0].autorizada = args.pedido.autorizada;
      return estado;
    },
    proativo_conta_sugerida: () => sugestaoAtual,
  });

  const seletorPerfil = host
    .find("select")
    .find(
      (s) => s.getAttribute("aria-label") === "Simular perfil para Claude Code",
    );
  seletorPerfil.value = "longo";
  seletorPerfil.fire("change");
  await flush();
  assert.match(host.textContent, /Conta sugerida: conta-exemplo-a/);

  // 1) Salvar reserva recarrega visão e reconsulta prévia aberta.
  sugestaoAtual = {
    conta: "conta-exemplo-b",
    motivo: "após reserva",
    reservaEfetiva: 40,
  };
  const inputs = host
    .find("input")
    .filter((i) => i.getAttribute("type") === "number");
  inputs[0].value = "30";
  inputs[1].value = "40";
  host
    .find("button")
    .find((b) => b.textContent === "Salvar reserva")
    .fire("click");
  await flush();
  assert.match(host.textContent, /Reserva efetiva \(Semana\): 40%/);
  assert.match(host.textContent, /Reserva efetiva: 40%/);
  assert.match(host.textContent, /Conta sugerida: conta-exemplo-b/);

  // 2) Fixar conta reconsulta prévia aberta.
  sugestaoAtual = {
    conta: "conta-exemplo-a",
    motivo: "após fixar",
    reservaEfetiva: 40,
  };
  const seletorConta = host
    .find("select")
    .find((s) => s.getAttribute("aria-label") === "Conta de Claude Code");
  seletorConta.value = "conta-exemplo-a";
  seletorConta.fire("change");
  await flush();
  assert.match(host.textContent, /Por quê: após fixar/);

  // 3) Mudar permissão reconsulta prévia aberta e erro limpa prévia antiga.
  sugestaoAtual = Promise.reject("Falha na prévia.");
  interruptor(host, "Usar no pró-ativo · conta-exemplo-a").fire("click");
  await flush();
  assert.doesNotMatch(host.textContent, /Conta sugerida:/);
  assert.match(host.textContent, /Falha na prévia\./);
  assert.equal(
    calls.filter((c) => c[0] === "proativo_conta_sugerida").length,
    4,
  );
});

test("prévia velha some durante carga e resposta fora de ordem é ignorada", async () => {
  const pendentes = [];
  const { host } = await montar(visao(), {
    proativo_reserva: () => ({
      base: 20,
      padrao: 10,
      maxima: 100,
      ajusteManual: null,
    }),
    proativo_conta_sugerida: (args) =>
      new Promise((resolve) => {
        pendentes.push({ args, resolve });
      }),
  });

  const seletorPerfil = () =>
    host
      .find("select")
      .find(
        (s) =>
          s.getAttribute("aria-label") === "Simular perfil para Claude Code",
      );
  seletorPerfil().value = "curto";
  seletorPerfil().fire("change");
  await flush();
  pendentes[0].resolve({
    conta: "conta-exemplo-a",
    motivo: "primeira resposta",
    reservaEfetiva: 15,
  });
  await flush();
  assert.match(host.textContent, /Conta sugerida: conta-exemplo-a/);

  // Ao iniciar nova consulta, a prévia velha some imediatamente durante a carga.
  seletorPerfil().value = "longo";
  seletorPerfil().fire("change");
  await flush();
  assert.doesNotMatch(host.textContent, /primeira resposta/);

  // Mais uma consulta concorrente: resolve a mais nova antes da intermediária.
  seletorPerfil().value = "curto";
  seletorPerfil().fire("change");
  await flush();
  assert.equal(pendentes.length, 3);
  pendentes[2].resolve({
    conta: "conta-exemplo-b",
    motivo: "resposta mais recente",
    reservaEfetiva: 25,
  });
  await flush();
  assert.match(host.textContent, /resposta mais recente/);

  pendentes[1].resolve({
    conta: "conta-exemplo-a",
    motivo: "resposta intermediária atrasada",
    reservaEfetiva: 10,
  });
  await flush();
  assert.match(host.textContent, /resposta mais recente/);
  assert.doesNotMatch(host.textContent, /resposta intermediária atrasada/);
});

test("salvar reserva atualiza reservas efetivas nos cartões e reconsulta prévias abertas", async () => {
  let reservaEfetivaAtual = 15;
  let reservaAtual = {
    base: 20,
    padrao: 20,
    maxima: 90,
    ajusteManual: null,
  };
  const visaoDinamica = () => {
    const v = visao();
    v.agentes[0].contas[0].reservas[1].efetiva = reservaEfetivaAtual;
    return v;
  };
  const { host, calls } = await montar(visaoDinamica(), {
    proativo_escolha: () => visaoDinamica(),
    proativo_reserva: () => reservaAtual,
    proativo_reserva_definir: (args) => {
      reservaAtual = {
        ...reservaAtual,
        base: args.pedido.base,
        ajusteManual: args.pedido.ajusteManual ?? null,
      };
      reservaEfetivaAtual = args.pedido.ajusteManual ?? args.pedido.base;
      return reservaAtual;
    },
    proativo_conta_sugerida: () => ({
      conta: reservaEfetivaAtual >= 35 ? "conta-exemplo-b" : "conta-exemplo-a",
      motivo: `reserva atual ${reservaEfetivaAtual}%`,
      reservaEfetiva: reservaEfetivaAtual,
      fatores: [{ motivo: "ajuste salvo", delta: 0 }],
    }),
  });

  // Abre prévia de perfil para Claude.
  const seletorPerfil = host
    .find("select")
    .find(
      (s) => s.getAttribute("aria-label") === "Simular perfil para Claude Code",
    );
  seletorPerfil.value = "curto";
  seletorPerfil.fire("change");
  await flush();
  assert.match(host.textContent, /Reserva efetiva: 15%/);
  assert.match(host.textContent, /Conta sugerida: conta-exemplo-a/);

  // Salva nova reserva base e ajuste manual.
  const inputBase = host
    .find("input")
    .find(
      (i) => i.getAttribute("aria-label") === "Reserva para pedidos diretos",
    );
  const inputManual = host
    .find("input")
    .find((i) => i.getAttribute("aria-label") === "Ajuste manual (opcional)");
  inputBase.value = "30";
  inputManual.value = "40";
  const salvarBtn = host
    .find("button")
    .find((b) => b.textContent === "Salvar reserva");
  salvarBtn.fire("click");
  await flush();

  assert.match(host.textContent, /Reserva efetiva \(Semana\): 40%/);
  assert.match(host.textContent, /Reserva efetiva: 40%/);
  assert.match(host.textContent, /Conta sugerida: conta-exemplo-b/);
  assert.ok(
    calls.filter((c) => c[0] === "proativo_escolha").length >= 2,
    "deve recarregar a visão de contas após salvar reserva",
  );
  assert.ok(
    calls.filter((c) => c[0] === "proativo_conta_sugerida").length >= 2,
    "deve reconsultar a prévia aberta após salvar reserva",
  );
});

test("fixar conta ou alternar permissão reconsulta a prévia aberta e falha limpa prévia antiga", async () => {
  let estadoAtual = visao();
  let sugestaoResposta = () => ({
    conta: "conta-exemplo-a",
    motivo: "inicial",
    reservaEfetiva: 15,
  });
  const { host, calls } = await montar(estadoAtual, {
    proativo_escolha: () => estadoAtual,
    proativo_reserva: () => ({
      base: 20,
      padrao: 20,
      maxima: 90,
      ajusteManual: null,
    }),
    proativo_escolha_fixar: (args) => {
      estadoAtual = visao();
      estadoAtual.agentes[0].fixada = args.pedido.conta;
      return estadoAtual;
    },
    proativo_escolha_configurar: (args) => {
      estadoAtual = visao();
      estadoAtual.agentes[0].contas[0].autorizada = args.pedido.autorizada;
      return estadoAtual;
    },
    proativo_conta_sugerida: () => sugestaoResposta(),
  });

  const seletorPerfil = host
    .find("select")
    .find(
      (s) => s.getAttribute("aria-label") === "Simular perfil para Claude Code",
    );
  seletorPerfil.value = "longo";
  seletorPerfil.fire("change");
  await flush();
  assert.match(host.textContent, /Conta sugerida: conta-exemplo-a/);

  // Fixar conta-exemplo-b deve atualizar a prévia aberta automaticamente.
  sugestaoResposta = () => ({
    conta: "conta-exemplo-b",
    motivo: "fixada pelo dono",
    reservaEfetiva: 15,
  });
  const seletorConta = host
    .find("select")
    .find((s) => s.getAttribute("aria-label") === "Conta de Claude Code");
  seletorConta.value = "conta-exemplo-b";
  seletorConta.fire("change");
  await flush();
  assert.match(host.textContent, /Conta sugerida: conta-exemplo-b/);
  assert.match(host.textContent, /Por quê: fixada pelo dono/);

  // Alternar permissão com falha na prévia deve remover a prévia antiga e exibir aviso.
  sugestaoResposta = () => Promise.reject("falha temporária na prévia");
  const sw = interruptor(host, "Usar no pró-ativo · conta-exemplo-a");
  sw.fire("click");
  await flush();
  assert.doesNotMatch(host.textContent, /Conta sugerida: conta-exemplo-b/);
  assert.match(host.textContent, /falha temporária na prévia/);
  assert.equal(
    calls.filter((c) => c[0] === "proativo_conta_sugerida").length,
    3,
  );
});

test("respostas fora de ordem da prévia não sobrescrevem seleção ou edição mais recente", async () => {
  const pendentes = [];
  const { host } = await montar(visao(), {
    proativo_reserva: () => ({
      base: 20,
      padrao: 20,
      maxima: 90,
      ajusteManual: null,
    }),
    proativo_conta_sugerida: (args) =>
      new Promise((resolve) => {
        pendentes.push({ args, resolve });
      }),
  });

  const seletorPerfil = host
    .find("select")
    .find(
      (s) => s.getAttribute("aria-label") === "Simular perfil para Claude Code",
    );
  seletorPerfil.value = "curto";
  seletorPerfil.fire("change");
  await flush();

  // Segunda consulta antes da primeira responder.
  const seletorPerfil2 = host
    .find("select")
    .find(
      (s) => s.getAttribute("aria-label") === "Simular perfil para Claude Code",
    );
  seletorPerfil2.value = "longo";
  seletorPerfil2.fire("change");
  await flush();

  assert.equal(pendentes.length, 2);
  // Resolve a segunda primeiro, depois a primeira atrasada.
  pendentes[1].resolve({
    conta: "conta-exemplo-b",
    motivo: "resposta nova",
    reservaEfetiva: 25,
  });
  await flush();
  assert.match(host.textContent, /Conta sugerida: conta-exemplo-b/);
  assert.match(host.textContent, /Por quê: resposta nova/);

  pendentes[0].resolve({
    conta: "conta-exemplo-a",
    motivo: "resposta antiga atrasada",
    reservaEfetiva: 10,
  });
  await flush();
  assert.match(host.textContent, /Conta sugerida: conta-exemplo-b/);
  assert.doesNotMatch(host.textContent, /resposta antiga atrasada/);
});

test("seletor de tipo de pedido fica desabilitado com nota auxiliar até escolher um perfil", async () => {
  const { host, calls } = await montar(visao(), {
    proativo_conta_sugerida: () => ({
      conta: "conta-exemplo-a",
      motivo: "margem suficiente",
      reservaEfetiva: 15,
      fatores: [{ motivo: "uso intenso: sobe a reserva", delta: 5 }],
    }),
  });

  const seletorTipo = host
    .find("select")
    .find(
      (s) =>
        s.getAttribute("aria-label") ===
        "Tipo de pedido na prévia para Claude Code",
    );
  assert.ok(seletorTipo);
  assert.equal(seletorTipo.disabled, true);
  const descId = seletorTipo.getAttribute("aria-describedby");
  assert.ok(descId, "seletor desabilitado deve apontar para a nota auxiliar");
  const nota = host.find("div").find((d) => d.id === descId);
  assert.ok(nota);
  assert.equal(
    nota.textContent,
    "Escolha um perfil de uso primeiro para simular o tipo de pedido.",
  );

  // Disparar change sem perfil selecionado não pode chamar proativo_conta_sugerida.
  seletorTipo.value = "automatico";
  seletorTipo.fire("change");
  await flush();
  assert.equal(
    calls.filter((c) => c[0] === "proativo_conta_sugerida").length,
    0,
  );

  // Escolher um perfil habilita o seletor e remove a nota auxiliar.
  const seletorPerfil = host
    .find("select")
    .find(
      (s) => s.getAttribute("aria-label") === "Simular perfil para Claude Code",
    );
  seletorPerfil.value = "curto";
  seletorPerfil.fire("change");
  await flush();

  const seletorTipoApos = host
    .find("select")
    .find(
      (s) =>
        s.getAttribute("aria-label") ===
        "Tipo de pedido na prévia para Claude Code",
    );
  assert.equal(seletorTipoApos.disabled, false);
  assert.equal(seletorTipoApos.getAttribute("aria-describedby"), null);
  assert.doesNotMatch(
    host.textContent,
    /Escolha um perfil de uso primeiro para simular o tipo de pedido\./,
  );
});

test("textos de reserva em inglês não expõem D13 e exibem unidade % nos fatores", () => {
  setLanguage("en");
  try {
    const autoText = contas.reservaManualTexto({
      base: 20,
      padrao: 20,
      maxima: 90,
      ajusteManual: null,
    });
    const manualText = contas.reservaManualTexto({
      base: 20,
      padrao: 20,
      maxima: 90,
      ajusteManual: 35,
    });
    assert.equal(
      autoText,
      "Automatic reserve (adjusts for heavy use and upcoming resets).",
    );
    assert.equal(
      manualText,
      "Manual override active: 35% (replaces automatic reserve adjustments).",
    );
    assert.doesNotMatch(autoText, /\bD13\b/);
    assert.doesNotMatch(manualText, /\bD13\b/);
    assert.equal(
      contas.fatoresReservaTexto([
        { motivo: "Heavy use: raises reserve", delta: 5 },
      ]),
      "Reserve factors: Heavy use: raises reserve (+5%)",
    );
  } finally {
    setLanguage("pt-BR");
  }
});
