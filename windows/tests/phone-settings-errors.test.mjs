// Settings → Android phone: rollback of toggles and checkboxes on backend errors,
// preservation of active panels on disable failures, direction-aware retry/copy,
// and clearing of stale error notes on subsequent saves.

import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";
import { flush } from "./helpers.mjs";

const plainInvoke = internals.invoke;
const nativeSetInterval = globalThis.setInterval;
const nativeClearInterval = globalThis.clearInterval;
const intervals = [];

function setupDom() {
  installFakeDom();
  globalThis.document.getElementById = () => null;
  globalThis.window.setInterval = (...args) => {
    const id = nativeSetInterval(...args);
    intervals.push(id);
    return id;
  };
  globalThis.window.clearInterval = (id) => {
    nativeClearInterval(id);
  };
  return globalThis.document;
}

let doc = setupDom();

beforeEach(() => {
  resetCalls();
  internals.invoke = plainInvoke;
  doc = setupDom();
});

afterEach(() => {
  while (intervals.length > 0) clearInterval(intervals.pop());
  internals.invoke = plainInvoke;
});

const { setLanguage, t } = await import("../src/i18n/i18n.ts");
const { DEFAULT_SETTINGS } = await import("../src/core/state.ts");
const { toggle } = await import("../src/settings/context.ts");
const { phoneSection } = await import("../src/settings/phone.ts");

function basePhoneInvoke(overrides = {}) {
  return async (cmd, args) => {
    if (cmd in overrides) return overrides[cmd](args);
    if (cmd === "phone_link_status") {
      return {
        enabled: true,
        running: true,
        port: 47821,
        host: "192.168.1.10",
        name: "Lumen-PC",
        clients: 2,
        error: null,
      };
    }
    if (cmd === "phone_relay_status") {
      return {
        enabled: false,
        url: "",
        hasAccess: false,
        state: "off",
        shown: true,
      };
    }
    if (
      cmd === "phone_answers_status" ||
      cmd === "phone_details_status" ||
      cmd === "phone_diffs_status" ||
      cmd === "phone_usage_status" ||
      cmd === "phone_recap_status"
    ) {
      return { enabled: false };
    }
    if (cmd === "phone_services_status") return { services: [] };
    if (cmd === "phone_chat_status") return { enabled: false, models: [] };
    if (cmd === "secret_present") return false;
    return plainInvoke(cmd, args);
  };
}

function findSwitchByLabel(root, label) {
  return root
    .find(".switch")
    .find((el) => el.getAttribute("aria-label") === label);
}

test("master Phone Link disable failure restores switch, preserves detail/statusPill, and retries disable", async () => {
  setLanguage("pt-BR");
  const setEnabledCalls = [];
  let failDisable = true;

  internals.invoke = basePhoneInvoke({
    phone_link_set_enabled: async (args) => {
      setEnabledCalls.push(args.enabled);
      if (failDisable) throw new Error("Socket busy");
      return {
        enabled: false,
        running: false,
        port: 0,
        host: "",
        name: "Lumen-PC",
        clients: 0,
        error: null,
      };
    },
  });

  const section = phoneSection(true, toggle, { ...DEFAULT_SETTINGS });
  doc.body.append(section);
  await flush();

  const masterSwitch = findSwitchByLabel(section, t("Phone link"));
  const statusPill = section.querySelector(".phone-live-pill");
  const detail = section.querySelector(".phone-detail");
  assert.ok(masterSwitch && statusPill && detail);
  assert.equal(masterSwitch.getAttribute("aria-checked"), "true");
  assert.equal(statusPill.textContent, "Conectado");
  assert.equal(statusPill.className, "phone-live-pill ok");
  assert.ok(detail.children.length > 0);

  // Attempt to disable — fails
  masterSwitch.fire("click");
  await flush();

  assert.deepEqual(setEnabledCalls, [false]);
  assert.equal(
    masterSwitch.getAttribute("aria-checked"),
    "true",
    "reverts master switch back to on when disable fails",
  );
  assert.equal(masterSwitch.classList.contains("on"), true);
  assert.ok(
    detail.children.length > 0,
    "preserves active detail panels when disable fails",
  );
  assert.equal(
    statusPill.textContent,
    "Conectado",
    "preserves connected status pill when disable fails",
  );
  assert.equal(statusPill.className, "phone-live-pill ok");

  const errorBanner = section.querySelector(".phone-error");
  assert.ok(errorBanner);
  assert.equal(errorBanner.hidden, false);
  assert.match(
    errorBanner.textContent,
    /Não foi possível desativar o link com o celular\./,
  );

  // Clicking retry retries disable (false), not enable (true)
  failDisable = false;
  const retryBtn = errorBanner.find("button")[0];
  assert.ok(retryBtn, "renders retry button on disable error");
  retryBtn.fire("click");
  await flush();

  assert.deepEqual(setEnabledCalls, [false, false]);
  assert.equal(masterSwitch.getAttribute("aria-checked"), "false");
  assert.equal(detail.children.length, 0);
  assert.equal(statusPill.textContent, "Desligado");
  assert.equal(errorBanner.hidden, true);
});

