// Outcome ledger instrumentation and adaptive policy checks on island speeches (bom-dia.ts + views/fala.ts).

globalThis.__LUMEN_WINDOWS__ = true;

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { calls, internals, sent } from "./tauri.mjs";

installFakeDom();

const { Falas } = await import("../src/core/bom-dia.ts");
const {
  adiadas,
  bomDia,
  cutucadaCompromisso,
  cutucadaConversa,
  falaAutoPausa,
  falaDaInstrucao,
  fecharDia,
  semLeituraDeTarefas,
} = await import("../src/core/falas.ts");
const { buildFalaView } = await import("../src/views/fala.ts");
const { State } = await import("../src/core/state.ts");
const { IlhaInfo } = await import("../src/core/ilha-info.ts");

const NOW = new Date(2026, 11, 10, 9, 0);
const store = new Map();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  },
});

const original = internals.invoke;
let shown;
let decision;
let silencio;
const host = {
  alert: (view) => {
    shown.push(view);
    return true;
  },
};

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  calls.length = 0;
  store.clear();
  shown = [];
  silencio = false;
  decision = { allowed: true, resumeNotice: false };
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_em_silencio") return silencio;
    if (cmd === "proativo_pode_avisar") return decision;
    if (cmd === "tasks_state")
      return {
        items: [
          {
            id: "1",
            text: "Tarefa 1",
            done: false,
            due_date: "2026-12-10",
            due_time: null,
            priority: "normal",
            alert_minutes: 20,
            created_at: "2026-12-01T00:00:00Z",
          },
        ],
      };
    if (cmd === "painel_board") return { cards: [] };
    return original(cmd, args);
  };
  State.mode = "hidden";
  State.view = "overview";
  State.paused = false;
  State.pendingApproval = null;
  State.quietApp = false;
  State.settings.falaBomDia = true;
  State.settings.falaBomDiaHora = 8;
  State.settings.falaFecharDia = true;
  State.settings.falaFecharDiaHora = 18;
  State.settings.falaCutucadas = true;
  State.settings.falaCaladas = {};
  IlhaInfo.loaded = true;
  IlhaInfo.sources = [];
  IlhaInfo.events = [];
});

afterEach(() => {
  internals.invoke = original;
  mock.timers.reset();
});

test("todas as 5 falas proativas têm Menos disso e registram mostrou, clicou, dispensou e calou", () => {
  const falas = [
    bomDia({
      now: NOW,
      events: [],
      tasks: [],
      waiting: [],
      unreadMail: 0,
      showNames: false,
    }),
    fecharDia(
      [
        {
          id: "t1",
          text: "Revisar",
          done: false,
          due_date: "2026-12-10",
          due_time: null,
          priority: "normal",
          alert_minutes: 20,
          created_at: "2026-12-01T00:00:00Z",
        },
      ],
      NOW,
    ),
    falaDaInstrucao("Alerta da instrução."),
    cutucadaCompromisso(
      {
        id: "e1",
        title: "Reunião",
        startMs: NOW.getTime() + 10 * 60_000,
        endMs: NOW.getTime() + 40 * 60_000,
        source: "google",
        allDay: false,
        tz: null,
        link: null,
      },
      NOW.getTime(),
    ),
    cutucadaConversa(1),
  ];

  const view = buildFalaView({
    setView: () => {},
    collapse: () => {},
    openPainelAt: () => {},
    openSettingsWindow: () => {},
  });

  for (const fala of falas) {
    assert.ok(
      fala.actions.includes("menosDisso"),
      `${fala.kind} deve ter menosDisso`,
    );
    calls.length = 0;
    Falas.show(host, fala);
    view.sync();
    assert.deepEqual(sent("proativo_registrar"), [
      { alertType: fala.kind, outcome: "mostrou", targetHash: null },
    ]);

    const btns = view.el.find("button");
    const firstAction = fala.actions[0];
    const expectedOutcome =
      firstAction === "verDia" ||
      firstAction === "abrirChat" ||
      firstAction === "verAgenda"
        ? "abriu"
        : "clicou";
    btns[0].fire("click");
    assert.deepEqual(sent("proativo_registrar").at(-1), {
      alertType: fala.kind,
      outcome: expectedOutcome,
      targetHash: null,
    });

    const depois = btns.find((b) => b.textContent === "Depois");
    if (depois) {
      Falas.show(host, fala);
      depois.fire("click");
      const preset1h = view.el
        .find("button")
        .find((b) => b.textContent === "1 hora");
      assert.ok(preset1h, "Depois abre presets com opção 1 hora");
      preset1h.fire("click");
      assert.deepEqual(sent("proativo_registrar").at(-1), {
        alertType: fala.kind,
        outcome: "adiou",
        targetHash: null,
        snoozeMs: 60 * 60_000,
      });
    }

    Falas.show(host, fala);
    const menos = btns.find((b) => b.textContent === "Menos disso");
    menos.fire("click");
    assert.deepEqual(sent("proativo_registrar").at(-1), {
      alertType: fala.kind,
      outcome: "calou",
      targetHash: null,
    });
  }
});

