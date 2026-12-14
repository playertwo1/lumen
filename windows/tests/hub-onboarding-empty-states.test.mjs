import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { flush, makeCtxFor } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) {
      return {
        url: new URL(specifier, context.parentURL).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".css"))
      return { format: "module", source: "", shortCircuit: true };
    return nextLoad(url, context);
  },
});

const dom = installFakeDom();
const { root } = dom;
document.visibilityState = "hidden";
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR", dataset: {} };
window.addEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const proto = Object.getPrototypeOf(root());
proto.disabled = false;
proto.prepend = function (...nodes) {
  const before = [...this.childNodes];
  this.replaceChildren(...nodes, ...before);
};
proto.scrollIntoView = () => {};
const origQuerySelector = proto.querySelector;
proto.querySelector = function (selector) {
  if (selector.startsWith("[")) {
    const m = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
    if (m) {
      const [, attr, val] = m;
      return (
        [...this.walk()].find((el) =>
          val === undefined
            ? el.getAttribute(attr) !== null
            : el.getAttribute(attr) === val,
        ) ?? null
      );
    }
  }
  if (selector.startsWith(".") || selector.startsWith("#")) {
    return origQuerySelector.call(this, selector);
  }
  return this.find(selector)[0] ?? null;
};

const { setLanguage } = await import("../src/i18n/i18n.ts");
const { kanbanPage, computeOnboardingSteps } = await import(
  "../src/hub/pages/kanban.ts"
);
const { dictationPage, isDictationReady } = await import(
  "../src/hub/pages/dictation.ts"
);
const { dictionaryPage } = await import("../src/hub/pages/words.ts");
const { ajudantesPage } = await import("../src/hub/pages/ajudantes.ts");
const { navegacaoWebPage } = await import("../src/hub/pages/navegacaoweb.ts");
const { computadorPage } = await import("../src/hub/pages/computador.ts");
const { avisosPage } = await import("../src/hub/pages/avisos.ts");
const { ONBOARDING_MIC_TESTED_KEY } = await import("../src/hub/mic-sandbox.ts");

const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);

function makeMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      store.set(k, String(v));
    },
    removeItem: (k) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
}

function makeStatus(overrides = {}) {
  return {
    prefs: {
      enabled: false,
      key: "right_ctrl",
      keyCombo: [],
      edge: "bottom",
      pillOffset: 0.5,
      hidePill: false,
      mic: "",
      keepDays: 30,
      cleanup: false,
      cleanupEngine: "claude",
      defaultStyle: "natural",
      summaryEngine: "claude",
      openAtLaunch: true,
      voice: false,
      voiceOutput: "system",
      voiceGender: "female",
      voiceViaChat: false,
      muteOthers: true,
      oneTapHandsFree: false,
      speechModel: "whisper",
      commandButtons: null,
      livePreview: false,
      cancelKey: "Escape",
      keepDictatedCopied: false,
      ...(overrides.prefs ?? {}),
    },
    models: {
      whisper: { state: "missing" },
      whisperMb: 1066,
      ...(overrides.models ?? {}),
    },
    keys: overrides.keys ?? "ok",
    hasClaudeKey: false,
    mics: overrides.mics ?? [{ name: "Headset USB", default: true }],
    platform: overrides.platform ?? "windows",
    autostarted: false,
  };
}

beforeEach(() => {
  setLanguage("pt-BR");
  resetCalls();
  internals.invoke = originalInvoke;
  globalThis.localStorage = makeMemoryStorage();
});

