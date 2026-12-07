> Descartada em 2026-12-07: placa removida do Lumen.

# Antigravity no Bento: confirmar o fim do turno antes de sinalizar sucesso

**Escopo:** Lumen Windows. Entregar primeiro a correção em **Agora**; habilitar o **Histórico de 24 h** do Antigravity somente após validar o evento no produto e versão usados. Este plano não altera o PR [#8](https://github.com/playertwo1/lumen/pull/8), dedicado a Claude Code e Codex.

## Diagnóstico e reprodução de software

O Lumen já [registra o hook do Antigravity](https://github.com/playertwo1/lumen/blob/windows-v0.7.40/windows/src-tauri/src/agents.rs#L515-L545). O [relay](https://github.com/playertwo1/lumen/blob/windows-v0.7.40/windows/hook/src/normalize.rs#L100-L130) normaliza `conversationId` para `session_id`, mas só transforma `Stop` em `StopFailure` se houver `status: "error"`, compatibilidade que veio do Cursor. O [classificador do Lumen](https://github.com/playertwo1/lumen/blob/windows-v0.7.40/windows/src-tauri/src/esp32_bridge/agent_status.rs#L618-L651) converte `Stop` ou `SessionEnd` em `done`, sem verificar o [contrato oficial do Antigravity](https://antigravity.google/docs/hooks?tab=ide#stop). Um `done` ao vivo pode pedir a [animação de sucesso no Bento](https://github.com/playertwo1/esp32-s3-amoled-2-16/blob/8a994ef4d31c84704795bfb397c82eda0f2db4c1/firmware/main/hub.c#L631-L668).

Fixtures sintéticas para o parser/classificador, sem chamar o provedor ou simular uma execução na placa:

```json
{"conversationId":"fixture-a","executionNum":1,"terminationReason":"error","fullyIdle":true}
{"conversationId":"fixture-b","executionNum":2,"terminationReason":"model_stop","fullyIdle":false}
```

Hoje, pelo código de 0.7.40, esses payloads de `Stop`, sem `status`, caem no mesmo `done`. Também existe o caso documentado `max_steps_exceeded`. Não há evidência de qual desses eventos o PC do usuário emitiu.

## Etapa 1: acertar o status ao vivo

| Sinal | Comportamento esperado |
| --- | --- |
| `Stop` com motivo de sucesso reconhecido, sem indicação contraditória de erro e `fullyIdle: true` | Candidato a fim de turno confirmado. Validar a semântica da versão e de outros hooks que possam pedir continuação antes de emitir sucesso. No máximo uma comemoração por rodada identificada. |
| `model_stop` com `fullyIdle: false` | Ainda há trabalho em segundo plano. Não marcar concluído nem tocar/animação de sucesso. Se nenhum sinal posterior confiável vier, expirar o estado como indisponível, sem fabricar um fim. |
| `error` ou `max_steps_exceeded` | Resultado sem sucesso. Só promover a encerramento definitivo se houver evidência terminal na versão observada; nunca tratar como sucesso, mesmo se faltar `status`. |
| Cancelamento explícito, se confirmado no produto | Estado interrompido, sem comemoração. Não inventar o texto do valor recebido. |
| `PostInvocation`, erro de uma ferramenta no meio do turno, `SessionEnd`, terminador desconhecido, campos críticos ausentes ou perda de sinal | Nenhum deles prova sucesso. Fechar sessão pode limpar a atividade sem comemorar; perda de sinal não encerra o turno no histórico. Erro de ferramenta não encerra o turno sozinho. |

Implementar classificação específica do Antigravity depois da normalização, sem alterar o comportamento dos outros provedores. Se o relay filtrar campos, transportar somente o mínimo estruturado: motivo permitido, flag de ociosidade e identificador de execução quando presentes. Não alterar a política de aprovação, não forçar continuação nem modificar o fluxo de execução. Verificar na versão instalada se a resposta vazia atual do relay é aceita em `Stop`: a documentação marca `decision` como obrigatória. Se necessário, emitir só uma resposta neutra comprovada, que não force continuação nem burle outros hooks.

O ID ao vivo atual é derivado da conversa. Verificar separadamente duas rodadas na mesma conversa: precisam poder celebrar uma vez cada quando confirmadas, sem duplicar em reentregas do mesmo evento. Não trocar a chave de atividade de forma que deixe um trabalho fantasma ou que uma mensagem atrasada de rodada anterior encerre a atual.

## Etapa 2: incluir no histórico após validação

- Reaproveitar o relay e a [leitura existente no firmware](https://github.com/playertwo1/esp32-s3-amoled-2-16/blob/8a994ef4d31c84704795bfb397c82eda0f2db4c1/firmware/main/historico_agentes.c#L125-L150). Aceitar somente eventos finais confirmados. Não retropreencher o que nunca foi capturado e não buscar conversas/transcrições para compensar sinais ausentes.
- A chave de histórico precisa distinguir rodadas e sobreviver a reentregas/reinícios. `conversationId + executionNum` é uma hipótese: o Google descreve `executionNum` como número da tentativa. Validar duas rodadas na mesma conversa, reexecução, continuação, reinício e entrega fora de ordem. Se isso não for estável, procurar outra chave comprovada; não usar só a conversa, horário de chegada ou um ID novo para cada cópia.
- Salvar apenas o necessário localmente, com persistência durável, poda na janela de 24 horas e limite explícito. Usar ID opaco do contrato, provedor e estado confirmado (`done`, `error` ou `interrupted`), com horário final verificável ou horário observado apenas quando o evento ao vivo for confiavelmente atual e essa limitação for documentada. Reaproveitar o snapshot cifrado retido `pc/agentes/historico-24h`, schema v1, limite total de 64 registros e teto final cifrado de 10.240 bytes, preservando a indicação de cobertura parcial. Histórico nunca reemite animação ou som.
- O primeiro marco pode entregar o registro sem resumo. Quando houver ações estruturadas associadas ao turno, reaproveitar o formato de `summary` do #8 (máximo de 95 bytes UTF-8 e prioridade por tamanho de envelope). Sem evidência, omitir o campo. Nunca exportar conteúdo de conversa, mensagens de erro cruas, caminhos, parâmetros/saídas de ferramentas ou IDs de origem.

## Aceite e retirada segura

1. Testes Rust com fixtures da tabela, incluindo negativos, dois turnos na mesma conversa, duplicata, entrega antiga, cancelamento, continuação, erro intermediário de ferramenta e sessão fechada. Mostrar que a classificação prévia de Claude, Codex e Cursor permanece igual.
2. No Windows, registrar produto (app, IDE ou CLI), versão e tipo da interface testada. Em workspace descartável, observar um sucesso normal, um turno com trabalho em segundo plano, dois turnos na mesma conversa e um cancelamento manual. Usar fixtures para erro, limite e duplicatas. Guardar apenas metadados sanitizados de entrega/motivo/ociosidade/ordem. Não copiar perfil, prompts, payloads completos ou logs do usuário.
3. No Bento, sucesso confirmado anima no máximo uma vez; erro, limite, cancelamento, encerramento depois de sucesso, perda de conexão e replay do histórico não animam. Se a etapa 2 for habilitada, verificar reconexão e reinício, deduplicação persistida, expiração em 24 h e compatibilidade com firmware atual.
4. Se o Windows ainda não confirmar um sinal ou uma identidade repetível, deixar a etapa 2 desativada e registrar `NOT_RUN` ou a limitação real. Nenhuma alteração de firmware, flash, instalação em aparelho de uso, merge ou release como parte desta especificação.
