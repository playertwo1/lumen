// Quadro técnico (MC03): testes da projeção pura por projeto e da página do Hub com dados
// sintéticos. Verifica um único ID, tarefas pessoais intactas, backlog/adiado/pronto/WIP,
// bloqueio de itens adiados ou exclusivamente humanos, mover por teclado, reabrir e reversão.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush, makeCtxFor } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const kanban = await import("../src/core/kanban.ts");
const { kanbanPage } = await import("../src/hub/pages/kanban.ts");
const { State } = await import("../src/core/state.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);

const makeCard = (over = {}) => ({
  id: "card-1",
  kind: "conversa",
  column: "precisa",
  title: "Ana Sintetica",
  group: false,
  summary: "Resumo sintetico",
  summaryParts: [{ kind: "text", text: "Resumo sintetico" }],
  sources: [],
  draft: null,
  draftExpiresAt: null,
  receipt: null,
  lastTs: 1_700_000_000_000,
  status: "ready",
  moveToken: "tok-1",
  mail: null,
  ...over,
});

const makeTodo = (over = {}) => ({
  id: "todo-1",
  text: "Revisar lista pessoal",
  due: "Hoje",
  due_date: "2026-12-24",
  due_time: null,
  time_zone: "America/Sao_Paulo",
  alert_minutes: 20,
  priority: "normal",
  tags: [],
  subtasks: [],
  recurrence: null,
  series_id: null,
  done: false,
  created_at: "2026-12-20T10:00:00Z",
  done_at: null,
  snoozed_until: null,
  version: 1,
  deleted_at: null,
  ...over,
});

test("projeção técnica preserva um único ID, ordem original e tarefas pessoais intactas", () => {
  const todos = [
    makeTodo({ id: "t-pessoal", text: "Comprar cafe", due_date: "2026-12-24" }),
    makeTodo({
      id: "t-lumen",
      text: "Corrigir filtro",
      tags: ["proj:lumen"],
      due_date: "2026-12-30",
    }),
    makeTodo({
      id: "t-adiada",
      text: "Adiar ideia",
      tags: ["proj:lumen"],
      snoozed_until: "2026-12-29T12:00:00Z",
    }),
    makeTodo({
      id: "t-humano",
      text: "Aprovar release",
      tags: ["proj:lumen", "human-only"],
      due_date: "2026-12-24",
    }),
    makeTodo({
      id: "t-feita",
      text: "Fechar PR",
      tags: ["proj:lumen"],
      done: true,
    }),
  ];
  const cards = [
    makeCard({
      id: "s-1",
      kind: "sessao",
      column: "afazer",
      title: "Codex · lumen",
    }),
    makeCard({
      id: "c-nao",
      kind: "conversa",
      column: "nao",
      title: "Contato Sintetico",
    }),
  ];
  const snapshotBefore = JSON.stringify({ todos, cards });

  const projected = kanban.projectTechnicalBoard({
    cards,
    todos,
    todayIso: "2026-12-24",
  });

  // Nenhum objeto original foi mutado.
  assert.equal(JSON.stringify({ todos, cards }), snapshotBefore);

  // Um único ID canônico por item, sem duplicação.
  const ids = projected.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids, [
    "t-pessoal",
    "t-lumen",
    "t-adiada",
    "t-humano",
    "t-feita",
    "s-1",
    "c-nao",
  ]);

  const byId = new Map(projected.map((p) => [p.id, p]));
  assert.equal(byId.get("t-pessoal").project, "Pessoal");
  assert.equal(byId.get("t-pessoal").techColumn, "pronto");
  assert.equal(byId.get("t-pessoal").humanOnly, true);
  assert.equal(byId.get("t-pessoal").executionBlocked, true);

  assert.equal(byId.get("t-lumen").project, "lumen");
  assert.equal(byId.get("t-lumen").techColumn, "backlog");
  assert.equal(byId.get("t-lumen").executionBlocked, false);

  assert.equal(byId.get("t-adiada").techColumn, "adiado");
  assert.equal(byId.get("t-adiada").deferred, true);
  assert.equal(byId.get("t-adiada").executionBlocked, true);

  assert.equal(byId.get("t-humano").humanOnly, true);
  assert.equal(byId.get("t-humano").executionBlocked, true);

  assert.equal(byId.get("t-feita").techColumn, "concluido");
  assert.equal(byId.get("t-feita").canReopen, true);

  assert.equal(byId.get("s-1").project, "lumen");
  assert.equal(byId.get("s-1").techColumn, "executando");
  assert.equal(byId.get("s-1").executionBlocked, false);

  assert.equal(byId.get("c-nao").techColumn, "adiado");
  assert.equal(byId.get("c-nao").deferred, true);
  assert.equal(byId.get("c-nao").humanOnly, true);
  assert.equal(byId.get("c-nao").executionBlocked, true);

  // Projetos ordenados com Pessoal por último.
  assert.deepEqual(kanban.collectTechProjects(projected), ["lumen", "Pessoal"]);
});

test("limite WIP e bloqueio de adiados/human-only impedem entrada em executando", () => {
  setLanguage("pt-BR");
  try {
    const items = kanban.projectTechnicalBoard({
      cards: [
        makeCard({
          id: "s-1",
          kind: "sessao",
          column: "afazer",
          title: "Claude · lumen",
        }),
        makeCard({
          id: "c-hum",
          kind: "conversa",
          column: "precisa",
          title: "Conversa Sintetica",
        }),
      ],
      todos: [
        makeTodo({
          id: "t-ok",
          text: "Implementar busca",
          tags: ["proj:lumen"],
          due_date: "2026-12-24",
        }),
        makeTodo({
          id: "t-adiada",
          text: "Ideia futura",
          tags: ["proj:lumen"],
          snoozed_until: "2026-12-30T10:00:00Z",
        }),
      ],
      todayIso: "2026-12-24",
    });
    const byId = new Map(items.map((i) => [i.id, i]));

    // Limite WIP = 1 já ocupado por s-1.
    assert.deepEqual(kanban.techWipStatus(1, 1), {
      count: 1,
      limit: 1,
      exceeded: false,
      remaining: 0,
    });
    const wipBlocked = kanban.canMoveTechItem(
      byId.get("t-ok"),
      "executando",
      1,
      1,
    );
    assert.equal(wipBlocked.ok, false);
    assert.match(wipBlocked.reason, /Limite WIP atingido \(1\)/);

    // Com vaga (limit 2), t-ok pode entrar em executando.
    assert.deepEqual(
      kanban.canMoveTechItem(byId.get("t-ok"), "executando", 1, 2),
      { ok: true },
    );

    // Adiado e só humano são bloqueados mesmo com WIP livre.
    const deferredBlocked = kanban.canMoveTechItem(
      byId.get("t-adiada"),
      "executando",
      0,
      5,
    );
    assert.equal(deferredBlocked.ok, false);
    assert.match(deferredBlocked.reason, /Adiado: bloqueado/);

    const humanBlocked = kanban.canMoveTechItem(
      byId.get("c-hum"),
      "executando",
      0,
      5,
    );
    assert.equal(humanBlocked.ok, false);
    assert.match(humanBlocked.reason, /Só humano: bloqueado/);

    // Excesso de WIP é sinalizado corretamente e clamp respeita [1, 10].
    assert.equal(kanban.clampTechWipLimit(0), 1);
    assert.equal(kanban.clampTechWipLimit(99), 10);
    assert.equal(kanban.techWipStatus(3, 2).exceeded, true);
  } finally {
    setLanguage("en");
  }
});

