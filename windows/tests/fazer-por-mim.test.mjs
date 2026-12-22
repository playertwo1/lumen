// "Fazer por mim" (src/views/fazer-por-mim.ts): a situação do destino (chave desligada, fora da lista,
// pronto), a mensagem que vai ao chat e o painel numa DOM falsa, pela ponte de verdade. Dados sintéticos.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tick as flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

installFakeDom();
const windowListeners = new Map();
window.addEventListener = (type, fn) => {
  windowListeners.set(type, [...(windowListeners.get(type) ?? []), fn]);
};
window.removeEventListener = (type, fn) => {
  const list = windowListeners.get(type);
  if (!list) return;
  windowListeners.set(
    type,
    list.filter((f) => f !== fn),
  );
};
function fireWindow(type) {
  for (const fn of [...(windowListeners.get(type) ?? [])]) fn({ type });
}
let unregisteredListeners = 0;
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener() {
    unregisteredListeners += 1;
  },
};

const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");
const { fazerPorMim, montarMensagem, situacao } = await import(
  "../src/views/fazer-por-mim.ts"
);

let answers;
const plainInvoke = internals.invoke;
internals.invoke = async (cmd, args) => {
  const result = await plainInvoke(cmd, args);
  if (cmd in answers)
    return typeof answers[cmd] === "function"
      ? answers[cmd](args)
      : answers[cmd];
  return result;
};

test("com a chave desligada o destino pede para ligar, mesmo digitado", () => {
  assert.deepEqual(
    situacao("pc", { ligado: false, lista: ["Calculadora"] }, "Calculadora"),
    { tipo: "ligar" },
  );
  assert.deepEqual(
    situacao("web", { ligado: false, lista: [] }, "exemplo.test"),
    { tipo: "ligar" },
  );
});

test("app fora da lista pede autorização, na lista fica pronto (sem diferenciar caixa)", () => {
  const d = { ligado: true, lista: ["Calculadora"] };
  assert.deepEqual(situacao("pc", d, ""), { tipo: "sem-destino" });
  assert.deepEqual(situacao("pc", d, "-x"), { tipo: "invalido" });
  assert.deepEqual(situacao("pc", d, "Bloco de Notas"), {
    tipo: "autorizar",
    alvo: "Bloco de Notas",
  });
  assert.deepEqual(situacao("pc", d, "calculadora"), {
    tipo: "pronto",
    alvo: "Calculadora",
  });
});

test("com Todos os aplicativos o app pode ficar em branco ou fora da lista", () => {
  const d = { ligado: true, lista: ["Calculadora"], todos: true };
  assert.deepEqual(situacao("pc", d, ""), { tipo: "pronto", alvo: "*" });
  assert.deepEqual(situacao("pc", d, "Bloco de Notas"), {
    tipo: "pronto",
    alvo: "Bloco de Notas",
  });
  assert.deepEqual(situacao("pc", d, "calculadora"), {
    tipo: "pronto",
    alvo: "Calculadora",
  });
  assert.deepEqual(situacao("pc", d, "-x"), { tipo: "invalido" });
  assert.deepEqual(situacao("pc", { ...d, ligado: false }, ""), {
    tipo: "ligar",
  });
  // A web não muda: continua só nos sites da lista.
  assert.deepEqual(situacao("web", d, ""), { tipo: "sem-destino" });
  const m = montarMensagem("pc", "*", " abra o   site ");
  assert.equal(m.display, "Em qualquer app do PC: abra o site");
  assert.doesNotMatch(
    m.display,
    /ler_tela|agir_na_tela|ler_pagina|agir_na_pagina/,
  );
  assert.match(m.prompt, /^Em qualquer app do PC: abra o site /);
  assert.match(m.prompt, /apps/);
  assert.match(m.prompt, /ler_tela/);
  assert.match(m.prompt, /Firefox/);
});

test("site fora da lista pede autorização; o endereço vira o domínio", () => {
  const d = { ligado: true, lista: ["exemplo.test"] };
  assert.deepEqual(situacao("web", d, "https://Outro.test/caminho"), {
    tipo: "autorizar",
    alvo: "outro.test",
  });
  assert.deepEqual(situacao("web", d, "https://exemplo.test/pagina"), {
    tipo: "pronto",
    alvo: "exemplo.test",
  });
  assert.deepEqual(situacao("web", d, "com"), { tipo: "invalido" });
});

