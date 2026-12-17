// Tests for preserveFocusAroundRedraw, confirmSwitchCard, createClockPopover,
// and focus preservation / disclosure Escape restoration across all six Hub pages.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { flush, makeCtxFor, tick } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "en", dataset: {} };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { clear, h } = await import("../src/views/dom.ts");
const { preserveFocusAroundRedraw, redrawPreservingFocus, trapFocus } =
  await import("../src/views/a11y.ts");
const { confirmSwitchCard, createInlineEditorScope } = await import(
  "../src/hub/ui.ts"
);
const { createDraftDiscardConfirm } = await import("../src/hub/drafts.ts");
const { createClockPopover } = await import("../src/hub/schedule-picker.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const { computadorPage } = await import("../src/hub/pages/computador.ts");
const { navegacaoWebPage } = await import("../src/hub/pages/navegacaoweb.ts");
const { vigiaPage } = await import("../src/hub/pages/vigia.ts");
const { kanbanPage } = await import("../src/hub/pages/kanban.ts");
const { agendaPage } = await import("../src/hub/pages/agenda.ts");
const { rotinasPage } = await import("../src/hub/pages/rotinas.ts");
const { ajudantesPage } = await import("../src/hub/pages/ajudantes.ts");
const { dictationPage } = await import("../src/hub/pages/dictation.ts");
const { avisosPage } = await import("../src/hub/pages/avisos.ts");
const { climaPage } = await import("../src/hub/pages/clima.ts");

const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);

beforeEach(() => {
  resetCalls();
  internals.invoke = originalInvoke;
  setLanguage("en");
  document.activeElement = document.body;
});

test("preserveFocusAroundRedraw restores by data-focus-key, id, data-* attr, fallback sibling, selection range, and is a no-op outside container", () => {
  const container = root();
  const outsideBtn = h("button", { type: "button", text: "Outside" });
  document.body.append(container, outsideBtn);

  // 1. Restore by data-focus-key even when order changes
  let items = ["a", "b", "c"];
  const renderList = () => {
    preserveFocusAroundRedraw(container, () => {
      clear(container);
      for (const key of items) {
        container.append(
          h("button", {
            type: "button",
            "data-focus-key": `item-${key}`,
            text: key,
          }),
        );
      }
    });
  };
  renderList();
  container.querySelector('[data-focus-key="item-b"]').focus();
  items = ["c", "b", "a"];
  renderList();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "item-b",
    "restores focus by data-focus-key after reorder",
  );

  // 2. Fallback to next focusable sibling after item deletion
  items = ["c", "a"];
  renderList();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "item-a",
    "falls back to next sibling when focused item is deleted",
  );

  // Deleting last item falls back to previous sibling
  items = ["c"];
  renderList();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "item-c",
    "falls back to previous sibling when last item is deleted",
  );

  // Deleting final item uses opts.fallback when container has no focusables left
  preserveFocusAroundRedraw(
    container,
    () => {
      clear(container);
    },
    { fallback: () => outsideBtn },
  );
  assert.equal(
    document.activeElement,
    outsideBtn,
    "uses opts.fallback when container becomes empty",
  );

  // 3. Restore by data-* identity attribute (e.g. data-toggle-column)
  const renderToggle = () => {
    preserveFocusAroundRedraw(container, () => {
      clear(container);
      container.append(
        h("button", {
          type: "button",
          "data-toggle-column": "done",
          text: "Done",
        }),
        h("button", {
          type: "button",
          "data-toggle-column": "archived",
          text: "Archived",
        }),
      );
    });
  };
  renderToggle();
  container.querySelector('[data-toggle-column="archived"]').focus();
  renderToggle();
  assert.equal(
    document.activeElement.getAttribute("data-toggle-column"),
    "archived",
    "restores focus by existing data-* identity attribute",
  );

  // 4. Restore text input selection range
  let restoredRange = null;
  const makeInput = () => {
    const inp = h("input", {
      type: "text",
      id: "search-box",
      value: "hello world",
    });
    inp.selectionStart = 2;
    inp.selectionEnd = 5;
    inp.selectionDirection = "forward";
    inp.setSelectionRange = (start, end, dir) => {
      inp.selectionStart = start;
      inp.selectionEnd = end;
      inp.selectionDirection = dir ?? "none";
      restoredRange = [start, end, dir];
    };
    return inp;
  };
  clear(container);
  const firstInput = makeInput();
  container.append(firstInput);
  firstInput.focus();
  preserveFocusAroundRedraw(container, () => {
    clear(container);
    container.append(makeInput());
  });
  assert.equal(document.activeElement.id, "search-box");
  assert.deepEqual(restoredRange, [2, 5, "forward"]);

  // 5. No-op when focus is outside container
  outsideBtn.focus();
  renderList();
  assert.equal(
    document.activeElement,
    outsideBtn,
    "never steals focus when activeElement is outside container",
  );
});

