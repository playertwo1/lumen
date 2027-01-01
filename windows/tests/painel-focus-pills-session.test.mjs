// Testes do controlador compartilhado de foco, pílulas e sessão no Painel Grande:
// - wireMasterList (roving tabindex + ArrowDown/ArrowUp/Home/End)
// - navegação por setas em Conversas, E-mails, Agentes e GitHub
// - atalhos `/` e `Ctrl+F` para focar `.pn-search` fora de inputs editáveis
// - preservação de foco por `data-focus-key` em `.pn-row` e `.pn-chip` após `draw()`
// - roteamento e feedback acessível de pílulas (GitHub, agente ocioso, reprodutores de mídia)
// - separação entre PainelNavState (preservado na sessão) e PainelPayloadState (limpo em setShown(false)) + Limpar filtros

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
const keyHandlers = [];
window.addEventListener = (type, fn) => {
  if (type === "keydown") keyHandlers.push(fn);
};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { wireMasterList } = await import("../src/views/a11y.ts");
const { buildPainel } = await import("../src/painel/painel.ts");
const { h } = await import("../src/views/dom.ts");
const { State } = await import("../src/core/state.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");

const originalInvoke = internals.invoke;

function fireWindowKey(init) {
  let prevented = false;
  let stopped = false;
  const event = {
    type: "keydown",
    key: "",
    code: "",
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    target: document.body,
    preventDefault() {
      prevented = true;
    },
    stopImmediatePropagation() {
      stopped = true;
    },
    stopPropagation() {
      stopped = true;
    },
    ...init,
  };
  for (const fn of [...keyHandlers]) {
    fn(event);
    if (stopped) break;
  }
  return { prevented, stopped };
}

function makeTask(over = {}) {
  return {
    id: "agent_codex",
    name: "Codex",
    color: "#2DD4BF",
    state: "working",
    stepIndex: 0,
    steps: ["Lê · main.rs"],
    source: "agent",
    isIntegration: false,
    sessionId: "sessao-sintetica",
    sessionCwd: "C:\\sintetico\\projeto-um",
    ...over,
  };
}

function makeCard(over = {}) {
  return {
    id: "card-1",
    kind: "conversa",
    column: "precisa",
    title: "Ana Sintetica",
    group: false,
    summary: "Quer o contrato até sexta.",
    summaryParts: [{ kind: "text", text: "Quer o contrato até sexta." }],
    sources: [],
    draft: null,
    draftExpiresAt: null,
    receipt: null,
    lastTs: 1_700_000_000_000,
    status: "ready",
    moveToken: "tok-1",
    mail: null,
    ...over,
  };
}

function makeMailCard(over = {}) {
  return makeCard({
    id: "mail-card-1",
    kind: "email",
    title: "Clara Fontes",
    summary: "Materiais da oficina",
    mail: { sender: "Clara Fontes", subject: "Materiais da oficina" },
    ...over,
  });
}

function ghInfo() {
  return {
    configured: true,
    loaded: true,
    error: null,
    data: {
      pulse: {
        login: "dev-sintetico",
        myPRs: [
          {
            id: "org/lumen#42",
            repo: "org/lumen",
            number: 42,
            title: "Ajustar foco do painel",
            isDraft: false,
            ci: "success",
            review: "approved",
            headSha: "abc",
            url: "https://github.com/org/lumen/pull/42",
          },
          {
            id: "org/lumen#43",
            repo: "org/lumen",
            number: 43,
            title: "Melhorar pílulas",
            isDraft: false,
            ci: "pending",
            review: "pending",
            headSha: "def",
            url: "https://github.com/org/lumen/pull/43",
          },
        ],
        toReview: [],
        mainCI: [],
      },
      stats: { total: 10, openPrs: 2, reviews: 0 },
      activity: { total: 10, weeks: [] },
    },
  };
}

