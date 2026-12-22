// Ajudantes de repositório (J12.1): a parte pura e a página do Hub, com dados sintéticos. Quem valida e
// grava é o Rust (ajudantes/config.rs); aqui se confere o que a tela mostra, o que ela manda de volta,
// que tudo vem desligado e que não há timer.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { flush, makeCtxFor } from "./helpers.mjs";
import { readFileSync } from "node:fs";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();

document.addEventListener = () => {};
document.removeEventListener ??= () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const aj = await import("../src/core/ajudantes.ts");
const { ajudantesPage } = await import("../src/hub/pages/ajudantes.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const originalInvoke = internals.invoke;
const makeCtx = makeCtxFor(root);
setLanguage("pt-BR");

const cfg = (extra = {}) => ({
  repo: "dono/repo",
  revisor: false,
  triagem: false,
  consertaCi: false,
  autonomo: false,
  ...extra,
});

test("o nome do repositório e as regras do Autônomo (o Rust revalida)", () => {
  assert.equal(aj.repoError("dono/repo"), null);
  assert.equal(aj.repoError(" dono/repo.x "), null);
  for (const ruim of [
    "",
    "dono",
    "a/b/c",
    "-x/repo",
    "dono/..",
    "dono/re po",
    "dono/repo;ls",
  ]) {
    assert.notEqual(aj.repoError(ruim), null, ruim);
  }
  const base = aj.semAjudante("dono/repo");
  assert.deepEqual(base, cfg());
  assert.equal(aj.algumLigado(base), false);
  assert.equal(
    aj.comAutonomo(base, true).autonomo,
    false,
    "sem ajudante o Autônomo não liga",
  );
  const ligado = aj.comAjudante(base, "revisor", true);
  assert.equal(aj.comAutonomo(ligado, true).autonomo, true);
  assert.equal(
    aj.comAjudante(aj.comAutonomo(ligado, true), "revisor", false).autonomo,
    false,
    "o Autônomo cai com o último ajudante",
  );
});

test("a página abre só lendo, tudo desligado, e um repositório novo não grava nada até um clique", async () => {
  const calls = [];
  // A lista dos repositórios da conta do GitHub (github_conta_repos) é leitura pura e entra na
  // abertura para o seletor de um clique. Fica fora de `calls`, que guarda só o que mexe nos ajudantes.
  const lidosDoGithub = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "github_conta_estado")
      return { fonte: "nenhuma", gh: "ausente", login: null, erro: null };
    // O quadro de PRs também é só leitura.
    if (cmd === "github_conta_repos" || cmd === "github_prs_abertas") {
      lidosDoGithub.push(cmd);
      return cmd === "github_prs_abertas" ? null : [];
    }
    calls.push([cmd, args]);
    return [];
  };
  const page = root();
  await ajudantesPage(page, makeCtx());
  await flush();
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["ajudantes_listar", "ajudantes_pastas"],
    "abrir a página só lê",
  );
  assert.deepEqual(lidosDoGithub.sort(), [
    "github_conta_repos",
    "github_prs_abertas",
  ]);
  assert.match(page.textContent, /Nenhum repositório ainda/);
  assert.match(page.textContent, /Nunca, nem no Autônomo: merge/);
  const input = page.find("input")[0];
  input.value = "dono/repo;ls";
  input.fire("input");
  page
    .find("button")
    .find((b) => b.textContent === "Adicionar")
    .fire("click");
  await flush();
  assert.match(page.textContent, /Use o formato dono\/repositório/);
  assert.equal(
    calls.filter(([cmd]) => cmd === "ajudantes_gravar").length,
    0,
    "nome inválido não chega ao Rust",
  );
  input.value = "dono/repo";
  input.fire("input");
  page
    .find("button")
    .find((b) => b.textContent === "Adicionar")
    .fire("click");
  await flush();
  assert.equal(
    calls.filter(([cmd]) => cmd === "ajudantes_gravar").length,
    0,
    "adicionar sozinho não grava: tudo desligado é o mesmo que não ter linha",
  );
  assert.match(page.textContent, /dono\/repo/);
  page.find(".aj-repo-header")[0].fire("click");
  await flush();
  assert.match(
    page.textContent,
    /Ligue um ajudante para poder ligar o Autônomo/,
  );
  internals.invoke = originalInvoke;
});

