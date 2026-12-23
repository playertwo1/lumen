// The checagens com instrução (fala 5) through the real bridge: nothing runs while paused, and an answer
// waiting for a quiet island is never overwritten by another one. Rust's answers are stubbed.

// The Lumen flag is read once, when i18n loads: set it before anything imports the island.
globalThis.__LUMEN_WINDOWS__ = true;

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { calls, internals, sent } from "./tauri.mjs";

const { Falas } = await import("../src/core/bom-dia.ts");
const { CALAR_MS, chaveCaladaInstrucao } = await import("../src/core/falas.ts");
const { State } = await import("../src/core/state.ts");
const { IlhaInfo } = await import("../src/core/ilha-info.ts");

// Quinta-feira, 10 de dezembro de 2026, às 09h05: dentro da janela de 9h das duas instruções.
const NOW = new Date(2026, 11, 10, 9, 5);
const instrucao = (id) => ({
  id,
  texto: `Me avise de ${id}`,
  hora: 9,
  minuto: 0,
  diasUteis: false,
  ligada: true,
});

const store = new Map();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  },
});

const original = internals.invoke;
let respostas;
let silencio;
const host = { alert: () => true };

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
  calls.length = 0;
  store.clear();
  respostas = [];
  silencio = false;
  Falas.current = null;
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_em_silencio") {
      if (silencio instanceof Error) throw silencio;
      return silencio;
    }
    if (cmd === "falas_instrucao_rodar") {
      calls.push([cmd, args]);
      return respostas.shift() ?? { fim: "pulou", texto: null };
    }
    if (cmd === "tasks_state") return { items: [] };
    if (cmd === "painel_board") return { cards: [] };
    return original(cmd, args);
  };
  State.mode = "hidden";
  State.view = "overview";
  State.paused = false;
  State.pendingApproval = null;
  State.settings.falaInstrucoes = [instrucao("a"), instrucao("b")];
  State.settings.falaCaladas = {};
  IlhaInfo.loaded = true;
  IlhaInfo.sources = [];
  IlhaInfo.events = [];
});

afterEach(() => {
  internals.invoke = original;
  mock.timers.reset();
});

test("com o Lumen pausado nenhuma instrução é checada nem chamada", async () => {
  State.paused = true;
  respostas.push({ fim: "avisou", texto: "Nunca deve sair" });
  await Falas.checkInstrucoes(host, NOW);
  assert.deepEqual(sent("falas_instrucao_rodar"), []);
  assert.equal(Falas.current, null);
});

test("uma fala pendente não é trocada: a próxima checagem espera ela sair", async () => {
  State.mode = "expanded";
  State.view = "chat"; // ocupado: a resposta fica pendente
  respostas.push(
    { fim: "avisou", texto: "Primeiro aviso" },
    { fim: "avisou", texto: "Segundo aviso" },
  );
  await Falas.checkInstrucoes(host, NOW);
  assert.equal(sent("falas_instrucao_rodar").length, 1);
  await Falas.checkInstrucoes(host, NOW);
  assert.equal(
    sent("falas_instrucao_rodar").length,
    1,
    "enquanto houver pendente, nenhuma chamada nova",
  );

  State.mode = "hidden";
  State.view = "overview";
  await Falas.checkInstrucoes(host, NOW);
  assert.match(
    Falas.current.lines.join(" "),
    /Primeiro aviso/,
    "a pendente é a que sai",
  );
  assert.doesNotMatch(Falas.current.lines.join(" "), /Segundo aviso/);
});

test("sem armazenamento, a tentativa que falhou vale nesta sessão: o mesmo disparo não chama o modelo de novo", async () => {
  // Id próprio: a tentativa só da sessão não mexe nas instruções "a" e "b" dos outros testes.
  State.settings.falaInstrucoes = [instrucao("c")];
  const armazenamento = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => null,
      setItem: () => {
        throw new Error("cheio");
      },
      removeItem: () => {},
    },
  });
  try {
    respostas.push(
      { fim: "falhou", texto: null },
      { fim: "avisou", texto: "Na espera certa" },
    );
    await Falas.checkInstrucoes(host, NOW);
    assert.equal(sent("falas_instrucao_rodar").length, 1);
    await Falas.checkInstrucoes(host, new Date(2026, 11, 10, 9, 10));
    assert.equal(
      sent("falas_instrucao_rodar").length,
      1,
      "dentro dos 15 min da tentativa, nada de nova chamada",
    );
    await Falas.checkInstrucoes(host, new Date(2026, 11, 10, 9, 21));
    assert.equal(
      sent("falas_instrucao_rodar").length,
      2,
      "passada a espera, tenta de novo",
    );
    assert.match(Falas.current.lines.join(" "), /Na espera certa/);
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: armazenamento,
    });
  }
});

