# 03 · Matriz comparativa

**Legenda:** `S` sim · `P` parcial · `N` não · `?` desconhecido (sem evidência, **não** é ausência). Cada célula traz o nível de evidência: E0 hipótese, E1 página ou README, E2 código lido. Para os projetos externos, quase tudo é **E1 ou E0**.

Colunas: Lumen (L) e os nove projetos R01–R09.

| Funcionalidade | Lumen | R01 Kanzo | R02 Gitdeck | R03 Vibe K. | R04 Kandev | R05 Agent Orch. | R06 Agent K. | R07 Paperclip | R08 AI Board | R09 Octocrab |
|---|---|---|---|---|---|---|---|---|---|---|
| GitHub e autenticação | S·E2 | N·E1 | S·E1 | P·E1 | P·E1 | S·E1 | ?·E0 | ?·E0 | P·E1 | S·E1 |
| Cache e paginação | ?·E0 | ?·E0 | P·E1 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | ?·E0 |
| Quadro kanban | S·E2 | S·E1 | P·E1 | S·E1 | S·E1 | P·E1 | S·E1 | P·E1 | S·E1 | N·E1 |
| Dependências entre tarefas | N·E2 | S·E1 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | N·E1 |
| Servidor MCP | P·E2 | S·E1 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | S·E1 | ?·E0 | ?·E0 | N·E1 |
| Autorização e aprovação | S·E2 | P·E1 | P·E1 | P·E1 | P·E1 | P·E1 | P·E1 | S·E1 | P·E1 | N·E1 |
| Reserva atômica | P·E2 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | S·E1 | ?·E0 | ?·E0 | N·E1 |
| Worktrees por tarefa | ?·E0 | ?·E0 | ?·E0 | S·E1 | S·E1 | S·E1 | ?·E0 | ?·E0 | S·E1 | N·E1 |
| Execução de agentes | S·E2 | P·E1 | N·E1 | S·E1 | S·E1 | S·E1 | N·E1 | S·E1 | S·E1 | N·E1 |
| Sessões e hooks | S·E2 | ?·E0 | ?·E0 | S·E1 | S·E1 | S·E1 | ?·E0 | S·E1 | ?·E0 | N·E1 |
| Checkpoints | P·E1 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | P·E1 | ?·E0 | ?·E0 | N·E1 |
| Handoff | P·E1 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | P·E1 | ?·E0 | ?·E0 | N·E1 |
| Workflows configuráveis | N·E2 | P·E1 | ?·E0 | ?·E0 | S·E1 | ?·E0 | ?·E0 | S·E1 | ?·E0 | N·E1 |
| CI e review | P·E2 | ?·E0 | S·E1 | S·E1 | S·E1 | S·E1 | ?·E0 | ?·E0 | P·E1 | S·E1 |
| Aprovação humana | S·E2 | P·E1 | ?·E0 | P·E1 | ?·E0 | ?·E0 | P·E1 | S·E1 | ?·E0 | N·E1 |
| Recuperação após falha | P·E2 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | P·E1 | ?·E0 | ?·E0 | ?·E0 | N·E1 |
| Windows | S·E1 | P·E1 | ?·E0 | S·E1 | P·E1 | S·E1 | ?·E0 | ?·E0 | ?·E0 | ?·E0 |
| Footprint | ?·E0 | ?·E1 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | ?·E0 | N·E1 |
| Maturidade (atividade) | S·E1 | P·E1 | P·E1 | N·E1 | S·E1 | S·E1 | N·E1 | S·E1 | P·E1 | S·E1 |
| Licença | MIT·E2 | AGPL·E2 | MIT·E1 | Apache·E1 | AGPL·E2 | Apache·E1 | MIT·E1 | MIT·E1 | MIT·E1 | MIT/Apache·E1 |

## Como ler

- **Coluna do Lumen:** foi lida no código do SHA `a266a8e7`, com exceção de "Windows" e "Maturidade", que vêm do STATE e do R00.
- **Footprint:** o único número é o do Kanzo (5 MB de RAM, 3 ms, Apple M4), que é **alegação**. Nenhum footprint foi medido aqui.
- **Maturidade:** contagem de commits e data da última atividade não entram; a página não mostra data nítida para a maioria. Contagem de estrelas não conta como prova.
- **Vibe Kanban:** a maturidade está marcada como `N` porque o projeto anuncia encerramento.
- **Agent Kanban:** `S` em reserva por MCP é **afirmação da página**, sem código lido. Atomicidade **não** verificada.

## O que a matriz mostra

1. O Lumen já tem **quase tudo o que é de GitHub e de sessão**. O que falta é o **motor de tarefas**: dependências, reserva, WIP e estados.
2. Nenhum dos nove tem evidência de **reserva atômica testada**. A linha de reserva é o maior ponto cego.
3. Os projetos com a funcionalidade de tarefas (Kanzo, Agent Kanban) são justamente os que trazem Docker, PostgreSQL ou AGPL.
4. A maioria das células `?` é de projetos que não foram lidos a fundo. Isso não significa que a funcionalidade não exista.
