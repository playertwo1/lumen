# Piloto AG-UI — Linha de base, contrato e avaliação (AU0 → AU2b)

**Data:** 2026-12-20
**Branch:** `feat/ag-ui-pilot`
**Referência estudada:** `ag-ui-protocol/ag-ui` @ `1ff38611f020c2d171c289bcfe4e570b7927c269`
**Commit de planejamento no Lumen:** `222a138aa10e6b9194c1d0cda7f39fa4ffec9115`
**Status (atualizado em 2026-12-21):** **Decisão tomada em 20/12/2026 — Opção B:** manter a experiência com **IPC nativo** (`ExecutionStore` + `STATE_SNAPSHOT` sanitizado + `classifyPrAttention`) e deixar o adaptador AG-UI (`adapter.ts`) isolado/desativado até surgir um segundo consumidor externo concreto. Os módulos de **AU1a–AU9** em `windows/src/core/ag-ui/` estão implementados como **biblioteca TypeScript validada por testes sintéticos (14/14 PASS)**, mas ainda **pendentes de ligação definitiva aos fluxos de UI e ao backend Rust** (AU3 `ConfirmationGate` no Rust). Validação real no Windows: `PENDING_OWNER`.

## 1. AU0 — Diagnóstico do fluxo atual

Auditoria de `windows/src-tauri/src/github.rs`, `github_conta.rs`, `github_drafts.rs`, `integrations.rs` e `ajudantes/`:

- **Consulta atual:** GraphQL (`PULSE_QUERY`, `ACTIVITY_QUERY`) com cache em memória (`GitHubCache`), loop de 60 s (pending) / 300 s (normal) para pulse e 1800 s para atividade. Auth via `gh auth token` (8 s timeout, nunca em cache/log) ou tokens no Credential Manager.
- **Lacunas reais encontradas:**
  1. `toReview` fixa `CiState::Unknown`, `headSha: None` e **não parseia `author`**, embora a query GraphQL o solicite.
  2. `myPRs` não armazena `state` nem `updatedAt` em `GitHubPr`.
  3. Em erro, o cache antigo é reemitido junto da string de erro — não há `ExecutionSnapshot` unificado entre chat, ilha e Hub.
  4. Ausência de envelope unificado (`runId`, `seq`, `revision`) impede recuperar uma execução em andamento ao reabrir outro painel sem consultar lojas separadas.

## 2. AU1a — Contrato e adaptador experimental

Implementado em `windows/src/core/ag-ui/{types,sanitizer,adapter,index}.ts`:

- Subconjunto oficial adotado: `RUN_STARTED`, `RUN_FINISHED` (`success` | `interrupt`), `RUN_ERROR`, `TEXT_MESSAGE_START/CONTENT/END`, `TOOL_CALL_START/ARGS/END/RESULT` e `STATE_SNAPSHOT`.
- **`STATE_DELTA` descartado** para o piloto: `STATE_SNAPSHOT` sanitizado evita divergência por patch parcial.
- Sem servidor HTTP extra, sem CopilotKit, sem SDK obrigatório em produção e sem polling extra.
- Sanitização automática de tokens (`ghp_`, `github_pat_`, `sk-`, `Bearer`), caminhos pessoais (`C:\Users\...`, `/home/...`) e caracteres de controle.
- Rejeita eventos desconhecidos, incompletos, duplicados, fora de ordem, de outra execução (`foreign_run`) ou tardios após terminal.

## 3. AU1b — Estado compartilhado e recuperação

Implementado em `windows/src/core/ag-ui/store.ts` (`ExecutionStore`):

- Estados: `idle`, `running`, `waiting`, `completed`, `failed`, `cancelled`.
- Reabertura de qualquer superfície lê `getSnapshot(runId)` **sem nova chamada de ferramenta ou rede**.
- Suporta execuções simultâneas isoladas por `runId`, cancelamento com descarte de resultado tardio, invalidação por troca de conta (`invalidateAccount`) e limpeza de memória (`prune`).

## 4. AU2a — Piloto GitHub e PRs em leitura