test("ligar um ajudante manda a linha inteira e o Autônomo só aparece depois", async () => {
  const calls = [];
  let stored = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "github_conta_estado")
      return { fonte: "nenhuma", gh: "ausente", login: null, erro: null };
    calls.push([cmd, args]);
    if (cmd === "ajudantes_gravar") stored = [args.config];
    if (cmd === "ajudantes_remover") stored = [];
    return stored;
  };
  const page = root();
  await ajudantesPage(page, makeCtx());
  await flush();
  const input = page.find("input")[0];
  input.value = "dono/repo";
  input.fire("input");
  page
    .find("button")
    .find((b) => b.textContent === "Adicionar")
    .fire("click");
  await flush();
  page.find(".aj-repo-header")[0].fire("click");
  await flush();
  page
    .find("button")
    .filter((b) => b.className.includes("switch"))[0]
    .fire("click");
  await flush();
  const gravar = calls.find((c) => c[0] === "ajudantes_gravar");
  assert.deepEqual(gravar[1], { config: cfg({ revisor: true }) });
  assert.match(page.textContent, /Autônomo/);
  const switches = page
    .find("button")
    .filter((b) => b.className.includes("switch"));
  assert.equal(switches.length, 4, "três ajudantes e o Autônomo");
  switches[3].fire("click");
  await flush();
  assert.deepEqual(calls.filter((c) => c[0] === "ajudantes_gravar").at(-1)[1], {
    config: cfg({ revisor: true, autonomo: true }),
  });
  page
    .find("button")
    .find((b) => b.textContent === "Remover repositório")
    .fire("click");
  await flush();
  assert.equal(calls.at(-1)[0], "ajudantes_remover");
  assert.match(page.textContent, /Nenhum repositório ainda/);
  internals.invoke = originalInvoke;
});

test("o campo da pasta aceita caminho local e só grava com confirmação do dono", async () => {
  const calls = [];
  const pasta = "C:/sintetico/copia";
  let assoc = [];
  const vista = (semPasta) => ({
    sessoes: [pasta, "C:/sintetico/outra"],
    associacoes: assoc,
    semPasta,
  });
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "github_conta_estado")
      return { fonte: "nenhuma", gh: "ausente", login: null, erro: null };
    // Leitura da lista do GitHub na abertura: não é chamada dos ajudantes (ver o teste de abertura).
    if (cmd === "github_conta_repos") return [];
    calls.push([cmd, args]);
    if (cmd === "ajudantes_listar")
      return [
        cfg({ revisor: true }),
        cfg({ repo: "dono/so-ci", consertaCi: true }),
      ];
    if (cmd === "ajudantes_pastas")
      return vista(assoc.length ? [] : ["dono/repo"]);
    if (cmd === "ajudantes_associar") {
      assoc = args.pasta ? [{ repo: args.repo, pasta: args.pasta }] : [];
      return vista(assoc.length ? [] : ["dono/repo"]);
    }
    if (cmd === "ajudantes_escolher_pasta") return pasta;
    if (cmd === "ajudantes_atividade")
      return { rodando: false, pendentes: 0, recentes: [] };
    return [];
  };
  const page = root();
  await ajudantesPage(page, makeCtx());
  await flush();
  assert.deepEqual(
    calls
      .map((c) => c[0])
      .filter(
        (cmd) => cmd === "ajudantes_listar" || cmd === "ajudantes_pastas",
      ),
    ["ajudantes_listar", "ajudantes_pastas"],
  );
  const headers = page.find(".aj-repo-header");
  for (const header of headers) header.fire("click");
  await flush();
  const fields = page.find(".av-folder-path");
  assert.equal(
    fields.length,
    2,
    "o conserta CI também precisa da cópia local (a worktree nasce dela)",
  );
  assert.match(page.textContent, /Cópia local/);
  assert.match(page.textContent, /Sem pasta, este repositório não roda\./);
  page
    .find("button")
    .find((b) => b.textContent === "Escolher pasta…")
    .fire("click");
  await flush();
  assert.deepEqual(calls.filter((c) => c[0] === "ajudantes_associar").at(-1), [
    "ajudantes_associar",
    { repo: "dono/repo", pasta },
  ]);
  fields[0].value = pasta;
  fields[0].fire("keydown", { key: "Enter" });
  await flush();
  assert.deepEqual(calls.filter((c) => c[0] === "ajudantes_associar").at(-1), [
    "ajudantes_associar",
    { repo: "dono/repo", pasta },
  ]);
  assert.doesNotMatch(
    page.textContent,
    /Sem pasta, este repositório não roda\./,
  );
  page.find(".av-folder-path")[0].value = "";
  page
    .find("button")
    .find((b) => b.textContent === "Salvar pasta")
    .fire("click");
  await flush();
  assert.deepEqual(calls.filter((c) => c[0] === "ajudantes_associar").at(-1), [
    "ajudantes_associar",
    { repo: "dono/repo", pasta: null },
  ]);
  assert.match(page.textContent, /Sem pasta, este repositório não roda\./);
  internals.invoke = originalInvoke;
});

