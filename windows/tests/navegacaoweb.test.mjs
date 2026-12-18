// Navegação web (J16, M6.1 e M6.2): a parte pura da lista de domínios e as frases da situação do Agent
// Browser, com dados sintéticos. Quem valida e grava é o Rust (web/autorizacao.rs).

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

const {
  MAX_DOMINIOS,
  comDominio,
  configDaWeb,
  dominioDe,
  navegadorDe,
  nomeDoNavegador,
  semDominio,
  textoDaDepuracao,
  textoDoFirefox,
  textoDoNavegador,
} = await import("../src/core/navegacaoweb.ts");
const { navegacaoWebPage } = await import("../src/hub/pages/navegacaoweb.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");

test("o domínio normaliza maiúsculas, esquema, porta, caminho e subdomínio curinga", () => {
  assert.equal(dominioDe("  Exemplo.COM "), "exemplo.com");
  assert.equal(
    dominioDe("https://www.Exemplo.com:8443/caminho?x=1#y"),
    "www.exemplo.com",
  );
  assert.equal(dominioDe("http://docs.exemplo.com"), "docs.exemplo.com");
  assert.equal(dominioDe("*.exemplo.com"), "exemplo.com");
  assert.equal(dominioDe("exemplo.com."), "exemplo.com");
  assert.equal(dominioDe("localhost:3000"), "localhost");
  assert.equal(dominioDe("192.168.0.10"), "192.168.0.10");
});

test("o domínio recusa outros esquemas, usuário e senha, siglas soltas e números disfarçados", () => {
  for (const ruim of [
    "",
    "   ",
    "com",
    "file:///C:/x",
    "javascript:alert(1)",
    "data:text/html,x",
    "ftp://exemplo.com",
    "https://a@b.com",
    "ex emplo.com",
    "-x.com",
    "a..com",
    "http://2130706433",
    "http://0x7f.0.0.1",
    "127.1",
    "300.1.1.1",
    "exemplo.com:99999",
    "exemplo.com@evil.org",
    "a".repeat(300),
  ]) {
    assert.equal(dominioDe(ruim), null, JSON.stringify(ruim));
  }
});

test("acrescentar não repete, respeita o teto e remover tira só o domínio", () => {
  assert.deepEqual(comDominio([], "Exemplo.com"), {
    dominios: ["exemplo.com"],
  });
  assert.deepEqual(comDominio(["exemplo.com"], "https://exemplo.com/x"), {
    dominios: ["exemplo.com"],
  });
  assert.ok("error" in comDominio([], "file:///x"));
  const cheia = Array.from({ length: MAX_DOMINIOS }, (_, i) => `site${i}.com`);
  assert.ok("error" in comDominio(cheia, "outro.com"));
  assert.deepEqual(semDominio(["a.com", "b.com"], "a.com"), ["b.com"]);
});

test("a situação do Agent Browser diz instalado ou ausente e que nada é tentado sem ele", () => {
  assert.match(
    textoDoNavegador({ estado: "pronto", versao: "0.42.0" }),
    /installed.*0\.42\.0/,
  );
  assert.match(
    textoDoNavegador({ estado: "ausente", versao: null }),
    /not installed.*Nothing is tried/,
  );
  assert.match(
    textoDoNavegador({ estado: "incompativel", versao: "1.0.0" }),
    /1\.0\.0.*Nothing is tried/,
  );
  assert.match(
    textoDoNavegador({ estado: "falhou", versao: null }),
    /Nothing is tried/,
  );
});

