import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { registerHooks } from "node:module";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals } from "./tauri.mjs";
import { tick, waitFor } from "./helpers.mjs";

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

const wait = (ms = 65) => new Promise((resolve) => setTimeout(resolve, ms));

let docA;
beforeEach(() => {
  calls.length = 0;
  installFakeDom();
  globalThis.addEventListener ??= () => {};
  globalThis.removeEventListener ??= () => {};
  globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ ??= { unregisterListener() {} };
  docA = globalThis.document;
});

const {
  announce,
  alertBanner,
  ensureLiveRegions,
  liveBannerSlot,
  resetBannerDedupe,
  statusBanner,
} = await import("../src/core/live-region.ts");

test("ensureLiveRegions mounts persistent polite and assertive visually-hidden regions per Document", () => {
  const first = ensureLiveRegions(docA);
  assert.ok(first);
  assert.equal(first.polite.getAttribute("role"), "status");
  assert.equal(first.polite.getAttribute("aria-live"), "polite");
  assert.equal(first.polite.getAttribute("aria-atomic"), "true");
  assert.match(first.polite.getAttribute("style") ?? "", /position:fixed/);
  assert.match(first.polite.getAttribute("style") ?? "", /pointer-events:none/);

  assert.equal(first.assertive.getAttribute("role"), "alert");
  assert.equal(first.assertive.getAttribute("aria-live"), "assertive");
  assert.equal(first.assertive.getAttribute("aria-atomic"), "true");

  // Second call reuses the same persistent nodes in docA.body.
  const again = ensureLiveRegions(docA);
  assert.equal(again.polite, first.polite);
  assert.equal(again.assertive, first.assertive);
  assert.equal(docA.body.children.length, 2);

  // A separate Document (e.g. pill.html vs settings.html) gets its own independent regions.
  installFakeDom();
  const docB = globalThis.document;
  const second = ensureLiveRegions(docB);
  assert.ok(second);
  assert.notEqual(second.polite, first.polite);
  assert.notEqual(second.assertive, first.assertive);
  assert.equal(docB.body.children.length, 2);
});

test("announce routes polite and assertive messages with an AT-safe settle delay and clear-then-set for identical repeats", async () => {
  const regions = ensureLiveRegions(docA);
  assert.ok(regions);

  announce("Salvo com sucesso", { politeness: "polite", doc: docA });
  assert.equal(
    regions.polite.textContent,
    "",
    "cleared immediately before async commit",
  );
  await wait(20);
  assert.equal(
    regions.polite.textContent,
    "",
    "waits at least 50 ms settle window before committing text",
  );
  await wait(50);
  assert.equal(regions.polite.textContent, "Salvo com sucesso");
  assert.equal(regions.assertive.textContent, "");

  // Identical repeat still clears synchronously and re-populates asynchronously.
  announce("Salvo com sucesso", { politeness: "polite", doc: docA });
  assert.equal(
    regions.polite.textContent,
    "",
    "re-cleared for repeated identical message",
  );
  await wait();
  assert.equal(regions.polite.textContent, "Salvo com sucesso");

  // Assertive message goes to the alert region independently.
  announce("Permissão necessária", { politeness: "assertive", doc: docA });
  assert.equal(regions.assertive.textContent, "");
  await wait();
  assert.equal(regions.assertive.textContent, "Permissão necessária");

  // Lazy mount on a fresh Document also waits the AT-safe settle delay before writing.
  installFakeDom();
  const lazyDoc = globalThis.document;
  announce("Primeiro aviso", { politeness: "polite", doc: lazyDoc });
  const lazyPolite = lazyDoc.body.querySelector('[data-live-region="polite"]');
  assert.ok(lazyPolite, "lazily mounts polite region");
  assert.equal(lazyPolite.textContent, "");
  await wait(20);
  assert.equal(lazyPolite.textContent, "");
  await wait(50);
  assert.equal(lazyPolite.textContent, "Primeiro aviso");
});

test("announce throttles rapid polite bursts and delivers the latest phrase", async () => {
  const regions = ensureLiveRegions(docA);
  assert.ok(regions);

  announce("Primeira frase", {
    politeness: "polite",
    throttleMs: 160,
    doc: docA,
  });
  await wait();
  assert.equal(regions.polite.textContent, "Primeira frase");

  // Rapid burst within throttle window: intermediate phrase is coalesced.
  announce("Segunda frase", {
    politeness: "polite",
    throttleMs: 160,
    doc: docA,
  });
  announce("Terceira frase", {
    politeness: "polite",
    throttleMs: 160,
    doc: docA,
  });
  await wait(15);
  assert.equal(
    regions.polite.textContent,
    "Primeira frase",
    "still throttled before window elapses",
  );

  // Urgent assertive alert is never blocked by polite throttling.
  announce("Microfone indisponível", { politeness: "assertive", doc: docA });
  await wait();
  assert.equal(regions.assertive.textContent, "Microfone indisponível");

  // Once the throttle window and settle delay finish, the latest polite phrase is spoken.
  await wait(160);
  assert.equal(regions.polite.textContent, "Terceira frase");
});

test("announce coalesces throttled messages per coalesceKey and flushes distinct keys in order", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const regions = ensureLiveRegions(docA);
    assert.ok(regions);

    announce("Inicial", {
      politeness: "polite",
      throttleMs: 200,
      coalesceKey: "delta",
      doc: docA,
    });
    mock.timers.tick(50);
    assert.equal(regions.polite.textContent, "Inicial");

    // Within the 200 ms window, distinct keys stay isolated while identical keys coalesce in place.
    announce("Status A", {
      politeness: "polite",
      throttleMs: 200,
      coalesceKey: "status",
      doc: docA,
    });
    announce("Delta 1", {
      politeness: "polite",
      throttleMs: 200,
      coalesceKey: "delta",
      doc: docA,
    });
    announce("Delta 2", {
      politeness: "polite",
      throttleMs: 200,
      coalesceKey: "delta",
      doc: docA,
    });
    announce("Status B", {
      politeness: "polite",
      throttleMs: 200,
      coalesceKey: "status",
      doc: docA,
    });
    // Omitted coalesceKey shares the default key without overwriting keyed entries.
    announce("Default 1", { politeness: "polite", throttleMs: 200, doc: docA });
    announce("Default 2", { politeness: "polite", throttleMs: 200, doc: docA });

    // First queued key ("status") flushes when the initial 200 ms window elapses.
    mock.timers.tick(149);
    assert.equal(regions.polite.textContent, "Inicial");
    mock.timers.tick(1);
    assert.equal(
      regions.polite.textContent,
      "",
      "clears live region before committing first queued key",
    );
    mock.timers.tick(50);
    assert.equal(regions.polite.textContent, "Status B");

    // Next queued key ("delta") waits COMMIT_SETTLE_MS (50) + throttleMs (200) = 250 ms after clear.
    mock.timers.tick(199);
    assert.equal(regions.polite.textContent, "Status B");
    mock.timers.tick(1);
    assert.equal(regions.polite.textContent, "");
    mock.timers.tick(50);
    assert.equal(regions.polite.textContent, "Delta 2");

    // Default key flushes last with its coalesced value.
    mock.timers.tick(200);
    assert.equal(regions.polite.textContent, "");
    mock.timers.tick(50);
    assert.equal(regions.polite.textContent, "Default 2");
  } finally {
    mock.timers.reset();
  }
});

test("statusBanner and alertBanner set aria-live=off and route speech exclusively through announce()", async () => {
  const regions = ensureLiveRegions(docA);
  assert.ok(regions);

  const hiddenErr = alertBanner({
    class: "notice err",
    hidden: true,
    text: "Oculto",
  });
  assert.equal(hiddenErr.getAttribute("role"), "alert");
  assert.equal(hiddenErr.getAttribute("aria-live"), "off");
  const hiddenStyle = statusBanner({
    class: "notice ok",
    style: "display:none",
    text: "Invisível",
  });
  assert.equal(hiddenStyle.getAttribute("role"), "status");
  assert.equal(hiddenStyle.getAttribute("aria-live"), "off");
  await wait();
  assert.equal(
    regions.assertive.textContent,
    "",
    "hidden alertBanner does not announce prematurely",
  );
  assert.equal(
    regions.polite.textContent,
    "",
    "display:none statusBanner does not announce prematurely",
  );

  const ok = statusBanner({ class: "notice ok", text: "Chave salva." });
  assert.equal(ok.className, "notice ok");
  assert.equal(ok.getAttribute("role"), "status");
  assert.equal(ok.getAttribute("aria-live"), "off");
  const err = alertBanner({ class: "notice err", text: "Falha ao gravar." });
  assert.equal(err.className, "notice err");
  assert.equal(err.getAttribute("role"), "alert");
  assert.equal(err.getAttribute("aria-live"), "off");

  await wait();
  assert.equal(regions.polite.textContent, "Chave salva.");
  assert.equal(regions.assertive.textContent, "Falha ao gravar.");
});