test("resolveTechShortcut navega, move (1–5, d) e reabre (r), ignorando campos editáveis", () => {
  const items = kanban.projectTechnicalBoard({
    cards: [
      makeCard({
        id: "s-done",
        kind: "sessao",
        column: "feito",
        title: "Codex · lumen",
      }),
      makeCard({
        id: "s-ready",
        kind: "sessao",
        column: "nao",
        title: "Claude · lumen",
      }),
    ],
    todos: [],
    todayIso: "2026-12-24",
  });
  const doneItem = items.find((i) => i.id === "s-done");
  const deferredItem = items.find((i) => i.id === "s-ready");
  const cols = [
    { column: "backlog", cardIds: [] },
    { column: "adiado", cardIds: ["s-ready"] },
    { column: "pronto", cardIds: [] },
    { column: "executando", cardIds: [] },
    { column: "concluido", cardIds: ["s-done"] },
  ];

  // Seta esquerda pula colunas vazias até adiado.
  assert.deepEqual(
    kanban.resolveTechShortcut({
      key: "ArrowLeft",
      inBoardFocus: true,
      columns: cols,
      focusedItem: doneItem,
    }),
    { kind: "focus", cardId: "s-ready" },
  );
  // Navegação direcional completa (j/k, J/K e setas) pula colunas vazias.
  assert.deepEqual(
    kanban.resolveTechShortcut({
      key: "ArrowRight",
      inBoardFocus: true,
      columns: cols,
      focusedItem: deferredItem,
    }),
    { kind: "focus", cardId: "s-done" },
  );
  for (const key of ["j", "J", "ArrowDown"]) {
    assert.deepEqual(
      kanban.resolveTechShortcut({
        key,
        inBoardFocus: true,
        columns: cols,
        focusedItem: deferredItem,
      }),
      { kind: "focus", cardId: "s-done" },
      `key ${key} should advance focus across empty columns`,
    );
  }
  for (const key of ["k", "K", "ArrowUp"]) {
    assert.deepEqual(
      kanban.resolveTechShortcut({
        key,
        inBoardFocus: true,
        columns: cols,
        focusedItem: doneItem,
      }),
      { kind: "focus", cardId: "s-ready" },
      `key ${key} should move focus backward across empty columns`,
    );
  }
  // Setas exigem caixa exata e quadros vazios retornam null.
  assert.equal(
    kanban.resolveTechShortcut({
      key: "arrowright",
      inBoardFocus: true,
      columns: cols,
      focusedItem: deferredItem,
    }),
    null,
  );
  assert.equal(
    kanban.resolveTechShortcut({
      key: "j",
      inBoardFocus: true,
      columns: [
        { column: "backlog", cardIds: [] },
        { column: "concluido", cardIds: [] },
      ],
      focusedItem: null,
    }),
    null,
  );
  // Tecla r reabre item concluído.
  assert.deepEqual(
    kanban.resolveTechShortcut({
      key: "r",
      inBoardFocus: true,
      columns: cols,
      focusedItem: doneItem,
    }),
    { kind: "reopen", cardId: "s-done", to: "pronto" },
  );
  // Tecla 3 move para pronto; tecla d conclui.
  assert.deepEqual(
    kanban.resolveTechShortcut({
      key: "3",
      inBoardFocus: true,
      columns: cols,
      focusedItem: deferredItem,
    }),
    { kind: "move", cardId: "s-ready", to: "pronto" },
  );
  assert.deepEqual(
    kanban.resolveTechShortcut({
      key: "d",
      inBoardFocus: true,
      columns: cols,
      focusedItem: deferredItem,
    }),
    { kind: "move", cardId: "s-ready", to: "concluido" },
  );
  // Campo editável ou fora do foco do quadro ignora atalhos.
  assert.equal(
    kanban.resolveTechShortcut({
      key: "r",
      editable: true,
      inBoardFocus: true,
      columns: cols,
      focusedItem: doneItem,
    }),
    null,
  );
  assert.equal(
    kanban.resolveTechShortcut({
      key: "3",
      inBoardFocus: false,
      columns: cols,
      focusedItem: deferredItem,
    }),
    null,
  );
});

test("página do Hub alterna para Técnico, filtra projeto, bloqueia movimento inválido, reabre e reverte", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));

  const sentWrites = [];
  let boardCards = [
    makeCard({
      id: "s-exec",
      kind: "sessao",
      column: "afazer",
      title: "Codex · lumen",
      moveToken: "tok-s1",
    }),
    makeCard({
      id: "c-pessoal",
      kind: "conversa",
      column: "precisa",
      title: "Ana Sintetica",
      moveToken: "tok-c1",
    }),
    makeCard({
      id: "s-feita",
      kind: "sessao",
      column: "feito",
      title: "Claude · lumen",
      moveToken: "tok-s2",
    }),
  ];
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        cards: boardCards,
      };
    }
    if (cmd === "kanban_move") {
      sentWrites.push({ cmd, args });
      boardCards = boardCards.map((c) =>
        c.id === args.id ? { ...c, column: args.to } : c,
      );
      return {
        available: true,
        brain: "ok",
        cards: boardCards,
      };
    }
    if (cmd === "tasks_state") {
      return {
        items: [
          makeTodo({
            id: "t-lumen",
            text: "Ajustar teste",
            tags: ["proj:lumen"],
            due_date: "2026-12-24",
          }),
        ],
        shortcuts: null,
        windows_notifications_available: false,
        voice_ready: false,
        recording: false,
        quarantined_file: null,
      };
    }
    sentWrites.push({ cmd, args });
    return undefined;
  };

  const page = root();
  await kanbanPage(page, makeCtx());
  await flush();

  // Padrão continua sendo o quadro pessoal.
  assert.ok(
    page
      .find("section")
      .some((s) => s.getAttribute("data-column") === "precisa"),
  );

  // Alterna para visualização Técnico.
  const techBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico");
  assert.ok(techBtn);
  techBtn.fire("click");
  await flush();

  // As 5 colunas técnicas aparecem com os mesmos IDs canônicos.
  const techCols = page
    .find("section")
    .map((s) => s.getAttribute("data-tech-column"))
    .filter(Boolean);
  assert.deepEqual(techCols, [
    "backlog",
    "adiado",
    "pronto",
    "executando",
    "concluido",
  ]);
  const originIds = page
    .find("div")
    .filter((d) => d.getAttribute("data-tech-card") === "true")
    .map((d) => d.getAttribute("data-origin-id"));
  assert.equal(new Set(originIds).size, originIds.length);
  assert.ok(originIds.includes("t-lumen"));
  assert.ok(originIds.includes("s-exec"));
  assert.ok(originIds.includes("c-pessoal"));
  assert.ok(originIds.includes("s-feita"));

  // Tentar mover cartão só humano (c-pessoal) para executando é bloqueado.
  const humanSelect = page
    .find("select")
    .find((s) => s.getAttribute("data-focus-key") === "kb-tech-move-c-pessoal");
  assert.ok(humanSelect);
  humanSelect.value = "executando";
  humanSelect.fire("change");
  await flush();
  assert.match(page.textContent, /Só humano: bloqueado/);
  const humanCard = page
    .find("div")
    .find((d) => d.getAttribute("data-origin-id") === "c-pessoal");
  assert.equal(humanCard.getAttribute("data-tech-column"), "pronto");

  // Reabrir s-feita sincroniza o cartão subjacente para precisa -> pronto.
  const reopenBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-tech-reopen-s-feita");
  assert.ok(reopenBtn);
  reopenBtn.fire("click");
  await flush();
  const reopenedCard = page
    .find("div")
    .find((d) => d.getAttribute("data-origin-id") === "s-feita");
  assert.equal(reopenedCard.getAttribute("data-tech-column"), "pronto");
  assert.match(page.textContent, /reaberto em Pronto/);
  assert.ok(
    sentWrites.some(
      (c) =>
        c.cmd === "kanban_move" &&
        c.args.id === "s-feita" &&
        c.args.to === "precisa",
    ),
  );

  // Reverter projeção limpa overrides em memória e retorna ao quadro pessoal preservando cartões.
  const revertBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-tech-revert");
  assert.ok(revertBtn);
  revertBtn.fire("click");
  await flush();
  assert.match(
    page.textContent,
    /Projeção revertida\. Só as posições da projeção foram desfeitas; o que já foi salvo continua salvo\./,
  );
  const needsPersonalCol = page
    .find("section")
    .find((s) => s.getAttribute("data-column") === "precisa");
  assert.match(needsPersonalCol.textContent, /Claude · lumen/);

  // Nenhum comando de execução automática/aprovação/envio foi disparado.
  assert.deepEqual(
    sentWrites.filter((c) => /approve|send|exec|delete/i.test(c.cmd)),
    [],
  );
});

