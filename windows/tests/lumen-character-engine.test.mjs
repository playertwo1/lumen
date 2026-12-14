import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const windowsRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const vite = await createServer({
  configFile: resolve(windowsRoot, "vite.config.ts"),
  root: windowsRoot,
  logLevel: "error",
  appType: "custom",
  server: { middlewareMode: true },
});
const {
  BotEngine: RealBotEngine,
  characterForAgent,
  keepsCharacterPalette,
} = await vite.ssrLoadModule("/src/lumen/compass-engine.ts");

// A primeira ação ociosa do motor cai em 8 + sorteio * 12 s. Para que os testes que deixam o
// motor calmo por ~10 s não dependam desse sorteio, fixamos Math.random = 0.999 só durante a
// criação (primeira ação em ~20 s) e restauramos logo depois. Só os testes mudam, não o produto.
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

const states = [
  "idle",
  "working",
  "thinking",
  "searching",
  "approval",
  "question",
  "error",
  "finished",
  "ratelimit",
  "sleeping",
  "dizzy",
];
const emotes = [
  "love",
  "surprised",
  "proud",
  "wink",
  "yawn",
  "happy",
  "annoyed",
];
const agents = [
  ["integration_claude", "claude"],
  ["claude", "claude"],
  ["agent_claude-desktop", "claude-desktop"],
  ["claude-desktop", "claude-desktop"],
  ["agent_codex", "codex"],
  ["codex", "codex"],
  ["ai_openai", "chatgpt"],
  ["openai", "chatgpt"],
  ["agent_antigravity", "antigravity"],
  ["antigravity", "antigravity"],
  ["agent_gemini", "gemini"],
  ["gemini", "gemini"],
  ["agent_opencode", "opencode"],
  ["opencode", "opencode"],
  ["grok", "grok"],
  ["ai_grok", "grok"],
  ["integration_grok", "grok"],
  ["agent_grok", "grok"],
  ["grok-desktop", "grok"],
  ["agent_grok-desktop", "grok"],
  ["hermes", "hermes"],
  ["agent_hermes", "hermes"],
  ["hermes-desktop", "hermes"],
  ["agent_hermes-desktop", "hermes"],
  ["orca", "orca"],
  ["agent_orca", "orca"],
  ["integration_orca", "orca"],
  ["orca-desktop", "orca"],
  ["agent_orca-desktop", "orca"],
  ["integration_youtubemusic", "youtube-music"],
  ["youtubemusic", "youtube-music"],
  ["youtube-music", "youtube-music"],
  ["integration_mail", "mail"],
  ["mail", "mail"],
  ["integration_whatsapp", "whatsapp"],
  ["whatsapp", "whatsapp"],
  ["agent_cursor", "generic"],
  ["unknown-agent", "generic"],
];

function canvasProbe() {
  const ops = [];
  const target = {};
  const ctx = new Proxy(target, {
    get(object, key) {
      if (key in object) return object[key];
      if (typeof key === "string") {
        return (...args) => {
          ops.push({ op: key, args });
          if (key === "createRadialGradient" || key === "createLinearGradient")
            return { addColorStop() {} };
        };
      }
      return undefined;
    },
    set(object, key, value) {
      object[key] = value;
      return true;
    },
  });
  return { ctx, ops, calls: () => ops.length };
}

test("mapeia todos os personagens pelos IDs reais e usa genérico como fallback", () => {
  for (const [id, expected] of agents)
    assert.equal(characterForAgent(id), expected, id);
  assert.equal(characterForAgent(null), "generic");
  assert.equal(characterForAgent(undefined), "generic");
});

test("Claude, Codex e Antigravity conservam suas paletas e assinam seus desenhos", () => {
  for (const id of [
    "integration_claude",
    "agent_claude-desktop",
    "agent_codex",
    "agent_antigravity",
  ]) {
    assert.equal(keepsCharacterPalette(characterForAgent(id)), true, id);
  }
  assert.equal(keepsCharacterPalette(characterForAgent("ai_openai")), false);
  const codex = new BotEngine();
  codex.setAgent("agent_codex");
  const terminal = canvasProbe();
  codex.draw(terminal.ctx, 96, 96);
  assert.ok(
    terminal.ops.some(
      (op) => op.op === "fillText" && String(op.args[0]).includes(">_"),
    ),
    "Codex mostra o cursor do terminal",
  );
  const comet = new BotEngine();
  comet.setAgent("agent_antigravity");
  const orbit = canvasProbe();
  comet.draw(orbit.ctx, 96, 96);
  assert.ok(
    orbit.ops.some((op) => op.op === "ellipse"),
    "Antigravity desenha a sua órbita elíptica",
  );
  const mini = new BotEngine();
  mini.isMini = true;
  mini.setAgent("agent_codex");
  const miniProbe = canvasProbe();
  mini.draw(miniProbe.ctx, 22, 22);
  assert.ok(miniProbe.calls() > 0);
  assert.ok(
    !miniProbe.ops.some((op) => op.op === "fillText"),
    "mini mantém silhueta e rosto sem painel de texto",
  );
});

