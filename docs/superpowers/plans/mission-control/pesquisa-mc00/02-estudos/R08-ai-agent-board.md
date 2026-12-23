# R08 · AI Agent Board (UX de delegação)

- **Repositório:** https://github.com/DanWahlin/ai-agent-board
- **Descrição (página):** quadro kanban de arrastar e soltar que atribui tarefas a agentes de IA.
- **Licença:** MIT (rótulo da página, E1; arquivo não lido).
- **Commit observado:** não visível (240 commits no total).
- **Nível geral:** **E1**.

## O que a página declara (não verificado)

- **Mover uma tarefa para "In Progress" inicia um agente nela.** Esse é o ponto central.
- Vários backends: GitHub Copilot, Claude Code, OpenAI Codex, OpenCode, Hermes e OpenClaw.
- Progresso do agente aparece no quadro em tempo real. Tarefas relacionadas podem rodar em paralelo.
- Worktrees isoladas. Branch pode virar merge local ou PR.
- SQLite por padrão, PostgreSQL opcional. Autenticação por chave de API opcional.

## Lido e não lido

- **Lido:** página do repositório.
- **Não lido:** código de disparo, validação das ações da interface, permissões.

## Classificação

- **ADAPT_PATTERN:** progresso ao vivo no cartão, sem poluir a tela. Bate com a UX da seção 4.12.
- **REJECT (comportamento):** arrastar **não** pode iniciar execução. O briefing (seções 4.2 e 4.5) exige separar movimento visual de autorização. O AI Agent Board é o contraexemplo.
- **REJECT (base):** stack própria (React e Express).

## Pergunta central

Como delegar com poucos cliques sem confundir mudança de coluna com autorização? **Resposta:** mover coluna **nunca** autoriza. Delegar exige um botão de "Delegar", com executor e escopo mostrados, confirmados no clique.

## Recomendação

Não adotar. Usar como exemplo do que **evitar** (arrastar que executa) e como referência de progresso ao vivo.
