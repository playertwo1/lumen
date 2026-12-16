// AP03: o cartão "Observação de janela" da página Controle do PC. O botão liga (só com a lista) ou
// encerra, a situação aparece, e a mudança que o Rust avisa redesenha o cartão.

import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, resetCalls, sent } from "./tauri.mjs";

installFakeDom();
window.__TAURI_INTERNALS__ = internals;

const { observacaoCard, textoEstadoObservacao } = await import(
  "../src/hub/observacao.ts"
);
const { setLanguage } = await import("../src/i18n/i18n.ts");

setLanguage("pt-BR");

const AGORA = new Date(2026, 11, 16, 9, 30).getTime();

/** Responde aos comandos da observação; os outros seguem para o mock padrão. */
function responder(respostas) {
  const padrao = internals.invoke;
  internals.invoke = async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd in respostas) {
      const r = respostas[cmd];
      if (r instanceof Error) throw r.message;
      return typeof r === "function" ? r() : r;
    }
    return padrao(cmd, args);
  };
  return () => {
    internals.invoke = padrao;
  };
}

function ctxFalso() {
  return { onLeave: undefined };
}

const botoes = (el) => [...el.querySelectorAll("button")];
const botaoComTexto = (el, texto) =>
  botoes(el).find((b) => b.textContent.trim() === texto);
const estado = (el) => el.querySelector("[data-situacao]").textContent;

test("textoEstadoObservacao: cada situação tem a sua frase", () => {
  assert.equal(
    textoEstadoObservacao(null),
    "Não foi possível ver o estado da observação.",
  );
  assert.equal(
    textoEstadoObservacao({ situacao: "encerrada", desdeMs: AGORA }),
    "Não está observando.",
  );
  assert.equal(
    textoEstadoObservacao({ situacao: "observando", desdeMs: AGORA }),
    "Observando desde 09:30",
  );
  assert.equal(
    textoEstadoObservacao({ situacao: "pausada", desdeMs: AGORA }),
    "Observação pausada desde 09:30",
  );
});

test("desligada: mostra 'Observar esta sessão' e o clique manda ligar", async () => {
  resetCalls();
  const restaurar = responder({
    proativo_observacao: { situacao: "encerrada", desdeMs: AGORA },
    proativo_observacao_ligar: { situacao: "observando", desdeMs: AGORA },
  });
  try {
    const el = await observacaoCard(ctxFalso());
    assert.equal(estado(el), "Não está observando.");
    const ligar = botaoComTexto(el, "Observar esta sessão");
    assert.ok(ligar, "falta o botão de ligar");
    assert.equal(sent("proativo_observacao_ligar").length, 0);

    ligar.fire("click", {});
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(sent("proativo_observacao_ligar").length, 1);
    assert.equal(estado(el), "Observando desde 09:30");
    assert.ok(
      botaoComTexto(el, "Encerrar"),
      "depois de ligar, o botão é Encerrar",
    );
  } finally {
    restaurar();
  }
});

test("observando: o botão Encerrar manda encerrar e volta a 'Observar'", async () => {
  resetCalls();
  let encerrada = false;
  const restaurar = responder({
    proativo_observacao: { situacao: "observando", desdeMs: AGORA },
    proativo_observacao_encerrar: () => {
      encerrada = true;
      return { situacao: "encerrada", desdeMs: AGORA };
    },
  });
  try {
    const el = await observacaoCard(ctxFalso());
    assert.equal(botaoComTexto(el, "Observar esta sessão"), undefined);
    botaoComTexto(el, "Encerrar").fire("click", {});
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(sent("proativo_observacao_encerrar").length, 1);
    assert.equal(encerrada, true);
    assert.ok(botaoComTexto(el, "Observar esta sessão"));
  } finally {
    restaurar();
  }
});

test("pausada mostra a situação de pausa e ainda deixa encerrar", async () => {
  const restaurar = responder({
    proativo_observacao: { situacao: "pausada", desdeMs: AGORA },
  });
  try {
    const el = await observacaoCard(ctxFalso());
    assert.equal(estado(el), "Observação pausada desde 09:30");
    assert.ok(botaoComTexto(el, "Encerrar"));
    assert.equal(botaoComTexto(el, "Observar esta sessão"), undefined);
  } finally {
    restaurar();
  }
});

test("ligar recusado pelo Rust mostra o motivo e não muda a situação", async () => {
  const restaurar = responder({
    proativo_observacao: { situacao: "encerrada", desdeMs: AGORA },
    proativo_observacao_ligar: new Error(
      "Nenhum aplicativo na lista de Controle do PC. Autorize um app ali antes de observar.",
    ),
  });
  try {
    const el = await observacaoCard(ctxFalso());
    botaoComTexto(el, "Observar esta sessão").fire("click", {});
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(estado(el), "Não está observando.");
    const aviso = el.querySelector(".ac-error");
    assert.ok(aviso, "o motivo precisa aparecer");
    assert.ok(aviso.textContent.includes("Controle do PC"), aviso.textContent);
  } finally {
    restaurar();
  }
});

test("sem Tauri (estado indisponível) o cartão diz que não viu o estado", async () => {
  const restaurar = responder({ proativo_observacao: new Error("x") });
  try {
    const el = await observacaoCard(ctxFalso());
    assert.equal(estado(el), "Não foi possível ver o estado da observação.");
    assert.equal(botoes(el).length, 0, "sem estado não há botão");
  } finally {
    restaurar();
  }
});

test("o Rust avisar uma mudança redesenha o cartão sem nova leitura", async () => {
  const restaurar = responder({
    proativo_observacao: { situacao: "observando", desdeMs: AGORA },
  });
  try {
    const el = await observacaoCard(ctxFalso());
    emit("proativo-observacao-changed", {
      situacao: "pausada",
      desdeMs: AGORA,
    });
    assert.equal(estado(el), "Observação pausada desde 09:30");
  } finally {
    restaurar();
  }
});

test("o cartão não mostra nada além da situação e do instante", async () => {
  const restaurar = responder({
    proativo_observacao: { situacao: "observando", desdeMs: AGORA },
  });
  try {
    const el = await observacaoCard(ctxFalso());
    assert.equal(el.textContent.includes("Caixa de entrada"), false);
    assert.equal(el.querySelectorAll("input").length, 0);
  } finally {
    restaurar();
  }
});
