import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { flush, makeCtxFor, settle } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, resetCalls, sent } from "./tauri.mjs";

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
  if (selector.includes(",")) {
    const parts = selector.split(",").map((s) => s.trim());
    for (const part of parts) {
      const hit = this.querySelector(part);
      if (hit) return hit;
    }
    return null;
  }
  if (selector.startsWith(".") || selector.startsWith("#")) {
    return origQuerySelector.call(this, selector);
  }
  return this.find(selector)[0] ?? null;
};

const { setLanguage } = await import("../src/i18n/i18n.ts");
const { startHub, FLOW_PAGES } = await import("../src/hub/shell.ts");
const { dictationPage } = await import("../src/hub/pages/dictation.ts");
const { flowSettingsPage } = await import("../src/hub/pages/flowsettings.ts");
const { tasksPage } = await import("../src/hub/pages/tasks.ts");
const { notesPage } = await import("../src/hub/pages/notes.ts");
const { vigiaPage } = await import("../src/hub/pages/vigia.ts");
const { rotinasPage } = await import("../src/hub/pages/rotinas.ts");
const { litSegmentsFromBands, MIC_METER_SEGMENTS } = await import(
  "../src/hub/mic-sandbox.ts"
);

const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);

beforeEach(() => {
  setLanguage("pt-BR");
  resetCalls();
  internals.invoke = originalInvoke;
});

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

test("status footer is a keyboard-accessible button that routes to setup, settings, or focuses the inline test box", async () => {
  const statusData = makeStatus({
    prefs: { enabled: false },
    models: { whisper: { state: "missing" } },
  });
  internals.invoke = async (cmd, args) => {
    if (cmd === "flow_status") return statusData;
    if (cmd === "flow_history") return [];
    if (cmd === "flow_stats") return null;
    if (cmd === "hub_shown") return true;
    return originalInvoke(cmd, args);
  };

  const container = root();
  let focusedTestBox = false;
  const hub = await startHub(container, {
    version: "test",
    flowPages: {
      ...Object.fromEntries(FLOW_PAGES.map((p) => [p.id, () => {}])),
      dictation: async (page, ctx) => {
        await dictationPage(page, ctx);
        const box = page.querySelector("[data-dictation-test-box]");
        if (box) {
          box.focus = () => {
            focusedTestBox = true;
          };
        }
      },
      flowsettings: async (page, ctx) => {
        await flowSettingsPage(page, ctx);
      },
    },
    renderNotch: async () => {},
  });

  const statusBtn = container.find(".hub-status")[0];
  assert.equal(statusBtn.tagName, "BUTTON");

  // 1. Dictation off -> clicking navigates to dictation
  hub.current();
  statusBtn.fire("click");
  await settle();
  assert.equal(hub.current(), "dictation");

  // 2. Shortcut unsupported -> Enter key navigates to flowsettings
  emit("flow-prefs", { ...statusData.prefs, enabled: true });
  emit("speech-models", { ...statusData.models, whisper: { state: "ready" } });
  statusData.keys = "no-display";
  // Simulate keys issue via fresh hub status
  const container2 = root();
  const hub2 = await startHub(container2, {
    version: "test",
    flowPages: {
      dictation: dictationPage,
      flowsettings: flowSettingsPage,
      kanban: () => {},
    },
    renderNotch: async () => {},
  });
  const statusBtn2 = container2.find(".hub-status")[0];
  emit("flow-prefs", { ...statusData.prefs, enabled: true });
  emit("speech-models", { ...statusData.models, whisper: { state: "ready" } });
  statusBtn2.fire("keydown", { key: "Enter", preventDefault() {} });
  await settle();
  assert.equal(hub2.current(), "flowsettings");

  // 3. Ready -> Space key navigates to dictation and focuses the inline test box
  statusData.keys = "ok";
  const container3 = root();
  let spaceFocused = false;
  const hub3 = await startHub(container3, {
    version: "test",
    flowPages: {
      kanban: () => {},
      dictation: async (page, ctx) => {
        await dictationPage(page, ctx);
        const box = page.querySelector("[data-dictation-test-box]");
        if (box) {
          box.focus = () => {
            spaceFocused = true;
          };
        }
      },
    },
    renderNotch: async () => {},
  });
  emit("flow-prefs", { ...statusData.prefs, enabled: true });
  emit("speech-models", { ...statusData.models, whisper: { state: "ready" } });
  const statusBtn3 = container3.find(".hub-status")[0];
  statusBtn3.fire("keydown", { key: " ", preventDefault() {} });
  await settle();
  assert.equal(hub3.current(), "dictation");
  assert.equal(spaceFocused, true);
  assert.equal(focusedTestBox, false);
});

