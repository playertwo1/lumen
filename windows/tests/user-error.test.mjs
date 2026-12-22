// Testes do normalizador compartilhado de erros (src/core/user-error.ts):
// - amostras reais do backend Rust (phone_link, mailcraft, personas, flow/store)
// - sanitização de segredos/tokens antes do log e dos "Detalhes técnicos"
// - registro no log diagnóstico local (console.error + Bridge.log)
// - banner acessível (role="alert", anúncio assertivo limpo, Tentar novamente, Detalhes técnicos recolhido + Copiar)
// - guarda estática impedindo regressão para String(err) ou remoção apenas do prefixo Error: na UI.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls, sent } from "./tauri.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const WINDOWS = join(here, "..");
const SRC = join(WINDOWS, "src");

function setupDom() {
  installFakeDom();
  globalThis.window.__TAURI_INTERNALS__ = internals;
  globalThis.document.getElementById = () => null;
  globalThis.document.addEventListener = () => {};
  globalThis.document.removeEventListener = () => {};
  globalThis.addEventListener ??= () => {};
  globalThis.removeEventListener ??= () => {};
  return globalThis.document;
}

let doc = setupDom();

const { ensureLiveRegions, liveBannerSlot } = await import(
  "../src/core/live-region.ts"
);
const {
  formatUserError,
  sanitizeErrorDetail,
  showUserErrorInSlot,
  userErrorBanner,
  userErrorText,
} = await import("../src/core/user-error.ts");

const wait = (ms = 65) => new Promise((resolve) => setTimeout(resolve, ms));

const origConsoleError = console.error;
let consoleErrors = [];

beforeEach(() => {
  doc = setupDom();
  resetCalls();
  consoleErrors = [];
  console.error = (...args) => {
    consoleErrors.push(args.join(" "));
  };
});

afterEach(() => {
  console.error = origConsoleError;
});

test("formatUserError normaliza amostras reais de phone_link/mod.rs:L342-L348 em pt-BR", () => {
  const certErr = formatUserError(
    "no secure storage for the certificate: Windows Credential Manager returned error 1312",
    "Não foi possível ativar o link com o celular.",
    { context: "test.phone.cert" },
  );
  assert.equal(certErr.category, "secure_storage");
  assert.equal(
    certErr.message,
    "Não foi possível ativar o link com o celular.",
  );
  assert.match(certErr.hint ?? "", /Cofre de Credenciais do Windows/i);
  assert.doesNotMatch(certErr.text, /no secure storage|1312/i);

  const tokenErr = formatUserError(
    "no secure storage for the pairing code: keyring unavailable",
    "Não foi possível gerar o código de pareamento.",
  );
  assert.equal(tokenErr.category, "secure_storage");
  assert.match(tokenErr.hint ?? "", /Cofre de Credenciais/i);
  assert.doesNotMatch(tokenErr.text, /keyring|pairing code/i);

  const bindErr = formatUserError(
    "cannot listen: Only one usage of each socket address (os error 10048)",
    "Não foi possível ativar o link com o celular.",
  );
  assert.equal(bindErr.category, "unreachable");
  assert.match(bindErr.hint ?? "", /porta está ocupada|serviço local/i);
  assert.doesNotMatch(bindErr.text, /cannot listen|10048/i);
});

test("formatUserError normaliza amostras reais de mail/mailcraft.rs:L511-L979 sem expor sockets ou caminhos", () => {
  const timeoutErr = formatUserError(
    "Tempo esgotado ao conectar ao MailCraft em 127.0.0.1:49152.",
    "Não foi possível resumir a caixa de e-mail.",
  );
  assert.equal(timeoutErr.category, "timeout");
  assert.match(timeoutErr.hint ?? "", /MailCraft não respondeu a tempo/i);
  assert.match(timeoutErr.hint ?? "", /Outlook ou o MailCraft está aberto/i);
  assert.doesNotMatch(timeoutErr.text, /127\.0\.0\.1|49152/);

  const unreachableErr = formatUserError(
    "MailCraft inacessível em 127.0.0.1:49152: connection refused (os error 10061)",
    "Não foi possível abrir o e-mail.",
  );
  assert.equal(unreachableErr.category, "unreachable");
  assert.match(
    unreachableErr.hint ?? "",
    /Outlook ou o MailCraft está aberto/i,
  );
  assert.doesNotMatch(
    unreachableErr.text,
    /127\.0\.0\.1|10061|connection refused/i,
  );

  const jsonErr = formatUserError(
    "JSON inválido do MailCraft: expected value at line 1 column 1",
    "Não foi possível concluir a triagem dos e-mails.",
  );
  assert.equal(jsonErr.category, "parse");
  assert.match(jsonErr.hint ?? "", /formato inválido/i);
  assert.doesNotMatch(jsonErr.text, /line 1 column 1/i);
});