test("confirmSwitchCard uses role='alert', moves focus to Cancel on ask, and restores focus to switch on Cancel, Escape, and Confirm", async () => {
  let canceled = 0;
  const askCard = confirmSwitchCard({
    title: "Master",
    detail: "Detail",
    confirmText: "Confirm turning on?",
    on: false,
    asking: true,
    onAsk: () => {},
    onConfirm: () => {},
    onCancel: () => {
      canceled += 1;
    },
    onTurnOff: () => {},
  });
  const alertEl = askCard.querySelector('[role="alert"]');
  assert.ok(alertEl, "renders confirmation text inside role='alert'");
  assert.equal(alertEl.textContent, "Confirm turning on?");
  const cancelBtn = askCard.querySelector('[data-confirm-cancel="true"]');
  assert.ok(cancelBtn);
  cancelBtn.fire("keydown", { key: "Escape" });
  assert.equal(canceled, 1, "Escape dismisses confirmSwitchCard");

  // Full integration in computadorPage and navegacaoWebPage
  let resolveDiag;
  let config = {
    ligado: false,
    todosApps: false,
    aprovacao: "cada",
    shiftDireito: false,
    apps: [],
  };
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "computador_config") return config;
    if (cmd === "computador_diagnostico")
      return new Promise((r) => {
        resolveDiag = r;
      });
    if (cmd === "computador_ligar") {
      config = { ...config, ligado: args.ligado };
      return config;
    }
    return undefined;
  };
  const page = root();
  const outside = h("button", { type: "button", text: "Outside" });
  document.body.append(page, outside);
  await computadorPage(page, makeCtx());

  const sw = page.querySelector('[data-master-switch="true"]');
  assert.ok(sw);
  sw.focus();
  sw.fire("click");
  const cancel1 = page.querySelector('[data-confirm-cancel="true"]');
  assert.equal(
    document.activeElement,
    cancel1,
    "computador: toggling on moves focus to Cancel",
  );
  assert.ok(
    page.querySelector('[role="alert"]'),
    "computador: confirmation renders with role='alert'",
  );

  // Escape restores focus to master switch
  cancel1.fire("keydown", { key: "Escape" });
  const swAfterEsc = page.querySelector('[data-master-switch="true"]');
  assert.equal(
    document.activeElement,
    swAfterEsc,
    "computador: Escape returns focus to master switch",
  );

  // Cancel button restores focus to master switch
  swAfterEsc.fire("click");
  const cancel2 = page.querySelector('[data-confirm-cancel="true"]');
  assert.equal(document.activeElement, cancel2);
  cancel2.fire("click");
  assert.equal(
    document.activeElement,
    page.querySelector('[data-master-switch="true"]'),
    "computador: Cancel returns focus to master switch",
  );

  // Confirm restores focus to master switch after bridge resolves
  page.querySelector('[data-master-switch="true"]').fire("click");
  page.querySelector('[data-focus-key="master-confirm"]').fire("click");
  await flush();
  assert.equal(
    document.activeElement,
    page.querySelector('[data-master-switch="true"]'),
    "computador: Confirm returns focus to master switch",
  );

  // Background diagnostico redraw must not steal focus from outside
  outside.focus();
  resolveDiag({ estado: "pronto", versao: "1.0" });
  await flush();
  assert.equal(
    document.activeElement,
    outside,
    "computador: background diagnostico does not steal focus",
  );

  // navegacaoWebPage Escape + background diagnostico check
  let resolveWebDiag;
  let webConfig = { ligado: false, dominios: [] };
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "web_config") return webConfig;
    if (cmd === "web_diagnostico")
      return new Promise((r) => {
        resolveWebDiag = r;
      });
    if (cmd === "web_ligar") {
      webConfig = { ...webConfig, ligado: args.ligado };
      return webConfig;
    }
    return undefined;
  };
  const webPage = root();
  document.body.append(webPage);
  await navegacaoWebPage(webPage, makeCtx());
  const webSw = webPage.querySelector('[data-master-switch="true"]');
  webSw.focus();
  webSw.fire("click");
  const webCancel = webPage.querySelector('[data-confirm-cancel="true"]');
  assert.equal(document.activeElement, webCancel);
  webCancel.fire("keydown", { key: "Escape" });
  assert.equal(
    document.activeElement,
    webPage.querySelector('[data-master-switch="true"]'),
    "navegacaoweb: Escape returns focus to master switch",
  );
  outside.focus();
  resolveWebDiag({ estado: "pronto", versao: "1.0", aberto: true });
  await flush();
  assert.equal(
    document.activeElement,
    outside,
    "navegacaoweb: background diagnostico does not steal focus",
  );
});

test("createClockPopover preserves/advances focus across dial and presets and renders errors in role='alert'", async () => {
  const failSave = true;
  const pop = createClockPopover({
    mode: "preset",
    initialTime: "09:15",
    presets: [540, 600],
    onSavePreset: async () => {
      if (failSave) throw new Error("Duplicate preset");
    },
    onRemovePreset: async () => {},
    onClose: () => {},
  });
  document.body.append(pop);
  const release = trapFocus(pop, { onEscape: () => {} });

  // Clicking an hour button moves focus into the minute dial inside the dialog
  const hourBtn = pop.querySelector('[data-hour="10"]');
  assert.ok(hourBtn);
  hourBtn.focus();
  hourBtn.fire("click");
  assert.ok(
    pop.contains(document.activeElement),
    "focus stays inside clock dialog after hour click",
  );
  assert.equal(
    document.activeElement.getAttribute("data-minute"),
    "15",
    "focus moves to active minute button in minute dial",
  );

  // Clicking a minute button keeps focus on that minute button
  const min30 = pop.querySelector('[data-minute="30"]');
  assert.ok(min30);
  min30.focus();
  min30.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-minute"),
    "30",
    "focus stays on clicked minute button after dial redraw",
  );

  // Removing presets keeps focus inside the dialog (sibling, then applyBtn fallback)
  const removeFirst = pop.querySelector('[data-focus-key="preset-remove-540"]');
  assert.ok(removeFirst);
  removeFirst.focus();
  removeFirst.fire("click");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "preset-remove-600",
    "removing first preset focuses next preset remove button",
  );

  document.activeElement.fire("click");
  await flush();
  assert.ok(
    pop.contains(document.activeElement),
    "removing last preset keeps focus inside the dialog via fallback",
  );

  // Validation/save error renders in role="alert"
  const errEl = pop.querySelector(".tasks-picker-err");
  assert.equal(errEl.getAttribute("role"), "alert");
  const saveBtn = pop
    .find("button")
    .find((b) => b.textContent.includes("Salvar predefinido"));
  saveBtn.fire("click");
  await flush();
  assert.equal(errEl.hidden, false);
  assert.match(
    errEl.textContent,
    /Não foi possível salvar o horário predefinido\./,
  );

  release();
});

