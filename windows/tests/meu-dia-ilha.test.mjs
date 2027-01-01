// O "Meu dia" da ilha: mensagens não lidas, agenda e tarefas, sem agentes (core/meu-dia-ilha.ts e views/meu-dia.ts).

import test from "node:test";
import assert from "node:assert/strict";
import { ehAgente, meuDiaIlha } from "../src/core/meu-dia-ilha.ts";
import { installFakeDom } from "./fakedom.mjs";

const at = (h, m) => new Date(2026, 11, 15, h, m, 0, 0).getTime();
const NOW = at(10, 0);
const HOJE = "2026-12-15";

const task = (text, due_date, extra = {}) => ({
  id: text,
  text,
  due_date,
  due: due_date ?? "",
  done: false,
  deleted_at: null,
  priority: "normal",
  ...extra,
});

const evento = (title, h, m) => ({
  id: title,
  source: "google",
  title,
  startMs: at(h, m),
  endMs: at(h, m) + 30 * 60_000,
  allDay: false,
  tz: null,
});

const vazio = {
  now: NOW,
  todayIso: HOJE,
  whatsapp: { unread: 0, latest: null },
  email: { unread: 0, latest: null },
  agenda: { state: "ligada", events: [] },
  tasks: { state: "pronto", items: [] },
};

test("agents are not part of Meu dia: their tabs are, the day's tabs are not", () => {
  assert.equal(
    ehAgente({
      id: "agent_claude-desktop",
      source: "agent",
      isIntegration: false,
    }),
    true,
  );
  assert.equal(
    ehAgente({ id: "agent_gemini", source: "agent", isIntegration: false }),
    true,
  );
  assert.equal(
    ehAgente({ id: "x_outra_sessao", source: "agent", isIntegration: false }),
    true,
  );
  assert.equal(
    ehAgente({
      id: "integration_whatsapp",
      source: "integration",
      isIntegration: true,
    }),
    false,
  );
  assert.equal(
    ehAgente({
      id: "integration_calcom",
      source: "integration",
      isIntegration: true,
    }),
    false,
  );
});

test("the model is messages, agenda and tasks only, with no agent in it", () => {
  const m = meuDiaIlha({
    ...vazio,
    whatsapp: { unread: 2, latest: { quem: "Ana", texto: "oi, tudo bem?" } },
    email: {
      unread: 1,
      latest: { quem: "Bruno", texto: "Fatura de dezembro" },
    },
    agenda: { state: "ligada", events: [evento("Reunião", 14, 0)] },
    tasks: {
      state: "pronto",
      items: [task("Pagar boleto", "2026-12-14"), task("Ligar para Ana", HOJE)],
    },
  });
  assert.deepEqual(Object.keys(m), ["mensagens", "agenda", "tarefas"]);
  assert.equal(m.mensagens.total, 3);
  assert.equal(m.mensagens.whatsapp, 2);
  assert.equal(m.mensagens.email, 1);
  assert.deepEqual(m.mensagens.detalhe, {
    quem: "Ana",
    texto: "oi, tudo bem?",
  });
  assert.equal(m.agenda.total, 1);
  assert.equal(m.agenda.proximo?.title, "Reunião");
  assert.equal(m.tarefas.state, "pronto");
  assert.equal(m.tarefas.atrasadas, 1);
  assert.equal(m.tarefas.hoje, 1);
  assert.equal(m.tarefas.detalhe, "Pagar boleto", "the overdue task leads");
  assert.equal(m.tarefas.erro, null);
});

test("the message detail falls to e-mail when WhatsApp has nothing unread", () => {
  const m = meuDiaIlha({
    ...vazio,
    whatsapp: { unread: 0, latest: { quem: "Ana", texto: "velha" } },
    email: { unread: 1, latest: { quem: "Bruno", texto: "Fatura" } },
  });
  assert.equal(m.mensagens.total, 1);
  assert.deepEqual(m.mensagens.detalhe, { quem: "Bruno", texto: "Fatura" });
});

