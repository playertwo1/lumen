# Painel grande: o que a pílula conta também aparece no painel

Complementa a spec do [painel grande](2026-12-05-painel-grande.md) e a da [ilha grande](2026-12-05-ilha-grande.md). Plano: [2026-12-07-painel-nao-lidas.md](../plans/2026-12-07-painel-nao-lidas.md).

**Pedido do dono (2026-12-07):** a pílula compacta mostra "WhatsApp · 5 novas", mas ao abrir o painel grande aparece "Nenhuma conversa está esperando você". O e-mail tem o mesmo problema.

## Causa

A pílula e o painel leem fontes diferentes:

| Onde | O que conta | Fonte |
|---|---|---|
| Pílula "WhatsApp · N novas" | todas as conversas com não lidas | a ligação do WhatsApp (`WhatsApp.view`, GOWA/OpenWA/Orbit) |
| Pílula "E-mail · N não lidos" | todos os não lidos da caixa | a pílula de e-mail (`State.integrations["integration_mail"].data`) |
| Painel, Conversas | só cartões do quadro | `kanban::board()`: a conversa só ganha cartão quando o Lumen decide que ela precisa de resposta |
| Painel, E-mails | só cartões do quadro | `kanban::board()`: só com MailCraft, conta pessoal escolhida e triagem feita |

Com o quadro vazio (cópia pessoal ainda sem essas conversas, triagem não feita, conta não escolhida), o painel ficava vazio enquanto a pílula contava.

## O que muda

- **Conversas:** depois dos cartões do quadro, a lista mostra as conversas com mensagens não lidas que a ligação do WhatsApp trouxe e que ainda não têm cartão. Cada linha: nome, "N novas" e a prévia da última mensagem. À direita, as mensagens recentes que a ligação já tem (até 50), sempre como texto, e o aviso "Esta conversa ainda não está no quadro: responda pelo cartão do WhatsApp na ilha." Sem rascunho nem Aprovar: só os cartões do quadro têm o rascunho do Lumen.
- **E-mails:** depois dos cartões do quadro, os e-mails não lidos da caixa que ainda não têm cartão, do mais novo ao mais antigo. Linha: remetente e assunto. À direita: assunto, remetente, data, o corpo (o `mail_detail` que a pílula de e-mail já usa) e os botões **Abrir** e **Responder em rascunho** (abrem no MailCraft ou no Outlook; nada é enviado).
- **Sem repetição:** uma conversa que já tem cartão (mesmo nome) e um e-mail que já tem cartão (mesmo remetente e assunto) não aparecem duas vezes.
- As frases de vazio ("Nenhuma conversa está esperando você", "Faça a triagem…") só aparecem quando nem o quadro nem a ligação têm o que mostrar.
- Só conversas da ligação **conectada** e ligada entram; desconectada, nada muda.

## Fora do escopo

- Responder pelo painel às conversas que não têm cartão (o caminho continua sendo o cartão da ilha).
- Mudar a regra que decide quais conversas viram cartão.
- Qualquer comando novo no Rust.

## Segurança, privacidade e desempenho

- Nenhum caminho novo de envio. Os únicos comandos usados são os que já existem: `mail_detail` (só leitura) e `mail_open` (abre ou cria rascunho).
- O texto já está na memória da página (vem da ligação e da pílula); o painel só o mostra, como texto, e esquece tudo ao fechar, como antes.
- Nenhum timer novo: as listas são recalculadas no mesmo timer de 20 s do painel.
- Frases novas só em pt-BR (regra do fork).

## Aceite

- [x] Com o quadro vazio e 5 conversas não lidas na ligação, a aba Conversas lista essas conversas com "5 novas" e as mensagens (teste `painel.test.mjs`).
- [x] Com a triagem não feita e um e-mail não lido na caixa, a aba E-mails lista o e-mail e lê o corpo por `mail_detail` (teste `painel.test.mjs`).
- [x] Conversa lida, ligação desconectada ou desligada e o que já tem cartão ficam de fora (teste das regras `liveChats` e `unreadMails`).
- [x] Nada é enviado: nenhum comando `send` nem `kanban_*` sai do painel (teste).
- [ ] No app real, com o WhatsApp e o MailCraft ligados: a pílula e o painel mostram as mesmas conversas e e-mails (relato do dono).
