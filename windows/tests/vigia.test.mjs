// Avisos do Lumen pró-ativo (J6): a projeção pura e a página do Hub, com dados sintéticos. Quem decide
// o que avisar, quando e com que dose é o Rust (proativo/, com relógio falso); aqui se confere só o
// que a tela mostra e o que ela manda de volta, e que não há timer.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush, makeCtxFor } from "./helpers.mjs";
import { readFileSync } from "node:fs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const vigia = await import("../src/core/vigia.ts");
const { resetSeenBriefs, vigiaPage } = await import(
  "../src/hub/pages/vigia.ts"
);
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);
setLanguage("pt-BR");

const watcher = (extra = {}) => ({
  id: "v1",
  kind: "ci",
  target: "dono/repo",
  targetId: "dono/repo",
  intervalMin: 10,
  enabled: true,
  offByFailures: false,
  failures: 0,
  nextMs: 0,
  ci: { state: "unknown", sha: "abc1234", workflow: "CI sintético" },
  history: [{ atMs: 1000, result: "unknown" }],
  ...extra,
});
const view = (extra = {}) => ({
  summaryOn: false,
  summaryHour: 8,
  summaryMin: 0,
  summaryDay: "",
  beforeOn: false,
  ownChat: true,
  vigias: [watcher()],
  chats: [{ chatId: "c1", name: "Ana Sintetica" }],
  recent: [],
  latestSummary: null,
  recentAlerts: [],
  recentBefores: [],
  maxVigias: 12,
  minInterval: 1,
  maxInterval: 1440,
  defaults: { message: 5, mail: 5, ci: 10, taskToday: 30, quota: 15 },
  running: true,
  ...extra,
});

test("os rótulos: CI desconhecido nunca diz que passou, e o alvo é conferido", () => {
  assert.equal(
    vigia.ciLabel({ state: "unknown", sha: "", workflow: "" }),
    "Última execução desconhecida: não foi possível ler",
  );
  assert.equal(
    vigia.ciLabel({ state: "passed", sha: "", workflow: "" }),
    "Última execução passou",
  );
  assert.equal(
    vigia.ciDetail({ state: "failed", sha: "abc1234", workflow: "CI" }),
    "Commit abc1234, workflow CI",
  );
  assert.equal(
    vigia.ciDetail({ state: "failed", sha: "", workflow: "CI" }),
    "",
  );
  assert.equal(vigia.timeLabel(7, 5), "07:05");
  assert.equal(vigia.clampInterval(0), 1);
  assert.equal(vigia.clampInterval(99999), 1440);
  assert.equal(vigia.clampInterval(Number.NaN), 1);
  assert.equal(vigia.targetError("ci", "dono/repo"), null);
  assert.notEqual(vigia.targetError("ci", "sem-barra"), null);
  assert.notEqual(vigia.targetError("mail", "a b"), null);
  assert.equal(vigia.targetError("quota", ""), null);
  assert.equal(
    vigia.failureNote(watcher({ offByFailures: true })),
    "Desligado depois de 10 falhas seguidas. Ligue para tentar de novo.",
  );
  assert.equal(
    vigia.failureNote(watcher({ failures: 3 })),
    "3 falhas seguidas",
  );
});

test("a página abre só lendo, mostra o commit e o workflow, e o histórico traz só hora e resultado", async () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_interesses") return { ativos: [], sugeridos: [] };
    return view();
  };
  const page = root();
  await vigiaPage(page, makeCtx());
  await flush();
  // A seção de interesses do radar também só lê ao abrir (vigia_interesses).
  assert.deepEqual(
    calls.map((c) => c[0]).sort(),
    ["vigia_interesses", "vigia_view"],
    "abrir a página só lê",
  );
  const text = page.textContent;
  assert.match(text, /Resumo e vigias|Resumo do dia/);
  assert.match(text, /Última execução desconhecida/);
  assert.match(text, /Commit abc1234, workflow CI sintético/);
  assert.match(text, /Não foi possível ler/);
  page
    .find("button")
    .find((b) => b.textContent === "Mandar o resumo agora")
    .fire("click");
  await flush();
  assert.equal(calls.at(-1)[0], "vigia_summary_now");
  internals.invoke = originalInvoke;
});

test("falha inicial em vigia_view mostra errorState no hub-state-slot e recupera ao tentar de novo", async () => {
  const calls = [];
  let attempt = 0;
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push(cmd);
    if (cmd === "vigia_interesses") return { ativos: [], sugeridos: [] };
    attempt++;
    if (attempt === 1) throw "Banco de vigias indisponível";
    return view();
  };
  const page = root();
  await vigiaPage(page, makeCtx());
  await flush();
  assert.deepEqual(
    calls.filter((c) => c === "vigia_view"),
    ["vigia_view"],
  );
  const layout = page.find(".vg-layout")[0];
  assert.ok(layout, "vg-layout presente");
  assert.equal(layout.hidden, true, "vg-layout fica oculto na falha inicial");
  const slot = page.find(".hub-state-slot")[0];
  assert.ok(slot, "hub-state-slot presente");
  const errCard = slot.find(".hub-state-error")[0];
  assert.ok(errCard, "errorState renderizado na falha inicial");
  assert.match(errCard.textContent, /Não foi possível carregar os vigias/);
  assert.match(errCard.textContent, /Banco de vigias indisponível/);
  const retryBtn = errCard
    .find("button")
    .find((b) => b.textContent === "Tentar de novo");
  assert.ok(retryBtn, "botão Tentar de novo presente");
  retryBtn.fire("click");
  await flush();
  assert.deepEqual(
    calls.filter((c) => c === "vigia_view"),
    ["vigia_view", "vigia_view"],
  );
  assert.equal(slot.find(".hub-state-error").length, 0);
  assert.equal(layout.hidden, false, "vg-layout aparece após recuperação");
  assert.match(page.textContent, /Resumo do dia/);
  internals.invoke = originalInvoke;
});

