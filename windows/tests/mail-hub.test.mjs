// Testes sintéticos das páginas de MailCraft e Triagem no Hub (Etapa 3).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { flush, waitFor } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals } from "./tauri.mjs";

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const {
  mailOverviewPage,
  mailRulesPage,
  mailBannedPage,
  mailVIPPage,
  renderSummaryBody,
} = await import("../src/hub/pages/mail.ts");
const originalInvoke = internals.invoke;

function makeCtx(navigated = []) {
  return {
    hero: () => root(),
    status: { models: { whisper: { state: "ready" }, whisperMb: 1066 } },
    navigate: (id) => navigated.push(id),
  };
}

test("renderSummaryBody converte Markdown com segurança sem links clicáveis", () => {
  const host = root();
  renderSummaryBody(
    host,
    "## Prioridades\n\n1. Pagar **fatura** com [link suspeito](https://exemplo.invalid)\n• Conferir `protocolo`",
    ["2 mensagens sem corpo detalhado."],
  );
  assert.equal(host.find("h3").length, 1);
  assert.equal(host.find("strong").length, 1);
  assert.equal(host.find("ol").length, 1);
  assert.equal(host.find("ul").length, 1);
  assert.equal(host.find("code").length, 1);
  assert.equal(host.find("a").length, 0);
  assert.match(host.textContent, /Prioridades/);
  assert.match(host.textContent, /Pagar fatura com link suspeito/);
  assert.match(host.textContent, /2 mensagens sem corpo detalhado\./);
});

test("mailOverviewPage preserva âncora mail.autosort, testa conexão, resume caixa e salva rascunho sem enviar", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const called = [];
  internals.invoke = async (cmd, args) => {
    called.push({ cmd, args });
    if (cmd === "mail_triage") {
      return {
        settings: {
          autoSort: false,
          autoSortSince: null,
          banned: [],
          vip: [],
          rules: [],
        },
        journal: [],
        sent: [],
        today: { sorted: 7, junk: 2, important: 1 },
        windows: true,
        outlookOpen: true,
      };
    }
    if (cmd === "mail_config_get") {
      return {
        backend: "mailcraft",
        mode: "control",
        host: "127.0.0.1",
        port: 7991,
        mcpCommand: "",
      };
    }
    if (cmd === "mail_config_set") return args.config;
    if (cmd === "mail_test_connection") {
      return {
        connected: true,
        mode: "control",
        endpoint: "127.0.0.1:7991",
        accounts: 1,
        mailboxState: "sincronizada",
      };
    }
    if (cmd === "mail_summarize_inbox") {
      return {
        count: 4,
        unread: 1,
        backend: "mailcraft",
        summary: "• Retornar contrato.",
        warnings: [],
      };
    }
    if (cmd === "mail_prepare_draft") {
      return {
        saved: true,
        provider: "mailcraft",
        composeId: 3,
        openedWindow: true,
        note: "Rascunho salvo sem envio.",
      };
    }
    return undefined;
  };

  const page = root();
  await mailOverviewPage(page, makeCtx());

  const autosortAnchor = page
    .find("div")
    .find((el) => el.dataset?.anchor === "mail.autosort");
  assert.ok(autosortAnchor, "âncora mail.autosort deve existir");
  assert.match(page.textContent, /Nunca envia sozinho/);

  page
    .find("button")
    .find((b) => b.textContent === "Testar conexão")
    .fire("click");
  await flush();
  assert.match(page.textContent, /Conectado/);
  assert.match(page.textContent, /127\.0\.0\.1:7991/);

  page
    .find("button")
    .find((b) => b.textContent === "Resumir caixa agora")
    .fire("click");
  await flush();
  assert.match(page.textContent, /4 mensagens · 1 não lidas · .+ · mailcraft/);
  assert.match(page.textContent, /Retornar contrato\./);

  // Validação impede rascunho vazio; preencher e salvar não envia.
  page
    .find("button")
    .find((b) => b.textContent === "Salvar rascunho (sem enviar)")
    .fire("click");
  await flush();
  assert.match(
    page.textContent,
    /Preencha o destinatário, o assunto, a mensagem/,
  );

  const inputs = page.find("input");
  const toInput = inputs.find(
    (i) => i.getAttribute("aria-label") === "Destinatário do rascunho",
  );
  const subjInput = inputs.find(
    (i) => i.getAttribute("aria-label") === "Assunto do rascunho",
  );
  const bodyInput = page.find("textarea")[0];
  toInput.value = "contato@exemplo.test";
  subjInput.value = "Alinhamento";
  bodyInput.value = "Texto sintético.";

  page
    .find("button")
    .find((b) => b.textContent === "Salvar rascunho (sem enviar)")
    .fire("click");
  await flush();
  assert.match(page.textContent, /Rascunho salvo sem envio\./);
  assert.ok(
    !called.some((c) => c.cmd.includes("send") || c.cmd === "mail_plan_start"),
  );

  page
    .find("button")
    .find((b) => b.textContent === "Limpar")
    .fire("click");
  assert.equal(toInput.value, "");
  assert.equal(subjInput.value, "");
  assert.equal(bodyInput.value, "");
});

