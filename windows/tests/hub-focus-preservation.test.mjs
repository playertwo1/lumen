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
const {
  preserveFocusAroundRedraw,
  redrawPreservingFocus,
  setBusyButtonState,
  trapFocus,
} = await import("../src/views/a11y.ts");
const { button, confirmSwitchCard, createInlineEditorScope } = await import(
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
const { mailRulesPage } = await import("../src/hub/pages/mail.ts");
const { memoriaSecao } = await import("../src/hub/pages/memoria.ts");
const { notesPage } = await import("../src/hub/pages/notes.ts");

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

test("navegacaoweb.ts keeps focus on aria-disabled busy buttons and guards duplicate clicks", async () => {
  const outside = document.createElement("button");
  outside.textContent = "Outside";
  document.body.append(outside);

  // 1. Browser launch button (nw-open-browser) in donoCard()
  {
    let resolveOpen;
    let rejectOpen;
    let openCalls = 0;
    let resolveDiag;
    let resolveNav;
    internals.invoke = async (cmd) => {
      if (cmd.startsWith("plugin:")) return undefined;
      if (cmd === "web_config") {
        return {
          ligado: true,
          dominios: [],
          todosSites: false,
          navegador: "janela_propria",
        };
      }
      if (cmd === "web_diagnostico") {
        return new Promise((r) => {
          resolveDiag = r;
        });
      }
      if (cmd === "web_navegador") {
        return new Promise((r) => {
          resolveNav = r;
        });
      }
      if (cmd === "web_abrir_navegador") {
        openCalls++;
        return new Promise((resolve, reject) => {
          resolveOpen = resolve;
          rejectOpen = reject;
        });
      }
      return undefined;
    };

    const page = root();
    const ctx = makeCtx();
    document.body.append(page);
    await navegacaoWebPage(page, ctx);

    // Background redraws do not steal focus when activeElement is outside
    outside.focus();
    resolveNav({
      escolhido: "janela_propria",
      instalados: ["chrome"],
      depuracao: false,
    });
    resolveDiag({ estado: "pronto", versao: "1.0", aberto: false });
    await flush();
    assert.equal(
      document.activeElement,
      outside,
      "donoCard: background navegador/diagnostico redraws leave outside focus untouched",
    );

    // Focus and activate browser launch button, then simulate error
    const openBtn = page.querySelector('[data-focus-key="nw-open-browser"]');
    assert.ok(openBtn, "nw-open-browser button is rendered");
    openBtn.focus();
    openBtn.fire("click");
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "nw-open-browser",
      "nw-open-browser keeps focus while busy",
    );
    assert.equal(
      document.activeElement.hasAttribute("disabled"),
      false,
      "nw-open-browser does not set native disabled",
    );
    assert.equal(
      document.activeElement.getAttribute("aria-disabled"),
      "true",
      "nw-open-browser exposes aria-disabled='true' while busy",
    );
    assert.equal(
      document.activeElement.getAttribute("aria-busy"),
      "true",
      "nw-open-browser exposes aria-busy='true' while busy",
    );
    // Duplicate click while busy is ignored
    document.activeElement.fire("click");
    assert.equal(
      openCalls,
      1,
      "nw-open-browser ignores duplicate clicks while busy",
    );

    // Error keeps focus on button and clears busy state
    rejectOpen("Browser launch failed");
    await flush();
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "nw-open-browser",
      "nw-open-browser retains focus after error",
    );
    assert.equal(
      document.activeElement.getAttribute("aria-disabled"),
      null,
      "nw-open-browser clears aria-disabled after error",
    );
    assert.equal(
      document.activeElement.getAttribute("aria-busy"),
      null,
      "nw-open-browser clears aria-busy after error",
    );

    // Success removes launch button (aberto: true); focus falls back inside page container
    document.activeElement.fire("click");
    assert.equal(openCalls, 2);
    resolveOpen(true);
    await flush();
    assert.equal(
      page.querySelector('[data-focus-key="nw-open-browser"]'),
      null,
      "nw-open-browser is removed once browser is open",
    );
    assert.ok(
      page.contains(document.activeElement),
      "focus falls back inside page container when nw-open-browser is removed",
    );
    ctx.onLeave?.();
  }

  // 2. Debugging page button (nw-open-debug) in navegadorCard()
  {
    let resolveDebug;
    let rejectDebug;
    let debugCalls = 0;
    internals.invoke = async (cmd) => {
      if (cmd.startsWith("plugin:")) return undefined;
      if (cmd === "web_config") {
        return {
          ligado: true,
          dominios: [],
          todosSites: false,
          navegador: "chrome",
        };
      }
      if (cmd === "web_diagnostico") {
        return { estado: "pronto", versao: "1.0", aberto: false };
      }
      if (cmd === "web_navegador") {
        return {
          escolhido: "chrome",
          instalados: ["chrome"],
          depuracao: false,
        };
      }
      if (cmd === "web_abrir_inspecao") {
        debugCalls++;
        return new Promise((resolve, reject) => {
          resolveDebug = resolve;
          rejectDebug = reject;
        });
      }
      return undefined;
    };

    const page = root();
    const ctx = makeCtx();
    document.body.append(page);
    await navegacaoWebPage(page, ctx);
    await flush();

    const debugBtn = page.querySelector('[data-focus-key="nw-open-debug"]');
    assert.ok(debugBtn, "nw-open-debug button is rendered");
    debugBtn.focus();
    debugBtn.fire("click");
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "nw-open-debug",
      "nw-open-debug keeps focus while busy",
    );
    assert.equal(
      document.activeElement.hasAttribute("disabled"),
      false,
      "nw-open-debug does not set native disabled",
    );
    assert.equal(
      document.activeElement.getAttribute("aria-disabled"),
      "true",
      "nw-open-debug exposes aria-disabled='true' while busy",
    );
    assert.equal(
      document.activeElement.getAttribute("aria-busy"),
      "true",
      "nw-open-debug exposes aria-busy='true' while busy",
    );
    document.activeElement.fire("click");
    assert.equal(
      debugCalls,
      1,
      "nw-open-debug ignores duplicate clicks while busy",
    );

    resolveDebug(undefined);
    await flush();
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "nw-open-debug",
      "nw-open-debug retains focus after completion",
    );
    assert.equal(document.activeElement.getAttribute("aria-disabled"), null);
    assert.equal(document.activeElement.getAttribute("aria-busy"), null);

    // Error also retains focus and clears busy attributes
    document.activeElement.fire("click");
    assert.equal(debugCalls, 2);
    rejectDebug("Inspection failed");
    await flush();
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "nw-open-debug",
      "nw-open-debug retains focus after error",
    );
    assert.equal(document.activeElement.getAttribute("aria-disabled"), null);
    assert.equal(document.activeElement.getAttribute("aria-busy"), null);
    ctx.onLeave?.();
  }

  // 3. Firefox setup buttons (nw-firefox-*) in firefoxPartes()
  {
    let estado = "desligado";
    let pendingCmd = null;
    const deferred = {};
    const counts = {
      web_firefox_estado: 0,
      web_firefox_conectar: 0,
      web_firefox_instalar: 0,
      web_firefox_permitir: 0,
    };
    const hold = (cmd) =>
      new Promise((resolve, reject) => {
        deferred[cmd] = { resolve, reject };
      });

    internals.invoke = async (cmd) => {
      if (cmd.startsWith("plugin:")) return undefined;
      if (cmd === "web_config") {
        return {
          ligado: true,
          dominios: ["exemplo.com"],
          todosSites: false,
          navegador: "firefox",
        };
      }
      if (cmd === "web_diagnostico") {
        return { estado: "ausente", versao: null, aberto: false };
      }
      if (cmd === "web_navegador") {
        return {
          escolhido: "firefox",
          instalados: ["firefox"],
          depuracao: false,
        };
      }
      if (cmd in counts) counts[cmd]++;
      if (cmd === pendingCmd) return hold(cmd);
      if (cmd === "web_firefox_estado") return estado;
      return undefined;
    };

    const page = root();
    const ctx = makeCtx();
    document.body.append(page);

    // Hold initial verificarFirefox() to verify background redraw does not steal focus
    pendingCmd = "web_firefox_estado";
    outside.focus();
    await navegacaoWebPage(page, ctx);
    assert.equal(
      document.activeElement,
      outside,
      "initial verificarFirefox() busy redraw leaves outside focus untouched",
    );
    pendingCmd = null;
    deferred.web_firefox_estado.resolve("desligado");
    await flush();
    assert.equal(
      document.activeElement,
      outside,
      "initial verificarFirefox() completion leaves outside focus untouched",
    );

    // 3a. verificar keeps focus while busy and after completion, and ignores duplicate/sibling clicks
    pendingCmd = "web_firefox_estado";
    const verifyBtn = page.querySelector(
      '[data-focus-key="nw-firefox-verificar"]',
    );
    assert.ok(verifyBtn, "nw-firefox-verificar button is rendered");
    const estadoBefore = counts.web_firefox_estado;
    verifyBtn.focus();
    verifyBtn.fire("click");
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "nw-firefox-verificar",
      "nw-firefox-verificar keeps focus while busy",
    );
    assert.equal(document.activeElement.hasAttribute("disabled"), false);
    assert.equal(document.activeElement.getAttribute("aria-disabled"), "true");
    assert.equal(document.activeElement.getAttribute("aria-busy"), "true");
    const siblingConnect = page.querySelector(
      '[data-focus-key="nw-firefox-conectar"]',
    );
    assert.equal(siblingConnect.getAttribute("aria-disabled"), "true");
    assert.equal(siblingConnect.getAttribute("aria-busy"), null);
    document.activeElement.fire("click");
    siblingConnect.fire("click");
    assert.equal(counts.web_firefox_estado, estadoBefore + 1);
    assert.equal(counts.web_firefox_conectar, 0);

    pendingCmd = null;
    deferred.web_firefox_estado.resolve("desligado");
    await flush();
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "nw-firefox-verificar",
      "nw-firefox-verificar retains focus after completion",
    );
    assert.equal(document.activeElement.getAttribute("aria-disabled"), null);
    assert.equal(document.activeElement.getAttribute("aria-busy"), null);

    // 3b. conectar keeps focus while busy, ignores duplicate clicks, and falls back to replacement action on transition
    pendingCmd = "web_firefox_conectar";
    const connectBtn = page.querySelector(
      '[data-focus-key="nw-firefox-conectar"]',
    );
    connectBtn.focus();
    connectBtn.fire("click");
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "nw-firefox-conectar",
      "nw-firefox-conectar keeps focus while busy",
    );
    assert.equal(document.activeElement.getAttribute("aria-disabled"), "true");
    assert.equal(document.activeElement.getAttribute("aria-busy"), "true");
    document.activeElement.fire("click");
    assert.equal(counts.web_firefox_conectar, 1);

    pendingCmd = null;
    estado = "sem_extensao";
    deferred.web_firefox_conectar.resolve(undefined);
    await flush();
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "nw-firefox-instalar",
      "transition from desligado to sem_extensao falls back to replacement primary action",
    );
    assert.equal(document.activeElement.getAttribute("aria-disabled"), null);
    assert.equal(document.activeElement.getAttribute("aria-busy"), null);

    // 3c. instalar keeps focus while busy and after completion
    pendingCmd = "web_firefox_instalar";
    document.activeElement.fire("click");
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "nw-firefox-instalar",
      "nw-firefox-instalar keeps focus while busy",
    );
    assert.equal(document.activeElement.getAttribute("aria-disabled"), "true");
    assert.equal(document.activeElement.getAttribute("aria-busy"), "true");
    document.activeElement.fire("click");
    assert.equal(counts.web_firefox_instalar, 1);

    pendingCmd = null;
    deferred.web_firefox_instalar.resolve(undefined);
    await flush();
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "nw-firefox-instalar",
      "nw-firefox-instalar retains focus after completion",
    );
    assert.equal(document.activeElement.getAttribute("aria-disabled"), null);
    assert.equal(document.activeElement.getAttribute("aria-busy"), null);

    // Transition to sem_permissao via verificar and test permitir error path
    estado = "sem_permissao";
    page.querySelector('[data-focus-key="nw-firefox-verificar"]').fire("click");
    await flush();

    pendingCmd = "web_firefox_permitir";
    const allowBtn = page.querySelector(
      '[data-focus-key="nw-firefox-permitir"]',
    );
    assert.ok(allowBtn, "nw-firefox-permitir button is rendered");
    allowBtn.focus();
    allowBtn.fire("click");
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "nw-firefox-permitir",
      "nw-firefox-permitir keeps focus while busy",
    );
    assert.equal(document.activeElement.getAttribute("aria-disabled"), "true");
    assert.equal(document.activeElement.getAttribute("aria-busy"), "true");
    document.activeElement.fire("click");
    assert.equal(counts.web_firefox_permitir, 1);

    pendingCmd = null;
    deferred.web_firefox_permitir.reject("Permission failed");
    await flush();
    assert.equal(
      document.activeElement.getAttribute("data-focus-key"),
      "nw-firefox-permitir",
      "nw-firefox-permitir retains focus after error",
    );
    assert.equal(document.activeElement.getAttribute("aria-disabled"), null);
    assert.equal(document.activeElement.getAttribute("aria-busy"), null);

    ctx.onLeave?.();
  }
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

