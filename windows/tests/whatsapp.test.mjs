// WhatsApp (experimental): the page's rules in src/core/whatsapp.ts, the pill's reactions in
// src/island/whatsapp.ts, the card in src/views/whatsapp.ts. The gateway side — payloads,
// signatures, filters, the inbox, the installer — is tested in src-tauri/src/whatsapp/.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { calls, emit, internals, sent, resetCalls } from "./tauri.mjs";
import { installFakeDom } from "./fakedom.mjs";
import {
  DEFAULT_URLS,
  IDLE_WHATSAPP,
  SILENCE_FOREVER,
  SILENCE_OPTIONS,
  WHATSAPP_ID,
  WhatsApp,
  canSend,
  duration,
  initials,
  installError,
  installFailure,
  installStepLabel,
  keyAction,
  lastMessages,
  linkColor,
  linkLabel,
  preview,
  sendErrorLabel,
  showsLinkState,
  silenceLabel,
  silenceUntil,
  testResultLabel,
  timeAgo,
  webhookLine,
} from "../src/core/whatsapp.ts";
import { RESET_AFTER_MS } from "../src/island/pill-alert.ts";
import {
  handlePillEvent,
  registerWhatsAppHandlers,
} from "../src/island/whatsapp.ts";
import { buildWhatsAppCard } from "../src/views/whatsapp.ts";
import { pillDefinition } from "../src/core/pills.ts";
import { DEFAULT_SETTINGS, State } from "../src/core/state.ts";
import { lookup, setLanguage } from "../src/i18n/i18n.ts";

beforeEach(resetCalls);

installFakeDom();

const NOW = 1_800_000_000_000;

const msg = (over = {}) => ({
  id: "m1",
  chat: "15555550123@s.whatsapp.net",
  sender: "15555550123@s.whatsapp.net",
  senderName: "",
  text: "Hello",
  media: { kind: "none" },
  date: NOW - 30_000,
  fromMe: false,
  mentionsMe: false,
  ...over,
});

const conversation = (over = {}) => ({
  id: "15555550123@s.whatsapp.net",
  name: "Marie",
  isGroup: false,
  messages: [msg()],
  unread: 1,
  lastActivity: NOW - 30_000,
  ...over,
});

const connected = (over = {}) => ({
  ...IDLE_WHATSAPP,
  on: true,
  link: { state: "connected" },
  ...over,
});

// ── The pure rules (WhatsAppModels.swift, WhatsAppViews.swift) ─────────────────

test("initials: the first letters of two words, # when there are none", () => {
  assert.equal(initials("Marie Curie"), "MC");
  assert.equal(initials("jean-luc picard"), "JL");
  assert.equal(initials("Élodie"), "É");
  assert.equal(initials("+15555550123"), "#");
  assert.equal(initials(""), "#");
  assert.equal(duration(12), "0:12");
  assert.equal(duration(75), "1:15");
});

test("previews: one line, media as a label only, who wrote it in a group", () => {
  assert.equal(preview(msg({ text: "see\nyou" }), false), "see you");
  assert.equal(preview(msg({ fromMe: true, text: "ok" }), false), "You: ok");
  assert.equal(
    preview(msg({ senderName: "Paul", text: "hi" }), true),
    "Paul: hi",
  );
  assert.equal(
    preview(msg({ senderName: "Paul", text: "hi" }), false),
    "hi",
    "a private chat needs no name",
  );
  assert.equal(
    preview(msg({ media: { kind: "image" }, text: "look" }), false),
    "Photo · look",
  );
  assert.equal(
    preview(msg({ media: { kind: "voice", seconds: null }, text: "" }), false),
    "Voice message",
  );
  assert.equal(
    preview(msg({ media: { kind: "voice", seconds: 75 }, text: "" }), false),
    "Voice message · 1:15",
  );
  assert.equal(
    preview(
      msg({ media: { kind: "document", name: "devis.pdf" }, text: "" }),
      false,
    ),
    "Document · devis.pdf",
  );
  assert.equal(
    preview(msg({ media: { kind: "sticker" }, text: "" }), false),
    "Sticker",
  );
  assert.equal(
    preview(msg({ media: { kind: "other" }, text: "" }), false),
    "Message",
  );
});

test("the time since reads like the Mac's", () => {
  assert.equal(timeAgo(NOW - 10_000, NOW), "now");
  assert.equal(timeAgo(NOW - 5 * 60_000, NOW), "5m");
  assert.equal(timeAgo(NOW - 3 * 3_600_000, NOW), "3h");
  assert.equal(timeAgo(NOW - 2 * 86_400_000, NOW), "2d");
});