test("payload nulo em vigia_view oculta layout na falha inicial e mantém layout visível se já carregou", async () => {
  let attempt = 0;
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "vigia_interesses") return { ativos: [], sugeridos: [] };
    attempt++;
    if (attempt === 1) return null;
    if (attempt === 2) return view();
    return null;
  };
  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    const layout = page.find(".vg-layout")[0];
    const slot = page.find(".hub-state-slot")[0];
    assert.equal(
      layout.hidden,
      true,
      "layout oculto quando payload inicial é nulo",
    );
    const errCard = slot.find(".hub-state-error")[0];
    assert.ok(errCard, "errorState renderizado quando payload inicial é nulo");
    assert.match(errCard.textContent, /Não foi possível carregar os vigias/);

    // Recupera ao tentar de novo com um payload válido.
    errCard
      .find("button")
      .find((b) => b.textContent === "Tentar de novo")
      .fire("click");
    await flush();
    assert.equal(layout.hidden, false, "layout visível após recuperação");
    assert.equal(slot.find(".hub-state-error").length, 0);

    // Payload nulo em ação subsequente mantém layout visível e mostra erro no banner.
    page
      .find("button")
      .find((b) => b.textContent === "Mandar o resumo agora")
      .fire("click");
    await flush();
    assert.equal(
      layout.hidden,
      false,
      "layout permanece visível quando atualização subsequente retorna nulo",
    );
    assert.match(
      page.find(".ac-error")[0].textContent,
      /Não foi possível carregar os vigias/,
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("defaults ausente ou incompleto não lança erro no carregamento, troca de tipo ou criação de vigia", async () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_add") {
      return view({
        defaults: { message: Number.NaN },
        vigias: [
          watcher(),
          watcher({
            id: "v2",
            kind: args.kind,
            target: args.target,
            targetId: args.target,
            intervalMin: args.intervalMin,
            ci: null,
          }),
        ],
      });
    }
    return view({ defaults: null });
  };
  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    const layout = page.find(".vg-layout")[0];
    assert.equal(layout.hidden, false);

    const intervalInput = () =>
      page
        .find("input")
        .find(
          (el) => el.getAttribute("data-focus-key") === "vigia-add-interval",
        );
    const kindSelect = () =>
      page
        .find("select")
        .find((el) => el.getAttribute("data-focus-key") === "vigia-add-kind");

    assert.equal(
      intervalInput().getAttribute("value"),
      "5",
      "mantém intervalo inicial quando defaults é nulo",
    );

    // Ajusta o intervalo manualmente e troca o tipo de vigia com defaults ausente.
    intervalInput().value = "12";
    intervalInput().fire("change");
    kindSelect().value = "ci";
    kindSelect().fire("change");
    await flush();

    assert.equal(
      intervalInput().getAttribute("value"),
      "12",
      "preserva draft.interval ao trocar tipo sem defaults",
    );

    // Preenche alvo de CI e adiciona o vigia; resposta traz defaults sem a chave ci.
    const targetInput = page
      .find("input")
      .find((el) => el.getAttribute("data-focus-key") === "vigia-add-target");
    targetInput.value = "playertwo1/lumen";
    targetInput.fire("input");
    page
      .find("button")
      .find((b) => b.getAttribute("data-focus-key") === "vigia-add-submit")
      .fire("click");
    await flush();

    assert.deepEqual(calls.at(-1), [
      "vigia_add",
      { kind: "ci", target: "playertwo1/lumen", intervalMin: 12 },
    ]);
    assert.equal(
      intervalInput().getAttribute("value"),
      "12",
      "preserva intervalo finito após criação sem default para o tipo",
    );
    const resetTarget = page
      .find("input")
      .find((el) => el.getAttribute("data-focus-key") === "vigia-add-target");
    assert.equal(
      resetTarget.getAttribute("value"),
      "",
      "limpa o alvo após criar vigia",
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("vigia desligado por falhas mostra botão Reativar vigia que chama vigia_set_enabled", async () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_set_enabled") {
      return view({
        vigias: [watcher({ enabled: true, offByFailures: false, failures: 0 })],
      });
    }
    return view({
      vigias: [watcher({ enabled: false, offByFailures: true, failures: 10 })],
    });
  };
  const page = root();
  await vigiaPage(page, makeCtx());
  await flush();
  const reenable = page
    .find("button")
    .find((b) => b.textContent === "Reativar vigia");
  assert.ok(
    reenable,
    "botão Reativar vigia aparece quando offByFailures é true",
  );
  reenable.fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "vigia_set_enabled",
    { id: "v1", enabled: true },
  ]);
  assert.equal(
    page.find("button").find((b) => b.textContent === "Reativar vigia"),
    undefined,
    "botão some após reativar",
  );
  internals.invoke = originalInvoke;
});

