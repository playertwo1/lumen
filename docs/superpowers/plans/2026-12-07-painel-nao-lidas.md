# Plano: o que a pílula conta também aparece no painel

Spec: [2026-12-07-painel-nao-lidas.md](../specs/2026-12-07-painel-nao-lidas.md). Esforço: P. Só TypeScript; nenhum Rust, nenhuma migração.

## Arquivos

| Arquivo | Mudança |
|---|---|
| `windows/src/core/painel.ts` | `liveChats(view, cards)`, `unreadMails(data, cards)` e `LIVE_PREFIX` (regras puras) |
| `windows/src/painel/painel.ts` | as listas e o detalhe das conversas e e-mails "ao vivo"; seleção com ids `live:…` |
| `windows/tests/painel.test.mjs` | teste das regras e teste do painel montado com o quadro vazio |

## Interfaces

- `liveChats(view: WaIslandView | null, cards: KanbanCard[]): WaConversation[]`: conversas com `unread > 0`, só com `view.on` e `link.state === "connected"`, sem as que já têm cartão de mesmo nome.
- `unreadMails(data: Partial<MailCardData> | null, cards: KanbanCard[]): MailMessage[]`: mensagens com `unread`, sem as que já têm cartão de mesmo remetente (nome ou endereço) e assunto, da mais nova à mais antiga.
- Ids na lista do painel: o id do cartão, ou `live:` + id da conversa (WhatsApp) / `live:` + `messageId` (e-mail).

## Passos

1. Regras puras em `core/painel.ts`, com teste.
2. Painel: `keepSelection` considera os dois tipos de id; `drawWhatsapp` e `drawMail` só mostram a frase de vazio quando as duas listas estão vazias; detalhe ao vivo (`liveMessagesView`, `liveMailView`); corpo do e-mail por `MailBridge.detail`; Abrir por `MailBridge.openChecked`; Responder por `MailBridge.open(m, true)`.
3. Teste do painel montado: quadro vazio + ligação com conversa não lida + caixa com e-mail não lido.

## Testes

Em `windows/`: `npx tsc --noEmit`, `npm test`, `npm run build`; em `windows/src-tauri/`: `cargo test --lib` (sem mudança no Rust, só para conferir).

## Rollback

Reverter o commit: o painel volta a mostrar só os cartões do quadro. Não há dado gravado nem formato novo.
