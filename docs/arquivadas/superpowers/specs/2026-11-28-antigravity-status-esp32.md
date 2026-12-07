> Descartada em 2026-12-07: placa removida do Lumen.

# Status do Antigravity na placa ESP32

## Problema e evidência

A ilha do Lumen já recebe e normaliza eventos do Antigravity. O snapshot de agentes enviado à ESP32, porém, [só monta Claude e Codex no Windows](https://github.com/playertwo1/lumen/blob/acc9a0245dc4315cfb25abf651f06bdbd3652d92/windows/src-tauri/src/esp32_bridge/agent_status.rs#L237-L266). A placa [já aceita a chave `agents.antigravity` no snapshot v2](https://github.com/playertwo1/esp32-s3-amoled-2-16/blob/0e3e7310a3d86068514c95c8cddfe67eaf5511d4/docs/roadmap/mqtt/PROTOCOLO.md#agentes-e-cotas). Por isso, a ilha pode acompanhar uma tarefa que a placa não exibe. Cotas do Antigravity são outro fluxo e não provam atividade.

## Comportamento desejado

- No Windows, aproveitar os sinais que já entram pelo hook do Lumen. Incluir o Antigravity em `agents.antigravity` no contrato v2 publicado em `pc/agentes/status` e no endpoint local de status. Preservar Claude e Codex e a renderização de clientes antigos.
- Sessão aberta sem atividade não conta como trabalho. Identificar a tarefa por um identificador opaco e estável; usar o horário da observação para ordenar, desduplicar e calcular `updated_ms`. Não inferir conclusão a partir de timeout, encerramento do Lumen ou perda de rede.
- Consumir a conclusão apenas a partir de evento terminal confirmado. Não mapear `PostInvocation` para conclusão: é por chamada do modelo. Confirmar o significado de `Stop` na versão testada e não anunciar que uma sessão fechou só porque o turno acabou. Se houver um sinal confiável de espera por intervenção humana, mostrar esse estado, sem encaminhar decisões. Se não houver sinal estável, entregar primeiro atividade e fim de turno, e documentar a lacuna.
- Respeitar os limites existentes de jobs, idade, taxa de publicação, criptografia e reconexão. Sem exportar prompt, parâmetros de ferramenta, transcrição, caminhos completos ou segredos. Usar, no máximo, o nome curto do projeto conforme o contrato atual.

## Fora do escopo

Instalar OpenTelemetry, adicionar um serviço ou broker, mudar firmware, redesenhar a ilha, integrar o Agent Habitat ou alterar permissões/aprovações. A ponte local do Habitat pode ser avaliada depois, se os ganchos existentes não derem cobertura suficiente. Nenhuma release nem alteração da configuração real dos agentes faz parte deste rascunho.

## Referências

- [L11 do Lumen](../../etapas/l11-agentes-vibepulse.md)
- [Hooks oficiais do Antigravity](https://antigravity.google/docs/hooks)
- [Lumen Windows 0.7.34](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.34)

## Os quatro eventos e o que aparece para o usuário

| Evento | Quando aceitar | Efeito no produto |
| --- | --- | --- |
| Começou a trabalhar | Primeiro sinal confiável de um turno ativo. Abrir ou retomar uma sessão não basta. | Lumen e ESP32 mostram trabalho em andamento de forma silenciosa. No Agent Habitat, o mascote sai da cabana. |
| Precisa de você | O agente realmente pediu resposta ou permissão. Não inferir por silêncio, pelo simples uso de ferramenta ou por pausa longa. | Um aviso por pedido. Remover o destaque ao responder, cancelar ou expirar. Sem aprovar, negar ou encaminhar comandos automaticamente. |
| Acabou o turno | O agente confirmou o fim da rodada. Interrupção e erro não são sucesso. | Mostrar “turno concluído” brevemente, sem bloquear a continuação da sessão. O mascote pode comemorar uma vez e recolher se não houver outro trabalho. |
| Acabou a sessão | Existe encerramento explícito da sessão naquela superfície e versão. | Retirar a sessão da lista de ativas em silêncio. Se o turno já acabou, não tocar outro aviso; sem evento de sessão, não inventar encerramento. |

**Exemplo:** Antigravity inicia uma revisão, pede confirmação, retoma e termina a rodada. O projeto fica aberto: não houve fim de sessão. Outra tarefa na mesma sessão é um novo turno, não uma sessão recém-aberta.

**Sem sinal é um estado separado.** Desconexão, suspensão do PC ou estado vencido não emitem evento de conclusão. Quando a origem voltar, uma republicação do estado antigo não reabre um turno encerrado nem refaz uma notificação. Manter progresso por sessão/turno e deduplicar pedidos por identificador; não usar o estado agregado de um provedor para atribuir pedidos à sessão errada.

**Escopo desta entrega:** atividade e fim de turno do Antigravity no MQTT da ESP32. Validar atenção humana e encerramento de sessão separadamente por superfície; se não houver sinal confiável, não publicar esses eventos. Agent Habitat é referência de apresentação, sem mudança neste PR. Usar `Stop` como fim do loop/turno somente após confirmar na versão instalada; `PostInvocation` não é conclusão.