test("projectTechnicalBoard prioriza estado canônico (done, snoozed_until, feito, nao) sobre override executando e libera WIP", () => {
  const overrides = new Map([
    ["t-done", "executando"],
    ["t-snoozed", "executando"],
    ["t-active", "executando"],
    ["c-done", "executando"],
    ["c-nao", "executando"],
  ]);

  const projected = kanban.projectTechnicalBoard({
    cards: [
      makeCard({
        id: "c-done",
        kind: "sessao",
        column: "feito",
        title: "Codex · lumen",
      }),
      makeCard({
        id: "c-nao",
        kind: "sessao",
        column: "nao",
        title: "Claude · lumen",
      }),
    ],
    todos: [
      makeTodo({
        id: "t-done",
        text: "Concluida",
        tags: ["proj:lumen"],
        done: true,
      }),
      makeTodo({
        id: "t-snoozed",
        text: "Adiada",
        tags: ["proj:lumen"],
        snoozed_until: "2026-12-30T10:00:00Z",
      }),
      makeTodo({
        id: "t-active",
        text: "Ativa em curso",
        tags: ["proj:lumen"],
        due_date: "2026-12-24",
      }),
    ],
    todayIso: "2026-12-24",
    overrides,
  });

  const byId = new Map(projected.map((item) => [item.id, item]));
  assert.equal(byId.get("t-done").techColumn, "concluido");
  assert.equal(byId.get("t-snoozed").techColumn, "adiado");
  assert.equal(byId.get("t-active").techColumn, "executando");
  assert.equal(byId.get("c-done").techColumn, "concluido");
  assert.equal(byId.get("c-nao").techColumn, "adiado");

  const executingCount = projected.filter(
    (item) => item.techColumn === "executando",
  ).length;
  assert.equal(executingCount, 1);
  assert.deepEqual(kanban.techWipStatus(executingCount, 3), {
    count: 1,
    limit: 3,
    exceeded: false,
    remaining: 2,
  });
});

test("projectTechnicalBoard projeta itens locais de triagem do GitHub com rótulo de projeto e guardrails somente leitura", () => {
  setLanguage("pt-BR");
  try {
    const githubPulse = {
      login: "dev-sintetico",
      fetchedAt: 1_700_000_000_000,
      myPRs: [
        {
          id: "playertwo1/lumen#42",
          title: "Corrigir estado do quadro",
          url: "https://github.com/playertwo1/lumen/pull/42",
          repo: "playertwo1/lumen",
          number: 42,
          isDraft: false,
          ci: "failure",
          review: "pending",
          headSha: "abc1234",
        },
        {
          id: "playertwo1/lumen#43",
          title: "Link invalido",
          url: "javascript:alert(1)",
          repo: "playertwo1/lumen",
          number: 43,
          isDraft: true,
          ci: "unknown",
          review: "unknown",
          headSha: null,
        },
      ],
      toReview: [
        {
          id: "playertwo1/orbit-pj#9",
          title: "Revisar filtros",
          url: "https://github.com/playertwo1/orbit-pj/pull/9",
          repo: "playertwo1/orbit-pj",
          number: 9,
          isDraft: false,
          ci: "success",
          review: "pending",
          headSha: "def5678",
        },
      ],
      mainCI: [
        {
          repo: "playertwo1/lumen",
          url: "https://github.com/playertwo1/lumen",
          branch: "main",
          ci: "failure",
          headSha: "fedcba9",
        },
      ],
    };
    const githubProposals = [
      {
        id: "p-1",
        ajudante: "revisor",
        acaoId: "comentar_pr",
        repo: "playertwo1/lumen",
        numero: 42,
        titulo: "Revisao sugerida",
        corpo: "Texto sintetico",
        diff: "",
        podeAbrirPr: false,
        aviso: "",
        terminou: false,
        agente: "codex",
        estado: "awaiting",
        criadoMs: 100,
        prazoMs: 200,
        recibo: null,
      },
    ];

    const ghOnly = kanban.projectTechnicalBoard({
      cards: [makeCard({ id: "c-1", title: "Conversa" })],
      todos: [makeTodo({ id: "t-1", text: "Tarefa" })],
      todayIso: "2026-12-24",
      sourceFilter: "github",
      githubPulse,
      githubProposals,
    });

    assert.equal(ghOnly.length, 5);
    assert.ok(ghOnly.every((item) => item.origin === "github"));
    assert.ok(ghOnly.every((item) => item.source === "github"));
    assert.ok(ghOnly.every((item) => item.readOnly === true));
    assert.ok(ghOnly.every((item) => item.executionBlocked === true));
    assert.ok(ghOnly.every((item) => item.techColumn !== "executando"));

    const byId = new Map(ghOnly.map((item) => [item.id, item]));
    assert.equal(byId.get("pr:playertwo1/lumen#42").project, "lumen");
    assert.equal(byId.get("pr:playertwo1/lumen#42").techColumn, "pronto");
    assert.equal(
      byId.get("pr:playertwo1/lumen#42").externalUrl,
      "https://github.com/playertwo1/lumen/pull/42",
    );
    assert.equal(byId.get("pr:playertwo1/lumen#43").externalUrl, null);
    assert.equal(byId.get("pr:playertwo1/orbit-pj#9").project, "orbit-pj");
    assert.equal(byId.get("pr:playertwo1/orbit-pj#9").techColumn, "pronto");
    assert.equal(byId.get("repo:playertwo1/lumen").project, "lumen");
    assert.equal(
      byId.get("repo:playertwo1/lumen").externalUrl,
      "https://github.com/playertwo1/lumen/actions",
    );
    assert.equal(byId.get("prop:p-1").project, "lumen");
    assert.equal(
      byId.get("prop:p-1").externalUrl,
      "https://github.com/playertwo1/lumen/pull/42",
    );

    // Itens do GitHub são estritamente somente leitura: sem alvos de movimento.
    for (const item of ghOnly) {
      assert.deepEqual(kanban.techMoveTargets(item), []);
      const moveCheck = kanban.canMoveTechItem(item, "pronto", 0, 5);
      assert.equal(moveCheck.ok, false);
      assert.match(moveCheck.reason, /somente leitura/i);
    }
  } finally {
    setLanguage("en");
  }
});