test("a página não cria vigia nem timer contínuo, pede confirmação antes de ligar e não usa HTML", () => {
  const src = readFileSync(
    new URL("../src/hub/pages/navegacaoweb.ts", import.meta.url),
    "utf8",
  );
  // NW-A.8: o único setTimeout é o recheck curto depois de um clique do Firefox (uma vez, 1,5 s).
  assert.ok(!/setInterval|requestAnimationFrame/.test(src));
  assert.equal((src.match(/setTimeout\(/g) || []).length, 1);
  assert.ok(/setTimeout\(\(\) => void verificarFirefox\(\), 1500\)/.test(src));
  assert.ok(
    /createMasterSwitchController\(/.test(src) &&
      /WebBridge\.ligar\(true\)/.test(src),
  );
  assert.ok(!/innerHTML/.test(src));
  assert.ok(/in your own browser, with the logins you have there/.test(src));
  assert.ok(/never fills in passwords or card details/.test(src));
});

test("um arquivo antigo, sem o campo de todos os sites, fica com a opção desligada", () => {
  assert.deepEqual(configDaWeb({ ligado: true, dominios: ["a.com"] }), {
    ligado: true,
    dominios: ["a.com"],
    todosSites: false,
    navegador: "janela_propria",
    atalhoWeb: [],
    modoWeb: "segurar",
  });
  assert.equal(configDaWeb({ todosSites: true }).todosSites, true);
  assert.deepEqual(configDaWeb(null), {
    ligado: false,
    dominios: [],
    todosSites: false,
    navegador: "janela_propria",
    atalhoWeb: [],
    modoWeb: "segurar",
  });
});

test("o navegador: edge, chrome e firefox valem; qualquer outro valor, ou arquivo antigo, cai na janela própria", () => {
  assert.equal(navegadorDe("edge"), "edge");
  assert.equal(navegadorDe("chrome"), "chrome");
  assert.equal(navegadorDe("janela_propria"), "janela_propria");
  assert.equal(navegadorDe("firefox"), "firefox");
  assert.equal(navegadorDe(undefined), "janela_propria");
  assert.equal(
    configDaWeb({ ligado: true, navegador: "chrome" }).navegador,
    "chrome",
  );
  assert.equal(configDaWeb({ navegador: "x" }).navegador, "janela_propria");
  assert.equal(textoDaDepuracao(true), "Debugging is on");
  assert.equal(textoDaDepuracao(false), "Debugging is off: turn it on once");
});

const seletor = (page) => page.querySelectorAll("select")[0];

const botao = (page, texto) =>
  page.querySelectorAll("button").find((b) => b.textContent === texto);

test("Quais sites: o seletor aparece, pede confirmação antes de liberar, cancelar não liga e a linha de acesso total aparece", async () => {
  setLanguage("en");
  resetCalls();
  let webConfig = { ligado: true, dominios: [], todosSites: false };
  // Trocar internals.invoke desliga o registro de calls do shim: guardo as chamadas aqui.
  const chamadas = [];
  const enviados = () =>
    chamadas.filter(([c]) => c === "web_todos_sites").map(([, a]) => a);
  internals.invoke = async (cmd, args) => {
    chamadas.push([cmd, args]);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "web_config") return webConfig;
    if (cmd === "web_diagnostico")
      return { estado: "ausente", versao: null, aberto: false };
    if (cmd === "web_todos_sites") {
      webConfig = { ...webConfig, todosSites: args.todos };
      return webConfig;
    }
    return undefined;
  };
  const page = root();
  document.body.append(page);
  await navegacaoWebPage(page, makeCtxFor(root)());
  await flush();

  // O seletor aparece, com as duas escolhas e começando em "Só os da lista".
  const sel = seletor(page);
  assert.ok(sel, "o seletor Quais sites aparece");
  assert.equal(sel.value, "lista");
  assert.ok(page.textContent.includes("Which sites"));

  // Escolher "Todos os sites" só pede a confirmação: nada é enviado ainda.
  sel.value = "todos";
  sel.fire("change");
  assert.deepEqual(enviados(), []);
  assert.ok(page.textContent.includes("Let Lumen use all sites?"));
  assert.ok(botao(page, "Yes, allow") && botao(page, "Cancel"));

  // Cancelar não liga: nada é enviado e o seletor volta para a lista.
  botao(page, "Cancel").fire("click");
  await flush();
  assert.deepEqual(enviados(), []);
  assert.equal(seletor(page).value, "lista");
  assert.ok(!page.textContent.includes("All sites access is on"));

  // Confirmar liga, e a página mostra a linha de acesso total.
  seletor(page).value = "todos";
  seletor(page).fire("change");
  botao(page, "Yes, allow").fire("click");
  await flush();
  assert.deepEqual(enviados(), [{ todos: true }]);
  assert.ok(page.textContent.includes("All sites access is on"));
  assert.equal(seletor(page).value, "todos");
});

test("a página só fala com web_todos_sites pelo clique confirmado e não usa HTML", () => {
  const src = readFileSync(
    new URL("../src/hub/pages/navegacaoweb.ts", import.meta.url),
    "utf8",
  );
  assert.ok(/WebBridge\.todosSites\(true\)/.test(src));
  assert.ok(/confirmandoSites = true/.test(src));
  assert.ok(!/innerHTML/.test(src));
  assert.ok(!/setInterval|requestAnimationFrame/.test(src));
});

test("Em qual navegador: o seletor, a situação da depuração, o aviso de instalação e o botão da página de inspeção", async () => {
  setLanguage("en");
  let cfg = {
    ligado: true,
    dominios: [],
    todosSites: false,
    navegador: "janela_propria",
  };
  let estado = {
    escolhido: "janela_propria",
    instalados: ["edge"],
    depuracao: false,
  };
  const chamadas = [];
  internals.invoke = async (cmd, args) => {
    chamadas.push([cmd, args]);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "web_config") return cfg;
    if (cmd === "web_diagnostico")
      return { estado: "ausente", versao: null, aberto: false };
    if (cmd === "web_navegador") return estado;
    if (cmd === "web_navegador_definir") {
      estado = { ...estado, escolhido: args.navegador };
      cfg = { ...cfg, navegador: args.navegador };
      return estado;
    }
    return undefined;
  };
  const enviados = (nome) =>
    chamadas.filter(([c]) => c === nome).map(([, a]) => a);
  const page = root();
  document.body.append(page);
  await navegacaoWebPage(page, makeCtxFor(root)());
  await flush();

  // Com a janela própria, o bloco mostra o botão antigo e não o da página de inspeção.
  assert.ok(page.textContent.includes("Which browser Lumen acts in"));
  assert.ok(botao(page, "Open the browser for Lumen"));
  assert.equal(botao(page, "Open the browser's debugging page"), undefined);

  // O seletor do navegador é o segundo (o primeiro é "Quais sites").
  const seletorNav = () => page.querySelectorAll("select")[1];
  assert.equal(seletorNav().value, "janela_propria");

  // Escolher Edge grava pelo Hub, mostra "falta ligar" e some o botão antigo.
  seletorNav().value = "edge";
  seletorNav().fire("change");
  await flush();
  assert.deepEqual(enviados("web_navegador_definir"), [{ navegador: "edge" }]);
  assert.ok(page.textContent.includes("Debugging is off: turn it on once"));
  assert.equal(botao(page, "Open the browser for Lumen"), undefined);
  assert.ok(botao(page, "Open the browser's debugging page"));

  // Escolher Chrome, que não está instalado, avisa sem gravar nada além da escolha.
  seletorNav().value = "chrome";
  seletorNav().fire("change");
  await flush();
  assert.ok(page.textContent.includes("Chrome was not found on this PC."));

  // O botão abre a página de inspeção no navegador escolhido, e nenhum campo de porta ou caminho aparece.
  seletorNav().value = "edge";
  seletorNav().fire("change");
  await flush();
  botao(page, "Open the browser's debugging page").fire("click");
  await flush();
  assert.deepEqual(enviados("web_abrir_inspecao"), [{ navegador: "edge" }]);
  assert.ok(!page.textContent.includes("9222"));

  // Verificar de novo lê o estado: com a depuração ligada, a linha muda.
  estado = { ...estado, depuracao: true };
  botao(page, "Check again").fire("click");
  await flush();
  assert.ok(page.textContent.includes("Debugging is on"));
  assert.equal(enviados("web_navegador").length >= 2, true);
});

