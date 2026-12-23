# R04 · Kandev (referência de workflows)

- **Repositório:** https://github.com/kdlbs/kandev
- **Descrição (página):** "AI Kanban & Development Environment."
- **Licença:** AGPL-3.0. Verificada no arquivo LICENSE (F5, E2 para licença).
- **Commit observado:** não visível (5.034 commits no total).
- **Nível geral:** **E1** (licença em E2).

## O que a página declara (não verificado)

- Quadro kanban com vários agentes em tarefas diferentes, usando worktrees para evitar conflito.
- Roda local, em Docker, por SSH ou em Kubernetes.
- Tem editor de código, terminal e revisão de diff embutidos, e pode abrir PRs.
- Auto-hospedável, sem telemetria. Instalação por Homebrew, Scoop, npm ou código-fonte.

## Lido e não lido

- **Lido:** página e arquivo LICENSE.
- **Não lido:** modelo de workflow, gates, retries, approvals, contratos internos.

## Classificação

- **REJECT (escopo):** IDE embutida e execução em Kubernetes ou SSH estão fora do briefing (seção 4 e 5, "não é IDE").
- **REJECT (código):** AGPL-3.0.
- **ADAPT_PATTERN:** só a ideia de gate com critério de revisão explícito, já coberta por MC06.

## Pergunta central

Quais gates são essenciais para um desenvolvedor só? **Resposta preliminar:** poucos. Aprovação humana antes do merge, CI verde ou pendência explícita, e "fim de sessão não é entrega". O resto é excesso para o MVP.

## Recomendação

Não adotar. Usar só como conferência de escopo: o que **não** trazer.
