// As cotas do OpenUsage na aba Agentes: a visão que a tela recebe (ausente, sem resposta, sem contas, ou as
// janelas) e o que a coluna desenha. Dados sintéticos: nenhum id de conta real, nenhum caminho.

import assert from "node:assert/strict";
import { test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

const { setLanguage } = await import("../src/i18n/i18n.ts");
const { cotasView, nomeDoProvedor, rotuloDaJanela } = await import(
  "../src/core/openusage-cotas.ts"
);
const { cotasPane } = await import("../src/painel/aba-agentes-hoje.ts");

const AGORA = Date.parse("2026-12-15T17:00:00Z");

/** A resposta que o Rust devolve, com a forma de cotas_openusage.rs (camelCase). */
const RESPOSTA = {
  estado: "ok",
  contas: [
    {
      provedor: "claude",
      instancia: "claudeAgent_exemplo",
      janelas: [
        {
          janela: "session",
          livrePct: 83,
          atual: true,
          minutos: 1,
          renovaEm: null,
        },
        {
          janela: "weekly",
          livrePct: 14,
          atual: true,
          minutos: 1,
          renovaEm: "2026-12-20T15:00:00Z",
        },
      ],
    },
    {
      provedor: "antigravity",
      instancia: "antigravity_exemplo",
      janelas: [
        {
          janela: "gemini-weekly",
          livrePct: 4.3,
          atual: false,
          minutos: 6,
          renovaEm: "2026-12-20T03:30:10Z",
        },
      ],
    },
    { provedor: "grok", instancia: "grok-cli", janelas: [] },
  ],
};

test("sem o OpenUsage, sem resposta ou sem contas: o estado diz o motivo e nunca há 0 %", () => {
  setLanguage("pt-BR");
  assert.deepEqual(cotasView(null, AGORA), { estado: "lendo" });
  assert.deepEqual(cotasView({ estado: "ausente", contas: [] }, AGORA), {
    estado: "ausente",
  });
  assert.deepEqual(cotasView({ estado: "indisponivel", contas: [] }, AGORA), {
    estado: "indisponivel",
  });
  // O roteador respondeu, mas sem contas com janela: vazio, não zero.
  assert.deepEqual(cotasView({ estado: "ok", contas: [] }, AGORA), {
    estado: "vazio",
  });
  assert.deepEqual(
    cotasView(
      {
        estado: "ok",
        contas: [{ provedor: "grok", instancia: "grok-cli", janelas: [] }],
      },
      AGORA,
    ),
    { estado: "vazio" },
  );
});

test("as contas viram linhas com o % livre, a cor pelo uso e a renovação dita pelo OpenUsage", () => {
  setLanguage("pt-BR");
  const view = cotasView(RESPOSTA, AGORA);
  assert.equal(view.estado, "ok");
  // A conta sem janelas some; as outras ficam na ordem do roteador.
  assert.deepEqual(
    view.contas.map((c) => [c.nome, c.instancia]),
    [
      ["Claude Code", "claudeAgent_exemplo"],
      ["Antigravity", "antigravity_exemplo"],
    ],
  );
  const [sessao, semana] = view.contas[0].linhas;
  assert.equal(sessao.rotulo, "5 horas");
  assert.equal(sessao.livrePct, 83);
  // Janela de 5 h sem data no OpenUsage: diz que não foi informada, não inventa um horário.
  assert.equal(sessao.renova, "OpenUsage não informou a renovação");
  // A semanal tem data: a renovação aparece com o dia e a hora.
  assert.match(semana.renova, /^Renova /);
  // 14 % livre é pouco: a cor é a do nível alto de uso (não a verde).
  assert.notEqual(semana.cor, sessao.cor);
  // A leitura de agora não avisa de velhice; a de 6 min avisa.
  assert.equal(sessao.velha, null);
  const [gemini] = view.contas[1].linhas;
  assert.equal(gemini.rotulo, "Gemini · Semana");
  assert.equal(gemini.velha, "Leitura antiga: há 6 min");
  assert.equal(gemini.livrePct, 4.3);
});

test("a renovação que já passou diz 'Reiniciando…' e um % fora de 0–100 é limitado, nunca apagado", () => {
  setLanguage("pt-BR");
  const view = cotasView(
    {
      estado: "ok",
      contas: [
        {
          provedor: "codex",
          instancia: "codex",
          janelas: [
            {
              janela: "weekly",
              livrePct: 150,
              atual: true,
              minutos: 0,
              renovaEm: "2026-12-14T10:00:00Z",
            },
            {
              janela: "session",
              livrePct: Number.NaN,
              atual: true,
              minutos: 0,
              renovaEm: null,
            },
          ],
        },
      ],
    },
    AGORA,
  );
  const linhas = view.contas[0].linhas;
  assert.equal(linhas.length, 1, "a janela sem número não vira linha");
  assert.equal(linhas[0].livrePct, 100);
  assert.equal(linhas[0].renova, "Reiniciando…");
});

test("os nomes do roteador viram nomes de tela; chave desconhecida passa como está", () => {
  setLanguage("pt-BR");
  assert.equal(nomeDoProvedor("claude"), "Claude Code");
  assert.equal(nomeDoProvedor("codex"), "Codex");
  assert.equal(nomeDoProvedor("outro"), "outro");
  assert.equal(rotuloDaJanela("session"), "5 horas");
  assert.equal(rotuloDaJanela("3p-weekly"), "Outros modelos · Semana");
  assert.equal(rotuloDaJanela("janela-nova"), "janela-nova");
});

test("a coluna de cotas desenha cada estado com um aviso, e as contas com as barras", (t) => {
  setLanguage("pt-BR");
  t.after(() => setLanguage("en"));
  const textoDe = (view) => cotasPane(view).textContent;

  assert.match(textoDe({ estado: "lendo" }), /Lendo o OpenUsage/);
  assert.match(textoDe({ estado: "ausente" }), /não está instalado/);
  assert.match(textoDe({ estado: "indisponivel" }), /não respondeu/);
  assert.match(textoDe({ estado: "vazio" }), /ainda não tem nenhuma conta/);
  // Nenhum estado sem dados mostra um percentual.
  for (const estado of ["lendo", "ausente", "indisponivel", "vazio"]) {
    assert.doesNotMatch(textoDe({ estado }), /\d\s?%/, estado);
  }

  const pane = cotasPane(cotasView(RESPOSTA, AGORA));
  assert.equal(pane.classList.contains("pn-cotas"), true);
  assert.match(pane.textContent, /Claude Code · claudeAgent_exemplo/);
  assert.match(pane.textContent, /83 % livre/);
  assert.match(pane.textContent, /14 % livre/);
  assert.match(pane.textContent, /4 % livre/, "4,3 % arredonda para 4 na tela");
});
