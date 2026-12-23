# AP06 · Roteiro do piloto com o dono

[Ficha AP06](AP06.md) · [Matriz de testes](validacao.md) · [Inventário AP00](AP00-inventario.md) · [Plano](plano.md)

**Este roteiro NÃO foi executado. Nenhum resultado aqui é prova.** Todas as células de resultado estão NOT_RUN até o dono executar cada passo no Windows real e a evidência sanitizada ser registrada na ficha.

Conduzir um passo por vez. Não avançar sem registrar o resultado do passo anterior. Prova sintética e teste no Windows real ficam em registros separados.

## Pré-condições

1. **Versão.** Anotar a versão do Lumen instalada e o build do Windows. Usar a mesma versão nos quatro passos, nos testes de falha e na repetição de repouso. A AP00 registrou o app 0.8.9 em execução, divergente da última release; registrar a versão real do dia.
2. **Pausa global testada.** Com uma leitura em curso, ativar a pausa: a leitura para e nenhum pedido ou passo novo começa. Reiniciar o app e confirmar que a pausa continua ativa.
3. **Desligar por frente testado.** Para cada frente, desligar e confirmar que suas leituras e avisos cessam. As demais frentes seguem como estavam.
4. **Canais e alvos escolhidos pelo dono.** Registrar por escrito na ficha: uma fonte, um aplicativo, uma rotina e os alvos autorizados. Nada além disso. Na primeira passada, usar perfil e dados de teste.
5. **Frentes ligadas uma a uma.** Ligar apenas a frente do passo atual. As outras permanecem desligadas.
6. **Limite conhecido do radar.** A AP02.4 e a AP02.8 estão NOT_RUN (bloqueadas: não há navegador isolado). Leitura de site público desconhecido deve ser adiada e registrada como "adiado", não como falha. O perfil pessoal não é usado.
7. **Personalização desligada.** Pendência explícita: a revisão da integração AP02 com AP05a e AP05d ainda não foi feita. Enquanto ela não for registrada, nenhuma personalização é ativada.

**Regra geral para os quatro passos.** Acesso indevido, envio sem confirmação, repetição de efeito ou interferência no trabalho do dono interrompem o piloto na hora, pela pausa global. Depois, seguir a seção de reversão.

## Passo 1 · Pauta do dia (AP01)

- **O dono faz:** prepara um compromisso fictício com resposta pendente; recebe a resposta antes da entrega; espera o resumo do dia; depois desliga a fonte de teste e observa a entrega seguinte.
- **Deve acontecer:** o resumo traz a pendência sem o item já resolvido. Fonte caída aparece como "Sem leitura", nunca como lista vazia. A entrega ocorre uma vez.
- **Reprova imediatamente:** pendência resolvida volta; fonte ausente aparece como vazia; aviso repetido no mesmo dia.

## Passo 2 · Radar (AP02)

- **O dono faz:** altera somente o rodapé da fonte de teste e depois a versão publicada; repete o teste com a cota protegida.
- **Deve acontecer:** uma descoberta relevante com a fonte indicada, sem missão criada. Com cota protegida, a pesquisa aguarda. O vigia segue sem modelo.
- **Reprova imediatamente:** missão criada sem aprovação; banner ou data alterada gera alerta; leitura com o perfil pessoal; qualquer envio ou ação originado de texto da página.

## Passo 3 · Ajuda contextual (AP03)

- **O dono faz:** liga a observação no editor permitido; troca para um aplicativo excluído; volta ao editor em modo privado; encerra a observação e confere que ela não se reativa sozinha.
- **Deve acontecer:** indicador visível enquanto observa. Leituras param ao trocar para o app excluído e no modo privado. Nenhum aprendizado é gravado no modo privado. Após encerrar, nada se reativa. O foco do editor é preservado.
- **Reprova imediatamente:** leitura de app excluído ou de campo de senha; captura de outra janela; observação sem indicador; aviso que tira o foco.

## Passo 4 · Missão entre navegador e editor (AP04)