test("não há timer na página nem no módulo puro (D10: 0 % de CPU sem vigia ligado)", () => {
  for (const file of ["../src/hub/pages/vigia.ts", "../src/core/vigia.ts"]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(
      src,
      /(?<![.\w])setInterval\(|setTimeout\(|requestAnimationFrame\(/,
      file,
    );
  }
});

test("com chat próprio desligado, o Hub exibe o resumo, avisos antes do compromisso e alertas em memória", async () => {
  const summaryNowPayload = {
    atMs: Date.UTC(2026, 11, 13, 11, 0),
    counts: {
      waiting: 2,
      tasksToday: 4,
      eventsToday: 3,
      mailUnread: 7,
      orbitOpen: 1,
      claudePct: 64,
      codexPct: 82,
      ciTotal: 2,
      ciFailed: 1,
      ciUnknown: 0,
      buildsOk: 5,
      buildsFailed: 1,
    },
  };
  let returnedSummary = null;
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "vigia_summary_now") returnedSummary = summaryNowPayload;
    return view({
      ownChat: false,
      latestSummary: returnedSummary,
      recentBefores: [
        {
          atMs: Date.UTC(2026, 11, 13, 13, 30),
          title: "Q3 budget review <script>alert(1)</script>",
          minutes: 30,
          chats: [],
          tasks: ["Finalize Q3 forecast sheet", "Review vendor renewal"],
          mails: [
            { sender: "Ana Silva", subject: "Updated Q3 budget numbers" },
          ],
          promises: 1,
        },
      ],
      recentAlerts: [
        {
          atMs: Date.UTC(2026, 11, 13, 14, 12),
          kind: "ci",
          repo: "playertwo1/lumen",
          sha: "a4c91e2",
          workflow: "CI",
        },
      ],
    });
  };
  const page = root();
  await vigiaPage(page, makeCtx());
  await flush();

  let text = page.textContent;
  assert.match(text, /Os resumos e avisos aparecem aqui no Hub/);
  assert.match(
    text,
    /Em 30 min: Q3 budget review <script>alert\(1\)<\/script>/,
  );
  assert.match(text, /Finalize Q3 forecast sheet/);
  assert.match(text, /Ana Silva · Updated Q3 budget numbers/);
  assert.match(
    text,
    /O CI falhou em playertwo1\/lumen \(commit a4c91e2, workflow CI\)/,
  );
  assert.equal(page.find("script").length, 0, "conteúdo nunca entra como HTML");

  page
    .find("button")
    .find((b) => b.textContent === "Mandar o resumo agora")
    .fire("click");
  await flush();

  text = page.textContent;
  assert.match(text, /Resumo do dia ·/);
  assert.match(text, /Claude 64% \/ ChatGPT 82%/);
  assert.match(text, /1 com falha de 2/);
  assert.match(text, /5 passaram \/ 1 falharam/);
  internals.invoke = originalInvoke;
});

test("card pré-reunião exibe Memória relacionada quando memoriaNotas tem itens e omite quando vazia", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "vigia_interesses") return { ativos: [], sugeridos: [] };
    return view({
      ownChat: false,
      recentBefores: [
        {
          atMs: Date.UTC(2026, 11, 13, 15, 0),
          title: "Alinhamento com Carla Mendes",
          minutes: 30,
          chats: [],
          tasks: [],
          mails: [],
          promises: 0,
          memoriaNotas: [
            "[declarado] Carla Mendes: prefere pauta curta de 15 min",
            "[observado] Projeto Orion: entrega sexta",
          ],
        },
        {
          atMs: Date.UTC(2026, 11, 13, 16, 0),
          title: "Reunião sem memória",
          minutes: 30,
          chats: [],
          tasks: [],
          mails: [],
          promises: 0,
          memoriaNotas: [],
        },
      ],
    });
  };
  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    const cards = page.find(".vg-card-before");
    assert.equal(cards.length, 2, "dois cards pré-reunião renderizados");

    const withMemory = cards[0].textContent;
    assert.match(withMemory, /Memória relacionada/);
    assert.match(
      withMemory,
      /\[declarado\] Carla Mendes: prefere pauta curta de 15 min/,
    );
    assert.match(withMemory, /\[observado\] Projeto Orion: entrega sexta/);
    assert.doesNotMatch(
      withMemory,
      /Nenhuma conversa, tarefa ou e-mail relacionado encontrado\./,
      "memoriaNotas conta para hasContext",
    );

    const withoutMemory = cards[1].textContent;
    assert.doesNotMatch(withoutMemory, /Memória relacionada/);
    assert.match(
      withoutMemory,
      /Nenhuma conversa, tarefa ou e-mail relacionado encontrado\./,
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("formatadores puros do resumo e alertas preservam fontes indisponíveis", () => {
  assert.equal(vigia.countValue(null), "Indisponível");
  assert.equal(vigia.countValue(0), "0");
  assert.equal(vigia.quotaSummaryValue(64.4, null), "Claude 64% / ChatGPT —");
  assert.equal(
    vigia.ciSummaryValue({
      waiting: null,
      tasksToday: null,
      eventsToday: null,
      mailUnread: null,
      orbitOpen: null,
      claudePct: null,
      codexPct: null,
      ciTotal: 2,
      ciFailed: 1,
      ciUnknown: 0,
      buildsOk: 0,
      buildsFailed: 0,
    }),
    "1 com falha de 2",
  );
  assert.equal(
    vigia.alertBriefText({
      atMs: 0,
      kind: "quota",
      repo: "",
      sha: "",
      workflow: "",
    }),
    "Cota abaixo de 20%",
  );
});

test("a ilha liga o aviso de vigia à página vigia do Hub", () => {
  const mainSrc = readFileSync(
    new URL("../src/main.ts", import.meta.url),
    "utf8",
  );
  const bomDiaSrc = readFileSync(
    new URL("../src/core/bom-dia.ts", import.meta.url),
    "utf8",
  );
  const islandSrc = readFileSync(
    new URL("../src/island/island.ts", import.meta.url),
    "utf8",
  );
  assert.match(mainSrc, /handleProativoAviso\(/);
  assert.match(bomDiaSrc, /kind:\s*"hubPage",\s*page:\s*"vigia"/);
  assert.match(
    islandSrc,
    /case "hubPage":[\s\S]*openSettingsWindow\(action\.page\)/,
  );
});

test("edição inline preserva o id, valida alvo, usa targetId em message e oculta Editar em cota", async () => {
  const calls = [];
  let current = view({
    vigias: [
      watcher({
        id: "v-ci",
        kind: "ci",
        target: "dono/repo",
        targetId: "dono/repo",
      }),
      watcher({
        id: "v-msg",
        kind: "message",
        target: "Ana Sintetica",
        targetId: "0123456789abcdef",
        ci: null,
      }),
      watcher({
        id: "v-quota",
        kind: "quota",
        target: "",
        targetId: "",
        ci: null,
      }),
    ],
    chats: [
      { chatId: "0123456789abcdef", name: "Ana Sintetica" },
      { chatId: "fedcba9876543210", name: "Bruno Sintetico" },
    ],
  });
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_update") {
      current = view({
        ...current,
        vigias: current.vigias.map((w) =>
          w.id === args.id
            ? {
                ...w,
                target:
                  w.kind === "message"
                    ? (current.chats.find((c) => c.chatId === args.target)
                        ?.name ?? args.target)
                    : args.target,
                targetId: args.target,
              }
            : w,
        ),
      });
    }
    return current;
  };

  const page = root();
  await vigiaPage(page, makeCtx());
  await flush();

  const rows = page.find(".vg-watcher-row");
  assert.equal(rows.length, 3);
  // Quota não precisa de alvo: não mostra botão Editar, mas mostra Verificar agora.
  const quotaButtons = rows[2].find("button").map((b) => b.textContent);
  assert.ok(!quotaButtons.includes("Editar"));
  assert.ok(quotaButtons.includes("Verificar agora"));

  // Abre edição inline no vigia de CI.
  rows[0]
    .find("button")
    .find((b) => b.textContent === "Editar")
    .fire("click");
  await flush();

  const ciRow = page.find(".vg-watcher-row")[0];
  const input = ciRow.find(".vg-edit-input")[0];
  assert.equal(input.value, "dono/repo");

  // Alvo inválido mostra erro sem chamar o backend.
  input.value = "sem-barra";
  input.fire("input");
  ciRow
    .find("button")
    .find((b) => b.textContent === "Salvar")
    .fire("click");
  await flush();
  assert.equal(
    calls.filter((c) => c[0] === "vigia_update").length,
    0,
    "alvo inválido não chama vigia_update",
  );
  assert.match(page.find(".ac-error")[0].textContent, /dono\/repositório/i);

  // Salva alvo válido no lugar.
  input.value = "playertwo1/lumen";
  input.fire("input");
  ciRow
    .find("button")
    .find((b) => b.textContent === "Salvar")
    .fire("click");
  await flush();

  const updateCall = calls.find((c) => c[0] === "vigia_update");
  assert.deepEqual(updateCall, [
    "vigia_update",
    { id: "v-ci", target: "playertwo1/lumen" },
  ]);
  assert.equal(page.find(".vg-edit-row").length, 0);
  assert.match(
    page.find(".vg-watcher-row")[0].textContent,
    /playertwo1\/lumen/,
  );

  // Vigia de mensagem abre o select já no targetId (chat_id) e salva o novo chatId.
  page
    .find(".vg-watcher-row")[1]
    .find("button")
    .find((b) => b.textContent === "Editar")
    .fire("click");
  await flush();

  const msgSelect = page.find(".vg-watcher-row")[1].find("select")[0];
  assert.equal(msgSelect.value, "0123456789abcdef");
  msgSelect.value = "fedcba9876543210";
  msgSelect.fire("change");
  page
    .find(".vg-watcher-row")[1]
    .find("button")
    .find((b) => b.textContent === "Salvar")
    .fire("click");
  await flush();

  assert.deepEqual(calls.at(-1), [
    "vigia_update",
    { id: "v-msg", target: "fedcba9876543210" },
  ]);
  assert.match(page.find(".vg-watcher-row")[1].textContent, /Bruno Sintetico/);

  // Cancelar fecha a edição inline sem chamar o backend.
  page
    .find(".vg-watcher-row")[0]
    .find("button")
    .find((b) => b.textContent === "Editar")
    .fire("click");
  await flush();
  assert.equal(page.find(".vg-edit-row").length, 1);
  page
    .find(".vg-watcher-row")[0]
    .find("button")
    .find((b) => b.textContent === "Cancelar")
    .fire("click");
  await flush();
  assert.equal(page.find(".vg-edit-row").length, 0);

  internals.invoke = originalInvoke;
});

