// Avisos do Lumen pró-ativo (J6): a projeção pura e a página do Hub, com dados sintéticos. Quem decide
// o que avisar, quando e com que dose é o Rust (proativo/, com relógio falso); aqui se confere só o
// que a tela mostra e o que ela manda de volta, e que não há timer.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush, makeCtxFor, waitFor } from "./helpers.mjs";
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

const { Bridge } = await import("../src/core/bridge.ts");
const vigia = await import("../src/core/vigia.ts");
const { ensureLiveRegions } = await import("../src/core/live-region.ts");
const { interessesRadarSecao, resetSeenBriefs, vigiaPage } = await import(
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
  // A seção de interesses do radar também só lê ao abrir (vigia_interesses), e a pausa automática
  // é lida de proativo_view (a mesma leitura da página Avisos).
  assert.deepEqual(
    calls.map((c) => c[0]).sort(),
    ["proativo_view", "vigia_interesses", "vigia_view"],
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
    if (cmd === "proativo_view") return { autoPaused: false };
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

test("pausa automática: Resumo e vigias mostra Avisos pausados com Religar, e atualiza com proativo-changed", async () => {
  let pausado = true;
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_interesses") return { ativos: [], sugeridos: [] };
    if (cmd === "proativo_view") return { autoPaused: pausado };
    if (cmd === "proativo_resume") {
      pausado = false;
      return { autoPaused: false };
    }
    return view({ summaryOn: true });
  };
  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();
    assert.match(page.textContent, /Avisos pausados/);
    const religar = page
      .find("button")
      .find((b) => b.textContent === "Religar");
    assert.ok(religar, "botão Religar aparece com a pausa automática");

    religar.fire("click");
    await flush();
    assert.equal(calls.at(-1)[0], "proativo_resume");
    assert.doesNotMatch(page.textContent, /Avisos pausados/);

    // Outra pausa vinda do Rust chega pelo evento, sem recarregar a página.
    pausado = true;
    emit("proativo-changed", null);
    await flush();
    assert.match(page.textContent, /Avisos pausados/);
  } finally {
    internals.invoke = originalInvoke;
  }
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

  checkBtn().focus();
  checkBtn().fire("click");
  await flush();
  assert.equal(Boolean(checkBtn().disabled), false);
  assert.equal(checkBtn().getAttribute("aria-disabled"), "true");
  assert.equal(checkBtn().getAttribute("aria-busy"), "true");
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "vigia-v1-check",
  );
  // Segundo clique enquanto em voo não dispara outra chamada.
  checkBtn().fire("click");
  assert.equal(calls.filter((c) => c[0] === "vigia_check_now").length, 1);

  resolveCheck();
  await flush();
  assert.equal(Boolean(checkBtn().disabled), false);
  assert.equal(checkBtn().getAttribute("aria-disabled"), null);
  assert.equal(checkBtn().getAttribute("aria-busy"), null);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "vigia-v1-check",
  );
  assert.match(page.textContent, /Conferido: nada de novo/);

  // Erro na checagem reabilita o botão e exibe o erro.
  shouldFail = true;
  checkBtn().fire("click");
  await flush();
  assert.equal(Boolean(checkBtn().disabled), false);
  assert.equal(checkBtn().getAttribute("aria-disabled"), "true");
  assert.equal(checkBtn().getAttribute("aria-busy"), "true");
  resolveCheck();
  await flush();
  assert.equal(Boolean(checkBtn().disabled), false);
  assert.equal(checkBtn().getAttribute("aria-disabled"), null);
  assert.equal(checkBtn().getAttribute("aria-busy"), null);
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
  const resumo1h = pageRoot2
    .find("button")
    .find((b) => b.textContent === "1 hora");
  assert.ok(resumo1h, "Depois abre presets com opção 1 hora");
  resumo1h.fire("click");
  // Cliques repetidos na barra já respondida são ignorados.
  clickLabel(bars[1], "Dispensar");
  clickLabel(bars[2], "Menos disso");
  await flush();

  assert.deepEqual(recorded, [
    { alertType: "antes", outcome: "clicou", targetHash: null },
    {
      alertType: "resumo",
      outcome: "adiou",
      targetHash: null,
      snoozeMs: 60 * 60_000,
    },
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
  assert.equal(
    vigia.alertBriefText({
      atMs: 0,
      kind: "radar",
      repo: "",
      sha: "",
      workflow: "",
      tema: "API Pagamentos",
      sourceUrl: "https://docs.exemplo.com/changelog",
      excerpt: "Novo limite de requisições ativo",
    }),
    "O radar notou novidade em API Pagamentos (docs.exemplo.com): Novo limite de requisições ativo",
  );
});

test("acompanhamento pós-reunião: alternador do Hub chama vigia_set_after", async () => {
  const calls = [];
  let afterOn = false;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_interesses") return { ativos: [], sugeridos: [] };
    if (cmd === "vigia_set_after") {
      afterOn = Boolean(args?.enabled);
    }
    return view({ afterOn });
  };
  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    assert.match(page.textContent, /Acompanhamento pós-reunião/);
    const toggleBtn = page
      .find("button")
      .find(
        (b) => b.getAttribute("aria-label") === "Acompanhamento pós-reunião",
      );
    assert.ok(toggleBtn, "alternador de pós-reunião deve existir na página");
    assert.equal(toggleBtn.getAttribute("aria-checked"), "false");

    toggleBtn.fire("click");
    await flush();

    assert.ok(
      calls.some(
        ([cmd, args]) => cmd === "vigia_set_after" && args?.enabled === true,
      ),
      "clicar no alternador chama vigia_set_after(true)",
    );
    const updatedBtn = page
      .find("button")
      .find(
        (b) => b.getAttribute("aria-label") === "Acompanhamento pós-reunião",
      );
    assert.equal(updatedBtn?.getAttribute("aria-checked"), "true");
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("briefFeedbackBar anuncia sucesso em status educado, bloqueia clique duplo e reporta falha em ac-error", async () => {
  const originalProativo = Bridge.proativoRegistrar;
  const recorded = [];
  let resolveCall;
  let rejectCall;
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "vigia_interesses") return { ativos: [], sugeridos: [] };
    return view({
      recentBefores: [
        {
          atMs: Date.UTC(2026, 11, 13, 13, 30),
          title: "Alinhamento sintético",
          minutes: 30,
          chats: [],
          tasks: [],
          mails: [],
          promises: 0,
        },
      ],
    });
  };
  try {
    const ctx = makeCtx();
    const page = root();
    await vigiaPage(page, ctx);
    await flush();

    const statusSlot = page
      .find("div")
      .find(
        (d) =>
          d.getAttribute("role") === "status" &&
          !d.classList.contains("ac-error"),
      );
    const errorSlot = page
      .find("div")
      .find(
        (d) =>
          d.getAttribute("role") === "alert" &&
          d.classList.contains("ac-error"),
      );
    assert.ok(statusSlot, "slot educado role=status sem ac-error presente");
    assert.ok(errorSlot, "slot assertivo ac-error presente");

    const bar = page
      .find("div")
      .find((d) => d.getAttribute("data-alert-type") === "antes");
    const utilBtn = bar.find("button").find((b) => b.textContent === "Útil");
    const depoisBtn = bar
      .find("button")
      .find((b) => b.textContent === "Depois");
    const dispensarBtn = bar
      .find("button")
      .find((b) => b.textContent === "Dispensar");

    Bridge.proativoRegistrar = (alertType, outcome, targetHash) => {
      recorded.push({ alertType, outcome, targetHash });
      return new Promise((resolve, reject) => {
        resolveCall = resolve;
        rejectCall = reject;
      });
    };

    // Primeiro clique marca ocupado e bloqueia cliques repetidos enquanto em voo.
    utilBtn.fire("click");
    utilBtn.fire("click");
    depoisBtn.fire("click");
    assert.equal(recorded.length, 1);
    assert.equal(utilBtn.disabled, true);
    assert.equal(depoisBtn.disabled, true);
    assert.equal(utilBtn.getAttribute("aria-busy"), "true");

    resolveCall(null);
    await flush();

    assert.equal(statusSlot.textContent, "Marcado como útil.");
    assert.equal(statusSlot.classList.contains("ac-error"), false);
    assert.equal(errorSlot.textContent, "");
    assert.equal(bar.getAttribute("data-feedback-outcome"), "clicou");
    assert.equal(utilBtn.getAttribute("aria-pressed"), "true");
    assert.equal(depoisBtn.getAttribute("aria-pressed"), "false");
    assert.equal(utilBtn.disabled, false);
    assert.equal(depoisBtn.disabled, false);
    assert.equal(utilBtn.getAttribute("aria-busy"), null);

    // Falha na bridge limpa o status educado, anuncia em ac-error e mantém botões utilizáveis.
    dispensarBtn.fire("click");
    assert.equal(recorded.length, 2);
    rejectCall(new Error("Falha sintética ao gravar retorno"));
    await flush();

    assert.equal(statusSlot.textContent, "");
    assert.notEqual(errorSlot.textContent.trim(), "");
    assert.equal(bar.getAttribute("data-feedback-outcome"), "clicou");
    assert.equal(utilBtn.getAttribute("aria-pressed"), "true");
    assert.equal(dispensarBtn.getAttribute("aria-pressed"), "false");
    assert.equal(dispensarBtn.disabled, false);
    assert.equal(dispensarBtn.getAttribute("aria-busy"), null);

    // Sair da página com chamada em voo suprime atualização tardia do status.
    dispensarBtn.fire("click");
    ctx.onLeave();
    resolveCall(null);
    await flush();
    assert.equal(statusSlot.textContent, "");
    assert.equal(bar.getAttribute("data-feedback-outcome"), "clicou");
  } finally {
    Bridge.proativoRegistrar = originalProativo;
    internals.invoke = originalInvoke;
  }
});

