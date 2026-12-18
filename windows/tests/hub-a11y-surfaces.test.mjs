// Testes de acessibilidade para as quatro superfícies do Hub:
// Regras de e-mail, Conexões de notas, Esperando você e Memória do Hub,
// além do contrato de rótulo obrigatório em toggle().

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush, tick } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const hubUi = await import("../src/hub/ui.ts");
const { mailRulesPage } = await import("../src/hub/pages/mail.ts");
const { notesPage } = await import("../src/hub/pages/notes.ts");
const { buildEsperandoVoceQueue } = await import(
  "../src/views/esperando-voce.ts"
);
const { memoriaSecao } = await import("../src/hub/pages/memoria.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");

const originalInvoke = internals.invoke;
beforeEach(() => {
  resetCalls();
  internals.invoke = originalInvoke;
});

function keyEvent(key) {
  let prevented = false;
  let stopped = false;
  return {
    key,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    get defaultPrevented() {
      return prevented;
    },
    get propagationStopped() {
      return stopped;
    },
  };
}

test("hub/ui.ts toggle() suporta rótulo direto, objeto { label } e { labelledByRow: true }", () => {
  const direct = hubUi.toggle(true, () => {}, "Ativar sincronização");
  assert.equal(direct.getAttribute("role"), "switch");
  assert.equal(direct.getAttribute("aria-label"), "Ativar sincronização");

  const boxed = hubUi.toggle(false, () => {}, { label: "Modo silencioso" });
  assert.equal(boxed.getAttribute("aria-label"), "Modo silencioso");

  const byRow = hubUi.toggle(false, () => {}, { labelledByRow: true });
  assert.equal(byRow.getAttribute("aria-label"), null);
  const r = hubUi.row("Notificações", "Receber alertas", byRow);
  const title = r.querySelector(".title");
  assert.ok(title?.id);
  assert.equal(byRow.getAttribute("aria-labelledby"), title.id);
});

test("mailRulesPage: switches e botões excluir contextualizados, manualToggle com aria-controls e label associado no inspetor", async () => {
  internals.invoke = async (cmd, args) => {
    if (cmd === "mail_triage") {
      return {
        settings: {
          autoSort: false,
          autoSortSince: null,
          banned: [],
          vip: [],
          rules: [
            {
              id: "r1",
              name: "Faturas do banco",
              enabled: true,
              conditions: [{ field: "subject", value: "fatura" }],
              action: { kind: "move", mailbox: "Financeiro" },
            },
            {
              id: "r2",
              name: "Promoções da loja",
              enabled: false,
              conditions: [{ field: "sender", value: "ofertas" }],
              action: { kind: "junk" },
            },
          ],
        },
        journal: [],
        sent: [],
        today: { sorted: 0, junk: 0, important: 0 },
        windows: true,
        outlookOpen: true,
      };
    }
    if (cmd === "mail_rule_propose") {
      return {
        rule: {
          id: "prop-1",
          name: "Boletos -> Financeiro",
          enabled: true,
          conditions: [{ field: "subject", value: "boleto" }],
          action: { kind: "move", mailbox: "Financeiro" },
        },
        originalSentence: args.sentence,
        ambiguities: [],
        source: "llm",
      };
    }
    return undefined;
  };

  const page = root();
  await mailRulesPage(page, {
    hero: () => root(),
    navigate: () => {},
    status: { models: { whisper: { state: "ready" }, whisperMb: 1066 } },
  });

  // Switches têm nomes acessíveis únicos contendo o nome da regra
  const switches = page
    .find("button")
    .filter((b) => b.getAttribute("role") === "switch");
  assert.equal(switches.length, 2);
  assert.equal(
    switches[0].getAttribute("aria-label"),
    "Ativar regra: Faturas do banco",
  );
  assert.equal(
    switches[1].getAttribute("aria-label"),
    "Ativar regra: Promoções da loja",
  );

  // Botões de excluir incluem o nome da regra (não apenas "Excluir")
  const deleteBtns = page.find(".mail-delete-btn");
  assert.equal(deleteBtns.length, 2);
  assert.match(deleteBtns[0].getAttribute("aria-label"), /Faturas do banco/);
  assert.match(deleteBtns[1].getAttribute("aria-label"), /Promoções da loja/);
  assert.notEqual(
    deleteBtns[0].getAttribute("aria-label"),
    deleteBtns[1].getAttribute("aria-label"),
  );

  // manualToggle controla builderCard via aria-controls e aria-expanded
  const manualToggle = page.querySelector(".mail-rule-manual-toggle");
  const builderCard = page.querySelector(".mail-rule-builder");
  assert.ok(manualToggle);
  assert.ok(builderCard);
  assert.ok(builderCard.id);
  assert.equal(manualToggle.getAttribute("aria-expanded"), "false");
  assert.equal(manualToggle.getAttribute("aria-controls"), builderCard.id);
  assert.equal(builderCard.hidden, true);

  manualToggle.fire("click");
  assert.equal(manualToggle.getAttribute("aria-expanded"), "true");
  assert.equal(manualToggle.getAttribute("aria-controls"), builderCard.id);
  assert.equal(builderCard.hidden, false);

  // Inspetor de proposta associa <label for="..."> ao nameInput.id
  const nlInput = page.querySelector(".mail-rule-nl-input");
  nlInput.value = "boletos vão para Financeiro";
  page
    .find("button")
    .find((b) => b.textContent === "Propor regra")
    .fire("click");
  await flush();

  const nameInput = page.querySelector(".mail-rule-inspector-input");
  const nameLabel = page
    .find("label")
    .find((l) => l.textContent === "Nome da regra");
  assert.ok(nameInput?.id, "nameInput deve possuir id");
  assert.ok(nameLabel, "label Nome da regra deve existir");
  assert.equal(nameLabel.getAttribute("for"), nameInput.id);
});

