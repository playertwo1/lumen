# J10b — plano

Spec: [2026-12-06-j10b-contexto-tela.md](../specs/2026-12-06-j10b-contexto-tela.md). Um branch (`feat/j10b-contexto-tela`) e um PR.

1. **J10b.1** `window_context.rs`: `describe(class, id, name, title, ler_url)` pura, usada por `of`, com testes para navegador, outro app e área de trabalho/barra de tarefas. `tests/shortcuts.test.mjs`: o "sem janela" confere o som de erro.
2. **J10b.2** `capture.rs`: `wait_for_snip_with` com tudo injetado e `SNIP_GRACE` de 2 s. O teste de regressão entra primeiro e é visto falhando com a lógica antiga.
3. **J10b.3** Teste que trava o `#[ignore]` do teste que usa a área de transferência real.
4. **J10b.5** `ChatContext::Capture` (`chat.rs`, `claude.rs`, `chatgpt.rs`, `openai_compat.rs`, `local_chat.rs`, `cli_relay.rs`, `claude_code.rs`), validação em `checked_context`, `questionContext` e `bridge.ts` no front. Uma frase nova só em pt-BR (`extra.json`, `PT_BR_ONLY`, `tests/i18n.test.mjs`).
5. **Docs**: a fase J10b, o índice `ajudante.md` e o STATE: "código pronto na branch, sem release; CP10b aguarda o teste real; começou antes do CP8 por decisão do dono em 2026-12-06". J10b.4 e os itens "Real" ficam abertos.

Validação: em `windows/`, `npx tsc --noEmit`, `npm test` e `node scripts/gen-strings.mjs --check`; em `windows/src-tauri/`, `cargo test --lib`.

Rollback: sem migração de formato.
