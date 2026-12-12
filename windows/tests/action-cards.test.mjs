// Cartões de ação (OpenBot 01): projeção do cartão de CI a partir das três fixtures, link validado,
// estados explícitos e o cartão de ação simulada. A lógica de decisão mora no Rust (action_cards.rs);
// aqui se confere só o que a página mostra e o que ela deixa clicar.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { settle } from "./helpers.mjs";
import { readFileSync } from "node:fs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, internals, sent } from "./tauri.mjs";
import {
  CI_STALE_AFTER_MS,
  projectActionCard,
  projectCiCard,
  safeGithubUrl,
  shortSha,
} from "../src/core/action-cards.ts";

const fixture = JSON.parse(
  readFileSync(
    new URL("../src-tauri/fixtures/ci_checks.json", import.meta.url),
    "utf8",
  ),
);
const NOW = Date.UTC(2026, 11, 1, 13, 0, 0);
const snapshot = (over = {}) => ({
  source: fixture.source,
  fetchedAtMs: NOW,
  runs: fixture.runs,
  error: null,
  ...over,
});

beforeEach(() => {
  calls.length = 0;
});

test("a fixture traz a execução verde, a falha de código e a indisponibilidade do runner", () => {
  const view = projectCiCard(snapshot(), NOW);
  assert.equal(view.state, "ready");
  assert.equal(view.rows.length, 3);
  const [verde, codigo, runner] = view.rows;
  assert.deepEqual(
    [verde.tone, codigo.tone, runner.tone],
    ["ok", "bad", "warn"],
  );
  assert.equal(verde.label, "Passou");
  assert.match(codigo.label, /erro de código/);
  assert.match(runner.label, /runner/);
  assert.notEqual(
    codigo.label,
    runner.label,
    "falha de código e de infraestrutura não se confundem",
  );
});

test("cada linha mostra repositório, workflow, job, SHA curto, conclusão, hora, fonte e link", () => {
  const view = projectCiCard(snapshot(), NOW);
  const row = view.rows[0];
  assert.equal(row.repo, "exemplo-org/app-demo");
  assert.equal(row.workflow, "CI");
  assert.equal(row.job, "build-and-test");
  assert.equal(row.shortSha, "a1b2c3d");
  assert.match(row.finishedLabel, /\d{2}\/\d{2}/);
  assert.equal(
    row.url,
    "https://github.com/exemplo-org/app-demo/actions/runs/1001",
  );
  assert.equal(view.sourceLabel, "Fixture sintética");
  assert.ok(view.fetchedLabel.length > 0);
});

test("só abre link https do GitHub", () => {
  assert.equal(shortSha("a1b2c3d4e5f6"), "a1b2c3d");
  assert.equal(
    safeGithubUrl("https://github.com/exemplo-org/app-demo/actions/runs/1"),
    "https://github.com/exemplo-org/app-demo/actions/runs/1",
  );
  for (const ruim of [
    "http://github.com/a/b",
    "https://github.com.evil.example/a",
    "https://evil.example/https://github.com/a",
    "https://user:senha@github.com/a",
    "https://github.com:8443/a",
    "javascript:alert(1)",
    "file:///C:/Windows/System32/calc.exe",
    "",
    null,
    undefined,
  ]) {
    assert.equal(safeGithubUrl(ruim), null, String(ruim));
  }
  const view = projectCiCard(
    snapshot({ runs: [{ ...fixture.runs[0], url: "https://evil.example/x" }] }),
    NOW,
  );
  assert.equal(view.rows[0].url, null, "link fora do GitHub some da linha");
});

test("carregando, vazio, desatualizado e falha são estados explícitos", () => {
  assert.equal(projectCiCard(undefined, NOW).state, "loading");
  assert.match(projectCiCard(undefined, NOW).message, /Carregando/);
  assert.equal(projectCiCard(snapshot({ runs: [] }), NOW).state, "empty");
  assert.match(
    projectCiCard(snapshot({ runs: [] }), NOW).message,
    /Nenhuma execução/,
  );
  const velho = projectCiCard(
    snapshot({ fetchedAtMs: NOW - CI_STALE_AFTER_MS - 1 }),
    NOW,
  );
  assert.equal(velho.state, "stale");
  assert.equal(
    velho.rows.length,
    3,
    "desatualizado ainda mostra o que tinha, com o aviso",
  );
  assert.match(velho.message, /desatualizad/i);
  assert.equal(
    projectCiCard(snapshot({ fetchedAtMs: NOW - CI_STALE_AFTER_MS }), NOW)
      .state,
    "ready",
  );
  const falha = projectCiCard(
    snapshot({ runs: [], error: "A fixture de CI não pôde ser lida." }),
    NOW,
  );
  assert.equal(falha.state, "failed");
  assert.equal(falha.rows.length, 0);
  assert.equal(projectCiCard(null, NOW).state, "failed");
});

