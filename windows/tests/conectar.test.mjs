// Conectar o Orbit e o Google Agenda só com cliques: a projeção pura, os botões e os estados da
// Agenda e do Quadro, com dados sintéticos (exemplo.test). O Rust (detecção, leitura do JSON) está
// testado em src-tauri; aqui se confere o que a tela mostra e o que ela manda: nunca um caminho
// digitado nem o conteúdo do arquivo do Google.

import assert from "node:assert/strict";
import { test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush, makeCtxFor } from "./helpers.mjs";
import { internals } from "./tauri.mjs";

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const conectar = await import("../src/core/conectar.ts");
const { agendaPage } = await import("../src/hub/pages/agenda.ts");
const { kanbanPage } = await import("../src/hub/pages/kanban.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);

const gs = (over = {}) => ({
  configured: false,
  clientIdPreview: null,
  hasClientSecret: false,
  connected: false,
  email: null,
  displayName: null,
  scopes: [],
  driveFolder: "",
  weeklyBackupEnabled: false,
  lastBackupAt: null,
  lastBackupAtMs: null,
  lastRestoreAt: null,
  lastBackupError: null,
  ...over,
});
const ob = (over = {}) => ({
  state: "notConfigured",
  cards: [],
  createToken: "",
  root: "",
  ...over,
});
const buttons = (page) => page.find("button");
const named = (page, text) => buttons(page).find((b) => b.textContent === text);

function agendaInvoke(
  log,
  {
    google = "not_connected",
    orbit = "not_connected",
    status = gs(),
    detected = null,
    orbitOn = false,
  } = {},
) {
  return async (cmd, args) => {
    log.push([cmd, args]);
    if (cmd === "agenda_view") {
      return {
        fromMs: 0,
        toMs: 1,
        sources: [
          { id: "google", label: "Google Agenda", state: google },
          { id: "orbit", label: "Orbit", state: orbit },
        ],
        events: [],
      };
    }
    if (cmd === "agenda_proposals") return [];
    if (cmd === "google_status") return status;
    if (cmd === "orbit_detect") return detected;
    if (cmd === "orbit_set_root")
      return ob({ state: orbitOn ? "ok" : "offline", root: args.root });
    return undefined;
  };
}

test("a projeção: fase do assistente, rótulos, nome do arquivo e erros em português simples", () => {
  assert.equal(conectar.wizardPhase(null), "criar");
  assert.equal(conectar.wizardPhase(gs()), "criar");
  assert.equal(conectar.wizardPhase(gs({ configured: true })), "entrar");
  assert.equal(
    conectar.wizardPhase(gs({ configured: true, connected: true })),
    "pronto",
  );
  assert.equal(conectar.googleStateLabel(gs()), "Não conectado");
  assert.equal(
    conectar.googleStateLabel(
      gs({ connected: true, email: "ana@exemplo.test" }),
    ),
    "Conectado como ana@exemplo.test",
  );
  assert.equal(
    conectar.fileName("C:\\Users\\ana\\Downloads\\client_secret_1.json"),
    "client_secret_1.json",
  );
  assert.equal(
    conectar.fileName("/home/ana/Downloads/client_secret_1.json"),
    "client_secret_1.json",
  );
  assert.deepEqual(conectar.orbitConnectView(true, "C:\\orbit-pj", null), {
    kind: "connected",
    root: "C:\\orbit-pj",
  });
  assert.deepEqual(conectar.orbitConnectView(false, "", "C:\\orbit-pj"), {
    kind: "found",
    root: "C:\\orbit-pj",
  });
  assert.deepEqual(conectar.orbitConnectView(false, "", null), {
    kind: "missing",
  });
  assert.match(
    conectar.friendlyError("Login Google recusado (access_denied: x)."),
    /Usuários de teste/,
  );
  assert.match(conectar.friendlyError(new Error("")), /Tente de novo/);
  assert.match(conectar.orbitError(" "), /Escolha a pasta/);
  assert.deepEqual(
    conectar.GOOGLE_STEPS.map((s) => s.url),
    [
      "https://console.cloud.google.com/projectcreate",
      "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com",
      "https://console.cloud.google.com/apis/credentials/consent",
      "https://console.cloud.google.com/apis/credentials/oauthclient",
    ],
  );
});

test("Agenda: o chip do Google vira botão e o assistente mostra os passos, que abrem o link certo", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const log = [];
  internals.invoke = agendaInvoke(log);
  const page = root();
  await agendaPage(page, makeCtx());
  await flush();
  assert.ok(named(page, "Conectar Google Agenda"), "o chip é um botão");
  assert.ok(!/Google Agenda: não conectada/.test(page.textContent));
  named(page, "Conectar Google Agenda").fire("click");
  await flush();
  const text = page.textContent;
  assert.match(text, /Não conectado/);
  assert.match(text, /Passo 1\. Criar o acesso no Google \(uma vez só\)/);
  assert.match(text, /não foi verificado/);
  assert.ok(named(page, "Escolher o arquivo baixado (.json)"));
  assert.ok(named(page, "Procurar em Downloads"));
  assert.equal(
    named(page, "Entrar com Google").disabled,
    true,
    "sem o arquivo não se entra",
  );
  named(page, "Abrir criar projeto").fire("click");
  named(page, "Abrir Google Calendar API").fire("click");
  await flush();
  const opened = log.filter(([c]) => c === "open_url").map(([, a]) => a.url);
  assert.deepEqual(opened, [
    "https://console.cloud.google.com/projectcreate",
    "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com",
  ]);
});