test("Island approval, question, error, finished, and note views announce without focusing an action", async () => {
  const { buildViews } = await import("../src/views/views.ts");
  const { State } = await import("../src/core/state.ts");

  const focusEl = docA.createElement("button");
  docA.activeElement = focusEl;
  const noop = () => {};
  const actions = {
    setView: noop,
    cancelDrop: noop,
    draftDroppedFile: async () => {},
    collapse: noop,
    foldApproval: noop,
    setFocus: noop,
    openTerminal: noop,
    openTarget: noop,
    openUrl: noop,
    decide: noop,
    answer: noop,
    answerInTerminal: noop,
    toggleSound: noop,
    setVolume: noop,
    setAutoClose: noop,
    openSettingsWindow: noop,
    blip: noop,
    chooseOutfit: noop,
    previewOutfit: noop,
    keyboard: noop,
    holdOpen: noop,
    launched: noop,
    closePainel: noop,
    showCardFor: noop,
    openChat: noop,
    openPainelAt: noop,
  };
  const views = buildViews(actions, noop);
  const regions = ensureLiveRegions(docA);

  // Approval -> assertive
  State.tasks = [
    {
      id: "t1",
      name: "Claude Code",
      color: "#fff",
      source: "claude",
      status: "waiting",
      steps: [],
      finalLine: "",
    },
  ];
  State.focusId = "t1";
  State.pendingApproval = {
    requestId: "req-1",
    tool: "Bash",
    command: "npm test",
  };
  views.get("approval").sync();
  await wait();
  assert.match(regions.assertive.textContent, /Claude Code/);
  assert.match(regions.assertive.textContent, /npm test/);
  const approvalDialog = views
    .get("approval")
    .el.querySelector('[role="alertdialog"]');
  assert.equal(
    docA.activeElement,
    approvalDialog,
    "approval initially focuses its safe alertdialog container, not Allow",
  );

  // Question -> assertive
  State.pendingApproval = {
    requestId: "req-2",
    tool: "AskUserQuestion",
    questions: [
      {
        question: "Deseja continuar?",
        options: [{ label: "Sim" }],
        multiSelect: false,
      },
    ],
  };
  views.get("question").sync();
  await wait();
  assert.match(regions.assertive.textContent, /Deseja continuar\?/);
  const questionDialog = views
    .get("question")
    .el.querySelector('[role="alertdialog"]');
  assert.equal(
    docA.activeElement,
    questionDialog,
    "question initially focuses its alertdialog container",
  );

  // Error -> assertive
  State.tasks = [
    {
      id: "integration_github",
      name: "GitHub",
      color: "#f00",
      source: "n8n",
      status: "error",
      steps: ["Timeout 504"],
      finalLine: "",
    },
  ];
  State.focusId = "integration_github";
  views.get("error").sync();
  await wait();
  assert.match(regions.assertive.textContent, /GitHub/);
  assert.match(regions.assertive.textContent, /Timeout 504/);
  assert.doesNotMatch(regions.assertive.textContent, /\bn8n\b/i);

  // Finished -> polite
  State.tasks = [
    {
      id: "t3",
      name: "Codex",
      color: "#0f0",
      source: "agent",
      status: "finished",
      steps: [],
      finalLine: "Build concluído",
    },
  ];
  State.focusId = "t3";
  views.get("finished").sync();
  await wait();
  assert.match(regions.polite.textContent, /Build concluído/);

  // Note -> polite
  State.noteMessage = "Copiado para a área de transferência.";
  views.get("note").sync();
  await wait();
  assert.equal(
    regions.polite.textContent,
    "Copiado para a área de transferência.",
  );
  assert.equal(
    docA.activeElement,
    questionDialog,
    "non-modal announcements must not steal focus from the alertdialog",
  );
});

test("Chat exposes role=log, announces runStatus and errors, and does not announce raw chat-delta tokens", async () => {
  const { buildPrompt } = await import("../src/views/chat.ts");
  const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");

  const plainInvoke = internals.invoke;
  let finishChat;
  internals.invoke = async (cmd, args) => {
    if (cmd === "chat_send")
      return new Promise((resolve) => (finishChat = resolve));
    return plainInvoke(cmd, args);
  };

  try {
    State.settings = { ...DEFAULT_SETTINGS, chatModels: {} };
    State.chatHistory = [];
    State.mochiRunState = null;
    State.view = "prompt";

    const view = buildPrompt(() => {});
    view.sync();
    const regions = ensureLiveRegions(docA);

    const log = view.el.querySelector(".chat-log");
    assert.equal(log.getAttribute("role"), "log");
    assert.equal(log.getAttribute("aria-live"), "polite");
    assert.equal(
      view.el.querySelector(".mochi-run-error").getAttribute("role"),
      "alert",
    );

    // Start a streamed chat reply
    const input = view.el.querySelector(".chat-input");
    input.value = "Olá";
    view.el.querySelector(".send-btn").fire("click");
    await tick();
    await wait();
    assert.equal(log.getAttribute("aria-busy"), "true");

    // Stream raw token deltas: should NOT overwrite polite region with partial tokens.
    regions.polite.textContent = "";
    emit("chat-delta", "Par");
    emit("chat-delta", "Parcial");
    await wait();
    assert.equal(
      regions.polite.textContent,
      "",
      "raw chat-delta tokens must not be announced",
    );
    assert.equal(
      view.el.querySelector(".reply").getAttribute("aria-live"),
      "off",
    );

    // Complete reply: final message is announced politely.
    finishChat({ text: "Resposta final pronta." });
    await tick();
    await wait();
    assert.equal(log.getAttribute("aria-busy"), null);
    assert.equal(regions.polite.textContent, "Resposta final pronta.");

    // Run error announces assertively.
    emit("mochi-run-state", {
      state: "failed",
      tool: null,
      detail: "Falha no provedor",
    });
    await wait();
    assert.equal(regions.assertive.textContent, "Falha no provedor");
  } finally {
    internals.invoke = plainInvoke;
  }
});

test("Dictation Pill livePreviewCard announces confirmed phrases politely with throttling", async () => {
  const { livePreviewCard } = await import("../src/pill/live-preview.ts");
  const regions = ensureLiveRegions(docA);

  // Reset state by passing idle
  livePreviewCard({ phase: "idle", edge: "bottom", livePreview: null });

  const card = livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: { confirmed: "Enviar relatório", provisional: "amanhã" },
  });
  assert.ok(card);
  await wait();
  assert.equal(regions.polite.textContent, "Enviar relatório");

  // Re-rendering the same confirmed text does not re-announce.
  regions.polite.textContent = "";
  livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: { confirmed: "Enviar relatório", provisional: "amanhã cedo" },
  });
  await wait();
  assert.equal(regions.polite.textContent, "");
});

test("Tasks chatTodoProposalCard uses statusBanner and alertBanner roles", async () => {
  const { chatTodoProposalCard } = await import("../src/views/tasks.ts");
  const regions = ensureLiveRegions(docA);

  const card = chatTodoProposalCard({
    id: "p1",
    title: "Revisar PR",
    due_date: null,
    due_time: null,
    date_state: "ambiguous",
    date_phrase: "sexta",
    time_state: "none",
    time_phrase: null,
    priority: "normal",
    alert_minutes: 0,
    recurrence: null,
  });

  const amb = card.querySelector(".task-ambiguous-banner");
  assert.ok(amb);
  assert.equal(amb.getAttribute("role"), "status");
  assert.equal(amb.getAttribute("aria-live"), "off");
  const err = card.querySelector(".task-error");
  assert.ok(err);
  assert.equal(err.getAttribute("role"), "alert");
  await wait();
  assert.match(regions.polite.textContent, /Data ambígua/);

  // Clicking Discard mounts statusBanner(.chat-todo-discarded) and announces politely.
  const discardBtn = card
    .find("button")
    .find((b) => b.textContent === "Descartar");
  assert.ok(discardBtn);
  discardBtn.fire("click");
  const discarded = card.querySelector(".chat-todo-discarded");
  assert.ok(discarded);
  assert.equal(discarded.getAttribute("role"), "status");
  assert.equal(discarded.getAttribute("aria-live"), "off");
  await wait();
  assert.equal(regions.polite.textContent, "Proposta descartada.");
});

test("Settings chat-proprio validates PIN with alertBanner and announces assertively", async () => {
  const { chatProprioSection } = await import(
    "../src/settings/chat-proprio.ts"
  );
  const regions = ensureLiveRegions(docA);

  const section = chatProprioSection({
    toggle: () => docA.createElement("button"),
  });
  const pinInput = section.find("input")[0];
  const saveBtn = section
    .find("button")
    .find((b) => b.classList.contains("primary"));
  assert.ok(pinInput && saveBtn);

  pinInput.value = "12"; // invalid (< 4 digits)
  saveBtn.fire("click");
  const errNotice = section.querySelector(".notice.err");
  assert.ok(errNotice);
  assert.equal(errNotice.getAttribute("role"), "alert");
  assert.equal(errNotice.getAttribute("aria-live"), "off");
  await wait();
  assert.match(regions.assertive.textContent, /4/);
});

