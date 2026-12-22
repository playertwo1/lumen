// Automated unit tests for focus preservation (`redrawPreservingFocus` /
// `preserveFocusAroundRedraw`, `data-focus-key`) and semantic `<h3>` headings
// across Island views (`recap.ts`, `fala.ts`, `github-draft.ts`) and Big Panel
// panes (`aba-agentes-hoje.ts`, `pane-error.ts`, `painel.ts`).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";
import { flush } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const WINDOWS = join(here, "..");

const { root } = installFakeDom();
globalThis.HTMLElement ??= document.body.constructor;
const fakeCanvasCtx = new Proxy(
  {
    measureText: (txt) => ({ width: String(txt).length * 7 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  },
  {
    get(target, prop) {
      if (prop in target) return target[prop];
      return () => {};
    },
  },
);
document.body.constructor.prototype.getContext ??= () => fakeCanvasCtx;
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "en", dataset: {} };
document.visibilityState = "hidden";
window.addEventListener = () => {};
window.removeEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { h } = await import("../src/views/dom.ts");
const { buildRecap } = await import("../src/views/recap.ts");
const { buildFalaView } = await import("../src/views/fala.ts");
const { buildGithubDraftView } = await import("../src/views/github-draft.ts");
const { Recap } = await import("../src/recap/recap.ts");
const { sampleHistory, summarize } = await import("../src/recap/summary.ts");
const { Falas } = await import("../src/core/bom-dia.ts");
const { ensureLiveRegions } = await import("../src/core/live-region.ts");
const { State } = await import("../src/core/state.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const { cotasPane } = await import("../src/painel/aba-agentes-hoje.ts");
const { paneErrorView } = await import("../src/painel/pane-error.ts");
const { buildPainel } = await import("../src/painel/painel.ts");

const originalInvoke = internals.invoke;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  resetCalls();
  internals.invoke = originalInvoke;
  setLanguage("en");
  State.mode = "expanded";
  State.view = "overview";
  document.activeElement = document.body;
});

test("recap.ts uses semantic h3 titles, resets margins in style.css, preserves focus across Summary <-> Share switches, and never steals focus", () => {
  const styleCss = readFileSync(join(WINDOWS, "src/style.css"), "utf8");
  assert.match(styleCss, /\.title\s*\{[^}]*margin:\s*0;/);
  assert.match(styleCss, /\.recap-title\s*\{[^}]*margin:\s*0;/);

  const page = root();
  const outside = h("button", { type: "button", text: "Outside" });
  const view = buildRecap({ collapse: () => {} });
  page.append(view.el, outside);

  const monday = new Date(2026, 8, 28);
  const savedSummary = Recap.summary;
  const savedVersion = Recap.version;
  try {
    // Empty state uses <h3> title and does not steal focus when activeElement is outside.
    Recap.summary = null;
    Recap.version = savedVersion + 1;
    outside.focus();
    view.sync();
    assert.equal(
      document.activeElement,
      outside,
      "empty sync must not steal focus from outside",
    );
    const emptyHeading = view.el.querySelector(".title");
    assert.ok(emptyHeading);
    assert.equal(emptyHeading.tagName, "H3");

    // Summary state uses <h3> title and does not steal focus when activeElement is outside.
    Recap.summary = summarize(sampleHistory(monday, true), monday);
    Recap.version = savedVersion + 2;
    view.sync();
    assert.equal(
      document.activeElement,
      outside,
      "summary sync must not steal focus from outside",
    );
    const summaryHeading = view.el.querySelector(".recap-title");
    assert.ok(summaryHeading);
    assert.equal(summaryHeading.tagName, "H3");

    // Activating Share image moves focus into the first share control inside card.
    const shareBtn = view.el.querySelector('[data-focus-key="recap:share"]');
    assert.ok(shareBtn, "Share image button should have data-focus-key");
    shareBtn.focus();
    shareBtn.fire("click");

    const shareHeading = view.el.querySelector(".recap-title");
    assert.ok(shareHeading);
    assert.equal(shareHeading.tagName, "H3");
    const hideSwitch = view.el.querySelector(
      '[data-focus-key="recap:hide-projects"]',
    );
    assert.ok(hideSwitch);
    assert.equal(
      document.activeElement,
      hideSwitch,
      "opening Share mode moves focus to the first share control",
    );

    // Activating Back returns focus to Share image trigger instead of document.body.
    const backBtn = view.el.querySelector('[data-focus-key="recap:back"]');
    assert.ok(backBtn);
    backBtn.focus();
    backBtn.fire("click");

    const restoredShareBtn = view.el.querySelector(
      '[data-focus-key="recap:share"]',
    );
    assert.ok(restoredShareBtn);
    assert.equal(
      document.activeElement,
      restoredShareBtn,
      "activating Back returns focus to Share image button",
    );

    // Language change while focused on OK preserves focus on OK via data-focus-key.
    const okBtn = view.el.querySelector('[data-focus-key="recap:ok"]');
    assert.ok(okBtn);
    okBtn.focus();
    setLanguage("pt-BR");
    const okBtnAfterLang = view.el.querySelector('[data-focus-key="recap:ok"]');
    assert.equal(
      document.activeElement,
      okBtnAfterLang,
      "language redraw preserves focus on OK button",
    );
  } finally {
    Recap.summary = savedSummary;
    Recap.version = savedVersion;
  }
});

