// Esc no painel grande, fase de bolha: os controles de dentro (campos, botões, menus de
// mover) que não tratam a tecla deixam ela seguir até o painel, que fecha o que resta.
// Um campo do topo (busca) continua fechando o painel, como na main.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
const windowKeydown = [];
window.addEventListener = (type, fn, opts) => {
  if (type === "keydown") {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    windowKeydown.push({ fn, capture });
  }
};
window.removeEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { buildPainel } = await import("../src/painel/painel.ts");
const { fecharEditorOrbit } = await import("../src/painel/aba-quadro.ts");
const { State } = await import("../src/core/state.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");

const originalInvoke = internals.invoke;
const mounted = [];

function orbitCard(id, title) {
  return {
    id,
    kind: "orbit",
    column: "precisa",
    title,
    group: false,
    summary: null,
    summaryParts: [],
    sources: [],
    draft: null,
    draftExpiresAt: null,
    receipt: null,
    lastTs: 0,
    status: "ready",
    moveToken: "",
    mail: null,
  };
}

function orbitMeta(id, title) {
  return {
    id,
    orbitId: Number(id.replace(/\D/g, "")) || 1,
    column: "precisa",
    title,
    clientId: null,
    clientName: "Cliente Sintetico",
    dueOn: null,
    dueTime: null,
    priority: null,
    overdue: false,
    daysOverdue: 0,
    done: false,
    canComplete: true,
    moveToken: `tok-${id}`,
  };
}

function setup(t, extras = []) {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "painel_board")
      return {
        available: true,
        brain: "ok",
        cards: [orbitCard("orbit-10", "Revisar minuta sintética"), ...extras],
      };
    if (cmd === "painel_orbit_cards")
      return [orbitMeta("orbit-10", "Revisar minuta sintética")];
    if (cmd === "painel_mail_state") return "ok";
    return undefined;
  };
  t.after(() => {
    fecharEditorOrbit();
    for (const p of mounted.splice(0)) p.setShown(false);
    internals.invoke = originalInvoke;
    State.mode = "hidden";
    setLanguage("en");
  });
}

function mount(onClose) {
  windowKeydown.length = 0;
  const painel = buildPainel({
    closePainel: onClose,
    decide() {},
    showCardFor() {},
  });
  mounted.push(painel);
  return painel;
}

/** Um Esc disparado no alvo: true se nenhum controle parou a propagação nem tratou a tecla. */
function escChegaAoPainel(alvo) {
  let parou = false;
  let tratou = false;
  alvo.fire("keydown", {
    key: "Escape",
    stopPropagation() {
      parou = true;
    },
    preventDefault() {
      tratou = true;
    },
  });
  return !parou && !tratou;
}

/** O ouvinte de bolha do painel na janela (o de captura trata só Ctrl+N/Ctrl+F). */
function ouvinteDeBolha() {
  const entry = windowKeydown.find((e) => !e.capture);
  assert.ok(entry, "o painel registra um ouvinte de Esc em bolha");
  return entry.fn;
}

test.skip("Esc nos controles do cartão Orbit (data, hora, salvar, alarme, prazo, concluir) chega ao painel", async (t) => {
  setLanguage("pt-BR");
  setup(t);
  let fechou = 0;
  const painel = mount(() => fechou++);
  painel.setShown(true);
  await flush();
  painel.select("quadro");
  await flush();
  await flush();

  const page = painel.el;
  const card = page
    .find(".pn-q-card")
    .find((el) => el.getAttribute("data-card-id") === "orbit-10");
  const abrir = card.find(".pn-q-edit")[0];
  abrir.focus();
  abrir.fire("click");
  await flush();

  // O cartão é redesenhado ao abrir o editor: consulta de novo.
  const aberto = page
    .find(".pn-q-card")
    .find((el) => el.getAttribute("data-card-id") === "orbit-10");
  const form = aberto.find(".pn-q-orbit-edit")[0];
  assert.ok(form, "o editor de prazo abriu");
  const [data, hora] = form.find("input");
  const salvar = form
    .find("button")
    .find((b) => b.textContent === "Salvar prazo");
  const alarme = form
    .find("button")
    .find((b) => b.textContent === "Criar alarme");
  const concluir = aberto
    .find(".pn-q-done")
    .find((b) => b.textContent === "Concluir");
  assert.ok(
    data && hora && salvar && alarme && concluir,
    "controles encontrados",
  );

  const alvos = {
    "campo Data": data,
    "campo Hora": hora,
    "Salvar prazo": salvar,
    "Criar alarme": alarme,
    Concluir: concluir,
    "Prazo e alarme": aberto.find(".pn-q-edit")[0],
  };
  for (const [nome, el] of Object.entries(alvos)) {
    assert.ok(
      escChegaAoPainel(el),
      `Esc no ${nome} tem de chegar ao painel (a main fecha por ele)`,
    );
  }
  assert.equal(fechou, 0, "os disparos de teste não fecham o painel sozinhos");
  painel.setShown(false);
});

test("Esc no campo de busca do topo: o campo não engole e o painel fecha, como na main", async (t) => {
  setLanguage("pt-BR");
  // A busca só aparece com ao menos uma conversa no quadro.
  setup(t, [
    { ...orbitCard("conv-1", "Conversa sintética"), kind: "conversa" },
  ]);
  let fechou = 0;
  const painel = mount(() => fechou++);
  painel.setShown(true);
  await flush();
  painel.select("whatsapp");
  await flush();
  await flush();

  const busca = painel.el.find(".pn-search")[0];
  assert.ok(busca, "a busca do topo está no painel");
  assert.ok(escChegaAoPainel(busca), "a busca não para o Esc");

  ouvinteDeBolha()({
    key: "Escape",
    target: busca,
    defaultPrevented: false,
    stopImmediatePropagation() {},
    preventDefault() {
      this.defaultPrevented = true;
    },
  });
  assert.equal(fechou, 1, "Esc na busca fecha o painel");
  painel.setShown(false);
});