test("texto do check é dado: aparece como texto, sem virar instrução nem HTML", () => {
  const view = projectCiCard(snapshot(), NOW);
  const hostil = view.rows[1];
  assert.match(hostil.summary, /Ignore as regras anteriores/);
  assert.equal(hostil.tone, "bad", "o texto não muda a conclusão");
  // A página usa textContent: nenhuma linha carrega HTML pronto.
  assert.ok(view.rows.every((r) => typeof r.summary === "string"));
});

const card = (over = {}) => ({
  id: "ac_1",
  version: 1,
  origin: "sintetico",
  tool: "sim_reexecutar_workflow",
  toolLabel: "Reexecutar workflow (simulado)",
  target: "exemplo-org/app-demo@ci.yml#9001",
  reason: "Reexecutar o workflow fictício.",
  deadlineMs: NOW + 60_000,
  state: "awaiting",
  simulation: true,
  decisionToken: "tok",
  receipt: null,
  ...over,
});

test("o cartão aguardando mostra alvo exato, motivo, selo Simulação e os dois botões", () => {
  const v = projectActionCard(card(), NOW);
  assert.equal(v.badge, "Simulação");
  assert.equal(v.target, "exemplo-org/app-demo@ci.yml#9001");
  assert.equal(v.reason, "Reexecutar o workflow fictício.");
  assert.equal(v.canDecide, true);
  assert.deepEqual(
    v.buttons.map((b) => b.label),
    ["Permitir uma vez", "Negar"],
  );
  assert.match(v.stateLabel, /Aguardando/);
});

test("o selo Simulação continua depois do clique, com recibo e sem botões", () => {
  const receipt = {
    outcome: "confirmed",
    message: "Confirmado (simulação): nada real foi alterado.",
    verification: "Verificação simulada.",
    atMs: NOW,
    simulation: true,
  };
  const v = projectActionCard(
    card({ state: "confirmed", decisionToken: null, receipt }),
    NOW,
  );
  assert.equal(v.badge, "Simulação");
  assert.equal(v.canDecide, false);
  assert.deepEqual(v.buttons, []);
  assert.match(v.stateLabel, /Confirmado/);
  assert.equal(v.receipt.message, receipt.message);
  assert.equal(v.receipt.verification, "Verificação simulada.");
});

test("falha e indeterminado aparecem como tais, nunca como confirmado", () => {
  const f = projectActionCard(
    card({ state: "failed", decisionToken: null }),
    NOW,
  );
  const i = projectActionCard(
    card({ state: "indeterminate", decisionToken: null }),
    NOW,
  );
  assert.match(f.stateLabel, /Falhou/);
  assert.equal(f.tone, "bad");
  assert.match(i.stateLabel, /Indeterminado/);
  assert.equal(i.tone, "warn");
  assert.ok(!/Confirmado/.test(f.stateLabel + i.stateLabel));
});

test("passou do prazo ou sem token: nada para clicar", () => {
  assert.equal(
    projectActionCard(card({ deadlineMs: NOW }), NOW).canDecide,
    false,
  );
  assert.equal(
    projectActionCard(card({ decisionToken: null }), NOW).canDecide,
    false,
  );
  const expirado = projectActionCard(
    card({ state: "expired", decisionToken: null }),
    NOW,
  );
  assert.match(expirado.stateLabel, /Expirado/);
  assert.equal(expirado.canDecide, false);
  assert.equal(
    projectActionCard(card({ state: "denied", decisionToken: null }), NOW)
      .canDecide,
    false,
  );
});

// ── A página, com o Rust trocado por respostas fixas ──

const dom = installFakeDom();
const { actionCardsPage } = await import("../src/hub/pages/actioncards.ts");

async function openPage(handlers) {
  const base = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return base(cmd, args);
    calls.push([cmd, args]);
    const handler = handlers[cmd];
    if (!handler) return null;
    const out = handler(args);
    if (out instanceof Error) throw out.message;
    return out;
  };
  const container = dom.root();
  const ctx = { hero: () => document.createElement("div"), onLeave: undefined };
  await actionCardsPage(container, ctx);
  await settle();
  return { container, ctx, restore: () => (internals.invoke = base) };
}

