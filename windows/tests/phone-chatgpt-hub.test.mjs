// Etapa 4 (Celular Android + Login ChatGPT): garante que a reorganização visual
// preserva contratos de status, alternância de switch, relay, serviços, permissões
// e gestão de contas ChatGPT usando FakeDOM e ponte sintética.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { tick as flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, internals, sent } from "./tauri.mjs";

installFakeDom();
const fakeProto = Object.getPrototypeOf(document.createElement("div"));
if (!fakeProto.replaceWith) {
  fakeProto.replaceWith = function (...nodes) {
    const parent = this.parentNode;
    if (!parent) return;
    const idx = parent.childNodes.indexOf(this);
    if (idx < 0) return;
    for (const n of nodes) n.parentNode = parent;
    parent.childNodes.splice(idx, 1, ...nodes);
    this.parentNode = null;
  };
}
if (!globalThis.window) {
  globalThis.window = {
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout,
    clearTimeout,
  };
}

const { phoneSection } = await import("../src/settings/phone.ts");
const { chatGptAccountSection } = await import("../src/settings/chatgpt.ts");
const { DEFAULT_SETTINGS } = await import("../src/core/state.ts");
const { h } = await import("../src/views/dom.ts");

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

function makeToggle(on, onChange) {
  let state = on;
  const btn = h("button", {
    class: on ? "switch on" : "switch",
    "aria-pressed": String(on),
  });
  btn.addEventListener("click", () => {
    state = !state;
    btn.classList.toggle("on", state);
    btn.setAttribute("aria-pressed", String(state));
    onChange(state);
  });
  return btn;
}

beforeEach(() => {
  calls.length = 0;
  answers = {};
});

test("phoneSection renders live status pill, balanced workbench and full-width services block when running", async () => {
  answers.phone_link_status = {
    enabled: true,
    running: true,
    port: 8443,
    host: "192.168.1.42",
    name: "Lumen-Desktop",
    clients: 1,
    error: null,
    relayState: "linked",
  };
  answers.phone_relay_status = {
    shown: true,
    enabled: true,
    url: "wss://relay.exemplo.workers.dev",
    hasAccess: true,
    state: "linked",
  };
  answers.phone_details_status = { enabled: true };
  answers.phone_answers_status = { enabled: true };
  answers.phone_diffs_status = { enabled: false };
  answers.phone_usage_status = { enabled: true };
  answers.phone_recap_status = { enabled: false };
  answers.phone_services_status = { services: ["integration_github"] };
  answers.phone_chat_status = { enabled: true, models: [] };

  const root = phoneSection(false, makeToggle, {
    ...DEFAULT_SETTINGS,
    chatProvider: "chatgpt",
  });
  await flush();
  await flush();

  const livePill = root.querySelector(".phone-live-pill");
  assert.ok(livePill);
  assert.equal(livePill.textContent, "Conectado");
  assert.ok(livePill.classList.contains("ok"));

  const masterSwitch = root
    .querySelector(".phone-master-switch")
    .querySelector(".switch");
  assert.ok(masterSwitch.classList.contains("on"));

  assert.ok(root.querySelector(".phone-workbench"));
  assert.ok(root.querySelector(".phone-extras-grid"));
  assert.ok(root.querySelector(".phone-relay-state"));
  const checkedChips = root
    .find(".phone-service-chip")
    .filter((chip) => chip.classList.contains("checked"));
  assert.equal(checkedChips.length, 1);
  assert.equal(checkedChips[0].textContent, "GitHub");
});

test("phoneSection toggles service chip and updates Bridge.phoneServicesSet", async () => {
  answers.phone_link_status = {
    enabled: true,
    running: true,
    port: 8443,
    host: "192.168.1.42",
    name: "Desktop",
    clients: 0,
    error: null,
    relayState: "off",
  };
  answers.phone_relay_status = {
    shown: false,
    enabled: false,
    url: "",
    hasAccess: false,
    state: "off",
  };
  answers.phone_details_status = { enabled: false };
  answers.phone_answers_status = { enabled: false };
  answers.phone_diffs_status = { enabled: false };
  answers.phone_usage_status = { enabled: false };
  answers.phone_recap_status = { enabled: false };
  answers.phone_services_status = { services: [] };
  answers.phone_chat_status = { enabled: false, models: [] };
  answers.phone_services_set = ({ services }) => ({ services });

  const root = phoneSection(true, makeToggle, { ...DEFAULT_SETTINGS });
  await flush();
  await flush();

  const waitingPill = root.querySelector(".phone-live-pill");
  assert.equal(waitingPill.textContent, "Aguardando o celular");
  assert.equal(root.querySelector(".phone-relay-state"), null);

  const firstChip = root.querySelector(".phone-service-chip");
  const checkbox = firstChip.find("input")[0];
  checkbox.checked = true;
  checkbox.fire("change");
  await flush();

  assert.equal(sent("phone_services_set").length, 1);
  assert.deepEqual(sent("phone_services_set")[0].services, [
    "integration_stripe",
  ]);
  assert.ok(firstChip.classList.contains("checked"));
});