test("uma resposta fora do formato das pastas não derruba a página", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "github_conta_estado")
      return { fonte: "nenhuma", gh: "ausente", login: null, erro: null };
    return cmd === "ajudantes_listar" ? [cfg({ triagem: true })] : [];
  };
  const page = root();
  await ajudantesPage(page, makeCtx());
  await flush();
  assert.match(page.textContent, /Atividade indisponível/);
  internals.invoke = originalInvoke;
});

test("vinte repositórios ficam em linhas compactas e expandem/recolhem por clique e teclado", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "github_conta_estado")
      return { fonte: "nenhuma", gh: "ausente", login: null, erro: null };
    if (cmd === "github_conta_repos") return [];
    if (cmd === "ajudantes_listar")
      return Array.from({ length: 20 }, (_, i) =>
        cfg({ repo: `dono/repo-${i}`, revisor: true }),
      );
    if (cmd === "ajudantes_pastas")
      return { sessoes: [], associacoes: [], semPasta: [] };
    if (cmd === "ajudantes_atividade")
      return { rodando: false, pendentes: 0, recentes: [] };
    return [];
  };
  const page = root();
  await ajudantesPage(page, makeCtx());
  await flush();
  assert.equal(page.find(".aj-repo-header").length, 20);
  assert.match(page.textContent, /Nenhuma atividade registrada ainda/);
  const first = page.find(".aj-repo-header")[0];
  assert.equal(first.getAttribute("aria-expanded"), "false");
  first.fire("click");
  await flush();
  assert.equal(
    page.find(".aj-repo-header")[0].getAttribute("aria-expanded"),
    "true",
  );
  assert.equal(page.find(".aj-repo-details")[0].getAttribute("hidden"), null);
  page.find(".aj-repo-header")[0].fire("keydown", { key: " " });
  await flush();
  assert.notEqual(
    page.find(".aj-repo-details")[0].getAttribute("hidden"),
    null,
  );
  assert.match(
    readFileSync(new URL("../src/hub/hub.css", import.meta.url), "utf8"),
    /\.aj-repo-header[\s\S]{0,300}min-height:\s*46px/,
  );
  internals.invoke = originalInvoke;
});

test("o resumo detalhado mostra somente atividade real recebida do backend", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "github_conta_estado")
      return { fonte: "nenhuma", gh: "ausente", login: null, erro: null };
    if (cmd === "github_conta_repos") return [];
    if (cmd === "ajudantes_listar") return [cfg({ revisor: true })];
    if (cmd === "ajudantes_pastas")
      return { sessoes: [], associacoes: [], semPasta: [] };
    if (cmd === "ajudantes_atividade")
      return {
        rodando: true,
        pendentes: 1,
        recentes: [
          {
            ajudante: "revisor",
            resumo: "PR #42 revisada",
            estado: "rascunho criado",
            emMs: 1_800_000_000_000,
          },
        ],
      };
    return [];
  };
  const page = root();
  await ajudantesPage(page, makeCtx());
  await flush();
  assert.match(page.textContent, /Em execução · 1 pendente/);
  page.find(".aj-repo-header")[0].fire("click");
  await flush();
  assert.match(page.textContent, /PR #42 revisada/);
  assert.match(page.textContent, /rascunho criado/);
  assert.match(page.textContent, /2027/);
  internals.invoke = originalInvoke;
});

