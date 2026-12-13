import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals } from "./tauri.mjs";
import { tick } from "./helpers.mjs";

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

const wait = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

let docA;
beforeEach(() => {
  calls.length = 0;
  installFakeDom();
  globalThis.addEventListener ??= () => {};
  globalThis.removeEventListener ??= () => {};
  docA = globalThis.document;
});

const { announce, alertBanner, ensureLiveRegions, statusBanner } = await import(
  "../src/core/live-region.ts"
);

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

test("announce routes polite and assertive messages and uses clear-then-set for identical repeats", async () => {
  const regions = ensureLiveRegions(docA);
  assert.ok(regions);

  announce("Salvo com sucesso", { politeness: "polite", doc: docA });
  assert.equal(
    regions.polite.textContent,
    "",
    "cleared immediately before async commit",
  );
  await wait(15);
  assert.equal(regions.polite.textContent, "Salvo com sucesso");
  assert.equal(regions.assertive.textContent, "");

  // Identical repeat still clears synchronously and re-populates asynchronously.
  announce("Salvo com sucesso", { politeness: "polite", doc: docA });
  assert.equal(
    regions.polite.textContent,
    "",
    "re-cleared for repeated identical message",
  );
  await wait(15);
  assert.equal(regions.polite.textContent, "Salvo com sucesso");

  // Assertive message goes to the alert region independently.
  announce("Permissão necessária", { politeness: "assertive", doc: docA });
  assert.equal(regions.assertive.textContent, "");
  await wait(15);
  assert.equal(regions.assertive.textContent, "Permissão necessária");
});

test("announce throttles rapid polite bursts and delivers the latest phrase", async () => {
  const regions = ensureLiveRegions(docA);
  assert.ok(regions);

  announce("Primeira frase", {
    politeness: "polite",
    throttleMs: 80,
    doc: docA,
  });
  await wait(15);
  assert.equal(regions.polite.textContent, "Primeira frase");

  // Rapid burst within throttle window: intermediate phrase is coalesced.
  announce("Segunda frase", {
    politeness: "polite",
    throttleMs: 80,
    doc: docA,
  });
  announce("Terceira frase", {
    politeness: "polite",
    throttleMs: 80,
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
  await wait(15);
  assert.equal(regions.assertive.textContent, "Microfone indisponível");

  // Once the throttle window finishes, the latest polite phrase is spoken.
  await wait(90);
  assert.equal(regions.polite.textContent, "Terceira frase");
});

test("statusBanner and alertBanner apply ARIA roles and announce only when mounted visibly with text", async () => {
  const regions = ensureLiveRegions(docA);
  assert.ok(regions);

  const hiddenErr = alertBanner({
    class: "notice err",
    hidden: true,
    text: "Oculto",
  });
  assert.equal(hiddenErr.getAttribute("role"), "alert");
  assert.equal(hiddenErr.getAttribute("aria-live"), "assertive");
  const hiddenStyle = statusBanner({
    class: "notice ok",
    style: "display:none",
    text: "Invisível",
  });
  assert.equal(hiddenStyle.getAttribute("role"), "status");
  assert.equal(hiddenStyle.getAttribute("aria-live"), "polite");
  await wait(15);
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
  assert.equal(ok.getAttribute("aria-live"), "polite");
  const err = alertBanner({ class: "notice err", text: "Falha ao gravar." });
  assert.equal(err.className, "notice err");
  assert.equal(err.getAttribute("role"), "alert");
  assert.equal(err.getAttribute("aria-live"), "assertive");

  await wait(15);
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
  await wait(15);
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
  await wait(15);
  assert.match(regions.assertive.textContent, /Deseja continuar\?/);

  // Error -> assertive
  State.tasks = [
    {
      id: "t2",
      name: "n8n",
      color: "#f00",
      source: "n8n",
      status: "error",
      steps: ["Timeout 504"],
      finalLine: "",
    },
  ];
  State.focusId = "t2";
  views.get("error").sync();
  await wait(15);
  assert.match(regions.assertive.textContent, /Timeout 504/);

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
  await wait(15);
  assert.match(regions.polite.textContent, /Build concluído/);

  // Note -> polite
  State.noteMessage = "Copiado para a área de transferência.";
  views.get("note").sync();
  await wait(15);
  assert.equal(
    regions.polite.textContent,
    "Copiado para a área de transferência.",
  );
  assert.equal(
    docA.activeElement,
    approvalDialog,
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
    await wait(15);
    assert.equal(log.getAttribute("aria-busy"), "true");

    // Stream raw token deltas: should NOT overwrite polite region with partial tokens.
    regions.polite.textContent = "";
    emit("chat-delta", "Par");
    emit("chat-delta", "Parcial");
    await wait(15);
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
    await wait(15);
    assert.equal(log.getAttribute("aria-busy"), null);
    assert.equal(regions.polite.textContent, "Resposta final pronta.");

    // Run error announces assertively.
    emit("mochi-run-state", {
      state: "failed",
      tool: null,
      detail: "Falha no provedor",
    });
    await wait(15);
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
  await wait(15);
  assert.equal(regions.polite.textContent, "Enviar relatório");

  // Re-rendering the same confirmed text does not re-announce.
  regions.polite.textContent = "";
  livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: { confirmed: "Enviar relatório", provisional: "amanhã cedo" },
  });
  await wait(15);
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
  assert.equal(amb.getAttribute("aria-live"), "polite");
  const err = card.querySelector(".task-error");
  assert.ok(err);
  assert.equal(err.getAttribute("role"), "alert");
  await wait(15);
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
  await wait(15);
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
  assert.equal(errNotice.getAttribute("aria-live"), "assertive");
  await wait(15);
  assert.match(regions.assertive.textContent, /4/);
});

test("Hub exposes role=status on hub-status and announces debounced search results and empty state", async () => {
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
  const regions = ensureLiveRegions(docA);

  const statusLine = root.querySelector(".hub-status");
  assert.ok(statusLine);
  assert.equal(statusLine.getAttribute("role"), "status");
  assert.equal(statusLine.getAttribute("aria-live"), "polite");

  const trigger = root.querySelector(".hub-palette-trigger");
  assert.ok(trigger);
  trigger.fire("click");

  const searchInput = docA.body.querySelector(".hub-palette-input");
  assert.ok(searchInput);

  // Empty search result announces politely after debounce (use # scope to omit contextual new-task row)
  searchInput.value = "#zzzz-nonexistent-task-xyz";
  searchInput.fire("input");
  await wait(300);
  const emptyEl = docA.body.querySelector(".hub-palette-empty");
  assert.ok(emptyEl);
  assert.equal(emptyEl.getAttribute("role"), "status");
  assert.equal(regions.polite.textContent, emptyEl.textContent);

  // Matching search result announces result count politely after debounce
  searchInput.value = "Claude";
  searchInput.fire("input");
  await wait(300);
  assert.match(regions.polite.textContent, /resultado/);
  searchInput.fire("keydown", { key: "Escape" });
});