test("Rust's codes become words, a gateway's own message is shown as it is", () => {
  assert.equal(linkLabel({ state: "off" }), "Turned off in Settings");
  assert.equal(linkLabel({ state: "needsQr" }), "Scan the QR code in Settings");
  assert.equal(
    linkLabel({ state: "unreachable" }),
    "The gateway doesn’t answer: is it running?",
  );
  assert.equal(
    linkLabel({ state: "failed", detail: "DEVICE_ID_REQUIRED" }),
    "DEVICE_ID_REQUIRED",
  );
  assert.equal(linkColor({ state: "connected" }), "#22C55E");
  assert.equal(linkColor({ state: "needsQr" }), "#F5B83D");
  assert.equal(linkColor({ state: "unauthorized" }), "#F4505E");
  assert.equal(
    sendErrorLabel({ code: "tooFast" }),
    "A few replies a minute at most: wait a moment.",
  );
  assert.equal(
    sendErrorLabel({ code: "refused", detail: "INVALID_JID" }),
    "INVALID_JID",
  );
  assert.equal(
    webhookLine({ state: "registered" }),
    "Live: new messages arrive at once.",
  );
  assert.equal(
    webhookLine({ state: "portBusy", port: 47823 }),
    "Port 47823 is taken: pick another one. Checking every 20 s meanwhile.",
  );
  assert.equal(
    webhookLine({ state: "listening" }),
    "Checking for new messages every 20 s.",
  );
  assert.equal(
    testResultLabel({ result: "connected", who: "+15555550123" }),
    "Connected as +15555550123.",
  );
  assert.equal(
    testResultLabel({ result: "unreachable" }),
    "The gateway doesn’t answer: is it running?",
  );
  assert.equal(
    installStepLabel({ step: "downloading", megabytes: 15 }),
    "Downloading (15 MB)…",
  );
  assert.equal(installStepLabel({ step: "idle" }), "");
  assert.match(
    installFailure("badChecksum"),
    /doesn't match the file GOWA published/,
  );
  assert.match(installFailure("anything else"), /didn't go through/);
  assert.equal(installError({ step: "done", version: "9.6.0" }), null);
  assert.match(
    installError({ step: "failed", reason: "noBuild" }),
    /No GOWA build for this computer/,
  );
});

test("the Orbit bridge: no QR here, WhatsApp is linked in Orbit, and its own address", () => {
  assert.equal(DEFAULT_URLS.orbit, "http://127.0.0.1:8080");
  assert.match(linkLabel({ state: "needsQr" }, "orbit"), /vinculado no Orbit/);
  assert.equal(linkLabel({ state: "needsQr" }), "Scan the QR code in Settings");
  assert.match(
    testResultLabel({ result: "needsQr" }, "orbit"),
    /vinculado no Orbit/,
  );
  assert.equal(
    testResultLabel({ result: "connected", who: "+1" }, "orbit"),
    "Connected as +1.",
  );
});

test("the status and QR show once there is a gateway to talk to", () => {
  const base = {
    prefs: { gateway: "gowa" },
    url: "",
    installed: false,
    link: { state: "unreachable" },
  };
  assert.equal(
    showsLinkState(base),
    false,
    "before the install, 'it doesn't answer' would only confuse",
  );
  assert.equal(showsLinkState({ ...base, installed: true }), true);
  assert.equal(showsLinkState({ ...base, url: "http://127.0.0.1:3001" }), true);
  assert.equal(showsLinkState({ ...base, prefs: { gateway: "openwa" } }), true);
  assert.equal(showsLinkState({ ...base, link: { state: "needsQr" } }), true);
});

test("Enter sends, Shift+Enter is a new line, Escape goes back, a composition never sends", () => {
  assert.equal(keyAction({ key: "Enter", shiftKey: false }), "send");
  assert.equal(keyAction({ key: "Enter", shiftKey: true }), "newline");
  assert.equal(
    keyAction({ key: "Enter", shiftKey: false, isComposing: true }),
    null,
  );
  assert.equal(keyAction({ key: "Escape", shiftKey: false }), "back");
  assert.equal(keyAction({ key: "a", shiftKey: false }), null);
  assert.equal(canSend("  \n ", false), false);
  assert.equal(canSend("hi", true), false, "one reply at a time");
  assert.equal(canSend("hi", false), true);
  const many = conversation({
    messages: Array.from({ length: 20 }, (_, i) => msg({ id: `m${i}` })),
  });
  assert.deepEqual(
    lastMessages(many).map((m) => m.id),
    ["m10", "m11", "m12", "m13", "m14", "m15", "m16", "m17", "m18", "m19"],
  );
});

test("the words are translated", () => {
  setLanguage("fr");
  try {
    assert.equal(linkLabel({ state: "connected" }), lookup("Connected", "fr"));
    assert.equal(
      preview(msg({ media: { kind: "image" }, text: "" }), false),
      lookup("Photo", "fr"),
    );
    assert.ok(!webhookLine({ state: "registered" }).startsWith("Live"));
  } finally {
    setLanguage("en");
  }
});

// ── The pill (WhatsAppController.announce) ────────────────────────────────────

const host = {
  reveals: 0,
  emotes: [],
  reveal() {
    this.reveals++;
  },
  emote(name) {
    this.emotes.push(name);
  },
};
registerWhatsAppHandlers(host);

beforeEach(() => {
  State.settings = { ...DEFAULT_SETTINGS, activeIntegrations: [WHATSAPP_ID] };
  State.os = "windows";
  State.tasks = [];
  State.focusId = null;
  State.mode = "hidden";
  State.view = "overview";
  State.paused = false;
  State.loadIntegrationTasks();
  WhatsApp.view = { ...IDLE_WHATSAPP };
  host.reveals = 0;
  host.emotes = [];
});

const pill = () => State.tasks.find((t) => t.id === WHATSAPP_ID);

test("the pill is the Mac's, connected with nothing to enter", () => {
  const def = pillDefinition(WHATSAPP_ID);
  assert.equal(def.color, "#25D366");
  assert.equal(def.support, "yes");
  assert.deepEqual(def.connect, { kind: "none" });
  assert.ok(pill(), "declared, it is on the island");
});

test("a new message lights the pill with the chat's name only, and Mochi smiles once per burst", () => {
  handlePillEvent(host, { kind: "message", name: "Marie" }, 10_000);
  assert.equal(pill().state, "finished");
  assert.deepEqual(pill().steps, ["Marie"]);
  assert.equal(pill().pillBadge, "finished");
  assert.deepEqual(host.emotes, ["happy"]);
  assert.equal(host.reveals, 1);
  handlePillEvent(host, { kind: "message", name: "Paul" }, 12_000);
  assert.deepEqual(pill().steps, ["Paul"]);
  assert.deepEqual(host.emotes, ["happy"], "a burst is one reaction");
  handlePillEvent(host, { kind: "message", name: "Paul" }, 20_000);
  assert.deepEqual(host.emotes, ["happy", "happy"]);
  // Read: the badge goes.
  emit("whatsapp-pill", { kind: "read" });
  assert.equal(pill().pillBadge, null);
  // Turned off: back to idle.
  emit("whatsapp-pill", { kind: "reset" });
  assert.equal(pill().state, "idle");
  assert.deepEqual(pill().steps, []);
});

test("paused, or the pill on screen: no badge", () => {
  State.paused = true;
  handlePillEvent(host, { kind: "message", name: "Marie" }, 100_000);
  assert.equal(pill().state, "idle");
  State.paused = false;
  State.focusId = WHATSAPP_ID;
  handlePillEvent(host, { kind: "message", name: "Marie" }, 200_000);
  assert.equal(pill().state, "finished");
  assert.equal(pill().pillBadge ?? null, null);
});

test("the gateway down twice: the small red dot, gone when it answers", () => {
  emit("whatsapp", connected({ down: true }));
  assert.equal(pill().pillBadge, "error");
  emit("whatsapp", connected({ down: false }));
  assert.equal(pill().pillBadge, null);
});

test("the 60s reset timer returns finished to idle, clears finished badge, and skips non-finished tasks", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => t.mock.timers.reset());

  handlePillEvent(host, { kind: "message", name: "Marie" }, 300_000);
  assert.equal(pill().state, "finished");
  assert.deepEqual(pill().steps, ["Marie"]);
  assert.equal(pill().pillBadge, "finished");

  t.mock.timers.tick(RESET_AFTER_MS - 1);
  assert.equal(pill().state, "finished");

  t.mock.timers.tick(1);
  assert.equal(pill().state, "idle");
  assert.deepEqual(pill().steps, []);
  assert.equal(pill().stepIndex, 0);
  assert.equal(pill().pillBadge, null);

  // An error badge (gateway down) is preserved when the finished pill goes back to idle.
  handlePillEvent(host, { kind: "message", name: "Marie" }, 400_000);
  emit("whatsapp", connected({ down: true }));
  assert.equal(pill().pillBadge, "error");
  t.mock.timers.tick(RESET_AFTER_MS);
  assert.equal(pill().state, "idle");
  assert.deepEqual(pill().steps, []);
  assert.equal(pill().pillBadge, "error");

  // Non-finished tasks are left untouched when the timer fires.
  handlePillEvent(host, { kind: "message", name: "Marie" }, 500_000);
  pill().state = "working";
  t.mock.timers.tick(RESET_AFTER_MS);
  assert.equal(pill().state, "working");
  assert.deepEqual(pill().steps, ["Marie"]);
  assert.equal(pill().pillBadge, "finished");
});

