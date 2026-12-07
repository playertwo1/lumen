# J3 — E-mail no kanban e limpeza em lote (spec e plano curtos)

Etapa J, fase J3. Índice: [J3](../../arquivadas/etapas/ajudante/J3-email-limpeza.md). Decisões: D2, D24, D28, D29 e D30 do [questionário de 2026-12-04](../../questionario/2026-12-04-lumen-ajudante.md). Depende da [J2](2026-12-05-j2-resposta-kanban.md) (o quadro, o token de uso único) e do módulo `mail/` (MailCraft, triagem, diário com Desfazer).

Branch: `feat/j3-email-limpeza`. **Nenhuma chamada de envio de e-mail** no código novo; um teste varre os arquivos novos.

## O que já existe e o que a spec decide

- A triagem do MailCraft (`mail_classify`, `classify.rs`) devolve, por mensagem, uma **categoria** (`conta`, `assinatura`, `importante`, `compra`, `notificacao`, `outros`, `promocao`, `spam`), uma recomendação e um motivo curto. Os VIPs, as palavras proibidas e as regras do dono valem antes da IA, e a lista por palavras-chave (`classify::guess`) cobre quando a IA não responde. O resultado fica em memória (`Runtime::classified`) até a próxima triagem. **Esta fase não cria chamada nova de modelo**: lê esse resultado.
- **Não existe caminho de "arquivar" hoje**: o MailCraft só move para Excluídos/Spam (`mail.delete`, `mail.junk`) e devolve à Entrada (`mail.move`, uma mensagem por vez, na lista de comandos permitidos). A spec cria o arquivar pelo mesmo canal e pelo mesmo comando já permitido (ver J3.3).
- Conta: no MailCraft, `Message.account` é o e-mail da conta e `store_id` é sempre `"mailcraft"`. No Outlook clássico (`outlook.rs`), `Message.account` é o `DisplayName` da loja (`Store`) e `store_id` é o `StoreID`; as contas do perfil saem de `accounts_script`. A chave "conta pessoal" é, nos dois casos, `Message.account` comparado sem caixa.

## Onde o kanban mora (decisão)

**O quadro continua em `whatsapp/kanban.rs` e o e-mail o alimenta.** Mover o quadro para um módulo comum mexeria em ~700 linhas e em todos os testes da J2 sem ganho agora; o tipo do cartão já foi preparado para outros tipos (`CardKind`). O que muda ali é mínimo:

- `CardKind::Email` (`"email"`), o campo opcional `Card.mail` (`remetente`, `assunto`) e `Board.mail_personal`.
- `board()` junta os cartões de conversa com os do e-mail; `kanban_move` manda os ids `mail-…` para o módulo de e-mail. O mapa de tokens de uso único é o mesmo (`kanban::tokens()`), e a regra do token foi extraída em `take_token` para valer igual nos dois.
- Os ids de e-mail são `mail-` + 8 bytes do SHA-256 de `loja/EntryID` em hexadecimal; nunca contêm o id cru. Os de conversa continuam só hexadecimal, então não colidem.

O restante mora em `mail/`: `cartoes.rs` (J3.1, J3.2, J3.5) e `limpeza.rs` (J3.3, J3.4). Quando a J5 trouxer tarefas e a J6 promessas, o quadro poderá ganhar um módulo próprio; não é necessário agora.

## J3.5 — Só a conta pessoal

- `Store` do `mail/` ganha o arquivo `kanban.json` (só ids e a escolha), ao lado do `settings.json`; não entra em `Settings` para o salvar da página Mail não apagar a escolha.
- O dono escolhe a conta pessoal **na página do quadro** (uma lista com as contas conhecidas e "Nenhuma"). As contas vêm da última leitura/triagem em memória e, se não houver, de uma leitura da lista de contas do provedor ativo (sem modelo, só leitura).
- **Mesmo com uma conta só, a escolha é do dono**: sem escolha, **nenhum cartão de e-mail e nenhuma proposta de limpeza**. Mensagens de outras contas nunca entram, nem no quadro nem num grupo.
- Os comandos de limpeza e de resposta conferem a conta de novo no Rust; a página não decide.