test("Hub mounts live regions at boot, renders native button .hub-status, announces status changes, and announces debounced search results", async () => {
  docA.visibilityState = "hidden";
  docA.addEventListener = () => {};
  docA.documentElement = { dataset: {} };
  const { FLOW_PAGES, startHub } = await import("../src/hub/shell.ts");
  const { h } = await import("../src/views/dom.ts");

  const root = docA.createElement("div");
  await startHub(root, {
    version: "test",
    flowPages: Object.fromEntries(
      FLOW_PAGES.map((page) => [
        page.id,
        (c) => c.append(h("h1", { text: page.title() })),
      ]),
    ),
    renderNotch: async () => {},
  });

  // Boot-time mounting: polite and assertive live regions are already in docA.body.
  const polite = docA.body.querySelector('[data-live-region="polite"]');
  const assertive = docA.body.querySelector('[data-live-region="assertive"]');
  assert.ok(polite, "startHub mounts polite live region at boot");
  assert.ok(assertive, "startHub mounts assertive live region at boot");

  // .hub-status is a native button with no role="status" or aria-live overrides.
  const statusLine = root.querySelector(".hub-status");
  assert.ok(statusLine);
  assert.equal(statusLine.tagName, "BUTTON");
  assert.equal(statusLine.getAttribute("type"), "button");
  assert.equal(statusLine.getAttribute("role"), null);
  assert.equal(statusLine.getAttribute("aria-live"), null);
  const statusText = statusLine.querySelector(".hub-status-text");
  assert.ok(statusText);
  assert.equal(statusText.getAttribute("aria-live"), null);

  // Initial boot drawStatus() does not announce.
  await wait();
  assert.equal(polite.textContent, "");

  // Subsequent status transition announces once via centralized polite channel.
  emit("flow-prefs", { enabled: true, key: "right_ctrl" });
  emit("speech-models", { parakeet: { state: "ready" } });
  await waitFor(() => polite.textContent !== "", 10_000);
  const updatedStatusText = statusLine.querySelector(".hub-status-text");
  assert.ok(updatedStatusText);
  assert.equal(updatedStatusText.getAttribute("aria-live"), null);
  assert.equal(polite.textContent, updatedStatusText.textContent);

  // Unchanged status redraw does not re-clear or re-announce.
  emit("speech-models", { parakeet: { state: "ready" } });
  assert.equal(polite.textContent, updatedStatusText.textContent);

  const trigger = root.querySelector(".hub-palette-trigger");
  assert.ok(trigger);
  trigger.fire("click");
  await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 10; i++) await Promise.resolve();

  const searchInput = docA.body.querySelector(".hub-palette-input");
  assert.ok(searchInput);

  // Controlled clock: 200 ms debounce, then the region clears and settles for 50 ms.
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    // Two searches inside the debounce window: only the last one is announced.
    const beforeSearch = polite.textContent;
    assert.notEqual(beforeSearch, "");
    searchInput.value = "Claude";
    searchInput.fire("input");
    mock.timers.tick(150);
    // Empty search result (use # scope to omit contextual new-task row)
    searchInput.value = "#zzzz-nonexistent-task-xyz";
    searchInput.fire("input");
    mock.timers.tick(199);
    assert.equal(polite.textContent, beforeSearch, "superseded or early");
    mock.timers.tick(1);
    assert.equal(polite.textContent, "");
    mock.timers.tick(50);
    const emptyEl = docA.body.querySelector(".hub-palette-empty");
    assert.ok(emptyEl);
    assert.equal(emptyEl.getAttribute("role"), "status");
    assert.equal(emptyEl.getAttribute("aria-live"), "off");
    assert.match(polite.textContent, /No results found/);
    assert.equal(polite.textContent, emptyEl.textContent);

    // Matching search result announces result count politely after the same debounce
    searchInput.value = "Claude";
    searchInput.fire("input");
    mock.timers.tick(199);
    assert.equal(polite.textContent, emptyEl.textContent);
    mock.timers.tick(1);
    assert.equal(polite.textContent, "");
    mock.timers.tick(50);
    assert.match(polite.textContent, /\d+ results? found/);
    searchInput.fire("keydown", { key: "Escape" });
  } finally {
    mock.timers.reset();
  }
});

test("liveBannerSlot sets aria-live=off, routes speech via announce, supports children/dedupe/force/silent/clear", async () => {
  const regions = ensureLiveRegions(docA);
  assert.ok(regions);

  const slot = liveBannerSlot({
    class: "pn-flash",
    activeClass: "on",
    emptyClass: "is-empty",
    hideWhenEmpty: true,
    politeness: "polite",
    doc: docA,
  });

  assert.equal(slot.el.getAttribute("role"), "status");
  assert.equal(slot.el.getAttribute("aria-live"), "off");
  assert.equal(slot.el.hidden, true);
  assert.equal(slot.el.style.display, "none");
  assert.ok(slot.el.classList.contains("is-empty"));

  // Polite update shows element, toggles active/empty classes, and announces once.
  slot.show("Tarefa concluída.");
  assert.equal(slot.el.hidden, false);
  assert.equal(slot.el.style.display, "");
  assert.ok(slot.el.classList.contains("on"));
  assert.ok(!slot.el.classList.contains("is-empty"));
  assert.equal(slot.el.textContent, "Tarefa concluída.");
  await wait();
  assert.equal(regions.polite.textContent, "Tarefa concluída.");

  // Identical repeat without force does NOT re-clear or re-announce.
  slot.show("Tarefa concluída.");
  assert.equal(
    regions.polite.textContent,
    "Tarefa concluída.",
    "deduped identical update does not clear-and-reannounce",
  );

  // Explicit force DOES clear synchronously and re-announce.
  slot.show("Tarefa concluída.", { force: true });
  assert.equal(regions.polite.textContent, "");
  await wait();
  assert.equal(regions.polite.textContent, "Tarefa concluída.");

  // Assertive override switches role to alert and announces on assertive channel.
  const undoBtn = docA.createElement("button");
  undoBtn.textContent = "Desfazer";
  slot.show("Falha ao concluir.", {
    politeness: "assertive",
    children: [undoBtn],
  });
  assert.equal(slot.el.getAttribute("role"), "alert");
  assert.equal(slot.el.getAttribute("aria-live"), "off");
  assert.ok(slot.el.textContent.includes("Falha ao concluir."));
  assert.ok(slot.el.textContent.includes("Desfazer"));
  await wait();
  assert.equal(regions.assertive.textContent, "Falha ao concluir.");

  // keepRole keeps role="status" while announcing assertively.
  slot.show("Erro com papel status.", {
    politeness: "assertive",
    keepRole: true,
  });
  assert.equal(slot.el.getAttribute("role"), "status");
  await wait();
  assert.equal(regions.assertive.textContent, "Erro com papel status.");

  // Silent update changes DOM without touching live region.
  slot.show("Silencioso", { silent: true });
  await wait();
  assert.equal(slot.el.textContent, "Silencioso");
  assert.notEqual(regions.polite.textContent, "Silencioso");

  // Clear resets visibility, classes, role, and dedupe memory.
  slot.clear();
  assert.equal(slot.el.hidden, true);
  assert.equal(slot.el.style.display, "none");
  assert.ok(!slot.el.classList.contains("on"));
  assert.ok(slot.el.classList.contains("is-empty"));
  assert.equal(slot.el.getAttribute("role"), "status");
});

test("statusBanner and alertBanner support silent, dedupeKey, resetBannerDedupe, and tag", async () => {
  const regions = ensureLiveRegions(docA);
  assert.ok(regions);

  const quiet = statusBanner({
    class: "hub-note",
    text: "Apenas visual",
    silent: true,
    tag: "span",
  });
  assert.equal(quiet.tagName, "SPAN");
  assert.equal(quiet.getAttribute("role"), "status");
  assert.equal(quiet.getAttribute("aria-live"), "off");
  await wait();
  assert.equal(regions.polite.textContent, "");

  // dedupeKey announces on first render, skips identical redraws, re-announces on change.
  alertBanner({
    class: "notice err",
    text: "Token expirado",
    dedupeKey: "test:auth",
  });
  await wait();
  assert.equal(regions.assertive.textContent, "Token expirado");

  // Identical redraw with same dedupeKey should not clear/re-announce.
  alertBanner({
    class: "notice err",
    text: "Token expirado",
    dedupeKey: "test:auth",
  });
  assert.equal(regions.assertive.textContent, "Token expirado");

  // Changed text with same dedupeKey announces.
  alertBanner({
    class: "notice err",
    text: "Sem internet",
    dedupeKey: "test:auth",
  });
  assert.equal(regions.assertive.textContent, "");
  await wait();
  assert.equal(regions.assertive.textContent, "Sem internet");

  // resetBannerDedupe allows the same text to announce again.
  resetBannerDedupe("test:auth", undefined, docA);
  alertBanner({
    class: "notice err",
    text: "Sem internet",
    dedupeKey: "test:auth",
  });
  assert.equal(regions.assertive.textContent, "");
  await wait();
  assert.equal(regions.assertive.textContent, "Sem internet");
});

