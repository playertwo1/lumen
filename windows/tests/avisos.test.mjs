// Avisos do Lumen pró-ativo (J6): a projeção pura e a página do Hub, com dados sintéticos. Quem decide
// o que avisar, quando e com que dose é o Rust (proativo/, com relógio falso); aqui se confere só o
// que a tela mostra e o que ela manda de volta, e que não há timer.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush, makeCtxFor } from "./helpers.mjs";
import { readFileSync } from "node:fs";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const avisos = await import("../src/core/avisos.ts");
const { avisosPage } = await import("../src/hub/pages/avisos.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);
setLanguage("pt-BR");

const waiting = {
  id: "espera:c1:m1",
  kind: "waiting",
  sub: "",
  atMs: 1,
  name: "Ana Sintetica",
  text: "Pode mandar o contrato?",
  hasDraft: true,
  promiseId: "",
};
const view = (extra = {}) => ({
  avisos: [waiting],
  held: [],
  promises: [
    {
      id: "pr-1",
      name: "Ana Sintetica",
      date: "2026-12-11",
      why: null,
      state: "open",
      said: "te envio o contrato dia 11",
      context: [{ who: "them", text: "Consegue o contrato?" }],
    },
    {
      id: "pr-2",
      name: "Bruno Sintetico",
      date: null,
      why: "semana",
      state: "open",
      said: "te mando sexta",
      context: [],
    },
    {
      id: "pr-3",
      name: "Caio Sintetico",
      date: "2026-12-01",
      why: null,
      state: "done",
      said: "feita",
      context: [],
    },
  ],
  chats: [{ chatId: "c1", name: "Ana Sintetica", hours: 4 }],
  quietStart: 22,
  quietEnd: 7,
  isQuiet: false,
  autoPaused: false,
  defaultHours: 4,
  groupHours: 2,
  brain: "ok",
  ...extra,
});

test("os rótulos dizem a conversa e a data, e o limite fica entre 1 e 72 h", () => {
  assert.equal(
    avisos.avisoTitle(waiting),
    "Ana Sintetica espera a sua resposta",
  );
  assert.equal(avisos.avisoNote(waiting), "Há um rascunho pronto no quadro.");
  assert.equal(
    avisos.avisoNote({ ...waiting, hasDraft: false }),
    "Ainda sem rascunho. Abra o quadro para ver o resumo.",
  );
  assert.equal(avisos.promiseWhen({ date: "2026-12-11" }), "11/12/2026");
  assert.equal(
    avisos.promiseWhen({ date: null }),
    "Sem data ainda: escolha uma",
  );
  assert.equal(avisos.clampHours(0), 1);
  assert.equal(avisos.clampHours(500), 72);
  assert.equal(avisos.clampHours(Number.NaN), 1);
  assert.equal(avisos.clampHours(6.4), 6);
  assert.equal(avisos.openPromises(view().promises).length, 2);
});

test("a ilha só recebe contagem: nem nome nem texto de conversa", () => {
  assert.equal(
    avisos.islandText({ waiting: 1, others: 0 }),
    "Lumen: uma conversa está esperando",
  );
  assert.equal(
    avisos.islandText({ waiting: 3, others: 0 }),
    "Lumen: 3 conversas estão esperando",
  );
  assert.equal(
    avisos.islandText({ waiting: 1, others: 2 }),
    "Lumen: 3 avisos novos",
  );
  assert.equal(
    avisos.islandText({ waiting: 0, others: 1 }),
    "Lumen: 1 avisos novos",
  );
  assert.equal(
    avisos.islandText({ waiting: 0, others: 2, source: "proativo" }),
    "Lumen: 2 avisos novos",
  );
  assert.equal(
    avisos.islandText({ waiting: 0, others: 1, source: "vigia" }),
    "Lumen: 1 aviso dos vigias",
  );
  assert.equal(
    avisos.islandText({ waiting: 0, others: 3, source: "vigia" }),
    "Lumen: 3 avisos dos vigias",
  );
});

test("a página mostra os avisos e as promessas abertas, e dispensar chama só o comando de dispensar", async () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_view") return view();
    if (cmd === "proativo_dismiss") return view({ avisos: [] });
    return undefined;
  };
  const page = root();
  await avisosPage(page, makeCtx());
  await flush();
  const text = page.textContent;
  assert.match(text, /Ana Sintetica espera a sua resposta/);
  assert.match(text, /Pode mandar o contrato\?/);
  assert.match(text, /te envio o contrato dia 11/);
  assert.match(text, /Sem data ainda: escolha uma/);
  assert.doesNotMatch(text, /Caio Sintetico/, "promessa feita não aparece");
  assert.deepEqual(
    calls.map((c) => c[0]),
    [
      "proativo_view",
      "prepared_actions_list",
      "proativo_silencio_estado",
      "proativo_previa",
      "proativo_permissoes",
    ],
    "abrir a página só lê (a visão, a fila Esperando você, o silêncio, a prévia e as permissões)",
  );
  page
    .find("button")
    .find((b) => b.textContent === "Dispensar")
    .fire("click");
  await flush();
  assert.equal(calls.at(-1)[0], "proativo_dismiss");
  assert.deepEqual(calls.at(-1)[1], { id: "espera:c1:m1" });
  internals.invoke = originalInvoke;
});

