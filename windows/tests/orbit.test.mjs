// Orbit no quadro (J5): a projeção pura e a área do Orbit na página do Hub, com dados sintéticos. A
// leitura, a escrita pelo MCP, a versão do item e o conflito estão testados no Rust
// (src-tauri/src/orbit/); aqui se confere só o que a tela mostra e o que ela manda de volta: nunca
// uma versão, só o cartão e o token de uso único.

import { test } from "node:test";
import assert from "node:assert/strict";
import { flush, makeCtxFor } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals } from "./tauri.mjs";

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const orbit = await import("../src/core/orbit.ts");
const { kanbanPage } = await import("../src/hub/pages/kanban.ts");
const { setLanguage, lookup } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;

const oc = (over = {}) => ({
  id: "orbit-1",
  orbitId: 1,
  column: "afazer",
  title: "Enviar proposta",
  clientId: "cli-1",
  clientName: "Cliente Sintetico",
  dueOn: "2026-12-08",
  dueTime: "14:00",
  priority: null,
  overdue: false,
  daysOverdue: 0,
  done: false,
  canComplete: true,
  moveToken: "tok-o1",
  ...over,
});

const obd = (over = {}) => ({
  state: "ok",
  cards: [oc()],
  createToken: "form-1",
  root: "C:\\orbit-falso",
  ...over,
});
const kb = (cards = []) => ({
  available: true,
  brain: "ok",
  mailPersonal: false,
  cards,
});
const makeCtx = makeCtxFor(root);

test("a projeção: estados, prazo, atraso, conflito e quem pode concluir", () => {
  setLanguage("pt-BR");
  try {
    assert.equal(orbit.orbitNote(obd()), null);
    assert.match(
      orbit.orbitNote(obd({ state: "notConfigured" })),
      /^Orbit não conectado\. Escolha a pasta do Orbit/,
    );
    assert.match(
      orbit.orbitNote(obd({ state: "offline" })),
      /^Orbit não conectado: não foi possível abri-lo/,
    );
    assert.equal(orbit.connected(obd()), true);
    assert.equal(orbit.connected(obd({ state: "offline" })), false);
    assert.equal(orbit.connected(null), false);
    assert.equal(orbit.dueLabel(oc()), "Prazo 08/12 14:00");
    assert.equal(orbit.dueLabel(oc({ dueTime: null })), "Prazo 08/12");
    assert.equal(orbit.dueLabel(oc({ dueOn: null })), "");
    assert.equal(orbit.overdueLabel(oc({ overdue: true })), "Atrasada");
    assert.equal(orbit.overdueLabel(oc({ overdue: true, done: true })), "");
    assert.equal(
      orbit.conflictNote(oc({ title: "Proposta revisada" })),
      "Este item mudou no Orbit. Nada foi gravado. Agora está: Proposta revisada, prazo 08/12",
    );
    assert.match(orbit.conflictNote(oc({ done: true })), /já concluída/);
    assert.match(
      orbit.conflictNote(null),
      /não está mais no quadro\. Nada foi gravado/,
    );
    assert.deepEqual(
      orbit
        .inColumn([oc(), oc({ id: "b", column: "feito" })], "feito")
        .map((c) => c.id),
      ["b"],
    );
    assert.equal(orbit.canComplete(oc()), true);
    assert.equal(
      orbit.canComplete(oc({ canComplete: false })),
      false,
      "sem versão não se conclui",
    );
    assert.equal(orbit.canComplete(oc({ done: true })), false);
    assert.equal(orbit.canComplete(oc({ moveToken: "" })), false);
    const ok = { clientId: "c", action: "x", dueOn: "", dueTime: "" };
    assert.equal(orbit.canCreate(ok), true);
    assert.equal(orbit.canCreate({ ...ok, clientId: "" }), false);
    assert.equal(orbit.canCreate({ ...ok, action: "   " }), false);
    assert.equal(
      orbit.canCreate({ ...ok, dueTime: "10:00" }),
      false,
      "hora exige data",
    );
    assert.equal(
      orbit.canCreate({ ...ok, dueOn: "2026-12-08", dueTime: "10:00" }),
      true,
    );
  } finally {
    setLanguage("en");
  }
});