test("Visão geral abre o MailCraft com o canal de controle e mostra sucesso ou erro perto do botão", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  let openError = null;
  const called = [];
  internals.invoke = async (cmd, args) => {
    called.push({ cmd, args });
    if (cmd === "mail_triage") {
      return {
        settings: {
          autoSort: false,
          autoSortSince: null,
          banned: [],
          vip: [],
          rules: [],
        },
        journal: [],
        sent: [],
        today: { sorted: 0, junk: 0, important: 0 },
        windows: true,
        outlookOpen: false,
      };
    }
    if (cmd === "mail_config_get") {
      return {
        backend: "mailcraft",
        mode: "control",
        host: "127.0.0.1",
        port: 7991,
        mcpCommand: "",
      };
    }
    if (cmd === "mail_open_mailcraft") {
      if (openError) throw new Error(openError);
      return "MailCraft aberto com o canal de controle na porta 7991.";
    }
    return undefined;
  };

  const page = root();
  await mailOverviewPage(page, makeCtx());
  const statusLine = () =>
    page
      .find(".mail-status-line")
      .find(
        (el) =>
          el.getAttribute("role") === "status" &&
          el.textContent.includes("MailCraft"),
      );

  page
    .find("button")
    .find((b) => b.textContent === "Abrir MailCraft")
    .fire("click");
  await flush();
  assert.ok(called.some((c) => c.cmd === "mail_open_mailcraft"));
  assert.match(statusLine().textContent, /canal de controle na porta 7991/);

  openError = "O MailCraft está aberto sem o canal de controle.";
  page
    .find("button")
    .find((b) => b.textContent === "Abrir MailCraft")
    .fire("click");
  await flush();
  assert.match(
    statusLine().textContent,
    /Não foi possível abrir o MailCraft\..*canal de controle/i,
  );
  assert.match(statusLine().className, /err/);
});

