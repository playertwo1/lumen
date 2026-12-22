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

const {
  BotEngine: RealBotEngine,
  resolveV3Placement,
  resolveVitalAnimation,
} = await vite.ssrLoadModule("/src/lumen/compass-engine.ts");
const { CALM } = await vite.ssrLoadModule("/src/mochi/mood.ts");
const { moodFromVitals, describeVitals } = await vite.ssrLoadModule(
  "/src/mochi/vitals.ts",
);
const { setReducedMotion } = await vite.ssrLoadModule("/src/core/motion.ts");
const { NOTCH_H, botPosition } = await vite.ssrLoadModule(
  "/src/core/layout.ts",
);

class BotEngine extends RealBotEngine {
  constructor(...args) {
    const realRandom = Math.random;
    Math.random = () => 0.999;
    try {
      super(...args);
    } finally {
      Math.random = realRandom;
    }
  }
}

after(() => vite.close());

function canvasProbe() {
  const ops = [];
  const ctx = new Proxy(
    {},
    {
      get(target, key) {
        if (key in target) return target[key];
        if (typeof key === "string") {
          return (...args) => {
            ops.push({ op: key, args });
            if (
              key === "createRadialGradient" ||
              key === "createLinearGradient"
            )
              return { addColorStop() {} };
          };
        }
        return undefined;
      },
      set(target, key, value) {
        target[key] = value;
        return true;
      },
    },
  );
  return { ctx, ops };
}

test("enquadramento vertical V3 no Notch Mini centraliza e nunca corta o topo mesmo em saltos", () => {
  const pos = botPosition("compact", "overview", NOTCH_H);
  const w = Math.round(pos.diameter / 0.6); // 33
  const overhang = 40;
  const hCss = w + overhang; // 73
  const btnSize = Math.max(24, Math.round((pos.diameter / 0.6) * 0.68));
  const canvasTopInIsland =
    pos.cy - btnSize / 2 + (btnSize - overhang - hCss) / 2;

  const rest = resolveV3Placement({
    width: w,
    height: hCss,
    particleOverhang: overhang,
    compact: true,
    ox: 0,
    oy: 0,
    reduced: false,
  });
  const islandCenterY = canvasTopInIsland + rest.cy;
  assert.ok(
    Math.abs(islandCenterY - pos.cy) < 0.6,
    `centro na ilha (${islandCenterY}) deve alinhar com botCy (${pos.cy})`,
  );
  assert.ok(
    rest.cy - rest.visualHalf >= overhang - 1e-9,
    "topo do personagem não pode ultrapassar a borda superior",
  );
  assert.ok(
    rest.cy + rest.visualHalf <= hCss + 1e-9,
    "base do personagem não pode ultrapassar a borda inferior",
  );

  // Mesmo em saltos extremos para cima ou para baixo, permanece 100% visível.
  for (const oy of [-2.0, -0.5, -0.18, 0.18, 0.5, 2.0]) {
    const p = resolveV3Placement({
      width: w,
      height: hCss,
      particleOverhang: overhang,
      compact: true,
      ox: 0,
      oy,
      reduced: false,
    });
    assert.ok(
      p.cy - p.visualHalf >= overhang - 1e-9,
      `oy=${oy} cortou no topo (${p.cy - p.visualHalf} < ${overhang})`,
    );
    assert.ok(
      p.cy + p.visualHalf <= hCss + 1e-9,
      `oy=${oy} cortou embaixo (${p.cy + p.visualHalf} > ${hCss})`,
    );
  }

  // Modo expandido também alinha com (height + overhang) / 2.
  const expanded = resolveV3Placement({
    width: 96,
    height: 136,
    particleOverhang: 40,
    compact: false,
    ox: 0,
    oy: 0,
    reduced: false,
  });
  assert.equal(expanded.cy, 88);

  // Movimento reduzido ignora deslocamento ox/oy.
  const reduced = resolveV3Placement({
    width: w,
    height: hCss,
    particleOverhang: overhang,
    compact: true,
    ox: 0.9,
    oy: -0.9,
    reduced: true,
  });
  assert.equal(reduced.cx, rest.cx);
  assert.equal(reduced.cy, rest.cy);
});

