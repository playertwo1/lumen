import test from "node:test";
import assert from "node:assert/strict";
import { bomDia, bomDiaDevido, horaDoBomDia, BOM_DIA_HORA_PADRAO } from "../src/core/falas.ts";

const MIN = 60_000;
// Quinta, 10 de dezembro de 2026, 08:30 no relógio local.
const NOW = new Date(2026, 11, 10, 8, 30, 0);
const ev = (id, title, startMin, lenMin = 30, extra = {}) => ({
  id, source: "google", title, startMs: NOW.getTime() + startMin * MIN, endMs: NOW.getTime() + (startMin + lenMin) * MIN, allDay: false, tz: null, ...extra,
});
const task = (id, due_date, extra = {}) => ({
  id, text: `Tarefa ${id}`, done: false, due_date, due_time: null, priority: "normal", alert_minutes: 20, created_at: "2026-12-01T00:00:00Z", ...extra,
});
const conversa = (title) => ({ id: title, kind: "conversa", column: "precisa", title });
const base = { now: NOW, events: [], tasks: [], waiting: [], unreadMail: 0, showNames: false };

test("o bom dia é devido uma vez por dia, do horário até o meio-dia", () => {
  assert.equal(bomDiaDevido(NOW, "", 8), true);
  assert.equal(bomDiaDevido(NOW, "2026-12-09", 8), true);
  assert.equal(bomDiaDevido(NOW, "2026-12-10", 8), false, "já saiu hoje");
  assert.equal(bomDiaDevido(new Date(2026, 11, 10, 7, 59), "", 8), false, "antes do horário");
  assert.equal(bomDiaDevido(new Date(2026, 11, 10, 11, 59), "", 8), true);
  assert.equal(bomDiaDevido(new Date(2026, 11, 10, 12, 0), "", 8), false, "depois do meio-dia o dia é pulado");
  assert.equal(bomDiaDevido(new Date(2026, 11, 10, 6, 0), "", 6), true);
});

test("uma hora inválida volta ao padrão", () => {
  for (const raw of [undefined, null, -1, 12, 23, 7.5, "7"]) assert.equal(horaDoBomDia(raw), BOM_DIA_HORA_PADRAO);
  assert.equal(horaDoBomDia(0), 0);
  assert.equal(horaDoBomDia(11), 11);
});

test("dia vazio diz isso e só oferece ver o dia ou depois", () => {
  const f = bomDia(base);
  assert.equal(f.title, "Bom dia!");
  assert.deepEqual(f.lines, ["Nada marcado para hoje."]);
  assert.deepEqual(f.actions, ["verDia", "depois"]);
});

test("a agenda diz o próximo compromisso de hoje e quantos mais", () => {
  const events = [ev("a", "Revisão da oficina", 90), ev("b", "Café com Nina", 180), ev("c", "Já foi", -120), ev("d", "Amanhã", 24 * 60)];
  assert.equal(bomDia({ ...base, events }).lines[0], "Às 10:00, Revisão da oficina, e mais 1 compromisso hoje.");
  assert.equal(bomDia({ ...base, events: [ev("a", "Revisão", 90)] }).lines[0], "Às 10:00, Revisão.");
  // O que já começou não é "o próximo" do bom dia; dia inteiro também não.
  assert.deepEqual(bomDia({ ...base, events: [ev("x", "Em andamento", -10, 60), ev("y", "Feriado", -510, 1440, { allDay: true })] }).lines, ["Nada marcado para hoje."]);
});

test("as tarefas contam atrasadas e de hoje", () => {
  const tasks = [task("1", "2026-12-09"), task("2", "2026-12-10"), task("3", "2026-12-10"), task("4", "2026-12-11"), task("5", "2026-12-08", { done: true })];
  assert.deepEqual(bomDia({ ...base, tasks }).lines, ["1 tarefa atrasada e 2 para hoje."]);
  assert.deepEqual(bomDia({ ...base, tasks: [task("2", "2026-12-10")] }).lines, ["1 tarefa para hoje."]);
  assert.deepEqual(bomDia({ ...base, tasks: [task("1", "2026-12-08"), task("6", "2026-12-07")] }).lines, ["2 tarefas atrasadas."]);
});

test("quem espera: sem nomes por padrão, com nomes só com a opção", () => {
  const waiting = [conversa("Lia Valverde"), conversa("Caio")];
  const sem = bomDia({ ...base, waiting, unreadMail: 4 });
  assert.deepEqual(sem.lines, ["2 conversas esperando resposta, 4 e-mails não lidos."]);
  assert.ok(!sem.lines.join(" ").includes("Lia"));
  assert.deepEqual(sem.actions, ["verDia", "responder", "depois"]);
  assert.deepEqual(bomDia({ ...base, waiting, showNames: true }).lines, ["Lia Valverde e mais 1 esperam resposta."]);
  assert.deepEqual(bomDia({ ...base, waiting: [conversa("Lia")], showNames: true, unreadMail: 1 }).lines, ["Lia espera resposta, 1 e-mail não lido."]);
});

test("sem nenhuma fonte lida não há bom dia: null, para o dia não ser marcado", () => {
  assert.equal(bomDia({ ...base, events: null, tasks: null, waiting: null, unreadMail: null }), null);
});

test("fonte sem leitura some da fala, nunca vira zero", () => {
  const f = bomDia({ ...base, events: null, tasks: [], waiting: null, unreadMail: null });
  assert.deepEqual(f.lines, ["Nada marcado para hoje."]);
  assert.deepEqual(f.actions, ["verDia", "depois"]);
});

test("um dia cheio leva as três linhas na ordem: agenda, tarefas, conversas", () => {
  const f = bomDia({ ...base, events: [ev("a", "Revisão", 90)], tasks: [task("2", "2026-12-10")], waiting: [conversa("Lia")], unreadMail: 2 });
  assert.deepEqual(f.lines, ["Às 10:00, Revisão.", "1 tarefa para hoje.", "1 conversa esperando resposta, 2 e-mails não lidos."]);
});
