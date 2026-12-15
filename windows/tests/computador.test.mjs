// Controle do PC (J15.0b, M5.1, M5.3): a parte pura da lista de aplicativos e as frases da situação do
// Agent Desktop, com dados sintéticos. Quem valida e grava é o Rust (computer_use/autorizacao.rs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();
const { MAX_APPS, comApp, nomeDeApp, semApp, textoDoAgente } = await import(
  "../src/core/computador.ts"
);

test("o nome do aplicativo recusa vazio, longo, com controle e começando com hífen", () => {
  assert.equal(nomeDeApp("  Notepad "), "Notepad");
  for (const ruim of ["", "   ", "-x", "a\nb", "x".repeat(65)])
    assert.equal(nomeDeApp(ruim), null);
});

test("acrescentar não repete, respeita o teto e remover tira só o nome", () => {
  assert.deepEqual(comApp([], "Notepad"), { apps: ["Notepad"] });
  assert.deepEqual(comApp(["Notepad"], "notepad"), { apps: ["Notepad"] });
  assert.ok("error" in comApp([], "-x"));
  const cheia = Array.from({ length: MAX_APPS }, (_, i) => `App${i}`);
  assert.ok("error" in comApp(cheia, "Outro"));
  assert.deepEqual(semApp(["A", "B"], "A"), ["B"]);
});

test("a situação do Agent Desktop diz instalado ou ausente e que nada é tentado sem ele", () => {
  assert.match(
    textoDoAgente({ estado: "pronto", versao: "1.3.1" }),
    /installed.*1\.3\.1/,
  );
  assert.match(
    textoDoAgente({ estado: "ausente", versao: null }),
    /not installed.*Nothing is tried/,
  );
  assert.match(
    textoDoAgente({ estado: "incompativel", versao: "2.0.0" }),
    /2\.0\.0.*Nothing is tried/,
  );
  assert.match(
    textoDoAgente({ estado: "falhou", versao: null }),
    /Nothing is tried/,
  );
});

test("a página não cria timer nem vigia e a chave geral pede confirmação antes de ligar", () => {
  const src = readFileSync(
    new URL("../src/hub/pages/computador.ts", import.meta.url),
    "utf8",
  );
  assert.ok(!/setInterval|setTimeout|requestAnimationFrame/.test(src));
  assert.ok(
    /createMasterSwitchController\(/.test(src) &&
      /ComputadorBridge\.ligar\(true\)/.test(src),
  );
  assert.ok(!/innerHTML/.test(src));
});

test("a página diz o que o Lumen sempre recusa e não promete mais só leitura", () => {
  const src = readFileSync(
    new URL("../src/hub/pages/computador.ts", import.meta.url),
    "utf8",
  );
  assert.ok(
    /always refuses password fields, credential dialogs, Windows elevation prompts, administrator windows/.test(
      src,
    ),
  );
  assert.ok(!/only reads/.test(src));
  assert.ok(/clicks and types in the apps you authorize/.test(src));
});

test("a configuração completa preenche os campos novos e o padrão é o mais seguro", async () => {
  const { configCompleta, riscoDaMudanca, opcoesDeAprovacao } = await import(
    "../src/core/computador.ts"
  );
  // Um Rust ou arquivo antigo só manda ligado e apps.
  assert.deepEqual(configCompleta({ ligado: true, apps: ["Notepad"] }), {
    ligado: true,
    apps: ["Notepad"],
    todosApps: false,
    aprovacao: "cadaPasso",
    shiftDireito: false,
  });
  assert.deepEqual(configCompleta(null), {
    ligado: false,
    apps: [],
    todosApps: false,
    aprovacao: "cadaPasso",
    shiftDireito: false,
  });
  assert.equal(
    configCompleta({ aprovacao: "qualquer" }).aprovacao,
    "cadaPasso",
  );
  assert.equal(
    configCompleta({ aprovacao: "nunca", todosApps: true, shiftDireito: true })
      .aprovacao,
    "nunca",
  );
  assert.deepEqual(
    opcoesDeAprovacao().map(([id]) => id),
    ["cadaPasso", "umaVez", "nunca"],
  );
  // Só as escolhas que afrouxam a segurança pedem a confirmação de uma frase.
  assert.ok(riscoDaMudanca({ tipo: "todos", valor: true }));
  assert.ok(riscoDaMudanca({ tipo: "aprovacao", valor: "nunca" }));
  assert.equal(riscoDaMudanca({ tipo: "todos", valor: false }), null);
  assert.equal(riscoDaMudanca({ tipo: "aprovacao", valor: "umaVez" }), null);
  assert.equal(riscoDaMudanca({ tipo: "aprovacao", valor: "cadaPasso" }), null);
});

test("a página tem as escolhas novas, confirma as mais livres e fala com os comandos certos", () => {
  const src = readFileSync(
    new URL("../src/hub/pages/computador.ts", import.meta.url),
    "utf8",
  );
  const ponte = readFileSync(
    new URL("../src/core/computador.ts", import.meta.url),
    "utf8",
  );
  assert.ok(
    /Which apps/.test(src) &&
      /Approval/.test(src) &&
      /Hold right Shift to ask Lumen/.test(src),
  );
  assert.ok(
    /confirmando = m/.test(src) && /riscoDaMudanca/.test(src),
    "Todos e Nunca passam pela confirmação",
  );
  assert.ok(/ComputadorBridge\.shiftDireito\(on\)/.test(src));
  for (const cmd of [
    "computador_todos_apps",
    "computador_aprovacao",
    "computador_shift_direito",
  ])
    assert.ok(ponte.includes(cmd), cmd);
  assert.ok(
    !/setInterval|setTimeout|requestAnimationFrame/.test(src) &&
      !/innerHTML/.test(src),
  );
  // Ainda diz o que sempre recusa.
  assert.ok(/always refuses password fields/.test(src));
});
