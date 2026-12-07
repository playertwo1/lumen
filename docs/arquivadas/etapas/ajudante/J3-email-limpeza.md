> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../../ROADMAP-FORK.md), o único lugar com pendências.

# J3 — E-mail no kanban e limpeza em lote

**Estado:** Publicada na 0.7.47; CP3 aguarda o teste real do dono (limpar a caixa de verdade em lotes, com o MailCraft e a pasta Arquivo). Spec: [J3](../../../superpowers/specs/2026-12-05-j3-email-limpeza.md). **Checkpoint:** CP3. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** os e-mails da conta pessoal que pedem ação entram no mesmo kanban, e o Lumen propõe limpezas em lote que o dono aprova com um clique, com Desfazer.

**Pré-requisito:** J2 publicada (feito: `main` em `c1d89e80`).

## Subfases
- [x] **J3.1** E-mails que pedem resposta ou ação viram cartões no kanban, a partir da triagem que o MailCraft já faz (`windows/src-tauri/src/mail/triage.rs`, `classify.rs`). (D28) — `mail/cartoes.rs`: categorias `importante` e `conta` da última triagem da conta pessoal, sem modelo novo (a linha de resumo é o motivo que a triagem já devolveu); o quadro continua em `whatsapp/kanban.rs` (tipo `Email`). Persiste só `id (hash) → coluna`. Evidência: `cartoes::tests` (6) e `kanban::tests` (tipo e nomes da visão); `cargo test --lib` 1248 ok.
- [x] **J3.2** Rascunho de resposta continua sendo do MailCraft, aberto a partir do cartão; o Lumen nunca envia e-mail. (D29) — `kanban_mail_reply` chama o `mail_open(.., reply)` que já existia (`mail.reply` + `compose.saveDraft`); nenhuma chamada nova de envio. Evidência: testes que varrem `cartoes.rs` e `limpeza.rs` (sem `send_script`, `compose.send`, `.Send(`), `loopback_and_command_allowlist_enforce_no_send` e `tests/kanban.test.mjs` (o cartão só tem Responder e Mover).
- [x] **J3.3** Limpeza proposta em grupos ("37 promoções e newsletters: arquivar?"); um clique arquiva o grupo, com Desfazer; apagar continua com a confirmação em dois cliques que já existe. (D29) — `mail/limpeza.rs`: grupos por regra (`promocao`, `notificacao`) sobre a triagem, arquivar uma a uma pelo `mail.move` já permitido para a pasta `archive` da mesma conta (`mailcraft::archive`), diário com o id do lote (sem remetente nem assunto) e Desfazer que devolve todas. Não havia caminho de arquivar: este é o primeiro. Evidência: `limpeza::tests` (7), com a caixa sintética de 60 mensagens em duas contas.
- [x] **J3.4** Mostrar a lista do grupo antes do clique, com a opção de tirar itens. — a página mostra a lista aberta com caixas; o que o dono tira fica na Entrada e não volta a ser proposto. Evidência: `nothing_leaves_the_inbox_without_the_click_and_archiving_moves_only_the_checked_ones` e `tests/kanban.test.mjs` (a limpeza manda só os marcados).
- [x] **J3.5** Conta só a pessoal; conteúdo segue a regra de dados da etapa. (D2) — o dono escolhe a conta pessoal na página do quadro (`Message.account`: e-mail da conta no MailCraft, nome da loja no Outlook clássico); sem escolha, nenhum cartão e nenhum grupo, mesmo com uma conta só. Remetente, assunto e resumo só vão à janela do Hub; em disco só hashes. Evidência: `without_a_personal_account_there_is_no_email_card`, `no_personal_account_no_group_and_a_small_group_is_not_proposed`, `changing_the_personal_account_forgets_the_old_columns`.

## Aceite (CP3)
- [x] Testes com caixa sintética de 60 mensagens: grupos coerentes, nenhum e-mail sai da caixa sem clique, Desfazer devolve todos. (`limpeza::tests`)
- [x] Tirar um item do grupo antes do clique mantém esse item na entrada. (`nothing_leaves_the_inbox_without_the_click_and_archiving_moves_only_the_checked_ones`)
- [x] Sem conta pessoal escolhida, nenhum cartão de e-mail e nenhum grupo. (`cartoes::tests`, `limpeza::tests`, `tests/kanban.test.mjs`)
- [x] Nenhuma chamada de envio de e-mail no código novo. (testes que varrem os arquivos novos)
- [ ] Real: o dono limpa a caixa em lotes e diz se algum e-mail importante foi parar num grupo errado. Fica aberto até o relato.