test("os ajustes mandam o silêncio e o limite; a promessa sem data só segue com a data escolhida", async () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    return view();
  };
  const page = root();
  await avisosPage(page, makeCtx());
  await flush();
  const dates = page
    .find("input")
    .filter((n) => n.getAttribute("type") === "date");
  assert.equal(dates.length, 2);
  const save = page
    .find("button")
    .filter((n) => n.textContent === "Salvar data");
  const before = calls.length;
  save[1].fire("click"); // a promessa sem data, sem escolher nenhuma data
  await flush();
  assert.equal(calls.length, before, "sem data escolhida nada é enviado");
  dates[1].value = "2026-12-12";
  save[1].fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_promise_date",
    { id: "pr-2", date: "2026-12-12" },
  ]);
  internals.invoke = originalInvoke;
});

test("não há timer na página nem no módulo puro (D10: 0 % de CPU com a ilha escondida)", () => {
  for (const file of ["../src/hub/pages/avisos.ts", "../src/core/avisos.ts"]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(
      src,
      /setInterval|setTimeout|requestAnimationFrame/,
      file,
    );
  }
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  assert.match(main, /proativo-aviso/);
});

test("J10.4: Virar tarefa abre o cartão com a data da promessa e só grava no clique", async () => {
  const originalInvoke = internals.invoke;
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "tasks_confirm_proposal")
      return { id: "t-1", text: args.input.text };
    return view();
  };
  const page = root();
  await avisosPage(page, makeCtx());
  await flush();
  const before = calls.length;
  page
    .find("button")
    .filter((b) => b.textContent === "Virar tarefa")[0]
    .fire("click");
  await flush();
  assert.equal(calls.length, before, "abrir o cartão não grava nada");
  const title = page
    .find("input")
    .find((n) => n.getAttribute("aria-label") === "Título da tarefa");
  assert.equal(title.value, "Cumprir promessa a Ana Sintetica");
  assert.ok(
    !title.value.includes("contrato"),
    "a frase da conversa não vai para o título",
  );
  const confirm = page
    .find("button")
    .find((b) => b.textContent === "Confirmar tarefa");
  confirm.fire("click");
  await flush();
  const saved = calls.filter(([c]) => c === "tasks_confirm_proposal");
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0][1].input, {
    text: "Cumprir promessa a Ana Sintetica",
    due_date: "2026-12-11",
  });
  internals.invoke = originalInvoke;
});

test("J10.4: promessa sem data vira rascunho sem data, sem adivinhar", () => {
  const draft = avisos.promiseTaskDraft({
    id: "p",
    name: "",
    date: null,
    why: "semana",
    state: "open",
    said: "sexta",
    context: [],
  });
  assert.deepEqual(draft, { title: "Cumprir promessa", date: null });
});

test("L-DU10: aviso de cobrança abre rascunho no quadro sem enviar e limite de dias fica entre 1 e 30", async () => {
  const followUp = {
    id: "cobrar:c1:m-out",
    kind: "followUp",
    sub: "",
    atMs: 2,
    name: "Ana Sintetica",
    text: "Conseguiu ver o orçamento?",
    hasDraft: false,
    promiseId: "",
  };
  assert.equal(
    avisos.avisoTitle(followUp),
    "Ana Sintetica ainda não respondeu",
  );
  assert.equal(
    avisos.avisoNote(followUp),
    "Prepare um rascunho de cobrança no quadro. Nada é enviado sem o seu clique.",
  );
  assert.equal(
    avisos.avisoNote({ ...followUp, hasDraft: true }),
    "Há um rascunho de cobrança pronto no quadro. Nada é enviado sem o seu clique.",
  );
  assert.equal(avisos.clampFollowupDays(0), 1);
  assert.equal(avisos.clampFollowupDays(99), 30);
  assert.equal(avisos.clampFollowupDays(Number.NaN), 3);

  const calls = [];
  const navigated = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_view")
      return view({
        avisos: [followUp],
        followupDays: 3,
        defaultFollowupDays: 3,
      });
    if (cmd === "proativo_followup_draft")
      return view({ avisos: [{ ...followUp, hasDraft: true }] });
    return view();
  };
  const page = root();
  const ctx = { ...makeCtx(), navigate: (id) => navigated.push(id) };
  await avisosPage(page, ctx);
  await flush();
  const cobrar = page.find("button").find((b) => b.textContent === "Cobrar");
  assert.ok(cobrar, "botão Cobrar presente no cartão FollowUp");
  cobrar.fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_followup_draft",
    { id: "cobrar:c1:m-out" },
  ]);
  assert.deepEqual(navigated, ["kanban"]);
  assert.equal(
    calls.some(([c]) => c.includes("approve") || c.includes("send")),
    false,
    "nunca envia mensagem ao clicar em Cobrar",
  );
  internals.invoke = originalInvoke;
});