test("Triagem do MailCraft substitui o cartão do Outlook, agrupa e recomenda sem apagar", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const called = [];
  const msg = (id, sender, subject) => ({
    entryId: id,
    storeId: "mailcraft",
    account: "",
    senderName: sender,
    address: `${id}@exemplo.test`,
    subject,
    date: 0,
    unread: true,
    flagged: false,
    local: "",
  });
  internals.invoke = async (cmd, args) => {
    called.push({ cmd, args });
    if (cmd === "mail_triage") {
      return {
        settings: {
          autoSort: false,
          autoSortSince: null,
          banned: [],
          vip: [],
          rules: [],
        },
        journal: [],
        sent: [],
        today: { sorted: 0, junk: 0, important: 0 },
        windows: true,
        outlookOpen: false,
        backend: "mailcraft",
        classified: [],
      };
    }
    if (cmd === "mail_config_get") {
      return {
        backend: "mailcraft",
        mode: "control",
        host: "127.0.0.1",
        port: 7991,
        mcpCommand: "",
      };
    }
    if (cmd === "mail_classify") {
      return {
        note: null,
        totalReported: 254,
        items: [
          {
            message: msg("1", "Energia", "Conta de luz de novembro"),
            category: "conta",
            recommend: "manter",
            reason: "Fatura com vencimento",
          },
          {
            message: msg("2", "Streaming", "Sua assinatura será renovada"),
            category: "assinatura",
            recommend: "ler",
            reason: "Renovação",
          },
          {
            message: msg("3", "Loja", "50% off"),
            category: "promocao",
            recommend: "apagar",
            reason: "Oferta",
          },
        ],
      };
    }
    if (cmd === "mail_prepare_draft") {
      return {
        saved: true,
        provider: "mailcraft",
        composeId: 9,
        openedWindow: true,
        note: "Rascunho de resposta salvo.",
      };
    }
    return undefined;
  };

  const page = root();
  await mailOverviewPage(page, makeCtx());
  assert.doesNotMatch(page.textContent, /Outlook clássico \(triagem\)/);
  assert.match(page.textContent, /Triagem do MailCraft/);

  page
    .find("button")
    .find((b) => b.textContent === "Fazer triagem")
    .fire("click");
  await flush();
  assert.match(page.textContent, /Contas a pagar/);
  assert.match(page.textContent, /Renovações de assinatura/);
  assert.match(
    page.textContent,
    /3 mensagens classificadas\. \(3 de 254 na caixa — limite de 200\)/,
  );
  // Com resultado, a explicação vira uma linha; "Saiba mais" mostra o texto inteiro.
  assert.match(
    page.textContent,
    /Só recomenda: nada sai da caixa sem o seu clique/,
  );
  assert.doesNotMatch(page.textContent, /até 200 mensagens/);
  page
    .find("button")
    .find((b) => b.textContent === "Saiba mais")
    .fire("click");
  assert.match(page.textContent, /até 200 mensagens/);
  page
    .find("button")
    .find((b) => b.textContent === "Menos")
    .fire("click");
  assert.match(page.textContent, /2 prioritários/);
  const filterTiles = page.find(".mail-filter-tile");
  assert.ok(filterTiles.length >= 2);
  for (const ft of filterTiles) {
    assert.equal(ft.getAttribute("aria-label"), null);
  }
  assert.equal(filterTiles[0].textContent, "3 todas");
  const allDescId = filterTiles[0].getAttribute("aria-describedby");
  assert.ok(allDescId, "allTile must expose aria-describedby");
  assert.equal(
    page.querySelector(`#${allDescId}`)?.textContent,
    "todas as mensagens",
  );

  // Promoções inicia recolhida na visão "todas"; expandir mostra o item e o menu secundário "⋯".
  const promoToggle = page
    .find("button")
    .find(
      (b) =>
        b.classList.contains("mail-triage-group-toggle") &&
        b.textContent.includes("Promoções"),
    );
  assert.equal(promoToggle.getAttribute("aria-expanded"), "false");
  assert.doesNotMatch(page.textContent, /50% off/);
  promoToggle.fire("click");
  await flush();
  assert.match(page.textContent, /50% off/);

  // Os números filtram: "recomendo apagar" mostra só a promoção; "Mostrar tudo" volta.
  const tile = (caption) =>
    page.find("button").find((b) => b.textContent.endsWith(caption));
  tile("recomendo apagar").fire("click");
  await flush();
  assert.equal(tile("recomendo apagar").getAttribute("aria-pressed"), "true");
  assert.match(page.textContent, /Só recomendo apagar: 1 de 3/);
  assert.doesNotMatch(page.textContent, /Contas a pagar/);
  page
    .find("button")
    .find((b) => b.textContent === "Mostrar tudo")
    .fire("click");
  await flush();
  assert.match(page.textContent, /Contas a pagar/);
  assert.equal(tile("recomendo apagar").getAttribute("aria-pressed"), "false");

  // Menu "⋯" oferece "Marcar como importante" e "Responder em rascunho" sem sujar a linha em repouso.
  page
    .find("button")
    .find((b) => b.getAttribute("aria-label") === "Mais ações para 50% off")
    .fire("click");
  page
    .find("button")
    .find((b) => b.textContent === "Marcar como importante")
    .fire("click");
  await flush();
  assert.ok(
    called.some(
      (c) =>
        c.cmd === "mail_act" &&
        c.args.kind === "flag" &&
        c.args.message.entryId === "3",
    ),
  );
  assert.ok(!called.some((c) => /send|delete/.test(c.cmd)));

  // Responder em rascunho preenche Para/Assunto e envia replyToId.
  page
    .find("button")
    .find(
      (b) =>
        b.getAttribute("aria-label") ===
        "Mais ações para Conta de luz de novembro",
    )
    .fire("click");
  page
    .find("button")
    .find((b) => b.textContent === "Responder em rascunho")
    .fire("click");
  assert.match(page.textContent, /Em resposta a: Conta de luz de novembro/);
  page.find("textarea")[0].value = "Confirmando pagamento.";
  page
    .find("button")
    .find((b) => b.textContent === "Salvar rascunho (sem enviar)")
    .fire("click");
  await flush();
  assert.ok(
    called.some(
      (c) => c.cmd === "mail_prepare_draft" && c.args.replyToId === "1",
    ),
  );

  // Apagar pede confirmação: o primeiro clique não faz nada, o segundo move para Excluídos.
  const apagar = () =>
    page
      .find("button")
      .filter(
        (b) =>
          /^Apagar\b/.test(b.textContent) &&
          !b.classList.contains("mail-bulk-delete") &&
          !b.classList.contains("mail-group-clear"),
      )[0];
  const deleteCalls = () =>
    called.filter((c) => c.cmd === "mail_act" && c.args.kind === "delete");
  const before = page
    .find("button")
    .filter(
      (b) =>
        /^Apagar\b/.test(b.textContent) &&
        !b.classList.contains("mail-group-clear"),
    ).length;
  apagar().fire("click");
  await flush();
  assert.equal(deleteCalls().length, 0);
  assert.match(apagar().textContent, /Apagar\?/);
  apagar().fire("click");
  await flush();
  assert.equal(deleteCalls().length, 1);
  assert.equal(
    page
      .find("button")
      .filter(
        (b) =>
          /^Apagar\b/.test(b.textContent) &&
          !b.classList.contains("mail-group-clear"),
      ).length,
    before - 1,
  );
  assert.ok(!called.some((c) => c.args?.kind === "deletePermanently"));

  // "Desfazer" devolve a mensagem para a Entrada e para a lista.
  assert.match(page.textContent, /· movida para Excluídos/);
  const deletedId = deleteCalls()[0].args.message.entryId;
  page
    .find("button")
    .find((b) => b.textContent === "Desfazer")
    .fire("click");
  await flush();
  assert.ok(
    called.some(
      (c) =>
        c.cmd === "mail_act" &&
        c.args.kind === "undelete" &&
        c.args.message.entryId === deletedId,
    ),
  );
  assert.match(page.textContent, /De volta à Entrada/);
  assert.equal(
    page
      .find("button")
      .filter(
        (b) =>
          /^Apagar\b/.test(b.textContent) &&
          !b.classList.contains("mail-group-clear"),
      ).length,
    before,
  );

  // "Abrir" mostra a mensagem no MailCraft, sem mexer na caixa.
  page
    .find("button")
    .find((b) => b.textContent === "Abrir")
    .fire("click");
  await flush();
  assert.ok(
    called.some((c) => c.cmd === "mail_open" && c.args.reply === false),
  );

  // Nos e-mails prioritários, "Excluir" fica ao lado de "Abrir" e também pede confirmação em dois cliques.
  const priorityDelete = () =>
    page.find("button").find((b) => {
      const descId = b.getAttribute("aria-describedby");
      const desc = descId ? page.querySelector(`#${descId}`) : null;
      return (
        desc?.textContent ===
        "Excluir (vai para Excluídos): Conta de luz de novembro"
      );
    });
  const deletesBeforePriority = deleteCalls().length;
  priorityDelete().fire("click");
  await flush();
  assert.equal(deleteCalls().length, deletesBeforePriority);
  assert.equal(priorityDelete().textContent, "Excluir?");
  priorityDelete().fire("click");
  await flush();
  assert.equal(deleteCalls().length, deletesBeforePriority + 1);
  assert.equal(deleteCalls().at(-1).args.message.entryId, "1");
  page
    .find("button")
    .find((b) => b.textContent === "Desfazer")
    .fire("click");
  await flush();
  assert.match(page.textContent, /Conta de luz de novembro/);

  // "Apagar os N": só com o filtro "recomendo apagar", pede confirmação e move só os recomendados.
  assert.ok(!page.find("button").some((b) => /^Apagar os/.test(b.textContent)));
  tile("recomendo apagar").fire("click");
  await flush();
  const bulk = () =>
    page.find("button").find((b) => /^Apagar (os )?1/.test(b.textContent));
  const deletesBefore = deleteCalls().length;
  bulk().fire("click");
  await flush();
  assert.equal(deleteCalls().length, deletesBefore);
  assert.match(bulk().textContent, /Clique de novo/);
  bulk().fire("click");
  await waitFor(() =>
    /1 mensagem movida para Excluídos/.test(page.textContent),
  );
  assert.equal(deleteCalls().length, deletesBefore + 1);
  assert.equal(deleteCalls().at(-1).args.message.entryId, "3");
  assert.match(page.textContent, /1 mensagem movida para Excluídos/);
  const undeletesBefore = called.filter(
    (c) =>
      c.cmd === "mail_act" &&
      c.args.kind === "undelete" &&
      c.args.message.entryId === "3",
  ).length;
  page
    .find("button")
    .find((b) => b.textContent === "Desfazer")
    .fire("click");
  await flush();
  assert.equal(
    called.filter(
      (c) =>
        c.cmd === "mail_act" &&
        c.args.kind === "undelete" &&
        c.args.message.entryId === "3",
    ).length,
    undeletesBefore + 1,
  );
  assert.match(page.textContent, /1 mensagem de volta à Entrada/);

  // "Limpar grupo (1)" no cabeçalho de Promoções move o grupo com dois cliques.
  page
    .find("button")
    .find((b) => b.textContent === "Mostrar tudo")
    .fire("click");
  await flush();
  const groupClear = () =>
    page
      .find("button")
      .find((b) => /^Limpar grupo|^Apagar 1\?/.test(b.textContent));
  const deletesBeforeGroup = deleteCalls().length;
  groupClear().fire("click");
  assert.match(groupClear().textContent, /Apagar 1\? Clique de novo/);
  groupClear().fire("click");
  await waitFor(() => deleteCalls().length > deletesBeforeGroup);
  await flush();
  assert.equal(deleteCalls().length, deletesBeforeGroup + 1);
});

