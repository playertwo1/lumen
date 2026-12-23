# R03 · Vibe Kanban (workspaces e execução paralela)

- **Repositório:** https://github.com/BloopAI/vibe-kanban
- **Descrição (página):** "Get 10X more out of Claude Code, Codex or any coding agent."
- **Licença:** Apache-2.0 (rótulo da página, E1; arquivo não lido).
- **Commit observado:** não visível (2.113 commits no total).
- **Nível geral:** **E1**.

## Alerta de manutenção

O README diz **"Vibe Kanban is sunsetting"** e aponta para um anúncio de encerramento. Não encontrei indicação de arquivamento na página. **Projeto em descontinuação.** Não deve virar dependência.

## O que a página declara (não verificado)

- Cada workspace tem branch, terminal e servidor próprios.
- Revisão de diff, comentários em linha para o agente, criação e merge de PR.
- Suporte a mais de dez agentes de código.

## Lido e não lido

- **Lido:** página do repositório e README (via página).
- **Não lido:** código Rust, adaptadores de agente, limpeza de worktree, comportamento no Windows.

## Classificação

- **REJECT (dependência):** projeto em encerramento.
- **ADAPT_PATTERN:** um workspace isolado por execução, com branch própria e checagem de `git status` antes. Isso já é o que o briefing pede (seção 4.8). O Lumen deve reaproveitar seus próprios launchers.
- **DEFER:** comparação de limpeza de worktree no Windows, se o MC05 for aprovado.

## Pergunta central

Como isolar cada execução sem uma segunda plataforma de sessões? **Respondida em parte pelo conceito de worktree por tarefa.** Não verificada no código.

## Recomendação

Não adotar. Guardar só o padrão de workspace isolado, sem copiar código.
