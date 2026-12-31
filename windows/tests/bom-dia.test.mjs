// The bom dia on the Lumen build (src/core/bom-dia.ts): when it shows, what holds it back and
// when it is marked as done. Rust's answers are stubbed through the real bridge.

// The Lumen flag is read once, when i18n loads: set it before anything imports the island.
globalThis.__LUMEN_WINDOWS__ = true;

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { calls, internals, sent } from "./tauri.mjs";

const { Falas } = await import("../src/core/bom-dia.ts");
const { adiadas, falaAutoPausa } = await import("../src/core/falas.ts");
const { State } = await import("../src/core/state.ts");
const { IlhaInfo } = await import("../src/core/ilha-info.ts");

const LAST_KEY = "lumen.falas.bomDia.ultimoDia";
const DAY = "2026-12-10";
const at = (hour) => new Date(2026, 11, 10, hour, 0);
const tarefa = (id, due_date) => ({
  id,
  text: `Tarefa ${id}`,
  done: false,
  due_date,
  due_time: null,
  priority: "normal",
  alert_minutes: 20,
  created_at: "2026-12-01T00:00:00Z",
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
let shown;
const host = { alert: (view) => shown.push(view) };
let silencio;
let tarefas;
let quadro;

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  calls.length = 0;
  store.clear();
  shown = [];
  silencio = false;
  tarefas = { items: [tarefa("1", DAY)] };
  quadro = { cards: [] };
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_em_silencio") return silencio;
    if (cmd === "tasks_state") return tarefas;
    if (cmd === "painel_board") {
      if (quadro === null) throw "não deu para ler o quadro";
      return quadro;
    }
    return original(cmd, args);
  };
  State.mode = "hidden";
  State.view = "overview";
  State.paused = false;
  State.pendingApproval = null;
  State.quietApp = false;
  State.settings.falaBomDia = true;
  State.settings.falaBomDiaHora = 8;
  State.settings.falaCaladas = {};
  Falas.adiadasEmMemoria.length = 0;
  IlhaInfo.loaded = true;
  IlhaInfo.sources = [];
  IlhaInfo.events = [];
});

afterEach(() => {
  Falas.aoSair();
  internals.invoke = original;
  mock.timers.reset();
});

test("com a ilha livre o bom dia sai uma vez, 1,5 s depois, e marca o dia", async () => {
  await Falas.checkBomDia(host, at(9));
  assert.deepEqual(shown, []);
  mock.timers.tick(1500);
  assert.deepEqual(shown, ["fala"]);
  assert.equal(Falas.current.title, "Bom dia!");
  assert.equal(store.get(LAST_KEY), DAY);
  await Falas.checkBomDia(host, at(10));
  mock.timers.tick(5000);
  assert.deepEqual(shown, ["fala"], "já saiu hoje");
});

test("no silêncio do dono (22h às 7h, ou o que ele escolheu) não sai e não marca o dia", async () => {
  silencio = true;
  await Falas.checkBomDia(host, at(9));
  mock.timers.tick(5000);
  assert.deepEqual(shown, []);
  assert.equal(store.has(LAST_KEY), false);
  silencio = false;
  await Falas.checkBomDia(host, at(9));
  mock.timers.tick(1500);
  assert.deepEqual(shown, ["fala"]);
});

test("sem resposta do silêncio não sai: nunca fala por cima do silêncio sem saber", async () => {
  silencio = null;
  await Falas.checkBomDia(host, at(9));
  mock.timers.tick(5000);
  assert.deepEqual(shown, []);
  assert.equal(store.has(LAST_KEY), false);
});

test("ilha ocupada na hora (ou que ficou ocupada antes da fala): o dia não se perde", async () => {
  State.mode = "expanded";
  State.view = "chat";
  await Falas.checkBomDia(host, at(9));
  mock.timers.tick(1500);
  assert.deepEqual(shown, []);
  assert.equal(store.has(LAST_KEY), false);

  // Ficou ocupada depois de agendada: o relógio dispara e não mostra nem marca.
  State.mode = "hidden";
  State.view = "overview";
  await Falas.checkBomDia(host, at(9));
  State.mode = "expanded";
  State.view = "chat";
  mock.timers.tick(1500);
  assert.deepEqual(shown, []);
  assert.equal(store.has(LAST_KEY), false);

  // A próxima conferência, com a ilha livre, tenta de novo e sai.
  State.mode = "hidden";
  State.view = "overview";
  await Falas.checkBomDia(host, at(9));
  mock.timers.tick(1500);
  assert.deepEqual(shown, ["fala"]);
  assert.equal(store.get(LAST_KEY), DAY);
});

test("no perfil 'só avisos importantes' a fala fica de fora e o dia não é marcado", async () => {
  State.quietApp = true;
  await Falas.checkBomDia(host, at(9));
  mock.timers.tick(1500);
  assert.deepEqual(shown, []);
  assert.equal(store.has(LAST_KEY), false);
  State.quietApp = false;
  await Falas.checkBomDia(host, at(9));
  mock.timers.tick(1500);
  assert.deepEqual(shown, ["fala"]);
});

test("sem nenhuma fonte lida não há bom dia: nem mostra nem marca; a próxima leitura tenta de novo", async () => {
  tarefas = null;
  quadro = null;
  await Falas.checkBomDia(host, at(9));
  mock.timers.tick(1500);
  assert.deepEqual(shown, []);
  assert.equal(store.has(LAST_KEY), false);

  tarefas = { items: [tarefa("1", DAY)] };
  quadro = { cards: [] };
  await Falas.checkBomDia(host, at(9));
  mock.timers.tick(1500);
  assert.deepEqual(shown, ["fala"]);
});