test("a mensagem separa o texto limpo do balão e o prompt com a ferramenta certa", () => {
  const pc = montarMensagem("pc", "Calculadora", "  some 2 e   2 ");
  assert.equal(pc.display, "No app Calculadora: some 2 e 2");
  assert.doesNotMatch(
    pc.display,
    /ler_tela|agir_na_tela|ler_pagina|agir_na_pagina/,
  );
  assert.match(pc.prompt, /^No app Calculadora: some 2 e 2 /);
  assert.match(pc.prompt, /apps/);
  assert.match(pc.prompt, /ler_tela/);
  assert.match(pc.prompt, /agir_na_tela/);
  const web = montarMensagem("web", "exemplo.test", "leia o título");
  assert.equal(web.display, "No site exemplo.test: leia o título");
  assert.doesNotMatch(
    web.display,
    /ler_tela|agir_na_tela|ler_pagina|agir_na_pagina/,
  );
  assert.match(web.prompt, /^No site exemplo\.test: leia o título /);
  assert.match(web.prompt, /ler_pagina/);
  assert.match(web.prompt, /agir_na_pagina/);
  assert.equal(montarMensagem("pc", "Calculadora", "   "), null);
  assert.equal(montarMensagem("pc", "", "x"), null);
  const multiline = montarMensagem("pc", "A", "linha 1\nlinha 2");
  assert.ok(!multiline.display.includes("\n"));
  assert.ok(!multiline.prompt.includes("\n"));
});

let enviados;
let ocupado;
let fpm;
beforeEach(() => {
  setLanguage("pt-BR");
  windowListeners.clear();
  unregisteredListeners = 0;
  calls.length = 0;
  answers = {};
  enviados = [];
  ocupado = false;
  fpm = fazerPorMim({
    onChange() {},
    enviar: (t) => enviados.push(t),
    ocupado: () => ocupado,
  });
});

const textos = () =>
  fpm.panel.find(".chat-attach-item").map((b) => b.textContent);
const botao = (texto) =>
  fpm.panel.find(".chat-attach-item").find((b) => b.textContent === texto);
const campo = (n) => fpm.panel.find(".chat-attach-search")[n];
function digitar(el, valor) {
  el.value = valor;
  el.fire("input");
}

test("o painel começa fechado e abre com as duas opções", () => {
  assert.ok(fpm.panel.hidden);
  fpm.button.fire("click");
  assert.ok(!fpm.panel.hidden);
  assert.deepEqual(textos(), ["No PC", "Na web"]);
});

test("a leitura vai pelo comando de estado, nunca pelo de configuração do Hub", async () => {
  answers.computador_estado = { ligado: true, apps: ["Calculadora"] };
  fpm.button.fire("click");
  botao("No PC").fire("click");
  await flush();
  assert.equal(sent("computador_estado").length, 1);
  assert.deepEqual(sent("computador_config"), []);
  assert.ok(botao("Calculadora"));
});

test("chave desligada: Ligar abre o Hub em Controle do PC e não grava", async () => {
  answers.computador_estado = { ligado: false, apps: [] };
  fpm.button.fire("click");
  botao("No PC").fire("click");
  await flush();
  botao("Ligar").fire("click");
  await flush();
  assert.deepEqual(sent("open_settings_window"), [{ page: "computador" }]);
  assert.deepEqual(sent("computador_ligar"), []);
  assert.deepEqual(sent("computador_apps"), []);
});

test("site fora da lista: Autorizar abre o Hub em Navegação web, avisa e não grava", async () => {
  answers.web_estado = { ligado: true, dominios: ["exemplo.test"] };
  fpm.button.fire("click");
  botao("Na web").fire("click");
  await flush();
  digitar(campo(0), "https://outro.test/x");
  botao("Autorizar este site").fire("click");
  await flush();
  assert.deepEqual(sent("open_settings_window"), [{ page: "navegacaoWeb" }]);
  assert.match(
    fpm.panel.textContent,
    /Adicione outro\.test na lista e volte aqui\./,
  );
  assert.deepEqual(sent("web_dominios"), []);
  assert.deepEqual(sent("web_ligar"), []);
});

test("app fora da lista não deixa Fazer; Atualizar relê e libera depois de voltar do Hub", async () => {
  answers.computador_estado = { ligado: true, apps: ["Calculadora"] };
  fpm.button.fire("click");
  botao("No PC").fire("click");
  await flush();
  digitar(campo(0), "Bloco de Notas");
  digitar(campo(1), "escreva olá");
  assert.ok(botao("Fazer").disabled, "fora da lista não faz");
  answers.computador_estado = {
    ligado: true,
    apps: ["Calculadora", "Bloco de Notas"],
  };
  botao("Atualizar").fire("click");
  await flush();
  assert.equal(sent("computador_estado").length, 2);
  digitar(campo(0), "Bloco de Notas");
  digitar(campo(1), "escreva olá");
  assert.ok(!botao("Fazer").disabled);
  assert.deepEqual(sent("computador_apps"), []);
});