test("Weekly Recap .recap-status announces saving, saved, copied, and error states without stealing focus", async () => {
  const { buildRecap } = await import("../src/views/recap.ts");
  const { Recap } = await import("../src/recap/recap.ts");
  const { Bridge } = await import("../src/core/bridge.ts");
  const regions = ensureLiveRegions(docA);
  assert.ok(regions);

  const origCreateElement = docA.createElement.bind(docA);
  docA.createElement = (tag) => {
    const el = origCreateElement(tag);
    if (String(tag).toLowerCase() === "canvas") {
      el.getContext = () =>
        new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "measureText")
                return (s) => ({ width: String(s).length * 8 });
              if (
                prop === "createLinearGradient" ||
                prop === "createRadialGradient"
              ) {
                return () => ({ addColorStop() {} });
              }
              return () => {};
            },
          },
        );
      el.toDataURL = () => "data:image/png;base64,AA==";
    }
    return el;
  };

  const origSummary = Recap.summary;
  const origSavePng = Bridge.recapSavePng;
  const origPath2D = globalThis.Path2D;
  globalThis.Path2D = class {
    moveTo() {}
    lineTo() {}
    bezierCurveTo() {}
    quadraticCurveTo() {}
    closePath() {}
    arc() {}
    ellipse() {}
    roundRect() {}
    rect() {}
  };
  let shouldFailSave = false;
  Bridge.recapSavePng = async () => {
    if (shouldFailSave) throw new Error("Disco cheio");
    return "C:\\recap-2026-04-06.png";
  };

  try {
    Recap.summary = {
      weekStart: new Date(2026, 3, 6),
      weekEnd: new Date(2026, 3, 12),
      totalMinutes: 120,
      sessionCount: 4,
      filesChanged: 9,
      projects: [{ name: "lumen", minutes: 120 }],
      dailyMinutes: [20, 30, 10, 20, 40, 0, 0],
      longestStreakDays: 5,
      busiestDayIndex: 4,
    };
    const host = buildRecap({ collapse: () => {} });
    host.sync();
    docA.body.append(host.el);

    // Open share mode
    const shareBtn = host.el
      .find("button")
      .find((b) => /compartilhar|share/i.test(b.textContent ?? ""));
    assert.ok(shareBtn);
    shareBtn.fire("click");

    const statusEl = host.el.querySelector(".recap-status");
    assert.ok(statusEl);
    assert.equal(statusEl.getAttribute("role"), "status");
    assert.equal(statusEl.getAttribute("aria-live"), "off");

    const focusBtn = docA.createElement("button");
    docA.activeElement = focusBtn;

    const saveBtn = host.el
      .find("button")
      .find((b) => /salvar|save/i.test(b.textContent ?? ""));
    assert.ok(saveBtn);

    // Save success -> polite
    saveBtn.fire("click");
    await tick();
    await wait();
    assert.equal(statusEl.getAttribute("role"), "status");
    assert.match(regions.polite.textContent, /recap-2026-04-06\.png/);
    assert.equal(
      docA.activeElement,
      focusBtn,
      "save success must not steal focus",
    );

    // Save error -> assertive
    shouldFailSave = true;
    saveBtn.fire("click");
    await tick();
    await wait();
    assert.equal(statusEl.getAttribute("role"), "alert");
    assert.match(
      regions.assertive.textContent,
      /Não foi possível salvar a imagem do resumo\..*espaço suficiente em disco/i,
    );
    assert.equal(
      docA.activeElement,
      focusBtn,
      "save error must not steal focus",
    );
  } finally {
    Recap.summary = origSummary;
    Bridge.recapSavePng = origSavePng;
    if (origPath2D === undefined) delete globalThis.Path2D;
    else globalThis.Path2D = origPath2D;
  }
});

test("Hub shared helpers (loadingState, errorState, pageSave) and Settings banner route announcements through core/live-region", async () => {
  const { loadingState, errorState } = await import("../src/hub/ui.ts");
  const { pageSave } = await import("../src/hub/save.ts");
  const { reviewDiffChange } = await import("../src/settings/parts.ts");
  const regions = ensureLiveRegions(docA);
  assert.ok(regions);

  const loading = loadingState("Carregando agenda…");
  assert.equal(loading.getAttribute("role"), "status");
  await wait();
  assert.equal(regions.polite.textContent, "Carregando agenda…");

  const errCard = errorState("Serviço offline");
  assert.equal(errCard.getAttribute("role"), "alert");
  await wait();
  assert.equal(regions.assertive.textContent, "Serviço offline");

  // pageSave error slot announces assertively on failure
  const savePage = docA.createElement("div");
  const save = pageSave(savePage);
  const saveWarn = savePage.querySelector(".hub-warn");
  assert.ok(saveWarn);
  assert.equal(saveWarn.getAttribute("role"), "alert");
  assert.equal(saveWarn.getAttribute("aria-live"), "off");
  save(async () => {
    throw new Error("Permissão negada");
  });
  await tick();
  await wait();
  assert.match(regions.assertive.textContent, /Permissão negada/);

  // Settings parts.reviewDiffChange() announces preview errors assertively via alertBanner
  const previewBox = docA.createElement("div");
  await reviewDiffChange({
    container: previewBox,
    preview: async () => {
      throw new Error("Arquivo bloqueado");
    },
    apply: async () => "",
    onApplied: async () => {},
    onCancel: () => {},
    backupText: () => "",
    confirmLabel: "Aplicar",
    confirmClass: "primary",
  });
  const errNotice = previewBox.querySelector(".notice.err");
  assert.ok(errNotice);
  assert.equal(errNotice.getAttribute("role"), "alert");
  assert.equal(errNotice.getAttribute("aria-live"), "off");
  await wait();
  assert.equal(
    regions.assertive.textContent,
    "Não foi possível carregar a prévia das alterações.",
  );
});

test("Boot-time mounting guard: all window entrypoints call ensureLiveRegions() at startup", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const srcDir = path.resolve(here, "../src");
  const entrypoints = [
    "main.ts",
    "settings/main.ts",
    "pill/main.ts",
    "desktop/main.ts",
    "hub/shell.ts",
  ];
  for (const rel of entrypoints) {
    const content = fs.readFileSync(path.join(srcDir, rel), "utf8");
    assert.match(
      content,
      /\bensureLiveRegions\s*\(/,
      `${rel} must call ensureLiveRegions() during startup`,
    );
  }
});

test("Static regression guard: no raw role=status or role=alert nodes outside core/live-region.ts", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const srcDir = path.resolve(here, "../src");
  const rawRolePattern =
    /role:\s*["'](status|alert)["']|setAttribute\(\s*["']role["']\s*,\s*["'](status|alert)["']\s*\)/;

  const violations = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith(".ts")) continue;
      const rel = path.relative(srcDir, full).replace(/\\/g, "/");
      if (rel === "core/live-region.ts") continue;
      const lines = fs.readFileSync(full, "utf8").split("\n");
      lines.forEach((line, idx) => {
        if (rawRolePattern.test(line)) {
          violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
  };
  walk(srcDir);

  assert.deepEqual(
    violations,
    [],
    `Found raw status/alert roles outside core/live-region.ts:\n${violations.join("\n")}`,
  );
});

