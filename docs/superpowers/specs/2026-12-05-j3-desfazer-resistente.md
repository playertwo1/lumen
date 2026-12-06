# J3: preservar o Desfazer quando o arquivamento é interrompido

O lote é recuperável após fechar o app ou perder a resposta do MailCraft. Antes de tentar mover cada mensagem, gravar o seu identificador no diário local. Se o diário não aceitar a gravação, parar antes de mover a próxima mensagem. O clique em Arquivar permanece obrigatório e não há reexecução automática. Após reabrir, o quadro oferece o Desfazer para as tentativas registradas, inclusive quando o resultado da última é incerto. Desfazer só usa a Entrada da mesma conta. Histórico e limite do diário não descartam lotes em aberto.

Sem alterar o formato do diário, as permissões do MailCraft ou os dados gravados. Não recupera retroativamente lotes que o código anterior não chegou a gravar.
