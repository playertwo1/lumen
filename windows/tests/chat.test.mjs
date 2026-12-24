// The chat view (src/views/chat.ts) on a fake DOM, through the real bridge:
// the model switcher asks for a provider's models only once it is picked and
// has a key, picking saves the settings, and a streamed answer grows in place.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tick as flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

installFakeDom();
const { buildPrompt } = await import("../src/views/chat.ts");
const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");

/** What the mocked Rust side answers, by command. */
let answers;
const plainInvoke = internals.invoke;
internals.invoke = async (cmd, args) => {
  const result = await plainInvoke(cmd, args);
  if (cmd in answers)
    return typeof answers[cmd] === "function"
      ? answers[cmd](args)
      : answers[cmd];
  return result;
};

let view;
beforeEach(() => {
  calls.length = 0;
  answers = {};
  State.settings = { ...DEFAULT_SETTINGS, chatModels: {} };
  State.chatHistory = [];
  State.stateOverride = null;
  State.view = "prompt";
  State.droppedFile = null;
  State.windowContext = null;
  State.preparedActionContext = null;
  view = buildPrompt(() => {});
  view.sync();
});

const $ = (cls) => view.el.querySelector(cls);
const chips = () => view.el.find(".picker-chip").map((c) => c.textContent);
const models = () => view.el.find(".picker-model").map((m) => m.textContent);

test("the model button shows the active provider's model", () => {
  assert.equal($(".model-name").textContent, "claude-opus-5");
  State.settings = { ...State.settings, chatProvider: "google" };
  view.sync();
  assert.equal($(".model-name").textContent, "gemini-2.0-flash");
  State.settings = { ...State.settings, chatProvider: "ollama" };
  view.sync();
  assert.equal($(".model-name").textContent, "Choose a model");
});

test("a provider without a key is never asked for its models", async () => {
  answers.secret_present = false;
  answers.claude_ready = false;
  $(".model-btn").fire("click");
  await flush();
  assert.ok($(".chat-body").classList.contains("picking"));
  assert.deepEqual(chips(), ["Anthropic", "Google", "OpenAI", "OpenRouter"]);
  assert.equal(sent("claude_ready").length, 1);
  assert.deepEqual(sent("chat_models"), []);
  assert.match($(".picker-status").textContent, /No API key/);
});

test("without a key, Claude Code standing in still lists Claude's models", async () => {
  answers.secret_present = false;
  answers.claude_ready = true;
  answers.chat_models = [{ id: "claude-opus-5", label: "Claude Opus 5" }];
  $(".model-btn").fire("click");
  await flush();
  assert.deepEqual(sent("secret_present"), []);
  assert.deepEqual(sent("chat_models"), [{ provider: "anthropic" }]);
  assert.deepEqual(models(), ["Claude Opus 5"]);
});