test("kanban.ts preserves focus and selection across background whatsapp-pessoal and tasks-changed events, and defers redraws while editing draft or Orbit form", async () => {
  const now = Date.now();
  let boardCalls = 0;
  let taskCalls = 0;
  const makeCard = (id, title, column = "precisa") => ({
    id,
    kind: "whatsapp",
    status: "ready",
    column,
    title,
    summary: `Summary for ${title}`,
    draft: `Reply to ${title}`,
    citations: [],
    lastTs: now,
    moveToken: `tok-${id}`,
    approveToken: `app-${id}`,
  });
  const boardCards = [
    makeCard("c1", "Alice", "precisa"),
    makeCard("c2", "Bob", "precisa"),
  ];
  const todoItems = [
    {
      id: "t1",
      text: "Send report",
      done: false,
      due_date: null,
      due_time: null,
      priority: "normal",
      deleted_at: null,
    },
    {
      id: "t2",
      text: "Call client",
      done: false,
      due_date: null,
      due_time: null,
      priority: "normal",
      deleted_at: null,
    },
  ];
  const orbitState = {
    state: "ok",
    root: "C:\\orbit",
    createToken: "otok",
    cards: [],
  };

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return originalInvoke(cmd, args);
    if (cmd === "kanban_board") {
      boardCalls += 1;
      return { cards: boardCards, brain: null };
    }
    if (cmd === "tasks_state") {
      taskCalls += 1;
      return { items: todoItems, shortcuts: null };
    }
    if (cmd === "kanban_mail_accounts") {
      return { personal: "me@example.com", accounts: ["me@example.com"] };
    }
    if (cmd === "kanban_mail_cleanup") {
      return { state: "ok", groups: [], undo: null };
    }
    if (cmd === "orbit_board") {
      return orbitState;
    }
    if (cmd === "orbit_clients") {
      return [{ id: "cl1", name: "Acme" }];
    }
    if (cmd === "orbit_create") {
      return { board: orbitState, conflict: false, duplicates: 0 };
    }
    return undefined;
  };

  const page = root();
  const outside = h("button", { type: "button", text: "Outside" });
  document.body.append(page, outside);
  const ctx = makeCtx();
  await kanbanPage(page, ctx);
  await flush();

  // 1. Focus on a card survives background whatsapp-pessoal refresh
  const card1 = page.querySelector('[data-focus-key="kb-card-c1"]');
  assert.ok(card1);
  card1.focus();
  card1.fire("focus");
  emit("whatsapp-pessoal", {});
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "kb-card-c1",
    "background whatsapp-pessoal preserves focus on card",
  );

  // 2. Focus on a task checkbox survives background tasks-changed refresh
  const check1 = page.querySelector('[data-focus-key="kb-task-check-t1"]');
  assert.ok(check1);
  check1.focus();
  emit("tasks-changed", {});
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "kb-task-check-t1",
    "background tasks-changed preserves focus on task checkbox",
  );

  // 3. Focus and selection range on taskInputEl survive background tasks-changed refresh
  const taskInput = page.querySelector('[data-focus-key="kb-task-input"]');
  assert.ok(taskInput);
  taskInput.value = "Draft task title";
  taskInput.fire("input");
  taskInput.focus();
  taskInput.selectionStart = 2;
  taskInput.selectionEnd = 7;
  taskInput.selectionDirection = "forward";
  let restoredSelection = null;
  const origCreateElement = document.createElement;
  document.createElement = (tag) => {
    const el = origCreateElement(tag);
    if (String(tag).toLowerCase() === "input") {
      el.setSelectionRange = (s, e, d) => {
        el.selectionStart = s;
        el.selectionEnd = e;
        el.selectionDirection = d ?? "none";
        restoredSelection = [s, e, d];
      };
    }
    return el;
  };
  try {
    emit("tasks-changed", {});
    await flush();
  } finally {
    document.createElement = origCreateElement;
  }
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "kb-task-input",
    "background tasks-changed preserves focus on taskInputEl",
  );
  assert.deepEqual(
    restoredSelection,
    [2, 7, "forward"],
    "background tasks-changed preserves text selection range on taskInputEl",
  );

  // 4. Focus outside page is never stolen by background events
  outside.focus();
  emit("whatsapp-pessoal", {});
  emit("tasks-changed", {});
  await flush();
  assert.equal(
    document.activeElement,
    outside,
    "background events do not steal focus from outside controls",
  );

  // 5. Active WhatsApp draft textarea defers whatsapp-pessoal & tasks-changed until blur
  const editBtn = page.querySelector('[data-focus-key="kb-card-edit-c1"]');
  assert.ok(editBtn);
  editBtn.fire("click");
  const draftField = page.querySelector('[data-focus-key="kb-card-draft-c1"]');
  assert.ok(draftField);
  draftField.focus();
  draftField.value = "Unsaved local reply";
  const boardBeforeDraft = boardCalls;
  const tasksBeforeDraft = taskCalls;
  emit("whatsapp-pessoal", {});
  emit("tasks-changed", {});
  await flush();
  assert.equal(
    boardCalls,
    boardBeforeDraft,
    "whatsapp-pessoal is deferred while editing draft textarea",
  );
  assert.equal(
    taskCalls,
    tasksBeforeDraft,
    "tasks-changed is deferred while editing draft textarea",
  );
  assert.equal(
    draftField.value,
    "Unsaved local reply",
    "draft textarea keeps unsaved edits while focused",
  );
  // Blurring the draft textarea flushes both deferred refreshes
  draftField.blur();
  draftField.fire("blur");
  await flush();
  assert.equal(
    boardCalls,
    boardBeforeDraft + 1,
    "deferred whatsapp-pessoal flushes on draft blur",
  );
  assert.equal(
    taskCalls,
    tasksBeforeDraft + 1,
    "deferred tasks-changed flushes on draft blur",
  );

  // 6. Active Orbit form defers background refreshes until blur/submit
  const orbitTrigger = page.querySelector('[data-drawer="orbit"]');
  orbitTrigger.fire("click");
  const orbitAction = page.querySelector('[data-focus-key="kb-orbit-action"]');
  assert.ok(orbitAction);
  orbitAction.focus();
  const boardBeforeOrbit = boardCalls;
  const tasksBeforeOrbit = taskCalls;
  emit("whatsapp-pessoal", {});
  emit("tasks-changed", {});
  await flush();
  assert.equal(
    boardCalls,
    boardBeforeOrbit,
    "whatsapp-pessoal is deferred while editing Orbit form",
  );
  assert.equal(
    taskCalls,
    tasksBeforeOrbit,
    "tasks-changed is deferred while editing Orbit form",
  );
  // Moving focus between fields inside Orbit form keeps refresh deferred
  const orbitDate = page.querySelector('[data-focus-key="kb-orbit-date"]');
  orbitDate.focus();
  orbitAction.fire("blur", { relatedTarget: orbitDate });
  await flush();
  assert.equal(
    boardCalls,
    boardBeforeOrbit,
    "moving focus within Orbit form does not prematurely flush",
  );
  // Blurring out of Orbit form flushes deferred refreshes
  outside.focus();
  orbitDate.fire("blur", { relatedTarget: outside });
  await flush();
  assert.equal(
    boardCalls,
    boardBeforeOrbit + 1,
    "deferred whatsapp-pessoal flushes when Orbit form blurs",
  );
  assert.equal(
    taskCalls,
    tasksBeforeOrbit + 1,
    "deferred tasks-changed flushes when Orbit form blurs",
  );

  ctx.onLeave?.();
});