test("abrir a página só lê: os cartões do Orbit aparecem marcados e nenhum comando de escrita ou de envio é chamado", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const sent = [];
  internals.invoke = async (cmd, args) => {
    sent.push(cmd);
    if (cmd === "kanban_board") return kb();
    if (cmd === "orbit_board")
      return obd({
        cards: [
          oc(),
          oc({
            id: "orbit-2",
            orbitId: 2,
            column: "precisa",
            title: "Ligar",
            overdue: true,
          }),
          oc({
            id: "orbit-3",
            orbitId: 3,
            column: "feito",
            title: "Feita",
            done: true,
            canComplete: false,
            moveToken: "",
          }),
        ],
      });
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const text = page.textContent;
  assert.match(text, /Enviar proposta/);
  assert.match(text, /Cliente Sintetico/);
  assert.match(text, /Prazo 08\/12 14:00/);
  assert.match(text, /Atrasada/);
  assert.equal(
    page.find("button").filter((b) => b.textContent === "Concluir no Orbit")
      .length,
    2,
    "só as abertas têm Concluir",
  );
  assert.equal(
    page.find("button").filter((b) => b.textContent === "Responder cliente PJ")
      .length,
    3,
  );
  assert.ok(
    page.find("span").some((s) => s.textContent === "Orbit"),
    "o cartão leva a marca Orbit",
  );
  assert.ok(
    !sent.some((c) => /complete|create|open|send|approve|set_root/.test(c)),
    `só leitura ao abrir: ${sent.join(",")}`,
  );
  assert.ok(sent.includes("orbit_board"));
});

test("Orbit fora do ar ou sem pasta: o quadro segue e diz 'Orbit não conectado'", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  for (const state of ["offline", "notConfigured"]) {
    internals.invoke = async (cmd) => {
      if (cmd === "kanban_board")
        return kb([
          {
            id: "0123456789abcdef",
            kind: "conversa",
            column: "precisa",
            title: "Ana Sintetica",
            group: false,
            summary: "Quer o contrato.",
            summaryParts: [{ kind: "text", text: "Quer o contrato." }],
            sources: [],
            draft: null,
            draftExpiresAt: null,
            receipt: null,
            lastTs: 1_700_000_000_000,
            status: "pending",
            moveToken: "t",
          },
        ]);
      if (cmd === "orbit_board")
        return obd({ state, cards: [], createToken: "", root: "" });
      return undefined;
    };
    const page = root();
    await kanbanPage(page, makeCtx());
    assert.match(page.textContent, /Orbit não conectado/);
    assert.match(
      page.textContent,
      /Ana Sintetica/,
      "as conversas seguem no quadro",
    );
    assert.equal(
      page.find("button").filter((b) => b.textContent === "Concluir no Orbit")
        .length,
      0,
    );
    assert.equal(
      page.find("button").filter((b) => b.textContent === "Criar no Orbit")
        .length,
      0,
      "sem Orbit não há formulário",
    );
  }
});

test("Concluir manda só o cartão e o token (nunca uma versão) e um conflito mostra o estado atual sem gravar", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const asked = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board") return kb();
    if (cmd === "orbit_board") return obd();
    if (cmd === "orbit_complete") {
      asked.push(args);
      return {
        board: obd({
          cards: [
            oc({ title: "Enviar proposta revisada", moveToken: "tok-o2" }),
          ],
        }),
        conflict: true,
        current: oc({ title: "Enviar proposta revisada", moveToken: "tok-o2" }),
        duplicates: 0,
      };
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const complete = page
    .find("button")
    .find((b) => b.textContent === "Concluir no Orbit");
  complete.fire("click");
  complete.fire("click");
  await flush();
  assert.deepEqual(
    asked,
    [{ id: "orbit-1", token: "tok-o1" }],
    "um pedido só, sem versão",
  );
  assert.match(
    page.textContent,
    /Este item mudou no Orbit\. Nada foi gravado\. Agora está: Enviar proposta revisada, prazo 08\/12/,
  );
  assert.match(page.textContent, /Enviar proposta revisada/);
});