test("o bloco do navegador não usa HTML, nem timer, nem porta de depuração", () => {
  const src = readFileSync(
    new URL("../src/hub/pages/navegacaoweb.ts", import.meta.url),
    "utf8",
  );
  assert.ok(!/innerHTML/.test(src));
  assert.ok(!/remote-debugging-port|9222/.test(src));
  assert.ok(/WebBridge\.abrirInspecao\(n\)/.test(src));
  assert.ok(/WebBridge\.navegadorDefinir\(v\)/.test(src));
});

test("o atalho da web: o padrão é desligado e modo segurar; um arquivo antigo carrega assim", () => {
  const padrao = configDaWeb(null);
  assert.deepEqual(padrao.atalhoWeb, []);
  assert.equal(padrao.modoWeb, "segurar");
  assert.deepEqual(configDaWeb({ ligado: true }).atalhoWeb, []);
  assert.equal(configDaWeb({ ligado: true }).modoWeb, "segurar");
  const com = configDaWeb({ atalhoWeb: ["KeyF"], modoWeb: "alternar" });
  assert.deepEqual(com.atalhoWeb, ["KeyF"]);
  assert.equal(com.modoWeb, "alternar");
  assert.equal(configDaWeb({ modoWeb: "talvez" }).modoWeb, "segurar");
});