test("aoSair registra dispensou uma única vez ao sair por Escape, fechar ou recolhimento automático", () => {
  const fala = {
    kind: "fecharDia",
    title: "Fechando o dia",
    lines: ["Ficaram 2 tarefas de hoje."],
    actions: ["adiarTudo", "verDia", "depois", "menosDisso"],
  };

  Falas.show(host, fala);
  calls.length = 0;

  // Primeiro aoSair (ex.: Escape, botão fechar do cabeçalho ou recolhimento automático) registra dispensou.
  Falas.aoSair();
  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "fecharDia", outcome: "dispensou", targetHash: null },
  ]);

  // Chamadas seguintes de syncDom()/aoSair() não duplicam a dispensa.
  Falas.aoSair();
  assert.equal(sent("proativo_registrar").length, 1);
});

test("aoSair ignora falas não silenciáveis (adiadas e autoPausa)", () => {
  Falas.show(host, adiadas(2, 0, 0));
  calls.length = 0;
  Falas.aoSair();
  assert.deepEqual(sent("proativo_registrar"), []);

  Falas.show(host, falaAutoPausa());
  calls.length = 0;
  Falas.aoSair();
  assert.deepEqual(sent("proativo_registrar"), []);
});

test("aoSair nunca duplica contagem depois de clicou, calou ou depois", () => {
  const fala = {
    kind: "bomDia",
    title: "Bom dia!",
    lines: ["1 tarefa para hoje."],
    actions: ["verDia", "abrirChat", "depois", "menosDisso"],
  };

  // Depois de clicou
  Falas.show(host, fala);
  calls.length = 0;
  Falas.registrarResultado("clicou");
  Falas.aoSair();
  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "bomDia", outcome: "clicou", targetHash: null },
  ]);

  // Depois de calou (Menos disso)
  Falas.show(host, fala);
  calls.length = 0;
  Falas.menosDisso();
  Falas.aoSair();
  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "bomDia", outcome: "calou", targetHash: null },
  ]);

  // Depois de depois (dispensou explícito)
  Falas.show(host, fala);
  calls.length = 0;
  Falas.registrarResultado("dispensou");
  Falas.aoSair();
  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "bomDia", outcome: "dispensou", targetHash: null },
  ]);
});

test("trocar uma fala ativa por outra via show() limpa a pendência anterior sem contar dispensa", () => {
  const primeira = {
    kind: "bomDia",
    title: "Bom dia!",
    lines: ["1 tarefa para hoje."],
    actions: ["verDia", "depois", "menosDisso"],
  };
  const segunda = {
    kind: "fecharDia",
    title: "Fechando o dia",
    lines: ["Ficou 1 tarefa de hoje."],
    actions: ["adiarTudo", "verDia", "depois", "menosDisso"],
  };

  Falas.show(host, primeira);
  calls.length = 0;
  Falas.show(host, segunda);
  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "fecharDia", outcome: "mostrou", targetHash: null },
  ]);

  Falas.aoSair();
  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "fecharDia", outcome: "mostrou", targetHash: null },
    { alertType: "fecharDia", outcome: "dispensou", targetHash: null },
  ]);
});

test("checkBomDia lê promessas, conversas aguardando retorno e ação daily_briefing para confirmar em um clique", async () => {
  const prevInvoke = internals.invoke;
  const nowMs = at(9).getTime();
  quadro = {
    cards: [
      {
        id: "prom-1",
        kind: "promessa",
        column: "afazer",
        title: "Enviar documento",
      },
      {
        id: "wa-esp-1",
        kind: "conversa",
        column: "esperando",
        title: "Ana Sintética",
      },
    ],
  };
  internals.invoke = async (cmd, args) => {
    if (cmd === "prepared_actions_list") {
      return [
        {
          id: "pa-briefing-1",
          source: "daily_briefing",
          kind: "follow_up_draft",
          title: "Cobrar Ana Sintética",
          context: "Sem resposta no WhatsApp (há 4 dias).",
          actionLabel: "Cobrar",
          state: "awaiting",
          quotaState: "deterministic",
          createdAtMs: nowMs - 60_000,
          expiresAtMs: nowMs + 86_400_000,
          decisionToken: "tok-briefing-1",
          draftPreview: "Olá, Ana Sintética!",
          taskDraft: null,
          receipt: null,
        },
      ];
    }
    if (cmd === "prepared_actions_execute") {
      calls.push([cmd, args]);
      return { card: { id: args.id, state: "confirmed" }, nextRoute: "kanban" };
    }
    return prevInvoke(cmd, args);
  };

  await Falas.checkBomDia(host, at(9));
  mock.timers.tick(1500);

  assert.deepEqual(shown, ["fala"]);
  assert.equal(Falas.current.title, "Bom dia!");
  assert.ok(Falas.current.lines.includes("1 promessa em aberto."));
  assert.ok(Falas.current.lines.includes("1 conversa aguardando retorno."));
  assert.equal(Falas.current.actions[0], "confirmarAcao");
  assert.equal(Falas.current.actionId, "pa-briefing-1");
  assert.equal(Falas.current.decisionToken, "tok-briefing-1");
  assert.equal(Falas.current.confirmLabel, "Cobrar");

  const result = await Falas.confirmarAcao();
  assert.deepEqual(result, { ok: true, nextRoute: "kanban" });
  assert.deepEqual(sent("prepared_actions_execute"), [
    { id: "pa-briefing-1", token: "tok-briefing-1" },
  ]);
});

test("bom dia com create_task_proposal datado abre tarefas sem gravar nem consumir token", async () => {
  const prevInvoke = internals.invoke;
  const nowMs = at(9).getTime();
  internals.invoke = async (cmd, args) => {
    if (cmd === "prepared_actions_list") {
      return [
        {
          id: "pa-task-dated",
          source: "daily_briefing",
          kind: "create_task_proposal",
          title: "Enviar contrato",
          context: "Combinado para sexta.",
          actionLabel: "Criar tarefa",
          state: "awaiting",
          quotaState: "deterministic",
          createdAtMs: nowMs - 60_000,
          expiresAtMs: nowMs + 86_400_000,
          decisionToken: "tok-task-dated",
          draftPreview: null,
          taskDraft: {
            title: "Enviar contrato",
            dueDate: "2026-12-18",
            dateNote: null,
          },
          receipt: null,
        },
      ];
    }
    if (cmd === "prepared_actions_confirm_task") {
      calls.push([cmd, args]);
      return {
        card: { id: args.id, state: "confirmed" },
        task: {
          id: "t-1",
          text: args.input.text,
          due_date: args.input.due_date,
        },
      };
    }
    if (cmd === "prepared_actions_execute") {
      calls.push([cmd, args]);
      throw "não deve chamar prepared_actions_execute";
    }
    return prevInvoke(cmd, args);
  };

  await Falas.checkBomDia(host, at(9));
  mock.timers.tick(1500);

  assert.equal(Falas.current.actionKind, "create_task_proposal");

  // Título e prazo não aparecem no cartão da fala: nada é gravado daqui.
  const result = await Falas.confirmarAcao();
  assert.deepEqual(result, { ok: true, nextRoute: "tasks" });
  assert.deepEqual(sent("prepared_actions_execute"), []);
  assert.deepEqual(sent("prepared_actions_confirm_task"), []);
});

