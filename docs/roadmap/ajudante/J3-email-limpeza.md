# J3 — E-mail no kanban e limpeza em lote

**Estado:** Não iniciada. **Checkpoint:** CP3. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** os e-mails da conta pessoal que pedem ação entram no mesmo kanban, e o Lumen propõe limpezas em lote que o dono aprova com um clique, com Desfazer.

**Pré-requisito:** J2 publicada.

## Subfases
- [ ] **J3.1** E-mails que pedem resposta ou ação viram cartões no kanban, a partir da triagem que o MailCraft já faz (`windows/src-tauri/src/mail/triage.rs`, `classify.rs`). (D28)
- [ ] **J3.2** Rascunho de resposta continua sendo do MailCraft, aberto a partir do cartão; o Lumen nunca envia e-mail. (D29)
- [ ] **J3.3** Limpeza proposta em grupos ("37 promoções e newsletters: arquivar?"); um clique arquiva o grupo, com Desfazer; apagar continua com a confirmação em dois cliques que já existe. (D29)
- [ ] **J3.4** Mostrar a lista do grupo antes do clique, com a opção de tirar itens.
- [ ] **J3.5** Conta só a pessoal; conteúdo segue a regra de dados da etapa. (D2)

## Aceite (CP3)
- Testes com caixa sintética de 60 mensagens: grupos coerentes, nenhum e-mail sai da caixa sem clique, Desfazer devolve todos.
- Tirar um item do grupo antes do clique mantém esse item na entrada.
- Nenhuma chamada de envio de e-mail no código novo.
- Real: o dono limpa a caixa em lotes e diz se algum e-mail importante foi parar num grupo errado. Fica aberto até o relato.