test("checagem avisada traz Abrir no chat e Menos disso, que cala só ela por 7 dias sem chamar o modelo", async () => {
  respostas.push({ fim: "avisou", texto: "Boleto vence hoje." });
  await Falas.checkInstrucoes(host, NOW);
  assert.equal(Falas.current.kind, "instrucao");
  assert.equal(Falas.current.instrucaoId, "a");
  assert.deepEqual(Falas.current.actions, [
    "abrirChat",
    "depois",
    "menosDisso",
  ]);

  Falas.menosDisso();
  const keyA = chaveCaladaInstrucao("a");
  assert.equal(State.settings.falaCaladas[keyA], NOW.getTime() + CALAR_MS);
  const salvas = sent("save_settings");
  assert.equal(salvas.length, 1);
  assert.equal(salvas[0].settings.falaCaladas[keyA], NOW.getTime() + CALAR_MS);

  // No dia seguinte, "a" continua calada (nenhuma chamada ao modelo para ela); só "b" roda.
  const amanha = new Date(2026, 11, 11, 9, 5);
  State.settings.falaInstrucoes = [instrucao("a")];
  calls.length = 0;
  await Falas.checkInstrucoes(host, amanha);
  assert.deepEqual(
    sent("falas_instrucao_rodar"),
    [],
    "checagem calada não chama o modelo",
  );

  // Com "a" calada e "b" ativa, só "b" é chamada.
  State.settings.falaInstrucoes = [instrucao("a"), instrucao("b")];
  respostas.push({ fim: "pulou", texto: null });
  await Falas.checkInstrucoes(host, amanha);
  assert.deepEqual(
    sent("falas_instrucao_rodar").map((x) => x.id),
    ["b"],
  );

  // Depois de 7 dias, "a" volta a chamar o modelo.
  const depoisDe7Dias = new Date(2026, 11, 17, 9, 5);
  State.settings.falaInstrucoes = [instrucao("a")];
  calls.length = 0;
  respostas.push({ fim: "avisou", texto: "Voltou depois dos 7 dias." });
  await Falas.checkInstrucoes(host, depoisDe7Dias);
  assert.deepEqual(
    sent("falas_instrucao_rodar").map((x) => x.id),
    ["a"],
  );
  assert.match(Falas.current.lines.join(" "), /Voltou depois dos 7 dias/);
});

test("no silêncio configurado ou erro da ponte nenhuma instrução é chamada", async () => {
  respostas.push({ fim: "avisou", texto: "Não deve sair no silêncio" });
  silencio = true;
  await Falas.checkInstrucoes(host, NOW);
  assert.deepEqual(sent("falas_instrucao_rodar"), []);
  assert.equal(Falas.current, null);

  silencio = null;
  await Falas.checkInstrucoes(host, NOW);
  assert.deepEqual(sent("falas_instrucao_rodar"), []);

  silencio = new Error("falha da ponte");
  await Falas.checkInstrucoes(host, NOW);
  assert.deepEqual(sent("falas_instrucao_rodar"), []);
});

test("uma fala pendente gerada antes do silêncio fica suprimida enquanto o silêncio vale", async () => {
  State.mode = "expanded";
  State.view = "chat";
  respostas.push({ fim: "avisou", texto: "Aviso pendente" });
  await Falas.checkInstrucoes(host, NOW);
  assert.equal(sent("falas_instrucao_rodar").length, 1);
  assert.equal(Falas.current, null);

  State.mode = "hidden";
  State.view = "overview";
  silencio = true;
  await Falas.checkInstrucoes(host, NOW);
  assert.equal(Falas.current, null, "suprimida durante o silêncio");

  silencio = null;
  await Falas.checkInstrucoes(host, NOW);
  assert.equal(Falas.current, null, "sem resposta da ponte continua suprimida");

  silencio = false;
  await Falas.checkInstrucoes(host, NOW);
  assert.match(Falas.current.lines.join(" "), /Aviso pendente/);
});

test("Falas.runChecks serializa Bom dia, Fechar o dia e checagens com IA sem perder instrução na mesma janela", async () => {
  State.settings.falaBomDia = true;
  State.settings.falaBomDiaHora = 8;
  State.settings.falaFecharDia = false;
  State.settings.falaInstrucoes = [instrucao("a")];
  respostas.push({
    fim: "avisou",
    texto: "Aviso da checagem junto com Bom dia.",
  });

  await Falas.runChecks(host, NOW);
  assert.deepEqual(
    sent("falas_instrucao_rodar").map((x) => x.id),
    ["a"],
    "checkInstrucoes roda no mesmo ciclo mesmo com Bom dia devido",
  );
  assert.equal(Falas.current.kind, "instrucao");
  assert.equal(Falas.current.instrucaoId, "a");
  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "instrucao", outcome: "mostrou", targetHash: "a" },
  ]);
});