test("silêncio e teto de cutucadas registram pulou; pausa automática mostra Religar", async () => {
  silencio = true;
  await Falas.checkBomDia(host, NOW);
  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "bomDia", outcome: "pulou", targetHash: null },
  ]);

  calls.length = 0;
  silencio = false;
  decision = { allowed: false, resumeNotice: true };
  await Falas.checkBomDia(host, NOW);
  assert.equal(Falas.current.kind, "autoPausa");
  assert.deepEqual(Falas.current.actions, ["religar", "fechar"]);

  const view = buildFalaView({
    setView: () => {},
    collapse: () => {},
    openPainelAt: () => {},
    openSettingsWindow: () => {},
  });
  view.sync();
  view.el
    .find("button")
    .find((b) => b.textContent === "Religar")
    .fire("click");
  assert.equal(sent("proativo_religar").length, 1);
});

test("Depois agenda snooze sem texto em localStorage, reentrega após vencer e descarta se resolvido", async () => {
  const t0 = new Date(2026, 11, 10, 18, 0);
  const fala = fecharDia(
    [
      {
        id: "t1",
        text: "Revisar contrato secreto",
        done: false,
        due_date: "2026-12-10",
        due_time: null,
        priority: "normal",
        alert_minutes: 20,
        created_at: "2026-12-01T00:00:00Z",
      },
    ],
    t0,
  );
  // Marca o dia para que checkFecharDia não reabra por conta própria; apenas checkAdiadas reentrega.
  store.set("lumen.falas.fecharDia.ultimoDia", "2026-12-10");
  store.set("lumen.falas.bomDia.ultimoDia", "2026-12-10");

  Falas.show(host, fala);
  Falas.adiarDepois(t0, 60 * 60_000);
  assert.deepEqual(sent("proativo_registrar").at(-1), {
    alertType: "fecharDia",
    outcome: "adiou",
    targetHash: null,
    snoozeMs: 60 * 60_000,
  });
  // Zero personal text stored in localStorage.
  for (const val of store.values()) {
    assert.ok(!val.includes("Revisar contrato secreto"));
  }

  // Antes de vencer (30 min): não reentrega.
  shown = [];
  await Falas.runChecks(host, new Date(t0.getTime() + 30 * 60_000));
  assert.equal(shown.length, 0);

  // Após vencer (61 min), com tarefa ainda aberta: reentrega no ciclo normal.
  await Falas.runChecks(host, new Date(t0.getTime() + 61 * 60_000));
  assert.deepEqual(shown, ["fala"]);
  assert.equal(Falas.current.kind, "fecharDia");

  // Adia novamente e resolve a tarefa antes de vencer: descarta automaticamente.
  const t1 = new Date(t0.getTime() + 62 * 60_000);
  Falas.adiarDepois(t1, 60 * 60_000);
  const prevInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "tasks_state") return { items: [] };
    return prevInvoke(cmd, args);
  };
  shown = [];
  await Falas.runChecks(host, new Date(t1.getTime() + 61 * 60_000));
  assert.equal(shown.length, 0);
});

