// Tests for inline secret-save error recovery (secretFieldRow) and Claude Code
// relay re-check recovery (claudeSection) in windows/src/settings/main.ts.

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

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

const { root } = installFakeDom();
document.getElementById = () => null;
document.documentElement = { dataset: {}, lang: "pt-BR" };
document.visibilityState = "hidden";
document.addEventListener = () => {};
window.addEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { claudeSection } = await import("../src/settings/page-agents.ts");
const { secretFieldRow } = await import("../src/settings/page-integrations.ts");
const originalInvoke = internals.invoke;

beforeEach(() => {
  resetCalls();
  internals.invoke = originalInvoke;
});

test("secretFieldRow: mantém valor digitado, exibe alertBanner e recupera ao clicar em Tentar de novo", async () => {
  const calls = [];
  let attempt = 0;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "secret_set") {
      calls.push(args);
      attempt++;
      if (attempt === 1) throw new Error("acesso negado");
      return undefined;
    }
    return originalInvoke(cmd, args);
  };

  const present = {};
  const row = secretFieldRow(
    {
      key: "orbit-ponte-orbit-key",
      label: "Chave do Orbit",
      placeholder: "orbd_…",
      secret: true,
    },
    present,
    "Salvar",
  );
  root().append(row);

  const input = row.find("input")[0];
  const saveBtn = row.find("button").find((b) => b.textContent === "Salvar");
  input.value = "orbd_sintetico_123";
  saveBtn.fire("click");
  await flush();

  assert.equal(calls.length, 1);
  assert.equal(
    input.value,
    "orbd_sintetico_123",
    "valor digitado permanece no campo quando salvar falha",
  );
  const banner = row.find(".notice")[0];
  assert.ok(banner, "alertBanner exibido na falha");
  assert.equal(banner.getAttribute("role"), "alert");
  assert.match(
    banner.textContent,
    /Não foi possível salvar no cofre do sistema/,
  );
  assert.match(banner.textContent, /acesso negado/);

  const retryBtn = banner
    .find("button")
    .find((b) => b.textContent === "Tentar de novo");
  assert.ok(retryBtn, "botão Tentar de novo presente no banner");
  retryBtn.fire("click");
  await flush();

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], {
    key: "orbit-ponte-orbit-key",
    value: "orbd_sintetico_123",
  });
  assert.equal(present["orbit-ponte-orbit-key"], true);
  assert.equal(input.value, "", "campo é limpo após salvar com sucesso");
  assert.equal(
    row.querySelectorAll('[role="alert"]').length,
    0,
    "banner de erro é limpo",
  );
  assert.ok(
    row.querySelector('[role="status"]')?.classList.contains("ok"),
    "confirmação de salvamento é exibida",
  );
});

test("secretFieldRow: salvar vazio remove segredo e limpa erro anterior", async () => {
  const calls = [];
  let failOnce = true;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "secret_set") {
      calls.push(args);
      if (failOnce) {
        failOnce = false;
        throw new Error("cofre ocupado");
      }
      return undefined;
    }
    return originalInvoke(cmd, args);
  };

  const present = { "github-token": true };
  const row = secretFieldRow(
    {
      key: "github-token",
      label: "Token",
      placeholder: "ghp_…",
      secret: true,
    },
    present,
    "Salvar",
  );
  root().append(row);

  const input = row.find("input")[0];
  const saveBtn = row.find("button").find((b) => b.textContent === "Salvar");
  input.value = "tok_1";
  saveBtn.fire("click");
  await flush();
  assert.equal(row.find(".notice").length, 1);

  input.value = "";
  saveBtn.fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), { key: "github-token", value: "" });
  assert.equal(present["github-token"], false);
  assert.equal(row.querySelectorAll('[role="alert"]').length, 0);
  assert.ok(row.querySelector('[role="status"]')?.classList.contains("ok"));
});

test("claudeSection: sem texto Coucou ou cargo build e oferece Verificar novamente", async () => {
  const calls = [];
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "hooks_status") {
      calls.push(cmd);
      return {
        installed: false,
        settingsPath: "~/.claude/settings.json",
        hookPath: "C:\\Lumen\\coucou-hook.exe",
        hookReady: true,
        relayError: null,
      };
    }
    return originalInvoke(cmd);
  };

  const section = claudeSection({
    installed: false,
    settingsPath: "~/.claude/settings.json",
    hookPath: "C:\\Lumen\\coucou-hook.exe",
    hookReady: false,
    relayError: "pipe ocupado",
  });
  root().append(section);

  assert.doesNotMatch(section.textContent, /\bCoucou\b/);
  assert.doesNotMatch(section.textContent, /cargo build/);
  assert.match(
    section.textContent,
    /O relay de hooks ainda não está pronto\. Reinicie o Lumen e clique em Verificar novamente\./,
  );
  assert.match(
    section.textContent,
    /O relay de hooks não conseguiu iniciar \(pipe ocupado\)\. Os hooks não chegam ao Lumen\./,
  );

  const recheckBtn = section
    .find("button")
    .find((b) => b.textContent === "Verificar novamente");
  assert.ok(recheckBtn, "botão Verificar novamente presente");
  recheckBtn.fire("click");
  await flush();

  assert.deepEqual(calls, ["hooks_status"]);
  assert.equal(
    section.find("button").find((b) => b.textContent === "Verificar novamente"),
    undefined,
    "botão Verificar novamente some quando o relay fica pronto sem erros",
  );
});