test("reset cancels a pending idle reset timer", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => t.mock.timers.reset());

  handlePillEvent(host, { kind: "message", name: "Marie" }, 600_000);
  assert.equal(pill().state, "finished");

  handlePillEvent(host, { kind: "reset" });
  assert.equal(pill().state, "idle");
  assert.deepEqual(pill().steps, []);
  assert.equal(pill().pillBadge, null);

  pill().state = "finished";
  pill().steps = ["Paul"];
  pill().pillBadge = "finished";
  t.mock.timers.tick(RESET_AFTER_MS);
  assert.equal(pill().state, "finished");
  assert.deepEqual(pill().steps, ["Paul"]);
  assert.equal(pill().pillBadge, "finished");
});

// ── The card (WhatsAppCardView, WhatsAppConversationView) ─────────────────────

function card() {
  const calls = { settings: 0, keyboard: [], hold: [] };
  const built = buildWhatsAppCard({
    openSettings: () => calls.settings++,
    keyboard: (on) => calls.keyboard.push(on),
    holdOpen: (on) => calls.hold.push(on),
  });
  return { ...built, calls };
}

const key = (el, k, shiftKey = false) => {
  const event = {
    key: k,
    shiftKey,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.propagationStopped = true;
    },
  };
  for (const fn of el.listeners.get("keydown") ?? []) fn(event);
  return event;
};

