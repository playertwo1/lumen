globalThis.__LUMEN_WINDOWS__ = true;

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();
document.addEventListener ??= () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const {
  BALANCO_CARD_DISMISSED_KEY,
  balancoSemanalDevido,
  calcularBalancoSemanal,
  escolherDiaMaisLeve,
  formatarDataOriginalBalanco,
  formatarDiaSugeridoBalanco,
  isoWeekKey,
  LAST_BALANCO_BUBBLE_KEY,
  semanaDoBalanco,
} = await import("../src/core/balanco-semanal.ts");
const { falaBalancoSemanal, isFalaSilenciavel } = await import(
  "../src/core/falas.ts"
);
const { diaTab } = await import("../src/painel/aba-dia.ts");

const DAY_MS = 86_400_000;

test("semanaDoBalanco ativa sexta à tarde e segunda de manhã como catch-up da mesma semana", () => {
  const sexta18h = new Date(2026, 11, 11, 18, 30); // Friday 2026-12-11
  const segunda9h = new Date(2026, 11, 14, 9, 0); // Monday 2026-12-14
  const quarta15h = new Date(2026, 11, 9, 15, 0); // Wednesday 2026-12-09

  const semSexta = semanaDoBalanco(sexta18h, 18);
  const semSegunda = semanaDoBalanco(segunda9h, 18);
  assert.equal(semSexta, isoWeekKey(sexta18h));
  assert.equal(
    semSegunda,
    semSexta,
    "segunda de manhã deve apontar para a semana da sexta anterior",
  );
  assert.equal(semanaDoBalanco(quarta15h, 18), null);

  // Se já mostrou na sexta, não repete na segunda.
  assert.equal(balancoSemanalDevido(sexta18h, "", 18), true);
  assert.equal(balancoSemanalDevido(segunda9h, semSexta, 18), false);
  // Se sexta foi pulada, mostra uma vez na segunda de manhã.
  assert.equal(balancoSemanalDevido(segunda9h, "", 18), true);
});

test("calcularBalancoSemanal agrega concluídas, adiadas >= 3x, promessas > 7d e dias pesados", () => {
  const now = new Date(2026, 11, 11, 18, 30); // Friday 2026-12-11
  const nowMs = now.getTime();
  const baseTask = {
    due: "",
    due_time: null,
    time_zone: "America/Sao_Paulo",
    alert_minutes: 20,
    priority: "normal",
    subtasks: [],
    recurrence: null,
    series_id: null,
    created_at: "2026-12-01T10:00:00Z",
    snoozed_until: null,
    version: 1,
    deleted_at: null,
  };
  const tasks = [
    {
      ...baseTask,
      id: "done-1",
      text: "Feita recentemente",
      due_date: "2026-12-09",
      done: true,
      done_at: new Date(nowMs - 2 * DAY_MS).toISOString(),
    },
    {
      ...baseTask,
      id: "done-old",
      text: "Feita há 15 dias",
      due_date: "2026-11-25",
      done: true,
      done_at: new Date(nowMs - 15 * DAY_MS).toISOString(),
    },
    {
      ...baseTask,
      id: "slip-1",
      text: "Relatório crônico",
      due_date: "2026-12-11",
      done: false,
      done_at: null,
      original_due_date: "2026-12-07",
      rollover_count: 4,
    },
    {
      ...baseTask,
      id: "slip-2",
      text: "Adiada só 2x",
      due_date: "2026-12-11",
      done: false,
      done_at: null,
      rollover_count: 2,
    },
  ];
  const cards = [
    {
      id: "prom-old",
      kind: "promessa",
      title: "Enviar contrato",
      column: "precisa",
      lastTs: nowMs - 9 * DAY_MS,
    },
    {
      id: "prom-fresh",
      kind: "promessa",
      title: "Responder amanhã",
      column: "precisa",
      lastTs: nowMs - 2 * DAY_MS,
    },
  ];
  // 5h+ de reuniões em 2026-12-10 -> 1 dia pesado
  const dia10 = new Date(2026, 11, 10, 9, 0).getTime();
  const events = [
    {
      id: "ev-1",
      title: "Bloco longo",
      startMs: dia10,
      endMs: dia10 + 320 * 60_000,
      allDay: false,
    },
  ];

  const resumo = calcularBalancoSemanal({ tasks, cards, events, now });
  assert.equal(resumo.completedCount, 1);
  assert.deepEqual(
    resumo.slippingTasks.map((t) => t.id),
    ["slip-1"],
  );
  assert.deepEqual(
    resumo.agingPromises.map((p) => p.id),
    ["prom-old"],
  );
  assert.equal(resumo.overloadedDays, 1);
  assert.equal(resumo.hasSignals, true);
  assert.equal(escolherDiaMaisLeve(events, now), "2026-12-14");

  const fala = falaBalancoSemanal(resumo);
  assert.ok(fala);
  assert.equal(fala.kind, "balancoSemanal");
  assert.equal(isFalaSilenciavel(fala.kind), true);
  assert.equal(fala.title, "Balanço da semana");
  assert.deepEqual(fala.actions, ["verDia", "depois", "menosDisso"]);
  assert.ok(fala.lines.some((l) => l.includes("1 tarefa concluída")));
  assert.ok(
    fala.lines.some((l) => l.includes("1 tarefa adiada 3 ou mais vezes")),
  );
  assert.ok(
    fala.lines.some((l) => l.includes("1 promessa aberta há mais de 7 dias")),
  );
  assert.ok(fala.lines.some((l) => l.includes("1 dia pesado")));
});