test("fala.ts renders h3 title, moves focus to Desfazer on Adiar tudo swap, announces politely, and never steals focus", async () => {
  const page = root();
  const outside = h("button", { type: "button", text: "Outside" });
  const view = buildFalaView({
    collapse: () => {},
    setView: () => {},
    openPainelAt: () => {},
    openSettingsWindow: () => {},
  });
  page.append(view.el, outside);

  const heading = view.el.querySelector(".title");
  assert.ok(heading);
  assert.equal(heading.tagName, "H3");

  const savedCurrent = Falas.current;
  const savedVersion = Falas.version;
  const savedAdiarTudo = Falas.adiarTudo;
  try {
    // Background sync with focus outside body must not steal focus.
    outside.focus();
    Falas.current = {
      kind: "fecharDia",
      title: "Fechar o dia?",
      lines: ["2 tarefas abertas hoje."],
      actions: ["verDia", "adiarTudo", "depois"],
    };
    Falas.version = savedVersion + 1;
    view.sync();
    assert.equal(
      document.activeElement,
      outside,
      "background sync must not steal focus from outside",
    );

    // Simulate user activating Adiar tudo -> swaps card in place to Até amanhã! with Desfazer.
    const adiarBtn = view.el.querySelector('[data-focus-key="fala:adiarTudo"]');
    assert.ok(adiarBtn, "Adiar tudo button should have data-focus-key");
    Falas.adiarTudo = async () => {
      Falas.current = {
        kind: "fecharDia",
        title: "Até amanhã!",
        lines: ["2 tarefas foram para amanhã."],
        actions: ["desfazer", "depois"],
      };
      Falas.version += 1;
      view.sync();
    };

    adiarBtn.focus();
    adiarBtn.fire("click");
    await flush();

    const desfazerBtn = view.el.querySelector(
      '[data-focus-key="fala:desfazer"]',
    );
    assert.ok(desfazerBtn, "replacement Desfazer button should render");
    assert.equal(
      document.activeElement,
      desfazerBtn,
      "swapping card on Adiar tudo moves focus to first replacement button (Desfazer)",
    );

    // Live region announcement settles after 50ms.
    await wait(70);
    const regions = ensureLiveRegions(document);
    assert.ok(regions);
    assert.match(regions.polite.textContent, /Até amanhã!/);
    assert.match(regions.polite.textContent, /2 tarefas foram para amanhã\./);
  } finally {
    Falas.current = savedCurrent;
    Falas.version = savedVersion;
    Falas.adiarTudo = savedAdiarTudo;
  }
});