test("Atalho da navegação web: a linha, desligar, o modo e o aviso quando a web está desligada", async () => {
  setLanguage("en");
  resetCalls();
  let cfg = {
    ligado: true,
    dominios: [],
    todosSites: false,
    navegador: "janela_propria",
    atalhoWeb: ["F9"],
    modoWeb: "segurar",
  };
  const chamadas = [];
  internals.invoke = async (cmd, args) => {
    chamadas.push([cmd, args]);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "web_config") return cfg;
    if (cmd === "web_diagnostico")
      return { estado: "ausente", versao: null, aberto: false };
    if (cmd === "web_atalho_definir") {
      cfg = { ...cfg, atalhoWeb: args.atalho };
      return cfg;
    }
    if (cmd === "web_modo_atalho_definir") {
      cfg = { ...cfg, modoWeb: args.modo };
      return cfg;
    }
    return undefined;
  };
  const enviados = (nome) =>
    chamadas.filter(([c]) => c === nome).map(([, a]) => a);
  const page = root();
  document.body.append(page);
  await navegacaoWebPage(page, makeCtxFor(root)());
  await flush();

  // A linha aparece com o atalho gravado, "Mudar atalho" e "Desligar atalho".
  assert.ok(page.textContent.includes("Web browsing shortcut"));
  assert.ok(botao(page, "Change shortcut"));
  assert.ok(botao(page, "Turn off shortcut"));
  assert.ok(!page.textContent.includes("While Web browsing is off"));

  // Desligar manda a lista vazia: o Rust desliga e a linha some.
  botao(page, "Turn off shortcut").fire("click");
  await flush();
  assert.deepEqual(enviados("web_atalho_definir"), [{ atalho: [] }]);
  assert.equal(botao(page, "Turn off shortcut"), undefined);

  // O seletor de modo é o terceiro (Quais sites, Navegador, Modo do atalho) e grava pelo comando de modo.
  const modo = () => page.querySelectorAll("select")[2];
  assert.equal(modo().value, "segurar");
  modo().value = "alternar";
  modo().fire("change");
  await flush();
  assert.deepEqual(enviados("web_modo_atalho_definir"), [{ modo: "alternar" }]);
  assert.equal(modo().value, "alternar");

  // Com a Navegação web desligada, a linha avisa que o atalho não faz nada.
  cfg = { ...cfg, ligado: false };
  const desligada = root();
  document.body.append(desligada);
  await navegacaoWebPage(desligada, makeCtxFor(root)());
  await flush();
  assert.ok(
    desligada.textContent.includes(
      "While Web browsing is off, this shortcut does nothing.",
    ),
  );
});

