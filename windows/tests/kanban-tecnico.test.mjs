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
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        cards: [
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
        ],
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

  // Reabrir s-feita leva para pronto.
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

  // Reverter projeção limpa overrides e restaura o quadro pessoal original.
  const revertBtn = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "kb-tech-revert");
  assert.ok(revertBtn);
  revertBtn.fire("click");
  await flush();
  assert.match(
    page.textContent,
    /Projeção revertida\. Cartões e ordem originais preservados\./,
  );
  const donePersonalCol = page
    .find("section")
    .find((s) => s.getAttribute("data-column") === "feito");
  assert.match(donePersonalCol.textContent, /Claude · lumen/);

  // Nenhum comando de escrita/execução foi disparado no Rust.
  assert.deepEqual(
    sentWrites.filter((c) =>
      /move|approve|update|toggle|send|exec|delete/i.test(c.cmd),
    ),
    [],
  );
});