test("kanban shows compact Primeiros passos reopen prompt when setup is incomplete, independent of card count", async () => {
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      return { available: true, brain: "ok", mailPersonal: false, cards: [] };
    }
    if (cmd === "orbit_board") return { connected: false, cards: [] };
    return undefined;
  };

  const navigated = [];
  const ctx = {
    ...makeCtx(),
    status: makeStatus(),
    navigate: (pageId, target) => navigated.push([pageId, target ?? null]),
  };
  const page = root();
  await kanbanPage(page, ctx);
  await flush();

  const prompt = page.find(".kb-onboarding-prompt")[0];
  assert.ok(
    prompt,
    "compact Primeiros passos prompt is rendered when setup is incomplete",
  );
  assert.match(prompt.textContent, /Primeiros passos/);

  // Clicking "Continuar guia" opens the dedicated onboarding page
  const openBtn = prompt
    .find("button")
    .find((b) => b.textContent === "Continuar guia");
  assert.ok(openBtn, "Continuar guia button exists");
  openBtn.fire("click");
  assert.deepEqual(navigated, [["onboarding", null]]);

  // Prompt also renders when cards exist on the board (independent of card count)
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") {
      return {
        available: true,
        brain: "ok",
        mailPersonal: false,
        cards: [
          {
            id: "c1",
            kind: "conversa",
            column: "precisa",
            source: "whatsapp",
            title: "Mensagem pendente",
            summary: "Resumo",
            when: "2026-12-14T10:00:00Z",
          },
        ],
      };
    }
    if (cmd === "orbit_board") return { connected: false, cards: [] };
    return undefined;
  };
  const pageWithCards = root();
  await kanbanPage(pageWithCards, ctx);
  await flush();
  assert.equal(
    pageWithCards.find(".kb-onboarding-prompt").length,
    1,
    "compact reopen prompt stays available even when cards exist",
  );

  // Clicking "Ocultar" hides the prompt for the current view
  const hideBtn = pageWithCards
    .find(".kb-onboarding-prompt")[0]
    .find("button")
    .find((b) => b.textContent === "Ocultar");
  assert.ok(hideBtn);
  hideBtn.fire("click");
  await flush();
  assert.equal(pageWithCards.find(".kb-onboarding-prompt").length, 0);

  // Completed onboarding does not render the prompt
  globalThis.localStorage.setItem(
    "lumen.hub.onboarding.v2",
    JSON.stringify({
      status: "completed",
      currentStep: "workflow",
      completedSteps: ["welcome", "dictation", "voice", "workflow"],
      dismissedAt: null,
    }),
  );
  const completedPage = root();
  await kanbanPage(completedPage, ctx);
  await flush();
  assert.equal(completedPage.find(".kb-onboarding-prompt").length, 0);
  ctx.onLeave?.();
});

test("computeOnboardingSteps reflects live completion indicators for dictation, mic test, tasks, and accounts", () => {
  const readyStatus = makeStatus({
    prefs: { enabled: true },
    models: { whisper: { state: "ready" } },
  });
  const steps = computeOnboardingSteps({
    status: readyStatus,
    hasMicTest: true,
    hasDictations: false,
    hasTasksOrNotes: true,
    hasConnectedAccount: false,
  });
  assert.equal(steps.find((s) => s.id === "dictation")?.done, true);
  assert.equal(steps.find((s) => s.id === "mic")?.done, true);
  assert.equal(steps.find((s) => s.id === "tasks")?.done, true);
  assert.equal(steps.find((s) => s.id === "connect")?.done, false);
});