test("kanban.ts preserves focus across task toggles, proposal confirm/discard, card moveMenu/completeButton, banner dismissals, and drawer refreshes", async () => {
  const now = Date.now();
  let boardCards = [
    {
      id: "c1",
      kind: "whatsapp",
      status: "waiting",
      column: "precisa",
      title: "Alice",
      summary: "Ping 1",
      draft: "Hi 1",
      citations: [],
      lastTs: now,
      moveToken: "tok-c1",
      approveToken: "app-c1",
    },
    {
      id: "c2",
      kind: "whatsapp",
      status: "waiting",
      column: "precisa",
      title: "Bob",
      summary: "Ping 2",
      draft: "Hi 2",
      citations: [],
      lastTs: now,
      moveToken: "tok-c2",
      approveToken: "app-c2",
    },
  ];
  let todoItems = [
    {
      id: "t1",
      text: "First task",
      done: false,
      due_date: null,
      due_time: null,
      priority: "normal",
      deleted_at: null,
    },
    {
      id: "t2",
      text: "Second task",
      done: false,
      due_date: null,
      due_time: null,
      priority: "normal",
      deleted_at: null,
    },
  ];
  let personalAccount = "me@example.com";

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return originalInvoke(cmd, args);
    if (cmd === "kanban_board") {
      return { cards: boardCards, brain: null };
    }
    if (cmd === "kanban_move") {
      boardCards = boardCards.map((c) =>
        c.id === args.id ? { ...c, column: args.to } : c,
      );
      return { cards: boardCards, brain: null };
    }
    if (cmd === "tasks_state") {
      return { items: todoItems, shortcuts: null };
    }
    if (cmd === "tasks_toggle_done") {
      todoItems = todoItems.map((it) =>
        it.id === args.id ? { ...it, done: Boolean(args.done) } : it,
      );
      return { item: todoItems.find((it) => it.id === args.id) };
    }
    if (cmd === "tasks_propose_from_text") {
      return {
        title: args.text,
        date_state: "none",
        time_state: "none",
        due_date: null,
        due_time: null,
        priority: "normal",
      };
    }
    if (cmd === "tasks_confirm_proposal") {
      const created = {
        id: "t3",
        text: args.input.text,
        done: false,
        due_date: null,
        due_time: null,
        priority: "normal",
        deleted_at: null,
      };
      todoItems = [...todoItems, created];
      return created;
    }
    if (cmd === "kanban_mail_accounts") {
      return {
        personal: personalAccount,
        accounts: ["me@example.com", "alt@example.com"],
      };
    }
    if (cmd === "kanban_mail_set_personal") {
      personalAccount = args.account;
      return { ok: true };
    }
    if (cmd === "kanban_mail_cleanup") {
      return { state: "ok", groups: [], undo: null };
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
  const ctx = makeCtx();
  await kanbanPage(page, ctx);
  await flush();

  // 1. Toggling a task checkbox when "feito" column is shown keeps focus on that checkbox
  const feitoToggle = page.querySelector('[data-toggle-column="feito"]');
  if (feitoToggle && feitoToggle.getAttribute("aria-pressed") === "false") {
    feitoToggle.fire("click");
  }
  const check1 = page.querySelector('[data-focus-key="kb-task-check-t1"]');
  assert.ok(check1);
  check1.focus();
  check1.checked = true;
  check1.fire("change");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "kb-task-check-t1",
    "toggling a visible task checkbox keeps focus on that checkbox",
  );

  // 2. Toggling a task checkbox when "feito" column is hidden moves focus to nearest remaining control (never body)
  const feitoToggle2 = page.querySelector('[data-toggle-column="feito"]');
  if (feitoToggle2 && feitoToggle2.getAttribute("aria-pressed") === "true") {
    feitoToggle2.fire("click");
  }
  const check2 = page.querySelector('[data-focus-key="kb-task-check-t2"]');
  assert.ok(check2);
  check2.focus();
  check2.checked = true;
  check2.fire("change");
  await flush();
  assert.notEqual(
    document.activeElement,
    document.body,
    "toggling a task checkbox that gets filtered out does not drop focus to document.body",
  );

  // 3. Discarding a task proposal returns focus to taskInputEl
  const taskInput = page.querySelector('[data-focus-key="kb-task-input"]');
  taskInput.value = "Buy milk";
  taskInput.fire("input");
  const proposeBtn = page.querySelector('[data-focus-key="kb-task-propose"]');
  proposeBtn.fire("click");
  await flush();
  const discardBtn = page.querySelector(
    '[data-focus-key="task-proposal-discard"]',
  );
  assert.ok(discardBtn, "proposal discard button rendered");
  discardBtn.focus();
  discardBtn.fire("click");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "kb-task-input",
    "discarding a task proposal returns focus to taskInputEl",
  );

  // 4. Confirming a task proposal returns focus to taskInputEl
  const proposeBtn2 = page.querySelector('[data-focus-key="kb-task-propose"]');
  proposeBtn2.fire("click");
  await flush();
  const confirmBtn = page.querySelector(
    '[data-focus-key="task-proposal-confirm"]',
  );
  assert.ok(confirmBtn, "proposal confirm button rendered");
  confirmBtn.focus();
  confirmBtn.fire("click");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "kb-task-input",
    "confirming a task proposal returns focus to taskInputEl",
  );

  // 5. Moving a card via moveMenu moves focus to the next card via resolveAfterMoveFocus
  const moveSelect = page.querySelector('[data-focus-key="kb-card-move-c1"]');
  assert.ok(moveSelect);
  moveSelect.focus();
  moveSelect.value = "afazer";
  moveSelect.fire("change");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-card-id"),
    "c2",
    "moving card via moveMenu moves focus to next logical card",
  );

  // 6. Clicking Undo in undo banner restores focus to the undone card (not document.body)
  const undoBtn = page.querySelector('[data-focus-key="kb-undo-move"]');
  assert.ok(undoBtn, "undo banner button rendered after move");
  undoBtn.focus();
  undoBtn.fire("click");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-card-id"),
    "c1",
    "clicking Undo restores focus to the undone card",
  );

  // 7. Completing a card via completeButton moves focus to the next card
  const doneBtn = page.querySelector('[data-focus-key="kb-card-done-c1"]');
  assert.ok(doneBtn);
  doneBtn.focus();
  doneBtn.fire("click");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-card-id"),
    "c2",
    "completing card via completeButton moves focus to next logical card",
  );

  // 8. Dismissing onboarding prompt moves focus to active card or searchInput (never document.body)
  const hideOnboarding = page.querySelector(
    '[data-focus-key="kb-onboarding-hide"]',
  );
  assert.ok(hideOnboarding, "onboarding prompt hide button rendered");
  hideOnboarding.focus();
  hideOnboarding.fire("click");
  assert.notEqual(
    document.activeElement,
    document.body,
    "dismissing onboarding prompt moves focus to fallback instead of document.body",
  );

  // 9. Mail drawer refresh preserves focus on account select
  const mailTrigger = page.querySelector('[data-drawer="mail"]');
  mailTrigger.fire("click");
  const mailSelect = page.querySelector('[data-focus-key="kb-mail-account"]');
  assert.ok(mailSelect);
  mailSelect.focus();
  mailSelect.value = "alt@example.com";
  mailSelect.fire("change");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "kb-mail-account",
    "changing personal mail account preserves focus on mail account select",
  );

  ctx.onLeave?.();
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

  const header = page.querySelector(".aj-repo-header");
  assert.ok(header);
  header.fire("click");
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