test("Triagem: sem o canal de controle, o erro oferece reiniciar o MailCraft com controle", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const called = [];
  const readOnly =
    "MailCraft conectado só para leitura local (sem `--control 7991`): para salvar rascunhos ou alterar mensagens, inicie o MailCraft com `--control 7991`.";
  internals.invoke = async (cmd, args) => {
    called.push({ cmd, args });
    if (cmd === "mail_triage") {
      return {
        settings: {
          autoSort: false,
          autoSortSince: null,
          banned: [],
          vip: [],
          rules: [],
        },
        journal: [],
        sent: [],
        today: { sorted: 0, junk: 0, important: 0 },
        windows: true,
        outlookOpen: false,
        backend: "mailcraft",
        classified: [],
      };
    }
    if (cmd === "mail_config_get")
      return {
        backend: "mailcraft",
        mode: "control",
        host: "127.0.0.1",
        port: 7991,
        mcpCommand: "",
      };
    if (cmd === "mail_classify") {
      return {
        note: null,
        items: [
          {
            message: {
              entryId: "9",
              storeId: "mailcraft",
              account: "",
              senderName: "Loja",
              address: "9@x.com",
              subject: "Oferta",
              date: 0,
              unread: true,
              flagged: false,
              local: "",
            },
            category: "promocao",
            recommend: "apagar",
            reason: "Oferta",
          },
        ],
      };
    }
    if (cmd === "mail_act") throw new Error(readOnly);
    if (cmd === "mail_restart_mailcraft")
      return "MailCraft aberto com o canal de controle na porta 7991.";
    return undefined;
  };

  const page = root();
  await mailOverviewPage(page, makeCtx());
  page
    .find("button")
    .find((b) => b.textContent === "Fazer triagem")
    .fire("click");
  await flush();
  page
    .find("button")
    .find(
      (b) =>
        b.classList.contains("mail-triage-group-toggle") &&
        b.textContent.includes("Promoções"),
    )
    .fire("click");
  await flush();
  page
    .find("button")
    .find((b) => b.getAttribute("aria-label") === "Mais ações para Oferta")
    .fire("click");
  page
    .find("button")
    .find((b) => b.textContent === "Marcar como importante")
    .fire("click");
  await flush();
  assert.match(
    page.textContent,
    /Não foi possível concluir a ação de e-mail\..*canal de controle/i,
  );
  const fix = page
    .find("button")
    .find((b) => b.textContent === "Reiniciar MailCraft com controle");
  assert.ok(fix, "o botão de reiniciar aparece");
  assert.ok(
    !called.some((c) => c.cmd === "mail_restart_mailcraft"),
    "só reinicia depois do clique",
  );
  fix.fire("click");
  await flush();
  assert.ok(called.some((c) => c.cmd === "mail_restart_mailcraft"));
  assert.match(page.textContent, /canal de controle na porta 7991/);
});