test("Assistente: Procurar em Downloads pergunta 'Usar este?' e só importa no clique; nunca manda JSON nem segredo", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const log = [];
  const base = agendaInvoke(log);
  internals.invoke = async (cmd, args) => {
    if (cmd === "google_find_client_download") {
      log.push([cmd, args]);
      return "C:\\Users\\ana\\Downloads\\client_secret_1.json";
    }
    if (cmd === "google_import_client_file") {
      log.push([cmd, args]);
      return gs({ configured: true });
    }
    return base(cmd, args);
  };
  const page = root();
  await agendaPage(page, makeCtx());
  await flush();
  named(page, "Conectar Google Agenda").fire("click");
  await flush();
  named(page, "Procurar em Downloads").fire("click");
  await flush();
  assert.match(
    page.textContent,
    /Achei client_secret_1\.json em Downloads\. Usar este\?/,
  );
  assert.ok(
    !log.some(([c]) => c === "google_import_client_file"),
    "nada é importado antes do clique",
  );
  named(page, "Usar este").fire("click");
  await flush();
  const imports = log.filter(([c]) => c === "google_import_client_file");
  assert.equal(imports.length, 1);
  assert.deepEqual(
    Object.keys(imports[0][1]),
    ["path"],
    "só o caminho, nunca o conteúdo",
  );
  assert.match(page.textContent, /Arquivo guardado/);
  assert.equal(
    named(page, "Entrar com Google").disabled,
    false,
    "com o arquivo, o passo 3 liga",
  );
});

test("Assistente: o seletor de arquivo guarda, entrar conecta e o chip fica verde; erro vem em português simples", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const log = [];
  let connected = false;
  const base = agendaInvoke(log);
  internals.invoke = async (cmd, args) => {
    if (cmd === "agenda_view") {
      return {
        fromMs: 0,
        toMs: 1,
        sources: [
          {
            id: "google",
            label: "Google Agenda",
            state: connected ? "ok" : "not_connected",
          },
        ],
        events: [],
      };
    }
    if (cmd === "google_pick_client_file") return gs({ configured: true });
    if (cmd === "google_sign_in") {
      log.push([cmd, args]);
      if (
        !connected &&
        log.filter(([c]) => c === "google_sign_in").length === 1
      )
        throw "Login Google recusado (access_denied: x).";
      connected = true;
      return gs({
        configured: true,
        connected: true,
        email: "ana@exemplo.test",
      });
    }
    return base(cmd, args);
  };
  const page = root();
  await agendaPage(page, makeCtx());
  await flush();
  named(page, "Conectar Google Agenda").fire("click");
  await flush();
  named(page, "Escolher o arquivo baixado (.json)").fire("click");
  await flush();
  named(page, "Entrar com Google").fire("click");
  await flush();
  assert.match(page.textContent, /Usuários de teste/, "o erro diz o que fazer");
  named(page, "Entrar com Google").fire("click");
  await flush();
  await flush();
  assert.match(page.textContent, /Conectado como ana@exemplo\.test/);
  assert.ok(
    !named(page, "Conectar Google Agenda"),
    "o chip deixa de ser botão",
  );
  assert.ok(
    page.find("span").some((s) => s.textContent === "Google Agenda"),
    "e fica só o nome da fonte",
  );
});