test("notesPage Conexões: disclosureButton, combobox/listbox com aria-activedescendant e estado vazio fora do listbox", async (t) => {
  t.mock.method(globalThis, "setInterval", () => 1);
  t.mock.method(globalThis, "clearInterval", () => {});

  const now = Date.now();
  const notes = [
    {
      id: "n1",
      title: "Nota Principal",
      titleEdited: false,
      start: now,
      status: "ready",
      speakers: [{ id: "me", name: "Eu", color: 0, isMe: true }],
      lines: [
        { id: "n1-l1", speaker: "me", start: 0, end: 1, text: "Conteúdo n1" },
      ],
      summary: "Resumo",
      keyPoints: [],
      todos: [],
      comments: [],
      startLocal: "2026-12-15 10:00",
      review: "kept",
      origin: "meeting",
      linkedNoteIds: [],
    },
    {
      id: "n2",
      title: "Arquitetura Alpha",
      titleEdited: false,
      start: now - 5000,
      status: "ready",
      speakers: [],
      lines: [],
      summary: null,
      keyPoints: [],
      todos: [],
      comments: [],
      startLocal: "2026-12-14 09:00",
      review: "kept",
      origin: "meeting",
      linkedNoteIds: [],
    },
    {
      id: "n3",
      title: "Checklist Beta",
      titleEdited: false,
      start: now - 10000,
      status: "ready",
      speakers: [],
      lines: [],
      summary: null,
      keyPoints: [],
      todos: [],
      comments: [],
      startLocal: "2026-12-13 08:00",
      review: "kept",
      origin: "meeting",
      linkedNoteIds: [],
    },
  ];
  const linked = [];

  internals.invoke = async (cmd, args) => {
    if (cmd === "notes_list") {
      return {
        notes: notes.map((n) => ({
          id: n.id,
          title: n.title,
          start: n.start,
          startLocal: n.startLocal,
          status: n.status,
          summary: n.summary,
          keyPoints: [],
          todos: [],
          review: n.review,
          origin: n.origin,
          commentCount: 0,
        })),
        recording: null,
        working: [],
      };
    }
    if (cmd === "notes_get") {
      const note = notes.find((n) => n.id === args.id);
      return {
        note: structuredClone(note),
        recording: null,
        working: [],
        linkedNotes: [],
        backlinks: [],
      };
    }
    if (cmd === "notes_link") {
      linked.push(args);
      return structuredClone(notes[0]);
    }
    if (cmd === "personas_state") {
      return {
        personas: [],
        settings: { enableCharacterComment: false, maxCommentCharacters: 15 },
      };
    }
    if (cmd === "notes_templates_list") return [];
    if (cmd === "agenda_detect") return [];
    return originalInvoke(cmd, args);
  };

  const page = root();
  const ctx = {
    hero: () => root(),
    navigate: () => {},
    status: { models: { whisper: { state: "ready" }, whisperMb: 1066 } },
  };
  await notesPage(page, ctx);
  t.after(() => ctx.onLeave());
  await flush();

  // Trigger fechado não expõe aria-controls pendente
  let trigger = page.querySelector(".notes-link-trigger");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(trigger.getAttribute("aria-controls"), null);

  // Abrir picker vincula aria-controls ao ID montado do picker
  trigger.fire("click");
  await flush();

  trigger = page.querySelector(".notes-link-trigger");
  const picker = page.querySelector(".notes-link-picker");
  assert.ok(picker?.id);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.equal(trigger.getAttribute("aria-controls"), picker.id);

  // Combobox e listbox conectados via wireListbox
  const searchInput = page.querySelector(".notes-link-search");
  const listbox = page.querySelector(".notes-link-candidates");
  assert.equal(searchInput.getAttribute("role"), "combobox");
  assert.equal(searchInput.getAttribute("aria-controls"), listbox.id);
  assert.equal(searchInput.getAttribute("aria-expanded"), "true");
  assert.equal(searchInput.getAttribute("aria-autocomplete"), "list");
  assert.equal(listbox.getAttribute("role"), "listbox");

  const options = listbox.find(".notes-link-candidate");
  assert.equal(options.length, 2);
  assert.equal(options[0].getAttribute("role"), "option");
  assert.equal(options[0].getAttribute("aria-selected"), "true");
  assert.equal(options[1].getAttribute("aria-selected"), "false");
  assert.equal(
    searchInput.getAttribute("aria-activedescendant"),
    options[0].id,
  );

  // ArrowDown atualiza aria-activedescendant e aria-selected mantendo foco no input
  searchInput.fire("keydown", keyEvent("ArrowDown"));
  assert.equal(options[0].getAttribute("aria-selected"), "false");
  assert.equal(options[1].getAttribute("aria-selected"), "true");
  assert.equal(
    searchInput.getAttribute("aria-activedescendant"),
    options[1].id,
  );

  // Enter vincula a opção ativa (n3)
  searchInput.fire("keydown", keyEvent("Enter"));
  await tick();
  assert.equal(linked.length, 1);
  assert.equal(linked[0].targetId, "n3");

  // Reabrir e filtrar para zero resultados: mensagem vazia fica FORA do role="listbox"
  const reopenedTrigger = page.querySelector(".notes-link-trigger");
  if (reopenedTrigger.getAttribute("aria-expanded") !== "true") {
    reopenedTrigger.fire("click");
    await tick();
  }
  const search2 = page.querySelector(".notes-link-search");
  const listbox2 = page.querySelector(".notes-link-candidates");
  search2.value = "termo-inexistente-xyz";
  search2.fire("input");

  assert.equal(listbox2.childNodes.length, 0);
  assert.equal(listbox2.find("p").length, 0);
  assert.equal(search2.getAttribute("aria-activedescendant"), null);
  const picker2 = page.querySelector(".notes-link-picker");
  const emptyMsg = picker2.querySelector(".notes-link-empty");
  assert.ok(emptyMsg);
  assert.equal(emptyMsg.hidden, false);
  assert.match(emptyMsg.textContent, /Nenhuma nota encontrada/);

  // Escape fecha picker e remove aria-controls do trigger
  search2.fire("keydown", keyEvent("Escape"));
  await tick();
  const closedTrigger = page.querySelector(".notes-link-trigger");
  assert.equal(closedTrigger.getAttribute("aria-expanded"), "false");
  assert.equal(closedTrigger.getAttribute("aria-controls"), null);
});