test("create_task_proposal sem data explícita ou com dateNote sem_data abre tasks sem consumir token", async () => {
  const prevInvoke = internals.invoke;
  const nowMs = at(9).getTime();
  for (const taskDraft of [
    { title: "Revisar proposta", dueDate: null, dateNote: null },
    { title: "Revisar proposta", dueDate: "2026-12-18", dateNote: "sem_data" },
  ]) {
    calls.length = 0;
    store.clear();
    Falas.aoSair();
    internals.invoke = async (cmd, args) => {
      if (cmd === "prepared_actions_list") {
        return [
          {
            id: "pa-task-ambig",
            source: "daily_briefing",
            kind: "create_task_proposal",
            title: "Revisar proposta",
            context: "Sem data definida.",
            actionLabel: "Criar tarefa",
            state: "awaiting",
            quotaState: "deterministic",
            createdAtMs: nowMs - 60_000,
            expiresAtMs: nowMs + 86_400_000,
            decisionToken: "tok-task-ambig",
            draftPreview: null,
            taskDraft,
            receipt: null,
          },
        ];
      }
      if (
        cmd === "prepared_actions_confirm_task" ||
        cmd === "prepared_actions_execute"
      ) {
        calls.push([cmd, args]);
        throw "não deve consumir token";
      }
      return prevInvoke(cmd, args);
    };

    await Falas.checkBomDia(host, at(9));
    mock.timers.tick(1500);

    const result = await Falas.confirmarAcao();
    assert.deepEqual(result, { ok: true, nextRoute: "tasks" });
    assert.deepEqual(sent("prepared_actions_confirm_task"), []);
    assert.deepEqual(sent("prepared_actions_execute"), []);
  }
});

test("confirmarAcao propaga erro em pt-BR e trata checagem agendada criar_tarefa abrindo tarefas sem gravar", async () => {
  const prevInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "prepared_actions_confirm_task") {
      calls.push([cmd, args]);
      throw "O token não pertence a esta ação (ou já foi usado). Nada foi feito.";
    }
    if (cmd === "prepared_actions_execute") {
      calls.push([cmd, args]);
      throw "Este rascunho expirou após 24 horas.";
    }
    return prevInvoke(cmd, args);
  };

  // Checagem agendada criar_tarefa sem data: abre tasks sem consumir token.
  Falas.current = {
    kind: "instrucao",
    title: "O Lumen deu uma olhada",
    lines: ["Encontrei uma pendência."],
    actions: ["confirmarAcao", "depois"],
    acaoProposta: { tipo: "criar_tarefa", titulo: "Pagar boleto", data: null },
    actionId: "pa-check-1",
    decisionToken: "tok-check-1",
  };
  assert.deepEqual(await Falas.confirmarAcao(), {
    ok: true,
    nextRoute: "tasks",
  });
  assert.deepEqual(sent("prepared_actions_confirm_task"), []);
  assert.deepEqual(sent("prepared_actions_execute"), []);

  // Checagem agendada criar_tarefa com data: também só abre tarefas (o cartão não mostra título nem prazo).
  Falas.current = {
    kind: "instrucao",
    title: "O Lumen deu uma olhada",
    lines: ["Encontrei uma pendência."],
    actions: ["confirmarAcao", "depois"],
    acaoProposta: {
      tipo: "criar_tarefa",
      titulo: "Pagar boleto",
      data: "2026-12-20",
    },
    actionId: "pa-check-2",
    decisionToken: "tok-check-2",
  };
  assert.deepEqual(await Falas.confirmarAcao(), {
    ok: true,
    nextRoute: "tasks",
  });
  assert.deepEqual(sent("prepared_actions_confirm_task"), []);
  assert.deepEqual(sent("prepared_actions_execute"), []);

  // Erro de execute devolve { ok: false, error }.
  Falas.current = {
    kind: "bomDia",
    title: "Bom dia!",
    lines: ["1 conversa esperando resposta."],
    actions: ["confirmarAcao", "depois"],
    actionId: "pa-exec-err",
    decisionToken: "tok-exec-err",
  };
  const execErr = await Falas.confirmarAcao();
  assert.equal(execErr.ok, false);
  assert.match(execErr.error, /expir/i);
});

