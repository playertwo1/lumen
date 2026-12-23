# R09 — Instalação e desempenho (CP17)

**Estado:** Condicional a validação de R01 a R08. **Checkpoint:** CP-R09. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** o app instalado usa pouca CPU e RAM, instala, atualiza e desinstala sem sobras.
**Pré-requisito:** R01 a R08 com o uso real feito. Este CP17 confere tudo o que veio antes e fica por último.

Confere tudo o que veio acima. [Roteiro do dono](../arquivadas/etapas/ajudante/J17-release.md) e [licenças](../arquivadas/etapas/ajudante/J17-licencas.md).

## Checklist

- [ ] CPU e RAM em repouso, durante a voz e durante uma tarefa (Gerenciador de Tarefas); 0 % de CPU com a ilha escondida. `teste do dono`
- [ ] Encerrar o app à força no meio de uma tarefa; ao reabrir, nada é retomado sozinho. `teste do dono`
- [ ] Revisar os trechos de código de terceiros (os ativos já foram conferidos: nenhum novo desde a `0.7.46`). `código`
- [ ] Instalar numa segunda máquina ou conta limpa do Windows e repetir os 10 comandos da M2.7. `teste do dono`
- [ ] Atualizar a partir da versão anterior: settings, hooks e permissões preservados. `teste do dono`
- [ ] Desinstalar: os registros do servidor MCP nas CLIs saem e os arquivos voltam como estavam. `teste do dono`

## Checkpoint CP-R09

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| CPU e RAM em repouso, na voz e numa tarefa; 0 % de CPU com a ilha escondida | PENDENTE | |
| Encerramento à força no meio de uma tarefa; nada é retomado sozinho ao reabrir | PENDENTE | |
| Terceiros revisados: nenhum trecho de código novo sem revisão desde a 0.7.46 | PENDENTE | |
| Instalação em máquina ou conta limpa, com os 10 comandos da M2.7 | PENDENTE | |
| Atualização da versão anterior preserva settings, hooks e permissões | PENDENTE | |
| Desinstalação remove os registros do servidor MCP e devolve os arquivos ao estado anterior | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
