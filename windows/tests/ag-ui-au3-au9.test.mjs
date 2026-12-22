import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ConfirmationGate,
  buildDayView,
  buildTaskProposal,
  checkAgendaSlots,
  classifyPrAttention,
  createBookingProposal,
  createMailReplyProposal,
  createPrCommentDraftProposal,
  createWhatsappReplyProposal,
  filterWhatsappPromises,
  groupMailByThread,
  hashContent,
} from "../src/core/ag-ui/index.ts";

test("AU3: bloqueia evento sem clique, expiração, clique duplo, troca de conta/versão/conteúdo e resultado incerto", () => {
  const gate = new ConfirmationGate();
  const p = gate.create({
    operationId: "op1",
    runId: "r1",
    accountId: "acc1",
    target: "acme/repo#1",
    version: "sha1",
    content: "ok",
    risk: "high",
    ttlMs: 1000,
    nowMs: 1000,
  });

  // Evento isolado sem clique nunca concede permissão
  assert.equal(
    gate.tryConfirm({
      operationId: "op1",
      accountId: "acc1",
      version: "sha1",
      contentHash: p.contentHash,
      userClicked: false,
      nowMs: 1100,
    }).code,
    "missing_click",
  );

  // Confirmação válida retoma com novo runId
  const ok = gate.tryConfirm({
    operationId: "op1",
    accountId: "acc1",
    version: "sha1",
    contentHash: p.contentHash,
    userClicked: true,
    nowMs: 1100,
  });
  assert.equal(ok.ok, true);
  assert.ok(ok.resumedRunId.startsWith("r1-resume-"));

  // Clique duplo bloqueado
  assert.equal(
    gate.tryConfirm({
      operationId: "op1",
      accountId: "acc1",
      version: "sha1",
      contentHash: p.contentHash,
      userClicked: true,
      nowMs: 1100,
    }).code,
    "double_click",
  );

  // Resultado incerto bloqueia repetição automática
  assert.equal(gate.markUncertain("op1"), true);
  assert.equal(gate.get("op1")?.status, "uncertain");
  assert.equal(
    gate.tryConfirm({
      operationId: "op1",
      accountId: "acc1",
      version: "sha1",
      contentHash: p.contentHash,
      userClicked: true,
      nowMs: 1200,
    }).code,
    "already_terminal",
  );

  // Expiração
  const p2 = gate.create({
    operationId: "op2",
    runId: "r2",
    accountId: "acc1",
    target: "t",
    version: "v1",
    content: "c",
    risk: "medium",
    ttlMs: 100,
    nowMs: 0,
  });
  assert.equal(
    gate.tryConfirm({
      operationId: "op2",
      accountId: "acc1",
      version: "v1",
      contentHash: p2.contentHash,
      userClicked: true,
      nowMs: 200,
    }).code,
    "expired",
  );
});

