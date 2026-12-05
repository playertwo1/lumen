# J5 — Orbit em mão dupla

**Estado:** Não iniciada. **Checkpoint:** CP5. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** pendências, prazos, agenda e conversas PJ do Orbit aparecem no kanban, no resumo e na agenda do Lumen, e o Lumen cria e conclui pendências no Orbit pelo MCP dele.

**Pré-requisito:** J4 publicada.

## Subfases
- [ ] **J5.1** Ler o MCP do Orbit (`orbit-pj`, 32 ferramentas) e listar na spec quais ferramentas cobrem ler e escrever pendências, agenda e conversas; o que faltar vira mudança no repositório `orbit-pj`, com o fluxo de lá. (D31)
- [ ] **J5.2** Leitura: pendências e prazos PJ viram cartões no kanban (marcados "Orbit"), agenda do Orbit entra na J4.1. (D31)
- [ ] **J5.3** Escrita: criar e concluir pendência no Orbit, risco médio (clique na primeira vez, "sempre permitir"), registrada na auditoria do Orbit. (D31, D4)
- [ ] **J5.4** Conflito: se o item mudou no Orbit desde a leitura, o Lumen não grava e mostra o estado atual. (D31, ressalva)
- [ ] **J5.5** Responder cliente PJ abre o Orbit; envio PJ continua só pelo Approval Gate da ponte do Orbit; as duas contas continuam separadas. (D1, D31)

## Aceite (CP5)
- Testes com Orbit falso (MCP sintético): leitura, criação, conclusão, conflito por versão e Orbit fora do ar (Lumen segue funcionando sem os cartões PJ).
- Nenhuma escrita no banco do Orbit fora do MCP dele.
- Real: o dono conclui uma pendência PJ pelo Lumen e confere no Orbit. Fica aberto até o relato.