test("sugestão de rotina cria proposta em memória e abre a página de Rotinas", async () => {
  const rotina = {
    id: "sug:rot-1234",
    kind: "suggestion",
    sub: "rotina",
    atMs: 3,
    name: "Ana Sintetica",
    text: "Bom dia! Segue o link da reunião semanal.",
    hasDraft: false,
    promiseId: "",
  };
  const calls = [];
  const navigated = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_view") return view({ avisos: [rotina] });
    if (cmd === "proativo_propose_routine") return view({ avisos: [rotina] });
    return view();
  };
  const page = root();
  const ctx = { ...makeCtx(), navigate: (id) => navigated.push(id) };
  await avisosPage(page, ctx);
  await flush();
  const criar = page
    .find("button")
    .find((b) => b.textContent === "Criar rotina");
  assert.ok(criar, "botão Criar rotina presente no cartão rotina");
  criar.fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_propose_routine",
    { id: "sug:rot-1234" },
  ]);
  assert.deepEqual(navigated, ["rotinas"]);
  internals.invoke = originalInvoke;
});

test("todos os 4 tipos de aviso oferecem Útil e Não foi útil", async () => {
  const calls = [];
  const allFour = [
    waiting,
    { ...waiting, id: "promessa:p1", kind: "promise", promiseId: "p1" },
    { ...waiting, id: "sug:agenda:e1", kind: "suggestion", sub: "agenda" },
    { ...waiting, id: "cota", kind: "quota", name: "", text: "" },
  ];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_view")
      return view({ avisos: allFour, autoPaused: true });
    if (cmd === "proativo_feedback")
      return view({ avisos: allFour, autoPaused: true });
    return undefined;
  };
  const page = root();
  await avisosPage(page, makeCtx());
  await flush();
  const utilButtons = page
    .find("button")
    .filter((b) => b.textContent === "Útil");
  const naoUtilButtons = page
    .find("button")
    .filter((b) => b.textContent === "Não foi útil");
  assert.equal(utilButtons.length, 4, "todos os 4 tipos têm Útil");
  assert.equal(naoUtilButtons.length, 4, "todos os 4 tipos têm Não foi útil");

  utilButtons[0].fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_feedback",
    { id: "espera:c1:m1", action: "useful" },
  ]);

  naoUtilButtons[3].fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_feedback",
    { id: "cota", action: "notUseful" },
  ]);
  internals.invoke = originalInvoke;
});

test("O3 e O4: rótulos de pausa automática, lista de segurados com Avisar agora e faixa pausada com Religar", async () => {
  const pausedAviso = {
    id: "pausa-auto",
    kind: "autoPaused",
    sub: "",
    atMs: 2,
    name: "",
    text: "",
    hasDraft: false,
    promiseId: "",
  };
  assert.equal(avisos.avisoTitle(pausedAviso), "Avisos pausados");
  assert.equal(
    avisos.avisoNote(pausedAviso),
    "Parei de avisar porque nada foi aberto nos últimos 5 dias. Religar?",
  );

  const heldItem = {
    id: "sug:agenda:ev-7",
    kind: "suggestion",
    sub: "agenda",
    atMs: 3,
    name: "",
    text: "",
    hasDraft: false,
    promiseId: "",
  };
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_view")
      return view({
        avisos: [pausedAviso],
        held: [heldItem],
        autoPaused: true,
      });
    if (cmd === "proativo_release_held")
      return view({
        avisos: [pausedAviso, heldItem],
        held: [],
        autoPaused: true,
      });
    if (cmd === "proativo_resume")
      return view({ avisos: [heldItem], held: [], autoPaused: false });
    return undefined;
  };
  const page = root();
  await avisosPage(page, makeCtx());
  await flush();
  assert.match(page.textContent, /Avisos segurados/);
  assert.match(page.textContent, /Avisos pausados/);
  assert.match(
    page.textContent,
    /Parei de avisar porque nada foi aberto nos últimos 5 dias\. Religar\?/,
  );

  const notifyNow = page
    .find("button")
    .find((b) => b.textContent === "Avisar agora");
  assert.ok(notifyNow, "botão Avisar agora presente");
  notifyNow.fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_release_held",
    { id: "sug:agenda:ev-7" },
  ]);

  const resumeBtn = page
    .find("button")
    .find((b) => b.textContent === "Religar");
  assert.ok(resumeBtn, "botão Religar presente");
  resumeBtn.fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), ["proativo_resume", {}]);
  assert.ok(
    !page.find("button").some((b) => b.textContent === "Religar"),
    "faixa de pausa some após religar",
  );
  internals.invoke = originalInvoke;
});

