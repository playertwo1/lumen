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
  dominioNaLista,
  eRedeLocal,
  formatRadarLines,
  navegadorDe,
  nomeDoNavegador,
  parseRadarLines,
  radarConfigDe,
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
  assert.equal(dominioDe("https://[2001:DB8::1]:8080/x"), "2001:db8::1");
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
    "https://exemplo.com/ação",
    "[::::]",
    "[1:2]",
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

/** Intercepta só o recheck de 1500 ms (setTimeout e clearTimeout): devolve agendados, cancelados e restaurar. */
function interceptarRecheck() {
  const agendados = [];
  const cancelados = [];
  let nextId = 7000;
  const originalSet = globalThis.setTimeout;
  const originalClear = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms, ...resto) => {
    if (ms === 1500) {
      const id = nextId++;
      agendados.push({ id, fn });
      return id;
    }
    return originalSet(fn, ms, ...resto);
  };
  globalThis.clearTimeout = (id) => {
    if (typeof id === "number" && id >= 7000) {
      cancelados.push(id);
      return;
    }
    return originalClear(id);
  };
  return {
    agendados,
    cancelados,
    restaurar: () => {
      globalThis.setTimeout = originalSet;
      globalThis.clearTimeout = originalClear;
    },
  };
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

const botoesFirefox = (page) => {
  const status = page.querySelector(".ff-status");
  const card = status?.parentNode;
  const actions = card?.querySelector(".av-actions");
  return actions ? actions.querySelectorAll("button") : [];
};