test("mailRulesPage, mailBannedPage e mailVIPPage preservam âncoras e manipulam regras e chips com segurança", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  let savedSettings = null;
  const view = {
    settings: {
      autoSort: false,
      autoSortSince: null,
      banned: ["spam"],
      vip: ["ana@exemplo.test"],
      rules: [
        {
          id: "r1",
          name: "Regra inicial",
          enabled: true,
          conditions: [{ field: "sender", value: "news" }],
          action: { kind: "junk" },
        },
      ],
    },
    journal: [],
    sent: [],
    today: { sorted: 0, junk: 0, important: 0 },
    windows: true,
    outlookOpen: true,
  };
  internals.invoke = async (cmd, args) => {
    if (cmd === "mail_triage") return structuredClone(view);
    if (cmd === "mail_triage_set") {
      savedSettings = args.settings;
      return null;
    }
    return undefined;
  };

  const rulesPage = root();
  await mailRulesPage(rulesPage, makeCtx());
  assert.ok(
    rulesPage.find("div").find((el) => el.dataset?.anchor === "mail.rules"),
  );
  assert.match(rulesPage.textContent, /Regras configuradas \(1\)/);

  rulesPage
    .find("button")
    .find((b) => b.textContent === "Usar formulário manual")
    .fire("click");
  const ruleInput = rulesPage.find(".mail-rule-value")[0];
  ruleInput.value = "fatura";
  rulesPage
    .find("button")
    .find((b) => b.textContent === "Add" || b.textContent === "Adicionar")
    .fire("click");
  assert.equal(savedSettings.rules.length, 2);
  assert.match(rulesPage.textContent, /Regras configuradas \(2\)/);

  const bannedPage = root();
  await mailBannedPage(bannedPage, makeCtx());
  assert.ok(
    bannedPage.find("div").find((el) => el.dataset?.anchor === "mail.banned"),
  );
  assert.match(bannedPage.textContent, /1 item/);
  const removeBanned = bannedPage.find(".hub-chip")[0].find("button")[0];
  assert.equal(removeBanned.getAttribute("type"), "button");
  removeBanned.fire("click");
  assert.deepEqual(savedSettings.banned, []);
  assert.match(bannedPage.textContent, /0 itens/);

  const vipPage = root();
  await mailVIPPage(vipPage, makeCtx());
  assert.ok(
    vipPage.find("div").find((el) => el.dataset?.anchor === "mail.vip"),
  );
  const vipInput = vipPage.find("input")[0];
  vipInput.value = "@cliente.exemplo";
  vipPage
    .find("button")
    .find((b) => b.textContent === "Add" || b.textContent === "Adicionar")
    .fire("click");
  assert.deepEqual(savedSettings.vip, ["ana@exemplo.test", "@cliente.exemplo"]);
});

test("Visão geral usa Contas conectadas (Outlook pessoal e Gmail) como padrão sem exigir MailCraft", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  internals.invoke = async (cmd) => {
    if (cmd === "mail_triage") {
      return {
        settings: {
          autoSort: false,
          autoSortSince: null,
          banned: [],
          vip: [],
          rules: [],
        },
        journal: [],
        sent: [],
        today: { sorted: 0, junk: 0, important: 0 },
        windows: true,
        outlookOpen: false,
        backend: "nativo",
        classified: [],
      };
    }
    if (cmd === "mail_config_get") return null;
    if (cmd === "mail_contas") return { contas: [], msClientId: null };
    if (cmd === "mail_test_connection") {
      return {
        connected: false,
        mode: "nativo",
        endpoint: "Microsoft Graph e Gmail API",
        keyFound: false,
        keyPath: null,
        accounts: 0,
        mailboxState: "sem contas",
        error: "Nenhuma conta conectada.",
      };
    }
    return undefined;
  };

  const page = root();
  await mailOverviewPage(page, makeCtx());
  await flush();
  assert.match(page.textContent, /Conexão direta com Outlook pessoal e Gmail/);
  assert.match(page.textContent, /Outlook pessoal/);
  assert.match(page.textContent, /Somente contas pessoais da Microsoft/);
  assert.doesNotMatch(page.textContent, /Microsoft 365/);
  assert.match(page.textContent, /Triagem de e-mail/);
  assert.doesNotMatch(page.textContent, /Triagem do MailCraft/);
  assert.equal(
    page.find("button").find((b) => b.textContent === "Abrir MailCraft"),
    undefined,
  );
  const providerSelect = page.find("select")[0];
  assert.equal(providerSelect.value, "nativo");
  const options = providerSelect
    .find("option")
    .map((o) => o.getAttribute("value") ?? o.value);
  assert.deepEqual(options, ["nativo", "mailcraft", "outlook"]);
});

test("mailRulesPage propõe regra em português, revisa no inspetor, exige confirmação e exibe múltiplas condições com 'e'", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  let savedSettings = null;
  let saveCalls = 0;
  const called = [];
  internals.invoke = async (cmd, args) => {
    called.push({ cmd, args });
    if (cmd === "mail_triage") {
      return {
        settings: {
          autoSort: false,
          autoSortSince: null,
          banned: [],
          vip: [],
          rules: [],
        },
        journal: [],
        sent: [],
        today: { sorted: 0, junk: 0, important: 0 },
        windows: true,
        outlookOpen: false,
      };
    }
    if (cmd === "mail_rule_propose") {
      return {
        rule: {
          id: "prop-1",
          name: "Newsletters de banco -> Arquivo",
          enabled: true,
          conditions: [
            { field: "subject", value: "newsletter" },
            { field: "sender", value: "banco" },
          ],
          action: { kind: "move", mailbox: "Arquivo" },
        },
        originalSentence: args.sentence,
        ambiguities: [],
        source: "llm",
      };
    }
    if (cmd === "mail_triage_set") {
      saveCalls += 1;
      savedSettings = args.settings;
      return null;
    }
    return undefined;
  };

  const page = root();
  await mailRulesPage(page, makeCtx());
  assert.match(page.textContent, /Ordem de prioridade/);

  const nlInput = page.find(".mail-rule-nl-input")[0];
  nlInput.value = "newsletter de banco vai para Arquivo";
  page
    .find("button")
    .find((b) => b.textContent === "Propor regra")
    .fire("click");
  await flush();

  assert.ok(
    called.some(
      (c) =>
        c.cmd === "mail_rule_propose" &&
        c.args.sentence === "newsletter de banco vai para Arquivo",
    ),
  );
  assert.equal(saveCalls, 0, "não salva antes do clique em Confirmar regra");
  assert.match(page.textContent, /Revisar regra proposta/);
  assert.match(page.textContent, /Nada é salvo até você confirmar/);
  assert.doesNotMatch(page.textContent, /Ordem de prioridade/);

  const confirmBtn = page
    .find("button")
    .find((b) => b.textContent === "Confirmar regra");
  assert.equal(confirmBtn.disabled, false);
  confirmBtn.fire("click");
  await flush();

  assert.equal(saveCalls, 1);
  assert.equal(savedSettings.rules.length, 1);
  assert.deepEqual(savedSettings.rules[0].conditions, [
    { field: "subject", value: "newsletter" },
    { field: "sender", value: "banco" },
  ]);
  assert.deepEqual(savedSettings.rules[0].action, {
    kind: "move",
    mailbox: "Arquivo",
  });
  assert.match(page.textContent, /Ordem de prioridade/);
  assert.match(page.textContent, /Regras configuradas \(1\)/);
  assert.equal(page.find(".mail-rule-join").length, 1);
  assert.equal(page.find(".mail-rule-join")[0].textContent, "e");
  assert.match(page.textContent, /newsletter/);
  assert.match(page.textContent, /banco/);
});