test("chatGptAccountSection handles disconnected, active switching, activation and sign-out", async () => {
  const settings = { ...DEFAULT_SETTINGS, chatProvider: "anthropic" };
  let savedCount = 0;
  let updatedCount = 0;

  const initialStatus = {
    activeProfileId: "p-1",
    accounts: [
      {
        profileId: "p-1",
        label: "Conta Pessoal (Plus)",
        connected: true,
        planEnabled: true,
        active: true,
      },
      {
        profileId: "p-2",
        label: "Conta Secundária",
        connected: true,
        planEnabled: true,
        active: false,
      },
    ],
  };

  answers.chatgpt_status = initialStatus;
  answers.chatgpt_activate = ({ profileId }) => ({
    activeProfileId: profileId,
    accounts: initialStatus.accounts.map((a) => ({
      ...a,
      active: a.profileId === profileId,
    })),
  });
  answers.chatgpt_sign_out = { localCleared: true, remoteRevoked: true };

  const el = chatGptAccountSection(initialStatus, null, {
    settings,
    save: async () => {
      savedCount += 1;
    },
    onUpdated: () => {
      updatedCount += 1;
    },
  });

  const rows = el.find(".chatgpt-account-row");
  assert.equal(rows.length, 2);

  const useInChat = rows[0]
    .find("button")
    .find((b) => b.textContent === "Usar no chat");
  assert.ok(useInChat);
  assert.ok(useInChat.classList.contains("primary"));
  useInChat.fire("click");
  await flush();

  assert.equal(settings.chatProvider, "chatgpt");
  assert.equal(savedCount, 1);
  assert.equal(updatedCount, 1);
  const inUseBtn = el.find("button").find((b) => b.textContent === "Em uso");
  assert.ok(inUseBtn);
  assert.ok(inUseBtn.disabled);

  const activateSecondary = el
    .find("button")
    .find((b) => b.textContent === "Usar esta conta");
  assert.ok(activateSecondary);
  activateSecondary.fire("click");
  await flush();
  assert.equal(sent("chatgpt_activate").length, 1);
  assert.equal(sent("chatgpt_activate")[0].profileId, "p-2");

  const signOutBtn = el.find("button").find((b) => b.textContent === "Sair");
  signOutBtn.fire("click");
  await flush();
  assert.equal(sent("chatgpt_sign_out").length, 0, "sair pede confirmação");
  el.find("button")
    .find((b) => b.textContent === "Sair da conta")
    .fire("click");
  await flush();
  assert.equal(sent("chatgpt_sign_out").length, 1);
  assert.equal(
    el.querySelector(".notice.ok").textContent,
    "Sessão encerrada e revogada.",
  );
});

