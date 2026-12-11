# Plano: silenciar o WhatsApp, pessoas e grupos

Spec: [2026-12-11-whatsapp-silenciar](../specs/2026-12-11-whatsapp-silenciar.md). Tudo em `windows/`.

## Tarefas, em ordem

1. **Prefs** (`src-tauri/src/whatsapp/prefs.rs`): campo `silenced_until: i64` (padrão `0`), `pub const SILENCE_FOREVER: i64 = 253_402_300_799_000;`, `cleaned()` troca negativo por `0`, mais testes.
2. **Modelo** (`src-tauri/src/whatsapp/model.rs`): `Filters.silenced: bool` (padrão `false`). Em `Inbox::add`, com `silenced`, uma mensagem nova de outra pessoa conta como não lida e devolve `Quiet`. Em `Inbox::visible`, com `silenced`, devolve vazio. `merge_rows` (painel) não muda. Mais testes.
3. **Controlador** (`src-tauri/src/whatsapp/mod.rs`):
   - `Ctl::filters()` preenche `silenced` com `now_ms() < prefs.silenced_until`;
   - `SettingsView.recent: Vec<IgnoredChat>` com até 50 conversas do inbox, das mais recentes, sem as ignoradas;
   - comando `whatsapp_set_silence(window, until: i64)`, aceito da ilha e do hub: grava a pref, chama `changed()`, emite `PillEvent::Read` se ficou silenciado e arma o temporizador;
   - temporizador: um `static SILENCE_GEN: AtomicU64`; armar = incrementar, e numa thread (ou tarefa do tauri async runtime) dormir até o prazo e, se a geração não mudou, chamar `changed()` e emitir `PillEvent::Message { name }` da conversa visível mais recente com não lidas. Sem prazo ou "até reativar", não arma nada. Armar também onde `prefs::load()` é chamado na partida;
   - `whatsapp_unignore` passa a aceitar também a janela da ilha;
   - registrar o comando novo em `src-tauri/src/lib.rs` (no `invoke_handler`, ao lado de `whatsapp_set_options`) e nas capabilities/permissões, se o projeto listar comandos lá.
4. **Ponte TS:** `src/core/bridge.ts` ganha `whatsappSetSilence(until)`. `src/core/whatsapp.ts`: `WaPrefs.silencedUntil`, `WaSettingsView.recent`, `SILENCE_FOREVER`, `silenceUntil()` e `silenceLabel()` (spec). Se o `IslandView` do WhatsApp em TS precisar saber do silêncio para o cartão, acrescentar `silencedUntil: number` ao `IslandView` em Rust e em TS.
5. **Ajustes** (`src/settings/whatsapp.ts`): a linha "Silenciar o WhatsApp", a escolha "Silenciar pessoa ou grupo" e a lista "Silenciados" (spec). Textos literais em pt-BR, como o `orbitHint` que já existe.
6. **Na conversa:** no cartão do WhatsApp da ilha (`src/views/whatsapp.ts`) e na conversa aberta do painel (`src/painel/painel.ts`, onde a conversa do WhatsApp é desenhada): os botões "Silenciar conversa" (segundo clique confirma; chama `Bridge.whatsappIgnore`) e "Silenciar WhatsApp" (abre as quatro opções; chama `Bridge.whatsappSetSilence`). Usar as classes de botão que essas telas já usam; não mudar o visual do resto.
7. **Testes TS** em `tests/whatsapp.test.mjs`: `silenceUntil` e `silenceLabel`.
8. **Roadmap:** item em "6. Trabalho novo" de `docs/ROADMAP-FORK.md` com o teste real da spec.

## Validação

Em `windows/src-tauri/`: `cargo test --lib`. Em `windows/`: `npx tsc --noEmit`, `npm test` e `npm run build`.