test("github-draft.ts anchors focus on h3 titleEl during pending and moves focus to openBtn or retryBtn on receipt/error", async () => {
  const page = root();
  const outside = h("button", { type: "button", text: "Outside" });
  let resolveDraft;
  let rejectDraft;
  let attempt = 0;

  const view = buildGithubDraftView(
    {
      setView: (v) => {
        State.view = v;
      },
      holdOpen: () => {},
      openUrl: () => {},
    },
    {
      isTauri: true,
      invoke: (cmd) => {
        if (cmd === "github_draft_repositories") {
          return Promise.resolve({
            repos: [{ name: "playertwo1/lumen", base: "main", private: false }],
            hasNext: false,
          });
        }
        if (cmd === "github_create_draft") {
          attempt++;
          return new Promise((res, rej) => {
            resolveDraft = res;
            rejectDraft = rej;
          });
        }
        return Promise.resolve(null);
      },
    },
  );
  page.append(view.el, outside);

  const titleEl = view.el.querySelector(".gh-draft-title");
  assert.ok(titleEl);
  assert.equal(titleEl.tagName, "H3");
  assert.equal(titleEl.getAttribute("tabindex"), "-1");

  // Background setActive(true) when focus is outside must not steal focus.
  outside.focus();
  view.setActive(true);
  await flush();
  assert.equal(document.activeElement, outside);

  // Fill compose form and advance to review.
  const select = view.el.find("SELECT")[0];
  select.value = "playertwo1/lumen";
  select.onchange();
  view.el.find("INPUT").find((el) => el.id === "gh-draft-head").value =
    "feat/focus";
  view.el.find("INPUT").find((el) => el.id === "gh-draft-title").value =
    "Preserve focus";
  view.el.find("FORM")[0].onsubmit({ preventDefault() {} });

  // Focus confirm button and trigger pending phase.
  const confirmBtn = view.el
    .find("BUTTON")
    .find((b) => b.classList.contains("gh-draft-btn-primary"));
  assert.ok(confirmBtn);
  confirmBtn.focus();
  confirmBtn.fire("click");

  assert.equal(
    document.activeElement,
    titleEl,
    "pending phase anchors focus on titleEl instead of dropping to document.body",
  );

  // Reject -> error phase moves focus to retryBtn.
  rejectDraft("Approval denied");
  await flush();
  const retryBtn = view.el
    .find("BUTTON")
    .find((b) => b.classList.contains("gh-draft-btn-primary"));
  assert.ok(retryBtn);
  assert.equal(
    document.activeElement,
    retryBtn,
    "error phase moves focus to retryBtn",
  );

  // Retry -> back to pending anchors focus on titleEl again.
  retryBtn.fire("click");
  assert.equal(attempt, 2);
  assert.equal(
    document.activeElement,
    titleEl,
    "retrying moves focus back to titleEl during pending",
  );

  // Resolve -> receipt phase moves focus to openBtn.
  resolveDraft({
    url: "https://github.com/playertwo1/lumen/pull/99",
    same_head: true,
  });
  await flush();
  const openBtn = view.el
    .find("BUTTON")
    .find((b) => b.classList.contains("gh-draft-btn-primary"));
  assert.ok(openBtn);
  assert.equal(
    document.activeElement,
    openBtn,
    "receipt phase moves focus to openBtn",
  );
});

test("aba-agentes-hoje.ts and pane-error.ts emit deterministic data-focus-key attributes", () => {
  const ausente = cotasPane({ estado: "ausente" }, { collapsed: false });
  const toggleBtn = ausente.querySelector(".pn-cotas-toggle");
  const checkBtn = ausente.querySelector(".pn-cotas-check");
  assert.equal(toggleBtn?.getAttribute("data-focus-key"), "agent:cotas:toggle");
  assert.equal(checkBtn?.getAttribute("data-focus-key"), "agent:cotas:check");

  const fromDedupe = paneErrorView({
    message: "Erro",
    onRetry: () => {},
    dedupeKey: "painel-github-conn-err",
    secondary: { label: "Config", onClick: () => {} },
  });
  assert.equal(
    fromDedupe
      .querySelector(".pn-error-btn.primary")
      ?.getAttribute("data-focus-key"),
    "painel-github-conn-err:retry",
  );
  assert.equal(
    fromDedupe
      .querySelector(".pn-error-btn.secondary")
      ?.getAttribute("data-focus-key"),
    "painel-github-conn-err:secondary",
  );

  const fromPrefix = paneErrorView({
    message: "Erro",
    onRetry: () => {},
    dedupeKey: "painel-github-conn-err",
    focusKeyPrefix: "custom-pane",
    secondary: { label: "Config", onClick: () => {} },
  });
  assert.equal(
    fromPrefix
      .querySelector(".pn-error-btn.primary")
      ?.getAttribute("data-focus-key"),
    "custom-pane:retry",
  );
  assert.equal(
    fromPrefix
      .querySelector(".pn-error-btn.secondary")
      ?.getAttribute("data-focus-key"),
    "custom-pane:secondary",
  );
});