test("vigia.ts keeps focus on watcher type select when changing watcher kind", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "vigia_view") {
      return {
        summaryOn: false,
        summaryHour: 8,
        summaryMin: 0,
        summaryDay: "",
        beforeOn: false,
        ownChat: true,
        vigias: [],
        chats: [{ chatId: "c1", name: "Ana" }],
        recent: [],
        latestSummary: null,
        recentAlerts: [],
        recentBefores: [],
        maxVigias: 12,
        minInterval: 1,
        maxInterval: 1440,
        defaults: { message: 5, mail: 5, ci: 10, taskToday: 30, quota: 15 },
        running: true,
      };
    }
    return undefined;
  };
  const page = root();
  document.body.append(page);
  await vigiaPage(page, makeCtx());
  await flush();

  const kindSelect = page.querySelector('[data-focus-key="vigia-add-kind"]');
  assert.ok(kindSelect);
  kindSelect.focus();
  kindSelect.value = "ci";
  kindSelect.fire("change");

  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "vigia-add-kind",
    "focus stays on watcher type select after dependent fields redraw",
  );
  assert.ok(
    page.querySelector('[data-focus-key="vigia-add-target"]'),
    "dependent target input rendered below select",
  );
});

test("kanban.ts preserves focus on terminal toggles and restores focus on orbitBox/mailBox close and Escape", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "kanban_board") {
      return {
        cards: [
          {
            id: "k1",
            source: "whatsapp",
            column: "todo",
            title: "Ana",
            summary: "Ping",
            draft: "Ok",
            citations: [],
            ts: Date.now(),
            token: "t1",
          },
        ],
        columns: [],
        brain: null,
      };
    }
    if (cmd === "kanban_mail_accounts") {
      return { personal: "me@example.com", accounts: ["me@example.com"] };
    }
    if (cmd === "kanban_mail_cleanup") {
      return { groups: [], undo: null };
    }
    if (cmd === "orbit_board") {
      return {
        state: "notConfigured",
        root: null,
        createToken: null,
        cards: [],
      };
    }
    return undefined;
  };
  const page = root();
  document.body.append(page);
  await kanbanPage(page, makeCtx());
  await flush();

  // Terminal column toggle keeps focus across drawTerminalToggles
  const doneToggle = page.querySelector("[data-toggle-column]");
  assert.ok(doneToggle);
  const colName = doneToggle.getAttribute("data-toggle-column");
  doneToggle.focus();
  doneToggle.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-toggle-column"),
    colName,
    "terminal column toggle keeps focus after redraw",
  );

  // Orbit drawer: Close button and Escape return focus to orbitTrigger
  const orbitTrigger = page.querySelector('[data-drawer="orbit"]');
  assert.ok(orbitTrigger);
  orbitTrigger.focus();
  orbitTrigger.fire("click");
  const orbitBox = page.querySelector(".kb-orbit");
  assert.equal(orbitBox.hidden, false);
  const orbitClose = orbitBox
    .find("button")
    .find((b) => b.textContent === "Close");
  orbitClose.focus();
  orbitClose.fire("click");
  assert.equal(orbitBox.hidden, true);
  assert.equal(
    document.activeElement,
    orbitTrigger,
    "Orbit Close button returns focus to orbitTrigger",
  );

  orbitTrigger.fire("click");
  orbitBox.fire("keydown", { key: "Escape" });
  assert.equal(orbitBox.hidden, true);
  assert.equal(
    document.activeElement,
    orbitTrigger,
    "Orbit Escape returns focus to orbitTrigger",
  );

  // Mail drawer: Close button and Escape return focus to mailTrigger
  const mailTrigger = page.querySelector('[data-drawer="mail"]');
  assert.ok(mailTrigger);
  mailTrigger.focus();
  mailTrigger.fire("click");
  const mailBox = page.querySelector(".kb-mail");
  assert.equal(mailBox.hidden, false);
  const mailClose = mailBox
    .find("button")
    .find((b) => b.textContent === "Close");
  mailClose.focus();
  mailClose.fire("click");
  assert.equal(mailBox.hidden, true);
  assert.equal(
    document.activeElement,
    mailTrigger,
    "Mail Close button returns focus to mailTrigger",
  );

  mailTrigger.fire("click");
  mailBox.fire("keydown", { key: "Escape" });
  assert.equal(mailBox.hidden, true);
  assert.equal(
    document.activeElement,
    mailTrigger,
    "Mail Escape returns focus to mailTrigger",
  );
});

test("agenda.ts preserves focus across drawBar and drawPlan redraws and restores focus on plan close/Escape", async () => {
  const now = Date.now();
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "agenda_view") {
      return {
        fromMs: now - 86_400_000,
        toMs: now + 86_400_000,
        events: [],
        sources: [],
      };
    }
    if (cmd === "agenda_proposals") {
      return [];
    }
    if (cmd === "agenda_plan") {
      return {
        date: "2026-12-08",
        quiet: { startHour: 22, endHour: 8 },
        todoCount: 2,
        complete: true,
        leftOut: [],
        blocks: [
          {
            cardId: "c1",
            title: "Task One",
            startMs: Date.UTC(2026, 11, 8, 12, 0),
            endMs: Date.UTC(2026, 11, 8, 12, 30),
          },
          {
            cardId: "c2",
            title: "Task Two",
            startMs: Date.UTC(2026, 11, 8, 13, 0),
            endMs: Date.UTC(2026, 11, 8, 13, 30),
          },
        ],
      };
    }
    return undefined;
  };
  const page = root();
  document.body.append(page);
  await agendaPage(page, makeCtx());
  await flush();

  // drawBar preserves focus on clicked nav button
  const weekBtn = page.querySelector('[data-focus-key="agenda-mode-week"]');
  weekBtn.focus();
  weekBtn.fire("click");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "agenda-mode-week",
    "drawBar preserves focus on Week button",
  );

  // Open plan, shift block, verify focus stays on +15 button
  const planBtn = page.querySelector('[data-focus-key="agenda-plan"]');
  planBtn.focus();
  planBtn.fire("click");
  await flush();

  const plusBtn = page.querySelector('[data-focus-key="plan-block-0-plus"]');
  assert.ok(plusBtn);
  plusBtn.focus();
  plusBtn.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "plan-block-0-plus",
    "drawPlan preserves focus on +15 button",
  );

  // Escape in planBox closes plan and returns focus to Plan the day button
  const planBox = page.querySelector(".ag-plan");
  planBox.fire("keydown", { key: "Escape" });
  assert.equal(planBox.children.length, 0);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "agenda-plan",
    "Escape in planBox restores focus to Plan the day button",
  );
});

