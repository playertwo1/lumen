import test from "node:test";
import assert from "node:assert/strict";
import {
  bomDia,
  bomDiaDevido,
  horaDoBomDia,
  BOM_DIA_HORA_PADRAO,
  CALAR_MS,
  CUTUCADAS_POR_DIA,
  ROTULO_ACAO,
  calada,
  calar,
  chaveCaladaInstrucao,
  contarCutucada,
  cutucadaCompromisso,
  cutucadaConversa,
  cutucadasHoje,
  podeCutucar,
  adiadas,
  fecharDia,
  fecharDiaDevido,
  horaDoFecharDia,
  planoDeAdiar,
  FECHAR_DIA_HORA_PADRAO,
  podeFalar,
  textoParaFalar,
  agoraEmPalavras,
  falaDaInstrucao,
  falaBalancoSemanal,
  instrucoesDevidas,
  retratoDoDia,
  depoisDaTentativa,
  ESPERAS_INSTRUCAO_MIN,
  MAX_BRIEFING_ACTIONS,
} from "../src/core/falas.ts";

const MIN = 60_000;
// Quinta, 10 de dezembro de 2026, 08:30 no relógio local.
const NOW = new Date(2026, 11, 10, 8, 30, 0);
const ev = (id, title, startMin, lenMin = 30, extra = {}) => ({
  id,
  source: "google",
  title,
  startMs: NOW.getTime() + startMin * MIN,
  endMs: NOW.getTime() + (startMin + lenMin) * MIN,
  allDay: false,
  tz: null,
  ...extra,
});
const task = (id, due_date, extra = {}) => ({
  id,
  text: `Tarefa ${id}`,
  done: false,
  due_date,
  due_time: null,
  priority: "normal",
  alert_minutes: 20,
  created_at: "2026-12-01T00:00:00Z",
  recurrence: null,
  ...extra,
});
const conversa = (title) => ({
  id: title,
  kind: "conversa",
  column: "precisa",
  title,
});
const base = {
  now: NOW,
  events: [],
  tasks: [],
  waiting: [],
  unreadMail: 0,
  showNames: false,
};

test("o bom dia é devido uma vez por dia, do horário até o meio-dia", () => {
  assert.equal(bomDiaDevido(NOW, "", 8), true);
  assert.equal(bomDiaDevido(NOW, "2026-12-09", 8), true);
  assert.equal(bomDiaDevido(NOW, "2026-12-10", 8), false, "já saiu hoje");
  assert.equal(
    bomDiaDevido(new Date(2026, 11, 10, 7, 59), "", 8),
    false,
    "antes do horário",
  );
  assert.equal(bomDiaDevido(new Date(2026, 11, 10, 11, 59), "", 8), true);
  assert.equal(
    bomDiaDevido(new Date(2026, 11, 10, 12, 0), "", 8),
    false,
    "depois do meio-dia o dia é pulado",
  );
  assert.equal(bomDiaDevido(new Date(2026, 11, 10, 6, 0), "", 6), true);
});

test("uma hora inválida volta ao padrão", () => {
  for (const raw of [undefined, null, -1, 12, 23, 7.5, "7"])
    assert.equal(horaDoBomDia(raw), BOM_DIA_HORA_PADRAO);
  assert.equal(horaDoBomDia(0), 0);
  assert.equal(horaDoBomDia(11), 11);
});

test("dia vazio diz isso e oferece ver o dia, depois e menos disso", () => {
  const f = bomDia(base);
  assert.equal(f.title, "Bom dia!");
  assert.deepEqual(f.lines, ["Nada marcado para hoje."]);
  assert.deepEqual(f.actions, ["verDia", "depois", "menosDisso"]);
});

test("a agenda diz o próximo compromisso de hoje e quantos mais", () => {
  const events = [
    ev("a", "Revisão da oficina", 90),
    ev("b", "Café com Nina", 180),
    ev("c", "Já foi", -120),
    ev("d", "Amanhã", 24 * 60),
  ];
  assert.equal(
    bomDia({ ...base, events }).lines[0],
    "Às 10:00, Revisão da oficina, e mais 1 compromisso hoje.",
  );
  assert.equal(
    bomDia({ ...base, events: [ev("a", "Revisão", 90)] }).lines[0],
    "Às 10:00, Revisão.",
  );
  // O que já começou não é "o próximo" do bom dia; dia inteiro também não.
  assert.deepEqual(
    bomDia({
      ...base,
      events: [
        ev("x", "Em andamento", -10, 60),
        ev("y", "Feriado", -510, 1440, { allDay: true }),
      ],
    }).lines,
    ["Nada marcado para hoje."],
  );
});

test("as tarefas contam atrasadas e de hoje", () => {
  const tasks = [
    task("1", "2026-12-09"),
    task("2", "2026-12-10"),
    task("3", "2026-12-10"),
    task("4", "2026-12-11"),
    task("5", "2026-12-08", { done: true }),
  ];
  assert.deepEqual(bomDia({ ...base, tasks }).lines, [
    "1 tarefa atrasada e 2 para hoje.",
  ]);
  assert.deepEqual(
    bomDia({ ...base, tasks: [task("2", "2026-12-10")] }).lines,
    ["1 tarefa para hoje."],
  );
  assert.deepEqual(
    bomDia({
      ...base,
      tasks: [task("1", "2026-12-08"), task("6", "2026-12-07")],
    }).lines,
    ["2 tarefas atrasadas."],
  );
});

test("quem espera: sem nomes por padrão, com nomes só com a opção", () => {
  const waiting = [conversa("Lia Valverde"), conversa("Caio")];
  const sem = bomDia({ ...base, waiting, unreadMail: 4 });
  assert.deepEqual(sem.lines, [
    "2 conversas esperando resposta, 4 e-mails não lidos.",
  ]);
  assert.ok(!sem.lines.join(" ").includes("Lia"));
  assert.deepEqual(sem.actions, [
    "verDia",
    "responder",
    "depois",
    "menosDisso",
  ]);
  assert.deepEqual(bomDia({ ...base, waiting, showNames: true }).lines, [
    "Lia Valverde e mais 1 esperam resposta.",
  ]);
  assert.deepEqual(
    bomDia({
      ...base,
      waiting: [conversa("Lia")],
      showNames: true,
      unreadMail: 1,
    }).lines,
    ["Lia espera resposta, 1 e-mail não lido."],
  );
});

test("sem nenhuma fonte lida não há bom dia: null, para o dia não ser marcado", () => {
  assert.equal(
    bomDia({
      ...base,
      events: null,
      tasks: null,
      waiting: null,
      unreadMail: null,
    }),
    null,
  );
});

