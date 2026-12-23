# R01 · Kanzo (candidato a motor de tarefas)

- **Repositório:** https://github.com/emanuele-em/kanzo
- **Descrição (página):** "Self-hosted, sharable kanban for humans and agents."
- **Licença:** AGPL-3.0. Verificada no arquivo LICENSE (F4, E2 para licença).
- **Commit observado:** `c218e89` (17/12/2026, na página de commits; E1).
- **Atividade:** 392 commits; 1,5 mil estrelas (só contexto). Releases não visíveis na página.
- **Nível geral:** **E1**. Código não lido.

## O que a página declara (não verificado)

- Quadro local, com MCP, tarefas reservadas para humanos, dependência "espera por" (`waits on`), coluna de backlog, fila de eventos para scripts.
- Vários computadores podem entrar no mesmo quadro ao vivo, ou manter o quadro sincronizado por um repositório git privado.
- SQLite para os dados.
- Footprint: 5 MB de RAM ociosa e 3 ms de inicialização, medidos em Apple M4. **Alegação do mantenedor, não medida aqui.**

## Lido e não lido

- **Lido:** a página do repositório, a página de commits e o arquivo LICENSE.
- **Não lido:** código, schemas MCP, migrações, transações, testes de reserva.

## Classificação

- **ADAPT_PATTERN:** modelo de dependência "espera por" com rejeição de ciclo; reserva de tarefa por humano. Só como conceito.
- **REJECT (código):** AGPL-3.0 não se incorpora ao Lumen MIT sem decisão de licença.
- **DEFER:** comparação com o motor de tarefas, depois de MC03 ter sido decidido.

## Pergunta central do briefing

O Lumen pode implementar de forma mais robusta o que o Kanzo promete (reserva, lease, recuperação)? **Não verificado.** A reserva do Kanzo não foi testada, e o Lumen não tem reserva de tarefa hoje.

## Recomendação

Usar como **referência conceitual** para dependências e reserva humana. Nada de copiar código.