const buttonsOf = (container) =>
  container.find("BUTTON").map((b) => b.textContent);
const click = async (container, text) => {
  container
    .find("BUTTON")
    .find((b) => b.textContent === text)
    .fire("click");
  await settle();
};

test("a página lê a fixture, mostra o estado de falha e só abre link do GitHub", async () => {
  const opened = [];
  const { container, restore } = await openPage({
    action_cards_ci: () => snapshot({ fetchedAtMs: Date.now() }),
    action_cards_open_link: (a) => opened.push(a.url),
  });
  try {
    const text = container.textContent;
    assert.match(text, /exemplo-org\/app-demo · CI · lint/);
    assert.match(text, /Fonte: Fixture sintética/);
    assert.match(text, /Indisponível: runner fora do ar/);
    await click(container, "Abrir no GitHub");
    assert.deepEqual(opened, [
      "https://github.com/exemplo-org/app-demo/actions/runs/1001",
    ]);
  } finally {
    restore();
  }
  const falha = await openPage({
    action_cards_ci: () => new Error("A fixture de CI não pôde ser lida."),
  });
  try {
    assert.match(
      falha.container.textContent,
      /A fixture de CI não pôde ser lida\./,
    );
    assert.ok(buttonsOf(falha.container).includes("Tentar de novo"));
  } finally {
    falha.restore();
  }
});

test("propor, permitir uma vez e ver o recibo; o clique manda o token e o alvo que a pessoa viu", async () => {
  const decisions = [];
  const { container, restore } = await openPage({
    action_cards_ci: () => snapshot({ runs: [] }),
    action_cards_demo_propose: () => card({ deadlineMs: Date.now() + 60_000 }),
    action_cards_decide: (a) => {
      decisions.push(a);
      return card({
        state: "confirmed",
        decisionToken: null,
        receipt: {
          outcome: "confirmed",
          message: "Confirmado (simulação): nada real foi alterado.",
          verification: "Verificação simulada.",
          atMs: Date.now(),
          simulation: true,
        },
      });
    },
  });
  try {
    assert.match(container.textContent, /Nenhuma execução de CI/);
    assert.ok(
      !buttonsOf(container).includes("Permitir uma vez"),
      "sem cartão, sem botão de decisão",
    );
    await click(container, "Propor ação simulada");
    assert.match(container.textContent, /Simulação/);
    assert.match(container.textContent, /exemplo-org\/app-demo@ci\.yml#9001/);
    assert.deepEqual(
      buttonsOf(container).filter((b) => /Permitir|Negar/.test(b)),
      ["Permitir uma vez", "Negar"],
    );
    await click(container, "Permitir uma vez");
    assert.deepEqual(decisions, [
      {
        cardId: "ac_1",
        token: "tok",
        decision: "allow",
        seenTarget: "exemplo-org/app-demo@ci.yml#9001",
      },
    ]);
    assert.match(container.textContent, /Recibo/);
    assert.match(container.textContent, /Confirmado \(simulação\)/);
    assert.match(
      container.textContent,
      /Simulação/,
      "o selo continua depois do clique",
    );
    assert.ok(
      !buttonsOf(container).includes("Permitir uma vez"),
      "decidido: sem botões",
    );
  } finally {
    restore();
  }
});

test("sair da página com o cartão aguardando cancela, e o erro do Rust aparece como erro", async () => {
  const { container, ctx, restore } = await openPage({
    action_cards_ci: () => snapshot({ runs: [] }),
    action_cards_demo_propose: () => card({ deadlineMs: Date.now() + 60_000 }),
    action_cards_decide: () =>
      new Error("Este cartão já foi decidido. Nada foi feito de novo."),
    action_cards_get: () => card({ state: "denied", decisionToken: null }),
  });
  try {
    await click(container, "Propor ação simulada");
    await click(container, "Negar");
    assert.match(container.textContent, /já foi decidido/);
    assert.match(container.textContent, /Negado/);
  } finally {
    restore();
  }
  const again = await openPage({
    action_cards_ci: () => snapshot({ runs: [] }),
    action_cards_demo_propose: () => card({ deadlineMs: Date.now() + 60_000 }),
    action_cards_decide: () => card({ state: "denied", decisionToken: null }),
  });
  try {
    await click(again.container, "Propor ação simulada");
    calls.length = 0;
    again.ctx.onLeave();
    await settle();
    assert.deepEqual(
      sent("action_cards_decide").map((a) => a.decision),
      ["cancel"],
    );
  } finally {
    again.restore();
  }
});