test("explicit task states: loading, ready empty, and error", () => {
  const loading = meuDiaIlha({
    ...vazio,
    tasks: { state: "lendo", items: [task("Ignorada", HOJE)] },
    agenda: { state: "lendo", events: [] },
  });
  assert.deepEqual(loading.mensagens, {
    total: 0,
    whatsapp: 0,
    email: 0,
    detalhe: null,
  });
  assert.deepEqual(loading.tarefas, {
    state: "lendo",
    atrasadas: 0,
    hoje: 0,
    detalhe: null,
    erro: null,
  });
  assert.equal(loading.agenda.total, 0);
  assert.equal(loading.agenda.proximo, null);
  assert.equal(loading.agenda.state, "lendo");

  const emptyReady = meuDiaIlha({
    ...vazio,
    tasks: { state: "pronto", items: [] },
  });
  assert.deepEqual(emptyReady.tarefas, {
    state: "pronto",
    atrasadas: 0,
    hoje: 0,
    detalhe: null,
    erro: null,
  });

  const erro = meuDiaIlha({
    ...vazio,
    tasks: {
      state: "erro",
      items: [task("Ignorada", HOJE)],
      erro: "  banco bloqueado  ",
    },
  });
  assert.deepEqual(erro.tarefas, {
    state: "erro",
    atrasadas: 0,
    hoje: 0,
    detalhe: null,
    erro: "banco bloqueado",
  });
});

test("a calendar that is not connected is said so, and only today's events count", () => {
  const off = meuDiaIlha({
    ...vazio,
    agenda: { state: "desligada", events: [] },
  });
  assert.equal(off.agenda.state, "desligada");
  const hoje = meuDiaIlha({
    ...vazio,
    agenda: {
      state: "ligada",
      events: [
        {
          ...evento("Amanhã cedo", 8, 0),
          startMs: new Date(2026, 11, 16, 8, 0).getTime(),
        },
        evento("Almoço", 12, 30),
      ],
    },
  });
  assert.equal(hoje.agenda.total, 1, "tomorrow's event is not today's");
  assert.equal(hoje.agenda.proximo?.title, "Almoço");
});

test("a negative or fractional unread count is read as zero or whole", () => {
  const m = meuDiaIlha({
    ...vazio,
    whatsapp: { unread: -3, latest: { quem: "Ana", texto: "x" } },
    email: { unread: 2.9, latest: { quem: "Bruno", texto: "y" } },
  });
  assert.equal(m.mensagens.whatsapp, 0);
  assert.equal(m.mensagens.email, 2);
  assert.deepEqual(m.mensagens.detalhe, { quem: "Bruno", texto: "y" });
});

// ── View tests: clickable rows, routing, loading/error/retry, and stale async guard ──

function walk(el, pred, out = []) {
  if (pred(el)) out.push(el);
  for (const child of el.children ?? []) walk(child, pred, out);
  return out;
}