test("formatUserError normaliza amostras reais de notes/personas.rs:L2790-L2932", () => {
  const adbExecErr = formatUserError(
    "Falha ao executar ADB (C:\\Android\\platform-tools\\adb.exe): The system cannot find the file specified.",
    "Não foi possível sincronizar personas pelo celular.",
  );
  assert.equal(adbExecErr.category, "adb");
  assert.match(adbExecErr.hint ?? "", /ADB|depuração USB/i);
  assert.doesNotMatch(adbExecErr.text, /platform-tools|adb\.exe|cannot find/i);

  const noDeviceErr = formatUserError(
    "Nenhum celular Android conectado via ADB (verifique a depuração USB).",
    "Não foi possível sincronizar personas pelo celular.",
  );
  assert.equal(noDeviceErr.category, "adb");
  assert.match(noDeviceErr.hint ?? "", /depuração USB/i);

  const yamlErr = formatUserError(
    "Falha ao interpretar persona `guia.yaml`: invalid type: sequence, expected a map",
    "Não foi possível importar as personas.",
  );
  assert.equal(yamlErr.category, "parse");
  assert.match(yamlErr.hint ?? "", /formato inválido/i);
  assert.doesNotMatch(yamlErr.text, /expected a map/i);
});

test("formatUserError normaliza amostras reais de flow/store.rs:L372-L385", () => {
  const dictErr = formatUserError(
    "Could not save dictionary: Access is denied. (os error 5)",
    "Não foi possível salvar o dicionário.",
  );
  assert.equal(dictErr.category, "permission");
  assert.match(dictErr.hint ?? "", /permissões da pasta|bloqueou o acesso/i);
  assert.doesNotMatch(dictErr.text, /Access is denied|os error 5/i);

  const snippetsErr = formatUserError(
    "Could not save snippets: No such file or directory (os error 2)",
    "Não foi possível salvar os atalhos de texto.",
  );
  assert.equal(snippetsErr.category, "permission");
  assert.match(snippetsErr.hint ?? "", /arquivo local/i);
  assert.doesNotMatch(snippetsErr.text, /os error 2|No such file/i);

  const stylesErr = formatUserError(
    "Could not save app styles: disk full",
    "Não foi possível salvar os estilos por aplicativo.",
  );
  assert.equal(stylesErr.category, "permission");
  assert.match(stylesErr.hint ?? "", /espaço suficiente em disco/i);
});

test("formatUserError usa fallback específico do domínio para erros desconhecidos e nunca vaza texto cru", () => {
  const unknown = formatUserError(
    new Error("panicked at src/foo.rs:42: unwrap on None"),
    "Não foi possível concluir esta ação agora.",
  );
  assert.equal(unknown.category, "unknown");
  assert.equal(unknown.message, "Não foi possível concluir esta ação agora.");
  assert.equal(unknown.text, "Não foi possível concluir esta ação agora.");
  assert.doesNotMatch(unknown.text, /panicked|unwrap/i);
  assert.match(unknown.detail, /panicked at src\/foo\.rs:42/);
});

test("sanitizeErrorDetail redige tokens OAuth, chaves de API, JWTs e chaves privadas", () => {
  const raw = [
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123456",
    "api_key=sk-proj-1234567890abcdef",
    "token=ya29.a0AfH6SMBx1234567890",
    "client_secret=super-secret-value",
    "relay_key=rk_live_9876543210",
    "ghp_1234567890abcdef1234567890",
    "AIzaSyD-1234567890abcdef12345",
  ].join(" ");

  const sanitized = sanitizeErrorDetail(raw);
  assert.doesNotMatch(sanitized, /eyJhbGciOiJIUzI1NiJ9/);
  assert.doesNotMatch(sanitized, /sk-proj-1234567890abcdef/);
  assert.doesNotMatch(sanitized, /ya29\.a0AfH6SMBx/);
  assert.doesNotMatch(sanitized, /super-secret-value/);
  assert.doesNotMatch(sanitized, /rk_live_9876543210/);
  assert.doesNotMatch(sanitized, /ghp_1234567890abcdef/);
  assert.doesNotMatch(sanitized, /AIzaSyD-1234567890abcdef/);
  assert.match(sanitized, /\[redigido\]|\[chave redigida\]|\[token redigido\]/);
});

test("formatUserError registra o erro sanitizado em console.error e Bridge.log", () => {
  formatUserError(
    "HTTP 401 token=ya29.secret_token_value_123456",
    "Não foi possível autenticar.",
    { context: "test.logging" },
  );

  assert.equal(consoleErrors.length, 1);
  assert.match(consoleErrors[0], /\[user-error:test\.logging\]/);
  assert.doesNotMatch(consoleErrors[0], /ya29\.secret_token_value/);

  const logCalls = sent("log_line");
  assert.equal(logCalls.length, 1);
  assert.match(logCalls[0].message, /\[user-error:test\.logging\]/);
  assert.doesNotMatch(logCalls[0].message, /ya29\.secret_token_value/);
});