test("permitidoPelaPolitica encaminha instrucaoId e targetHash para proativo_pode_avisar", async () => {
  const prevInvoke = internals.invoke;
  const policyCalls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_pode_avisar") {
      policyCalls.push(args);
      return { allowed: false, resumeNotice: false };
    }
    if (cmd === "proativo_silencio_ativo") return false;
    if (cmd === "quiet_state") return { locked: false, busy: null };
    return prevInvoke(cmd, args);
  };
  try {
    const host = {
      open: () => {},
      close: () => {},
      push: () => {},
      alert: () => true,
    };
    State.settings.falaInstrucoes = [
      {
        id: "inst-42",
        texto: "Checar pendências",
        hora: 9,
        minuto: 0,
        diasUteis: false,
        ligada: true,
      },
    ];
    State.settings.falaCaladas = {};
    const now = new Date(2026, 11, 20, 9, 5, 0);
    await Falas.checkInstrucoes(host, now);
    assert.ok(
      policyCalls.some(
        (c) => c.alertType === "instrucao" && c.targetHash === "inst-42",
      ),
      "checkInstrucoes deve encaminhar devida.id como targetHash",
    );

    // Snoozed re-delivery encaminha item.targetHash
    policyCalls.length = 0;
    Falas.show(host, {
      kind: "instrucao",
      instrucaoId: "inst-42",
      title: "O Lumen deu uma olhada",
      lines: ["Aviso adiado"],
      actions: ["depois"],
    });
    const snoozeStart = new Date(2026, 11, 20, 10, 0, 0);
    Falas.adiarDepois(snoozeStart, 60 * 60 * 1000);
    const afterSnooze = new Date(2026, 11, 20, 11, 5, 0);
    await Falas.checkAdiadas(host, afterSnooze);
    assert.ok(
      policyCalls.some(
        (c) => c.alertType === "instrucao" && c.targetHash === "inst-42",
      ),
      "checkAdiadas deve encaminhar item.targetHash para proativo_pode_avisar",
    );
  } finally {
    internals.invoke = prevInvoke;
    State.settings.falaInstrucoes = [];
  }
});

test("reidratarAdiada de instrucao envia waitingOther e promises no retratoDoDia", async () => {
  const prevInvoke = internals.invoke;
  let capturedContexto = "";
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_pode_avisar") {
      return { allowed: true, resumeNotice: false };
    }
    if (cmd === "proativo_silencio_ativo") return false;
    if (cmd === "avisos_quiet_state" || cmd === "quiet_state")
      return { locked: false, busy: null };
    if (cmd === "tasks_state") return { items: [] };
    if (cmd === "painel_board") {
      return {
        cards: [
          {
            id: "wa-1",
            kind: "conversa",
            title: "Pessoa A",
            column: "esperando",
          },
          {
            id: "pr-1",
            kind: "promessa",
            title: "Enviar proposta",
            column: "precisa",
          },
        ],
      };
    }
    if (cmd === "notes_list") return { notes: [] };
    if (cmd === "prepared_actions_list") return [];
    if (cmd === "vigia_pauta_do_dia")
      return { itens: [], indisponiveis: [], memoriaNotas: [] };
    if (cmd === "falas_instrucao_rodar") {
      capturedContexto = String(args?.contexto ?? "");
      return { fim: "avisou", texto: "Lembrete re-hidratado." };
    }
    return prevInvoke(cmd, args);
  };
  try {
    const host = {
      open: () => {},
      close: () => {},
      push: () => {},
      alert: () => true,
    };
    State.settings.falaInstrucoes = [
      {
        id: "inst-reid",
        texto: "Checar promessas",
        hora: 9,
        minuto: 0,
        diasUteis: false,
        ligada: true,
      },
    ];
    State.settings.falaCaladas = {};
    // Persistir apenas metadados opacos (simulando reinício do app)
    localStorage.setItem(
      "lumen.falas.adiadas",
      JSON.stringify([
        {
          kind: "instrucao",
          targetHash: "inst-reid",
          untilMs: new Date(2026, 11, 20, 10, 0, 0).getTime(),
          day: "2026-12-20",
        },
      ]),
    );
    await Falas.checkAdiadas(host, new Date(2026, 11, 20, 10, 5, 0));
    assert.ok(
      capturedContexto.includes("Conversas aguardando retorno: Pessoa A"),
      "retratoDoDia re-hidratado deve incluir waitingOther",
    );
    assert.ok(
      capturedContexto.includes("Promessas em aberto: Enviar proposta"),
      "retratoDoDia re-hidratado deve incluir promises",
    );
  } finally {
    internals.invoke = prevInvoke;
    State.settings.falaInstrucoes = [];
    localStorage.removeItem("lumen.falas.adiadas");
    Falas.current = null;
  }
});

test("adiadaAindaValida mantém fecharDia ativo quando tarefas zeram mas há promessas em aberto", async () => {
  const prevInvoke = internals.invoke;
  const shown = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_pode_avisar") {
      return { allowed: true, resumeNotice: false };
    }
    if (cmd === "proativo_silencio_ativo") return false;
    if (cmd === "avisos_quiet_state" || cmd === "quiet_state")
      return { locked: false, busy: null };
    if (cmd === "tasks_state") return { items: [] };
    if (cmd === "painel_board") {
      return {
        cards: [
          {
            id: "pr-open",
            kind: "promessa",
            title: "Retornar orçamento",
            column: "precisa",
          },
        ],
      };
    }
    return prevInvoke(cmd, args);
  };
  try {
    const host = {
      open: () => {},
      close: () => {},
      push: () => {},
      alert: () => {
        shown.push(Falas.current);
        return true;
      },
    };
    State.settings.falaCaladas = {};
    Falas.show(host, {
      kind: "fecharDia",
      title: "Fechando o dia",
      lines: ["1 promessa em aberto."],
      actions: ["verDia", "depois", "menosDisso"],
    });
    shown.length = 0;
    const t0 = new Date(2026, 11, 20, 18, 0, 0);
    Falas.adiarDepois(t0, 30 * 60 * 1000);
    await Falas.checkAdiadas(host, new Date(2026, 11, 20, 18, 35, 0));
    assert.equal(shown.length, 1);
    assert.equal(shown[0].kind, "fecharDia");
  } finally {
    internals.invoke = prevInvoke;
    Falas.current = null;
  }
});

test("confirmarAcao bloqueia cliques concorrentes enquanto a execução está em andamento", async () => {
  let resolveExec;
  let execCalls = 0;
  const prevInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "prepared_actions_execute") {
      execCalls += 1;
      return new Promise((resolve) => {
        resolveExec = resolve;
      });
    }
    return prevInvoke(cmd, args);
  };

  Falas.current = {
    kind: "bomDia",
    title: "Bom dia!",
    lines: ["1 conversa esperando resposta."],
    actions: ["confirmarAcao", "depois"],
    actionId: "pa-concurrent",
    decisionToken: "tok-concurrent",
  };

  const first = Falas.confirmarAcao();
  assert.equal(Falas.busy, true);
  const second = await Falas.confirmarAcao();
  assert.equal(second.ok, false);
  assert.equal(execCalls, 1, "segunda chamada não dispara IPC duplicado");

  resolveExec({ ok: true, message: "Rascunho aberto." });
  const firstRes = await first;
  assert.equal(firstRes.ok, true);
  assert.equal(Falas.busy, false);
});