test("applyTechMove não grava localStorage, sincroniza conclusão/adiamento/reabertura de tarefas e exibe ações somente leitura", async (t) => {
  const prevGitHub = State.integrations.integration_github;
  t.after(() => {
    internals.invoke = originalInvoke;
    State.integrations.integration_github = prevGitHub;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));

  const prevLocalStorage = globalThis.localStorage;
  const store = new Map();
  const storageWrites = [];
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      storageWrites.push({ k, v: String(v) });
      store.set(k, String(v));
    },
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
  t.after(() => {
    globalThis.localStorage = prevLocalStorage;
  });

  // Popula estado local já carregado do GitHub sem fazer fetch de rede.
  State.integrations.integration_github = {
    configured: true,
    error: null,
    data: {
      pulse: {
        login: "dev-sintetico",
        fetchedAt: 1_700_000_000_000,
        myPRs: [],
        toReview: [
          {
            id: "playertwo1/lumen#77",
            title: "Revisar PR tecnico",
            url: "https://github.com/playertwo1/lumen/pull/77",
            repo: "playertwo1/lumen",
            number: 77,
            isDraft: false,
            ci: "success",
            review: "pending",
            headSha: "1112223",
          },
        ],
        mainCI: [],
      },
    },
  };

  let todoState = [
    makeTodo({
      id: "t-sync",
      text: "Validar sincronizacao",
      tags: ["proj:lumen"],
      due_date: "2026-12-24",
    }),
  ];
  const calls = [];
  const navigated = [];

  internals.invoke = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        cards: [
          makeCard({
            id: "s-agent",
            kind: "sessao",
            column: "afazer",
            title: "Codex · lumen",
            summary: "Sessao ativa no modulo kanban",
          }),
        ],
      };
    }
    if (cmd === "tasks_state") {
      return {
        items: todoState,
        shortcuts: null,
        windows_notifications_available: false,
        voice_ready: false,
        recording: false,
        quarantined_file: null,
      };
    }
    if (cmd === "tasks_toggle_done") {
      todoState = todoState.map((item) =>
        item.id === args.id ? { ...item, done: Boolean(args.done) } : item,
      );
      return { item: todoState[0], next_occurrence: null };
    }
    if (cmd === "tasks_snooze") {
      todoState = todoState.map((item) =>
        item.id === args.id
          ? { ...item, snoozed_until: "2026-12-25T10:00:00Z" }
          : item,
      );
      return todoState[0];
    }
    if (cmd === "tasks_update") {
      todoState = todoState.map((item) =>
        item.id === args.input.id
          ? {
              ...item,
              snoozed_until: args.input.clear_snooze
                ? null
                : item.snoozed_until,
            }
          : item,
      );
      return todoState[0];
    }
    return undefined;
  };

  const ctx = {
    ...makeCtx(),
    navigate: (page) => navigated.push(page),
  };
  const page = root();
  await kanbanPage(page, ctx);
  await flush();

  page
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico")
    .fire("click");
  await flush();

  // 1) Ação somente leitura "Abrir sessão" navega para a aba Agentes sem executar nada.
  const openSessionBtn = page
    .find("button")
    .find(
      (b) =>
        b.getAttribute("data-focus-key") === "kb-tech-open-session-s-agent",
    );
  assert.ok(openSessionBtn);
  openSessionBtn.fire("click");
  assert.deepEqual(navigated, ["agents"]);

  // 2) Ação somente leitura "Ver resumo" expande e recolhe o resumo inline da tarefa.
  const summaryBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-tech-summary-t-sync");
  assert.ok(summaryBtn);
  assert.equal(summaryBtn.getAttribute("aria-expanded"), "false");
  summaryBtn.fire("click");
  await flush();
  const expandedBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-tech-summary-t-sync");
  assert.equal(expandedBtn.getAttribute("aria-expanded"), "true");
  assert.match(page.textContent, /proj:lumen/);

  // 3) Card de triagem do GitHub abre link validado via open_url e não possui menu de mover.
  const ghBtn = page
    .find("button")
    .find(
      (b) =>
        b.getAttribute("data-focus-key") ===
        "kb-tech-github-pr:playertwo1/lumen#77",
    );
  assert.ok(ghBtn);
  assert.equal(
    page
      .find("select")
      .find(
        (s) =>
          s.getAttribute("data-focus-key") ===
          "kb-tech-move-pr:playertwo1/lumen#77",
      ),
    undefined,
  );
  ghBtn.fire("click");
  await flush();
  assert.ok(
    calls.some(
      (c) =>
        c.cmd === "open_url" &&
        c.args.url === "https://github.com/playertwo1/lumen/pull/77",
    ),
  );

  // 4) Mover tarefa para executando (efêmero), depois concluído, depois reabrir e adiar.
  const moveTask = async (to) => {
    const sel = page
      .find("select")
      .find((s) => s.getAttribute("data-focus-key") === "kb-tech-move-t-sync");
    assert.ok(sel);
    sel.value = to;
    sel.fire("change");
    await flush();
    await flush();
  };

  await moveTask("executando");
  assert.equal(
    page
      .find("div")
      .find((d) => d.getAttribute("data-origin-id") === "t-sync")
      .getAttribute("data-tech-column"),
    "executando",
  );

  await moveTask("concluido");
  assert.ok(
    calls.some(
      (c) =>
        c.cmd === "tasks_toggle_done" &&
        c.args.id === "t-sync" &&
        c.args.done === true,
    ),
  );
  assert.equal(
    page
      .find("div")
      .find((d) => d.getAttribute("data-origin-id") === "t-sync")
      .getAttribute("data-tech-column"),
    "concluido",
  );

  // Reabrir via botão Reabrir sincroniza tasks_toggle_done(false).
  const reopenTaskBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-tech-reopen-t-sync");
  assert.ok(reopenTaskBtn);
  reopenTaskBtn.fire("click");
  await flush();
  await flush();
  assert.ok(
    calls.some(
      (c) =>
        c.cmd === "tasks_toggle_done" &&
        c.args.id === "t-sync" &&
        c.args.done === false,
    ),
  );

  // Adiar sincroniza tasks_snooze e move para adiado.
  await moveTask("adiado");
  assert.ok(
    calls.some((c) => c.cmd === "tasks_snooze" && c.args.id === "t-sync"),
  );
  assert.equal(
    page
      .find("div")
      .find((d) => d.getAttribute("data-origin-id") === "t-sync")
      .getAttribute("data-tech-column"),
    "adiado",
  );

  // Mover de adiado para pronto limpa snooze via tasks_update(clear_snooze: true).
  await moveTask("pronto");
  assert.ok(
    calls.some(
      (c) =>
        c.cmd === "tasks_update" &&
        c.args.input.id === "t-sync" &&
        c.args.input.clear_snooze === true,
    ),
  );

  // Zero escritas em localStorage para lumen.kanban.tecnico!
  assert.equal(
    storageWrites.filter((w) => w.k === "lumen.kanban.tecnico").length,
    0,
  );
  assert.equal(localStorage.getItem("lumen.kanban.tecnico"), null);
});

