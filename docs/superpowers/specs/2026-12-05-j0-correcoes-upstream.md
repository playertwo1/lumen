# J0 — Correções do upstream (spec curta)

Etapa J, fase J0. Três commits do `upstream` (Louis-CFM/coucou) entram um a um por cherry-pick, sem merge (D15). Índice: [J0](../../arquivadas/etapas/ajudante/J0-correcoes-upstream.md).

## O que entra

| Commit | Entra | Fica de fora | Adaptação ao Lumen |
|---|---|---|---|
| `2a6893d3` | Pipe do hook só aceita a conta do dono (DACL e conferência do cliente), pastas do app com ACL restrita ao dono, relay instalado conferido por SHA-256, aviso de erro do relay nos Ajustes. Testes do commit (`ensure_private_dir_applies_protected_owner_dacl`, `private_pipe_authenticates_same_user_client`). | nada | Os nomes no código atual continuam `coucou-hook.exe`, pipe `\\.\pipe\coucou-<sid>` e pastas `%APPDATA%\Coucou` / `%LOCALAPPDATA%\Coucou`: não foram renomeados e ficam assim (renomear quebraria o relay já instalado). Conflito em `install_relay`: mantida a troca por renomeação do Lumen; só o "é o mesmo arquivo?" passa a ser por SHA-256. |
| `f23a0155` | Limite de quadros atrás de outras janelas (10 fps) e `stepEngine` (passo das molas em fatias de 1/30 s). | Correção da fonte dos z's (`engine.ts`) e os 30 fps em foco. | D34: em foco, todo `requestAnimationFrame` é desenhado (até 120 Hz); atrás de outras janelas, 10 fps; escondida, 0. Contador de quadros por segundo só em `import.meta.env?.DEV` (log a cada 5 s); não entra no build de produção. |
| `ffad4367` | Só `windows/`: opção `clickOpensWindow` (padrão desligada) em Ajustes → Geral; clique na pílula de sessão abre o terminal/editor; pílula com pedido pendente continua abrindo o cartão. | Tudo em `NotchBuddy/` e o `strings.json`. | Frases só em pt-BR (J0.4). |

## Frases (J0.4)
Regra de idioma da Fase L: só pt-BR em `windows/src/i18n/extra.json`, e as chaves entram na lista fechada `PT_BR_ONLY` (teste Rust em `i18n.rs` e `tests/i18n.test.mjs`). `node scripts/gen-strings.mjs --check` deve passar.

## Testes
- `windows/`: `npx tsc --noEmit`, `npm test` (inclui `hub-frames.test.mjs` adaptado às novas taxas: foco sem limite em 60/120/144 Hz, fundo 10 fps, contador).
- `windows/src-tauri/`: `cargo test --lib`. `windows/hook/`: `cargo test`.
- Build de produção: `npm run build` e conferir que o texto do contador não está em `dist/`.
- Não automatizável (aguarda teste real do dono): processo de outra conta do Windows contra o pipe, 120 fps no monitor, CPU no Gerenciador de Tarefas, clique real na pílula.

## Rollback
Reverter os commits do PR. Nenhuma migração: a opção nova tem padrão desligado e o campo é lido com padrão.