test("checkAdiadas remove instrucao silenciada (muted) e entrega bomDia vencido na mesma passada", async () => {
  const prevInvoke = internals.invoke;
  const shownCards = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "avisos_quiet_state") return { locked: false, busy: null };
    if (cmd === "proativo_em_silencio") return false;
    if (cmd === "proativo_pode_avisar") {
      if (
        args?.alertType === "instrucao" &&
        args?.targetHash === "inst-muted"
      ) {
        return { allowed: false, resumeNotice: false, muted: true };
      }
      return { allowed: true, resumeNotice: false, muted: false };
    }
    return prevInvoke(cmd, args);
  };
  try {
    const testHost = {
      alert: () => {
        shownCards.push(Falas.current);
        return true;
      },
    };
    const t0 = new Date(2026, 11, 20, 9, 0, 0);
    Falas.show(testHost, {
      kind: "instrucao",
      instrucaoId: "inst-muted",
      title: "O Lumen deu uma olhada",
      lines: ["Checagem silenciada."],
      actions: ["depois", "menosDisso"],
    });
    Falas.adiarDepois(t0, 15 * 60 * 1000);

    Falas.show(testHost, {
      kind: "bomDia",
      title: "Bom dia!",
      lines: ["1 tarefa para hoje."],
      actions: ["verDia", "depois"],
    });
    Falas.adiarDepois(t0, 30 * 60 * 1000);
    shownCards.length = 0;

    await Falas.checkAdiadas(testHost, new Date(2026, 11, 20, 9, 35, 0));

    assert.equal(shownCards.length, 1);
    assert.equal(shownCards[0].kind, "bomDia");
    assert.equal(
      Falas.adiadasEmMemoria.length,
      0,
      "instrucao silenciada e bomDia entregue devem sair da memória",
    );
    assert.equal(
      localStorage.getItem("lumen.falas.adiadas"),
      null,
      "instrucao silenciada e bomDia entregue devem sair do armazenamento persistido",
    );
  } finally {
    internals.invoke = prevInvoke;
    Falas.current = null;
  }
});

test("checkAdiadas mantém entrada em backoff temporário na fila e entrega outra categoria liberada", async () => {
  const prevInvoke = internals.invoke;
  const shownCards = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "avisos_quiet_state") return { locked: false, busy: null };
    if (cmd === "proativo_em_silencio") return false;
    if (cmd === "proativo_pode_avisar") {
      if (
        args?.alertType === "instrucao" &&
        args?.targetHash === "inst-backoff"
      ) {
        return { allowed: false, resumeNotice: false, muted: false };
      }
      return { allowed: true, resumeNotice: false, muted: false };
    }
    return prevInvoke(cmd, args);
  };
  try {
    const testHost = {
      alert: () => {
        shownCards.push(Falas.current);
        return true;
      },
    };
    const t0 = new Date(2026, 11, 20, 9, 0, 0);
    Falas.show(testHost, {
      kind: "instrucao",
      instrucaoId: "inst-backoff",
      title: "O Lumen deu uma olhada",
      lines: ["Em recuo temporário."],
      actions: ["depois"],
    });
    Falas.adiarDepois(t0, 15 * 60 * 1000);

    Falas.show(testHost, {
      kind: "bomDia",
      title: "Bom dia!",
      lines: ["Resumo da manhã."],
      actions: ["verDia", "depois"],
    });
    Falas.adiarDepois(t0, 30 * 60 * 1000);
    shownCards.length = 0;

    await Falas.checkAdiadas(testHost, new Date(2026, 11, 20, 9, 35, 0));

    assert.equal(shownCards.length, 1);
    assert.equal(shownCards[0].kind, "bomDia");
    assert.equal(Falas.adiadasEmMemoria.length, 1);
    assert.equal(Falas.adiadasEmMemoria[0].fala.kind, "instrucao");
    assert.equal(Falas.adiadasEmMemoria[0].targetHash, "inst-backoff");
    const persisted = JSON.parse(
      localStorage.getItem("lumen.falas.adiadas") ?? "[]",
    );
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].kind, "instrucao");
    assert.equal(persisted[0].targetHash, "inst-backoff");
  } finally {
    internals.invoke = prevInvoke;
    Falas.current = null;
  }
});

test("checkAdiadas interrompe o laço no silêncio global do OS sem descartar entradas válidas", async () => {
  const prevInvoke = internals.invoke;
  const shownCards = [];
  let policyQueries = 0;
  internals.invoke = async (cmd, args) => {
    if (cmd === "avisos_quiet_state") return { locked: true, busy: null };
    if (cmd === "proativo_em_silencio") return false;
    if (cmd === "proativo_pode_avisar") {
      policyQueries += 1;
      return { allowed: true, resumeNotice: false, muted: false };
    }
    return prevInvoke(cmd, args);
  };
  try {
    const testHost = {
      alert: () => {
        shownCards.push(Falas.current);
        return true;
      },
    };
    const t0 = new Date(2026, 11, 20, 9, 0, 0);
    Falas.show(testHost, {
      kind: "instrucao",
      instrucaoId: "inst-os-quiet",
      title: "O Lumen deu uma olhada",
      lines: ["Checagem válida."],
      actions: ["depois"],
    });
    Falas.adiarDepois(t0, 15 * 60 * 1000);

    Falas.show(testHost, {
      kind: "bomDia",
      title: "Bom dia!",
      lines: ["Resumo da manhã."],
      actions: ["verDia", "depois"],
    });
    Falas.adiarDepois(t0, 30 * 60 * 1000);
    shownCards.length = 0;

    await Falas.checkAdiadas(testHost, new Date(2026, 11, 20, 9, 35, 0));

    assert.equal(shownCards.length, 0);
    assert.equal(
      policyQueries,
      0,
      "silêncio global do OS deve interromper antes de consultar política",
    );
    assert.equal(Falas.adiadasEmMemoria.length, 2);
    const persisted = JSON.parse(
      localStorage.getItem("lumen.falas.adiadas") ?? "[]",
    );
    assert.equal(persisted.length, 2);
  } finally {
    internals.invoke = prevInvoke;
    Falas.current = null;
  }
});

