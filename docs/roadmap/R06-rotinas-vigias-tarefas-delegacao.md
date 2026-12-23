# R06 — Rotinas, vigias, tarefas e delegação

**Estado:** Em andamento. **Checkpoint:** CP-R06. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** rotinas, vigias, tarefas no chat e a delegação de código funcionam no uso real, com o piloto de cartões do OpenBot.
**Pré-requisito:** o app instalado com a 0.7.48 ou mais nova (J9 a J12); a 0.7.45 para o piloto OpenBot 01.

## Checklist

### Grupo (c): J9 a J12

- [ ] **J9, CP9 (0.7.48):** resumo do dia por 3 dias; vigia de CI com o `gh` logado; CPU com 3 vigias ligados; uma rotina real com horário; cliques de risco alto toda vez; prazo de 120 s com o modelo real. [Roteiro](../arquivadas/etapas/ajudante/J9-resumo-vigias.md), "Falta testar". `teste do dono`
- [ ] **Testar vigia (0.8.16)** `teste do dono`
- [ ] **Rotina por frase e Só planejar (0.8.16)** `teste do dono`
- [ ] **J10, CP10 (0.7.49):** "o que tenho amanhã?"; "me lembra de pagar a conta sexta e de comprar pão" (cartão com 2 itens, nada gravado sem clique); "marca X como feita"; Virar tarefa numa promessa da página Avisos; anexo de uma nota longa. [Roteiro](../arquivadas/etapas/ajudante/J10-tarefas-chat.md), "Falta testar". `teste do dono`
- [ ] **J11, CP11 (0.7.50) e J11.4 (na `main`):** pelo chat próprio, "corrige o bug X no projeto Y" (cartão com projeto e texto, clique, sessão aberta na pasta certa com o pedido idêntico), com Claude Code e com Codex; a escolha do `auto` bate com as cotas da ilha; pedir pelo celular ("1") sem texto cortado; a sessão delegada aparece no kanban e vai para Feito pelo hook; e a antiga 2B.6: cada CLI disponível (Claude Code, Codex, Antigravity, Hermes) abre na pasta certa com o prompt idêntico, com agente, versão e resultado registrados. [Roteiro](../arquivadas/etapas/ajudante/J11-delegar-codigo.md) `teste do dono`
- [ ] **Histórico local de agentes (0.7.39):** agrupamento, filtros combinados e navegação por teclado. `teste do dono`
- [ ] **J12, CP12 (0.7.50):** revisor de PR, triagem de issue e conserta CI; publicar um comentário de verdade (clique ou Autônomo num repositório ligado), lido de volta, com aviso no chat próprio; o PR em rascunho a partir do cartão (risco alto, clique toda vez). O POST real depende da [decisão da J12.0](R10-decisoes-do-dono.md). [Roteiro](../arquivadas/etapas/ajudante/J12-ajudantes-repositorio.md). Código na `main` (PR #469, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`

### Piloto OpenBot 01 (grupo d, 0.7.45)

- [ ] Com o Lumen fechado, pôr `"actionCardsPilot": true` no `settings.json`, abrir e conferir no Hub a página **Cartões de ação** (três cartões de CI fictícios, link só para o GitHub, os três cenários simulados com Permitir uma vez/Negar e recibo), com redução de movimento, teclado e zoom; com a opção em `false` o Hub fica igual. [Roteiro](../arquivadas/etapas/openbot-01-cartoes-de-acao.md) `teste do dono`

## Checkpoint CP-R06

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| CP9: resumo do dia por 3 dias, vigia de CI, rotina com horário e cliques de risco alto PASS | PENDENTE | |
| CP10: "o que tenho amanhã?", lembrete com cartão e "marca X como feita" PASS | PENDENTE | |
| CP11: pedido de correção abre a sessão certa no Claude Code e no Codex, com o prompt idêntico | PENDENTE | |
| CP12: comentário real publicado e lido de volta; PR em rascunho só depois da decisão J12.0 | PENDENTE | |
| Piloto OpenBot 01: cartões no Hub com a flag ligada, e igual com a flag desligada | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