const makeOrbitCard = (over = {}) => ({
  id: "orbit-101",
  orbitId: 101,
  column: "precisa",
  title: "Enviar proposta revisada",
  clientId: "cli-1",
  clientName: "Cliente Sintetico Alfa",
  dueOn: "2026-12-28",
  dueTime: "14:00",
  priority: "alta",
  overdue: false,
  daysOverdue: 0,
  done: false,
  canComplete: true,
  moveToken: "tok-orbit-101",
  ...over,
});

test("projeção técnica inclui cartões do Orbit com ID canônico, humanOnly e busca por cliente/prazo", () => {
  const orbitCards = [
    makeOrbitCard({
      id: "orbit-101",
      orbitId: 101,
      column: "precisa",
      title: "Revisar contrato",
      clientName: "Empresa Aurora",
      dueOn: "2026-12-28",
    }),
    makeOrbitCard({
      id: "orbit-202",
      orbitId: 202,
      column: "nao",
      title: "Pendencia adiada",
      clientName: "Oficina Boreal",
      dueOn: "2027-01-15",
    }),
    makeOrbitCard({
      id: "orbit-303",
      orbitId: 303,
      column: "feito",
      done: true,
      title: "Entrega concluida",
      clientName: "Studio Cobre",
      dueOn: "2026-12-20",
    }),
  ];
  const snapshotBefore = JSON.stringify(orbitCards);

  const projected = kanban.projectTechnicalBoard({
    cards: [],
    orbitCards,
    todos: [],
    todayIso: "2026-12-24",
  });

  // Objetos originais do Orbit não são mutados.
  assert.equal(JSON.stringify(orbitCards), snapshotBefore);
  assert.deepEqual(
    projected.map((p) => p.id),
    ["orbit-101", "orbit-202", "orbit-303"],
  );

  const byId = new Map(projected.map((p) => [p.id, p]));
  assert.equal(byId.get("orbit-101").source, "orbit");
  assert.equal(byId.get("orbit-101").project, "Orbit");
  assert.equal(byId.get("orbit-101").techColumn, "pronto");
  assert.equal(byId.get("orbit-101").humanOnly, true);
  assert.equal(byId.get("orbit-101").executionBlocked, true);

  assert.equal(byId.get("orbit-202").techColumn, "adiado");
  assert.equal(byId.get("orbit-202").deferred, true);
  assert.equal(byId.get("orbit-202").humanOnly, true);
  assert.equal(byId.get("orbit-202").executionBlocked, true);
  assert.equal(byId.get("orbit-202").canReopen, false);
  assert.deepEqual(kanban.techMoveTargets(byId.get("orbit-202")), []);
  assert.equal(
    kanban.canMoveTechItem(byId.get("orbit-202"), "pronto", 0, 3).ok,
    false,
  );

  assert.equal(byId.get("orbit-303").techColumn, "concluido");
  assert.equal(byId.get("orbit-303").canReopen, false);
  assert.deepEqual(kanban.techMoveTargets(byId.get("orbit-303")), []);
  assert.equal(
    kanban.canMoveTechItem(byId.get("orbit-303"), "pronto", 0, 3).ok,
    false,
  );

  // Busca por clientName e por dueOn encontra o cartão do Orbit correspondente.
  const byClient = kanban.projectTechnicalBoard({
    cards: [],
    orbitCards,
    todos: [],
    todayIso: "2026-12-24",
    sourceFilter: "orbit",
    searchQuery: "Empresa Aurora",
  });
  assert.deepEqual(
    byClient.map((p) => p.id),
    ["orbit-101"],
  );

  const byDue = kanban.projectTechnicalBoard({
    cards: [],
    orbitCards,
    todos: [],
    todayIso: "2026-12-24",
    searchQuery: "2027-01-15",
  });
  assert.deepEqual(
    byDue.map((p) => p.id),
    ["orbit-202"],
  );
});

test("buildTechnicalBoardSnapshot calcula WIP global antes dos filtros de origem, busca e projeto", () => {
  const cards = [
    makeCard({
      id: "s-1",
      kind: "sessao",
      column: "afazer",
      title: "Codex · lumen",
    }),
    makeCard({
      id: "s-2",
      kind: "sessao",
      column: "afazer",
      title: "Claude · lumen",
    }),
    makeCard({
      id: "s-3",
      kind: "sessao",
      column: "afazer",
      title: "Codex · adbm",
    }),
    makeCard({
      id: "s-4",
      kind: "sessao",
      column: "afazer",
      title: "Claude · adbm",
    }),
  ];
  const todos = [
    makeTodo({
      id: "t-pronto",
      text: "Tarefa pronta isolada",
      tags: ["proj:lumen"],
      due_date: "2026-12-24",
    }),
  ];
  const orbitCards = [
    makeOrbitCard({
      id: "orbit-9",
      orbitId: 9,
      title: "Pendencia cliente",
      clientName: "Cliente Delta",
    }),
  ];

  // Sem filtro: hasActiveFilter=false e globalExecutingCount=4 (excede limite 3).
  const unfiltered = kanban.buildTechnicalBoardSnapshot({
    cards,
    orbitCards,
    todos,
    todayIso: "2026-12-24",
    wipLimit: 3,
  });
  assert.equal(unfiltered.hasActiveFilter, false);
  assert.equal(unfiltered.globalExecutingCount, 4);
  assert.equal(unfiltered.globalWip.exceeded, true);
  assert.equal(unfiltered.groups.executando.length, 4);

  // Filtro de origem "tarefas": 0 executando visíveis, mas WIP global segue 4/3.
  const bySource = kanban.buildTechnicalBoardSnapshot({
    cards,
    orbitCards,
    todos,
    todayIso: "2026-12-24",
    sourceFilter: "tarefas",
    wipLimit: 3,
  });
  assert.equal(bySource.hasActiveFilter, true);
  assert.equal(bySource.groups.executando.length, 0);
  assert.equal(bySource.globalExecutingCount, 4);
  assert.equal(bySource.globalWip.exceeded, true);

  // Filtro de busca que oculta todos os itens em executando: WIP global segue 4/3.
  const bySearch = kanban.buildTechnicalBoardSnapshot({
    cards,
    orbitCards,
    todos,
    todayIso: "2026-12-24",
    searchQuery: "Tarefa pronta isolada",
    wipLimit: 3,
  });
  assert.equal(bySearch.hasActiveFilter, true);
  assert.equal(bySearch.groups.executando.length, 0);
  assert.equal(bySearch.globalExecutingCount, 4);

  // Filtro de projeto "lumen": 2 executando visíveis, WIP global segue 4/3.
  const byProject = kanban.buildTechnicalBoardSnapshot({
    cards,
    orbitCards,
    todos,
    todayIso: "2026-12-24",
    projectFilter: "lumen",
    wipLimit: 3,
  });
  assert.equal(byProject.hasActiveFilter, true);
  assert.equal(byProject.groups.executando.length, 2);
  assert.equal(byProject.globalExecutingCount, 4);
  assert.equal(byProject.globalWip.exceeded, true);
});