test("ruleSentence gera frases em pt-BR para cada tipo de regra aprendida", () => {
  assert.equal(
    avisos.ruleSentence({
      id: "rl-1",
      kind: "muteChat",
      name: "Ana Sintetica",
    }),
    "Não avisar mais sobre a conversa com Ana Sintetica",
  );
  assert.equal(
    avisos.ruleSentence({ id: "rl-2", kind: "muteChat", name: "" }),
    "Não avisar mais sobre uma conversa silenciada",
  );
  assert.equal(
    avisos.ruleSentence({
      id: "rl-3",
      kind: "muteSuggestionAgenda",
      name: "",
    }),
    "Não avisar mais sobre sugestões de agenda",
  );
  assert.equal(
    avisos.ruleSentence({
      id: "rl-4",
      kind: "muteSuggestionRotina",
      name: "",
    }),
    "Não avisar mais sobre sugestões de rotina",
  );
});

test("botões Útil e Não foi útil enviam feedback, abrem escolhas inline e não mostram painel de números", async () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_view") return view({ rules: [] });
    if (cmd === "proativo_feedback" && args.action === "useful")
      return view({ avisos: [], rules: [] });
    if (cmd === "proativo_feedback" && args.action === "muteChat")
      return view({
        avisos: [],
        rules: [{ id: "rl-1", kind: "muteChat", name: "Ana Sintetica" }],
      });
    if (cmd === "proativo_feedback" && args.action === "waitMore")
      return view({
        avisos: [],
        chats: [{ chatId: "c1", name: "Ana Sintetica", hours: 8 }],
        rules: [],
      });
    return view();
  };

  // Cenário 1: clicar em "Útil" dispensa sem criar regra e sem exibir estatísticas.
  const page1 = root();
  await avisosPage(page1, makeCtx());
  await flush();
  page1
    .find("button")
    .find((b) => b.textContent === "Útil")
    .fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_feedback",
    { id: "espera:c1:m1", action: "useful" },
  ]);
  assert.doesNotMatch(
    page1.textContent,
    /O que o Lumen aprendeu/,
    "regras aprendidas ficam em Geral",
  );

  // Cenário 2: clicar em "Não foi útil" num aviso waiting mostra as duas escolhas inline.
  const page2 = root();
  await avisosPage(page2, makeCtx());
  await flush();
  page2
    .find("button")
    .find((b) => b.textContent === "Não foi útil")
    .fire("click");
  await flush();
  const muteBtn = page2
    .find("button")
    .find((b) => b.textContent === "Não avisar mais sobre esta conversa");
  const waitBtn = page2
    .find("button")
    .find((b) => b.textContent === "Esperar mais antes de avisar");
  assert.ok(muteBtn, "mostra opção de silenciar a conversa");
  assert.ok(waitBtn, "mostra opção de esperar mais");
  muteBtn.fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_feedback",
    { id: "espera:c1:m1", action: "muteChat" },
  ]);
  assert.match(
    page2.textContent,
    /Gerencie a memória pessoal e as regras aprendidas em Geral\./,
  );

  // Cenário 3: "Esperar mais antes de avisar" envia waitMore e atualiza o limite em Ajustes.
  const page3 = root();
  await avisosPage(page3, makeCtx());
  await flush();
  page3
    .find("button")
    .find((b) => b.textContent === "Não foi útil")
    .fire("click");
  await flush();
  page3
    .find("button")
    .find((b) => b.textContent === "Esperar mais antes de avisar")
    .fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_feedback",
    { id: "espera:c1:m1", action: "waitMore" },
  ]);
  const limitInput = page3
    .find("input")
    .find((n) => n.getAttribute("type") === "number");
  assert.equal(limitInput.getAttribute("value"), "8");
  internals.invoke = originalInvoke;
});