test("not linked: why, and the way to Settings", () => {
  const c = card();
  WhatsApp.view = {
    ...IDLE_WHATSAPP,
    on: true,
    link: { state: "unreachable" },
  };
  c.sync();
  assert.match(
    c.el.textContent,
    /WhatsApp.*The gateway doesn’t answer: is it running\?.*Settings…/,
  );
  c.el.find(".wa-settings")[0].fire("click");
  assert.equal(c.calls.settings, 1);
});

test("linked: one row per conversation, the unread count, or nothing new", () => {
  const c = card();
  WhatsApp.view = connected();
  c.sync();
  assert.match(c.el.textContent, /No new messages/);
  WhatsApp.view = connected({
    unread: 3,
    conversations: [
      conversation({ unread: 2 }),
      conversation({
        id: "1203@g.us",
        name: "Famille",
        isGroup: true,
        unread: 1,
        messages: [
          msg({
            chat: "1203@g.us",
            senderName: "Paul",
            text: "<b>@15555550123</b> tu viens ?",
          }),
        ],
      }),
    ],
  });
  c.sync();
  const rows = c.el.find(".wa-row");
  assert.equal(rows.length, 2);
  assert.match(c.el.textContent, /3 unread/);
  assert.match(rows[0].textContent, /Marie.*Hello.*2/);
  // Text is text, never markup (the fake DOM throws on innerHTML).
  assert.match(rows[1].textContent, /Paul: <b>@15555550123<\/b> tu viens \?/);
});

test("limpa os não lidos por clique mesmo com o link desconectado", async () => {
  const c = card();
  const before = sent("whatsapp_mark_all_read").length;
  const sendCount = sent("whatsapp_send").length;
  WhatsApp.view = connected({ link: { state: "needsQr" }, unread: 2 });
  c.sync();
  assert.equal(sent("whatsapp_mark_all_read").length, before);
  c.el.find(".wa-mark-read")[0].fire("click");
  assert.equal(sent("whatsapp_mark_all_read").length, before + 1);
  assert.equal(sent("whatsapp_send").length, sendCount);
  await new Promise(setImmediate);
  assert.match(
    c.el.find(".wa-read-status")[0].textContent,
    /marcadas como lidas no Lumen/,
  );

  emit("whatsapp", { ...WhatsApp.view, unread: 0 });
  c.sync();
  assert.equal(c.el.find(".wa-mark-read").length, 0);
  assert.equal(c.el.find(".wa-unread")[0].textContent, "");
});

test("a right-click offers to ignore the chat, and only a click does it", () => {
  const c = card();
  WhatsApp.view = connected({ unread: 1, conversations: [conversation()] });
  c.sync();
  c.el.find(".wa-row")[0].fire("contextmenu");
  assert.equal(sent("whatsapp_ignore").length, 0);
  c.el.find(".wa-ignore")[0].fire("click");
  assert.deepEqual(sent("whatsapp_ignore").at(-1), {
    chat: "15555550123@s.whatsapp.net",
  });
});

test("permite tentar de novo quando a limpeza dos não lidos falha", async ({
  mock,
}) => {
  const c = card();
  const invoke = internals.invoke;
  mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "whatsapp_mark_all_read") throw new Error("falha sintética");
    return invoke(cmd, args);
  });
  WhatsApp.view = connected({ unread: 1, conversations: [conversation()] });
  c.sync();
  const button = c.el.find(".wa-mark-read")[0];
  button.fire("click");
  await new Promise(setImmediate);
  assert.match(c.el.find(".wa-read-status")[0].textContent, /Tente novamente/);
  assert.equal(button.getAttribute("aria-disabled"), "false");
  assert.equal(WhatsApp.view.unread, 1);
});