const installMemoryStorage = (t) => {
  const store = new Map();
  const prev = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      store.set(String(k), String(v));
    },
    removeItem: (k) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
  };
  t.after(() => {
    if (prev === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prev;
  });
  return store;
};

test.skip("Hub Técnico renderiza Orbit no filtro Orbit, busca por cliente/prazo e não grava overrides humanOnly", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const store = installMemoryStorage(t);

  const sentWrites = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        cards: [
          makeCard({
            id: "s-lumen",
            kind: "sessao",
            column: "afazer",
            title: "Codex · lumen",
          }),
        ],
      };
    }
    if (cmd === "orbit_board") {
      return {
        state: "ok",
        cards: [
          makeOrbitCard({
            id: "orbit-41",
            orbitId: 41,
            column: "precisa",
            title: "Fechar escopo mensal",
            clientName: "Alfa Servicos",
            dueOn: "2026-12-29",
          }),
          makeOrbitCard({
            id: "orbit-42",
            orbitId: 42,
            column: "afazer",
            title: "Conferir relatorio",
            clientName: "Beta Industria",
            dueOn: "2027-01-05",
          }),
        ],
        createToken: "tok-create",
        root: "C:\\sintetico\\orbit",
      };
    }
    if (cmd === "tasks_state") {
      return {
        items: [],
        shortcuts: null,
        windows_notifications_available: false,
        voice_ready: false,
        recording: false,
        quarantined_file: null,
      };
    }
    sentWrites.push({ cmd, args });
    return undefined;
  };

  const page = root();
  await kanbanPage(page, makeCtx());
  await flush();

  // Alterna para Técnico.
  const techBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico");
  techBtn.fire("click");
  await flush();

  // Seleciona a pílula de filtro Orbit.
  const orbitPill = page
    .find("button")
    .find((b) => b.getAttribute("data-filter") === "orbit");
  assert.ok(orbitPill);
  orbitPill.fire("click");
  await flush();

  const orbitDomCards = page
    .find("div")
    .filter((d) => d.getAttribute("data-tech-card") === "true");
  assert.deepEqual(
    orbitDomCards.map((d) => d.getAttribute("data-origin-id")),
    ["orbit-42", "orbit-41"],
  );
  for (const cardEl of orbitDomCards) {
    assert.equal(cardEl.getAttribute("data-execution-blocked"), "true");
    assert.match(cardEl.textContent, /Orbit/);
  }

  // Busca por clientName retorna apenas o cartão correspondente.
  const searchInput = page
    .find("input")
    .find((i) => i.getAttribute("type") === "search");
  assert.ok(searchInput);
  searchInput.value = "Alfa Servicos";
  searchInput.fire("input");
  await flush();
  assert.deepEqual(
    page
      .find("div")
      .filter((d) => d.getAttribute("data-tech-card") === "true")
      .map((d) => d.getAttribute("data-origin-id")),
    ["orbit-41"],
  );

  // Busca por dueOn retorna apenas o cartão correspondente.
  searchInput.value = "2027-01-05";
  searchInput.fire("input");
  await flush();
  assert.deepEqual(
    page
      .find("div")
      .filter((d) => d.getAttribute("data-tech-card") === "true")
      .map((d) => d.getAttribute("data-origin-id")),
    ["orbit-42"],
  );

  // Mover cartão do Orbit para backlog não grava override em disco nem chama comandos de escrita.
  const moveOrbitSelect = page
    .find("select")
    .find((s) => s.getAttribute("data-focus-key") === "kb-tech-move-orbit-42");
  assert.ok(moveOrbitSelect);
  moveOrbitSelect.value = "pronto";
  moveOrbitSelect.fire("change");
  await flush();
  assert.equal(store.get("lumen.kanban.techColumns"), undefined);
  for (const [, value] of store) {
    assert.ok(!value.includes("orbit-42"));
  }
  assert.deepEqual(
    sentWrites.filter((c) =>
      /move|approve|update|toggle|send|exec|delete|complete|create/i.test(
        c.cmd,
      ),
    ),
    [],
  );
});

