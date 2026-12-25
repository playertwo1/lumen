// Regression tests for Windows UI fixes:
// - WhatsApp pessoal & "Mensagem para você mesmo": visible errors outside display:none and toggle revert
// - Custom local server: localSetKey uses callOrThrow, preserves key input on error, does not connect
// - AI subscriptions: subscriptionSignIn error caught and displayed
// - Settings -> Agents: pipe-error IPC listener is unlistened when switching/leaving tabs
// - Hub -> Clima: weatherOff and weatherUnit surface errors without false "Clima desligado."

import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush, makeCtxFor } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, internals, resetCalls } from "./tauri.mjs";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT", languages: ["pt-BR"] },
});

const { root: makeRoot } = installFakeDom();
document.getElementById = () => null;
document.documentElement = { dir: "ltr", lang: "pt-BR", dataset: {} };
document.visibilityState = "hidden";
document.addEventListener = () => {};
document.removeEventListener = () => {};
window.addEventListener = () => {};

const unregistered = [];
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener(event, id) {
    unregistered.push([event, id]);
  },
};

const { setLanguage } = await import("../src/i18n/i18n.ts");
const { renderNotch } = await import("../src/settings/main.ts");
const { whatsappPessoalSection } = await import(
  "../src/settings/whatsapp-pessoal.ts"
);
const { chatProprioSection } = await import("../src/settings/chat-proprio.ts");
const { climaPage } = await import("../src/hub/pages/clima.ts");

const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(makeRoot);

function makeToggle(on, onChange) {
  let state = on;
  const btn = document.createElement("button");
  btn.className = `switch${state ? " on" : ""}`;
  btn.setAttribute("aria-checked", String(state));
  btn.addEventListener("click", () => {
    state = !state;
    btn.classList.toggle("on", state);
    btn.setAttribute("aria-checked", String(state));
    onChange(state);
  });
  return btn;
}

function hasHiddenAncestor(el) {
  let cur = el;
  while (cur) {
    if (cur.style?.display === "none") return true;
    cur = cur.parentNode;
  }
  return false;
}

beforeEach(() => {
  setLanguage("pt-BR");
  resetCalls();
  unregistered.length = 0;
  internals.invoke = originalInvoke;
});

afterEach(() => {
  internals.invoke = originalInvoke;
});

test("whatsappPessoalSection mostra erro fora de container display:none e reverte switch se falhar", async () => {
  internals.invoke = async (cmd) => {
    if (cmd === "plugin:event|listen") return 1;
    if (cmd === "pessoal_settings") {
      return {
        prefs: {
          enabled: false,
          autoStart: false,
          bridgePath: "",
          port: 18081,
          approvalPort: 18082,
        },
        bridgeDir: "C:/tmp/wa",
        bridgeRunning: false,
        link: { state: "off" },
        me: null,
        chats: [],
        store: "ok",
        storedMessages: 0,
        storedChats: 0,
        audioQueued: 0,
      };
    }
    if (cmd === "chat_proprio_settings") {
      return { enabled: false, hasPin: false, locked: false, problem: null };
    }
    if (cmd === "pessoal_save") {
      throw new Error("porta em uso");
    }
    return null;
  };

  const section = whatsappPessoalSection({ toggle: makeToggle });
  await flush();

  const enableSwitch = section.find(".switch")[0];
  assert.ok(enableSwitch);
  enableSwitch.fire("click");
  await flush();

  assert.equal(
    enableSwitch.classList.contains("on"),
    false,
    "switch deve reverter para desligado quando ativação falha",
  );
  assert.equal(enableSwitch.getAttribute("aria-checked"), "false");

  const errBanner = section
    .find(".notice")
    .find((el) => el.classList.contains("err") && el.textContent.trim() !== "");
  assert.ok(errBanner, "banner de erro deve ser renderizado");
  assert.match(errBanner.textContent, /porta em uso/);
  assert.equal(
    hasHiddenAncestor(errBanner),
    false,
    "banner de erro não pode estar dentro de container display:none",
  );
});

