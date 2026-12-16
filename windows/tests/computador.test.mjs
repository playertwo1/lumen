// Controle do PC (J15.0b, M5.1, M5.3): a parte pura da lista de aplicativos e as frases da situação do
// Agent Desktop, com dados sintéticos. Quem valida e grava é o Rust (computer_use/autorizacao.rs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installFakeDom } from "./fakedom.mjs";
import { flush, makeCtxFor } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "en", dataset: {} };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { MAX_APPS, comApp, nomeDeApp, semApp, textoDoAgente } = await import(
  "../src/core/computador.ts"
);
const { computadorPage } = await import("../src/hub/pages/computador.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");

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
    atalhoAgente: ["ShiftRight"],
    modoAgente: "segurar",
  });
  assert.deepEqual(configCompleta(null), {
    ligado: false,
    apps: [],
    todosApps: false,
    aprovacao: "cadaPasso",
    shiftDireito: false,
    atalhoAgente: ["ShiftRight"],
    modoAgente: "segurar",
  });
  // Um atalho gravado e o modo voltam como estão; um modo desconhecido vira segurar.
  const gravado = configCompleta({
    atalhoAgente: ["ControlRight", "KeyF"],
    modoAgente: "alternar",
  });
  assert.deepEqual(gravado.atalhoAgente, ["ControlRight", "KeyF"]);
  assert.equal(gravado.modoAgente, "alternar");
  assert.equal(
    configCompleta({ modoAgente: "tanto faz" }).modoAgente,
    "segurar",
  );
  assert.deepEqual(configCompleta({ atalhoAgente: [] }).atalhoAgente, [
    "ShiftRight",
  ]);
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
      /Agent shortcut/.test(src) &&
      /Agent mode/.test(src),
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
    "computador_atalho_agente",
    "computador_modo_agente",
  ])
    assert.ok(ponte.includes(cmd), cmd);
  assert.ok(
    !/setInterval|setTimeout|requestAnimationFrame/.test(src) &&
      !/innerHTML/.test(src),
  );
  // Ainda diz o que sempre recusa.
  assert.ok(/always refuses password fields/.test(src));
});