test("checagem manual chama vigia_check_now, desabilita o botão em voo e recupera após erro", async () => {
  const calls = [];
  let resolveCheck;
  let shouldFail = false;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_check_now") {
      return await new Promise((resolve, reject) => {
        resolveCheck = () => {
          if (shouldFail) reject("integrações pausadas");
          else
            resolve(
              view({
                vigias: [
                  watcher({
                    history: [{ atMs: 2000, result: "ok" }],
                  }),
                ],
              }),
            );
        };
      });
    }
    return view();
  };

  const page = root();
  await vigiaPage(page, makeCtx());
  await flush();

  const checkBtn = () =>
    page
      .find(".vg-watcher-row")[0]
      .find("button")
      .find((b) => b.textContent === "Verificar agora");

  checkBtn().fire("click");
  await flush();
  assert.equal(checkBtn().disabled, true);
  assert.equal(checkBtn().getAttribute("aria-busy"), "true");
  // Segundo clique enquanto em voo não dispara outra chamada.
  checkBtn().fire("click");
  assert.equal(calls.filter((c) => c[0] === "vigia_check_now").length, 1);

  resolveCheck();
  await flush();
  assert.equal(checkBtn().disabled, false);
  assert.match(page.textContent, /Conferido: nada de novo/);

  // Erro na checagem reabilita o botão e exibe o erro.
  shouldFail = true;
  checkBtn().fire("click");
  await flush();
  assert.equal(checkBtn().disabled, true);
  resolveCheck();
  await flush();
  assert.equal(checkBtn().disabled, false);
  assert.match(page.find(".ac-error")[0].textContent, /integrações pausadas/);

  internals.invoke = originalInvoke;
});