test("fonte sem leitura some da fala, nunca vira zero", () => {
  const f = bomDia({
    ...base,
    events: null,
    tasks: [],
    waiting: null,
    unreadMail: null,
  });
  assert.deepEqual(f.lines, ["Nada marcado para hoje."]);
  assert.deepEqual(f.actions, ["verDia", "depois", "menosDisso"]);
});

test("um dia cheio leva as três linhas na ordem: agenda, tarefas, conversas", () => {
  const f = bomDia({
    ...base,
    events: [ev("a", "Revisão", 90)],
    tasks: [task("2", "2026-12-10")],
    waiting: [conversa("Lia")],
    unreadMail: 2,
  });
  assert.deepEqual(f.lines, [
    "Às 10:00, Revisão.",
    "1 tarefa para hoje.",
    "1 conversa esperando resposta, 2 e-mails não lidos.",
  ]);
});

test("o teto de cutucadas é de 3 por dia e recomeça no dia seguinte", () => {
  assert.equal(CUTUCADAS_POR_DIA, 3);
  let c = null;
  for (let i = 0; i < 3; i++) {
    assert.equal(
      podeCutucar(true, {}, "compromisso", c, NOW),
      true,
      `cutucada ${i + 1}`,
    );
    c = contarCutucada(c, NOW);
  }
  assert.equal(cutucadasHoje(c, NOW), 3);
  assert.equal(
    podeCutucar(true, {}, "conversa", c, NOW),
    false,
    "a quarta do dia não abre a fala",
  );
  const amanha = new Date(2026, 11, 11, 8, 0);
  assert.equal(cutucadasHoje(c, amanha), 0);
  assert.equal(podeCutucar(true, {}, "conversa", c, amanha), true);
  assert.deepEqual(contarCutucada(c, amanha), { day: "2026-12-11", n: 1 });
});

test("desligadas, nenhuma cutucada abre a fala", () => {
  assert.equal(podeCutucar(false, {}, "compromisso", null, NOW), false);
});

test("Menos disso cala só aquele tipo por 7 dias e limpa prazos vencidos", () => {
  const t0 = NOW.getTime();
  const caladas = calar({ velho: t0 - 1 }, "conversa", t0);
  assert.deepEqual(caladas, { conversa: t0 + CALAR_MS });
  assert.equal(calada(caladas, "conversa", t0 + CALAR_MS - 1), true);
  assert.equal(
    calada(caladas, "conversa", t0 + CALAR_MS),
    false,
    "no fim dos 7 dias volta",
  );
  assert.equal(calada(caladas, "compromisso", t0), false);
  assert.equal(podeCutucar(true, caladas, "conversa", null, NOW), false);
  assert.equal(podeCutucar(true, caladas, "compromisso", null, NOW), true);
  assert.equal(calada(undefined, "conversa", t0), false);
});

test("compromisso daqui a pouco: Entrar só com link", () => {
  const com = cutucadaCompromisso(
    ev("a", "Revisão da oficina", 10, 30, {
      link: "https://meet.example.test/x",
    }),
    NOW.getTime(),
  );
  assert.equal(com.kind, "compromisso");
  assert.equal(com.title, "Em 10 min");
  assert.deepEqual(com.lines, ["Revisão da oficina, às 08:40."]);
  assert.deepEqual(com.actions, ["entrar", "verAgenda", "menosDisso"]);
  assert.equal(com.link, "https://meet.example.test/x");
  const sem = cutucadaCompromisso(ev("b", "  ", 9.5), NOW.getTime());
  assert.equal(sem.title, "Em 10 min");
  assert.deepEqual(sem.lines[0], "Compromisso, às 08:39.");
  assert.deepEqual(sem.actions, ["verAgenda", "depois", "menosDisso"]);
});

test("conversa esperando: só a contagem, nunca o nome", () => {
  assert.deepEqual(cutucadaConversa(1).lines, [
    "Uma conversa espera a sua resposta faz um tempo.",
  ]);
  assert.deepEqual(cutucadaConversa(3).lines, [
    "3 conversas esperam a sua resposta faz um tempo.",
  ]);
  assert.deepEqual(cutucadaConversa(1).actions, [
    "responder",
    "depois",
    "menosDisso",
  ]);
});

test("fechar o dia: só em dia útil, uma vez, das 18h às 22h", () => {
  const qui18 = new Date(2026, 11, 10, 18, 5);
  assert.equal(fecharDiaDevido(qui18, "", 18), true);
  assert.equal(fecharDiaDevido(qui18, "2026-12-10", 18), false, "já saiu hoje");
  assert.equal(fecharDiaDevido(new Date(2026, 11, 10, 17, 59), "", 18), false);
  assert.equal(
    fecharDiaDevido(new Date(2026, 11, 10, 22, 0), "", 18),
    false,
    "depois das 22h é silêncio",
  );
  assert.equal(
    fecharDiaDevido(new Date(2026, 11, 12, 18, 30), "", 18),
    false,
    "sábado",
  );
  assert.equal(
    fecharDiaDevido(new Date(2026, 11, 13, 18, 30), "", 18),
    false,
    "domingo",
  );
  assert.equal(
    fecharDiaDevido(new Date(2026, 11, 14, 18, 30), "", 18),
    true,
    "segunda",
  );
  for (const raw of [undefined, 14, 22, 18.5])
    assert.equal(horaDoFecharDia(raw), FECHAR_DIA_HORA_PADRAO);
  assert.equal(horaDoFecharDia(21), 21);
});

test("fechar o dia diz o que ficou e some sem nada de hoje", () => {
  const noite = new Date(2026, 11, 10, 18, 30);
  assert.equal(
    fecharDia(
      [task("4", "2026-12-11"), task("2", "2026-12-10", { done: true })],
      noite,
    ),
    null,
  );
  const f = fecharDia(
    [task("1", "2026-12-09"), task("2", "2026-12-10"), task("3", "2026-12-10")],
    noite,
  );
  assert.equal(f.title, "Fechando o dia");
  assert.deepEqual(f.lines, ["Ficaram 2 tarefas de hoje e 1 atrasada."]);
  assert.deepEqual(f.actions, ["adiarTudo", "verDia", "depois", "menosDisso"]);
  assert.deepEqual(fecharDia([task("2", "2026-12-10")], noite).lines, [
    "Ficou 1 tarefa de hoje.",
  ]);
  assert.deepEqual(
    fecharDia([task("1", "2026-12-08"), task("0", "2026-12-07")], noite).lines,
    ["Ficaram 2 tarefas atrasadas."],
  );
});

