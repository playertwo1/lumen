// Avisos do Lumen pró-ativo (J6): a projeção pura e a página do Hub, com dados sintéticos. Quem decide
// o que avisar, quando e com que dose é o Rust (proativo/, com relógio falso); aqui se confere só o
// que a tela mostra e o que ela manda de volta, e que não há timer.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush, makeCtxFor } from "./helpers.mjs";
import { readFileSync } from "node:fs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const vigia = await import("../src/core/vigia.ts");
const { vigiaPage } = await import("../src/hub/pages/vigia.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);
setLanguage("pt-BR");

const watcher = (extra = {}) => ({
  id: "v1",
  kind: "ci",
  target: "dono/repo",
  intervalMin: 10,
  enabled: true,
  offByFailures: false,
  failures: 0,
  nextMs: 0,
  ci: { state: "unknown", sha: "abc1234", workflow: "CI sintético" },
  history: [{ atMs: 1000, result: "unknown" }],
  ...extra,
});
const view = (extra = {}) => ({
  summaryOn: false,
  summaryHour: 8,
  summaryMin: 0,
  summaryDay: "",
  beforeOn: false,
  ownChat: true,
  vigias: [watcher()],
  chats: [{ chatId: "c1", name: "Ana Sintetica" }],
  recent: [],
  maxVigias: 12,
  minInterval: 1,
  maxInterval: 1440,
  defaults: { message: 5, mail: 5, ci: 10, taskToday: 30, quota: 15 },
  running: true,
  ...extra,
});

test("os rótulos: CI desconhecido nunca diz que passou, e o alvo é conferido", () => {
  assert.equal(
    vigia.ciLabel({ state: "unknown", sha: "", workflow: "" }),
    "Última execução desconhecida: não foi possível ler",
  );
  assert.equal(
    vigia.ciLabel({ state: "passed", sha: "", workflow: "" }),
    "Última execução passou",
  );
  assert.equal(
    vigia.ciDetail({ state: "failed", sha: "abc1234", workflow: "CI" }),
    "Commit abc1234, workflow CI",
  );
  assert.equal(
    vigia.ciDetail({ state: "failed", sha: "", workflow: "CI" }),
    "",
  );
  assert.equal(vigia.timeLabel(7, 5), "07:05");
  assert.equal(vigia.clampInterval(0), 1);
  assert.equal(vigia.clampInterval(99999), 1440);
  assert.equal(vigia.clampInterval(Number.NaN), 1);
  assert.equal(vigia.targetError("ci", "dono/repo"), null);
  assert.notEqual(vigia.targetError("ci", "sem-barra"), null);
  assert.notEqual(vigia.targetError("mail", "a b"), null);
  assert.equal(vigia.targetError("quota", ""), null);
  assert.equal(
    vigia.failureNote(watcher({ offByFailures: true })),
    "Desligado depois de 10 falhas seguidas. Ligue para tentar de novo.",
  );
  assert.equal(
    vigia.failureNote(watcher({ failures: 3 })),
    "3 falhas seguidas",
  );
});

test("a página abre só lendo, mostra o commit e o workflow, e o histórico traz só hora e resultado", async () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    return view();
  };
  const page = root();
  await vigiaPage(page, makeCtx());
  await flush();
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["vigia_view"],
    "abrir a página só lê",
  );
  const text = page.textContent;
  assert.match(text, /Resumo e vigias|Resumo do dia/);
  assert.match(text, /Última execução desconhecida/);
  assert.match(text, /Commit abc1234, workflow CI sintético/);
  assert.match(text, /Não foi possível ler/);
  page
    .find("button")
    .find((b) => b.textContent === "Mandar o resumo agora")
    .fire("click");
  await flush();
  assert.equal(calls.at(-1)[0], "vigia_summary_now");
  internals.invoke = originalInvoke;
});

test("falha inicial em vigia_view mostra errorState no hub-state-slot e recupera ao tentar de novo", async () => {
  const calls = [];
  let attempt = 0;
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push(cmd);
    attempt++;
    if (attempt === 1) throw "Banco de vigias indisponível";
    return view();
  };
  const page = root();
  await vigiaPage(page, makeCtx());
  await flush();
  assert.deepEqual(calls, ["vigia_view"]);
  const slot = page.find(".hub-state-slot")[0];
  assert.ok(slot, "hub-state-slot presente");
  const errCard = slot.find(".hub-state-error")[0];
  assert.ok(errCard, "errorState renderizado na falha inicial");
  assert.match(errCard.textContent, /Não foi possível carregar os vigias/);
  assert.match(errCard.textContent, /Banco de vigias indisponível/);
  const retryBtn = errCard
    .find("button")
    .find((b) => b.textContent === "Tentar de novo");
  assert.ok(retryBtn, "botão Tentar de novo presente");
  retryBtn.fire("click");
  await flush();
  assert.deepEqual(calls, ["vigia_view", "vigia_view"]);
  assert.equal(slot.find(".hub-state-error").length, 0);
  assert.match(page.textContent, /Resumo do dia/);
  internals.invoke = originalInvoke;
});

test("vigia desligado por falhas mostra botão Reativar vigia que chama vigia_set_enabled", async () => {
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    calls.push([cmd, args]);
    if (cmd === "vigia_set_enabled") {
      return view({
        vigias: [watcher({ enabled: true, offByFailures: false, failures: 0 })],
      });
    }
    return view({
      vigias: [watcher({ enabled: false, offByFailures: true, failures: 10 })],
    });
  };
  const page = root();
  await vigiaPage(page, makeCtx());
  await flush();
  const reenable = page
    .find("button")
    .find((b) => b.textContent === "Reativar vigia");
  assert.ok(
    reenable,
    "botão Reativar vigia aparece quando offByFailures é true",
  );
  reenable.fire("click");
  await flush();
  assert.deepEqual(calls.at(-1), [
    "vigia_set_enabled",
    { id: "v1", enabled: true },
  ]);
  assert.equal(
    page.find("button").find((b) => b.textContent === "Reativar vigia"),
    undefined,
    "botão some após reativar",
  );
  internals.invoke = originalInvoke;
});

test("não há timer na página nem no módulo puro (D10: 0 % de CPU sem vigia ligado)", () => {
  for (const file of ["../src/hub/pages/vigia.ts", "../src/core/vigia.ts"]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(
      src,
      /(?<![.\w])setInterval\(|setTimeout\(|requestAnimationFrame\(/,
      file,
    );
  }
});
