# 05 · Arquitetura recomendada

## Princípio

Evoluir o que o Lumen já tem. Não criar uma segunda plataforma de agentes, nem um banco novo, nem um servidor. Cada fase começa só quando a anterior foi usada pelo dono.

## Recorte do MVP (MC01 e MC02)

**Só leitura. Nenhuma escrita no GitHub.**

```mermaid
flowchart LR
    UI[Hub: aba GitHub] --> CMD[Comandos Tauri]
    CMD --> CONTA[github_conta.rs: conta via gh]
    CMD --> LER[github.rs e github_prs.rs: leitura]
    LER --> API[GitHub REST via gh e reqwest]
    LER --> CACHE[Cache por conta, JSON, escrita atômica]
    CACHE --> UI
    INT[integrations.rs: pollers atuais] -.->|só com a vista aberta| LER
```

- **Fontes de verdade:** GitHub para repositórios, PRs, issues e checks. Lumen só para favoritos e prioridade local.
- **Cache:** arquivo JSON separado por conta, com hora da última atualização. Escrita atômica, como `tasks/store.rs`. Sem banco novo.
- **Autorização:** só leitura. Repositório fora da autorização some da tela na hora (MC01, fatia 3).
- **Estados visíveis:** conta desconectada, API indisponível, limite de taxa, dado antigo, e **sem checks** como estado próprio, nunca como "saudável".
- **Polling:** nenhum quando a ilha está escondida e nenhum vigia está ligado (regra de CPU do AGENTS.md).

## Além do MVP (hipóteses, não aprovadas)

| Fase | Componente novo | Fonte de verdade | Pré-requisito |
|---|---|---|---|
| MC03 | Quadro técnico com sete colunas | Lumen (estado local) | MC02 usado pelo dono |
| MC04 | Contrato de tarefa, dependências em DAG, reserva persistente | Lumen | MC03 e decisão D-motor |
| MC05 | Delegação manual com workspace isolado, reaproveitando launchers | Lumen e Git | MC04 |
| MC06 | Gates de qualidade e vínculo PR e CI | GitHub para PR e CI; Lumen para aceite | MC02 e MC05 |
| MC07 | MCP de domínio, claim com lease e fencing | Lumen | MC04 a MC06 |

## Modelo de estado (esboço para MC03 e depois)

- **Estado visual** da tarefa (coluna) e **estado de execução** são campos separados. Mover a coluna nunca inicia nada.
- **Fim de sessão** atualiza o estado de execução, mas não marca a tarefa como entregue (ver D4 em [08](08-decisoes-pendentes-e-riscos.md)).
- **Concluído** exige critério de aceite cumprido e evidência. **Cancelado** e **Arquivado** são terminais distintos de concluído.
- **Dependências:** DAG, com rejeição de ciclo e de auto-dependência na hora de salvar.

## Persistência

- Local, em arquivos JSON com escrita atômica, como hoje em `tasks/store.rs`.
- **Sem SQLite nesta fase.** Só se a concorrência de MC07 exigir, com justificativa de backup e migração.
- **Sem duplicar** tarefas pessoais, sessões ou objetos GitHub. Objetos do GitHub entram por referência (repositório, número, ID estável).
- Sync com a Segunda Mente: o motor de sync já existe (`tasks/sync.rs`). Não criar outro.

## Contratos

- **MVP:** só comandos de leitura do Hub. Sem MCP novo.
- **MC07:** MCP de domínio sobre o servidor loopback existente (`mochi/mcp_server.rs`), com token e escopo por projeto. A lista de ferramentas é fixa e recusa qualquer outra antes de chegar ao transporte, como o cliente do Orbit faz.
- **Ferramentas candidatas:** `list_projects`, `get_project_rules`, `list_tasks`, `get_task`, `next_task` (sugestão, não reserva), `claim_task` (com versão e lease), `heartbeat`, `update_progress`, `save_checkpoint`, `request_review`, `report_failure`, `request_approval`. **Sem shell genérico.** `handoff_task` só em MC08.

## Segurança

- Menor privilégio por repositório e por ação. Leitura por padrão.
- Texto de PR, issue, CI e resposta MCP é **dado**. Não altera política nem escolhe alvo.
- Token nunca vai para o frontend, para o modelo ou para outro agente.
- Operação irreversível ou remota exige confirmação explícita e verificação depois.

## Alternativas rejeitadas