test("balanco semanal aceita OpenPromiseSummary de e-mail e conta dias sobrecarregados na segunda-feira", () => {
  // Segunda-feira 2026-12-14 09:00 -> janela retroativa inclui 2026-12-11 (sexta)
  const monday = new Date(2026, 11, 14, 9, 0);
  const fridayStart = new Date(2026, 11, 11, 9, 0).getTime();
  const events = [
    {
      id: "ev-fri",
      title: "Bloco longo sexta",
      startMs: fridayStart,
      endMs: fridayStart + 320 * 60_000,
      allDay: false,
    },
  ];
  const promises = [
    {
      id: "email-old",
      channel: "email",
      label: "Ana — Enviar contrato",
      why: "Enviar contrato",
      date: "2026-12-01",
      atMs: monday.getTime() - 10 * 24 * 60 * 60 * 1000,
      reminded: false,
    },
  ];
  const resumo = calcularBalancoSemanal({
    tasks: [],
    cards: [],
    promises,
    events,
    now: monday,
  });
  assert.equal(resumo.overloadedDays, 1);
  assert.deepEqual(
    resumo.agingPromises.map((p) => p.id),
    ["email-old"],
  );
});

function collectNodes(node, pred, out = []) {
  if (!node) return out;
  if (pred(node)) out.push(node);
  for (const child of node.children ?? []) collectNodes(child, pred, out);
  return out;
}

