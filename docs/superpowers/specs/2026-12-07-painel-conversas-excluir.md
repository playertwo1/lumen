# Painel: conversas do cartão do WhatsApp, resposta e Excluir nos e-mails não lidos

## Problema (0.7.55)
1. A aba Conversas só listava conversas com não lidas e só com a ligação conectada: com tudo lido, dizia "Nenhuma conversa está esperando você." enquanto o cartão pequeno do WhatsApp mostrava várias.
2. O detalhe de uma conversa da ligação mandava responder pelo cartão da ilha.
3. Os e-mails não lidos da caixa tinham só "Abrir" e "Responder em rascunho".

## Decisão
- `liveChats` devolve as mesmas conversas do cartão pequeno (`WhatsApp.view.conversations`, mesma ordem, o filtro de grupos silenciados já vem do Rust), lidas ou não, com ou sem ligação. Quem tem cartão no quadro aparece uma vez só, pelo cartão. Sem ligação conectada, aviso: "O WhatsApp está desconectado: estas mensagens podem estar desatualizadas."
- O detalhe de uma conversa da ligação ganha o campo de resposta e o botão "Enviar" (mesmas classes do rascunho sugerido), que chama `Bridge.whatsappSend(chat, texto)`, o caminho do cartão. Nada é enviado sem o clique: Enter só quebra linha. Desconectado, o Enviar fica desabilitado, com o aviso. O erro de envio aparece com `sendErrorLabel`. Clicar na conversa chama `whatsappOpen` (marca como lida, como o cartão); sair dela chama `whatsappClose`.
- E-mails não lidos da caixa ganham "Excluir" em dois cliques, "Desfazer" e a frase "Movido para Excluídos.", pela ponte que a triagem já usa (`mail_act` `delete`/`undelete`). O e-mail sai da lista na hora. Sem Rust novo.

## Fora de escopo
Visual existente, Rust, cartão pequeno da ilha.
