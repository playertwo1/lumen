import assert from "node:assert/strict";
import { after, test } from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const windowsRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const vite = await createServer({
  configFile: false,
  root: windowsRoot,
  logLevel: "error",
  appType: "custom",
  // Sem vigiar arquivos: no Windows o vigia não fecha e o processo não termina. O vite.config.ts
  // liga o vigia por cima deste null, por isso fica de fora.
  server: { middlewareMode: true, watch: null },
});
const { BotEngine } = await vite.ssrLoadModule("/src/lumen/compass-engine.ts");
const { framePlan } = await vite.ssrLoadModule("/src/island/frame-plan.ts");
const { setReducedMotion } = await vite.ssrLoadModule("/src/core/motion.ts");
after(() => vite.close());

test("em idle sem ação em curso o host não precisa de quadro até nextIdleActionIn; na ação precisa; com movimento reduzido nunca", () => {
  try {
    setReducedMotion(false);
    const engine = new BotEngine();
    engine.setAgent("agent_claude-desktop");
    engine.setState("idle", true);
    for (let i = 0; i < 60 && engine.busy; i++) engine.update(0.1);
    assert.equal(engine.idleAnimationPending, true);
    assert.equal(engine.idleActionRunning, false);
    assert.equal(engine.busy, false, "em repouso o engine não pede quadro");
    const wait = engine.nextIdleActionIn();
    assert.ok(
      Number.isFinite(wait) && wait > 0 && wait <= 20,
      `próxima ação em ${wait}s`,
    );
    const rest = {
      hidden: false,
      hiddenBusy: false,
      awake: engine.busy,
      idlePending: true,
      nextIdleIn: wait,
    };
    assert.deepEqual(framePlan(rest), {
      kind: "wait",
      ms: Math.ceil(wait * 1000),
    });

    // Sem quadros o relógio do engine não anda: o host acorda a ação pelo timer.
    engine.wakeIdleAction();
    assert.equal(engine.nextIdleActionIn(), 0);
    // A próxima ação é marcada no INÍCIO da ação (8 s + sorteio * 12 s): fixamos o pior
    // caso (sorteio 0 = 8 s) e contamos o tempo de motor decorrido desde esse início.
    const realRandom = Math.random;
    Math.random = () => 0;
    try {
      engine.update(0.05);
    } finally {
      Math.random = realRandom;
    }
    let decorrido = 0;
    assert.equal(engine.idleActionRunning, true, "a ação começou");
    assert.equal(engine.busy, true, "durante a ação o host precisa de quadro");
    assert.equal(engine.nextIdleActionIn(), 0);
    assert.deepEqual(
      framePlan({ ...rest, awake: engine.busy, nextIdleIn: 0 }),
      { kind: "frame" },
    );

    for (let i = 0; i < 400 && (engine.idleActionRunning || engine.busy); i++) {
      engine.update(0.05);
      decorrido += 0.05;
    }
    assert.equal(engine.idleActionRunning, false);
    const restante = engine.nextIdleActionIn();
    assert.ok(
      restante + decorrido >= 8 - 1e-6,
      `a ação seguinte vem 8 s ou mais depois do início (restam ${restante}s, decorridos ${decorrido}s)`,
    );
    assert.ok(
      restante + decorrido <= 20 + 1e-6,
      "e no máximo 20 s depois do início",
    );

    engine.setState("working", true);
    assert.equal(
      engine.nextIdleActionIn(),
      Infinity,
      "fora dos estados calmos não há ação ociosa",
    );

    setReducedMotion(true);
    const reduced = new BotEngine();
    reduced.setAgent("agent_claude-desktop");
    reduced.setState("idle", true);
    assert.equal(reduced.nextIdleActionIn(), Infinity);
    assert.equal(reduced.busy, false);
    assert.deepEqual(
      framePlan({
        hidden: false,
        hiddenBusy: false,
        awake: false,
        idlePending: reduced.idleAnimationPending,
        nextIdleIn: reduced.nextIdleActionIn(),
      }),
      { kind: "stop" },
    );
  } finally {
    setReducedMotion(false);
  }
});

test("framePlan: escondida só roda para terminar a geometria, acordada roda, repouso espera e nunca agenda com Infinity", () => {
  const base = {
    hidden: false,
    hiddenBusy: false,
    awake: false,
    idlePending: true,
    nextIdleIn: 12.3,
  };
  assert.deepEqual(framePlan(base), { kind: "wait", ms: 12300 });
  assert.deepEqual(framePlan({ ...base, awake: true }), { kind: "frame" });
  assert.deepEqual(framePlan({ ...base, hidden: true }), { kind: "stop" });
  assert.deepEqual(framePlan({ ...base, hidden: true, hiddenBusy: true }), {
    kind: "frame",
  });
  assert.deepEqual(framePlan({ ...base, nextIdleIn: Infinity }), {
    kind: "stop",
  });
  assert.deepEqual(framePlan({ ...base, idlePending: false }), {
    kind: "stop",
  });
});

test("framePlan: só os laços dos personagens andam compassados e param com a tela bloqueada", () => {
  const base = {
    hidden: false,
    hiddenBusy: false,
    awake: true,
    loopOnly: true,
    idlePending: false,
    nextIdleIn: Infinity,
  };
  const plan = framePlan(base);
  assert.equal(plan.kind, "pace");
  // O sono cai entre o segundo e o terceiro quadro de 60 Hz: cerca de 20 a 24 por segundo.
  assert.ok(plan.ms > 2000 / 60 && plan.ms < 3000 / 60, `${plan.ms} ms`);
  assert.deepEqual(framePlan({ ...base, locked: true }), { kind: "stop" });
  // Geometria, vista ou ponteiro na ilha: a taxa da tela, bloqueada ou não.
  for (const locked of [false, true])
    assert.deepEqual(framePlan({ ...base, loopOnly: false, locked }), {
      kind: "frame",
    });
});