test("Firefox: cada estado (null, desligado, firefox_fechado, sem_extensao, sem_permissao, conectado) mostra só as ações, botão primário, selo e dica certos", async () => {
  setLanguage("en");
  let resolveEstado;
  let estado = "desligado";
  let segurarPrimeiraLeitura = true;
  const cfg = {
    ligado: true,
    dominios: ["exemplo.com"],
    todosSites: false,
    navegador: "firefox",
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
        escolhido: "firefox",
        instalados: ["firefox"],
        depuracao: false,
      };
    if (cmd === "web_firefox_estado") {
      if (segurarPrimeiraLeitura) {
        segurarPrimeiraLeitura = false;
        return new Promise((r) => {
          resolveEstado = r;
        });
      }
      return estado;
    }
    return undefined;
  };
  const page = root();
  document.body.append(page);
  await navegacaoWebPage(page, makeCtxFor(root)());
  await flush();

  const hintText = "Firefox opens the extension's page";
  const assertEstado = ({
    pill,
    tone,
    statusText,
    buttons,
    primary,
    showHint,
  }) => {
    const statusEl = page.querySelector(".ff-status");
    assert.ok(statusEl, `status line exists (${pill})`);
    assert.equal(statusEl.getAttribute("role"), "status");
    const pillEl = statusEl.querySelector(".ff-status-pill");
    assert.equal(pillEl?.textContent, pill);
    assert.ok(
      pillEl?.classList.contains(`ff-status-pill--${tone}`),
      `pill tone ${tone}`,
    );
    assert.ok(statusEl.textContent.includes(statusText), statusText);
    const btns = botoesFirefox(page);
    assert.deepEqual(
      btns.map((b) => b.textContent),
      buttons,
    );
    const primaries = btns.filter((b) => b.classList.contains("primary"));
    assert.deepEqual(
      primaries.map((b) => b.textContent),
      primary ? [primary] : [],
    );
    assert.equal(page.textContent.includes(hintText), showHint);
    assert.equal(botao(page, "Open the browser's debugging page"), undefined);
  };

  // Estado inicial null (carregando primeira leitura).
  assertEstado({
    pill: "Checking…",
    tone: "unknown",
    statusText: "Checking Firefox…",
    buttons: ["Check again"],
    primary: null,
    showHint: false,
  });
  const checkLoading = botoesFirefox(page)[0];
  assert.equal(checkLoading.hasAttribute("disabled"), false);
  assert.equal(checkLoading.getAttribute("aria-disabled"), "true");
  assert.equal(checkLoading.getAttribute("aria-busy"), "true");

  // Resolve para desligado.
  resolveEstado("desligado");
  await flush();
  assertEstado({
    pill: "Not connected",
    tone: "unknown",
    statusText: "Click Connect to Firefox to start.",
    buttons: ["Connect to Firefox", "Check again"],
    primary: "Connect to Firefox",
    showHint: false,
  });

  // Passa pelos demais 4 estados.
  const casos = [
    [
      "firefox_fechado",
      {
        pill: "Firefox closed",
        tone: "fail",
        statusText: "Firefox is closed",
        buttons: ["Check again"],
        primary: "Check again",
        showHint: false,
      },
    ],
    [
      "sem_extensao",
      {
        pill: "Extension missing",
        tone: "pending",
        statusText: "Lumen's extension is not installed or is off in Firefox",
        buttons: ["Install the extension in Firefox", "Check again"],
        primary: "Install the extension in Firefox",
        showHint: false,
      },
    ],
    [
      "sem_permissao",
      {
        pill: "Permission needed",
        tone: "pending",
        statusText: "Sites still need permission in Firefox",
        buttons: ["Allow the sites", "Check again"],
        primary: "Allow the sites",
        showHint: true,
      },
    ],
    [
      "conectado",
      {
        pill: "Connected",
        tone: "success",
        statusText: "Firefox connected",
        buttons: ["Allow the sites", "Check again"],
        primary: null,
        showHint: false,
      },
    ],
  ];
  for (const [valor, esperado] of casos) {
    estado = valor;
    botao(page, "Check again").fire("click");
    await flush();
    assertEstado(esperado);
  }
  assert.equal(chamadas.filter(([c]) => c === "web_firefox_estado").length, 5);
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

test("Firefox: Conectar, Permitir e recusa do Rust respeitam o estado e o recheck único", async () => {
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
      estado = "sem_permissao";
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

    // Conectar: o comando sai, a situação é relida (sem_permissao) e fica o recheck curto.
    botao(page, "Connect to Firefox").fire("click");
    await flush();
    assert.equal(enviados("web_firefox_conectar").length, 1);
    assert.ok(
      page.textContent.includes("Sites still need permission in Firefox"),
    );
    assert.ok(page.textContent.includes("Firefox opens the extension's page"));
    assert.equal(intercept.agendados.length, 1);

    // Permitir os sites: o comando sai e substitui o recheck anterior (cancelando o primeiro).
    botao(page, "Allow the sites").fire("click");
    await flush();
    assert.equal(enviados("web_firefox_permitir").length, 1);
    assert.equal(intercept.agendados.length, 2);
    assert.deepEqual(intercept.cancelados, [intercept.agendados[0].id]);

    // A recusa do Rust (sem site na lista) aparece como texto da página e limpa o busy state.
    recusa = "Adicione um site à lista antes de permitir no Firefox.";
    botao(page, "Allow the sites").fire("click");
    await flush();
    assert.ok(
      page.textContent.includes(
        "Adicione um site à lista antes de permitir no Firefox.",
      ),
    );
    for (const b of botoesFirefox(page)) {
      assert.equal(b.hasAttribute("disabled"), false);
      assert.equal(b.getAttribute("aria-disabled"), null);
      assert.equal(b.getAttribute("aria-busy"), null);
    }

    // O recheck agendado relê a situação quando roda (sem timer contínuo).
    const antes = enviados("web_firefox_estado").length;
    estado = "conectado";
    intercept.agendados[1].fn();
    await flush();
    assert.equal(enviados("web_firefox_estado").length, antes + 1);
    assert.ok(page.textContent.includes("Firefox connected"));
    assert.ok(!page.textContent.includes("Firefox opens the extension's page"));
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

    // Com o Firefox aberto e sem a extensão, o botão aparece como primário.
    assert.ok(botao(page, rotulo));
    assert.ok(botao(page, rotulo).classList.contains("primary"));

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

test("Firefox: todas as quatro ações desabilitam botões e marcam aria-busy até a promessa encerrar, incluindo erro em permitirFirefox", async () => {
  setLanguage("en");
  const cfg = {
    ligado: true,
    dominios: ["exemplo.com"],
    todosSites: false,
    navegador: "firefox",
  };
  let estado = "desligado";
  const pendentes = {};
  const criarPendente = (cmd) =>
    new Promise((resolve, reject) => {
      pendentes[cmd] = { resolve, reject };
    });
  let segurar = null;
  internals.invoke = async (cmd) => {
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
    if (cmd === segurar) return criarPendente(cmd);
    if (cmd === "web_firefox_estado") return estado;
    return undefined;
  };
  const intercept = interceptarRecheck();
  try {
    const page = root();
    document.body.append(page);
    await navegacaoWebPage(page, makeCtxFor(root)());
    await flush();

    const assertBusy = (activeLabel) => {
      const btns = botoesFirefox(page);
      assert.ok(btns.length > 0);
      for (const b of btns) {
        assert.equal(
          b.hasAttribute("disabled"),
          false,
          `${b.textContent} stays focusable without native disabled`,
        );
        assert.equal(
          b.getAttribute("aria-disabled"),
          "true",
          `${b.textContent} aria-disabled`,
        );
        assert.equal(
          b.getAttribute("aria-busy"),
          b.textContent === activeLabel ? "true" : null,
          `${b.textContent} aria-busy`,
        );
      }
    };
    const assertIdle = () => {
      for (const b of botoesFirefox(page)) {
        assert.equal(
          b.hasAttribute("disabled"),
          false,
          `${b.textContent} stays without native disabled`,
        );
        assert.equal(
          b.getAttribute("aria-disabled"),
          null,
          `${b.textContent} re-enabled`,
        );
        assert.equal(b.getAttribute("aria-busy"), null);
      }
    };

    // 1. conectarFirefox()
    segurar = "web_firefox_conectar";
    botao(page, "Connect to Firefox").fire("click");
    assertBusy("Connect to Firefox");
    segurar = null;
    estado = "sem_extensao";
    pendentes.web_firefox_conectar.resolve(undefined);
    await flush();
    assertIdle();

    // 2. instalarFirefox()
    segurar = "web_firefox_instalar";
    botao(page, "Install the extension in Firefox").fire("click");
    assertBusy("Install the extension in Firefox");
    segurar = null;
    pendentes.web_firefox_instalar.resolve(undefined);
    await flush();
    assertIdle();

    // 3. verificarFirefox()
    segurar = "web_firefox_estado";
    estado = "sem_permissao";
    botao(page, "Check again").fire("click");
    assertBusy("Check again");
    segurar = null;
    pendentes.web_firefox_estado.resolve("sem_permissao");
    await flush();
    assertIdle();

    // 4. permitirFirefox() com erro: mantém busy durante IPC e redesenha no erro.
    segurar = "web_firefox_permitir";
    botao(page, "Allow the sites").fire("click");
    assertBusy("Allow the sites");
    segurar = null;
    pendentes.web_firefox_permitir.reject("Permissão recusada no Firefox.");
    await flush();
    assertIdle();
    assert.ok(page.textContent.includes("Permissão recusada no Firefox."));
  } finally {
    intercept.restaurar();
  }
});

test("Firefox: ctx.onLeave cancela o recheck agendado, impede web_firefox_estado depois de sair e preserva o cleanup de atalhos", async () => {
  setLanguage("en");
  const cfg = {
    ligado: true,
    dominios: ["exemplo.com"],
    todosSites: false,
    navegador: "firefox",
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
        escolhido: "firefox",
        instalados: ["firefox"],
        depuracao: false,
      };
    if (cmd === "web_firefox_estado") return "sem_permissao";
    if (cmd === "web_firefox_permitir") return undefined;
    return undefined;
  };
  const intercept = interceptarRecheck();
  try {
    const page = root();
    document.body.append(page);
    const ctx = makeCtxFor(root)();
    let prevLeaveCalled = false;
    ctx.onLeave = () => {
      prevLeaveCalled = true;
    };
    await navegacaoWebPage(page, ctx);
    await flush();

    botao(page, "Allow the sites").fire("click");
    await flush();
    assert.equal(intercept.agendados.length, 1);

    const estadoCallsBefore = chamadas.filter(
      ([c]) => c === "web_firefox_estado",
    ).length;
    ctx.onLeave?.();
    assert.equal(prevLeaveCalled, true, "chains previous ctx.onLeave");
    assert.deepEqual(intercept.cancelados, [intercept.agendados[0].id]);

    // Mesmo se o callback do timeout disparasse tarde, nada é enviado após sair.
    intercept.agendados[0].fn();
    await flush();
    assert.equal(
      chamadas.filter(([c]) => c === "web_firefox_estado").length,
      estadoCallsBefore,
    );
  } finally {
    intercept.restaurar();
  }
});

test("Firefox: status usa role=status e anuncia transições pela live-region educada", async () => {
  setLanguage("en");
  const { ensureLiveRegions } = await import("../src/core/live-region.ts");
  const cfg = {
    ligado: true,
    dominios: ["exemplo.com"],
    todosSites: false,
    navegador: "firefox",
  };
  let estado = "sem_permissao";
  internals.invoke = async (cmd) => {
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
  const page = root();
  document.body.append(page);
  const ctx = makeCtxFor(root)();
  await navegacaoWebPage(page, ctx);
  await flush();

  const statusEl = page.querySelector(".ff-status");
  assert.equal(statusEl?.getAttribute("role"), "status");
  assert.equal(statusEl?.getAttribute("aria-live"), "off");

  await new Promise((r) => setTimeout(r, 70));
  const regions = ensureLiveRegions();
  assert.ok(
    regions.polite.textContent.includes(
      "Sites still need permission in Firefox",
    ),
  );

  estado = "conectado";
  botao(page, "Check again").fire("click");
  await flush();
  await new Promise((r) => setTimeout(r, 70));
  assert.ok(regions.polite.textContent.includes("Firefox connected"));
  ctx.onLeave?.();
});

test("copy do herói, seletor de navegador e estado vazio de domínios incluem Firefox e passam por t()", async () => {
  const cfg = {
    ligado: false,
    dominios: [],
    todosSites: false,
    navegador: "janela_propria",
  };
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "web_config") return cfg;
    if (cmd === "web_diagnostico")
      return { estado: "ausente", versao: null, aberto: false };
    if (cmd === "web_navegador")
      return {
        escolhido: "janela_propria",
        instalados: ["edge", "chrome", "firefox"],
        depuracao: false,
      };
    return undefined;
  };

  const makeHeroCtx = () => {
    const ctx = makeCtxFor(root)();
    ctx.hero = (_id, title, subtitle) => {
      const el = root();
      el.textContent = `${title} ${subtitle}`;
      return el;
    };
    return ctx;
  };

  setLanguage("en");
  const enPage = root();
  document.body.append(enPage);
  await navegacaoWebPage(enPage, makeHeroCtx());
  await flush();
  assert.ok(enPage.textContent.includes("(Chrome, Edge, or Firefox)"));
  assert.ok(
    enPage.textContent.includes(
      "Edge, Chrome, and Firefox act in the browser you already have open",
    ),
  );
  assert.ok(
    enPage.textContent.includes(
      "Add your first domain below so Lumen only opens pages where you allow it.",
    ),
  );
  assert.ok(botao(enPage, "Add domain"));

  setLanguage("pt-BR");
  const ptPage = root();
  document.body.append(ptPage);
  await navegacaoWebPage(ptPage, makeHeroCtx());
  await flush();
  assert.ok(ptPage.textContent.includes("(Chrome, Edge ou Firefox)"));
  assert.ok(
    ptPage.textContent.includes(
      "Edge, Chrome e Firefox agem no navegador que você já tem aberto",
    ),
  );
  assert.ok(
    ptPage.textContent.includes(
      "Adicione o primeiro domínio abaixo para permitir que o Lumen abra páginas apenas onde você autorizar.",
    ),
  );
  assert.ok(botao(ptPage, "Adicionar domínio"));
  setLanguage("en");
});

test("eRedeLocal e dominioNaLista espelham autorizacao.rs", () => {
  assert.equal(dominioNaLista(["example.com"], "example.com"), true);
  assert.equal(dominioNaLista(["example.com"], "docs.example.com"), true);
  assert.equal(dominioNaLista(["example.com"], "a.b.example.com"), true);
  assert.equal(dominioNaLista(["example.com"], "myexample.com"), false);
  assert.equal(dominioNaLista(["example.com"], "example.com.evil.org"), false);
  assert.equal(dominioNaLista(["10.0.0.5"], "1.10.0.0.5"), false);
  assert.equal(dominioNaLista(["10.0.0.5"], "10.0.0.5"), true);

  for (const h of [
    "localhost",
    "app.localhost",
    "printer.local",
    "service.internal",
    "router.lan",
    "nas.home.arpa",
    "127.0.0.1",
    "10.0.0.1",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "255.255.255.255",
    "224.0.0.1",
    "::1",
    "::",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:192.168.0.1",
  ]) {
    assert.equal(eRedeLocal(h), true, h);
  }
  for (const pub of [
    "example.com",
    "docs.github.com",
    "8.8.8.8",
    "2606:4700:4700::1111",
  ]) {
    assert.equal(eRedeLocal(pub), false, pub);
  }
});

test("Allowed domains adapta a introdução quando Todos os sites está ligado", async () => {
  setLanguage("en");
  let webConfig = {
    ligado: true,
    dominios: ["github.com"],
    todosSites: false,
    navegador: "firefox",
  };
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "web_config") return webConfig;
    if (cmd === "web_diagnostico")
      return { estado: "ausente", versao: null, aberto: false };
    if (cmd === "web_navegador")
      return {
        escolhido: "firefox",
        instalados: ["firefox"],
        depuracao: false,
      };
    if (cmd === "web_firefox_estado") return "conectado";
    if (cmd === "web_todos_sites") {
      webConfig = { ...webConfig, todosSites: args.todos };
      return webConfig;
    }
    return undefined;
  };
  const page = root();
  document.body.append(page);
  const ctx = makeCtxFor(root)();
  await navegacaoWebPage(page, ctx);
  await flush();

  assert.ok(
    page.textContent.includes(
      "Lumen only opens pages on the domains in this list",
    ),
  );
  assert.ok(
    !page.textContent.includes(
      'While "All sites" is on, this list does not limit Lumen.',
    ),
  );

  // Liga Todos os sites -> introdução muda e não contradiz mais o aviso acima.
  seletor(page).value = "todos";
  seletor(page).fire("change");
  botao(page, "Yes, allow").fire("click");
  await flush();

  assert.ok(
    page.textContent.includes(
      'While "All sites" is on, this list does not limit Lumen. It applies again when you go back to "Only the ones on the list".',
    ),
  );
  assert.ok(
    !page.textContent.includes(
      "Lumen only opens pages on the domains in this list",
    ),
  );
  ctx.onLeave?.();
});