function collectText(node) {
  if (!node) return "";
  const parts = [];
  if (typeof node.textContent === "string" && node.children?.length === 0) {
    parts.push(node.textContent);
  } else if (typeof node._text === "string" && node._text) {
    parts.push(node._text);
  }
  for (const child of node.children ?? []) parts.push(collectText(child));
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

test("formatadores pt-BR do balanço formatam datas válidas e lidam com datas inválidas sem lançar", () => {
  const now = new Date(2026, 11, 11, 18, 30); // sexta 2026-12-11
  assert.equal(formatarDiaSugeridoBalanco("2026-12-14"), "seg., 14/12");
  assert.equal(formatarDiaSugeridoBalanco("data-invalida"), "data-invalida");
  assert.equal(formatarDiaSugeridoBalanco(""), "Sem data");

  assert.equal(formatarDataOriginalBalanco("2026-12-07", now), "07/12/2026");
  assert.equal(formatarDataOriginalBalanco("2026-12-11", now), "Hoje");
  assert.equal(formatarDataOriginalBalanco("2026-12-12", now), "Amanhã");
  assert.equal(formatarDataOriginalBalanco("invalida", now), "Sem data");
  assert.equal(formatarDataOriginalBalanco(null, now), "Sem data");
});

test("balancoSemanalPane renderiza datas em pt-BR, ações inline sem window.confirm, Remover em 2 cliques e Concluir balanço", () => {
  const now = new Date(2026, 11, 11, 18, 30);
  const nowMs = now.getTime();
  const baseTask = {
    due: "",
    due_time: null,
    time_zone: "America/Sao_Paulo",
    alert_minutes: 0,
    priority: "normal",
    subtasks: [],
    recurrence: null,
    series_id: null,
    done: false,
    done_at: null,
    created_at: "2026-12-01T10:00:00Z",
    snoozed_until: null,
    version: 1,
    deleted_at: null,
  };
  const resumo = calcularBalancoSemanal({
    tasks: [
      {
        ...baseTask,
        id: "t-slip",
        text: "Revisar relatório trimestral",
        due_date: "2026-12-11",
        original_due_date: "2026-12-07",
        rollover_count: 4,
      },
      {
        ...baseTask,
        id: "t-malformed",
        text: "Tarefa com data malformada",
        due_date: "2026-12-11",
        original_due_date: "9999-99-99",
        rollover_count: 3,
      },
    ],
    cards: [
      {
        id: "p-old",
        kind: "promessa",
        title: "Enviar proposta revisada para Ana",
        column: "precisa",
        lastTs: nowMs - 9 * DAY_MS,
      },
    ],
    events: [],
    now,
  });

  let confirmCalls = 0;
  const origConfirm = window.confirm;
  window.confirm = () => {
    confirmCalls += 1;
    return true;
  };

  const rescheduled = [];
  const dropped = [];
  const resolved = [];
  const dismissed = [];

  try {
    const view = diaTab({
      now: nowMs,
      agenda: { lista: [], destaque: null, avisos: [] },
      agendaState: "ligada",
      precisa: [],
      agentes: [],
      openPrecisa: () => {},
      openAgente: () => {},
      balancoSemanal: resumo,
      onBalancoReschedule: (taskId, dueDate, prev) =>
        rescheduled.push({ taskId, dueDate, prev }),
      onBalancoDropTask: (taskId) => dropped.push(taskId),
      onBalancoResolvePromise: (card, prevCol) =>
        resolved.push({ id: card.id, prevCol }),
      onBalancoDismiss: (weekKey) => dismissed.push(weekKey),
    });

    const card = collectNodes(
      view,
      (el) => el.getAttribute?.("data-balanco-semanal") === resumo.weekKey,
    )[0];
    assert.ok(card, "cartão Balanço da semana deve renderizar");

    const cardText = collectText(card);
    assert.ok(cardText.includes("Mover para seg., 14/12"));
    assert.ok(cardText.includes("Adiada 4 vezes (desde 07/12/2026)"));
    assert.ok(cardText.includes("Adiada 3 vezes (desde Sem data)"));
    assert.equal(cardText.includes("2026-12-14"), false);
    assert.equal(cardText.includes("2026-12-07"), false);

    // Botão Concluir balanço no cabeçalho com pn-pane-head-act
    const dismissBtn = collectNodes(
      card,
      (el) => el.getAttribute?.("data-balanco-dismiss") === resumo.weekKey,
    )[0];
    assert.ok(dismissBtn, "botão Concluir balanço deve existir no cabeçalho");
    assert.equal(dismissBtn.classList.contains("pn-pane-head-act"), true);
    assert.equal(collectText(dismissBtn), "Concluir balanço");
    dismissBtn.fire("click");
    assert.deepEqual(dismissed, [resumo.weekKey]);

    // Reagendar dispara direto sem window.confirm e passa a data anterior
    const taskRow = collectNodes(
      card,
      (el) => el.getAttribute?.("data-balanco-task") === "t-slip",
    )[0];
    const buttonsInRow = collectNodes(taskRow, (el) => el.tagName === "BUTTON");
    const moveBtn = buttonsInRow.find((b) =>
      collectText(b).includes("Mover para seg., 14/12"),
    );
    assert.ok(moveBtn);
    moveBtn.fire("click");
    assert.deepEqual(rescheduled, [
      { taskId: "t-slip", dueDate: "2026-12-14", prev: "2026-12-11" },
    ]);

    // Remover exige 2 cliques (armedActionButton), Escape desarma e 2º clique remove sem window.confirm
    const removeBtn = collectNodes(
      taskRow,
      (el) => el.getAttribute?.("data-balanco-remove") === "t-slip",
    )[0];
    assert.ok(removeBtn);
    assert.equal(removeBtn.textContent, "Remover");
    removeBtn.fire("click");
    assert.equal(dropped.length, 0, "1º clique apenas arma o botão");
    assert.equal(removeBtn.classList.contains("is-armed"), true);
    assert.equal(removeBtn.textContent, "Confirmar remoção");

    // Escape desarma
    removeBtn.fire("keydown", { key: "Escape", stopPropagation() {} });
    assert.equal(removeBtn.classList.contains("is-armed"), false);
    assert.equal(removeBtn.textContent, "Remover");

    // Dois cliques consecutivos confirmam remoção
    removeBtn.fire("click");
    assert.equal(removeBtn.classList.contains("is-armed"), true);
    removeBtn.fire("click");
    assert.deepEqual(dropped, ["t-slip"]);
    assert.equal(removeBtn.classList.contains("is-armed"), false);

    // Resolver promessa dispara direto sem window.confirm e passa a coluna anterior
    const promRow = collectNodes(
      card,
      (el) => el.getAttribute?.("data-balanco-promise") === "p-old",
    )[0];
    const resolveBtn = collectNodes(
      promRow,
      (el) => el.tagName === "BUTTON",
    )[0];
    assert.ok(resolveBtn);
    resolveBtn.fire("click");
    assert.deepEqual(resolved, [{ id: "p-old", prevCol: "precisa" }]);

    assert.equal(confirmCalls, 0, "nenhum window.confirm deve ser chamado");
  } finally {
    window.confirm = origConfirm;
  }
});

test("dispensa semanal isola bolha do cartão e painel usa balancoSemanalDevido + TasksBridge.restore", () => {
  assert.notEqual(
    BALANCO_CARD_DISMISSED_KEY,
    LAST_BALANCO_BUBBLE_KEY,
    "exibir a bolha não pode ocultar o cartão antes do usuário clicar em Concluir balanço",
  );
  const sexta18h = new Date(2026, 11, 11, 18, 30);
  const semana = semanaDoBalanco(sexta18h, 18);
  assert.ok(semana);
  assert.equal(balancoSemanalDevido(sexta18h, "", 18), true);
  assert.equal(balancoSemanalDevido(sexta18h, semana, 18), false);

  const abaDiaSrc = readFileSync(
    resolve(process.cwd(), "src/painel/aba-dia.ts"),
    "utf8",
  );
  assert.equal(
    abaDiaSrc.includes("window.confirm"),
    false,
    "aba-dia.ts não deve chamar window.confirm()",
  );

  const painelSrc = readFileSync(
    resolve(process.cwd(), "src/painel/painel.ts"),
    "utf8",
  );
  assert.ok(
    painelSrc.includes("balancoSemanalDevido("),
    "painel.ts deve filtrar visibilidade do cartão via balancoSemanalDevido",
  );
  assert.ok(
    painelSrc.includes("TasksBridge.restore(taskId)"),
    "onBalancoDropTask deve oferecer desfazer com TasksBridge.restore(taskId)",
  );
  assert.ok(
    painelSrc.includes("BALANCO_CARD_DISMISSED_KEY") &&
      painelSrc.includes("LAST_BALANCO_BUBBLE_KEY"),
    "concluirBalancoSemana deve persistir dispensa do cartão e coordenar com a bolha",
  );
  assert.equal(
    painelSrc.includes(
      "As promessas do módulo proativo foram removidas neste Lumen.",
    ),
    false,
    "painel.ts não deve exibir flash de promessas removidas",
  );
});

test("balancoSemanalPane oculta 'Marcar resolvida' para promessas fora do quadro e mantém resolução para cartões do quadro", () => {
  const now = new Date(2026, 11, 11, 18, 30);
  const nowMs = now.getTime();
  const resumoQuadro = calcularBalancoSemanal({
    tasks: [],
    cards: [
      {
        id: "board-prom-1",
        kind: "promessa",
        title: "Enviar contrato revisado",
        column: "precisa",
        lastTs: nowMs - 9 * DAY_MS,
      },
    ],
    events: [],
    now,
  });
  const resumoExternas = calcularBalancoSemanal({
    tasks: [],
    cards: [],
    promises: [
      {
        id: "email-prom-1",
        channel: "email",
        label: "Ana — Enviar orçamento por e-mail",
        why: "Enviar orçamento por e-mail",
        date: "2026-12-01",
        atMs: nowMs - 10 * DAY_MS,
        reminded: false,
      },
      {
        id: "wa-prom-1",
        channel: "whatsapp",
        label: "Bruno — Confirmar entrega no WhatsApp",
        why: "Confirmar entrega no WhatsApp",
        date: "2026-12-01",
        atMs: nowMs - 8 * DAY_MS,
        reminded: false,
      },
    ],
    events: [],
    now,
  });
  const resumo = {
    ...resumoQuadro,
    agingPromises: [
      ...resumoExternas.agingPromises,
      ...resumoQuadro.agingPromises,
    ],
  };

  const resolved = [];
  const view = diaTab({
    now: nowMs,
    agenda: { lista: [], destaque: null, avisos: [] },
    agendaState: "ligada",
    precisa: [],
    agentes: [],
    openPrecisa: () => {},
    openAgente: () => {},
    balancoSemanal: resumo,
    onBalancoResolvePromise: (prom, prevCol) =>
      resolved.push({ id: prom.id, prevCol }),
  });

  const emailRow = collectNodes(
    view,
    (el) => el.getAttribute?.("data-balanco-promise") === "email-prom-1",
  )[0];
  assert.ok(emailRow, "promessa de e-mail ainda aparece no balanço");
  assert.equal(
    collectNodes(emailRow, (el) => el.tagName === "BUTTON").length,
    0,
    "promessa de e-mail não deve exibir botão Marcar resolvida",
  );

  const waRow = collectNodes(
    view,
    (el) => el.getAttribute?.("data-balanco-promise") === "wa-prom-1",
  )[0];
  assert.ok(waRow, "promessa de WhatsApp ainda aparece no balanço");
  assert.equal(
    collectNodes(waRow, (el) => el.tagName === "BUTTON").length,
    0,
    "promessa de WhatsApp não deve exibir botão Marcar resolvida",
  );

  const boardRow = collectNodes(
    view,
    (el) => el.getAttribute?.("data-balanco-promise") === "board-prom-1",
  )[0];
  assert.ok(boardRow, "promessa do quadro aparece no balanço");
  const boardButtons = collectNodes(boardRow, (el) => el.tagName === "BUTTON");
  assert.equal(boardButtons.length, 1);
  assert.equal(collectText(boardButtons[0]), "Marcar resolvida");
  boardButtons[0].fire("click");
  assert.deepEqual(resolved, [{ id: "board-prom-1", prevCol: "precisa" }]);
});