test("a ilha e os mini bots usam CompassEngine em vez do renderer legado", async () => {
  const [island, minis] = await Promise.all([
    readFile(resolve(windowsRoot, "src/island/island.ts"), "utf8"),
    readFile(resolve(windowsRoot, "src/mochi/minibots.ts"), "utf8"),
  ]);
  assert.match(island, /from "\.\.\/lumen\/compass-engine"/);
  assert.match(minis, /from "\.\.\/lumen\/compass-engine"/);
  assert.match(island, /idleAnimationPending/);
});

test("desenha todos os estados para todos os personagens a 22/96 px e DPR 1/1,5/2", () => {
  const canonicalIds = [
    "integration_claude",
    "agent_claude-desktop",
    "agent_codex",
    "ai_openai",
    "agent_antigravity",
    "agent_gemini",
    "agent_opencode",
    "grok",
    "agent_hermes",
    "agent_hermes-desktop",
    "agent_orca",
    "integration_youtubemusic",
    "integration_mail",
    "integration_whatsapp",
    "unknown-agent",
  ];
  for (const id of canonicalIds) {
    const engine = new BotEngine();
    assert.equal(engine.setAgent(id), characterForAgent(id));
    for (const state of states) {
      engine.setState(state, true);
      for (const size of [22, 28, 96])
        for (const dpr of [1, 1.5, 2]) {
          const { ctx, calls } = canvasProbe();
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          engine.draw(ctx, size, size);
          assert.ok(calls() > 0, `${id}/${state}/${size}/${dpr} não desenhou`);
        }
    }
  }
});

test("em tamanho mini nenhum contorno fica mais fino que 1 px CSS; no tamanho normal nada muda", () => {
  const writes = [];
  class FakeContext2D {
    get lineWidth() {
      return this._lw;
    }
    set lineWidth(v) {
      this._lw = v;
      writes.push(v);
    }
  }
  globalThis.CanvasRenderingContext2D = FakeContext2D;
  try {
    const draw = (size, mini) => {
      writes.length = 0;
      const ctx = new Proxy(new FakeContext2D(), {
        get: (o, k) =>
          k in o
            ? o[k]
            : typeof k === "string"
              ? () => ({ addColorStop() {} })
              : undefined,
        set: (o, k, v) => {
          o[k] = v;
          return true;
        },
      });
      const engine = new BotEngine();
      engine.isMini = mini;
      engine.setAgent("agent_codex");
      engine.setState("working", true);
      engine.draw(ctx, size, size);
      return [...writes];
    };
    const grid = draw(21.67, true);
    const unit = 21.67 / 96;
    assert.ok(grid.length > 0);
    for (const w of grid)
      assert.ok(
        w * unit >= 1 - 1e-9,
        `contorno de ${w} unidades some no grid mini`,
      );
    const normal = draw(96, false);
    assert.ok(
      normal.includes(3) && Math.min(...normal) < 3,
      "tamanho normal mantém as larguras originais",
    );
  } finally {
    delete globalThis.CanvasRenderingContext2D;
  }
});

test("trocar de estado não dá tranco: a pose do laço anterior some aos poucos e olhar e inclinação chegam suaves", () => {
  const engine = new BotEngine();
  engine.setAgent("agent_codex");
  engine.setState("approval", true);
  engine.update(0.01);
  for (let i = 0; i < 12; i++) engine.update(0.016); // no meio do pulo da aprovação
  const before = engine.oy;
  assert.ok(
    Math.abs(before) > 0.03,
    "o pulo da aprovação precisa estar fora do repouso para o teste valer",
  );
  engine.setState("thinking");
  engine.update(0.001);
  assert.ok(
    Math.abs(engine.oy) > Math.abs(before) * 0.8,
    `oy saltou de ${before} para ${engine.oy}`,
  );
  assert.notDeepEqual(
    engine.gazeBase,
    [1.8, -2.5],
    "o olhar não pode pular para o alvo",
  );
  assert.ok(engine.busy, "a transição precisa manter o laço de quadros ligado");
  for (let i = 0; i < 60; i++) engine.update(0.016);
  assert.deepEqual(engine.gazeBase, [1.8, -2.5]);
  assert.equal(engine.tiltBase, 0);
  assert.equal(engine.carryStart, -1);
});

test("o destaque do estado anterior encolhe antes de sumir e o novo entra pequeno", () => {
  const engine = new BotEngine();
  engine.setAgent("agent_codex");
  engine.setState("working", true);
  engine.update(0.5);
  engine.setState("idle");
  assert.equal(engine.leaving.state, "working");
  assert.equal(engine.accentS, 0.05);
  engine.update(0.05);
  assert.ok(engine.leaving, "ainda saindo aos 50 ms");
  engine.update(0.2);
  assert.equal(engine.leaving, null);
  engine.setState("working");
  for (let i = 0; i < 30; i++) engine.update(0.016);
  assert.equal(engine.accentS, 1);
});

test("com movimento reduzido a troca de estado é imediata, sem rastro", () => {
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  try {
    const engine = new BotEngine();
    engine.setState("thinking");
    engine.update(0.016);
    assert.deepEqual(engine.gazeBase, [1.8, -2.5]);
    assert.equal(engine.leaving, null);
    assert.equal(engine.carryStart, -1);
    assert.equal(engine.accentS, 1);
  } finally {
    delete globalThis.window;
  }
});