test("foco na janela reverifica Chrome, Edge e Firefox e remove o listener em ctx.onLeave", async () => {
  setLanguage("en");
  const focusHandlers = [];
  const origAdd = window.addEventListener;
  const origRemove = window.removeEventListener;
  window.addEventListener = (type, fn) => {
    if (type === "focus") focusHandlers.push(fn);
  };
  window.removeEventListener = (type, fn) => {
    if (type === "focus") {
      const idx = focusHandlers.indexOf(fn);
      if (idx >= 0) focusHandlers.splice(idx, 1);
    }
  };
  const fireFocus = () => {
    for (const fn of [...focusHandlers]) fn({ type: "focus" });
  };

  try {
    let cfg = {
      ligado: true,
      dominios: ["github.com"],
      todosSites: false,
      navegador: "chrome",
    };
    let depuracao = false;
    let ffEstado = "sem_permissao";
    const chamadas = [];
    internals.invoke = async (cmd, args) => {
      chamadas.push([cmd, args]);
      if (cmd.startsWith("plugin:")) return undefined;
      if (cmd === "web_config") return cfg;
      if (cmd === "web_diagnostico")
        return { estado: "ausente", versao: null, aberto: false };
      if (cmd === "web_navegador")
        return {
          escolhido: cfg.navegador,
          instalados: ["chrome", "edge", "firefox"],
          depuracao,
        };
      if (cmd === "web_navegador_definir") {
        cfg = { ...cfg, navegador: args.navegador };
        return {
          escolhido: cfg.navegador,
          instalados: ["chrome", "edge", "firefox"],
          depuracao,
        };
      }
      if (cmd === "web_firefox_estado") return ffEstado;
      return undefined;
    };

    const page = root();
    document.body.append(page);
    const ctx = makeCtxFor(root)();
    await navegacaoWebPage(page, ctx);
    await flush();

    // Chrome: foco reverifica web_navegador e atualiza texto de depuração.
    assert.ok(page.textContent.includes("Debugging is off: turn it on once"));
    const navCallsBefore = chamadas.filter(
      ([c]) => c === "web_navegador",
    ).length;
    depuracao = true;
    fireFocus();
    await flush();
    assert.equal(
      chamadas.filter(([c]) => c === "web_navegador").length,
      navCallsBefore + 1,
    );
    assert.ok(page.textContent.includes("Debugging is on"));

    // Edge: foco também reverifica web_navegador.
    const seletorNav = () => page.querySelectorAll("select")[1];
    depuracao = false;
    seletorNav().value = "edge";
    seletorNav().fire("change");
    await flush();
    const edgeCallsBefore = chamadas.filter(
      ([c]) => c === "web_navegador",
    ).length;
    depuracao = true;
    fireFocus();
    await flush();
    assert.equal(
      chamadas.filter(([c]) => c === "web_navegador").length,
      edgeCallsBefore + 1,
    );
    assert.ok(page.textContent.includes("Debugging is on"));

    // Firefox: foco reverifica web_firefox_estado sem esperar timer.
    seletorNav().value = "firefox";
    seletorNav().fire("change");
    await flush();
    assert.ok(page.textContent.includes("Permission needed"));
    const ffCallsBefore = chamadas.filter(
      ([c]) => c === "web_firefox_estado",
    ).length;
    ffEstado = "conectado";
    fireFocus();
    await flush();
    assert.equal(
      chamadas.filter(([c]) => c === "web_firefox_estado").length,
      ffCallsBefore + 1,
    );
    assert.ok(page.textContent.includes("Connected"));

    // ctx.onLeave remove o listener de foco.
    assert.equal(focusHandlers.length, 1);
    ctx.onLeave?.();
    assert.equal(focusHandlers.length, 0);
  } finally {
    window.addEventListener = origAdd;
    window.removeEventListener = origRemove;
  }
});