test("Falas.runChecks coalesces disparos sobrepostos em uma única passada seguinte", async () => {
  State.settings.falaBomDia = false;
  State.settings.falaFecharDia = false;
  State.settings.falaInstrucoes = [instrucao("a"), instrucao("b")];
  respostas.push(
    { fim: "pulou", texto: null },
    { fim: "pulou", texto: null },
    { fim: "pulou", texto: null },
  );

  // Dispara 3 vezes sobrepostas: a 1ª roda "a" e as 2 sobrepostas coalescem em uma única passada para "b".
  const p1 = Falas.runChecks(host, NOW);
  const p2 = Falas.runChecks(host, NOW);
  const p3 = Falas.runChecks(host, NOW);
  await Promise.all([p1, p2, p3]);
  assert.deepEqual(
    sent("falas_instrucao_rodar").map((x) => x.id),
    ["a", "b"],
  );
});

test("cota_indisponivel e pausada reagendam tentativa dentro da janela de 60 min sem encerrar o dia", async () => {
  State.settings.falaInstrucoes = [instrucao("a")];
  respostas.push(
    { fim: "cota_indisponivel", texto: null },
    { fim: "pausada", texto: null },
    { fim: "avisou", texto: "Cota carregou na 3ª tentativa." },
  );

  await Falas.checkInstrucoes(host, new Date(2026, 11, 10, 9, 0));
  assert.equal(sent("falas_instrucao_rodar").length, 1);
  assert.equal(Falas.current, null);

  // Antes de 15 min não repete.
  await Falas.checkInstrucoes(host, new Date(2026, 11, 10, 9, 10));
  assert.equal(sent("falas_instrucao_rodar").length, 1);

  // Aos 15 min tenta de novo (recebe pausada -> espera 30 min).
  await Falas.checkInstrucoes(host, new Date(2026, 11, 10, 9, 15));
  assert.equal(sent("falas_instrucao_rodar").length, 2);

  // Aos 45 min (dentro da janela de 60 min) tenta de novo e exibe com targetHash.
  await Falas.checkInstrucoes(host, new Date(2026, 11, 10, 9, 45));
  assert.equal(sent("falas_instrucao_rodar").length, 3);
  assert.match(Falas.current.lines.join(" "), /Cota carregou na 3ª tentativa/);
  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "instrucao", outcome: "mostrou", targetHash: "a" },
  ]);
});

test("falha não marca o dia; sem_cota marca o dia e não tenta de novo na janela (L-MB3)", async () => {
  State.settings.falaInstrucoes = [instrucao("a")];
  respostas.push(
    { fim: "falhou", texto: null },
    { fim: "sem_cota", texto: null },
  );
  const marcados = () =>
    JSON.parse(store.get("lumen.falas.instrucoes.ultimas") ?? "{}");

  await Falas.checkInstrucoes(host, new Date(2026, 11, 10, 9, 0));
  assert.equal(marcados().a, undefined, "falhou não marca o dia");

  // Aos 15 min tenta de novo: recebe sem_cota, que encerra o dia.
  await Falas.checkInstrucoes(host, new Date(2026, 11, 10, 9, 15));
  assert.equal(sent("falas_instrucao_rodar").length, 2);
  assert.equal(marcados().a, "2026-12-10", "sem_cota marca o dia");

  // Nem na espera de 30 min nem depois: o dia já está marcado.
  await Falas.checkInstrucoes(host, new Date(2026, 11, 10, 9, 45));
  assert.equal(sent("falas_instrucao_rodar").length, 2);
  assert.equal(Falas.current, null);
});

test("fala pendente calada antes de abrir não registra Mostrou e libera checagens novas", async () => {
  State.mode = "expanded";
  State.view = "chat";
  respostas.push(
    { fim: "avisou", texto: "Pendente de a" },
    { fim: "avisou", texto: "Nova de b" },
  );
  await Falas.checkInstrucoes(host, NOW);
  assert.equal(Falas.current, null);
  assert.deepEqual(sent("proativo_registrar"), []);

  // Usuário cala "a" enquanto a fala estava pendente e volta ao estado tranquilo.
  State.settings.falaCaladas = {
    [chaveCaladaInstrucao("a")]: NOW.getTime() + CALAR_MS,
  };
  State.mode = "hidden";
  State.view = "overview";
  await Falas.checkInstrucoes(host, NOW);

  assert.equal(Falas.current.instrucaoId, "b");
  assert.match(Falas.current.lines.join(" "), /Nova de b/);
  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "instrucao", outcome: "mostrou", targetHash: "b" },
  ]);
});