function fakeRust(handlers = {}) {
  internals.invoke = (cmd, args) => {
    if (handlers[cmd]) return Promise.resolve(handlers[cmd](args));
    if (cmd === "painel_board")
      return Promise.resolve({ available: true, brain: "ok", cards: [] });
    if (cmd === "painel_mail_state") return Promise.resolve("ok");
    if (cmd === "painel_mail_body")
      return Promise.resolve({
        text: "Corpo confidencial sintético.",
        attachments: [],
      });
    if (cmd === "painel_messages")
      return Promise.resolve({
        messages: [
          {
            from: "Ana",
            text: "Mensagem privada sintética.",
            at: 1_700_000_000_000,
          },
        ],
        more: "",
      });
    if (cmd === "painel_wa_chats") return Promise.resolve([]);
    if (cmd === "whatsapp_ignored") return Promise.resolve([]);
    if (cmd === "ajudantes_propostas") return Promise.resolve([]);
    if (cmd === "tasks_list") return Promise.resolve([]);
    return Promise.resolve(null);
  };
}

function mount(t) {
  const prevTasks = State.tasks;
  const prevFocus = State.focusId;
  const prevIntegrations = { ...State.integrations };
  const prevActiveIntegrations = [...State.settings.activeIntegrations];
  const prevMode = State.mode;
  const prevView = State.view;
  const handlerCountBefore = keyHandlers.length;

  let closed = 0;
  const painel = buildPainel({
    closePainel: () => {
      closed++;
      painel.setShown(false);
    },
    showCardFor: () => {},
    openChat: () => {},
  });

  t.after(() => {
    painel.setShown(false);
    keyHandlers.length = handlerCountBefore;
    internals.invoke = originalInvoke;
    State.tasks = prevTasks;
    State.focusId = prevFocus;
    State.integrations = prevIntegrations;
    State.settings.activeIntegrations = prevActiveIntegrations;
    State.mode = prevMode;
    State.view = prevView;
  });

  return { painel, page: painel.el, closedCount: () => closed };
}

test("wireMasterList gerencia roving tabindex e teclas ArrowDown, ArrowUp, Home e End", () => {
  const list = h(
    "div",
    { class: "pn-rows" },
    h("button", {
      type: "button",
      class: "pn-row on",
      "aria-current": "true",
      text: "Linha 1",
    }),
    h("button", { type: "button", class: "pn-row", text: "Linha 2" }),
    h("button", { type: "button", class: "pn-row", text: "Linha 3" }),
  );
  wireMasterList({ list });
  const rows = list.find(".pn-row");

  assert.equal(rows[0].getAttribute("tabindex"), "0");
  assert.equal(rows[1].getAttribute("tabindex"), "-1");
  assert.equal(rows[2].getAttribute("tabindex"), "-1");

  rows[0].focus();
  rows[0].fire("keydown", { key: "ArrowDown" });
  assert.equal(document.activeElement, rows[1]);
  assert.equal(rows[1].getAttribute("tabindex"), "0");
  assert.equal(rows[0].getAttribute("tabindex"), "-1");

  rows[1].fire("keydown", { key: "End" });
  assert.equal(document.activeElement, rows[2]);
  assert.equal(rows[2].getAttribute("tabindex"), "0");

  rows[2].fire("keydown", { key: "Home" });
  assert.equal(document.activeElement, rows[0]);

  rows[0].fire("keydown", { key: "ArrowUp" });
  assert.equal(
    document.activeElement,
    rows[2],
    "ArrowUp dá a volta para a última linha",
  );
});