test("o rótulo, o tipo e a situação da proposta dizem que nada foi publicado", () => {
  setLanguage("pt-BR");
  const base = {
    id: "aj-1",
    ajudante: "triagem",
    acaoId: "comentar_issue",
    repo: "dono/repo",
    numero: 3,
    titulo: "t",
    corpo: "x",
    terminou: true,
    agente: "Codex",
    estado: "awaiting",
    criadoMs: 0,
    prazoMs: 1,
    recibo: null,
  };
  assert.equal(aj.alvoDaProposta(base), "dono/repo #3");
  assert.equal(aj.tipoDaProposta(base), "Resposta à issue");
  assert.equal(
    aj.tipoDaProposta({ ...base, acaoId: "comentar_pr" }),
    "Revisão de PR",
  );
  assert.equal(
    aj.situacaoDaProposta(base),
    "Esperando você. Nada foi publicado.",
  );
  assert.equal(
    aj.situacaoDaProposta({
      ...base,
      estado: "failed",
      recibo: {
        desfecho: "failed",
        mensagem: "O ajudante não terminou (tempo ou erro do CLI).",
        emMs: 1,
        publicado: false,
      },
    }),
    "O ajudante não terminou (tempo ou erro do CLI).",
  );
  // J12.5 e J12.6: o conserta CI não tem número de PR, só os comentários se publicam, e executando diz isso.
  const ci = {
    ...base,
    ajudante: "consertaCi",
    acaoId: "pr_rascunho",
    numero: 0,
    diff: "diff --git a/x b/x",
  };
  assert.equal(aj.alvoDaProposta(ci), "dono/repo");
  assert.equal(aj.tipoDaProposta(ci), "Correção de CI");
  assert.equal(aj.podePublicar(base), true);
  assert.equal(
    aj.podePublicar(ci),
    false,
    "o PR em rascunho tem o botão próprio, não o Publicar",
  );
  // J12.5: o botão do PR em rascunho só no cartão do conserta CI que espera o dono e tem mudanças enviáveis.
  assert.equal(aj.podeAbrirPrRascunho({ ...ci, podeAbrirPr: true }), true);
  assert.equal(aj.podeAbrirPrRascunho({ ...ci, podeAbrirPr: false }), false);
  assert.equal(
    aj.podeAbrirPrRascunho({ ...ci, podeAbrirPr: true, estado: "executing" }),
    false,
  );
  assert.equal(
    aj.podeAbrirPrRascunho({ ...ci, podeAbrirPr: true, estado: "confirmed" }),
    false,
  );
  assert.equal(
    aj.podeAbrirPrRascunho({ ...base, podeAbrirPr: true }),
    false,
    "comentário nunca abre PR",
  );
  assert.equal(aj.podePublicar({ ...base, estado: "executing" }), false);
  assert.equal(aj.podePublicar({ ...base, corpo: "  " }), false);
  assert.equal(
    aj.situacaoDaProposta({ ...base, estado: "executing" }),
    "Publicando...",
  );
  assert.equal(aj.precisaDePasta(cfg({ consertaCi: true })), true);
  assert.equal(aj.nomeDaPasta("C:\\sintetico\\copia\\"), "copia");
  assert.equal(
    aj.pastaDe(
      {
        sessoes: [],
        associacoes: [{ repo: "Dono/Repo", pasta: "p" }],
        semPasta: [],
      },
      "dono/repo",
    ),
    "p",
  );
});

