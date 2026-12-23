# 08 · Decisões pendentes e riscos

## Decisões do dono antes da MC01

| # | Decisão | Recomendação | Por quê |
|---|---|---|---|
| D1 | Aprovar o piloto MC01–MC02 (só leitura) como próximo passo? | **sim** | menor recorte útil, sem escrita remota |
| D2 | Qual repositório será o piloto? | o dono escolhe | o piloto é com **um** repositório |
| D3 | Manter `gh` como único adaptador GitHub no MVP? | **sim** | já funciona; sem lacuna comprovada para octocrab |
| D4 | Fim de sessão delegada deve levar o cartão a "Aguardando aceite" (ou "Revisão") em vez de "Feito"? | **sim, com migração sem regressão** | briefing seção 4.10; hoje `encerrar` leva a "Feito" |
| D5 | Confirmar: código AGPL (Kanzo, Kandev) não entra no Lumen MIT; só conceito | **sim** | licença |
| D6 | Onde este pacote fica: no repositório público (como está agora) ou fora dele, como o `prompt-claude.md` pede? | **fora do repositório público** | o repositório é público; o pacote descreve o ambiente e o plano do dono |
| D7 | Reconciliar o STATE-FORK com o R00 sobre a 0.9.5 (publicada ou não) | o dono confirma o fato; depois corrige-se o documento | evidência: tag local `windows-v0.9.5` e R00 dizem publicada |
| D8 | Aprovar as métricas da pergunta 10 para MC01–MC02 | ver resposta 10 abaixo | medir sem incentivo ruim |
| D9 | Quando reavaliar: depois de MC02 ou quando? | depois de MC02, com uso real de pelo menos uma semana | evita decidir por teoria |

## Respostas às dez perguntas da seção 8 do briefing

1. **Menor delta para o dashboard GitHub e o Kanban técnico?** O dashboard: `github_conta.rs`, `github.rs`, `github_prs.rs`, `integrations.rs` e `aba-github.ts` já existem. Falta paginação, deduplicação e cache por conta (MC01–MC02). O Kanban técnico é trabalho novo; os quadros atuais não servem diretamente.
2. **Kanzo ou Agent Kanban como motor?** Nenhum, por enquanto. Ambos têm conceito útil (dependência, reserva humana, contrato MCP), mas nenhum foi verificado por código, e ambos trazem AGPL ou Docker e PostgreSQL. Decidir só depois de ler o código de reserva.
3. **GitHub CLI, Octocrab ou API direta?** `gh` e `reqwest` no MVP. Mudar só se o dono aprovar um GitHub App ou webhooks (MC11).
4. **Persistência e sync?** Arquivos JSON com escrita atômica, como hoje. Sync já existe em `tasks/sync.rs`. Sem SQLite até MC07 justificar.
5. **Claim atômico sem dois escritores, mesmo se o agente ignorar o protocolo?** O protocolo sozinho não basta. A proteção real é a checagem de lease e fencing **no servidor**, e a reserva da worktree. Não resolvido: um processo que escreve direto no disco contorna qualquer MCP. Exige desenho próprio em MC07, com teste de corrida.
6. **Como adaptar J11.4 para não confundir fim de sessão com conclusão?** Trocar o destino do `SessionEnd` de "Feito" para um estado de aceite pendente, sem mexer em tarefas pessoais. Depende de D4. Política por tipo de tarefa a definir em MC04.
7. **Fluxo mínimo de approval gate e auditoria? Quais ações do GitHub são só humanas?** Mínimo: pedido de aprovação, decisão por clique, registro redigido. Só humanas: merge, aprovação de PR, fechamento de issue, push na main, publicação de release. Essas são as regras do AGENTS.md.
8. **Quais funcionalidades externas são úteis, redundantes ou descartáveis?** Úteis como conceito: limite de tentativas (R05), contrato MCP mínimo (R06), indicadores de saúde (R02). Redundantes: motor de tarefa separado, quadro próprio. Descartáveis: IDE embutida (R04), organograma (R07), arrastar que executa (R08), stack Docker ou PostgreSQL (R06).
9. **Sequência de PRs e decisões que o dono precisa tomar antes de começar?** PR de MC01, depois PR de MC02, pausa para uso. Decisões: D1 a D4 antes da MC01; D4 pode ir antes da MC03.
10. **Como medir sucesso sem incentivo ruim?** Sugestão para aprovar: tempo até triagem de um PR; número de itens que passaram sem atenção e depois precisaram; idade de PR aberto; requisições ao GitHub por hora e carga em ociosidade. **Não** usar número de PRs abertas como medida de produtividade.

## Riscos

| Risco | Probabilidade | Impacto | Mitigação |
|---|---|---|---|
| Limite de taxa do GitHub quebra a triagem | média | médio | cache com TTL, backoff, dado antigo marcado |
| J11.4 mal interpretado como entrega | alta, já ocorre | alto | D4 e documento de regra antes de MC03 |
| Escopo cresce para MC03 sem decisão | média | alto | gate por decisão, não por cronograma |
| Projeto externo adotado por engano | baixa | alto | licenças e status registrados em [04](04-licencas-seguranca-e-dependencias.md) |
| Dados de repositório privado no cache | média | alto | cache por conta, apagado ao trocar de conta |
| Documentação divergente (STATE vs R00) | alta, já ocorre | médio | D7; corrigir sob pedido |
| Parecer baseado em E1 tomado como E2 | média | alto | níveis de evidência em todo o pacote; "não verificado" marcado |

## O que este parecer não resolve

- A atomicidade real de reserva em qualquer dos nove projetos.
- O footprint real de qualquer projeto no Windows.
- A compatibilidade de Octocrab com o Tauri 2 deste projeto.
- A qualidade do J11.4 e do J12 em uso real (ambos com teste real pendente).
