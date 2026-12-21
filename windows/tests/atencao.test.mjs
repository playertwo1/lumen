// Modo silencioso e fila de atenção: o que cala, o que espera, como se agrupa e o resumo ao voltar.
// Relógio e estado do Windows são passados à mão; só dados sintéticos.

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  FilaAtencao,
  NOMES_FONTE,
  grupoLinha,
  resumoTitulo,
  silencioDe,
} from "../src/core/atencao.ts";
import { Bridge } from "../src/core/bridge.ts";
import { State } from "../src/core/state.ts";
import {
  emSilencioOs,
  emSilencioProativo,
  ilhaQuieta,
  limparFilaAtencao,
} from "../src/island/atencao.ts";
import { internals } from "./tauri.mjs";

const item = (fonte, app, conversa, quando, carga = quando) => ({
  fonte,
  app,
  conversa,
  quando,
  carga,
});

test("o estado do Windows vira o motivo do silêncio, e a tela bloqueada vem primeiro", () => {
  assert.equal(silencioDe(null), null);
  assert.equal(silencioDe({ locked: false, busy: null }), null);
  assert.equal(silencioDe({ locked: true, busy: "tela-cheia" }), "bloqueada");
  assert.equal(
    silencioDe({ locked: false, busy: "apresentacao" }),
    "apresentacao",
  );
  assert.equal(
    silencioDe({ locked: false, busy: "nao-perturbe" }),
    "nao-perturbe",
  );
  assert.equal(silencioDe({ locked: false, busy: "tela-cheia" }), "tela-cheia");
});

test("livre, o primeiro aviso aparece e os seguintes dentro do intervalo são absorvidos", () => {
  const fila = new FilaAtencao(4000);
  assert.equal(
    fila.oferecer(item("windows", "Telegram", "Ana", 0), null, 0),
    "mostrar",
  );
  assert.equal(
    fila.oferecer(item("windows", "Telegram", "Ana", 1000), null, 1000),
    "absorvido",
  );
  assert.equal(
    fila.oferecer(item("whatsapp", "WhatsApp", "Bia", 3999), null, 3999),
    "absorvido",
  );
  assert.equal(
    fila.oferecer(item("windows", "Teams", "Dia", 4000), null, 4000),
    "mostrar",
  );
  assert.equal(fila.total, 0, "o que aparece ou é absorvido não fica na fila");
});

test("calada, a ilha não aparece: tudo espera na fila", () => {
  const fila = new FilaAtencao(4000);
  for (let i = 0; i < 3; i++) {
    assert.equal(
      fila.oferecer(item("windows", "Telegram", "Ana", i), "bloqueada", i),
      "fila",
    );
  }
  assert.equal(fila.total, 3);
  assert.equal(fila.vazia, false);
});

test("ao voltar, avisos da mesma conversa se juntam e sai um resumo só", () => {
  const fila = new FilaAtencao(4000);
  fila.oferecer(item("windows", "Telegram", "Ana", 10, "a1"), "bloqueada", 10);
  fila.oferecer(item("whatsapp", "WhatsApp", "Bia", 20, "b1"), "bloqueada", 20);
  fila.oferecer(item("windows", "Telegram", "Ana", 30, "a2"), "bloqueada", 30);
  fila.oferecer(item("windows", "Telegram", "Caio", 40, "c1"), "bloqueada", 40);
  fila.oferecer(item("mail", "E-mail", "Banco", 50, "m1"), "bloqueada", 50);
  const resumo = fila.liberar(100);
  assert.ok(resumo);
  assert.equal(resumo.total, 5);
  assert.deepEqual(
    resumo.grupos.map((g) => [g.app, g.conversa, g.total]),
    [
      ["E-mail", "Banco", 1],
      ["Telegram", "Caio", 1],
      ["Telegram", "Ana", 2],
      ["WhatsApp", "Bia", 1],
    ],
  );
  assert.deepEqual(
    resumo.ultimos.map((i) => i.carga),
    ["b1", "a2", "c1", "m1"],
  );
  assert.equal(fila.vazia, true);
  assert.equal(fila.liberar(101), null, "a fila só se libera uma vez");
});