test("with a key, the models are listed and picking one saves it", async () => {
  answers.secret_present = true;
  answers.claude_ready = true;
  answers.chat_models = [
    { id: "claude-opus-5", label: "Claude Opus 5" },
    { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
  ];
  $(".model-btn").fire("click");
  await flush();
  assert.deepEqual(sent("chat_models"), [{ provider: "anthropic" }]);
  assert.deepEqual(models(), ["Claude Opus 5", "Claude Sonnet 5"]);
  view.el.find(".picker-model")[1].fire("click");
  assert.equal(State.settings.model, "claude-sonnet-5");
  assert.equal(sent("save_settings").at(-1).settings.model, "claude-sonnet-5");
  assert.ok(!$(".chat-body").classList.contains("picking"));
  assert.equal($(".model-name").textContent, "claude-sonnet-5");
});

test("switching provider saves it and asks the new provider only", async () => {
  answers.secret_present = (args) => args.key === "google-api-key";
  answers.chat_models = (args) =>
    args.provider === "google"
      ? [{ id: "gemini-2.5-flash", label: "gemini-2.5-flash" }]
      : [];
  $(".model-btn").fire("click");
  await flush();
  assert.deepEqual(sent("chat_models"), []);
  view.el.find(".picker-chip")[1].fire("click");
  await flush();
  assert.equal(State.settings.chatProvider, "google");
  assert.deepEqual(sent("chat_models"), [{ provider: "google" }]);
  // The saved model was not offered: the flash one is kept instead, and saved.
  assert.equal(State.settings.chatModels.google, "gemini-2.5-flash");
  assert.equal(
    sent("save_settings").at(-1).settings.chatModels.google,
    "gemini-2.5-flash",
  );
  assert.deepEqual(models(), ["gemini-2.5-flash"]);
});

test("a local answer streams into one reply, then the finished text replaces it", async () => {
  let finish;
  answers.chat_send = () => new Promise((resolve) => (finish = resolve));
  const input = $(".chat-input");
  input.value = "hello";
  $(".send-btn").fire("click");
  await flush();
  view.sync(); // what State.notify() does in the island
  assert.ok($(".model-btn").disabled, "no switching mid-answer");
  assert.ok($(".typing"), "dots until the first visible text");

  emit("chat-delta", ""); // still thinking
  assert.ok($(".typing"));
  emit("chat-delta", "Hel");
  emit("chat-delta", "Hello **there**");
  view.sync(); // another view update mid-stream must not wipe the live answer
  assert.equal($(".typing"), null);
  const replies = view.el.find(".reply");
  assert.equal(replies.length, 1);
  assert.equal(replies[0].find("STRONG")[0].textContent, "there");

  finish({ text: "Hello **there**!" });
  await flush();
  view.sync();
  assert.equal(view.el.find(".reply").length, 1);
  assert.equal(view.el.find(".reply")[0].textContent, "Hello there!");
  assert.deepEqual(
    State.chatHistory.map((m) => m.role),
    ["user", "assistant"],
  );
  assert.ok(!$(".model-btn").disabled);
});

test("the field stays enabled mid-answer and keeps focus when the answer arrives", async () => {
  let finish;
  answers.chat_send = () => new Promise((resolve) => (finish = resolve));
  const input = $(".chat-input");
  const focused = [];
  input.focus = () => focused.push(input.disabled ? "disabled" : "enabled");
  input.value = "hello";
  $(".send-btn").fire("click");
  await flush();
  view.sync(); // mid-answer: the field stays unlocked for mid-turn follow-ups
  assert.equal(input.disabled, false);

  finish({ text: "Hi!" });
  await flush(); // no sync yet: in the island it runs on the next frame
  assert.equal(input.disabled, false);
  assert.deepEqual(focused, ["enabled"]);
});

test("a failed answer stays in prompt view, restores the prompt, focuses input, and shows inline recovery actions", async () => {
  answers.chat_send = () => Promise.reject(new Error("no key"));
  const input = $(".chat-input");
  const focused = [];
  input.focus = () => focused.push(input.disabled ? "disabled" : "enabled");
  input.value = "hello";
  $(".send-btn").fire("click");
  await flush();
  await flush();
  view.sync();
  assert.equal(State.view, "prompt");
  assert.equal(input.value, "hello");
  assert.equal(input.disabled, false);
  assert.deepEqual(focused, ["enabled"]);
  assert.equal($(".mochi-run-error").hidden, false);
  assert.match(
    $(".mochi-run-error").textContent,
    /Não foi possível enviar a mensagem\..*Configurações/i,
  );
  assert.ok($(".mochi-error-retry"), "shows Try again button");
  assert.ok($(".mochi-error-switch"), "shows Switch model button");
  assert.ok($(".mochi-error-settings"), "shows Open Settings for key error");
  assert.ok($(".mochi-error-dismiss"), "shows Discard button");
});

test("prompt restore preserves a new draft typed while waiting for a failed send", async () => {
  let rejectSend;
  answers.chat_send = () => new Promise((_, reject) => (rejectSend = reject));
  const input = $(".chat-input");
  input.value = "first prompt";
  $(".send-btn").fire("click");
  await flush();
  assert.equal(input.value, "");

  input.value = "new draft";
  rejectSend(new Error("rate limit"));
  await flush();
  await flush();
  view.sync();

  assert.equal(input.value, "new draft");
  assert.ok($(".mochi-error-retry"));
  assert.equal(
    $(".mochi-error-settings"),
    null,
    "rate limit error does not show Open Settings",
  );
});

test("clicking Try again resubmits saved prompt and context without duplicating history and clears the error", async () => {
  let attempt = 0;
  answers.chat_send = () => {
    attempt += 1;
    if (attempt === 1) return Promise.reject(new Error("timeout"));
    return Promise.resolve({ text: "recovered answer" });
  };
  State.windowContext = {
    appName: "Edge",
    title: "Spec",
    url: "example.com/spec",
  };
  const input = $(".chat-input");
  input.value = "summarize this";
  $(".send-btn").fire("click");
  await flush();
  await flush();
  view.sync();

  assert.equal(State.chatHistory.length, 0);
  assert.equal(input.value, "summarize this");
  assert.equal($(".mochi-run-error").hidden, false);

  $(".mochi-error-retry").fire("click");
  await flush();
  await flush();
  view.sync();

  const reqs = sent("chat_send");
  assert.equal(reqs.length, 2);
  assert.equal(reqs[1].query, "summarize this");
  assert.deepEqual(reqs[1].context, {
    kind: "window",
    appName: "Edge",
    title: "Spec",
    url: "example.com/spec",
  });
  assert.equal(State.chatHistory.length, 2);
  assert.deepEqual(
    State.chatHistory.map((m) => m.role),
    ["user", "assistant"],
  );
  assert.equal($(".mochi-run-error").hidden, true);
  assert.equal(input.value, "");
});

test("clicking Switch model opens the picker inline while keeping restored prompt intact", async () => {
  answers.secret_present = false;
  answers.claude_ready = false;
  answers.chat_send = () => Promise.reject(new Error("overloaded"));
  const input = $(".chat-input");
  input.value = "keep my prompt";
  $(".send-btn").fire("click");
  await flush();
  await flush();
  view.sync();

  $(".mochi-error-switch").fire("click");
  await flush();
  assert.ok($(".chat-body").classList.contains("picking"));
  assert.equal(input.value, "keep my prompt");
});

test("clicking Open Settings opens settings and Discard hides the error banner", async () => {
  answers.chat_send = () =>
    Promise.reject(new Error("No API key — add it in Settings."));
  $(".chat-input").value = "hello";
  $(".send-btn").fire("click");
  await flush();
  await flush();
  view.sync();

  $(".mochi-error-settings").fire("click");
  await flush();
  assert.equal(sent("open_settings_window").length, 1);

  $(".mochi-error-dismiss").fire("click");
  await flush();
  view.sync();
  assert.equal($(".mochi-run-error").hidden, true);
  assert.equal($(".mochi-run-error").textContent, "");
});

test("embedded Big Panel mode shows the same inline error recovery controls", async () => {
  const embedded = buildPrompt(() => {}, {
    active: () => true,
    embedded: true,
  });
  embedded.sync();
  answers.chat_send = () => Promise.reject(new Error("quota exceeded"));
  const input = embedded.el.querySelector(".chat-input");
  input.value = "embedded question";
  embedded.el.querySelector(".send-btn").fire("click");
  await flush();
  await flush();
  embedded.sync();

  assert.equal(input.value, "embedded question");
  const banner = embedded.el.querySelector(".mochi-run-error");
  assert.equal(banner.hidden, false);
  assert.ok(embedded.el.querySelector(".mochi-error-retry"));
  assert.ok(embedded.el.querySelector(".mochi-error-switch"));
  assert.ok(embedded.el.querySelector(".mochi-error-settings"));
  assert.ok(embedded.el.querySelector(".mochi-error-dismiss"));
});

test("model picker loadModels error shows an inline Try again button that retries chat_models", async () => {
  answers.secret_present = true;
  answers.claude_ready = true;
  let attempt = 0;
  answers.chat_models = () => {
    attempt += 1;
    if (attempt === 1) return Promise.reject(new Error("connection timed out"));
    return [{ id: "claude-opus-5", label: "Claude Opus 5" }];
  };

  $(".model-btn").fire("click");
  await flush();
  await flush();

  assert.equal(sent("chat_models").length, 1);
  assert.match(
    $(".picker-status").textContent,
    /Não foi possível carregar os modelos do provedor\..*demorou demais/i,
  );
  const retryBtn = $(".picker-retry");
  assert.ok(retryBtn, "picker status renders inline Try again button");

  retryBtn.fire("click");
  await flush();
  await flush();

  assert.equal(sent("chat_models").length, 2);
  assert.deepEqual(models(), ["Claude Opus 5"]);
});

// Mochi dropped on another app's window (desktop.rs → island/desktop.ts).
const docs = { appName: "Edge", title: "Docs", url: "learn.microsoft.com/x" };
const ask = async (text) => {
  $(".chat-input").value = text;
  $(".send-btn").fire("click");
  await flush();
  await flush();
};

test("a window rides with the next question once, even mid-conversation, its title in the chip", async () => {
  answers.chat_send = { text: "ok" };
  State.chatHistory = [
    { id: 900, role: "user", content: "earlier" },
    { id: 901, role: "assistant", content: "yes" },
  ];
  State.windowContext = docs;
  view.sync();
  assert.equal($(".chip-row").textContent, "Docs");

  await ask("what is this?");
  assert.deepEqual(sent("chat_send")[0].context, { kind: "window", ...docs });
  assert.equal(State.windowContext, null);
  assert.equal(State.chatHistory.length, 4, "the earlier turns stay");
  view.sync();
  assert.equal($(".chip-row").textContent, "");

  await ask("and then?");
  assert.equal(sent("chat_send")[1].context, null);
});

test("a failed question keeps the window for the next try", async () => {
  answers.chat_send = () => Promise.reject(new Error("offline"));
  State.windowContext = docs;
  await ask("what is this?");
  assert.deepEqual(State.windowContext, docs);
});

test("ChatGPT conectado pelo plano lista modelos no chat sem precisar de openai-api-key", async () => {
  answers.secret_present = false;
  answers.claude_ready = false;
  answers.chatgpt_status = {
    accounts: [
      {
        profileId: "p1",
        label: "Conta 1",
        connected: true,
        planEnabled: true,
        active: true,
      },
    ],
    activeProfileId: "p1",
  };
  answers.chat_models = (args) =>
    args.provider === "chatgpt" ? [{ id: "gpt-5.4", label: "GPT-5.4" }] : [];

  $(".model-btn").fire("click");
  await flush();
  await flush();
  assert.deepEqual(chips(), [
    "Anthropic",
    "Google",
    "OpenAI",
    "ChatGPT",
    "OpenRouter",
  ]);

  const chatGptChip = view.el
    .find(".picker-chip")
    .find((c) => c.textContent === "ChatGPT");
  chatGptChip.fire("click");
  await flush();
  await flush();

  assert.equal(State.settings.chatProvider, "chatgpt");
  assert.equal(State.settings.chatModels.chatgpt, "gpt-5.4");
  assert.deepEqual(models(), ["GPT-5.4"]);
  assert.equal($(".model-name").textContent, "gpt-5.4 · Plano ChatGPT");
});

test("chatProvider chatgpt sem conta conectada orienta abrir Configurações sem pedir modelos", async () => {
  State.settings = { ...State.settings, chatProvider: "chatgpt" };
  view.sync();
  answers.chatgpt_status = { accounts: [], activeProfileId: null };
  $(".model-btn").fire("click");
  await flush();
  await flush();
  assert.deepEqual(sent("chat_models"), []);
  assert.match($(".picker-status").textContent, /Conecte uma conta ChatGPT/);
});

test("copy button copies user and assistant messages, shows check feedback for 1500ms, and announces", async () => {
  const copied = [];
  const prevNavigator = Object.getOwnPropertyDescriptor(
    globalThis,
    "navigator",
  );
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (text) => {
          copied.push(text);
        },
      },
    },
  });

  const timers = [];
  const prevSetTimeout = window.setTimeout;
  const prevClearTimeout = window.clearTimeout;
  window.setTimeout = (fn, ms, ...args) => {
    if (ms === 1500) {
      timers.push({ fn, ms });
      return timers.length;
    }
    return prevSetTimeout(fn, ms, ...args);
  };
  window.clearTimeout = (id) => prevClearTimeout(id);

  try {
    State.chatHistory = [
      { id: 1, role: "user", content: "What is 2 + 2?" },
      { id: 2, role: "assistant", content: "The answer is **4**." },
    ];
    view.sync();

    const copyButtons = view.el.find(".chat-action-copy");
    assert.equal(copyButtons.length, 2);

    copyButtons[0].fire("click");
    await flush();
    assert.deepEqual(copied, ["What is 2 + 2?"]);
    assert.ok(copyButtons[0].classList.contains("done"));
    assert.equal(timers.at(-1).ms, 1500);

    copyButtons[1].fire("click");
    await flush();
    assert.deepEqual(copied, ["What is 2 + 2?", "The answer is **4**."]);
    assert.ok(copyButtons[1].classList.contains("done"));
    assert.equal(timers.at(-1).ms, 1500);

    // Firing the 1500ms timeout restores the button state.
    timers[0].fn();
    timers[1].fn();
    assert.ok(!copyButtons[0].classList.contains("done"));
    assert.ok(!copyButtons[1].classList.contains("done"));
  } finally {
    window.setTimeout = prevSetTimeout;
    window.clearTimeout = prevClearTimeout;
    if (prevNavigator) {
      Object.defineProperty(globalThis, "navigator", prevNavigator);
    } else {
      delete globalThis.navigator;
    }
  }
});