test("mic test streams live copper bars from flow-bands and stops on page leave and hub hide", async () => {
  assert.equal(litSegmentsFromBands([]), 0);
  assert.equal(
    litSegmentsFromBands([0, 0.5, 0.2]),
    Math.round(0.5 * MIC_METER_SEGMENTS),
  );
  assert.equal(litSegmentsFromBands([1.5]), MIC_METER_SEGMENTS);

  internals.invoke = async (cmd, args) => {
    if (cmd === "flow_history") return [];
    if (cmd === "flow_stats") return null;
    if (cmd === "flow_mic_test_start" || cmd === "flow_mic_test_stop") {
      calls.push([cmd, args]);
      return null;
    }
    return originalInvoke(cmd, args);
  };

  for (const renderPage of [dictationPage, flowSettingsPage]) {
    calls.length = 0;
    const page = root();
    const status = makeStatus({ prefs: { mic: "Headset USB" } });
    const ctx = {
      ...makeCtx(),
      status,
      refresh: async () => status,
      setPrefs: async (change) => change(status.prefs),
      navigate: () => {},
    };
    await renderPage(page, ctx);
    await flush();

    // Inline dictation test box exists
    const testBox = page.querySelector("[data-dictation-test-box]");
    assert.ok(testBox, "inline dictation test textarea is rendered");

    const testBtn = page
      .find("button")
      .find((b) => b.textContent === "Testar microfone");
    assert.ok(testBtn, "Testar microfone button is rendered");

    testBtn.fire("click");
    await flush();
    assert.equal(testBtn.textContent, "Parar teste");
    assert.equal(sent("flow_mic_test_start").length, 1);
    assert.equal(sent("flow_mic_test_start")[0].mic, "Headset USB");

    // Live audio levels light up copper bars
    emit("flow-bands", [0.1, 0.6, 0.3, 0.2]);
    const litBars = page
      .find(".hub-mic-bar")
      .filter((el) => el.classList.contains("is-lit"));
    assert.equal(litBars.length, litSegmentsFromBands([0.1, 0.6, 0.3, 0.2]));

    // Hiding the Hub stops the mic test automatically
    emit("hub-visible", false);
    await flush();
    assert.equal(testBtn.textContent, "Testar microfone");
    assert.equal(sent("flow_mic_test_stop").length, 1);

    // Restart and verify leaving the page stops the mic test
    testBtn.fire("click");
    await flush();
    assert.equal(testBtn.textContent, "Parar teste");
    ctx.onLeave?.();
    await flush();
    assert.equal(sent("flow_mic_test_stop").length, 2);
  }
});

test("tasks.ts empty states distinguish buckets, search query, and empty list with working actions", async () => {
  const sampleTask = {
    id: "t1",
    text: "Revisar proposta",
    done: false,
    due_date: null,
    due_time: null,
    priority: "normal",
    alert_minutes: 0,
    recurrence: null,
    subtasks: [],
    deleted: false,
    sync_state: "local_only",
    conflicts: [],
  };
  const items = [sampleTask];
  internals.invoke = async (cmd, args) => {
    if (cmd === "tasks_state") {
      return {
        items,
        sync_state: "local_only",
        last_sync_at: null,
        paired_device: null,
      };
    }
    if (cmd === "google_status") return { connected: false };
    return originalInvoke(cmd, args);
  };

  const page = root();
  const ctx = makeCtx();
  await tasksPage(page, ctx);
  await flush();

  // Switch to empty "Hoje" bucket
  const hojeBtn = page
    .find("button")
    .find((b) => b.textContent.startsWith("Hoje"));
  assert.ok(hojeBtn);
  hojeBtn.fire("click");
  await flush();
  assert.match(page.textContent, /Nenhuma tarefa para hoje/);
  const showAllBtn = page
    .find("button")
    .find((b) => b.textContent === "Ver todas as tarefas");
  assert.ok(showAllBtn, "Ver todas as tarefas button is shown in empty bucket");
  showAllBtn.fire("click");
  await flush();
  assert.match(page.textContent, /Revisar proposta/);

  // Active search query empty state
  const searchInput = page
    .find("input")
    .find((i) => i.getAttribute("type") === "search");
  assert.ok(searchInput);
  searchInput.value = "inexistente";
  searchInput.fire("input");
  await flush();
  assert.match(page.textContent, /Nenhuma tarefa encontrada/);
  const clearSearchBtn = page
    .find("button")
    .find((b) => b.textContent === "Limpar busca");
  assert.ok(clearSearchBtn);
  clearSearchBtn.fire("click");
  await flush();
  assert.match(page.textContent, /Revisar proposta/);

  ctx.onLeave?.();
});

