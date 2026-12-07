# J11 — plano

Spec: [2026-12-06-j11-delegar-codigo.md](../specs/2026-12-06-j11-delegar-codigo.md). Um branch (`feat/j11-delegar-codigo`) e um PR.

1. **Ferramenta** em `windows/src-tauri/src/delegar.rs`, com as decisões em funções puras (`resolver_projeto`, `validar_pedido`, `escolher`, `planejar`, `resumo`, `executar` com a abertura injetada). Registrada em `ToolRegistry::with_default_tools` (risco médio) e disponível só com a capacidade `delegar_codigo`, que o laço do chat (`mochi/chat_bridge.rs`) dá.
2. **Lista de projetos**: `Launcher.onProjects` (`core/launch.ts`) avisa cada mudança; `Bridge.delegateProjects` chama `delegar_projetos_sincronizar`; o Rust revalida e guarda em `delegar-projetos.json`. A ilha liga isso em `registerHookHandlers` (`island/hooks.ts`).
3. **Cota**: `delegar::cotas` lê a foto que o `uso_agentes` já guarda (antes `Esp32Runtime`, módulo da placa removido em 2026-12-07) (sem processo novo); `delegar::setup` guarda o `AppHandle`.
4. **Cartão e chat próprio**: o resumo da simulação mostra agente, projeto e texto; o chat próprio corta o resumo em 700 para o `delegar_codigo` (`chat_proprio::summary_cap`).
5. **Testes** (nenhum abre processo): `delegar.rs`, `launch.rs` (argumentos do `Command`), `mcp_server.rs` (risco e clique), `chat_proprio/mod.rs` e `tests/launch.test.mjs`.
6. **Docs**: a fase J11 com as caixas, o índice da etapa J e o STATE. J11.4 fica explicitamente pendente.

Sem frase nova de interface: o texto do cartão vem do Rust (pt-BR) e nada entra em `extra.json`.

Validação: em `windows/`, `npx tsc --noEmit`, `npm test` e `node scripts/gen-strings.mjs --check`; em `windows/src-tauri/`, `cargo test --lib`.

Rollback: nenhuma migração. O arquivo `delegar-projetos.json` é só uma cópia e pode ser apagado; a ilha o refaz na abertura.
