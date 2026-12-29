// O aviso de e-mail novo do Gmail no cartão de e-mail: a mensagem nova aparece na lista mesmo
// com o MailCraft fechado (acima do aviso de "fechado"), não se repete quando já está na lista,
// e o evento do aviso não apaga os dados do cartão.

globalThis.__LUMEN_WINDOWS__ = true;

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

async function flush() {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
}

beforeEach(resetCalls);
installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };

const { State } = await import("../src/core/state.ts");
const { MAIL_ID } = await import("../src/core/mail.ts");
const { buildMailCard } = await import("../src/views/mail.ts");
const { handleIntegrationUpdate } = await import(
  "../src/island/integrations.ts"
);
const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");

const mensagem = (n, extra = {}) => ({
  entryId: `e${n}`,
  storeId: "mailcraft",
  account: "conta@exemplo.test",
  senderName: `Remetente ${n}`,
  address: `r${n}@exemplo.test`,
  subject: `Assunto sintético ${n}`,
  date: 1_700_000_000_000,
  unread: true,
  flagged: false,
  local: "",
  ...extra,
});

const novaGmail = (extra = {}) => ({
  entryId: "gm:0123456789abcdef:18c2a",
  storeId: "nativo",
  account: "eu@example.com",
  senderName: "Ana Sintética",
  address: "ana@example.com",
  subject: "Assunto do Gmail sintético",
  date: Date.now(),
  unread: true,
  flagged: false,
  local: "",
  ...extra,
});

const caixa = (extra = {}) => ({
  data: {
    running: true,
    windows: true,
    backend: "mailcraft",
    mode: "control",
    unread: 1,
    messages: [mensagem(1)],
    shown: 12,
    maxShown: 60,
    error: null,
    ...extra,
  },
});

function cartao() {
  const card = buildMailCard({ keyboard() {} });
  card.sync();
  return card;
}

test("com o MailCraft fechado, a nova do Gmail aparece e o aviso de fechado continua", () => {
  State.integrations[MAIL_ID] = caixa({
    running: false,
    messages: [],
    novas: [novaGmail()],
    error: null,
  });
  const card = cartao();
  const linhas = card.el.find(".mail-row");
  assert.equal(linhas.length, 1);
  assert.match(linhas[0].textContent, /Assunto do Gmail sintético/);
  assert.match(card.el.textContent, /O MailCraft está fechado/);
  assert.equal(card.el.find(".mail-connect").length, 1);
});

test("uma nova que já está na lista não aparece de novo", () => {
  const nova = novaGmail();
  State.integrations[MAIL_ID] = caixa({
    running: true,
    backend: "nativo",
    messages: [nova],
    novas: [nova],
  });
  assert.equal(cartao().el.find(".mail-row").length, 1);

  // Mesmo remetente e assunto com outro id: também é a mesma mensagem.
  State.integrations[MAIL_ID] = caixa({
    running: true,
    backend: "nativo",
    messages: [novaGmail({ entryId: "gm:0123456789abcdef:outro" })],
    novas: [nova],
  });
  assert.equal(cartao().el.find(".mail-row").length, 1);
});

test("a nova do Gmail fica na frente da lista normal", () => {
  State.integrations[MAIL_ID] = caixa({
    running: true,
    backend: "nativo",
    messages: [mensagem(1)],
    novas: [novaGmail()],
  });
  const linhas = cartao().el.find(".mail-row");
  assert.equal(linhas.length, 2);
  assert.match(linhas[0].textContent, /Assunto do Gmail sintético/);
});

test("o evento do aviso chega à ilha e mantém os dados do cartão", async () => {
  const pode = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_pode_avisar")
      return { allowed: true, resumeNotice: false };
    if (cmd === "proativo_registrar") return null;
    if (cmd === "quiet_state") return { locked: false, busy: null };
    if (cmd === "agent_hooks_status") return {};
    if (cmd === "key_ready") return false;
    return pode(cmd, args);
  };
  State.paused = false;
  State.mode = "hidden";
  State.focusId = null;
  State.tasks = [
    {
      id: MAIL_ID,
      name: "E-mail",
      state: "idle",
      steps: [],
      stepIndex: 0,
      pillBadge: null,
      isIntegration: true,
    },
  ];
  const island = { reveal() {} };
  handleIntegrationUpdate(island, {
    id: MAIL_ID,
    data: {
      running: false,
      windows: true,
      backend: "mailcraft",
      mode: "control",
      unread: 1,
      messages: [],
      novas: [novaGmail()],
      shown: 12,
      maxShown: 60,
      error: null,
    },
    error: null,
    event: { success: true, label: "Ana Sintética", detail: "Assunto" },
  });
  await flush();
  internals.invoke = pode;

  const estado = State.integrations[MAIL_ID];
  assert.equal(estado.loaded, true);
  assert.equal(estado.data.backend, "mailcraft");
  assert.equal(estado.data.novas.length, 1);
  assert.equal(estado.data.running, false);
});
