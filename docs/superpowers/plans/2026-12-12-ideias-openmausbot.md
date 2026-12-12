# Plano: ideias do OpenMausBot, primeira leva (L-MB1 a L-MB4 e L-MB9)

[Spec](../specs/2026-12-12-estudo-openmausbot.md). Um PR por item. L-MB1 a L-MB4 mexem nas falas, que só existem nos PRs do Lumen proativo (#147 a #152), então esses PRs saem empilhados sobre a branch do #152 (`claude/project-thread-gj3sdr-instrucao`); quando a pilha entrar na `main`, eles passam a mirar a `main`. A L-MB9 sai direto da `main`.

| PR | Item | Arquivos | Testes |
|---|---|---|---|
| 1 | L-MB1 e L-MB2 | `windows/src-tauri/src/falas.rs` (resumo por instrução no `Uso`, fim `sem_novidade`, `SYSTEM` pedindo JSON, `ler_resposta` com JSON) | `rustc --test` nas funções puras; Windows CI no resto |
| 2 | L-MB3 | `windows/src/core/falas.ts` (regra pura das tentativas), `windows/src/core/bom-dia.ts` (marca o dia só no fim que encerra) | `tests/falas.test.mjs` com relógio falso |
| 3 | L-MB4 | `windows/src/core/falas.ts` (`bomDia` com a linha das fontes sem leitura e a ação `reconectar`), `bom-dia.ts`/`views/fala.ts` (a ação abre os Ajustes) | `tests/falas.test.mjs` |
| 4 | L-MB9 | `windows/src-tauri/src/chat.rs` (`system_prompt_for`) | o teste do prompt em `chat.rs` |

Sem campo novo no `settings.json`. O `falas-instrucoes.json` ganha o campo `ultimos` (id → resumo) com padrão vazio, então o arquivo antigo continua válido; para voltar atrás basta ignorar o campo.

Teste real (fica no roadmap): uma semana com uma checagem com IA ligada, contando chamadas puladas por "sem novidade" e falas úteis; um bom dia com uma fonte desconectada; três perguntas no chat para conferir o tamanho das respostas.
