# Spec: Piloto AG-UI — Continuidade entre painéis (AU0 → AU2b)

**Data:** 2026-12-20
**Branch:** `feat/ag-ui-pilot`
**Referência AG-UI estudada:** `ag-ui-protocol/ag-ui` @ `1ff38611f020c2d171c289bcfe4e570b7927c269`
**Commit de planejamento no Lumen:** `222a138aa10e6b9194c1d0cda7f39fa4ffec9115`
**Escopo autorizado:** AU0, AU1a, AU1b, AU2a e AU2b (AU3–AU9 permanecem condicionais e fora desta execução).

## 1. Princípios

- **Rust mantém autoridade** sobre execução, credenciais, permissões e resultados.
- **TypeScript apresenta** uma visão sanitizada e compartilhada entre chat, ilha e Hub.
- **Reversível e desligado por padrão:** adaptador isolado em `windows/src/core/ag-ui/` (`agUiAdapterEnabled = false` por padrão).
- **Sem servidor HTTP novo**, sem CopilotKit, sem SDK obrigatório em produção, sem novo processo residente, sem polling extra e sem alteração de IDs das pílulas.
- **Sem `STATE_DELTA`:** `STATE_SNAPSHOT` sanitizado é suficiente para o piloto e elimina risco de divergência por patch parcial.

## 2. Subconjunto oficial AG-UI adotado (AU1a)

| Evento oficial | Papel no Lumen | Sanitização |
|---|---|---|
| `RUN_STARTED` | Início da execução (`threadId`, `runId`) | Sem caminhos ou tokens |
| `RUN_FINISHED` | Conclusão (`outcome: "success" \| "interrupt"`) | `interrupt` representa espera |
| `RUN_ERROR` | Falha explícita (`message`, `code`) | Mensagem redigida |
| `TEXT_MESSAGE_START` / `CONTENT` / `END` | Resposta progressiva | Nunca inclui raciocínio interno |
| `TOOL_CALL_START` / `ARGS` / `END` | Delimitação de chamada de leitura | `ARGS` redigido (sem segredos/texto privado) |
| `TOOL_CALL_RESULT` | Resultado redigido da ferramenta | Dados externos tratados como dados |
| `STATE_SNAPSHOT` | Estado consolidado sanitizado | Recuperação após reabertura/perda |

Envelope local: `{ threadId, runId, revision, seq, timestampMs, source }`.

## 3. Estado compartilhado e recuperação (AU1b)

- `ExecutionStore` centralizado mantém `Map<runId, ExecutionSnapshot>` com estados `idle`, `running`, `waiting`, `completed`, `failed` e `cancelled`.
- Rejeita eventos de outra execução (`runId` divergente), duplicatas `(runId, seq)`, eventos fora de ordem e resultados tardios após `cancelled`/`completed`.
- Reabrir um painel consome o `STATE_SNAPSHOT` já presente **sem disparar nova chamada de ferramenta ou rede**.
- Troca de conta ou novo `headSha` invalida a conclusão anterior (`stale = true`).
- Limpeza explícita de execuções encerradas (`prune()`).

## 4. Piloto GitHub e PRs em leitura (AU2a)

- Pergunta comum: **"Qual PR precisa da minha atenção e por quê?"**
- Classificação explícita sem jamais confundir ausência de dado com sucesso:
  - `ci_failed` (falha confirmada)
  - `review_requested` (revisão solicitada)
  - `checks_pending` (checks pendentes)
  - `no_checks` (ausência de verificações)
  - `unavailable` (informação indisponível)
  - `insufficient_permission` (permissão insuficiente)
  - `stale` (SHA mudou / resultado desatualizado)
  - `rate_limited` (limite de API)
  - `offline` (falha de conexão)
- Somente leitura: zero comentário, aprovação, merge, fechamento ou push.

## 5. Rollback

- Desligar o adaptador mantém 100 % da experiência via IPC nativo.
- Reverter a branch `feat/ag-ui-pilot` remove o piloto sem afetar o restante do Lumen.
