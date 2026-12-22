# Lumen Windows `0.9.3`

**Data:** 2026-12-20

## Novidades

- **Expansão AU3–AU9 (IPC nativo):**
  - **AU3** (`confirm.ts`): `ConfirmationGate` vinculando propostas a conta, destino, versão/SHA, hash do conteúdo, prazo e `operationId`, com proteção contra clique duplo e resultado incerto.
  - **AU4** (`github-action.ts`): proposta de rascunho de comentário em PR revalidando conta e SHA (sem merge/aprovação/push).
  - **AU5a/5b** (`mail-context.ts`): agrupamento por `threadId` e rascunho de resposta que invalida confirmação em troca de destinatário.
  - **AU6a/6b** (`whatsapp-context.ts`): filtro de promessas (grupo desligado, contato excluído, duplicata, ponte offline) e prévia de resposta com citação.
  - **AU7** (`agenda-context.ts`): cruzamento de disponibilidade, fuso horário e até 2 horários livres.
  - **AU8a/8b** (`tasks-booking.ts`): proposta de tarefa com detecção de duplicata/separação local vs sync e reserva separada de horário.
  - **AU9** (`day-view.ts`): visão do dia combinando somente fontes aprovadas sem ocultar falhas parciais.

## Validação

- `npx tsc --noEmit`, Biome format/lint, `ag-ui-pilot.test.mjs` (7/7) e `ag-ui-au3-au9.test.mjs` (7/7): **PASS**
- Teste real integrado no Windows: **PENDING_OWNER**