test("rotinas.ts preserves focus across desenharCorpo redraws on step reorder, remove, schedule, and weekday toggles", async () => {
  setLanguage("pt-BR");
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "rotinas_view") {
      return {
        rotinas: [],
        propostas: [],
        ferramentas: [
          {
            id: "ping",
            descricao: "Ping",
            risco: "low",
            esquema: { type: "object", properties: {} },
          },
          {
            id: "bloquear_tela",
            descricao: "Lock",
            risco: "medium",
            esquema: { type: "object", properties: {} },
          },
        ],
        vigias: [],
        maxNome: 80,
        maxPassos: 10,
      };
    }
    return undefined;
  };
  const page = root();
  document.body.append(page);
  await rotinasPage(page, makeCtx());
  await flush();

  // Open new routine builder
  const newBtn = page
    .find("button")
    .find((b) => b.textContent === "Nova rotina");
  assert.ok(newBtn);
  newBtn.fire("click");

  // Switch schedule to "Dias da semana" (segmented button with data-value="semana")
  const semanaBtn = page.querySelector('[data-value="semana"]');
  assert.ok(semanaBtn);
  semanaBtn.focus();
  semanaBtn.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-value"),
    "semana",
    "schedule segmented button keeps focus after desenharCorpo",
  );

  // Toggle weekday button
  const dia2 = page.querySelector('[data-focus-key="rotina-dia-2"]');
  assert.ok(dia2);
  dia2.focus();
  dia2.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "rotina-dia-2",
    "weekday toggle keeps focus after desenharCorpo",
  );
});

test("ajudantes.ts keeps focus on helper and Autonomous switches after listBox redraw", async () => {
  let repos = [
    {
      repo: "owner/repo",
      revisor: false,
      triagem: false,
      consertaCi: false,
      autonomo: false,
    },
  ];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "github_conta_estado")
      return { fonte: "nenhuma", gh: "ausente", login: null, erro: null };
    if (cmd === "ajudantes_listar") return repos;
    if (cmd === "ajudantes_gravar") {
      repos = repos.map((r) => (r.repo === args.config.repo ? args.config : r));
      return repos;
    }
    if (cmd === "ajudantes_pastas") return { pastas: [] };
    return undefined;
  };
  const page = root();
  document.body.append(page);
  await ajudantesPage(page, makeCtx());
  await flush();

  const revisorSw = page.querySelector(
    '[data-focus-key="ajudante-owner/repo-revisor"]',
  );
  assert.ok(revisorSw);
  revisorSw.focus();
  revisorSw.fire("click");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "ajudante-owner/repo-revisor",
    "helper switch keeps focus after save() -> show() -> draw()",
  );

  const autoSw = page.querySelector(
    '[data-focus-key="ajudante-owner/repo-autonomo"]',
  );
  assert.ok(autoSw);
  autoSw.focus();
  autoSw.fire("click");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "ajudante-owner/repo-autonomo",
    "Autonomous switch keeps focus after save() -> show() -> draw()",
  );
});

test("dictation.ts moves focus into inline correction panel and restores focus to trigger on Cancel and Escape", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "flow_history") {
      return [
        {
          id: "e1",
          text: "hello world",
          date: Date.now(),
          app: null,
          words: 2,
          seconds: 1,
        },
      ];
    }
    return undefined;
  };
  const page = root();
  document.body.append(page);
  const status = {
    prefs: { enabled: true, key: "right_ctrl", keepDays: 30, mic: "" },
    models: { parakeet: { state: "ready" }, downloadMb: 700 },
    mics: [],
    keys: "ok",
    platform: "windows",
  };
  const ctx = {
    ...makeCtx(),
    status,
    refresh: async () => status,
    setPrefs: async () => {},
  };
  await dictationPage(page, ctx);
  await tick();

  const trigger = page.querySelector('[data-focus-key="dictation-correct-e1"]');
  assert.ok(trigger);
  trigger.focus();
  trigger.fire("click");
  assert.equal(
    document.activeElement.id,
    "hub-correct-heard-e1",
    "opening inline correction focuses first input",
  );

  // Cancel button returns focus to trigger
  const cancelBtn = page
    .find("button")
    .find((b) => b.textContent === "Cancelar");
  assert.ok(cancelBtn);
  cancelBtn.focus();
  cancelBtn.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "dictation-correct-e1",
    "Cancel returns focus to Corrigir trigger",
  );

  // Escape on any control inside panel returns focus to trigger
  document.activeElement.fire("click");
  const panel = page.querySelector('[data-purpose="inline-correction-panel"]');
  assert.ok(panel);
  panel.fire("keydown", { key: "Escape" });
  assert.equal(
    page.querySelector('[data-purpose="inline-correction-panel"]'),
    null,
  );
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "dictation-correct-e1",
    "Escape returns focus to Corrigir trigger",
  );
  ctx.onLeave?.();
});

