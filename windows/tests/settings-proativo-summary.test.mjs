// Tests for Ajustes -> Ilha 7-day proactive outcome summary and per-category mute/reactivate actions.

globalThis.__LUMEN_WINDOWS__ = true;

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush } from "./helpers.mjs";
import { calls, emit, internals, resetCalls, sent } from "./tauri.mjs";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Windows NT", languages: ["pt-BR"] },
});

installFakeDom();
document.getElementById = () => null;
document.documentElement = { dir: "ltr", lang: "pt-BR", dataset: {} };
document.visibilityState = "hidden";
document.addEventListener = () => {};
document.removeEventListener = () => {};
window.addEventListener = () => {};

const unregistered = [];
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener(event, id) {
    unregistered.push([event, id]);
  },
};

const { setLanguage } = await import("../src/i18n/i18n.ts");
const { configureSettingsForTest, runPageCleanups } = await import(
  "../src/settings/context.ts"
);
const { generalSection } = await import("../src/settings/page-general.ts");

const originalInvoke = internals.invoke;

beforeEach(() => {
  setLanguage("pt-BR");
  resetCalls();
  unregistered.length = 0;
  internals.invoke = originalInvoke;
  configureSettingsForTest({ initial: { falaCaladas: {} } });
});

afterEach(() => {
  runPageCleanups();
  internals.invoke = originalInvoke;
});

test("Ajustes -> Ilha chama proativoOutcomeSummary7d, exibe totais e categorias em pt-BR e atualiza ao silenciar/reativar e no proativo-changed", async () => {
  let regras = [];
  let summary = {
    fromDay: "2026-12-14",
    toDay: "2026-12-20",
    totals: {
      mostrou: 5,
      clicou: 2,
      dispensou: 1,
      adiou: 1,
      pulou: 3,
      calou: 0,
    },
    byType: {
      mail: {
        mostrou: 3,
        clicou: 1,
        dispensou: 1,
        adiou: 0,
        pulou: 2,
        calou: 0,
      },
      bomDia: {
        mostrou: 2,
        clicou: 1,
        dispensou: 0,
        adiou: 1,
        pulou: 1,
        calou: 0,
      },
    },
  };

  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") {
      return originalInvoke(cmd, args);
    }
    calls.push([cmd, args]);
    if (cmd === "proativo_regras") return regras;
    if (cmd === "proativo_outcome_summary_7d") return summary;
    if (cmd === "proativo_registrar") {
      if (args.outcome === "calou" && args.alertType === "mail") {
        regras = [
          {
            id: "mute:mail",
            kind: "mute",
            alertType: "mail",
            description: "E-mails silenciado até 27/12.",
          },
        ];
        summary = {
          ...summary,
          totals: { ...summary.totals, calou: summary.totals.calou + 1 },
          byType: {
            ...summary.byType,
            mail: {
              ...summary.byType.mail,
              calou: summary.byType.mail.calou + 1,
            },
          },
        };
      }
      return null;
    }
    if (cmd === "proativo_apagar_regra") {
      regras = regras.filter((r) => r.id !== args.id);
      return regras;
    }
    return null;
  };

  const section = generalSection();
  await flush();

  assert.equal(
    sent("proativo_outcome_summary_7d").length,
    1,
    "deve consultar proativo_outcome_summary_7d ao montar Ajustes -> Ilha",
  );
  assert.equal(
    sent("proativo_regras").length,
    1,
    "deve consultar proativo_regras ao montar Ajustes -> Ilha",
  );

  const summaryBox = section
    .find(".proativo-summary")
    .find((el) => el.getAttribute("data-proativo-summary") === "7d");
  assert.ok(summaryBox, "bloco de resumo dos últimos 7 dias deve existir");
  assert.match(summaryBox.textContent, /Resumo dos últimos 7 dias/);
  assert.match(
    summaryBox.textContent,
    /Total \(14\/12 a 20\/12\): 5 mostrados · 2 clicados · 1 adiado · 1 dispensado · 3 pulados/,
  );

  const mailRow = summaryBox
    .find(".proativo-summary-item")
    .find((el) => el.getAttribute("data-alert-type") === "mail");
  assert.ok(mailRow, "linha da categoria E-mails deve aparecer");
  assert.match(mailRow.textContent, /E-mails/);
  assert.match(
    mailRow.textContent,
    /3 mostrados · 1 clicado · 0 adiados · 1 dispensado · 2 pulados/,
  );

  // Silenciar categoria "mail" por 7 dias via Outcome::Calou.
  const silenceBtn = mailRow
    .find("button")
    .find((b) => b.textContent === "Silenciar 7 dias");
  assert.ok(silenceBtn, "botão Silenciar 7 dias deve aparecer para E-mails");
  silenceBtn.fire("click");
  await flush();

  assert.deepEqual(sent("proativo_registrar"), [
    { alertType: "mail", outcome: "calou", targetHash: null },
  ]);
  assert.equal(
    sent("proativo_regras").length,
    2,
    "regras devem atualizar após silenciar categoria",
  );
  assert.equal(
    sent("proativo_outcome_summary_7d").length,
    2,
    "resumo de 7 dias deve atualizar após silenciar categoria",
  );
  assert.match(
    section.textContent,
    /E-mails silenciado até 27\/12\./,
    "regra ativa recém-criada deve aparecer em O que o Lumen aprendeu",
  );

  // Reativar categoria "mail" via proativo_apagar_regra.
  const mailRowAfterMute = summaryBox
    .find(".proativo-summary-item")
    .find((el) => el.getAttribute("data-alert-type") === "mail");
  const reactivateBtn = mailRowAfterMute
    .find("button")
    .find((b) => b.textContent === "Reativar");
  assert.ok(
    reactivateBtn,
    "botão deve virar Reativar quando a categoria tem regra ativa",
  );
  reactivateBtn.fire("click");
  await flush();

  assert.deepEqual(sent("proativo_apagar_regra"), [{ id: "mute:mail" }]);
  assert.equal(
    sent("proativo_outcome_summary_7d").length,
    3,
    "resumo de 7 dias deve atualizar após apagar regra",
  );
  const mailRowAfterRestore = summaryBox
    .find(".proativo-summary-item")
    .find((el) => el.getAttribute("data-alert-type") === "mail");
  assert.ok(
    mailRowAfterRestore
      .find("button")
      .some((b) => b.textContent === "Silenciar 7 dias"),
    "botão deve voltar para Silenciar 7 dias após reativar",
  );

  // Evento proativo-changed deve atualizar regras e resumo automaticamente.
  summary = {
    ...summary,
    totals: { ...summary.totals, mostrou: 6 },
    byType: {
      ...summary.byType,
      mail: { ...summary.byType.mail, mostrou: 4 },
    },
  };
  emit("proativo-changed", {});
  await flush();

  assert.equal(sent("proativo_regras").length, 4);
  assert.equal(sent("proativo_outcome_summary_7d").length, 4);
  assert.match(summaryBox.textContent, /6 mostrados/);

  // Cleanup ao sair da aba deve desregistrar listener proativo-changed.
  runPageCleanups();
  assert.ok(
    unregistered.some(([event]) => event === "proativo-changed"),
    "listener proativo-changed deve ser removido em runPageCleanups",
  );
});