test("esperando-voce: wireToolbar com teclado, botões contextualizados, disclosure do formulário e labels visíveis", () => {
  const NOW = 1_765_500_000_000;
  const DAY_MS = 24 * 60 * 60 * 1_000;
  const items = [
    {
      id: "t1",
      source: "promise",
      kind: "create_task_proposal",
      title: "Enviar contrato",
      context: "Prometido para sexta",
      actionLabel: "Criar tarefa",
      state: "awaiting",
      quotaState: "ready",
      createdAtMs: NOW - 10_000,
      expiresAtMs: NOW + DAY_MS,
      decisionToken: "tok-1",
      draftPreview: null,
      taskDraft: {
        title: "Enviar contrato",
        dueDate: "2026-12-20",
        dateNote: null,
      },
      receipt: null,
    },
    {
      id: "e1",
      source: "email",
      kind: "open_mail_draft",
      title: "Responder Maria",
      context: "Fatura",
      actionLabel: "Abrir rascunho",
      state: "expired",
      quotaState: "expired",
      createdAtMs: NOW - 2 * DAY_MS,
      expiresAtMs: NOW - 1_000,
      decisionToken: null,
      draftPreview: null,
      taskDraft: null,
      receipt: null,
    },
  ];

  const queue = buildEsperandoVoceQueue({
    items,
    nowMs: NOW,
    filter: "all",
    onFilter: () => {},
    onExecute: () => {},
    onDismiss: () => {},
    onReprepare: () => {},
    onConfirmTask: async () => {},
  });

  // Toolbar de filtro por origem com wireToolbar
  const toolbar = queue
    .find("div")
    .find((d) => d.getAttribute("role") === "toolbar");
  assert.ok(toolbar);
  assert.equal(toolbar.getAttribute("aria-label"), "Filtrar por origem");
  assert.equal(toolbar.getAttribute("aria-orientation"), "horizontal");
  const filterBtns = toolbar.find("button");
  assert.equal(filterBtns.length, 3);
  assert.equal(filterBtns[0].getAttribute("aria-pressed"), "true");
  assert.equal(filterBtns[0].getAttribute("tabindex"), "0");
  assert.equal(filterBtns[1].getAttribute("tabindex"), "-1");
  assert.equal(filterBtns[2].getAttribute("tabindex"), "-1");

  // Navegação por teclado (ArrowRight, End, Home, ArrowLeft)
  filterBtns[0].focus();
  toolbar.fire("keydown", keyEvent("ArrowRight"));
  assert.equal(document.activeElement, filterBtns[1]);
  assert.equal(filterBtns[1].getAttribute("tabindex"), "0");
  assert.equal(filterBtns[0].getAttribute("tabindex"), "-1");

  toolbar.fire("keydown", keyEvent("End"));
  assert.equal(document.activeElement, filterBtns[2]);
  assert.equal(filterBtns[2].getAttribute("tabindex"), "0");

  toolbar.fire("keydown", keyEvent("Home"));
  assert.equal(document.activeElement, filterBtns[0]);
  assert.equal(filterBtns[0].getAttribute("tabindex"), "0");

  // Botões repetidos têm nomes acessíveis contextualizados
  const dismissBtns = queue
    .find("button")
    .filter((b) => b.textContent === "Dispensar");
  assert.equal(dismissBtns.length, 2);
  assert.equal(
    dismissBtns[0].getAttribute("aria-label"),
    "Dispensar: Enviar contrato",
  );
  assert.equal(
    dismissBtns[1].getAttribute("aria-label"),
    "Dispensar: Responder Maria",
  );

  const reprepareBtn = queue
    .find("button")
    .find((b) => b.textContent === "Preparar novo rascunho");
  assert.equal(
    reprepareBtn.getAttribute("aria-label"),
    "Preparar novo rascunho: Responder Maria",
  );

  // primaryBtn de tarefa controla formSlot via aria-expanded e aria-controls
  const taskBtn = queue
    .find("button")
    .find((b) => b.textContent === "Criar tarefa");
  assert.equal(
    taskBtn.getAttribute("aria-label"),
    "Criar tarefa: Enviar contrato",
  );
  assert.equal(taskBtn.getAttribute("aria-expanded"), "false");
  assert.equal(taskBtn.getAttribute("aria-controls"), null);

  taskBtn.fire("click");
  const formSlot = queue.querySelector(".ev-task-form");
  assert.ok(formSlot?.id);
  assert.equal(formSlot.hidden, false);
  assert.equal(taskBtn.getAttribute("aria-expanded"), "true");
  assert.equal(taskBtn.getAttribute("aria-controls"), formSlot.id);

  // Inputs do formulário possuem <label for="..."> visíveis
  const labels = formSlot.find("label");
  const inputs = formSlot.find("input");
  assert.equal(labels.length, 2);
  assert.equal(inputs.length, 2);
  assert.equal(labels[0].textContent, "Título da tarefa");
  assert.equal(labels[0].getAttribute("for"), inputs[0].id);
  assert.equal(labels[1].textContent, "Prazo da tarefa");
  assert.equal(labels[1].getAttribute("for"), inputs[1].id);
  assert.equal(inputs[1].getAttribute("type"), "date");

  // Cancelar recolhe formulário e limpa aria-controls
  formSlot
    .find("button")
    .find((b) => b.textContent === "Cancelar")
    .fire("click");
  assert.equal(formSlot.hidden, true);
  assert.equal(taskBtn.getAttribute("aria-expanded"), "false");
  assert.equal(taskBtn.getAttribute("aria-controls"), null);
});