test("master Phone Link enable failure reverts switch to off, clears detail, and retries enable", async () => {
  setLanguage("pt-BR");
  const setEnabledCalls = [];
  let failEnable = true;

  internals.invoke = basePhoneInvoke({
    phone_link_status: async () => ({
      enabled: false,
      running: false,
      port: 0,
      host: "",
      name: "Lumen-PC",
      clients: 0,
      error: null,
    }),
    phone_link_set_enabled: async (args) => {
      setEnabledCalls.push(args.enabled);
      if (failEnable) throw new Error("Port in use");
      return {
        enabled: true,
        running: true,
        port: 47821,
        host: "192.168.1.10",
        name: "Lumen-PC",
        clients: 0,
        error: null,
      };
    },
  });

  const section = phoneSection(false, toggle, { ...DEFAULT_SETTINGS });
  doc.body.append(section);
  await flush();

  const masterSwitch = findSwitchByLabel(section, t("Phone link"));
  const statusPill = section.querySelector(".phone-live-pill");
  const detail = section.querySelector(".phone-detail");
  assert.ok(masterSwitch && statusPill && detail);
  assert.equal(masterSwitch.getAttribute("aria-checked"), "false");

  masterSwitch.fire("click");
  await flush();

  assert.deepEqual(setEnabledCalls, [true]);
  assert.equal(masterSwitch.getAttribute("aria-checked"), "false");
  assert.equal(detail.children.length, 0);
  assert.equal(statusPill.textContent, "Desligado");
  const errorBanner = section.querySelector(".phone-error");
  assert.ok(errorBanner && !errorBanner.hidden);
  assert.match(
    errorBanner.textContent,
    /Não foi possível ativar o link com o celular\./,
  );

  // Retry succeeds with enable (true)
  failEnable = false;
  const retryBtn = errorBanner.find("button")[0];
  assert.ok(retryBtn);
  retryBtn.fire("click");
  await flush();

  assert.deepEqual(setEnabledCalls, [true, true]);
  assert.equal(masterSwitch.getAttribute("aria-checked"), "true");
  assert.ok(detail.children.length > 0);
  assert.equal(statusPill.textContent, "Aguardando o celular");
  assert.equal(errorBanner.hidden, true);
});

test("relayBlock preserves active switch state on disable and Save address failures and clears stale error on success", async () => {
  setLanguage("pt-BR");
  let failRelay = true;
  const relayCalls = [];

  internals.invoke = basePhoneInvoke({
    phone_relay_status: async () => ({
      enabled: true,
      url: "wss://relay.example/ws",
      hasAccess: true,
      state: "linked",
      shown: true,
    }),
    phone_relay_set: async (args) => {
      relayCalls.push(args);
      if (failRelay) throw new Error("Relay unreachable");
      return {
        enabled: args.enabled,
        url: args.url,
        hasAccess: true,
        state: args.enabled ? "linked" : "off",
        shown: true,
      };
    },
  });

  const section = phoneSection(true, toggle, { ...DEFAULT_SETTINGS });
  doc.body.append(section);
  await flush();

  const relaySwitch = findSwitchByLabel(section, t("Away from home Wi-Fi"));
  const relayNote = section.querySelector(".phone-relay-note");
  const saveAddressBtn = section
    .find("button")
    .find((b) => b.textContent === t("Save address"));
  assert.ok(relaySwitch && relayNote && saveAddressBtn);
  assert.equal(relaySwitch.getAttribute("aria-checked"), "true");

  // 1. Disable toggle fails -> switch reverts to current.enabled (true)
  relaySwitch.fire("click");
  await flush();

  assert.equal(relayCalls.length, 1);
  assert.equal(relayCalls[0].enabled, false);
  assert.equal(
    relaySwitch.getAttribute("aria-checked"),
    "true",
    "restores relay switch to true when disable fails",
  );
  assert.match(
    relayNote.textContent,
    /Não foi possível atualizar o relay do celular\./,
  );

  // 2. Save address fails while relay is enabled -> switch stays true
  saveAddressBtn.fire("click");
  await flush();

  assert.equal(relayCalls.length, 2);
  assert.equal(relayCalls[1].enabled, true);
  assert.equal(
    relaySwitch.getAttribute("aria-checked"),
    "true",
    "keeps relay switch on when Save address fails",
  );
  assert.match(
    relayNote.textContent,
    /Não foi possível atualizar o relay do celular\./,
  );

  // 3. Subsequent save succeeds -> clears error note
  failRelay = false;
  saveAddressBtn.fire("click");
  await flush();

  assert.equal(relayNote.textContent, "");
  assert.equal(relaySwitch.getAttribute("aria-checked"), "true");
});