test("Ajustes -> Ilha exibe novos contadores/Rotinas e exporta resumo de 7 dias em JSON e CSV sem PII", async () => {
  const summary = {
    fromDay: "2026-12-14",
    toDay: "2026-12-20",
    totals: {
      mostrou: 4,
      clicou: 0,
      executou: 3,
      abriu: 2,
      repreparou: 1,
      falhou: 1,
      dispensou: 0,
      adiou: 0,
      pulou: 0,
      calou: 0,
    },
    byType: {
      rotina: {
        mostrou: 0,
        clicou: 0,
        executou: 2,
        abriu: 0,
        repreparou: 0,
        falhou: 1,
        dispensou: 0,
        adiou: 0,
        pulou: 0,
        calou: 0,
      },
      mail: {
        mostrou: 4,
        clicou: 0,
        executou: 1,
        abriu: 2,
        repreparou: 1,
        falhou: 0,
        dispensou: 0,
        adiou: 0,
        pulou: 0,
        calou: 0,
      },
    },
  };

  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") {
      return originalInvoke(cmd, args);
    }
    calls.push([cmd, args]);
    if (cmd === "proativo_regras") return [];
    if (cmd === "proativo_outcome_summary_7d") return summary;
    if (cmd === "proativo_export_outcome_summary_7d") {
      return {
        format: args.format,
        filename: `lumen-proativo-7d-2026-12-14-a-2026-12-20.${args.format}`,
        content:
          args.format === "json"
            ? JSON.stringify(summary)
            : "from_day,to_day,alert_type,mostrou,clicou,executou,abriu,repreparou,falhou,dispensou,adiou,pulou,calou\n2026-12-14,2026-12-20,rotina,0,0,2,0,0,1,0,0,0,0\n",
      };
    }
    return null;
  };

  const section = generalSection();
  await flush();

  const summaryBox = section
    .find(".proativo-summary")
    .find((el) => el.getAttribute("data-proativo-summary") === "7d");
  assert.ok(summaryBox);
  assert.match(summaryBox.textContent, /3 executados/);
  assert.match(summaryBox.textContent, /2 abertos/);
  assert.match(summaryBox.textContent, /1 repreparado/);
  assert.match(summaryBox.textContent, /1 falha/);

  const rotinaRow = summaryBox
    .find(".proativo-summary-item")
    .find((el) => el.getAttribute("data-alert-type") === "rotina");
  assert.ok(rotinaRow, "categoria Rotinas deve aparecer no resumo");
  assert.match(rotinaRow.textContent, /Rotinas/);

  const exportJsonBtn = summaryBox
    .find("button")
    .find((b) => b.textContent === "Exportar JSON");
  const exportCsvBtn = summaryBox
    .find("button")
    .find((b) => b.textContent === "Exportar CSV");
  assert.ok(exportJsonBtn, "botão Exportar JSON deve existir");
  assert.ok(exportCsvBtn, "botão Exportar CSV deve existir");

  exportJsonBtn.fire("click");
  await flush();
  assert.deepEqual(sent("proativo_export_outcome_summary_7d"), [
    { format: "json" },
  ]);
  assert.match(summaryBox.textContent, /exportado em JSON/);

  const exportCsvBtnAfter = summaryBox
    .find("button")
    .find((b) => b.textContent === "Exportar CSV");
  exportCsvBtnAfter.fire("click");
  await flush();
  assert.deepEqual(sent("proativo_export_outcome_summary_7d"), [
    { format: "json" },
    { format: "csv" },
  ]);
  assert.match(summaryBox.textContent, /exportado em CSV/);
});
