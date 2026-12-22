// Permissões de aprovação por canal na página "Avisos" do Hub (AP05b.4):
// carrega `proativo_permissoes`, exibe os 4 canais, mantém aprovar desabilitado para Windows e
// chat próprio com explicação clara, alterna permissões válidas por `proativo_permitir_canal` e
// mantém o estado persistido ao recarregar.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush, makeCtxFor } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { avisosPage } = await import("../src/hub/pages/avisos.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");

const makeCtx = makeCtxFor(root);
const originalInvoke = internals.invoke;

const VISTA = {
  avisos: [],
  held: [],
  promises: [],
  chats: [],
  quietStart: 22,
  quietEnd: 7,
  isQuiet: false,
  autoPaused: false,
  defaultHours: 4,
  groupHours: 2,
  brain: "ok",
};

const TABELA_INICIAL = () => [
  { canal: "ilha", aprovar: true, recusar: true, podeAprovar: true },
  { canal: "hub", aprovar: true, recusar: true, podeAprovar: true },
  { canal: "windows", aprovar: false, recusar: true, podeAprovar: false },
  { canal: "chatProprio", aprovar: false, recusar: true, podeAprovar: false },
];

const interruptor = (page, ariaLabel) =>
  page
    .find("button")
    .find(
      (b) =>
        b.getAttribute("role") === "switch" &&
        b.getAttribute("aria-label") === ariaLabel,
    );

beforeEach(resetCalls);
afterEach(() => {
  internals.invoke = originalInvoke;
});

test("exibe os 4 canais, desabilita aprovar em Windows e chat próprio e alterna canais válidos", async () => {
  let tabela = TABELA_INICIAL();
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_view") return VISTA;
    if (cmd === "prepared_actions_list") return [];
    if (cmd === "proativo_silencio_estado") return {};
    if (cmd === "proativo_previa") return { exemplos: [] };
    if (cmd === "proativo_permissoes") return tabela;
    if (cmd === "proativo_permitir_canal") {
      tabela = tabela.map((row) => {
        if (row.canal !== args.canal) return row;
        if (args.acao === "aprovar") {
          return {
            ...row,
            aprovar: args.ativo,
            recusar: row.recusar || args.ativo,
          };
        }
        return {
          ...row,
          recusar: args.ativo,
          aprovar: row.aprovar && args.ativo,
        };
      });
      return tabela;
    }
    return undefined;
  };

  const page = root();
  await avisosPage(page, makeCtx());
  await flush();

  assert.match(page.textContent, /Permissões de aprovação por canal/);
  assert.match(page.textContent, /Só a ilha e o Hub podem aprovar\./);

  const aprovarIlha = interruptor(page, "Aprovar · Ilha");
  const aprovarHub = interruptor(page, "Aprovar · Hub");
  const aprovarWin = interruptor(page, "Aprovar · Notificações do Windows");
  const aprovarChat = interruptor(page, "Aprovar · Chat próprio (WhatsApp)");
  const recusarWin = interruptor(page, "Recusar · Notificações do Windows");

  assert.ok(aprovarIlha && !aprovarIlha.disabled);
  assert.ok(aprovarHub && !aprovarHub.disabled);
  assert.ok(aprovarWin?.disabled, "Windows não pode aprovar");
  assert.equal(aprovarWin.getAttribute("aria-disabled"), "true");
  assert.ok(aprovarChat?.disabled, "Chat próprio não pode aprovar");
  assert.equal(aprovarChat.getAttribute("aria-disabled"), "true");

  // Clicar no interruptor desabilitado não chama o backend.
  aprovarWin.fire("click");
  aprovarChat.fire("click");
  await flush();
  assert.equal(
    calls.filter(([cmd]) => cmd === "proativo_permitir_canal").length,
    0,
  );

  // Desligar aprovar na Ilha chama `proativo_permitir_canal`.
  aprovarIlha.fire("click");
  await flush();
  assert.deepEqual(
    calls.filter(([cmd]) => cmd === "proativo_permitir_canal").at(-1),
    [
      "proativo_permitir_canal",
      { canal: "ilha", acao: "aprovar", ativo: false },
    ],
  );
  assert.equal(
    interruptor(page, "Aprovar · Ilha").getAttribute("aria-checked"),
    "false",
  );

  // Desligar recusar em Windows chama `proativo_permitir_canal`.
  recusarWin.fire("click");
  await flush();
  assert.deepEqual(
    calls.filter(([cmd]) => cmd === "proativo_permitir_canal").at(-1),
    [
      "proativo_permitir_canal",
      { canal: "windows", acao: "recusar", ativo: false },
    ],
  );

  // Recarregar a página mantém o estado persistido devolvido pelo backend.
  const page2 = root();
  await avisosPage(page2, makeCtx());
  await flush();
  assert.equal(
    interruptor(page2, "Aprovar · Ilha").getAttribute("aria-checked"),
    "false",
  );
  assert.equal(
    interruptor(page2, "Recusar · Notificações do Windows").getAttribute(
      "aria-checked",
    ),
    "false",
  );
});

test("falha ao salvar permissão mostra erro e restaura o último estado válido", async () => {
  const tabela = TABELA_INICIAL();
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "proativo_view") return VISTA;
    if (cmd === "prepared_actions_list") return [];
    if (cmd === "proativo_silencio_estado") return {};
    if (cmd === "proativo_previa") return { exemplos: [] };
    if (cmd === "proativo_permissoes") return tabela;
    if (cmd === "proativo_permitir_canal") {
      return Promise.reject("Não foi possível gravar a permissão.");
    }
    return undefined;
  };

  const page = root();
  await avisosPage(page, makeCtx());
  await flush();

  interruptor(page, "Aprovar · Hub").fire("click");
  await flush();

  assert.match(page.textContent, /Não foi possível gravar a permissão\./);
  assert.equal(
    interruptor(page, "Aprovar · Hub").getAttribute("aria-checked"),
    "true",
    "interruptor volta ao último estado válido",
  );
});
