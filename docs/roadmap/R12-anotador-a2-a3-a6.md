# R12 — Anotador: A2, A3 e A6

**Estado:** Em andamento. **Checkpoint:** CP-R12. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** o Anotador ganha busca local, vínculos entre notas e, se valer a pena, busca semântica.
**Pré-requisito:** a escolha do dono entre A2, A3 e A6 ([R10](R10-decisoes-do-dono.md)). A0 e A1 já saíram na 0.7.42.

## Checklist

- [ ] **Anotador** (A0 e A1 feitas na 0.7.42; [spec](../superpowers/specs/2026-12-03-anotador-inbox-busca.md), [plano](../superpowers/plans/2026-12-03-anotador-inbox-busca.md), [histórico](../arquivadas/etapas/anotador-inbox-busca.md)). Cada uma num PR, com revisão independente, medição e o que ficou `NOT_RUN`. `código`
  - [ ] **A2, busca local:** filtros, trechos e resultado que abre a origem; offline e com histórico, sem travar; validar no Windows. Encerra o MVP. Código pronto em 25/12/2026 (`notes_search`, filtros combinados de origem/data, snippets com `<mark>`, debounce/`searchSeq` e salto por `lineId`; sintético Rust e JS PASS); teste real no Windows pendente. `teste do dono`
  - [ ] **A3, vínculos:** vínculos manuais e links de volta, com IDs estáveis, sem duplicar; renomear ou arquivar não quebra. Código na `main` (PR #540, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`
  - [ ] **A6, busca semântica:** investigar notas relacionadas e só propor se mostrar ganho sobre a busca textual, com custo aceitável e fontes confiáveis. `código`

## Checkpoint CP-R12

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| A2: busca local com filtros e trechos; abre a origem; funciona offline e com histórico no Windows | PENDENTE | |
| A3: vínculos manuais sem duplicar; renomear ou arquivar não quebra o vínculo; teste real do dono | PENDENTE | |
| A6: busca semântica só proposta se mostrar ganho sobre a busca textual, com custo aceitável | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