test("regenerate after switching models rewinds history and resends the preceding prompt", async () => {
  answers.secret_present = true;
  answers.claude_ready = true;
  answers.chat_models = [
    { id: "claude-opus-5", label: "Claude Opus 5" },
    { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
  ];
  let replyCount = 0;
  answers.chat_send = () => {
    replyCount += 1;
    return Promise.resolve({ text: `regenerated reply ${replyCount}` });
  };

  State.chatHistory = [
    { id: 1, role: "user", content: "first question" },
    { id: 2, role: "assistant", content: "first answer" },
    { id: 3, role: "user", content: "second question" },
    { id: 4, role: "assistant", content: "old second answer" },
  ];
  view.sync();

  // Switch model inline before regenerating.
  $(".model-btn").fire("click");
  await flush();
  view.el.find(".picker-model")[1].fire("click");
  assert.equal(State.settings.model, "claude-sonnet-5");

  const regenButtons = view.el.find(".chat-action-regenerate");
  assert.equal(regenButtons.length, 2);
  regenButtons[1].fire("click");
  await flush();
  await flush();
  view.sync();

  assert.deepEqual(sent("chat_rewind"), [{ keepMessages: 2 }]);
  assert.equal(sent("chat_send").length, 1);
  assert.equal(sent("chat_send")[0].query, "second question");
  assert.deepEqual(
    State.chatHistory.map((m) => [m.role, m.content]),
    [
      ["user", "first question"],
      ["assistant", "first answer"],
      ["user", "second question"],
      ["assistant", "regenerated reply 1"],
    ],
  );
  // Even though history length is still 4, renderedKey was reset so the DOM updated.
  assert.equal(view.el.find(".reply")[1].textContent, "regenerated reply 1");
});

test("edit and resend supports Escape cancel, ignores empty edits, and rewinds on Enter", async () => {
  answers.chat_send = () => Promise.resolve({ text: "updated answer" });
  State.chatHistory = [
    { id: 1, role: "user", content: "first prompt" },
    { id: 2, role: "assistant", content: "first reply" },
    { id: 3, role: "user", content: "follow up" },
    { id: 4, role: "assistant", content: "follow up reply" },
  ];
  view.sync();

  // Open editor on first user prompt and cancel with Escape: history stays intact.
  const firstRowActions = view.el.find(".chat-actions")[0];
  assert.equal(Boolean(firstRowActions.hidden), false);
  const editButtons = view.el.find(".chat-action-edit");
  assert.equal(editButtons.length, 2);
  editButtons[0].fire("click");
  let editor = $(".chat-edit-input");
  assert.ok(editor);
  assert.equal(
    firstRowActions.hidden,
    true,
    "chat actions hidden while editing",
  );
  assert.equal(editor.value, "first prompt");
  editor.value = "discarded draft";
  editor.fire("keydown", { key: "Escape" });
  assert.equal($(".chat-edit-input"), null);
  assert.equal(
    firstRowActions.hidden,
    false,
    "chat actions restored after closing editor",
  );
  assert.equal(State.chatHistory.length, 4);
  assert.deepEqual(sent("chat_rewind"), []);

  // Reopen editor, try submitting an empty edit: ignored.
  editButtons[0].fire("click");
  editor = $(".chat-edit-input");
  editor.value = "   ";
  editor.fire("keydown", { key: "Enter" });
  assert.ok($(".chat-edit-input"), "empty edit keeps editor open");
  assert.deepEqual(sent("chat_rewind"), []);
  assert.deepEqual(sent("chat_send"), []);

  // Submit a non-empty edit with Enter: rewinds to index 0 and resends.
  editor.value = "edited first prompt";
  editor.fire("keydown", { key: "Enter" });
  await flush();
  await flush();
  view.sync();

  assert.deepEqual(sent("chat_rewind"), [{ keepMessages: 0 }]);
  assert.equal(sent("chat_send").length, 1);
  assert.equal(sent("chat_send")[0].query, "edited first prompt");
  assert.deepEqual(
    State.chatHistory.map((m) => [m.role, m.content]),
    [
      ["user", "edited first prompt"],
      ["assistant", "updated answer"],
    ],
  );
  assert.equal(view.el.find(".bubble")[0].textContent, "edited first prompt");
  assert.equal(view.el.find(".reply")[0].textContent, "updated answer");
});

test("regenerate and edit are disabled while sending, and live/typing nodes have no action bar", async () => {
  let finish;
  answers.chat_send = () => new Promise((resolve) => (finish = resolve));

  State.chatHistory = [
    { id: 1, role: "user", content: "q1" },
    { id: 2, role: "assistant", content: "a1" },
  ];
  view.sync();

  const input = $(".chat-input");
  input.value = "q2";
  $(".send-btn").fire("click");
  await flush();
  view.sync();

  // Existing message rows have disabled edit/regenerate buttons while sending.
  for (const btn of view.el.find(".chat-action-edit")) {
    assert.equal(btn.disabled, true);
  }
  for (const btn of view.el.find(".chat-action-regenerate")) {
    assert.equal(btn.disabled, true);
  }

  // Typing dots row has no .chat-actions bar.
  const typingRow = $(".typing").parentElement;
  assert.equal(typingRow.querySelector(".chat-actions"), null);

  // Live streaming node has no .chat-actions bar.
  emit("chat-delta", "streaming...");
  const liveRow = view.el.find(".reply").at(-1).parentElement;
  assert.equal(liveRow.querySelector(".chat-actions"), null);

  // Clicking disabled buttons does not trigger chat_rewind.
  view.el.find(".chat-action-regenerate")[0].fire("click");
  view.el.find(".chat-action-edit")[0].fire("click");
  assert.deepEqual(sent("chat_rewind"), []);

  finish({ text: "done" });
  await flush();
  view.sync();

  for (const btn of view.el.find(".chat-action-edit")) {
    assert.equal(btn.disabled, false);
  }
  for (const btn of view.el.find(".chat-action-regenerate")) {
    assert.equal(btn.disabled, false);
  }
});

test("Escape bubbles from the chat input when the picker is closed and stops when open", async () => {
  const bubbled = [];
  view.el.addEventListener("keydown", (e) => bubbled.push(e.key));

  const closedEv = $(".chat-input").fire("keydown", { key: "Escape" });
  assert.equal(closedEv.defaultPrevented, false);
  assert.deepEqual(bubbled, ["Escape"]);

  answers.secret_present = false;
  answers.claude_ready = false;
  $(".model-btn").fire("click");
  await flush();
  assert.ok($(".chat-body").classList.contains("picking"));

  const openEv = $(".chat-input").fire("keydown", { key: "Escape" });
  assert.equal(openEv.defaultPrevented, true);
  assert.ok(!$(".chat-body").classList.contains("picking"));
  assert.deepEqual(bubbled, ["Escape"]);

  $(".chat-input").fire("keydown", { key: "Tab" });
  $(".chat-input").fire("keydown", { key: "a" });
  assert.deepEqual(bubbled, ["Escape", "Tab"]);
});

test("preparedActionContext exibe chip removível, não envia sozinho e anexa contexto somente leitura ao enviar", async () => {
  answers.chat_send = { text: "Tom adequado.", threadId: "t-pa-1" };
  State.setPreparedActionContext({
    id: "pa-chat-1",
    source: "email",
    title: "Responder Maria",
    context: "Fatura de dezembro",
    draftPreview: "Olá Maria, recebi a fatura.",
  });
  view.sync();

  // Não envia nada automaticamente ao abrir com contexto.
  assert.equal(sent("chat_send").length, 0);
  const chip = view.el.querySelector(".ev-chat-context-chip");
  assert.ok(chip, "exibe chip de contexto da ação preparada");
  assert.match(chip.textContent, /E-mail: Responder Maria/);

  // Botão remover limpa o chip sem enviar nada.
  const removeBtn = view.el.querySelector(".ev-context-remove");
  assert.ok(removeBtn, "chip oferece botão para remover contexto");
  removeBtn.fire("click");
  view.sync();
  assert.equal(State.preparedActionContext, null);
  assert.equal(view.el.querySelector(".ev-chat-context-chip"), null);
  assert.equal(sent("chat_send").length, 0);

  // Recarrega contexto e envia pergunta explícita do usuário.
  State.setPreparedActionContext({
    id: "pa-chat-2",
    source: "daily_briefing",
    title: "Cobrar Bruno",
    context: "Sem retorno há 3 dias",
    draftPreview: "Oi Bruno, conseguiu ver?",
  });
  view.sync();
  const input = $(".chat-input");
  input.value = "Esse tom está direto demais?";
  $(".send-btn").fire("click");
  await flush();

  const callsSent = sent("chat_send");
  assert.equal(callsSent.length, 1);
  assert.match(callsSent[0].query, /Resumo do dia/);
  assert.match(callsSent[0].query, /Cobrar Bruno/);
  assert.match(callsSent[0].query, /Oi Bruno, conseguiu ver\?/);
  assert.match(callsSent[0].query, /Esse tom está direto demais\?/);
  // Contexto é limpo após o envio bem-sucedido.
  assert.equal(State.preparedActionContext, null);
});

test("chat toolbar wraps and lets the model button shrink instead of clipping", () => {
  const css = readFileSync(
    new URL("../src/style.css", import.meta.url),
    "utf8",
  );
  const modelRowRule = css.match(/\.model-row\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(modelRowRule, /flex-wrap:\s*wrap\s*;/);
  assert.match(modelRowRule, /align-items:\s*center\s*;/);
  assert.match(modelRowRule, /gap:\s*6px\s*;/);

  const modelBtnRule = css.match(/\.model-btn\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(modelBtnRule, /min-width:\s*0\s*;/);

  const modelBtnSvgRule = css.match(/\.model-btn\s+svg\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(modelBtnSvgRule, /flex-shrink:\s*0\s*;/);

  const mailToggleRule = css.match(/\.mail-toggle\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(mailToggleRule, /flex-shrink:\s*0\s*;/);

  const historyNewRule =
    css.match(/\.chat-history-btn,\s*\.chat-new-btn\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(historyNewRule, /flex-shrink:\s*0\s*;/);
});

test("prefill and State.pendingChatPrompt populate and focus chat input without auto-sending", () => {
  view.prefill?.("Analise esta mudança do radar");
  assert.equal($(".chat-input").value, "Analise esta mudança do radar");
  assert.equal(document.activeElement, $(".chat-input"));
  assert.equal(sent("chat_send").length, 0);

  $(".chat-input").value = "";
  State.view = "prompt";
  State.pendingChatPrompt = "Analise mudança via Hub";
  view.sync();
  assert.equal($(".chat-input").value, "Analise mudança via Hub");
  assert.equal(State.pendingChatPrompt, null);
  assert.equal(sent("chat_send").length, 0);
});

test("falha ao enviar com cartão anexado: o campo volta só com a pergunta do dono e o chip já saiu do compositor", async () => {
  let rejectSend;
  answers.chat_send = () => new Promise((_, reject) => (rejectSend = reject));
  State.setPreparedActionContext({
    id: "pa-chat-falha",
    source: "email",
    title: "Responder Maria",
    context: "Fatura de dezembro",
    draftPreview: "Olá Maria, recebi a fatura.",
  });
  view.sync();
  const input = $(".chat-input");
  input.value = "Esse tom está bom?";
  $(".send-btn").fire("click");
  await flush();
  assert.equal(
    State.preparedActionContext,
    null,
    "o chip não vai à pergunta seguinte",
  );

  rejectSend(new Error("rate limit"));
  await flush();
  await flush();
  view.sync();
  assert.equal(input.value, "Esse tom está bom?");
  assert.doesNotMatch(input.value, /external_context|Contexto da ação/);
});

test("trocar a conversa tira o cartão anexado do compositor", () => {
  State.setPreparedActionContext({
    id: "pa-chat-troca",
    source: "email",
    title: "Responder Maria",
    context: "Fatura de dezembro",
    draftPreview: null,
  });
  State.setChatThread("t-outra-conversa", []);
  assert.equal(State.preparedActionContext, null);
});

test("mensagem enfileirada durante turno ativo preserva o cartão anexado no auto-envio e no Enviar agora", async () => {
  let resolveFirst;
  let sendCount = 0;
  answers.chat_send = () => {
    sendCount += 1;
    if (sendCount === 1) {
      return new Promise((resolve) => {
        resolveFirst = resolve;
      });
    }
    return Promise.resolve({ text: "ok" });
  };
  answers.mochi_queue_message = (args) => [{ id: 42, text: args.text }];

  const input = $(".chat-input");
  input.value = "Primeira pergunta";
  $(".send-btn").fire("click");
  await flush();

  // Anexa um cartão preparado enquanto o primeiro turno está em andamento e enfileira.
  State.setPreparedActionContext({
    id: "pa-queued-1",
    source: "email",
    title: "Responder Ana",
    context: "Proposta comercial",
    draftPreview: "Oi Ana, segue a proposta.",
  });
  view.sync();
  input.value = "Pode revisar o tom?";
  $(".send-btn").fire("click");
  await flush();

  // O chip foi limpo do compositor após enfileirar.
  assert.equal(State.preparedActionContext, null);

  // Quando o primeiro turno termina, a fila auto-envia com o contexto do cartão embrulhado.
  resolveFirst({ text: "Resposta 1" });
  await flush();
  await flush();
  await flush();

  const reqs = sent("chat_send");
  assert.equal(reqs.length, 2);
  assert.match(reqs[1].query, /Responder Ana/);
  assert.match(reqs[1].query, /Pode revisar o tom\?/);
});

test("falha ao enviar com cartão anexado restaura o chip de contexto se o compositor continuar vazio", async () => {
  let rejectSend;
  answers.chat_send = () => new Promise((_, reject) => (rejectSend = reject));
  State.setPreparedActionContext({
    id: "pa-restore-err",
    source: "email",
    title: "Responder Carlos",
    context: "Prazo de entrega",
    draftPreview: "Oi Carlos, envio amanhã.",
  });
  view.sync();

  const input = $(".chat-input");
  input.value = "Está educado?";
  $(".send-btn").fire("click");
  await flush();
  assert.equal(State.preparedActionContext, null);

  rejectSend(new Error("timeout"));
  await flush();
  await flush();
  view.sync();

  assert.equal(input.value, "Está educado?");
  assert.equal(State.preparedActionContext?.id, "pa-restore-err");
});