test("permissionToggleBlock restores prior switch state (!next) on disable and enable failures", async () => {
  setLanguage("pt-BR");
  let failAnswers = true;
  let failDetails = true;

  internals.invoke = basePhoneInvoke({
    phone_answers_status: async () => ({ enabled: true }),
    phone_details_status: async () => ({ enabled: false }),
    phone_answers_set_enabled: async (args) => {
      if (failAnswers) throw new Error("IPC error");
      return { enabled: args.enabled };
    },
    phone_details_set_enabled: async (args) => {
      if (failDetails) throw new Error("IPC error");
      return { enabled: args.enabled };
    },
  });

  const section = phoneSection(true, toggle, { ...DEFAULT_SETTINGS });
  doc.body.append(section);
  await flush();

  const answersSwitch = findSwitchByLabel(
    section,
    t("Let the phone answer Claude Code's questions"),
  );
  const detailsSwitch = findSwitchByLabel(
    section,
    t("Show session details on the phone"),
  );
  assert.ok(answersSwitch && detailsSwitch);
  assert.equal(answersSwitch.getAttribute("aria-checked"), "true");
  assert.equal(detailsSwitch.getAttribute("aria-checked"), "false");

  // Disable failure on an active permission -> reverts to true
  answersSwitch.fire("click");
  await flush();

  assert.equal(
    answersSwitch.getAttribute("aria-checked"),
    "true",
    "restores active permission switch to true when disable fails",
  );
  const answersItem = answersSwitch.parentElement.parentElement;
  const answersNote = answersItem.children.at(-1);
  assert.match(
    answersNote.textContent,
    /Não foi possível alterar esta permissão do celular\./,
  );

  // Enable failure on an inactive permission -> reverts to false
  detailsSwitch.fire("click");
  await flush();

  assert.equal(
    detailsSwitch.getAttribute("aria-checked"),
    "false",
    "restores inactive permission switch to false when enable fails",
  );
  const detailsItem = detailsSwitch.parentElement.parentElement;
  const detailsNote = detailsItem.children.at(-1);
  assert.match(
    detailsNote.textContent,
    /Não foi possível alterar esta permissão do celular\./,
  );

  // Later success clears error note and updates switch
  failAnswers = false;
  failDetails = false;
  answersSwitch.fire("click");
  detailsSwitch.fire("click");
  await flush();

  assert.equal(answersSwitch.getAttribute("aria-checked"), "false");
  assert.equal(answersNote.textContent, "");
  assert.equal(detailsSwitch.getAttribute("aria-checked"), "true");
  assert.equal(detailsNote.textContent, "");
});