test("dictationPage collapses setup into readiness bar when ready and expands on demand", async () => {
  internals.invoke = async (cmd) => {
    if (cmd === "flow_history") return [];
    if (cmd === "flow_stats") return null;
    return undefined;
  };

  // 1. Not ready (off) -> full setup card expanded, no readiness bar
  const offStatus = makeStatus({
    prefs: { enabled: false },
    models: { whisper: { state: "ready" } },
  });
  assert.equal(isDictationReady(offStatus), false);
  const offPage = root();
  await dictationPage(offPage, {
    ...makeCtx(),
    status: offStatus,
    refresh: async () => offStatus,
    setPrefs: async (fn) => fn(offStatus.prefs),
  });
  await flush();
  assert.equal(offPage.find(".hub-setup-ready-bar").length, 0);
  assert.equal(Boolean(offPage.find(".hub-setup-card")[0].hidden), false);

  // 2. Ready (enabled + model ready) -> collapsed readiness bar above history
  const readyStatus = makeStatus({
    prefs: { enabled: true },
    models: { whisper: { state: "ready" } },
  });
  assert.equal(isDictationReady(readyStatus), true);
  const readyPage = root();
  await dictationPage(readyPage, {
    ...makeCtx(),
    status: readyStatus,
    refresh: async () => readyStatus,
    setPrefs: async (fn) => fn(readyStatus.prefs),
  });
  await flush();

  const readyBar = readyPage.find(".hub-setup-ready-bar")[0];
  const setupCard = readyPage.find(".hub-setup-card")[0];
  assert.ok(readyBar, "readiness bar is rendered");
  assert.equal(readyBar.hidden, false);
  assert.equal(setupCard.hidden, true);
  assert.match(readyBar.textContent, /Ditado local pronto/);

  // Clicking "Configurar e testar" expands the setup card
  const expandBtn = readyBar
    .find("button")
    .find((b) => b.textContent === "Configurar e testar");
  assert.ok(expandBtn);
  expandBtn.fire("click", { stopPropagation() {} });
  assert.equal(readyBar.hidden, true);
  assert.equal(setupCard.hidden, false);

  // Clicking "Recolher" collapses back
  const collapseBtn = setupCard
    .find("button")
    .find((b) => b.textContent === "Recolher");
  assert.ok(collapseBtn);
  collapseBtn.fire("click");
  assert.equal(readyBar.hidden, false);
  assert.equal(setupCard.hidden, true);

  // Clicking "Testar ditado agora" expands the setup card and focuses the test box
  let focused = false;
  const testBox = readyPage.querySelector("[data-dictation-test-box]");
  assert.ok(testBox);
  testBox.focus = () => {
    focused = true;
  };
  const testNowBtn = readyPage
    .find("button")
    .find((b) => b.textContent === "Testar ditado agora");
  assert.ok(testNowBtn);
  testNowBtn.fire("click");
  assert.equal(setupCard.hidden, false);
  assert.equal(readyBar.hidden, true);
  assert.equal(focused, true);

  // Typing in test box records local mic-tested onboarding signal
  testBox.value = "olá mundo";
  testBox.fire("input");
  assert.equal(globalThis.localStorage.getItem(ONBOARDING_MIC_TESTED_KEY), "1");
});