test("Não foi útil em sugestões oferece suprimir agenda ou rotina, e regras aprendidas ficam em Geral", async () => {
  const calls = [];
  const agendaSug = {
    id: "sug:agenda:ev-1",
    kind: "suggestion",
    sub: "agenda",
    atMs: 2,
    name: "",
    text: "",
    hasDraft: false,
    promiseId: "",
  };
  const rotinaSug = {
    id: "sug:rep:abc",
    kind: "suggestion",
    sub: "rotina",
    atMs: 1,
    name: "Ana Sintetica",
    text: "Bom dia! Segue o link da reunião semanal.",
    hasDraft: false,
    promiseId: "",
  };
  let activeRules = [
    { id: "rl-chat", kind: "muteChat", name: "Ana Sintetica" },
    { id: "rl-agenda", kind: "muteSuggestionAgenda", name: "" },
  ];
  let currentAvisos = [agendaSug, rotinaSug];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_view")
      return view({
        avisos: currentAvisos,
        rules: activeRules,
      });
    if (cmd === "proativo_feedback") {
      currentAvisos = [rotinaSug];
      return view({ avisos: currentAvisos, rules: activeRules });
    }
    if (cmd === "proativo_apagar_regra") {
      activeRules = activeRules.filter((r) => r.id !== args.id);
      return activeRules;
    }
    return view();
  };

  const page = root();
  await avisosPage(page, makeCtx());
  await flush();
  assert.doesNotMatch(
    page.textContent,
    /O que o Lumen aprendeu/,
    "regras aprendidas não ficam mais em Avisos",
  );
  assert.match(
    page.textContent,
    /Gerencie a memória pessoal e as regras aprendidas em Geral\./,
  );

  // Clica em "Não foi útil" na sugestão de agenda e escolhe suprimir agenda.
  const notUsefulButtons = page
    .find("button")
    .filter((b) => b.textContent === "Não foi útil");
  notUsefulButtons[0].fire("click");
  await flush();
  const muteAgenda = page
    .find("button")
    .find((b) => b.textContent === "Não avisar mais sobre sugestões de agenda");
  assert.ok(muteAgenda);
  muteAgenda.fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_feedback",
    { id: "sug:agenda:ev-1", action: "muteSuggestion" },
  ]);

  // Verifica que Avisos coloca triagem antes de Silêncio e prévia e tem apenas um controle de horário de silêncio.
  const htmlText = page.textContent;
  assert.ok(
    htmlText.indexOf("Avisos") <
      htmlText.indexOf("Como os avisos chegariam agora"),
    "triagem aparece antes da prévia",
  );
  assert.ok(
    page.find(".av-secondary-drawer").length === 1,
    "silêncio e prévia ficam dentro de um painel recolhível secundário",
  );
  assert.equal(
    calls.filter(([c]) => c === "proativo_set_quiet").length,
    0,
    "não usa mais o controle legado proativo_set_quiet",
  );
  internals.invoke = originalInvoke;
});

test("Não foi útil em followUp abre menu inline com silenciar conversa, apenas este aviso e cancelar", async () => {
  const followUp = {
    id: "cobrar:c2:m-out",
    kind: "followUp",
    sub: "",
    atMs: 2,
    name: "Bruno Sintetico",
    text: "Conseguiu revisar o orçamento que enviei?",
    hasDraft: false,
    promiseId: "",
  };
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_view") return view({ avisos: [followUp], rules: [] });
    if (cmd === "proativo_feedback" && args.action === "muteChat")
      return view({
        avisos: [],
        rules: [{ id: "rl-bruno", kind: "muteChat", name: "Bruno Sintetico" }],
      });
    if (cmd === "proativo_feedback" && args.action === "notUseful")
      return view({ avisos: [], rules: [] });
    return view();
  };

  // Cenário 1: abrir menu e clicar em Cancelar fecha o menu sem enviar IPC.
  const page1 = root();
  await avisosPage(page1, makeCtx());
  await flush();
  const callsAfterLoad = calls.length;
  page1
    .find("button")
    .find((b) => b.textContent === "Não foi útil")
    .fire("click");
  await flush();
  assert.equal(calls.length, callsAfterLoad, "abrir o menu não envia IPC");
  assert.ok(
    page1
      .find("button")
      .find((b) => b.textContent === "Não avisar mais sobre esta conversa"),
    "oferece silenciar a conversa",
  );
  assert.ok(
    page1.find("button").find((b) => b.textContent === "Apenas este aviso"),
    "oferece apenas este aviso",
  );
  const cancelBtn = page1
    .find("button")
    .find((b) => b.textContent === "Cancelar");
  assert.ok(cancelBtn, "oferece cancelar");
  cancelBtn.fire("click");
  await flush();
  assert.equal(calls.length, callsAfterLoad, "cancelar não envia IPC");
  assert.equal(
    page1.find("button").find((b) => b.textContent === "Apenas este aviso"),
    undefined,
    "menu fecha após cancelar",
  );

  // Cenário 2: escolher "Não avisar mais sobre esta conversa" envia muteChat.
  page1
    .find("button")
    .find((b) => b.textContent === "Não foi útil")
    .fire("click");
  await flush();
  page1
    .find("button")
    .find((b) => b.textContent === "Não avisar mais sobre esta conversa")
    .fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_feedback",
    { id: "cobrar:c2:m-out", action: "muteChat" },
  ]);

  // Cenário 3: escolher "Apenas este aviso" envia notUseful.
  const page2 = root();
  await avisosPage(page2, makeCtx());
  await flush();
  page2
    .find("button")
    .find((b) => b.textContent === "Não foi útil")
    .fire("click");
  await flush();
  page2
    .find("button")
    .find((b) => b.textContent === "Apenas este aviso")
    .fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "proativo_feedback",
    { id: "cobrar:c2:m-out", action: "notUseful" },
  ]);
  internals.invoke = originalInvoke;
});