test("remover vigia exige confirmação inline com aviso do histórico e restaura foco ao cancelar", async () => {
  const calls = [];
  const w1 = watcher({ id: "v1", kind: "ci", target: "dono/repo-a" });
  const w2 = watcher({ id: "v2", kind: "ci", target: "dono/repo-b" });
  let current = [w1, w2];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_remove") {
      current = current.filter((x) => x.id !== args.id);
    }
    return view({ vigias: current });
  };
  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    const removeBtns = page
      .find("button")
      .filter((b) => b.textContent === "Remover vigia");
    assert.equal(removeBtns.length, 2);

    // Primeiro clique abre confirmação inline mencionando o vigia e o histórico de execuções.
    removeBtns[0].fire("click");
    await flush();
    assert.equal(calls.filter(([c]) => c === "vigia_remove").length, 0);
    let banners = page.find(".hub-confirm-banner");
    assert.equal(banners.length, 1);
    assert.equal(banners[0].getAttribute("role"), "alert");
    assert.match(banners[0].textContent, /dono\/repo-a/);
    assert.match(banners[0].textContent, /histórico de execuções/);
    const cancelBtn = banners[0]
      .find("button")
      .find((b) => b.textContent === "Cancelar");
    assert.equal(document.activeElement, cancelBtn);

    // Clicar em Cancelar fecha o banner e restaura o foco no botão original.
    cancelBtn.fire("click");
    assert.equal(page.find(".hub-confirm-banner").length, 0);
    assert.equal(document.activeElement, removeBtns[0]);
    assert.equal(calls.filter(([c]) => c === "vigia_remove").length, 0);

    // Abrir no primeiro e depois no segundo mantém apenas um banner aberto.
    removeBtns[0].fire("click");
    removeBtns[1].fire("click");
    banners = page.find(".hub-confirm-banner");
    assert.equal(banners.length, 1);
    assert.match(banners[0].textContent, /dono\/repo-b/);

    // Confirmar exclusão chama vigia_remove e atualiza a lista.
    banners[0]
      .find("button")
      .find((b) => b.textContent === "Confirmar exclusão")
      .fire("click");
    await flush();
    assert.deepEqual(calls.at(-1), ["vigia_remove", { id: "v2" }]);
    assert.doesNotMatch(page.textContent, /dono\/repo-b/);
    assert.match(page.textContent, /dono\/repo-a/);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("intervalos renderizam A cada antes do input e min depois, sem rótulos em memória", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    return view({
      vigias: [
        {
          id: "w1",
          kind: "ci",
          target: "playertwo1/lumen",
          intervalMin: 15,
          enabled: true,
          nextMs: null,
          failures: 0,
          lastError: null,
          ci: null,
          history: [],
        },
      ],
      recentBefores: [],
      recentAlerts: [],
      latestSummary: null,
    });
  };
  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    const intervalRows = [
      ...page.find(".vg-interval-group"),
      ...page.find(".av-actions"),
    ].filter((row) => row.children[0]?.textContent === "A cada");
    assert.equal(
      intervalRows.length,
      2,
      "watcher row and add form interval rows rendered",
    );
    for (const row of intervalRows) {
      const children = row.children;
      assert.equal(children[0].textContent, "A cada");
      assert.equal(children[1].tagName, "INPUT");
      assert.equal(children[2].textContent, "min");
    }
    assert.match(page.textContent, /Últimos resumos/);
    assert.match(page.textContent, /Nenhum resumo ainda/);
    assert.doesNotMatch(page.textContent, /em memória|in memory/i);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("abrir o Hub com resumos, compromissos e alertas não vistos registra clicou uma vez por timestamp", async () => {
  resetSeenBriefs();
  const recorded = [];
  let currentView = view({
    latestSummary: {
      atMs: 1_000,
      counts: {
        waiting: 1,
        tasksToday: 2,
        eventsToday: 1,
        mailUnread: 0,
        orbitOpen: 0,
        claudePct: 80,
        codexPct: 90,
        ciTotal: 1,
        ciFailed: 0,
        ciUnknown: 0,
        buildsOk: 1,
        buildsFailed: 0,
      },
    },
    recentBefores: [
      {
        atMs: 2_000,
        title: "Reunião sintética",
        minutes: 30,
        chats: [],
        tasks: [],
        mails: [],
        promises: 0,
      },
    ],
    recentAlerts: [
      {
        atMs: 3_000,
        kind: "quota",
        repo: "",
        sha: "",
        workflow: "",
      },
    ],
  });

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "proativo_registrar") {
      recorded.push(args);
      return null;
    }
    return currentView;
  };

  // Passive page load never records clicou on PolicyState.
  const pageRoot = root();
  await vigiaPage(pageRoot, makeCtx());
  await flush();
  assert.deepEqual(recorded, []);

  // Re-opening or receiving a newer alert still never emits passive clicou.
  currentView = {
    ...currentView,
    recentAlerts: [
      ...currentView.recentAlerts,
      {
        atMs: 4_000,
        kind: "task",
        repo: "",
        sha: "",
        workflow: "",
      },
    ],
  };
  const pageRoot2 = root();
  await vigiaPage(pageRoot2, makeCtx());
  await flush();
  assert.deepEqual(recorded, []);

  // Explicit pt-BR feedback buttons on each brief card record the matching Outcome.
  const bars = pageRoot2
    .find("div")
    .filter((d) => d.getAttribute("data-alert-type"));
  assert.deepEqual(
    bars.map((b) => b.getAttribute("data-alert-type")),
    ["antes", "resumo", "vigia"],
  );

  const clickLabel = (bar, label) => {
    const btn = bar.find("button").find((b) => b.textContent === label);
    assert.ok(
      btn,
      `botão ${label} ausente no cartão ${bar.getAttribute("data-alert-type")}`,
    );
    btn.fire("click");
  };

  clickLabel(bars[0], "Útil");
  clickLabel(bars[1], "Depois");
  clickLabel(bars[1], "Dispensar");
  clickLabel(bars[2], "Menos disso");
  await flush();

  assert.deepEqual(recorded, [
    { alertType: "antes", outcome: "clicou", targetHash: null },
    { alertType: "resumo", outcome: "adiou", targetHash: null },
    { alertType: "resumo", outcome: "dispensou", targetHash: null },
    { alertType: "vigia", outcome: "calou", targetHash: null },
  ]);

  internals.invoke = originalInvoke;
});

