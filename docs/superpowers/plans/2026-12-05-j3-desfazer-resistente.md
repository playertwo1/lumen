# Plano de correção J3

1. Gravar o diário com escrita atômica e retorno de erro. Proteger os registros de lotes pendentes.
2. Gravar uma tentativa por vez antes de mover; serializar Arquivar e Desfazer. Não repetir movimentos em segundo plano.
3. Validar com caixa fictícia: falha de escrita sem mover; sucesso seguido de interrupção; resposta perdida após mover; reabertura e Desfazer. Em Windows, validar o contrato com uma caixa descartável antes de usar a função com e-mail real. Sem migração: rollback é revert do patch, mantendo o diário.