test("adiar tudo leva hoje e atrasadas para amanhã com a mesma hora, sem mexer nas recorrentes", () => {
  const noite = new Date(2026, 11, 10, 18, 30);
  const rec = { freq: "daily", interval: 1 };
  const plano = planoDeAdiar(
    [
      task("1", "2026-12-09"),
      task("2", "2026-12-10", { due_time: "15:00" }),
      task("3", "2026-12-10", { recurrence: rec }),
      task("4", "2026-12-11"),
      task("5", null),
    ],
    noite,
  );
  assert.deepEqual(plano, [
    {
      id: "1",
      antes: { due_date: "2026-12-09", due_time: null },
      depois: { due_date: "2026-12-11", due_time: null },
    },
    {
      id: "2",
      antes: { due_date: "2026-12-10", due_time: "15:00" },
      depois: { due_date: "2026-12-11", due_time: "15:00" },
    },
  ]);
  // Só recorrentes: a fala aparece, mas sem "Adiar tudo".
  assert.deepEqual(
    fecharDia([task("3", "2026-12-10", { recurrence: rec })], noite).actions,
    ["verDia", "depois", "menosDisso"],
  );
  // Virada do mês: amanhã é 1º de janeiro.
  assert.equal(
    planoDeAdiar([task("x", "2026-12-31")], new Date(2026, 11, 31, 19, 0))[0]
      .depois.due_date,
    "2027-01-01",
  );
});

test("bomDia inclui linha concisa de memória relevante e omite quando vazia", () => {
  const f1 = bomDia({
    ...base,
    memoriaNotas: ["Cliente prefere reuniões de manhã"],
  });
  assert.ok(
    f1.lines.some((l) =>
      l.includes("Memória relevante: Cliente prefere reuniões de manhã"),
    ),
  );
  const f2 = bomDia({
    ...base,
    memoriaNotas: ["Nota um", "Nota dois", "Nota três"],
  });
  const memLines = f2.lines.filter((l) => l.startsWith("Memória relevante:"));
  assert.equal(memLines.length, 1);
  assert.ok(memLines[0].includes("(+2)"));

  const fEmpty = bomDia({ ...base, memoriaNotas: [] });
  assert.equal(
    fEmpty.lines.some((l) => l.startsWith("Memória relevante:")),
    false,
  );
});

test("fecharDia considera promessas, conversas e agenda cedo de amanhã mesmo sem tarefas", () => {
  const noite = new Date(2026, 11, 10, 18, 30);
  const amanha8h = new Date(2026, 11, 11, 8, 30).getTime();
  const amanha14h = new Date(2026, 11, 11, 14, 0).getTime();
  const f = fecharDia([], noite, {
    promises: [
      {
        id: "p1",
        kind: "promessa",
        title: "Enviar contrato",
        column: "precisa",
      },
    ],
    waiting: [
      {
        id: "w1",
        kind: "whatsapp",
        title: "Contato A",
        column: "precisa",
      },
    ],
    waitingOther: [
      {
        id: "wo1",
        kind: "whatsapp",
        title: "Contato B",
        column: "esperando",
      },
    ],
    tomorrowEvents: [
      {
        id: "e1",
        title: "Daily",
        startMs: amanha8h,
        endMs: amanha8h + 30 * 60_000,
        allDay: false,
      },
      {
        id: "e2",
        title: "Tarde",
        startMs: amanha14h,
        endMs: amanha14h + 60 * 60_000,
        allDay: false,
      },
    ],
    showNames: false,
  });
  assert.ok(f);
  assert.equal(f.kind, "fecharDia");
  assert.equal(f.actions.includes("adiarTudo"), false);
  assert.deepEqual(f.actions, ["verDia", "depois", "menosDisso"]);
  assert.ok(f.lines.some((l) => l.includes("1 conversa esperando resposta")));
  assert.ok(f.lines.some((l) => l.includes("1 promessa em aberto")));
  assert.ok(f.lines.some((l) => l.includes("1 conversa aguardando retorno")));
  assert.ok(
    f.lines.some((l) => l.includes("Amanhã cedo:") && l.includes("Daily")),
  );
  assert.equal(
    f.lines.some((l) => l.includes("Contato A") || l.includes("Contato B")),
    false,
    "showNames=false não deve expor nomes no fecharDia",
  );
  assert.equal(
    f.lines.some((l) => l.includes("Tarde")),
    false,
    "compromissos após 10h não entram em Amanhã cedo",
  );
});

test("depois de adiar: quantas foram, com Desfazer, e as que falharam", () => {
  assert.deepEqual(adiadas(3, 0), {
    kind: "adiadas",
    title: "Até amanhã!",
    lines: ["3 tarefas foram para amanhã."],
    actions: ["desfazer", "fechar"],
  });
  assert.deepEqual(adiadas(1, 1).lines, [
    "1 tarefa foi para amanhã.",
    "1 não deu para adiar; veja em Meu dia.",
  ]);
  assert.deepEqual(adiadas(0, 2).actions, ["verDia", "fechar"]);
  assert.equal(ROTULO_ACAO.fechar, "Fechar");
});

test("ler em voz alta: só ligado, fora do silêncio configurado, e nunca o Até amanhã", () => {
  const f = bomDia({ ...base, events: [ev("a", "Revisão", 90)] });
  assert.equal(textoParaFalar(f), "Bom dia! Às 10:00, Revisão.");
  assert.equal(podeFalar(false, f, false), false);
  assert.equal(podeFalar(true, f, false), true);
  assert.equal(podeFalar(true, f, true), false);
  assert.equal(podeFalar(true, adiadas(2, 0), false), false);
});

