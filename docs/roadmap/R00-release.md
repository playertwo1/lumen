# R00 — Release 0.9.5

**Estado:** Em andamento. **Checkpoint:** CP-R00. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** a versão 0.9.5 sai como release, com a família Lumen V3 validada no Windows instalado.
**Pré-requisito:** a branch `release/0.9.5` com versão, CHANGELOG, notas e What's new a partir da `main` (já pronta).

## Checklist

- [x] **Release 0.9.5** `decisão`: publicada em 23/12/2026 a pedido do dono, com a tag [`windows-v0.9.5`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.9.5) em `f01e6274`. [Notas](../arquivadas/releases/windows-v0.9.5-notes.md) e [registro](../arquivadas/releases/releases-windows.md).
- [ ] **Família Lumen V3 (MV3-0 a MV3-13):** código na `main` (merge `028cfb72`, versão 0.9.2): 19 atlas WebP RGBA, 304 quadros, `3,09 MB`, motor LRU, araras V3 + fallback pixel/none, galeria **Personagens** no Hub, 90/90 testes e auditoria MV3-12 **PASS**. `teste do dono` — falta validação real no Windows (`PENDING_OWNER`) e a release conforme checklist. [Histórico e roteiro](../arquivadas/etapas/personagens-v3.md) · [Spec](../superpowers/specs/2026-12-20-mascotes-v3.md).
- [ ] **Uso da 0.9.5 instalada** `teste do dono` — a versão oficial está instalada no PC do dono desde 23/12, e as páginas do Hub, a busca e a ilha foram conferidas na tela. Falta ver a tela de novidades da 0.9.5, as abas Perguntar e Nova tarefa da ilha e o uso real de voz, celular e envio. As próximas versões seguem o mesmo [checklist de release](../release-checklist.md).

## Checkpoint CP-R00

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| Release `windows-v0.9.5` publicada depois do pedido do dono (tag e push) | PASS | 0.9.5, run 51351039171, 23/12/2026 |
| Família Lumen V3 validada pelo dono no Windows instalado (galeria Personagens e araras) | PENDENTE | |
| Checklist de release cumprido: CHANGELOG, linha no README, versão e What's new (`python3 scripts/test-whats-new.py`) | PASS | 0.9.5, ensaio 51342599431 e tag 51351039171, 23/12/2026 |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
