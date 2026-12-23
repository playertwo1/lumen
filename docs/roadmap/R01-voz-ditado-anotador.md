# R01 — Voz, ditado e Anotador em uso

**Estado:** Em andamento. **Checkpoint:** CP-R01. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** o ditado, a voz do agente e o Anotador funcionam no uso real do dono, com os relatos fechados.
**Pré-requisito:** o app instalado nas versões indicadas em cada item (0.7.12 a 0.8.17, ou mais nova).

## Checklist

### Ditado, voz e Anotador

- [ ] **L8.1–L8.6 e Apagar/Spam da triagem (0.7.12):** ditado "segure uma tecla" e mãos livres (se falhar, o `coucou.log` mostra cada tecla e decisão, sem texto), Anotador → Tarefa, motor da limpeza, Orca em Agentes e Abas ativas, WhatsApp pela ponte do Orbit. [Roteiro](../arquivadas/etapas/l8-ajustes-uso-real.md) `teste do dono`
- [ ] **Ditado, Anotador e persistência (0.7.42):** ditado Arara PT-BR com prévia ao vivo na pílula; o Alt insere no campo ativo com o clipboard restaurado (imagem ou arquivo copiado não vira texto vazio); Revisar no Anotador (manter, arquivar, restaurar, virar tarefa só depois de confirmar); falha de escrita não descarta gravações nem tarefas; abertura a frio (depois de reiniciar o Windows) e o Hub com 1.000 notas no app instalado. `teste do dono`
- [ ] **Relato do dono sobre a 0.7.42, ainda aberto:** (1) a prévia ao vivo na pílula não apareceu; (2) o Alt insere de forma irregular (na 1ª vez não foi ao campo, na 2ª foi). O `coucou.log` mostra o tempo de cada trecho da prévia e o tempo até soltar o Alt. Falta também confirmar de onde vem o modelo do Arara PT-BR, que não pediu download (usa o Whisper, `requires_whisper`). A correção entrou na 0.9.1 ([AV0](R17-voz-arara-deskdive.md)); falta o uso real. Em 23/12 o log não tinha nenhum ditado real para conferir: até a #751 os testes automáticos gravavam no mesmo `coucou.log` e empurravam o uso real para fora. Da 0.9.5 em diante, "flow: preview shown" no log é a prova. `teste do dono`
- [ ] **Anotador com o modelo do ditado (0.7.43 e 0.7.44):** "Ditar ideia" com o Arara PT-BR sem depender de modelo legado; o cartão "Modelo de voz opcional" sumiu; **Tentar novamente** nas gravações que falharam na 0.7.43. `teste do dono`
- [ ] **Ditado sem login (0.8.17)** `teste do dono`
- [ ] **✕ e Esc na voz do agente (0.8.17)** `teste do dono`
- [ ] **Botão de voz na pílula (0.8.16)** `teste do dono`
- [ ] **Vínculos de notas (0.8.16)** `teste do dono`
- [ ] **M2b.6, comando de voz (0.7.22):** Ctrl+Alt+V e **falar** "brilho a 20%" e depois "tirar som"; a pílula mostra o resultado; a tecla muda em Notch → Atalhos. [Roteiro](../arquivadas/etapas/m2b-botoes-de-comando.md) `teste do dono`
- [ ] **Correções da 0.7.49:** Alt esquerdo no Bloco de Notas (PR #51); Desfazer da limpeza do e-mail depois de uma interrupção (PR #35); pílula do ditado com o microfone demorando a fechar (commit `a6152c7e`). Os PRs #51 e #35 estão na `main`. `teste do dono`

## Checkpoint CP-R01

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| Ditado "segure uma tecla" e mãos livres funcionam no app instalado; o Alt insere no campo ativo e restaura o clipboard | PENDENTE | |
| Prévia ao vivo aparece na pílula e o relato da 0.7.42 fica fechado (AV0 em R17) | PENDENTE | |
| Anotador: Revisar, Tentar novamente e Ditar ideia com o modelo do ditado funcionam | PENDENTE | |
| Voz do agente: ✕ e Esc cancelam; o botão de voz na pílula abre o microfone | PENDENTE | |
| Comando de voz com Ctrl+Alt+V muda brilho e volume e mostra o resultado na pílula | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