test("setas ArrowDown/ArrowUp navegam pelas linhas .pn-row e preservam foco após ativação nas quatro abas mestre-detalhe", async (t) => {
  setLanguage("pt-BR");
  const now = Date.now();
  fakeRust({
    painel_board: () => ({
      available: true,
      brain: "ok",
      cards: [
        makeCard({ id: "wa-1", title: "Ana Sintetica" }),
        makeCard({ id: "wa-2", title: "Bia Sintetica" }),
        makeMailCard({
          id: "em-1",
          title: "Clara Fontes",
          mail: { sender: "Clara Fontes", subject: "Materiais da oficina" },
          lastTs: now - 1000,
        }),
        makeMailCard({
          id: "em-2",
          title: "Davi Ramos",
          mail: { sender: "Davi Ramos", subject: "Revisão da pauta" },
          lastTs: now - 2000,
        }),
      ],
    }),
  });
  State.tasks = [
    makeTask({ id: "agent_codex", name: "Codex", state: "working" }),
    makeTask({ id: "agent_gemini", name: "Gemini", state: "working" }),
  ];
  State.integrations.integration_github = ghInfo();
  State.settings.activeIntegrations = ["integration_github"];

  const { painel, page } = mount(t);
  painel.setShown(true);
  await flush();

  for (const area of ["whatsapp", "email", "agentes", "github"]) {
    painel.select(area);
    await flush();
    const rows = page.find(".pn-row");
    assert.ok(
      rows.length >= 2,
      `${area}: precisa de pelo menos 2 linhas .pn-row`,
    );

    rows[0].focus();
    rows[0].fire("keydown", { key: "ArrowDown" });
    assert.equal(
      document.activeElement,
      rows[1],
      `${area}: ArrowDown move foco para a segunda linha`,
    );

    const expectedKey = rows[1].getAttribute("data-focus-key");
    assert.ok(expectedKey, `${area}: linha possui data-focus-key`);

    // Ativar a linha reconstrói o corpo via draw() e preserva document.activeElement
    rows[1].fire("click");
    await flush();
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      expectedKey,
      `${area}: foco preservado no controle .pn-row ativado após draw()`,
    );

    // ArrowUp volta para a primeira linha na árvore reconstruída
    const rebuiltRows = page.find(".pn-row");
    rebuiltRows[1].fire("keydown", { key: "ArrowUp" });
    assert.equal(
      document.activeElement,
      rebuiltRows[0],
      `${area}: ArrowUp retorna foco para a primeira linha`,
    );
  }
});

test("ativar chip .pn-chip em E-mails preserva o foco no chip após draw()", async (t) => {
  setLanguage("pt-BR");
  fakeRust({
    painel_board: () => ({
      available: true,
      brain: "ok",
      cards: [makeMailCard({ id: "em-1" })],
    }),
  });
  const { painel, page } = mount(t);
  painel.setShown(true);
  painel.select("email");
  await flush();

  const unreadChip = page
    .find(".pn-mail-filters")[0]
    .find("button")
    .find((b) => b.textContent === "Não lidas");
  assert.ok(unreadChip, "chip Não lidas existe");
  assert.equal(
    unreadChip.getAttribute("data-focus-key"),
    "mail:filter:naoLidas",
  );

  unreadChip.focus();
  unreadChip.fire("click");
  await flush();

  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "mail:filter:naoLidas",
    "foco permanece no chip Não lidas após draw()",
  );
  assert.ok(
    page.find(".pn-clear-filters").length === 1,
    "botão Limpar filtros aparece quando filtro Não lidas está ativo",
  );
});

