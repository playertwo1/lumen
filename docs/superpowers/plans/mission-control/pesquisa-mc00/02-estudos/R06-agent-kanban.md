# R06 · Agent Kanban (protocolo compartilhado)

- **Repositório:** https://github.com/graywrk/agent-kanban
- **Descrição (página):** "AI-native kanban board where agents pull tasks via MCP."
- **Licença:** MIT (rótulo da página, E1; arquivo não lido).
- **Commit observado:** não visível (85 commits no total).
- **Nível geral:** **E1**.

## O que a página declara (não verificado)

- Quadro auto-hospedado que agentes consultam por MCP para **encontrar e reservar** tarefas.
- Não lança nem dirige agentes: o agente pega a tarefa quando está pronto.
- Atualizações de progresso, comentários de acompanhamento e diffs de revisão.
- Stack: FastAPI, PostgreSQL e React, em imagem Docker.
- Humanos entram com usuário e senha. Agentes usam token bearer ligado a um agente nomeado.

## Lido e não lido

- **Lido:** página do repositório.
- **Não lido:** contrato MCP, persistência, atomicidade da reserva, testes de corrida.

## Classificação

- **ADAPT_PATTERN:** o **contrato MCP mínimo** (listar, reservar, atualizar, pedir revisão, pedir aprovação). Isso bate com a tabela da seção 4.6 do briefing.
- **REJECT (stack):** Docker e PostgreSQL vão contra o briefing ("não exigir Docker, PostgreSQL, serviços cloud").
- **REJECT (motor):** sem evidência de atomicidade da reserva, não recomendo nenhum dos dois (este ou o Kanzo) como motor. A comparação direta fica para depois, com código lido (ver [08](../08-decisoes-pendentes-e-riscos.md), pergunta 2).

## Pergunta central

Qual é o menor contrato MCP que entrega valor? **Resposta preliminar:** `list_tasks`, `get_task`, `claim_task` com versão, `update_progress`, `request_review`, `request_approval`. Sem `handoff` e sem API ampla no MVP.

## Recomendação

Não adotar. Usar o **desenho do contrato** como referência para MC07, quando o dono aprovar MCP.
