# R11 — Pendências técnicas

**Estado:** Em andamento. **Checkpoint:** CP-R11. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** o código que ficou devendo está fechado, sem decisão pendente.
**Pré-requisito:** nenhum. Cada item diz o que falta.

Código que ficou devendo, sem decisão pendente.

## Checklist

- [ ] **L8.4:** testes de cada motor da limpeza com mock; motor sem login cai no texto cru com aviso claro; o estilo "Do jeito que foi dito" nunca chama motor. [L8](../arquivadas/etapas/l8-ajustes-uso-real.md). Código na `main` (#593, `d7d4797a`), sintético PASS; teste real pendente. `teste do dono`
- [ ] **L8.5:** o fluxo de hooks do Orca (instalar, reinstalar e desinstalar com backup e diff, como os outros agentes; nunca apagar entradas do Orca). A linha com o estado já existe. [L8](../arquivadas/etapas/l8-ajustes-uso-real.md). `código`
- [ ] **M2.7:** atualizar o `windows/README.md` com o que a M2 trouxe. [M2](../arquivadas/etapas/m2-windows-nativo.md). `código`
- [ ] **Anotador A0:** a mesma medição do baseline em build `release` (`cargo test --lib --release`); não terminou de compilar em tempo útil por causa de LTO e `codegen-units = 1`. [Anotador](../arquivadas/etapas/anotador-inbox-busca.md). `código`
- [ ] **Upgrade sintético:** `scripts/test-lumen-upgrade.ps1` não rodou para a `0.7.25` (os binários dela foram compilados e publicados localmente via CLI); desde a `0.7.42` o upgrade MSI/NSIS passa no workflow da tag. Conferir se ainda falta algo e fechar. `código`
- [ ] **Limpeza da placa ESP32 (0.7.53):** a limpeza das chaves antigas roda uma vez na abertura; o dono limpa à parte os hooks que a placa instalou em `~/.claude`, `~/.codex` e `~/.gemini`. `teste do dono`

## Checkpoint CP-R11

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| L8.4: testes de cada motor da limpeza passam com mock, e o dono confirma no uso real | PENDENTE | |
| L8.5: instalar, reinstalar e desinstalar o hook do Orca com backup, sem apagar entradas do Orca | PENDENTE | |
| M2.7: `windows/README.md` atualizado com o que a M2 trouxe | PENDENTE | |
| A0: medição do baseline em build `release` registrada | PENDENTE | |
| Upgrade sintético: `scripts/test-lumen-upgrade.ps1` passa e o que falta fica fechado | PENDENTE | |
| Limpeza da placa ESP32 confirmada pelo dono | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
