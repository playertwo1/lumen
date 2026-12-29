# Aviso de e-mail novo no Gmail

**Data:** 2026-12-28 · **Estado:** código e testes prontos; nada validado em uso real ainda.

## Problema

Com uma conta Gmail conectada, o Lumen só mostra e-mail novo quando a pílula de E-mail é aberta e a caixa é lida de novo. Com o MailCraft fechado, a ilha nunca avisa, e o cartão de aviso que existe no código (`event`) nunca recebe nada, porque `emit_card` sempre manda `"event": null`.

## Comportamento

- A cada 15 s, o Lumen pergunta ao Gmail de cada conta conectada se chegou mensagem não lida na Entrada (`users/me/history`, só GET).
- Vale com a ilha escondida, enquanto a pílula de E-mail estiver ligada. Com a pílula desligada, o aviso pausado ou sem conta Gmail, a checagem espera 60 s e esquece o ponto de partida.
- A primeira leitura de cada conta só guarda o `historyId`: mensagem antiga nunca é anunciada. Ligar a pílula de novo também não traz o que chegou antes.
- Um aviso: quem enviou e o assunto. Dois ou mais: "N e-mails novos" e até três remetentes.
- As mensagens novas entram no cartão, acima da lista, mesmo com o MailCraft fechado. Somem em 24 h, quando lidas ou apagadas.
- Erro de rede ou 5xx não avança o cursor: a próxima rodada tenta de novo. Erro seguido espera 30, 60 e depois 120 s; volta a 15 s no primeiro sucesso. Um 404 (historyId vencido) só refaz a base.
- Nada é enviado nem alterado no Gmail: a trava de `gmail::chamada_permitida` deixa passar só `users/me/profile` e `users/me/history`.

## Arquivos

- `windows/src-tauri/src/mail/nativo/novidades.rs` (novo): consulta, filtro, textos, espera, lista de novas.
- `windows/src-tauri/src/mail/nativo/gmail.rs`: `perfil()`, `historico()`, `e_erro_404()` e a trava.
- `windows/src-tauri/src/mail/mod.rs`: o laço de 15 s, `emit_card` com `novas` e o evento, limpeza das novas em ações e na leitura da conta conectada.
- `windows/src-tauri/src/mail/quadro.rs`: `forget()` tira as novas arquivadas.
- `windows/src/views/mail.ts`, `windows/src/core/mail.ts`: as linhas novas acima da lista e na tela "MailCraft fechado".

## Testes

- Rust (`cargo test --lib mail::`): filtro de ids (promoção, social, enviada, lida, duplicadas, sem `labelIds`), primeira leitura sem aviso, segunda com aviso, 404 refaz a base, erro de rede mantém o cursor, uma conta com erro não para a outra, textos do aviso, esperas, limite e validade das novas, trava do Gmail.
- TypeScript (`tests/mail-aviso-novo.test.mjs`): linha nova com o MailCraft fechado e o aviso de fechado mantido, sem repetir o que já está na lista, evento que mantém os dados do cartão.

## Limites

- Só Gmail. Outlook e contas só do MailCraft ficam de fora.
- Promoções, redes sociais e fóruns não são anunciadas (mesmo critério da aba Principal).
- Mensagem que chegou com o Lumen fechado não é anunciada.
- Com o MailCraft como fonte, uma mensagem nova lida ou apagada em outro aparelho pode ficar no cartão por até 24 h.
- Com a conta conectada como fonte, a leitura da caixa a cada 60 s limpa as novas; a mensagem segue na lista se estiver entre as mais recentes exibidas.
- Mais de 100 mudanças entre duas checagens: só a primeira página do histórico é lida.

## Reversão

Remover a segunda tarefa de `start()` em `mail/mod.rs` e o campo `novas` do cartão. O resto fica inerte sem ele. Nenhum dado em disco muda.