test("userErrorBanner cria banner acessível com Tentar novamente e Detalhes técnicos recolhido com Copiar", async () => {
  const regions = ensureLiveRegions(doc);
  assert.ok(regions);

  let copied = "";
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (text) => {
          copied = text;
        },
      },
    },
  });

  let retries = 0;
  const banner = userErrorBanner(
    "no secure storage for the certificate: wincred error 1312 token=sk-proj-secret12345678",
    {
      fallback: "Não foi possível ativar o link com o celular.",
      onRetry: () => {
        retries += 1;
      },
      context: "test.banner",
    },
  );
  doc.body.append(banner);
  await wait();

  assert.equal(banner.getAttribute("role"), "alert");
  assert.equal(banner.getAttribute("aria-live"), "off");

  // O leitor de tela anuncia apenas a orientação calma em pt-BR, sem o detalhe técnico cru.
  assert.match(
    regions.assertive.textContent,
    /Não foi possível ativar o link com o celular\./,
  );
  assert.match(
    regions.assertive.textContent,
    /Cofre de Credenciais do Windows/,
  );
  assert.doesNotMatch(regions.assertive.textContent, /wincred|1312|sk-proj/);

  // Botão Tentar novamente
  const retryBtn = banner.querySelector(".user-error-retry");
  assert.ok(retryBtn);
  assert.equal(retryBtn.textContent, "Tentar novamente");
  retryBtn.fire("click");
  assert.equal(retries, 1);

  // Detalhes técnicos começa recolhido por padrão e usa .hit-target (WCAG 2.2 SC 2.5.8)
  const toggleBtn = banner.querySelector(".user-error-toggle");
  const detailsPanel = banner.querySelector(".user-error-details");
  assert.ok(toggleBtn && detailsPanel);
  assert.ok(
    toggleBtn.classList.contains("hit-target"),
    ".user-error-toggle deve incluir .hit-target",
  );
  assert.equal(toggleBtn.getAttribute("aria-expanded"), "false");
  assert.equal(detailsPanel.hidden, true);
  assert.equal(
    toggleBtn.getAttribute("aria-controls"),
    detailsPanel.getAttribute("id"),
  );

  // Expandir revela o detalhe sanitizado e o botão Copiar
  toggleBtn.fire("click");
  assert.equal(toggleBtn.getAttribute("aria-expanded"), "true");
  assert.equal(detailsPanel.hidden, false);
  const code = detailsPanel.querySelector(".user-error-code");
  assert.ok(code);
  assert.match(code.textContent, /wincred error 1312/);
  assert.doesNotMatch(code.textContent, /sk-proj-secret12345678/);

  const copyBtn = detailsPanel.querySelector(".user-error-copy-btn");
  assert.ok(copyBtn);
  assert.ok(
    copyBtn.classList.contains("hit-target"),
    ".user-error-copy-btn deve incluir .hit-target",
  );
  copyBtn.fire("click");
  assert.equal(copied, code.textContent);
  assert.equal(copyBtn.textContent, "Copiado");
});

test("showUserErrorInSlot suporta modo completo e modo compacto (sem Detalhes técnicos)", () => {
  const slot = liveBannerSlot({
    class: "notice err",
    politeness: "assertive",
    hideWhenEmpty: true,
  });
  doc.body.append(slot.el);

  showUserErrorInSlot(slot, "cannot listen: os error 10048", {
    fallback: "Não foi possível ativar o link com o celular.",
    class: "notice err",
  });
  assert.equal(slot.el.hidden, false);
  assert.ok(slot.el.querySelector(".user-error-toggle"));

  showUserErrorInSlot(slot, "cannot listen: os error 10048", {
    fallback: "Não foi possível ativar o link com o celular.",
    class: "notice err",
    compact: true,
  });
  assert.equal(slot.el.querySelector(".user-error-toggle"), null);
  assert.match(slot.el.textContent, /porta está ocupada|serviço local/i);
});

test("userErrorText retorna string compacta em pt-BR", () => {
  const text = userErrorText(
    "Tempo esgotado ao conectar ao MailCraft em 127.0.0.1:49152.",
    "Não foi possível abrir o e-mail.",
  );
  assert.match(text, /Não foi possível abrir o e-mail\./);
  assert.match(text, /MailCraft não respondeu a tempo/);
  assert.doesNotMatch(text, /127\.0\.0\.1/);
});

function walkTs(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTs(full));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

test("guarda estática: nenhum módulo de UI em windows/src/ renderiza String(err) bruto ou remove apenas Error:", () => {
  const uiDirs = ["hub", "settings", "painel", "island", "views"];
  const violations = [];
  const forbidden = [
    /\bString\s*\(\s*(?:err|error)\b/,
    /\.replace\(\s*\/\^Error:/,
    /instanceof\s+Error\s*\?\s*(?:err|error)\.message/,
  ];

  for (const sub of uiDirs) {
    for (const file of walkTs(join(SRC, sub))) {
      const rel = relative(WINDOWS, file).replace(/\\/g, "/");
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, idx) => {
        // Permite apenas linhas de diagnóstico explícito em log local.
        if (/\b(?:Bridge\.log|console\.(?:error|warn|log))\s*\(/.test(line)) {
          return;
        }
        for (const rx of forbidden) {
          if (rx.test(line)) {
            violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
            break;
          }
        }
      });
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Encontrados erros brutos na UI fora de src/core/user-error.ts:\n${violations.join("\n")}`,
  );
});
