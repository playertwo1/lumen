> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../../ROADMAP-FORK.md), o único lugar com pendências.

# J5 — Orbit em mão dupla

**Estado:** Publicada na 0.7.47; CP5 aguarda o teste real do dono. Spec: [2026-12-05-j5-orbit.md](../../../superpowers/specs/2026-12-05-j5-orbit.md). **Checkpoint:** CP5. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** pendências, prazos, agenda e conversas PJ do Orbit aparecem no kanban, no resumo e na agenda do Lumen, e o Lumen cria e conclui pendências no Orbit pelo MCP dele.

**Pré-requisito:** J4 publicada (feito).

## Subfases
- [x] **J5.1** Ler o MCP do Orbit (`orbit-pj`, 32 ferramentas) e listar na spec quais ferramentas cobrem ler e escrever pendências, agenda e conversas; o que faltar vira mudança no repositório `orbit-pj`, com o fluxo de lá. (D31)
- [x] **J5.2** Leitura: pendências e prazos PJ viram cartões no kanban (marcados "Orbit"), agenda do Orbit entra na J4.1. (D31)
- [x] **J5.3** Escrita: criar e concluir pendência no Orbit, risco médio (clique na primeira vez, "sempre permitir"), registrada na auditoria do Orbit. (D31, D4)
- [x] **J5.4** Conflito: se o item mudou no Orbit desde a leitura, o Lumen não grava e mostra o estado atual. (D31, ressalva)
- [x] **J5.5** Responder cliente PJ abre o Orbit; envio PJ continua só pelo Approval Gate da ponte do Orbit; as duas contas continuam separadas. (D1, D31)

## Aceite (CP5)
- [x] Testes com Orbit falso (MCP sintético): leitura, criação, conclusão, conflito por versão e Orbit fora do ar (Lumen segue funcionando sem os cartões PJ).
- [x] Nenhuma escrita no banco do Orbit fora do MCP dele (teste que varre o módulo e lista fixa de 4 ferramentas).
- [ ] Real: o dono conclui uma pendência PJ pelo Lumen e confere no Orbit. Fica aberto até o relato.

## Evidência do código (05/12/2026)
- `cargo test --lib`: 1312 passaram, 0 falharam (37 do módulo `orbit`); `npm test`: 895 passaram; `npx tsc --noEmit` limpo; `node scripts/gen-strings.mjs --check` em dia.
- O MCP do Orbit é stdio (`deno task --quiet --cwd <pasta> mcp`, aberto por chamada); ferramentas usadas: `list_follow_ups`, `search`, `add_follow_up`, `complete_follow_up`. O `orbit-pj` não precisou de mudança: `expected_revision` já existe.
- Código: `windows/src-tauri/src/orbit/`; tela: área "Orbit (trabalho)" em `hub/pages/kanban.ts` e `core/orbit.ts`; testes da tela: `windows/tests/orbit.test.mjs`.