test("chatProprioSection mostra erro fora de container display:none e reverte switch se falhar", async () => {
  internals.invoke = async (cmd) => {
    if (cmd === "chat_proprio_settings") {
      return { enabled: false, hasPin: false, locked: false, problem: null };
    }
    if (cmd === "chat_proprio_set_enabled") {
      throw new Error("sem numero vinculado");
    }
    return null;
  };

  const section = chatProprioSection({ toggle: makeToggle });
  await flush();

  const enableSwitch = section.find(".switch")[0];
  assert.ok(enableSwitch);
  enableSwitch.fire("click");
  await flush();

  assert.equal(
    enableSwitch.classList.contains("on"),
    false,
    "switch deve reverter para desligado quando ativação falha",
  );
  assert.equal(enableSwitch.getAttribute("aria-checked"), "false");

  const errBanner = section
    .find(".notice")
    .find((el) => el.classList.contains("err") && el.textContent.trim() !== "");
  assert.ok(errBanner, "banner de erro deve ser renderizado");
  assert.match(errBanner.textContent, /sem numero vinculado/);
  assert.equal(
    hasHiddenAncestor(errBanner),
    false,
    "banner de erro não pode estar dentro de container display:none",
  );
});

test("servidor local personalizado: localSetKey falha com erro, preserva input da chave e não chama local_connect", async () => {
  const invoked = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return 1;
    invoked.push([cmd, args]);
    if (cmd === "secret_present") return false;
    if (cmd === "claude_ready") return false;
    if (cmd === "subscription_status") return [];
    if (cmd === "chatgpt_status")
      return { accounts: [], activeProfileId: null };
    if (cmd === "local_set_key") {
      throw new Error(
        "A key is only sent over https, or to a server on this computer.",
      );
    }
    return null;
  };

  const container = makeRoot();
  await renderNotch("chat", container);
  await flush();

  const urlInput = container
    .find("input")
    .find((i) => i.getAttribute("placeholder") === "https://llm.example.com");
  assert.ok(urlInput, "campo de endereço do servidor personalizado existe");

  const customBlock = urlInput.parentNode.parentNode;
  const keyInput = customBlock
    .find("input")
    .find((i) => i.getAttribute("type") === "password");
  assert.ok(keyInput, "campo de chave do servidor personalizado existe");

  urlInput.value = "http://192.168.1.50:8080";
  keyInput.value = "segredo-sintetico";

  const connectBtn = customBlock
    .find("button")
    .find(
      (b) => b.getAttribute("data-focus-key") === "local-custom-connection",
    );
  assert.ok(connectBtn);
  connectBtn.fire("click");
  await flush();

  assert.equal(
    invoked.filter(([cmd]) => cmd === "local_set_key").length,
    1,
    "local_set_key foi chamado",
  );
  assert.equal(
    invoked.filter(([cmd]) => cmd === "local_connect").length,
    0,
    "não tenta conectar quando local_set_key falha",
  );
  assert.equal(
    keyInput.value,
    "segredo-sintetico",
    "valor digitado da chave é preservado em caso de erro",
  );
  const errBanner = customBlock.querySelector(".notice.err");
  assert.ok(errBanner, "erro de local_set_key é exibido ao usuário");
  assert.match(errBanner.textContent, /https/);
});

test("assinaturas de IA: falha em subscription_sign_in mostra erro visível", async () => {
  internals.invoke = async (cmd) => {
    if (cmd === "plugin:event|listen") return 1;
    if (cmd === "secret_present") return false;
    if (cmd === "claude_ready") return false;
    if (cmd === "chatgpt_status")
      return { accounts: [], activeProfileId: null };
    if (cmd === "subscription_status") {
      return [
        {
          provider: "openai",
          tool: "codex",
          installed: true,
          signedIn: false,
          on: false,
          signIn: "codex login",
          installUrl: "https://example.test",
          subscriptionOnly: false,
        },
      ];
    }
    if (cmd === "subscription_sign_in") {
      throw new Error("falha ao abrir terminal de login");
    }
    return null;
  };

  const container = makeRoot();
  await renderNotch("chat", container);
  await flush();

  const connectBtn = container
    .find("button")
    .find((b) => b.textContent === "Conectar");
  assert.ok(connectBtn, "botão Conectar da assinatura existe");
  connectBtn.fire("click");
  await flush();

  const errBanner = container.querySelector(".notice.err");
  assert.ok(errBanner, "erro de login da assinatura é exibido");
  assert.match(errBanner.textContent, /falha ao abrir terminal de login/);
});

