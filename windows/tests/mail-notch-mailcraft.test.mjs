// O cartão de e-mail do notch com o MailCraft fechado (abrir e reiniciar minimizado) e a triagem nele.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);
installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };

const { State } = await import("../src/core/state.ts");
const { MAIL_ID } = await import("../src/core/mail.ts");
const { buildMailCard } = await import("../src/views/mail.ts");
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
const fechado = () =>
  caixa({
    running: false,
    messages: [],
    error: "Chave do MailCraft não encontrada. Inicie com `--control 7991`",
  });

function montar(rust) {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    calls.push([cmd, args]);
    return rust[cmd]?.(args);
  };
  const card = buildMailCard({ keyboard: () => {} });
  card.sync();
  const botao = (texto) =>
    card.el.find("button").find((b) => b.textContent === texto);
  return { card, botao, calls };
}

test("com o MailCraft fechado, o notch oferece abrir minimizado, sem mostrar comando nem caminho", async () => {
  State.integrations[MAIL_ID] = fechado();
  const { card, botao, calls } = montar({ mail_open_mailcraft: () => "ok" });
  assert.doesNotMatch(card.el.textContent, /--control|AppData|Chave/);
  assert.equal(card.el.find(".mail-toolbar")[0].hidden, true);
  const abrir = botao("Abrir MailCraft");
  abrir.fire("click");
  assert.ok(botao("Abrindo…"));
  botao("Abrindo…").fire("click");
  await flush();
  assert.deepEqual(
    calls.filter(([c]) => c.startsWith("mail_")),
    [["mail_open_mailcraft", { minimizado: true }]],
    "um clique só",
  );
});

test("já aberto sem o canal: explica e oferece reiniciar minimizado", async () => {
  State.integrations[MAIL_ID] = fechado();
  const { card, botao, calls } = montar({
    mail_open_mailcraft: () => {
      throw "O MailCraft está aberto sem o canal de controle. Feche o MailCraft.";
    },
    mail_restart_mailcraft: () => "ok",
  });
  botao("Abrir MailCraft").fire("click");
  await flush();
  assert.match(card.el.textContent, /sem a ligação com o Lumen/);
  botao("Reiniciar MailCraft").fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "mail_restart_mailcraft",
    { minimizado: true },
  ]);
  assert.ok(botao("Abrir MailCraft"));
});

test("a triagem agrupa no notch, abre a mensagem e não some quando a caixa é lida de novo", async () => {
  State.integrations[MAIL_ID] = caixa();
  const { card, botao } = montar({
    mail_classify: () => ({
      note: null,
      items: [
        {
          message: mensagem(7),
          category: "promocao",
          recommend: "apagar",
          reason: "Propaganda",
        },
        {
          message: mensagem(8),
          category: "conta",
          recommend: "ler",
          reason: "Boleto",
        },
      ],
    }),
    mail_detail: () => ({ text: "Corpo sintético", attachments: [] }),
  });
  botao("Triagem").fire("click");
  await flush();
  assert.deepEqual(
    card.el.find(".mail-triage-title").map((x) => x.textContent),
    ["Contas a pagar · 1", "Promoções · 1"],
  );
  assert.equal(card.el.find(".mail-triage-tag").length, 1);

  State.integrations[MAIL_ID] = caixa({ unread: 2, messages: [mensagem(2)] });
  card.sync();
  assert.equal(card.el.find(".mail-triage").length, 1);

  card.el.find(".mail-row")[0].fire("click");
  await flush();
  assert.equal(
    card.el.find(".mail-detail-subject")[0].textContent,
    "Assunto sintético 8",
  );
  botao("Voltar à lista").fire("click");
  assert.equal(card.el.find(".mail-triage").length, 0);
  assert.match(card.el.textContent, /Assunto sintético 2/);
});