test("radar: Vincular fonte foca URL, Escape restaura foco e salvar redesenha uma única vez", async () => {
  const calls = [];
  let resolveAdd;
  const interesseAtivo = {
    id: "int-1",
    tema: "Lançamento do Parser",
    fonte: "dono",
    estado: "ativo",
    desdeMs: Date.UTC(2026, 11, 5, 15, 30),
  };
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_interesses") {
      return { ativos: [interesseAtivo], sugeridos: [] };
    }
    if (cmd === "vigia_add") {
      return await new Promise((resolve) => {
        resolveAdd = () =>
          resolve(
            view({
              vigias: [
                watcher(),
                watcher({
                  id: "v-rad-1",
                  kind: "radar",
                  target: args.target,
                  targetId: args.target,
                  intervalMin: args.intervalMin,
                  ci: null,
                  radarStatus: null,
                }),
              ],
            }),
          );
      });
    }
    return view();
  };
  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    const radarEl = page.find(".vg-radar-interesses")[0];
    assert.ok(radarEl, "seção de interesses do radar presente");

    const attachBtn = () =>
      radarEl
        .find("button")
        .find((b) => b.getAttribute("data-focus-key") === "radar-int-1-attach");
    assert.ok(attachBtn(), "botão Vincular fonte presente");

    // Abrir formulário foca o campo de URL.
    attachBtn().fire("click");
    await flush();
    const urlInput = () => radarEl.find(".vg-radar-url-input")[0];
    assert.ok(urlInput(), "campo de URL renderizado");
    assert.equal(
      document.activeElement,
      urlInput(),
      "foco move para .vg-radar-url-input ao abrir",
    );

    // Escape fecha o formulário inline e restaura o foco no gatilho radar-int-1-attach.
    urlInput().fire("keydown", { key: "Escape" });
    await flush();
    assert.equal(radarEl.find(".vg-radar-attach-row").length, 0);
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "radar-int-1-attach",
      "Escape restaura foco no botão Vincular fonte",
    );

    // Reabre, preenche URL e salva via Enter: apenas 1 chamada e 1 redesenho na seção do radar.
    attachBtn().fire("click");
    await flush();
    urlInput().value = "https://exemplo.test/notas";
    urlInput().fire("input");

    let radarDraws = 0;
    const origAppend = radarEl.append.bind(radarEl);
    radarEl.append = (...nodes) => {
      if (nodes.some((n) => n?.classList?.contains?.("vg-card-head"))) {
        radarDraws += 1;
      }
      return origAppend(...nodes);
    };

    urlInput().fire("keydown", { key: "Enter" });
    urlInput().fire("keydown", { key: "Enter" });
    assert.equal(calls.filter((c) => c[0] === "vigia_add").length, 1);

    resolveAdd();
    await flush();

    assert.equal(
      radarDraws,
      1,
      "salvar fonte vinculada redesenha interessesRadarSecao apenas uma vez",
    );
    assert.equal(radarEl.find(".vg-radar-attach-row").length, 0);
    assert.match(radarEl.textContent, /Monitorando exemplo\.test/);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("radar: nota de sugestões automáticas só aparece quando lista.sugeridos está vazia", async () => {
  const interesseAtivo = {
    id: "int-1",
    tema: "Lançamento do Parser",
    fonte: "dono",
    estado: "ativo",
    desdeMs: Date.UTC(2026, 11, 5, 15, 30),
  };
  const interesseSugerido = {
    id: "int-2",
    tema: "Versão nova do Parser",
    fonte: "lumen",
    estado: "sugerido",
    desdeMs: Date.UTC(2026, 11, 5, 15, 30),
  };
  let payload = { ativos: [interesseAtivo], sugeridos: [interesseSugerido] };
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "vigia_interesses") return payload;
    return view();
  };
  try {
    const host = root();
    const secao = interessesRadarSecao();
    host.append(secao.el);
    await secao.reload();
    await flush();

    assert.match(secao.el.textContent, /Sugeridos, aguardando você/);
    assert.match(secao.el.textContent, /Versão nova do Parser/);
    assert.equal(
      secao.el.find(".vg-radar-suggestions-note").length,
      0,
      "nota de sugestões desabilitadas ausente quando há sugeridos",
    );

    payload = { ativos: [interesseAtivo], sugeridos: [] };
    await secao.reload();
    await flush();
    assert.equal(
      secao.el.find(".vg-radar-suggestions-note").length,
      1,
      "nota aparece quando lista.sugeridos está vazia",
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("saveEdit, add e ações do radar bloqueiam envio duplo e ignoram respostas após onLeave", async () => {
  const byFocusKey = (node, key) =>
    [
      ...node.find("button"),
      ...node.find("select"),
      ...node.find("input"),
    ].find((el) => el.getAttribute("data-focus-key") === key);

  const calls = [];
  let resolveUpdate;
  let rejectUpdate;
  let resolveAdd;
  let rejectAdd;
  let resolveRadarAcao;
  const interesseAtivo = {
    id: "int-1",
    tema: "Lançamento do Parser",
    fonte: "dono",
    estado: "ativo",
    desdeMs: Date.UTC(2026, 11, 5, 15, 30),
  };
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_interesses") {
      return { ativos: [interesseAtivo], sugeridos: [] };
    }
    if (cmd === "vigia_update") {
      return await new Promise((resolve, reject) => {
        resolveUpdate = resolve;
        rejectUpdate = reject;
      });
    }
    if (cmd === "vigia_add") {
      return await new Promise((resolve, reject) => {
        resolveAdd = resolve;
        rejectAdd = reject;
      });
    }
    if (cmd === "vigia_interesse_acao") {
      return await new Promise((resolve) => {
        resolveRadarAcao = resolve;
      });
    }
    return view();
  };
  try {
    const ctx = makeCtx();
    const page = root();
    await vigiaPage(page, ctx);
    await flush();

    // 1. saveEdit: clique duplo envia uma única chamada e marca botão ocupado; erro recupera.
    byFocusKey(page, "vigia-v1-edit").fire("click");
    await flush();
    const editInput = page.find(".vg-edit-input")[0];
    editInput.value = "playertwo1/lumen";
    editInput.fire("input");

    const saveBtn = () => byFocusKey(page, "vigia-v1-edit-save");
    saveBtn().focus();
    saveBtn().fire("click");
    saveBtn().fire("click");
    assert.equal(calls.filter((c) => c[0] === "vigia_update").length, 1);
    assert.equal(Boolean(saveBtn().disabled), false);
    assert.equal(saveBtn().getAttribute("aria-disabled"), "true");
    assert.equal(saveBtn().getAttribute("aria-busy"), "true");
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "vigia-v1-edit-save",
    );

    rejectUpdate("Falha ao atualizar vigia");
    await flush();
    assert.equal(Boolean(saveBtn().disabled), false);
    assert.equal(saveBtn().getAttribute("aria-disabled"), null);
    assert.equal(saveBtn().getAttribute("aria-busy"), null);
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "vigia-v1-edit-save",
    );
    assert.match(
      page.find(".ac-error")[0].textContent,
      /Falha ao atualizar vigia/,
    );

    // 2. add: clique duplo envia uma única chamada e marca botão ocupado; erro recupera.
    const kindSelect = byFocusKey(page, "vigia-add-kind");
    kindSelect.value = "ci";
    kindSelect.fire("change");
    await flush();
    const targetInput = byFocusKey(page, "vigia-add-target");
    targetInput.value = "playertwo1/lumen";
    targetInput.fire("input");

    const addBtn = () => byFocusKey(page, "vigia-add-submit");
    addBtn().focus();
    addBtn().fire("click");
    addBtn().fire("click");
    assert.equal(calls.filter((c) => c[0] === "vigia_add").length, 1);
    assert.equal(Boolean(addBtn().disabled), false);
    assert.equal(addBtn().getAttribute("aria-disabled"), "true");
    assert.equal(addBtn().getAttribute("aria-busy"), "true");
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "vigia-add-submit",
    );

    rejectAdd("Falha ao criar vigia");
    await flush();
    assert.equal(Boolean(addBtn().disabled), false);
    assert.equal(addBtn().getAttribute("aria-disabled"), null);
    assert.equal(addBtn().getAttribute("aria-busy"), null);
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "vigia-add-submit",
    );
    assert.match(page.find(".ac-error")[0].textContent, /Falha ao criar vigia/);

    // 3. Dispara saveEdit, add e ação do radar, sai da página e foca elemento externo.
    saveBtn().fire("click");
    addBtn().fire("click");
    byFocusKey(page, "radar-int-1-pausar").fire("click");

    const externalHost = root();
    const externalBtn = document.createElement("button");
    externalBtn.textContent = "Outra página";
    externalHost.append(externalBtn);
    externalBtn.focus();
    assert.equal(document.activeElement, externalBtn);

    const radarTextBeforeLeave = page.find(".vg-radar-interesses")[0]
      .textContent;
    ctx.onLeave();

    resolveUpdate(
      view({
        vigias: [
          watcher({ target: "playertwo1/lumen", targetId: "playertwo1/lumen" }),
        ],
      }),
    );
    resolveAdd(
      view({
        vigias: [
          watcher(),
          watcher({
            id: "v2",
            target: "playertwo1/lumen",
            targetId: "playertwo1/lumen",
          }),
        ],
      }),
    );
    resolveRadarAcao({
      ativos: [{ ...interesseAtivo, estado: "pausado" }],
      sugeridos: [],
    });
    await flush();

    assert.equal(
      document.activeElement,
      externalBtn,
      "respostas tardias após onLeave não roubam foco de outra página",
    );
    assert.equal(
      page.find(".vg-edit-row").length,
      1,
      "saveEdit após onLeave não muta o DOM da página desmontada",
    );
    assert.equal(
      page.find(".vg-radar-interesses")[0].textContent,
      radarTextBeforeLeave,
      "ação do radar após onLeave não redesenha a seção",
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("vínculo de fonte do radar: foca urlInput ao abrir, cancela com Escape/Cancelar restaurando foco e foca controle restante ao salvar", async () => {
  const byFocusKey = (node, key) =>
    [
      ...node.find("button"),
      ...node.find("select"),
      ...node.find("input"),
    ].find((el) => el.getAttribute("data-focus-key") === key);

  const radarItem = {
    id: "int-1",
    tema: "Lançamento do Parser",
    fonte: "dono",
    estado: "ativo",
    desdeMs: Date.UTC(2026, 11, 5, 15, 30),
  };
  let currentWatchers = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "vigia_interesses") {
      return { ativos: [radarItem], sugeridos: [] };
    }
    if (cmd === "vigia_add") {
      currentWatchers = [
        watcher({
          id: "v-rad-1",
          kind: "radar",
          target: args.target,
          targetId: args.target,
          intervalMin: args.intervalMin,
          ci: null,
        }),
      ];
      return view({ vigias: currentWatchers });
    }
    return view({ vigias: currentWatchers });
  };

  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    // Abrir vínculo foca o campo de URL.
    const attachBtn = byFocusKey(page, "radar-int-1-attach");
    assert.ok(attachBtn, "botão Vincular fonte presente");
    attachBtn.fire("click");
    await flush();

    const urlInput = byFocusKey(page, "radar-int-1-url");
    assert.ok(urlInput, "campo de URL renderizado");
    assert.equal(
      document.activeElement,
      urlInput,
      "foco move para urlInput ao abrir o editor inline",
    );

    // Submeter URL inválida mantém editor aberto e rebinda o escopo após redesenho.
    urlInput.value = "invalido";
    urlInput.fire("input");
    byFocusKey(page, "radar-int-1-url-save").fire("click");
    await flush();

    const urlInputAfterError = byFocusKey(page, "radar-int-1-url");
    assert.ok(urlInputAfterError, "editor permanece aberto após erro");
    assert.equal(
      document.activeElement,
      urlInputAfterError,
      "foco volta ao campo de URL inválido",
    );

    // Pressionar Escape no campo fecha o editor e restaura foco para radar-int-1-attach.
    urlInputAfterError.fire("keydown", { key: "Escape" });
    await flush();
    assert.equal(
      byFocusKey(page, "radar-int-1-url"),
      undefined,
      "Escape fecha o editor inline do radar",
    );
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "radar-int-1-attach",
      "Escape restaura foco no botão Vincular fonte",
    );

    // Reabrir e clicar em Cancelar também restaura foco para radar-int-1-attach.
    byFocusKey(page, "radar-int-1-attach").fire("click");
    await flush();
    byFocusKey(page, "radar-int-1-url-cancel").fire("click");
    await flush();
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "radar-int-1-attach",
      "Cancelar restaura foco no botão Vincular fonte",
    );

    // Reabrir e salvar URL válida remove attachBtn e move foco para o primeiro controle restante da linha.
    byFocusKey(page, "radar-int-1-attach").fire("click");
    await flush();
    const validInput = byFocusKey(page, "radar-int-1-url");
    validInput.value = "https://exemplo.test/notas";
    validInput.fire("input");
    byFocusKey(page, "radar-int-1-url-save").fire("click");
    await flush();

    assert.equal(byFocusKey(page, "radar-int-1-attach"), undefined);
    assert.equal(byFocusKey(page, "radar-int-1-url"), undefined);
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "radar-int-1-edit-source",
      "salvar URL válida move foco para o primeiro botão restante na mesma linha",
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("erros de validação vinculam aria-invalid e aria-describedby nos três formulários do Vigia e limpam ao digitar", async () => {
  const byFocusKey = (node, key) =>
    [
      ...node.find("button"),
      ...node.find("select"),
      ...node.find("input"),
    ].find((el) => el.getAttribute("data-focus-key") === key);

  const radarItem = {
    id: "int-1",
    tema: "Lançamento do Parser",
    fonte: "dono",
    estado: "ativo",
    desdeMs: Date.UTC(2026, 11, 5, 15, 30),
  };
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "vigia_interesses") {
      return { ativos: [radarItem], sugeridos: [] };
    }
    return view({
      vigias: [
        watcher({
          id: "v-ci",
          kind: "ci",
          target: "dono/repo",
          targetId: "dono/repo",
        }),
      ],
    });
  };

  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    // 1. Formulário de URL do radar (bindFieldError).
    byFocusKey(page, "radar-int-1-attach").fire("click");
    await flush();
    let radarInput = byFocusKey(page, "radar-int-1-url");
    radarInput.value = "sem-esquema";
    radarInput.fire("input");
    byFocusKey(page, "radar-int-1-url-save").fire("click");
    await flush();

    radarInput = byFocusKey(page, "radar-int-1-url");
    assert.equal(radarInput.getAttribute("aria-invalid"), "true");
    const radarErrId = radarInput.getAttribute("aria-describedby");
    assert.ok(radarErrId, "urlInput recebe aria-describedby com ID do alerta");
    const radarAlert = page.querySelector(`#${radarErrId}`);
    assert.ok(radarAlert, "alerta referenciado por aria-describedby existe");
    assert.equal(radarAlert.getAttribute("role"), "alert");
    assert.equal(radarAlert.getAttribute("aria-live"), "off");

    radarInput.value = "https://exemplo.test/notas";
    radarInput.fire("input");
    assert.equal(radarInput.getAttribute("aria-invalid"), null);
    assert.equal(radarInput.getAttribute("aria-describedby"), null);

    // 2. Edição inline de vigia (sectionNoticeSlot).
    byFocusKey(page, "vigia-v-ci-edit").fire("click");
    await flush();
    const editInput = byFocusKey(page, "vigia-v-ci-edit-target");
    assert.ok(editInput, "campo de alvo da edição inline presente");
    editInput.value = "sem-barra";
    editInput.fire("input");
    byFocusKey(page, "vigia-v-ci-edit-save").fire("click");
    await flush();

    assert.equal(editInput.getAttribute("aria-invalid"), "true");
    const editErrId = editInput.getAttribute("aria-describedby");
    assert.ok(editErrId, "campo de edição recebe aria-describedby");
    const editAlert = page.querySelector(`#${editErrId}`);
    assert.ok(editAlert, "slot de erro referenciado existe");
    assert.equal(editAlert.getAttribute("role"), "alert");
    assert.equal(editAlert.getAttribute("aria-live"), "off");
    assert.equal(
      document.activeElement,
      editInput,
      "foco vai para o campo inválido na edição inline",
    );

    editInput.value = "playertwo1/lumen";
    editInput.fire("input");
    assert.equal(editInput.getAttribute("aria-invalid"), null);
    assert.equal(editInput.getAttribute("aria-describedby"), null);

    // 3. Criação de novo vigia (sectionNoticeSlot).
    const kindSelect = byFocusKey(page, "vigia-add-kind");
    kindSelect.value = "ci";
    kindSelect.fire("change");
    await flush();

    const addInput = byFocusKey(page, "vigia-add-target");
    addInput.value = "invalido";
    addInput.fire("input");
    byFocusKey(page, "vigia-add-submit").fire("click");
    await flush();

    assert.equal(addInput.getAttribute("aria-invalid"), "true");
    const addErrId = addInput.getAttribute("aria-describedby");
    assert.ok(addErrId, "campo de novo vigia recebe aria-describedby");
    const addAlert = page.querySelector(`#${addErrId}`);
    assert.ok(addAlert, "slot de erro referenciado existe para novo vigia");
    assert.equal(addAlert.getAttribute("role"), "alert");
    assert.equal(addAlert.getAttribute("aria-live"), "off");
    assert.equal(
      document.activeElement,
      addInput,
      "foco vai para o campo inválido ao adicionar vigia",
    );

    addInput.value = "playertwo1/lumen";
    addInput.fire("input");
    assert.equal(addInput.getAttribute("aria-invalid"), null);
    assert.equal(addInput.getAttribute("aria-describedby"), null);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("botões de feedback dos briefings têm aria-label contextual único e anunciam confirmação polida sem .ac-error", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "vigia_interesses") return { ativos: [], sugeridos: [] };
    if (cmd === "proativo_registrar") return null;
    return view({
      latestSummary: {
        atMs: Date.UTC(2026, 11, 13, 11, 0),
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
          atMs: Date.UTC(2026, 11, 13, 13, 30),
          title: "Revisão de arquitetura",
          minutes: 30,
          chats: [],
          tasks: [],
          mails: [],
          promises: 0,
        },
        {
          atMs: Date.UTC(2026, 11, 13, 15, 0),
          title: "Planejamento semanal",
          minutes: 30,
          chats: [],
          tasks: [],
          mails: [],
          promises: 0,
        },
      ],
      recentAlerts: [
        {
          atMs: Date.UTC(2026, 11, 13, 14, 12),
          kind: "quota",
          repo: "",
          sha: "",
          workflow: "",
        },
      ],
    });
  };

  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    const bars = page.find(".vg-brief-actions");
    assert.equal(bars.length, 4, "4 cartões de briefing com barra de feedback");

    const allLabels = [];
    for (const bar of bars) {
      const card = bar.parentNode.parentNode;
      const headingText = card.find("h3")[0].textContent;
      const buttons = bar.find("button");
      assert.equal(buttons.length, 4);
      for (const btn of buttons) {
        const ariaLabel = btn.getAttribute("aria-label");
        assert.ok(ariaLabel, "botão de feedback possui aria-label contextual");
        assert.ok(
          ariaLabel.includes(btn.textContent),
          `aria-label inclui ação "${btn.textContent}"`,
        );
        assert.ok(
          ariaLabel.includes(headingText),
          `aria-label "${ariaLabel}" inclui título do cartão "${headingText}"`,
        );
        allLabels.push(ariaLabel);
      }
    }
    assert.equal(
      new Set(allLabels).size,
      allLabels.length,
      "todos os botões de feedback expõem aria-label único",
    );

    // Clicar em Útil atualiza um slot role="status" polido sem .ac-error.
    const firstUseful = bars[0]
      .find("button")
      .find((b) => b.textContent === "Útil");
    firstUseful.fire("click");
    await flush();

    const statusSlots = [...page.walk()].filter(
      (el) =>
        el.getAttribute("role") === "status" &&
        el.textContent === "Marcado como útil.",
    );
    assert.equal(
      statusSlots.length,
      1,
      "confirmação aparece em slot role=status",
    );
    assert.equal(statusSlots[0].getAttribute("aria-live"), "off");
    assert.equal(
      statusSlots[0].classList.contains("ac-error"),
      false,
      "confirmação de briefing não usa classe .ac-error",
    );

    const errorSlot = page.find(".ac-error")[0];
    assert.equal(
      errorSlot.textContent,
      "",
      "slot assertivo de erro permanece vazio",
    );
    assert.equal(errorSlot.hidden, true);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("renderTestPreview emite role=status para carregamento/resultado e role=alert para erro com deduplicação e reset", async () => {
  const byFocusKey = (node, key) =>
    [
      ...node.find("button"),
      ...node.find("select"),
      ...node.find("input"),
    ].find((el) => el.getAttribute("data-focus-key") === key);

  let resolveTest;
  let shouldFail = false;
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "vigia_interesses") return { ativos: [], sugeridos: [] };
    if (cmd === "vigia_test") {
      return await new Promise((resolve, reject) => {
        resolveTest = () => {
          if (shouldFail) {
            reject("Falha na simulação sintética.");
          } else {
            resolve({
              kind: "ci",
              target: "playertwo1/lumen",
              windowDays: 7,
              total: 1,
              items: [
                {
                  atMs: new Date(2026, 11, 15, 14, 30).getTime(),
                  sha: "a1b2c3d",
                  workflow: "Windows CI",
                  detail: "main",
                },
              ],
            });
          }
        };
      });
    }
    return view({ vigias: [] });
  };

  try {
    const regions = ensureLiveRegions();
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    const kindSelect = byFocusKey(page, "vigia-add-kind");
    kindSelect.value = "ci";
    kindSelect.fire("change");
    await flush();

    const targetInput = byFocusKey(page, "vigia-add-target");
    targetInput.value = "playertwo1/lumen";
    targetInput.fire("input");

    // 1. Estado busy emite statusBanner (role="status", aria-live="off").
    byFocusKey(page, "vigia-add-test").fire("click");
    await flush();

    const busyPreview = page.find(".vg-test-preview")[0];
    const busyBanner = [...busyPreview.walk()].find(
      (el) => el.getAttribute("role") === "status",
    );
    assert.ok(busyBanner, "estado busy renderiza role=status");
    assert.equal(busyBanner.getAttribute("aria-live"), "off");
    assert.match(busyBanner.textContent, /Simulando últimos 7 dias/);
    await waitFor(() =>
      regions.polite.textContent.includes("Simulando últimos 7 dias"),
    );

    // 2. Estado de resultado emite statusBanner (role="status", aria-live="off").
    resolveTest();
    await flush();

    const resultPreview = page.find(".vg-test-preview")[0];
    const resultBanner = [...resultPreview.walk()].find(
      (el) => el.getAttribute("role") === "status",
    );
    assert.ok(resultBanner, "resumo da prévia renderiza role=status");
    assert.equal(resultBanner.getAttribute("aria-live"), "off");
    assert.match(resultBanner.textContent, /1 alerta nos últimos 7 dias/);
    await waitFor(() =>
      regions.polite.textContent.includes("1 alerta nos últimos 7 dias"),
    );

    // 3. Novo teste com erro emite alertBanner (role="alert", aria-live="off").
    shouldFail = true;
    byFocusKey(page, "vigia-add-test").fire("click");
    await flush();
    resolveTest();
    await flush();

    const errorPreview = page.find(".vg-test-preview")[0];
    const errorBanner = [...errorPreview.walk()].find(
      (el) => el.getAttribute("role") === "alert",
    );
    assert.ok(errorBanner, "erro da prévia renderiza role=alert");
    assert.equal(errorBanner.getAttribute("aria-live"), "off");
    assert.match(errorBanner.textContent, /Falha na simulação sintética/);
    await waitFor(() =>
      regions.assertive.textContent.includes("Falha na simulação sintética"),
    );

    // 4. Rodar novamente com o mesmo erro anuncia de novo graças a resetBannerDedupe().
    regions.assertive.textContent = "";
    byFocusKey(page, "vigia-add-test").fire("click");
    await flush();
    resolveTest();
    await flush();
    await waitFor(() =>
      regions.assertive.textContent.includes("Falha na simulação sintética"),
    );
  } finally {
    internals.invoke = originalInvoke;
  }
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
    assert.match(page.textContent, /Digite o endereço completo do site/);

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