test("dictation.ts keeps focus on aria-disabled runBtn with aria-busy during re-transcription and restores focus to trigger on completion", async () => {
  let resolveRetranscribe;
  const clip = {
    id: "rt1",
    text: "texto original",
    date: Date.now(),
    app: null,
    words: 2,
    seconds: 1,
    hasAudio: true,
  };
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "flow_history") return [clip];
    if (cmd === "flow_retranscribe_entry") {
      return new Promise((resolve) => {
        resolveRetranscribe = resolve;
      });
    }
    return undefined;
  };
  const page = root();
  document.body.append(page);
  const status = {
    prefs: {
      enabled: true,
      key: "right_ctrl",
      keepDays: 30,
      keepAudio: true,
      speechModel: "whisper",
      defaultStyle: "natural",
      mic: "",
    },
    models: { whisper: { state: "ready" }, whisperMb: 1066 },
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

  const trigger = page.querySelector(
    '[data-focus-key="dictation-retranscribe-rt1"]',
  );
  assert.ok(trigger);
  trigger.focus();
  trigger.fire("click");
  assert.equal(
    document.activeElement.id,
    "hub-retranscribe-profile-rt1",
    "opening retranscribe panel focuses profile select",
  );

  const runBtn = page.querySelector(
    '[data-focus-key="dictation-retranscribe-run-rt1"]',
  );
  assert.ok(runBtn);
  runBtn.focus();
  runBtn.fire("click");

  const busyPanel = page.querySelector(
    '[data-purpose="inline-retranscribe-panel"]',
  );
  assert.ok(busyPanel);
  assert.equal(busyPanel.getAttribute("aria-busy"), "true");
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "dictation-retranscribe-run-rt1",
    "focus stays on runBtn during busy redraw",
  );
  assert.equal(document.activeElement.getAttribute("aria-disabled"), "true");
  assert.notEqual(document.activeElement.disabled, true);

  // Clicking cancelBtn while busy is ignored and keeps panel open
  const busyCancel = page.querySelector(
    '[data-focus-key="dictation-retranscribe-cancel-rt1"]',
  );
  assert.ok(busyCancel);
  assert.equal(busyCancel.getAttribute("aria-disabled"), "true");
  busyCancel.fire("click");
  assert.ok(page.querySelector('[data-purpose="inline-retranscribe-panel"]'));

  resolveRetranscribe({ ...clip, text: "texto atualizado" });
  await flush();

  assert.equal(
    page.querySelector('[data-purpose="inline-retranscribe-panel"]'),
    null,
    "retranscribe panel closes on completion",
  );
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "dictation-retranscribe-rt1",
    "completion restores focus to retranscribe trigger",
  );
  ctx.onLeave?.();
});

test("dictation.ts transfers focus on setup toggles without stealing focus on initial load", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "flow_history") return [];
    if (cmd === "flow_stats") return null;
    return undefined;
  };
  const outsideBtn = h("button", { type: "button", text: "Outside" });
  const page = root();
  document.body.append(outsideBtn, page);
  outsideBtn.focus();

  const status = {
    prefs: { enabled: true, key: "right_ctrl", keepDays: 30, mic: "" },
    models: { whisper: { state: "ready" }, whisperMb: 1066 },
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

  assert.equal(
    document.activeElement,
    outsideBtn,
    "initial dictationPage render does not steal focus",
  );

  const readyBar = page.querySelector("[data-setup-ready-bar]");
  const expandBtn = page.querySelector("[data-setup-expand]");
  const collapseBtn = page
    .find("button")
    .find((b) => b.textContent === "Recolher");
  assert.ok(readyBar);
  assert.ok(expandBtn);
  assert.ok(collapseBtn);

  // Clicking expandBtn moves focus to collapseBtn
  expandBtn.focus();
  expandBtn.fire("click", { stopPropagation() {} });
  assert.equal(
    document.activeElement,
    collapseBtn,
    "clicking expandBtn moves focus to collapseBtn",
  );

  // Clicking collapseBtn moves focus back to expandBtn
  collapseBtn.fire("click");
  assert.equal(
    document.activeElement,
    expandBtn,
    "clicking collapseBtn returns focus to expandBtn",
  );

  // Clicking readyBar also moves focus to collapseBtn
  readyBar.fire("click");
  assert.equal(
    document.activeElement,
    collapseBtn,
    "clicking readyBar moves focus to collapseBtn",
  );
  ctx.onLeave?.();
});