test.skip("Agenda: o chip do Orbit conecta direto quando a pasta é achada", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const log = [];
  internals.invoke = agendaInvoke(log, {
    google: "ok",
    detected: "C:\\orbit-pj",
    orbitOn: true,
  });
  const page = root();
  await agendaPage(page, makeCtx());
  await flush();
  named(page, "Conectar o Orbit").fire("click");
  await flush();
  const set = log.filter(([c]) => c === "orbit_set_root");
  assert.deepEqual(
    set.map(([, a]) => a.root),
    ["C:\\orbit-pj"],
  );
});

test.skip("Agenda: sem pasta achada, o chip do Orbit abre 'Escolher pasta…' e o seletor conecta", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  const log = [];
  const base = agendaInvoke(log, {
    google: "ok",
    detected: null,
    orbitOn: true,
  });
  internals.invoke = async (cmd, args) => {
    if (cmd === "pick_folder") {
      log.push([cmd, args]);
      return "C:\\escolhida\\orbit-pj";
    }
    return base(cmd, args);
  };
  const page = root();
  await agendaPage(page, makeCtx());
  await flush();
  named(page, "Conectar o Orbit").fire("click");
  await flush();
  assert.match(page.textContent, /Não encontrei o Orbit/);
  named(page, "Escolher pasta…").fire("click");
  await flush();
  assert.deepEqual(
    log.filter(([c]) => c === "orbit_set_root").map(([, a]) => a.root),
    ["C:\\escolhida\\orbit-pj"],
  );
});

test.skip("Quadro: achou o Orbit mostra 'Encontrei o Orbit em …' com Conectar; conectado mostra Trocar pasta", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const log = [];
  let on = false;
  internals.invoke = async (cmd, args) => {
    log.push([cmd, args]);
    if (cmd === "kanban_board")
      return { available: true, brain: "ok", mailPersonal: false, cards: [] };
    if (cmd === "orbit_board")
      return ob({
        state: on ? "ok" : "notConfigured",
        root: on ? "C:\\orbit-pj" : "",
      });
    if (cmd === "orbit_detect") return "C:\\orbit-pj";
    if (cmd === "orbit_set_root") {
      on = true;
      return ob({ state: "ok", root: args.root });
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  await flush();
  assert.match(page.textContent, /Encontrei o Orbit em C:\\orbit-pj/);
  assert.match(page.textContent, /Não conectado/);
  assert.ok(
    !log.some(([c]) => c === "orbit_set_root"),
    "achar não conecta sozinho no quadro",
  );
  assert.equal(
    page
      .find("input")
      .filter((i) => i.getAttribute("aria-label") === "Pasta do Orbit").length,
    0,
    "não há campo para digitar caminho",
  );
  named(page, "Conectar").fire("click");
  await flush();
  assert.deepEqual(
    log.filter(([c]) => c === "orbit_set_root").map(([, a]) => a.root),
    ["C:\\orbit-pj"],
  );
  assert.match(page.textContent, /Conectado/);
  assert.ok(named(page, "Trocar pasta"));
});

test.skip("Quadro: a pasta recusada mostra o erro em português e continua não conectado", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board")
      return { available: true, brain: "ok", mailPersonal: false, cards: [] };
    if (cmd === "orbit_board") return ob();
    if (cmd === "orbit_detect") return null;
    if (cmd === "pick_folder") return "C:\\qualquer";
    if (cmd === "orbit_set_root")
      throw "Essa pasta não parece a do Orbit (faltam deno.json e src/mcp.ts).";
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  await flush();
  named(page, "Escolher pasta…").fire("click");
  await flush();
  assert.match(page.textContent, /Essa pasta não parece a do Orbit/);
  assert.match(page.textContent, /Não conectado/);
});
