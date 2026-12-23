# R09 · Octocrab (decisão de integração GitHub)

- **Repositório:** https://github.com/XAMPPRocky/octocrab
- **Descrição (página):** "A modern, extensible GitHub API Client for Rust."
- **Licença:** MIT e Apache-2.0 (a página lista os arquivos LICENCE-MIT e LICENCE-APACHE; E1).
- **Commit observado:** não visível (818 commits no total).
- **Nível geral:** **E1**.

## O que a página declara (não verificado)

- Cliente tipado de alto nível para repositórios, issues, PRs e Actions.
- Cliente HTTP de baixo nível para endpoints que a API tipada não cobre, reutilizando a autenticação.
- Estruturas tipadas de webhook. Feature flags para JWT e TLS.

## Comparação com o que o Lumen já tem

| Critério | Lumen hoje | Octocrab |
|---|---|---|
| Autenticação | `gh` já logada, token na hora | token próprio ou GitHub App |
| HTTP | `reqwest` com rustls | também HTTP, com TLS por feature |
| Dependência nova | não | sim, com árvore própria |
| Paginação, GraphQL, checks | parcial, em código próprio (não lido a fundo) | tipado, **não testado aqui** |
| Manutenção | — | **não verificada** (MSRV, datas de release) |

## Lido e não lido

- **Lido:** página do repositório.
- **Não lido:** código, MSRV, lista de dependências TLS, histórico de releases, compatibilidade com Tauri 2. **NOT_VERIFIED.**

## Classificação

- **DEFER:** para um futuro GitHub App ou webhooks (MC11).
- **REJECT para o MVP:** o briefing diz para **não** introduzir só porque é Rust. Não há lacuna comprovada que o `gh` mais o `reqwest` não cubra no recorte MC01–MC02.

## Pergunta central

Manter `gh` como único adaptador no MVP? **Recomendação: sim.** Lacuna que justificaria Octocrab: necessidade de GitHub App ou de webhooks. Nenhuma foi aprovada.

## Recomendação

Manter `gh` e `reqwest`. Reavaliar só se o dono aprovar GitHub App (MC11).