test("dictation.ts preserves focus on copy and delete row buttons across history redraws", async () => {
  const row1 = {
    id: "k1",
    text: "Primeiro ditado",
    date: Date.now(),
    app: null,
    words: 2,
    seconds: 1,
  };
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return originalInvoke(cmd, args);
    if (cmd === "flow_history") return [row1];
    return undefined;
  };
  const page = root();
  document.body.append(page);
  const status = {
    prefs: { enabled: true, key: "right_ctrl", keepDays: 30, mic: "" },
    models: { whisper: { state: "ready" }, whisperMb: 1066 },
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

  const copyBtn = page.querySelector('[data-focus-key="dictation-copy-k1"]');
  assert.ok(copyBtn);
  copyBtn.focus();
  emit("flow-history", {
    id: "k2",
    text: "Novo ditado",
    date: Date.now() + 1000,
    app: null,
    words: 2,
    seconds: 1,
  });
  await tick();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "dictation-copy-k1",
    "copy button keeps focus across redraw via data-focus-key",
  );

  const deleteBtn = page.querySelector(
    '[data-focus-key="dictation-delete-k1"]',
  );
  assert.ok(deleteBtn);
  deleteBtn.focus();
  emit("flow-history", {
    id: "k3",
    text: "Mais um ditado",
    date: Date.now() + 2000,
    app: null,
    words: 3,
    seconds: 1,
  });
  await tick();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "dictation-delete-k1",
    "delete button keeps focus across redraw via data-focus-key",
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

test("vigia.ts salva a hora do resumo num campo só e ignora o campo apagado", async () => {
  const saved = [];
  const view = {
    summaryOn: true,
    summaryHour: 8,
    summaryMin: 5,
    summaryDay: "",
    beforeOn: false,
    ownChat: true,
    vigias: [],
    chats: [],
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
  internals.invoke = async (cmd, args) => {
    if (cmd === "vigia_view") return view;
    if (cmd === "vigia_set_summary") saved.push(args);
    return undefined;
  };
  const page = root();
  const ctx = makeCtx();
  await vigiaPage(page, ctx);
  await flush();
  const time = page
    .find("INPUT")
    .find((i) => i.getAttribute("type") === "time");
  assert.equal(time.value, "08:05");
  time.value = "";
  time.fire("change");
  assert.equal(time.value, "08:05");
  assert.equal(saved.length, 0);
  time.value = "09:30";
  time.fire("change");
  await flush();
  assert.equal(saved[0].hour, 9);
  assert.equal(saved[0].minute, 30);
  ctx.onLeave?.();
});

test("vigia.ts brief Depois presets disable buttons, hide snoozed briefs across reloads, restore focus on Escape, and resurface when expired", async () => {
  const registered = [];
  let snoozedBriefs = {};
  const summaryAt = Date.now() - 60_000;
  const beforeAt = Date.now() - 30_000;

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "proativo_registrar") {
      registered.push(args);
      if (args.outcome === "adiou") {
        snoozedBriefs = {
          ...snoozedBriefs,
          [args.alertType]: Date.now() + (args.snoozeMs ?? 3_600_000),
        };
      }
      return undefined;
    }
    if (cmd === "vigia_view") {
      return {
        summaryOn: true,
        summaryHour: 8,
        summaryMin: 0,
        summaryDay: "",
        beforeOn: true,
        ownChat: true,
        vigias: [],
        chats: [],
        recent: [],
        latestSummary: {
          atMs: summaryAt,
          counts: {
            waiting: 2,
            tasksToday: 3,
            eventsToday: 1,
            mailUnread: 4,
            orbitOpen: 0,
            claudePct: null,
            codexPct: null,
            ciFailed: 0,
            ciRunning: 0,
            buildsFailed: 0,
            buildsOk: 0,
          },
        },
        recentAlerts: [],
        recentBefores: [
          {
            atMs: beforeAt,
            minutes: 25,
            title: "Reunião semanal",
            tasks: [],
            mails: [],
            chats: [],
            memories: [],
            promises: 0,
          },
        ],
        snoozedBriefs,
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

  // 1. Clicking Útil disables feedback buttons on BeforeBrief to prevent duplicate clicks.
  const utilBtn = page.querySelector(
    `[data-focus-key="vg-brief-antes-${beforeAt}-clicou"]`,
  );
  const depoisBeforeBtn = page.querySelector(
    `[data-focus-key="vg-brief-antes-${beforeAt}-adiou"]`,
  );
  assert.ok(utilBtn && depoisBeforeBtn);
  utilBtn.fire("click");
  utilBtn.fire("click");
  assert.equal(utilBtn.getAttribute("aria-disabled"), "true");
  assert.equal(depoisBeforeBtn.getAttribute("aria-disabled"), "true");
  assert.equal(
    registered.filter((r) => r.alertType === "antes").length,
    1,
    "duplicate clicks after first feedback are ignored",
  );

  // 2. Clicking Depois on SummaryBrief opens presets; Escape restores focus to Depois trigger.
  const resumoDepois = page.querySelector(
    `[data-focus-key="vg-brief-resumo-${summaryAt}-adiou"]`,
  );
  assert.ok(resumoDepois);
  resumoDepois.focus();
  resumoDepois.fire("click");
  const preset1h = page.querySelector(
    `[data-focus-key="vg-brief-resumo-${summaryAt}-adiou-1h"]`,
  );
  assert.ok(preset1h);
  assert.equal(document.activeElement, preset1h);
  preset1h.fire("keydown", { key: "Escape" });
  assert.equal(document.activeElement, resumoDepois);

  // 3. Choosing 1 hora records adiou with snoozeMs, shows pt-BR toast, and hides SummaryBrief.
  resumoDepois.fire("click");
  const preset1hAgain = page.querySelector(
    `[data-focus-key="vg-brief-resumo-${summaryAt}-adiou-1h"]`,
  );
  preset1hAgain.fire("click");
  assert.deepEqual(registered.at(-1), {
    alertType: "resumo",
    outcome: "adiou",
    targetHash: null,
    snoozeMs: 60 * 60_000,
  });
  assert.equal(
    page.querySelector(".vg-card-summary"),
    null,
    "snoozed summary brief hides immediately",
  );
  assert.match(page.textContent, /Adiado por 1 hora\./);
  ctx.onLeave?.();

  // 4. Reloading Hub while RuleKind::Snooze is active keeps SummaryBrief hidden.
  const page2 = root();
  document.body.append(page2);
  const ctx2 = makeCtx();
  await vigiaPage(page2, ctx2);
  await flush();
  assert.equal(
    page2.querySelector(".vg-card-summary"),
    null,
    "snoozed summary stays hidden across Hub reload",
  );
  ctx2.onLeave?.();

  // 5. Once snooze expires, reloading Hub reveals SummaryBrief again.
  snoozedBriefs = { resumo: Date.now() - 1_000 };
  const page3 = root();
  document.body.append(page3);
  const ctx3 = makeCtx();
  await vigiaPage(page3, ctx3);
  await flush();
  assert.ok(
    page3.querySelector(".vg-card-summary"),
    "expired snooze lets summary brief reappear",
  );
  ctx3.onLeave?.();
});

test("mail.ts preserves focus across condition removal, rule toggle/delete, and focuses nlInput on rule confirmation", async () => {
  const settings = {
    autoSort: true,
    autoSortSince: null,
    rules: [
      {
        id: "r-1",
        name: "Newsletters",
        enabled: true,
        conditions: [{ field: "sender", value: "newsletter" }],
        action: { kind: "junk" },
      },
      {
        id: "r-2",
        name: "Banco",
        enabled: true,
        conditions: [{ field: "subject", value: "fatura" }],
        action: { kind: "important" },
      },
    ],
    banned: [],
    vip: [],
    journal: [],
  };

  internals.invoke = async (cmd) => {
    if (cmd === "mail_triage") return { settings, mailboxes: ["Arquivo"] };
    if (cmd === "mail_triage_set") return undefined;
    if (cmd === "mail_rule_propose") {
      return {
        originalSentence: "newsletter de banco vai para Arquivo",
        rule: {
          id: "r-prop-1",
          name: "Banco newsletter",
          enabled: true,
          conditions: [
            { field: "sender", value: "banco" },
            { field: "subject", value: "newsletter" },
          ],
          action: { kind: "move", mailbox: "Arquivo" },
        },
        ambiguities: [],
        source: "fallback",
      };
    }
    return undefined;
  };

  const page = root();
  const ctx = makeCtx();
  await mailRulesPage(page, ctx);

  // 1. Toggle rule keeps focus on the toggled switch
  const toggle1 = page.querySelector('[data-focus-key="mail-rule-toggle-r-1"]');
  assert.ok(toggle1);
  toggle1.focus();
  toggle1.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "mail-rule-toggle-r-1",
    "toggling a Mail rule preserves focus on that rule switch",
  );

  // 2. Deleting a rule moves focus to an adjacent control inside the rules list
  const del1 = page.querySelector('[data-focus-key="mail-rule-delete-r-1"]');
  assert.ok(del1);
  del1.focus();
  del1.fire("click");
  assert.notEqual(
    document.activeElement,
    document.body,
    "deleting a Mail rule must not drop focus to document.body",
  );
  assert.ok(
    page.contains(document.activeElement),
    "focus stays inside the Mail rules page after rule delete",
  );

  // 3. Propose a rule with 2 conditions, remove one condition, then confirm
  const nlInput = page.querySelector("#mail-rule-nl-input");
  assert.ok(nlInput);
  nlInput.value = "newsletter de banco vai para Arquivo";
  const proposeBtn = page
    .find("BUTTON")
    .find((b) => b.textContent === "Propor regra");
  assert.ok(proposeBtn);
  proposeBtn.focus();
  proposeBtn.fire("click");
  await flush();

  const removeCondBtns = page
    .find("BUTTON")
    .filter((b) => (b.className || "").includes("mail-rule-cond-remove"));
  assert.equal(removeCondBtns.length, 2);
  removeCondBtns[1].focus();
  removeCondBtns[1].fire("click");
  assert.notEqual(
    document.activeElement,
    document.body,
    "removing a Mail rule condition must not drop focus to document.body",
  );
  assert.ok(
    page.querySelector(".mail-rule-inspector").contains(document.activeElement),
    "focus remains inside the rule proposal inspector after removing a condition",
  );

  const confirmBtn = page
    .find("BUTTON")
    .find((b) => (b.textContent || "").includes("Confirmar"));
  assert.ok(confirmBtn);
  confirmBtn.focus();
  confirmBtn.fire("click");
  assert.equal(
    document.activeElement,
    nlInput,
    "confirming a Mail rule proposal moves focus to nlInput",
  );

  ctx.onLeave?.();
});

test("memoria.ts focuses inline editor on Editar, restores focus on Escape and Cancelar, and preserves focus on Salvar memória and Esquecer tudo", async () => {
  let itens = [
    {
      id: "m-1",
      rotulo: "Tom das respostas: direto",
      fonte: "hub",
      origem: "declarado",
      tipo: "permanente",
      motivo: "Pedido do usuário",
      quandoMs: Date.now() - 60_000,
      confirmada: true,
    },
  ];
  const makeVisao = () => ({ bloqueada: false, itens: structuredClone(itens) });

  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_memoria") return makeVisao();
    if (cmd === "proativo_memoria_criar") {
      itens = [
        ...itens,
        {
          id: "m-2",
          rotulo: `${args.sujeito}: ${args.valor}`,
          fonte: "hub",
          origem: "declarado",
          tipo: "permanente",
          motivo: "Criado no Hub",
          quandoMs: Date.now(),
          confirmada: true,
        },
      ];
      return makeVisao();
    }
    if (cmd === "proativo_memoria_esquecer_tudo") {
      itens = [];
      return makeVisao();
    }
    return undefined;
  };

  const secao = memoriaSecao(() => true);
  document.body.append(secao.el);
  await secao.reload();
  await flush();

  // 1. Opening Editar focuses campoEdicao, Escape restores focus to Editar button
  const editarBtn = secao.el.querySelector(
    '[data-focus-key="memoria-editar-m-1"]',
  );
  assert.ok(editarBtn);
  editarBtn.focus();
  editarBtn.fire("click");
  const editRow = secao.el.querySelector('[data-kind="memoria-editar"]');
  assert.ok(editRow);
  const campoEdicao = editRow.find("INPUT")[0];
  assert.equal(
    document.activeElement,
    campoEdicao,
    "opening Editar focuses campoEdicao",
  );
  campoEdicao.fire("keydown", { key: "Escape" });
  assert.equal(secao.el.querySelector('[data-kind="memoria-editar"]'), null);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "memoria-editar-m-1",
    "Escape restores focus to row Editar button",
  );

  // 2. Opening Editar again and clicking Cancelar restores focus to Editar button
  document.activeElement.fire("click");
  const cancelBtn = secao.el
    .querySelector('[data-kind="memoria-editar"]')
    .find("BUTTON")
    .find((b) => b.textContent === "Cancel" || b.textContent === "Cancelar");
  assert.ok(cancelBtn);
  cancelBtn.focus();
  cancelBtn.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "memoria-editar-m-1",
    "Cancelar restores focus to row Editar button",
  );

  // 3. Salvar memória preserves focus inside memoriaSecao
  const criarRow = secao.el.querySelector('[data-kind="memoria-criar"]');
  const [campoSujeito, campoValor] = criarRow.find("INPUT");
  const salvarBtn = secao.el.querySelector('[data-focus-key="memoria-salvar"]');
  campoSujeito.value = "Idioma";
  campoValor.value = "Português";
  salvarBtn.focus();
  salvarBtn.fire("click");
  await flush();
  assert.notEqual(document.activeElement, document.body);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "memoria-salvar",
    "Salvar memória keeps focus on Salvar memória button inside memoriaSecao",
  );

  // 4. Esquecer tudo -> Confirmar preserves focus inside memoriaSecao
  const esquecerTudoBtn = secao.el.querySelector(
    '[data-focus-key="memoria-esquecer-tudo"]',
  );
  assert.ok(esquecerTudoBtn);
  esquecerTudoBtn.focus();
  esquecerTudoBtn.fire("click");
  const confirmForget = secao.el
    .querySelector(".hub-confirm-slot")
    .find("BUTTON")
    .find((b) => (b.textContent || "").includes("Confirm"));
  assert.ok(confirmForget);
  confirmForget.focus();
  confirmForget.fire("click");
  await flush();
  assert.notEqual(
    document.activeElement,
    document.body,
    "Esquecer tudo must not drop focus to document.body",
  );
  assert.ok(
    secao.el.contains(document.activeElement),
    "focus stays inside memoriaSecao after Esquecer tudo",
  );
});