test("checagem com instrução: ligada, no dia certo, na janela de 1 h e uma vez por dia", () => {
  const i = (extra = {}) => ({
    id: "i1",
    texto: "Me avise do banco",
    hora: 8,
    minuto: 0,
    diasUteis: true,
    ligada: true,
    ...extra,
  });
  assert.deepEqual(
    instrucoesDevidas([i()], NOW, {}).map((x) => x.id),
    ["i1"],
  );
  assert.deepEqual(
    instrucoesDevidas([i()], NOW, { i1: "2026-12-10" }),
    [],
    "já rodou hoje",
  );
  assert.deepEqual(
    instrucoesDevidas([i()], NOW, { i1: "2026-12-09" }).length,
    1,
  );
  assert.deepEqual(instrucoesDevidas([i({ ligada: false })], NOW, {}), []);
  assert.deepEqual(instrucoesDevidas([i({ texto: "  " })], NOW, {}), []);
  assert.deepEqual(
    instrucoesDevidas([i({ hora: 8, minuto: 31 })], NOW, {}),
    [],
    "antes do horário",
  );
  assert.deepEqual(
    instrucoesDevidas([i({ hora: 7, minuto: 30 })], NOW, {}),
    [],
    "a janela de 1 h acabou às 08:30",
  );
  assert.deepEqual(
    instrucoesDevidas([i({ hora: 7, minuto: 31 })], NOW, {}).length,
    1,
  );
  const sabado = new Date(2026, 11, 12, 8, 30);
  assert.deepEqual(instrucoesDevidas([i()], sabado, {}), [], "só dias úteis");
  assert.deepEqual(
    instrucoesDevidas([i({ diasUteis: false })], sabado, {}).length,
    1,
  );
  assert.deepEqual(instrucoesDevidas(undefined, NOW, {}), []);
});

test("o retrato do dia leva só o que a ilha mostra e diz quando uma fonte não respondeu", () => {
  assert.equal(agoraEmPalavras(NOW), "quinta, 10/12/2026, 08:30");
  const r = retratoDoDia({
    now: NOW,
    events: [ev("a", "Revisão", 90)],
    tasks: [task("1", "2026-12-09"), task("2", "2026-12-10")],
    waiting: [{ ...conversa("Lia"), summary: "Pediu o orçamento" }],
    mails: [{ senderName: "Banco X", subject: "Boleto vence hoje" }],
  });
  assert.equal(
    r,
    [
      "Agenda de hoje: 10:00-10:30 Revisão",
      "Tarefas atrasadas: Tarefa 1",
      "Tarefas de hoje: Tarefa 2",
      "Conversas esperando resposta: Lia (Pediu o orçamento)",
      "E-mails não lidos: Banco X: Boleto vence hoje",
    ].join("\n"),
  );
  assert.equal(
    retratoDoDia({
      now: NOW,
      events: null,
      tasks: null,
      waiting: null,
      mails: null,
    }),
    "Agenda: sem leitura\nTarefas: sem leitura\nConversas: sem leitura\nE-mails: sem leitura",
  );
  assert.equal(
    retratoDoDia({ now: NOW, events: [], tasks: [], waiting: [], mails: [] }),
    "Agenda de hoje: nada\nTarefas atrasadas: nenhuma\nTarefas de hoje: nenhuma\nConversas esperando resposta: nenhuma\nE-mails não lidos: nenhum",
  );
});

test("o retrato do dia formata notas pendentes e pendências abertas dentro dos limites e relata sem leitura", () => {
  const semLeitura = retratoDoDia({
    now: NOW,
    events: [],
    tasks: [],
    waiting: [],
    mails: [],
    notes: null,
  });
  assert.ok(semLeitura.endsWith("\nNotas: sem leitura"));

  const longa = "A".repeat(120);
  const nota = (id, overrides = {}) => ({
    id,
    title: `Nota ${id}`,
    start: 1_000,
    startLocal: "2026-12-10 08:00",
    status: "ready",
    summary: `Resumo ${id}`,
    keyPoints: [],
    todos: [],
    review: "pending",
    commentCount: 0,
    ...overrides,
  });

  const notes = [
    nota("gravando", { status: "recording" }),
    nota("arquivada", { review: "archived" }),
    nota("1", {
      title: `Reunião ${longa}`,
      summary: `Resumo ${longa}`,
      todos: [
        { id: "t1", text: `Enviar minuta ${longa}`, done: false },
        { id: "t2", text: "Já feita", done: true },
        { id: "t3", text: "Já convertida", done: false, taskId: "task-1" },
      ],
    }),
    nota("2", {
      review: "kept",
      todos: Array.from({ length: 10 }, (_, idx) => ({
        id: `k${idx}`,
        text: `Ação ${idx + 1}`,
        done: false,
      })),
    }),
    nota("3"),
    nota("4"),
    nota("5"),
    nota("6"),
    nota("7"),
  ];

  const r = retratoDoDia({
    now: NOW,
    events: [],
    tasks: [],
    waiting: [],
    mails: [],
    notes,
  });
  const linhas = r.split("\n");
  const linhaRevisar = linhas.find((l) => l.startsWith("Notas para revisar: "));
  const linhaPendencias = linhas.find((l) =>
    l.startsWith("Pendências em notas: "),
  );
  assert.ok(linhaRevisar);
  assert.ok(linhaPendencias);
  assert.ok(!linhaRevisar.includes("gravando"));
  assert.ok(!linhaRevisar.includes("arquivada"));
  assert.ok(!linhaRevisar.includes("Nota 2"), "nota kept não entra em revisar");
  assert.ok(
    !linhaRevisar.includes("Nota 7"),
    "revisão limitada a 5 notas pendentes",
  );
  assert.ok(linhaRevisar.includes("…"), "título e resumo longos são truncados");
  assert.equal(linhaRevisar.split("; ").length, 5);

  assert.ok(!linhaPendencias.includes("Já feita"));
  assert.ok(!linhaPendencias.includes("Já convertida"));
  assert.ok(linhaPendencias.includes("Enviar minuta"));
  assert.equal(
    linhaPendencias.split("; ").length,
    8,
    "pendências limitadas a 8 itens",
  );
  assert.ok(!linhaPendencias.includes("Ação 8"));
});

test("a fala da checagem leva o texto do modelo e oferece Abrir no chat e Menos disso", () => {
  assert.equal(ROTULO_ACAO.abrirChat, "Abrir no chat");
  assert.equal(chaveCaladaInstrucao("i1"), "instrucao:i1");

  const semId = falaDaInstrucao("O banco mandou o boleto que vence hoje.");
  assert.equal(semId.kind, "instrucao");
  assert.deepEqual(semId.lines, ["O banco mandou o boleto que vence hoje."]);
  assert.deepEqual(semId.actions, ["abrirChat", "depois", "menosDisso"]);
  assert.equal(semId.instrucaoId, undefined);

  const comId = falaDaInstrucao(
    "O banco mandou o boleto que vence hoje.",
    "i1",
  );
  assert.equal(comId.kind, "instrucao");
  assert.equal(comId.instrucaoId, "i1");
  assert.deepEqual(comId.lines, ["O banco mandou o boleto que vence hoje."]);
  assert.deepEqual(comId.actions, ["abrirChat", "depois", "menosDisso"]);
});

