# AV5a · Entrega e recuperação no aplicativo de destino

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · Depende de [AV4](AV4.md) · Planejada

## 1. Reproduzir sem alterar o motor

Repetir AV0 com Alt e a combinação atual em editor, terminal e campo web sintéticos. Separar tecla que não iniciou captura, destino perdido, área de transferência ocupada, envio recusado e envio sem efeito. Usar o diagnóstico local existente. Não registrar o texto nem a janela. Reproduzir abertura fria e dois ditados seguidos.

## 2. Confirmar a entrega

Em [paste.rs](../../../../windows/src-tauri/src/flow/paste.rs), preservar o ator serial, epoch de cancelamento, validação de destino e elevação e restauração condicional. Sent significa envio da tecla. Para exibir “Colado”, exigir evidência do efeito no campo autorizado, limitada à operação e em memória. Sem acesso ou evidência suficiente, mostrar “Colagem enviada, confira o campo”. Não ler campos protegidos nem solicitar acesso global. Não repetir automaticamente após envio incerto. Diferenciar falha de restauração de falha de entrega.

## 3. Recuperar sem duplicar

Em [mod.rs](../../../../windows/src-tauri/src/flow/mod.rs), separar falha de reconhecimento (retryLast) de falha de colagem (copyLast, histórico ou deliver_again_system). Reter o resultado em memória durante a entrega. Preservar registro único após tentativa não cancelada. Não antecipar gravação persistente antes de Esc. Se keep_days=0, usar last_unkept somente em memória e não dizer “salvo no histórico”. Não expor uma frase anterior se a atual falhou. Não prometer persistência se a escrita falhar.

## Aceite

Testar conta de inserções e entradas de histórico em destino falso com envio bem-sucedido sem efeito, troca de foco, cancelamento, retorno tardio, clipboard bloqueado e cópia concorrente. Testar imagem, arquivo e texto. Repetir no Windows instalado com histórico ligado e desligado. Zero inserções após cancelamento antes do envio, zero duplicatas e nenhuma confirmação falsa. Após envio já consumado, não prometer desfazer com Esc.

## Referências de interface

[Quando algo interrompe o ditado](telas/falhas.png) · [Histórico de ditados](telas/historico.png) · [Histórico desligado](telas/privacidade.png)