test("avisos.ts restores focus to trigger buttons on Cancel and Escape in feedbackSlot and draftSlot", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "proativo_view") {
      return {
        avisos: [
          {
            id: "espera:c1:m1",
            kind: "waiting",
            sub: "",
            atMs: 1,
            name: "Ana",
            text: "Tudo bem?",
            hasDraft: true,
            promiseId: "",
          },
        ],
        held: [],
        promises: [
          {
            id: "p1",
            name: "Ana",
            date: "2026-12-11",
            why: null,
            state: "open",
            said: "Te mando amanhã",
            context: [],
          },
        ],
        chats: [],
        quietStart: 22,
        quietEnd: 7,
        isQuiet: false,
        autoPaused: false,
        defaultHours: 4,
        groupHours: 2,
        brain: "ok",
      };
    }
    return undefined;
  };
  const page = root();
  document.body.append(page);
  await avisosPage(page, makeCtx());
  await flush();

  // feedbackSlot: Cancel & Escape return focus to "Não foi útil"
  const notUsefulBtn = page
    .find("button")
    .find((b) => b.textContent === "Não foi útil");
  assert.ok(notUsefulBtn);
  notUsefulBtn.focus();
  notUsefulBtn.fire("click");
  assert.equal(notUsefulBtn.getAttribute("aria-expanded"), "true");
  const cancelFeedback = page
    .find("button")
    .find((b) => b.textContent === "Cancel");
  assert.ok(cancelFeedback);
  cancelFeedback.fire("click");
  assert.equal(notUsefulBtn.getAttribute("aria-expanded"), "false");
  assert.equal(
    document.activeElement,
    notUsefulBtn,
    "feedbackSlot Cancel restores focus to trigger",
  );

  notUsefulBtn.fire("click");
  document.activeElement.fire("keydown", { key: "Escape" });
  assert.equal(notUsefulBtn.getAttribute("aria-expanded"), "false");
  assert.equal(
    document.activeElement,
    notUsefulBtn,
    "feedbackSlot Escape restores focus to trigger",
  );

  // draftSlot: Cancel & Escape return focus to "Make it a task"
  const makeTaskBtn = page
    .find("button")
    .find((b) => b.textContent === "Make it a task");
  assert.ok(makeTaskBtn);
  makeTaskBtn.focus();
  makeTaskBtn.fire("click");
  assert.equal(makeTaskBtn.getAttribute("aria-expanded"), "true");
  const cancelDraft = page
    .find("button")
    .find((b) => b.textContent === "Cancel");
  assert.ok(cancelDraft);
  cancelDraft.fire("click");
  assert.equal(makeTaskBtn.getAttribute("aria-expanded"), "false");
  assert.equal(
    document.activeElement,
    makeTaskBtn,
    "draftSlot Cancel restores focus to trigger",
  );

  makeTaskBtn.fire("click");
  document.activeElement.fire("keydown", { key: "Escape" });
  assert.equal(makeTaskBtn.getAttribute("aria-expanded"), "false");
  assert.equal(
    document.activeElement,
    makeTaskBtn,
    "draftSlot Escape restores focus to trigger",
  );
});

test("redrawPreservingFocus, createInlineEditorScope, and createDraftDiscardConfirm manage focus and Escape", async () => {
  // 1. redrawPreservingFocus clears container, restores by data-focus-key, uses fallback when empty, and is a no-op outside
  const box = root();
  const fallbackBtn = h("button", { type: "button", text: "Fallback" });
  const outsideBtn = h("button", { type: "button", text: "Outside" });
  document.body.append(box, fallbackBtn, outsideBtn);

  redrawPreservingFocus(box, () => {
    box.append(
      h("button", { type: "button", "data-focus-key": "k1", text: "One" }),
      h("button", { type: "button", "data-focus-key": "k2", text: "Two" }),
    );
  });
  box.querySelector('[data-focus-key="k2"]').focus();
  redrawPreservingFocus(box, () => {
    box.append(
      h("button", { type: "button", "data-focus-key": "k2", text: "Two" }),
      h("button", { type: "button", "data-focus-key": "k1", text: "One" }),
    );
  });
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "k2",
    "redrawPreservingFocus restores active control by data-focus-key",
  );

  redrawPreservingFocus(box, () => {}, { fallback: () => fallbackBtn });
  assert.equal(
    document.activeElement,
    fallbackBtn,
    "redrawPreservingFocus moves focus to fallback when container becomes empty",
  );

  outsideBtn.focus();
  redrawPreservingFocus(box, () => {
    box.append(h("button", { type: "button", text: "New" }));
  });
  assert.equal(
    document.activeElement,
    outsideBtn,
    "redrawPreservingFocus never steals focus from outside container",
  );

  // 2. createInlineEditorScope focuses first control, handles container Escape, supports rebind, and restores trigger
  const host = root();
  const triggerBtn = h("button", {
    type: "button",
    "data-focus-key": "edit-trigger",
    text: "Edit",
  });
  const editor = h("div", { class: "inline-ed" });
  const firstInput = h("input", { type: "text" });
  const saveBtn = h("button", { type: "button", text: "Save" });
  editor.append(firstInput, saveBtn);
  host.append(triggerBtn, editor);
  document.body.append(host);

  const scope = createInlineEditorScope();
  triggerBtn.focus();
  let escaped = 0;
  scope.open({
    container: editor,
    triggerFocusKey: "edit-trigger",
    focusRoot: host,
    onEscape: () => {
      escaped += 1;
      scope.close(true);
    },
  });
  assert.equal(
    document.activeElement,
    firstInput,
    "createInlineEditorScope focuses first control on open",
  );
  saveBtn.focus();
  saveBtn.fire("keydown", { key: "Escape" });
  assert.equal(
    escaped,
    1,
    "container-level Escape fires from any child control",
  );
  assert.equal(
    document.activeElement,
    triggerBtn,
    "closing inline editor restores focus to trigger by data-focus-key",
  );

  // 3. createDraftDiscardConfirm focuses safe keep button on mount and handles Escape
  const confirmHost = root();
  document.body.append(confirmHost);
  let kept = 0;
  let discarded = 0;
  const confirmEl = createDraftDiscardConfirm(
    "Descartar rascunho?",
    "Manter",
    "Descartar",
    () => {
      kept += 1;
    },
    () => {
      discarded += 1;
    },
    { host: confirmHost },
  );
  const keepBtn = confirmEl.querySelector('[data-draft-keep="true"]');
  assert.ok(keepBtn);
  assert.equal(
    document.activeElement,
    keepBtn,
    "createDraftDiscardConfirm focuses safe keep button on mount",
  );
  keepBtn.fire("keydown", { key: "Escape" });
  assert.equal(kept, 1, "Escape on discard confirm triggers onKeep");
  assert.equal(discarded, 0);
});