test("regras puras de linhas da seção Radar em Navegação web", () => {
  assert.deepEqual(
    parseRadarLines("  exemplo.test \n\n outro.test\r\n exemplo.test \n  "),
    ["exemplo.test", "outro.test"],
  );
  assert.equal(
    formatRadarLines(["exemplo.test", "outro.test"]),
    "exemplo.test\noutro.test",
  );
  assert.deepEqual(radarConfigDe(null), { bloqueios: [], ignorar: [] });
  assert.deepEqual(
    radarConfigDe({ bloqueios: ["exemplo.test", 123], ignorar: ["Rodapé"] }),
    { bloqueios: ["exemplo.test"], ignorar: ["Rodapé"] },
  );
});

test("Navegação web: seção Radar carrega web_radar_config, tem rótulos e salva via web_radar_config_salvar", async () => {
  setLanguage("pt-BR");
  resetCalls();
  let radarCfg = {
    bloqueios: ["bloqueado.exemplo.test"],
    ignorar: ["Atualizado em"],
  };
  let falharSalvar = false;
  const chamadas = [];
  internals.invoke = async (cmd, args) => {
    chamadas.push([cmd, args]);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "web_config") {
      return {
        ligado: true,
        dominios: [],
        todosSites: false,
        navegador: "janela_propria",
        atalhoWeb: [],
        modoWeb: "segurar",
      };
    }
    if (cmd === "web_diagnostico")
      return { estado: "ausente", versao: null, aberto: false };
    if (cmd === "web_radar_config") return radarCfg;
    if (cmd === "web_radar_config_salvar") {
      if (falharSalvar) throw "Erro ao salvar radar.";
      radarCfg = {
        bloqueios: [...args.bloqueios],
        ignorar: [...args.ignorar],
      };
      return radarCfg;
    }
    return undefined;
  };

  const page = root();
  document.body.append(page);
  const ctx = makeCtxFor(root)();
  await navegacaoWebPage(page, ctx);
  await flush();

  assert.ok(page.textContent.includes("Radar"));
  const bloqueiosEl = page.querySelector(
    '[data-focus-key="navegacaoweb-radar-bloqueios"]',
  );
  const ignorarEl = page.querySelector(
    '[data-focus-key="navegacaoweb-radar-ignorar"]',
  );
  assert.ok(bloqueiosEl && ignorarEl);
  assert.equal(bloqueiosEl.value, "bloqueado.exemplo.test");
  assert.equal(ignorarEl.value, "Atualizado em");

  // Confere <label for> em ambos os campos.
  const labels = page.querySelectorAll("label");
  const labelBloq = labels.find(
    (l) => l.getAttribute("for") === bloqueiosEl.id,
  );
  const labelIgn = labels.find((l) => l.getAttribute("for") === ignorarEl.id);
  assert.equal(labelBloq?.textContent, "Sites que o Lumen nunca abre");
  assert.equal(labelIgn?.textContent, "Trechos ignorados na comparação");

  bloqueiosEl.value = "a.exemplo.test\nb.exemplo.test\n\na.exemplo.test";
  bloqueiosEl.fire("input");
  ignorarEl.value = "Copyright\nMenu";
  ignorarEl.fire("input");

  page
    .querySelector('[data-focus-key="navegacaoweb-radar-save"]')
    .fire("click");
  await flush();

  const saveCall = chamadas
    .filter(([c]) => c === "web_radar_config_salvar")
    .at(-1);
  assert.deepEqual(saveCall, [
    "web_radar_config_salvar",
    {
      bloqueios: ["a.exemplo.test", "b.exemplo.test"],
      ignorar: ["Copyright", "Menu"],
    },
  ]);
  assert.ok(page.textContent.includes("Configuração do radar salva."));

  // Falha preserva o texto digitado e mostra erro.
  falharSalvar = true;
  const bloqueiosDepois = page.querySelector(
    '[data-focus-key="navegacaoweb-radar-bloqueios"]',
  );
  bloqueiosDepois.value = "rascunho.exemplo.test";
  bloqueiosDepois.fire("input");
  page
    .querySelector('[data-focus-key="navegacaoweb-radar-save"]')
    .fire("click");
  await flush();

  assert.ok(page.textContent.includes("Erro ao salvar radar."));
  assert.equal(
    page.querySelector('[data-focus-key="navegacaoweb-radar-bloqueios"]').value,
    "rascunho.exemplo.test",
  );
  ctx.onLeave?.();
});