test("resolveVitalAnimation respeita prioridades: high_temp > high_cpu > high_ram > high_disk > effort > working > none", () => {
  assert.equal(resolveVitalAnimation({ state: "idle", mood: CALM }), "none");
  assert.equal(
    resolveVitalAnimation({ state: "working", mood: CALM }),
    "working",
  );
  assert.equal(
    resolveVitalAnimation({ state: "thinking", mood: CALM }),
    "effort",
  );
  assert.equal(
    resolveVitalAnimation({
      state: "working",
      mood: CALM,
      cpu: 0.62,
    }),
    "effort",
  );
  assert.equal(
    resolveVitalAnimation({
      state: "working",
      mood: { ...CALM, disk: 0.6 },
    }),
    "high_disk",
  );
  assert.equal(
    resolveVitalAnimation({
      state: "working",
      mood: { ...CALM, disk: 1, full: 0.6 },
    }),
    "high_ram",
  );
  assert.equal(
    resolveVitalAnimation({
      state: "working",
      mood: { ...CALM, disk: 1, full: 1, busy: 0.5 },
    }),
    "high_cpu",
  );
  assert.equal(
    resolveVitalAnimation({
      state: "working",
      mood: { ...CALM, disk: 1, full: 1, busy: 1, hot: 0.4 },
    }),
    "high_temp",
  );
});

test("moodFromVitals e describeVitals mapeiam uso real de disco com fallback seguro", () => {
  const base = {
    cpu: 0.1,
    memoryLoad: 40,
    battery: null,
    top: [],
    zones: [],
    idleSeconds: 5,
  };
  assert.equal(moodFromVitals(base, 0).mood.disk, 0);

  const busyDisk = moodFromVitals({ ...base, diskBusy: 0.9 }, 0);
  assert.equal(busyDisk.mood.disk, 1);
  assert.match(describeVitals(base, busyDisk.mood) ?? "", /Disco/);

  const fullDisk = moodFromVitals({ ...base, diskLoad: 92 }, 0);
  assert.equal(fullDisk.mood.disk, 0.6);
  assert.match(describeVitals(base, fullDisk.mood) ?? "", /disco/i);
});

test("novas animações de vitais e ações gerais (wave, celebrate, curious, relax) rodam e assentam sem erro", () => {
  const engine = new BotEngine();
  engine.setAgent("integration_claude");
  engine.setState("idle", true);

  for (const action of ["wave", "celebrate", "curious", "relax"]) {
    assert.equal(engine.triggerIdleAction(action), true, action);
    assert.equal(engine.idleActionRunning, true, action);
    const probe = canvasProbe();
    engine.draw(probe.ctx, 96, 96);
    assert.ok(probe.ops.length > 0, `${action} desenhou`);
    for (let i = 0; i < 60; i++) engine.update(0.05);
    assert.equal(engine.idleActionRunning, false, `${action} terminou`);
  }

  // Todos os estados de vitais desenham com segurança em tamanho compacto e normal.
  for (const mood of [
    { ...CALM, busy: 0.8 },
    { ...CALM, hot: 1 },
    { ...CALM, full: 0.9 },
    { ...CALM, disk: 0.9 },
  ]) {
    engine.moodTarget = mood;
    for (let i = 0; i < 15; i++) engine.update(0.08);
    const pCompact = canvasProbe();
    engine.particleOverhang = 40;
    engine.draw(pCompact.ctx, 33, 73);
    assert.ok(pCompact.ops.length > 0);
    const pNormal = canvasProbe();
    engine.particleOverhang = 0;
    engine.draw(pNormal.ctx, 96, 96);
    assert.ok(pNormal.ops.length > 0);
  }

  // Volta a CALM e assenta.
  engine.moodTarget = CALM;
  for (let i = 0; i < 70; i++) engine.update(0.1);
  assert.equal(engine.moodDisk, 0);
  assert.equal(engine.vitalAnim, "none");
  assert.equal(engine.busy, false);

  // Com movimento reduzido não agenda loop.
  setReducedMotion(true);
  try {
    engine.moodTarget = { ...CALM, disk: 1, busy: 1, hot: 1 };
    engine.update(0.1);
    assert.equal(engine.busy, false);
  } finally {
    setReducedMotion(false);
  }
});