function flush() {
  return new Promise((r) => setTimeout(r, 0));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("buildMeuDia: loading, error with sibling retry, ready routing, and stale response guard", async () => {
  installFakeDom();
  let invokeHandler = async () => ({ items: [] });
  globalThis.window.__TAURI_INTERNALS__ = {
    invoke: (cmd, args) => invokeHandler(cmd, args),
  };

  const { setLanguage } = await import("../src/i18n/i18n.ts");
  setLanguage("en");
  const { State } = await import("../src/core/state.ts");
  const { IlhaInfo } = await import("../src/core/ilha-info.ts");
  const { WhatsApp } = await import("../src/core/whatsapp.ts");
  const { MAIL_ID } = await import("../src/core/mail.ts");
  const { todayIsoLocal } = await import("../src/core/tasks.ts");
  const { buildMeuDia } = await import("../src/views/meu-dia.ts");

  const calls = [];
  const actions = {
    openPainelAt: (area) => calls.push(["openPainelAt", area]),
    setView: (v) => calls.push(["setView", v]),
    openSettingsWindow: (page) => calls.push(["openSettingsWindow", page]),
    blip: () => calls.push(["blip"]),
  };

  // Start with a pending tasks_state call so we can inspect the loading state.
  const first = deferred();
  invokeHandler = (cmd) => {
    assert.equal(cmd, "tasks_state");
    return first.promise;
  };

  IlhaInfo.loaded = true;
  IlhaInfo.sources = [{ source: "google", state: "not_connected" }];
  IlhaInfo.events = [];
  WhatsApp.view = { on: true, unread: 0, conversations: [] };
  State.tasks = [{ id: MAIL_ID, source: "integration", isIntegration: true }];
  State.integrations = {
    [MAIL_ID]: {
      data: {
        unread: 2,
        messages: [
          {
            unread: true,
            date: Date.now(),
            senderName: "Bruno",
            address: "bruno@example.com",
            subject: "Fatura",
          },
        ],
      },
    },
  };
  State.mailUnreadDismissedAt = 0;

  const card = buildMeuDia(actions);

  // While pending: Tasks shows "Loading…" and never "Nothing for today".
  const loadingLines = walk(card.el, (n) => n.className?.includes("md-line"));
  assert.equal(loadingLines[2].textContent, "Loading…");
  assert.notEqual(loadingLines[2].textContent, "Nothing for today");

  // Messages with only email unread routes to "email".
  const rows = walk(card.el, (n) => n.className?.includes("md-row"));
  assert.equal(
    rows.length,
    2,
    "Messages and Agenda are clickable while Tasks loads",
  );
  rows[0].fire("click");
  assert.deepEqual(calls, [["blip"], ["openPainelAt", "email"]]);
  calls.length = 0;

  // Disconnected Agenda routes to Settings integrations page.
  rows[1].fire("click");
  assert.deepEqual(calls, [["blip"], ["openSettingsWindow", "integrations"]]);
  calls.length = 0;

  // Reject first tasks request -> error state with sibling Retry button (not nested).
  first.reject(new Error("storage offline"));
  await flush();

  const errorLine = walk(card.el, (n) => n.className?.includes("md-error"))[0];
  assert.ok(errorLine, "error line is rendered");
  assert.equal(errorLine.textContent, "Could not load tasks");
  assert.equal(
    errorLine.getAttribute("title"),
    "Não foi possível carregar as tarefas. Verifique sua conexão com a internet e tente novamente.",
  );
  assert.ok(
    !walk(card.el, (n) => n.textContent === "Nothing for today").length,
    "never shows Nothing for today on error",
  );

  const retryBtn = walk(card.el, (n) => n.className?.includes("md-retry"))[0];
  assert.ok(retryBtn, "inline retry button is rendered");
  assert.equal(retryBtn.tagName, "BUTTON");
  assert.equal(retryBtn.textContent, "Retry");
  // Verify no nested buttons: retryBtn's ancestors up to card.el must not be BUTTON.
  let ancestor = retryBtn.parentNode;
  while (ancestor && ancestor !== card.el) {
    assert.notEqual(
      ancestor.tagName,
      "BUTTON",
      "retry button must not be nested inside a button",
    );
    ancestor = ancestor.parentNode;
  }

  // Test stale request guard: trigger retry (req 2) and another refresh (req 3),
  // resolve req 3 with a real task, then resolve req 2 with empty items -> req 2 must be ignored.
  const req2 = deferred();
  const req3 = deferred();
  let reqCount = 0;
  invokeHandler = () => (++reqCount === 1 ? req2.promise : req3.promise);

  retryBtn.fire("click");
  assert.deepEqual(calls, [["blip"]]);
  calls.length = 0;

  // Immediately shows Loading… again after clicking Retry.
  assert.equal(
    walk(card.el, (n) => n.className?.includes("md-line"))[2].textContent,
    "Loading…",
  );

  // Trigger newer refresh before req2 settles.
  card.refresh();
  const todayIso = todayIsoLocal(new Date());
  req3.resolve({ items: [task("Enviar proposta", todayIso)] });
  await flush();
  assert.equal(
    walk(card.el, (n) => n.className?.includes("md-line"))[2].textContent,
    "Enviar proposta",
  );

  // Older req2 resolves with empty list -> ignored, newer task stays rendered.
  req2.resolve({ items: [] });
  await flush();
  assert.equal(
    walk(card.el, (n) => n.className?.includes("md-line"))[2].textContent,
    "Enviar proposta",
  );

  // Clicking ready Tasks row routes to Big Panel "dia".
  const readyRows = walk(card.el, (n) => n.className?.includes("md-row"));
  assert.equal(readyRows.length, 3);
  readyRows[2].fire("click");
  assert.deepEqual(calls, [["blip"], ["openPainelAt", "dia"]]);
  calls.length = 0;

  // Connected Agenda routes to "agenda" view, and WhatsApp unread routes Messages to "whatsapp".
  IlhaInfo.sources = [{ source: "google", state: "ok" }];
  WhatsApp.view = {
    on: true,
    unread: 1,
    conversations: [
      {
        name: "Ana",
        isGroup: false,
        lastActivity: Date.now(),
        messages: [{ media: { kind: "none" }, text: "oi", fromMe: false }],
      },
    ],
  };
  card.sync();
  const updatedRows = walk(card.el, (n) => n.className?.includes("md-row"));
  updatedRows[0].fire("click");
  updatedRows[1].fire("click");
  assert.deepEqual(calls, [
    ["blip"],
    ["openPainelAt", "whatsapp"],
    ["blip"],
    ["setView", "agenda"],
  ]);

  // Ready with zero tasks shows "Nothing for today".
  invokeHandler = async () => ({ items: [] });
  card.refresh();
  await flush();
  assert.equal(
    walk(card.el, (n) => n.className?.includes("md-line"))[2].textContent,
    "Nothing for today",
  );
});