test("desenha cada emote nos dois tamanhos sem erro para todos os personagens", () => {
  for (const id of [
    "integration_claude",
    "agent_claude-desktop",
    "agent_codex",
    "ai_openai",
    "agent_antigravity",
    "agent_gemini",
    "agent_opencode",
    "grok",
    "agent_hermes",
    "agent_hermes-desktop",
    "agent_orca",
    "integration_youtubemusic",
    "integration_mail",
    "integration_whatsapp",
    "unknown-agent",
  ]) {
    const engine = new BotEngine();
    engine.setAgent(id);
    engine.blink();
    engine.update(0.05);
    engine.draw(canvasProbe().ctx, 96, 96);
    for (const emote of emotes) {
      engine.triggerEmote(emote);
      for (const size of [22, 28, 96])
        engine.draw(canvasProbe().ctx, size, size);
    }
  }
});

test("searching varre os olhos horizontalmente na pose de pensar; ratelimit e dizzy mantêm poses próprias", () => {
  const searchEngine = new BotEngine();
  searchEngine.setAgent("agent_opencode");
  searchEngine.setState("searching", true);
  assert.equal(searchEngine.busy, true);
  const p0 = canvasProbe();
  searchEngine.draw(p0.ctx, 96, 96);
  for (let i = 0; i < 12; i++) searchEngine.update(0.1);
  const p1 = canvasProbe();
  searchEngine.draw(p1.ctx, 96, 96);
  const x0 = p0.ops.find((o) => o.op === "ellipse")?.args[0];
  const x1 = p1.ops.find((o) => o.op === "ellipse")?.args[0];
  assert.ok(
    typeof x0 === "number" && typeof x1 === "number" && Math.abs(x1 - x0) > 1,
    "olhos de searching devem varrer",
  );

  const rateEngine = new BotEngine();
  rateEngine.setAgent("agent_opencode");
  rateEngine.setState("ratelimit", true);
  const rateProbe = canvasProbe();
  rateEngine.draw(rateProbe.ctx, 96, 96);
  // Olhos cansados desenham elipses (diferente de sleeping que fecha em curvas) e várias gotas na cabeça.
  assert.ok(
    rateProbe.ops.some((o) => o.op === "ellipse"),
    "ratelimit deve desenhar olhos cansados, não dormindo",
  );
  const sweatTips = new Set(
    rateProbe.ops
      .filter(
        (o) =>
          o.op === "quadraticCurveTo" && [24, 34, 65, 81].includes(o.args[2]),
      )
      .map((o) => o.args[2]),
  );
  assert.equal(
    sweatTips.size,
    4,
    "ratelimit deve desenhar várias gotas de suor na cabeça",
  );

  const checkOp = (state, fn) => {
    const e = new BotEngine();
    e.setAgent("integration_claude");
    e.setState(state, true);
    const probe = canvasProbe();
    e.draw(probe.ctx, 96, 96);
    assert.ok(
      fn(probe.ops),
      `estado ${state} deve manter seu destaque próprio`,
    );
  };
  checkOp("thinking", (ops) =>
    ops.some((o) => o.op === "arc" && o.args[0] === 85.5 && o.args[1] === 13),
  );
  checkOp("searching", (ops) =>
    ops.some((o) => o.op === "arc" && o.args[0] === 77 && o.args[2] === 9),
  );
  checkOp("question", (ops) =>
    ops.some(
      (o) =>
        o.op === "arc" &&
        o.args[0] === 79 &&
        o.args[1] === 11.8 &&
        o.args[2] === 3.2,
    ),
  );
  checkOp("error", (ops) =>
    ops.some(
      (o) => o.op === "lineTo" && o.args[0] === 91.5 && o.args[1] === 25.5,
    ),
  );
  checkOp("approval", (ops) =>
    ops.some(
      (o) =>
        o.op === "arc" &&
        o.args[0] === 78 &&
        o.args[1] === 16 &&
        o.args[2] === 11.5,
    ),
  );
  checkOp("finished", (ops) =>
    ops.some(
      (o) => o.op === "lineTo" && o.args[0] === 84.8 && o.args[1] === 11.4,
    ),
  );
  checkOp("sleeping", (ops) =>
    ops.some((o) => o.op === "moveTo" && o.args[0] === 82 && o.args[1] === 2),
  );

  const dizzyEngine = new BotEngine();
  dizzyEngine.setAgent("agent_gemini");
  dizzyEngine.setState("dizzy", true);
  assert.equal(dizzyEngine.busy, true);
  const d0 = canvasProbe();
  dizzyEngine.draw(d0.ctx, 96, 96);
  for (let i = 0; i < 6; i++) dizzyEngine.update(0.1);
  const d1 = canvasProbe();
  dizzyEngine.draw(d1.ctx, 96, 96);
  const rot0 = d0.ops.find((o) => o.op === "rotate")?.args[0];
  const rot1 = d1.ops.find((o) => o.op === "rotate")?.args[0];
  assert.ok(
    typeof rot0 === "number" && typeof rot1 === "number" && rot0 !== rot1,
    "dizzy deve balançar suavemente",
  );
  // Dizzy nunca desenha boca redonda "o" (ellipse com rx=3.5, ry=4.5).
  assert.ok(
    !d0.ops.some(
      (o) => o.op === "ellipse" && o.args[2] === 3.5 && o.args[3] === 4.5,
    ),
    "dizzy não pode usar boca de pergunta",
  );
});

