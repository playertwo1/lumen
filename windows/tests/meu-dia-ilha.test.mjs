// O "Meu dia" da ilha: mensagens não lidas, agenda e tarefas, sem agentes (core/meu-dia-ilha.ts).

import test from "node:test";
import assert from "node:assert/strict";
import { ehAgente, meuDiaIlha } from "../src/core/meu-dia-ilha.ts";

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
  tasks: [],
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
      source: "n8n",
      isIntegration: true,
    }),
    false,
  );
  assert.equal(
    ehAgente({ id: "integration_calcom", source: "n8n", isIntegration: true }),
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
    tasks: [task("Pagar boleto", "2026-12-14"), task("Ligar para Ana", HOJE)],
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
  assert.equal(m.tarefas.atrasadas, 1);
  assert.equal(m.tarefas.hoje, 1);
  assert.equal(m.tarefas.detalhe, "Pagar boleto", "the overdue task leads");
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

test("empty states carry zeros and no detail", () => {
  const m = meuDiaIlha({
    ...vazio,
    tasks: null,
    agenda: { state: "lendo", events: [] },
  });
  assert.deepEqual(m.mensagens, {
    total: 0,
    whatsapp: 0,
    email: 0,
    detalhe: null,
  });
  assert.deepEqual(m.tarefas, { atrasadas: 0, hoje: 0, detalhe: null });
  assert.equal(m.agenda.total, 0);
  assert.equal(m.agenda.proximo, null);
  assert.equal(m.agenda.state, "lendo");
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
