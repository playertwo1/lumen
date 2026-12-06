// Avisos do Lumen pró-ativo (J6): a projeção pura e a página do Hub, com dados sintéticos. Quem decide
// o que avisar, quando e com que dose é o Rust (proativo/, com relógio falso); aqui se confere só o
// que a tela mostra e o que ela manda de volta, e que não há timer.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import ts from "typescript";
import { installFakeDom } from "./fakedom.mjs";
import { internals } from "./tauri.mjs";

const { root } = installFakeDom();
registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.endsWith("/src/hub/hero.ts")) return loaded;
    return {
      ...loaded,
      format: "module",
      source: ts.transpileModule(String(loaded.source), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText,
    };
  },
});

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const vigia = await import("../src/core/vigia.ts");
const { vigiaPage } = await import("../src/hub/pages/vigia.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
const originalInvoke = internals.invoke;
const makeCtx = () => ({ hero: () => root(), status: {}, navigate() {} });
setLanguage("pt-BR");

const watcher = (extra = {}) => ({
  id: "v1", kind: "ci", target: "dono/repo", intervalMin: 10, enabled: true, offByFailures: false, failures: 0, nextMs: 0,
  ci: { state: "unknown", sha: "abc1234", workflow: "CI sintético" },
  history: [{ atMs: 1000, result: "unknown" }],
  ...extra,
});
const view = (extra = {}) => ({
  summaryOn: false, summaryHour: 8, summaryMin: 0, summaryDay: "", beforeOn: false, ownChat: true,
  vigias: [watcher()], chats: [{ chatId: "c1", name: "Ana Sintetica" }], recent: [],
  maxVigias: 12, minInterval: 1, maxInterval: 1440,
  defaults: { message: 5, mail: 5, ci: 10, taskToday: 30, quota: 15 }, running: true,
  ...extra,
});

test("os rótulos: CI desconhecido nunca diz que passou, e o alvo é conferido", () => {
  assert.equal(vigia.ciLabel({ state: "unknown", sha: "", workflow: "" }), "Última execução desconhecida: não foi possível ler");
  assert.equal(vigia.ciLabel({ state: "passed", sha: "", workflow: "" }), "Última execução passou");
  assert.equal(vigia.ciDetail({ state: "failed", sha: "abc1234", workflow: "CI" }), "Commit abc1234, workflow CI");
  assert.equal(vigia.ciDetail({ state: "failed", sha: "", workflow: "CI" }), "");
  assert.equal(vigia.timeLabel(7, 5), "07:05");
  assert.equal(vigia.clampInterval(0), 1);
  assert.equal(vigia.clampInterval(99999), 1440);
  assert.equal(vigia.clampInterval(Number.NaN), 1);
  assert.equal(vigia.targetError("ci", "dono/repo"), null);
  assert.notEqual(vigia.targetError("ci", "sem-barra"), null);
  assert.notEqual(vigia.targetError("mail", "a b"), null);
  assert.equal(vigia.targetError("quota", ""), null);
  assert.equal(vigia.failureNote(watcher({ offByFailures: true })), "Desligado depois de 10 falhas seguidas. Ligue para tentar de novo.");
  assert.equal(vigia.failureNote(watcher({ failures: 3 })), "3 falhas seguidas");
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
  assert.deepEqual(calls.map((c) => c[0]), ["vigia_view"], "abrir a página só lê");
  const text = page.textContent;
  assert.match(text, /Resumo e vigias|Resumo do dia/);
  assert.match(text, /Última execução desconhecida/);
  assert.match(text, /Commit abc1234, workflow CI sintético/);
  assert.match(text, /Não foi possível ler/);
  page.find("button").find((b) => b.textContent === "Mandar o resumo agora").fire("click");
  await flush();
  assert.equal(calls.at(-1)[0], "vigia_summary_now");
  internals.invoke = originalInvoke;
});

test("não há timer na página nem no módulo puro (D10: 0 % de CPU sem vigia ligado)", () => {
  for (const file of ["../src/hub/pages/vigia.ts", "../src/core/vigia.ts"]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(src, /(?<![.\w])setInterval\(|setTimeout\(|requestAnimationFrame\(/, file);
  }
});
