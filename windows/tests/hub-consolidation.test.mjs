import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fakedom.mjs";

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.getElementById ??= () => null;
window.addEventListener ??= () => {};
window.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const internals = {
  invoke: async () => undefined,
  transformCallback: () => 1,
};
globalThis.window.__TAURI_INTERNALS__ = internals;

const { setLanguage } = await import("../src/i18n/i18n.ts");
setLanguage("pt-BR");

const { buildGeneralPage } = await import("../src/settings/page-general.ts");
const { buildAgentsPage } = await import("../src/settings/page-agents.ts");
const { settingsState } = await import("../src/settings/context.ts");

const flush = () => new Promise((r) => setTimeout(r, 20));

function findByAnchor(container, anchorName) {
  const stack = [container];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    if (
      node.getAttribute?.("data-anchor") === anchorName ||
      node.dataset?.anchor === anchorName
    ) {
      return node;
    }
    for (const ch of node.childNodes ?? []) stack.push(ch);
  }
  return null;
}

test("Geral exibe Memória e preferências com regras aprendidas localizadas e confirmação inline ao apagar", async () => {
  const originalInvoke = internals.invoke;
  const calls = [];
  let learnedRules = [
    { id: "rl-chat", kind: "muteChat", name: "Ana Sintetica" },
    { id: "rl-agenda", kind: "muteSuggestionAgenda", name: "" },
  ];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "proativo_memoria") {
      return {
        ativa: true,
        privado: false,
        itens: [
          {
            id: "m1",
            texto: "Prefere respostas curtas pela manhã",
            categoria: "preferencia",
          },
        ],
      };
    }
    if (cmd === "proativo_view") {
      return {
        avisos: [],
        promises: [],
        chats: [],
        rules: learnedRules,
        quietStart: 22,
        quietEnd: 7,
        isQuiet: false,
        defaultWaitHours: 4,
        defaultFollowUpDays: 3,
        heldCount: 0,
        held: [],
      };
    }
    if (cmd === "proativo_apagar_regra") {
      learnedRules = learnedRules.filter((r) => r.id !== args.id);
      return [];
    }
    return undefined;
  };
  const prevRoot = settingsState.root;
  const page = root();
  settingsState.root = page;
  settingsState.pageCleanups = [];
  try {
    const build = await buildGeneralPage(page);
    assert.ok(build);
    page.append(...build());
    await flush();
    await flush();

    assert.match(page.textContent, /Memória e preferências/);
    assert.match(page.textContent, /Regras aprendidas/);
    assert.match(
      page.textContent,
      /Não avisar mais sobre a conversa com Ana Sintetica/,
    );
    assert.match(page.textContent, /Não avisar mais sobre sugestões de agenda/);
    const memSection = findByAnchor(page, "general.memoria");
    assert.ok(memSection, "seção tem âncora general.memoria");

    const deleteButtons = memSection
      .find("button")
      .filter((b) => b.textContent === "Apagar");
    assert.equal(deleteButtons.length, 2);

    // Primeiro clique abre confirmação inline; Escape fecha e devolve foco.
    deleteButtons[0].fire("click");
    await flush();
    assert.equal(
      calls.filter(([c]) => c === "proativo_apagar_regra").length,
      0,
    );
    assert.equal(page.find(".hub-confirm-banner").length, 1);
    document.activeElement.fire("keydown", { key: "Escape" });
    assert.equal(page.find(".hub-confirm-banner").length, 0);
    assert.equal(document.activeElement, deleteButtons[0]);

    // Confirmar exclusão chama proativo_apagar_regra e recarrega a visão.
    deleteButtons[0].fire("click");
    page
      .find(".hub-confirm-banner")[0]
      .find("button")
      .find((b) => b.textContent === "Confirmar exclusão")
      .fire("click");
    await flush();
    assert.deepEqual(calls.slice(-2), [
      ["proativo_apagar_regra", { id: "rl-chat" }],
      ["proativo_view", {}],
    ]);
    assert.doesNotMatch(
      page.textContent,
      /Não avisar mais sobre a conversa com Ana Sintetica/,
    );
  } finally {
    for (const fn of settingsState.pageCleanups) fn();
    settingsState.pageCleanups = [];
    settingsState.root = prevRoot;
    internals.invoke = originalInvoke;
  }
});

test("Agentes monta Contas dos agentes com âncora agents.contas e reserva viva", async () => {
  const originalInvoke = internals.invoke;
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "hooks_status") {
      return {
        installed: false,
        hookPath: "",
        settingsPath: "",
        lastEventAgeSecs: null,
      };
    }
    if (cmd === "agent_hooks_list") return [];
    if (cmd === "mochi_mcp_status") return [];
    if (cmd === "proativo_escolha") {
      return {
        estado: "ok",
        capacidades: ["texto"],
        agentes: [
          {
            agente: "claude",
            fixada: null,
            contas: [
              {
                id: "conta-exemplo-a",
                livre: 55,
                janelas: [
                  { janela: "cinco_horas", livre: 60 },
                  { janela: "semanal", livre: 55 },
                ],
                reservas: [
                  { janela: "cinco_horas", efetiva: 25, fatores: [] },
                  { janela: "semanal", efetiva: 25, fatores: [] },
                ],
                fixada: false,
                custo: null,
                autorizada: true,
                capacidades: ["texto"],
                contextoPessoal: false,
                sumida: false,
              },
            ],
            escolha: {
              conta: "conta-exemplo-a",
              motivo: "Claude conta-exemplo-a escolhida",
            },
            escolhaAutomatica: {
              conta: "conta-exemplo-a",
              motivo: "Claude conta-exemplo-a escolhida",
            },
          },
        ],
      };
    }
    if (cmd === "proativo_reserva") {
      return { base: 25, padrao: 20, maxima: 90, ajusteManual: null };
    }
    return undefined;
  };
  const prevRoot = settingsState.root;
  const page = root();
  settingsState.root = page;
  settingsState.pageCleanups = [];
  try {
    const build = await buildAgentsPage(page);
    assert.ok(build);
    page.append(...build());
    await flush();
    await flush();

    assert.ok(findByAnchor(page, "agents.contas"));
    assert.match(page.textContent, /Contas dos agentes/);
    assert.match(page.textContent, /25%/);
    assert.ok(calls.some(([c]) => c === "proativo_escolha"));
    assert.ok(calls.some(([c]) => c === "proativo_reserva"));
  } finally {
    for (const fn of settingsState.pageCleanups) fn();
    settingsState.pageCleanups = [];
    settingsState.root = prevRoot;
    internals.invoke = originalInvoke;
  }
});
