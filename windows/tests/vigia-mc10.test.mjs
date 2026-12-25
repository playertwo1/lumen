// MC10: vigia de PRs por repositório, aviso com origem e link, pausa só da parte do GitHub
// e reversão quando salvar a pausa falha.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush, makeCtxFor } from "./helpers.mjs";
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

const { vigiaPage } = await import("../src/hub/pages/vigia.ts");
const vigia = await import("../src/core/vigia.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);
setLanguage("pt-BR");

const baseView = (extra = {}) => ({
  summaryOn: true,
  summaryHour: 8,
  summaryMin: 0,
  summaryDay: "",
  beforeOn: false,
  afterOn: false,
  mcResumoPausado: false,
  mcResumo: {
    pausado: false,
    lidoEmMs: null,
    reposLidos: 0,
    prsAbertas: null,
    prsFechadas: null,
    prsIntegradas: null,
    ciFalho: null,
    conflitos: null,
    revisaoPendente: null,
    mudancasPedidas: null,
    tarefasTotal: 2,
    tarefasConcluidas: 1,
    tarefasBloqueadas: 1,
    sugestoes: ["Destravar 1 tarefa(s) bloqueada(s) no quadro técnico."],
  },
  ownChat: false,
  vigias: [],
  chats: [],
  recent: [],
  latestSummary: null,
  recentAlerts: [],
  recentBefores: [],
  recentAfters: [],
  maxVigias: 12,
  minInterval: 1,
  maxInterval: 1440,
  defaults: {
    message: 5,
    groupKeyword: 5,
    mail: 5,
    ci: 10,
    prStatus: 10,
    taskToday: 30,
    quota: 15,
    radar: 30,
  },
  running: false,
  ...extra,
});

const findAll = (node, pred, out = []) => {
  if (!node) return out;
  if (pred(node)) out.push(node);
  for (const child of node.children ?? []) findAll(child, pred, out);
  return out;
};

const allText = (node) =>
  (node.textContent ?? "") + (node.children ?? []).map(allText).join(" ");

test("mc10: helpers validam alvo e formatam aviso de PR com origem e link seguro", () => {
  assert.equal(vigia.needsTarget("prStatus"), true);
  assert.equal(vigia.targetError("prStatus", "dono/piloto"), null);
  assert.ok(vigia.targetError("prStatus", "invalido"));

  const text = vigia.alertBriefText({
    atMs: 1_700_000_000_000,
    kind: "prEvent",
    repo: "dono/piloto",
    sha: "abc123",
    workflow: "",
    prNumber: 42,
    estado: "ci_falhou",
    origem: "GitHub",
    idadeMs: 120_000,
    acaoSugerida: "Ver a falha de verificação na PR.",
    sourceUrl: "https://github.com/dono/piloto/pull/42",
  });
  assert.ok(text.includes("PR #42"));
  assert.ok(text.includes("GitHub · dono/piloto"));
  assert.ok(text.includes("verificação falhou"));
  assert.equal(
    vigia.safeExternalPrUrl("https://github.com/dono/piloto/pull/42"),
    "https://github.com/dono/piloto/pull/42",
  );
  assert.equal(vigia.safeExternalPrUrl("javascript:alert(1)"), null);
});

test("mc10: adicionar e ligar vigia de PR mostra aviso com origem e link", async () => {
  let state = baseView({
    recentAlerts: [
      {
        atMs: 1_700_000_000_000,
        kind: "prEvent",
        repo: "dono/piloto",
        sha: "abc123",
        workflow: "",
        prNumber: 42,
        estado: "conflito",
        origem: "GitHub",
        idadeMs: 3_600_000,
        acaoSugerida: "Resolver o conflito antes de seguir.",
        sourceUrl: "https://github.com/dono/piloto/pull/42",
      },
    ],
  });
  const calls = [];
  internals.invoke = async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "vigia_view") return state;
    if (cmd === "vigia_interesses") {
      return { ativos: [], sugeridos: [], limite: 20, maxSugeridos: 3 };
    }
    if (cmd === "vigia_add") {
      state = baseView({
        vigias: [
          {
            id: "vg-pr-1",
            kind: "prStatus",
            target: args.target,
            targetId: args.target,
            intervalMin: args.intervalMin,
            enabled: false,
            offByFailures: false,
            failures: 0,
            nextMs: 0,
            ci: null,
            history: [],
          },
        ],
        recentAlerts: state.recentAlerts,
      });
      return state;
    }
    if (cmd === "vigia_set_enabled") {
      state = baseView({
        vigias: state.vigias.map((w) =>
          w.id === args.id ? { ...w, enabled: args.enabled } : w,
        ),
        recentAlerts: state.recentAlerts,
      });
      return state;
    }
    return state;
  };
  try {
    const page = document.createElement("div");
    await vigiaPage(page, makeCtx());
    await flush();

    // Aviso com origem e link seguro da PR.
    const text = allText(page);
    assert.ok(text.includes("PR #42"));
    assert.ok(text.includes("GitHub · dono/piloto"));
    const abrir = findAll(
      page,
      (n) =>
        n.getAttribute?.("data-focus-key") ===
        "vigia-pr-dono/piloto-42-conflito",
    );
    assert.equal(abrir.length, 1);
    abrir[0].fire("click");
    await flush();
    assert.deepEqual(calls.find(([cmd]) => cmd === "open_url")?.[1], {
      url: "https://github.com/dono/piloto/pull/42",
    });

    // Sem leitura do GitHub, nunca mostra zero como fato.
    assert.ok(text.includes("GitHub: sem leitura ainda."));
    assert.ok(text.includes("Fatos"));
    assert.ok(text.includes("Sugestões"));

    // Adiciona vigia prStatus (nasce desligado).
    const kindSel = findAll(
      page,
      (n) => n.getAttribute?.("data-focus-key") === "vigia-add-kind",
    )[0];
    kindSel.value = "prStatus";
    kindSel.fire("change");
    await flush();

    const targetInput = findAll(
      page,
      (n) => n.getAttribute?.("data-focus-key") === "vigia-add-target",
    )[0];
    targetInput.value = "dono/piloto";
    targetInput.fire("input");

    const submit = findAll(
      page,
      (n) => n.getAttribute?.("data-focus-key") === "vigia-add-submit",
    )[0];
    submit.fire("click");
    await flush();

    assert.equal(state.vigias.length, 1);
    assert.equal(state.vigias[0].kind, "prStatus");
    assert.equal(state.vigias[0].enabled, false);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("mc10: pausar pausa só a parte do GitHub e falha ao salvar volta atrás", async () => {
  let state = baseView();
  let failPause = false;
  internals.invoke = async (cmd, args) => {
    if (cmd === "vigia_view") return state;
    if (cmd === "vigia_interesses") {
      return { ativos: [], sugeridos: [], limite: 20, maxSugeridos: 3 };
    }
    if (cmd === "vigia_set_mc_resumo_pausado") {
      if (failPause) throw new Error("falha simulada");
      state = baseView({
        summaryOn: true,
        mcResumoPausado: args.pausado,
        mcResumo: { ...state.mcResumo, pausado: args.pausado },
      });
      return state;
    }
    return state;
  };
  try {
    const page = document.createElement("div");
    await vigiaPage(page, makeCtx());
    await flush();

    const pauseBtn = findAll(
      page,
      (n) => n.getAttribute?.("data-focus-key") === "vigia-mc-resumo-pause",
    )[0];
    assert.ok(pauseBtn);
    pauseBtn.fire("click");
    await flush();

    // Resumo diário continua ligado; só a parte do GitHub/quadro pausa.
    assert.equal(state.summaryOn, true);
    assert.equal(state.mcResumoPausado, true);
    assert.ok(
      allText(page).includes("Parte de GitHub e quadro técnico pausada."),
    );

    // Agora simula falha ao salvar: a tela volta ao estado gravado (pausado).
    failPause = true;
    const resumeBtn = findAll(
      page,
      (n) => n.getAttribute?.("data-focus-key") === "vigia-mc-resumo-pause",
    )[0];
    resumeBtn.fire("click");
    await flush();

    assert.equal(state.mcResumoPausado, true);
    assert.ok(
      allText(page).includes("Parte de GitHub e quadro técnico pausada."),
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("mc10: leitura atrasada não desfaz a pausa", async () => {
  let atrasada = null;
  let leituras = 0;
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd === "vigia_view") {
      if (leituras++ === 0) return baseView();
      return new Promise((resolve) => {
        atrasada = () => resolve(baseView());
      });
    }
    if (cmd === "vigia_set_mc_resumo_pausado") {
      return baseView({ mcResumoPausado: args.pausado });
    }
    return cmd === "vigia_interesses"
      ? { ativos: [], sugeridos: [], limite: 20, maxSugeridos: 3 }
      : null;
  };
  try {
    const page = document.createElement("div");
    await vigiaPage(page, makeCtx());
    await flush();
    emit("vigia-changed");
    await flush();
    assert.ok(atrasada);
    findAll(
      page,
      (n) => n.getAttribute?.("data-focus-key") === "vigia-mc-resumo-pause",
    )[0].fire("click");
    await flush();
    atrasada();
    await flush();
    assert.ok(
      allText(page).includes("Parte de GitHub e quadro técnico pausada."),
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});