test("a linha do atalho da web usa o gravador do Hub, o comando certo e nenhum HTML", () => {
  const src = readFileSync(
    new URL("../src/hub/pages/navegacaoweb.ts", import.meta.url),
    "utf8",
  );
  assert.ok(/shortcutRecorder\(/.test(src) && /"Change shortcut"/.test(src));
  assert.ok(/WebBridge\.atalhoDefinir\(combo\)/.test(src));
  assert.ok(/WebBridge\.atalhoDefinir\(\[\]\)/.test(src));
  assert.ok(/WebBridge\.modoAtalhoDefinir\(v\)/.test(src));
  assert.ok(!/innerHTML/.test(src));
  assert.ok(!/setInterval|requestAnimationFrame/.test(src));
});

test("Quais sites: confirmação adjacente, foco em Cancelar, Escape, restauração e redraw em segundo plano", async () => {
  setLanguage("en");
  resetCalls();
  const { ensureLiveRegions } = await import("../src/core/live-region.ts");
  let resolveNav;
  let webConfig = {
    ligado: true,
    dominios: [],
    todosSites: false,
    navegador: "janela_propria",
    atalhoWeb: [],
    modoWeb: "segurar",
  };
  const chamadas = [];
  internals.invoke = async (cmd, args) => {
    chamadas.push([cmd, args]);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "web_config") return webConfig;
    if (cmd === "web_diagnostico")
      return { estado: "ausente", versao: null, aberto: false };
    if (cmd === "web_navegador")
      return new Promise((r) => {
        resolveNav = r;
      });
    if (cmd === "web_todos_sites") {
      webConfig = { ...webConfig, todosSites: args.todos };
      return webConfig;
    }
    return undefined;
  };

  const page = root();
  document.body.append(page);
  await navegacaoWebPage(page, makeCtxFor(root)());
  await flush();

  const sitesSel = () =>
    page.querySelector('[data-focus-key="navegacaoweb-sites"]');
  sitesSel().focus();
  sitesSel().value = "todos";
  sitesSel().fire("change");

  const sitesRow = sitesSel().parentNode;
  const sitesCard = sitesRow.parentNode;
  const rowIdx = sitesCard.children.indexOf(sitesRow);
  const group = sitesCard.children[rowIdx + 1];
  assert.equal(
    group.getAttribute("role"),
    "group",
    "Which sites confirmation group renders immediately after its row",
  );
  const alertEl = group.querySelector('[role="alert"]');
  assert.ok(alertEl);
  assert.equal(group.getAttribute("aria-labelledby"), alertEl.id);

  const confirmBtn = group.querySelector(
    '[data-focus-key="navegacaoweb-sites-confirm"]',
  );
  const cancelBtn = group.querySelector(
    '[data-focus-key="navegacaoweb-sites-cancel"]',
  );
  assert.equal(
    document.activeElement,
    cancelBtn,
    "opening Which sites confirmation moves focus to Cancel",
  );
  assert.equal(cancelBtn.getAttribute("aria-label"), "Cancel: Which sites");
  assert.equal(
    confirmBtn.getAttribute("aria-label"),
    "Yes, allow: Which sites",
  );

  // Wait for initial assertive announcement to settle, then trigger background draw().
  await new Promise((r) => setTimeout(r, 70));
  const regions = ensureLiveRegions();
  assert.equal(regions.assertive.textContent, alertEl.textContent);

  confirmBtn.focus();
  resolveNav({
    escolhido: "janela_propria",
    instalados: ["edge"],
    depuracao: false,
  });
  await flush();
  const confirmAfterDraw = page.querySelector(
    '[data-focus-key="navegacaoweb-sites-confirm"]',
  );
  assert.equal(
    document.activeElement,
    confirmAfterDraw,
    "background draw() preserves focus on active confirmation button",
  );
  assert.equal(
    regions.assertive.textContent,
    alertEl.textContent,
    "background draw() does not re-announce deduplicated alert",
  );

  // Escape dismisses without invoking bridge, reverts value, and restores focus to <select>.
  const esc = confirmAfterDraw.fire("keydown", { key: "Escape" });
  assert.equal(esc.defaultPrevented, true);
  assert.equal(chamadas.filter(([c]) => c === "web_todos_sites").length, 0);
  assert.equal(sitesSel().value, "lista");
  assert.equal(
    document.activeElement,
    sitesSel(),
    "Escape restores focus to Which sites select",
  );

  // Cancel restores focus to <select>.
  sitesSel().value = "todos";
  sitesSel().fire("change");
  page
    .querySelector('[data-focus-key="navegacaoweb-sites-cancel"]')
    .fire("click");
  assert.equal(sitesSel().value, "lista");
  assert.equal(
    document.activeElement,
    sitesSel(),
    "Cancel restores focus to Which sites select",
  );

  // Confirm invokes web_todos_sites and restores focus to <select>.
  sitesSel().value = "todos";
  sitesSel().fire("change");
  page
    .querySelector('[data-focus-key="navegacaoweb-sites-confirm"]')
    .fire("click");
  await flush();
  assert.equal(sitesSel().value, "todos");
  assert.equal(
    document.activeElement,
    sitesSel(),
    "Confirm restores focus to Which sites select",
  );
});

