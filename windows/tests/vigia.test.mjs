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
    return view();
  };
  const page = root();
  await vigiaPage(page, makeCtx());
  await flush();
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["vigia_view"],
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
    attempt++;
    if (attempt === 1) throw "Banco de vigias indisponível";
    return view();
  };
  const page = root();
  await vigiaPage(page, makeCtx());
  await flush();
  assert.deepEqual(calls, ["vigia_view"]);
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
  assert.deepEqual(calls, ["vigia_view", "vigia_view"]);
  assert.equal(slot.find(".hub-state-error").length, 0);
  assert.match(page.textContent, /Resumo do dia/);
  internals.invoke = originalInvoke;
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

    const actions = page
      .find(".av-actions")
      .filter((row) => row.children[0]?.textContent === "A cada");
    assert.equal(
      actions.length,
      2,
      "watcher row and add form interval rows rendered",
    );
    for (const row of actions) {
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

  // First open: records clicou once for each unseen brief type.
  await vigiaPage(root(), makeCtx());
  await flush();
  assert.deepEqual(recorded, [
    { alertType: "resumo", outcome: "clicou", targetHash: null },
    { alertType: "antes", outcome: "clicou", targetHash: null },
    { alertType: "vigia", outcome: "clicou", targetHash: null },
  ]);

  // Re-opening with the exact same timestamps does not record again.
  recorded.length = 0;
  await vigiaPage(root(), makeCtx());
  await flush();
  assert.deepEqual(recorded, []);

  // A newer watcher alert timestamp records only "vigia" again.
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
  await vigiaPage(root(), makeCtx());
  await flush();
  assert.deepEqual(recorded, [
    { alertType: "vigia", outcome: "clicou", targetHash: null },
  ]);

  internals.invoke = originalInvoke;
});