test("Hub Técnico bloqueia WIP global sob filtro de origem/busca e mostra contagem filtrada no cabeçalho Executando", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  installMemoryStorage(t);

  const makeExecBoard = (execCards) => async (cmd) => {
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        cards: execCards,
      };
    }
    if (cmd === "tasks_state") {
      return {
        items: [
          makeTodo({
            id: "t-ready",
            text: "Tarefa pronta unica",
            tags: ["proj:lumen"],
            due_date: "2026-12-24",
          }),
        ],
        shortcuts: null,
        windows_notifications_available: false,
        voice_ready: false,
        recording: false,
        quarantined_file: null,
      };
    }
    return undefined;
  };

  // Caso 1: 3 itens em executando (limite padrão WIP = 3).
  internals.invoke = makeExecBoard([
    makeCard({
      id: "s-1",
      kind: "sessao",
      column: "afazer",
      title: "Codex · lumen",
    }),
    makeCard({
      id: "s-2",
      kind: "sessao",
      column: "afazer",
      title: "Claude · adbm",
    }),
    makeCard({
      id: "s-3",
      kind: "sessao",
      column: "afazer",
      title: "Codex · adbm",
    }),
  ]);

  const page = root();
  await kanbanPage(page, makeCtx());
  await flush();

  const techBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico");
  techBtn.fire("click");
  await flush();

  // Sem filtro: cabeçalho Executando exibe 3/3 sem tooltip de filtro.
  const findExecBadge = (container) => {
    const execSection = container
      .find("section")
      .find((s) => s.getAttribute("data-tech-column") === "executando");
    assert.ok(execSection);
    return execSection
      .find("span")
      .find((sp) => sp.className.includes("kb-count"));
  };
  const unfilteredBadge = findExecBadge(page);
  assert.equal(unfilteredBadge.textContent, "3/3");
  assert.equal(unfilteredBadge.getAttribute("title"), null);

  // Filtra por origem "tarefas" (oculta os 3 cartões executando) e tenta mover t-ready para executando.
  const tasksPill = page
    .find("button")
    .find((b) => b.getAttribute("data-filter") === "tarefas");
  tasksPill.fire("click");
  await flush();

  const filteredBySourceBadge = findExecBadge(page);
  assert.equal(
    filteredBySourceBadge.querySelector('[aria-hidden="true"]')?.textContent,
    "0 (3/3)",
  );
  assert.ok(filteredBySourceBadge.getAttribute("title"));
  assert.equal(filteredBySourceBadge.getAttribute("aria-label"), null);
  assert.equal(
    filteredBySourceBadge.querySelector(".sr-only")?.textContent,
    filteredBySourceBadge.getAttribute("title"),
  );

  const moveReadySelect = page
    .find("select")
    .find((s) => s.getAttribute("data-focus-key") === "kb-tech-move-t-ready");
  assert.ok(moveReadySelect);
  moveReadySelect.value = "executando";
  moveReadySelect.fire("change");
  await flush();
  assert.match(page.textContent, /Limite WIP atingido \(3\)/);
  assert.equal(
    page
      .find("div")
      .find((d) => d.getAttribute("data-origin-id") === "t-ready")
      .getAttribute("data-tech-column"),
    "pronto",
  );

  // Volta origem para "all", aplica busca que oculta executando e tenta mover novamente.
  const allPill = page
    .find("button")
    .find((b) => b.getAttribute("data-filter") === "all");
  allPill.fire("click");
  await flush();
  const searchInput = page
    .find("input")
    .find((i) => i.getAttribute("type") === "search");
  assert.ok(searchInput);
  searchInput.value = "Tarefa pronta unica";
  searchInput.fire("input");
  await flush();

  const filteredBySearchBadge = findExecBadge(page);
  assert.equal(
    filteredBySearchBadge.querySelector('[aria-hidden="true"]')?.textContent,
    "0 (3/3)",
  );

  const moveReadyAgain = page
    .find("select")
    .find((s) => s.getAttribute("data-focus-key") === "kb-tech-move-t-ready");
  moveReadyAgain.value = "executando";
  moveReadyAgain.fire("change");
  await flush();
  assert.match(page.textContent, /Limite WIP atingido \(3\)/);
  assert.equal(
    page
      .find("div")
      .find((d) => d.getAttribute("data-origin-id") === "t-ready")
      .getAttribute("data-tech-column"),
    "pronto",
  );

  // Caso 2: 4 itens em executando (1 no projeto lumen, 3 no projeto adbm) com limite WIP = 3.
  localStorage.clear();
  internals.invoke = makeExecBoard([
    makeCard({
      id: "s-1",
      kind: "sessao",
      column: "afazer",
      title: "Codex · lumen",
    }),
    makeCard({
      id: "s-2",
      kind: "sessao",
      column: "afazer",
      title: "Claude · adbm",
    }),
    makeCard({
      id: "s-3",
      kind: "sessao",
      column: "afazer",
      title: "Codex · adbm",
    }),
    makeCard({
      id: "s-4",
      kind: "sessao",
      column: "afazer",
      title: "Claude · adbm",
    }),
  ]);

  const page2 = root();
  await kanbanPage(page2, makeCtx());
  await flush();
  const techBtn2 = page2
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico");
  techBtn2.fire("click");
  await flush();

  // Sem filtro: 4/3 com is-exceeded e sem tooltip de filtro.
  const exceededUnfiltered = findExecBadge(page2);
  assert.equal(exceededUnfiltered.textContent, "4/3");
  assert.ok(exceededUnfiltered.className.includes("is-exceeded"));
  assert.equal(exceededUnfiltered.getAttribute("title"), null);

  // Filtra pelo projeto "lumen": 1 visível em Executando, exibe "1 (4/3)" com is-exceeded e explicação acessível.
  const projectSelect = page2
    .find("select")
    .find((s) => s.getAttribute("data-focus-key") === "kb-tech-project");
  assert.ok(projectSelect);
  projectSelect.value = "lumen";
  projectSelect.fire("change");
  await flush();

  const exceededFiltered = findExecBadge(page2);
  assert.equal(
    exceededFiltered.querySelector('[aria-hidden="true"]')?.textContent,
    "1 (4/3)",
  );
  assert.ok(exceededFiltered.className.includes("is-exceeded"));
  assert.match(exceededFiltered.getAttribute("title") ?? "", /4\/3/);
  assert.equal(exceededFiltered.getAttribute("aria-label"), null);
  assert.match(
    exceededFiltered.querySelector(".sr-only")?.textContent ?? "",
    /global/i,
  );
});

test("applyTechMove preserva override em falha de conclusão e recarrega tarefas se toggleDone(false) passar mas snooze falhar", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  installMemoryStorage(t);

  let todoState = [
    makeTodo({
      id: "t-exec",
      text: "Tarefa em execucao",
      tags: ["proj:lumen"],
      due_date: "2026-12-24",
    }),
    makeTodo({
      id: "t-done",
      text: "Tarefa ja concluida",
      tags: ["proj:lumen"],
      done: true,
      due_date: "2026-12-24",
    }),
  ];
  const cardState = [
    makeCard({
      id: "s-exec",
      kind: "sessao",
      column: "afazer",
      title: "Codex · lumen",
    }),
  ];
  let tasksStateReads = 0;

  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board") {
      return { available: true, brain: "ok", cards: cardState };
    }
    if (cmd === "kanban_move") {
      throw new Error("falha no quadro pessoal");
    }
    if (cmd === "tasks_state") {
      tasksStateReads += 1;
      return {
        items: todoState.map((item) => ({ ...item })),
        shortcuts: null,
        windows_notifications_available: false,
        voice_ready: false,
        recording: false,
        quarantined_file: null,
      };
    }
    if (cmd === "tasks_toggle_done") {
      if (args.id === "t-exec" && args.done === true) {
        throw new Error("falha ao concluir tarefa");
      }
      todoState = todoState.map((item) =>
        item.id === args.id ? { ...item, done: Boolean(args.done) } : item,
      );
      return {
        item: todoState.find((i) => i.id === args.id),
        next_occurrence: null,
      };
    }
    if (cmd === "tasks_snooze") {
      throw new Error("falha ao adiar");
    }
    return undefined;
  };

  const page = root();
  await kanbanPage(page, makeCtx());
  await flush();
  page
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico")
    .fire("click");
  await flush();

  // Move tarefa para executando (override em memória).
  const selTask = page
    .find("select")
    .find((s) => s.getAttribute("data-focus-key") === "kb-tech-move-t-exec");
  selTask.value = "executando";
  selTask.fire("change");
  await flush();
  const findTechCard = (id) =>
    page
      .find("div")
      .find(
        (d) =>
          d.getAttribute("data-tech-card") === "true" &&
          d.getAttribute("data-origin-id") === id,
      );
  assert.equal(
    findTechCard("t-exec").getAttribute("data-tech-column"),
    "executando",
  );
  assert.equal(
    findTechCard("s-exec").getAttribute("data-tech-column"),
    "executando",
  );

  // Falha em TasksBridge.toggleDone(true): override em executando é mantido.
  const selTaskDone = page
    .find("select")
    .find((s) => s.getAttribute("data-focus-key") === "kb-tech-move-t-exec");
  selTaskDone.value = "concluido";
  selTaskDone.fire("change");
  await flush();
  assert.equal(
    findTechCard("t-exec").getAttribute("data-tech-column"),
    "executando",
  );

  // Falha em KanbanBridge.move: override em executando é mantido.
  const selCardDone = page
    .find("select")
    .find((s) => s.getAttribute("data-focus-key") === "kb-tech-move-s-exec");
  selCardDone.value = "concluido";
  selCardDone.fire("change");
  await flush();
  assert.equal(
    findTechCard("s-exec").getAttribute("data-tech-column"),
    "executando",
  );

  // Tarefa concluída -> adiar: toggleDone(false) salva e snooze falha -> recarrega tasks_state.
  const readsBefore = tasksStateReads;
  const selDoneDefer = page
    .find("select")
    .find((s) => s.getAttribute("data-focus-key") === "kb-tech-move-t-done");
  selDoneDefer.value = "adiado";
  selDoneDefer.fire("change");
  await flush();
  assert.ok(tasksStateReads > readsBefore, "deve recarregar tasks_state");
  assert.equal(todoState.find((t) => t.id === "t-done").done, false);
  assert.equal(
    findTechCard("t-done").getAttribute("data-tech-column"),
    "pronto",
  );
});

