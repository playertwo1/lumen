# R02 · Gitdeck (referência do centro GitHub)

- **Repositório:** https://github.com/debba/gitdeck
- **Descrição (página):** "Open-source Git dashboard for GitHub, GitLab, and Forgejo."
- **Licença:** MIT (rótulo da página, E1; arquivo não lido).
- **Commit observado:** não visível na página (218 commits no total).
- **Nível geral:** **E1**.

## O que a página declara (não verificado)

- Painel local com repositórios, issues e PRs entre repositórios, saúde do repositório, alertas de segurança, resumo diário e quadro kanban.
- Backend em Node guarda os tokens; frontend em React. Entrada por OAuth Device Flow.
- Roda por npm ou Docker. O README diz que o projeto é **inicial**.

## Lido e não lido

- **Lido:** página do repositório.
- **Não lido:** código, cache, paginação, GraphQL ou REST, rate limits, ETags.

## Classificação

- **ADAPT_PATTERN:** indicadores separados ("sem checks" não é "saudável"; "dados antigos" com hora). Isso bate com o briefing, seção 4.1.
- **REJECT (base):** a stack Node com backend próprio seria uma segunda plataforma ao lado do Lumen. O briefing proíbe isso.

## Pergunta central

Como oferecer visão global sem centenas de requisições a cada atualização? **Não verificado.** A resposta precisa vir de medição no MC01, com ETag e cache por conta.

## Recomendação

Usar só como **referência de indicadores e layout**. Não adotar código nem stack.