## J3.1 — Cartões de e-mail

- Entram os itens da última triagem da conta pessoal com categoria `importante` (o prompt define: "pessoal, trabalho, banco, governo, segurança da conta, algo que pede ação") ou `conta` (contas e boletos a pagar). `assinatura` e `compra` não entram (informativas); `promocao`, `notificacao` e `spam` nunca.
- O cartão mostra remetente, assunto, **o motivo curto que a triagem já devolveu** como linha de resumo (nenhum modelo novo) e a hora da mensagem. Sem motivo, a linha de resumo fica vazia.
- Começa em "Precisa de você". Mover segue a J2: qualquer coluna para qualquer outra, nunca para a mesma, token de uso único consumido na primeira tentativa, token novo a cada visão.
- Quando a mensagem sai da lista da triagem (arquivada, apagada, movida), o cartão sai do quadro; a próxima triagem refaz a lista. Sem triagem em memória (app recém-aberto), não há cartões até o dono rodar "Fazer triagem" na página Mail: o quadro avisa isso.
- **O que persiste do e-mail**: só `id do cartão → coluna e hora do movimento` (ids que são hash; o EntryID cru nem é gravado) e a lista de ids que o dono tirou de um grupo (também hash). **Nenhum remetente, assunto, corpo ou resumo vai a disco ou ao log.** A visão leva remetente, assunto e resumo só para a janela do Hub, como no WhatsApp. O log recebe só `kanban-email` e contagens. A cópia cifrada do WhatsApp não é usada: o e-mail não depende de o WhatsApp estar ligado.
- O diário de limpeza (J3.3) também não guarda remetente nem assunto do lote: ver abaixo.

## J3.2 — Responder

`kanban_mail_reply(id)`: o Rust acha a mensagem pelo id do cartão na triagem da conta pessoal e chama o `mail_open(mensagem, true)` que já existe, que cria o rascunho de resposta no MailCraft (`mail.reply` + `compose.saveDraft`, janela de redação aberta) ou abre a resposta no Outlook. O dono envia, se quiser, pelo próprio cliente. O Lumen não envia nada; `compose.send` continua fora da lista de comandos permitidos.

## J3.3 e J3.4 — Limpeza em grupos

- **Como o grupo se forma (sem modelo, por regra)**: da triagem em memória, só a conta pessoal, só mensagens **com recomendação diferente de "manter", não marcadas com bandeira e não VIP**, por categoria: `promocao` → "promoções e newsletters"; `notificacao` → "avisos automáticos". `conta`, `assinatura`, `importante`, `compra`, `outros` e `spam` nunca entram (spam já tem "Spam"/"Excluir" com a confirmação que existe). Grupo com menos de 2 mensagens não é proposto. Ids que o dono já tirou de um grupo ficam de fora para sempre (`kept`).
- Cada grupo vem com a lista (remetente, assunto, hora), cada item com uma caixa marcada. **Tirar o item da marca o mantém na Entrada e o esconde das próximas propostas.** O botão diz "Arquivar N" e só vale para os ids marcados; o Rust ignora qualquer id fora do grupo atual (a página não consegue arquivar outra coisa).
- **Arquivar** = `mail.move` de uma mensagem por vez para a pasta de tipo `archive` da **mesma conta** (achada em `folder.list`). Sem pasta Arquivo na conta, nada é movido e a mensagem do erro explica. `mail.move` já está na lista de comandos permitidos e continua só com uma mensagem por chamada (a trava de `ensure_allowed_command` não muda). Parada no primeiro erro; o que já foi arquivado fica registrado e pode ser desfeito.
- **Diário e Desfazer**: cada mensagem arquivada vira uma `JournalEntry` com `action = Move("Arquivo")`, `reason = Manual` e o campo novo `batch` (id do lote); o diário do lote **não guarda remetente nem assunto** (fica "Arquivado em lote" no assunto). A faixa "N mensagens arquivadas · Desfazer" devolve **todas** à Entrada da conta (`mailcraft::restore`, o mesmo do Desfazer do Excluir); falha em uma não impede as outras, e só as devolvidas são marcadas como desfeitas (dá para tentar de novo). O `mail_undo` por item passa a servir também as entradas do MailCraft. O diário guarda as últimas 500 entradas (limite que já existia); lotes maiores que isso perdem as mais antigas.
- **Apagar** não muda: continua o Excluir/Apagar com confirmação em dois cliques da página Mail. Não há apagar em lote novo.
- **Nada sai da Entrada sem clique**: a proposta é só leitura; o único comando que move é `kanban_mail_archive`, com o token de uso único do grupo, chamado pelo botão.
- Tipo `Mailbox` (trait pequeno: `archive`, `restore`) esconde o MailCraft; os testes usam uma implementação falsa em memória. O MailCraft real implementa o trait.