test("botões Abrir o quadro e Abrir a Agenda registram clicou antes de navegar", async () => {
  const events = [];
  const agendaSug = {
    id: "sug:agenda:ev-2",
    kind: "suggestion",
    sub: "agenda",
    atMs: 2,
    name: "",
    text: "",
    hasDraft: false,
    promiseId: "",
  };
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    events.push(["invoke", cmd, args]);
    if (cmd === "proativo_view") return view({ avisos: [waiting, agendaSug] });
    return undefined;
  };
  const page = root();
  const ctx = {
    ...makeCtx(),
    navigate: (id) => events.push(["navigate", id]),
  };
  await avisosPage(page, ctx);
  await flush();

  const openBoard = page
    .find("button")
    .find((b) => b.textContent === "Abrir o quadro");
  assert.ok(openBoard, "botão Abrir o quadro presente no aviso waiting");
  openBoard.fire("click");
  await flush();

  const openAgenda = page
    .find("button")
    .find((b) => b.textContent === "Abrir a Agenda");
  assert.ok(openAgenda, "botão Abrir a Agenda presente na sugestão de agenda");
  openAgenda.fire("click");
  await flush();

  const boardIdx = events.findIndex(
    (e) => e[0] === "navigate" && e[1] === "kanban",
  );
  const boardRegIdx = events.findIndex(
    (e) =>
      e[0] === "invoke" &&
      e[1] === "proativo_registrar" &&
      e[2]?.alertType === "waiting" &&
      e[2]?.outcome === "clicou",
  );
  assert.ok(boardRegIdx >= 0, "registrou clicou para waiting");
  assert.ok(
    boardIdx > boardRegIdx,
    "registrou clicou antes de navegar ao kanban",
  );

  const agendaIdx = events.findIndex(
    (e) => e[0] === "navigate" && e[1] === "agenda",
  );
  const agendaRegIdx = events.findIndex(
    (e) =>
      e[0] === "invoke" &&
      e[1] === "proativo_registrar" &&
      e[2]?.alertType === "suggestion" &&
      e[2]?.outcome === "clicou",
  );
  assert.ok(agendaRegIdx >= 0, "registrou clicou para suggestion");
  assert.ok(
    agendaIdx > agendaRegIdx,
    "registrou clicou antes de navegar à agenda",
  );
  internals.invoke = originalInvoke;
});

test("islandText mostra em rotinas só o nome e se concluiu ou falhou, nunca a prévia", () => {
  assert.equal(
    avisos.islandText({
      waiting: 0,
      others: 1,
      source: "routine",
      routineName: "Manhã",
      routineFailure: false,
    }),
    'Rotina "Manhã" concluída.',
  );
  assert.equal(
    avisos.islandText({
      waiting: 0,
      others: 1,
      source: "routine",
      routineName: "Backup",
      routineFailure: true,
    }),
    'Rotina "Backup" falhou.',
  );
  assert.equal(
    avisos.islandText({ waiting: 0, others: 3, source: "routine" }),
    "Lumen: 3 avisos de rotinas",
  );
  assert.equal(
    avisos.islandText({ waiting: 0, others: 1, source: "routine" }),
    "Lumen: aviso de rotina",
  );
});