test("VigiaBridge.test e formatadores da prévia de 7 dias", async () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    calls.push([cmd, args]);
    return {
      kind: "ci",
      target: "dono/repo",
      windowDays: 7,
      total: 2,
      items: [
        {
          atMs: 1_765_000_000_000,
          sha: "abc1234",
          workflow: "Windows CI",
          detail: "main",
        },
      ],
    };
  };
  try {
    const res = await vigia.VigiaBridge.test("ci", "dono/repo");
    assert.equal(res.ok, true);
    assert.deepEqual(calls, [
      ["vigia_test", { kind: "ci", target: "dono/repo" }],
    ]);
    assert.equal(
      vigia.testPreviewSummary(0, 7),
      "Nenhum alerta nos últimos 7 dias",
    );
    assert.equal(vigia.testPreviewSummary(1, 7), "1 alerta nos últimos 7 dias");
    assert.equal(
      vigia.testPreviewSummary(3, 7),
      "3 alertas nos últimos 7 dias",
    );
    assert.equal(
      vigia.testPreviewItemDetail("ci", {
        atMs: 1000,
        sha: "abc1234",
        workflow: "Windows CI",
        detail: "main",
      }),
      "commit abc1234 · Windows CI",
    );
    assert.equal(
      vigia.testPreviewItemDetail("message", {
        atMs: 1000,
        detail: "Mensagem recebida",
      }),
      "Mensagem recebida",
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("Testar no formulário de novo vigia mostra aria-busy, prévia CI de 7 dias e preserva foco sem salvar", async () => {
  const byFocusKey = (node, key) =>
    [
      ...node.find("button"),
      ...node.find("select"),
      ...node.find("input"),
    ].find((el) => el.getAttribute("data-focus-key") === key);
  const calls = [];
  let resolveTest;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_test") {
      return await new Promise((resolve) => {
        resolveTest = () =>
          resolve({
            kind: "ci",
            target: "playertwo1/lumen",
            windowDays: 7,
            total: 2,
            items: [
              {
                atMs: new Date(2026, 11, 15, 14, 30).getTime(),
                sha: "a1b2c3d",
                workflow: "Windows CI",
                detail: "main",
              },
              {
                atMs: new Date(2026, 11, 14, 9, 15).getTime(),
                sha: "deadbee",
                workflow: "Lint",
                detail: "main",
              },
            ],
            note: "Analisadas até 30 execuções recentes do gh nos últimos 7 dias.",
          });
      });
    }
    return view({ vigias: [] });
  };
  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    // Seleciona tipo CI no formulário de novo vigia.
    const kindSelect = byFocusKey(page, "vigia-add-kind");
    kindSelect.value = "ci";
    kindSelect.fire("change");
    await flush();

    // Alvo inválido mostra diagnóstico inline sem chamar vigia_test.
    const targetInput = byFocusKey(page, "vigia-add-target");
    targetInput.value = "invalido";
    targetInput.fire("input");
    const testBtn = () => byFocusKey(page, "vigia-add-test");
    testBtn().fire("click");
    await flush();
    assert.equal(calls.filter((c) => c[0] === "vigia_test").length, 0);
    assert.equal(page.find(".vg-test-error").length, 1);

    // Preenche alvo válido, foca no botão Testar e dispara a simulação.
    targetInput.value = "playertwo1/lumen";
    targetInput.fire("input");
    testBtn().focus();
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "vigia-add-test",
    );
    testBtn().fire("click");
    await flush();

    assert.equal(testBtn().getAttribute("aria-disabled"), "true");
    assert.equal(testBtn().getAttribute("aria-busy"), "true");
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "vigia-add-test",
      "foco preservado durante o estado de carregamento",
    );
    // Segundo clique em voo é ignorado.
    testBtn().fire("click");
    assert.equal(calls.filter((c) => c[0] === "vigia_test").length, 1);

    resolveTest();
    await flush();

    assert.equal(testBtn().getAttribute("aria-disabled"), null);
    assert.equal(testBtn().getAttribute("aria-busy"), null);
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "vigia-add-test",
      "foco preservado após renderizar a prévia",
    );
    assert.equal(
      calls.filter((c) => c[0] === "vigia_add").length,
      0,
      "Testar nunca salva o vigia",
    );

    const preview = page.find(".vg-test-preview")[0];
    assert.ok(preview);
    assert.match(preview.textContent, /2 alertas nos últimos 7 dias/);
    assert.match(preview.textContent, /a1b2c3d/);
    assert.match(preview.textContent, /Windows CI/);
    assert.match(preview.textContent, /deadbee/);
    assert.match(preview.textContent, /Simulação somente leitura/);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("Testar na edição inline de vigia exibe prévia e diagnóstico de erro sem mutar estado", async () => {
  const byFocusKey = (node, key) =>
    [
      ...node.find("button"),
      ...node.find("select"),
      ...node.find("input"),
    ].find((el) => el.getAttribute("data-focus-key") === key);
  const calls = [];
  let failPaused = false;
  const current = view({
    vigias: [
      watcher({
        id: "v-msg",
        kind: "message",
        target: "Ana Sintetica",
        targetId: "0123456789abcdef",
      }),
    ],
    chats: [
      { chatId: "0123456789abcdef", name: "Ana Sintetica" },
      { chatId: "fedcba9876543210", name: "Bruno Sintetico" },
    ],
  });

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_test") {
      if (failPaused) {
        throw "As integrações estão pausadas. Retome as integrações para testar um vigia de CI.";
      }
      return {
        kind: "message",
        target: args.target,
        windowDays: 7,
        total: 3,
        items: [
          {
            atMs: new Date(2026, 11, 15, 18, 0).getTime(),
            detail: "Mensagem recebida",
          },
        ],
      };
    }
    return current;
  };
  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    // Abre edição inline da conversa.
    page
      .find(".vg-watcher-row")[0]
      .find("button")
      .find((b) => b.textContent === "Editar")
      .fire("click");
    await flush();

    const msgSelect = page.find(".vg-watcher-row")[0].find("select")[0];
    msgSelect.value = "fedcba9876543210";
    msgSelect.fire("change");

    const editTestBtn = () => byFocusKey(page, "vigia-v-msg-edit-test");
    editTestBtn().focus();
    editTestBtn().fire("click");
    await flush();

    assert.deepEqual(
      calls.find((c) => c[0] === "vigia_test"),
      ["vigia_test", { kind: "message", target: "fedcba9876543210" }],
    );
    assert.equal(calls.filter((c) => c[0] === "vigia_update").length, 0);
    assert.match(
      page.find(".vg-test-preview")[0].textContent,
      /3 alertas nos últimos 7 dias/,
    );
    assert.match(
      page.find(".vg-test-preview")[0].textContent,
      /Mensagem recebida/,
    );

    // Erro de backend aparece no painel de prévia inline.
    failPaused = true;
    editTestBtn().fire("click");
    await flush();
    assert.equal(page.find(".vg-test-error").length, 1);
    assert.match(
      page.find(".vg-test-error")[0].textContent,
      /integrações estão pausadas/i,
    );

    // Cancelar limpa edição e prévia.
    byFocusKey(page, "vigia-v-msg-edit-cancel").fire("click");
    await flush();
    assert.equal(page.find(".vg-edit-row").length, 0);
    assert.equal(page.find(".vg-test-preview").length, 0);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("tipo radar: rótulo, validação de alvo e texto do alerta recente em pt-BR", () => {
  assert.ok(vigia.KINDS.includes("radar"));
  assert.equal(vigia.kindLabel("radar"), "Mudança em página do radar");
  assert.equal(vigia.needsTarget("radar"), true);
  assert.equal(
    vigia.targetError("radar", "int-1|https://exemplo.test/notas"),
    null,
  );
  assert.notEqual(vigia.targetError("radar", "https://exemplo.test"), null);
  assert.notEqual(
    vigia.targetError("radar", "invalido|https://exemplo.test"),
    null,
  );
  assert.equal(
    vigia.alertBriefText({
      atMs: 0,
      kind: "radar",
      repo: "",
      sha: "",
      workflow: "",
      tema: "Lançamento do Parser",
    }),
    "O radar notou novidade em Lançamento do Parser",
  );
  assert.equal(
    vigia.alertBriefText({
      atMs: 0,
      kind: "radar",
      repo: "",
      sha: "",
      workflow: "",
    }),
    "O radar notou uma mudança",
  );
});