test("assinaturas de IA: conta conectada não pede para entrar", async () => {
  internals.invoke = async (cmd) => {
    if (cmd === "plugin:event|listen") return 1;
    if (cmd === "chatgpt_status")
      return { accounts: [], activeProfileId: null };
    if (cmd === "subscription_status") {
      return [
        {
          provider: "openai",
          tool: "codex",
          installed: true,
          signedIn: true,
          on: true,
          signIn: "codex login",
          installUrl: "https://example.test",
          subscriptionOnly: false,
        },
      ];
    }
    return null;
  };
  const container = makeRoot();
  await renderNotch("chat", container);
  await flush();
  assert.match(container.textContent, /Conectado/);
  assert.doesNotMatch(container.textContent, /codex login/);
});

test("Ajustes -> Agentes faz unlisten de pipe-error ao trocar ou sair da aba", async () => {
  let nextId = 10;
  const listened = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") {
      const id = nextId++;
      listened.push([args?.event, id]);
      return id;
    }
    if (cmd === "plugin:event|unlisten") {
      unregistered.push([args?.event, args?.eventId]);
      return null;
    }
    if (cmd === "hooks_status") {
      return {
        installed: false,
        planRelayInstalled: false,
        settingsPath: "",
        hookPath: "",
        hookReady: true,
      };
    }
    if (cmd === "agent_hooks_list" || cmd === "mochi_mcp_status") return [];
    return null;
  };

  const container = makeRoot();
  const cleanup = await renderNotch("agents", container);
  await flush();

  const pipeListeners = listened.filter(([ev]) => ev === "pipe-error");
  assert.equal(pipeListeners.length, 1);

  // Switching to another Notch tab triggers cleanup
  await renderNotch("general", container);
  await flush();
  assert.ok(
    unregistered.some(([ev]) => ev === "pipe-error"),
    "trocar de aba remove listener pipe-error",
  );

  // Visiting agents again and leaving via cleanup callback also removes listener
  unregistered.length = 0;
  const cleanup2 = await renderNotch("agents", container);
  await flush();
  cleanup2();
  assert.ok(
    unregistered.some(([ev]) => ev === "pipe-error"),
    "sair da aba via cleanup remove listener pipe-error",
  );
  // Old cleanup is a safe no-op
  cleanup();
});

test("Hub -> Clima exibe erro quando weatherOff ou weatherUnit falha sem mostrar Clima desligado", async () => {
  const city = { name: "Curitiba", region: "PR", lat: -25.4, lon: -49.2 };
  internals.invoke = async (cmd) => {
    if (cmd === "clima_estado") return { city, unit: "c" };
    if (cmd === "clima_ler") return null;
    if (cmd === "clima_unidade") throw "falha ao trocar unidade";
    if (cmd === "clima_desligar") throw "falha ao desligar clima";
    return null;
  };

  const page = makeRoot();
  await climaPage(page, makeCtx());
  await flush();

  const fBtn = page.find("button").find((b) => b.textContent === "°F");
  assert.ok(fBtn);
  fBtn.fire("click");
  await flush();
  assert.match(page.textContent, /falha ao trocar unidade/);

  const offBtn = page.find("button").find((b) => b.textContent === "Desligar");
  assert.ok(offBtn);
  offBtn.fire("click");
  await flush();
  assert.match(page.textContent, /falha ao desligar clima/);
  assert.doesNotMatch(page.textContent, /Clima desligado\./);
  assert.ok(calls.length >= 0);
});