test("avisos.ts Waiting Queue keeps focus on aria-disabled busy buttons and restores focus on task form Escape/Cancelar", async () => {
  const now = Date.now();
  const mailItem = {
    id: "pa-exec",
    source: "email",
    kind: "open_mail_draft",
    state: "awaiting",
    title: "Responder proposta",
    context: "De: Ana",
    actionLabel: "Abrir rascunho",
    decisionToken: "tok-exec",
    createdAtMs: now - 30_000,
    expiresAtMs: now + 86_400_000,
    quotaState: "ready",
    draftPreview: "Olá Ana...",
    receipt: null,
    taskDraft: null,
  };
  const dismissItem = {
    ...mailItem,
    id: "pa-dismiss",
    title: "Outro e-mail",
    decisionToken: "tok-dismiss",
  };
  const expiredItem = {
    ...mailItem,
    id: "pa-expired",
    title: "Rascunho vencido",
    decisionToken: null,
    expiresAtMs: now - 10_000,
    quotaState: "expired",
    draftPreview: null,
  };
  const taskItem = {
    id: "pa-task",
    source: "promise",
    kind: "create_task_proposal",
    state: "awaiting",
    title: "Enviar contrato",
    context: "Promessa",
    actionLabel: "Criar tarefa",
    decisionToken: "tok-task",
    createdAtMs: now - 20_000,
    expiresAtMs: null,
    quotaState: "ready",
    draftPreview: null,
    receipt: null,
    taskDraft: {
      title: "Enviar contrato",
      dueDate: "2026-12-20",
      dateNote: null,
    },
  };

  let resolveExec;
  let resolveDismiss;
  let resolveReprepare;

  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "proativo_view") {
      return {
        avisos: [],
        held: [],
        promises: [],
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
    if (cmd === "prepared_actions_list") {
      return [mailItem, dismissItem, expiredItem, taskItem];
    }
    if (cmd === "prepared_actions_execute") {
      return await new Promise((resolve) => {
        resolveExec = () =>
          resolve({
            card: { ...mailItem, state: "confirmed", decisionToken: null },
            nextRoute: null,
          });
      });
    }
    if (cmd === "prepared_actions_dismiss") {
      return await new Promise((resolve) => {
        resolveDismiss = () =>
          resolve({
            ...dismissItem,
            state: "denied",
            decisionToken: null,
          });
      });
    }
    if (cmd === "prepared_actions_reprepare") {
      return await new Promise((resolve) => {
        resolveReprepare = () =>
          resolve({ ...expiredItem, expiresAtMs: now + 86_400_000 });
      });
    }
    return undefined;
  };

  const page = root();
  const ctx = makeCtx();
  await avisosPage(page, ctx);
  await flush();

  // 1. onExecute keeps focus on primary button with aria-disabled="true" during busy redraw
  const execBtn = page.querySelector('[data-focus-key="ev-primary-pa-exec"]');
  assert.ok(execBtn);
  execBtn.focus();
  execBtn.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "ev-primary-pa-exec",
    "onExecute keeps focus on triggered primary button during busy redraw",
  );
  assert.equal(
    document.activeElement.getAttribute("aria-disabled"),
    "true",
    "busy primary button exposes aria-disabled='true'",
  );
  resolveExec();
  await flush();

  // 2. onDismiss keeps focus on dismiss button with aria-disabled="true" during busy redraw
  const dismissBtn = page.querySelector(
    '[data-focus-key="ev-dismiss-pa-dismiss"]',
  );
  assert.ok(dismissBtn);
  dismissBtn.focus();
  dismissBtn.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "ev-dismiss-pa-dismiss",
    "onDismiss keeps focus on triggered dismiss button during busy redraw",
  );
  assert.equal(
    document.activeElement.getAttribute("aria-disabled"),
    "true",
    "busy dismiss button exposes aria-disabled='true'",
  );
  resolveDismiss();
  await flush();

  // 3. onReprepare keeps focus on reprepare button with aria-disabled="true" during busy redraw
  const reprepareBtn = page.querySelector(
    '[data-focus-key="ev-reprepare-pa-expired"]',
  );
  assert.ok(reprepareBtn);
  reprepareBtn.focus();
  reprepareBtn.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "ev-reprepare-pa-expired",
    "onReprepare keeps focus on triggered reprepare button during busy redraw",
  );
  assert.equal(
    document.activeElement.getAttribute("aria-disabled"),
    "true",
    "busy reprepare button exposes aria-disabled='true'",
  );
  resolveReprepare();
  await flush();

  // 4. openTaskForm focuses title input and restores focus to primaryBtn on Escape and Cancelar
  const taskPrimaryBtn = page.querySelector(
    '[data-focus-key="ev-primary-pa-task"]',
  );
  assert.ok(taskPrimaryBtn);
  taskPrimaryBtn.focus();
  taskPrimaryBtn.fire("click");
  const formSlot = page.querySelector(".ev-task-form");
  assert.ok(formSlot);
  const titleInput = formSlot.find("INPUT")[0];
  assert.equal(
    document.activeElement,
    titleInput,
    "opening task form focuses title input",
  );
  titleInput.fire("keydown", { key: "Escape" });
  assert.equal(formSlot.childNodes.length, 0);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "ev-primary-pa-task",
    "Escape in task form restores focus to primaryBtn",
  );

  // Reopen and cancel via Cancelar button
  taskPrimaryBtn.fire("click");
  const cancelTaskBtn = formSlot
    .find("BUTTON")
    .find((b) => b.textContent === "Cancelar");
  assert.ok(cancelTaskBtn);
  cancelTaskBtn.focus();
  cancelTaskBtn.fire("click");
  assert.equal(formSlot.childNodes.length, 0);
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "ev-primary-pa-task",
    "Cancelar in task form restores focus to primaryBtn",
  );

  ctx.onLeave?.();
});