const byRadarFocusKey = (node, key) =>
  node.querySelector(`[data-focus-key="${key}"]`);

const radarCards = (node) =>
  node
    .find(".vg-watcher-row")
    .filter((el) => el.getAttribute("data-kind") === "radar");

test("radar estruturado em Adicionar vigia: dropdown de temas ativos, URL, Testar e envio sem exibir id interno", async () => {
  const originalInvoke = internals.invoke;
  const calls = [];
  const interessesPayload = {
    ativos: [
      {
        id: "int-1",
        tema: "Lançamento do Parser",
        fonte: "dono",
        estado: "ativo",
        desdeMs: Date.UTC(2026, 11, 5, 15, 30),
      },
      {
        id: "int-2",
        tema: "Tema em pausa",
        fonte: "dono",
        estado: "pausado",
        desdeMs: Date.UTC(2026, 11, 5, 15, 30),
      },
    ],
    sugeridos: [
      {
        id: "int-3",
        tema: "Sugestão pendente",
        fonte: "lumen",
        estado: "sugerido",
        desdeMs: Date.UTC(2026, 11, 5, 15, 30),
      },
    ],
  };
  let current = view({
    vigias: [],
    defaults: {
      message: 5,
      mail: 5,
      ci: 10,
      taskToday: 30,
      quota: 15,
      radar: 30,
    },
  });

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_interesses") return interessesPayload;
    if (cmd === "vigia_test") {
      return {
        kind: "radar",
        target: args.target,
        windowDays: 7,
        total: 1,
        items: [
          {
            atMs: Date.UTC(2026, 11, 15, 18, 0),
            detail: "Alteração detectada na página permitida",
          },
        ],
      };
    }
    if (cmd === "vigia_add") {
      current = view({
        vigias: [
          watcher({
            id: "v-rad-1",
            kind: "radar",
            target: "https://exemplo.test/notas",
            targetId: args.target,
            intervalMin: args.intervalMin,
            enabled: true,
            ci: null,
          }),
        ],
      });
      return current;
    }
    return current;
  };
  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    const kindSel = byRadarFocusKey(page, "vigia-add-kind");
    kindSel.value = "radar";
    kindSel.fire("change");
    await flush();

    const interestSel = byRadarFocusKey(page, "vigia-add-radar-interest");
    const urlInput = byRadarFocusKey(page, "vigia-add-radar-url");
    assert.ok(interestSel, "dropdown de interesse do radar deve existir");
    assert.ok(urlInput, "campo de URL do radar deve existir");
    assert.equal(urlInput.getAttribute("type"), "url");
    assert.doesNotMatch(urlInput.getAttribute("placeholder") ?? "", /id\|/);

    const optionLabels = interestSel.find("option").map((o) => o.textContent);
    assert.deepEqual(optionLabels, [
      "Escolha um interesse do radar",
      "Lançamento do Parser",
    ]);
    assert.doesNotMatch(page.textContent, /int-1/);

    // Testar sem escolher interesse mostra erro em linguagem simples sem chamar backend.
    byRadarFocusKey(page, "vigia-add-test").fire("click");
    await flush();
    assert.equal(calls.filter((c) => c[0] === "vigia_test").length, 0);
    assert.match(page.textContent, /Escolha um interesse do radar\./);
    assert.doesNotMatch(page.textContent, /interest-id\|/);

    // Escolhe tema, mas URL inválida bloqueia sem chamar backend.
    interestSel.value = "int-1";
    interestSel.fire("change");
    urlInput.value = "nao-e-url";
    urlInput.fire("input");
    byRadarFocusKey(page, "vigia-add-test").fire("click");
    await flush();
    assert.equal(calls.filter((c) => c[0] === "vigia_test").length, 0);
    assert.match(
      page.textContent,
      /Digite o endereço completo de um site permitido/,
    );

    // URL válida envia alvo composto para vigia_test.
    urlInput.value = "https://exemplo.test/notas";
    urlInput.fire("input");
    byRadarFocusKey(page, "vigia-add-test").fire("click");
    await flush();
    assert.deepEqual(
      calls.find((c) => c[0] === "vigia_test"),
      [
        "vigia_test",
        { kind: "radar", target: "int-1|https://exemplo.test/notas" },
      ],
    );
    assert.match(page.textContent, /1 alerta nos últimos 7 dias/);

    // Enviar cria o vigia com <id>|<url>, limpa o rascunho e exibe título + URL no card.
    byRadarFocusKey(page, "vigia-add-submit").fire("click");
    await flush();
    assert.deepEqual(
      calls.find((c) => c[0] === "vigia_add"),
      [
        "vigia_add",
        {
          kind: "radar",
          target: "int-1|https://exemplo.test/notas",
          intervalMin: 30,
        },
      ],
    );
    assert.equal(byRadarFocusKey(page, "vigia-add-radar-interest").value, "");
    assert.equal(byRadarFocusKey(page, "vigia-add-radar-url").value, "");
    const watcherCard = radarCards(page)[0];
    assert.ok(watcherCard);
    assert.match(
      watcherCard.textContent,
      /Lançamento do Parser · https:\/\/exemplo\.test\/notas/,
    );
    assert.doesNotMatch(watcherCard.textContent, /int-1/);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("radar sem interesses ativos mostra orientação, bloqueia envio e atualiza ao criar tema", async () => {
  const originalInvoke = internals.invoke;
  const calls = [];
  let interessesPayload = { ativos: [], sugeridos: [] };
  const current = view({ vigias: [] });

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_interesses") return interessesPayload;
    if (cmd === "vigia_interesse_criar") {
      interessesPayload = {
        ativos: [
          {
            id: "int-9",
            tema: "Novo tema ativo",
            fonte: "dono",
            estado: "ativo",
            desdeMs: Date.UTC(2026, 11, 5, 15, 30),
          },
        ],
        sugeridos: [],
      };
      return interessesPayload;
    }
    return current;
  };
  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    const kindSel = byRadarFocusKey(page, "vigia-add-kind");
    kindSel.value = "radar";
    kindSel.fire("change");
    await flush();

    assert.equal(page.find(".vg-radar-empty-note").length, 1);
    assert.match(
      page.find(".vg-radar-empty-note")[0].textContent,
      /Adicione um tema ativo em Interesses do radar primeiro/,
    );

    // Tentativa de adicionar bloqueia com mensagem clara e não chama vigia_add.
    byRadarFocusKey(page, "vigia-add-submit").fire("click");
    await flush();
    assert.equal(calls.filter((c) => c[0] === "vigia_add").length, 0);
    assert.match(
      page.textContent,
      /Adicione um tema ativo em Interesses do radar primeiro/,
    );

    // Criar um tema na seção Interesses do radar atualiza imediatamente o dropdown.
    const novoTema = byRadarFocusKey(page, "radar-novo-tema");
    novoTema.value = "Novo tema ativo";
    novoTema.fire("input");
    byRadarFocusKey(page, "radar-novo-enviar").fire("click");
    await flush();

    assert.equal(page.find(".vg-radar-empty-note").length, 0);
    const optionLabels = byRadarFocusKey(page, "vigia-add-radar-interest")
      .find("option")
      .map((o) => o.textContent);
    assert.deepEqual(optionLabels, [
      "Escolha um interesse do radar",
      "Novo tema ativo",
    ]);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("edição inline de vigia radar usa dropdown + URL, suporta Testar, salva composto e protege tema removido/pausado", async () => {
  const originalInvoke = internals.invoke;
  const calls = [];
  const interessesPayload = {
    ativos: [
      {
        id: "int-1",
        tema: "Lançamento do Parser",
        fonte: "dono",
        estado: "ativo",
        desdeMs: Date.UTC(2026, 11, 5, 15, 30),
      },
      {
        id: "int-2",
        tema: "Versões do Motor",
        fonte: "dono",
        estado: "ativo",
        desdeMs: Date.UTC(2026, 11, 5, 15, 30),
      },
    ],
    sugeridos: [],
  };
  let current = view({
    vigias: [
      watcher({
        id: "v-rad-1",
        kind: "radar",
        target: "https://exemplo.test/v1",
        targetId: "int-1|https://exemplo.test/v1",
        ci: null,
      }),
      watcher({
        id: "v-rad-orphan",
        kind: "radar",
        target: "https://exemplo.test/antigo",
        targetId: "int-removido|https://exemplo.test/antigo",
        ci: null,
      }),
    ],
  });

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_interesses") return interessesPayload;
    if (cmd === "vigia_test") {
      return {
        kind: "radar",
        target: args.target,
        windowDays: 7,
        total: 0,
        items: [],
      };
    }
    if (cmd === "vigia_update") {
      current = view({
        vigias: current.vigias.map((w) =>
          w.id === args.id
            ? {
                ...w,
                targetId: args.target,
                target: args.target.split("|")[1] ?? args.target,
              }
            : w,
        ),
      });
      return current;
    }
    return current;
  };
  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    // Card normal exibe tema + URL sem id interno.
    const firstCard = radarCards(page)[0];
    assert.match(
      firstCard.textContent,
      /Lançamento do Parser · https:\/\/exemplo\.test\/v1/,
    );
    assert.doesNotMatch(firstCard.textContent, /int-1/);

    // Abre edição do primeiro vigia radar.
    byRadarFocusKey(page, "vigia-v-rad-1-edit").fire("click");
    await flush();

    const editSel = byRadarFocusKey(page, "vigia-v-rad-1-edit-radar-interest");
    const editUrl = byRadarFocusKey(page, "vigia-v-rad-1-edit-radar-url");
    assert.equal(editSel.value, "int-1");
    assert.equal(editUrl.value, "https://exemplo.test/v1");
    assert.doesNotMatch(radarCards(page)[0].textContent, /int-1/);

    // Troca interesse e URL, testa e salva.
    editSel.value = "int-2";
    editSel.fire("change");
    editUrl.value = "https://exemplo.test/v2";
    editUrl.fire("input");

    byRadarFocusKey(page, "vigia-v-rad-1-edit-test").fire("click");
    await flush();
    assert.deepEqual(
      calls.find((c) => c[0] === "vigia_test"),
      [
        "vigia_test",
        { kind: "radar", target: "int-2|https://exemplo.test/v2" },
      ],
    );

    byRadarFocusKey(page, "vigia-v-rad-1-edit-save").fire("click");
    await flush();
    assert.deepEqual(
      calls.find((c) => c[0] === "vigia_update"),
      [
        "vigia_update",
        { id: "v-rad-1", target: "int-2|https://exemplo.test/v2" },
      ],
    );
    assert.match(
      radarCards(page)[0].textContent,
      /Versões do Motor · https:\/\/exemplo\.test\/v2/,
    );

    // Abre edição do vigia cujo tema foi removido: mantém opção fallback legível sem exibir int-removido.
    byRadarFocusKey(page, "vigia-v-rad-orphan-edit").fire("click");
    await flush();
    const orphanSel = byRadarFocusKey(
      page,
      "vigia-v-rad-orphan-edit-radar-interest",
    );
    const orphanUrl = byRadarFocusKey(
      page,
      "vigia-v-rad-orphan-edit-radar-url",
    );
    assert.equal(orphanSel.value, "int-removido");
    assert.equal(orphanUrl.value, "https://exemplo.test/antigo");
    const orphanLabels = orphanSel.find("option").map((o) => o.textContent);
    assert.ok(orphanLabels.includes("Tema removido"));
    assert.ok(!orphanLabels.some((l) => l.includes("int-removido")));

    // Pode atualizar apenas a URL mantendo o fallback.
    orphanUrl.value = "https://exemplo.test/novo-antigo";
    orphanUrl.fire("input");
    byRadarFocusKey(page, "vigia-v-rad-orphan-edit-save").fire("click");
    await flush();
    assert.deepEqual(calls.at(-1), [
      "vigia_update",
      {
        id: "v-rad-orphan",
        target: "int-removido|https://exemplo.test/novo-antigo",
      },
    ]);
  } finally {
    internals.invoke = originalInvoke;
  }
});