test("Fazer manda ao chat a mensagem do site e fecha o painel", async () => {
  answers.web_estado = { ligado: true, dominios: ["exemplo.test"] };
  fpm.button.fire("click");
  botao("Na web").fire("click");
  await flush();
  assert.ok(botao("exemplo.test"), "a lista aparece");
  botao("exemplo.test").fire("click");
  digitar(campo(1), "leia o título");
  botao("Fazer").fire("click");
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].display, "No site exemplo.test: leia o título");
  assert.doesNotMatch(
    enviados[0].display,
    /ler_tela|agir_na_tela|ler_pagina|agir_na_pagina/,
  );
  assert.match(enviados[0].prompt, /^No site exemplo\.test: leia o título /);
  assert.match(enviados[0].prompt, /ler_pagina/);
  assert.ok(fpm.panel.hidden);
});

test("com o chat ocupado, Fazer não envia", async () => {
  answers.web_estado = { ligado: true, dominios: ["exemplo.test"] };
  ocupado = true;
  fpm.button.fire("click");
  botao("Na web").fire("click");
  await flush();
  digitar(campo(0), "exemplo.test");
  digitar(campo(1), "leia");
  botao("Fazer").fire("click");
  assert.deepEqual(enviados, []);
  assert.ok(!fpm.panel.hidden);
});