test("mailRulesPage destaca pasta ausente em proposta ambígua e descarta sem salvar", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  let saveCalls = 0;
  internals.invoke = async (cmd, args) => {
    if (cmd === "mail_triage") {
      return {
        settings: {
          autoSort: false,
          autoSortSince: null,
          banned: [],
          vip: [],
          rules: [],
        },
        journal: [],
        sent: [],
        today: { sorted: 0, junk: 0, important: 0 },
        windows: true,
        outlookOpen: false,
      };
    }
    if (cmd === "mail_rule_propose") {
      return {
        rule: {
          id: "prop-2",
          name: "faturas → Pasta (definir)",
          enabled: true,
          conditions: [{ field: "subject", value: "faturas" }],
          action: { kind: "move", mailbox: "" },
        },
        originalSentence: args.sentence,
        ambiguities: [
          "Nome da pasta de destino não informado na frase. Preencha o campo da pasta antes de confirmar.",
        ],
        source: "fallback",
      };
    }
    if (cmd === "mail_triage_set") {
      saveCalls += 1;
      return null;
    }
    return undefined;
  };

  const page = root();
  await mailRulesPage(page, makeCtx());

  const nlInput = page.find(".mail-rule-nl-input")[0];
  nlInput.value = "mover faturas para pasta";
  page
    .find("button")
    .find((b) => b.textContent === "Propor regra")
    .fire("click");
  await flush();

  assert.match(page.textContent, /Analisada localmente/);
  assert.match(page.textContent, /Nome da pasta de destino não informado/);

  const mailboxInput = page.find(".mail-rule-inspector-mailbox")[0];
  assert.ok(mailboxInput.classList.contains("is-missing"));
  assert.equal(mailboxInput.getAttribute("aria-invalid"), "true");

  const confirmBtn = page
    .find("button")
    .find((b) => b.textContent === "Confirmar regra");
  assert.equal(confirmBtn.disabled, true);

  // Preencher pasta libera o botão Confirmar regra
  mailboxInput.value = "Financeiro";
  mailboxInput.fire("input");
  assert.equal(mailboxInput.classList.contains("is-missing"), false);
  assert.equal(confirmBtn.disabled, false);

  // Descartar fecha o inspetor, restaura Ordem de prioridade e não salva
  page
    .find("button")
    .find((b) => b.textContent === "Descartar")
    .fire("click");
  await flush();

  assert.equal(saveCalls, 0);
  assert.match(page.textContent, /Ordem de prioridade/);
  assert.doesNotMatch(page.textContent, /Revisar regra proposta/);
});