test("a conversation: its messages, a reply sent on Enter only, Escape back to the list", async () => {
  const c = card();
  WhatsApp.view = connected({
    unread: 1,
    conversations: [
      conversation({
        messages: [msg(), msg({ id: "m2", fromMe: true, text: "Salut !" })],
      }),
    ],
  });
  State.mode = "expanded";
  State.focusId = WHATSAPP_ID;
  c.sync();
  const before = sent("whatsapp_open").length;
  c.el.find(".wa-row")[0].fire("click");
  assert.deepEqual(sent("whatsapp_open").slice(before), [
    { chat: "15555550123@s.whatsapp.net" },
  ]);
  assert.deepEqual(
    c.calls.keyboard,
    [true],
    "the island takes the keyboard for the field",
  );
  const bubbles = c.el.find(".wa-bubble");
  assert.equal(bubbles.length, 2);
  assert.ok(bubbles[1].classList.contains("mine"));

  const field = c.el.find("TEXTAREA")[0];
  const sends = () => sent("whatsapp_send").length;
  const start = sends();
  // Nothing to send: nothing goes.
  field.value = "   ";
  key(field, "Enter");
  assert.equal(sends(), start);
  // Typing holds the island open; Shift+Enter is a new line, not a send.
  field.value = "On arrive";
  for (const fn of field.listeners.get("input")) fn({});
  assert.deepEqual(c.calls.hold, [true]);
  const shifted = key(field, "Enter", true);
  assert.equal(shifted.defaultPrevented, false);
  assert.equal(sends(), start);
  WhatsApp.view = { ...WhatsApp.view, link: { state: "unreachable" } };
  c.sync();
  assert.equal(c.el.find(".wa-send")[0].disabled, true);
  key(field, "Enter");
  assert.equal(sends(), start);
  assert.equal(field.value, "On arrive");
  WhatsApp.view = { ...WhatsApp.view, link: { state: "connected" } };
  c.sync();
  const enter = key(field, "Enter");
  assert.equal(enter.defaultPrevented, true);
  await Promise.resolve();
  assert.deepEqual(sent("whatsapp_send").slice(start), [
    { chat: "15555550123@s.whatsapp.net", text: "On arrive" },
  ]);

  // A send refused: the reason shows under the field, the draft stays.
  WhatsApp.view = { ...WhatsApp.view, sendError: { code: "tooLong" } };
  c.sync();
  assert.match(
    c.el.find(".wa-note")[0].textContent,
    /Too long for one message/,
  );

  // Escape: back to the list, not the island folding away.
  const esc = key(field, "Escape");
  assert.equal(esc.propagationStopped, true);
  assert.deepEqual(sent("whatsapp_close").at(-1), {
    chat: "15555550123@s.whatsapp.net",
  });
  assert.deepEqual(c.calls.keyboard, [true, false]);
  assert.equal(c.calls.hold.at(-1), false);
  assert.equal(c.el.find(".wa-row").length, 1);
  assert.equal(document.activeElement, c.el.find(".wa-row")[0]);
});

test("the conversation closes when WhatsApp is turned off or the island folds", () => {
  const c = card();
  WhatsApp.view = connected({ unread: 1, conversations: [conversation()] });
  State.mode = "expanded";
  State.focusId = WHATSAPP_ID;
  c.sync();
  c.el.find(".wa-row")[0].fire("click");
  const closes = sent("whatsapp_close").length;
  State.mode = "compact";
  State.notify();
  assert.equal(sent("whatsapp_close").length, closes + 1);
  // Opened again, then the integration turned off.
  State.mode = "expanded";
  c.sync();
  c.el.find(".wa-row")[0].fire("click");
  WhatsApp.view = { ...IDLE_WHATSAPP };
  c.sync();
  assert.equal(sent("whatsapp_close").length, closes + 2);
});

