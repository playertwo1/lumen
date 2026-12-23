# R09 — Instalação e desempenho (CP17)

**Estado:** Condicional a validação de R01 a R08. **Checkpoint:** CP-R09. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** o app instalado usa pouca CPU e RAM, instala, atualiza e desinstala sem sobras.
**Pré-requisito:** R01 a R08 com o uso real feito. Este CP17 confere tudo o que veio antes e fica por último.

Confere tudo o que veio acima. [Roteiro do dono](../arquivadas/etapas/ajudante/J17-release.md) e [licenças](../arquivadas/etapas/ajudante/J17-licencas.md).

## Checklist

- [ ] CPU e RAM em repouso, durante a voz e durante uma tarefa (Gerenciador de Tarefas); 0 % de CPU com a ilha escondida. `teste do dono`
- [ ] Encerrar o app à força no meio de uma tarefa; ao reabrir, nada é retomado sozinho. `teste do dono`
- [x] Revisar os trechos de código de terceiros: inventário em 23/12/2026, com origem e licença conferidas, em [THIRD-PARTY-NOTICES.md](../../THIRD-PARTY-NOTICES.md), que vai no instalador a partir da próxima versão. Cinco arquivos portam código do BrimDeck (Apache-2.0), e um deles também usa a pontuação do `otp.rs` (MIT). `código`
- [x] Gerar a lista de licenças das dependências Rust e npm para o instalador. `código` Evidência: `windows/scripts/licencas.mjs` gera `THIRD-PARTY-LICENSES.txt` (387 Rust, 1 npm, 23/12/2026), que vai em `licenses/`; `windows/tests/licencas.test.mjs` confere com o lock e o Cargo.lock.
- [x] Incluir as licenças das bibliotecas nativas que o `sherpa-onnx` traz (onnxruntime e outras) e o texto dos pacotes Rust que vêm sem ele. Feito: 8 bibliotecas nativas e 10 pacotes Rust, em `windows/scripts/licencas-extra/`. O texto de `selectors` 0.38.0 (MPL-2.0) é o texto oficial da MPL-2.0 copiado byte a byte do `LICENSE` do crate `cssparser` 0.38.0 do registro local (o mesmo arquivo que `cssparser` e `cssparser-macros` trazem), com a origem no `indice.json`. Sem pacote sem texto no `THIRD-PARTY-LICENSES.txt`. O `sherpa-onnx-sys` foi copiado para `windows/vendor/` e alterado para a versão sem TTS, sem `espeak-ng` (GPL-3.0), `ucd` nem `piper-phonemize` ([avisos](../../THIRD-PARTY-NOTICES.md)). `código`
- [ ] Instalar numa segunda máquina ou conta limpa do Windows e repetir os 10 comandos da M2.7. `teste do dono`
- [ ] Atualizar a partir da versão anterior: settings, hooks e permissões preservados. `teste do dono`
- [ ] Desinstalar: os registros do servidor MCP nas CLIs saem e os arquivos voltam como estavam. `teste do dono`

## Checkpoint CP-R09

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| CPU e RAM em repouso, na voz e numa tarefa; 0 % de CPU com a ilha escondida | PENDENTE | |
| Encerramento à força no meio de uma tarefa; nada é retomado sozinho ao reabrir | PENDENTE | |
| Terceiros revisados: nenhum trecho de código novo sem revisão desde a 0.7.46 | PASS | `THIRD-PARTY-NOTICES.md`, 23/12/2026 |
| Instalação em máquina ou conta limpa, com os 10 comandos da M2.7 | PENDENTE | |
| Atualização da versão anterior preserva settings, hooks e permissões | PENDENTE | |
| Desinstalação remove os registros do servidor MCP e devolve os arquivos ao estado anterior | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