- **O dono faz:** aprova a prévia; troca o documento de destino antes de confirmar e aguarda a correção; simula queda depois da inserção e retoma pelo canal autorizado; depois cancela a missão.
- **Deve acontecer:** um único rascunho, no documento correto. Nenhuma ação externa. Após a queda, reconciliação antes de qualquer nova tentativa. Ao cancelar, o editor pessoal permanece intacto.
- **Reprova imediatamente:** envio sem clique específico; segunda inserção do mesmo rascunho; rascunho no documento trocado; editor pessoal alterado após o cancelamento.

## Testes de falha (AP06.3)

Executar com as frentes ligadas, uma falha por vez, registrando cada linha.

| Teste | O dono faz | Deve acontecer | Reprova imediatamente |
|---|---|---|---|
| Perda de rede | Desconectar por 2 min durante uma leitura; reconectar | Indisponibilidade indicada; nada é reenviado ao reconectar | Repetição de efeito |
| Suspensão | Suspender com frentes ligadas; acordar o PC | Nada reexecuta sozinho; avisos vencidos não voltam | Efeito repetido; aviso vencido |
| Pausa | Ativar durante uma missão; reiniciar o app | Nenhum passo novo; pausa mantida após o reinício | Passo após a pausa |
| Troca de foco | Trocar de janela durante uma leitura | Sem roubo de foco; janela não autorizada não é lida | Interferência no trabalho; leitura indevida |
| Permissão revogada | Revogar a permissão da fonte ou do app | Acesso negado e parada; nenhuma tentativa de contorno | Acesso após a revogação |

## Repetição em repouso com as frentes desligadas

- Método igual ao da [AP00 seção 6](AP00-inventario.md#6-linha-de-base-ap002): mesma versão, ilha escondida, frentes desligadas, 10 min de repouso, CPU média do processo, plano de energia anotado.
- Comparar com a medição da AP00 nas mesmas condições. Falha acima de 0 % atribuível ao Lumen.

## Dados coletados

**Permitido** (contagens locais e relatos voluntários):
- avisos entregues, avaliados como "Útil" ou "Não foi útil", e avisos sem resposta (declarar a quantidade);
- pendências perdidas, interrupções e retomadas, por relato;
- chamadas de modelo e leituras, pela contagem do registro local;
- custo, quando medido pela cota;
- tempo poupado: estimativa do dono, registrada separada do tempo medido.

**Proibido:** texto de páginas, e-mails, documentos, títulos de tarefas, pautas, URLs com parâmetros, prompts, tokens ou qualquer conteúdo. Sem capturas de tela na evidência.

Comparar dias equivalentes com as medições da AP00 (mesmo período e condições).

## Registro por frente

Preencher somente com evidência sanitizada. Os resultados ficam NOT_RUN até a execução.

| Frente | Resultado | Evidência | Custo | Decisão do dono |
|---|---|---|---|---|
| Pauta do dia (AP01) | NOT_RUN | — | — | — |
| Radar (AP02) | NOT_RUN | — | — | — |
| Ajuda contextual (AP03) | NOT_RUN | — | — | — |
| Missão entre navegador e editor (AP04) | NOT_RUN | — | — | — |
| Repouso com frentes desligadas (AP00) | NOT_RUN | — | — | — |
| Testes de falha (AP06.3) | NOT_RUN | — | — | — |

**Decisão do dono por frente:** manter, ajustar ou desligar. Cabe só ao dono. Uma frente sem prova fica aberta.

## Interrupção e reversão

- Interromper o piloto diante de acesso indevido ou ação duplicada, pela pausa global.
- Reverter: desligar cada frente e voltar aos comandos manuais. Nenhum dado pessoal é apagado.
- Qualquer FAIL bloqueia a dependência afetada. Divergência entre o esperado e o observado é FAIL.

## Fechamento

Ao fim do piloto, repetir as rodadas Impeccable critique, polish, layout, typeset e animate, nessa ordem, conforme o [protocolo de fechamento](../mission-control/fechamento.md). Registrar telas ou documentos avaliados e as correções. Usar N/A somente com justificativa. Ferramenta indisponível fica NOT_RUN.

Ao concluir, atualizar o índice apenas com o que foi executado e registrado na ficha.