test("mantém a pose idle fora do loop e respeita movimento reduzido", () => {
  const engine = new BotEngine();
  engine.setState("idle", true);
  assert.equal(engine.busy, false);
  engine.tgEs = 1.08;
  engine.update(1 / 60);
  assert.ok(engine.es > 1);

  const previousWindow = globalThis.window;
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  try {
    engine.setDancing(true);
    engine.tgEs = 1.08;
    engine.update(0.1);
    assert.equal(engine.dancingLevel, 0);
    assert.equal(engine.es, 1.08);
    assert.equal(engine.busy, false);

    engine.setState("searching", true);
    assert.equal(engine.busy, false);
    const s0 = canvasProbe();
    engine.draw(s0.ctx, 96, 96);
    engine.update(0.5);
    const s1 = canvasProbe();
    engine.draw(s1.ctx, 96, 96);
    assert.equal(
      s0.ops.find((o) => o.op === "ellipse")?.args[0],
      s1.ops.find((o) => o.op === "ellipse")?.args[0],
    );

    engine.setState("dizzy", true);
    assert.equal(engine.busy, false);
    engine.draw(canvasProbe().ctx, 96, 96);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("engine não cria timers nem agenda um loop de quadros próprio", async () => {
  const source = await readFile(
    resolve(windowsRoot, "src/lumen/compass-engine.ts"),
    "utf8",
  );
  assert.doesNotMatch(source, /requestAnimationFrame|setInterval|setTimeout/);
});

test("animações P1 de transição e loop contínuo respeitam tempo e voltam ao repouso em idle", () => {
  const engine = new BotEngine();
  engine.setAgent("agent_codex");

  // Entrada em finished gira 1x, emite sparks após 0,45 s e depois retorna ao repouso.
  engine.setState("finished");
  assert.equal(engine.busy, true);
  engine.update(0.1);
  engine.update(0.1);
  assert.ok(
    engine.roll > 0.5 && engine.roll < Math.PI * 2,
    "finished deve girar na entrada",
  );
  for (let i = 0; i < 10; i++) engine.update(0.05); // chega a 0,70 s -> sparks já disparados
  assert.ok(engine.busy, "sparks de finished mantêm busy durante a celebração");
  for (let i = 0; i < 40; i++) engine.update(0.05); // +2,0 s -> reação encerrada
  assert.equal(engine.roll, 0);
  assert.equal(
    engine.busy,
    false,
    "após o fim de finished, busy volta a false",
  );

  // Entrada em error treme horizontalmente (ox) e depois assenta.
  engine.setState("error");
  engine.update(0.05);
  assert.ok(
    engine.ox > 0.02,
    "error deve aplicar tremor horizontal positivo no início",
  );
  engine.update(0.07);
  assert.ok(engine.ox < -0.02, "error deve oscilar para o lado oposto");
  for (let i = 0; i < 30; i++) engine.update(0.05);
  assert.equal(engine.ox, 0);
  assert.equal(
    engine.busy,
    false,
    "após tremor e amortecimento da mola, busy volta a false",
  );

  // Estados contínuos P1 animam e mantêm busy=true enquanto ativos.
  for (const state of [
    "working",
    "thinking",
    "approval",
    "ratelimit",
    "sleeping",
  ]) {
    engine.setState(state);
    assert.equal(engine.busy, true, `${state} deve manter laço P1 ativo`);
    const p0 = canvasProbe();
    engine.draw(p0.ctx, 96, 96);
    engine.update(0.1);
    engine.update(0.1);
    const p1 = canvasProbe();
    engine.draw(p1.ctx, 96, 96);
    assert.notDeepEqual(
      p0.ops,
      p1.ops,
      `${state} deve mudar os quadros ao avançar dt`,
    );
  }

  // Retornar a idle zera movimento contínuo após assentar.
  engine.setState("idle");
  for (let i = 0; i < 30; i++) engine.update(0.05);
  assert.equal(engine.busy, false);
});

test("gestos P1 blink, squash, gulp, slap e greet respondem via update(dt) sem timers", () => {
  const engine = new BotEngine();
  engine.setAgent("integration_claude");
  engine.setState("idle", true);

  // blink fecha a pálpebra suavemente e reabre.
  engine.blink();
  engine.update(0.07);
  const bProbe = canvasProbe();
  engine.draw(bProbe.ctx, 96, 96);
  assert.ok(
    !bProbe.ops.some((o) => o.op === "ellipse"),
    "no auge da piscada os olhos fecham em arco",
  );
  for (let i = 0; i < 6; i++) engine.update(0.05);
  assert.equal(engine.busy, false);

  // gulp abre a boca, mastiga após 0,46 s e encerra em 1,26 s.
  engine.gulp();
  engine.update(0.1);
  engine.update(0.1);
  assert.ok(engine.slotH > 0.25 && !engine.isChewing);
  for (let i = 0; i < 7; i++) engine.update(0.05); // total 0,55 s
  assert.equal(engine.isChewing, true);
  for (let i = 0; i < 20; i++) engine.update(0.05);
  assert.equal(engine.isChewing, false);
  assert.equal(engine.busy, false);

  // greet e love/proud emitem partículas animadas.
  engine.greet();
  engine.update(0.1);
  assert.ok(engine.oy < -0.02);
  assert.equal(engine.busy, true);
  engine.interruptGreet();
  for (let i = 0; i < 40; i++) engine.update(0.05);

  // 3 tapas em menos de 1,7 s acionam onDizzy.
  let dizzyCalls = 0;
  engine.onDizzy = () => {
    dizzyCalls += 1;
  };
  engine.slap();
  engine.update(0.1);
  engine.update(0.1);
  engine.slap();
  engine.update(0.1);
  engine.update(0.1);
  engine.slap();
  assert.equal(dizzyCalls, 1);
});

test("prefers-reduced-motion suprime também os laços e gestos P1", () => {
  const previousWindow = globalThis.window;
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  try {
    const engine = new BotEngine();
    engine.setAgent("ai_openai");
    engine.setState("approval");
    engine.gulp();
    engine.slap();
    engine.triggerEmote("love");
    engine.moodTarget = { busy: 1, hot: 1, full: 1, tired: 1, asleep: true };
    engine.isMini = true;
    engine.setPermanentEmote("love");
    engine.update(0.2);
    assert.equal(engine.busy, false);
    assert.equal(engine.ox, 0);
    assert.equal(engine.oy, 0);
    assert.equal(engine.roll, 0);
    assert.equal(engine.physDx, 0);
    assert.equal(engine.physDy, 0);
    assert.equal(engine.moodBusy, 0);
    assert.equal(engine.moodHot, 0);
    assert.equal(engine.isChewing, false);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("animações P2 de humor (mood.ts) geram saltos, gotas, ondas de calor e voltam a busy=false no CALM", () => {
  const engine = new BotEngine();
  engine.setAgent("agent_antigravity");
  engine.setState("idle", true);

  engine.moodTarget = { busy: 1, hot: 0.9, full: 0.8, tired: 0, asleep: false };
  for (let i = 0; i < 20; i++) engine.update(0.1);
  assert.equal(engine.busy, true, "humor ativo deve manter busy=true");
  assert.ok(
    engine.moodBusy > 0.5 && engine.moodHot > 0.5 && engine.moodFull > 0.5,
  );
  assert.ok(
    engine.moodDrops.length > 0,
    "busy/hot deve gerar moodDrops via mood.ts",
  );

  const probe = canvasProbe();
  engine.draw(probe.ctx, 96, 96);
  assert.ok(
    probe.ops.some((o) => o.op === "createRadialGradient"),
    "PC quente deve desenhar tintura térmica",
  );
  assert.ok(
    probe.ops.some(
      (o) => o.op === "moveTo" && o.args[0] === 7.5 && o.args[1] === 6.5,
    ),
    "pouca memória deve desenhar o pente de memória RAM",
  );

  engine.moodTarget = { busy: 0, hot: 0, full: 0, tired: 0.9, asleep: true };
  for (let i = 0; i < 20; i++) engine.update(0.1);
  const tiredProbe = canvasProbe();
  engine.draw(tiredProbe.ctx, 96, 96);
  assert.ok(
    tiredProbe.ops.some((o) => o.op === "quadraticCurveTo"),
    "asleep no humor deve fechar olhos em arco",
  );

  engine.moodTarget = { busy: 0, hot: 0, full: 0, tired: 0, asleep: false };
  for (let i = 0; i < 65; i++) engine.update(0.1);
  assert.equal(engine.moodBusy, 0);
  assert.equal(engine.moodHot, 0);
  assert.equal(engine.moodDrops.length, 0);
  assert.equal(engine.busy, false, "retornar para CALM assenta busy em false");
});

test("animações P2 de mini bots (isMini) e física secundária (physDx/physDy) funcionam e assentam", () => {
  const mini = new BotEngine();
  mini.isMini = true;
  mini.setAgent("integration_claude");
  mini.setState("idle", true);
  mini.setPermanentEmote("love");
  for (let i = 0; i < 15; i++) mini.update(0.1);
  assert.equal(mini.busy, true);

  const main = new BotEngine();
  main.setAgent("agent_antigravity");
  main.setState("idle", true);
  main.slap();
  main.update(0.05);
  main.update(0.05);
  assert.ok(
    Math.abs(main.physDx) > 0.001 || Math.abs(main.physDy) > 0.001,
    "movimento deve excitar a mola secundária",
  );
  for (let i = 0; i < 50; i++) main.update(0.05);
  assert.equal(main.physDx, 0, "mola secundária deve assentar em repouso");
  assert.equal(main.physDy, 0);
  assert.equal(main.busy, false);
});

test("estado working desenha monitor com linhas de código e mini teclado à frente", () => {
  const engine = new BotEngine();
  engine.setAgent("integration_claude");
  engine.setState("working", true);
  const p0 = canvasProbe();
  engine.draw(p0.ctx, 96, 96);
  const lineAt0 = p0.ops.find(
    (o) => o.op === "moveTo" && o.args[0] === 66.5 && o.args[1] === 10.5,
  );
  assert.ok(lineAt0, "working deve desenhar linhas de código no mini monitor");
  assert.ok(
    p0.ops.some(
      (o) => o.op === "moveTo" && o.args[0] >= 30 && o.args[1] === 78,
    ),
    "working deve desenhar teclas do mini teclado à frente",
  );
  engine.update(0.25);
  const p1 = canvasProbe();
  engine.draw(p1.ctx, 96, 96);
  const endAt0 = p0.ops[p0.ops.indexOf(lineAt0) + 1];
  const idx1 = p1.ops.findIndex(
    (o) => o.op === "moveTo" && o.args[0] === 66.5 && o.args[1] === 10.5,
  );
  assert.notEqual(
    p1.ops[idx1 + 1].args[0],
    endAt0.args[0],
    "linhas de código no monitor devem animar durante working",
  );
});

test("particleOverhang centraliza verticalmente e versão mini/compacta desenha dentro da barra reduzida", () => {
  const closed = new BotEngine();
  closed.setAgent("agent_codex");
  closed.setState("working", true);
  closed.particleOverhang = 40;
  // Modo fechado da ilha: diameter=18 -> w=30, h=30+40=70.
  const closedProbe = canvasProbe();
  closed.draw(closedProbe.ctx, 30, 70);
  const firstTranslate = closedProbe.ops.find((o) => o.op === "translate");
  assert.deepEqual(
    firstTranslate?.args,
    [0, 40],
    "originY deve somar particleOverhang ao centro vertical",
  );

  // Em barra compacta/fechada e mini grid, eyes e accent compacto mantêm proporção legível sem chamar o monitor alto (y=4).
  for (const agent of [
    "agent_codex",
    "integration_claude",
    "agent_claude-desktop",
    "grok",
    "agent_hermes",
    "agent_hermes-desktop",
    "agent_orca",
    "integration_youtubemusic",
    "integration_mail",
    "integration_whatsapp",
  ]) {
    for (const state of [
      "idle",
      "working",
      "thinking",
      "searching",
      "approval",
      "question",
      "error",
      "finished",
      "ratelimit",
      "sleeping",
      "dizzy",
    ]) {
      const e = new BotEngine();
      e.setAgent(agent);
      e.setState(state, true);
      e.particleOverhang = 40;
      const pClosed = canvasProbe();
      e.draw(pClosed.ctx, 30, 70);
      assert.ok(
        pClosed.ops.length > 0,
        `${agent}/${state} em barra fechada deve desenhar`,
      );
      assert.ok(
        !pClosed.ops.some(
          (o) => o.op === "moveTo" && o.args[0] === 66.5 && o.args[1] === 10.5,
        ),
        `${agent}/${state} compacto não deve usar o monitor full-size`,
      );
    }
  }

  const mini = new BotEngine();
  mini.isMini = true;
  mini.setAgent("agent_codex");
  mini.setState("working", true);
  const miniProbe = canvasProbe();
  mini.draw(miniProbe.ctx, 22, 22);
  const firstMiniTranslate = miniProbe.ops.find((o) => o.op === "translate");
  assert.deepEqual(
    firstMiniTranslate?.args,
    [0, 0],
    "mini grid sem overhang mantém origem em (0, 0)",
  );
});

test("animação P3 (triggerNoteWrite) desenha caderneta animada, respeita reduced-motion e volta a busy=false", () => {
  const previousWindow = globalThis.window;
  try {
    globalThis.window = { matchMedia: () => ({ matches: false }) };
    const engine = new BotEngine();
    engine.setAgent("agent_antigravity");
    engine.setState("idle", true);
    engine.triggerNoteWrite(1.4);
    assert.equal(
      engine.busy,
      true,
      "triggerNoteWrite deve ativar busy enquanto escreve",
    );

    engine.update(0.35);
    const probe = canvasProbe();
    engine.draw(probe.ctx, 96, 96);
    assert.ok(
      probe.ops.some((o) => o.op === "moveTo" && o.args[0] === 70.5),
      "P3 deve desenhar linhas escritas na caderneta",
    );

    for (let i = 0; i < 30; i++) engine.update(0.1);
    assert.equal(
      engine.busy,
      false,
      "P3 deve assentar para busy=false ao terminar",
    );

    globalThis.window = { matchMedia: () => ({ matches: true }) };
    const reduced = new BotEngine();
    reduced.setAgent("agent_antigravity");
    reduced.setState("idle", true);
    reduced.triggerNoteWrite(1.4);
    assert.equal(
      reduced.busy,
      false,
      "prefers-reduced-motion deve suprimir a animação P3",
    );
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("Grok, Hermes Desktop e Orca desenham silhuetas distintas com inércia secundária, modo mini/DPR e gesto P3", () => {
  for (const id of ["grok", "agent_hermes-desktop", "agent_orca"]) {
    const mini = new BotEngine();
    mini.isMini = true;
    mini.setAgent(id);
    for (const state of states) {
      mini.setState(state, true);
      for (const size of [22, 28])
        for (const dpr of [1, 1.5, 2]) {
          const probe = canvasProbe();
          probe.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          mini.draw(probe.ctx, size, size);
          assert.ok(
            probe.calls() > 0,
            `${id}/mini/${state}/${size}/${dpr} não desenhou`,
          );
        }
    }
    for (const emote of emotes) {
      mini.triggerEmote(emote);
      for (const size of [22, 28]) {
        const probe = canvasProbe();
        mini.draw(probe.ctx, size, size);
        assert.ok(
          probe.calls() > 0,
          `${id}/mini/emote/${emote}/${size} não desenhou`,
        );
      }
    }

    const full = new BotEngine();
    full.setAgent(id);
    full.setState("idle", true);
    full.slap();
    full.update(0.05);
    full.update(0.05);
    const moved = canvasProbe();
    full.draw(moved.ctx, 96, 96);
    assert.ok(
      Math.abs(full.physDx) > 0.001 || Math.abs(full.physDy) > 0.001,
      `${id} deve excitar physDx/physDy`,
    );
    assert.ok(moved.calls() > 0);

    full.triggerNoteWrite(1.4);
    full.update(0.35);
    const noteProbe = canvasProbe();
    full.draw(noteProbe.ctx, 96, 96);
    assert.ok(
      noteProbe.ops.some((o) => o.op === "moveTo" && o.args[0] === 70.5),
      `${id} deve desenhar o gesto P3 da caderneta`,
    );
  }
});

test("idle behaviors só disparam em idle/finished e sem repetição automática", () => {
  const engine = new BotEngine();
  engine.setAgent("agent_codex");
  engine.setState("idle", true);
  assert.equal(engine.triggerIdleAction("compile"), true);
  assert.equal(engine.idleAction, "compile");
  for (const state of [
    "working",
    "thinking",
    "question",
    "approval",
    "error",
  ]) {
    engine.setState(state, true);
    assert.equal(
      engine.triggerIdleAction("hop"),
      false,
      `${state} bloqueia idle behavior`,
    );
  }
  engine.setState("finished", true);
  assert.equal(engine.triggerIdleAction("hop"), true, "finished é elegível");
  engine.setState("idle", true);
  engine.idlePreviousAction = "compile";
  for (let i = 0; i < 30; i++)
    assert.notEqual(engine.pickIdleAction(), "compile");
});

test("ações idle respeitam reduced motion sem deslocamento ou partículas", () => {
  const previousWindow = globalThis.window;
  try {
    globalThis.window = { matchMedia: () => ({ matches: true }) };
    const engine = new BotEngine();
    engine.setAgent("agent_codex");
    engine.setState("idle", true);
    assert.equal(engine.triggerIdleAction("yawn"), true);
    engine.update(0.1);
    assert.equal(engine.ox, 0);
    assert.equal(engine.oy, 0);
    assert.equal(engine.particles.length, 0);
    const probe = canvasProbe();
    engine.draw(probe.ctx, 96, 96);
    assert.ok(probe.calls() > 0);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("animações P3 de tarefas (lembrete, soneca e conclusão) animam, respeitam movimento reduzido e retornam ao repouso", () => {
  const engine = new BotEngine();
  engine.setAgent("agent_claude");

  // Sino de lembrete
  engine.triggerTaskReminder(1.0);
  assert.equal(engine.busy, true);
  engine.update(0.25);
  const bellProbe = canvasProbe();
  engine.draw(bellProbe.ctx, 96, 96);
  assert.ok(
    bellProbe.ops.some((o) => o.op === "quadraticCurveTo"),
    "sino de lembrete deve desenhar curva do sino",
  );
  for (let i = 0; i < 20; i++) engine.update(0.06);
  assert.equal(engine.busy, false);

  // Soneca (empurrão do sino)
  engine.triggerTaskSnooze(0.9);
  assert.equal(engine.busy, true);
  engine.update(0.25);
  const snoozeProbe = canvasProbe();
  engine.draw(snoozeProbe.ctx, 96, 96);
  assert.ok(
    snoozeProbe.ops.some(
      (o) => o.op === "rotate" && Math.abs(o.args[0]) > 0.05,
    ),
    "soneca deve inclinar o sino",
  );
  for (let i = 0; i < 20; i++) engine.update(0.06);
  assert.equal(engine.busy, false);

  // Checkmark esmeralda
  engine.triggerTaskCheck(0.8);
  assert.equal(engine.busy, true);
  engine.update(0.25);
  const checkProbe = canvasProbe();
  engine.draw(checkProbe.ctx, 96, 96);
  assert.ok(
    checkProbe.ops.some((o) => o.op === "stroke"),
    "conclusão deve traçar o visto esmeralda",
  );
  for (let i = 0; i < 20; i++) engine.update(0.06);
  assert.equal(engine.busy, false);

  // prefers-reduced-motion: nada fica preso em busy
  const previousWindow = globalThis.window;
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  try {
    engine.triggerTaskReminder(1.0);
    engine.triggerTaskSnooze(1.0);
    engine.triggerTaskCheck(1.0);
    engine.triggerMailInboxSummary(1.0);
    engine.triggerTaskSync("saved", 1.0);
    engine.triggerTaskSync("synced", 1.0);
    engine.triggerCloudBackup(1.0);
    assert.equal(engine.busy, false);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("animação P3 de e-mail (carta na mão ao resumir) pousa na palma, nunca sugere envio e retorna ao repouso", () => {
  const engine = new BotEngine();
  engine.setAgent("agent_claude");

  engine.triggerMailInboxSummary(1.2);
  assert.equal(engine.busy, true);

  engine.update(0.12);
  const midStart = canvasProbe();
  engine.draw(midStart.ctx, 96, 96);
  const tEarly = midStart.ops
    .filter((o) => o.op === "translate" && o.args[0] === 74)
    .at(-1);
  assert.ok(tEarly, "envelope deve ser desenhado sobre a mão em x=74");

  engine.update(0.58);
  const midRest = canvasProbe();
  engine.draw(midRest.ctx, 96, 96);
  const tRest = midRest.ops
    .filter((o) => o.op === "translate" && o.args[0] === 74)
    .at(-1);
  assert.ok(
    tRest && tRest.args[1] > tEarly.args[1],
    "carta apenas desce até a mão (nunca sobe/sai sugerindo envio)",
  );
  assert.ok(
    midRest.ops.some(
      (o) => o.op === "ellipse" && o.args[0] === 74 && o.args[1] === 66,
    ),
    "mão aberta acolhe a carta",
  );

  for (let i = 0; i < 20; i++) engine.update(0.06);
  assert.equal(engine.busy, false);
});

test("animação P3 da L6 (sincronização de tarefas: saved vs synced) desenha dois pontos luminosos e retorna ao repouso", () => {
  const engine = new BotEngine();
  engine.setAgent("agent_claude");

  // Modo "saved": brilho âmbar suave/local sem pulso completo
  engine.triggerTaskSync("saved", 0.8);
  assert.equal(engine.busy, true);
  engine.update(0.2);
  const savedProbe = canvasProbe();
  engine.draw(savedProbe.ctx, 96, 96);
  // Deve ter desenhado arcos (pontos luminosos)
  const arcOps = savedProbe.ops.filter((o) => o.op === "arc");
  assert.ok(
    arcOps.length >= 2,
    "deve desenhar pelo menos dois pontos luminosos para PC e celular",
  );
  for (let i = 0; i < 20; i++) engine.update(0.06);
  assert.equal(engine.busy, false);

  // Modo "synced": convergência e pulso entre os dois pontos
  engine.triggerTaskSync("synced", 0.9);
  assert.equal(engine.busy, true);
  engine.update(0.25);
  const syncedProbe = canvasProbe();
  engine.draw(syncedProbe.ctx, 96, 96);
  assert.ok(
    syncedProbe.ops.some((o) => o.op === "lineTo"),
    "modo synced deve traçar feixe/pulso conectando PC e celular",
  );
  for (let i = 0; i < 20; i++) engine.update(0.06);
  assert.equal(engine.busy, false);
});

test("animação P3 da L7 (nuvem guardando caixinha no backup) anima caixa entrando na nuvem e retorna ao repouso", () => {
  const engine = new BotEngine();
  engine.setAgent("agent_claude");

  engine.triggerCloudBackup(1.0);
  assert.equal(engine.busy, true);

  engine.update(0.2);
  const earlyProbe = canvasProbe();
  engine.draw(earlyProbe.ctx, 96, 96);
  const earlyRects = earlyProbe.ops.filter(
    (o) => o.op === "rect" && o.args[2] === 7.2,
  );
  assert.ok(earlyRects.length >= 1, "deve desenhar a caixinha do backup");
  const earlyBoxTranslate = earlyProbe.ops
    .filter(
      (o) =>
        o.op === "translate" &&
        Math.abs(o.args[0]) < 0.01 &&
        Math.abs(o.args[1]) > 0.1,
    )
    .at(-1);

  engine.update(0.45);
  const laterProbe = canvasProbe();
  engine.draw(laterProbe.ctx, 96, 96);
  const laterBoxTranslate = laterProbe.ops
    .filter((o) => o.op === "translate" && Math.abs(o.args[0]) < 0.01)
    .at(-1);
  assert.ok(
    earlyBoxTranslate &&
      laterBoxTranslate &&
      laterBoxTranslate.args[1] < earlyBoxTranslate.args[1],
    "caixinha deve subir para dentro da nuvem ao longo da animação",
  );

  for (let i = 0; i < 25; i++) engine.update(0.06);
  assert.equal(engine.busy, false);
});

test("retângulos arredondados do motor registram chamadas nativas de ctx.roundRect precedidas por beginPath", () => {
  const engine = new BotEngine();
  engine.setAgent("integration_claude");
  engine.setState("working", true);
  const probe = canvasProbe();
  engine.draw(probe.ctx, 96, 96);

  const roundRectIndices = probe.ops
    .map((entry, idx) => (entry.op === "roundRect" ? idx : -1))
    .filter((idx) => idx !== -1);

  assert.ok(
    roundRectIndices.length > 0,
    "draw no estado working deve chamar ctx.roundRect nativo",
  );
  for (const idx of roundRectIndices) {
    assert.equal(
      probe.ops[idx - 1]?.op,
      "beginPath",
      "cada chamada a ctx.roundRect deve ser precedida por beginPath()",
    );
    const [, , w, h, radius] = probe.ops[idx].args;
    assert.ok(
      radius >= 0 && radius <= Math.min(w / 2, h / 2),
      `raio ${radius} deve estar limitado ao intervalo [0, min(w/2, h/2)]`,
    );
  }
});
