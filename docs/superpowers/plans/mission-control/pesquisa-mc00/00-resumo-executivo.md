# MC00 · Resumo executivo (pesquisa e parecer do Mission Control)

**Estado:** parecer **parcial**, aguardando decisão do dono. Nada foi implementado.
**Base:** Lumen, branch `docs/r09-mc00`, commit `a266a8e7` (consulta em 23/12/2026).
**Índice do pacote:** [01](01-baseline-lumen.md) · [02 estudos](02-estudos/) · [03](03-matriz-comparativa.md) · [04](04-licencas-seguranca-e-dependencias.md) · [05](05-arquitetura-recomendada.md) · [06](06-roadmap-e-propostas-de-pr.md) · [07](07-criterios-de-aceite-e-validacao.md) · [08](08-decisoes-pendentes-e-riscos.md) · [09](09-registro-de-evidencias.md)

## Em uma frase

Vale começar pela **triagem de PRs e issues só de leitura** (MC01 e MC02), reaproveitando o que o Lumen já tem. Não vale adotar nenhum dos nove projetos como base, nem criar um motor de tarefas, um servidor MCP novo ou um banco de dados antes de o dono decidir.

## O que o Lumen já tem e pode reaproveitar

- **Conta GitHub pela `gh` já logada.** O token é lido na hora de cada uso e não fica em disco. ([github_conta.rs](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/github_conta.rs#L1-L6))
- **Escrita no GitHub separada da leitura**, com aprovação. ([github_drafts.rs](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/github_drafts.rs#L1-L2))
- **Pollers de CI e PR** com intervalos definidos, e interpretação de CI e review. ([integrations.rs](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/integrations.rs#L118-L175), [github.rs](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/github.rs#L1-L4))
- **Lista de PRs só de leitura** no Hub, com "Pedir a um agente" só no clique. ([github_prs.rs](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/github_prs.rs#L1-L6))
- **Quadro de sessões delegadas (J11.4)** e **quadro de conversas** com colunas, arrastar e desfazer.
- **Servidor MCP local** em loopback com token, já existente. ([mochi/mcp_server.rs](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/mochi/mcp_server.rs#L1-L6))
- **Escrita atômica de decisão** em cartão de uso único, sob mutex. Hoje é simulada. ([action_cards.rs](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/action_cards.rs#L451))
- **Gravação atômica de arquivo** para estado local (`todo.json`). ([tasks/store.rs](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/tasks/store.rs#L907-L917))

## O que não existe no Lumen (verificado no código)

- Motor de tarefas com estados (Backlog, Pronto, Executando, Revisão, Bloqueado, Concluído). As tarefas hoje são agrupadas só por data. ([tasks/model.rs](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/tasks/model.rs#L380-L389))
- Dependências entre tarefas, limite de trabalho em andamento (WIP) e reserva com lease ou fencing.
- Ferramentas MCP de domínio para tarefas (`claim_task`, `heartbeat` etc.).
- Dependência de SQLite ou de octocrab. Nenhum dos dois está no `Cargo.lock`.

## Achado que contradiz o briefing

Quando uma sessão delegada termina, o cartão vai para **"Feito"**. ([delegar_quadro.rs, `encerrar`](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/delegar_quadro.rs#L154-L162)). O briefing (seção 4.10) exige que fim de sessão **não** signifique entrega. Corrigir isso muda um comportamento já publicado (J11.4) e precisa de decisão do dono.

## Recomendação

1. **Aprovar MC01 e MC02 como piloto de leitura.** Inventário de repositórios autorizados, PRs e issues com paginação, cache com hora da última atualização e triagem por indicadores determinísticos. Porte M em cada etapa. Sem nenhuma escrita no GitHub.
2. **Não adotar nenhum dos nove projetos como base de código.**
   - Kanzo e Kandev são AGPL-3.0: só se estuda o conceito.
   - Vibe Kanban anuncia o encerramento.
   - Agent Kanban exige Docker e PostgreSQL, contra o briefing.
   - Paperclip é governança empresarial, mais do que o dono precisa.
   - AI Agent Board inicia um agente ao arrastar o cartão, o que o briefing proíbe.
   - Gitdeck e Agent Orchestrator trazem outra stack ou outra plataforma.
3. **Manter `gh` como único adaptador GitHub no MVP.** Não incluir octocrab agora.
4. **Parar em MC02** e medir o valor antes de MC03 em diante. MC06 exige motor de tarefas, reserva e gates, que são o caminho caro.

## Decisões que o dono precisa tomar antes da MC01

Lista completa e justificativas em [08](08-decisoes-pendentes-e-riscos.md). Resumo:

- **D1.** Aprovar o piloto MC01–MC02 (leitura apenas) como próximo passo.
- **D2.** Escolher o repositório piloto.
- **D3.** Confirmar `gh` como único adaptador GitHub no MVP.
- **D4.** Decidir se o fim de sessão deve levar o cartão para "Aguardando aceite" em vez de "Feito".
- **D5.** Confirmar que código AGPL não entra no Lumen (só conceito).
- **D6.** Confirmar onde este pacote fica: no repositório público ou fora dele, como o `prompt-claude.md` pede.
- **D7.** Reconciliar o STATE-FORK com o R00 sobre a publicação da 0.9.5.

## O que não foi feito (leia antes de confiar no parecer)

- **Não li o código dos nove projetos.** O estudo usou páginas públicas do GitHub e, em dois casos, o arquivo de licença. Isso é evidência **E1**, não E2 nem E3. Não cloneei nada, não executei nada e não medi footprint ou latência.
- **A API do GitHub respondeu 403** para os nove repositórios. Usei as páginas HTML públicas.
- **Não compilei nem rodei testes do Lumen.** Os testes citados nos arquivos Rust não foram executados.
- **O gate de conclusão da MC00 não fechou.** Os itens 1, 2 e 3 ficaram parciais (ver [07](07-criterios-de-aceite-e-validacao.md)). Por isso a caixa da MC00 no R18 continua **aberta**.
- **Revisão de legibilidade** (fechamento.md): feita manualmente, sem a skill Impeccable. Detalhes em [07](07-criterios-de-aceite-e-validacao.md).
