# Plano: e-mail nativo (Outlook e Gmail) e família Google

Spec: [2026-12-12-email-nativo-google.md](../specs/2026-12-12-email-nativo-google.md). Um PR por passo; nenhum passo envia e-mail.

## PR 1, Outlook pela Microsoft Graph
1. `mail/nativo/mod.rs`: contas em `contas.json` (sem token), id composto `"<provedor>:<conta>:<id>"`, lista de chamadas permitidas, despacho por provedor. Testes dos ids e da lista.
2. `mail/nativo/oauth.rs`: PKCE, `state` e retorno local (mesmo desenho do `google.rs`), tokens por conta no Credential Manager, renovação com trava.
3. `mail/nativo/graph.rs`: montagem pura de URL e corpo (listar Entrada, ler, marcar lida, sinalizar, mover para Excluídos/Lixo/Arquivo/Entrada, `createReply`, rascunho novo) e conversão para `Message`/`DetailData`, testadas com JSON sintético.
4. `mailcraft.rs`: `backend: "nativo"`, `is_rich()`, desvio das funções públicas. `mod.rs` usa `is_rich()`.
5. Comandos Tauri: `mail_contas`, `mail_conectar_outlook(client_id)`, `mail_desconectar(id)`.
6. Hub E-mail: "Contas conectadas" no seletor, lista de contas e passo a passo.
7. Validação: `npx tsc --noEmit`, `npm test`, `npm run build`, testes Rust das funções puras; CI Windows para o `cargo test --lib`.

## PR 2, Gmail e escopos Google por serviço
1. `google.rs`: escopos por serviço ligados (`drive.file`, `calendar.events` como hoje; `gmail.modify` ao ligar o Gmail), login incremental e `access_token_for`.
2. `mail/nativo/gmail.rs`: listar (`messages.list` + `messages.get format=metadata`), ler (`format=full`, texto puro), `modify` de rótulos (UNREAD, STARRED, INBOX), `trash`/`untrash`, Spam, `drafts.create` com `threadId`. Envio e apagar de vez nunca montados.
3. Hub: Gmail na lista de contas, aviso do modo Teste (7 dias) com "Entrar de novo".

## Depois (itens no ROADMAP-FORK)
Google Tasks, Contatos, Drive (leitura) e Docs como serviços do mesmo login; Agenda e OneDrive da conta Microsoft.