test("memoriaSecao: campos de criação e edição inline exibem <label for> visível e associado", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    return {
      bloqueada: false,
      itens: [
        {
          id: "mem-1",
          rotulo: "Café: sem açúcar",
          sujeito: "Café",
          valor: "sem açúcar",
          fonte: "sintetico",
          quandoMs: 1_800_000_000_000,
          origem: "declarado",
          tipo: "permanente",
          motivo: "você pediu para lembrar",
        },
      ],
    };
  };

  const host = root();
  const secao = memoriaSecao(() => true);
  host.append(secao.el);
  await secao.reload();
  await flush();

  // Formulário de criação (campoSujeito e campoValor)
  const criar = host
    .find("div")
    .find((d) => d.getAttribute("data-kind") === "memoria-criar");
  const criarLabels = criar.find("label");
  const criarInputs = criar.find("input");
  assert.equal(criarLabels.length, 2);
  assert.equal(criarInputs.length, 2);
  assert.equal(criarLabels[0].textContent, "Assunto da memória");
  assert.equal(criarLabels[0].getAttribute("for"), criarInputs[0].id);
  assert.equal(criarLabels[0].classList.contains("sr-only"), false);
  assert.equal(criarLabels[1].textContent, "O que lembrar");
  assert.equal(criarLabels[1].getAttribute("for"), criarInputs[1].id);
  assert.equal(criarLabels[1].classList.contains("sr-only"), false);

  // Formulário de edição inline (campoEdicao)
  host
    .find("button")
    .find((b) => b.textContent === "Editar")
    .fire("click");
  await flush();

  const editar = host
    .find("div")
    .find((d) => d.getAttribute("data-kind") === "memoria-editar");
  const editLabel = editar.find("label")[0];
  const editInput = editar.find("input")[0];
  assert.ok(editLabel);
  assert.ok(editInput?.id);
  assert.equal(editLabel.textContent, "Corrigir memória");
  assert.equal(editLabel.getAttribute("for"), editInput.id);
  assert.equal(editLabel.classList.contains("sr-only"), false);
});