test("checkAdiadas ordena vencidas por untilMs crescente, entrega no máximo uma e respeita resumeNotice", async () => {
  const prevInvoke = internals.invoke;
  const shownCards = [];
  let resumeNoticeMode = false;
  internals.invoke = async (cmd, args) => {
    if (cmd === "avisos_quiet_state") return { locked: false, busy: null };
    if (cmd === "proativo_em_silencio") return false;
    if (cmd === "proativo_pode_avisar") {
      if (resumeNoticeMode) {
        return { allowed: false, resumeNotice: true, muted: false };
      }
      return { allowed: true, resumeNotice: false, muted: false };
    }
    return prevInvoke(cmd, args);
  };
  try {
    const testHost = {
      alert: () => {
        shownCards.push(Falas.current);
        return true;
      },
    };
    const t0 = new Date(2026, 11, 20, 9, 0, 0);
    // Enfileira bomDia com vencimento posterior antes de instrucao com vencimento anterior.
    Falas.show(testHost, {
      kind: "bomDia",
      title: "Bom dia!",
      lines: ["Vence depois."],
      actions: ["verDia", "depois"],
    });
    Falas.adiarDepois(t0, 30 * 60 * 1000);

    Falas.show(testHost, {
      kind: "instrucao",
      instrucaoId: "inst-first",
      title: "O Lumen deu uma olhada",
      lines: ["Vence primeiro."],
      actions: ["depois"],
    });
    Falas.adiarDepois(t0, 15 * 60 * 1000);
    shownCards.length = 0;

    // Com resumeNotice, mostra autoPausa e sai sem remover as adiadas.
    resumeNoticeMode = true;
    await Falas.checkAdiadas(testHost, new Date(2026, 11, 20, 9, 35, 0));
    assert.equal(shownCards.length, 1);
    assert.equal(shownCards[0].kind, "autoPausa");
    assert.equal(Falas.adiadasEmMemoria.length, 2);

    // Sem resumeNotice, entrega primeiro a de menor untilMs e deixa a segunda para o próximo ciclo.
    resumeNoticeMode = false;
    shownCards.length = 0;
    await Falas.checkAdiadas(testHost, new Date(2026, 11, 20, 9, 35, 0));
    assert.equal(shownCards.length, 1);
    assert.equal(shownCards[0].kind, "instrucao");
    assert.equal(Falas.adiadasEmMemoria.length, 1);
    assert.equal(Falas.adiadasEmMemoria[0].fala.kind, "bomDia");
  } finally {
    internals.invoke = prevInvoke;
    Falas.current = null;
  }
});

test("checkAdiadas mantém entrada e para a varredura quando host.alert devolve false", async () => {
  const prevInvoke = internals.invoke;
  let alertCalls = 0;
  internals.invoke = async (cmd, args) => {
    if (cmd === "avisos_quiet_state") return { locked: false, busy: null };
    if (cmd === "proativo_em_silencio") return false;
    if (cmd === "proativo_pode_avisar") {
      return { allowed: true, resumeNotice: false, muted: false };
    }
    return prevInvoke(cmd, args);
  };
  try {
    const busyHost = {
      alert: () => {
        alertCalls += 1;
        return false;
      },
    };
    const openHost = {
      alert: () => true,
    };
    const t0 = new Date(2026, 11, 20, 9, 0, 0);
    Falas.show(openHost, {
      kind: "instrucao",
      instrucaoId: "inst-busy-1",
      title: "O Lumen deu uma olhada",
      lines: ["Primeira adiada."],
      actions: ["depois"],
    });
    Falas.adiarDepois(t0, 15 * 60 * 1000);

    Falas.show(openHost, {
      kind: "bomDia",
      title: "Bom dia!",
      lines: ["Segunda adiada."],
      actions: ["verDia", "depois"],
    });
    Falas.adiarDepois(t0, 30 * 60 * 1000);

    alertCalls = 0;
    await Falas.checkAdiadas(busyHost, new Date(2026, 11, 20, 9, 35, 0));

    assert.equal(
      alertCalls,
      1,
      "deve parar a varredura após show devolver false",
    );
    assert.equal(Falas.adiadasEmMemoria.length, 2);
    const persisted = JSON.parse(
      localStorage.getItem("lumen.falas.adiadas") ?? "[]",
    );
    assert.equal(persisted.length, 2);
    assert.equal(persisted[0].kind, "instrucao");
    assert.equal(persisted[0].targetHash, "inst-busy-1");
  } finally {
    internals.invoke = prevInvoke;
    Falas.current = null;
  }
});

