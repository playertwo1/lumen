# R00 — Release 0.9.5

**Estado:** Em andamento. **Checkpoint:** CP-R00. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** a versão 0.9.5 sai como release, com a família Lumen V3 validada no Windows instalado.
**Pré-requisito:** a branch `release/0.9.5` com versão, CHANGELOG, notas e What's new a partir da `main` (já pronta).

## Checklist

- [ ] **Release 0.9.5** `decisão` (pedido do dono em 2026-12-23, "seguir na roadmap"): a branch `release/0.9.5` tem a versão, CHANGELOG, notas e What's new a partir da `main` (desde a 0.9.4). Não publicada: falta o push, a tag `windows-v0.9.5` e o pedido de publicação do dono; a validação real segue `PENDING_OWNER`. [Notas](../arquivadas/releases/windows-v0.9.5-notes.md).
- [ ] **Família Lumen V3 (MV3-0 a MV3-13):** código na `main` (merge `028cfb72`, versão 0.9.2): 19 atlas WebP RGBA, 304 quadros, `3,09 MB`, motor LRU, araras V3 + fallback pixel/none, galeria **Personagens** no Hub, 90/90 testes e auditoria MV3-12 **PASS**. `teste do dono` — falta validação real no Windows (`PENDING_OWNER`) e a release conforme checklist. [Histórico e roteiro](../arquivadas/etapas/personagens-v3.md) · [Spec](../superpowers/specs/2026-12-20-mascotes-v3.md).
- [ ] Publicar a próxima `windows-vX.Y.Z`, depois da 0.9.3, quando houver mudanças na `main`, pelo [checklist de release](../release-checklist.md): seção no CHANGELOG, linha na tabela de versões do README, a versão nova e o What's new (`python3 scripts/test-whats-new.py`). Sem ela, o app instalado não tem essas mudanças. `decisão`

## Checkpoint CP-R00

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| Release `windows-v0.9.5` publicada depois do pedido do dono (tag e push) | PENDENTE | |
| Família Lumen V3 validada pelo dono no Windows instalado (galeria Personagens e araras) | PENDENTE | |
| Checklist de release cumprido: CHANGELOG, linha no README, versão e What's new (`python3 scripts/test-whats-new.py`) | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