test("botões de ação dos cartões de atalho, navegador do dono e depuração ficam dentro de .av-actions", async () => {
  setLanguage("en");
  resetCalls();
  let cfg = {
    ligado: true,
    dominios: [],
    todosSites: false,
    navegador: "janela_propria",
    atalhoWeb: ["F9"],
    modoWeb: "segurar",
  };
  let estado = {
    escolhido: "janela_propria",
    instalados: ["edge"],
    depuracao: false,
  };
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "web_config") return cfg;
    if (cmd === "web_diagnostico")
      return { estado: "ausente", versao: null, aberto: false };
    if (cmd === "web_navegador") return estado;
    if (cmd === "web_navegador_definir") {
      estado = { ...estado, escolhido: args.navegador };
      cfg = { ...cfg, navegador: args.navegador };
      return estado;
    }
    return undefined;
  };
  const page = root();
  document.body.append(page);
  await navegacaoWebPage(page, makeCtxFor(root)());
  await flush();

  const desligar = botao(page, "Turn off shortcut");
  assert.ok(desligar, "botão de desligar atalho aparece");
  assert.equal(desligar.parentElement?.tagName, "DIV");
  assert.ok(
    desligar.parentElement?.classList.contains("av-actions"),
    "desligar atalho fica dentro de .av-actions",
  );

  const abrirDono = botao(page, "Open the browser for Lumen");
  assert.ok(abrirDono, "botão de abrir o navegador aparece");
  assert.equal(abrirDono.parentElement?.tagName, "DIV");
  assert.ok(
    abrirDono.parentElement?.classList.contains("av-actions"),
    "abrir o navegador fica dentro de .av-actions",
  );

  const seletorNav = page.querySelectorAll("select")[1];
  seletorNav.value = "edge";
  seletorNav.fire("change");
  await flush();

  const depuracao = botao(page, "Open the browser's debugging page");
  const verificar = botao(page, "Check again");
  assert.ok(depuracao && verificar, "botões de depuração aparecem");
  assert.equal(depuracao.parentElement?.tagName, "DIV");
  assert.ok(
    depuracao.parentElement?.classList.contains("av-actions"),
    "botão da página de depuração fica dentro de .av-actions",
  );
  assert.equal(
    verificar.parentElement,
    depuracao.parentElement,
    "os dois botões de depuração compartilham o mesmo contêiner .av-actions",
  );
});

// NW-A.8: o Firefox pela extensão do Lumen. Os quatro estados, os dois botões e um só recheck curto depois do clique.
// Só o setTimeout de 1500 ms é interceptado (o `flush` dos testes usa outro prazo).

/** Intercepta só o recheck de 1500 ms: devolve a lista de funções agendadas e a função que restaura o original. */
function interceptarRecheck() {
  const agendados = [];
  const original = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...resto) => {
    if (ms === 1500) {
      agendados.push(fn);
      return 0;
    }
    return original(fn, ms, ...resto);
  };
  return { agendados, restaurar: () => (globalThis.setTimeout = original) };
}

test("Firefox: navegadorDe aceita firefox, o nome é Firefox e cada situação diz o que falta", () => {
  setLanguage("en");
  assert.equal(navegadorDe("firefox"), "firefox");
  assert.equal(navegadorDe("qualquer"), "janela_propria");
  assert.equal(nomeDoNavegador("firefox"), "Firefox");
  assert.equal(textoDoFirefox("conectado"), "Firefox connected");
  assert.equal(
    textoDoFirefox("sem_extensao"),
    "Lumen's extension is not installed or is off in Firefox",
  );
  assert.equal(
    textoDoFirefox("sem_permissao"),
    "Sites still need permission in Firefox",
  );
  assert.equal(textoDoFirefox("firefox_fechado"), "Firefox is closed");
  assert.equal(
    textoDoFirefox("desligado"),
    "Click Connect to Firefox to start.",
  );
});

