> Descartada em 2026-12-07: placa removida do Lumen.

# Plano para publicar status do Antigravity na ESP32

Rascunho para implementação. Ver [especificação](../specs/2026-11-28-antigravity-status-esp32.md). Não há código nem validação física neste PR.

1. Leia STATE-FORK, ROADMAP-FORK, L11 e as regras do repositório. Rastreie a entrada já usada pela ilha em `windows/hook/src/normalize.rs` e `windows/src-tauri/src/pipe.rs`. Identifique eventos observáveis de início/atividade, fim e eventual espera. Use fixtures sintéticas; teste IDE, app e CLI separadamente quando estiverem disponíveis. Não adicione nem substitua hooks como atalho.
2. Escreva testes no monitor de `esp32_bridge/agent_status.rs`. Modele o Antigravity ali, reaproveitando redução de eventos, ordenação e expiração. Ligue a entrada existente ao monitor e verifique `build_agent_status_snapshot`, o endpoint e a publicação MQTT atuais. Capture só campos permitidos, não o JSON bruto.
3. Teste: sessão ociosa não vira trabalho; evento duplicado ou atrasado não reabre job nem gera aviso adicional; `PostInvocation` não encerra job; fim de turno explícito encerra; interrupção/falha não vira sucesso; duas sessões paralelas permanecem independentes. Claude e Codex mantêm o comportamento atual. Verifique JSON do snapshot e ausência de dados sensíveis.
4. Teste tempo e rede: com um job recebido já com 90 s de idade, sem atividade nova, a placa deve parar de indicar trabalho após mais 31 s. Republicações preservam a idade original. Uma tarefa longa com eventos novos segue visível além de 120 s. Reconectar o MQTT e fechar o Lumen não podem ressuscitar job ou pedido fantasma. Compare a cadência em cenário controlado com a 0.7.34, evitando regressão ao envio por mudança de idade a cada segundo.
5. Rode `cargo test --lib` em `windows/src-tauri/` e `cargo test` no hook se alterado. Valide no Windows e na ESP32 física com tarefas fictícias: Antigravity parado → trabalhando → fim de turno confirmado; espera por intervenção, se a versão fornecer sinal válido; perda de conexão no meio. Registre versão do Antigravity, Lumen e firmware, além do resultado sintético e físico em separado. Sem confirmação de hardware, deixe o aceite físico pendente.

Rollback: reverter apenas a alteração no Lumen. Sem novo protocolo, migração ou configuração a remover.

## Aceite por transição

1. Abra o Antigravity sem enviar tarefa: nenhuma atividade nem aviso. Envie tarefa fictícia: a placa mostra trabalhando e não notifica.
2. Se existir um pedido observável, confirme que aparece uma vez, mesmo com republicação MQTT, e some ao ser resolvido ou expirar. A resposta é dada pelo fluxo já existente, sem habilitar nova aprovação remota.
3. Deixe a rodada terminar com a janela aberta: “turno concluído” uma vez, sem anunciar fim de sessão. Comece outro turno na mesma sessão e confirme que a atividade reaparece. Fechar com evento explícito retira a sessão sem outro aviso; onde não existir esse evento, validar apenas expiração/indisponibilidade.
4. Interrompa a tarefa, feche o Lumen ou derrube a rede com o agente rodando: não pode aparecer “concluído”. Com duas sessões, o término de uma não apaga a outra. Registre o suporte efetivo de cada superfície do Antigravity, sem marcar capacidades não observadas como prontas.