test("o módulo não cria timer nem usa innerHTML, e o chat o liga pelo mesmo submit", () => {
  const src = readFileSync(
    new URL("../src/views/fazer-por-mim.ts", import.meta.url),
    "utf8",
  );
  assert.ok(
    !/setInterval|setTimeout|requestAnimationFrame|innerHTML/.test(src),
  );
  const chat = readFileSync(
    new URL("../src/views/chat.ts", import.meta.url),
    "utf8",
  );
  assert.ok(/fazerPorMim\(/.test(chat) && /void submit\(texto\)/.test(chat));
});

test("no chat, Fazer por mim guarda a bolha limpa no histórico e envia o prompt completo ao Bridge.chatSend", async () => {
  Object.defineProperty(globalThis, "navigator", {
    value: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
    configurable: true,
  });
  const { buildPrompt } = await import("../src/views/chat.ts");
  const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");
  State.settings = { ...DEFAULT_SETTINGS, chatModels: {} };
  State.chatHistory = [];
  State.view = "prompt";
  answers.computador_estado = { ligado: true, apps: ["Calculadora"] };
  answers.chat_send = { text: "4" };

  const view = buildPrompt(() => {});
  view.sync();
  const fpmBtn = view.el.find(".fazer-por-mim-btn")[0];
  assert.ok(fpmBtn, "botão Fazer por mim existe no chat Windows");
  fpmBtn.fire("click");
  await flush();

  const panel = view.el.find(".fazer-por-mim-panel")[0];
  panel
    .find(".chat-attach-item")
    .find((b) => b.textContent === "No PC")
    .fire("click");
  await flush();

  panel
    .find(".chat-attach-item")
    .find((b) => b.textContent === "Calculadora")
    .fire("click");
  const tarefa = panel.find(".chat-attach-search")[1];
  tarefa.value = "some 2 e 2";
  tarefa.fire("input");

  panel.find(".fazer-por-mim-fazer")[0].fire("click");
  await flush();
  await flush();

  assert.equal(State.chatHistory[0].role, "user");
  assert.equal(State.chatHistory[0].content, "No app Calculadora: some 2 e 2");
  assert.doesNotMatch(
    State.chatHistory[0].content,
    /ler_tela|agir_na_tela|ler_pagina|agir_na_pagina/,
  );
  const sentMsgs = sent("chat_send");
  assert.equal(sentMsgs.length, 1);
  assert.match(sentMsgs[0].query, /^No app Calculadora: some 2 e 2 /);
  assert.match(sentMsgs[0].query, /ler_tela/);
  assert.match(sentMsgs[0].query, /agir_na_tela/);
});

test("web: subdomínios de domínios permitidos e Todos os sites espelham autorizacao.rs, mantendo rede local bloqueada", () => {
  const lista = { ligado: true, lista: ["example.com"], todos: false };
  assert.deepEqual(situacao("web", lista, "docs.example.com"), {
    tipo: "pronto",
    alvo: "docs.example.com",
  });
  assert.deepEqual(situacao("web", lista, "https://a.b.EXAMPLE.com/x"), {
    tipo: "pronto",
    alvo: "a.b.example.com",
  });
  assert.deepEqual(situacao("web", lista, "myexample.com"), {
    tipo: "autorizar",
    alvo: "myexample.com",
  });
  assert.deepEqual(situacao("web", lista, "example.com.evil.org"), {
    tipo: "autorizar",
    alvo: "example.com.evil.org",
  });
  // IP listado não casa subdomínio de número (5 rótulos numéricos é inválido).
  assert.deepEqual(
    situacao("web", { ligado: true, lista: ["10.0.0.5"] }, "1.10.0.0.5"),
    { tipo: "invalido" },
  );

  // Com Todos os sites: domínios públicos ficam prontos; rede local exige autorização explícita.
  const todos = { ligado: true, lista: [], todos: true };
  assert.deepEqual(situacao("web", todos, "docs.github.com"), {
    tipo: "pronto",
    alvo: "docs.github.com",
  });
  assert.deepEqual(situacao("web", todos, "8.8.8.8"), {
    tipo: "pronto",
    alvo: "8.8.8.8",
  });
  for (const local of [
    "localhost:3000",
    "app.localhost",
    "127.0.0.1",
    "10.0.0.5",
    "192.168.0.1",
    "172.16.4.4",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "http://[::1]/",
    "http://[fd00::1]/",
    "http://[fe80::1]/",
    "http://[::ffff:127.0.0.1]/",
    "printer.local",
    "router.lan",
  ]) {
    const res = situacao("web", todos, local);
    assert.equal(res.tipo, "autorizar", local);
  }

  // Rede local explicitamente listada pelo dono passa.
  const localListado = {
    ligado: true,
    lista: ["localhost", "192.168.0.10"],
    todos: true,
  };
  assert.deepEqual(situacao("web", localListado, "http://localhost:8080"), {
    tipo: "pronto",
    alvo: "localhost",
  });
  assert.deepEqual(situacao("web", localListado, "http://app.localhost"), {
    tipo: "pronto",
    alvo: "app.localhost",
  });
  assert.deepEqual(situacao("web", localListado, "192.168.0.10"), {
    tipo: "pronto",
    alvo: "192.168.0.10",
  });
});

test("drawer web lê todosSites de web_estado, libera subdomínio/público e mostra aviso Allowed via All sites", async () => {
  setLanguage("en");
  answers.web_estado = {
    ligado: true,
    dominios: ["github.com"],
    todosSites: true,
  };
  fpm.button.fire("click");
  botao("On the web").fire("click");
  await flush();

  // Subdomínio listado fica pronto.
  digitar(campo(0), "docs.github.com");
  digitar(campo(1), "Summarize the release notes");
  assert.equal(botao("Do it").disabled, false);

  // Domínio público fora da lista fica pronto via All sites e mostra o aviso.
  digitar(campo(0), "example.org");
  assert.equal(botao("Do it").disabled, false);
  assert.ok(fpm.panel.textContent.includes("Allowed via All sites"));

  // Host local não listado continua bloqueado mesmo com All sites.
  digitar(campo(0), "localhost:3000");
  assert.equal(botao("Do it").disabled, true);
  assert.ok(
    fpm.panel.textContent.includes("localhost is not on the list yet."),
  );
  fpm.close();
});

test("eventos web-config-changed e computador-config-changed atualizam o painel aberto sem clicar Atualizar e limpam ao fechar", async () => {
  answers.web_estado = { ligado: true, dominios: [], todosSites: false };
  fpm.button.fire("click");
  botao("Na web").fire("click");
  await flush();

  digitar(campo(0), "docs.example.com");
  digitar(campo(1), "ler resumo");
  assert.equal(botao("Fazer").disabled, true);

  // Evento emitido pelo Rust após gravação no Hub libera na hora, sem clicar Atualizar.
  emit("web-config-changed", {
    ligado: true,
    dominios: ["example.com"],
    todosSites: false,
  });
  await flush();
  assert.equal(botao("Fazer").disabled, false);
  assert.equal(sent("web_estado").length, 1);

  // Ao fechar, limpa os listeners de foco e eventos Tauri.
  assert.equal((windowListeners.get("focus") ?? []).length, 1);
  fpm.close();
  assert.equal((windowListeners.get("focus") ?? []).length, 0);
  assert.ok(unregisteredListeners >= 2);
});

test("foco na janela relê o estado enquanto aberto (PC e web) e para após close()", async () => {
  answers.computador_estado = {
    ligado: true,
    apps: ["Calculadora"],
    todosApps: false,
  };
  fpm.button.fire("click");
  botao("No PC").fire("click");
  await flush();

  digitar(campo(0), "Bloco de Notas");
  digitar(campo(1), "escreva olá");
  assert.equal(botao("Fazer").disabled, true);
  assert.equal(sent("computador_estado").length, 1);

  // Usuário autorizou no Hub e voltou para a janela do chat (evento focus).
  answers.computador_estado = {
    ligado: true,
    apps: ["Calculadora", "Bloco de Notas"],
    todosApps: false,
  };
  fireWindow("focus");
  await flush();
  assert.equal(sent("computador_estado").length, 2);
  assert.equal(botao("Fazer").disabled, false);

  // Evento computador-config-changed também sincroniza diretamente.
  emit("computador-config-changed", {
    ligado: false,
    apps: [],
    todosApps: false,
  });
  await flush();
  assert.equal(botao("Fazer").disabled, true);
  assert.ok(botao("Ligar"));

  fpm.close();
  const antes = sent("computador_estado").length;
  fireWindow("focus");
  await flush();
  assert.equal(sent("computador_estado").length, antes);
});

test("reler com o campo em foco mantém o foco e o texto digitado", async () => {
  answers.web_estado = { ligado: true, dominios: [], todosSites: false };
  fpm.button.fire("click");
  botao("Na web").fire("click");
  await flush();

  // Navegador real: tirar do DOM o elemento focado manda o foco para o body. O DOM falso não faz isso,
  // então a regra é reproduzida aqui, só para os filhos que o redesenho remove do painel.
  const removerFilho = fpm.panel.removeChild.bind(fpm.panel);
  fpm.panel.removeChild = (node) => {
    if (
      node === document.activeElement ||
      node.contains?.(document.activeElement)
    ) {
      document.activeElement = document.body;
    }
    return removerFilho(node);
  };

  digitar(campo(0), "docs.example.com");
  const tarefa = campo(1);
  digitar(tarefa, "ler resu");
  tarefa.focus();

  fireWindow("focus");
  await flush();
  emit("web-config-changed", {
    ligado: true,
    dominios: ["example.com"],
    todosSites: false,
  });
  await flush();

  assert.equal(document.activeElement, tarefa);
  assert.equal(tarefa.value, "ler resu");
});

test("reler com o foco fora do painel não rouba o foco", async () => {
  answers.web_estado = { ligado: true, dominios: [], todosSites: false };
  fpm.button.fire("click");
  botao("Na web").fire("click");
  await flush();

  const fora = document.createElement("input");
  document.body.append(fora);
  fora.focus();
  fireWindow("focus");
  await flush();

  assert.equal(document.activeElement, fora);
  fora.remove();
});

test("trocar o idioma localiza rótulos, placeholders, avisos e mensagens do Fazer por mim", async () => {
  setLanguage("en");
  const enFpm = fazerPorMim({
    onChange() {},
    enviar() {},
    ocupado: () => false,
  });
  assert.ok(enFpm.button.textContent.includes("Do for me"));
  answers.web_estado = { ligado: false, dominios: [], todosSites: false };
  enFpm.button.fire("click");
  assert.ok(enFpm.panel.textContent.includes("What should Lumen do for you?"));
  assert.deepEqual(
    enFpm.panel.find(".chat-attach-item").map((b) => b.textContent),
    ["On the PC", "On the web"],
  );
  enFpm.panel
    .find(".chat-attach-item")
    .find((b) => b.textContent === "On the web")
    .fire("click");
  await flush();
  assert.ok(enFpm.panel.textContent.includes("‹ Back"));
  assert.ok(enFpm.panel.textContent.includes("Refresh"));
  assert.ok(enFpm.panel.textContent.includes("Allowed sites"));
  assert.ok(enFpm.panel.textContent.includes("No site allowed yet."));
  assert.ok(
    enFpm.panel.textContent.includes(
      '"Can browse the web" is off. Turn it on in the Hub and come back here.',
    ),
  );
  assert.equal(
    enFpm.panel.find(".chat-attach-search")[0].placeholder,
    "Site (from the list or new)",
  );
  assert.equal(
    enFpm.panel.find(".chat-attach-search")[1].placeholder,
    "What should Lumen do?",
  );
  const enMsg = montarMensagem("web", "example.com", "read title");
  assert.equal(enMsg.display, "On the site example.com: read title");
  assert.match(enMsg.prompt, /ler_pagina/);
  enFpm.close();

  setLanguage("pt-BR");
});