test("chatBlock preserves providers and shows disable copy on disable failure, and clears body on enable failure", async () => {
  setLanguage("pt-BR");
  let failChatToggle = true;

  internals.invoke = basePhoneInvoke({
    phone_chat_status: async () => ({ enabled: true, models: [] }),
    secret_present: async (args) => args.key === "openai-api-key",
    phone_chat_set_enabled: async (args) => {
      if (failChatToggle) throw new Error("Chat backend busy");
      return { enabled: args.enabled, models: [] };
    },
  });

  const section = phoneSection(true, toggle, { ...DEFAULT_SETTINGS });
  doc.body.append(section);
  await flush();

  const chatSwitch = findSwitchByLabel(
    section,
    t("Let the phone chat with my AI providers"),
  );
  const chatBody = section.querySelector(".phone-chat-providers");
  assert.ok(chatSwitch && chatBody);
  const chatItem = chatSwitch.parentElement.parentElement;
  const chatNote = chatItem.children[1];

  assert.equal(chatSwitch.getAttribute("aria-checked"), "true");
  assert.ok(
    chatBody.querySelectorAll(".phone-chat-prov").length > 0,
    "renders providers while chat is enabled",
  );

  // 1. Disable fails -> switch reverts to true, providers stay visible, disable copy shown
  chatSwitch.fire("click");
  await flush();

  assert.equal(chatSwitch.getAttribute("aria-checked"), "true");
  assert.ok(
    chatBody.querySelectorAll(".phone-chat-prov").length > 0,
    "preserves provider list when disabling chat fails",
  );
  assert.match(
    chatNote.textContent,
    /Não foi possível desativar o chat pelo celular\./,
  );

  // 2. Disable succeeds -> clears body and error note
  failChatToggle = false;
  chatSwitch.fire("click");
  await flush();

  assert.equal(chatSwitch.getAttribute("aria-checked"), "false");
  assert.equal(chatBody.children.length, 0);
  assert.equal(chatNote.textContent, "");

  // 3. Enable fails -> switch reverts to false, body stays empty, enable copy shown
  failChatToggle = true;
  chatSwitch.fire("click");
  await flush();

  assert.equal(chatSwitch.getAttribute("aria-checked"), "false");
  assert.equal(chatBody.children.length, 0);
  assert.match(
    chatNote.textContent,
    /Não foi possível ativar o chat pelo celular\./,
  );
});

test("chatBlock reverts model checkboxes on phoneChatSetModels failure and clears stale error on later success", async () => {
  setLanguage("pt-BR");
  let failModels = true;

  internals.invoke = basePhoneInvoke({
    phone_chat_status: async () => ({ enabled: true, models: [] }),
    secret_present: async (args) => args.key === "openai-api-key",
    chat_models: async () => [{ id: "gpt-4o" }],
    phone_chat_set_models: async (args) => {
      if (failModels) throw new Error("Disk full");
      return { enabled: true, models: args.models };
    },
  });

  const section = phoneSection(true, toggle, { ...DEFAULT_SETTINGS });
  doc.body.append(section);
  await flush();

  const chatSwitch = findSwitchByLabel(
    section,
    t("Let the phone chat with my AI providers"),
  );
  const chatBody = section.querySelector(".phone-chat-providers");
  assert.ok(chatSwitch && chatBody);
  const chatItem = chatSwitch.parentElement.parentElement;
  const chatNote = chatItem.children[1];
  const emptyNote = chatBody.children.at(-1);
  assert.equal(emptyNote.hidden, false);

  const chooseBtn = chatBody
    .find("button")
    .find((b) => b.textContent === t("Choose models"));
  assert.ok(chooseBtn);
  chooseBtn.fire("click");
  await flush();

  const modelBox = chatBody
    .querySelector(".phone-model-check")
    ?.find("input")[0];
  assert.ok(modelBox);
  assert.equal(modelBox.checked, false);

  // 1. Checking model fails -> box reverts to false, emptyNote stays visible, error shown
  modelBox.checked = true;
  modelBox.fire("change");
  await flush();

  assert.equal(
    modelBox.checked,
    false,
    "reverts checkbox to false when phoneChatSetModels rejects",
  );
  assert.equal(
    emptyNote.hidden,
    false,
    "keeps emptyNote visible when allowed list is still empty",
  );
  assert.match(
    chatNote.textContent,
    /Não foi possível salvar os modelos liberados para o celular\./,
  );

  // 2. Subsequent check succeeds -> clears stale error, checks box, hides emptyNote
  failModels = false;
  modelBox.checked = true;
  modelBox.fire("change");
  await flush();

  assert.equal(modelBox.checked, true);
  assert.equal(emptyNote.hidden, true);
  assert.equal(
    chatNote.textContent,
    "",
    "clears stale error note on subsequent successful model save",
  );

  // 3. Unchecking model fails -> box reverts to true, emptyNote stays hidden
  failModels = true;
  modelBox.checked = false;
  modelBox.fire("change");
  await flush();

  assert.equal(
    modelBox.checked,
    true,
    "reverts checkbox to true when unchecking fails",
  );
  assert.equal(emptyNote.hidden, true);
  assert.match(
    chatNote.textContent,
    /Não foi possível salvar os modelos liberados para o celular\./,
  );
});