test("falaAutoPausa, adiadas e semLeituraDeTarefas usam Fechar, nunca abrem snooze e não chamam adiarDepois", () => {
  const nonSnoozeCards = [
    falaAutoPausa(),
    adiadas(2, 0),
    adiadas(0, 1),
    semLeituraDeTarefas(),
  ];

  let collapsed = 0;
  let adiarDepoisCalls = 0;
  const origAdiarDepois = Falas.adiarDepois.bind(Falas);
  Falas.adiarDepois = (...args) => {
    adiarDepoisCalls += 1;
    return origAdiarDepois(...args);
  };

  try {
    const view = buildFalaView({
      setView: () => {},
      collapse: () => {
        collapsed += 1;
      },
      openPainelAt: () => {},
      openSettingsWindow: () => {},
    });

    for (const card of nonSnoozeCards) {
      assert.ok(
        card.actions.includes("fechar"),
        `${card.title} deve expor ação fechar`,
      );
      assert.ok(
        !card.actions.includes("depois"),
        `${card.title} não deve expor ação depois`,
      );

      collapsed = 0;
      calls.length = 0;
      Falas.show(host, card);
      view.sync();

      const fecharBtn = view.el
        .find("button")
        .find((b) => b.textContent === "Fechar");
      assert.ok(fecharBtn, `botão Fechar presente em ${card.title}`);
      assert.equal(fecharBtn.getAttribute("aria-expanded"), null);

      fecharBtn.fire("click");
      assert.equal(collapsed, 1, `Fechar deve recolher ${card.title}`);
      assert.equal(adiarDepoisCalls, 0);
      assert.equal(sent("proativo_registrar").length, 0);
      const snoozeContainer = view.el.querySelector(".fala-snooze-presets");
      assert.equal(snoozeContainer.hidden, true);
      assert.equal(snoozeContainer.children.length, 0);
    }

    // Guarda defensiva: mesmo se um cartão não silenciável trouxer "depois", nunca abre SNOOZE_PRESETS.
    collapsed = 0;
    Falas.show(host, {
      kind: "autoPausa",
      title: "Parei de avisar",
      lines: ["Teste"],
      actions: ["religar", "depois"],
    });
    view.sync();
    const depoisBtn = view.el
      .find("button")
      .find((b) => b.textContent === "Depois");
    assert.ok(depoisBtn);
    assert.equal(depoisBtn.getAttribute("aria-expanded"), null);
    depoisBtn.fire("click");
    assert.equal(collapsed, 1);
    assert.equal(adiarDepoisCalls, 0);
    const snoozeContainer = view.el.querySelector(".fala-snooze-presets");
    assert.equal(snoozeContainer.hidden, true);
    assert.equal(snoozeContainer.children.length, 0);
  } finally {
    Falas.adiarDepois = origAdiarDepois;
  }
});

test("aviso de auto-pausa em pausa ou silêncio fica em trava opaca e drena antes de outros cartões", async () => {
  // 1) Recebido durante State.paused -> trava gravada, não abre ainda.
  State.paused = true;
  const shownWhilePaused = await Falas.receberAutoPausa(host);
  assert.equal(shownWhilePaused, false);
  assert.equal(Falas.temAutoPausaPendente(), true);
  assert.equal(shown.length, 0);
  assert.equal(store.get("lumen.falas.autoPausa.pendente"), "1");

  // 2) Ao despausar, ainda em horário de silêncio -> continua pendente.
  State.paused = false;
  silencio = true;
  await Falas.runChecks(host, NOW);
  assert.equal(Falas.temAutoPausaPendente(), true);
  assert.equal(shown.length, 0);

  // 3) Fora do silêncio, mas ilha ocupada (chat aberto) -> continua pendente.
  silencio = false;
  State.mode = "expanded";
  State.view = "prompt";
  await Falas.runChecks(host, NOW);
  assert.equal(Falas.temAutoPausaPendente(), true);
  assert.equal(shown.length, 0);

  // 4) Ilha livre no próximo ciclo elegível -> exibe falaAutoPausa antes de bomDia e limpa a trava.
  State.mode = "hidden";
  State.view = "overview";
  await Falas.runChecks(host, NOW);
  assert.deepEqual(shown, ["fala"]);
  assert.equal(Falas.current.kind, "autoPausa");
  assert.equal(Falas.temAutoPausaPendente(), false);
  assert.equal(store.has("lumen.falas.autoPausa.pendente"), false);
});

test("Falas.religar limpa a trava pendente de auto-pausa sem exibir cartão depois", async () => {
  State.paused = true;
  await Falas.receberAutoPausa(host);
  assert.equal(Falas.temAutoPausaPendente(), true);

  Falas.religar();
  assert.equal(Falas.temAutoPausaPendente(), false);
  assert.equal(sent("proativo_religar").length, 1);

  State.paused = false;
  shown = [];
  await Falas.checkAutoPausaPendente(host);
  assert.equal(shown.length, 0);
});
