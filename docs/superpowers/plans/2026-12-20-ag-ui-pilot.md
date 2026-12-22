# Plano de Implementação: Piloto AG-UI (AU0 → AU2b)

**Spec:** [2026-12-20-ag-ui-pilot.md](../specs/2026-12-20-ag-ui-pilot.md)
**Branch:** `feat/ag-ui-pilot`

1. **AU0 — Medição e diagnóstico** (`docs: estabelece linha de base do piloto AG-UI`)
   - Auditar `github.rs`, `github_conta.rs`, `github_drafts.rs` e `ajudantes/`.
   - Criar fixtures sintéticas A–G + teste malicioso em `windows/tests/fixtures/ag-ui-github.mjs`.
   - Registrar linha de base em `docs/arquivadas/etapas/ag-ui.md`.
2. **AU1a — Contrato e adaptador AG-UI** (`feat: adiciona contrato de eventos e adaptador experimental AG-UI`)
   - Criar `windows/src/core/ag-ui/{types,sanitizer,adapter,index}.ts`.
   - Validar tradução bidirecional nativo ↔ AG-UI, redação de dados e rejeição de eventos inválidos/duplicados/fora de ordem.
3. **AU1b — Estado compartilhado e recuperação** (`feat: compartilha e recupera o estado das execuções do Lumen`)
   - Criar `windows/src/core/ag-ui/store.ts`.
   - Provar recuperação por snapshot sem nova execução, concorrência, cancelamento e limpeza de memória.
4. **AU2a — Piloto GitHub e PRs em leitura** (`feat: integra acompanhamento contextual de PRs do GitHub`)
   - Criar `windows/src/core/ag-ui/github-pr.ts`.
   - Classificar corretamente falhas, pendências, ausência de dados, rate limit, offline, permissão insuficiente e invalidação por SHA.
5. **AU2b — Comparação e recomendação** (`docs: registra avaliação comparativa do piloto AG-UI`)
   - Executar benchmark reproduzível (5 repetições × cenários A–G) comparando Original × IPC nativo × AG-UI.
   - Registrar tabela completa, métricas, avaliação das fatias condicionais AU3–AU9 e recomendação final para decisão do dono.