test("the draft belongs to its conversation: kept on close, cleared on a sent reply, never shown in another", async (t) => {
  const c = card();
  const ana = "15555550123@s.whatsapp.net";
  const bruno = "15555550199@s.whatsapp.net";
  WhatsApp.view = connected({
    unread: 2,
    conversations: [
      conversation({ id: ana, name: "Ana" }),
      conversation({ id: bruno, name: "Bruno" }),
    ],
  });
  State.mode = "expanded";
  State.focusId = WHATSAPP_ID;
  c.sync();
  const rows = () => c.el.find(".wa-row");
  const field = () => c.el.find("TEXTAREA")[0];
  const typeIn = (text) => {
    field().value = text;
    for (const fn of field().listeners.get("input")) fn({});
  };
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  // Escape guarda o rascunho; reabrir a mesma conversa o devolve.
  rows()[0].fire("click");
  typeIn("Rascunho da Ana");
  key(field(), "Escape");
  assert.equal(field().value, "");
  rows()[0].fire("click");
  assert.equal(field().value, "Rascunho da Ana", "fechar e reabrir mantém");
  key(field(), "Escape");

  // Outra conversa começa com o campo vazio.
  rows()[1].fire("click");
  assert.equal(field().value, "", "o rascunho da Ana não aparece no Bruno");
  typeIn("Rascunho do Bruno");
  // Troca direta (sem Escape) também guarda o rascunho de quem sai.
  rows()[0].fire("click");
  assert.equal(field().value, "Rascunho da Ana");
  rows()[1].fire("click");
  assert.equal(field().value, "Rascunho do Bruno");
  // Reabrir a conversa que já está aberta não apaga o que foi digitado.
  typeIn("Rascunho do Bruno 2");
  rows()[1].fire("click");
  assert.equal(field().value, "Rascunho do Bruno 2");
  typeIn("Rascunho do Bruno");
  key(field(), "Escape");

  // Envio com sucesso limpa o rascunho dessa conversa.
  const invoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "whatsapp_send") {
      calls.push([cmd, args]);
      return true;
    }
    return invoke(cmd, args);
  };
  t.after(() => {
    internals.invoke = invoke;
  });
  rows()[0].fire("click");
  key(field(), "Enter");
  await settle();
  assert.deepEqual(sent("whatsapp_send").at(-1), {
    chat: ana,
    text: "Rascunho da Ana",
  });
  assert.equal(field().value, "");
  key(field(), "Escape");
  rows()[0].fire("click");
  assert.equal(field().value, "", "enviado: não volta mais");
  key(field(), "Escape");
  rows()[1].fire("click");
  assert.equal(field().value, "Rascunho do Bruno", "o do Bruno segue guardado");
});

test("armar 'Confirmar: silenciar' anuncia a troca para quem usa leitor de tela", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const c = card();
  WhatsApp.view = connected({ unread: 1, conversations: [conversation()] });
  State.mode = "expanded";
  State.focusId = WHATSAPP_ID;
  c.sync();
  c.el.find(".wa-row")[0].fire("click");
  const silence = c.el.find(".wa-silence-chat")[0];
  silence.fire("click");
  assert.equal(silence.textContent, "Confirmar: silenciar");
  t.mock.timers.tick(1000);
  const liveText = (node = document.body) =>
    (node.attributes?.get?.("data-live-region") ? node.textContent : "") +
    (node.childNodes ?? []).map((n) => liveText(n)).join("");
  assert.match(
    liveText(),
    /Clique de novo para confirmar: silenciar esta conversa\./,
  );
  t.mock.timers.reset();
});

// ── Silêncio do WhatsApp (Settings, cartão e painel) ──────────────────────────

test("silenceUntil: an hour, eight hours, tomorrow at 08:00 local time, or until reactivated", () => {
  const now = new Date(2026, 11, 11, 15, 30).getTime();
  assert.equal(silenceUntil("1h", now), now + 3_600_000);
  assert.equal(silenceUntil("8h", now), now + 8 * 3_600_000);
  assert.equal(
    silenceUntil("amanha", now),
    new Date(2026, 11, 12, 8, 0).getTime(),
  );
  assert.equal(silenceUntil("sempre", now), SILENCE_FOREVER);
  // Late at night "tomorrow" is still the next morning, and across New Year it rolls the year.
  const late = new Date(2026, 11, 11, 23, 50).getTime();
  assert.equal(
    silenceUntil("amanha", late),
    new Date(2026, 11, 12, 8, 0).getTime(),
  );
  const newYearsEve = new Date(2026, 11, 31, 22, 0).getTime();
  assert.equal(
    silenceUntil("amanha", newYearsEve),
    new Date(2027, 0, 1, 8, 0).getTime(),
  );
});

test("silenceLabel: nothing once it is over, the clock today, tomorrow, a later day, or until reactivated", () => {
  const now = new Date(2026, 11, 11, 15, 30).getTime();
  assert.equal(silenceLabel(now, now), null, "ends exactly now: already over");
  assert.equal(silenceLabel(now - 1, now), null);
  assert.equal(silenceLabel(0, now), null, "0 is off");
  assert.equal(
    silenceLabel(new Date(2026, 11, 11, 16, 45).getTime(), now),
    "Silenciado até 16:45",
  );
  assert.equal(
    silenceLabel(
      new Date(2026, 11, 11, 7, 5).getTime(),
      new Date(2026, 11, 11, 6, 0).getTime(),
    ),
    "Silenciado até 07:05",
    "two digits",
  );
  assert.equal(
    silenceLabel(new Date(2026, 11, 12, 8, 0).getTime(), now),
    "Silenciado até amanhã, 08:00",
  );
  assert.equal(
    silenceLabel(new Date(2026, 11, 14, 9, 5).getTime(), now),
    "Silenciado até 14/12, 09:05",
  );
  assert.equal(
    silenceLabel(SILENCE_FOREVER, now),
    "Silenciado até você reativar",
  );
});

