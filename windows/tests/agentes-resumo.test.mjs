// A última ação das sessões em frase curta (sem o comando de shell inteiro) e as sessões de hoje que não
// estão ativas. Dados sintéticos.

import assert from "node:assert/strict";
import { test } from "node:test";

const { setLanguage } = await import("../src/i18n/i18n.ts");
const { comandoCurto, cortar, resumoDoPasso, RESUMO_MAX, sessoesDeHoje } =
  await import("../src/core/aba-agentes-hoje.ts");

test("um passo do Bash vira 'Rodou' com o começo do comando, sem a casca do shell", (t) => {
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  // O passo gravado pela ilha: "Executa · <comando>" (o rótulo em pt-BR, o comando como veio).
  const passo =
    'Executa · F=$(git ls-files --cached -- "windows/src" | grep -v node_modules | head -200)';
  const frase = resumoDoPasso(passo);
  assert.equal(frase, "Rodou git ls-files --cached");
  assert.ok(!frase.includes("$("), "a casca do shell não aparece");
  assert.ok(!frase.includes("grep"), "o resto do comando não aparece");
});

test("leitura, escrita e edição mostram o nome do arquivo, sem o caminho inteiro", (t) => {
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  assert.equal(resumoDoPasso("Lê · main.rs"), "Leu main.rs");
  assert.equal(resumoDoPasso("Escreve · notas.md"), "Escreveu notas.md");
  assert.equal(resumoDoPasso("Edita · painel.ts"), "Editou painel.ts");
  // Um passo já pronto (diff gravado como "Edited {file}") sai como está.
  assert.equal(resumoDoPasso("Editou main.rs"), "Editou main.rs");
});

test("em inglês, o mesmo passo sai em inglês; um verbo desconhecido sai cortado", (t) => {
  setLanguage("en");
  t.after(() => setLanguage("en"));
  assert.equal(resumoDoPasso("Runs · npm test"), "Ran npm test");
  assert.equal(resumoDoPasso("Searches · TODO"), "Searched TODO");
  assert.equal(
    resumoDoPasso("Searches the web · tauri 2 windows"),
    "Searched the web: tauri 2 windows",
  );
  assert.equal(
    resumoDoPasso("Fetches · https://exemplo.test/x"),
    "Fetched a page",
  );
  assert.equal(
    resumoDoPasso("Coisa estranha · detalhe"),
    "Coisa estranha · detalhe",
  );
});

test("o resumo nunca passa do tamanho da lista, mesmo com um comando comprido", (t) => {
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const longo = `Executa · ${"a".repeat(400)}`;
  const frase = resumoDoPasso(longo);
  assert.ok(frase.length <= RESUMO_MAX + "Rodou ".length, frase);
  assert.ok(frase.endsWith("…"));
  assert.equal(cortar("curto"), "curto");
  assert.equal(cortar("   muitos    espaços  ", 20), "muitos espaços");
});

test("comandoCurto tira atribuições de variável e pontuação solta", () => {
  assert.equal(comandoCurto("FOO=1 BAR=2 npm run build"), "npm run build");
  assert.equal(comandoCurto("(cd x && git status)"), "cd x git");
  assert.equal(comandoCurto("..."), "");
});

test("as sessões de hoje não repetem as que já estão ativas e vêm da mais recente", () => {
  const agora = Date.parse("2026-12-15T17:00:00Z");
  const historico = [
    {
      sessionId: "ativa",
      date: "2026-12-15",
      project: "a",
      agent: "Claude Code",
      state: "active",
      lastActiveAt: new Date(agora).toISOString(),
    },
    {
      sessionId: "antiga",
      date: "2026-12-15",
      project: "b",
      agent: "Codex",
      state: "done",
      lastActiveAt: new Date(agora - 3_600_000).toISOString(),
    },
    {
      sessionId: "mais-nova",
      date: "2026-12-15",
      project: null,
      agent: "Codex",
      state: "error",
      lastActiveAt: new Date(agora - 60_000).toISOString(),
    },
  ];
  const deHoje = sessoesDeHoje(historico, new Set(["ativa"]));
  assert.deepEqual(
    deHoje.map((s) => s.sessionId),
    ["mais-nova", "antiga"],
  );
  assert.equal(sessoesDeHoje(historico, new Set()).length, 3);
});
