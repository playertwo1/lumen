# R07 · Paperclip (governança e responsabilidade)

- **Repositório:** https://github.com/paperclipai/paperclip
- **Descrição (página):** "The open-source app everyone uses to manage agents at work."
- **Licença:** MIT (rótulo e rodapé da página, E1; arquivo não lido).
- **Commit observado:** não visível (10.820 commits no total).
- **Nível geral:** **E1**. Estrelas (cerca de 124 mil) são só contexto, não prova de qualidade.

## O que a página declara (não verificado)

- Servidor Node auto-hospedável, com UI em React, para coordenar equipes de agentes.
- Organograma de agentes, metas, aprovações, limites de orçamento e rotinas agendadas.
- Suporta Claude Code, Codex, Cursor e Gemini CLI. Plugins.
- Instalação por `npx paperclipai onboard` ou `pnpm dev`.

## Lido e não lido

- **Lido:** página do repositório.
- **Não lido:** modelo de aprovação, orçamento, persistência, logs, adaptadores.

## Classificação

- **REJECT (integração como dependência):** o briefing exige que o Lumen não dependa de outro orquestrador.
- **DEFER:** governança leve (executor, auditor, aprovador, limite). É desejável, mas para MC09 ou depois.
- **REJECT (escopo):** organograma e orçamento de equipe são de empresa, não de uma pessoa com vários projetos.

## Pergunta central

Como trazer governança leve sem replicar uma estrutura empresarial? **Resposta preliminar:** campos `executor`, `reviewer` e `approval_policy` por tarefa, e um limite simples por projeto. Sem organograma.

## Recomendação

Não adotar nem integrar. O dono já tem interesse no Paperclip, então vale **uma conversa**, não um estudo de fork privado. O briefing proíbe estudar fork privado sem autorização.