test("promise-focus rola até o cartão da promessa aberta e move o foco para ele; quando ausente, cai no topo de Avisos", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "proativo_view") return view();
    return undefined;
  };
  const page = root();
  const ctx = makeCtx();
  await avisosPage(page, ctx);
  await flush();

  const targetCard = page.querySelector('[data-promise-id="pr-2"]');
  assert.ok(
    targetCard,
    "cartão da promessa aberta pr-2 deve ter data-promise-id",
  );
  let scrolledCard = false;
  let focusedCard = false;
  targetCard.scrollIntoView = () => {
    scrolledCard = true;
  };
  targetCard.focus = () => {
    focusedCard = true;
  };

  emit("promise-focus", "pr-2");
  await flush();
  assert.equal(scrolledCard, true, "rola até o cartão da promessa");
  assert.equal(focusedCard, true, "move o foco do teclado para o cartão");

  // Quando a promessa não está mais aberta (ex.: pr-3 concluída), cai para o topo de Avisos.
  let scrolledTop = false;
  const heroEl = page.firstElementChild;
  heroEl.scrollIntoView = () => {
    scrolledTop = true;
  };

  emit("promise-focus", "pr-3");
  await flush();
  assert.equal(scrolledTop, true, "rola para o topo de Avisos no fallback");
  assert.equal(
    document.activeElement?.textContent,
    "Avisos",
    "move o foco para o topo de Avisos no fallback",
  );
  ctx.onLeave?.();
});

test("followUp de e-mail não navega para kanban e mostra confirmação de rascunho pessoal", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const emailFollowUp = {
    id: "em-follow:em-abc123",
    kind: "followUp",
    sub: "",
    atMs: 2,
    name: "Carla Sintética",
    text: "Proposta revisada — enviado há 4 dias",
    hasDraft: true,
    promiseId: "",
    channel: "email",
  };
  const calls = [];
  const navigated = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_view")
      return view({ avisos: [emailFollowUp], promises: [] });
    if (cmd === "proativo_followup_draft")
      return view({ avisos: [], promises: [] });
    if (cmd === "prepared_actions_list") return [];
    return view();
  };
  const page = root();
  const ctx = { ...makeCtx(), navigate: (id) => navigated.push(id) };
  await avisosPage(page, ctx);
  await flush();

  const cobrar = page.find("button").find((b) => b.textContent === "Cobrar");
  assert.ok(cobrar, "botão Cobrar presente no cartão FollowUp de e-mail");
  cobrar.fire("click");
  await flush();

  assert.ok(
    calls.some(
      ([cmd, args]) =>
        cmd === "proativo_followup_draft" && args?.id === "em-follow:em-abc123",
    ),
    "dispara proativo_followup_draft para aviso de e-mail",
  );
  assert.deepEqual(navigated, [], "não deve navegar para kanban em e-mail");
  assert.ok(
    page.textContent.includes(
      "Rascunho salvo na sua conta pessoal para revisão. Nada foi enviado.",
    ),
    "mostra confirmação de rascunho salvo na conta pessoal",
  );
  ctx.onLeave?.();
});

test("promessa de e-mail pula kanban e mostra feedback de e-mail; promessa de WhatsApp mantém kanban", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const emailPromise = {
    id: "pr-em-1",
    name: "Bruno Sintético",
    date: "2026-12-12",
    why: null,
    state: "open",
    said: "Envio o contrato amanhã.",
    context: [{ who: "me", text: "Assunto: Contrato Q4" }],
    channel: "email",
  };
  const waPromise = {
    id: "pr-wa-1",
    name: "Ana Sintética",
    date: null,
    why: null,
    state: "open",
    said: "Te mando o resumo hoje.",
    context: [],
    channel: "whatsapp",
  };
  const calls = [];
  const navigated = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_view")
      return view({ avisos: [], promises: [emailPromise, waPromise] });
    if (cmd === "proativo_promise_prepare_reply")
      return view({ avisos: [], promises: [emailPromise, waPromise] });
    if (cmd === "prepared_actions_list") return [];
    return view();
  };
  const page = root();
  const ctx = { ...makeCtx(), navigate: (id) => navigated.push(id) };
  await avisosPage(page, ctx);
  await flush();

  const emailCard = page.querySelector('[data-promise-id="pr-em-1"]');
  const emailReplyBtn = emailCard
    .find("button")
    .find((b) => b.textContent === "Preparar resposta");
  assert.ok(
    emailReplyBtn,
    "botão Preparar resposta presente na promessa de e-mail",
  );
  emailReplyBtn.fire("click");
  await flush();

  assert.ok(
    calls.some(
      ([cmd, args]) =>
        cmd === "proativo_promise_prepare_reply" && args?.id === "pr-em-1",
    ),
  );
  assert.deepEqual(navigated, [], "promessa de e-mail não navega para kanban");
  assert.ok(
    page.textContent.includes(
      "Rascunho salvo na sua conta pessoal para revisão. Nada foi enviado.",
    ),
    "mostra feedback de rascunho pessoal para promessa de e-mail",
  );

  const waCard = page.querySelector('[data-promise-id="pr-wa-1"]');
  const waReplyBtn = waCard
    .find("button")
    .find((b) => b.textContent === "Preparar resposta");
  assert.ok(
    waReplyBtn,
    "botão Preparar resposta presente na promessa de WhatsApp",
  );
  waReplyBtn.fire("click");
  await flush();

  assert.deepEqual(
    navigated,
    ["kanban"],
    "promessa de WhatsApp continua navegando para kanban",
  );
  assert.ok(
    page.textContent.includes(
      "Rascunho preparado para aprovação no Quadro de conversas. Nada foi enviado.",
    ),
    "mostra feedback de Quadro de conversas para promessa de WhatsApp",
  );
  ctx.onLeave?.();
});