test("AU4: rascunho de comentário em PR invalida confirmação se SHA mudar", () => {
  const gate = new ConfirmationGate();
  const pr = classifyPrAttention({
    repo: "acme/lumen-demo",
    number: 42,
    title: "feat: teste",
    author: "dev",
    ciStatus: "failed",
    headSha: "sha-old",
    url: "https://github.com/acme/lumen-demo/pull/42",
  });
  const prop = createPrCommentDraftProposal(gate, {
    operationId: "pr-comment-1",
    runId: "run-pr",
    accountId: "acc-gh",
    pr,
    draftBody: "Revisar falha do CI",
    nowMs: 0,
  });
  const res = gate.tryConfirm({
    operationId: prop.operationId,
    accountId: "acc-gh",
    version: "sha-new",
    contentHash: prop.contentHash,
    userClicked: true,
    nowMs: 10,
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, "version_mismatch");
});

test("AU5a/AU5b: agrupa e-mails por threadId e invalida confirmação em troca de destinatário", () => {
  const groups = groupMailByThread([
    {
      id: "m1",
      threadId: "th-1",
      subject: "Status",
      from: "a@example.com",
      to: ["b@example.com"],
      answered: false,
      dismissed: false,
      receivedAt: "2026-12-20T10:00:00Z",
    },
    {
      id: "m2",
      threadId: "th-2",
      subject: "Status",
      from: "c@example.com",
      to: ["b@example.com"],
      answered: false,
      dismissed: true,
      receivedAt: "2026-12-20T10:05:00Z",
    },
    {
      id: "m3",
      threadId: "th-3",
      subject: "Silenciado",
      from: "spam@example.com",
      to: ["b@example.com"],
      answered: false,
      dismissed: false,
      silenced: true,
      receivedAt: "2026-12-20T10:10:00Z",
    },
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].needsReply, true);
  assert.equal(groups[1].dismissedOnly, true);

  const gate = new ConfirmationGate();
  const draft = createMailReplyProposal(gate, {
    operationId: "mail-1",
    runId: "r-mail",
    accountId: "acc-mail",
    threadId: "th-1",
    to: ["a@example.com"],
    body: "Ok!",
    nowMs: 0,
  });
  const changed = gate.tryConfirm({
    operationId: draft.operationId,
    accountId: "acc-mail",
    version: hashContent(
      JSON.stringify({ to: ["outro@example.com"], cc: [], attachments: [] }),
    ),
    contentHash: draft.contentHash,
    userClicked: true,
    nowMs: 5,
  });
  assert.equal(changed.ok, false);
  assert.equal(changed.code, "version_mismatch");
});

test("AU6a/AU6b: WhatsApp filtra grupo desligado, contato excluído, duplicata e ponte offline", () => {
  const off = filterWhatsappPromises(
    [
      {
        messageId: "1",
        chatId: "c1",
        groupEnabled: true,
        contactExcluded: false,
        text: "oi",
      },
    ],
    false,
  );
  assert.equal(off.online, false);
  assert.equal(off.items.length, 0);

  const on = filterWhatsappPromises(
    [
      {
        messageId: "1",
        chatId: "c1",
        groupEnabled: true,
        contactExcluded: false,
        text: "promessa A",
      },
      {
        messageId: "1",
        chatId: "c1",
        groupEnabled: true,
        contactExcluded: false,
        text: "duplicata",
      },
      {
        messageId: "2",
        chatId: "c2",
        groupEnabled: false,
        contactExcluded: false,
        text: "grupo off",
      },
      {
        messageId: "3",
        chatId: "c3",
        groupEnabled: true,
        contactExcluded: true,
        text: "excluido",
      },
    ],
    true,
  );
  assert.equal(on.items.length, 1);
  assert.equal(on.items[0].messageId, "1");

  const gate = new ConfirmationGate();
  const reply = createWhatsappReplyProposal(gate, {
    operationId: "wa-1",
    runId: "r-wa",
    accountId: "acc-wa",
    chatId: "c1",
    quotedMessageId: "1",
    body: "Fechado",
  });
  assert.equal(reply.risk, "high");
});

test("AU7: agenda encontra até 2 horários livres e trata ambiguidade", () => {
  const res = checkAgendaSlots({
    dayStartMs: 0,
    dayEndMs: 120,
    durationMs: 30,
    timezone: "America/Sao_Paulo",
    busy: [{ startMs: 30, endMs: 60, source: "google" }],
  });
  assert.equal(res.available, true);
  assert.equal(res.slots.length, 2);
  assert.deepEqual(res.slots[0], {
    startMs: 0,
    endMs: 30,
    timezone: "America/Sao_Paulo",
  });
  assert.deepEqual(res.slots[1], {
    startMs: 60,
    endMs: 90,
    timezone: "America/Sao_Paulo",
  });

  const amb = checkAgendaSlots({
    dayStartMs: 0,
    dayEndMs: 60,
    durationMs: 30,
    timezone: "America/Sao_Paulo",
    busy: [],
    ambiguous: true,
  });
  assert.equal(amb.ambiguous, true);
  assert.equal(amb.slots.length, 0);
});

test("AU8a/AU8b: detecta duplicata em tarefa, mantém vínculo local e eleva risco com convidados", () => {
  const task = buildTaskProposal({
    title: "  Revisar PR #42 ",
    dueDate: "2026-12-21",
    sourceRef: "wa:local-msg-1",
    existingTitles: ["revisar pr #42"],
    synced: false,
  });
  assert.equal(task.duplicate, true);
  assert.equal(task.syncState, "local");
  assert.equal(task.localSourceRef, "wa:local-msg-1");

  const gate = new ConfirmationGate();
  const booking = createBookingProposal(gate, {
    operationId: "bk-1",
    runId: "r-bk",
    accountId: "acc-cal",
    taskId: "t1",
    slotStartMs: 0,
    slotEndMs: 30,
    hasGuests: true,
  });
  assert.equal(booking.risk, "high");
});

test("AU9: visão do dia inclui só fontes aprovadas e preserva falhas sem ocultar pendências", () => {
  const view = buildDayView({
    approvedSources: ["github", "mail"],
    items: [
      {
        source: "github",
        id: "1",
        title: "PR #101",
        reason: "CI falhou",
        updatedAtMs: 20,
        priority: 1,
      },
      {
        source: "whatsapp",
        id: "2",
        title: "Não aprovado",
        reason: "ignorar",
        updatedAtMs: 30,
        priority: 1,
      },
    ],
    statuses: [
      { source: "github", ok: true },
      { source: "mail", ok: false, error: "Offline" },
      { source: "whatsapp", ok: true },
    ],
    nowMs: 100,
  });
  assert.equal(view.items.length, 1);
  assert.equal(view.items[0].source, "github");
  assert.equal(view.sourceStatuses.length, 2);
  assert.equal(view.sourceStatuses[1].ok, false);
});