test("depois do resumo vale o intervalo: o aviso seguinte não aparece de novo na hora", () => {
  const fila = new FilaAtencao(4000);
  fila.oferecer(item("windows", "Telegram", "Ana", 0), "bloqueada", 0);
  fila.liberar(1000);
  assert.equal(
    fila.oferecer(item("windows", "Telegram", "Ana", 1500), null, 1500),
    "absorvido",
  );
  assert.equal(
    fila.oferecer(item("windows", "Telegram", "Ana", 5000), null, 5000),
    "mostrar",
  );
});

test("a fila tem teto: o mais antigo cai", () => {
  const fila = new FilaAtencao(4000, 3);
  for (let i = 0; i < 5; i++)
    fila.oferecer(item("windows", "App", `c${i}`, i, i), "tela-cheia", i);
  const resumo = fila.liberar(10);
  assert.equal(resumo.total, 3);
  assert.deepEqual(
    resumo.ultimos.map((i) => i.carga),
    [2, 3, 4],
  );
});

test("limpar descarta a fila", () => {
  const fila = new FilaAtencao();
  fila.oferecer(item("mail", "E-mail", "x", 1), "apresentacao", 1);
  fila.limpar();
  assert.equal(fila.liberar(2), null);
});

test("as frases do resumo", () => {
  assert.equal(resumoTitulo(1), "Enquanto você estava fora: 1 aviso");
  assert.equal(resumoTitulo(7), "Enquanto você estava fora: 7 avisos");
  assert.equal(
    grupoLinha({
      fonte: "windows",
      app: "Telegram",
      conversa: "Ana",
      total: 3,
      ultimo: 0,
    }),
    "Telegram, Ana: 3",
  );
  assert.equal(
    grupoLinha({
      fonte: "whatsapp",
      app: "WhatsApp",
      conversa: "WhatsApp",
      total: 1,
      ultimo: 0,
    }),
    "WhatsApp",
  );
});

test("FilaAtencao aceita itens proativos e agrupa no ResumoAtencao ao liberar", () => {
  assert.equal(NOMES_FONTE.proativo, "Lumen");
  const fila = new FilaAtencao(4000);
  assert.equal(
    fila.oferecer(
      item("proativo", NOMES_FONTE.proativo, "Avisos", 10, "p1"),
      "nao-perturbe",
      10,
      false,
    ),
    "fila",
  );
  assert.equal(
    fila.oferecer(
      item("proativo", NOMES_FONTE.proativo, "Avisos", 20, "p2"),
      "apresentacao",
      20,
      false,
    ),
    "fila",
  );
  assert.equal(
    fila.oferecer(
      item("proativo", NOMES_FONTE.proativo, "Daily", 30, "m1"),
      "tela-cheia",
      30,
      false,
    ),
    "fila",
  );
  const resumo = fila.liberar(100);
  assert.ok(resumo);
  assert.equal(resumo.total, 3);
  assert.deepEqual(
    resumo.grupos.map((g) => [g.fonte, g.app, g.conversa, g.total]),
    [
      ["proativo", "Lumen", "Daily", 1],
      ["proativo", "Lumen", "Avisos", 2],
    ],
  );
  assert.deepEqual(resumo.grupos.map(grupoLinha), [
    "Lumen, Daily",
    "Lumen, Avisos: 2",
  ]);
  assert.deepEqual(
    resumo.ultimos.map((i) => i.carga),
    ["p2", "m1"],
  );
});

const originalInvoke = internals.invoke;
const initialState = {
  paused: State.paused,
  pendingApproval: State.pendingApproval,
  mode: State.mode,
  view: State.view,
};