test("silenceLabel follows the day boundary: a silence chosen at night ends tomorrow", () => {
  const late = new Date(2026, 11, 11, 23, 50).getTime();
  assert.equal(
    silenceLabel(silenceUntil("amanha", late), late),
    "Silenciado até amanhã, 08:00",
  );
  assert.equal(
    silenceLabel(silenceUntil("1h", late), late),
    "Silenciado até amanhã, 00:50",
  );
});

test("the four silence choices read as Settings and the card show them", () => {
  assert.deepEqual(
    SILENCE_OPTIONS.map((o) => o.label),
    ["1 hora", "8 horas", "Até amanhã", "Até eu reativar"],
  );
  assert.deepEqual(
    SILENCE_OPTIONS.map((o) => o.option),
    ["1h", "8h", "amanha", "sempre"],
  );
});

// ── WhatsApp settings section (errorState & QR refresh) ──────────────────────

const { whatsappSection } = await import("../src/settings/whatsapp.ts");

function waSettingsHost() {
  return {
    toggle(on, onChange) {
      const btn = document.createElement("button");
      btn.setAttribute("role", "switch");
      btn.setAttribute("aria-checked", String(on));
      btn.addEventListener("click", () => {
        const next = btn.getAttribute("aria-checked") !== "true";
        btn.setAttribute("aria-checked", String(next));
        onChange(next);
      });
      return btn;
    },
    pillActive: () => true,
    setPill: () => {},
    maxPills: 4,
  };
}

const waView = (over = {}) => ({
  prefs: {
    enabled: true,
    gateway: "gowa",
    port: 47823,
    autoStart: false,
    muteGroups: true,
    markReadOnOpen: false,
    silencedUntil: 0,
  },
  url: "http://127.0.0.1:3000",
  hasCredential: false,
  path: "",
  installed: true,
  install: { step: "idle" },
  link: { state: "needsQr" },
  webhook: { state: "listening" },
  me: null,
  qr: null,
  recent: [],
  ignored: [],
  ...over,
});

test("whatsappSection: null ou erro em whatsapp_settings mostra errorState com Tentar de novo", async () => {
  const original = internals.invoke;
  let attempt = 0;
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "whatsapp_settings") {
      calls.push(cmd);
      attempt++;
      if (attempt === 1) return null;
      if (attempt === 2) throw new Error("ipc indisponível");
      return waView({ qr: "data:image/png;base64,AAA" });
    }
    return original(cmd, args);
  };
  try {
    const section = whatsappSection(waSettingsHost());
    await new Promise(setImmediate);
    assert.equal(calls.length, 1);
    let errCard = section.find(".hub-state-error")[0];
    assert.ok(
      errCard,
      "mostra errorState quando whatsapp_settings retorna null",
    );
    assert.match(errCard.textContent, /Não foi possível carregar o WhatsApp/);

    // Primeira tentativa rejeita -> continua em errorState.
    errCard
      .find("button")
      .find((b) => b.textContent === "Tentar de novo")
      .fire("click");
    await new Promise(setImmediate);
    assert.equal(calls.length, 2);
    errCard = section.find(".hub-state-error")[0];
    assert.ok(errCard, "mantém errorState quando whatsapp_settings rejeita");

    // Segunda tentativa retorna view válida -> limpa errorState.
    errCard
      .find("button")
      .find((b) => b.textContent === "Tentar de novo")
      .fire("click");
    await new Promise(setImmediate);
    assert.equal(calls.length, 3);
    assert.equal(section.find(".hub-state-error").length, 0);
    assert.equal(section.find("img").length, 1);
  } finally {
    internals.invoke = original;
  }
});

test("whatsappSection: needsQr sem QR mostra texto pt-BR e botão Atualizar QR", async () => {
  const original = internals.invoke;
  let calls = 0;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "whatsapp_settings") {
      calls++;
      return calls === 1
        ? waView({ qr: null })
        : waView({ qr: "data:image/png;base64,BBB" });
    }
    return original(cmd, args);
  };
  try {
    const section = whatsappSection(waSettingsHost());
    await new Promise(setImmediate);
    assert.match(section.textContent, /Gerando código QR do WhatsApp…/);
    const refreshBtn = section
      .find("button")
      .find((b) => b.textContent === "Atualizar QR");
    assert.ok(refreshBtn, "botão Atualizar QR presente quando qr está ausente");
    refreshBtn.fire("click");
    await new Promise(setImmediate);
    assert.equal(calls, 2);
    assert.equal(section.find("img").length, 1);
  } finally {
    internals.invoke = original;
  }
});