test("o atalho do agente grava pela captura do ditado, muda o modo e mostra o conflito", async () => {
  const src = readFileSync(
    new URL("../src/hub/pages/computador.ts", import.meta.url),
    "utf8",
  );
  const captura = readFileSync(
    new URL("../src/hub/shortcut-recorder.ts", import.meta.url),
    "utf8",
  );
  const flowsettings = readFileSync(
    new URL("../src/hub/pages/flowsettings.ts", import.meta.url),
    "utf8",
  );
  // A captura é a mesma do ditado: vive num módulo só, sem cópia na página do ditado.
  assert.ok(/export function shortcutRecorder\(/.test(captura));
  assert.ok(!/function shortcutRecorder\(/.test(flowsettings));
  assert.ok(/from "..\/shortcut-recorder"/.test(flowsettings));
  // A linha tem o botão "Mudar atalho" que chama a captura e grava pelo comando.
  assert.ok(/shortcutRecorder\(/.test(src) && /"Change shortcut"/.test(src));
  assert.ok(/ComputadorBridge\.atalhoAgente\(combo\)/.test(src));
  // O modo troca pelo comando de modo.
  assert.ok(/ComputadorBridge\.modoAgente\(v\)/.test(src));
  // Conflito: a resposta de erro vai para o aviso da página, e nada é mostrado como gravado.
  assert.ok(/message\.show\(result\.error, \{ force: true \}\)/.test(src));
  // Teclas, não nomes: a captura não aceita texto digitado.
  assert.ok(!/<input/.test(captura));
  const { opcoesDeModo } = await import("../src/core/computador.ts");
  assert.deepEqual(
    opcoesDeModo().map(([id]) => id),
    ["segurar", "alternar"],
  );
});

const seletor = (page) => page.querySelectorAll("select")[0];

const botao = (page, texto) =>
  page.querySelectorAll("button").find((b) => b.textContent === texto);

const CONFIRMA_TODOS =
  "Lumen will be able to read, click and type in any app on this PC.";

test("Quais aplicativos: Todos pede confirmação, cancelar não grava e a linha de acesso total aparece depois de confirmar", async () => {
  setLanguage("en");
  resetCalls();
  let cfg = {
    ligado: true,
    apps: [],
    todosApps: false,
    aprovacao: "cadaPasso",
    shiftDireito: false,
    atalhoAgente: ["ShiftRight"],
    modoAgente: "segurar",
  };
  // Trocar internals.invoke desliga o registro de calls do shim: guardo as chamadas aqui.
  const chamadas = [];
  const enviados = () =>
    chamadas.filter(([c]) => c === "computador_todos_apps").map(([, a]) => a);
  internals.invoke = async (cmd, args) => {
    chamadas.push([cmd, args]);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "computador_config") return cfg;
    if (cmd === "computador_diagnostico")
      return { estado: "ausente", versao: null };
    if (cmd === "computador_todos_apps") {
      cfg = { ...cfg, todosApps: args.todos };
      return cfg;
    }
    return undefined;
  };
  const page = root();
  document.body.append(page);
  await computadorPage(page, makeCtxFor(root)());
  await flush();

  // O seletor começa em "Só os da lista".
  assert.equal(seletor(page).value, "lista");

  // Escolher "Todos os aplicativos" só pede a confirmação: nada é gravado ainda.
  seletor(page).value = "todos";
  seletor(page).fire("change");
  assert.deepEqual(enviados(), []);
  assert.ok(page.textContent.includes(CONFIRMA_TODOS));
  assert.ok(botao(page, "Yes, allow") && botao(page, "Cancel"));

  // Cancelar não grava: nada é enviado e o seletor volta para a lista.
  botao(page, "Cancel").fire("click");
  await flush();
  assert.deepEqual(enviados(), []);
  assert.equal(seletor(page).value, "lista");
  assert.ok(!page.textContent.includes("All apps access is on"));

  // Confirmar grava, e a página mostra a linha de acesso total e que a lista não limita.
  seletor(page).value = "todos";
  seletor(page).fire("change");
  botao(page, "Yes, allow").fire("click");
  await flush();
  assert.deepEqual(enviados(), [{ todos: true }]);
  assert.ok(page.textContent.includes("All apps access is on"));
  assert.ok(page.textContent.includes("this list does not limit Lumen"));
  assert.equal(seletor(page).value, "todos");

  // Voltar para "Só os da lista" grava direto, sem confirmação.
  seletor(page).value = "lista";
  seletor(page).fire("change");
  await flush();
  assert.deepEqual(enviados(), [{ todos: true }, { todos: false }]);
  assert.ok(!page.textContent.includes(CONFIRMA_TODOS));
  assert.ok(!page.textContent.includes("All apps access is on"));
});

test("com o idioma pt-BR, a confirmação de Todos os aplicativos usa Sim, permitir e Cancelar", async () => {
  setLanguage("pt-BR");
  resetCalls();
  const cfg = {
    ligado: true,
    apps: [],
    todosApps: false,
    aprovacao: "cadaPasso",
    shiftDireito: false,
    atalhoAgente: ["ShiftRight"],
    modoAgente: "segurar",
  };
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "computador_config") return cfg;
    if (cmd === "computador_diagnostico")
      return { estado: "ausente", versao: null };
    return undefined;
  };
  const page = root();
  document.body.append(page);
  await computadorPage(page, makeCtxFor(root)());
  await flush();
  seletor(page).value = "todos";
  seletor(page).fire("change");
  assert.ok(page.textContent.includes("O Lumen poderá ler, clicar e digitar"));
  assert.ok(botao(page, "Sim, permitir") && botao(page, "Cancelar"));
  setLanguage("en");
});