test("newslettersCard agrupa remetentes, protege VIP, exige dois cliques no lote e suporta fallback e Desfazer", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const { newslettersCard } = await import("../src/hub/pages/mail.ts");
  const called = [];
  internals.invoke = async (cmd, args) => {
    called.push({ cmd, args });
    if (cmd === "mail_newsletters") {
      return {
        scannedMessages: 6,
        backend: "nativo",
        pendingUndo: null,
        senders: [
          {
            address: "boletim@news.example.com",
            senderName: "Boletim Semanal",
            account: "pessoal@example.com",
            messageCount: 3,
            latestSubject: "Edição 42",
            latestDate: 1_797_000_000_000,
            capability: "oneClick",
            unsubscribeUrl: "https://news.example.com/unsub",
            hasMailto: true,
            isVip: false,
            hasAutoArchiveRule: false,
            entryIds: [
              "gm:0123456789abcdef:m1",
              "gm:0123456789abcdef:m2",
              "gm:0123456789abcdef:m3",
            ],
          },
          {
            address: "avisos@loja.example.com",
            senderName: "Loja Sintética",
            account: "pessoal@example.com",
            messageCount: 2,
            latestSubject: "Oferta de sexta",
            latestDate: 1_796_900_000_000,
            capability: "openLink",
            unsubscribeUrl: "https://loja.example.com/optout",
            hasMailto: false,
            isVip: false,
            hasAutoArchiveRule: false,
            entryIds: ["ms:fedcba9876543210:m4", "ms:fedcba9876543210:m5"],
          },
          {
            address: "vip@cliente.example.com",
            senderName: "Cliente VIP",
            account: "pessoal@example.com",
            messageCount: 2,
            latestSubject: "Resumo VIP",
            latestDate: 1_796_800_000_000,
            capability: "oneClick",
            unsubscribeUrl: "https://cliente.example.com/unsub",
            hasMailto: false,
            isVip: true,
            hasAutoArchiveRule: false,
            entryIds: ["gm:0123456789abcdef:m6"],
          },
        ],
      };
    }
    if (cmd === "mail_unsubscribe_bulk") {
      if (args.request.mode === "autoArchive") {
        return {
          outcomes: [
            {
              address: args.request.addresses[0],
              status: "fallback_archive",
              detail: "Regra de auto-arquivamento criada para este remetente.",
              url: null,
              archivedCount: 2,
              ruleSaved: true,
            },
          ],
          archivedCount: 2,
          undoBatch: "batch-fallback-1",
          archiveError: null,
        };
      }
      return {
        outcomes: [
          {
            address: "boletim@news.example.com",
            status: "unsubscribed",
            detail: "Pedido de descadastro em um clique (RFC 8058) aceito.",
            url: "https://news.example.com/unsub",
            archivedCount: 3,
            ruleSaved: false,
          },
          {
            address: "avisos@loja.example.com",
            status: "open_url",
            detail: "Link de descadastro aberto no navegador.",
            url: "https://loja.example.com/optout",
            archivedCount: 2,
            ruleSaved: false,
          },
        ],
        archivedCount: 5,
        undoBatch: "batch-bulk-1",
        archiveError: null,
      };
    }
    if (cmd === "mail_unsubscribe_undo") {
      return { restored: 5, failed: 0, error: null };
    }
    return undefined;
  };

  const host = root();
  host.append(newslettersCard());
  await flush();

  // Exibe remetentes agrupados, capacidades e proteção VIP.
  assert.match(host.textContent, /Boletim Semanal/);
  assert.match(host.textContent, /Um clique/);
  assert.match(host.textContent, /Abrir link/);
  assert.match(host.textContent, /VIP protegido/);

  // Checkbox do VIP fica desabilitado; Selecionar todos marca apenas os 2 não-VIPs.
  const vipCheck = host
    .find("input")
    .find((i) => i.getAttribute("aria-label") === "Selecionar Cliente VIP");
  assert.equal(vipCheck.disabled, true);

  host
    .find("button")
    .find((b) => b.textContent === "Selecionar todos (2)")
    .fire("click");
  await flush();

  // Confirmação em dois cliques: primeiro clique só arma, não dispara IPC.
  const bulkBtn = host.find(".mail-newsletters-bulk-btn")[0];
  assert.match(bulkBtn.textContent, /Descadastrar 2 remetentes/);
  bulkBtn.fire("click");
  assert.equal(
    called.filter((c) => c.cmd === "mail_unsubscribe_bulk").length,
    0,
  );
  assert.match(bulkBtn.textContent, /Confirmar descadastro de 2/);

  // Segundo clique executa o descadastro em lote e mostra Desfazer.
  bulkBtn.fire("click");
  await flush();
  const bulkCalls = called.filter((c) => c.cmd === "mail_unsubscribe_bulk");
  assert.equal(bulkCalls.length, 1);
  assert.deepEqual(bulkCalls[0].args.request.addresses, [
    "boletim@news.example.com",
    "avisos@loja.example.com",
  ]);
  assert.match(
    host.textContent,
    /1 em um clique · 1 link aberto · 5 arquivadas/,
  );
  assert.match(host.textContent, /Desfazer arquivamento/);

  // Desfazer chama mail_unsubscribe_undo com o lote correto.
  host
    .find("button")
    .find((b) => b.textContent === "Desfazer arquivamento")
    .fire("click");
  await flush();
  const undoCalls = called.filter((c) => c.cmd === "mail_unsubscribe_undo");
  assert.equal(undoCalls.length, 1);
  assert.equal(undoCalls[0].args.batch, "batch-bulk-1");
  assert.match(host.textContent, /5 mensagens devolvidas à Entrada/);

  // Fallback Auto-arquivar envia mode: "autoArchive" e marca Auto-arquivo ativo.
  const fallbackBtn = host
    .find("button")
    .find((b) => b.textContent === "Auto-arquivar");
  fallbackBtn.fire("click");
  await flush();
  const lastBulk = called
    .filter((c) => c.cmd === "mail_unsubscribe_bulk")
    .at(-1);
  assert.equal(lastBulk.args.request.mode, "autoArchive");
  assert.match(host.textContent, /Auto-arquivo ativo/);
});

test("hub.css colapsa .mail-triage-workbench.has-proposal para uma coluna em @media (max-width: 1140px)", () => {
  const hubCss = readFileSync(
    new URL("../src/hub/hub.css", import.meta.url),
    "utf8",
  );
  const baseRule = hubCss.match(
    /\.mail-triage-workbench\.has-proposal\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1\.25fr\)\s+minmax\(340px,\s*390px\);/,
  );
  assert.ok(
    baseRule,
    "expected base .mail-triage-workbench.has-proposal two-column grid rule in hub.css",
  );

  const mediaBlock = hubCss.match(
    /@media\s*\(max-width:\s*1140px\)\s*\{([\s\S]*?\n)\}/,
  );
  assert.ok(mediaBlock, "expected @media (max-width: 1140px) block in hub.css");
  assert.match(
    mediaBlock[1],
    /\.mail-triage-workbench\.has-proposal[\s\S]*?\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/,
    "expected @media (max-width: 1140px) to collapse .mail-triage-workbench.has-proposal to minmax(0, 1fr)",
  );

  const stickyMedia = hubCss.match(
    /@media\s*\(min-width:\s*1141px\)\s*\{[^}]*\.mail-sticky-sidebar\s*\{[^}]*position:\s*sticky;/,
  );
  assert.ok(
    stickyMedia,
    "expected .mail-sticky-sidebar to remain scoped to @media (min-width: 1141px)",
  );
});