| Alternativa | Por que foi rejeitada |
|---|---|
| Adotar Kanzo como motor | AGPL-3.0; SQLite e servidor próprios; vira segunda plataforma |
| Adotar Agent Kanban como motor | Docker e PostgreSQL; contra o briefing |
| Adotar Vibe Kanban | projeto em encerramento |
| Adotar Kandev ou Agent Orchestrator | IDE e supervisão completa; escopo muito maior que o pedido |
| Adotar Paperclip ou integrar | dependência de outro orquestrador; governança empresarial |
| Usar Gitdeck como base | stack Node e backend próprio |
| Octocrab no MVP | sem lacuna comprovada; mais dependências |
| Motor de tarefa com SQLite agora | sem necessidade demonstrada antes de MC07 |
| Arrastar para executar (AI Agent Board) | viola a separação entre visual e autorização |

## Riscos e rollback

| Risco | Mitigação | Rollback |
|---|---|---|
| Limite de taxa do GitHub | cache com TTL, backoff, dado antigo marcado | desligar a vista; o cache é descartável |
| Dados de repositório privado no cache | cache por conta; limpar ao trocar de conta | apagar o arquivo de cache da conta |
| Duplicação por paginação | deduplicar por ID estável | idem |
| Dois sistemas de sync | reaproveitar `tasks/sync.rs` | não criar sync novo |
| Mudança de J11.4 quebra o "Feito" atual | decisão D4 antes; migração sem regressão | reverter o estado de execução |

**Migração:** nenhuma no MVP. Só leitura e cache novo. Reverter = desligar a vista e apagar o cache novo.

## Ideias do briefing: aceitar, adaptar, adiar ou rejeitar

| Seção | Ideia | Decisão | Motivo |
|---|---|---|---|
| 4.1 | Central GitHub de todos os repositórios autorizados | **Aceitar** (MC01) | leitura, cache, valor direto |
| 4.1 | Ações de escrita a partir da central (importar, delegar, corrigir CI) | **Adiar** | risco de escrita remota; depende de MC05 |
| 4.1 | Indicadores "sem checks" e "dados antigos" | **Aceitar** | evita falsa saúde |
| 4.1 | Nota de saúde única | **Rejeitar** | opaca, o próprio briefing pede o contrário |
| 4.2 | Quadro técnico de sete colunas | **Adiar** (MC03) | depende do motor |
| 4.2 | "Não fazer agora" como regra do backend | **Adiar** | reaproveitar a coluna `nao` existente |
| 4.2 | Arrastar não executa nada | **Aceitar** | princípio de segurança |
| 4.3 | Contrato de tarefa com cerca de 30 campos | **Adaptar** | começar com um conjunto mínimo em MC04 |
| 4.4 | DAG de dependências com rejeição de ciclo | **Adiar** (MC04) | conceito de Kanzo, sem copiar código |
| 4.5 | Fila e delegação direta | **Adiar** (MC05 e MC09) | dono decide primeiro |
| 4.5 | Pesos fixos 35, 20, 15, 15, 10, 5 | **Rejeitar por ora** | o próprio briefing manda começar por regras simples |
| 4.6 | MCP de domínio com 12 operações | **Adaptar** (MC07) | contrato mínimo, sobre o servidor existente |
| 4.7 | Lease, fencing, idempotência | **Adiar** (MC07) | sem concorrência real hoje; desenho guardado |
| 4.8 | Worktree e branch por tarefa | **Adiar** (MC05) | reaproveitar launchers |
| 4.8 | Nunca trocar branch em diretório com trabalho do dono | **Aceitar** | regra de segurança |
| 4.9 | Checkpoint e handoff | **Adiar** (MC08) | depende de MC07 |
| 4.10 | Fim de sessão não é entrega | **Aceitar** | conflito com J11.4; decidir D4 |
| 4.10 | Gates de PR com aprovação humana e merge separado | **Adiar** (MC06) | merge nunca automático |
| 4.11 | Avisos de PR com checks falhos e revisão pendente | **Aceitar** (após MC02) | reaproveitar avisos existentes |
| 4.11 | Resumo diário ou semanal | **Adiar** (MC10) | depende de dados |
| 4.12 | Hub com tela global, teclado e tema escuro | **Aceitar** | reaproveitar componentes |
| 4.12 | Redesenho do app | **Rejeitar** | sem pedido do dono |
| 5 | Serviços novos no diagrama | **Rejeitar** | evoluir módulos existentes |
| 6 | Doze fases | **Adaptar** | MC01–MC02 agora; resto por decisão |
| 8 | Dez perguntas abertas | **Responder** em [08](08-decisoes-pendentes-e-riscos.md) | |