test("Navegação web: leitura inicial tardia de web_radar_config não sobrescreve o que foi editado e salvo", async () => {
  setLanguage("pt-BR");
  resetCalls();
  let resolveRadarInicial;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "web_config") {
      return {
        ligado: true,
        dominios: [],
        todosSites: false,
        navegador: "janela_propria",
        atalhoWeb: [],
        modoWeb: "segurar",
      };
    }
    if (cmd === "web_diagnostico") {
      return { estado: "ausente", versao: null, aberto: false };
    }
    if (cmd === "web_radar_config") {
      return await new Promise((resolve) => {
        resolveRadarInicial = () =>
          resolve({
            bloqueios: ["antigo.exemplo.test"],
            ignorar: ["Trecho antigo"],
          });
      });
    }
    if (cmd === "web_radar_config_salvar") {
      return {
        bloqueios: [...args.bloqueios],
        ignorar: [...args.ignorar],
      };
    }
    return undefined;
  };

  const page = root();
  document.body.append(page);
  const ctx = makeCtxFor(root)();
  await navegacaoWebPage(page, ctx);
  await flush();

  const bloqueiosEl = page.querySelector(
    '[data-focus-key="navegacaoweb-radar-bloqueios"]',
  );
  const ignorarEl = page.querySelector(
    '[data-focus-key="navegacaoweb-radar-ignorar"]',
  );
  bloqueiosEl.value = "salvo.exemplo.test";
  bloqueiosEl.fire("input");
  ignorarEl.value = "Rodapé";
  ignorarEl.fire("input");

  page
    .querySelector('[data-focus-key="navegacaoweb-radar-save"]')
    .fire("click");
  await flush();

  assert.ok(page.textContent.includes("Configuração do radar salva."));

  resolveRadarInicial();
  await flush();

  assert.equal(
    page.querySelector('[data-focus-key="navegacaoweb-radar-bloqueios"]').value,
    "salvo.exemplo.test",
  );
  assert.equal(
    page.querySelector('[data-focus-key="navegacaoweb-radar-ignorar"]').value,
    "Rodapé",
  );
  assert.ok(page.textContent.includes("Configuração do radar salva."));
  ctx.onLeave?.();
});

