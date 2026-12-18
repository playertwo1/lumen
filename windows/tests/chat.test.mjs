// The chat view (src/views/chat.ts) on a fake DOM, through the real bridge:
// the model switcher asks for a provider's models only once it is picked and
// has a key, picking saves the settings, and a streamed answer grows in place.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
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
