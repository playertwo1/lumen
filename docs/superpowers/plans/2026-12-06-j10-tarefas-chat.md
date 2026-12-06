# J10 — plano

Spec: [2026-12-06-j10-tarefas-chat.md](../specs/2026-12-06-j10-tarefas-chat.md). Um branch (`feat/j10-tarefas-chat`) e um PR.

1. **Ferramentas** em `windows/src-tauri/src/tasks/ferramentas.rs`, com as funções puras testáveis (filtro, normalização e corte) e o acesso ao `TaskManager` por um `AppHandle` guardado no `tasks::setup`. Elas são registradas em `ToolRegistry::with_default_tools`. A conclusão passa pela mesma função do comando `tasks_toggle_done`.
2. **Recibo e cartão** em `mochi/chat_bridge.rs`. O laço guarda as saídas verificadas das ferramentas `tarefas_*` e, no `Done`, tira os blocos `lumen-todo` e `lumen-recibo` do modelo e anexa os do Rust (`tasks::ferramentas::blocos_do_turno`).
3. **Lápides** em `tasks/store.rs` (`purge_tombstones`), `tasks/sync.rs` (`can_purge` e `forget_item`, mais o envelope antigo ignorado) e `tasks/mod.rs` (`LocalState::purge_old_tombstones`, chamada no `setup`, no `reload_from_disk` e uma vez por dia no `scheduler_loop`).
4. **Anexo**: o comando `chat_send` ganha `anexo: Option<{tipo, id}>`, montado em `tasks/ferramentas.rs` e `notes` (`anexo_bloco`), e o `chat_attachables` lista as recentes.
5. **Front**:
   - `core/tasks.ts`: `splitTodoProposal` aceita uma lista e `splitRecibo`.
   - `views/tasks.ts`: o cartão de várias tarefas.
   - `views/chat.ts`: o recibo, o clipe e o chip.
   - `hub/pages/avisos.ts`: Virar tarefa.

   Frases novas só em pt-BR (`extra.json`, `PT_BR_ONLY` e `tests/i18n.test.mjs`).
6. **Docs**: a fase J10 com as caixas e as evidências, o índice da etapa J, o STATE e o parqueado (L-MB1 e L-MB5).

Validação: em `windows/`, `npx tsc --noEmit`, `npm test` e `node scripts/gen-strings.mjs --check`; em `windows/src-tauri/`, `cargo test --lib`.

Rollback: nenhuma migração de formato. A limpeza das lápides só apaga o que já passou de 90 dias e não seria mais enviado no snapshot (`should_sync_in_snapshot`).