test("phoneSection places pairingCard full-width above workbench and hub.css enlarges .phone-qr by >=200%", async () => {
  const { readFileSync } = await import("node:fs");
  answers.phone_link_status = {
    enabled: true,
    running: true,
    port: 47821,
    host: "192.168.18.165",
    name: "Desktop",
    clients: 0,
    error: null,
    relayState: "off",
  };
  answers.phone_relay_status = {
    shown: true,
    enabled: true,
    url: "https://relay.exemplo",
    hasAccess: true,
    state: "waiting",
  };
  answers.phone_details_status = { enabled: true };
  answers.phone_answers_status = { enabled: true };
  answers.phone_diffs_status = { enabled: false };
  answers.phone_usage_status = { enabled: false };
  answers.phone_recap_status = { enabled: false };
  answers.phone_services_status = { services: [] };
  answers.phone_chat_status = { enabled: false, models: [] };

  const root = phoneSection(true, makeToggle, { ...DEFAULT_SETTINGS });
  await flush();
  await flush();

  const detail = root.querySelector(".phone-detail");
  assert.ok(detail);
  assert.ok(
    detail.childNodes[0].classList.contains("phone-card"),
    "pairing card sits full-width above workbench",
  );
  assert.ok(
    detail.childNodes[1].classList.contains("phone-workbench"),
    "workbench follows pairing card",
  );

  const showBtn = detail
    .find("button")
    .find((b) => b.classList.contains("primary"));
  assert.ok(showBtn);
  showBtn.fire("click");
  await flush();
  assert.equal(sent("phone_link_pairing").length, 1);

  const hubCss = readFileSync(
    new URL("../src/hub/hub.css", import.meta.url),
    "utf8",
  );
  const qrRule = hubCss.match(
    /\.hub-page\s+#settings-root\s+\.phone-qr\s*\{[^}]*width:\s*min\(100%,\s*(\d+)px\)/,
  );
  assert.ok(qrRule, "hub.css defines responsive enlarged .phone-qr width");
  assert.ok(
    Number(qrRule[1]) >= 492,
    `expected QR width >= 492px (+200% over 164px), got ${qrRule[1]}px`,
  );
});

test("chatGptAccountSection uses live getSettings after settings object is replaced", async () => {
  let liveSettings = { ...DEFAULT_SETTINGS, chatProvider: "anthropic" };
  let savedProvider = null;

  const account = {
    profileId: "p-1",
    label: "Conta Pessoal (Plus)",
    connected: true,
    planEnabled: true,
    active: true,
  };
  const initialStatus = { activeProfileId: "p-1", accounts: [account] };
  answers.chatgpt_status = initialStatus;
  answers.chatgpt_sign_out = { localCleared: true, remoteRevoked: true };

  let redrawView = () => {};
  const el = chatGptAccountSection(initialStatus, null, {
    getSettings: () => liveSettings,
    save: async () => {
      savedProvider = liveSettings.chatProvider;
    },
    registerView: (fn) => {
      redrawView = fn;
    },
  });

  // Simulate settings-changed replacing the settings object reference.
  const stale = liveSettings;
  liveSettings = { ...liveSettings, chatProvider: "anthropic" };
  redrawView();

  const useInChat = el
    .find("button")
    .find((b) => b.textContent === "Usar no chat");
  assert.ok(useInChat);
  useInChat.fire("click");
  await flush();

  assert.equal(liveSettings.chatProvider, "chatgpt");
  assert.equal(stale.chatProvider, "anthropic");
  assert.equal(savedProvider, "chatgpt");

  // Simulate another settings-changed replacement before signing out.
  liveSettings = { ...liveSettings, chatProvider: "chatgpt" };
  answers.chatgpt_status = {
    activeProfileId: null,
    accounts: [{ ...account, connected: false, active: false }],
  };
  redrawView();

  const signOutBtn = el.find("button").find((b) => b.textContent === "Sair");
  assert.ok(signOutBtn);
  signOutBtn.fire("click");
  await flush();
  assert.equal(sent("chatgpt_sign_out").length, 0, "sair pede confirmação");
  el.find("button")
    .find((b) => b.textContent === "Sair da conta")
    .fire("click");
  await flush();

  assert.equal(liveSettings.chatProvider, "anthropic");
  assert.equal(savedProvider, "anthropic");
});