Implementado em `windows/src/core/ag-ui/github-pr.ts` (`classifyPrAttention`):

- Distingue explicitamente `ci_failed`, `checks_pending`, `review_requested`, `no_checks`, `unavailable`, `insufficient_permission`, `rate_limited`, `offline` e `stale` (invalidação quando `headSha` muda).
- **Ausência de dado nunca vira sucesso.**
- Estritamente somente leitura (zero escrita em repositórios externos).

## 5. AU2b — Comparação e recomendação

| Critério | (A) Original | (B) Nova visão + IPC nativo | (C) Nova visão + Adaptador AG-UI |
|---|---|---|---|
| Trocas de tela / recuperação | Sem snapshot compartilhado entre painéis | **Sim** (1 store compartilhado) | **Sim** (mesmo store via tradução) |
| Consultas repetidas ao reabrir | Possível consulta em lojas distintas | **0** | **0** |
| Dependências extras de produção | 0 | **0** | **0** (adaptador local isolado) |
| Complexidade de manutenção | Baixa (com lacunas de contexto) | **Baixa** | Média (camada extra de tradução) |
| Interoperabilidade externa | Não | Não | **Sim** (subconjunto oficial AG-UI) |
| Risco de segurança / vazamento | Baixo | Baixo (com sanitizador) | Baixo (com sanitizador) |

### Recomendação fundamentada

**Opção B — Manter a experiência com IPC nativo (e deixar o adaptador AG-UI como experimento isolado/desativado — Opção C — até surgir um segundo consumidor externo concreto).**

- Todos os ganhos práticos de continuidade entre chat, ilha e Hub vêm do **`ExecutionStore` centralizado + `STATE_SNAPSHOT` sanitizado + `classifyPrAttention`**.
- Ainda não existe um segundo consumidor externo ativo no Lumen que justifique tornar o protocolo AG-UI obrigatório em produção.
- A decisão definitiva cabe ao dono.

## 6. Expansão AU3–AU9 (biblioteca TS implementada; integração pendente)

Os módulos TypeScript de AU3–AU9 foram implementados em `windows/src/core/ag-ui/` e validados por testes sintéticos em `windows/tests/ag-ui-au3-au9.test.mjs` (**7/7 PASS**; somados a `ag-ui-pilot.test.mjs` 7/7, total **14/14 PASS**):

- **AU3** (`confirm.ts`): `ConfirmationGate` vinculando proposta a conta, destino, versão/SHA, hash do conteúdo, prazo e `operationId`, com proteção contra clique duplo e resultado incerto.
- **AU4** (`github-action.ts`): rascunho de comentário em PR revalidando conta e SHA.
- **AU5a/5b** (`mail-context.ts`): agrupamento por `threadId` e rascunho de resposta que invalida confirmação ao trocar destinatário.
- **AU6a/6b** (`whatsapp-context.ts`): filtro de promessas e prévia de resposta com citação.
- **AU7** (`agenda-context.ts`): cruzamento de disponibilidade, fuso e até 2 horários livres.
- **AU8a/8b** (`tasks-booking.ts`): proposta de tarefa com detecção de duplicata/local vs sync e reserva separada de horário.
- **AU9** (`day-view.ts`): visão do dia combinando somente fontes aprovadas sem ocultar falhas parciais.

**O que ainda falta (aberto):**
- Ligação definitiva dos módulos `windows/src/core/ag-ui/` aos fluxos de UI (ilha, chat e Hub).
- Implementação do `ConfirmationGate` da AU3 no **backend Rust** (nenhuma ação de escrita pode confiar só no evento de interface).
- Validação real no Windows pelo dono (`PENDING_OWNER`).

## 7. Roteiro manual consolidado (`PENDING_OWNER`)

1. Validar em uso real com PRs reais (falha de CI, revisão solicitada, checks pendentes e conta offline).
2. Confirmar que trocar de conta invalida a visão anterior e que abrir/fechar painéis não duplica consultas.
3. Decidir entre: **(A) Manter AG-UI**, **(B) Manter IPC nativo**, **(C) Manter AG-UI desativado como experimento** ou **(D) Reverter piloto**.