test("um Concluir que deu certo mostra a frase e um erro do Rust aparece e relê o quadro", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  let boards = 0;
  let mode = "ok";
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") return kb();
    if (cmd === "orbit_board") {
      boards += 1;
      return obd({ cards: [oc({ moveToken: `tok-${boards}` })] });
    }
    if (cmd === "orbit_complete") {
      if (mode === "fail") throw "Você não permitiu essa ação.";
      return {
        board: obd({
          cards: [
            oc({
              column: "feito",
              done: true,
              canComplete: false,
              moveToken: "",
            }),
          ],
        }),
        conflict: false,
        current: null,
        duplicates: 0,
      };
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  mode = "fail";
  page
    .find("button")
    .find((b) => b.textContent === "Concluir no Orbit")
    .fire("click");
  await flush();
  assert.match(
    page.textContent,
    /Não foi possível concluir: Você não permitiu essa ação\./,
  );
  assert.equal(boards, 2, "releu o quadro para pegar o token novo");
  mode = "ok";
  page
    .find("button")
    .find((b) => b.textContent === "Concluir no Orbit")
    .fire("click");
  await flush();
  assert.match(page.textContent, /Pendência concluída no Orbit\./);
  assert.equal(
    page.find("button").filter((b) => b.textContent === "Concluir no Orbit")
      .length,
    0,
  );
});

test("Responder cliente PJ só abre o Orbit: nenhum comando de envio, nenhum rascunho", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const sent = [];
  internals.invoke = async (cmd) => {
    sent.push(cmd);
    if (cmd === "kanban_board") return kb();
    if (cmd === "orbit_board") return obd();
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  sent.length = 0;
  page
    .find("button")
    .find((b) => b.textContent === "Responder cliente PJ")
    .fire("click");
  await flush();
  assert.deepEqual(sent, ["orbit_open"]);
  assert.match(page.textContent, /Orbit aberto\. Nada foi enviado\./);
});

test("criar uma pendência: o formulário só liga com cliente e texto, e manda o token do formulário", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const created = [];
  internals.invoke = async (cmd, args) => {
    if (cmd === "kanban_board") return kb();
    if (cmd === "orbit_board") return obd({ cards: [] });
    if (cmd === "orbit_clients")
      return [{ id: "cli-9", name: "Cliente Sintetico" }];
    if (cmd === "orbit_create") {
      created.push(args);
      return {
        board: obd({
          cards: [oc({ title: "Mandar o contrato" })],
          createToken: "form-2",
        }),
        conflict: false,
        current: null,
        duplicates: 1,
      };
    }
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  const create = page
    .find("button")
    .find((b) => b.textContent === "Criar no Orbit");
  assert.equal(create.disabled, true);
  page
    .find("input")
    .find((i) => i.getAttribute("placeholder") === "Nome do cliente").value =
    "sintet";
  page
    .find("button")
    .find((b) => b.textContent === "Buscar")
    .fire("click");
  await flush();
  const pick = page
    .find("select")
    .find((s) => s.getAttribute("aria-label") === "Escolha o cliente");
  pick.value = "cli-9";
  pick.fire("change");
  const action = page
    .find("input")
    .find((i) => i.getAttribute("placeholder") === "O que fazer");
  action.value = "  Mandar o contrato ";
  action.fire("input");
  const button = page
    .find("button")
    .find((b) => b.textContent === "Criar no Orbit");
  assert.equal(button.disabled, false);
  button.fire("click");
  await flush();
  assert.deepEqual(created, [
    {
      token: "form-1",
      clientId: "cli-9",
      action: "  Mandar o contrato ",
      dueOn: null,
      dueTime: null,
    },
  ]);
  assert.match(
    page.textContent,
    /Criada\. O Orbit avisou de 1 pendências parecidas\./,
  );
  assert.match(page.textContent, /Mandar o contrato/);
});

test("as frases novas do Orbit estão em português e o texto de cliente entra como texto", async (t) => {
  t.after(() => {
    internals.invoke = originalInvoke;
  });
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  for (const key of [
    "Orbit (work)",
    "Complete in Orbit",
    "Reply to PJ client",
    "Orbit not connected: it could not be opened or did not answer. The rest of the board keeps working.",
  ]) {
    assert.equal(typeof lookup(key), "string", key);
  }
  internals.invoke = async (cmd) => {
    if (cmd === "kanban_board") return kb();
    if (cmd === "orbit_board")
      return obd({
        cards: [
          oc({
            title: "<img src=x onerror=boom()>",
            clientName: "<b>Cliente</b>",
          }),
        ],
      });
    return undefined;
  };
  const page = root();
  await kanbanPage(page, makeCtx());
  assert.ok(page.textContent.includes("<img src=x onerror=boom()>"));
  assert.ok(page.textContent.includes("<b>Cliente</b>"));
  assert.equal(page.find("img").length, 0);
});