afterEach(() => {
  internals.invoke = originalInvoke;
  State.paused = initialState.paused;
  State.pendingApproval = initialState.pendingApproval;
  State.mode = initialState.mode;
  State.view = initialState.view;
  limparFilaAtencao();
});

test("ilhaQuieta respeita pausa, aprovação pendente, modo recolhido e conjunto de vistas quietas", () => {
  const quietViews = new Set(["overview", "empty"]);
  State.paused = false;
  State.pendingApproval = null;
  State.mode = "hidden";
  State.view = "chat";
  assert.equal(ilhaQuieta(quietViews), true);

  State.mode = "compact";
  assert.equal(ilhaQuieta(quietViews), true);

  State.mode = "expanded";
  State.view = "overview";
  assert.equal(ilhaQuieta(quietViews), true);

  State.view = "greeting";
  assert.equal(ilhaQuieta(quietViews), false);
  assert.equal(ilhaQuieta(new Set(["overview", "empty", "greeting"])), true);

  State.view = "overview";
  State.paused = true;
  assert.equal(ilhaQuieta(quietViews), false);

  State.paused = false;
  State.pendingApproval = {
    requestId: "r1",
    sessionId: "s1",
    tool: "Bash",
    command: "ls",
  };
  assert.equal(ilhaQuieta(quietViews), false);
});

test("emSilencioOs reflete estado de foco do sistema e cai para false quando quietState falha", async (t) => {
  let quietState = { locked: false, busy: null };
  internals.invoke = async (cmd, args) => {
    if (cmd === "avisos_quiet_state") return quietState;
    return originalInvoke(cmd, args);
  };

  assert.equal(await emSilencioOs(), false);

  quietState = { locked: false, busy: "nao-perturbe" };
  assert.equal(await emSilencioOs(), true);

  quietState = { locked: true, busy: null };
  assert.equal(await emSilencioOs(), true);

  const rejectMock = t.mock.method(Bridge, "quietState", async () => {
    throw new Error("os state unavailable");
  });
  assert.equal(await emSilencioOs(), false);
  rejectMock.mock.restore();
});

test("emSilencioProativo suporta failClosedOnNull false (padrão) e true, chamando onSilent só em true", async (t) => {
  let resposta = false;
  internals.invoke = async (cmd, args) => {
    if (cmd === "proativo_em_silencio") return resposta;
    return originalInvoke(cmd, args);
  };

  let onSilentCalls = 0;
  const onSilent = () => {
    onSilentCalls++;
  };

  // Modo padrão (failClosedOnNull: false): null não silencia.
  resposta = false;
  assert.equal(await emSilencioProativo({ onSilent }), false);
  assert.equal(onSilentCalls, 0);

  resposta = null;
  assert.equal(await emSilencioProativo({ onSilent }), false);
  assert.equal(onSilentCalls, 0);

  resposta = true;
  assert.equal(await emSilencioProativo({ onSilent }), true);
  assert.equal(onSilentCalls, 1);

  // Modo failClosedOnNull: true: null silencia sem chamar onSilent.
  resposta = false;
  assert.equal(
    await emSilencioProativo({ failClosedOnNull: true, onSilent }),
    false,
  );
  assert.equal(onSilentCalls, 1);

  resposta = null;
  assert.equal(
    await emSilencioProativo({ failClosedOnNull: true, onSilent }),
    true,
  );
  assert.equal(onSilentCalls, 1);

  resposta = true;
  assert.equal(
    await emSilencioProativo({ failClosedOnNull: true, onSilent }),
    true,
  );
  assert.equal(onSilentCalls, 2);

  // Erro no bridge falha fechado nos dois modos sem chamar onSilent.
  const rejectMock = t.mock.method(Bridge, "proativoEmSilencio", async () => {
    throw new Error("bridge error");
  });
  assert.equal(await emSilencioProativo({ onSilent }), true);
  assert.equal(
    await emSilencioProativo({ failClosedOnNull: true, onSilent }),
    true,
  );
  assert.equal(onSilentCalls, 2);
  rejectMock.mock.restore();
});