test("Static regression guard: no raw h(..., { class: '...ac-error...' }) inside hub/pages/", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const pagesDir = path.resolve(here, "../src/hub/pages");

  // Strip // and /* */ comments while preserving newlines so line numbers remain accurate
  // and comments or CSS selectors never trigger false positives.
  const stripComments = (src) =>
    src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
      match.replace(/[^\n]/g, " "),
    );

  const rawAcErrorPattern =
    /\bh\s*\(\s*["'][^"']+["']\s*,\s*\{[^}]*\bclass\s*:\s*["'`][^"'`]*\bac-error\b[^"'`]*["'`]/g;

  const violations = [];
  for (const entry of fs.readdirSync(pagesDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
    const full = path.join(pagesDir, entry.name);
    const raw = fs.readFileSync(full, "utf8");
    const stripped = stripComments(raw);
    const lines = raw.split("\n");
    for (const match of stripped.matchAll(rawAcErrorPattern)) {
      const lineNum = stripped.slice(0, match.index).split("\n").length;
      violations.push(
        `hub/pages/${entry.name}:${lineNum}: ${lines[lineNum - 1].trim()}`,
      );
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found raw h(..., { class: "...ac-error..." }) inside hub/pages/ — use sectionNoticeSlot, alertBanner, or bindFieldError:\n${violations.join("\n")}`,
  );
});

test("Hub helpers sectionNoticeSlot and bindFieldError wire ARIA roles, aria-invalid, and merged aria-describedby", async () => {
  const { describeControl, h } = await import("../src/views/dom.ts");
  const { bindFieldError, fieldRow, sectionNoticeSlot } = await import(
    "../src/hub/ui.ts"
  );
  const regions = ensureLiveRegions(docA);

  // sectionNoticeSlot defaults to hidden-when-empty assertive <p class="hub-note ac-error">
  const slot = sectionNoticeSlot({ doc: docA });
  assert.equal(slot.el.tagName, "P");
  assert.equal(slot.el.className, "hub-note ac-error");
  assert.equal(slot.el.getAttribute("role"), "alert");
  assert.equal(slot.el.getAttribute("aria-live"), "off");
  assert.equal(slot.el.hidden, true);

  slot.show("Falha ao carregar seção", { force: true });
  assert.equal(slot.el.hidden, false);
  assert.equal(slot.el.textContent, "Falha ao carregar seção");
  await wait();
  assert.equal(regions.assertive.textContent, "Falha ao carregar seção");

  slot.clear();
  assert.equal(slot.el.hidden, true);
  assert.equal(slot.el.textContent, "");

  // bindFieldError merges error ID into existing aria-describedby (from fieldRow + describeControl)
  const hint = h("span", { id: "existing-hint", text: "Dica" });
  const input = h("input", { type: "text" });
  fieldRow("Campo", input, { describedBy: hint });
  const extraDesc = describeControl(input, "Ajuda extra");
  const selectEl = h("select", {});

  const errBanner = bindFieldError([input, selectEl], "Valor inválido", {
    dedupeKey: "unit-field-err",
  });
  assert.equal(errBanner.getAttribute("role"), "alert");
  assert.equal(errBanner.getAttribute("aria-live"), "off");
  assert.equal(errBanner.className, "hub-note ac-error");
  assert.ok(errBanner.id, "error banner gets a unique id");
  assert.equal(input.getAttribute("aria-invalid"), "true");
  assert.equal(selectEl.getAttribute("aria-invalid"), "true");
  assert.deepEqual(input.getAttribute("aria-describedby").split(/\s+/), [
    "existing-hint",
    extraDesc.id,
    errBanner.id,
  ]);
  assert.equal(selectEl.getAttribute("aria-describedby"), errBanner.id);
  await wait();
  assert.equal(regions.assertive.textContent, "Valor inválido");

  // core/live-region.ts exports the same bindFieldError and clearFieldError helpers
  const coreLive = await import("../src/core/live-region.ts");
  const hubUi = await import("../src/hub/ui.ts");
  assert.equal(hubUi.bindFieldError, coreLive.bindFieldError);
  assert.equal(hubUi.clearFieldError, coreLive.clearFieldError);

  // clearFieldError removes aria-invalid and only the error ID from aria-describedby
  coreLive.clearFieldError([input, selectEl], errBanner.id);
  assert.equal(input.getAttribute("aria-invalid"), null);
  assert.equal(selectEl.getAttribute("aria-invalid"), null);
  assert.deepEqual(input.getAttribute("aria-describedby").split(/\s+/), [
    "existing-hint",
    extraDesc.id,
  ]);
  assert.equal(selectEl.getAttribute("aria-describedby"), null);
});

test("Hub contas-agentes, memoria, missoes, propostas, and vigia route errors and blocked states through live regions", async () => {
  const { contasAgentesSecao } = await import(
    "../src/hub/pages/contas-agentes.ts"
  );
  const { memoriaSecao } = await import("../src/hub/pages/memoria.ts");
  const { missoesSecao } = await import("../src/hub/pages/missoes.ts");
  const { propostasSecao } = await import("../src/hub/pages/propostas.ts");
  const { interessesRadarSecao } = await import("../src/hub/pages/vigia.ts");
  const regions = ensureLiveRegions(docA);

  const focusAnchor = docA.createElement("button");
  docA.body.append(focusAnchor);
  focusAnchor.focus();

  const prevInvoke = internals.invoke;
  try {
    // 1. contas-agentes: load failure announces assertively without stealing focus
    internals.invoke = async (cmd) => {
      if (cmd === "proativo_escolha") throw "Falha nas contas";
      return null;
    };
    const contas = contasAgentesSecao(() => true);
    docA.body.append(contas.el);
    await contas.reload();
    const contasNotice = contas.el.querySelector(".ac-error");
    assert.ok(contasNotice);
    assert.equal(contasNotice.getAttribute("role"), "alert");
    assert.equal(contasNotice.getAttribute("aria-live"), "off");
    assert.equal(contasNotice.hidden, false);
    await wait();
    assert.match(regions.assertive.textContent, /Falha nas contas/);
    assert.equal(docA.activeElement, focusAnchor);

    // 2. memoria: blocked state announces assertively once and clears when unblocked
    let memState = { bloqueada: true, itens: [] };
    internals.invoke = async (cmd) => {
      if (cmd === "proativo_memoria") return memState;
      return null;
    };
    const memoria = memoriaSecao(() => true);
    docA.body.append(memoria.el);
    await memoria.reload();
    const visibleAlerts = memoria.el.find(".ac-error").filter((n) => !n.hidden);
    assert.equal(visibleAlerts.length, 1);
    assert.equal(visibleAlerts[0].getAttribute("role"), "alert");
    assert.equal(visibleAlerts[0].getAttribute("aria-live"), "off");
    await wait();
    assert.ok(regions.assertive.textContent.length > 0);
    // Reloading while still blocked does not clear & re-announce
    regions.assertive.textContent = "SENTINEL";
    await memoria.reload();
    await wait();
    assert.equal(
      regions.assertive.textContent,
      "SENTINEL",
      "blocked warning is not re-announced on repeated redraws",
    );
    // Unblocking clears the blocked notice cleanly
    memState = { bloqueada: false, itens: [] };
    await memoria.reload();
    assert.equal(
      memoria.el.find(".ac-error").filter((n) => !n.hidden).length,
      0,
    );
    assert.equal(docA.activeElement, focusAnchor);

    // 3. missoes: load failure announces assertively without stealing focus
    internals.invoke = async (cmd) => {
      if (cmd === "proativo_missoes") throw "Falha nas missões";
      return null;
    };
    const missoes = missoesSecao(() => true);
    docA.body.append(missoes.el);
    await missoes.reload();
    const missoesNotice = missoes.el.querySelector(".ac-error");
    assert.ok(missoesNotice);
    assert.equal(missoesNotice.getAttribute("role"), "alert");
    assert.equal(missoesNotice.getAttribute("aria-live"), "off");
    await wait();
    assert.match(regions.assertive.textContent, /Falha nas missões/);
    assert.equal(docA.activeElement, focusAnchor);

    // 4. propostas: load error + inline validation error bound to frequency select & step inputs
    const propostaComErro = {
      id: "prop-1",
      versao: 1,
      impressao: "hash-1",
      aprovada: false,
      erro: "Referência de controle inválida",
      frequencias: ["diaria", "semanal"],
      passos: [
        {
          ferramenta: "clicar",
          referencia: "BAD ID",
          valor: { tipo: "texto", valor: "ok" },
        },
      ],
      simulacao: {
        versao: 1,
        gatilho: "manual",
        frequencia: "diaria",
        ferramentas: ["clicar"],
        destinos: ["app"],
        permissoes: ["ui"],
        semPermissao: ["janela-privada"],
        resultadoEsperado: "Executa passo",
        passos: 1,
        passosSimulados: [],
      },
    };
    internals.invoke = async (cmd) => {
      if (cmd === "proativo_propostas") return [propostaComErro];
      if (cmd === "proativo_proposta_simular") return propostaComErro.simulacao;
      return null;
    };
    const propostas = propostasSecao(() => true);
    docA.body.append(propostas.el);
    await propostas.reload();
    const freqSelect = propostas.el.querySelector(".hub-select");
    const stepInput = propostas.el.querySelector(".hub-input");
    const initialErrors = propostas.el
      .find(".ac-error")
      .filter((n) => !n.hidden);
    assert.equal(initialErrors.length, 1, "renders validator error");
    const validatorErr = initialErrors[0];
    assert.equal(validatorErr.getAttribute("role"), "alert");
    assert.equal(validatorErr.getAttribute("aria-live"), "off");
    assert.ok(
      validatorErr.textContent.includes("Referência de controle inválida"),
    );
    assert.ok(validatorErr.id);
    assert.equal(freqSelect.getAttribute("aria-invalid"), "true");
    assert.equal(stepInput.getAttribute("aria-invalid"), "true");
    assert.ok(
      freqSelect
        .getAttribute("aria-describedby")
        .split(/\s+/)
        .includes(validatorErr.id),
    );
    assert.ok(
      stepInput
        .getAttribute("aria-describedby")
        .split(/\s+/)
        .includes(validatorErr.id),
    );
    await wait();
    assert.match(
      regions.assertive.textContent,
      /Referência de controle inválida/,
    );

    // Clicking Simulate mounts the simulation block with semPermissao via alertBanner
    const simBtn = propostas.el
      .find("button")
      .find((b) => /simular|simulate/i.test(b.textContent ?? ""));
    assert.ok(simBtn);
    simBtn.fire("click");
    await tick();
    const propErrors = propostas.el.find(".ac-error").filter((n) => !n.hidden);
    assert.equal(
      propErrors.length,
      2,
      "renders permission warning and validator error when simulation is open",
    );
    for (const errEl of propErrors) {
      assert.equal(errEl.getAttribute("role"), "alert");
      assert.equal(errEl.getAttribute("aria-live"), "off");
    }
    await wait();
    assert.match(regions.assertive.textContent, /janela-privada/);

    // 5. vigia interessesRadarSecao: load error renders alertBanner and announces assertively
    internals.invoke = async (cmd) => {
      if (cmd === "vigia_interesses") throw "Falha nos interesses do radar";
      return null;
    };
    const interesses = interessesRadarSecao();
    docA.body.append(interesses.el);
    await interesses.reload();
    const intErr = interesses.el.querySelector(".ac-error");
    assert.ok(intErr);
    assert.equal(intErr.getAttribute("role"), "alert");
    assert.equal(intErr.getAttribute("aria-live"), "off");
    await wait();
    assert.match(
      regions.assertive.textContent,
      /Falha nos interesses do radar/,
    );
    assert.equal(docA.activeElement, focusAnchor);
  } finally {
    internals.invoke = prevInvoke;
  }
});

test("Hub climaPage announces async forecast completion and city search outcomes politely without stealing focus", async () => {
  const { climaPage } = await import("../src/hub/pages/clima.ts");
  const regions = ensureLiveRegions(docA);

  let searchResults = [
    { name: "Curitiba", region: "PR", lat: -25.43, lon: -49.27 },
    { name: "Curitibanos", region: "SC", lat: -27.28, lon: -50.58 },
  ];
  const prevInvoke = internals.invoke;
  const ctx = {
    hero: (_id, title) => {
      const h1 = docA.createElement("h1");
      h1.textContent = title;
      return h1;
    },
    onLeave: null,
  };
  try {
    internals.invoke = async (cmd) => {
      if (cmd === "clima_estado") {
        return {
          city: { name: "Curitiba", region: "PR", lat: -25.43, lon: -49.27 },
          unit: "c",
        };
      }
      if (cmd === "clima_ler") {
        return {
          city: "Curitiba",
          temperature: 22,
          unit: "c",
          code: 0,
          isDay: true,
          icon: "sun",
          label: "Ensolarado",
          rainAtMs: null,
          fetchedMs: Date.now(),
          days: [],
        };
      }
      if (cmd === "clima_buscar") return searchResults;
      return null;
    };

    const page = docA.createElement("div");
    docA.body.append(page);

    await climaPage(page, ctx);
    const preview = page
      .find(".detail")
      .find((n) => n.getAttribute("role") === "status");
    assert.ok(preview);
    assert.equal(preview.getAttribute("role"), "status");
    assert.equal(preview.getAttribute("aria-live"), "off");
    await wait();
    assert.match(regions.polite.textContent, /22°/);

    // City search with results announces match count politely without moving focus
    const input = page.querySelector(".hub-input");
    input.focus();
    input.value = "Curitiba";
    input.fire("input");
    await wait(480);
    assert.equal(regions.polite.textContent, "2 cidades encontradas.");
    assert.equal(docA.activeElement, input);

    // Zero-result city search renders statusBanner and announces empty state politely
    searchResults = [];
    input.value = "Xyzzy";
    input.fire("input");
    await wait(480);
    assert.match(regions.polite.textContent, /Nenhuma cidade encontrada/);
    assert.equal(docA.activeElement, input);
  } finally {
    ctx.onLeave?.();
    internals.invoke = prevInvoke;
  }
});

test("Hub ajudantesPage links missing-folder error to Local copy select and announces repoChips states", async () => {
  const { ajudantesPage } = await import("../src/hub/pages/ajudantes.ts");
  const regions = ensureLiveRegions(docA);

  let resolveRepos;
  const reposPromise = new Promise((resolve) => {
    resolveRepos = resolve;
  });

  const prevInvoke = internals.invoke;
  const ctx = {
    hero: (_id, title) => {
      const h1 = docA.createElement("h1");
      h1.textContent = title;
      return h1;
    },
    onLeave: null,
  };
  let ctxErr = null;
  try {
    internals.invoke = async (cmd) => {
      if (cmd === "github_conta_estado") {
        return { conectada: true, usuario: "dev", origem: "gh" };
      }
      if (cmd === "github_conta_repos") return reposPromise;
      if (cmd === "ajudantes_listar") {
        return [
          {
            repo: "org/app",
            revisor: true,
            triagem: false,
            consertaCi: false,
            autonomo: false,
          },
        ];
      }
      if (cmd === "ajudantes_pastas") {
        return {
          sessoes: ["/tmp/work/app"],
          associacoes: [],
          semPasta: ["org/app"],
        };
      }
      if (cmd === "plugin:event|listen") return 1;
      if (cmd === "plugin:event|unlisten") return null;
      return null;
    };

    const page = docA.createElement("div");
    docA.body.append(page);

    await ajudantesPage(page, ctx);
    await tick();
    await tick();

    // repoChips loading banner has role="status", aria-live="off"
    const chips = page.querySelector(".aj-repo-chips");
    const loadingBanner = chips.querySelector(".hub-note");
    assert.ok(loadingBanner);
    assert.equal(loadingBanner.getAttribute("role"), "status");
    assert.equal(loadingBanner.getAttribute("aria-live"), "off");

    // Expand compact repo accordion before inspecting the Local copy input error binding
    const repoHeader = page.querySelector(".aj-repo-header");
    assert.ok(repoHeader);
    repoHeader.fire("click");
    await tick();

    // Missing-folder error is bound to the Local copy input via aria-invalid and aria-describedby
    const folderInput = page.querySelector(".av-folder-path");
    assert.ok(folderInput);
    assert.equal(folderInput.getAttribute("aria-invalid"), "true");
    const folderErr = page
      .find(".ac-error")
      .find((n) => !n.hidden && n.textContent.length > 0);
    assert.ok(folderErr?.id);
    assert.equal(folderErr.getAttribute("role"), "alert");
    assert.equal(folderErr.getAttribute("aria-live"), "off");
    assert.ok(
      folderInput
        .getAttribute("aria-describedby")
        .split(/\s+/)
        .includes(folderErr.id),
    );
    await wait();
    assert.equal(regions.assertive.textContent, folderErr.textContent);

    // Resolve repo list, then filter to empty state (polite throttled statusBanner)
    resolveRepos(["org/app", "org/other"]);
    await tick();
    await tick();
    const filterInput = page
      .find(".hub-input")
      .find((n) => !n.className.includes("av-folder-path"));
    assert.ok(filterInput);
    filterInput.focus();
    filterInput.value = "no-match-repo";
    filterInput.fire("input");
    const emptyChipBanner = chips.querySelector(".hub-note");
    assert.ok(emptyChipBanner);
    assert.equal(emptyChipBanner.getAttribute("role"), "status");
    assert.equal(emptyChipBanner.getAttribute("aria-live"), "off");
    await wait(480);
    assert.equal(
      regions.polite.textContent,
      "Nenhum repositório seu com esse nome.",
    );
    assert.equal(docA.activeElement, filterInput);

    // repoChips fetch error renders alertBanner and announces assertively
    internals.invoke = async (cmd) => {
      if (cmd === "github_conta_estado") {
        return { conectada: true, usuario: "dev", origem: "gh" };
      }
      if (cmd === "github_conta_repos") throw "gh indisponível";
      if (cmd === "ajudantes_listar") return [];
      if (cmd === "plugin:event|listen") return 2;
      if (cmd === "plugin:event|unlisten") return null;
      return null;
    };
    const errPage = docA.createElement("div");
    docA.body.append(errPage);
    ctxErr = { hero: ctx.hero, onLeave: null };
    await ajudantesPage(errPage, ctxErr);
    await tick();
    await tick();
    const errChipBanner = errPage
      .querySelector(".aj-repo-chips")
      ?.querySelector(".hub-note");
    assert.ok(errChipBanner);
    assert.equal(errChipBanner.getAttribute("role"), "alert");
    assert.equal(errChipBanner.getAttribute("aria-live"), "off");
    await wait();
    assert.match(regions.assertive.textContent, /gh indisponível/);
  } finally {
    ctx.onLeave?.();
    ctxErr?.onLeave?.();
    internals.invoke = prevInvoke;
  }
});

test("fieldErrorSlot (core and hub/ui re-export) manages stable id, aria-invalid, merged aria-describedby, focusFirst, clearOnInput, and replaceContent", async () => {
  const { fieldErrorSlot } = await import("../src/core/live-region.ts");
  const ui = await import("../src/hub/ui.ts");
  const { h } = await import("../src/views/dom.ts");
  assert.equal(ui.fieldErrorSlot, fieldErrorSlot);

  const regions = ensureLiveRegions(docA);
  const slot = fieldErrorSlot({
    class: "hub-note ac-error",
    idPrefix: "unit-fe",
    doc: docA,
  });
  assert.equal(slot.el.getAttribute("role"), "alert");
  assert.equal(slot.el.getAttribute("aria-live"), "off");
  assert.equal(slot.el.hidden, true);
  assert.ok(slot.id.startsWith("unit-fe-"));
  assert.equal(slot.el.getAttribute("id"), slot.id);

  const inputA = h("input", {
    type: "text",
    "aria-describedby": "hint-a",
  });
  const inputB = h("input", { type: "text" });
  docA.body.append(slot.el, inputA, inputB);

  slot.show("Preencha os campos obrigatórios.", {
    controls: [inputA, inputB],
    focusFirst: true,
    clearOnInput: true,
    force: true,
  });
  assert.equal(slot.el.hidden, false);
  assert.equal(inputA.getAttribute("aria-invalid"), "true");
  assert.equal(inputB.getAttribute("aria-invalid"), "true");
  assert.deepEqual(inputA.getAttribute("aria-describedby").split(/\s+/), [
    "hint-a",
    slot.id,
  ]);
  assert.equal(inputB.getAttribute("aria-describedby"), slot.id);
  assert.equal(docA.activeElement, inputA);
  await wait();
  assert.equal(
    regions.assertive.textContent,
    "Preencha os campos obrigatórios.",
  );

  // Editing inputA clears only inputA while keeping inputB invalid and slot visible
  inputA.value = "ok";
  inputA.fire("input");
  assert.equal(inputA.getAttribute("aria-invalid"), null);
  assert.equal(inputA.getAttribute("aria-describedby"), "hint-a");
  assert.equal(inputB.getAttribute("aria-invalid"), "true");
  assert.equal(slot.el.hidden, false);

  // Editing inputB clears the last invalid control and hides the slot
  inputB.value = "ok";
  inputB.fire("input");
  assert.equal(inputB.getAttribute("aria-invalid"), null);
  assert.equal(inputB.getAttribute("aria-describedby"), null);
  assert.equal(slot.el.hidden, true);

  // replaceContent renders structured children without prepending duplicate span
  slot.show("Linha 1 Linha 2", {
    controls: inputB,
    children: [
      h("p", { class: "line", text: "Linha 1" }),
      h("p", { class: "line", text: "Linha 2" }),
    ],
    replaceContent: true,
    force: true,
  });
  assert.equal(slot.el.children.length, 2);
  assert.equal(slot.el.children[0].tagName, "P");
  assert.equal(inputB.getAttribute("aria-invalid"), "true");
  await wait();
  assert.equal(regions.assertive.textContent, "Linha 1 Linha 2");

  slot.clear();
  assert.equal(slot.el.hidden, true);
  assert.equal(inputB.getAttribute("aria-invalid"), null);
  assert.equal(inputB.getAttribute("aria-describedby"), null);
});

test("navegacaoweb.ts renders browser status blocks with role=status, cancels recheckDepois on leave, and uses drawWhenIdle in verificarFirefox", async () => {
  const { navegacaoWebPage } = await import("../src/hub/pages/navegacaoweb.ts");
  const { isShortcutRecording, stopActiveShortcutRecorder } = await import(
    "../src/hub/shortcut-recorder.ts"
  );
  const { h } = await import("../src/views/dom.ts");

  const regions = ensureLiveRegions(docA);
  const prevInvoke = internals.invoke;
  let firefoxEstadoCalls = 0;
  const firefoxState = "sem_extensao";
  let resolveNextFirefox = null;
  let ctx = null;

  try {
    internals.invoke = async (cmd) => {
      if (cmd.startsWith("plugin:")) return undefined;
      if (cmd === "web_config") {
        return {
          ligado: true,
          dominios: [],
          todosSites: false,
          navegador: "edge",
          atalhoWeb: [],
          modoWeb: "segurar",
        };
      }
      if (cmd === "web_navegador") {
        return { escolhido: "edge", instalados: ["edge"], depuracao: false };
      }
      if (cmd === "web_diagnostico") {
        return { estado: "pronto", versao: "0.42.0", aberto: false };
      }
      if (cmd === "web_navegador_definir") {
        return {
          escolhido: "firefox",
          instalados: ["firefox"],
          depuracao: false,
        };
      }
      if (cmd === "web_firefox_estado") {
        firefoxEstadoCalls += 1;
        if (resolveNextFirefox) {
          const pending = resolveNextFirefox;
          resolveNextFirefox = null;
          return await new Promise((resolve) => {
            pending.resolve = resolve;
          });
        }
        return firefoxState;
      }
      if (cmd === "web_firefox_conectar") return true;
      return undefined;
    };

    const page = docA.createElement("div");
    docA.body.append(page);
    ctx = {
      hero: (_id, title) => h("h1", { text: title }),
      onLeave: null,
    };
    await navegacaoWebPage(page, ctx);
    await tick();
    await tick();

    // Agent Browser + Edge debugging status render as role="status" with aria-live="off"
    const statusNodes = page.querySelectorAll('[role="status"]');
    assert.ok(
      statusNodes.some((n) => /Debugging is off/.test(n.textContent)),
      "Edge debugging status uses role=status",
    );
    assert.ok(
      statusNodes.some((n) => /0\.42\.0/.test(n.textContent)),
      "Agent Browser status uses role=status",
    );
    for (const node of statusNodes) {
      assert.equal(node.getAttribute("aria-live"), "off");
    }

    // Switch to Firefox -> Firefox status renders with role="status" and announces politely
    const browserSelect = page.querySelectorAll("select")[1];
    assert.ok(browserSelect);
    browserSelect.value = "firefox";
    browserSelect.fire("change");
    await tick();
    await tick();

    const ffStatuses = page.querySelectorAll('[role="status"]');
    assert.ok(
      ffStatuses.some((n) => /extension/i.test(n.textContent)),
      "Firefox status uses role=status",
    );
    await wait();
    assert.match(regions.polite.textContent, /extension/i);

    // Start shortcut recording while a verificarFirefox() update resolves:
    // drawWhenIdle() must defer redraw and NOT abort active shortcut recording.
    const recordBtn = page
      .querySelectorAll("button")
      .find((b) => /Change shortcut/.test(b.textContent));
    assert.ok(recordBtn);
    recordBtn.fire("click");
    assert.equal(isShortcutRecording(), true);

    const gate = {};
    resolveNextFirefox = gate;
    const checkBtn = page
      .querySelectorAll("button")
      .find((b) => b.textContent === "Check again");
    assert.ok(checkBtn);
    checkBtn.fire("click");
    await tick();
    gate.resolve("desligado");
    await tick();
    await tick();
    assert.equal(
      isShortcutRecording(),
      true,
      "verificarFirefox uses drawWhenIdle() and does not abort shortcut recording",
    );

    stopActiveShortcutRecorder();
    await tick();
    await wait();
    assert.match(regions.polite.textContent, /Firefox/i);

    // Trigger recheckDepois() via Connect to Firefox, then leave page immediately:
    // ctx.onLeave must cancel the 1500ms timer so no extra web_firefox_estado runs.
    const connectBtn = page
      .querySelectorAll("button")
      .find((b) => b.textContent === "Connect to Firefox");
    assert.ok(connectBtn);
    connectBtn.fire("click");
    await tick();
    await tick();
    const callsBeforeLeave = firefoxEstadoCalls;
    ctx.onLeave?.();
    await wait(50);
    assert.equal(firefoxEstadoCalls, callsBeforeLeave);
  } finally {
    stopActiveShortcutRecorder();
    ctx?.onLeave?.();
    internals.invoke = prevInvoke;
  }
});

test("rotinas.ts showUndoBar announces routine save confirmation politely with keyboard-accessible Desfazer", async () => {
  const { rotinasPage } = await import("../src/hub/pages/rotinas.ts");
  const { h } = await import("../src/views/dom.ts");

  const regions = ensureLiveRegions(docA);
  const prevInvoke = internals.invoke;
  let savedOnce = false;
  let ctx = null;

  try {
    internals.invoke = async (cmd) => {
      if (cmd.startsWith("plugin:")) return undefined;
      if (cmd === "rotinas_view") {
        return {
          rotinas: savedOnce
            ? [
                {
                  id: "rt-1",
                  nome: "Manhã",
                  aprovada: false,
                  impressao: "imp-1",
                  horario: null,
                  vigia: null,
                  passos: [
                    {
                      ferramenta: "volume",
                      descricao: "Ajusta volume",
                      risco: "baixo",
                      argumentos: { nivel: 30 },
                    },
                  ],
                },
              ]
            : [],
          propostas: [],
          ferramentas: [
            {
              id: "volume",
              descricao: "Ajusta volume",
              risco: "baixo",
              esquema: { properties: { nivel: { type: "number" } } },
            },
          ],
          vigias: [],
          cerebroDisponivel: true,
        };
      }
      if (cmd === "rotinas_ler_frase") {
        return {
          kind: "ready",
          rascunho: {
            nome: "Manhã",
            quando: "manual",
            hora: "09:00",
            dias: [],
            data: "",
            ate: "",
            vigia: "",
            passos: [{ ferramenta: "volume", argumentos: { nivel: 30 } }],
          },
        };
      }
      if (cmd === "rotinas_salvar") {
        savedOnce = true;
        return {
          rotinas: [
            {
              id: "rt-1",
              nome: "Manhã",
              aprovada: false,
              impressao: "imp-1",
              horario: null,
              vigia: null,
              passos: [
                {
                  ferramenta: "volume",
                  descricao: "Ajusta volume",
                  risco: "baixo",
                  argumentos: { nivel: 30 },
                },
              ],
            },
          ],
          propostas: [],
          ferramentas: [],
          vigias: [],
          cerebroDisponivel: true,
        };
      }
      if (cmd === "rotinas_apagar") {
        savedOnce = false;
        return {
          rotinas: [],
          propostas: [],
          ferramentas: [],
          vigias: [],
          cerebroDisponivel: true,
        };
      }
      return undefined;
    };

    const page = docA.createElement("div");
    docA.body.append(page);
    ctx = {
      hero: (_id, title) => h("h1", { text: title }),
      onLeave: null,
    };
    await rotinasPage(page, ctx);
    await tick();
    await tick();

    const composerInput = page.querySelector(".rotinas-composer-input");
    assert.ok(composerInput);
    composerInput.value = "ajustar volume para 30%";
    page
      .querySelectorAll("button")
      .find((b) => b.textContent === "Ler rotina")
      .fire("click");
    await tick();
    await tick();

    page
      .querySelectorAll("button")
      .find((b) => b.textContent === "Salvar")
      .fire("click");
    await tick();
    await tick();

    const undoBar = page.querySelector(".rotinas-undo-bar");
    assert.ok(undoBar);
    assert.equal(undoBar.getAttribute("role"), "status");
    assert.equal(undoBar.getAttribute("aria-live"), "off");
    const undoBtn = undoBar
      .querySelectorAll("button")
      .find((b) => b.textContent === "Desfazer");
    assert.ok(undoBtn);
    assert.notEqual(
      docA.activeElement,
      undoBtn,
      "saving routine announces politely without stealing focus to Desfazer",
    );
    await wait();
    assert.equal(
      regions.polite.textContent,
      "Rotina “Manhã” salva (aguardando aprovação).",
    );

    // Focus Desfazer and undo -> bar clears cleanly
    undoBtn.focus();
    undoBtn.fire("click");
    await tick();
    await tick();
    assert.equal(page.querySelector(".rotinas-undo-bar"), null);
  } finally {
    ctx?.onLeave?.();
    internals.invoke = prevInvoke;
  }
});

test("mail.ts rule proposal inspector announces ambiguities assertively and binds mailboxInput and empty condition inputs", async () => {
  const { mailRulesPage } = await import("../src/hub/pages/mail.ts");
  const { h } = await import("../src/views/dom.ts");

  const regions = ensureLiveRegions(docA);
  const prevInvoke = internals.invoke;
  let ctx = null;

  try {
    internals.invoke = async (cmd, args) => {
      if (cmd.startsWith("plugin:")) return undefined;
      if (cmd === "mail_triage") {
        return {
          settings: {
            autoSort: false,
            autoSortSince: null,
            banned: [],
            vip: [],
            rules: [],
          },
          journal: [],
          sent: [],
          today: { sorted: 0, junk: 0, important: 0 },
          windows: true,
          outlookOpen: false,
        };
      }
      if (cmd === "mail_rule_propose") {
        return {
          rule: {
            id: "prop-2",
            name: "Faturas",
            enabled: true,
            conditions: [{ field: "subject", value: "fatura" }],
            action: { kind: "move", mailbox: "" },
          },
          originalSentence: args.sentence,
          ambiguities: [
            "Nome da pasta de destino não informado na frase. Preencha o campo da pasta antes de confirmar.",
          ],
          source: "fallback",
        };
      }
      return undefined;
    };

    const page = docA.createElement("div");
    docA.body.append(page);
    ctx = {
      hero: (_id, title) => h("h1", { text: title }),
      onLeave: null,
    };
    await mailRulesPage(page, ctx);
    await tick();

    const nlInput = page.querySelector(".mail-rule-nl-input");
    nlInput.value = "mover faturas para pasta";
    page
      .querySelectorAll("button")
      .find((b) => b.textContent === "Propor regra")
      .fire("click");
    await tick();
    await tick();

    const banner = page.querySelector(".mail-rule-ambiguity-banner");
    assert.ok(banner);
    assert.equal(banner.getAttribute("role"), "alert");
    assert.equal(banner.getAttribute("aria-live"), "off");
    assert.ok(banner.id);

    const mailboxInput = page.querySelector(".mail-rule-inspector-mailbox");
    assert.equal(mailboxInput.getAttribute("aria-invalid"), "true");
    assert.equal(mailboxInput.getAttribute("aria-describedby"), banner.id);

    await wait();
    assert.match(
      regions.assertive.textContent,
      /Nome da pasta de destino não informado/,
    );

    // Clearing the condition value marks valInput with aria-invalid + aria-describedby
    const condInput = page.querySelector(".mail-rule-cond-value");
    assert.equal(condInput.getAttribute("aria-invalid"), null);
    condInput.value = "";
    condInput.fire("input");
    assert.equal(condInput.getAttribute("aria-invalid"), "true");
    assert.equal(condInput.getAttribute("aria-describedby"), banner.id);
    await wait();
    assert.match(
      regions.assertive.textContent,
      /Preencha o valor de todas as condições/,
    );

    // Filling both clears invalid attributes and hides banner
    condInput.value = "fatura";
    condInput.fire("input");
    assert.equal(condInput.getAttribute("aria-invalid"), null);
    assert.equal(condInput.getAttribute("aria-describedby"), null);

    mailboxInput.value = "Financeiro";
    mailboxInput.fire("input");
    assert.equal(mailboxInput.getAttribute("aria-invalid"), null);
    assert.equal(mailboxInput.getAttribute("aria-describedby"), null);
  } finally {
    ctx?.onLeave?.();
    internals.invoke = prevInvoke;
  }
});

test("memoria.ts and esperando-voce.ts bind empty-field validation with aria-invalid, aria-describedby, focus, assertive alert, and clear-on-input", async () => {
  const { memoriaSecao } = await import("../src/hub/pages/memoria.ts");
  const { buildEsperandoVoceQueue } = await import(
    "../src/views/esperando-voce.ts"
  );
  const { t } = await import("../src/i18n/i18n.ts");

  // Guard: esperando-voce.ts imports fieldErrorSlot from core/live-region directly
  const evSrc = fs.readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "../src/views/esperando-voce.ts",
    ),
    "utf8",
  );
  assert.match(
    evSrc,
    /import\s*\{[^}]*\bfieldErrorSlot\b[^}]*\}\s*from\s*"\.\.\/core\/live-region"/,
  );

  const regions = ensureLiveRegions(docA);
  const prevInvoke = internals.invoke;

  try {
    internals.invoke = async (cmd) => {
      if (cmd.startsWith("plugin:")) return undefined;
      if (cmd === "proativo_memoria") {
        return {
          bloqueada: false,
          itens: [
            {
              id: "mem-1",
              rotulo: "Café: sem açúcar",
              fonte: "sintetica",
              quandoMs: 1_800_000_000_000,
              origem: "declarado",
              tipo: "diaria",
              motivo: "você pediu",
              valor: "sem açúcar",
            },
          ],
        };
      }
      return undefined;
    };

    const secao = memoriaSecao(() => true);
    docA.body.append(secao.el);
    await secao.reload();
    await tick();

    // 1. memoria.ts create form empty submission
    const createInputs = secao.el
      .querySelector('[data-kind="memoria-criar"]')
      .querySelectorAll("input");
    const [campoSujeito, campoValor] = createInputs;
    secao.el
      .querySelectorAll("button")
      .find((b) => b.textContent === t("Save memory"))
      .fire("click");

    const avisoEl = secao.el.querySelector(".ac-error");
    assert.ok(avisoEl?.id);
    assert.equal(campoSujeito.getAttribute("aria-invalid"), "true");
    assert.equal(campoSujeito.getAttribute("aria-describedby"), avisoEl.id);
    assert.equal(campoValor.getAttribute("aria-invalid"), "true");
    assert.equal(campoValor.getAttribute("aria-describedby"), avisoEl.id);
    assert.equal(docA.activeElement, campoSujeito);
    await wait();
    assert.equal(
      regions.assertive.textContent,
      t("Fill in both the subject and what to remember."),
    );

    // Typing clears invalid attributes on each field
    campoSujeito.value = "Tom";
    campoSujeito.fire("input");
    assert.equal(campoSujeito.getAttribute("aria-invalid"), null);
    assert.equal(campoSujeito.getAttribute("aria-describedby"), null);
    campoValor.value = "Direto";
    campoValor.fire("input");
    assert.equal(campoValor.getAttribute("aria-invalid"), null);
    assert.equal(campoValor.getAttribute("aria-describedby"), null);

    // 2. memoria.ts inline edit form empty submission
    secao.el
      .querySelectorAll("button")
      .find((b) => b.textContent === t("Edit"))
      .fire("click");
    const editInput = secao.el
      .querySelector('[data-kind="memoria-editar"]')
      .querySelectorAll("input")[0];
    editInput.value = "   ";
    secao.el
      .querySelectorAll("button")
      .find((b) => b.textContent === t("Save correction"))
      .fire("click");
    assert.equal(editInput.getAttribute("aria-invalid"), "true");
    assert.equal(editInput.getAttribute("aria-describedby"), avisoEl.id);
    assert.equal(docA.activeElement, editInput);
    await wait();
    assert.equal(
      regions.assertive.textContent,
      t("Enter the new value for this memory."),
    );
    editInput.value = "com leite";
    editInput.fire("input");
    assert.equal(editInput.getAttribute("aria-invalid"), null);
    assert.equal(editInput.getAttribute("aria-describedby"), null);

    // 3. esperando-voce.ts empty task title submission
    const nowMs = 1_765_500_000_000;
    const queue = buildEsperandoVoceQueue({
      items: [
        {
          id: "pa-task",
          source: "promise",
          kind: "create_task_proposal",
          title: "Enviar relatório",
          context: "Combinado na reunião",
          actionLabel: "Revisar tarefa",
          state: "awaiting",
          quotaState: "ready",
          createdAtMs: nowMs - 10_000,
          expiresAtMs: nowMs + 60_000,
          decisionToken: "tok-1",
          draftPreview: null,
          taskDraft: { title: "", dueDate: null, dateNote: null },
          receipt: null,
        },
      ],
      nowMs,
      filter: "all",
      onFilter: () => {},
      onExecute: () => {},
      onDismiss: () => {},
      onConfirmTask: async () => {},
    });
    docA.body.append(queue);
    queue
      .querySelectorAll("button")
      .find((b) => b.textContent === "Revisar tarefa")
      .fire("click");

    const titleInput = queue
      .querySelector(".ev-task-form")
      .querySelectorAll("input")
      .find((i) => i.getAttribute("type") === "text");
    assert.ok(titleInput);
    titleInput.value = "   ";
    queue
      .querySelectorAll("button")
      .find((b) => b.textContent === "Confirmar tarefa")
      .fire("click");

    const evErr = queue
      .querySelector(".ev-task-form")
      .querySelector('[role="alert"]');
    assert.ok(evErr?.id);
    assert.equal(evErr.getAttribute("aria-live"), "off");
    assert.equal(titleInput.getAttribute("aria-invalid"), "true");
    assert.equal(titleInput.getAttribute("aria-describedby"), evErr.id);
    assert.equal(docA.activeElement, titleInput);
    await wait();
    assert.equal(
      regions.assertive.textContent,
      "Escreva o título da tarefa antes de confirmar.",
    );

    titleInput.value = "Enviar relatório mensal";
    titleInput.fire("input");
    assert.equal(titleInput.getAttribute("aria-invalid"), null);
    assert.equal(titleInput.getAttribute("aria-describedby"), null);
  } finally {
    internals.invoke = prevInvoke;
  }
});