test("phoneSection permissionsCard renders all five permission toggles with DOM, aria-label, hydration, toggle calls and rollback", async () => {
  const expectedToggles = [
    {
      statusCmd: "phone_answers_status",
      setCmd: "phone_answers_set_enabled",
      initialEnabled: true,
    },
    {
      statusCmd: "phone_details_status",
      setCmd: "phone_details_set_enabled",
      initialEnabled: false,
    },
    {
      statusCmd: "phone_diffs_status",
      setCmd: "phone_diffs_set_enabled",
      initialEnabled: true,
    },
    {
      statusCmd: "phone_usage_status",
      setCmd: "phone_usage_set_enabled",
      initialEnabled: false,
    },
    {
      statusCmd: "phone_recap_status",
      setCmd: "phone_recap_set_enabled",
      initialEnabled: true,
    },
  ];

  answers.phone_link_status = {
    enabled: true,
    running: true,
    port: 8443,
    host: "192.168.1.42",
    name: "Lumen-Desktop",
    clients: 0,
    error: null,
    relayState: "off",
  };
  answers.phone_relay_status = {
    shown: false,
    enabled: false,
    url: "",
    hasAccess: false,
    state: "off",
  };
  answers.phone_services_status = { services: [] };
  answers.phone_chat_status = { enabled: false, models: [] };

  for (const item of expectedToggles) {
    answers[item.statusCmd] = { enabled: item.initialEnabled };
    answers[item.setCmd] = ({ enabled }) => ({ enabled });
  }

  const root = phoneSection(true, makeToggle, { ...DEFAULT_SETTINGS });
  await flush();
  await flush();

  const workbench = root.querySelector(".phone-workbench");
  assert.ok(workbench);
  const rightCol = workbench.childNodes[1];
  const permissionsCard = rightCol.querySelector(".phone-card");
  assert.ok(permissionsCard);

  const items = permissionsCard.find(".phone-perm-item");
  assert.equal(items.length, expectedToggles.length);

  for (let i = 0; i < expectedToggles.length; i += 1) {
    const spec = expectedToggles[i];
    const item = items[i];
    const row = item.childNodes[0];
    const note = item.childNodes[1];
    assert.ok(row.classList.contains("phone-perm-row"));
    assert.ok(note.classList.contains("hint"));
    assert.equal(note.textContent, "");

    const copy = row.childNodes[0];
    const switchEl = row.childNodes[1];
    assert.ok(copy.classList.contains("phone-perm-copy"));
    const labelEl = copy.childNodes[0];
    const hintEl = copy.childNodes[1];
    assert.equal(labelEl.tagName, "LABEL");
    assert.ok(labelEl.textContent.length > 0);
    assert.ok(hintEl.classList.contains("hint"));
    assert.ok(hintEl.textContent.length > 0);

    // aria-label matches rendered <label> text
    assert.equal(switchEl.getAttribute("aria-label"), labelEl.textContent);

    // Bridge hydration applied
    assert.equal(switchEl.classList.contains("on"), spec.initialEnabled);
    assert.equal(
      switchEl.getAttribute("aria-checked"),
      String(spec.initialEnabled),
    );

    // Error rollback when enabling: switch flips on via click, then rolls back to false with String(err)
    answers[spec.setCmd] = () => Promise.reject(`boom-${i}`);
    switchEl.fire("click");
    await flush();
    assert.equal(sent(spec.setCmd).length, 1);
    assert.equal(sent(spec.setCmd)[0].enabled, true);
    assert.equal(switchEl.classList.contains("on"), false);
    assert.equal(switchEl.getAttribute("aria-checked"), "false");
    assert.equal(
      note.textContent,
      "Não foi possível alterar esta permissão do celular.",
    );

    // Subsequent toggle invokes the matching Bridge command and clears previous error note
    answers[spec.setCmd] = ({ enabled }) => ({ enabled });
    switchEl.fire("click");
    await flush();
    assert.equal(sent(spec.setCmd).length, 2);
    assert.equal(sent(spec.setCmd)[1].enabled, false);
    assert.equal(note.textContent, "");
  }
});

test("phoneSection permissionsCard preserves off state when Bridge hydration resolves to null", async () => {
  answers.phone_link_status = {
    enabled: true,
    running: true,
    port: 8443,
    host: "192.168.1.42",
    name: "Lumen-Desktop",
    clients: 0,
    error: null,
    relayState: "off",
  };
  answers.phone_relay_status = {
    shown: false,
    enabled: false,
    url: "",
    hasAccess: false,
    state: "off",
  };
  answers.phone_answers_status = null;
  answers.phone_details_status = null;
  answers.phone_diffs_status = null;
  answers.phone_usage_status = null;
  answers.phone_recap_status = null;
  answers.phone_services_status = { services: [] };
  answers.phone_chat_status = { enabled: false, models: [] };

  const root = phoneSection(true, makeToggle, { ...DEFAULT_SETTINGS });
  await flush();
  await flush();

  const workbench = root.querySelector(".phone-workbench");
  const permissionsCard = workbench.childNodes[1].querySelector(".phone-card");
  const items = permissionsCard.find(".phone-perm-item");
  assert.equal(items.length, 5);
  for (const item of items) {
    const switchEl = item.childNodes[0].childNodes[1];
    assert.equal(switchEl.classList.contains("on"), false);
    assert.equal(switchEl.getAttribute("aria-checked"), null);
  }
});