test("all five Hub pages render actionable emptyState cards instead of plain hub-note placeholders", async () => {
  // 1. Dictionary (words.ts)
  internals.invoke = async (cmd) => {
    if (cmd === "flow_words") return { words: [], replacements: [] };
    return undefined;
  };
  const wordsEl = root();
  await dictionaryPage(wordsEl, makeCtx());
  await flush();
  assert.equal(wordsEl.find(".hub-state-empty").length, 1);
  const wordInput = wordsEl.find("input")[0];
  let wordFocused = false;
  wordInput.focus = () => {
    wordFocused = true;
  };
  const addWordEmptyBtn = wordsEl
    .find(".hub-state-empty")[0]
    .find("button")
    .find((b) => b.textContent === "Adicionar palavra");
  assert.ok(addWordEmptyBtn);
  addWordEmptyBtn.fire("click");
  assert.equal(wordFocused, true);

  // 2. Repository helpers (ajudantes.ts)
  internals.invoke = async (cmd) => {
    if (cmd === "ajudantes_listar") return [];
    if (cmd === "ajudantes_pastas") return { pastas: [] };
    if (cmd === "github_conta_estado") return { conectado: false };
    return undefined;
  };
  const ajudantesEl = root();
  await ajudantesPage(ajudantesEl, makeCtx());
  await flush();
  assert.equal(ajudantesEl.find(".hub-state-empty").length, 1);
  const repoInput = ajudantesEl
    .find("input")
    .find((i) => i.getAttribute("aria-label") === "Repositório (dono/nome)");
  assert.ok(repoInput);
  let repoFocused = false;
  repoInput.focus = () => {
    repoFocused = true;
  };
  const addRepoEmptyBtn = ajudantesEl
    .find(".hub-state-empty")[0]
    .find("button")
    .find((b) => b.textContent === "Adicionar repositório");
  assert.ok(addRepoEmptyBtn);
  addRepoEmptyBtn.fire("click");
  assert.equal(repoFocused, true);

  // 3. Web browsing (navegacaoweb.ts)
  internals.invoke = async (cmd) => {
    if (cmd === "web_config") return { ligado: false, dominios: [] };
    if (cmd === "web_diagnostico")
      return {
        instalado: false,
        caminho: null,
        navegadorDoDono: null,
        erro: null,
      };
    return undefined;
  };
  const webEl = root();
  await navegacaoWebPage(webEl, makeCtx());
  await flush();
  assert.equal(webEl.find(".hub-state-empty").length, 1);
  const domainInput = webEl
    .find("input")
    .find((i) => i.getAttribute("aria-label") === "Domínio");
  assert.ok(domainInput);
  let domainFocused = false;
  domainInput.focus = () => {
    domainFocused = true;
  };
  const addDomainEmptyBtn = webEl
    .find(".hub-state-empty")[0]
    .find("button")
    .find((b) => b.textContent === "Adicionar domínio");
  assert.ok(addDomainEmptyBtn);
  addDomainEmptyBtn.fire("click");
  assert.equal(domainFocused, true);

  // 4. PC control (computador.ts)
  internals.invoke = async (cmd) => {
    if (cmd === "computador_config")
      return {
        ligado: false,
        todosApps: false,
        aprovacao: "cada",
        shiftDireito: false,
        apps: [],
      };
    if (cmd === "computador_diagnostico")
      return { instalado: false, caminho: null, erro: null };
    return undefined;
  };
  const pcEl = root();
  await computadorPage(pcEl, makeCtx());
  await flush();
  assert.equal(pcEl.find(".hub-state-empty").length, 1);
  const appInput = pcEl
    .find("input")
    .find((i) => i.getAttribute("aria-label") === "Nome do aplicativo");
  assert.ok(appInput);
  let appFocused = false;
  appInput.focus = () => {
    appFocused = true;
  };
  const addAppEmptyBtn = pcEl
    .find(".hub-state-empty")[0]
    .find("button")
    .find((b) => b.textContent === "Autorizar aplicativo");
  assert.ok(addAppEmptyBtn);
  addAppEmptyBtn.fire("click");
  assert.equal(appFocused, true);

  // 5. Notices (avisos.ts)
  internals.invoke = async (cmd) => {
    if (cmd === "proativo_view") {
      return {
        brain: "ok",
        isQuiet: false,
        autoPaused: false,
        avisos: [],
        held: [],
        promises: [],
        rules: [],
        chats: [],
        quietFrom: 22,
        quietTo: 7,
        followupDays: 3,
        defaultFollowupDays: 3,
      };
    }
    return undefined;
  };
  const avisosNav = [];
  const avisosEl = root();
  const avisosCtx = {
    ...makeCtx(),
    navigate: (id) => avisosNav.push(id),
  };
  await avisosPage(avisosEl, avisosCtx);
  await flush();
  const avisosEmpties = avisosEl.find(".hub-state-empty");
  assert.equal(
    avisosEmpties.length,
    3,
    "notices, promises, and learned rules each render an emptyState card",
  );
  avisosEmpties[0].find("button")[0].fire("click");
  avisosEmpties[1].find("button")[0].fire("click");
  avisosEmpties[2].find("button")[0].fire("click");
  assert.deepEqual(avisosNav, ["kanban", "integrations", "kanban"]);
  avisosCtx.onLeave?.();
});