test("checkBomDia, checkFecharDia e checkBalancoSemanal sintetizam destaques com até 4 ações preparadas", async () => {
  const prevInvoke = internals.invoke;
  const briefingCalls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_em_silencio") return false;
    if (cmd === "proativo_pode_avisar") {
      return { allowed: true, resumeNotice: false, muted: false };
    }
    if (cmd === "avisos_quiet_state" || cmd === "quiet_state") {
      return { locked: false, busy: null };
    }
    if (cmd === "tasks_state") {
      return {
        items: [
          { ...tarefa("1", DAY), text: "Revisar minuta", rollover_count: 4 },
        ],
      };
    }
    if (cmd === "painel_board") {
      return {
        cards: [
          {
            id: "pr-1",
            kind: "promessa",
            title: "Enviar contrato",
            column: "precisa",
          },
        ],
      };
    }
    if (cmd === "notes_list") return { notes: [] };
    if (cmd === "vigia_pauta_do_dia") {
      return {
        itens: [],
        indisponiveis: [],
        memoriaNotas: ["Prefere resolver pendências pela manhã"],
      };
    }
    if (cmd === "prepared_actions_list") return [];
    if (cmd === "falas_briefing_sintetizar") {
      briefingCalls.push(args);
      return {
        fim: "avisou",
        destaques: [
          `Síntese ${args.modo}: Revisar minuta foi adiada 4 vezes.`,
          "Promessa Enviar contrato segue em aberto.",
        ],
        acoes: [
          {
            id: `pa-${args.modo}-1`,
            decisionToken: `tok-${args.modo}-1`,
            kind: "open_mail_draft",
            actionLabel: "Cobrar",
            title: "Cobrar contrato",
            context: "Sem retorno.",
            draftPreview: "Oi, conseguiu ver o contrato?",
          },
          {
            id: `pa-${args.modo}-2`,
            decisionToken: `tok-${args.modo}-2`,
            kind: "create_task_proposal",
            actionLabel: "Criar tarefa",
            title: "Revisar minuta",
            context: "Adiada 4 vezes.",
            draftPreview: null,
          },
        ],
      };
    }
    return prevInvoke(cmd, args);
  };

  try {
    await Falas.checkBomDia(host, at(9));
    mock.timers.tick(1500);
    assert.equal(Falas.current?.kind, "bomDia");
    assert.equal(
      Falas.current?.lines[0],
      "Síntese morning: Revisar minuta foi adiada 4 vezes.",
    );
    assert.equal(Falas.current?.preparedActions?.length, 2);
    assert.ok(
      briefingCalls.some(
        (c) =>
          c.modo === "morning" &&
          String(c.contexto).includes(
            "Tarefas adiadas: Revisar minuta (adiada 4x)",
          ) &&
          String(c.contexto).includes(
            "Memória pessoal: Prefere resolver pendências pela manhã",
          ),
      ),
    );

    Falas.aoSair();
    Falas.current = null;
    State.settings.falaFecharDia = true;
    State.settings.falaFecharDiaHora = 18;
    await Falas.checkFecharDia(host, at(19));
    mock.timers.tick(1500);
    assert.equal(Falas.current?.kind, "fecharDia");
    assert.equal(
      Falas.current?.lines[0],
      "Síntese evening: Revisar minuta foi adiada 4 vezes.",
    );
    assert.equal(Falas.current?.preparedActions?.length, 2);

    Falas.aoSair();
    Falas.current = null;
    State.settings.falaBalancoSemanal = true;
    // Sexta, 11 de dezembro de 2026 às 19:00.
    const sexta = new Date(2026, 11, 11, 19, 0);
    await Falas.checkBalancoSemanal(host, sexta);
    mock.timers.tick(1500);
    assert.equal(Falas.current?.kind, "balancoSemanal");
    assert.equal(
      Falas.current?.lines[0],
      "Síntese weekly: Revisar minuta foi adiada 4 vezes.",
    );
    assert.ok(
      briefingCalls.some(
        (c) =>
          c.modo === "weekly" &&
          String(c.contexto).includes("Balanço da semana:"),
      ),
    );
  } finally {
    internals.invoke = prevInvoke;
  }
});

test("checkBomDia faz fallback determinístico limpo quando falas_briefing_sintetizar retorna sem_cota ou falha", async () => {
  const prevInvoke = internals.invoke;
  for (const resposta of [
    { fim: "sem_cota", destaques: [], acoes: [] },
    { fim: "sem_novidade", destaques: [], acoes: [] },
    new Error("offline"),
  ]) {
    store.clear();
    shown = [];
    Falas.aoSair();
    internals.invoke = async (cmd, args) => {
      if (cmd === "proativo_em_silencio") return false;
      if (cmd === "tasks_state") return { items: [tarefa("1", DAY)] };
      if (cmd === "painel_board") return { cards: [] };
      if (cmd === "notes_list") return { notes: [] };
      if (cmd === "vigia_pauta_do_dia")
        return { itens: [], indisponiveis: [], memoriaNotas: [] };
      if (cmd === "prepared_actions_list") return [];
      if (cmd === "falas_briefing_sintetizar") {
        if (resposta instanceof Error) throw resposta;
        return resposta;
      }
      return prevInvoke(cmd, args);
    };

    await Falas.checkBomDia(host, at(9));
    mock.timers.tick(1500);
    assert.equal(Falas.current?.kind, "bomDia");
    assert.deepEqual(Falas.current?.lines, ["1 tarefa para hoje."]);
  }
  internals.invoke = prevInvoke;
});

test("confirmarAcao(actionId) e dispensarAcao(actionId) operam ações individuais em briefing multi-ação", async () => {
  const prevInvoke = internals.invoke;
  const executed = [];
  const dismissed = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "prepared_actions_execute") {
      executed.push(args);
      return { ok: true, message: "Rascunho aberto." };
    }
    if (cmd === "prepared_actions_dismiss") {
      dismissed.push(args);
      return { id: args.id, state: "dismissed" };
    }
    return prevInvoke(cmd, args);
  };

  try {
    Falas.current = {
      kind: "bomDia",
      title: "Bom dia!",
      lines: ["Duas ações preparadas para hoje."],
      actions: ["confirmarAcao", "perguntarLumen", "verDia", "depois"],
      actionId: "pa-1",
      decisionToken: "tok-1",
      actionKind: "open_mail_draft",
      confirmLabel: "Abrir rascunho",
      preparedActions: [
        {
          id: "pa-1",
          decisionToken: "tok-1",
          actionKind: "open_mail_draft",
          actionLabel: "Abrir rascunho",
          title: "Cobrar cliente",
        },
        {
          id: "pa-2",
          decisionToken: "tok-2",
          actionKind: "create_task_proposal",
          actionLabel: "Criar tarefa",
          title: "Revisar contrato",
        },
        {
          id: "pa-3",
          decisionToken: "tok-3",
          actionKind: "open_whatsapp_draft",
          actionLabel: "Responder",
          title: "Responder Lia",
        },
      ],
    };

    // Confirmar proposta de tarefa específica abre tasks sem executar IPC de gravação.
    const taskRes = await Falas.confirmarAcao("pa-2");
    assert.deepEqual(taskRes, { ok: true, nextRoute: "tasks" });
    assert.equal(executed.length, 0);

    // Dispensar a primeira ação remove-a e promove a próxima ação principal.
    const dismissRes = await Falas.dispensarAcao("pa-1");
    assert.equal(dismissRes.ok, true);
    assert.deepEqual(dismissed, [{ id: "pa-1", token: "tok-1" }]);
    assert.deepEqual(
      Falas.current?.preparedActions?.map((a) => a.id),
      ["pa-2", "pa-3"],
    );
    assert.equal(Falas.current?.actionId, "pa-2");

    // Confirmar a terceira ação envia o id e token exatos dela.
    const execRes = await Falas.confirmarAcao("pa-3");
    assert.equal(execRes.ok, true);
    assert.deepEqual(executed, [{ id: "pa-3", token: "tok-3" }]);
    assert.deepEqual(
      Falas.current?.preparedActions?.map((a) => a.id),
      ["pa-2"],
    );
  } finally {
    internals.invoke = prevInvoke;
    Falas.current = null;
  }
});

