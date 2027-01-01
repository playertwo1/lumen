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

function montar(rust = {}) {
  const calls = [];
  const keyboardCalls = [];
  internals.invoke = async (cmd, args) => {
    calls.push([cmd, args]);
    return rust[cmd]?.(args);
  };
  const card = buildMailCard({
    keyboard: (on) => {
      keyboardCalls.push(on);
    },
  });
  card.sync();
  const botao = (texto) =>
    card.el.find("button").find((b) => b.textContent === texto);
  return { card, botao, calls, keyboardCalls };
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

function focarMail() {
  State.mode = "expanded";
  State.view = "overview";
  State.tasks = [
    { id: MAIL_ID, title: "Mail", subtitle: "", color: "#000" },
    { id: "calendar", title: "Calendário", subtitle: "", color: "#000" },
  ];
  State.focusId = MAIL_ID;
}

test("sair do cartão ou recolher a ilha fecha overlay de rascunho e solta o teclado sem focar cartão oculto", () => {
  focarMail();
  State.integrations[MAIL_ID] = caixa({ backend: "nativo" });
  const { card, botao, keyboardCalls } = montar();

  botao("Rascunho").fire("click");
  assert.equal(card.el.find(".mail-draft-box").length, 1);
  assert.deepEqual(keyboardCalls, [true]);

  const outsideFocus = document.createElement("button");
  document.body.append(outsideFocus);
  outsideFocus.focus();

  // Trocar para outro cartão dentro de overview fecha o overlay e libera keyboard(false)
  State.focusId = "calendar";
  State.notify();

  assert.equal(card.el.find(".mail-draft-box").length, 0);
  assert.deepEqual(keyboardCalls, [true, false]);
  assert.equal(
    document.activeElement,
    outsideFocus,
    "não deve roubar foco para o cartão de e-mail oculto",
  );

  // Voltar ao cartão, abrir rascunho e recolher a ilha também limpa overlay e teclado
  State.focusId = MAIL_ID;
  card.sync();
  botao("Rascunho").fire("click");
  assert.equal(card.el.find(".mail-draft-box").length, 1);
  assert.deepEqual(keyboardCalls, [true, false, true]);

  State.mode = "compact";
  State.notify();
  assert.equal(card.el.find(".mail-draft-box").length, 0);
  assert.deepEqual(keyboardCalls, [true, false, true, false]);
});

test("pressionar Escape no rascunho fecha o overlay e libera o teclado", () => {
  focarMail();
  State.integrations[MAIL_ID] = caixa({ backend: "nativo" });
  const { card, botao, keyboardCalls } = montar();

  botao("Rascunho").fire("click");
  const draftBox = card.el.find(".mail-draft-box")[0];
  assert.ok(draftBox);
  assert.deepEqual(keyboardCalls, [true]);

  let prevented = false;
  let stopped = false;
  draftBox.fire("keydown", {
    key: "Escape",
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {
      stopped = true;
    },
  });

  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(card.el.find(".mail-draft-box").length, 0);
  assert.deepEqual(keyboardCalls, [true, false]);
});

test("fechar o rascunho com Esc guarda o texto digitado e reabrir o devolve", () => {
  focarMail();
  State.integrations[MAIL_ID] = caixa({ backend: "nativo" });
  const { card, botao } = montar();

  botao("Rascunho").fire("click");
  const draftBox = card.el.find(".mail-draft-box")[0];
  const [toInput] = draftBox.find("input");
  const [bodyInput] = draftBox.find("textarea");
  toInput.value = "ana@exemplo.com";
  toInput.fire("input");
  bodyInput.value = "Segue a ata.";
  bodyInput.fire("input");

  draftBox.fire("keydown", {
    key: "Escape",
    preventDefault: () => {},
    stopPropagation: () => {},
  });
  assert.equal(card.el.find(".mail-draft-box").length, 0);

  botao("Rascunho").fire("click");
  const reaberto = card.el.find(".mail-draft-box")[0];
  const [toDeNovo, subjDeNovo] = reaberto.find("input");
  const [bodyDeNovo] = reaberto.find("textarea");
  assert.equal(toDeNovo.value, "ana@exemplo.com");
  assert.equal(subjDeNovo.value, "");
  assert.equal(bodyDeNovo.value, "Segue a ata.");
});

test("rascunho valida campos vazios, marca aria-invalid, limpa ao digitar e foca o primeiro faltante", async () => {
  focarMail();
  State.integrations[MAIL_ID] = caixa({ backend: "nativo" });
  const { card, botao, calls } = montar({
    mail_prepare_draft: () => ({
      composeId: 1,
      openedWindow: false,
      note: "Salvo.",
    }),
  });

  botao("Rascunho").fire("click");
  const draftBox = card.el.find(".mail-draft-box")[0];
  const [toInput, subjInput] = draftBox.find("input");
  const [bodyInput] = draftBox.find("textarea");

  // Tudo vazio: marca os três e foca "Para"
  botao("Salvar rascunho (sem enviar)").fire("click");
  await flush();
  assert.equal(
    calls.filter(([c]) => c === "mail_prepare_draft").length,
    0,
    "não chama prepareDraft com campos vazios",
  );
  assert.equal(toInput.getAttribute("aria-invalid"), "true");
  assert.equal(subjInput.getAttribute("aria-invalid"), "true");
  assert.equal(bodyInput.getAttribute("aria-invalid"), "true");
  assert.equal(document.activeElement, toInput);
  assert.match(
    draftBox.find(".mail-draft-note")[0].textContent,
    /Preencha o destinatário, o assunto, a mensagem antes de salvar o rascunho\./,
  );

  // Digitar no campo limpa aria-invalid
  toInput.value = "ana@exemplo.com";
  toInput.fire("input");
  assert.equal(toInput.getAttribute("aria-invalid"), null);

  // Preencher corpo e deixar só assunto vazio: foca "Assunto"
  bodyInput.value = "Segue a ata da reunião de hoje.";
  bodyInput.fire("input");
  botao("Salvar rascunho (sem enviar)").fire("click");
  await flush();
  assert.equal(subjInput.getAttribute("aria-invalid"), "true");
  assert.equal(toInput.getAttribute("aria-invalid"), null);
  assert.equal(bodyInput.getAttribute("aria-invalid"), null);
  assert.equal(document.activeElement, subjInput);
  assert.equal(
    draftBox.find(".mail-draft-note")[0].textContent,
    "Preencha o assunto antes de salvar o rascunho.",
  );
});

test("rascunho mantém valores em erro, limpa campos e troca ações por Fechar ao salvar", async () => {
  focarMail();
  State.integrations[MAIL_ID] = caixa({ backend: "nativo" });
  let shouldFail = true;
  const { card, botao, calls, keyboardCalls } = montar({
    mail_prepare_draft: () => {
      if (shouldFail) throw new Error("Falha temporária");
      return {
        composeId: 12,
        openedWindow: false,
        note: "Rascunho salvo para revisão. Nada foi enviado.",
      };
    },
  });

  botao("Rascunho").fire("click");
  const draftBox = card.el.find(".mail-draft-box")[0];
  const [toInput, subjInput] = draftBox.find("input");
  const [bodyInput] = draftBox.find("textarea");

  toInput.value = "  ana@exemplo.com  ";
  subjInput.value = "  Ata  ";
  bodyInput.value = "Segue a ata.";

  // Primeiro tenta com erro: mantém os valores digitados para nova tentativa
  botao("Salvar rascunho (sem enviar)").fire("click");
  await flush();
  assert.equal(toInput.value, "  ana@exemplo.com  ");
  assert.equal(subjInput.value, "  Ata  ");
  assert.equal(bodyInput.value, "Segue a ata.");
  assert.equal(botao("Salvar rascunho (sem enviar)").disabled, false);
  assert.deepEqual(keyboardCalls, [true]);

  // Agora salva com sucesso: limpa campos, libera teclado, mostra nota e botão Fechar
  shouldFail = false;
  botao("Salvar rascunho (sem enviar)").fire("click");
  await flush();
  const savedCall = calls.filter(([c]) => c === "mail_prepare_draft").at(-1);
  assert.deepEqual(savedCall[1], {
    to: "ana@exemplo.com",
    subject: "Ata",
    body: "Segue a ata.",
  });
  assert.equal(toInput.value, "");
  assert.equal(subjInput.value, "");
  assert.equal(bodyInput.value, "");
  assert.deepEqual(keyboardCalls, [true, false]);
  assert.equal(
    draftBox.find(".mail-draft-note")[0].textContent,
    "Rascunho salvo para revisão. Nada foi enviado.",
  );
  assert.equal(botao("Salvar rascunho (sem enviar)"), undefined);
  assert.equal(botao("Cancelar"), undefined);

  const fecharBtn = botao("Fechar");
  assert.ok(fecharBtn);
  fecharBtn.fire("click");
  assert.equal(card.el.find(".mail-draft-box").length, 0);
  assert.deepEqual(keyboardCalls, [true, false]);
});

test("cabeçalho nativo mostra Caixa de entrada uma única vez, sem duplicar subtítulo", () => {
  State.integrations[MAIL_ID] = caixa({ backend: "nativo" });
  const nativo = montar();
  const nativoHead = nativo.card.el.find(".mail-head")[0];
  assert.equal(nativoHead.find("b")[0].textContent, "Caixa de entrada");
  assert.equal(nativoHead.find(".mail-inbox-label").length, 0);

  State.integrations[MAIL_ID] = caixa({ backend: "mailcraft" });
  const mc = montar();
  const mcHead = mc.card.el.find(".mail-head")[0];
  assert.equal(mcHead.find("b")[0].textContent, "MailCraft");
  assert.equal(mcHead.find(".mail-inbox-label").length, 1);
  assert.equal(
    mcHead.find(".mail-inbox-label")[0].textContent,
    "Caixa de entrada",
  );

  State.integrations[MAIL_ID] = caixa({ backend: "outlook" });
  const outlook = montar();
  const outlookHead = outlook.card.el.find(".mail-head")[0];
  assert.equal(outlookHead.find("b")[0].textContent, "Outlook (secundário)");
  assert.equal(outlookHead.find(".mail-inbox-label").length, 1);
  assert.equal(
    outlookHead.find(".mail-inbox-label")[0].textContent,
    "Caixa de entrada",
  );
});

test("estado ocupado de Resumir/Triagem sobrevive a syncList e não sobrescreve rascunho aberto", async () => {
  State.integrations[MAIL_ID] = caixa();
  let resolveSummary;
  const { card, botao, calls } = montar({
    mail_summarize_inbox: () =>
      new Promise((resolve) => {
        resolveSummary = resolve;
      }),
  });

  // Clica Resumir e simula um refresh da caixa enquanto a IA ainda responde
  botao("Resumir").fire("click");
  State.integrations[MAIL_ID] = caixa({
    unread: 5,
    messages: [mensagem(1), mensagem(2)],
  });
  card.sync();

  const busyBtn = botao("Resumindo…");
  assert.ok(busyBtn, "rótulo ocupado deve persistir após sync da lista");
  assert.equal(busyBtn.disabled, true);
  assert.equal(busyBtn.getAttribute("aria-busy"), "true");
  assert.equal(botao("Triagem").disabled, true);

  // Segundo clique enquanto ocupado não dispara chamada duplicada
  busyBtn.fire("click");
  assert.equal(calls.filter(([c]) => c === "mail_summarize_inbox").length, 1);

  // Abrir rascunho enquanto Resumir está pendente protege o rascunho da resolução tardia
  botao("Rascunho").fire("click");
  assert.equal(card.el.find(".mail-draft-box").length, 1);

  resolveSummary({ count: 2, unread: 1, summary: "Resumo tardio" });
  await flush();

  assert.equal(
    card.el.find(".mail-draft-box").length,
    1,
    "rascunho aberto não deve ser substituído pelo resumo tardio",
  );
  assert.equal(card.el.find(".mail-summary-box").length, 0);
});

test("botão Abrir no Hub na triagem abre a página mailOverview no Hub", async () => {
  State.integrations[MAIL_ID] = caixa();
  const { botao, calls } = montar({
    mail_classify: () => ({
      note: null,
      items: [
        {
          message: mensagem(9),
          category: "conta",
          recommend: "ler",
          reason: "Fatura",
        },
      ],
    }),
  });

  botao("Triagem").fire("click");
  await flush();

  const abrirNoHub = botao("Abrir no Hub");
  assert.ok(abrirNoHub, "botão Abrir no Hub deve aparecer na triagem");
  abrirNoHub.fire("click");
  await flush();

  assert.deepEqual(
    calls.filter(([cmd]) => cmd === "open_settings_window"),
    [["open_settings_window", { page: "mailOverview" }]],
  );
});