test("avisos.ts preserves focus across notice actions, settings changes, and proativo-changed without stealing external focus", async () => {
  let state = {
    avisos: [
      {
        id: "espera:c1:m1",
        kind: "waiting",
        sub: "",
        atMs: 1,
        name: "Ana",
        text: "Tudo bem?",
        hasDraft: false,
        promiseId: "",
      },
      {
        id: "espera:c2:m2",
        kind: "waiting",
        sub: "",
        atMs: 2,
        name: "Bia",
        text: "Oi!",
        hasDraft: false,
        promiseId: "",
      },
    ],
    held: [
      {
        id: "held:1",
        kind: "waiting",
        sub: "",
        atMs: 3,
        name: "Carlos",
        text: "Retido",
        hasDraft: false,
        promiseId: "",
      },
    ],
    promises: [
      {
        id: "p1",
        name: "Ana",
        date: "2026-12-11",
        why: null,
        state: "open",
        said: "Te mando amanhã",
        context: [],
      },
    ],
    chats: [{ chatId: "c1", name: "Ana", hours: 4 }],
    quietStart: 22,
    quietEnd: 7,
    isQuiet: false,
    autoPaused: true,
    defaultHours: 4,
    groupHours: 2,
    followupDays: 3,
    defaultFollowupDays: 3,
    brain: "ok",
    rules: [],
  };

  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "proativo_view") return state;
    if (cmd === "proativo_retomar") {
      state = { ...state, autoPaused: false };
      return state;
    }
    if (cmd === "proativo_feedback" || cmd === "proativo_dispensar") {
      state = {
        ...state,
        avisos: state.avisos.filter((a) => a.id !== args.id),
      };
      return state;
    }
    if (cmd === "proativo_liberar_retido") {
      state = { ...state, held: state.held.filter((a) => a.id !== args.id) };
      return state;
    }
    if (cmd === "proativo_set_followup_days") {
      state = { ...state, followupDays: args.days };
      return state;
    }
    if (cmd === "proativo_limit") {
      state = {
        ...state,
        chats: state.chats.map((c) =>
          c.chatId === args.chatId ? { ...c, hours: args.hours } : c,
        ),
      };
      return state;
    }
    return undefined;
  };

  const page = root();
  const outside = h("button", { type: "button", text: "Outside" });
  document.body.append(page, outside);
  const ctx = makeCtx();
  await avisosPage(page, ctx);
  await flush();

  // 1. Clicking "Turn back on" in pausedBox hides pausedBox and falls back into noticesBox
  const resumeBtn = page.querySelector('[data-focus-key="aviso-auto-resume"]');
  assert.ok(resumeBtn);
  resumeBtn.focus();
  resumeBtn.fire("click");
  await flush();
  assert.notEqual(
    document.activeElement,
    document.body,
    "resuming auto-paused notices does not drop focus to document.body",
  );

  // 2. Acting on first notice keeps focus inside noticesBox on remaining notice
  const usefulBtn = page.querySelector(
    '[data-focus-key="aviso-espera:c1:m1-useful"]',
  );
  assert.ok(usefulBtn);
  usefulBtn.focus();
  usefulBtn.fire("click");
  await flush();
  assert.notEqual(
    document.activeElement,
    document.body,
    "acting on notice preserves focus inside noticesBox",
  );
  assert.ok(
    document.activeElement.getAttribute("data-focus-key")?.startsWith("aviso-"),
    "focus moves to sibling notice control",
  );

  // 3. Releasing last held notice falls back out of hidden heldBox without dropping to body
  const releaseBtn = page.querySelector(
    '[data-focus-key="aviso-held-held:1-release"]',
  );
  assert.ok(releaseBtn);
  releaseBtn.focus();
  releaseBtn.fire("click");
  await flush();
  assert.notEqual(
    document.activeElement,
    document.body,
    "releasing last held notice falls back to another container control",
  );

  // 4. Changing follow-up days and waiting limit keeps focus on the active setting control
  const followupInput = page.querySelector(
    '[data-focus-key="avisos-followup-days"]',
  );
  assert.ok(followupInput);
  followupInput.focus();
  followupInput.value = "5";
  followupInput.fire("change");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "avisos-followup-days",
    "changing follow-up days keeps focus on follow-up input",
  );

  const limitInput = page.querySelector('[data-focus-key="avisos-limit-c1"]');
  assert.ok(limitInput);
  limitInput.focus();
  limitInput.value = "6";
  limitInput.fire("change");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "avisos-limit-c1",
    "changing waiting limit keeps focus on limit input",
  );

  // 5. Background proativo-changed event never steals external focus
  outside.focus();
  emit("proativo-changed", {});
  await flush();
  assert.equal(
    document.activeElement,
    outside,
    "background proativo-changed never steals focus from external control",
  );

  ctx.onLeave?.();
});

test("rotinas.ts focuses builder on open, focuses keep button on dirty discard confirm, handles Escape, and restores trigger focus on close", async () => {
  setLanguage("pt-BR");
  const rotinas = [
    {
      id: "r1",
      nome: "Bom dia",
      aprovada: true,
      impressao: "imp1",
      erro: null,
      horario: null,
      vigia: null,
      ultima: null,
      passos: [
        {
          ferramenta: "ping",
          descricao: "Ping",
          risco: "low",
          argumentos: {},
          previa: null,
        },
      ],
    },
  ];
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "rotinas_view") {
      return {
        rotinas,
        propostas: [],
        ferramentas: [
          {
            id: "ping",
            descricao: "Ping",
            risco: "low",
            esquema: { type: "object", properties: {} },
          },
        ],
        vigias: [],
        maxNome: 80,
        maxPassos: 10,
      };
    }
    return undefined;
  };
  const page = root();
  document.body.append(page);
  const ctx = makeCtx();
  await rotinasPage(page, ctx);
  await flush();

  // 1. Clicking Edit focuses the first builder field (rotina-form-name)
  const editBtn = page.querySelector('[data-focus-key="rotina-r1-edit"]');
  assert.ok(editBtn);
  editBtn.focus();
  editBtn.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "rotina-form-name",
    "clicking Edit moves focus to first builder field",
  );

  // 2. Dirtying the draft and clicking Cancel focuses the safe keep button
  const nameInput = document.activeElement;
  nameInput.value = "Bom dia alterado";
  nameInput.fire("input");
  const cancelBtn = page.querySelector('[data-focus-key="rotina-form-cancel"]');
  assert.ok(cancelBtn);
  cancelBtn.focus();
  cancelBtn.fire("click");
  const keepBtn = page.querySelector('[data-draft-keep="true"]');
  assert.ok(keepBtn);
  assert.equal(
    document.activeElement,
    keepBtn,
    "cancelling a dirty draft moves focus to safe keep button",
  );

  // 3. Pressing Escape on the discard confirmation keeps editing (closes confirm strip, keeps form open)
  keepBtn.fire("keydown", { key: "Escape" });
  assert.equal(
    page.querySelector('[data-draft-keep="true"]'),
    null,
    "Escape dismisses discard confirmation strip",
  );
  assert.ok(
    page.querySelector('[data-focus-key="rotina-form-name"]'),
    "Escape keeps the builder open",
  );

  // 4. Confirming discard closes formBox and restores focus to triggering Edit button
  page.querySelector('[data-focus-key="rotina-form-cancel"]').fire("click");
  const discardBtn = page.querySelector(
    '[data-focus-key="draft-discard-confirm"]',
  );
  assert.ok(discardBtn);
  discardBtn.fire("click");
  assert.equal(
    page.querySelector('[data-focus-key="rotina-form-name"]'),
    null,
    "discarding closes formBox",
  );
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "rotina-r1-edit",
    "closing builder restores focus to triggering Edit button",
  );

  // 5. Clicking New routine focuses builder field, and Escape on clean form restores focus to New routine
  const newBtn = page.querySelector('[data-focus-key="rotina-new"]');
  assert.ok(newBtn);
  newBtn.focus();
  newBtn.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "rotina-form-name",
    "clicking New routine focuses first builder field",
  );
  document.activeElement.fire("keydown", { key: "Escape" });
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "rotina-new",
    "Escape on clean builder restores focus to New routine trigger",
  );

  ctx.onLeave?.();
});

