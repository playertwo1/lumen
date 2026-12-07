# Plano: painel, conversas, resposta e Excluir

1. `windows/src/core/painel.ts`: `liveChats` sem filtro de não lidas nem de ligação; `whatsappLinkWarning`.
2. `windows/src/painel/painel.ts`: `drawWhatsapp` lista mesmo com quadro vazio; aviso; campo e Enviar (`liveReplyView`, `sendLive`); `markOpen` (whatsapp_open/close); `deleteLiveMail`/`undeleteLiveMail` e `deletedLive`.
3. `windows/tests/painel.test.mjs`: lista igual à do cartão, aviso sem ligação, resposta e Enviar, Excluir do e-mail da caixa.
4. Validar: `npx tsc --noEmit`, `npm test`, `node scripts/gen-strings.mjs --check`, `npm run build`.