test("Firefox: com o Firefox escolhido, o cartão mostra os dois botões e cada um dos quatro estados", async () => {
  setLanguage("en");
  const cfg = {
    ligado: true,
    dominios: ["exemplo.com"],
    todosSites: false,
    navegador: "firefox",
  };
  let estado = "sem_extensao";
  const chamadas = [];
  internals.invoke = async (cmd, args) => {
    chamadas.push([cmd, args]);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "web_config") return cfg;
    if (cmd === "web_diagnostico")
      return { estado: "ausente", versao: null, aberto: false };
    if (cmd === "web_navegador")
      return {
        escolhido: "firefox",
        instalados: ["firefox"],
        depuracao: false,
      };
    if (cmd === "web_firefox_estado") return estado;
    return undefined;
  };
  const lidos = () =>
    chamadas.filter(([c]) => c === "web_firefox_estado").length;
  const page = root();
  document.body.append(page);
  await navegacaoWebPage(page, makeCtxFor(root)());
  await flush();

  // A situação é lida ao abrir; os dois botões do Firefox aparecem e os da depuração não.
  assert.equal(lidos(), 1);
  assert.ok(botao(page, "Connect to Firefox"));
  assert.ok(botao(page, "Allow the sites"));
  assert.equal(botao(page, "Open the browser's debugging page"), undefined);
  assert.ok(
    page.textContent.includes(
      "Lumen's extension is not installed or is off in Firefox",
    ),
  );

  for (const [valor, texto] of [
    ["conectado", "Firefox connected"],
    ["sem_permissao", "Sites still need permission in Firefox"],
    ["firefox_fechado", "Firefox is closed"],
    ["desligado", "Click Connect to Firefox to start."],
  ]) {
    estado = valor;
    botao(page, "Check again").fire("click");
    await flush();
    assert.ok(page.textContent.includes(texto), valor);
  }
  assert.equal(lidos(), 5);
});

test("Firefox: escolher o Firefox no seletor grava pelo Hub e lê a situação; sem o Firefox instalado avisa", async () => {
  setLanguage("en");
  const cfg = {
    ligado: true,
    dominios: [],
    todosSites: false,
    navegador: "janela_propria",
  };
  const chamadas = [];
  internals.invoke = async (cmd, args) => {
    chamadas.push([cmd, args]);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "web_config") return cfg;
    if (cmd === "web_diagnostico")
      return { estado: "ausente", versao: null, aberto: false };
    if (cmd === "web_navegador")
      return {
        escolhido: "janela_propria",
        instalados: ["edge"],
        depuracao: false,
      };
    if (cmd === "web_navegador_definir")
      return {
        escolhido: args.navegador,
        instalados: ["edge"],
        depuracao: false,
      };
    if (cmd === "web_firefox_estado") return "desligado";
    return undefined;
  };
  const enviados = (nome) =>
    chamadas.filter(([c]) => c === nome).map(([, a]) => a);
  const page = root();
  document.body.append(page);
  await navegacaoWebPage(page, makeCtxFor(root)());
  await flush();

  const seletorNav = () => page.querySelectorAll("select")[1];
  seletorNav().value = "firefox";
  seletorNav().fire("change");
  await flush();
  assert.deepEqual(enviados("web_navegador_definir"), [
    { navegador: "firefox" },
  ]);
  assert.equal(enviados("web_firefox_estado").length, 1);
  assert.ok(botao(page, "Connect to Firefox"));
  assert.ok(page.textContent.includes("Firefox was not found on this PC."));
  // Nada de JSON, caminho, token nem porta na tela.
  assert.ok(!/token|\.exe|9222|\{"/.test(page.textContent));
});

test("Firefox: Conectar chama só o comando do clique e relê a situação; Permitir pede a página da extensão e mostra a recusa do Rust", async () => {
  setLanguage("en");
  const cfg = {
    ligado: true,
    dominios: ["exemplo.com"],
    todosSites: false,
    navegador: "firefox",
  };
  let estado = "desligado";
  let recusa = null;
  const chamadas = [];
  internals.invoke = async (cmd, args) => {
    chamadas.push([cmd, args]);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "web_config") return cfg;
    if (cmd === "web_diagnostico")
      return { estado: "ausente", versao: null, aberto: false };
    if (cmd === "web_navegador")
      return {
        escolhido: "firefox",
        instalados: ["firefox"],
        depuracao: false,
      };
    if (cmd === "web_firefox_estado") return estado;
    if (cmd === "web_firefox_conectar") {
      estado = "conectado";
      return undefined;
    }
    if (cmd === "web_firefox_permitir") {
      if (recusa) throw recusa;
      return undefined;
    }
    return undefined;
  };
  const enviados = (nome) =>
    chamadas.filter(([c]) => c === nome).map(([, a]) => a);
  const intercept = interceptarRecheck();
  try {
    const page = root();
    document.body.append(page);
    await navegacaoWebPage(page, makeCtxFor(root)());
    await flush();
    assert.ok(page.textContent.includes("Click Connect to Firefox to start."));

    // Conectar: o comando sai, a situação é relida e fica o recheck curto (um só).
    botao(page, "Connect to Firefox").fire("click");
    await flush();
    assert.equal(enviados("web_firefox_conectar").length, 1);
    assert.ok(page.textContent.includes("Firefox connected"));
    assert.equal(intercept.agendados.length, 1);

    // Clicar de novo manda o comando de novo; quem não duplica o canal é o Rust (idempotente).
    botao(page, "Connect to Firefox").fire("click");
    await flush();
    assert.equal(enviados("web_firefox_conectar").length, 2);

    // Permitir os sites: o comando sai, a página do Firefox é que pede; o recheck curto é agendado de novo.
    botao(page, "Allow the sites").fire("click");
    await flush();
    assert.equal(enviados("web_firefox_permitir").length, 1);
    assert.ok(page.textContent.includes("Firefox opens the extension's page"));
    assert.equal(intercept.agendados.length, 3);

    // A recusa do Rust (sem site na lista) aparece como texto da página.
    recusa = "Adicione um site à lista antes de permitir no Firefox.";
    botao(page, "Allow the sites").fire("click");
    await flush();
    assert.ok(
      page.textContent.includes(
        "Adicione um site à lista antes de permitir no Firefox.",
      ),
    );

    // O recheck agendado relê a situação quando roda (sem timer contínuo).
    const antes = enviados("web_firefox_estado").length;
    intercept.agendados[0]();
    await flush();
    assert.equal(enviados("web_firefox_estado").length, antes + 1);
  } finally {
    intercept.restaurar();
  }
});

