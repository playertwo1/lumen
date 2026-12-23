# R19 — Assistente pessoal proativo no Windows

**Estado:** Em andamento. **Checkpoint:** CP-R19. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** o assistente pessoal (pauta diária, pesquisa na web, ajuda contextual e rotina entre navegador e PC) funciona no piloto integrado.
**Pré-requisito:** começar pela AP00 quando chegar a vez da frente, depois do Mission Control ([R18](R18-mission-control.md)).

Planejamento confirmado em 14/12/2026 para a frente posterior ao Mission Control. O piloto reúne pauta diária, pesquisa na web, ajuda contextual e uma missão entre navegador e editor. Começar pela AP00 quando chegar a vez da frente. As caixas representam o aceite da etapa. As fatias e as provas ficam nas fichas.

[17 decisões](../questionario/2026-12-14-lumen-proativo.md) · [Estudo dos seis projetos](../superpowers/specs/2026-12-14-lumen-proativo.md) · [Arquitetura e contratos](../superpowers/specs/2026-12-14-proativo-contratos.md) · [Plano](../superpowers/plans/proativo/plano.md) · [Matriz de testes](../superpowers/plans/proativo/validacao.md) · [Prompt para Claude](../superpowers/plans/proativo/prompt-claude.md)

## Checklist

- [ ] [AP00 · Base e limites](../superpowers/plans/proativo/AP00.md) (P) Código na `main` (PR #468, `ea10391e`); medição real no app instalado pendente. `teste do dono`
- [ ] [AP01 · Dia e pendências](../superpowers/plans/proativo/AP01.md) (M) Código na `main` (PR #582, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`
- [ ] [AP02 · Radar de pesquisas e mudanças na internet](../superpowers/plans/proativo/AP02.md) (G) `código`
- [ ] [AP03 · Ajuda contextual no Windows](../superpowers/plans/proativo/AP03.md) (M) Código na `main` (PR #583, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`
- [ ] [AP04 · Rotina entre navegador e PC](../superpowers/plans/proativo/AP04.md) (G) Código na `main` (PR #583, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`
- [ ] [AP05 · Ensaio, silêncio e retomada](../superpowers/plans/proativo/AP05.md) (M) Código na `main` (PR #577, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`
- [ ] [AP05a · Memória pessoal e privacidade](../superpowers/plans/proativo/AP05a.md) (G) `código`
- [ ] [AP05b · Comunicação entre canais e dispositivos](../superpowers/plans/proativo/AP05b.md) (M) `código`
- [ ] [AP05c · Criação e evolução de automações](../superpowers/plans/proativo/AP05c.md) (G) Código na `main` (PR #577, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`
- [ ] [AP05d · Seleção de agentes e gestão de cotas](../superpowers/plans/proativo/AP05d.md) (G) Parcial na `main` (`5f7760b3`, `b76568c9`). `código`
- [ ] [AP06 · Piloto integrado no Windows](../superpowers/plans/proativo/AP06.md) (M) `código`

## Checkpoint CP-R19

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| AP00: CPU em repouso e pausa medidas no app instalado | PENDENTE | |
| AP01 e AP03: pauta do dia e ajuda contextual usadas no uso real, sem aviso fora de hora | PENDENTE | |
| AP04 e AP05: rotina entre navegador e PC, e ensaio, silêncio e retomada, funcionam no uso real | PENDENTE | |
| AP05d: escolha de agente pela cota real | PENDENTE | |
| AP06: piloto integrado no Windows aprovado pelo dono | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