test.skip("Hub Técnico não oferece Reabrir nem seletor de mover para Orbit concluído/adiado e recusa atalho", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  installMemoryStorage(t);

  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      return { available: true, brain: "ok", cards: [] };
    }
    if (cmd === "orbit_board") {
      return {
        state: "ok",
        cards: [
          makeOrbitCard({
            id: "orbit-done",
            orbitId: 10,
            column: "feito",
            done: true,
            title: "Orbit concluido",
          }),
          makeOrbitCard({
            id: "orbit-defer",
            orbitId: 11,
            column: "nao",
            done: false,
            title: "Orbit adiado",
          }),
        ],
        createToken: "tok",
        root: "C:\\sintetico\\orbit",
      };
    }
    if (cmd === "tasks_state") {
      return {
        items: [],
        shortcuts: null,
        windows_notifications_available: false,
        voice_ready: false,
        recording: false,
        quarantined_file: null,
      };
    }
    return undefined;
  };

  const page = root();
  await kanbanPage(page, makeCtx());
  await flush();
  page
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico")
    .fire("click");
  await flush();

  for (const id of ["orbit-done", "orbit-defer"]) {
    assert.equal(
      page
        .find("button")
        .find(
          (b) => b.getAttribute("data-focus-key") === `kb-tech-reopen-${id}`,
        ),
      undefined,
    );
    assert.equal(
      page
        .find("select")
        .find((s) => s.getAttribute("data-focus-key") === `kb-tech-move-${id}`),
      undefined,
    );
  }

  // Tentar mover por atalho ("1" = backlog) recusa sem anunciar sucesso.
  const deferCard = page
    .find("div")
    .find((d) => d.getAttribute("data-origin-id") === "orbit-defer");
  assert.ok(deferCard);
  deferCard.fire("focus");
  page.fire("keydown", { key: "1", target: deferCard });
  await flush();
  assert.match(
    page.textContent,
    /Itens do Orbit já concluídos ou adiados não podem ser movidos aqui\./,
  );
  assert.doesNotMatch(page.textContent, /movido para Backlog/i);
  assert.equal(deferCard.getAttribute("data-tech-column"), "adiado");
});

test("applyTechMove com registro técnico avisa dessincronia e recarrega as duas lojas se quadro pessoal falhar", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  installMemoryStorage(t);

  let mcReads = 0;
  let tasksReads = 0;
  let boardReads = 0;
  let mcTaskState = "pronto";
  let mcCardState = "pronto";

  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      boardReads += 1;
      return {
        available: true,
        brain: "ok",
        cards: [
          makeCard({
            id: "c-mc",
            kind: "sessao",
            column: "precisa",
            title: "Codex · lumen",
          }),
        ],
      };
    }
    if (cmd === "tasks_state") {
      tasksReads += 1;
      return {
        items: [
          makeTodo({
            id: "t-mc",
            text: "Tarefa com MC",
            tags: ["proj:lumen"],
            due_date: "2026-12-24",
          }),
        ],
        shortcuts: null,
        windows_notifications_available: false,
        voice_ready: false,
        recording: false,
        quarantined_file: null,
      };
    }
    if (cmd === "mc_quadro_ler") {
      mcReads += 1;
      return {
        schema_version: 1,
        updated_at: 1000,
        corrompido: false,
        pausa_global: false,
        projetos: [],
        tarefas: [
          {
            task_id: "t-mc",
            project_repo: "playertwo1/lumen",
            tipo: "feature",
            estado: mcTaskState,
            human_only: false,
            objective: "Teste MC tarefa",
            scope_in: [],
            scope_out: [],
            versao_criterio: 1,
            criterios_aceite: [],
            dependencias: [],
            version: 1,
            created_at: 1000,
            updated_at: 1000,
          },
          {
            task_id: "c-mc",
            project_repo: "playertwo1/lumen",
            tipo: "feature",
            estado: mcCardState,
            human_only: false,
            objective: "Teste MC cartao",
            scope_in: [],
            scope_out: [],
            versao_criterio: 1,
            criterios_aceite: [],
            dependencias: [],
            version: 1,
            created_at: 1000,
            updated_at: 1000,
          },
        ],
        bloqueios: {},
        gates: {
          "t-mc": { pode_concluir: true, pendencias: [], nao_bloqueantes: [] },
          "c-mc": { pode_concluir: true, pendencias: [], nao_bloqueantes: [] },
        },
      };
    }
    if (cmd === "mc_delegar_listar") return [];
    if (cmd === "mc_quadro_concluir") {
      return { ok: true };
    }
    if (cmd === "tasks_toggle_done") {
      mcTaskState = "concluido";
      throw new Error("banco de tarefas indisponivel");
    }
    if (cmd === "kanban_move") {
      mcCardState = "concluido";
      throw new Error("erro no quadro");
    }
    return undefined;
  };

  const page = root();
  await kanbanPage(page, makeCtx());
  await flush();
  page
    .find("button")
    .find((b) => b.getAttribute("data-view-mode") === "tecnico")
    .fire("click");
  await flush();

  const mcBeforeTask = mcReads;
  const tasksBefore = tasksReads;
  const selTask = page
    .find("select")
    .find((s) => s.getAttribute("data-focus-key") === "kb-tech-move-t-mc");
  selTask.value = "concluido";
  selTask.fire("change");
  await flush();
  assert.match(
    page.textContent,
    /O registro técnico foi salvo, mas o quadro pessoal não pôde ser atualizado/,
  );
  assert.ok(mcReads >= mcBeforeTask + 2, "recarrega MC após falha em tarefa");
  assert.ok(tasksReads > tasksBefore, "recarrega tarefas após falha");

  const mcBeforeCard = mcReads;
  const boardBefore = boardReads;
  const selCard = page
    .find("select")
    .find((s) => s.getAttribute("data-focus-key") === "kb-tech-move-c-mc");
  selCard.value = "concluido";
  selCard.fire("change");
  await flush();
  assert.match(
    page.textContent,
    /O registro técnico foi salvo, mas o quadro pessoal não pôde ser atualizado/,
  );
  assert.ok(mcReads >= mcBeforeCard + 2, "recarrega MC após falha em cartão");
  assert.ok(boardReads > boardBefore, "recarrega quadro após falha");
});

test("buildTechnicalBoardSnapshot ignora acentos na busca de itens do GitHub", () => {
  const snapshot = kanban.buildTechnicalBoardSnapshot({
    cards: [],
    todos: [],
    todayIso: "2026-12-24",
    wipLimit: 3,
    sourceFilter: "github",
    searchQuery: "revisao",
    githubPulse: {
      login: "dev-sintetico",
      fetchedAt: 1_700_000_000_000,
      myPRs: [],
      toReview: [
        {
          id: "playertwo1/lumen#88",
          title: "Revisão técnica do módulo",
          url: "https://github.com/playertwo1/lumen/pull/88",
          repo: "playertwo1/lumen",
          number: 88,
          isDraft: false,
          ci: "success",
          review: "pending",
          headSha: "abc1234",
        },
      ],
      mainCI: [],
    },
  });
  assert.deepEqual(
    snapshot.items.map((item) => item.id),
    ["pr:playertwo1/lumen#88"],
  );
});