test("painel.ts preserves focus on Plan limits toggle/check and error retries (persisting and resolved) without stealing focus", async (tCtx) => {
  let openusageState = { estado: "ausente", contas: [] };
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "openusage_cotas") return openusageState;
    if (cmd === "history_sessions") return [];
    return null;
  };

  const page = root();
  const outside = h("button", { type: "button", text: "Outside" });
  const painel = buildPainel({
    closePainel: () => {},
    decide: () => {},
    showCardFor: () => {},
    openChat: () => {},
  });
  page.append(painel.el, outside);
  tCtx.after(() => {
    painel.setShown(false);
    internals.invoke = originalInvoke;
  });

  painel.setShown(true);
  painel.select("agentes");
  await flush();

  // Focus in header tabs (outside body): background sync/redraw must not steal focus into body.
  const activeTab = painel.el
    .find("BUTTON")
    .find(
      (b) =>
        b.getAttribute("role") === "tab" &&
        b.getAttribute("aria-selected") === "true",
    );
  assert.ok(activeTab);
  activeTab.focus();
  painel.sync();
  assert.equal(
    document.activeElement.getAttribute("role"),
    "tab",
    "background sync must not steal focus from header tabs into body",
  );

  // 1. Plan limits toggle preserves focus across draw().
  const toggleBtn = painel.el.querySelector(
    '[data-focus-key="agent:cotas:toggle"]',
  );
  assert.ok(toggleBtn);
  toggleBtn.focus();
  toggleBtn.fire("click");
  const toggleAfterCollapse = painel.el.querySelector(
    '[data-focus-key="agent:cotas:toggle"]',
  );
  assert.equal(
    document.activeElement,
    toggleAfterCollapse,
    "pn-cotas-toggle preserves focus when collapsing",
  );
  assert.equal(toggleAfterCollapse.getAttribute("aria-expanded"), "false");

  // Expand back and click Check again -> preserves focus when state remains ausente.
  toggleAfterCollapse.fire("click");
  const checkBtn = painel.el.querySelector(
    '[data-focus-key="agent:cotas:check"]',
  );
  assert.ok(checkBtn);
  checkBtn.focus();
  checkBtn.fire("click");
  await flush();
  assert.notEqual(
    document.activeElement,
    document.body,
    "pn-cotas-check never drops focus to document.body across draw()",
  );
  assert.ok(
    painel.el.contains(document.activeElement),
    "focus stays inside panel after Check again",
  );

  // 2. Pane error retry: error persists -> focus stays on retry button; error resolves -> focus lands inside body, never document.body.
  openusageState = { estado: "indisponivel", contas: [] };
  const checkBtn2 = painel.el.querySelector(
    '[data-focus-key="agent:cotas:check"]',
  );
  checkBtn2?.fire("click");
  await flush();

  const retryBtn = painel.el.querySelector(
    '[data-focus-key="painel-cotas-err:retry"]',
  );
  assert.ok(
    retryBtn,
    "indisponivel state renders paneErrorView with data-focus-key",
  );

  // Error persists on retry -> focus stays inside panel and never drops to document.body.
  retryBtn.focus();
  retryBtn.fire("click");
  await flush();
  assert.notEqual(
    document.activeElement,
    document.body,
    "persisting error retry never drops focus to document.body",
  );
  assert.ok(
    painel.el.contains(document.activeElement),
    "focus stays inside panel when error persists",
  );

  // Error resolves on retry -> retryBtn disappears, fallback keeps focus inside panel body.
  const retryBtn2 = painel.el.querySelector(
    '[data-focus-key="painel-cotas-err:retry"]',
  );
  assert.ok(retryBtn2);
  openusageState = { estado: "vazio", contas: [] };
  retryBtn2.focus();
  retryBtn2.fire("click");
  await flush();
  assert.equal(
    painel.el.querySelector('[data-focus-key="painel-cotas-err:retry"]'),
    null,
    "retry button removed once error resolves",
  );
  assert.notEqual(
    document.activeElement,
    document.body,
    "resolving retry never drops focus to document.body",
  );
  assert.ok(
    painel.el.contains(document.activeElement),
    "focus lands on a valid control inside the updated panel",
  );
});
