# R05 · Agent Orchestrator (supervisão de agentes e PRs)

- **Repositório:** https://github.com/OrchestratorInc/agent-orchestrator
- **Descrição (página):** "Plan, run and supervise fleets of agents from task to merged PR."
- **Licença:** Apache-2.0 (rótulo da página, E1; arquivo não lido).
- **Commit observado:** não visível (5.954 commits no total).
- **Nível geral:** **E1**.

## O que a página declara (não verificado)

- App de desktop para macOS, Windows e Linux, com apps companheiros para iPhone e Android.
- Um agente orquestrador divide o pedido e abre um worker por pedaço. Cada tarefa tem agente, branch e worktree.
- Falha de CI, comentário de review e conflito de merge são **devolvidos ao worker dono da branch**.
- Um agente revisor lê PRs. Suporta 45 agentes.
- Telemetria de uso opcional, desligável nas configurações.

## Lido e não lido

- **Lido:** página do repositório.
- **Não lido:** máquina de estados das sessões, limites de tentativas, timeouts, cancelamento, proteção contra loop.

## Classificação

- **ADAPT_PATTERN:** reação a CI falho com **limite de tentativas**. Sem limite, vira loop de correção. O briefing, seção 4.7, exige o limite.
- **DEFER:** supervisão completa com worker por tarefa. É uma segunda plataforma de agentes, contra o princípio do briefing.
- **REJECT (conceito de merge automático):** a página não fala disso, mas qualquer uso desse padrão contraria o AGENTS.md do Lumen.

## Pergunta central

Como supervisionar sem loop infinito nem merge automático? **Resposta preliminar:** limite de tentativas por evento, sem merge automático, e intervenção do dono ao esgotar. **Não verificado** no código deles.

## Recomendação

Não adotar. Guardar a ideia de **limite de tentativas** para o MC06.