test("checagem calada por 7 dias não é devida até o prazo vencer", () => {
  const i1 = {
    id: "i1",
    texto: "Me avise do banco",
    hora: 8,
    minuto: 0,
    diasUteis: false,
    ligada: true,
  };
  const i2 = { ...i1, id: "i2", texto: "Me avise de clientes" };
  const t0 = NOW.getTime();
  const caladas = calar({}, chaveCaladaInstrucao("i1"), t0);
  assert.deepEqual(
    instrucoesDevidas([i1, i2], NOW, {}, {}, caladas).map((x) => x.id),
    ["i2"],
    "só a checagem calada fica de fora",
  );
  const antesDeVencer = new Date(t0 + CALAR_MS - 1);
  assert.equal(
    calada(caladas, chaveCaladaInstrucao("i1"), antesDeVencer.getTime()),
    true,
  );
  const depoisDe7Dias = new Date(2026, 11, 17, 8, 30, 0);
  assert.deepEqual(
    instrucoesDevidas([i1, i2], depoisDe7Dias, {}, {}, caladas).map(
      (x) => x.id,
    ),
    ["i1", "i2"],
    "passados 7 dias volta a rodar",
  );
});

test("checagem que falhou tenta de novo aos 15 e 30 min, dentro da janela, e o fim que encerra marca o dia (L-MB3)", () => {
  const i = {
    id: "i1",
    texto: "Me avise do banco",
    hora: 8,
    minuto: 0,
    diasUteis: true,
    ligada: true,
  };
  const t0 = new Date(2026, 11, 10, 8, 0);
  assert.deepEqual(ESPERAS_INSTRUCAO_MIN, [15, 30]);
  // Fins terminais encerram o dia sem novas tentativas; estados transitórios ("cota_indisponivel", "sem_cota",
  // "pausada", "silencio", "sem_cerebro", "falhou", "ocupado" e null) tentam de novo dentro da janela de 60 min.
  for (const fim of [
    "avisou",
    "pulou",
    "sem_novidade",
    "teto",
    "desligada",
    "sem_registro",
  ]) {
    assert.equal(depoisDaTentativa(fim, undefined, t0), null, fim);
  }
  for (const fim of [
    "cota_indisponivel",
    "sem_cota",
    "pausada",
    "silencio",
    "sem_cerebro",
    "falhou",
    "ocupado",
    null,
  ]) {
    assert.notEqual(
      depoisDaTentativa(fim, undefined, t0),
      null,
      `${fim} tenta de novo`,
    );
  }
  const t1 = depoisDaTentativa("falhou", undefined, t0);
  assert.deepEqual(t1, {
    dia: "2026-12-10",
    n: 1,
    depoisMs: t0.getTime() + 15 * MIN,
  });
  assert.deepEqual(
    instrucoesDevidas([i], new Date(2026, 11, 10, 8, 14), {}, { i1: t1 }),
    [],
    "ainda na espera",
  );
  assert.equal(
    instrucoesDevidas([i], new Date(2026, 11, 10, 8, 15), {}, { i1: t1 })
      .length,
    1,
  );
  const t15 = new Date(2026, 11, 10, 8, 15);
  const t2 = depoisDaTentativa(null, t1, t15);
  assert.deepEqual(t2, {
    dia: "2026-12-10",
    n: 2,
    depoisMs: t15.getTime() + 30 * MIN,
  });
  assert.equal(
    depoisDaTentativa("ocupado", t2, new Date(2026, 11, 10, 8, 45)),
    null,
    "a terceira tentativa encerra o dia",
  );
  // A janela de 1 h vale mesmo com uma tentativa pendente.
  assert.deepEqual(
    instrucoesDevidas(
      [i],
      new Date(2026, 11, 10, 9, 0),
      {},
      { i1: { dia: "2026-12-10", n: 1, depoisMs: 0 } },
    ),
    [],
  );
  // Uma tentativa de ontem não segura hoje.
  assert.equal(
    instrucoesDevidas(
      [i],
      new Date(2026, 11, 11, 8, 5),
      {},
      { i1: { dia: "2026-12-10", n: 2, depoisMs: Date.now() * 2 } },
    ).length,
    1,
  );
  assert.deepEqual(
    depoisDaTentativa(
      "sem_cerebro",
      { dia: "2026-12-09", n: 2, depoisMs: 0 },
      t0,
    )?.n,
    1,
    "o dia novo começa do zero",
  );
});

test("o bom dia diz que conta conectada não deu para ler e oferece Reconectar (L-MB4)", () => {
  const semLeitura = [
    { nome: "Google Agenda", pagina: "agenda" },
    { nome: "e-mail", pagina: "mailOverview" },
  ];
  const f = bomDia({ ...base, semLeitura });
  assert.equal(f.lines.at(-1), "Não consegui ler: Google Agenda e e-mail.");
  assert.deepEqual(f.actions, ["verDia", "reconectar", "depois", "menosDisso"]);
  assert.equal(f.pagina, "agenda");
  const um = bomDia({
    ...base,
    semLeitura: [
      { nome: "e-mail", pagina: "mailOverview" },
      { nome: "e-mail", pagina: "mailOverview" },
    ],
  });
  assert.equal(um.lines.at(-1), "Não consegui ler: e-mail.");
  assert.equal(um.pagina, "mailOverview");
  // Com conversa esperando, "Responder" fica no lugar do botão; a linha continua.
  const comConversa = bomDia({
    ...base,
    waiting: [conversa("Lia")],
    semLeitura,
  });
  assert.deepEqual(comConversa.actions, [
    "verDia",
    "responder",
    "depois",
    "menosDisso",
  ]);
  assert.equal(
    comConversa.lines.at(-1),
    "Não consegui ler: Google Agenda e e-mail.",
  );
  assert.ok(comConversa.lines.length <= 3);
  // Tudo lido: nada muda.
  const ok = bomDia({ ...base, semLeitura: [] });
  assert.ok(!ok.actions.includes("reconectar"));
  assert.equal(ok.pagina, undefined);
  assert.deepEqual(bomDia(base), ok);
});

test("o que não deu para ler entra no fim e nenhuma das outras linhas se perde", () => {
  const semLeitura = [{ nome: "e-mail", pagina: "mailOverview" }];
  const f = bomDia({
    ...base,
    events: [ev("a", "Revisão", 90)],
    tasks: [task("2", "2026-12-10")],
    waiting: [conversa("Lia")],
    unreadMail: 2,
    semLeitura,
  });
  assert.deepEqual(f.lines, [
    "Às 10:00, Revisão.",
    "1 tarefa para hoje.",
    "1 conversa esperando resposta, 2 e-mails não lidos.",
    "Não consegui ler: e-mail.",
  ]);
  assert.deepEqual(f.actions, ["verDia", "responder", "depois", "menosDisso"]);
});