test("o feed do Hub mostra resumos pós-reunião recentes em pt-BR e oculta quando recentAfters vem vazio", async () => {
  try {
    resetSeenBriefs();
    let current = view({
      afterOn: true,
      recentAfters: [
        {
          atMs: Date.UTC(2026, 11, 22, 15, 30),
          title: "Revisão de Projeto",
          todosCount: 2,
          chats: ["Ana Sintética"],
          mailsCount: 1,
          preparedCount: 4,
          summary:
            "2 ações extraídas · rascunho de WhatsApp para Ana Sintética · 1 rascunho de e-mail preparados em Esperando você.",
        },
      ],
    });
    internals.invoke = async (cmd) => {
      if (cmd.startsWith("plugin:")) return undefined;
      if (cmd === "vigia_interesses") return { ativos: [], sugeridos: [] };
      return current;
    };

    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    const afterCards = page.find(".vg-card-after");
    assert.equal(afterCards.length, 1);
    const afterCard = afterCards[0];
    const head = afterCard
      .find(".vg-card-head")
      .find((el) => el.tagName === "HEADER");
    assert.ok(head, "usa header.vg-card-head alinhado aos demais briefs");
    assert.equal(afterCard.find(".vg-brief-head").length, 0);
    assert.equal(
      afterCard.find(".vg-brief-footer").length,
      1,
      "combina contagens sob uma única borda .vg-brief-footer",
    );
    assert.equal(afterCard.find(".vg-brief-footer-row").length, 2);
    const feedbackBar = afterCard.querySelector('[data-alert-type="depois"]');
    assert.ok(
      feedbackBar,
      "exibe barra de feedback com data-alert-type='depois'",
    );
    assert.ok(
      feedbackBar.find("button").length >= 2,
      "barra de feedback inclui botões de retorno",
    );
    const cardText = afterCard.textContent;
    assert.match(cardText, /Pós-reunião: Revisão de Projeto/);
    assert.match(cardText, /Ações extraídas/);
    assert.match(cardText, /2 ações extraídas/);
    assert.match(cardText, /Preparados em Esperando você/);
    assert.match(cardText, /4/);

    // Quando "depois" está adiado (snoozedBriefs.depois no futuro), o cartão fica oculto.
    current = view({
      afterOn: true,
      recentAfters: current.recentAfters,
      snoozedBriefs: { depois: Date.now() + 60_000 },
    });
    const pageSnoozed = root();
    await vigiaPage(pageSnoozed, makeCtx());
    await flush();
    assert.equal(pageSnoozed.find(".vg-card-after").length, 0);
    assert.ok(pageSnoozed.find(".vg-empty").length > 0);

    // Quando modo privado está ativo, o backend retorna `recentAfters: []` e o cartão desaparece.
    current = view({ afterOn: true, recentAfters: [] });
    const pagePrivate = root();
    await vigiaPage(pagePrivate, makeCtx());
    await flush();
    assert.equal(pagePrivate.find(".vg-card-after").length, 0);
    assert.ok(pagePrivate.find(".vg-empty").length > 0);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("vínculo do radar: foco volta ao controle restante só se o dono ainda está na linha; quem foi para outro campo durante a gravação mantém o foco", async () => {
  const byFocusKey = (node, key) =>
    [
      ...node.find("button"),
      ...node.find("select"),
      ...node.find("input"),
    ].find((el) => el.getAttribute("data-focus-key") === key);

  const radarItem = {
    id: "int-1",
    tema: "Lançamento do Parser",
    fonte: "dono",
    estado: "ativo",
    desdeMs: Date.UTC(2026, 11, 5, 15, 30),
  };
  let currentWatchers = [];
  let liberarGravacao = null;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "vigia_interesses") {
      return { ativos: [radarItem], sugeridos: [] };
    }
    if (cmd === "vigia_add") {
      // A gravação só termina quando o teste libera: o dono muda de campo enquanto ela corre.
      await new Promise((resolve) => {
        liberarGravacao = resolve;
      });
      currentWatchers = [
        watcher({
          id: "v-rad-1",
          kind: "radar",
          target: args.target,
          targetId: args.target,
          intervalMin: args.intervalMin,
          ci: null,
        }),
      ];
      return view({ vigias: currentWatchers });
    }
    return view({ vigias: currentWatchers });
  };

  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    byFocusKey(page, "radar-int-1-attach").fire("click");
    await flush();
    const urlInput = byFocusKey(page, "radar-int-1-url");
    urlInput.value = "https://exemplo.test/notas";
    urlInput.fire("input");
    byFocusKey(page, "radar-int-1-url-save").fire("click");
    await flush();
    assert.ok(liberarGravacao, "a gravação chegou ao bridge");

    const novoTema = byFocusKey(page, "radar-novo-tema");
    novoTema.focus();
    assert.equal(
      document.activeElement,
      novoTema,
      "dono foi para o campo de novo tema",
    );

    liberarGravacao();
    await flush();

    assert.equal(
      byFocusKey(page, "radar-int-1-edit-source") !== undefined,
      true,
      "a linha foi salva e mostra Editar fonte",
    );
    // O redesenho recria o campo com a mesma data-focus-key: compara a chave, não o nó.
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "radar-novo-tema",
      "salvar não rouba o foco de quem já saiu da linha",
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("edição inline de groupKeyword exibe dropdown de grupos, pré-preenche campos, testa com keywords/cooldown e salva via vigia_update", async () => {
  const byFocusKey = (node, key) =>
    [
      ...node.find("button"),
      ...node.find("select"),
      ...node.find("input"),
    ].find((el) => el.getAttribute("data-focus-key") === key);
  const originalInvoke = internals.invoke;
  const calls = [];
  let current = view({
    vigias: [
      watcher({
        id: "v-grp",
        kind: "groupKeyword",
        target: "Grupo Arquivado",
        targetId: "1111222233334444",
        keywords: ["urgente", "fatura"],
        urgent: true,
        cooldownMin: 20,
        ci: null,
      }),
    ],
    chats: [
      { chatId: "aaaaaaaaaaaaaaaa", name: "Ana Sintetica", isGroup: false },
      { chatId: "bbbbbbbbbbbbbbbb", name: "Equipe Ops", isGroup: true },
    ],
  });

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_test") {
      return {
        kind: "groupKeyword",
        target: args.target,
        windowDays: 7,
        total: 2,
        items: [
          {
            atMs: new Date(2026, 11, 15, 19, 30).getTime(),
            detail: "Palavra-chave detectada no grupo",
          },
        ],
      };
    }
    if (cmd === "vigia_update") {
      current = view({
        ...current,
        vigias: current.vigias.map((w) =>
          w.id === args.id
            ? {
                ...w,
                target:
                  current.chats.find((c) => c.chatId === args.target)?.name ??
                  args.target,
                targetId: args.target,
                keywords: args.keywords ?? w.keywords,
                urgent: args.urgent ?? w.urgent,
                cooldownMin: args.cooldownMin ?? w.cooldownMin,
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

    // Abre edição inline no vigia groupKeyword.
    byFocusKey(page, "vigia-v-grp-edit").fire("click");
    await flush();

    // Deve renderizar select de grupo (preservando o grupo atual ausente de chats), nunca input de remetente.
    const groupSelect = byFocusKey(page, "vigia-v-grp-edit-target");
    assert.equal(groupSelect.tagName, "SELECT");
    assert.equal(groupSelect.value, "1111222233334444");
    const optionValues = groupSelect
      .find("option")
      .map((o) => o.getAttribute("value"));
    assert.ok(
      optionValues.includes("1111222233334444"),
      "preserva grupo atual ausente da lista de chats",
    );
    assert.ok(
      optionValues.includes("bbbbbbbbbbbbbbbb"),
      "lista grupos disponíveis",
    );
    assert.ok(
      !optionValues.includes("aaaaaaaaaaaaaaaa"),
      "não mistura conversas individuais no dropdown de grupos",
    );

    const kwInput = byFocusKey(page, "vigia-v-grp-edit-keywords");
    assert.equal(kwInput.value, "urgente, fatura");

    const cdInput = byFocusKey(page, "vigia-v-grp-edit-cooldown");
    assert.equal(cdInput.value, "20");

    const urgentToggle = byFocusKey(page, "vigia-v-grp-edit-urgent");
    assert.equal(urgentToggle.getAttribute("aria-checked"), "true");

    // Palavras-chave vazias bloqueiam tanto Testar quanto Salvar sem chamar o backend.
    kwInput.value = "   ";
    kwInput.fire("input");
    byFocusKey(page, "vigia-v-grp-edit-test").fire("click");
    await flush();
    assert.equal(calls.filter((c) => c[0] === "vigia_test").length, 0);
    assert.equal(page.find(".vg-test-error").length, 1);

    byFocusKey(page, "vigia-v-grp-edit-save").fire("click");
    await flush();
    assert.equal(calls.filter((c) => c[0] === "vigia_update").length, 0);
    assert.match(page.find(".ac-error")[0].textContent, /palavra-chave/i);

    // Atualiza grupo, palavras-chave, espera e urgência; testa antes de salvar.
    const nextGroupSelect = byFocusKey(page, "vigia-v-grp-edit-target");
    nextGroupSelect.value = "bbbbbbbbbbbbbbbb";
    nextGroupSelect.fire("change");

    const nextKwInput = byFocusKey(page, "vigia-v-grp-edit-keywords");
    nextKwInput.value = "incidente, prazo";
    nextKwInput.fire("input");

    const nextCdInput = byFocusKey(page, "vigia-v-grp-edit-cooldown");
    nextCdInput.value = "30";
    nextCdInput.fire("input");

    const nextUrgentToggle = byFocusKey(page, "vigia-v-grp-edit-urgent");
    nextUrgentToggle.fire("click");

    byFocusKey(page, "vigia-v-grp-edit-test").fire("click");
    await flush();
    assert.deepEqual(
      calls.find((c) => c[0] === "vigia_test"),
      [
        "vigia_test",
        {
          kind: "groupKeyword",
          target: "bbbbbbbbbbbbbbbb",
          keywords: ["incidente", "prazo"],
          cooldownMin: 30,
        },
      ],
    );
    assert.match(
      page.find(".vg-test-preview")[0].textContent,
      /2 alertas nos últimos 7 dias/,
    );
    assert.match(
      page.find(".vg-test-preview")[0].textContent,
      /Palavra-chave detectada no grupo/,
    );

    // Salva edição e verifica payload completo com o mesmo id estável.
    byFocusKey(page, "vigia-v-grp-edit-save").fire("click");
    await flush();
    assert.deepEqual(
      calls.find((c) => c[0] === "vigia_update"),
      [
        "vigia_update",
        {
          id: "v-grp",
          target: "bbbbbbbbbbbbbbbb",
          keywords: ["incidente", "prazo"],
          urgent: false,
          cooldownMin: 30,
        },
      ],
    );
    assert.equal(page.find(".vg-edit-row").length, 0);
    assert.match(page.find(".vg-watcher-row")[0].textContent, /Equipe Ops/);
    assert.match(page.find(".vg-watcher-row")[0].textContent, /30 min/);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("edição inline de groupKeyword ignora cooldown vazio e restaura valor guardado ao sair do campo", async () => {
  const byFocusKey = (node, key) =>
    [
      ...node.find("button"),
      ...node.find("input"),
      ...node.find("select"),
    ].find((el) => el.getAttribute("data-focus-key") === key);
  const originalInvoke = internals.invoke;
  const calls = [];
  let current = view({
    vigias: [
      watcher({
        id: "v-grp-cd",
        kind: "groupKeyword",
        target: "Família",
        targetId: "aaaaaaaaaaaaaaaa",
        intervalMin: 5,
        enabled: true,
        keywords: ["urgente"],
        urgent: false,
        cooldownMin: 20,
        ci: null,
      }),
    ],
    chats: [{ chatId: "aaaaaaaaaaaaaaaa", name: "Família", isGroup: true }],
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
                keywords: args.keywords ?? w.keywords,
                urgent: args.urgent ?? w.urgent,
                cooldownMin: args.cooldownMin ?? w.cooldownMin,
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

    byFocusKey(page, "vigia-v-grp-cd-edit").fire("click");
    await flush();

    const cdInput = byFocusKey(page, "vigia-v-grp-cd-edit-cooldown");
    assert.equal(cdInput.value, "20");

    // Apagar o campo não altera o cooldown guardado para 1 min.
    cdInput.value = "";
    cdInput.fire("input");
    assert.equal(cdInput.value, "");

    // Ao sair do campo vazio, ele volta a exibir o valor guardado.
    cdInput.fire("blur");
    assert.equal(cdInput.value, "20");

    // Também restaura no evento change se ficar vazio e salva 20.
    cdInput.value = "";
    cdInput.fire("change");
    assert.equal(cdInput.value, "20");

    byFocusKey(page, "vigia-v-grp-cd-edit-save").fire("click");
    await flush();
    assert.deepEqual(
      calls.find((c) => c[0] === "vigia_update"),
      [
        "vigia_update",
        {
          id: "v-grp-cd",
          target: "aaaaaaaaaaaaaaaa",
          keywords: ["urgente"],
          urgent: false,
          cooldownMin: 20,
        },
      ],
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("Testar no formulário de novo vigia groupKeyword valida palavras-chave e envia keywords e cooldownMin", async () => {
  const byFocusKey = (node, key) =>
    [
      ...node.find("button"),
      ...node.find("select"),
      ...node.find("input"),
    ].find((el) => el.getAttribute("data-focus-key") === key);
  const originalInvoke = internals.invoke;
  const calls = [];
  const current = view({
    vigias: [],
    chats: [{ chatId: "bbbbbbbbbbbbbbbb", name: "Equipe Ops", isGroup: true }],
  });

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_test") {
      return {
        kind: "groupKeyword",
        target: args.target,
        windowDays: 7,
        total: 1,
        items: [
          {
            atMs: new Date(2026, 11, 15, 20, 0).getTime(),
            detail: "Palavra-chave detectada no grupo",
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

    const kindSelect = byFocusKey(page, "vigia-add-kind");
    kindSelect.value = "groupKeyword";
    kindSelect.fire("change");
    await flush();

    const groupSelect = byFocusKey(page, "vigia-add-target");
    groupSelect.value = "bbbbbbbbbbbbbbbb";
    groupSelect.fire("change");

    // Sem palavras-chave: erro inline sem chamar vigia_test.
    byFocusKey(page, "vigia-add-test").fire("click");
    await flush();
    assert.equal(calls.filter((c) => c[0] === "vigia_test").length, 0);
    assert.equal(page.find(".vg-test-error").length, 1);

    // Com palavras-chave e cooldown válidos: chama vigia_test com os parâmetros.
    const kwInput = byFocusKey(page, "vigia-add-keywords");
    kwInput.value = "deploy, incidente";
    kwInput.fire("input");
    const cdInput = byFocusKey(page, "vigia-add-cooldown");
    cdInput.value = "25";
    cdInput.fire("input");

    byFocusKey(page, "vigia-add-test").fire("click");
    await flush();
    assert.deepEqual(
      calls.find((c) => c[0] === "vigia_test"),
      [
        "vigia_test",
        {
          kind: "groupKeyword",
          target: "bbbbbbbbbbbbbbbb",
          keywords: ["deploy", "incidente"],
          cooldownMin: 25,
        },
      ],
    );
    assert.match(
      page.find(".vg-test-preview")[0].textContent,
      /1 alerta nos últimos 7 dias/,
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("hub.css define regras de layout para .vg-urgent-row, .vg-brief-feedback e presets ocultos", () => {
  const css = readFileSync(
    new URL("../src/hub/hub.css", import.meta.url),
    "utf8",
  );
  assert.match(
    css,
    /\.vg-urgent-row\s*\{[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;[^}]*gap:\s*8px;[^}]*cursor:\s*pointer;/s,
  );
  assert.match(
    css,
    /\.vg-brief-feedback\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*8px;/s,
  );
  assert.match(
    css,
    /\.vg-brief-snooze-presets\[hidden\]\s*\{[^}]*display:\s*none;/s,
  );
  // Campo dentro de .hub-field (coluna): sem a base de 200px, que viraria altura.
  assert.match(
    css,
    /\.vg-edit-row \.hub-field \.hub-input\s*\{[^}]*flex:\s*none;/s,
  );
});

test("radar: campo opcional Trecho da página ao criar e editar vigia de radar", async () => {
  const originalInvoke = internals.invoke;
  const calls = [];
  const interessesPayload = {
    ativos: [
      {
        id: "int-1",
        tema: "Preços Sintéticos",
        fonte: "dono",
        estado: "ativo",
        desdeMs: Date.UTC(2026, 11, 5, 15, 30),
      },
    ],
    sugeridos: [],
  };
  let current = view({
    defaults: { ...view().defaults, radar: 30 },
    vigias: [],
  });

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_interesses") return interessesPayload;
    if (cmd === "vigia_add") {
      current = view({
        vigias: [
          watcher({
            id: "v-rad-trecho",
            kind: "radar",
            target: args.target.split("|")[1] ?? args.target,
            targetId: args.target,
            radarTrecho: args.radarTrecho ?? null,
            ci: null,
          }),
        ],
      });
      return current;
    }
    if (cmd === "vigia_update") {
      current = view({
        vigias: current.vigias.map((w) =>
          w.id === args.id
            ? {
                ...w,
                targetId: args.target,
                target: args.target.split("|")[1] ?? args.target,
                radarTrecho:
                  "radarTrecho" in args
                    ? args.radarTrecho || null
                    : w.radarTrecho,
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

    const kindSel = byRadarFocusKey(page, "vigia-add-kind");
    kindSel.value = "radar";
    kindSel.fire("change");
    await flush();

    const interestSel = byRadarFocusKey(page, "vigia-add-radar-interest");
    interestSel.value = "int-1";
    interestSel.fire("change");
    const urlInput = byRadarFocusKey(page, "vigia-add-radar-url");
    urlInput.value = "https://exemplo.test/precos";
    urlInput.fire("input");
    const trechoInput = byRadarFocusKey(page, "vigia-add-radar-trecho");
    assert.ok(trechoInput, "campo Trecho da página existe ao criar");
    trechoInput.value = "Plano Pro";
    trechoInput.fire("input");

    byRadarFocusKey(page, "vigia-add-submit").fire("click");
    await flush();

    assert.deepEqual(
      calls.find((c) => c[0] === "vigia_add"),
      [
        "vigia_add",
        {
          kind: "radar",
          target: "int-1|https://exemplo.test/precos",
          intervalMin: 30,
          radarTrecho: "Plano Pro",
        },
      ],
    );
    assert.match(radarCards(page)[0].textContent, /Trecho: Plano Pro/);

    // Editar: pré-preenche Trecho da página e limpar envia "".
    byRadarFocusKey(page, "vigia-v-rad-trecho-edit").fire("click");
    await flush();
    const editTrecho = byRadarFocusKey(
      page,
      "vigia-v-rad-trecho-edit-radar-trecho",
    );
    assert.equal(editTrecho.value, "Plano Pro");
    editTrecho.value = "";
    editTrecho.fire("input");
    byRadarFocusKey(page, "vigia-v-rad-trecho-edit-save").fire("click");
    await flush();

    assert.deepEqual(
      calls.find((c) => c[0] === "vigia_update"),
      [
        "vigia_update",
        {
          id: "v-rad-trecho",
          target: "int-1|https://exemplo.test/precos",
          radarTrecho: "",
        },
      ],
    );
    assert.doesNotMatch(radarCards(page)[0].textContent, /Trecho:/);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("radar: Ver amostra chama vigia_radar_amostra, ocupa botão, mostra texto sem HTML, isolado e motivo", async () => {
  const originalInvoke = internals.invoke;
  const calls = [];
  let resolveAmostra;
  let modo = "isolado";
  const current = view({ vigias: [] });

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_interesses") return { ativos: [], sugeridos: [] };
    if (cmd === "vigia_radar_amostra") {
      return await new Promise((resolve) => {
        resolveAmostra = () => {
          if (modo === "isolado") {
            resolve({
              amostra: "Preço atual <script>alert(1)</script> R$ 99",
              isolado: true,
              motivo: null,
            });
          } else {
            resolve({
              amostra: "",
              isolado: false,
              motivo: "A página pediu login.",
            });
          }
        };
      });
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

    const urlInput = byRadarFocusKey(page, "vigia-add-radar-url");
    urlInput.value = "https://exemplo.test/pagina";
    urlInput.fire("input");
    const trechoInput = byRadarFocusKey(page, "vigia-add-radar-trecho");
    trechoInput.value = "Preço";
    trechoInput.fire("input");

    byRadarFocusKey(page, "vigia-add-radar-sample").focus();
    byRadarFocusKey(page, "vigia-add-radar-sample").fire("click");
    await flush();

    const sampleBtn = byRadarFocusKey(page, "vigia-add-radar-sample");
    assert.equal(Boolean(sampleBtn.disabled), false);
    assert.equal(sampleBtn.getAttribute("aria-disabled"), "true");
    assert.equal(sampleBtn.getAttribute("aria-busy"), "true");
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "vigia-add-radar-sample",
    );
    assert.match(page.textContent, /Lendo amostra…/);

    // Clique repetido enquanto ocupado é ignorado.
    sampleBtn.fire("click");
    assert.equal(calls.filter((c) => c[0] === "vigia_radar_amostra").length, 1);

    resolveAmostra();
    await flush();

    assert.deepEqual(
      calls.find((c) => c[0] === "vigia_radar_amostra"),
      [
        "vigia_radar_amostra",
        { url: "https://exemplo.test/pagina", trecho: "Preço" },
      ],
    );
    const settledSampleBtn = byRadarFocusKey(page, "vigia-add-radar-sample");
    assert.equal(Boolean(settledSampleBtn.disabled), false);
    assert.equal(settledSampleBtn.getAttribute("aria-disabled"), null);
    assert.equal(settledSampleBtn.getAttribute("aria-busy"), null);
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "vigia-add-radar-sample",
    );
    assert.match(page.textContent, /Lido sem a sua conta/);
    assert.match(
      page.textContent,
      /Preço atual <script>alert\(1\)<\/script> R\$ 99/,
    );
    assert.equal(page.find("script").length, 0);

    // Quando não deu para ler, mostra o motivo.
    modo = "motivo";
    byRadarFocusKey(page, "vigia-add-radar-sample").fire("click");
    await flush();
    resolveAmostra();
    await flush();
    assert.match(page.textContent, /A página pediu login\./);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("radar: resposta atrasada de vigia_radar_amostra para URL antiga é descartada", async () => {
  const originalInvoke = internals.invoke;
  let resolveAntiga;
  const current = view({ vigias: [] });

  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "vigia_interesses") return { ativos: [], sugeridos: [] };
    if (cmd === "vigia_radar_amostra") {
      return await new Promise((resolve) => {
        resolveAntiga = () =>
          resolve({
            amostra: "TEXTO DA URL ANTIGA",
            isolado: true,
            motivo: null,
          });
      });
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

    const urlInput = byRadarFocusKey(page, "vigia-add-radar-url");
    urlInput.value = "https://antiga.exemplo.test/a";
    urlInput.fire("input");
    byRadarFocusKey(page, "vigia-add-radar-sample").fire("click");
    await flush();

    // Usuário muda a URL antes da resposta antiga voltar.
    const urlInputAtual = byRadarFocusKey(page, "vigia-add-radar-url");
    urlInputAtual.value = "https://nova.exemplo.test/b";
    urlInputAtual.fire("input");
    await flush();

    assert.equal(
      byRadarFocusKey(page, "vigia-add-radar-sample").getAttribute("aria-busy"),
      null,
    );

    resolveAntiga();
    await flush();
    assert.doesNotMatch(page.textContent, /TEXTO DA URL ANTIGA/);
    assert.doesNotMatch(page.textContent, /Lido sem a sua conta/);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("radar: mudar Trecho da página invalida leitura em curso e limpa amostra antiga ao criar e ao editar", async () => {
  const originalInvoke = internals.invoke;
  let resolveAmostra;
  let amostraTexto = "AMOSTRA DO TRECHO ANTIGO";
  const current = view({
    vigias: [
      watcher({
        id: "v-rad-1",
        kind: "radar",
        target: "https://exemplo.test/pagina",
        targetId: "int-1|https://exemplo.test/pagina",
        radarTrecho: "Preço",
        ci: null,
      }),
    ],
  });

  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "vigia_interesses") {
      return {
        ativos: [
          {
            id: "int-1",
            tema: "Preços",
            fonte: "dono",
            estado: "ativo",
            desdeMs: 1,
          },
        ],
        sugeridos: [],
      };
    }
    if (cmd === "vigia_radar_amostra") {
      return await new Promise((resolve) => {
        const texto = amostraTexto;
        resolveAmostra = () =>
          resolve({
            amostra: texto,
            isolado: true,
            motivo: null,
          });
      });
    }
    return current;
  };

  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    // 1. Ao criar: mostra amostra carregada, mudar trecho remove amostra antiga.
    const kindSel = byRadarFocusKey(page, "vigia-add-kind");
    kindSel.value = "radar";
    kindSel.fire("change");
    await flush();

    const addUrl = byRadarFocusKey(page, "vigia-add-radar-url");
    addUrl.value = "https://exemplo.test/pagina";
    addUrl.fire("input");
    const addTrecho = byRadarFocusKey(page, "vigia-add-radar-trecho");
    addTrecho.value = "Preço";
    addTrecho.fire("input");

    byRadarFocusKey(page, "vigia-add-radar-sample").fire("click");
    await flush();
    resolveAmostra();
    await flush();
    assert.match(page.textContent, /AMOSTRA DO TRECHO ANTIGO/);

    const addTrechoDepois = byRadarFocusKey(page, "vigia-add-radar-trecho");
    addTrechoDepois.focus();
    addTrechoDepois.value = "Plano Pro";
    addTrechoDepois.fire("input");
    await flush();
    assert.doesNotMatch(
      page.textContent,
      /AMOSTRA DO TRECHO ANTIGO/,
      "amostra velha some ao mudar o trecho na criação",
    );

    // 1b. Ao criar: resposta atrasada após mudar trecho em voo é descartada.
    amostraTexto = "AMOSTRA ATRASADA CRIACAO";
    byRadarFocusKey(page, "vigia-add-radar-sample").fire("click");
    await flush();
    const addTrechoEmVoo = byRadarFocusKey(page, "vigia-add-radar-trecho");
    addTrechoEmVoo.value = "Outro trecho";
    addTrechoEmVoo.fire("input");
    await flush();
    assert.equal(
      byRadarFocusKey(page, "vigia-add-radar-sample").getAttribute("aria-busy"),
      null,
    );
    resolveAmostra();
    await flush();
    assert.doesNotMatch(page.textContent, /AMOSTRA ATRASADA CRIACAO/);

    // 2. Ao editar: mudar trecho remove amostra antiga e descarta leitura atrasada.
    byRadarFocusKey(page, "vigia-v-rad-1-edit").fire("click");
    await flush();
    amostraTexto = "AMOSTRA EDIT ANTIGA";
    byRadarFocusKey(page, "vigia-v-rad-1-edit-radar-sample").fire("click");
    await flush();
    resolveAmostra();
    await flush();
    assert.match(page.textContent, /AMOSTRA EDIT ANTIGA/);

    const editTrechoDepois = byRadarFocusKey(
      page,
      "vigia-v-rad-1-edit-radar-trecho",
    );
    editTrechoDepois.value = "Novo trecho";
    editTrechoDepois.fire("input");
    await flush();
    assert.doesNotMatch(
      page.textContent,
      /AMOSTRA EDIT ANTIGA/,
      "amostra velha some ao mudar o trecho na edição",
    );

    amostraTexto = "AMOSTRA ATRASADA EDICAO";
    byRadarFocusKey(page, "vigia-v-rad-1-edit-radar-sample").fire("click");
    await flush();
    const editTrechoEmVoo = byRadarFocusKey(
      page,
      "vigia-v-rad-1-edit-radar-trecho",
    );
    editTrechoEmVoo.value = "Trecho final";
    editTrechoEmVoo.fire("input");
    await flush();
    assert.equal(
      byRadarFocusKey(page, "vigia-v-rad-1-edit-radar-sample").getAttribute(
        "aria-busy",
      ),
      null,
    );
    resolveAmostra();
    await flush();
    assert.doesNotMatch(page.textContent, /AMOSTRA ATRASADA EDICAO/);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("radar: Ver amostra não isolada anuncia role=status ao concluir, reanuncia após reset e preserva foco na edição", async () => {
  const originalInvoke = internals.invoke;
  const calls = [];
  let resolveAmostra;
  let fetchCount = 0;
  const current = view({
    vigias: [
      watcher({
        id: "v-rad-status",
        kind: "radar",
        target: "https://exemplo.test/pagina",
        targetId: "int-1|https://exemplo.test/pagina",
        radarTrecho: "Preço",
        ci: null,
      }),
    ],
  });

  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_interesses") {
      return {
        ativos: [
          {
            id: "int-1",
            tema: "Preços",
            fonte: "dono",
            estado: "ativo",
            desdeMs: 1,
          },
        ],
        sugeridos: [],
      };
    }
    if (cmd === "vigia_radar_amostra") {
      fetchCount += 1;
      return await new Promise((resolve) => {
        resolveAmostra = () =>
          resolve({
            amostra: `Texto público da página #${fetchCount}`,
            isolado: false,
            motivo: null,
          });
      });
    }
    return current;
  };

  try {
    const page = root();
    await vigiaPage(page, makeCtx());
    await flush();

    byRadarFocusKey(page, "vigia-v-rad-status-edit").fire("click");
    await flush();

    const editSampleBtn = () =>
      byRadarFocusKey(page, "vigia-v-rad-status-edit-radar-sample");

    // Primeira leitura: mantém foco no botão durante busy e após concluir.
    editSampleBtn().focus();
    editSampleBtn().fire("click");
    await flush();
    assert.equal(Boolean(editSampleBtn().disabled), false);
    assert.equal(editSampleBtn().getAttribute("aria-busy"), "true");
    assert.equal(editSampleBtn().getAttribute("aria-disabled"), "true");
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "vigia-v-rad-status-edit-radar-sample",
    );
    // Clique reentrante ignorado enquanto ocupado.
    editSampleBtn().fire("click");
    assert.equal(calls.filter((c) => c[0] === "vigia_radar_amostra").length, 1);

    resolveAmostra();
    await flush();
    assert.equal(Boolean(editSampleBtn().disabled), false);
    assert.equal(editSampleBtn().getAttribute("aria-busy"), null);
    assert.equal(editSampleBtn().getAttribute("aria-disabled"), null);
    assert.equal(
      document.activeElement?.getAttribute("data-focus-key"),
      "vigia-v-rad-status-edit-radar-sample",
    );

    const statusEls1 = page
      .find(".vg-radar-sample")[0]
      .find("div")
      .filter((n) => n.getAttribute("role") === "status");
    assert.equal(statusEls1.length, 1);
    assert.match(statusEls1[0].textContent, /Amostra carregada\./);
    assert.match(page.textContent, /Texto público da página #1/);

    // Segunda leitura: dedupeKey :ready foi resetada em runRadarSample(), anunciando novamente.
    const politeRegion = document.body.querySelector(
      '[data-live-region="polite"]',
    );
    assert.ok(politeRegion);
    politeRegion.textContent = "";

    editSampleBtn().fire("click");
    await flush();
    resolveAmostra();
    await flush();
    await new Promise((r) => setTimeout(r, 80));

    const statusEls2 = page
      .find(".vg-radar-sample")[0]
      .find("div")
      .filter((n) => n.getAttribute("role") === "status");
    assert.equal(statusEls2.length, 1);
    assert.match(statusEls2[0].textContent, /Amostra carregada\./);
    assert.match(page.textContent, /Texto público da página #2/);
    assert.match(
      politeRegion.textContent,
      /Amostra carregada\./,
      "nova leitura reanuncia conclusão após resetBannerDedupe",
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});