test("fala pendente de ontem é limpa por falta de frescor e não bloqueia hoje", async () => {
  State.mode = "expanded";
  State.view = "chat";
  respostas.push(
    { fim: "avisou", texto: "Aviso velho de ontem" },
    { fim: "avisou", texto: "Aviso fresco de hoje" },
  );
  await Falas.checkInstrucoes(host, NOW);
  assert.equal(Falas.current, null);

  // Dia seguinte, ilha tranquila: pendente de ontem é descartada e instrução de hoje roda.
  const amanha = new Date(2026, 11, 11, 9, 5);
  State.mode = "hidden";
  State.view = "overview";
  await Falas.checkInstrucoes(host, amanha);
  assert.match(Falas.current.lines.join(" "), /Aviso fresco de hoje/);
  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "instrucao", outcome: "mostrou", targetHash: "a" },
  ]);
});

test("fala pendente bloqueada pela política adaptativa não abre nem registra Mostrou", async () => {
  State.mode = "expanded";
  State.view = "chat";
  respostas.push({ fim: "avisou", texto: "Aviso bloqueado pela política" });
  await Falas.checkInstrucoes(host, NOW);
  assert.equal(Falas.current, null);

  const prevInvoke = internals.invoke;
  let allowed = false;
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_pode_avisar") {
      return { allowed, resumeNotice: false };
    }
    return prevInvoke(cmd, args);
  };
  try {
    State.mode = "hidden";
    State.view = "overview";
    await Falas.checkInstrucoes(host, NOW);
    assert.equal(Falas.current, null, "política bloqueou a entrega");
    assert.deepEqual(sent("proativo_registrar"), []);

    // Quando a política libera, a fala pendente sai uma vez com targetHash.
    allowed = true;
    await Falas.checkInstrucoes(host, NOW);
    assert.match(
      Falas.current.lines.join(" "),
      /Aviso bloqueado pela política/,
    );
    assert.deepEqual(sent("proativo_registrar"), [
      { alertType: "instrucao", outcome: "mostrou", targetHash: "a" },
    ]);
  } finally {
    internals.invoke = prevInvoke;
  }
});

test("checkInstrucoes envia promessas em aberto e conversas aguardando retorno no retrato e preserva sem leitura", async () => {
  const prevInvoke = internals.invoke;
  let boardResponse = {
    cards: [
      {
        id: "wa-1",
        kind: "conversa",
        column: "esperando",
        title: "Carla Mendes",
        summary: "Aguardando confirmação do prazo",
      },
      {
        id: "prom-1",
        kind: "promessa",
        column: "afazer",
        title: "Enviar minuta do Projeto Orion",
        summary: "Prometido até hoje",
      },
      {
        id: "prom-feita",
        kind: "promessa",
        column: "feito",
        title: "Promessa já encerrada",
        summary: null,
      },
    ],
  };
  internals.invoke = async (cmd, args) => {
    if (cmd === "painel_board") {
      if (boardResponse instanceof Error) throw boardResponse;
      return boardResponse;
    }
    return prevInvoke(cmd, args);
  };
  try {
    State.settings.falaInstrucoes = [instrucao("a")];
    respostas.push({ fim: "pulou", texto: null });
    await Falas.checkInstrucoes(host, NOW);
    const chamadas = sent("falas_instrucao_rodar");
    assert.equal(chamadas.length, 1);
    const ctx = chamadas[0].contexto;
    assert.ok(
      ctx.includes(
        "Conversas aguardando retorno: Carla Mendes (Aguardando confirmação do prazo)",
      ),
    );
    assert.ok(
      ctx.includes(
        "Promessas em aberto: Enviar minuta do Projeto Orion (Prometido até hoje)",
      ),
    );
    assert.ok(!ctx.includes("Promessa já encerrada"));

    // Quando o quadro falha, envia "sem leitura" para todas as seções derivadas dele.
    calls.length = 0;
    boardResponse = new Error("quadro indisponível");
    State.settings.falaInstrucoes = [instrucao("b")];
    respostas.push({ fim: "pulou", texto: null });
    await Falas.checkInstrucoes(host, NOW);
    const chamadasFalha = sent("falas_instrucao_rodar");
    assert.equal(chamadasFalha.length, 1);
    const ctxFalha = chamadasFalha[0].contexto;
    assert.ok(ctxFalha.includes("Conversas: sem leitura"));
    assert.ok(ctxFalha.includes("Conversas aguardando retorno: sem leitura"));
    assert.ok(ctxFalha.includes("Promessas: sem leitura"));
  } finally {
    internals.invoke = prevInvoke;
  }
});