test("notes.ts, vigia.ts, and rotinas.ts show actionable empty states and routine template chips only open the draft form", async () => {
  // 1. notes.ts with zero notes
  internals.invoke = async (cmd, args) => {
    if (cmd === "notes_list")
      return { notes: [], recording: null, working: [] };
    if (cmd === "personas_state") return null;
    return originalInvoke(cmd, args);
  };
  const notesEl = root();
  const notesCtx = { ...makeCtx(), status: makeStatus() };
  await notesPage(notesEl, notesCtx);
  await flush();
  assert.ok(notesEl.find(".hub-state-empty").length >= 1);
  assert.ok(
    notesEl.find("button").some((b) => b.textContent === "Nova nota em texto"),
  );
  notesCtx.onLeave?.();

  // 2. vigia.ts with zero watchers
  internals.invoke = async (cmd, args) => {
    if (cmd === "vigia_view") {
      return {
        summaryOn: false,
        summaryHour: 8,
        summaryMin: 0,
        summaryDay: "",
        beforeOn: false,
        ownChat: true,
        vigias: [],
        chats: [],
        recent: [],
        maxVigias: 12,
        minInterval: 1,
        maxInterval: 1440,
        defaults: { message: 5, mail: 5, ci: 10, taskToday: 30, quota: 15 },
        running: false,
      };
    }
    return originalInvoke(cmd, args);
  };
  const vigiaEl = root();
  const vigiaCtx = makeCtx();
  await vigiaPage(vigiaEl, vigiaCtx);
  await flush();
  assert.equal(vigiaEl.find(".hub-state-empty").length, 1);
  assert.ok(
    vigiaEl
      .find("button")
      .some(
        (b) =>
          b.textContent === "Adicionar vigia" ||
          b.textContent === "Add a watcher",
      ),
  );
  vigiaCtx.onLeave?.();

  // 3. rotinas.ts with zero routines shows starter template chips that open drawForm without saving
  const invoked = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    invoked.push([cmd, args]);
    if (cmd === "rotinas_view") {
      return {
        rotinas: [],
        propostas: [],
        ferramentas: [
          { id: "audio", descricao: "Áudio", risco: "low", esquema: {} },
          { id: "brilho", descricao: "Brilho", risco: "low", esquema: {} },
          { id: "midia", descricao: "Mídia", risco: "low", esquema: {} },
        ],
        vigias: [],
        maxPassos: 20,
        maxNome: 40,
      };
    }
    return undefined;
  };
  const rotinasEl = root();
  const rotinasCtx = makeCtx();
  await rotinasPage(rotinasEl, rotinasCtx);
  await flush();
  assert.equal(rotinasEl.find(".hub-state-empty").length, 1);
  const chip = rotinasEl
    .find(".hub-template-chip")
    .find((b) => b.textContent === "Modo foco");
  assert.ok(chip, "starter template chip Modo foco is shown in empty state");
  chip.fire("click");
  await flush();
  // Form opened with pre-filled name, and NO save or run command was invoked
  const nameInput = rotinasEl
    .find("input")
    .find((i) => i.getAttribute("aria-label") === "Nome da rotina");
  assert.ok(nameInput, "draft form opened");
  assert.equal(nameInput.value || nameInput.getAttribute("value"), "Modo foco");
  assert.deepEqual(
    invoked
      .map((c) => c[0])
      .filter(
        (c) =>
          c !== "proativo_missoes" &&
          c !== "proativo_propostas" &&
          c !== "proativo_escolha" &&
          c !== "proativo_confirmacoes",
      ),
    ["rotinas_view"],
    "clicking template chip never saves or runs automatically",
  );
  rotinasCtx.onLeave?.();
});

test("no Hub page imports the deprecated actionless emptyState from hero.ts", () => {
  const heroSrc = readFileSync(
    new URL("../src/hub/hero.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(
    heroSrc,
    /\bexport\s+function\s+emptyState\b/,
    "hero.ts must not export the removed emptyState shim",
  );
  const pagesDir = new URL("../src/hub/pages/", import.meta.url);
  for (const file of readdirSync(pagesDir)) {
    if (!file.endsWith(".ts")) continue;
    const src = readFileSync(new URL(file, pagesDir), "utf8");
    assert.doesNotMatch(
      src,
      /import\s*\{[^}]*\bemptyState\b[^}]*\}\s*from\s*["']\.\.\/hero["']/,
      `${file} must import emptyState from ../ui instead of ../hero`,
    );
  }
});
