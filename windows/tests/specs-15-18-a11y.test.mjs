import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

import { validarRascunhoDetalhado } from "../src/core/rotinas-construtor.ts";
import { abaQuadro } from "../src/painel/aba-quadro.ts";
import { fazerPorMim } from "../src/views/fazer-por-mim.ts";

test("Spec 15: validarRascunhoDetalhado returns structured field info for name, steps, time, and step args", () => {
  const ferramentas = [
    {
      id: "echo",
      titulo: "Echo",
      resumo: "Echo",
      risco: "baixo",
      esquema: {
        type: "object",
        required: ["texto"],
        properties: { texto: { type: "string", title: "Texto" } },
      },
    },
  ];
  const base = {
    id: null,
    nome: "",
    quando: "nenhum",
    hora: "09:00",
    dias: [],
    data: "",
    ate: "",
    vigia: "",
    passos: [],
  };
  assert.deepEqual(validarRascunhoDetalhado(base, ferramentas, 5)?.campo, {
    tipo: "nome",
  });
  assert.deepEqual(
    validarRascunhoDetalhado({ ...base, nome: "Minha rotina" }, ferramentas, 5)
      ?.campo,
    { tipo: "passos" },
  );
  assert.deepEqual(
    validarRascunhoDetalhado(
      {
        ...base,
        nome: "Minha rotina",
        quando: "dia",
        hora: "",
        passos: [{ ferramenta: "echo", argumentos: { texto: "ok" } }],
      },
      ferramentas,
      5,
    )?.campo,
    { tipo: "hora" },
  );
  assert.deepEqual(
    validarRascunhoDetalhado(
      {
        ...base,
        nome: "Minha rotina",
        passos: [{ ferramenta: "echo", argumentos: { texto: "" } }],
      },
      ferramentas,
      5,
    )?.campo,
    { tipo: "passo", indice: 0, chave: "texto" },
  );
  assert.equal(
    validarRascunhoDetalhado(
      {
        ...base,
        nome: "Minha rotina",
        passos: [{ ferramenta: "echo", argumentos: { texto: "ok" } }],
      },
      ferramentas,
      5,
    ),
    null,
  );
});

test("Spec 15/16: aba-quadro renders statusBanner on loading and binds editingTaskError to title input", () => {
  const loadingEl = abaQuadro({
    boardState: { status: "loading" },
    tasksState: { status: "ready", data: [] },
    showDone: false,
    busy: false,
    onToggleShowDone: () => {},
  });
  const statusEl = loadingEl.querySelectorAll('[role="status"]');
  assert.ok(statusEl.length >= 1, "loading state should render role=status");

  const editEl = abaQuadro({
    boardState: {
      status: "ready",
      data: {
        cards: [],
        columns: [],
        sources: [],
        brain: { available: false, reason: "" },
      },
    },
    tasksState: {
      status: "ready",
      data: [{ id: "t1", text: "Test task", done: false }],
    },
    showDone: false,
    busy: false,
    editingTaskId: "t1",
    editingTaskError: "Título obrigatório",
    onToggleShowDone: () => {},
  });
  const alertEl = editEl.querySelectorAll('[role="alert"]');
  assert.ok(alertEl.length >= 1, "editingTaskError should render role=alert");
  const invalidInput = editEl.querySelectorAll('[aria-invalid="true"]');
  assert.ok(
    invalidInput.length >= 1,
    "editingTaskError should mark title input aria-invalid=true",
  );
});

test("Spec 15/18: fazerPorMim links invalid domain error via fieldErrorSlot and closes on Escape", async () => {
  globalThis.__TAURI_INTERNALS__ = {
    invoke: async (cmd) => {
      if (cmd === "web_estado") {
        return { ligado: true, dominios: ["example.com"], todosSites: false };
      }
      return null;
    },
    transformCallback: () => 0,
  };
  const fpm = fazerPorMim({
    onChange: () => {},
    enviar: () => {},
    ocupado: () => false,
  });
  fpm.button.fire("click");
  assert.equal(fpm.isOpen, true);
  // Click "Na web" / "On the web"
  const buttons = fpm.panel.find("button");
  const webBtn = buttons[1];
  assert.ok(webBtn);
  webBtn.fire("click");
  await new Promise((r) => setTimeout(r, 15));

  const inputs = fpm.panel.find("input");
  const alvoInput = inputs[0];
  assert.ok(alvoInput);
  alvoInput.value = "not a valid domain!!!";
  alvoInput.fire("input");
  assert.equal(alvoInput.getAttribute("aria-invalid"), "true");
  const alert = fpm.panel.querySelectorAll('[role="alert"]');
  assert.ok(alert.length >= 1, "invalid domain should render role=alert");

  fpm.panel.fire("keydown", { key: "Escape" });
  assert.equal(fpm.isOpen, false);
});
