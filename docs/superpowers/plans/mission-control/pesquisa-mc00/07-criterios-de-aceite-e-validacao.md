# 07 · Critérios de aceite e validação

**Estado geral:** nenhum teste foi executado nesta rodada. Tudo abaixo é **NOT_RUN** ou **NOT_VERIFIED**, exceto onde marcado como `N/A`.

## 1. Gate de conclusão da MC00 (nove critérios do briefing)

| # | Critério | Situação | Justificativa |
|---|---|---|---|
| 1 | Os nove repositórios estudados, ou marcados como inacessíveis com tentativa documentada | **PARCIAL** | estudo de página e licença; nenhum código lido. A API respondeu 403; a tentativa está em [09](09-registro-de-evidencias.md) |
| 2 | Linha de base do Lumen inventariada, com diferenças entre documentação, código, release e teste | **PARCIAL** | inventário feito e divergências registradas ([01](01-baseline-lumen.md)); testes não rodados |
| 3 | Referências ancoradas em commits, com licenças verificadas | **PARCIAL** | licença verificada em arquivo para 2 projetos e em página para 7; SHA observado só para Kanzo, em forma curta |
| 4 | Comparação explícita das alternativas e lista de descartados | **CUMPRIDO** | [03](03-matriz-comparativa.md) e [05](05-arquitetura-recomendada.md) |
| 5 | Cada ideia do briefing avaliada (aceitar, adaptar, adiar, rejeitar) | **CUMPRIDO** | tabela de [05](05-arquitetura-recomendada.md), seções 4.1 a 4.12 |
| 6 | Arquitetura proposta e plano incremental, com autorização, concorrência, segurança, UX e qualidade | **CUMPRIDO** | [05](05-arquitetura-recomendada.md) e [06](06-roadmap-e-propostas-de-pr.md); concorrência só em desenho |
| 7 | Cenários PASS e FAIL e plano de testes, com NOT_RUN sinalizado | **CUMPRIDO** | este arquivo, seções 2 e 3 |
| 8 | Próxima ação com escopo pequeno e decisões do dono destacadas | **CUMPRIDO** | [00](00-resumo-executivo.md) e [08](08-decisoes-pendentes-e-riscos.md) |
| 9 | Nenhum código do Lumen alterado, nenhuma PR, push, merge ou release | **CUMPRIDO** | só arquivos de documento na worktree; sem push |

**Resultado do gate:** **não fechado.** Critérios 1, 2 e 3 estão parciais. A caixa da MC00 no R18 fica **aberta**. Para fechar, falta ler o código dos nove projetos (ou marcar explicitamente como inacessível os que não forem lidos) e fixar o SHA de cada um.

## 2. Cenários de aceite para MC01 e MC02

Matriz da seção 7 do briefing, reduzida ao recorte do piloto. Os demais cenários ficam para as fases seguintes.

| Cenário | Esperado | Situação |
|---|---|---|
| Conta GitHub desconectada | estado explicativo, sem vazamento, sem ação | NOT_RUN |
| Mais de uma página de repositórios ou PRs | todos os itens, sem duplicação ou truncamento | NOT_RUN |
| Limite de taxa ou API indisponível | backoff, dado antigo marcado, nenhuma falsa saúde | NOT_RUN |
| PR fechada sem merge, merged, draft | estados distintos após atualização | NOT_RUN |
| CI pendente, ausente, falho ou desconhecido | nunca marcar como aprovado; mostrar motivo | NOT_RUN |
| Conteúdo externo pede para ignorar política | tratado como dado | NOT_RUN |
| Ilha escondida, vigias desligados | zero polling | NOT_RUN |
| Troca de conta | dado da conta anterior sai da tela na hora | NOT_RUN |
| Repositório perde autorização | some da lista imediatamente | NOT_RUN |
| Migração e rollback | apagar só o cache novo; nada existente muda | NOT_RUN |

**Cenários de fases seguintes** (claim concorrente, lease perdido, worktree com alteração do dono, handoff, hook de fim de sessão, merge não autorizado, UI com teclado e escala 125–150%): **N/A** nesta fase, pois o recorte não inclui essas funções.

## 3. Cenários para validação futura (MC04 a MC07)

Estes ficam **NOT_RUN** e só se aplicam se o dono aprovar as fases:

- Dois `claim_task` simultâneos: uma reserva válida, o segundo recebe conflito determinístico.
- Agente perde o lease: operações antigas são rejeitadas.
- Reinício do app ou do Windows durante execução: estado recuperável, sem duplicar trabalho.
- Fim de sessão com aceite pendente: tarefa continua em revisão.
- Pedido de merge não autorizado: negado, sem alteração remota.

## 4. Revisão de legibilidade (fechamento.md)

O `fechamento.md` pede cinco rodadas do Impeccable (critique, polish, layout, typeset, animate) e registro por rodada. Este pacote é **documento de pesquisa**, sem interface. Registro:

| Rodada | Situação | Observação |
|---|---|---|
| critique | feita **manualmente**, sem a skill Impeccable (**NOT_RUN** para a skill) | achado principal: a matriz em [03](03-matriz-comparativa.md) é larga; a leitura é feita por linha, e a legenda está no topo |
| polish | feita manualmente | corrigidos: erro de digitação em R06 e frase confusa em R06 e R01 |
| layout | **N/A** | não há tela |
| typeset | feita manualmente | conferidos acentos, termos técnicos e legendas de nível (E0–E4) |
| animate | **N/A** | não há movimento |

**Navegação entre decisão e fonte:** o resumo ([00](00-resumo-executivo.md)) aponta para cada parte, e cada ficha de estudo traz "Lido e não lido".

## 5. Comandos de validação do Lumen

Nenhum comando foi executado nesta rodada, pois o escopo é documento. Os comandos aplicáveis a código estão listados em [06](06-roadmap-e-propostas-de-pr.md) (MC01 e MC02) e no `AGENTS.md`. **NOT_RUN.**