test("clima.ts preserves focus on unit toggle, moves focus to search input on Desligar and Escolher", async () => {
  let config = {
    city: { name: "Curitiba", region: "PR", lat: -25.4, lon: -49.2 },
    unit: "c",
  };
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "clima_estado") return config;
    if (cmd === "clima_unidade") {
      config = { ...config, unit: args.unit };
      return config;
    }
    if (cmd === "clima_desligar") {
      config = { ...config, city: null };
      return config;
    }
    if (cmd === "clima_buscar") {
      return [
        { name: "Recife", region: "PE", latitude: -8.05, longitude: -34.9 },
      ];
    }
    if (cmd === "clima_escolher") {
      config = { city: args.city, unit: args.unit ?? "c" };
      return config;
    }
    if (cmd === "clima_ler") {
      return { temp: 22, icon: "sun", label: "Sol", days: [] };
    }
    return undefined;
  };
  const page = root();
  document.body.append(page);
  const ctx = makeCtx();
  await climaPage(page, ctx);
  await flush();

  // 1. Toggling °F keeps focus on clima-unit-f
  const unitF = page.querySelector('[data-focus-key="clima-unit-f"]');
  assert.ok(unitF);
  unitF.focus();
  unitF.fire("click");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "clima-unit-f",
    "toggling °F keeps focus on °F button after synchronous redraw",
  );

  // 2. Clicking Desligar moves focus to the city search input
  const searchInput = page.find("INPUT")[0];
  assert.ok(searchInput);
  const offBtn = page.querySelector('[data-focus-key="clima-off"]');
  assert.ok(offBtn);
  offBtn.focus();
  offBtn.fire("click");
  await flush();
  assert.equal(
    document.activeElement,
    searchInput,
    "clicking Desligar moves focus to city search input",
  );

  // 3. Searching and clicking Escolher moves focus out of hidden results to search input
  const origSetTimeout = window.setTimeout;
  const origClearTimeout = window.clearTimeout;
  window.setTimeout = (fn) => {
    fn();
    return 1;
  };
  window.clearTimeout = () => {};
  try {
    searchInput.value = "Recife";
    searchInput.fire("input");
  } finally {
    window.setTimeout = origSetTimeout;
    window.clearTimeout = origClearTimeout;
  }
  await flush();

  const chooseBtn = page.querySelector('[data-focus-key="clima-result-0"]');
  assert.ok(chooseBtn);
  chooseBtn.focus();
  chooseBtn.fire("click");
  await flush();
  assert.equal(
    document.activeElement,
    searchInput,
    "clicking Escolher moves focus out of hidden results to city search input",
  );

  ctx.onLeave?.();
});

test("ajudantes.ts keeps focus inside addBox when adding via repo chip, Add button, or Enter", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "github_conta_estado")
      return { fonte: "gh", gh: "ok", login: "tester", erro: null };
    if (cmd === "github_conta_repos") return ["owner/only-chip"];
    if (cmd === "ajudantes_listar") return [];
    if (cmd === "ajudantes_pastas")
      return { sessoes: [], associacoes: [], semPasta: [] };
    return undefined;
  };
  const page = root();
  document.body.append(page);
  const ctx = makeCtx();
  await ajudantesPage(page, ctx);
  await flush();

  // 1. Clicking the only repo chip removes it and falls back to addInput
  const chip = page.querySelector(
    '[data-focus-key="ajudantes-repo-chip-owner/only-chip"]',
  );
  assert.ok(chip);
  chip.focus();
  chip.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "ajudantes-add-input",
    "clicking last repo chip falls back to addInput",
  );

  // 2. Pressing Enter in addInput keeps focus on addInput
  const addInput = document.activeElement;
  addInput.value = "owner/via-enter";
  addInput.fire("input");
  addInput.fire("keydown", { key: "Enter" });
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "ajudantes-add-input",
    "pressing Enter keeps focus on addInput",
  );

  // 3. Clicking Add button keeps focus on Add button inside addBox
  const input2 = page.querySelector('[data-focus-key="ajudantes-add-input"]');
  input2.value = "owner/via-button";
  input2.fire("input");
  const addBtn = page.querySelector('[data-focus-key="ajudantes-add-btn"]');
  assert.ok(addBtn);
  addBtn.focus();
  addBtn.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "ajudantes-add-btn",
    "clicking Add button keeps focus on Add button",
  );

  ctx.onLeave?.();
});