test("notes.ts preserves and restores focus on Vincular nota toggle, link, unlink, and open linked note", async () => {
  const mkNote = (id, title, linkedNoteIds = []) => ({
    id,
    title,
    titleEdited: false,
    start: Date.now() - 10_000,
    status: "ready",
    speakers: [{ id: "me", name: "Eu", color: 0, isMe: true }],
    lines: [{ id: `${id}-l1`, speaker: "me", start: 0, end: 1, text: title }],
    summary: `Resumo ${title}`,
    keyPoints: [],
    todos: [],
    comments: [],
    startLocal: "2026-12-15 14:30",
    review: "kept",
    origin: "meeting",
    linkedNoteIds,
  });
  const notesRef = [mkNote("n1", "Nota Principal"), mkNote("n2", "Nota Alvo")];
  const toSummary = (n) => ({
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
  });
  const buildSnapshot = (id) => {
    const note = notesRef.find((n) => n.id === id) ?? null;
    const linkedNotes = (note?.linkedNoteIds ?? []).map((tid) => {
      const target = notesRef.find((n) => n.id === tid);
      return {
        id: tid,
        title: target?.title ?? "",
        startLocal: target?.startLocal ?? "",
        review: target?.review ?? "none",
        origin: target?.origin ?? null,
        missing: !target,
      };
    });
    const backlinks = notesRef
      .filter((n) => n.id !== id && n.linkedNoteIds.includes(id))
      .map((n) => ({
        id: n.id,
        title: n.title,
        startLocal: n.startLocal,
        review: n.review,
        origin: n.origin,
        missing: false,
      }));
    return {
      note: note ? structuredClone(note) : null,
      recording: null,
      working: [],
      linkedNotes,
      backlinks,
    };
  };

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "notes_list") {
      return {
        notes: notesRef.map(toSummary),
        recording: null,
        working: [],
      };
    }
    if (cmd === "notes_get") return buildSnapshot(args.id);
    if (cmd === "notes_link") {
      const src = notesRef.find((n) => n.id === args.sourceId);
      if (src && !src.linkedNoteIds.includes(args.targetId)) {
        src.linkedNoteIds.push(args.targetId);
      }
      return structuredClone(src);
    }
    if (cmd === "notes_unlink") {
      const src = notesRef.find((n) => n.id === args.sourceId);
      if (src) {
        src.linkedNoteIds = src.linkedNoteIds.filter(
          (id) => id !== args.targetId,
        );
      }
      return structuredClone(src);
    }
    if (cmd === "personas_state") {
      return {
        personas: [],
        settings: { enableCharacterComment: false, maxCommentCharacters: 15 },
      };
    }
    if (cmd === "notes_templates_list") return [];
    if (cmd === "agenda_detect") return (args?.texts ?? []).map(() => false);
    return undefined;
  };

  const page = root();
  const ctx = {
    ...makeCtx(),
    status: { models: { whisper: { state: "ready" }, whisperMb: 1066 } },
  };
  await notesPage(page, ctx);
  await flush();

  // 1. Toggle Vincular nota open -> focuses search, toggle closed -> restores focus to trigger
  const trigger = page.querySelector('[data-focus-key="notes-link-trigger"]');
  assert.ok(trigger);
  trigger.focus();
  trigger.fire("click");
  assert.ok(
    (document.activeElement.className || "").includes("notes-link-search"),
    "opening Vincular nota focuses search input",
  );
  const triggerWhileOpen = page.querySelector(
    '[data-focus-key="notes-link-trigger"]',
  );
  triggerWhileOpen.focus();
  triggerWhileOpen.fire("click");
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "notes-link-trigger",
    "closing Vincular nota restores focus to trigger",
  );

  // 2. Link n2 -> restores focus to trigger
  document.activeElement.fire("click");
  const candidate = page.querySelector('[data-link-candidate-id="n2"]');
  assert.ok(candidate);
  candidate.focus();
  candidate.fire("click");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "notes-link-trigger",
    "linking a note restores focus to Vincular nota trigger",
  );

  // 3. Open linked note n2 -> focuses detail heading for n2
  const openLinkedBtn = page.querySelector(
    '[data-focus-key="notes-link-open-n2"]',
  );
  assert.ok(openLinkedBtn);
  openLinkedBtn.focus();
  openLinkedBtn.fire("click");
  await flush();
  assert.ok(
    (document.activeElement.className || "").includes("notes-doc-title"),
    "opening a linked note moves focus to the detail heading",
  );
  assert.equal(document.activeElement.textContent, "Nota Alvo");

  // Navigate back to n1 via backlink and unlink n2 -> restores focus to trigger
  const backlinkBtn = page.querySelector(".notes-link-open");
  assert.ok(backlinkBtn);
  backlinkBtn.focus();
  backlinkBtn.fire("click");
  await flush();
  const unlinkBtn = page.querySelector('[data-focus-key="notes-unlink-n2"]');
  assert.ok(unlinkBtn);
  unlinkBtn.focus();
  unlinkBtn.fire("click");
  await flush();
  assert.equal(
    document.activeElement.getAttribute("data-focus-key"),
    "notes-link-trigger",
    "unlinking a note restores focus to Vincular nota trigger",
  );

  ctx.onLeave?.();
});