test("radar: Salvar mantém foco durante web_radar_config_salvar e após redesenho sem native disabled, ignorando clique duplo", async () => {
  const chamadas = [];
  let resolveSalvar;
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    chamadas.push([cmd, args]);
    if (cmd === "web_config") {
      return {
        ligado: true,
        dominios: [],
        todosSites: false,
        navegador: "janela_propria",
        atalhoWeb: [],
        modoWeb: "segurar",
      };
    }
    if (cmd === "web_diagnostico") {
      return { estado: "ausente", versao: null, aberto: false };
    }
    if (cmd === "web_radar_config") {
      return { bloqueios: [], ignorar: [] };
    }
    if (cmd === "web_radar_config_salvar") {
      return await new Promise((resolve) => {
        resolveSalvar = () =>
          resolve({
            bloqueios: [...args.bloqueios],
            ignorar: [...args.ignorar],
          });
      });
    }
    return undefined;
  };

  const page = root();
  document.body.append(page);
  const ctx = makeCtxFor(root)();
  await navegacaoWebPage(page, ctx);
  await flush();

  const saveBtn = () =>
    page.querySelector('[data-focus-key="navegacaoweb-radar-save"]');
  saveBtn().focus();
  saveBtn().fire("click");
  await flush();

  assert.equal(Boolean(saveBtn().disabled), false);
  assert.equal(saveBtn().hasAttribute("disabled"), false);
  assert.equal(saveBtn().getAttribute("aria-busy"), "true");
  assert.equal(saveBtn().getAttribute("aria-disabled"), "true");
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "navegacaoweb-radar-save",
    "foco permanece no botão Salvar durante gravação",
  );

  // Clique duplicado enquanto ocupado é ignorado.
  saveBtn().fire("click");
  assert.equal(
    chamadas.filter((c) => c[0] === "web_radar_config_salvar").length,
    1,
  );

  resolveSalvar();
  await flush();

  assert.equal(Boolean(saveBtn().disabled), false);
  assert.equal(saveBtn().hasAttribute("disabled"), false);
  assert.equal(saveBtn().getAttribute("aria-busy"), null);
  assert.equal(saveBtn().getAttribute("aria-disabled"), null);
  assert.equal(
    document.activeElement?.getAttribute("data-focus-key"),
    "navegacaoweb-radar-save",
    "foco permanece no botão Salvar após conclusão",
  );
  assert.ok(page.textContent.includes("Configuração do radar salva."));
  ctx.onLeave?.();
});