test("atalho `Ctrl+F` foca `.pn-search` em Conversas, E-mails e GitHub, enquanto `/` sem modificador não rouba foco", async (t) => {
  setLanguage("pt-BR");
  fakeRust({
    painel_board: () => ({
      available: true,
      brain: "ok",
      cards: [makeCard({ id: "wa-1" }), makeMailCard({ id: "em-1" })],
    }),
  });
  State.integrations.integration_github = ghInfo();
  State.settings.activeIntegrations = ["integration_github"];

  const { painel, page } = mount(t);
  painel.setShown(true);
  await flush();

  for (const area of ["whatsapp", "email", "github"]) {
    painel.select(area);
    await flush();

    const search = page.find(".pn-search")[0];
    assert.ok(search, `${area}: possui campo .pn-search`);
    assert.equal(
      page.find(".pn-search-kbd")[0]?.textContent,
      "Ctrl+F",
      `${area}: exibe dica visual 'Ctrl+F'`,
    );

    // Barra simples '/' fora de input nunca rouba foco (WCAG 2.1.4)
    document.activeElement = document.body;
    const slashRes = fireWindowKey({ key: "/" });
    assert.equal(
      slashRes.prevented,
      false,
      `${area}: '/' sem modificador não chama preventDefault`,
    );
    assert.equal(
      document.activeElement,
      document.body,
      `${area}: '/' sem modificador não foca .pn-search`,
    );

    // Dentro de um campo editável, Ctrl+F não é interceptado
    const insideInput = fireWindowKey({
      key: "f",
      code: "KeyF",
      ctrlKey: true,
      target: search,
    });
    assert.equal(
      insideInput.prevented,
      false,
      `${area}: Ctrl+F não intercepta quando foco já está em input`,
    );

    document.activeElement = document.body;
    const ctrlFRes = fireWindowKey({ key: "f", code: "KeyF", ctrlKey: true });
    assert.equal(
      ctrlFRes.prevented,
      true,
      `${area}: Ctrl+F chama preventDefault`,
    );
    assert.equal(
      document.activeElement,
      search,
      `${area}: Ctrl+F foca .pn-search`,
    );
  }
});

test("pílulas do cabeçalho roteiam GitHub, avisam em agente ocioso e dão feedback explícito em mídia sem cliques silenciosos", async (t) => {
  setLanguage("pt-BR");
  fakeRust();
  State.integrations.integration_github = ghInfo();
  State.settings.activeIntegrations = ["integration_github"];
  State.tasks = [
    makeTask({
      id: "integration_github",
      name: "GitHub",
      source: "integration",
      isIntegration: true,
      state: "idle",
      steps: [],
      sessionId: null,
    }),
    makeTask({
      id: "agent_antigravity",
      name: "Antigravity",
      source: "agent",
      isIntegration: false,
      state: "idle",
      steps: [],
      sessionId: null,
      finalLine: null,
    }),
    makeTask({
      id: "integration_youtubemusic",
      name: "YouTube Music",
      source: "integration",
      isIntegration: true,
      state: "idle",
      steps: [],
      sessionId: null,
    }),
  ];
  State.focusId = "other_focus";

  const { painel, page } = mount(t);
  painel.setShown(true);
  await flush();

  const pills = page.find(".pn-pills")[0].find("button");
  const ghPill = pills.find((p) => p.textContent.includes("GitHub"));
  const idlePill = pills.find((p) => p.textContent.includes("Antigravity"));
  const mediaPill = pills.find((p) => p.textContent.includes("YouTube Music"));

  assert.ok(ghPill, "pílula GitHub renderizada");
  assert.ok(idlePill, "pílula Antigravity renderizada");
  assert.ok(mediaPill, "pílula YouTube Music renderizada");

  // Agente ocioso mostra estado Ocioso; mídia mostra estado informativo
  assert.ok(idlePill.classList.contains("pn-pill-idle"));
  assert.match(idlePill.textContent, /Ocioso/);
  assert.ok(mediaPill.classList.contains("pn-pill-info"));
  assert.equal(mediaPill.getAttribute("aria-disabled"), "true");

  // Clique em GitHub abre aba GitHub
  ghPill.fire("click");
  await flush();
  assert.equal(painel.area(), "github");

  // Clique em agente ocioso abre Agentes com aviso no flash
  idlePill.fire("click");
  await flush();
  assert.equal(painel.area(), "agentes");
  const flashEl = page.find(".pn-flash")[0];
  assert.match(flashEl.textContent, /Antigravity está ocioso/i);

  // Clique em pílula de mídia não falha silenciosamente
  mediaPill.fire("click");
  await flush();
  assert.match(flashEl.textContent, /YouTube Music/);
});