test("checkInstrucoes e reidratarAdiada incluem cartões de e-mail abertos e e-mails não lidos restantes no retratoDoDia", async () => {
  const prevInvoke = internals.invoke;
  const prevMailIntegration = State.integrations.integration_mail;
  const captured = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_pode_avisar") {
      return { allowed: true, resumeNotice: false };
    }
    if (cmd === "proativo_em_silencio" || cmd === "proativo_silencio_ativo") {
      return false;
    }
    if (cmd === "avisos_quiet_state" || cmd === "quiet_state") {
      return { locked: false, busy: null };
    }
    if (cmd === "tasks_state") return { items: [] };
    if (cmd === "painel_board") {
      return {
        cards: [
          {
            id: "mail-1111222233334444",
            kind: "email",
            title: "Banco Ação",
            summary: "Boleto vence amanhã",
            column: "precisa",
            mail: { sender: "Banco Ação", subject: "Fatura Disponível" },
          },
          {
            id: "mail-5555666677778888",
            kind: "email",
            title: "Arquivo Antigo",
            summary: "Já resolvido",
            column: "feito",
            mail: { sender: "Arquivo Antigo", subject: "Encerrado" },
          },
        ],
      };
    }
    if (cmd === "notes_list") return { notes: [] };
    if (cmd === "prepared_actions_list") return [];
    if (cmd === "vigia_pauta_do_dia") {
      return { itens: [], indisponiveis: [], memoriaNotas: [] };
    }
    if (cmd === "falas_instrucao_rodar") {
      captured.push(String(args?.contexto ?? ""));
      return { fim: "avisou", texto: "Há um e-mail importante." };
    }
    return prevInvoke(cmd, args);
  };
  try {
    State.integrations.integration_mail = {
      data: {
        messages: [
          {
            senderName: "Banco Ação",
            address: "banco@sintetico.test",
            subject: "Fatura Disponível",
            unread: true,
            date: 2_000,
          },
          {
            senderName: "Clara Mendes",
            address: "clara@sintetico.test",
            subject: "Proposta Atualizada",
            unread: true,
            date: 1_500,
          },
        ],
      },
    };
    const testHost = { alert: () => true };
    State.settings.falaInstrucoes = [
      {
        id: "inst-mail-1",
        texto: "Avisar sobre e-mails importantes",
        hora: 9,
        minuto: 0,
        diasUteis: false,
        ligada: true,
      },
    ];
    State.settings.falaCaladas = {};

    // 1) Caminho principal: checkInstrucoes
    await Falas.checkInstrucoes(testHost, new Date(2026, 11, 20, 9, 5, 0));
    assert.equal(captured.length, 1);
    assert.ok(
      captured[0].includes(
        "E-mails no quadro: Banco Ação: Fatura Disponível (Boleto vence amanhã)",
      ),
      "checkInstrucoes deve incluir cartão de e-mail aberto no retratoDoDia",
    );
    assert.ok(
      !captured[0].includes("Arquivo Antigo"),
      "cartão de e-mail na coluna feito não deve entrar no retratoDoDia",
    );
    assert.ok(
      captured[0].includes(
        "E-mails não lidos: Clara Mendes: Proposta Atualizada",
      ),
      "checkInstrucoes deve manter e-mails não lidos sem cartão no quadro",
    );
    assert.ok(
      !captured[0]
        .split("\n")
        .find((l) => l.startsWith("E-mails não lidos:"))
        ?.includes("Banco Ação"),
      "e-mail já no quadro não deve duplicar na linha de e-mails não lidos",
    );

    // 2) Caminho re-hidratado: reidratarAdiada via checkAdiadas
    Falas.aoSair();
    localStorage.setItem(
      "lumen.falas.adiadas",
      JSON.stringify([
        {
          kind: "instrucao",
          targetHash: "inst-mail-1",
          untilMs: new Date(2026, 11, 20, 10, 0, 0).getTime(),
          day: "2026-12-20",
        },
      ]),
    );
    await Falas.checkAdiadas(testHost, new Date(2026, 11, 20, 10, 5, 0));
    assert.equal(captured.length, 2);
    assert.ok(
      captured[1].includes(
        "E-mails no quadro: Banco Ação: Fatura Disponível (Boleto vence amanhã)",
      ),
      "reidratarAdiada deve incluir cartão de e-mail aberto no retratoDoDia",
    );
    assert.ok(
      captured[1].includes(
        "E-mails não lidos: Clara Mendes: Proposta Atualizada",
      ),
      "reidratarAdiada deve manter e-mails não lidos restantes",
    );
  } finally {
    internals.invoke = prevInvoke;
    if (prevMailIntegration === undefined) {
      delete State.integrations.integration_mail;
    } else {
      State.integrations.integration_mail = prevMailIntegration;
    }
    State.settings.falaInstrucoes = [];
    localStorage.removeItem("lumen.falas.adiadas");
    Falas.current = null;
  }
});
