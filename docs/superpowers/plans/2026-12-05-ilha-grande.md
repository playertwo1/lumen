# Plano: ilha grande

Spec: [2026-12-05-ilha-grande.md](../specs/2026-12-05-ilha-grande.md). Base: `main` depois do PR #44. Uma etapa por commit.

1. **Referências.** `design/captures/17_ilha_grande*` (já em `main` do worktree, commit 9e47d039).
2. **Rust, a ilha cresce** (`island.rs`, `painel/mod.rs`, `lib.rs`, `capabilities/default.json`): `big_size`, `set_big`/`is_big`, `apply_geometry` com a ilha grande presa ao topo; comandos `painel_expandir`, `painel_tamanho`, `painel_recolher`; sai a janela `painel`. Testes de tamanho, ancoragem e recusa de janela. Aceite: `cargo test --lib`.
3. **Rust, e-mail** (`mail/painel.rs`): `painel_mail_delete` (via `mail_act`) e `painel_mail_desfazer`; esquecer ao fechar.
4. **TS, a ilha** (`island.ts`, `core/layout.ts`, `views/views.ts`, `views/pills.ts`, `main.ts`, `vite.config.ts`): vista `painel`, tamanho vindo do Rust, mola curta, movimento reduzido, fechar direto ao notch, janela volta depois da animação, teclado, `inert` nas outras telas.
5. **TS, as abas** (`painel/painel.ts`, `painel.css`, `core/painel.ts`): Conversas, E-mails (mensagem, resumo, triagem, Excluir em dois cliques), Agentes (estados escritos, permissão com guarda). Telas menores (125 % e 150 %).
6. **Frases pt-BR** (`extra.json`, `i18n.rs`, `tests/i18n.test.mjs`).
7. **Testes TS** (`tests/painel.test.mjs`) e a página de prévia com dados falsos (`dev/painel-preview.html`).
8. **Merge de `origin/main`** (PR #44, rotinas) resolvendo conflitos sem perder nada; validações completas; capturas em `docs/superpowers/evidence/`; PR.

**Aceite:** as validações do repositório passam; as capturas do vite batem com as referências; o relato lista o que só o app real confirma. **Rollback:** reverter o PR.