test("sem nenhuma linha, só a fonte que faltou aparece: nada de 'Nada marcado para hoje.' junto", () => {
  const f = bomDia({
    ...base,
    semLeitura: [{ nome: "Google Agenda", pagina: "agenda" }],
  });
  assert.deepEqual(f.lines, ["Não consegui ler: Google Agenda."]);
  assert.deepEqual(f.actions, ["verDia", "reconectar", "depois", "menosDisso"]);
  assert.equal(f.pagina, "agenda");
});

test("as quatro fontes sem resposta, mas uma conta sem leitura: a fala sai só com o que faltou e Reconectar", () => {
  const f = bomDia({
    now: NOW,
    events: null,
    tasks: null,
    waiting: null,
    unreadMail: null,
    showNames: false,
    semLeitura: [{ nome: "e-mail", pagina: "mailOverview" }],
  });
  assert.ok(f, "a fala não some");
  assert.deepEqual(f.lines, ["Não consegui ler: e-mail."]);
  assert.deepEqual(f.actions, ["verDia", "reconectar", "depois", "menosDisso"]);
  assert.equal(f.pagina, "mailOverview");
  // Sem fonte nenhuma e sem conta sem leitura, continua não havendo o que dizer.
  assert.equal(
    bomDia({
      now: NOW,
      events: null,
      tasks: null,
      waiting: null,
      unreadMail: null,
      showNames: false,
      semLeitura: [],
    }),
    null,
  );
});

test("o bom dia inclui promessas em aberto e conversas aguardando retorno respeitando Mostrar nomes", () => {
  const promessa = (id, title) => ({
    id,
    kind: "promessa",
    column: "afazer",
    title,
  });
  const aguardando = (title) => ({
    id: `esp-${title}`,
    kind: "conversa",
    column: "esperando",
    title,
  });

  const semNomes = bomDia({
    ...base,
    promises: [
      promessa("p1", "Enviar contrato"),
      promessa("p2", "Confirmar agenda"),
    ],
    waitingOther: [aguardando("Ana Sintética"), aguardando("Bruno Sintético")],
    showNames: false,
  });
  assert.deepEqual(semNomes.lines, [
    "2 promessas em aberto.",
    "2 conversas aguardando retorno.",
  ]);
  assert.ok(!semNomes.lines.join(" ").includes("Ana"));

  const comNomes = bomDia({
    ...base,
    promises: [promessa("p1", "Enviar contrato")],
    waitingOther: [aguardando("Ana Sintética")],
    showNames: true,
  });
  assert.deepEqual(comNomes.lines, [
    "1 promessa em aberto.",
    "Aguardando resposta de Ana Sintética.",
  ]);

  // Zero ou null omite as linhas sem ruído.
  const zerado = bomDia({
    ...base,
    promises: [],
    waitingOther: null,
  });
  assert.deepEqual(zerado.lines, ["Nada marcado para hoje."]);
});

test("o bom dia anexa confirmarAcao como botão principal quando há ação preparada do resumo do dia", () => {
  const f = bomDia({
    ...base,
    tasks: [task("1", "2026-12-10")],
    preparedAction: {
      id: "pa-morning-1",
      decisionToken: "tok-morning-1",
      actionLabel: "Cobrar",
      title: "Cobrar Bruno",
      context: "Sem retorno há 3 dias",
      draftPreview: "Oi Bruno, conseguiu ver o documento?",
    },
  });
  assert.deepEqual(f.actions, [
    "confirmarAcao",
    "perguntarLumen",
    "verDia",
    "depois",
    "menosDisso",
  ]);
  assert.equal(f.actionId, "pa-morning-1");
  assert.equal(f.decisionToken, "tok-morning-1");
  assert.equal(f.confirmLabel, "Cobrar");
  assert.equal(f.draftPreview, "Oi Bruno, conseguiu ver o documento?");
  assert.ok(
    f.lines.includes("Rascunho: Oi Bruno, conseguiu ver o documento?"),
    "exibe prévia concisa do rascunho na fala matinal",
  );
  assert.deepEqual(f.preparedActionContext, {
    id: "pa-morning-1",
    source: "daily_briefing",
    title: "Cobrar Bruno",
    context: "Sem retorno há 3 dias",
    draftPreview: "Oi Bruno, conseguiu ver o documento?",
  });
  assert.equal(ROTULO_ACAO.perguntarLumen, "Perguntar à Lúmen");

  // Com fonte indisponível, mantém Reconectar ao lado do botão confirmarAcao e perguntarLumen.
  const comFalha = bomDia({
    ...base,
    semLeitura: [{ nome: "e-mail", pagina: "mailOverview" }],
    preparedAction: {
      id: "pa-morning-2",
      decisionToken: "tok-morning-2",
    },
  });
  assert.deepEqual(comFalha.actions, [
    "confirmarAcao",
    "perguntarLumen",
    "reconectar",
    "depois",
    "menosDisso",
  ]);
  assert.equal(comFalha.confirmLabel, ROTULO_ACAO.confirmarAcao);
  assert.equal(comFalha.pagina, "mailOverview");
});

test("bomDia detecta conflito de horários, bloco seguido (<5 min) e dia pesado, ignorando dia inteiro", () => {
  const events = [
    // Sobreposição: 10:00–11:00 e 10:30–11:30.
    ev("a", "Alinhamento", 90, 60),
    ev("b", "Revisão", 120, 60),
    // Bloco colado (folga 3 min): 11:33–13:33 -> total mesclado 210 min (3h30).
    ev("c", "Planejamento", 183, 120),
    // Dia inteiro não gera conflito.
    ev("d", "Feriado", -510, 1440, { allDay: true }),
  ];
  const tasks = [
    task("1", "2026-12-09"),
    task("2", "2026-12-10"),
    task("3", "2026-12-10"),
    task("4", "2026-12-10"),
  ];
  const f = bomDia({ ...base, events, tasks, waiting: [conversa("Lia")] });
  assert.ok(f);
  const texto = f.lines.join("\n");
  assert.match(
    texto,
    /Conflito de horário às 10:30–11:00: Alinhamento e Revisão\./,
  );
  assert.match(texto, /1 bloco seguido sem pausa/);
  assert.match(texto, /Dia pesado: 3h30 em reuniões e 4 tarefas hoje\./);
  assert.match(texto, /1 conversa esperando resposta\./);
});