test("noticeCard exibe botão primário para aviso de promessa e foca o cartão correspondente", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const calls = [];
  const promiseNotice = {
    id: "prom:pr-1",
    kind: "promise",
    sub: "",
    atMs: 2,
    name: "Ana Sintetica",
    text: "te envio o contrato dia 11",
    hasDraft: false,
    promiseId: "pr-1",
  };
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_view") return view({ avisos: [promiseNotice] });
    return undefined;
  };
  const page = root();
  const ctx = makeCtx();
  await avisosPage(page, ctx);
  await flush();

  const primaryBtn = page
    .find("button")
    .find(
      (b) => b.getAttribute("data-focus-key") === "aviso-prom:pr-1-primary",
    );
  assert.ok(primaryBtn, "aviso de promessa deve renderizar CTA primário");
  assert.equal(primaryBtn.textContent, "Ver promessa");

  const promiseCard = page.querySelector('[data-promise-id="pr-1"]');
  assert.ok(promiseCard, "cartão de promessa pr-1 deve existir");
  let focused = false;
  promiseCard.focus = () => {
    focused = true;
  };
  primaryBtn.fire("click");
  await flush();
  assert.equal(
    focused,
    true,
    "clicar em Ver promessa foca o cartão da promessa",
  );
  assert.ok(
    calls.some(
      ([cmd, args]) =>
        cmd === "proativo_registrar" &&
        args?.alertType === "promise" &&
        args?.outcome === "clicou",
    ),
    "registra clique de promessa na política",
  );
  ctx.onLeave?.();
});

test("avisos já presentes como cartões pendentes em Esperando você são deduplicados da lista passiva", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const agendaNotice = {
    id: "sug:agenda:ev-1111222233334444",
    kind: "suggestion",
    sub: "agenda",
    atMs: 3,
    name: "",
    text: "",
    hasDraft: false,
    promiseId: "",
  };
  const queuedWaiting = {
    id: "pa-w1",
    source: "daily_briefing",
    kind: "whats_app_approval_draft",
    title: "Responder Ana Sintetica",
    context: "“Pode mandar o contrato?”",
    actionLabel: "Preparar resposta",
    state: "awaiting",
    quotaState: "ready",
    createdAtMs: Date.now() - 10_000,
    expiresAtMs: Date.now() + 86_400_000,
    decisionToken: "tok-w1",
    draftPreview: "Envio ainda hoje!",
    draftFull: "Envio ainda hoje!",
    taskDraft: null,
    sourceNoticeId: "espera:c1:m1",
    receipt: null,
  };
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "proativo_view")
      return view({ avisos: [waiting, agendaNotice] });
    if (cmd === "prepared_actions_list") return [queuedWaiting];
    return undefined;
  };
  const page = root();
  const ctx = makeCtx();
  await avisosPage(page, ctx);
  await flush();

  const openBoardPassive = page
    .find("button")
    .find(
      (b) => b.getAttribute("data-focus-key") === "aviso-espera:c1:m1-primary",
    );
  assert.equal(
    openBoardPassive,
    undefined,
    "aviso waiting já na fila Esperando você não duplica botão passivo",
  );
  const preparedPrimary = page
    .find("button")
    .find((b) => b.getAttribute("data-focus-key") === "ev-primary-pa-w1");
  assert.ok(preparedPrimary, "cartão preparado aparece em Esperando você");
  const agendaPassive = page
    .find("button")
    .find(
      (b) =>
        b.getAttribute("data-focus-key") ===
        "aviso-sug:agenda:ev-1111222233334444-primary",
    );
  assert.ok(agendaPassive, "aviso fora da fila continua visível em Avisos");
  ctx.onLeave?.();
});