test("fechar com Escape limpa DOM e payloads sensíveis, e reabrir restaura aba, busca, filtro, seleção e Limpar filtros", async (t) => {
  setLanguage("pt-BR");
  const now = Date.now();
  let bodyCalls = 0;
  fakeRust({
    painel_board: () => ({
      available: true,
      brain: "ok",
      cards: [
        makeMailCard({
          id: "em-1",
          title: "Davi Ramos",
          mail: { sender: "Davi Ramos", subject: "Revisão da pauta" },
          lastTs: now - 1000,
        }),
      ],
    }),
    mail_detail: () => {
      bodyCalls++;
      return {
        text: "Segredo confidencial da oficina.",
        attachments: [],
      };
    },
    painel_mail_detail: () => {
      bodyCalls++;
      return {
        text: "Segredo confidencial da oficina.",
        attachments: [],
      };
    },
  });
  State.integrations.integration_mail = {
    configured: true,
    data: {
      messages: [
        {
          id: "m-unread-1",
          senderName: "Clara Fontes",
          address: "clara@sintetico.test",
          subject: "Materiais da oficina",
          date: now - 500,
          unread: true,
        },
      ],
    },
  };

  const { painel, page, closedCount } = mount(t);
  painel.setShown(true);
  painel.select("email");
  await flush();

  // Ativar filtro Não lidas, digitar busca e selecionar e-mail
  const unreadChip = page
    .find(".pn-mail-filters")[0]
    .find("button")
    .find((b) => b.textContent === "Não lidas");
  unreadChip.fire("click");
  await flush();

  const search = page.find(".pn-search")[0];
  search.value = "oficina";
  search.fire("input");

  const row = page.find(".pn-mail")[0];
  assert.ok(row, "e-mail filtrado visível");
  const selectedKey = row.getAttribute("data-focus-key");
  row.fire("click");
  await flush();
  assert.match(page.textContent, /Segredo confidencial da oficina/);
  assert.equal(bodyCalls, 1);

  // Fechar com Escape: DOM e cache limpos (regra de privacidade)
  fireWindowKey({ key: "Escape" });
  await flush();
  assert.equal(closedCount(), 1);
  assert.equal(page.querySelector("#pn-body").children.length, 0);
  assert.ok(!page.textContent.includes("Segredo confidencial da oficina"));

  // Reabrir: restaura aba E-mails, filtro Não lidas, busca "oficina", seleção e recarrega corpo do backend
  painel.setShown(true);
  await flush();
  assert.equal(painel.area(), "email");
  assert.equal(page.find(".pn-search")[0].value, "oficina");
  const restoredUnreadChip = page
    .find(".pn-mail-filters")[0]
    .find("button")
    .find((b) => b.textContent === "Não lidas");
  assert.equal(restoredUnreadChip.getAttribute("aria-pressed"), "true");
  assert.ok(
    page
      .find(".pn-mail")
      .some(
        (r) =>
          r.getAttribute("data-focus-key") === selectedKey &&
          r.classList.contains("on"),
      ),
    "seleção do e-mail restaurada ao reabrir",
  );
  assert.equal(
    bodyCalls,
    2,
    "corpo do e-mail recarregado do backend (não mantido em memória)",
  );
  assert.match(
    page.find(".pn-flash")[0].textContent,
    /Contexto restaurado em E-mails/,
  );

  // Limpar filtros zera busca e volta filtro para Todas
  const clearBtn = page.find(".pn-clear-filters")[0];
  assert.ok(clearBtn, "Limpar filtros disponível com filtros ativos");
  clearBtn.fire("click");
  await flush();
  assert.equal(page.find(".pn-search")[0].value, "");
  const allChip = page
    .find(".pn-mail-filters")[0]
    .find("button")
    .find((b) => b.textContent === "Todas");
  assert.equal(allChip.getAttribute("aria-pressed"), "true");
  assert.equal(page.find(".pn-clear-filters").length, 0);
});