test("bomDia suprime conflito e sobrecarga quando agenda ou tarefas estão sem leitura", () => {
  const events = [
    ev("a", "Reunião A", 90, 180),
    ev("b", "Reunião B", 120, 180),
  ];
  const tasks = [
    task("1", "2026-12-10"),
    task("2", "2026-12-10"),
    task("3", "2026-12-10"),
    task("4", "2026-12-10"),
  ];

  const semAgenda = bomDia({
    ...base,
    events,
    tasks,
    semLeitura: [{ nome: "Google Agenda", pagina: "agenda" }],
  });
  assert.ok(semAgenda);
  const t1 = semAgenda.lines.join("\n");
  assert.ok(t1.includes("Não consegui ler: Google Agenda."));
  assert.ok(!t1.includes("Conflito de horário"));
  assert.ok(!t1.includes("Dia pesado"));

  const semTarefas = bomDia({
    ...base,
    events,
    tasks: null,
  });
  assert.ok(semTarefas);
  const t2 = semTarefas.lines.join("\n");
  assert.ok(!t2.includes("Conflito de horário"));
  assert.ok(!t2.includes("Dia pesado"));
});

test("retratoDoDia inclui intervalos HH:MM-HH:MM e alertas de conflito/sobrecarga", () => {
  const r = retratoDoDia({
    now: NOW,
    events: [
      ev("a", "Alinhamento", 90, 60),
      ev("b", "Revisão", 120, 60),
      ev("c", "Feriado", -510, 1440, { allDay: true }),
    ],
    tasks: [task("1", "2026-12-10")],
    waiting: [],
    mails: [],
  });
  assert.ok(r.includes("10:00-11:00 Alinhamento"));
  assert.ok(r.includes("10:30-11:30 Revisão"));
  assert.ok(r.includes("Dia inteiro Feriado"));
  assert.ok(
    r.includes(
      "Alertas de agenda: Conflito de horário às 10:30–11:00: Alinhamento e Revisão.",
    ),
  );

  // Sem tarefas lidas, alertas são suprimidos.
  const semTarefas = retratoDoDia({
    now: NOW,
    events: [ev("a", "Alinhamento", 90, 60), ev("b", "Revisão", 120, 60)],
    tasks: null,
    waiting: [],
    mails: [],
  });
  assert.ok(semTarefas.includes("Tarefas: sem leitura"));
  assert.ok(!semTarefas.includes("Alertas de agenda:"));
});

test("retratoDoDia inclui promessas em aberto, conversas aguardando retorno e sem leitura quando quadro indisponível", () => {
  const promessa = (id, title, summary = null) => ({
    id,
    kind: "promessa",
    column: "afazer",
    title,
    summary,
  });
  const aguardando = (id, title, summary = null) => ({
    id,
    kind: "conversa",
    column: "esperando",
    title,
    summary,
  });

  const cheio = retratoDoDia({
    now: NOW,
    events: [],
    tasks: [],
    waiting: [],
    waitingOther: [
      aguardando("w1", "Ana Sintética", "Aguardando retorno sobre proposta"),
      aguardando("w2", "Bruno Sintético", "   "),
    ],
    promises: [
      promessa("p1", "Enviar contrato", "Combinado para sexta"),
      promessa("p2", "Revisar orçamento"),
    ],
    mails: [],
  });
  assert.ok(
    cheio.includes(
      "Conversas aguardando retorno: Ana Sintética (Aguardando retorno sobre proposta); Bruno Sintético",
    ),
  );
  assert.ok(
    cheio.includes(
      "Promessas em aberto: Enviar contrato (Combinado para sexta); Revisar orçamento",
    ),
  );

  // Listas vazias dizem "nenhuma" explicitamente.
  const vazio = retratoDoDia({
    now: NOW,
    events: [],
    tasks: [],
    waiting: [],
    waitingOther: [],
    promises: [],
    mails: [],
  });
  assert.ok(vazio.includes("Conversas aguardando retorno: nenhuma"));
  assert.ok(vazio.includes("Promessas em aberto: nenhuma"));

  // Quando o quadro está indisponível (`null`), mantém honestidade de "sem leitura".
  const semQuadro = retratoDoDia({
    now: NOW,
    events: [],
    tasks: [],
    waiting: null,
    waitingOther: null,
    promises: null,
    mails: [],
  });
  assert.ok(semQuadro.includes("Conversas: sem leitura"));
  assert.ok(semQuadro.includes("Conversas aguardando retorno: sem leitura"));
  assert.ok(semQuadro.includes("Promessas: sem leitura"));

  // Limite máximo de 10 itens por seção.
  const muitasPromessas = Array.from({ length: 12 }, (_, idx) =>
    promessa(`p${idx}`, `Promessa ${idx + 1}`),
  );
  const muitasAguardando = Array.from({ length: 12 }, (_, idx) =>
    aguardando(`w${idx}`, `Contato ${idx + 1}`),
  );
  const limitado = retratoDoDia({
    now: NOW,
    events: [],
    tasks: [],
    waiting: [],
    waitingOther: muitasAguardando,
    promises: muitasPromessas,
    mails: [],
  });
  assert.ok(limitado.includes("Promessa 10"));
  assert.ok(!limitado.includes("Promessa 11"));
  assert.ok(limitado.includes("Contato 10"));
  assert.ok(!limitado.includes("Contato 11"));
});

test("retratoDoDia inclui conflitos explícitos, tarefas adiadas (>=3x), memória pessoal e balanço semanal", () => {
  const r = retratoDoDia({
    now: NOW,
    events: [ev("a", "Alinhamento", 90, 60), ev("b", "Revisão", 120, 60)],
    tasks: [
      task("1", "2026-12-10", { text: "Revisar minuta", rollover_count: 4 }),
      task("2", "2026-12-10", { text: "Tarefa normal", rollover_count: 1 }),
    ],
    waiting: [],
    mails: [],
    calendarConflicts: [
      {
        inicioMs: NOW.getTime() + 120 * MIN,
        fimMs: NOW.getTime() + 150 * MIN,
        primeiro: ev("a", "Alinhamento", 90, 60),
        segundo: ev("b", "Revisão", 120, 60),
      },
    ],
    memoriaNotas: [
      "Prefere reuniões de manhã",
      "Cliente sintético prioriza resposta por e-mail",
    ],
    balancoSemanal: {
      completedCount: 9,
      slippingCount: 3,
      agingPromisesCount: 1,
      overloadedDays: 2,
    },
  });

  assert.ok(
    r.includes("Tarefas adiadas: Revisar minuta (adiada 4x)"),
    "deve incluir tarefas adiadas derivadas de rollover_count >= 3",
  );
  assert.ok(!r.includes("Tarefa normal (adiada"));
  assert.ok(
    r.includes("Conflitos de agenda: 10:30-11:00 Alinhamento x Revisão"),
    "deve incluir conflitos explícitos de agenda",
  );
  assert.ok(
    r.includes(
      "Memória pessoal: Prefere reuniões de manhã; Cliente sintético prioriza resposta por e-mail",
    ),
    "deve incluir itens de memória pessoal",
  );
  assert.ok(
    r.includes("Balanço da semana:") && r.includes("9 concluídas"),
    "deve incluir sinais de balanço semanal",
  );
});