test("whatsappSection: falha em whatsapp_set_options reverte switches, exibe erro visível e não chama host.setPill", async () => {
  const original = internals.invoke;
  let shouldFail = true;
  const setPillCalls = [];
  let setOptionsCalls = 0;

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "whatsapp_settings") {
      return waView({
        prefs: {
          ...waView().prefs,
          enabled: false,
          muteGroups: true,
          markReadOnOpen: true,
        },
      });
    }
    if (cmd === "whatsapp_set_options") {
      setOptionsCalls++;
      if (shouldFail) throw new Error("bridge offline");
      return undefined;
    }
    return original(cmd, args);
  };

  try {
    const toggle = (on, onChange) => {
      const el = document.createElement("button");
      el.setAttribute("role", "switch");
      el.className = on ? "switch on" : "switch";
      el.setAttribute("aria-checked", String(on));
      el.addEventListener("click", () => {
        const next = el.getAttribute("aria-checked") !== "true";
        el.classList.toggle("on", next);
        el.setAttribute("aria-checked", String(next));
        onChange(next);
      });
      return el;
    };
    const section = whatsappSection({
      toggle,
      pillActive: () => false,
      setPill: (on) => setPillCalls.push(on),
      maxPills: 2,
    });
    await new Promise(setImmediate);

    const switches = section.querySelectorAll('[role="switch"]');
    // switches: [enableSwitch, muteSwitch, readSwitch, autoStartSwitch]
    const [enableSwitch, muteSwitch, readSwitch] = switches;
    assert.equal(enableSwitch.getAttribute("aria-checked"), "false");

    // 1) enableSwitch fails -> reverts to false, shows alert banner, does NOT call host.setPill
    enableSwitch.fire("click");
    await new Promise(setImmediate);
    assert.equal(setOptionsCalls, 1);
    assert.equal(enableSwitch.getAttribute("aria-checked"), "false");
    assert.equal(setPillCalls.length, 0, "não chama host.setPill na falha");
    assert.ok(
      section.querySelector(".user-error-banner"),
      "mostra banner de erro visível fora do bloco avançado",
    );

    // 2) Next successful enableSwitch clears banner and calls host.setPill(true)
    shouldFail = false;
    enableSwitch.fire("click");
    await new Promise(setImmediate);
    assert.equal(setOptionsCalls, 2);
    assert.equal(enableSwitch.getAttribute("aria-checked"), "true");
    assert.deepEqual(setPillCalls, [true]);
    assert.equal(
      section.querySelector(".user-error-banner"),
      null,
      "limpa banner de erro após sucesso",
    );

    // 3) muteSwitch fails -> reverts to true and shows error banner
    shouldFail = true;
    muteSwitch.fire("click");
    await new Promise(setImmediate);
    assert.equal(muteSwitch.getAttribute("aria-checked"), "true");
    assert.ok(section.querySelector(".user-error-banner"));

    // 4) readSwitch fails -> reverts to true and keeps error banner visible
    readSwitch.fire("click");
    await new Promise(setImmediate);
    assert.equal(readSwitch.getAttribute("aria-checked"), "true");
    assert.ok(section.querySelector(".user-error-banner"));
  } finally {
    internals.invoke = original;
  }
});

test("whatsappSection: rejeição antiga em cliques rápidos não sobrescreve confirmação mais recente", async () => {
  const original = internals.invoke;
  let rejectFirst;
  let callIndex = 0;

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "whatsapp_settings") {
      return waView({
        prefs: {
          ...waView().prefs,
          enabled: true,
          muteGroups: true,
          markReadOnOpen: true,
        },
      });
    }
    if (cmd === "whatsapp_set_options") {
      callIndex++;
      if (callIndex === 1) {
        return await new Promise((_, reject) => {
          rejectFirst = reject;
        });
      }
      return undefined;
    }
    return original(cmd, args);
  };

  try {
    const toggle = (on, onChange) => {
      const el = document.createElement("button");
      el.setAttribute("role", "switch");
      el.className = on ? "switch on" : "switch";
      el.setAttribute("aria-checked", String(on));
      el.addEventListener("click", () => {
        const next = el.getAttribute("aria-checked") !== "true";
        el.classList.toggle("on", next);
        el.setAttribute("aria-checked", String(next));
        onChange(next);
      });
      return el;
    };
    const section = whatsappSection({
      toggle,
      pillActive: () => true,
      setPill: () => {},
      maxPills: 2,
    });
    await new Promise(setImmediate);

    const [, muteSwitch, readSwitch] =
      section.querySelectorAll('[role="switch"]');

    // First click hangs, second click succeeds immediately
    muteSwitch.fire("click");
    readSwitch.fire("click");
    await new Promise(setImmediate);
    assert.equal(readSwitch.getAttribute("aria-checked"), "false");

    // Stale first click rejects after second click already confirmed
    rejectFirst(new Error("stale timeout"));
    await new Promise(setImmediate);
    assert.equal(
      readSwitch.getAttribute("aria-checked"),
      "false",
      "rejeição obsoleta não reverte estado mais recente",
    );
    assert.equal(
      section.querySelector(".user-error-banner"),
      null,
      "rejeição obsoleta não exibe banner de erro antigo",
    );
  } finally {
    internals.invoke = original;
  }
});