test("static redraw guard: Hub pages and esperando-voce must not call raw clear() on interactive containers outside focus-preserving wrappers", () => {
  const testDir = dirname(fileURLToPath(import.meta.url));
  const pagesDir = join(testDir, "..", "src", "hub", "pages");
  const extraFiles = [
    {
      label: "views/esperando-voce.ts",
      path: join(testDir, "..", "src", "views", "esperando-voce.ts"),
    },
  ];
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
    "missoes.ts",
    "onboarding.ts",
    "propostas.ts",
    "styles.ts",
    "tasks.ts",
    "voice.ts",
    "words.ts",
  ]);

  const filesToScan = [
    ...readdirSync(pagesDir)
      .filter((f) => f.endsWith(".ts") && !LEGACY_EXEMPT_PAGES.has(f))
      .sort()
      .map((f) => ({ label: f, path: join(pagesDir, f) })),
    ...extraFiles,
  ];

  const violations = [];
  for (const { label, path } of filesToScan) {
    const src = readFileSync(path, "utf8");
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
        violations.push(`${label}:${i + 1}: ${line.trim()}`);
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

test("setBusyButtonState and button() guard prevent re-entrant clicks without setting native disabled", () => {
  let clicks = 0;
  const btn = button("Salvar", () => {
    clicks += 1;
  });

  btn.fire("click");
  assert.equal(clicks, 1);

  setBusyButtonState(btn, true);
  assert.equal(Boolean(btn.disabled), false);
  assert.equal(btn.hasAttribute("disabled"), false);
  assert.equal(btn.getAttribute("aria-busy"), "true");
  assert.equal(btn.getAttribute("aria-disabled"), "true");

  btn.fire("click");
  assert.equal(clicks, 1, "aria-busy/aria-disabled blocks click handler");

  // Also verify aria-busy alone blocks click handler
  btn.removeAttribute("aria-disabled");
  btn.fire("click");
  assert.equal(clicks, 1, "aria-busy alone blocks click handler");

  setBusyButtonState(btn, false);
  assert.equal(Boolean(btn.disabled), false);
  assert.equal(btn.hasAttribute("disabled"), false);
  assert.equal(btn.getAttribute("aria-busy"), null);
  assert.equal(btn.getAttribute("aria-disabled"), null);

  btn.fire("click");
  assert.equal(clicks, 2);

  // Verify hub.css defines busy and aria-disabled styles for button.switch
  const testDir = dirname(fileURLToPath(import.meta.url));
  const hubCss = readFileSync(
    join(testDir, "..", "src", "hub", "hub.css"),
    "utf8",
  );
  assert.match(hubCss, /button\.switch\[aria-disabled="true"\]/);
  assert.match(hubCss, /button\.switch\[aria-busy="true"\]/);
});

function findBusyDisabledViolations(src, label) {
  const lines = src.split(/\r?\n/);
  const violations = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const code = line.replace(/\/\/.*$/, "");
    const busyAttrMatch = code.match(
      /\b(\w+)\.setAttribute\(\s*["']aria-busy["']/,
    );
    const helperMatch = code.match(/\bsetBusyButtonState\(\s*(\w+)\s*,/);
    const ident = busyAttrMatch?.[1] ?? helperMatch?.[1];
    if (!ident) continue;

    const prev = i > 0 ? lines[i - 1] : "";
    if (
      /focus-guard:\s*allow/.test(line) ||
      /focus-guard:\s*allow/.test(prev)
    ) {
      continue;
    }

    const start = Math.max(0, i - 5);
    const end = Math.min(lines.length - 1, i + 5);
    const windowText = lines
      .slice(start, end + 1)
      .map((l) => l.replace(/\/\/.*$/, ""))
      .join("\n");
    const disRe = new RegExp(
      `(?:\\(\\s*${ident}\\s+as\\s+[^)]+\\)|\\b${ident})\\.disabled\\s*=`,
    );
    if (disRe.test(windowText)) {
      violations.push(`${label}:${i + 1}: ${line.trim()}`);
    }
  }
  return violations;
}

test("static busy-disabled guard: Hub pages must not pair aria-busy with native .disabled = on the same control", () => {
  // Self-check: detector catches native .disabled paired with aria-busy.
  const badSample = `
    redrawPreservingFocus(box, () => {
      saveBtn.disabled = saving;
      if (saving) {
        saveBtn.setAttribute("aria-busy", "true");
      }
    });
  `;
  assert.equal(
    findBusyDisabledViolations(badSample, "sample.ts").length,
    1,
    "detector must flag aria-busy paired with native .disabled =",
  );
  const goodSample = `
    redrawPreservingFocus(box, () => {
      setBusyButtonState(saveBtn, saving);
    });
  `;
  assert.equal(
    findBusyDisabledViolations(goodSample, "sample.ts").length,
    0,
    "detector must allow setBusyButtonState without native .disabled =",
  );

  const testDir = dirname(fileURLToPath(import.meta.url));
  const pagesDir = join(testDir, "..", "src", "hub", "pages");
  // Pre-existing untouched pages outside this migration scope.
  // Never add newly created or migrated pages here; use setBusyButtonState().
  const LEGACY_EXEMPT_BUSY_PAGES = new Set([
    "ajudantes.ts",
    "flowsettings.ts",
    "mail.ts",
    "prs.ts",
    "rotinas.ts",
    "styles.ts",
  ]);

  const filesToScan = readdirSync(pagesDir)
    .filter((f) => f.endsWith(".ts") && !LEGACY_EXEMPT_BUSY_PAGES.has(f))
    .sort()
    .map((f) => ({ label: f, path: join(pagesDir, f) }));

  const violations = [];
  for (const { label, path } of filesToScan) {
    const src = readFileSync(path, "utf8");
    violations.push(...findBusyDisabledViolations(src, label));
  }

  assert.deepEqual(
    violations,
    [],
    `Found aria-busy paired with native .disabled = (use setBusyButtonState instead):\n${violations.join("\n")}`,
  );
});