test("vigia.ts handles container-level Escape in .vg-edit-row for message and ci watchers and restores focus to edit trigger", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "vigia_view") {
      return {
        summaryOn: false,
        summaryHour: 8,
        summaryMin: 0,
        summaryDay: "",
        beforeOn: false,
        ownChat: true,
        vigias: [
          {
            id: "w-msg",
            kind: "message",
            target: "Ana",
            targetId: "c1",
            intervalMin: 5,
            enabled: true,
            offByFailures: false,
            history: [],
          },
          {
            id: "w-ci",
            kind: "ci",
            target: "owner/repo",
            targetId: "",
            intervalMin: 10,
            enabled: true,
            offByFailures: false,
            history: [],
          },
        ],
        chats: [
          { chatId: "c1", name: "Ana" },
          { chatId: "c2", name: "Bia" },
        ],
        recent: [],
        latestSummary: null,
        recentAlerts: [],
        recentBefores: [],
        maxVigias: 12,
        minInterval: 1,
        maxInterval: 1440,
        defaults: { message: 5, mail: 5, ci: 10, taskToday: 30, quota: 15 },
        running: true,
      };
    }
    return undefined;
  };
  const page = root();
  document.body.append(page);
  const ctx = makeCtx();
  await vigiaPage(page, ctx);
  await flush();

  // 1. Message watcher: Edit focuses chatSelect, Escape on chatSelect cancels and restores focus to vigia-w-msg-edit
  const msgEditBtn = page.querySelector('[data-focus-key="vigia-w-msg-edit"]');
  assert.ok(msgEditBtn);
  msgEditBtn.focus();
  msgEditBtn.fire("click");
  const editRow = page.querySelector(".vg-edit-row");
  assert.ok(editRow);
  const chatSelect = editRow.find("SELECT")[0];
  assert.ok(chatSelect);
  assert.equal(
    document.activeElement,
    chatSelect,
    "opening message watcher editor focuses chatSelect",
  );
  chatSelect.fire("keydown", { key: "Escape" });
  assert.equal(page.querySelector(".vg-edit-row"), null);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "vigia-w-msg-edit",
    "Escape on message watcher chatSelect restores focus to vigia-w-msg-edit",
  );

  // 2. Message watcher: Escape on Save button inside .vg-edit-row also cancels and restores trigger focus
  document.activeElement.fire("click");
  const saveBtn = page
    .querySelector(".vg-edit-row")
    .find("BUTTON")
    .find((b) => b.textContent === "Save");
  assert.ok(saveBtn);
  saveBtn.focus();
  saveBtn.fire("keydown", { key: "Escape" });
  assert.equal(page.querySelector(".vg-edit-row"), null);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "vigia-w-msg-edit",
    "Escape on Save button inside .vg-edit-row restores focus to vigia-w-msg-edit",
  );

  // 3. CI watcher: Edit focuses input, Escape cancels and restores focus to vigia-w-ci-edit
  const ciEditBtn = page.querySelector('[data-focus-key="vigia-w-ci-edit"]');
  assert.ok(ciEditBtn);
  ciEditBtn.focus();
  ciEditBtn.fire("click");
  const ciInput = page.querySelector(".vg-edit-row").find("INPUT")[0];
  assert.ok(ciInput);
  assert.equal(
    document.activeElement,
    ciInput,
    "opening ci watcher editor focuses text input",
  );
  ciInput.fire("keydown", { key: "Escape" });
  assert.equal(page.querySelector(".vg-edit-row"), null);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "vigia-w-ci-edit",
    "Escape on ci watcher input restores focus to vigia-w-ci-edit",
  );

  ctx.onLeave?.();
});

test("static redraw guard: Hub pages must not call raw clear() on interactive containers outside focus-preserving wrappers", () => {
  const pagesDir = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "src",
    "hub",
    "pages",
  );
  // Pre-existing untouched pages tracked outside this migration scope.
  // Never add newly created or migrated pages here; wrap redraws in
  // `redrawPreservingFocus` / `preserveFocusAroundRedraw` or annotate
  // non-interactive slots with `// focus-guard: allow (...)`.
  const LEGACY_EXEMPT_PAGES = new Set([
    "actioncards.ts",
    "agenda.ts",
    "contas-agentes.ts",
    "dictation.ts",
    "flowsettings.ts",
    "insights.ts",
    "kanban.ts",
    "mail.ts",
    "memoria.ts",
    "missoes.ts",
    "notes.ts",
    "onboarding.ts",
    "propostas.ts",
    "styles.ts",
    "tasks.ts",
    "voice.ts",
    "words.ts",
  ]);

  const violations = [];
  for (const file of readdirSync(pagesDir)
    .filter((f) => f.endsWith(".ts"))
    .sort()) {
    if (LEGACY_EXEMPT_PAGES.has(file)) continue;
    const src = readFileSync(join(pagesDir, file), "utf8");
    const lines = src.split(/\r?\n/);
    let pendingWrapper = false;
    let braceDepth = 0;
    const wrapperEndDepths = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const code = line.replace(/\/\/.*$/, "");
      if (
        /\b(?:preserveFocusAroundRedraw|redrawPreservingFocus)\s*\(/.test(code)
      ) {
        pendingWrapper = true;
      }
      const opens = (code.match(/\{/g) || []).length;
      const closes = (code.match(/\}/g) || []).length;
      if (pendingWrapper && opens > 0) {
        wrapperEndDepths.push(braceDepth);
        pendingWrapper = false;
      }
      const prev = i > 0 ? lines[i - 1] : "";
      const hasAllow =
        /focus-guard:\s*allow/.test(line) || /focus-guard:\s*allow/.test(prev);
      if (
        /(?<![.\w])clear\s*\(/.test(code) &&
        wrapperEndDepths.length === 0 &&
        !hasAllow
      ) {
        violations.push(`${file}:${i + 1}: ${line.trim()}`);
      }
      braceDepth += opens - closes;
      while (
        wrapperEndDepths.length > 0 &&
        braceDepth <= wrapperEndDepths[wrapperEndDepths.length - 1]
      ) {
        wrapperEndDepths.pop();
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found raw clear() calls outside focus-preserving wrappers:\n${violations.join("\n")}`,
  );
});