test("não há timer na página nem no módulo puro (0 % de CPU sem ajudante ligado)", () => {
  for (const file of [
    "../src/hub/pages/ajudantes.ts",
    "../src/core/ajudantes.ts",
  ]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(
      src,
      /set(?:Interval|Timeout)\(|requestAnimationFrame\(/,
      file,
    );
  }
});

test("payload nulo ou falha em ajudantes_listar não lança TypeError e oferece botão de tentar novamente", async () => {
  let attempt = 0;
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "github_conta_estado")
      return { fonte: "nenhuma", gh: "ausente", login: null, erro: null };
    if (cmd === "ajudantes_listar") {
      attempt += 1;
      if (attempt === 1) return null;
      if (attempt === 2) throw "bridge_unavailable";
      return [];
    }
    return undefined;
  };
  try {
    const page = root();
    await ajudantesPage(page, makeCtx());
    await flush();
    const errNull = page.find(".hub-state-error")[0];
    assert.ok(
      errNull,
      "payload nulo renderiza cartão de erro sem lançar TypeError",
    );
    assert.equal(errNull.getAttribute("role"), "alert");

    // First retry hits a thrown bridge error -> still shows retryable error card.
    errNull.find("button")[0].fire("click");
    await flush();
    const errFail = page.find(".hub-state-error")[0];
    assert.ok(
      errFail,
      "falha da ponte mantém cartão de erro com tentar novamente",
    );

    // Second retry succeeds and renders the repositories section.
    errFail.find("button")[0].fire("click");
    await flush();
    assert.equal(page.find(".hub-state-error").length, 0);
    assert.match(page.textContent, /Nenhum repositório ainda/);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("botão Rodar agora chama ajudantes_rodar_agora com estado de carregamento e feedback de sucesso e erro", async () => {
  let resolveRun;
  let mode = "ok";
  const calls = [];
  internals.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "github_conta_estado")
      return { fonte: "nenhuma", gh: "ausente", login: null, erro: null };
    calls.push([cmd, args]);
    if (cmd === "ajudantes_listar") return [cfg({ revisor: true })];
    if (cmd === "ajudantes_pastas")
      return { sessoes: [], associacoes: [], semPasta: [] };
    if (cmd === "ajudantes_rodar_agora") {
      if (mode === "pending") {
        return new Promise((resolve) => {
          resolveRun = resolve;
        });
      }
      if (mode === "already") throw "The helpers are already running.";
      if (mode === "none") throw "Turn on a helper first.";
      return null;
    }
    return [];
  };
  try {
    const page = root();
    const ctx = {
      ...makeCtx(),
      hero: (_id, _title, _sub, actions = []) => {
        const el = root();
        el.append(...actions);
        return el;
      },
    };
    await ajudantesPage(page, ctx);
    await flush();

    const runBtn = page
      .find("button")
      .find((b) => b.textContent === "Rodar agora");
    assert.ok(runBtn, "botão Rodar agora existe no cabeçalho");

    // In-flight loading/disabled state
    mode = "pending";
    runBtn.fire("click");
    assert.equal(runBtn.disabled, true);
    assert.equal(runBtn.textContent, "Rodando…");
    resolveRun(null);
    await flush();
    assert.equal(runBtn.disabled, false);
    assert.equal(runBtn.textContent, "Rodar agora");
    assert.match(page.textContent, /Rodada iniciada/);

    // Error: already running
    mode = "already";
    runBtn.fire("click");
    await flush();
    assert.equal(runBtn.disabled, false);
    assert.match(page.textContent, /Os ajudantes já estão rodando\./);

    // Error: no helper turned on
    mode = "none";
    runBtn.fire("click");
    await flush();
    assert.match(page.textContent, /Ligue um ajudante primeiro\./);

    assert.equal(
      calls.filter((c) => c[0] === "ajudantes_rodar_agora").length,
      3,
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("o evento ajudantes-changed recarrega a lista imediatamente e para de ouvir ao sair da página", async () => {
  let repos = [];
  let listCalls = 0;
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return originalInvoke(cmd, args);
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "github_conta_estado")
      return { fonte: "nenhuma", gh: "ausente", login: null, erro: null };
    if (cmd === "ajudantes_listar") {
      listCalls += 1;
      return repos;
    }
    if (cmd === "ajudantes_pastas")
      return { sessoes: [], associacoes: [], semPasta: [] };
    return [];
  };
  try {
    const page = root();
    const ctx = makeCtx();
    await ajudantesPage(page, ctx);
    await flush();
    assert.equal(listCalls, 1);
    assert.match(page.textContent, /Nenhum repositório ainda/);

    // Backend altera a configuração e emite ajudantes-changed -> UI atualiza imediatamente.
    repos = [cfg({ repo: "dono/atualizado", revisor: true })];
    emit("ajudantes-changed", null);
    await flush();
    assert.equal(listCalls, 2);
    assert.match(page.textContent, /dono\/atualizado/);

    // Ao sair da página, eventos seguintes não disparam novas leituras.
    ctx.onLeave?.();
    emit("ajudantes-changed", null);
    await flush();
    assert.equal(listCalls, 2);
  } finally {
    internals.invoke = originalInvoke;
  }
});
