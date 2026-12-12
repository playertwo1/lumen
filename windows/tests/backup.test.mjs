// Backup e restauração das configurações (src/core/backup.ts, src/settings/backup.ts): o texto de cada passo
// e o que a tela manda para o Rust, com as respostas do Rust simuladas.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();
document.addEventListener = () => {};
document.documentElement = { lang: "pt-BR" };

const { NOT_INCLUDED, itemLine, madeLine, previewView, restoredLine } =
  await import("../src/core/backup.ts");
const { backupRows } = await import("../src/settings/backup.ts");
const originalInvoke = internals.invoke;

const item = (state, changed = 0, label = "Configurações gerais") => ({
  name: "settings.json",
  label,
  state,
  changed,
});

test("each file says whether it is new, changes or stays", () => {
  assert.equal(itemLine(item("same")), "Configurações gerais: sem mudança");
  assert.equal(
    itemLine(item("new")),
    "Configurações gerais: ainda não existe aqui, será criado",
  );
  assert.equal(
    itemLine(item("changes", 1)),
    "Configurações gerais: 1 ajuste muda",
  );
  assert.equal(
    itemLine(item("changes", 4)),
    "Configurações gerais: 4 ajustes mudam",
  );
});

test("restoring is offered only when something would change", () => {
  const same = previewView({
    createdAt: "2026-12-08 10:20",
    version: "0.7.59",
    note: null,
    items: [item("same")],
  });
  assert.equal(same.canRestore, false);
  assert.match(same.header, /não há nada a restaurar/);
  const changes = previewView({
    createdAt: "2026-12-08 10:20",
    version: "0.7.59",
    note: "Aviso",
    items: [item("same"), item("changes", 2)],
  });
  assert.equal(changes.canRestore, true);
  assert.match(changes.header, /Isto vai mudar/);
  assert.equal(changes.lines.length, 2);
  assert.equal(changes.note, "Aviso");
});

test("the screen says what is not in the backup, and never asks for a path or JSON", () => {
  const text = NOT_INCLUDED.join(" ");
  assert.match(text, /Senhas e chaves não entram; conecte de novo depois/);
  assert.match(text, /Conversas/);
  assert.match(
    madeLine({
      fileName: "Lumen-backup-20261208.zip",
      labels: ["Configurações gerais", "Pasta do Orbit"],
    }),
    /^Backup salvo em Lumen-backup-20261208\.zip \(Configurações gerais, Pasta do Orbit\)\.$/,
  );
  assert.match(
    restoredLine({
      count: 2,
      savedAs: "antes-de-restaurar-20261208-102030.zip",
    }),
    /^Backup restaurado\. O Lumen vai reiniciar agora\..*antes-de-restaurar/,
  );
  assert.match(
    restoredLine({ count: 1, savedAs: "" }),
    /^Backup restaurado\. O Lumen vai reiniciar agora\.$/,
  );
});

// ── A tela ────────────────────────────────────────────────────────────────────

const click = (page, label) =>
  page
    .find("button")
    .find((b) => b.textContent === label)
    .fire("click");

function mount(answers) {
  const calls = [];
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push(cmd);
    const a = answers[cmd];
    if (typeof a === "function") return a();
    return a ?? null;
  };
  const page = root();
  page.append(...backupRows());
  return { page, calls };
}

test("a tela oferece os dois botões e diz o que não entra, sem campo de caminho ou JSON", () => {
  const { page } = mount({});
  assert.match(page.textContent, /Fazer backup das configurações/);
  assert.match(page.textContent, /Restaurar backup…/);
  assert.match(
    page.textContent,
    /Senhas e chaves não entram; conecte de novo depois/,
  );
  assert.equal(page.find("input").length, 0);
  assert.equal(page.find("textarea").length, 0);
  internals.invoke = originalInvoke;
});

test("fazer backup mostra o arquivo salvo e cancelar o seletor não mostra nada", async () => {
  const answers = {
    backup_criar: { fileName: "b.zip", labels: ["Configurações gerais"] },
  };
  const { page, calls } = mount(answers);
  click(page, "Fazer backup das configurações");
  await flush();
  assert.deepEqual(calls, ["backup_criar"]);
  assert.match(
    page.textContent,
    /Backup salvo em b\.zip \(Configurações gerais\)/,
  );
  answers.backup_criar = null;
  click(page, "Fazer backup das configurações");
  await flush();
  assert.doesNotMatch(page.textContent, /Backup salvo/);
  internals.invoke = originalInvoke;
});

test("restaurar mostra a lista e só grava depois do clique em Restaurar, e então reinicia sozinho", async () => {
  const answers = {
    backup_abrir: {
      createdAt: "2026-12-08 10:20",
      version: "0.7.59",
      note: null,
      items: [item("changes", 3)],
    },
    backup_restaurar: { count: 1, savedAs: "antes.zip" },
  };
  const { page, calls } = mount(answers);
  click(page, "Restaurar backup…");
  await flush();
  assert.match(page.textContent, /Configurações gerais: 3 ajustes mudam/);
  assert.match(page.textContent, /guarda uma cópia datada/);
  assert.deepEqual(calls, ["backup_abrir"], "nada é gravado antes do clique");
  click(page, "Restaurar");
  await flush();
  assert.deepEqual(calls, ["backup_abrir", "backup_restaurar"]);
  assert.match(
    page.textContent,
    /Backup restaurado\. O Lumen vai reiniciar agora\..*antes\.zip/,
  );
  assert.ok(
    !page.textContent.includes("Reiniciar o Lumen"),
    "reinicia sozinho, sem botão",
  );
  internals.invoke = originalInvoke;
});

test("desistir da lista cancela no Rust e esvazia a tela", async () => {
  const { page, calls } = mount({
    backup_abrir: {
      createdAt: "x",
      version: "0.7.59",
      note: null,
      items: [item("new")],
    },
  });
  click(page, "Restaurar backup…");
  await flush();
  click(page, "Desistir");
  await flush();
  assert.deepEqual(calls, ["backup_abrir", "backup_cancelar"]);
  assert.doesNotMatch(page.textContent, /ainda não existe aqui/);
  internals.invoke = originalInvoke;
});

test("um backup igual ao que há não oferece Restaurar", async () => {
  const { page } = mount({
    backup_abrir: {
      createdAt: "x",
      version: "0.7.59",
      note: null,
      items: [item("same")],
    },
  });
  click(page, "Restaurar backup…");
  await flush();
  assert.equal(
    page.find("button").some((b) => b.textContent === "Restaurar"),
    false,
  );
  assert.ok(page.find("button").some((b) => b.textContent === "Fechar"));
  internals.invoke = originalInvoke;
});

test("o erro do Rust aparece como texto", async () => {
  const { page } = mount({
    backup_abrir: () => {
      throw "Este arquivo não é um backup do Lumen.";
    },
  });
  click(page, "Restaurar backup…");
  await flush();
  assert.match(page.textContent, /não é um backup do Lumen/);
  internals.invoke = originalInvoke;
});