test("bomDia, fecharDia e falaBalancoSemanal aplicam síntese com até 4 ações preparadas e caem no determinístico sem síntese", () => {
  const acao = (n) => ({
    id: `pa-${n}`,
    decisionToken: `tok-${n}`,
    actionKind: n === 3 ? "create_task_proposal" : "open_mail_draft",
    actionLabel: `Ação ${n}`,
    title: `Título ${n}`,
    context: `Contexto ${n}`,
    draftPreview: `Prévia ${n}`,
  });

  // 5 ações + 1 duplicada + 1 inválida -> normaliza para no máximo MAX_BRIEFING_ACTIONS (4).
  const sintese = {
    destaques: [
      "Conflito às 10:30 entre Alinhamento e Revisão.",
      "Revisar minuta já foi adiada 4 vezes.",
      "Lia aguarda retorno do orçamento.",
      "Quarto destaque válido.",
      "Quinto destaque deve ser ignorado.",
    ],
    acoes: [
      acao(1),
      acao(2),
      acao(1),
      { id: "pa-invalida", decisionToken: "" },
      acao(3),
      acao(4),
      acao(5),
    ],
  };

  const manha = bomDia({
    ...base,
    tasks: [task("1", "2026-12-10")],
    sintese,
  });
  assert.ok(manha);
  assert.equal(manha.lines.length, 4);
  assert.equal(
    manha.lines[0],
    "Conflito às 10:30 entre Alinhamento e Revisão.",
  );
  assert.equal(manha.preparedActions?.length, MAX_BRIEFING_ACTIONS);
  assert.deepEqual(
    manha.preparedActions?.map((a) => a.id),
    ["pa-1", "pa-2", "pa-3", "pa-4"],
  );
  assert.equal(manha.actionId, "pa-1");
  assert.equal(manha.decisionToken, "tok-1");
  assert.equal(manha.actions[0], "confirmarAcao");

  const noite = fecharDia([task("1", "2026-12-10")], NOW, {
    sintese: {
      destaques: ["Faltou concluir Revisar minuta antes de encerrar."],
      acoes: [acao(1), acao(2)],
    },
  });
  assert.ok(noite);
  assert.deepEqual(noite.lines, [
    "Faltou concluir Revisar minuta antes de encerrar.",
  ]);
  assert.equal(noite.preparedActions?.length, 2);
  assert.equal(noite.actions[0], "confirmarAcao");

  const semana = falaBalancoSemanal({
    completedCount: 7,
    slippingTasks: [{ id: "s1" }, { id: "s2" }],
    agingPromises: [{ id: "p1" }],
    overloadedDays: 1,
    hasSignals: true,
    sintese: {
      destaques: [
        "Semana produtiva com 7 tarefas fechadas.",
        "Ainda há 1 promessa em aberto para segunda.",
      ],
      acoes: [acao(1)],
    },
  });
  assert.ok(semana);
  assert.equal(semana.kind, "balancoSemanal");
  assert.deepEqual(semana.lines, [
    "Semana produtiva com 7 tarefas fechadas.",
    "Ainda há 1 promessa em aberto para segunda.",
  ]);
  assert.equal(semana.preparedActions?.length, 1);
  assert.equal(semana.actions[0], "confirmarAcao");

  // Sem síntese (null ou vazia) -> fallback determinístico idêntico ao comportamento base.
  const semanaFallback = falaBalancoSemanal({
    completedCount: 7,
    slippingTasks: [{ id: "s1" }, { id: "s2" }],
    agingPromises: [],
    overloadedDays: 0,
    hasSignals: true,
    sintese: null,
  });
  assert.ok(semanaFallback);
  assert.equal(semanaFallback.preparedActions, undefined);
  assert.ok(semanaFallback.lines[0].includes("7 tarefas concluídas"));
});

test("retratoDoDia inclui e-mails abertos no quadro junto dos não lidos com limites e sem leitura", () => {
  const emailCard = (id, sender, subject, summary = null) => ({
    id,
    kind: "email",
    column: "precisa",
    title: sender,
    group: false,
    summary,
    draft: null,
    receipt: null,
    lastTs: 1_000,
    status: "ready",
    moveToken: "tok",
    mail: { sender, subject },
  });

  const cheio = retratoDoDia({
    now: NOW,
    events: [],
    tasks: [],
    waiting: [],
    mailCards: [
      emailCard("mail-1", "Banco Ação", "Fatura Disponível", "Vence amanhã"),
      emailCard("mail-2", "Clara Mendes", "Alinhamento"),
    ],
    mails: [{ senderName: "Diego Souza", subject: "Novo documento" }],
  });
  assert.ok(
    cheio.includes(
      "E-mails no quadro: Banco Ação: Fatura Disponível (Vence amanhã); Clara Mendes: Alinhamento",
    ),
  );
  assert.ok(cheio.includes("E-mails não lidos: Diego Souza: Novo documento"));

  const vazio = retratoDoDia({
    now: NOW,
    events: [],
    tasks: [],
    waiting: [],
    mailCards: [],
    mails: [],
  });
  assert.ok(vazio.includes("E-mails no quadro: nenhum"));

  const semQuadro = retratoDoDia({
    now: NOW,
    events: [],
    tasks: [],
    waiting: null,
    mailCards: null,
    mails: [],
  });
  assert.ok(semQuadro.includes("E-mails no quadro: sem leitura"));

  const muitos = Array.from({ length: 12 }, (_, idx) =>
    emailCard(`mail-${idx}`, `Remetente ${idx + 1}`, `Assunto ${idx + 1}`),
  );
  const limitado = retratoDoDia({
    now: NOW,
    events: [],
    tasks: [],
    waiting: [],
    mailCards: muitos,
    mails: [],
  });
  assert.ok(limitado.includes("Remetente 10: Assunto 10"));
  assert.ok(!limitado.includes("Remetente 11"));
});