test("Triagem: cabeçalhos de grupo separam h3 estático de toggle recolhível sem aria-label conflitante e atualizam unidade sr-only", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const mkMsg = (id, subject, sender) => ({
    entryId: id,
    storeId: "mailcraft",
    account: "",
    senderName: sender,
    address: `${id}@exemplo.test`,
    subject,
    date: 0,
    unread: true,
    flagged: false,
    local: "",
  });
  const classified = [
    {
      message: mkMsg("c1", "Fatura de energia", "Energia"),
      category: "conta",
      recommend: "ler",
      reason: "Conta a pagar",
    },
    {
      message: mkMsg("p1", "Cupom 1", "Loja A"),
      category: "promocao",
      recommend: "apagar",
      reason: "Promoção",
    },
    {
      message: mkMsg("p2", "Cupom 2", "Loja B"),
      category: "promocao",
      recommend: "apagar",
      reason: "Promoção",
    },
  ];
  internals.invoke = async (cmd) => {
    if (cmd === "mail_triage") {
      return {
        settings: {
          autoSort: false,
          autoSortSince: null,
          banned: [],
          vip: [],
          rules: [],
        },
        journal: [],
        sent: [],
        today: { sorted: 0, junk: 0, important: 0 },
        windows: true,
        outlookOpen: false,
        backend: "mailcraft",
        classified,
      };
    }
    if (cmd === "mail_config_get") {
      return {
        backend: "mailcraft",
        mode: "control",
        host: "127.0.0.1",
        port: 7991,
        mcpCommand: "",
      };
    }
    if (cmd === "mail_act") return "Arquivado.";
    return undefined;
  };

  const page = root();
  await mailOverviewPage(page, makeCtx());
  await flush();

  const headings = page.find(".mail-triage-group-heading");
  assert.equal(headings.length, 2);
  for (const heading of headings) {
    assert.equal(heading.tagName, "H3");
  }

  // Grupo não recolhível (Contas a pagar): h3 estático sem botão, chevron ou aria-expanded.
  const contaHeading = headings.find((el) =>
    el.textContent.includes("Contas a pagar"),
  );
  assert.ok(contaHeading);
  assert.ok(contaHeading.classList.contains("is-static"));
  assert.equal(contaHeading.find("button").length, 0);
  assert.equal(contaHeading.find("svg").length, 0);
  assert.equal(contaHeading.getAttribute("aria-expanded"), null);
  assert.equal(contaHeading.getAttribute("aria-label"), null);
  assert.equal(contaHeading.textContent, "Contas a pagar 1 mensagem");

  // Grupo de baixo sinal (Promoções) sem filtro: button dentro de h3, sem aria-label e sem h3 aninhado.
  const promoHeading = headings.find((el) =>
    el.textContent.includes("Promoções"),
  );
  assert.ok(promoHeading);
  assert.equal(promoHeading.classList.contains("is-static"), false);
  const promoToggle = promoHeading.querySelector(".mail-triage-group-toggle");
  assert.ok(promoToggle);
  assert.equal(promoToggle.tagName, "BUTTON");
  assert.equal(promoToggle.parentElement, promoHeading);
  assert.equal(promoToggle.getAttribute("aria-expanded"), "false");
  assert.equal(promoToggle.getAttribute("aria-label"), null);
  assert.equal(promoToggle.find("h3").length, 0);
  assert.equal(promoToggle.find("svg").length, 1);
  assert.equal(promoToggle.textContent, "Promoções 2 mensagens");

  // Filtrar transforma até grupos de baixo sinal em cabeçalho estático; "Mostrar tudo" restaura o botão.
  const apagarTile = page
    .find("button")
    .find((b) => b.textContent.endsWith("recomendo apagar"));
  assert.ok(apagarTile);
  apagarTile.fire("click");
  await flush();
  const filteredPromoHeading = page.querySelector(".mail-triage-group-heading");
  assert.ok(filteredPromoHeading);
  assert.equal(filteredPromoHeading.tagName, "H3");
  assert.ok(filteredPromoHeading.classList.contains("is-static"));
  assert.equal(filteredPromoHeading.find("button").length, 0);
  assert.equal(filteredPromoHeading.find("svg").length, 0);
  assert.equal(filteredPromoHeading.getAttribute("aria-expanded"), null);

  page
    .find("button")
    .find((b) => b.textContent === "Mostrar tudo")
    .fire("click");
  await flush();

  const restoredToggle = page.querySelector(".mail-triage-group-toggle");
  assert.ok(restoredToggle);
  assert.equal(restoredToggle.tagName, "BUTTON");
  assert.equal(restoredToggle.parentElement?.tagName, "H3");
  assert.equal(restoredToggle.getAttribute("aria-expanded"), "false");
  assert.equal(restoredToggle.getAttribute("aria-label"), null);

  // Expandir Promoções e apagar as duas mensagens atualiza contador e unidade .sr-only (2 -> 1 mensagem -> 0 mensagens).
  restoredToggle.fire("click");
  await flush();
  const expandedToggle = page.querySelector(".mail-triage-group-toggle");
  assert.ok(expandedToggle);
  assert.equal(expandedToggle.tagName, "BUTTON");
  assert.equal(expandedToggle.parentElement?.tagName, "H3");
  assert.equal(expandedToggle.getAttribute("aria-expanded"), "true");
  const promoCount = expandedToggle.querySelector(".mail-chips-count");
  const promoUnit = expandedToggle.querySelector(".sr-only");
  assert.equal(promoCount?.textContent, "2");
  assert.equal(promoUnit?.textContent, " mensagens");

  const row1 = page.querySelector('[data-message-key="mailcraft/p1"]');
  const del1 = row1?.find("button").find((b) => b.textContent === "Apagar");
  assert.ok(del1);
  del1.fire("click");
  del1.fire("click");
  await flush();
  assert.equal(promoCount?.textContent, "1");
  assert.equal(promoUnit?.textContent, " mensagem");

  const row2 = page.querySelector('[data-message-key="mailcraft/p2"]');
  const del2 = row2?.find("button").find((b) => b.textContent === "Apagar");
  assert.ok(del2);
  del2.fire("click");
  del2.fire("click");
  await flush();
  assert.equal(promoCount?.textContent, "0");
  assert.equal(promoUnit?.textContent, " mensagens");
});