## Interface

Só a página do quadro muda, no estilo dela (`hub-note`, `kb-*`, borda inteira, sem barra lateral colorida): um bloco "E-mail pessoal" com a lista de contas, o bloco "Limpeza proposta" com os grupos e a lista dentro de um `details`, e o cartão de e-mail (remetente, assunto, resumo, hora, "Responder" e o menu "Mover para…"). Todo texto de e-mail entra como texto (`textContent`). Frases novas só em pt-BR (`extra.json`, `PT_BR_ONLY`, `tests/i18n.test.mjs`).

## Arquivos

| Arquivo | O que muda |
|---|---|
| `windows/src-tauri/src/mail/cartoes.rs` (novo) | J3.1/J3.5: cartões de e-mail, ids, mover |
| `windows/src-tauri/src/mail/limpeza.rs` (novo) | J3.3/J3.4: grupos, `Mailbox`, arquivar em lote, Desfazer do lote |
| `windows/src-tauri/src/mail/store.rs` | `kanban.json` (conta pessoal, colunas, mantidos), `JournalEntry.batch` |
| `windows/src-tauri/src/mail/mailcraft.rs` | `archive` e a busca da pasta `archive` (pura, testada) |
| `windows/src-tauri/src/mail/mod.rs` | comandos do quadro de e-mail e `mail_undo` para o MailCraft |
| `windows/src-tauri/src/whatsapp/kanban.rs`, `lib.rs` | tipo `Email`, junção no `board()`, `take_token`, registro dos comandos |
| `windows/src/core/kanban.ts`, `hub/pages/kanban.ts`, `hub/hub.css` | tipos, ponte, página |
| `windows/src/i18n/extra.json`, `i18n.rs`, `tests/i18n.test.mjs`, `tests/kanban.test.mjs` | frases e testes |

## Testes (dados sintéticos)

- Caixa sintética de 60 mensagens (2 contas): grupos coerentes (só `promocao`/`notificacao`, só a conta pessoal, nunca bandeira/VIP/`manter`), arquivar sem clique não existe (a proposta não move nada), arquivar só os marcados, Desfazer devolve todos, tirar um item o mantém e o esconde depois, falha no meio do lote fica registrada.
- Sem conta pessoal: zero cartões e zero grupos. Troca de conta pessoal não vaza cartões da anterior.
- Cartões: categorias que entram, token de uso único, mover, persistência só de hash, visão com os nomes que a página lê.
- Varredura dos arquivos novos: nenhum comando de envio, nenhum `log::` com conteúdo.

## Aceite e rollback

CP3 como no arquivo da fase; o teste real fica para o dono (a pasta `archive` do MailCraft e a ordem das contas só se confirmam com o MailCraft de verdade). Rollback: tudo é aditivo; `kanban.json` e o campo `batch` são ignorados por versões anteriores (`serde(default)`), e apagar `kanban.json` só tira a escolha de conta.