// NW-A.9: "Instalar a extensão no Firefox" só aparece em sem_extensao; o clique manda só o comando do Hub e
// o recheck curto (o mesmo de NW-A.8, um só agendamento).
test("Firefox NW-A.9: o botão Instalar aparece só em sem_extensao e o clique chama só web_firefox_instalar", async () => {
  setLanguage("en");
  const cfg = {
    ligado: true,
    dominios: ["exemplo.com"],
    todosSites: false,
    navegador: "firefox",
  };
  let estado = "sem_extensao";
  let recusa = null;
  const chamadas = [];
  internals.invoke = async (cmd, args) => {
    chamadas.push([cmd, args]);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "web_config") return cfg;
    if (cmd === "web_diagnostico")
      return { estado: "ausente", versao: null, aberto: false };
    if (cmd === "web_navegador")
      return {
        escolhido: "firefox",
        instalados: ["firefox"],
        depuracao: false,
      };
    if (cmd === "web_firefox_estado") return estado;
    if (cmd === "web_firefox_instalar") {
      if (recusa) throw recusa;
      return undefined;
    }
    return undefined;
  };
  const enviados = (nome) =>
    chamadas.filter(([c]) => c === nome).map(([, a]) => a);
  const rotulo = "Install the extension in Firefox";
  const intercept = interceptarRecheck();
  try {
    const page = root();
    document.body.append(page);
    await navegacaoWebPage(page, makeCtxFor(root)());
    await flush();

    // Com o Firefox aberto e sem a extensão, o botão aparece.
    assert.ok(botao(page, rotulo));

    // Nos outros estados ele some.
    for (const valor of [
      "desligado",
      "conectado",
      "sem_permissao",
      "firefox_fechado",
    ]) {
      estado = valor;
      botao(page, "Check again").fire("click");
      await flush();
      assert.equal(botao(page, rotulo), undefined, valor);
    }

    // Volta a sem_extensao: o clique manda só o comando de instalar e agenda um recheck curto.
    estado = "sem_extensao";
    botao(page, "Check again").fire("click");
    await flush();
    botao(page, rotulo).fire("click");
    await flush();
    assert.equal(enviados("web_firefox_instalar").length, 1);
    assert.equal(enviados("web_firefox_conectar").length, 0);
    assert.equal(enviados("web_firefox_permitir").length, 0);
    assert.equal(intercept.agendados.length, 1);

    // A recusa do Rust (Firefox não achado) aparece como texto da página.
    recusa = "não achei o Firefox neste computador";
    botao(page, rotulo).fire("click");
    await flush();
    assert.ok(page.textContent.includes(recusa));
  } finally {
    intercept.restaurar();
  }
});
